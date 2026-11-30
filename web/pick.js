/* global OpenSeadragon */
// Click a building: highlight its outline and open a card with its OpenStreetMap facts.
import { MAPS, ZH, gsap, reducedMotion } from './common.js';

const TYPE = {
  zh: {
    yes: '建筑', house: '住宅', detached: '独栋住宅', apartments: '公寓楼', residential: '住宅楼', commercial: '商业楼', office: '办公楼',
    retail: '商铺', hotel: '酒店', industrial: '工业建筑', warehouse: '仓库', church: '教堂', cathedral: '大教堂', school: '学校',
    university: '大学建筑', hospital: '医院', train_station: '火车站', parking: '停车楼', public: '公共建筑', civic: '市政建筑',
    government: '政府建筑', museum: '博物馆', roof: '雨棚', garage: '车库', kiosk: '亭', terrace: '联排住宅', dormitory: '宿舍',
    construction: '在建', transportation: '交通建筑', stadium: '体育场', supermarket: '超市', service: '设备用房',
  },
  en: {
    yes: 'Building', house: 'House', detached: 'Detached house', apartments: 'Apartments', residential: 'Residential', commercial: 'Commercial',
    office: 'Office', retail: 'Retail', hotel: 'Hotel', industrial: 'Industrial', warehouse: 'Warehouse', church: 'Church', cathedral: 'Cathedral',
    school: 'School', university: 'University', hospital: 'Hospital', train_station: 'Train station', parking: 'Parking garage',
    public: 'Public building', civic: 'Civic building', government: 'Government', museum: 'Museum', roof: 'Canopy', garage: 'Garage',
  },
};
const L = ZH
  ? { height: '高度', estimated: '估算', levels: '层数', year: '建成', addr: '地址', osm: '在 OpenStreetMap 查看', wiki: '维基百科', floors: '层', close: '关闭' }
  : { height: 'Height', estimated: 'est.', levels: 'Floors', year: 'Built', addr: 'Address', osm: 'View on OpenStreetMap', wiki: 'Wikipedia', floors: '', close: 'Close' };

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

function inPoly(x, y, p) {
  let inside = false;
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
    const xi = p[i], yi = p[i + 1], xj = p[j], yj = p[j + 1];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export class Picker {
  constructor(viewer, mapId, { onSelect } = {}) {
    Object.assign(this, { viewer, mapId, onSelect, data: null, sel: null, hover: null, enabled: true });
    this.svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    this.svg.classList.add('pick-layer');
    this.hoverPath = this.path('hover');
    this.selPath = this.path('sel');
    viewer.element.append(this.svg);
    this.card = document.createElement('aside');
    this.card.className = 'bcard glass';
    this.card.hidden = true;
    document.body.append(this.card);
    viewer.addHandler('update-viewport', () => this.redraw());
    viewer.addHandler('resize', () => this.redraw());
  }

  path(cls) {
    const p = document.createElementNS('http://www.w3.org/2000/svg', 'polygon');
    p.classList.add(cls);
    this.svg.append(p);
    return p;
  }

  async load() {
    if (this.data) return this.data;
    const j = await fetch(`${MAPS}/${this.mapId}/pick.json`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    if (!j) return null;
    for (const b of j.b) {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (let i = 0; i < b.p.length; i += 2) { x0 = Math.min(x0, b.p[i]); x1 = Math.max(x1, b.p[i]); y0 = Math.min(y0, b.p[i + 1]); y1 = Math.max(y1, b.p[i + 1]); }
      b.bb = [x0, y0, x1, y1];
    }
    this.data = j;
    return j;
  }

  item() { for (let i = 0; i < this.viewer.world.getItemCount(); i++) { const it = this.viewer.world.getItemAt(i); if (it) return it; } return null; }

  // viewer-element pixel → full-resolution image pixel
  toImage(pt) {
    const it = this.item();
    return it ? it.viewportToImageCoordinates(this.viewer.viewport.pointFromPixel(pt, true)) : null;
  }

  hit(pt) {
    if (!this.data) return null;
    const p = this.toImage(pt);
    if (!p) return null;
    let best = null;
    for (const b of this.data.b) {
      const [x0, y0, x1, y1] = b.bb;
      if (p.x < x0 || p.x > x1 || p.y < y0 || p.y > y1) continue;
      if (inPoly(p.x, p.y, b.p) && (!best || b.d > best.d)) best = b;
    }
    return best;
  }

  pointsFor(b) {
    const it = this.item();
    if (!b || !it) return '';
    const out = [];
    for (let i = 0; i < b.p.length; i += 2) {
      const v = it.imageToViewportCoordinates(b.p[i], b.p[i + 1]);
      const e = this.viewer.viewport.pixelFromPoint(v, true);
      out.push(`${e.x.toFixed(1)},${e.y.toFixed(1)}`);
    }
    return out.join(' ');
  }

  redraw() {
    this.hoverPath.setAttribute('points', this.hover && this.hover !== this.sel ? this.pointsFor(this.hover) : '');
    this.selPath.setAttribute('points', this.sel ? this.pointsFor(this.sel) : '');
  }

  setHover(b) {
    if (b === this.hover) return;
    this.hover = b;
    this.viewer.element.style.cursor = b ? 'pointer' : '';
    this.redraw();
  }

  select(b, { animate = true } = {}) {
    this.sel = b;
    this.redraw();
    if (!b) { this.closeCard(); this.onSelect?.(null); return; }
    this.fillCard(b.i);
    if (gsap && animate && !reducedMotion) {
      const len = 4000;
      gsap.fromTo(this.selPath, { strokeDasharray: len, strokeDashoffset: len, fillOpacity: 0 }, { strokeDashoffset: 0, fillOpacity: 1, duration: 0.9, ease: 'power2.out' });
    }
    this.onSelect?.(b.i.osm);
  }

  selectById(osm) {
    const b = this.data?.b.find((x) => x.i.osm === osm);
    if (b) this.select(b, { animate: false });
  }

  fillCard(i) {
    const types = TYPE[ZH ? 'zh' : 'en'];
    const kindKey = i.amenity || i.tourism || i.shop || i.office || i.historic;
    const typeLabel = types[i.type] || (i.type && i.type !== 'yes' ? i.type.replace(/_/g, ' ') : types.yes);
    const name = (ZH ? i.name_zh || i.name : i.name_en || i.name) || '';
    const altName = name && i.name && name !== i.name ? i.name : '';
    const facts = [];
    if (i.height != null) facts.push([L.height, `${i.height} m`]);
    else if (i.estH != null) facts.push([L.height, `≈ ${i.estH} m <small>${L.estimated}</small>`]);
    if (i.levels) facts.push([L.levels, `${esc(i.levels)}${L.floors ? ' ' + L.floors : ''}`]);
    if (i.year) facts.push([L.year, esc(i.year)]);
    if (i.addr) facts.push([L.addr, esc(i.addr)]);
    const wiki = i.wikipedia ? (() => { const [lang, ...rest] = i.wikipedia.split(':'); return `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(rest.join(':'))}`; })() : null;
    this.card.innerHTML = `
      <button class="bclose" aria-label="${L.close}">×</button>
      <div class="kicker">${esc(typeLabel)}${kindKey ? ` · ${esc(String(kindKey).replace(/_/g, ' '))}` : ''}</div>
      <h2>${esc(name || typeLabel)}</h2>
      ${altName ? `<div class="alt">${esc(altName)}</div>` : ''}
      ${facts.length ? `<dl>${facts.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>` : ''}
      <div class="links">
        <a href="https://www.openstreetmap.org/${esc(i.osm)}" target="_blank" rel="noopener">${L.osm} ↗</a>
        ${wiki ? `<a href="${esc(wiki)}" target="_blank" rel="noopener">${L.wiki} ↗</a>` : ''}
      </div>`;
    this.card.querySelector('.bclose').addEventListener('click', () => this.select(null));
    const wasHidden = this.card.hidden;
    this.card.hidden = false;
    if (gsap && !reducedMotion) {
      if (wasHidden) gsap.fromTo(this.card, { x: 24, opacity: 0 }, { x: 0, opacity: 1, duration: 0.6, ease: 'expo.out' });
      gsap.from(this.card.querySelectorAll('.kicker, h2, .alt, dl > div, .links'), { y: 10, opacity: 0, duration: 0.5, stagger: 0.04, ease: 'power3.out' });
    }
  }

  closeCard() {
    if (this.card.hidden) return;
    if (gsap && !reducedMotion) gsap.to(this.card, { x: 24, opacity: 0, duration: 0.3, ease: 'power2.in', onComplete: () => { this.card.hidden = true; } });
    else this.card.hidden = true;
  }
}
