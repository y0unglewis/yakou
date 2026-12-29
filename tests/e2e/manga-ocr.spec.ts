import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { chromium, expect, test } from '@playwright/test';

const ROOT = process.cwd();
const WEB_DIST = path.join(ROOT, 'apps', 'web', 'dist');
const EXT_DIR = path.join(ROOT, 'apps', 'extension', '.output', 'chrome-mv3');
const SAMPLE_PNG = path.join(ROOT, 'tests', 'fixtures', 'ocr-benchmark', 'h-01.raw.png');

function findChromiumForTesting(): string | undefined {
  if (process.env.CHROME_PATH && fs.existsSync(process.env.CHROME_PATH)) {
    return process.env.CHROME_PATH;
  }
  const localAppData = process.env.LOCALAPPDATA;
  if (localAppData) {
    const pwDir = path.join(localAppData, 'ms-playwright');
    if (fs.existsSync(pwDir)) {
      const candidates = fs
        .readdirSync(pwDir)
        .filter((name) => name.startsWith('chromium-'))
        .sort()
        .reverse();
      for (const c of candidates) {
        const exe = path.join(pwDir, c, 'chrome-win', 'chrome.exe');
        if (fs.existsSync(exe)) return exe;
        const exe64 = path.join(pwDir, c, 'chrome-win64', 'chrome.exe');
        if (fs.existsSync(exe64)) return exe64;
      }
    }
  }
  return undefined;
}

const CHROME_PATH = findChromiumForTesting();

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gz': 'application/gzip',
  '.bin': 'application/octet-stream',
  '.webmanifest': 'application/manifest+json',
  '.wasm': 'application/wasm',
};

function startStaticServer(dir: string): Promise<{ url: string; close: () => Promise<void> }> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const urlPath = (req.url ?? '/').split('?')[0] ?? '/';
      if (urlPath === '/favicon.ico') {
        res.writeHead(204);
        res.end();
        return;
      }
      let filePath = path.join(dir, urlPath === '/' ? 'index.html' : urlPath);
      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        filePath = path.join(dir, 'index.html');
      }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME[ext] ?? 'application/octet-stream' });
      fs.createReadStream(filePath).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise<void>((r) => server.close(() => r())),
      });
    });
  });
}

test('Manga Studio runs REAL local Tesseract.js OCR, handles tablet viewports & works offline', async ({
  page,
  context,
}) => {
  test.setTimeout(90_000);
  expect(fs.existsSync(SAMPLE_PNG)).toBe(true);
  const srv = await startStaticServer(WEB_DIST);

  try {
    await page.goto(srv.url);
    await page.getByTestId('nav-manga').click();
    await expect(page.getByTestId('manga-workspace')).toBeVisible();

    // Ensure no Gemini API key input exists anywhere on the public web workspace
    await expect(page.locator('input[type="password"]')).toHaveCount(0);

    // Upload real synthetic Japanese PNG fixture
    await page.getByTestId('manga-file-input').setInputFiles(SAMPLE_PNG);
    await page.getByTestId('manga-orientation-select').selectOption('horizontal');
    await page.getByTestId('manga-run-ocr-btn').click();

    // Wait for real Tesseract.js WASM recognition output
    const out = page.getByTestId('manga-ocr-output');
    await expect(out).toHaveValue(/今日|静か|夜/, { timeout: 60_000 });

    // Verify local dictionary lookup works directly on recognized OCR text
    await page.getByTestId('manga-lookup-btn').click();
    await expect(page.locator('.yk-entry-card').first()).toBeVisible();

    // Verify tablet portrait (768x1024) and landscape (1024x768) have no horizontal page overflow
    for (const vp of [
      { width: 768, height: 1024 },
      { width: 1024, height: 768 },
    ]) {
      await page.setViewportSize(vp);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth + 2,
      );
      expect(overflow).toBe(false);
    }

    // Verify offline OCR continues to function after worker/model assets are loaded & cached by SW
    await page.waitForTimeout(800);
    await context.setOffline(true);
    await page.getByTestId('manga-run-ocr-btn').click();
    await expect(out).toHaveValue(/今日|静か|夜/, { timeout: 30_000 });
    await context.setOffline(false);
  } finally {
    await srv.close();
  }
});

test('Extension MV3 rejects untrusted screenshot OCR RPCs and ships CSP wasm-unsafe-eval', async () => {
  test.setTimeout(45_000);
  const manifestPath = path.join(EXT_DIR, 'manifest.json');
  expect(fs.existsSync(manifestPath)).toBe(true);
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

  expect(manifest.permissions).toEqual(['storage', 'activeTab', 'scripting']);
  expect(manifest.content_security_policy.extension_pages).toBe(
    "script-src 'self' 'wasm-unsafe-eval'; object-src 'self';",
  );
  // Ensure bundled local OCR assets exist in unpacked extension output
  expect(fs.existsSync(path.join(EXT_DIR, 'ocr', 'ocr-manifest.json'))).toBe(true);
  expect(fs.existsSync(path.join(EXT_DIR, 'ocr', 'worker.min.js'))).toBe(true);
  expect(fs.existsSync(path.join(EXT_DIR, 'ocr', 'lang', 'jpn.traineddata.gz'))).toBe(true);
  expect(fs.existsSync(path.join(EXT_DIR, 'ocr', 'lang', 'jpn_vert.traineddata.gz'))).toBe(true);

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yakou-ext-ocr-e2e-'));
  const ctx = await chromium.launchPersistentContext(userDataDir, {
    executablePath: CHROME_PATH,
    headless: false,
    args: [
      '--headless=new',
      `--disable-extensions-except=${EXT_DIR}`,
      `--load-extension=${EXT_DIR}`,
      '--no-sandbox',
      '--disable-gpu',
    ],
  });

  try {
    let [sw] = ctx.serviceWorkers();
    if (!sw) sw = await ctx.waitForEvent('serviceworker', { timeout: 15_000 });
    const extId = new URL(sw.url()).hostname;

    const optionsPage = await ctx.newPage();
    await optionsPage.goto(`chrome-extension://${extId}/options.html#ocr`);
    await expect(optionsPage.getByTestId('ext-ocr-panel')).toBeVisible();

    // Attack test: forged/replayed COMPLETE_SCREENSHOT_OCR without armed session token must be rejected
    const forgedComplete = await optionsPage.evaluate(async () => {
      return chrome.runtime.sendMessage({
        type: 'COMPLETE_SCREENSHOT_OCR',
        captureToken: '0'.repeat(48),
        rect: { x: 0, y: 0, width: 100, height: 100 },
        pageUrl: 'https://example.com',
      });
    });
    expect(forgedComplete.ok).toBe(false);
    expect(forgedComplete.code).toBe('FORBIDDEN');

    // Attack test: START_SCREENSHOT_OCR on restricted chrome:// URL must be rejected
    const restricted = await optionsPage.evaluate(async () => {
      const tabs = await chrome.tabs.query({});
      const chromeTab = tabs.find(
        (t) => t.url?.startsWith('chrome://') || t.url?.startsWith('chrome-extension://'),
      );
      if (!chromeTab?.id) return { ok: false, skipped: true };
      return chrome.runtime.sendMessage({
        type: 'START_SCREENSHOT_OCR',
        tabId: chromeTab.id,
      });
    });
    expect(restricted.ok).toBe(false);

    // Security test: VISION_OCR_REGIONS must be rejected in default Local mode (no consent, no upload)
    const visionBlocked = await optionsPage.evaluate(async () => {
      return chrome.runtime.sendMessage({
        type: 'VISION_OCR_REGIONS',
        operation: 'transcribe',
        sheets: [
          {
            sheetIndex: 0,
            mimeType: 'image/jpeg',
            base64: 'A'.repeat(64),
            width: 100,
            height: 100,
            regionIds: ['r1'],
          },
        ],
      });
    });
    expect(visionBlocked.ok).toBe(false);
    expect(visionBlocked.code).toBe('FORBIDDEN');

    // Real MV3 extension-context OCR test (proves CSP 'wasm-unsafe-eval' + local worker/model work!)
    await optionsPage.locator('input[type="file"]').setInputFiles(SAMPLE_PNG);
    await optionsPage.getByTestId('ext-ocr-run-btn').click();
    await expect(optionsPage.getByTestId('ext-ocr-text-output')).toHaveValue(/今日|静か|夜/, {
      timeout: 60_000,
    });

    // Security test: PUSH_MANGA_OVERLAY_TO_TAB targeting a non-matching origin must be rejected
    const overlayBlocked = await optionsPage.evaluate(async () => {
      const tabs = await chrome.tabs.query({});
      const tab = tabs.find((t) => typeof t.id === 'number');
      return chrome.runtime.sendMessage({
        type: 'PUSH_MANGA_OVERLAY_TO_TAB',
        tabId: tab?.id ?? 999999,
        expectedOrigin: 'https://mismatch.example',
        expectedUrl: 'https://mismatch.example/ch1',
        expectedDocumentId: 'doc_mismatch_1234',
        captureGeometry: {
          documentId: 'doc_mismatch_1234',
          captureId: 'cap_mismatch_1234',
          captureUrl: 'https://mismatch.example/ch1',
          scrollX: 0,
          scrollY: 0,
          viewportWidth: 1280,
          viewportHeight: 800,
          devicePixelRatio: 1,
          visualZoom: 1,
        },
        mode: 'bilingual',
        items: [
          {
            regionId: 'r1',
            x: 10,
            y: 10,
            width: 120,
            height: 80,
            japanese: '静かな夜',
            translationVi: 'Đêm yên tĩnh',
          },
        ],
      });
    });
    expect(overlayBlocked.ok).toBe(false);
  } finally {
    await ctx.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test('Extension MV3 Manga Overlay (authorized localhost test copy): exact URL binding, scroll tracking & SPA cleanup', async () => {
  test.setTimeout(60_000);
  const srv = await startStaticServer(WEB_DIST);
  const tempExtDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yakou-ext-overlay-copy-'));
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yakou-ext-overlay-e2e-'));

  fs.cpSync(EXT_DIR, tempExtDir, { recursive: true });
  const manifestPath = path.join(tempExtDir, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  manifest.host_permissions = [`${srv.url}/*`];
  fs.writeFileSync(manifestPath, JSON.stringify(manifest));

  const ctx = await chromium.launchPersistentContext(userDataDir, {
    executablePath: CHROME_PATH,
    headless: false,
    args: [
      '--headless=new',
      `--disable-extensions-except=${tempExtDir}`,
      `--load-extension=${tempExtDir}`,
      '--no-sandbox',
      '--disable-gpu',
    ],
  });

  try {
    let [sw] = ctx.serviceWorkers();
    if (!sw) sw = await ctx.waitForEvent('serviceworker', { timeout: 15_000 });
    const extId = new URL(sw.url()).hostname;

    const optionsPage = await ctx.newPage();
    await optionsPage.goto(`chrome-extension://${extId}/options.html#ocr`);

    const docUrl = `${srv.url}/ch1`;
    const mangaTab = await ctx.newPage();
    await mangaTab.setViewportSize({ width: 1200, height: 700 });
    await mangaTab.goto(docUrl);
    await mangaTab.evaluate(() => {
      document.body.style.height = '2400px';
    });

    const tabId = await optionsPage.evaluate(async (url: string) => {
      const tabs = await chrome.tabs.query({});
      return tabs.find((t) => t.url === url)?.id ?? null;
    }, docUrl);
    expect(tabId).toBeTruthy();

    // Arm document identity in extension isolated world
    const docId = 'doc_phase531_test_id';
    await sw.evaluate(
      async ({ id, dId }: { id: number; dId: string }) => {
        await chrome.scripting.executeScript({
          target: { tabId: id },
          func: (val: string) => {
            (globalThis as unknown as { __yakouDocInstanceId?: string }).__yakouDocInstanceId = val;
          },
          args: [dId],
        });
      },
      { id: tabId!, dId: docId },
    );

    // Same origin, DIFFERENT path (/ch2 vs /ch1) MUST be rejected!
    const sameOriginWrongPath = await optionsPage.evaluate(
      async ({ id, origin, url, dId }: { id: number; origin: string; url: string; dId: string }) => {
        return chrome.runtime.sendMessage({
          type: 'PUSH_MANGA_OVERLAY_TO_TAB',
          tabId: id,
          expectedOrigin: origin,
          expectedUrl: url,
          expectedDocumentId: dId,
          captureGeometry: {
            documentId: dId,
            captureId: 'cap_same_origin_1',
            captureUrl: url,
            scrollX: 0,
            scrollY: 0,
            viewportWidth: 1200,
            viewportHeight: 700,
            devicePixelRatio: 1,
            visualZoom: 1,
          },
          mode: 'bilingual',
          items: [{ regionId: 'r1', x: 100, y: 320, width: 160, height: 120, japanese: '静かな夜' }],
        });
      },
      { id: tabId!, origin: srv.url, url: `${srv.url}/ch2`, dId: docId },
    );
    expect(sameOriginWrongPath.ok).toBe(false);
    expect(sameOriginWrongPath.code).toBe('TAB_CHANGED');

    // Wrong documentId on SAME exact URL MUST be rejected (simulates reload/new document)!
    const wrongDoc = await optionsPage.evaluate(
      async ({ id, origin, url }: { id: number; origin: string; url: string }) => {
        return chrome.runtime.sendMessage({
          type: 'PUSH_MANGA_OVERLAY_TO_TAB',
          tabId: id,
          expectedOrigin: origin,
          expectedUrl: url,
          expectedDocumentId: 'doc_stale_reloaded_id',
          captureGeometry: {
            documentId: 'doc_stale_reloaded_id',
            captureId: 'cap_stale_doc_1',
            captureUrl: url,
            scrollX: 0,
            scrollY: 0,
            viewportWidth: 1200,
            viewportHeight: 700,
            devicePixelRatio: 1,
            visualZoom: 1,
          },
          mode: 'bilingual',
          items: [{ regionId: 'r1', x: 100, y: 320, width: 160, height: 120, japanese: '静かな夜' }],
        });
      },
      { id: tabId!, origin: srv.url, url: docUrl },
    );
    expect(wrongDoc.ok).toBe(false);
    expect(wrongDoc.code).toBe('DOCUMENT_CHANGED');

    // Matching exact URL + documentId MUST succeed and mount overlay
    const pushedOk = await optionsPage.evaluate(
      async ({ id, origin, url, dId }: { id: number; origin: string; url: string; dId: string }) => {
        return chrome.runtime.sendMessage({
          type: 'PUSH_MANGA_OVERLAY_TO_TAB',
          tabId: id,
          expectedOrigin: origin,
          expectedUrl: url,
          expectedDocumentId: dId,
          captureGeometry: {
            documentId: dId,
            captureId: 'cap_valid_scroll_1',
            captureUrl: url,
            scrollX: 0,
            scrollY: 0,
            viewportWidth: 1200,
            viewportHeight: 700,
            devicePixelRatio: 1,
            visualZoom: 1,
          },
          mode: 'bilingual',
          items: [
            {
              regionId: 'r1',
              x: 100,
              y: 340,
              width: 160,
              height: 120,
              japanese: '静かな夜',
              translationVi: 'Đêm yên tĩnh',
            },
          ],
        });
      },
      { id: tabId!, origin: srv.url, url: docUrl, dId: docId },
    );
    expect(pushedOk.ok).toBe(true);

    const getAnchorTop = () =>
      mangaTab.evaluate(() => {
        const host = document.getElementById('yakou-manga-overlay-host');
        const card = host?.shadowRoot?.querySelector('[data-yakou-overlay-card="r1"]');
        return card ? Number(card.getAttribute('data-anchor-top')) : null;
      });

    expect(await getAnchorTop()).toBe(340);

    // Scroll down 200px -> overlay projected anchor Y must shift by -200px!
    await mangaTab.evaluate(() => window.scrollTo(0, 200));
    await expect.poll(getAnchorTop, { timeout: 5_000 }).toBe(140);

    // SPA route change via history.pushState -> overlay must auto-cleanup!
    await mangaTab.evaluate(() => window.history.pushState({}, '', '/ch2'));
    await expect
      .poll(
        () => mangaTab.evaluate(() => Boolean(document.getElementById('yakou-manga-overlay-host'))),
        { timeout: 3_000 },
      )
      .toBe(false);
  } finally {
    await ctx.close();
    await srv.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
    fs.rmSync(tempExtDir, { recursive: true, force: true });
  }
});

test('Manga Studio Phase 5.3 auto-detects multiple bubbles, runs batch OCR & toggles overlays', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const srv = await startStaticServer(WEB_DIST);

  try {
    await page.goto(srv.url);
    await page.getByTestId('nav-manga').click();
    await expect(page.getByTestId('manga-workspace')).toBeVisible();

    // Synthesize a clean 2-bubble horizontal manga page PNG inside Chromium Canvas
    const twoBubblePng = await page.evaluate(async () => {
      const c = document.createElement('canvas');
      c.width = 760;
      c.height = 420;
      const ctx = c.getContext('2d')!;
      ctx.fillStyle = '#eceae4';
      ctx.fillRect(0, 0, c.width, c.height);

      const bubbles = [
        { x: 400, y: 40, w: 310, h: 120, text: '静かな夜' },
        { x: 50, y: 240, w: 310, h: 120, text: '図書館で本' },
      ];
      for (const b of bubbles) {
        ctx.fillStyle = '#ffffff';
        ctx.strokeStyle = '#1f2937';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.roundRect(b.x, b.y, b.w, b.h, 18);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#111111';
        ctx.font = 'bold 34px "Meiryo", "Yu Gothic", sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(b.text, b.x + b.w / 2, b.y + b.h / 2);
      }
      const dataUrl = c.toDataURL('image/png');
      return dataUrl.split(',')[1]!;
    });

    const tmpPng = path.join(os.tmpdir(), `yakou-2bubble-${Date.now()}.png`);
    fs.writeFileSync(tmpPng, Buffer.from(twoBubblePng, 'base64'));
    try {
      await page.getByTestId('manga-file-input').setInputFiles(tmpPng);
      await page.getByTestId('manga-auto-detect-btn').click();

      const boxes = page.getByTestId('manga-region-box');
      await expect.poll(async () => boxes.count(), { timeout: 15_000 }).toBeGreaterThanOrEqual(2);

      // Run multi-region local OCR
      await page.getByTestId('manga-run-all-ocr-btn').click();
      const overlayCards = page.getByTestId('manga-overlay-card');
      await expect.poll(async () => overlayCards.count(), { timeout: 60_000 }).toBeGreaterThanOrEqual(1);

      // Switch overlay modes (bilingual -> translation -> immersion)
      await page.getByTestId('manga-overlay-mode-select').selectOption('bilingual');
      await expect(overlayCards.first()).toBeVisible();
      await page.getByTestId('manga-overlay-mode-select').selectOption('translation');
      await expect(overlayCards.first()).toBeVisible();
      await page.getByTestId('manga-overlay-mode-select').selectOption('immersion');
      await expect(overlayCards.first()).toBeVisible();

      // Hide and re-show overlays
      await page.getByTestId('manga-toggle-overlays-btn').click();
      await expect(overlayCards).toHaveCount(0);
      await page.getByTestId('manga-toggle-overlays-btn').click();
      await expect.poll(async () => overlayCards.count()).toBeGreaterThanOrEqual(1);

      // Clicking Japanese text on overlay triggers dictionary lookup
      await overlayCards.first().locator('button.yk-jp-serif').click();
      await expect(page.locator('.yk-entry-card').first()).toBeVisible();

      // Rotate 90° -> renders rotated preview blob, transforms boxes, clears stale overlays, zero overflow
      await page.getByTestId('manga-rotate-select').selectOption('90');
      await expect.poll(async () => boxes.count(), { timeout: 10_000 }).toBeGreaterThanOrEqual(2);
      await expect(overlayCards).toHaveCount(0);
      for (const vp of [
        { width: 1280, height: 800 },
        { width: 768, height: 1024 },
      ]) {
        await page.setViewportSize(vp);
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth > window.innerWidth + 2,
        );
        expect(overflow).toBe(false);
      }
    } finally {
      if (fs.existsSync(tmpPng)) fs.unlinkSync(tmpPng);
    }
  } finally {
    await srv.close();
  }
});
