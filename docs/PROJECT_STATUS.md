# Project Status

Updated: 2026-12-29 (branch `feat/foundation-dictionary`, Phase 2.1)

## Completed (Phase 0, Phase 1, Phase 1.1, Phase 2 & Phase 2.1)

- **Monorepo & portability:** `scripts/run-workspaces.mjs` enables portable `typecheck` and `build` across Windows and Linux without relying on a global `pnpm.exe` shim.
- **Dictionary v2 packaging & performance:**
  - `128` gzipped vocab shards + `16` gzipped kanji shards + `131,072`-byte Bloom filter (`bloom.bin`).
  - Compiled dictionary size dropped `35.61 MB` -> `7.92 MB` (**-77.8%**).
  - Warm lookup p95 dropped `393.597 ms` -> `32.874 ms` (**-91.6%**, beating `< 100 ms` target).
  - Benchmark bytes read dropped `249.33 MB` -> `4.92 MB` (**-98.0%**); shard reads `559` -> `130` (**-76.7%**); vocab cache hit ratio `35.8%` -> `86.1%`.
- **Vietnamese enrichment pipeline:** Reusable TSV/CSV/JSON loader (`scripts/dictionary/enrichment-loader.mjs`) with duplicate detection, multi-sense support, provenance/license fields, and precedence (`human-reviewed > imported > ai-reviewed > ai-generated > unavailable`).
  - Vietnamese coverage: `2,299` entries (`2,324` senses: `49` `ai-reviewed`, `2,250` `ai-generated`, `28,305` `unavailable`).
- **Kanji Sino-Vietnamese coverage:** Multi-source merge (KANJIDIC2 `r_type="vietnam"` + Unihan `kVietnamese` + Unihan variants + Apache-2.0 Joyo Shinjitai-Kyujitai map) covering `11,186` / `13,108` kanji (85.3%).
- **PWA cache versioning:** `apps/web/public/sw.js` uses `yakou-shell-v2` + `yakou-dict-v2`.
- **Phase 2 & 2.1 Hybrid Translation Engine:**
  - Removed `offscreen` permission and `chrome.offscreen.Reason.DOM_PARSER` misuse. Production manifest has strictly `permissions: ["storage", "activeTab", "scripting"]`.
  - Chrome Built-in Translator runs directly inside real user-gesture document contexts (`yakou-overlay.content.tsx` on HTTPS/localhost, `popup.html`, `options.html#translation`, and `apps/web`), sharing Dexie v3 cache via strictly validated non-secret background RPCs.
  - Strict sender validation (`validateTrustedExtensionSender`, `validateExtensionRuntimeSender`) with exact origin, authority components, path allowlist, and top-level frame enforcement.
  - `QuotaManager` hardened with async mutex + synchronous concurrency reservation and `reportedThoughtsTokens` tracking.
  - `TranslationOrchestrator` privacy-aware cache blocks cached Gemini entries when consent is revoked or credentials are removed.
  - `ChromeBuiltInProvider` supports partial bilingual failure (`partialErrors`).
  - `TranslationSettingsPanel` requires explicit manual Gemini model selection (never auto-selects `models[0]`).
  - `VocabularyManagerView` displays and searches saved `translationVi`, `translationEn` (labeled `AI tao` + provider), and `grammarNotes` safely.

## Real Provider Validation (2026-12-29)

- **Chrome Built-in Translator (REAL Google Chrome Stable `159.0.0.0`, no experimental flags):**
  - `ja -> en`: `32/32` valid, download/create `13,002.2 ms`, cold p50 `69.8 ms` / p95 `106 ms`, warm cache `0.00 ms`.
  - `ja -> vi`: `32/32` valid, download/create `4,789.9 ms`, cold p50 `97.4 ms` / p95 `156.1 ms`, warm cache `0.00 ms`.
- **Chromium for Testing (`161.0.0.0`, Playwright):** Reports `downloadable` in `availability()`, but `Translator.create()` rejects with `NotSupportedError: Unable to create translator for the given source and target language.`
- **Gemini Developer API (real calls):** Not executed - no user-owned test API key supplied. Set `YAKOU_TEST_GEMINI_API_KEY` and explicit `YAKOU_TEST_GEMINI_MODEL` to run `node scripts/benchmark-translation.mjs`.

## Planned (Not Implemented)

- Phase 3-6: Yakou Reader (TXT/EPUB), Yakou Manga (OCR), Yakou Learn (FSRS), CSV/TSV/APKG/AnkiConnect.
- Chrome Web Store publishing and public deployment.

## Remaining Gaps & Pending Decisions

- **N5/N4/N2/N1 Vietnamese coverage:** Only `N5: 9`, `N4: 34`, `N2: 213`, `N1: 115` currently carry Vietnamese drafts; bulk coverage is N3 (`1,928`). All `28,305` uncovered entries remain explicitly `unavailable`.
- **Human linguistic QA:** `0` entries are `human-reviewed`.
- **Licensing review:** Pending owner license decision for `y0unglewis/japanese-vocabulary-database` code and legal review of CC BY-SA 4.0 data packaging with proprietary (`UNLICENSED`) Yakou source code.