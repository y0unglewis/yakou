import { describe, expect, it, vi } from 'vitest';
import {
  buildTranslationCacheKey,
  ChromeBuiltInProvider,
  GeminiProvider,
  QuotaManager,
  RequestDeduplicator,
  TranslationCache,
  TranslationError,
  TranslationOrchestrator,
  TranslationProviderRegistry,
  type ChromeTranslatorGlobal,
} from '@yakou/translation-engine';
import { DEFAULT_TRANSLATION_SETTINGS, type TranslationSettings } from '@yakou/shared-types';

function makeSettings(overrides?: Partial<TranslationSettings>): TranslationSettings {
  return {
    ...DEFAULT_TRANSLATION_SETTINGS,
    quota: { ...DEFAULT_TRANSLATION_SETTINGS.quota, cooldownMs: 0 },
    cachePolicy: { ...DEFAULT_TRANSLATION_SETTINGS.cachePolicy },
    ...overrides,
  };
}

describe('ChromeBuiltInProvider', () => {
  it('detects unavailable browser cleanly when Translator API is absent', async () => {
    const provider = new ChromeBuiltInProvider({ translatorApi: undefined });
    const viStatus = await provider.checkAvailability('vi');
    expect(viStatus.status).toBe('unavailable-browser');
  });

  it('reports independent language pair availability and handles downloadable/progress/NotAllowedError', async () => {
    const mockApi: ChromeTranslatorGlobal = {
      availability: async ({ targetLanguage }) =>
        targetLanguage === 'en' ? 'available' : 'downloadable',
      create: async ({ targetLanguage, monitor }) => {
        if (targetLanguage === 'vi') {
          let cb: ((e: { loaded?: number }) => void) | undefined;
          monitor?.({ addEventListener: (_t, fn) => { cb = fn; } });
          cb?.({ loaded: 0.5 });
          cb?.({ loaded: 1 });
        }
        return {
          translate: async (text) => `[${targetLanguage}] ${text}`,
          destroy: vi.fn(),
        };
      },
    };

    const inactive = new ChromeBuiltInProvider({
      translatorApi: mockApi,
      hasUserActivation: () => false,
    });
    expect((await inactive.checkAvailability('en')).status).toBe('available');
    expect((await inactive.checkAvailability('vi')).status).toBe('downloadable');

    await expect(inactive.downloadLanguagePair('vi')).rejects.toMatchObject({
      code: 'NEEDS_USER_ACTIVATION',
    });

    const active = new ChromeBuiltInProvider({
      translatorApi: mockApi,
      hasUserActivation: () => true,
    });
    const progresses: number[] = [];
    await active.downloadLanguagePair('vi', (p) => progresses.push(p));
    expect(progresses).toEqual([0.5, 1]);

    const res = await active.translate({
      text: 'こんにちは',
      sourceLanguage: 'ja',
      targets: ['vi', 'en'],
      operation: 'translate',
      userConsentedToExternalTransfer: false,
    });
    expect(res.translationVi).toBe('[vi] こんにちは');
    expect(res.translationEn).toBe('[en] こんにちは');
    expect(res.aiGenerated).toBe(true);
    await expect(
      active.translate({
        text: 'こんにちは',
        sourceLanguage: 'ja',
        targets: ['vi'],
        operation: 'explain',
        userConsentedToExternalTransfer: false,
      }),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' });
  });

  it('handles unsupported language pairs and NotAllowedError cleanly', async () => {
    const mockApi: ChromeTranslatorGlobal = {
      availability: async ({ targetLanguage }) =>
        targetLanguage === 'vi' ? 'unavailable' : 'downloadable',
      create: async () => {
        const err = new Error('User gesture required');
        err.name = 'NotAllowedError';
        throw err;
      },
    };
    const provider = new ChromeBuiltInProvider({ translatorApi: mockApi });
    expect((await provider.checkAvailability('vi')).status).toBe('unavailable-language-pair');
    await expect(provider.downloadLanguagePair('en')).rejects.toMatchObject({
      code: 'NEEDS_USER_ACTIVATION',
    });
  });
});

describe('GeminiProvider (mocked official HTTP responses)', () => {
  const FAKE_KEY = 'demo-session-key-123456';

  it('lists and ranks Flash-Lite / Flash models ahead of others', async () => {
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      expect(String(url)).toContain('https://generativelanguage.googleapis.com/v1beta/models');
      expect((init?.headers as Record<string, string>)['x-goog-api-key']).toBe(FAKE_KEY);
      return new Response(
        JSON.stringify({
          models: [
            { name: 'models/gemini-pro-custom', displayName: 'Pro', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/gemini-next-flash', displayName: 'Flash', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/gemini-next-flash-lite', displayName: 'Flash Lite', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/text-embedding-004', displayName: 'Embed', supportedGenerationMethods: ['embedContent'] },
          ],
        }),
        { status: 200 },
      );
    });
    const provider = new GeminiProvider({ fetchImpl: fetchImpl as typeof fetch });
    const models = await provider.listModels(FAKE_KEY);
    expect(models.map((m) => m.id)).toEqual([
      'gemini-next-flash-lite',
      'gemini-next-flash',
      'gemini-pro-custom',
    ]);
  });

  it('parses structured JSON response and records usageMetadata tokens', async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      translationVi: 'Tôi không định từ bỏ.',
                      translationEn: "I don't plan to give up.",
                    }),
                  },
                ],
              },
            },
          ],
          usageMetadata: { promptTokenCount: 40, candidatesTokenCount: 22, totalTokenCount: 62 },
        }),
        { status: 200 },
      ),
    );
    const provider = new GeminiProvider({
      getApiKey: async () => FAKE_KEY,
      fetchImpl: fetchImpl as typeof fetch,
    });
    const res = await provider.translate({
      text: '諦めるつもりはない。',
      sourceLanguage: 'ja',
      targets: ['vi', 'en'],
      operation: 'translate',
      model: 'gemini-next-flash-lite',
      userConsentedToExternalTransfer: true,
    });
    expect(res.translationVi).toBe('Tôi không định từ bỏ.');
    expect(res.translationEn).toBe("I don't plan to give up.");
    expect(res.usage?.reportedTotalTokens).toBe(62);
  });

  it('maps HTTP 401, 403, 429 (no retry!), 5xx (1 retry), and malformed JSON cleanly', async () => {
    for (const [status, expectedCode] of [
      [401, 'AUTH_ERROR'],
      [403, 'FORBIDDEN'],
      [429, 'RATE_LIMITED'],
    ] as const) {
      const fetchImpl = vi.fn(async () => new Response(`error ${FAKE_KEY}`, { status }));
      const provider = new GeminiProvider({
        getApiKey: async () => FAKE_KEY,
        fetchImpl: fetchImpl as typeof fetch,
      });
      await expect(
        provider.translate({
          text: '猫',
          sourceLanguage: 'ja',
          targets: ['vi'],
          operation: 'translate',
          model: 'gemini-next-flash-lite',
          userConsentedToExternalTransfer: true,
        }),
      ).rejects.toSatisfy((err: unknown) => {
        return (
          err instanceof TranslationError &&
          err.code === expectedCode &&
          !err.message.includes(FAKE_KEY)
        );
      });
      // Must NOT retry on 401, 403, or 429
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    }

    // 5xx gets exactly 1 transient retry (2 total calls)
    const serverFail = vi.fn(async () => new Response('boom', { status: 503 }));
    const p5xx = new GeminiProvider({
      getApiKey: async () => FAKE_KEY,
      fetchImpl: serverFail as typeof fetch,
    });
    await expect(
      p5xx.translate({
        text: '猫',
        sourceLanguage: 'ja',
        targets: ['vi'],
        operation: 'translate',
        model: 'gemini-next-flash-lite',
        userConsentedToExternalTransfer: true,
      }),
    ).rejects.toMatchObject({ code: 'SERVER_ERROR' });
    expect(serverFail).toHaveBeenCalledTimes(2);

    // Malformed JSON
    const badJson = vi.fn(async () =>
      new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'not-json' }] } }] }), {
        status: 200,
      }),
    );
    const pBad = new GeminiProvider({
      getApiKey: async () => FAKE_KEY,
      fetchImpl: badJson as typeof fetch,
    });
    await expect(
      pBad.translate({
        text: '猫',
        sourceLanguage: 'ja',
        targets: ['vi'],
        operation: 'translate',
        model: 'gemini-next-flash-lite',
        userConsentedToExternalTransfer: true,
      }),
    ).rejects.toMatchObject({ code: 'MALFORMED_RESPONSE' });
  });

  it('supports request cancellation via AbortSignal', async () => {
    const fetchImpl = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const e = new Error('aborted');
            e.name = 'AbortError';
            reject(e);
          });
        }),
    );
    const provider = new GeminiProvider({
      getApiKey: async () => FAKE_KEY,
      fetchImpl: fetchImpl as typeof fetch,
    });
    const controller = new AbortController();
    const pending = provider.translate(
      {
        text: '猫',
        sourceLanguage: 'ja',
        targets: ['vi'],
        operation: 'translate',
        model: 'gemini-next-flash-lite',
        userConsentedToExternalTransfer: true,
      },
      { signal: controller.signal },
    );
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: 'CANCELLED' });
  });
});

describe('Cache, Deduplication, Quota & Orchestrator routing', () => {
  it('deduplicates concurrent identical requests and isolates caller cancellation', async () => {
    const dedup = new RequestDeduplicator();
    let runs = 0;
    const executor = async () => {
      runs += 1;
      await new Promise((r) => setTimeout(r, 30));
      return 'result';
    };

    const c1 = new AbortController();
    const p1 = dedup.run('k1', executor, c1.signal);
    const p2 = dedup.run('k1', executor);
    c1.abort();
    await expect(p1).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(await p2).toBe('result');
    expect(runs).toBe(1);
    expect(dedup.coalesced).toBe(1);
  });

  it('keys cache by provider, model, operation, targets, text, and context and honors TTL', async () => {
    const cache = new TranslationCache(undefined, { enabled: true, ttlDays: 1, maxEntries: 5 });
    const k1 = buildTranslationCacheKey({
      providerId: 'gemini-byok',
      modelName: 'm1',
      operation: 'translate',
      targets: ['vi', 'en'],
      text: '猫',
    });
    const k2 = buildTranslationCacheKey({
      providerId: 'gemini-byok',
      modelName: 'm2',
      operation: 'translate',
      targets: ['vi', 'en'],
      text: '猫',
    });
    expect(k1).not.toBe(k2);

    await cache.set(
      k1,
      {
        providerId: 'gemini-byok',
        mode: 'gemini',
        operation: 'translate',
        translationVi: 'con mèo',
        cached: false,
        fallbackUsed: false,
        elapsedMs: 10,
        aiGenerated: true,
      },
      1000,
    );
    expect((await cache.get(k1, 2000))?.cached).toBe(true);
    expect(await cache.get(k1, 1000 + 2 * 24 * 60 * 60 * 1000)).toBeUndefined();
  });

  it('enforces daily quota limits and input length limits', async () => {
    const quota = new QuotaManager(undefined, {
      maxRequestsPerDay: 1,
      maxCharactersPerRequest: 10,
      maxOutputTokens: 128,
      maxConcurrent: 1,
      cooldownMs: 0,
    });
    expect(() => quota.validateInputLength('あ'.repeat(11))).toThrowError(TranslationError);
    const rel = await quota.acquire({ isExternal: true });
    await expect(quota.acquire({ isExternal: true })).rejects.toMatchObject({
      code: 'CONCURRENCY_LIMIT',
    });
    rel();
    await expect(quota.acquire({ isExternal: true })).rejects.toMatchObject({
      code: 'QUOTA_EXCEEDED',
    });
  });

  it('routes built-in without Gemini, gemini without silent fallback, and hybrid with explicit fallback', async () => {
    const geminiCall = vi.fn(async () => {
      throw new TranslationError('RATE_LIMITED', '429');
    });
    const builtInCall = vi.fn(async () => ({
      providerId: 'chrome-built-in-translator' as const,
      mode: 'built-in' as const,
      operation: 'translate' as const,
      translationVi: 'từ Built-in',
      cached: false,
      fallbackUsed: false,
      elapsedMs: 2,
      aiGenerated: true as const,
    }));

    const registry = new TranslationProviderRegistry()
      .register({
        id: 'gemini-byok',
        checkAvailability: async () => ({ providerId: 'gemini-byok', status: 'available' }),
        translate: geminiCall,
      })
      .register({
        id: 'chrome-built-in-translator',
        checkAvailability: async () => ({
          providerId: 'chrome-built-in-translator',
          status: 'available',
        }),
        translate: builtInCall,
      });

    const orchestrator = new TranslationOrchestrator({ registry });

    // Built-in mode never calls Gemini
    await orchestrator.execute(
      { text: '猫', sourceLanguage: 'ja', targets: ['vi'], operation: 'translate', userConsentedToExternalTransfer: true },
      makeSettings({ mode: 'built-in', externalAiConsent: true }),
    );
    expect(geminiCall).not.toHaveBeenCalled();

    // Gemini mode does NOT silently fall back
    await expect(
      orchestrator.execute(
        { text: '犬', sourceLanguage: 'ja', targets: ['vi'], operation: 'translate', userConsentedToExternalTransfer: true },
        makeSettings({ mode: 'gemini', externalAiConsent: true, geminiModel: 'm1' }),
      ),
    ).rejects.toMatchObject({ code: 'RATE_LIMITED' });

    // Hybrid mode transparently falls back when configured
    const hybrid = await orchestrator.execute(
      { text: '鳥', sourceLanguage: 'ja', targets: ['vi'], operation: 'translate', userConsentedToExternalTransfer: true },
      makeSettings({
        mode: 'hybrid',
        externalAiConsent: true,
        hybridFallbackToBuiltIn: true,
        geminiModel: 'm1',
      }),
    );
    expect(hybrid.fallbackUsed).toBe(true);
    expect(hybrid.providerId).toBe('chrome-built-in-translator');
    expect(hybrid.fallbackReason).toContain('429');
  });
});
