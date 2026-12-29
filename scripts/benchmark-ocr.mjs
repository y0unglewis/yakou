import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { chromium } from '@playwright/test';
import { createWorker } from '../packages/ocr-engine/node_modules/tesseract.js/src/index.js';

const ROOT = process.cwd();
const LANG_DIR = path.join(ROOT, 'apps', 'web', 'public', 'ocr', 'lang');
const OUT_DIR = path.join(ROOT, 'tests', 'fixtures', 'ocr-benchmark');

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

// 32 original synthetic Japanese samples (24 Phase 5 baseline + 8 Phase 5.1 realistic manga-style)
// Zero copyrighted manga pages used.
const SAMPLES = [
  // 1. Horizontal Japanese
  { id: 'h-01', category: 'horizontal', orientation: 'horizontal', text: '今日は静かな夜ですね。', bg: '#FFFFFF', fg: '#111111', fontSize: 34, font: '"Meiryo", sans-serif' },
  { id: 'h-02', category: 'horizontal', orientation: 'horizontal', text: '図書館で本を読みます。', bg: '#FFFFFF', fg: '#111111', fontSize: 34, font: '"Yu Gothic", sans-serif' },
  { id: 'h-03', category: 'horizontal', orientation: 'horizontal', text: '毎日少しずつ日本語を勉強する。', bg: '#FFFFFF', fg: '#111111', fontSize: 32, font: '"MS Gothic", sans-serif' },
  // 2. Vertical Japanese
  { id: 'v-01', category: 'vertical', orientation: 'vertical', text: '夜の駅で友達を待つ。', bg: '#FFFFFF', fg: '#111111', fontSize: 34, font: '"Yu Mincho", "MS Mincho", serif' },
  { id: 'v-02', category: 'vertical', orientation: 'vertical', text: '本当に大丈夫ですか。', bg: '#FFFFFF', fg: '#111111', fontSize: 36, font: '"Meiryo", sans-serif' },
  { id: 'v-03', category: 'vertical', orientation: 'vertical', text: '明日また会いましょう。', bg: '#FFFFFF', fg: '#111111', fontSize: 34, font: '"MS Mincho", serif' },
  // 3. Small text
  { id: 's-01', category: 'small_text', orientation: 'horizontal', text: '小さな文字も読めますか？', bg: '#FFFFFF', fg: '#111111', fontSize: 16, font: '"Meiryo", sans-serif', upscale: 2, contrast: 1.15 },
  { id: 's-02', category: 'small_text', orientation: 'horizontal', text: '次の電車は八時十分です。', bg: '#FFFFFF', fg: '#111111', fontSize: 15, font: '"Yu Gothic", sans-serif', upscale: 2, contrast: 1.15 },
  { id: 's-03', category: 'small_text', orientation: 'vertical', text: '静かにしてください。', bg: '#FFFFFF', fg: '#111111', fontSize: 16, font: '"MS Mincho", serif', upscale: 2, contrast: 1.15 },
  // 4. Mixed Kanji and Kana
  { id: 'm-01', category: 'mixed_kanji_kana', orientation: 'horizontal', text: 'コーヒーとパンを食べました。', bg: '#FFFFFF', fg: '#111111', fontSize: 32, font: '"Meiryo", sans-serif' },
  { id: 'm-02', category: 'mixed_kanji_kana', orientation: 'horizontal', text: '新しいプロジェクトを開始する。', bg: '#FFFFFF', fg: '#111111', fontSize: 32, font: '"Yu Gothic", sans-serif' },
  { id: 'm-03', category: 'mixed_kanji_kana', orientation: 'vertical', text: 'スマホで辞書を調べる。', bg: '#FFFFFF', fg: '#111111', fontSize: 34, font: '"Meiryo", sans-serif' },
  // 5. Low contrast
  { id: 'lc-01', category: 'low_contrast', orientation: 'horizontal', text: '薄い文字を読み取る。', bg: '#E6E6E6', fg: '#A8A8A8', fontSize: 32, font: '"Meiryo", sans-serif', contrast: 2.2, threshold: 128 },
  { id: 'lc-02', category: 'low_contrast', orientation: 'horizontal', text: '雨の日は家で休む。', bg: '#DCDCDC', fg: '#9A9A9A', fontSize: 32, font: '"Yu Gothic", sans-serif', contrast: 2.2, threshold: 128 },
  { id: 'lc-03', category: 'low_contrast', orientation: 'horizontal', text: '空が少しずつ明るくなる。', bg: '#E0E0E0', fg: '#A0A0A0', fontSize: 30, font: '"Meiryo", sans-serif', contrast: 2.2, threshold: 128 },
  // 6. White on dark
  { id: 'wd-01', category: 'white_on_dark', orientation: 'horizontal', text: '暗い夜道に月が出る。', bg: '#101C2B', fg: '#F3EFE6', fontSize: 34, font: '"Meiryo", sans-serif', invert: true },
  { id: 'wd-02', category: 'white_on_dark', orientation: 'horizontal', text: '忘れないでくださいね。', bg: '#181818', fg: '#FFFFFF', fontSize: 34, font: '"Yu Gothic", sans-serif', invert: true },
  { id: 'wd-03', category: 'white_on_dark', orientation: 'vertical', text: '必ず戻ってきます。', bg: '#0D1117', fg: '#F0F0F0', fontSize: 34, font: '"MS Mincho", serif', invert: true },
  // 7. Furigana interference
  { id: 'f-01', category: 'furigana', orientation: 'horizontal', text: '日本語の勉強', ruby: [['日', 'に'], ['本', 'ほん'], ['語', 'ご'], ['勉', 'べん'], ['強', 'きょう']], bg: '#FFFFFF', fg: '#111111', fontSize: 34, font: '"Meiryo", sans-serif' },
  { id: 'f-02', category: 'furigana', orientation: 'horizontal', text: '学校に行く', ruby: [['学', 'がっ'], ['校', 'こう'], ['行', 'い']], bg: '#FFFFFF', fg: '#111111', fontSize: 34, font: '"Yu Gothic", sans-serif' },
  { id: 'f-03', category: 'furigana', orientation: 'horizontal', text: '時間がない', ruby: [['時', 'じ'], ['間', 'かん']], bg: '#FFFFFF', fg: '#111111', fontSize: 34, font: '"Meiryo", sans-serif' },
  // 8. Multi-region (composite text block simulating two speech lines)
  { id: 'mr-01', category: 'multi_region', orientation: 'horizontal', text: 'おはよう。\n元気ですか。', lines: ['おはよう。', '元気ですか。'], bg: '#FFFFFF', fg: '#111111', fontSize: 32, font: '"Meiryo", sans-serif' },
  { id: 'mr-02', category: 'multi_region', orientation: 'horizontal', text: '今どこにいるの。\n駅前だよ。', lines: ['今どこにいるの。', '駅前だよ。'], bg: '#FFFFFF', fg: '#111111', fontSize: 32, font: '"Yu Gothic", sans-serif' },
  { id: 'mr-03', category: 'multi_region', orientation: 'horizontal', text: '急いで行こう。\nもうすぐ始まる。', lines: ['急いで行こう。', 'もうすぐ始まる。'], bg: '#FFFFFF', fg: '#111111', fontSize: 30, font: '"Meiryo", sans-serif' },
  // 9. Phase 5.1 Realistic manga-style vertical / RTL multi-column / tight crop / screentone fixtures
  {
    id: 'mg-01',
    category: 'manga_vertical_rtl',
    orientation: 'vertical',
    text: '人はみな誰にも見せぬ自分を持っている',
    columns: ['人はみな', '誰にも見せぬ自分を', '持っている'],
    bg: '#FFFFFF',
    fg: '#111111',
    fontSize: 28,
    font: '"Yu Mincho", "MS Mincho", serif',
    pad: 2,
    upscale: 2,
    contrast: 1.35,
    padding: 20,
    denoise: true,
  },
  {
    id: 'mg-02',
    category: 'manga_vertical_rtl',
    orientation: 'vertical',
    text: '人はみな誰にも見せぬ自分を持っている',
    columns: ['人はみな', '誰にも見せぬ自分を', '持っている'],
    bg: '#F7F7F5',
    fg: '#1A1A1A',
    fontSize: 24,
    font: '"MS Mincho", serif',
    pad: 4,
    halftone: true,
    upscale: 2,
    contrast: 1.35,
    padding: 20,
    denoise: true,
  },
  {
    id: 'mg-03',
    category: 'manga_vertical_rtl',
    orientation: 'vertical',
    text: '君に伝えたいことがある',
    columns: ['君に', '伝えたいことが', 'ある'],
    bg: '#FFFFFF',
    fg: '#111111',
    fontSize: 26,
    font: '"Yu Mincho", "MS Mincho", serif',
    pad: 3,
    upscale: 2,
    contrast: 1.35,
    padding: 20,
    denoise: true,
  },
  {
    id: 'mg-04',
    category: 'manga_tight_crop',
    orientation: 'vertical',
    text: '本当にそれでいいのか',
    columns: ['本当に', 'それでいいのか'],
    bg: '#FFFFFF',
    fg: '#111111',
    fontSize: 22,
    font: '"Meiryo", sans-serif',
    pad: 1,
    upscale: 2,
    contrast: 1.35,
    padding: 24,
    denoise: true,
  },
  {
    id: 'mg-05',
    category: 'manga_tight_crop',
    orientation: 'horizontal',
    text: 'ここで終わるわけにはいかない',
    bg: '#FFFFFF',
    fg: '#111111',
    fontSize: 20,
    font: '"MS Mincho", serif',
    pad: 2,
    upscale: 2,
    contrast: 1.3,
    padding: 18,
    denoise: true,
  },
  {
    id: 'mg-06',
    category: 'manga_screentone',
    orientation: 'vertical',
    text: '夜の静寂が心を包む',
    columns: ['夜の静寂が', '心を包む'],
    bg: '#EFEFEF',
    fg: '#141414',
    fontSize: 26,
    font: '"Yu Mincho", "MS Mincho", serif',
    pad: 12,
    halftone: true,
    upscale: 2,
    contrast: 1.35,
    padding: 20,
    denoise: true,
    adaptiveThreshold: true,
  },
  {
    id: 'mg-07',
    category: 'manga_screentone',
    orientation: 'vertical',
    text: '誰にも言えない秘密',
    columns: ['誰にも', '言えない秘密'],
    bg: '#EAEAEA',
    fg: '#181818',
    fontSize: 26,
    font: '"MS Mincho", serif',
    pad: 10,
    halftone: true,
    upscale: 2,
    contrast: 1.35,
    padding: 20,
    denoise: true,
    adaptiveThreshold: true,
  },
  {
    id: 'mg-08',
    category: 'manga_vertical_ruby',
    orientation: 'vertical',
    text: '秘密の約束',
    columns: ['秘密の約束'],
    verticalRuby: [['秘', 'ひ'], ['密', 'みつ'], ['約', 'やく'], ['束', 'そく']],
    bg: '#FFFFFF',
    fg: '#111111',
    fontSize: 30,
    font: '"Yu Mincho", "MS Mincho", serif',
    pad: 14,
    upscale: 2,
    contrast: 1.35,
    padding: 20,
    denoise: true,
  },
];

async function renderSyntheticSamples() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });

  const rendered = [];
  for (const sample of SAMPLES) {
    const rawDataUrl = await page.evaluate((s) => {
      const canvas = document.createElement('canvas');
      const pad = s.pad ?? 28;

      const drawHalftone = (ctx, w, h) => {
        if (!s.halftone) return;
        ctx.fillStyle = 'rgba(0, 0, 0, 0.14)';
        for (let y = 3; y < h; y += 6) {
          for (let x = ((y / 6) % 2) * 3; x < w; x += 6) {
            ctx.beginPath();
            ctx.arc(x, y, 0.9, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      };

      if (s.orientation === 'vertical') {
        const cols = s.columns ?? [s.text];
        const colW = Math.round(s.fontSize * (s.verticalRuby ? 2.1 : 1.55));
        const maxChars = Math.max(...cols.map((c) => Array.from(c).length));
        const stepY = Math.round(s.fontSize * 1.16);
        canvas.width = Math.max(96, cols.length * colW + pad * 2);
        canvas.height = maxChars * stepY + pad * 2;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = s.bg;
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        drawHalftone(ctx, canvas.width, canvas.height);
        ctx.fillStyle = s.fg;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        const vRuby = new Map(s.verticalRuby ?? []);

        // Render right-to-left columns exactly like Japanese manga
        cols.forEach((colText, colIdx) => {
          const cx = canvas.width - pad - colIdx * colW - Math.round(colW / 2);
          Array.from(colText).forEach((ch, rowIdx) => {
            const cy = pad + rowIdx * stepY;
            ctx.font = `${s.fontSize}px ${s.font}`;
            ctx.fillText(ch, cx, cy);
            const rt = vRuby.get(ch);
            if (rt) {
              ctx.font = `${Math.round(s.fontSize * 0.34)}px ${s.font}`;
              const rtChars = Array.from(rt);
              rtChars.forEach((rc, rIdx) => {
                ctx.fillText(
                  rc,
                  cx + Math.round(s.fontSize * 0.68),
                  cy + rIdx * Math.round(s.fontSize * 0.38),
                );
              });
            }
          });
        });
      } else {
        const lines = s.lines ?? [s.text];
        const maxLen = Math.max(...lines.map((l) => Array.from(l).length));
        const extraTop = s.ruby ? Math.round(s.fontSize * 0.55) : 0;
        canvas.width = Math.max(220, maxLen * Math.round(s.fontSize * 1.12) + pad * 2);
        canvas.height = lines.length * Math.round(s.fontSize * 1.55) + pad * 2 + extraTop;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = s.bg;
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        drawHalftone(ctx, canvas.width, canvas.height);
        ctx.fillStyle = s.fg;
        ctx.font = `${s.fontSize}px ${s.font}`;
        ctx.textBaseline = 'top';
        if (s.ruby) {
          const rubyMap = new Map(s.ruby);
          let x = pad;
          const y = pad + extraTop;
          for (const ch of Array.from(s.text)) {
            ctx.font = `${s.fontSize}px ${s.font}`;
            const w = ctx.measureText(ch).width;
            ctx.fillText(ch, x, y);
            const rt = rubyMap.get(ch);
            if (rt) {
              ctx.font = `${Math.round(s.fontSize * 0.36)}px ${s.font}`;
              const rw = ctx.measureText(rt).width;
              ctx.fillText(rt, x + (w - rw) / 2, pad);
            }
            x += w;
          }
        } else {
          lines.forEach((line, idx) => {
            ctx.fillText(line, pad, pad + idx * Math.round(s.fontSize * 1.55));
          });
        }
      }
      return canvas.toDataURL('image/png');
    }, sample);

    const prepDataUrl = await page.evaluate(
      async ({ dataUrl, opts }) => {
        const img = new Image();
        img.src = dataUrl;
        await img.decode();
        const scale = opts.upscale ?? 1;
        const pad = opts.padding ?? 0;
        const contentW = Math.round(img.width * scale);
        const contentH = Math.round(img.height * scale);
        const outW = contentW + pad * 2;
        const outH = contentH + pad * 2;

        const canvas = document.createElement('canvas');
        canvas.width = outW;
        canvas.height = outH;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, outW, outH);
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, pad, pad, contentW, contentH);

        const imgData = ctx.getImageData(0, 0, outW, outH);
        const d = imgData.data;
        const contrast = opts.contrast ?? 1.25;
        let lumMid = 128;
        if (contrast !== 1) {
          let minLum = 255;
          let maxLum = 0;
          for (let i = 0; i < d.length; i += 4) {
            const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
            if (lum < minLum) minLum = lum;
            if (lum > maxLum) maxLum = lum;
          }
          if (maxLum - minLum >= 8) lumMid = (minLum + maxLum) / 2;
        }

        let gray = new Uint8Array(outW * outH);
        for (let p = 0, i = 0; p < gray.length; p += 1, i += 4) {
          let lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
          lum = (lum - lumMid) * contrast + 128;
          if (opts.invert) lum = 255 - lum;
          gray[p] = Math.max(0, Math.min(255, Math.round(lum)));
        }

        if (opts.denoise && outW >= 3 && outH >= 3) {
          const out = new Uint8Array(gray.length);
          const win = new Uint8Array(9);
          for (let y = 0; y < outH; y += 1) {
            for (let x = 0; x < outW; x += 1) {
              if (x === 0 || y === 0 || x === outW - 1 || y === outH - 1) {
                out[y * outW + x] = gray[y * outW + x];
                continue;
              }
              let k = 0;
              for (let dy = -1; dy <= 1; dy += 1) {
                for (let dx = -1; dx <= 1; dx += 1) {
                  win[k++] = gray[(y + dy) * outW + x + dx];
                }
              }
              win.sort();
              out[y * outW + x] = win[4];
            }
          }
          gray = out;
        }

        if (opts.adaptiveThreshold) {
          const radius = 23;
          const offset = 18;
          const stride = outW + 1;
          const integral = new Float64Array(stride * (outH + 1));
          for (let y = 0; y < outH; y += 1) {
            let rowSum = 0;
            for (let x = 0; x < outW; x += 1) {
              rowSum += gray[y * outW + x];
              integral[(y + 1) * stride + x + 1] = integral[y * stride + x + 1] + rowSum;
            }
          }
          const out = new Uint8Array(gray.length);
          for (let y = 0; y < outH; y += 1) {
            const y0 = Math.max(0, y - radius);
            const y1 = Math.min(outH - 1, y + radius);
            for (let x = 0; x < outW; x += 1) {
              const x0 = Math.max(0, x - radius);
              const x1 = Math.min(outW - 1, x + radius);
              const count = (x1 - x0 + 1) * (y1 - y0 + 1);
              const sum =
                integral[(y1 + 1) * stride + x1 + 1] -
                integral[y0 * stride + x1 + 1] -
                integral[(y1 + 1) * stride + x0] +
                integral[y0 * stride + x0];
              out[y * outW + x] = gray[y * outW + x] < sum / count - offset ? 0 : 255;
            }
          }
          gray = out;
        } else if (opts.threshold !== undefined) {
          for (let p = 0; p < gray.length; p += 1) {
            gray[p] = gray[p] >= opts.threshold ? 255 : 0;
          }
        }

        for (let y = 0; y < outH; y += 1) {
          const isYPad = pad > 0 && (y < pad || y >= outH - pad);
          for (let x = 0; x < outW; x += 1) {
            const p = y * outW + x;
            const i = p * 4;
            const v = isYPad || (pad > 0 && (x < pad || x >= outW - pad)) ? 255 : gray[p];
            d[i] = v;
            d[i + 1] = v;
            d[i + 2] = v;
            d[i + 3] = 255;
          }
        }
        ctx.putImageData(imgData, 0, 0);
        return canvas.toDataURL('image/png');
      },
      { dataUrl: rawDataUrl, opts: sample },
    );

    const rawBuf = Buffer.from(rawDataUrl.split(',')[1], 'base64');
    const prepBuf = Buffer.from(prepDataUrl.split(',')[1], 'base64');
    fs.writeFileSync(path.join(OUT_DIR, `${sample.id}.raw.png`), rawBuf);
    fs.writeFileSync(path.join(OUT_DIR, `${sample.id}.prep.png`), prepBuf);
    rendered.push({ ...sample, rawBuf, prepBuf });
  }

  await browser.close();
  return rendered;
}

function getDirSize(dir) {
  let bytes = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    bytes += entry.isDirectory() ? getDirSize(full) : fs.statSync(full).size;
  }
  return bytes;
}

async function main() {
  console.log('Generating 32 original synthetic Japanese & manga-style OCR samples...');
  const samples = await renderSyntheticSamples();
  const assetBytes = getDirSize(path.join(ROOT, 'apps', 'web', 'public', 'ocr'));

  const memStart = process.memoryUsage().rss;
  const initJpnStart = performance.now();
  const jpnWorker = await createWorker('jpn', 1, { langPath: LANG_DIR, gzip: true, cacheMethod: 'none' });
  await jpnWorker.setParameters({ tessedit_pageseg_mode: '6', preserve_interword_spaces: '0' });
  const initJpnMs = performance.now() - initJpnStart;

  const initVertStart = performance.now();
  const vertWorker = await createWorker('jpn_vert', 1, { langPath: LANG_DIR, gzip: true, cacheMethod: 'none' });
  await vertWorker.setParameters({ tessedit_pageseg_mode: '5', preserve_interword_spaces: '0' });
  const initVertMs = performance.now() - initVertStart;

  const results = [];
  let peakRss = process.memoryUsage().rss;
  let coldHorizMs = null;
  let coldVertMs = null;

  for (const s of samples) {
    const worker = s.orientation === 'vertical' ? vertWorker : jpnWorker;

    const rawT0 = performance.now();
    const rawOut = await worker.recognize(s.rawBuf);
    const rawMs = performance.now() - rawT0;
    if (s.orientation === 'horizontal' && coldHorizMs === null) coldHorizMs = rawMs;
    if (s.orientation === 'vertical' && coldVertMs === null) coldVertMs = rawMs;
    const rawText = cleanText(rawOut.data.text);
    const rawCer = cer(s.text, rawText);

    const prepT0 = performance.now();
    const prepOut = await worker.recognize(s.prepBuf);
    const prepMs = performance.now() - prepT0;
    const prepText = cleanText(prepOut.data.text);
    const prepCer = cer(s.text, prepText);

    const rss = process.memoryUsage().rss;
    if (rss > peakRss) peakRss = rss;

    results.push({
      id: s.id,
      category: s.category,
      orientation: s.orientation,
      expected: s.text,
      rawText,
      rawCer: Number(rawCer.toFixed(4)),
      rawConf: Number(rawOut.data.confidence.toFixed(1)),
      rawMs: Number(rawMs.toFixed(1)),
      prepText,
      prepCer: Number(prepCer.toFixed(4)),
      prepConf: Number(prepOut.data.confidence.toFixed(1)),
      prepMs: Number(prepMs.toFixed(1)),
    });
  }

  await jpnWorker.terminate();
  await vertWorker.terminate();

  const avg = (arr) => arr.reduce((a, b) => a + b, 0) / Math.max(1, arr.length);
  const byCat = {};
  for (const cat of [...new Set(results.map((r) => r.category))]) {
    const sub = results.filter((r) => r.category === cat);
    byCat[cat] = {
      count: sub.length,
      avgRawCer: Number(avg(sub.map((r) => r.rawCer)).toFixed(4)),
      avgPrepCer: Number(avg(sub.map((r) => r.prepCer)).toFixed(4)),
      avgRawMs: Number(avg(sub.map((r) => r.rawMs)).toFixed(1)),
      avgPrepMs: Number(avg(sub.map((r) => r.prepMs)).toFixed(1)),
    };
  }

  const horiz = results.filter((r) => r.orientation === 'horizontal');
  const vert = results.filter((r) => r.orientation === 'vertical');
  const mangaOnly = results.filter((r) => r.id.startsWith('mg-'));

  const summary = {
    sampleCount: results.length,
    engine: 'tesseract.js@7.0.0 (Node real WASM)',
    models: '4.0.0_best_int (jpn + jpn_vert)',
    totalOcrAssetsMB: Number((assetBytes / (1024 * 1024)).toFixed(2)),
    initJpnMs: Number(initJpnMs.toFixed(1)),
    initVertMs: Number(initVertMs.toFixed(1)),
    coldHorizRecognizeMs: Number((coldHorizMs ?? 0).toFixed(1)),
    coldVertRecognizeMs: Number((coldVertMs ?? 0).toFixed(1)),
    rssStartMB: Number((memStart / (1024 * 1024)).toFixed(1)),
    rssPeakMB: Number((peakRss / (1024 * 1024)).toFixed(1)),
    overallAvgRawCer: Number(avg(results.map((r) => r.rawCer)).toFixed(4)),
    overallAvgPrepCer: Number(avg(results.map((r) => r.prepCer)).toFixed(4)),
    mangaSubsetAvgRawCer: Number(avg(mangaOnly.map((r) => r.rawCer)).toFixed(4)),
    mangaSubsetAvgPrepCer: Number(avg(mangaOnly.map((r) => r.prepCer)).toFixed(4)),
    overallAvgRawMs: Number(avg(results.map((r) => r.rawMs)).toFixed(1)),
    overallAvgPrepMs: Number(avg(results.map((r) => r.prepMs)).toFixed(1)),
    horizontal: {
      count: horiz.length,
      avgRawCer: Number(avg(horiz.map((r) => r.rawCer)).toFixed(4)),
      avgPrepCer: Number(avg(horiz.map((r) => r.prepCer)).toFixed(4)),
    },
    vertical: {
      count: vert.length,
      avgRawCer: Number(avg(vert.map((r) => r.rawCer)).toFixed(4)),
      avgPrepCer: Number(avg(vert.map((r) => r.prepCer)).toFixed(4)),
    },
    byCategory: byCat,
    results,
  };

  fs.writeFileSync(
    path.join(OUT_DIR, 'benchmark-results.json'),
    `${JSON.stringify(summary, null, 2)}\n`,
    'utf8',
  );

  // Clean up temporary preprocessed PNGs so only raw fixtures stay in repo
  for (const s of samples) {
    fs.rmSync(path.join(OUT_DIR, `${s.id}.prep.png`), { force: true });
  }

  console.log('\n=== REAL TESSERACT.JS 32-SAMPLE OCR BENCHMARK (Phase 5.1) ===');
  console.log(`Assets: ${summary.totalOcrAssetsMB} MB | Init jpn: ${summary.initJpnMs} ms | Init jpn_vert: ${summary.initVertMs} ms`);
  console.log(`Cold recognize: jpn ${summary.coldHorizRecognizeMs} ms | jpn_vert ${summary.coldVertRecognizeMs} ms`);
  console.log(`RSS start: ${summary.rssStartMB} MB | peak: ${summary.rssPeakMB} MB`);
  console.log(`Overall CER raw: ${(summary.overallAvgRawCer * 100).toFixed(2)}% -> preprocessed: ${(summary.overallAvgPrepCer * 100).toFixed(2)}%`);
  console.log(`Manga subset (n=${mangaOnly.length}): raw ${(summary.mangaSubsetAvgRawCer * 100).toFixed(2)}% -> manga preset ${(summary.mangaSubsetAvgPrepCer * 100).toFixed(2)}%`);
  console.log(`Avg latency raw: ${summary.overallAvgRawMs} ms | prep: ${summary.overallAvgPrepMs} ms`);
  console.log('\nBy category:');
  for (const [cat, stats] of Object.entries(byCat)) {
    console.log(`  - ${cat.padEnd(20)}: raw ${(stats.avgRawCer * 100).toFixed(2)}% -> prep ${(stats.avgPrepCer * 100).toFixed(2)}% (${stats.avgPrepMs} ms)`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
