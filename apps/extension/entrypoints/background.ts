import { ShardedDictionaryEngine } from '@yakou/dictionary';
import {
  estimateVisionSheetInputTokens,
  executeBatchedVisionOcr,
  GeminiVisionOcrProvider,
  mapViewportRectToBitmap,
  releaseCanvas,
  validateVisionRequestSheets,
} from '@yakou/ocr-engine';
import {
  DEFAULT_YAKOU_SETTINGS,
  RuntimeMessageSchema,
  TRUSTED_ONLY_MESSAGE_TYPES,
  validateExtensionRuntimeSender,
  validateTrustedExtensionSender,
  type OcrCaptureGeometry,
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
const CROPPER_SCRIPT_FILE = 'content-scripts/yakou-cropper.js';
const MANGA_OVERLAY_SCRIPT_FILE = 'content-scripts/yakou-manga-overlay.js';
const DYNAMIC_SCRIPT_PREFIX = 'yakou-origin-';
const GEMINI_SESSION_KEY_NAME = 'yakou_gemini_session_key';
const PENDING_OCR_CROP_SESSION_KEY = 'yakou_pending_ocr_crop';
const GEMINI_HOST_PATTERN = `${GEMINI_API_ORIGIN}/*`;
const CAPTURE_TOKEN_TTL_MS = 120_000;
const MAX_SESSION_CROP_BYTES = 1_800_000;

interface PendingOcrCapture {
  tabId: number;
  windowId: number;
  url: string;
  token: string;
  createdAt: number;
}

interface PendingOcrCropPayload {
  dataUrl: string;
  mimeType: 'image/png' | 'image/jpeg';
  width: number;
  height: number;
  byteLength: number;
  pageUrl: string;
  pageTitle?: string;
  capturedAt: string;
  sourceTabId?: number;
  sourceOrigin?: string;
  cropRect?: Parameters<typeof mapViewportRectToBitmap>[0];
  captureGeometry?: OcrCaptureGeometry;
}

function generateCaptureToken(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function isCapturableWebUrl(url: string | undefined): boolean {
  if (!url) return false;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  const host = parsed.hostname.toLowerCase();
  // Block Chrome Web Store and Google extension gallery where injection/capture is forbidden
  if (host === 'chromewebstore.google.com') return false;
  if (host === 'chrome.google.com' && parsed.pathname.startsWith('/webstore')) return false;
  if (host === 'microsoftedge.microsoft.com' && parsed.pathname.startsWith('/addons')) return false;
  return true;
}

async function blobToDataUrl(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return `data:${blob.type};base64,${btoa(binary)}`;
}

async function cropCapturedTabImage(
  fullDataUrl: string,
  rect: Parameters<typeof mapViewportRectToBitmap>[0],
): Promise<{ dataUrl: string; mimeType: 'image/png' | 'image/jpeg'; width: number; height: number; byteLength: number }> {
  const fetched = await fetch(fullDataUrl);
  const fullBlob = await fetched.blob();
  const bitmap = await createImageBitmap(fullBlob);
  let canvas: OffscreenCanvas | null = null;
  try {
    const px = mapViewportRectToBitmap(rect, bitmap.width, bitmap.height);
    const maxEdge = 2400;
    const scale = Math.min(1, maxEdge / Math.max(px.width, px.height));
    const outW = Math.max(1, Math.round(px.width * scale));
    const outH = Math.max(1, Math.round(px.height * scale));
    canvas = new OffscreenCanvas(outW, outH);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Unable to initialize OffscreenCanvas for screenshot crop.');
    ctx.drawImage(bitmap, px.x, px.y, px.width, px.height, 0, 0, outW, outH);

    let cropBlob = await canvas.convertToBlob({ type: 'image/png' });
    let mimeType: 'image/png' | 'image/jpeg' = 'image/png';
    if (cropBlob.size > MAX_SESSION_CROP_BYTES) {
      cropBlob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.92 });
      mimeType = 'image/jpeg';
    }
    if (cropBlob.size > MAX_SESSION_CROP_BYTES) {
      throw new Error('Vùng ảnh chụp quá lớn. Hãy chọn vùng nhỏ hơn.');
    }
    const dataUrl = await blobToDataUrl(cropBlob);
    return { dataUrl, mimeType, width: outW, height: outH, byteLength: cropBlob.size };
  } finally {
    // Discard full bitmap and OffscreenCanvas backing store immediately after cropping
    if (canvas) releaseCanvas(canvas);
    bitmap.close();
  }
}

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
  const activeVisionControllers = new Map<string, AbortController>();
  let pendingCapture: PendingOcrCapture | null = null;

  // Cancel any armed screenshot capture if the target tab closes or navigates away
  chrome.tabs.onRemoved?.addListener((tabId) => {
    if (pendingCapture && pendingCapture.tabId === tabId) {
      pendingCapture = null;
    }
  });
  chrome.tabs.onUpdated?.addListener((tabId, changeInfo) => {
    if (pendingCapture && pendingCapture.tabId === tabId && changeInfo.url) {
      pendingCapture = null;
    }
  });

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

  const geminiVisionProvider = new GeminiVisionOcrProvider({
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

  async function handleMessage(
    msg: RuntimeMessage,
    sender: chrome.runtime.MessageSender,
  ): Promise<RuntimeResponse> {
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

      // --- Phase 5 Screenshot OCR RPCs ---
      case 'START_SCREENSHOT_OCR': {
        const tab = await chrome.tabs.get(msg.tabId);
        if (!tab.id || !tab.windowId || !isCapturableWebUrl(tab.url)) {
          return {
            ok: false,
            code: 'FORBIDDEN',
            error: 'Không thể chụp vùng OCR trên trang nội bộ trình duyệt hoặc trang bị hạn chế.',
          };
        }
        const token = generateCaptureToken();
        pendingCapture = {
          tabId: tab.id,
          windowId: tab.windowId,
          url: tab.url!,
          token,
          createdAt: Date.now(),
        };
        try {
          await chrome.scripting.executeScript({
            target: { tabId: tab.id },
            func: (t: string) => {
              (globalThis as unknown as { __yakouOcrCaptureToken?: string }).__yakouOcrCaptureToken = t;
            },
            args: [token],
          });
          await chrome.scripting.executeScript({
            target: { tabId: tab.id },
            files: [CROPPER_SCRIPT_FILE],
          });
        } catch (err) {
          pendingCapture = null;
          return {
            ok: false,
            error: err instanceof Error ? err.message : 'Không thể bật bộ chọn vùng trên tab này.',
          };
        }
        return { ok: true, data: { started: true, tabId: tab.id } };
      }

      case 'CANCEL_SCREENSHOT_OCR': {
        if (pendingCapture) {
          const matchesToken = !msg.captureToken || pendingCapture.token === msg.captureToken;
          const matchesTab = sender.tab?.id === undefined || sender.tab.id === pendingCapture.tabId;
          if (matchesToken && matchesTab) {
            pendingCapture = null;
          }
        }
        return { ok: true, data: { cancelled: true } };
      }

      case 'COMPLETE_SCREENSHOT_OCR': {
        const armed = pendingCapture;
        if (!armed) {
          return {
            ok: false,
            code: 'FORBIDDEN',
            error: 'Không có phiên chụp OCR nào đang hoạt động.',
          };
        }
        if (Date.now() - armed.createdAt > CAPTURE_TOKEN_TTL_MS) {
          pendingCapture = null;
          return {
            ok: false,
            code: 'EXPIRED',
            error: 'Phiên chọn vùng OCR đã hết hạn. Vui lòng thử lại.',
          };
        }
        if (
          msg.captureToken !== armed.token ||
          !sender.tab?.id ||
          sender.tab.id !== armed.tabId
        ) {
          return {
            ok: false,
            code: 'FORBIDDEN',
            error: 'Yêu cầu chụp ảnh không khớp với tab hoặc mã phiên đã cấp.',
          };
        }

        // Consume token immediately so it can never be replayed
        pendingCapture = null;

        const activeTabs = await chrome.tabs.query({ active: true, windowId: armed.windowId });
        const currentTab = activeTabs[0];
        if (
          !currentTab ||
          currentTab.id !== armed.tabId ||
          !isCapturableWebUrl(currentTab.url) ||
          currentTab.url !== armed.url
        ) {
          return {
            ok: false,
            code: 'TAB_CHANGED',
            error: 'Tab hoặc trang web đã thay đổi trước khi chụp. Đã hủy OCR để bảo vệ quyền riêng tư.',
          };
        }

        let fullDataUrl: string;
        try {
          fullDataUrl = await chrome.tabs.captureVisibleTab(armed.windowId, { format: 'png' });
        } catch (err) {
          return {
            ok: false,
            error: err instanceof Error ? err.message : 'captureVisibleTab thất bại.',
          };
        }

        const cropped = await cropCapturedTabImage(fullDataUrl, msg.rect);
        // Clear local reference immediately after crop
        fullDataUrl = '';

        const payload: PendingOcrCropPayload = {
          ...cropped,
          pageUrl: isCapturableWebUrl(msg.pageUrl) ? msg.pageUrl : armed.url,
          pageTitle: msg.pageTitle?.slice(0, 300),
          capturedAt: new Date().toISOString(),
          sourceTabId: armed.tabId,
          sourceOrigin: new URL(armed.url).origin,
          cropRect: msg.rect,
          ...(msg.captureGeometry ? { captureGeometry: msg.captureGeometry } : {}),
        };
        await chrome.storage.session.set({ [PENDING_OCR_CROP_SESSION_KEY]: payload });
        const ocrUrl = chrome.runtime.getURL('options.html#ocr');
        await chrome.tabs.create({ url: ocrUrl });
        return { ok: true, data: { captured: true, width: cropped.width, height: cropped.height } };
      }

      case 'CONSUME_PENDING_OCR_CROP': {
        const stored = await chrome.storage.session.get(PENDING_OCR_CROP_SESSION_KEY);
        const payload = (stored[PENDING_OCR_CROP_SESSION_KEY] ?? null) as PendingOcrCropPayload | null;
        if (payload) {
          await chrome.storage.session.remove(PENDING_OCR_CROP_SESSION_KEY);
        }
        return { ok: true, data: payload };
      }

      // --- Phase 5.2 Gemini Vision OCR RPCs (trusted extension pages ONLY) ---
      case 'VISION_OCR_REGIONS': {
        const settings = await getSettings(db);
        if (settings.ocr.mode === 'local') {
          return {
            ok: false,
            code: 'FORBIDDEN',
            error: 'Chế độ OCR đang đặt là Local (ngoại tuyến). Không gửi ảnh tới Gemini Vision.',
          };
        }
        if (settings.ocr.externalImageConsent !== true) {
          return {
            ok: false,
            code: 'CONSENT_REQUIRED',
            error:
              'Cần bật đồng ý gửi ẢNH tới Gemini Vision trong Cài đặt (quyền gửi ảnh tách biệt với quyền gửi văn bản).',
          };
        }
        const model = settings.translation.geminiModel?.trim();
        if (!model) {
          return {
            ok: false,
            code: 'MODEL_UNAVAILABLE',
            error: 'Vui lòng chọn mô hình Gemini thủ công trong Cài đặt Dịch thuật trước khi chạy Vision OCR.',
          };
        }
        const key = await getSessionGeminiKey();
        if (!key) {
          return {
            ok: false,
            code: 'MISSING_API_KEY',
            error: 'Chưa có khóa Gemini API trong phiên làm việc hiện tại.',
          };
        }
        const hasHost = await chrome.permissions.contains({ origins: [GEMINI_HOST_PATTERN] });
        if (!hasHost) {
          return {
            ok: false,
            code: 'FORBIDDEN',
            error: 'Chưa cấp quyền truy cập generativelanguage.googleapis.com.',
          };
        }

        try {
          validateVisionRequestSheets(msg.sheets);
        } catch (err) {
          return {
            ok: false,
            code: 'INVALID_REQUEST',
            error: err instanceof Error ? err.message : 'Invalid Vision OCR request sheets.',
          };
        }

        const reqId =
          msg.requestId ??
          `vis_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
        const controller = new AbortController();
        activeVisionControllers.set(reqId, controller);

        try {
          const targets = msg.targets ?? settings.ocr.visionTargets;
          quota.updateConfig(settings.translation.quota);
          const summary = await executeBatchedVisionOcr(
            msg.sheets,
            async (sheet, sheetSignal) => {
              const release = await quota.acquire({ isExternal: true });
              try {
                const res = await geminiVisionProvider.recognizeSheet({
                  sheet,
                  operation: msg.operation,
                  targets,
                  model,
                  externalImageConsent: settings.ocr.externalImageConsent,
                  sessionLanguageHint: msg.sessionLanguageHint,
                  apiKey: key,
                  signal: sheetSignal,
                });
                await quota.recordSuccess({
                  estimatedInputTokens: estimateVisionSheetInputTokens(sheet),
                  estimatedOutputTokens: estimateTokens(
                    res.items
                      .map((i) => `${i.transcription} ${i.translationVi ?? ''} ${i.translationEn ?? ''}`)
                      .join(' '),
                  ),
                  ...(res.usage?.promptTokens !== undefined
                    ? { reportedPromptTokens: res.usage.promptTokens }
                    : {}),
                  ...(res.usage?.candidatesTokens !== undefined
                    ? { reportedCandidatesTokens: res.usage.candidatesTokens }
                    : {}),
                  ...(res.usage?.thoughtsTokens !== undefined
                    ? { reportedThoughtsTokens: res.usage.thoughtsTokens }
                    : {}),
                  ...(res.usage?.totalTokens !== undefined
                    ? { reportedTotalTokens: res.usage.totalTokens }
                    : {}),
                });
                return res;
              } catch (err) {
                await quota.recordFailure();
                throw err;
              } finally {
                release();
              }
            },
            {
              maxConcurrency: settings.ocr.maxBatchConcurrency,
              signal: controller.signal,
            },
          );
          return { ok: true, data: { requestId: reqId, ...summary } };
        } finally {
          activeVisionControllers.delete(reqId);
        }
      }

      case 'CANCEL_VISION_OCR': {
        const controller = activeVisionControllers.get(msg.requestId);
        if (controller) {
          controller.abort();
          activeVisionControllers.delete(msg.requestId);
          return { ok: true, data: { cancelled: true } };
        }
        return { ok: true, data: { cancelled: false } };
      }

      // --- Phase 5.3 / 5.3.1 On-page manga translation overlay RPCs ---
      case 'PUSH_MANGA_OVERLAY_TO_TAB': {
        let targetTab: chrome.tabs.Tab;
        try {
          targetTab = await chrome.tabs.get(msg.tabId);
        } catch {
          return { ok: false, code: 'TAB_NOT_FOUND', error: 'Tab gốc đã đóng.' };
        }
        if (
          !targetTab.id ||
          !isCapturableWebUrl(targetTab.url) ||
          new URL(targetTab.url!).origin !== msg.expectedOrigin ||
          targetTab.url !== msg.expectedUrl
        ) {
          return {
            ok: false,
            code: 'TAB_CHANGED',
            error: 'Tab gốc đã chuyển sang trang khác (cùng hoặc khác tên miền). Vui lòng chụp lại vùng ảnh.',
          };
        }
        // Verify per-load document identity inside the tab's isolated world before injecting overlay
        const docCheck = await chrome.scripting.executeScript({
          target: { tabId: targetTab.id },
          func: (expectedDocId: string, expectedUrl: string) => {
            const g = globalThis as unknown as { __yakouDocInstanceId?: string };
            return (
              g.__yakouDocInstanceId === expectedDocId &&
              window.location.href === expectedUrl
            );
          },
          args: [msg.expectedDocumentId, msg.expectedUrl],
        });
        if (docCheck[0]?.result !== true) {
          return {
            ok: false,
            code: 'DOCUMENT_CHANGED',
            error: 'Trang gốc đã tải lại hoặc điều hướng sang tài liệu khác. Vui lòng chụp lại vùng ảnh.',
          };
        }
        await chrome.scripting.executeScript({
          target: { tabId: targetTab.id },
          func: (p: {
            mode: string;
            expectedUrl: string;
            expectedDocumentId: string;
            captureGeometry: unknown;
            items: unknown[];
          }) => {
            (globalThis as unknown as { __yakouMangaOverlayPayload?: unknown }).__yakouMangaOverlayPayload = p;
          },
          args: [
            {
              mode: msg.mode,
              expectedUrl: msg.expectedUrl,
              expectedDocumentId: msg.expectedDocumentId,
              captureGeometry: msg.captureGeometry,
              items: msg.items,
            },
          ],
        });
        await chrome.scripting.executeScript({
          target: { tabId: targetTab.id },
          files: [MANGA_OVERLAY_SCRIPT_FILE],
        });
        return { ok: true, data: { displayed: true, count: msg.items.length } };
      }

      case 'CLEAR_MANGA_OVERLAY': {
        try {
          await chrome.scripting.executeScript({
            target: { tabId: msg.tabId },
            func: () => {
              const g = globalThis as unknown as { __yakouClearMangaOverlay?: () => void };
              g.__yakouClearMangaOverlay?.();
            },
          });
        } catch {
          // Tab may already be closed or navigated away
        }
        return { ok: true, data: { cleared: true } };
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

    handleMessage(parsed.data, sender)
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
