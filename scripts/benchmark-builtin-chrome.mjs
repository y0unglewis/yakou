import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { chromium } from '@playwright/test';

/**
 * Real Chrome Built-in Translator smoke & 32-sentence benchmark runner.
 * Runs against branded Google Chrome Stable (no experimental flags!).
 * Clearly distinct from mocked Vitest unit tests and Chromium-for-Testing E2E tests.
 */

const BENCH_PATH = path.resolve('data/benchmarks/translation-benchmark-30.json');
const benchmark = JSON.parse(fs.readFileSync(BENCH_PATH, 'utf8'));
const examples = benchmark.examples;

const CHROME_PATH =
  process.env.REAL_CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

function percentile(values, p) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(2));
}

function summarizeLatencies(values) {
  if (values.length === 0) return { mean: 0, p50: 0, p95: 0, min: 0, max: 0 };
  const sum = values.reduce((acc, v) => acc + v, 0);
  return {
    mean: Number((sum / values.length).toFixed(2)),
    p50: percentile(values, 50),
    p95: percentile(values, 95),
    min: Number(Math.min(...values).toFixed(2)),
    max: Number(Math.max(...values).toFixed(2)),
  };
}

async function main() {
  if (!fs.existsSync(CHROME_PATH)) {
    console.log(
      JSON.stringify(
        { executed: false, blocker: `Real Chrome executable not found at ${CHROME_PATH}` },
        null,
        2,
      ),
    );
    return;
  }

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yakou-builtin-bench-'));
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><html lang="ja"><body><button id="run-bench">Run Benchmark</button></body></html>');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();

  let ctx;
  try {
    ctx = await chromium.launchPersistentContext(userDataDir, {
      executablePath: CHROME_PATH,
      headless: false,
      ignoreDefaultArgs: [
        '--disable-component-update',
        '--disable-background-networking',
        '--disable-default-apps',
      ],
      args: ['--window-position=-2400,-2400', '--window-size=640,480'],
    });
    const page = ctx.pages()[0] || (await ctx.newPage());
    await page.goto(`http://127.0.0.1:${port}/`);

    const envInfo = await page.evaluate(async () => {
      const hasApi = typeof globalThis.Translator !== 'undefined';
      const ua = navigator.userAgent;
      const isSecureContext = globalThis.isSecureContext;
      if (!hasApi) return { hasApi, ua, isSecureContext };
      const jaEn = await globalThis.Translator.availability({ sourceLanguage: 'ja', targetLanguage: 'en' }).catch((e) => `ERR:${e.message}`);
      const jaVi = await globalThis.Translator.availability({ sourceLanguage: 'ja', targetLanguage: 'vi' }).catch((e) => `ERR:${e.message}`);
      return { hasApi, ua, isSecureContext, jaEn, jaVi };
    });

    if (!envInfo.hasApi) {
      console.log(JSON.stringify({ executed: false, envInfo, blocker: 'Translator API absent.' }, null, 2));
      return;
    }

    await page.evaluate((inputExamples) => {
      window.__benchDone = false;
      window.__benchError = null;
      window.__benchOutput = null;

      document.getElementById('run-bench').addEventListener('click', async () => {
        const pairResults = {};
        try {
          for (const target of ['en', 'vi']) {
            const avail = await globalThis.Translator.availability({
              sourceLanguage: 'ja',
              targetLanguage: target,
            });
            const tCreate0 = performance.now();
            let progressEvents = 0;
            const translator = await globalThis.Translator.create({
              sourceLanguage: 'ja',
              targetLanguage: target,
              monitor(m) {
                m.addEventListener('downloadprogress', () => {
                  progressEvents += 1;
                });
              },
            });
            const createMs = Number((performance.now() - tCreate0).toFixed(2));

            const cache = new Map();
            const coldRows = [];
            const warmLatencies = [];
            let validCount = 0;

            for (const ex of inputExamples) {
              const t0 = performance.now();
              const out = await translator.translate(ex.ja);
              const elapsedMs = Number((performance.now() - t0).toFixed(2));
              const valid = typeof out === 'string' && out.trim().length > 0;
              if (valid) validCount += 1;
              cache.set(ex.ja, out);
              coldRows.push({
                id: ex.id,
                category: ex.category,
                jlpt: ex.jlpt,
                ja: ex.ja,
                out,
                elapsedMs,
                valid,
              });
            }

            // Warm cache pass
            for (const ex of inputExamples) {
              const t0 = performance.now();
              void cache.get(ex.ja);
              warmLatencies.push(Number((performance.now() - t0).toFixed(4)));
            }

            translator.destroy?.();
            pairResults[target] = {
              initialAvailability: avail,
              createMs,
              progressEvents,
              validCount,
              totalCount: inputExamples.length,
              rows: coldRows,
              warmCacheLatenciesMs: warmLatencies,
            };
          }
          window.__benchOutput = pairResults;
        } catch (err) {
          window.__benchError = `${err?.name || 'Error'}: ${err?.message || String(err)}`;
        }
        window.__benchDone = true;
      });
    }, examples);

    await page.click('#run-bench');

    const deadline = Date.now() + 180_000;
    while (Date.now() < deadline) {
      const done = await page.evaluate(() => window.__benchDone);
      if (done) break;
      await new Promise((r) => setTimeout(r, 1500));
    }

    const { done, error, output } = await page.evaluate(() => ({
      done: window.__benchDone,
      error: window.__benchError,
      output: window.__benchOutput,
    }));

    if (!done || error || !output) {
      console.log(
        JSON.stringify(
          {
            executed: false,
            envInfo,
            blocker: error || 'Timed out after 180s waiting for Chrome Translator benchmark.',
          },
          null,
          2,
        ),
      );
      return;
    }

    const summary = {};
    const sampleIds = new Set([1, 4, 8, 12, 16, 20, 24, 28, 32]);
    for (const target of ['en', 'vi']) {
      const pair = output[target];
      const coldTimes = pair.rows.map((r) => r.elapsedMs);
      summary[target] = {
        initialAvailability: pair.initialAvailability,
        createAndDownloadMs: pair.createMs,
        progressEvents: pair.progressEvents,
        validResponses: `${pair.validCount}/${pair.totalCount}`,
        coldLatencyMs: summarizeLatencies(coldTimes),
        warmCacheLatencyMs: summarizeLatencies(pair.warmCacheLatenciesMs),
        examples: pair.rows
          .filter((r) => sampleIds.has(r.id) || pair.rows.indexOf(r) % 4 === 0)
          .slice(0, 10)
          .map((r) => ({ id: r.id, category: r.category, ja: r.ja, out: r.out, elapsedMs: r.elapsedMs })),
      };
    }

    console.log(
      JSON.stringify(
        {
          executed: true,
          provider: 'chrome-built-in-translator (real Chrome Stable, no experimental flags)',
          envInfo,
          benchmarkCount: examples.length,
          summary,
        },
        null,
        2,
      ),
    );
  } finally {
    if (ctx) await ctx.close().catch(() => {});
    server.close();
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } catch {
      // Ignore Windows Crashpad lock on temp cleanup
    }
  }
}

main();
