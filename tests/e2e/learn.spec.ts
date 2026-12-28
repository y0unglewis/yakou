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

test('Yakou Learn (Phase 3): import vocab, create deck, bulk add, study FSRS, undo, offline review & history', async ({
  page,
  context,
}) => {
  const server = await startStaticServer(WEB_DIST);
  try {
    await page.goto(server.url);

    // 1. Import extension-exported vocabulary JSON (with sentence + translations)
    await page.getByTestId('nav-transfer').click();
    const extBundle = {
      format: 'yakou-vocabulary-export',
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      sourceApp: 'yakou-extension',
      items: [
        {
          id: 'voc_learn_1',
          dedupeKey: '夜行::やこう',
          headword: '夜行',
          reading: 'やこう',
          meaningsVi: ['đi đêm'],
          viStatus: 'human-reviewed',
          meaningsEn: ['night travel'],
          sinoVi: ['夜:dạ', '行:hành'],
          pos: ['n'],
          jlptLevel: 'N3',
          sentence: '夜行列車に乗ります。',
          translationVi: 'Tôi lên chuyến tàu đêm.',
          translationEn: 'I board the night train.',
          translationProvider: 'chrome-built-in-translator',
          tags: ['N3'],
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      ],
    };
    await page.getByTestId('import-file-input').setInputFiles({
      name: 'yakou-learn-seed.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(extBundle), 'utf8'),
    });
    await expect(page.getByTestId('studio-notice')).toContainText('+1 mới');

    // 2. Bulk add vocabulary to default deck
    await page.getByTestId('nav-lexicon').click();
    await page.getByTestId('bulk-add-to-deck-btn').click();
    await expect(page.getByTestId('studio-notice')).toContainText('+1 ghi chú mới');

    // 3. Create a custom deck in Yakou Learn
    await page.getByTestId('nav-learn').click();
    await expect(page.getByTestId('learn-workspace')).toBeVisible();
    await page.getByTestId('create-deck-btn').click();
    await page.getByTestId('new-deck-name-input').fill('JLPT N3 Reading');
    await page.getByTestId('submit-create-deck-btn').click();
    await expect(page.getByTestId('learn-deck-list')).toContainText('JLPT N3 Reading');

    // 4. Go offline and complete a full study session with typing check + Undo + re-rate
    await context.setOffline(true);
    await page.getByTestId('study-deck-btn').first().click();
    await expect(page.getByTestId('study-active-card')).toBeVisible();

    // Reveal first card via typing check button
    await page.getByTestId('study-type-input').fill('test-answer');
    await page.getByTestId('study-type-check-btn').click();
    await expect(page.getByTestId('study-card-back')).toBeVisible();

    // Rate Easy (4) then Undo last review
    await page.getByTestId('rate-btn-4').click();
    await page.getByTestId('study-undo-btn').click();
    await expect(page.getByTestId('studio-notice')).toContainText('hoàn tác');

    // Complete all due cards in the queue offline using Space + 4 (Easy)
    for (let i = 0; i < 6; i++) {
      const doneVisible = await page.getByTestId('study-session-summary').isVisible().catch(() => false);
      if (doneVisible) break;
      await page.keyboard.press('Space');
      await expect(page.getByTestId('study-card-back')).toBeVisible();
      await page.keyboard.press('4');
      await expect(page.getByTestId('study-card-back')).toBeHidden();
    }

    await expect(page.getByTestId('study-session-summary')).toBeVisible();
    await page.getByTestId('learn-tab-history').click();
    await expect(page.getByTestId('learn-history-panel')).toContainText('夜行');
    await context.setOffline(false);

    // 5. Verify Anki TSV export button & APKG honest disclosure exist in Transfer tab
    await page.getByTestId('nav-transfer').click();
    await expect(page.getByTestId('export-anki-tsv-btn')).toBeVisible();
    await expect(page.getByTestId('export-learning-backup-btn')).toBeVisible();
  } finally {
    await server.close();
  }
});
