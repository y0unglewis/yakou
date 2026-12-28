import { ShardedDictionaryEngine } from '@yakou/dictionary';
import {
  DEFAULT_YAKOU_SETTINGS,
  RuntimeMessageSchema,
  TRUSTED_ONLY_MESSAGE_TYPES,
  type OffscreenMessage,
  type ProviderAvailability,
  type RuntimeMessage,
  type RuntimeResponse,
  type TranslationProvider,
  type TranslationProviderOptions,
  type TranslationRequest,
  type TranslationResult,
  type TranslationTargetLanguage,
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
const OFFSCREEN_DOC_URL = 'offscreen.html';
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

let creatingOffscreen: Promise<void> | null = null;
async function ensureOffscreenDocument(): Promise<void> {
  const runtimeWithContexts = chrome.runtime as typeof chrome.runtime & {
    getContexts?: (filter: { contextTypes: string[]; documentUrls?: string[] }) => Promise<unknown[]>;
  };
  if (typeof runtimeWithContexts.getContexts === 'function') {
    const existing = await runtimeWithContexts.getContexts({
      contextTypes: ['OFFSCREEN_DOCUMENT'],
      documentUrls: [chrome.runtime.getURL(OFFSCREEN_DOC_URL)],
    });
    if (existing.length > 0) return;
  }

  if (creatingOffscreen) {
    await creatingOffscreen;
    return;
  }

  creatingOffscreen = chrome.offscreen
    .createDocument({
      url: OFFSCREEN_DOC_URL,
      reasons: [chrome.offscreen.Reason.DOM_PARSER],
      justification: 'Run Chrome Built-in Translator API in a document context (unsupported in Service Worker).',
    })
    .catch((err) => {
      const msg = err instanceof Error ? err.message : String(err);
      if (!/single offscreen document/i.test(msg)) {
        throw err;
      }
    })
    .finally(() => {
      creatingOffscreen = null;
    });

  await creatingOffscreen;
}

async function sendToOffscreen<T>(msg: OffscreenMessage): Promise<RuntimeResponse<T>> {
  await ensureOffscreenDocument();
  return chrome.runtime.sendMessage(msg);
}

class OffscreenBuiltInAdapter implements TranslationProvider {
  readonly id = 'chrome-built-in-translator' as const;

  async checkAvailability(targetLanguage: TranslationTargetLanguage): Promise<ProviderAvailability> {
    try {
      const res = await sendToOffscreen<ProviderAvailability>({
        target: 'offscreen',
        type: 'OFFSCREEN_BUILTIN_CHECK',
        targetLanguage,
      });
      if (res.ok) return res.data;
      return { providerId: this.id, status: 'unavailable-browser', reason: res.error };
    } catch (err) {
      return {
        providerId: this.id,
        status: 'unavailable-browser',
        reason: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async translate(
    request: TranslationRequest,
    _options?: TranslationProviderOptions,
  ): Promise<TranslationResult> {
    const res = await sendToOffscreen<TranslationResult>({
      target: 'offscreen',
      type: 'OFFSCREEN_BUILTIN_TRANSLATE',
      text: request.text,
      targets: request.targets,
      requestId: request.requestId,
    });
    if (!res.ok) {
      throw new TranslationError(
        (res.code as TranslationError['code']) || 'PROVIDER_ERROR',
        res.error,
        { providerId: this.id },
      );
    }
    return res.data;
  }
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

  const builtInAdapter = new OffscreenBuiltInAdapter();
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

  const registry = new TranslationProviderRegistry()
    .register(builtInAdapter)
    .register(geminiProvider);

  const cache = new TranslationCache(new DexieTranslationCacheStore(db));
  const quota = new QuotaManager(new DexieQuotaUsageStore(db));
  const orchestrator = new TranslationOrchestrator({ registry, cache, quota });

  async function handleMessage(msg: RuntimeMessage): Promise<RuntimeResponse> {
    switch (msg.type) {
      case 'PING':
        return { ok: true, data: { status: 'ready', version: '0.2.0' } };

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
        const reqId = msg.requestId ?? `req_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
        const controller = new AbortController();
        activeControllers.set(reqId, controller);
        try {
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
            settings.translation,
            { signal: controller.signal },
          );
          return { ok: true, data: res };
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
    // Ignore internal offscreen-directed messages
    if (
      rawMessage &&
      typeof rawMessage === 'object' &&
      (rawMessage as { target?: string }).target === 'offscreen'
    ) {
      return false;
    }

    if (sender.id !== chrome.runtime.id) {
      sendResponse({ ok: false, error: 'Unauthorized sender.' });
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

    // Strict isolation: content scripts (sender.tab present) can NEVER touch Gemini credentials!
    // Trusted = sent from a document hosted at our own chrome-extension:// origin (popup/options).
    // Content scripts report the web page URL as sender.url, even though sender.id matches.
    const isTrustedExtensionPage =
      typeof sender.url === 'string' && sender.url.startsWith(chrome.runtime.getURL(''));
    if (TRUSTED_ONLY_MESSAGE_TYPES.has(parsed.data.type) && !isTrustedExtensionPage) {
      sendResponse({
        ok: false,
        code: 'FORBIDDEN',
        error: 'Credential management is restricted to trusted extension pages.',
      });
      return false;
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
