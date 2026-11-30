// Card images for the home page, captured from the live viewer: maps/<id>/thumb-<look>.webp
// Usage: node scripts/thumbs.mjs [map-id ...]
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { serve } from '../src/serve.mjs';
import { launchBrowser } from '../src/render.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const LOOKS = { day: 't=12.5', dusk: 't=18.1', night: 't=21.5', snow: 'w=snow&t=12.5' };

const ids = process.argv.slice(2).length ? process.argv.slice(2) : (await fs.readdir(path.join(ROOT, 'maps'))).filter((d) => !d.includes('.'));
const { server, port } = await serve(ROOT);
const browser = await launchBrowser();
const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
for (const id of ids) {
  const meta = JSON.parse(await fs.readFile(path.join(ROOT, 'maps', id, 'meta.json'), 'utf8'));
  const world = JSON.parse(await fs.readFile(path.join(ROOT, 'maps', id, 'world.json'), 'utf8'));
  const [sx, sy] = meta.start || [0.5, 0.5];
  for (const [look, q] of Object.entries(LOOKS)) {
    const h = `x=${(sx * world.widthM).toFixed(0)}&y=${(sy * world.heightM).toFixed(0)}&d=${(Math.max(world.widthM, world.heightM) * 0.17).toFixed(0)}&yaw=45&p=40&${q}`;
    await page.goto('about:blank');
    await page.goto(`http://127.0.0.1:${port}/web/map.html?m=${id}#${h}`);
    await page.waitForFunction(() => window.citydioramaViewer?.ready);
    await page.addStyleTag({ content: '.hdr,.stats,.ctrl,.period,.timeline,.attrib,.loadbar,#labels,body.sandbox::after{display:none!important}' });
    // wait until every visible chunk is built and the grow-in animation is over
    await page.waitForFunction(() => { const w = window.citydioramaWorld; return w.pending && !w.pending.length && !w.loading && !w.buildQueue?.length; }, null, { timeout: 60000 });
    await page.waitForTimeout(2500);
    const png = await page.screenshot();
    await sharp(png).webp({ quality: 84 }).toFile(path.join(ROOT, 'maps', id, `thumb-${look}.webp`));
    console.log(id, look);
  }
}
await browser.close();
server.close();
