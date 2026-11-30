/* global OpenSeadragon */
import { MAPS, t, ZH, applyI18n, localized, reducedMotion, gsap } from './common.js';
import { hoursNow, weightsAt, dominant, backgroundFor, isDark, phaseLabel, clockText } from './time.js';
import { TimeLayers } from './layers.js';
import { Picker } from './pick.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const mapId = (params.get('m') || '').replace(/[^a-z0-9._-]/gi, '');
const hash = new URLSearchParams(location.hash.slice(1));
applyI18n();

function toast(msg, ms = 1800) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => el.classList.remove('show'), ms);
}

// Coming from a card on the home page: keep its picture on screen until the tiles arrive.
let backdropSrc = null;
try { backdropSrc = sessionStorage.getItem('cdEnter'); sessionStorage.removeItem('cdEnter'); } catch { /* ignore */ }
if (backdropSrc) { $('backdrop').style.backgroundImage = `url("${backdropSrc}")`; $('backdrop').hidden = false; }

const meta = await fetch(`${MAPS}/${mapId}/meta.json`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
if (!meta) { $('title').textContent = t('notFound'); $('backdrop').hidden = true; throw new Error('map not found'); }
const title = localized(meta, 'title');
$('title').textContent = title;
$('subtitle').textContent = localized(meta, 'subtitle');
document.title = `${title} · citydiorama`;
if (meta.styles.includes('snow')) $('snow').hidden = false;

const viewer = OpenSeadragon({
  element: $('viewer'), drawer: 'canvas', showNavigationControl: false, maxZoomPixelRatio: 2.5, minZoomImageRatio: 0.6,
  visibilityRatio: 0.35, animationTime: 1.0, springStiffness: 7, blendTime: 0.25, immediateRender: false,
  gestureSettingsMouse: { clickToZoom: false, dblClickToZoom: true }, gestureSettingsTouch: { clickToZoom: false, dblClickToZoom: true },
  crossOriginPolicy: 'Anonymous',
});
let pixel = hash.get('mode') !== 'real';
try { if (!hash.has('mode') && localStorage.getItem('cdMode') === 'real') pixel = false; } catch { /* ignore */ }
const hasPixel = meta.styles.includes('px-day');
const layers = new TimeLayers(viewer, mapId, meta.styles, { pixel });
viewer.drawer?.setImageSmoothingEnabled?.(!(pixel && hasPixel));
if (!hasPixel) $('modes').hidden = true;
function paintMode() { for (const b of $('modes').children) b.setAttribute('aria-pressed', String((b.dataset.mode === 'pixel') === pixel)); }
paintMode();
for (const b of $('modes').children) b.addEventListener('click', async () => {
  const want = b.dataset.mode === 'pixel';
  if (want === pixel) return;
  pixel = want; paintMode();
  try { localStorage.setItem('cdMode', pixel ? 'pixel' : 'real'); } catch { /* ignore */ }
  if (gsap && !reducedMotion) await gsap.to('#viewer', { opacity: 0, duration: 0.25, ease: 'power1.in' });
  await layers.setPixel(pixel);
  if (gsap && !reducedMotion) gsap.to('#viewer', { opacity: 1, duration: 0.6, ease: 'power2.out' });
  writeHash();
});

// ---------- time ----------
const SUN = { day: '#e9a54b', dusk: '#e07a4f', night: '#9fb4dd' };
let live = !hash.has('t');
let hours = hash.has('t') ? +hash.get('t') : hoursNow();
let snow = hash.get('snow') === '1';

function paintChrome(w) {
  document.body.style.backgroundColor = backgroundFor(w, snow);
  document.body.classList.toggle('dark', isDark(w));
  document.documentElement.style.setProperty('--sun', SUN[dominant(w)]);
  $('clock').textContent = clockText(hours);
  $('phase').textContent = phaseLabel(hours, ZH);
  $('knob').style.left = `${(hours / 24) * 100}%`;
  $('slider').setAttribute('aria-valuenow', hours.toFixed(1));
  $('slider').setAttribute('aria-valuetext', `${clockText(hours)} ${phaseLabel(hours, ZH)}`);
  $('live').setAttribute('aria-pressed', String(live));
  $('snow').setAttribute('aria-pressed', String(snow));
}
async function applyTime({ animate = true } = {}) {
  const w = weightsAt(hours);
  paintChrome(w);
  await layers.set(w, { snow, animate: animate && !reducedMotion });
}

await applyTime({ animate: false });
setInterval(() => { if (live) { hours = hoursNow(); applyTime(); } }, 30000);

// slider: drag to scrub the time of day
function hoursFromEvent(e) {
  const r = $('slider').getBoundingClientRect();
  return Math.min(23.99, Math.max(0, ((e.clientX - r.left) / r.width) * 24));
}
let dragging = false;
$('slider').addEventListener('pointerdown', (e) => {
  dragging = true; live = false; $('slider').setPointerCapture(e.pointerId);
  hours = hoursFromEvent(e); applyTime({ animate: false });
});
$('slider').addEventListener('pointermove', (e) => { if (dragging) { hours = hoursFromEvent(e); applyTime({ animate: false }); } });
$('slider').addEventListener('pointerup', () => { dragging = false; writeHash(); });
$('slider').addEventListener('keydown', (e) => {
  const step = e.shiftKey ? 2 : 0.5;
  if (e.key === 'ArrowRight' || e.key === 'ArrowUp') hours = (hours + step) % 24;
  else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') hours = (hours + 24 - step) % 24;
  else return;
  e.preventDefault(); live = false; applyTime(); writeHash();
});
$('live').addEventListener('click', () => {
  live = !live;
  if (live) {
    const from = { h: hours }, to = hoursNow();
    if (gsap && !reducedMotion) gsap.to(from, { h: to, duration: 1.2, ease: 'power2.inOut', onUpdate: () => { hours = from.h; applyTime({ animate: false }); } });
    else { hours = to; applyTime(); }
  }
  paintChrome(weightsAt(hours)); writeHash();
});
$('snow').addEventListener('click', () => { snow = !snow; applyTime(); writeHash(); });

// ---------- first paint: fade the backdrop out and glide into the city ----------
const first = layers.anyItem();
viewer.drawer?.setImageSmoothingEnabled?.(!layers.prefix);
const aspect = first.source.dimensions.y / first.source.dimensions.x;
const homeZ = () => viewer.viewport.getHomeZoom();
if (hash.has('x')) {
  viewer.viewport.panTo(new OpenSeadragon.Point(+hash.get('x'), +hash.get('y')), true);
  viewer.viewport.zoomTo(+hash.get('z') || homeZ(), null, true);
} else {
  viewer.viewport.zoomTo(homeZ() * 0.92, null, true);
}
function introAnimation() {
  if (!gsap || reducedMotion) { $('backdrop').hidden = true; return; }
  const tl = gsap.timeline({ defaults: { ease: 'expo.out' } });
  if (!$('backdrop').hidden) tl.to('#backdrop', { opacity: 0, duration: 0.45, ease: 'power1.out', onComplete: () => { $('backdrop').hidden = true; } }, 0);
  tl.from('.title', { y: -16, opacity: 0, duration: 1 }, 0.1)
    .from('.dock', { y: 30, opacity: 0, duration: 1.1 }, 0.2)
    .from('.zoombar', { x: 20, opacity: 0, duration: 1 }, 0.3);
  if (!hash.has('x')) {
    const c = { z: 0.92 };
    tl.to(c, { z: 1.35, duration: 2.6, ease: 'power3.inOut', onUpdate: () => viewer.viewport.zoomTo(homeZ() * c.z, null, true) }, 0.15);
  }
}
let introDone = false;
const startIntro = () => { if (!introDone) { introDone = true; introAnimation(); } };
first.addOnceHandler('fully-loaded-change', startIntro);
setTimeout(startIntro, 2500);

// loading bar
viewer.addHandler('update-viewport', () => {
  let loaded = 0, total = 0;
  for (let i = 0; i < viewer.world.getItemCount(); i++) {
    const it = viewer.world.getItemAt(i);
    if (it.getOpacity() > 0.01) { total++; if (it.getFullyLoaded()) loaded++; }
  }
  const bar = $('loadbar');
  if (total && loaded < total) { bar.style.opacity = 0.6; bar.style.width = '70%'; }
  else { bar.style.width = '100%'; bar.style.opacity = 0; setTimeout(() => { if (bar.style.opacity === '0') bar.style.width = '0'; }, 600); }
});

// ---------- click a building ----------
const picker = new Picker(viewer, mapId, { onSelect: () => writeHash() });
picker.load().then(() => { if (hash.get('b')) picker.selectById(hash.get('b')); });
viewer.addHandler('canvas-click', (e) => {
  if (!e.quick || tour) return;
  picker.select(picker.hit(e.position));
});
if (matchMedia('(pointer: fine)').matches) {
  let raf = 0, last = null;
  viewer.element.addEventListener('pointermove', (e) => {
    if (e.buttons || tour) { picker.setHover(null); return; }
    const r = viewer.element.getBoundingClientRect();
    last = new OpenSeadragon.Point(e.clientX - r.left, e.clientY - r.top);
    if (!raf) raf = requestAnimationFrame(() => { raf = 0; picker.setHover(picker.hit(last)); });
  });
  viewer.element.addEventListener('pointerleave', () => picker.setHover(null));
}
addEventListener('keydown', (e) => { if (e.key === 'Escape' && picker.sel) picker.select(null); });

// ---------- zoom buttons ----------
$('zin').addEventListener('click', () => viewer.viewport.zoomBy(1.6));
$('zout').addEventListener('click', () => viewer.viewport.zoomBy(1 / 1.6));
$('zhome').addEventListener('click', () => viewer.viewport.goHome());

// ---------- view state in the URL (positions inside the image, never latitude/longitude) ----------
function writeHash() {
  const c = viewer.viewport.getCenter(), z = viewer.viewport.getZoom();
  const h = new URLSearchParams({ x: c.x.toFixed(4), y: c.y.toFixed(4), z: z.toFixed(2) });
  if (!live) h.set('t', hours.toFixed(2));
  if (snow) h.set('snow', '1');
  if (picker?.sel) h.set('b', picker.sel.i.osm);
  if (!pixel) h.set('mode', 'real');
  history.replaceState(null, '', `${location.pathname}${location.search}#${h}`);
}
let hashTimer;
viewer.addHandler('animation-finish', () => { clearTimeout(hashTimer); hashTimer = setTimeout(writeHash, 250); });

$('share').addEventListener('click', async () => {
  writeHash();
  try {
    if (navigator.share && matchMedia('(pointer: coarse)').matches) await navigator.share({ title, url: location.href });
    else { await navigator.clipboard.writeText(location.href); toast(t('copied')); }
  } catch { /* cancelled */ }
});

// ---------- fly-over: a cinematic camera path driven by GSAP ----------
let tour = null;
function setCam(x, y, z) {
  viewer.viewport.panTo(new OpenSeadragon.Point(x, y * aspect), true);
  viewer.viewport.zoomTo(homeZ() * z, null, true);
}
function startTour() {
  if (!gsap) return;
  picker.select(null);
  document.body.classList.add('touring');
  $('tour').setAttribute('aria-pressed', 'true');
  $('tour').textContent = t('stop');
  const c0 = viewer.viewport.getCenter();
  const cam = { x: c0.x, y: c0.y / aspect, z: viewer.viewport.getZoom() / homeZ() };
  const stops = meta.tour || [[0.5, 0.5, 1.1], [0.42, 0.55, 3.2], [0.55, 0.48, 4.5], [0.62, 0.42, 3], [0.4, 0.38, 3.8], [0.5, 0.5, 1.2]];
  tour = gsap.timeline({ repeat: -1, onUpdate: () => setCam(cam.x, cam.y, cam.z) });
  for (const [x, y, z] of stops) tour.to(cam, { x, y, z, duration: 6, ease: 'sine.inOut' }).to({}, { duration: 1.2 });
}
function stopTour() {
  tour?.kill(); tour = null;
  document.body.classList.remove('touring');
  $('tour').setAttribute('aria-pressed', 'false');
  $('tour').textContent = t('flyOver');
}
$('tour').addEventListener('click', () => (tour ? stopTour() : startTour()));
viewer.addHandler('canvas-press', () => tour && stopTour());
viewer.addHandler('canvas-scroll', () => tour && stopTour());
addEventListener('keydown', (e) => { if (e.key === 'Escape' && tour) stopTour(); });

// ---------- poster: re-assemble the current view from full-resolution tiles ----------
async function poster() {
  toast(t('posterWorking'), 60000);
  // compose every visible layer with its current opacity, so the poster matches the time on screen
  const items = [];
  for (let i = 0; i < viewer.world.getItemCount(); i++) {
    const it = viewer.world.getItemAt(i);
    if (it.getOpacity() > 0.01) items.push(it);
  }
  const src0 = items[0].source;
  const W = src0.dimensions.x, H = src0.dimensions.y;
  const rect = items[0].viewportToImageRectangle(viewer.viewport.getBounds(true));
  const x0 = Math.max(0, Math.floor(rect.x)), y0 = Math.max(0, Math.floor(rect.y));
  const x1 = Math.min(W, Math.ceil(rect.x + rect.width)), y1 = Math.min(H, Math.ceil(rect.y + rect.height));
  let level = src0.maxLevel, k = 1;
  while ((x1 - x0) / k > 6000 && level > 0) { level--; k *= 2; }
  const lx0 = Math.floor(x0 / k), ly0 = Math.floor(y0 / k), lx1 = Math.ceil(x1 / k), ly1 = Math.ceil(y1 / k);
  const cw = lx1 - lx0, ch = ly1 - ly0;
  const pad = Math.round(cw * 0.05), foot = Math.round(Math.max(cw * 0.1, 140));
  const canvas = document.createElement('canvas');
  canvas.width = cw + pad * 2; canvas.height = ch + pad + foot;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = getComputedStyle(document.body).backgroundColor;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  for (const it of items) {
    const src = it.source, ts = src.getTileWidth(level);
    const layer = document.createElement('canvas');
    layer.width = cw; layer.height = ch;
    const lctx = layer.getContext('2d');
    const jobs = [];
    for (let ty = Math.floor(ly0 / ts); ty * ts < ly1; ty++) for (let tx = Math.floor(lx0 / ts); tx * ts < lx1; tx++) {
      jobs.push(new Promise((resolve) => {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => { lctx.drawImage(img, tx * ts - lx0, ty * ts - ly0); resolve(); };
        img.onerror = resolve;
        img.src = src.getTileUrl(level, tx, ty);
      }));
    }
    await Promise.all(jobs);
    ctx.globalAlpha = it.getOpacity();
    ctx.drawImage(layer, pad, pad);
  }
  ctx.globalAlpha = 1;
  const dark = document.body.classList.contains('dark');
  const fs = Math.round(foot * 0.42);
  ctx.fillStyle = dark ? '#efede8' : '#1b1a18';
  ctx.font = `400 ${fs}px "Instrument Serif", "Songti SC", Georgia, serif`;
  ctx.fillText(title, pad, ch + pad + foot * 0.6);
  ctx.font = `400 ${Math.round(fs * 0.34)}px -apple-system, "PingFang SC", sans-serif`;
  ctx.fillStyle = dark ? '#a9a59d' : '#5d5a54';
  ctx.fillText(`${localized(meta, 'subtitle')} · ${clockText(hours)}`, pad, ch + pad + foot * 0.86);
  ctx.textAlign = 'right';
  ctx.fillText('Map data © OpenStreetMap contributors', canvas.width - pad, ch + pad + foot * 0.86);
  const blob = await new Promise((r) => canvas.toBlob(r, 'image/png'));
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${mapId}-${clockText(hours).replace(':', '')}.png`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  toast(t('posterDone'));
}
$('poster').addEventListener('click', poster);

window.citydioramaViewer = { viewer, layers, setHours: (h) => { live = false; hours = h; return applyTime(); }, startTour, stopTour, ready: true };
