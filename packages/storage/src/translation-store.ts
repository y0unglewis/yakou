import type {
  DailyUsageRecord,
  QuotaUsageStore,
  TranslationCacheEntry,
  TranslationCacheStore,
} from '@yakou/translation-engine';
import type { YakouDatabase } from './db.js';

export class DexieTranslationCacheStore implements TranslationCacheStore {
  constructor(private readonly db: YakouDatabase) {}

  async get(key: string): Promise<TranslationCacheEntry | undefined> {
    return this.db.translationCache.get(key);
  }

  async set(entry: TranslationCacheEntry, maxEntries: number): Promise<void> {
    await this.db.translationCache.put(entry);
    const total = await this.db.translationCache.count();
    if (total > maxEntries) {
      const toRemove = total - maxEntries;
      const oldest = await this.db.translationCache.orderBy('createdAt').limit(toRemove).primaryKeys();
      if (oldest.length > 0) {
        await this.db.translationCache.bulkDelete(oldest);
      }
    }
  }

  async delete(key: string): Promise<void> {
    await this.db.translationCache.delete(key);
  }

  async clear(): Promise<void> {
    await this.db.translationCache.clear();
  }

  async count(): Promise<number> {
    return this.db.translationCache.count();
  }
}

export class DexieQuotaUsageStore implements QuotaUsageStore {
  constructor(private readonly db: YakouDatabase) {}

  async get(dateKey: string): Promise<DailyUsageRecord | undefined> {
    return this.db.translationUsage.get(dateKey);
  }

  async put(record: DailyUsageRecord): Promise<void> {
    await this.db.translationUsage.put(record);
  }
}
