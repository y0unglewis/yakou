import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

// Reproducible translation orchestrator benchmark.
// Clearly separates mocked cache/dedup harness metrics from real Gemini execution.
// Real Gemini smoke requires env var YAKOU_TEST_GEMINI_API_KEY (never printed/logged).

const BENCH_PATH = path.resolve('data/benchmarks/translation-benchmark-30.json');
const benchmark = JSON.parse(fs.readFileSync(BENCH_PATH, 'utf8'));
const examples = benchmark.examples;

const {
  GeminiProvider,
  TranslationOrchestrator,
  TranslationProviderRegistry,
  estimateTokens,
} = await import('../packages/translation-engine/dist/index.js');

const categories = {};
let totalEstimatedInputTokens = 0;
for (const ex of examples) {
  categories[ex.category] = (categories[ex.category] ?? 0) + 1;
  totalEstimatedInputTokens += estimateTokens(ex.ja);
}

// 1. Local mocked orchestrator harness (measures cache & dedup mechanics ONLY — not translation quality!)
const mockBuiltIn = {
  id: 'chrome-built-in-translator',
  checkAvailability: async () => ({ providerId: 'chrome-built-in-translator', status: 'available' }),
  translate: async (req) => ({
    providerId: 'chrome-built-in-translator',
    mode: 'built-in',
    operation: 'translate',
    modelName: 'mock-harness',
    translationVi: `[mock-vi] ${req.text}`,
    translationEn: `[mock-en] ${req.text}`,
    cached: false,
    fallbackUsed: false,
    elapsedMs: 1,
    usage: {
      estimatedInputTokens: estimateTokens(req.text),
      estimatedOutputTokens: estimateTokens(req.text) * 2,
    },
    aiGenerated: true,
  }),
};

const harnessSettings = {
  mode: 'built-in',
  targets: ['vi', 'en'],
  geminiModel: '',
  externalAiConsent: false,
  allowContextTransmission: false,
  hybridFallbackToBuiltIn: true,
  cacheEnabled: true,
  quota: {
    maxRequestsPerDay: 200,
    maxCharactersPerRequest: 600,
    maxOutputTokens: 1024,
    maxConcurrent: 4,
    cooldownMs: 0,
  },
  cachePolicy: { enabled: true, ttlDays: 7, maxEntries: 200 },
};

const harnessRegistry = new TranslationProviderRegistry().register(mockBuiltIn);
const harness = new TranslationOrchestrator({ registry: harnessRegistry });

const tCold0 = performance.now();
for (const ex of examples) {
  await harness.execute(
    { text: ex.ja, sourceLanguage: 'ja', targets: ['vi', 'en'], operation: 'translate', userConsentedToExternalTransfer: false },
    harnessSettings,
  );
}
const coldHarnessMs = Number((performance.now() - tCold0).toFixed(2));

const tWarm0 = performance.now();
for (const ex of examples) {
  await harness.execute(
    { text: ex.ja, sourceLanguage: 'ja', targets: ['vi', 'en'], operation: 'translate', userConsentedToExternalTransfer: false },
    harnessSettings,
  );
}
const warmHarnessMs = Number((performance.now() - tWarm0).toFixed(2));
const harnessUsage = await harness.getUsageSnapshot();

// 2. Optional REAL Gemini smoke test (only when YAKOU_TEST_GEMINI_API_KEY is explicitly configured)
const envKey = process.env.YAKOU_TEST_GEMINI_API_KEY?.trim();
let realGemini = {
  executed: false,
  reason: 'Skipped: YAKOU_TEST_GEMINI_API_KEY environment variable not set.',
};

if (envKey) {
  const provider = new GeminiProvider({ getApiKey: async () => envKey });
  const models = await provider.listModels(envKey);
  const chosenModel = process.env.YAKOU_TEST_GEMINI_MODEL?.trim() || models[0]?.id;
  if (!chosenModel) {
    realGemini = { executed: false, reason: 'No generateContent-capable models returned by API.' };
  } else {
    const sample = examples.slice(0, 3);
    const results = [];
    for (const ex of sample) {
      const res = await provider.translate(
        {
          text: ex.ja,
          sourceLanguage: 'ja',
          targets: ['vi', 'en'],
          operation: 'translate',
          model: chosenModel,
          userConsentedToExternalTransfer: true,
        },
        { apiKey: envKey },
      );
      results.push({
        id: ex.id,
        elapsedMs: res.elapsedMs,
        usage: res.usage,
      });
    }
    realGemini = {
      executed: true,
      model: chosenModel,
      samplesTested: results.length,
      results,
    };
  }
}

console.log(
  JSON.stringify(
    {
      benchmarkExamples: examples.length,
      categories,
      totalEstimatedInputTokens,
      mockHarnessCacheCheck: {
        note: 'MOCKED provider for orchestrator cache/dedup verification only — NOT a quality score.',
        coldPassMs: coldHarnessMs,
        warmCachePassMs: warmHarnessMs,
        usage: harnessUsage,
      },
      realChromeBuiltIn: {
        note: 'Node.js does not expose Chrome Translator API; see Playwright tests/e2e/translation.spec.ts for real browser probe.',
      },
      realGemini,
    },
    null,
    2,
  ),
);
