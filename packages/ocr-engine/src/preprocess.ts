import type { OcrLanguageModel, OcrOrientation, OcrPreprocessConfig } from '@yakou/shared-types';

export const MAX_PREPROCESSED_PIXELS = 8_000_000; // 8 MP ceiling for OCR crops
export const MAX_PREPROCESSED_DIMENSION = 4096;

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
 * Pure RGBA pixel preprocessing (grayscale, contrast, invert, threshold).
 * Returns a NEW buffer so the original image crop is never mutated.
 */
export function preprocessRgbaPixels(
  src: RawRgbaImage,
  config: Pick<OcrPreprocessConfig, 'grayscale' | 'contrast' | 'threshold' | 'invert'>,
): RawRgbaImage {
  const { width, height, data } = src;
  const out = new Uint8ClampedArray(data.length);
  const contrast = Number.isFinite(config.contrast) ? Math.max(0.5, Math.min(3.0, config.contrast)) : 1;
  const threshold = config.threshold;
  const useGray = config.grayscale || threshold !== null;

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

    if (useGray) {
      let lum = 0.299 * r + 0.587 * g + 0.114 * b;
      lum = (lum - lumMid) * contrast + 128;
      if (config.invert) lum = 255 - lum;
      if (threshold !== null) {
        lum = lum >= threshold ? 255 : 0;
      }
      const v = clampByte(lum);
      out[i] = v;
      out[i + 1] = v;
      out[i + 2] = v;
      out[i + 3] = 255;
    } else {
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
 * Browser helper: applies rotation, bounded upscale, and pixel preprocessing via Canvas/OffscreenCanvas.
 * Preserves the original source image unmodified.
 */
export async function preprocessImageBlobToPngBlob(
  blob: Blob,
  config: OcrPreprocessConfig,
): Promise<{ blob: Blob; width: number; height: number; imageData: RawRgbaImage }> {
  const bitmap = await createImageBitmap(blob);
  try {
    const isRotated90 = config.rotation === 90 || config.rotation === 270;
    const baseW = isRotated90 ? bitmap.height : bitmap.width;
    const baseH = isRotated90 ? bitmap.width : bitmap.height;
    const safeScale = clampUpscaleFactor(baseW, baseH, config.upscale);
    const outW = Math.max(1, Math.round(baseW * safeScale));
    const outH = Math.max(1, Math.round(baseH * safeScale));

    const canvas: HTMLCanvasElement | OffscreenCanvas =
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
    const drawW = isRotated90 ? outH : outW;
    const drawH = isRotated90 ? outW : outH;
    ctx.drawImage(bitmap, -drawW / 2, -drawH / 2, drawW, drawH);
    ctx.restore();

    const imgData = ctx.getImageData(0, 0, outW, outH);
    const processed = preprocessRgbaPixels(
      { data: imgData.data, width: outW, height: outH },
      config,
    );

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
        canvas.toBlob(
          (result) => (result ? resolve(result) : reject(new Error('Failed to encode OCR PNG.'))),
          'image/png',
        );
      });
    }

    return { blob: outBlob, width: outW, height: outH, imageData: processed };
  } finally {
    bitmap.close();
  }
}

/**
 * Browser helper: extracts raw RGBA ImageData from a Blob without modifying it.
 */
export async function decodeBlobToRawRgba(blob: Blob): Promise<RawRgbaImage> {
  const bitmap = await createImageBitmap(blob);
  try {
    const scale = clampUpscaleFactor(bitmap.width, bitmap.height, 1);
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));
    const canvas: HTMLCanvasElement | OffscreenCanvas =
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
    bitmap.close();
  }
}
