// Ground rings at the Cedar Valley stops. Render-only: nothing here touches the simulation,
// and it is not a rule module. Rings go through the tyre-mark path of both renderers, so this
// class answers the same forEachVisibleMark() call as VehicleFx.

import { projectGroundQuads } from './vehicle-fx.js';

export const POI_RING_WIDTH = 2.6;      // world units, solid band just inside the radius
const GLOW_WIDTH = 5;                   // faint band inside the solid one
const RING_ALPHA = 0.85;
const GLOW_ALPHA = 0.28;
const SEGMENT_LENGTH = 5;               // world units of arc per quad, so rings follow bumps
const MAX_DIST = 420;
const MIN_LIGHT = 0.6;                  // rings stay readable at night
const PULSE_SHARE = 0.22;
const PULSE_RATE = 2.4;                 // rad/s

function hexToRgb(hex) {
  const n = parseInt(String(hex).slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** Quads of one ring: corners 0/1 are the outer/inner edge at one angle, 2/3 at the next. */
export function buildPoiRing(poi, heightAt) {
  const r = poi.radius;
  const n = Math.max(24, Math.min(200, Math.ceil((Math.PI * 2 * r) / SEGMENT_LENGTH)));
  const rgb = hexToRgb(poi.color);
  const solid = Math.min(POI_RING_WIDTH, r * 0.25);
  const glow = Math.min(GLOW_WIDTH, r * 0.3);
  const quads = [];
  const band = (outer, inner, alpha) => {
    const at = (i) => {
      const a = ((i % n) / n) * Math.PI * 2;
      const c = Math.cos(a);
      const s = Math.sin(a);
      const mid = (outer + inner) * 0.5;
      return { c, s, z: heightAt(poi.x + c * mid, poi.y + s * mid) };
    };
    let a = at(0);
    for (let i = 1; i <= n; i++) {
      const b = at(i);
      quads.push({
        x0: poi.x + a.c * outer, y0: poi.y + a.s * outer,
        x1: poi.x + a.c * inner, y1: poi.y + a.s * inner,
        x2: poi.x + b.c * outer, y2: poi.y + b.s * outer,
        x3: poi.x + b.c * inner, y3: poi.y + b.s * inner,
        za: a.z, zb: b.z, rgb, alpha,
      });
      a = b;
    }
  };
  band(r - solid, r - solid - glow, GLOW_ALPHA);
  band(r, r - solid, RING_ALPHA);
  return quads;
}

export class PoiMarkers {
  constructor() {
    this._quads = [];
    this._key = '';
    this._track = null;
    this._pulse = 1;
  }

  get markCount() {
    return this._quads.length;
  }

  /** `pois` come from resolveWorldPois(). Rebuilds only when a stop or the ground changes. */
  update(pois, track, time = 0) {
    this._pulse = 1 - PULSE_SHARE * (0.5 + 0.5 * Math.sin(time * PULSE_RATE));
    const shown = track ? (pois || []).filter((p) => p.marker) : [];
    const key = JSON.stringify(shown.map((p) => [p.x, p.y, p.radius, p.color]));
    if (key === this._key && track === this._track) return this;
    this._key = key;
    this._track = track;
    this._quads = shown.flatMap((p) => buildPoiRing(p, (x, y) => track.getTerrainHeightAt(x, y)));
    return this;
  }

  forEachVisibleMark(camera, vpW, vpH, focalX, focalY, horizonY, emit) {
    projectGroundQuads(this._quads, camera, vpW, vpH, focalX, focalY, horizonY, {
      maxDist: MAX_DIST,
      alphaOf: (m) => m.alpha * this._pulse,
      round: false,
      minLight: MIN_LIGHT,
    }, emit);
  }
}
