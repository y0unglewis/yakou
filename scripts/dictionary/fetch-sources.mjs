import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const RAW_DIR = path.resolve('data/raw');
const LOCK_PATH = path.resolve('data/sources.lock.json');
const FORCE = process.argv.includes('--force');

const SOURCES = [
  {
    id: 'jmdict-e',
    dest: 'JMdict_e.gz',
    url: 'https://www.edrdg.org/pub/Nihongo/JMdict_e.gz',
    license: 'CC-BY-SA-4.0',
    licenseUrl: 'https://www.edrdg.org/edrdg/licence.html',
    attribution: 'James William BREEN and the Electronic Dictionary Research and Development Group (EDRDG)',
    scope: 'Japanese headwords, kana readings, English glosses, parts of speech, priority flags',
  },
  {
    id: 'kanjidic2',
    dest: 'kanjidic2.xml.gz',
    url: 'https://www.edrdg.org/pub/Nihongo/kanjidic2.xml.gz',
    license: 'CC-BY-SA-4.0',
    licenseUrl: 'https://www.edrdg.org/edrdg/licence.html',
    attribution: 'James William BREEN and the Electronic Dictionary Research and Development Group (EDRDG)',
    scope: 'Kanji on/kun readings, English meanings, stroke counts, school grades, newspaper frequency',
  },
  {
    id: 'unihan',
    dest: 'Unihan.zip',
    url: 'https://www.unicode.org/Public/UCD/latest/ucd/Unihan.zip',
    license: 'Unicode-3.0',
    licenseUrl: 'https://www.unicode.org/license.txt',
    attribution: 'Unicode Consortium — Unicode Han Database (Unihan)',
    scope: 'kVietnamese Sino-Vietnamese (âm Hán Việt) kanji readings',
  },
  {
    id: 'openjlpt-meta',
    dest: 'openjlpt/meta.json',
    url: 'https://raw.githubusercontent.com/evanclan/OpenJLPT/main/data/json/meta.json',
    license: 'CC-BY-SA-4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
    attribution: 'OpenJLPT (Evan Clan), Jonathan Waller / Tanos, EDRDG',
    scope: 'Upstream build metadata for OpenJLPT vocab snapshots',
  },
  ...['n5', 'n4', 'n3', 'n2', 'n1'].map((lvl) => ({
    id: `openjlpt-${lvl}`,
    dest: `openjlpt/${lvl}.json`,
    url: `https://raw.githubusercontent.com/evanclan/OpenJLPT/main/data/json/vocab/${lvl}.json`,
    license: 'CC-BY-SA-4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
    attribution: 'OpenJLPT (Evan Clan), Jonathan Waller / Tanos, EDRDG',
    scope: `Community-approximated JLPT ${lvl.toUpperCase()} vocabulary classification (jmdict_id mapping)`,
  })),
  {
    id: 'jvd-n3-seed',
    dest: 'jvd/ai-reviewed-seed.tsv',
    url: 'https://raw.githubusercontent.com/y0unglewis/japanese-vocabulary-database/main/prototypes/n3/ai-reviewed-seed.tsv',
    license: 'Pending owner license selection (owner repository); AI-reviewed draft seed',
    licenseUrl: 'https://github.com/y0unglewis/japanese-vocabulary-database',
    attribution: 'y0unglewis/japanese-vocabulary-database (AI-reviewed N3 prototype seed)',
    scope: '50 N3 Vietnamese meanings, usage notes, and original example triples',
  },
  {
    id: 'jvd-n3-sense-review',
    dest: 'jvd/sense-review.tsv',
    url: 'https://raw.githubusercontent.com/y0unglewis/japanese-vocabulary-database/main/prototypes/n3/sense-review.tsv',
    license: 'Pending owner license selection (owner repository); AI-reviewed draft seed',
    licenseUrl: 'https://github.com/y0unglewis/japanese-vocabulary-database',
    attribution: 'y0unglewis/japanese-vocabulary-database',
    scope: 'JMdict entry ID & sense ordinal bindings for the 50 N3 seed rows',
  },
  {
    id: 'joyo-kanji-shinjitai',
    dest: 'joyo-kanji.json',
    url: 'https://raw.githubusercontent.com/new-village/joyo-kanji/main/joyokanji/config/kanji.json',
    license: 'Apache-2.0',
    licenseUrl: 'https://github.com/new-village/joyo-kanji/blob/main/LICENSE',
    attribution: 'new-village/joyo-kanji (derived from Agency for Cultural Affairs Jōyō Kanji table)',
    scope: 'Shinjitai-Kyūjitai kanji variant mapping for Sino-Vietnamese fallback resolution',
  },
  ...Array.from({ length: 29 }, (_, idx) => {
    const num = String(idx + 1).padStart(2, '0');
    const pin = 'dcd9aaaa248e179e4b6bb3d462bf961bdd979585';
    return {
      id: `jvd-pr4-n3-batch-${num}`,
      dest: `jvd-pr4/batch-${num}.tsv`,
      url: `https://raw.githubusercontent.com/y0unglewis/japanese-vocabulary-database/${pin}/enrichment/n3/batch-${num}.tsv`,
      license: 'CC-BY-SA-4.0 (glosses/examples per PR #4 NOTICE.md; open draft, repo code license pending)',
      licenseUrl: 'https://github.com/y0unglewis/japanese-vocabulary-database/pull/4',
      attribution: 'y0unglewis/japanese-vocabulary-database PR #4 (N3 Beta.4 AI-generated draft)',
      scope: `N3 enrichment batch ${num} (excludes *.held.tsv and any Irodori/textbook files)`,
    };
  }),
];

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

async function fetchOne(source) {
  const destPath = path.join(RAW_DIR, source.dest);
  fs.mkdirSync(path.dirname(destPath), { recursive: true });

  if (!FORCE && fs.existsSync(destPath)) {
    const existing = fs.readFileSync(destPath);
    console.log(`[skip] ${source.id} (${existing.length.toLocaleString()} bytes cached)`);
    return {
      ...source,
      bytes: existing.length,
      sha256: sha256(existing),
      cached: true,
    };
  }

  console.log(`[fetch] ${source.id} <- ${source.url}`);
  const res = await fetch(source.url, {
    headers: { 'User-Agent': 'yakou-dictionary-builder/0.1.0' },
  });
  if (!res.ok) {
    throw new Error(`Failed to fetch ${source.id}: HTTP ${res.status} ${res.statusText}`);
  }
  const arrayBuf = await res.arrayBuffer();
  const buf = Buffer.from(arrayBuf);
  fs.writeFileSync(destPath, buf);

  return {
    ...source,
    bytes: buf.length,
    sha256: sha256(buf),
    lastModified: res.headers.get('last-modified') ?? null,
    fetchedAt: new Date().toISOString(),
    cached: false,
  };
}

async function main() {
  fs.mkdirSync(RAW_DIR, { recursive: true });
  const records = [];
  for (const source of SOURCES) {
    const rec = await fetchOne(source);
    records.push(rec);
  }

  const lock = {
    schemaVersion: 1,
    updatedAt: new Date().toISOString(),
    sources: records.map(({ cached: _cached, ...rest }) => rest),
  };

  fs.mkdirSync(path.dirname(LOCK_PATH), { recursive: true });
  fs.writeFileSync(LOCK_PATH, JSON.stringify(lock, null, 2) + '\n', 'utf8');
  console.log(`Updated ${path.relative(process.cwd(), LOCK_PATH)} with ${records.length} sources.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
