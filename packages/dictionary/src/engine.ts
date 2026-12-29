import type {
  DictionaryEntry,
  DictionaryManifest,
  KanjiEntry,
  KanjiShard,
  LookupCandidate,
  LookupResponse,
  MatchType,
  VocabShard,
} from '@yakou/shared-types';
import {
  buildRubySegments,
  containsJapanese,
  deinflect,
  isLikelySentence,
  isPosCompatible,
  normalizeJapaneseText,
  normalizeLookupKey,
  tokenizeJapanese,
} from '@yakou/japanese-engine';
import { BloomFilter } from './bloom.js';
import { gunzipJson, hydrateVocabShard } from './codec.js';
import { BoundedLruCache } from './lru.js';
import { formatShardPath, getKanjiShardIndex, getVocabShardIndex } from './hash.js';

export interface DictionaryEngineOptions {
  loadJson: (relativePath: string) => Promise<unknown>;
  loadBinary?: (relativePath: string) => Promise<Uint8Array>;
  maxVocabShards?: number;
  maxKanjiShards?: number;
}

interface HydratedVocabShard {
  keys: Record<string, string[]>;
  entries: Record<string, DictionaryEntry>;
}

export class ShardedDictionaryEngine {
  private readonly loadJson: (relativePath: string) => Promise<unknown>;
  private readonly loadBinary?: (relativePath: string) => Promise<Uint8Array>;
  private readonly vocabCache: BoundedLruCache<number, HydratedVocabShard>;
  private readonly kanjiCache: BoundedLruCache<number, KanjiShard>;
  private readonly inflightVocab = new Map<number, Promise<HydratedVocabShard>>();
  private readonly inflightKanji = new Map<number, Promise<KanjiShard>>();
  private manifest: DictionaryManifest | null = null;
  private bloom: BloomFilter | null = null;
  private initPromise: Promise<DictionaryManifest> | null = null;
  private initError: string | null = null;
  private bloomRejections = 0;
  private bloomPasses = 0;

  constructor(options: DictionaryEngineOptions) {
    this.loadJson = options.loadJson;
    this.loadBinary = options.loadBinary;
    this.vocabCache = new BoundedLruCache(options.maxVocabShards ?? 24);
    this.kanjiCache = new BoundedLruCache(options.maxKanjiShards ?? 8);
  }

  async init(): Promise<DictionaryManifest> {
    if (this.manifest) return this.manifest;
    if (this.initPromise) return this.initPromise;

    this.initError = null;
    this.initPromise = (async () => {
      try {
        const raw = (await this.loadJson('manifest.json')) as DictionaryManifest;
        if (
          !raw ||
          typeof raw !== 'object' ||
          typeof raw.shardCount !== 'number' ||
          typeof raw.kanjiShardCount !== 'number'
        ) {
          throw new Error('Invalid dictionary manifest format.');
        }

        if (raw.bloom && this.loadBinary) {
          const bits = await this.loadBinary(raw.bloom.file);
          this.bloom = new BloomFilter(
            bits,
            raw.bloom.bitLength,
            raw.bloom.hashCount,
            raw.bloom.itemCount,
          );
        }

        this.manifest = raw;
        return raw;
      } catch (err) {
        this.initError = err instanceof Error ? err.message : String(err);
        this.initPromise = null;
        throw err;
      }
    })();

    return this.initPromise;
  }

  getManifest(): DictionaryManifest | null {
    return this.manifest;
  }

  getInitError(): string | null {
    return this.initError;
  }

  getStats() {
    const vStats = this.vocabCache.stats();
    const kStats = this.kanjiCache.stats();
    const vTotal = vStats.hits + vStats.misses;
    const kTotal = kStats.hits + kStats.misses;
    return {
      initialized: this.manifest !== null,
      initError: this.initError,
      schemaVersion: this.manifest?.schemaVersion ?? null,
      compression: this.manifest?.compression ?? 'none',
      bloomBytes: this.bloom?.byteLength ?? 0,
      bloomPasses: this.bloomPasses,
      bloomRejections: this.bloomRejections,
      vocabCache: {
        ...vStats,
        hitRatio: vTotal > 0 ? Number((vStats.hits / vTotal).toFixed(4)) : 0,
      },
      kanjiCache: {
        ...kStats,
        hitRatio: kTotal > 0 ? Number((kStats.hits / kTotal).toFixed(4)) : 0,
      },
      counts: this.manifest?.counts ?? null,
    };
  }

  private async readShardJson<T>(relativePath: string, compressed: boolean): Promise<T> {
    if (compressed) {
      if (!this.loadBinary) {
        throw new Error(`loadBinary is required to read compressed shard: ${relativePath}`);
      }
      const bytes = await this.loadBinary(relativePath);
      return (await gunzipJson(bytes)) as T;
    }
    return (await this.loadJson(relativePath)) as T;
  }

  private async getVocabShard(index: number): Promise<HydratedVocabShard> {
    const cached = this.vocabCache.get(index);
    if (cached) return cached;

    const inflight = this.inflightVocab.get(index);
    if (inflight) return inflight;

    const manifest = this.manifest!;
    const compressed = manifest.compression === 'gzip';
    const relPath = formatShardPath('vocab', index, {
      shardCount: manifest.shardCount,
      compression: compressed ? 'gzip' : 'none',
    });

    const promise = (async () => {
      try {
        const raw = await this.readShardJson<VocabShard>(relPath, compressed);
        const hydrated = hydrateVocabShard(raw);
        this.vocabCache.set(index, hydrated);
        return hydrated;
      } finally {
        this.inflightVocab.delete(index);
      }
    })();

    this.inflightVocab.set(index, promise);
    return promise;
  }

  private async getKanjiShard(index: number): Promise<KanjiShard> {
    const cached = this.kanjiCache.get(index);
    if (cached) return cached;

    const inflight = this.inflightKanji.get(index);
    if (inflight) return inflight;

    const manifest = this.manifest!;
    const compressed = manifest.compression === 'gzip';
    const relPath = formatShardPath('kanji', index, {
      shardCount: manifest.kanjiShardCount,
      compression: compressed ? 'gzip' : 'none',
    });

    const promise = (async () => {
      try {
        const shard = await this.readShardJson<KanjiShard>(relPath, compressed);
        const safeShard: KanjiShard = shard ?? {};
        this.kanjiCache.set(index, safeShard);
        return safeShard;
      } finally {
        this.inflightKanji.delete(index);
      }
    })();

    this.inflightKanji.set(index, promise);
    return promise;
  }

  private mightContainKey(normKey: string): boolean {
    if (!this.bloom) return true;
    const hit = this.bloom.mightContain(normKey);
    if (hit) this.bloomPasses += 1;
    else this.bloomRejections += 1;
    return hit;
  }

  private async lookupExactKey(rawKey: string): Promise<DictionaryEntry[]> {
    const manifest = await this.init();
    const norm = normalizeLookupKey(rawKey);
    if (!norm) return [];
    // Pre-filter via compact Bloom filter before touching any shard
    if (!this.mightContainKey(norm)) return [];

    const shardIdx = getVocabShardIndex(norm, manifest.shardCount);
    const shard = await this.getVocabShard(shardIdx);
    const ids = shard.keys[norm];
    if (!ids || ids.length === 0) return [];
    const entries: DictionaryEntry[] = [];
    for (const id of ids) {
      const entry = shard.entries[id];
      if (entry) entries.push(entry);
    }
    return entries;
  }

  async lookupKanji(characters: string[]): Promise<KanjiEntry[]> {
    if (characters.length === 0) return [];
    const manifest = await this.init();
    const unique = [...new Set(characters)];
    const shardIndices = new Set<number>();
    for (const ch of unique) {
      shardIndices.add(getKanjiShardIndex(ch, manifest.kanjiShardCount));
    }

    const shards = new Map<number, KanjiShard>();
    await Promise.all(
      [...shardIndices].map(async (idx) => {
        shards.set(idx, await this.getKanjiShard(idx));
      }),
    );

    const results: KanjiEntry[] = [];
    for (const ch of unique) {
      const shard = shards.get(getKanjiShardIndex(ch, manifest.kanjiShardCount));
      const entry = shard?.[ch];
      if (entry) {
        results.push(entry);
      } else {
        results.push({
          character: ch,
          sinoVi: [],
          onReadings: [],
          kunReadings: [],
          meaningsEn: [],
        });
      }
    }
    return results;
  }

  private async findWordCandidates(
    surface: string,
    limit: number,
    allowPrefixFallback: boolean,
  ): Promise<LookupCandidate[]> {
    const normalized = normalizeJapaneseText(surface);
    const normKey = normalizeLookupKey(normalized);
    if (!normKey) return [];

    const deinflected = deinflect(normKey);
    const bestByEntry = new Map<
      string,
      {
        entry: DictionaryEntry;
        matchType: MatchType;
        score: number;
        matchedTerm: string;
        reasons: string[];
      }
    >();

    const evaluateEntries = (
      entries: DictionaryEntry[],
      term: string,
      reasons: string[],
      rulesMask: number,
      isPrefix: boolean,
    ) => {
      for (const entry of entries) {
        const isDeinflected = reasons.length > 0;
        if (isDeinflected && !isPosCompatible(entry.pos, rulesMask)) {
          continue;
        }

        const exactHeadword =
          entry.headword === normalized || entry.altHeadwords.includes(normalized);
        const exactKeyHeadword =
          normalizeLookupKey(entry.headword) === term ||
          entry.altHeadwords.some((h) => normalizeLookupKey(h) === term);
        const exactReading = normalizeLookupKey(entry.reading) === term;

        let matchType: MatchType;
        let score: number;

        if (isPrefix) {
          matchType = 'prefix';
          score = 40 + Math.min(20, term.length * 3);
        } else if (!isDeinflected && exactHeadword) {
          matchType = 'exact';
          score = 120;
        } else if (!isDeinflected && exactKeyHeadword) {
          matchType = 'exact';
          score = 110;
        } else if (!isDeinflected && exactReading) {
          matchType = 'reading';
          score = 100;
        } else {
          matchType = 'deinflected';
          score = Math.max(55, 92 - reasons.length * 6);
          if (entry.headword === term || entry.reading === term) score += 4;
        }

        if (entry.isCommon) score += 6;
        if (entry.senses.some((s) => s.meaningsVi.length > 0)) score += 5;
        if (entry.jlptLevel) score += 3;

        const existing = bestByEntry.get(entry.id);
        if (!existing || score > existing.score) {
          bestByEntry.set(entry.id, { entry, matchType, score, matchedTerm: term, reasons });
        }
      }
    };

    // Deduplicate candidate stems and filter through Bloom filter before any shard I/O
    const uniqueStems = [...new Set(deinflected.map((d) => normalizeLookupKey(d.term)).filter(Boolean))];
    const survivingStems = uniqueStems.filter((stem) => this.mightContainKey(stem));

    const manifest = this.manifest!;
    const entriesByTerm = new Map<string, DictionaryEntry[]>();

    // Group surviving stems by shard index to deduplicate concurrent shard fetches
    const stemsByShard = new Map<number, string[]>();
    for (const stem of survivingStems) {
      const idx = getVocabShardIndex(stem, manifest.shardCount);
      const list = stemsByShard.get(idx) ?? [];
      list.push(stem);
      stemsByShard.set(idx, list);
    }

    await Promise.all(
      [...stemsByShard.entries()].map(async ([shardIdx, stems]) => {
        const shard = await this.getVocabShard(shardIdx);
        for (const stem of stems) {
          const ids = shard.keys[stem];
          if (!ids || ids.length === 0) continue;
          const entries: DictionaryEntry[] = [];
          for (const id of ids) {
            const entry = shard.entries[id];
            if (entry) entries.push(entry);
          }
          if (entries.length > 0) entriesByTerm.set(stem, entries);
        }
      }),
    );

    for (const d of deinflected) {
      const stem = normalizeLookupKey(d.term);
      const entries = entriesByTerm.get(stem);
      if (entries && entries.length > 0) {
        evaluateEntries(entries, d.term, d.reasons, d.rules, false);
      }
    }

    // Prefix fallback when nothing matched (e.g. trailing particles like 食べるよ)
    if (bestByEntry.size === 0 && allowPrefixFallback && normKey.length > 1) {
      const maxLen = Math.min(normKey.length - 1, 10);
      for (let len = maxLen; len >= 1; len--) {
        const prefix = normKey.slice(0, len);
        const prefixDeinflected = deinflect(prefix, 3);
        let foundAtLen = false;
        for (const d of prefixDeinflected) {
          const entries = await this.lookupExactKey(d.term);
          if (entries.length > 0) {
            evaluateEntries(entries, d.term, d.reasons, d.rules, d.reasons.length === 0);
            foundAtLen = true;
          }
        }
        if (foundAtLen) break;
      }
    }

    const sorted = [...bestByEntry.values()]
      .sort((a, b) => b.score - a.score || a.entry.id.localeCompare(b.entry.id))
      .slice(0, limit);

    const neededKanji = new Set<string>();
    for (const item of sorted) {
      for (const ch of item.entry.kanji) neededKanji.add(ch);
    }
    const kanjiList = await this.lookupKanji([...neededKanji]);
    const kanjiMap = new Map(kanjiList.map((k) => [k.character, k]));

    return sorted.map((item) => ({
      entry: item.entry,
      matchType: item.matchType,
      score: item.score,
      matchedTerm: item.matchedTerm,
      ...(item.reasons.length > 0
        ? {
            deinflection: {
              surface: normalized,
              baseForm: item.matchedTerm,
              reasons: item.reasons,
            },
          }
        : {}),
      ruby: buildRubySegments(item.entry.headword, item.entry.reading),
      kanjiDetails: item.entry.kanji
        .map((ch) => kanjiMap.get(ch))
        .filter((k): k is KanjiEntry => k !== undefined),
    }));
  }

  /**
   * Lightweight span lookup for interactive chapter tokenization.
   * Reuses the Bloom filter, deinflector, and hydrated vocab shard LRU WITHOUT loading Kanji shards.
   */
  async lookupTokenSpan(span: string): Promise<{
    found: boolean;
    entryId?: string;
    baseForm?: string;
    reading?: string;
    pos?: string[];
    jlptLevel?: string;
    hasVi?: boolean;
  } | null> {
    const normalized = normalizeJapaneseText(span);
    const normKey = normalizeLookupKey(normalized);
    if (!normKey) return null;

    const manifest = await this.init();
    const deinflected = deinflect(normKey);
    const uniqueStems = [...new Set(deinflected.map((d) => normalizeLookupKey(d.term)).filter(Boolean))];
    const survivingStems = uniqueStems.filter((stem) => this.mightContainKey(stem));
    if (survivingStems.length === 0) return null;

    const stemsByShard = new Map<number, string[]>();
    for (const stem of survivingStems) {
      const idx = getVocabShardIndex(stem, manifest.shardCount);
      const list = stemsByShard.get(idx) ?? [];
      list.push(stem);
      stemsByShard.set(idx, list);
    }

    const entriesByTerm = new Map<string, DictionaryEntry[]>();
    await Promise.all(
      [...stemsByShard.entries()].map(async ([shardIdx, stems]) => {
        const shard = await this.getVocabShard(shardIdx);
        for (const stem of stems) {
          const ids = shard.keys[stem];
          if (!ids || ids.length === 0) continue;
          const entries: DictionaryEntry[] = [];
          for (const id of ids) {
            const entry = shard.entries[id];
            if (entry) entries.push(entry);
          }
          if (entries.length > 0) entriesByTerm.set(stem, entries);
        }
      }),
    );

    let best: { entry: DictionaryEntry; score: number; isDeinflected: boolean } | null = null;
    for (const d of deinflected) {
      const stem = normalizeLookupKey(d.term);
      const entries = entriesByTerm.get(stem);
      if (!entries) continue;
      const isDeinflected = d.reasons.length > 0;
      for (const entry of entries) {
        if (isDeinflected && !isPosCompatible(entry.pos, d.rules)) continue;
        let score = isDeinflected
          ? Math.max(55, 92 - d.reasons.length * 6)
          : entry.headword === normalized || entry.altHeadwords.includes(normalized)
            ? 120
            : normalizeLookupKey(entry.reading) === stem
              ? 100
              : 110;
        if (entry.isCommon) score += 6;
        if (entry.senses.some((s) => s.meaningsVi.length > 0)) score += 5;
        if (!best || score > best.score) {
          best = { entry, score, isDeinflected };
        }
      }
    }

    if (!best) return null;
    if (normalized.length === 1 && best.isDeinflected) return null;
    return {
      found: true,
      entryId: best.entry.id,
      baseForm: best.entry.headword,
      reading: best.entry.reading,
      pos: best.entry.pos,
      ...(best.entry.jlptLevel ? { jlptLevel: best.entry.jlptLevel } : {}),
      hasVi: best.entry.senses.some((s) => s.meaningsVi.length > 0),
    };
  }

  async lookup(rawQuery: string, options?: { limit?: number }): Promise<LookupResponse> {
    const start = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const elapsed = () =>
      Number(
        ((typeof performance !== 'undefined' ? performance.now() : Date.now()) - start).toFixed(3),
      );

    const normalizedQuery = normalizeJapaneseText(rawQuery);
    if (!normalizedQuery) {
      return {
        query: rawQuery,
        normalizedQuery: '',
        isSentence: false,
        status: 'empty',
        candidates: [],
        tokens: [],
        elapsedMs: elapsed(),
      };
    }

    if (!containsJapanese(normalizedQuery)) {
      return {
        query: rawQuery,
        normalizedQuery,
        isSentence: false,
        status: 'non_japanese',
        candidates: [],
        tokens: [],
        elapsedMs: elapsed(),
      };
    }

    try {
      await this.init();
    } catch (err) {
      return {
        query: rawQuery,
        normalizedQuery,
        isSentence: false,
        status: 'error',
        candidates: [],
        tokens: [],
        elapsedMs: elapsed(),
        errorMessage: err instanceof Error ? err.message : 'Dictionary initialization failed.',
      };
    }

    const limit = options?.limit ?? 6;
    const isSentence = isLikelySentence(normalizedQuery);

    if (isSentence) {
      const tokens = await tokenizeJapanese(normalizedQuery, async (span) => {
        const matches = await this.findWordCandidates(span, 1, false);
        const top = matches[0];
        if (!top) return null;
        if (span.length === 1 && top.matchType === 'deinflected') return null;
        return {
          found: true,
          entryId: top.entry.id,
          baseForm: top.entry.headword,
          reading: top.entry.reading,
        };
      });

      const firstFound = tokens.find((t) => t.found && t.surface.length >= 1);
      const candidates = firstFound
        ? await this.findWordCandidates(firstFound.surface, limit, false)
        : [];

      return {
        query: rawQuery,
        normalizedQuery,
        isSentence: true,
        status: candidates.length > 0 || tokens.some((t) => t.found) ? 'ok' : 'not_found',
        candidates,
        tokens,
        elapsedMs: elapsed(),
      };
    }

    const candidates = await this.findWordCandidates(normalizedQuery, limit, true);
    return {
      query: rawQuery,
      normalizedQuery,
      isSentence: false,
      status: candidates.length > 0 ? 'ok' : 'not_found',
      candidates,
      tokens: [],
      elapsedMs: elapsed(),
    };
  }
}
