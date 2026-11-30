// Fly-over video: drive the web viewer frame by frame along a camera path and encode with ffmpeg.
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { serve } from './serve.mjs';
import { launchBrowser } from './render.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

// Default path: [x, y, zoom] with x/y as fractions of the image and zoom relative to the full view.
const DEFAULT_PATH = [[0.5, 0.5, 1], [0.45, 0.6, 3.5], [0.6, 0.55, 5], [0.5, 0.4, 3], [0.5, 0.5, 1]];

const ease = (t) => t * t * (3 - 2 * t);

function sample(pathPts, t) {
  const n = pathPts.length - 1;
  const f = Math.min(n - 1e-9, t * n), i = Math.floor(f), k = ease(f - i);
  const [x0, y0, z0] = pathPts[i], [x1, y1, z1] = pathPts[i + 1];
  return [x0 + (x1 - x0) * k, y0 + (y1 - y0) * k, Math.exp(Math.log(z0) + (Math.log(z1) - Math.log(z0)) * k)];
}

export async function makeVideo({ mapId, style = 'day', seconds = 20, fps = 30, width = 1920, height = 1080, out }) {
  const meta = JSON.parse(await fs.readFile(path.join(ROOT, 'maps', mapId, 'meta.json'), 'utf8'));
  const camPath = meta.videoPath || DEFAULT_PATH;
  const { server, port } = await serve(ROOT);
  const browser = await launchBrowser();
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'citydiorama-frames-'));
  out = out || path.join(ROOT, 'maps', mapId, `flyover-${style}.mp4`);
  try {
    const page = await browser.newPage({ viewport: { width, height } });
    const T = { day: 't=12', dusk: 't=17.8', night: 't=22', snow: 't=12&snow=1' }[style] || 't=12';
    await page.goto(`http://127.0.0.1:${port}/web/map.html?m=${mapId}#${T}&x=0.5&y=0.5&z=1`);
    await page.waitForFunction(() => window.citydioramaViewer?.ready);
    await page.addStyleTag({ content: '.dock, .zoombar, .loadbar, .title a.back { display: none !important; }' });
    await page.evaluate(() => {
      const v = window.citydioramaViewer.viewer;
      v.animationTime = 0; v.blendTime = 0;
    });
    const frames = Math.round(seconds * fps);
    for (let f = 0; f < frames; f++) {
      const [x, y, z] = sample(camPath, f / (frames - 1));
      await page.evaluate(([x, y, z]) => {
        const v = window.citydioramaViewer.viewer, vp = v.viewport;
        const item = v.world.getItemAt(0);
        const aspect = item.source.dimensions.y / item.source.dimensions.x;
        vp.panTo(new OpenSeadragon.Point(x, y * aspect), true);
        vp.zoomTo(vp.getHomeZoom() * z, null, true);
        v.forceRedraw();
      }, [x, y, z]);
      await page.waitForFunction(() => {
        const v = window.citydioramaViewer.viewer;
        for (let i = 0; i < v.world.getItemCount(); i++) {
          const it = v.world.getItemAt(i);
          if (it.getOpacity() > 0 && !it.getFullyLoaded()) return false;
        }
        return true;
      }, null, { timeout: 30000 }).catch(() => {});
      await page.screenshot({ path: path.join(tmp, `${String(f).padStart(5, '0')}.png`) });
      if (f % 30 === 0) process.stdout.write(`\rframe ${f}/${frames}`);
    }
    process.stdout.write('\n');
    await new Promise((resolve, reject) => {
      const ff = spawn(process.env.FFMPEG || 'ffmpeg', ['-y', '-loglevel', 'error', '-framerate', String(fps), '-i', path.join(tmp, '%05d.png'),
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '20', '-preset', 'slow', '-movflags', '+faststart', out], { stdio: 'inherit' });
      ff.on('exit', (c) => (c === 0 ? resolve() : reject(new Error(`ffmpeg exited ${c}`))));
    });
    console.log(`video: ${out}`);
    return out;
  } finally {
    await browser.close();
    server.close();
    await fs.rm(tmp, { recursive: true, force: true });
  }
}
