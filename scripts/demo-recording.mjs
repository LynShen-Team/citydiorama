// Record a screen capture of the website (home → map → time slider, snow, fly-over).
// Uses the Chrome DevTools screencast, so it needs no extra recorder.
// Usage: node scripts/demo-recording.mjs <map-id> <out.mp4>
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { serve } from '../src/serve.mjs';
import { launchBrowser } from '../src/render.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const [mapId = 'sf-downtown', out = path.join(ROOT, 'demo.mp4')] = process.argv.slice(2);
const W = 1440, H = 900;

const { server, port } = await serve(ROOT);
const browser = await launchBrowser();
const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'citydiorama-demo-'));
const ctx = await browser.newContext({ viewport: { width: W, height: H }, locale: process.env.DEMO_LOCALE || 'zh-CN' });
const page = await ctx.newPage();
const pause = (ms) => page.waitForTimeout(ms);

// ---- screencast ----
const frames = [];
const cdp = await ctx.newCDPSession(page);
cdp.on('Page.screencastFrame', async (f) => {
  const file = path.join(dir, `${String(frames.length).padStart(6, '0')}.jpg`);
  frames.push({ file, ts: f.metadata.timestamp });
  fs.writeFile(file, Buffer.from(f.data, 'base64'));
  await cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => {});
});

async function smoothWheel(x, y, total, steps = 14) {
  await page.mouse.move(x, y);
  for (let i = 0; i < steps; i++) { await page.mouse.wheel(0, total / steps); await pause(50); }
}
async function drag(x0, y0, x1, y1, ms = 900) {
  const steps = Math.round(ms / 16);
  await page.mouse.move(x0, y0); await page.mouse.down();
  for (let i = 1; i <= steps; i++) {
    const k = i / steps, e = k * k * (3 - 2 * k);
    await page.mouse.move(x0 + (x1 - x0) * e, y0 + (y1 - y0) * e); await pause(16);
  }
  await page.mouse.up();
}

await page.goto(`http://127.0.0.1:${port}/web/?t=${process.env.DEMO_T || 11}`);
await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 88, maxWidth: W, maxHeight: H, everyNthFrame: 1 });
await pause(6500);
await page.evaluate(() => window.scrollTo({ top: document.getElementById('wall').offsetTop - 40, behavior: 'smooth' }));
await pause(2600);
await page.hover(`.card[href*="m=${mapId}"]`);
await pause(900);
await page.click(`.card[href*="m=${mapId}"]`);
await page.waitForFunction(() => window.citydioramaViewer?.ready, null, { timeout: 30000 });
await page.evaluate(() => window.citydioramaViewer.setHours(11));
await pause(4200);
await smoothWheel(W * 0.46, H * 0.5, -1100);
await pause(1600);
await drag(W * 0.62, H * 0.55, W * 0.4, H * 0.45);
await pause(1400);
// scrub the time of day: 11:00 → 22:30
const box = await page.locator('#slider').boundingBox();
const at = (h) => box.x + (h / 24) * box.width;
await drag(at(11), box.y + box.height / 2, at(22.5), box.y + box.height / 2, 5200);
await pause(2200);
await drag(at(22.5), box.y + box.height / 2, at(12), box.y + box.height / 2, 1600);
await pause(800);
await page.click('#snow');
await pause(2600);
await page.click('#snow');
await pause(1400);
await page.click('#tour');
await pause(15000);
await page.click('#tour');
await pause(700);
await page.click('#share');
await pause(1800);
await cdp.send('Page.stopScreencast');
await pause(300);
await ctx.close();
await browser.close();
server.close();

// ---- encode: honour the real frame timing, output constant 30 fps ----
const list = frames.map((f, i) => {
  const next = frames[i + 1]?.ts ?? f.ts + 1 / 30;
  return `file '${f.file}'\nduration ${Math.max(1 / 120, next - f.ts).toFixed(4)}`;
}).join('\n') + `\nfile '${frames.at(-1).file}'\n`;
await fs.writeFile(path.join(dir, 'list.txt'), list);
await new Promise((resolve, reject) => {
  const ff = spawn(process.env.FFMPEG || 'ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', path.join(dir, 'list.txt'),
    '-vf', 'fps=30,format=yuv420p', '-c:v', 'libx264', '-crf', '19', '-preset', 'slow', '-movflags', '+faststart', out], { stdio: 'inherit' });
  ff.on('exit', (c) => (c === 0 ? resolve() : reject(new Error(`ffmpeg exited ${c}`))));
});
await fs.rm(dir, { recursive: true, force: true });
console.log(`demo: ${out} (${frames.length} frames)`);
