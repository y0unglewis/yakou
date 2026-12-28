import { describe, expect, it } from 'vitest';
import {
  formatShardPath,
  getKanjiShardIndex,
  getVocabShardIndex,
  ShardedDictionaryEngine,
} from '@yakou/dictionary';
import type { DictionaryEntry, DictionaryManifest, KanjiEntry, VocabShard } from '@yakou/shared-types';

function createFixtureEngine(entries: DictionaryEntry[], kanji: Record<string, KanjiEntry>) {
  const shardCount = 64;
  const kanjiShardCount = 16;
  const vocabShards = Array.from({ length: shardCount }, (): VocabShard => ({ keys: {}, entries: {} }));
  const kanjiShards = Array.from({ length: kanjiShardCount }, (): Record<string, KanjiEntry> => ({}));

  for (const e of entries) {
    for (const k of new Set([e.headword, e.reading, ...e.altHeadwords, ...e.altReadings])) {
      const idx = getVocabShardIndex(k, shardCount);
      vocabShards[idx]!.entries[e.id] = e;
      const list = vocabShards[idx]!.keys[k] ?? [];
      if (!list.includes(e.id)) list.push(e.id);
      vocabShards[idx]!.keys[k] = list;
    }
  }

  for (const [ch, entry] of Object.entries(kanji)) {
    kanjiShards[getKanjiShardIndex(ch, kanjiShardCount)]![ch] = entry;
  }

  const manifest: DictionaryManifest = {
    schemaVersion: 1,
    builtAt: '2026-12-28T00:00:00.000Z',
    mode: 'seed',
    shardCount,
    kanjiShardCount,
    counts: {
      entries: entries.length,
      kanji: Object.keys(kanji).length,
      withViMeanings: entries.filter((e) => e.senses.some((s) => s.meaningsVi.length > 0)).length,
      kanjiWithSinoVi: Object.values(kanji).filter((k) => k.sinoVi.length > 0).length,
      jlpt: { N5: 1, N4: 0, N3: 1, N2: 0, N1: 0, unclassified: 1 },
    },
    attributions: [],
  };

  const loadedPaths: string[] = [];
  const engine = new ShardedDictionaryEngine({
    loadJson: async (relPath: string) => {
      loadedPaths.push(relPath);
      if (relPath === 'manifest.json') return manifest;
      for (let i = 0; i < shardCount; i++) {
        if (relPath === formatShardPath('vocab', i)) return vocabShards[i];
      }
      for (let i = 0; i < kanjiShardCount; i++) {
        if (relPath === formatShardPath('kanji', i)) return kanjiShards[i];
      }
      throw new Error(`Missing shard: ${relPath}`);
    },
    maxVocabShards: 4,
    maxKanjiShards: 2,
  });

  return { engine, loadedPaths };
}

const SAMPLE_ENTRIES: DictionaryEntry[] = [
  {
    id: 'jm:1358280',
    headword: '食べる',
    reading: 'たべる',
    altHeadwords: [],
    altReadings: [],
    kanji: ['食'],
    pos: ['v1', 'vt'],
    jlptLevel: 'N5',
    isCommon: true,
    senses: [
      {
        senseNumber: 1,
        pos: ['v1', 'vt'],
        meaningsEn: ['to eat'],
        meaningsVi: [],
        viStatus: 'unavailable',
      },
    ],
    sources: ['JMdict_e'],
  },
  {
    id: 'jm:1436730',
    headword: '諦める',
    reading: 'あきらめる',
    altHeadwords: [],
    altReadings: [],
    kanji: ['諦'],
    pos: ['v1', 'vt'],
    jlptLevel: 'N3',
    isCommon: true,
    senses: [
      {
        senseNumber: 1,
        pos: ['v1', 'vt'],
        meaningsEn: ['to give up'],
        meaningsVi: ['từ bỏ', 'thôi theo đuổi'],
        viStatus: 'ai-reviewed',
        viProvenance: 'japanese-vocabulary-database:bebop-extension:N3:18',
      },
    ],
    sources: ['JMdict_e', 'japanese-vocabulary-database'],
  },
  {
    id: 'jm:100',
    headword: '橋',
    reading: 'はし',
    altHeadwords: [],
    altReadings: [],
    kanji: ['橋'],
    pos: ['n'],
    isCommon: true,
    senses: [
      { senseNumber: 1, pos: ['n'], meaningsEn: ['bridge'], meaningsVi: [], viStatus: 'unavailable' },
    ],
    sources: ['JMdict_e'],
  },
  {
    id: 'jm:101',
    headword: '箸',
    reading: 'はし',
    altHeadwords: [],
    altReadings: [],
    kanji: ['箸'],
    pos: ['n'],
    isCommon: true,
    senses: [
      { senseNumber: 1, pos: ['n'], meaningsEn: ['chopsticks'], meaningsVi: [], viStatus: 'unavailable' },
    ],
    sources: ['JMdict_e'],
  },
];

const SAMPLE_KANJI: Record<string, KanjiEntry> = {
  食: {
    character: '食',
    sinoVi: ['thực'],
    onReadings: ['ショク'],
    kunReadings: ['た.べる'],
    meaningsEn: ['eat', 'food'],
    strokeCount: 9,
  },
  諦: {
    character: '諦',
    sinoVi: ['đế'],
    onReadings: ['テイ'],
    kunReadings: ['あきら.める'],
    meaningsEn: ['abandon', 'resign'],
    strokeCount: 16,
  },
};

describe('ShardedDictionaryEngine', () => {
  it('lazily loads only manifest on init and resolves inflected lookups', async () => {
    const { engine, loadedPaths } = createFixtureEngine(SAMPLE_ENTRIES, SAMPLE_KANJI);
    await engine.init();
    expect(loadedPaths).toEqual(['manifest.json']);

    const res = await engine.lookup('食べませんでした');
    expect(res.status).toBe('ok');
    expect(res.candidates[0]?.entry.headword).toBe('食べる');
    expect(res.candidates[0]?.matchType).toBe('deinflected');
    expect(res.candidates[0]?.kanjiDetails[0]?.sinoVi).toEqual(['thực']);
    // Must not eagerly load every shard (80 total shards in production layout)
    expect(loadedPaths.length).toBeLessThan(40);
  });

  it('returns multiple homophone candidates when reading is ambiguous', async () => {
    const { engine } = createFixtureEngine(SAMPLE_ENTRIES, SAMPLE_KANJI);
    const res = await engine.lookup('はし');
    expect(res.status).toBe('ok');
    expect(res.candidates.map((c) => c.entry.headword)).toEqual(expect.arrayContaining(['橋', '箸']));
  });

  it('preserves explicit unavailable VI meanings and missing kanji metadata without fabricating', async () => {
    const { engine } = createFixtureEngine(SAMPLE_ENTRIES, SAMPLE_KANJI);
    const res = await engine.lookup('橋');
    expect(res.status).toBe('ok');
    expect(res.candidates[0]?.entry.senses[0]?.viStatus).toBe('unavailable');
    expect(res.candidates[0]?.entry.senses[0]?.meaningsVi).toEqual([]);
    // Kanji 橋 is intentionally absent from SAMPLE_KANJI
    expect(res.candidates[0]?.kanjiDetails[0]).toMatchObject({
      character: '橋',
      sinoVi: [],
      onReadings: [],
    });
  });

  it('handles out-of-dictionary, empty, non-Japanese, and initialization errors gracefully', async () => {
    const { engine } = createFixtureEngine(SAMPLE_ENTRIES, SAMPLE_KANJI);
    expect((await engine.lookup('')).status).toBe('empty');
    expect((await engine.lookup('hello world')).status).toBe('non_japanese');
    expect((await engine.lookup('存在しない言葉')).status).toBe('not_found');

    const broken = new ShardedDictionaryEngine({
      loadJson: async () => {
        throw new Error('offline asset missing');
      },
    });
    const errRes = await broken.lookup('食べる');
    expect(errRes.status).toBe('error');
    expect(errRes.errorMessage).toContain('offline asset missing');
  });

  it('tokenizes sentences locally without conflating with translation', async () => {
    const { engine } = createFixtureEngine(SAMPLE_ENTRIES, SAMPLE_KANJI);
    const res = await engine.lookup('はしで食べませんでした。');
    expect(res.isSentence).toBe(true);
    expect(res.tokens.some((t) => t.surface === 'はし' && t.found)).toBe(true);
    expect(res.tokens.some((t) => t.surface === '食べませんでした' && t.found)).toBe(true);
  });
});
