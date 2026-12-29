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
  type OcrCaptureGeometry,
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
  buildVisionRetryFingerprint,
  computePendingRetryRegionIds,
  createDecodedOcrBitmap,
  detectTextRegionsFromBlob,
  extractAndPreprocessRegionFromBitmap,
  OCR_PRESETS,
  OcrEngineError,
  planBatchedSheets,
  releaseCanvas,
  renderBatchedSheetsCanvas,
  RETRY_PRESET_STEPS,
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

interface PendingOcrCropPayload {
  dataUrl: string;
  mimeType: 'image/png' | 'image/jpeg';
  width: number;
  height: number;
  byteLength: number;
  pageUrl: string;
  pageTitle?: string;
  capturedAt: string;
  sourceTabId?: number;
  sourceOrigin?: string;
  cropRect?: { x: number; y: number; width: number; height: number };
  captureGeometry?: OcrCaptureGeometry;
}

interface ExtRegion {
  id: string;
  order: number;
  nx: number;
  ny: number;
  nw: number;
  nh: number;
  orientation: OcrOrientation;
  polarity?: 'dark-on-light' | 'light-on-dark';
  source: 'manual' | 'heuristic';
  selectedForVision: boolean;
  userEdited?: boolean;
  rawText: string;
  text: string;
  translationVi?: string;
  translationEn?: string;
  confidence: number | null;
  engine?: 'tesseract.js' | 'gemini-vision';
  model?: string;
  uncertain?: boolean;
  uncertaintyReason?: string;
}

interface VisionRpcResult {
  requestId: string;
  succeededItems: VisionOcrRegionItem[];
  completedSheetIndices: number[];
  incompleteSheetIndices: number[];
  failedSheetIndices: number[];
  unsentSheetIndices: number[];
  missingRegionIds: string[];
  sheetErrors: Record<number, string>;
  stoppedReason?: string;
  logicalBatchCount: number;
  apiRequestCount: number;
  inFlightAtRateLimitCount: number;
  queuedSkippedCount: number;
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

async function cropRegionFromBitmap(
  bitmap: ImageBitmap,
  region: ExtRegion,
): Promise<{ blob: Blob; width: number; height: number }> {
  const sx = Math.max(0, Math.floor(region.nx * bitmap.width));
  const sy = Math.max(0, Math.floor(region.ny * bitmap.height));
  const sw = Math.max(1, Math.min(bitmap.width - sx, Math.ceil(region.nw * bitmap.width)));
  const sh = Math.max(1, Math.min(bitmap.height - sy, Math.ceil(region.nh * bitmap.height)));
  const crop = document.createElement('canvas');
  crop.width = sw;
  crop.height = sh;
  try {
    const cctx = crop.getContext('2d');
    if (!cctx) throw new Error('Unable to initialize crop canvas.');
    cctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, sw, sh);
    const blob = await new Promise<Blob>((resolve, reject) => {
      crop.toBlob((b) => (b ? resolve(b) : reject(new Error('Failed to crop region.'))), 'image/png');
    });
    return { blob, width: sw, height: sh };
  } finally {
    releaseCanvas(crop);
  }
}

async function blobToSmallAttachment(blob: Blob): Promise<{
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
  const [sourceRevision, setSourceRevision] = useState(0);
  const [sourceDims, setSourceDims] = useState<{ width: number; height: number } | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [sourceMeta, setSourceMeta] = useState<{
    type: 'screenshot' | 'local-upload';
    title?: string;
    url?: string;
    sourceTabId?: number;
    sourceOrigin?: string;
    cropRect?: { x: number; y: number; width: number; height: number };
    captureGeometry?: OcrCaptureGeometry;
  } | null>(null);

  const [sensitivity, setSensitivity] = useState<DetectionSensitivity>('medium');
  const [detectionReport, setDetectionReport] = useState<CanvasDetectionReport | null>(null);
  const [regions, setRegions] = useState<ExtRegion[]>([]);
  const [activeRegionId, setActiveRegionId] = useState<string | null>(null);

  const [presetId, setPresetId] = useState<OcrPresetId>('original');
  const [retryIndex, setRetryIndex] = useState(0);
  const [orientation, setOrientation] = useState<OcrOrientation>('auto');
  const [preprocess, setPreprocess] = useState<OcrPreprocessConfig>({
    ...DEFAULT_OCR_PREPROCESS_CONFIG,
    ...OCR_PRESETS.original.config,
  });

  const [running, setRunning] = useState(false);
  const [visionRunning, setVisionRunning] = useState(false);
  const [activeVisionReqId, setActiveVisionReqId] = useState<string | null>(null);
  const [progress, setProgress] = useState<OcrProgressEvent | null>(null);
  const [rawOcrText, setRawOcrText] = useState('');
  const [editedText, setEditedText] = useState('');
  const [confidence, setConfidence] = useState<number | null>(null);
  const [usedEngine, setUsedEngine] = useState<'tesseract.js' | 'gemini-vision'>('tesseract.js');
  const [usedModel, setUsedModel] = useState<string>('jpn');
  const [uncertain, setUncertain] = useState(false);
  const [uncertaintyReason, setUncertaintyReason] = useState<string | undefined>(undefined);
  const [elapsedMs, setElapsedMs] = useState<number | null>(null);
  const [retryRegionIds, setRetryRegionIds] = useState<string[]>([]);
  const [retryFingerprint, setRetryFingerprint] = useState<string>('');
  const [visionOp, setVisionOp] = useState<VisionOcrOperation>('transcribe-and-translate');
  const [overlayMode, setOverlayMode] = useState<OverlayReadingMode>('bilingual');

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
        setSourceRevision((n) => n + 1);
        setSourceDims({ width: res.data.width, height: res.data.height });
        setPreviewFromBlob(blob);
        setSourceMeta({
          type: 'screenshot',
          title: res.data.pageTitle,
          url: res.data.pageUrl,
          sourceTabId: res.data.sourceTabId,
          sourceOrigin: res.data.sourceOrigin,
          cropRect: res.data.cropRect,
          captureGeometry: res.data.captureGeometry,
        });
        setNotice(
          `Đã nhận vùng chụp (${res.data.width}×${res.data.height}px). Nhấn "Tự động phát hiện vùng chữ" hoặc "${t.runOcrAction}".`,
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
    setRetryRegionIds([]);
    setRetryFingerprint('');
    setDetectionReport(null);
    setRegions([]);
    setActiveRegionId(null);
    try {
      const buf = await file.arrayBuffer();
      const info = validateImageBuffer(buf);
      const blob = new Blob([buf], { type: info.mimeType });
      setSourceBlob(blob);
      setSourceRevision((n) => n + 1);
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

  const currentRetryFingerprint = buildVisionRetryFingerprint({
    sourceRevision,
    rotation: preprocess.rotation,
    operation: visionOp,
    regions,
  });

  // Automatically invalidate outdated selective Vision retry state when inputs change
  useEffect(() => {
    if (retryRegionIds.length > 0 && retryFingerprint && retryFingerprint !== currentRetryFingerprint) {
      setRetryRegionIds([]);
      setRetryFingerprint('');
    }
  }, [currentRetryFingerprint, retryFingerprint, retryRegionIds.length]);

  const handleAutoDetect = async (maxRegions = 24) => {
    if (!sourceBlob) return;
    setError(null);
    setRetryRegionIds([]);
    setRetryFingerprint('');
    try {
      const report = await detectTextRegionsFromBlob(sourceBlob, { sensitivity, maxRegions });
      setDetectionReport(report);
      const mapped: ExtRegion[] = report.regions.map((c, idx) => ({
        id: c.regionId,
        order: idx,
        nx: c.x / Math.max(1, report.imageWidth),
        ny: c.y / Math.max(1, report.imageHeight),
        nw: Math.max(0.02, c.width / Math.max(1, report.imageWidth)),
        nh: Math.max(0.02, c.height / Math.max(1, report.imageHeight)),
        orientation: c.orientationHint,
        polarity: c.polarity,
        source: 'heuristic',
        selectedForVision: true,
        rawText: '',
        text: '',
        confidence: null,
      }));
      setRegions(mapped);
      setActiveRegionId(mapped[0]?.id ?? null);
      setNotice(
        mapped.length > 0
          ? `Đã phát hiện ${mapped.length}/${report.totalDetectedCount} vùng chữ (${report.elapsedMs.toFixed(0)} ms)${report.truncated ? ` · còn ${report.omittedCount} vùng bị giới hạn.` : '.'}`
          : 'Không tự động phát hiện vùng chữ rõ ràng. Thử độ nhạy Cao hoặc chạy OCR toàn vùng.',
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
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

    const effConfig = override?.config ?? preprocess;
    const effPreset = override?.presetId ?? presetId;
    const effOrientation = override?.orientation ?? orientation;
    const controller = new AbortController();
    abortRef.current = controller;

    // Decode source image ONCE per run for low-memory incremental region cropping
    let bitmap: ImageBitmap | null = null;
    try {
      bitmap = await createDecodedOcrBitmap(sourceBlob);
      if (regions.length > 0 && !override) {
        const ordered = sortRegionsReadingOrder(
          regions.map((r) => ({
            ...r,
            regionId: r.id,
            x: r.nx * (sourceDims?.width ?? bitmap!.width),
            y: r.ny * (sourceDims?.height ?? bitmap!.height),
            width: r.nw * (sourceDims?.width ?? bitmap!.width),
            height: r.nh * (sourceDims?.height ?? bitmap!.height),
          })),
          'rtl-vertical',
        );
        const updated: ExtRegion[] = [];
        for (const r of ordered) {
          if (r.userEdited && r.text) {
            updated.push(r);
            continue;
          }
          const extracted = await extractAndPreprocessRegionFromBitmap(
            bitmap,
            r,
            { ...effConfig, rotation: 0 },
            { autoInvertDarkBubble: effPreset === 'original', knownPolarity: r.polarity },
          );
          const res = await providerRef.current.recognize(extracted.blob, {
            orientation: r.orientation,
            psm: effConfig.psm,
            rawImageForHeuristic: extracted.rawImageForHeuristic,
            signal: controller.signal,
            onProgress: (ev) => setProgress(ev),
          });
          updated.push({
            ...r,
            rawText: res.rawText,
            text: res.text,
            confidence: res.confidence,
            engine: 'tesseract.js',
            model: res.model,
            userEdited: false,
            translationVi: undefined,
            translationEn: undefined,
          });
        }
        const reindexed = updated.map((u, idx) => ({ ...u, order: idx }));
        setRegions(reindexed);
        const joined = reindexed.map((u) => u.text).filter(Boolean).join('\n');
        if (joined !== editedText) setTranslationRes(null);
        setEditedText(joined);
        setRawOcrText(reindexed.map((u) => u.rawText).filter(Boolean).join('\n'));
        setUsedEngine('tesseract.js');
        setNotice(`Đã nhận dạng cục bộ ${reindexed.length} vùng (1 lần giải mã ảnh, giữ nguyên vùng đã sửa tay).`);
        return;
      }

      const extracted = await extractAndPreprocessRegionFromBitmap(
        bitmap,
        null,
        { ...effConfig, rotation: 0 },
        { autoInvertDarkBubble: effPreset === 'original' },
      );

      const result = await providerRef.current.recognize(extracted.blob, {
        orientation: effOrientation,
        psm: effConfig.psm,
        rawImageForHeuristic: extracted.rawImageForHeuristic,
        signal: controller.signal,
        onProgress: (ev) => setProgress(ev),
      });

      if (result.text.trim() !== editedText.trim()) {
        setTranslationRes(null);
      }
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
          ? `Hoàn tất cục bộ bằng ${result.model} (${result.confidence.toFixed(1)}% độ tin cậy OCR, ${result.elapsedMs.toFixed(0)} ms${extracted.autoInverted ? ', tự động đảo màu nền tối' : ''}).`
          : 'Không phát hiện văn bản rõ ràng. Thử "Thử lại bộ lọc" hoặc Gemini Vision (nếu đã bật).',
      );
    } catch (err) {
      if (err instanceof OcrEngineError && err.code === 'CANCELLED') {
        setNotice('Đã hủy OCR.');
      } else {
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      bitmap?.close();
      setRunning(false);
      abortRef.current = null;
    }
  };

  const handleRunVision = async (
    operation: VisionOcrOperation,
    onlyRegionIds?: string[],
  ) => {
    if (!sourceBlob) return;
    if (!canUseVision) {
      setError('Cần chọn chế độ Hybrid / Gemini Vision và bật đồng ý gửi ẢNH trong tab Dịch thuật.');
      return;
    }
    setError(null);
    setNotice(null);
    setVisionRunning(true);
    setVisionOp(operation);

    let bitmap: ImageBitmap | null = null;
    try {
      let sheetsToSend: VisionOcrRequestSheet[];
      const targetFilter = onlyRegionIds && onlyRegionIds.length > 0 ? new Set(onlyRegionIds) : null;
      const selectedRegions = regions.filter((r) =>
        targetFilter ? targetFilter.has(r.id) && !r.userEdited : r.selectedForVision,
      );

      if (regions.length > 0 && selectedRegions.length === 0) {
        setError(
          targetFilter
            ? 'Không còn vùng thiếu nào cần thử lại (các vùng còn lại đã có kết quả hoặc đã sửa tay).'
            : 'Hãy chọn ít nhất 1 vùng chữ để gửi tới Gemini Vision.',
        );
        setRetryRegionIds([]);
        setRetryFingerprint('');
        return;
      }

      if (selectedRegions.length > 0) {
        bitmap = await createDecodedOcrBitmap(sourceBlob);
        const crops = new Map<string, Blob>();
        const boxes = [];
        for (const r of selectedRegions) {
          const c = await cropRegionFromBitmap(bitmap, r);
          crops.set(r.id, c.blob);
          boxes.push({
            regionId: r.id,
            x: r.nx * (sourceDims?.width ?? bitmap.width),
            y: r.ny * (sourceDims?.height ?? bitmap.height),
            width: c.width,
            height: c.height,
            orientation: r.orientation,
          });
        }
        const plan = planBatchedSheets(boxes);
        const rendered = await renderBatchedSheetsCanvas(crops, plan);
        sheetsToSend = rendered.map(({ byteLength: _b, ...rest }) => rest);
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

      // Build missing-only retry list: NEVER resend successfully recognized or user-edited regions!
      const editedSet = new Set(regions.filter((r) => r.userEdited && r.text).map((r) => r.id));
      const pendingIds = computePendingRetryRegionIds(sheetsToSend, rpc.data, editedSet);
      setRetryRegionIds(pendingIds);
      setRetryFingerprint(
        pendingIds.length > 0
          ? buildVisionRetryFingerprint({
              sourceRevision,
              rotation: preprocess.rotation,
              operation,
              regions,
            })
          : '',
      );

      const byId = new Map(rpc.data.succeededItems.map((i) => [i.regionId, i]));
      if (regions.length > 0 && byId.size > 0) {
        const mergedRegions = regions.map((r) => {
          if (r.userEdited && r.text) return r;
          const hit = byId.get(r.id);
          if (!hit) return r;
          return {
            ...r,
            rawText: hit.transcription,
            text: hit.transcription,
            translationVi: hit.translationVi,
            translationEn: hit.translationEn,
            confidence: null,
            engine: 'gemini-vision' as const,
            model: rpc.data.modelName ?? settings.translation.geminiModel,
            uncertain: hit.uncertain,
            uncertaintyReason: hit.uncertaintyReason,
          };
        });
        setRegions(mergedRegions);
        setEditedText(mergedRegions.map((r) => r.text).filter(Boolean).join('\n'));
        setRawOcrText(mergedRegions.map((r) => r.rawText).filter(Boolean).join('\n'));
      } else if (rpc.data.succeededItems.length > 0) {
        const joinedJp = rpc.data.succeededItems.map((i) => i.transcription).join('\n');
        const joinedVi = rpc.data.succeededItems.map((i) => i.translationVi).filter(Boolean).join('\n');
        const joinedEn = rpc.data.succeededItems.map((i) => i.translationEn).filter(Boolean).join('\n');
        setRawOcrText(joinedJp);
        setEditedText(joinedJp);
        if (joinedVi || joinedEn) {
          setTranslationRes({
            providerId: 'gemini-byok',
            mode: 'gemini',
            operation: 'translate',
            modelName: rpc.data.modelName ?? settings.translation.geminiModel,
            translationVi: joinedVi || undefined,
            translationEn: joinedEn || undefined,
            cached: false,
            fallbackUsed: false,
            elapsedMs: 0,
            aiGenerated: true,
          });
        }
      }

      setConfidence(null);
      setUsedEngine('gemini-vision');
      setUsedModel(rpc.data.modelName ?? settings.translation.geminiModel);
      const anyUncertain = rpc.data.succeededItems.find((i) => i.uncertain);
      setUncertain(Boolean(anyUncertain));
      setUncertaintyReason(anyUncertain?.uncertaintyReason);

      const parts = [
        `Gemini Vision: ${rpc.data.succeededItems.length} vùng thành công`,
        `Đã gọi ${rpc.data.apiRequestCount}/${rpc.data.logicalBatchCount} yêu cầu API`,
        rpc.data.inFlightAtRateLimitCount > 0 ? `${rpc.data.inFlightAtRateLimitCount} yêu cầu đang chạy khi chạm 429` : '',
        rpc.data.queuedSkippedCount > 0 ? `${rpc.data.queuedSkippedCount} lưới chưa gửi` : '',
        pendingIds.length > 0 ? `cần thử lại ${pendingIds.length} vùng thiếu/lỗi` : '',
      ].filter(Boolean);
      if (rpc.data.stoppedReason) {
        setError(rpc.data.stoppedReason);
      }
      setNotice(parts.join(' · '));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      bitmap?.close();
      setVisionRunning(false);
      setActiveVisionReqId(null);
    }
  };

  const handleCancelVision = async () => {
    if (!activeVisionReqId) return;
    await sendMsg({ type: 'CANCEL_VISION_OCR', requestId: activeVisionReqId });
    setNotice('Đã gửi yêu cầu hủy Gemini Vision.');
  };

  const handlePushOverlayToTab = async () => {
    if (!sourceMeta?.sourceTabId || !sourceMeta.sourceOrigin || !sourceMeta.cropRect) return;
    const baseRect = sourceMeta.cropRect;
    const items =
      regions.length > 0
        ? regions
            .filter((r) => r.text.trim())
            .map((r) => ({
              regionId: r.id,
              x: baseRect.x + r.nx * baseRect.width,
              y: baseRect.y + r.ny * baseRect.height,
              width: Math.max(20, r.nw * baseRect.width),
              height: Math.max(20, r.nh * baseRect.height),
              japanese: r.text,
              translationVi: r.translationVi,
              translationEn: r.translationEn,
              engine: r.engine,
              uncertain: r.uncertain,
            }))
        : editedText.trim()
          ? [
              {
                regionId: 'region-1',
                x: baseRect.x,
                y: baseRect.y,
                width: baseRect.width,
                height: baseRect.height,
                japanese: editedText.trim(),
                translationVi: translationRes?.translationVi,
                translationEn: translationRes?.translationEn,
                engine: usedEngine,
                uncertain,
              },
            ]
          : [];

    if (items.length === 0) {
      setError('Chưa có kết quả OCR để hiển thị overlay.');
      return;
    }

    const geom = sourceMeta.captureGeometry;
    if (!sourceMeta.url || !geom) {
      setError('Thiếu thông tin định danh tài liệu gốc. Vui lòng chụp lại vùng ảnh.');
      return;
    }

    // Request optional host permission strictly on this user click if the origin isn't already authorized
    const originPattern = `${sourceMeta.sourceOrigin}/*`;
    const hasOrigin = await chrome.permissions.contains({ origins: [originPattern] });
    if (!hasOrigin) {
      const granted = await chrome.permissions.request({ origins: [originPattern] });
      if (!granted) {
        setError('Cần cấp quyền cho trang gốc để hiển thị overlay tương tác.');
        return;
      }
    }

    const res = await sendMsg({
      type: 'PUSH_MANGA_OVERLAY_TO_TAB',
      tabId: sourceMeta.sourceTabId,
      expectedOrigin: sourceMeta.sourceOrigin,
      expectedUrl: sourceMeta.url,
      expectedDocumentId: geom.documentId,
      captureGeometry: geom,
      mode: overlayMode,
      items,
    });
    if (res.ok) setNotice('Đã hiển thị overlay tương tác gắn theo tài liệu gốc.');
    else setError(res.error);
  };

  const handleLookup = async (overrideText?: string) => {
    const clean = (overrideText ?? editedText).trim();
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
      batched: regions.length > 1 && usedEngine === 'gemini-vision',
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
      <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
        <div>
          <h2 style={{ margin: 0, fontSize: 17 }}>
            OCR Tiếng Nhật ({settings.ocr.mode === 'local' ? 'Local Tesseract.js' : settings.ocr.mode})
          </h2>
          <p style={{ margin: '4px 0 0', fontSize: 12.5, color: 'var(--yk-text-subtle)' }}>
            Mặc định chạy cục bộ trên thiết bị. Gemini Vision chỉ gửi các vùng bạn đã chọn khi bật đồng ý gửi ảnh riêng biệt.
          </p>
        </div>
        <label className="yk-btn" style={{ cursor: 'pointer' }}>
          Chọn ảnh (PNG/JPEG/WebP)
          <input type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={handleFileChange} />
        </label>
      </div>

      {notice ? <div className="yk-notice">{notice}</div> : null}
      {error ? <div className="yk-notice yk-notice-error">{error}</div> : null}

      {previewUrl ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'flex', justifyContent: 'center', background: 'var(--yk-bg-canvas)', border: '1px solid var(--yk-border)', borderRadius: 8, padding: 10, maxHeight: 340, overflow: 'auto' }}>
            <div style={{ position: 'relative', display: 'inline-block' }}>
              <img
                src={previewUrl}
                alt="Vùng chụp OCR"
                style={{ maxWidth: '100%', maxHeight: 300, display: 'block', transform: `rotate(${preprocess.rotation}deg)` }}
              />
              {regions.map((r) => (
                <div
                  key={r.id}
                  onClick={() => {
                    setActiveRegionId(r.id);
                    if (r.text) setEditedText(r.text);
                  }}
                  style={{
                    position: 'absolute',
                    left: `${r.nx * 100}%`,
                    top: `${r.ny * 100}%`,
                    width: `${r.nw * 100}%`,
                    height: `${r.nh * 100}%`,
                    border: activeRegionId === r.id ? '2px solid #E9D7AD' : '2px dashed #60A5FA',
                    background: activeRegionId === r.id ? 'rgba(233,215,173,0.16)' : 'rgba(96,165,250,0.08)',
                    cursor: 'pointer',
                    boxSizing: 'border-box',
                  }}
                >
                  <span style={{ position: 'absolute', top: -2, left: -2, background: '#101C2B', color: '#E9D7AD', fontSize: 10, padding: '1px 4px' }}>
                    #{r.order + 1}
                  </span>
                </div>
              ))}
            </div>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
            <button type="button" className="yk-btn yk-btn-sm" onClick={() => void handleAutoDetect()}>
              Phát hiện vùng chữ
            </button>
            <select
              className="yk-select"
              style={{ width: 'auto' }}
              value={sensitivity}
              onChange={(e) => setSensitivity(e.target.value as DetectionSensitivity)}
            >
              <option value="low">Độ nhạy: Thấp</option>
              <option value="medium">Độ nhạy: Vừa</option>
              <option value="high">Độ nhạy: Cao</option>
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
                  setPreprocess({ ...def.config });
                }
              }}
            >
              <option value="original">Ảnh gốc + lề trắng</option>
              <option value="manga-vertical">Manga dọc</option>
              <option value="manga-horizontal">Manga ngang</option>
              <option value="small-text">Chữ nhỏ (thích ứng)</option>
              <option value="white-on-dark">Chữ trắng nền tối</option>
              <option value="default">Nhanh</option>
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
            >
              <option value="auto">{t.ocrAuto}</option>
              <option value="horizontal">{t.ocrHorizontal} (jpn)</option>
              <option value="vertical">{t.ocrVertical} (jpn_vert)</option>
            </select>

            {running ? (
              <button type="button" className="yk-btn" onClick={() => abortRef.current?.abort()} data-testid="ext-ocr-cancel-btn">
                {t.cancelOcrAction}
              </button>
            ) : (
              <button type="button" className="yk-btn yk-btn-primary" onClick={() => void handleRunOcr()} data-testid="ext-ocr-run-btn">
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
                void handleRunOcr({ orientation: step.orientation, config: step.config, presetId: step.presetId });
              }}
            >
              Thử lại bộ lọc
            </button>
          </div>

          {detectionReport?.truncated ? (
            <div className="yk-notice" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span>
                Đang hiển thị {detectionReport.returnedCount}/{detectionReport.totalDetectedCount} vùng chữ (giới hạn mặc định {detectionReport.maxRegions}, còn {detectionReport.omittedCount} vùng chưa lấy).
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

          {regions.length > 0 ? (
            <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
              {regions.map((r, idx) => (
                <li
                  key={r.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    padding: '6px 8px',
                    borderRadius: 6,
                    border: activeRegionId === r.id ? '1px solid var(--yk-accent)' : '1px solid var(--yk-border)',
                    fontSize: 12,
                  }}
                >
                  <input
                    type="checkbox"
                    checked={r.selectedForVision}
                    onChange={(e) =>
                      setRegions((prev) =>
                        prev.map((it) => (it.id === r.id ? { ...it, selectedForVision: e.target.checked } : it)),
                      )
                    }
                    title="Gửi vùng này khi chạy Gemini Vision"
                  />
                  <strong>#{idx + 1}</strong>
                  <span style={{ flex: 1 }}>
                    <div className="yk-jp-serif">{r.text || '(Chưa nhận dạng)'}</div>
                    {r.translationVi ? <div style={{ color: 'var(--yk-accent)', fontSize: 11.5 }}>{r.translationVi}</div> : null}
                    {r.uncertain && r.uncertaintyReason ? (
                      <div style={{ color: 'var(--yk-text-subtle)', fontSize: 11 }}>Không chắc chắn: {r.uncertaintyReason}</div>
                    ) : null}
                  </span>
                  <button type="button" className="yk-btn yk-btn-sm" onClick={() => setRegions((prev) => prev.filter((it) => it.id !== r.id))}>
                    ×
                  </button>
                </li>
              ))}
            </ul>
          ) : null}

          {canUseVision ? (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
              {visionRunning ? (
                <button type="button" className="yk-btn yk-btn-danger" onClick={() => void handleCancelVision()}>
                  Hủy Gemini Vision
                </button>
              ) : (
                <>
                  <button type="button" className="yk-btn" onClick={() => void handleRunVision('transcribe')} data-testid="ext-vision-transcribe-btn">
                    Gemini Vision: Chỉ chép chữ
                  </button>
                  <button type="button" className="yk-btn" onClick={() => void handleRunVision('transcribe-and-translate')} data-testid="ext-vision-translate-btn">
                    Gemini Vision: Chép &amp; Dịch
                  </button>
                  {retryRegionIds.length > 0 ? (
                    <button
                      type="button"
                      className="yk-btn"
                      onClick={() => void handleRunVision(visionOp, retryRegionIds)}
                      data-testid="ext-vision-retry-missing-btn"
                    >
                      Thử lại {retryRegionIds.length} vùng thiếu/lỗi (chỉ gửi vùng thiếu)
                    </button>
                  ) : null}
                </>
              )}
            </div>
          ) : null}

          {sourceMeta?.sourceTabId && sourceMeta.sourceOrigin ? (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
              <select className="yk-select" style={{ width: 'auto' }} value={overlayMode} onChange={(e) => setOverlayMode(e.target.value as OverlayReadingMode)}>
                <option value="immersion">Overlay: Immersion</option>
                <option value="bilingual">Overlay: Bilingual</option>
                <option value="translation">Overlay: Translation</option>
              </select>
              <button type="button" className="yk-btn yk-btn-sm" onClick={() => void handlePushOverlayToTab()}>
                Hiển thị Overlay lên trang gốc
              </button>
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
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
          <strong style={{ fontSize: 13 }}>Văn bản nhận dạng (có thể chỉnh sửa trước khi dịch)</strong>
          <span className="yk-badge">
            {usedEngine === 'tesseract.js' && confidence !== null
              ? `OCR cục bộ: ${confidence.toFixed(1)}% · ${usedModel}`
              : usedEngine === 'gemini-vision'
                ? `Gemini Vision (${usedModel})${uncertain ? ' · Không chắc chắn' : ''}`
                : 'Chưa chạy OCR'}
            {elapsedMs !== null && usedEngine === 'tesseract.js' ? ` · ${elapsedMs.toFixed(0)} ms` : ''}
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
          onChange={(e) => {
            const val = e.target.value;
            setEditedText(val);
            setTranslationRes(null);
            if (activeRegionId) {
              setRegions((prev) =>
                prev.map((r) => (r.id === activeRegionId ? { ...r, userEdited: true, text: val } : r)),
              );
            }
          }}
          placeholder="Văn bản tiếng Nhật sau OCR sẽ hiển thị ở đây..."
          data-testid="ext-ocr-text-output"
        />
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
          <button type="button" className="yk-btn" disabled={!editedText.trim()} onClick={() => void handleLookup()}>
            Tra từ điển cục bộ
          </button>
          <button type="button" className="yk-btn" disabled={!editedText.trim() || translating} onClick={() => void handleTranslate('translate')}>
            {translating ? 'Đang dịch...' : t.translateAction}
          </button>
          {settings.translation.mode !== 'built-in' ? (
            <button type="button" className="yk-btn" disabled={!editedText.trim() || translating} onClick={() => void handleTranslate('explain')}>
              {t.explainAction}
            </button>
          ) : null}
          <label style={{ fontSize: 12, display: 'flex', alignItems: 'center', gap: 4, marginLeft: 'auto' }}>
            <input type="checkbox" checked={includeAttachment} onChange={(e) => setIncludeAttachment(e.target.checked)} />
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
          {translationRes.translationVi ? <div className="yk-meaning-vi">{translationRes.translationVi}</div> : null}
          {translationRes.translationEn ? <div className="yk-meaning-en">{translationRes.translationEn}</div> : null}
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
