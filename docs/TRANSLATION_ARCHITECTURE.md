# Phase 2 Translation Architecture (Implemented)

All dictionary lookup, morphological analysis, furigana, Sino-Vietnamese readings, and vocabulary storage remain 100% functional without any translation provider.

## 1. Package Architecture (`@yakou/translation-engine`)

- `ChromeBuiltInProvider`: On-device Chrome Translator API adapter with independent `ja → vi` and `ja → en` availability checks, `available`/`downloadable`/`downloading`/`unavailable` handling, user-activation enforcement (`NotAllowedError` guard), `downloadprogress` reporting, sentence-aware chunking, cancellation, and `destroy()` teardown.
- `GeminiProvider`: Official Gemini Developer API (`https://generativelanguage.googleapis.com` ONLY), `x-goog-api-key` header auth, dynamic `listModels` ranked Flash-Lite → Flash → other (no hardcoded outdated model IDs), structured JSON output validated by Zod, `<source_text>`/`<context>` prompt-injection data delimiters, no search/code-execution tools, timeout & cancellation, 1 transient retry for 5xx/network, immediate failure on HTTP `401`/`403`/`429` (no retry, no model rotation), and secret redaction.
- `TranslationProviderRegistry`: Registers both providers and checks per-pair capabilities.
- `TranslationOrchestrator`: Routes `built-in` (never calls Gemini), `gemini` (no silent fallback), and `hybrid` (Gemini first when consented + key present; explicit transparent fallback to Built-in for `translate` only).
- `TranslationCache`: Schema/provider/model/operation/targets/context-aware keys, TTL expiry, bounded LRU/FIFO eviction, pluggable memory or Dexie v3 store (`translationCache`).
- `QuotaManager`: Enforces daily cap, max input characters, max concurrency, and cooldown. Persists local counters in Dexie v3 (`translationUsage`), separating local estimated tokens from provider-reported `usageMetadata`.
- `RequestDeduplicator`: Coalesces concurrent identical requests while isolating per-caller `AbortSignal` cancellation.

## 2. Execution Contexts (Manifest V3)

- **MV3 Background Service Worker (`background.ts`):** Hosts `TranslationOrchestrator`, `GeminiProvider`, Dexie v3 cache/usage stores, and `chrome.storage.session` (`TRUSTED_CONTEXTS`). Rejects credential RPCs whenever `sender.tab` exists.
- **Offscreen Document (`offscreen.html`):** Hosts `ChromeBuiltInProvider` because Chrome's `Translator` API is unavailable in Web Workers / MV3 Service Workers. Never receives Gemini credentials.
- **Options Page (`options.html#translation`):** Dedicated Translation Settings page running `ChromeBuiltInProvider.downloadLanguagePair()` directly under user gesture activation, plus extension-only Gemini BYOK session key setup and optional host permission request (`https://generativelanguage.googleapis.com/*`).
- **Yakou Studio Web (`apps/web`):** Built-in Translator workspace ONLY — intentionally contains **no** Gemini API key entry.

## 3. Client-Side Credential Limitations

- `chrome.storage.session` keeps Gemini keys in memory only for the browser session and restricts access to trusted extension contexts.
- However, any user with DevTools access to their own extension process, or malware running inside the user's OS profile, can inspect active session state. Keys should be revoked promptly if compromised and restricted in Google AI Studio.
- Yakou cannot verify whether a user's API key is on a free or paid billing tier. Users with billing enabled may incur charges.
