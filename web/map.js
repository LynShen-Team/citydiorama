import { MAPS, t, ZH, applyI18n, localized, reducedMotion, gsap } from './common.js';
import { hoursNow, weightsAt, dominant, backgroundFor, isDark, phaseLabel, clockText } from './time.js';
import { World } from './world.js';
import { InfoCard } from './card.js';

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

const meta = await fetch(`${MAPS}/${mapId}/meta.json`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
if (!meta) { $('title').textContent = t('notFound'); throw new Error('map not found'); }
const title = localized(meta, 'title');
$('title').textContent = title;
$('subtitle').textContent = localized(meta, 'subtitle');
document.title = `${title} · citydiorama`;

// ---------- mode ----------
let pixel = hash.get('mode') !== 'real';
try { if (!hash.has('mode') && localStorage.getItem('cdMode') === 'real') pixel = false; } catch { /* ignore */ }

const world = await new World($('viewer'), { mapBase: `${MAPS}/${mapId}`, pixel }).init();
window.citydioramaWorld = world;

// view from the link, else a close look at the middle of the map
if (hash.has('x')) {
  world.target.set(+hash.get('x'), +hash.get('y'));
  world.mpp = +hash.get('z') || 0.3;
  world.azim = Math.PI / 4 + (Math.PI / 2) * (+hash.get('r') || 0);
} else {
  const s = meta.start || [0.5, 0.5, 0.22];
  world.target.set(world.meta.widthM * s[0], world.meta.heightM * s[1]);
  world.mpp = s[2];
}

function paintMode() { for (const b of $('modes').children) b.setAttribute('aria-pressed', String((b.dataset.mode === 'pixel') === pixel)); }
paintMode();
for (const b of $('modes').children) b.addEventListener('click', () => {
  const want = b.dataset.mode === 'pixel';
  if (want === pixel) return;
  pixel = want; paintMode();
  try { localStorage.setItem('cdMode', pixel ? 'pixel' : 'real'); } catch { /* ignore */ }
  world.setPixel(pixel);
  if (gsap && !reducedMotion) gsap.fromTo('#viewer', { opacity: 0.4 }, { opacity: 1, duration: 0.5, ease: 'power2.out' });
  writeHash();
});

// ---------- time ----------
const SUN = { day: '#e9a54b', dusk: '#e07a4f', night: '#9fb4dd' };
let live = !hash.has('t');
let hours = hash.has('t') ? +hash.get('t') : hoursNow();
let snow = hash.get('snow') === '1';
function paintChrome() {
  const w = weightsAt(hours);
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
function applyTime() { world.setHours(hours); paintChrome(); }
world.setSnow(snow, false);
applyTime();
setInterval(() => { if (live) { hours = hoursNow(); applyTime(); } }, 30000);

function tweenHours(to, duration = 1.4) {
  let target = to;
  if (target < hours) target += 24; // always forward, like a clock
  if (!gsap || reducedMotion) { hours = to; applyTime(); return; }
  const o = { h: hours };
  gsap.to(o, { h: target, duration, ease: 'power2.inOut', onUpdate: () => { hours = o.h % 24; applyTime(); } });
}

function hoursFromEvent(e) {
  const r = $('slider').getBoundingClientRect();
  return Math.min(23.99, Math.max(0, ((e.clientX - r.left) / r.width) * 24));
}
let dragging = false;
$('slider').addEventListener('pointerdown', (e) => { dragging = true; live = false; $('slider').setPointerCapture(e.pointerId); hours = hoursFromEvent(e); applyTime(); });
$('slider').addEventListener('pointermove', (e) => { if (dragging) { hours = hoursFromEvent(e); applyTime(); } });
$('slider').addEventListener('pointerup', () => { dragging = false; writeHash(); });
$('slider').addEventListener('keydown', (e) => {
  const step = e.shiftKey ? 2 : 0.5;
  if (e.key === 'ArrowRight' || e.key === 'ArrowUp') hours = (hours + step) % 24;
  else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') hours = (hours + 24 - step) % 24;
  else return;
  e.preventDefault(); e.stopPropagation(); live = false; applyTime(); writeHash();
});
$('live').addEventListener('click', () => {
  live = !live;
  if (live) tweenHours(hoursNow());
  paintChrome(); writeHash();
});
$('snow').addEventListener('click', () => { snow = !snow; world.setSnow(snow); paintChrome(); writeHash(); });

// ---------- loading bar ----------
world.on('progress', (done, total) => {
  const bar = $('loadbar');
  if (total && done < total) { bar.style.opacity = 0.6; bar.style.width = `${Math.max(8, (done / total) * 100)}%`; }
  else { bar.style.width = '100%'; bar.style.opacity = 0; }
});

// ---------- buttons ----------
$('zin').addEventListener('click', () => world.zoomTo(world.mpp / 1.8));
$('zout').addEventListener('click', () => world.zoomTo(world.mpp * 1.8));
$('rot').addEventListener('click', () => world.rotate(1));

// ---------- click a building ----------
const card = new InfoCard({ onClose: () => world.select(0) });
world.on('select', (id, info) => {
  if (id && info) card.fillCard(info);
  else card.closeCard();
  writeHash();
});
addEventListener('keydown', (e) => { if (e.key === 'Escape' && world.sel) world.select(0); });
if (hash.get('b')) {
  const want = +hash.get('b');
  const tryIt = () => { if (world.info.has(want)) { world.listeners.frame = world.listeners.frame.filter((f) => f !== tryIt); world.select(want); } };
  world.on('frame', tryIt);
}

// ---------- link (positions are metres inside the map, never latitude/longitude) ----------
function writeHash() {
  const h = new URLSearchParams({ x: world.target.x.toFixed(1), y: world.target.y.toFixed(1), z: world.mpp.toFixed(3) });
  const rot = Math.round((world.azim - Math.PI / 4) / (Math.PI / 2));
  if (rot) h.set('r', String(((rot % 4) + 4) % 4));
  if (!live) h.set('t', hours.toFixed(2));
  if (snow) h.set('snow', '1');
  if (!pixel) h.set('mode', 'real');
  if (world.sel) h.set('b', String(world.sel));
  history.replaceState(null, '', `${location.pathname}${location.search}#${h}`);
}
let hashTimer;
world.on('move', () => { clearTimeout(hashTimer); hashTimer = setTimeout(writeHash, 300); });

$('share').addEventListener('click', async () => {
  writeHash();
  try {
    if (navigator.share && matchMedia('(pointer: coarse)').matches) await navigator.share({ title, url: location.href });
    else { await navigator.clipboard.writeText(location.href); toast(t('copied')); }
  } catch { /* cancelled */ }
});

// ---------- fly-over ----------
let tour = null;
function startTour() {
  if (!gsap) return;
  world.select(0);
  document.body.classList.add('touring');
  $('tour').setAttribute('aria-pressed', 'true');
  $('tour').textContent = t('stop');
  const W = world.meta.widthM, H = world.meta.heightM;
  const stops = meta.tour || [[0.5, 0.5, 0.6], [0.42, 0.56, 0.16], [0.58, 0.5, 0.12], [0.62, 0.38, 0.22], [0.38, 0.42, 0.15], [0.5, 0.5, 0.5]];
  const cam = { x: world.target.x, y: world.target.y, z: Math.log(world.mpp) };
  tour = gsap.timeline({ repeat: -1, onUpdate: () => { world.target.set(cam.x, cam.y); world.mpp = Math.exp(cam.z); } });
  stops.forEach(([x, y, z], i) => {
    tour.to(cam, { x: x * W, y: y * H, z: Math.log(z), duration: 7, ease: 'sine.inOut' });
    if (i === 2) tour.add(() => world.rotate(1));
    tour.to({}, { duration: 1.2 });
  });
}
function stopTour() {
  tour?.kill(); tour = null;
  document.body.classList.remove('touring');
  $('tour').setAttribute('aria-pressed', 'false');
  $('tour').textContent = t('flyOver');
  writeHash();
}
$('tour').addEventListener('click', () => (tour ? stopTour() : startTour()));
world.on('interact', () => tour && stopTour());
addEventListener('keydown', (e) => { if (e.key === 'Escape' && tour) stopTour(); });

// ---------- poster: the current frame plus a caption ----------
$('poster').addEventListener('click', async () => {
  toast(t('posterWorking'), 4000);
  const src = world.snapshot();
  const W = src.width, H = src.height, foot = Math.round(Math.max(H * 0.12, 120));
  const c = document.createElement('canvas');
  c.width = W; c.height = H + foot;
  const ctx = c.getContext('2d');
  const dark = document.body.classList.contains('dark');
  ctx.fillStyle = dark ? '#0f1115' : '#e9e6df';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(src, 0, 0);
  const pad = Math.round(W * 0.03), fs = Math.round(foot * 0.42);
  ctx.fillStyle = dark ? '#efede8' : '#1b1a18';
  ctx.font = `400 ${fs}px "Instrument Serif", "Songti SC", Georgia, serif`;
  ctx.fillText(title, pad, H + foot * 0.58);
  ctx.font = `400 ${Math.round(fs * 0.34)}px -apple-system, "PingFang SC", sans-serif`;
  ctx.fillStyle = dark ? '#a9a59d' : '#5d5a54';
  ctx.fillText(`${localized(meta, 'subtitle')} · ${clockText(hours)}`, pad, H + foot * 0.84);
  ctx.textAlign = 'right';
  ctx.fillText('Map data © OpenStreetMap contributors', W - pad, H + foot * 0.84);
  const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${mapId}-${clockText(hours).replace(':', '')}.png`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  toast(t('posterDone'));
});

// ---------- intro ----------
if (gsap && !reducedMotion) {
  gsap.timeline({ defaults: { ease: 'expo.out' } })
    .from('.title', { y: -16, opacity: 0, duration: 1 }, 0.2)
    .from('.dock', { y: 30, opacity: 0, duration: 1.1 }, 0.3)
    .from('.zoombar', { x: 20, opacity: 0, duration: 1 }, 0.4);
  if (!hash.has('x')) { const m = world.mpp; world.mpp = m * 2.2; world.zoomTo(m); }
}

window.citydioramaViewer = { world, setHours: (h) => { live = false; hours = h; applyTime(); }, startTour, stopTour, ready: true };
