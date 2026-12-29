# Phase 2 & 2.1 Translation Architecture (Implemented)

All dictionary lookup, morphological analysis, furigana, Sino-Vietnamese readings, and vocabulary storage remain 100% functional without any translation provider.

## 1. Package Architecture (`@yakou/translation-engine`)

- `ChromeBuiltInProvider`: On-device Chrome Translator API adapter with independent `ja → vi` and `ja → en` availability checks, `available`/`downloadable`/`downloading`/`unavailable` handling, user-activation enforcement (`NotAllowedError` guard), `downloadprogress` reporting, sentence-aware chunking, cancellation, `partialErrors` support (when one target succeeds and the other fails), and `destroy()` teardown.
- `GeminiProvider`: Official Gemini Developer API (`https://generativelanguage.googleapis.com` ONLY, enforced by `assertOfficialGeminiUrl`), `x-goog-api-key` header auth, strict `sanitizeModelId` validation (rejecting path traversal, query/fragment injection, whitespace), dynamic `listModels` ranked Flash-Lite → Flash → other (never auto-selected!), structured JSON output validated by Zod (`responseMimeType: "application/json"`, `responseSchema`), `<source_text>`/`<context>` prompt-injection data delimiters, no search/code-execution tools, timeout & cancellation, 1 transient retry for 5xx/network, immediate failure on HTTP `401`/`403`/`429` (no retry, no model rotation), `usageMetadata.thoughtsTokenCount` tracking, and secret redaction.
- `TranslationProviderRegistry`: Registers providers and checks per-pair capabilities.
- `TranslationOrchestrator`: Routes `built-in` (never calls Gemini), `gemini` (no silent fallback), and `hybrid` (Gemini first when consented + key present; explicit transparent fallback to Built-in for `translate` only). Enforces privacy-aware caching: revoked consent or removed Gemini credentials block cached Gemini results. Partial bilingual results (`partialErrors`) are not cached.
- `TranslationCache`: Schema/provider/model/operation/targets/context-aware keys, TTL expiry, bounded LRU/FIFO eviction, pluggable memory or Dexie v3 store (`translationCache`).
- `QuotaManager`: Serialized async mutex + synchronous `activeCount` reservation to prevent concurrent quota races. Enforces daily cap, max input characters, max concurrency, and cooldown. Persists local counters (including `reportedThoughtsTokens`) in Dexie v3 (`translationUsage`), separating local estimated tokens from provider-reported `usageMetadata`.
- `RequestDeduplicator`: Coalesces concurrent identical requests while isolating per-caller `AbortSignal` cancellation; aborts underlying execution only when all subscribers cancel.

## 2. Final Execution Contexts (Manifest V3 — Chrome Web Store Compliant)

Phase 2.1 removed `offscreen` permission and `chrome.offscreen.Reason.DOM_PARSER` misuse.

- **Selection Overlay (`yakou-overlay.content.tsx`):** Runs `ChromeBuiltInProvider` directly on secure origins (`https://`, `localhost`, `127.0.0.1`) inside the user's click gesture (`navigator.userActivation.isActive === true`), preserving real model-download prompts and progress updates. Reads/writes the shared Dexie v3 cache via strictly validated non-secret background RPCs (`GET_CACHED_TRANSLATION` / `STORE_CACHED_TRANSLATION` / `RECORD_BUILTIN_FAILURE`). On non-secure `http://` pages, directs users cleanly to Popup or Options.
- **Extension Popup (`popup.html`) & Options Page (`options.html#translation`):** Secure `chrome-extension://` top-level documents with real user activation for Built-in model download, capability checks, and on-device translation.
- **MV3 Background Service Worker (`background.ts`):** Hosts `TranslationOrchestrator`, `GeminiProvider`, Dexie v3 cache/usage stores, and `chrome.storage.session` (`TRUSTED_CONTEXTS`). Never runs Chrome Built-in Translator and never auto-selects Gemini models. In Hybrid mode, returns `fallbackEligible: true` on non-`CANCELLED` Gemini errors so the document context can transparently execute local `ChromeBuiltInProvider` with `fallbackUsed: true` and `fallbackReason`.
- **Yakou Studio Web (`apps/web`):** Built-in Translator workspace ONLY — intentionally contains **no** Gemini API key entry.

## 3. Client-Side Credential Limitations

- `chrome.storage.session` keeps Gemini keys in memory only for the browser session and restricts access to trusted extension contexts.
- However, any user with DevTools access to their own extension process, or malware running inside the user's OS profile, can inspect active session state. Keys should be revoked promptly if compromised and restricted in Google AI Studio.
- Yakou cannot verify whether a user's API key is on a free or paid billing tier. Users with billing enabled may incur charges.
- Local quota counters are personal guardrails only and are not authoritative Google account quotas.
