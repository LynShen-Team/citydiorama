// Live, game-style city renderer: streams 256 m chunks as the camera moves, renders them with three.js,
// and turns the frame into pixel art (low-res render, palette posterisation, world-locked dithering, outlines).
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { OBJ_HEAD, GROUND_HEAD, patch } from '../render/shaders.js';
import { STYLES, CAR_PALETTE } from '../render/styles.js';

const gsap = window.gsap || null;
const ELEV = (30 * Math.PI) / 180; // classic 2:1 pixel-art angle
const col = (h) => new THREE.Color(h);
const v3 = (h) => { const c = col(h); return new THREE.Vector3(c.r, c.g, c.b); };

// ---------- time of day: lighting keyframes ----------
// [hour, sunElevDeg, sunAzDeg, sunColor, sunIntensity, hemiSky, hemiGround, hemiIntensity, lit, glass, skyReflection]
const NIGHT = [50, 160, '#8fa6d6', 0.4, '#46526e', '#16161a', 0.95, 1, '#141a22', '#1e2838'];
const KEYS = [
  [0, ...NIGHT], [5, ...NIGHT],
  [6.2, 6, 95, '#ffb488', 2.0, '#c4b4bc', '#4e443e', 0.55, 0.55, '#3a3a44', '#e6b898'],
  [8, 30, 125, '#fff0dc', 3.4, '#e2e6ea', '#867a66', 0.62, 0, '#3a4c5a', '#b8cde0'],
  [13, 55, 190, '#fff4e4', 3.8, '#e4e8ec', '#867a66', 0.65, 0, '#3a4c5a', '#b8cde0'],
  [16.5, 30, 235, '#ffe8cc', 3.6, '#e0e2e6', '#7e7262', 0.7, 0, '#3a4c5a', '#c8d2dc'],
  [18, 18, 252, '#ffdcb8', 3.0, '#dcdae2', '#7a7066', 0.95, 0.12, '#4a4646', '#f0c89a'],
  [19.3, 3, 265, '#ff8a5a', 1.4, '#6a6a88', '#2a2a30', 0.55, 0.75, '#2a2a34', '#a07a7a'],
  [20.5, ...NIGHT], [24, ...NIGHT],
];
function lightAt(h) {
  h = ((h % 24) + 24) % 24;
  let i = 0;
  while (i < KEYS.length - 2 && KEYS[i + 1][0] <= h) i++;
  const a = KEYS[i], b = KEYS[i + 1], t = (h - a[0]) / (b[0] - a[0] || 1);
  const n = (k) => a[k] + (b[k] - a[k]) * t;
  const c = (k) => col(a[k]).lerp(col(b[k]), t);
  return { elev: n(1), az: n(2), sun: c(3), sunI: n(4), sky: c(5), gnd: c(6), hemiI: n(7), lit: n(8), glass: c(9), refl: c(10) };
}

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

// ---------- post-processing: pixel art ----------
const POST_FRAG = /* glsl */ `
  uniform sampler2D tColor; uniform sampler2D tDepth;
  uniform vec2 uRT; uniform vec2 uOffset; uniform float uScale; uniform float uPixel; uniform vec2 uOrigin;
  varying vec2 vUv;
  float bayer(vec2 p) {
    int x = int(mod(p.x, 4.0)), y = int(mod(p.y, 4.0)), i = y * 4 + x;
    int m[16] = int[16](0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5);
    for (int k = 0; k < 16; k++) if (k == i) return (float(m[k]) + 0.5) / 16.0 - 0.5;
    return 0.0;
  }
  void main() {
    // canvas pixel → render-target texel (nearest), shifted by the sub-pixel camera offset
    vec2 p = (gl_FragCoord.xy - uOffset) / uScale;
    vec2 texel = floor(p) + 0.5;
    vec2 uv = texel / uRT;
    vec3 c = texture2D(tColor, uv).rgb;
    if (uPixel > 0.5) {
      float d = texture2D(tDepth, uv).r;
      float dr = texture2D(tDepth, uv + vec2(1.0, 0.0) / uRT).r;
      float du = texture2D(tDepth, uv + vec2(0.0, 1.0) / uRT).r;
      float dl = texture2D(tDepth, uv - vec2(1.0, 0.0) / uRT).r;
      float dd = texture2D(tDepth, uv - vec2(0.0, 1.0) / uRT).r;
      float edge = max(max(dr - d, du - d), max(dl - d, dd - d));
      if (edge > 0.0006) c *= 0.55;
    }
    gl_FragColor = vec4(c, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    if (uPixel > 0.5) {
      vec3 q = gl_FragColor.rgb;
      float t = bayer(texel + uOrigin) * 0.035;
      q = floor((q + t) * 16.0 + 0.5) / 16.0;            // 17 levels per channel
      float m = dot(q, vec3(0.333));
      q = clamp(m + (q - m) * 1.15, 0.0, 1.0);           // a touch more saturation
      gl_FragColor.rgb = q;
    }
  }
`;

const ID_VERT = /* glsl */ `attribute float aId; varying float vId; void main() { vId = aId; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const ID_FRAG = /* glsl */ `varying float vId; void main() { float id = floor(vId + 0.5); gl_FragColor = vec4(mod(id, 256.0) / 255.0, mod(floor(id / 256.0), 256.0) / 255.0, floor(id / 65536.0) / 255.0, 1.0); }`;

export class World {
  constructor(container, { mapBase, pixel = true, interactive = true, pixelSize = 3 } = {}) {
    Object.assign(this, { container, mapBase, pixel, interactive, pixelSize });
    this.chunks = new Map();
    this.info = new Map();          // building id → OSM facts
    this.dirty = true;
    this.sel = 0; this.hover = 0;
    this.hours = 12; this.snow = 0;
    this.azim = Math.PI / 4;
    this.listeners = {};
  }

  on(ev, fn) { (this.listeners[ev] ||= []).push(fn); }
  emit(ev, ...a) { for (const fn of this.listeners[ev] || []) fn(...a); }

  async init() {
    this.meta = await fetch(`${this.mapBase}/world.json`).then((r) => r.json());
    const { widthM: W, heightM: H } = this.meta;
    this.target = new THREE.Vector2(W / 2, H / 2);
    this.mpp = 0.35; // metres per CSS pixel

    const r = this.renderer = new THREE.WebGLRenderer({ antialias: false, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
    r.setPixelRatio(1);
    r.outputColorSpace = THREE.SRGBColorSpace;
    r.toneMapping = THREE.NeutralToneMapping;
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFSoftShadowMap;
    r.domElement.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block;touch-action:none';
    this.container.append(r.domElement);

    const s = this.scene = new THREE.Scene();
    this.hemi = new THREE.HemisphereLight(0xffffff, 0x888888, 0.6);
    this.sun = new THREE.DirectionalLight(0xffffff, 3);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(4096, 4096);
    this.sun.shadow.bias = -0.0005;
    this.sun.shadow.normalBias = 0.15;
    s.add(this.hemi, this.sun, this.sun.target);
    this.cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 30000);

    const day = STYLES.day, snow = STYLES.snow;
    const gpal = Array.from({ length: 16 }, (_, i) => v3(day.ground[i] || '#ff00ff'));
    const gsnow = Array.from({ length: 16 }, (_, i) => v3(snow.ground[i] || day.ground[i] || '#ff00ff'));
    this.U = {
      uWalls: { value: day.walls.flat().map(v3) }, uRoofs: { value: day.roofs.flat().map(v3) },
      uGlass: { value: v3(day.glass) }, uSkyRefl: { value: v3(day.skyRefl) }, uTrees: { value: day.trees.map(v3) },
      uSlab: { value: day.slab.map(v3) }, uCars: { value: CAR_PALETTE.map(v3) }, uLit: { value: 0 }, uSnow: { value: 0 },
      uSel: { value: 0 }, uHover: { value: 0 }, uGround: { value: gpal }, uGroundSnow: { value: gsnow },
    };
    this.objMat = patch(new THREE.MeshStandardMaterial({ roughness: 0.85, metalness: 0 }), OBJ_HEAD.replace('SLAB_EDGE', '1.0'),
      'attribute vec4 aInfo; attribute float aId; varying vec4 vInfo; varying vec3 vWPos; varying vec3 vWNrm; varying float vId;',
      'vInfo = aInfo; vId = aId; vWPos = (modelMatrix * vec4(transformed, 1.0)).xyz; vWNrm = normalize(mat3(modelMatrix) * objectNormal);',
      'facade(diffuseColor.rgb, fRough, fMetal, fEmit);', this.U);

    // land around and under the chunks, so the window is always full
    this.base = new THREE.Mesh(new THREE.PlaneGeometry(60000, 60000).rotateX(-Math.PI / 2),
      new THREE.MeshStandardMaterial({ color: col(day.ground[0]), roughness: 1 }));
    this.base.position.set(W / 2, -0.06, -H / 2);
    this.base.receiveShadow = true;
    s.add(this.base);

    this.glowMat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: { uLit: this.U.uLit },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position,1.0); }',
      fragmentShader: 'uniform float uLit; varying vec2 vUv; void main(){ float d = length(vUv - 0.5) * 2.0; float a = pow(max(0.0, 1.0 - d), 2.8); gl_FragColor = vec4(vec3(1.0, 0.7, 0.36) * a * 0.32 * uLit, 1.0); }',
    });

    // post
    this.post = new THREE.ShaderMaterial({
      uniforms: { tColor: { value: null }, tDepth: { value: null }, uRT: { value: new THREE.Vector2() }, uOffset: { value: new THREE.Vector2() },
        uScale: { value: 1 }, uPixel: { value: 1 }, uOrigin: { value: new THREE.Vector2() } },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: POST_FRAG, depthTest: false, depthWrite: false, toneMapped: true,
    });
    this.postScene = new THREE.Scene();
    this.postScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.post));
    this.postCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.idMat = new THREE.ShaderMaterial({ vertexShader: ID_VERT, fragmentShader: ID_FRAG });
    this.pickRT = new THREE.WebGLRenderTarget(1, 1);

    this.setHours(this.hours);
    this.resize();
    new ResizeObserver(() => this.resize()).observe(this.container);
    if (this.interactive) this.bindControls();
    const loop = () => { this.frame(); this.raf = requestAnimationFrame(loop); };
    loop();
    return this;
  }

  // ---------- view ----------
  basis() {
    const a = this.azim;
    const dir = new THREE.Vector3(Math.sin(a) * Math.cos(ELEV), Math.sin(ELEV), Math.cos(a) * Math.cos(ELEV));
    const right = new THREE.Vector3(0, 1, 0).cross(dir).normalize();
    const up = dir.clone().cross(right);
    return { dir, right, up };
  }

  resize() {
    const w = this.container.clientWidth, h = this.container.clientHeight;
    if (!w || !h) return;
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.size = { w, h };
    this.renderer.setSize(Math.round(w * this.dpr), Math.round(h * this.dpr), false);
    this.rt?.dispose();
    const scale = this.pixel ? this.dpr * this.pixelSize : 1;       // canvas pixels per render-target texel
    const rw = Math.ceil((w * this.dpr) / scale) + 2, rh = Math.ceil((h * this.dpr) / scale) + 2;
    this.rt = new THREE.WebGLRenderTarget(rw, rh, { type: THREE.HalfFloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
    this.rt.depthTexture = new THREE.DepthTexture(rw, rh);
    this.rt.depthTexture.type = THREE.FloatType;
    this.post.uniforms.uRT.value.set(rw, rh);
    this.post.uniforms.uScale.value = scale;
    this.post.uniforms.uPixel.value = this.pixel ? 1 : 0;
    this.rtScale = scale;
    this.dirty = true;
  }

  setPixel(on) { this.pixel = on; this.resize(); }

  clampView() {
    const { widthM: W, heightM: H } = this.meta;
    this.target.x = Math.min(W, Math.max(0, this.target.x));
    this.target.y = Math.min(H, Math.max(0, this.target.y));
    this.mpp = Math.min(this.maxMpp(), Math.max(0.08, this.mpp));
  }
  maxMpp() { return Math.min(1.1, (Math.min(this.meta.widthM, this.meta.heightM) * 1.1) / Math.max(this.size?.w || 1000, 600)); }

  updateCamera() {
    this.clampView();
    const { dir, right, up } = this.basis();
    const { w, h } = this.size;
    const unit = (this.mpp * this.rtScale) / this.dpr;            // world metres per render-target texel
    const T = new THREE.Vector3(this.target.x, 0, -this.target.y);
    const r = T.dot(right), u = T.dot(up), d = T.dot(dir);
    const rs = Math.round(r / unit) * unit, us = Math.round(u / unit) * unit;
    const halfW = (this.rt.width * unit) / 2, halfH = (this.rt.height * unit) / 2;
    const cam = this.cam;
    cam.left = -halfW; cam.right = halfW; cam.top = halfH; cam.bottom = -halfH;
    cam.position.copy(right.clone().multiplyScalar(rs).addScaledVector(up, us).addScaledVector(dir, d + 8000));
    cam.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(right, up, dir));
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld();
    // sub-texel remainder becomes a smooth offset of the upscaled image; the RT has one spare texel per side
    const offX = ((rs - r) / unit) * this.rtScale, offY = ((us - u) / unit) * this.rtScale;
    const extraX = (this.rt.width * this.rtScale - w * this.dpr) / 2, extraY = (this.rt.height * this.rtScale - h * this.dpr) / 2;
    this.post.uniforms.uOffset.value.set(offX - extraX, offY - extraY);
    this.post.uniforms.uOrigin.value.set(Math.round(rs / unit), Math.round(us / unit));
    this.view = { dir, right, up, halfW, halfH, unit };
  }

  // ground footprint of the view (with room for the tallest buildings) → chunk index range
  visibleChunks(margin = 0) {
    const { dir, right, up, halfW, halfH } = this.view;
    const c = this.cam.position;
    const pts = [];
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
      const o = c.clone().addScaledVector(right, sx * halfW).addScaledVector(up, sy * halfH);
      for (const y of [0, this.meta.maxH]) {
        const t = (o.y - y) / dir.y;
        const p = o.clone().addScaledVector(dir, -t);
        pts.push([p.x, -p.z]);
      }
    }
    const CM = this.meta.chunkM;
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    return {
      x0: Math.max(0, Math.floor(Math.min(...xs) / CM) - margin), x1: Math.min(this.meta.chunksX - 1, Math.floor(Math.max(...xs) / CM) + margin),
      y0: Math.max(0, Math.floor(Math.min(...ys) / CM) - margin), y1: Math.min(this.meta.chunksY - 1, Math.floor(Math.max(...ys) / CM) + margin),
      pts,
    };
  }

  fitShadow() {
    const { pts } = this.visibleChunks();
    const sunDir = this.sunDir;
    const look = new THREE.Matrix4().lookAt(sunDir, new THREE.Vector3(), new THREE.Vector3(0, 1, 0));
    const lr = new THREE.Vector3().setFromMatrixColumn(look, 0), lu = new THREE.Vector3().setFromMatrixColumn(look, 1);
    let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
    for (const [x, y] of pts) for (const hgt of [0, this.meta.maxH]) {
      const p = new THREE.Vector3(x, hgt, -y);
      a0 = Math.min(a0, p.dot(lr)); a1 = Math.max(a1, p.dot(lr)); b0 = Math.min(b0, p.dot(lu)); b1 = Math.max(b1, p.dot(lu));
    }
    const ext = Math.max(a1 - a0, b1 - b0) * 1.05;
    const size = Math.pow(2, Math.ceil(Math.log2(Math.max(64, ext))));
    const texel = size / 4096;
    const ca = Math.round((a0 + a1) / 2 / texel) * texel, cb = Math.round((b0 + b1) / 2 / texel) * texel;
    const sc = this.sun.shadow.camera;
    sc.left = -size / 2; sc.right = size / 2; sc.top = size / 2; sc.bottom = -size / 2; sc.near = 1; sc.far = 12000;
    sc.updateProjectionMatrix();
    const P = lr.clone().multiplyScalar(ca).addScaledVector(lu, cb).addScaledVector(sunDir, 6000);
    this.sun.position.copy(P);
    this.sun.target.position.copy(P).sub(sunDir);
    this.sun.target.updateMatrixWorld();
  }

  setHours(h) {
    this.hours = h;
    const L = lightAt(h);
    const e = (Math.max(L.elev, 2) * Math.PI) / 180, a = (L.az * Math.PI) / 180;
    this.sunDir = new THREE.Vector3(Math.sin(a) * Math.cos(e), Math.sin(e), -Math.cos(a) * Math.cos(e)).normalize();
    this.sun.color.copy(L.sun); this.sun.intensity = L.sunI;
    this.hemi.color.copy(L.sky); this.hemi.groundColor.copy(L.gnd); this.hemi.intensity = L.hemiI;
    this.U.uLit.value = L.lit;
    this.U.uGlass.value.set(L.glass.r, L.glass.g, L.glass.b);
    this.U.uSkyRefl.value.set(L.refl.r, L.refl.g, L.refl.b);
    this.dirty = true;
  }

  setSnow(on, animate = true) {
    const to = on ? 1 : 0;
    const apply = () => {
      const v = this.U.uSnow.value;
      this.base.material.color.copy(col(STYLES.day.ground[0])).lerp(col(STYLES.snow.ground[0]), v);
      this.dirty = true;
    };
    if (gsap && animate) gsap.to(this.U.uSnow, { value: to, duration: 1.2, ease: 'power2.inOut', onUpdate: apply });
    else { this.U.uSnow.value = to; apply(); }
  }

  // ---------- chunks ----------
  ensureChunks() {
    const vis = this.visibleChunks(0);
    const want = [];
    for (let y = vis.y0; y <= vis.y1; y++) for (let x = vis.x0; x <= vis.x1; x++) want.push(`${x}_${y}`);
    const cx = this.target.x / this.meta.chunkM, cy = this.target.y / this.meta.chunkM;
    want.sort((p, q) => {
      const [px, py] = p.split('_').map(Number), [qx, qy] = q.split('_').map(Number);
      return Math.hypot(px + 0.5 - cx, py + 0.5 - cy) - Math.hypot(qx + 0.5 - cx, qy + 0.5 - cy);
    });
    const now = performance.now();
    for (const k of want) {
      const c = this.chunks.get(k);
      if (c) { c.seen = now; continue; }
      this.chunks.set(k, { key: k, state: 'queued', seen: now });
    }
    this.pending = want.filter((k) => this.chunks.get(k).state === 'queued');
    // unload chunks that have been off-screen for a while
    if (this.chunks.size > 90) {
      const old = [...this.chunks.values()].filter((c) => c.state === 'ready' && now - c.seen > 4000).sort((a, b) => a.seen - b.seen);
      for (const c of old.slice(0, this.chunks.size - 90)) this.unload(c);
    }
    this.loading = this.loading || 0;
    while (this.loading < 4 && this.pending.length) this.load(this.chunks.get(this.pending.shift()));
    this.emit('progress', want.filter((k) => this.chunks.get(k).state === 'ready').length, want.length);
  }

  async load(c) {
    c.state = 'loading';
    this.loading++;
    const base = `${this.mapBase}`;
    try {
      const [data, bmp] = await Promise.all([
        this.meta.chunks.includes(c.key) ? fetch(`${base}/chunks/${c.key}.json`).then((r) => r.json()) : Promise.resolve(null),
        fetch(`${base}/ground/${c.key}.png`).then((r) => (r.ok ? r.blob() : null)).then((b) => (b ? createImageBitmap(b, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' }) : null)),
      ]);
      c.data = data; c.bmp = bmp; c.state = 'fetched';
      (this.buildQueue ||= []).push(c);
    } catch { c.state = 'queued'; }
    this.loading--;
  }

  build(c) {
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
        { uGround: this.U.uGround, uGroundSnow: this.U.uGroundSnow, uSnow: this.U.uSnow, uTex: { value: tex }, uOrigin: { value: new THREE.Vector2(ox, oy) }, uChunkM: { value: CM } });
      const g = new THREE.Mesh(geo, mat);
      g.receiveShadow = true;
      c.ground = g;
      this.scene.add(g);
    }
    const d = c.data;
    if (d) {
      const geos = [];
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
      for (const [x, y, z, w, h, v] of d.roofProps) {
        const g = new THREE.BoxGeometry(w, h, w * (0.6 + 0.2 * v)); g.translate(x, z + h / 2, -y);
        geos.push(attrs(g, 6, v / 3 + 0.05, 0, 0, 0));
      }
      for (const [x, y, r] of d.trees) {
        const seed = Math.round(x * 13 + y * 7);
        const g = crown(r, seed); g.translate(x, 1.6 + r * 0.95, -y);
        geos.push(attrs(g, 7, hash01(seed), 0, 0, 0));
        const t = new THREE.CylinderGeometry(0.16, 0.24, 2.2, 5); t.translate(x, 1.1, -y);
        geos.push(attrs(t, 8, 0, 0, 0, 0));
      }
      for (const [x, y, ang, colour, len] of d.cars) {
        const body = new THREE.BoxGeometry(len, 0.75, 1.8); body.translate(0, 0.62, 0);
        const cab = new THREE.BoxGeometry(len * (len > 5 ? 0.85 : 0.55), len > 5 ? 0.9 : 0.55, 1.62);
        cab.translate(len > 5 ? 0 : -len * 0.05, len > 5 ? 1.45 : 1.27, 0);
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
        for (const g of geos) g.dispose();
      }
      if (d.lamps.length) {
        const glow = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), this.glowMat, d.lamps.length);
        const m = new THREE.Matrix4();
        d.lamps.forEach(([x, y], i) => { m.makeScale(11, 1, 11).setPosition(x, 0.05, -y); glow.setMatrixAt(i, m); });
        glow.frustumCulled = false;
        group.add(glow);
      }
    }
    c.group = group;
    this.scene.add(group);
    c.state = 'ready';
    c.data = null; c.bmp = null;
    // buildings grow out of the ground
    if (gsap && !this.instant) {
      group.scale.y = 0.001;
      gsap.to(group.scale, { y: 1, duration: 0.9, ease: 'expo.out', onUpdate: () => { this.dirty = true; } });
    }
    this.dirty = true;
  }

  unload(c) {
    if (c.group) {
      this.scene.remove(c.group);
      c.group.traverse((o) => { if (o.isMesh) o.geometry.dispose(); });
    }
    if (c.ground) { this.scene.remove(c.ground); c.ground.geometry.dispose(); c.ground.material.uniforms?.uTex?.value?.dispose(); c.ground.material.dispose(); }
    this.chunks.delete(c.key);
  }

  // ---------- frame ----------
  frame() {
    if (!this.size) return;
    const camKey = `${this.target.x.toFixed(3)},${this.target.y.toFixed(3)},${this.mpp.toFixed(5)},${this.azim.toFixed(4)}`;
    if (camKey !== this.camKey) { this.camKey = camKey; this.dirty = true; this.camMoved = true; }
    this.updateCamera();
    if (this.camMoved || !this.pending) { this.ensureChunks(); this.camMoved = false; }
    else if (this.pending.length && this.loading < 4) this.ensureChunks();
    // build at most ~12 ms of chunks per frame
    const t0 = performance.now();
    while (this.buildQueue?.length && performance.now() - t0 < 12) this.build(this.buildQueue.shift());
    if (!this.dirty) return;
    this.dirty = false;
    this.fitShadow();
    const r = this.renderer;
    r.setRenderTarget(this.rt);
    r.render(this.scene, this.cam);
    this.post.uniforms.tColor.value = this.rt.texture;
    this.post.uniforms.tDepth.value = this.rt.depthTexture;
    r.setRenderTarget(null);
    r.render(this.postScene, this.postCam);
    this.emit('frame');
  }

  // ---------- coordinates ----------
  // world ground point (x east, y north, metres) under a CSS pixel of the container
  groundAt(px, py) {
    const { right, up, dir } = this.basis();
    const { w, h } = this.size;
    const T = new THREE.Vector3(this.target.x, 0, -this.target.y);
    const rc = T.dot(right) + (px - w / 2) * this.mpp, uc = T.dot(up) + (h / 2 - py) * this.mpp;
    const d = T.dot(dir);
    const o = right.clone().multiplyScalar(rc).addScaledVector(up, uc).addScaledVector(dir, d);
    const t = o.y / dir.y;
    o.addScaledVector(dir, -t);
    return new THREE.Vector2(o.x, -o.z);
  }

  // CSS pixel of a world point (x, y, height)
  screenOf(x, y, z = 0) {
    const { right, up } = this.basis();
    const { w, h } = this.size;
    const T = new THREE.Vector3(this.target.x, 0, -this.target.y);
    const P = new THREE.Vector3(x, z, -y);
    return { x: w / 2 + (P.dot(right) - T.dot(right)) / this.mpp, y: h / 2 - (P.dot(up) - T.dot(up)) / this.mpp };
  }

  pick(px, py) {
    const { w, h } = this.size;
    const cam = this.cam;
    const T = new THREE.Vector3(this.target.x, 0, -this.target.y);
    const { right, up } = this.view;
    const sx = T.dot(right) - cam.position.dot(right), sy = T.dot(up) - cam.position.dot(up);
    // a tiny ortho window around the pointer
    const x = (px - w / 2) * this.mpp + sx, y = (h / 2 - py) * this.mpp + sy;
    const pc = cam.clone();
    pc.left = x - 0.01; pc.right = x + 0.01; pc.top = y + 0.01; pc.bottom = y - 0.01;
    pc.updateProjectionMatrix();
    pc.layers.set(1);
    const r = this.renderer;
    this.scene.overrideMaterial = this.idMat;
    const vis = []; this.scene.traverse((o) => { if (o.isInstancedMesh && o.visible) { vis.push(o); o.visible = false; } });
    r.setRenderTarget(this.pickRT);
    r.setClearColor(0x000000, 1); r.clear();
    r.render(this.scene, pc);
    r.setRenderTarget(null);
    this.scene.overrideMaterial = null;
    for (const o of vis) o.visible = true;
    const buf = new Uint8Array(4);
    r.readRenderTargetPixels(this.pickRT, 0, 0, 1, 1, buf);
    return buf[0] + buf[1] * 256 + buf[2] * 65536;
  }

  select(id) { this.sel = id || 0; this.U.uSel.value = this.sel; this.dirty = true; this.emit('select', this.sel, this.info.get(this.sel)); }
  setHover(id) { if (id === this.hover) return; this.hover = id; this.U.uHover.value = id; this.dirty = true; this.renderer.domElement.style.cursor = id ? 'pointer' : ''; }

  // ---------- controls ----------
  bindControls() {
    const el = this.renderer.domElement;
    const ptrs = new Map();
    let last = null, moved = 0, vel = new THREE.Vector2(), lastT = 0, pinch = null;
    const forward = () => { const { up } = this.basis(); return new THREE.Vector2(up.x, -up.z).normalize(); };
    const rightG = () => { const { right } = this.basis(); return new THREE.Vector2(right.x, -right.z).normalize(); };
    const panBy = (dx, dy) => {
      const f = forward(), rg = rightG();
      this.target.addScaledVector(rg, -dx * this.mpp).addScaledVector(f, (dy * this.mpp) / Math.sin(ELEV));
      this.emit('move');
    };
    this.panBy = panBy;
    el.addEventListener('pointerdown', (e) => {
      el.setPointerCapture(e.pointerId);
      ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
      last = { x: e.clientX, y: e.clientY }; moved = 0; vel.set(0, 0); lastT = performance.now();
      gsap?.killTweensOf(this.target); this.inertia && cancelAnimationFrame(this.inertia);
      this.emit('interact');
      if (ptrs.size === 2) { const [a, b] = [...ptrs.values()]; pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), mpp: this.mpp }; }
    });
    el.addEventListener('pointermove', (e) => {
      if (!ptrs.has(e.pointerId)) {
        if (e.pointerType === 'mouse' && !e.buttons) {
          const r = el.getBoundingClientRect();
          clearTimeout(this.hoverT);
          this.hoverT = setTimeout(() => this.setHover(this.pick(e.clientX - r.left, e.clientY - r.top)), 40);
        }
        return;
      }
      ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (ptrs.size === 2 && pinch) {
        const [a, b] = [...ptrs.values()];
        this.mpp = pinch.mpp * (pinch.d / Math.max(10, Math.hypot(a.x - b.x, a.y - b.y)));
        moved = 99; return;
      }
      const dx = e.clientX - last.x, dy = e.clientY - last.y;
      moved += Math.abs(dx) + Math.abs(dy);
      panBy(dx, dy);
      const now = performance.now(), dt = Math.max(1, now - lastT);
      vel.set(dx / dt, dy / dt).multiplyScalar(16);
      last = { x: e.clientX, y: e.clientY }; lastT = now;
      this.setHover(0);
    });
    const end = (e) => {
      if (!ptrs.has(e.pointerId)) return;
      ptrs.delete(e.pointerId);
      if (ptrs.size < 2) pinch = null;
      if (ptrs.size) { const p = [...ptrs.values()][0]; last = { x: p.x, y: p.y }; return; }
      if (moved < 6 && e.type === 'pointerup') {
        const r = el.getBoundingClientRect();
        this.select(this.pick(e.clientX - r.left, e.clientY - r.top));
        return;
      }
      if (performance.now() - lastT < 80 && vel.length() > 0.5) {
        const step = () => {
          vel.multiplyScalar(0.92);
          panBy(vel.x, vel.y);
          if (vel.length() > 0.15) this.inertia = requestAnimationFrame(step);
        };
        this.inertia = requestAnimationFrame(step);
      }
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
    el.addEventListener('wheel', (e) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const px = e.clientX - r.left, py = e.clientY - r.top;
      const before = this.groundAt(px, py);
      this.mpp *= Math.exp(e.deltaY * (e.ctrlKey ? 0.01 : 0.0015));
      this.clampView(); this.updateCamera();
      const after = this.groundAt(px, py);
      this.target.add(before.sub(after));
      this.emit('interact'); this.emit('move');
    }, { passive: false });
    el.addEventListener('dblclick', (e) => {
      const r = el.getBoundingClientRect();
      this.zoomTo(this.mpp / 2.2, this.groundAt(e.clientX - r.left, e.clientY - r.top));
    });
    addEventListener('keydown', (e) => {
      if (e.target.closest?.('input, textarea')) return;
      const k = e.key, s = 80;
      if (k === 'ArrowLeft') panBy(s, 0); else if (k === 'ArrowRight') panBy(-s, 0);
      else if (k === 'ArrowUp') panBy(0, s); else if (k === 'ArrowDown') panBy(0, -s);
      else if (k === '+' || k === '=') this.zoomTo(this.mpp / 1.6);
      else if (k === '-' || k === '_') this.zoomTo(this.mpp * 1.6);
      else if (k === 'q' || k === 'Q') this.rotate(-1);
      else if (k === 'e' || k === 'E') this.rotate(1);
      else return;
      this.emit('move');
    });
  }

  zoomTo(mpp, at) {
    const from = { m: this.mpp, x: this.target.x, y: this.target.y };
    const to = { m: Math.min(this.maxMpp(), Math.max(0.08, mpp)), x: at ? at.x : this.target.x, y: at ? at.y : this.target.y };
    if (!gsap) { this.mpp = to.m; this.target.set(to.x, to.y); return; }
    const o = { k: 0 };
    gsap.to(o, { k: 1, duration: 0.8, ease: 'power3.inOut', onUpdate: () => {
      this.mpp = Math.exp(Math.log(from.m) + (Math.log(to.m) - Math.log(from.m)) * o.k);
      this.target.set(from.x + (to.x - from.x) * o.k, from.y + (to.y - from.y) * o.k);
    }, onComplete: () => this.emit('move') });
  }

  rotate(steps) {
    const to = this.azim + (steps * Math.PI) / 2;
    if (gsap) gsap.to(this, { azim: to, duration: 0.9, ease: 'power3.inOut', onComplete: () => this.emit('move') });
    else { this.azim = to; this.emit('move'); }
  }

  snapshot() {
    this.dirty = true; this.frame();
    return this.renderer.domElement;
  }

  destroy() {
    cancelAnimationFrame(this.raf);
    for (const c of [...this.chunks.values()]) this.unload(c);
    this.renderer.dispose(); this.renderer.forceContextLoss(); this.renderer.domElement.remove();
  }
}
