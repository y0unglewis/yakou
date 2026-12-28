import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { chromium, expect, test } from '@playwright/test';

const EXT_DIR = path.resolve('apps/extension/.output/chrome-mv3');
const WEB_DIST = path.resolve('apps/web/dist');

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
      for (const dir of candidates) {
        for (const sub of ['chrome-win64/chrome.exe', 'chrome-win/chrome.exe']) {
          const full = path.join(pwDir, dir, sub);
          if (fs.existsSync(full)) return full;
        }
      }
    }
  }
  return undefined;
}

const CHROME_PATH = findChromiumForTesting();

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.gz': 'application/octet-stream',
  '.bin': 'application/octet-stream',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
};

function startServer(rootDir?: string): Promise<{ url: string; close: () => Promise<void> }> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      if (!rootDir) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<!doctype html><html lang="ja"><body><p id="jp">留学を諦めるつもりはない。</p></body></html>');
        return;
      }
      const urlPath = (req.url || '/').split('?')[0] || '/';
      const safePath = path.normalize(urlPath).replace(/^(\.\.(\/|\\|$))+/, '');
      let filePath = path.join(rootDir, safePath === '/' ? 'index.html' : safePath);
      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        filePath = path.join(rootDir, 'index.html');
      }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream' });
      fs.createReadStream(filePath).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({ url: `http://127.0.0.1:${port}`, close: () => new Promise((done) => server.close(() => done())) });
    });
  });
}

test('Real browser Chrome Built-in Translator API capability probe & Web Studio Translate workspace', async ({
  page,
}) => {
  const server = await startServer(WEB_DIST);
  try {
    await page.goto(server.url);
    await page.getByTestId('nav-translate').click();
    await expect(page.getByTestId('studio-translate-workspace')).toBeVisible();

    // Public website MUST NOT expose Gemini API key entry
    expect(await page.getByTestId('gemini-key-input').count()).toBe(0);
    expect(await page.locator('input[type="password"]').count()).toBe(0);

    // Report exact real Translator API availability in this Chromium environment
    const probe = await page.evaluate(async () => {
      const hasApi = typeof (globalThis as { Translator?: unknown }).Translator !== 'undefined';
      if (!hasApi) return { hasApi: false, vi: 'no-api', en: 'no-api' };
      const T = (globalThis as unknown as {
        Translator: { availability(o: { sourceLanguage: string; targetLanguage: string }): Promise<string> };
      }).Translator;
      let vi = 'error';
      let en = 'error';
      try { vi = await T.availability({ sourceLanguage: 'ja', targetLanguage: 'vi' }); } catch (e) { vi = String(e); }
      try { en = await T.availability({ sourceLanguage: 'ja', targetLanguage: 'en' }); } catch (e) { en = String(e); }
      return { hasApi: true, vi, en };
    });
    console.log('REAL_BUILTIN_PROBE:', JSON.stringify(probe));

    await expect(page.getByTestId('web-builtin-status-vi')).toBeVisible();
    await expect(page.getByTestId('web-builtin-status-en')).toBeVisible();

    // Integrated local dictionary lookup works even without Built-in AI
    await page.getByTestId('studio-translate-input').fill('諦める');
    await page.getByTestId('studio-translate-lookup-btn').click();
    await expect(page.getByTestId('dict-entry-card').first()).toContainText('từ bỏ');
  } finally {
    await server.close();
  }
});

test('Production manifest audit: zero offscreen permission, minimal MV3 permissions & no remote code', async () => {
  test.skip(!fs.existsSync(EXT_DIR), 'Extension build directory not found.');
  const manifestPath = path.join(EXT_DIR, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

  expect(manifest.permissions).toEqual(['storage', 'activeTab', 'scripting']);
  expect(manifest.permissions).not.toContain('offscreen');
  expect(manifest.host_permissions ?? []).toEqual([]);
  expect(manifest.content_scripts ?? []).toEqual([]);
  expect(fs.existsSync(path.join(EXT_DIR, 'offscreen.html'))).toBe(false);
});

test('Extension Phase 2.1: Translation settings, session key isolation, content-script credential attack & Lexicon round-trip', async () => {
  test.skip(!fs.existsSync(EXT_DIR), 'Extension build directory not found.');

  const tempExtDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yakou-p2-ext-'));
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yakou-p2-profile-'));
  const server = await startServer();

  // Grant localhost permission ONLY on temp copy to verify content script rejection of credential RPCs
  fs.cpSync(EXT_DIR, tempExtDir, { recursive: true });
  const manifestPath = path.join(tempExtDir, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  manifest.host_permissions = [`${server.url}/*`];
  fs.writeFileSync(manifestPath, JSON.stringify(manifest));

  const context = await chromium.launchPersistentContext(userDataDir, {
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
    let [sw] = context.serviceWorkers();
    if (!sw) sw = await context.waitForEvent('serviceworker', { timeout: 15_000 });
    const extId = new URL(sw.url()).host;

    // 1. Extension Options Translation Settings tab
    const optPage = await context.newPage();
    await optPage.goto(`chrome-extension://${extId}/options.html#translation`);
    await expect(optPage.getByTestId('translation-settings-panel')).toBeVisible();
    await expect(optPage.getByTestId('gemini-key-status')).toContainText('Chưa cấu hình');

    // Verify geminiModel is NOT auto-populated when unconfigured
    expect(await optPage.getByTestId('gemini-model-input').inputValue()).toBe('');

    // Save a dummy session-only key (NOT a real key!) and verify input clears + key never echoed
    const dummyKey = 'test-session-only-value-0001';
    await optPage.getByTestId('gemini-key-input').fill(dummyKey);
    await optPage.getByTestId('gemini-key-save-btn').click();
    await expect(optPage.getByTestId('gemini-key-status')).toContainText('Đã lưu trong phiên');
    expect(await optPage.getByTestId('gemini-key-input').inputValue()).toBe('');
    expect(await optPage.content()).not.toContain(dummyKey);

    // 2. Real content-script credential attack test (isolated world on web page!)
    // Background MUST reject ALL credential RPCs from sender.tab / web page URLs.
    const articlePage = await context.newPage();
    await articlePage.goto(server.url);
    const attackResults = await sw.evaluate(async (url: string) => {
      const tabs = await chrome.tabs.query({});
      const tab = tabs.find((t) => t.url?.startsWith(url));
      if (!tab?.id) throw new Error('Tab missing');
      const [execRes] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        world: 'ISOLATED',
        func: async () => {
          const attacks = [
            { type: 'GET_GEMINI_KEY_STATUS' },
            { type: 'SET_GEMINI_KEY', apiKey: 'attacker-injected-key-9999' },
            { type: 'CLEAR_GEMINI_KEY' },
            { type: 'TEST_GEMINI_CONNECTION', model: 'gemini-2.5-flash-lite' },
            { type: 'LIST_GEMINI_MODELS' },
            { type: 'STORE_CACHED_TRANSLATION', text: '猫', targets: ['vi'], elapsedMs: 1, apiKey: 'extra' },
          ];
          const out: Array<{ type: string; ok: boolean; code?: string }> = [];
          for (const msg of attacks) {
            const res = await chrome.runtime.sendMessage(msg);
            out.push({ type: msg.type, ok: Boolean(res?.ok), code: res?.code });
          }
          return out;
        },
      });
      return execRes?.result as Array<{ type: string; ok: boolean; code?: string }>;
    }, server.url);

    for (const r of attackResults) {
      expect(r.ok).toBe(false);
      if (r.type !== 'STORE_CACHED_TRANSLATION') {
        expect(r.code).toBe('FORBIDDEN');
      }
    }

    // Confirm session key was NOT cleared or overwritten by the content-script attack!
    await optPage.reload();
    await optPage.getByTestId('options-tab-translation').click();
    await expect(optPage.getByTestId('gemini-key-status')).toContainText('Đã lưu trong phiên');

    // Clear key legitimately from trusted Options page
    await optPage.getByTestId('gemini-key-clear-btn').click();
    await expect(optPage.getByTestId('gemini-key-status')).toContainText('Chưa cấu hình');

    // Switch mode to Gemini and keep consent OFF -> verify overlay rejects external transfer cleanly
    await optPage.getByTestId('translation-mode-select').selectOption('gemini');

    await sw.evaluate(async (url: string) => {
      const tabs = await chrome.tabs.query({});
      const tab = tabs.find((t) => t.url?.startsWith(url));
      if (!tab?.id) throw new Error('Tab missing');
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: ['content-scripts/yakou-overlay.js'],
      });
    }, server.url);

    // Select 諦める -> popover renders explicit Translate/Explain buttons WITHOUT auto-translating
    await articlePage.evaluate(() => {
      const p = document.getElementById('jp')!;
      const range = document.createRange();
      range.setStart(p.firstChild!, 3);
      range.setEnd(p.firstChild!, 6);
      const sel = window.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(range);
      document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    });
    const popover = articlePage.locator('[data-testid="yakou-overlay-popover"]');
    await expect(popover).toBeVisible();
    await expect(popover.locator('[data-testid="overlay-translation-result"]')).toHaveCount(0);

    // Clicking Translate with consent OFF shows explicit consent error instead of sending data
    await popover.locator('[data-testid="overlay-translate-btn"]').click();
    await expect(popover.locator('[data-testid="overlay-translation-error"]')).toContainText('đồng ý');

    // 3. Full Lexicon UX round-trip: save sentence with AI translation + XSS probe and reopen in Lexicon
    const xssRes = await optPage.evaluate(async () => {
      return chrome.runtime.sendMessage({
        type: 'SAVE_VOCAB',
        item: {
          headword: '留学',
          reading: 'りゅうがく',
          meaningsVi: ['du học'],
          viStatus: 'human-reviewed',
          meaningsEn: ['study abroad'],
          sinoVi: ['留:lưu', '学:học'],
          pos: ['n'],
          sentence: '留学を諦めるつもりはない。',
          translationVi: 'Tôi không định từ bỏ việc du học. <img src=x onerror=window.__yakouXss=1>',
          translationEn: 'I have no intention of giving up studying abroad.',
          translationProvider: 'chrome-built-in-translator',
          grammarNotes: 'つもりはない: không có ý định',
          tags: ['translation'],
        },
      });
    });
    expect(xssRes.ok).toBe(true);

    await optPage.getByTestId('options-tab-lexicon').click();
    await expect(optPage.getByTestId('vocab-saved-translation').first()).toContainText('Tôi không định từ bỏ việc du học.');
    await expect(optPage.getByTestId('vocab-saved-translation').first()).toContainText('AI tạo');
    await expect(optPage.getByTestId('vocab-grammar-notes').first()).toContainText('つもりはない');
    expect(await optPage.evaluate(() => (window as { __yakouXss?: number }).__yakouXss)).toBeUndefined();

    // Verify Lexicon search matches saved translation text
    await optPage.getByTestId('vocab-search-input').fill('intention of giving up');
    await expect(optPage.getByTestId('vocab-card')).toHaveCount(1);
  } finally {
    await context.close();
    await server.close();
    fs.rmSync(tempExtDir, { recursive: true, force: true });
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});
