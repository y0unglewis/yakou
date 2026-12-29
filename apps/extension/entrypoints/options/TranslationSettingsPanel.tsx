import { useCallback, useEffect, useState } from 'react';
import {
  getMessages,
  type GeminiModelInfo,
  type Locale,
  type OcrProviderMode,
  type OcrSettings,
  type PairAvailabilityMap,
  type RuntimeMessage,
  type RuntimeResponse,
  type TranslationMode,
  type TranslationSettings,
  type TranslationTargetLanguage,
  type TranslationUsageSnapshot,
} from '@yakou/shared-types';
import { ChromeBuiltInProvider, GEMINI_API_ORIGIN } from '@yakou/translation-engine';

const GEMINI_HOST_PATTERN = `${GEMINI_API_ORIGIN}/*`;

function sendMsg<T>(msg: RuntimeMessage): Promise<RuntimeResponse<T>> {
  return chrome.runtime.sendMessage(msg);
}

export interface TranslationSettingsPanelProps {
  settings: TranslationSettings;
  ocrSettings?: OcrSettings;
  locale: Locale;
  onUpdate: (patch: TranslationSettings) => Promise<void>;
  onUpdateOcr?: (patch: OcrSettings) => Promise<void>;
}

export function TranslationSettingsPanel({
  settings,
  ocrSettings,
  locale,
  onUpdate,
  onUpdateOcr,
}: TranslationSettingsPanelProps) {
  const t = getMessages(locale);
  const [localBuiltIn] = useState(() => new ChromeBuiltInProvider());
  const [builtInStatus, setBuiltInStatus] = useState<PairAvailabilityMap | null>(null);
  const [downloadProgress, setDownloadProgress] = useState<Record<string, number>>({});
  const [geminiKeyInput, setGeminiKeyInput] = useState('');
  const [keyConfigured, setKeyConfigured] = useState(false);
  const [hasHostPerm, setHasHostPerm] = useState(false);
  const [models, setModels] = useState<GeminiModelInfo[]>([]);
  const [usage, setUsage] = useState<TranslationUsageSnapshot | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const refreshStatus = useCallback(async () => {
    const [vi, en] = await Promise.all([
      localBuiltIn.checkAvailability('vi'),
      localBuiltIn.checkAvailability('en'),
    ]);
    setBuiltInStatus({ vi, en });

    const keyRes = await sendMsg<{ configured: boolean; hasHostPermission: boolean }>({
      type: 'GET_GEMINI_KEY_STATUS',
    });
    if (keyRes.ok) {
      setKeyConfigured(keyRes.data.configured);
      setHasHostPerm(keyRes.data.hasHostPermission);
    }

    const usageRes = await sendMsg<TranslationUsageSnapshot>({ type: 'GET_TRANSLATION_USAGE' });
    if (usageRes.ok) setUsage(usageRes.data);
  }, [localBuiltIn]);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  const handleDownloadBuiltIn = async (target: TranslationTargetLanguage) => {
    setErrorMsg(null);
    setNotice(null);
    try {
      await localBuiltIn.downloadLanguagePair(target, (p) => {
        setDownloadProgress((prev) => ({ ...prev, [target]: Math.round(p * 100) }));
      });
      setNotice(`Mô hình ja → ${target} đã sẵn sàng trên thiết bị.`);
      await refreshStatus();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSaveKey = async () => {
    const clean = geminiKeyInput.trim();
    if (clean.length < 10) {
      setErrorMsg('Khóa Gemini API không hợp lệ.');
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    setNotice(null);
    const res = await sendMsg<{ configured: boolean }>({ type: 'SET_GEMINI_KEY', apiKey: clean });
    setBusy(false);
    if (res.ok) {
      setGeminiKeyInput('');
      setKeyConfigured(true);
      setNotice('Đã lưu khóa vào chrome.storage.session (chỉ tồn tại trong phiên này).');
    } else {
      setErrorMsg(res.error);
    }
  };

  const handleClearKey = async () => {
    setBusy(true);
    setErrorMsg(null);
    setNotice(null);
    const res = await sendMsg({ type: 'CLEAR_GEMINI_KEY' });
    setBusy(false);
    if (res.ok) {
      setKeyConfigured(false);
      setModels([]);
      setNotice('Đã xóa khóa Gemini khỏi phiên làm việc.');
    } else {
      setErrorMsg(res.error);
    }
  };

  const handleTestConnection = async () => {
    setBusy(true);
    setErrorMsg(null);
    setNotice(null);
    try {
      const granted = await chrome.permissions.request({ origins: [GEMINI_HOST_PATTERN] });
      setHasHostPerm(granted);
      if (!granted) {
        setErrorMsg('Cần cấp quyền kết nối tới https://generativelanguage.googleapis.com/* để kiểm tra.');
        return;
      }

      const res = await sendMsg<{
        ok: true;
        models: GeminiModelInfo[];
        selectedModelAvailable: boolean;
      }>({
        type: 'TEST_GEMINI_CONNECTION',
        model: settings.geminiModel || undefined,
      });
      if (!res.ok) {
        setErrorMsg(res.error);
        return;
      }
      setModels(res.data.models);
      // Never auto-select a model — require explicit user choice so users verify billing/tier first.
      if (settings.geminiModel && res.data.selectedModelAvailable) {
        setNotice(
          `Kết nối thành công (${res.data.models.length} mô hình hỗ trợ generateContent). Mô hình "${settings.geminiModel}" khả dụng.`,
        );
      } else {
        if (settings.geminiModel && !res.data.selectedModelAvailable) {
          await onUpdate({ ...settings, geminiModel: '' });
        }
        setNotice(
          `Kết nối thành công (${res.data.models.length} mô hình hỗ trợ generateContent). Vui lòng chọn mô hình thủ công và kiểm tra hạn mức/billing trên Google AI Studio.`,
        );
      }
    } finally {
      setBusy(false);
    }
  };

  const toggleTarget = (lang: TranslationTargetLanguage) => {
    const exists = settings.targets.includes(lang);
    let next: TranslationTargetLanguage[];
    if (exists) {
      if (settings.targets.length === 1) return; // keep at least one target
      next = settings.targets.filter((l) => l !== lang);
    } else {
      next = [...settings.targets, lang];
    }
    void onUpdate({ ...settings, targets: next });
  };

  const handleClearCache = async () => {
    const res = await sendMsg({ type: 'CLEAR_TRANSLATION_CACHE' });
    if (res.ok) {
      setNotice('Đã xóa bộ nhớ đệm bản dịch cục bộ.');
      await refreshStatus();
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }} data-testid="translation-settings-panel">
      {notice ? <div className="yk-notice">{notice}</div> : null}
      {errorMsg ? <div className="yk-notice yk-notice-error">{errorMsg}</div> : null}

      <section className="yk-entry-card" style={{ gap: 12 }}>
        <h2 style={{ margin: 0, fontSize: 16 }}>Chế độ dịch thuật &amp; Ngôn ngữ đích</h2>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
          <label>
            <div className="yk-meaning-label" style={{ marginBottom: 4 }}>
              Chế độ
            </div>
            <select
              className="yk-select"
              value={settings.mode}
              onChange={(e) => void onUpdate({ ...settings, mode: e.target.value as TranslationMode })}
              data-testid="translation-mode-select"
            >
              <option value="built-in">{t.modeBuiltIn}</option>
              <option value="gemini">{t.modeGemini}</option>
              <option value="hybrid">{t.modeHybrid}</option>
            </select>
          </label>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, justifyContent: 'center' }}>
            <div className="yk-meaning-label">Ngôn ngữ đích</div>
            <div style={{ display: 'flex', gap: 14, fontSize: 13 }}>
              <label style={{ display: 'flex', gap: 6, alignItems: 'center', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={settings.targets.includes('vi')}
                  onChange={() => toggleTarget('vi')}
                />
                Tiếng Việt (ja → vi)
              </label>
              <label style={{ display: 'flex', gap: 6, alignItems: 'center', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={settings.targets.includes('en')}
                  onChange={() => toggleTarget('en')}
                />
                English (ja → en)
              </label>
            </div>
          </div>
        </div>
        {settings.mode === 'hybrid' ? (
          <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={settings.hybridFallbackToBuiltIn}
              onChange={(e) =>
                void onUpdate({ ...settings, hybridFallbackToBuiltIn: e.target.checked })
              }
            />
            Cho phép chuyển dự phòng minh bạch sang Chrome Built-in khi Gemini lỗi/chưa bật
          </label>
        ) : null}
      </section>

      <section className="yk-entry-card" style={{ gap: 10 }}>
        <h2 style={{ margin: 0, fontSize: 16 }}>Chrome Built-in Translator (Trên thiết bị)</h2>
        {(['vi', 'en'] as const).map((lang) => {
          const info = builtInStatus?.[lang];
          const pct = downloadProgress[lang];
          return (
            <div
              key={lang}
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                padding: '8px 10px',
                borderRadius: 8,
                background: 'var(--yk-bg-surface)',
                border: '1px solid var(--yk-border)',
              }}
            >
              <div>
                <strong>ja → {lang}</strong>{' '}
                <span className="yk-badge" data-testid={`builtin-status-${lang}`}>
                  {info?.status ?? 'checking...'}
                </span>
                {info?.reason ? <div className="yk-provenance">{info.reason}</div> : null}
              </div>
              {info?.status === 'downloadable' || info?.status === 'downloading' ? (
                <button
                  type="button"
                  className="yk-btn yk-btn-sm yk-btn-primary"
                  onClick={() => void handleDownloadBuiltIn(lang)}
                >
                  {pct !== undefined ? `Đang tải ${pct}%` : 'Tải mô hình'}
                </button>
              ) : null}
            </div>
          );
        })}
      </section>

      <section className="yk-entry-card" style={{ gap: 10 }}>
        <h2 style={{ margin: 0, fontSize: 16 }}>Gemini BYOK (Extension only — Lưu theo phiên)</h2>
        <div className="yk-notice">
          <strong>Lưu ý chi phí &amp; bảo mật:</strong> Yakou không cung cấp khóa API dùng chung và
          không đảm bảo hạn mức miễn phí. Nếu dự án Google AI của bạn bật thanh toán (billing), các
          yêu cầu Gemini có thể phát sinh phí. Khóa chỉ lưu trong{' '}
          <code>chrome.storage.session</code> (trusted contexts), tự xóa khi đóng trình duyệt, và
          không bao giờ xuất vào tệp backup hay gửi cho content script.
        </div>
        <div style={{ fontSize: 12.5, color: 'var(--yk-text-muted)' }}>
          Trạng thái khóa:{' '}
          <strong data-testid="gemini-key-status">
            {keyConfigured ? 'Đã lưu trong phiên (session-only)' : 'Chưa cấu hình'}
          </strong>{' '}
          · Quyền host Gemini: <strong>{hasHostPerm ? 'Đã cấp' : 'Chưa cấp'}</strong>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          <input
            type="password"
            className="yk-input"
            style={{ flex: 1, minWidth: 220 }}
            value={geminiKeyInput}
            onChange={(e) => setGeminiKeyInput(e.target.value)}
            placeholder="Nhập khóa Gemini API (chỉ lưu trong phiên)..."
            autoComplete="off"
            data-testid="gemini-key-input"
          />
          <button
            type="button"
            className="yk-btn yk-btn-primary"
            disabled={busy}
            onClick={() => void handleSaveKey()}
            data-testid="gemini-key-save-btn"
          >
            Lưu vào phiên
          </button>
          <button
            type="button"
            className="yk-btn yk-btn-danger"
            disabled={busy || !keyConfigured}
            onClick={() => void handleClearKey()}
            data-testid="gemini-key-clear-btn"
          >
            Xóa khóa ngay
          </button>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
          <button
            type="button"
            className="yk-btn"
            disabled={busy || !keyConfigured}
            onClick={() => void handleTestConnection()}
          >
            Kiểm tra kết nối &amp; tải mô hình
          </button>
          {models.length > 0 ? (
            <select
              className="yk-select"
              style={{ flex: 1, minWidth: 220 }}
              value={settings.geminiModel}
              onChange={(e) => void onUpdate({ ...settings, geminiModel: e.target.value })}
              data-testid="gemini-model-select"
            >
              <option value="">-- Chọn mô hình thủ công (kiểm tra billing trước) --</option>
              {models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.id} {m.recommendedTier === 'flash-lite' ? '(Flash-Lite)' : m.recommendedTier === 'flash' ? '(Flash)' : ''}
                </option>
              ))}
            </select>
          ) : (
            <input
              type="text"
              className="yk-input"
              style={{ flex: 1, minWidth: 200 }}
              value={settings.geminiModel}
              onChange={(e) => void onUpdate({ ...settings, geminiModel: e.target.value })}
              placeholder="Tên mô hình (tải qua Kiểm tra kết nối)"
              data-testid="gemini-model-input"
            />
          )}
        </div>
      </section>

      <section className="yk-entry-card" style={{ gap: 10 }}>
        <h2 style={{ margin: 0, fontSize: 16 }}>Quyền riêng tư, Hạn mức &amp; Cache cục bộ</h2>
        <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, cursor: 'pointer' }}>
          <input
            type="checkbox"
            checked={settings.externalAiConsent}
            onChange={(e) => void onUpdate({ ...settings, externalAiConsent: e.target.checked })}
            data-testid="external-ai-consent-checkbox"
          />
          Tôi đồng ý gửi văn bản tiếng Nhật được chọn tới official Gemini API khi nhấn Dịch / Giải thích
        </label>
        <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, cursor: 'pointer' }}>
          <input
            type="checkbox"
            checked={settings.allowContextTransmission}
            onChange={(e) =>
              void onUpdate({ ...settings, allowContextTransmission: e.target.checked })
            }
          />
          Cho phép gửi kèm câu ngữ cảnh xung quanh khi gọi Gemini
        </label>
        <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, cursor: 'pointer' }}>
          <input
            type="checkbox"
            checked={settings.cacheEnabled}
            onChange={(e) => void onUpdate({ ...settings, cacheEnabled: e.target.checked })}
          />
          Lưu cache bản dịch cục bộ (IndexedDB, giới hạn {settings.cachePolicy.maxEntries} mục)
        </label>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 10 }}>
          <label>
            <div className="yk-meaning-label">Giới hạn yêu cầu / ngày</div>
            <input
              type="number"
              min={1}
              max={2000}
              className="yk-input"
              value={settings.quota.maxRequestsPerDay}
              onChange={(e) =>
                void onUpdate({
                  ...settings,
                  quota: {
                    ...settings.quota,
                    maxRequestsPerDay: Math.max(1, Number(e.target.value) || 50),
                  },
                })
              }
            />
          </label>
          <label>
            <div className="yk-meaning-label">Ký tự tối đa / lần</div>
            <input
              type="number"
              min={20}
              max={4000}
              className="yk-input"
              value={settings.quota.maxCharactersPerRequest}
              onChange={(e) =>
                void onUpdate({
                  ...settings,
                  quota: {
                    ...settings.quota,
                    maxCharactersPerRequest: Math.max(20, Number(e.target.value) || 600),
                  },
                })
              }
            />
          </label>
          <label>
            <div className="yk-meaning-label">Token đầu ra tối đa</div>
            <input
              type="number"
              min={64}
              max={4096}
              className="yk-input"
              value={settings.quota.maxOutputTokens}
              onChange={(e) =>
                void onUpdate({
                  ...settings,
                  quota: {
                    ...settings.quota,
                    maxOutputTokens: Math.max(64, Number(e.target.value) || 1024),
                  },
                })
              }
            />
          </label>
        </div>

        {usage ? (
          <div className="yk-example-box" style={{ fontSize: 12.5 }}>
            <div>
              Hôm nay ({usage.dateKey}): <strong>{usage.requestsToday}</strong> yêu cầu ngoài ·{' '}
              Thành công: <strong>{usage.successfulRequests}</strong> · Lỗi:{' '}
              <strong>{usage.failedRequests}</strong> · Cache hits:{' '}
              <strong>{usage.cacheHits}</strong> ({usage.cacheEntries} mục đã cache)
            </div>
            <div>
              Token ước tính cục bộ: in <strong>{usage.estimatedInputTokens}</strong> / out{' '}
              <strong>{usage.estimatedOutputTokens}</strong> · Token từ provider báo cáo: prompt{' '}
              <strong>{usage.reportedPromptTokens}</strong> / output{' '}
              <strong>{usage.reportedCandidatesTokens}</strong>
              {(usage.reportedThoughtsTokens ?? 0) > 0 ? (
                <>
                  {' '}
                  / thoughts <strong>{usage.reportedThoughtsTokens}</strong>
                </>
              ) : null}{' '}
              (tổng <strong>{usage.reportedTotalTokens}</strong>)
            </div>
            <div className="yk-provenance">
              Bộ đếm cục bộ chỉ phục vụ kiểm soát cá nhân, không phải hạn mức chính thức từ Google.
            </div>
          </div>
        ) : null}

        <div>
          <button type="button" className="yk-btn yk-btn-sm" onClick={() => void handleClearCache()}>
            Xóa bộ nhớ đệm bản dịch
          </button>
        </div>
      </section>

      {ocrSettings && onUpdateOcr ? (
        <section className="yk-entry-card" style={{ gap: 10 }} data-testid="ocr-vision-settings-section">
          <h2 style={{ margin: 0, fontSize: 16 }}>Cấu hình OCR &amp; Gemini Vision (Extension BYOK)</h2>
          <label>
            <div className="yk-meaning-label" style={{ marginBottom: 4 }}>
              Chế độ nhận dạng OCR
            </div>
            <select
              className="yk-select"
              value={ocrSettings.mode}
              onChange={(e) =>
                void onUpdateOcr({ ...ocrSettings, mode: e.target.value as OcrProviderMode })
              }
              data-testid="ocr-provider-mode-select"
            >
              <option value="local">Local (Tesseract.js ngoại tuyến — không gửi ảnh)</option>
              <option value="hybrid">Hybrid (Local trước, thử lại Gemini Vision khi bạn xác nhận)</option>
              <option value="gemini-vision">Gemini Vision BYOK (chỉ khi bạn nhấn chạy Vision)</option>
            </select>
          </label>

          <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={ocrSettings.externalImageConsent}
              onChange={(e) =>
                void onUpdateOcr({ ...ocrSettings, externalImageConsent: e.target.checked })
              }
              data-testid="external-image-consent-checkbox"
            />
            Tôi đồng ý gửi VÙNG ẢNH được chọn tới official Gemini API (tách biệt với quyền gửi văn bản)
          </label>
          <div className="yk-provenance">
            Mặc định TẮT. Quyền gửi văn bản dịch không cho phép tải ảnh. Gemini Vision chạy độc quyền
            trong background trusted context của extension và có thể phát sinh phí nếu project Gemini
            của bạn bật thanh toán (billing). Yakou Web Studio không bao giờ sử dụng Gemini Vision.
          </div>
        </section>
      ) : null}
    </div>
  );
}
