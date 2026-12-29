import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import {
  buildKnowledgeIndex,
  classifyToken,
  computeChapterCoverage,
  parseEpubArchive,
  parsePlainTextDocument,
  parseReaderTransferBundle,
  ReaderImportError,
  searchDocumentChapters,
  shouldShowFurigana,
  type ReaderToken,
} from '@yakou/reader-engine';

function buildMinimalEpub(extraFiles?: Record<string, Uint8Array>, chapterHtml?: string): Uint8Array {
  const files: Record<string, Uint8Array> = {
    mimetype: strToU8('application/epub+zip'),
    'META-INF/container.xml': strToU8(`<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`),
    'OEBPS/content.opf': strToU8(`<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>夜行の記録</dc:title>
    <dc:creator>Yakou Test Author</dc:creator>
    <dc:language>ja</dc:language>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>`),
    'OEBPS/nav.xhtml': strToU8(`<!doctype html><html><body><nav epub:type="toc"><ol><li><a href="ch1.xhtml">第一章 夜行</a></li></ol></nav></body></html>`),
    'OEBPS/ch1.xhtml': strToU8(
      chapterHtml ??
        `<!doctype html><html lang="ja"><head><title>Chapter 1</title><script>alert(1)</script></head>
<body>
  <h1>第一章 夜行</h1>
  <p><ruby>夜行<rt>やこう</rt></ruby>列車で出発した。<img src="https://evil.example/tracker.png" onerror="alert(2)"/><script>window.pwn=1</script><iframe src="https://evil.example"></iframe></p>
  <p onclick="alert(3)"><a href="javascript:alert(4)">静かな夜</a>だった。</p>
</body></html>`,
    ),
    ...(extraFiles ?? {}),
  };
  return zipSync(files);
}

describe('Reader TXT & Extension Transfer parsers', () => {
  it('splits plain text by Japanese chapter markers and rejects binary/empty inputs', () => {
    const parsed = parsePlainTextDocument({
      title: 'テスト小説',
      text: '第一章 始まり\n静かな朝だった。\n\n第二章 旅立ち\n夜行列車に乗った。',
      format: 'txt',
    });
    expect(parsed.document.chapterCount).toBe(2);
    expect(parsed.chapters[0]?.title).toBe('第一章 始まり');
    expect(parsed.chapters[1]?.title).toBe('第二章 旅立ち');

    expect(() => parsePlainTextDocument({ title: 'empty', text: '   ', format: 'txt' })).toThrowError(
      ReaderImportError,
    );
    expect(() => parsePlainTextDocument({ title: 'bin', text: 'abc\0def', format: 'txt' })).toThrowError(
      ReaderImportError,
    );

    const searchHits = searchDocumentChapters(parsed.chapters, '夜行列車');
    expect(searchHits).toHaveLength(1);
    expect(searchHits[0]?.chapterIndex).toBe(1);
  });

  it('validates yakou-reader-transfer JSON v1 and rejects secret fields or unsafe URLs', () => {
    const okBundle = JSON.stringify({
      format: 'yakou-reader-transfer',
      schemaVersion: 1,
      exportedAt: '2026-12-29T00:00:00.000Z',
      sourceApp: 'yakou-extension',
      title: 'Selected Passage',
      text: '夜行列車は静かに走った。',
      sourceUrl: 'https://example.com/article',
    });
    const parsed = parseReaderTransferBundle(okBundle);
    expect(parsed.document.format).toBe('extension-transfer');
    expect(parsed.chapters[0]?.paragraphs[0]?.text).toBe('夜行列車は静かに走った。');

    const badSecret = JSON.stringify({ ...JSON.parse(okBundle), apiKey: 'should-reject' });
    expect(() => parseReaderTransferBundle(badSecret)).toThrowError(ReaderImportError);

    const badUrl = JSON.stringify({ ...JSON.parse(okBundle), sourceUrl: 'javascript:alert(1)' });
    expect(() => parseReaderTransferBundle(badUrl)).toThrowError(ReaderImportError);
  });
});

describe('EPUB parser security & sanitization', () => {
  it('parses valid DRM-free EPUB3 with ruby hints and strips scripts, iframes, event handlers & external images', () => {
    const epub = buildMinimalEpub();
    const parsed = parseEpubArchive(epub);

    expect(parsed.document.title).toBe('夜行の記録');
    expect(parsed.document.author).toBe('Yakou Test Author');
    expect(parsed.chapters).toHaveLength(1);
    expect(parsed.chapters[0]?.title).toBe('第一章 夜行');

    const p1 = parsed.chapters[0]?.paragraphs[1];
    expect(p1?.text).toBe('夜行列車で出発した。');
    expect(p1?.rubyHints?.[0]).toEqual({ base: '夜行', rt: 'やこう' });

    const serialized = JSON.stringify(parsed.chapters);
    expect(serialized).not.toContain('alert(');
    expect(serialized).not.toContain('script');
    expect(serialized).not.toContain('iframe');
    expect(serialized).not.toContain('evil.example');
    expect(serialized).not.toContain('javascript:');
  });

  it('rejects DRM-protected EPUBs, path traversal, and malformed archives', () => {
    const drmEpub = buildMinimalEpub({
      'META-INF/encryption.xml': strToU8(
        '<encryption><EncryptedData><CipherData/></EncryptedData></encryption>',
      ),
    });
    expect(() => parseEpubArchive(drmEpub)).toThrowError(/DRM/i);

    const traversalEpub = buildMinimalEpub({
      '../evil.xhtml': strToU8('<html><body>boom</body></html>'),
    });
    expect(() => parseEpubArchive(traversalEpub)).toThrowError(ReaderImportError);

    const badArchive = new Uint8Array([1, 2, 3, 4, 5]);
    expect(() => parseEpubArchive(badArchive)).toThrowError(ReaderImportError);
  });
});

describe('Adaptive furigana & vocabulary coverage classification', () => {
  it('classifies known/learning/unknown/unrecognized and honors all furigana modes + reveal', () => {
    const index = buildKnowledgeIndex({
      vocabulary: [],
      srsNotes: [
        {
          id: 'n_known',
          dedupeKey: '夜行::やこう',
          deckId: 'd',
          headword: '夜行',
          reading: 'やこう',
          meaningsVi: ['đi đêm'],
          viStatus: 'human-reviewed',
          meaningsEn: ['night travel'],
          sinoVi: [],
          pos: ['n'],
          tags: [],
          createdAt: '2026-12-01T00:00:00Z',
          updatedAt: '2026-12-01T00:00:00Z',
        },
        {
          id: 'n_learn',
          dedupeKey: '列車::れっしゃ',
          deckId: 'd',
          headword: '列車',
          reading: 'れっしゃ',
          meaningsVi: ['tàu'],
          viStatus: 'human-reviewed',
          meaningsEn: ['train'],
          sinoVi: [],
          pos: ['n'],
          tags: [],
          createdAt: '2026-12-28T00:00:00Z',
          updatedAt: '2026-12-28T00:00:00Z',
        },
      ],
      srsCards: [
        {
          id: 'c1',
          noteId: 'n_known',
          deckId: 'd',
          cardType: 'kanji-to-meaning',
          suspended: false,
          createdAt: '2026-12-01T00:00:00Z',
          updatedAt: '2026-12-20T00:00:00Z',
          scheduling: {
            due: '2027-01-20T00:00:00Z',
            stability: 30,
            difficulty: 4,
            elapsedDays: 5,
            scheduledDays: 30,
            learningSteps: 0,
            reps: 4,
            lapses: 0,
            state: 2,
          },
        },
        {
          id: 'c2',
          noteId: 'n_learn',
          deckId: 'd',
          cardType: 'kanji-to-meaning',
          suspended: false,
          createdAt: '2026-12-28T00:00:00Z',
          updatedAt: '2026-12-28T00:00:00Z',
          scheduling: {
            due: '2026-12-30T00:00:00Z',
            stability: 2,
            difficulty: 5,
            elapsedDays: 1,
            scheduledDays: 2,
            learningSteps: 0,
            reps: 1,
            lapses: 0,
            state: 2,
          },
        },
      ],
      overrides: [],
    });

    const mkTok = (surface: string, baseForm: string, reading: string, found = true): ReaderToken => ({
      surface,
      baseForm,
      reading,
      start: 0,
      end: surface.length,
      found,
      hasKanji: true,
      isJapanese: true,
      isPunctuation: false,
    });

    const knownTok = mkTok('夜行', '夜行', 'やこう');
    const learnTok = mkTok('列車', '列車', 'れっしゃ');
    const unknownTok = mkTok('出発', '出発', 'しゅっぱつ');
    const unrecTok = mkTok('謎語', '謎語', '', false);

    expect(classifyToken(knownTok, index)).toBe('known');
    expect(classifyToken(learnTok, index)).toBe('learning');
    expect(classifyToken(unknownTok, index)).toBe('unknown');
    expect(classifyToken(unrecTok, index)).toBe('unrecognized');

    expect(shouldShowFurigana({ token: knownTok, status: 'known', furiganaMode: 'hide-mastered', readingMode: 'assisted' })).toBe(false);
    expect(shouldShowFurigana({ token: learnTok, status: 'learning', furiganaMode: 'hide-mastered', readingMode: 'assisted' })).toBe(true);
    expect(shouldShowFurigana({ token: learnTok, status: 'learning', furiganaMode: 'unknown', readingMode: 'assisted' })).toBe(false);
    expect(shouldShowFurigana({ token: unknownTok, status: 'unknown', furiganaMode: 'unknown', readingMode: 'challenge' })).toBe(false);
    expect(shouldShowFurigana({ token: unknownTok, status: 'unknown', furiganaMode: 'none', readingMode: 'challenge', revealed: true })).toBe(true);

    const cov = computeChapterCoverage([[knownTok, learnTok, unknownTok, unknownTok, unrecTok]], index);
    expect(cov.totalJapaneseTokens).toBe(5);
    expect(cov.knownTokens).toBe(1);
    expect(cov.learningTokens).toBe(1);
    expect(cov.unknownTokens).toBe(2);
    expect(cov.unrecognizedTokens).toBe(1);
    expect(cov.approximateCoveragePct).toBe(40);
    expect(cov.uniqueUnknownWords[0]?.baseForm).toBe('出発');
    expect(cov.uniqueUnknownWords[0]?.count).toBe(2);
  });
});
