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

## Verified Metrics (Phase 5.3)

- **Clean-checkout Typecheck:** 11 / 11 targets passed (GitHub Actions CI green since `1d955b8`).
- **Build:** 11 / 11 targets passed (9 packages + `apps/extension` `25,428,542 bytes` / `24.25 MiB` + `apps/web` `24,806,042 bytes` / `23.66 MiB`).
- **Key Extension Outputs:** `background.js` `280.33 kB`, `yakou-overlay.js` `388.23 kB`, `yakou-manga-overlay.js` `351.3 kB`, `yakou-cropper.js` `18.51 kB`, `ocr/` `15.14 MiB`, `dictionary/` `7.55 MiB`.
- **Lint:** ESLint 0 errors.
- **Unit & Integration Tests (Vitest):** 18 / 18 test files, **116 / 116 tests passed** (includes real Node Tesseract.js horizontal & vertical fixture recognition, Vision correctness/security/batching/consent, Canvas region detector & overlay layout tests).
- **E2E Tests (Playwright):** **11 / 11 tests passed** (`41.8s` — includes Phase 1–4 regressions, real browser Manga Studio OCR/tablet/offline, Phase 5.3 2-bubble auto-detect/batch OCR/overlay modes/hide-reveal/lookup, MV3 extension real `options.html#ocr` OCR, CSP `'wasm-unsafe-eval'`, screenshot RPC attacks, `VISION_OCR_REGIONS` Local-mode rejection & `PUSH_MANGA_OVERLAY_TO_TAB` origin-mismatch rejection).
- **Secret Scan:** Passed (`218` files checked, including build artifacts).
- **Unpacked Extension Path:** `C:\Users\LEWIS\.gemini\antigravity\scratch\yakou\apps\extension\.output\chrome-mv3` (`25,428,542 bytes`).
- **Phase 5.3 Full-Page Synthetic Manga Benchmark (`scripts/benchmark-manga-fullpage.mjs`, 6 pages / 21 regions):**
  - Detection `low`: P `95.5%` / R `100.0%` / F1 `97.7%` / RTL order `89.3%` / `42.6 ms`
  - Detection `medium` (default): P `95.5%` / R `100.0%` / F1 `97.7%` / RTL order `89.3%` / `28.7 ms`
  - Detection `high`: P `65.6%` / R `100.0%` / F1 `79.3%` / RTL order `85.7%` / `25.6 ms`
  - OCR CER: `original` `6.71%` (`102.0 ms`) vs 2× preprocessed `8.00%` (`125.9 ms`) — **18/18 white bubbles `0.00%` raw**; 3 dark bubbles improved sharply with inversion (`45.5% → 9.1%`, `40.0% → 0.0%`, `55.6% → 0.0%`)
  - JPEG batching (`q=0.86`): 1 region → `1` sheet (`5.8 KB`, ~`452` tok) | 4 → `1` (`24.7 KB`, ~`494`) | 8 → `2` (`52.1 KB`, ~`988`) | 14 → `3` (`95.4 KB`, ~`1510`)
  - Overlay placement: `21 / 21` adjacent non-overlapping (`100.0%`), `0` `panel-fallback`
  - Peak Node RSS: `1319.2 MB` (benchmark-only holding 6 RGBA pages + 2 workers simultaneously)
- **32-Sample Real Synthetic OCR Benchmark (`tesseract.js@7.0.0`, `4.0.0_best_int`):**
  - Assets: `15.14 MB` | Init: `jpn` `752.7 ms`, `jpn_vert` `510.2 ms`
  - Cold recognize: `jpn` `241.5 ms`, `jpn_vert` `162.8 ms`
  - RSS (2 simultaneous benchmark workers): start `109.7 MB`, peak `249.1 MB`
  - Overall CER: raw `0.52%` → preprocessed `1.96%` (avg `246.4 ms` raw / `220.2 ms` prep)
  - `manga_vertical_rtl` (incl. `人はみな誰にも見せぬ自分を持っている`), `manga_tight_crop`, `manga_vertical_ruby`: **0.00%** raw and **0.00%** preprocessed
  - `manga_screentone`: `0.00%` raw vs `22.22%` preprocessed (adaptive threshold tuned from radius `11`/offset `10` at `66.67%` down to radius `23`/offset `18` at `22.22%`)

## Remaining Limitations

- Live Gemini Vision API calls remain **unverified** (requires an authorized user-owned API key; all automated tests use strict mocked HTTP responses).
- Real-world stylized manga fonts, hand-lettering, overlapping SFX, and dense screentones can reduce Canvas region detector precision/recall and Tesseract confidence; manual region adjustment and preset retry/opt-in Hybrid Vision remain available.
- On-page extension overlay cards use fixed viewport coordinates from the capture moment; scrolling or zooming the underlying webpage after pushing the overlay requires re-opening/adjusting it.
- Native APKG export and AnkiConnect remain deferred to Phase 6.
