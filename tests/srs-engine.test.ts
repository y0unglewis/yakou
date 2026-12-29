import { describe, expect, it } from 'vitest';
import {
  buildClozeSentence,
  buildStudyQueue,
  canGenerateCardType,
  checkTypedAnswer,
  computeDailyActivity,
  computeRetrievability,
  generateCardsForNote,
  getDeckDisplayPath,
  getDescendantDeckIds,
  getLocalDayKey,
  isCardDue,
  previewRatings,
  scheduleCardReview,
} from '@yakou/srs-engine';
import {
  ALL_SRS_CARD_TYPES,
  DEFAULT_SRS_CARD_TEMPLATE,
  type SrsCard,
  type SrsDeck,
  type SrsNote,
  type SrsReviewLog,
} from '@yakou/shared-types';

function makeNote(overrides?: Partial<SrsNote>): SrsNote {
  const now = '2026-12-29T00:00:00.000Z';
  return {
    id: 'note_1',
    dedupeKey: '夜行::やこう',
    deckId: 'deck_default',
    headword: '夜行',
    reading: 'やこう',
    furigana: '夜行[やこう]',
    meaningsVi: ['đi đêm'],
    viStatus: 'human-reviewed',
    meaningsEn: ['night travel'],
    sinoVi: ['夜:dạ', '行:hành'],
    pos: ['n'],
    jlptLevel: 'N3',
    sentence: '夜行列車で京都へ行きます。',
    translationVi: 'Tôi đi Kyoto bằng tàu đêm.',
    translationEn: 'I am going to Kyoto by night train.',
    tags: ['N3'],
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeDeck(overrides?: Partial<SrsDeck>): SrsDeck {
  const now = '2026-12-29T00:00:00.000Z';
  return {
    id: 'deck_root',
    name: 'JLPT N3',
    enabledCardTypes: [...ALL_SRS_CARD_TYPES],
    dailyNewLimit: 2,
    dailyReviewLimit: 2,
    dailyGoalCards: 4,
    desiredRetention: 0.9,
    enableFuzz: false,
    template: { ...DEFAULT_SRS_CARD_TEMPLATE },
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe('FSRS scheduler & retrievability (ts-fsrs)', () => {
  it('computes rating previews and advances stability/difficulty/due dates properly', () => {
    const t0 = new Date('2026-12-29T08:00:00.000Z');
    const note = makeNote();
    const [card] = generateCardsForNote(note, ['kanji-to-meaning'], [], t0);
    expect(card).toBeDefined();

    const previews = previewRatings(card!, t0, { enableFuzz: false });
    expect(previews[1].intervalMs).toBeLessThanOrEqual(previews[2].intervalMs);
    expect(previews[2].intervalMs).toBeLessThanOrEqual(previews[3].intervalMs);
    expect(previews[3].intervalMs).toBeLessThanOrEqual(previews[4].intervalMs);

    const easyResult = scheduleCardReview(card!, 4, t0, { enableFuzz: false });
    expect(easyResult.stateBefore).toBe(0);
    expect(easyResult.nextScheduling.reps).toBe(1);
    expect(easyResult.nextScheduling.stability).toBeGreaterThan(0);
    expect(easyResult.nextScheduling.difficulty).toBeGreaterThan(0);

    const reviewedCard: SrsCard = { ...card!, scheduling: easyResult.nextScheduling };
    const rSoon = computeRetrievability(reviewedCard, new Date(t0.getTime() + 3600_000));
    const rLater = computeRetrievability(reviewedCard, new Date(t0.getTime() + 30 * 86_400_000));
    expect(rSoon).toBeGreaterThan(rLater);
    expect(isCardDue(reviewedCard, t0)).toBe(false);
    expect(isCardDue(reviewedCard, new Date(Date.parse(reviewedCard.scheduling.due) + 1000))).toBe(true);
  });

  it('handles timezone offsets and 4 AM study day rollover deterministically', () => {
    // 2026-12-29T20:30:00Z = 2026-12-30 03:30 UTC+7 (before 4 AM rollover -> still 2026-12-29)
    const beforeRollover = new Date('2026-12-29T20:30:00.000Z');
    expect(getLocalDayKey(beforeRollover, { rolloverHour: 4, timeZoneOffsetMinutes: -420 })).toBe(
      '2026-12-29',
    );
    // 2026-12-29T21:30:00Z = 2026-12-30 04:30 UTC+7 (after 4 AM rollover -> 2026-12-30)
    const afterRollover = new Date('2026-12-29T21:30:00.000Z');
    expect(getLocalDayKey(afterRollover, { rolloverHour: 4, timeZoneOffsetMinutes: -420 })).toBe(
      '2026-12-30',
    );
    // Same UTC instant in UTC-5 (New York) is 2026-12-29 16:30 -> 2026-12-29
    expect(getLocalDayKey(afterRollover, { rolloverHour: 4, timeZoneOffsetMinutes: 300 })).toBe(
      '2026-12-29',
    );
  });
});

describe('Independent 7 card types & eligibility guards', () => {
  it('generates all 7 card types for complete notes and skips missing fields safely', () => {
    const complete = makeNote();
    const cards = generateCardsForNote(complete, ALL_SRS_CARD_TYPES, [], new Date('2026-12-29T00:00:00Z'));
    expect(cards).toHaveLength(7);

    // Kana-only word with no VI meaning and no matching sentence
    const incomplete = makeNote({
      id: 'note_2',
      headword: 'とても',
      reading: 'とても',
      meaningsVi: [],
      sentence: 'これは別の文です。',
    });
    expect(canGenerateCardType(incomplete, 'kanji-to-meaning').eligible).toBe(false);
    expect(canGenerateCardType(incomplete, 'ja-to-kana').eligible).toBe(false);
    expect(canGenerateCardType(incomplete, 'vi-to-ja').eligible).toBe(false);
    expect(canGenerateCardType(incomplete, 'sentence-cloze').eligible).toBe(false);
    expect(canGenerateCardType(incomplete, 'kana-to-meaning').eligible).toBe(true);
    expect(canGenerateCardType(incomplete, 'en-to-ja').eligible).toBe(true);
    expect(canGenerateCardType(incomplete, 'listening-recognition').eligible).toBe(true);

    const generated = generateCardsForNote(incomplete, ALL_SRS_CARD_TYPES);
    expect(generated.map((c) => c.cardType).sort()).toEqual([
      'en-to-ja',
      'kana-to-meaning',
      'listening-recognition',
    ]);
  });

  it('masks cloze sentences and checks typed answers accurately', () => {
    const note = makeNote();
    const cloze = buildClozeSentence(note.sentence!, note.headword, note.reading);
    expect(cloze?.masked).toBe('【＿＿＿】列車で京都へ行きます。');
    expect(cloze?.answer).toBe('夜行');

    expect(checkTypedAnswer('やこう', note, 'ja-to-kana').correct).toBe(true);
    expect(checkTypedAnswer('夜行', note, 'vi-to-ja').correct).toBe(true);
    expect(checkTypedAnswer('đi đêm', note, 'kanji-to-meaning').correct).toBe(true);
    expect(checkTypedAnswer('wrong', note, 'kanji-to-meaning').correct).toBe(false);
  });

  it('never advances sibling cards when one card type is reviewed', () => {
    const t0 = new Date('2026-12-29T00:00:00.000Z');
    const cards = generateCardsForNote(makeNote(), ['kanji-to-meaning', 'kana-to-meaning'], [], t0);
    const updatedKanji = scheduleCardReview(cards[0]!, 3, t0, { enableFuzz: false });
    expect(updatedKanji.nextScheduling.reps).toBe(1);
    expect(cards[1]!.scheduling.reps).toBe(0);
    expect(cards[1]!.scheduling.state).toBe(0);
  });
});

describe('Study queue, subdecks, daily limits & analytics', () => {
  it('enforces daily new/review limits, prioritizes overdue reviews, and includes subdecks', () => {
    const now = new Date('2026-12-29T10:00:00.000Z');
    const rootDeck = makeDeck({ id: 'deck_root', name: 'JLPT', dailyNewLimit: 2, dailyReviewLimit: 1 });
    const subDeck = makeDeck({ id: 'deck_sub', name: 'N3', parentId: 'deck_root' });
    const allDecks = [rootDeck, subDeck];

    expect([...getDescendantDeckIds('deck_root', allDecks)].sort()).toEqual(['deck_root', 'deck_sub']);
    expect(getDeckDisplayPath(subDeck, allDecks)).toBe('JLPT :: N3');

    const baseCard = generateCardsForNote(makeNote(), ['kanji-to-meaning'], [], now)[0]!;
    const cards: SrsCard[] = [
      { ...baseCard, id: 'c_new_1', deckId: 'deck_root', createdAt: '2026-12-20T00:00:00.000Z' },
      { ...baseCard, id: 'c_new_2', deckId: 'deck_sub', createdAt: '2026-12-21T00:00:00.000Z' },
      { ...baseCard, id: 'c_new_3', deckId: 'deck_root', createdAt: '2026-12-22T00:00:00.000Z' },
      {
        ...baseCard,
        id: 'c_rev_old',
        deckId: 'deck_sub',
        scheduling: { ...baseCard.scheduling, state: 2, due: '2026-12-25T00:00:00.000Z', reps: 3, stability: 4 },
      },
      {
        ...baseCard,
        id: 'c_rev_recent',
        deckId: 'deck_root',
        scheduling: { ...baseCard.scheduling, state: 2, due: '2026-12-29T01:00:00.000Z', reps: 2, stability: 2 },
      },
    ];

    const snap = buildStudyQueue({ cards, deck: rootDeck, allDecks, reviewLogsToday: [], now });
    expect(snap.dueReviewCount).toBe(1);
    expect(snap.dueNewCount).toBe(2);
    expect(snap.overdueCount).toBe(1);
    expect(snap.queue.map((c) => c.id)).toEqual(['c_rev_old', 'c_new_1', 'c_new_2']);

    // Activity calculation
    const dayKey = getLocalDayKey(now);
    const logs: SrsReviewLog[] = [
      {
        id: 'l1',
        reviewEventId: 'e1',
        cardId: 'c_rev_old',
        noteId: 'note_1',
        deckId: 'deck_sub',
        cardType: 'kanji-to-meaning',
        rating: 3,
        stateBefore: 2,
        stateAfter: 2,
        reviewedAt: now.toISOString(),
        dayKey,
        elapsedDays: 4,
        scheduledDays: 8,
        durationMs: 2500,
        prevScheduling: baseCard.scheduling,
      },
    ];
    const activity = computeDailyActivity(logs, 7, now);
    expect(activity).toHaveLength(7);
    expect(activity[activity.length - 1]?.reviews).toBe(1);
    expect(activity[activity.length - 1]?.passRate).toBe(100);
  });
});
