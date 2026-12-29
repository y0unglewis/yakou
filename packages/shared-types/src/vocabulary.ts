import { z } from 'zod';
import { OcrProvenanceSchema } from './ocr.js';

export function isSafeHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export const SafeHttpUrlSchema = z
  .string()
  .max(2048)
  .refine((val) => isSafeHttpUrl(val), {
    message: 'Only http:// and https:// URLs are allowed.',
  });

export const JlptLevelSchema = z.enum(['N5', 'N4', 'N3', 'N2', 'N1']);
export const ViMeaningStatusSchema = z
  .enum(['human-reviewed', 'imported', 'ai-reviewed', 'ai-generated', 'unavailable', 'verified'])
  .transform((val) => (val === 'verified' ? 'human-reviewed' : val));

export const VocabularySourceContextSchema = z.object({
  url: SafeHttpUrlSchema.optional(),
  title: z.string().max(300).optional(),
  capturedAt: z.string().datetime({ offset: true }).or(z.string().min(1).max(64)),
  documentId: z.string().max(128).optional(),
  chapterIndex: z.number().int().min(0).max(10_000).optional(),
  chapterTitle: z.string().max(300).optional(),
  paragraphIndex: z.number().int().min(0).max(100_000).optional(),
});

export type VocabularySourceContext = z.infer<typeof VocabularySourceContextSchema>;

export const MinedSentenceSchema = z.object({
  sentence: z.string().min(1).max(1000),
  translationVi: z.string().max(2000).optional(),
  translationEn: z.string().max(2000).optional(),
  translationProvider: z.string().max(64).optional(),
  documentId: z.string().max(128).optional(),
  documentTitle: z.string().max(300).optional(),
  chapterIndex: z.number().int().min(0).max(10_000).optional(),
  chapterTitle: z.string().max(300).optional(),
  paragraphIndex: z.number().int().min(0).max(100_000).optional(),
  capturedAt: z.string().min(1).max(64),
});

export type MinedSentence = z.infer<typeof MinedSentenceSchema>;

export const VocabularyItemSchema = z.object({
  id: z.string().min(1).max(128),
  dedupeKey: z.string().min(1).max(256),
  dictionaryId: z.string().max(64).optional(),
  headword: z.string().min(1).max(100),
  reading: z.string().min(1).max(150),
  meaningsVi: z.array(z.string().max(300)).max(30),
  viStatus: ViMeaningStatusSchema.default('unavailable'),
  meaningsEn: z.array(z.string().max(300)).max(30),
  sinoVi: z.array(z.string().max(120)).max(40).default([]),
  pos: z.array(z.string().max(64)).max(20).default([]),
  jlptLevel: JlptLevelSchema.optional(),
  sentence: z.string().max(1000).optional(),
  translationVi: z.string().max(2000).optional(),
  translationEn: z.string().max(2000).optional(),
  translationProvider: z.string().max(64).optional(),
  grammarNotes: z.string().max(4000).optional(),
  notes: z.string().max(2000).optional(),
  tags: z.array(z.string().min(1).max(40)).max(30).default([]),
  source: VocabularySourceContextSchema.optional(),
  additionalSentences: z.array(MinedSentenceSchema).max(50).optional(),
  ocrProvenance: OcrProvenanceSchema.optional(),
  ocrImageAttachmentId: z.string().min(1).max(128).optional(),
  createdAt: z.string().min(1).max(64),
  updatedAt: z.string().min(1).max(64),
});

export type VocabularyItem = z.infer<typeof VocabularyItemSchema>;

export const CreateVocabularyInputSchema = z.object({
  dictionaryId: z.string().max(64).optional(),
  headword: z.string().min(1).max(100),
  reading: z.string().min(1).max(150),
  meaningsVi: z.array(z.string().max(300)).max(30).default([]),
  viStatus: ViMeaningStatusSchema.default('unavailable'),
  meaningsEn: z.array(z.string().max(300)).max(30).default([]),
  sinoVi: z.array(z.string().max(120)).max(40).default([]),
  pos: z.array(z.string().max(64)).max(20).default([]),
  jlptLevel: JlptLevelSchema.optional(),
  sentence: z.string().max(1000).optional(),
  translationVi: z.string().max(2000).optional(),
  translationEn: z.string().max(2000).optional(),
  translationProvider: z.string().max(64).optional(),
  grammarNotes: z.string().max(4000).optional(),
  notes: z.string().max(2000).optional(),
  tags: z.array(z.string().min(1).max(40)).max(30).default([]),
  source: VocabularySourceContextSchema.optional(),
  additionalSentences: z.array(MinedSentenceSchema).max(50).optional(),
  ocrProvenance: OcrProvenanceSchema.optional(),
  ocrImageAttachmentId: z.string().min(1).max(128).optional(),
});

export type CreateVocabularyInput = z.infer<typeof CreateVocabularyInputSchema>;

export const UpdateVocabularyInputSchema = z.object({
  meaningsVi: z.array(z.string().max(300)).max(30).optional(),
  viStatus: ViMeaningStatusSchema.optional(),
  meaningsEn: z.array(z.string().max(300)).max(30).optional(),
  sentence: z.string().max(1000).optional(),
  translationVi: z.string().max(2000).optional(),
  translationEn: z.string().max(2000).optional(),
  translationProvider: z.string().max(64).optional(),
  grammarNotes: z.string().max(4000).optional(),
  notes: z.string().max(2000).optional(),
  tags: z.array(z.string().min(1).max(40)).max(30).optional(),
  jlptLevel: JlptLevelSchema.nullable().optional(),
  additionalSentences: z.array(MinedSentenceSchema).max(50).optional(),
  ocrProvenance: OcrProvenanceSchema.optional(),
  ocrImageAttachmentId: z.string().min(1).max(128).nullable().optional(),
});

export type UpdateVocabularyInput = z.infer<typeof UpdateVocabularyInputSchema>;

export interface VocabularyFilter {
  query?: string;
  jlptLevel?: 'N5' | 'N4' | 'N3' | 'N2' | 'N1' | 'ALL';
  tag?: string;
  sortBy?: 'newest' | 'oldest' | 'headword';
}

export interface DuplicateCheckResult {
  isDuplicate: boolean;
  existing?: VocabularyItem;
}

const FORBIDDEN_SECRET_KEYS = new Set([
  'apiKey',
  'apikey',
  'api_key',
  'geminiKey',
  'secret',
  'token',
  'credentials',
  'password',
]);

function containsForbiddenKeys(value: unknown, depth = 0): boolean {
  if (depth > 6 || value == null || typeof value !== 'object') return false;
  if (Array.isArray(value)) return value.some((item) => containsForbiddenKeys(item, depth + 1));
  for (const [key, nested] of Object.entries(value)) {
    if (FORBIDDEN_SECRET_KEYS.has(key)) return true;
    if (containsForbiddenKeys(nested, depth + 1)) return true;
  }
  return false;
}

export const YakouExportBundleSchema = z
  .object({
    format: z.literal('yakou-vocabulary-export'),
    schemaVersion: z.literal(1),
    exportedAt: z.string().min(1).max(64),
    sourceApp: z.enum(['yakou-extension', 'yakou-web']),
    items: z.array(VocabularyItemSchema).max(50_000),
  })
  .strict()
  .superRefine((bundle, ctx) => {
    if (containsForbiddenKeys(bundle)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Export bundle must not contain API keys, tokens, or secret fields.',
      });
    }
  });

export type YakouExportBundleV1 = z.infer<typeof YakouExportBundleSchema>;

export interface ImportResult {
  ok: boolean;
  imported: number;
  updated: number;
  skippedDuplicates: number;
  errors: string[];
}
