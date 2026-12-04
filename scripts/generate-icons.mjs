// 生成插件图标（纯 Node，无第三方依赖）。
// 设计：圆角方形蓝色渐变底 + 黄色高亮笔触（胶囊形），呼应“划线”。
// 用法：node scripts/generate-icons.mjs
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'extension', 'icons');
mkdirSync(outDir, { recursive: true });

// ---- 最小 PNG 编码器（RGBA8） ----
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();
function crc32(buf) {
  let c = -1;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
function encodePng(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter: None
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0; // 8bit RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// ---- 形状（在 0..1 的归一化坐标系内判断） ----
const inRounded = (x, y, r) => {
  const cx = Math.min(Math.max(x, r), 1 - r), cy = Math.min(Math.max(y, r), 1 - r);
  if (x >= r && x <= 1 - r) return y >= 0 && y <= 1;
  if (y >= r && y <= 1 - r) return x >= 0 && x <= 1;
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
};
const distToSeg = (px, py, ax, ay, bx, by) => {
  const dx = bx - ax, dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
};

const TOP = [0x37, 0x74, 0xee];   // #3774ee
const BOTTOM = [0x1c, 0x41, 0xa8]; // #1c41a8
const YELLOW = [0xff, 0xd5, 0x4f]; // #ffd54f
const WHITE = [0xff, 0xff, 0xff];

/** 渲染 size×size 图标：4× 超采样抗锯齿 */
function render(size) {
  const SS = 4;
  const rgba = Buffer.alloc(size * size * 4);
  const radius = 0.22, bandY = 0.60, bandHalf = 0.085;
  const ax = 0.20, bx = 0.80; // 笔触线段
  const dot = { x: 0.78, y: 0.26, r: 0.085 }; // 右上白点，点缀笔头
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let inBg = 0, inBand = 0, inDot = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const x = (px + (sx + 0.5) / SS) / size, y = (py + (sy + 0.5) / SS) / size;
          if (!inRounded(x, y, radius)) continue;
          inBg++;
          if (distToSeg(x, y, ax, bandY, bx, bandY) <= bandHalf) inBand++;
          if ((x - dot.x) ** 2 + (y - dot.y) ** 2 <= dot.r * dot.r) inDot++;
        }
      }
      const total = SS * SS;
      const o = (py * size + px) * 4;
      if (!inBg) { rgba[o + 3] = 0; continue; }
      const t = py / size;
      let r = TOP[0] + (BOTTOM[0] - TOP[0]) * t;
      let g = TOP[1] + (BOTTOM[1] - TOP[1]) * t;
      let b = TOP[2] + (BOTTOM[2] - TOP[2]) * t;
      const mix = (c) => [r + (c[0] - r) * 1, g + (c[1] - g) * 1, b + (c[2] - b) * 1];
      const bandA = inBand / total, dotA = inDot / total;
      let col = [r, g, b];
      if (bandA > 0) { const m = mix(YELLOW); col = col.map((v, i) => v + (m[i] - v) * bandA); }
      if (dotA > 0) { const m = [r, g, b].map((v, i) => v + (WHITE[i] - v) * dotA); col = m; }
      rgba[o] = Math.round(col[0]);
      rgba[o + 1] = Math.round(col[1]);
      rgba[o + 2] = Math.round(col[2]);
      rgba[o + 3] = Math.round(255 * (inBg / total));
    }
  }
  return encodePng(size, size, rgba);
}

for (const size of [16, 32, 48, 128]) {
  const png = render(size);
  writeFileSync(join(outDir, `icon${size}.png`), png);
  console.log(`icon${size}.png`, png.length, 'bytes');
}
