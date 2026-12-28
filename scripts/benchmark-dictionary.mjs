import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

// Benchmarks the real compiled dictionary (v1 JSON or v2 gzip + Bloom) using the workspace engine.
// Run after `pnpm run build:packages` and `pnpm run dict:build`.

const DICT_DIR = path.resolve('data/compiled');
if (!fs.existsSync(path.join(DICT_DIR, 'manifest.json'))) {
  console.error('data/compiled/manifest.json not found. Run dict:build first.');
  process.exit(1);
}

const { ShardedDictionaryEngine } = await import('../packages/dictionary/dist/index.js');

let shardsLoaded = 0;
let bytesRead = 0;
let peakRssBytes = process.memoryUsage().rss;
let peakHeapUsedBytes = process.memoryUsage().heapUsed;

function sampleMemory() {
  const m = process.memoryUsage();
  if (m.rss > peakRssBytes) peakRssBytes = m.rss;
  if (m.heapUsed > peakHeapUsedBytes) peakHeapUsedBytes = m.heapUsed;
}

const engine = new ShardedDictionaryEngine({
  loadJson: async (relPath) => {
    const full = path.join(DICT_DIR, relPath);
    const buf = await fs.promises.readFile(full);
    bytesRead += buf.byteLength;
    sampleMemory();
    return JSON.parse(buf.toString('utf8'));
  },
  loadBinary: async (relPath) => {
    const full = path.join(DICT_DIR, relPath);
    const buf = await fs.promises.readFile(full);
    if (relPath !== 'bloom.bin') shardsLoaded += 1;
    bytesRead += buf.byteLength;
    sampleMemory();
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  },
  maxVocabShards: 24,
  maxKanjiShards: 8,
});

const t0 = performance.now();
await engine.init();
const initMs = performance.now() - t0;
sampleMemory();

// Exact same 20 queries used in Phase 1 baseline benchmark
const queries = [
  '食べる',
  '食べませんでした',
  '諦める',
  '諦めてしまいました',
  '相変わらず',
  '明らか',
  '預ける',
  '預かる',
  '学校',
  '日本語',
  '美しくなかった',
  '行きました',
  '勉強している',
  '来る',
  'こなかった',
  '静か',
  '夜行',
  'わからない',
  '見ている',
  '存在しない言葉ですテスト',
];

const coldLatencies = [];
for (const q of queries) {
  const start = performance.now();
  await engine.lookup(q);
  coldLatencies.push(performance.now() - start);
  sampleMemory();
}

const warmLatencies = [];
for (let round = 0; round < 5; round++) {
  for (const q of queries) {
    const start = performance.now();
    await engine.lookup(q);
    warmLatencies.push(performance.now() - start);
    sampleMemory();
  }
}

function stats(arr) {
  const sorted = [...arr].sort((a, b) => a - b);
  const pick = (p) => sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
  return {
    p50: Number(pick(50).toFixed(3)),
    p95: Number(pick(95).toFixed(3)),
    max: Number(sorted[sorted.length - 1].toFixed(3)),
    avg: Number((arr.reduce((s, v) => s + v, 0) / arr.length).toFixed(3)),
  };
}

function dirSize(dirPath) {
  if (!fs.existsSync(dirPath)) return 0;
  let total = 0;
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    total += entry.isDirectory() ? dirSize(full) : fs.statSync(full).size;
  }
  return total;
}

const manifest = engine.getManifest();
const report = {
  measuredAt: new Date().toISOString(),
  schemaVersion: manifest?.schemaVersion,
  compression: manifest?.compression ?? 'none',
  dictionaryMode: manifest?.mode,
  counts: manifest?.counts,
  initMs: Number(initMs.toFixed(3)),
  shardsLoadedTotal: shardsLoaded,
  bytesReadTotal: bytesRead,
  coldLookupMs: stats(coldLatencies),
  warmLookupMs: stats(warmLatencies),
  peakRssBytes,
  peakHeapUsedBytes,
  engineStats: engine.getStats(),
  compiledDictionaryBytes: dirSize(DICT_DIR),
  extensionBuildBytes: dirSize(path.resolve('apps/extension/.output/chrome-mv3')),
  webBuildBytes: dirSize(path.resolve('apps/web/dist')),
};

console.log(JSON.stringify(report, null, 2));
