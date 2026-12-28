# Third-Party Data Attribution

This document covers **third-party lexical datasets only**. Yakou's proprietary source code is **not** licensed under any open-source license (`UNLICENSED`).

## 1. JMdict & KANJIDIC2 (EDRDG)
- **Authors:** James William BREEN and the Electronic Dictionary Research and Development Group (EDRDG)
- **License:** Creative Commons Attribution-ShareAlike 4.0 (CC BY-SA 4.0)
- **URL:** https://www.edrdg.org/edrdg/licence.html
- **Usage in Yakou:** Japanese headwords, kana readings, English glosses, parts of speech, kanji readings, meanings, stroke counts, school grades, and frequency ranks.
- **Modifications:** Filtered to common/JLPT-classified/seed entries, normalized lookup keys, and sharded into JSON buckets for local lazy loading.

## 2. OpenJLPT
- **Authors:** Evan Clan and contributors; JLPT level lineage from Jonathan Waller's Tanos lists (CC BY) and EDRDG JMdict
- **License:** Creative Commons Attribution-ShareAlike 4.0 (CC BY-SA 4.0)
- **URL:** https://github.com/evanclan/OpenJLPT
- **Usage in Yakou:** Unofficial community-approximated JLPT N5–N1 level classifications via `jmdict_id`.

> Note: The Japan Foundation / JLPT does **not** publish official N5–N1 vocabulary lists. All JLPT badges in Yakou are community approximations.

## 3. Unihan Database (`kVietnamese`)
- **Author:** Unicode Consortium
- **License:** Unicode License V3
- **URL:** https://www.unicode.org/license.txt
- **Usage in Yakou:** Sino-Vietnamese (âm Hán Việt) kanji readings from `Unihan_Readings.txt` (`kVietnamese`).

## 4. japanese-vocabulary-database (N3 AI-Reviewed Seed)
- **Author:** y0unglewis
- **URL:** https://github.com/y0unglewis/japanese-vocabulary-database
- **License status:** Owner repository; code license selection pending owner approval. Lexical bindings reference EDRDG JMdict (CC BY-SA 4.0).
- **Usage in Yakou:** 50 AI-reviewed N3 prototype entries (`prototypes/n3/ai-reviewed-seed.tsv` and `prototypes/n3/sense-review.tsv`) providing Vietnamese meanings, usage notes, and example sentences. Explicitly tagged as `viStatus: "ai-reviewed"`. No entries outside this seed have fabricated Vietnamese definitions.
