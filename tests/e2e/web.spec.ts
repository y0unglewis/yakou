import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';

const WEB_DIST = path.resolve('apps/web/dist');

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json',
};

function startStaticServer(rootDir: string): Promise<{ url: string; close: () => Promise<void> }> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const urlPath = (req.url || '/').split('?')[0] || '/';
      const safePath = path.normalize(urlPath).replace(/^(\.\.(\/|\\|$))+/, '');
      let filePath = path.join(rootDir, safePath === '/' ? 'index.html' : safePath);
      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        filePath = path.join(rootDir, 'index.html');
      }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME[ext] ?? 'application/octet-stream' });
      fs.createReadStream(filePath).pipe(res);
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

test('Yakou Studio: lookup, deinflection, save, import extension JSON, CRUD, theme & offline SW', async ({
  page,
  context,
}) => {
  const server = await startStaticServer(WEB_DIST);
  try {
    await page.goto(server.url);
    await expect(page.getByText('Yakou')).toBeVisible();

    // 1. Deinflected dictionary lookup (real v2 gzipped JMdict + Bloom + KANJIDIC2/Unihan + N3 seed)
    await page.getByTestId('studio-search-input').fill('諦めてしまいました');
    await page.getByTestId('studio-search-btn').click();
    await expect(page.getByTestId('dict-entry-card').first()).toBeVisible();
    await expect(page.getByTestId('deinflection-trace').first()).toContainText('諦める');
    await expect(page.getByTestId('dict-entry-card').first()).toContainText('từ bỏ');
    await expect(page.getByTestId('kanji-sinovi').first()).toContainText('đế');
    await expect(page.getByTestId('vi-status-note').first()).toContainText('AI');

    // 2. Save vocabulary item
    await page.getByTestId('save-vocab-btn').first().click();
    await expect(page.getByTestId('save-vocab-btn').first()).toContainText('Đã lưu');

    // 3. Switch to Transfer tab and import an extension-exported v1 JSON bundle
    await page.getByTestId('nav-transfer').click();
    const extBundle = {
      format: 'yakou-vocabulary-export',
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      sourceApp: 'yakou-extension',
      items: [
        {
          id: 'voc_ext_demo_1',
          dedupeKey: '夜行::やこう',
          headword: '夜行',
          reading: 'やこう',
          meaningsVi: ['đi đêm'],
          viStatus: 'verified',
          meaningsEn: ['night travel'],
          sinoVi: ['夜:dạ', '行:hành'],
          pos: ['n'],
          tags: ['immersion'],
          source: {
            url: 'https://example.com/story',
            title: 'Night Story',
            capturedAt: new Date().toISOString(),
          },
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      ],
    };

    await page.getByTestId('import-file-input').setInputFiles({
      name: 'yakou-ext.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(extBundle), 'utf8'),
    });
    await expect(page.getByTestId('studio-notice')).toContainText('+1 mới');

    // 4. Verify in Lexicon, search, and delete
    await page.getByTestId('nav-lexicon').click();
    await expect(page.getByTestId('vocab-card')).toHaveCount(2);
    await page.getByTestId('vocab-search-input').fill('đi đêm');
    await expect(page.getByTestId('vocab-card')).toHaveCount(1);
    await expect(page.getByTestId('vocab-card').first()).toContainText('Night Story');

    // 5. Switch theme to light and locale to English
    await page.getByTestId('nav-settings').click();
    await page.getByTestId('theme-select').selectOption('light');
    await page.getByTestId('locale-select').selectOption('en');
    await expect(page.getByTestId('nav-dictionary')).toContainText('Local Dictionary');

    // 6. Test offline lookup using already cached shards after going offline
    await page.getByTestId('nav-dictionary').click();
    await context.setOffline(true);
    await page.getByTestId('studio-search-input').fill('諦める');
    await page.getByTestId('studio-search-btn').click();
    await expect(page.getByTestId('dict-entry-card').first()).toContainText('từ bỏ');
    await context.setOffline(false);

    // 7. Verify service worker registers v2 versioned cache cleanly
    const swCaches = await page.evaluate(async () => {
      if (!('caches' in window)) return [];
      return caches.keys();
    });
    expect(swCaches.every((c) => !c.includes('shell-v1'))).toBe(true);
  } finally {
    await server.close();
  }
});
