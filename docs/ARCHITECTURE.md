# Architecture

## Monorepo & Runtime Topology

Yakou uses a `pnpm` workspaces monorepo with strict TypeScript (`strict`, `noUncheckedIndexedAccess`, `noImplicitOverride`, `verbatimModuleSyntax`).

Only packages required by Phase 0–1 exist:

- `@yakou/shared-types`: Data models, Zod runtime/import schemas, Phase 2 translation contracts, and localization bundles (`vi` default, `en`, `ja`).
- `@yakou/japanese-engine`: Text normalization (NFKC, katakana↔hiragana), rule-based morphological deinflector with POS bitmask chaining, kanji/okurigana furigana alignment, sentence-vs-word classification, and longest-match local tokenizer.
- `@yakou/dictionary`: FNV-1a sharded lazy loader (`128` gzipped vocab shards + `16` gzipped kanji shards + `128 KiB` Bloom filter `bloom.bin`) with `DecompressionStream('gzip')`, concurrent request deduplication, and bounded LRU cache (`24` vocab / `8` kanji by default). Only `manifest.json` + `bloom.bin` load on initialization.
- `@yakou/storage`: Dexie IndexedDB layer with explicit `v1 -> v2` migration, normalized duplicate prevention (`headword::hiraganaReading`), CRUD, filtering, and versioned JSON (`schemaVersion: 1`) portability.
- `@yakou/ui`: Shared visual tokens (`Midnight #101C2B`, `Night Blue #243B53`, `Moon Mist #8196AC`, `Moonlight #E9D7AD`, `Ivory #F3EFE6`) and XSS-safe React components (no `dangerouslySetInnerHTML` or `innerHTML`).

### Planned Future Packages (Not Scaffolded Yet)

- `@yakou/translation`: Chrome Built-in Translator, Gemini BYOK, and Hybrid router (Phase 2).
- `@yakou/ocr`: Local/offline Japanese OCR for screenshots & manga (Phase 4).
- `@yakou/fsrs`: Spaced repetition scheduler (Phase 5).
- `@yakou/reader`: TXT/EPUB parsing and reading progress (Phase 3).

## Extension vs Web Origin Separation

Chrome extensions (`chrome-extension://<id>`) and web apps (`https://...` / `http://localhost:...`) have **isolated browser storage origins**. Their IndexedDB databases are **not** shared.

Transfer between Yakou Extension and Yakou Studio uses the explicit, validated `yakou-vocabulary-export` (`schemaVersion: 1`) JSON bundle.

## Phase 2 Translation Provider Contracts

`packages/shared-types/src/translation.ts` defines:

- `TranslationMode`: `'local-only' | 'built-in' | 'gemini' | 'hybrid'`
- `TranslationProvider`: `checkAvailability()` and `translate()` contracts
- `SecretStoragePolicy`: enforces `allowSyncStorage: false`, `allowContentScriptAccess: false`, `allowExport: false`, `requireExplicitConsentBeforeTransfer: true`, `allowAutomaticPaidFallback: false`.

No external translation calls or API key storage are implemented in Phase 1.1. See [TRANSLATION_ARCHITECTURE.md](TRANSLATION_ARCHITECTURE.md) for the Phase 2 design specification.
