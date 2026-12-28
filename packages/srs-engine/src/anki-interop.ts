import {
  ANKI_FIELD_NAMES,
  isSafeHttpUrl,
  type AnkiFieldName,
  type JlptLevel,
  type SrsNote,
} from '@yakou/shared-types';
import { buildFuriganaNotation } from './card-generator.js';

const MAX_IMPORT_BYTES = 15 * 1024 * 1024;

export const APKG_INTEROP_STATUS = {
  supported: false,
  reason:
    'Deferred in Phase 3: genanki-js is licensed AGPL-3.0-or-later (incompatible with proprietary Yakou code), and anki-apkg-export bundles sql.js WASM targeting legacy Anki 2.0 schema that could not be verified in Anki Desktop in this environment. Yakou provides Anki-compatible 13-field TSV/CSV export + import and a ready-to-use Yakou Anki card template.',
} as const;

const FORBIDDEN_HEADER_NAMES = new Set([
  'apikey',
  'api_key',
  'geminikey',
  'secret',
  'token',
  'credentials',
  'password',
]);

function sanitizeTsvCell(value: string): string {
  return value.replace(/\r?\n/g, ' ').replace(/\t/g, ' ').trim();
}

function escapeCsvCell(value: string): string {
  const cleaned = value.replace(/\r\n/g, '\n');
  if (/[",\n]/.test(cleaned)) {
    return `"${cleaned.replace(/"/g, '""')}"`;
  }
  return cleaned;
}

export function noteToAnkiRecord(note: SrsNote): Record<AnkiFieldName, string> {
  const sourceParts: string[] = [];
  if (note.source?.title) sourceParts.push(note.source.title);
  if (note.source?.url && isSafeHttpUrl(note.source.url)) sourceParts.push(note.source.url);

  return {
    Japanese: note.headword,
    Reading: note.reading,
    Furigana: note.furigana || buildFuriganaNotation(note.headword, note.reading),
    SinoVietnamese: note.sinoVi.join(' · '),
    Vietnamese: note.meaningsVi.join('; '),
    English: note.meaningsEn.join('; '),
    PartOfSpeech: note.pos.join(', '),
    JLPT: note.jlptLevel ?? '',
    ExampleJapanese: note.sentence ?? '',
    ExampleVietnamese: note.translationVi ?? '',
    ExampleEnglish: note.translationEn ?? '',
    Source: sourceParts.join(' — '),
    Tags: note.tags.join(' '),
  };
}

export function exportNotesToDelimited(
  notes: SrsNote[],
  format: 'tsv' | 'csv',
  options?: { includeAnkiHeaders?: boolean; includeNoteId?: boolean },
): string {
  const includeAnkiHeaders = options?.includeAnkiHeaders ?? format === 'tsv';
  const includeNoteId = options?.includeNoteId ?? true;
  const columns = includeNoteId ? ([...ANKI_FIELD_NAMES, 'YakouNoteId'] as const) : ANKI_FIELD_NAMES;
  const lines: string[] = [];

  if (format === 'tsv' && includeAnkiHeaders) {
    lines.push('#separator:tab');
    lines.push('#html:false');
    lines.push(`#columns:${columns.join('\t')}`);
    lines.push(`#tags column:${columns.indexOf('Tags') + 1}`);
  } else if (format === 'csv') {
    lines.push(columns.map(escapeCsvCell).join(','));
  }

  for (const note of notes) {
    const rec = noteToAnkiRecord(note);
    const values = includeNoteId
      ? [...ANKI_FIELD_NAMES.map((f) => rec[f]), note.id]
      : ANKI_FIELD_NAMES.map((f) => rec[f]);

    if (format === 'tsv') {
      lines.push(values.map(sanitizeTsvCell).join('\t'));
    } else {
      lines.push(values.map(escapeCsvCell).join(','));
    }
  }

  return lines.join('\n') + (lines.length > 0 ? '\n' : '');
}

function parseCsvRows(text: string, delimiter: ',' | '\t'): string[][] {
  if (delimiter === '\t') {
    return text
      .split(/\r?\n/)
      .filter((line) => line.length > 0)
      .map((line) => line.split('\t'));
  }

  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    const next = text[i + 1];
    if (inQuotes) {
      if (ch === '"' && next === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\r' && next === '\n') {
      row.push(cell);
      if (row.some((c) => c.length > 0)) rows.push(row);
      row = [];
      cell = '';
      i += 1;
    } else if (ch === '\n' || ch === '\r') {
      row.push(cell);
      if (row.some((c) => c.length > 0)) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }

  if (inQuotes) {
    throw new Error('Malformed CSV: unclosed quote.');
  }

  row.push(cell);
  if (row.some((c) => c.length > 0)) rows.push(row);
  return rows;
}

export interface ImportedNoteDraft {
  noteId?: string;
  headword: string;
  reading: string;
  furigana?: string;
  sinoVi: string[];
  meaningsVi: string[];
  meaningsEn: string[];
  pos: string[];
  jlptLevel?: JlptLevel;
  sentence?: string;
  translationVi?: string;
  translationEn?: string;
  source?: { url?: string; title?: string; capturedAt: string };
  tags: string[];
}

export interface ParseDelimitedResult {
  ok: boolean;
  detectedHeaders: string[];
  rows: ImportedNoteDraft[];
  errors: string[];
}

const VALID_JLPT = new Set<string>(['N5', 'N4', 'N3', 'N2', 'N1']);

function splitList(raw: string, re: RegExp): string[] {
  return raw
    .split(re)
    .map((s) => s.trim())
    .filter(Boolean);
}

function parseSourceCell(raw: string): ImportedNoteDraft['source'] | undefined {
  const clean = raw.trim();
  if (!clean) return undefined;
  const nowIso = new Date().toISOString();

  // Extract http(s) URL if present; reject unsafe schemes outright
  if (/^\s*(javascript|data|vbscript):/i.test(clean)) {
    throw new Error(`Unsafe source URL scheme rejected: ${clean.slice(0, 40)}`);
  }

  const urlMatch = clean.match(/https?:\/\/\S+/);
  if (urlMatch) {
    const url = urlMatch[0];
    if (!isSafeHttpUrl(url)) {
      throw new Error(`Invalid source URL: ${url.slice(0, 60)}`);
    }
    const title = clean
      .replace(url, '')
      .replace(/[—–-]\s*$/, '')
      .trim();
    return {
      url,
      ...(title ? { title: title.slice(0, 300) } : {}),
      capturedAt: nowIso,
    };
  }

  return { title: clean.slice(0, 300), capturedAt: nowIso };
}

/**
 * Parses Anki-compatible TSV or CSV text into validated note drafts.
 * Supports Anki #directives (#separator, #columns, #html, #tags column) and custom field mapping.
 */
export function parseDelimitedNotes(
  rawText: string,
  delimiter: '\t' | ',',
  fieldMap?: Record<string, string>,
): ParseDelimitedResult {
  if (typeof rawText !== 'string' || rawText.trim().length === 0) {
    return { ok: false, detectedHeaders: [], rows: [], errors: ['Empty import file.'] };
  }
  if (rawText.length > MAX_IMPORT_BYTES) {
    return {
      ok: false,
      detectedHeaders: [],
      rows: [],
      errors: ['Import file exceeds maximum allowed size (15 MB).'],
    };
  }

  let directiveColumns: string[] | null = null;
  const dataLines: string[] = [];

  for (const line of rawText.split(/\r?\n/)) {
    if (line.startsWith('#')) {
      if (line.toLowerCase().startsWith('#columns:')) {
        const rest = line.slice('#columns:'.length);
        directiveColumns = rest.split(delimiter).map((s) => s.trim());
      }
      continue;
    }
    if (line.length > 0) dataLines.push(line);
  }

  let parsedRows: string[][];
  try {
    parsedRows = parseCsvRows(dataLines.join('\n'), delimiter);
  } catch (err) {
    return {
      ok: false,
      detectedHeaders: [],
      rows: [],
      errors: [err instanceof Error ? err.message : 'Failed to parse delimited input.'],
    };
  }

  if (parsedRows.length === 0) {
    return { ok: false, detectedHeaders: [], rows: [], errors: ['No data rows found.'] };
  }

  let headers: string[];
  let bodyRows: string[][];

  if (directiveColumns && directiveColumns.length > 0) {
    headers = directiveColumns;
    bodyRows = parsedRows;
  } else {
    const firstRow = parsedRows[0]!.map((c) => c.trim());
    const looksLikeHeader = firstRow.some(
      (h) =>
        (ANKI_FIELD_NAMES as readonly string[]).includes(h) ||
        h === 'YakouNoteId' ||
        (fieldMap ? h in fieldMap : false),
    );
    if (looksLikeHeader) {
      headers = firstRow;
      bodyRows = parsedRows.slice(1);
    } else {
      headers = [...ANKI_FIELD_NAMES];
      bodyRows = parsedRows;
    }
  }

  for (const h of headers) {
    if (FORBIDDEN_HEADER_NAMES.has(h.trim().toLowerCase())) {
      return {
        ok: false,
        detectedHeaders: headers,
        rows: [],
        errors: [`Forbidden secret-like column rejected: "${h}".`],
      };
    }
  }

  const effectiveMap = (headerName: string): string => {
    if (fieldMap && fieldMap[headerName]) return fieldMap[headerName]!;
    return headerName;
  };

  const drafts: ImportedNoteDraft[] = [];
  const errors: string[] = [];

  for (let r = 0; r < bodyRows.length; r++) {
    const cells = bodyRows[r]!;
    const mapped: Record<string, string> = {};
    for (let c = 0; c < headers.length; c++) {
      const targetKey = effectiveMap(headers[c]!);
      if (targetKey === '__ignore__') continue;
      mapped[targetKey] = (cells[c] ?? '').trim();
    }

    const headword = (mapped.Japanese ?? '').trim();
    const reading = (mapped.Reading ?? headword).trim();
    if (!headword) {
      errors.push(`Row ${r + 1}: missing Japanese headword.`);
      continue;
    }

    let source: ImportedNoteDraft['source'] | undefined;
    try {
      source = mapped.Source ? parseSourceCell(mapped.Source) : undefined;
    } catch (err) {
      errors.push(`Row ${r + 1}: ${err instanceof Error ? err.message : 'Invalid source.'}`);
      continue;
    }

    const rawJlpt = (mapped.JLPT ?? '').trim().toUpperCase();
    const jlptLevel = VALID_JLPT.has(rawJlpt) ? (rawJlpt as JlptLevel) : undefined;

    drafts.push({
      ...(mapped.YakouNoteId ? { noteId: mapped.YakouNoteId.slice(0, 128) } : {}),
      headword: headword.slice(0, 100),
      reading: reading.slice(0, 150),
      ...(mapped.Furigana ? { furigana: mapped.Furigana.slice(0, 300) } : {}),
      sinoVi: mapped.SinoVietnamese ? splitList(mapped.SinoVietnamese, /[·,;]/).slice(0, 40) : [],
      meaningsVi: mapped.Vietnamese ? splitList(mapped.Vietnamese, /[;,]/).slice(0, 30) : [],
      meaningsEn: mapped.English ? splitList(mapped.English, /;/).slice(0, 30) : [],
      pos: mapped.PartOfSpeech ? splitList(mapped.PartOfSpeech, /[,;]/).slice(0, 20) : [],
      ...(jlptLevel ? { jlptLevel } : {}),
      ...(mapped.ExampleJapanese ? { sentence: mapped.ExampleJapanese.slice(0, 1000) } : {}),
      ...(mapped.ExampleVietnamese ? { translationVi: mapped.ExampleVietnamese.slice(0, 2000) } : {}),
      ...(mapped.ExampleEnglish ? { translationEn: mapped.ExampleEnglish.slice(0, 2000) } : {}),
      ...(source ? { source } : {}),
      tags: mapped.Tags ? splitList(mapped.Tags, /[\s,]+/).slice(0, 30) : [],
    });
  }

  return {
    ok: errors.length === 0 && drafts.length > 0,
    detectedHeaders: headers,
    rows: drafts,
    errors,
  };
}

export function getYakouAnkiCardTemplate(): {
  name: string;
  frontHtml: string;
  backHtml: string;
  css: string;
} {
  return {
    name: 'Yakou Midnight/Ivory (13 fields)',
    frontHtml: `<div class="yk-card">
  <div class="yk-meta">{{#JLPT}}<span class="yk-pill">{{JLPT}}</span>{{/JLPT}}{{#PartOfSpeech}}<span class="yk-pos">{{PartOfSpeech}}</span>{{/PartOfSpeech}}</div>
  <div class="yk-word">{{Japanese}}</div>
  {{#ExampleJapanese}}<div class="yk-example-front">{{ExampleJapanese}}</div>{{/ExampleJapanese}}
</div>`,
    backHtml: `<div class="yk-card">
  <div class="yk-meta">{{#JLPT}}<span class="yk-pill">{{JLPT}}</span>{{/JLPT}}{{#PartOfSpeech}}<span class="yk-pos">{{PartOfSpeech}}</span>{{/PartOfSpeech}}</div>
  <div class="yk-word">{{Japanese}}</div>
  <div class="yk-reading">{{Reading}}{{#Furigana}} · {{Furigana}}{{/Furigana}}</div>
  {{#SinoVietnamese}}<div class="yk-sinovi">{{SinoVietnamese}}</div>{{/SinoVietnamese}}
  <hr class="yk-divider" />
  {{#Vietnamese}}<div class="yk-vi">{{Vietnamese}}</div>{{/Vietnamese}}
  {{#English}}<div class="yk-en">{{English}}</div>{{/English}}
  {{#ExampleJapanese}}
  <div class="yk-example">
    <div class="yk-ex-ja">{{ExampleJapanese}}</div>
    {{#ExampleVietnamese}}<div class="yk-ex-vi">{{ExampleVietnamese}}</div>{{/ExampleVietnamese}}
    {{#ExampleEnglish}}<div class="yk-ex-en">{{ExampleEnglish}}</div>{{/ExampleEnglish}}
  </div>
  {{/ExampleJapanese}}
  {{#Source}}<div class="yk-source">{{Source}}</div>{{/Source}}
  {{#Tags}}<div class="yk-tags">{{Tags}}</div>{{/Tags}}
</div>`,
    css: `.card { background: #101c2b; color: #f3efe6; font-family: "Inter", "Be Vietnam Pro", system-ui, sans-serif; padding: 24px; }
.yk-card { max-width: 560px; margin: 0 auto; background: #17273b; border: 1px solid #304963; border-radius: 12px; padding: 22px; text-align: center; }
.yk-meta { display: flex; justify-content: center; gap: 8px; margin-bottom: 10px; font-size: 12px; color: #8196ac; }
.yk-pill { background: #243b53; color: #e9d7ad; padding: 2px 8px; border-radius: 999px; font-weight: 600; }
.yk-word { font-family: "Noto Serif JP", serif; font-size: 40px; font-weight: 600; color: #f3efe6; }
.yk-reading { margin-top: 6px; font-size: 16px; color: #e9d7ad; }
.yk-sinovi { margin-top: 4px; font-size: 13px; color: #8196ac; letter-spacing: 0.04em; }
.yk-divider { border: none; border-top: 1px solid #243b53; margin: 16px 0; }
.yk-vi { font-size: 19px; font-weight: 600; color: #f3efe6; margin-bottom: 6px; }
.yk-en { font-size: 14px; color: #c9d4e0; }
.yk-example { margin-top: 14px; padding: 12px; border-radius: 8px; background: #101c2b; text-align: left; }
.yk-ex-ja { font-size: 15px; margin-bottom: 4px; }
.yk-ex-vi { font-size: 13.5px; color: #e9d7ad; }
.yk-ex-en { font-size: 12.5px; color: #8196ac; }
.yk-source, .yk-tags { margin-top: 10px; font-size: 11.5px; color: #8196ac; }`,
  };
}
