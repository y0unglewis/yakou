import Dexie, { type EntityTable } from 'dexie';
import type {
  AuthorizedOrigin,
  OcrAttachment,
  ReaderBookmark,
  ReaderChapter,
  ReaderDocument,
  ReaderPreferences,
  ReaderSessionLog,
  ReaderWordOverride,
  SrsCard,
  SrsDeck,
  SrsNote,
  SrsReviewLog,
  SrsStudySession,
  VocabularyItem,
  YakouSettings,
} from '@yakou/shared-types';
import type { DailyUsageRecord, TranslationCacheEntry } from '@yakou/translation-engine';

export interface SettingsRow {
  key: 'app' | 'reader_prefs';
  value: YakouSettings | ReaderPreferences;
  updatedAt: string;
}

export class YakouDatabase extends Dexie {
  vocabulary!: EntityTable<VocabularyItem, 'id'>;
  settings!: EntityTable<SettingsRow, 'key'>;
  authorizedOrigins!: EntityTable<AuthorizedOrigin, 'origin'>;
  translationCache!: EntityTable<TranslationCacheEntry, 'key'>;
  translationUsage!: EntityTable<DailyUsageRecord, 'dateKey'>;
  decks!: EntityTable<SrsDeck, 'id'>;
  srsNotes!: EntityTable<SrsNote, 'id'>;
  srsCards!: EntityTable<SrsCard, 'id'>;
  reviewLogs!: EntityTable<SrsReviewLog, 'id'>;
  studySessions!: EntityTable<SrsStudySession, 'id'>;
  readerDocuments!: EntityTable<ReaderDocument, 'id'>;
  readerChapters!: EntityTable<ReaderChapter, 'id'>;
  readerBookmarks!: EntityTable<ReaderBookmark, 'id'>;
  readerWordOverrides!: EntityTable<ReaderWordOverride, 'dedupeKey'>;
  readerSessions!: EntityTable<ReaderSessionLog, 'id'>;
  ocrAttachments!: EntityTable<OcrAttachment, 'id'>;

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

    // Schema v4: adds local-first FSRS decks, notes, cards, review logs & study sessions
    this.version(4).stores({
      vocabulary: 'id, &dedupeKey, headword, reading, jlptLevel, *tags, createdAt, updatedAt',
      settings: 'key',
      authorizedOrigins: 'origin, enabledAt',
      translationCache: 'key, providerId, createdAt, expiresAt',
      translationUsage: 'dateKey',
      decks: 'id, parentId, name, createdAt',
      srsNotes: 'id, &dedupeKey, vocabularyId, deckId, jlptLevel, *tags, createdAt, updatedAt',
      srsCards: 'id, noteId, deckId, cardType, [noteId+cardType], createdAt',
      reviewLogs: 'id, &reviewEventId, cardId, noteId, deckId, dayKey, reviewedAt',
      studySessions: 'id, deckId, dayKey, startedAt',
    });

    // Schema v5: adds local-first Reading Studio documents, chapters, bookmarks, word overrides & reading sessions
    this.version(5).stores({
      vocabulary: 'id, &dedupeKey, headword, reading, jlptLevel, *tags, createdAt, updatedAt',
      settings: 'key',
      authorizedOrigins: 'origin, enabledAt',
      translationCache: 'key, providerId, createdAt, expiresAt',
      translationUsage: 'dateKey',
      decks: 'id, parentId, name, createdAt',
      srsNotes: 'id, &dedupeKey, vocabularyId, deckId, jlptLevel, *tags, createdAt, updatedAt',
      srsCards: 'id, noteId, deckId, cardType, [noteId+cardType], createdAt',
      reviewLogs: 'id, &reviewEventId, cardId, noteId, deckId, dayKey, reviewedAt',
      studySessions: 'id, deckId, dayKey, startedAt',
      readerDocuments: 'id, format, title, lastOpenedAt, createdAt',
      readerChapters: 'id, documentId, [documentId+index]',
      readerBookmarks: 'id, documentId, [documentId+chapterIndex], createdAt',
      readerWordOverrides: 'dedupeKey, status, updatedAt',
      readerSessions: 'id, documentId, dayKey, startedAt',
    });

    // Schema v6: adds optional local-only OCR image-region attachments (explicit user consent)
    this.version(6).stores({
      vocabulary: 'id, &dedupeKey, headword, reading, jlptLevel, *tags, createdAt, updatedAt',
      settings: 'key',
      authorizedOrigins: 'origin, enabledAt',
      translationCache: 'key, providerId, createdAt, expiresAt',
      translationUsage: 'dateKey',
      decks: 'id, parentId, name, createdAt',
      srsNotes: 'id, &dedupeKey, vocabularyId, deckId, jlptLevel, *tags, createdAt, updatedAt',
      srsCards: 'id, noteId, deckId, cardType, [noteId+cardType], createdAt',
      reviewLogs: 'id, &reviewEventId, cardId, noteId, deckId, dayKey, reviewedAt',
      studySessions: 'id, deckId, dayKey, startedAt',
      readerDocuments: 'id, format, title, lastOpenedAt, createdAt',
      readerChapters: 'id, documentId, [documentId+index]',
      readerBookmarks: 'id, documentId, [documentId+chapterIndex], createdAt',
      readerWordOverrides: 'dedupeKey, status, updatedAt',
      readerSessions: 'id, documentId, dayKey, startedAt',
      ocrAttachments: 'id, vocabularyId, createdAt',
    });
  }
}

export function createYakouDatabase(name = 'yakou_local_db'): YakouDatabase {
  return new YakouDatabase(name);
}
