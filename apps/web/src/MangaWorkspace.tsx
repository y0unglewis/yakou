import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type DragEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import type { ShardedDictionaryEngine } from '@yakou/dictionary';
import {
  DEFAULT_OCR_PREPROCESS_CONFIG,
  getMessages,
  MAX_OCR_ATTACHMENT_BYTES,
  type CreateVocabularyInput,
  type Locale,
  type LookupResponse,
  type OcrOrientation,
  type OcrPreprocessConfig,
  type OcrPresetId,
  type OcrProvenance,
  type OcrRegionResult,
  type SrsDeck,
  type TranslationResult,
} from '@yakou/shared-types';
import {
  decodeBlobToRawRgba,
  isPredominantlyDarkBackground,
  OCR_PRESETS,
  OcrEngineError,
  preprocessImageBlobToPngBlob,
  RETRY_PRESET_STEPS,
  TesseractOcrProvider,
  validateImageBuffer,
  type OcrProgressEvent,
} from '@yakou/ocr-engine';
import { saveOcrVocabulary, type YakouDatabase } from '@yakou/storage';
import { ChromeBuiltInProvider } from '@yakou/translation-engine';
import { DictionaryResultView } from '@yakou/ui';

interface ManualRegion {
  id: string;
  order: number;
  /** Normalized coordinates (0..1) relative to the displayed rotated/unrotated natural image box. */
  nx: number;
  ny: number;
  nw: number;
  nh: number;
  orientation: OcrOrientation;
  result?: OcrRegionResult;
}

export interface MangaWorkspaceProps {
  db: YakouDatabase;
  dictEngine: ShardedDictionaryEngine;
  locale: Locale;
  decks: SrsDeck[];
  selectedDeckId: string;
  onSelectDeckId: (deckId: string) => void;
  savedKeys: Set<string>;
  onRefreshAll: () => Promise<void>;
  onNotice: (msg: string) => void;
  onError: (msg: string) => void;
}

async function cropNormalizedRegionToBlob(
  sourceBlob: Blob,
  region: ManualRegion,
  rotation: 0 | 90 | 180 | 270,
): Promise<{ blob: Blob; width: number; height: number }> {
  const bitmap = await createImageBitmap(sourceBlob);
  try {
    const isRot90 = rotation === 90 || rotation === 270;
    const baseW = isRot90 ? bitmap.height : bitmap.width;
    const baseH = isRot90 ? bitmap.width : bitmap.height;

    const fullCanvas = document.createElement('canvas');
    fullCanvas.width = baseW;
    fullCanvas.height = baseH;
    const fctx = fullCanvas.getContext('2d');
    if (!fctx) throw new Error('Unable to acquire 2D canvas context.');
    fctx.save();
    fctx.translate(baseW / 2, baseH / 2);
    fctx.rotate((rotation * Math.PI) / 180);
    fctx.drawImage(bitmap, -bitmap.width / 2, -bitmap.height / 2);
    fctx.restore();

    const sx = Math.max(0, Math.floor(region.nx * baseW));
    const sy = Math.max(0, Math.floor(region.ny * baseH));
    const sw = Math.max(1, Math.min(baseW - sx, Math.ceil(region.nw * baseW)));
    const sh = Math.max(1, Math.min(baseH - sy, Math.ceil(region.nh * baseH)));

    const cropCanvas = document.createElement('canvas');
    cropCanvas.width = sw;
    cropCanvas.height = sh;
    const cctx = cropCanvas.getContext('2d');
    if (!cctx) throw new Error('Unable to acquire crop 2D context.');
    cctx.drawImage(fullCanvas, sx, sy, sw, sh, 0, 0, sw, sh);

    const blob = await new Promise<Blob>((resolve, reject) => {
      cropCanvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error('Failed to encode region PNG.'))),
        'image/png',
      );
    });
    return { blob, width: sw, height: sh };
  } finally {
    bitmap.close();
  }
}

async function blobToBoundedAttachment(blob: Blob): Promise<{
  mimeType: 'image/jpeg';
  width: number;
  height: number;
  dataUrl: string;
  byteLength: number;
} | null> {
  const bitmap = await createImageBitmap(blob);
  try {
    const maxEdge = 900;
    const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(bitmap, 0, 0, width, height);

    const outBlob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/jpeg', 0.84),
    );
    if (!outBlob || outBlob.size > MAX_OCR_ATTACHMENT_BYTES) return null;

    const bytes = new Uint8Array(await outBlob.arrayBuffer());
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    return {
      mimeType: 'image/jpeg',
      width,
      height,
      byteLength: outBlob.size,
      dataUrl: `data:image/jpeg;base64,${btoa(bin)}`,
    };
  } finally {
    bitmap.close();
  }
}

export function MangaWorkspace({
  db,
  dictEngine,
  locale,
  decks,
  selectedDeckId,
  onSelectDeckId,
  savedKeys,
  onRefreshAll,
  onNotice,
  onError,
}: MangaWorkspaceProps) {
  const t = getMessages(locale);

  const ocrProviderRef = useRef<TesseractOcrProvider | null>(null);
  const builtInRef = useRef<ChromeBuiltInProvider | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const objectUrlRef = useRef<string | null>(null);
  const imageBoxRef = useRef<HTMLDivElement | null>(null);
  const dragOriginRef = useRef<{ x: number; y: number } | null>(null);
  const panOriginRef = useRef<{ x: number; y: number; px: number; py: number } | null>(null);

  const [sourceBlob, setSourceBlob] = useState<Blob | null>(null);
  const [sourceName, setSourceName] = useState<string>('');
  const [sourceDims, setSourceDims] = useState<{ width: number; height: number } | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [toolMode, setToolMode] = useState<'draw' | 'pan'>('draw');
  const [orientation, setOrientation] = useState<OcrOrientation>('vertical');
  const [presetId, setPresetId] = useState<OcrPresetId>('manga-vertical');
  const [retryIndex, setRetryIndex] = useState(0);
  const [preprocess, setPreprocess] = useState<OcrPreprocessConfig>({
    ...DEFAULT_OCR_PREPROCESS_CONFIG,
    ...OCR_PRESETS['manga-vertical'].config,
  });
  const [regions, setRegions] = useState<ManualRegion[]>([]);
  const [activeRegionId, setActiveRegionId] = useState<string | null>(null);
  const [draftRect, setDraftRect] = useState<{ nx: number; ny: number; nw: number; nh: number } | null>(null);

  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<OcrProgressEvent | null>(null);
  const [editedText, setEditedText] = useState('');
  const [activeConfidence, setActiveConfidence] = useState<number | null>(null);
  const [activeModel, setActiveModel] = useState<'jpn' | 'jpn_vert'>('jpn');
  const [activeRawText, setActiveRawText] = useState('');
  const [activeElapsedMs, setActiveElapsedMs] = useState<number | null>(null);
  const [activeCropBlob, setActiveCropBlob] = useState<Blob | null>(null);

  const [lookupRes, setLookupRes] = useState<LookupResponse | null>(null);
  const [translating, setTranslating] = useState(false);
  const [translationRes, setTranslationRes] = useState<TranslationResult | null>(null);
  const [includeAttachment, setIncludeAttachment] = useState(false);
  const [addToDeck, setAddToDeck] = useState(false);
  const [isDraggingFile, setIsDraggingFile] = useState(false);

  const revokePreview = useCallback(() => {
    if (objectUrlRef.current) {
      URL.revokeObjectURL(objectUrlRef.current);
      objectUrlRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      void ocrProviderRef.current?.terminate();
      builtInRef.current?.destroy();
      revokePreview();
    };
  }, [revokePreview]);

  const loadImageFile = useCallback(
    async (file: File) => {
      try {
        const buf = await file.arrayBuffer();
        const info = validateImageBuffer(buf);
        const blob = new Blob([buf], { type: info.mimeType });
        revokePreview();
        const url = URL.createObjectURL(blob);
        objectUrlRef.current = url;

        setSourceBlob(blob);
        setSourceName(file.name);
        setSourceDims({ width: info.width, height: info.height });
        setPreviewUrl(url);
        setZoom(1);
        setPan({ x: 0, y: 0 });
        setRegions([]);
        setActiveRegionId(null);
        setEditedText('');
        setActiveRawText('');
        setActiveConfidence(null);
        setActiveElapsedMs(null);
        setActiveCropBlob(null);
        setLookupRes(null);
        setTranslationRes(null);

        // Gently detect dark background to hint invert toggle (does NOT force override)
        try {
          const rgba = await decodeBlobToRawRgba(blob);
          const dark = isPredominantlyDarkBackground(rgba);
          if (dark) {
            onNotice(`Đã tải "${file.name}" (${info.width}×${info.height}px). Phát hiện nền tối — bạn có thể bật "Đảo màu" nếu chữ trắng.`);
            return;
          }
        } catch {
          // Non-fatal heuristic check
        }
        onNotice(`Đã tải "${file.name}" (${info.width}×${info.height}px).`);
      } catch (err) {
        onError(err instanceof Error ? err.message : String(err));
      }
    },
    [onError, onNotice, revokePreview],
  );

  const handleFileInput = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) void loadImageFile(file);
    e.target.value = '';
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDraggingFile(false);
    const file = e.dataTransfer.files?.[0];
    if (file) void loadImageFile(file);
  };

  const handlePaste = (e: ClipboardEvent<HTMLDivElement>) => {
    const items = Array.from(e.clipboardData?.items ?? []);
    const imgItem = items.find((i) => i.type.startsWith('image/'));
    if (!imgItem) return;
    const file = imgItem.getAsFile();
    if (file) {
      e.preventDefault();
      void loadImageFile(file);
    }
  };

  const pointerToNormalized = (clientX: number, clientY: number) => {
    const el = imageBoxRef.current;
    if (!el) return null;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return null;
    return {
      x: Math.max(0, Math.min(1, (clientX - r.left) / r.width)),
      y: Math.max(0, Math.min(1, (clientY - r.top) / r.height)),
    };
  };

  const handleStagePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!previewUrl) return;
    if (toolMode === 'pan') {
      panOriginRef.current = { x: e.clientX, y: e.clientY, px: pan.x, py: pan.y };
      e.currentTarget.setPointerCapture(e.pointerId);
      return;
    }
    const p = pointerToNormalized(e.clientX, e.clientY);
    if (!p) return;
    e.preventDefault();
    dragOriginRef.current = p;
    setDraftRect({ nx: p.x, ny: p.y, nw: 0, nh: 0 });
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handleStagePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (toolMode === 'pan' && panOriginRef.current) {
      setPan({
        x: panOriginRef.current.px + (e.clientX - panOriginRef.current.x),
        y: panOriginRef.current.py + (e.clientY - panOriginRef.current.y),
      });
      return;
    }
    if (!dragOriginRef.current) return;
    const p = pointerToNormalized(e.clientX, e.clientY);
    if (!p) return;
    const o = dragOriginRef.current;
    setDraftRect({
      nx: Math.min(o.x, p.x),
      ny: Math.min(o.y, p.y),
      nw: Math.abs(p.x - o.x),
      nh: Math.abs(p.y - o.y),
    });
  };

  const handleStagePointerUp = () => {
    if (panOriginRef.current) {
      panOriginRef.current = null;
      return;
    }
    const finalDraft = draftRect;
    dragOriginRef.current = null;
    setDraftRect(null);
    if (!finalDraft || finalDraft.nw < 0.015 || finalDraft.nh < 0.015) return;
    const id = `rgn_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const nextRegion: ManualRegion = {
      id,
      order: regions.length,
      nx: finalDraft.nx,
      ny: finalDraft.ny,
      nw: finalDraft.nw,
      nh: finalDraft.nh,
      orientation,
    };
    setRegions((prev) => [...prev, nextRegion]);
    setActiveRegionId(id);
  };

  const moveRegion = (id: string, dir: -1 | 1) => {
    setRegions((prev) => {
      const idx = prev.findIndex((r) => r.id === id);
      const target = idx + dir;
      if (idx < 0 || target < 0 || target >= prev.length) return prev;
      const copy = [...prev];
      const [item] = copy.splice(idx, 1);
      copy.splice(target, 0, item!);
      return copy.map((r, i) => ({ ...r, order: i }));
    });
  };

  const deleteRegion = (id: string) => {
    setRegions((prev) => prev.filter((r) => r.id !== id).map((r, i) => ({ ...r, order: i })));
    if (activeRegionId === id) setActiveRegionId(null);
  };

  const ensureProvider = () => {
    if (!ocrProviderRef.current) {
      ocrProviderRef.current = new TesseractOcrProvider({
        assetBaseUrl: '/ocr',
        verifyIntegrity: true,
      });
    }
    return ocrProviderRef.current;
  };

  const runOcrOnTarget = async (
    targetRegion: ManualRegion | null,
    override?: { orientation: OcrOrientation; config: OcrPreprocessConfig; presetId: OcrPresetId },
  ) => {
    if (!sourceBlob) return;
    setRunning(true);
    setProgress({ stage: 'initializing-worker', progress: 0.05, status: 'Chuẩn bị...' });

    const provider = ensureProvider();
    const controller = new AbortController();
    abortRef.current = controller;
    const effConfig = override?.config ?? preprocess;
    const effOrientation = override?.orientation ?? targetRegion?.orientation ?? orientation;

    try {
      const baseCrop = targetRegion
        ? await cropNormalizedRegionToBlob(sourceBlob, targetRegion, effConfig.rotation)
        : {
            blob: sourceBlob,
            width: sourceDims?.width ?? 1,
            height: sourceDims?.height ?? 1,
          };

      setActiveCropBlob(baseCrop.blob);

      // Apply preprocessing cleanly WITHOUT mutating the original sourceBlob/baseCrop
      const prepConfig: OcrPreprocessConfig = targetRegion
        ? { ...effConfig, rotation: 0 } // already rotated during region crop
        : effConfig;
      const processed = await preprocessImageBlobToPngBlob(baseCrop.blob, prepConfig);
      const rawRgba =
        effOrientation === 'auto'
          ? await decodeBlobToRawRgba(baseCrop.blob)
          : processed.imageData;

      const res = await provider.recognize(processed.blob, {
        orientation: effOrientation,
        psm: prepConfig.psm,
        rawImageForHeuristic: rawRgba,
        signal: controller.signal,
        onProgress: (ev) => setProgress(ev),
      });

      setActiveRawText(res.rawText);
      setEditedText(res.text);
      setActiveConfidence(res.confidence);
      setActiveModel(res.model);
      setActiveElapsedMs(res.elapsedMs);

      if (targetRegion) {
        const regResult: OcrRegionResult = {
          regionId: targetRegion.id,
          order: targetRegion.order,
          rect: {
            x: Math.round(targetRegion.nx * (sourceDims?.width ?? 1)),
            y: Math.round(targetRegion.ny * (sourceDims?.height ?? 1)),
            width: Math.max(1, Math.round(targetRegion.nw * (sourceDims?.width ?? 1))),
            height: Math.max(1, Math.round(targetRegion.nh * (sourceDims?.height ?? 1))),
          },
          rawText: res.rawText,
          editedText: res.text,
          confidence: res.confidence,
          model: res.model,
          orientation: res.orientation,
          elapsedMs: res.elapsedMs,
        };
        setRegions((prev) =>
          prev.map((r) => (r.id === targetRegion.id ? { ...r, result: regResult } : r)),
        );
      }

      onNotice(
        res.text
          ? `OCR hoàn tất (${res.model}, tin cậy ${res.confidence.toFixed(1)}%, ${res.elapsedMs.toFixed(0)} ms).`
          : 'Không phát hiện chữ rõ ràng. Hãy thử chọn vùng nhỏ hơn, đổi hướng Ngang/Dọc hoặc chỉnh tiền xử lý.',
      );
    } catch (err) {
      if (err instanceof OcrEngineError && err.code === 'CANCELLED') {
        onNotice('Đã hủy OCR.');
      } else {
        onError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setRunning(false);
      abortRef.current = null;
    }
  };

  const handleRunAllRegions = async () => {
    if (!sourceBlob || regions.length === 0) {
      await runOcrOnTarget(null);
      return;
    }
    const ordered = [...regions].sort((a, b) => a.order - b.order);
    const collected: string[] = [];
    for (const r of ordered) {
      setActiveRegionId(r.id);
      setRunning(true);
      try {
        const provider = ensureProvider();
        const controller = new AbortController();
        abortRef.current = controller;
        const baseCrop = await cropNormalizedRegionToBlob(sourceBlob, r, preprocess.rotation);
        const processed = await preprocessImageBlobToPngBlob(baseCrop.blob, {
          ...preprocess,
          rotation: 0,
        });
        const rawRgba =
          r.orientation === 'auto'
            ? await decodeBlobToRawRgba(baseCrop.blob)
            : processed.imageData;
        const res = await provider.recognize(processed.blob, {
          orientation: r.orientation,
          psm: preprocess.psm,
          rawImageForHeuristic: rawRgba,
          signal: controller.signal,
          onProgress: (ev) => setProgress(ev),
        });
        if (res.text) collected.push(res.text);
        setRegions((prev) =>
          prev.map((item) =>
            item.id === r.id
              ? {
                  ...item,
                  result: {
                    regionId: r.id,
                    order: r.order,
                    rect: {
                      x: Math.round(r.nx * (sourceDims?.width ?? 1)),
                      y: Math.round(r.ny * (sourceDims?.height ?? 1)),
                      width: Math.max(1, Math.round(r.nw * (sourceDims?.width ?? 1))),
                      height: Math.max(1, Math.round(r.nh * (sourceDims?.height ?? 1))),
                    },
                    rawText: res.rawText,
                    editedText: res.text,
                    confidence: res.confidence,
                    model: res.model,
                    orientation: res.orientation,
                    elapsedMs: res.elapsedMs,
                  },
                }
              : item,
          ),
        );
        setActiveModel(res.model);
        setActiveConfidence(res.confidence);
        setActiveElapsedMs(res.elapsedMs);
        setActiveRawText(res.rawText);
      } catch (err) {
        if (err instanceof OcrEngineError && err.code === 'CANCELLED') {
          onNotice('Đã dừng OCR hàng loạt.');
          break;
        }
        onError(err instanceof Error ? err.message : String(err));
        break;
      } finally {
        setRunning(false);
        abortRef.current = null;
      }
    }
    if (collected.length > 0) {
      setEditedText(collected.join('\n'));
      onNotice(`Đã nhận dạng ${collected.length}/${ordered.length} vùng theo thứ tự.`);
    }
  };

  const handleLookup = async () => {
    const clean = editedText.trim();
    if (!clean) return;
    const res = await dictEngine.lookup(clean, { limit: 8 });
    setLookupRes(res);
  };

  // Yakou Studio intentionally supports Chrome Built-in Translator ONLY (no Gemini API keys on public web).
  const handleTranslateBuiltIn = async () => {
    const clean = editedText.trim();
    if (!clean) return;
    setTranslating(true);
    setTranslationRes(null);
    try {
      if (!builtInRef.current) builtInRef.current = new ChromeBuiltInProvider();
      const res = await builtInRef.current.translate(
        {
          text: clean,
          sourceLanguage: 'ja',
          targets: ['vi', 'en'],
          operation: 'translate',
          userConsentedToExternalTransfer: false,
        },
        { requireUserActivation: true },
      );
      setTranslationRes(res);
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setTranslating(false);
    }
  };

  const handleSaveCandidate = async (input: CreateVocabularyInput) => {
    const provenance: OcrProvenance = {
      engine: 'tesseract.js',
      engineVersion: '7.0.0',
      model: activeModel,
      orientation,
      confidence: activeConfidence ?? 0,
      preset: presetId,
      rawText: activeRawText.slice(0, 4000),
      corrected: editedText.trim() !== activeRawText.trim(),
      preprocessed:
        preprocess.grayscale ||
        preprocess.invert ||
        preprocess.threshold !== null ||
        preprocess.rotation !== 0 ||
        preprocess.upscale !== 1,
      capturedAt: new Date().toISOString(),
      sourceType: 'manga-studio',
      sourceTitle: sourceName || undefined,
    };

    const blobForAttach = activeCropBlob ?? sourceBlob;
    const attachment =
      includeAttachment && blobForAttach ? await blobToBoundedAttachment(blobForAttach) : null;

    const saved = await saveOcrVocabulary(
      db,
      {
        ...input,
        sentence: editedText.trim() || input.sentence,
        translationVi: translationRes?.translationVi ?? input.translationVi,
        translationEn: translationRes?.translationEn ?? input.translationEn,
        translationProvider: translationRes?.providerId ?? input.translationProvider,
        source: {
          title: sourceName || 'Manga Studio',
          capturedAt: new Date().toISOString(),
        },
        tags: [...new Set([...(input.tags ?? []), 'manga', 'ocr'])],
      },
      {
        ocrProvenance: provenance,
        includeImageAttachment: Boolean(includeAttachment && attachment),
        attachment: attachment ?? undefined,
        addToDeckId: addToDeck ? selectedDeckId : undefined,
      },
    );
    await onRefreshAll();
    onNotice(
      saved.duplicate
        ? `Từ "${saved.item.headword}" đã có trong kho (bỏ qua tạo trùng${saved.addedToDeck ? ', giữ nguyên lịch sử FSRS' : ''}).`
        : `Đã lưu "${saved.item.headword}"${saved.attachment ? ' + ảnh vùng chọn' : ''}${saved.addedToDeck ? ' + thêm vào bộ thẻ' : ''}.`,
    );
  };

  const activeRegion = regions.find((r) => r.id === activeRegionId) ?? null;

  return (
    <section
      onPaste={handlePaste}
      data-testid="manga-workspace"
      style={{ display: 'flex', flexDirection: 'column', gap: 16 }}
    >
      <header className="yk-studio-page-header" style={{ marginBottom: 0 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
          <div>
            <h1 className="yk-studio-page-title">{t.navManga}</h1>
            <p className="yk-studio-page-sub">
              Nhận dạng tiếng Nhật cục bộ (ngang &amp; dọc) trên ảnh truyện / ảnh chụp của bạn bằng Tesseract.js offline.
              Không tự động phát hiện bong bóng thoại; hãy kéo chọn vùng chữ thủ công.
            </p>
          </div>
          <label className="yk-btn yk-btn-primary" style={{ cursor: 'pointer' }} data-testid="manga-upload-label">
            Nhập ảnh (PNG/JPEG/WebP)
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp"
              hidden
              onChange={handleFileInput}
              data-testid="manga-file-input"
            />
          </label>
        </div>
      </header>

      <div className="yk-manga-toolbar" style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
        <button
          type="button"
          className={toolMode === 'draw' ? 'yk-btn yk-btn-primary yk-btn-sm' : 'yk-btn yk-btn-sm'}
          onClick={() => setToolMode('draw')}
        >
          Vẽ vùng chọn
        </button>
        <button
          type="button"
          className={toolMode === 'pan' ? 'yk-btn yk-btn-primary yk-btn-sm' : 'yk-btn yk-btn-sm'}
          onClick={() => setToolMode('pan')}
        >
          Kéo ảnh
        </button>
        <button type="button" className="yk-btn yk-btn-sm" onClick={() => setZoom((z) => Math.max(0.5, z - 0.25))}>
          −
        </button>
        <span style={{ fontSize: 12, minWidth: 42, textAlign: 'center' }}>{Math.round(zoom * 100)}%</span>
        <button type="button" className="yk-btn yk-btn-sm" onClick={() => setZoom((z) => Math.min(3, z + 0.25))}>
          +
        </button>
        <button
          type="button"
          className="yk-btn yk-btn-sm"
          onClick={() => {
            setZoom(1);
            setPan({ x: 0, y: 0 });
          }}
        >
          Đặt lại
        </button>
        <button
          type="button"
          className="yk-btn yk-btn-sm"
          onClick={() => {
            setPreprocess((p) => ({ ...p, rotation: (((p.rotation + 90) % 360) as 0 | 90 | 180 | 270) }));
            setRegions([]);
          }}
        >
          Xoay {preprocess.rotation}°
        </button>

        <select
          className="yk-select"
          style={{ width: 'auto' }}
          value={presetId}
          onChange={(e) => {
            const next = e.target.value as OcrPresetId;
            setPresetId(next);
            if (next !== 'custom') {
              const def = OCR_PRESETS[next];
              setOrientation(def.orientation);
              setPreprocess({ ...def.config });
            }
          }}
          data-testid="manga-preset-select"
          aria-label="Bộ lọc OCR"
        >
          <option value="manga-vertical">Manga dọc (mặc định)</option>
          <option value="manga-horizontal">Manga ngang</option>
          <option value="small-text">Chữ nhỏ (nhị phân thích ứng)</option>
          <option value="white-on-dark">Chữ trắng nền tối</option>
          <option value="default">Nhanh (không phóng lớn)</option>
          <option value="custom">Tùy chỉnh</option>
        </select>

        <select
          className="yk-select"
          style={{ width: 'auto' }}
          value={orientation}
          onChange={(e) => {
            const nextOrient = e.target.value as OcrOrientation;
            setOrientation(nextOrient);
            setPresetId('custom');
            // Reset PSM to 'auto' so horizontal uses PSM 6 and vertical uses PSM 5 cleanly
            setPreprocess((p) => ({ ...p, psm: 'auto' }));
          }}
          data-testid="manga-orientation-select"
        >
          <option value="auto">{t.ocrAuto}</option>
          <option value="horizontal">{t.ocrHorizontal} (jpn)</option>
          <option value="vertical">{t.ocrVertical} (jpn_vert)</option>
        </select>

        <label style={{ fontSize: 12, display: 'flex', alignItems: 'center', gap: 4 }}>
          <input
            type="checkbox"
            checked={preprocess.grayscale}
            onChange={(e) => {
              setPresetId('custom');
              setPreprocess((p) => ({ ...p, grayscale: e.target.checked }));
            }}
          />
          Xám
        </label>
        <label style={{ fontSize: 12, display: 'flex', alignItems: 'center', gap: 4 }}>
          <input
            type="checkbox"
            checked={preprocess.denoise}
            onChange={(e) => {
              setPresetId('custom');
              setPreprocess((p) => ({ ...p, denoise: e.target.checked }));
            }}
          />
          Khử nhiễu
        </label>
        <label style={{ fontSize: 12, display: 'flex', alignItems: 'center', gap: 4 }}>
          <input
            type="checkbox"
            checked={preprocess.adaptiveThreshold}
            onChange={(e) => {
              setPresetId('custom');
              setPreprocess((p) => ({ ...p, adaptiveThreshold: e.target.checked }));
            }}
          />
          Thích ứng
        </label>
        <label style={{ fontSize: 12, display: 'flex', alignItems: 'center', gap: 4 }}>
          <input
            type="checkbox"
            checked={preprocess.invert}
            onChange={(e) => {
              setPresetId('custom');
              setPreprocess((p) => ({ ...p, invert: e.target.checked }));
            }}
          />
          Đảo màu
        </label>
        <label style={{ fontSize: 12, display: 'flex', alignItems: 'center', gap: 4 }}>
          Tương phản
          <input
            type="range"
            min="0.8"
            max="2.4"
            step="0.1"
            value={preprocess.contrast}
            onChange={(e) => setPreprocess((p) => ({ ...p, contrast: Number(e.target.value) }))}
            style={{ width: 70 }}
          />
        </label>
        <label style={{ fontSize: 12, display: 'flex', alignItems: 'center', gap: 4 }}>
          <input
            type="checkbox"
            checked={preprocess.threshold !== null}
            onChange={(e) => setPreprocess((p) => ({ ...p, threshold: e.target.checked ? 145 : null }))}
          />
          Ngưỡng
        </label>
        <select
          className="yk-select"
          style={{ width: 'auto' }}
          value={String(preprocess.upscale)}
          onChange={(e) =>
            setPreprocess((p) => ({ ...p, upscale: Number(e.target.value) as 1 | 1.5 | 2 }))
          }
        >
          <option value="1">1×</option>
          <option value="1.5">1.5×</option>
          <option value="2">2×</option>
        </select>
      </div>

      <div className="yk-manga-layout">
        <div
          className={isDraggingFile ? 'yk-manga-stage is-dragging' : 'yk-manga-stage'}
          onDragOver={(e) => {
            e.preventDefault();
            setIsDraggingFile(true);
          }}
          onDragLeave={() => setIsDraggingFile(false)}
          onDrop={handleDrop}
          onPointerDown={handleStagePointerDown}
          onPointerMove={handleStagePointerMove}
          onPointerUp={handleStagePointerUp}
          onPointerCancel={handleStagePointerUp}
          style={{ cursor: previewUrl ? (toolMode === 'pan' ? 'grab' : 'crosshair') : 'default' }}
          data-testid="manga-stage"
        >
          {previewUrl ? (
            <div
              ref={imageBoxRef}
              style={{
                position: 'relative',
                display: 'inline-block',
                transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
                transformOrigin: 'center center',
                userSelect: 'none',
                touchAction: 'none',
              }}
            >
              <img
                src={previewUrl}
                alt={sourceName || 'Manga preview'}
                draggable={false}
                style={{
                  maxWidth: '100%',
                  maxHeight: '62vh',
                  display: 'block',
                  transform: `rotate(${preprocess.rotation}deg)`,
                }}
              />
              {regions.map((r) => (
                <button
                  key={r.id}
                  type="button"
                  onClick={(ev) => {
                    ev.stopPropagation();
                    setActiveRegionId(r.id);
                    if (r.result) {
                      setEditedText(r.result.editedText);
                      setActiveRawText(r.result.rawText);
                      setActiveConfidence(r.result.confidence);
                      setActiveModel(r.result.model === 'jpn_vert' ? 'jpn_vert' : 'jpn');
                      setActiveElapsedMs(r.result.elapsedMs);
                    }
                  }}
                  style={{
                    position: 'absolute',
                    left: `${r.nx * 100}%`,
                    top: `${r.ny * 100}%`,
                    width: `${r.nw * 100}%`,
                    height: `${r.nh * 100}%`,
                    border: activeRegionId === r.id ? '2px solid #E9D7AD' : '2px solid #8196AC',
                    background:
                      activeRegionId === r.id
                        ? 'rgba(233, 215, 173, 0.22)'
                        : 'rgba(129, 150, 172, 0.14)',
                    padding: 0,
                    cursor: 'pointer',
                  }}
                >
                  <span
                    style={{
                      position: 'absolute',
                      top: -2,
                      left: -2,
                      background: '#101C2B',
                      color: '#E9D7AD',
                      fontSize: 11,
                      padding: '1px 5px',
                      borderRadius: 3,
                    }}
                  >
                    #{r.order + 1}
                  </span>
                </button>
              ))}
              {draftRect ? (
                <div
                  style={{
                    position: 'absolute',
                    left: `${draftRect.nx * 100}%`,
                    top: `${draftRect.ny * 100}%`,
                    width: `${draftRect.nw * 100}%`,
                    height: `${draftRect.nh * 100}%`,
                    border: '2px dashed #E9D7AD',
                    background: 'rgba(233, 215, 173, 0.16)',
                    pointerEvents: 'none',
                  }}
                />
              ) : null}
            </div>
          ) : (
            <div className="yk-empty-state" style={{ padding: 36 }}>
              <strong>Kéo thả ảnh vào đây, dán (Ctrl+V), hoặc nhấn &ldquo;Nhập ảnh&rdquo;</strong>
              <span>Hỗ trợ PNG, JPEG, WebP (kiểm tra chữ ký tệp &amp; giới hạn kích thước trước khi giải mã).</span>
            </div>
          )}
        </div>

        <aside className="yk-manga-side">
          <div className="yk-entry-card" style={{ gap: 10 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <strong style={{ fontSize: 13.5 }}>Vùng chọn ({regions.length})</strong>
              <div style={{ display: 'flex', gap: 6 }}>
                {running ? (
                  <button
                    type="button"
                    className="yk-btn yk-btn-sm"
                    onClick={() => abortRef.current?.abort()}
                    data-testid="manga-cancel-ocr-btn"
                  >
                    {t.cancelOcrAction}
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      className="yk-btn yk-btn-primary yk-btn-sm"
                      disabled={!sourceBlob}
                      onClick={() => void runOcrOnTarget(activeRegion)}
                      data-testid="manga-run-ocr-btn"
                    >
                      {activeRegion ? `OCR vùng #${activeRegion.order + 1}` : 'OCR toàn ảnh'}
                    </button>
                    {regions.length > 1 ? (
                      <button
                        type="button"
                        className="yk-btn yk-btn-sm"
                        disabled={!sourceBlob}
                        onClick={() => void handleRunAllRegions()}
                      >
                        OCR tất cả
                      </button>
                    ) : null}
                  </>
                )}
              </div>
            </div>

            {running && progress ? (
              <div style={{ fontSize: 12, color: 'var(--yk-text-muted)' }}>
                {progress.status} ({Math.round(progress.progress * 100)}%)
              </div>
            ) : null}

            {regions.length > 0 ? (
              <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
                {regions.map((r, idx) => (
                  <li
                    key={r.id}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      padding: '5px 8px',
                      borderRadius: 6,
                      border:
                        activeRegionId === r.id
                          ? '1px solid var(--yk-accent)'
                          : '1px solid var(--yk-border)',
                      fontSize: 12,
                    }}
                  >
                    <button
                      type="button"
                      className="yk-btn yk-btn-sm"
                      onClick={() => setActiveRegionId(r.id)}
                    >
                      #{idx + 1}
                    </button>
                    <select
                      className="yk-select"
                      style={{ width: 'auto', fontSize: 11.5 }}
                      value={r.orientation}
                      onChange={(e) => {
                        const val = e.target.value as OcrOrientation;
                        setRegions((prev) =>
                          prev.map((item) => (item.id === r.id ? { ...item, orientation: val } : item)),
                        );
                      }}
                    >
                      <option value="auto">{t.ocrAuto}</option>
                      <option value="horizontal">{t.ocrHorizontal}</option>
                      <option value="vertical">{t.ocrVertical}</option>
                    </select>
                    <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {r.result?.editedText || 'Chưa OCR'}
                    </span>
                    <button
                      type="button"
                      className="yk-btn yk-btn-sm"
                      disabled={idx === 0}
                      onClick={() => moveRegion(r.id, -1)}
                      aria-label="Lên"
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      className="yk-btn yk-btn-sm"
                      disabled={idx === regions.length - 1}
                      onClick={() => moveRegion(r.id, 1)}
                      aria-label="Xuống"
                    >
                      ↓
                    </button>
                    <button
                      type="button"
                      className="yk-btn yk-btn-sm"
                      onClick={() => deleteRegion(r.id)}
                      aria-label="Xóa vùng"
                    >
                      ×
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <div style={{ fontSize: 12, color: 'var(--yk-text-subtle)' }}>
                Bạn có thể nhấn OCR toàn ảnh hoặc kéo chuột trên ảnh để thêm nhiều vùng chữ thủ công.
              </div>
            )}
          </div>

          <div className="yk-entry-card" style={{ gap: 10 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
              <strong style={{ fontSize: 13.5 }}>Kết quả OCR (chỉnh sửa thủ công)</strong>
              {activeConfidence !== null ? (
                <span className="yk-badge">
                  Tin cậy OCR: {activeConfidence.toFixed(1)}% · {activeModel}
                  {activeElapsedMs !== null ? ` · ${activeElapsedMs.toFixed(0)} ms` : ''}
                </span>
              ) : null}
            </div>
            <textarea
              className="yk-input yk-jp-serif"
              rows={4}
              value={editedText}
              onChange={(e) => setEditedText(e.target.value)}
              placeholder="Văn bản tiếng Nhật sau OCR..."
              data-testid="manga-ocr-output"
            />
            {activeRawText && activeRawText.trim() !== editedText.trim() ? (
              <details style={{ fontSize: 11.5, color: 'var(--yk-text-subtle)' }}>
                <summary style={{ cursor: 'pointer' }}>Xem kết quả OCR thô (chưa chỉnh sửa)</summary>
                <pre
                  style={{
                    margin: '6px 0 0',
                    whiteSpace: 'pre-wrap',
                    background: 'var(--yk-bg-canvas)',
                    padding: '6px 8px',
                    borderRadius: 6,
                    border: '1px solid var(--yk-border)',
                  }}
                >
                  {activeRawText}
                </pre>
              </details>
            ) : null}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
              <button
                type="button"
                className="yk-btn"
                disabled={!sourceBlob || running}
                onClick={() => {
                  const nextIdx = (retryIndex + 1) % RETRY_PRESET_STEPS.length;
                  const step = RETRY_PRESET_STEPS[nextIdx]!;
                  setRetryIndex(nextIdx);
                  setPresetId(step.presetId);
                  setOrientation(step.orientation);
                  setPreprocess({ ...step.config });
                  onNotice(`Đang thử lại OCR với bộ lọc: ${step.labelVi}`);
                  void runOcrOnTarget(activeRegion, {
                    orientation: step.orientation,
                    config: step.config,
                    presetId: step.presetId,
                  });
                }}
                data-testid="manga-retry-preset-btn"
              >
                Thử lại bộ lọc khác
              </button>
              <button
                type="button"
                className="yk-btn"
                disabled={!editedText.trim()}
                onClick={() => void handleLookup()}
                data-testid="manga-lookup-btn"
              >
                Tra từ điển
              </button>
              <button
                type="button"
                className="yk-btn"
                disabled={!editedText.trim() || translating}
                onClick={() => void handleTranslateBuiltIn()}
                title="Chỉ dùng Chrome Built-in Translator trên thiết bị (không dùng API key trên web)"
              >
                {translating ? 'Đang dịch...' : 'Dịch (Built-in)'}
              </button>
              <button
                type="button"
                className="yk-btn yk-btn-sm"
                disabled={!editedText}
                onClick={() => {
                  void navigator.clipboard?.writeText(editedText);
                  onNotice(t.copiedNotice);
                }}
              >
                {t.copyAction}
              </button>
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, fontSize: 12, alignItems: 'center' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                <input
                  type="checkbox"
                  checked={includeAttachment}
                  onChange={(e) => setIncludeAttachment(e.target.checked)}
                />
                Đính kèm ảnh vùng chọn (tùy chọn, cục bộ ≤512KB)
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                <input
                  type="checkbox"
                  checked={addToDeck}
                  onChange={(e) => setAddToDeck(e.target.checked)}
                />
                Thêm vào bộ thẻ:
              </label>
              {addToDeck ? (
                <select
                  className="yk-select"
                  style={{ width: 'auto', fontSize: 12 }}
                  value={selectedDeckId}
                  onChange={(e) => onSelectDeckId(e.target.value)}
                >
                  {decks.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </select>
              ) : null}
            </div>
          </div>

          {translationRes ? (
            <div className="yk-example-box" style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <span className="yk-badge yk-badge-jlpt">{t.aiGeneratedBadge}</span>
                <span className="yk-badge">{translationRes.providerId}</span>
              </div>
              {translationRes.translationVi ? (
                <div className="yk-meaning-vi">{translationRes.translationVi}</div>
              ) : null}
              {translationRes.translationEn ? (
                <div className="yk-meaning-en">{translationRes.translationEn}</div>
              ) : null}
            </div>
          ) : null}

          {lookupRes ? (
            <DictionaryResultView
              response={lookupRes}
              locale={locale}
              showFurigana
              showSinoVi
              showEnglish
              savedKeys={savedKeys}
              onSaveCandidate={handleSaveCandidate}
            />
          ) : null}
        </aside>
      </div>
    </section>
  );
}
