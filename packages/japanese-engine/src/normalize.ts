const JAPANESE_CHAR_RE = /[\u3040-\u309f\u30a0-\u30ff\u3400-\u4dbf\u4e00-\u9faf\uf900-\ufaff々ー]/;
const KANJI_GLOBAL_RE = /[\u3400-\u4dbf\u4e00-\u9faf\uf900-\ufaff々]/g;
const KANA_ONLY_RE = /^[\u3040-\u309f\u30a0-\u30ffー・\s]+$/;
const SENTENCE_PUNCT_RE = /[。？！?!；;、,]/;

// Strip zero-width joiners/spaces, NFKC-normalize full-width ASCII & half-width katakana,
// and collapse repeated whitespace.
export function normalizeJapaneseText(input: string): string {
  return input
    .replace(/[\u200b-\u200f\u2060\ufeff]/g, '')
    .normalize('NFKC')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeLookupKey(input: string): string {
  return toHiragana(normalizeJapaneseText(input)).replace(/\s+/g, '');
}

export function toHiragana(input: string): string {
  return input.replace(/[\u30a1-\u30f6]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0x60));
}

export function toKatakana(input: string): string {
  return input.replace(/[\u3041-\u3096]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) + 0x60));
}

export function containsJapanese(input: string): boolean {
  return JAPANESE_CHAR_RE.test(input);
}

export function isKanji(ch: string): boolean {
  const code = ch.codePointAt(0);
  if (code == null) return false;
  return (
    (code >= 0x3400 && code <= 0x4dbf) ||
    (code >= 0x4e00 && code <= 0x9faf) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    code === 0x3005 // 々
  );
}

export function isKanaOnly(input: string): boolean {
  if (!input) return false;
  return KANA_ONLY_RE.test(input);
}

export function extractKanji(input: string): string[] {
  const matches = input.match(KANJI_GLOBAL_RE);
  return matches ? [...new Set(matches)] : [];
}

/**
 * Distinguishes selecting a single vocabulary item (possibly inflected) from selecting
 * a phrase/sentence. Phase 1 treats sentence lookup and sentence translation separately.
 */
export function isLikelySentence(rawInput: string): boolean {
  const text = normalizeJapaneseText(rawInput);
  if (!text) return false;
  if (SENTENCE_PUNCT_RE.test(text) && text.length >= 4) return true;
  if (text.length >= 16) return true;
  // Multiple particle-separated segments (e.g., 私は本を読む)
  const particleBreaks = text.match(/(?:から|まで|[はがをにでへと])/g);
  if (particleBreaks && particleBreaks.length >= 2 && text.length >= 8) return true;
  return false;
}

/**
 * Extracts a clean surrounding sentence containing `selectedText` from a paragraph string.
 */
export function extractSurroundingSentence(paragraph: string, selectedText: string): string {
  const cleanPara = normalizeJapaneseText(paragraph);
  const cleanSel = normalizeJapaneseText(selectedText);
  if (!cleanPara) return cleanSel;
  if (cleanPara.length <= 240 && !cleanPara.includes('。')) return cleanPara;

  const idx = cleanPara.indexOf(cleanSel);
  if (idx === -1) return cleanPara.slice(0, 240);

  let start = idx;
  while (start > 0 && !/[。！？!?\n]/.test(cleanPara[start - 1] ?? '')) {
    start -= 1;
  }
  let end = idx + cleanSel.length;
  while (end < cleanPara.length && !/[。！？!?\n]/.test(cleanPara[end] ?? '')) {
    end += 1;
  }
  if (end < cleanPara.length && /[。！？!?]/.test(cleanPara[end] ?? '')) {
    end += 1;
  }
  return cleanPara.slice(start, end).trim().slice(0, 400);
}
