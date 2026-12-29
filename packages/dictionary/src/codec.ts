import type {
  CompactDictionaryEntry,
  DictionaryEntry,
  KanjiEntry,
  VocabShard,
} from '@yakou/shared-types';

/**
 * Cross-runtime gzip JSON decoder using the Web standard DecompressionStream API
 * (supported natively in Chrome MV3 service workers, modern browsers, and Node 22).
 */
export async function gunzipJson(bytes: Uint8Array): Promise<unknown> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('DecompressionStream is not available in this runtime.');
  }
  const stream = new DecompressionStream('gzip');
  const writer = stream.writable.getWriter();
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  void writer.write(copy).then(() => writer.close());
  const text = await new Response(stream.readable).text();
  return JSON.parse(text);
}

export function hydrateEntry(raw: DictionaryEntry | CompactDictionaryEntry): DictionaryEntry {
  return {
    id: raw.id,
    headword: raw.headword,
    reading: raw.reading,
    altHeadwords: raw.altHeadwords ?? [],
    altReadings: raw.altReadings ?? [],
    kanji: raw.kanji ?? [],
    pos: raw.pos,
    ...(raw.jlptLevel ? { jlptLevel: raw.jlptLevel } : {}),
    isCommon: raw.isCommon ?? false,
    sources: raw.sources ?? ['JMdict_e'],
    senses: raw.senses.map((s) => ({
      senseNumber: s.senseNumber,
      pos: s.pos,
      meaningsEn: s.meaningsEn,
      meaningsVi: s.meaningsVi ?? [],
      viStatus: s.viStatus ?? 'unavailable',
      ...(s.viProvenance ? { viProvenance: s.viProvenance } : {}),
      ...(s.viLicense ? { viLicense: s.viLicense } : {}),
      ...(s.usageNote ? { usageNote: s.usageNote } : {}),
      ...(s.example ? { example: s.example } : {}),
    })),
  };
}

export function hydrateVocabShard(raw: VocabShard): {
  keys: Record<string, string[]>;
  entries: Record<string, DictionaryEntry>;
} {
  const entries: Record<string, DictionaryEntry> = {};
  for (const [id, entry] of Object.entries(raw.entries ?? {})) {
    entries[id] = hydrateEntry(entry);
  }
  return {
    keys: raw.keys ?? {},
    entries,
  };
}

export function hydrateKanjiShard(raw: Record<string, KanjiEntry>): Record<string, KanjiEntry> {
  return raw ?? {};
}
