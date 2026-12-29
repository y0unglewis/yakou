import {
  createEmptyCard,
  fsrs,
  generatorParameters,
  type Card as TsFsrsCard,
  type FSRS,
  type Grade,
  type Rating as TsFsrsRating,
  type State as TsFsrsState,
} from 'ts-fsrs';
import type {
  FsrsSchedulingState,
  Locale,
  SrsCard,
  SrsCardState,
  SrsRating,
} from '@yakou/shared-types';

export interface SchedulerOptions {
  desiredRetention?: number;
  enableFuzz?: boolean;
  maximumInterval?: number;
}

export interface RatingPreview {
  rating: SrsRating;
  scheduling: FsrsSchedulingState;
  intervalMs: number;
  intervalLabel: string;
  due: string;
}

export interface ScheduleReviewResult {
  nextScheduling: FsrsSchedulingState;
  elapsedDays: number;
  scheduledDays: number;
  stateBefore: SrsCardState;
  stateAfter: SrsCardState;
}

export function createScheduler(options?: SchedulerOptions): FSRS {
  const params = generatorParameters({
    request_retention: options?.desiredRetention ?? 0.9,
    enable_fuzz: options?.enableFuzz ?? true,
    enable_short_term: true,
    ...(options?.maximumInterval ? { maximum_interval: options.maximumInterval } : {}),
  });
  return fsrs(params);
}

export function fromTsFsrsCard(card: TsFsrsCard): FsrsSchedulingState {
  return {
    due: card.due.toISOString(),
    stability: Number(card.stability.toFixed(6)),
    difficulty: Number(card.difficulty.toFixed(6)),
    elapsedDays: card.elapsed_days,
    scheduledDays: card.scheduled_days,
    learningSteps: card.learning_steps ?? 0,
    reps: card.reps,
    lapses: card.lapses,
    state: card.state as unknown as SrsCardState,
    ...(card.last_review ? { lastReview: card.last_review.toISOString() } : {}),
  };
}

export function toTsFsrsCard(state: FsrsSchedulingState): TsFsrsCard {
  const dueDate = new Date(state.due);
  return {
    due: Number.isNaN(dueDate.getTime()) ? new Date() : dueDate,
    stability: state.stability,
    difficulty: state.difficulty,
    elapsed_days: state.elapsedDays,
    scheduled_days: state.scheduledDays,
    learning_steps: state.learningSteps ?? 0,
    reps: state.reps,
    lapses: state.lapses,
    state: state.state as unknown as TsFsrsState,
    ...(state.lastReview ? { last_review: new Date(state.lastReview) } : {}),
  };
}

export function createInitialSchedulingState(now = new Date()): FsrsSchedulingState {
  return fromTsFsrsCard(createEmptyCard(now));
}

export function formatIntervalLabel(intervalMs: number, locale: Locale = 'vi'): string {
  const minutes = Math.max(0, Math.round(intervalMs / 60_000));
  if (minutes < 1) return locale === 'vi' ? '<1p' : locale === 'ja' ? '<1分' : '<1m';
  if (minutes < 60) return locale === 'vi' ? `${minutes}p` : locale === 'ja' ? `${minutes}分` : `${minutes}m`;

  const hours = intervalMs / 3_600_000;
  if (hours < 24) {
    const h = Math.round(hours);
    return locale === 'vi' ? `${h}g` : locale === 'ja' ? `${h}時間` : `${h}h`;
  }

  const days = hours / 24;
  if (days < 30) {
    const d = Math.round(days);
    return locale === 'vi' ? `${d} ngày` : locale === 'ja' ? `${d}日` : `${d}d`;
  }

  const months = days / 30.4375;
  if (months < 12) {
    const m = Number(months.toFixed(1));
    return locale === 'vi' ? `${m} tháng` : locale === 'ja' ? `${m}か月` : `${m}mo`;
  }

  const years = Number((days / 365.25).toFixed(1));
  return locale === 'vi' ? `${years} năm` : locale === 'ja' ? `${years}年` : `${years}y`;
}

export function previewRatings(
  card: SrsCard,
  now = new Date(),
  options?: SchedulerOptions & { locale?: Locale },
): Record<SrsRating, RatingPreview> {
  const scheduler = createScheduler(options);
  const recordLog = scheduler.repeat(toTsFsrsCard(card.scheduling), now);
  const locale = options?.locale ?? 'vi';

  const makeEntry = (rating: SrsRating): RatingPreview => {
    const item = recordLog[rating as unknown as Grade];
    const scheduling = fromTsFsrsCard(item.card);
    const intervalMs = Math.max(0, item.card.due.getTime() - now.getTime());
    return {
      rating,
      scheduling,
      intervalMs,
      intervalLabel: formatIntervalLabel(intervalMs, locale),
      due: scheduling.due,
    };
  };

  return {
    1: makeEntry(1),
    2: makeEntry(2),
    3: makeEntry(3),
    4: makeEntry(4),
  };
}

export function scheduleCardReview(
  card: SrsCard,
  rating: SrsRating,
  now = new Date(),
  options?: SchedulerOptions,
): ScheduleReviewResult {
  const scheduler = createScheduler(options);
  const stateBefore = card.scheduling.state;
  const result = scheduler.next(
    toTsFsrsCard(card.scheduling),
    now,
    rating as unknown as TsFsrsRating as Grade,
  );
  const nextScheduling = fromTsFsrsCard(result.card);
  return {
    nextScheduling,
    elapsedDays: Math.max(0, result.log.elapsed_days),
    scheduledDays: Math.max(0, result.log.scheduled_days),
    stateBefore,
    stateAfter: nextScheduling.state,
  };
}

export function computeRetrievability(
  card: SrsCard,
  now = new Date(),
  options?: SchedulerOptions,
): number {
  if (card.scheduling.state === 0 || card.scheduling.stability <= 0) {
    return 1;
  }
  const scheduler = createScheduler(options);
  const value = scheduler.get_retrievability(toTsFsrsCard(card.scheduling), now, false);
  if (!Number.isFinite(value)) return 1;
  return Math.max(0, Math.min(1, value));
}

export function isCardDue(card: SrsCard, now = new Date()): boolean {
  if (card.suspended) return false;
  if (card.scheduling.state === 0) return true;
  const dueMs = Date.parse(card.scheduling.due);
  return Number.isNaN(dueMs) || dueMs <= now.getTime();
}

/**
 * Returns the study day key (YYYY-MM-DD) accounting for:
 * - Local timezone offset (or explicit timeZoneOffsetMinutes, following JS Date convention:
 *   UTC - local in minutes, e.g. -420 for UTC+7 Vietnam).
 * - Study day rollover hour (default 4 AM so late-night studying stays on the same study day).
 */
export function getLocalDayKey(
  date: Date,
  options?: { rolloverHour?: number; timeZoneOffsetMinutes?: number },
): string {
  const rolloverHour = options?.rolloverHour ?? 4;
  const tzOffsetMin =
    typeof options?.timeZoneOffsetMinutes === 'number'
      ? options.timeZoneOffsetMinutes
      : date.getTimezoneOffset();

  const shiftedMs = date.getTime() - tzOffsetMin * 60_000 - rolloverHour * 3_600_000;
  const shifted = new Date(shiftedMs);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}
