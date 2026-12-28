# Data Sources & Licensing Audit

## 1. Audit of `y0unglewis/japanese-vocabulary-database`

- **Repository:** https://github.com/y0unglewis/japanese-vocabulary-database (public, no root open-source license file; `NOTICE.md` states code license selection is pending owner approval).
- **Schema & baseline findings:**
  - Committed baseline on `main` does **not** store bulk generated dictionaries or APKG downloads in git.
  - `sources/manifest.json` pins:
    - `openjlpt` v0.3.0 (CC BY-SA 4.0): N5=674, N4=630, N3=1,659, N2=1,778, N1=3,070.
    - `open-anki-jlpt` v0.1.1 (MIT repo, upstream data rights pending — comparison-only, **not** redistributed).
    - `bebop-extension` v0.1.39 capture (preview/reference; not bulk-shipped here).
    - `JMdict_e.gz` (EDRDG, CC BY-SA 4.0) & `Tatoeba` (CC BY 2.0 FR / CC0 1.0).
  - `prototypes/n3/ai-reviewed-seed.tsv` + `sense-review.tsv` contain **50** AI-reviewed N3 rows with Vietnamese meanings, usage notes, original JP/EN/VI examples, and exact JMdict entry + sense ordinal pointers (mapped to **49** unique JMdict entries; JMdict entry `1589580` holds 2 distinct senses).
  - Open PR #4 (`feat/phase-4-n3-enrichment`) contains draft N3 enrichment batches not yet merged or human-reviewed; intentionally **not** imported here.
  - **Commercial textbook editions** (*Minna no Nihongo*, *Mimikara Oboeru*, *Soumatome*, *Hajimete Tango*, *Shin Kanzen Master*, *Speed Master Goi*) are reference-only and **excluded**.

## 2. Yakou Compiled Dictionary Dataset (Measured)

Fetched and pinned in [data/sources.lock.json](../data/sources.lock.json). Full compile output written to `data/compiled/` (gitignored; reproducible via `pnpm run dict:fetch && pnpm run dict:build`).

| Source | License | Bytes | SHA-256 (prefix) | Role |
|---|---|---|---|---|
| `JMdict_e.gz` (EDRDG, 2026-12-28) | CC-BY-SA-4.0 | 10,651,227 | `e3f4588867ef...` | Headwords, readings, EN glosses, POS, common flags |
| `kanjidic2.xml.gz` (EDRDG, 2026-12-28) | CC-BY-SA-4.0 | 1,488,573 | `1fde50a689e7...` | Kanji on/kun, EN meanings, strokes, grade, freq |
| `Unihan.zip` (Unicode, 2026-08-05) | Unicode-3.0 | 8,340,649 | `4c93ea9c1f63...` | `kVietnamese` Sino-Vietnamese readings (8,306 total code points) |
| `OpenJLPT` N5–N1 + meta | CC-BY-SA-4.0 | 9,003,847 | see lockfile | Unofficial JLPT N5–N1 level mapping via `jmdict_id` |
| `japanese-vocabulary-database` N3 seed | Owner repo (pending code license); lexical bindings JMdict CC-BY-SA-4.0 | 29,576 | `8f6e5625826e...` / `99575cb499e7...` | 50 AI-reviewed N3 Vietnamese senses, usage notes & examples |

### Measured Compile Statistics (`data/compiled/audit-report.json`)

- **JMdict entries scanned:** 219,579
- **Entries admitted:** 30,569 (`priority`: 22,882; `openJlpt`: 7,638; `jvdSeed`: 49 unique entries / 50 senses; `duplicatesSkipped`: 0)
- **English definitions:** 30,569 (100% of admitted)
- **Vietnamese definitions:** 49 entries / 50 senses (`viStatus: "ai-reviewed"`); **30,520 entries explicitly marked `viStatus: "unavailable"`** (zero fabricated definitions)
- **OpenJLPT audit:** raw N5=674, N4=630, N3=1,658, N2=1,776, N1=3,070; unique `jmdict_id`=7,685; multi-level overlaps=80 (assigned lowest/most fundamental level); missing `jmdict_id`=11
- **Compiled JLPT breakdown:** N5=669, N4=626, N3=1,629, N2=1,725, N1=3,038, unclassified=22,882
- **Kanji entries:** 13,108 total; **3,583** with Sino-Vietnamese (`kVietnamese`) readings mapped (note: Unicode Unihan `kVietnamese` maps e.g. `夜 -> dạ`, `留 -> lưu`, `行 -> hàng`, while lacking some common shinjitai entries such as `諦`, `食`, `学`; missing readings display explicitly as `—` without fabrication)
- **Seed pack (`data/seed/seed-pack.json`):** 211 real vocab entries, 339 kanji (for CI/offline smoke builds via `pnpm run dict:build:seed`)

## 3. Proprietary Code Separation & ShareAlike Compliance

- Yakou source code has **no** open-source license (`UNLICENSED`).
- Third-party datasets (JMdict, KANJIDIC2, OpenJLPT under CC BY-SA 4.0; Unihan under Unicode-3.0) are stored and compiled as **separate data files** (`data/compiled/`, `public/dictionary/`) with attribution preserved in [data/ATTRIBUTION.md](../data/ATTRIBUTION.md) and inside the compiled `manifest.json`.
- Before any future closed-source commercial redistribution, obtain formal legal review regarding CC BY-SA 4.0 dataset packaging and attribution display, and complete owner licensing approval for `japanese-vocabulary-database`.
