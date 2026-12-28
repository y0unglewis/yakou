import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

// Pure-Node PNG generator producing crisp Yakou (夜行) crescent-moon icons
// Midnight #101C2B background, Night Blue #243B53 ring, Moonlight #E9D7AD crescent.

const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function blend(bg, fg, alpha) {
  return [
    Math.round(bg[0] * (1 - alpha) + fg[0] * alpha),
    Math.round(bg[1] * (1 - alpha) + fg[1] * alpha),
    Math.round(bg[2] * (1 - alpha) + fg[2] * alpha),
    Math.round(Math.min(255, Math.max(0, bg[3] * (1 - alpha) + fg[3] * alpha))),
  ];
}

function smoothstep(edge0, edge1, x) {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function roundedRectMask(x, y, size, radius) {
  const half = size / 2;
  const cx = Math.abs(x - half) - (half - radius);
  const cy = Math.abs(y - half) - (half - radius);
  const outside = Math.hypot(Math.max(cx, 0), Math.max(cy, 0));
  const inside = Math.min(Math.max(cx, cy), 0);
  const dist = outside + inside - radius;
  return 1 - smoothstep(-0.75, 0.75, dist);
}

function renderIcon(size) {
  const midnight = [0x10, 0x1c, 0x2b, 255];
  const nightBlue = [0x24, 0x3b, 0x53, 255];
  const moonlight = [0xe9, 0xd7, 0xad, 255];
  const ivory = [0xf3, 0xef, 0xe6, 255];

  const raw = Buffer.alloc(size * (size * 4 + 1));
  const radius = size * 0.22;
  const centerX = size * 0.5;
  const centerY = size * 0.5;
  const moonR = size * 0.29;
  const cutX = size * 0.61;
  const cutY = size * 0.43;
  const cutR = size * 0.245;

  for (let y = 0; y < size; y++) {
    const rowStart = y * (size * 4 + 1);
    raw[rowStart] = 0; // filter type None
    for (let x = 0; x < size; x++) {
      const px = x + 0.5;
      const py = y + 0.5;
      const shapeAlpha = roundedRectMask(px, py, size, radius);
      if (shapeAlpha <= 0.001) continue;

      let color = [midnight[0], midnight[1], midnight[2], 255];

      // Subtle inner ambient glow
      const distCenter = Math.hypot(px - centerX, py - centerY);
      const glow = Math.max(0, 1 - distCenter / (size * 0.58));
      color = blend(color, nightBlue, glow * 0.75);

      // Subtle border ring
      const borderDist = Math.abs(distCenter - size * 0.41);
      if (borderDist < size * 0.025) {
        const ringAlpha = (1 - borderDist / (size * 0.025)) * 0.35;
        color = blend(color, moonlight, ringAlpha);
      }

      // Crescent moon
      const dOuter = Math.hypot(px - centerX, py - centerY) - moonR;
      const dCut = Math.hypot(px - cutX, py - cutY) - cutR;
      const outerAlpha = 1 - smoothstep(-0.75, 0.75, dOuter);
      const cutAlpha = 1 - smoothstep(-0.75, 0.75, dCut);
      const crescentAlpha = Math.max(0, outerAlpha * (1 - cutAlpha));
      if (crescentAlpha > 0) {
        color = blend(color, moonlight, crescentAlpha);
      }

      // Quiet star dot
      const dStar = Math.hypot(px - size * 0.67, py - size * 0.31) - Math.max(0.75, size * 0.032);
      const starAlpha = 1 - smoothstep(-0.6, 0.6, dStar);
      if (starAlpha > 0) {
        color = blend(color, ivory, starAlpha * 0.9);
      }

      const idx = rowStart + 1 + x * 4;
      raw[idx] = color[0];
      raw[idx + 1] = color[1];
      raw[idx + 2] = color[2];
      raw[idx + 3] = Math.round(shapeAlpha * 255);
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([signature, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
}

const outDirs = [
  path.resolve('apps/extension/public/icon'),
  path.resolve('apps/web/public/icon'),
];

for (const dir of outDirs) {
  fs.mkdirSync(dir, { recursive: true });
  for (const size of [16, 32, 48, 128]) {
    fs.writeFileSync(path.join(dir, `${size}.png`), renderIcon(size));
  }
}

console.log('Generated Yakou PNG icons (16, 32, 48, 128) for extension and web apps.');
