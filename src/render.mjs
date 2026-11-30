// Drive the browser renderer: render every tile of the full-resolution image, then build a Deep Zoom (DZI) pyramid.
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { chromium } from 'playwright-core';
import { serve } from './serve.mjs';

export const TILE = 512;
const MARGIN = 24;
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

// Use CITYDIORAMA_CHROME, else the newest Chromium already in the Playwright cache, else Playwright's default.
async function findChrome() {
  if (process.env.CITYDIORAMA_CHROME) return process.env.CITYDIORAMA_CHROME;
  const home = process.env.HOME || '';
  const cache = process.env.PLAYWRIGHT_BROWSERS_PATH ||
    (process.platform === 'darwin' ? path.join(home, 'Library/Caches/ms-playwright') : path.join(home, '.cache/ms-playwright'));
  const dirs = (await fs.readdir(cache).catch(() => [])).filter((d) => /^chromium-\d+$/.test(d))
    .sort((a, b) => +b.split('-')[1] - +a.split('-')[1]);
  const candidates = [
    'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
    'chrome-mac/Chromium.app/Contents/MacOS/Chromium',
    'chrome-mac-arm64/Chromium.app/Contents/MacOS/Chromium',
    'chrome-linux/chrome', 'chrome-linux64/chrome',
  ];
  for (const d of dirs) for (const c of candidates) {
    const p = path.join(cache, d, c);
    if (await fs.access(p).then(() => true, () => false)) return p;
  }
  return undefined;
}

export async function launchBrowser() {
  const executablePath = await findChrome();
  return chromium.launch({
    executablePath,
    channel: executablePath ? undefined : process.env.CITYDIORAMA_CHROME_CHANNEL || 'chromium',
    args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--no-proxy-server'],
  });
}

export async function openRenderer(browser, port, mapId, style, scale) {
  const page = await browser.newPage({ viewport: { width: 800, height: 800 } });
  page.on('console', (m) => { if (m.type() === 'error') console.error('[page]', m.text()); });
  page.on('pageerror', (e) => console.error('[page]', e.message));
  await page.goto(`http://127.0.0.1:${port}/render/index.html`);
  await page.waitForFunction(() => window.citydioramaReady === true);
  const info = await page.evaluate(([b, s, k]) => window.citydiorama.init(b, s, k), [`/maps/${mapId}`, style, scale]);
  return { page, info };
}

export async function renderWindowPng(page, x, y, w, h, ss = 2) {
  // render a square window with a margin, supersampled, then downscale and crop
  const size = Math.max(w, h) + MARGIN * 2;
  const b64 = await page.evaluate(([a, b, c, d]) => window.citydiorama.renderWindow(a, b, c, d), [x - MARGIN, y - MARGIN, size, ss]);
  const big = sharp(Buffer.from(b64, 'base64'), { raw: { width: size * ss, height: size * ss, channels: 4 } });
  const small = ss > 1 ? await big.resize(size, size, { kernel: 'lanczos3' }).raw().toBuffer() : await big.raw().toBuffer();
  return sharp(small, { raw: { width: size, height: size, channels: 4 } }).extract({ left: MARGIN, top: MARGIN, width: w, height: h });
}

export async function renderMap({ mapId, style = 'day', scale = 6, onProgress = () => {} }) {
  const { server, port } = await serve(ROOT);
  const browser = await launchBrowser();
  try {
    const { page, info } = await openRenderer(browser, port, mapId, style, scale);
    const { imageW: W, imageH: H } = info;
    const maxLevel = Math.ceil(Math.log2(Math.max(W, H)));
    const outDir = path.join(ROOT, 'maps', mapId, 'tiles', style);
    await fs.rm(outDir, { recursive: true, force: true });
    const levelDir = (l) => path.join(outDir, 'map_files', String(l));
    await fs.mkdir(levelDir(maxLevel), { recursive: true });
    const cols = Math.ceil(W / TILE), rows = Math.ceil(H / TILE);
    let done = 0;
    for (let ty = 0; ty < rows; ty++) {
      for (let tx = 0; tx < cols; tx++) {
        const w = Math.min(TILE, W - tx * TILE), h = Math.min(TILE, H - ty * TILE);
        const img = await renderWindowPng(page, tx * TILE, ty * TILE, w, h);
        await img.webp({ quality: 90, alphaQuality: 100, effort: 4 }).toFile(path.join(levelDir(maxLevel), `${tx}_${ty}.webp`));
        onProgress(++done, cols * rows);
      }
    }
    await buildPyramid(outDir, W, H, maxLevel);
    await writeDzi(outDir, W, H);
    return { ...info, maxLevel, tiles: cols * rows };
  } finally {
    await browser.close();
    server.close();
  }
}

async function writeDzi(outDir, W, H) {
  await fs.writeFile(path.join(outDir, 'map.dzi'),
    `<?xml version="1.0" encoding="UTF-8"?>\n<Image xmlns="http://schemas.microsoft.com/deepzoom/2008" Format="webp" Overlap="0" TileSize="${TILE}">\n  <Size Width="${W}" Height="${H}"/>\n</Image>\n`);
}

async function buildPyramid(outDir, W, H, maxLevel) {
  let lw = W, lh = H;
  for (let l = maxLevel - 1; l >= 0; l--) {
    const pw = lw, ph = lh;
    lw = Math.ceil(lw / 2); lh = Math.ceil(lh / 2);
    const src = path.join(outDir, 'map_files', String(l + 1)), dst = path.join(outDir, 'map_files', String(l));
    await fs.mkdir(dst, { recursive: true });
    const cols = Math.ceil(lw / TILE), rows = Math.ceil(lh / TILE);
    for (let ty = 0; ty < rows; ty++) {
      for (let tx = 0; tx < cols; tx++) {
        const comps = [];
        for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
          const cx = tx * 2 + dx, cy = ty * 2 + dy;
          if (cx * TILE >= pw || cy * TILE >= ph) continue;
          comps.push({ input: path.join(src, `${cx}_${cy}.webp`), left: dx * TILE, top: dy * TILE });
        }
        const cw = Math.min(TILE * 2, pw - tx * TILE * 2), ch = Math.min(TILE * 2, ph - ty * TILE * 2);
        const big = await sharp({ create: { width: TILE * 2, height: TILE * 2, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
          .composite(comps).png().toBuffer();
        const tw = Math.ceil(cw / 2), th = Math.ceil(ch / 2);
        await sharp(big).extract({ left: 0, top: 0, width: cw, height: ch }).resize(tw, th, { kernel: 'lanczos3' })
          .webp({ quality: 88, alphaQuality: 100 })
          .toFile(path.join(dst, `${tx}_${ty}.webp`));
      }
    }
  }
}

/** Assemble one pyramid level into a single image (used for thumbnails, posters and videos). */
export async function assembleLevel(mapId, style, minWidth) {
  const dir = path.join(ROOT, 'maps', mapId, 'tiles', style);
  const dzi = await fs.readFile(path.join(dir, 'map.dzi'), 'utf8');
  const W = +dzi.match(/Width="(\d+)"/)[1], H = +dzi.match(/Height="(\d+)"/)[1];
  const maxLevel = Math.ceil(Math.log2(Math.max(W, H)));
  let level = maxLevel, w = W, h = H;
  while (level > 0 && Math.ceil(w / 2) >= minWidth) { level--; w = Math.ceil(w / 2); h = Math.ceil(h / 2); }
  const comps = [];
  for (let ty = 0; ty * TILE < h; ty++) for (let tx = 0; tx * TILE < w; tx++)
    comps.push({ input: path.join(dir, 'map_files', String(level), `${tx}_${ty}.webp`), left: tx * TILE, top: ty * TILE });
  const img = await sharp({ create: { width: w, height: h, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite(comps).png().toBuffer();
  return { img, width: w, height: h, scale: w / W };
}

export async function makeThumb(mapId, style, bg) {
  const { img } = await assembleLevel(mapId, style, 1600);
  await sharp(img).flatten({ background: bg }).resize(1200, 800, { fit: 'cover', position: 'centre' })
    .webp({ quality: 84 }).toFile(path.join(ROOT, 'maps', mapId, `thumb-${style}.webp`));
}

/** Build the lower pyramid levels and the .dzi for a folder whose top level is already written. */
export async function buildPyramidFor(outDir, W, H, maxLevel) {
  await buildPyramid(outDir, W, H, maxLevel);
  await writeDzi(outDir, W, H);
}
