import type { SrsCard, SrsDeck, SrsReviewLog } from '@yakou/shared-types';
import { getLocalDayKey } from './scheduler.js';

export interface StudyQueueSnapshot {
  queue: SrsCard[];
  dueLearningCount: number;
  dueReviewCount: number;
  dueNewCount: number;
  overdueCount: number;
  remainingNewLimit: number;
  remainingReviewLimit: number;
  reviewedTodayCount: number;
  newTodayCount: number;
}

/**
 * Returns the deck ID itself plus all nested subdeck IDs (cycle-safe).
 */
export function getDescendantDeckIds(rootDeckId: string, allDecks: SrsDeck[]): Set<string> {
  const result = new Set<string>([rootDeckId]);
  let expanded = true;
  while (expanded) {
    expanded = false;
    for (const d of allDecks) {
      if (d.parentId && result.has(d.parentId) && !result.has(d.id)) {
        result.add(d.id);
        expanded = true;
      }
    }
  }
  return result;
}

/**
 * Formats hierarchical deck names as "Parent :: Child".
 */
export function getDeckDisplayPath(deck: SrsDeck, allDecks: SrsDeck[]): string {
  const byId = new Map(allDecks.map((d) => [d.id, d]));
  const parts = [deck.name];
  const seen = new Set<string>([deck.id]);
  let cursor = deck.parentId;
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor);
    const parent = byId.get(cursor);
    if (!parent) break;
    parts.unshift(parent.name);
    cursor = parent.parentId;
  }
  return parts.join(' :: ');
}

/**
 * Builds the deterministic study queue respecting:
 * - Active deck + subdecks
 * - Learning/relearning cards due now (always shown so intra-day steps complete)
 * - Overdue review cards (oldest-overdue first, capped by dailyReviewLimit)
 * - New cards (oldest-created first, capped by dailyNewLimit)
 */
export function buildStudyQueue(params: {
  cards: SrsCard[];
  deck: SrsDeck;
  allDecks?: SrsDeck[];
  reviewLogsToday: SrsReviewLog[];
  now: Date;
  rolloverHour?: number;
  timeZoneOffsetMinutes?: number;
}): StudyQueueSnapshot {
  const { cards, deck, allDecks = [deck], reviewLogsToday, now } = params;
  const scopeIds = getDescendantDeckIds(deck.id, allDecks);
  const nowMs = now.getTime();
  const todayKey = getLocalDayKey(now, {
    rolloverHour: params.rolloverHour,
    timeZoneOffsetMinutes: params.timeZoneOffsetMinutes,
  });

  const scopedLogsToday = reviewLogsToday.filter(
    (log) => scopeIds.has(log.deckId) && log.dayKey === todayKey,
  );
  const newTodayCount = scopedLogsToday.filter((l) => l.stateBefore === 0).length;
  const reviewedTodayCount = scopedLogsToday.filter((l) => l.stateBefore !== 0).length;

  const remainingNewLimit = Math.max(0, deck.dailyNewLimit - newTodayCount);
  const remainingReviewLimit = Math.max(0, deck.dailyReviewLimit - reviewedTodayCount);

  const learningDue: SrsCard[] = [];
  const reviewDue: SrsCard[] = [];
  const newCards: SrsCard[] = [];

  for (const card of cards) {
    if (card.suspended) continue;
    if (!scopeIds.has(card.deckId)) continue;

    const dueMs = Date.parse(card.scheduling.due);
    if (card.scheduling.state === 0) {
      newCards.push(card);
    } else if (card.scheduling.state === 1 || card.scheduling.state === 3) {
      if (Number.isNaN(dueMs) || dueMs <= nowMs) {
        learningDue.push(card);
      }
    } else if (card.scheduling.state === 2) {
      if (Number.isNaN(dueMs) || dueMs <= nowMs) {
        reviewDue.push(card);
      }
    }
  }

  learningDue.sort((a, b) => a.scheduling.due.localeCompare(b.scheduling.due));
  reviewDue.sort((a, b) => a.scheduling.due.localeCompare(b.scheduling.due));
  newCards.sort((a, b) => a.createdAt.localeCompare(b.createdAt));

  const overdueMsThreshold = nowMs - 24 * 60 * 60 * 1000;
  const overdueCount = reviewDue.filter((c) => Date.parse(c.scheduling.due) < overdueMsThreshold).length;

  const selectedReviews = reviewDue.slice(0, remainingReviewLimit);
  const selectedNew = newCards.slice(0, remainingNewLimit);

  return {
    queue: [...learningDue, ...selectedReviews, ...selectedNew],
    dueLearningCount: learningDue.length,
    dueReviewCount: selectedReviews.length,
    dueNewCount: selectedNew.length,
    overdueCount,
    remainingNewLimit,
    remainingReviewLimit,
    reviewedTodayCount,
    newTodayCount,
  };
}
