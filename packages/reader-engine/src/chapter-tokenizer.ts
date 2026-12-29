import type { ReaderChapter, RubySegment } from '@yakou/shared-types';
import type { ShardedDictionaryEngine } from '@yakou/dictionary';
import {
  buildRubySegments,
  containsJapanese,
  tokenizeJapanese,
} from '@yakou/japanese-engine';

const KANJI_RE = /[\u4e00-\u9faf\u3400-\u4dbf]/;
const JP_PUNCT_RE = /^[。、！？「」『』（）［］【】・…―ー〜～.,!?;:"'()[\]{}]+$/;

export interface ReaderToken {
  surface: string;
  start: number;
  end: number;
  found: boolean;
  entryId?: string;
  baseForm?: string;
  reading?: string;
  ruby?: RubySegment[];
  hasKanji: boolean;
  isJapanese: boolean;
  isPunctuation: boolean;
}

class BoundedMap<K, V> {
  private readonly map = new Map<K, V>();
  constructor(private readonly maxEntries: number) {}

  get(key: K): V | undefined {
    const val = this.map.get(key);
    if (val === undefined) return undefined;
    this.map.delete(key);
    this.map.set(key, val);
    return val;
  }

  set(key: K, value: V): void {
    if (this.map.has(key)) this.map.delete(key);
    this.map.set(key, value);
    while (this.map.size > this.maxEntries) {
      const oldest = this.map.keys().next().value;
      if (oldest === undefined) break;
      this.map.delete(oldest);
    }
  }

  clear(): void {
    this.map.clear();
  }
}

export class ChapterTokenizer {
  private readonly spanCache = new BoundedMap<
    string,
    { found: boolean; entryId?: string; baseForm?: string; reading?: string } | null
  >(2000);
  private readonly paragraphCache = new BoundedMap<string, ReaderToken[]>(64);

  constructor(private readonly dictEngine: ShardedDictionaryEngine) {}

  clearCaches(): void {
    this.spanCache.clear();
    this.paragraphCache.clear();
  }

  async tokenizeParagraph(text: string): Promise<ReaderToken[]> {
    const cached = this.paragraphCache.get(text);
    if (cached) return cached;

    const rawTokens = await tokenizeJapanese(
      text,
      async (span) => {
        const hit = this.spanCache.get(span);
        if (hit !== undefined) return hit;
        const result = await this.dictEngine.lookupTokenSpan(span);
        const entry = result
          ? {
              found: true,
              ...(result.entryId ? { entryId: result.entryId } : {}),
              ...(result.baseForm ? { baseForm: result.baseForm } : {}),
              ...(result.reading ? { reading: result.reading } : {}),
            }
          : null;
        this.spanCache.set(span, entry);
        return entry;
      },
      12,
    );

    const tokens: ReaderToken[] = rawTokens.map((tok) => {
      const isPunctuation = JP_PUNCT_RE.test(tok.surface);
      const isJapanese = !isPunctuation && containsJapanese(tok.surface);
      const hasKanji = KANJI_RE.test(tok.surface);
      const ruby =
        hasKanji && tok.reading && tok.reading !== tok.surface
          ? buildRubySegments(tok.surface, tok.reading)
          : undefined;

      return {
        surface: tok.surface,
        start: tok.start,
        end: tok.end,
        found: tok.found,
        ...(tok.entryId ? { entryId: tok.entryId } : {}),
        ...(tok.baseForm ? { baseForm: tok.baseForm } : {}),
        ...(tok.reading ? { reading: tok.reading } : {}),
        ...(ruby ? { ruby } : {}),
        hasKanji,
        isJapanese,
        isPunctuation,
      };
    });

    this.paragraphCache.set(text, tokens);
    return tokens;
  }

  /**
   * Incrementally tokenizes a chapter in small paragraph chunks, yielding to the event loop
   * between chunks so large chapters never freeze the UI thread on tablets.
   */
  async tokenizeChapterIncremental(
    chapter: ReaderChapter,
    options?: {
      chunkSize?: number;
      signal?: AbortSignal;
      onProgress?: (done: number, total: number, batch: Map<number, ReaderToken[]>) => void;
    },
  ): Promise<Map<number, ReaderToken[]>> {
    const chunkSize = Math.max(1, options?.chunkSize ?? 8);
    const result = new Map<number, ReaderToken[]>();
    const total = chapter.paragraphs.length;

    for (let i = 0; i < total; i += chunkSize) {
      if (options?.signal?.aborted) break;
      const batch = new Map<number, ReaderToken[]>();
      const end = Math.min(total, i + chunkSize);

      for (let j = i; j < end; j++) {
        if (options?.signal?.aborted) break;
        const p = chapter.paragraphs[j]!;
        const tokens = await this.tokenizeParagraph(p.text);
        batch.set(p.index, tokens);
        result.set(p.index, tokens);
      }

      options?.onProgress?.(Math.min(end, total), total, batch);

      if (end < total && !options?.signal?.aborted) {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }
    }

    return result;
  }
}
