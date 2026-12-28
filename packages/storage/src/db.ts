import Dexie, { type EntityTable } from 'dexie';
import type { AuthorizedOrigin, VocabularyItem, YakouSettings } from '@yakou/shared-types';
import type { DailyUsageRecord, TranslationCacheEntry } from '@yakou/translation-engine';

export interface SettingsRow {
  key: 'app';
  value: YakouSettings;
  updatedAt: string;
}

export class YakouDatabase extends Dexie {
  vocabulary!: EntityTable<VocabularyItem, 'id'>;
  settings!: EntityTable<SettingsRow, 'key'>;
  authorizedOrigins!: EntityTable<AuthorizedOrigin, 'origin'>;
  translationCache!: EntityTable<TranslationCacheEntry, 'key'>;
  translationUsage!: EntityTable<DailyUsageRecord, 'dateKey'>;

  constructor(name = 'yakou_local_db') {
    super(name);

    // Schema v1: initial Phase 0 foundation
    this.version(1).stores({
      vocabulary: 'id, &dedupeKey, headword, reading, createdAt',
      settings: 'key',
      authorizedOrigins: 'origin, enabledAt',
    });

    // Schema v2: adds JLPT level, updatedAt, and multi-entry tags index with upgrade migration
    this.version(2)
      .stores({
        vocabulary: 'id, &dedupeKey, headword, reading, jlptLevel, *tags, createdAt, updatedAt',
        settings: 'key',
        authorizedOrigins: 'origin, enabledAt',
      })
      .upgrade(async (tx) => {
        await tx
          .table('vocabulary')
          .toCollection()
          .modify((row: Partial<VocabularyItem>) => {
            if (!row.updatedAt) {
              row.updatedAt = row.createdAt ?? new Date().toISOString();
            }
            if (!Array.isArray(row.tags)) {
              row.tags = [];
            }
            if (!Array.isArray(row.sinoVi)) {
              row.sinoVi = [];
            }
            if (!Array.isArray(row.pos)) {
              row.pos = [];
            }
            if (!row.viStatus) {
              row.viStatus =
                Array.isArray(row.meaningsVi) && row.meaningsVi.length > 0
                  ? 'human-reviewed'
                  : 'unavailable';
            }
          });
      });

    // Schema v3: adds opt-in persistent translation cache & local daily usage counters
    this.version(3).stores({
      vocabulary: 'id, &dedupeKey, headword, reading, jlptLevel, *tags, createdAt, updatedAt',
      settings: 'key',
      authorizedOrigins: 'origin, enabledAt',
      translationCache: 'key, providerId, createdAt, expiresAt',
      translationUsage: 'dateKey',
    });
  }
}

export function createYakouDatabase(name = 'yakou_local_db'): YakouDatabase {
  return new YakouDatabase(name);
}
