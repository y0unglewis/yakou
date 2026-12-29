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
  } finally {
    await ctx.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});
