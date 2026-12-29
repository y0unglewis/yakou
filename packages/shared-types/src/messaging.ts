import { z } from 'zod';
import { CreateVocabularyInputSchema } from './vocabulary.js';
import { YakouSettingsSchema } from './settings.js';
import { TranslationTargetLanguageSchema } from './translation.js';
import {
  OcrCaptureGeometrySchema,
  OcrCropRectSchema,
  VisionOcrOperationSchema,
  VisionOcrRequestSheetSchema,
} from './ocr.js';

export const RuntimeMessageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('PING') }).strict(),
  z
    .object({
      type: z.literal('LOOKUP_TEXT'),
      text: z.string().min(1).max(500),
      limit: z.number().int().min(1).max(15).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('SAVE_VOCAB'),
      item: CreateVocabularyInputSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal('CHECK_DUPLICATE'),
      headword: z.string().min(1).max(100),
      reading: z.string().min(1).max(150),
    })
    .strict(),
  z.object({ type: z.literal('GET_SETTINGS') }).strict(),
  z
    .object({
      type: z.literal('UPDATE_SETTINGS'),
      patch: YakouSettingsSchema.partial(),
    })
    .strict(),
  z.object({ type: z.literal('GET_DICT_STATS') }).strict(),
  z
    .object({
      type: z.literal('ENABLE_ACTIVE_TAB'),
      tabId: z.number().int().positive(),
    })
    .strict(),
  z
    .object({
      type: z.literal('AUTHORIZE_ORIGIN'),
      origin: z.string().min(8).max(256),
      enabled: z.boolean(),
    })
    .strict(),
  // --- Phase 2 Translation RPCs (safe for overlay/popup/options) ---
  z
    .object({
      type: z.literal('TRANSLATE_TEXT'),
      text: z.string().min(1).max(4000),
      targets: z.array(TranslationTargetLanguageSchema).min(1).max(2).optional(),
      contextSentence: z.string().max(1000).optional(),
      requestId: z.string().min(1).max(64).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('EXPLAIN_TEXT'),
      text: z.string().min(1).max(4000),
      targets: z.array(TranslationTargetLanguageSchema).min(1).max(2).optional(),
      contextSentence: z.string().max(1000).optional(),
      requestId: z.string().min(1).max(64).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('CANCEL_TRANSLATION'),
      requestId: z.string().min(1).max(64),
    })
    .strict(),
  z.object({ type: z.literal('GET_TRANSLATION_CAPABILITIES') }).strict(),
  z.object({ type: z.literal('GET_TRANSLATION_USAGE') }).strict(),
  z.object({ type: z.literal('CLEAR_TRANSLATION_CACHE') }).strict(),
  // --- Non-secret cache bridge RPCs for document-context Chrome Built-in Translator ---
  z
    .object({
      type: z.literal('GET_CACHED_TRANSLATION'),
      providerId: z.literal('chrome-built-in-translator'),
      text: z.string().min(1).max(4000),
      targets: z.array(TranslationTargetLanguageSchema).min(1).max(2),
    })
    .strict(),
  z
    .object({
      type: z.literal('STORE_CACHED_TRANSLATION'),
      text: z.string().min(1).max(4000),
      targets: z.array(TranslationTargetLanguageSchema).min(1).max(2),
      translationVi: z.string().max(8000).optional(),
      translationEn: z.string().max(8000).optional(),
      partialErrors: z.record(TranslationTargetLanguageSchema, z.string().max(400)).optional(),
      elapsedMs: z.number().min(0).max(600_000),
      estimatedInputTokens: z.number().int().min(0).max(100_000).optional(),
      estimatedOutputTokens: z.number().int().min(0).max(100_000).optional(),
    })
    .strict(),
  z.object({ type: z.literal('RECORD_BUILTIN_FAILURE') }).strict(),
  // --- Trusted-extension-page-ONLY RPCs (background enforces strict sender allowlist!) ---
  z
    .object({
      type: z.literal('SET_GEMINI_KEY'),
      apiKey: z.string().min(10).max(256),
    })
    .strict(),
  z.object({ type: z.literal('CLEAR_GEMINI_KEY') }).strict(),
  z.object({ type: z.literal('GET_GEMINI_KEY_STATUS') }).strict(),
  z
    .object({
      type: z.literal('TEST_GEMINI_CONNECTION'),
      model: z.string().max(128).optional(),
    })
    .strict(),
  z.object({ type: z.literal('LIST_GEMINI_MODELS') }).strict(),
  // --- Phase 5 Screenshot OCR RPCs ---
  z
    .object({
      type: z.literal('START_SCREENSHOT_OCR'),
      tabId: z.number().int().positive(),
    })
    .strict(),
  z
    .object({
      type: z.literal('COMPLETE_SCREENSHOT_OCR'),
      captureToken: z.string().min(16).max(128),
      rect: OcrCropRectSchema,
      pageUrl: z.string().min(1).max(2048),
      pageTitle: z.string().max(300).optional(),
      captureGeometry: OcrCaptureGeometrySchema.optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('CANCEL_SCREENSHOT_OCR'),
      captureToken: z.string().min(16).max(128).optional(),
    })
    .strict(),
  z.object({ type: z.literal('CONSUME_PENDING_OCR_CROP') }).strict(),
  // --- Phase 5.2 Gemini Vision OCR RPCs (trusted extension pages ONLY!) ---
  z
    .object({
      type: z.literal('VISION_OCR_REGIONS'),
      operation: VisionOcrOperationSchema,
      sheets: z.array(VisionOcrRequestSheetSchema).min(1).max(16),
      targets: z.array(TranslationTargetLanguageSchema).min(1).max(2).optional(),
      sessionLanguageHint: z.enum(['ja', 'zh', 'mixed', 'auto']).optional(),
      requestId: z.string().min(1).max(64).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('CANCEL_VISION_OCR'),
      requestId: z.string().min(1).max(64),
    })
    .strict(),
  // --- Phase 5.3 On-page manga overlay RPCs (trusted extension pages ONLY!) ---
  z
    .object({
      type: z.literal('PUSH_MANGA_OVERLAY_TO_TAB'),
      tabId: z.number().int().positive(),
      expectedOrigin: z.string().min(8).max(256),
      expectedUrl: z.string().min(8).max(2048),
      expectedDocumentId: z.string().min(8).max(128),
      captureGeometry: OcrCaptureGeometrySchema,
      mode: z.enum(['immersion', 'bilingual', 'translation']),
      items: z
        .array(
          z
            .object({
              regionId: z.string().min(1).max(64),
              x: z.number().min(0),
              y: z.number().min(0),
              width: z.number().min(1),
              height: z.number().min(1),
              japanese: z.string().max(4000),
              translationVi: z.string().max(4000).optional(),
              translationEn: z.string().max(4000).optional(),
              engine: z.enum(['tesseract.js', 'gemini-vision']).optional(),
              uncertain: z.boolean().optional(),
            })
            .strict(),
        )
        .min(1)
        .max(48),
    })
    .strict(),
  z
    .object({
      type: z.literal('CLEAR_MANGA_OVERLAY'),
      tabId: z.number().int().positive(),
    })
    .strict(),
]);

export type RuntimeMessage = z.infer<typeof RuntimeMessageSchema>;

export const TRUSTED_ONLY_MESSAGE_TYPES = new Set<RuntimeMessage['type']>([
  'SET_GEMINI_KEY',
  'CLEAR_GEMINI_KEY',
  'GET_GEMINI_KEY_STATUS',
  'TEST_GEMINI_CONNECTION',
  'LIST_GEMINI_MODELS',
  'START_SCREENSHOT_OCR',
  'CONSUME_PENDING_OCR_CROP',
  'VISION_OCR_REGIONS',
  'CANCEL_VISION_OCR',
  'PUSH_MANGA_OVERLAY_TO_TAB',
  'CLEAR_MANGA_OVERLAY',
]);

export interface RuntimeErrorResponse {
  ok: false;
  error: string;
  code?: string;
  fallbackEligible?: boolean;
}

export interface RuntimeSuccessResponse<T = unknown> {
  ok: true;
  data: T;
}

export type RuntimeResponse<T = unknown> = RuntimeSuccessResponse<T> | RuntimeErrorResponse;
