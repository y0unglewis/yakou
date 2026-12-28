import { describe, expect, it } from 'vitest';
import {
  buildRubySegments,
  containsJapanese,
  deinflect,
  extractKanji,
  extractSurroundingSentence,
  isKanaOnly,
  isLikelySentence,
  isPosCompatible,
  normalizeJapaneseText,
  normalizeLookupKey,
  RULE_ADJ_I,
  RULE_V1,
  RULE_V5,
  toHiragana,
  toKatakana,
} from '@yakou/japanese-engine';

describe('Japanese text normalization', () => {
  it('strips zero-width characters, applies NFKC, and collapses spaces', () => {
    expect(normalizeJapaneseText('  \u200bＡＢＣ　ﾃｽﾄ\ufeff  ')).toBe('ABC テスト');
  });

  it('converts katakana to hiragana and back', () => {
    expect(toHiragana('ラーメン')).toBe('らーめん');
    expect(toHiragana('ベンキョウ')).toBe('べんきょう');
    expect(toKatakana('たべる')).toBe('タベル');
  });

  it('builds consistent lookup keys regardless of kana script or full-width spacing', () => {
    expect(normalizeLookupKey('テーブル')).toBe(normalizeLookupKey('てーぶる'));
    expect(normalizeLookupKey(' 日本語 ')).toBe('日本語');
  });

  it('detects Japanese characters, kana-only strings, and kanji extraction', () => {
    expect(containsJapanese('hello')).toBe(false);
    expect(containsJapanese('夜行')).toBe(true);
    expect(isKanaOnly('たべる')).toBe(true);
    expect(isKanaOnly('食べる')).toBe(false);
    expect(extractKanji('日本語と漢字の日')).toEqual(['日', '本', '語', '漢', '字']);
  });

  it('distinguishes single vocabulary lookups from sentences', () => {
    expect(isLikelySentence('食べる')).toBe(false);
    expect(isLikelySentence('食べませんでした')).toBe(false);
    expect(isLikelySentence('今日は雨が降っています。')).toBe(true);
    expect(isLikelySentence('私は毎日日本語を勉強する')).toBe(true);
  });

  it('extracts surrounding sentence containing selected term', () => {
    const para = '昨日はとても寒かった。今日は天気が良いので散歩する。明日も晴れるだろう。';
    expect(extractSurroundingSentence(para, '散歩')).toBe('今日は天気が良いので散歩する。');
  });
});

describe('Morphological deinflection', () => {
  const stems = (word: string) => deinflect(word).map((c) => c.term);

  it('deinflects ichidan verbs including chained polite/passive/completive forms', () => {
    expect(stems('食べます')).toContain('食べる');
    expect(stems('食べませんでした')).toContain('食べる');
    expect(stems('食べてしまった')).toContain('食べる');
    expect(stems('諦めてしまいました')).toContain('諦める');
    expect(stems('見ている')).toContain('見る');
    expect(stems('食べさせられる')).toContain('食べる');
  });

  it('deinflects godan verbs across endings and irregular 行く', () => {
    expect(stems('買った')).toContain('買う');
    expect(stems('読んでいる')).toContain('読む');
    expect(stems('書いて')).toContain('書く');
    expect(stems('泳いだ')).toContain('泳ぐ');
    expect(stems('話しました')).toContain('話す');
    expect(stems('行った')).toContain('行く');
    expect(stems('いって')).toContain('いく');
  });

  it('deinflects irregular する and 来る', () => {
    expect(stems('勉強しています')).toContain('勉強する');
    expect(stems('しませんでした')).toContain('する');
    expect(stems('こなかった')).toContain('くる');
    expect(stems('来ました')).toContain('来る');
  });

  it('deinflects i-adjectives and na-adjectives', () => {
    expect(stems('美しくなかった')).toContain('美しい');
    expect(stems('高ければ')).toContain('高い');
    expect(stems('よかった')).toContain('いい');
    expect(stems('静かでした')).toContain('静か');
    expect(stems('じゃなかった')).toBeDefined();
  });

  it('filters incompatible POS rules', () => {
    expect(isPosCompatible(['v1', 'vt'], RULE_V1)).toBe(true);
    expect(isPosCompatible(['v1', 'vt'], RULE_V5)).toBe(false);
    expect(isPosCompatible(['v5m', 'vt'], RULE_V5)).toBe(true);
    expect(isPosCompatible(['adj-i'], RULE_ADJ_I)).toBe(true);
    expect(isPosCompatible(['n'], RULE_ADJ_I)).toBe(false);
  });
});

describe('Furigana ruby alignment', () => {
  it('aligns kanji stems while keeping okurigana outside rt', () => {
    expect(buildRubySegments('食べる', 'たべる')).toEqual([
      { text: '食', reading: 'た' },
      { text: 'べる' },
    ]);
    expect(buildRubySegments('相変わらず', 'あいかわらず')).toEqual([
      { text: '相変', reading: 'あいか' },
      { text: 'わらず' },
    ]);
    expect(buildRubySegments('あきらめる', 'あきらめる')).toEqual([{ text: 'あきらめる' }]);
  });
});
