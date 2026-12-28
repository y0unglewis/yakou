import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import {
  RuntimeMessageSchema,
  TRUSTED_ONLY_MESSAGE_TYPES,
  validateExtensionRuntimeSender,
  validateTrustedExtensionSender,
} from '@yakou/shared-types';
import {
  assertOfficialGeminiUrl,
  GeminiProvider,
  redactSecrets,
  sanitizeModelId,
} from '@yakou/translation-engine';
import {
  createYakouDatabase,
  DexieTranslationCacheStore,
  exportVocabularyBundle,
  saveVocabulary,
} from '@yakou/storage';

const EXT_ID = 'abcdefghijklmnopabcdefghijklmnop';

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

  it('strictly validates trusted extension senders (exact origin, path allowlist, top-level frame)', () => {
    // Allowed top-level trusted extension pages
    expect(
      validateTrustedExtensionSender(
        { id: EXT_ID, url: `chrome-extension://${EXT_ID}/options.html`, frameId: 0 },
        EXT_ID,
      ).trusted,
    ).toBe(true);
    expect(
      validateTrustedExtensionSender(
        {
          id: EXT_ID,
          url: `chrome-extension://${EXT_ID}/options.html#translation`,
          origin: `chrome-extension://${EXT_ID}`,
        },
        EXT_ID,
      ).trusted,
    ).toBe(true);
    expect(
      validateTrustedExtensionSender(
        { id: EXT_ID, url: `chrome-extension://${EXT_ID}/popup.html?tab=1`, frameId: 0 },
        EXT_ID,
      ).trusted,
    ).toBe(true);

    // Forged URL prefix & authority spoofing attacks
    const rejectedSenders = [
      { id: EXT_ID, url: `chrome-extension://${EXT_ID}.evil.com/options.html` },
      { id: EXT_ID, url: `chrome-extension://${EXT_ID}@evil.com/options.html` },
      { id: EXT_ID, url: `chrome-extension://${EXT_ID}/content.js` },
      { id: EXT_ID, url: `chrome-extension://otherextensionidotherextensionid/options.html` },
      { id: EXT_ID, url: 'https://example.com/options.html' },
      { id: EXT_ID, url: 'http://127.0.0.1:8080/options.html' },
      { id: EXT_ID, url: 'javascript:alert(1)' },
      { id: EXT_ID, url: 'not-a-valid-url' },
      { id: EXT_ID, url: '' },
      { id: EXT_ID },
      { id: 'wrong-ext-id', url: `chrome-extension://${EXT_ID}/options.html` },
      // Mismatched sender.origin
      {
        id: EXT_ID,
        url: `chrome-extension://${EXT_ID}/options.html`,
        origin: 'https://evil.example',
      },
      // Embedded subframe attempt
      { id: EXT_ID, url: `chrome-extension://${EXT_ID}/options.html`, frameId: 1 },
    ];

    for (const s of rejectedSenders) {
      expect(validateTrustedExtensionSender(s, EXT_ID).trusted).toBe(false);
    }

    // Non-privileged runtime sender checks
    expect(
      validateExtensionRuntimeSender(
        { id: EXT_ID, url: 'https://article.example/ja' },
        EXT_ID,
      ).valid,
    ).toBe(true);
    expect(
      validateExtensionRuntimeSender(
        { id: EXT_ID, url: 'javascript:alert(1)' },
        EXT_ID,
      ).valid,
    ).toBe(false);
    expect(
      validateExtensionRuntimeSender(
        { id: 'other-id', url: 'https://article.example/ja' },
        EXT_ID,
      ).valid,
    ).toBe(false);
    expect(
      validateExtensionRuntimeSender(
        { id: EXT_ID, url: 'not-a-url' },
        EXT_ID,
      ).valid,
    ).toBe(false);
  });

  it('blocks arbitrary endpoints and model parameter injection', () => {
    expect(
      assertOfficialGeminiUrl('https://generativelanguage.googleapis.com/v1beta/models').origin,
    ).toBe('https://generativelanguage.googleapis.com');

    const badUrls = [
      'https://evil.example/v1beta/models',
      'http://generativelanguage.googleapis.com/v1beta/models',
      'https://generativelanguage.googleapis.com.evil.com/v1beta/models',
      'https://user@generativelanguage.googleapis.com.evil.com/v1beta/models',
    ];
    for (const u of badUrls) {
      expect(() => assertOfficialGeminiUrl(u)).toThrow();
    }

    expect(sanitizeModelId('models/gemini-2.5-flash-lite')).toBe('gemini-2.5-flash-lite');
    const badModels = [
      '',
      '../v1/models/x',
      'gemini-flash..bad',
      'gemini-flash?key=leak',
      'gemini-flash#frag',
      'gemini flash',
      'models/a/b',
      'a'.repeat(129),
    ];
    for (const m of badModels) {
      expect(() => sanitizeModelId(m)).toThrow();
    }
  });

  it('marks all credential management messages as trusted-extension-only and validates cache RPC bounds', () => {
    expect(TRUSTED_ONLY_MESSAGE_TYPES.has('SET_GEMINI_KEY')).toBe(true);
    expect(TRUSTED_ONLY_MESSAGE_TYPES.has('CLEAR_GEMINI_KEY')).toBe(true);
    expect(TRUSTED_ONLY_MESSAGE_TYPES.has('GET_GEMINI_KEY_STATUS')).toBe(true);
    expect(TRUSTED_ONLY_MESSAGE_TYPES.has('TEST_GEMINI_CONNECTION')).toBe(true);
    expect(TRUSTED_ONLY_MESSAGE_TYPES.has('LIST_GEMINI_MODELS')).toBe(true);
    expect(TRUSTED_ONLY_MESSAGE_TYPES.has('TRANSLATE_TEXT')).toBe(false);
    expect(TRUSTED_ONLY_MESSAGE_TYPES.has('GET_CACHED_TRANSLATION')).toBe(false);

    // Reject oversized text and disallowed providerId on cache bridge
    expect(
      RuntimeMessageSchema.safeParse({ type: 'TRANSLATE_TEXT', text: 'あ'.repeat(4001) }).success,
    ).toBe(false);
    expect(
      RuntimeMessageSchema.safeParse({
        type: 'GET_CACHED_TRANSLATION',
        providerId: 'gemini-byok',
        text: '猫',
        targets: ['vi'],
      }).success,
    ).toBe(false);
    expect(
      RuntimeMessageSchema.safeParse({
        type: 'STORE_CACHED_TRANSLATION',
        text: '猫',
        targets: ['vi'],
        translationVi: 'con mèo',
        elapsedMs: 12,
        apiKey: 'should-reject-extra-field',
      }).success,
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
      grammarNotes: 'に乗る: lên (phương tiện)',
      tags: ['N3'],
    });

    const bundle = await exportVocabularyBundle(db, 'yakou-extension');
    const serialized = JSON.stringify(bundle);
    expect(bundle.items[0]?.translationVi).toBe('Tôi lên chuyến tàu đêm.');
    expect(bundle.items[0]?.grammarNotes).toBe('に乗る: lên (phương tiện)');
    expect(serialized).not.toContain('translationCache');
    expect(serialized).not.toContain('yakou_gemini_session_key');
    expect(await cacheStore.count()).toBe(1);
    db.close();
  });
});
