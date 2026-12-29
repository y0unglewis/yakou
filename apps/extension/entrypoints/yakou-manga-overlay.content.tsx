/**
 * On-page Shadow DOM interactive manga translation overlay (Phase 5.3).
 * Injected strictly on demand by trusted extension pages (`registration: 'runtime'`, `matches: []`).
 * Zero API keys or credentials are ever delivered to this script.
 */
import { createRoot, type Root } from 'react-dom/client';
import { useEffect, useState } from 'react';
import {
  computeAdjacentOverlayPlacements,
  type OverlayReadingMode,
} from '@yakou/ocr-engine';
import {
  type LookupResponse,
  type RuntimeMessage,
  type RuntimeResponse,
} from '@yakou/shared-types';
import { DictionaryResultView } from '@yakou/ui';
import tokensCss from '@yakou/ui/styles.css?inline';

export interface MangaOverlayItem {
  regionId: string;
  x: number;
  y: number;
  width: number;
  height: number;
  japanese: string;
  translationVi?: string;
  translationEn?: string;
  engine?: 'tesseract.js' | 'gemini-vision';
  uncertain?: boolean;
}

export interface MangaOverlayPayload {
  mode: OverlayReadingMode;
  items: MangaOverlayItem[];
}

interface YakouMangaOverlayGlobal {
  __yakouMangaOverlayPayload?: MangaOverlayPayload;
  __yakouClearMangaOverlay?: () => void;
}

const HOST_ID = 'yakou-manga-overlay-host';

function sendMsg<T>(msg: RuntimeMessage): Promise<RuntimeResponse<T>> {
  return chrome.runtime.sendMessage(msg);
}

function MangaOverlayApp({
  payload,
  onClose,
}: {
  payload: MangaOverlayPayload;
  onClose: () => void;
}) {
  const [mode, setMode] = useState<OverlayReadingMode>(payload.mode);
  const [showAll, setShowAll] = useState(true);
  const [revealedIds, setRevealedIds] = useState<Set<string>>(() => new Set());
  const [viewport, setViewport] = useState(() => ({
    w: window.innerWidth,
    h: window.innerHeight,
  }));
  const [activeLookup, setActiveLookup] = useState<LookupResponse | null>(null);
  const [lookupError, setLookupError] = useState<string | null>(null);

  useEffect(() => {
    const onResize = () => setViewport({ w: window.innerWidth, h: window.innerHeight });
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') onClose();
    };
    window.addEventListener('resize', onResize, { passive: true });
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [onClose]);

  const placements = computeAdjacentOverlayPlacements(
    payload.items.map((it) => ({
      regionId: it.regionId,
      x: it.x,
      y: it.y,
      width: it.width,
      height: it.height,
      labelWidth: 210,
      labelHeight: mode === 'bilingual' ? 92 : 68,
    })),
    { width: viewport.w, height: viewport.h, padding: 12 },
  );

  const placementMap = new Map(placements.map((p) => [p.regionId, p]));
  const fallbackItems = payload.items.filter(
    (it) => placementMap.get(it.regionId)?.placement === 'panel-fallback',
  );

  const runLookup = async (text: string) => {
    setLookupError(null);
    const res = await sendMsg<LookupResponse>({ type: 'LOOKUP_TEXT', text, limit: 6 });
    if (res.ok) setActiveLookup(res.data);
    else setLookupError(res.error);
  };

  return (
    <div className="yk-root" data-theme="dark" style={{ pointerEvents: 'none' }}>
      <div
        style={{
          position: 'fixed',
          top: 12,
          right: 12,
          zIndex: 2147483647,
          display: 'flex',
          gap: 6,
          alignItems: 'center',
          background: '#101C2B',
          color: '#F3EFE6',
          border: '1px solid #E9D7AD',
          borderRadius: 10,
          padding: '6px 10px',
          pointerEvents: 'auto',
          boxShadow: '0 8px 24px rgba(0,0,0,0.45)',
        }}
      >
        <strong className="yk-jp-serif" style={{ color: '#E9D7AD', fontSize: 13 }}>
          夜行 Manga
        </strong>
        <select
          className="yk-select"
          style={{ width: 'auto', fontSize: 11.5, padding: '2px 6px' }}
          value={mode}
          onChange={(e) => setMode(e.target.value as OverlayReadingMode)}
        >
          <option value="immersion">Immersion</option>
          <option value="bilingual">Bilingual</option>
          <option value="translation">Translation</option>
        </select>
        <button
          type="button"
          className="yk-btn yk-btn-sm"
          onClick={() => setShowAll((v) => !v)}
        >
          {showAll ? 'Ẩn' : 'Hiện'}
        </button>
        <button type="button" className="yk-btn yk-btn-sm" onClick={onClose}>
          ×
        </button>
      </div>

      {showAll
        ? payload.items.map((item, idx) => {
            const p = placementMap.get(item.regionId);
            if (!p || p.placement === 'panel-fallback') return null;
            const revealed = revealedIds.has(item.regionId);
            return (
              <div
                key={item.regionId}
                style={{
                  position: 'fixed',
                  left: p.x,
                  top: p.y,
                  width: p.width,
                  maxHeight: 160,
                  overflowY: 'auto',
                  background: 'rgba(16, 28, 43, 0.94)',
                  color: '#F3EFE6',
                  border: '1px solid #8196AC',
                  borderRadius: 8,
                  padding: '6px 8px',
                  fontSize: 12,
                  pointerEvents: 'auto',
                  zIndex: 2147483645,
                  boxShadow: '0 4px 14px rgba(0,0,0,0.4)',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 4, marginBottom: 3 }}>
                  <span style={{ color: '#E9D7AD', fontWeight: 600 }}>#{idx + 1}</span>
                  <button
                    type="button"
                    className="yk-btn yk-btn-sm"
                    style={{ padding: '1px 5px', fontSize: 10.5 }}
                    onClick={() =>
                      setRevealedIds((prev) => {
                        const next = new Set(prev);
                        if (next.has(item.regionId)) next.delete(item.regionId);
                        else next.add(item.regionId);
                        return next;
                      })
                    }
                  >
                    {revealed ? 'Ẩn gốc' : 'Gốc'}
                  </button>
                </div>
                {mode === 'immersion' || mode === 'bilingual' || revealed ? (
                  <button
                    type="button"
                    className="yk-jp-serif"
                    style={{
                      background: 'transparent',
                      border: 'none',
                      color: '#F3EFE6',
                      padding: 0,
                      textAlign: 'left',
                      cursor: 'pointer',
                      fontSize: 12.5,
                      display: 'block',
                    }}
                    onClick={() => void runLookup(item.japanese)}
                  >
                    {item.japanese}
                  </button>
                ) : null}
                {(mode === 'bilingual' || mode === 'translation') && !revealed ? (
                  <div style={{ marginTop: 3, color: '#E9D7AD', fontSize: 12, display: 'flex', flexDirection: 'column', gap: 2 }}>
                    {item.translationVi ? <div>{item.translationVi}</div> : null}
                    {item.translationEn ? (
                      <div style={{ color: '#cbd5e1', fontSize: 11.5 }}>{item.translationEn}</div>
                    ) : null}
                    {!item.translationVi && !item.translationEn ? (
                      <div style={{ color: '#94a3b8' }}>Chưa có bản dịch</div>
                    ) : null}
                  </div>
                ) : null}
              </div>
            );
          })
        : null}

      {(showAll && fallbackItems.length > 0) || activeLookup || lookupError ? (
        <div
          style={{
            position: 'fixed',
            bottom: 12,
            right: 12,
            width: 'min(360px, calc(100vw - 24px))',
            maxHeight: '52vh',
            overflowY: 'auto',
            background: '#101C2B',
            color: '#F3EFE6',
            border: '1px solid #E9D7AD',
            borderRadius: 10,
            padding: 10,
            pointerEvents: 'auto',
            zIndex: 2147483646,
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            boxShadow: '0 8px 24px rgba(0,0,0,0.45)',
          }}
        >
          {fallbackItems.map((it) => (
            <div key={it.regionId} style={{ fontSize: 12, borderBottom: '1px solid #243B53', paddingBottom: 6 }}>
              <button
                type="button"
                className="yk-jp-serif"
                style={{ background: 'transparent', border: 'none', color: '#F3EFE6', padding: 0, cursor: 'pointer', textAlign: 'left' }}
                onClick={() => void runLookup(it.japanese)}
              >
                {it.japanese}
              </button>
              {it.translationVi ? <div style={{ color: '#E9D7AD' }}>{it.translationVi}</div> : null}
              {it.translationEn ? <div style={{ color: '#cbd5e1', fontSize: 11.5 }}>{it.translationEn}</div> : null}
            </div>
          ))}
          {lookupError ? <div style={{ color: '#f87171', fontSize: 12 }}>{lookupError}</div> : null}
          {activeLookup ? (
            <DictionaryResultView response={activeLookup} locale="vi" compact showFurigana showSinoVi showEnglish />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export default defineContentScript({
  matches: [],
  registration: 'runtime',
  main() {
    const iso = globalThis as unknown as YakouMangaOverlayGlobal;
    iso.__yakouClearMangaOverlay?.();

    const payload = iso.__yakouMangaOverlayPayload;
    delete iso.__yakouMangaOverlayPayload;
    if (!payload || !Array.isArray(payload.items) || payload.items.length === 0) {
      return;
    }

    document.getElementById(HOST_ID)?.remove();
    const host = document.createElement('div');
    host.id = HOST_ID;
    const shadow = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = tokensCss;
    const mount = document.createElement('div');
    shadow.append(style, mount);
    document.documentElement.appendChild(host);

    const root: Root = createRoot(mount);
    const cleanup = () => {
      window.removeEventListener('pagehide', cleanup);
      window.removeEventListener('popstate', cleanup);
      window.removeEventListener('hashchange', cleanup);
      root.unmount();
      host.remove();
      delete iso.__yakouClearMangaOverlay;
    };

    iso.__yakouClearMangaOverlay = cleanup;
    window.addEventListener('pagehide', cleanup);
    window.addEventListener('popstate', cleanup);
    window.addEventListener('hashchange', cleanup);

    root.render(<MangaOverlayApp payload={payload} onClose={cleanup} />);
  },
});
