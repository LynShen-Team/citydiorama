// Fetch OpenStreetMap data for a bounding box (or a geocoded place) via Overpass.
// Data © OpenStreetMap contributors, ODbL 1.0.
import fs from 'node:fs/promises';
import path from 'node:path';
import { assertAllowedRegion } from './regions.mjs';

const UA = process.env.CITYDIORAMA_USER_AGENT || 'citydiorama/0.1 (+https://github.com/LynShen-Team/citydiorama)';
const OVERPASS = process.env.OVERPASS_URL || 'https://overpass-api.de/api/interpreter';
const NOMINATIM = process.env.NOMINATIM_URL || 'https://nominatim.openstreetmap.org/search';

/** Geocode a place name with Nominatim. Returns [south, west, north, east]. */
export async function geocode(query, sizeMeters = 1500) {
  const url = `${NOMINATIM}?format=json&limit=1&q=${encodeURIComponent(query)}`;
  const res = await fetch(url, { headers: { 'User-Agent': UA } });
  if (!res.ok) throw new Error(`Nominatim HTTP ${res.status}`);
  const [hit] = await res.json();
  if (!hit) throw new Error(`Place not found: ${query}`);
  const lat = +hit.lat, lon = +hit.lon;
  const dLat = sizeMeters / 2 / 110540;
  const dLon = sizeMeters / 2 / (111320 * Math.cos((lat * Math.PI) / 180));
  return [lat - dLat, lon - dLon, lat + dLat, lon + dLon];
}

export function overpassQuery([s, w, n, e]) {
  const b = `(${s},${w},${n},${e})`;
  return `[out:json][timeout:180];
(
  way["building"]${b}; relation["building"]${b};
  way["highway"]${b};
  way["railway"]${b};
  way["natural"]${b}; relation["natural"]${b};
  node["natural"="tree"]${b};
  way["waterway"]${b};
  way["landuse"]${b}; relation["landuse"]${b};
  way["leisure"]${b}; relation["leisure"]${b};
  way["amenity"="parking"]${b};
  way["man_made"~"pier|breakwater"]${b};
  way["place"="square"]${b};
  way["area:highway"]${b};
);
out body;
>;
out skel qt;`;
}

export async function fetchOsm(bbox, outDir) {
  assertAllowedRegion(bbox);
  const body = new URLSearchParams({ data: overpassQuery(bbox) }).toString();
  const endpoints = OVERPASS.split(',').concat(process.env.OVERPASS_URL ? [] : ['https://overpass.private.coffee/api/interpreter']);
  let json, lastErr;
  for (let attempt = 0; attempt < 6 && !json; attempt++) {
    const url = endpoints[attempt % endpoints.length];
    try {
      const res = await fetch(url, {
        method: 'POST', body, signal: AbortSignal.timeout(240000),
        headers: { 'User-Agent': UA, 'Content-Type': 'application/x-www-form-urlencoded' },
      });
      if (res.ok) json = await res.json();
      else lastErr = new Error(`Overpass HTTP ${res.status} at ${url}`);
    } catch (err) { lastErr = err; }
    if (!json) await new Promise((r) => setTimeout(r, 5000 * 2 ** attempt));
  }
  if (!json) throw lastErr;
  await fs.mkdir(outDir, { recursive: true });
  await fs.writeFile(path.join(outDir, 'osm.json'), JSON.stringify(json));
  return json;
}
