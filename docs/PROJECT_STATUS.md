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

## Verified Metrics (Phase 5.1 & 5.2)

- **Clean-checkout Typecheck:** 11 / 11 targets passed (GitHub Actions CI green since `1d955b8`).
- **Build:** 11 / 11 targets passed (9 packages + `apps/extension` `23.90 MB` + `apps/web` `23.64 MB`).
- **Lint:** ESLint 0 errors.
- **Unit & Integration Tests (Vitest):** 17 / 17 test files, **106 / 106 tests passed** (includes real Node Tesseract.js horizontal & vertical fixture recognition + Vision security/batching/consent tests).
- **E2E Tests (Playwright):** **10 / 10 tests passed** (8 Phase 1–4 regressions + Manga Studio real browser OCR/tablet/offline + MV3 extension real `options.html#ocr` OCR, CSP `'wasm-unsafe-eval'`, screenshot RPC attacks & `VISION_OCR_REGIONS` Local-mode rejection).
- **Secret Scan:** Passed (`211` files checked, including build artifacts).
- **Unpacked Extension Path:** `C:\Users\LEWIS\.gemini\antigravity\scratch\yakou\apps\extension\.output\chrome-mv3` (`25,060,939 bytes`).
- **32-Sample Real Synthetic OCR Benchmark (`tesseract.js@7.0.0`, `4.0.0_best_int`):**
  - Assets: `15.14 MB` | Init: `jpn` `752.7 ms`, `jpn_vert` `510.2 ms`
  - Cold recognize: `jpn` `241.5 ms`, `jpn_vert` `162.8 ms`
  - RSS (2 simultaneous benchmark workers): start `109.7 MB`, peak `249.1 MB`
  - Overall CER: raw `0.52%` → preprocessed `1.96%` (avg `246.4 ms` raw / `220.2 ms` prep)
  - `manga_vertical_rtl` (incl. `人はみな誰にも見せぬ自分を持っている`), `manga_tight_crop`, `manga_vertical_ruby`: **0.00%** raw and **0.00%** preprocessed
  - `manga_screentone`: `0.00%` raw vs `22.22%` preprocessed (adaptive threshold tuned from radius `11`/offset `10` at `66.67%` down to radius `23`/offset `18` at `22.22%`)

## Remaining Limitations

- Live Gemini Vision API calls remain **unverified** (requires an authorized user-owned API key; all automated tests use strict mocked HTTP responses).
- Real-world stylized manga fonts, hand-lettering, and dense screentones can still produce lower Tesseract confidence than synthetic font fixtures; keep raw/edited text separate and retry with alternate presets or opt-in Hybrid Vision.
- Automatic speech-bubble detection and bubble-adjacent on-page translation overlays are intentionally deferred to **Phase 5.3** (`ManualRegionDetector` is the active default).
- Native APKG export and AnkiConnect remain deferred to Phase 6.
