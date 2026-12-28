# Project Status

Updated: 2026-12-28 (branch `feat/foundation-dictionary`)

## Completed (Phase 0 & Phase 1)

- Monorepo foundation (`pnpm` workspaces, strict TypeScript, ESLint security rules, Prettier, Vitest, Playwright, GitHub Actions CI).
- Reproducible dictionary pipeline (`scripts/dictionary/fetch-sources.mjs`, `scripts/dictionary/build-dictionary.mjs`) with pinned SHA-256 lockfile (`data/sources.lock.json`) and committed real seed subset (`data/seed/seed-pack.json`, 211 entries / 339 kanji).
- Shared packages: `@yakou/shared-types`, `@yakou/japanese-engine`, `@yakou/dictionary`, `@yakou/storage` (Dexie `v1 -> v2` migration + JSON `v1` import/export), `@yakou/ui` (Midnight/Ivory themes, XSS-safe rendering).
- Yakou Extension (MV3, WXT + React): minimal permissions (`storage`, `activeTab`, `scripting`, `optional_host_permissions`), background worker with Zod runtime validation & sender check, runtime-only Shadow DOM selection overlay with sensitive-input guard, compact popup, full-page options/vocabulary manager.
- Yakou Studio Web App (Vite + React, static PWA manifest & service worker): offline dictionary, Lexicon CRUD, explicit origin-separation JSON `v1` import/export transfer, theme/language settings.
- Automated verification:
  - Strict `typecheck`: 7/7 workspaces passed.
  - ESLint: 0 errors, 0 warnings.
  - Vitest: 5/5 files, 26/26 tests passed.
  - Production builds: extension (`apps/extension/.output/chrome-mv3`) and web (`apps/web/dist`) succeeded.
  - Playwright E2E (Chromium for Testing / Chrome): 3/3 passed (`web.spec.ts` + 2 `extension.spec.ts` specs covering production permission boundary, popup, options, Shadow DOM overlay, real Unihan `kVietnamese`, and password-field guard).

## Experimental / Known Gaps

- **Vietnamese definitions coverage:** 49 entries / 50 senses (AI-reviewed N3 seed from `y0unglewis/japanese-vocabulary-database`) have Vietnamese meanings; 30,520 JMdict entries explicitly display `viStatus: "unavailable"`. Zero fabricated meanings.
- **Sino-Vietnamese (`kVietnamese`) coverage:** Unicode Unihan `kVietnamese` maps 3,583 of 13,108 KANJIDIC2 kanji (e.g. `夜 -> dạ`, `留 -> lưu`), leaving some shinjitai/common kanji (e.g. `諦`, `食`, `学`) without readings (explicitly shown as `—`). Variant mapping (`kTraditionalVariant` / shinjitai->kyujitai) or an additional CC-licensed Hán Việt source is needed.
- **Shard cache sizing:** With `maxVocabShards: 16` across 64 shards, multi-stem deinflection queries thrash the LRU cache during benchmarks (`initMs: 2.016`, cold `p50: 33.205 ms` / `p95: 225.622 ms`, warm `p50: 53.281 ms` / `p95: 393.597 ms`). Content scripts hold zero dictionary shards. A future compact stem-index / Bloom filter will reduce shard reads per lookup.
- **Bundle size (full dictionary data):** Extension code/assets = `1,007,237 B` (+ `35,606,554 B` dictionary shards); Web code/assets = `475,268 B` (+ `35,606,554 B` dictionary shards).
- **Root `pnpm run typecheck` script note:** On this Windows host, `pnpm.exe` on `PATH` points to an unconfigured nvm shim; invoke via Corepack (`corepack.cmd pnpm -r typecheck`).

## Planned (Out of Scope for Phase 0–1)

- Phase 2: Chrome Built-in Translator API, Gemini BYOK, and Hybrid routing.
- Phase 3: Yakou Reader (articles, TXT, EPUB).
- Phase 4: Yakou Manga (OCR, vertical text where supported).
- Phase 5: Yakou Learn (FSRS spaced repetition, writing, cloze, listening).
- Phase 6: CSV/TSV/APKG export and optional AnkiConnect integration.
- Chrome Web Store publishing and public deployment.

## Blocked / Pending Owner Decisions

- License selection for `y0unglewis/japanese-vocabulary-database` code/data before commercial redistribution.
- Legal review of CC BY-SA 4.0 dataset packaging alongside proprietary (`UNLICENSED`) Yakou source code.
- Human linguistic review of the 50 AI-reviewed N3 Vietnamese seed rows.
