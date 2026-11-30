// Time of day → which looks to show and how much of each.
// Weights for day / dusk / night always sum to 1; the map blends their tile layers with these weights.

export function hoursNow(d = new Date()) {
  return d.getHours() + d.getMinutes() / 60;
}

const lerp = (a, b, t) => a + (b - a) * t;
const ramp = (h, a, b) => Math.min(1, Math.max(0, (h - a) / (b - a)));

export function weightsAt(h) {
  h = ((h % 24) + 24) % 24;
  if (h >= 6.5 && h < 16.5) return { day: 1, dusk: 0, night: 0 };
  if (h >= 16.5 && h < 18) { const t = ramp(h, 16.5, 18); return { day: 1 - t, dusk: t, night: 0 }; }
  if (h >= 18 && h < 19.5) { const t = ramp(h, 18, 19.5); return { day: 0, dusk: 1 - t, night: t }; }
  if (h >= 5 && h < 5.75) { const t = ramp(h, 5, 5.75); return { day: 0, dusk: t, night: 1 - t }; }
  if (h >= 5.75 && h < 6.5) { const t = ramp(h, 5.75, 6.5); return { day: t, dusk: 1 - t, night: 0 }; }
  return { day: 0, dusk: 0, night: 1 };
}

export function dominant(w) {
  return Object.entries(w).sort((a, b) => b[1] - a[1])[0][0];
}

const BG = { day: [233, 230, 223], dusk: [235, 227, 216], night: [15, 17, 21] };
export function backgroundFor(w, snow = false) {
  const day = snow ? [230, 233, 236] : BG.day;
  const c = [0, 1, 2].map((i) => Math.round(day[i] * w.day + BG.dusk[i] * w.dusk + BG.night[i] * w.night));
  return `rgb(${c.join(',')})`;
}

export function isDark(w) { return w.night > 0.5; }

export function phaseLabel(h, zh) {
  h = ((h % 24) + 24) % 24;
  const names = zh
    ? [[5, '凌晨'], [7, '清晨'], [11, '上午'], [13, '中午'], [16.5, '下午'], [18, '傍晚'], [19.5, '黄昏'], [24, '夜晚']]
    : [[5, 'Late night'], [7, 'Dawn'], [11, 'Morning'], [13, 'Noon'], [16.5, 'Afternoon'], [18, 'Golden hour'], [19.5, 'Dusk'], [24, 'Night']];
  if (h < 5) return names[names.length - 1][1];
  for (const [end, name] of names) if (h < end) return name;
  return names[names.length - 1][1];
}

export function clockText(h) {
  h = ((h % 24) + 24) % 24;
  const hh = Math.floor(h), mm = Math.floor((h - hh) * 60);
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

export { lerp };
