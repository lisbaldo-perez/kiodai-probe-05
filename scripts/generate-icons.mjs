// Pure Node PNG generator for PWA icons (192x192 and 512x512, solid navy with mint K-badge)
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crcBuf]);
}

function generatePng(size) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  const pad = Math.floor(size * 0.22);
  const inner = size - pad;
  for (let y = 0; y < size; y++) {
    const rowStart = y * (size * 4 + 1);
    raw[rowStart] = 0; // filter none
    for (let x = 0; x < size; x++) {
      const px = rowStart + 1 + x * 4;
      const inBox = x >= pad && x < inner && y >= pad && y < inner;
      const cx = (x - size / 2) / (size * 0.28);
      const cy = (y - size / 2) / (size * 0.28);
      const inCircle = cx * cx + cy * cy <= 1;
      if (inCircle) {
        // Emerald-500 (#10b981)
        raw[px] = 0x10;
        raw[px + 1] = 0xb9;
        raw[px + 2] = 0x81;
        raw[px + 3] = 0xff;
      } else if (inBox) {
        // Slate-800 (#1e293b)
        raw[px] = 0x1e;
        raw[px + 1] = 0x29;
        raw[px + 2] = 0x3b;
        raw[px + 3] = 0xff;
      } else {
        // Slate-900 (#0f172a)
        raw[px] = 0x0f;
        raw[px + 1] = 0x17;
        raw[px + 2] = 0x2a;
        raw[px + 3] = 0xff;
      }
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

  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    sig,
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const outDir = resolve(process.cwd(), 'public/icons');
mkdirSync(outDir, { recursive: true });
writeFileSync(resolve(outDir, 'icon-192.png'), generatePng(192));
writeFileSync(resolve(outDir, 'icon-512.png'), generatePng(512));
console.log('Generated PWA icons in public/icons/');
