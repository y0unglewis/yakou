import { z } from 'zod';

export const OcrOrientationSchema = z.enum(['horizontal', 'vertical', 'auto']);
export type OcrOrientation = z.infer<typeof OcrOrientationSchema>;

export const OcrLanguageModelSchema = z.enum(['jpn', 'jpn_vert']);
export type OcrLanguageModel = z.infer<typeof OcrLanguageModelSchema>;

export const OcrPreprocessConfigSchema = z.object({
  grayscale: z.boolean().default(true),
  contrast: z.number().min(0.5).max(3.0).default(1.25),
  threshold: z.number().int().min(0).max(255).nullable().default(null),
  invert: z.boolean().default(false),
  upscale: z.union([z.literal(1), z.literal(1.5), z.literal(2)]).default(1),
  rotation: z
    .union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)])
    .default(0),
});
export type OcrPreprocessConfig = z.infer<typeof OcrPreprocessConfigSchema>;

export const DEFAULT_OCR_PREPROCESS_CONFIG: OcrPreprocessConfig = {
  grayscale: true,
  contrast: 1.25,
  threshold: null,
  invert: false,
  upscale: 1,
  rotation: 0,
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

export const OcrProvenanceSchema = z.object({
  engine: z.literal('tesseract.js'),
  engineVersion: z.string().min(1).max(32),
  model: OcrLanguageModelSchema,
  orientation: OcrOrientationSchema,
  confidence: z.number().min(0).max(100),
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
  confidence: z.number().min(0).max(100),
  model: OcrLanguageModelSchema,
  orientation: OcrOrientationSchema,
  elapsedMs: z.number().min(0),
});
export type OcrRegionResult = z.infer<typeof OcrRegionResultSchema>;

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
