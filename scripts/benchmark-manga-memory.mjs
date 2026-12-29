/**
 * Phase 5.3.1 Sequential 20-Page Browser Memory Benchmark.
 *
 * Drives the built Yakou Manga Studio (`apps/web/dist`) through 20 sequential
 * synthetic manga pages (vertical, horizontal, mixed, and dark speech bubbles)
 * across desktop (1280x800) and tablet (768x1024) viewports.
 *
 * Measures REAL Chromium metrics via CDP (`HeapProfiler.collectGarbage`,
 * `Performance.getMetrics`):
 * - Cold (page 1) vs warm (pages 2-20 mean) detection + OCR latency
 * - Peak JSHeapUsedSize
 * - Retained JSHeapUsedSize after GC (page 1, page 10, page 20, delta)
 * - Live DOM node & <canvas> element counts
 * - Viewport horizontal overflow check
 */

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { chromium } from '@playwright/test';

const ROOT = process.cwd();
const WEB_DIST = path.join(ROOT, 'apps', 'web', 'dist');
const OUT_JSON = path.join(ROOT, 'tests', 'fixtures', 'ocr-benchmark', 'memory-20page-benchmark.json');

const MIME = {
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

function findChromium() {
  if (process.env.CHROME_PATH && fs.existsSync(process.env.CHROME_PATH)) return process.env.CHROME_PATH;
  const localAppData = process.env.LOCALAPPDATA;
  if (localAppData) {
    const pwDir = path.join(localAppData, 'ms-playwright');
    if (fs.existsSync(pwDir)) {
      const dirs = fs.readdirSync(pwDir).filter((n) => n.startsWith('chromium-')).sort().reverse();
      for (const d of dirs) {
        const e1 = path.join(pwDir, d, 'chrome-win', 'chrome.exe');
        if (fs.existsSync(e1)) return e1;
        const e2 = path.join(pwDir, d, 'chrome-win64', 'chrome.exe');
        if (fs.existsSync(e2)) return e2;
      }
    }
  }
  return undefined;
}

function startStaticServer(dir) {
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
      const addr = server.address();
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

const SAMPLE_LINES = [
  ['今夜の月', '静かな夜'],
  ['図書館へ', '本を読む'],
  ['急いで行', '間に合う'],
  ['駅前の時', '十一時だ'],
  ['おはよう', '元気です'],
  ['また明日', '話そうね'],
  ['暗い夜道', '月が出る'],
  ['大丈夫だ', '心配ない'],
  ['日本語を', '勉強する'],
  ['電車が来', '乗ろうよ'],
];

async function generatePagePng(page, pageIdx, tmpDir) {
  const pair = SAMPLE_LINES[pageIdx % SAMPLE_LINES.length];
  const isDark = pageIdx % 4 === 3;
  const isVertical = pageIdx % 2 === 0;
  const b64 = await page.evaluate(
    ({ lines, dark, vertical, idx }) => {
      const c = document.createElement('canvas');
      c.width = 900;
      c.height = 640;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#eeece7';
      ctx.fillRect(0, 0, c.width, c.height);

      const bubbles = [
        { x: 520, y: 60, w: vertical ? 210 : 320, h: vertical ? 310 : 120, text: lines[0] },
        { x: 90, y: vertical ? 220 : 340, w: vertical ? 210 : 320, h: vertical ? 310 : 120, text: lines[1] },
      ];
      for (const b of bubbles) {
        ctx.fillStyle = dark ? '#111827' : '#ffffff';
        ctx.strokeStyle = dark ? '#374151' : '#1f2937';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.roundRect(b.x, b.y, b.w, b.h, 18);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = dark ? '#f9fafb' : '#111111';
        ctx.font = 'bold 28px "Meiryo", "Yu Mincho", sans-serif';
        ctx.textAlign = 'center';
        if (vertical) {
          ctx.textBaseline = 'top';
          const chars = Array.from(b.text);
          const chH = 34;
          const sy = b.y + Math.max(24, (b.h - chars.length * chH) / 2);
          chars.forEach((ch, ci) => ctx.fillText(ch, b.x + b.w / 2, sy + ci * chH));
        } else {
          ctx.textBaseline = 'middle';
          ctx.fillText(b.text, b.x + b.w / 2, b.y + b.h / 2);
        }
      }
      // Subtle marker so every page is distinct
      ctx.fillStyle = '#9ca3af';
      ctx.font = '14px monospace';
      ctx.fillText(`p${idx + 1}`, 24, 616);
      return c.toDataURL('image/png').split(',')[1];
    },
    { lines: pair, dark: isDark, vertical: isVertical, idx: pageIdx },
  );
  const filePath = path.join(tmpDir, `yakou-mem-p${String(pageIdx + 1).padStart(2, '0')}.png`);
  fs.writeFileSync(filePath, Buffer.from(b64, 'base64'));
  return filePath;
}

async function readMetrics(cdp, page) {
  await cdp.send('HeapProfiler.collectGarbage');
  const { metrics } = await cdp.send('Performance.getMetrics');
  const map = Object.fromEntries(metrics.map((m) => [m.name, m.value]));
  const dom = await page.evaluate(() => ({
    canvasCount: document.querySelectorAll('canvas').length,
    overflow: document.documentElement.scrollWidth > window.innerWidth + 2,
  }));
  return {
    jsHeapUsedMB: Number(((map.JSHeapUsedSize ?? 0) / (1024 * 1024)).toFixed(2)),
    jsHeapTotalMB: Number(((map.JSHeapTotalSize ?? 0) / (1024 * 1024)).toFixed(2)),
    nodes: map.Nodes ?? 0,
    documents: map.Documents ?? 0,
    canvasCount: dom.canvasCount,
    overflow: dom.overflow,
  };
}

async function runViewport(browser, srvUrl, viewport, pageCount, tmpDir) {
  const ctx = await browser.newContext({ viewport });
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Performance.enable');

  await page.goto(srvUrl);
  await page.getByTestId('nav-manga').click();
  await page.getByTestId('manga-workspace').waitFor({ state: 'visible' });

  const pngFiles = [];
  for (let i = 0; i < pageCount; i += 1) {
    pngFiles.push(await generatePagePng(page, i, tmpDir));
  }

  const samples = [];
  let peakHeapMB = 0;
  let overflowCount = 0;

  for (let i = 0; i < pageCount; i += 1) {
    await page.getByTestId('manga-file-input').setInputFiles(pngFiles[i]);
    const t0 = performance.now();
    await page.getByTestId('manga-auto-detect-btn').click();
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="manga-region-box"]').length >= 1,
      { timeout: 15_000 },
    );
    const detectMs = performance.now() - t0;

    const hasAllBtn = (await page.getByTestId('manga-run-all-ocr-btn').count()) > 0;
    const t1 = performance.now();
    if (hasAllBtn) {
      await page.getByTestId('manga-run-all-ocr-btn').click();
    } else {
      await page.getByTestId('manga-run-ocr-btn').click();
    }
    await page.waitForFunction(
      () => document.querySelectorAll('[data-testid="manga-overlay-card"]').length >= 1,
      { timeout: 60_000 },
    );
    const ocrMs = performance.now() - t1;

    const m = await readMetrics(cdp, page);
    if (m.jsHeapUsedMB > peakHeapMB) peakHeapMB = m.jsHeapUsedMB;
    if (m.overflow) overflowCount += 1;

    samples.push({
      page: i + 1,
      detectMs: Number(detectMs.toFixed(1)),
      ocrMs: Number(ocrMs.toFixed(1)),
      ...m,
    });
  }

  await ctx.close();
  const warm = samples.slice(1);
  const mean = (arr) => (arr.length ? Number((arr.reduce((a, b) => a + b, 0) / arr.length).toFixed(1)) : 0);
  const p1 = samples[0];
  const p10 = samples[Math.min(9, samples.length - 1)];
  const pLast = samples[samples.length - 1];

  return {
    viewport,
    pagesProcessed: samples.length,
    coldPage1DetectMs: p1?.detectMs ?? 0,
    coldPage1OcrMs: p1?.ocrMs ?? 0,
    warmMeanDetectMs: mean(warm.map((s) => s.detectMs)),
    warmMeanOcrMs: mean(warm.map((s) => s.ocrMs)),
    peakJsHeapUsedMB: Number(peakHeapMB.toFixed(2)),
    retainedAfterGcMB: {
      page1: p1?.jsHeapUsedMB ?? 0,
      page10: p10?.jsHeapUsedMB ?? 0,
      page20: pLast?.jsHeapUsedMB ?? 0,
      deltaPage1To20MB: Number(((pLast?.jsHeapUsedMB ?? 0) - (p1?.jsHeapUsedMB ?? 0)).toFixed(2)),
    },
    maxLiveCanvasElements: Math.max(...samples.map((s) => s.canvasCount)),
    overflowPages: overflowCount,
    samples,
  };
}

async function main() {
  const srv = await startStaticServer(WEB_DIST);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yakou-mem20-'));
  const browser = await chromium.launch({
    executablePath: findChromium(),
    headless: true,
    args: ['--no-sandbox', '--disable-gpu', '--js-flags=--expose-gc'],
  });

  try {
    const desktop = await runViewport(browser, srv.url, { width: 1280, height: 800 }, 20, tmpDir);
    const tablet = await runViewport(browser, srv.url, { width: 768, height: 1024 }, 20, tmpDir);
    const report = {
      generatedAt: new Date().toISOString(),
      pagesPerViewport: 20,
      desktop,
      tablet,
      notes: [
        'Measured in real headless Chromium against built apps/web/dist with CDP HeapProfiler.collectGarbage after each page.',
        'Node RSS from benchmark-manga-fullpage.mjs (which kept 6 RGBA pages + 2 workers in memory simultaneously) is NOT representative of runtime browser memory.',
        'Tesseract.js WASM linear memory lives outside V8 JSHeapUsedSize; this tracks JS heap retention, DOM nodes, canvas counts, and latency drift.',
      ],
    };
    fs.mkdirSync(path.dirname(OUT_JSON), { recursive: true });
    fs.writeFileSync(OUT_JSON, JSON.stringify(report, null, 2));

    console.log('\n=== PHASE 5.3.1 SEQUENTIAL 20-PAGE MEMORY BENCHMARK ===');
    for (const [label, r] of [['Desktop 1280x800', desktop], ['Tablet 768x1024', tablet]]) {
      console.log(
        `${label}: cold=${r.coldPage1OcrMs}ms (det ${r.coldPage1DetectMs}ms), warm=${r.warmMeanOcrMs}ms (det ${r.warmMeanDetectMs}ms), peakHeap=${r.peakJsHeapUsedMB}MB, retained p1=${r.retainedAfterGcMB.page1}MB -> p10=${r.retainedAfterGcMB.page10}MB -> p20=${r.retainedAfterGcMB.page20}MB (delta ${r.retainedAfterGcMB.deltaPage1To20MB}MB), maxCanvas=${r.maxLiveCanvasElements}, overflowPages=${r.overflowPages}`,
      );
    }
    console.log(`Saved: ${OUT_JSON}`);
  } finally {
    await browser.close();
    await srv.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
