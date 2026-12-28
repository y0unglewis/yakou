# Yakou (夜行 — Dạ Hành)

> A quiet journey into Japanese.

Local-first, offline-first Japanese immersion learning platform for Vietnamese learners (JLPT N5–N1), consisting of one **Chrome Manifest V3 Extension** and one **Yakou Studio Web Application**.

- **Zero recurring operational cost** — no mandatory backend, database, subscriptions, ads, or shared API keys.
- **Local-first & privacy-first** — dictionary lookup, morphological analysis, Furigana, Sino-Vietnamese readings, and vocabulary storage run locally on the user's device.
- **Independent project** — not a replacement for Nihongo Journey.
- **Proprietary code notice** — Yakou source code is `UNLICENSED` (no open-source license added). Third-party datasets retain their own licenses; see [data/ATTRIBUTION.md](data/ATTRIBUTION.md) and [docs/DATA_SOURCES.md](docs/DATA_SOURCES.md).

## Monorepo Structure

```text
yakou/
├── apps/
│   ├── extension/          # WXT + React + Manifest V3 browser extension
│   └── web/                # Yakou Studio (Vite + React static PWA)
├── packages/
│   ├── shared-types/       # Shared TS contracts, Zod schemas, i18n (vi/en/ja)
│   ├── japanese-engine/    # Normalization, deinflection, furigana, tokenizer
│   ├── dictionary/         # Lazy sharded dictionary engine with LRU cache
│   ├── storage/            # Dexie IndexedDB v1->v2 schema, CRUD, JSON v1 portability
│   └── ui/                 # Nocturnal design tokens & safe React components
├── data/
│   ├── ATTRIBUTION.md      # Third-party dataset attributions
│   ├── sources.lock.json   # Pinned SHA-256 hashes of fetched upstream datasets
│   └── seed/               # Committed real subset seed pack for CI/offline smoke builds
├── scripts/                # Dictionary pipeline, icon generator, benchmark, secret scan
├── docs/                   # Architecture, roadmap, security, data sources, zero-cost policy
└── tests/                  # Vitest unit/integration tests and Playwright E2E tests
```

## Quick Start

```bash
pnpm install
pnpm run icons:generate
pnpm run dict:fetch          # Downloads JMdict_e, KANJIDIC2, Unihan, OpenJLPT, JVD N3 seed
pnpm run dict:build          # Compiles 64 vocab shards + 16 kanji shards to data/compiled & apps/*/public/dictionary
# Or offline/CI seed build:
pnpm run dict:build:seed

pnpm run typecheck
pnpm run lint
pnpm run test
pnpm run build
pnpm run scan:secrets
```

## Documentation

- [Architecture](docs/ARCHITECTURE.md)
- [Roadmap](docs/ROADMAP.md)
- [Security](docs/SECURITY.md)
- [Data Sources & Audit](docs/DATA_SOURCES.md)
- [Zero-Cost Policy](docs/ZERO_COST_POLICY.md)
- [Project Status](docs/PROJECT_STATUS.md)
