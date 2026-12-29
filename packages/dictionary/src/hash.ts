import { normalizeLookupKey } from '@yakou/japanese-engine';

const utf8Encoder = new TextEncoder();

/**
 * Deterministic 32-bit FNV-1a hash over UTF-8 bytes.
 * Must stay identical to scripts/dictionary/build-dictionary.mjs.
 */
export function fnv1a32(input: string, seed = 0x811c9dc5): number {
  const bytes = utf8Encoder.encode(input);
  let hash = seed >>> 0;
  for (let i = 0; i < bytes.length; i++) {
    hash ^= bytes[i]!;
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

export function getVocabShardIndex(key: string, shardCount: number): number {
  return fnv1a32(normalizeLookupKey(key)) % shardCount;
}

export function getKanjiShardIndex(char: string, kanjiShardCount: number): number {
  const cp = char.codePointAt(0) ?? 0;
  return cp % kanjiShardCount;
}

export function formatShardPath(
  kind: 'vocab' | 'kanji',
  index: number,
  options?: { shardCount?: number; compression?: 'gzip' | 'none' },
): string {
  const width = (options?.shardCount ?? 64) >= 100 ? 3 : 2;
  const ext = options?.compression === 'gzip' ? '.json.gz' : '.json';
  return `${kind}/shard-${String(index).padStart(width, '0')}${ext}`;
}
