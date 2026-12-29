import type {
  ProviderAvailability,
  TranslationProvider,
  TranslationProviderOptions,
  TranslationRequest,
  TranslationResult,
  TranslationTargetLanguage,
} from '@yakou/shared-types';
import { toAbortError, TranslationError } from '../errors.js';
import { estimateTokens } from '../quota.js';

export type ChromeTranslatorNativeState =
  | 'available'
  | 'downloadable'
  | 'downloading'
  | 'unavailable';

export interface ChromeTranslatorInstance {
  translate(input: string, options?: { signal?: AbortSignal }): Promise<string>;
  destroy(): void;
}

export interface ChromeTranslatorMonitor {
  addEventListener(
    type: 'downloadprogress',
    listener: (event: { loaded?: number; total?: number }) => void,
  ): void;
}

export interface ChromeTranslatorGlobal {
  availability(options: {
    sourceLanguage: string;
    targetLanguage: string;
  }): Promise<ChromeTranslatorNativeState>;
  create(options: {
    sourceLanguage: string;
    targetLanguage: string;
    signal?: AbortSignal;
    monitor?: (m: ChromeTranslatorMonitor) => void;
  }): Promise<ChromeTranslatorInstance>;
}

export interface ChromeBuiltInProviderConfig {
  translatorApi?: ChromeTranslatorGlobal;
  hasUserActivation?: () => boolean;
  maxChunkChars?: number;
}

const DEFAULT_MAX_CHUNK_CHARS = 900;

function splitIntoChunks(text: string, maxChars: number): string[] {
  const clean = text.trim();
  if (clean.length <= maxChars) return [clean];
  const sentences = clean.split(/(?<=[。！？!?\n])/);
  const chunks: string[] = [];
  let buf = '';
  for (const s of sentences) {
    if (!s) continue;
    if ((buf + s).length <= maxChars) {
      buf += s;
    } else {
      if (buf) chunks.push(buf.trim());
      if (s.length <= maxChars) {
        buf = s;
      } else {
        for (let i = 0; i < s.length; i += maxChars) {
          chunks.push(s.slice(i, i + maxChars));
        }
        buf = '';
      }
    }
  }
  if (buf.trim()) chunks.push(buf.trim());
  return chunks;
}

export class ChromeBuiltInProvider implements TranslationProvider {
  readonly id = 'chrome-built-in-translator' as const;
  private readonly injectedApi?: ChromeTranslatorGlobal;
  private readonly hasUserActivationFn?: () => boolean;
  private readonly maxChunkChars: number;
  private readonly instances = new Map<string, ChromeTranslatorInstance>();
  private readonly creating = new Map<string, Promise<ChromeTranslatorInstance>>();

  constructor(config?: ChromeBuiltInProviderConfig) {
    this.injectedApi = config?.translatorApi;
    this.hasUserActivationFn = config?.hasUserActivation;
    this.maxChunkChars = config?.maxChunkChars ?? DEFAULT_MAX_CHUNK_CHARS;
  }

  private getApi(): ChromeTranslatorGlobal | undefined {
    if (this.injectedApi) return this.injectedApi;
    const g = globalThis as unknown as { Translator?: ChromeTranslatorGlobal };
    if (g.Translator && typeof g.Translator.availability === 'function') {
      return g.Translator;
    }
    return undefined;
  }

  private isUserActive(): boolean {
    if (this.hasUserActivationFn) return this.hasUserActivationFn();
    const nav = globalThis.navigator as unknown as { userActivation?: { isActive?: boolean } };
    if (typeof nav?.userActivation?.isActive === 'boolean') {
      return nav.userActivation.isActive;
    }
    return true;
  }

  async checkAvailability(targetLanguage: TranslationTargetLanguage): Promise<ProviderAvailability> {
    const api = this.getApi();
    if (!api) {
      return {
        providerId: this.id,
        status: 'unavailable-browser',
        reason: 'Trình duyệt hoặc ngữ cảnh hiện tại không hỗ trợ Chrome Built-in Translator API.',
      };
    }

    try {
      const state = await api.availability({ sourceLanguage: 'ja', targetLanguage });
      if (state === 'available') {
        return { providerId: this.id, status: 'available' };
      }
      if (state === 'downloadable') {
        return {
          providerId: this.id,
          status: 'downloadable',
          reason: `Mô hình ja → ${targetLanguage} cần được tải xuống bằng thao tác người dùng.`,
        };
      }
      if (state === 'downloading') {
        return {
          providerId: this.id,
          status: 'downloading',
          reason: `Mô hình ja → ${targetLanguage} đang được tải xuống.`,
        };
      }
      return {
        providerId: this.id,
        status: 'unavailable-language-pair',
        reason: `Cặp ngôn ngữ ja → ${targetLanguage} chưa được hỗ trợ trên thiết bị này.`,
      };
    } catch (err) {
      return {
        providerId: this.id,
        status: 'unavailable-browser',
        reason: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async downloadLanguagePair(
    targetLanguage: TranslationTargetLanguage,
    onProgress?: (progress: number) => void,
    signal?: AbortSignal,
  ): Promise<ProviderAvailability> {
    const availability = await this.checkAvailability(targetLanguage);
    if (availability.status === 'available') {
      onProgress?.(1);
      return availability;
    }
    if (
      availability.status === 'unavailable-browser' ||
      availability.status === 'unavailable-language-pair'
    ) {
      throw new TranslationError(
        availability.status === 'unavailable-browser'
          ? 'UNAVAILABLE_BROWSER'
          : 'UNAVAILABLE_LANGUAGE_PAIR',
        availability.reason ?? 'Translator API không khả dụng.',
        { providerId: this.id },
      );
    }
    if (availability.status === 'downloadable' && !this.isUserActive()) {
      throw new TranslationError(
        'NEEDS_USER_ACTIVATION',
        'Cần nhấn nút trực tiếp để tải mô hình ngôn ngữ.',
        { providerId: this.id },
      );
    }
    await this.getOrCreateInstance(targetLanguage, {
      onDownloadProgress: (_t, p) => onProgress?.(p),
      signal,
      requireUserActivation: true,
    });
    return { providerId: this.id, status: 'available' };
  }

  private async getOrCreateInstance(
    targetLanguage: TranslationTargetLanguage,
    options?: TranslationProviderOptions,
  ): Promise<ChromeTranslatorInstance> {
    const pairKey = `ja->${targetLanguage}`;
    const cached = this.instances.get(pairKey);
    if (cached) return cached;

    const inflight = this.creating.get(pairKey);
    if (inflight) return inflight;

    const api = this.getApi();
    if (!api) {
      throw new TranslationError(
        'UNAVAILABLE_BROWSER',
        'Chrome Built-in Translator API không khả dụng trong ngữ cảnh này.',
        { providerId: this.id },
      );
    }

    const avail = await this.checkAvailability(targetLanguage);
    if (avail.status === 'unavailable-browser') {
      throw new TranslationError('UNAVAILABLE_BROWSER', avail.reason ?? 'Translator API unavailable.', {
        providerId: this.id,
      });
    }
    if (avail.status === 'unavailable-language-pair') {
      throw new TranslationError(
        'UNAVAILABLE_LANGUAGE_PAIR',
        avail.reason ?? `Pair ja -> ${targetLanguage} unavailable.`,
        { providerId: this.id },
      );
    }
    if (avail.status === 'downloadable' && options?.requireUserActivation !== false && !this.isUserActive()) {
      throw new TranslationError(
        'NEEDS_USER_ACTIVATION',
        `Hãy mở Cài đặt Dịch thuật và nhấn tải mô hình ja → ${targetLanguage}.`,
        { providerId: this.id },
      );
    }

    const promise = (async () => {
      try {
        const instance = await api.create({
          sourceLanguage: 'ja',
          targetLanguage,
          signal: options?.signal,
          monitor(m) {
            m.addEventListener('downloadprogress', (evt) => {
              const raw =
                typeof evt.loaded === 'number'
                  ? evt.total && evt.total > 0
                    ? evt.loaded / evt.total
                    : evt.loaded
                  : 0;
              options?.onDownloadProgress?.(targetLanguage, Math.max(0, Math.min(1, raw)));
            });
          },
        });
        this.instances.set(pairKey, instance);
        return instance;
      } catch (err) {
        if (err instanceof Error && err.name === 'NotAllowedError') {
          throw new TranslationError(
            'NEEDS_USER_ACTIVATION',
            `Trình duyệt yêu cầu thao tác người dùng trực tiếp để tải mô hình ja → ${targetLanguage}.`,
            { providerId: this.id },
          );
        }
        if (err instanceof Error && err.name === 'AbortError') {
          throw toAbortError(this.id);
        }
        throw new TranslationError(
          'PROVIDER_ERROR',
          err instanceof Error ? err.message : String(err),
          { providerId: this.id },
        );
      } finally {
        this.creating.delete(pairKey);
      }
    })();

    this.creating.set(pairKey, promise);
    return promise;
  }

  async translate(
    request: TranslationRequest,
    options?: TranslationProviderOptions,
  ): Promise<TranslationResult> {
    if (request.operation === 'explain') {
      throw new TranslationError(
        'UNSUPPORTED_OPERATION',
        'Chrome Built-in Translator chỉ hỗ trợ dịch văn bản, không hỗ trợ giải thích ngữ pháp.',
        { providerId: this.id },
      );
    }

    const started = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const signal = options?.signal;
    if (signal?.aborted) throw toAbortError(this.id);

    const targets = [...new Set(request.targets)];
    const chunks = splitIntoChunks(request.text, this.maxChunkChars);
    let translationVi: string | undefined;
    let translationEn: string | undefined;
    const partialErrors: Partial<Record<TranslationTargetLanguage, string>> = {};
    const errors: unknown[] = [];

    const settled = await Promise.allSettled(
      targets.map(async (target) => {
        if (signal?.aborted) throw toAbortError(this.id);
        const instance = await this.getOrCreateInstance(target, options);
        const translatedChunks: string[] = [];
        for (const chunk of chunks) {
          if (signal?.aborted) throw toAbortError(this.id);
          try {
            const out = await instance.translate(chunk, signal ? { signal } : undefined);
            translatedChunks.push(out.trim());
          } catch (err) {
            if (err instanceof Error && err.name === 'AbortError') throw toAbortError(this.id);
            throw new TranslationError(
              'PROVIDER_ERROR',
              err instanceof Error ? err.message : String(err),
              { providerId: this.id },
            );
          }
        }
        return { target, text: translatedChunks.join('\n').trim() };
      }),
    );

    for (let i = 0; i < settled.length; i++) {
      const target = targets[i]!;
      const outcome = settled[i]!;
      if (outcome.status === 'fulfilled') {
        if (outcome.value.target === 'vi') translationVi = outcome.value.text;
        else if (outcome.value.target === 'en') translationEn = outcome.value.text;
      } else {
        const reason = outcome.reason;
        if (
          signal?.aborted ||
          (reason instanceof TranslationError && reason.code === 'CANCELLED')
        ) {
          throw toAbortError(this.id);
        }
        errors.push(reason);
        partialErrors[target] =
          reason instanceof Error ? reason.message : String(reason);
      }
    }

    if (translationVi === undefined && translationEn === undefined) {
      if (errors.length > 0) throw errors[0];
      throw new TranslationError(
        'PROVIDER_ERROR',
        'Không thể tạo bản dịch bằng Chrome Built-in Translator.',
        { providerId: this.id },
      );
    }

    const elapsedMs = Number(
      ((typeof performance !== 'undefined' ? performance.now() : Date.now()) - started).toFixed(2),
    );
    const outCombined = [translationVi ?? '', translationEn ?? ''].join(' ').trim();
    const hasPartialErrors = Object.keys(partialErrors).length > 0;

    return {
      providerId: this.id,
      mode: 'built-in',
      operation: 'translate',
      modelName: 'chrome-on-device',
      ...(translationVi !== undefined ? { translationVi } : {}),
      ...(translationEn !== undefined ? { translationEn } : {}),
      ...(hasPartialErrors ? { partialErrors } : {}),
      cached: false,
      fallbackUsed: false,
      elapsedMs,
      usage: {
        estimatedInputTokens: estimateTokens(request.text),
        estimatedOutputTokens: estimateTokens(outCombined),
      },
      aiGenerated: true,
    };
  }

  destroy(): void {
    for (const instance of this.instances.values()) {
      try {
        instance.destroy();
      } catch {
        // Ignore teardown errors
      }
    }
    this.instances.clear();
  }
}
