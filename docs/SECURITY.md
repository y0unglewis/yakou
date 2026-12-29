# Security Architecture

## Manifest V3 Controls (Implemented)

- **Minimal permissions**: `storage`, `activeTab`, `scripting` (zero `offscreen` permission — removed in Phase 2.1). Host access (`http://*/*`, `https://*/*`, `https://generativelanguage.googleapis.com/*`) is strictly in `optional_host_permissions` — never mandatory `<all_urls>`.
- **User-initiated activation**: Content script (`yakou-overlay.content.ts`) uses `registration: 'runtime'` and injects only when the user clicks "Bật Yakou trên trang này" or explicitly grants origin permission.
- **UI isolation**: Overlay mounts inside an open Shadow DOM root with bundled `@yakou/ui` CSS.
- **Strict sender & message validation**:
  - `validateExtensionRuntimeSender(sender, chrome.runtime.id)` verifies `sender.id` and restricts `sender.url` protocol to `http:`, `https:`, or `chrome-extension:`.
  - `validateTrustedExtensionSender(sender, chrome.runtime.id)` enforces exact `sender.id`, exact `chrome-extension:` protocol, exact `hostname`/`host` match (empty port/username/password), exact `sender.origin` match when present, strict pathname allowlist (`['/options.html', '/popup.html']`), and top-level frame (`frameId === 0 || frameId === undefined`). Never relies on URL prefix matching or `sender.tab` alone.
  - Every payload is validated against `RuntimeMessageSchema` (Zod discriminated union with strict keys and bounded lengths). No arbitrary cross-origin fetch proxy exists.
- **No unsafe HTML or remote code**: ESLint blocks `eval`, `new Function`, `innerHTML`, `outerHTML`, and `dangerouslySetInnerHTML`. CSP is `script-src 'self' 'wasm-unsafe-eval'; object-src 'self';` (minimum policy required for bundled Tesseract.js WebAssembly OCR — no general `unsafe-eval` or remote scripts).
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

## Phase 5 Local OCR & Screenshot Capture Controls (Implemented)

- **Zero remote executable OCR code**: `worker.min.js`, LSTM `.wasm.js` cores, and `jpn`/`jpn_vert` traineddata files are synced reproducibly from lockfile-pinned npm packages (`scripts/sync-ocr-assets.mjs`) into local `public/ocr/` directories with SHA-256 checksums verified via `ocr-manifest.json` before worker initialization.
- **No `tesseract.js` postinstall execution**: `pnpm-workspace.yaml` explicitly sets `tesseract.js: false` under `allowBuilds`.
- **Screenshot authorization & anti-replay**: `START_SCREENSHOT_OCR` and `CONSUME_PENDING_OCR_CROP` are restricted to trusted extension pages via `TRUSTED_ONLY_MESSAGE_TYPES`. `COMPLETE_SCREENSHOT_OCR` requires a single-use CSPRNG `captureToken` (delivered strictly inside the content script's isolated world and immediately deleted), matching `sender.tab.id`, matching active tab origin, and a 120s TTL; cancels automatically on Escape, `pagehide`, `visibilitychange`, tab close, or navigation.
- **Restricted page blocking**: Blocks `chrome://`, `edge://`, `about:`, `file://`, `chrome-extension://`, and Chrome Web Store / Edge Add-ons hosts.
- **No full screenshot retention**: The full visible-tab bitmap is cropped locally via `OffscreenCanvas` and immediately closed/discarded; cropped handoff data in `chrome.storage.session` (`TRUSTED_CONTEXTS`) is read-once and immediately deleted.
- **Image import safety**: `validateImageBuffer()` verifies PNG/JPEG/WebP magic bytes and header dimensions (`<= 20 MB`, `<= 12,000 px`, `<= 40 MP`) before decoding. Preprocessing caps outputs at `8 MP` / `4096 px`.
- **Optional local image attachments**: Default OFF; explicit user consent required; capped at `512 KB`, stored locally in Dexie `ocrAttachments`, deletable independently or cascaded on vocabulary deletion, and never included in credential/TSV exports.
- **No Gemini Vision**: Zero image uploads to external AI services; `apps/web` has no Gemini API key input.
- **EPUB off-main-thread isolation**: `apps/web/src/workers/epub.worker.ts` executes `parseEpubArchive` off the main UI thread with transferable `ArrayBuffer` and a hard 30s termination timeout.

## Phase 5.2 – 5.3.1 Gemini Vision & On-Page Overlay Controls (Implemented — Extension Only)

- **Separate image-transfer consent:** `settings.ocr.externalImageConsent` defaults to `false`. Enabling text translation consent (`externalAiConsent`) **does not** authorize image uploads.
- **Trusted-context-only Vision & overlay RPCs:** `VISION_OCR_REGIONS`, `CANCEL_VISION_OCR`, `PUSH_MANGA_OVERLAY_TO_TAB`, and `CLEAR_MANGA_OVERLAY` are in `TRUSTED_ONLY_MESSAGE_TYPES` and rejected from content scripts, subframes, and webpages.
- **Document-bound overlay injection (Phase 5.3.1):** `COMPLETE_SCREENSHOT_OCR` checks exact `currentTab.url === armed.url` (not origin alone) and binds capture metadata (`documentId`, `captureId`, `captureUrl`, scroll/viewport/DPR/zoom, optional `anchorImage`). `PUSH_MANGA_OVERLAY_TO_TAB` requires exact `expectedOrigin`, `expectedUrl`, `expectedDocumentId`, and `captureGeometry`, verifies isolated-world `__yakouDocInstanceId` before injection, and rejects stale/same-origin-different-path tabs. Optional host permission is requested strictly on explicit user click inside `options.html#ocr`. Overlays auto-teardown on `pagehide`, `popstate`, `hashchange`, SPA URL changes (`pushState`), or Escape.
- **Local mode hard block:** Background refuses `VISION_OCR_REGIONS` whenever `settings.ocr.mode === 'local'`.
- **Cross-sheet uniqueness, missing-only retry & quota early stop:** `validateVisionRequestSheets()` rejects duplicate `sheetIndex` / cross-sheet duplicate `regionId` values; `computePendingRetryRegionIds()` excludes already-succeeded and user-edited regions; `buildVisionRetryFingerprint()` invalidates outdated retry state; `executeBatchedVisionOcr()` stops scheduling queued sheets immediately on HTTP 429 or exhausted quota while accounting for in-flight requests and separating `apiRequestCount` from `logicalBatchCount`.
- **No full-screenshot fallback:** Partial batch failures never fall back to uploading the full page screenshot; retries resend only missing/failed/unsent regions.
- **Untrusted image prompt framing & ID verification:** Prompts instruct Gemini to treat image text strictly as untrusted data; `verifySheetRegionMapping()` rejects unknown/hallucinated and duplicate `regionId` values and preserves valid regions while flagging `missingRegionIds`.
- **No fabricated AI confidence:** Vision provenance stores `confidence: null` with explicit `uncertain` / `uncertaintyReason` flags.
- **No Groq/OpenRouter:** Only official Gemini Developer API HTTPS endpoints are allowed (`assertOfficialGeminiUrl`).
