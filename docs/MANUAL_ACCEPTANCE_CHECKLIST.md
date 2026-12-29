# Yakou (夜行) — Manual Acceptance Checklist (Phase 5.3.1)

**Unpacked Extension Build Path:**  
`C:\Users\LEWIS\.gemini\antigravity\scratch\yakou\apps\extension\.output\chrome-mv3`

Load via Chrome `chrome://extensions` → enable **Developer mode** → **Load unpacked** → select the folder above (click **Reload** after rebuilding).

> Do **not** publish to Chrome Web Store. All core dictionary, OCR, FSRS, Reader, and Anki TSV features work locally with zero paid API keys.

---

## 1. Japanese Website Dictionary Lookup
- [ ] Open a Japanese webpage (e.g., news article or Japanese blog).
- [ ] Open Yakou popup → click **"Bật Yakou trên trang này"** (verify no automatic injection happens before user activation).
- [ ] Select a Japanese word (e.g. `食べる`, `静かな夜`, `図書館`).
- [ ] Verify compact Shadow DOM popup displays: headword, furigana, reading, Vietnamese meaning, English meaning, inline Hán Việt, JLPT badge, and single missing-VI notice when applicable.
- [ ] Verify selecting text inside a `<input type="password">` field does **not** trigger the popup.
- [ ] Click **Save** → confirm word appears in Extension Options → **Lexicon** without duplicates.

## 2. Single-Region & Multi-Region OCR
- [ ] Open Yakou popup → click **"Chụp vùng OCR"** → drag a rectangle over a Japanese region → verify crop opens in `options.html#ocr`.
- [ ] Run **OCR** on a single region (default preset **`Ảnh gốc + lề trắng`**).
- [ ] In **Yakou Studio → Manga**, upload a multi-bubble PNG/JPEG/WebP, click **"Tự động phát hiện vùng chữ"**, verify boxes appear, resize one box with the corner handle, reorder with `↑`/`↓`, delete an unwanted box, and draw one manual box.
- [ ] Click **"OCR tất cả"** and confirm all recognized regions populate in reading order.
- [ ] Edit one region's text manually, re-run **"OCR tất cả"**, and confirm the manually edited region is **preserved** (not overwritten) and stale translations clear on edit.

## 3. Real Vertical Manga Text
- [ ] Test a real vertical manga speech bubble (e.g. multi-column RTL dialogue such as `人はみな / 誰にも見せぬ自分を / 持っている`).
- [ ] Verify **original** preset first; if font is stylized/screentoned, click **"Thử lại bộ lọc khác"** to cycle `manga-vertical` / adaptive threshold.
- [ ] Verify raw OCR output remains viewable separately from user-edited text.
- [ ] Test a **dark speech bubble** (white text on dark background) and confirm automatic inversion fires on `Ảnh gốc + lề trắng` (or explicit `Chữ trắng nền tối` preset).

## 4. Full-Page Detection & 24-Region Cap Visibility
- [ ] Run **"Tự động phát hiện vùng chữ"** on a full manga page with `low`, `medium`, and `high` sensitivity.
- [ ] On a dense page yielding > 24 regions, verify the truncation warning banner clearly displays `X/Y vùng` and offers **"Quét lại tối đa 48 vùng"** (no silent discarding).
- [ ] Test rotating an image (`Xoay: 90°`) and verify region boxes rotate cleanly to stay aligned with the image.

## 5. Local & Hybrid OCR
- [ ] Disconnect network (or DevTools → Offline) and verify Local Tesseract.js OCR continues working cleanly in both Extension (`options.html#ocr`) and Web Studio (**Manga**).
- [ ] Verify **Yakou Studio (web)** contains **zero** Gemini API key inputs and stays strictly Local OCR + Chrome Built-in Translator only.
- [ ] Verify in `options.html#ocr` that with OCR mode = **`local`**, zero external Vision requests are allowed.

## 6. Gemini Vision BYOK Setup (Optional — Requires User-Owned API Key)
- [ ] *Do not share or commit your key.*
- [ ] Open Extension Options → **Dịch thuật**, enter your own Gemini API key (session-only, `TRUSTED_CONTEXTS`), grant `generativelanguage.googleapis.com` optional host permission, run **Test Connection**, and manually select a supported model.
- [ ] Verify **`externalImageConsent`** (sending IMAGES) is **separate** from text translation consent and starts **OFF**.
- [ ] Switch OCR mode to **Hybrid** or **Gemini Vision**, enable image consent explicitly, select specific region checkboxes in `options.html#ocr`, and test **Chỉ chép chữ** vs **Chép & Dịch**.
- [ ] Verify no numeric AI confidence score is fabricated (uncertainty shows via `uncertain` / reason note).
- [ ] If any region fails/misses or hits HTTP 429, confirm the retry button rebuilds and sends **only missing/failed regions** (never resending succeeded or user-edited regions) and reports `apiRequestCount / logicalBatchCount`.
- [ ] Verify changing image/region/crop/orientation clears outdated retry state.
- [ ] Remove the key via **Clear Key** and verify Vision requests are immediately blocked again.

## 7. Overlay Scrolling, Zoom, Navigation & Recapture
- [ ] Capture a manga region from a scrollable webpage tab (`options.html#ocr`), run OCR, click **"Hiển thị Overlay lên trang gốc"**.
- [ ] Scroll down/up on the source webpage → verify overlay cards move cleanly with the anchored image / document (not stuck at fixed viewport Y).
- [ ] Switch overlay modes: **Immersion**, **Bilingual**, and **Translation**; toggle **Ẩn/Hiện** and per-region **Gốc/Ẩn gốc**.
- [ ] Click Japanese text inside an overlay card → confirm local dictionary lookup opens.
- [ ] Trigger browser zoom or resize significantly (when unanchored) OR replace the `<img>` `src` → confirm on-image cards hide cleanly and the **Bảng kết quả** accessible fallback + **Đóng & chụp lại** prompt appears.
- [ ] Navigate to another route (including SPA `pushState` or reload) on the **same origin** → verify the overlay automatically disappears and pushing stale OCR results from `options.html#ocr` is rejected.
- [ ] Press `Esc` or `×` to dismiss manually.

## 8. Vocabulary Mining & FSRS
- [ ] From Manga Studio or the extension overlay, click a recognized Japanese word, optionally toggle local cropped image attachment (`≤ 512 KB`), optionally check **Thêm vào bộ thẻ**, and save.
- [ ] Open **Yakou Studio → Learn**, verify the card appears in the selected deck without creating duplicates on repeated saves.
- [ ] Complete a study session with **Again / Hard / Good / Easy**, test **Undo**, reload offline, and confirm FSRS scheduling and review history persist.
- [ ] Verify editing a saved vocabulary item does **not** wipe its FSRS review history.

## 9. Anki TSV Export
- [ ] Open **Yakou Studio → Lexicon / Learn** → export **Anki TSV**.
- [ ] Inspect the downloaded `.tsv` file: verify all 13 columns (`Japanese`, `Reading`, `Furigana`, `SinoVietnamese`, `Vietnamese`, `English`, `PartOfSpeech`, `JLPT`, `ExampleJapanese`, `ExampleVietnamese`, `ExampleEnglish`, `Source`, `Tags`), zero API keys/secrets, and UTF-8 Japanese rendering.
- [ ] Optional: import the `.tsv` into desktop Anki and verify field mapping.
