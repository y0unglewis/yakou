import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { XMLParser } from 'fast-xml-parser';
import { unzipSync } from 'fflate';
import {
  createEnrichmentIndex,
  loadEnrichmentFile,
  normalizeEnrichmentRecord,
  parseDelimited,
} from './enrichment-loader.mjs';

const VOCAB_SHARD_COUNT = 128;
const KANJI_SHARD_COUNT = 16;
const BLOOM_BIT_LENGTH = 1 << 20; // 1,048,576 bits = 128 KiB
const BLOOM_HASH_COUNT = 7;

const RAW_DIR = path.resolve('data/raw');
const COMPILED_DIR = path.resolve('data/compiled');
const SEED_PATH = path.resolve('data/seed/seed-pack.json');
const EXT_DICT_DIR = path.resolve('apps/extension/public/dictionary');
const WEB_DICT_DIR = path.resolve('apps/web/public/dictionary');

const SEED_ONLY = process.argv.includes('--seed-only');
const WRITE_SEED = process.argv.includes('--write-seed');
const EXTRA_ENRICHMENT_FILES = [];
for (let i = 0; i < process.argv.length; i++) {
  if (process.argv[i] === '--enrichment' && process.argv[i + 1]) {
    EXTRA_ENRICHMENT_FILES.push(path.resolve(process.argv[i + 1]));
  }
}

const JLPT_ORDER = ['N5', 'N4', 'N3', 'N2', 'N1'];
const KANJI_RE = /[\u3400-\u4dbf\u4e00-\u9faf\uf900-\ufaff々]/g;

// Deterministic FNV-1a hashes over UTF-8 bytes — MUST match packages/dictionary/src/hash.ts & bloom.ts
const utf8Encoder = new TextEncoder();
function fnv1a32(input, seed = 0x811c9dc5) {
  const bytes = utf8Encoder.encode(input);
  let hash = seed >>> 0;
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

function getVocabShardIndex(key, shardCount = VOCAB_SHARD_COUNT) {
  return fnv1a32(normalizeLookupKey(key)) % shardCount;
}

function getKanjiShardIndex(char, shardCount = KANJI_SHARD_COUNT) {
  const cp = char.codePointAt(0) ?? 0;
  return cp % shardCount;
}

function padShard(n, shardCount) {
  return String(n).padStart(shardCount >= 100 ? 3 : 2, '0');
}

function createBloomFilter(keys) {
  const bits = new Uint8Array(BLOOM_BIT_LENGTH >>> 3);
  let itemCount = 0;
  for (const key of keys) {
    const norm = normalizeLookupKey(key);
    if (!norm) continue;
    const h1 = fnv1a32(norm, 0x811c9dc5);
    const h2 = (fnv1a32(`${norm}\0`, 0x9e3779b1) | 1) >>> 0;
    for (let i = 0; i < BLOOM_HASH_COUNT; i++) {
      const bitIdx = ((h1 + Math.imul(i, h2)) >>> 0) % BLOOM_BIT_LENGTH;
      bits[bitIdx >>> 3] |= 1 << (bitIdx & 7);
    }
    itemCount += 1;
  }
  return { bits, itemCount };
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

function normalizeSinoVi(raw) {
  return raw.normalize('NFC').trim().toLowerCase();
}

function compactEntry(entry) {
  const compact = {
    id: entry.id,
    headword: entry.headword,
    reading: entry.reading,
    pos: entry.pos,
    senses: entry.senses.map((s) => {
      const cs = {
        senseNumber: s.senseNumber,
        pos: s.pos,
        meaningsEn: s.meaningsEn,
      };
      if (s.meaningsVi && s.meaningsVi.length > 0) cs.meaningsVi = s.meaningsVi;
      if (s.viStatus && s.viStatus !== 'unavailable') cs.viStatus = s.viStatus;
      if (s.viProvenance) cs.viProvenance = s.viProvenance;
      if (s.viLicense) cs.viLicense = s.viLicense;
      if (s.usageNote) cs.usageNote = s.usageNote;
      if (s.example) cs.example = s.example;
      return cs;
    }),
  };
  if (entry.altHeadwords?.length) compact.altHeadwords = entry.altHeadwords;
  if (entry.altReadings?.length) compact.altReadings = entry.altReadings;
  if (entry.kanji?.length) compact.kanji = entry.kanji;
  if (entry.jlptLevel) compact.jlptLevel = entry.jlptLevel;
  if (entry.isCommon) compact.isCommon = true;
  if (entry.sources && !(entry.sources.length === 1 && entry.sources[0] === 'JMdict_e')) {
    compact.sources = entry.sources;
  }
  return compact;
}

function loadVietnameseEnrichments() {
  const index = createEnrichmentIndex();
  const loadedFiles = [];

  // 1. PR #4 N3 Beta.4 batches (AI-generated draft glosses & original examples, CC BY-SA 4.0)
  const pr4Dir = path.join(RAW_DIR, 'jvd-pr4');
  if (fs.existsSync(pr4Dir)) {
    const batchFiles = fs
      .readdirSync(pr4Dir)
      .filter((f) => /^batch-\d+\.tsv$/.test(f))
      .sort();
    for (const file of batchFiles) {
      const info = loadEnrichmentFile(index, path.join(pr4Dir, file), {
        jlptLevel: 'N3',
        reviewStatus: 'ai-generated',
        license: 'CC-BY-SA-4.0 (PR #4 open draft; repo code license pending)',
        sourcePrefix: `jvd-pr4-${file.replace('.tsv', '')}`,
      });
      loadedFiles.push(info);
    }
  }

  // 2. Mainline 50-note AI-reviewed N3 seed (higher precedence than ai-generated)
  const seedTsvPath = path.join(RAW_DIR, 'jvd/ai-reviewed-seed.tsv');
  const reviewTsvPath = path.join(RAW_DIR, 'jvd/sense-review.tsv');
  if (fs.existsSync(seedTsvPath) && fs.existsSync(reviewTsvPath)) {
    const seedRows = parseDelimited(fs.readFileSync(seedTsvPath, 'utf8'), '\t');
    const reviewRows = parseDelimited(fs.readFileSync(reviewTsvPath, 'utf8'), '\t');
    const reviewMap = new Map();
    for (const r of reviewRows) {
      if (r.SourceRow && r.Entry) {
        reviewMap.set(r.SourceRow.trim(), {
          entryId: r.Entry.trim(),
          senseOrdinal: Number(r.Sense || '1'),
        });
      }
    }
    let added = 0;
    for (const row of seedRows) {
      const src = (row.SourceRow || '').trim();
      const binding = reviewMap.get(src);
      const rec = normalizeEnrichmentRecord(
        {
          ...row,
          jmdictId: binding?.entryId,
          senseOrdinal: binding?.senseOrdinal,
        },
        {
          jlptLevel: 'N3',
          reviewStatus: 'ai-reviewed',
          license: 'Owner repo (license pending); JMdict bindings CC-BY-SA-4.0',
          sourcePrefix: 'jvd-seed',
        },
      );
      if (index.add(rec)) added += 1;
    }
    loadedFiles.push({ file: seedTsvPath, rowsRead: seedRows.length, admittedOrUpgraded: added });
  }

  // 3. Optional user-supplied compatible TSV/CSV/JSON enrichment files
  for (const extraPath of EXTRA_ENRICHMENT_FILES) {
    if (!fs.existsSync(extraPath)) {
      throw new Error(`--enrichment file not found: ${extraPath}`);
    }
    loadedFiles.push(loadEnrichmentFile(index, extraPath));
  }

  return { index, loadedFiles };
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

function parseUnihan() {
  const zipPath = path.join(RAW_DIR, 'Unihan.zip');
  if (!fs.existsSync(zipPath)) {
    return { kVietnamese: new Map(), variants: new Map() };
  }
  const zipBytes = fs.readFileSync(zipPath);
  const files = unzipSync(new Uint8Array(zipBytes), {
    filter: (file) =>
      file.name.endsWith('Unihan_Readings.txt') || file.name.endsWith('Unihan_Variants.txt'),
  });

  const kVietnamese = new Map();
  const readingsKey = Object.keys(files).find((k) => k.endsWith('Unihan_Readings.txt'));
  if (readingsKey) {
    const text = new TextDecoder('utf-8').decode(files[readingsKey]);
    for (const line of text.split(/\r?\n/)) {
      if (!line || line.startsWith('#')) continue;
      const parts = line.split('\t');
      if (parts[1] !== 'kVietnamese' || !parts[2]) continue;
      const cp = parseInt(parts[0].replace(/^U\+/i, ''), 16);
      if (!Number.isFinite(cp)) continue;
      const ch = String.fromCodePoint(cp);
      const readings = parts[2]
        .trim()
        .split(/\s+/)
        .map(normalizeSinoVi)
        .filter(Boolean);
      if (readings.length > 0) kVietnamese.set(ch, [...new Set(readings)]);
    }
  }

  // Extract kTraditionalVariant and kZVariant for safe Shinjitai/Traditional lookup
  const variants = new Map();
  const variantsKey = Object.keys(files).find((k) => k.endsWith('Unihan_Variants.txt'));
  if (variantsKey) {
    const text = new TextDecoder('utf-8').decode(files[variantsKey]);
    for (const line of text.split(/\r?\n/)) {
      if (!line || line.startsWith('#')) continue;
      const parts = line.split('\t');
      if (!parts[2] || (parts[1] !== 'kTraditionalVariant' && parts[1] !== 'kZVariant')) continue;
      const srcCp = parseInt(parts[0].replace(/^U\+/i, ''), 16);
      if (!Number.isFinite(srcCp)) continue;
      const srcChar = String.fromCodePoint(srcCp);
      const list = variants.get(srcChar) ?? [];
      for (const tok of parts[2].split(/\s+/)) {
        const m = tok.match(/^U\+([0-9A-F]+)/i);
        if (!m) continue;
        const dstChar = String.fromCodePoint(parseInt(m[1], 16));
        if (dstChar !== srcChar && !list.includes(dstChar)) list.push(dstChar);
      }
      if (list.length > 0) variants.set(srcChar, list);
    }
  }

  return { kVietnamese, variants };
}

function loadJoyoVariants() {
  const joyoPath = path.join(RAW_DIR, 'joyo-kanji.json');
  const shinjitaiToKyujitai = new Map();
  if (!fs.existsSync(joyoPath)) return shinjitaiToKyujitai;
  // joyo-kanji.json maps kyūjitai -> shinjitai
  const raw = JSON.parse(fs.readFileSync(joyoPath, 'utf8'));
  for (const [oldForm, newForm] of Object.entries(raw)) {
    if (!oldForm || !newForm || oldForm === newForm) continue;
    const list = shinjitaiToKyujitai.get(newForm) ?? [];
    if (!list.includes(oldForm)) list.push(oldForm);
    shinjitaiToKyujitai.set(newForm, list);
  }
  return shinjitaiToKyujitai;
}

function parseKanjidic2(unihan, joyoMap) {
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

  // Pass 1: extract KANJIDIC2 base metadata including r_type="vietnam"
  const rawEntries = new Map();
  const directKanjidicVi = new Map();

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
    const vietnamReadings = [];
    const meaningsEn = [];

    for (const group of asArray(chObj.reading_meaning?.rmgroup)) {
      for (const r of asArray(group.reading)) {
        const type = r['@_r_type'];
        const val = textOf(r);
        if (!val) continue;
        if (type === 'ja_on') onReadings.push(val);
        else if (type === 'ja_kun') kunReadings.push(val);
        else if (type === 'vietnam') vietnamReadings.push(normalizeSinoVi(val));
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

    const dedupedViet = [...new Set(vietnamReadings.filter(Boolean))];
    if (dedupedViet.length > 0) directKanjidicVi.set(literal, dedupedViet);

    rawEntries.set(literal, {
      character: literal,
      onReadings,
      kunReadings,
      meaningsEn,
      ...(Number.isFinite(strokeCount) ? { strokeCount } : {}),
      ...(Number.isFinite(grade) ? { grade } : {}),
      ...(Number.isFinite(frequency) ? { frequency } : {}),
    });
  }

  // Pass 2: merge Sino-Vietnamese strictly preserving provenance & keeping readings distinct from ON/KUN
  const kanjiEntries = {};
  const bySource = {
    kanjidic2: 0,
    'unihan-direct': 0,
    'unihan-variant': 0,
    'joyo-variant': 0,
  };
  let withSinoVi = 0;

  for (const [literal, base] of rawEntries.entries()) {
    const sinoVi = [];
    const sinoViSources = [];
    const addReading = (reading, source) => {
      const norm = normalizeSinoVi(reading);
      if (!norm) return;
      if (!sinoVi.includes(norm)) sinoVi.push(norm);
      if (!sinoViSources.includes(source)) sinoViSources.push(source);
    };

    // Priority 1: KANJIDIC2 r_type="vietnam"
    const kd = directKanjidicVi.get(literal);
    if (kd) {
      for (const r of kd) addReading(r, 'kanjidic2');
    }

    // Priority 2: Unihan direct kVietnamese
    const ud = unihan.kVietnamese.get(literal);
    if (ud) {
      for (const r of ud) addReading(r, 'unihan-direct');
    }

    const joyoVars = joyoMap.get(literal) ?? [];
    const unihanVars = unihan.variants.get(literal) ?? [];
    const allVariants = [...new Set([...joyoVars, ...unihanVars])];

    // Priority 3: Only if still empty, check Jōyō Kyūjitai variants then Unihan Traditional/Z variants
    if (sinoVi.length === 0) {
      for (const v of joyoVars) {
        const vr = directKanjidicVi.get(v) ?? unihan.kVietnamese.get(v);
        if (vr) {
          for (const r of vr) addReading(r, 'joyo-variant');
        }
      }
    }
    if (sinoVi.length === 0) {
      for (const v of unihanVars) {
        const vr = directKanjidicVi.get(v) ?? unihan.kVietnamese.get(v);
        if (vr) {
          for (const r of vr) addReading(r, 'unihan-variant');
        }
      }
    }

    if (sinoVi.length > 0) {
      withSinoVi += 1;
      for (const src of sinoViSources) bySource[src] += 1;
    }

    kanjiEntries[literal] = {
      ...base,
      sinoVi,
      ...(sinoViSources.length > 0 ? { sinoViSources } : {}),
      ...(allVariants.length > 0 ? { variants: allVariants } : {}),
    };
  }

  return {
    kanjiEntries,
    stats: {
      totalKanji: Object.keys(kanjiEntries).length,
      withSinoVi,
      kanjidic2Direct: directKanjidicVi.size,
      unihanKVietnameseEntries: unihan.kVietnamese.size,
      joyoVariantPairs: joyoMap.size,
      bySource,
    },
  };
}

function parseJMdict(openJlpt, enrichmentIndex) {
  const gzPath = path.join(RAW_DIR, 'JMdict_e.gz');
  const xml = zlib.gunzipSync(fs.readFileSync(gzPath)).toString('utf8');
  const enrichmentEntryIds = enrichmentIndex.getEntryIds();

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
    admittedByReason: { priority: 0, openJlpt: 0, enrichment: 0 },
    withViMeanings: 0,
    withoutViMeanings: 0,
    sensesWithVi: 0,
    viByStatus: {
      'human-reviewed': 0,
      imported: 0,
      'ai-reviewed': 0,
      'ai-generated': 0,
      unavailable: 0,
    },
    withEnMeanings: 0,
    jlptBreakdown: { N5: 0, N4: 0, N3: 0, N2: 0, N1: 0, unclassified: 0 },
    jlptWithVi: { N5: 0, N4: 0, N3: 0, N2: 0, N1: 0, unclassified: 0 },
    duplicatesSkipped: 0,
  };

  const seenIds = new Set();
  const entryRe = /<entry>([\s\S]*?)<\/entry>/g;
  let match;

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
    const hasEnrichment = enrichmentEntryIds.has(entSeq);
    const hasPri = rawEntry.includes('<ke_pri>') || rawEntry.includes('<re_pri>');

    if (!hasPri && !jlptInfo && !hasEnrichment) continue;

    if (seenIds.has(entSeq)) {
      stats.duplicatesSkipped += 1;
      continue;
    }
    seenIds.add(entSeq);

    if (hasEnrichment) stats.admittedByReason.enrichment += 1;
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
      kEles.some((k) =>
        asArray(k.ke_pri).some((p) =>
          /^(news1|ichi1|spec1|spec2|gai1|nf0[1-9]|nf1[0-9]|nf20)$/.test(textOf(p)),
        ),
      ) ||
      rEles.some((r) =>
        asArray(r.re_pri).some((p) =>
          /^(news1|ichi1|spec1|spec2|gai1|nf0[1-9]|nf1[0-9]|nf20)$/.test(textOf(p)),
        ),
      );

    const rawSenses = asArray(parsedEntry.sense);
    const senses = [];
    const entryPosSet = new Set();
    let prevPos = [];
    let hasVi = false;
    let hasEn = false;
    let bestViStatus = 'unavailable';
    const viSources = new Set();

    for (let sIdx = 0; sIdx < rawSenses.length; sIdx++) {
      const s = rawSenses[sIdx];
      const senseNum = sIdx + 1;

      const rawPos = asArray(s.pos)
        .map((p) => textOf(p).trim())
        .filter(Boolean)
        .map((p) => {
          const entMatch = p.match(/^&([a-zA-Z0-9_-]+);$/);
          return entMatch ? entMatch[1] : p;
        });

      const pos = rawPos.length > 0 ? rawPos : prevPos;
      if (rawPos.length > 0) prevPos = rawPos;
      for (const p of pos) entryPosSet.add(p);

      const enGlosses = asArray(s.gloss)
        .filter((g) => typeof g === 'string' || !g['@_xml:lang'] || g['@_xml:lang'] === 'eng')
        .map((g) => decodeGloss(textOf(g)))
        .filter(Boolean);
      if (enGlosses.length > 0) hasEn = true;

      const matched =
        enrichmentIndex.getForEntrySense(entSeq, senseNum) ??
        (senseNum === 1 ? enrichmentIndex.getByExprReading(primaryHeadword, primaryReading) : undefined);

      let meaningsVi = [];
      let viStatus = 'unavailable';
      let viProvenance;
      let viLicense;
      let usageNote;
      let example;

      if (matched && matched.meaningsVi.length > 0) {
        meaningsVi = matched.meaningsVi;
        viStatus = matched.reviewStatus;
        viProvenance = matched.source;
        viLicense = matched.license;
        usageNote = matched.usageNote;
        example = matched.example;
        hasVi = true;
        stats.sensesWithVi += 1;
        viSources.add(matched.source.startsWith('jvd-pr4') ? 'japanese-vocabulary-database-pr4' : matched.source.split(':')[0]);
        if (bestViStatus === 'unavailable' || viStatus === 'ai-reviewed' || viStatus === 'human-reviewed') {
          bestViStatus = viStatus;
        }
      }

      if (enGlosses.length > 0 || meaningsVi.length > 0) {
        senses.push({
          senseNumber: senseNum,
          pos,
          meaningsEn: enGlosses,
          meaningsVi,
          viStatus,
          ...(viProvenance ? { viProvenance } : {}),
          ...(viLicense ? { viLicense } : {}),
          ...(usageNote ? { usageNote } : {}),
          ...(example ? { example } : {}),
        });
      }
    }

    if (senses.length === 0) continue;

    // Assign JLPT from OpenJLPT, or from matched enrichment record if OpenJLPT omitted it
    const enrichedSenses = hasEnrichment ? enrichmentIndex.getSensesForEntry(entSeq) : [];
    const jlptLevel = jlptInfo?.level ?? enrichedSenses.find((r) => r.jlptLevel)?.jlptLevel;
    const jlptBucket = jlptLevel ?? 'unclassified';

    stats.jlptBreakdown[jlptBucket] += 1;
    if (hasVi) {
      stats.withViMeanings += 1;
      stats.jlptWithVi[jlptBucket] += 1;
      stats.viByStatus[bestViStatus] += 1;
    } else {
      stats.withoutViMeanings += 1;
      stats.viByStatus.unavailable += 1;
    }
    if (hasEn) stats.withEnMeanings += 1;

    const sources = ['JMdict_e'];
    if (jlptInfo) sources.push('OpenJLPT');
    for (const src of viSources) sources.push(src);

    vocabEntries.push({
      id: `jm:${entSeq}`,
      headword: primaryHeadword,
      reading: primaryReading,
      altHeadwords: headwords.slice(1, 5),
      altReadings: readings.slice(1, 5),
      kanji: extractKanjiChars(headwords.join('')),
      pos: [...entryPosSet],
      ...(jlptLevel ? { jlptLevel } : {}),
      isCommon,
      senses,
      sources,
    });
    stats.admittedEntries += 1;
  }

  return { vocabEntries, stats };
}

function writeShardedOutput(vocabEntries, kanjiEntries, manifestMeta, auditReport) {
  fs.rmSync(COMPILED_DIR, { recursive: true, force: true });
  const vocabDir = path.join(COMPILED_DIR, 'vocab');
  const kanjiDir = path.join(COMPILED_DIR, 'kanji');
  fs.mkdirSync(vocabDir, { recursive: true });
  fs.mkdirSync(kanjiDir, { recursive: true });

  const vocabShards = Array.from({ length: VOCAB_SHARD_COUNT }, () => ({
    keys: {},
    entries: {},
  }));
  const allNormalizedKeys = new Set();

  for (const entry of vocabEntries) {
    const compacted = compactEntry(entry);
    const keys = new Set([
      entry.headword,
      entry.reading,
      ...(entry.altHeadwords ?? []),
      ...(entry.altReadings ?? []),
    ]);
    for (const rawKey of keys) {
      const norm = normalizeLookupKey(rawKey);
      if (!norm) continue;
      allNormalizedKeys.add(norm);
      const shardIdx = getVocabShardIndex(norm, VOCAB_SHARD_COUNT);
      const shard = vocabShards[shardIdx];
      shard.entries[entry.id] = compacted;
      const bucket = shard.keys[norm] ?? [];
      if (!bucket.includes(entry.id)) {
        bucket.push(entry.id);
        shard.keys[norm] = bucket;
      }
    }
  }

  for (let i = 0; i < VOCAB_SHARD_COUNT; i++) {
    const gz = zlib.gzipSync(Buffer.from(JSON.stringify(vocabShards[i]), 'utf8'), { level: 9 });
    fs.writeFileSync(path.join(vocabDir, `shard-${padShard(i, VOCAB_SHARD_COUNT)}.json.gz`), gz);
  }

  const kanjiShards = Array.from({ length: KANJI_SHARD_COUNT }, () => ({}));
  for (const [char, data] of Object.entries(kanjiEntries)) {
    kanjiShards[getKanjiShardIndex(char, KANJI_SHARD_COUNT)][char] = data;
  }
  for (let i = 0; i < KANJI_SHARD_COUNT; i++) {
    const gz = zlib.gzipSync(Buffer.from(JSON.stringify(kanjiShards[i]), 'utf8'), { level: 9 });
    fs.writeFileSync(path.join(kanjiDir, `shard-${padShard(i, KANJI_SHARD_COUNT)}.json.gz`), gz);
  }

  // Build compact Bloom filter over all normalized lookup keys
  const bloom = createBloomFilter(allNormalizedKeys);
  fs.writeFileSync(path.join(COMPILED_DIR, 'bloom.bin'), bloom.bits);

  const buildHash = crypto
    .createHash('sha256')
    .update(JSON.stringify(manifestMeta.counts))
    .update(bloom.bits)
    .digest('hex')
    .slice(0, 16);

  const manifest = {
    schemaVersion: 2,
    buildHash,
    builtAt: new Date().toISOString(),
    ...manifestMeta,
    compression: 'gzip',
    shardCount: VOCAB_SHARD_COUNT,
    kanjiShardCount: KANJI_SHARD_COUNT,
    bloom: {
      file: 'bloom.bin',
      bitLength: BLOOM_BIT_LENGTH,
      hashCount: BLOOM_HASH_COUNT,
      itemCount: bloom.itemCount,
    },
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
        name: 'Unihan (kVietnamese, Unihan_Variants)',
        author: 'Unicode Consortium',
        license: 'Unicode-3.0',
        url: 'https://www.unicode.org/license.txt',
      },
      {
        name: 'joyo-kanji (Shinjitai-Kyūjitai mapping)',
        author: 'new-village/joyo-kanji (Agency for Cultural Affairs table)',
        license: 'Apache-2.0',
        url: 'https://github.com/new-village/joyo-kanji',
      },
      {
        name: 'japanese-vocabulary-database (N3 seed & PR #4 Beta.4 enrichment)',
        author: 'y0unglewis',
        license: 'PR #4 glosses/examples CC-BY-SA-4.0; repo code license pending; AI draft',
        url: 'https://github.com/y0unglewis/japanese-vocabulary-database',
      },
    ],
  };

  fs.writeFileSync(path.join(COMPILED_DIR, 'manifest.json'), JSON.stringify(manifest, null, 2));
  if (auditReport) {
    fs.writeFileSync(path.join(COMPILED_DIR, 'audit-report.json'), JSON.stringify(auditReport, null, 2));
  }

  for (const target of [EXT_DICT_DIR, WEB_DICT_DIR]) {
    fs.rmSync(target, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.cpSync(COMPILED_DIR, target, { recursive: true });
  }
}

function writeSeedPack(vocabEntries, kanjiEntries) {
  const coreTerms = new Set([
    '食べる', '飲む', '行く', '来る', 'する', '見る', '聞く', '話す', '書く', '読む',
    '買う', '売る', '待つ', '持つ', '泳ぐ', '勉強', '日本語', '学校', '先生', '学生',
    '友達', '時間', '今日', '明日', '昨日', '美しい', '大きい', '小さい', '新しい',
    '古い', '良い', '静か', '元気', '大切', '夜行', '月', '夜', '国', '語', '駅', '食',
    '学', '行', '留学', '放棄', '諦める', '相変わらず', '明らか', '預ける', '預かる',
    '橋', '箸', '端', '雨', '飴', '神', '紙', '髪', '会う', '合う', '描く',
  ]);

  const selected = [];
  const selectedIds = new Set();
  for (const entry of vocabEntries) {
    const isAiReviewed = entry.senses.some((s) => s.viStatus === 'ai-reviewed');
    if (isAiReviewed || coreTerms.has(entry.headword)) {
      if (!selectedIds.has(entry.id)) {
        selectedIds.add(entry.id);
        selected.push(entry);
      }
    }
  }

  const neededKanji = new Set(['学', '国', '語', '駅', '食', '夜', '行', '諦', '留']);
  for (const entry of selected) {
    for (const ch of entry.kanji) neededKanji.add(ch);
  }
  const seedKanji = {};
  for (const ch of neededKanji) {
    if (kanjiEntries[ch]) seedKanji[ch] = kanjiEntries[ch];
  }

  fs.mkdirSync(path.dirname(SEED_PATH), { recursive: true });
  fs.writeFileSync(
    SEED_PATH,
    JSON.stringify(
      {
        schemaVersion: 2,
        generatedAt: new Date().toISOString(),
        note: 'Real subset extracted from JMdict_e, KANJIDIC2, OpenJLPT, Unihan, joyo-kanji, and JVD N3 seed. Zero fabricated definitions.',
        vocabEntries: selected,
        kanjiEntries: seedKanji,
      },
      null,
      2,
    ) + '\n',
    'utf8',
  );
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
    const jlpt = { N5: 0, N4: 0, N3: 0, N2: 0, N1: 0, unclassified: 0 };
    for (const e of vocabEntries) jlpt[e.jlptLevel ?? 'unclassified'] += 1;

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
          jlpt,
        },
      },
      null,
    );
    console.log(
      `Built SEED v2 dictionary in ${Date.now() - start}ms: ${vocabEntries.length} entries (${withVi} with VI), ${Object.keys(kanjiEntries).length} kanji (${kanjiWithSinoVi} with Sino-Vi).`,
    );
    return;
  }

  console.log('Loading OpenJLPT classifications...');
  const openJlpt = loadOpenJlpt();

  console.log('Loading Vietnamese enrichments (JVD seed + PR #4 N3 batches + extras)...');
  const { index: enrichmentIndex, loadedFiles: enrichmentFiles } = loadVietnameseEnrichments();

  console.log('Parsing Unihan readings & variants...');
  const unihan = parseUnihan();

  console.log('Loading Jōyō Shinjitai-Kyūjitai map...');
  const joyoMap = loadJoyoVariants();

  console.log('Parsing KANJIDIC2 (with r_type="vietnam")...');
  const { kanjiEntries, stats: kanjiStats } = parseKanjidic2(unihan, joyoMap);

  console.log('Parsing JMdict_e...');
  const { vocabEntries, stats: jmdictStats } = parseJMdict(openJlpt, enrichmentIndex);

  const manifestMeta = {
    mode: 'full',
    counts: {
      entries: jmdictStats.admittedEntries,
      kanji: kanjiStats.totalKanji,
      withViMeanings: jmdictStats.withViMeanings,
      sensesWithVi: jmdictStats.sensesWithVi,
      viByStatus: jmdictStats.viByStatus,
      kanjiWithSinoVi: kanjiStats.withSinoVi,
      kanjiSinoViBySource: kanjiStats.bySource,
      jlpt: jmdictStats.jlptBreakdown,
    },
  };

  const auditReport = {
    generatedAt: new Date().toISOString(),
    enrichment: {
      filesLoaded: enrichmentFiles.length,
      ...enrichmentIndex.stats,
    },
    jmdict: jmdictStats,
    openJlpt: openJlpt.stats,
    kanji: kanjiStats,
  };

  console.log('Writing v2 gzipped shards + Bloom filter...');
  writeShardedOutput(vocabEntries, kanjiEntries, manifestMeta, auditReport);

  if (WRITE_SEED) {
    writeSeedPack(vocabEntries, kanjiEntries);
  }

  console.log(
    `Built FULL v2 dictionary in ${((Date.now() - start) / 1000).toFixed(2)}s:\n` +
      `  JMdict scanned: ${jmdictStats.jmdictEntriesScanned.toLocaleString()}\n` +
      `  Entries admitted: ${jmdictStats.admittedEntries.toLocaleString()} (VI entries: ${jmdictStats.withViMeanings.toLocaleString()}, VI senses: ${jmdictStats.sensesWithVi.toLocaleString()})\n` +
      `  VI by status: ${JSON.stringify(jmdictStats.viByStatus)}\n` +
      `  JLPT w/ VI: ${JSON.stringify(jmdictStats.jlptWithVi)}\n` +
      `  Kanji: ${kanjiStats.totalKanji.toLocaleString()} (Sino-Vi: ${kanjiStats.withSinoVi.toLocaleString()}, sources: ${JSON.stringify(kanjiStats.bySource)})`,
  );
}

main();
