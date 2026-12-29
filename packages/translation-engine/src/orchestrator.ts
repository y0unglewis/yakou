import type {
  TranslationProviderOptions,
  TranslationRequest,
  TranslationResult,
  TranslationSettings,
  TranslationUsageSnapshot,
} from '@yakou/shared-types';
import { DEFAULT_TRANSLATION_SETTINGS } from '@yakou/shared-types';
import { buildTranslationCacheKey, TranslationCache } from './cache.js';
import { RequestDeduplicator } from './deduplicator.js';
import { TranslationError } from './errors.js';
import { QuotaManager } from './quota.js';
import type { TranslationProviderRegistry } from './registry.js';

export interface TranslationOrchestratorOptions {
  registry: TranslationProviderRegistry;
  cache?: TranslationCache;
  quota?: QuotaManager;
  deduplicator?: RequestDeduplicator;
}

export class TranslationOrchestrator {
  private readonly registry: TranslationProviderRegistry;
  readonly cache: TranslationCache;
  readonly quota: QuotaManager;
  readonly deduplicator: RequestDeduplicator;

  constructor(options: TranslationOrchestratorOptions) {
    this.registry = options.registry;
    this.cache = options.cache ?? new TranslationCache();
    this.quota = options.quota ?? new QuotaManager();
    this.deduplicator = options.deduplicator ?? new RequestDeduplicator();
  }

  applySettings(settings: TranslationSettings): void {
    this.quota.updateConfig(settings.quota);
    this.cache.updatePolicy({
      ...settings.cachePolicy,
      enabled: settings.cacheEnabled,
    });
  }

  async execute(
    rawRequest: TranslationRequest,
    settings: TranslationSettings = DEFAULT_TRANSLATION_SETTINGS,
    options?: TranslationProviderOptions,
  ): Promise<TranslationResult> {
    this.applySettings(settings);

    const text = rawRequest.text.trim();
    if (!text) {
      throw new TranslationError('INPUT_TOO_LONG', 'Văn bản cần dịch đang trống.');
    }
    this.quota.validateInputLength(text);

    const mode = settings.mode;
    const targets = rawRequest.targets.length > 0 ? rawRequest.targets : settings.targets;
    const effectiveContext =
      settings.allowContextTransmission && rawRequest.allowContextTransmission !== false
        ? rawRequest.contextSentence
        : undefined;

    const request: TranslationRequest = {
      ...rawRequest,
      text,
      targets,
      contextSentence: effectiveContext,
      allowContextTransmission: settings.allowContextTransmission,
      userConsentedToExternalTransfer:
        rawRequest.userConsentedToExternalTransfer && settings.externalAiConsent,
      model: rawRequest.model || settings.geminiModel || undefined,
    };

    const runWithCacheAndDedup = async (
      providerId: 'chrome-built-in-translator' | 'gemini-byok',
      isExternal: boolean,
    ): Promise<TranslationResult> => {
      const provider = this.registry.get(providerId);
      if (!provider) {
        throw new TranslationError('UNAVAILABLE_BROWSER', `Provider ${providerId} chưa được đăng ký.`, {
          providerId,
        });
      }
      if (request.operation === 'explain' && !provider.explain) {
        throw new TranslationError(
          'UNSUPPORTED_OPERATION',
          'Chế độ Built-in chỉ hỗ trợ dịch văn bản, không hỗ trợ giải thích ngữ pháp.',
          { providerId },
        );
      }

      // Privacy-aware cache guard: NEVER serve cached external AI translations when consent
      // has been revoked or credentials have been removed.
      if (isExternal) {
        if (!request.userConsentedToExternalTransfer) {
          throw new TranslationError(
            'CONSENT_REQUIRED',
            'Cần bật đồng ý gửi văn bản tới Gemini trong Cài đặt Dịch thuật.',
            { providerId },
          );
        }
        const avail = await provider.checkAvailability(request.targets[0] ?? 'vi');
        if (avail.status === 'missing-api-key') {
          throw new TranslationError(
            'MISSING_API_KEY',
            avail.reason ?? 'Chưa có khóa Gemini API trong phiên làm việc hiện tại.',
            { providerId },
          );
        }
      }

      const modelKey = providerId === 'gemini-byok' ? request.model ?? '' : 'chrome-on-device';
      const cacheKey = buildTranslationCacheKey({
        providerId,
        modelName: modelKey,
        operation: request.operation,
        targets: request.targets,
        text: request.text,
        contextSentence: request.contextSentence,
      });

      const cached = await this.cache.get(cacheKey);
      if (cached) {
        await this.quota.recordCacheHit();
        return { ...cached, mode };
      }

      return this.deduplicator.run(
        cacheKey,
        async (dedupSignal) => {
          const release = await this.quota.acquire({ isExternal });
          try {
            const execOptions: TranslationProviderOptions = {
              ...options,
              signal: dedupSignal,
              maxOutputTokens: options?.maxOutputTokens ?? settings.quota.maxOutputTokens,
            };
            const res =
              request.operation === 'explain' && provider.explain
                ? await provider.explain(request, execOptions)
                : await provider.translate(request, execOptions);
            const finalRes: TranslationResult = { ...res, mode };
            if (!finalRes.partialErrors) {
              await this.cache.set(cacheKey, finalRes);
            }
            await this.quota.recordSuccess(finalRes.usage);
            return finalRes;
          } catch (err) {
            await this.quota.recordFailure();
            throw err;
          } finally {
            release();
          }
        },
        options?.signal,
      );
    };

    // Mode 1: Built-in ONLY — never touches Gemini
    if (mode === 'built-in') {
      return runWithCacheAndDedup('chrome-built-in-translator', false);
    }

    // Mode 2: Gemini BYOK ONLY — no silent fallback
    if (mode === 'gemini') {
      if (!request.userConsentedToExternalTransfer) {
        throw new TranslationError(
          'CONSENT_REQUIRED',
          'Cần bật đồng ý gửi văn bản tới Gemini trong Cài đặt Dịch thuật.',
          { providerId: 'gemini-byok' },
        );
      }
      return runWithCacheAndDedup('gemini-byok', true);
    }

    // Mode 3: Hybrid — Gemini first (when consented), transparent fallback to Built-in if configured
    if (!request.userConsentedToExternalTransfer) {
      if (request.operation === 'translate' && settings.hybridFallbackToBuiltIn) {
        const fallback = await runWithCacheAndDedup('chrome-built-in-translator', false);
        return {
          ...fallback,
          mode: 'hybrid',
          fallbackUsed: true,
          fallbackReason: 'Chưa bật đồng ý gửi Gemini — đã chuyển sang Built-in cục bộ.',
        };
      }
      throw new TranslationError(
        'CONSENT_REQUIRED',
        'Cần bật đồng ý gửi văn bản tới Gemini trong Cài đặt Dịch thuật.',
        { providerId: 'gemini-byok' },
      );
    }

    try {
      return await runWithCacheAndDedup('gemini-byok', true);
    } catch (err) {
      if (err instanceof TranslationError && err.code === 'CANCELLED') throw err;
      if (request.operation === 'translate' && settings.hybridFallbackToBuiltIn) {
        const reason = err instanceof Error ? err.message : String(err);
        const fallback = await runWithCacheAndDedup('chrome-built-in-translator', false);
        return {
          ...fallback,
          mode: 'hybrid',
          fallbackUsed: true,
          fallbackReason: `Gemini không khả dụng (${reason}) — đã chuyển sang Built-in cục bộ.`,
        };
      }
      throw err;
    }
  }

  async getUsageSnapshot(): Promise<TranslationUsageSnapshot> {
    const cacheEntries = await this.cache.count();
    return this.quota.getSnapshot(cacheEntries);
  }
}
