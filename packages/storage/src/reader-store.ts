import {
  DEFAULT_READER_PREFERENCES,
  ReaderPreferencesSchema,
  type CreateVocabularyInput,
  type MinedSentence,
  type ReaderBookmark,
  type ReaderChapter,
  type ReaderDocument,
  type ReaderPreferences,
  type ReaderSessionLog,
  type ReaderWordOverride,
  type SrsCardType,
  type VocabularyItem,
} from '@yakou/shared-types';
import { getLocalDayKey } from '@yakou/srs-engine';
import type { ParsedReaderDocument } from '@yakou/reader-engine';
import type { YakouDatabase } from './db.js';
import { addVocabularyToDeck } from './srs-store.js';
import { buildDedupeKey, saveVocabulary } from './vocabulary-store.js';

function makeId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export async function saveReaderDocument(
  db: YakouDatabase,
  parsed: ParsedReaderDocument,
): Promise<ReaderDocument> {
  await db.transaction('rw', [db.readerDocuments, db.readerChapters], async () => {
    await db.readerDocuments.put(parsed.document);
    if (parsed.chapters.length > 0) {
      await db.readerChapters.bulkPut(parsed.chapters);
    }
  });
  return parsed.document;
}

export async function listReaderDocuments(db: YakouDatabase): Promise<ReaderDocument[]> {
  const docs = await db.readerDocuments.toArray();
  return docs.sort((a, b) => b.lastOpenedAt.localeCompare(a.lastOpenedAt));
}

export async function getReaderDocument(
  db: YakouDatabase,
  documentId: string,
): Promise<ReaderDocument | undefined> {
  return db.readerDocuments.get(documentId);
}

export async function getReaderChapter(
  db: YakouDatabase,
  documentId: string,
  chapterIndex: number,
): Promise<ReaderChapter | undefined> {
  return db.readerChapters
    .where('[documentId+index]')
    .equals([documentId, chapterIndex])
    .first();
}

export async function getAllReaderChapters(
  db: YakouDatabase,
  documentId: string,
): Promise<ReaderChapter[]> {
  const rows = await db.readerChapters.where('documentId').equals(documentId).toArray();
  return rows.sort((a, b) => a.index - b.index);
}

export async function deleteReaderDocument(db: YakouDatabase, documentId: string): Promise<boolean> {
  let deleted = false;
  await db.transaction(
    'rw',
    [db.readerDocuments, db.readerChapters, db.readerBookmarks, db.readerSessions],
    async () => {
      const existing = await db.readerDocuments.get(documentId);
      if (!existing) return;
      const chapters = await db.readerChapters.where('documentId').equals(documentId).primaryKeys();
      const bookmarks = await db.readerBookmarks.where('documentId').equals(documentId).primaryKeys();
      const sessions = await db.readerSessions.where('documentId').equals(documentId).primaryKeys();
      if (chapters.length > 0) await db.readerChapters.bulkDelete(chapters);
      if (bookmarks.length > 0) await db.readerBookmarks.bulkDelete(bookmarks);
      if (sessions.length > 0) await db.readerSessions.bulkDelete(sessions);
      await db.readerDocuments.delete(documentId);
      deleted = true;
    },
  );
  return deleted;
}

export async function updateReadingProgress(
  db: YakouDatabase,
  documentId: string,
  patch: {
    chapterIndex: number;
    paragraphIndex: number;
    scrollRatio?: number;
    markChapterCompleted?: boolean;
  },
): Promise<ReaderDocument | null> {
  const existing = await db.readerDocuments.get(documentId);
  if (!existing) return null;

  const safeChapter = Math.max(0, Math.min(Math.max(0, existing.chapterCount - 1), patch.chapterIndex));
  const completedSet = new Set(existing.progress.completedChapters);
  if (patch.markChapterCompleted) {
    completedSet.add(safeChapter);
  }
  const completedChapters = [...completedSet].sort((a, b) => a - b);
  const percentComplete =
    existing.chapterCount > 0
      ? Math.min(
          100,
          Math.round(
            (Math.max(completedChapters.length, safeChapter + (patch.scrollRatio ?? 0)) /
              existing.chapterCount) *
              100,
          ),
        )
      : 0;
  const nowIso = new Date().toISOString();

  const updated: ReaderDocument = {
    ...existing,
    progress: {
      chapterIndex: safeChapter,
      paragraphIndex: Math.max(0, patch.paragraphIndex),
      scrollRatio: Math.max(0, Math.min(1, patch.scrollRatio ?? existing.progress.scrollRatio)),
      completedChapters,
      percentComplete,
    },
    lastOpenedAt: nowIso,
    updatedAt: nowIso,
  };
  await db.readerDocuments.put(updated);
  return updated;
}

export async function addReaderBookmark(
  db: YakouDatabase,
  input: {
    documentId: string;
    chapterIndex: number;
    paragraphIndex: number;
    excerpt: string;
    note?: string;
  },
): Promise<ReaderBookmark> {
  const bookmark: ReaderBookmark = {
    id: makeId('bm'),
    documentId: input.documentId,
    chapterIndex: input.chapterIndex,
    paragraphIndex: input.paragraphIndex,
    excerpt: input.excerpt.trim().slice(0, 300),
    ...(input.note?.trim() ? { note: input.note.trim().slice(0, 1000) } : {}),
    createdAt: new Date().toISOString(),
  };
  await db.readerBookmarks.add(bookmark);
  return bookmark;
}

export async function listReaderBookmarks(
  db: YakouDatabase,
  documentId: string,
): Promise<ReaderBookmark[]> {
  const rows = await db.readerBookmarks.where('documentId').equals(documentId).toArray();
  return rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function deleteReaderBookmark(db: YakouDatabase, id: string): Promise<boolean> {
  const existing = await db.readerBookmarks.get(id);
  if (!existing) return false;
  await db.readerBookmarks.delete(id);
  return true;
}

/**
 * Sets or clears a manual Reader Known/Unknown override WITHOUT touching FSRS cards or reviewLogs.
 */
export async function setWordKnownOverride(
  db: YakouDatabase,
  params: { headword: string; reading: string; status: 'known' | 'unknown' | null },
): Promise<ReaderWordOverride | null> {
  const dedupeKey = buildDedupeKey(params.headword, params.reading);
  if (params.status === null) {
    await db.readerWordOverrides.delete(dedupeKey);
    return null;
  }
  const row: ReaderWordOverride = {
    dedupeKey,
    headword: params.headword,
    reading: params.reading,
    status: params.status,
    updatedAt: new Date().toISOString(),
  };
  await db.readerWordOverrides.put(row);
  return row;
}

export async function listWordOverrides(db: YakouDatabase): Promise<ReaderWordOverride[]> {
  return db.readerWordOverrides.toArray();
}

export async function recordReadingActivity(
  db: YakouDatabase,
  params: {
    documentId: string;
    activeSecondsDelta: number;
    chaptersCompletedDelta?: number;
    wordsEncounteredDelta?: number;
    wordsSavedDelta?: number;
    now?: Date;
  },
): Promise<ReaderSessionLog> {
  const now = params.now ?? new Date();
  const dayKey = getLocalDayKey(now);
  const id = `rsess_${params.documentId}_${dayKey}`;
  const nowIso = now.toISOString();

  let saved!: ReaderSessionLog;
  await db.transaction('rw', db.readerSessions, async () => {
    const existing = await db.readerSessions.get(id);
    if (existing) {
      saved = {
        ...existing,
        activeSeconds: existing.activeSeconds + Math.max(0, Math.round(params.activeSecondsDelta)),
        chaptersCompleted: existing.chaptersCompleted + Math.max(0, params.chaptersCompletedDelta ?? 0),
        wordsEncountered: existing.wordsEncountered + Math.max(0, params.wordsEncounteredDelta ?? 0),
        wordsSaved: existing.wordsSaved + Math.max(0, params.wordsSavedDelta ?? 0),
        updatedAt: nowIso,
      };
    } else {
      saved = {
        id,
        documentId: params.documentId,
        dayKey,
        activeSeconds: Math.max(0, Math.round(params.activeSecondsDelta)),
        chaptersCompleted: Math.max(0, params.chaptersCompletedDelta ?? 0),
        wordsEncountered: Math.max(0, params.wordsEncounteredDelta ?? 0),
        wordsSaved: Math.max(0, params.wordsSavedDelta ?? 0),
        startedAt: nowIso,
        updatedAt: nowIso,
      };
    }
    await db.readerSessions.put(saved);
  });
  return saved;
}

export async function listReaderSessions(db: YakouDatabase): Promise<ReaderSessionLog[]> {
  const rows = await db.readerSessions.toArray();
  return rows.sort((a, b) => b.dayKey.localeCompare(a.dayKey));
}

export async function getReaderPreferences(db: YakouDatabase): Promise<ReaderPreferences> {
  const row = await db.settings.get('reader_prefs');
  if (!row) return { ...DEFAULT_READER_PREFERENCES };
  const parsed = ReaderPreferencesSchema.safeParse(row.value);
  return parsed.success ? parsed.data : { ...DEFAULT_READER_PREFERENCES };
}

export async function saveReaderPreferences(
  db: YakouDatabase,
  patch: Partial<ReaderPreferences>,
): Promise<ReaderPreferences> {
  const current = await getReaderPreferences(db);
  const next = ReaderPreferencesSchema.parse({ ...current, ...patch });
  await db.settings.put({
    key: 'reader_prefs',
    value: next,
    updatedAt: new Date().toISOString(),
  });
  return next;
}

export interface MineSentenceResult {
  item: VocabularyItem;
  createdNewVocab: boolean;
  appendedSentence: boolean;
  addedToDeckCards: number;
}

/**
 * Saves a Reader-mined word and sentence into Lexicon without duplicating notes.
 * If the word already exists, appends the new sentence to `additionalSentences` and preserves
 * existing note identity, source metadata, and ALL FSRS card scheduling/review logs.
 */
export async function mineSentenceFromReader(
  db: YakouDatabase,
  params: {
    candidate: CreateVocabularyInput;
    sentence: string;
    translationVi?: string;
    translationEn?: string;
    translationProvider?: string;
    documentId: string;
    documentTitle: string;
    chapterIndex: number;
    chapterTitle: string;
    paragraphIndex: number;
    notes?: string;
    addToDeckId?: string;
    cardTypes?: SrsCardType[];
  },
): Promise<MineSentenceResult> {
  const nowIso = new Date().toISOString();
  const cleanSentence = params.sentence.trim().slice(0, 1000);
  const dedupeKey = buildDedupeKey(params.candidate.headword, params.candidate.reading);

  let item!: VocabularyItem;
  let createdNewVocab = false;
  let appendedSentence = false;

  await db.transaction('rw', [db.vocabulary, db.srsNotes], async () => {
    const existing = await db.vocabulary.where('dedupeKey').equals(dedupeKey).first();

    if (!existing) {
      const saved = await saveVocabulary(db, {
        ...params.candidate,
        sentence: cleanSentence || params.candidate.sentence,
        ...(params.translationVi ? { translationVi: params.translationVi } : {}),
        ...(params.translationEn ? { translationEn: params.translationEn } : {}),
        ...(params.translationProvider ? { translationProvider: params.translationProvider } : {}),
        ...(params.notes?.trim() ? { notes: params.notes.trim() } : {}),
        source: {
          title: params.documentTitle.slice(0, 300),
          capturedAt: nowIso,
          documentId: params.documentId,
          chapterIndex: params.chapterIndex,
          chapterTitle: params.chapterTitle.slice(0, 300),
          paragraphIndex: params.paragraphIndex,
        },
        tags: [...new Set([...(params.candidate.tags ?? []), 'reader'])],
      });
      item = saved.item;
      createdNewVocab = saved.saved && !saved.duplicate;
      return;
    }

    const existingList = existing.additionalSentences ?? [];
    const alreadyHasSentence =
      (existing.sentence ?? '').trim() === cleanSentence ||
      existingList.some((s) => s.sentence.trim() === cleanSentence);

    const nextAdditional: MinedSentence[] = [...existingList];
    if (cleanSentence && !alreadyHasSentence) {
      nextAdditional.push({
        sentence: cleanSentence,
        ...(params.translationVi ? { translationVi: params.translationVi } : {}),
        ...(params.translationEn ? { translationEn: params.translationEn } : {}),
        ...(params.translationProvider ? { translationProvider: params.translationProvider } : {}),
        documentId: params.documentId,
        documentTitle: params.documentTitle.slice(0, 300),
        chapterIndex: params.chapterIndex,
        chapterTitle: params.chapterTitle.slice(0, 300),
        paragraphIndex: params.paragraphIndex,
        capturedAt: nowIso,
      });
      appendedSentence = true;
    }

    const updated: VocabularyItem = {
      ...existing,
      ...(!existing.sentence && cleanSentence ? { sentence: cleanSentence } : {}),
      ...(!existing.translationVi && params.translationVi
        ? { translationVi: params.translationVi }
        : {}),
      ...(!existing.translationEn && params.translationEn
        ? { translationEn: params.translationEn }
        : {}),
      ...(params.notes?.trim()
        ? {
            notes: existing.notes
              ? `${existing.notes}\n${params.notes.trim()}`
              : params.notes.trim(),
          }
        : {}),
      additionalSentences: nextAdditional.slice(0, 50),
      updatedAt: nowIso,
    };

    await db.vocabulary.put(updated);
    item = updated;

    // Sync additionalSentences to linked SRS note WITHOUT touching srsCards or reviewLogs
    const linkedNote = await db.srsNotes.where('vocabularyId').equals(existing.id).first();
    if (linkedNote) {
      await db.srsNotes.put({
        ...linkedNote,
        sentence: updated.sentence,
        translationVi: updated.translationVi,
        translationEn: updated.translationEn,
        notes: updated.notes,
        additionalSentences: updated.additionalSentences,
        updatedAt: nowIso,
      });
    }
  });

  let addedToDeckCards = 0;
  if (params.addToDeckId) {
    const deckRes = await addVocabularyToDeck(
      db,
      [item.id],
      params.addToDeckId,
      params.cardTypes,
    );
    addedToDeckCards = deckRes.createdCards;
  }

  return { item, createdNewVocab, appendedSentence, addedToDeckCards };
}
