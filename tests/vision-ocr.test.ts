import { describe, expect, it, vi } from 'vitest';
import {
  OcrProvenanceSchema,
  RuntimeMessageSchema,
  TRUSTED_ONLY_MESSAGE_TYPES,
  validateTrustedExtensionSender,
  type VisionOcrRequestSheet,
} from '@yakou/shared-types';
import {
  buildVisionRetryFingerprint,
  computePendingRetryRegionIds,
  estimateVisionSheetInputTokens,
  executeBatchedVisionOcr,
  GeminiVisionOcrProvider,
  planBatchedSheets,
  sortRegionsReadingOrder,
  validateVisionRequestSheets,
  verifySheetRegionMapping,
} from '@yakou/ocr-engine';

const SAMPLE_SHEET: VisionOcrRequestSheet = {
  sheetIndex: 0,
  mimeType: 'image/jpeg',
  base64: 'A'.repeat(64),
  width: 300,
  height: 200,
  regionIds: ['r1', 'r2'],
  orientationHints: ['vertical', 'vertical'],
};

describe('Numbered image batching & RTL reading order', () => {
  it('sorts vertical manga regions right-to-left, top-to-bottom within columns', () => {
    const sorted = sortRegionsReadingOrder(
      [
        { regionId: 'left', x: 50, y: 10, width: 60, height: 180 },
        { regionId: 'right-top', x: 400, y: 10, width: 60, height: 120 },
        { regionId: 'right-bottom', x: 405, y: 160, width: 60, height: 120 },
      ],
      'rtl-vertical',
    );
    expect(sorted.map((r) => r.regionId)).toEqual(['right-top', 'right-bottom', 'left']);
  });

  it('uses direct single-region path without grid overhead and never truncates large batches', () => {
    const single = planBatchedSheets([
      { regionId: 'only-one', x: 0, y: 0, width: 400, height: 300, orientation: 'vertical' },
    ]);
    expect(single).toHaveLength(1);
    expect(single[0]!.isSingleDirect).toBe(true);
    expect(single[0]!.regionIds).toEqual(['only-one']);

    // 14 regions must ALL be preserved across multiple bounded sheets (zero truncation)
    const many = Array.from({ length: 14 }, (_, i) => ({
      regionId: `reg-${i + 1}`,
      x: i * 10,
      y: 0,
      width: 240,
      height: 240,
    }));
    const sheets = planBatchedSheets(many, {
      maxGridWidth: 768,
      maxGridHeight: 768,
      maxRegionsPerSheet: 6,
    });
    expect(sheets.length).toBeGreaterThanOrEqual(3);
    const flattened = sheets.flatMap((s) => s.regionIds);
    expect(flattened).toHaveLength(14);
    expect(new Set(flattened).size).toBe(14);
    for (const s of sheets) {
      expect(s.width).toBeLessThanOrEqual(768);
      expect(s.height).toBeLessThanOrEqual(768);
    }
  });

  it('rejects unknown/hallucinated and duplicate regionIds in Vision responses', () => {
    const unknown = verifySheetRegionMapping(
      ['r1', 'r2'],
      [
        { regionId: 'r1', transcription: 'a', orientation: 'vertical', language: 'ja', uncertain: false },
        { regionId: 'hallucinated', transcription: 'b', orientation: 'vertical', language: 'ja', uncertain: false },
      ],
    );
    expect(unknown.valid).toBe(false);
    expect(unknown.error).toMatch(/unknown/i);

    const dup = verifySheetRegionMapping(
      ['r1', 'r2'],
      [
        { regionId: 'r1', transcription: 'a', orientation: 'vertical', language: 'ja', uncertain: false },
        { regionId: 'r1', transcription: 'b', orientation: 'vertical', language: 'ja', uncertain: false },
      ],
    );
    expect(dup.valid).toBe(false);
    expect(dup.error).toMatch(/duplicate/i);
  });

  it('handles bounded concurrency, partial failures, and selective retry without resending succeeded sheets', async () => {
    const s0: VisionOcrRequestSheet = { ...SAMPLE_SHEET, sheetIndex: 0, regionIds: ['r1'] };
    const s1: VisionOcrRequestSheet = { ...SAMPLE_SHEET, sheetIndex: 1, regionIds: ['r2'] };
    const s2: VisionOcrRequestSheet = { ...SAMPLE_SHEET, sheetIndex: 2, regionIds: ['r3'] };

    let inFlight = 0;
    let maxInFlight = 0;
    const called: number[] = [];
    let failSheet1 = true;

    const first = await executeBatchedVisionOcr(
      [s0, s1, s2],
      async (sheet) => {
        called.push(sheet.sheetIndex);
        inFlight += 1;
        if (inFlight > maxInFlight) maxInFlight = inFlight;
        await new Promise((r) => setTimeout(r, 15));
        inFlight -= 1;
        if (sheet.sheetIndex === 1 && failSheet1) {
          throw new Error('HTTP 503');
        }
        return {
          sheetIndex: sheet.sheetIndex,
          modelName: 'gemini-test',
          elapsedMs: 15,
          usage: { promptTokens: 100, candidatesTokens: 20, totalTokens: 120 },
          items: sheet.regionIds.map((id) => ({
            regionId: id,
            transcription: `text-${id}`,
            orientation: 'vertical',
            language: 'ja',
            uncertain: false,
          })),
        };
      },
      { maxConcurrency: 2 },
    );

    expect(maxInFlight).toBeLessThanOrEqual(2);
    expect(first.completedSheetIndices).toEqual([0, 2]);
    expect(first.failedSheetIndices).toEqual([1]);
    expect(first.succeededItems.map((i) => i.regionId).sort()).toEqual(['r1', 'r3']);

    // Retry ONLY failed sheet [1]
    failSheet1 = false;
    called.length = 0;
    const retry = await executeBatchedVisionOcr(
      [s0, s1, s2],
      async (sheet) => {
        called.push(sheet.sheetIndex);
        return {
          sheetIndex: sheet.sheetIndex,
          modelName: 'gemini-test',
          elapsedMs: 10,
          items: sheet.regionIds.map((id) => ({
            regionId: id,
            transcription: `text-${id}`,
            orientation: 'vertical',
            language: 'ja',
            uncertain: false,
          })),
        };
      },
      { onlySheetIndices: new Set(first.failedSheetIndices) },
    );
    expect(called).toEqual([1]);
    expect(retry.completedSheetIndices).toEqual([1]);
    expect(retry.failedSheetIndices).toEqual([]);
  });

  it('detects missing region IDs while preserving valid items in incomplete responses', async () => {
    const check = verifySheetRegionMapping(
      ['r1', 'r2', 'r3'],
      [
        { regionId: 'r3', transcription: '三', orientation: 'vertical', language: 'ja', uncertain: false },
        { regionId: 'r1', transcription: '一', orientation: 'vertical', language: 'ja', uncertain: false },
      ],
    );
    expect(check.valid).toBe(true);
    expect(check.complete).toBe(false);
    expect(check.missingRegionIds).toEqual(['r2']);
    expect(check.mapped.map((i) => i.regionId)).toEqual(['r1', 'r3']);

    const summary = await executeBatchedVisionOcr(
      [{ ...SAMPLE_SHEET, sheetIndex: 0, regionIds: ['r1', 'r2', 'r3'] }],
      async () => ({
        sheetIndex: 0,
        modelName: 'gemini-test',
        elapsedMs: 5,
        items: [
          { regionId: 'r3', transcription: '三', orientation: 'vertical', language: 'ja', uncertain: false },
          { regionId: 'r1', transcription: '一', orientation: 'vertical', language: 'ja', uncertain: false },
        ],
      }),
    );
    expect(summary.incompleteSheetIndices).toEqual([0]);
    expect(summary.missingRegionIds).toEqual(['r2']);
    expect(summary.succeededItems.map((i) => i.regionId)).toEqual(['r1', 'r3']);
  });

  it('stops scheduling new sheets on HTTP 429 and separates completed, failed, and unsent sheets', async () => {
    const sheets: VisionOcrRequestSheet[] = [0, 1, 2, 3].map((idx) => ({
      ...SAMPLE_SHEET,
      sheetIndex: idx,
      regionIds: [`r${idx}`],
    }));
    const called: number[] = [];
    const summary = await executeBatchedVisionOcr(
      sheets,
      async (sheet) => {
        called.push(sheet.sheetIndex);
        if (sheet.sheetIndex === 0) {
          return {
            sheetIndex: 0,
            modelName: 'gemini-test',
            elapsedMs: 5,
            items: [{ regionId: 'r0', transcription: 'ok', orientation: 'vertical', language: 'ja', uncertain: false }],
          };
        }
        if (sheet.sheetIndex === 1) {
          const err = new Error('Rate limited (HTTP 429)') as Error & { code: string; httpStatus: number };
          err.code = 'RATE_LIMITED';
          err.httpStatus = 429;
          throw err;
        }
        return {
          sheetIndex: sheet.sheetIndex,
          modelName: 'gemini-test',
          elapsedMs: 5,
          items: [{ regionId: `r${sheet.sheetIndex}`, transcription: 'later', orientation: 'vertical', language: 'ja', uncertain: false }],
        };
      },
      { maxConcurrency: 1 },
    );

    expect(called).toEqual([0, 1]);
    expect(summary.completedSheetIndices).toEqual([0]);
    expect(summary.failedSheetIndices).toEqual([1]);
    expect(summary.unsentSheetIndices).toEqual([2, 3]);
    expect(summary.stoppedReason).toMatch(/rate|quota/i);
  });

  it('rejects duplicate sheetIndex and cross-sheet duplicate regionIds', () => {
    expect(() =>
      validateVisionRequestSheets([
        { ...SAMPLE_SHEET, sheetIndex: 0, regionIds: ['r1'] },
        { ...SAMPLE_SHEET, sheetIndex: 0, regionIds: ['r2'] },
      ]),
    ).toThrow(/Duplicate sheetIndex/i);

    expect(() =>
      validateVisionRequestSheets([
        { ...SAMPLE_SHEET, sheetIndex: 0, regionIds: ['r1', 'r2'] },
        { ...SAMPLE_SHEET, sheetIndex: 1, regionIds: ['r2', 'r3'] },
      ]),
    ).toThrow(/duplicate regionId/i);
  });

  it('preserves submitted reading order regardless of concurrent completion timing', async () => {
    const sheets: VisionOcrRequestSheet[] = [
      { ...SAMPLE_SHEET, sheetIndex: 0, regionIds: ['r-first', 'r-second'] },
      { ...SAMPLE_SHEET, sheetIndex: 1, regionIds: ['r-third'] },
    ];
    const summary = await executeBatchedVisionOcr(
      sheets,
      async (sheet) => {
        // Sheet 0 finishes SLOWER than sheet 1
        await new Promise((r) => setTimeout(r, sheet.sheetIndex === 0 ? 40 : 5));
        return {
          sheetIndex: sheet.sheetIndex,
          modelName: 'gemini-test',
          elapsedMs: 5,
          items: [...sheet.regionIds].reverse().map((id) => ({
            regionId: id,
            transcription: id,
            orientation: 'vertical',
            language: 'ja',
            uncertain: false,
          })),
        };
      },
      { maxConcurrency: 2 },
    );
    expect(summary.succeededItems.map((i) => i.regionId)).toEqual(['r-first', 'r-second', 'r-third']);
  });

  it('estimates Vision input tokens based on sheet dimensions and region count', () => {
    const small = estimateVisionSheetInputTokens({ width: 300, height: 300, regionIds: ['r1'] });
    const large = estimateVisionSheetInputTokens({
      width: 1500,
      height: 1200,
      regionIds: ['r1', 'r2', 'r3', 'r4', 'r5', 'r6'],
    });
    expect(small).toBeGreaterThan(258);
    expect(large).toBeGreaterThan(small * 2);
  });

  it('rebuilds selective retry list with ONLY missing region IDs (excluding succeeded & edited)', () => {
    const sheets: VisionOcrRequestSheet[] = [
      { ...SAMPLE_SHEET, sheetIndex: 0, regionIds: ['r1', 'r2', 'r3'] },
      { ...SAMPLE_SHEET, sheetIndex: 1, regionIds: ['r4', 'r5'] },
    ];
    const retryIds = computePendingRetryRegionIds(
      sheets,
      {
        succeededItems: [
          { regionId: 'r1', transcription: '一', orientation: 'vertical', language: 'ja', uncertain: false },
          { regionId: 'r3', transcription: '三', orientation: 'vertical', language: 'ja', uncertain: false },
        ],
        incompleteSheetIndices: [0],
        failedSheetIndices: [1],
        unsentSheetIndices: [],
      },
      new Set(['r5']), // user edited r5 manually -> must NOT resend
    );
    expect(retryIds).toEqual(['r2', 'r4']);
  });

  it('invalidates retry fingerprint on image, crop, orientation, rotation, or operation changes', () => {
    const base = {
      sourceRevision: 1,
      rotation: 0,
      operation: 'transcribe-and-translate',
      regions: [{ id: 'r1', nx: 0.1, ny: 0.2, nw: 0.3, nh: 0.4, orientation: 'vertical', selectedForVision: true }],
    };
    const fp0 = buildVisionRetryFingerprint(base);
    expect(buildVisionRetryFingerprint({ ...base, sourceRevision: 2 })).not.toBe(fp0);
    expect(buildVisionRetryFingerprint({ ...base, rotation: 90 })).not.toBe(fp0);
    expect(buildVisionRetryFingerprint({ ...base, operation: 'transcribe' })).not.toBe(fp0);
    expect(
      buildVisionRetryFingerprint({
        ...base,
        regions: [{ ...base.regions[0]!, orientation: 'horizontal' }],
      }),
    ).not.toBe(fp0);
    expect(
      buildVisionRetryFingerprint({
        ...base,
        regions: [{ ...base.regions[0]!, nw: 0.35 }],
      }),
    ).not.toBe(fp0);
  });

  it('accounts for concurrent in-flight request while stopping queued sheets on HTTP 429', async () => {
    const sheets: VisionOcrRequestSheet[] = [0, 1, 2, 3].map((idx) => ({
      ...SAMPLE_SHEET,
      sheetIndex: idx,
      regionIds: [`r${idx}`],
    }));
    const called: number[] = [];
    const summary = await executeBatchedVisionOcr(
      sheets,
      async (sheet) => {
        called.push(sheet.sheetIndex);
        if (sheet.sheetIndex === 0) {
          // Sheet 0 trips HTTP 429 AFTER sheet 1 is already in-flight
          await new Promise((r) => setTimeout(r, 15));
          const err = new Error('Too many requests (429)') as Error & { code: string; httpStatus: number };
          err.code = 'RATE_LIMITED';
          err.httpStatus = 429;
          throw err;
        }
        // Sheet 1 finishes slightly AFTER 429 trips — its valid result must still be preserved!
        await new Promise((r) => setTimeout(r, 35));
        return {
          sheetIndex: sheet.sheetIndex,
          modelName: 'gemini-test',
          elapsedMs: 35,
          items: [{ regionId: `r${sheet.sheetIndex}`, transcription: `ok-${sheet.sheetIndex}`, orientation: 'vertical', language: 'ja', uncertain: false }],
        };
      },
      { maxConcurrency: 2 },
    );

    expect(called.sort()).toEqual([0, 1]);
    expect(summary.logicalBatchCount).toBe(4);
    expect(summary.apiRequestCount).toBe(2);
    expect(summary.inFlightAtRateLimitCount).toBe(1);
    expect(summary.queuedSkippedCount).toBe(2);
    expect(summary.completedSheetIndices).toEqual([1]);
    expect(summary.failedSheetIndices).toEqual([0]);
    expect(summary.unsentSheetIndices).toEqual([2, 3]);
    expect(summary.succeededItems.map((i) => i.regionId)).toEqual(['r1']);
  });

  it('orders mixed horizontal and vertical multi-row bands transitively RTL', () => {
    const ordered = sortRegionsReadingOrder(
      [
        { regionId: 'bot-left-h', x: 50, y: 420, width: 300, height: 90 },
        { regionId: 'top-left-v', x: 80, y: 40, width: 120, height: 220 },
        { regionId: 'top-right-v', x: 560, y: 50, width: 120, height: 220 },
        { regionId: 'bot-right-h', x: 460, y: 410, width: 300, height: 90 },
      ],
      'rtl-vertical',
    );
    expect(ordered.map((r) => r.regionId)).toEqual([
      'top-right-v',
      'top-left-v',
      'bot-right-h',
      'bot-left-h',
    ]);
  });
});

describe('GeminiVisionOcrProvider security, consent, schema & error handling', () => {
  it('blocks image upload when externalImageConsent is false (even with API key present)', async () => {
    const fetchMock = vi.fn();
    const provider = new GeminiVisionOcrProvider({ fetchImpl: fetchMock });

    await expect(
      provider.recognizeSheet({
        sheet: SAMPLE_SHEET,
        operation: 'transcribe',
        targets: ['vi'],
        model: 'gemini-2.5-flash',
        externalImageConsent: false,
        apiKey: 'AIzaTestSecretKey123456',
      }),
    ).rejects.toMatchObject({ code: 'CONSENT_REQUIRED' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('supports transcribe and transcribe-and-translate with mocked official endpoint and no fabricated confidence', async () => {
    const fetchMock = vi.fn().mockImplementation(async (url: string, init: RequestInit) => {
      expect(url).toBe(
        'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent',
      );
      expect((init.headers as Record<string, string>)['x-goog-api-key']).toBe('AIzaTestKey123456789');
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      items: [
                        {
                          regionId: 'r1',
                          transcription: '人はみな',
                          translationVi: 'Ai cũng vậy',
                          translationEn: 'Everyone',
                          orientation: 'vertical',
                          language: 'ja',
                          uncertain: true,
                          uncertaintyReason: 'Font stylized slightly',
                        },
                      ],
                    }),
                  },
                ],
              },
            },
          ],
          usageMetadata: { promptTokenCount: 258, candidatesTokenCount: 40, totalTokenCount: 298 },
        }),
        { status: 200 },
      );
    });

    const provider = new GeminiVisionOcrProvider({ fetchImpl: fetchMock });
    const res = await provider.recognizeSheet({
      sheet: SAMPLE_SHEET,
      operation: 'transcribe-and-translate',
      targets: ['vi', 'en'],
      model: 'gemini-2.5-flash',
      externalImageConsent: true,
      apiKey: 'AIzaTestKey123456789',
    });

    expect(res.items).toHaveLength(1);
    expect(res.items[0]!.transcription).toBe('人はみな');
    expect(res.items[0]!.translationVi).toBe('Ai cũng vậy');
    expect(res.items[0]!.uncertain).toBe(true);
    expect(res.usage?.totalTokens).toBe(298);
  });

  it('stops immediately on HTTP 429, retries once on HTTP 503, rejects malformed JSON, and redacts API keys', async () => {
    const secret = 'AIzaSuperSecretKey999999';

    // 429 must NOT retry
    const f429 = vi.fn().mockResolvedValue(new Response(`quota ${secret}`, { status: 429 }));
    const p429 = new GeminiVisionOcrProvider({ fetchImpl: f429 });
    await expect(
      p429.recognizeSheet({
        sheet: SAMPLE_SHEET,
        operation: 'transcribe',
        targets: ['vi'],
        model: 'gemini-2.5-flash',
        externalImageConsent: true,
        apiKey: secret,
      }),
    ).rejects.toMatchObject({ code: 'RATE_LIMITED' });
    expect(f429).toHaveBeenCalledTimes(1);

    // 401 must redact key from message
    const f401 = vi.fn().mockResolvedValue(new Response(`bad key ${secret}`, { status: 401 }));
    const p401 = new GeminiVisionOcrProvider({ fetchImpl: f401 });
    try {
      await p401.recognizeSheet({
        sheet: SAMPLE_SHEET,
        operation: 'transcribe',
        targets: ['vi'],
        model: 'gemini-2.5-flash',
        externalImageConsent: true,
        apiKey: secret,
      });
      throw new Error('Expected 401 error');
    } catch (err) {
      expect(String(err)).not.toContain(secret);
    }

    // 503 retries once
    const f503 = vi
      .fn()
      .mockResolvedValueOnce(new Response('busy', { status: 503 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: '{"items":[]}' }] } }],
          }),
          { status: 200 },
        ),
      );
    const p503 = new GeminiVisionOcrProvider({ fetchImpl: f503 });
    const okAfterRetry = await p503.recognizeSheet({
      sheet: SAMPLE_SHEET,
      operation: 'transcribe',
      targets: ['vi'],
      model: 'gemini-2.5-flash',
      externalImageConsent: true,
      apiKey: secret,
    });
    expect(f503).toHaveBeenCalledTimes(2);
    expect(okAfterRetry.items).toEqual([]);

    // Malformed JSON
    const fBad = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({ candidates: [{ content: { parts: [{ text: 'not json' }] } }] }),
        { status: 200 },
      ),
    );
    const pBad = new GeminiVisionOcrProvider({ fetchImpl: fBad });
    await expect(
      pBad.recognizeSheet({
        sheet: SAMPLE_SHEET,
        operation: 'transcribe',
        targets: ['vi'],
        model: 'gemini-2.5-flash',
        externalImageConsent: true,
        apiKey: secret,
      }),
    ).rejects.toMatchObject({ code: 'MALFORMED_RESPONSE' });
  });

  it('restricts VISION_OCR_REGIONS and CANCEL_VISION_OCR strictly to trusted extension pages', () => {
    expect(TRUSTED_ONLY_MESSAGE_TYPES.has('VISION_OCR_REGIONS')).toBe(true);
    expect(TRUSTED_ONLY_MESSAGE_TYPES.has('CANCEL_VISION_OCR')).toBe(true);

    const parsed = RuntimeMessageSchema.safeParse({
      type: 'VISION_OCR_REGIONS',
      operation: 'transcribe',
      sheets: [SAMPLE_SHEET],
    });
    expect(parsed.success).toBe(true);

    const extId = 'abcdefghijklmnopabcdefghijklmnop';
    expect(
      validateTrustedExtensionSender(
        { id: extId, url: `https://evil.example/chrome-extension://${extId}/options.html`, tab: { id: 1 } as chrome.tabs.Tab },
        extId,
      ).trusted,
    ).toBe(false);
    expect(
      validateTrustedExtensionSender(
        { id: extId, url: `chrome-extension://${extId}/options.html`, frameId: 0 },
        extId,
      ).trusted,
    ).toBe(true);
  });

  it('keeps OcrProvenance backward-compatible between Phase 5 Tesseract and Phase 5.2 Gemini Vision', () => {
    const legacy = OcrProvenanceSchema.parse({
      engine: 'tesseract.js',
      engineVersion: '7.0.0',
      model: 'jpn_vert',
      orientation: 'vertical',
      confidence: 88.5,
      rawText: '夜行',
      corrected: false,
      preprocessed: true,
      capturedAt: '2026-12-29T00:00:00.000Z',
      sourceType: 'manga-studio',
    });
    expect(legacy.confidence).toBe(88.5);

    const vision = OcrProvenanceSchema.parse({
      engine: 'gemini-vision',
      engineVersion: 'v1beta',
      model: 'gemini-2.5-flash',
      orientation: 'vertical',
      confidence: null,
      uncertain: true,
      uncertaintyReason: 'Partially obscured speech bubble',
      detectedLanguage: 'ja',
      batched: true,
      rawText: '人はみな',
      corrected: false,
      preprocessed: false,
      capturedAt: '2026-12-29T07:00:00.000Z',
      sourceType: 'screenshot',
    });
    expect(vision.confidence).toBeNull();
    expect(vision.uncertain).toBe(true);
  });
});
