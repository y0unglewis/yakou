import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import {
  ANKI_FIELD_NAMES,
  type SrsNote,
} from '@yakou/shared-types';
import {
  APKG_INTEROP_STATUS,
  exportNotesToDelimited,
  getYakouAnkiCardTemplate,
  parseDelimitedNotes,
} from '@yakou/srs-engine';
import {
  createDeck,
  createYakouDatabase,
  importDelimitedNotesToDeck,
  listSrsCards,
  listSrsNotes,
} from '@yakou/storage';

const SAMPLE_NOTE: SrsNote = {
  id: 'note_stable_123',
  dedupeKey: '夜行::やこう',
  deckId: 'deck_default',
  headword: '夜行',
  reading: 'やこう',
  furigana: '夜行[やこう]',
  meaningsVi: ['đi đêm', 'chuyến đêm'],
  viStatus: 'human-reviewed',
  meaningsEn: ['night travel', 'going out at night'],
  sinoVi: ['夜:dạ', '行:hành'],
  pos: ['n', 'vs'],
  jlptLevel: 'N3',
  sentence: '夜行列車で出発した。',
  translationVi: 'Tôi khởi hành bằng "tàu đêm", rất yên tĩnh.',
  translationEn: 'I departed by "night train", very quiet.',
  source: {
    url: 'https://example.com/article',
    title: 'Night Article',
    capturedAt: '2026-12-29T00:00:00.000Z',
  },
  tags: ['N3', 'travel'],
  createdAt: '2026-12-29T00:00:00.000Z',
  updatedAt: '2026-12-29T00:00:00.000Z',
};

describe('Anki interoperability (TSV / CSV & Yakou template)', () => {
  it('exports all 13 Anki fields in TSV/CSV cleanly and excludes secrets', () => {
    const tsv = exportNotesToDelimited([SAMPLE_NOTE], 'tsv', {
      includeAnkiHeaders: true,
      includeNoteId: true,
    });
    expect(tsv).toContain('#separator:tab');
    expect(tsv).toContain(`#columns:${ANKI_FIELD_NAMES.join('\t')}\tYakouNoteId`);
    expect(tsv).toContain('note_stable_123');
    expect(tsv).not.toContain('apiKey');

    const parsedTsv = parseDelimitedNotes(tsv, '\t');
    expect(parsedTsv.ok).toBe(true);
    expect(parsedTsv.rows[0]?.noteId).toBe('note_stable_123');
    expect(parsedTsv.rows[0]?.headword).toBe('夜行');
    expect(parsedTsv.rows[0]?.source?.url).toBe('https://example.com/article');

    const csv = exportNotesToDelimited([SAMPLE_NOTE], 'csv', { includeNoteId: true });
    const parsedCsv = parseDelimitedNotes(csv, ',');
    expect(parsedCsv.ok).toBe(true);
    expect(parsedCsv.rows[0]?.translationVi).toBe('Tôi khởi hành bằng "tàu đêm", rất yên tĩnh.');
    expect(parsedCsv.rows[0]?.jlptLevel).toBe('N3');
  });

  it('supports custom field mapping and rejects secret headers or unsafe source URLs', () => {
    const customCsv = 'Word,Kana,MeaningVi\n食べる,たべる,ăn';
    const mapped = parseDelimitedNotes(customCsv, ',', {
      Word: 'Japanese',
      Kana: 'Reading',
      MeaningVi: 'Vietnamese',
    });
    expect(mapped.ok).toBe(true);
    expect(mapped.rows[0]?.headword).toBe('食べる');
    expect(mapped.rows[0]?.meaningsVi).toEqual(['ăn']);

    const badSecret = 'Japanese\tReading\tapiKey\n猫\tねこ\tleak';
    expect(parseDelimitedNotes(badSecret, '\t').ok).toBe(false);

    const badUrl = 'Japanese\tReading\tSource\n猫\tねこ\tjavascript:alert(1)';
    const urlRes = parseDelimitedNotes(badUrl, '\t');
    expect(urlRes.ok).toBe(false);
    expect(urlRes.errors[0]).toContain('Unsafe source URL');
  });

  it('round-trips TSV import into IndexedDB preserving duplicates and stable IDs', async () => {
    const db = createYakouDatabase(`yakou_anki_imp_${Date.now()}`);
    await db.open();
    const deck = await createDeck(db, {
      name: 'Anki Import',
      enabledCardTypes: ['kanji-to-meaning', 'sentence-cloze'],
    });
    const tsv = exportNotesToDelimited([SAMPLE_NOTE], 'tsv', {
      includeAnkiHeaders: true,
      includeNoteId: true,
    });
    const r1 = await importDelimitedNotesToDeck(db, tsv, 'tsv', deck.id, { mode: 'skip' });
    expect(r1.ok).toBe(true);
    expect(r1.importedNotes).toBe(1);
    expect(r1.createdCards).toBe(2);

    const notes = await listSrsNotes(db, deck.id);
    expect(notes[0]?.id).toBe('note_stable_123');
    expect(await listSrsCards(db, deck.id)).toHaveLength(2);

    const r2 = await importDelimitedNotesToDeck(db, tsv, 'tsv', deck.id, { mode: 'skip' });
    expect(r2.skippedDuplicates).toBe(1);
    expect(r2.importedNotes).toBe(0);
    db.close();
  });

  it('provides Yakou 13-field Anki template and honest APKG status metadata', () => {
    const tpl = getYakouAnkiCardTemplate();
    expect(tpl.frontHtml).toContain('{{Japanese}}');
    expect(tpl.backHtml).toContain('{{SinoVietnamese}}');
    expect(tpl.backHtml).toContain('{{ExampleVietnamese}}');
    expect(APKG_INTEROP_STATUS.supported).toBe(false);
    expect(APKG_INTEROP_STATUS.reason).toContain('AGPL-3.0');
  });
});
