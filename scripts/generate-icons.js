#!/usr/bin/env node
'use strict';

/**
 * Generates the bundled home-screen icons (icon-512.png, icon-180.png) with no
 * external tools or dependencies. Run with: node scripts/generate-icons.js
 */

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const outDir = path.resolve(__dirname, '..', 'public', 'assets');

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([length, typeBuf, data, crc]);
}

function encodePng(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0;
    Buffer.from(rgba.buffer, rgba.byteOffset + y * stride, stride).copy(raw, y * (stride + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const clamp01 = (v) => Math.max(0, Math.min(1, v));
const mix = (a, b, t) => a + (b - a) * t;

function roundRectCoverage(px, py, x, y, w, h, r) {
  const hx = w / 2 - r;
  const hy = h / 2 - r;
  const dx = Math.abs(px - (x + w / 2)) - hx;
  const dy = Math.abs(py - (y + h / 2)) - hy;
  const dist = Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - r;
  return clamp01(0.5 - dist);
}

function render(size) {
  const S = size / 512;
  const rgba = new Uint8Array(size * size * 4);

  const put = (index, r, g, b) => {
    rgba[index] = Math.round(clamp01(r) * 255);
    rgba[index + 1] = Math.round(clamp01(g) * 255);
    rgba[index + 2] = Math.round(clamp01(b) * 255);
  };
  const blend = (index, r, g, b, alpha) => {
    if (alpha <= 0) return;
    const a = clamp01(alpha);
    rgba[index] = Math.round(mix(rgba[index] / 255, r, a) * 255);
    rgba[index + 1] = Math.round(mix(rgba[index + 1] / 255, g, a) * 255);
    rgba[index + 2] = Math.round(mix(rgba[index + 2] / 255, b, a) * 255);
    rgba[index + 3] = Math.round(Math.max(rgba[index + 3] / 255, a) * 255);
  };

  const inRect = (px, py, x, y, w, h, r) => roundRectCoverage(px, py, x * S, y * S, w * S, h * S, r * S);
  const inCircle = (px, py, cx, cy, r) => clamp01(0.5 + (r * S - Math.hypot(px - cx * S, py - cy * S)));

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const px = x + 0.5;
      const py = y + 0.5;
      const index = (y * size + x) * 4;
      const u = x / size;
      const v = y / size;

      // Deep navy → violet background.
      let r = mix(0.047, 0.145, (u + v) / 2);
      let g = mix(0.078, 0.09, (u + v) / 2);
      let b = mix(0.165, 0.25, (u + v) / 2);

      // Soft coloured glows.
      const glow = (cx, cy, radius, cr, cg, cb, strength) => {
        const d = Math.hypot(u - cx, v - cy) / radius;
        const a = clamp01(1 - d) ** 2 * strength;
        r = mix(r, cr, a);
        g = mix(g, cg, a);
        b = mix(b, cb, a);
      };
      glow(0.12, 0.08, 0.72, 0.27, 0.43, 1.0, 0.62);
      glow(0.95, 0.95, 0.7, 0.62, 0.3, 0.95, 0.5);
      glow(0.9, 0.12, 0.5, 0.16, 0.8, 0.62, 0.2);

      const base = roundRectCoverage(px, py, 0, 0, size, size, 0);
      rgba[index + 3] = Math.round(base * 255);
      put(index, r, g, b);

      // Frosted dock bar.
      const barCover = inRect(px, py, 54, 292, 404, 154, 60);
      if (barCover > 0) {
        blend(index, 1, 1, 1, barCover * 0.085);
        const borderOuter = inRect(px, py, 54, 292, 404, 154, 60);
        const borderInner = inRect(px, py, 57.5, 295.5, 397, 147, 56.5);
        blend(index, 1, 1, 1, clamp01(borderOuter - borderInner) * 0.22);
      }

      // Three dock tiles.
      const tiles = [
        { x: 86, y: 326, s: 88, c1: [0.55, 0.71, 1.0], c2: [0.42, 0.35, 1.0] },
        { x: 212, y: 310, s: 104, c1: [0.77, 0.65, 1.0], c2: [0.55, 0.32, 1.0] },
        { x: 352, y: 326, s: 88, c1: [0.3, 0.88, 0.69], c2: [0.08, 0.62, 0.52] },
      ];

      for (const tile of tiles) {
        const shadow = inRect(px, py, tile.x - 2, tile.y + 8, tile.s + 4, tile.s + 4, tile.s * 0.27);
        blend(index, 0, 0, 0, shadow * 0.18);
        const cover = inRect(px, py, tile.x, tile.y, tile.s, tile.s, tile.s * 0.27);
        if (cover <= 0) continue;
        const t = clamp01(((px / S - tile.x) / tile.s + (py / S - tile.y) / tile.s) / 2);
        blend(index, mix(tile.c1[0], tile.c2[0], t), mix(tile.c1[1], tile.c2[1], t), mix(tile.c1[2], tile.c2[2], t), cover);
        // Glossy top highlight.
        const gloss = inRect(px, py, tile.x + 6, tile.y + 5, tile.s - 12, tile.s * 0.36, tile.s * 0.2);
        blend(index, 1, 1, 1, gloss * 0.13);
      }

      // Running dot on the first tile.
      const dotShadow = inCircle(px, py, 166, 334, 15);
      blend(index, 0, 0, 0, dotShadow * 0.2);
      const dot = inCircle(px, py, 165, 332, 13);
      blend(index, 0.21, 0.83, 0.6, dot);

      // Small screen glare line on the dock bar.
      const glare = inRect(px, py, 94, 304, 150, 4, 2);
      blend(index, 1, 1, 1, glare * 0.2);
    }
  }
  return rgba;
}

fs.mkdirSync(outDir, { recursive: true });
for (const size of [512, 180]) {
  const png = encodePng(size, size, render(size));
  const file = path.join(outDir, `icon-${size}.png`);
  fs.writeFileSync(file, png);
  console.log(`wrote ${path.relative(process.cwd(), file)} (${png.length} bytes)`);
}
