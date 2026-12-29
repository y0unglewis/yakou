import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, describe, expect, it } from 'vitest';
import type { OcrProvenance } from '@yakou/shared-types';
import {
  addVocabularyToDeck,
  createYakouDatabase,
  DEFAULT_DECK_ID,
  deleteOcrAttachment,
  deleteVocabulary,
  ensureDefaultDeck,
  getOcrAttachment,
  saveOcrVocabulary,
  submitCardReview,
} from '@yakou/storage';

const SAMPLE_PROVENANCE: OcrProvenance = {
  engine: 'tesseract.js',
  engineVersion: '7.0.0',
  model: 'jpn',
  orientation: 'horizontal',
  confidence: 92.4,
  rawText: '夜の駅で友達を待つ。',
  corrected: false,
  preprocessed: true,
  capturedAt: '2026-12-29T06:00:00.000Z',
  sourceType: 'manga-studio',
  sourceTitle: 'synthetic-panel.png',
};

const TINY_PNG_DATA_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const openedNames: string[] = [];

function uniqueDbName(prefix: string): string {
  const name = `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  openedNames.push(name);
  return name;
}

afterEach(async () => {
  while (openedNames.length > 0) {
    const name = openedNames.pop()!;
    await Dexie.delete(name);
  }
});

describe('Dexie v6 OCR storage, migration & FSRS preservation', () => {
  it('upgrades existing v5 database cleanly to v6 without losing vocabulary or decks', async () => {
    const dbName = uniqueDbName('yakou_v5_to_v6');
    const legacy = new Dexie(dbName);
    legacy.version(5).stores({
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
    await legacy.open();
    await legacy.table('vocabulary').add({
      id: 'voc_legacy_1',
      dedupeKey: '夜行::やこう',
      headword: '夜行',
      reading: 'やこう',
      meaningsVi: ['dạ hành'],
      viStatus: 'human-reviewed',
      meaningsEn: ['traveling at night'],
      sinoVi: ['DẠ HÀNH'],
      pos: ['n'],
      tags: ['legacy'],
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    });
    legacy.close();

    const upgraded = createYakouDatabase(dbName);
    await upgraded.open();
    expect(upgraded.verno).toBe(7);
    const preserved = await upgraded.vocabulary.get('voc_legacy_1');
    expect(preserved?.headword).toBe('夜行');
    expect(await upgraded.ocrAttachments.count()).toBe(0);
    upgraded.close();
  });

  it('upgrades existing v6 database to v7 adding default ocr settings with externalImageConsent=false', async () => {
    const dbName = uniqueDbName('yakou_v6_to_v7');
    const v6 = new Dexie(dbName);
    v6.version(6).stores({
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
    await v6.open();
    await v6.table('settings').put({
      key: 'app',
      value: {
        theme: 'dark',
        locale: 'vi',
        showFurigana: true,
        showSinoVi: true,
        showEnglish: true,
        captureSentenceByDefault: false,
        captureSourceUrlByDefault: false,
        popupMaxCandidates: 5,
      },
      updatedAt: '2026-12-29T00:00:00.000Z',
    });
    v6.close();

    const v7 = createYakouDatabase(dbName);
    await v7.open();
    expect(v7.verno).toBe(7);
    const appRow = await v7.settings.get('app');
    const ocr = (appRow?.value as { ocr?: { mode: string; externalImageConsent: boolean } })?.ocr;
    expect(ocr?.mode).toBe('local');
    expect(ocr?.externalImageConsent).toBe(false);
    v7.close();
  });

  it('saves OCR vocabulary with provenance, optional user-consented attachment, and cleans up on delete', async () => {
    const db = createYakouDatabase(uniqueDbName('yakou_ocr_attach'));
    await ensureDefaultDeck(db);

    const noAttach = await saveOcrVocabulary(
      db,
      {
        headword: '静か',
        reading: 'しずか',
        meaningsVi: ['yên tĩnh'],
        viStatus: 'human-reviewed',
        meaningsEn: ['quiet'],
        sinoVi: ['TĨNH'],
        pos: ['adj-na'],
        tags: ['ocr'],
      },
      { ocrProvenance: SAMPLE_PROVENANCE, includeImageAttachment: false },
    );
    expect(noAttach.attachment).toBeUndefined();
    expect(noAttach.item.ocrProvenance?.model).toBe('jpn');

    const withAttach = await saveOcrVocabulary(
      db,
      {
        headword: '友達',
        reading: 'ともだち',
        meaningsVi: ['bạn bè'],
        viStatus: 'human-reviewed',
        meaningsEn: ['friend'],
        sinoVi: ['HỮU ĐẠT'],
        pos: ['n'],
        tags: ['ocr'],
      },
      {
        ocrProvenance: SAMPLE_PROVENANCE,
        includeImageAttachment: true,
        attachment: {
          mimeType: 'image/png',
          width: 1,
          height: 1,
          dataUrl: TINY_PNG_DATA_URL,
          byteLength: 70,
        },
        addToDeckId: DEFAULT_DECK_ID,
      },
    );
    expect(withAttach.attachment).toBeDefined();
    expect(withAttach.addedToDeck).toBe(true);

    const attId = withAttach.attachment!.id;
    expect(await getOcrAttachment(db, attId)).toBeDefined();

    // Deleting attachment clears reference on vocab without deleting vocab
    expect(await deleteOcrAttachment(db, attId)).toBe(true);
    expect(await getOcrAttachment(db, attId)).toBeUndefined();
    const afterDetach = await db.vocabulary.get(withAttach.item.id);
    expect(afterDetach?.ocrImageAttachmentId).toBeUndefined();

    // Deleting vocab cascades remaining attachments
    const res2 = await saveOcrVocabulary(
      db,
      {
        headword: '駅',
        reading: 'えき',
        meaningsVi: ['nhà ga'],
        viStatus: 'human-reviewed',
        meaningsEn: ['station'],
        sinoVi: ['DỊCH'],
        pos: ['n'],
        tags: ['ocr'],
      },
      {
        ocrProvenance: SAMPLE_PROVENANCE,
        includeImageAttachment: true,
        attachment: {
          mimeType: 'image/png',
          width: 1,
          height: 1,
          dataUrl: TINY_PNG_DATA_URL,
          byteLength: 70,
        },
      },
    );
    await deleteVocabulary(db, res2.item.id);
    expect(await db.ocrAttachments.count()).toBe(0);
    db.close();
  });

  it('prevents duplicates and preserves existing FSRS review history when mining OCR words again', async () => {
    const db = createYakouDatabase(uniqueDbName('yakou_ocr_fsrs'));
    const deck = await ensureDefaultDeck(db);

    const first = await saveOcrVocabulary(
      db,
      {
        headword: '夜行',
        reading: 'やこう',
        meaningsVi: ['dạ hành'],
        viStatus: 'human-reviewed',
        meaningsEn: ['night travel'],
        sinoVi: ['DẠ HÀNH'],
        pos: ['n'],
        tags: ['ocr'],
      },
      { ocrProvenance: SAMPLE_PROVENANCE, addToDeckId: deck.id },
    );

    try {
      const cards = await db.srsCards.toArray();
      const targetCard = cards[0]!;
      const now = new Date('2026-12-29T06:00:00.000Z');
      await submitCardReview(db, {
        cardId: targetCard.id,
        rating: 3,
        now,
        durationMs: 2500,
        reviewEventId: 'rev_ocr_1',
      });

      const beforeLogs = await db.reviewLogs.count();
      const beforeDue = (await db.srsCards.get(targetCard.id))?.scheduling.due;

      // Re-save duplicate OCR item into the same deck
      const second = await saveOcrVocabulary(
        db,
        {
          headword: '夜行',
          reading: 'やこう',
          meaningsVi: ['dạ hành (mới)'],
          viStatus: 'human-reviewed',
          meaningsEn: ['night travel'],
          sinoVi: ['DẠ HÀNH'],
          pos: ['n'],
          tags: ['manga'],
        },
        { ocrProvenance: SAMPLE_PROVENANCE, addToDeckId: deck.id },
      );

      expect(second.duplicate).toBe(true);
      expect(second.item.id).toBe(first.item.id);
      expect(await db.reviewLogs.count()).toBe(beforeLogs);
      expect((await db.srsCards.get(targetCard.id))?.scheduling.due).toBe(beforeDue);

      await addVocabularyToDeck(db, [first.item.id], deck.id);
      expect(await db.reviewLogs.count()).toBe(beforeLogs);
    } finally {
      db.close();
    }
  });
});
