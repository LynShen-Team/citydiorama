// Turn raw OSM JSON into a render scene: building prisms, trees, roof props and a ground class raster.
// Everything is in local metres: x east, y north, origin at the south-west corner of the bbox.
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';

export const RES = 0.25; // ground raster cell size in metres

export const G = {
  LAND: 0, GRASS: 1, WOOD: 2, SAND: 3, WATER: 4, PLAZA: 5, ROAD: 6, SIDEWALK: 7, RAIL: 8,
  PIER: 9, MARKING: 10, PARKING: 11, PITCH: 12, PATH: 13, ROADEDGE: 14,
};

// Features we never draw (public-map content rules: no military areas, no utility networks).
function isSensitive(t) {
  return !!(t.military || t.landuse === 'military' || t.power || t.man_made === 'pipeline' ||
    t.building === 'military' || t.building === 'bunker');
}

// Deterministic hash → [0,1)
export function hash01(n) {
  let x = Math.imul((n | 0) ^ 0x9e3779b9, 0x85ebca6b);
  x ^= x >>> 13; x = Math.imul(x, 0xc2b2ae35); x ^= x >>> 16;
  return (x >>> 0) / 4294967296;
}

function parseLength(v) {
  if (v == null) return null;
  const s = String(v).trim();
  let m = s.match(/^(\d+(?:\.\d+)?)\s*'\s*(?:(\d+(?:\.\d+)?)\s*")?$/);
  if (m) return +m[1] * 0.3048 + (m[2] ? +m[2] * 0.0254 : 0);
  m = s.match(/^(\d+(?:\.\d+)?)\s*(m|ft|feet)?/);
  if (!m) return null;
  return m[2] === 'ft' || m[2] === 'feet' ? +m[1] * 0.3048 : +m[1];
}

const LEVEL = 3.3;

function buildingHeight(t, seed) {
  let h = parseLength(t.height);
  if (h == null && t['building:levels'] != null) {
    const lv = parseFloat(t['building:levels']);
    if (!isNaN(lv)) h = lv * LEVEL + (parseFloat(t['roof:levels']) || 0) * LEVEL + 1;
  }
  const b = t.building;
  if (h == null) {
    const defaults = {
      house: 7, detached: 7, semidetached_house: 7, terrace: 9, garage: 3.5, garages: 3.5, shed: 3, hut: 3,
      apartments: 16, residential: 13, commercial: 13, office: 20, retail: 8, supermarket: 7, industrial: 9,
      warehouse: 9, church: 16, cathedral: 25, school: 11, hospital: 20, hotel: 24, parking: 12, train_station: 14,
      roof: 5, kiosk: 3, service: 4,
    };
    h = (defaults[b] ?? 10) * (0.85 + 0.3 * seed);
  }
  let minH = parseLength(t.min_height);
  if (minH == null && t['building:min_level'] != null) minH = parseFloat(t['building:min_level']) * LEVEL;
  if (b === 'roof' && minH == null) minH = Math.max(0, h - 1);
  return { h: Math.max(2.5, h), minH: Math.max(0, minH || 0) };
}

const SLOPED = new Set(['pyramidal', 'hipped', 'gabled', 'half-hipped', 'side_hipped', 'dome', 'onion', 'mansard',
  'gambrel', 'saltbox', 'cone', 'round', 'quadruple_saltbox']);
const HOUSES = new Set(['house', 'detached', 'semidetached_house', 'bungalow', 'cabin', 'farm', 'villa']);

// Height of a sloped roof (drawn as a pyramid/hip to the centroid), or 0 for flat.
function roofHeight(t, bodyH, area, seed, ringCount) {
  if (ringCount > 1) return 0;
  const shape = t['roof:shape'];
  const sloped = SLOPED.has(shape) || (!shape && HOUSES.has(t.building) && bodyH < 14 && seed < 0.85);
  if (!sloped) return 0;
  let rh = parseLength(t['roof:height']);
  if (rh == null && t['roof:levels'] != null) rh = parseFloat(t['roof:levels']) * LEVEL;
  if (rh == null) rh = shape === 'pyramidal' || shape === 'cone' ? Math.min(bodyH * 0.35, 0.7 * Math.sqrt(area))
    : shape === 'mansard' ? 2.5 : Math.min(6, 0.32 * Math.sqrt(area));
  return Math.max(0, Math.min(rh, bodyH));
}

function buildingKind(t, h) {
  const b = t.building;
  if (b === 'roof') return 5;
  if (['church', 'cathedral', 'chapel', 'civic', 'government', 'public', 'museum', 'university', 'school',
    'train_station', 'temple', 'mosque', 'synagogue'].includes(b) || t.historic) return 4;
  if (['industrial', 'warehouse', 'manufacture', 'hangar', 'garage', 'garages', 'shed', 'service', 'parking'].includes(b)) return 3;
  if (['house', 'detached', 'semidetached_house', 'terrace', 'apartments', 'residential', 'dormitory'].includes(b)) return 1;
  if (h > 45 || ['office', 'commercial', 'hotel', 'hospital'].includes(b)) return 2;
  return 0;
}

// ---------- multipolygon assembly ----------
function joinWays(ways) {
  const rings = [];
  const pool = ways.map((w) => w.slice());
  while (pool.length) {
    let ring = pool.shift();
    let guard = 0;
    while (ring[0] !== ring[ring.length - 1] && guard++ < 10000) {
      const end = ring[ring.length - 1];
      const i = pool.findIndex((w) => w[0] === end || w[w.length - 1] === end);
      if (i < 0) break;
      const w = pool.splice(i, 1)[0];
      ring = ring.concat(w[0] === end ? w.slice(1) : w.slice(0, -1).reverse());
    }
    if (ring.length >= 4 && ring[0] === ring[ring.length - 1]) rings.push(ring);
  }
  return rings;
}

function ringArea(r) {
  let a = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j][0] + r[i][0]) * (r[j][1] - r[i][1]);
  return a / 2;
}

function pointInRing([x, y], ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

// ---------- raster ----------
// Raster over [ox, ox + w·res] × [oy, oy + h·res] metres. Row 0 is the north edge.
class Raster {
  constructor(ox, oy, w, h, res) { Object.assign(this, { ox, oy, w, h, res }); this.a = new Uint8Array(w * h); }
  // Even-odd scanline fill at cell centres. rings in metres.
  fillPolygon(rings, v, arr = this.a) {
    const { ox, oy, w, h, res } = this;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const r of rings) for (const p of r) {
      if (p[0] < minX) minX = p[0]; if (p[0] > maxX) maxX = p[0]; if (p[1] < minY) minY = p[1]; if (p[1] > maxY) maxY = p[1];
    }
    if (maxX < ox || minX > ox + w * res || maxY < oy || minY > oy + h * res) return;
    const r0 = Math.max(0, Math.floor((minY - oy) / res)), r1 = Math.min(h - 1, Math.ceil((maxY - oy) / res));
    const xs = [];
    for (let row = r0; row <= r1; row++) {
      const y = oy + (row + 0.5) * res;
      xs.length = 0;
      for (const r of rings) {
        for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
          const [x1, y1] = r[j], [x2, y2] = r[i];
          if (y1 > y !== y2 > y) xs.push(x1 + ((y - y1) * (x2 - x1)) / (y2 - y1));
        }
      }
      xs.sort((p, q) => p - q);
      const base = (h - 1 - row) * w;
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const c0 = Math.max(0, Math.ceil((xs[k] - ox) / res - 0.5)), c1 = Math.min(w - 1, Math.floor((xs[k + 1] - ox) / res - 0.5));
        for (let c = c0; c <= c1; c++) arr[base + c] = v;
      }
    }
  }
  thickLine(pts, width, v, arr = this.a, joins = true) {
    const hw = width / 2;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of pts) { if (p[0] < x0) x0 = p[0]; if (p[0] > x1) x1 = p[0]; if (p[1] < y0) y0 = p[1]; if (p[1] > y1) y1 = p[1]; }
    if (x1 + hw < this.ox || x0 - hw > this.ox + this.w * this.res || y1 + hw < this.oy || y0 - hw > this.oy + this.h * this.res) return;
    for (let i = 0; i + 1 < pts.length; i++) {
      const [x1, y1] = pts[i], [x2, y2] = pts[i + 1];
      const dx = x2 - x1, dy = y2 - y1, L = Math.hypot(dx, dy) || 1;
      const nx = (-dy / L) * hw, ny = (dx / L) * hw;
      this.fillPolygon([[[x1 + nx, y1 + ny], [x2 + nx, y2 + ny], [x2 - nx, y2 - ny], [x1 - nx, y1 - ny]]], v, arr);
    }
    if (joins && width > 1.2) for (const p of pts) this.fillPolygon([circle(p, hw, 16)], v, arr);
  }
  idx(x, y) {
    const c = Math.floor((x - this.ox) / this.res), r = this.h - 1 - Math.floor((y - this.oy) / this.res);
    if (c < 0 || r < 0 || c >= this.w || r >= this.h) return -1;
    return r * this.w + c;
  }
  get(x, y, arr = this.a) { const i = this.idx(x, y); return i < 0 ? -1 : arr[i]; }
}

// Sutherland–Hodgman clip of a closed ring (first point repeated at the end) to [0,W]×[0,H].
function clipRing(ring, W, H) {
  let pts = ring.slice(0, -1);
  const edges = [
    [(p) => p[0] >= 0, (a, b) => { const t = (0 - a[0]) / (b[0] - a[0]); return [0, a[1] + t * (b[1] - a[1])]; }],
    [(p) => p[0] <= W, (a, b) => { const t = (W - a[0]) / (b[0] - a[0]); return [W, a[1] + t * (b[1] - a[1])]; }],
    [(p) => p[1] >= 0, (a, b) => { const t = (0 - a[1]) / (b[1] - a[1]); return [a[0] + t * (b[0] - a[0]), 0]; }],
    [(p) => p[1] <= H, (a, b) => { const t = (H - a[1]) / (b[1] - a[1]); return [a[0] + t * (b[0] - a[0]), H]; }],
  ];
  for (const [inside, cut] of edges) {
    if (!pts.length) break;
    const out = [];
    for (let i = 0; i < pts.length; i++) {
      const cur = pts[i], prev = pts[(i + pts.length - 1) % pts.length];
      if (inside(cur)) { if (!inside(prev)) out.push(cut(prev, cur)); out.push(cur); }
      else if (inside(prev)) out.push(cut(prev, cur));
    }
    pts = out;
  }
  return pts.length >= 3 ? [...pts, pts[0]] : [];
}

function circle([x, y], r, n) {
  const out = [];
  for (let i = 0; i < n; i++) out.push([x + r * Math.cos((i / n) * 2 * Math.PI), y + r * Math.sin((i / n) * 2 * Math.PI)]);
  return out;
}

function dashed(pts, dash, gap) {
  const out = [];
  let acc = 0;
  for (let i = 0; i + 1 < pts.length; i++) {
    const [x1, y1] = pts[i], [x2, y2] = pts[i + 1];
    const L = Math.hypot(x2 - x1, y2 - y1);
    let t = 0;
    while (t < L) {
      const phase = acc % (dash + gap);
      const step = Math.min(L - t, phase < dash ? dash - phase : dash + gap - phase);
      if (phase < dash) {
        const a = t / L, b = (t + step) / L;
        out.push([[x1 + (x2 - x1) * a, y1 + (y2 - y1) * a], [x1 + (x2 - x1) * b, y1 + (y2 - y1) * b]]);
      }
      t += step; acc += step;
    }
  }
  return out;
}

const ROAD_WIDTH = {
  motorway: 15, trunk: 14, primary: 13, secondary: 11, tertiary: 10, residential: 8, unclassified: 8,
  living_street: 6, service: 4.5, motorway_link: 7, trunk_link: 7, primary_link: 7, secondary_link: 7, tertiary_link: 7,
  pedestrian: 6, busway: 7,
};
const PATHS = new Set(['footway', 'path', 'cycleway', 'steps', 'bridleway', 'track', 'corridor']);

export const CHUNK = 1024; // chunk size in ground cells (256 m at 0.25 m)

const CAR_COLORS = 10; // palette size in the renderer

export async function buildScene(osm, bbox, outDir) {
  const [s, w, n, e] = bbox;
  const lat0 = (s + n) / 2;
  const kx = 111320 * Math.cos((lat0 * Math.PI) / 180), ky = 110540;
  const W = (e - w) * kx, H = (n - s) * ky;
  const proj = (lon, lat) => [(lon - w) * kx, (lat - s) * ky];

  const nodes = new Map(), ways = new Map(), rels = [];
  const treeNodes = [];
  for (const el of osm.elements) {
    if (el.type === 'node') {
      nodes.set(el.id, proj(el.lon, el.lat));
      if (el.tags?.natural === 'tree') treeNodes.push(el);
    } else if (el.type === 'way') ways.set(el.id, el);
    else if (el.type === 'relation') rels.push(el);
  }
  const wayPts = (wy) => (wy.nodes || []).map((id) => nodes.get(id)).filter(Boolean);
  const closedRing = (wy) => wy.nodes && wy.nodes.length >= 4 && wy.nodes[0] === wy.nodes[wy.nodes.length - 1];

  // Areas: [{rings (outer then holes, metres), tags, id}]
  const areas = [];
  for (const wy of ways.values()) if (wy.tags && closedRing(wy)) areas.push({ id: wy.id, osm: `way/${wy.id}`, tags: wy.tags, rings: [wayPts(wy)] });
  for (const r of rels) {
    if (!r.tags || (r.tags.type !== 'multipolygon' && r.tags.type !== 'building')) continue;
    const outers = [], inners = [];
    for (const m of r.members || []) {
      if (m.type !== 'way' || !ways.has(m.ref)) continue;
      (m.role === 'inner' ? inners : outers).push(ways.get(m.ref).nodes);
    }
    const toPts = (ring) => ring.map((id) => nodes.get(id)).filter(Boolean);
    const outerRings = joinWays(outers).map(toPts), innerRings = joinWays(inners).map(toPts);
    for (const o of outerRings) {
      const holes = innerRings.filter((h) => h.length && pointInRing(h[0], o));
      areas.push({ id: r.id * 7 + 3, osm: `relation/${r.id}`, tags: r.tags, rings: [o, ...holes] });
    }
  }

  // ---------- classify ----------
  const areaClass = (t) => {
    if (t.building || isSensitive(t)) return null;
    if (t.natural === 'water' || t.waterway === 'riverbank' || t.water || t.landuse === 'reservoir' || t.landuse === 'basin') return G.WATER;
    if (t.man_made === 'pier' || t.man_made === 'breakwater') return G.PIER;
    if (t.leisure === 'pitch' || t.leisure === 'track') return G.PITCH;
    if (t.natural === 'wood' || t.landuse === 'forest' || t.natural === 'scrub') return G.WOOD;
    if (t.natural === 'beach' || t.natural === 'sand' || t.landuse === 'construction' || t.landuse === 'brownfield') return G.SAND;
    if (['park', 'garden', 'golf_course', 'dog_park', 'playground', 'recreation_ground'].includes(t.leisure) ||
      ['grass', 'meadow', 'village_green', 'recreation_ground', 'cemetery', 'allotments'].includes(t.landuse) ||
      ['grassland', 'heath'].includes(t.natural)) return G.GRASS;
    if (t.amenity === 'parking' || t.parking) return G.PARKING;
    if (t.place === 'square' || t.highway === 'pedestrian' || t['area:highway'] || (t.area === 'yes' && t.highway)) return G.PLAZA;
    return null;
  };
  const ORDER = [G.GRASS, G.WOOD, G.SAND, G.PITCH, G.WATER, G.PARKING, G.PLAZA, G.PIER];
  const byClass = new Map(ORDER.map((c) => [c, []]));
  for (const a of areas) {
    const c = areaClass(a.tags);
    if (c != null && a.tags.area !== 'no') byClass.get(c).push(a);
  }
  for (const c of ORDER) byClass.get(c).sort((p, q) => Math.abs(ringArea(q.rings[0])) - Math.abs(ringArea(p.rings[0])));

  const lines = [...ways.values()].filter((wy) => wy.tags && !isSensitive(wy.tags));
  const roads = lines.filter((wy) => {
    const t = wy.tags;
    if (!t.highway || t.area === 'yes' || t.tunnel === 'yes' || t.tunnel === 'building_passage' || +t.layer < 0) return false;
    return ROAD_WIDTH[t.highway] != null || PATHS.has(t.highway);
  }).map((wy) => ({ wy, pts: wayPts(wy) }));
  const roadWidth = (t) => {
    const wv = parseLength(t.width);
    if (wv) return wv;
    const lanes = parseInt(t.lanes);
    if (lanes > 0 && ROAD_WIDTH[t.highway] && t.highway !== 'service') return Math.max(lanes * 3.2 + 1, 5);
    return ROAD_WIDTH[t.highway] ?? 2;
  };
  const isCar = (t) => ROAD_WIDTH[t.highway] != null && t.highway !== 'pedestrian';
  const hasSidewalk = (t) => isCar(t) && !['service', 'motorway', 'motorway_link', 'trunk_link'].includes(t.highway) && t.bridge !== 'yes';
  const rails = lines.filter((wy) => wy.tags.railway && wy.tags.tunnel !== 'yes' && !(+wy.tags.layer < 0) &&
    ['rail', 'light_rail', 'tram', 'subway', 'narrow_gauge', 'funicular'].includes(wy.tags.railway)).map((wy) => ({ wy, pts: wayPts(wy) }));
  const piers = lines.filter((wy) => wy.tags.man_made === 'pier' && !closedRing(wy)).map((wy) => ({ wy, pts: wayPts(wy) }));
  const coast = [...ways.values()].filter((wy) => wy.tags?.natural === 'coastline').map(wayPts);

  // ---------- crossings at junctions of car roads ----------
  const nodeUse = new Map();
  for (const r of roads) {
    if (!isCar(r.wy.tags) || r.wy.tags.highway === 'service') continue;
    for (const id of r.wy.nodes) nodeUse.set(id, (nodeUse.get(id) || 0) + 1);
  }
  const crossings = []; // [cx, cy, dirx, diry, roadWidth]
  const junctionWidth = new Map();
  for (const r of roads) {
    if (!isCar(r.wy.tags) || r.wy.tags.highway === 'service') continue;
    for (const id of r.wy.nodes) if (nodeUse.get(id) > 1) junctionWidth.set(id, Math.max(junctionWidth.get(id) || 0, roadWidth(r.wy.tags)));
  }
  for (const r of roads) {
    const t = r.wy.tags;
    if (!isCar(t) || t.highway === 'service' || !hasSidewalk(t)) continue;
    const ids = r.wy.nodes;
    for (let i = 0; i < ids.length; i++) {
      if (!(nodeUse.get(ids[i]) > 1)) continue;
      const p = nodes.get(ids[i]);
      for (const j of [i - 1, i + 1]) {
        if (j < 0 || j >= ids.length) continue;
        const q = nodes.get(ids[j]);
        if (!p || !q) continue;
        const L = Math.hypot(q[0] - p[0], q[1] - p[1]);
        const off = junctionWidth.get(ids[i]) / 2 + 2.6;
        if (L < off + 6) continue;
        const dx = (q[0] - p[0]) / L, dy = (q[1] - p[1]) / L;
        crossings.push([p[0] + dx * off, p[1] + dy * off, dx, dy, roadWidth(t)]);
      }
    }
  }

  // ---------- ground painter (same for the coarse and the fine rasters) ----------
  function paintGround(R, water) {
    for (const c of [G.GRASS, G.WOOD, G.SAND, G.PITCH, G.WATER]) for (const a of byClass.get(c)) R.fillPolygon(a.rings, c);
    if (water) for (let i = 0; i < water.length; i++) if (water[i]) R.a[i] = G.WATER;
    for (const c of [G.PARKING, G.PLAZA, G.PIER]) for (const a of byClass.get(c)) R.fillPolygon(a.rings, c);
    for (const p of piers) R.thickLine(p.pts, parseLength(p.wy.tags.width) || 6, G.PIER);
    for (const r of roads) if (hasSidewalk(r.wy.tags)) R.thickLine(r.pts, roadWidth(r.wy.tags) + 5, G.SIDEWALK);
    for (const r of roads) if (PATHS.has(r.wy.tags.highway)) R.thickLine(r.pts, r.wy.tags.highway === 'track' ? 3 : 2, G.PATH);
    for (const r of roads) if (r.wy.tags.highway === 'pedestrian') R.thickLine(r.pts, roadWidth(r.wy.tags), G.PLAZA);
    for (const r of roads) if (isCar(r.wy.tags) && hasSidewalk(r.wy.tags)) R.thickLine(r.pts, roadWidth(r.wy.tags) + 0.6, G.ROADEDGE);
    for (const r of roads) if (isCar(r.wy.tags)) R.thickLine(r.pts, roadWidth(r.wy.tags), G.ROAD);
    for (const r of rails) R.thickLine(r.pts, r.wy.tags.railway === 'tram' ? 1.6 : 3, G.RAIL, undefined, false);
    if (R.res > 0.5) return;
    for (const r of roads) {
      const t = r.wy.tags;
      if (!isCar(t) || t.highway === 'service' || roadWidth(t) < 7.5) continue;
      const oneway = t.oneway === 'yes';
      for (const seg of dashed(r.pts, oneway ? 3 : 4, oneway ? 6 : 3)) R.thickLine(seg, 0.18, G.MARKING, undefined, false);
    }
    for (const [cx, cy, dx, dy, rw] of crossings) {
      const px = -dy, py = dx;
      for (let k = -rw / 2 + 0.4; k <= rw / 2 - 0.4; k += 1.0) {
        const x = cx + px * k, y = cy + py * k;
        R.thickLine([[x - dx * 1.6, y - dy * 1.6], [x + dx * 1.6, y + dy * 1.6]], 0.5, G.MARKING, undefined, false);
      }
    }
  }

  function floodWater(R, extraSeeds) {
    if (!coast.length) return null;
    const barrier = new Uint8Array(R.w * R.h);
    for (const pts of coast) R.thickLine(pts, Math.max(1.6, R.res * 2.5), 1, barrier);
    const seeds = [...extraSeeds];
    for (const pts of coast) {
      for (let i = 0; i + 1 < pts.length; i++) {
        const [x1, y1] = pts[i], [x2, y2] = pts[i + 1];
        const L = Math.hypot(x2 - x1, y2 - y1);
        if (L < 4) continue;
        const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
        const off = Math.max(3, R.res * 4);
        seeds.push([mx + ((y2 - y1) / L) * off, my - ((x2 - x1) / L) * off]); // right-hand side = water
      }
    }
    const water = new Uint8Array(R.w * R.h);
    const stack = [];
    for (const [x, y] of seeds) {
      const i0 = R.idx(x, y);
      if (i0 < 0 || barrier[i0] || water[i0]) continue;
      water[i0] = 1; stack.push(i0);
      while (stack.length) {
        const j = stack.pop(), cx = j % R.w;
        if (cx > 0 && !water[j - 1] && !barrier[j - 1]) { water[j - 1] = 1; stack.push(j - 1); }
        if (cx < R.w - 1 && !water[j + 1] && !barrier[j + 1]) { water[j + 1] = 1; stack.push(j + 1); }
        if (j >= R.w && !water[j - R.w] && !barrier[j - R.w]) { water[j - R.w] = 1; stack.push(j - R.w); }
        if (j + R.w < water.length && !water[j + R.w] && !barrier[j + R.w]) { water[j + R.w] = 1; stack.push(j + R.w); }
      }
    }
    for (let i = 0; i < water.length; i++) if (barrier[i] && ((i % R.w > 0 && water[i - 1]) || water[i + 1] || water[i - R.w] || water[i + R.w])) water[i] = 1;
    return water;
  }

  // Coarse 1 m raster of the whole area: used for tree / car placement and as flood seeds for the fine chunks.
  const CW = Math.ceil(W), CH = Math.ceil(H);
  const coarse = new Raster(0, 0, CW, CH, 1);
  const coarseWater = floodWater(coarse, []);
  paintGround(coarse, coarseWater);

  // ---------- buildings ----------
  const buildings = [];
  const roofProps = [];
  const bmaskCoarse = new Uint8Array(CW * CH);
  const footprints = [];
  for (const a of areas) {
    const t = a.tags;
    if (!t.building || t.building === 'no' || isSensitive(t) || +t.layer < 0) continue;
    a.rings = a.rings.map((r) => clipRing(r, W, H)).filter((r, i) => (i > 0 ? r.length >= 4 : true));
    const outer = a.rings[0];
    if (outer.length < 4) continue;
    const area = Math.abs(ringArea(outer));
    if (area < 4) continue;
    const seed = hash01(a.id);
    const { h, minH } = buildingHeight(t, seed);
    if (h <= minH + 0.5) continue;
    const kind = buildingKind(t, h);
    const clean = (r, ccw) => {
      const p = r.slice(0, -1).map(([x, y]) => [Math.round(x * 100) / 100, Math.round(y * 100) / 100]);
      return (ringArea(p) > 0) === ccw ? p : p.reverse();
    };
    const rings = [clean(outer, true), ...a.rings.slice(1).map((r) => clean(r, false))];
    const rh = roofHeight(t, h - minH, area, seed, rings.length);
    const rec = { r: rings, h: +h.toFixed(2), b: +minH.toFixed(2), k: kind, s: +seed.toFixed(4) };
    // facts shown when the building is clicked (public OSM tags only)
    const info = { osm: a.osm, type: t.building };
    if (t.name) info.name = t.name;
    if (t['name:zh'] || t['name:zh-Hans']) info.name_zh = t['name:zh-Hans'] || t['name:zh'];
    if (t['name:en']) info.name_en = t['name:en'];
    if (t['building:levels']) info.levels = t['building:levels'];
    if (t.height) info.height = +h.toFixed(1); else info.estH = +h.toFixed(0);
    if (t.start_date) info.year = String(t.start_date).slice(0, 4);
    if (t['addr:street']) info.addr = [t['addr:housenumber'], t['addr:street']].filter(Boolean).join(' ');
    for (const k of ['amenity', 'shop', 'tourism', 'office', 'historic']) if (t[k]) info[k] = t[k];
    if (t.wikipedia) info.wikipedia = t.wikipedia;
    rec.i = info;
    if (rh > 0) rec.rh = +rh.toFixed(2);
    buildings.push(rec);
    if (minH < 2) { coarse.fillPolygon(a.rings, 1, bmaskCoarse); footprints.push(a.rings); }
    if (kind !== 5 && !(rh > 0) && area > 250 && h > 9) {
      const count = 1 + Math.floor(hash01(a.id + 17) * Math.min(5, area / 300));
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const [x, y] of outer) { minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y); }
      for (let i = 0, tries = 0; i < count && tries < 40; tries++) {
        const sz = 1.5 + hash01(a.id * 31 + tries) * Math.min(5, Math.sqrt(area) / 7);
        const x = minX + hash01(a.id * 13 + tries) * (maxX - minX), y = minY + hash01(a.id * 7 + tries * 3) * (maxY - minY);
        const corners = [[x - sz, y - sz], [x + sz, y - sz], [x + sz, y + sz], [x - sz, y + sz]];
        if (!corners.every((c) => pointInRing(c, outer)) || a.rings.slice(1).some((hr) => corners.some((c) => pointInRing(c, hr)))) continue;
        roofProps.push([+x.toFixed(2), +y.toFixed(2), +h.toFixed(2), +(sz * 2).toFixed(2), +(1 + hash01(a.id + tries) * 2.2).toFixed(2), i % 3]);
        i++;
      }
    }
  }
  const free = (x, y, cls) => {
    if (x < 1 || y < 1 || x > W - 1 || y > H - 1) return false;
    if (coarse.get(x, y, bmaskCoarse) === 1) return false;
    const c = coarse.get(x, y);
    return cls ? cls.includes(c) : true;
  };

  // ---------- trees: OSM trees, parks and woods, and street trees ----------
  const treeList = [];
  for (const el of treeNodes) {
    const [x, y] = proj(el.lon, el.lat);
    if (!free(x, y)) continue;
    treeList.push([+x.toFixed(2), +y.toFixed(2), +(2.2 + hash01(el.id) * 1.8).toFixed(2)]);
  }
  const STEP = 5.5;
  for (let gy = STEP / 2, iy = 0; gy < H; gy += STEP, iy++) {
    for (let gx = STEP / 2, ix = 0; gx < W; gx += STEP, ix++) {
      const sd = (ix * 73856093) ^ (iy * 19349663);
      const x = gx + (hash01(sd) - 0.5) * STEP * 0.9, y = gy + (hash01(sd + 1) - 0.5) * STEP * 0.9;
      const c = coarse.get(x, y);
      const p = c === G.WOOD ? 0.95 : c === G.GRASS ? 0.38 : 0;
      if (!p || hash01(sd + 2) > p || !free(x, y)) continue;
      treeList.push([+x.toFixed(2), +y.toFixed(2), +(2.4 + hash01(sd + 3) * 2.4).toFixed(2)]);
    }
  }
  const hasOsmStreetTrees = treeNodes.length > 200;
  for (const r of roads) {
    const t = r.wy.tags;
    if (hasOsmStreetTrees || !hasSidewalk(t) || !['residential', 'tertiary', 'secondary', 'primary', 'living_street', 'unclassified'].includes(t.highway)) continue;
    const off = roadWidth(t) / 2 + 1.4;
    alongPolyline(r.pts, 9, (x, y, dx, dy, k) => {
      for (const side of [-1, 1]) {
        const sd = r.wy.id * 131 + k * 7 + (side > 0 ? 1 : 0);
        if (hash01(sd) > 0.55) continue;
        const tx = x - dy * off * side, ty = y + dx * off * side;
        if (!free(tx, ty, [G.SIDEWALK])) continue;
        treeList.push([+tx.toFixed(2), +ty.toFixed(2), +(1.8 + hash01(sd + 5) * 1.2).toFixed(2)]);
      }
    });
  }

  // ---------- street lamps along kerbs ----------
  const lamps = [];
  for (const r of roads) {
    const t = r.wy.tags;
    if (!hasSidewalk(t)) continue;
    const off = roadWidth(t) / 2 + 0.7;
    alongPolyline(r.pts, 26, (x, y, dx, dy, k) => {
      const side = k % 2 ? 1 : -1;
      const lx = x - dy * off * side, ly = y + dx * off * side;
      if (!free(lx, ly, [G.SIDEWALK, G.ROADEDGE])) return;
      lamps.push([+lx.toFixed(2), +ly.toFixed(2)]);
    }, 8);
  }

  // ---------- cars on roads and in car parks ----------
  const cars = []; // parked cars: [x, y, heading, colour, length]
  // Moving traffic: one polyline per lane and direction, cut into pieces of at most ~300 m.
  // [speedKmh, x0, y0, x1, y1, ...]; cars drive along it at runtime.
  const lanes = [];
  const SPEED = { motorway: 70, trunk: 60, primary: 45, secondary: 40, tertiary: 35, residential: 25, unclassified: 25,
    living_street: 15, service: 15, motorway_link: 40, trunk_link: 35, primary_link: 30, secondary_link: 30, tertiary_link: 25, busway: 35 };
  const inside = ([x, y]) => x > 0 && y > 0 && x < W && y < H;
  for (const r of roads) {
    const t = r.wy.tags;
    if (!isCar(t) || t.access === 'no' || (t.highway === 'service' && hash01(r.wy.id) > 0.25)) continue;
    const rw = roadWidth(t);
    const nLanes = Math.max(1, Math.min(6, parseInt(t.lanes) || Math.round(rw / 3.4)));
    const oneway = t.oneway === 'yes' || t.junction === 'roundabout';
    const speed = parseFloat(t.maxspeed) || SPEED[t.highway] || 30;
    for (let l = 0; l < nLanes; l++) {
      const off = -rw / 2 + (rw / nLanes) * (l + 0.5);
      const forward = oneway ? true : off >= 0; // right-hand traffic: lanes right of the way's direction go forward
      // offset polyline
      const pts = r.pts;
      const line = [];
      for (let i = 0; i < pts.length; i++) {
        const p0 = pts[Math.max(0, i - 1)], p1 = pts[Math.min(pts.length - 1, i + 1)];
        const dx = p1[0] - p0[0], dy = p1[1] - p0[1], L = Math.hypot(dx, dy) || 1;
        line.push([pts[i][0] + (dy / L) * off, pts[i][1] - (dx / L) * off]);
      }
      if (!forward) line.reverse();
      // keep the parts inside the map, cut into pieces
      let piece = [], len = 0;
      const flush = () => {
        if (piece.length >= 2 && len > 25) lanes.push([speed, ...piece.flatMap(([x, y]) => [+x.toFixed(1), +y.toFixed(1)])]);
        piece = []; len = 0;
      };
      for (let i = 0; i < line.length; i++) {
        if (!inside(line[i])) { flush(); continue; }
        if (piece.length) len += Math.hypot(line[i][0] - piece.at(-1)[0], line[i][1] - piece.at(-1)[1]);
        piece.push(line[i]);
        if (len > 300 && i < line.length - 1) { const last = piece.at(-1); flush(); piece = [last]; }
      }
      flush();
    }
  }
  for (const a of byClass.get(G.PARKING)) {
    const outer = a.rings[0];
    let best = 0, ang = 0;
    for (let i = 0; i + 1 < outer.length; i++) {
      const L = Math.hypot(outer[i + 1][0] - outer[i][0], outer[i + 1][1] - outer[i][1]);
      if (L > best) { best = L; ang = Math.atan2(outer[i + 1][1] - outer[i][1], outer[i + 1][0] - outer[i][0]); }
    }
    const ca = Math.cos(ang), sa = Math.sin(ang);
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const [x, y] of outer) { minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y); }
    const R2 = Math.hypot(maxX - minX, maxY - minY) / 2, mx = (minX + maxX) / 2, my = (minY + maxY) / 2;
    for (let u = -R2, iu = 0; u < R2; u += 2.6, iu++) {
      for (let v = -R2, iv = 0; v < R2; v += 6.2, iv++) {
        const x = mx + u * ca - v * sa, y = my + u * sa + v * ca;
        const sd = a.id * 31 + iu * 1013 + iv;
        if (hash01(sd) > 0.6 || !pointInRing([x, y], outer) || !free(x, y, [G.PARKING])) continue;
        cars.push([+x.toFixed(2), +y.toFixed(2), +(ang + Math.PI / 2 + (hash01(sd + 3) > 0.5 ? Math.PI : 0)).toFixed(3), Math.floor(hash01(sd + 1) * CAR_COLORS), 4.5]);
      }
    }
  }

  // ---------- fine ground chunks: R = class, G = contact shadow from buildings ----------
  const gw = Math.ceil(W / RES), gh = Math.ceil(H / RES);
  const chunksX = Math.ceil(gw / CHUNK), chunksY = Math.ceil(gh / CHUNK);
  await fs.rm(path.join(outDir, 'ground'), { recursive: true, force: true });
  await fs.mkdir(path.join(outDir, 'ground'), { recursive: true });
  const AO_R = 2.5; // metres
  for (let cy = 0; cy < chunksY; cy++) {
    for (let cx = 0; cx < chunksX; cx++) {
      const ox = cx * CHUNK * RES, oy = cy * CHUNK * RES;
      const R = new Raster(ox, oy, CHUNK, CHUNK, RES);
      // seeds from the coarse water mask, away from the coastline
      const seeds = [];
      if (coarseWater) {
        for (let y = oy + 2; y < oy + CHUNK * RES; y += 8) for (let x = ox + 2; x < ox + CHUNK * RES; x += 8) {
          let ok = true;
          for (let d = -4; d <= 4 && ok; d += 2) for (let d2 = -4; d2 <= 4 && ok; d2 += 2) if (coarse.get(x + d, y + d2, coarseWater) !== 1) ok = false;
          if (ok) seeds.push([x, y]);
        }
      }
      paintGround(R, floodWater(R, seeds));
      // contact shadow: blurred building mask with a margin so neighbouring chunks agree
      const pad = Math.ceil(AO_R / RES);
      const M = new Raster(ox - pad * RES, oy - pad * RES, CHUNK + pad * 2, CHUNK + pad * 2, RES);
      for (const fp of footprints) M.fillPolygon(fp, 255);
      const blurred = boxBlur(M.a, M.w, M.h, pad);
      const out = Buffer.alloc(CHUNK * CHUNK * 3);
      for (let r = 0; r < CHUNK; r++) {
        for (let c = 0; c < CHUNK; c++) {
          const i = r * CHUNK + c, mi = (r + pad) * M.w + (c + pad);
          out[i * 3] = R.a[i];
          out[i * 3 + 1] = M.a[mi] ? 0 : blurred[mi];
        }
      }
      await sharp(out, { raw: { width: CHUNK, height: CHUNK, channels: 3 } }).png({ compressionLevel: 6 })
        .toFile(path.join(outDir, 'ground', `${cx}_${cy}.png`));
    }
  }

  // ---------- per-chunk object files for the live viewer ----------
  const CM = CHUNK * RES;
  const buckets = new Map();
  const bucket = (x, y) => {
    const k = `${Math.min(chunksX - 1, Math.max(0, Math.floor(x / CM)))}_${Math.min(chunksY - 1, Math.max(0, Math.floor(y / CM)))}`;
    if (!buckets.has(k)) buckets.set(k, { buildings: [], roofProps: [], trees: [], cars: [], lamps: [], lanes: [], labels: [] });
    return buckets.get(k);
  };
  buildings.forEach((b, i) => {
    b.id = i + 1;
    let cx = 0, cy = 0;
    for (const [x, y] of b.r[0]) { cx += x; cy += y; }
    cx /= b.r[0].length; cy /= b.r[0].length;
    const bk = bucket(cx, cy);
    bk.buildings.push(b);
    // landmark labels: named buildings, ranked by height and fame
    if (b.i?.name && b.h > 12) {
      const rank = b.h + (b.i.wikipedia ? 150 : 0) + (b.i.tourism ? 80 : 0) + (b.i.historic ? 40 : 0);
      bk.labels.push([+cx.toFixed(1), +cy.toFixed(1), +b.h.toFixed(1), b.id, Math.round(rank)]);
    }
  });
  for (const p of roofProps) bucket(p[0], p[1]).roofProps.push(p);
  for (const t of treeList) bucket(t[0], t[1]).trees.push(t);
  for (const c of cars) bucket(c[0], c[1]).cars.push(c);
  for (const l of lamps) bucket(l[0], l[1]).lamps.push(l);
  for (const ln of lanes) { const m = Math.floor((ln.length - 1) / 4) * 2 + 1; bucket(ln[m], ln[m + 1]).lanes.push(ln); }
  await fs.rm(path.join(outDir, 'chunks'), { recursive: true, force: true });
  await fs.mkdir(path.join(outDir, 'chunks'), { recursive: true });
  for (const [k, v] of buckets) await fs.writeFile(path.join(outDir, 'chunks', `${k}.json`), JSON.stringify(v));
  const maxH = buildings.reduce((m, b) => Math.max(m, b.h), 0);
  await fs.writeFile(path.join(outDir, 'world.json'), JSON.stringify({
    version: 3, widthM: +W.toFixed(2), heightM: +H.toFixed(2), res: RES, chunk: CHUNK, chunkM: CM, chunksX, chunksY, maxH,
    chunks: [...buckets.keys()], attribution: '© OpenStreetMap contributors',
  }));

  const scene = {
    version: 2,
    bbox, widthM: +W.toFixed(2), heightM: +H.toFixed(2), res: RES, chunk: CHUNK, chunksX, chunksY,
    buildings, roofProps, trees: treeList, cars, lamps,
    attribution: '© OpenStreetMap contributors',
  };
  await fs.writeFile(path.join(outDir, 'scene.json'), JSON.stringify(scene));
  await fs.rm(path.join(outDir, 'ground.png'), { force: true });
  return { buildings: buildings.length, trees: treeList.length, cars: cars.length, lanes: lanes.length, roofProps: roofProps.length, W, H };
}

// Walk a polyline, calling fn(x, y, dirx, diry, k) every `step` metres (skipping `skipEnds` metres at both ends).
function alongPolyline(pts, step, fn, skipEnds = 0) {
  let total = 0;
  const segs = [];
  for (let i = 0; i + 1 < pts.length; i++) {
    const L = Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]);
    segs.push([pts[i], pts[i + 1], L, total]);
    total += L;
  }
  let k = 0;
  for (let d = skipEnds + step / 2; d < total - skipEnds; d += step, k++) {
    const sg = segs.find((g) => d >= g[3] && d <= g[3] + g[2]);
    if (!sg || sg[2] < 1e-6) continue;
    const t = (d - sg[3]) / sg[2];
    const dx = (sg[1][0] - sg[0][0]) / sg[2], dy = (sg[1][1] - sg[0][1]) / sg[2];
    fn(sg[0][0] + (sg[1][0] - sg[0][0]) * t, sg[0][1] + (sg[1][1] - sg[0][1]) * t, dx, dy, k);
  }
}

// Separable box blur of an 8-bit mask, radius in cells. Returns contact-shadow strength 0..255.
function boxBlur(src, w, h, r) {
  const tmp = new Float32Array(w * h), out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    let acc = 0;
    for (let x = -r; x <= r; x++) acc += src[y * w + Math.min(w - 1, Math.max(0, x))];
    for (let x = 0; x < w; x++) {
      tmp[y * w + x] = acc / (2 * r + 1);
      acc += src[y * w + Math.min(w - 1, x + r + 1)] - src[y * w + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < w; x++) {
    let acc = 0;
    for (let y = -r; y <= r; y++) acc += tmp[Math.min(h - 1, Math.max(0, y)) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = Math.round(acc / (2 * r + 1));
      acc += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x];
    }
  }
  return out;
}
