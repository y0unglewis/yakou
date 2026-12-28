# Roadmap

## Completed (Phase 0 & Phase 1)

- **Phase 0 — Foundation**: `pnpm` monorepo, strict TypeScript, ESLint security rules, Prettier, Vitest, Playwright config, GitHub Actions CI, MV3 extension shell, Yakou Studio web shell, reproducible dictionary fetch/compile/shard pipeline, secret scanner.
- **Phase 1 — Local Dictionary MVP**: On-demand tab activation & optional origin authorization, Shadow DOM selection popup, sensitive-input guard, local morphological deinflection, Furigana, Sino-Vietnamese (`kVietnamese`) kanji breakdown, JMdict English + audited N3 Vietnamese seed meanings (explicit unavailable status elsewhere), vocabulary CRUD, duplicate prevention, versioned JSON v1 import/export, theme/locale preferences, and Yakou Studio import/display.

## Planned

- **Phase 2 — Contextual Translation**: Chrome Built-in Translator API, official Gemini BYOK provider (trusted extension context only, session-only or encrypted storage, explicit consent before transfer), Hybrid mode routing & cache.
- **Phase 3 — Yakou Reader**: Reading Japanese articles, TXT, and EPUB with interactive lookup, highlighting, and reading progress.
- **Phase 4 — Yakou Manga**: Region selection, Japanese OCR (including vertical text where supported), dialogue lookup & sentence mining.
- **Phase 5 — Yakou Learn**: FSRS spaced repetition with Again/Hard/Good/Easy ratings, multiple card directions, cloze, listening/typing, kanji writing, and statistics.
- **Phase 6 — Yakou Lexicon+**: CSV/TSV/APKG export, optional AnkiConnect integration, encrypted backup/restore.
