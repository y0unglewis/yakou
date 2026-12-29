import { useEffect, useState, type FormEvent } from 'react';
import {
  DEFAULT_YAKOU_SETTINGS,
  getMessages,
  type CreateVocabularyInput,
  type LookupResponse,
  type RuntimeMessage,
  type RuntimeResponse,
  type TranslationResult,
  type YakouSettings,
} from '@yakou/shared-types';
import { createYakouDatabase, listVocabulary } from '@yakou/storage';
import { ChromeBuiltInProvider } from '@yakou/translation-engine';
import { DictionaryResultView, makeCandidateKey } from '@yakou/ui';

function sendMsg<T>(msg: RuntimeMessage): Promise<RuntimeResponse<T>> {
  return chrome.runtime.sendMessage(msg);
}

function resolveTheme(pref: YakouSettings['theme']): 'dark' | 'light' {
  if (pref === 'light') return 'light';
  if (pref === 'system') {
    return window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  }
  return 'dark';
}

export function PopupApp() {
  const [settings, setSettings] = useState<YakouSettings>(DEFAULT_YAKOU_SETTINGS);
  const [query, setQuery] = useState('');
  const [response, setResponse] = useState<LookupResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [savedCount, setSavedCount] = useState(0);
  const [savedKeys, setSavedKeys] = useState<Set<string>>(() => new Set());
  const [activeOrigin, setActiveOrigin] = useState<string | null>(null);
  const [activeTabId, setActiveTabId] = useState<number | null>(null);
  const [originEnabled, setOriginEnabled] = useState(false);
  const [builtInProvider] = useState(() => new ChromeBuiltInProvider());
  const [translating, setTranslating] = useState(false);
  const [downloadProgress, setDownloadProgress] = useState<string | null>(null);
  const [translationRes, setTranslationRes] = useState<TranslationResult | null>(null);

  const t = getMessages(settings.locale);
  const theme = resolveTheme(settings.theme);

  const refreshSaved = async () => {
    try {
      const db = createYakouDatabase('yakou_extension_db');
      const items = await listVocabulary(db);
      setSavedCount(items.length);
      setSavedKeys(new Set(items.map((i) => makeCandidateKey(i.headword, i.reading))));
    } catch {
      // Ignore storage preview errors
    }
  };

  useEffect(() => {
    void sendMsg<YakouSettings>({ type: 'GET_SETTINGS' }).then((res) => {
      if (res.ok) setSettings(res.data);
    });
    void refreshSaved();

    void chrome.tabs.query({ active: true, currentWindow: true }).then(async (tabs) => {
      const tab = tabs[0];
      if (!tab?.id || !tab.url) return;
      if (tab.url.startsWith('http://') || tab.url.startsWith('https://')) {
        setActiveTabId(tab.id);
        const origin = new URL(tab.url).origin;
        setActiveOrigin(origin);
        const granted = await chrome.permissions.contains({ origins: [`${origin}/*`] });
        setOriginEnabled(granted);
      }
    });
  }, []);

  const handleEnableTab = async () => {
    if (!activeTabId) {
      setStatusMsg('Trang hiện tại không phải http:// hoặc https://.');
      return;
    }
    const res = await sendMsg({ type: 'ENABLE_ACTIVE_TAB', tabId: activeTabId });
    if (res.ok) {
      setStatusMsg('Đã bật Yakou trên tab này. Hãy bôi đen từ tiếng Nhật để tra cứu.');
    } else {
      setStatusMsg(res.error);
    }
  };

  const handleStartScreenshotOcr = async () => {
    if (!activeTabId) {
      setStatusMsg('Trang hiện tại không hỗ trợ chụp vùng OCR.');
      return;
    }
    const res = await sendMsg({ type: 'START_SCREENSHOT_OCR', tabId: activeTabId });
    if (res.ok) {
      window.close();
    } else {
      setStatusMsg(res.error);
    }
  };

  const handleToggleOrigin = async () => {
    if (!activeOrigin) return;
    const next = !originEnabled;
    if (next) {
      const granted = await chrome.permissions.request({ origins: [`${activeOrigin}/*`] });
      if (!granted) {
        setStatusMsg('Bạn chưa cấp quyền truy cập cho trang này.');
        return;
      }
    }
    const res = await sendMsg({
      type: 'AUTHORIZE_ORIGIN',
      origin: activeOrigin,
      enabled: next,
    });
    if (res.ok) {
      setOriginEnabled(next);
      setStatusMsg(
        next ? `Đã cho phép tự động trên ${activeOrigin}` : `Đã tắt tự động trên ${activeOrigin}`,
      );
    } else {
      setStatusMsg(res.error);
    }
  };

  const runLookup = async (text: string) => {
    const clean = text.trim();
    if (!clean) return;
    setLoading(true);
    setStatusMsg(null);
    const res = await sendMsg<LookupResponse>({
      type: 'LOOKUP_TEXT',
      text: clean,
      limit: settings.popupMaxCandidates,
    });
    setLoading(false);
    if (res.ok) {
      setResponse(res.data);
    } else {
      setStatusMsg(res.error);
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void runLookup(query);
  };

  useEffect(() => {
    return () => {
      builtInProvider.destroy();
    };
  }, [builtInProvider]);

  const handlePopupTranslate = async () => {
    const clean = query.trim();
    if (!clean) return;
    setTranslating(true);
    setStatusMsg(null);
    setDownloadProgress(null);
    setTranslationRes(null);
    try {
      const targets = settings.translation.targets;
      if (settings.translation.cacheEnabled) {
        const cached = await sendMsg<TranslationResult | null>({
          type: 'GET_CACHED_TRANSLATION',
          providerId: 'chrome-built-in-translator',
          text: clean,
          targets,
        });
        if (cached.ok && cached.data) {
          setTranslationRes(cached.data);
          return;
        }
      }
      const res = await builtInProvider.translate(
        {
          text: clean,
          sourceLanguage: 'ja',
          targets,
          operation: 'translate',
          userConsentedToExternalTransfer: false,
        },
        {
          requireUserActivation: true,
          onDownloadProgress: (lang, p) => {
            setDownloadProgress(`Đang tải mô hình ja → ${lang}: ${Math.round(p * 100)}%`);
          },
        },
      );
      setTranslationRes(res);
      void sendMsg({
        type: 'STORE_CACHED_TRANSLATION',
        text: clean,
        targets,
        ...(res.translationVi !== undefined ? { translationVi: res.translationVi } : {}),
        ...(res.translationEn !== undefined ? { translationEn: res.translationEn } : {}),
        ...(res.partialErrors ? { partialErrors: res.partialErrors } : {}),
        elapsedMs: res.elapsedMs,
        estimatedInputTokens: res.usage?.estimatedInputTokens,
        estimatedOutputTokens: res.usage?.estimatedOutputTokens,
      }).catch(() => {});
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setTranslating(false);
      setDownloadProgress(null);
    }
  };

  const handleSave = async (input: CreateVocabularyInput) => {
    const res = await sendMsg<{ saved: boolean; duplicate: boolean }>({
      type: 'SAVE_VOCAB',
      item: input,
    });
    if (res.ok) {
      await refreshSaved();
      setStatusMsg(res.data.duplicate ? t.duplicateDetected : `✓ ${t.savedWord}`);
    } else {
      setStatusMsg(res.error);
    }
  };

  return (
    <div
      className="yk-root"
      data-theme={theme}
      style={{ width: 390, minHeight: 360, padding: 14, display: 'flex', flexDirection: 'column', gap: 11 }}
    >
      <header style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 7 }}>
            <span className="yk-jp-serif" style={{ fontSize: 19, fontWeight: 600, color: 'var(--yk-accent)' }}>
              夜行
            </span>
            <strong style={{ fontSize: 15 }}>Yakou</strong>
            <span style={{ fontSize: 11.5, color: 'var(--yk-text-subtle)' }}>{t.brandSubtitle}</span>
          </div>
          <div style={{ fontSize: 11.5, color: 'var(--yk-text-subtle)' }}>{t.tagline}</div>
        </div>
        <span className="yk-badge">{t.localOnlyBadge}</span>
      </header>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <div style={{ display: 'flex', gap: 6 }}>
          <button
            type="button"
            className="yk-btn yk-btn-primary"
            style={{ flex: 1 }}
            onClick={() => void handleEnableTab()}
            disabled={!activeTabId}
            data-testid="popup-enable-tab-btn"
          >
            {t.enableOnTab}
          </button>
          <button
            type="button"
            className="yk-btn"
            onClick={() => void handleStartScreenshotOcr()}
            disabled={!activeTabId}
            title="Chụp một vùng màn hình và nhận dạng tiếng Nhật cục bộ"
            data-testid="popup-screenshot-ocr-btn"
          >
            {t.screenshotOcrAction}
          </button>
        </div>

        {activeOrigin ? (
          <label
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              fontSize: 12,
              color: 'var(--yk-text-muted)',
              padding: '4px 6px',
              background: 'var(--yk-bg-elevated)',
              borderRadius: 6,
              border: '1px solid var(--yk-border)',
              cursor: 'pointer',
            }}
          >
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              Tự bật: {activeOrigin}
            </span>
            <input type="checkbox" checked={originEnabled} onChange={() => void handleToggleOrigin()} />
          </label>
        ) : null}
      </div>

      <form onSubmit={handleSubmit} style={{ display: 'flex', gap: 6 }}>
        <input
          type="search"
          className="yk-input"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t.searchPlaceholder}
          data-testid="popup-search-input"
        />
        <button type="submit" className="yk-btn" disabled={loading}>
          {t.searchButton}
        </button>
        <button
          type="button"
          className="yk-btn"
          disabled={translating || !query.trim()}
          onClick={() => void handlePopupTranslate()}
          title="Dịch trên thiết bị bằng Chrome Built-in Translator"
          data-testid="popup-translate-btn"
        >
          {translating ? '...' : t.translateAction}
        </button>
      </form>

      {downloadProgress ? (
        <div className="yk-notice" style={{ padding: '6px 9px', fontSize: 12 }}>
          {downloadProgress}
        </div>
      ) : null}

      {translationRes ? (
        <div
          className="yk-example-box"
          style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12.5 }}
          data-testid="popup-translation-result"
        >
          <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', alignItems: 'center' }}>
            <span className="yk-badge yk-badge-jlpt">{t.aiGeneratedBadge}</span>
            <span className="yk-badge">{translationRes.providerId}</span>
            {translationRes.cached ? <span className="yk-badge">{t.cachedBadge}</span> : null}
          </div>
          {translationRes.partialErrors ? (
            <div style={{ color: 'var(--yk-danger)', fontSize: 11.5 }}>
              {Object.entries(translationRes.partialErrors)
                .map(([lang, msg]) => `ja → ${lang}: ${msg}`)
                .join(' | ')}
            </div>
          ) : null}
          {translationRes.translationVi ? (
            <div className="yk-meaning-vi">{translationRes.translationVi}</div>
          ) : null}
          {translationRes.translationEn ? (
            <div className="yk-meaning-en">{translationRes.translationEn}</div>
          ) : null}
        </div>
      ) : null}

      {statusMsg ? (
        <div className="yk-notice" style={{ padding: '6px 9px', fontSize: 12 }}>
          {statusMsg}
        </div>
      ) : null}

      <div style={{ maxHeight: 300, overflowY: 'auto' }}>
        {loading ? (
          <div style={{ textAlign: 'center', padding: 14, color: 'var(--yk-text-muted)', fontSize: 12.5 }}>
            Đang tra từ...
          </div>
        ) : response ? (
          <DictionaryResultView
            response={response}
            locale={settings.locale}
            showFurigana={settings.showFurigana}
            showSinoVi={settings.showSinoVi}
            showEnglish={settings.showEnglish}
            compact
            savedKeys={savedKeys}
            onSaveCandidate={handleSave}
            onSelectToken={(surface) => {
              setQuery(surface);
              void runLookup(surface);
            }}
          />
        ) : (
          <div className="yk-empty-state" style={{ padding: 14, fontSize: 12 }}>
            Bôi đen từ tiếng Nhật trên trang web sau khi bật Yakou, hoặc nhập từ vào ô tra cứu ở trên.
          </div>
        )}
      </div>

      <footer
        style={{
          marginTop: 'auto',
          paddingTop: 8,
          borderTop: '1px solid var(--yk-border)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
        }}
      >
        <span style={{ fontSize: 12, color: 'var(--yk-text-subtle)' }}>
          Đã lưu: <strong style={{ color: 'var(--yk-text)' }}>{savedCount}</strong> từ
        </span>
        <button
          type="button"
          className="yk-btn yk-btn-sm"
          onClick={() => void chrome.runtime.openOptionsPage()}
          data-testid="popup-open-options-btn"
        >
          {t.openManager}
        </button>
      </footer>
    </div>
  );
}
