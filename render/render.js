// Realistic city-model renderer. Runs in a browser (headless Chromium during builds).
// Builds a 3D scene from scene.json + ground chunks and renders exact, seamless tiles of an orthographic view.
// Seamless means: everything that varies (facades, paving, noise) is keyed to world coordinates, and the sun
// shadow map is re-fitted per tile on a fixed world-space texel grid, so neighbouring tiles see identical shadows.
import * as THREE from 'three';
import { mergeGeometries } from '/node_modules/three/examples/jsm/utils/BufferGeometryUtils.js';
import { EffectComposer } from '/node_modules/three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from '/node_modules/three/examples/jsm/postprocessing/RenderPass.js';
import { GTAOPass } from '/node_modules/three/examples/jsm/postprocessing/GTAOPass.js';
import { OutputPass } from '/node_modules/three/examples/jsm/postprocessing/OutputPass.js';
import { STYLES, CAR_PALETTE } from './styles.js';

const SLAB = 14; // depth of the model base under the map, metres
export const ELEV = (42 * Math.PI) / 180;
const AZIM = Math.PI / 4;
const SHADOW_SIZE = 4096;
const SHADOW_TEXEL = 0.25; // metres

const col = (h) => new THREE.Color(h); // sRGB hex → linear (ColorManagement on)
const vecs = (arr) => arr.map((h) => { const c = col(h); return new THREE.Vector3(c.r, c.g, c.b); });

const NOISE = /* glsl */ `
  float hash(vec2 p) { p = fract(p * vec2(443.897, 441.423)); p += dot(p, p.yx + 19.19); return fract((p.x + p.y) * p.x); }
  float vnoise(vec2 p) {
    vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
  }
  float fbm(vec2 p) { return 0.5 * vnoise(p) + 0.3 * vnoise(p * 2.03 + 7.1) + 0.2 * vnoise(p * 4.11 + 3.3); }
`;

// ---------- objects (buildings, props, trees, cars, base) ----------
const OBJ_HEAD = /* glsl */ `
  uniform vec3 uWalls[56];
  uniform vec3 uRoofs[56];
  uniform vec3 uGlass;
  uniform vec3 uSkyRefl;
  uniform vec3 uTrees[4];
  uniform vec3 uSlab[2];
  uniform vec3 uCars[10];
  uniform float uLit;
  uniform float uSnow;
  varying vec4 vInfo;
  varying vec3 vWPos;
  varying vec3 vWNrm;
  ${NOISE}
  bool inR(float v, float a, float b) { return v >= a && v <= b; }
  void facade(inout vec3 c, inout float rough, inout float metal, inout vec3 emit) {
    int k = int(vInfo.x + 0.5);
    float seed = vInfo.y;
    vec3 n = normalize(vWNrm);
    vec3 P = vWPos;
    if (k == 7) {                                              // tree crown
      c = uTrees[int(fract(seed * 5.3) * 4.0)];
      c *= 0.78 + 0.34 * vnoise(P.xz * 1.7 + P.y * 1.3);
      c *= mix(0.75, 1.1, clamp(n.y * 0.5 + 0.5, 0.0, 1.0));
      if (uSnow > 0.5 && n.y > 0.3) c = mix(c, vec3(0.92, 0.94, 0.96), smoothstep(0.3, 0.6, n.y));
      rough = 0.95; return;
    }
    if (k == 8) { c = vec3(0.22, 0.16, 0.11); rough = 0.9; return; }
    if (k == 9) { c = P.y > -0.6 ? uSlab[0] * 1.08 : uSlab[0]; if (P.y < -SLAB_EDGE) c = uSlab[1]; rough = 0.95; return; }
    if (k == 10) { c = uCars[int(vInfo.z + 0.5)]; rough = 0.3; metal = 0.5; return; }
    if (k == 11) {
      if (n.y > 0.7) { c = uCars[int(vInfo.z + 0.5)]; rough = 0.3; metal = 0.5; }
      else { c = vec3(0.05, 0.06, 0.07); rough = 0.1; metal = 0.6; }
      return;
    }
    if (k == 12) { c = vec3(0.25); rough = 0.6; metal = 0.6; if (n.y > 0.5 && P.y > 5.0) { c = vec3(1.0, 0.92, 0.75); emit = uLit * vec3(4.0, 3.2, 2.0); } return; }
    int v = int(fract(seed * 7.31) * 8.0);
    bool top = n.y > 0.6;
    if (top) {
      c = uRoofs[k * 8 + v];
      c *= 0.9 + 0.12 * vnoise(P.xz * 0.35 + seed * 40.0);
      c *= 0.95 + 0.06 * hash(floor(P.xz * 3.0));
      if (fract(seed * 11.0) > 0.45 && n.y > 0.97) {                       // roof membrane seams / panels
        vec2 f = fract(P.xz / (k == 3 ? 4.0 : 6.0));
        if (f.x < 0.035 || f.y < 0.035) c *= 0.9;
      }
      rough = 0.92; return;
    }
    c = uWalls[k * 8 + v];
    c *= 0.94 + 0.08 * vnoise(vec2(dot(P.xz, vec2(0.7, 0.7)), P.y) * 0.4 + seed * 30.0);
    if (k == 5 || k == 6) { rough = 0.8; return; }
    vec2 t2 = normalize(vec2(-n.z, n.x));
    float u = dot(P.xz, t2);
    float y = P.y - vInfo.w;
    float topH = vInfo.z - vInfo.w;
    if (y < 0.35) { c *= 0.72; rough = 0.95; return; }                     // plinth
    if (y > topH - 0.9 && topH > 6.0) { c *= 1.04; return; }               // parapet / cornice
    bool glassTower = k == 2 && fract(seed * 3.3) < 0.55;
    float fl = k == 2 ? 3.8 : 3.3;
    float g0 = 0.0;
    bool shop = (k == 0 || k == 2 || k == 4) && topH > 7.0;
    if (shop) {
      g0 = 4.4;
      if (y < g0) {
        float fu = fract(u / 3.2);
        if (inR(y, 0.45, 3.3) && inR(fu, 0.05, 0.95)) {
          c = mix(uGlass, vec3(0.45, 0.5, 0.55), 0.25); rough = 0.08; metal = 0.85;
          if (uLit > 0.0 && hash(vec2(floor(u / 3.2), seed * 91.0)) < 0.55 + 0.4 * uLit) emit = uLit * vec3(1.0, 0.75, 0.45);
        } else if (inR(y, 3.3, 4.2)) c *= 0.55;                            // fascia
        else c *= 0.85;
        return;
      }
    }
    float yy = y - g0;
    float row = floor(yy / fl), fy = fract(yy / fl);
    float sp = 2.6, a = 0.2, b = 0.8, ya = 0.3, yb = 0.82;
    if (k == 2) { sp = 1.5; a = 0.04; b = 0.96; ya = glassTower ? 0.0 : 0.16; yb = glassTower ? 1.0 : 0.94; }
    else if (k == 1) { sp = 3.0; a = 0.28; b = 0.72; ya = 0.3; yb = 0.8; }
    else if (k == 4) { sp = 3.2; a = 0.3; b = 0.7; ya = 0.2; yb = 0.86; }
    else if (k == 3) { sp = 4.0; a = 0.08; b = 0.92; ya = 0.55; yb = 0.85; }
    float colI = floor(u / sp), fu = fract(u / sp);
    bool win = inR(fy, ya, yb) && inR(fu, a, b);
    if (k == 3 && hash(vec2(row, seed * 91.0)) > 0.35) win = false;
    float frameW = 0.09;
    bool frame = win && (fu - a < frameW / sp || b - fu < frameW / sp || fy - ya < frameW / fl || yb - fy < frameW / fl);
    if (glassTower) frame = fract(u / sp) < 0.04 || fy < 0.03;
    if (!win) {
      if (fy < 0.06 || fy > 0.97) c *= 0.88;                                // floor slab line
      if (k != 2 && inR(fy, ya - 0.05, ya) && inR(fu, a - 0.03, b + 0.03)) c *= 1.12; // sill
      return;
    }
    if (frame) { c = k == 2 ? vec3(0.32, 0.34, 0.36) : mix(c, vec3(0.92), 0.6); rough = 0.5; return; }
    float wh = hash(vec2(colI + seed * 311.0, row));
    // glass: tinted, with a soft sky reflection that varies across the facade
    float refl = 0.25 + 0.35 * vnoise(vec2(u * 0.04 + seed * 9.0, y * 0.03)) + 0.12 * wh;
    vec3 g = mix(uGlass, uSkyRefl, refl);
    if (glassTower) g = mix(uGlass * 1.1, uSkyRefl, 0.3 + 0.4 * vnoise(vec2(u * 0.03, y * 0.015) + seed * 5.0));
    c = g; rough = 0.2 + 0.15 * wh; metal = 0.2;
    if (k != 2 && wh > 0.82) { c = mix(c, vec3(0.85, 0.82, 0.74), 0.45); metal = 0.2; rough = 0.6; }   // blinds
    if (uLit > 0.0) {
      float floorOn = hash(vec2(row, seed * 57.0));
      float on = hash(vec2(colI * 1.7 + seed * 19.0, row * 3.1));
      float p = (floorOn > 0.6 ? 0.55 : 0.1) * uLit;
      if (on < p) {
        vec3 warm = mix(vec3(1.0, 0.68, 0.34), vec3(0.78, 0.86, 1.0), step(0.85, fract(on * 37.0)));
        emit = warm * (0.45 + 0.6 * fract(on * 11.0)); metal = 0.0; c = warm * 0.15;
      }
    }
  }
`;

const GROUND_HEAD = /* glsl */ `
  uniform sampler2D uTex;
  uniform vec2 uOrigin;
  uniform float uChunkM;
  uniform vec3 uGround[16];
  uniform float uSnow;
  varying vec3 vWPos;
  ${NOISE}
  void groundShade(inout vec3 c, inout float rough, inout float metal) {
    vec2 xy = vec2(vWPos.x, -vWPos.z);
    vec2 uv = (xy - uOrigin) / uChunkM;
    uv.y = 1.0 - uv.y;
    vec4 g = texture2D(uTex, uv);
    int cls = int(g.r * 255.0 + 0.5);
    float ao = g.g;
    c = uGround[cls];
    float grain = hash(floor(xy * 6.0));
    if (cls == 6 || cls == 11) {                                   // asphalt
      c *= 0.88 + 0.16 * fbm(xy * 0.25) + 0.06 * grain;
      if (cls == 11 && fract(xy.x / 2.6) < 0.05 && fract(xy.y / 6.0) < 0.75) c = vec3(0.75);
      rough = 0.88;
      if (uSnow > 0.5) c = mix(c, vec3(0.86, 0.88, 0.9), smoothstep(0.55, 0.75, fbm(xy * 0.4)) * 0.8);
    } else if (cls == 10) { c *= 0.95 + 0.05 * grain; rough = 0.6; }
    else if (cls == 7) {                                         // sidewalk slabs
      vec2 f = fract(xy / 1.5);
      if (f.x < 0.03 || f.y < 0.03) c *= 0.86;
      c *= 0.95 + 0.08 * hash(floor(xy / 1.5));
    } else if (cls == 5) {                                       // plaza pavers
      vec2 f = fract(xy / 0.6);
      if (f.x < 0.06 || f.y < 0.06) c *= 0.88;
      c *= 0.93 + 0.1 * hash(floor(xy / 0.6));
    } else if (cls == 1 || cls == 12 || cls == 2) {               // grass
      c *= 0.82 + 0.3 * fbm(xy * 0.18) + 0.08 * grain;
      if (cls == 12) c *= 0.95 + 0.07 * step(0.5, fract(xy.x / 5.0));
      rough = 0.95;
    } else if (cls == 4) {                                       // water
      c *= 0.85 + 0.25 * fbm(xy * 0.05 + vec2(0.0, xy.x * 0.01));
      float ripple = vnoise(vec2(xy.x * 0.8, xy.y * 3.0));
      c += vec3(0.03, 0.05, 0.06) * smoothstep(0.7, 0.95, ripple);
      rough = 0.12; metal = 0.25;
    } else if (cls == 9) {                                       // pier planks
      c *= 0.88 + 0.14 * hash(vec2(floor(xy.x / 0.3), floor(xy.y / 3.0)));
      if (fract(xy.x / 0.3) < 0.1) c *= 0.8;
    } else if (cls == 8) { c *= 0.75 + 0.35 * grain; }               // ballast
    else if (cls == 0 || cls == 13 || cls == 3) { c *= 0.9 + 0.14 * fbm(xy * 0.3) + 0.04 * grain; }
    c *= 1.0 - ao * 0.55;
  }
`;

function patch(mat, head, vertDecl, vertBody, fragBody, uniforms) {
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${vertDecl}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\n${vertBody}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${head}`)
      .replace('#include <color_fragment>', `#include <color_fragment>\n float fRough = roughness; float fMetal = metalness; vec3 fEmit = vec3(0.0);\n${fragBody}`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\n roughnessFactor = fRough;')
      .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\n metalnessFactor = fMetal;')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n totalEmissiveRadiance += fEmit;');
  };
  mat.customProgramCacheKey = () => head.length + ':' + fragBody.length;
  return mat;
}

function infoAttr(geo, kind, seed, z, w) {
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) { arr[i * 4] = kind; arr[i * 4 + 1] = seed; arr[i * 4 + 2] = z; arr[i * 4 + 3] = w; }
  geo.setAttribute('aInfo', new THREE.BufferAttribute(arr, 4));
  return geo;
}
function strip(geo) {
  const g = geo.index ? geo.toNonIndexed() : geo;
  for (const k of Object.keys(g.attributes)) if (!['position', 'normal', 'aInfo'].includes(k)) g.deleteAttribute(k);
  return g;
}

// Hip/pyramid roof from a footprint ring (x east, y north) to an apex over its centroid.
function pyramid(ring, y0, y1) {
  let cx = 0, cy = 0, a = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const f = ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
    a += f; cx += (ring[j][0] + ring[i][0]) * f; cy += (ring[j][1] + ring[i][1]) * f;
  }
  if (Math.abs(a) < 1e-6) { cx = ring[0][0]; cy = ring[0][1]; } else { cx /= 3 * a; cy /= 3 * a; }
  const pos = [];
  const apex = new THREE.Vector3(cx, y1, -cy);
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i], q = ring[(i + 1) % ring.length];
    const A = new THREE.Vector3(p[0], y0, -p[1]), B = new THREE.Vector3(q[0], y0, -q[1]);
    const n = new THREE.Vector3().subVectors(B, A).cross(new THREE.Vector3().subVectors(apex, A));
    const tri = n.y >= 0 ? [A, B, apex] : [B, A, apex];
    for (const v of tri) pos.push(v.x, v.y, v.z);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  return g;
}

function hash01(n) {
  let x = Math.imul((n | 0) ^ 0x9e3779b9, 0x85ebca6b);
  x ^= x >>> 13; x = Math.imul(x, 0xc2b2ae35); x ^= x >>> 16;
  return (x >>> 0) / 4294967296;
}

// A soft, lumpy crown: a few displaced spheres with radial normals.
function crownGeometry(r, seed) {
  const parts = [];
  const blobs = 2 + Math.floor(hash01(seed) * 3);
  for (let b = 0; b < blobs; b++) {
    const g = new THREE.IcosahedronGeometry(1, 1);
    const pos = g.attributes.position;
    const nrm = new Float32Array(pos.count * 3);
    const br = r * (0.55 + 0.35 * hash01(seed + b * 11));
    const ox = (hash01(seed + b * 3) - 0.5) * r * 0.9, oz = (hash01(seed + b * 5) - 0.5) * r * 0.9, oy = (hash01(seed + b * 7) - 0.3) * r * 0.6;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
      const k = 0.85 + 0.3 * hash01(seed * 31 + b * 97 + Math.round((x + 2) * 50) * 7 + Math.round((y + 2) * 50) * 13 + Math.round((z + 2) * 50));
      nrm[i * 3] = x; nrm[i * 3 + 1] = y; nrm[i * 3 + 2] = z;
      pos.setXYZ(i, x * br * k + ox, y * br * k * 0.9 + oy, z * br * k + oz);
    }
    g.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
    parts.push(g);
  }
  return mergeGeometries(parts);
}

async function loadBitmap(url) {
  const blob = await (await fetch(url)).blob();
  return createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
}

function skyEnvironment(renderer, style) {
  const [top, horizon] = style.sky.map(col);
  const scene = new THREE.Scene();
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    uniforms: { uTop: { value: top }, uHor: { value: horizon } },
    vertexShader: 'varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
    fragmentShader: 'uniform vec3 uTop; uniform vec3 uHor; varying vec3 vDir; void main(){ float t = clamp(vDir.y, 0.0, 1.0); vec3 c = mix(uHor, uTop, pow(t, 0.6)); if (vDir.y < 0.0) c = uHor * 0.55; gl_FragColor = vec4(c, 1.0); }',
  });
  scene.add(new THREE.Mesh(new THREE.SphereGeometry(10, 32, 16), mat));
  const pmrem = new THREE.PMREMGenerator(renderer);
  const rt = pmrem.fromScene(scene, 0);
  pmrem.dispose();
  return rt.texture;
}

let state = null;

export async function init(mapBase, styleName, scale) {
  const style = STYLES[styleName];
  const scene = await (await fetch(`${mapBase}/scene.json`)).json();
  const W = scene.widthM, H = scene.heightM;
  const chunkM = scene.chunk * scene.res;

  const renderer = new THREE.WebGLRenderer({ antialias: false, alpha: true, preserveDrawingBuffer: true, premultipliedAlpha: false });
  renderer.setPixelRatio(1);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.shadowMap.autoUpdate = true;
  renderer.setClearColor(col(style.background), 1);
  document.body.appendChild(renderer.domElement);

  const s3 = new THREE.Scene();
  s3.background = col(style.background);
  s3.environment = skyEnvironment(renderer, style);
  s3.environmentIntensity = style.lit >= 1 ? 0.2 : 0.45;

  const hemi = new THREE.HemisphereLight(col(style.hemi.sky), col(style.hemi.ground), style.hemi.intensity);
  s3.add(hemi);
  const sun = new THREE.DirectionalLight(col(style.sun.color), style.sun.intensity);
  const se = (style.sun.elevation * Math.PI) / 180, sa = (style.sun.azimuth * Math.PI) / 180;
  // azimuth: compass bearing the sun shines FROM (0 = north, 90 = east); world: x east, -z north
  const sunDir = new THREE.Vector3(Math.sin(sa) * Math.cos(se), Math.sin(se), -Math.cos(sa) * Math.cos(se)).normalize();
  sun.castShadow = true;
  sun.shadow.mapSize.set(SHADOW_SIZE, SHADOW_SIZE);
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.12;
  sun.shadow.radius = 2;
  const half = (SHADOW_SIZE * SHADOW_TEXEL) / 2;
  Object.assign(sun.shadow.camera, { left: -half, right: half, top: half, bottom: -half, near: 1, far: 9000 });
  sun.shadow.camera.updateProjectionMatrix();
  s3.add(sun, sun.target);
  // light-space basis (fixed for the whole map)
  const lightLook = new THREE.Matrix4().lookAt(sunDir, new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 1, 0));
  const lr = new THREE.Vector3().setFromMatrixColumn(lightLook, 0), lu = new THREE.Vector3().setFromMatrixColumn(lightLook, 1);

  // ---------- ground chunks ----------
  const groundUniforms = { uGround: { value: Array.from({ length: 16 }, (_, i) => col(style.ground[i] || '#ff00ff')).map((c) => new THREE.Vector3(c.r, c.g, c.b)) }, uSnow: { value: style.snow } };
  for (let cy = 0; cy < scene.chunksY; cy++) {
    for (let cx = 0; cx < scene.chunksX; cx++) {
      const bmp = await loadBitmap(`${mapBase}/ground/${cx}_${cy}.png`);
      const tex = new THREE.Texture(bmp);
      tex.magFilter = tex.minFilter = THREE.NearestFilter;
      tex.generateMipmaps = false;
      tex.flipY = false;
      tex.colorSpace = THREE.NoColorSpace;
      tex.needsUpdate = true;
      const ox = cx * chunkM, oy = cy * chunkM;
      const w = Math.min(chunkM, W - ox), h = Math.min(chunkM, H - oy);
      const geo = new THREE.PlaneGeometry(w, h);
      geo.rotateX(-Math.PI / 2);
      geo.translate(ox + w / 2, 0, -(oy + h / 2));
      const mat = patch(new THREE.MeshStandardMaterial({ roughness: 0.9, metalness: 0 }), GROUND_HEAD,
        'varying vec3 vWPos;', 'vWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;',
        'groundShade(diffuseColor.rgb, fRough, fMetal);',
        { ...groundUniforms, uTex: { value: tex }, uOrigin: { value: new THREE.Vector2(ox, oy) }, uChunkM: { value: chunkM } });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.receiveShadow = true;
      s3.add(mesh);
    }
  }

  // ---------- objects ----------
  const geos = [];
  let maxH = 0;
  for (const b of scene.buildings) {
    try {
      const shape = new THREE.Shape(b.r[0].map(([x, y]) => new THREE.Vector2(x, y)));
      for (const hole of b.r.slice(1)) shape.holes.push(new THREE.Path(hole.map(([x, y]) => new THREE.Vector2(x, y))));
      const rh = b.rh || 0;
      const top = b.h - rh;
      if (top - b.b > 0.3) {
        const g = new THREE.ExtrudeGeometry(shape, { depth: top - b.b, bevelEnabled: false, curveSegments: 1 });
        g.rotateX(-Math.PI / 2);
        g.translate(0, b.b, 0);
        geos.push(strip(infoAttr(g, b.k, b.s, top, b.b)));
      }
      if (rh > 0) geos.push(strip(infoAttr(pyramid(b.r[0], top, b.h), b.k, b.s, b.h, b.b)));
      maxH = Math.max(maxH, b.h);
    } catch { /* skip broken polygon */ }
  }
  for (const [x, y, z, w, h, v] of scene.roofProps) {
    const g = new THREE.BoxGeometry(w, h, w * (0.6 + 0.2 * v));
    g.translate(x, z + h / 2, -y);
    geos.push(strip(infoAttr(g, 6, v / 3 + 0.05, 0, 0)));
  }
  for (const [x, y, r] of scene.trees) {
    const seed = Math.round(x * 13 + y * 7);
    const c = crownGeometry(r, seed);
    c.translate(x, 1.6 + r * 0.95, -y);
    geos.push(strip(infoAttr(c, 7, hash01(seed), 0, 0)));
    const t = new THREE.CylinderGeometry(0.16, 0.24, 2.2, 6);
    t.translate(x, 1.1, -y);
    geos.push(strip(infoAttr(t, 8, 0, 0, 0)));
  }
  for (const [x, y, ang, colour, len] of scene.cars) {
    const body = new THREE.BoxGeometry(len, 0.75, 1.8);
    body.translate(0, 0.62, 0);
    const cab = new THREE.BoxGeometry(len * (len > 5 ? 0.85 : 0.55), len > 5 ? 0.9 : 0.55, 1.62);
    cab.translate(len > 5 ? 0 : -len * 0.05, len > 5 ? 1.45 : 1.27, 0);
    for (const g of [body, cab]) { g.rotateY(ang); g.translate(x, 0, -y); }
    geos.push(strip(infoAttr(body, 10, 0, colour, 0)), strip(infoAttr(cab, 11, 0, colour, 0)));
  }
  for (const [x, y] of scene.lamps) {
    const pole = new THREE.CylinderGeometry(0.08, 0.1, 6, 5);
    pole.translate(x, 3, -y);
    const head = new THREE.BoxGeometry(0.5, 0.18, 0.5);
    head.translate(x, 6.05, -y);
    geos.push(strip(infoAttr(pole, 12, 0, 0, 0)), strip(infoAttr(head, 12, 0, 0, 0)));
  }
  const slab = new THREE.BoxGeometry(W, SLAB, H);
  slab.translate(W / 2, -SLAB / 2 - 0.02, -H / 2);
  geos.push(strip(infoAttr(slab, 9, 0, 0, 0)));

  const objUniforms = {
    uWalls: { value: vecs(style.walls.flat()) }, uRoofs: { value: vecs(style.roofs.flat()) },
    uGlass: { value: vecs([style.glass])[0] }, uSkyRefl: { value: vecs([style.skyRefl || style.sky[1]])[0] }, uTrees: { value: vecs(style.trees) }, uSlab: { value: vecs(style.slab) },
    uCars: { value: vecs(CAR_PALETTE) }, uLit: { value: style.lit }, uSnow: { value: style.snow },
  };
  const objMat = patch(new THREE.MeshStandardMaterial({ roughness: 0.85, metalness: 0 }),
    OBJ_HEAD.replace('SLAB_EDGE', '1.0'),
    'attribute vec4 aInfo; varying vec4 vInfo; varying vec3 vWPos; varying vec3 vWNrm;',
    'vInfo = aInfo; vWPos = (modelMatrix * vec4(transformed, 1.0)).xyz; vWNrm = normalize(mat3(modelMatrix) * objectNormal);',
    'facade(diffuseColor.rgb, fRough, fMetal, fEmit);', objUniforms);
  // split into spatial chunks so shadow and camera frustum culling skip far geometry
  const merged = mergeGeometries(geos);
  const mesh = new THREE.Mesh(merged, objMat);
  mesh.castShadow = mesh.receiveShadow = true;
  s3.add(mesh);

  // night: lamp glow decals on the ground
  if (style.lit >= 0.5 && scene.lamps.length) {
    const glow = new THREE.PlaneGeometry(1, 1);
    glow.rotateX(-Math.PI / 2);
    const gmat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position,1.0); }',
      fragmentShader: 'varying vec2 vUv; void main(){ float d = length(vUv - 0.5) * 2.0; float a = pow(max(0.0, 1.0 - d), 2.8); gl_FragColor = vec4(vec3(1.0, 0.7, 0.36) * a * 0.32, 1.0); }',
    });
    const inst = new THREE.InstancedMesh(glow, gmat, scene.lamps.length);
    const m = new THREE.Matrix4();
    scene.lamps.forEach(([x, y], i) => { m.makeScale(11, 1, 11).setPosition(x, 0.05, -y); inst.setMatrixAt(i, m); });
    inst.frustumCulled = false;
    s3.add(inst);
  }

  // ---------- camera ----------
  const target = new THREE.Vector3(W / 2, 0, -H / 2);
  const dir = new THREE.Vector3(Math.sin(AZIM) * Math.cos(ELEV), Math.sin(ELEV), Math.cos(AZIM) * Math.cos(ELEV));
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 40000);
  cam.position.copy(target).addScaledVector(dir, 15000);
  cam.up.set(0, 1, 0);
  cam.lookAt(target);
  cam.updateMatrixWorld();
  const right = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 0);
  const upv = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 1);
  const rc = target.dot(right), uc = target.dot(upv);
  let rmin = Infinity, rmax = -Infinity, umin = Infinity, umax = -Infinity;
  for (const x of [0, W]) for (const z of [0, -H]) for (const y of [-SLAB, maxH + 6]) {
    const p = new THREE.Vector3(x, y, z);
    rmin = Math.min(rmin, p.dot(right)); rmax = Math.max(rmax, p.dot(right));
    umin = Math.min(umin, p.dot(upv)); umax = Math.max(umax, p.dot(upv));
  }
  rmin = Math.floor(rmin * scale) / scale;
  umax = Math.ceil(umax * scale) / scale;

  const composer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(16, 16, { type: THREE.HalfFloatType, samples: 0 }));
  composer.addPass(new RenderPass(s3, cam));
  const gtao = new GTAOPass(s3, cam, 16, 16);
  gtao.updateGtaoMaterial({ radius: 2.5, distanceExponent: 1.5, thickness: 3, scale: 1.2, samples: 16, screenSpaceRadius: false });
  gtao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, rings: 2, samples: 16 });
  gtao.blendIntensity = 1.0;
  composer.addPass(gtao);
  composer.addPass(new OutputPass());

  state = { renderer, composer, s3, cam, sun, sunDir, lr, lu, right, upv, dir, rc, uc, rmin, umax, scale, maxH, size: 0 };
  return {
    imageW: Math.ceil((rmax - rmin) * scale), imageH: Math.ceil((umax - umin) * scale),
    buildings: scene.buildings.length, trees: scene.trees.length, cars: scene.cars.length, maxH,
  };
}

// Fit the sun's shadow camera to what this window can see, snapped to a fixed light-space texel grid.
function fitShadow(r0, r1, u0, u1) {
  const { sun, sunDir, lr, lu, right, upv, dir, maxH } = state;
  let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
  for (const r of [r0, r1]) for (const u of [u0, u1]) {
    // the view ray through (r, u) goes along -dir; intersect it with y = 0 and y = maxH
    const base = right.clone().multiplyScalar(r).addScaledVector(upv, u);
    for (const yy of [-2, maxH + 2]) {
      const t = (base.y - yy) / dir.y;
      const p = base.clone().addScaledVector(dir, -t);
      const a = p.dot(lr), b = p.dot(lu);
      a0 = Math.min(a0, a); a1 = Math.max(a1, a); b0 = Math.min(b0, b); b1 = Math.max(b1, b);
    }
  }
  const ca = Math.round((a0 + a1) / 2 / SHADOW_TEXEL) * SHADOW_TEXEL;
  const cb = Math.round((b0 + b1) / 2 / SHADOW_TEXEL) * SHADOW_TEXEL;
  const P = lr.clone().multiplyScalar(ca).addScaledVector(lu, cb).addScaledVector(sunDir, 4500);
  sun.position.copy(P);
  sun.target.position.copy(P).sub(sunDir);
  sun.target.updateMatrixWorld();
  sun.updateMatrixWorld();
}

/** Render the square window whose top-left image pixel is (px, py), `size` output pixels, supersampled `ss`×. Returns RGBA base64 (size·ss)². */
export function renderWindow(px, py, size, ss = 2) {
  const { renderer, composer, cam, rc, uc, rmin, umax, scale } = state;
  const n = size * ss;
  if (state.size !== n) { renderer.setSize(n, n, false); composer.setSize(n, n); state.size = n; }
  const r0 = rmin + px / scale, r1 = rmin + (px + size) / scale;
  const u1 = umax - py / scale, u0 = umax - (py + size) / scale;
  cam.left = r0 - rc; cam.right = r1 - rc; cam.top = u1 - uc; cam.bottom = u0 - uc;
  cam.updateProjectionMatrix();
  fitShadow(r0, r1, u0, u1);
  composer.render();
  const gl = renderer.getContext();
  const buf = new Uint8Array(n * n * 4);
  gl.readPixels(0, 0, n, n, gl.RGBA, gl.UNSIGNED_BYTE, buf);
  const out = new Uint8Array(buf.length), row = n * 4;
  for (let y = 0; y < n; y++) out.set(buf.subarray((n - 1 - y) * row, (n - y) * row), y * row);
  let bin = '';
  for (let i = 0; i < out.length; i += 0x8000) bin += String.fromCharCode.apply(null, out.subarray(i, i + 0x8000));
  return btoa(bin);
}

window.citydiorama = { init, renderWindow };
window.citydioramaReady = true;
