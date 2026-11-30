// Live, game-style city sandbox. Streams 256 m chunks around the camera and renders them with three.js:
// a perspective camera over a model board, moving traffic with headlights, weather, time-of-day lighting,
// and an optional pixel-art pass (low-res render, posterised colour, ordered dithering, depth outlines).
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { OBJ_HEAD, GROUND_HEAD, patch } from '../render/shaders.js';
import { STYLES, CAR_PALETTE } from '../render/styles.js';

const gsap = window.gsap || null;
const col = (h) => new THREE.Color(h);
const v3 = (h) => { const c = col(h); return new THREE.Vector3(c.r, c.g, c.b); };
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const SLAB = 12;

// ---------- time of day ----------
// [hour, sunElev°, sunAz°, sunColor, sunI, hemiSky, hemiGround, hemiI, lit, glass, skyReflection, haze]
const NIGHT = [50, 160, '#8fa6d6', 0.4, '#46526e', '#16161a', 0.95, 1, '#141a22', '#1e2838', '#0d1219'];
const KEYS = [
  [0, ...NIGHT], [5, ...NIGHT],
  [6.2, 6, 95, '#ffb488', 2.0, '#c4b4bc', '#4e443e', 0.6, 0.55, '#3a3a44', '#e6b898', '#c9b3ab'],
  [8, 30, 125, '#fff0dc', 3.4, '#e2e6ea', '#867a66', 0.68, 0, '#3a4c5a', '#b8cde0', '#c8d3d8'],
  [13, 55, 190, '#fff4e4', 3.8, '#e4e8ec', '#867a66', 0.7, 0, '#3a4c5a', '#b8cde0', '#ccd6da'],
  [16.5, 30, 235, '#ffe8cc', 3.6, '#e0e2e6', '#7e7262', 0.72, 0, '#3a4c5a', '#c8d2dc', '#d2d3d2'],
  [18, 18, 252, '#ffdcb8', 3.0, '#dcdae2', '#7a7066', 0.95, 0.12, '#4a4646', '#f0c89a', '#dcc6b0'],
  [19.3, 3, 265, '#ff8a5a', 1.4, '#6a6a88', '#2a2a30', 0.75, 0.75, '#2a2a34', '#a07a7a', '#5a5263'],
  [20.5, ...NIGHT], [24, ...NIGHT],
];
function lightAt(h) {
  h = ((h % 24) + 24) % 24;
  let i = 0;
  while (i < KEYS.length - 2 && KEYS[i + 1][0] <= h) i++;
  const a = KEYS[i], b = KEYS[i + 1], t = (h - a[0]) / (b[0] - a[0] || 1);
  const n = (k) => a[k] + (b[k] - a[k]) * t;
  const c = (k) => col(a[k]).lerp(col(b[k]), t);
  return { elev: n(1), az: n(2), sun: c(3), sunI: n(4), sky: c(5), gnd: c(6), hemiI: n(7), lit: n(8), glass: c(9), refl: c(10), haze: c(11) };
}

// traffic demand over the day (0..1): quiet nights, morning and evening peaks
export function demandAt(h) {
  const K = [[0, 0.18], [5, 0.12], [6.5, 0.45], [8, 1], [9.5, 0.72], [12, 0.68], [14, 0.62], [17, 0.92], [18.3, 1], [20, 0.62], [22, 0.38], [24, 0.18]];
  h = ((h % 24) + 24) % 24;
  let i = 0;
  while (i < K.length - 2 && K[i + 1][0] <= h) i++;
  const t = (h - K[i][0]) / (K[i + 1][0] - K[i][0]);
  return K[i][1] + (K[i + 1][1] - K[i][1]) * t;
}

// weather presets
export const WEATHER = {
  clear: { sun: 1, hemi: 1, gray: 0, fog: 1, wet: 0, rain: 0, snow: 0, flakes: 0 },
  cloudy: { sun: 0.28, hemi: 1.2, gray: 0.45, fog: 0.85, wet: 0, rain: 0, snow: 0, flakes: 0 },
  rain: { sun: 0.15, hemi: 0.95, gray: 0.6, fog: 0.6, wet: 1, rain: 1, snow: 0, flakes: 0 },
  storm: { sun: 0.05, hemi: 0.7, gray: 0.75, fog: 0.42, wet: 1, rain: 2.2, snow: 0, flakes: 0 },
  snow: { sun: 0.45, hemi: 1.25, gray: 0.4, fog: 0.6, wet: 0, rain: 0, snow: 1, flakes: 1 },
  fog: { sun: 0.4, hemi: 1.05, gray: 0.55, fog: 0.18, wet: 0.3, rain: 0, snow: 0, flakes: 0 },
};

// ---------- geometry helpers ----------
function hash01(n) {
  let x = Math.imul((n | 0) ^ 0x9e3779b9, 0x85ebca6b);
  x ^= x >>> 13; x = Math.imul(x, 0xc2b2ae35); x ^= x >>> 16;
  return (x >>> 0) / 4294967296;
}
function attrs(geo, kind, seed, z, w, id) {
  const g = geo.index ? geo.toNonIndexed() : geo;
  for (const k of Object.keys(g.attributes)) if (!['position', 'normal'].includes(k)) g.deleteAttribute(k);
  const n = g.attributes.position.count;
  const info = new Float32Array(n * 4), ids = new Float32Array(n);
  for (let i = 0; i < n; i++) { info[i * 4] = kind; info[i * 4 + 1] = seed; info[i * 4 + 2] = z; info[i * 4 + 3] = w; ids[i] = id; }
  g.setAttribute('aInfo', new THREE.BufferAttribute(info, 4));
  g.setAttribute('aId', new THREE.BufferAttribute(ids, 1));
  return g;
}
function pyramid(ring, y0, y1) {
  let cx = 0, cy = 0, a = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const f = ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
    a += f; cx += (ring[j][0] + ring[i][0]) * f; cy += (ring[j][1] + ring[i][1]) * f;
  }
  if (Math.abs(a) < 1e-6) { cx = ring[0][0]; cy = ring[0][1]; } else { cx /= 3 * a; cy /= 3 * a; }
  const pos = [], apex = new THREE.Vector3(cx, y1, -cy);
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i], q = ring[(i + 1) % ring.length];
    const A = new THREE.Vector3(p[0], y0, -p[1]), B = new THREE.Vector3(q[0], y0, -q[1]);
    const nn = new THREE.Vector3().subVectors(B, A).cross(new THREE.Vector3().subVectors(apex, A));
    for (const v of nn.y >= 0 ? [A, B, apex] : [B, A, apex]) pos.push(v.x, v.y, v.z);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  return g;
}
const CROWN = (() => { const g = new THREE.IcosahedronGeometry(1, 0); g.computeVertexNormals(); return g; })();
function crown(r, seed) {
  const parts = [];
  const blobs = 2 + Math.floor(hash01(seed) * 2);
  for (let b = 0; b < blobs; b++) {
    const g = CROWN.clone();
    const br = r * (0.6 + 0.3 * hash01(seed + b * 11));
    g.scale(br, br * 0.9, br);
    g.translate((hash01(seed + b * 3) - 0.5) * r * 0.8, (hash01(seed + b * 7) - 0.3) * r * 0.5, (hash01(seed + b * 5) - 0.5) * r * 0.8);
    parts.push(g);
  }
  return mergeGeometries(parts);
}

// one moving car: body + cabin, 4.5 m long, pointing along +x
const CAR_GEO = (() => {
  const body = new THREE.BoxGeometry(4.5, 0.8, 1.8).translate(0, 0.62, 0);
  const cab = new THREE.BoxGeometry(2.5, 0.6, 1.62).translate(-0.25, 1.3, 0);
  const g = mergeGeometries([body.toNonIndexed(), cab.toNonIndexed()]);
  g.deleteAttribute('uv');
  return g;
})();
// headlight beam ahead of the car and tail lights behind it, lying on the road
const LIGHT_GEO = (() => {
  const beam = new THREE.BufferGeometry();
  beam.setAttribute('position', new THREE.Float32BufferAttribute([2.3, 0.08, -0.8, 13, 0.08, -3, 13, 0.08, 3, 2.3, 0.08, -0.8, 13, 0.08, 3, 2.3, 0.08, 0.8], 3));
  beam.setAttribute('color', new THREE.Float32BufferAttribute([1, 0.9, 0.7, 0, 0, 0, 0, 0, 0, 1, 0.9, 0.7, 0, 0, 0, 1, 0.9, 0.7], 3));
  const tail = new THREE.BufferGeometry();
  tail.setAttribute('position', new THREE.Float32BufferAttribute([-2.3, 0.9, -0.85, -3.2, 0.1, -1.4, -3.2, 0.1, 1.4, -2.3, 0.9, -0.85, -3.2, 0.1, 1.4, -2.3, 0.9, 0.85], 3));
  tail.setAttribute('color', new THREE.Float32BufferAttribute([1, 0.15, 0.1, 0.25, 0, 0, 0.25, 0, 0, 1, 0.15, 0.1, 0.25, 0, 0, 1, 0.15, 0.1], 3));
  return mergeGeometries([beam, tail]);
})();

// ---------- post-processing ----------
const POST_FRAG = /* glsl */ `
  #include <packing>
  uniform sampler2D tColor; uniform sampler2D tDepth;
  uniform vec2 uRT; uniform float uScale; uniform float uPixel; uniform float uNear; uniform float uFar;
  varying vec2 vUv;
  float bayer(vec2 p) {
    int x = int(mod(p.x, 4.0)), y = int(mod(p.y, 4.0)), i = y * 4 + x;
    int m[16] = int[16](0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5);
    for (int k = 0; k < 16; k++) if (k == i) return (float(m[k]) + 0.5) / 16.0 - 0.5;
    return 0.0;
  }
  float viewZ(vec2 uv) { return -perspectiveDepthToViewZ(texture2D(tDepth, uv).r, uNear, uFar); }
  void main() {
    vec2 texel = floor(gl_FragCoord.xy / uScale) + 0.5;
    vec2 uv = texel / uRT;
    vec3 c = texture2D(tColor, uv).rgb;
    if (uPixel > 0.5) {
      float z = viewZ(uv);
      float zm = max(max(viewZ(uv + vec2(1.0, 0.0) / uRT), viewZ(uv - vec2(1.0, 0.0) / uRT)),
                     max(viewZ(uv + vec2(0.0, 1.0) / uRT), viewZ(uv - vec2(0.0, 1.0) / uRT)));
      if ((zm - z) / z > 0.035) c *= 0.55;
    }
    gl_FragColor = vec4(c, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    if (uPixel > 0.5) {
      vec3 q = gl_FragColor.rgb;
      float t = bayer(texel) * 0.035;
      q = floor((q + t) * 16.0 + 0.5) / 16.0;
      float m = dot(q, vec3(0.333));
      gl_FragColor.rgb = clamp(m + (q - m) * 1.12, 0.0, 1.0);
    }
  }
`;
const ID_VERT = /* glsl */ `attribute float aId; varying float vId; void main() { vId = aId; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const ID_FRAG = /* glsl */ `varying float vId; void main() { float id = floor(vId + 0.5); gl_FragColor = vec4(mod(id, 256.0) / 255.0, mod(floor(id / 256.0), 256.0) / 255.0, floor(id / 65536.0) / 255.0, 1.0); }`;

// rain streaks / snow flakes that follow the camera target
const PRECIP_VERT = /* glsl */ `
  attribute float aEnd;
  uniform float uTime; uniform vec3 uCenter; uniform float uBox; uniform float uSpeed; uniform float uLen; uniform float uSnowMode;
  varying float vA;
  void main() {
    vec3 p = position * uBox;
    float fall = uTime * uSpeed;
    p.y = mod(position.y * 220.0 - fall, 220.0);
    if (uSnowMode > 0.5) { p.x += sin(uTime * 0.7 + position.z * 40.0) * 2.0; p.z += cos(uTime * 0.5 + position.x * 40.0) * 2.0; }
    p.y += aEnd * uLen;
    p.x += aEnd * uLen * 0.12;
    vec3 w = uCenter + vec3(p.x - uBox * 0.5, p.y, p.z - uBox * 0.5);
    vA = 1.0 - aEnd * 0.8;
    vec4 mv = modelViewMatrix * vec4(w, 1.0);
    gl_Position = projectionMatrix * mv;
    gl_PointSize = uSnowMode > 0.5 ? clamp(900.0 / -mv.z, 1.5, 4.0) : 1.0;
  }`;
const PRECIP_FRAG = /* glsl */ `uniform float uOpacity; uniform vec3 uColor; varying float vA; void main() { gl_FragColor = vec4(uColor, uOpacity * vA); }`;

export class World {
  constructor(container, { mapBase, pixel = true, interactive = true, pixelSize = 3 } = {}) {
    Object.assign(this, { container, mapBase, pixel, interactive, pixelSize });
    this.chunks = new Map();
    this.info = new Map();
    this.labels = new Map();        // chunk key → label rows [x, y, h, id, rank]
    this.dirty = true;
    this.sel = 0; this.hover = 0;
    this.hours = 12;
    this.yaw = Math.PI / 4; this.pitch = 0.72; this.dist = 900;
    this.layers = { traffic: true, lights: true, weather: true, trees: true };
    this.lightMode = 'auto';
    this.weatherName = 'clear';
    this.wx = { ...WEATHER.clear };
    this.listeners = {};
    this.clock = new THREE.Clock();
    this.simT = 0;
  }

  on(ev, fn) { (this.listeners[ev] ||= []).push(fn); }
  off(ev, fn) { this.listeners[ev] = (this.listeners[ev] || []).filter((f) => f !== fn); }
  emit(ev, ...a) { for (const fn of this.listeners[ev] || []) fn(...a); }

  async init() {
    this.meta = await fetch(`${this.mapBase}/world.json`).then((r) => r.json());
    const { widthM: W, heightM: H } = this.meta;
    this.target = new THREE.Vector2(W / 2, H / 2);

    const r = this.renderer = new THREE.WebGLRenderer({ antialias: false, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
    r.setPixelRatio(1);
    r.outputColorSpace = THREE.SRGBColorSpace;
    r.toneMapping = THREE.NeutralToneMapping;
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFSoftShadowMap;
    r.domElement.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block;touch-action:none;outline:none';
    this.container.append(r.domElement);

    const s = this.scene = new THREE.Scene();
    s.fog = new THREE.Fog(0xcccccc, 1000, 5000);
    s.background = new THREE.Color(0xcccccc);
    this.hemi = new THREE.HemisphereLight(0xffffff, 0x888888, 0.6);
    this.sun = new THREE.DirectionalLight(0xffffff, 3);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(4096, 4096);
    this.sun.shadow.bias = -0.0005;
    this.sun.shadow.normalBias = 0.2;
    s.add(this.hemi, this.sun, this.sun.target);
    this.cam = new THREE.PerspectiveCamera(32, 1, 1, 20000);

    const day = STYLES.day, snow = STYLES.snow;
    this.U = {
      uWalls: { value: day.walls.flat().map(v3) }, uRoofs: { value: day.roofs.flat().map(v3) },
      uGlass: { value: v3(day.glass) }, uSkyRefl: { value: v3(day.skyRefl) }, uTrees: { value: day.trees.map(v3) },
      uSlab: { value: ['#7d7262', '#5d5448'].map(v3) }, uCars: { value: CAR_PALETTE.map(v3) }, uLit: { value: 0 }, uSnow: { value: 0 },
      uSel: { value: 0 }, uHover: { value: 0 }, uWet: { value: 0 },
      uGround: { value: Array.from({ length: 16 }, (_, i) => v3(day.ground[i] || '#ff00ff')) },
      uGroundSnow: { value: Array.from({ length: 16 }, (_, i) => v3(snow.ground[i] || day.ground[i] || '#ff00ff')) },
    };
    this.objMat = patch(new THREE.MeshStandardMaterial({ roughness: 0.85, metalness: 0 }), OBJ_HEAD.replace('SLAB_EDGE', '1.0'),
      'attribute vec4 aInfo; attribute float aId; varying vec4 vInfo; varying vec3 vWPos; varying vec3 vWNrm; varying float vId;',
      'vInfo = aInfo; vId = aId; vWPos = (modelMatrix * vec4(transformed, 1.0)).xyz; vWNrm = normalize(mat3(modelMatrix) * objectNormal);',
      'facade(diffuseColor.rgb, fRough, fMetal, fEmit);', this.U);

    // the model board: a slab under the map, standing on a large table
    const slab = new THREE.Mesh(attrs(new THREE.BoxGeometry(W, SLAB, H).translate(W / 2, -SLAB / 2 - 0.08, -H / 2), 9, 0, 0, 0, 0), this.objMat);
    slab.receiveShadow = true;
    this.table = new THREE.Mesh(new THREE.PlaneGeometry(200000, 200000).rotateX(-Math.PI / 2),
      new THREE.MeshStandardMaterial({ color: col('#3d4a44'), roughness: 0.95 }));
    this.table.position.set(W / 2, -SLAB - 0.1, -H / 2);
    this.table.receiveShadow = true;
    s.add(slab, this.table);

    this.glowMat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: { uLit: this.U.uLit },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position,1.0); }',
      fragmentShader: 'uniform float uLit; varying vec2 vUv; void main(){ float d = length(vUv - 0.5) * 2.0; float a = pow(max(0.0, 1.0 - d), 2.8); gl_FragColor = vec4(vec3(1.0, 0.7, 0.36) * a * 0.32 * uLit, 1.0); }',
    });
    this.carMat = new THREE.MeshStandardMaterial({ roughness: 0.35, metalness: 0.3 });
    this.carLightMat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, vertexColors: true, uniforms: { uLit: this.U.uLit },
      vertexShader: 'varying vec3 vC; void main(){ vC = color; gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position,1.0); }',
      fragmentShader: 'uniform float uLit; varying vec3 vC; void main(){ gl_FragColor = vec4(vC * uLit * 0.85, 1.0); }',
    });
    this.buildPrecip();

    this.post = new THREE.ShaderMaterial({
      uniforms: { tColor: { value: null }, tDepth: { value: null }, uRT: { value: new THREE.Vector2() }, uScale: { value: 1 }, uPixel: { value: 1 },
        uNear: { value: 1 }, uFar: { value: 1000 } },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: POST_FRAG, depthTest: false, depthWrite: false, toneMapped: true,
    });
    this.postScene = new THREE.Scene();
    this.postScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.post));
    this.postCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.idMat = new THREE.ShaderMaterial({ vertexShader: ID_VERT, fragmentShader: ID_FRAG });
    this.pickRT = new THREE.WebGLRenderTarget(1, 1);

    this.dist = Math.max(this.meta.widthM, this.meta.heightM) * 0.32;
    this.setHours(this.hours);
    this.resize();
    new ResizeObserver(() => this.resize()).observe(this.container);
    if (this.interactive) this.bindControls();
    const loop = () => { this.frame(); this.raf = requestAnimationFrame(loop); };
    loop();
    return this;
  }

  buildPrecip() {
    const N = 9000;
    const pos = new Float32Array(N * 6), end = new Float32Array(N * 2);
    for (let i = 0; i < N; i++) {
      const x = Math.random(), y = Math.random(), z = Math.random();
      pos.set([x, y, z, x, y, z], i * 6);
      end[i * 2 + 1] = 1;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('aEnd', new THREE.BufferAttribute(end, 1));
    this.precipU = {
      uTime: { value: 0 }, uCenter: { value: new THREE.Vector3() }, uBox: { value: 600 }, uSpeed: { value: 90 }, uLen: { value: 5 },
      uSnowMode: { value: 0 }, uOpacity: { value: 0.35 }, uColor: { value: new THREE.Color(0xc9d6e6) },
    };
    const mat = new THREE.ShaderMaterial({ uniforms: this.precipU, vertexShader: PRECIP_VERT, fragmentShader: PRECIP_FRAG, transparent: true, depthWrite: false });
    this.rain = new THREE.LineSegments(g, mat);
    this.rain.frustumCulled = false;
    this.rain.visible = false;
    const gs = new THREE.BufferGeometry();
    const p2 = new Float32Array(N * 3);
    for (let i = 0; i < N; i++) p2.set([Math.random(), Math.random(), Math.random()], i * 3);
    gs.setAttribute('position', new THREE.BufferAttribute(p2, 3));
    gs.setAttribute('aEnd', new THREE.BufferAttribute(new Float32Array(N), 1));
    this.snowU = { uTime: this.precipU.uTime, uCenter: this.precipU.uCenter, uBox: this.precipU.uBox, uSnowMode: { value: 1 }, uSpeed: { value: 9 },
      uLen: { value: 0 }, uOpacity: { value: 0.85 }, uColor: { value: new THREE.Color(0xffffff) } };
    this.flakes = new THREE.Points(gs, new THREE.ShaderMaterial({ uniforms: this.snowU, vertexShader: PRECIP_VERT, fragmentShader: PRECIP_FRAG, transparent: true, depthWrite: false }));
    this.flakes.frustumCulled = false;
    this.flakes.visible = false;
    this.scene.add(this.rain, this.flakes);
  }

  // ---------- size / mode ----------
  resize() {
    const w = this.container.clientWidth, h = this.container.clientHeight;
    if (!w || !h) return;
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.size = { w, h };
    this.renderer.setSize(Math.round(w * this.dpr), Math.round(h * this.dpr), false);
    this.rt?.dispose();
    const scale = this.pixel ? this.dpr * this.pixelSize : 1;
    const rw = Math.ceil((w * this.dpr) / scale), rh = Math.ceil((h * this.dpr) / scale);
    this.rt = new THREE.WebGLRenderTarget(rw, rh, { type: THREE.HalfFloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
      samples: this.pixel ? 0 : 4 }); // realistic look gets 4× MSAA
    this.rt.depthTexture = new THREE.DepthTexture(rw, rh);
    this.rt.depthTexture.type = THREE.FloatType;
    this.post.uniforms.uRT.value.set(rw, rh);
    this.post.uniforms.uScale.value = scale;
    this.post.uniforms.uPixel.value = this.pixel ? 1 : 0;
    this.cam.aspect = w / h;
    this.dirty = true;
  }
  setPixel(on) { this.pixel = on; this.resize(); }

  // ---------- camera ----------
  maxDist() { return Math.max(this.meta.widthM, this.meta.heightM) * 0.85; }
  clampView() {
    const { widthM: W, heightM: H } = this.meta;
    this.target.x = clamp(this.target.x, 0, W);
    this.target.y = clamp(this.target.y, 0, H);
    this.dist = clamp(this.dist, 90, this.maxDist());
    this.pitch = clamp(this.pitch, 0.3, 1.38);
  }
  updateCamera() {
    this.clampView();
    const { yaw, pitch, dist } = this;
    const dir = new THREE.Vector3(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch));
    const T = new THREE.Vector3(this.target.x, 0, -this.target.y);
    const cam = this.cam;
    cam.position.copy(T).addScaledVector(dir, dist);
    cam.near = Math.max(1, dist * 0.08);
    cam.far = dist * 6 + 6000;
    cam.lookAt(T);
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld();
    this.post.uniforms.uNear.value = cam.near;
    this.post.uniforms.uFar.value = cam.far;
    const f = this.wx.fog;
    this.scene.fog.near = dist * (0.9 + 0.6 * f);
    this.scene.fog.far = dist * (1.6 + 2.6 * f) + 800 * f;
    this.viewR = Math.min(dist * 2.4 + 300, this.scene.fog.far * 1.05);
  }

  // where a ray through a CSS pixel meets the ground (x east, y north)
  rayGround(px, py, y = 0) {
    const ndc = new THREE.Vector2((px / this.size.w) * 2 - 1, -(py / this.size.h) * 2 + 1);
    const rc = new THREE.Raycaster();
    rc.setFromCamera(ndc, this.cam);
    const o = rc.ray.origin, d = rc.ray.direction;
    if (d.y > -1e-4) return null;
    const t = (y - o.y) / d.y;
    const p = o.clone().addScaledVector(d, t);
    return new THREE.Vector2(p.x, -p.z);
  }
  groundAt(px, py) { return this.rayGround(px, py) || this.target.clone(); }
  project(x, y, z = 0) {
    const P = new THREE.Vector3(x, z, -y);
    const v = P.clone().project(this.cam);
    return { x: ((v.x + 1) / 2) * this.size.w, y: ((1 - v.y) / 2) * this.size.h, front: v.z < 1 && v.z > -1, dist: this.cam.position.distanceTo(P) };
  }

  footprint() {
    const { w, h } = this.size;
    const pts = [];
    const R = this.viewR;
    for (const [px, py] of [[0, 0], [w, 0], [w, h], [0, h], [w / 2, 0]]) {
      let g = this.rayGround(px, py);
      if (!g || g.distanceTo(this.target) > R) {
        const ndc = new THREE.Vector2((px / w) * 2 - 1, -(py / h) * 2 + 1);
        const rc = new THREE.Raycaster(); rc.setFromCamera(ndc, this.cam);
        const d = new THREE.Vector2(rc.ray.direction.x, -rc.ray.direction.z).normalize();
        g = this.target.clone().addScaledVector(d, R);
      }
      pts.push(g);
    }
    pts.push(new THREE.Vector2(this.cam.position.x, -this.cam.position.z).lerp(this.target, 0.5));
    return pts;
  }

  fitShadow(pts) {
    const sunDir = this.sunDir;
    const look = new THREE.Matrix4().lookAt(sunDir, new THREE.Vector3(), new THREE.Vector3(0, 1, 0));
    const lr = new THREE.Vector3().setFromMatrixColumn(look, 0), lu = new THREE.Vector3().setFromMatrixColumn(look, 1);
    let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
    for (const g of pts) for (const hgt of [0, this.meta.maxH]) {
      const p = new THREE.Vector3(g.x, hgt, -g.y);
      a0 = Math.min(a0, p.dot(lr)); a1 = Math.max(a1, p.dot(lr)); b0 = Math.min(b0, p.dot(lu)); b1 = Math.max(b1, p.dot(lu));
    }
    const ext = Math.min(Math.max(a1 - a0, b1 - b0) * 1.05, 6000);
    const size = Math.pow(2, Math.ceil(Math.log2(Math.max(64, ext))));
    const texel = size / 4096;
    const ca = Math.round((a0 + a1) / 2 / texel) * texel, cb = Math.round((b0 + b1) / 2 / texel) * texel;
    const sc = this.sun.shadow.camera;
    sc.left = -size / 2; sc.right = size / 2; sc.top = size / 2; sc.bottom = -size / 2; sc.near = 1; sc.far = 14000;
    sc.updateProjectionMatrix();
    const P = lr.clone().multiplyScalar(ca).addScaledVector(lu, cb).addScaledVector(sunDir, 7000);
    this.sun.position.copy(P);
    this.sun.target.position.copy(P).sub(sunDir);
    this.sun.target.updateMatrixWorld();
  }

  // ---------- time, weather, lights ----------
  setHours(h) { this.hours = h; this.applyLight(); }
  applyLight() {
    const L = lightAt(this.hours), wx = this.wx;
    const e = (Math.max(L.elev, 2) * Math.PI) / 180, a = (L.az * Math.PI) / 180;
    this.sunDir = new THREE.Vector3(Math.sin(a) * Math.cos(e), Math.sin(e), -Math.cos(a) * Math.cos(e)).normalize();
    const gray = new THREE.Color(0x8d939a).lerp(L.haze, 0.35);
    this.sun.color.copy(L.sun).lerp(new THREE.Color(0xdde3ea), wx.gray * 0.6);
    this.sun.intensity = L.sunI * wx.sun * (this.flash || 1);
    this.hemi.color.copy(L.sky).lerp(gray, wx.gray * 0.5);
    this.hemi.groundColor.copy(L.gnd);
    this.hemi.intensity = L.hemiI * wx.hemi * (this.flash ? 2.2 : 1);
    const lit = this.lightMode === 'on' ? 1 : this.lightMode === 'off' ? 0 : clamp(L.lit + wx.gray * 0.3, 0, 1);
    this.U.uLit.value = this.layers.lights ? lit : 0;
    this.U.uGlass.value.set(L.glass.r, L.glass.g, L.glass.b);
    const refl = L.refl.clone().lerp(gray, wx.gray * 0.6);
    this.U.uSkyRefl.value.set(refl.r, refl.g, refl.b);
    const haze = L.haze.clone().lerp(gray.clone().multiplyScalar(L.lit > 0.7 ? 0.25 : 1), wx.gray * 0.7);
    this.scene.fog.color.copy(haze);
    this.scene.background.copy(haze);
    this.U.uWet.value = wx.wet;
    this.U.uSnow.value = wx.snow;
    this.table.material.color.copy(new THREE.Color('#3d4a44').lerp(new THREE.Color('#e6e9ec'), wx.snow * 0.5));
    this.rain.visible = this.layers.weather && wx.rain > 0.05;
    this.precipU.uOpacity.value = 0.13 * Math.min(1, wx.rain) * (L.lit > 0.7 ? 0.6 : 1);
    this.flakes.visible = this.layers.weather && wx.flakes > 0.05;
    this.snowU.uOpacity.value = 0.85 * wx.flakes;
    this.light = L;
    this.dirty = true;
  }
  setWeather(name, animate = true) {
    const to = WEATHER[name] || WEATHER.clear;
    this.weatherName = name;
    if (gsap && animate) gsap.to(this.wx, { ...to, duration: 1.6, ease: 'power2.inOut', overwrite: true, onUpdate: () => this.applyLight() });
    else { Object.assign(this.wx, to); this.applyLight(); }
  }
  setLightMode(m) { this.lightMode = m; this.applyLight(); }
  setLayer(name, on) {
    this.layers[name] = on;
    for (const c of this.chunks.values()) {
      if (c.traffic) c.traffic.visible = this.layers.traffic;
      if (c.trees) c.trees.visible = this.layers.trees;
    }
    this.applyLight();
  }

  // ---------- chunks ----------
  ensureChunks() {
    const pts = this.footprint();
    this.lastFootprint = pts;
    const CM = this.meta.chunkM;
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const p of pts) { x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y); }
    const R = this.viewR + CM * 0.75;
    const want = [];
    for (let cy = Math.max(0, Math.floor((y0 - 60) / CM)); cy <= Math.min(this.meta.chunksY - 1, Math.floor((y1 + 60) / CM)); cy++) {
      for (let cx = Math.max(0, Math.floor((x0 - 60) / CM)); cx <= Math.min(this.meta.chunksX - 1, Math.floor((x1 + 60) / CM)); cx++) {
        const d = Math.hypot((cx + 0.5) * CM - this.target.x, (cy + 0.5) * CM - this.target.y);
        if (d <= R) want.push([`${cx}_${cy}`, d]);
      }
    }
    want.sort((a, b) => a[1] - b[1]);
    const now = performance.now();
    for (const [k] of want) {
      const c = this.chunks.get(k);
      if (c) { c.seen = now; continue; }
      this.chunks.set(k, { key: k, state: 'queued', seen: now });
    }
    this.wanted = new Set(want.map((w) => w[0]));
    this.pending = want.map((w) => w[0]).filter((k) => this.chunks.get(k).state === 'queued');
    const cap = 140;
    if (this.chunks.size > cap) {
      const old = [...this.chunks.values()].filter((c) => c.state === 'ready' && !this.wanted.has(c.key)).sort((a, b) => a.seen - b.seen);
      for (const c of old.slice(0, this.chunks.size - cap)) this.unload(c);
    }
    this.loading ||= 0;
    while (this.loading < 6 && this.pending.length) this.load(this.chunks.get(this.pending.shift()));
    const ready = want.filter(([k]) => this.chunks.get(k).state === 'ready').length;
    this.emit('progress', ready, want.length);
  }

  async load(c) {
    c.state = 'loading';
    this.loading++;
    try {
      const [data, bmp] = await Promise.all([
        this.meta.chunks.includes(c.key) ? fetch(`${this.mapBase}/chunks/${c.key}.json`).then((r) => r.json()) : Promise.resolve(null),
        fetch(`${this.mapBase}/ground/${c.key}.png`).then((r) => (r.ok ? r.blob() : null)).then((b) => (b ? createImageBitmap(b, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' }) : null)),
      ]);
      if (this.chunks.has(c.key)) { c.data = data; c.bmp = bmp; c.state = 'fetched'; (this.buildQueue ||= []).push(c); }
    } catch { c.state = 'queued'; }
    this.loading--;
  }

  build(c) {
    if (!this.chunks.has(c.key)) return;
    const [cx, cy] = c.key.split('_').map(Number);
    const CM = this.meta.chunkM;
    const group = new THREE.Group();
    if (c.bmp) {
      const tex = new THREE.Texture(c.bmp);
      tex.magFilter = tex.minFilter = THREE.NearestFilter; tex.generateMipmaps = false; tex.flipY = false;
      tex.colorSpace = THREE.NoColorSpace; tex.needsUpdate = true;
      const ox = cx * CM, oy = cy * CM;
      const w = Math.min(CM, this.meta.widthM - ox), h = Math.min(CM, this.meta.heightM - oy);
      const geo = new THREE.PlaneGeometry(w, h).rotateX(-Math.PI / 2).translate(ox + w / 2, 0, -(oy + h / 2));
      const mat = patch(new THREE.MeshStandardMaterial({ roughness: 0.9, metalness: 0 }), GROUND_HEAD,
        'varying vec3 vWPos;', 'vWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;', 'groundShade(diffuseColor.rgb, fRough, fMetal);',
        { uGround: this.U.uGround, uGroundSnow: this.U.uGroundSnow, uSnow: this.U.uSnow, uWet: this.U.uWet, uTex: { value: tex }, uOrigin: { value: new THREE.Vector2(ox, oy) }, uChunkM: { value: CM } });
      const g = new THREE.Mesh(geo, mat);
      g.receiveShadow = true;
      c.ground = g;
      this.scene.add(g);
    }
    const d = c.data;
    if (d) {
      const geos = [], treeGeos = [];
      for (const b of d.buildings) {
        try {
          const shape = new THREE.Shape(b.r[0].map(([x, y]) => new THREE.Vector2(x, y)));
          for (const hole of b.r.slice(1)) shape.holes.push(new THREE.Path(hole.map(([x, y]) => new THREE.Vector2(x, y))));
          const rh = b.rh || 0, top = b.h - rh;
          if (top - b.b > 0.3) {
            const g = new THREE.ExtrudeGeometry(shape, { depth: top - b.b, bevelEnabled: false, curveSegments: 1 });
            g.rotateX(-Math.PI / 2); g.translate(0, b.b, 0);
            geos.push(attrs(g, b.k, b.s, top, b.b, b.id));
          }
          if (rh > 0) geos.push(attrs(pyramid(b.r[0], top, b.h), b.k, b.s, b.h, b.b, b.id));
          if (b.i) this.info.set(b.id, b.i);
        } catch { /* broken outline */ }
      }
      if (d.labels?.length) this.labels.set(c.key, d.labels);
      for (const [x, y, z, w, h, v] of d.roofProps) {
        const g = new THREE.BoxGeometry(w, h, w * (0.6 + 0.2 * v)); g.translate(x, z + h / 2, -y);
        geos.push(attrs(g, 6, v / 3 + 0.05, 0, 0, 0));
      }
      for (const [x, y, r] of d.trees) {
        const seed = Math.round(x * 13 + y * 7);
        const g = crown(r, seed); g.translate(x, 1.6 + r * 0.95, -y);
        treeGeos.push(attrs(g, 7, hash01(seed), 0, 0, 0));
        const t = new THREE.CylinderGeometry(0.16, 0.24, 2.2, 5); t.translate(x, 1.1, -y);
        treeGeos.push(attrs(t, 8, 0, 0, 0, 0));
      }
      for (const [x, y, ang, colour, len] of d.cars) {
        const body = new THREE.BoxGeometry(len, 0.75, 1.8); body.translate(0, 0.62, 0);
        const cab = new THREE.BoxGeometry(len * 0.55, 0.55, 1.62); cab.translate(-len * 0.05, 1.27, 0);
        for (const g of [body, cab]) { g.rotateY(ang); g.translate(x, 0, -y); }
        geos.push(attrs(body, 10, 0, colour, 0, 0), attrs(cab, 11, 0, colour, 0, 0));
      }
      for (const [x, y] of d.lamps) {
        const pole = new THREE.CylinderGeometry(0.08, 0.1, 6, 4); pole.translate(x, 3, -y);
        const head = new THREE.BoxGeometry(0.5, 0.18, 0.5); head.translate(x, 6.05, -y);
        geos.push(attrs(pole, 12, 0, 0, 0, 0), attrs(head, 12, 0, 0, 0, 0));
      }
      if (geos.length) {
        const mesh = new THREE.Mesh(mergeGeometries(geos), this.objMat);
        mesh.castShadow = mesh.receiveShadow = true;
        mesh.layers.enable(1);
        group.add(mesh);
      }
      if (treeGeos.length) {
        const trees = new THREE.Mesh(mergeGeometries(treeGeos), this.objMat);
        trees.castShadow = trees.receiveShadow = true;
        trees.visible = this.layers.trees;
        group.add(trees);
        c.trees = trees;
      }
      if (d.lamps.length) {
        const glow = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), this.glowMat, d.lamps.length);
        const m = new THREE.Matrix4();
        d.lamps.forEach(([x, y], i) => { m.makeScale(11, 1, 11).setPosition(x, 0.05, -y); glow.setMatrixAt(i, m); });
        glow.frustumCulled = false;
        group.add(glow);
      }
      if (d.lanes?.length) this.buildTraffic(c, d.lanes);
    }
    c.group = group;
    this.scene.add(group);
    c.state = 'ready';
    c.data = null; c.bmp = null;
    if (gsap && !this.instant) {
      group.scale.y = 0.001;
      gsap.to(group.scale, { y: 1, duration: 0.9, ease: 'expo.out' });
    }
    this.dirty = true;
  }

  buildTraffic(c, lanes) {
    const L = [];
    let total = 0;
    for (const ln of lanes) {
      const n = (ln.length - 1) / 2;
      const pts = new Float32Array(n * 2), cum = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        pts[i * 2] = ln[1 + i * 2]; pts[i * 2 + 1] = ln[2 + i * 2];
        if (i) cum[i] = cum[i - 1] + Math.hypot(pts[i * 2] - pts[i * 2 - 2], pts[i * 2 + 1] - pts[i * 2 - 1]);
      }
      const len = cum[n - 1];
      if (len < 5) continue;
      const slots = Math.max(1, Math.floor(len / 11));
      const seed = Math.round(pts[0] * 7 + pts[1] * 13);
      L.push({ pts, cum, len, speed: ln[0] / 3.6, slots, start: total, off: hash01(seed) * len, jam: hash01(seed + 1), seed });
      total += slots;
    }
    if (!total) return;
    const cars = new THREE.InstancedMesh(CAR_GEO, this.carMat, total);
    const color = new THREE.Color();
    for (let i = 0; i < total; i++) cars.setColorAt(i, color.copy(col(CAR_PALETTE[Math.floor(hash01(i * 31 + total) * CAR_PALETTE.length)])));
    cars.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    cars.frustumCulled = false;
    cars.receiveShadow = true;
    const lights = new THREE.InstancedMesh(LIGHT_GEO, this.carLightMat, total);
    lights.instanceMatrix = cars.instanceMatrix;
    lights.frustumCulled = false;
    const g = new THREE.Group();
    g.add(cars, lights);
    g.visible = this.layers.traffic;
    c.traffic = g; c.lanes = L; c.carMesh = cars;
    this.scene.add(g);
    if (gsap && !this.instant) { g.scale.y = 0.001; gsap.to(g.scale, { y: 1, duration: 0.9, ease: 'expo.out' }); }
  }

  stepTraffic(dt) {
    const demand = demandAt(this.hours) * (this.wx.rain > 0.5 ? 0.85 : 1);
    const active = 0.18 + 0.55 * demand;
    const slow = (this.wx.rain > 0.5 ? 0.82 : 1) * (this.wx.snow > 0.5 ? 0.7 : 1) * (this.wx.fog < 0.3 ? 0.85 : 1);
    let cars = 0, speedSum = 0, jamSum = 0, jammed = 0, lanes = 0;
    for (const c of this.chunks.values()) {
      if (!c.lanes || c.state !== 'ready') continue;
      const arr = c.carMesh.instanceMatrix.array;
      const near = this.wanted?.has(c.key);
      for (const ln of c.lanes) {
        // congestion: busier roads and rush hour slow down; weather slows everything a little
        const jam = clamp(demand * (0.35 + ln.jam * 0.9) - 0.25, 0, 1) * (ln.speed > 15 / 3.6 * 2 ? 1 : 0.6);
        const v = ln.speed * (1 - 0.78 * jam * jam) * slow;
        ln.off = (ln.off + v * dt) % ln.len;
        if (near) { lanes++; jamSum += jam; if (jam > 0.6) jammed++; }
        const cum = ln.cum, pts = ln.pts;
        for (let k = 0; k < ln.slots; k++) {
          const o = (ln.start + k) * 16;
          if (!near || hash01(ln.seed * 97 + k) >= active) { arr[o] = 0; arr[o + 5] = 0; arr[o + 10] = 0; arr[o + 12] = 0; arr[o + 14] = 0; continue; }
          cars++; speedSum += v;
          const s = (ln.off + ((k + 0.35 * hash01(ln.seed + k * 7)) / ln.slots) * ln.len) % ln.len;
          let i = 1;
          while (i < cum.length - 1 && cum[i] < s) i++;
          const seg = cum[i] - cum[i - 1] || 1, t = (s - cum[i - 1]) / seg;
          const x0 = pts[i * 2 - 2], y0 = pts[i * 2 - 1], x1 = pts[i * 2], y1 = pts[i * 2 + 1];
          const dx = (x1 - x0) / seg, dy = (y1 - y0) / seg;
          const sx = hash01(ln.seed + k * 13) > 0.9 ? 1.5 : 1;
          arr[o] = dx * sx; arr[o + 1] = 0; arr[o + 2] = -dy * sx; arr[o + 3] = 0;
          arr[o + 4] = 0; arr[o + 5] = 1; arr[o + 6] = 0; arr[o + 7] = 0;
          arr[o + 8] = -dy; arr[o + 9] = 0; arr[o + 10] = -dx; arr[o + 11] = 0;
          arr[o + 12] = x0 + (x1 - x0) * t; arr[o + 13] = 0; arr[o + 14] = -(y0 + (y1 - y0) * t); arr[o + 15] = 1;
        }
      }
      c.carMesh.instanceMatrix.needsUpdate = true;
    }
    this.stats = { cars, avgKmh: cars ? (speedSum / cars) * 3.6 : 0, congestion: lanes ? (jamSum / lanes) * 10 : 0, jammed, demand };
  }

  unload(c) {
    for (const o of [c.group, c.traffic]) {
      if (!o) continue;
      this.scene.remove(o);
      o.traverse((m) => { if (m.isInstancedMesh) m.dispose(); else if (m.isMesh) m.geometry.dispose(); });
    }
    if (c.ground) { this.scene.remove(c.ground); c.ground.geometry.dispose(); c.ground.material.uniforms?.uTex?.value?.dispose(); c.ground.material.dispose(); }
    this.labels.delete(c.key);
    this.chunks.delete(c.key);
  }

  // ---------- frame ----------
  frame() {
    if (!this.size) return;
    const dt = Math.min(0.1, this.clock.getDelta());
    this.simT += dt;
    const key = `${this.target.x.toFixed(2)},${this.target.y.toFixed(2)},${this.dist.toFixed(2)},${this.yaw.toFixed(4)},${this.pitch.toFixed(4)},${this.size.w},${this.size.h}`;
    if (key !== this.camKey) { this.camKey = key; this.camMoved = true; this.dirty = true; }
    this.updateCamera();
    if (this.camMoved || !this.pending) { this.ensureChunks(); this.camMoved = false; }
    else if (this.pending.length && this.loading < 6) this.ensureChunks();
    const t0 = performance.now();
    while (this.buildQueue?.length && performance.now() - t0 < 12) this.build(this.buildQueue.shift());
    if (this.layers.traffic) { this.stepTraffic(dt); this.dirty = true; }
    if (this.rain.visible || this.flakes.visible) {
      this.precipU.uTime.value = this.simT;
      this.precipU.uCenter.value.set(this.target.x, 0, -this.target.y);
      this.precipU.uBox.value = clamp(this.dist * 1.2, 200, 1400);
      this.precipU.uSpeed.value = 120 * Math.min(this.wx.rain, 1.6);
      this.precipU.uLen.value = 6 + this.wx.rain * 3;
      this.dirty = true;
    }
    if (this.wx.rain > 1.5 && this.layers.weather && !this.flash && Math.random() < dt * 0.25) {
      this.flash = 6; this.applyLight();
      setTimeout(() => { this.flash = 0; this.applyLight(); }, 90 + Math.random() * 120);
    }
    if (!this.dirty) return;
    this.dirty = false;
    this.fitShadow(this.lastFootprint || this.footprint());
    const r = this.renderer;
    r.setRenderTarget(this.rt);
    r.render(this.scene, this.cam);
    this.post.uniforms.tColor.value = this.rt.texture;
    this.post.uniforms.tDepth.value = this.rt.depthTexture;
    r.setRenderTarget(null);
    r.render(this.postScene, this.postCam);
    this.emit('frame');
  }

  // ---------- picking ----------
  pick(px, py) {
    const { w, h } = this.size;
    const pc = this.cam.clone();
    pc.setViewOffset(w, h, px, py, 1, 1);
    pc.updateProjectionMatrix();
    pc.layers.set(1);
    const r = this.renderer;
    const fog = this.scene.fog;
    this.scene.overrideMaterial = this.idMat; this.scene.fog = null;
    r.setRenderTarget(this.pickRT);
    r.setClearColor(0x000000, 1); r.clear();
    r.render(this.scene, pc);
    r.setRenderTarget(null);
    this.scene.overrideMaterial = null; this.scene.fog = fog;
    const buf = new Uint8Array(4);
    r.readRenderTargetPixels(this.pickRT, 0, 0, 1, 1, buf);
    return buf[0] + buf[1] * 256 + buf[2] * 65536;
  }
  select(id) { this.sel = id || 0; this.U.uSel.value = this.sel; this.dirty = true; this.emit('select', this.sel, this.info.get(this.sel)); }
  setHover(id) { if (id === this.hover) return; this.hover = id; this.U.uHover.value = id; this.dirty = true; this.renderer.domElement.style.cursor = id ? 'pointer' : ''; }

  // ---------- controls: drag to pan, right-drag / shift-drag to orbit, wheel / pinch to zoom ----------
  bindControls() {
    const el = this.renderer.domElement;
    el.tabIndex = 0;
    const ptrs = new Map();
    let mode = null, grab = null, last = null, moved = 0, lastT = 0, pinch = null;
    const vel = new THREE.Vector2();
    const rect = () => el.getBoundingClientRect();
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    el.addEventListener('pointerdown', (e) => {
      el.setPointerCapture(e.pointerId);
      const r = rect();
      ptrs.set(e.pointerId, { x: e.clientX - r.left, y: e.clientY - r.top });
      moved = 0; vel.set(0, 0); lastT = performance.now();
      gsap?.killTweensOf(this.flyState || {});
      cancelAnimationFrame(this.inertia);
      this.emit('interact');
      const p = ptrs.get(e.pointerId);
      last = { ...p };
      if (ptrs.size === 2) {
        const [a, b] = [...ptrs.values()];
        pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), ang: Math.atan2(b.y - a.y, b.x - a.x), dist: this.dist, yaw: this.yaw, my: (a.y + b.y) / 2, pitch: this.pitch,
          mid: this.groundAt((a.x + b.x) / 2, (a.y + b.y) / 2) };
        mode = 'pinch';
      } else {
        mode = e.button === 2 || e.shiftKey || e.altKey ? 'rotate' : 'pan';
        grab = this.groundAt(p.x, p.y);
      }
    });
    el.addEventListener('pointermove', (e) => {
      const r = rect();
      const x = e.clientX - r.left, y = e.clientY - r.top;
      if (!ptrs.has(e.pointerId)) {
        if (e.pointerType === 'mouse' && !e.buttons) {
          clearTimeout(this.hoverT);
          this.hoverT = setTimeout(() => this.setHover(this.pick(x, y)), 50);
        }
        return;
      }
      ptrs.set(e.pointerId, { x, y });
      if (mode === 'pinch' && ptrs.size === 2) {
        const [a, b] = [...ptrs.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y), ang = Math.atan2(b.y - a.y, b.x - a.x);
        this.dist = pinch.dist * (pinch.d / Math.max(10, d));
        this.yaw = pinch.yaw - (ang - pinch.ang);
        this.pitch = pinch.pitch + (((a.y + b.y) / 2 - pinch.my) / this.size.h) * 1.5;
        this.updateCamera();
        const g = this.groundAt((a.x + b.x) / 2, (a.y + b.y) / 2);
        this.target.add(pinch.mid.clone().sub(g));
        moved = 99; this.emit('move'); return;
      }
      const dx = x - last.x, dy = y - last.y;
      moved += Math.abs(dx) + Math.abs(dy);
      if (mode === 'rotate') {
        this.yaw -= dx * 0.006;
        this.pitch += dy * 0.004;
      } else if (mode === 'pan' && grab) {
        this.updateCamera();
        const g = this.rayGround(x, y);
        if (g) {
          const before = this.target.clone();
          this.target.add(grab.clone().sub(g));
          this.clampView();
          const now = performance.now(), dtm = Math.max(1, now - lastT);
          vel.copy(this.target.clone().sub(before)).multiplyScalar(16 / dtm);
          lastT = now;
        }
      }
      last = { x, y };
      this.setHover(0);
      this.emit('move');
    });
    const end = (e) => {
      if (!ptrs.has(e.pointerId)) return;
      ptrs.delete(e.pointerId);
      if (ptrs.size === 1) { const p = [...ptrs.values()][0]; last = { ...p }; mode = 'pan'; grab = this.groundAt(p.x, p.y); return; }
      if (ptrs.size) return;
      if (moved < 6 && e.type === 'pointerup' && mode === 'pan') {
        const r = rect();
        this.select(this.pick(e.clientX - r.left, e.clientY - r.top));
        mode = null;
        return;
      }
      if (mode === 'pan' && performance.now() - lastT < 80 && vel.length() > 0.05) {
        const step = () => {
          vel.multiplyScalar(0.92);
          this.target.add(vel);
          this.emit('move');
          if (vel.length() > 0.02) this.inertia = requestAnimationFrame(step);
        };
        this.inertia = requestAnimationFrame(step);
      }
      mode = null;
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
    el.addEventListener('wheel', (e) => {
      e.preventDefault();
      const r = rect();
      const px = e.clientX - r.left, py = e.clientY - r.top;
      const before = this.groundAt(px, py);
      this.dist *= Math.exp(e.deltaY * (e.ctrlKey ? 0.01 : 0.0012));
      this.updateCamera();
      const after = this.groundAt(px, py);
      this.target.add(before.sub(after));
      this.emit('interact'); this.emit('move');
    }, { passive: false });
    el.addEventListener('dblclick', (e) => {
      const r = rect();
      this.flyTo(this.groundAt(e.clientX - r.left, e.clientY - r.top), this.dist / 2.2);
    });
    addEventListener('keydown', (e) => {
      if (e.target.closest?.('input, textarea, [role="slider"]')) return;
      const k = e.key, s = this.dist * 0.15;
      const fwd = new THREE.Vector2(-Math.sin(this.yaw), Math.cos(this.yaw)), rt = new THREE.Vector2(Math.cos(this.yaw), Math.sin(this.yaw));
      if (k === 'ArrowLeft') this.target.addScaledVector(rt, -s);
      else if (k === 'ArrowRight') this.target.addScaledVector(rt, s);
      else if (k === 'ArrowUp') this.target.addScaledVector(fwd, s);
      else if (k === 'ArrowDown') this.target.addScaledVector(fwd, -s);
      else if (k === '+' || k === '=') this.flyTo(null, this.dist / 1.6);
      else if (k === '-' || k === '_') this.flyTo(null, this.dist * 1.6);
      else if (k === 'q' || k === 'Q') this.rotateBy(-Math.PI / 4);
      else if (k === 'e' || k === 'E') this.rotateBy(Math.PI / 4);
      else return;
      this.emit('move');
    });
  }

  flyTo(at, dist, { yaw, pitch, duration = 1.0 } = {}) {
    const to = { x: at ? at.x : this.target.x, y: at ? at.y : this.target.y, ld: Math.log(clamp(dist ?? this.dist, 90, this.maxDist())), yaw: yaw ?? this.yaw, pitch: pitch ?? this.pitch };
    if (!gsap) { this.target.set(to.x, to.y); this.dist = Math.exp(to.ld); this.yaw = to.yaw; this.pitch = to.pitch; return null; }
    const o = this.flyState = { x: this.target.x, y: this.target.y, ld: Math.log(this.dist), yaw: this.yaw, pitch: this.pitch };
    return gsap.to(o, { ...to, duration, ease: 'power3.inOut',
      onUpdate: () => { this.target.set(o.x, o.y); this.dist = Math.exp(o.ld); this.yaw = o.yaw; this.pitch = o.pitch; },
      onComplete: () => this.emit('move') });
  }
  rotateBy(a) { this.flyTo(null, null, { yaw: this.yaw + a, duration: 0.8 }); }

  snapshot() { this.dirty = true; this.frame(); return this.renderer.domElement; }

  destroy() {
    cancelAnimationFrame(this.raf);
    for (const c of [...this.chunks.values()]) this.unload(c);
    this.renderer.dispose(); this.renderer.forceContextLoss(); this.renderer.domElement.remove();
  }
}
