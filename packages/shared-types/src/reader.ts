import { z } from 'zod';
import { SafeHttpUrlSchema } from './vocabulary.js';

export const ReaderDocumentFormatSchema = z.enum([
  'paste',
  'txt',
  'epub',
  'article',
  'extension-transfer',
]);
export type ReaderDocumentFormat = z.infer<typeof ReaderDocumentFormatSchema>;

export const ReaderModeSchema = z.enum([
  'natural',
  'assisted',
  'bilingual',
  'challenge',
  'mining',
]);
export type ReaderMode = z.infer<typeof ReaderModeSchema>;

export const ReaderFuriganaModeSchema = z.enum([
  'always',
  'unknown',
  'hide-mastered',
  'none',
]);
export type ReaderFuriganaMode = z.infer<typeof ReaderFuriganaModeSchema>;

export const ReaderWritingModeSchema = z.enum(['horizontal', 'vertical']);
export type ReaderWritingMode = z.infer<typeof ReaderWritingModeSchema>;

export const ReaderThemeSchema = z.enum(['midnight', 'ivory', 'sepia']);
export type ReaderTheme = z.infer<typeof ReaderThemeSchema>;

export const ReaderFontFamilySchema = z.enum(['serif', 'sans']);
export type ReaderFontFamily = z.infer<typeof ReaderFontFamilySchema>;

export const ReaderRubyHintSchema = z.object({
  base: z.string().min(1).max(80),
  rt: z.string().min(1).max(120),
});
export type ReaderRubyHint = z.infer<typeof ReaderRubyHintSchema>;

export const ReaderParagraphSchema = z.object({
  index: z.number().int().min(0),
  text: z.string(),
  headingLevel: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
  rubyHints: z.array(ReaderRubyHintSchema).optional(),
});
export type ReaderParagraph = z.infer<typeof ReaderParagraphSchema>;

export const ReaderChapterMetaSchema = z.object({
  index: z.number().int().min(0),
  id: z.string().min(1).max(160),
  title: z.string().min(1).max(300),
  charCount: z.number().int().min(0),
  paragraphCount: z.number().int().min(0),
});
export type ReaderChapterMeta = z.infer<typeof ReaderChapterMetaSchema>;

export const ReaderChapterSchema = z.object({
  id: z.string().min(1).max(160),
  documentId: z.string().min(1).max(128),
  index: z.number().int().min(0),
  title: z.string().min(1).max(300),
  paragraphs: z.array(ReaderParagraphSchema),
  charCount: z.number().int().min(0),
});
export type ReaderChapter = z.infer<typeof ReaderChapterSchema>;

export const ReaderProgressSchema = z.object({
  chapterIndex: z.number().int().min(0).default(0),
  paragraphIndex: z.number().int().min(0).default(0),
  scrollRatio: z.number().min(0).max(1).default(0),
  completedChapters: z.array(z.number().int().min(0)).default([]),
  percentComplete: z.number().min(0).max(100).default(0),
});
export type ReaderProgress = z.infer<typeof ReaderProgressSchema>;

export const ReaderDocumentSchema = z.object({
  id: z.string().min(1).max(128),
  title: z.string().min(1).max(300),
  author: z.string().max(200).optional(),
  format: ReaderDocumentFormatSchema,
  language: z.literal('ja').default('ja'),
  totalChars: z.number().int().min(0),
  chapterCount: z.number().int().min(0),
  chapters: z.array(ReaderChapterMetaSchema),
  sourceUrl: SafeHttpUrlSchema.optional(),
  sourceTitle: z.string().max(300).optional(),
  createdAt: z.string().min(1).max(64),
  updatedAt: z.string().min(1).max(64),
  lastOpenedAt: z.string().min(1).max(64),
  progress: ReaderProgressSchema,
});
export type ReaderDocument = z.infer<typeof ReaderDocumentSchema>;

export const ReaderBookmarkSchema = z.object({
  id: z.string().min(1).max(128),
  documentId: z.string().min(1).max(128),
  chapterIndex: z.number().int().min(0),
  paragraphIndex: z.number().int().min(0),
  excerpt: z.string().max(300),
  note: z.string().max(1000).optional(),
  createdAt: z.string().min(1).max(64),
});
export type ReaderBookmark = z.infer<typeof ReaderBookmarkSchema>;

export const ReaderWordOverrideSchema = z.object({
  dedupeKey: z.string().min(1).max(256),
  headword: z.string().min(1).max(100),
  reading: z.string().min(1).max(150),
  status: z.enum(['known', 'unknown']),
  updatedAt: z.string().min(1).max(64),
});
export type ReaderWordOverride = z.infer<typeof ReaderWordOverrideSchema>;

export const ReaderSessionLogSchema = z.object({
  id: z.string().min(1).max(128),
  documentId: z.string().min(1).max(128),
  dayKey: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  activeSeconds: z.number().int().min(0),
  chaptersCompleted: z.number().int().min(0),
  wordsEncountered: z.number().int().min(0),
  wordsSaved: z.number().int().min(0),
  startedAt: z.string().min(1).max(64),
  updatedAt: z.string().min(1).max(64),
});
export type ReaderSessionLog = z.infer<typeof ReaderSessionLogSchema>;

export const ReaderPreferencesSchema = z.object({
  mode: ReaderModeSchema.default('assisted'),
  furiganaMode: ReaderFuriganaModeSchema.default('unknown'),
  writingMode: ReaderWritingModeSchema.default('horizontal'),
  theme: ReaderThemeSchema.default('midnight'),
  fontFamily: ReaderFontFamilySchema.default('serif'),
  fontSizePx: z.number().int().min(14).max(34).default(19),
  lineHeight: z.number().min(1.4).max(2.6).default(1.9),
  maxWidthPx: z.number().int().min(480).max(1200).default(760),
  highlightUnknown: z.boolean().default(true),
});
export type ReaderPreferences = z.infer<typeof ReaderPreferencesSchema>;

export const DEFAULT_READER_PREFERENCES: ReaderPreferences = {
  mode: 'assisted',
  furiganaMode: 'unknown',
  writingMode: 'horizontal',
  theme: 'midnight',
  fontFamily: 'serif',
  fontSizePx: 19,
  lineHeight: 1.9,
  maxWidthPx: 760,
  highlightUnknown: true,
};

const FORBIDDEN_TRANSFER_KEYS = new Set([
  'apiKey',
  'apikey',
  'api_key',
  'geminiKey',
  'secret',
  'token',
  'credentials',
  'password',
]);

function containsForbiddenTransferKeys(value: unknown, depth = 0): boolean {
  if (depth > 6 || value == null || typeof value !== 'object') return false;
  if (Array.isArray(value)) return value.some((item) => containsForbiddenTransferKeys(item, depth + 1));
  for (const [key, nested] of Object.entries(value)) {
    if (FORBIDDEN_TRANSFER_KEYS.has(key)) return true;
    if (containsForbiddenTransferKeys(nested, depth + 1)) return true;
  }
  return false;
}

export const YakouReaderTransferSchema = z
  .object({
    format: z.literal('yakou-reader-transfer'),
    schemaVersion: z.literal(1),
    exportedAt: z.string().min(1).max(64),
    sourceApp: z.enum(['yakou-extension', 'yakou-web']),
    title: z.string().min(1).max(300),
    text: z.string().min(1).max(50_000),
    sourceUrl: SafeHttpUrlSchema.optional(),
    sourceTitle: z.string().max(300).optional(),
  })
  .strict()
  .superRefine((bundle, ctx) => {
    if (containsForbiddenTransferKeys(bundle)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Reader transfer bundle must not contain API keys, tokens, or secret fields.',
      });
    }
  });

export type YakouReaderTransferV1 = z.infer<typeof YakouReaderTransferSchema>;
