# Project Status

Updated: 2026-12-29 (branch `feat/foundation-dictionary`, Phase 4)

## Completed (Phase 0 - Phase 4)

- **Monorepo & portability:** `scripts/run-workspaces.mjs` builds & typechecks all 10 targets (8 packages + 2 apps).
- **Dictionary v2 packaging & performance:** `128` gzipped vocab shards + `16` gzipped kanji shards + `131,072`-byte Bloom filter (`7.92 MB`, warm p95 `32.874 ms`, `2,299` VI entries, `11,186 / 13,108` Sino-Vi kanji), plus lightweight `lookupTokenSpan()` for interactive reading.
- **Phase 2 & 2.1 Hybrid Translation Engine:** Chrome Built-in Translator executed directly in document contexts (zero `offscreen` permission; real Chrome Stable `159.0.0.0` `32/32` verified for `ja->en` & `ja->vi`), Gemini BYOK (session-only, `TRUSTED_CONTEXTS`, explicit model selection), strict sender validation, concurrent quota mutex, privacy-aware cache.
- **Phase 3 Learning Engine, FSRS & Anki Integration:** `@yakou/srs-engine` (`ts-fsrs` v5.4.2, MIT), Dexie v4, 7 independent card types, Yakou Learn workspace, Undo review, `Again` waiting-queue due-time safeguard, 13-field Anki TSV/CSV export/import & Yakou template (APKG deferred).
- **Phase 4 Reading Studio & Immersion:**
  - `@yakou/reader-engine`: paste/TXT/EPUB (DRM-free, ZIP-bomb/path-traversal/script/external-resource hardened), `yakou-reader-transfer` v1 JSON bundle, incremental chapter tokenization with bounded caches, adaptive furigana, approximate vocabulary coverage, in-document search.
  - Dexie `v5` schema preserving all v1-v4 tables and adding `readerDocuments`, `readerChapters`, `readerBookmarks`, `readerWordOverrides`, and `readerSessions`.
  - Extension overlay adds explicit **"Gui sang Reader"** export for intentionally selected Japanese text only.
  - `ReaderWorkspace` supports 5 reading modes, horizontal & vertical (`vertical-rl`) tategaki, Midnight/Ivory/Sepia themes, TOC/search/bookmarks/resume, manual Known/Unknown overrides (isolated from FSRS), multi-sentence mining without duplicating notes, active reading timer, and tablet portrait/landscape responsive layouts.
  - Lazy-loaded workspaces (`TranslateWorkspace`, `LearnWorkspace`, `ReaderWorkspace`) + Rollup `manualChunks` (`vendor-react`, `vendor-dexie`, `vendor-zod`, `vendor-fsrs`, `vendor-epub`).

## Planned (Not Implemented)

- Phase 5: Yakou Manga (OCR).
- Phase 6: Evaluated permissive-licensed APKG export, optional AnkiConnect.
- Chrome Web Store publishing and public deployment.

## Remaining Gaps & Pending Decisions

- **Real Gemini API validation:** Requires user-owned `YAKOU_TEST_GEMINI_API_KEY` + explicit `YAKOU_TEST_GEMINI_MODEL`.
- **Native APKG verification:** Deferred (AGPL vs legacy Anki 2.0 schema).
- **Human QA for Vietnamese dictionary drafts & licensing review:** Pending.
