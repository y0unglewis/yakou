import type {
  OcrAssetManifest,
  OcrLanguageModel,
  OcrOrientation,
  OcrPsm,
} from '@yakou/shared-types';
import { OcrAssetManifestSchema } from '@yakou/shared-types';
import { cleanJapaneseOcrText } from './text-cleanup.js';
import { analyzeOrientationHeuristic, type RawRgbaImage } from './preprocess.js';

export type OcrStage =
  | 'idle'
  | 'loading-manifest'
  | 'verifying-assets'
  | 'initializing-worker'
  | 'loading-language'
  | 'recognizing'
  | 'completed'
  | 'cancelled'
  | 'error';

export interface OcrProgressEvent {
  stage: OcrStage;
  progress: number; // 0..1
  status: string;
  model?: OcrLanguageModel;
}

export interface OcrRecognizeResult {
  rawText: string;
  text: string;
  confidence: number; // 0..100
  model: OcrLanguageModel;
  orientation: OcrOrientation;
  elapsedMs: number;
  engineVersion: string;
  autoEvaluatedBoth?: boolean;
  workerReused?: boolean;
  psm?: string;
}

export interface OcrAssetConfig {
  /** Base URL/path where bundled `/ocr/` assets live (e.g. `/ocr` or `chrome-extension://<id>/ocr`). */
  assetBaseUrl: string;
  /** Optional explicit SHA-256 verification before booting worker/model (defaults to true in browser). */
  verifyIntegrity?: boolean;
  /** Optional custom fetch implementation for tests or Node environments. */
  fetchFn?: typeof fetch;
}

export interface OcrWorkerLike {
  recognize(
    image: unknown,
    options?: Record<string, unknown>,
  ): Promise<{ data: { text: string; confidence: number } }>;
  setParameters?(params: Record<string, string | number>): Promise<unknown>;
  terminate(): Promise<unknown>;
}

export type OcrWorkerFactory = (args: {
  model: OcrLanguageModel;
  workerPath: string;
  corePath: string;
  langPath: string;
  onLogger?: (msg: { status: string; progress: number }) => void;
}) => Promise<OcrWorkerLike>;

export class OcrEngineError extends Error {
  constructor(
    public readonly code:
      | 'CANCELLED'
      | 'MANIFEST_LOAD_FAILED'
      | 'INTEGRITY_CHECK_FAILED'
      | 'WORKER_INIT_FAILED'
      | 'RECOGNITION_FAILED'
      | 'BUSY',
    message: string,
    public override readonly cause?: unknown,
  ) {
    super(message);
    this.name = 'OcrEngineError';
  }
}

export interface RecognizeOptions {
  orientation: OcrOrientation;
  /** Optional Tesseract Page Segmentation Mode override ('auto' | '5' | '6' | '11'). */
  psm?: OcrPsm;
  /** Optional raw RGBA image for heuristic orientation detection in `auto` mode. */
  rawImageForHeuristic?: RawRgbaImage;
  /** AbortSignal for cancellation (terminates running worker safely). */
  signal?: AbortSignal;
  /** Optional progress callback. */
  onProgress?: (event: OcrProgressEvent) => void;
}

export const TESSERACT_ENGINE_VERSION = '7.0.0';

async function sha256Hex(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const arr = new Uint8Array(digest);
  let out = '';
  for (let i = 0; i < arr.length; i += 1) {
    out += arr[i]!.toString(16).padStart(2, '0');
  }
  return out;
}

function joinBaseUrl(base: string, rel: string): string {
  const cleanBase = base.replace(/\/+$/, '');
  const cleanRel = rel.replace(/^\/+/, '');
  return `${cleanBase}/${cleanRel}`;
}

async function defaultCreateWorker(args: {
  model: OcrLanguageModel;
  workerPath: string;
  corePath: string;
  langPath: string;
  onLogger?: (msg: { status: string; progress: number }) => void;
}): Promise<OcrWorkerLike> {
  const tesseract = await import('tesseract.js');
  // Never pass CDN URLs — workerPath, corePath, langPath are strictly local bundled paths.
  // workerBlobURL: false avoids CSP blob-worker restrictions in MV3 extension pages.
  const worker = await tesseract.createWorker(args.model, 1, {
    workerPath: args.workerPath,
    corePath: args.corePath,
    langPath: args.langPath,
    gzip: true,
    workerBlobURL: false,
    logger: (m: { status?: string; progress?: number }) => {
      if (args.onLogger && typeof m.status === 'string') {
        args.onLogger({
          status: m.status,
          progress: typeof m.progress === 'number' ? m.progress : 0,
        });
      }
    },
  });
  return worker as unknown as OcrWorkerLike;
}

/**
 * Local-only Tesseract.js OCR provider.
 * - Keeps AT MOST 1 active worker in memory to bound RAM usage on desktop and tablets.
 * - Loads executable worker, WASM core, and language models ONLY from local bundled assets.
 * - Supports SHA-256 integrity verification via `ocr-manifest.json`.
 * - Supports AbortSignal cancellation (terminating the worker cleanly on cancel).
 */
export class TesseractOcrProvider {
  private readonly assetConfig: OcrAssetConfig;
  private readonly workerFactory: OcrWorkerFactory;
  private activeWorker: OcrWorkerLike | null = null;
  private activeModel: OcrLanguageModel | null = null;
  private manifest: OcrAssetManifest | null = null;
  private verifiedModels = new Set<OcrLanguageModel>();
  private inFlight = false;
  private activeLogger: ((msg: { status: string; progress: number }) => void) | null = null;

  constructor(assetConfig: OcrAssetConfig, workerFactory?: OcrWorkerFactory) {
    this.assetConfig = assetConfig;
    this.workerFactory = workerFactory ?? defaultCreateWorker;
  }

  public getActiveModel(): OcrLanguageModel | null {
    return this.activeModel;
  }

  public isBusy(): boolean {
    return this.inFlight;
  }

  public async loadManifest(onProgress?: (event: OcrProgressEvent) => void): Promise<OcrAssetManifest> {
    if (this.manifest) return this.manifest;
    onProgress?.({
      stage: 'loading-manifest',
      progress: 0.05,
      status: 'Loading local OCR asset manifest...',
    });

    const fetchFn = this.assetConfig.fetchFn ?? fetch;
    const manifestUrl = joinBaseUrl(this.assetConfig.assetBaseUrl, 'ocr-manifest.json');
    let res: Response;
    try {
      res = await fetchFn(manifestUrl, { cache: 'force-cache' });
    } catch (err) {
      throw new OcrEngineError(
        'MANIFEST_LOAD_FAILED',
        `Failed to fetch local OCR manifest at ${manifestUrl}`,
        err,
      );
    }

    if (!res.ok) {
      throw new OcrEngineError(
        'MANIFEST_LOAD_FAILED',
        `OCR manifest HTTP ${res.status} at ${manifestUrl}`,
      );
    }

    let parsed: OcrAssetManifest;
    try {
      const json: unknown = await res.json();
      parsed = OcrAssetManifestSchema.parse(json);
    } catch (err) {
      throw new OcrEngineError('MANIFEST_LOAD_FAILED', 'Invalid OCR manifest format.', err);
    }

    this.manifest = parsed;
    return parsed;
  }

  private async verifyModelIntegrity(
    model: OcrLanguageModel,
    manifest: OcrAssetManifest,
    onProgress?: (event: OcrProgressEvent) => void,
  ): Promise<void> {
    if (this.assetConfig.verifyIntegrity === false) return;
    if (this.verifiedModels.has(model)) return;
    if (typeof crypto === 'undefined' || !crypto.subtle) return;

    const targetRel = `lang/${model}.traineddata.gz`;
    const fileEntry = manifest.files.find((f) => f.path === targetRel);
    if (!fileEntry) {
      throw new OcrEngineError(
        'INTEGRITY_CHECK_FAILED',
        `Model ${targetRel} is missing from ocr-manifest.json.`,
      );
    }

    onProgress?.({
      stage: 'verifying-assets',
      progress: 0.12,
      status: `Verifying ${model} model integrity...`,
      model,
    });

    const fetchFn = this.assetConfig.fetchFn ?? fetch;
    const url = joinBaseUrl(this.assetConfig.assetBaseUrl, fileEntry.path);
    const res = await fetchFn(url, { cache: 'force-cache' });
    if (!res.ok) {
      throw new OcrEngineError(
        'MANIFEST_LOAD_FAILED',
        `Unable to load local OCR model ${url} (HTTP ${res.status}).`,
      );
    }
    const buf = await res.arrayBuffer();
    const digest = await sha256Hex(buf);
    if (digest !== fileEntry.sha256) {
      throw new OcrEngineError(
        'INTEGRITY_CHECK_FAILED',
        `SHA-256 mismatch for ${fileEntry.path}. Refusing to initialize tampered asset.`,
      );
    }
    this.verifiedModels.add(model);
  }

  private async ensureWorker(
    model: OcrLanguageModel,
    psmOverride: OcrPsm | undefined,
    signal?: AbortSignal,
    onProgress?: (event: OcrProgressEvent) => void,
  ): Promise<{ worker: OcrWorkerLike; reused: boolean; appliedPsm: string }> {
    if (signal?.aborted) {
      throw new OcrEngineError('CANCELLED', 'OCR cancelled before initialization.');
    }

    const manifest = await this.loadManifest(onProgress);
    await this.verifyModelIntegrity(model, manifest, onProgress);

    if (signal?.aborted) {
      throw new OcrEngineError('CANCELLED', 'OCR cancelled during asset verification.');
    }

    const appliedPsm =
      psmOverride && psmOverride !== 'auto'
        ? psmOverride
        : model === 'jpn_vert'
          ? '5'
          : '6';

    if (this.activeWorker && this.activeModel === model) {
      if (typeof this.activeWorker.setParameters === 'function') {
        try {
          await this.activeWorker.setParameters({
            tessedit_pageseg_mode: appliedPsm,
            preserve_interword_spaces: '0',
          });
        } catch {
          // Non-fatal if mocked worker ignores parameters
        }
      }
      return { worker: this.activeWorker, reused: true, appliedPsm };
    }

    // Bound memory: terminate any previous model worker before starting a new one.
    await this.terminate();

    onProgress?.({
      stage: 'initializing-worker',
      progress: 0.25,
      status: `Initializing local OCR worker (${model})...`,
      model,
    });

    const workerPath = joinBaseUrl(this.assetConfig.assetBaseUrl, manifest.workerPath);
    const corePath = joinBaseUrl(this.assetConfig.assetBaseUrl, manifest.coreDir);
    const langPath = joinBaseUrl(this.assetConfig.assetBaseUrl, manifest.langDir);

    let worker: OcrWorkerLike;
    try {
      worker = await this.workerFactory({
        model,
        workerPath,
        corePath,
        langPath,
        onLogger: (msg) => {
          this.activeLogger?.(msg);
        },
      });
    } catch (err) {
      throw new OcrEngineError(
        'WORKER_INIT_FAILED',
        `Failed to initialize Tesseract worker for ${model}.`,
        err,
      );
    }

    if (signal?.aborted) {
      await worker.terminate().catch(() => {});
      throw new OcrEngineError('CANCELLED', 'OCR cancelled during worker initialization.');
    }

    // Set appropriate Page Segmentation Mode (PSM) for Japanese horizontal vs vertical blocks.
    if (typeof worker.setParameters === 'function') {
      try {
        await worker.setParameters({
          tessedit_pageseg_mode: appliedPsm,
          preserve_interword_spaces: '0',
        });
      } catch {
        // Non-fatal if mocked worker or core rejects parameter override
      }
    }

    this.activeWorker = worker;
    this.activeModel = model;
    return { worker, reused: false, appliedPsm };
  }

  private async runSinglePass(
    image: unknown,
    model: OcrLanguageModel,
    psmOverride: OcrPsm | undefined,
    signal?: AbortSignal,
    onProgress?: (event: OcrProgressEvent) => void,
    progressOffset = 0,
    progressSpan = 1,
  ): Promise<{
    rawText: string;
    text: string;
    confidence: number;
    model: OcrLanguageModel;
    workerReused: boolean;
    psm: string;
  }> {
    this.activeLogger = (msg) => {
      const stage: OcrStage = msg.status.includes('recognizing')
        ? 'recognizing'
        : msg.status.includes('language')
          ? 'loading-language'
          : 'initializing-worker';
      onProgress?.({
        stage,
        progress: Math.min(0.99, progressOffset + msg.progress * progressSpan),
        status: msg.status,
        model,
      });
    };

    const { worker, reused, appliedPsm } = await this.ensureWorker(
      model,
      psmOverride,
      signal,
      onProgress,
    );

    let abortHandler: (() => void) | null = null;
    const abortPromise = new Promise<never>((_, reject) => {
      if (!signal) return;
      if (signal.aborted) {
        reject(new OcrEngineError('CANCELLED', 'OCR cancelled.'));
        return;
      }
      abortHandler = () => {
        void this.terminate();
        reject(new OcrEngineError('CANCELLED', 'OCR cancelled by user.'));
      };
      signal.addEventListener('abort', abortHandler, { once: true });
    });

    try {
      onProgress?.({
        stage: 'recognizing',
        progress: progressOffset + 0.35 * progressSpan,
        status: `Recognizing Japanese text (${model}, PSM ${appliedPsm})...`,
        model,
      });

      const result = await Promise.race([worker.recognize(image), abortPromise]);
      const rawText = result.data.text ?? '';
      const confidence = Math.max(0, Math.min(100, Number(result.data.confidence ?? 0)));
      return {
        rawText,
        text: cleanJapaneseOcrText(rawText),
        confidence,
        model,
        workerReused: reused,
        psm: appliedPsm,
      };
    } catch (err) {
      if (err instanceof OcrEngineError) throw err;
      if (signal?.aborted) {
        throw new OcrEngineError('CANCELLED', 'OCR cancelled by user.');
      }
      throw new OcrEngineError('RECOGNITION_FAILED', 'Local OCR recognition failed.', err);
    } finally {
      this.activeLogger = null;
      if (signal && abortHandler) {
        signal.removeEventListener('abort', abortHandler);
      }
    }
  }

  public async recognize(image: unknown, options: RecognizeOptions): Promise<OcrRecognizeResult> {
    if (this.inFlight) {
      throw new OcrEngineError('BUSY', 'Another OCR recognition task is currently running.');
    }
    this.inFlight = true;
    const started = performance.now();

    try {
      const { orientation, psm, rawImageForHeuristic, signal, onProgress } = options;

      if (orientation !== 'auto') {
        const model: OcrLanguageModel = orientation === 'vertical' ? 'jpn_vert' : 'jpn';
        const pass = await this.runSinglePass(image, model, psm, signal, onProgress, 0, 1);
        const elapsedMs = performance.now() - started;
        onProgress?.({ stage: 'completed', progress: 1, status: 'Completed', model });
        return {
          ...pass,
          orientation,
          elapsedMs,
          engineVersion: this.manifest?.engineVersion ?? TESSERACT_ENGINE_VERSION,
        };
      }

      // Validated Auto mode: heuristic picks primary model first; if confidence < 68 or empty text,
      // tries the alternate orientation and keeps the higher-scoring result.
      const primaryModel: OcrLanguageModel = rawImageForHeuristic
        ? analyzeOrientationHeuristic(rawImageForHeuristic)
        : 'jpn';
      const first = await this.runSinglePass(image, primaryModel, psm, signal, onProgress, 0, 0.55);

      const firstScore = first.text.length > 0 ? first.confidence : 0;
      if (firstScore >= 68 && first.text.length >= 2) {
        const elapsedMs = performance.now() - started;
        onProgress?.({ stage: 'completed', progress: 1, status: 'Completed', model: primaryModel });
        return {
          ...first,
          orientation: 'auto',
          elapsedMs,
          engineVersion: this.manifest?.engineVersion ?? TESSERACT_ENGINE_VERSION,
          autoEvaluatedBoth: false,
        };
      }

      const fallbackModel: OcrLanguageModel = primaryModel === 'jpn' ? 'jpn_vert' : 'jpn';
      const second = await this.runSinglePass(image, fallbackModel, psm, signal, onProgress, 0.55, 0.45);
      const secondScore = second.text.length > 0 ? second.confidence : 0;
      const chosen = secondScore > firstScore + 2 ? second : first;

      const elapsedMs = performance.now() - started;
      onProgress?.({ stage: 'completed', progress: 1, status: 'Completed', model: chosen.model });
      return {
        ...chosen,
        orientation: 'auto',
        elapsedMs,
        engineVersion: this.manifest?.engineVersion ?? TESSERACT_ENGINE_VERSION,
        autoEvaluatedBoth: true,
      };
    } catch (err) {
      if (err instanceof OcrEngineError && err.code === 'CANCELLED') {
        options.onProgress?.({ stage: 'cancelled', progress: 0, status: 'Cancelled' });
      } else {
        options.onProgress?.({
          stage: 'error',
          progress: 0,
          status: err instanceof Error ? err.message : 'OCR error',
        });
      }
      throw err;
    } finally {
      this.inFlight = false;
    }
  }

  public async terminate(): Promise<void> {
    const worker = this.activeWorker;
    this.activeWorker = null;
    this.activeModel = null;
    this.activeLogger = null;
    if (worker) {
      await worker.terminate().catch(() => {});
    }
  }
}
