import { z } from 'zod';
import { CreateVocabularyInputSchema } from './vocabulary.js';
import { YakouSettingsSchema } from './settings.js';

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
  z
    .object({
      type: z.literal('GET_DICT_STATS'),
    })
    .strict(),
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
]);

export type RuntimeMessage = z.infer<typeof RuntimeMessageSchema>;

export interface RuntimeErrorResponse {
  ok: false;
  error: string;
}

export interface RuntimeSuccessResponse<T = unknown> {
  ok: true;
  data: T;
}

export type RuntimeResponse<T = unknown> = RuntimeSuccessResponse<T> | RuntimeErrorResponse;
