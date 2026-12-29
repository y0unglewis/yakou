# Roadmap

## Completed (Phase 0 – Phase 4)

- **Phase 0 — Foundation**: `pnpm` monorepo, strict TypeScript, ESLint security rules, Prettier, Vitest, Playwright config, GitHub Actions CI, MV3 extension shell, Yakou Studio web shell, reproducible dictionary fetch/compile/shard pipeline, secret scanner.
- **Phase 1 & 1.1 — Local Dictionary MVP & Performance**: On-demand tab activation & optional origin authorization, Shadow DOM selection popup, sensitive-input guard, local morphological deinflection, Furigana, multi-source Sino-Vietnamese readings (`11,186 / 13,108` kanji), gzip v2 sharding + Bloom filter (`32.874 ms` warm p95), Vietnamese enrichment pipeline (`2,299` entries), vocabulary CRUD, duplicate prevention, versioned JSON v1 import/export.
- **Phase 2 & 2.1 — Hybrid Translation Engine**: `@yakou/translation-engine`, Chrome Built-in Translator executed directly in document contexts (zero `offscreen` permission, real Chrome Stable `159.0.0.0` `32/32` verified for `ja→en` & `ja→vi`), Gemini BYOK (session-only, `TRUSTED_CONTEXTS`, explicit model selection, `thoughtsTokenCount` tracking), strict sender validation, concurrent quota mutex, privacy-aware cache, partial bilingual errors, content-script attack E2E tests.
- **Phase 3 — Learning Engine, FSRS & Anki Integration**: `@yakou/srs-engine` (`ts-fsrs` v5.4.2, MIT), Dexie v4 schema (`decks`, `srsNotes`, `srsCards`, `reviewLogs`, `studySessions`), 7 independently scheduled card types, Yakou Learn workspace (deck overview, subdecks, daily limits/goals, typing check, local Speech Synthesis, keyboard shortcuts, undo review, distraction-free mode, 14-day history), Lexicon bulk-add & non-destructive edits, JSON learning backup/restore, 13-field Anki TSV/CSV export/import with field mapping & Yakou card template (APKG deferred with documented licensing/verification rationale).
- **Phase 4 — Reading Studio & Immersion**: `@yakou/reader-engine`, Dexie v5 schema (`readerDocuments`, `readerChapters`, `readerBookmarks`, `readerWordOverrides`, `readerSessions`), paste/TXT/DRM-free EPUB3/EPUB2/extension-transfer library, 5 reading modes, adaptive furigana & approximate coverage, Midnight/Ivory/Sepia themes, horizontal & vertical (`vertical-rl`) tategaki, TOC/search/bookmarks/resume, incremental chapter tokenization, multi-sentence mining without duplicating notes, active reading timer, lazy-loaded workspaces & Rollup `manualChunks` code splitting, Phase 3 `Again` due-time safeguard.

## Planned

- **Phase 5 — Yakou Manga**: Region selection, Japanese OCR (including vertical text where supported), dialogue lookup & sentence mining.
- **Phase 6 — Yakou Lexicon+**: Evaluated native APKG export (once a permissive-licensed, Anki-verified path is chosen) and optional AnkiConnect integration.
