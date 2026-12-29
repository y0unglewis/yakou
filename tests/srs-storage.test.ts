import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { describe, expect, it } from 'vitest';
import {
  addVocabularyToDeck,
  createDeck,
  createYakouDatabase,
  DEFAULT_DECK_ID,
  deleteDeck,
  exportLearningBackup,
  importLearningBackup,
  listDecks,
  listReviewLogs,
  listSrsCards,
  listSrsNotes,
  moveNotesToDeck,
  saveVocabulary,
  submitCardReview,
  undoLastReview,
  updateVocabulary,
} from '@yakou/storage';

describe('Dexie v3 -> v4 migration, transactional SRS CRUD & undo', () => {
  it('migrates an existing v3 database to v4 while preserving vocabulary and cache', async () => {
    const dbName = `yakou_v3_mig_${Date.now()}`;
    const legacy = new Dexie(dbName);
    legacy.version(3).stores({
      vocabulary: 'id, &dedupeKey, headword, reading, jlptLevel, *tags, createdAt, updatedAt',
      settings: 'key',
      authorizedOrigins: 'origin, enabledAt',
      translationCache: 'key, providerId, createdAt, expiresAt',
      translationUsage: 'dateKey',
    });
    await legacy.open();
    await legacy.table('vocabulary').add({
      id: 'voc_legacy_1',
      dedupeKey: '夜行::やこう',
      headword: '夜行',
      reading: 'やこう',
      meaningsVi: ['đi đêm'],
      viStatus: 'human-reviewed',
      meaningsEn: ['night travel'],
      sinoVi: ['夜:dạ', '行:hành'],
      pos: ['n'],
      tags: ['legacy'],
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    });
    await legacy.table('translationCache').add({
      key: 'ck1',
      providerId: 'chrome-built-in-translator',
      modelName: 'chrome-on-device',
      createdAt: 100,
      expiresAt: 9999999999999,
      value: { translationVi: 'đi đêm' },
    });
    legacy.close();

    const upgraded = createYakouDatabase(dbName);
    await upgraded.open();
    expect((await upgraded.vocabulary.get('voc_legacy_1'))?.headword).toBe('夜行');
    expect((await upgraded.translationCache.get('ck1'))?.key).toBe('ck1');
    const decks = await listDecks(upgraded);
    expect(decks.some((d) => d.id === DEFAULT_DECK_ID)).toBe(true);
    upgraded.close();
  });

  it('supports bulk add, duplicate prevention, deck moves, edits preserving FSRS history, and safe deck deletion', async () => {
    const db = createYakouDatabase(`yakou_srs_crud_${Date.now()}`);
    await db.open();

    const saved = await saveVocabulary(db, {
      headword: '諦める',
      reading: 'あきらめる',
      meaningsVi: ['từ bỏ'],
      viStatus: 'ai-reviewed',
      meaningsEn: ['to give up'],
      sinoVi: ['諦:đế'],
      pos: ['v1'],
      sentence: '諦めるな。',
      tags: ['N3'],
    });

    const deckA = await createDeck(db, {
      name: 'N3 Core',
      enabledCardTypes: ['kanji-to-meaning', 'kana-to-meaning', 'sentence-cloze'],
    });
    const deckB = await createDeck(db, { name: 'Archive' });

    const add1 = await addVocabularyToDeck(db, [saved.item.id], deckA.id);
    expect(add1.addedNotes).toBe(1);
    expect(add1.createdCards).toBe(3);

    // Re-adding the same vocab must NOT duplicate note or cards
    const add2 = await addVocabularyToDeck(db, [saved.item.id], deckA.id);
    expect(add2.addedNotes).toBe(0);
    expect(add2.existingNotes).toBe(1);
    expect(add2.createdCards).toBe(0);

    const cards = await listSrsCards(db, deckA.id);
    const kanjiCard = cards.find((c) => c.cardType === 'kanji-to-meaning')!;
    const kanaCard = cards.find((c) => c.cardType === 'kana-to-meaning')!;

    // Review only Kanji->Meaning card
    const rev1 = await submitCardReview(db, {
      cardId: kanjiCard.id,
      rating: 3,
      reviewEventId: 'evt_unique_1',
      durationMs: 1800,
    });
    expect(rev1.deduplicated).toBe(false);
    expect(rev1.card.scheduling.reps).toBe(1);

    // Duplicate reviewEventId must be idempotent
    const revDup = await submitCardReview(db, {
      cardId: kanjiCard.id,
      rating: 1,
      reviewEventId: 'evt_unique_1',
    });
    expect(revDup.deduplicated).toBe(true);
    expect((await db.srsCards.get(kanjiCard.id))?.scheduling.reps).toBe(1);
    expect(await listReviewLogs(db)).toHaveLength(1);

    // Sibling card remains untouched
    expect((await db.srsCards.get(kanaCard.id))?.scheduling.reps).toBe(0);

    // Editing vocabulary syncs note fields WITHOUT destroying FSRS history
    await updateVocabulary(db, saved.item.id, { notes: 'Updated note!' });
    const [note] = await listSrsNotes(db, deckA.id);
    expect(note?.notes).toBe('Updated note!');
    expect((await db.srsCards.get(kanjiCard.id))?.scheduling.reps).toBe(1);

    // Move note to deckB preserving scheduling
    await moveNotesToDeck(db, [note!.id], deckB.id);
    expect((await db.srsCards.get(kanjiCard.id))?.deckId).toBe(deckB.id);
    expect((await db.srsCards.get(kanjiCard.id))?.scheduling.reps).toBe(1);

    // Safe delete deckB moves note/cards back to default deck
    const delRes = await deleteDeck(db, deckB.id, 'move-to-default');
    expect(delRes.deleted).toBe(true);
    expect(delRes.movedNotes).toBe(1);
    expect((await db.srsCards.get(kanjiCard.id))?.deckId).toBe(DEFAULT_DECK_ID);

    // Undo restores exact prior scheduling state (reps: 0, state: 0)
    const undone = await undoLastReview(db);
    expect(undone.undone).toBe(true);
    expect((await db.srsCards.get(kanjiCard.id))?.scheduling.reps).toBe(0);
    expect((await db.srsCards.get(kanjiCard.id))?.scheduling.state).toBe(0);
    expect(await listReviewLogs(db)).toHaveLength(0);

    db.close();
  });

  it('exports/imports learning backups cleanly and rejects secret fields or invalid JSON', async () => {
    const db1 = createYakouDatabase(`yakou_bkp_src_${Date.now()}`);
    await db1.open();
    const saved = await saveVocabulary(db1, {
      headword: '夜行',
      reading: 'やこう',
      meaningsVi: ['đi đêm'],
      viStatus: 'human-reviewed',
      meaningsEn: ['night travel'],
      sinoVi: ['夜:dạ', '行:hành'],
      pos: ['n'],
      tags: ['immersion'],
    });
    const deck = await createDeck(db1, { name: 'Night Reading' });
    await addVocabularyToDeck(db1, [saved.item.id], deck.id, ['kanji-to-meaning']);
    const [card] = await listSrsCards(db1, deck.id);
    await submitCardReview(db1, {
      cardId: card!.id,
      rating: 4,
      reviewEventId: 'evt_bkp_1',
    });

    const backup = await exportLearningBackup(db1, 'yakou-web');
    const json = JSON.stringify(backup);
    expect(json).not.toContain('yakou_gemini_session_key');
    expect(json).not.toContain('translationCache');

    // Reject secret injection
    const poisoned = { ...backup, apiKey: 'leak-attempt' };
    const db2 = createYakouDatabase(`yakou_bkp_dst_${Date.now()}`);
    await db2.open();
    expect((await importLearningBackup(db2, JSON.stringify(poisoned))).ok).toBe(false);
    expect((await importLearningBackup(db2, '{bad json')).ok).toBe(false);

    // Valid restore preserves stable IDs and review logs
    const okRes = await importLearningBackup(db2, json, 'skip');
    expect(okRes.ok).toBe(true);
    expect(okRes.importedCards).toBe(1);
    expect(okRes.importedLogs).toBe(1);
    expect((await db2.srsCards.get(card!.id))?.scheduling.reps).toBe(1);

    db1.close();
    db2.close();
  });
});
