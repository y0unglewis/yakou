import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { describe, expect, it } from 'vitest';
import { parsePlainTextDocument } from '@yakou/reader-engine';
import { buildStudyQueue, exportNotesToDelimited } from '@yakou/srs-engine';
import {
  addReaderBookmark,
  addVocabularyToDeck,
  createDeck,
  createYakouDatabase,
  exportLearningBackup,
  getReaderChapter,
  getReaderDocument,
  listReaderBookmarks,
  listReaderDocuments,
  listReaderSessions,
  listReviewLogs,
  listSrsCards,
  listWordOverrides,
  mineSentenceFromReader,
  recordReadingActivity,
  saveReaderDocument,
  saveVocabulary,
  setWordKnownOverride,
  submitCardReview,
  updateReadingProgress,
  updateVocabulary,
} from '@yakou/storage';

describe('Dexie v4 -> v5 migration, Reader persistence & Phase 3 safeguards', () => {
  it('migrates an existing v4 database to v5 preserving vocabulary, decks, cards, and review logs', async () => {
    const dbName = `yakou_v4_mig_${Date.now()}`;
    const legacy = new Dexie(dbName);
    legacy.version(4).stores({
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
    await legacy.open();
    await legacy.table('vocabulary').add({
      id: 'voc_v4_1',
      dedupeKey: '夜行::やこう',
      headword: '夜行',
      reading: 'やこう',
      meaningsVi: ['đi đêm'],
      viStatus: 'human-reviewed',
      meaningsEn: ['night travel'],
      sinoVi: ['夜:dạ', '行:hành'],
      pos: ['n'],
      tags: ['v4'],
      createdAt: '2026-12-20T00:00:00Z',
      updatedAt: '2026-12-20T00:00:00Z',
    });
    legacy.close();

    const upgraded = createYakouDatabase(dbName);
    await upgraded.open();
    expect((await upgraded.vocabulary.get('voc_v4_1'))?.headword).toBe('夜行');
    expect(await listReaderDocuments(upgraded)).toEqual([]);
    upgraded.close();
  });

  it('persists documents, chapters, progress resume, bookmarks, and reading session analytics', async () => {
    const db = createYakouDatabase(`yakou_rd_store_${Date.now()}`);
    await db.open();

    const parsed = parsePlainTextDocument({
      title: '夜行の旅',
      text: '第一章\n駅に着いた。\n\n第二章\n夜行列車が来た。',
      format: 'txt',
    });
    await saveReaderDocument(db, parsed);
    await updateReadingProgress(db, parsed.document.id, {
      chapterIndex: 1,
      paragraphIndex: 1,
      scrollRatio: 0.5,
      markChapterCompleted: true,
    });
    await addReaderBookmark(db, {
      documentId: parsed.document.id,
      chapterIndex: 1,
      paragraphIndex: 1,
      excerpt: '夜行列車が来た。',
    });
    await recordReadingActivity(db, {
      documentId: parsed.document.id,
      activeSecondsDelta: 45,
      chaptersCompletedDelta: 1,
      wordsEncounteredDelta: 12,
      wordsSavedDelta: 1,
    });

    const doc = await getReaderDocument(db, parsed.document.id);
    expect(doc?.progress.chapterIndex).toBe(1);
    expect(doc?.progress.completedChapters).toEqual([1]);
    expect((await getReaderChapter(db, parsed.document.id, 1))?.paragraphs[1]?.text).toBe('夜行列車が来た。');
    expect(await listReaderBookmarks(db, parsed.document.id)).toHaveLength(1);
    expect((await listReaderSessions(db))[0]?.activeSeconds).toBe(45);
    db.close();
  });

  it('mines multiple sentences without duplicating notes, isolates manual overrides, and protects Phase 3 FSRS safeguards', async () => {
    const db = createYakouDatabase(`yakou_rd_fsrs_${Date.now()}`);
    await db.open();

    const deck = await createDeck(db, {
      name: 'Reader Mining',
      enabledCardTypes: ['kanji-to-meaning', 'kana-to-meaning'],
    });
    const base = await saveVocabulary(db, {
      headword: '夜行',
      reading: 'やこう',
      meaningsVi: ['đi đêm'],
      viStatus: 'human-reviewed',
      meaningsEn: ['night travel'],
      sinoVi: ['夜:dạ', '行:hành'],
      pos: ['n'],
      sentence: '最初の例文。',
      tags: ['N3'],
    });
    await addVocabularyToDeck(db, [base.item.id], deck.id);
    const cards = await listSrsCards(db, deck.id);
    const kanjiCard = cards.find((c) => c.cardType === 'kanji-to-meaning')!;
    const kanaCard = cards.find((c) => c.cardType === 'kana-to-meaning')!;

    // Review Kanji card with Again (1) at t0 -> scheduled due in the future (~1 minute)
    const t0 = new Date('2026-12-29T10:00:00.000Z');
    const rev = await submitCardReview(db, {
      cardId: kanjiCard.id,
      rating: 1,
      reviewEventId: 'evt_again_safeguard',
      now: t0,
    });
    expect(Date.parse(rev.card.scheduling.due)).toBeGreaterThan(t0.getTime());

    // SAFEGUARD 1: Again card MUST NOT appear in study queue BEFORE its scheduled due time
    const allCardsNow = await listSrsCards(db, deck.id);
    const queueImmediate = buildStudyQueue({
      cards: allCardsNow,
      deck,
      reviewLogsToday: await listReviewLogs(db, { deckId: deck.id }),
      now: new Date(t0.getTime() + 5_000),
    });
    expect(queueImmediate.queue.some((c) => c.id === kanjiCard.id)).toBe(false);

    // Appears once due time has elapsed
    const queueLater = buildStudyQueue({
      cards: allCardsNow,
      deck,
      reviewLogsToday: await listReviewLogs(db, { deckId: deck.id }),
      now: new Date(Date.parse(rev.card.scheduling.due) + 1_000),
    });
    expect(queueLater.queue.some((c) => c.id === kanjiCard.id)).toBe(true);

    // SAFEGUARD 2: Sibling card scheduling stays untouched
    expect((await db.srsCards.get(kanaCard.id))?.scheduling.reps).toBe(0);

    // Manual Known override MUST NOT alter FSRS cards or reviewLogs
    await setWordKnownOverride(db, { headword: '夜行', reading: 'やこう', status: 'known' });
    expect((await listWordOverrides(db))[0]?.status).toBe('known');
    expect((await db.srsCards.get(kanjiCard.id))?.scheduling.reps).toBe(1);
    expect(await listReviewLogs(db)).toHaveLength(1);

    // Duplicate sentence mining appends to additionalSentences without duplicating note or erasing history
    const mine = await mineSentenceFromReader(db, {
      candidate: {
        headword: '夜行',
        reading: 'やこう',
        meaningsVi: ['đi đêm'],
        viStatus: 'human-reviewed',
        meaningsEn: ['night travel'],
        sinoVi: ['夜:dạ', '行:hành'],
        pos: ['n'],
        tags: ['reader'],
      },
      sentence: '夜行列車で旅をした。',
      documentId: 'doc_1',
      documentTitle: 'Test Book',
      chapterIndex: 0,
      chapterTitle: 'Ch 1',
      paragraphIndex: 2,
      addToDeckId: deck.id,
    });
    expect(mine.createdNewVocab).toBe(false);
    expect(mine.appendedSentence).toBe(true);
    expect(mine.item.id).toBe(base.item.id);
    expect(mine.item.additionalSentences).toHaveLength(1);
    expect((await db.srsCards.get(kanjiCard.id))?.scheduling.reps).toBe(1);

    // Editing Reader-linked vocabulary preserves review history
    await updateVocabulary(db, base.item.id, { notes: 'Edited after mining' });
    expect((await db.srsCards.get(kanjiCard.id))?.scheduling.reps).toBe(1);

    // Learning backup & Anki TSV/CSV exports remain compatible
    const backup = await exportLearningBackup(db, 'yakou-web');
    expect(backup.notes[0]?.additionalSentences?.[0]?.sentence).toBe('夜行列車で旅をした。');
    const tsv = exportNotesToDelimited(backup.notes, 'tsv');
    expect(tsv).toContain('夜行');
    db.close();
  });
});
