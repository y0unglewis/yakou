import type { RubySegment } from '@yakou/shared-types';
import { isKanji, toHiragana } from './normalize.js';

/**
 * Aligns a Japanese headword containing kanji with its kana reading so okurigana
 * stays outside <rt> tags (e.g., 食べる / たべる -> [{text:'食',reading:'た'},{text:'べる'}]).
 */
export function buildRubySegments(headword: string, reading: string): RubySegment[] {
  if (!headword || !reading) return [{ text: headword }];

  const hiraReading = toHiragana(reading);
  if (toHiragana(headword) === hiraReading) {
    return [{ text: headword }];
  }

  const chars = Array.from(headword);
  if (!chars.some((ch) => isKanji(ch))) {
    return [{ text: headword }];
  }

  // Split headword into alternating kanji and non-kanji chunks
  const chunks: Array<{ text: string; isKanji: boolean }> = [];
  for (const ch of chars) {
    const kanji = isKanji(ch);
    const last = chunks[chunks.length - 1];
    if (last && last.isKanji === kanji) {
      last.text += ch;
    } else {
      chunks.push({ text: ch, isKanji: kanji });
    }
  }

  // Trim matching leading non-kanji prefix and trailing non-kanji suffix
  const segments: RubySegment[] = [];
  let rCursor = 0;
  let rEnd = hiraReading.length;
  let startChunk = 0;
  let endChunk = chunks.length - 1;

  const prefixSegments: RubySegment[] = [];
  const suffixSegments: RubySegment[] = [];

  if (startChunk <= endChunk && !chunks[startChunk]!.isKanji) {
    const lit = toHiragana(chunks[startChunk]!.text);
    if (hiraReading.startsWith(lit)) {
      prefixSegments.push({ text: chunks[startChunk]!.text });
      rCursor += lit.length;
      startChunk += 1;
    }
  }

  if (endChunk >= startChunk && !chunks[endChunk]!.isKanji) {
    const lit = toHiragana(chunks[endChunk]!.text);
    if (hiraReading.slice(rCursor, rEnd).endsWith(lit)) {
      suffixSegments.unshift({ text: chunks[endChunk]!.text });
      rEnd -= lit.length;
      endChunk -= 1;
    }
  }

  // Recursively align remaining middle chunks
  const middle = chunks.slice(startChunk, endChunk + 1);
  const middleReading = hiraReading.slice(rCursor, rEnd);

  if (middle.length === 0) {
    return [...prefixSegments, ...suffixSegments];
  }

  if (middle.length === 1) {
    const only = middle[0]!;
    if (only.isKanji && middleReading) {
      return [...prefixSegments, { text: only.text, reading: middleReading }, ...suffixSegments];
    }
    return [...prefixSegments, { text: only.text }, ...suffixSegments];
  }

  let mPos = 0;
  let ok = true;
  for (let i = 0; i < middle.length; i++) {
    const chunk = middle[i]!;
    if (!chunk.isKanji) {
      const lit = toHiragana(chunk.text);
      const found = middleReading.indexOf(lit, mPos);
      if (found === -1) {
        ok = false;
        break;
      }
      segments.push({ text: chunk.text });
      mPos = found + lit.length;
    } else {
      const next = middle[i + 1];
      if (next && !next.isKanji) {
        const nextLit = toHiragana(next.text);
        const found = middleReading.indexOf(nextLit, mPos + 1);
        if (found === -1) {
          ok = false;
          break;
        }
        segments.push({ text: chunk.text, reading: middleReading.slice(mPos, found) });
        mPos = found;
      } else {
        segments.push({ text: chunk.text, reading: middleReading.slice(mPos) });
        mPos = middleReading.length;
      }
    }
  }

  if (!ok) {
    // Fallback: apply reading across the entire remaining middle span
    return [
      ...prefixSegments,
      { text: middle.map((c) => c.text).join(''), reading: middleReading },
      ...suffixSegments,
    ];
  }

  return [...prefixSegments, ...segments, ...suffixSegments];
}
