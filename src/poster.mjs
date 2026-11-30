// Full-map poster: the whole map on a paper background with a title and the OSM attribution printed on it.
import path from 'node:path';
import sharp from 'sharp';
import fs from 'node:fs/promises';
import { assembleLevel } from './render.mjs';
import { STYLES } from '../render/styles.js';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

export async function makePoster({ mapId, style = 'day', width = 4800 }) {
  const meta = JSON.parse(await fs.readFile(path.join(ROOT, 'maps', mapId, 'meta.json'), 'utf8'));
  const pad = Math.round(width * 0.06);
  const inner = width - pad * 2;
  const { img, width: lw } = await assembleLevel(mapId, style, inner);
  const map = await sharp(img).resize({ width: Math.min(inner, lw), kernel: 'lanczos3' }).png().toBuffer();
  const { height: mh } = await sharp(map).metadata();
  const foot = Math.round(width * 0.1);
  const H = pad + mh + foot + Math.round(pad * 0.4);
  const st = STYLES[style];
  const dark = st.lit >= 1;
  const ink = dark ? '#ecebe8' : '#1c1b19', ink2 = dark ? '#a3a19c' : '#5c5953';
  const fs1 = Math.round(foot * 0.42), fs2 = Math.round(fs1 * 0.38);
  const y1 = pad + mh + Math.round(foot * 0.55), y2 = y1 + Math.round(fs2 * 1.9);
  const font = 'Helvetica Neue, Helvetica, PingFang SC, Arial, sans-serif';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${H}">
    <text x="${pad}" y="${y1}" font-family="${font}" font-weight="700" font-size="${fs1}" fill="${ink}">${esc(meta.title)}</text>
    <text x="${pad}" y="${y2}" font-family="${font}" font-size="${fs2}" fill="${ink2}">${esc(meta.subtitle || '')}</text>
    <text x="${width - pad}" y="${y2}" text-anchor="end" font-family="${font}" font-size="${fs2}" fill="${ink2}">Map data © OpenStreetMap contributors</text>
  </svg>`;
  const out = path.join(ROOT, 'maps', mapId, `poster-${style}.png`);
  await sharp({ create: { width, height: H, channels: 4, background: st.background } })
    .composite([{ input: map, left: pad, top: pad }, { input: Buffer.from(svg), left: 0, top: 0 }])
    .png({ compressionLevel: 9 }).toFile(out);
  console.log(`poster: ${out} (${width}×${H})`);
  return out;
}
