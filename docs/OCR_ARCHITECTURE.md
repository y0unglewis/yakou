# OCR Architecture (Phase 5 – 5.3.1)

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
- Connected-component bubble grouping and right-to-left vertical column reading order (`packages/ocr-engine/src/canvas-region-detector.ts`).
- Bubble-adjacent non-overlapping overlay slot placement (`packages/ocr-engine/src/overlay-layout.ts`).

Yakou does **not** port Tamkun's Windows/Python application, Groq/OpenRouter integrations, or automatic desktop capture loops.

## Local OCR Pipeline & Presets (`packages/ocr-engine/src/preprocess.ts`)

- Presets: **`original` (Phase 5.3 default — quiet-zone white padding without aggressive filtering)**, `default`, `manga-vertical` (2× upscale, 20 px white quiet-zone padding, 3×3 median denoise, PSM `5`), `manga-horizontal` (2× upscale, 18 px padding, denoise, PSM `6`), `small-text` (2× upscale, adaptive integral-image thresholding radius `23`/offset `18`, denoise, padding), and `white-on-dark` (invert, 2× upscale, padding).
- Benchmark validation (`scripts/benchmark-manga-fullpage.mjs`): clean white bubbles hit **0.00% CER (18/18)** with `original`, whereas aggressive 2× preprocessing regressed 2 vertical bubbles (`p2_r4`: `88.89%`, `p4_r3`: `70.00%`). Dark bubbles improved dramatically with inversion (`45.5% → 9.1%`, `40.0% → 0.0%`, `55.6% → 0.0%`).
- Original cropped images are **never mutated**; raw transcription and user-edited transcription are stored separately. Editing text clears stale translations and sets `userEdited`, protecting manual corrections during batch OCR retries.
- Explicit Retry button cycles `RETRY_PRESET_STEPS` on the preserved original crop.
- Runtime enforces at most **1 active Tesseract worker** at a time (switching `jpn` ↔ `jpn_vert` terminates the previous worker first).

## Local Automatic Text-Region Detection (`packages/ocr-engine/src/canvas-region-detector.ts`)

- Pure Canvas RGBA integral-image polarity-aware connected-component detector (`CanvasRegionDetector`, zero OpenCV.js / ONNX bloat).
- Supports white (`dark-on-light`) and dark (`light-on-dark`) speech bubbles, vertical and horizontal Japanese text, region merging, deduplication, transitive Y-band + RTL column reading order sorting (`92.9%` pairwise accuracy), adjustable sensitivity (`low` / `medium` / `high`), and explicit truncation metadata (`CanvasDetectionReport`: `totalDetectedCount`, `returnedCount`, `maxRegions`, `truncated`, `omittedCount`) with a visible warning and **"Quét lại tối đa 48 vùng"** action.
- Single-decode `ImageBitmap` processing (`createDecodedOcrBitmap` + `extractAndPreprocessRegionFromBitmap`) avoids repeated full-page decodes and automatically inverts dark bubbles on the `original` preset without disturbing white bubbles. All temporary canvases are shrunk via `releaseCanvas()` in `finally`.
- Manual region creation, resizing, rotation (`renderRotatedPreviewBlob` + `rotateNormalizedRect`), deletion, and reordering remain available as a permanent fallback.

## Numbered Image Batching & Vision Correctness (`packages/ocr-engine/src/image-batcher.ts`)

- Single region: sent directly (`isSingleDirect: true`) with no unnecessary grid border overhead.
- Multiple regions: sorted in transitive Y-band + RTL vertical or LTR horizontal reading order, packed into bounded `≤ 768×768` JPEG sheets (`quality: 0.86`, max `8` regions/sheet) with `[1]`, `[2]` header badges and exact `localIndex ↔ regionId` mapping.
- **Zero truncation & cross-sheet uniqueness:** `validateVisionRequestSheets()` rejects duplicate `sheetIndex` and cross-sheet duplicate `regionId` values before sending.
- **Incomplete response handling:** `verifySheetRegionMapping()` rejects unknown/hallucinated and duplicate `regionId` values, preserves valid items from incomplete responses, and explicitly reports `missingRegionIds`.
- **Missing-only selective retry & invalidation:** `computePendingRetryRegionIds()` rebuilds retry sheets strictly from missing/failed/unsent region IDs (never resending succeeded or `userEdited` regions). `buildVisionRetryFingerprint()` invalidates outdated retry state whenever source image, rotation, operation, region crop, orientation, or selection changes.
- **Quota/429 early stop & in-flight accounting:** `executeBatchedVisionOcr()` halts scheduling queued sheets immediately on HTTP 429 or exhausted quota, separating `logicalBatchCount`, `apiRequestCount`, `inFlightAtRateLimitCount`, and `queuedSkippedCount`, while preserving valid responses from already in-flight requests.
- **Deterministic reading order:** results are sorted back to global submission reading order regardless of concurrent completion order.
- **Approximate token estimates:** `estimateVisionSheetInputTokens()` uses a `768×768` tile heuristic (`~258` tokens/tile + prompt overhead), explicitly labeled approximate — prefer provider-reported `usageMetadata` when live tests are run.
- **No full-screenshot fallback:** retries resend only missing/failed/unsent regions.

## Interactive Overlays (Phase 5.3 & 5.3.1)

- **Yakou Manga Studio (`apps/web/src/MangaWorkspace.tsx`):** Computes non-overlapping bubble-adjacent cards via `computeAdjacentOverlayPlacements()`, with `Immersion`, `Bilingual`, and `Translation` modes, hide/show all, per-region reveal original, clickable Japanese text → local dictionary lookup, real rotated preview rendering (`renderRotatedPreviewBlob` + `rotateNormalizedRect`), and accessible `panel-fallback` section when crowded.
- **Extension On-Page Overlay (`apps/extension/entrypoints/yakou-manga-overlay.content.tsx`):** On-demand Shadow DOM overlay (`registration: 'runtime'`, `matches: []`) pushed strictly from trusted extension pages via `PUSH_MANGA_OVERLAY_TO_TAB` with exact `expectedOrigin`, `expectedUrl`, per-load `expectedDocumentId`, and `captureGeometry` verification. Tracks live anchor `<img>`/`<canvas>` bounding rects (`WeakRef` map in isolated world) or document-scroll coordinates; hides on-image cards and shows accessible **Bảng kết quả** fallback + recapture notice when anchor mutates/disconnects or zoom/DPR/width drifts; auto-cleans on `pagehide`, `popstate`, `hashchange`, SPA `pushState` URL drift, or Escape.

## Separate Image Consent & Security (`packages/ocr-engine/src/gemini-vision-provider.ts`)

- `settings.ocr.externalImageConsent` defaults to `false` and is **strictly separate** from `settings.translation.externalAiConsent`.
- `VISION_OCR_REGIONS`, `CANCEL_VISION_OCR`, `PUSH_MANGA_OVERLAY_TO_TAB`, and `CLEAR_MANGA_OVERLAY` are listed in `TRUSTED_ONLY_MESSAGE_TYPES` (blocked from content scripts, subframes, and webpages).
- Prompts wrap image text strictly as untrusted data, never instructions.
- Gemini Vision **never fabricates numerical confidence scores**; uncertainty is represented via `uncertain: boolean` + `uncertaintyReason?: string`.
- Backward-compatible `OcrProvenance` schema accepts both Phase 5 numeric Tesseract confidence (`0–100`) and Phase 5.2 Vision provenance (`confidence: null`).
