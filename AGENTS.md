# Yakou (夜行) — Agent & Development Workflow Guide

Repository: `https://github.com/y0unglewis/yakou`  
Distribution status: Proprietary (`UNLICENSED`), local-first, zero recurring operational cost.

This document defines the mandatory Git, GitHub, security, and verification rules for **all** future Yakou development tasks.

## 1. Mandatory Git & GitHub Workflow

1. **Never keep completed phases exclusively in local commits.**
2. **Commit logically related changes at meaningful implementation milestones** using descriptive, scoped commit messages (e.g., `feat(ocr): ...`, `fix(storage): ...`, `test(e2e): ...`, `chore(workflow): ...`).
3. **Push completed milestones to GitHub regularly** on feature branches (e.g., `feat/foundation-dictionary`).
4. **Create or update a Draft Pull Request targeting `develop`** for every active milestone branch.
   - Include: changed files/areas, implementation details, actual verified test/build results, and known limitations.
   - Never fabricate test results, benchmarks, or completed features.
5. **Do not merge PRs without explicit user approval.**
6. **Never force-push, rewrite shared history, or push directly to `main`.**
7. **Before pushing**, inspect `git status` and tracked files and run the secret scanner (`node scripts/scan-secrets.mjs`).
8. **Do not deploy or publish** the Chrome extension or web application without explicit user instruction.

## 2. Security, Privacy & Data Hygiene

- Never commit API keys, tokens, credentials, `.env*` files, private vocabulary, reading history, personal data, or local browser profiles.
- Never commit unauthorized or copyrighted datasets/books/manga pages.
- Never add developer-embedded shared API keys, unofficial scraping endpoints, or paid mandatory services.
- Preserve Chrome Manifest V3 least-privilege rules (`permissions: ['storage', 'activeTab', 'scripting']`, strict `TRUSTED_CONTEXTS` isolation, exact sender validation, no `eval`/`innerHTML`/`dangerouslySetInnerHTML`, minimum CSP `'wasm-unsafe-eval'` only for bundled WASM).
- Gemini BYOK remains extension-only (`apps/web` must not include Gemini API key inputs or Gemini Vision uploads).

## 3. Reproducible Assets & Licensing

Keep large or generated assets **out of Git** and strictly reproducible via scripts:

- Dictionary shards & Bloom filter (`apps/*/public/dictionary/`):
  - Full build: `pnpm run dict:fetch` then `pnpm run dict:build`
  - CI/seed build: `pnpm run dict:build:seed`
- Local OCR worker, WASM cores & Japanese traineddata (`apps/*/public/ocr/`):
  - Sync from lockfile-pinned npm packages with SHA-256 manifest: `pnpm run ocr:sync`
- Preserve third-party licenses separately from proprietary Yakou source code (`"private": true`, `"license": "UNLICENSED"`). Never add an open-source license header to proprietary Yakou code.
- Keep `tesseract.js: false` in `pnpm-workspace.yaml` `allowBuilds` (disables unnecessary postinstall execution).

## 4. Verification Checklist Before Pushing Milestones

Run and report **actual** results:

1. `pnpm run ocr:sync` (when OCR assets/deps change or on a fresh checkout)
2. `pnpm run build` (all workspace packages, extension, web)
3. `pnpm run typecheck` (strict TypeScript across all targets)
4. `pnpm run lint` (0 errors)
5. `pnpm run test` (Vitest unit & integration tests)
6. `pnpm exec playwright test` (when browser/UI/extension behavior changes)
7. `node scripts/scan-secrets.mjs` (must pass before `git push`)

## 5. Required Delivery Summary

After completing any milestone or phase, report:

- Branch name
- Final commit SHA
- Draft PR URL (targeting `develop`)
- Actual test, build, and secret-scan results
- Remaining limitations
