// Pixel-art version of a rendered look: every 2×2 block of the full-resolution tiles becomes one art pixel,
// colours are snapped to a fixed palette per look with ordered dithering, then scaled back up with nearest
// neighbour. The palette and the dither pattern are global, so neighbouring tiles still match exactly.
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { TILE, buildPyramidFor } from './render.mjs';

const F = 4; // image pixels per art pixel (TILE must be divisible by it)
const COLORS = 40;
const BAYER4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v + 0.5) / 16 - 0.5);

async function readDzi(dir) {
  const dzi = await fs.readFile(path.join(dir, 'map.dzi'), 'utf8');
  const W = +dzi.match(/Width="(\d+)"/)[1], H = +dzi.match(/Height="(\d+)"/)[1];
  return { W, H, maxLevel: Math.ceil(Math.log2(Math.max(W, H))) };
}

// Average F×F blocks → small RGBA buffer
function shrink(raw, w, h) {
  const sw = Math.ceil(w / F), sh = Math.ceil(h / F);
  const out = new Float32Array(sw * sh * 4);
  for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
    let r = 0, g = 0, b = 0, a = 0, n = 0;
    for (let dy = 0; dy < F; dy++) for (let dx = 0; dx < F; dx++) {
      const yy = y * F + dy, xx = x * F + dx;
      if (yy >= h || xx >= w) continue;
      const i = (yy * w + xx) * 4;
      r += raw[i]; g += raw[i + 1]; b += raw[i + 2]; a += raw[i + 3]; n++;
    }
    const o = (y * sw + x) * 4;
    out[o] = r / n; out[o + 1] = g / n; out[o + 2] = b / n; out[o + 3] = a / n;
  }
  return { px: out, sw, sh };
}

async function buildPalette(dir, maxLevel, cols, rows) {
  // sample pixels across the map and pick COLORS colours with k-means (deterministic seeds)
  const pts = [];
  for (let k = 0; k < 48; k++) {
    const tx = Math.floor(((k * 7) % 48) / 48 * cols), ty = Math.floor(((k * 13) % 48) / 48 * rows);
    const file = path.join(dir, 'map_files', String(maxLevel), `${tx}_${ty}.webp`);
    let buf;
    try { buf = await sharp(file).resize(96, 96, { fit: 'fill', kernel: 'nearest' }).ensureAlpha().raw().toBuffer(); } catch { continue; }
    for (let i = 0; i < buf.length; i += 4) if (buf[i + 3] > 200) pts.push([buf[i], buf[i + 1], buf[i + 2]]);
  }
  let cents = [];
  for (let i = 0; i < COLORS; i++) cents.push(pts[Math.floor(((i + 0.5) / COLORS) * pts.length * 0.999)].slice());
  // spread initial centres by sorting samples by luminance first
  pts.sort((a, b) => a[0] * 3 + a[1] * 6 + a[2] - (b[0] * 3 + b[1] * 6 + b[2]));
  cents = cents.map((_, i) => pts[Math.floor(((i + 0.5) / COLORS) * pts.length)].slice());
  for (let it = 0; it < 12; it++) {
    const acc = cents.map(() => [0, 0, 0, 0]);
    for (const p of pts) {
      let best = 0, bd = Infinity;
      for (let c = 0; c < cents.length; c++) {
        const q = cents[c];
        const d = (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2 + (p[2] - q[2]) ** 2;
        if (d < bd) { bd = d; best = c; }
      }
      const a = acc[best]; a[0] += p[0]; a[1] += p[1]; a[2] += p[2]; a[3]++;
    }
    cents = cents.map((q, c) => (acc[c][3] ? [acc[c][0] / acc[c][3], acc[c][1] / acc[c][3], acc[c][2] / acc[c][3]] : q));
  }
  // add a few deep shades for outlines
  const extra = cents.map((q) => q.map((v) => v * 0.55));
  return [...cents, ...extra].map((q) => q.map(Math.round));
}

function makeLut(palette) {
  // 5-bit-per-channel lookup of the nearest palette colour
  const lut = new Uint8Array(32 * 32 * 32);
  for (let r = 0; r < 32; r++) for (let g = 0; g < 32; g++) for (let b = 0; b < 32; b++) {
    const R = r * 8 + 4, G = g * 8 + 4, B = b * 8 + 4;
    let best = 0, bd = Infinity;
    for (let i = 0; i < palette.length; i++) {
      const p = palette[i];
      const d = 0.3 * (p[0] - R) ** 2 + 0.59 * (p[1] - G) ** 2 + 0.11 * (p[2] - B) ** 2;
      if (d < bd) { bd = d; best = i; }
    }
    lut[(r << 10) | (g << 5) | b] = best;
  }
  return lut;
}

async function neighbour(src, maxLevel, tx, ty, cols, rows, which) {
  if (tx >= cols || ty >= rows) return null;
  const { data, info } = await sharp(path.join(src, 'map_files', String(maxLevel), `${tx}_${ty}.webp`)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const { px, sw, sh } = shrink(data, info.width, info.height);
  if (which === 'col') { const out = new Float32Array(sh * 4); for (let y = 0; y < sh; y++) out.set(px.subarray(y * sw * 4, y * sw * 4 + 4), y * 4); return out; }
  return px.subarray(0, sw * 4);
}

export async function pixelateStyle(mapDir, style, { onProgress = () => {} } = {}) {
  const src = path.join(mapDir, 'tiles', style);
  const dst = path.join(mapDir, 'tiles', `px-${style}`);
  const { W, H, maxLevel } = await readDzi(src);
  const cols = Math.ceil(W / TILE), rows = Math.ceil(H / TILE);
  const palette = await buildPalette(src, maxLevel, cols, rows);
  const lut = makeLut(palette);
  await fs.rm(dst, { recursive: true, force: true });
  const top = path.join(dst, 'map_files', String(maxLevel));
  await fs.mkdir(top, { recursive: true });
  const spread = 9; // dither strength in 8-bit units
  let done = 0;
  for (let ty = 0; ty < rows; ty++) for (let tx = 0; tx < cols; tx++) {
    const { data, info } = await sharp(path.join(src, 'map_files', String(maxLevel), `${tx}_${ty}.webp`)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const { px, sw, sh } = shrink(data, info.width, info.height);
    // first column of the tile to the right and first row of the tile below, for edges at the border
    const edgeR = await neighbour(src, maxLevel, tx + 1, ty, cols, rows, 'col');
    const edgeB = await neighbour(src, maxLevel, tx, ty + 1, cols, rows, 'row');
    const lum = (i, arr = px) => 0.3 * arr[i] + 0.59 * arr[i + 1] + 0.11 * arr[i + 2];
    const dark = new Uint8Array(sw * sh);
    for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
      const i = (y * sw + x) * 4;
      if (px[i + 3] < 128) continue;
      const L = lum(i);
      const Lr = x + 1 < sw ? lum(i + 4) : edgeR ? lum(y * 4, edgeR) : L;
      const Lb = y + 1 < sh ? lum(i + sw * 4) : edgeB ? lum(x * 4, edgeB) : L;
      if (Lr - L > 24 || Lb - L > 24 || L - Lr > 60 || L - Lb > 60) dark[y * sw + x] = 1;
    }
    const out = Buffer.alloc(sw * sh * 4);
    const gx0 = (tx * TILE) / F, gy0 = (ty * TILE) / F; // global art-pixel origin of this tile
    for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
      const i = (y * sw + x) * 4;
      { // a little more saturation and contrast, as pixel art likes it
        const m = (px[i] + px[i + 1] + px[i + 2]) / 3;
        for (let c = 0; c < 3; c++) px[i + c] = (m + (px[i + c] - m) * 1.22 - 128) * 1.05 + 128;
      }
      if (dark[y * sw + x]) { px[i] *= 0.6; px[i + 1] *= 0.6; px[i + 2] *= 0.62; }
      const t = BAYER4[((gy0 + y) & 3) * 4 + ((gx0 + x) & 3)] * spread;
      const r = Math.min(255, Math.max(0, px[i] + t)), g = Math.min(255, Math.max(0, px[i + 1] + t)), b = Math.min(255, Math.max(0, px[i + 2] + t));
      const p = palette[lut[((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3)]];
      out[i] = p[0]; out[i + 1] = p[1]; out[i + 2] = p[2]; out[i + 3] = px[i + 3] > 127 ? 255 : 0;
    }
    await sharp(out, { raw: { width: sw, height: sh, channels: 4 } })
      .resize(info.width, info.height, { kernel: 'nearest' })
      .webp({ lossless: true, effort: 3 }).toFile(path.join(top, `${tx}_${ty}.webp`));
    onProgress(++done, cols * rows);
  }
  await buildPyramidFor(dst, W, H, maxLevel, { lossless: true });
  return { palette: palette.length, tiles: cols * rows };
}
