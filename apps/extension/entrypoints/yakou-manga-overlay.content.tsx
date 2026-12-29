/**
 * On-page Shadow DOM interactive manga translation overlay (Phase 5.3 / 5.3.1).
 * Injected strictly on demand by trusted extension pages (`registration: 'runtime'`, `matches: []`).
 *
 * Phase 5.3.1 alignment & lifecycle guarantees:
 * - Binds to exact source document ID + URL + capture geometry (never origin alone).
 * - Projects overlay cards dynamically against live anchor `<img>`/`<canvas>` bounding rect
 *   or document scroll coordinates (handles scroll, zoom, resize, and DPR cleanly).
 * - Invalidates/hides on-image cards if anchor element mutates/disconnects or zoom/viewport
 *   drifts without an anchor, offering recapture guidance and accessible results panel fallback.
 * - Cleans up automatically on navigation, `pagehide`, `popstate`, `hashchange`, SPA URL changes,
 *   Escape, or manual dismiss.
 * - Zero API keys or credentials are ever delivered to this script.
 */
import { createRoot, type Root } from 'react-dom/client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  computeAdjacentOverlayPlacements,
  type OverlayReadingMode,
} from '@yakou/ocr-engine';
import {
  type LookupResponse,
  type OcrCaptureGeometry,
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
  expectedUrl: string;
  expectedDocumentId: string;
  captureGeometry: OcrCaptureGeometry;
  items: MangaOverlayItem[];
}

interface YakouCaptureAnchorEntry {
  element: WeakRef<Element>;
  initialSrc: string;
  naturalWidth: number;
  naturalHeight: number;
  rectDocX: number;
  rectDocY: number;
  rectWidth: number;
  rectHeight: number;
}

interface YakouMangaOverlayGlobal {
  __yakouMangaOverlayPayload?: MangaOverlayPayload;
  __yakouClearMangaOverlay?: () => void;
  __yakouDocInstanceId?: string;
  __yakouCaptureAnchors?: Map<string, YakouCaptureAnchorEntry>;
}

const HOST_ID = 'yakou-manga-overlay-host';

function sendMsg<T>(msg: RuntimeMessage): Promise<RuntimeResponse<T>> {
  return chrome.runtime.sendMessage(msg);
}

interface ProjectedBox {
  regionId: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

function projectItemsToViewport(
  payload: MangaOverlayPayload,
  anchorEntry: YakouCaptureAnchorEntry | null,
): { boxes: ProjectedBox[]; invalidReason: string | null } {
  const geom = payload.captureGeometry;

  // 1. Anchored mode (preferred: tracks live <img>/<canvas> across scroll, zoom, and resize)
  if (geom.anchorImage) {
    const el = anchorEntry?.element.deref() ?? null;
    if (!el || !el.isConnected) {
      return {
        boxes: [],
        invalidReason: 'Ảnh trên trang đã thay đổi hoặc bị gỡ — đã ẩn overlay trên ảnh. Vui lòng chụp lại.',
      };
    }
    if (el instanceof HTMLImageElement) {
      const liveSrc = el.currentSrc || el.getAttribute('src') || '';
      if (
        (geom.anchorImage.src && liveSrc !== geom.anchorImage.src) ||
        (geom.anchorImage.naturalWidth > 0 && el.naturalWidth !== geom.anchorImage.naturalWidth)
      ) {
        return {
          boxes: [],
          invalidReason: 'Ảnh trên trang đã bị thay thế — vui lòng chụp lại vùng ảnh mới.',
        };
      }
    }
    const liveRect = el.getBoundingClientRect();
    if (liveRect.width < 12 || liveRect.height < 12) {
      return {
        boxes: [],
        invalidReason: 'Ảnh gốc không còn hiển thị rõ — vui lòng chụp lại.',
      };
    }
    const orig = geom.anchorImage;
    const boxes: ProjectedBox[] = payload.items.map((it) => {
      const itemDocX = it.x + geom.scrollX;
      const itemDocY = it.y + geom.scrollY;
      const relX = (itemDocX - orig.rectDocX) / orig.rectWidth;
      const relY = (itemDocY - orig.rectDocY) / orig.rectHeight;
      const relW = it.width / orig.rectWidth;
      const relH = it.height / orig.rectHeight;
      return {
        regionId: it.regionId,
        x: liveRect.left + relX * liveRect.width,
        y: liveRect.top + relY * liveRect.height,
        width: Math.max(12, relW * liveRect.width),
        height: Math.max(12, relH * liveRect.height),
      };
    });
    return { boxes, invalidReason: null };
  }

  // 2. Document-scroll fallback (no anchor element): tracks scroll cleanly, invalidates on zoom/DPR/width drift
  const curDpr = window.devicePixelRatio || 1;
  const curZoom = window.visualViewport?.scale ?? 1;
  if (
    Math.abs(curDpr - geom.devicePixelRatio) > 0.05 ||
    Math.abs(curZoom - geom.visualZoom) > 0.05 ||
    Math.abs(window.innerWidth - geom.viewportWidth) > 40
  ) {
    return {
      boxes: [],
      invalidReason:
        'Mức thu phóng hoặc kích thước cửa sổ đã thay đổi — đã ẩn overlay trên ảnh để tránh lệch vị trí.',
    };
  }

  const boxes: ProjectedBox[] = payload.items.map((it) => {
    const docX = it.x + geom.scrollX;
    const docY = it.y + geom.scrollY;
    return {
      regionId: it.regionId,
      x: docX - window.scrollX,
      y: docY - window.scrollY,
      width: it.width,
      height: it.height,
    };
  });
  return { boxes, invalidReason: null };
}

function MangaOverlayApp({
  payload,
  anchorEntry,
  onClose,
}: {
  payload: MangaOverlayPayload;
  anchorEntry: YakouCaptureAnchorEntry | null;
  onClose: () => void;
}) {
  const [mode, setMode] = useState<OverlayReadingMode>(payload.mode);
  const [showAll, setShowAll] = useState(true);
  const [showPanel, setShowPanel] = useState(false);
  const [revealedIds, setRevealedIds] = useState<Set<string>>(() => new Set());
  const [layoutTick, setLayoutTick] = useState(0);
  const [activeLookup, setActiveLookup] = useState<LookupResponse | null>(null);
  const [lookupError, setLookupError] = useState<string | null>(null);

  const bumpLayout = useCallback(() => setLayoutTick((n) => n + 1), []);

  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') onClose();
    };
    window.addEventListener('scroll', bumpLayout, { passive: true, capture: true });
    window.addEventListener('resize', bumpLayout, { passive: true });
    window.addEventListener('keydown', onKey, true);
    const vv = window.visualViewport;
    vv?.addEventListener('resize', bumpLayout);
    vv?.addEventListener('scroll', bumpLayout);

    let ro: ResizeObserver | null = null;
    let mo: MutationObserver | null = null;
    const anchorEl = anchorEntry?.element.deref() ?? null;
    if (anchorEl) {
      if (typeof ResizeObserver !== 'undefined') {
        ro = new ResizeObserver(bumpLayout);
        ro.observe(anchorEl);
      }
      if (typeof MutationObserver !== 'undefined') {
        mo = new MutationObserver(bumpLayout);
        mo.observe(anchorEl, { attributes: true, attributeFilter: ['src', 'srcset', 'style', 'class'] });
      }
    }

    return () => {
      window.removeEventListener('scroll', bumpLayout, { capture: true });
      window.removeEventListener('resize', bumpLayout);
      window.removeEventListener('keydown', onKey, true);
      vv?.removeEventListener('resize', bumpLayout);
      vv?.removeEventListener('scroll', bumpLayout);
      ro?.disconnect();
      mo?.disconnect();
    };
  }, [anchorEntry, bumpLayout, onClose]);

  const { boxes, invalidReason } = useMemo(
    () => projectItemsToViewport(payload, anchorEntry),
    // layoutTick intentionally triggers recomputation on scroll/resize/zoom/DOM mutations
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [payload, anchorEntry, layoutTick],
  );

  const placements = useMemo(() => {
    if (invalidReason || boxes.length === 0) return [];
    const vpW = window.innerWidth;
    const vpH = window.innerHeight;
    return computeAdjacentOverlayPlacements(
      boxes.map((b) => ({
        regionId: b.regionId,
        x: b.x,
        y: b.y,
        width: b.width,
        height: b.height,
        labelWidth: 210,
        labelHeight: mode === 'bilingual' ? 92 : 68,
      })),
      { width: vpW, height: vpH, padding: 12 },
    );
  }, [boxes, invalidReason, mode]);

  const placementMap = new Map(placements.map((p) => [p.regionId, p]));
  const boxMap = new Map(boxes.map((b) => [b.regionId, b]));
  const fallbackItems = invalidReason
    ? payload.items
    : payload.items.filter((it) => placementMap.get(it.regionId)?.placement === 'panel-fallback');

  const runLookup = async (text: string) => {
    setLookupError(null);
    const res = await sendMsg<LookupResponse>({ type: 'LOOKUP_TEXT', text, limit: 6 });
    if (res.ok) setActiveLookup(res.data);
    else setLookupError(res.error);
  };

  const panelOpen = showPanel || Boolean(invalidReason) || Boolean(activeLookup) || Boolean(lookupError) || (showAll && fallbackItems.length > 0);

  return (
    <div className="yk-root" data-theme="dark" style={{ pointerEvents: 'none' }}>
      <div
        role="toolbar"
        aria-label="Điều khiển Yakou Manga Overlay"
        style={{
          position: 'fixed',
          top: 12,
          right: 12,
          zIndex: 2147483647,
          display: 'flex',
          gap: 6,
          alignItems: 'center',
          flexWrap: 'wrap',
          maxWidth: 'calc(100vw - 24px)',
          background: '#101C2B',
          color: '#F3EFE6',
          border: `1px solid ${invalidReason ? '#f59e0b' : '#E9D7AD'}`,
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
          aria-label="Chế độ overlay"
        >
          <option value="immersion">Immersion</option>
          <option value="bilingual">Bilingual</option>
          <option value="translation">Translation</option>
        </select>
        {!invalidReason ? (
          <button
            type="button"
            className="yk-btn yk-btn-sm"
            onClick={() => setShowAll((v) => !v)}
          >
            {showAll ? 'Ẩn' : 'Hiện'}
          </button>
        ) : null}
        <button
          type="button"
          className="yk-btn yk-btn-sm"
          onClick={() => setShowPanel((v) => !v)}
        >
          Bảng kết quả
        </button>
        <button type="button" className="yk-btn yk-btn-sm" onClick={onClose} aria-label="Đóng overlay">
          ×
        </button>
      </div>

      {showAll && !invalidReason
        ? payload.items.map((item, idx) => {
            const p = placementMap.get(item.regionId);
            const b = boxMap.get(item.regionId);
            if (!p || !b || p.placement === 'panel-fallback') return null;
            // Skip cards completely outside the visible viewport so they don't pile at edges
            if (b.y + b.height < -60 || b.y > window.innerHeight + 60) return null;
            const revealed = revealedIds.has(item.regionId);
            return (
              <div
                key={item.regionId}
                data-yakou-overlay-card={item.regionId}
                data-anchor-top={Math.round(b.y)}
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

      {panelOpen ? (
        <aside
          role="region"
          aria-label="Bảng kết quả OCR"
          style={{
            position: 'fixed',
            bottom: 12,
            right: 12,
            width: 'min(360px, calc(100vw - 24px))',
            maxHeight: '54vh',
            overflowY: 'auto',
            background: '#101C2B',
            color: '#F3EFE6',
            border: `1px solid ${invalidReason ? '#f59e0b' : '#E9D7AD'}`,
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
          {invalidReason ? (
            <div style={{ fontSize: 12, color: '#fcd34d', background: 'rgba(245,158,11,0.12)', borderRadius: 6, padding: '6px 8px' }}>
              <div>{invalidReason}</div>
              <button
                type="button"
                className="yk-btn yk-btn-sm"
                style={{ marginTop: 6 }}
                onClick={onClose}
              >
                Đóng &amp; chụp lại
              </button>
            </div>
          ) : null}
          {(showPanel ? payload.items : fallbackItems).map((it, idx) => (
            <div key={it.regionId} style={{ fontSize: 12, borderBottom: '1px solid #243B53', paddingBottom: 6 }}>
              <div style={{ color: '#8196AC', fontSize: 11, marginBottom: 2 }}>#{idx + 1}</div>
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
        </aside>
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

    // Double-check exact document identity & URL in the isolated world before mounting
    if (
      payload.expectedDocumentId &&
      iso.__yakouDocInstanceId !== payload.expectedDocumentId
    ) {
      return;
    }
    if (payload.expectedUrl && window.location.href !== payload.expectedUrl) {
      return;
    }

    const anchorEntry =
      payload.captureGeometry?.captureId
        ? (iso.__yakouCaptureAnchors?.get(payload.captureGeometry.captureId) ?? null)
        : null;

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
    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      window.clearInterval(urlGuardTimer);
      window.removeEventListener('pagehide', cleanup);
      window.removeEventListener('popstate', cleanup);
      window.removeEventListener('hashchange', cleanup);
      root.unmount();
      host.remove();
      delete iso.__yakouClearMangaOverlay;
    };

    // Detect SPA route changes (pushState/replaceState) that do not fire popstate/hashchange
    const urlGuardTimer = window.setInterval(() => {
      if (window.location.href !== payload.expectedUrl) {
        cleanup();
      }
    }, 400);

    iso.__yakouClearMangaOverlay = cleanup;
    window.addEventListener('pagehide', cleanup);
    window.addEventListener('popstate', cleanup);
    window.addEventListener('hashchange', cleanup);

    root.render(
      <MangaOverlayApp payload={payload} anchorEntry={anchorEntry} onClose={cleanup} />,
    );
  },
});
