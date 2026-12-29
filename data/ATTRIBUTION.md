# Third-Party Data Attribution

This document covers **third-party lexical datasets only**. Yakou's proprietary source code is **not** licensed under any open-source license (`UNLICENSED`).

## 1. JMdict & KANJIDIC2 (EDRDG)
- **Authors:** James William BREEN and the Electronic Dictionary Research and Development Group (EDRDG)
- **License:** Creative Commons Attribution-ShareAlike 4.0 (CC BY-SA 4.0)
- **URL:** https://www.edrdg.org/edrdg/licence.html
- **Usage in Yakou:** Japanese headwords, kana readings, English glosses, parts of speech, kanji on/kun readings, **KANJIDIC2 `vietnam` Sino-Vietnamese readings**, meanings, stroke counts, school grades, and frequency ranks.
- **Modifications:** Filtered to common/JLPT-classified/enrichment entries, normalized lookup keys, compact v2 sharding (`128` vocab / `16` kanji gzipped shards) with Bloom filter index.

## 2. OpenJLPT
- **Authors:** Evan Clan and contributors; JLPT level lineage from Jonathan Waller's Tanos lists (CC BY) and EDRDG JMdict
- **License:** Creative Commons Attribution-ShareAlike 4.0 (CC BY-SA 4.0)
- **URL:** https://github.com/evanclan/OpenJLPT
- **Usage in Yakou:** Unofficial community-approximated JLPT N5–N1 level classifications via `jmdict_id`.

> Note: The Japan Foundation / JLPT does **not** publish official N5–N1 vocabulary lists. All JLPT badges in Yakou are community approximations.

## 3. Unihan Database (`kVietnamese`, `Unihan_Variants`)
- **Author:** Unicode Consortium
- **License:** Unicode License V3
- **URL:** https://www.unicode.org/license.txt
- **Usage in Yakou:** Direct `kVietnamese` Sino-Vietnamese readings and traditional/Z variant fallbacks (`Unihan_Variants.txt`).

## 4. new-village/joyo-kanji (Shinjitai–Kyūjitai Mapping)
- **Author:** `new-village/joyo-kanji` contributors (derived from the Japanese Agency for Cultural Affairs Jōyō Kanji table)
- **License:** Apache License 2.0
- **URL:** https://github.com/new-village/joyo-kanji
- **Usage in Yakou:** `joyokanji/config/kanji.json` mapping old forms (Kyūjitai) and modern forms (Shinjitai) for variant display and Sino-Vietnamese fallback resolution.

## 5. japanese-vocabulary-database (N3 Seed & PR #4 Beta.4 Enrichment Batches)
- **Author:** y0unglewis
- **URLs:**
  - Seed: https://github.com/y0unglewis/japanese-vocabulary-database (`main`, `prototypes/n3/`)
  - Enrichment: https://github.com/y0unglewis/japanese-vocabulary-database/pull/4 (pinned commit `dcd9aaaa248e179e4b6bb3d462bf961bdd979585`, `enrichment/n3/batch-01..29.tsv`)
- **License status:**
  - PR #4 `NOTICE.md` states N3 beta bilingual glosses and original examples are licensed under **CC BY-SA 4.0** (with JMdict pointers CC BY-SA 4.0).
  - Repository **code license** remains pending owner approval; PR #4 is an open draft awaiting human QA.
- **Usage in Yakou:**
  - 50 AI-reviewed N3 seed senses tagged explicitly as `viStatus: "ai-reviewed"`.
  - PR #4 `batch-01..29.tsv` AI-generated draft N3 senses tagged explicitly as `viStatus: "ai-generated"`.
  - All `*.held.tsv` held rows, Irodori word-list text, and commercial textbook materials are **excluded**.
