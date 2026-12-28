import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ShardedDictionaryEngine } from '@yakou/dictionary';
import type { KanjiEntry } from '@yakou/shared-types';

const COMPILED_DIR = path.resolve('data/compiled');
const SEED_PATH = path.resolve('data/seed/seed-pack.json');

function createRealOrSeedEngine(): ShardedDictionaryEngine {
  if (fs.existsSync(path.join(COMPILED_DIR, 'manifest.json'))) {
    return new ShardedDictionaryEngine({
      loadJson: async (rel) => JSON.parse(fs.readFileSync(path.join(COMPILED_DIR, rel), 'utf8')),
      loadBinary: async (rel) => {
        const buf = fs.readFileSync(path.join(COMPILED_DIR, rel));
        return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
      },
    });
  }
  const pack = JSON.parse(fs.readFileSync(SEED_PATH, 'utf8'));
  const kanjiEntries = pack.kanjiEntries as Record<string, KanjiEntry>;
  return new ShardedDictionaryEngine({
    loadJson: async (rel) => {
      if (rel === 'manifest.json') {
        return {
          schemaVersion: 2,
          builtAt: pack.generatedAt,
          mode: 'seed',
          compression: 'none',
          shardCount: 1,
          kanjiShardCount: 1,
          counts: { entries: 0, kanji: Object.keys(kanjiEntries).length, withViMeanings: 0, kanjiWithSinoVi: 0, jlpt: { N5: 0, N4: 0, N3: 0, N2: 0, N1: 0, unclassified: 0 } },
          attributions: [],
        };
      }
      return kanjiEntries;
    },
  });
}

describe('Sino-Vietnamese Kanji readings regression (学, 国, 語, 駅, 食, 夜, 行)', () => {
  it('resolves all 7 core kanji with validated readings while preserving ON/KUN separation', async () => {
    const engine = createRealOrSeedEngine();
    const targets = ['学', '国', '語', '駅', '食', '夜', '行'];
    const entries = await engine.lookupKanji(targets);
    const byChar = new Map(entries.map((e) => [e.character, e]));

    expect(byChar.get('学')?.sinoVi).toContain('học');
    expect(byChar.get('国')?.sinoVi).toContain('quốc');
    expect(byChar.get('語')?.sinoVi).toContain('ngữ');
    expect(byChar.get('駅')?.sinoVi).toContain('dịch');
    expect(byChar.get('食')?.sinoVi).toContain('thực');
    expect(byChar.get('夜')?.sinoVi).toContain('dạ');
    expect(byChar.get('行')?.sinoVi).toEqual(expect.arrayContaining(['hành', 'hàng']));

    // Ensure Japanese ON/KUN readings remain strictly separate from Sino-Vietnamese
    for (const ch of targets) {
      const entry = byChar.get(ch)!;
      expect(entry.onReadings.length).toBeGreaterThan(0);
      expect(entry.sinoVi.every((r) => !/[\u3040-\u30ff]/.test(r))).toBe(true);
      expect(entry.sinoViSources && entry.sinoViSources.length > 0).toBe(true);
    }

    // Ensure Shinjitai-Kyūjitai variants are tracked cleanly when available
    expect(byChar.get('学')?.variants).toContain('學');
    expect(byChar.get('国')?.variants).toContain('國');
  });

  it('never fabricates readings for unknown/unmapped characters', async () => {
    const engine = createRealOrSeedEngine();
    const [unknown] = await engine.lookupKanji(['★']);
    expect(unknown?.character).toBe('★');
    expect(unknown?.sinoVi).toEqual([]);
    expect(unknown?.onReadings).toEqual([]);
    expect(unknown?.kunReadings).toEqual([]);
  });
});
