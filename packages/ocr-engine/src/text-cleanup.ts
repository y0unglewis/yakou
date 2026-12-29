const CJK_OR_KANA =
  '[\u3000-\u303F\u3040-\u309F\u30A0-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]';
const INTER_CJK_SPACE_RE = new RegExp(`(${CJK_OR_KANA})[ \\t\\u3000]+(?=${CJK_OR_KANA})`, 'g');

/**
 * Cleans typical Tesseract Japanese OCR spacing artifacts without fabricating missing characters.
 */
export function cleanJapaneseOcrText(raw: string): string {
  if (!raw) return '';
  let text = raw.replace(/\r\n?/g, '\n');
  // Collapse horizontal spaces inserted by Tesseract between Japanese glyphs
  text = text.replace(INTER_CJK_SPACE_RE, '$1');
  // Run a second pass for adjacent pairs
  text = text.replace(INTER_CJK_SPACE_RE, '$1');
  // Trim each line and drop empty trailing/leading lines
  const lines = text
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter((line) => line.length > 0);
  return lines.join('\n').trim();
}

/**
 * Normalizes text purely for Character Error Rate (CER) evaluation (NFC + remove whitespace).
 */
export function normalizeForCer(text: string): string {
  return text.normalize('NFC').replace(/[\s\u3000]+/g, '');
}

/**
 * Computes exact Levenshtein distance between two Unicode code-point arrays.
 */
export function levenshteinDistance(a: string, b: string): number {
  const s = Array.from(a);
  const t = Array.from(b);
  const m = s.length;
  const n = t.length;
  if (m === 0) return n;
  if (n === 0) return m;

  let prev = new Uint32Array(n + 1);
  let curr = new Uint32Array(n + 1);
  for (let j = 0; j <= n; j += 1) prev[j] = j;

  for (let i = 1; i <= m; i += 1) {
    curr[0] = i;
    const sc = s[i - 1];
    for (let j = 1; j <= n; j += 1) {
      const cost = sc === t[j - 1] ? 0 : 1;
      const del = prev[j]! + 1;
      const ins = curr[j - 1]! + 1;
      const sub = prev[j - 1]! + cost;
      curr[j] = del < ins ? (del < sub ? del : sub) : ins < sub ? ins : sub;
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }

  return prev[n]!;
}

/**
 * Character Error Rate (CER) = editDistance(reference, hypothesis) / max(1, len(reference)).
 */
export function computeCer(reference: string, hypothesis: string): number {
  const ref = normalizeForCer(reference);
  const hyp = normalizeForCer(hypothesis);
  if (ref.length === 0) return hyp.length === 0 ? 0 : 1;
  return levenshteinDistance(ref, hyp) / ref.length;
}
