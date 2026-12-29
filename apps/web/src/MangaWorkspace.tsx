import {
  useCallback,
  useEffect,
  useMemo,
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
  computeAdjacentOverlayPlacements,
  createDecodedOcrBitmap,
  detectTextRegionsFromBlob,
  extractAndPreprocessRegionFromBitmap,
  isPredominantlyDarkBackground,
  OCR_PRESETS,
  OcrEngineError,
  renderRotatedPreviewBlob,
  RETRY_PRESET_STEPS,
  rotateNormalizedRect,
  sortRegionsReadingOrder,
  TesseractOcrProvider,
  validateImageBuffer,
  type CanvasDetectionReport,
  type DetectionSensitivity,
  type OcrProgressEvent,
  type OverlayReadingMode,
} from '@yakou/ocr-engine';
import { saveOcrVocabulary, type YakouDatabase } from '@yakou/storage';
import { ChromeBuiltInProvider } from '@yakou/translation-engine';
import { DictionaryResultView } from '@yakou/ui';

interface ManualRegion {
  id: string;
  order: number;
  nx: number;
  ny: number;
  nw: number;
  nh: number;
  orientation: OcrOrientation;
  polarity?: 'dark-on-light' | 'light-on-dark';
  source: 'manual' | 'heuristic';
  userEdited?: boolean;
  translationVi?: string;
  translationEn?: string;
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

// Low-memory note: per-region crops are extracted directly from a single decoded ImageBitmap
// via `extractAndPreprocessRegionFromBitmap` (no repeated full-page re-decoding).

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
  const resizeRef = useRef<{ id: string; startX: number; startY: number; origW: number; origH: number } | null>(null);
  const panOriginRef = useRef<{ x: number; y: number; px: number; py: number } | null>(null);

  const [sourceBlob, setSourceBlob] = useState<Blob | null>(null);
  const [workingBlob, setWorkingBlob] = useState<Blob | null>(null);
  const [sourceName, setSourceName] = useState<string>('');
  const [sourceDims, setSourceDims] = useState<{ width: number; height: number } | null>(null);
  const [boxSize, setBoxSize] = useState<{ width: number; height: number }>({ width: 0, height: 0 });
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [toolMode, setToolMode] = useState<'draw' | 'pan'>('draw');
  const [sensitivity, setSensitivity] = useState<DetectionSensitivity>('medium');
  const [detectionReport, setDetectionReport] = useState<CanvasDetectionReport | null>(null);
  const [detecting, setDetecting] = useState(false);

  // Original-first preset (Phase 5.3 benchmark-informed default for clean manga)
  const [presetId, setPresetId] = useState<OcrPresetId>('original');
  const [retryIndex, setRetryIndex] = useState(0);
  const [orientation, setOrientation] = useState<OcrOrientation>('auto');
  const [preprocess, setPreprocess] = useState<OcrPreprocessConfig>({
    ...DEFAULT_OCR_PREPROCESS_CONFIG,
    ...OCR_PRESETS.original.config,
  });

  const [regions, setRegions] = useState<ManualRegion[]>([]);
  const [activeRegionId, setActiveRegionId] = useState<string | null>(null);
  const [draftRect, setDraftRect] = useState<{ nx: number; ny: number; nw: number; nh: number } | null>(null);

  const [overlayMode, setOverlayMode] = useState<OverlayReadingMode>('bilingual');
  const [showOverlays, setShowOverlays] = useState(true);
  const [revealedIds, setRevealedIds] = useState<Set<string>>(() => new Set());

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

  // Track displayed image container size for non-overlapping overlay placement
  useEffect(() => {
    const el = imageBoxRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const cr = entries[0]?.contentRect;
      if (cr) setBoxSize({ width: cr.width, height: cr.height });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [previewUrl]);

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
        setWorkingBlob(blob);
        setSourceName(file.name);
        setSourceDims({ width: info.width, height: info.height });
        setPreprocess((p) => ({ ...p, rotation: 0 }));
        setDetectionReport(null);
        setPreviewUrl(url);
        setZoom(1);
        setPan({ x: 0, y: 0 });
        setRegions([]);
        setActiveRegionId(null);
        setRevealedIds(new Set());
        setEditedText('');
        setActiveRawText('');
        setActiveConfidence(null);
        setActiveElapsedMs(null);
        setActiveCropBlob(null);
        setLookupRes(null);
        setTranslationRes(null);

        try {
          const bm = await createDecodedOcrBitmap(blob);
          try {
            const sample = await extractAndPreprocessRegionFromBitmap(bm, null, OCR_PRESETS.original.config);
            if (isPredominantlyDarkBackground(sample.rawImageForHeuristic)) {
              onNotice(`Đã tải "${file.name}" (${info.width}×${info.height}px). Phát hiện nền tối — preset "Ảnh gốc" sẽ tự đảo màu vùng tối.`);
              return;
            }
          } finally {
            bm.close();
          }
        } catch {
          // Non-fatal
        }
        onNotice(`Đã tải "${file.name}" (${info.width}×${info.height}px). Nhấn "Tự động phát hiện vùng chữ" hoặc kéo chuột vẽ vùng.`);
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

  const handleRotate = async (nextRot: 0 | 90 | 180 | 270) => {
    if (!sourceBlob) return;
    const prevRot = preprocess.rotation;
    if (nextRot === prevRot) return;
    const delta = (((nextRot - prevRot) % 360) + 360) % 360 as 0 | 90 | 180 | 270;
    try {
      const rendered = await renderRotatedPreviewBlob(sourceBlob, nextRot);
      revokePreview();
      const url = URL.createObjectURL(rendered.blob);
      objectUrlRef.current = url;
      setWorkingBlob(rendered.blob);
      setPreviewUrl(url);
      setSourceDims({ width: rendered.width, height: rendered.height });
      setPreprocess((p) => ({ ...p, rotation: nextRot }));
      setRegions((prev) =>
        prev.map((r) => ({
          ...r,
          ...rotateNormalizedRect(r, delta),
          translationVi: undefined,
          translationEn: undefined,
          result: undefined,
        })),
      );
      setEditedText('');
      setActiveRawText('');
      setActiveConfidence(null);
      setActiveCropBlob(null);
      setTranslationRes(null);
      onNotice(`Đã xoay ảnh ${nextRot}° và căn chỉnh lại tọa độ vùng chọn.`);
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleAutoDetect = async (maxRegions = 24) => {
    const activeImg = workingBlob ?? sourceBlob;
    if (!activeImg) return;
    setDetecting(true);
    try {
      const report = await detectTextRegionsFromBlob(activeImg, { sensitivity, maxRegions });
      setDetectionReport(report);
      const mapped: ManualRegion[] = report.regions.map((c, idx) => ({
        id: c.regionId,
        order: idx,
        nx: c.x / Math.max(1, report.imageWidth),
        ny: c.y / Math.max(1, report.imageHeight),
        nw: Math.max(0.02, c.width / Math.max(1, report.imageWidth)),
        nh: Math.max(0.02, c.height / Math.max(1, report.imageHeight)),
        orientation: c.orientationHint,
        polarity: c.polarity,
        source: 'heuristic',
      }));
      setRegions(mapped);
      setActiveRegionId(mapped[0]?.id ?? null);
      setTranslationRes(null);
      onNotice(
        mapped.length > 0
          ? `Đã phát hiện ${mapped.length}/${report.totalDetectedCount} vùng chữ (Canvas cục bộ, ${report.elapsedMs.toFixed(0)} ms)${report.truncated ? ` — bị giới hạn, còn ${report.omittedCount} vùng chưa lấy.` : '.'}`
          : 'Không tự động phát hiện được vùng chữ rõ ràng. Thử tăng độ nhạy lên "Cao" hoặc kéo chọn vùng thủ công.',
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setDetecting(false);
    }
  };

  const handleSortRtl = () => {
    if (!sourceDims || regions.length <= 1) return;
    const sorted = sortRegionsReadingOrder(
      regions.map((r) => ({
        ...r,
        regionId: r.id,
        x: r.nx * sourceDims.width,
        y: r.ny * sourceDims.height,
        width: r.nw * sourceDims.width,
        height: r.nh * sourceDims.height,
      })),
      'rtl-vertical',
    );
    setRegions(
      sorted.map((s, idx) => ({
        id: s.id,
        order: idx,
        nx: s.nx,
        ny: s.ny,
        nw: s.nw,
        nh: s.nh,
        orientation: s.orientation,
        source: s.source,
        userEdited: s.userEdited,
        translationVi: s.translationVi,
        translationEn: s.translationEn,
        result: s.result,
      })),
    );
    onNotice('Đã sắp xếp vùng theo thứ tự đọc truyện Nhật (phải → trái, trên → dưới).');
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
    if (resizeRef.current) {
      const p = pointerToNormalized(e.clientX, e.clientY);
      if (!p) return;
      const rs = resizeRef.current;
      const dx = p.x - rs.startX;
      const dy = p.y - rs.startY;
      setRegions((prev) =>
        prev.map((r) =>
          r.id === rs.id
            ? {
                ...r,
                nw: Math.max(0.02, Math.min(1 - r.nx, rs.origW + dx)),
                nh: Math.max(0.02, Math.min(1 - r.ny, rs.origH + dy)),
              }
            : r,
        ),
      );
      return;
    }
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
    if (resizeRef.current) {
      resizeRef.current = null;
      return;
    }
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
      source: 'manual',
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
    const activeImg = workingBlob ?? sourceBlob;
    if (!activeImg) return;
    setRunning(true);
    setProgress({ stage: 'initializing-worker', progress: 0.05, status: 'Chuẩn bị...' });

    const provider = ensureProvider();
    const controller = new AbortController();
    abortRef.current = controller;
    const effConfig = override?.config ?? preprocess;
    const effPreset = override?.presetId ?? presetId;
    const effOrientation = override?.orientation ?? targetRegion?.orientation ?? orientation;

    let bitmap: ImageBitmap | null = null;
    try {
      bitmap = await createDecodedOcrBitmap(activeImg);
      const extracted = await extractAndPreprocessRegionFromBitmap(
        bitmap,
        targetRegion,
        { ...effConfig, rotation: 0 },
        {
          autoInvertDarkBubble: effPreset === 'original',
          knownPolarity: targetRegion?.polarity,
        },
      );
      setActiveCropBlob(extracted.rawCropBlob);

      const res = await provider.recognize(extracted.blob, {
        orientation: effOrientation,
        psm: effConfig.psm,
        rawImageForHeuristic: extracted.rawImageForHeuristic,
        signal: controller.signal,
        onProgress: (ev) => setProgress(ev),
      });

      // Clear stale translation when transcription changes
      if (res.text.trim() !== editedText.trim()) {
        setTranslationRes(null);
      }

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
            x: Math.round(targetRegion.nx * (sourceDims?.width ?? bitmap.width)),
            y: Math.round(targetRegion.ny * (sourceDims?.height ?? bitmap.height)),
            width: Math.max(1, Math.round(targetRegion.nw * (sourceDims?.width ?? bitmap.width))),
            height: Math.max(1, Math.round(targetRegion.nh * (sourceDims?.height ?? bitmap.height))),
          },
          rawText: res.rawText,
          editedText: res.text,
          confidence: res.confidence,
          model: res.model,
          orientation: res.orientation,
          elapsedMs: res.elapsedMs,
          engine: 'tesseract.js',
        };
        setRegions((prev) =>
          prev.map((r) =>
            r.id === targetRegion.id
              ? { ...r, result: regResult, userEdited: false, translationVi: undefined, translationEn: undefined }
              : r,
          ),
        );
      }

      onNotice(
        res.text
          ? `OCR hoàn tất (${res.model}, tin cậy ${res.confidence.toFixed(1)}%, ${res.elapsedMs.toFixed(0)} ms${extracted.autoInverted ? ', tự động đảo màu nền tối' : ''}).`
          : 'Không phát hiện chữ rõ ràng. Thử đổi hướng Ngang/Dọc hoặc "Thử lại bộ lọc khác".',
      );
    } catch (err) {
      if (err instanceof OcrEngineError && err.code === 'CANCELLED') {
        onNotice('Đã hủy OCR.');
      } else {
        onError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      bitmap?.close();
      setRunning(false);
      abortRef.current = null;
    }
  };

  const handleRunAllRegions = async () => {
    const activeImg = workingBlob ?? sourceBlob;
    if (!activeImg || regions.length === 0) {
      await runOcrOnTarget(null);
      return;
    }
    const ordered = [...regions].sort((a, b) => a.order - b.order);
    const collected: string[] = [];
    const provider = ensureProvider();
    const controller = new AbortController();
    abortRef.current = controller;
    setRunning(true);

    // Decode the page ONCE and reuse the single ImageBitmap across every region (low memory)
    let bitmap: ImageBitmap | null = null;
    try {
      bitmap = await createDecodedOcrBitmap(activeImg);
      for (const r of ordered) {
        // Preserve user-edited regions during batch re-runs!
        if (r.userEdited && r.result?.editedText) {
          collected.push(r.result.editedText);
          continue;
        }
        setActiveRegionId(r.id);
        const extracted = await extractAndPreprocessRegionFromBitmap(
          bitmap,
          r,
          { ...preprocess, rotation: 0 },
          {
            autoInvertDarkBubble: presetId === 'original',
            knownPolarity: r.polarity,
          },
        );
        const res = await provider.recognize(extracted.blob, {
          orientation: r.orientation,
          psm: preprocess.psm,
          rawImageForHeuristic: extracted.rawImageForHeuristic,
          signal: controller.signal,
          onProgress: (ev) => setProgress(ev),
        });
        if (res.text) collected.push(res.text);
        setRegions((prev) =>
          prev.map((item) =>
            item.id === r.id
              ? {
                  ...item,
                  userEdited: false,
                  translationVi: undefined,
                  translationEn: undefined,
                  result: {
                    regionId: r.id,
                    order: r.order,
                    rect: {
                      x: Math.round(r.nx * (sourceDims?.width ?? bitmap!.width)),
                      y: Math.round(r.ny * (sourceDims?.height ?? bitmap!.height)),
                      width: Math.max(1, Math.round(r.nw * (sourceDims?.width ?? bitmap!.width))),
                      height: Math.max(1, Math.round(r.nh * (sourceDims?.height ?? bitmap!.height))),
                    },
                    rawText: res.rawText,
                    editedText: res.text,
                    confidence: res.confidence,
                    model: res.model,
                    orientation: res.orientation,
                    elapsedMs: res.elapsedMs,
                    engine: 'tesseract.js',
                  },
                }
              : item,
          ),
        );
        setActiveModel(res.model);
        setActiveConfidence(res.confidence);
        setActiveElapsedMs(res.elapsedMs);
        setActiveRawText(res.rawText);
      }
      if (collected.length > 0) {
        setEditedText(collected.join('\n'));
        setTranslationRes(null);
        onNotice(`Đã nhận dạng ${collected.length}/${ordered.length} vùng (1 lần giải mã ảnh, giữ nguyên vùng đã sửa tay).`);
      }
    } catch (err) {
      if (err instanceof OcrEngineError && err.code === 'CANCELLED') {
        onNotice('Đã dừng OCR hàng loạt.');
      } else {
        onError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      bitmap?.close();
      setRunning(false);
      abortRef.current = null;
    }
  };

  const handleLookup = async (overrideText?: string) => {
    const clean = (overrideText ?? editedText).trim();
    if (!clean) return;
    const res = await dictEngine.lookup(clean, { limit: 8 });
    setLookupRes(res);
  };

  // Yakou Studio intentionally supports Chrome Built-in Translator ONLY (no Gemini keys on public web).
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
      if (activeRegionId) {
        setRegions((prev) =>
          prev.map((r) =>
            r.id === activeRegionId
              ? { ...r, translationVi: res.translationVi, translationEn: res.translationEn }
              : r,
          ),
        );
      }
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
        preprocess.adaptiveThreshold ||
        preprocess.denoise ||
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

  // Non-overlapping overlay layout computed against displayed container dimensions
  const overlayRegions = useMemo(
    () => regions.filter((r) => r.result?.editedText || r.translationVi || r.translationEn),
    [regions],
  );
  const overlayPlacements = useMemo(() => {
    if (!showOverlays || overlayRegions.length === 0 || boxSize.width < 120 || boxSize.height < 120) {
      return [];
    }
    return computeAdjacentOverlayPlacements(
      overlayRegions.map((r) => ({
        regionId: r.id,
        x: r.nx * boxSize.width,
        y: r.ny * boxSize.height,
        width: r.nw * boxSize.width,
        height: r.nh * boxSize.height,
        labelWidth: Math.min(190, Math.round(boxSize.width * 0.36)),
        labelHeight: overlayMode === 'bilingual' ? 78 : 56,
      })),
      { width: boxSize.width, height: boxSize.height, padding: 6 },
    );
  }, [boxSize.height, boxSize.width, overlayMode, overlayRegions, showOverlays]);

  const placementById = useMemo(
    () => new Map(overlayPlacements.map((p) => [p.regionId, p])),
    [overlayPlacements],
  );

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
              Phát hiện vùng chữ cục bộ (Canvas), nhận dạng ngang/dọc offline bằng Tesseract.js &amp; overlay tương tác (không tải ảnh lên máy chủ).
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
          className="yk-btn yk-btn-primary yk-btn-sm"
          disabled={!sourceBlob || detecting}
          onClick={() => void handleAutoDetect()}
          data-testid="manga-auto-detect-btn"
        >
          {detecting ? 'Đang quét...' : 'Tự động phát hiện vùng chữ'}
        </button>
        <select
          className="yk-select"
          style={{ width: 'auto' }}
          value={sensitivity}
          onChange={(e) => setSensitivity(e.target.value as DetectionSensitivity)}
          data-testid="manga-detect-sensitivity"
          aria-label="Độ nhạy phát hiện vùng"
        >
          <option value="low">Độ nhạy: Thấp</option>
          <option value="medium">Độ nhạy: Vừa</option>
          <option value="high">Độ nhạy: Cao</option>
        </select>
        {regions.length > 1 ? (
          <button type="button" className="yk-btn yk-btn-sm" onClick={handleSortRtl}>
            Sắp xếp phải→trái
          </button>
        ) : null}

        <button
          type="button"
          className={toolMode === 'draw' ? 'yk-btn yk-btn-primary yk-btn-sm' : 'yk-btn yk-btn-sm'}
          onClick={() => setToolMode('draw')}
        >
          Vẽ vùng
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
        <span style={{ fontSize: 12, minWidth: 40, textAlign: 'center' }}>{Math.round(zoom * 100)}%</span>
        <button
          type="button"
          className="yk-btn yk-btn-sm"
          onClick={() => setZoom((z) => Math.min(3, z + 0.25))}
        >
          +
        </button>

        <select
          className="yk-select"
          style={{ width: 'auto' }}
          value={String(preprocess.rotation)}
          disabled={!sourceBlob}
          onChange={(e) => void handleRotate(Number(e.target.value) as 0 | 90 | 180 | 270)}
          data-testid="manga-rotate-select"
          aria-label="Xoay ảnh"
        >
          <option value="0">Xoay: 0°</option>
          <option value="90">Xoay: 90°</option>
          <option value="180">Xoay: 180°</option>
          <option value="270">Xoay: 270°</option>
        </select>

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
              setPreprocess((p) => ({ ...def.config, rotation: p.rotation }));
            }
          }}
          data-testid="manga-preset-select"
        >
          <option value="original">Ảnh gốc + lề trắng</option>
          <option value="manga-vertical">Manga dọc (2× + khử nhiễu)</option>
          <option value="manga-horizontal">Manga ngang (2×)</option>
          <option value="small-text">Chữ nhỏ (thích ứng)</option>
          <option value="white-on-dark">Chữ trắng nền tối</option>
          <option value="default">Nhanh (mặc định)</option>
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
            setPreprocess((p) => ({ ...p, psm: 'auto' }));
          }}
          data-testid="manga-orientation-select"
        >
          <option value="auto">{t.ocrAuto}</option>
          <option value="horizontal">{t.ocrHorizontal} (jpn)</option>
          <option value="vertical">{t.ocrVertical} (jpn_vert)</option>
        </select>

        <select
          className="yk-select"
          style={{ width: 'auto' }}
          value={overlayMode}
          onChange={(e) => setOverlayMode(e.target.value as OverlayReadingMode)}
          data-testid="manga-overlay-mode-select"
          aria-label="Chế độ overlay"
        >
          <option value="immersion">Overlay: Immersion</option>
          <option value="bilingual">Overlay: Bilingual</option>
          <option value="translation">Overlay: Translation</option>
        </select>
        <button
          type="button"
          className="yk-btn yk-btn-sm"
          onClick={() => setShowOverlays((v) => !v)}
          data-testid="manga-toggle-overlays-btn"
        >
          {showOverlays ? 'Ẩn overlay' : 'Hiện overlay'}
        </button>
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
                onLoad={(e) => {
                  const r = e.currentTarget.getBoundingClientRect();
                  setBoxSize({ width: r.width / zoom, height: r.height / zoom });
                }}
                style={{
                  maxWidth: '100%',
                  maxHeight: '64vh',
                  display: 'block',
                }}
              />

              {regions.map((r) => (
                <div
                  key={r.id}
                  data-testid="manga-region-box"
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
                    border:
                      activeRegionId === r.id
                        ? '2px solid #E9D7AD'
                        : r.source === 'heuristic'
                          ? '2px dashed #60A5FA'
                          : '2px solid #8196AC',
                    background:
                      activeRegionId === r.id
                        ? 'rgba(233, 215, 173, 0.16)'
                        : 'rgba(96, 165, 250, 0.08)',
                    boxSizing: 'border-box',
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
                      fontSize: 10.5,
                      padding: '1px 4px',
                      borderRadius: 3,
                      pointerEvents: 'none',
                    }}
                  >
                    #{r.order + 1}
                  </span>
                  {activeRegionId === r.id ? (
                    <div
                      title="Kéo để đổi kích thước vùng"
                      onPointerDown={(ev) => {
                        ev.stopPropagation();
                        const p = pointerToNormalized(ev.clientX, ev.clientY);
                        if (!p) return;
                        resizeRef.current = {
                          id: r.id,
                          startX: p.x,
                          startY: p.y,
                          origW: r.nw,
                          origH: r.nh,
                        };
                        ev.currentTarget.setPointerCapture(ev.pointerId);
                      }}
                      style={{
                        position: 'absolute',
                        right: -4,
                        bottom: -4,
                        width: 10,
                        height: 10,
                        background: '#E9D7AD',
                        border: '1px solid #101C2B',
                        borderRadius: 2,
                        cursor: 'nwse-resize',
                      }}
                    />
                  ) : null}
                </div>
              ))}

              {/* Adjacent non-overlapping interactive overlay cards */}
              {showOverlays
                ? overlayRegions.map((r) => {
                    const p = placementById.get(r.id);
                    if (!p || p.placement === 'panel-fallback') return null;
                    const revealed = revealedIds.has(r.id);
                    const jpText = r.result?.editedText ?? '';
                    const trText = r.translationVi || r.translationEn;
                    return (
                      <div
                        key={`ov_${r.id}`}
                        data-testid="manga-overlay-card"
                        onClick={(ev) => ev.stopPropagation()}
                        style={{
                          position: 'absolute',
                          left: p.x,
                          top: p.y,
                          width: p.width,
                          maxHeight: 130,
                          overflowY: 'auto',
                          background: 'rgba(16, 28, 43, 0.93)',
                          color: '#F3EFE6',
                          border: '1px solid #E9D7AD',
                          borderRadius: 6,
                          padding: '4px 6px',
                          fontSize: 11,
                          lineHeight: 1.35,
                          zIndex: 5,
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 4 }}>
                          <span style={{ color: '#E9D7AD', fontWeight: 600 }}>#{r.order + 1}</span>
                          <button
                            type="button"
                            style={{
                              background: 'transparent',
                              border: 'none',
                              color: '#8196AC',
                              cursor: 'pointer',
                              fontSize: 10,
                              padding: 0,
                            }}
                            onClick={() =>
                              setRevealedIds((prev) => {
                                const next = new Set(prev);
                                if (next.has(r.id)) next.delete(r.id);
                                else next.add(r.id);
                                return next;
                              })
                            }
                          >
                            {revealed ? 'Ẩn gốc' : 'Gốc'}
                          </button>
                        </div>
                        {overlayMode === 'immersion' || overlayMode === 'bilingual' || revealed ? (
                          <button
                            type="button"
                            className="yk-jp-serif"
                            style={{
                              display: 'block',
                              background: 'transparent',
                              border: 'none',
                              color: '#F3EFE6',
                              padding: 0,
                              textAlign: 'left',
                              cursor: 'pointer',
                              fontSize: 11.5,
                            }}
                            onClick={() => {
                              setEditedText(jpText);
                              void handleLookup(jpText);
                            }}
                          >
                            {jpText}
                          </button>
                        ) : null}
                        {(overlayMode === 'bilingual' || overlayMode === 'translation') && !revealed ? (
                          <div style={{ color: '#E9D7AD', marginTop: 2, display: 'flex', flexDirection: 'column', gap: 1 }}>
                            {r.translationVi ? <div>{r.translationVi}</div> : null}
                            {r.translationEn ? (
                              <div style={{ color: '#cbd5e1', fontSize: 10.5 }}>{r.translationEn}</div>
                            ) : null}
                            {!trText ? <div>Chưa dịch</div> : null}
                          </div>
                        ) : null}
                      </div>
                    );
                  })
                : null}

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
              <span>Hỗ trợ PNG, JPEG, WebP. Sau khi tải, nhấn &ldquo;Tự động phát hiện vùng chữ&rdquo; hoặc vẽ thủ công.</span>
            </div>
          )}
        </div>

        <aside className="yk-manga-side">
          <div className="yk-entry-card" style={{ gap: 10 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <strong style={{ fontSize: 13.5 }}>Vùng chữ ({regions.length})</strong>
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
                        data-testid="manga-run-all-ocr-btn"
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

            {detectionReport?.truncated ? (
              <div
                className="yk-notice"
                data-testid="manga-detection-truncated-banner"
                style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, flexWrap: 'wrap', fontSize: 12 }}
              >
                <span>
                  Đã hiển thị {detectionReport.returnedCount}/{detectionReport.totalDetectedCount} vùng (giới hạn {detectionReport.maxRegions}, còn {detectionReport.omittedCount} vùng chưa lấy).
                </span>
                <button
                  type="button"
                  className="yk-btn yk-btn-sm"
                  onClick={() => void handleAutoDetect(48)}
                >
                  Quét lại tối đa 48 vùng
                </button>
              </div>
            ) : null}

            {overlayRegions.some((r) => placementById.get(r.id)?.placement === 'panel-fallback') ? (
              <div
                role="region"
                aria-label="Kết quả hiển thị trong bảng phụ do khung ảnh chật"
                style={{ fontSize: 11.5, background: 'var(--yk-bg-canvas)', border: '1px solid var(--yk-border)', borderRadius: 6, padding: '6px 8px' }}
              >
                <strong>Bảng kết quả phụ (tránh đè lên ảnh):</strong>
                {overlayRegions
                  .filter((r) => placementById.get(r.id)?.placement === 'panel-fallback')
                  .map((r) => (
                    <div key={`fb_${r.id}`} style={{ marginTop: 4 }}>
                      <button
                        type="button"
                        className="yk-jp-serif"
                        style={{ background: 'transparent', border: 'none', color: 'var(--yk-text)', padding: 0, cursor: 'pointer', textAlign: 'left' }}
                        onClick={() => {
                          if (r.result?.editedText) {
                            setEditedText(r.result.editedText);
                            void handleLookup(r.result.editedText);
                          }
                        }}
                      >
                        #{r.order + 1}: {r.result?.editedText}
                      </button>
                      {r.translationVi ? <div style={{ color: 'var(--yk-accent)' }}>{r.translationVi}</div> : null}
                    </div>
                  ))}
              </div>
            ) : null}

            {regions.length > 0 ? (
              <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 210, overflowY: 'auto' }}>
                {regions.map((r, idx) => (
                  <li
                    key={r.id}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 5,
                      padding: '5px 7px',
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
                      onClick={() => {
                        setActiveRegionId(r.id);
                        if (r.result) {
                          setEditedText(r.result.editedText);
                          setActiveRawText(r.result.rawText);
                          setActiveConfidence(r.result.confidence);
                        }
                      }}
                    >
                      #{idx + 1}
                    </button>
                    <select
                      className="yk-select"
                      style={{ width: 'auto', fontSize: 11 }}
                      value={r.orientation}
                      onChange={(e) => {
                        const val = e.target.value as OcrOrientation;
                        setRegions((prev) =>
                          prev.map((item) => (item.id === r.id ? { ...item, orientation: val } : item)),
                        );
                      }}
                    >
                      <option value="auto">Tự động</option>
                      <option value="horizontal">Ngang</option>
                      <option value="vertical">Dọc</option>
                    </select>
                    <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {r.result?.editedText || (r.source === 'heuristic' ? 'Tự động' : 'Thủ công')}
                    </span>
                    <button type="button" className="yk-btn yk-btn-sm" disabled={idx === 0} onClick={() => moveRegion(r.id, -1)}>
                      ↑
                    </button>
                    <button type="button" className="yk-btn yk-btn-sm" disabled={idx === regions.length - 1} onClick={() => moveRegion(r.id, 1)}>
                      ↓
                    </button>
                    <button type="button" className="yk-btn yk-btn-sm" onClick={() => deleteRegion(r.id)}>
                      ×
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <div style={{ fontSize: 12, color: 'var(--yk-text-subtle)' }}>
                Nhấn &ldquo;Tự động phát hiện vùng chữ&rdquo; hoặc kéo chuột trên ảnh để tạo vùng chọn thủ công.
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
              onChange={(e) => {
                const nextVal = e.target.value;
                setEditedText(nextVal);
                // Clear stale translation whenever user edits transcription
                setTranslationRes(null);
                if (activeRegionId) {
                  setRegions((prev) =>
                    prev.map((r) =>
                      r.id === activeRegionId
                        ? {
                            ...r,
                            userEdited: true,
                            translationVi: undefined,
                            translationEn: undefined,
                            result: r.result ? { ...r.result, editedText: nextVal } : undefined,
                          }
                        : r,
                    ),
                  );
                }
              }}
              placeholder="Văn bản tiếng Nhật sau OCR..."
              data-testid="manga-ocr-output"
            />
            {activeRawText && activeRawText.trim() !== editedText.trim() ? (
              <details style={{ fontSize: 11.5, color: 'var(--yk-text-subtle)' }}>
                <summary style={{ cursor: 'pointer' }}>Xem kết quả OCR thô (chưa chỉnh sửa)</summary>
                <pre style={{ margin: '6px 0 0', whiteSpace: 'pre-wrap', background: 'var(--yk-bg-canvas)', padding: '6px 8px', borderRadius: 6, border: '1px solid var(--yk-border)' }}>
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
