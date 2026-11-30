/* global OpenSeadragon, ScrollTrigger */
import { MAPS, t, ZH, applyI18n, localized, reducedMotion, gsap } from './common.js';
import { hoursNow, weightsAt, dominant, backgroundFor, isDark, phaseLabel, clockText } from './time.js';
import { TimeLayers } from './layers.js';

const $ = (id) => document.getElementById(id);
applyI18n();
if (ZH) { $('cnNav').hidden = false; $('cnCard').hidden = false; }
if (gsap && window.ScrollTrigger) gsap.registerPlugin(ScrollTrigger);

const SUN = { day: '#e9a54b', dusk: '#e07a4f', night: '#9fb4dd' };

// ---------- time of day ----------
// ?t=13.5 previews another time of day
const fixedT = new URLSearchParams(location.search).get('t');
const nowH = () => (fixedT != null && !isNaN(+fixedT) ? +fixedT : hoursNow());
let weights = weightsAt(nowH());
function paintTime() {
  const h = nowH();
  weights = weightsAt(h);
  $('clock').textContent = clockText(h);
  $('phase').textContent = phaseLabel(h, ZH);
  document.body.style.backgroundColor = backgroundFor(weights);
  document.body.classList.toggle('dark', isDark(weights));
  document.documentElement.style.setProperty('--sun', SUN[dominant(weights)]);
}
paintTime();
setInterval(() => { paintTime(); hero.layers?.set(weights); }, 30000);

// ---------- maps ----------
const { maps = [] } = await fetch(`${MAPS}/index.json`).then((r) => r.json()).catch(() => ({}));
const ORDER = ['sf-downtown', 'nyc-lower-manhattan', 'tokyo-shinjuku', 'paris-centre'];
maps.sort((a, b) => (ORDER.indexOf(a.id) + 1 || 99) - (ORDER.indexOf(b.id) + 1 || 99));

// ---------- hero: a slow camera drift over each city, matched to the time of day ----------
const DEFAULT_SHOT = [[0.44, 0.44, 2.6], [0.56, 0.48, 3.1]];
const hero = { i: 0, viewer: null, layers: null, tween: null };

function heroViewer() {
  return OpenSeadragon({
    element: $('heroMap'), drawer: 'canvas', showNavigationControl: false, mouseNavEnabled: false, animationTime: 0,
    blendTime: 0.4, immediateRender: false, visibilityRatio: 0, minZoomImageRatio: 0.1, maxZoomPixelRatio: 3,
    crossOriginPolicy: 'Anonymous', preserveImageSizeOnResize: true,
  });
}

function setView(v, x, y, z) {
  const it = hero.layers.anyItem();
  if (!it) return;
  const aspect = it.source.dimensions.y / it.source.dimensions.x;
  v.viewport.panTo(new OpenSeadragon.Point(x, y * aspect), true);
  v.viewport.zoomTo(v.viewport.getHomeZoom() * z, null, true);
}

async function showCity(i) {
  const m = maps[i];
  hero.i = i;
  const el = $('heroMap');
  if (gsap && !reducedMotion && hero.viewer) await gsap.to(el, { opacity: 0, duration: 0.7, ease: 'power2.in' });
  if (!hero.viewer) hero.viewer = heroViewer();
  hero.viewer.world.removeAll();
  hero.layers = new TimeLayers(hero.viewer, m.id, m.styles, { pixel: true });
  hero.viewer.drawer?.setImageSmoothingEnabled?.(!hero.layers.prefix);
  await hero.layers.set(weights, { animate: false });
  const [a, b] = m.heroShot || DEFAULT_SHOT;
  setView(hero.viewer, ...a);
  $('heroName').textContent = localized(m, 'title');
  $('heroSub').textContent = localized(m, 'subtitle');
  $('enterCity').textContent = localized(m, 'title');
  $('enter').href = `map.html?m=${encodeURIComponent(m.id)}`;
  [...$('heroDots').children].forEach((d, j) => gsap?.set(d.firstChild, { scaleX: j < i ? 1 : 0 }));
  await new Promise((r) => hero.viewer.world.getItemAt(0)?.getFullyLoaded() ? r() : setTimeout(r, 900));
  if (!gsap || reducedMotion) { el.style.opacity = 1; return; }
  gsap.to(el, { opacity: 1, duration: 1.2, ease: 'power2.out' });
  const cam = { x: a[0], y: a[1], z: a[2] };
  const DUR = 13;
  hero.tween?.kill();
  hero.tween = gsap.timeline({ onComplete: () => showCity((hero.i + 1) % maps.length) })
    .to(cam, { x: b[0], y: b[1], z: b[2], duration: DUR, ease: 'sine.inOut', onUpdate: () => setView(hero.viewer, cam.x, cam.y, cam.z) }, 0)
    .fromTo($('heroDots').children[i].firstChild, { scaleX: 0 }, { scaleX: 1, duration: DUR, ease: 'none' }, 0);
}

if (maps.length) {
  for (let j = 0; j < maps.length; j++) {
    const d = document.createElement('button');
    d.setAttribute('aria-label', localized(maps[j], 'title'));
    d.append(document.createElement('i'));
    d.addEventListener('click', () => { hero.tween?.kill(); showCity(j); });
    $('heroDots').append(d);
  }
  showCity(0);
}

// ---------- intro ----------
const h1 = $('heroTitle');
h1.innerHTML = h1.innerHTML.split(/<br\s*\/?>/i).map((l) => `<span class="line"><span>${l}</span></span>`).join('');
if (gsap && !reducedMotion) {
  gsap.timeline({ defaults: { ease: 'expo.out' } })
    .from('.nav', { y: -20, opacity: 0, duration: 1 }, 0)
    .from('#chip', { y: 16, opacity: 0, duration: 1 }, 0.15)
    .from('#heroTitle .line > span', { yPercent: 110, duration: 1.3, stagger: 0.12 }, 0.2)
    .from('.hero .lede', { y: 18, opacity: 0, duration: 1.1 }, 0.55)
    .from('.cta > *', { y: 14, opacity: 0, duration: 1, stagger: 0.08 }, 0.7)
    .from('.hero-city', { opacity: 0, duration: 1.4 }, 0.9);
}

// ---------- map wall ----------
const grid = $('grid');
const look = dominant(weights);
for (const m of maps) {
  const a = document.createElement('a');
  a.className = 'card';
  a.href = `map.html?m=${encodeURIComponent(m.id)}`;
  const style = m.styles.includes(`px-${look}`) ? `px-${look}` : m.styles.includes(look) ? look : m.styles[0];
  const n = m.stats?.buildings;
  a.innerHTML = `
    <div class="thumb"><img alt="" loading="lazy" src="${MAPS}/${m.id}/thumb-${style}.webp"></div>
    <div class="go">→</div>
    <div class="meta"><div><h3></h3><div class="sub"></div></div><div class="count">${n ? `${n.toLocaleString()} ${t('buildings')}` : ''}</div></div>`;
  a.querySelector('h3').textContent = localized(m, 'title');
  a.querySelector('.sub').textContent = localized(m, 'subtitle');
  grid.append(a);

  if (gsap && !reducedMotion && matchMedia('(pointer: fine)').matches) {
    const rx = gsap.quickTo(a, 'rotationX', { duration: 0.6, ease: 'power3' });
    const ry = gsap.quickTo(a, 'rotationY', { duration: 0.6, ease: 'power3' });
    gsap.set(a, { transformPerspective: 900 });
    a.addEventListener('pointermove', (e) => {
      const r = a.getBoundingClientRect();
      ry(((e.clientX - r.left) / r.width - 0.5) * 6);
      rx(-((e.clientY - r.top) / r.height - 0.5) * 6);
    });
    a.addEventListener('pointerleave', () => { rx(0); ry(0); });
  }
  a.addEventListener('click', (e) => {
    if (!gsap || reducedMotion || e.metaKey || e.ctrlKey) return;
    e.preventDefault();
    const img = a.querySelector('img');
    const r = img.getBoundingClientRect();
    const clone = img.cloneNode();
    clone.className = 'flip';
    Object.assign(clone.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
    document.body.append(clone);
    try { sessionStorage.setItem('cdEnter', img.src); } catch { /* ignore */ }
    gsap.timeline({ onComplete: () => { location.href = a.href; } })
      .to(clone, { left: 0, top: 0, width: innerWidth, height: innerHeight, borderRadius: 0, duration: 0.75, ease: 'expo.inOut' })
      .to('.nav, .block, .foot', { opacity: 0, duration: 0.3 }, 0);
  });
}

// ---------- make your own ----------
const STEPS = ZH
  ? ['给一个地名，或者四个经纬度的范围', '从 OpenStreetMap 取楼、路、水、树', '逐块渲染，拼成一张深度缩放大图', '打开网页，拖动、换时间、分享']
  : ['Give a place name or a bounding box', 'It fetches buildings, roads, water and trees from OpenStreetMap', 'It renders the model block by block into one deep-zoom map', 'Open the page: drag, change the time, share'];
$('steps').innerHTML = STEPS.map((s) => `<li>${s}</li>`).join('');

if (gsap && window.ScrollTrigger && !reducedMotion) {
  gsap.set('.card', { y: 50, opacity: 0 });
  ScrollTrigger.batch('.card', { start: 'top 92%', onEnter: (els) => gsap.to(els, { y: 0, opacity: 1, duration: 1.1, ease: 'expo.out', stagger: 0.1 }), once: true });
  for (const sel of ['#wall .block-head', '#make .block-head', '.steps li', '#make pre']) {
    gsap.from(sel, { scrollTrigger: { trigger: sel, start: 'top 90%', once: true }, y: 30, opacity: 0, duration: 1, ease: 'expo.out', stagger: 0.08 });
  }
}
