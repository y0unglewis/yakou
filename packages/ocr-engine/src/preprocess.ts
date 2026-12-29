import type {
  OcrLanguageModel,
  OcrOrientation,
  OcrPreprocessConfig,
  OcrPresetId,
} from '@yakou/shared-types';

export const MAX_PREPROCESSED_PIXELS = 8_000_000; // 8 MP ceiling for OCR crops
export const MAX_PREPROCESSED_DIMENSION = 4096;

export interface OcrPresetDefinition {
  id: Exclude<OcrPresetId, 'custom'>;
  labelVi: string;
  labelEn: string;
  orientation: OcrOrientation;
  config: OcrPreprocessConfig;
}

export const OCR_PRESETS: Record<Exclude<OcrPresetId, 'custom'>, OcrPresetDefinition> = {
  original: {
    id: 'original',
    labelVi: 'Ảnh gốc + lề trắng (ưu tiên)',
    labelEn: 'Original + padding (recommended first)',
    orientation: 'auto',
    config: {
      grayscale: false,
      contrast: 1,
      threshold: null,
      invert: false,
      upscale: 1,
      rotation: 0,
      adaptiveThreshold: false,
      denoise: false,
      padding: 16,
      psm: 'auto',
    },
  },
  default: {
    id: 'default',
    labelVi: 'Mặc định (nhanh)',
    labelEn: 'Default (fast)',
    orientation: 'auto',
    config: {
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
    },
  },
  'manga-vertical': {
    id: 'manga-vertical',
    labelVi: 'Manga dọc (lề trắng + khử nhiễu)',
    labelEn: 'Manga Vertical (padding + denoise)',
    orientation: 'vertical',
    config: {
      grayscale: true,
      contrast: 1.35,
      threshold: null,
      invert: false,
      upscale: 2,
      rotation: 0,
      adaptiveThreshold: false,
      denoise: true,
      padding: 20,
      psm: '5',
    },
  },
  'manga-horizontal': {
    id: 'manga-horizontal',
    labelVi: 'Manga ngang (lề trắng + 2×)',
    labelEn: 'Manga Horizontal (padding + 2×)',
    orientation: 'horizontal',
    config: {
      grayscale: true,
      contrast: 1.3,
      threshold: null,
      invert: false,
      upscale: 2,
      rotation: 0,
      adaptiveThreshold: false,
      denoise: true,
      padding: 18,
      psm: '6',
    },
  },
  'small-text': {
    id: 'small-text',
    labelVi: 'Chữ nhỏ / nét mảnh (nhị phân thích ứng)',
    labelEn: 'Small text (adaptive threshold)',
    orientation: 'auto',
    config: {
      grayscale: true,
      contrast: 1.25,
      threshold: null,
      invert: false,
      upscale: 2,
      rotation: 0,
      adaptiveThreshold: true,
      denoise: true,
      padding: 20,
      psm: 'auto',
    },
  },
  'white-on-dark': {
    id: 'white-on-dark',
    labelVi: 'Chữ trắng nền tối (đảo màu)',
    labelEn: 'White on dark (invert)',
    orientation: 'auto',
    config: {
      grayscale: true,
      contrast: 1.3,
      threshold: null,
      invert: true,
      upscale: 2,
      rotation: 0,
      adaptiveThreshold: false,
      denoise: false,
      padding: 18,
      psm: 'auto',
    },
  },
};

export interface RetryPresetStep {
  presetId: OcrPresetId;
  labelVi: string;
  orientation: OcrOrientation;
  config: OcrPreprocessConfig;
}

export const RETRY_PRESET_STEPS: RetryPresetStep[] = [
  {
    presetId: 'manga-vertical',
    labelVi: 'Manga dọc (2×, lề 20px, khử nhiễu)',
    orientation: 'vertical',
    config: OCR_PRESETS['manga-vertical'].config,
  },
  {
    presetId: 'manga-vertical',
    labelVi: 'Manga dọc + nhị phân thích ứng',
    orientation: 'vertical',
    config: {
      ...OCR_PRESETS['manga-vertical'].config,
      adaptiveThreshold: true,
      denoise: true,
      padding: 24,
    },
  },
  {
    presetId: 'manga-horizontal',
    labelVi: 'Manga ngang (2×, lề 18px)',
    orientation: 'horizontal',
    config: OCR_PRESETS['manga-horizontal'].config,
  },
  {
    presetId: 'default',
    labelVi: 'Gốc + tương phản nhẹ',
    orientation: 'auto',
    config: { ...OCR_PRESETS.default.config, padding: 14 },
  },
];

export interface RawRgbaImage {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

function clampByte(v: number): number {
  if (v <= 0) return 0;
  if (v >= 255) return 255;
  return Math.round(v);
}

/**
 * Computes a safe upscale factor so preprocessed output never exceeds memory ceilings.
 */
export function clampUpscaleFactor(
  width: number,
  height: number,
  requestedUpscale: number,
): number {
  if (width <= 0 || height <= 0 || requestedUpscale <= 1) return 1;
  const maxByDim = Math.min(MAX_PREPROCESSED_DIMENSION / width, MAX_PREPROCESSED_DIMENSION / height);
  const maxByPixels = Math.sqrt(MAX_PREPROCESSED_PIXELS / (width * height));
  const safe = Math.min(requestedUpscale, maxByDim, maxByPixels);
  if (safe < 1.05) return 1;
  return safe;
}

/**
 * Fast 3x3 median filter on a single-channel luminance plane to suppress halftone/screentone
 * speckles without blurring glyph edges.
 */
function medianFilter3x3(gray: Uint8Array, width: number, height: number): Uint8Array<ArrayBuffer> {
  if (width < 3 || height < 3) return new Uint8Array(gray);
  const out = new Uint8Array(gray.length);
  const win = new Uint8Array(9);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) {
        out[y * width + x] = gray[y * width + x]!;
        continue;
      }
      let k = 0;
      for (let dy = -1; dy <= 1; dy += 1) {
        const row = (y + dy) * width;
        for (let dx = -1; dx <= 1; dx += 1) {
          win[k++] = gray[row + x + dx]!;
        }
      }
      win.sort();
      out[y * width + x] = win[4]!;
    }
  }
  return out;
}

/**
 * Integral-image local mean adaptive thresholding (Bradley-Roth style).
 * Handles uneven manga panel lighting and faint screentone backgrounds in O(W*H) time.
 */
function applyAdaptiveThreshold(
  gray: Uint8Array,
  width: number,
  height: number,
  radius = 23,
  offset = 18,
): Uint8Array<ArrayBuffer> {
  const stride = width + 1;
  const integral = new Float64Array(stride * (height + 1));
  for (let y = 0; y < height; y += 1) {
    let rowSum = 0;
    const gRow = y * width;
    const iRow = (y + 1) * stride;
    const iPrev = y * stride;
    for (let x = 0; x < width; x += 1) {
      rowSum += gray[gRow + x]!;
      integral[iRow + x + 1] = integral[iPrev + x + 1]! + rowSum;
    }
  }

  const out = new Uint8Array(gray.length);
  for (let y = 0; y < height; y += 1) {
    const y0 = Math.max(0, y - radius);
    const y1 = Math.min(height - 1, y + radius);
    const top = y0 * stride;
    const bot = (y1 + 1) * stride;
    for (let x = 0; x < width; x += 1) {
      const x0 = Math.max(0, x - radius);
      const x1 = Math.min(width - 1, x + radius);
      const count = (x1 - x0 + 1) * (y1 - y0 + 1);
      const sum =
        integral[bot + x1 + 1]! -
        integral[top + x1 + 1]! -
        integral[bot + x0]! +
        integral[top + x0]!;
      const localMean = sum / count;
      out[y * width + x] = gray[y * width + x]! < localMean - offset ? 0 : 255;
    }
  }
  return out;
}

/**
 * Pure RGBA pixel preprocessing (grayscale, contrast, denoise, adaptive/global threshold, invert).
 * Returns a NEW buffer so the original image crop is never mutated.
 */
export function preprocessRgbaPixels(
  src: RawRgbaImage,
  config: Pick<OcrPreprocessConfig, 'grayscale' | 'contrast' | 'threshold' | 'invert'> & {
    adaptiveThreshold?: boolean;
    denoise?: boolean;
  },
): RawRgbaImage {
  const { width, height, data } = src;
  const out = new Uint8ClampedArray(data.length);
  const contrast = Number.isFinite(config.contrast) ? Math.max(0.5, Math.min(3.0, config.contrast)) : 1;
  const threshold = config.threshold;
  const useAdaptive = Boolean(config.adaptiveThreshold);
  const useDenoise = Boolean(config.denoise);
  const useGray = config.grayscale || threshold !== null || useAdaptive || useDenoise;

  // When adjusting contrast on grayscale/thresholded images, center around the image's own
  // luminance midpoint so light-on-light (or dark-on-dark) text separates cleanly instead of
  // being pushed entirely above/below a fixed midpoint of 128.
  let lumMid = 128;
  if (useGray && contrast !== 1) {
    let minLum = 255;
    let maxLum = 0;
    for (let i = 0; i < data.length; i += 4) {
      let r = data[i]!;
      let g = data[i + 1]!;
      let b = data[i + 2]!;
      const a = data[i + 3]!;
      if (a < 255) {
        const alpha = a / 255;
        r = r * alpha + 255 * (1 - alpha);
        g = g * alpha + 255 * (1 - alpha);
        b = b * alpha + 255 * (1 - alpha);
      }
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      if (lum < minLum) minLum = lum;
      if (lum > maxLum) maxLum = lum;
    }
    if (maxLum - minLum >= 8) {
      lumMid = (minLum + maxLum) / 2;
    }
  }

  if (useGray) {
    let gray = new Uint8Array(width * height);
    for (let p = 0, i = 0; p < gray.length; p += 1, i += 4) {
      let r = data[i]!;
      let g = data[i + 1]!;
      let b = data[i + 2]!;
      const a = data[i + 3]!;
      if (a < 255) {
        const alpha = a / 255;
        r = r * alpha + 255 * (1 - alpha);
        g = g * alpha + 255 * (1 - alpha);
        b = b * alpha + 255 * (1 - alpha);
      }
      let lum = 0.299 * r + 0.587 * g + 0.114 * b;
      lum = (lum - lumMid) * contrast + 128;
      if (config.invert) lum = 255 - lum;
      gray[p] = clampByte(lum);
    }

    if (useDenoise) {
      gray = medianFilter3x3(gray, width, height);
    }
    if (useAdaptive) {
      gray = applyAdaptiveThreshold(gray, width, height);
    } else if (threshold !== null) {
      for (let p = 0; p < gray.length; p += 1) {
        gray[p] = gray[p]! >= threshold ? 255 : 0;
      }
    }

    for (let p = 0, i = 0; p < gray.length; p += 1, i += 4) {
      const v = gray[p]!;
      out[i] = v;
      out[i + 1] = v;
      out[i + 2] = v;
      out[i + 3] = 255;
    }
    return { data: out, width, height };
  }

  for (let i = 0; i < data.length; i += 4) {
    let r = data[i]!;
    let g = data[i + 1]!;
    let b = data[i + 2]!;
    const a = data[i + 3]!;

    // Composite transparent pixels over white for better OCR legibility
    if (a < 255) {
      const alpha = a / 255;
      r = r * alpha + 255 * (1 - alpha);
      g = g * alpha + 255 * (1 - alpha);
      b = b * alpha + 255 * (1 - alpha);
    }

    let nr = (r - 128) * contrast + 128;
    let ng = (g - 128) * contrast + 128;
    let nb = (b - 128) * contrast + 128;
    if (config.invert) {
      nr = 255 - nr;
      ng = 255 - ng;
      nb = 255 - nb;
    }
    out[i] = clampByte(nr);
    out[i + 1] = clampByte(ng);
    out[i + 2] = clampByte(nb);
    out[i + 3] = 255;
  }

  return { data: out, width, height };
}

/**
 * Lightweight dark-background detector (suggests enabling invert when background is dark).
 */
export function isPredominantlyDarkBackground(src: RawRgbaImage): boolean {
  const { data, width, height } = src;
  if (width === 0 || height === 0) return false;
  let lumSum = 0;
  let count = 0;
  // Sample border ring and every 8th pixel for speed
  for (let y = 0; y < height; y += Math.max(1, Math.floor(height / 24))) {
    for (let x = 0; x < width; x += Math.max(1, Math.floor(width / 24))) {
      const idx = (y * width + x) * 4;
      const lum = 0.299 * data[idx]! + 0.587 * data[idx + 1]! + 0.114 * data[idx + 2]!;
      lumSum += lum;
      count += 1;
    }
  }
  if (count === 0) return false;
  return lumSum / count < 96;
}

/**
 * Simple orientation heuristic based on aspect ratio and horizontal vs vertical projection variance.
 * Used as the initial guess in `auto` mode before optional confidence comparison.
 */
export function analyzeOrientationHeuristic(src: RawRgbaImage): OcrLanguageModel {
  const { width, height, data } = src;
  if (width <= 0 || height <= 0) return 'jpn';
  const aspect = height / width;

  if (aspect >= 1.8) return 'jpn_vert';
  if (aspect <= 0.55) return 'jpn';

  // Compare row-sum vs column-sum variance on binarized dark pixels
  const rowCounts = new Float64Array(height);
  const colCounts = new Float64Array(width);
  const stepY = Math.max(1, Math.floor(height / 128));
  const stepX = Math.max(1, Math.floor(width / 128));

  for (let y = 0; y < height; y += stepY) {
    for (let x = 0; x < width; x += stepX) {
      const idx = (y * width + x) * 4;
      const lum = 0.299 * data[idx]! + 0.587 * data[idx + 1]! + 0.114 * data[idx + 2]!;
      if (lum < 140) {
        rowCounts[y] = rowCounts[y]! + 1;
        colCounts[x] = colCounts[x]! + 1;
      }
    }
  }

  const variance = (arr: Float64Array, step: number): number => {
    let sum = 0;
    let n = 0;
    for (let i = 0; i < arr.length; i += step) {
      sum += arr[i]!;
      n += 1;
    }
    if (n === 0) return 0;
    const mean = sum / n;
    let v = 0;
    for (let i = 0; i < arr.length; i += step) {
      const d = arr[i]! - mean;
      v += d * d;
    }
    return v / n;
  };

  const rowVar = variance(rowCounts, stepY);
  const colVar = variance(colCounts, stepX);

  // Text lines create high variance perpendicular to line direction:
  // horizontal lines -> high rowVar; vertical columns -> high colVar.
  return colVar > rowVar * 1.15 ? 'jpn_vert' : 'jpn';
}

export function resolvePrimaryModel(
  orientation: OcrOrientation,
  heuristicImage?: RawRgbaImage,
): OcrLanguageModel {
  if (orientation === 'horizontal') return 'jpn';
  if (orientation === 'vertical') return 'jpn_vert';
  if (heuristicImage) return analyzeOrientationHeuristic(heuristicImage);
  return 'jpn';
}

/**
 * Explicitly shrinks a temporary Canvas / OffscreenCanvas to release GPU/CPU backing memory.
 */
export function releaseCanvas(canvas: HTMLCanvasElement | OffscreenCanvas): void {
  canvas.width = 0;
  canvas.height = 0;
}

/**
 * Transforms a normalized [0..1] rectangle by a clockwise 0/90/180/270 degree rotation.
 */
export function rotateNormalizedRect(
  rect: { nx: number; ny: number; nw: number; nh: number },
  deltaClockwiseDeg: 0 | 90 | 180 | 270,
): { nx: number; ny: number; nw: number; nh: number } {
  const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
  if (deltaClockwiseDeg === 0) return { ...rect };
  if (deltaClockwiseDeg === 90) {
    return {
      nx: clamp01(1 - (rect.ny + rect.nh)),
      ny: clamp01(rect.nx),
      nw: clamp01(rect.nh),
      nh: clamp01(rect.nw),
    };
  }
  if (deltaClockwiseDeg === 180) {
    return {
      nx: clamp01(1 - (rect.nx + rect.nw)),
      ny: clamp01(1 - (rect.ny + rect.nh)),
      nw: clamp01(rect.nw),
      nh: clamp01(rect.nh),
    };
  }
  return {
    nx: clamp01(rect.ny),
    ny: clamp01(1 - (rect.nx + rect.nw)),
    nw: clamp01(rect.nh),
    nh: clamp01(rect.nw),
  };
}

/**
 * Renders a rotated display preview Blob without mutating the original source image.
 */
export async function renderRotatedPreviewBlob(
  sourceBlob: Blob,
  rotation: 0 | 90 | 180 | 270,
): Promise<{ blob: Blob; width: number; height: number }> {
  const bitmap = await createImageBitmap(sourceBlob);
  let canvas: HTMLCanvasElement | OffscreenCanvas | null = null;
  try {
    const isRot90 = rotation === 90 || rotation === 270;
    const outW = isRot90 ? bitmap.height : bitmap.width;
    const outH = isRot90 ? bitmap.width : bitmap.height;
    if (rotation === 0) {
      return { blob: sourceBlob, width: bitmap.width, height: bitmap.height };
    }
    canvas =
      typeof OffscreenCanvas !== 'undefined'
        ? new OffscreenCanvas(outW, outH)
        : Object.assign(document.createElement('canvas'), { width: outW, height: outH });
    const ctx = canvas.getContext('2d') as
      | CanvasRenderingContext2D
      | OffscreenCanvasRenderingContext2D
      | null;
    if (!ctx) throw new Error('Unable to acquire 2D canvas context for rotation.');
    ctx.save();
    ctx.translate(outW / 2, outH / 2);
    ctx.rotate((rotation * Math.PI) / 180);
    ctx.drawImage(bitmap, -bitmap.width / 2, -bitmap.height / 2);
    ctx.restore();
    const outBlob =
      'convertToBlob' in canvas
        ? await canvas.convertToBlob({ type: 'image/png' })
        : await new Promise<Blob>((resolve, reject) => {
            (canvas as HTMLCanvasElement).toBlob(
              (b) => (b ? resolve(b) : reject(new Error('Failed to encode rotated preview PNG.'))),
              'image/png',
            );
          });
    return { blob: outBlob, width: outW, height: outH };
  } finally {
    if (canvas) releaseCanvas(canvas);
    bitmap.close();
  }
}

/**
 * Decodes a source Blob once into an ImageBitmap so callers can crop/preprocess multiple
 * regions without repeatedly decoding the full page. Caller MUST close() the bitmap in finally.
 */
export async function createDecodedOcrBitmap(blob: Blob): Promise<ImageBitmap> {
  return createImageBitmap(blob);
}

/**
 * Extracts and preprocesses a single normalized region directly from an already-decoded
 * ImageBitmap (zero full-page re-decode, zero full-page rotated intermediate canvas).
 * Automatically inverts dark bubbles only when `autoInvertDarkBubble` is enabled.
 */
export async function extractAndPreprocessRegionFromBitmap(
  bitmap: ImageBitmap,
  regionNorm: { nx: number; ny: number; nw: number; nh: number } | null,
  config: OcrPreprocessConfig,
  options?: {
    autoInvertDarkBubble?: boolean;
    knownPolarity?: 'dark-on-light' | 'light-on-dark';
  },
): Promise<{
  blob: Blob;
  rawCropBlob: Blob;
  width: number;
  height: number;
  rawImageForHeuristic: RawRgbaImage;
  autoInverted: boolean;
}> {
  let rawCanvas: HTMLCanvasElement | OffscreenCanvas | null = null;
  let outCanvas: HTMLCanvasElement | OffscreenCanvas | null = null;
  try {
    const srcW = bitmap.width;
    const srcH = bitmap.height;
    const sx = regionNorm ? Math.max(0, Math.floor(regionNorm.nx * srcW)) : 0;
    const sy = regionNorm ? Math.max(0, Math.floor(regionNorm.ny * srcH)) : 0;
    const sw = regionNorm ? Math.max(1, Math.min(srcW - sx, Math.ceil(regionNorm.nw * srcW))) : srcW;
    const sh = regionNorm ? Math.max(1, Math.min(srcH - sy, Math.ceil(regionNorm.nh * srcH))) : srcH;

    // 1. Raw unpadded crop (for heuristic orientation check, optional attachment, and dark detection)
    rawCanvas =
      typeof OffscreenCanvas !== 'undefined'
        ? new OffscreenCanvas(sw, sh)
        : Object.assign(document.createElement('canvas'), { width: sw, height: sh });
    const rctx = rawCanvas.getContext('2d', { willReadFrequently: true }) as
      | CanvasRenderingContext2D
      | OffscreenCanvasRenderingContext2D
      | null;
    if (!rctx) throw new Error('Unable to acquire 2D canvas context for crop.');
    rctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, sw, sh);
    const rawImg = rctx.getImageData(0, 0, sw, sh);
    const rawImageForHeuristic: RawRgbaImage = {
      data: new Uint8ClampedArray(rawImg.data),
      width: sw,
      height: sh,
    };
    const rawCropBlob =
      'convertToBlob' in rawCanvas
        ? await rawCanvas.convertToBlob({ type: 'image/png' })
        : await new Promise<Blob>((resolve, reject) => {
            (rawCanvas as HTMLCanvasElement).toBlob(
              (b) => (b ? resolve(b) : reject(new Error('Failed to encode raw crop PNG.'))),
              'image/png',
            );
          });

    // 2. Dark bubble auto-inversion (only when explicitly enabled on non-inverted preset)
    const detectedDark =
      options?.knownPolarity === 'light-on-dark' || isPredominantlyDarkBackground(rawImageForHeuristic);
    const autoInverted = Boolean(options?.autoInvertDarkBubble && !config.invert && detectedDark);
    const effConfig: OcrPreprocessConfig = autoInverted
      ? {
          ...config,
          grayscale: true,
          contrast: Math.max(1.25, config.contrast),
          invert: true,
          padding: Math.max(16, config.padding ?? 0),
        }
      : config;

    // 3. Scaled + padded + preprocessed OCR crop (directly from bitmap region)
    const safeScale = clampUpscaleFactor(sw, sh, effConfig.upscale);
    const contentW = Math.max(1, Math.round(sw * safeScale));
    const contentH = Math.max(1, Math.round(sh * safeScale));
    const pad = Math.max(0, Math.min(48, Math.round(effConfig.padding ?? 0)));
    const outW = contentW + pad * 2;
    const outH = contentH + pad * 2;

    outCanvas =
      typeof OffscreenCanvas !== 'undefined'
        ? new OffscreenCanvas(outW, outH)
        : Object.assign(document.createElement('canvas'), { width: outW, height: outH });
    const octx = outCanvas.getContext('2d', { willReadFrequently: true }) as
      | CanvasRenderingContext2D
      | OffscreenCanvasRenderingContext2D
      | null;
    if (!octx) throw new Error('Unable to acquire 2D canvas context for OCR preprocessing.');

    // Match quiet-zone fill to source polarity before inversion so border never creates dark frame artifacts
    octx.fillStyle = autoInverted || (!effConfig.invert && detectedDark) ? '#111827' : '#FFFFFF';
    octx.fillRect(0, 0, outW, outH);
    octx.imageSmoothingEnabled = true;
    octx.imageSmoothingQuality = 'high';
    octx.drawImage(bitmap, sx, sy, sw, sh, pad, pad, contentW, contentH);

    const imgData = octx.getImageData(0, 0, outW, outH);
    const processed = preprocessRgbaPixels(
      { data: imgData.data, width: outW, height: outH },
      effConfig,
    );
    if (pad > 0) {
      for (let y = 0; y < outH; y += 1) {
        const isYPad = y < pad || y >= outH - pad;
        for (let x = 0; x < outW; x += 1) {
          if (isYPad || x < pad || x >= outW - pad) {
            const idx = (y * outW + x) * 4;
            processed.data[idx] = 255;
            processed.data[idx + 1] = 255;
            processed.data[idx + 2] = 255;
            processed.data[idx + 3] = 255;
          }
        }
      }
    }

    octx.putImageData(
      new ImageData(new Uint8ClampedArray(processed.data), processed.width, processed.height),
      0,
      0,
    );
    const outBlob =
      'convertToBlob' in outCanvas
        ? await outCanvas.convertToBlob({ type: 'image/png' })
        : await new Promise<Blob>((resolve, reject) => {
            (outCanvas as HTMLCanvasElement).toBlob(
              (b) => (b ? resolve(b) : reject(new Error('Failed to encode OCR PNG.'))),
              'image/png',
            );
          });

    return {
      blob: outBlob,
      rawCropBlob,
      width: outW,
      height: outH,
      rawImageForHeuristic,
      autoInverted,
    };
  } finally {
    if (rawCanvas) releaseCanvas(rawCanvas);
    if (outCanvas) releaseCanvas(outCanvas);
  }
}

/**
 * Browser helper: applies rotation, bounded upscale, and pixel preprocessing via Canvas/OffscreenCanvas.
 * Preserves the original source image unmodified.
 */
export async function preprocessImageBlobToPngBlob(
  blob: Blob,
  config: OcrPreprocessConfig,
): Promise<{ blob: Blob; width: number; height: number; imageData: RawRgbaImage }> {
  const bitmap = await createImageBitmap(blob);
  let canvas: HTMLCanvasElement | OffscreenCanvas | null = null;
  try {
    const isRotated90 = config.rotation === 90 || config.rotation === 270;
    const baseW = isRotated90 ? bitmap.height : bitmap.width;
    const baseH = isRotated90 ? bitmap.width : bitmap.height;
    const safeScale = clampUpscaleFactor(baseW, baseH, config.upscale);
    const contentW = Math.max(1, Math.round(baseW * safeScale));
    const contentH = Math.max(1, Math.round(baseH * safeScale));
    const pad = Math.max(0, Math.min(48, Math.round(config.padding ?? 0)));
    const outW = contentW + pad * 2;
    const outH = contentH + pad * 2;

    canvas =
      typeof OffscreenCanvas !== 'undefined'
        ? new OffscreenCanvas(outW, outH)
        : Object.assign(document.createElement('canvas'), { width: outW, height: outH });

    const ctx = canvas.getContext('2d', { willReadFrequently: true }) as
      | CanvasRenderingContext2D
      | OffscreenCanvasRenderingContext2D
      | null;
    if (!ctx) throw new Error('Unable to acquire 2D canvas context for OCR preprocessing.');

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, outW, outH);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    ctx.save();
    ctx.translate(outW / 2, outH / 2);
    ctx.rotate((config.rotation * Math.PI) / 180);
    const drawW = isRotated90 ? contentH : contentW;
    const drawH = isRotated90 ? contentW : contentH;
    ctx.drawImage(bitmap, -drawW / 2, -drawH / 2, drawW, drawH);
    ctx.restore();

    const imgData = ctx.getImageData(0, 0, outW, outH);
    const processed = preprocessRgbaPixels(
      { data: imgData.data, width: outW, height: outH },
      config,
    );
    // Re-paint pure white quiet zone around padded border even if `invert` was enabled
    if (pad > 0) {
      for (let y = 0; y < outH; y += 1) {
        const isYPad = y < pad || y >= outH - pad;
        for (let x = 0; x < outW; x += 1) {
          if (isYPad || x < pad || x >= outW - pad) {
            const idx = (y * outW + x) * 4;
            processed.data[idx] = 255;
            processed.data[idx + 1] = 255;
            processed.data[idx + 2] = 255;
            processed.data[idx + 3] = 255;
          }
        }
      }
    }

    const outImageData = new ImageData(
      new Uint8ClampedArray(processed.data),
      processed.width,
      processed.height,
    );
    ctx.putImageData(outImageData, 0, 0);

    let outBlob: Blob;
    if ('convertToBlob' in canvas) {
      outBlob = await canvas.convertToBlob({ type: 'image/png' });
    } else {
      outBlob = await new Promise<Blob>((resolve, reject) => {
        (canvas as HTMLCanvasElement).toBlob(
          (result) => (result ? resolve(result) : reject(new Error('Failed to encode OCR PNG.'))),
          'image/png',
        );
      });
    }

    return { blob: outBlob, width: outW, height: outH, imageData: processed };
  } finally {
    if (canvas) releaseCanvas(canvas);
    bitmap.close();
  }
}

/**
 * Browser helper: extracts raw RGBA ImageData from a Blob without modifying it.
 */
export async function decodeBlobToRawRgba(blob: Blob): Promise<RawRgbaImage> {
  const bitmap = await createImageBitmap(blob);
  let canvas: HTMLCanvasElement | OffscreenCanvas | null = null;
  try {
    const scale = clampUpscaleFactor(bitmap.width, bitmap.height, 1);
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));
    canvas =
      typeof OffscreenCanvas !== 'undefined'
        ? new OffscreenCanvas(w, h)
        : Object.assign(document.createElement('canvas'), { width: w, height: h });
    const ctx = canvas.getContext('2d', { willReadFrequently: true }) as
      | CanvasRenderingContext2D
      | OffscreenCanvasRenderingContext2D
      | null;
    if (!ctx) throw new Error('Unable to acquire 2D canvas context.');
    ctx.drawImage(bitmap, 0, 0, w, h);
    const imgData = ctx.getImageData(0, 0, w, h);
    return { data: new Uint8ClampedArray(imgData.data), width: w, height: h };
  } finally {
    if (canvas) releaseCanvas(canvas);
    bitmap.close();
  }
}
