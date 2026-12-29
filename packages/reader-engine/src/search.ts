import type { ReaderChapter } from '@yakou/shared-types';

export interface DocumentSearchResult {
  chapterIndex: number;
  chapterTitle: string;
  paragraphIndex: number;
  excerpt: string;
}

export function searchDocumentChapters(
  chapters: ReaderChapter[],
  rawQuery: string,
  maxResults = 50,
): DocumentSearchResult[] {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return [];

  const results: DocumentSearchResult[] = [];
  for (const ch of chapters) {
    for (const p of ch.paragraphs) {
      const idx = p.text.toLowerCase().indexOf(q);
      if (idx === -1) continue;
      const start = Math.max(0, idx - 24);
      const end = Math.min(p.text.length, idx + q.length + 48);
      const prefix = start > 0 ? '…' : '';
      const suffix = end < p.text.length ? '…' : '';
      results.push({
        chapterIndex: ch.index,
        chapterTitle: ch.title,
        paragraphIndex: p.index,
        excerpt: `${prefix}${p.text.slice(start, end)}${suffix}`,
      });
      if (results.length >= maxResults) return results;
    }
  }
  return results;
}
