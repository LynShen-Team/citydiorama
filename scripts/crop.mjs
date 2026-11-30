// Crop a region from a style's full-resolution tiles.
// Usage: node scripts/crop.mjs <map-id> <style> <x,y,w,h> <out.png> [outWidth]
import path from 'node:path';
import fs from 'node:fs/promises';
import sharp from 'sharp';
import { TILE } from '../src/render.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

export async function crop(mapId, style, [x, y, w, h], out, outWidth) {
  const dir = path.join(ROOT, 'maps', mapId, 'tiles', style);
  const dzi = await fs.readFile(path.join(dir, 'map.dzi'), 'utf8');
  const W = +dzi.match(/Width="(\d+)"/)[1], H = +dzi.match(/Height="(\d+)"/)[1];
  const level = Math.ceil(Math.log2(Math.max(W, H)));
  const comps = [];
  for (let ty = Math.floor(y / TILE); ty * TILE < y + h; ty++) {
    for (let tx = Math.floor(x / TILE); tx * TILE < x + w; tx++) {
      if (tx * TILE >= W || ty * TILE >= H) continue;
      comps.push({ input: path.join(dir, 'map_files', String(level), `${tx}_${ty}.webp`), left: tx * TILE - x, top: ty * TILE - y });
    }
  }
  const bg = { day: '#e9e6df', dusk: '#ebe3d8', snow: '#e6e9ec', night: '#0f1115' }[style] || '#e9e6df';
  // composite onto a canvas large enough for partial tiles, then cut the window
  const pad = TILE;
  const canvas = await sharp({ create: { width: w + pad * 2, height: h + pad * 2, channels: 4, background: bg } })
    .composite(comps.map((c) => ({ ...c, left: c.left + pad, top: c.top + pad }))).png().toBuffer();
  let img = sharp(canvas).extract({ left: pad, top: pad, width: w, height: h });
  if (outWidth) img = sharp(await img.png().toBuffer()).resize({ width: outWidth, kernel: outWidth > w ? 'nearest' : 'lanczos3' });
  await img.png({ compressionLevel: 9 }).toFile(out);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [mapId, style, rect, out, outWidth] = process.argv.slice(2);
  await crop(mapId, style, rect.split(',').map(Number), out, outWidth ? +outWidth : undefined);
  console.log(out);
}
