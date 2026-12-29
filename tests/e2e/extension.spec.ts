import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { chromium, expect, test } from '@playwright/test';

const EXT_DIR = path.resolve('apps/extension/.output/chrome-mv3');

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

function startFixtureServer(): Promise<{ url: string; close: () => Promise<void> }> {
  return new Promise((resolve) => {
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html>
<html lang="ja">
<head><meta charset="utf-8"><title>Yakou Test Article</title></head>
<body style="font-family: sans-serif; padding: 40px;">
  <p id="jp-para">留学を諦めるつもりはない。今日は食べませんでした。</p>
  <label>Password: <input id="pw" type="password" value="秘密パスワード" /></label>
</body>
</html>`);
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({
        url: `http://127.0.0.1:${port}`,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

test('Yakou MV3 Extension (production manifest): minimal permissions, popup lookup, options CRUD & message validation', async () => {
  test.skip(!fs.existsSync(EXT_DIR), 'Extension build directory not found.');

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yakou-ext-prod-e2e-'));
  const server = await startFixtureServer();

  const context = await chromium.launchPersistentContext(userDataDir, {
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
    let [serviceWorker] = context.serviceWorkers();
    if (!serviceWorker) {
      serviceWorker = await context.waitForEvent('serviceworker', { timeout: 15_000 });
    }
    const extId = new URL(serviceWorker.url()).host;

    // 1. Open popup and verify live local dictionary lookup + save
    const popupPage = await context.newPage();
    await popupPage.goto(`chrome-extension://${extId}/popup.html`);
    await expect(popupPage.getByText('Yakou', { exact: true })).toBeVisible();
    await popupPage.getByTestId('popup-search-input').fill('食べませんでした');
    await popupPage.getByTestId('popup-search-input').press('Enter');
    await expect(popupPage.getByTestId('dict-entry-card').first()).toBeVisible();
    await expect(popupPage.getByTestId('dict-entry-card').first()).toContainText('食べる');
    await popupPage.getByTestId('save-vocab-btn').first().click();
    await expect(popupPage.getByTestId('save-vocab-btn').first()).toContainText('Đã lưu');

    // 2. Reject invalid runtime message payloads strictly in background worker
    const badMsgResult = await popupPage.evaluate(() =>
      chrome.runtime.sendMessage({ type: 'FETCH_ARBITRARY_URL', url: 'https://evil.example' }),
    );
    expect(badMsgResult.ok).toBe(false);

    // 3. Open options page and confirm saved entry persisted in extension IndexedDB
    const optionsPage = await context.newPage();
    await optionsPage.goto(`chrome-extension://${extId}/options.html`);
    await expect(optionsPage.getByTestId('vocab-card').first()).toContainText('食べる');

    // 4. Verify production manifest blocks unconsented injection into web pages
    const articlePage = await context.newPage();
    await articlePage.goto(server.url);
    const blockedResult = await serviceWorker.evaluate(async () => {
      const tabs = await chrome.tabs.query({});
      const tab = tabs[tabs.length - 1];
      if (!tab?.id) return { blocked: false, reason: 'no tab' };
      try {
        await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          files: ['content-scripts/yakou-overlay.js'],
        });
        return { blocked: false, reason: 'unexpectedly allowed' };
      } catch (err) {
        return { blocked: true, reason: err instanceof Error ? err.message : String(err) };
      }
    });
    expect(blockedResult.blocked).toBe(true);
    expect(blockedResult.reason).toContain('Cannot access contents');
  } finally {
    await context.close();
    await server.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

test('Yakou MV3 Overlay (authorized localhost test copy): Shadow DOM lookup, Sino-Vi, save & password field guard', async () => {
  test.skip(!fs.existsSync(EXT_DIR), 'Extension build directory not found.');

  // Copy built extension into a temp dir and grant localhost permission ONLY on the test copy
  // to simulate a user clicking Allow on optional_host_permissions.
  const tempExtDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yakou-ext-auth-copy-'));
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yakou-ext-auth-e2e-'));
  const server = await startFixtureServer();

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
    let [serviceWorker] = context.serviceWorkers();
    if (!serviceWorker) {
      serviceWorker = await context.waitForEvent('serviceworker', { timeout: 15_000 });
    }
    const extId = new URL(serviceWorker.url()).host;

    const articlePage = await context.newPage();
    await articlePage.goto(server.url);
    await articlePage.bringToFront();

    const injected = await serviceWorker.evaluate(async (targetUrl: string) => {
      const tabs = await chrome.tabs.query({});
      const tab = tabs.find((t) => t.url?.startsWith(targetUrl));
      if (!tab?.id) return { ok: false, reason: 'authorized tab not found' };
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: ['content-scripts/yakou-overlay.js'],
      });
      return { ok: true, tabId: tab.id };
    }, server.url);
    expect(injected.ok).toBe(true);

    // 1. Select text inside password input -> overlay MUST NOT appear
    await articlePage.evaluate(() => {
      const pw = document.getElementById('pw') as HTMLInputElement;
      pw.focus();
      pw.setSelectionRange(0, pw.value.length);
      document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    });
    await articlePage.waitForTimeout(250);
    expect(await articlePage.locator('#yakou-overlay-host').count()).toBe(0);

    // 2. Select 諦める in article paragraph -> Shadow DOM overlay MUST appear with VI & Sino-Vi
    await articlePage.evaluate(() => {
      const p = document.getElementById('jp-para')!;
      const textNode = p.firstChild!;
      const range = document.createRange();
      const text = textNode.textContent || '';
      const start = text.indexOf('諦める');
      range.setStart(textNode, start);
      range.setEnd(textNode, start + 3);
      const sel = window.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(range);
      document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    });

    const overlayPopover = articlePage.locator('[data-testid="yakou-overlay-popover"]');
    await expect(overlayPopover).toBeVisible();
    await expect(overlayPopover).toContainText('諦める');
    await expect(overlayPopover).toContainText('từ bỏ');
    await expect(overlayPopover).toContainText('đế');
    await overlayPopover.locator('[data-testid="toggle-kanji-details-btn"]').first().click();
    await expect(overlayPopover).toContainText('ON: テイ, タイ');

    // 3. Save 諦める from overlay and verify persistence in options page
    await overlayPopover.locator('[data-testid="save-vocab-btn"]').first().click();
    await expect(overlayPopover.locator('[data-testid="save-vocab-btn"]').first()).toContainText(
      'Đã lưu',
    );

    // 4. Select 留学 in the same paragraph -> verify real Sino-Vietnamese reading (留 -> lưu, 学 -> học)
    await articlePage.evaluate(() => {
      const p = document.getElementById('jp-para')!;
      const textNode = p.firstChild!;
      const range = document.createRange();
      const text = textNode.textContent || '';
      const start = text.indexOf('留学');
      range.setStart(textNode, start);
      range.setEnd(textNode, start + 2);
      const sel = window.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(range);
      document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    });
    await expect(overlayPopover).toContainText('留学');
    await expect(overlayPopover).toContainText('lưu');
    await expect(overlayPopover).toContainText('học');

    const optionsPage = await context.newPage();
    await optionsPage.goto(`chrome-extension://${extId}/options.html`);
    await expect(optionsPage.getByTestId('vocab-card').first()).toContainText('諦める');
  } finally {
    await context.close();
    await server.close();
    fs.rmSync(tempExtDir, { recursive: true, force: true });
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});
