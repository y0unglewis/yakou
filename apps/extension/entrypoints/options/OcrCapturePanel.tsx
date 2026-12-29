import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
} from 'react';
import {
  DEFAULT_OCR_PREPROCESS_CONFIG,
  getMessages,
  MAX_OCR_ATTACHMENT_BYTES,
  type CreateVocabularyInput,
  type LookupResponse,
  type OcrOrientation,
  type OcrPreprocessConfig,
  type OcrPresetId,
  type OcrProvenance,
  type RuntimeMessage,
  type RuntimeResponse,
  type TranslationResult,
  type VisionOcrOperation,
  type VisionOcrRegionItem,
  type VisionOcrRequestSheet,
  type YakouSettings,
} from '@yakou/shared-types';
import {
  decodeBlobToRawRgba,
  OCR_PRESETS,
  OcrEngineError,
  planBatchedSheets,
  preprocessImageBlobToPngBlob,
  renderBatchedSheetsCanvas,
  RETRY_PRESET_STEPS,
  TesseractOcrProvider,
  validateImageBuffer,
  type OcrProgressEvent,
} from '@yakou/ocr-engine';
import { saveOcrVocabulary, type YakouDatabase } from '@yakou/storage';
import { ChromeBuiltInProvider } from '@yakou/translation-engine';
import { DictionaryResultView } from '@yakou/ui';

interface PendingOcrCropPayload {
  dataUrl: string;
  mimeType: 'image/png' | 'image/jpeg';
  width: number;
  height: number;
  byteLength: number;
  pageUrl: string;
  pageTitle?: string;
  capturedAt: string;
}

interface VisionRpcResult {
  requestId: string;
  succeededItems: VisionOcrRegionItem[];
  completedSheetIndices: number[];
  failedSheetIndices: number[];
  sheetErrors: Record<number, string>;
  totalUsage: {
    promptTokens: number;
    candidatesTokens: number;
    thoughtsTokens: number;
    totalTokens: number;
  };
  modelName?: string;
}

function sendMsg<T>(msg: RuntimeMessage): Promise<RuntimeResponse<T>> {
  return chrome.runtime.sendMessage(msg);
}

async function dataUrlToBlob(dataUrl: string): Promise<Blob> {
  const res = await fetch(dataUrl);
  return res.blob();
}

async function blobToSmallAttachment(
  blob: Blob,
): Promise<{
  mimeType: 'image/png' | 'image/jpeg';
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
      canvas.toBlob(resolve, 'image/jpeg', 0.85),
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

export interface OcrCapturePanelProps {
  db: YakouDatabase;
  settings: YakouSettings;
  onSaved: () => Promise<void>;
}

export function OcrCapturePanel({ db, settings, onSaved }: OcrCapturePanelProps) {
  const t = getMessages(settings.locale);
  const providerRef = useRef<TesseractOcrProvider | null>(null);
  const builtInRef = useRef<ChromeBuiltInProvider | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const previewUrlRef = useRef<string | null>(null);

  const [sourceBlob, setSourceBlob] = useState<Blob | null>(null);
  const [sourceDims, setSourceDims] = useState<{ width: number; height: number } | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [sourceMeta, setSourceMeta] = useState<{
    type: 'screenshot' | 'local-upload';
    title?: string;
    url?: string;
  } | null>(null);

  const [presetId, setPresetId] = useState<OcrPresetId>('manga-vertical');
  const [retryIndex, setRetryIndex] = useState(0);
  const [orientation, setOrientation] = useState<OcrOrientation>('vertical');
  const [preprocess, setPreprocess] = useState<OcrPreprocessConfig>({
    ...DEFAULT_OCR_PREPROCESS_CONFIG,
    ...OCR_PRESETS['manga-vertical'].config,
  });

  const [running, setRunning] = useState(false);
  const [visionRunning, setVisionRunning] = useState(false);
  const [activeVisionReqId, setActiveVisionReqId] = useState<string | null>(null);
  const [progress, setProgress] = useState<OcrProgressEvent | null>(null);
  const [rawOcrText, setRawOcrText] = useState('');
  const [editedText, setEditedText] = useState('');
  const [confidence, setConfidence] = useState<number | null>(null);
  const [usedEngine, setUsedEngine] = useState<'tesseract.js' | 'gemini-vision'>('tesseract.js');
  const [usedModel, setUsedModel] = useState<string>('jpn_vert');
  const [uncertain, setUncertain] = useState(false);
  const [uncertaintyReason, setUncertaintyReason] = useState<string | undefined>(undefined);
  const [elapsedMs, setElapsedMs] = useState<number | null>(null);
  const [failedVisionSheets, setFailedVisionSheets] = useState<VisionOcrRequestSheet[]>([]);
  const [visionOp, setVisionOp] = useState<VisionOcrOperation>('transcribe-and-translate');

  const [lookupRes, setLookupRes] = useState<LookupResponse | null>(null);
  const [translationRes, setTranslationRes] = useState<TranslationResult | null>(null);
  const [translating, setTranslating] = useState(false);
  const [includeAttachment, setIncludeAttachment] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const canUseVision =
    settings.ocr.mode !== 'local' && settings.ocr.externalImageConsent === true;

  const setPreviewFromBlob = (blob: Blob | null) => {
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current);
      previewUrlRef.current = null;
    }
    if (!blob) {
      setPreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(blob);
    previewUrlRef.current = url;
    setPreviewUrl(url);
  };

  useEffect(() => {
    void sendMsg<PendingOcrCropPayload | null>({ type: 'CONSUME_PENDING_OCR_CROP' }).then(
      async (res) => {
        if (!res.ok || !res.data) return;
        const blob = await dataUrlToBlob(res.data.dataUrl);
        setSourceBlob(blob);
        setSourceDims({ width: res.data.width, height: res.data.height });
        setPreviewFromBlob(blob);
        setSourceMeta({
          type: 'screenshot',
          title: res.data.pageTitle,
          url: res.data.pageUrl,
        });
        setNotice(
          `Đã nhận vùng chụp (${res.data.width}×${res.data.height}px). Nhấn "${t.runOcrAction}" để nhận dạng cục bộ.`,
        );
      },
    );

    return () => {
      abortRef.current?.abort();
      void providerRef.current?.terminate();
      builtInRef.current?.destroy();
      if (previewUrlRef.current) {
        URL.revokeObjectURL(previewUrlRef.current);
        previewUrlRef.current = null;
      }
    };
  }, [t.runOcrAction]);

  const acceptImageFile = async (file: File) => {
    setError(null);
    setNotice(null);
    setFailedVisionSheets([]);
    try {
      const buf = await file.arrayBuffer();
      const info = validateImageBuffer(buf);
      const blob = new Blob([buf], { type: info.mimeType });
      setSourceBlob(blob);
      setSourceDims({ width: info.width, height: info.height });
      setPreviewFromBlob(blob);
      setSourceMeta({ type: 'local-upload', title: file.name });
      setRawOcrText('');
      setEditedText('');
      setConfidence(null);
      setUncertain(false);
      setUncertaintyReason(undefined);
      setLookupRes(null);
      setTranslationRes(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) void acceptImageFile(file);
    e.target.value = '';
  };

  const handlePaste = (e: ClipboardEvent<HTMLDivElement>) => {
    const items = Array.from(e.clipboardData?.items ?? []);
    const imgItem = items.find((i) => i.type.startsWith('image/'));
    if (!imgItem) return;
    const file = imgItem.getAsFile();
    if (file) {
      e.preventDefault();
      void acceptImageFile(file);
    }
  };

  const handleRunOcr = async (
    override?: { orientation: OcrOrientation; config: OcrPreprocessConfig; presetId: OcrPresetId },
  ) => {
    if (!sourceBlob) return;
    setError(null);
    setNotice(null);
    setRunning(true);

    if (!providerRef.current) {
      providerRef.current = new TesseractOcrProvider({
        assetBaseUrl: chrome.runtime.getURL('ocr'),
        verifyIntegrity: true,
      });
    }

    const effOrientation = override?.orientation ?? orientation;
    const effConfig = override?.config ?? preprocess;
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const processed = await preprocessImageBlobToPngBlob(sourceBlob, effConfig);
      const rawRgba =
        effOrientation === 'auto' ? await decodeBlobToRawRgba(sourceBlob) : processed.imageData;

      const result = await providerRef.current.recognize(processed.blob, {
        orientation: effOrientation,
        psm: effConfig.psm,
        rawImageForHeuristic: rawRgba,
        signal: controller.signal,
        onProgress: (ev) => setProgress(ev),
      });

      setRawOcrText(result.rawText);
      setEditedText(result.text);
      setConfidence(result.confidence);
      setUsedEngine('tesseract.js');
      setUsedModel(result.model);
      setUncertain(false);
      setUncertaintyReason(undefined);
      setElapsedMs(result.elapsedMs);
      setNotice(
        result.text
          ? `Hoàn tất cục bộ bằng ${result.model} (${result.confidence.toFixed(1)}% độ tin cậy OCR, ${result.elapsedMs.toFixed(0)} ms).`
          : 'Không phát hiện văn bản rõ ràng. Thử "Thử lại bộ lọc khác" hoặc chuyển sang Gemini Vision (nếu đã bật).',
      );
    } catch (err) {
      if (err instanceof OcrEngineError && err.code === 'CANCELLED') {
        setNotice('Đã hủy OCR.');
      } else {
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setRunning(false);
      abortRef.current = null;
    }
  };

  const handleRunVision = async (
    operation: VisionOcrOperation,
    retrySheetsOnly?: VisionOcrRequestSheet[],
  ) => {
    if (!sourceBlob) return;
    if (!canUseVision) {
      setError(
        'Cần chọn chế độ Hybrid / Gemini Vision và bật đồng ý gửi ẢNH trong tab Dịch thuật.',
      );
      return;
    }
    setError(null);
    setNotice(null);
    setVisionRunning(true);
    setVisionOp(operation);

    try {
      let sheetsToSend: VisionOcrRequestSheet[];
      if (retrySheetsOnly && retrySheetsOnly.length > 0) {
        sheetsToSend = retrySheetsOnly;
      } else {
        const regionId = 'region-1';
        const plan = planBatchedSheets([
          {
            regionId,
            x: 0,
            y: 0,
            width: sourceDims?.width ?? 768,
            height: sourceDims?.height ?? 768,
            orientation,
          },
        ]);
        const crops = new Map<string, Blob>([[regionId, sourceBlob]]);
        const rendered = await renderBatchedSheetsCanvas(crops, plan);
        sheetsToSend = rendered.map(({ byteLength: _b, ...rest }) => rest);
      }

      const reqId = `vis_${Date.now().toString(36)}`;
      setActiveVisionReqId(reqId);
      const rpc = await sendMsg<VisionRpcResult>({
        type: 'VISION_OCR_REGIONS',
        operation,
        sheets: sheetsToSend,
        targets: settings.ocr.visionTargets,
        sessionLanguageHint: 'ja',
        requestId: reqId,
      });

      if (!rpc.ok) {
        setError(rpc.error);
        return;
      }

      const failedSet = new Set(rpc.data.failedSheetIndices);
      setFailedVisionSheets(sheetsToSend.filter((s) => failedSet.has(s.sheetIndex)));

      const first = rpc.data.succeededItems[0];
      if (first) {
        setRawOcrText(first.transcription);
        setEditedText(first.transcription);
        setConfidence(null); // Never fabricate numerical confidence for AI Vision
        setUsedEngine('gemini-vision');
        setUsedModel(rpc.data.modelName ?? settings.translation.geminiModel);
        setUncertain(Boolean(first.uncertain));
        setUncertaintyReason(first.uncertaintyReason);
        if (first.translationVi || first.translationEn) {
          setTranslationRes({
            providerId: 'gemini-byok',
            mode: 'gemini',
            operation: 'translate',
            modelName: rpc.data.modelName ?? settings.translation.geminiModel,
            translationVi: first.translationVi,
            translationEn: first.translationEn,
            cached: false,
            fallbackUsed: false,
            elapsedMs: 0,
            aiGenerated: true,
          });
        }
        setNotice(
          `Gemini Vision hoàn tất (${rpc.data.completedSheetIndices.length} lưới thành công` +
            `${rpc.data.failedSheetIndices.length > 0 ? `, ${rpc.data.failedSheetIndices.length} lỗi` : ''}).`,
        );
      } else if (rpc.data.failedSheetIndices.length > 0) {
        setError(Object.values(rpc.data.sheetErrors).join(' | '));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setVisionRunning(false);
      setActiveVisionReqId(null);
    }
  };

  const handleCancelVision = async () => {
    if (!activeVisionReqId) return;
    await sendMsg({ type: 'CANCEL_VISION_OCR', requestId: activeVisionReqId });
    setNotice('Đã gửi yêu cầu hủy Gemini Vision.');
  };

  const handleLookup = async () => {
    const clean = editedText.trim();
    if (!clean) return;
    setError(null);
    const res = await sendMsg<LookupResponse>({ type: 'LOOKUP_TEXT', text: clean, limit: 8 });
    if (res.ok) setLookupRes(res.data);
    else setError(res.error);
  };

  const handleTranslate = async (operation: 'translate' | 'explain') => {
    const clean = editedText.trim();
    if (!clean) return;
    setTranslating(true);
    setError(null);
    setTranslationRes(null);
    try {
      const targets = settings.translation.targets;
      if (settings.translation.mode === 'built-in') {
        if (operation === 'explain') {
          setError('Chế độ Built-in chỉ hỗ trợ dịch, không hỗ trợ giải thích ngữ pháp.');
          return;
        }
        if (!builtInRef.current) builtInRef.current = new ChromeBuiltInProvider();
        const res = await builtInRef.current.translate(
          {
            text: clean,
            sourceLanguage: 'ja',
            targets,
            operation: 'translate',
            userConsentedToExternalTransfer: false,
          },
          { requireUserActivation: true },
        );
        setTranslationRes(res);
        return;
      }

      const rpc = await sendMsg<TranslationResult>({
        type: operation === 'explain' ? 'EXPLAIN_TEXT' : 'TRANSLATE_TEXT',
        text: clean,
        targets,
      });
      if (rpc.ok) {
        setTranslationRes(rpc.data);
      } else if (rpc.fallbackEligible && operation === 'translate') {
        if (!builtInRef.current) builtInRef.current = new ChromeBuiltInProvider();
        const fb = await builtInRef.current.translate(
          {
            text: clean,
            sourceLanguage: 'ja',
            targets,
            operation: 'translate',
            userConsentedToExternalTransfer: false,
          },
          { requireUserActivation: true },
        );
        setTranslationRes({ ...fb, fallbackUsed: true, fallbackReason: rpc.error });
      } else {
        setError(rpc.error);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setTranslating(false);
    }
  };

  const handleSaveCandidate = async (input: CreateVocabularyInput) => {
    const provenance: OcrProvenance = {
      engine: usedEngine,
      engineVersion: usedEngine === 'tesseract.js' ? '7.0.0' : 'v1beta',
      model: usedModel,
      orientation,
      confidence: usedEngine === 'tesseract.js' ? confidence : null,
      uncertain: usedEngine === 'gemini-vision' ? uncertain : undefined,
      uncertaintyReason: usedEngine === 'gemini-vision' ? uncertaintyReason : undefined,
      preset: usedEngine === 'tesseract.js' ? presetId : undefined,
      rawText: rawOcrText.slice(0, 4000),
      corrected: editedText.trim() !== rawOcrText.trim(),
      preprocessed:
        usedEngine === 'tesseract.js' &&
        (preprocess.grayscale ||
          preprocess.invert ||
          preprocess.adaptiveThreshold ||
          preprocess.denoise ||
          preprocess.threshold !== null ||
          preprocess.rotation !== 0 ||
          preprocess.upscale !== 1 ||
          preprocess.padding > 0),
      capturedAt: new Date().toISOString(),
      sourceType: sourceMeta?.type ?? 'local-upload',
      sourceTitle: sourceMeta?.title,
    };

    const attachment =
      includeAttachment && sourceBlob ? await blobToSmallAttachment(sourceBlob) : null;

    const saved = await saveOcrVocabulary(
      db,
      {
        ...input,
        sentence: editedText.trim() || input.sentence,
        translationVi: translationRes?.translationVi ?? input.translationVi,
        translationEn: translationRes?.translationEn ?? input.translationEn,
        translationProvider: translationRes?.providerId ?? input.translationProvider,
        source: {
          url: sourceMeta?.url,
          title: sourceMeta?.title,
          capturedAt: new Date().toISOString(),
        },
        tags: [...new Set([...(input.tags ?? []), 'ocr'])],
      },
      {
        ocrProvenance: provenance,
        includeImageAttachment: Boolean(includeAttachment && attachment),
        attachment: attachment ?? undefined,
      },
    );
    await onSaved();
    setNotice(
      saved.duplicate
        ? `Từ "${saved.item.headword}" đã tồn tại (không tạo trùng).`
        : `Đã lưu "${saved.item.headword}" kèm nguồn OCR${saved.attachment ? ' và ảnh vùng chụp' : ''}.`,
    );
  };

  return (
    <section
      className="yk-entry-card"
      style={{ display: 'flex', flexDirection: 'column', gap: 14 }}
      onPaste={handlePaste}
      data-testid="ext-ocr-panel"
    >
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 10,
          alignItems: 'center',
        }}
      >
        <div>
          <h2 style={{ margin: 0, fontSize: 17 }}>
            OCR Tiếng Nhật ({settings.ocr.mode === 'local' ? 'Local Tesseract.js' : settings.ocr.mode})
          </h2>
          <p style={{ margin: '4px 0 0', fontSize: 12.5, color: 'var(--yk-text-subtle)' }}>
            Mặc định chạy cục bộ trên thiết bị. Ảnh chỉ gửi tới Gemini Vision khi bạn chọn chế độ Hybrid / Vision và bật đồng ý gửi ảnh riêng biệt.
          </p>
        </div>
        <label className="yk-btn" style={{ cursor: 'pointer' }}>
          Chọn ảnh (PNG/JPEG/WebP)
          <input
            type="file"
            accept="image/png,image/jpeg,image/webp"
            hidden
            onChange={handleFileChange}
          />
        </label>
      </div>

      {notice ? <div className="yk-notice">{notice}</div> : null}
      {error ? <div className="yk-notice yk-notice-error">{error}</div> : null}

      {previewUrl ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div
            style={{
              background: 'var(--yk-bg-canvas)',
              border: '1px solid var(--yk-border)',
              borderRadius: 8,
              padding: 10,
              textAlign: 'center',
              maxHeight: 320,
              overflow: 'auto',
            }}
          >
            <img
              src={previewUrl}
              alt="Vùng chụp OCR"
              style={{
                maxWidth: '100%',
                maxHeight: 290,
                objectFit: 'contain',
                transform: `rotate(${preprocess.rotation}deg)`,
              }}
            />
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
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
              aria-label="Bộ lọc OCR"
            >
              <option value="manga-vertical">Manga dọc</option>
              <option value="manga-horizontal">Manga ngang</option>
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
                // Reset PSM to 'auto' so horizontal uses PSM 6 and vertical uses PSM 5 cleanly
                setPreprocess((p) => ({ ...p, psm: 'auto' }));
              }}
              aria-label="Hướng chữ OCR"
            >
              <option value="auto">{t.ocrAuto}</option>
              <option value="horizontal">{t.ocrHorizontal} (jpn)</option>
              <option value="vertical">{t.ocrVertical} (jpn_vert)</option>
            </select>

            <label style={{ fontSize: 12.5, display: 'flex', alignItems: 'center', gap: 4 }}>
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
            <label style={{ fontSize: 12.5, display: 'flex', alignItems: 'center', gap: 4 }}>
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
            <label style={{ fontSize: 12.5, display: 'flex', alignItems: 'center', gap: 4 }}>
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
            <button
              type="button"
              className="yk-btn yk-btn-sm"
              onClick={() =>
                setPreprocess((p) => ({
                  ...p,
                  rotation: (((p.rotation + 90) % 360) as 0 | 90 | 180 | 270),
                }))
              }
            >
              Xoay {preprocess.rotation}°
            </button>

            {running ? (
              <button
                type="button"
                className="yk-btn"
                onClick={() => abortRef.current?.abort()}
                data-testid="ext-ocr-cancel-btn"
              >
                {t.cancelOcrAction}
              </button>
            ) : (
              <button
                type="button"
                className="yk-btn yk-btn-primary"
                onClick={() => void handleRunOcr()}
                data-testid="ext-ocr-run-btn"
              >
                {t.runOcrAction}
              </button>
            )}

            <button
              type="button"
              className="yk-btn"
              disabled={running}
              onClick={() => {
                const nextIdx = (retryIndex + 1) % RETRY_PRESET_STEPS.length;
                const step = RETRY_PRESET_STEPS[nextIdx]!;
                setRetryIndex(nextIdx);
                setPresetId(step.presetId);
                setOrientation(step.orientation);
                setPreprocess({ ...step.config });
                setNotice(`Đang thử lại bộ lọc: ${step.labelVi}`);
                void handleRunOcr({
                  orientation: step.orientation,
                  config: step.config,
                  presetId: step.presetId,
                });
              }}
            >
              Thử lại bộ lọc
            </button>
          </div>

          {canUseVision ? (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
              {visionRunning ? (
                <button
                  type="button"
                  className="yk-btn yk-btn-danger"
                  onClick={() => void handleCancelVision()}
                >
                  Hủy Gemini Vision
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    className="yk-btn"
                    onClick={() => void handleRunVision('transcribe')}
                    data-testid="ext-vision-transcribe-btn"
                  >
                    Gemini Vision: Chỉ chép chữ
                  </button>
                  <button
                    type="button"
                    className="yk-btn"
                    onClick={() => void handleRunVision('transcribe-and-translate')}
                    data-testid="ext-vision-translate-btn"
                  >
                    Gemini Vision: Chép &amp; Dịch
                  </button>
                  {failedVisionSheets.length > 0 ? (
                    <button
                      type="button"
                      className="yk-btn"
                      onClick={() => void handleRunVision(visionOp, failedVisionSheets)}
                    >
                      Thử lại {failedVisionSheets.length} lưới lỗi
                    </button>
                  ) : null}
                </>
              )}
            </div>
          ) : null}

          {progress && running ? (
            <div style={{ fontSize: 12.5, color: 'var(--yk-text-muted)' }}>
              {progress.status} ({Math.round(progress.progress * 100)}%)
            </div>
          ) : null}
        </div>
      ) : (
        <div className="yk-empty-state" style={{ padding: 28 }}>
          Nhấn &ldquo;{t.screenshotOcrAction}&rdquo; từ popup extension, dán ảnh (Ctrl+V), hoặc chọn tệp PNG/JPEG/WebP cục bộ.
        </div>
      )}

      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 6,
          }}
        >
          <strong style={{ fontSize: 13 }}>Văn bản nhận dạng (có thể chỉnh sửa trước khi dịch)</strong>
          <span className="yk-badge">
            {usedEngine === 'tesseract.js' && confidence !== null
              ? `OCR cục bộ: ${confidence.toFixed(1)}% · ${usedModel}`
              : usedEngine === 'gemini-vision'
                ? `Gemini Vision (${usedModel})${uncertain ? ' · Không chắc chắn' : ''}`
                : 'Chưa chạy OCR'}
            {elapsedMs !== null && usedEngine === 'tesseract.js'
              ? ` · ${elapsedMs.toFixed(0)} ms`
              : ''}
          </span>
        </div>
        {usedEngine === 'gemini-vision' && uncertain && uncertaintyReason ? (
          <div className="yk-notice" style={{ fontSize: 12 }}>
            Lưu ý từ Vision: {uncertaintyReason}
          </div>
        ) : null}
        <textarea
          className="yk-input yk-jp-serif"
          rows={4}
          value={editedText}
          onChange={(e) => setEditedText(e.target.value)}
          placeholder="Văn bản tiếng Nhật sau OCR sẽ hiển thị ở đây..."
          data-testid="ext-ocr-text-output"
        />
        {rawOcrText && rawOcrText.trim() !== editedText.trim() ? (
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
              {rawOcrText}
            </pre>
          </details>
        ) : null}

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
          <button
            type="button"
            className="yk-btn"
            disabled={!editedText.trim()}
            onClick={() => void handleLookup()}
          >
            Tra từ điển cục bộ
          </button>
          <button
            type="button"
            className="yk-btn"
            disabled={!editedText.trim() || translating}
            onClick={() => void handleTranslate('translate')}
          >
            {translating ? 'Đang dịch...' : t.translateAction}
          </button>
          {settings.translation.mode !== 'built-in' ? (
            <button
              type="button"
              className="yk-btn"
              disabled={!editedText.trim() || translating}
              onClick={() => void handleTranslate('explain')}
            >
              {t.explainAction}
            </button>
          ) : null}
          <label
            style={{
              fontSize: 12,
              display: 'flex',
              alignItems: 'center',
              gap: 4,
              marginLeft: 'auto',
            }}
          >
            <input
              type="checkbox"
              checked={includeAttachment}
              onChange={(e) => setIncludeAttachment(e.target.checked)}
            />
            Đính kèm ảnh vùng chụp khi lưu từ (tùy chọn, cục bộ)
          </label>
        </div>
      </div>

      {translationRes ? (
        <div className="yk-example-box" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <span className="yk-badge yk-badge-jlpt">{t.aiGeneratedBadge}</span>
            <span className="yk-badge">{translationRes.providerId}</span>
            {translationRes.fallbackUsed ? <span className="yk-badge">{t.fallbackBadge}</span> : null}
          </div>
          {translationRes.translationVi ? (
            <div className="yk-meaning-vi">{translationRes.translationVi}</div>
          ) : null}
          {translationRes.translationEn ? (
            <div className="yk-meaning-en">{translationRes.translationEn}</div>
          ) : null}
          {translationRes.grammarPoints && translationRes.grammarPoints.length > 0 ? (
            <ul style={{ margin: '4px 0 0 18px', fontSize: 12.5 }}>
              {translationRes.grammarPoints.map((g, i) => (
                <li key={i}>
                  <strong>{g.pattern}</strong>: {g.explanation}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      {lookupRes ? (
        <DictionaryResultView
          response={lookupRes}
          locale={settings.locale}
          showFurigana={settings.showFurigana}
          showSinoVi={settings.showSinoVi}
          showEnglish={settings.showEnglish}
          onSaveCandidate={handleSaveCandidate}
        />
      ) : null}
    </section>
  );
}
