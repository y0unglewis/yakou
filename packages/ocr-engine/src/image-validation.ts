import type { OcrCropRect } from '@yakou/shared-types';

export const MAX_IMAGE_FILE_BYTES = 20 * 1024 * 1024; // 20 MB
export const MAX_IMAGE_DIMENSION = 12_000;
export const MAX_IMAGE_PIXELS = 40_000_000; // 40 MP hard ceiling before decoding

export type SupportedImageMime = 'image/png' | 'image/jpeg' | 'image/webp';

export interface ValidatedImageInfo {
  mimeType: SupportedImageMime;
  width: number;
  height: number;
  pixels: number;
  byteLength: number;
}

export class OcrImageValidationError extends Error {
  constructor(
    public readonly code:
      | 'EMPTY_FILE'
      | 'FILE_TOO_LARGE'
      | 'UNSUPPORTED_FORMAT'
      | 'CORRUPT_HEADER'
      | 'DIMENSIONS_EXCEEDED'
      | 'PIXEL_LIMIT_EXCEEDED'
      | 'INVALID_CROP_RECT',
    message: string,
  ) {
    super(message);
    this.name = 'OcrImageValidationError';
  }
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset]! << 24) |
      (bytes[offset + 1]! << 16) |
      (bytes[offset + 2]! << 8) |
      bytes[offset + 3]!) >>>
    0
  );
}

function readUint16BE(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset]! << 8) | bytes[offset + 1]!) >>> 0;
}

function readUint24LE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset]! | (bytes[offset + 1]! << 8) | (bytes[offset + 2]! << 16)) >>> 0;
}

function readUint16LE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset]! | (bytes[offset + 1]! << 8)) >>> 0;
}

export function detectImageMime(bytes: Uint8Array): SupportedImageMime | null {
  if (bytes.length < 12) return null;
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  // WebP: RIFF....WEBP
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  return null;
}

function parsePngDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 24) return null;
  // Verify IHDR chunk type
  if (
    bytes[12] !== 0x49 ||
    bytes[13] !== 0x48 ||
    bytes[14] !== 0x44 ||
    bytes[15] !== 0x52
  ) {
    return null;
  }
  const width = readUint32BE(bytes, 16);
  const height = readUint32BE(bytes, 20);
  if (width === 0 || height === 0) return null;
  return { width, height };
}

function parseJpegDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  let offset = 2;
  while (offset + 3 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    while (offset < bytes.length && bytes[offset] === 0xff) {
      offset += 1;
    }
    if (offset >= bytes.length) break;
    const marker = bytes[offset]!;
    offset += 1;

    if (marker === 0xd8 || marker === 0xd9 || marker === 0x01) continue;
    if (marker >= 0xd0 && marker <= 0xd7) continue;

    if (offset + 1 >= bytes.length) break;
    const segmentLength = readUint16BE(bytes, offset);
    if (segmentLength < 2 || offset + segmentLength > bytes.length) break;

    const isSof =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);

    if (isSof && segmentLength >= 7) {
      const height = readUint16BE(bytes, offset + 3);
      const width = readUint16BE(bytes, offset + 5);
      if (width > 0 && height > 0) return { width, height };
      return null;
    }
    offset += segmentLength;
  }
  return null;
}

function parseWebpDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 30) return null;
  const chunkType = String.fromCharCode(bytes[12]!, bytes[13]!, bytes[14]!, bytes[15]!);
  if (chunkType === 'VP8X') {
    const width = readUint24LE(bytes, 24) + 1;
    const height = readUint24LE(bytes, 27) + 1;
    return width > 0 && height > 0 ? { width, height } : null;
  }
  if (chunkType === 'VP8 ') {
    if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) return null;
    const width = readUint16LE(bytes, 26) & 0x3fff;
    const height = readUint16LE(bytes, 28) & 0x3fff;
    return width > 0 && height > 0 ? { width, height } : null;
  }
  if (chunkType === 'VP8L') {
    if (bytes[20] !== 0x2f) return null;
    const b0 = bytes[21]!;
    const b1 = bytes[22]!;
    const b2 = bytes[23]!;
    const b3 = bytes[24]!;
    const width = 1 + (((b1 & 0x3f) << 8) | b0);
    const height = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6));
    return width > 0 && height > 0 ? { width, height } : null;
  }
  return null;
}

export function validateImageBuffer(
  buffer: ArrayBuffer | Uint8Array,
  options?: { maxBytes?: number; maxDimension?: number; maxPixels?: number },
): ValidatedImageInfo {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const maxBytes = options?.maxBytes ?? MAX_IMAGE_FILE_BYTES;
  const maxDimension = options?.maxDimension ?? MAX_IMAGE_DIMENSION;
  const maxPixels = options?.maxPixels ?? MAX_IMAGE_PIXELS;

  if (bytes.byteLength === 0) {
    throw new OcrImageValidationError('EMPTY_FILE', 'Image file is empty.');
  }
  if (bytes.byteLength > maxBytes) {
    throw new OcrImageValidationError(
      'FILE_TOO_LARGE',
      `Image exceeds maximum size (${Math.round(maxBytes / (1024 * 1024))} MB).`,
    );
  }

  const mimeType = detectImageMime(bytes);
  if (!mimeType) {
    throw new OcrImageValidationError(
      'UNSUPPORTED_FORMAT',
      'Only valid PNG, JPEG, and WebP images are supported (checked by signature).',
    );
  }

  const dims =
    mimeType === 'image/png'
      ? parsePngDimensions(bytes)
      : mimeType === 'image/jpeg'
        ? parseJpegDimensions(bytes)
        : parseWebpDimensions(bytes);

  if (!dims) {
    throw new OcrImageValidationError('CORRUPT_HEADER', 'Unable to read valid image dimensions.');
  }

  if (dims.width > maxDimension || dims.height > maxDimension) {
    throw new OcrImageValidationError(
      'DIMENSIONS_EXCEEDED',
      `Image dimensions ${dims.width}×${dims.height} exceed limit (${maxDimension}px).`,
    );
  }

  const pixels = dims.width * dims.height;
  if (pixels > maxPixels) {
    throw new OcrImageValidationError(
      'PIXEL_LIMIT_EXCEEDED',
      `Image pixel count (${pixels.toLocaleString()}) exceeds safe decoding limit (${maxPixels.toLocaleString()}).`,
    );
  }

  return {
    mimeType,
    width: dims.width,
    height: dims.height,
    pixels,
    byteLength: bytes.byteLength,
  };
}

export interface PixelRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Maps a CSS viewport crop rectangle onto the captured bitmap's pixel coordinates,
 * accounting for DPR / browser zoom / bitmap vs CSS viewport scaling and clamping cleanly.
 */
export function mapViewportRectToBitmap(
  rect: OcrCropRect,
  bitmapWidth: number,
  bitmapHeight: number,
): PixelRect {
  if (
    !Number.isFinite(rect.x) ||
    !Number.isFinite(rect.y) ||
    !Number.isFinite(rect.width) ||
    !Number.isFinite(rect.height) ||
    rect.width <= 0 ||
    rect.height <= 0 ||
    bitmapWidth <= 0 ||
    bitmapHeight <= 0
  ) {
    throw new OcrImageValidationError('INVALID_CROP_RECT', 'Crop rectangle is invalid.');
  }

  const scaleX =
    rect.viewportWidth && rect.viewportWidth > 0
      ? bitmapWidth / rect.viewportWidth
      : (rect.devicePixelRatio ?? 1);
  const scaleY =
    rect.viewportHeight && rect.viewportHeight > 0
      ? bitmapHeight / rect.viewportHeight
      : (rect.devicePixelRatio ?? 1);

  const rawX = Math.floor(rect.x * scaleX);
  const rawY = Math.floor(rect.y * scaleY);
  const rawRight = Math.ceil((rect.x + rect.width) * scaleX);
  const rawBottom = Math.ceil((rect.y + rect.height) * scaleY);

  const x = Math.max(0, Math.min(bitmapWidth - 1, rawX));
  const y = Math.max(0, Math.min(bitmapHeight - 1, rawY));
  const right = Math.max(x + 1, Math.min(bitmapWidth, rawRight));
  const bottom = Math.max(y + 1, Math.min(bitmapHeight, rawBottom));

  return {
    x,
    y,
    width: right - x,
    height: bottom - y,
  };
}
