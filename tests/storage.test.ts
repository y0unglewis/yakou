import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  buildDedupeKey,
  checkDuplicate,
  createYakouDatabase,
  deleteVocabulary,
  exportVocabularyBundle,
  importVocabularyBundle,
  listVocabulary,
  saveVocabulary,
  updateVocabulary,
  validateExportBundle,
  type YakouDatabase,
} from '@yakou/storage';

let db: YakouDatabase;
let seq = 0;

beforeEach(async () => {
  seq += 1;
  db = createYakouDatabase(`yakou_test_${Date.now()}_${seq}`);
  await db.open();
});

describe('Vocabulary CRUD and duplicate detection', () => {
  it('saves, reads, updates, searches, and deletes vocabulary items', async () => {
    const saved = await saveVocabulary(db, {
      dictionaryId: 'jm:1436730',
      headword: '諦める',
      reading: 'あきらめる',
      meaningsVi: ['từ bỏ'],
      viStatus: 'ai-reviewed',
      meaningsEn: ['to give up'],
      sinoVi: ['諦:đế'],
      pos: ['v1', 'vt'],
      jlptLevel: 'N3',
      sentence: '留学を諦めるつもりはない。',
      source: {
        url: 'https://example.com/article',
        title: 'Reading Practice',
        capturedAt: new Date().toISOString(),
      },
      tags: ['N3', 'verb'],
    });

    expect(saved.saved).toBe(true);
    expect(saved.duplicate).toBe(false);

    // Search by Vietnamese meaning, Sino-Vietnamese, and reading
    expect((await listVocabulary(db, { query: 'từ bỏ' })).length).toBe(1);
    expect((await listVocabulary(db, { query: 'đế' })).length).toBe(1);
    expect((await listVocabulary(db, { jlptLevel: 'N3', tag: 'verb' })).length).toBe(1);
    expect((await listVocabulary(db, { jlptLevel: 'N5' })).length).toBe(0);

    // Update
    const updated = await updateVocabulary(db, saved.item.id, {
      notes: 'Tha động từ đi với を',
      tags: ['N3', 'core'],
    });
    expect(updated?.notes).toBe('Tha động từ đi với を');
    expect(updated?.tags).toEqual(['N3', 'core']);

    // Delete
    expect(await deleteVocabulary(db, saved.item.id)).toBe(true);
    expect(await deleteVocabulary(db, saved.item.id)).toBe(false);
    expect((await listVocabulary(db)).length).toBe(0);
  });

  it('prevents duplicate entries by normalized headword + kana reading', async () => {
    expect(buildDedupeKey('テーブル', 'テーブル')).toBe(buildDedupeKey('テーブル', 'てーぶる'));

    await saveVocabulary(db, {
      headword: '食べる',
      reading: 'たべる',
      meaningsVi: ['ăn'],
      viStatus: 'verified',
      meaningsEn: ['to eat'],
      sinoVi: ['食:thực'],
      pos: ['v1'],
      tags: [],
    });

    const dupCheck = await checkDuplicate(db, '食べる', 'タベル');
    expect(dupCheck.isDuplicate).toBe(true);

    const rejected = await saveVocabulary(db, {
      headword: '食べる',
      reading: 'タベル',
      meaningsVi: ['khác'],
      viStatus: 'verified',
      meaningsEn: ['to eat'],
      sinoVi: [],
      pos: ['v1'],
      tags: [],
    });
    expect(rejected.saved).toBe(false);
    expect(rejected.duplicate).toBe(true);
    expect((await listVocabulary(db)).length).toBe(1);
  });
});

describe('Import/export validation & portability', () => {
  it('round-trips a versioned v1 export bundle between two separate origins/databases', async () => {
    await saveVocabulary(db, {
      headword: '夜行',
      reading: 'やこう',
      meaningsVi: ['đi đêm'],
      viStatus: 'verified',
      meaningsEn: ['night travel'],
      sinoVi: ['夜:dạ', '行:hành'],
      pos: ['n'],
      tags: ['brand'],
    });

    const bundle = await exportVocabularyBundle(db, 'yakou-extension');
    const json = JSON.stringify(bundle);
    expect(bundle.schemaVersion).toBe(1);
    expect(bundle.format).toBe('yakou-vocabulary-export');

    const targetDb = createYakouDatabase(`yakou_web_test_${Date.now()}_${seq}`);
    const firstImport = await importVocabularyBundle(targetDb, json, 'skip');
    expect(firstImport).toMatchObject({ ok: true, imported: 1, updated: 0, skippedDuplicates: 0 });

    const dupImport = await importVocabularyBundle(targetDb, json, 'skip');
    expect(dupImport).toMatchObject({ ok: true, imported: 0, updated: 0, skippedDuplicates: 1 });

    const overwriteImport = await importVocabularyBundle(targetDb, json, 'overwrite');
    expect(overwriteImport).toMatchObject({ ok: true, imported: 0, updated: 1, skippedDuplicates: 0 });
  });

  it('rejects invalid JSON, unsupported schemaVersion, unsafe URLs, and secret fields', () => {
    expect(validateExportBundle('{broken').ok).toBe(false);
    expect(validateExportBundle('').ok).toBe(false);

    expect(
      validateExportBundle(
        JSON.stringify({
          format: 'yakou-vocabulary-export',
          schemaVersion: 99,
          exportedAt: new Date().toISOString(),
          sourceApp: 'yakou-extension',
          items: [],
        }),
      ).ok,
    ).toBe(false);

    // Reject javascript: URL
    expect(
      validateExportBundle(
        JSON.stringify({
          format: 'yakou-vocabulary-export',
          schemaVersion: 1,
          exportedAt: new Date().toISOString(),
          sourceApp: 'yakou-extension',
          items: [
            {
              id: 'voc_1',
              dedupeKey: 'a::a',
              headword: 'あ',
              reading: 'あ',
              meaningsVi: [],
              meaningsEn: [],
              source: { url: 'javascript:alert(1)', capturedAt: new Date().toISOString() },
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            },
          ],
        }),
      ).ok,
    ).toBe(false);

    // Reject secret fields anywhere in bundle
    expect(
      validateExportBundle(
        JSON.stringify({
          format: 'yakou-vocabulary-export',
          schemaVersion: 1,
          exportedAt: new Date().toISOString(),
          sourceApp: 'yakou-extension',
          apiKey: 'placeholder-rejected-secret-value',
          items: [],
        }),
      ).ok,
    ).toBe(false);
  });
});

describe('Storage migrations (v1 -> v2)', () => {
  it('upgrades existing v1 vocabulary rows with default updatedAt, tags, sinoVi, and viStatus', async () => {
    const dbName = `yakou_mig_${Date.now()}_${seq}`;
    // Seed a raw IndexedDB version 10 (Dexie version 1 maps to IDB version 10) database
    await new Promise<void>((resolve, reject) => {
      const req = indexedDB.open(dbName, 10);
      req.onupgradeneeded = () => {
        const rawDb = req.result;
        const vocab = rawDb.createObjectStore('vocabulary', { keyPath: 'id' });
        vocab.createIndex('dedupeKey', 'dedupeKey', { unique: true });
        vocab.createIndex('headword', 'headword');
        vocab.createIndex('reading', 'reading');
        vocab.createIndex('createdAt', 'createdAt');
        rawDb.createObjectStore('settings', { keyPath: 'key' });
        const origins = rawDb.createObjectStore('authorizedOrigins', { keyPath: 'origin' });
        origins.createIndex('enabledAt', 'enabledAt');
      };
      req.onsuccess = () => {
        const rawDb = req.result;
        const tx = rawDb.transaction('vocabulary', 'readwrite');
        tx.objectStore('vocabulary').add({
          id: 'voc_legacy_1',
          dedupeKey: '猫::ねこ',
          headword: '猫',
          reading: 'ねこ',
          meaningsVi: ['con mèo'],
          meaningsEn: ['cat'],
          createdAt: '2026-01-01T00:00:00.000Z',
        });
        tx.oncomplete = () => {
          rawDb.close();
          resolve();
        };
        tx.onerror = () => reject(tx.error);
      };
      req.onerror = () => reject(req.error);
    });

    // Reopen with YakouDatabase (runs Dexie v2 upgrade)
    const v2 = createYakouDatabase(dbName);
    await v2.open();
    const migrated = await v2.vocabulary.get('voc_legacy_1');
    expect(migrated).toBeDefined();
    expect(migrated?.updatedAt).toBe('2026-01-01T00:00:00.000Z');
    expect(migrated?.tags).toEqual([]);
    expect(migrated?.sinoVi).toEqual([]);
    expect(migrated?.pos).toEqual([]);
    expect(migrated?.viStatus).toBe('human-reviewed');
    v2.close();
  });

  it('normalizes legacy v1 "verified" viStatus to "human-reviewed" on import', () => {
    const legacyJson = JSON.stringify({
      format: 'yakou-vocabulary-export',
      schemaVersion: 1,
      exportedAt: '2026-01-01T00:00:00.000Z',
      sourceApp: 'yakou-extension',
      items: [
        {
          id: 'voc_v1_compat',
          dedupeKey: '夜::よる',
          headword: '夜',
          reading: 'よる',
          meaningsVi: ['ban đêm'],
          viStatus: 'verified',
          meaningsEn: ['night'],
          sinoVi: ['夜:dạ'],
          pos: ['n'],
          tags: ['N5'],
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
      ],
    });
    const parsed = validateExportBundle(legacyJson);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.bundle.items[0]?.viStatus).toBe('human-reviewed');
    }
  });
});
