// Regions the default build refuses.
//
// Publishing maps of mainland China, Hong Kong, Macau and Taiwan is regulated (map review / 审图号,
// Surveying and Mapping Law, 公开地图内容表示规范), and OSM data there has not been reviewed by the
// authorities. Areas whose status is disputed are refused as well. Set CITYDIORAMA_ALLOW_RESTRICTED=1 to run
// locally at your own responsibility (see docs/COMPLIANCE.md).
import fs from 'node:fs';

const { rings } = JSON.parse(fs.readFileSync(new URL('./restricted.json', import.meta.url), 'utf8'));

// Extra boxes [south, west, north, east] for islands and disputed areas not in the rings above.
const EXTRA_BOXES = [
  [15.5, 110.5, 17.5, 113.0], // Paracel Islands
  [7.5, 111.5, 11.7, 116.5], // Spratly Islands
  [26.6, 91.5, 29.5, 97.5], // Arunachal Pradesh / South Tibet
  [34.0, 77.8, 36.0, 80.5], // Aksai Chin
];

// Buffer in degrees (~5 km) so areas right at a border are refused too.
const BUFFER = 0.05;

function pointInRing([x, y], ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function boxesOverlap(a, b) {
  return a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];
}

/** True if the bbox [south, west, north, east] touches a restricted region. */
export function isRestricted(bbox) {
  const [s, w, n, e] = [bbox[0] - BUFFER, bbox[1] - BUFFER, bbox[2] + BUFFER, bbox[3] + BUFFER];
  if (EXTRA_BOXES.some((b) => boxesOverlap([s, w, n, e], b))) return true;
  const probes = [];
  for (let i = 0; i <= 4; i++) for (let j = 0; j <= 4; j++) probes.push([w + ((e - w) * i) / 4, s + ((n - s) * j) / 4]);
  for (const ring of rings) {
    if (probes.some((p) => pointInRing(p, ring))) return true;
    if (ring.some(([x, y]) => x >= w && x <= e && y >= s && y <= n)) return true;
  }
  return false;
}

export function assertAllowedRegion(bbox) {
  if (isRestricted(bbox) && process.env.CITYDIORAMA_ALLOW_RESTRICTED !== '1') {
    throw new Error(
      'This area is in or next to mainland China, Hong Kong, Macau, Taiwan or a disputed area. ' +
        'Public maps there need an official map review, so the default build refuses it. See docs/COMPLIANCE.md.'
    );
  }
}
