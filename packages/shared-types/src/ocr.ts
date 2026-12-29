import { z } from 'zod';

export const OcrOrientationSchema = z.enum(['horizontal', 'vertical', 'auto']);
export type OcrOrientation = z.infer<typeof OcrOrientationSchema>;

export const OcrLanguageModelSchema = z.enum(['jpn', 'jpn_vert']);
export type OcrLanguageModel = z.infer<typeof OcrLanguageModelSchema>;

export const OcrPresetIdSchema = z.enum([
  'original',
  'default',
  'manga-vertical',
  'manga-horizontal',
  'small-text',
  'white-on-dark',
  'custom',
]);
export type OcrPresetId = z.infer<typeof OcrPresetIdSchema>;

export const OcrPsmSchema = z.enum(['auto', '5', '6', '11']);
export type OcrPsm = z.infer<typeof OcrPsmSchema>;

export const OcrPreprocessConfigSchema = z.object({
  grayscale: z.boolean().default(true),
  contrast: z.number().min(0.5).max(3.0).default(1.25),
  threshold: z.number().int().min(0).max(255).nullable().default(null),
  invert: z.boolean().default(false),
  upscale: z.union([z.literal(1), z.literal(1.5), z.literal(2)]).default(1),
  rotation: z
    .union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)])
    .default(0),
  adaptiveThreshold: z.boolean().default(false),
  denoise: z.boolean().default(false),
  padding: z.number().int().min(0).max(48).default(0),
  psm: OcrPsmSchema.default('auto'),
});
export type OcrPreprocessConfig = z.infer<typeof OcrPreprocessConfigSchema>;

export const DEFAULT_OCR_PREPROCESS_CONFIG: OcrPreprocessConfig = {
  grayscale: true,
  contrast: 1.25,
  threshold: null,
  invert: false,
  upscale: 1,
  rotation: 0,
  adaptiveThreshold: false,
  denoise: false,
  padding: 0,
  psm: 'auto',
};

export const OcrProviderModeSchema = z.enum(['local', 'gemini-vision', 'hybrid']);
export type OcrProviderMode = z.infer<typeof OcrProviderModeSchema>;

export const VisionOcrOperationSchema = z.enum(['transcribe', 'transcribe-and-translate']);
export type VisionOcrOperation = z.infer<typeof VisionOcrOperationSchema>;

export const OcrSettingsSchema = z.object({
  mode: OcrProviderModeSchema.default('local'),
  preset: OcrPresetIdSchema.default('manga-vertical'),
  externalImageConsent: z.boolean().default(false),
  visionTargets: z
    .array(z.enum(['vi', 'en']))
    .min(1)
    .max(2)
    .default(['vi', 'en']),
  maxBatchConcurrency: z.number().int().min(1).max(3).default(2),
});
export type OcrSettings = z.infer<typeof OcrSettingsSchema>;

export const DEFAULT_OCR_SETTINGS: OcrSettings = {
  mode: 'local',
  preset: 'manga-vertical',
  externalImageConsent: false,
  visionTargets: ['vi', 'en'],
  maxBatchConcurrency: 2,
};

export const OcrCropRectSchema = z.object({
  x: z.number().min(0),
  y: z.number().min(0),
  width: z.number().min(1),
  height: z.number().min(1),
  viewportWidth: z.number().min(1).optional(),
  viewportHeight: z.number().min(1).optional(),
  devicePixelRatio: z.number().min(0.25).max(10).optional(),
});
export type OcrCropRect = z.infer<typeof OcrCropRectSchema>;

export const OcrAnchorImageSchema = z.object({
  src: z.string().max(2048),
  naturalWidth: z.number().int().min(0),
  naturalHeight: z.number().int().min(0),
  rectDocX: z.number(),
  rectDocY: z.number(),
  rectWidth: z.number().min(1),
  rectHeight: z.number().min(1),
});
export type OcrAnchorImage = z.infer<typeof OcrAnchorImageSchema>;

export const OcrCaptureGeometrySchema = z.object({
  documentId: z.string().min(8).max(128),
  captureId: z.string().min(8).max(128),
  captureUrl: z.string().min(1).max(2048),
  scrollX: z.number(),
  scrollY: z.number(),
  viewportWidth: z.number().min(1),
  viewportHeight: z.number().min(1),
  devicePixelRatio: z.number().min(0.25).max(10),
  visualZoom: z.number().min(0.1).max(10),
  anchorImage: OcrAnchorImageSchema.optional(),
});
export type OcrCaptureGeometry = z.infer<typeof OcrCaptureGeometrySchema>;

export const OcrDetectedLanguageSchema = z.enum([
  'ja',
  'zh-Hans',
  'zh-Hant',
  'ambiguous-han',
  'mixed',
  'other',
]);
export type OcrDetectedLanguage = z.infer<typeof OcrDetectedLanguageSchema>;

export const OcrProvenanceSchema = z.object({
  engine: z.enum(['tesseract.js', 'gemini-vision']),
  engineVersion: z.string().min(1).max(32),
  model: z.string().min(1).max(128),
  orientation: OcrOrientationSchema,
  /** Tesseract numeric confidence (0–100); null/omitted for AI Vision (never fabricated). */
  confidence: z.number().min(0).max(100).nullable().optional(),
  uncertain: z.boolean().optional(),
  uncertaintyReason: z.string().max(400).optional(),
  detectedLanguage: OcrDetectedLanguageSchema.optional(),
  preset: OcrPresetIdSchema.optional(),
  batched: z.boolean().optional(),
  rawText: z.string().max(4000),
  corrected: z.boolean(),
  preprocessed: z.boolean(),
  capturedAt: z.string().min(1).max(64),
  sourceType: z.enum(['screenshot', 'manga-studio', 'local-upload']),
  sourceTitle: z.string().max(300).optional(),
});
export type OcrProvenance = z.infer<typeof OcrProvenanceSchema>;

export const MAX_OCR_ATTACHMENT_BYTES = 512 * 1024; // 512 KB

export const OcrAttachmentSchema = z.object({
  id: z.string().min(1).max(128),
  vocabularyId: z.string().min(1).max(128),
  mimeType: z.enum(['image/png', 'image/jpeg', 'image/webp']),
  width: z.number().int().min(1).max(4096),
  height: z.number().int().min(1).max(4096),
  dataUrl: z.string().min(1).max(750_000),
  byteLength: z.number().int().min(1).max(MAX_OCR_ATTACHMENT_BYTES),
  createdAt: z.string().min(1).max(64),
});
export type OcrAttachment = z.infer<typeof OcrAttachmentSchema>;

export const OcrRegionResultSchema = z.object({
  regionId: z.string().min(1).max(64),
  order: z.number().int().min(0).max(500),
  rect: OcrCropRectSchema,
  rawText: z.string().max(8000),
  editedText: z.string().max(8000),
  confidence: z.number().min(0).max(100).nullable(),
  model: z.string().min(1).max(128),
  orientation: OcrOrientationSchema,
  elapsedMs: z.number().min(0),
  engine: z.enum(['tesseract.js', 'gemini-vision']).optional(),
  detectedLanguage: OcrDetectedLanguageSchema.optional(),
  uncertain: z.boolean().optional(),
  uncertaintyReason: z.string().max(400).optional(),
  translationVi: z.string().max(4000).optional(),
  translationEn: z.string().max(4000).optional(),
});
export type OcrRegionResult = z.infer<typeof OcrRegionResultSchema>;

export const VisionOcrRequestSheetSchema = z.object({
  sheetIndex: z.number().int().min(0).max(20),
  mimeType: z.enum(['image/jpeg', 'image/png']),
  base64: z.string().min(16).max(6_000_000),
  width: z.number().int().min(1).max(2048),
  height: z.number().int().min(1).max(2048),
  regionIds: z.array(z.string().min(1).max(64)).min(1).max(16),
  orientationHints: z.array(OcrOrientationSchema).max(16).optional(),
});
export type VisionOcrRequestSheet = z.infer<typeof VisionOcrRequestSheetSchema>;

export const VisionOcrRegionItemSchema = z.object({
  regionId: z.string().min(1).max(64),
  transcription: z.string().max(8000),
  translationVi: z.string().max(8000).optional(),
  translationEn: z.string().max(8000).optional(),
  orientation: OcrOrientationSchema.default('auto'),
  language: OcrDetectedLanguageSchema.default('ja'),
  uncertain: z.boolean().default(false),
  uncertaintyReason: z.string().max(400).optional(),
});
export type VisionOcrRegionItem = z.infer<typeof VisionOcrRegionItemSchema>;

export const VisionOcrBatchResponseSchema = z.object({
  sheetIndex: z.number().int().min(0),
  modelName: z.string().min(1).max(128),
  items: z.array(VisionOcrRegionItemSchema),
  elapsedMs: z.number().min(0),
  usage: z
    .object({
      promptTokens: z.number().int().min(0).optional(),
      candidatesTokens: z.number().int().min(0).optional(),
      thoughtsTokens: z.number().int().min(0).optional(),
      totalTokens: z.number().int().min(0).optional(),
    })
    .optional(),
});
export type VisionOcrBatchResponse = z.infer<typeof VisionOcrBatchResponseSchema>;

export const OcrAssetFileSchema = z.object({
  path: z.string().min(1).max(200),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  bytes: z.number().int().min(1),
  license: z.string().min(1).max(64),
  source: z.string().min(1).max(200),
});
export type OcrAssetFile = z.infer<typeof OcrAssetFileSchema>;

export const OcrAssetManifestSchema = z.object({
  schemaVersion: z.literal(1),
  generatedAt: z.string().min(1).max(64),
  engine: z.string().min(1).max(64),
  engineVersion: z.string().min(1).max(32),
  coreVersion: z.string().min(1).max(32),
  workerPath: z.string().min(1).max(200),
  coreDir: z.string().min(1).max(200),
  langDir: z.string().min(1).max(200),
  files: z.array(OcrAssetFileSchema).min(1),
});
export type OcrAssetManifest = z.infer<typeof OcrAssetManifestSchema>;
