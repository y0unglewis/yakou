import type { SrsCard, SrsDeck, SrsReviewLog } from '@yakou/shared-types';
import { getDescendantDeckIds, buildStudyQueue } from './queue.js';
import { computeRetrievability, getLocalDayKey } from './scheduler.js';

export interface DailyActivityPoint {
  dayKey: string;
  reviews: number;
  newCards: number;
  againCount: number;
  passRate: number;
}

export interface DeckStatsSnapshot {
  deckId: string;
  totalCards: number;
  newTotal: number;
  learningTotal: number;
  reviewTotal: number;
  dueNow: number;
  dueNew: number;
  dueReview: number;
  dueLearning: number;
  overdueCount: number;
  reviewedToday: number;
  newToday: number;
  goalTarget: number;
  goalProgressPct: number;
  avgRetrievability: number;
}

export function computeDailyActivity(
  logs: SrsReviewLog[],
  days = 14,
  now = new Date(),
  options?: { rolloverHour?: number; timeZoneOffsetMinutes?: number },
): DailyActivityPoint[] {
  const buckets = new Map<string, { reviews: number; newCards: number; againCount: number }>();
  const dayKeys: string[] = [];

  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(now.getTime() - i * 24 * 60 * 60 * 1000);
    const key = getLocalDayKey(d, options);
    if (!buckets.has(key)) {
      buckets.set(key, { reviews: 0, newCards: 0, againCount: 0 });
      dayKeys.push(key);
    }
  }

  for (const log of logs) {
    const bucket = buckets.get(log.dayKey);
    if (!bucket) continue;
    bucket.reviews += 1;
    if (log.stateBefore === 0) bucket.newCards += 1;
    if (log.rating === 1) bucket.againCount += 1;
  }

  return dayKeys.map((dayKey) => {
    const b = buckets.get(dayKey)!;
    const passRate =
      b.reviews > 0 ? Math.round(((b.reviews - b.againCount) / b.reviews) * 100) : 0;
    return {
      dayKey,
      reviews: b.reviews,
      newCards: b.newCards,
      againCount: b.againCount,
      passRate,
    };
  });
}

export function computeDeckStats(
  deck: SrsDeck,
  allDecks: SrsDeck[],
  cards: SrsCard[],
  logs: SrsReviewLog[],
  now = new Date(),
  options?: { rolloverHour?: number; timeZoneOffsetMinutes?: number },
): DeckStatsSnapshot {
  const scopeIds = getDescendantDeckIds(deck.id, allDecks);
  const scopedCards = cards.filter((c) => scopeIds.has(c.deckId) && !c.suspended);
  const queueInfo = buildStudyQueue({
    cards,
    deck,
    allDecks,
    reviewLogsToday: logs,
    now,
    rolloverHour: options?.rolloverHour,
    timeZoneOffsetMinutes: options?.timeZoneOffsetMinutes,
  });

  const newTotal = scopedCards.filter((c) => c.scheduling.state === 0).length;
  const learningTotal = scopedCards.filter(
    (c) => c.scheduling.state === 1 || c.scheduling.state === 3,
  ).length;
  const reviewTotal = scopedCards.filter((c) => c.scheduling.state === 2).length;

  const studiedCards = scopedCards.filter((c) => c.scheduling.state !== 0);
  const avgRetrievability =
    studiedCards.length > 0
      ? Number(
          (
            studiedCards.reduce(
              (acc, c) => acc + computeRetrievability(c, now, { desiredRetention: deck.desiredRetention }),
              0,
            ) / studiedCards.length
          ).toFixed(3),
        )
      : 1;

  const totalToday = queueInfo.reviewedTodayCount + queueInfo.newTodayCount;
  const goalTarget = Math.max(1, deck.dailyGoalCards);

  return {
    deckId: deck.id,
    totalCards: scopedCards.length,
    newTotal,
    learningTotal,
    reviewTotal,
    dueNow: queueInfo.queue.length,
    dueNew: queueInfo.dueNewCount,
    dueReview: queueInfo.dueReviewCount,
    dueLearning: queueInfo.dueLearningCount,
    overdueCount: queueInfo.overdueCount,
    reviewedToday: queueInfo.reviewedTodayCount,
    newToday: queueInfo.newTodayCount,
    goalTarget,
    goalProgressPct: Math.min(100, Math.round((totalToday / goalTarget) * 100)),
    avgRetrievability,
  };
}
