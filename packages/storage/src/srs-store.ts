import {
  DEFAULT_SRS_CARD_TEMPLATE,
  SrsDeckSchema,
  YakouLearningBackupSchema,
  type SrsCard,
  type SrsCardTemplateConfig,
  type SrsCardType,
  type SrsDeck,
  type SrsNote,
  type SrsRating,
  type SrsReviewLog,
  type SrsStudySession,
  type VocabularyItem,
  type YakouLearningBackupV1,
} from '@yakou/shared-types';
import {
  buildFuriganaNotation,
  generateCardsForNote,
  getLocalDayKey,
  parseDelimitedNotes,
  scheduleCardReview,
} from '@yakou/srs-engine';
import { normalizeJapaneseText } from '@yakou/japanese-engine';
import type { YakouDatabase } from './db.js';
import { buildDedupeKey } from './vocabulary-store.js';

export const DEFAULT_DECK_ID = 'deck_default';
const MAX_BACKUP_BYTES = 25 * 1024 * 1024;

function makeId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export async function ensureDefaultDeck(db: YakouDatabase): Promise<SrsDeck> {
  const existing = await db.decks.get(DEFAULT_DECK_ID);
  if (existing) return existing;

  const now = new Date().toISOString();
  const deck: SrsDeck = {
    id: DEFAULT_DECK_ID,
    name: 'Yakou Cơ bản',
    description: 'Bộ thẻ mặc định cho từ vựng và câu đã lưu.',
    enabledCardTypes: ['kanji-to-meaning', 'kana-to-meaning', 'ja-to-kana', 'sentence-cloze'],
    dailyNewLimit: 20,
    dailyReviewLimit: 200,
    dailyGoalCards: 20,
    desiredRetention: 0.9,
    enableFuzz: true,
    template: { ...DEFAULT_SRS_CARD_TEMPLATE },
    createdAt: now,
    updatedAt: now,
  };
  await db.decks.put(deck);
  return deck;
}

export async function listDecks(db: YakouDatabase): Promise<SrsDeck[]> {
  await ensureDefaultDeck(db);
  const all = await db.decks.toArray();
  return all.sort((a, b) => {
    if (a.id === DEFAULT_DECK_ID) return -1;
    if (b.id === DEFAULT_DECK_ID) return 1;
    return a.name.localeCompare(b.name, 'vi');
  });
}

export interface CreateDeckInput {
  id?: string;
  name: string;
  parentId?: string;
  description?: string;
  enabledCardTypes?: SrsCardType[];
  dailyNewLimit?: number;
  dailyReviewLimit?: number;
  dailyGoalCards?: number;
  desiredRetention?: number;
  enableFuzz?: boolean;
  template?: Partial<SrsCardTemplateConfig>;
}

export async function createDeck(db: YakouDatabase, input: CreateDeckInput): Promise<SrsDeck> {
  const now = new Date().toISOString();
  const deck = SrsDeckSchema.parse({
    id: input.id ?? makeId('deck'),
    name: input.name.trim(),
    ...(input.parentId ? { parentId: input.parentId } : {}),
    ...(input.description?.trim() ? { description: input.description.trim() } : {}),
    enabledCardTypes:
      input.enabledCardTypes && input.enabledCardTypes.length > 0
        ? [...new Set(input.enabledCardTypes)]
        : ['kanji-to-meaning', 'kana-to-meaning', 'ja-to-kana', 'sentence-cloze'],
    dailyNewLimit: input.dailyNewLimit ?? 20,
    dailyReviewLimit: input.dailyReviewLimit ?? 200,
    dailyGoalCards: input.dailyGoalCards ?? 20,
    desiredRetention: input.desiredRetention ?? 0.9,
    enableFuzz: input.enableFuzz ?? true,
    template: { ...DEFAULT_SRS_CARD_TEMPLATE, ...(input.template ?? {}) },
    createdAt: now,
    updatedAt: now,
  });
  await db.decks.add(deck);
  return deck;
}

export async function updateDeck(
  db: YakouDatabase,
  deckId: string,
  patch: Partial<Omit<CreateDeckInput, 'id'>>,
): Promise<SrsDeck | null> {
  const existing = await db.decks.get(deckId);
  if (!existing) return null;

  const updated = SrsDeckSchema.parse({
    ...existing,
    ...(patch.name !== undefined ? { name: patch.name.trim() } : {}),
    ...(patch.parentId !== undefined
      ? { parentId: patch.parentId === deckId ? undefined : patch.parentId || undefined }
      : {}),
    ...(patch.description !== undefined ? { description: patch.description.trim() || undefined } : {}),
    ...(patch.enabledCardTypes !== undefined && patch.enabledCardTypes.length > 0
      ? { enabledCardTypes: [...new Set(patch.enabledCardTypes)] }
      : {}),
    ...(patch.dailyNewLimit !== undefined ? { dailyNewLimit: patch.dailyNewLimit } : {}),
    ...(patch.dailyReviewLimit !== undefined ? { dailyReviewLimit: patch.dailyReviewLimit } : {}),
    ...(patch.dailyGoalCards !== undefined ? { dailyGoalCards: patch.dailyGoalCards } : {}),
    ...(patch.desiredRetention !== undefined ? { desiredRetention: patch.desiredRetention } : {}),
    ...(patch.enableFuzz !== undefined ? { enableFuzz: patch.enableFuzz } : {}),
    ...(patch.template !== undefined
      ? { template: { ...existing.template, ...patch.template } }
      : {}),
    updatedAt: new Date().toISOString(),
  });

  await db.decks.put(updated);
  return updated;
}

export async function deleteDeck(
  db: YakouDatabase,
  deckId: string,
  mode: 'move-to-default' | 'delete-all' = 'move-to-default',
): Promise<{ deleted: boolean; movedNotes: number; deletedCards: number }> {
  if (deckId === DEFAULT_DECK_ID) {
    throw new Error('Không thể xóa bộ thẻ mặc định.');
  }

  let movedNotes = 0;
  let deletedCards = 0;
  let deleted = false;

  await db.transaction('rw', [db.decks, db.srsNotes, db.srsCards], async () => {
    const existing = await db.decks.get(deckId);
    if (!existing) return;

    await ensureDefaultDeck(db);

    // Re-parent child subdecks safely so they are never orphaned
    const children = await db.decks.where('parentId').equals(deckId).toArray();
    for (const child of children) {
      await db.decks.put({
        ...child,
        parentId: existing.parentId,
        updatedAt: new Date().toISOString(),
      });
    }

    const notes = await db.srsNotes.where('deckId').equals(deckId).toArray();
    const cards = await db.srsCards.where('deckId').equals(deckId).toArray();

    if (mode === 'move-to-default') {
      const now = new Date().toISOString();
      for (const note of notes) {
        await db.srsNotes.put({ ...note, deckId: DEFAULT_DECK_ID, updatedAt: now });
        movedNotes += 1;
      }
      for (const card of cards) {
        await db.srsCards.put({ ...card, deckId: DEFAULT_DECK_ID, updatedAt: now });
      }
    } else {
      const noteIds = notes.map((n) => n.id);
      const cardIds = cards.map((c) => c.id);
      if (cardIds.length > 0) await db.srsCards.bulkDelete(cardIds);
      if (noteIds.length > 0) await db.srsNotes.bulkDelete(noteIds);
      deletedCards = cardIds.length;
    }

    await db.decks.delete(deckId);
    deleted = true;
  });

  return { deleted, movedNotes, deletedCards };
}

export async function listSrsNotes(db: YakouDatabase, deckId?: string): Promise<SrsNote[]> {
  const rows = deckId
    ? await db.srsNotes.where('deckId').equals(deckId).toArray()
    : await db.srsNotes.toArray();
  return rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function listSrsCards(db: YakouDatabase, deckId?: string): Promise<SrsCard[]> {
  if (deckId) {
    return db.srsCards.where('deckId').equals(deckId).toArray();
  }
  return db.srsCards.toArray();
}

export async function listReviewLogs(
  db: YakouDatabase,
  filter?: { deckId?: string; dayKey?: string; limit?: number },
): Promise<SrsReviewLog[]> {
  let rows: SrsReviewLog[];
  if (filter?.dayKey) {
    rows = await db.reviewLogs.where('dayKey').equals(filter.dayKey).toArray();
    if (filter.deckId) rows = rows.filter((r) => r.deckId === filter.deckId);
  } else if (filter?.deckId) {
    rows = await db.reviewLogs.where('deckId').equals(filter.deckId).toArray();
  } else {
    rows = await db.reviewLogs.toArray();
  }

  rows.sort((a, b) => b.reviewedAt.localeCompare(a.reviewedAt));
  if (filter?.limit && filter.limit > 0) {
    return rows.slice(0, filter.limit);
  }
  return rows;
}

export interface AddVocabularyToDeckResult {
  addedNotes: number;
  existingNotes: number;
  createdCards: number;
  skippedIneligible: number;
}

function vocabToNote(vocab: VocabularyItem, deckId: string, noteId: string, nowIso: string): SrsNote {
  return {
    id: noteId,
    dedupeKey: buildDedupeKey(vocab.headword, vocab.reading),
    vocabularyId: vocab.id,
    deckId,
    headword: vocab.headword,
    reading: vocab.reading,
    furigana: buildFuriganaNotation(vocab.headword, vocab.reading),
    meaningsVi: [...vocab.meaningsVi],
    viStatus: vocab.viStatus,
    meaningsEn: [...vocab.meaningsEn],
    sinoVi: [...vocab.sinoVi],
    pos: [...vocab.pos],
    ...(vocab.jlptLevel ? { jlptLevel: vocab.jlptLevel } : {}),
    ...(vocab.sentence ? { sentence: vocab.sentence } : {}),
    ...(vocab.translationVi ? { translationVi: vocab.translationVi } : {}),
    ...(vocab.translationEn ? { translationEn: vocab.translationEn } : {}),
    ...(vocab.translationProvider ? { translationProvider: vocab.translationProvider } : {}),
    ...(vocab.grammarNotes ? { grammarNotes: vocab.grammarNotes } : {}),
    ...(vocab.notes ? { notes: vocab.notes } : {}),
    ...(vocab.source ? { source: vocab.source } : {}),
    tags: [...vocab.tags],
    createdAt: nowIso,
    updatedAt: nowIso,
  };
}

export async function addVocabularyToDeck(
  db: YakouDatabase,
  vocabularyIds: string[],
  deckId: string,
  cardTypes?: SrsCardType[],
  now = new Date(),
): Promise<AddVocabularyToDeckResult> {
  let addedNotes = 0;
  let existingNotes = 0;
  let createdCards = 0;
  let skippedIneligible = 0;

  await db.transaction('rw', [db.vocabulary, db.decks, db.srsNotes, db.srsCards], async () => {
    await ensureDefaultDeck(db);
    const deck = await db.decks.get(deckId);
    if (!deck) throw new Error(`Deck not found: ${deckId}`);

    const targetTypes =
      cardTypes && cardTypes.length > 0 ? [...new Set(cardTypes)] : deck.enabledCardTypes;
    const nowIso = now.toISOString();

    for (const vocabId of [...new Set(vocabularyIds)]) {
      const vocab = await db.vocabulary.get(vocabId);
      if (!vocab) continue;

      const dedupeKey = buildDedupeKey(vocab.headword, vocab.reading);
      let note = await db.srsNotes.where('dedupeKey').equals(dedupeKey).first();

      if (note) {
        existingNotes += 1;
        // Preserve existing note ID and FSRS history; keep deck linkage consistent if moving wasn't requested
      } else {
        note = vocabToNote(vocab, deck.id, makeId('note'), nowIso);
        await db.srsNotes.add(note);
        addedNotes += 1;
      }

      const existingCards = await db.srsCards.where('noteId').equals(note.id).toArray();
      const newCards = generateCardsForNote(note, targetTypes, existingCards, now).map((c) => ({
        ...c,
        deckId: note.deckId,
      }));
      if (newCards.length > 0) {
        await db.srsCards.bulkAdd(newCards);
        createdCards += newCards.length;
      }

      const eligibleTotal = existingCards.length + newCards.length;
      if (eligibleTotal < targetTypes.length) {
        skippedIneligible += targetTypes.length - eligibleTotal;
      }
    }
  });

  return { addedNotes, existingNotes, createdCards, skippedIneligible };
}

export async function moveNotesToDeck(
  db: YakouDatabase,
  noteIds: string[],
  targetDeckId: string,
): Promise<number> {
  let moved = 0;
  await db.transaction('rw', [db.decks, db.srsNotes, db.srsCards], async () => {
    const deck = await db.decks.get(targetDeckId);
    if (!deck) throw new Error(`Target deck not found: ${targetDeckId}`);
    const nowIso = new Date().toISOString();

    for (const noteId of [...new Set(noteIds)]) {
      const note = await db.srsNotes.get(noteId);
      if (!note || note.deckId === targetDeckId) continue;
      await db.srsNotes.put({ ...note, deckId: targetDeckId, updatedAt: nowIso });
      const cards = await db.srsCards.where('noteId').equals(noteId).toArray();
      for (const card of cards) {
        await db.srsCards.put({ ...card, deckId: targetDeckId, updatedAt: nowIso });
      }
      moved += 1;
    }
  });
  return moved;
}

export async function updateSrsNote(
  db: YakouDatabase,
  noteId: string,
  patch: Partial<
    Pick<
      SrsNote,
      | 'meaningsVi'
      | 'viStatus'
      | 'meaningsEn'
      | 'sentence'
      | 'translationVi'
      | 'translationEn'
      | 'translationProvider'
      | 'grammarNotes'
      | 'notes'
      | 'tags'
      | 'jlptLevel'
      | 'sinoVi'
      | 'pos'
      | 'furigana'
    >
  >,
  options?: { syncCardTypes?: boolean; now?: Date },
): Promise<SrsNote | null> {
  let result: SrsNote | null = null;
  await db.transaction('rw', [db.decks, db.srsNotes, db.srsCards], async () => {
    const existing = await db.srsNotes.get(noteId);
    if (!existing) return;

    const updated: SrsNote = {
      ...existing,
      ...patch,
      updatedAt: (options?.now ?? new Date()).toISOString(),
    };
    await db.srsNotes.put(updated);
    result = updated;

    if (options?.syncCardTypes) {
      const deck = await db.decks.get(existing.deckId);
      if (deck) {
        const existingCards = await db.srsCards.where('noteId').equals(noteId).toArray();
        const additions = generateCardsForNote(
          updated,
          deck.enabledCardTypes,
          existingCards,
          options.now ?? new Date(),
        );
        if (additions.length > 0) await db.srsCards.bulkAdd(additions);
      }
    }
  });
  return result;
}

export async function deleteSrsCard(db: YakouDatabase, cardId: string): Promise<boolean> {
  const existing = await db.srsCards.get(cardId);
  if (!existing) return false;
  await db.srsCards.delete(cardId);
  return true;
}

export async function deleteSrsNote(db: YakouDatabase, noteId: string): Promise<boolean> {
  let deleted = false;
  await db.transaction('rw', [db.srsNotes, db.srsCards], async () => {
    const existing = await db.srsNotes.get(noteId);
    if (!existing) return;
    const cards = await db.srsCards.where('noteId').equals(noteId).toArray();
    if (cards.length > 0) {
      await db.srsCards.bulkDelete(cards.map((c) => c.id));
    }
    await db.srsNotes.delete(noteId);
    deleted = true;
  });
  return deleted;
}

export interface SubmitCardReviewResult {
  deduplicated: boolean;
  card: SrsCard;
  reviewLog: SrsReviewLog;
  session: SrsStudySession;
}

export async function submitCardReview(
  db: YakouDatabase,
  params: {
    cardId: string;
    rating: SrsRating;
    reviewEventId: string;
    durationMs?: number;
    now?: Date;
    rolloverHour?: number;
    timeZoneOffsetMinutes?: number;
  },
): Promise<SubmitCardReviewResult> {
  const now = params.now ?? new Date();
  const nowIso = now.toISOString();
  const dayKey = getLocalDayKey(now, {
    rolloverHour: params.rolloverHour,
    timeZoneOffsetMinutes: params.timeZoneOffsetMinutes,
  });

  let output!: SubmitCardReviewResult;

  await db.transaction('rw', [db.srsCards, db.reviewLogs, db.studySessions, db.decks], async () => {
    // Idempotency guard against duplicate review events (double-click / retry)
    const duplicateLog = await db.reviewLogs
      .where('reviewEventId')
      .equals(params.reviewEventId)
      .first();
    if (duplicateLog) {
      const card = await db.srsCards.get(duplicateLog.cardId);
      const sessionId = `sess_${duplicateLog.deckId}_${duplicateLog.dayKey}`;
      const session = (await db.studySessions.get(sessionId)) ?? {
        id: sessionId,
        deckId: duplicateLog.deckId,
        dayKey: duplicateLog.dayKey,
        startedAt: duplicateLog.reviewedAt,
        updatedAt: duplicateLog.reviewedAt,
        reviewedCount: 1,
        newStudiedCount: duplicateLog.stateBefore === 0 ? 1 : 0,
        againCount: duplicateLog.rating === 1 ? 1 : 0,
        hardCount: duplicateLog.rating === 2 ? 1 : 0,
        goodCount: duplicateLog.rating === 3 ? 1 : 0,
        easyCount: duplicateLog.rating === 4 ? 1 : 0,
        lastReviewLogId: duplicateLog.id,
      };
      if (!card) throw new Error('Card referenced by duplicate review log is missing.');
      output = { deduplicated: true, card, reviewLog: duplicateLog, session };
      return;
    }

    const card = await db.srsCards.get(params.cardId);
    if (!card) throw new Error(`SRS card not found: ${params.cardId}`);

    const deck = await db.decks.get(card.deckId);
    const prevScheduling = { ...card.scheduling };
    const scheduled = scheduleCardReview(card, params.rating, now, {
      desiredRetention: deck?.desiredRetention ?? 0.9,
      enableFuzz: deck?.enableFuzz ?? true,
    });

    const updatedCard: SrsCard = {
      ...card,
      scheduling: scheduled.nextScheduling,
      updatedAt: nowIso,
    };

    const reviewLog: SrsReviewLog = {
      id: makeId('rev'),
      reviewEventId: params.reviewEventId,
      cardId: card.id,
      noteId: card.noteId,
      deckId: card.deckId,
      cardType: card.cardType,
      rating: params.rating,
      stateBefore: scheduled.stateBefore,
      stateAfter: scheduled.stateAfter,
      reviewedAt: nowIso,
      dayKey,
      elapsedDays: scheduled.elapsedDays,
      scheduledDays: scheduled.scheduledDays,
      durationMs: Math.max(0, Math.min(3_600_000, Math.round(params.durationMs ?? 0))),
      prevScheduling,
    };

    const sessionId = `sess_${card.deckId}_${dayKey}`;
    const existingSession = await db.studySessions.get(sessionId);
    const session: SrsStudySession = existingSession
      ? {
          ...existingSession,
          updatedAt: nowIso,
          reviewedCount: existingSession.reviewedCount + 1,
          newStudiedCount:
            existingSession.newStudiedCount + (scheduled.stateBefore === 0 ? 1 : 0),
          againCount: existingSession.againCount + (params.rating === 1 ? 1 : 0),
          hardCount: existingSession.hardCount + (params.rating === 2 ? 1 : 0),
          goodCount: existingSession.goodCount + (params.rating === 3 ? 1 : 0),
          easyCount: existingSession.easyCount + (params.rating === 4 ? 1 : 0),
          lastReviewLogId: reviewLog.id,
        }
      : {
          id: sessionId,
          deckId: card.deckId,
          dayKey,
          startedAt: nowIso,
          updatedAt: nowIso,
          reviewedCount: 1,
          newStudiedCount: scheduled.stateBefore === 0 ? 1 : 0,
          againCount: params.rating === 1 ? 1 : 0,
          hardCount: params.rating === 2 ? 1 : 0,
          goodCount: params.rating === 3 ? 1 : 0,
          easyCount: params.rating === 4 ? 1 : 0,
          lastReviewLogId: reviewLog.id,
        };

    await db.srsCards.put(updatedCard);
    await db.reviewLogs.add(reviewLog);
    await db.studySessions.put(session);

    output = { deduplicated: false, card: updatedCard, reviewLog, session };
  });

  return output;
}

export async function undoLastReview(
  db: YakouDatabase,
  deckId?: string,
): Promise<{ undone: boolean; restoredCard?: SrsCard; undoneLog?: SrsReviewLog }> {
  const result: { undone: boolean; restoredCard?: SrsCard; undoneLog?: SrsReviewLog } = {
    undone: false,
  };

  await db.transaction('rw', [db.srsCards, db.reviewLogs, db.studySessions], async () => {
    const logs = deckId
      ? await db.reviewLogs.where('deckId').equals(deckId).toArray()
      : await db.reviewLogs.toArray();
    if (logs.length === 0) return;

    logs.sort((a, b) => b.reviewedAt.localeCompare(a.reviewedAt));
    const latest = logs[0]!;
    const card = await db.srsCards.get(latest.cardId);

    if (card) {
      const restoredCard: SrsCard = {
        ...card,
        scheduling: { ...latest.prevScheduling },
        updatedAt: new Date().toISOString(),
      };
      await db.srsCards.put(restoredCard);
      result.restoredCard = restoredCard;
    }

    await db.reviewLogs.delete(latest.id);

    const sessionId = `sess_${latest.deckId}_${latest.dayKey}`;
    const session = await db.studySessions.get(sessionId);
    if (session) {
      await db.studySessions.put({
        ...session,
        updatedAt: new Date().toISOString(),
        reviewedCount: Math.max(0, session.reviewedCount - 1),
        newStudiedCount: Math.max(0, session.newStudiedCount - (latest.stateBefore === 0 ? 1 : 0)),
        againCount: Math.max(0, session.againCount - (latest.rating === 1 ? 1 : 0)),
        hardCount: Math.max(0, session.hardCount - (latest.rating === 2 ? 1 : 0)),
        goodCount: Math.max(0, session.goodCount - (latest.rating === 3 ? 1 : 0)),
        easyCount: Math.max(0, session.easyCount - (latest.rating === 4 ? 1 : 0)),
      });
    }

    result.undone = true;
    result.undoneLog = latest;
  });

  return result;
}

export async function exportLearningBackup(
  db: YakouDatabase,
  sourceApp: 'yakou-web' | 'yakou-extension',
): Promise<YakouLearningBackupV1> {
  await ensureDefaultDeck(db);
  const [decks, notes, cards, reviewLogs] = await Promise.all([
    db.decks.toArray(),
    db.srsNotes.toArray(),
    db.srsCards.toArray(),
    db.reviewLogs.toArray(),
  ]);

  return {
    format: 'yakou-learning-backup',
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    sourceApp,
    decks,
    notes,
    cards,
    reviewLogs,
  };
}

export interface LearningBackupImportResult {
  ok: boolean;
  importedDecks: number;
  importedNotes: number;
  importedCards: number;
  importedLogs: number;
  errors: string[];
}

export async function importLearningBackup(
  db: YakouDatabase,
  rawJson: string,
  mode: 'skip' | 'overwrite' = 'skip',
): Promise<LearningBackupImportResult> {
  if (typeof rawJson !== 'string' || rawJson.trim().length === 0) {
    return {
      ok: false,
      importedDecks: 0,
      importedNotes: 0,
      importedCards: 0,
      importedLogs: 0,
      errors: ['Empty learning backup payload.'],
    };
  }
  if (rawJson.length > MAX_BACKUP_BYTES) {
    return {
      ok: false,
      importedDecks: 0,
      importedNotes: 0,
      importedCards: 0,
      importedLogs: 0,
      errors: ['Learning backup exceeds maximum allowed size (25 MB).'],
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return {
      ok: false,
      importedDecks: 0,
      importedNotes: 0,
      importedCards: 0,
      importedLogs: 0,
      errors: ['Invalid JSON syntax.'],
    };
  }

  const check = YakouLearningBackupSchema.safeParse(parsed);
  if (!check.success) {
    return {
      ok: false,
      importedDecks: 0,
      importedNotes: 0,
      importedCards: 0,
      importedLogs: 0,
      errors: check.error.issues.map((i) => `${i.path.join('.') || 'root'}: ${i.message}`),
    };
  }

  const backup = check.data;
  let importedDecks = 0;
  let importedNotes = 0;
  let importedCards = 0;
  let importedLogs = 0;

  await db.transaction('rw', [db.decks, db.srsNotes, db.srsCards, db.reviewLogs], async () => {
    for (const deck of backup.decks) {
      const exists = await db.decks.get(deck.id);
      if (!exists || mode === 'overwrite') {
        await db.decks.put(deck);
        importedDecks += 1;
      }
    }

    for (const note of backup.notes) {
      const byId = await db.srsNotes.get(note.id);
      const byKey = await db.srsNotes.where('dedupeKey').equals(note.dedupeKey).first();
      if (byId || byKey) {
        if (mode === 'overwrite') {
          const targetId = byId?.id ?? byKey!.id;
          await db.srsNotes.put({ ...note, id: targetId });
          importedNotes += 1;
        }
        continue;
      }
      await db.srsNotes.add(note);
      importedNotes += 1;
    }

    for (const card of backup.cards) {
      const exists = await db.srsCards.get(card.id);
      if (!exists || mode === 'overwrite') {
        await db.srsCards.put(card);
        importedCards += 1;
      }
    }

    for (const log of backup.reviewLogs) {
      const byEvent = await db.reviewLogs.where('reviewEventId').equals(log.reviewEventId).first();
      if (!byEvent) {
        await db.reviewLogs.put(log);
        importedLogs += 1;
      }
    }
  });

  return {
    ok: true,
    importedDecks,
    importedNotes,
    importedCards,
    importedLogs,
    errors: [],
  };
}

export interface DelimitedImportResult {
  ok: boolean;
  importedNotes: number;
  updatedNotes: number;
  skippedDuplicates: number;
  createdCards: number;
  errors: string[];
}

export async function importDelimitedNotesToDeck(
  db: YakouDatabase,
  rawText: string,
  format: 'tsv' | 'csv',
  deckId: string,
  options?: {
    mode?: 'skip' | 'overwrite';
    fieldMap?: Record<string, string>;
    now?: Date;
  },
): Promise<DelimitedImportResult> {
  const delimiter = format === 'tsv' ? '\t' : ',';
  const parsed = parseDelimitedNotes(rawText, delimiter, options?.fieldMap);
  if (!parsed.ok) {
    return {
      ok: false,
      importedNotes: 0,
      updatedNotes: 0,
      skippedDuplicates: 0,
      createdCards: 0,
      errors: parsed.errors,
    };
  }

  const mode = options?.mode ?? 'skip';
  const now = options?.now ?? new Date();
  const nowIso = now.toISOString();
  let importedNotes = 0;
  let updatedNotes = 0;
  let skippedDuplicates = 0;
  let createdCards = 0;

  await db.transaction('rw', [db.decks, db.srsNotes, db.srsCards], async () => {
    await ensureDefaultDeck(db);
    const deck = await db.decks.get(deckId);
    if (!deck) throw new Error(`Deck not found: ${deckId}`);

    for (const draft of parsed.rows) {
      const headword = normalizeJapaneseText(draft.headword);
      const reading = normalizeJapaneseText(draft.reading);
      const dedupeKey = buildDedupeKey(headword, reading);

      const existingById = draft.noteId ? await db.srsNotes.get(draft.noteId) : undefined;
      const existingByKey = await db.srsNotes.where('dedupeKey').equals(dedupeKey).first();
      const existing = existingById ?? existingByKey;

      let note: SrsNote;
      if (existing) {
        if (mode === 'overwrite') {
          // Preserve stable ID, createdAt, and ALL existing card FSRS scheduling!
          note = {
            ...existing,
            headword,
            reading,
            furigana: draft.furigana || buildFuriganaNotation(headword, reading),
            meaningsVi: draft.meaningsVi.length > 0 ? draft.meaningsVi : existing.meaningsVi,
            viStatus: draft.meaningsVi.length > 0 ? 'imported' : existing.viStatus,
            meaningsEn: draft.meaningsEn.length > 0 ? draft.meaningsEn : existing.meaningsEn,
            sinoVi: draft.sinoVi.length > 0 ? draft.sinoVi : existing.sinoVi,
            pos: draft.pos.length > 0 ? draft.pos : existing.pos,
            jlptLevel: draft.jlptLevel ?? existing.jlptLevel,
            sentence: draft.sentence ?? existing.sentence,
            translationVi: draft.translationVi ?? existing.translationVi,
            translationEn: draft.translationEn ?? existing.translationEn,
            source: draft.source ?? existing.source,
            tags: draft.tags.length > 0 ? [...new Set([...existing.tags, ...draft.tags])] : existing.tags,
            updatedAt: nowIso,
          };
          await db.srsNotes.put(note);
          updatedNotes += 1;
        } else {
          skippedDuplicates += 1;
          continue;
        }
      } else {
        const noteId = draft.noteId && !(await db.srsNotes.get(draft.noteId))
          ? draft.noteId
          : makeId('note');
        note = {
          id: noteId,
          dedupeKey,
          deckId: deck.id,
          headword,
          reading,
          furigana: draft.furigana || buildFuriganaNotation(headword, reading),
          meaningsVi: draft.meaningsVi,
          viStatus: draft.meaningsVi.length > 0 ? 'imported' : 'unavailable',
          meaningsEn: draft.meaningsEn,
          sinoVi: draft.sinoVi,
          pos: draft.pos,
          ...(draft.jlptLevel ? { jlptLevel: draft.jlptLevel } : {}),
          ...(draft.sentence ? { sentence: draft.sentence } : {}),
          ...(draft.translationVi ? { translationVi: draft.translationVi } : {}),
          ...(draft.translationEn ? { translationEn: draft.translationEn } : {}),
          ...(draft.source ? { source: draft.source } : {}),
          tags: draft.tags,
          createdAt: nowIso,
          updatedAt: nowIso,
        };
        await db.srsNotes.add(note);
        importedNotes += 1;
      }

      const existingCards = await db.srsCards.where('noteId').equals(note.id).toArray();
      const additions = generateCardsForNote(note, deck.enabledCardTypes, existingCards, now);
      if (additions.length > 0) {
        await db.srsCards.bulkAdd(additions);
        createdCards += additions.length;
      }
    }
  });

  return {
    ok: true,
    importedNotes,
    updatedNotes,
    skippedDuplicates,
    createdCards,
    errors: [],
  };
}
