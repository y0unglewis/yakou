# Project Status

Updated: 2026-12-29 (branch `feat/foundation-dictionary`, Phase 3)

## Completed (Phase 0 - Phase 3)

- **Monorepo & portability:** `scripts/run-workspaces.mjs` builds & typechecks all 9 targets (7 packages + 2 apps) across Windows and Linux.
- **Dictionary v2 packaging & performance:** `128` gzipped vocab shards + `16` gzipped kanji shards + `131,072`-byte Bloom filter (`7.92 MB`, warm p95 `32.874 ms`, `2,299` VI entries, `11,186 / 13,108` Sino-Vi kanji).
- **Phase 2 & 2.1 Hybrid Translation Engine:** Chrome Built-in Translator executed directly in document contexts (zero `offscreen` permission; real Chrome Stable `159.0.0.0` `32/32` verified for `ja->en` & `ja->vi`), Gemini BYOK (session-only, `TRUSTED_CONTEXTS`, explicit model selection, `thoughtsTokenCount` tracking), strict sender validation, concurrent quota mutex, privacy-aware cache, content-script attack E2E tests.
- **Phase 3 Learning Engine, FSRS & Anki Integration:**
  - `@yakou/srs-engine` built on `ts-fsrs` v5.4.2 (MIT license): 7 independent card types (`kanji-to-meaning`, `kana-to-meaning`, `vi-to-ja`, `en-to-ja`, `ja-to-kana`, `sentence-cloze`, `listening-recognition`), eligibility guards, cloze masking, typed answer check, subdeck queue with daily limits, timezone/4 AM rollover day keys, 14-day analytics.
  - Dexie schema `v4` migration preserving existing `vocabulary`, `settings`, `authorizedOrigins`, `translationCache`, and `translationUsage`, adding `decks`, `srsNotes`, `srsCards`, `reviewLogs`, and `studySessions`.
  - Transactional review submission (with `reviewEventId` idempotency) and Undo last review.
  - Editing vocabulary syncs linked SRS notes without resetting FSRS scheduling or review history.
  - Yakou Learn workspace in Yakou Studio: deck overview, create/manage/delete decks, study session with typing check, local Speech Synthesis TTS (`ja-JP`), keyboard shortcuts (`Space`/`Enter`/`1-4`/`Z`), distraction-free mode, session summary, and 14-day history chart.
  - Extension Options Transfer tab adds Anki-compatible 13-field TSV export alongside JSON v1 export (zero secrets).
  - Native APKG export deferred with documented rationale (`genanki-js` is AGPL-3.0-or-later; `anki-apkg-export` targets legacy Anki 2.0 schema and cannot be verified against Anki Desktop here).

## Planned (Not Implemented)

- Phase 4-5: Yakou Reader (TXT/EPUB), Yakou Manga (OCR).
- Phase 6: Evaluated permissive-licensed APKG export, optional AnkiConnect.
- Chrome Web Store publishing and public deployment.

## Remaining Gaps & Pending Decisions

- **Real Gemini API validation:** Requires user-owned `YAKOU_TEST_GEMINI_API_KEY` + explicit `YAKOU_TEST_GEMINI_MODEL`.
- **Native APKG verification:** Not implemented in Phase 3; TSV/CSV + Yakou HTML/CSS card template provided instead.
- **N5/N4/N2/N1 Vietnamese coverage & human QA:** `0` entries are `human-reviewed`; bulk Vietnamese drafts are N3 (`1,928`).
- **Licensing review:** Pending owner license decision for `y0unglewis/japanese-vocabulary-database` code and CC BY-SA 4.0 data packaging review.
