# Yakou (夜行) — Project Status

Last updated: 2026-12-29  
Branch: `feat/foundation-dictionary`  
Draft PR: https://github.com/y0unglewis/yakou/pull/1 (base: `develop`, **do not merge without explicit approval**)  
Distribution status: Proprietary (`UNLICENSED`), local Developer Mode testing only (not published to Chrome Web Store).

## Completed Phases

| Phase | Summary | Status |
| --- | --- | --- |
| Phase 0 | TypeScript `pnpm` monorepo, strict `tsc`, ESLint security rules, Prettier, Vitest, Playwright, CI, MV3 extension & Vite PWA shells | Complete |
| Phase 1 & 1.1 | Local gzipped v2 dictionary (`128` vocab / `16` kanji shards + `128 KiB` Bloom filter), `2,299` Vi entries, `11,186 / 13,108` Sino-Vi kanji, Shadow DOM lookup, JSON v1 import/export | Complete |
| Phase 2 & 2.1 | `@yakou/translation-engine`, Chrome Built-in Translator (document context, zero `offscreen`), Gemini BYOK (session-only, `TRUSTED_CONTEXTS`), strict sender validation, concurrent quota mutex, privacy-aware cache | Complete |
| Phase 3 | `@yakou/srs-engine` (`ts-fsrs` v5.4.2, MIT), Dexie v4, 7 independent card types, Yakou Learn, Undo, 13-field Anki TSV/CSV interop (APKG deferred) | Complete |
| Phase 4 | `@yakou/reader-engine`, Dexie v5, paste/TXT/DRM-free EPUB3+2/transfer, 5 reading modes, adaptive furigana, Midnight/Ivory/Sepia, horizontal & `vertical-rl` tategaki, multi-sentence mining, active timer, lazy chunks | Complete |
| Phase 5 | `@yakou/ocr-engine` (`tesseract.js` v7.0.0 + `jpn`/`jpn_vert` `4.0.0_best_int`), SHA-256 local asset sync (`15.14 MB`), MV3 Screenshot OCR, lazy Manga Studio, Dexie v6 `ocrAttachments`, off-main-thread EPUB Web Worker, SW `yakou-ocr-v1` | Complete |
| Phase 5.1 | Clean-checkout CI fix (`--emitDeclarationOnly`), manga OCR presets (`manga-vertical`, `manga-horizontal`, `small-text`, `white-on-dark`), 3×3 median denoise, integral-image adaptive thresholding, quiet-zone padding, explicit retry preset flow, PSM-auto reset on orientation change, 32-sample synthetic benchmark, JA/ZH-Hans/ZH-Hant/ambiguous-Han language detection, compact expandable `DictionaryResultView` | Complete |
| Phase 5.2 | Extension-only `GeminiVisionOcrProvider` (BYOK, separate `externalImageConsent`, zero fabricated AI confidence scores, trusted-only `VISION_OCR_REGIONS`/`CANCEL_VISION_OCR` RPCs), numbered image batching (`image-batcher.ts`, RTL reading order, zero truncation, partial-batch selective retry), Dexie v7 settings migration, `TextRegionDetector` / `ManualRegionDetector` contract & Phase 5.3 design docs | Complete |
| Phase 5.3 | Vision correctness fixes (incomplete response `missingRegionIds`, HTTP 429/quota early stop, cross-sheet dedupe, stable reading order, approx token heuristic, stale translation clear, `userEdited` preservation), pure Canvas `CanvasRegionDetector` (`97.7%` F1 / `28.7 ms` on 21 synthetic bubbles), multi-region Local/Vision/Hybrid recognition, interactive `Immersion`/`Bilingual`/`Translation` overlays in Manga Studio & on-demand Shadow DOM web overlay (`yakou-manga-overlay.content.tsx`), full-page benchmark & E2E tests | Complete |
| Phase 5.3.1 | Document-bound overlay alignment (`OcrCaptureGeometry`, `WeakRef` anchor tracking, exact URL + per-load `documentId`, SPA `pushState` cleanup, zoom/DPR/src invalidation + `Bảng kết quả` fallback, optional host permission prompt on explicit click), missing-only Vision retry + fingerprint invalidation + in-flight 429 accounting (`apiRequestCount` / `logicalBatchCount`), transitive mixed Y-band + RTL column order (`92.9%`), visible 24-region cap (`CanvasDetectionReport`), single-decode `ImageBitmap` cropping + dark-bubble auto-inversion, rotated preview blob alignment, 20-page sequential Chromium memory benchmark & manual acceptance checklist | Complete |

## Verified Metrics (Phase 5.3.1)

- **Clean-checkout Typecheck:** 11 / 11 targets passed (GitHub Actions CI green since `1d955b8`).
- **Build:** 11 / 11 targets passed (9 packages + `apps/extension` `25,442,608 bytes` / `24.26 MiB` + `apps/web` `24,812,704 bytes` / `23.66 MiB`).
- **Key Extension Outputs:** `background.js` `281.67 kB`, `yakou-overlay.js` `388.78 kB`, `yakou-manga-overlay.js` `355.72 kB`, `yakou-cropper.js` `20.8 kB`, `ocr/` `15.14 MiB`, `dictionary/` `7.55 MiB`.
- **Web Lazy Chunk:** `MangaWorkspace` `58.26 kB` (`20.16 kB` gzip).
- **Lint:** ESLint 0 errors.
- **Unit & Integration Tests (Vitest):** 18 / 18 test files, **122 / 122 tests passed** (includes real Node Tesseract.js horizontal & vertical fixture recognition, missing-only Vision retry, retry fingerprint invalidation, concurrent 429 in-flight accounting, mixed RTL band order, truncation metadata & polarity, normalized rotation, and strict `PUSH_MANGA_OVERLAY_TO_TAB` schema tests).
- **E2E Tests (Playwright):** **12 / 12 tests passed** (`40.4s` — includes Phase 1–4 regressions, real browser Manga Studio OCR/tablet/offline, Phase 5.3 multi-bubble auto-detect/batch OCR/overlay modes/hide-reveal/lookup/90° rotation, MV3 production manifest RPC attacks & CSP `'wasm-unsafe-eval'`, and authorized localhost test copy verifying same-origin `/ch2` vs `/ch1` rejection, stale `documentId` rejection, dynamic scroll tracking `y=340→140`, and SPA `pushState` auto-cleanup).
- **Secret Scan:** Passed (`220` files checked, including build artifacts).
- **Unpacked Extension Path:** `C:\Users\LEWIS\.gemini\antigravity\scratch\yakou\apps\extension\.output\chrome-mv3` (`25,442,608 bytes`).
- **Manual Acceptance Checklist:** [MANUAL_ACCEPTANCE_CHECKLIST.md](MANUAL_ACCEPTANCE_CHECKLIST.md).
- **Phase 5.3.1 Full-Page Synthetic Manga Benchmark (`scripts/benchmark-manga-fullpage.mjs`, 6 pages / 21 regions):**
  - Detection `low`: P `95.5%` / R `100.0%` / F1 `97.7%` / RTL order `92.9%` / `97.6 ms`
  - Detection `medium` (default): P `95.5%` / R `100.0%` / F1 `97.7%` / RTL order `92.9%` / `60.3 ms`
  - Detection `high`: P `65.6%` / R `100.0%` / F1 `79.3%` / RTL order `92.9%` / `58.4 ms`
  - OCR CER: `original` `6.71%` (`234.9 ms`) vs 2× preprocessed `8.00%` (`268.8 ms`) — **18/18 white bubbles `0.00%` raw**; 3 dark bubbles improved sharply with inversion (`45.5% → 9.1%`, `40.0% → 0.0%`, `55.6% → 0.0%`)
  - JPEG batching (`q=0.86`): 1 region → `1` sheet (`5.8 KB`, ~`452` tok) | 4 → `1` (`24.7 KB`, ~`494`) | 8 → `2` (`52.1 KB`, ~`988`) | 14 → `3` (`95.4 KB`, ~`1510`)
  - Overlay placement: `21 / 21` adjacent non-overlapping (`100.0%`), `0` `panel-fallback`
  - Peak Node RSS: `1337.6 MB` (benchmark-only holding 6 RGBA pages + 2 workers simultaneously)
- **Phase 5.3.1 Sequential 20-Page Browser Memory Benchmark (`scripts/benchmark-manga-memory.mjs`, real Chromium CDP):**
  - Desktop `1280×800`: cold `1616.7 ms` (det `793.0 ms`), warm mean `1037.4 ms` (det `392.1 ms`), peak JS heap `6.16 MB`, retained post-GC `5.45 → 5.96 → 6.16 MB` (delta **`+0.71 MB`**), max `<canvas>` = `0`, overflow = `0 / 20`
  - Tablet `768×1024`: cold `482.4 ms` (det `161.2 ms`), warm mean `346.7 ms` (det `120.3 ms`), peak JS heap `6.21 MB`, retained post-GC `5.52 → 6.06 → 6.21 MB` (delta **`+0.69 MB`**), max `<canvas>` = `0`, overflow = `0 / 20`

## Remaining Limitations

- Live Gemini Vision API calls remain **unverified** (requires an authorized user-owned API key; all automated tests use strict mocked HTTP responses).
- `JSHeapUsedSize` tracks V8 heap only; Tesseract.js WASM linear memory runs outside V8 heap inside the single dedicated worker.
- Real-world stylized manga fonts, hand-lettering, overlapping SFX, and dense screentones can reduce Canvas region detector precision/recall and Tesseract confidence; manual region adjustment, preset retry, and opt-in Hybrid Vision remain available.
- Native APKG export and AnkiConnect remain deferred to Phase 6.
