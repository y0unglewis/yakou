/**
 * Decoupled text-region detection contract for Phase 5.3 full-page manga OCR preparation.
 *
 * Detection is intentionally separated from recognition so Yakou can evaluate
 * OpenCV.js heuristics or permissive ONNX detectors later without rewriting OCR providers
 * or breaking the manual-crop fallback.
 */

import type { OcrOrientation } from '@yakou/shared-types';

export interface TextRegionCandidate {
  regionId: string;
  x: number;
  y: number;
  width: number;
  height: number;
  orientationHint: OcrOrientation;
  polarity?: 'dark-on-light' | 'light-on-dark';
  source: 'manual' | 'heuristic' | 'onnx';
  score?: number;
}

export interface TextRegionDetectorInput {
  width: number;
  height: number;
  manualRegions?: Array<{
    regionId: string;
    x: number;
    y: number;
    width: number;
    height: number;
    orientationHint?: OcrOrientation;
  }>;
}

export interface TextRegionDetector {
  readonly id: string;
  readonly isAutomatic: boolean;
  detect(input: TextRegionDetectorInput): Promise<TextRegionCandidate[]>;
}

/**
 * Current production detector: strictly user-drawn manual regions.
 * Automatic speech-bubble detection is reserved for Phase 5.3 after licensing,
 * accuracy, and bundle-size verification.
 */
export class ManualRegionDetector implements TextRegionDetector {
  readonly id = 'manual-crop-detector';
  readonly isAutomatic = false;

  async detect(input: TextRegionDetectorInput): Promise<TextRegionCandidate[]> {
    const regions = input.manualRegions ?? [];
    return regions.map((r) => ({
      regionId: r.regionId,
      x: Math.max(0, Math.min(input.width - 1, Math.round(r.x))),
      y: Math.max(0, Math.min(input.height - 1, Math.round(r.y))),
      width: Math.max(1, Math.min(input.width, Math.round(r.width))),
      height: Math.max(1, Math.min(input.height, Math.round(r.height))),
      orientationHint: r.orientationHint ?? 'auto',
      source: 'manual',
    }));
  }
}
