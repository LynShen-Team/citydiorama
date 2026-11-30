#!/usr/bin/env node
// citydiorama CLI: place or bbox → detailed city-model map (Deep Zoom tiles), posters and fly-over videos.
import fs from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { geocode, fetchOsm } from '../src/fetch.mjs';
import { buildScene } from '../src/scene.mjs';
import { renderMap, makeThumb } from '../src/render.mjs';
import { STYLES } from '../render/styles.js';
import { assertAllowedRegion } from '../src/regions.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const HELP = `citydiorama — turn any place into a detailed city model (diorama)

Usage
  citydiorama build   --id <map-id> (--place "<name>" [--size 1500] | --bbox s,w,n,e) [--title "..."] [--styles day,dusk,night,snow] [--scale 6]
  citydiorama fetch   --id <map-id> (--place ... | --bbox ...)
  citydiorama scene   --id <map-id>
  citydiorama render  --id <map-id> [--styles ...] [--scale 6]
  citydiorama poster  --id <map-id> [--style day] [--width 4800]
  citydiorama video   --id <map-id> [--style night] [--seconds 20]
  citydiorama pixel   [--id <map-id>]           pixel-art versions of every look (tiles/px-<look>)
  citydiorama pick    [--id <map-id>]           rebuild click targets (maps/<id>/pick.json)
  citydiorama gallery                      rebuild maps/index.json for the web viewer

Maps are written to maps/<map-id>/. Map data © OpenStreetMap contributors (ODbL).`;

const { values: o, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    id: { type: 'string' }, place: { type: 'string' }, bbox: { type: 'string' }, size: { type: 'string', default: '1500' },
    title: { type: 'string' }, styles: { type: 'string', default: Object.keys(STYLES).join(',') },
    style: { type: 'string' }, scale: { type: 'string', default: '6' }, width: { type: 'string' },
    seconds: { type: 'string' }, help: { type: 'boolean', short: 'h' },
  },
});
const cmd = positionals[0];
if (!cmd || o.help) { console.log(HELP); process.exit(0); }

const mapDir = (id) => path.join(ROOT, 'maps', id);
const readMeta = async (id) => JSON.parse(await fs.readFile(path.join(mapDir(id), 'meta.json'), 'utf8'));
const writeMeta = (id, meta) => fs.writeFile(path.join(mapDir(id), 'meta.json'), JSON.stringify(meta, null, 2));
function need(v, name) { if (!v) { console.error(`--${name} is required\n\n${HELP}`); process.exit(1); } return v; }

async function cmdFetch() {
  const id = need(o.id, 'id');
  let bbox;
  if (o.bbox) bbox = o.bbox.split(',').map(Number);
  else bbox = await geocode(need(o.place, 'place'), +o.size);
  assertAllowedRegion(bbox);
  console.log(`fetching OSM data for ${id} …`);
  await fetchOsm(bbox, mapDir(id));
  const meta = { id, title: o.title || o.place || id, bbox, created: new Date().toISOString().slice(0, 10), styles: [],
    attribution: '© OpenStreetMap contributors' };
  await writeMeta(id, meta);
  return meta;
}

async function cmdScene() {
  const id = need(o.id, 'id');
  const meta = await readMeta(id);
  const osm = JSON.parse(await fs.readFile(path.join(mapDir(id), 'osm.json'), 'utf8'));
  const stats = await buildScene(osm, meta.bbox, mapDir(id));
  console.log(`scene: ${stats.buildings} buildings, ${stats.trees} trees, ${Math.round(stats.W)}×${Math.round(stats.H)} m`);
  meta.stats = { buildings: stats.buildings, trees: stats.trees, widthM: Math.round(stats.W), heightM: Math.round(stats.H) };
  await writeMeta(id, meta);
}

async function cmdRender() {
  const id = need(o.id, 'id');
  const meta = await readMeta(id);
  const styles = (o.style || o.styles).split(',').filter((s) => STYLES[s]);
  meta.styles = meta.styles || [];
  for (const style of styles) {
    const t0 = Date.now();
    const info = await renderMap({
      mapId: id, style, scale: +o.scale,
      onProgress: (d, n) => process.stdout.write(`\r${style}: tile ${d}/${n}`),
    });
    console.log(`\r${style}: ${info.imageW}×${info.imageH} px, ${info.tiles} tiles, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
    meta.image = { width: info.imageW, height: info.imageH, scale: +o.scale };
    if (!meta.styles.includes(style)) meta.styles.push(style);
    await writeMeta(id, meta);
    await makeThumb(id, style, STYLES[style].background);
  }
  await cmdPick();
  await cmdPixel();
}

async function cmdPixel() {
  const { pixelateStyle } = await import('../src/pixelate.mjs');
  for (const id of o.id ? [o.id] : await fs.readdir(path.join(ROOT, 'maps'))) {
    const meta = await readMeta(id).catch(() => null);
    if (!meta?.styles?.length) continue;
    const base = meta.styles.filter((s) => !s.startsWith('px-'));
    for (const st of (o.style ? [o.style] : base)) {
      const t0 = Date.now();
      await pixelateStyle(mapDir(id), st, { onProgress: (d, n) => process.stdout.write(`\r${id} px-${st}: ${d}/${n}`) });
      console.log(`\r${id} px-${st}: ${((Date.now() - t0) / 1000).toFixed(0)} s      `);
      await makeThumb(id, `px-${st}`, STYLES[st].background);
    }
    meta.styles = [...base, ...base.map((s) => `px-${s}`)];
    await writeMeta(id, meta);
  }
  await cmdGallery();
}

async function cmdPick() {
  const { writePick } = await import('../src/pick.mjs');
  for (const id of o.id ? [o.id] : await fs.readdir(path.join(ROOT, 'maps'))) {
    const meta = await readMeta(id).catch(() => null);
    if (!meta?.image) continue;
    const r = await writePick(mapDir(id), meta.image.scale);
    if (Math.abs(r.imageW - meta.image.width) > 1 || Math.abs(r.imageH - meta.image.height) > 1) console.warn(`${id}: projection mismatch ${r.imageW}×${r.imageH} vs ${meta.image.width}×${meta.image.height}`);
    console.log(`${id}: ${r.count} clickable buildings`);
  }
}

async function cmdGallery() {
  const dir = path.join(ROOT, 'maps');
  const out = [];
  for (const id of (await fs.readdir(dir)).sort()) {
    try {
      if (!(await fs.stat(path.join(dir, id))).isDirectory()) continue;
      const m = JSON.parse(await fs.readFile(path.join(dir, id, 'meta.json'), 'utf8'));
      if (m.styles?.length) out.push({ id: m.id, title: m.title, title_zh: m.title_zh, subtitle: m.subtitle || '', subtitle_zh: m.subtitle_zh, hero: m.hero, styles: m.styles, image: m.image, stats: m.stats, created: m.created });
    } catch { /* not a map */ }
  }
  await fs.writeFile(path.join(dir, 'index.json'), JSON.stringify({ maps: out }, null, 2));
}

const run = {
  fetch: cmdFetch, scene: cmdScene, render: cmdRender, gallery: cmdGallery,
  build: async () => {
    await cmdFetch(); await cmdScene();
    const meta = await readMeta(o.id); meta.styles = ['day', 'dusk', 'night', 'snow']; await writeMeta(o.id, meta);
    await cmdGallery();
  },
  pick: cmdPick,
  pixel: cmdPixel,
  thumbs: async () => {
    for (const id of o.id ? [o.id] : (await fs.readdir(path.join(ROOT, 'maps')))) {
      const meta = await readMeta(id).catch(() => null);
      if (!meta?.styles?.length) continue;
      for (const st of meta.styles) await makeThumb(id, st, STYLES[st].background);
    }
  },
  poster: async () => (await import('../src/poster.mjs')).makePoster({ mapId: need(o.id, 'id'), style: o.style || 'day', width: +(o.width || 4800) }),
  video: async () => (await import('../src/video.mjs')).makeVideo({ mapId: need(o.id, 'id'), style: o.style || 'day', seconds: +(o.seconds || 20) }),
}[cmd];
if (!run) { console.error(`unknown command: ${cmd}\n\n${HELP}`); process.exit(1); }
await run();
