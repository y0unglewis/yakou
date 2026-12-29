import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { expect, test } from '@playwright/test';

const WEB_DIST = path.resolve('apps/web/dist');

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

function makeTestEpubBuffer(): Buffer {
  const zipped = zipSync({
    mimetype: strToU8('application/epub+zip'),
    'META-INF/container.xml': strToU8(`<?xml version="1.0"?><container version="1.0"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`),
    'OEBPS/content.opf': strToU8(`<package version="3.0"><metadata><title>夜行の短い物語</title><creator>Yakou</creator></metadata><manifest><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/><item id="c2" href="c2.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/><itemref idref="c2"/></spine></package>`),
    'OEBPS/c1.xhtml': strToU8(`<html><body><h1>第一章 駅</h1><p>静かな夜に夜行列車が出発した。</p><script>window.__epubXss=1</script></body></html>`),
    'OEBPS/c2.xhtml': strToU8(`<html><body><h1>第二章 旅</h1><p>留学を諦めるつもりはない。</p></body></html>`),
  });
  return Buffer.from(zipped);
}

test('Yakou Reader (Phase 4): EPUB import, TOC, search, bookmark, resume, vertical mode, lookup, override, mining & tablet viewports', async ({
  page,
  context,
}) => {
  const server = await startStaticServer(WEB_DIST);
  try {
    await page.goto(server.url);
    await page.getByTestId('nav-reader').click();
    await expect(page.getByTestId('reader-library')).toBeVisible();

    // 1. Import generated DRM-free EPUB
    await page.getByTestId('reader-import-epub').setInputFiles({
      name: 'yakou-story.epub',
      mimeType: 'application/epub+zip',
      buffer: makeTestEpubBuffer(),
    });
    await expect(page.getByTestId('reader-stage')).toBeVisible();
    expect(await page.evaluate(() => (window as { __epubXss?: number }).__epubXss)).toBeUndefined();

    // 2. Wait for incremental tokenization, click a Japanese token, verify dictionary lookup
    const firstToken = page.getByTestId('reader-token').filter({ hasText: '出発' }).first();
    await expect(firstToken).toBeVisible();
    await firstToken.click();
    await expect(page.getByTestId('reader-inspector')).toBeVisible();

    // 3. Manual Known override updates status without crashing
    await page.getByTestId('reader-mark-known-btn').click();
    await expect(page.getByTestId('reader-token-status')).toContainText('Đã biết');

    // 4. Mine sentence & explicitly add to FSRS deck
    await page.getByTestId('reader-add-to-deck-btn').click();
    await expect(page.getByTestId('studio-notice')).toContainText('出発');

    // 5. Switch to Vertical tategaki + Sepia theme + Coverage panel
    await page.getByTestId('reader-settings-btn').click();
    await page.getByTestId('reader-writing-mode-select').selectOption('vertical');
    await page.getByTestId('reader-theme-select').selectOption('sepia');
    await expect(page.getByTestId('reader-canvas')).toHaveAttribute('data-writing-mode', 'vertical');
    await expect(page.getByTestId('reader-stage')).toHaveAttribute('data-reader-theme', 'sepia');

    await page.getByTestId('reader-coverage-btn').click();
    await expect(page.getByTestId('reader-coverage-panel')).toContainText('Bao phủ ước tính');

    // 6. Add bookmark, search across chapters, navigate to chapter 2 offline
    await page.getByTestId('reader-bookmark-btn').click();
    await page.getByTestId('reader-toc-btn').click();
    await page.getByTestId('reader-search-input').fill('諦める');
    await page.getByTestId('reader-search-btn').click();
    await expect(page.getByTestId('reader-toc-panel')).toContainText('第二章 旅');

    await context.setOffline(true);
    await page.getByTestId('reader-next-chapter-btn').click();
    await expect(page.getByTestId('reader-canvas')).toContainText('第二章 旅');
    await context.setOffline(false);

    // 7. Reload and confirm document + chapter progress persisted
    await page.reload();
    await page.getByTestId('nav-reader').click();
    await expect(page.getByTestId('reader-doc-card').first()).toContainText('夜行の短い物語');
    await page.getByTestId('reader-resume-btn').first().click();
    await expect(page.getByTestId('reader-canvas')).toContainText('第二章 旅');

    // 8. Check tablet portrait (768x1024) and landscape (1024x768) have no horizontal overflow
    for (const vp of [
      { width: 768, height: 1024 },
      { width: 1024, height: 768 },
    ]) {
      await page.setViewportSize(vp);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 2,
      );
      expect(overflow).toBe(false);
    }

    // 9. Confirm mined word appears in Lexicon
    await page.getByTestId('nav-lexicon').click();
    await expect(page.getByTestId('vocab-card').first()).toContainText('出発');
  } finally {
    await server.close();
  }
});
