import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { XMLParser } from 'fast-xml-parser';
import { unzipSync } from 'fflate';

const VOCAB_SHARD_COUNT = 64;
const KANJI_SHARD_COUNT = 16;

const RAW_DIR = path.resolve('data/raw');
const COMPILED_DIR = path.resolve('data/compiled');
const SEED_PATH = path.resolve('data/seed/seed-pack.json');
const EXT_DICT_DIR = path.resolve('apps/extension/public/dictionary');
const WEB_DICT_DIR = path.resolve('apps/web/public/dictionary');

const SEED_ONLY = process.argv.includes('--seed-only');
const WRITE_SEED = process.argv.includes('--write-seed');

const JLPT_ORDER = ['N5', 'N4', 'N3', 'N2', 'N1'];
const KANJI_RE = /[\u3400-\u4dbf\u4e00-\u9faf\uf900-\ufaff々]/g;

// Deterministic FNV-1a hash over UTF-8 bytes — must match packages/dictionary/src/hash.ts
const utf8Encoder = new TextEncoder();
function fnv1a32(input) {
  const bytes = utf8Encoder.encode(input);
  let hash = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    hash ^= bytes[i];
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function normalizeLookupKey(raw) {
  return raw
    .normalize('NFKC')
    .trim()
    .replace(/[\u30a1-\u30f6]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0x60))
    .replace(/\s+/g, '');
}

function getVocabShardIndex(key) {
  return fnv1a32(normalizeLookupKey(key)) % VOCAB_SHARD_COUNT;
}

function getKanjiShardIndex(char) {
  const cp = char.codePointAt(0) ?? 0;
  return cp % KANJI_SHARD_COUNT;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function asArray(val) {
  if (val == null) return [];
  return Array.isArray(val) ? val : [val];
}

function textOf(val) {
  if (val == null) return '';
  if (typeof val === 'string' || typeof val === 'number') return String(val);
  if (typeof val === 'object' && '#text' in val) return String(val['#text'] ?? '');
  return '';
}

function extractKanjiChars(text) {
  const matches = text.match(KANJI_RE);
  return matches ? [...new Set(matches)] : [];
}

function parseTsv(content) {
  const lines = content.replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.length > 0);
  if (lines.length === 0) return [];
  const headers = lines[0].split('\t');
  return lines.slice(1).map((line) => {
    const cols = line.split('\t');
    const row = {};
    for (let i = 0; i < headers.length; i++) {
      row[headers[i]] = cols[i] ?? '';
    }
    return row;
  });
}

// Map JMdict raw POS descriptions or entity names to concise stable POS codes
const POS_MAP = new Map([
  ['noun (common) (futsuumeishi)', 'n'],
  ['adverbial noun (fukushitekimeishi)', 'n-adv'],
  ['noun, used as a suffix', 'n-suf'],
  ['noun, used as a prefix', 'n-pref'],
  ['noun (temporal) (jisoumeishi)', 'n-t'],
  ['noun or participle which takes the aux. verb suru', 'vs'],
  ['suru verb - included', 'vs-i'],
  ['suru verb - special class', 'vs-s'],
  ['Ichidan verb', 'v1'],
  ['Ichidan verb - kureru special class', 'v1-s'],
  ['Kuru verb - special class', 'vk'],
  ["Godan verb with 'u' ending", 'v5u'],
  ["Godan verb with 'u' ending (special class)", 'v5u-s'],
  ["Godan verb with 'tsu' ending", 'v5t'],
  ["Godan verb with 'ru' ending", 'v5r'],
  ["Godan verb with 'ru' ending (irregular verb)", 'v5r-i'],
  ["Godan verb with 'ku' ending", 'v5k'],
  ['Godan verb - Iku/Yuku special class', 'v5k-s'],
  ["Godan verb with 'gu' ending", 'v5g'],
  ["Godan verb with 'su' ending", 'v5s'],
  ["Godan verb with 'bu' ending", 'v5b'],
  ["Godan verb with 'mu' ending", 'v5m'],
  ["Godan verb with 'nu' ending", 'v5n'],
  ['Godan verb - -aru special class', 'v5aru'],
  ['transitive verb', 'vt'],
  ['intransitive verb', 'vi'],
  ['adjective (keiyoushi)', 'adj-i'],
  ['adjective (keiyoushi) - yoi/ii class', 'adj-ix'],
  ['adjectival nouns or quasi-adjectives (keiyodoshi)', 'adj-na'],
  ["nouns which may take the genitive case particle 'no'", 'adj-no'],
  ['pre-noun adjectival (rentaishi)', 'adj-pn'],
  ['adverb (fukushi)', 'adv'],
  ["adverb taking the 'to' particle", 'adv-to'],
  ['conjunction', 'conj'],
  ['interjection (kandoushi)', 'int'],
  ['particle', 'prt'],
  ['pronoun', 'pn'],
  ['numeric', 'num'],
  ['counter', 'ctr'],
  ['expressions (phrases, clauses, etc.)', 'exp'],
  ['prefix', 'pref'],
  ['suffix', 'suf'],
  ['auxiliary verb', 'aux-v'],
  ['auxiliary adjective', 'aux-adj'],
  ['auxiliary', 'aux'],
  ['copula', 'cop'],
]);

function normalizePosTag(rawTag) {
  const trimmed = rawTag.trim();
  if (POS_MAP.has(trimmed)) return POS_MAP.get(trimmed);
  if (/^(v1|v5|vk|vs|adj-|adv|n|vt|vi|prt|conj|int|pn|exp|ctr|num|pref|suf|aux|cop)/.test(trimmed)) {
    return trimmed;
  }
  return trimmed;
}

function loadJvdSeed() {
  const seedTsvPath = path.join(RAW_DIR, 'jvd/ai-reviewed-seed.tsv');
  const reviewTsvPath = path.join(RAW_DIR, 'jvd/sense-review.tsv');
  if (!fs.existsSync(seedTsvPath) || !fs.existsSync(reviewTsvPath)) {
    return { byEntryId: new Map(), byExprReading: new Map(), totalRows: 0, matchedBindings: 0 };
  }
  const seedRows = parseTsv(fs.readFileSync(seedTsvPath, 'utf8'));
  const reviewRows = parseTsv(fs.readFileSync(reviewTsvPath, 'utf8'));

  const reviewBySourceRow = new Map();
  for (const r of reviewRows) {
    if (r.SourceRow && r.Entry) {
      reviewBySourceRow.set(r.SourceRow.trim(), {
        entryId: r.Entry.trim(),
        senseOrdinal: Number(r.Sense || '1'),
      });
    }
  }

  const byEntryId = new Map();
  const byExprReading = new Map();
  let matchedBindings = 0;

  for (const row of seedRows) {
    const sourceRow = (row.SourceRow || '').trim();
    const binding = reviewBySourceRow.get(sourceRow);
    const viMeanings = (row.Vietnamese || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const enMeanings = (row.English || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    const rec = {
      sourceRow,
      expression: (row.Expression || '').trim(),
      reading: (row.Reading || '').trim(),
      pos: (row.POS || '').trim(),
      verbGroup: (row.VerbGroup || '').trim() || undefined,
      transitivity: (row.Transitivity || '').trim() || undefined,
      english: enMeanings,
      vietnamese: viMeanings,
      usage: (row.Usage || '').trim() || undefined,
      contextCue: (row.ContextCue || '').trim() || undefined,
      exampleJa: (row.ExampleJA || '').trim() || undefined,
      exampleEn: (row.ExampleEN || '').trim() || undefined,
      exampleVi: (row.ExampleVI || '').trim() || undefined,
      entryId: binding?.entryId,
      senseOrdinal: binding?.senseOrdinal,
      provenance: `japanese-vocabulary-database:${sourceRow}`,
    };

    if (binding?.entryId) {
      matchedBindings += 1;
      const list = byEntryId.get(binding.entryId) ?? [];
      list.push(rec);
      byEntryId.set(binding.entryId, list);
    }
    const key = `${rec.expression}|${rec.reading}`;
    byExprReading.set(key, rec);
  }

  return { byEntryId, byExprReading, totalRows: seedRows.length, matchedBindings };
}

function loadOpenJlpt() {
  const byJmdictId = new Map();
  const stats = {
    rawByLevel: {},
    uniqueJmdictIds: 0,
    multiLevelOverlaps: 0,
    missingJmdictId: 0,
  };

  for (const level of JLPT_ORDER) {
    const filePath = path.join(RAW_DIR, 'openjlpt', `${level.toLowerCase()}.json`);
    if (!fs.existsSync(filePath)) continue;
    const rows = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    stats.rawByLevel[level] = Array.isArray(rows) ? rows.length : 0;

    for (const row of asArray(rows)) {
      const id = row.jmdict_id != null ? String(row.jmdict_id) : '';
      if (!id) {
        stats.missingJmdictId += 1;
        continue;
      }
      if (!byJmdictId.has(id)) {
        byJmdictId.set(id, { level, allLevels: [level] });
      } else {
        const existing = byJmdictId.get(id);
        if (!existing.allLevels.includes(level)) {
          existing.allLevels.push(level);
          stats.multiLevelOverlaps += 1;
        }
      }
    }
  }
  stats.uniqueJmdictIds = byJmdictId.size;
  return { byJmdictId, stats };
}

function parseUnihanReadings() {
  const zipPath = path.join(RAW_DIR, 'Unihan.zip');
  if (!fs.existsSync(zipPath)) return { kVietnamese: new Map(), count: 0 };
  const zipBytes = fs.readFileSync(zipPath);
  const files = unzipSync(new Uint8Array(zipBytes), {
    filter: (file) => file.name.endsWith('Unihan_Readings.txt'),
  });
  const targetName = Object.keys(files)[0];
  if (!targetName) return { kVietnamese: new Map(), count: 0 };
  const text = new TextDecoder('utf-8').decode(files[targetName]);

  const kVietnamese = new Map();
  for (const line of text.split(/\r?\n/)) {
    if (!line || line.startsWith('#')) continue;
    const tab1 = line.indexOf('\t');
    if (tab1 === -1) continue;
    const tab2 = line.indexOf('\t', tab1 + 1);
    if (tab2 === -1) continue;
    const field = line.slice(tab1 + 1, tab2);
    if (field !== 'kVietnamese') continue;
    const codePointHex = line.slice(0, tab1).replace(/^U\+/i, '');
    const cp = parseInt(codePointHex, 16);
    if (!Number.isFinite(cp)) continue;
    const ch = String.fromCodePoint(cp);
    const readings = line
      .slice(tab2 + 1)
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    if (readings.length > 0) {
      kVietnamese.set(ch, readings);
    }
  }

  return { kVietnamese, count: kVietnamese.size };
}

function parseKanjidic2(kVietnameseMap) {
  const gzPath = path.join(RAW_DIR, 'kanjidic2.xml.gz');
  const xml = zlib.gunzipSync(fs.readFileSync(gzPath)).toString('utf8');
  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '@_',
    isArray: (name) => ['character', 'reading', 'meaning', 'rmgroup'].includes(name),
    parseTagValue: false,
    trimValues: true,
    processEntities: true,
  });
  const parsed = parser.parse(xml);
  const characters = asArray(parsed?.kanjidic2?.character);

  const kanjiEntries = {};
  let withSinoVi = 0;

  for (const chObj of characters) {
    const literal = textOf(chObj.literal);
    if (!literal) continue;

    const misc = chObj.misc ?? {};
    const strokeRaw = asArray(misc.stroke_count)[0];
    const strokeCount = strokeRaw != null ? Number(textOf(strokeRaw)) : undefined;
    const grade = misc.grade != null ? Number(textOf(misc.grade)) : undefined;
    const frequency = misc.freq != null ? Number(textOf(misc.freq)) : undefined;

    const onReadings = [];
    const kunReadings = [];
    const meaningsEn = [];

    for (const group of asArray(chObj.reading_meaning?.rmgroup)) {
      for (const r of asArray(group.reading)) {
        const type = r['@_r_type'];
        const val = textOf(r);
        if (!val) continue;
        if (type === 'ja_on') onReadings.push(val);
        else if (type === 'ja_kun') kunReadings.push(val);
      }
      for (const m of asArray(group.meaning)) {
        if (typeof m === 'string') {
          if (m.trim()) meaningsEn.push(m.trim());
        } else if (m && !m['@_m_lang']) {
          const val = textOf(m);
          if (val) meaningsEn.push(val);
        }
      }
    }

    const sinoVi = kVietnameseMap.get(literal) ?? [];
    if (sinoVi.length > 0) withSinoVi += 1;

    kanjiEntries[literal] = {
      character: literal,
      sinoVi,
      onReadings,
      kunReadings,
      meaningsEn,
      ...(Number.isFinite(strokeCount) ? { strokeCount } : {}),
      ...(Number.isFinite(grade) ? { grade } : {}),
      ...(Number.isFinite(frequency) ? { frequency } : {}),
    };
  }

  return {
    kanjiEntries,
    stats: {
      totalKanji: Object.keys(kanjiEntries).length,
      withSinoVi,
      unihanKVietnameseEntries: kVietnameseMap.size,
    },
  };
}

function parseJMdict(openJlpt, jvdSeed) {
  const gzPath = path.join(RAW_DIR, 'JMdict_e.gz');
  const xml = zlib.gunzipSync(fs.readFileSync(gzPath)).toString('utf8');

  // Extract entity definitions from DOCTYPE so we get clean short POS codes directly (e.g., &v1; -> v1)
  const doctypeMatch = xml.match(/<!DOCTYPE\s+JMdict\s*\[([\s\S]*?)\]>/);
  const entityToShortPos = new Map();
  if (doctypeMatch) {
    const entityRe = /<!ENTITY\s+([a-zA-Z0-9_-]+)\s+"([^"]*)">/g;
    let m;
    while ((m = entityRe.exec(doctypeMatch[1])) !== null) {
      entityToShortPos.set(m[1], m[2]);
    }
  }

  // Parse entries in chunks without expanding huge full-file DOM
  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '@_',
    isArray: (name) =>
      ['k_ele', 'r_ele', 'ke_pri', 're_pri', 'sense', 'pos', 'gloss', 'misc', 'stagk', 'stagr'].includes(name),
    parseTagValue: false,
    trimValues: true,
    processEntities: false,
  });

  const vocabEntries = [];
  const stats = {
    jmdictEntriesScanned: 0,
    admittedEntries: 0,
    admittedByReason: {
      priority: 0,
      openJlpt: 0,
      jvdSeed: 0,
    },
    withViMeanings: 0,
    withoutViMeanings: 0,
    withEnMeanings: 0,
    jlptBreakdown: { N5: 0, N4: 0, N3: 0, N2: 0, N1: 0, unclassified: 0 },
    posCounts: {},
    jvdSeedMatched: 0,
    duplicatesSkipped: 0,
  };

  const seenIds = new Set();
  const entryRe = /<entry>([\s\S]*?)<\/entry>/g;
  let match;

  // Decode standard XML entities and resolve POS entity names to short codes
  const decodeGloss = (s) =>
    s
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'");

  while ((match = entryRe.exec(xml)) !== null) {
    stats.jmdictEntriesScanned += 1;
    const rawEntry = match[0];

    const entSeqMatch = rawEntry.match(/<ent_seq>(\d+)<\/ent_seq>/);
    const entSeq = entSeqMatch ? entSeqMatch[1] : '';
    if (!entSeq) continue;

    const jlptInfo = openJlpt.byJmdictId.get(entSeq);
    const seedRecs = jvdSeed.byEntryId.get(entSeq);
    const hasPri = rawEntry.includes('<ke_pri>') || rawEntry.includes('<re_pri>');

    if (!hasPri && !jlptInfo && !seedRecs) continue;

    if (seenIds.has(entSeq)) {
      stats.duplicatesSkipped += 1;
      continue;
    }
    seenIds.add(entSeq);

    // Track admission reason
    if (seedRecs) stats.admittedByReason.jvdSeed += 1;
    else if (jlptInfo) stats.admittedByReason.openJlpt += 1;
    else if (hasPri) stats.admittedByReason.priority += 1;

    const parsedEntry = parser.parse(rawEntry).entry;
    if (!parsedEntry) continue;

    const kEles = asArray(parsedEntry.k_ele);
    const rEles = asArray(parsedEntry.r_ele);

    const headwords = kEles.map((k) => decodeGloss(textOf(k.keb))).filter(Boolean);
    const readings = rEles.map((r) => decodeGloss(textOf(r.reb))).filter(Boolean);
    const primaryHeadword = headwords[0] ?? readings[0] ?? '';
    const primaryReading = readings[0] ?? primaryHeadword;
    if (!primaryHeadword) continue;

    const isCommon =
      kEles.some((k) => asArray(k.ke_pri).some((p) => /^(news1|ichi1|spec1|spec2|gai1|nf0[1-9]|nf1[0-9]|nf20)$/.test(textOf(p)))) ||
      rEles.some((r) => asArray(r.re_pri).some((p) => /^(news1|ichi1|spec1|spec2|gai1|nf0[1-9]|nf1[0-9]|nf20)$/.test(textOf(p))));

    const rawSenses = asArray(parsedEntry.sense);
    const senses = [];
    const entryPosSet = new Set();
    let prevPos = [];
    let hasVi = false;
    let hasEn = false;

    for (let sIdx = 0; sIdx < rawSenses.length; sIdx++) {
      const s = rawSenses[sIdx];
      const senseNum = sIdx + 1;

      // Resolve POS entities (e.g. "&v1;" -> "v1")
      const rawPos = asArray(s.pos)
        .map((p) => textOf(p).trim())
        .filter(Boolean)
        .map((p) => {
          const entMatch = p.match(/^&([a-zA-Z0-9_-]+);$/);
          if (entMatch) return entMatch[1];
          return normalizePosTag(p);
        });

      const pos = rawPos.length > 0 ? rawPos : prevPos;
      if (rawPos.length > 0) prevPos = rawPos;
      for (const p of pos) entryPosSet.add(p);

      const enGlosses = asArray(s.gloss)
        .filter((g) => typeof g === 'string' || !g['@_xml:lang'] || g['@_xml:lang'] === 'eng')
        .map((g) => decodeGloss(textOf(g)))
        .filter(Boolean);

      if (enGlosses.length > 0) hasEn = true;

      // Match JVD Vietnamese seed strictly by entryId + sense ordinal (never fabricate!)
      const matchedSeed = seedRecs?.find((rec) => rec.senseOrdinal === senseNum);
      let meaningsVi = [];
      let viStatus = 'unavailable';
      let viProvenance;
      let usageNote;
      let exampleJa;
      let exampleEn;
      let exampleVi;

      if (matchedSeed && matchedSeed.vietnamese.length > 0) {
        meaningsVi = matchedSeed.vietnamese;
        viStatus = 'ai-reviewed';
        viProvenance = matchedSeed.provenance;
        usageNote = matchedSeed.usage;
        exampleJa = matchedSeed.exampleJa;
        exampleEn = matchedSeed.exampleEn;
        exampleVi = matchedSeed.exampleVi;
        hasVi = true;
        stats.jvdSeedMatched += 1;
      }

      if (enGlosses.length > 0 || meaningsVi.length > 0) {
        senses.push({
          senseNumber: senseNum,
          pos,
          meaningsEn: enGlosses,
          meaningsVi,
          viStatus,
          ...(viProvenance ? { viProvenance } : {}),
          ...(usageNote ? { usageNote } : {}),
          ...(exampleJa ? { example: { ja: exampleJa, en: exampleEn ?? '', vi: exampleVi ?? '' } } : {}),
        });
      }
    }

    if (senses.length === 0) continue;

    // Attach JLPT level; seed entries are N3 estimates if unclassified by OpenJLPT
    const jlptLevel = jlptInfo?.level ?? (seedRecs ? 'N3' : undefined);
    if (jlptLevel) stats.jlptBreakdown[jlptLevel] += 1;
    else stats.jlptBreakdown.unclassified += 1;

    if (hasVi) stats.withViMeanings += 1;
    else stats.withoutViMeanings += 1;
    if (hasEn) stats.withEnMeanings += 1;

    const posList = [...entryPosSet];
    for (const p of posList) {
      stats.posCounts[p] = (stats.posCounts[p] ?? 0) + 1;
    }

    const sources = ['JMdict_e'];
    if (jlptInfo) sources.push('OpenJLPT');
    if (hasVi) sources.push('japanese-vocabulary-database');

    vocabEntries.push({
      id: `jm:${entSeq}`,
      headword: primaryHeadword,
      reading: primaryReading,
      altHeadwords: headwords.slice(1, 5),
      altReadings: readings.slice(1, 5),
      kanji: extractKanjiChars(headwords.join('')),
      pos: posList,
      ...(jlptLevel ? { jlptLevel } : {}),
      isCommon,
      senses,
      sources,
    });
    stats.admittedEntries += 1;
  }

  return { vocabEntries, stats, posDescriptions: Object.fromEntries(entityToShortPos) };
}

function writeShardedOutput(vocabEntries, kanjiEntries, manifestMeta, auditReport) {
  // Clean compiled output
  fs.rmSync(COMPILED_DIR, { recursive: true, force: true });
  const vocabDir = path.join(COMPILED_DIR, 'vocab');
  const kanjiDir = path.join(COMPILED_DIR, 'kanji');
  fs.mkdirSync(vocabDir, { recursive: true });
  fs.mkdirSync(kanjiDir, { recursive: true });

  // Initialize shards
  const vocabShards = Array.from({ length: VOCAB_SHARD_COUNT }, () => ({
    keys: {},
    entries: {},
  }));

  for (const entry of vocabEntries) {
    const keys = new Set([entry.headword, entry.reading, ...entry.altHeadwords, ...entry.altReadings]);
    for (const rawKey of keys) {
      const norm = normalizeLookupKey(rawKey);
      if (!norm) continue;
      const shardIdx = getVocabShardIndex(norm);
      const shard = vocabShards[shardIdx];
      shard.entries[entry.id] = entry;
      const bucket = shard.keys[norm] ?? [];
      if (!bucket.includes(entry.id)) {
        bucket.push(entry.id);
        shard.keys[norm] = bucket;
      }
    }
  }

  for (let i = 0; i < VOCAB_SHARD_COUNT; i++) {
    fs.writeFileSync(path.join(vocabDir, `shard-${pad2(i)}.json`), JSON.stringify(vocabShards[i]));
  }

  const kanjiShards = Array.from({ length: KANJI_SHARD_COUNT }, () => ({}));
  for (const [char, data] of Object.entries(kanjiEntries)) {
    const shardIdx = getKanjiShardIndex(char);
    kanjiShards[shardIdx][char] = data;
  }

  for (let i = 0; i < KANJI_SHARD_COUNT; i++) {
    fs.writeFileSync(path.join(kanjiDir, `shard-${pad2(i)}.json`), JSON.stringify(kanjiShards[i]));
  }

  const manifest = {
    schemaVersion: 1,
    builtAt: new Date().toISOString(),
    ...manifestMeta,
    shardCount: VOCAB_SHARD_COUNT,
    kanjiShardCount: KANJI_SHARD_COUNT,
    attributions: [
      {
        name: 'JMdict & KANJIDIC2',
        author: 'James William BREEN / EDRDG',
        license: 'CC-BY-SA-4.0',
        url: 'https://www.edrdg.org/edrdg/licence.html',
      },
      {
        name: 'OpenJLPT',
        author: 'Evan Clan / Jonathan Waller (Tanos)',
        license: 'CC-BY-SA-4.0',
        url: 'https://github.com/evanclan/OpenJLPT',
      },
      {
        name: 'Unihan (kVietnamese)',
        author: 'Unicode Consortium',
        license: 'Unicode-3.0',
        url: 'https://www.unicode.org/license.txt',
      },
      {
        name: 'japanese-vocabulary-database (N3 AI-reviewed seed)',
        author: 'y0unglewis',
        license: 'Owner repository (license pending); AI-reviewed draft seed',
        url: 'https://github.com/y0unglewis/japanese-vocabulary-database',
      },
    ],
  };

  fs.writeFileSync(path.join(COMPILED_DIR, 'manifest.json'), JSON.stringify(manifest, null, 2));
  if (auditReport) {
    fs.writeFileSync(path.join(COMPILED_DIR, 'audit-report.json'), JSON.stringify(auditReport, null, 2));
  }

  // Copy compiled shards to extension and web public dirs
  for (const target of [EXT_DICT_DIR, WEB_DICT_DIR]) {
    fs.rmSync(target, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.cpSync(COMPILED_DIR, target, { recursive: true });
  }
}

function writeSeedPack(vocabEntries, kanjiEntries) {
  // Include ALL entries with Vietnamese meanings (the 50 audited N3 seed entries)
  // plus a curated list of real JMdict entries for offline unit tests and CI smoke checks.
  const coreTerms = new Set([
    '食べる', '飲む', '行く', '来る', 'する', '見る', '聞く', '話す', '書く', '読む',
    '買う', '売る', '待つ', '持つ', '死ぬ', '遊ぶ', '泳ぐ', '話す', '勉強', '日本語',
    '学校', '先生', '学生', '友達', '時間', '今日', '明日', '昨日', '美しい', '大きい',
    '小さい', '新しい', '古い', '良い', '静か', '元気', '大切', '夜行', '月', '夜',
    '読む', '分かる', '知る', '思う', '考える', '作る', '使う', '働く', '休む', '寝る',
    '起きる', '帰る', '入る', '出る', '開ける', '閉める', '始める', '終わる', '教える', '習う',
    '覚える', '忘れる', '歩く', '走る', '乗る', '降りる', '借りる', '貸す', '返す', '送る',
    '受け取る', '続ける', '決める', '選ぶ', '調べる', '説明する', '翻訳', '辞書', '単語', '意味',
    '漢字', '文法', '例文', '猫', '犬', '本', '水', 'お茶', '電車', '駅', '会社', '仕事',
    '部屋', '家', '道', '空', '雨', '雪', '風', '花', '山', '川', '海', '春', '夏', '秋', '冬',
    '高い', '安い', '長い', '短い', '早い', '遅い', '多い', '少ない', '難しい', '易しい',
    '楽しい', '悲しい', '嬉しい', '忙しい', '便利', '不便', '有名', '親切', '必要', '安全',
    '世界', '日本', '文化', '音楽', '映画', '写真', '料理', '生活', '自然', '社会', '問題',
    '経験', '理由', '結果', '方法', '関係', '気持ち', '安心', '準備', '予定', '約束',
    '橋', '箸', '端', '雨', '飴', '神', '紙', '髪', '会う', '合う', '書く', '描く',
  ]);

  const selected = [];
  const selectedIds = new Set();

  for (const entry of vocabEntries) {
    const hasVi = entry.senses.some((s) => s.meaningsVi && s.meaningsVi.length > 0);
    if (hasVi || coreTerms.has(entry.headword)) {
      if (!selectedIds.has(entry.id)) {
        selectedIds.add(entry.id);
        selected.push(entry);
      }
    }
  }

  // Cap non-VI extras reasonably while keeping all 50 VI seed rows & common homophones
  const neededKanji = new Set();
  for (const entry of selected) {
    for (const ch of entry.kanji) neededKanji.add(ch);
  }
  const seedKanji = {};
  for (const ch of neededKanji) {
    if (kanjiEntries[ch]) seedKanji[ch] = kanjiEntries[ch];
  }

  fs.mkdirSync(path.dirname(SEED_PATH), { recursive: true });
  const pack = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    note: 'Real subset extracted from JMdict_e, KANJIDIC2, OpenJLPT, Unihan kVietnamese, and japanese-vocabulary-database AI-reviewed N3 seed. Never contains fabricated definitions.',
    vocabEntries: selected,
    kanjiEntries: seedKanji,
  };
  fs.writeFileSync(SEED_PATH, JSON.stringify(pack, null, 2) + '\n', 'utf8');
  console.log(
    `Wrote seed pack: ${selected.length} vocab entries (${Object.keys(seedKanji).length} kanji) -> ${path.relative(process.cwd(), SEED_PATH)}`,
  );
}

function main() {
  const start = Date.now();

  if (SEED_ONLY) {
    if (!fs.existsSync(SEED_PATH)) {
      console.error(`Seed pack not found at ${SEED_PATH}`);
      process.exit(1);
    }
    const pack = JSON.parse(fs.readFileSync(SEED_PATH, 'utf8'));
    const vocabEntries = pack.vocabEntries ?? [];
    const kanjiEntries = pack.kanjiEntries ?? {};
    const withVi = vocabEntries.filter((e) => e.senses.some((s) => s.meaningsVi?.length > 0)).length;
    const kanjiWithSinoVi = Object.values(kanjiEntries).filter((k) => k.sinoVi?.length > 0).length;

    const jlptCounts = { N5: 0, N4: 0, N3: 0, N2: 0, N1: 0, unclassified: 0 };
    for (const e of vocabEntries) {
      jlptCounts[e.jlptLevel ?? 'unclassified'] += 1;
    }

    writeShardedOutput(
      vocabEntries,
      kanjiEntries,
      {
        mode: 'seed',
        counts: {
          entries: vocabEntries.length,
          kanji: Object.keys(kanjiEntries).length,
          withViMeanings: withVi,
          kanjiWithSinoVi,
          jlpt: jlptCounts,
        },
      },
      null,
    );
    console.log(
      `Built SEED dictionary in ${Date.now() - start}ms: ${vocabEntries.length} entries (${withVi} with VI), ${Object.keys(kanjiEntries).length} kanji (${kanjiWithSinoVi} with Sino-Vietnamese).`,
    );
    return;
  }

  console.log('Loading OpenJLPT classifications...');
  const openJlpt = loadOpenJlpt();

  console.log('Loading japanese-vocabulary-database N3 seed...');
  const jvdSeed = loadJvdSeed();

  console.log('Parsing Unihan kVietnamese readings...');
  const unihan = parseUnihanReadings();

  console.log('Parsing KANJIDIC2...');
  const { kanjiEntries, stats: kanjiStats } = parseKanjidic2(unihan.kVietnamese);

  console.log('Parsing JMdict_e...');
  const { vocabEntries, stats: jmdictStats } = parseJMdict(openJlpt, jvdSeed);

  const jlptCounts = jmdictStats.jlptBreakdown;
  const manifestMeta = {
    mode: 'full',
    counts: {
      entries: jmdictStats.admittedEntries,
      kanji: kanjiStats.totalKanji,
      withViMeanings: jmdictStats.withViMeanings,
      kanjiWithSinoVi: kanjiStats.withSinoVi,
      jlpt: jlptCounts,
    },
  };

  const auditReport = {
    generatedAt: new Date().toISOString(),
    jmdict: jmdictStats,
    openJlpt: openJlpt.stats,
    jvdSeed: {
      totalRows: jvdSeed.totalRows,
      matchedBindings: jvdSeed.matchedBindings,
      matchedInCompiled: jmdictStats.jvdSeedMatched,
    },
    kanji: kanjiStats,
  };

  console.log('Writing sharded dictionary output...');
  writeShardedOutput(vocabEntries, kanjiEntries, manifestMeta, auditReport);

  if (WRITE_SEED) {
    writeSeedPack(vocabEntries, kanjiEntries);
  }

  console.log(
    `Built FULL dictionary in ${((Date.now() - start) / 1000).toFixed(2)}s:\n` +
      `  JMdict scanned: ${jmdictStats.jmdictEntriesScanned.toLocaleString()}\n` +
      `  Entries admitted: ${jmdictStats.admittedEntries.toLocaleString()} (VI: ${jmdictStats.withViMeanings}, EN: ${jmdictStats.withEnMeanings})\n` +
      `  JLPT: N5=${jlptCounts.N5} N4=${jlptCounts.N4} N3=${jlptCounts.N3} N2=${jlptCounts.N2} N1=${jlptCounts.N1} Unclassified=${jlptCounts.unclassified}\n` +
      `  Kanji: ${kanjiStats.totalKanji.toLocaleString()} (Sino-Vietnamese kVietnamese: ${kanjiStats.withSinoVi.toLocaleString()})`,
  );
}

main();
