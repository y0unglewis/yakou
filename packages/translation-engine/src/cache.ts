import type {
  TranslationCachePolicy,
  TranslationOperation,
  TranslationProviderId,
  TranslationResult,
  TranslationTargetLanguage,
} from '@yakou/shared-types';
import { DEFAULT_TRANSLATION_CACHE_POLICY } from '@yakou/shared-types';

export const TRANSLATION_CACHE_SCHEMA_VERSION = 'v1';

export interface TranslationCacheEntry {
  key: string;
  providerId: TranslationProviderId;
  modelName: string;
  createdAt: number;
  expiresAt: number;
  value: TranslationResult;
}

export interface TranslationCacheStore {
  get(key: string): Promise<TranslationCacheEntry | undefined>;
  set(entry: TranslationCacheEntry, maxEntries: number): Promise<void>;
  delete(key: string): Promise<void>;
  clear(): Promise<void>;
  count(): Promise<number>;
}

export class MemoryTranslationCacheStore implements TranslationCacheStore {
  private readonly map = new Map<string, TranslationCacheEntry>();

  async get(key: string): Promise<TranslationCacheEntry | undefined> {
    const item = this.map.get(key);
    if (!item) return undefined;
    // Refresh recency (LRU)
    this.map.delete(key);
    this.map.set(key, item);
    return item;
  }

  async set(entry: TranslationCacheEntry, maxEntries: number): Promise<void> {
    if (this.map.has(entry.key)) {
      this.map.delete(entry.key);
    }
    this.map.set(entry.key, entry);
    while (this.map.size > maxEntries) {
      const oldest = this.map.keys().next().value;
      if (oldest === undefined) break;
      this.map.delete(oldest);
    }
  }

  async delete(key: string): Promise<void> {
    this.map.delete(key);
  }

  async clear(): Promise<void> {
    this.map.clear();
  }

  async count(): Promise<number> {
    return this.map.size;
  }
}

export function buildTranslationCacheKey(params: {
  providerId: TranslationProviderId;
  modelName?: string;
  operation: TranslationOperation;
  targets: TranslationTargetLanguage[];
  text: string;
  contextSentence?: string;
}): string {
  const sortedTargets = [...new Set(params.targets)].sort().join(',');
  const normText = params.text.normalize('NFKC').trim();
  const normCtx = (params.contextSentence ?? '').normalize('NFKC').trim();
  return JSON.stringify([
    TRANSLATION_CACHE_SCHEMA_VERSION,
    params.providerId,
    params.modelName ?? '',
    params.operation,
    sortedTargets,
    normText,
    normCtx,
  ]);
}

export class TranslationCache {
  private readonly store: TranslationCacheStore;
  private policy: TranslationCachePolicy;
  private hits = 0;
  private misses = 0;

  constructor(store?: TranslationCacheStore, policy?: Partial<TranslationCachePolicy>) {
    this.store = store ?? new MemoryTranslationCacheStore();
    this.policy = { ...DEFAULT_TRANSLATION_CACHE_POLICY, ...policy };
  }

  updatePolicy(policy: Partial<TranslationCachePolicy>): void {
    this.policy = { ...this.policy, ...policy };
  }

  getPolicy(): TranslationCachePolicy {
    return { ...this.policy };
  }

  async get(key: string, now = Date.now()): Promise<TranslationResult | undefined> {
    if (!this.policy.enabled) {
      this.misses += 1;
      return undefined;
    }
    const entry = await this.store.get(key);
    if (!entry) {
      this.misses += 1;
      return undefined;
    }
    if (entry.expiresAt <= now) {
      await this.store.delete(key);
      this.misses += 1;
      return undefined;
    }
    this.hits += 1;
    return { ...entry.value, cached: true, elapsedMs: 0 };
  }

  async set(
    key: string,
    value: TranslationResult,
    now = Date.now(),
  ): Promise<void> {
    if (!this.policy.enabled) return;
    const ttlMs = Math.max(1, this.policy.ttlDays) * 24 * 60 * 60 * 1000;
    const entry: TranslationCacheEntry = {
      key,
      providerId: value.providerId,
      modelName: value.modelName ?? '',
      createdAt: now,
      expiresAt: now + ttlMs,
      value: { ...value, cached: false },
    };
    await this.store.set(entry, this.policy.maxEntries);
  }

  async clear(): Promise<void> {
    await this.store.clear();
  }

  async count(): Promise<number> {
    return this.store.count();
  }

  getStats(): { hits: number; misses: number } {
    return { hits: this.hits, misses: this.misses };
  }
}
