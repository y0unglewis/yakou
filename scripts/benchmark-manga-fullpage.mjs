/**
 * Phase 5.3 Full-Page Manga OCR, Detection, Batching & Overlay Benchmark.
 *
 * Uses 6 original synthetic multi-bubble manga-style pages (20 ground-truth regions):
 * - White & dark speech bubbles
 * - Vertical RTL Japanese columns & horizontal narration/dialogue boxes
 * - Zero copyrighted manga artwork
 *
 * Measures REAL:
 * - CanvasRegionDetector precision, recall, F1 (low / medium / high sensitivity)
 * - Pairwise RTL reading-order accuracy
 * - Tesseract.js OCR CER (original quiet-zone vs manga-vertical / manga-horizontal presets)
 * - Detection & recognition latency
 * - Rendered JPEG batch payload byte sizes & request counts (1, 4, 8, 14 regions)
 * - Overlay placement non-overlap rate vs panel-fallback count
 * - Peak Node RSS
 *
 * Live Gemini Vision API latency/accuracy/token usage is NOT measured here (remains unverified).
 */

import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { chromium } from '@playwright/test';
import { createWorker } from '../packages/ocr-engine/node_modules/tesseract.js/src/index.js';
import {
  computeAdjacentOverlayPlacements,
  detectTextRegionsFromRgba,
  estimateVisionSheetInputTokens,
  planBatchedSheets,
} from '../packages/ocr-engine/dist/index.js';

const ROOT = process.cwd();
const LANG_DIR = path.join(ROOT, 'apps', 'web', 'public', 'ocr', 'lang');
const OUT_JSON = path.join(ROOT, 'tests', 'fixtures', 'ocr-benchmark', 'fullpage-benchmark.json');

const CJK_OR_KANA =
  '[\u3000-\u303F\u3040-\u309F\u30A0-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]';
const INTER_CJK_SPACE_RE = new RegExp(`(${CJK_OR_KANA})[ \\t\\u3000]+(?=${CJK_OR_KANA})`, 'g');

function cleanText(raw) {
  return raw
    .replace(/\r\n?/g, '\n')
    .replace(INTER_CJK_SPACE_RE, '$1')
    .replace(INTER_CJK_SPACE_RE, '$1')
    .split('\n')
    .map((l) => l.replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n')
    .trim();
}

function normCer(text) {
  return text.normalize('NFC').replace(/[\s\u3000]+/g, '');
}

function levenshtein(a, b) {
  const s = Array.from(a);
  const t = Array.from(b);
  const m = s.length;
  const n = t.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let prev = new Uint32Array(n + 1);
  let curr = new Uint32Array(n + 1);
  for (let j = 0; j <= n; j += 1) prev[j] = j;
  for (let i = 1; i <= m; i += 1) {
    curr[0] = i;
    for (let j = 1; j <= n; j += 1) {
      const cost = s[i - 1] === t[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    [prev, curr] = [curr, prev];
  }
  return prev[n];
}

function cer(ref, hyp) {
  const r = normCer(ref);
  const h = normCer(hyp);
  if (!r.length) return h.length ? 1 : 0;
  return levenshtein(r, h) / r.length;
}

function iou(a, b) {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.width, b.x + b.width);
  const y2 = Math.min(a.y + a.height, b.y + b.height);
  if (x2 <= x1 || y2 <= y1) return 0;
  const inter = (x2 - x1) * (y2 - y1);
  return inter / Math.max(1, a.width * a.height + b.width * b.height - inter);
}

function centerInside(inner, outer) {
  const cx = inner.x + inner.width / 2;
  const cy = inner.y + inner.height / 2;
  return cx >= outer.x && cx <= outer.x + outer.width && cy >= outer.y && cy <= outer.y + outer.height;
}

function boxMatch(det, gt) {
  return iou(det, gt) >= 0.3 || centerInside(det, gt) || centerInside(gt, det);
}

// 6 synthetic multi-bubble full-page manga fixtures (20 total ground-truth regions)
const PAGES = [
  {
    id: 'p1_rtl_dialogue',
    width: 900,
    height: 620,
    bg: '#f2f0eb',
    regions: [
      {
        id: 'p1_r1',
        order: 0,
        orientation: 'vertical',
        dark: false,
        x: 640,
        y: 50,
        width: 190,
        height: 300,
        columns: ['今夜の', '月がきれいだ'],
        text: '今夜の月がきれいだ',
      },
      {
        id: 'p1_r2',
        order: 1,
        orientation: 'vertical',
        dark: false,
        x: 360,
        y: 120,
        width: 190,
        height: 280,
        columns: ['本当に', '静かな夜だな'],
        text: '本当に静かな夜だな',
      },
      {
        id: 'p1_r3',
        order: 2,
        orientation: 'vertical',
        dark: false,
        x: 80,
        y: 250,
        width: 190,
        height: 290,
        columns: ['少しだけ', '歩いて帰ろう'],
        text: '少しだけ歩いて帰ろう',
      },
    ],
  },
  {
    id: 'p2_mixed_panels',
    width: 900,
    height: 680,
    bg: '#eceae4',
    regions: [
      {
        id: 'p2_r1',
        order: 0,
        orientation: 'vertical',
        dark: false,
        x: 640,
        y: 45,
        width: 190,
        height: 240,
        columns: ['もうすぐ', '終電の時間'],
        text: 'もうすぐ終電の時間',
      },
      {
        id: 'p2_r2',
        order: 1,
        orientation: 'vertical',
        dark: false,
        x: 340,
        y: 55,
        width: 190,
        height: 240,
        columns: ['急がないと', '間に合わない'],
        text: '急がないと間に合わない',
      },
      {
        id: 'p2_r3',
        order: 2,
        orientation: 'horizontal',
        dark: false,
        x: 420,
        y: 420,
        width: 400,
        height: 120,
        lines: ['駅前の時計は十一時を', '指していた。'],
        text: '駅前の時計は十一時を指していた。',
      },
      {
        id: 'p2_r4',
        order: 3,
        orientation: 'vertical',
        dark: false,
        x: 70,
        y: 290,
        width: 180,
        height: 260,
        columns: ['走ろう', '間に合うはず'],
        text: '走ろう間に合うはず',
      },
    ],
  },
  {
    id: 'p3_dark_bubbles',
    width: 900,
    height: 560,
    bg: '#e5e7eb',
    regions: [
      {
        id: 'p3_r1',
        order: 0,
        orientation: 'vertical',
        dark: true,
        x: 620,
        y: 70,
        width: 200,
        height: 290,
        columns: ['誰もいない', '暗いホームで'],
        text: '誰もいない暗いホームで',
      },
      {
        id: 'p3_r2',
        order: 1,
        orientation: 'horizontal',
        dark: true,
        x: 240,
        y: 380,
        width: 390,
        height: 120,
        lines: ['ただ風の音だけが', '聞こえていた。'],
        text: 'ただ風の音だけが聞こえていた。',
      },
      {
        id: 'p3_r3',
        order: 2,
        orientation: 'vertical',
        dark: false,
        x: 70,
        y: 65,
        width: 185,
        height: 250,
        columns: ['誰かそこに', 'いるのか'],
        text: '誰かそこにいるのか',
      },
    ],
  },
  {
    id: 'p4_tight_vertical',
    width: 900,
    height: 620,
    bg: '#ffffff',
    regions: [
      {
        id: 'p4_r1',
        order: 0,
        orientation: 'vertical',
        dark: false,
        x: 620,
        y: 60,
        width: 220,
        height: 360,
        columns: ['人はみな', '誰にも見せぬ自分を', '持っている'],
        text: '人はみな誰にも見せぬ自分を持っている',
      },
      {
        id: 'p4_r2',
        order: 1,
        orientation: 'vertical',
        dark: false,
        x: 340,
        y: 120,
        width: 185,
        height: 280,
        columns: ['君の言葉を', '忘れていない'],
        text: '君の言葉を忘れていない',
      },
      {
        id: 'p4_r3',
        order: 2,
        orientation: 'vertical',
        dark: false,
        x: 75,
        y: 190,
        width: 185,
        height: 270,
        columns: ['また明日', '話しましょう'],
        text: 'また明日話しましょう',
      },
    ],
  },
  {
    id: 'p5_horizontal_speech',
    width: 900,
    height: 600,
    bg: '#f5f5f4',
    regions: [
      {
        id: 'p5_r1',
        order: 0,
        orientation: 'horizontal',
        dark: false,
        x: 470,
        y: 60,
        width: 370,
        height: 115,
        lines: ['おはようございます。'],
        text: 'おはようございます。',
      },
      {
        id: 'p5_r2',
        order: 1,
        orientation: 'horizontal',
        dark: false,
        x: 80,
        y: 230,
        width: 400,
        height: 115,
        lines: ['今日の会議は何時からですか。'],
        text: '今日の会議は何時からですか。',
      },
      {
        id: 'p5_r3',
        order: 2,
        orientation: 'horizontal',
        dark: false,
        x: 420,
        y: 420,
        width: 410,
        height: 115,
        lines: ['午後二時から始まります。'],
        text: '午後二時から始まります。',
      },
    ],
  },
  {
    id: 'p6_crowded_5bubbles',
    width: 1000,
    height: 760,
    bg: '#eeece7',
    regions: [
      {
        id: 'p6_r1',
        order: 0,
        orientation: 'vertical',
        dark: false,
        x: 760,
        y: 40,
        width: 185,
        height: 250,
        columns: ['待ってくれ', '話がある'],
        text: '待ってくれ話がある',
      },
      {
        id: 'p6_r2',
        order: 1,
        orientation: 'vertical',
        dark: false,
        x: 520,
        y: 80,
        width: 175,
        height: 240,
        columns: ['今は少し', '急いでいる'],
        text: '今は少し急いでいる',
      },
      {
        id: 'p6_r3',
        order: 2,
        orientation: 'vertical',
        dark: true,
        x: 760,
        y: 410,
        width: 185,
        height: 260,
        columns: ['それでも', '言わないと'],
        text: 'それでも言わないと',
      },
      {
        id: 'p6_r4',
        order: 3,
        orientation: 'vertical',
        dark: false,
        x: 270,
        y: 120,
        width: 175,
        height: 250,
        columns: ['図書館で', '待っている'],
        text: '図書館で待っている',
      },
      {
        id: 'p6_r5',
        order: 4,
        orientation: 'horizontal',
        dark: false,
        x: 60,
        y: 540,
        width: 390,
        height: 115,
        lines: ['わかった、すぐに行くよ。'],
        text: 'わかった、すぐに行くよ。',
      },
    ],
  },
];

function findChromium() {
  const localAppData = process.env.LOCALAPPDATA;
  if (localAppData) {
    const pwDir = path.join(localAppData, 'ms-playwright');
    if (fs.existsSync(pwDir)) {
      const dirs = fs
        .readdirSync(pwDir)
        .filter((n) => n.startsWith('chromium-'))
        .sort()
        .reverse();
      for (const d of dirs) {
        const exe = path.join(pwDir, d, 'chrome-win', 'chrome.exe');
        if (fs.existsSync(exe)) return exe;
        const exe64 = path.join(pwDir, d, 'chrome-win64', 'chrome.exe');
        if (fs.existsSync(exe64)) return exe64;
      }
    }
  }
  return undefined;
}

async function main() {
  const executablePath = findChromium();
  const browser = await chromium.launch({
    executablePath,
    headless: true,
    args: ['--no-sandbox', '--disable-gpu'],
  });

  const page = await browser.newPage();
  let peakRssBytes = process.memoryUsage().rss;
  const trackRss = () => {
    const rss = process.memoryUsage().rss;
    if (rss > peakRssBytes) peakRssBytes = rss;
  };

  // Render full-page synthetic manga RGBA buffers and per-region crops inside Chromium Canvas
  const renderedPages = [];
  for (const spec of PAGES) {
    const data = await page.evaluate((p) => {
      const canvas = document.createElement('canvas');
      canvas.width = p.width;
      canvas.height = p.height;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = p.bg;
      ctx.fillRect(0, 0, p.width, p.height);

      // Subtle panel frame lines to simulate real manga dividers
      ctx.strokeStyle = '#9ca3af';
      ctx.lineWidth = 2;
      ctx.strokeRect(18, 18, p.width - 36, p.height - 36);

      const cropDataUrls = {};
      const cropPrepDataUrls = {};

      for (const r of p.regions) {
        // Draw bubble
        ctx.save();
        ctx.fillStyle = r.dark ? '#111827' : '#ffffff';
        ctx.strokeStyle = r.dark ? '#374151' : '#1f2937';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.roundRect(r.x, r.y, r.width, r.height, 20);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = r.dark ? '#f9fafb' : '#111111';
        ctx.font = 'bold 26px "Yu Mincho", "MS Mincho", "Meiryo", serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';

        if (r.orientation === 'vertical' && r.columns) {
          const colCount = r.columns.length;
          const colGap = Math.min(48, Math.floor((r.width - 36) / Math.max(1, colCount)));
          const startX = r.x + r.width / 2 + ((colCount - 1) * colGap) / 2;
          r.columns.forEach((col, ci) => {
            const cx = startX - ci * colGap;
            const chars = Array.from(col);
            const charH = 29;
            const startY = r.y + Math.max(22, (r.height - chars.length * charH) / 2);
            chars.forEach((ch, idx) => {
              ctx.fillText(ch, cx, startY + idx * charH);
            });
          });
        } else if (r.lines) {
          ctx.font = 'bold 24px "Meiryo", "Yu Gothic", sans-serif';
          ctx.textBaseline = 'middle';
          const lineH = 34;
          const startY = r.y + r.height / 2 - ((r.lines.length - 1) * lineH) / 2;
          r.lines.forEach((line, li) => {
            ctx.fillText(line, r.x + r.width / 2, startY + li * lineH);
          });
        }
        ctx.restore();
      }

      // Extract crops AFTER drawing all bubbles (simulating real cropped regions)
      for (const r of p.regions) {
        // 1) "original" quiet-zone padded crop
        const pad = 16;
        const c1 = document.createElement('canvas');
        c1.width = r.width + pad * 2;
        c1.height = r.height + pad * 2;
        const x1 = c1.getContext('2d');
        x1.fillStyle = r.dark ? '#111827' : '#ffffff';
        x1.fillRect(0, 0, c1.width, c1.height);
        x1.drawImage(canvas, r.x, r.y, r.width, r.height, pad, pad, r.width, r.height);
        cropDataUrls[r.id] = c1.toDataURL('image/png');

        // 2) "manga" preset crop: 2x upscale + grayscale + contrast (1.35) + invert if dark + quiet-zone padding
        const scale = 2;
        const c2 = document.createElement('canvas');
        c2.width = r.width * scale + pad * 2;
        c2.height = r.height * scale + pad * 2;
        const x2 = c2.getContext('2d');
        x2.fillStyle = '#ffffff';
        x2.fillRect(0, 0, c2.width, c2.height);
        x2.imageSmoothingEnabled = true;
        x2.drawImage(canvas, r.x, r.y, r.width, r.height, pad, pad, r.width * scale, r.height * scale);
        const img = x2.getImageData(0, 0, c2.width, c2.height);
        const d = img.data;
        for (let i = 0; i < d.length; i += 4) {
          let lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
          if (r.dark) lum = 255 - lum;
          lum = Math.max(0, Math.min(255, (lum - 128) * 1.35 + 128));
          d[i] = lum;
          d[i + 1] = lum;
          d[i + 2] = lum;
        }
        x2.putImageData(img, 0, 0);
        cropPrepDataUrls[r.id] = c2.toDataURL('image/png');
      }

      const full = ctx.getImageData(0, 0, p.width, p.height);
      return {
        rgba: Array.from(full.data),
        width: p.width,
        height: p.height,
        cropDataUrls,
        cropPrepDataUrls,
      };
    }, spec);

    renderedPages.push({
      spec,
      rgba: { data: new Uint8ClampedArray(data.rgba), width: data.width, height: data.height },
      cropDataUrls: data.cropDataUrls,
      cropPrepDataUrls: data.cropPrepDataUrls,
    });
    trackRss();
  }

  // 1. Measure CanvasRegionDetector across low / medium / high sensitivities + RTL reading order
  const detectionSummary = {};
  for (const sensitivity of ['low', 'medium', 'high']) {
    let tp = 0;
    let fp = 0;
    let fn = 0;
    let totalMs = 0;
    let orderPairsOk = 0;
    let orderPairsTotal = 0;
    const perPage = [];

    for (const rp of renderedPages) {
      const t0 = performance.now();
      const det = detectTextRegionsFromRgba(rp.rgba, { sensitivity });
      const elapsedMs = performance.now() - t0;
      totalMs += elapsedMs;

      const matchedGt = new Set();
      const matchedDetToGtOrder = [];
      let pageTp = 0;
      let pageFp = 0;

      for (const dBox of det) {
        const gtIdx = rp.spec.regions.findIndex((g, idx) => !matchedGt.has(idx) && boxMatch(dBox, g));
        if (gtIdx >= 0) {
          matchedGt.add(gtIdx);
          matchedDetToGtOrder.push(rp.spec.regions[gtIdx].order);
          pageTp += 1;
        } else {
          pageFp += 1;
        }
      }
      const pageFn = rp.spec.regions.length - matchedGt.size;
      tp += pageTp;
      fp += pageFp;
      fn += pageFn;

      for (let i = 0; i < matchedDetToGtOrder.length; i += 1) {
        for (let j = i + 1; j < matchedDetToGtOrder.length; j += 1) {
          orderPairsTotal += 1;
          if (matchedDetToGtOrder[i] < matchedDetToGtOrder[j]) orderPairsOk += 1;
        }
      }

      perPage.push({
        pageId: rp.spec.id,
        gtCount: rp.spec.regions.length,
        detectedCount: det.length,
        tp: pageTp,
        fp: pageFp,
        fn: pageFn,
        elapsedMs: Number(elapsedMs.toFixed(1)),
      });
    }

    const precision = tp + fp > 0 ? tp / (tp + fp) : 0;
    const recall = tp + fn > 0 ? tp / (tp + fn) : 0;
    const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
    detectionSummary[sensitivity] = {
      tp,
      fp,
      fn,
      precision: Number(precision.toFixed(4)),
      recall: Number(recall.toFixed(4)),
      f1: Number(f1.toFixed(4)),
      readingOrderPairwiseAccuracy:
        orderPairsTotal > 0 ? Number((orderPairsOk / orderPairsTotal).toFixed(4)) : 1,
      meanLatencyMs: Number((totalMs / renderedPages.length).toFixed(1)),
      perPage,
    };
  }
  trackRss();

  // 2. Measure real Tesseract.js OCR CER (original quiet-zone vs manga 2x preprocessed)
  const wHoriz = await createWorker('jpn', 1, { langPath: LANG_DIR, gzip: true, cacheMethod: 'none' });
  const wVert = await createWorker('jpn_vert', 1, { langPath: LANG_DIR, gzip: true, cacheMethod: 'none' });
  await wHoriz.setParameters({ tessedit_pageseg_mode: '6' });
  await wVert.setParameters({ tessedit_pageseg_mode: '5' });

  let rawCerSum = 0;
  let prepCerSum = 0;
  let rawMsTotal = 0;
  let prepMsTotal = 0;
  const ocrSamples = [];

  for (const rp of renderedPages) {
    for (const r of rp.spec.regions) {
      const worker = r.orientation === 'vertical' ? wVert : wHoriz;
      const rawBuf = Buffer.from(rp.cropDataUrls[r.id].split(',')[1], 'base64');
      const prepBuf = Buffer.from(rp.cropPrepDataUrls[r.id].split(',')[1], 'base64');

      const t0 = performance.now();
      const rawRes = await worker.recognize(rawBuf);
      const rawMs = performance.now() - t0;
      const rawText = cleanText(rawRes.data.text);
      const rawCerVal = cer(r.text, rawText);

      const t1 = performance.now();
      const prepRes = await worker.recognize(prepBuf);
      const prepMs = performance.now() - t1;
      const prepText = cleanText(prepRes.data.text);
      const prepCerVal = cer(r.text, prepText);

      rawCerSum += rawCerVal;
      prepCerSum += prepCerVal;
      rawMsTotal += rawMs;
      prepMsTotal += prepMs;
      ocrSamples.push({
        regionId: r.id,
        orientation: r.orientation,
        dark: r.dark,
        expected: r.text,
        rawText,
        rawCer: Number(rawCerVal.toFixed(4)),
        rawMs: Number(rawMs.toFixed(1)),
        prepText,
        prepCer: Number(prepCerVal.toFixed(4)),
        prepMs: Number(prepMs.toFixed(1)),
      });
    }
    trackRss();
  }

  await wHoriz.terminate();
  await wVert.terminate();

  // 3. Actual rendered JPEG batching payload sizes & planned request counts (1, 4, 8, 14 regions)
  const allCropEntries = [];
  for (const rp of renderedPages) {
    for (const r of rp.spec.regions) {
      allCropEntries.push({
        regionId: r.id,
        x: r.x,
        y: r.y,
        width: r.width,
        height: r.height,
        orientation: r.orientation,
        dataUrl: rp.cropDataUrls[r.id],
      });
    }
  }

  const batchBench = [];
  for (const count of [1, 4, 8, 14]) {
    const slice = allCropEntries.slice(0, count);
    const plan = planBatchedSheets(
      slice.map((s) => ({
        regionId: s.regionId,
        x: s.x,
        y: s.y,
        width: s.width,
        height: s.height,
        orientation: s.orientation,
      })),
    );
    const mapById = Object.fromEntries(slice.map((s) => [s.regionId, s.dataUrl]));
    const rendered = await page.evaluate(
      async ({ planArg, urls }) => {
        const out = [];
        for (const sheet of planArg) {
          const canvas = document.createElement('canvas');
          canvas.width = sheet.width;
          canvas.height = sheet.height;
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, sheet.width, sheet.height);
          for (const tile of sheet.tiles) {
            const img = new Image();
            img.src = urls[tile.regionId];
            await img.decode();
            ctx.fillStyle = '#101C2B';
            ctx.fillRect(tile.sheetX, tile.sheetY, tile.tileWidth, 18);
            ctx.fillStyle = '#E9D7AD';
            ctx.font = 'bold 12px sans-serif';
            ctx.fillText(`[${tile.localIndex}]`, tile.sheetX + 4, tile.sheetY + 13);
            ctx.drawImage(
              img,
              tile.sheetX + 3,
              tile.sheetY + 18 + 3,
              tile.contentWidth,
              tile.contentHeight,
            );
          }
          const blob = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', 0.86));
          out.push({
            sheetIndex: sheet.sheetIndex,
            width: sheet.width,
            height: sheet.height,
            byteLength: blob.size,
            regionCount: sheet.regionIds.length,
            regionIds: sheet.regionIds,
          });
        }
        return out;
      },
      { planArg: plan, urls: mapById },
    );

    const totalBytes = rendered.reduce((s, r) => s + r.byteLength, 0);
    const approxTokens = rendered.reduce(
      (s, r) => s + estimateVisionSheetInputTokens({ width: r.width, height: r.height, regionIds: r.regionIds }),
      0,
    );
    batchBench.push({
      regionCount: count,
      plannedSheetRequests: plan.length,
      totalJpegBytes: totalBytes,
      approxInputTokens: approxTokens,
      approxTokensNote: 'Approximate tile heuristic only; live Gemini usageMetadata is unverified.',
      sheets: rendered.map(({ regionIds: _ids, ...rest }) => rest),
    });
  }

  // 4. Overlay layout non-overlap rate across all 6 pages
  let totalOverlayLabels = 0;
  let nonOverlappingLabels = 0;
  let fallbackLabels = 0;
  for (const rp of renderedPages) {
    const placements = computeAdjacentOverlayPlacements(
      rp.spec.regions.map((r) => ({
        regionId: r.id,
        x: r.x,
        y: r.y,
        width: r.width,
        height: r.height,
        labelWidth: 190,
        labelHeight: 74,
      })),
      { width: rp.spec.width, height: rp.spec.height, padding: 8 },
    );
    for (const p of placements) {
      totalOverlayLabels += 1;
      if (p.placement === 'panel-fallback') fallbackLabels += 1;
      else if (!p.overlapsRegion) nonOverlappingLabels += 1;
    }
  }

  await browser.close();
  trackRss();

  const report = {
    generatedAt: new Date().toISOString(),
    pages: PAGES.length,
    totalGroundTruthRegions: allCropEntries.length,
    detection: detectionSummary,
    ocr: {
      sampleCount: ocrSamples.length,
      meanRawCer: Number((rawCerSum / ocrSamples.length).toFixed(4)),
      meanPreprocessedCer: Number((prepCerSum / ocrSamples.length).toFixed(4)),
      meanRawLatencyMs: Number((rawMsTotal / ocrSamples.length).toFixed(1)),
      meanPreprocessedLatencyMs: Number((prepMsTotal / ocrSamples.length).toFixed(1)),
      samples: ocrSamples,
    },
    batching: batchBench,
    overlayPlacement: {
      totalLabels: totalOverlayLabels,
      adjacentNonOverlapping: nonOverlappingLabels,
      panelFallback: fallbackLabels,
      nonOverlapRate: Number((nonOverlappingLabels / Math.max(1, totalOverlayLabels)).toFixed(4)),
    },
    peakNodeRssMB: Number((peakRssBytes / (1024 * 1024)).toFixed(1)),
    liveGeminiVisionStatus: 'unverified (requires user-owned API key and explicit authorization)',
  };

  fs.mkdirSync(path.dirname(OUT_JSON), { recursive: true });
  fs.writeFileSync(OUT_JSON, JSON.stringify(report, null, 2));

  console.log('\n=== PHASE 5.3 FULL-PAGE MANGA BENCHMARK ===');
  for (const [k, v] of Object.entries(detectionSummary)) {
    console.log(
      `Detection [${k}]: P=${(v.precision * 100).toFixed(1)}% R=${(v.recall * 100).toFixed(1)}% F1=${(v.f1 * 100).toFixed(1)}% RTL-Order=${(v.readingOrderPairwiseAccuracy * 100).toFixed(1)}% latency=${v.meanLatencyMs}ms`,
    );
  }
  console.log(
    `OCR CER: original=${(report.ocr.meanRawCer * 100).toFixed(2)}% (${report.ocr.meanRawLatencyMs}ms) vs preprocessed=${(report.ocr.meanPreprocessedCer * 100).toFixed(2)}% (${report.ocr.meanPreprocessedLatencyMs}ms)`,
  );
  for (const b of batchBench) {
    console.log(
      `Batch ${b.regionCount} regions -> ${b.plannedSheetRequests} sheet(s), ${(b.totalJpegBytes / 1024).toFixed(1)} KB JPEG, ~${b.approxInputTokens} approx input tokens`,
    );
  }
  console.log(
    `Overlay placement: ${nonOverlappingLabels}/${totalOverlayLabels} adjacent non-overlapping (${(report.overlayPlacement.nonOverlapRate * 100).toFixed(1)}%), ${fallbackLabels} panel-fallback`,
  );
  console.log(`Peak Node RSS: ${report.peakNodeRssMB} MB`);
  console.log(`Saved: ${OUT_JSON}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
