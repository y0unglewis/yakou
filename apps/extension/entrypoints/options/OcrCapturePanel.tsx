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
  type OcrProvenance,
  type RuntimeMessage,
  type RuntimeResponse,
  type TranslationResult,
  type YakouSettings,
} from '@yakou/shared-types';
import {
  decodeBlobToRawRgba,
  OcrEngineError,
  preprocessImageBlobToPngBlob,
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

function sendMsg<T>(msg: RuntimeMessage): Promise<RuntimeResponse<T>> {
  return chrome.runtime.sendMessage(msg);
}

async function dataUrlToBlob(dataUrl: string): Promise<Blob> {
  const res = await fetch(dataUrl);
  return res.blob();
}

async function blobToSmallAttachment(
  blob: Blob,
): Promise<{ mimeType: 'image/png' | 'image/jpeg'; width: number; height: number; dataUrl: string; byteLength: number } | null> {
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
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [sourceMeta, setSourceMeta] = useState<{
    type: 'screenshot' | 'local-upload';
    title?: string;
    url?: string;
  } | null>(null);
  const [orientation, setOrientation] = useState<OcrOrientation>('auto');
  const [preprocess, setPreprocess] = useState<OcrPreprocessConfig>(DEFAULT_OCR_PREPROCESS_CONFIG);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<OcrProgressEvent | null>(null);
  const [rawOcrText, setRawOcrText] = useState('');
  const [editedText, setEditedText] = useState('');
  const [confidence, setConfidence] = useState<number | null>(null);
  const [usedModel, setUsedModel] = useState<'jpn' | 'jpn_vert'>('jpn');
  const [elapsedMs, setElapsedMs] = useState<number | null>(null);
  const [lookupRes, setLookupRes] = useState<LookupResponse | null>(null);
  const [translationRes, setTranslationRes] = useState<TranslationResult | null>(null);
  const [translating, setTranslating] = useState(false);
  const [includeAttachment, setIncludeAttachment] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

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
    // Attempt one-time consumption of screenshot crop handed off from background
    void sendMsg<PendingOcrCropPayload | null>({ type: 'CONSUME_PENDING_OCR_CROP' }).then(
      async (res) => {
        if (!res.ok || !res.data) return;
        const blob = await dataUrlToBlob(res.data.dataUrl);
        setSourceBlob(blob);
        setPreviewFromBlob(blob);
        setSourceMeta({
          type: 'screenshot',
          title: res.data.pageTitle,
          url: res.data.pageUrl,
        });
        setNotice(`Đã nhận vùng chụp (${res.data.width}×${res.data.height}px). Nhấn "${t.runOcrAction}" để nhận dạng cục bộ.`);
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
    try {
      const buf = await file.arrayBuffer();
      const info = validateImageBuffer(buf);
      const blob = new Blob([buf], { type: info.mimeType });
      setSourceBlob(blob);
      setPreviewFromBlob(blob);
      setSourceMeta({ type: 'local-upload', title: file.name });
      setRawOcrText('');
      setEditedText('');
      setConfidence(null);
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

  const handleRunOcr = async () => {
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

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const processed = await preprocessImageBlobToPngBlob(sourceBlob, preprocess);
      const rawRgba =
        orientation === 'auto' ? await decodeBlobToRawRgba(sourceBlob) : processed.imageData;

      const result = await providerRef.current.recognize(processed.blob, {
        orientation,
        rawImageForHeuristic: rawRgba,
        signal: controller.signal,
        onProgress: (ev) => setProgress(ev),
      });

      setRawOcrText(result.rawText);
      setEditedText(result.text);
      setConfidence(result.confidence);
      setUsedModel(result.model);
      setElapsedMs(result.elapsedMs);
      setNotice(
        result.text
          ? `Hoàn tất bằng ${result.model} (${result.confidence.toFixed(1)}% độ tin cậy OCR, ${result.elapsedMs.toFixed(0)} ms).`
          : 'Không phát hiện văn bản rõ ràng. Thử đổi hướng Ngang/Dọc hoặc bật Đảo màu / Tăng tương phản.',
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
      engine: 'tesseract.js',
      engineVersion: '7.0.0',
      model: usedModel,
      orientation,
      confidence: confidence ?? 0,
      rawText: rawOcrText.slice(0, 4000),
      corrected: editedText.trim() !== rawOcrText.trim(),
      preprocessed: preprocess.grayscale || preprocess.invert || preprocess.threshold !== null || preprocess.rotation !== 0 || preprocess.upscale !== 1,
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
          <h2 style={{ margin: 0, fontSize: 17 }}>OCR Tiếng Nhật Cục Bộ (Tesseract.js)</h2>
          <p style={{ margin: '4px 0 0', fontSize: 12.5, color: 'var(--yk-text-subtle)' }}>
            Ảnh chỉ được xử lý cục bộ trên thiết bị. Không tải ảnh lên máy chủ hay Gemini Vision.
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
              value={orientation}
              onChange={(e) => setOrientation(e.target.value as OcrOrientation)}
              aria-label="Hướng chữ OCR"
            >
              <option value="auto">{t.ocrAuto}</option>
              <option value="horizontal">{t.ocrHorizontal} (jpn)</option>
              <option value="vertical">{t.ocrVertical} (jpn_vert)</option>
            </select>

            <label style={{ fontSize: 12.5, display: 'flex', alignItems: 'center', gap: 4 }}>
              <input
                type="checkbox"
                checked={preprocess.grayscale}
                onChange={(e) => setPreprocess((p) => ({ ...p, grayscale: e.target.checked }))}
              />
              Xám
            </label>
            <label style={{ fontSize: 12.5, display: 'flex', alignItems: 'center', gap: 4 }}>
              <input
                type="checkbox"
                checked={preprocess.invert}
                onChange={(e) => setPreprocess((p) => ({ ...p, invert: e.target.checked }))}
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
            <select
              className="yk-select"
              style={{ width: 'auto' }}
              value={String(preprocess.upscale)}
              onChange={(e) =>
                setPreprocess((p) => ({
                  ...p,
                  upscale: Number(e.target.value) as 1 | 1.5 | 2,
                }))
              }
            >
              <option value="1">1×</option>
              <option value="1.5">1.5×</option>
              <option value="2">2×</option>
            </select>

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
          </div>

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
          {confidence !== null ? (
            <span className="yk-badge">
              Độ tin cậy OCR: {confidence.toFixed(1)}% · {usedModel}
              {elapsedMs !== null ? ` · ${elapsedMs.toFixed(0)} ms` : ''}
            </span>
          ) : null}
        </div>
        <textarea
          className="yk-input yk-jp-serif"
          rows={4}
          value={editedText}
          onChange={(e) => setEditedText(e.target.value)}
          placeholder="Văn bản tiếng Nhật sau OCR sẽ hiển thị ở đây..."
          data-testid="ext-ocr-text-output"
        />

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
          <button
            type="button"
            className="yk-btn"
            disabled={!editedText.trim() || translating || settings.translation.mode === 'built-in'}
            onClick={() => void handleTranslate('explain')}
          >
            {t.explainAction}
          </button>
          <label style={{ fontSize: 12, display: 'flex', alignItems: 'center', gap: 4, marginLeft: 'auto' }}>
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
