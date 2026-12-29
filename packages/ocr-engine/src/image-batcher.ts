/**
 * Numbered image-region batching for Vision OCR.
 *
 * Grid-packing and numbered-tile concept adapted from Tamkun
 * (https://github.com/congtam88/Tamkun), Copyright (c) congtam88 — MIT License.
 *
 * Guarantees:
 * - Never truncates or silently drops any submitted region.
 * - Preserves exact localIndex (1..N) <-> stable regionId mapping per sheet.
 * - Rejects unknown/hallucinated and duplicate region IDs from Vision responses.
 * - Supports bounded concurrency, cancellation, and partial-batch retry without
 *   resending already succeeded batches or uploading the full screenshot.
 */

import type {
  OcrOrientation,
  VisionOcrBatchResponse,
  VisionOcrRegionItem,
  VisionOcrRequestSheet,
} from '@yakou/shared-types';
import { releaseCanvas } from './preprocess.js';

export interface BatchableRegionBox {
  regionId: string;
  x: number;
  y: number;
  width: number;
  height: number;
  orientation?: OcrOrientation;
}

export interface PlannedTile {
  localIndex: number; // 1-based badge drawn on sheet: [1], [2], ...
  regionId: string;
  orientation: OcrOrientation;
  /** Placement inside the output sheet canvas (including badge header + padding). */
  sheetX: number;
  sheetY: number;
  tileWidth: number;
  tileHeight: number;
  contentWidth: number;
  contentHeight: number;
}

export interface PlannedSheet {
  sheetIndex: number;
  width: number;
  height: number;
  isSingleDirect: boolean;
  tiles: PlannedTile[];
  regionIds: string[];
}

export interface BatchPlannerOptions {
  maxGridWidth?: number;
  maxGridHeight?: number;
  maxRegionsPerSheet?: number;
  minTileDim?: number;
  maxTileDim?: number;
  badgeBarHeight?: number;
  tilePadding?: number;
  gap?: number;
  singleRegionDirect?: boolean;
}

const DEFAULT_PLANNER_OPTIONS: Required<BatchPlannerOptions> = {
  maxGridWidth: 768,
  maxGridHeight: 768,
  maxRegionsPerSheet: 8,
  minTileDim: 96,
  maxTileDim: 480,
  badgeBarHeight: 18,
  tilePadding: 3,
  gap: 6,
  singleRegionDirect: true,
};

/**
 * Sorts manga/comic regions in natural reading order using transitive connected-component
 * band/column grouping (no non-transitive Array.prototype.sort comparator pitfalls):
 * - 'rtl-vertical': Groups horizontal strips (Y-bands) top-to-bottom when vertical regions
 *   do not overlap vertically, and within each strip groups vertical columns right-to-left
 *   (top-to-bottom within each column).
 * - 'ltr-horizontal': Groups rows top-to-bottom, left-to-right within each row.
 */
export function sortRegionsReadingOrder<T extends BatchableRegionBox>(
  regions: T[],
  order: 'rtl-vertical' | 'ltr-horizontal',
): T[] {
  if (regions.length <= 1) return [...regions];

  const avgWidth = regions.reduce((s, r) => s + r.width, 0) / regions.length;
  const avgHeight = regions.reduce((s, r) => s + r.height, 0) / regions.length;

  // Connected-components grouping helper
  const groupConnected = (
    items: T[],
    areConnected: (a: T, b: T) => boolean,
  ): T[][] => {
    const visited = new Uint8Array(items.length);
    const groups: T[][] = [];
    for (let i = 0; i < items.length; i += 1) {
      if (visited[i]) continue;
      const queue = [i];
      visited[i] = 1;
      const group: T[] = [];
      while (queue.length > 0) {
        const cur = queue.shift()!;
        const a = items[cur]!;
        group.push(a);
        for (let j = 0; j < items.length; j += 1) {
          if (!visited[j] && areConnected(a, items[j]!)) {
            visited[j] = 1;
            queue.push(j);
          }
        }
      }
      groups.push(group);
    }
    return groups;
  };

  if (order === 'rtl-vertical') {
    const xColThreshold = Math.max(24, avgWidth * 0.55);
    const sameColumn = (a: T, b: T): boolean => {
      const overlapX = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
      const minW = Math.min(a.width, b.width);
      const centerDistX = Math.abs(a.x + a.width / 2 - (b.x + b.width / 2));
      return overlapX >= minW * 0.25 || centerDistX <= xColThreshold;
    };

    const yBands = groupConnected(regions, (a, b) => {
      // Group strictly by meaningful vertical overlap so distinct panel rows never merge
      const overlapY = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
      const minH = Math.min(a.height, b.height);
      return overlapY >= minH * 0.2;
    });

    // Bands ordered top-to-bottom
    yBands.sort(
      (ga, gb) => Math.min(...ga.map((r) => r.y)) - Math.min(...gb.map((r) => r.y)),
    );

    const out: T[] = [];
    for (const band of yBands) {
      const cols = groupConnected(band, sameColumn);
      // Columns ordered right-to-left by max right-edge
      cols.sort(
        (ca, cb) =>
          Math.max(...cb.map((r) => r.x + r.width)) -
          Math.max(...ca.map((r) => r.x + r.width)),
      );
      for (const col of cols) {
        col.sort((a, b) => a.y - b.y || b.x + b.width - (a.x + a.width));
        out.push(...col);
      }
    }
    return out;
  }

  const rowThreshold = Math.max(24, avgHeight * 0.55);
  const rows = groupConnected(regions, (a, b) => {
    const overlapY = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
    const minH = Math.min(a.height, b.height);
    const centerDistY = Math.abs(a.y + a.height / 2 - (b.y + b.height / 2));
    return overlapY >= minH * 0.25 || centerDistY <= rowThreshold;
  });
  rows.sort((ra, rb) => Math.min(...ra.map((r) => r.y)) - Math.min(...rb.map((r) => r.y)));

  const out: T[] = [];
  for (const row of rows) {
    row.sort((a, b) => a.x - b.x || a.y - b.y);
    out.push(...row);
  }
  return out;
}

function computeScaledCropSize(
  w: number,
  h: number,
  opts: Required<BatchPlannerOptions>,
): { contentW: number; contentH: number } {
  const safeW = Math.max(1, w);
  const safeH = Math.max(1, h);
  const maxDim = Math.max(safeW, safeH);
  let scale = 1;
  if (maxDim < opts.minTileDim) {
    scale = Math.min(2.0, opts.minTileDim / maxDim);
  } else if (maxDim > opts.maxTileDim) {
    scale = opts.maxTileDim / maxDim;
  }
  const usableW = Math.max(32, opts.maxGridWidth - opts.gap * 2 - opts.tilePadding * 2);
  const usableH = Math.max(
    32,
    opts.maxGridHeight - opts.gap * 2 - opts.tilePadding * 2 - opts.badgeBarHeight,
  );
  const clampedScale = Math.min(scale, usableW / safeW, usableH / safeH);
  return {
    contentW: Math.max(1, Math.round(safeW * clampedScale)),
    contentH: Math.max(1, Math.round(safeH * clampedScale)),
  };
}

/**
 * Pure, deterministic batch grid planner.
 * Never truncates regions — creates as many bounded sheets as needed so EVERY region is included.
 */
export function planBatchedSheets(
  regions: BatchableRegionBox[],
  options?: BatchPlannerOptions,
): PlannedSheet[] {
  if (regions.length === 0) return [];
  const opts: Required<BatchPlannerOptions> = { ...DEFAULT_PLANNER_OPTIONS, ...options };

  // Validate unique regionIds up front
  const seenIds = new Set<string>();
  for (const r of regions) {
    if (!r.regionId || seenIds.has(r.regionId)) {
      throw new Error(`Invalid or duplicate regionId in batch planner: "${r.regionId}"`);
    }
    seenIds.add(r.regionId);
  }

  // Single-region fast path: send direct crop without unnecessary grid border overhead
  if (opts.singleRegionDirect && regions.length === 1) {
    const r = regions[0]!;
    const maxEdge = Math.min(opts.maxGridWidth, opts.maxGridHeight);
    const scale = Math.min(1, maxEdge / Math.max(1, r.width, r.height));
    const cw = Math.max(1, Math.round(r.width * scale));
    const ch = Math.max(1, Math.round(r.height * scale));
    return [
      {
        sheetIndex: 0,
        width: cw,
        height: ch,
        isSingleDirect: true,
        regionIds: [r.regionId],
        tiles: [
          {
            localIndex: 1,
            regionId: r.regionId,
            orientation: r.orientation ?? 'auto',
            sheetX: 0,
            sheetY: 0,
            tileWidth: cw,
            tileHeight: ch,
            contentWidth: cw,
            contentHeight: ch,
          },
        ],
      },
    ];
  }

  const sheets: PlannedSheet[] = [];
  let rows: Array<
    Array<{ region: BatchableRegionBox; contentW: number; contentH: number; tileW: number; tileH: number }>
  > = [];
  let curRow: Array<{
    region: BatchableRegionBox;
    contentW: number;
    contentH: number;
    tileW: number;
    tileH: number;
  }> = [];
  let curRowW = opts.gap;
  let curRowH = 0;
  let curSheetH = opts.gap;
  let curCount = 0;

  const flushSheet = () => {
    if (curRow.length > 0) {
      rows.push(curRow);
      curRow = [];
    }
    if (rows.length === 0) return;

    const sheetW = Math.max(
      ...rows.map((row) => row.reduce((sum, t) => sum + t.tileW, 0) + opts.gap * (row.length + 1)),
    );
    const sheetH =
      rows.reduce((sum, row) => sum + Math.max(...row.map((t) => t.tileH)), 0) +
      opts.gap * (rows.length + 1);

    const tiles: PlannedTile[] = [];
    const regionIds: string[] = [];
    let y = opts.gap;
    let localIndex = 1;
    for (const row of rows) {
      let x = opts.gap;
      const rh = Math.max(...row.map((t) => t.tileH));
      for (const item of row) {
        tiles.push({
          localIndex,
          regionId: item.region.regionId,
          orientation: item.region.orientation ?? 'auto',
          sheetX: x,
          sheetY: y,
          tileWidth: item.tileW,
          tileHeight: item.tileH,
          contentWidth: item.contentW,
          contentHeight: item.contentH,
        });
        regionIds.push(item.region.regionId);
        localIndex += 1;
        x += item.tileW + opts.gap;
      }
      y += rh + opts.gap;
    }

    sheets.push({
      sheetIndex: sheets.length,
      width: sheetW,
      height: sheetH,
      isSingleDirect: false,
      tiles,
      regionIds,
    });

    rows = [];
    curRowW = opts.gap;
    curRowH = 0;
    curSheetH = opts.gap;
    curCount = 0;
  };

  for (const region of regions) {
    const { contentW, contentH } = computeScaledCropSize(region.width, region.height, opts);
    const tileW = Math.max(54, contentW + opts.tilePadding * 2);
    const tileH = contentH + opts.tilePadding * 2 + opts.badgeBarHeight;

    if (curCount >= opts.maxRegionsPerSheet) {
      flushSheet();
    }

    if (curRow.length > 0 && curRowW + tileW + opts.gap > opts.maxGridWidth) {
      rows.push(curRow);
      curSheetH += curRowH + opts.gap;
      curRow = [];
      curRowW = opts.gap;
      curRowH = 0;
    }

    if (rows.length > 0 && curSheetH + Math.max(curRowH, tileH) + opts.gap > opts.maxGridHeight) {
      flushSheet();
    }

    curRow.push({ region, contentW, contentH, tileW, tileH });
    curRowW += tileW + opts.gap;
    curRowH = Math.max(curRowH, tileH);
    curCount += 1;
  }

  flushSheet();
  return sheets;
}

export interface RenderedVisionSheet extends VisionOcrRequestSheet {
  byteLength: number;
}

async function blobToBase64Raw(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/**
 * Renders planned numbered image sheets via Canvas/OffscreenCanvas in browser/extension contexts.
 */
export async function renderBatchedSheetsCanvas(
  cropsByRegionId: ReadonlyMap<string, Blob>,
  plan: PlannedSheet[],
  options?: { jpegQuality?: number; badgeBarHeight?: number; tilePadding?: number },
): Promise<RenderedVisionSheet[]> {
  const jpegQuality = options?.jpegQuality ?? 0.86;
  const barH = options?.badgeBarHeight ?? DEFAULT_PLANNER_OPTIONS.badgeBarHeight;
  const pad = options?.tilePadding ?? DEFAULT_PLANNER_OPTIONS.tilePadding;
  const rendered: RenderedVisionSheet[] = [];

  for (const sheet of plan) {
    const canvas: HTMLCanvasElement | OffscreenCanvas =
      typeof OffscreenCanvas !== 'undefined'
        ? new OffscreenCanvas(sheet.width, sheet.height)
        : Object.assign(document.createElement('canvas'), {
            width: sheet.width,
            height: sheet.height,
          });
    const ctx = canvas.getContext('2d') as
      | CanvasRenderingContext2D
      | OffscreenCanvasRenderingContext2D
      | null;
    if (!ctx) throw new Error('Unable to acquire 2D canvas context for Vision sheet packing.');

    ctx.fillStyle = '#F2F2F2';
    ctx.fillRect(0, 0, sheet.width, sheet.height);

    for (const tile of sheet.tiles) {
      const cropBlob = cropsByRegionId.get(tile.regionId);
      if (!cropBlob) {
        throw new Error(`Missing cropped image blob for region "${tile.regionId}".`);
      }
      const bitmap = await createImageBitmap(cropBlob);
      try {
        if (sheet.isSingleDirect) {
          ctx.drawImage(bitmap, 0, 0, sheet.width, sheet.height);
        } else {
          // Tile white backdrop + border
          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(tile.sheetX, tile.sheetY, tile.tileWidth, tile.tileHeight);
          ctx.drawImage(
            bitmap,
            tile.sheetX + pad,
            tile.sheetY + barH + pad,
            tile.contentWidth,
            tile.contentHeight,
          );
          // High-contrast numbered badge [1], [2], ...
          ctx.fillStyle = '#B91C1C';
          ctx.fillRect(tile.sheetX, tile.sheetY, Math.min(44, tile.tileWidth), barH);
          ctx.fillStyle = '#FFFFFF';
          ctx.font = 'bold 12px monospace';
          ctx.textBaseline = 'middle';
          ctx.fillText(`[${tile.localIndex}]`, tile.sheetX + 4, tile.sheetY + barH / 2);
          ctx.strokeStyle = '#64748B';
          ctx.lineWidth = 1;
          ctx.strokeRect(
            tile.sheetX + 0.5,
            tile.sheetY + 0.5,
            tile.tileWidth - 1,
            tile.tileHeight - 1,
          );
        }
      } finally {
        bitmap.close();
      }
    }

    let outBlob: Blob;
    try {
      if ('convertToBlob' in canvas) {
        outBlob = await canvas.convertToBlob({ type: 'image/jpeg', quality: jpegQuality });
      } else {
        outBlob = await new Promise<Blob>((resolve, reject) => {
          (canvas as HTMLCanvasElement).toBlob(
            (b) => (b ? resolve(b) : reject(new Error('Failed to encode batched Vision JPEG.'))),
            'image/jpeg',
            jpegQuality,
          );
        });
      }
    } finally {
      releaseCanvas(canvas);
    }

    rendered.push({
      sheetIndex: sheet.sheetIndex,
      mimeType: 'image/jpeg',
      base64: await blobToBase64Raw(outBlob),
      width: sheet.width,
      height: sheet.height,
      byteLength: outBlob.size,
      regionIds: [...sheet.regionIds],
      orientationHints: sheet.tiles.map((t) => t.orientation),
    });
  }

  return rendered;
}

/**
 * Approximate input token estimator for a Vision OCR sheet (NOT authoritative billing data).
 * Gemini tiles images roughly per 768x768 patch (~258 tokens per tile) plus text prompt overhead.
 * Always prefer provider-reported `usageMetadata` when available.
 */
export function estimateVisionSheetInputTokens(
  sheet: Pick<VisionOcrRequestSheet, 'width' | 'height' | 'regionIds'>,
): number {
  const tilesX = Math.max(1, Math.ceil(Math.max(1, sheet.width) / 768));
  const tilesY = Math.max(1, Math.ceil(Math.max(1, sheet.height) / 768));
  const imageTokens = tilesX * tilesY * 258;
  const promptTokens = 180 + sheet.regionIds.length * 14;
  return imageTokens + promptTokens;
}

/**
 * Validates that a Vision OCR request has no duplicate sheetIndex values and no duplicate
 * regionId values across the ENTIRE request.
 */
export function validateVisionRequestSheets(sheets: VisionOcrRequestSheet[]): void {
  const seenSheetIndices = new Set<number>();
  const seenRegionIds = new Set<string>();

  for (const sheet of sheets) {
    if (seenSheetIndices.has(sheet.sheetIndex)) {
      throw new Error(`Duplicate sheetIndex (${sheet.sheetIndex}) in Vision OCR request.`);
    }
    seenSheetIndices.add(sheet.sheetIndex);

    for (const regionId of sheet.regionIds) {
      if (!regionId || seenRegionIds.has(regionId)) {
        throw new Error(
          `Invalid or duplicate regionId "${regionId}" across Vision OCR request sheets.`,
        );
      }
      seenRegionIds.add(regionId);
    }
  }
}

function isRateOrQuotaStopError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const rec = err as { code?: unknown; httpStatus?: unknown; message?: unknown };
  if (
    rec.code === 'RATE_LIMITED' ||
    rec.code === 'QUOTA_EXCEEDED' ||
    rec.httpStatus === 429
  ) {
    return true;
  }
  const msg = typeof rec.message === 'string' ? rec.message : String(err);
  return /\b429\b|RATE_LIMITED|QUOTA_EXCEEDED/i.test(msg);
}

/**
 * Strictly validates Vision-returned regionIds against submitted IDs:
 * - Rejects unknown/hallucinated IDs and duplicate IDs (`valid: false`).
 * - Detects incomplete responses (`missingRegionIds`, `complete: false`) while preserving
 *   all valid returned items sorted in exact submitted reading order.
 */
export function verifySheetRegionMapping(
  submittedRegionIds: string[],
  returnedItems: VisionOcrRegionItem[],
): {
  valid: boolean;
  complete: boolean;
  missingRegionIds: string[];
  error?: string;
  mapped: VisionOcrRegionItem[];
} {
  const orderMap = new Map<string, number>();
  submittedRegionIds.forEach((id, idx) => orderMap.set(id, idx));

  const seen = new Set<string>();
  const mapped: VisionOcrRegionItem[] = [];

  for (const item of returnedItems) {
    if (!orderMap.has(item.regionId)) {
      return {
        valid: false,
        complete: false,
        missingRegionIds: [...submittedRegionIds],
        error: `Vision response returned unknown/unsubmitted regionId "${item.regionId}".`,
        mapped: [],
      };
    }
    if (seen.has(item.regionId)) {
      return {
        valid: false,
        complete: false,
        missingRegionIds: submittedRegionIds.filter((id) => !seen.has(id)),
        error: `Vision response returned duplicate regionId "${item.regionId}".`,
        mapped: [],
      };
    }
    seen.add(item.regionId);
    mapped.push(item);
  }

  // Deterministic submitted reading order regardless of model output ordering
  mapped.sort((a, b) => (orderMap.get(a.regionId) ?? 0) - (orderMap.get(b.regionId) ?? 0));

  const missingRegionIds = submittedRegionIds.filter((id) => !seen.has(id));
  const complete = missingRegionIds.length === 0;
  return {
    valid: true,
    complete,
    missingRegionIds,
    ...(complete
      ? {}
      : {
          error: `Incomplete Vision response: missing ${missingRegionIds.length} region(s): ${missingRegionIds.join(', ')}.`,
        }),
    mapped,
  };
}

export interface BatchedVisionExecutionSummary {
  succeededItems: VisionOcrRegionItem[];
  completedSheetIndices: number[];
  incompleteSheetIndices: number[];
  failedSheetIndices: number[];
  unsentSheetIndices: number[];
  missingRegionIds: string[];
  sheetErrors: Record<number, string>;
  stoppedReason?: string;
  /** Number of logical sheets passed into this execution. */
  logicalBatchCount: number;
  /** Actual number of API sheet invocations started (excludes queued sheets skipped after rate-limit/cancel). */
  apiRequestCount: number;
  /** Count of OTHER concurrent requests already in-flight when HTTP 429 / quota stop first triggered. */
  inFlightAtRateLimitCount: number;
  /** Number of queued sheets never dispatched because scheduling stopped early. */
  queuedSkippedCount: number;
  totalUsage: {
    promptTokens: number;
    candidatesTokens: number;
    thoughtsTokens: number;
    totalTokens: number;
  };
  modelName?: string;
}

/**
 * Returns ONLY the region IDs that still need retry from failed, incomplete, or unsent sheets,
 * strictly excluding every region ID already returned in `succeededItems` (and any caller-excluded
 * user-edited IDs). Preserves global submission reading order.
 */
export function computePendingRetryRegionIds(
  submittedSheets: VisionOcrRequestSheet[],
  summary: Pick<
    BatchedVisionExecutionSummary,
    'succeededItems' | 'failedSheetIndices' | 'incompleteSheetIndices' | 'unsentSheetIndices'
  >,
  excludeRegionIds?: ReadonlySet<string>,
): string[] {
  const succeeded = new Set(summary.succeededItems.map((i) => i.regionId));
  const retrySheets = new Set([
    ...summary.failedSheetIndices,
    ...summary.incompleteSheetIndices,
    ...summary.unsentSheetIndices,
  ]);
  const pending: string[] = [];
  const seen = new Set<string>();
  for (const sheet of submittedSheets) {
    if (!retrySheets.has(sheet.sheetIndex)) continue;
    for (const rid of sheet.regionIds) {
      if (succeeded.has(rid) || excludeRegionIds?.has(rid) || seen.has(rid)) continue;
      seen.add(rid);
      pending.push(rid);
    }
  }
  return pending;
}

/**
 * Deterministic fingerprint for invalidating stale Vision batch retry state whenever the
 * source image, rotation, operation, region crop, orientation, or selection changes.
 */
export function buildVisionRetryFingerprint(input: {
  sourceRevision: number;
  rotation: number;
  operation: string;
  regions: Array<{
    id: string;
    nx: number;
    ny: number;
    nw: number;
    nh: number;
    orientation: string;
    selectedForVision?: boolean;
  }>;
}): string {
  const rParts = input.regions.map((r) =>
    [
      r.id,
      r.nx.toFixed(4),
      r.ny.toFixed(4),
      r.nw.toFixed(4),
      r.nh.toFixed(4),
      r.orientation,
      r.selectedForVision === false ? '0' : '1',
    ].join(','),
  );
  return `${input.sourceRevision}|${input.rotation}|${input.operation}|${rParts.join(';')}`;
}

/**
 * Executes numbered Vision sheets with bounded concurrency (1..3), cancellation,
 * cross-sheet uniqueness validation, strict region-ID verification, immediate early-stop
 * on HTTP 429 / exhausted quota, stable reading order, in-flight accounting, and
 * partial-failure preservation so retries ONLY resend missing/failed/unsent regions.
 */
export async function executeBatchedVisionOcr(
  sheets: VisionOcrRequestSheet[],
  invokeSheet: (
    sheet: VisionOcrRequestSheet,
    signal: AbortSignal,
  ) => Promise<VisionOcrBatchResponse>,
  options?: {
    maxConcurrency?: number;
    signal?: AbortSignal;
    onlySheetIndices?: ReadonlySet<number>;
  },
): Promise<BatchedVisionExecutionSummary> {
  validateVisionRequestSheets(sheets);

  const maxConcurrency = Math.max(1, Math.min(3, options?.maxConcurrency ?? 2));
  const targetSheets = options?.onlySheetIndices
    ? sheets.filter((s) => options.onlySheetIndices!.has(s.sheetIndex))
    : [...sheets];

  // Global reading order map (sheet submission order -> region submission order)
  const regionGlobalOrder = new Map<string, number>();
  let orderCounter = 0;
  for (const s of sheets) {
    for (const rid of s.regionIds) {
      regionGlobalOrder.set(rid, orderCounter++);
    }
  }

  const succeededItems: VisionOcrRegionItem[] = [];
  const completedSheetIndices: number[] = [];
  const incompleteSheetIndices: number[] = [];
  const failedSheetIndices: number[] = [];
  const unsentSheetIndices: number[] = [];
  const missingRegionIds: string[] = [];
  const sheetErrors: Record<number, string> = {};
  const totalUsage = { promptTokens: 0, candidatesTokens: 0, thoughtsTokens: 0, totalTokens: 0 };
  let modelName: string | undefined;
  let stopScheduling = false;
  let stoppedReason: string | undefined;
  let apiRequestCount = 0;
  let inFlightCount = 0;
  let inFlightAtRateLimitCount = 0;

  let cursor = 0;
  const workerCount = Math.min(maxConcurrency, targetSheets.length);

  const runWorker = async () => {
    while (cursor < targetSheets.length) {
      const sheet = targetSheets[cursor++];
      if (!sheet) break;

      if (stopScheduling || options?.signal?.aborted) {
        unsentSheetIndices.push(sheet.sheetIndex);
        sheetErrors[sheet.sheetIndex] = stoppedReason ?? 'Cancelled before sending';
        continue;
      }

      const localAbort = new AbortController();
      const onParentAbort = () => localAbort.abort();
      options?.signal?.addEventListener('abort', onParentAbort, { once: true });

      apiRequestCount += 1;
      inFlightCount += 1;
      try {
        const res = await invokeSheet(sheet, localAbort.signal);
        const check = verifySheetRegionMapping(sheet.regionIds, res.items);
        if (!check.valid) {
          failedSheetIndices.push(sheet.sheetIndex);
          sheetErrors[sheet.sheetIndex] = check.error ?? 'Invalid region mapping';
          continue;
        }
        modelName = modelName ?? res.modelName;
        if (check.mapped.length > 0) {
          succeededItems.push(...check.mapped);
        }
        if (check.complete) {
          completedSheetIndices.push(sheet.sheetIndex);
        } else {
          incompleteSheetIndices.push(sheet.sheetIndex);
          missingRegionIds.push(...check.missingRegionIds);
          if (check.error) sheetErrors[sheet.sheetIndex] = check.error;
        }
        if (res.usage) {
          totalUsage.promptTokens += res.usage.promptTokens ?? 0;
          totalUsage.candidatesTokens += res.usage.candidatesTokens ?? 0;
          totalUsage.thoughtsTokens += res.usage.thoughtsTokens ?? 0;
          totalUsage.totalTokens += res.usage.totalTokens ?? 0;
        }
      } catch (err) {
        failedSheetIndices.push(sheet.sheetIndex);
        const msg = err instanceof Error ? err.message : String(err);
        sheetErrors[sheet.sheetIndex] = msg;
        if (isRateOrQuotaStopError(err) && !stopScheduling) {
          stopScheduling = true;
          inFlightAtRateLimitCount = Math.max(0, inFlightCount - 1);
          stoppedReason = `Stopped scheduling after rate/quota limit: ${msg}`;
        }
      } finally {
        inFlightCount = Math.max(0, inFlightCount - 1);
        options?.signal?.removeEventListener('abort', onParentAbort);
      }
    }
  };

  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));

  // Preserve deterministic reading order regardless of concurrent completion order
  succeededItems.sort(
    (a, b) => (regionGlobalOrder.get(a.regionId) ?? 0) - (regionGlobalOrder.get(b.regionId) ?? 0),
  );
  completedSheetIndices.sort((a, b) => a - b);
  incompleteSheetIndices.sort((a, b) => a - b);
  failedSheetIndices.sort((a, b) => a - b);
  unsentSheetIndices.sort((a, b) => a - b);

  return {
    succeededItems,
    completedSheetIndices,
    incompleteSheetIndices,
    failedSheetIndices,
    unsentSheetIndices,
    missingRegionIds,
    sheetErrors,
    ...(stoppedReason ? { stoppedReason } : {}),
    logicalBatchCount: targetSheets.length,
    apiRequestCount,
    inFlightAtRateLimitCount,
    queuedSkippedCount: unsentSheetIndices.length,
    totalUsage,
    modelName,
  };
}
