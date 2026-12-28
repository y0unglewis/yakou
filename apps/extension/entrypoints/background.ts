import { ShardedDictionaryEngine } from '@yakou/dictionary';
import {
  DEFAULT_YAKOU_SETTINGS,
  RuntimeMessageSchema,
  type RuntimeMessage,
  type RuntimeResponse,
} from '@yakou/shared-types';
import {
  checkDuplicate,
  createYakouDatabase,
  getSettings,
  saveVocabulary,
  setOriginAuthorized,
  updateSettings,
} from '@yakou/storage';

const OVERLAY_SCRIPT_FILE = 'content-scripts/yakou-overlay.js';
const DYNAMIC_SCRIPT_PREFIX = 'yakou-origin-';

function toScriptId(origin: string): string {
  const safe = origin.replace(/[^a-zA-Z0-9]/g, '_').slice(0, 64);
  return `${DYNAMIC_SCRIPT_PREFIX}${safe}`;
}

function isWebUrl(url: string | undefined): boolean {
  if (!url) return false;
  return url.startsWith('http://') || url.startsWith('https://');
}

export default defineBackground(() => {
  const db = createYakouDatabase('yakou_extension_db');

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

  async function handleMessage(msg: RuntimeMessage): Promise<RuntimeResponse> {
    switch (msg.type) {
      case 'PING':
        return { ok: true, data: { status: 'ready', version: '0.1.0' } };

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
    }
  }

  chrome.runtime.onMessage.addListener((rawMessage: unknown, sender, sendResponse) => {
    // Reject messages from other extensions or untrusted senders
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

    handleMessage(parsed.data)
      .then((res) => sendResponse(res))
      .catch((err) => {
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : 'Internal background error.',
        });
      });

    return true;
  });
});
