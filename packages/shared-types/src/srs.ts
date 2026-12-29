import { z } from 'zod';
import {
  JlptLevelSchema,
  MinedSentenceSchema,
  ViMeaningStatusSchema,
  VocabularySourceContextSchema,
} from './vocabulary.js';
import { OcrProvenanceSchema } from './ocr.js';

export const SrsCardTypeSchema = z.enum([
  'kanji-to-meaning',
  'kana-to-meaning',
  'vi-to-ja',
  'en-to-ja',
  'ja-to-kana',
  'sentence-cloze',
  'listening-recognition',
]);

export type SrsCardType = z.infer<typeof SrsCardTypeSchema>;

export const ALL_SRS_CARD_TYPES: SrsCardType[] = [
  'kanji-to-meaning',
  'kana-to-meaning',
  'vi-to-ja',
  'en-to-ja',
  'ja-to-kana',
  'sentence-cloze',
  'listening-recognition',
];

/**
 * 1 = Again, 2 = Hard, 3 = Good, 4 = Easy (aligned with ts-fsrs Rating enum).
 */
export const SrsRatingSchema = z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]);
export type SrsRating = z.infer<typeof SrsRatingSchema>;

/**
 * 0 = New, 1 = Learning, 2 = Review, 3 = Relearning (aligned with ts-fsrs State enum).
 */
export const SrsCardStateSchema = z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]);
export type SrsCardState = z.infer<typeof SrsCardStateSchema>;

export const FsrsSchedulingStateSchema = z.object({
  due: z.string().min(1).max(64),
  stability: z.number().min(0),
  difficulty: z.number().min(0),
  elapsedDays: z.number().min(0),
  scheduledDays: z.number().min(0),
  learningSteps: z.number().int().min(0).default(0),
  reps: z.number().int().min(0),
  lapses: z.number().int().min(0),
  state: SrsCardStateSchema,
  lastReview: z.string().min(1).max(64).optional(),
});

export type FsrsSchedulingState = z.infer<typeof FsrsSchedulingStateSchema>;

export const SrsCardTemplateConfigSchema = z.object({
  showFuriganaOnFront: z.boolean().default(false),
  showSinoViOnBack: z.boolean().default(true),
  showEnglishOnBack: z.boolean().default(true),
  showExampleSentence: z.boolean().default(true),
  showSourceContext: z.boolean().default(true),
  autoPlayAudioOnListening: z.boolean().default(true),
  enableTypingCheck: z.boolean().default(true),
});

export type SrsCardTemplateConfig = z.infer<typeof SrsCardTemplateConfigSchema>;

export const DEFAULT_SRS_CARD_TEMPLATE: SrsCardTemplateConfig = {
  showFuriganaOnFront: false,
  showSinoViOnBack: true,
  showEnglishOnBack: true,
  showExampleSentence: true,
  showSourceContext: true,
  autoPlayAudioOnListening: true,
  enableTypingCheck: true,
};

export const SrsDeckSchema = z.object({
  id: z.string().min(1).max(128),
  name: z.string().min(1).max(120),
  parentId: z.string().min(1).max(128).optional(),
  description: z.string().max(400).optional(),
  enabledCardTypes: z.array(SrsCardTypeSchema).min(1).max(7),
  dailyNewLimit: z.number().int().min(0).max(500).default(20),
  dailyReviewLimit: z.number().int().min(0).max(2000).default(200),
  dailyGoalCards: z.number().int().min(1).max(500).default(20),
  desiredRetention: z.number().min(0.7).max(0.99).default(0.9),
  enableFuzz: z.boolean().default(true),
  template: SrsCardTemplateConfigSchema.default(DEFAULT_SRS_CARD_TEMPLATE),
  createdAt: z.string().min(1).max(64),
  updatedAt: z.string().min(1).max(64),
});

export type SrsDeck = z.infer<typeof SrsDeckSchema>;

export const SrsNoteSchema = z.object({
  id: z.string().min(1).max(128),
  dedupeKey: z.string().min(1).max(256),
  vocabularyId: z.string().min(1).max(128).optional(),
  deckId: z.string().min(1).max(128),
  headword: z.string().min(1).max(100),
  reading: z.string().min(1).max(150),
  furigana: z.string().max(300).optional(),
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
  source: VocabularySourceContextSchema.optional(),
  additionalSentences: z.array(MinedSentenceSchema).max(50).optional(),
  ocrProvenance: OcrProvenanceSchema.optional(),
  ocrImageAttachmentId: z.string().min(1).max(128).optional(),
  tags: z.array(z.string().min(1).max(40)).max(30).default([]),
  createdAt: z.string().min(1).max(64),
  updatedAt: z.string().min(1).max(64),
});

export type SrsNote = z.infer<typeof SrsNoteSchema>;

export const SrsCardSchema = z.object({
  id: z.string().min(1).max(196),
  noteId: z.string().min(1).max(128),
  deckId: z.string().min(1).max(128),
  cardType: SrsCardTypeSchema,
  scheduling: FsrsSchedulingStateSchema,
  suspended: z.boolean().default(false),
  createdAt: z.string().min(1).max(64),
  updatedAt: z.string().min(1).max(64),
});

export type SrsCard = z.infer<typeof SrsCardSchema>;

export const SrsReviewLogSchema = z.object({
  id: z.string().min(1).max(128),
  reviewEventId: z.string().min(1).max(128),
  cardId: z.string().min(1).max(196),
  noteId: z.string().min(1).max(128),
  deckId: z.string().min(1).max(128),
  cardType: SrsCardTypeSchema,
  rating: SrsRatingSchema,
  stateBefore: SrsCardStateSchema,
  stateAfter: SrsCardStateSchema,
  reviewedAt: z.string().min(1).max(64),
  dayKey: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  elapsedDays: z.number().min(0),
  scheduledDays: z.number().min(0),
  durationMs: z.number().int().min(0).max(3_600_000),
  prevScheduling: FsrsSchedulingStateSchema,
});

export type SrsReviewLog = z.infer<typeof SrsReviewLogSchema>;

export const SrsStudySessionSchema = z.object({
  id: z.string().min(1).max(128),
  deckId: z.string().min(1).max(128),
  dayKey: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  startedAt: z.string().min(1).max(64),
  updatedAt: z.string().min(1).max(64),
  completedAt: z.string().min(1).max(64).optional(),
  reviewedCount: z.number().int().min(0),
  newStudiedCount: z.number().int().min(0),
  againCount: z.number().int().min(0),
  hardCount: z.number().int().min(0),
  goodCount: z.number().int().min(0),
  easyCount: z.number().int().min(0),
  lastReviewLogId: z.string().min(1).max(128).optional(),
});

export type SrsStudySession = z.infer<typeof SrsStudySessionSchema>;

export const ANKI_FIELD_NAMES = [
  'Japanese',
  'Reading',
  'Furigana',
  'SinoVietnamese',
  'Vietnamese',
  'English',
  'PartOfSpeech',
  'JLPT',
  'ExampleJapanese',
  'ExampleVietnamese',
  'ExampleEnglish',
  'Source',
  'Tags',
] as const;

export type AnkiFieldName = (typeof ANKI_FIELD_NAMES)[number];

const FORBIDDEN_BACKUP_KEYS = new Set([
  'apiKey',
  'apikey',
  'api_key',
  'geminiKey',
  'secret',
  'token',
  'credentials',
  'password',
]);

function containsForbiddenBackupKeys(value: unknown, depth = 0): boolean {
  if (depth > 8 || value == null || typeof value !== 'object') return false;
  if (Array.isArray(value)) return value.some((item) => containsForbiddenBackupKeys(item, depth + 1));
  for (const [key, nested] of Object.entries(value)) {
    if (FORBIDDEN_BACKUP_KEYS.has(key)) return true;
    if (containsForbiddenBackupKeys(nested, depth + 1)) return true;
  }
  return false;
}

export const YakouLearningBackupSchema = z
  .object({
    format: z.literal('yakou-learning-backup'),
    schemaVersion: z.literal(1),
    exportedAt: z.string().min(1).max(64),
    sourceApp: z.enum(['yakou-extension', 'yakou-web']),
    decks: z.array(SrsDeckSchema).max(500),
    notes: z.array(SrsNoteSchema).max(50_000),
    cards: z.array(SrsCardSchema).max(350_000),
    reviewLogs: z.array(SrsReviewLogSchema).max(500_000),
  })
  .strict()
  .superRefine((bundle, ctx) => {
    if (containsForbiddenBackupKeys(bundle)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Learning backup must not contain API keys, tokens, or secret fields.',
      });
    }
  });

export type YakouLearningBackupV1 = z.infer<typeof YakouLearningBackupSchema>;
