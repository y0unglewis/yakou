import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const mode = process.argv[2] ?? 'typecheck';

const PACKAGES = [
  'packages/shared-types',
  'packages/japanese-engine',
  'packages/dictionary',
  'packages/translation-engine',
  'packages/srs-engine',
  'packages/reader-engine',
  'packages/ocr-engine',
  'packages/storage',
  'packages/ui',
];
const APPS = ['apps/extension', 'apps/web'];

function resolveBinEntry(startDir, binName) {
  // Prefer package-local node_modules/.bin/<bin>, fallback to root node_modules/.bin/<bin>
  const candidates = [
    path.join(startDir, 'node_modules', binName),
    path.join(ROOT, 'node_modules', binName),
  ];

  const knownEntries = {
    tsc: 'typescript/bin/tsc',
    vite: 'vite/bin/vite.js',
    wxt: 'wxt/bin/wxt.mjs',
  };

  const rel = knownEntries[binName];
  if (rel) {
    for (const base of [path.join(startDir, 'node_modules'), path.join(ROOT, 'node_modules')]) {
      const full = path.join(base, rel);
      if (fs.existsSync(full)) return { cmd: process.execPath, args: [full] };
    }
  }

  for (const cand of candidates) {
    const withExt = process.platform === 'win32' ? `${cand}.cmd` : cand;
    if (fs.existsSync(withExt)) {
      return { cmd: withExt, args: [], shell: process.platform === 'win32' };
    }
  }

  throw new Error(`Unable to locate binary '${binName}' for ${path.relative(ROOT, startDir)}`);
}

function run(cwd, binName, extraArgs) {
  const rel = path.relative(ROOT, cwd).replaceAll('\\', '/');
  console.log(`\n==> [${rel}] ${binName} ${extraArgs.join(' ')}`);
  const resolved = resolveBinEntry(cwd, binName);
  const res = spawnSync(resolved.cmd, [...resolved.args, ...extraArgs], {
    cwd,
    stdio: 'inherit',
    shell: Boolean(resolved.shell),
  });
  if (res.status !== 0) {
    console.error(`FAILED in ${rel} (exit ${res.status ?? 1})`);
    process.exit(res.status ?? 1);
  }
}

function runTypecheck() {
  for (const pkg of PACKAGES) {
    // Emit declarations in topological order so downstream workspace packages resolve
    // @yakou/* exports accurately even on a clean CI checkout with no prebuilt dist/.
    run(path.join(ROOT, pkg), 'tsc', ['-p', 'tsconfig.json', '--emitDeclarationOnly']);
  }
  run(path.join(ROOT, 'apps/extension'), 'wxt', ['prepare']);
  run(path.join(ROOT, 'apps/extension'), 'tsc', ['-p', 'tsconfig.json', '--noEmit']);
  run(path.join(ROOT, 'apps/web'), 'tsc', ['-p', 'tsconfig.json', '--noEmit']);
}

function runBuildPackages() {
  for (const pkg of PACKAGES) {
    run(path.join(ROOT, pkg), 'tsc', ['-p', 'tsconfig.json']);
  }
}

function runBuildApps() {
  run(path.join(ROOT, 'apps/extension'), 'wxt', ['build']);
  run(path.join(ROOT, 'apps/web'), 'vite', ['build']);
}

switch (mode) {
  case 'typecheck':
    runTypecheck();
    break;
  case 'build-packages':
    runBuildPackages();
    break;
  case 'build-apps':
    runBuildApps();
    break;
  case 'build':
    runBuildPackages();
    runBuildApps();
    break;
  default:
    console.error(`Unknown mode: ${mode}. Expected: typecheck | build-packages | build-apps | build`);
    process.exit(1);
}

console.log(`\nWorkspace ${mode} PASSED (${PACKAGES.length + (mode === 'build-packages' ? 0 : APPS.length)} targets).`);
