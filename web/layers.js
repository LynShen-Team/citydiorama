/* global OpenSeadragon */
// Blend a map's looks (day / dusk / night, snow replacing day) as stacked tile layers.
import { MAPS, gsap } from './common.js';

const ORDER = ['base', 'dusk', 'night'];

export class TimeLayers {
  constructor(viewer, mapId, styles, { pixel = false } = {}) {
    Object.assign(this, { viewer, mapId, styles: new Set(styles), items: {}, pending: {}, ops: {}, snow: false, last: null });
    this.prefix = pixel && this.styles.has('px-day') ? 'px-' : '';
  }

  has(style) { return this.styles.has(this.prefix + style); }
  url(style) { return `${MAPS}/${this.mapId}/tiles/${this.prefix}${style}/map.dzi`; }

  // switch between the pixel-art and the realistic tiles
  async setPixel(on) {
    const prefix = on && this.styles.has('px-day') ? 'px-' : '';
    if (prefix === this.prefix) return;
    for (const s of Object.keys(this.items)) this.viewer.world.removeItem(this.items[s]);
    this.items = {}; this.pending = {}; this.ops = {};
    this.prefix = prefix;
    this.viewer.drawer?.setImageSmoothingEnabled?.(!prefix);
    if (this.last) await this.set(this.last, { animate: false });
  }

  ensure(style) {
    if (this.items[style]) return Promise.resolve(this.items[style]);
    if (this.pending[style]) return this.pending[style];
    this.pending[style] = new Promise((resolve) => {
      this.viewer.addTiledImage({
        tileSource: this.url(style), opacity: 0, preload: false,
        success: (e) => { this.items[style] = e.item; this.restack(); resolve(e.item); },
        error: () => resolve(null),
      });
    });
    return this.pending[style];
  }

  restack() {
    const order = [this.items.day, this.items.snow, this.items.dusk, this.items.night].filter(Boolean);
    order.forEach((it, i) => this.viewer.world.setItemIndex(it, Math.min(i, this.viewer.world.getItemCount() - 1)));
  }

  // weights: { day, dusk, night }. Opacities are computed so stacked layers composite to exactly these weights.
  async set(weights, { snow = this.snow, animate = true, duration = 0.9 } = {}) {
    this.snow = snow;
    this.last = weights;
    const baseStyle = snow && this.has('snow') ? 'snow' : 'day';
    const w = { base: weights.day, dusk: this.has('dusk') ? weights.dusk : 0, night: this.has('night') ? weights.night : 0 };
    if (!this.has('dusk')) w.base += weights.dusk;
    const styleOf = { base: baseStyle, dusk: 'dusk', night: 'night' };
    const target = {};
    let remaining = 1;
    for (const k of [...ORDER].reverse()) {
      const op = remaining > 1e-4 ? Math.min(1, w[k] / remaining) : 0;
      target[styleOf[k]] = op;
      remaining -= w[k];
    }
    for (const s of ['day', 'snow']) if (s !== baseStyle) target[s] = 0;
    const seq = (this.seq = (this.seq || 0) + 1);
    const loads = Object.entries(target).filter(([, op]) => op > 0.001).map(([s]) => this.ensure(s));
    await Promise.all(loads);
    if (seq !== this.seq) return; // a newer call superseded this one
    // Layers fading out stay underneath until the incoming ones have their tiles, so the map never goes blank.
    const incoming = Object.entries(target).filter(([s, op]) => op > 0.001 && this.items[s]).map(([s]) => this.items[s]);
    const waiting = incoming.filter((it) => !it.getFullyLoaded());
    if (waiting.length) {
      for (const it of waiting) it.addOnceHandler('fully-loaded-change', () => { if (seq === this.seq) this.set(weights, { snow, animate: true, duration: 0.5 }); });
    }
    for (const [s, op] of Object.entries(target)) {
      const it = this.items[s];
      if (!it) continue;
      if (waiting.length && op < it.getOpacity()) continue;
      if (animate && gsap) {
        const o = this.ops[s] || (this.ops[s] = { v: it.getOpacity() });
        gsap.to(o, { v: op, duration, ease: 'power2.inOut', overwrite: true, onUpdate: () => it.setOpacity(o.v), onComplete: () => { if (op < 0.001) this.drop(s); } });
      } else {
        if (this.ops[s]) { gsap?.killTweensOf(this.ops[s]); this.ops[s].v = op; }
        it.setOpacity(op);
        if (op < 0.001) this.drop(s);
      }
    }
  }

  // A layer that has faded out completely is removed; it is added again (from the HTTP cache) when needed.
  // OpenSeadragon does not always resume drawing a tiled image that went to opacity 0.
  drop(s) {
    const it = this.items[s];
    if (!it || it.getOpacity() > 0.001) return;
    this.viewer.world.removeItem(it);
    delete this.items[s]; delete this.pending[s]; delete this.ops[s];
  }

  anyItem() { return this.items.day || this.items.snow || this.items.dusk || this.items.night; }
}
