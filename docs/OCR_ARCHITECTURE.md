# OCR Architecture (Phase 5 – 5.2)

## Overview

Yakou supports three user-selectable OCR provider modes inside the Chrome extension (`apps/extension`):

1. **`local` (default, offline):** Local `tesseract.js` v7.0.0 (`4.0.0_best_int` `jpn` + `jpn_vert`) bundled with SHA-256 verification (`scripts/sync-ocr-assets.mjs`). Zero network calls.
2. **`gemini-vision` (BYOK, extension-only):** Official Gemini Developer API (`https://generativelanguage.googleapis.com/v1beta/models/<model>:generateContent`) using the user's session-only API key (`chrome.storage.session`, `TRUSTED_CONTEXTS`).
3. **`hybrid`:** Local Tesseract.js first; explicit user-confirmed retry with Gemini Vision only when `externalImageConsent === true`.

**Yakou Web Studio (`apps/web`)** stays strictly **Local OCR only** + **Chrome Built-in Translator only**. It contains zero Gemini API key entry and zero Gemini Vision uploads.

## Reference Attribution

Concepts adapted from [Tamkun](https://github.com/congtam88/Tamkun) (Copyright © `congtam88`, **MIT License**):

- Session language locking (`SessionLanguageTracker` in `packages/japanese-engine/src/language-detect.ts`).
- Bounded numbered image-grid packing and parallel sheet execution (`packages/ocr-engine/src/image-batcher.ts`).
- Right-to-left vertical column reading order instructions for Japanese manga.

Yakou does **not** port Tamkun's Windows/Python application, Groq/OpenRouter integrations, or automatic desktop capture loops.

## Local OCR Pipeline & Presets (`packages/ocr-engine/src/preprocess.ts`)

- Presets: `default`, `manga-vertical` (2× upscale, 20 px white quiet-zone padding, 3×3 median denoise, PSM `5`), `manga-horizontal` (2× upscale, 18 px padding, denoise, PSM `6`), `small-text` (2× upscale, adaptive integral-image thresholding radius `23`/offset `18`, denoise, padding), and `white-on-dark` (invert, 2× upscale, padding).
- Original cropped images are **never mutated**; raw transcription and user-edited transcription are stored separately.
- Explicit Retry button cycles `RETRY_PRESET_STEPS` on the preserved original crop.
- Runtime enforces at most **1 active Tesseract worker** at a time (switching `jpn` ↔ `jpn_vert` terminates the previous worker first).

## Numbered Image Batching (`packages/ocr-engine/src/image-batcher.ts`)

- Single region: sent directly (`isSingleDirect: true`) with no unnecessary grid border overhead.
- Multiple regions: sorted in RTL vertical or LTR horizontal reading order, packed into bounded `≤ 768×768` JPEG sheets (`quality: 0.86`, max `8` regions/sheet) with red `[1]`, `[2]` header badges and exact `localIndex ↔ regionId` mapping.
- **Zero truncation:** creates as many sheets as required so no submitted region is ever silently dropped.
- **Strict verification:** `verifySheetRegionMapping()` rejects unknown/hallucinated and duplicate `regionId` values.
- **Partial-failure recovery:** tracks `completedSheetIndices` vs `failedSheetIndices`; retries resend **only** failed sheets and **never** fall back to uploading the full screenshot.
- **Note on tokens:** Batching reduces HTTP request count and round-trip latency, **not** necessarily total input tokens (high-resolution sheets may still be tiled by the Vision model). Track actual `usageMetadata` when running authorized live tests.

## Separate Image Consent & Security (`packages/ocr-engine/src/gemini-vision-provider.ts`)

- `settings.ocr.externalImageConsent` defaults to `false` and is **strictly separate** from `settings.translation.externalAiConsent`.
- `VISION_OCR_REGIONS` and `CANCEL_VISION_OCR` are listed in `TRUSTED_ONLY_MESSAGE_TYPES` (blocked from content scripts, subframes, and webpages).
- Prompts wrap image text strictly as untrusted data, never instructions.
- Gemini Vision **never fabricates numerical confidence scores**; uncertainty is represented via `uncertain: boolean` + `uncertaintyReason?: string`.
- Backward-compatible `OcrProvenance` schema accepts both Phase 5 numeric Tesseract confidence (`0–100`) and Phase 5.2 Vision provenance (`confidence: null`).
