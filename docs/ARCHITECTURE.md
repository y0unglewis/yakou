# Architecture

## Monorepo & Runtime Topology

Yakou uses a `pnpm` workspaces monorepo with strict TypeScript (`strict`, `noUncheckedIndexedAccess`, `noImplicitOverride`, `verbatimModuleSyntax`).

Active packages (Phase 0–5):

- `@yakou/shared-types`: Data models, Zod runtime/import schemas, strict sender guard (`sender-guard.ts`), translation contracts, SRS/FSRS/Anki backup schemas (`srs.ts`), and localization bundles (`vi` default, `en`, `ja`).
- `@yakou/japanese-engine`: Text normalization (NFKC, katakana↔hiragana), rule-based morphological deinflector with POS bitmask chaining, kanji/okurigana furigana alignment, sentence-vs-word classification, and longest-match local tokenizer.
- `@yakou/dictionary`: FNV-1a sharded lazy loader (`128` gzipped vocab shards + `16` gzipped kanji shards + `128 KiB` Bloom filter `bloom.bin`) with `DecompressionStream('gzip')`, concurrent request deduplication, and bounded LRU cache (`24` vocab / `8` kanji by default). Only `manifest.json` + `bloom.bin` load on initialization.
- `@yakou/translation-engine`: Modular Hybrid Translation Engine (`ChromeBuiltInProvider`, `GeminiProvider`, `TranslationOrchestrator`, `TranslationCache`, `QuotaManager`, `RequestDeduplicator`). See [TRANSLATION_ARCHITECTURE.md](TRANSLATION_ARCHITECTURE.md).
- `@yakou/srs-engine`: Modular local-first FSRS scheduling & Anki interoperability package built on `ts-fsrs` v5.4.2 (MIT license): 7 independent card types, cloze generation, typed answer checking, study queue with subdecks & daily limits, timezone/rollover-aware day keys, 13-field Anki TSV/CSV import/export + Yakou template, and 14-day learning analytics.
- `@yakou/reader-engine`: Local-first Japanese reading engine supporting plain text/paste/extension-transfer and DRM-free EPUB3/EPUB2 archives (`fflate` + `fast-xml-parser`, MIT), aggressive HTML/script/external-resource sanitization, DRM & ZIP-bomb & path-traversal rejection, incremental chapter tokenization with bounded caches, adaptive furigana, approximate vocabulary coverage, and in-document search.
- `@yakou/ocr-engine`: Local-only Japanese OCR package built on `tesseract.js` v7.0.0 (`Apache-2.0`), `tesseract.js-core` v7.0.0 (`Apache-2.0`), and `@tesseract.js-data/jpn` + `@tesseract.js-data/jpn_vert` v1.0.0 (`4.0.0_best_int`, `MIT`). Magic-byte + header-dimension validation before decoding, viewport-to-bitmap DPR coordinate mapping, non-mutating RGBA preprocessing, validated `auto` orientation heuristic, Japanese whitespace cleanup + CER evaluation, SHA-256 asset manifest verification, lazy single-worker lifecycle, and `AbortSignal` cancellation.
- `@yakou/storage`: Dexie IndexedDB layer with explicit `v1 -> v2 -> v3 -> v4 -> v5 -> v6` migrations (`vocabulary`, `settings`, `authorizedOrigins`, `translationCache`, `translationUsage`, `decks`, `srsNotes`, `srsCards`, `reviewLogs`, `studySessions`, `readerDocuments`, `readerChapters`, `readerBookmarks`, `readerWordOverrides`, `readerSessions`, `ocrAttachments`), normalized duplicate prevention, multi-sentence mining without duplicating notes, optional user-consented OCR image attachments (`<= 512 KB`), transactional reviews/undo, and versioned JSON backups.
- `@yakou/ui`: Shared visual tokens (`Midnight #101C2B`, `Night Blue #243B53`, `Moon Mist #8196AC`, `Moonlight #E9D7AD`, `Ivory #F3EFE6`) and XSS-safe React components (no `dangerouslySetInnerHTML` or `innerHTML`).

### Planned Future Packages (Not Scaffolded Yet)

- None currently required for Phase 5; future AnkiConnect/APKG adapters may live in `@yakou/srs-engine`.

## Extension vs Web Origin Separation

Chrome extensions (`chrome-extension://<id>`) and web apps (`https://...` / `http://localhost:...`) have **isolated browser storage origins**. Their IndexedDB databases are **not** shared.

Transfer between Yakou Extension and Yakou Studio uses explicit, validated JSON bundles (`yakou-vocabulary-export` v1, `yakou-learning-backup` v1) or Anki-compatible 13-field TSV/CSV exports. All exports strictly exclude settings, translation caches, and API credentials.

## APKG Interoperability Evaluation (Phase 3)

- `genanki-js` (v2.1.0) is licensed **AGPL-3.0-or-later**, which is incompatible with proprietary (`UNLICENSED`) Yakou source code.
- `anki-apkg-export` (v5.0.0, MIT) relies on `sql.js` WASM targeting a legacy Anki 2.0 collection schema and could not be verified against Anki Desktop in this environment.
- Therefore, native APKG generation is intentionally deferred; Phase 3 prioritizes verified, reliable 13-field Anki TSV/CSV export + import with custom field mapping and a Yakou Midnight/Ivory HTML+CSS card template.
