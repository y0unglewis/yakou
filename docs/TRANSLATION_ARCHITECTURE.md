# Phase 2 Translation Architecture (Design Specification)

Status: **Planned (not implemented in Phase 1.1).** All dictionary lookup, morphological analysis, furigana, Sino-Vietnamese readings, and vocabulary storage remain 100% functional without any translation provider.

## 1. Execution Principle

Yakou distinguishes two separate user actions:
1. **Local dictionary lookup** (instant, offline, zero network).
2. **Contextual translation** (explicitly user-initiated, Phase 2).

TypeScript provider contracts live in [translation.ts](../packages/shared-types/src/translation.ts).

## 2. Interchangeable Providers

### A. Built-in Mode (Chrome Built-in Translator API)
- **Runtime capability detection:** Check `'Translator' in self` (and feature-detect legacy `self.ai?.translator` only if needed), calling `Translator.availability({ sourceLanguage: 'ja', targetLanguage })` for each pair (`ja → en` and `ja → vi`).
- **Expected states:** `'available'`, `'downloadable'` (model download triggered only on explicit user click), `'unavailable-browser'`, `'unavailable-language-pair'`.
- **Execution context:** Prefer trusted extension popup/options/offscreen document; never assume availability in all Chrome versions, OSes, or Vietnamese language pairs.
- **No API key required;** on-device processing only.

### B. Gemini Mode (Official Gemini API — Bring Your Own Key)
- **Endpoint:** Official HTTPS endpoints only (`https://generativelanguage.googleapis.com/...`). Never use unofficial wrappers, scraping, or quota bypasses.
- **Models:** User-selectable supported models; never claim a user's key is Free Tier without explicit verification.
- **Credential storage:**
  - Never embed developer API keys in source or builds.
  - Never expose user keys to content scripts or webpages.
  - Never write keys to `chrome.storage.sync`, logs, exports, or backups.
  - Default: **session-only** (`chrome.storage.session`, memory cleared on browser close).
  - Optional persistent mode: passphrase-encrypted local storage (`Web Crypto` PBKDF2 + AES-GCM) with clear disclosure of client-side threat-model limits.
- **Consent:** Explicit confirmation before transmitting selected webpage text externally. Show destination provider and character count.

### C. Hybrid Mode
1. Check local dictionary and local IndexedDB translation cache first.
2. Invoke Gemini BYOK for contextual translation / optional grammar notes only when user explicitly triggers it and has consented.
3. Fall back to Chrome Built-in Translator only when explicitly configured by the user (never silent fallback to another external/paid API).
4. On unavailable pair, offline status, rate limit, or error: preserve local dictionary results and display an honest status message.

## 3. Caching, Quotas & Throttling

Defaults defined in `DEFAULT_TRANSLATION_QUOTA` and `DEFAULT_TRANSLATION_CACHE_POLICY`:
- **Local cache:** IndexedDB keyed by `(providerId, modelName, targetLanguage, normalizedText, contextHash)`, bounded (`maxEntries: 500`, `ttlDays: 30`), never includes credentials.
- **Throttling:** Request deduplication, cooldown (`cooldownMs: 1200`), hard per-request character limit (`maxCharactersPerRequest: 600`), and user-configurable daily request cap (`maxRequestsPerDay: 50`).
- **Zero recurring cost:** No backend proxy, no shared developer keys, and no automatic upgrades to paid services.
