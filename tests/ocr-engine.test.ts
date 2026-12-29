import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  analyzeOrientationHeuristic,
  clampUpscaleFactor,
  cleanJapaneseOcrText,
  computeCer,
  detectImageMime,
  isPredominantlyDarkBackground,
  mapViewportRectToBitmap,
  OCR_PRESETS,
  OcrEngineError,
  OcrImageValidationError,
  preprocessRgbaPixels,
  RETRY_PRESET_STEPS,
  rotateNormalizedRect,
  TesseractOcrProvider,
  validateImageBuffer,
  type OcrWorkerFactory,
} from '@yakou/ocr-engine';

function makePngBytes(width: number, height: number): Uint8Array {
  const b = new Uint8Array(24);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const view = new DataView(b.buffer);
  view.setUint32(8, 13, false);
  b.set([0x49, 0x48, 0x44, 0x52], 12); // IHDR
  view.setUint32(16, width, false);
  view.setUint32(20, height, false);
  return b;
}

function makeFakeManifest() {
  return {
    schemaVersion: 1 as const,
    generatedAt: '2026-12-29T00:00:00.000Z',
    engine: 'tesseract.js',
    engineVersion: '7.0.0',
    coreVersion: '7.0.0',
    workerPath: 'worker.min.js',
    coreDir: 'core',
    langDir: 'lang',
    files: [
      {
        path: 'lang/jpn.traineddata.gz',
        sha256: 'a'.repeat(64),
        bytes: 100,
        license: 'MIT',
        source: 'test',
      },
      {
        path: 'lang/jpn_vert.traineddata.gz',
        sha256: 'b'.repeat(64),
        bytes: 100,
        license: 'MIT',
        source: 'test',
      },
    ],
  };
}

describe('OCR image validation & coordinate mapping', () => {
  it('validates PNG magic bytes and extracts dimensions before decode', () => {
    const png = makePngBytes(800, 600);
    expect(detectImageMime(png)).toBe('image/png');
    const info = validateImageBuffer(png);
    expect(info.mimeType).toBe('image/png');
    expect(info.width).toBe(800);
    expect(info.height).toBe(600);
    expect(info.pixels).toBe(480_000);
  });

  it('rejects non-image payloads masquerading as images', () => {
    const fake = new TextEncoder().encode('<script>alert(1)</script>');
    expect(() => validateImageBuffer(fake)).toThrow(OcrImageValidationError);
  });

  it('rejects oversized pixel counts before decoding', () => {
    const hugePng = makePngBytes(9000, 9000);
    expect(() => validateImageBuffer(hugePng)).toThrow(/pixel/i);
  });

  it('rejects oversized file byte length', () => {
    const png = makePngBytes(100, 100);
    expect(() => validateImageBuffer(png, { maxBytes: 10 })).toThrow(/size/i);
  });

  it('maps CSS viewport crop rectangle cleanly across DPR and browser zoom', () => {
    const rect = mapViewportRectToBitmap(
      {
        x: 100,
        y: 50,
        width: 200,
        height: 80,
        viewportWidth: 1000,
        viewportHeight: 500,
        devicePixelRatio: 2,
      },
      2000,
      1000,
    );
    expect(rect).toEqual({ x: 200, y: 100, width: 400, height: 160 });

    const clamped = mapViewportRectToBitmap(
      { x: 950, y: 480, width: 200, height: 100, viewportWidth: 1000, viewportHeight: 500 },
      1000,
      500,
    );
    expect(clamped.x + clamped.width).toBeLessThanOrEqual(1000);
    expect(clamped.y + clamped.height).toBeLessThanOrEqual(500);
  });
});

describe('OCR preprocessing & text cleanup', () => {
  it('inverts dark-background pixels without mutating source buffer', () => {
    const src = new Uint8ClampedArray([10, 10, 10, 255, 250, 250, 250, 255]);
    const copy = new Uint8ClampedArray(src);
    const out = preprocessRgbaPixels(
      { data: src, width: 2, height: 1 },
      { grayscale: true, contrast: 1, threshold: null, invert: true },
    );
    expect(src).toEqual(copy);
    expect(out.data[0]).toBe(245);
    expect(out.data[4]).toBe(5);
    expect(isPredominantlyDarkBackground({ data: new Uint8ClampedArray(400).fill(20), width: 10, height: 10 })).toBe(true);
  });

  it('bounds upscale factor to prevent memory exhaustion', () => {
    expect(clampUpscaleFactor(3000, 3000, 2)).toBeLessThan(1.4);
    expect(clampUpscaleFactor(200, 80, 2)).toBe(2);
  });

  it('detects vertical orientation for tall text blocks', () => {
    const tall = { data: new Uint8ClampedArray(40 * 160 * 4).fill(255), width: 40, height: 160 };
    expect(analyzeOrientationHeuristic(tall)).toBe('jpn_vert');
    const wide = { data: new Uint8ClampedArray(200 * 40 * 4).fill(255), width: 200, height: 40 };
    expect(analyzeOrientationHeuristic(wide)).toBe('jpn');
  });

  it('cleans Tesseract inter-CJK spacing artifacts and computes CER', () => {
    expect(cleanJapaneseOcrText('日 本 語 を 勉 強 す る 。\n\n  元 気 で す  ')).toBe(
      '日本語を勉強する。\n元気です',
    );
    expect(computeCer('今日は静かな夜です。', '今日は静かな夜です。')).toBe(0);
    expect(computeCer('今日は', '今日わ')).toBeCloseTo(1 / 3, 2);
  });

  it('supports adaptive thresholding, 3x3 median denoise, and manga presets without mutating source', () => {
    expect(OCR_PRESETS['manga-vertical'].orientation).toBe('vertical');
    expect(OCR_PRESETS['manga-vertical'].config.padding).toBeGreaterThanOrEqual(16);
    expect(RETRY_PRESET_STEPS.length).toBeGreaterThanOrEqual(3);

    const w = 12;
    const h = 12;
    const buf = new Uint8ClampedArray(w * h * 4).fill(230);
    // Single isolated black halftone speckle surrounded by light background
    const speckIdx = (5 * w + 5) * 4;
    buf[speckIdx] = 0;
    buf[speckIdx + 1] = 0;
    buf[speckIdx + 2] = 0;
    const copy = new Uint8ClampedArray(buf);

    const out = preprocessRgbaPixels(
      { data: buf, width: w, height: h },
      { grayscale: true, contrast: 1.25, threshold: null, invert: false, denoise: true, adaptiveThreshold: true },
    );
    expect(buf).toEqual(copy);
    // Median denoise removes the 1px speckle; adaptive threshold turns light bg pure white (255)
    expect(out.data[speckIdx]).toBe(255);
  });

  it('rotates normalized crop rectangles accurately across 0/90/180/270 degrees', () => {
    const r = { nx: 0.1, ny: 0.2, nw: 0.3, nh: 0.4 };
    const r90 = rotateNormalizedRect(r, 90);
    expect(r90.nx).toBeCloseTo(0.4, 5);
    expect(r90.ny).toBeCloseTo(0.1, 5);
    expect(r90.nw).toBeCloseTo(0.4, 5);
    expect(r90.nh).toBeCloseTo(0.3, 5);
    // Four 90-degree clockwise rotations must return the original rectangle
    const back = rotateNormalizedRect(
      rotateNormalizedRect(rotateNormalizedRect(r90, 90), 90),
      90,
    );
    expect(back.nx).toBeCloseTo(r.nx, 5);
    expect(back.ny).toBeCloseTo(r.ny, 5);
    expect(back.nw).toBeCloseTo(r.nw, 5);
    expect(back.nh).toBeCloseTo(r.nh, 5);
  });
});

describe('TesseractOcrProvider lifecycle, integrity & cancellation (mocked worker)', () => {
  it('initializes lazily, enforces single active worker, and terminates previous model on switch', async () => {
    const terminateA = vi.fn().mockResolvedValue(undefined);
    const terminateB = vi.fn().mockResolvedValue(undefined);
    const createdModels: string[] = [];

    const factory: OcrWorkerFactory = async ({ model }) => {
      createdModels.push(model);
      return {
        recognize: async () => ({
          data: { text: model === 'jpn_vert' ? '夜行' : '日本語', confidence: 91 },
        }),
        terminate: model === 'jpn' ? terminateA : terminateB,
      };
    };

    const provider = new TesseractOcrProvider(
      {
        assetBaseUrl: 'http://localhost/ocr',
        verifyIntegrity: false,
        fetchFn: async () => new Response(JSON.stringify(makeFakeManifest()), { status: 200 }),
      },
      factory,
    );

    const r1 = await provider.recognize(new Uint8Array(), { orientation: 'horizontal' });
    expect(r1.text).toBe('日本語');
    expect(r1.model).toBe('jpn');
    expect(provider.getActiveModel()).toBe('jpn');

    const r2 = await provider.recognize(new Uint8Array(), { orientation: 'vertical' });
    expect(r2.text).toBe('夜行');
    expect(r2.model).toBe('jpn_vert');
    expect(terminateA).toHaveBeenCalledTimes(1);
    expect(createdModels).toEqual(['jpn', 'jpn_vert']);

    await provider.terminate();
    expect(terminateB).toHaveBeenCalledTimes(1);
  });

  it('rejects recognition when manifest cannot be loaded', async () => {
    const provider = new TesseractOcrProvider({
      assetBaseUrl: 'http://localhost/ocr',
      verifyIntegrity: false,
      fetchFn: async () => new Response('Not found', { status: 404 }),
    });
    await expect(
      provider.recognize(new Uint8Array(), { orientation: 'horizontal' }),
    ).rejects.toThrow(OcrEngineError);
  });

  it('cancels in-flight recognition cleanly and terminates worker', async () => {
    const terminate = vi.fn().mockResolvedValue(undefined);
    const controller = new AbortController();
    const provider = new TesseractOcrProvider(
      {
        assetBaseUrl: 'http://localhost/ocr',
        verifyIntegrity: false,
        fetchFn: async () => new Response(JSON.stringify(makeFakeManifest()), { status: 200 }),
      },
      async () => ({
        recognize: async () =>
          new Promise(() => {
            setTimeout(() => controller.abort(), 15);
          }),
        terminate,
      }),
    );

    await expect(
      provider.recognize(new Uint8Array(), {
        orientation: 'horizontal',
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(terminate).toHaveBeenCalled();
  });

  it('fails integrity check when model SHA-256 does not match manifest', async () => {
    const provider = new TesseractOcrProvider({
      assetBaseUrl: 'http://localhost/ocr',
      verifyIntegrity: true,
      fetchFn: async (input) => {
        const url = String(input);
        if (url.endsWith('ocr-manifest.json')) {
          return new Response(JSON.stringify(makeFakeManifest()), { status: 200 });
        }
        return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 });
      },
    });
    await expect(
      provider.recognize(new Uint8Array(), { orientation: 'horizontal' }),
    ).rejects.toMatchObject({ code: 'INTEGRITY_CHECK_FAILED' });
  });
});

describe('Real local Tesseract.js Japanese recognition (Node)', () => {
  const fixtureDir = path.resolve(process.cwd(), 'tests/fixtures/ocr-benchmark');
  const langDir = path.resolve(process.cwd(), 'apps/web/public/ocr/lang');

  it('recognizes real synthetic horizontal and vertical Japanese PNG fixtures', async () => {
    const horizPath = path.join(fixtureDir, 'h-01.raw.png');
    const vertPath = path.join(fixtureDir, 'v-01.raw.png');
    expect(fs.existsSync(horizPath)).toBe(true);
    expect(fs.existsSync(vertPath)).toBe(true);

    const { createRequire } = await import('node:module');
    const req = createRequire(import.meta.url);
    const tesseract = req(
      path.resolve(process.cwd(), 'packages/ocr-engine/node_modules/tesseract.js/src/index.js'),
    ) as {
      createWorker: (
        lang: string,
        oem: number,
        opts: Record<string, unknown>,
      ) => Promise<{
        setParameters: (p: Record<string, string>) => Promise<unknown>;
        recognize: (img: Buffer) => Promise<{ data: { text: string; confidence: number } }>;
        terminate: () => Promise<unknown>;
      }>;
    };
    const horizWorker = await tesseract.createWorker('jpn', 1, {
      langPath: langDir,
      gzip: true,
      cacheMethod: 'none',
    });
    try {
      await horizWorker.setParameters({ tessedit_pageseg_mode: '6', preserve_interword_spaces: '0' });
      const resH = await horizWorker.recognize(fs.readFileSync(horizPath));
      const textH = cleanJapaneseOcrText(resH.data.text);
      expect(computeCer('今日は静かな夜ですね。', textH)).toBeLessThanOrEqual(0.25);
    } finally {
      await horizWorker.terminate();
    }

    const vertWorker = await tesseract.createWorker('jpn_vert', 1, {
      langPath: langDir,
      gzip: true,
      cacheMethod: 'none',
    });
    try {
      await vertWorker.setParameters({ tessedit_pageseg_mode: '5', preserve_interword_spaces: '0' });
      const resV = await vertWorker.recognize(fs.readFileSync(vertPath));
      const textV = cleanJapaneseOcrText(resV.data.text);
      expect(computeCer('夜の駅で友達を待つ。', textV)).toBeLessThanOrEqual(0.35);
    } finally {
      await vertWorker.terminate();
    }
  }, 60_000);
});
