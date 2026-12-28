import { ShardedDictionaryEngine } from '@yakou/dictionary';
import {
  DEFAULT_YAKOU_SETTINGS,
  RuntimeMessageSchema,
  TRUSTED_ONLY_MESSAGE_TYPES,
  validateExtensionRuntimeSender,
  validateTrustedExtensionSender,
  type RuntimeMessage,
  type RuntimeResponse,
  type TranslationResult,
} from '@yakou/shared-types';
import {
  checkDuplicate,
  createYakouDatabase,
  DexieQuotaUsageStore,
  DexieTranslationCacheStore,
  getSettings,
  saveVocabulary,
  setOriginAuthorized,
  updateSettings,
} from '@yakou/storage';
import {
  buildTranslationCacheKey,
  estimateTokens,
  GEMINI_API_ORIGIN,
  GeminiProvider,
  QuotaManager,
  redactSecrets,
  TranslationCache,
  TranslationError,
  TranslationOrchestrator,
  TranslationProviderRegistry,
} from '@yakou/translation-engine';

const OVERLAY_SCRIPT_FILE = 'content-scripts/yakou-overlay.js';
const DYNAMIC_SCRIPT_PREFIX = 'yakou-origin-';
const GEMINI_SESSION_KEY_NAME = 'yakou_gemini_session_key';
const GEMINI_HOST_PATTERN = `${GEMINI_API_ORIGIN}/*`;

function toScriptId(origin: string): string {
  const safe = origin.replace(/[^a-zA-Z0-9]/g, '_').slice(0, 64);
  return `${DYNAMIC_SCRIPT_PREFIX}${safe}`;
}

function isWebUrl(url: string | undefined): boolean {
  if (!url) return false;
  return url.startsWith('http://') || url.startsWith('https://');
}

async function getSessionGeminiKey(): Promise<string | null> {
  const data = await chrome.storage.session.get(GEMINI_SESSION_KEY_NAME);
  const val = data[GEMINI_SESSION_KEY_NAME];
  return typeof val === 'string' && val.trim().length > 0 ? val.trim() : null;
}

export default defineBackground(() => {
  // Restrict chrome.storage.session strictly to trusted extension contexts (never content scripts)
  if (typeof chrome.storage.session?.setAccessLevel === 'function') {
    chrome.storage.session
      .setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })
      .catch(() => {
        // Ignore on unsupported older Chromium versions
      });
  }

  const db = createYakouDatabase('yakou_extension_db');
  const activeControllers = new Map<string, AbortController>();

  const dictEngine = new ShardedDictionaryEngine({
    loadJson: async (relativePath: string) => {
      const url = chrome.runtime.getURL(`dictionary/${relativePath}`);
      const res = await fetch(url);
      if (!res.ok) {
        throw new Error(`Failed to load dictionary asset ${relativePath}: HTTP ${res.status}`);
      }
      return res.json();
    },
    loadBinary: async (relativePath: string) => {
      const url = chrome.runtime.getURL(`dictionary/${relativePath}`);
      const res = await fetch(url);
      if (!res.ok) {
        throw new Error(`Failed to load dictionary binary ${relativePath}: HTTP ${res.status}`);
      }
      return new Uint8Array(await res.arrayBuffer());
    },
    maxVocabShards: 24,
    maxKanjiShards: 8,
  });

  // Chrome Built-in Translator runs directly inside user-gesture document contexts
  // (overlay on secure pages, popup.html, options.html) — never in the Service Worker
  // or a misused offscreen document. Background hosts Gemini BYOK only.
  const geminiProvider = new GeminiProvider({
    getApiKey: async () => {
      const hasHost = await chrome.permissions.contains({ origins: [GEMINI_HOST_PATTERN] });
      if (!hasHost) {
        throw new TranslationError(
          'FORBIDDEN',
          'Chưa cấp quyền kết nối tới generativelanguage.googleapis.com. Hãy mở Cài đặt Dịch thuật và nhấn Kiểm tra kết nối.',
          { providerId: 'gemini-byok' },
        );
      }
      return getSessionGeminiKey();
    },
  });

  const registry = new TranslationProviderRegistry().register(geminiProvider);
  const cache = new TranslationCache(new DexieTranslationCacheStore(db));
  const quota = new QuotaManager(new DexieQuotaUsageStore(db));
  const orchestrator = new TranslationOrchestrator({ registry, cache, quota });

  async function handleMessage(msg: RuntimeMessage): Promise<RuntimeResponse> {
    switch (msg.type) {
      case 'PING':
        return { ok: true, data: { status: 'ready', version: '0.2.1' } };

      case 'LOOKUP_TEXT': {
        const result = await dictEngine.lookup(msg.text, { limit: msg.limit ?? 5 });
        return { ok: true, data: result };
      }

      case 'SAVE_VOCAB': {
        const res = await saveVocabulary(db, msg.item);
        return { ok: true, data: res };
      }

      case 'CHECK_DUPLICATE': {
        const dup = await checkDuplicate(db, msg.headword, msg.reading);
        return { ok: true, data: dup };
      }

      case 'GET_SETTINGS': {
        try {
          const settings = await getSettings(db);
          return { ok: true, data: settings };
        } catch {
          return { ok: true, data: DEFAULT_YAKOU_SETTINGS };
        }
      }

      case 'UPDATE_SETTINGS': {
        const updated = await updateSettings(db, msg.patch);
        return { ok: true, data: updated };
      }

      case 'GET_DICT_STATS': {
        try {
          await dictEngine.init();
        } catch {
          // Return error state via getStats()
        }
        return { ok: true, data: dictEngine.getStats() };
      }

      case 'ENABLE_ACTIVE_TAB': {
        const tab = await chrome.tabs.get(msg.tabId);
        if (!isWebUrl(tab.url)) {
          return {
            ok: false,
            error: 'Yakou chỉ hoạt động trên trang web http:// hoặc https://.',
          };
        }
        await chrome.scripting.executeScript({
          target: { tabId: msg.tabId },
          files: [OVERLAY_SCRIPT_FILE],
        });
        return { ok: true, data: { injected: true, tabId: msg.tabId } };
      }

      case 'AUTHORIZE_ORIGIN': {
        let parsed: URL;
        try {
          parsed = new URL(msg.origin);
        } catch {
          return { ok: false, error: 'Origin không hợp lệ.' };
        }
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          return { ok: false, error: 'Chỉ hỗ trợ origin http:// hoặc https://.' };
        }
        const scriptId = toScriptId(parsed.origin);
        const matchPattern = `${parsed.origin}/*`;

        if (msg.enabled) {
          const granted = await chrome.permissions.contains({ origins: [matchPattern] });
          if (!granted) {
            return {
              ok: false,
              error: 'Cần quyền truy cập trang web từ trình duyệt trước khi bật tự động.',
            };
          }
          const existing = await chrome.scripting.getRegisteredContentScripts({ ids: [scriptId] });
          if (existing.length === 0) {
            await chrome.scripting.registerContentScripts([
              {
                id: scriptId,
                matches: [matchPattern],
                js: [OVERLAY_SCRIPT_FILE],
                runAt: 'document_idle',
                persistAcrossSessions: true,
              },
            ]);
          }
          await setOriginAuthorized(db, parsed.origin, true);
        } else {
          const existing = await chrome.scripting.getRegisteredContentScripts({ ids: [scriptId] });
          if (existing.length > 0) {
            await chrome.scripting.unregisterContentScripts({ ids: [scriptId] });
          }
          await setOriginAuthorized(db, parsed.origin, false);
        }

        return { ok: true, data: { origin: parsed.origin, enabled: msg.enabled } };
      }

      case 'TRANSLATE_TEXT':
      case 'EXPLAIN_TEXT': {
        const settings = await getSettings(db);
        const mode = settings.translation.mode;
        const canFallbackToBuiltIn =
          msg.type === 'TRANSLATE_TEXT' &&
          mode === 'hybrid' &&
          settings.translation.hybridFallbackToBuiltIn;

        if (mode === 'built-in') {
          if (msg.type === 'EXPLAIN_TEXT') {
            return {
              ok: false,
              code: 'UNSUPPORTED_OPERATION',
              fallbackEligible: false,
              error: 'Chế độ Built-in chỉ hỗ trợ dịch văn bản, không hỗ trợ giải thích ngữ pháp.',
            };
          }
          return {
            ok: false,
            code: 'USE_DOCUMENT_BUILTIN',
            fallbackEligible: true,
            error: 'Chế độ Built-in chạy trực tiếp trong tài liệu trình duyệt (không qua Service Worker).',
          };
        }

        const reqId =
          msg.requestId ??
          `req_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
        const controller = new AbortController();
        activeControllers.set(reqId, controller);
        try {
          // Run Gemini branch in background; caller handles document-context Built-in fallback transparently.
          const res = await orchestrator.execute(
            {
              text: msg.text,
              sourceLanguage: 'ja',
              targets: msg.targets ?? settings.translation.targets,
              operation: msg.type === 'EXPLAIN_TEXT' ? 'explain' : 'translate',
              contextSentence: msg.contextSentence,
              allowContextTransmission: settings.translation.allowContextTransmission,
              userConsentedToExternalTransfer: settings.translation.externalAiConsent,
              model: settings.translation.geminiModel || undefined,
              requestId: reqId,
            },
            { ...settings.translation, mode: 'gemini' },
            { signal: controller.signal },
          );
          return { ok: true, data: { ...res, mode } };
        } catch (err) {
          if (err instanceof TranslationError && err.code === 'CANCELLED') {
            return {
              ok: false,
              code: 'CANCELLED',
              fallbackEligible: false,
              error: err.message,
            };
          }
          const rawErr = err instanceof Error ? err.message : 'Internal translation error.';
          const code = err instanceof TranslationError ? err.code : undefined;
          return {
            ok: false,
            code,
            fallbackEligible: canFallbackToBuiltIn,
            error: redactSecrets(rawErr),
          };
        } finally {
          activeControllers.delete(reqId);
        }
      }

      case 'CANCEL_TRANSLATION': {
        const controller = activeControllers.get(msg.requestId);
        if (controller) {
          controller.abort();
          activeControllers.delete(msg.requestId);
          return { ok: true, data: { cancelled: true } };
        }
        return { ok: true, data: { cancelled: false } };
      }

      case 'GET_CACHED_TRANSLATION': {
        const settings = await getSettings(db);
        orchestrator.applySettings(settings.translation);
        if (!settings.translation.cacheEnabled) {
          return { ok: true, data: null };
        }
        const key = buildTranslationCacheKey({
          providerId: 'chrome-built-in-translator',
          modelName: 'chrome-on-device',
          operation: 'translate',
          targets: msg.targets,
          text: msg.text,
        });
        const cached = await cache.get(key);
        if (cached) {
          await quota.recordCacheHit();
          return { ok: true, data: cached };
        }
        return { ok: true, data: null };
      }

      case 'STORE_CACHED_TRANSLATION': {
        const settings = await getSettings(db);
        orchestrator.applySettings(settings.translation);
        const outCombined = [msg.translationVi ?? '', msg.translationEn ?? ''].join(' ').trim();
        const usage = {
          estimatedInputTokens: msg.estimatedInputTokens ?? estimateTokens(msg.text),
          estimatedOutputTokens: msg.estimatedOutputTokens ?? estimateTokens(outCombined),
        };
        const result: TranslationResult = {
          providerId: 'chrome-built-in-translator',
          mode: settings.translation.mode === 'hybrid' ? 'hybrid' : 'built-in',
          operation: 'translate',
          modelName: 'chrome-on-device',
          ...(msg.translationVi !== undefined ? { translationVi: msg.translationVi } : {}),
          ...(msg.translationEn !== undefined ? { translationEn: msg.translationEn } : {}),
          ...(msg.partialErrors && Object.keys(msg.partialErrors).length > 0
            ? { partialErrors: msg.partialErrors }
            : {}),
          cached: false,
          fallbackUsed: false,
          elapsedMs: msg.elapsedMs,
          usage,
          aiGenerated: true,
        };
        if (!result.partialErrors && settings.translation.cacheEnabled) {
          const key = buildTranslationCacheKey({
            providerId: 'chrome-built-in-translator',
            modelName: 'chrome-on-device',
            operation: 'translate',
            targets: msg.targets,
            text: msg.text,
          });
          await cache.set(key, result);
        }
        await quota.recordSuccess(usage);
        return { ok: true, data: { stored: true } };
      }

      case 'RECORD_BUILTIN_FAILURE': {
        await quota.recordFailure();
        return { ok: true, data: { recorded: true } };
      }

      case 'GET_TRANSLATION_CAPABILITIES': {
        const caps = await registry.checkAllCapabilities();
        const hasGeminiHost = await chrome.permissions.contains({ origins: [GEMINI_HOST_PATTERN] });
        return { ok: true, data: { providers: caps, hasGeminiHost } };
      }

      case 'GET_TRANSLATION_USAGE': {
        const usage = await orchestrator.getUsageSnapshot();
        return { ok: true, data: usage };
      }

      case 'CLEAR_TRANSLATION_CACHE': {
        await cache.clear();
        return { ok: true, data: { cleared: true } };
      }

      // --- Trusted extension page ONLY RPCs ---
      case 'SET_GEMINI_KEY': {
        await chrome.storage.session.set({ [GEMINI_SESSION_KEY_NAME]: msg.apiKey.trim() });
        return { ok: true, data: { configured: true, persistence: 'session-only' } };
      }

      case 'CLEAR_GEMINI_KEY': {
        await chrome.storage.session.remove(GEMINI_SESSION_KEY_NAME);
        return { ok: true, data: { configured: false } };
      }

      case 'GET_GEMINI_KEY_STATUS': {
        const key = await getSessionGeminiKey();
        const hasHost = await chrome.permissions.contains({ origins: [GEMINI_HOST_PATTERN] });
        return {
          ok: true,
          data: {
            configured: Boolean(key),
            persistence: 'session-only',
            hasHostPermission: hasHost,
          },
        };
      }

      case 'TEST_GEMINI_CONNECTION': {
        const key = await getSessionGeminiKey();
        if (!key) {
          return { ok: false, code: 'MISSING_API_KEY', error: 'Chưa lưu khóa Gemini trong phiên.' };
        }
        const hasHost = await chrome.permissions.contains({ origins: [GEMINI_HOST_PATTERN] });
        if (!hasHost) {
          return {
            ok: false,
            code: 'FORBIDDEN',
            error: 'Chưa cấp quyền truy cập generativelanguage.googleapis.com.',
          };
        }
        const result = await geminiProvider.testConnection(key, msg.model);
        return { ok: true, data: result };
      }

      case 'LIST_GEMINI_MODELS': {
        const key = await getSessionGeminiKey();
        if (!key) {
          return { ok: false, code: 'MISSING_API_KEY', error: 'Chưa lưu khóa Gemini trong phiên.' };
        }
        const hasHost = await chrome.permissions.contains({ origins: [GEMINI_HOST_PATTERN] });
        if (!hasHost) {
          return {
            ok: false,
            code: 'FORBIDDEN',
            error: 'Chưa cấp quyền truy cập generativelanguage.googleapis.com.',
          };
        }
        const models = await geminiProvider.listModels(key);
        return { ok: true, data: { models } };
      }
    }
  }

  chrome.runtime.onMessage.addListener((rawMessage: unknown, sender, sendResponse) => {
    const senderCheck = validateExtensionRuntimeSender(sender, chrome.runtime.id);
    if (!senderCheck.valid) {
      sendResponse({ ok: false, code: 'FORBIDDEN', error: 'Unauthorized sender.' });
      return false;
    }

    const parsed = RuntimeMessageSchema.safeParse(rawMessage);
    if (!parsed.success) {
      sendResponse({
        ok: false,
        error: `Invalid message: ${parsed.error.issues[0]?.message ?? 'schema mismatch'}`,
      });
      return false;
    }

    // Strict credential isolation: only top-level options.html / popup.html from our exact
    // chrome-extension://<id> origin may call credential-management RPCs.
    if (TRUSTED_ONLY_MESSAGE_TYPES.has(parsed.data.type)) {
      const trustedCheck = validateTrustedExtensionSender(sender, chrome.runtime.id);
      if (!trustedCheck.trusted) {
        sendResponse({
          ok: false,
          code: 'FORBIDDEN',
          error: 'Credential management is restricted to trusted extension pages.',
        });
        return false;
      }
    }

    handleMessage(parsed.data)
      .then((res) => sendResponse(res))
      .catch((err) => {
        const rawErr = err instanceof Error ? err.message : 'Internal background error.';
        const code = err instanceof TranslationError ? err.code : undefined;
        sendResponse({
          ok: false,
          code,
          error: redactSecrets(rawErr),
        });
      });

    return true;
  });
});
