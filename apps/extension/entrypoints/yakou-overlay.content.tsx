import { createRoot, type Root } from 'react-dom/client';
import { useState } from 'react';
import {
  DEFAULT_YAKOU_SETTINGS,
  getMessages,
  type CreateVocabularyInput,
  type LookupResponse,
  type RuntimeMessage,
  type RuntimeResponse,
  type YakouSettings,
} from '@yakou/shared-types';
import {
  containsJapanese,
  extractSurroundingSentence,
  normalizeJapaneseText,
} from '@yakou/japanese-engine';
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
  width: min(392px, calc(100vw - 24px));
  max-height: min(500px, calc(100vh - 28px));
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
  const width = Math.min(392, window.innerWidth - 24);
  const approxHeight = 320;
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

interface OverlayProps {
  top: number;
  left: number;
  settings: YakouSettings;
  loading: boolean;
  response: LookupResponse | null;
  errorText: string | null;
  savedKeys: Set<string>;
  contextSentence?: string;
  sourceUrl?: string;
  sourceTitle?: string;
  onClose: () => void;
  onSave: (input: CreateVocabularyInput) => Promise<void>;
  onSelectToken: (surface: string) => void;
}

function resolveTheme(pref: YakouSettings['theme']): 'dark' | 'light' {
  if (pref === 'light') return 'light';
  if (pref === 'system') {
    return window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  }
  return 'dark';
}

function OverlayPopover(props: OverlayProps) {
  const theme = resolveTheme(props.settings.theme);
  const t = getMessages(props.settings.locale);
  const [statusNote, setStatusNote] = useState<string | null>(null);

  const handleSave = async (input: CreateVocabularyInput) => {
    setStatusNote(null);
    await props.onSave(input);
    setStatusNote(`✓ ${t.savedWord}`);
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
            {t.localOnlyBadge}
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
        {props.loading ? (
          <div className="yk-overlay-loading">Đang tra từ điển cục bộ...</div>
        ) : props.errorText ? (
          <div className="yk-notice yk-notice-error">{props.errorText}</div>
        ) : props.response ? (
          <>
            {statusNote ? (
              <div
                className="yk-notice"
                style={{ marginBottom: 8, padding: '5px 9px', color: 'var(--yk-success)' }}
              >
                {statusNote}
              </div>
            ) : null}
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
          </>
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
    let currentSentence: string | undefined;
    let currentSavedKeys = new Set<string>();
    let currentResponse: LookupResponse | null = null;
    let requestCounter = 0;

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
    }) {
      const root = ensureMounted();
      root.render(
        <OverlayPopover
          top={currentPos.top}
          left={currentPos.left}
          settings={currentSettings}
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
          onClose={unmount}
          onSave={handleSaveVocab}
          onSelectToken={(surface) => {
            void performLookup(surface, currentSentence);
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

    async function performLookup(text: string, sentence: string | undefined) {
      const myReq = ++requestCounter;
      currentSentence = sentence;
      render({ loading: true, response: null, errorText: null });

      // Refresh settings once per lookup for live theme/locale updates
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
        render({ loading: false, response: null, errorText: res.error });
        return;
      }

      currentResponse = res.data;

      // Check duplicates for returned candidates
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
      render({ loading: false, response: res.data, errorText: null });
    }

    function handleSelectionTrigger() {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) return;

      // Guard sensitive fields (passwords, inputs, textareas, contenteditable, Yakou host)
      if (isSensitiveElement(sel.anchorNode) || isSensitiveElement(sel.focusNode)) {
        return;
      }

      const raw = normalizeJapaneseText(sel.toString());
      if (!raw || raw.length > MAX_SELECTION_LEN || !containsJapanese(raw)) {
        return;
      }

      const range = sel.getRangeAt(0);
      const rect = range.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return;

      currentPos = clampPosition(rect);

      // Extract surrounding paragraph text as candidate context sentence (saved only if user opts in)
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
      // Defer slightly so browser finalizes selection range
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
