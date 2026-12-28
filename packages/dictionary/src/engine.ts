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
import { BoundedLruCache } from './lru.js';
import { formatShardPath, getKanjiShardIndex, getVocabShardIndex } from './hash.js';

export interface DictionaryEngineOptions {
  loadJson: (relativePath: string) => Promise<unknown>;
  maxVocabShards?: number;
  maxKanjiShards?: number;
}

export class ShardedDictionaryEngine {
  private readonly loadJson: (relativePath: string) => Promise<unknown>;
  private readonly vocabCache: BoundedLruCache<number, VocabShard>;
  private readonly kanjiCache: BoundedLruCache<number, KanjiShard>;
  private readonly inflightVocab = new Map<number, Promise<VocabShard>>();
  private readonly inflightKanji = new Map<number, Promise<KanjiShard>>();
  private manifest: DictionaryManifest | null = null;
  private initPromise: Promise<DictionaryManifest> | null = null;
  private initError: string | null = null;

  constructor(options: DictionaryEngineOptions) {
    this.loadJson = options.loadJson;
    this.vocabCache = new BoundedLruCache(options.maxVocabShards ?? 16);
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
    return {
      initialized: this.manifest !== null,
      initError: this.initError,
      vocabCache: this.vocabCache.stats(),
      kanjiCache: this.kanjiCache.stats(),
      counts: this.manifest?.counts ?? null,
    };
  }

  private async getVocabShard(index: number): Promise<VocabShard> {
    const cached = this.vocabCache.get(index);
    if (cached) return cached;

    const inflight = this.inflightVocab.get(index);
    if (inflight) return inflight;

    const promise = (async () => {
      try {
        const shard = (await this.loadJson(formatShardPath('vocab', index))) as VocabShard;
        const safeShard: VocabShard = shard ?? { keys: {}, entries: {} };
        this.vocabCache.set(index, safeShard);
        return safeShard;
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

    const promise = (async () => {
      try {
        const shard = (await this.loadJson(formatShardPath('kanji', index))) as KanjiShard;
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

  private async lookupExactKey(rawKey: string): Promise<DictionaryEntry[]> {
    const manifest = await this.init();
    const norm = normalizeLookupKey(rawKey);
    if (!norm) return [];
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
        // Represent unavailable kanji metadata explicitly rather than fabricating readings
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

    // Generate deinflected candidate stems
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
          bestByEntry.set(entry.id, {
            entry,
            matchType,
            score,
            matchedTerm: term,
            reasons,
          });
        }
      }
    };

    // Fetch all unique candidate stems in parallel batches (only touching needed shards)
    const uniqueStems = [...new Set(deinflected.map((d) => d.term))];
    const entriesByTerm = new Map<string, DictionaryEntry[]>();
    await Promise.all(
      uniqueStems.map(async (term) => {
        entriesByTerm.set(term, await this.lookupExactKey(term));
      }),
    );

    for (const d of deinflected) {
      const entries = entriesByTerm.get(d.term);
      if (entries && entries.length > 0) {
        evaluateEntries(entries, d.term, d.reasons, d.rules, false);
      }
    }

    // If nothing matched and prefix fallback is allowed (e.g. trailing particles like 食べるよ)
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

    // Fetch kanji details only for returned candidates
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
        // Avoid matching single-kana bogus deinflections as full words unless exact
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
