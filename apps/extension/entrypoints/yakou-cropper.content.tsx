const CROPPER_HOST_ID = 'yakou-cropper-host';
const OVERLAY_HOST_ID = 'yakou-overlay-host';

interface YakouIsolatedGlobal {
  __yakouOcrCaptureToken?: string;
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

      // Hide both cropper and Yakou dictionary overlay before screenshot capture
      host.style.visibility = 'hidden';
      if (overlayHost) overlayHost.style.visibility = 'hidden';

      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          void chrome.runtime
            .sendMessage({
              type: 'COMPLETE_SCREENSHOT_OCR',
              captureToken,
              rect: {
                x: Math.max(0, x),
                y: Math.max(0, y),
                width,
                height,
                viewportWidth: Math.max(1, window.innerWidth),
                viewportHeight: Math.max(1, window.innerHeight),
                devicePixelRatio: Math.max(0.25, Math.min(10, window.devicePixelRatio || 1)),
              },
              pageUrl: window.location.href,
              pageTitle: document.title.slice(0, 300),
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
