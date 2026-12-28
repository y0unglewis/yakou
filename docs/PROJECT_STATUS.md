# Project Status

Updated: 2026-12-28 (branch `feat/foundation-dictionary`, Phase 1.1)

## Completed (Phase 0, Phase 1 & Phase 1.1)

- **Monorepo & portability:** `scripts/run-workspaces.mjs` enables portable `typecheck` and `build` across Windows and Linux without relying on a global `pnpm.exe` shim.
- **Dictionary v2 packaging & performance:**
  - `128` gzipped vocab shards + `16` gzipped kanji shards + `131,072`-byte Bloom filter (`bloom.bin`).
  - Compiled dictionary size dropped `35.61 MB` → `7.92 MB` (**−77.8%**).
  - Warm lookup p95 dropped `393.597 ms` → `32.874 ms` (**−91.6%**, beating `< 100 ms` target).
  - Benchmark bytes read dropped `249.33 MB` → `4.92 MB` (**−98.0%**); shard reads `559` → `130` (**−76.7%**); vocab cache hit ratio `35.8%` → `86.1%`.
- **Vietnamese enrichment pipeline:** Reusable TSV/CSV/JSON loader (`scripts/dictionary/enrichment-loader.mjs`) with duplicate detection, multi-sense support, provenance/license fields, and precedence (`human-reviewed > imported > ai-reviewed > ai-generated > unavailable`).
  - Vietnamese coverage rose `49` → `2,299` entries (`2,324` senses: `49` `ai-reviewed`, `2,250` `ai-generated`, `28,305` `unavailable`).
- **Kanji Sino-Vietnamese coverage:** Multi-source merge (KANJIDIC2 `r_type="vietnam"` + Unihan `kVietnamese` + Unihan variants + Apache-2.0 Jōyō Shinjitai–Kyūjitai map) raised coverage `3,583` → `11,186` / `13,108` kanji (85.3%), strictly separating ON, KUN, Sino-Vietnamese, kana reading, and Vietnamese meaning.
- **PWA cache versioning:** `apps/web/public/sw.js` updated to `yakou-shell-v2` + `yakou-dict-v2` with network-first refreshes for navigations/manifests and cache-first for shards/assets.
- **Phase 2 translation spec:** Documented in [TRANSLATION_ARCHITECTURE.md](TRANSLATION_ARCHITECTURE.md) with quota/cache contracts in `@yakou/shared-types`.

## Planned (Not Implemented)

- Phase 2: Chrome Built-in Translator API, Gemini BYOK, Hybrid routing.
- Phase 3–6: Yakou Reader (TXT/EPUB), Yakou Manga (OCR), Yakou Learn (FSRS), CSV/TSV/APKG/AnkiConnect.
- Chrome Web Store publishing and public deployment.

## Remaining Gaps & Pending Decisions

- **N5/N4/N2/N1 Vietnamese coverage:** Only `N5: 9`, `N4: 34`, `N2: 213`, `N1: 115` currently carry Vietnamese drafts; bulk coverage is N3 (`1,928`). All `28,305` uncovered entries remain explicitly `unavailable`.
- **Human linguistic QA:** `0` entries are `human-reviewed`; PR #4 entries are `ai-generated` open drafts and seed entries are `ai-reviewed`.
- **Kanji cache sizing:** `kanjiCache` (`maxKanjiShards: 8`) still accounted for `110` of `130` benchmark shard reads; increasing only the kanji cache (all 16 gzipped kanji shards total ~`528 kB`) could reduce cold/warm kanji I/O further if desired.
- **Licensing review:** Pending owner license decision for `y0unglewis/japanese-vocabulary-database` code and legal review of CC BY-SA 4.0 data packaging with proprietary (`UNLICENSED`) Yakou source code.

## Phase 2 � Hybrid Translation Engine (2026-12-28)

**Completed:** `@yakou/translation-engine` (ChromeBuiltInProvider, GeminiProvider, registry, orchestrator, cache, quota, deduplicator); offscreen document host for Chrome Translator; session-only Gemini key (`chrome.storage.session`, trusted extension pages only); Translation settings tab; explicit Translate/Explain actions in the overlay; Studio Translate workspace (Built-in only, no key entry); Dexie v3 (translation cache + usage).

**Verified:** 47/47 Vitest tests, 8-target typecheck, ESLint, production builds, 5/5 Playwright E2E, secret scan.

**Not verified (blocked):** real Gemini calls (no user-owned test key supplied; set `YAKOU_TEST_GEMINI_API_KEY` and run `node scripts/benchmark-translation.mjs`); real on-device translation (Chromium reported both `ja->vi` and `ja->en` as `downloadable`, requiring a user-gesture model download).
