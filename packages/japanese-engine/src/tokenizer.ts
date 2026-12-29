import type { TokenSegment } from '@yakou/shared-types';
import { containsJapanese, normalizeJapaneseText } from './normalize.js';

export interface TokenMatch {
  found: boolean;
  entryId?: string;
  baseForm?: string;
  reading?: string;
}

const PARTICLES = new Set(['は', 'が', 'を', 'に', 'で', 'へ', 'と', 'の', 'も', 'や', 'か', 'ね', 'よ', 'から', 'まで']);

/**
 * Longest-match local tokenizer supporting inflected spans up to `maxSpanLength` chars.
 */
export async function tokenizeJapanese(
  rawText: string,
  lookupSpan: (span: string) => Promise<TokenMatch | null>,
  maxSpanLength = 14,
): Promise<TokenSegment[]> {
  const text = normalizeJapaneseText(rawText);
  if (!text) return [];

  const chars = Array.from(text);
  const tokens: TokenSegment[] = [];
  let i = 0;

  while (i < chars.length) {
    const ch = chars[i]!;
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }

    if (!containsJapanese(ch)) {
      let end = i + 1;
      while (end < chars.length && !containsJapanese(chars[end]!) && !/\s/.test(chars[end]!)) {
        end += 1;
      }
      tokens.push({
        surface: chars.slice(i, end).join(''),
        start: i,
        end,
        found: false,
      });
      i = end;
      continue;
    }

    const maxEnd = Math.min(chars.length, i + maxSpanLength);
    let matched: { end: number; surface: string; info: TokenMatch } | null = null;

    for (let end = maxEnd; end > i; end--) {
      const surface = chars.slice(i, end).join('');
      const info = await lookupSpan(surface);
      if (info && info.found) {
        matched = { end, surface, info };
        break;
      }
    }

    if (matched) {
      tokens.push({
        surface: matched.surface,
        start: i,
        end: matched.end,
        found: true,
        ...(matched.info.entryId ? { entryId: matched.info.entryId } : {}),
        ...(matched.info.baseForm ? { baseForm: matched.info.baseForm } : {}),
        ...(matched.info.reading ? { reading: matched.info.reading } : {}),
      });
      i = matched.end;
    } else {
      const twoChar = chars.slice(i, i + 2).join('');
      const surface = PARTICLES.has(twoChar) ? twoChar : ch;
      tokens.push({
        surface,
        start: i,
        end: i + surface.length,
        found: false,
      });
      i += surface.length;
    }
  }

  return tokens;
}
