# Security Architecture

## Manifest V3 Controls (Implemented)

- **Minimal permissions**: `storage`, `activeTab`, `scripting`. Host access (`http://*/*`, `https://*/*`) is strictly in `optional_host_permissions` — never mandatory `<all_urls>`.
- **User-initiated activation**: Content script (`yakou-overlay.content.ts`) uses `registration: 'runtime'` and injects only when the user clicks "Bật Yakou trên trang này" or explicitly grants origin permission.
- **UI isolation**: Overlay mounts inside an open Shadow DOM root with bundled `@yakou/ui` CSS.
- **Strict message validation**: `background.ts` verifies `sender.id === chrome.runtime.id` and validates every payload against `RuntimeMessageSchema` (Zod discriminated union with strict keys and bounded lengths). No arbitrary cross-origin fetch proxy exists.
- **No unsafe HTML or remote code**: ESLint blocks `eval`, `new Function`, `innerHTML`, `outerHTML`, and `dangerouslySetInnerHTML`. CSP is `script-src 'self'; object-src 'self';`.
- **Untrusted URL defense**: Export/import and rendered source links allow only `http://` and `https://` (`isSafeHttpUrl`). `javascript:` and `data:` URIs are rejected and rendered as plain text.
- **Sensitive input guard**: Text selection ignores `input` (`password`, `email`, `tel`, `number`, `hidden`, sensitive `autocomplete`), `textarea`, `contenteditable`, and Yakou's own host element.
- **Export safety**: JSON exports explicitly omit settings and reject any payload containing secret-like keys (`apiKey`, `geminiKey`, `secret`, `token`, `credentials`, `password`).

## Phase 2 Gemini BYOK Policy (Design Contract)

- Never embed developer API keys.
- Never expose user API keys to content scripts or webpages.
- Never store API keys in `chrome.storage.sync`, logs, exports, or backups.
- Prefer `chrome.storage.session`; optional persistent storage must use passphrase-based client-side encryption with explicit explanation of client-side storage limits.
- Require explicit user consent before transmitting selected page text to official Gemini HTTPS endpoints.
- Enforce throttling, deduplication, user-defined quota limits, and no automatic paid fallback.
- Never claim a Gemini key belongs to the Free Tier without verification.
