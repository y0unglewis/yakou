import {
  YakouReaderTransferSchema,
  type ReaderChapter,
  type ReaderDocument,
  type ReaderDocumentFormat,
  type ReaderParagraph,
} from '@yakou/shared-types';
import { ReaderImportError } from './errors.js';

export const MAX_TXT_BYTES = 10 * 1024 * 1024; // 10 MB
export const TARGET_CHAPTER_CHARS = 10_000;

const CHAPTER_HEADING_RE =
  /^(?:第[一二三四五六七八九十百千0-9０-９]+[章話部節回]|Chapter\s+\d+|プロローグ|エピローグ|序章|終章|あとがき|まえがき)/i;

function makeId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export interface ParsedReaderDocument {
  document: ReaderDocument;
  chapters: ReaderChapter[];
}

export function parsePlainTextDocument(params: {
  text: string;
  title: string;
  author?: string;
  format: Exclude<ReaderDocumentFormat, 'epub'>;
  sourceUrl?: string;
  sourceTitle?: string;
  id?: string;
  now?: Date;
}): ParsedReaderDocument {
  const raw = params.text;
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    throw new ReaderImportError('EMPTY_DOCUMENT', 'Tài liệu trống.');
  }

  const byteLen = new TextEncoder().encode(raw).byteLength;
  if (byteLen > MAX_TXT_BYTES) {
    throw new ReaderImportError(
      'FILE_TOO_LARGE',
      `Tệp TXT vượt giới hạn tối đa ${Math.round(MAX_TXT_BYTES / (1024 * 1024))} MB.`,
    );
  }

  // Reject binary/null-byte content disguised as TXT
  if (raw.includes('\0')) {
    throw new ReaderImportError(
      'INVALID_FORMAT',
      'Tệp chứa dữ liệu nhị phân không hợp lệ (không phải văn bản thuần).',
    );
  }

  const normalized = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const rawLines = normalized
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (rawLines.length === 0) {
    throw new ReaderImportError('EMPTY_DOCUMENT', 'Không tìm thấy nội dung văn bản hợp lệ.');
  }

  const documentId = params.id ?? makeId('doc');
  const nowIso = (params.now ?? new Date()).toISOString();

  // Split into chapters by heading markers or chunk cleanly at TARGET_CHAPTER_CHARS
  const rawChapters: Array<{ title: string; paragraphs: ReaderParagraph[] }> = [];
  let currentTitle = 'Phần 1';
  let currentParagraphs: ReaderParagraph[] = [];
  let currentChars = 0;

  const flush = () => {
    if (currentParagraphs.length === 0) return;
    rawChapters.push({ title: currentTitle, paragraphs: currentParagraphs });
    currentParagraphs = [];
    currentChars = 0;
  };

  for (const line of rawLines) {
    const isHeading = line.length <= 60 && CHAPTER_HEADING_RE.test(line);
    if (isHeading && currentParagraphs.length > 0) {
      flush();
      currentTitle = line;
      currentParagraphs.push({
        index: 0,
        text: line,
        headingLevel: 2,
      });
      currentChars += line.length;
      continue;
    }

    if (isHeading && currentParagraphs.length === 0) {
      currentTitle = line;
      currentParagraphs.push({
        index: 0,
        text: line,
        headingLevel: 2,
      });
      currentChars += line.length;
      continue;
    }

    if (currentChars >= TARGET_CHAPTER_CHARS && currentParagraphs.length > 0) {
      flush();
      currentTitle = `Phần ${rawChapters.length + 1}`;
    }

    currentParagraphs.push({
      index: currentParagraphs.length,
      text: line,
    });
    currentChars += line.length;
  }
  flush();

  const chapters: ReaderChapter[] = rawChapters.map((ch, idx) => {
    const charCount = ch.paragraphs.reduce((acc, p) => acc + p.text.length, 0);
    return {
      id: `${documentId}_ch_${idx}`,
      documentId,
      index: idx,
      title: ch.title.slice(0, 300),
      paragraphs: ch.paragraphs,
      charCount,
    };
  });

  const totalChars = chapters.reduce((acc, c) => acc + c.charCount, 0);
  const title = params.title.trim().slice(0, 300) || 'Tài liệu tiếng Nhật';

  const document: ReaderDocument = {
    id: documentId,
    title,
    ...(params.author?.trim() ? { author: params.author.trim().slice(0, 200) } : {}),
    format: params.format,
    language: 'ja',
    totalChars,
    chapterCount: chapters.length,
    chapters: chapters.map((c) => ({
      index: c.index,
      id: c.id,
      title: c.title,
      charCount: c.charCount,
      paragraphCount: c.paragraphs.length,
    })),
    ...(params.sourceUrl ? { sourceUrl: params.sourceUrl } : {}),
    ...(params.sourceTitle ? { sourceTitle: params.sourceTitle.slice(0, 300) } : {}),
    createdAt: nowIso,
    updatedAt: nowIso,
    lastOpenedAt: nowIso,
    progress: {
      chapterIndex: 0,
      paragraphIndex: 0,
      scrollRatio: 0,
      completedChapters: [],
      percentComplete: 0,
    },
  };

  return { document, chapters };
}

export function parseReaderTransferBundle(rawJson: string): ParsedReaderDocument {
  if (typeof rawJson !== 'string' || rawJson.trim().length === 0) {
    throw new ReaderImportError('EMPTY_DOCUMENT', 'Tệp chuyển sang Reader trống.');
  }
  if (rawJson.length > MAX_TXT_BYTES) {
    throw new ReaderImportError('FILE_TOO_LARGE', 'Tệp chuyển sang Reader vượt quá giới hạn.');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new ReaderImportError('INVALID_FORMAT', 'Dữ liệu JSON chuyển sang Reader không hợp lệ.');
  }

  const check = YakouReaderTransferSchema.safeParse(parsed);
  if (!check.success) {
    throw new ReaderImportError(
      'INVALID_FORMAT',
      `Tệp chuyển không hợp lệ: ${check.error.issues[0]?.message ?? 'schema mismatch'}`,
    );
  }

  return parsePlainTextDocument({
    text: check.data.text,
    title: check.data.title,
    format: 'extension-transfer',
    sourceUrl: check.data.sourceUrl,
    sourceTitle: check.data.sourceTitle,
  });
}
