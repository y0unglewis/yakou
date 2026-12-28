import { z } from 'zod';

export const GeminiTranslateResponseSchema = z.object({
  translationVi: z.string().max(4000).optional(),
  translationEn: z.string().max(4000).optional(),
});

export const GrammarPointSchema = z.object({
  pattern: z.string().min(1).max(200),
  explanation: z.string().min(1).max(1000),
  example: z.string().max(400).optional(),
});

export const GeminiExplainResponseSchema = z.object({
  summary: z.string().max(1500).optional(),
  grammarPoints: z.array(GrammarPointSchema).max(10).default([]),
  nuanceNotes: z.string().max(2000).optional(),
});

export const GEMINI_TRANSLATE_RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    translationVi: {
      type: 'STRING',
      description: 'Natural Vietnamese translation of <source_text>. Empty string if not requested.',
    },
    translationEn: {
      type: 'STRING',
      description: 'Natural English translation of <source_text>. Empty string if not requested.',
    },
  },
} as const;

export const GEMINI_EXPLAIN_RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    summary: {
      type: 'STRING',
      description: 'Concise overall explanation of the sentence meaning in the requested language.',
    },
    grammarPoints: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          pattern: { type: 'STRING' },
          explanation: { type: 'STRING' },
          example: { type: 'STRING' },
        },
        required: ['pattern', 'explanation'],
      },
    },
    nuanceNotes: {
      type: 'STRING',
      description: 'Politeness level, register, omitted subjects, or vocabulary nuance.',
    },
  },
  required: ['grammarPoints'],
} as const;
