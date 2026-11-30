import { MAPS, t, ZH, applyI18n, localized, reducedMotion, gsap } from './common.js';
import { hoursNow, clockText } from './time.js';
import { World, demandAt } from './world.js';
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
const pressed = (group, pred) => { for (const b of group.querySelectorAll('button')) b.setAttribute('aria-pressed', String(pred(b))); };

const meta = await fetch(`${MAPS}/${mapId}/meta.json`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
if (!meta) { $('title').textContent = t('notFound'); throw new Error('map not found'); }
const title = localized(meta, 'title');
$('title').textContent = title;
$('subtitle').textContent = localized(meta, 'subtitle');
document.title = `${title} · citydiorama`;

// ---------- world ----------
// realistic by default; pixel art is an option (remembered per browser)
let pixel = hash.get('mode') === 'pixel';
try { if (!hash.has('mode') && localStorage.getItem('cdLook') === 'pixel') pixel = true; } catch { /* ignore */ }
const world = await new World($('viewer'), { mapBase: `${MAPS}/${mapId}`, pixel }).init();
window.citydioramaWorld = world;
const W = world.meta.widthM, H = world.meta.heightM;
if (hash.has('x')) {
  world.target.set(+hash.get('x'), +hash.get('y'));
  world.dist = +hash.get('d') || world.dist;
  if (hash.has('yaw')) world.yaw = (+hash.get('yaw') * Math.PI) / 180;
  if (hash.has('p')) world.pitch = (+hash.get('p') * Math.PI) / 180;
} else {
  const s = meta.start || [0.5, 0.5];
  world.target.set(W * s[0], H * s[1]);
  world.dist = Math.max(W, H) * 0.42;
}

// ---------- look ----------
pressed($('modes'), (b) => (b.dataset.mode === 'pixel') === pixel);
$('modes').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  pixel = b.dataset.mode === 'pixel';
  pressed($('modes'), (x) => x === b);
  try { localStorage.setItem('cdLook', pixel ? 'pixel' : 'real'); } catch { /* ignore */ }
  world.setPixel(pixel);
  writeHash();
});

// ---------- time & playback ----------
let live = !hash.has('t');
let hours = hash.has('t') ? +hash.get('t') : hoursNow();
let speed = 1; // simulated seconds per real second
const PERIODS = ZH
  ? [[5, '深夜', '城市入睡，路上只剩零星车辆。'], [7, '清晨', '天色渐亮，早班车开始上路。'], [9.5, '早高峰', '通勤车流涌入市中心，主干道缓行。'],
    [11.5, '上午', '车流回落，街道恢复通畅。'], [13.5, '午间', '午餐时段，街区人气上升。'], [17, '下午', '车流平稳，阳光西斜。'],
    [19.5, '晚高峰', '下班车流外溢，出城方向拥堵。'], [22, '夜晚', '灯光亮起，夜生活开始。'], [24, '深夜', '车流稀少，城市安静下来。']]
  : [[5, 'Late night', 'The city sleeps; only a few cars on the road.'], [7, 'Early morning', 'First light; early commuters set off.'], [9.5, 'Morning rush', 'Commuters pour in; main roads slow down.'],
    [11.5, 'Morning', 'Traffic eases; streets flow again.'], [13.5, 'Midday', 'Lunchtime; the blocks get busy.'], [17, 'Afternoon', 'Steady traffic, long shadows.'],
    [19.5, 'Evening rush', 'Everyone heads home; outbound roads jam.'], [22, 'Evening', 'Lights on; the night begins.'], [24, 'Late night', 'Quiet roads, a sleeping city.']];
const period = (h) => PERIODS.find(([end]) => h < end) || PERIODS[PERIODS.length - 1];
const WX_NOTE = ZH ? { clear: '晴朗', cloudy: '多云', rain: '下雨 · 车速放缓', storm: '暴雨 · 车速放缓', snow: '下雪 · 车速放缓', fog: '大雾 · 能见度低' }
  : { clear: 'Clear', cloudy: 'Cloudy', rain: 'Rain · slower', storm: 'Storm · slower', snow: 'Snow · slower', fog: 'Fog · low visibility' };

// ticks: every 3 hours, plus sunrise and sunset
const ticks = $('ticks');
for (let h = 0; h <= 24; h += 3) { const s = document.createElement('span'); s.style.left = `${(h / 24) * 100}%`; s.textContent = String(h).padStart(2, '0'); ticks.append(s); }

function paintTime() {
  const [, name, desc] = period(hours);
  const txt = clockText(hours);
  $('clock').textContent = txt; $('clock2').textContent = txt;
  $('phase').textContent = name; $('phase2').textContent = name;
  $('pName').textContent = name; $('pTime').textContent = txt;
  const d = demandAt(hours);
  $('pDesc').innerHTML = `${d > 0.85 ? `<span class="tag">${ZH ? '拥堵' : 'Busy'}</span>` : ''}${desc}`;
  $('sunNote').textContent = ZH ? '日出 06:12 · 日落 19:18（示意）' : 'Sunrise 06:12 · sunset 19:18 (illustrative)';
  const pct = (hours / 24) * 100;
  $('knob').style.left = `${pct}%`; $('fill').style.width = `${pct}%`;
  $('slider').setAttribute('aria-valuenow', hours.toFixed(1));
  $('slider').setAttribute('aria-valuetext', `${txt} ${name}`);
  pressed($('speeds'), (b) => (b.dataset.s === 'live' ? live : !live && +b.dataset.s === speed));
  pressed($('quickTime'), (b) => !live && Math.abs(+b.dataset.h - hours) < 0.05);
}
function applyTime() { world.setHours(hours); paintTime(); }
applyTime();

let playing = true;
function setPlaying(p) { playing = p; $('play').setAttribute('aria-pressed', String(p)); }
let lastTick = performance.now();
(function tick(now) {
  const dt = (now - lastTick) / 1000; lastTick = now;
  if (playing) {
    if (live) { const h = hoursNow(); if (Math.abs(h - hours) > 1 / 120) { hours = h; applyTime(); } }
    else { hours = (hours + (dt * speed) / 3600) % 24; applyTime(); }
  }
  requestAnimationFrame(tick);
})(lastTick);
$('play').addEventListener('click', () => setPlaying(!playing));
$('speeds').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.s === 'live') { live = true; speed = 1; tweenTo(hoursNow()); }
  else { live = false; speed = +b.dataset.s; }
  setPlaying(true); paintTime(); writeHash();
});
function tweenTo(h, duration = 1.4) {
  let to = h;
  if (to < hours) to += 24;
  if (!gsap || reducedMotion) { hours = h % 24; applyTime(); return; }
  const o = { h: hours };
  gsap.to(o, { h: to, duration, ease: 'power2.inOut', onUpdate: () => { hours = o.h % 24; applyTime(); } });
}
$('quickTime').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  live = false; speed = 1; setPlaying(false); tweenTo(+b.dataset.h); writeHash();
});
function hoursFromEvent(e) {
  const r = $('slider').getBoundingClientRect();
  return Math.min(23.99, Math.max(0, ((e.clientX - r.left) / r.width) * 24));
}
let dragging = false, wasPlaying = true;
$('slider').addEventListener('pointerdown', (e) => { dragging = true; wasPlaying = playing; live = false; setPlaying(false); $('slider').setPointerCapture(e.pointerId); hours = hoursFromEvent(e); applyTime(); });
$('slider').addEventListener('pointermove', (e) => { if (dragging) { hours = hoursFromEvent(e); applyTime(); } });
$('slider').addEventListener('pointerup', () => { dragging = false; if (speed > 1 && wasPlaying) setPlaying(true); writeHash(); });
$('slider').addEventListener('keydown', (e) => {
  const step = e.shiftKey ? 2 : 0.5;
  if (e.key === 'ArrowRight' || e.key === 'ArrowUp') hours = (hours + step) % 24;
  else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') hours = (hours + 24 - step) % 24;
  else return;
  e.preventDefault(); e.stopPropagation(); live = false; applyTime(); writeHash();
});

// ---------- weather, lights, layers ----------
let weather = hash.get('w') && hash.get('w') in { clear: 1, cloudy: 1, rain: 1, storm: 1, snow: 1, fog: 1 } ? hash.get('w') : 'clear';
world.setWeather(weather, false);
pressed($('wx'), (b) => b.dataset.w === weather);
$('wx').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  weather = b.dataset.w; world.setWeather(weather); pressed($('wx'), (x) => x === b); writeHash();
});
pressed($('lightMode'), (b) => b.dataset.m === 'auto');
$('lightMode').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  world.setLightMode(b.dataset.m); pressed($('lightMode'), (x) => x === b);
});
let showLabels = true;
for (const inp of $('layers').querySelectorAll('input')) inp.addEventListener('change', () => {
  if (inp.dataset.l === 'labels') { showLabels = inp.checked; drawLabels(); } else world.setLayer(inp.dataset.l, inp.checked);
});
let density = 18;
pressed($('density'), (b) => +b.dataset.d === density);
$('density').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  density = +b.dataset.d; pressed($('density'), (x) => x === b); drawLabels();
});
$('ctrlToggle').addEventListener('click', () => {
  const c = $('ctrl').classList.toggle('collapsed');
  $('ctrlToggle').setAttribute('aria-expanded', String(!c));
});
if (matchMedia('(max-width: 760px)').matches) $('ctrl').classList.add('collapsed');
if (!gsap || reducedMotion) $('ctrl').classList.add('ready');

// ---------- stats ----------
const nf = new Intl.NumberFormat(ZH ? 'zh-CN' : 'en');
setInterval(() => {
  const s = world.stats;
  if (!s) return;
  $('sCars').textContent = nf.format(s.cars);
  $('sSpeed').textContent = s.avgKmh.toFixed(1);
  $('sJam').textContent = s.congestion.toFixed(1);
  $('sJammed').textContent = nf.format(s.jammed);
  $('sWeatherNote').textContent = WX_NOTE[weather];
  const note = $('sJamNote');
  note.textContent = s.congestion > 5.5 ? (ZH ? '拥堵' : 'Heavy') : s.congestion > 3 ? (ZH ? '缓行' : 'Slow') : (ZH ? '通畅' : 'Free flow');
  note.classList.toggle('warn', s.congestion > 5.5);
}, 500);

// ---------- landmark labels ----------
const labelEls = new Map();
let labelTick = 0;
function drawLabels() {
  const layer = $('labels');
  const placed = [];
  const shown = new Set();
  if (showLabels && !document.body.classList.contains('touring')) {
    const cand = [];
    for (const rows of world.labels.values()) for (const r of rows) cand.push(r);
    cand.sort((a, b) => b[4] - a[4]);
    const { w, h } = world.size;
    for (const [x, y, hgt, id] of cand) {
      if (shown.size >= density) break;
      const info = world.info.get(id);
      if (!info) continue;
      const p = world.project(x, y, hgt + 6);
      if (!p.front || p.x < 20 || p.x > w - 20 || p.y < 60 || p.y > h - 110) continue;
      const name = (ZH ? info.name_zh || info.name : info.name_en || info.name) || '';
      const wpx = 30 + name.length * (ZH ? 12 : 6.6), box = [p.x - 6, p.y - 44, p.x + wpx, p.y - 14];
      if (placed.some((b) => !(box[2] < b[0] || box[0] > b[2] || box[3] < b[1] || box[1] > b[3]))) continue;
      placed.push(box);
      shown.add(id);
      let el = labelEls.get(id);
      if (!el) {
        el = document.createElement('button');
        el.className = 'lbl hidden';
        el.textContent = name;
        el.addEventListener('click', () => { world.select(id); world.flyTo({ x, y }, Math.min(world.dist, 600)); });
        layer.append(el);
        labelEls.set(id, el);
        requestAnimationFrame(() => el.classList.remove('hidden'));
      }
      el.classList.remove('hidden');
      el.classList.toggle('on', world.sel === id);
      el.style.transform = `translate(${(p.x - 10).toFixed(1)}px, ${(p.y - 44).toFixed(1)}px)`;
    }
  }
  for (const [id, el] of labelEls) {
    if (shown.has(id)) continue;
    if (!el.classList.contains('hidden')) el.classList.add('hidden');
    if (!world.info.has(id)) { el.remove(); labelEls.delete(id); }
  }
}
world.on('frame', () => { if (++labelTick % 2 === 0) drawLabels(); });

// ---------- click a building ----------
const card = new InfoCard({ onClose: () => world.select(0) });
world.on('select', (id, info) => {
  if (id && info) card.fillCard(info); else card.closeCard();
  drawLabels(); writeHash();
});
addEventListener('keydown', (e) => { if (e.key === 'Escape' && world.sel) world.select(0); });
if (hash.get('b')) {
  const want = +hash.get('b');
  const tryIt = () => { if (world.info.has(want)) { world.off('frame', tryIt); world.select(want); } };
  world.on('frame', tryIt);
}

// ---------- loading bar ----------
world.on('progress', (done, total) => {
  const bar = $('loadbar');
  if (total && done < total) { bar.style.opacity = 0.7; bar.style.width = `${Math.max(8, (done / total) * 100)}%`; }
  else { bar.style.width = '100%'; bar.style.opacity = 0; }
});

// ---------- link (positions are metres inside the map, never latitude/longitude) ----------
function writeHash() {
  const h = new URLSearchParams({ x: world.target.x.toFixed(0), y: world.target.y.toFixed(0), d: world.dist.toFixed(0),
    yaw: ((world.yaw * 180) / Math.PI).toFixed(0), p: ((world.pitch * 180) / Math.PI).toFixed(0) });
  if (!live) h.set('t', hours.toFixed(2));
  if (weather !== 'clear') h.set('w', weather);
  if (pixel) h.set('mode', 'pixel');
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

// ---------- fly-over: a slow orbit through the district ----------
let tour = null;
function startTour() {
  if (!gsap) return;
  world.select(0);
  document.body.classList.add('touring');
  $('tour').setAttribute('aria-pressed', 'true');
  $('tour').textContent = t('stop');
  const stops = meta.tour || [[0.5, 0.5, 0.5, 0.75], [0.42, 0.56, 0.16, 0.55], [0.58, 0.52, 0.12, 0.5], [0.62, 0.4, 0.2, 0.62], [0.4, 0.42, 0.15, 0.5], [0.5, 0.5, 0.45, 0.8]];
  const o = { x: world.target.x, y: world.target.y, ld: Math.log(world.dist), yaw: world.yaw, pitch: world.pitch };
  tour = gsap.timeline({ repeat: -1, onUpdate: () => { world.target.set(o.x, o.y); world.dist = Math.exp(o.ld); world.yaw = o.yaw; world.pitch = o.pitch; } });
  stops.forEach(([x, y, z, p]) => {
    tour.to(o, { x: x * W, y: y * H, ld: Math.log(z * Math.max(W, H)), pitch: p, yaw: `+=${0.9}`, duration: 9, ease: 'sine.inOut' });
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

// ---------- poster ----------
$('poster').addEventListener('click', async () => {
  toast(t('posterWorking'), 4000);
  const src = world.snapshot();
  const cw = src.width, ch = src.height, foot = Math.round(Math.max(ch * 0.12, 120));
  const c = document.createElement('canvas');
  c.width = cw; c.height = ch + foot;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#111815';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(src, 0, 0);
  const pad = Math.round(cw * 0.03), fs = Math.round(foot * 0.42);
  ctx.fillStyle = '#f4efe2';
  ctx.font = `400 ${fs}px "Instrument Serif", "Songti SC", Georgia, serif`;
  ctx.fillText(title, pad, ch + foot * 0.58);
  ctx.font = `400 ${Math.round(fs * 0.34)}px -apple-system, "PingFang SC", sans-serif`;
  ctx.fillStyle = '#a6a99f';
  ctx.fillText(`${localized(meta, 'subtitle')} · ${clockText(hours)}`, pad, ch + foot * 0.84);
  ctx.textAlign = 'right';
  ctx.fillText('Map data © OpenStreetMap contributors', cw - pad, ch + foot * 0.84);
  const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${mapId}-${clockText(hours).replace(':', '')}.png`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  toast(t('posterDone'));
});

// ---------- intro: drop in from high above ----------
if (gsap && !reducedMotion) {
  gsap.timeline({ defaults: { ease: 'expo.out' }, onComplete: () => { gsap.set('.ctrl, .period, .stats, .timeline', { clearProps: 'transform,opacity' }); $('ctrl').classList.add('ready'); } })
    .from('.hdr > *', { y: -14, opacity: 0, duration: 1, stagger: 0.06 }, 0.2)
    .from('.stats', { y: -16, opacity: 0, duration: 1 }, 0.35)
    .from('.ctrl', { x: 30, opacity: 0, duration: 1.1 }, 0.45)
    .from('.period', { x: -30, opacity: 0, duration: 1.1 }, 0.5)
    .from('.timeline', { y: 30, opacity: 0, duration: 1.1 }, 0.4);
  if (!hash.has('x')) {
    const d = world.dist, p = world.pitch;
    world.dist = d * 1.9; world.pitch = 1.2; world.yaw -= 0.5;
    world.flyTo(null, d, { pitch: p, yaw: world.yaw + 0.5, duration: 3.2 });
  }
}

window.citydioramaViewer = { world, setHours: (h) => { live = false; setPlaying(false); hours = h; applyTime(); }, setWeather: (w) => { weather = w; world.setWeather(w, false); }, startTour, stopTour, ready: true };
