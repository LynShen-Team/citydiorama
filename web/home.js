/* global ScrollTrigger */
import { MAPS, t, ZH, applyI18n, localized, reducedMotion, gsap } from './common.js';
import { hoursNow, weightsAt, dominant, backgroundFor, isDark, phaseLabel, clockText } from './time.js';
import { World } from './world.js';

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
setInterval(() => { paintTime(); hero.world?.setHours(nowH()); }, 30000);

// ---------- maps ----------
const { maps = [] } = await fetch(`${MAPS}/index.json`).then((r) => r.json()).catch(() => ({}));
const ORDER = ['sf-downtown', 'nyc-lower-manhattan', 'tokyo-shinjuku', 'paris-centre'];
maps.sort((a, b) => (ORDER.indexOf(a.id) + 1 || 99) - (ORDER.indexOf(b.id) + 1 || 99));

// ---------- hero: the live city, drifting slowly, lit for the current time ----------
const hero = { i: 0, world: null, tween: null };

async function showCity(i) {
  const m = maps[i];
  hero.i = i;
  const el = $('heroMap');
  if (gsap && !reducedMotion && hero.world) await gsap.to(el, { opacity: 0, duration: 0.7, ease: 'power2.in' });
  hero.tween?.kill();
  hero.world?.destroy();
  hero.world = await new World(el, { mapBase: `${MAPS}/${m.id}`, pixel: false, interactive: false }).init();
  const w = hero.world, W = w.meta.widthM, H = w.meta.heightM;
  w.setHours(nowH());
  const [a, b] = m.hero || [[0.45, 0.45, 0.2], [0.55, 0.52, 0.26]];
  const M = Math.max(W, H);
  const cam = { x: a[0] * W, y: a[1] * H, d: a[2] * M, yaw: Math.PI / 4 - 0.25 };
  w.instant = false;
  w.pitch = 0.62;
  const apply = () => { w.target.set(cam.x, cam.y); w.dist = cam.d; w.yaw = cam.yaw; };
  apply();
  $('heroName').textContent = localized(m, 'title');
  $('heroSub').textContent = localized(m, 'subtitle');
  $('enterCity').textContent = localized(m, 'title');
  $('enter').href = `map.html?m=${encodeURIComponent(m.id)}`;
  [...$('heroDots').children].forEach((d, j) => gsap?.set(d.firstChild, { scaleX: j < i ? 1 : 0 }));
  if (!gsap || reducedMotion) { el.style.opacity = 1; return; }
  gsap.to(el, { opacity: 1, duration: 1.2, ease: 'power2.out', delay: 0.3 });
  const DUR = 14;
  hero.tween = gsap.timeline({ onComplete: () => showCity((hero.i + 1) % maps.length) })
    .to(cam, { x: b[0] * W, y: b[1] * H, d: b[2] * M, yaw: Math.PI / 4 + 0.25, duration: DUR, ease: 'sine.inOut', onUpdate: apply }, 0)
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
  const style = look === 'night' ? 'night' : look === 'dusk' ? 'dusk' : 'day';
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
