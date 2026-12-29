const CROPPER_HOST_ID = 'yakou-cropper-host';
const OVERLAY_HOST_ID = 'yakou-overlay-host';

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

interface YakouIsolatedGlobal {
  __yakouOcrCaptureToken?: string;
  __yakouDocInstanceId?: string;
  __yakouCaptureAnchors?: Map<string, YakouCaptureAnchorEntry>;
}

const MAX_CAPTURE_ANCHORS = 8;

function ensureDocInstanceId(iso: YakouIsolatedGlobal): string {
  if (!iso.__yakouDocInstanceId) {
    iso.__yakouDocInstanceId =
      typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `doc_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
  }
  return iso.__yakouDocInstanceId;
}

function findBestAnchorElement(
  cropRect: { x: number; y: number; width: number; height: number },
): {
  element: Element;
  src: string;
  naturalWidth: number;
  naturalHeight: number;
  rectDocX: number;
  rectDocY: number;
  rectWidth: number;
  rectHeight: number;
} | null {
  const cropArea = Math.max(1, cropRect.width * cropRect.height);
  const candidates = document.querySelectorAll('img, canvas');
  let best: { el: Element; rect: DOMRect; ratio: number } | null = null;

  for (const el of candidates) {
    if (el.id === CROPPER_HOST_ID || el.id === OVERLAY_HOST_ID) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 24 || r.height < 24) continue;
    const ix1 = Math.max(cropRect.x, r.left);
    const iy1 = Math.max(cropRect.y, r.top);
    const ix2 = Math.min(cropRect.x + cropRect.width, r.right);
    const iy2 = Math.min(cropRect.y + cropRect.height, r.bottom);
    if (ix2 <= ix1 || iy2 <= iy1) continue;
    const ratio = ((ix2 - ix1) * (iy2 - iy1)) / cropArea;
    if (ratio >= 0.3 && (!best || ratio > best.ratio)) {
      best = { el, rect: r, ratio };
    }
  }

  if (!best) return null;
  const img = best.el instanceof HTMLImageElement ? best.el : null;
  const cvs = best.el instanceof HTMLCanvasElement ? best.el : null;
  return {
    element: best.el,
    src: img ? (img.currentSrc || img.getAttribute('src') || '').slice(0, 2048) : '',
    naturalWidth: img ? img.naturalWidth : cvs ? cvs.width : 0,
    naturalHeight: img ? img.naturalHeight : cvs ? cvs.height : 0,
    rectDocX: best.rect.left + window.scrollX,
    rectDocY: best.rect.top + window.scrollY,
    rectWidth: Math.max(1, best.rect.width),
    rectHeight: Math.max(1, best.rect.height),
  };
}

function storeAnchor(
  iso: YakouIsolatedGlobal,
  captureId: string,
  anchor: NonNullable<ReturnType<typeof findBestAnchorElement>>,
): void {
  if (!iso.__yakouCaptureAnchors) {
    iso.__yakouCaptureAnchors = new Map();
  }
  const map = iso.__yakouCaptureAnchors;
  // Prune dead WeakRefs
  for (const [k, v] of map.entries()) {
    if (!v.element.deref()) map.delete(k);
  }
  while (map.size >= MAX_CAPTURE_ANCHORS) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
    else break;
  }
  map.set(captureId, {
    element: new WeakRef(anchor.element),
    initialSrc: anchor.src,
    naturalWidth: anchor.naturalWidth,
    naturalHeight: anchor.naturalHeight,
    rectDocX: anchor.rectDocX,
    rectDocY: anchor.rectDocY,
    rectWidth: anchor.rectWidth,
    rectHeight: anchor.rectHeight,
  });
}

function removeExistingCropper(): void {
  document.getElementById(CROPPER_HOST_ID)?.remove();
}

export default defineContentScript({
  matches: [],
  registration: 'runtime',
  main() {
    removeExistingCropper();

    const iso = globalThis as unknown as YakouIsolatedGlobal;
    const captureToken = typeof iso.__yakouOcrCaptureToken === 'string' ? iso.__yakouOcrCaptureToken : '';
    delete iso.__yakouOcrCaptureToken;

    if (!captureToken || captureToken.length < 16) {
      return;
    }

    const host = document.createElement('div');
    host.id = CROPPER_HOST_ID;
    host.style.position = 'fixed';
    host.style.inset = '0';
    host.style.zIndex = '2147483647';
    host.style.cursor = 'crosshair';
    host.style.userSelect = 'none';
    host.style.touchAction = 'none';

    const shadow = host.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = `
      .yk-crop-backdrop {
        position: fixed;
        inset: 0;
        background: rgba(16, 28, 43, 0.36);
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      }
      .yk-crop-hint {
        position: fixed;
        top: 16px;
        left: 50%;
        transform: translateX(-50%);
        background: #101C2B;
        color: #F3EFE6;
        border: 1px solid #E9D7AD;
        border-radius: 8px;
        padding: 8px 14px;
        font-size: 13px;
        box-shadow: 0 8px 24px rgba(0,0,0,0.4);
        pointer-events: none;
        white-space: nowrap;
      }
      .yk-crop-box {
        position: fixed;
        border: 2px solid #E9D7AD;
        background: rgba(233, 215, 173, 0.14);
        box-shadow: 0 0 0 9999px rgba(16, 28, 43, 0.42);
        pointer-events: none;
        display: none;
      }
    `;

    const backdrop = document.createElement('div');
    backdrop.className = 'yk-crop-backdrop';

    const hint = document.createElement('div');
    hint.className = 'yk-crop-hint';
    hint.textContent = 'Kéo chuột để chọn vùng tiếng Nhật cần OCR · Nhấn Esc để hủy';

    const box = document.createElement('div');
    box.className = 'yk-crop-box';

    shadow.append(style, backdrop, hint, box);
    document.documentElement.appendChild(host);

    let startX = 0;
    let startY = 0;
    let dragging = false;
    let finished = false;

    const cleanup = () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('pagehide', onCancelEvent);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      host.remove();
    };

    const cancel = () => {
      if (finished) return;
      finished = true;
      cleanup();
      void chrome.runtime.sendMessage({
        type: 'CANCEL_SCREENSHOT_OCR',
        captureToken,
      });
    };

    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        cancel();
      }
    };

    const onCancelEvent = () => cancel();
    const onVisibilityChange = () => {
      if (document.visibilityState !== 'visible') cancel();
    };

    const updateBox = (curX: number, curY: number) => {
      const left = Math.min(startX, curX);
      const top = Math.min(startY, curY);
      const width = Math.abs(curX - startX);
      const height = Math.abs(curY - startY);
      box.style.display = 'block';
      box.style.left = `${left}px`;
      box.style.top = `${top}px`;
      box.style.width = `${width}px`;
      box.style.height = `${height}px`;
    };

    const onPointerDown = (ev: PointerEvent) => {
      if (finished || ev.button !== 0) return;
      ev.preventDefault();
      ev.stopPropagation();
      dragging = true;
      startX = ev.clientX;
      startY = ev.clientY;
      backdrop.setPointerCapture(ev.pointerId);
      updateBox(startX, startY);
    };

    const onPointerMove = (ev: PointerEvent) => {
      if (!dragging || finished) return;
      updateBox(ev.clientX, ev.clientY);
    };

    const onPointerUp = (ev: PointerEvent) => {
      if (!dragging || finished) return;
      dragging = false;
      const x = Math.min(startX, ev.clientX);
      const y = Math.min(startY, ev.clientY);
      const width = Math.abs(ev.clientX - startX);
      const height = Math.abs(ev.clientY - startY);

      if (width < 12 || height < 12) {
        cancel();
        return;
      }

      finished = true;
      const overlayHost = document.getElementById(OVERLAY_HOST_ID);
      const prevOverlayVis = overlayHost?.style.visibility ?? '';
      const cropRect = {
        x: Math.max(0, x),
        y: Math.max(0, y),
        width,
        height,
        viewportWidth: Math.max(1, window.innerWidth),
        viewportHeight: Math.max(1, window.innerHeight),
        devicePixelRatio: Math.max(0.25, Math.min(10, window.devicePixelRatio || 1)),
      };
      const documentId = ensureDocInstanceId(iso);
      const captureId =
        typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `cap_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
      const bestAnchor = findBestAnchorElement(cropRect);
      if (bestAnchor) {
        storeAnchor(iso, captureId, bestAnchor);
      }
      const captureGeometry = {
        documentId,
        captureId,
        captureUrl: window.location.href,
        scrollX: window.scrollX,
        scrollY: window.scrollY,
        viewportWidth: Math.max(1, window.innerWidth),
        viewportHeight: Math.max(1, window.innerHeight),
        devicePixelRatio: Math.max(0.25, Math.min(10, window.devicePixelRatio || 1)),
        visualZoom: Math.max(0.1, Math.min(10, window.visualViewport?.scale ?? 1)),
        ...(bestAnchor
          ? {
              anchorImage: {
                src: bestAnchor.src,
                naturalWidth: bestAnchor.naturalWidth,
                naturalHeight: bestAnchor.naturalHeight,
                rectDocX: bestAnchor.rectDocX,
                rectDocY: bestAnchor.rectDocY,
                rectWidth: bestAnchor.rectWidth,
                rectHeight: bestAnchor.rectHeight,
              },
            }
          : {}),
      };

      // Hide both cropper and Yakou dictionary overlay before screenshot capture
      host.style.visibility = 'hidden';
      if (overlayHost) overlayHost.style.visibility = 'hidden';

      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          void chrome.runtime
            .sendMessage({
              type: 'COMPLETE_SCREENSHOT_OCR',
              captureToken,
              rect: cropRect,
              pageUrl: window.location.href,
              pageTitle: document.title.slice(0, 300),
              captureGeometry,
            })
            .finally(() => {
              if (overlayHost) overlayHost.style.visibility = prevOverlayVis;
              cleanup();
            });
        });
      });
    };

    backdrop.addEventListener('pointerdown', onPointerDown);
    backdrop.addEventListener('pointermove', onPointerMove);
    backdrop.addEventListener('pointerup', onPointerUp);
    backdrop.addEventListener('pointercancel', onCancelEvent);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('pagehide', onCancelEvent);
    document.addEventListener('visibilitychange', onVisibilityChange);
  },
});
