# citydiorama

**Turn any place into a live city sandbox you can pan, zoom, click and share.** Pick a downtown, a campus or your
neighbourhood: citydiorama pulls OpenStreetMap buildings and heights and builds a miniature model of it, with sun
and shadows, glass facades, street trees, parked and moving cars, lamps and zebra crossings. It renders the model
block by block into one seamless deep-zoom map, and exports posters and fly-over videos.

[简体中文](README.zh-CN.md) · **Live: https://lynshen-team.github.io/citydiorama/**

![San Francisco, day](docs/images/hero.jpg)

| Day | Golden hour | Night | Snow |
|---|---|---|---|
| ![](docs/images/day.jpg) | ![](docs/images/dusk.jpg) | ![](docs/images/night.jpg) | ![](docs/images/snow.jpg) |

## What you get

- **Any place, on a laptop.** A 2 × 2 km downtown (3,700 buildings, 3,000 trees, 4,000 cars) becomes an
  18,000 × 13,000 px map in about two minutes per look. No GPU server, no API key, no satellite imagery.
- **Rendered in blocks, merged without seams.** Each 512 px block is rendered on its own, at 2× supersampling,
  with its own sun-shadow map. Every detail is keyed to world coordinates and shadow maps sit on one fixed
  world grid, so neighbouring blocks match pixel for pixel. Map size is limited by disk, not memory.
- **Deep-zoom web viewer.** Drag and zoom like a map, from the whole district down to single windows and cars.
- **Share the exact view.** Links keep the look and the view (`map.html?m=sf-downtown#style=night&x=…`).
- **Pixel art or realistic.** Every map can also be shown as pixel art (4×4 art pixels, a 40-colour palette per look,
  ordered dithering and dark outlines, all aligned to one global grid so blocks still match) and the realistic render
  underneath. One switch in the viewer.
- **Click any building.** A card shows its name, type, height, floors, year, address and links to OpenStreetMap and
  Wikipedia; the outline is highlighted and the share link remembers it.
- **Looks.** Day, golden hour, night (lit windows, shopfronts, street lamps) and snow. Switching keeps your view.
- **Posters and fly-overs.** Save the current view as a PNG in the browser, or make a print poster and an MP4
  fly-over from the command line.
- **Map wall.** `web/index.html` lists every map you have built.
- **Live 3D for cities in China.** `web/cn.html` loads the official AMap 3D map live with your own key, in a
  model-like style. Nothing is stored or exported there (see [COMPLIANCE](docs/COMPLIANCE.md)).

## Quick start

Requires Node.js 20+ and Chromium (Playwright's, or set `CITYDIORAMA_CHROME`).

```bash
git clone https://github.com/LynShen-Team/citydiorama && cd citydiorama
npm install
npx playwright install chromium     # skip if you already have one
node bin/citydiorama.mjs build --id kyoto --title "Kyoto" --place "Kyoto Station" --size 1500
npm run serve                       # open http://127.0.0.1:8080/web/
```

Use `--bbox south,west,north,east` instead of `--place` for an exact area.

```bash
node bin/citydiorama.mjs poster --id kyoto --style night
node bin/citydiorama.mjs video  --id kyoto --style day --seconds 20   # needs ffmpeg
```

## The viewer is a game-style renderer

The web viewer is a live city sandbox in your browser (three.js): an orbit camera over a model board, moving
traffic (cars follow every OSM lane, with rush hours, congestion stats and headlights at night), weather (clear,
cloudy, rain, storm, snow, fog), a 24-hour timeline you can play at 60× or 600×, and floating landmark labels.
It renders the city live. The map is cut into 256 m chunks; only the chunks
around the camera are downloaded and built, and new ones grow out of the ground as you pan, like a game world.
The frame fills the whole window and is realistic by default; the optional pixel mode renders at a third of the screen resolution and posterises it with a
world-locked dither pattern and depth outlines; the sun, shadows, lit windows and street lamps follow the time
slider continuously. Drag to pan, scroll or pinch to zoom, Q / E to rotate, click a building for its card.

## How it works

```
place / bbox ─► Overpass (OSM) ─► scene: buildings, heights, roofs,      ─► three.js in headless Chromium ─► blocks ─► Deep Zoom pyramid ─► viewer
                                  ground chunks (0.25 m), trees, cars,      orthographic camera, PBR + sun
                                  lamps, crossings                          shadows + GTAO, 2× supersampling
```

1. **Fetch** (`src/fetch.mjs`): one Overpass query for buildings, roads, rail, water, land use and trees.
2. **Scene** (`src/scene.mjs`): projects to local metres; reads `height`, `building:levels`, `roof:shape`
   and fills in missing heights by building type. The ground is rasterised at 0.25 m in 512 m chunks: roads,
   kerbs, lane lines, zebra crossings at junctions, sidewalks, plazas, parks, piers and water. The sea is
   flood-filled from the coastline. It also places street trees, lamps, cars in lanes and car parks, and a
   contact shadow around every building.
3. **Render** (`render/render.js`): extrudes footprints and adds hip/pyramid roofs and rooftop plant.
   Facades (floors, windows, frames, shopfronts, curtain walls, lit windows at night) are generated in the
   shader from world position. Sun shadows and ambient occlusion are added, then the view is rendered block by
   block.
4. **Pyramid** (`src/render.mjs`): 512 px WebP tiles in Deep Zoom format, shown with OpenSeadragon.

A new look is a few colours and a sun position in `render/styles.js`.

## Data and licences

- Code: MIT.
- Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), ODbL. Rendered maps are
  *Produced Works*, so keep the attribution visible. The viewer, posters and videos all include it.
- No satellite imagery or 3D tiles are used; their terms forbid derived works.
- By default the tool refuses areas in or next to mainland China, Hong Kong, Macau, Taiwan and disputed areas,
  where public maps need official review. See [docs/COMPLIANCE.md](docs/COMPLIANCE.md).

Made by LynShen-Team
