import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';

const ROOT = process.cwd();

const PATTERNS = [
  { name: 'Google / Gemini API key', regex: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { name: 'GitHub PAT', regex: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/g },
  { name: 'OpenAI-style secret key', regex: /\bsk-[A-Za-z0-9]{20,}\b/g },
  { name: 'AWS access key ID', regex: /\bAKIA[0-9A-Z]{16}\b/g },
  { name: 'Private key block', regex: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g },
  { name: 'Slack token', regex: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/g },
];

const IGNORE_DIRS = new Set(['node_modules', '.git', 'data/raw', 'dictionary']);
const TEXT_EXTS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.mjs',
  '.cjs',
  '.json',
  '.css',
  '.html',
  '.md',
  '.yml',
  '.yaml',
  '.toml',
  '.webmanifest',
  '.svg',
]);

function walk(dir, results = []) {
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const rel = path.relative(ROOT, full).replaceAll('\\', '/');
    if (entry.isDirectory()) {
      if (IGNORE_DIRS.has(entry.name) || IGNORE_DIRS.has(rel) || rel.endsWith('/dictionary')) {
        continue;
      }
      walk(full, results);
    } else if (entry.isFile()) {
      if (rel === 'scripts/scan-secrets.mjs') continue;
      if (TEXT_EXTS.has(path.extname(entry.name).toLowerCase())) {
        results.push(full);
      }
    }
  }
  return results;
}

const targets = new Set();

// Scan git-tracked files (or fallback to source folders)
try {
  const tracked = execSync('git ls-files', { encoding: 'utf8' })
    .split(/\r?\n/)
    .filter(Boolean);
  for (const rel of tracked) {
    if (rel === 'scripts/scan-secrets.mjs') continue;
    const full = path.join(ROOT, rel);
    if (fs.existsSync(full) && TEXT_EXTS.has(path.extname(full).toLowerCase())) {
      targets.add(full);
    }
  }
} catch {
  for (const dir of ['apps', 'packages', 'scripts', 'docs', 'tests']) {
    for (const file of walk(path.join(ROOT, dir))) targets.add(file);
  }
}

// Always scan built artifacts
for (const buildDir of ['apps/extension/.output', 'apps/web/dist']) {
  for (const file of walk(path.join(ROOT, buildDir))) {
    targets.add(file);
  }
}

const findings = [];
for (const file of targets) {
  let content;
  try {
    const stat = fs.statSync(file);
    if (stat.size > 5 * 1024 * 1024) continue;
    content = fs.readFileSync(file, 'utf8');
  } catch {
    continue;
  }
  for (const { name, regex } of PATTERNS) {
    regex.lastIndex = 0;
    const match = regex.exec(content);
    if (match) {
      findings.push({
        file: path.relative(ROOT, file).replaceAll('\\', '/'),
        pattern: name,
        snippet: `${match[0].slice(0, 6)}...`,
      });
    }
  }
}

if (findings.length > 0) {
  console.error(`Secret scan FAILED: ${findings.length} potential secret(s) detected:`);
  for (const f of findings) {
    console.error(`  - ${f.file}: ${f.pattern} (${f.snippet})`);
  }
  process.exit(1);
}

console.log(`Secret scan PASSED: ${targets.size} files checked (including build artifacts).`);
