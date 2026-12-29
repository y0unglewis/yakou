/**
 * Lightweight browser-local automatic text-region detector using pure Canvas RGBA
 * connected-component analysis (zero OpenCV.js / heavyweight ONNX dependencies).
 *
 * Bubble/column merging and RTL reading-order concepts adapted from Tamkun
 * (https://github.com/congtam88/Tamkun), Copyright (c) congtam88 — MIT License.
 *
 * Note: This detector is intentionally decoupled from OCR recognition. Manual crop
 * remains available as a permanent fallback whenever automated detection misses or
 * merges complex stylized artwork.
 */

import type { OcrOrientation } from '@yakou/shared-types';
import { sortRegionsReadingOrder } from './image-batcher.js';
import { releaseCanvas, type RawRgbaImage } from './preprocess.js';
import type {
  TextRegionCandidate,
  TextRegionDetector,
  TextRegionDetectorInput,
} from './region-detector.js';

export type DetectionSensitivity = 'low' | 'medium' | 'high';

interface RawBox {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  polarity: 0 | 1; // 0 = dark ink on light bg, 1 = bright ink on dark bg
}

export interface CanvasDetectionOptions {
  sensitivity?: DetectionSensitivity;
  maxRegions?: number;
  maxWorkDim?: number;
  padPx?: number;
}

const SENSITIVITY_PARAMS: Record<
  DetectionSensitivity,
  { contrastDelta: number; minCompPx: number; maxCompDim: number; minGlyphsPerBox: number }
> = {
  low: { contrastDelta: 38, minCompPx: 14, maxCompDim: 54, minGlyphsPerBox: 2 },
  medium: { contrastDelta: 28, minCompPx: 10, maxCompDim: 62, minGlyphsPerBox: 2 },
  high: { contrastDelta: 20, minCompPx: 7, maxCompDim: 70, minGlyphsPerBox: 1 },
};

function boxArea(b: RawBox): number {
  return Math.max(0, b.x2 - b.x1) * Math.max(0, b.y2 - b.y1);
}

function intersectionArea(a: RawBox, b: RawBox): number {
  const x1 = Math.max(a.x1, b.x1);
  const y1 = Math.max(a.y1, b.y1);
  const x2 = Math.min(a.x2, b.x2);
  const y2 = Math.min(a.y2, b.y2);
  if (x2 <= x1 || y2 <= y1) return 0;
  return (x2 - x1) * (y2 - y1);
}

function boxIou(a: RawBox, b: RawBox): number {
  const inter = intersectionArea(a, b);
  if (inter === 0) return 0;
  return inter / Math.max(1, boxArea(a) + boxArea(b) - inter);
}

function downscaleGray(src: RawRgbaImage, maxWorkDim: number): {
  gray: Uint8Array;
  width: number;
  height: number;
  scale: number;
} {
  const maxDim = Math.max(src.width, src.height);
  const scale = maxDim > maxWorkDim ? maxWorkDim / maxDim : 1;
  const width = Math.max(1, Math.round(src.width * scale));
  const height = Math.max(1, Math.round(src.height * scale));
  const gray = new Uint8Array(width * height);

  for (let y = 0; y < height; y += 1) {
    const sy = Math.min(src.height - 1, Math.floor(y / scale));
    const rowOff = sy * src.width;
    for (let x = 0; x < width; x += 1) {
      const sx = Math.min(src.width - 1, Math.floor(x / scale));
      const idx = (rowOff + sx) * 4;
      const a = src.data[idx + 3]!;
      let r = src.data[idx]!;
      let g = src.data[idx + 1]!;
      let b = src.data[idx + 2]!;
      if (a < 255) {
        const alpha = a / 255;
        r = r * alpha + 255 * (1 - alpha);
        g = g * alpha + 255 * (1 - alpha);
        b = b * alpha + 255 * (1 - alpha);
      }
      gray[y * width + x] = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
    }
  }

  return { gray, width, height, scale };
}

/**
 * Computes a fast integral-image local mean background plane for polarity-aware thresholding.
 */
function computeLocalMean(gray: Uint8Array, w: number, h: number, radius: number): Uint8Array {
  const stride = w + 1;
  const integral = new Float64Array(stride * (h + 1));
  for (let y = 0; y < h; y += 1) {
    let rowSum = 0;
    const gRow = y * w;
    const iRow = (y + 1) * stride;
    const iPrev = y * stride;
    for (let x = 0; x < w; x += 1) {
      rowSum += gray[gRow + x]!;
      integral[iRow + x + 1] = integral[iPrev + x + 1]! + rowSum;
    }
  }

  const bg = new Uint8Array(w * h);
  for (let y = 0; y < h; y += 1) {
    const y0 = Math.max(0, y - radius);
    const y1 = Math.min(h - 1, y + radius);
    const top = y0 * stride;
    const bot = (y1 + 1) * stride;
    for (let x = 0; x < w; x += 1) {
      const x0 = Math.max(0, x - radius);
      const x1 = Math.min(w - 1, x + radius);
      const cnt = (x1 - x0 + 1) * (y1 - y0 + 1);
      const sum =
        integral[bot + x1 + 1]! -
        integral[top + x1 + 1]! -
        integral[bot + x0]! +
        integral[top + x0]!;
      bg[y * w + x] = Math.round(sum / cnt);
    }
  }
  return bg;
}

/**
 * Fast 8-connected component extractor returning glyph-sized bounding boxes.
 */
function extractGlyphBoxes(
  mask: Uint8Array,
  w: number,
  h: number,
  polarity: 0 | 1,
  minPx: number,
  maxDim: number,
  scale: number,
): RawBox[] {
  const visited = new Uint8Array(w * h);
  const queue = new Int32Array(w * h);
  const minW = Math.max(2, Math.floor(2 * scale));
  const maxW = Math.max(20, Math.round(maxDim * scale));
  const maxH = Math.max(20, Math.round(maxDim * scale));
  const minAreaPx = Math.max(4, Math.round(minPx * scale * scale));
  const boxes: RawBox[] = [];

  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const start = y * w + x;
      if (mask[start] === 0 || visited[start] === 1) continue;

      let head = 0;
      let tail = 0;
      queue[tail++] = start;
      visited[start] = 1;

      let minX = x;
      let maxX = x;
      let minY = y;
      let maxY = y;
      let area = 0;

      while (head < tail) {
        const cur = queue[head++]!;
        const cy = Math.floor(cur / w);
        const cx = cur - cy * w;
        area += 1;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;

        const ny0 = cy > 0 ? cy - 1 : 0;
        const ny1 = cy < h - 1 ? cy + 1 : h - 1;
        const nx0 = cx > 0 ? cx - 1 : 0;
        const nx1 = cx < w - 1 ? cx + 1 : w - 1;
        for (let ny = ny0; ny <= ny1; ny += 1) {
          const rOff = ny * w;
          for (let nx = nx0; nx <= nx1; nx += 1) {
            const nIdx = rOff + nx;
            if (mask[nIdx] === 1 && visited[nIdx] === 0) {
              visited[nIdx] = 1;
              queue[tail++] = nIdx;
            }
          }
        }
      }

      const bw = maxX - minX + 1;
      const bh = maxY - minY + 1;
      if (area < minAreaPx) continue;
      if (bw > maxW || bh > maxH) continue;
      if (bw < minW && bh < minW) continue;
      // Reject very flat horizontal/vertical border rules and panel dividers
      const aspect = Math.max(bw / Math.max(1, bh), bh / Math.max(1, bw));
      if (aspect > 9.5) continue;

      boxes.push({ x1: minX, y1: minY, x2: maxX + 1, y2: maxY + 1, polarity });
    }
  }

  return boxes;
}

/**
 * Iteratively merges nearby glyph components sharing the same polarity into text columns/lines
 * and multi-column speech-bubble blocks, without merging separate distant bubbles.
 */
function mergeGlyphBoxes(glyphs: RawBox[], w: number, h: number, scale: number): Array<RawBox & { count: number }> {
  const clusters = glyphs.map((g) => ({ ...g, count: 1 }));
  const gapY = Math.max(12, Math.round(24 * scale));
  const gapX = Math.max(12, Math.round(24 * scale));
  const bubbleGapX = Math.max(16, Math.round(32 * scale));
  const maxRegionW = w * 0.65;
  const maxRegionH = h * 0.78;

  let merged = true;
  let guard = 0;
  while (merged && guard < 12) {
    merged = false;
    guard += 1;

    for (let i = 0; i < clusters.length; i += 1) {
      const a = clusters[i];
      if (!a) continue;
      for (let j = i + 1; j < clusters.length; j += 1) {
        const b = clusters[j];
        if (!b || a.polarity !== b.polarity) continue;

        const aw = a.x2 - a.x1;
        const ah = a.y2 - a.y1;
        const bw = b.x2 - b.x1;
        const bh = b.y2 - b.y1;

        const overlapX = Math.max(0, Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1));
        const overlapY = Math.max(0, Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1));
        const distX = Math.max(0, Math.max(a.x1, b.x1) - Math.min(a.x2, b.x2));
        const distY = Math.max(0, Math.max(a.y1, b.y1) - Math.min(a.y2, b.y2));

        const minW = Math.min(aw, bw);
        const minH = Math.min(ah, bh);

        // Same vertical column (strong horizontal overlap + tight vertical gap)
        const sameCol = distY <= gapY && overlapX >= minW * 0.25;
        // Same horizontal line (strong vertical overlap + tight horizontal gap)
        const sameLine = distX <= gapX && overlapY >= minH * 0.25;
        // Adjacent columns inside the same speech bubble
        const sameBubble =
          distX <= bubbleGapX &&
          distY <= gapY * 0.6 &&
          overlapY >= minH * 0.45 &&
          (a.count >= 2 || b.count >= 2);
        // Overlapping/touching broken glyph strokes (e.g., kanji radicals)
        const touching = distX <= Math.max(4, Math.round(7 * scale)) && distY <= Math.max(4, Math.round(7 * scale));

        if (!sameCol && !sameLine && !sameBubble && !touching) continue;

        const nx1 = Math.min(a.x1, b.x1);
        const ny1 = Math.min(a.y1, b.y1);
        const nx2 = Math.max(a.x2, b.x2);
        const ny2 = Math.max(a.y2, b.y2);
        if (nx2 - nx1 > maxRegionW || ny2 - ny1 > maxRegionH) continue;

        a.x1 = nx1;
        a.y1 = ny1;
        a.x2 = nx2;
        a.y2 = ny2;
        a.count += b.count;
        clusters.splice(j, 1);
        j -= 1;
        merged = true;
      }
    }
  }

  return clusters;
}

export interface CanvasDetectionReport {
  regions: TextRegionCandidate[];
  totalDetectedCount: number;
  returnedCount: number;
  maxRegions: number;
  truncated: boolean;
  omittedCount: number;
  elapsedMs: number;
  imageWidth: number;
  imageHeight: number;
}

/**
 * Pure synchronous text-region detection on RGBA pixel data with explicit truncation metadata.
 */
export function detectTextRegionsDetailedFromRgba(
  src: RawRgbaImage,
  options?: CanvasDetectionOptions,
): Omit<CanvasDetectionReport, 'elapsedMs'> {
  const maxRegions = Math.max(1, options?.maxRegions ?? 24);
  if (src.width < 32 || src.height < 32) {
    return {
      regions: [],
      totalDetectedCount: 0,
      returnedCount: 0,
      maxRegions,
      truncated: false,
      omittedCount: 0,
      imageWidth: src.width,
      imageHeight: src.height,
    };
  }
  const sensitivity = options?.sensitivity ?? 'medium';
  const maxWorkDim = options?.maxWorkDim ?? 896;
  const padPx = options?.padPx ?? 6;
  const params = SENSITIVITY_PARAMS[sensitivity];

  const { gray, width: w, height: h, scale } = downscaleGray(src, maxWorkDim);
  const localBg = computeLocalMean(gray, w, h, Math.max(12, Math.round(24 * scale)));

  const darkInkMask = new Uint8Array(w * h);
  const brightInkMask = new Uint8Array(w * h);
  for (let i = 0; i < gray.length; i += 1) {
    const px = gray[i]!;
    const bg = localBg[i]!;
    // Dark ink on relatively bright background (white speech bubbles, normal text)
    if (bg >= 135 && bg - px >= params.contrastDelta && px < 195) {
      darkInkMask[i] = 1;
    }
    // Bright ink on dark background (dark speech bubbles, inverted narration boxes)
    else if (bg <= 110 && px - bg >= params.contrastDelta && px > 125) {
      brightInkMask[i] = 1;
    }
  }

  const darkGlyphs = extractGlyphBoxes(
    darkInkMask,
    w,
    h,
    0,
    params.minCompPx,
    params.maxCompDim,
    scale,
  );
  const brightGlyphs = extractGlyphBoxes(
    brightInkMask,
    w,
    h,
    1,
    params.minCompPx,
    params.maxCompDim,
    scale,
  );

  const merged = [
    ...mergeGlyphBoxes(darkGlyphs, w, h, scale),
    ...mergeGlyphBoxes(brightGlyphs, w, h, scale),
  ];

  // Filter out tiny isolated noise specks and keep valid speech-like boxes
  const minBoxDim = Math.max(14, Math.round(18 * scale));
  const candidates = merged.filter((b) => {
    const bw = b.x2 - b.x1;
    const bh = b.y2 - b.y1;
    if (b.count < params.minGlyphsPerBox) return false;
    if (bw < minBoxDim && bh < minBoxDim) return false;
    if (bw * bh > w * h * 0.65) return false;
    return true;
  });

  // Sort by larger/richer clusters first for deduplication
  candidates.sort((a, b) => b.count - a.count || boxArea(b) - boxArea(a));

  const deduped: Array<RawBox & { count: number }> = [];
  for (const cand of candidates) {
    const isDup = deduped.some((kept) => {
      if (boxIou(cand, kept) >= 0.45) return true;
      const inter = intersectionArea(cand, kept);
      const smaller = Math.max(1, Math.min(boxArea(cand), boxArea(kept)));
      return inter / smaller >= 0.72;
    });
    if (!isDup) deduped.push(cand);
  }

  const totalDetectedCount = deduped.length;
  const kept = deduped.slice(0, maxRegions);
  const omittedCount = Math.max(0, totalDetectedCount - kept.length);

  // Map back to original image pixel coordinates with quiet-zone padding
  const mapped = kept.map((b, idx) => {
    const x1 = Math.max(0, Math.floor(b.x1 / scale) - padPx);
    const y1 = Math.max(0, Math.floor(b.y1 / scale) - padPx);
    const x2 = Math.min(src.width, Math.ceil(b.x2 / scale) + padPx);
    const y2 = Math.min(src.height, Math.ceil(b.y2 / scale) + padPx);
    const width = Math.max(1, x2 - x1);
    const height = Math.max(1, y2 - y1);
    const orientationHint: OcrOrientation =
      height > width * 1.15 ? 'vertical' : width > height * 1.3 ? 'horizontal' : 'auto';

    return {
      regionId: `auto_${idx + 1}`,
      x: x1,
      y: y1,
      width,
      height,
      orientationHint,
      polarity: (b.polarity === 1 ? 'light-on-dark' : 'dark-on-light') as
        | 'dark-on-light'
        | 'light-on-dark',
      source: 'heuristic' as const,
      score: Math.min(1, b.count / 12),
    };
  });

  // Sort in Japanese manga right-to-left reading order
  const ordered = sortRegionsReadingOrder(mapped, 'rtl-vertical');
  const regions = ordered.map((r, i) => ({ ...r, regionId: `auto_${i + 1}` }));
  return {
    regions,
    totalDetectedCount,
    returnedCount: regions.length,
    maxRegions,
    truncated: omittedCount > 0,
    omittedCount,
    imageWidth: src.width,
    imageHeight: src.height,
  };
}

/**
 * Pure synchronous text-region detection on RGBA pixel data.
 */
export function detectTextRegionsFromRgba(
  src: RawRgbaImage,
  options?: CanvasDetectionOptions,
): TextRegionCandidate[] {
  return detectTextRegionsDetailedFromRgba(src, options).regions;
}

export class CanvasRegionDetector implements TextRegionDetector {
  readonly id = 'canvas-cc-detector';
  readonly isAutomatic = true;
  private readonly rgba?: RawRgbaImage;
  private readonly options?: CanvasDetectionOptions;

  constructor(rgba?: RawRgbaImage, options?: CanvasDetectionOptions) {
    this.rgba = rgba;
    this.options = options;
  }

  async detect(input: TextRegionDetectorInput): Promise<TextRegionCandidate[]> {
    if (!this.rgba) {
      return (input.manualRegions ?? []).map((r) => ({
        regionId: r.regionId,
        x: r.x,
        y: r.y,
        width: r.width,
        height: r.height,
        orientationHint: r.orientationHint ?? 'auto',
        source: 'manual',
      }));
    }
    return detectTextRegionsFromRgba(this.rgba, this.options);
  }
}

/**
 * Runs text-region detection directly on an already-decoded ImageBitmap (zero re-decode)
 * and releases temporary canvas backing store immediately.
 */
export function detectTextRegionsFromBitmap(
  bitmap: ImageBitmap,
  options?: CanvasDetectionOptions,
): CanvasDetectionReport {
  const t0 = performance.now();
  const maxWorkDim = options?.maxWorkDim ?? 896;
  const maxDim = Math.max(bitmap.width, bitmap.height);
  const scale = maxDim > maxWorkDim ? maxWorkDim / maxDim : 1;
  const workW = Math.max(1, Math.round(bitmap.width * scale));
  const workH = Math.max(1, Math.round(bitmap.height * scale));
  const canvas: HTMLCanvasElement | OffscreenCanvas =
    typeof OffscreenCanvas !== 'undefined'
      ? new OffscreenCanvas(workW, workH)
      : Object.assign(document.createElement('canvas'), { width: workW, height: workH });
  try {
    const ctx = canvas.getContext('2d', { willReadFrequently: true }) as
      | CanvasRenderingContext2D
      | OffscreenCanvasRenderingContext2D
      | null;
    if (!ctx) throw new Error('Unable to acquire 2D canvas context for region detection.');
    ctx.drawImage(bitmap, 0, 0, workW, workH);
    const imgData = ctx.getImageData(0, 0, workW, workH);
    const scaled = detectTextRegionsDetailedFromRgba(
      { data: imgData.data, width: workW, height: workH },
      { ...options, maxWorkDim: Math.max(workW, workH) + 1 },
    );
    const regions = scaled.regions.map((r) => {
      const x = Math.max(0, Math.floor(r.x / scale));
      const y = Math.max(0, Math.floor(r.y / scale));
      const x2 = Math.min(bitmap.width, Math.ceil((r.x + r.width) / scale));
      const y2 = Math.min(bitmap.height, Math.ceil((r.y + r.height) / scale));
      return {
        ...r,
        x,
        y,
        width: Math.max(1, x2 - x),
        height: Math.max(1, y2 - y),
      };
    });
    return {
      ...scaled,
      regions,
      imageWidth: bitmap.width,
      imageHeight: bitmap.height,
      elapsedMs: performance.now() - t0,
    };
  } finally {
    releaseCanvas(canvas);
  }
}

export async function detectTextRegionsFromBlob(
  blob: Blob,
  options?: CanvasDetectionOptions,
): Promise<CanvasDetectionReport> {
  const bitmap = await createImageBitmap(blob);
  try {
    return detectTextRegionsFromBitmap(bitmap, options);
  } finally {
    bitmap.close();
  }
}
