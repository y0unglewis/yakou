import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const OCR_PKG_NM = path.join(ROOT, 'packages', 'ocr-engine', 'node_modules');

const TARGET_DIRS = [
  path.join(ROOT, 'apps', 'web', 'public', 'ocr'),
  path.join(ROOT, 'apps', 'extension', 'public', 'ocr'),
];

const tesseractPkg = JSON.parse(
  fs.readFileSync(path.join(OCR_PKG_NM, 'tesseract.js', 'package.json'), 'utf8'),
);
const corePkg = JSON.parse(
  fs.readFileSync(path.join(OCR_PKG_NM, 'tesseract.js-core', 'package.json'), 'utf8'),
);
const jpnPkg = JSON.parse(
  fs.readFileSync(path.join(OCR_PKG_NM, '@tesseract.js-data', 'jpn', 'package.json'), 'utf8'),
);
const jpnVertPkg = JSON.parse(
  fs.readFileSync(path.join(OCR_PKG_NM, '@tesseract.js-data', 'jpn_vert', 'package.json'), 'utf8'),
);

const ASSETS = [
  {
    src: path.join(OCR_PKG_NM, 'tesseract.js', 'dist', 'worker.min.js'),
    dest: 'worker.min.js',
    license: tesseractPkg.license || 'Apache-2.0',
    source: `tesseract.js@${tesseractPkg.version}`,
  },
  {
    src: path.join(OCR_PKG_NM, 'tesseract.js', 'dist', 'worker.min.js.LICENSE.txt'),
    dest: 'worker.min.js.LICENSE.txt',
    license: tesseractPkg.license || 'Apache-2.0',
    source: `tesseract.js@${tesseractPkg.version}`,
  },
  {
    src: path.join(OCR_PKG_NM, 'tesseract.js-core', 'tesseract-core-lstm.wasm.js'),
    dest: 'core/tesseract-core-lstm.wasm.js',
    license: corePkg.license || 'Apache-2.0',
    source: `tesseract.js-core@${corePkg.version}`,
  },
  {
    src: path.join(OCR_PKG_NM, 'tesseract.js-core', 'tesseract-core-simd-lstm.wasm.js'),
    dest: 'core/tesseract-core-simd-lstm.wasm.js',
    license: corePkg.license || 'Apache-2.0',
    source: `tesseract.js-core@${corePkg.version}`,
  },
  {
    src: path.join(OCR_PKG_NM, 'tesseract.js-core', 'tesseract-core-relaxedsimd-lstm.wasm.js'),
    dest: 'core/tesseract-core-relaxedsimd-lstm.wasm.js',
    license: corePkg.license || 'Apache-2.0',
    source: `tesseract.js-core@${corePkg.version}`,
  },
  {
    src: path.join(OCR_PKG_NM, 'tesseract.js-core', 'LICENSE'),
    dest: 'core/LICENSE.txt',
    license: corePkg.license || 'Apache-2.0',
    source: `tesseract.js-core@${corePkg.version}`,
  },
  {
    src: path.join(OCR_PKG_NM, '@tesseract.js-data', 'jpn', '4.0.0_best_int', 'jpn.traineddata.gz'),
    dest: 'lang/jpn.traineddata.gz',
    license: jpnPkg.license || 'MIT',
    source: `@tesseract.js-data/jpn@${jpnPkg.version} (4.0.0_best_int)`,
  },
  {
    src: path.join(
      OCR_PKG_NM,
      '@tesseract.js-data',
      'jpn_vert',
      '4.0.0_best_int',
      'jpn_vert.traineddata.gz',
    ),
    dest: 'lang/jpn_vert.traineddata.gz',
    license: jpnVertPkg.license || 'MIT',
    source: `@tesseract.js-data/jpn_vert@${jpnVertPkg.version} (4.0.0_best_int)`,
  },
];

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

const manifestFiles = [];
let totalBytes = 0;

for (const asset of ASSETS) {
  if (!fs.existsSync(asset.src)) {
    throw new Error(`Missing OCR asset source: ${asset.src}`);
  }
  const buf = fs.readFileSync(asset.src);
  totalBytes += buf.byteLength;
  manifestFiles.push({
    path: asset.dest,
    sha256: sha256(buf),
    bytes: buf.byteLength,
    license: asset.license,
    source: asset.source,
  });
}

const manifest = {
  schemaVersion: 1,
  generatedAt: new Date().toISOString(),
  engine: 'tesseract.js',
  engineVersion: tesseractPkg.version,
  coreVersion: corePkg.version,
  workerPath: 'worker.min.js',
  coreDir: 'core',
  langDir: 'lang',
  files: manifestFiles,
};

for (const targetDir of TARGET_DIRS) {
  fs.rmSync(targetDir, { recursive: true, force: true });
  for (const asset of ASSETS) {
    const outPath = path.join(targetDir, asset.dest);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.copyFileSync(asset.src, outPath);
  }
  fs.writeFileSync(
    path.join(targetDir, 'ocr-manifest.json'),
    `${JSON.stringify(manifest, null, 2)}\n`,
    'utf8',
  );
}

console.log(
  `Synced ${ASSETS.length} OCR assets (${(totalBytes / (1024 * 1024)).toFixed(2)} MB) to ${TARGET_DIRS.length} target directories.`,
);
for (const f of manifestFiles) {
  console.log(`  - ${f.path}: ${(f.bytes / 1024).toFixed(1)} KB [${f.license}] ${f.sha256.slice(0, 12)}...`);
}
