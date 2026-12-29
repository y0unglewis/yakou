# Yakou (夜行) — Project Status

Last updated: 2026-12-29  
Branch: `feat/foundation-dictionary`  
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

## Verified Metrics (Phase 5 HEAD)

- **Build:** 11 / 11 targets passed (9 packages + `apps/extension` + `apps/web`).
- **Typecheck:** 11 / 11 targets passed (`strict`, `noUncheckedIndexedAccess`, `noImplicitOverride`, `verbatimModuleSyntax`).
- **Lint:** ESLint 0 errors (`apps/*/public/ocr/**` ignored as vendored third-party artifacts).
- **Unit & Integration Tests (Vitest):** 16 / 16 test files, **92 / 92 tests passed** (including real Node Tesseract.js horizontal & vertical fixture recognition).
- **E2E Tests (Playwright):** **10 / 10 tests passed** (8 Phase 1–4 regressions + Manga Studio real browser OCR/tablet/offline + MV3 extension real OCR/CSP `'wasm-unsafe-eval'`/RPC security attacks).
- **Secret Scan:** Passed (`186` files checked, including build artifacts).
- **Unpacked Extension Path:** `C:\Users\LEWIS\.gemini\antigravity\scratch\yakou\apps\extension\.output\chrome-mv3` (**23.86 MB** / `25,019,128 bytes`).
- **Web Dist Size:** **23.63 MB** (`24,779,805 bytes`); `assets/` `0.92 MB` (`index.js` `138.72 kB` / `38.26 kB` gzip; `MangaWorkspace` `34.79 kB` / `12.60 kB` gzip; `vendor-tesseract` `15.90 kB` / `6.87 kB` gzip; `epub.worker` `170.37 kB`).
- **24-Sample Synthetic Real OCR Benchmark (`tesseract.js@7.0.0`, `4.0.0_best_int`):**
  - Assets: `15.14 MB` (`worker.min.js` + 3 LSTM `.wasm.js` cores + `jpn` + `jpn_vert` + licenses)
  - Init time: `jpn` `3281.5 ms`, `jpn_vert` `3652.2 ms`
  - Memory RSS: start `116.7 MB`, peak `243.2 MB` (Node benchmark holding 2 workers simultaneously; runtime app enforces max 1 active worker)
  - Overall CER: raw `0.69%` → preprocessed `0.76%`
  - Horizontal (`n=18`): raw `0.93%` → preprocessed `0.46%`
  - Vertical (`n=6`): raw `0.00%` → preprocessed `1.67%`
  - Avg latency: raw `593.4 ms` → preprocessed `467.0 ms`
  - Low-contrast (`n=3`): `0.00%` raw and `0.00%` preprocessed after midpoint-centered contrast fix (previously `59.26%` with fixed midpoint `128`).

## Known Limitations & Planned Next Steps

- **OCR:** Synthetic font benchmark does not guarantee identical CER on stylized manga fonts, hand-lettering, screentones, or dense furigana. Automatic speech-bubble detection is intentionally not implemented (manual region drawing + ordering).
- **Extension Screenshot OCR:** Interactive pointer-drag `captureVisibleTab` across real desktop monitors/zoom levels was audited and security-tested via RPC guards; live drag-crop smoke testing should still be performed manually in Chrome Developer Mode.
- **Native APKG / AnkiConnect:** Deferred (planned for Phase 6) — 13-field Anki TSV/CSV remains the verified interoperability path.
- **Gemini BYOK:** Extension-only (`apps/web` intentionally excludes Gemini keys and Gemini Vision). Real Gemini API calls require a user-owned key.
