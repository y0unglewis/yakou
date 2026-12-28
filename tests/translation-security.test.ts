import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import {
  RuntimeMessageSchema,
  TRUSTED_ONLY_MESSAGE_TYPES,
} from '@yakou/shared-types';
import {
  GeminiProvider,
  redactSecrets,
} from '@yakou/translation-engine';
import {
  createYakouDatabase,
  DexieTranslationCacheStore,
  exportVocabularyBundle,
  saveVocabulary,
} from '@yakou/storage';

describe('Translation security & credential isolation', () => {
  it('redacts API keys, headers, and query params from error messages', () => {
    const raw =
      'Failed calling https://example?key=secret-abc-123 with x-goog-api-key: my-header-key-999';
    const redacted = redactSecrets(raw, ['my-custom-token-42']);
    expect(redacted).not.toContain('secret-abc-123');
    expect(redacted).not.toContain('my-header-key-999');
    expect(redactSecrets('oops my-custom-token-42!', ['my-custom-token-42'])).not.toContain(
      'my-custom-token-42',
    );
  });

  it('marks all credential management messages as trusted-extension-only', () => {
    expect(TRUSTED_ONLY_MESSAGE_TYPES.has('SET_GEMINI_KEY')).toBe(true);
    expect(TRUSTED_ONLY_MESSAGE_TYPES.has('CLEAR_GEMINI_KEY')).toBe(true);
    expect(TRUSTED_ONLY_MESSAGE_TYPES.has('GET_GEMINI_KEY_STATUS')).toBe(true);
    expect(TRUSTED_ONLY_MESSAGE_TYPES.has('TEST_GEMINI_CONNECTION')).toBe(true);
    expect(TRUSTED_ONLY_MESSAGE_TYPES.has('LIST_GEMINI_MODELS')).toBe(true);
    expect(TRUSTED_ONLY_MESSAGE_TYPES.has('TRANSLATE_TEXT')).toBe(false);

    // Oversized text rejected
    expect(
      RuntimeMessageSchema.safeParse({ type: 'TRANSLATE_TEXT', text: 'あ'.repeat(4001) }).success,
    ).toBe(false);
  });

  it('refuses external Gemini requests when user consent is false or API key is missing', async () => {
    const provider = new GeminiProvider({ getApiKey: async () => null });
    await expect(
      provider.translate({
        text: 'こんにちは',
        sourceLanguage: 'ja',
        targets: ['vi'],
        operation: 'translate',
        model: 'test-model',
        userConsentedToExternalTransfer: false,
      }),
    ).rejects.toMatchObject({ code: 'CONSENT_REQUIRED' });

    await expect(
      provider.translate({
        text: 'こんにちは',
        sourceLanguage: 'ja',
        targets: ['vi'],
        operation: 'translate',
        model: 'test-model',
        userConsentedToExternalTransfer: true,
      }),
    ).rejects.toMatchObject({ code: 'MISSING_API_KEY' });
  });

  it('persists translations alongside vocabulary in Dexie v3 and excludes cache/secrets from exports', async () => {
    const db = createYakouDatabase(`yakou_v3_test_${Date.now()}`);
    await db.open();

    const cacheStore = new DexieTranslationCacheStore(db);
    await cacheStore.set(
      {
        key: 'k1',
        providerId: 'chrome-built-in-translator',
        modelName: 'chrome-on-device',
        createdAt: Date.now(),
        expiresAt: Date.now() + 60_000,
        value: {
          providerId: 'chrome-built-in-translator',
          mode: 'built-in',
          operation: 'translate',
          translationVi: 'xin chào',
          cached: false,
          fallbackUsed: false,
          elapsedMs: 5,
          aiGenerated: true,
        },
      },
      10,
    );

    await saveVocabulary(db, {
      headword: '夜行',
      reading: 'やこう',
      meaningsVi: ['đi đêm'],
      viStatus: 'human-reviewed',
      meaningsEn: ['night travel'],
      sinoVi: ['夜:dạ', '行:hành'],
      pos: ['n'],
      sentence: '夜行列車に乗ります。',
      translationVi: 'Tôi lên chuyến tàu đêm.',
      translationEn: 'I am boarding the night train.',
      translationProvider: 'chrome-built-in-translator',
      tags: ['N3'],
    });

    const bundle = await exportVocabularyBundle(db, 'yakou-extension');
    const serialized = JSON.stringify(bundle);
    expect(bundle.items[0]?.translationVi).toBe('Tôi lên chuyến tàu đêm.');
    expect(serialized).not.toContain('translationCache');
    expect(serialized).not.toContain('yakou_gemini_session_key');
    expect(await cacheStore.count()).toBe(1);
    db.close();
  });
});
