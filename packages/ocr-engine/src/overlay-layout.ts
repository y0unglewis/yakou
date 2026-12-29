/**
 * Non-overlapping adjacent translation overlay layout engine.
 *
 * Adjacent-slot placement concept adapted from Tamkun
 * (https://github.com/congtam88/Tamkun), Copyright (c) congtam88 — MIT License.
 */

export type OverlayReadingMode = 'immersion' | 'bilingual' | 'translation';

export interface OverlayRegionInput {
  regionId: string;
  x: number;
  y: number;
  width: number;
  height: number;
  labelWidth?: number;
  labelHeight?: number;
}

export interface OverlayContainerBounds {
  width: number;
  height: number;
  padding?: number;
}

export type OverlayPlacementSide =
  | 'left'
  | 'right'
  | 'top'
  | 'bottom'
  | 'margin-left'
  | 'margin-right'
  | 'panel-fallback';

export interface OverlayPlacementResult {
  regionId: string;
  x: number;
  y: number;
  width: number;
  height: number;
  placement: OverlayPlacementSide;
  overlapsRegion: boolean;
}

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

function rectsOverlap(a: Rect, b: Rect, gap = 4): boolean {
  return !(
    a.x + a.w + gap <= b.x ||
    b.x + b.w + gap <= a.x ||
    a.y + a.h + gap <= b.y ||
    b.y + b.h + gap <= a.y
  );
}

function isInside(r: Rect, bw: number, bh: number, pad: number): boolean {
  return r.x >= pad && r.y >= pad && r.x + r.w <= bw - pad && r.y + r.h <= bh - pad;
}

/**
 * Computes non-overlapping positions adjacent to each source manga text region.
 * Never obscures source bubbles or previously placed overlay cards; falls back cleanly
 * to `placement: 'panel-fallback'` when the image area is too crowded.
 */
export function computeAdjacentOverlayPlacements(
  regions: OverlayRegionInput[],
  container: OverlayContainerBounds,
  options?: { defaultLabelWidth?: number; defaultLabelHeight?: number; gap?: number },
): OverlayPlacementResult[] {
  const pad = container.padding ?? 6;
  const gap = options?.gap ?? 8;
  const defW = options?.defaultLabelWidth ?? 180;
  const defH = options?.defaultLabelHeight ?? 76;

  const sourceRects: Rect[] = regions.map((r) => ({
    x: r.x,
    y: r.y,
    w: r.width,
    h: r.height,
  }));
  const placed: Rect[] = [];
  const results: OverlayPlacementResult[] = [];

  for (const r of regions) {
    const bw = Math.min(r.labelWidth ?? defW, Math.max(100, container.width - pad * 2));
    const bh = Math.min(r.labelHeight ?? defH, Math.max(48, container.height - pad * 2));
    const isVertical = r.height >= r.width * 1.1;

    const candidates: Array<{ side: OverlayPlacementSide; x: number; y: number }> = [];
    for (const d of [gap, gap + 12, gap + 28]) {
      const lr: Array<{ side: OverlayPlacementSide; x: number; y: number }> = [
        { side: 'left', x: r.x - bw - d, y: r.y + (r.height - bh) / 2 },
        { side: 'right', x: r.x + r.width + d, y: r.y + (r.height - bh) / 2 },
        { side: 'left', x: r.x - bw - d, y: r.y },
        { side: 'right', x: r.x + r.width + d, y: r.y },
        { side: 'left', x: r.x - bw - d, y: r.y + r.height - bh },
        { side: 'right', x: r.x + r.width + d, y: r.y + r.height - bh },
      ];
      const tb: Array<{ side: OverlayPlacementSide; x: number; y: number }> = [
        { side: 'bottom', x: r.x + (r.width - bw) / 2, y: r.y + r.height + d },
        { side: 'top', x: r.x + (r.width - bw) / 2, y: r.y - bh - d },
        { side: 'bottom', x: r.x, y: r.y + r.height + d },
        { side: 'top', x: r.x, y: r.y - bh - d },
      ];
      candidates.push(...(isVertical ? [...lr, ...tb] : [...tb, ...lr]));
    }

    // Also try outer side margins aligned vertically with the source region
    candidates.push(
      { side: 'margin-right', x: container.width - pad - bw, y: Math.max(pad, Math.min(container.height - pad - bh, r.y)) },
      { side: 'margin-left', x: pad, y: Math.max(pad, Math.min(container.height - pad - bh, r.y)) },
    );

    let chosen: { side: OverlayPlacementSide; rect: Rect } | null = null;
    for (const c of candidates) {
      const rect: Rect = { x: Math.round(c.x), y: Math.round(c.y), w: bw, h: bh };
      if (!isInside(rect, container.width, container.height, pad)) continue;
      if (sourceRects.some((sr) => rectsOverlap(rect, sr, 4))) continue;
      if (placed.some((pr) => rectsOverlap(rect, pr, 5))) continue;
      chosen = { side: c.side, rect };
      break;
    }

    if (chosen) {
      placed.push(chosen.rect);
      results.push({
        regionId: r.regionId,
        x: chosen.rect.x,
        y: chosen.rect.y,
        width: chosen.rect.w,
        height: chosen.rect.h,
        placement: chosen.side,
        overlapsRegion: false,
      });
    } else {
      // No collision-free on-image slot: defer cleanly to the accessible results panel
      results.push({
        regionId: r.regionId,
        x: Math.max(pad, Math.min(container.width - pad - bw, Math.round(r.x))),
        y: Math.max(pad, Math.min(container.height - pad - bh, Math.round(r.y + r.height + gap))),
        width: bw,
        height: bh,
        placement: 'panel-fallback',
        overlapsRegion: true,
      });
    }
  }

  return results;
}
