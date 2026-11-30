// Click targets for the web viewer: each building's outline as it appears in the rendered image,
// plus the public OSM facts shown in its info card. Uses the same camera as render/render.js.
import fs from 'node:fs/promises';
import path from 'node:path';

export const ELEV = (42 * Math.PI) / 180;
export const AZIM = Math.PI / 4;
export const SLAB = 14;

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = (a) => { const l = Math.hypot(...a); return a.map((v) => v / l); };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

export function camera(scene, scale) {
  const W = scene.widthM, H = scene.heightM;
  const maxH = scene.buildings.reduce((m, b) => Math.max(m, b.h), 0);
  const dir = [Math.sin(AZIM) * Math.cos(ELEV), Math.sin(ELEV), Math.cos(AZIM) * Math.cos(ELEV)];
  const right = norm(cross([0, 1, 0], dir));
  const up = cross(dir, right);
  let rmin = Infinity, rmax = -Infinity, umin = Infinity, umax = -Infinity;
  for (const x of [0, W]) for (const z of [0, -H]) for (const y of [-SLAB, maxH + 6]) {
    const p = [x, y, z];
    rmin = Math.min(rmin, dot(p, right)); rmax = Math.max(rmax, dot(p, right));
    umin = Math.min(umin, dot(p, up)); umax = Math.max(umax, dot(p, up));
  }
  rmin = Math.floor(rmin * scale) / scale;
  umax = Math.ceil(umax * scale) / scale;
  return {
    dir, imageW: Math.ceil((rmax - rmin) * scale), imageH: Math.ceil((umax - umin) * scale),
    // world (x east, y north, z up) → image pixel
    project: (x, y, z) => { const p = [x, z, -y]; return [(dot(p, right) - rmin) * scale, (umax - dot(p, up)) * scale]; },
  };
}

function hull(pts) {
  pts = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const c = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [], hi = [];
  for (const p of pts) { while (lo.length >= 2 && c(lo.at(-2), lo.at(-1), p) <= 0) lo.pop(); lo.push(p); }
  for (const p of pts.reverse()) { while (hi.length >= 2 && c(hi.at(-2), hi.at(-1), p) <= 0) hi.pop(); hi.push(p); }
  return lo.slice(0, -1).concat(hi.slice(0, -1));
}

export async function writePick(mapDir, scale) {
  const scene = JSON.parse(await fs.readFile(path.join(mapDir, 'scene.json'), 'utf8'));
  const cam = camera(scene, scale);
  const out = [];
  for (const b of scene.buildings) {
    const ring = b.r[0];
    const pts = [];
    let cx = 0, cy = 0;
    for (const [x, y] of ring) {
      pts.push(cam.project(x, y, b.b), cam.project(x, y, b.h));
      cx += x; cy += y;
    }
    cx /= ring.length; cy /= ring.length;
    const hp = hull(pts).map(([x, y]) => [Math.round(x), Math.round(y)]);
    const depth = dot([cx, (b.b + b.h) / 2, -cy], cam.dir);
    out.push({ p: hp.flat(), d: +depth.toFixed(1), i: b.i || {} });
  }
  await fs.writeFile(path.join(mapDir, 'pick.json'), JSON.stringify({ w: cam.imageW, h: cam.imageH, b: out }));
  return { count: out.length, imageW: cam.imageW, imageH: cam.imageH };
}
