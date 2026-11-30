import * as THREE from 'three';
// Shader code shared by the offline tile renderer (render.js) and the live viewer (web/world.js).
export const NOISE = /* glsl */ `
  float hash(vec2 p) { p = fract(p * vec2(443.897, 441.423)); p += dot(p, p.yx + 19.19); return fract((p.x + p.y) * p.x); }
  float vnoise(vec2 p) {
    vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
  }
  float fbm(vec2 p) { return 0.5 * vnoise(p) + 0.3 * vnoise(p * 2.03 + 7.1) + 0.2 * vnoise(p * 4.11 + 3.3); }
`;

// ---------- objects (buildings, props, trees, cars, base) ----------
export const OBJ_HEAD = /* glsl */ `
  uniform vec3 uWalls[56];
  uniform vec3 uRoofs[56];
  uniform vec3 uGlass;
  uniform vec3 uSkyRefl;
  uniform vec3 uTrees[4];
  uniform vec3 uSlab[2];
  uniform vec3 uCars[10];
  uniform float uLit;
  uniform float uSnow;
  uniform float uSel;
  uniform float uHover;
  varying vec4 vInfo;
  varying float vId;
  varying vec3 vWPos;
  varying vec3 vWNrm;
  ${NOISE}
  bool inR(float v, float a, float b) { return v >= a && v <= b; }
  void facadeBase(inout vec3 c, inout float rough, inout float metal, inout vec3 emit);
  void facade(inout vec3 c, inout float rough, inout float metal, inout vec3 emit) {
    facadeBase(c, rough, metal, emit);
    // far away the window grid is smaller than a pixel: blend towards its average instead of aliasing into noise
    int kf = int(vInfo.x + 0.5);
    vec3 nf = normalize(vWNrm);
    if (kf <= 4 && nf.y < 0.6) {
      vec2 tf = normalize(vec2(-nf.z, nf.x));
      float uf = dot(vWPos.xz, tf), yf = vWPos.y;
      float fw = max(fwidth(uf) / 2.6, fwidth(yf) / 3.3);
      float kk = smoothstep(0.3, 0.75, fw);
      if (kk > 0.0) {
        int vf = int(fract(vInfo.y * 7.31) * 8.0);
        vec3 wall = uWalls[kf * 8 + vf];
        float wf = kf == 2 ? 0.7 : 0.3;
        vec3 avg = mix(wall, mix(uGlass, uSkyRefl, 0.45), wf) * (yf - vInfo.w < 0.5 ? 0.8 : 1.0);
        float on = hash(vec2(floor(yf / 23.0) + floor(uf / 17.0) * 3.1, vInfo.y * 57.0));
        vec3 avgEmit = vec3(1.0, 0.66, 0.32) * uLit * wf * (0.04 + 0.3 * on * on * on) * 0.45;
        c = mix(c, avg * (1.0 - uLit * 0.55), kk); emit = mix(emit, avgEmit, kk);
        rough = mix(rough, 0.6, kk); metal = mix(metal, 0.1, kk);
      }
    }
    if (vId > 0.5 && abs(vId - uSel) < 0.5) { c = mix(c, vec3(1.0, 0.84, 0.5), 0.2); emit += c * 0.06; }
    else if (vId > 0.5 && abs(vId - uHover) < 0.5) { c = mix(c, vec3(1.0, 0.96, 0.88), 0.12); }
  }
  void facadeBase(inout vec3 c, inout float rough, inout float metal, inout vec3 emit) {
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
      c = mix(uRoofs[k * 8 + v], vec3(0.9, 0.92, 0.94), uSnow * smoothstep(0.6, 0.95, n.y));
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

export const GROUND_HEAD = /* glsl */ `
  uniform sampler2D uTex;
  uniform vec2 uOrigin;
  uniform float uChunkM;
  uniform vec3 uGround[16];
  uniform vec3 uGroundSnow[16];
  uniform float uSnow;
  uniform float uWet;
  varying vec3 vWPos;
  ${NOISE}
  void groundShade(inout vec3 c, inout float rough, inout float metal) {
    vec2 xy = vec2(vWPos.x, -vWPos.z);
    vec2 uv = (xy - uOrigin) / uChunkM;
    uv.y = 1.0 - uv.y;
    vec4 g = texture2D(uTex, uv);
    int cls = int(g.r * 255.0 + 0.5);
    float ao = g.g;
    c = mix(uGround[cls], uGroundSnow[cls], uSnow);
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
    if (uWet > 0.0 && cls != 4 && cls != 1 && cls != 2 && cls != 12) {   // wet paving: darker, glossy, puddles
      float puddle = smoothstep(0.55, 0.7, fbm(xy * 0.18));
      c *= 1.0 - 0.28 * uWet - 0.15 * uWet * puddle;
      rough = mix(rough, 0.18 - 0.1 * puddle, uWet);
      metal = mix(metal, 0.15, uWet * puddle);
    }
  }
`;

export function patch(mat, head, vertDecl, vertBody, fragBody, uniforms) {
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

