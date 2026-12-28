import { z } from 'zod';
import { CreateVocabularyInputSchema } from './vocabulary.js';
import { YakouSettingsSchema } from './settings.js';
import { TranslationTargetLanguageSchema } from './translation.js';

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
  // --- Trusted-extension-page-ONLY RPCs (background rejects if sender.tab exists!) ---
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
]);

export type RuntimeMessage = z.infer<typeof RuntimeMessageSchema>;

export const TRUSTED_ONLY_MESSAGE_TYPES = new Set<RuntimeMessage['type']>([
  'SET_GEMINI_KEY',
  'CLEAR_GEMINI_KEY',
  'GET_GEMINI_KEY_STATUS',
  'TEST_GEMINI_CONNECTION',
  'LIST_GEMINI_MODELS',
]);

export const OffscreenMessageSchema = z.discriminatedUnion('type', [
  z
    .object({
      target: z.literal('offscreen'),
      type: z.literal('OFFSCREEN_BUILTIN_CHECK'),
      targetLanguage: TranslationTargetLanguageSchema,
    })
    .strict(),
  z
    .object({
      target: z.literal('offscreen'),
      type: z.literal('OFFSCREEN_BUILTIN_TRANSLATE'),
      text: z.string().min(1).max(4000),
      targets: z.array(TranslationTargetLanguageSchema).min(1).max(2),
      requestId: z.string().max(64).optional(),
    })
    .strict(),
  z
    .object({
      target: z.literal('offscreen'),
      type: z.literal('OFFSCREEN_BUILTIN_DESTROY'),
    })
    .strict(),
]);

export type OffscreenMessage = z.infer<typeof OffscreenMessageSchema>;

export interface RuntimeErrorResponse {
  ok: false;
  error: string;
  code?: string;
}

export interface RuntimeSuccessResponse<T = unknown> {
  ok: true;
  data: T;
}

export type RuntimeResponse<T = unknown> = RuntimeSuccessResponse<T> | RuntimeErrorResponse;
