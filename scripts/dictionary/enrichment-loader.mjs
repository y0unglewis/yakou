import fs from 'node:fs';
import path from 'node:path';

/**
 * Reusable, deterministic Vietnamese enrichment loader supporting TSV, CSV (RFC 4180),
 * and JSON datasets with explicit provenance, license, review status, multi-sense support,
 * and precedence-based duplicate resolution.
 */

export const REVIEW_STATUS_RANK = {
  'human-reviewed': 4,
  imported: 3,
  'ai-reviewed': 2,
  'ai-generated': 1,
  unavailable: 0,
};

const VALID_STATUSES = new Set(Object.keys(REVIEW_STATUS_RANK));
const VALID_JLPT = new Set(['N5', 'N4', 'N3', 'N2', 'N1']);

export function normalizeReviewStatus(raw, fallback = 'imported') {
  const val = String(raw ?? '').trim().toLowerCase();
  if (val === 'verified') return 'human-reviewed';
  if (VALID_STATUSES.has(val)) return val;
  return fallback;
}

export function splitMeaningList(raw) {
  if (Array.isArray(raw)) {
    return [...new Set(raw.map((s) => String(s).trim()).filter(Boolean))];
  }
  return [
    ...new Set(
      String(raw ?? '')
        .split(/[;,]/)
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ];
}

export function parseDelimited(content, delimiter) {
  const text = content.replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  const nonEmpty = rows.filter((r) => r.some((cell) => cell.length > 0));
  if (nonEmpty.length === 0) return [];
  const headers = nonEmpty[0].map((h) => h.trim());

  return nonEmpty.slice(1).map((cols) => {
    const obj = {};
    for (let i = 0; i < headers.length; i++) {
      obj[headers[i]] = cols[i] ?? '';
    }
    return obj;
  });
}

function parseDictionaryPointer(raw) {
  const m = String(raw ?? '').trim().match(/^(\d+)(?::(\d+))?$/);
  if (!m) return { jmdictId: undefined, senseOrdinal: undefined };
  return {
    jmdictId: m[1],
    senseOrdinal: m[2] ? Number(m[2]) : 1,
  };
}

function normalizeJlpt(raw) {
  const up = String(raw ?? '').trim().toUpperCase();
  return VALID_JLPT.has(up) ? up : undefined;
}

export function normalizeEnrichmentRecord(raw, defaults = {}) {
  const headword = String(raw.headword ?? raw.Expression ?? raw.expression ?? '').trim();
  const reading = String(raw.reading ?? raw.Reading ?? '').trim();
  const meaningsVi = splitMeaningList(raw.meaningsVi ?? raw.Vietnamese ?? raw.vietnamese);
  const meaningsEn = splitMeaningList(raw.meaningsEn ?? raw.English ?? raw.english);

  if (!headword || meaningsVi.length === 0) {
    return null;
  }

  const pointer = raw.dictionary
    ? parseDictionaryPointer(raw.dictionary)
    : {
        jmdictId:
          raw.jmdictId ?? raw.entryId ?? raw.Entry
            ? String(raw.jmdictId ?? raw.entryId ?? raw.Entry).trim()
            : undefined,
        senseOrdinal:
          raw.senseOrdinal ?? raw.Sense ? Number(raw.senseOrdinal ?? raw.Sense) : 1,
      };

  const validJmdictId =
    pointer.jmdictId && /^\d+$/.test(pointer.jmdictId) ? pointer.jmdictId : undefined;
  const validSense =
    Number.isInteger(pointer.senseOrdinal) && pointer.senseOrdinal > 0
      ? pointer.senseOrdinal
      : 1;

  const jlptLevel = normalizeJlpt(raw.jlptLevel ?? raw.jlpt ?? defaults.jlptLevel);
  const pos = splitMeaningList(raw.pos ?? raw.POS);
  const reviewStatus = normalizeReviewStatus(
    raw.reviewStatus ?? raw.viStatus ?? defaults.reviewStatus,
    'imported',
  );
  const provenance = String(
    raw.provenance ?? raw.source ?? raw.sense_id ?? raw.SourceRow ?? defaults.source ?? 'external',
  ).trim();
  const license = String(raw.license ?? defaults.license ?? 'unspecified').trim();
  const usageNote = String(raw.usageNote ?? raw.Usage ?? '').trim() || undefined;
  const exampleJa = String(raw.exampleJa ?? raw.ExampleJA ?? '').trim() || undefined;
  const exampleEn = String(raw.exampleEn ?? raw.ExampleEN ?? '').trim() || undefined;
  const exampleVi = String(raw.exampleVi ?? raw.ExampleVI ?? '').trim() || undefined;

  return {
    headword,
    reading: reading || headword,
    meaningsVi,
    meaningsEn,
    ...(jlptLevel ? { jlptLevel } : {}),
    pos,
    ...(validJmdictId ? { jmdictId: validJmdictId } : {}),
    senseOrdinal: validSense,
    source: defaults.sourcePrefix ? `${defaults.sourcePrefix}:${provenance}` : provenance,
    license,
    reviewStatus,
    ...(usageNote ? { usageNote } : {}),
    ...(exampleJa ? { example: { ja: exampleJa, en: exampleEn ?? '', vi: exampleVi ?? '' } } : {}),
  };
}

export function createEnrichmentIndex() {
  const byEntrySense = new Map();
  const byExprReading = new Map();
  const stats = {
    loadedRows: 0,
    admittedRows: 0,
    invalidRows: 0,
    duplicatesCollapsed: 0,
    byStatus: {
      'human-reviewed': 0,
      imported: 0,
      'ai-reviewed': 0,
      'ai-generated': 0,
      unavailable: 0,
    },
    byJlpt: {
      N5: 0,
      N4: 0,
      N3: 0,
      N2: 0,
      N1: 0,
      unclassified: 0,
    },
    sources: {},
  };

  function shouldReplace(existing, incoming) {
    return REVIEW_STATUS_RANK[incoming.reviewStatus] > REVIEW_STATUS_RANK[existing.reviewStatus];
  }

  function add(record) {
    stats.loadedRows += 1;
    if (!record) {
      stats.invalidRows += 1;
      return false;
    }

    let stored = false;
    if (record.jmdictId) {
      const key = `${record.jmdictId}:${record.senseOrdinal}`;
      const existing = byEntrySense.get(key);
      if (existing) {
        stats.duplicatesCollapsed += 1;
        if (shouldReplace(existing, record)) {
          stats.byStatus[existing.reviewStatus] -= 1;
          byEntrySense.set(key, record);
          stats.byStatus[record.reviewStatus] += 1;
          stored = true;
        }
      } else {
        byEntrySense.set(key, record);
        stats.admittedRows += 1;
        stats.byStatus[record.reviewStatus] += 1;
        stats.byJlpt[record.jlptLevel ?? 'unclassified'] += 1;
        stored = true;
      }
    } else {
      const key = `${record.headword}|${record.reading}`;
      const existing = byExprReading.get(key);
      if (existing) {
        stats.duplicatesCollapsed += 1;
        if (shouldReplace(existing, record)) {
          stats.byStatus[existing.reviewStatus] -= 1;
          byExprReading.set(key, record);
          stats.byStatus[record.reviewStatus] += 1;
          stored = true;
        }
      } else {
        byExprReading.set(key, record);
        stats.admittedRows += 1;
        stats.byStatus[record.reviewStatus] += 1;
        stats.byJlpt[record.jlptLevel ?? 'unclassified'] += 1;
        stored = true;
      }
    }

    if (stored) {
      const sourceBucket = record.source.split(':')[0] || 'external';
      stats.sources[sourceBucket] = (stats.sources[sourceBucket] ?? 0) + 1;
    }
    return stored;
  }

  function getForEntrySense(jmdictId, senseOrdinal) {
    return byEntrySense.get(`${jmdictId}:${senseOrdinal}`);
  }

  function getByExprReading(headword, reading) {
    return byExprReading.get(`${headword}|${reading}`);
  }

  function getEntryIds() {
    const ids = new Set();
    for (const key of byEntrySense.keys()) {
      ids.add(key.split(':')[0]);
    }
    return ids;
  }

  function getSensesForEntry(jmdictId) {
    const list = [];
    for (const [key, rec] of byEntrySense.entries()) {
      if (key.startsWith(`${jmdictId}:`)) list.push(rec);
    }
    return list;
  }

  return {
    byEntrySense,
    byExprReading,
    add,
    getForEntrySense,
    getByExprReading,
    getEntryIds,
    getSensesForEntry,
    stats,
  };
}

export function loadEnrichmentFile(index, filePath, defaults = {}) {
  const ext = path.extname(filePath).toLowerCase();
  const content = fs.readFileSync(filePath, 'utf8');
  let rawRows = [];

  if (ext === '.tsv') {
    rawRows = parseDelimited(content, '\t');
  } else if (ext === '.csv') {
    rawRows = parseDelimited(content, ',');
  } else if (ext === '.json') {
    const parsed = JSON.parse(content);
    rawRows = Array.isArray(parsed) ? parsed : Array.isArray(parsed.items) ? parsed.items : [];
  } else {
    throw new Error(`Unsupported enrichment format '${ext}' for ${filePath}. Expected .tsv, .csv, or .json.`);
  }

  let added = 0;
  for (const raw of rawRows) {
    const rec = normalizeEnrichmentRecord(raw, defaults);
    if (index.add(rec)) added += 1;
  }
  return { file: filePath, rowsRead: rawRows.length, admittedOrUpgraded: added };
}
