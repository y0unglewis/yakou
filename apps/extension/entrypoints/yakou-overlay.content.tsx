import { createRoot, type Root } from 'react-dom/client';
import { useRef, useState } from 'react';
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
import {
  containsJapanese,
  detectTextLanguage,
  extractSurroundingSentence,
  normalizeJapaneseText,
  type LanguageDetectionResult,
} from '@yakou/japanese-engine';
import { ChromeBuiltInProvider, TranslationError } from '@yakou/translation-engine';
import { DictionaryResultView, makeCandidateKey } from '@yakou/ui';
import tokensCss from '@yakou/ui/styles.css?inline';

declare global {
  interface Window {
    __YAKOU_OVERLAY_ACTIVE__?: boolean;
  }
}

const HOST_ID = 'yakou-overlay-host';
const MAX_SELECTION_LEN = 260;

const OVERLAY_CSS = `
:host {
  all: initial;
  position: fixed;
  z-index: 2147483646;
  top: 0;
  left: 0;
  width: 0;
  height: 0;
  pointer-events: none;
  font-family: 'Inter', 'Be Vietnam Pro', system-ui, -apple-system, sans-serif;
}

.yk-overlay-popover {
  pointer-events: auto;
  position: fixed;
  width: min(416px, calc(100vw - 24px));
  max-height: min(560px, calc(100vh - 28px));
  display: flex;
  flex-direction: column;
  border-radius: 12px;
  background: var(--yk-bg);
  color: var(--yk-text);
  box-shadow: var(--yk-shadow);
  border: 1px solid var(--yk-border-strong);
  overflow: hidden;
}

.yk-overlay-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 9px 12px;
  background: var(--yk-bg-elevated);
  border-bottom: 1px solid var(--yk-border);
  gap: 8px;
}

.yk-overlay-brand {
  display: flex;
  align-items: baseline;
  gap: 6px;
  font-size: 13px;
  font-weight: 600;
  color: var(--yk-accent);
  letter-spacing: 0.02em;
}

.yk-overlay-body {
  padding: 10px 12px;
  overflow-y: auto;
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.yk-overlay-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding: 8px;
  border-radius: 8px;
  background: var(--yk-bg-elevated);
  border: 1px solid var(--yk-border);
}

.yk-translation-box {
  padding: 10px 12px;
  border-radius: 8px;
  background: var(--yk-bg-elevated);
  border: 1px solid var(--yk-border-strong);
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 13px;
}

.yk-overlay-close {
  border: none;
  background: transparent;
  color: var(--yk-text-muted);
  cursor: pointer;
  font-size: 16px;
  line-height: 1;
  padding: 3px 6px;
  border-radius: 4px;
}

.yk-overlay-close:hover {
  background: var(--yk-bg-hover);
  color: var(--yk-text);
}

.yk-overlay-loading {
  padding: 18px 8px;
  text-align: center;
  font-size: 12.5px;
  color: var(--yk-text-muted);
}
`;

function isSensitiveElement(node: Node | null): boolean {
  const el =
    node instanceof Element ? node : node?.parentElement ?? document.activeElement;
  if (!el) return false;
  if (el.closest(`#${HOST_ID}`)) return true;

  if (el instanceof HTMLInputElement) {
    const type = (el.type || 'text').toLowerCase();
    if (['password', 'email', 'tel', 'number', 'hidden', 'credit-card'].includes(type)) {
      return true;
    }
    const ac = (el.getAttribute('autocomplete') || '').toLowerCase();
    if (/(password|cc-|one-time-code|secret|token)/.test(ac)) return true;
  }

  if (el instanceof HTMLTextAreaElement) return true;
  if (el instanceof HTMLElement && el.isContentEditable) return true;
  if (el.closest('input, textarea, [contenteditable="true"], [contenteditable=""]')) {
    return true;
  }
  return false;
}

function sendRuntimeMessage<T>(msg: RuntimeMessage): Promise<RuntimeResponse<T>> {
  return chrome.runtime.sendMessage(msg);
}

function clampPosition(rect: DOMRect): { top: number; left: number } {
  const width = Math.min(416, window.innerWidth - 24);
  const approxHeight = 360;
  let left = rect.left;
  if (left + width > window.innerWidth - 12) {
    left = window.innerWidth - width - 12;
  }
  left = Math.max(12, left);

  let top = rect.bottom + 10;
  if (top + approxHeight > window.innerHeight - 12 && rect.top > approxHeight + 12) {
    top = Math.max(12, rect.top - approxHeight - 10);
  }
  top = Math.max(12, Math.min(top, window.innerHeight - 120));
  return { top, left };
}

function resolveTheme(pref: YakouSettings['theme']): 'dark' | 'light' {
  if (pref === 'light') return 'light';
  if (pref === 'system') {
    return window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  }
  return 'dark';
}

interface OverlayProps {
  top: number;
  left: number;
  selectedText: string;
  settings: YakouSettings;
  builtInProvider: ChromeBuiltInProvider;
  loading: boolean;
  response: LookupResponse | null;
  errorText: string | null;
  savedKeys: Set<string>;
  contextSentence?: string;
  sourceUrl?: string;
  sourceTitle?: string;
  langInfo?: LanguageDetectionResult;
  onOverrideJapanese?: () => void;
  onClose: () => void;
  onSave: (input: CreateVocabularyInput) => Promise<void>;
  onSelectToken: (surface: string) => void;
}

function OverlayPopover(props: OverlayProps) {
  const theme = resolveTheme(props.settings.theme);
  const t = getMessages(props.settings.locale);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [translating, setTranslating] = useState(false);
  const [explaining, setExplaining] = useState(false);
  const [downloadProgress, setDownloadProgress] = useState<string | null>(null);
  const [activeReqId, setActiveReqId] = useState<string | null>(null);
  const [translationRes, setTranslationRes] = useState<TranslationResult | null>(null);
  const [explainRes, setExplainRes] = useState<TranslationResult | null>(null);
  const [transError, setTransError] = useState<string | null>(null);
  const localAbortRef = useRef<AbortController | null>(null);
  const activeReqIdRef = useRef<string | null>(null);

  const handleSave = async (input: CreateVocabularyInput) => {
    setStatusNote(null);
    await props.onSave(input);
    setStatusNote(`✓ ${t.savedWord}`);
  };

  const runLocalBuiltIn = async (
    reqId: string,
    localController: AbortController,
    fallbackReason?: string,
  ): Promise<TranslationResult> => {
    const mode = props.settings.translation.mode;
    const targets = props.settings.translation.targets;

    if (props.settings.translation.cacheEnabled) {
      try {
        const cachedRes = await sendRuntimeMessage<TranslationResult | null>({
          type: 'GET_CACHED_TRANSLATION',
          providerId: 'chrome-built-in-translator',
          text: props.selectedText,
          targets,
        });
        if (cachedRes.ok && cachedRes.data) {
          return {
            ...cachedRes.data,
            mode,
            ...(fallbackReason ? { fallbackUsed: true, fallbackReason } : {}),
          };
        }
      } catch {
        // Proceed with live on-device translation if cache lookup fails
      }
    }

    if (typeof (globalThis as { Translator?: unknown }).Translator === 'undefined') {
      if (!window.isSecureContext) {
        throw new Error(
          'Chrome Built-in Translator chỉ khả dụng trên trang HTTPS/localhost. Hãy mở Popup Yakou hoặc Cài đặt Dịch thuật để dịch trên thiết bị.',
        );
      }
      throw new Error('Trình duyệt hiện tại không hỗ trợ Chrome Built-in Translator API.');
    }

    try {
      const res = await props.builtInProvider.translate(
        {
          text: props.selectedText,
          sourceLanguage: 'ja',
          targets,
          operation: 'translate',
          userConsentedToExternalTransfer: false,
          requestId: reqId,
        },
        {
          signal: localController.signal,
          requireUserActivation: true,
          onDownloadProgress: (lang, p) => {
            if (activeReqIdRef.current === reqId) {
              setDownloadProgress(`Đang tải mô hình ja → ${lang}: ${Math.round(p * 100)}%`);
            }
          },
        },
      );
      void sendRuntimeMessage({
        type: 'STORE_CACHED_TRANSLATION',
        text: props.selectedText,
        targets,
        ...(res.translationVi !== undefined ? { translationVi: res.translationVi } : {}),
        ...(res.translationEn !== undefined ? { translationEn: res.translationEn } : {}),
        ...(res.partialErrors ? { partialErrors: res.partialErrors } : {}),
        elapsedMs: res.elapsedMs,
        estimatedInputTokens: res.usage?.estimatedInputTokens,
        estimatedOutputTokens: res.usage?.estimatedOutputTokens,
      }).catch(() => {});

      return {
        ...res,
        mode,
        ...(fallbackReason ? { fallbackUsed: true, fallbackReason } : {}),
      };
    } catch (err) {
      if (!(err instanceof TranslationError && err.code === 'CANCELLED')) {
        void sendRuntimeMessage({ type: 'RECORD_BUILTIN_FAILURE' }).catch(() => {});
      }
      throw err;
    }
  };

  const runTranslationOp = async (op: 'translate' | 'explain') => {
    const reqId = `ov_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const localController = new AbortController();
    localAbortRef.current = localController;
    activeReqIdRef.current = reqId;
    setActiveReqId(reqId);
    setTransError(null);
    setDownloadProgress(null);
    if (op === 'translate') setTranslating(true);
    else setExplaining(true);

    try {
      const mode = props.settings.translation.mode;
      if (op === 'translate' && mode === 'built-in') {
        const res = await runLocalBuiltIn(reqId, localController);
        if (activeReqIdRef.current !== reqId) return;
        setTranslationRes(res);
        return;
      }
      if (op === 'explain' && mode === 'built-in') {
        setTransError(
          'Chế độ Built-in chỉ hỗ trợ dịch văn bản, không hỗ trợ giải thích ngữ pháp.',
        );
        return;
      }

      const res = await sendRuntimeMessage<TranslationResult>({
        type: op === 'explain' ? 'EXPLAIN_TEXT' : 'TRANSLATE_TEXT',
        text: props.selectedText,
        targets: props.settings.translation.targets,
        contextSentence: props.contextSentence,
        requestId: reqId,
      });
      if (activeReqIdRef.current !== reqId) return;
      if (!res.ok) {
        if (
          op === 'translate' &&
          mode === 'hybrid' &&
          props.settings.translation.hybridFallbackToBuiltIn &&
          res.fallbackEligible
        ) {
          const fallback = await runLocalBuiltIn(
            reqId,
            localController,
            `Gemini không khả dụng (${res.error}) — đã chuyển sang Built-in cục bộ.`,
          );
          if (activeReqIdRef.current !== reqId) return;
          setTranslationRes(fallback);
          return;
        }
        setTransError(res.error);
        return;
      }
      if (op === 'translate') setTranslationRes(res.data);
      else setExplainRes(res.data);
    } catch (err) {
      if (activeReqIdRef.current !== reqId) return;
      if (err instanceof TranslationError && err.code === 'CANCELLED') return;
      setTransError(err instanceof Error ? err.message : String(err));
    } finally {
      if (activeReqIdRef.current === reqId) {
        activeReqIdRef.current = null;
        localAbortRef.current = null;
        setActiveReqId(null);
        setDownloadProgress(null);
        if (op === 'translate') setTranslating(false);
        else setExplaining(false);
      }
    }
  };

  const handleCancel = async () => {
    const reqId = activeReqIdRef.current;
    if (!reqId) return;
    localAbortRef.current?.abort();
    localAbortRef.current = null;
    activeReqIdRef.current = null;
    setActiveReqId(null);
    setDownloadProgress(null);
    setTranslating(false);
    setExplaining(false);
    await sendRuntimeMessage({ type: 'CANCEL_TRANSLATION', requestId: reqId }).catch(() => {});
  };

  const handleCopy = async () => {
    const lines = [
      translationRes?.translationVi ?? '',
      translationRes?.translationEn ?? '',
    ].filter(Boolean);
    if (lines.length === 0) return;
    await navigator.clipboard.writeText(lines.join('\n')).catch(() => {});
    setStatusNote(t.copiedNotice);
  };

  const handleSendSelectionToReader = () => {
    const textToSend = (props.contextSentence || props.selectedText || '').trim();
    if (!textToSend) return;
    const safeUrl =
      props.sourceUrl && (props.sourceUrl.startsWith('http://') || props.sourceUrl.startsWith('https://'))
        ? props.sourceUrl
        : undefined;
    const payload = {
      format: 'yakou-reader-transfer' as const,
      schemaVersion: 1 as const,
      exportedAt: new Date().toISOString(),
      sourceApp: 'yakou-extension' as const,
      title: (props.sourceTitle || textToSend.slice(0, 32)).slice(0, 300),
      text: textToSend.slice(0, 50_000),
      ...(safeUrl ? { sourceUrl: safeUrl } : {}),
      ...(props.sourceTitle ? { sourceTitle: props.sourceTitle.slice(0, 300) } : {}),
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `yakou-reader-selection-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    setStatusNote('Đã xuất tệp chuyển sang Yakou Reader (không kèm khóa hay cài đặt).');
  };

  const handleSaveSentenceAndTranslation = async () => {
    if (!translationRes) return;
    const topCand = props.response?.candidates[0];
    const headword = topCand?.entry.headword ?? props.selectedText.slice(0, 40);
    const reading = topCand?.entry.reading ?? props.selectedText.slice(0, 60);
    const grammarText = explainRes?.grammarPoints
      ?.map((g) => `${g.pattern}: ${g.explanation}`)
      .join('\n');

    await handleSave({
      dictionaryId: topCand?.entry.id,
      headword,
      reading,
      meaningsVi: topCand?.entry.senses.flatMap((s) => s.meaningsVi).filter(Boolean) ?? [],
      viStatus: topCand?.entry.senses[0]?.viStatus ?? 'unavailable',
      meaningsEn: topCand?.entry.senses.flatMap((s) => s.meaningsEn).slice(0, 8) ?? [],
      sinoVi:
        topCand?.kanjiDetails.flatMap((k) =>
          k.sinoVi.length > 0 ? [`${k.character}:${k.sinoVi[0]}`] : [],
        ) ?? [],
      pos: topCand?.entry.pos.slice(0, 6) ?? [],
      jlptLevel: topCand?.entry.jlptLevel,
      sentence: (props.contextSentence || props.selectedText).slice(0, 1000),
      translationVi: translationRes.translationVi,
      translationEn: translationRes.translationEn,
      translationProvider: translationRes.providerId,
      grammarNotes: grammarText,
      tags: ['translation', ...(topCand?.entry.jlptLevel ? [topCand.entry.jlptLevel] : [])],
      ...(props.sourceUrl
        ? {
            source: {
              url: props.sourceUrl,
              title: props.sourceTitle?.slice(0, 300),
              capturedAt: new Date().toISOString(),
            },
          }
        : {}),
    });
  };

  return (
    <div
      className="yk-root yk-overlay-popover"
      data-theme={theme}
      data-testid="yakou-overlay-popover"
      role="dialog"
      aria-label={t.brandName}
      style={{ top: props.top, left: props.left }}
    >
      <div className="yk-overlay-header">
        <div className="yk-overlay-brand">
          <span className="yk-jp-serif">夜行</span>
          <span>Yakou</span>
          <span className="yk-badge" style={{ fontWeight: 500 }}>
            {props.settings.translation.mode}
          </span>
        </div>
        <button
          type="button"
          className="yk-overlay-close"
          onClick={props.onClose}
          aria-label="Close"
        >
          ×
        </button>
      </div>

      <div className="yk-overlay-body">
        {statusNote ? (
          <div className="yk-notice" style={{ padding: '5px 9px', color: 'var(--yk-success)' }}>
            {statusNote}
          </div>
        ) : null}

        {props.langInfo && (props.langInfo.language === 'zh-Hans' || props.langInfo.language === 'zh-Hant') ? (
          <div className="yk-notice" data-testid="overlay-lang-notice" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div>
              Phát hiện có thể là tiếng Trung (
              <strong>{props.langInfo.language === 'zh-Hans' ? 'Giản thể' : 'Phồn thể'}</strong>
              ), không phải tiếng Nhật.
            </div>
            {props.onOverrideJapanese ? (
              <button
                type="button"
                className="yk-btn yk-btn-sm"
                style={{ alignSelf: 'flex-start' }}
                onClick={props.onOverrideJapanese}
                data-testid="overlay-force-ja-btn"
              >
                Tra như tiếng Nhật
              </button>
            ) : null}
          </div>
        ) : props.langInfo?.language === 'ambiguous-han' ? (
          <div className="yk-provenance" data-testid="overlay-ambiguous-han-hint">
            Chữ Hán dùng chung (Nhật/Trung) — đang tra theo từ điển tiếng Nhật.
          </div>
        ) : null}

        {/* Explicit user-initiated AI actions (never auto-run on hover/selection!) */}
        <div className="yk-overlay-actions">
          <button
            type="button"
            className="yk-btn yk-btn-sm yk-btn-primary"
            disabled={translating}
            onClick={() => void runTranslationOp('translate')}
            data-testid="overlay-translate-btn"
          >
            {translating ? '...' : t.translateAction}
          </button>
          {props.settings.translation.mode !== 'built-in' ? (
            <button
              type="button"
              className="yk-btn yk-btn-sm"
              disabled={explaining}
              onClick={() => void runTranslationOp('explain')}
              data-testid="overlay-explain-btn"
            >
              {explaining ? '...' : t.explainAction}
            </button>
          ) : null}
          <button
            type="button"
            className="yk-btn yk-btn-sm"
            onClick={handleSendSelectionToReader}
            data-testid="overlay-send-reader-btn"
          >
            {t.sendToReader}
          </button>
          {activeReqId ? (
            <button
              type="button"
              className="yk-btn yk-btn-sm yk-btn-danger"
              onClick={() => void handleCancel()}
              data-testid="overlay-cancel-btn"
            >
              {t.cancel}
            </button>
          ) : null}
        </div>

        {downloadProgress ? (
          <div className="yk-notice" data-testid="overlay-download-progress">
            {downloadProgress}
          </div>
        ) : null}

        {transError ? (
          <div className="yk-notice yk-notice-error" data-testid="overlay-translation-error">
            {transError}
          </div>
        ) : null}

        {translationRes ? (
          <div className="yk-translation-box" data-testid="overlay-translation-result">
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, alignItems: 'center' }}>
              <span className="yk-badge yk-badge-jlpt">{t.aiGeneratedBadge}</span>
              <span className="yk-badge">{translationRes.providerId}</span>
              {translationRes.cached ? <span className="yk-badge">{t.cachedBadge}</span> : null}
              {translationRes.fallbackUsed ? (
                <span className="yk-badge">{t.fallbackBadge}</span>
              ) : null}
            </div>
            {translationRes.fallbackReason ? (
              <div className="yk-provenance">{translationRes.fallbackReason}</div>
            ) : null}
            {translationRes.partialErrors ? (
              <div className="yk-notice yk-notice-error" style={{ fontSize: 12 }}>
                {Object.entries(translationRes.partialErrors)
                  .map(([lang, msg]) => `ja → ${lang}: ${msg}`)
                  .join(' | ')}
              </div>
            ) : null}
            {translationRes.translationVi ? (
              <div>
                <div className="yk-meaning-label">{t.translationViLabel}</div>
                <div className="yk-meaning-vi">{translationRes.translationVi}</div>
              </div>
            ) : null}
            {translationRes.translationEn ? (
              <div>
                <div className="yk-meaning-label">{t.translationEnLabel}</div>
                <div className="yk-meaning-en">{translationRes.translationEn}</div>
              </div>
            ) : null}
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 2 }}>
              <button type="button" className="yk-btn yk-btn-sm" onClick={() => void handleCopy()}>
                {t.copyAction}
              </button>
              <button
                type="button"
                className="yk-btn yk-btn-sm"
                onClick={() => void handleSaveSentenceAndTranslation()}
              >
                {t.saveWithTranslation}
              </button>
            </div>
          </div>
        ) : null}

        {explainRes ? (
          <div className="yk-translation-box" data-testid="overlay-explain-result">
            <div style={{ display: 'flex', gap: 5, alignItems: 'center' }}>
              <span className="yk-meaning-label">{t.grammarExplanationTitle}</span>
              <span className="yk-badge yk-badge-jlpt">{t.aiGeneratedBadge}</span>
            </div>
            {explainRes.summary ? <div style={{ fontSize: 12.5 }}>{explainRes.summary}</div> : null}
            {explainRes.grammarPoints?.map((gp, i) => (
              <div key={`${gp.pattern}-${i}`} className="yk-example-box">
                <strong className="yk-jp">{gp.pattern}</strong>
                <div>{gp.explanation}</div>
              </div>
            ))}
            {explainRes.nuanceNotes ? (
              <div className="yk-provenance">
                <strong>{t.nuanceLabel}:</strong> {explainRes.nuanceNotes}
              </div>
            ) : null}
          </div>
        ) : null}

        {props.loading ? (
          <div className="yk-overlay-loading">Đang tra từ điển cục bộ...</div>
        ) : props.errorText ? (
          <div className="yk-notice yk-notice-error">{props.errorText}</div>
        ) : props.response ? (
          <DictionaryResultView
            response={props.response}
            locale={props.settings.locale}
            showFurigana={props.settings.showFurigana}
            showSinoVi={props.settings.showSinoVi}
            showEnglish={props.settings.showEnglish}
            compact
            savedKeys={props.savedKeys}
            contextSentence={props.contextSentence}
            sourceUrl={props.sourceUrl}
            sourceTitle={props.sourceTitle}
            defaultCaptureSentence={props.settings.captureSentenceByDefault}
            defaultCaptureSource={props.settings.captureSourceUrlByDefault}
            onSaveCandidate={handleSave}
            onSelectToken={props.onSelectToken}
          />
        ) : null}
      </div>
    </div>
  );
}

export default defineContentScript({
  registration: 'runtime',
  matches: [],
  main() {
    if (window.__YAKOU_OVERLAY_ACTIVE__) return;
    window.__YAKOU_OVERLAY_ACTIVE__ = true;

    let hostEl: HTMLDivElement | null = null;
    let reactRoot: Root | null = null;
    let currentSettings: YakouSettings = { ...DEFAULT_YAKOU_SETTINGS };
    let currentPos = { top: 24, left: 24 };
    let currentSelection = '';
    let currentSentence: string | undefined;
    let currentSavedKeys = new Set<string>();
    let currentResponse: LookupResponse | null = null;
    let requestCounter = 0;
    const builtInProvider = new ChromeBuiltInProvider();
    window.addEventListener('pagehide', () => {
      builtInProvider.destroy();
    });

    function ensureMounted(): Root {
      if (hostEl && reactRoot && document.body.contains(hostEl)) {
        return reactRoot;
      }
      hostEl = document.createElement('div');
      hostEl.id = HOST_ID;
      const shadow = hostEl.attachShadow({ mode: 'open' });

      const styleEl = document.createElement('style');
      styleEl.textContent = `${tokensCss}\n${OVERLAY_CSS}`;
      shadow.appendChild(styleEl);

      const mount = document.createElement('div');
      shadow.appendChild(mount);

      document.body.appendChild(hostEl);
      reactRoot = createRoot(mount);
      return reactRoot;
    }

    function unmount() {
      if (reactRoot) {
        reactRoot.unmount();
        reactRoot = null;
      }
      if (hostEl) {
        hostEl.remove();
        hostEl = null;
      }
      currentResponse = null;
    }

    function render(state: {
      loading: boolean;
      response: LookupResponse | null;
      errorText: string | null;
      langInfo?: LanguageDetectionResult;
      forceJapanese?: boolean;
    }) {
      const root = ensureMounted();
      root.render(
        <OverlayPopover
          key={currentSelection}
          top={currentPos.top}
          left={currentPos.left}
          selectedText={currentSelection}
          settings={currentSettings}
          builtInProvider={builtInProvider}
          loading={state.loading}
          response={state.response}
          errorText={state.errorText}
          savedKeys={currentSavedKeys}
          contextSentence={currentSentence}
          sourceUrl={
            location.protocol === 'http:' || location.protocol === 'https:'
              ? location.href
              : undefined
          }
          sourceTitle={document.title || undefined}
          langInfo={state.forceJapanese ? undefined : state.langInfo}
          onOverrideJapanese={
            state.langInfo && (state.langInfo.language === 'zh-Hans' || state.langInfo.language === 'zh-Hant')
              ? () => {
                  void performLookup(currentSelection, currentSentence, true);
                }
              : undefined
          }
          onClose={unmount}
          onSave={handleSaveVocab}
          onSelectToken={(surface) => {
            void performLookup(surface, currentSentence, true);
          }}
        />,
      );
    }

    async function handleSaveVocab(input: CreateVocabularyInput) {
      const res = await sendRuntimeMessage<{ saved: boolean; duplicate: boolean }>({
        type: 'SAVE_VOCAB',
        item: input,
      });
      if (!res.ok) {
        render({ loading: false, response: currentResponse, errorText: res.error });
        return;
      }
      currentSavedKeys = new Set(currentSavedKeys).add(
        makeCandidateKey(input.headword, input.reading),
      );
      render({ loading: false, response: currentResponse, errorText: null });
    }

    async function performLookup(
      text: string,
      sentence: string | undefined,
      forceJapanese = false,
    ) {
      const myReq = ++requestCounter;
      currentSelection = text;
      currentSentence = sentence;
      const langInfo = detectTextLanguage(text);
      if (
        !forceJapanese &&
        (langInfo.language === 'zh-Hans' || langInfo.language === 'zh-Hant')
      ) {
        currentResponse = null;
        render({ loading: false, response: null, errorText: null, langInfo });
        return;
      }
      render({ loading: true, response: null, errorText: null, langInfo, forceJapanese });

      try {
        const settingsRes = await sendRuntimeMessage<YakouSettings>({ type: 'GET_SETTINGS' });
        if (settingsRes.ok && myReq === requestCounter) {
          currentSettings = settingsRes.data;
        }
      } catch {
        // Keep cached settings
      }

      const res = await sendRuntimeMessage<LookupResponse>({
        type: 'LOOKUP_TEXT',
        text,
        limit: currentSettings.popupMaxCandidates,
      });

      if (myReq !== requestCounter) return;
      if (!res.ok) {
        render({ loading: false, response: null, errorText: res.error, langInfo, forceJapanese });
        return;
      }

      currentResponse = res.data;

      const nextSaved = new Set<string>();
      await Promise.all(
        res.data.candidates.map(async (cand) => {
          const dupRes = await sendRuntimeMessage<{ isDuplicate: boolean }>({
            type: 'CHECK_DUPLICATE',
            headword: cand.entry.headword,
            reading: cand.entry.reading,
          });
          if (dupRes.ok && dupRes.data.isDuplicate) {
            nextSaved.add(makeCandidateKey(cand.entry.headword, cand.entry.reading));
          }
        }),
      );

      if (myReq !== requestCounter) return;
      currentSavedKeys = nextSaved;
      render({ loading: false, response: res.data, errorText: null, langInfo, forceJapanese });
    }

    function handleSelectionTrigger() {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) return;
      if (isSensitiveElement(sel.anchorNode) || isSensitiveElement(sel.focusNode)) return;

      const raw = normalizeJapaneseText(sel.toString());
      if (!raw || raw.length > MAX_SELECTION_LEN || !containsJapanese(raw)) return;

      const range = sel.getRangeAt(0);
      const rect = range.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return;

      currentPos = clampPosition(rect);

      const blockEl =
        sel.anchorNode instanceof Element
          ? sel.anchorNode.closest('p, li, div, article, section, td, h1, h2, h3')
          : sel.anchorNode?.parentElement?.closest('p, li, div, article, section, td, h1, h2, h3');
      const sentence = blockEl?.textContent
        ? extractSurroundingSentence(blockEl.textContent, raw)
        : raw;

      void performLookup(raw, sentence);
    }

    document.addEventListener('mouseup', (e) => {
      if (e.target instanceof Element && e.target.closest(`#${HOST_ID}`)) return;
      setTimeout(handleSelectionTrigger, 20);
    });

    document.addEventListener('keyup', (e) => {
      if (e.key === 'Escape') {
        unmount();
        return;
      }
      if (e.shiftKey && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) {
        handleSelectionTrigger();
      }
    });

    document.addEventListener('mousedown', (e) => {
      if (!hostEl) return;
      const path = e.composedPath();
      if (!path.includes(hostEl)) {
        unmount();
      }
    });
  },
});
