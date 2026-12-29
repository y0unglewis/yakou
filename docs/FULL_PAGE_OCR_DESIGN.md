# Full-Page Manga OCR Design & Phase 5.3 Implementation

Status: **Implemented in Phase 5.3** (`CanvasRegionDetector` in `packages/ocr-engine/src/canvas-region-detector.ts`, `computeAdjacentOverlayPlacements` in `packages/ocr-engine/src/overlay-layout.ts`, multi-region Manga Studio overlays in `apps/web/src/MangaWorkspace.tsx`, and on-demand Shadow DOM web overlay in `apps/extension/entrypoints/yakou-manga-overlay.content.tsx`). Manual crop (`ManualRegionDetector`) remains the permanent fallback.

## 1. Decoupled Detection Contract

```text
Image / Visible Tab
   │
   ▼
TextRegionDetector (swappable)
   ├── CanvasRegionDetector (Phase 5.3 default auto-detect — pure Canvas RGBA)
   ├── ManualRegionDetector (permanent manual crop/resize/reorder fallback)
   └── OnnxBubbleDetector (deferred — only if real-world manga demands heavier models)
   │
   ▼  TextRegionCandidate[] (x, y, width, height, orientationHint, source)
Numbered Batcher (`planBatchedSheets` + `sortRegionsReadingOrder`)
   │
   ▼
OcrProvider (`TesseractOcrProvider` local | `GeminiVisionOcrProvider` opt-in BYOK)
   │
   ▼
Overlay Layout (`computeAdjacentOverlayPlacements` + `panel-fallback`)
```

Detection is strictly decoupled from recognition so users can always inspect, resize, delete, reorder, or fall back to manual crops.

## 2. Browser-Local Detection & Recognition Evaluation

| Candidate | License | Approx. Size | Browser / MV3 Feasibility | Decision |
| --- | --- | --- | --- | --- |
| **Tesseract.js (`jpn` + `jpn_vert` `4.0.0_best_int`)** | Apache-2.0 / MIT | `15.14 MB` bundled | Works offline in MV3 with `'wasm-unsafe-eval'`; single worker `~110–250 MB` RSS | **Implemented (default local)** |
| **Pure Canvas/JS connected-component bubble detector** | Yakou proprietary (inspired by Tamkun MIT) | `< 30 KB` | Fast (`28.7 ms` mean), zero WASM overhead, `97.7%` F1 on 21 synthetic bubbles; weaker on stylized SFX/screentones | **Implemented in Phase 5.3** |
| **OpenCV.js (WASM build)** | Apache-2.0 | `~8–11 MB` raw (`~3 MB` gzip) | Heavy initial compile; unnecessary given pure Canvas detector F1 | **Not needed / deferred** |
| **`manga-ocr` (Transformer ViT + BERT, ONNX/Transformers.js)** | Apache-2.0 | `~180–450 MB` quantized ONNX | Too large to bundle in an MV3 extension; high RAM on Android tablets | **Deferred — do not bundle** |
| **Comic-Text-Detector (ONNX)** | GPL-3.0 upstream check needed | `~45–90 MB` | Verify upstream model license compatibility with proprietary Yakou before any adoption | **Do not integrate without legal review** |

## 3. Phase 5.3.1 Full-Page & 20-Page Browser Memory Benchmarks

### Full-Page Synthetic Manga Benchmark (`scripts/benchmark-manga-fullpage.mjs`)

6 original synthetic multi-bubble manga pages (**21 ground-truth regions**: white & dark bubbles, vertical RTL columns, horizontal narration/dialogue):

| Metric | Result |
| --- | --- |
| Detection `low` | P `95.5%` / R `100.0%` / F1 `97.7%` / RTL order `92.9%` / `97.6 ms` |
| Detection `medium` (default) | P `95.5%` / R `100.0%` / F1 `97.7%` / RTL order `92.9%` / `60.3 ms` |
| Detection `high` | P `65.6%` / R `100.0%` / F1 `79.3%` / RTL order `92.9%` / `58.4 ms` |
| OCR CER (`original` vs 2× preprocessed) | `6.71%` (`234.9 ms`) vs `8.00%` (`268.8 ms`) — **18/18 white bubbles `0.00%` raw** |
| Dark bubbles (3 samples, uninverted → inverted) | `45.5% → 9.1%`, `40.0% → 0.0%`, `55.6% → 0.0%` |
| Batch JPEG (`q=0.86`) — 1 / 4 / 8 / 14 regions | `1` sheet (`5.8 KB`, ~`452` tok) / `1` (`24.7 KB`, ~`494`) / `2` (`52.1 KB`, ~`988`) / `3` (`95.4 KB`, ~`1510`) |
| Overlay placement non-overlap | `21 / 21` adjacent non-overlapping (`100.0%`), `0` `panel-fallback` |
| Peak Node RSS (benchmark-only: 6 pages + 2 workers held at once) | `1337.6 MB` |

### Sequential 20-Page Browser Memory Benchmark (`scripts/benchmark-manga-memory.mjs`)

Real headless Chromium against built `apps/web/dist` with CDP `HeapProfiler.collectGarbage` + `Performance.getMetrics` after each page:

| Viewport | Cold Page 1 (OCR / det) | Warm Mean 2–20 (OCR / det) | Peak JS Heap | Retained JS Heap (p1 → p10 → p20) | Delta | Max `<canvas>` | Overflow |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Desktop `1280×800` | `1616.7 ms` / `793.0 ms` | `1037.4 ms` / `392.1 ms` | `6.16 MB` | `5.45 → 5.96 → 6.16 MB` | `+0.71 MB` | `0` | `0 / 20` |
| Tablet `768×1024` | `482.4 ms` / `161.2 ms` | `346.7 ms` / `120.3 ms` | `6.21 MB` | `5.52 → 6.06 → 6.21 MB` | `+0.69 MB` | `0` | `0 / 20` |

> Note: `JSHeapUsedSize` measures V8 heap retention only; Tesseract.js WASM linear memory lives outside V8 heap inside the single dedicated worker. Live Gemini Vision API latency, accuracy, and token usage remain **unverified** (requires a user-owned API key and explicit authorization).

## 4. Phase 5.3 On-Page Translation Overlays (Implemented)

1. **Open Shadow DOM overlay layer** (`yakou-manga-overlay.content.tsx`, `registration: 'runtime'`, `matches: []`) injected strictly on user request via trusted `PUSH_MANGA_OVERLAY_TO_TAB` with `expectedOrigin` verification.
2. **Bubble-adjacent non-overlapping placement** (`computeAdjacentOverlayPlacements`) with `Immersion`, `Bilingual`, and `Translation` modes, hide/show all, per-region reveal original, and automatic `panel-fallback`.
3. **Interactive token mining:** clicking any Japanese text opens compact Yakou `DictionaryResultView` with local furigana, Vietnamese/English meanings, Hán Việt, and quick-save to Lexicon/FSRS while preserving region provenance and optional `≤ 512 KB` cropped region image attachment.
4. **Stale overlay cleanup & privacy:** removes overlay on `pagehide`, `popstate`, `hashchange`, or Escape. Automatic detection runs strictly **locally**; external Gemini Vision transmission still requires explicit `externalImageConsent` and user-triggered action.
