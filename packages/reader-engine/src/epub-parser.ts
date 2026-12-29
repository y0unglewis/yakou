import { unzipSync } from 'fflate';
import { XMLParser } from 'fast-xml-parser';
import type {
  ReaderChapter,
  ReaderDocument,
  ReaderParagraph,
  ReaderRubyHint,
} from '@yakou/shared-types';
import { ReaderImportError } from './errors.js';
import type { ParsedReaderDocument } from './txt-parser.js';

export const MAX_EPUB_BYTES = 25 * 1024 * 1024; // 25 MB compressed
export const MAX_ARCHIVE_ENTRIES = 1000;
export const MAX_ENTRY_UNCOMPRESSED = 5 * 1024 * 1024; // 5 MB per entry
export const MAX_TOTAL_UNCOMPRESSED = 50 * 1024 * 1024; // 50 MB total uncompressed
export const MAX_COMPRESSION_RATIO = 100;

function makeId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

function isUnsafeArchivePath(rawPath: string): boolean {
  if (!rawPath || rawPath.includes('\0')) return true;
  if (rawPath.startsWith('/') || rawPath.startsWith('\\')) return true;
  if (/^[a-zA-Z]:/.test(rawPath)) return true;
  const normalized = rawPath.replace(/\\/g, '/');
  return normalized.split('/').some((seg) => seg === '..');
}

function resolveRelativePath(baseFilePath: string, href: string): string {
  const cleanHref = href.split('#')[0]?.split('?')[0] ?? '';
  if (!cleanHref || isUnsafeArchivePath(cleanHref)) {
    throw new ReaderImportError('PATH_TRAVERSAL', `Đường dẫn không an toàn trong EPUB: ${href}`);
  }

  let decoded: string;
  try {
    decoded = decodeURIComponent(cleanHref);
  } catch {
    decoded = cleanHref;
  }
  if (isUnsafeArchivePath(decoded)) {
    throw new ReaderImportError('PATH_TRAVERSAL', `Đường dẫn giải mã không an toàn: ${decoded}`);
  }

  const baseDirParts = baseFilePath.replace(/\\/g, '/').split('/').slice(0, -1);
  const combined = [...baseDirParts, ...decoded.replace(/\\/g, '/').split('/')];
  const resolved: string[] = [];
  for (const part of combined) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (resolved.length === 0) {
        throw new ReaderImportError('PATH_TRAVERSAL', `Đường dẫn vượt khỏi gốc EPUB: ${href}`);
      }
      resolved.pop();
    } else {
      resolved.push(part);
    }
  }
  return resolved.join('/');
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_m, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    });
}

function sanitizeAndStripHtml(rawHtml: string): string {
  return rawHtml
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<iframe\b[^>]*>[\s\S]*?<\/iframe>/gi, '')
    .replace(/<object\b[^>]*>[\s\S]*?<\/object>/gi, '')
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, '')
    .replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi, '')
    .replace(/<audio\b[^>]*>[\s\S]*?<\/audio>/gi, '')
    .replace(/<video\b[^>]*>[\s\S]*?<\/video>/gi, '')
    .replace(/<(embed|link|img|source|meta|base)\b[^>]*\/?>/gi, '')
    .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(?:href|src)\s*=\s*(?:"\s*(?:javascript|data|vbscript):[^"]*"|'\s*(?:javascript|data|vbscript):[^']*')/gi, '');
}

function extractRubyFromFragment(fragment: string): { text: string; hints: ReaderRubyHint[] } {
  const hints: ReaderRubyHint[] = [];
  const replaced = fragment.replace(/<ruby\b[^>]*>([\s\S]*?)<\/ruby>/gi, (_m, inner: string) => {
    const cleanedInner = inner.replace(/<rp\b[^>]*>[\s\S]*?<\/rp>/gi, '');
    const rtMatches: string[] = [];
    const baseText = decodeHtmlEntities(
      cleanedInner
        .replace(/<rt\b[^>]*>([\s\S]*?)<\/rt>/gi, (_rtM, rtContent: string) => {
          const cleanRt = decodeHtmlEntities(rtContent.replace(/<[^>]+>/g, '')).trim();
          if (cleanRt) rtMatches.push(cleanRt);
          return '';
        })
        .replace(/<[^>]+>/g, ''),
    ).trim();

    if (baseText && rtMatches.length > 0) {
      hints.push({
        base: baseText.slice(0, 80),
        rt: rtMatches.join('').slice(0, 120),
      });
    }
    return baseText;
  });
  return { text: replaced, hints };
}

function extractParagraphsFromXhtml(rawXhtml: string): {
  title?: string;
  paragraphs: ReaderParagraph[];
} {
  const safe = sanitizeAndStripHtml(rawXhtml);
  const bodyMatch = safe.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
  const body = bodyMatch ? bodyMatch[1]! : safe;
  const docTitleMatch = safe.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  const docTitle = docTitleMatch
    ? decodeHtmlEntities(docTitleMatch[1]!.replace(/<[^>]+>/g, '')).trim()
    : undefined;

  const paragraphs: ReaderParagraph[] = [];
  const blockRe = /<(h1|h2|h3|p|li|blockquote)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  let match: RegExpExecArray | null;

  while ((match = blockRe.exec(body)) !== null) {
    const tag = match[1]!.toLowerCase();
    const inner = match[2]!.replace(/<br\s*\/?>/gi, '\n');
    const { text: rubyStripped, hints } = extractRubyFromFragment(inner);
    const plain = decodeHtmlEntities(rubyStripped.replace(/<[^>]+>/g, ''))
      .replace(/[ \t]+/g, ' ')
      .replace(/\n{2,}/g, '\n')
      .trim();

    if (!plain) continue;
    const headingLevel =
      tag === 'h1' ? 1 : tag === 'h2' ? 2 : tag === 'h3' ? 3 : undefined;

    paragraphs.push({
      index: paragraphs.length,
      text: plain,
      ...(headingLevel ? { headingLevel } : {}),
      ...(hints.length > 0 ? { rubyHints: hints } : {}),
    });
  }

  // Fallback for EPUB chapters that put text directly inside <div> blocks
  if (paragraphs.length === 0) {
    const { text: rubyStripped, hints } = extractRubyFromFragment(body.replace(/<br\s*\/?>/gi, '\n'));
    const plain = decodeHtmlEntities(rubyStripped.replace(/<\/(?:div|section)>/gi, '\n').replace(/<[^>]+>/g, ''));
    const lines = plain
      .split(/\n+/)
      .map((l) => l.trim())
      .filter(Boolean);
    for (let i = 0; i < lines.length; i++) {
      paragraphs.push({
        index: i,
        text: lines[i]!,
        ...(i === 0 && hints.length > 0 ? { rubyHints: hints } : {}),
      });
    }
  }

  return { ...(docTitle ? { title: docTitle } : {}), paragraphs };
}

function asArray<T>(val: T | T[] | undefined): T[] {
  if (val === undefined || val === null) return [];
  return Array.isArray(val) ? val : [val];
}

function extractTextValue(val: unknown): string | undefined {
  if (typeof val === 'string') return val.trim() || undefined;
  if (val && typeof val === 'object' && '#text' in val) {
    const t = (val as { '#text'?: unknown })['#text'];
    return typeof t === 'string' ? t.trim() || undefined : undefined;
  }
  return undefined;
}

function parseNavTocMap(navXhtml: string, navPath: string): Map<string, string> {
  const map = new Map<string, string>();
  const linkRe = /<a\b[^>]*href\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;
  while ((m = linkRe.exec(sanitizeAndStripHtml(navXhtml))) !== null) {
    const href = (m[1] ?? m[2] ?? '').trim();
    const label = decodeHtmlEntities(m[3]!.replace(/<[^>]+>/g, '')).trim();
    if (!href || !label || /^(?:https?:|javascript:|data:)/i.test(href)) continue;
    try {
      const resolved = resolveRelativePath(navPath, href);
      if (!map.has(resolved)) map.set(resolved, label);
    } catch {
      // Ignore unsafe nav links
    }
  }
  return map;
}

function parseNcxTocMap(ncxXml: string, ncxPath: string, parser: XMLParser): Map<string, string> {
  const map = new Map<string, string>();
  try {
    const doc = parser.parse(ncxXml) as {
      ncx?: { navMap?: { navPoint?: unknown } };
    };
    const visit = (points: unknown) => {
      for (const p of asArray(points as Array<Record<string, unknown>>)) {
        if (!p || typeof p !== 'object') continue;
        const navLabel = p.navLabel as { text?: unknown } | undefined;
        const content = p.content as { '@_src'?: string } | undefined;
        const label = extractTextValue(navLabel?.text);
        const src = content?.['@_src'];
        if (label && src && !/^(?:https?:|javascript:|data:)/i.test(src)) {
          try {
            const resolved = resolveRelativePath(ncxPath, src);
            if (!map.has(resolved)) map.set(resolved, label);
          } catch {
            // Skip unsafe NCX entry
          }
        }
        if (p.navPoint) visit(p.navPoint);
      }
    };
    visit(doc.ncx?.navMap?.navPoint);
  } catch {
    // TOC NCX is optional
  }
  return map;
}

function findEntryCaseInsensitive(
  files: Record<string, Uint8Array>,
  targetPath: string,
): { path: string; bytes: Uint8Array } | undefined {
  if (files[targetPath]) return { path: targetPath, bytes: files[targetPath]! };
  const lower = targetPath.toLowerCase();
  for (const [k, v] of Object.entries(files)) {
    if (k.toLowerCase() === lower) return { path: k, bytes: v };
  }
  return undefined;
}

/**
 * Safely parses a DRM-free EPUB archive into structured, sanitized chapter paragraphs.
 * Rejects DRM-protected files, ZIP bombs, path traversal, scripts, and external resources.
 */
export function parseEpubArchive(
  bytes: Uint8Array,
  fallbackTitle = 'Imported EPUB',
  now = new Date(),
): ParsedReaderDocument {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
    throw new ReaderImportError('EMPTY_DOCUMENT', 'Tệp EPUB trống.');
  }
  if (bytes.byteLength > MAX_EPUB_BYTES) {
    throw new ReaderImportError(
      'FILE_TOO_LARGE',
      `Tệp EPUB vượt giới hạn tối đa ${Math.round(MAX_EPUB_BYTES / (1024 * 1024))} MB.`,
    );
  }
  // Verify ZIP local file header signature (PK\x03\x04)
  if (
    bytes.byteLength < 4 ||
    bytes[0] !== 0x50 ||
    bytes[1] !== 0x4b ||
    bytes[2] !== 0x03 ||
    bytes[3] !== 0x04
  ) {
    throw new ReaderImportError('MALFORMED_ARCHIVE', 'Tệp không phải định dạng EPUB/ZIP hợp lệ.');
  }

  let entryCount = 0;
  let declaredTotal = 0;
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes, {
      filter(file) {
        entryCount += 1;
        if (entryCount > MAX_ARCHIVE_ENTRIES) {
          throw new ReaderImportError('ZIP_BOMB', 'EPUB chứa quá nhiều tệp (nghi ngờ ZIP bomb).');
        }
        if (isUnsafeArchivePath(file.name)) {
          throw new ReaderImportError(
            'PATH_TRAVERSAL',
            `Đường dẫn không an toàn trong EPUB: ${file.name}`,
          );
        }
        const orig = file.originalSize ?? 0;
        const comp = Math.max(1, file.size ?? 1);
        if (orig > MAX_ENTRY_UNCOMPRESSED) {
          throw new ReaderImportError('ZIP_BOMB', `Một tệp trong EPUB quá lớn (${file.name}).`);
        }
        if (orig > 100_000 && orig / comp > MAX_COMPRESSION_RATIO) {
          throw new ReaderImportError('ZIP_BOMB', `Tỷ lệ nén bất thường trong EPUB (${file.name}).`);
        }
        declaredTotal += orig;
        if (declaredTotal > MAX_TOTAL_UNCOMPRESSED) {
          throw new ReaderImportError('ZIP_BOMB', 'Tổng dung lượng giải nén EPUB vượt giới hạn 50 MB.');
        }
        return true;
      },
    });
  } catch (err) {
    if (err instanceof ReaderImportError) throw err;
    throw new ReaderImportError(
      'MALFORMED_ARCHIVE',
      `Không thể giải nén tệp EPUB: ${err instanceof Error ? err.message : 'archive error'}`,
    );
  }

  // Secondary check on actual decompressed bytes
  let actualTotal = 0;
  for (const data of Object.values(files)) {
    actualTotal += data.byteLength;
    if (actualTotal > MAX_TOTAL_UNCOMPRESSED) {
      throw new ReaderImportError('ZIP_BOMB', 'Tổng dung lượng giải nén EPUB vượt giới hạn 50 MB.');
    }
  }

  const decoder = new TextDecoder('utf-8', { fatal: false });

  // DRM check — NEVER circumvent DRM
  const encEntry = findEntryCaseInsensitive(files, 'META-INF/encryption.xml');
  if (encEntry) {
    const encXml = decoder.decode(encEntry.bytes);
    if (/<(?:[a-z0-9_-]+:)?EncryptedData\b/i.test(encXml)) {
      throw new ReaderImportError(
        'DRM_PROTECTED',
        'Tệp EPUB này được bảo vệ bởi DRM/mã hóa. Yakou không hỗ trợ và không vượt qua DRM.',
      );
    }
  }
  const rightsEntry = findEntryCaseInsensitive(files, 'META-INF/rights.xml');
  if (rightsEntry) {
    const rightsXml = decoder.decode(rightsEntry.bytes);
    if (rightsXml.trim().length > 0 && /<(?:[a-z0-9_-]+:)?rights\b/i.test(rightsXml)) {
      throw new ReaderImportError(
        'DRM_PROTECTED',
        'Tệp EPUB này chứa tệp quản lý bản quyền DRM (rights.xml).',
      );
    }
  }

  const containerEntry = findEntryCaseInsensitive(files, 'META-INF/container.xml');
  if (!containerEntry) {
    throw new ReaderImportError('MALFORMED_ARCHIVE', 'Thiếu META-INF/container.xml trong EPUB.');
  }

  const xmlParser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '@_',
    removeNSPrefix: true,
    parseTagValue: false,
    processEntities: false,
  });

  let opfPath: string;
  try {
    const containerDoc = xmlParser.parse(decoder.decode(containerEntry.bytes)) as {
      container?: { rootfiles?: { rootfile?: { '@_full-path'?: string } | Array<{ '@_full-path'?: string }> } };
    };
    const rootfile = asArray(containerDoc.container?.rootfiles?.rootfile)[0];
    const fullPath = rootfile?.['@_full-path'];
    if (!fullPath || isUnsafeArchivePath(fullPath)) {
      throw new Error('Missing or unsafe OPF full-path');
    }
    opfPath = fullPath.replace(/\\/g, '/');
  } catch (err) {
    if (err instanceof ReaderImportError) throw err;
    throw new ReaderImportError('MALFORMED_ARCHIVE', 'META-INF/container.xml không hợp lệ.');
  }

  const opfEntry = findEntryCaseInsensitive(files, opfPath);
  if (!opfEntry) {
    throw new ReaderImportError('MALFORMED_ARCHIVE', `Không tìm thấy tệp OPF: ${opfPath}`);
  }

  let opfDoc: {
    package?: {
      metadata?: { title?: unknown; creator?: unknown };
      manifest?: { item?: Array<Record<string, string>> | Record<string, string> };
      spine?: { itemref?: Array<Record<string, string>> | Record<string, string>; '@_toc'?: string };
    };
  };
  try {
    opfDoc = xmlParser.parse(decoder.decode(opfEntry.bytes));
  } catch {
    throw new ReaderImportError('MALFORMED_ARCHIVE', 'Tệp OPF XML không hợp lệ.');
  }

  const pkg = opfDoc.package;
  if (!pkg?.manifest || !pkg?.spine) {
    throw new ReaderImportError('MALFORMED_ARCHIVE', 'EPUB thiếu manifest hoặc spine trong OPF.');
  }

  const bookTitle =
    extractTextValue(asArray(pkg.metadata?.title)[0]) ?? fallbackTitle.trim() ?? 'Imported EPUB';
  const bookAuthor = extractTextValue(asArray(pkg.metadata?.creator)[0]);

  const manifestItems = new Map<string, { path: string; mediaType: string; properties: string }>();
  let navItem: { path: string } | undefined;
  let ncxItem: { path: string } | undefined;

  for (const item of asArray(pkg.manifest.item)) {
    const id = item['@_id'];
    const href = item['@_href'];
    if (!id || !href) continue;
    const resolved = resolveRelativePath(opfPath, href);
    const mediaType = item['@_media-type'] ?? '';
    const properties = item['@_properties'] ?? '';
    manifestItems.set(id, { path: resolved, mediaType, properties });

    if (properties.split(/\s+/).includes('nav')) navItem = { path: resolved };
    if (mediaType === 'application/x-dtbncx+xml' || id === pkg.spine['@_toc']) {
      ncxItem = { path: resolved };
    }
  }

  const tocTitles = new Map<string, string>();
  if (navItem) {
    const navFile = findEntryCaseInsensitive(files, navItem.path);
    if (navFile) {
      for (const [k, v] of parseNavTocMap(decoder.decode(navFile.bytes), navFile.path)) {
        tocTitles.set(k, v);
      }
    }
  }
  if (tocTitles.size === 0 && ncxItem) {
    const ncxFile = findEntryCaseInsensitive(files, ncxItem.path);
    if (ncxFile) {
      for (const [k, v] of parseNcxTocMap(decoder.decode(ncxFile.bytes), ncxFile.path, xmlParser)) {
        tocTitles.set(k, v);
      }
    }
  }

  const documentId = makeId('doc');
  const nowIso = now.toISOString();
  const chapters: ReaderChapter[] = [];

  for (const ref of asArray(pkg.spine.itemref)) {
    const idref = ref['@_idref'];
    if (!idref) continue;
    const item = manifestItems.get(idref);
    if (!item) continue;
    if (!/html|xml/i.test(item.mediaType) && !/\.(x?html?|xml)$/i.test(item.path)) continue;
    // Skip pure navigation document if it appears in spine
    if (item.properties.split(/\s+/).includes('nav') && asArray(pkg.spine.itemref).length > 1) {
      continue;
    }

    const chapterFile = findEntryCaseInsensitive(files, item.path);
    if (!chapterFile) continue;

    const extracted = extractParagraphsFromXhtml(decoder.decode(chapterFile.bytes));
    if (extracted.paragraphs.length === 0) continue;

    const headingTitle = extracted.paragraphs.find((p) => p.headingLevel)?.text;
    const chapterTitle =
      tocTitles.get(chapterFile.path) ??
      headingTitle ??
      extracted.title ??
      `Chương ${chapters.length + 1}`;
    const charCount = extracted.paragraphs.reduce((acc, p) => acc + p.text.length, 0);

    chapters.push({
      id: `${documentId}_ch_${chapters.length}`,
      documentId,
      index: chapters.length,
      title: chapterTitle.slice(0, 300),
      paragraphs: extracted.paragraphs,
      charCount,
    });
  }

  if (chapters.length === 0) {
    throw new ReaderImportError(
      'EMPTY_DOCUMENT',
      'Không trích xuất được nội dung văn bản nào từ tệp EPUB.',
    );
  }

  const totalChars = chapters.reduce((acc, c) => acc + c.charCount, 0);
  const document: ReaderDocument = {
    id: documentId,
    title: bookTitle.slice(0, 300),
    ...(bookAuthor ? { author: bookAuthor.slice(0, 200) } : {}),
    format: 'epub',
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
