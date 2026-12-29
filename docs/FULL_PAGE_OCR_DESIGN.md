# Full-Page Manga OCR Design (Phase 5.3 Preparation)

Status: **Design & contract ready** (`TextRegionDetector` interface + `ManualRegionDetector` fallback implemented in `packages/ocr-engine/src/region-detector.ts`). Automatic speech-bubble detection and polished on-page translation overlays are **not** yet implemented and are reserved for Phase 5.3.

## 1. Decoupled Detection Contract

```text
Image / Visible Tab
   │
   ▼
TextRegionDetector (swappable)
   ├── ManualRegionDetector (current production default & permanent fallback)
   ├── HeuristicRegionDetector (future candidate: lightweight Canvas/OpenCV.js contours)
   └── OnnxBubbleDetector (future candidate: optional user-downloaded ONNX model)
   │
   ▼  TextRegionCandidate[] (x, y, width, height, orientationHint, source)
Numbered Batcher (`planBatchedSheets` + `sortRegionsReadingOrder`)
   │
   ▼
OcrProvider (`TesseractOcrProvider` local | `GeminiVisionOcrProvider` opt-in BYOK)
```

Detection is strictly decoupled from recognition so users can always inspect, resize, delete, reorder, or fall back to manual crops.

## 2. Browser-Local Detection & Recognition Feasibility Evaluation

| Candidate | License | Approx. Size | Browser / MV3 Feasibility | Decision |
| --- | --- | --- | --- | --- |
| **Tesseract.js (`jpn` + `jpn_vert` `4.0.0_best_int`)** | Apache-2.0 / MIT | `15.14 MB` bundled | Works offline in MV3 with `'wasm-unsafe-eval'`; single worker `~110–250 MB` RSS | **Implemented (default local)** |
| **Pure Canvas/JS connected-component bubble detector** | Yakou proprietary (inspired by Tamkun MIT) | `< 30 KB` | Fast, zero WASM overhead, deterministic; struggles on borderless/screentone SFX | **Recommended first step for Phase 5.3** |
| **OpenCV.js (WASM build)** | Apache-2.0 | `~8–11 MB` raw (`~3 MB` gzip) | Heavy initial compile; useful only for adaptive contour bubble finding if Canvas heuristics fall short | Defer unless Canvas detector misses target recall |
| **`manga-ocr` (Transformer ViT + BERT, ONNX/Transformers.js)** | Apache-2.0 | `~180–450 MB` quantized ONNX | Too large to bundle in an MV3 extension; high RAM on Android tablets; would require optional user-consented local model download + IndexedDB/OPFS cache | **Deferred — do not bundle** |
| **Comic-Text-Detector (ONNX)** | GPL-3.0 upstream check needed | `~45–90 MB` | Verify upstream model license compatibility with proprietary Yakou before any adoption | **Do not integrate without legal review** |

## 3. Planned Phase 5.3 On-Page Translation Overlays

1. **Closed/open Shadow DOM overlay layer** positioned strictly over the user-activated manga image container (using DPR-normalized coordinates).
2. **Bubble-adjacent non-overlapping placement** (concept adapted from Tamkun's `find_adjacent_slot`) so original Japanese text remains readable when hovered or toggled.
3. **Interactive token mining:** clicking a translated bubble opens the compact Yakou `DictionaryResultView` with local furigana, Vietnamese/English meanings, Hán Việt, and quick-save to Lexicon/FSRS while preserving region provenance and optional `≤ 512 KB` cropped region image attachment.
4. **Strict privacy guard:** automatic detection runs strictly **locally**; external Gemini Vision transmission still requires explicit per-session opt-in (`externalImageConsent`) and user-triggered action.
