import { OffscreenMessageSchema, type OffscreenMessage } from '@yakou/shared-types';
import { ChromeBuiltInProvider } from '@yakou/translation-engine';

/**
 * Offscreen document host for Chrome Built-in Translator API.
 *
 * Chrome's Translator API is NOT exposed in Web Workers / MV3 Service Workers.
 * This hidden document context handles on-device translation safely and never
 * receives Gemini API credentials.
 */
const provider = new ChromeBuiltInProvider();

async function handle(msg: OffscreenMessage) {
  switch (msg.type) {
    case 'OFFSCREEN_BUILTIN_CHECK':
      return provider.checkAvailability(msg.targetLanguage);
    case 'OFFSCREEN_BUILTIN_TRANSLATE':
      return provider.translate(
        {
          text: msg.text,
          sourceLanguage: 'ja',
          targets: msg.targets,
          operation: 'translate',
          userConsentedToExternalTransfer: false,
          requestId: msg.requestId,
        },
        { requireUserActivation: true },
      );
    case 'OFFSCREEN_BUILTIN_DESTROY':
      provider.destroy();
      return { destroyed: true };
  }
}

chrome.runtime.onMessage.addListener((raw: unknown, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) return false;
  if (!raw || typeof raw !== 'object' || (raw as { target?: string }).target !== 'offscreen') {
    return false;
  }

  const parsed = OffscreenMessageSchema.safeParse(raw);
  if (!parsed.success) {
    sendResponse({ ok: false, error: 'Invalid offscreen message payload.' });
    return false;
  }

  handle(parsed.data)
    .then((data) => sendResponse({ ok: true, data }))
    .catch((err) => {
      sendResponse({
        ok: false,
        code: (err as { code?: string })?.code,
        error: err instanceof Error ? err.message : String(err),
      });
    });

  return true;
});
