import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { strToU8, zipSync } from 'fflate';

const DICT_DIR = path.resolve('data/compiled');
const WEB_ASSETS_DIR = path.resolve('apps/web/dist/assets');

const { ShardedDictionaryEngine } = await import('../packages/dictionary/dist/index.js');
const { ChapterTokenizer, parseEpubArchive, parsePlainTextDocument } = await import(
  '../packages/reader-engine/dist/index.js'
);

// Build synthetic original ~500 KB Japanese document (public-domain-safe filler sentences)
const sampleSentences = [
  '静かな夜に夜行列車が出発した。',
  '窓の外に広がる街の灯りを眺めていた。',
  '留学を諦めるつもりはないと強く思った。',
  '毎朝七時に起きて温かいお茶を飲みます。',
  '図書館の隅で古い本を読み続けた。',
];
const lines = [];
for (let ch = 1; ch <= 12; ch++) {
  lines.push(`第${ch}章 旅の記録`);
  for (let p = 0; p < 180; p++) {
    lines.push(sampleSentences[(ch + p) % sampleSentences.length]);
  }
}
const largeTxt = lines.join('\n');
const txtBytes = Buffer.byteLength(largeTxt, 'utf8');

const memBeforeTxt = process.memoryUsage().heapUsed;
const tTxt0 = performance.now();
const parsedTxt = parsePlainTextDocument({
  title: 'Synthetic Large JP Book',
  text: largeTxt,
  format: 'txt',
});
const txtImportMs = Number((performance.now() - tTxt0).toFixed(2));
const memAfterTxt = process.memoryUsage().heapUsed;

// Build synthetic 12-chapter Japanese EPUB
const epubFiles = {
  mimetype: strToU8('application/epub+zip'),
  'META-INF/container.xml': strToU8(
    '<?xml version="1.0"?><container version="1.0"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
  ),
};
const manifestItems = [];
const spineItems = [];
for (let ch = 0; ch < parsedTxt.chapters.length; ch++) {
  const c = parsedTxt.chapters[ch];
  const body = c.paragraphs.map((p) => `<p>${p.text}</p>`).join('');
  epubFiles[`OEBPS/ch${ch}.xhtml`] = strToU8(`<html><body><h1>${c.title}</h1>${body}</body></html>`);
  manifestItems.push(`<item id="c${ch}" href="ch${ch}.xhtml" media-type="application/xhtml+xml"/>`);
  spineItems.push(`<itemref idref="c${ch}"/>`);
}
epubFiles['OEBPS/content.opf'] = strToU8(
  `<package version="3.0"><metadata><title>Synthetic EPUB</title></metadata><manifest>${manifestItems.join('')}</manifest><spine>${spineItems.join('')}</spine></package>`,
);
const epubBytes = zipSync(epubFiles);
const tEpub0 = performance.now();
const parsedEpub = parseEpubArchive(epubBytes);
const epubImportMs = Number((performance.now() - tEpub0).toFixed(2));

// Real v2 compiled dictionary benchmark for incremental chapter tokenization & lookup
const dict = new ShardedDictionaryEngine({
  loadJson: async (rel) => JSON.parse(fs.readFileSync(path.join(DICT_DIR, rel), 'utf8')),
  loadBinary: async (rel) => new Uint8Array(fs.readFileSync(path.join(DICT_DIR, rel))),
  maxVocabShards: 24,
  maxKanjiShards: 8,
});
const tInit0 = performance.now();
await dict.init();
const dictInitMs = Number((performance.now() - tInit0).toFixed(2));

const tokenizer = new ChapterTokenizer(dict);
const firstChapter = parsedTxt.chapters[0];
const tTok0 = performance.now();
await tokenizer.tokenizeChapterIncremental(firstChapter, { chunkSize: 16 });
const chapterTokenizeMs = Number((performance.now() - tTok0).toFixed(2));

const tColdLookup0 = performance.now();
await dict.lookup('諦めてしまいました', { limit: 5 });
const coldLookupMs = Number((performance.now() - tColdLookup0).toFixed(2));

const tWarmLookup0 = performance.now();
await dict.lookup('諦めてしまいました', { limit: 5 });
const warmLookupMs = Number((performance.now() - tWarmLookup0).toFixed(2));

const memEnd = process.memoryUsage().heapUsed;

let bundleChunks = [];
if (fs.existsSync(WEB_ASSETS_DIR)) {
  bundleChunks = fs
    .readdirSync(WEB_ASSETS_DIR)
    .filter((f) => f.endsWith('.js') || f.endsWith('.css'))
    .map((f) => ({
      file: f,
      sizeKb: Number((fs.statSync(path.join(WEB_ASSETS_DIR, f)).size / 1024).toFixed(2)),
    }))
    .sort((a, b) => b.sizeKb - a.sizeKb);
}

console.log(
  JSON.stringify(
    {
      txtBytes,
      txtChapters: parsedTxt.document.chapterCount,
      txtImportMs,
      epubCompressedBytes: epubBytes.byteLength,
      epubChapters: parsedEpub.document.chapterCount,
      epubImportMs,
      dictInitMs,
      chapter1Paragraphs: firstChapter.paragraphs.length,
      chapter1TokenizeMs: chapterTokenizeMs,
      coldLookupMs,
      warmLookupMs,
      heapDeltaTxtMb: Number(((memAfterTxt - memBeforeTxt) / (1024 * 1024)).toFixed(2)),
      heapDeltaTotalMb: Number(((memEnd - memBeforeTxt) / (1024 * 1024)).toFixed(2)),
      webBundleChunks: bundleChunks,
    },
    null,
    2,
  ),
);
