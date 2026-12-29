# Data Sources & Licensing Audit (Phase 1.1)

## 1. Upstream Sources Pinned in `data/sources.lock.json` (41 entries)

| Source | License | Role |
|---|---|---|
| `JMdict_e.gz` (EDRDG) | CC-BY-SA-4.0 | Headwords, readings, EN glosses, POS, common flags |
| `kanjidic2.xml.gz` (EDRDG) | CC-BY-SA-4.0 | Kanji ON/KUN, EN meanings, strokes, grade, frequency, and **`r_type="vietnam"` Sino-Vietnamese readings** (`11,068` kanji) |
| `Unihan.zip` (Unicode) | Unicode-3.0 | Direct `kVietnamese` readings (`3,583` mapped kanji) + `Unihan_Variants.txt` fallback (`35` additional kanji) |
| `new-village/joyo-kanji` (`kanji.json`) | Apache-2.0 | Jōyō Shinjitai–Kyūjitai variant mapping (derived from Agency for Cultural Affairs table) |
| `OpenJLPT` N5–N1 + meta | CC-BY-SA-4.0 | Unofficial JLPT N5–N1 classification via `jmdict_id` |
| `y0unglewis/japanese-vocabulary-database` `main` (`prototypes/n3/`) | Repo code license pending; JMdict pointers CC-BY-SA-4.0 | 50 AI-reviewed N3 seed senses (`49` unique JMdict entries) → `viStatus: "ai-reviewed"` |
| `y0unglewis/japanese-vocabulary-database` PR #4 (`dcd9aaaa...`, `enrichment/n3/batch-01..29.tsv`) | Glosses/examples CC-BY-SA-4.0 per PR #4 `NOTICE.md`; open draft, repo code license pending | N3 Beta.4 AI-generated draft senses → `viStatus: "ai-generated"` (all `*.held.tsv` and Irodori/textbook files excluded) |

## 2. Measured Compile Statistics (`data/compiled/audit-report.json`)

- **Schema version:** `2` (`128` gzipped vocab shards + `16` gzipped kanji shards + `131,072`-byte `bloom.bin`)
- **Build time:** `13.43 s`
- **JMdict entries scanned:** `219,579` → **admitted:** `30,604`
- **Vietnamese definitions:** **`2,299` entries / `2,324` senses**
  - `human-reviewed`: `0`
  - `imported`: `0`
  - `ai-reviewed`: `49` entries (50 senses, `main` seed)
  - `ai-generated`: `2,250` entries (PR #4 Beta.4 `batch-01..29.tsv`)
  - `unavailable`: `28,305` entries (explicitly shown as unavailable — zero fabricated definitions)
- **Vietnamese coverage by JLPT:** `N5: 9`, `N4: 34`, `N3: 1,928`, `N2: 213`, `N1: 115`, `unclassified: 0`
- **Compiled JLPT totals:** `N5: 669`, `N4: 626`, `N3: 2,324`, `N2: 1,725`, `N1: 3,038`, `unclassified: 22,222`
- **Kanji Sino-Vietnamese coverage:** **`11,186` / `13,108` kanji (85.3%)**
  - `kanjidic2`: `11,068`
  - `unihan-direct`: `3,583`
  - `unihan-variant`: `35`
  - `joyo-variant`: `0` (all covered directly by KANJIDIC2; Jōyō variants still retained on `variants` field)
  - Verified regression kanji: `学` (`học`, variant `學`), `国` (`quốc`, variant `國`), `語` (`ngữ`), `駅` (`dịch`), `食` (`thực`), `夜` (`dạ`), `行` (`hành`, `hàng`).

## 3. Excluded Sources & Licensing Notes

- Commercial textbook editions (*Minna no Nihongo*, *Mimikara*, *Soumatome*, *Hajimete Tango*, *Shin Kanzen Master*, *Speed Master*) and Irodori textbook files are **excluded**.
- `open-anki-jlpt` (upstream data rights pending) and all JVD PR #4 `*.held.tsv` held rows are **excluded**.
- Yakou source code remains `UNLICENSED`; third-party datasets stay isolated in `data/compiled/` and `public/dictionary/` with attributions in [data/ATTRIBUTION.md](../data/ATTRIBUTION.md).
- Pending owner/legal review: repository code license for `y0unglewis/japanese-vocabulary-database`, CC BY-SA 4.0 dataset packaging alongside proprietary Yakou code, and human linguistic QA of AI-reviewed/AI-generated Vietnamese glosses.

## 4. Phase 5.1 Live Audit (`y0unglewis/japanese-vocabulary-database`)

Checked live via GitHub API on 2026-12-29:

- Repository visibility: public; `licenseInfo: null` (code license still pending owner approval).
- Open PRs: only Draft PR #4 (`feat/phase-4-n3-enrichment`, updated 2026-12-27), already audited and ingested as `2,250` `ai-generated` N3 draft entries (excluding all `*.held.tsv` and textbook/Irodori files).
- Merged baseline PRs (`#1`, `#2`, `#3`, `#5`, `#6`) contain the `50` prototype AI-reviewed N3 seed senses (`49` unique JMdict entries).
- No new N5, N4, or N2 Vietnamese definition datasets are published yet; Yakou therefore keeps those `28,305` entries explicitly marked `unavailable` and never fabricates verified Vietnamese definitions.
