import type {
  TranslationQuotaConfig,
  TranslationUsage,
  TranslationUsageSnapshot,
} from '@yakou/shared-types';
import { DEFAULT_TRANSLATION_QUOTA } from '@yakou/shared-types';
import { TranslationError } from './errors.js';

export interface DailyUsageRecord {
  dateKey: string;
  requestsToday: number;
  successfulRequests: number;
  failedRequests: number;
  cacheHits: number;
  estimatedInputTokens: number;
  estimatedOutputTokens: number;
  reportedPromptTokens: number;
  reportedCandidatesTokens: number;
  reportedTotalTokens: number;
}

export interface QuotaUsageStore {
  get(dateKey: string): Promise<DailyUsageRecord | undefined>;
  put(record: DailyUsageRecord): Promise<void>;
}

export class MemoryQuotaUsageStore implements QuotaUsageStore {
  private readonly records = new Map<string, DailyUsageRecord>();

  async get(dateKey: string): Promise<DailyUsageRecord | undefined> {
    const rec = this.records.get(dateKey);
    return rec ? { ...rec } : undefined;
  }

  async put(record: DailyUsageRecord): Promise<void> {
    this.records.set(record.dateKey, { ...record });
  }
}

export function getLocalDateKey(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Lightweight local heuristic token estimator (distinct from provider-reported usageMetadata).
 * CJK characters typically map closer to ~1.2 tokens; ASCII/Latin ~0.28 tokens per char.
 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  let other = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    if (
      (cp >= 0x3040 && cp <= 0x30ff) ||
      (cp >= 0x3400 && cp <= 0x9fff) ||
      (cp >= 0xf900 && cp <= 0xfaff)
    ) {
      cjk += 1;
    } else {
      other += 1;
    }
  }
  return Math.max(1, Math.ceil(cjk * 1.15 + other * 0.28));
}

function emptyRecord(dateKey: string): DailyUsageRecord {
  return {
    dateKey,
    requestsToday: 0,
    successfulRequests: 0,
    failedRequests: 0,
    cacheHits: 0,
    estimatedInputTokens: 0,
    estimatedOutputTokens: 0,
    reportedPromptTokens: 0,
    reportedCandidatesTokens: 0,
    reportedTotalTokens: 0,
  };
}

export class QuotaManager {
  private readonly store: QuotaUsageStore;
  private config: TranslationQuotaConfig;
  private activeCount = 0;
  private lastRequestAt = 0;

  constructor(store?: QuotaUsageStore, config?: Partial<TranslationQuotaConfig>) {
    this.store = store ?? new MemoryQuotaUsageStore();
    this.config = { ...DEFAULT_TRANSLATION_QUOTA, ...config };
  }

  updateConfig(config: Partial<TranslationQuotaConfig>): void {
    this.config = { ...this.config, ...config };
  }

  getConfig(): TranslationQuotaConfig {
    return { ...this.config };
  }

  private async loadToday(): Promise<DailyUsageRecord> {
    const dateKey = getLocalDateKey();
    return (await this.store.get(dateKey)) ?? emptyRecord(dateKey);
  }

  validateInputLength(text: string): void {
    if (text.length > this.config.maxCharactersPerRequest) {
      throw new TranslationError(
        'INPUT_TOO_LONG',
        `Đoạn văn bản (${text.length} ký tự) vượt giới hạn tối đa ${this.config.maxCharactersPerRequest} ký tự.`,
      );
    }
  }

  async acquire(params: { isExternal: boolean; now?: number }): Promise<() => void> {
    const now = params.now ?? Date.now();
    if (this.activeCount >= this.config.maxConcurrent) {
      throw new TranslationError(
        'CONCURRENCY_LIMIT',
        `Đã đạt giới hạn ${this.config.maxConcurrent} yêu cầu dịch đồng thời.`,
      );
    }

    if (params.isExternal) {
      if (this.config.cooldownMs > 0 && now - this.lastRequestAt < this.config.cooldownMs) {
        throw new TranslationError(
          'COOLDOWN_ACTIVE',
          'Vui lòng đợi một chút trước khi gửi yêu cầu Gemini tiếp theo.',
        );
      }
      const record = await this.loadToday();
      if (record.requestsToday >= this.config.maxRequestsPerDay) {
        throw new TranslationError(
          'QUOTA_EXCEEDED',
          `Đã đạt giới hạn cục bộ ${this.config.maxRequestsPerDay} yêu cầu/ngày do bạn thiết lập.`,
        );
      }
      record.requestsToday += 1;
      await this.store.put(record);
      this.lastRequestAt = now;
    }

    this.activeCount += 1;
    let released = false;
    return () => {
      if (!released) {
        released = true;
        this.activeCount = Math.max(0, this.activeCount - 1);
      }
    };
  }

  async recordCacheHit(): Promise<void> {
    const record = await this.loadToday();
    record.cacheHits += 1;
    await this.store.put(record);
  }

  async recordSuccess(usage?: TranslationUsage): Promise<void> {
    const record = await this.loadToday();
    record.successfulRequests += 1;
    if (usage) {
      record.estimatedInputTokens += usage.estimatedInputTokens;
      record.estimatedOutputTokens += usage.estimatedOutputTokens;
      record.reportedPromptTokens += usage.reportedPromptTokens ?? 0;
      record.reportedCandidatesTokens += usage.reportedCandidatesTokens ?? 0;
      record.reportedTotalTokens += usage.reportedTotalTokens ?? 0;
    }
    await this.store.put(record);
  }

  async recordFailure(): Promise<void> {
    const record = await this.loadToday();
    record.failedRequests += 1;
    await this.store.put(record);
  }

  async getSnapshot(cacheEntries = 0): Promise<TranslationUsageSnapshot> {
    const record = await this.loadToday();
    return {
      ...record,
      cacheEntries,
    };
  }
}
