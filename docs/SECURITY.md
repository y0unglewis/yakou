# Security Architecture

## Manifest V3 Controls (Implemented)

- **Minimal permissions**: `storage`, `activeTab`, `scripting` (zero `offscreen` permission — removed in Phase 2.1). Host access (`http://*/*`, `https://*/*`, `https://generativelanguage.googleapis.com/*`) is strictly in `optional_host_permissions` — never mandatory `<all_urls>`.
- **User-initiated activation**: Content script (`yakou-overlay.content.ts`) uses `registration: 'runtime'` and injects only when the user clicks "Bật Yakou trên trang này" or explicitly grants origin permission.
- **UI isolation**: Overlay mounts inside an open Shadow DOM root with bundled `@yakou/ui` CSS.
- **Strict sender & message validation**:
  - `validateExtensionRuntimeSender(sender, chrome.runtime.id)` verifies `sender.id` and restricts `sender.url` protocol to `http:`, `https:`, or `chrome-extension:`.
  - `validateTrustedExtensionSender(sender, chrome.runtime.id)` enforces exact `sender.id`, exact `chrome-extension:` protocol, exact `hostname`/`host` match (empty port/username/password), exact `sender.origin` match when present, strict pathname allowlist (`['/options.html', '/popup.html']`), and top-level frame (`frameId === 0 || frameId === undefined`). Never relies on URL prefix matching or `sender.tab` alone.
  - Every payload is validated against `RuntimeMessageSchema` (Zod discriminated union with strict keys and bounded lengths). No arbitrary cross-origin fetch proxy exists.
- **No unsafe HTML or remote code**: ESLint blocks `eval`, `new Function`, `innerHTML`, `outerHTML`, and `dangerouslySetInnerHTML`. CSP is `script-src 'self'; object-src 'self';`.
- **Untrusted URL defense**: Export/import and rendered source links allow only `http://` and `https://` (`isSafeHttpUrl`). `javascript:` and `data:` URIs are rejected and rendered as plain text.
- **Sensitive input guard**: Text selection ignores `input` (`password`, `email`, `tel`, `number`, `hidden`, sensitive `autocomplete`), `textarea`, `contenteditable`, and Yakou's own host element.
- **Export safety**: JSON exports explicitly omit settings, cache, usage, and credentials, and reject any payload containing secret-like keys (`apiKey`, `geminiKey`, `secret`, `token`, `credentials`, `password`).

## Phase 2 & 2.1 Gemini BYOK Controls (Implemented)

- Zero developer-embedded API keys; extension-only (`apps/web` has no Gemini key input).
- Stored strictly in `chrome.storage.session` with `setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })`. Never `localStorage` or `chrome.storage.sync`.
- Content scripts, subframes, forged URL prefixes, and webpage senders are strictly blocked from `SET_GEMINI_KEY`, `CLEAR_GEMINI_KEY`, `GET_GEMINI_KEY_STATUS`, `TEST_GEMINI_CONNECTION`, and `LIST_GEMINI_MODELS`.
- `https://generativelanguage.googleapis.com/*` is requested via `optional_host_permissions` only when the user tests connection.
- `assertOfficialGeminiUrl` and `sanitizeModelId` block arbitrary endpoints and model parameter injection (`..`, `/`, `?`, `#`, whitespace).
- Explicit model selection only — `TranslationSettingsPanel` never auto-selects a model after `TEST_GEMINI_CONNECTION`.
- Privacy-aware cache: revoked `externalAiConsent` or removed Gemini credentials block serving cached Gemini entries.
- `redactSecrets()` strips API keys, `x-goog-api-key` headers, and `?key=` parameters from errors.
- Selected text and optional context are wrapped in `<source_text>`/`<context>` delimiters and require explicit consent toggles before external transmission.
