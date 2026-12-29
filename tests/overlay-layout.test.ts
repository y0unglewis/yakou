import { describe, expect, it } from 'vitest';
import {
  computeAdjacentOverlayPlacements,
  detectTextRegionsDetailedFromRgba,
  detectTextRegionsFromRgba,
  type RawRgbaImage,
} from '@yakou/ocr-engine';

function makeSyntheticPage(
  w: number,
  h: number,
  bg: [number, number, number],
  drawFn: (setPx: (x: number, y: number, rgb: [number, number, number]) => void) => void,
): RawRgbaImage {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = bg[0];
    data[i + 1] = bg[1];
    data[i + 2] = bg[2];
    data[i + 3] = 255;
  }
  const setPx = (x: number, y: number, rgb: [number, number, number]) => {
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    const idx = (y * w + x) * 4;
    data[idx] = rgb[0];
    data[idx + 1] = rgb[1];
    data[idx + 2] = rgb[2];
    data[idx + 3] = 255;
  };
  drawFn(setPx);
  return { data, width: w, height: h };
}

function drawRect(
  setPx: (x: number, y: number, rgb: [number, number, number]) => void,
  x: number,
  y: number,
  w: number,
  h: number,
  rgb: [number, number, number],
) {
  for (let dy = 0; dy < h; dy += 1) {
    for (let dx = 0; dx < w; dx += 1) {
      setPx(x + dx, y + dy, rgb);
    }
  }
}

describe('CanvasRegionDetector (local connected-component detection)', () => {
  it('detects two vertical white-bubble text blocks and sorts them RTL', () => {
    const img = makeSyntheticPage(500, 320, [250, 250, 250], (setPx) => {
      // Right vertical column (should be region #1 in Japanese manga RTL order)
      for (let i = 0; i < 4; i += 1) drawRect(setPx, 380, 40 + i * 32, 20, 20, [15, 15, 15]);
      // Left vertical column (should be region #2)
      for (let i = 0; i < 4; i += 1) drawRect(setPx, 80, 60 + i * 32, 20, 20, [15, 15, 15]);
    });

    const regions = detectTextRegionsFromRgba(img, { sensitivity: 'medium' });
    expect(regions.length).toBe(2);
    expect(regions[0]!.x).toBeGreaterThan(regions[1]!.x);
    expect(regions[0]!.orientationHint).toBe('vertical');
    expect(regions[1]!.orientationHint).toBe('vertical');
  });

  it('detects bright-on-dark narration/speech bubbles as well as dark-on-light', () => {
    const img = makeSyntheticPage(400, 200, [245, 245, 245], (setPx) => {
      // Dark speech bubble box on the right
      drawRect(setPx, 200, 25, 170, 140, [18, 22, 30]);
      // Bright horizontal glyphs inside dark bubble
      for (let i = 0; i < 4; i += 1) drawRect(setPx, 222 + i * 32, 78, 18, 22, [245, 245, 245]);
    });

    const regions = detectTextRegionsFromRgba(img, { sensitivity: 'medium' });
    expect(regions.length).toBeGreaterThanOrEqual(1);
    expect(regions.some((r) => r.x >= 190 && r.y >= 20)).toBe(true);
  });

  it('places adjacent translation overlays without overlapping source bubbles or each other', () => {
    const placements = computeAdjacentOverlayPlacements(
      [
        { regionId: 'r1', x: 260, y: 40, width: 80, height: 140, labelWidth: 160, labelHeight: 70 },
        { regionId: 'r2', x: 60, y: 210, width: 80, height: 140, labelWidth: 160, labelHeight: 70 },
      ],
      { width: 640, height: 420, padding: 8 },
    );

    expect(placements).toHaveLength(2);
    expect(placements[0]!.overlapsRegion).toBe(false);
    expect(placements[1]!.overlapsRegion).toBe(false);
    // Confirm the two placed overlay cards do not intersect
    const [a, b] = placements;
    const intersects = !(
      a!.x + a!.width <= b!.x ||
      b!.x + b!.width <= a!.x ||
      a!.y + a!.height <= b!.y ||
      b!.y + b!.height <= a!.y
    );
    expect(intersects).toBe(false);
  });

  it('falls back to panel-fallback cleanly when the canvas is too crowded', () => {
    const placements = computeAdjacentOverlayPlacements(
      [{ regionId: 'huge', x: 0, y: 0, width: 200, height: 200, labelWidth: 180, labelHeight: 90 }],
      { width: 210, height: 210, padding: 4 },
    );
    expect(placements[0]!.placement).toBe('panel-fallback');
    expect(placements[0]!.overlapsRegion).toBe(true);
  });

  it('reports truncation metadata and polarity when maxRegions limit is hit', () => {
    const img = makeSyntheticPage(720, 320, [250, 250, 250], (setPx) => {
      // Two white-bubble vertical columns
      for (let i = 0; i < 3; i += 1) drawRect(setPx, 580, 40 + i * 32, 20, 20, [15, 15, 15]);
      for (let i = 0; i < 3; i += 1) drawRect(setPx, 360, 40 + i * 32, 20, 20, [15, 15, 15]);
      // One dark bubble on the left
      drawRect(setPx, 40, 40, 210, 140, [18, 22, 30]);
      for (let i = 0; i < 3; i += 1) drawRect(setPx, 68 + i * 40, 88, 20, 22, [245, 245, 245]);
    });

    const full = detectTextRegionsDetailedFromRgba(img, { sensitivity: 'medium', maxRegions: 24 });
    expect(full.truncated).toBe(false);
    expect(full.omittedCount).toBe(0);
    expect(full.regions.some((r) => r.polarity === 'light-on-dark')).toBe(true);
    expect(full.regions.some((r) => r.polarity === 'dark-on-light')).toBe(true);

    const capped = detectTextRegionsDetailedFromRgba(img, { sensitivity: 'medium', maxRegions: 2 });
    expect(capped.truncated).toBe(true);
    expect(capped.returnedCount).toBe(2);
    expect(capped.totalDetectedCount).toBeGreaterThanOrEqual(3);
    expect(capped.omittedCount).toBe(capped.totalDetectedCount - 2);
  });
});
