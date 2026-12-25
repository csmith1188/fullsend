// Rig views: the build drawn from its spec. Side view (chassis body art with the parts overlaid, its
// wheel wells riding with the wheels) and a top view with the body off. Every size, colour and
// motion comes from a spec value, so a part swap or an override shows up immediately:
//   ride height = Lift      spring bracket = suspension travel     spring colour = harshness
//   tyre diameter = tyre part   contact patch width = grip on the chosen surface (x downforce load)
//   engine size / glow = power and torque     shaft flow speed = torque    discs = brake factors
//   down arrows = downforce   streamlines / wake = drag area (scaled across the buildable CdA range)
//   plates = impact / wear armour
// During scenario playback the live frame drives compression, droop, braking glow and boost, and the
// recent frames drive event feedback: bump stops, belly scrapes, landings vs the safe speed, hits and
// wear (integrity bar, damage popups), drift smoke, rough-ground chatter, and in the top view the
// measured g (g-meter, per-wheel load, CG shift) and slip angle. Effects are pure functions of the
// frame history, so scrubbing and slow motion replay them exactly.

import { MECH_FIELDS } from '/shared/sim/mech-profile.js';
import { causeLabel } from './sim-runner.mjs';

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const lerp = (a, b, t) => a + (b - a) * t;
const wrapAngle = (a) => Math.atan2(Math.sin(a), Math.cos(a));
/** Deterministic 0..1 noise, so effects replay identically when scrubbing. */
const rand = (seed) => {
  const s = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
  return s - Math.floor(s);
};
// Damage that arrives as a single hit (popup) rather than per-tick wear (summed in the wear line).
const IMPULSE_CAUSES = new Set(['landing', 'bottomOut', 'scrape', 'wall', 'boulder', 'flank', 'vehicle', 'scenery']);

// Display-only body pitch (the sim has no pitch state). Leaving the ground the body starts at the
// ground's angle and swings toward the flight path; touching down it rocks back through level.
const AIR_SWING_TAU = 0.22; // s, takeoff angle -> flight path
const TAKEOFF_LOOKBACK = 4; // ticks: the ground angle just before release (a ledge edge reads near-vertical)
const MAX_TAKEOFF_PITCH = 0.35; // rad
const SETTLE_TIME = 0.7; // s
const SETTLE_HZ = 2.4;
const SETTLE_TAU = 0.16; // s
const groundPitch = (f, L) => clamp(Math.atan2(f.gF - f.gR, 2 * L), -0.6, 0.6);
const pathPitch = (f) => Math.atan2(f.vz, Math.max(1, f.speed)) * 0.7;

function airPitchAt(frames, i, L) {
  const f = frames[i];
  let r = i;
  while (r > 0 && frames[r - 1].air) r--;
  const path = pathPitch(f);
  if (r === 0) return path;
  const take = frames[Math.max(0, r - TAKEOFF_LOOKBACK)];
  const start = clamp(groundPitch(take, L), -MAX_TAKEOFF_PITCH, MAX_TAKEOFF_PITCH);
  return path + (start - path) * Math.exp(-(f.t - frames[r - 1].t) / AIR_SWING_TAU);
}

/** Body pitch (radians, nose up > 0) at frames[i], from the frame history up to i. */
export function bodyPitch(frames, i, L = 4.75) {
  const f = frames?.[i];
  if (!f) return 0;
  if (f.air) return airPitchAt(frames, i, L);
  const base = groundPitch(f, L);
  let k = i - 1;
  while (k >= 0 && !frames[k].air && f.t - frames[k].t < SETTLE_TIME) k--;
  if (k < 0 || !frames[k].air) return base;
  const age = f.t - frames[k + 1].t;
  const delta = airPitchAt(frames, k, L) - groundPitch(frames[k + 1], L);
  return base + delta * Math.exp(-age / SETTLE_TAU) * Math.cos(2 * Math.PI * SETTLE_HZ * age);
}

/**
 * Lowest and highest CdA any build can reach: the slipperiest chassis at its best quality with every
 * drag-cutting part (benefits scale with quality) vs the draggiest chassis with every drag-adding part.
 */
let cdaRangeCache = null;
function buildableCdaRange(parts) {
  if (cdaRangeCache) return cdaRangeCache;
  const def = MECH_FIELDS.cda;
  if (!def) {
    cdaRangeCache = { lo: 0.85, hi: 1.15 };
    return cdaRangeCache;
  }
  const posMax = Math.max(...parts.QUALITY_LIST.map((q) => q.posMult ?? 1));
  let chassisLo = Infinity;
  let chassisHi = -Infinity;
  for (const c of parts.CHASSIS_LIST) {
    for (const q of parts.QUALITY_LIST) {
      const v = parts.chassisPhysical(c.id, q.id).cda;
      chassisLo = Math.min(chassisLo, v);
      chassisHi = Math.max(chassisHi, v);
    }
  }
  let partsLo = def.neutral;
  let partsHi = def.neutral;
  for (const p of Object.values(parts.PARTS_CATALOG)) {
    const v = p.mech?.cda;
    if (v == null) continue;
    if (v < def.neutral) partsLo *= def.neutral + (v - def.neutral) * posMax;
    else partsHi *= v;
  }
  cdaRangeCache = {
    lo: chassisLo * clamp(partsLo, def.min, def.max),
    hi: chassisHi * clamp(partsHi, def.min, def.max),
  };
  return cdaRangeCache;
}

const COL = {
  ground: '#1f2a44',
  hl: '#f5c542',
  over: '#e879f9',
  bad: '#f43f5e',
  ok: '#4ade80',
  text: '#eef4ff',
  muted: '#a9bbdc',
  steel: '#9fb3c8',
  tyre: '#151515',
  rim: '#8b95a5',
};
const SURFACE_COL = { PAVEMENT: '#5c6b85', DIRT: '#b7792f', MUD: '#6b4a2b' };

const WHEELBASE = { car: 300, suv: 250, cherokee: 300, truck: 350, minivan: 320 };

// Side-view body art, nose to the right. Geometry is in a 1024-wide frame (larger PNGs are scaled to
// it): hub centres (x) and hubY, sill = body bottom between the wheels, roof, body extent x,
// arch = wheel-well half extents around each hub (that part of the art rides with the wheel),
// glass = greenhouse rear-bottom, rear-top, front-top, front-bottom (roll cage), bumper = top/bottom,
// and anchors for the option overlays and the engine (bottom centre).
const ART_UNITS = 1024;
const BODY_ART = {
  car: {
    src: 'fullsend-car-chassis.png', hubs: [258, 788], hubY: 382, sill: 408, roof: 155, x: [29, 999], arch: [70, 84],
    glass: [[298, 248], [388, 182], [528, 180], [648, 246]], bumper: [322, 402],
    snorkel: [690, 250], lightbar: [455, 160], wing: [78, 236], engine: [790, 300],
  },
  compact: {
    src: 'fullsend-compact-chassis.png', hubs: [322, 703], hubY: 397, sill: 402, roof: 76, x: [189, 835], arch: [68, 96],
    glass: [[252, 230], [256, 96], [552, 96], [598, 225]], bumper: [318, 362],
    snorkel: [610, 215], lightbar: [400, 80], wing: [262, 92], engine: [705, 296],
  },
  suv: {
    src: 'fullsend-suv-chassis.png', hubs: [241, 823], hubY: 384, sill: 380, roof: 70, x: [33, 988], arch: [72, 98],
    glass: [[112, 205], [128, 108], [592, 108], [682, 200]], bumper: [305, 352],
    snorkel: [700, 205], lightbar: [330, 72], wing: [118, 92], engine: [820, 285],
  },
  truck: {
    src: 'fullsend-truck-chassis.png', hubs: [248, 806], hubY: 383, sill: 376, roof: 86, x: [20, 1003], arch: [78, 104],
    glass: [[462, 205], [464, 102], [598, 102], [686, 196]], bumper: [305, 348],
    snorkel: [700, 200], lightbar: [525, 90], wing: [64, 188], engine: [810, 280],
  },
};
const ART_FOR_BODY = { car: 'car', suv: 'compact', cherokee: 'suv', truck: 'truck', minivan: 'suv' };
const WELL_SHADOW = '#140f0d';
// Logical px kept clear above the roof (labels, downforce arrows); bodies that would not fit shrink.
const SIDE_TOP_ROOM = 90;

const artImages = {};
function artImage(key) {
  let img = artImages[key];
  if (!img) {
    img = new Image();
    img.src = new URL(BODY_ART[key].src, import.meta.url).href;
    artImages[key] = img;
  }
  return img.complete && img.naturalWidth ? img : null;
}

function hexRgb(hex) {
  const n = parseInt(String(hex).replace('#', ''), 16) || 0;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

// The art's paint is a low-saturation blue-grey; recolour just that (glass, lights, trim, soft top and
// suspension are warmer or more saturated), keeping its shading. The paint mask is spread over
// neighbouring dull pixels (never weakened) so dithered paint does not speckle.
function paintLivery(d, w, h, [tr, tg, tb], radius) {
  const n = w * h;
  const mask = new Float32Array(n);
  const lum = new Float32Array(n);
  const dull = new Uint8Array(n);
  for (let p = 0; p < n; p++) {
    const i = p * 4;
    if (!d[i + 3]) continue;
    const r = d[i] / 255;
    const g = d[i + 1] / 255;
    const b = d[i + 2] / 255;
    const mx = Math.max(r, g, b);
    const mn = Math.min(r, g, b);
    const l = (mx + mn) / 2;
    lum[p] = l;
    const chroma = mx - mn; // paint <= ~0.1, glass >= ~0.16 at any brightness
    if (l < 0.06) continue;
    dull[p] = chroma < 0.16 ? 1 : 0;
    if (!chroma || chroma >= 0.13) continue;
    const hue = 60 * (mx === r ? (g - b) / chroma + (g < b ? 6 : 0) : mx === g ? (b - r) / chroma + 2 : (r - g) / chroma + 4);
    if (hue < 200 || hue >= 254) continue; // shaded glass is bluer-purple (255+)
    mask[p] = (chroma < 0.1 ? 1 : (0.13 - chroma) / 0.03) * (l < 0.1 ? (l - 0.06) / 0.04 : 1) * (hue > 246 ? (254 - hue) / 8 : 1);
  }
  const boxBlur = (src, stride, count, len) => {
    const out = new Float32Array(n);
    for (let line = 0; line < count; line++) {
      const base = stride === 1 ? line * len : line;
      let sum = 0;
      for (let j = -radius; j <= radius; j++) sum += src[base + clamp(j, 0, len - 1) * stride];
      for (let j = 0; j < len; j++) {
        out[base + j * stride] = sum / (2 * radius + 1);
        sum += src[base + Math.min(j + radius + 1, len - 1) * stride] - src[base + Math.max(j - radius, 0) * stride];
      }
    }
    return out;
  };
  const spread = boxBlur(boxBlur(mask, 1, h, w), w, w, h);
  for (let p = 0; p < n; p++) {
    const wt = dull[p] ? Math.max(mask[p], Math.min(1, spread[p] * 1.6)) : mask[p];
    if (!wt) continue;
    const i = p * 4;
    const k = lum[p] / 0.4;
    d[i] += (Math.min(255, tr * k) - d[i]) * wt;
    d[i + 1] += (Math.min(255, tg * k) - d[i + 1]) * wt;
    d[i + 2] += (Math.min(255, tb * k) - d[i + 2]) * wt;
  }
}

/** The art in the livery colour, split into the body (wells cut out) and one layer per wheel well. */
function buildArtLayers(img, art, color) {
  const w = img.naturalWidth;
  const h = img.naturalHeight;
  const k = w / ART_UNITS;
  const canvas = (cw, ch) => Object.assign(document.createElement('canvas'), { width: cw, height: ch });
  const base = canvas(w, h);
  const bctx = base.getContext('2d', { willReadFrequently: true });
  bctx.drawImage(img, 0, 0);
  const px = bctx.getImageData(0, 0, w, h);
  paintLivery(px.data, w, h, hexRgb(color), Math.max(1, Math.round(k)));
  bctx.putImageData(px, 0, 0);

  const [rx, ry] = art.arch;
  const body = canvas(w, h);
  const c = body.getContext('2d');
  c.drawImage(base, 0, 0);
  c.globalCompositeOperation = 'destination-out';
  c.beginPath();
  for (const hx of art.hubs) {
    c.moveTo((hx + rx) * k, art.hubY * k);
    c.ellipse(hx * k, art.hubY * k, rx * k, ry * k, 0, 0, Math.PI * 2);
  }
  c.fill();

  const wells = art.hubs.map((hx) => {
    const ux = hx - rx;
    const uy = art.hubY - ry;
    const cw = Math.ceil(2 * rx * k);
    const ch = Math.ceil(2 * ry * k);
    const well = canvas(cw, ch);
    const wc = well.getContext('2d');
    wc.beginPath();
    wc.ellipse(rx * k, ry * k, rx * k, ry * k, 0, 0, Math.PI * 2);
    wc.clip();
    wc.drawImage(base, -ux * k, -uy * k);
    const shadow = canvas(cw, ch);
    const sc = shadow.getContext('2d');
    sc.drawImage(well, 0, 0);
    sc.globalCompositeOperation = 'source-in';
    sc.fillStyle = WELL_SHADOW;
    sc.fillRect(0, 0, cw, ch);
    return { well, shadow, x: ux, y: uy, w: cw / k, h: ch / k };
  });
  return { body, wells, k };
}

// What to outline when a part from a slot (or a specific option) is hovered in the catalogue.
const SLOT_ELEMENTS = {
  suspension: ['springF', 'springR'], axle: ['hubF', 'axleF', 'hubR', 'axleR'],
  frontSuspension: ['springF'], rearSuspension: ['springR'], frontAxle: ['hubF', 'axleF'], rearAxle: ['hubR', 'axleR'],
  frontBrakes: ['brakeF'], rearBrakes: ['brakeR'], steering: ['steer'], engine: ['engine'], tires: ['tires'],
  transmission: ['trans'], drivetrain: ['shafts'],
};
const OPTION_ELEMENTS = {
  opt_spoiler: ['wing'], opt_side_skirts: ['skirts'], opt_armor: ['plates'], opt_skid_plate: ['skid'], opt_sliders: ['sliders'],
  opt_stinger: ['stinger'], opt_roll_cage: ['cage'], opt_snorkel: ['snorkel'], opt_light_bar: ['lightbar'],
  opt_long_arms: ['springF', 'springR'], opt_sway_bars: ['springF', 'springR'], opt_lockers: ['diffs'], opt_sye: ['shafts'],
  opt_turbo: ['engine'], opt_supercharger: ['engine'], opt_intake: ['engine'],
};

function tyreSize(build) {
  const id = build?.parts?.tires?.partId || '';
  const m = /(\d{2})/.exec(id);
  return m ? Number(m[1]) : null;
}

function spring(ctx, x, yTop, yBot, width, coils) {
  const len = yBot - yTop;
  ctx.beginPath();
  ctx.moveTo(x, yTop);
  for (let i = 0; i <= coils * 2; i++) {
    const y = yTop + (len * (i + 0.5)) / (coils * 2 + 1);
    ctx.lineTo(x + (i % 2 ? width : -width), y);
  }
  ctx.lineTo(x, yBot);
  ctx.stroke();
}

function arrow(ctx, x1, y1, x2, y2, head = 6) {
  const a = Math.atan2(y2 - y1, x2 - x1);
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.moveTo(x2, y2);
  ctx.lineTo(x2 - head * Math.cos(a - 0.45), y2 - head * Math.sin(a - 0.45));
  ctx.moveTo(x2, y2);
  ctx.lineTo(x2 - head * Math.cos(a + 0.45), y2 - head * Math.sin(a + 0.45));
  ctx.stroke();
}

/**
 * Match the backing store to the element (crisp at any DPI) and return a drawing space that is
 * at least minW x minH logical pixels: below that the whole drawing scales down, above it the
 * extra room is just more canvas, so text stays at its true size.
 */
export function fitCanvas(canvas, minW = 0, minH = 0) {
  const cw = Math.max(1, canvas.clientWidth);
  const ch = Math.max(1, canvas.clientHeight);
  const dpr = window.devicePixelRatio || 1;
  const bw = Math.round(cw * dpr);
  const bh = Math.round(ch * dpr);
  if (canvas.width !== bw || canvas.height !== bh) {
    canvas.width = bw;
    canvas.height = bh;
  }
  const s = Math.min(1, minW ? cw / minW : 1, minH ? ch / minH : 1);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr * s, 0, 0, dpr * s, 0, 0);
  return { ctx, W: cw / s, H: ch / s };
}

function label(ctx, text, x, y, { color = COL.text, align = 'left', size = 13, bold = false, bg = null } = {}) {
  ctx.font = `${bold ? '700 ' : ''}${size}px system-ui, sans-serif`;
  ctx.textAlign = align;
  ctx.textBaseline = 'middle';
  if (bg) {
    const w = ctx.measureText(text).width + 8;
    const x0 = align === 'center' ? x - w / 2 : align === 'right' ? x - w + 4 : x - 4;
    ctx.fillStyle = bg;
    ctx.fillRect(x0, y - size * 0.75, w, size * 1.5);
  }
  ctx.fillStyle = color;
  ctx.fillText(text, x, y);
}

function glowOutline(ctx, draw) {
  ctx.save();
  ctx.strokeStyle = COL.hl;
  ctx.lineWidth = 3;
  ctx.shadowColor = COL.hl;
  ctx.shadowBlur = 12;
  draw();
  ctx.stroke();
  ctx.restore();
}

export class RigView {
  constructor({ side, top, mods }) {
    this.side = side;
    this.top = top;
    this.mods = mods;
    this.data = null;
    this.live = null;
    this.recent = null;
    this.surface = 'PAVEMENT';
    this.animate = true;
    this.hl = new Set();
    this.timeScale = 1;
    this.simT = 0; // animation clock, advanced at timeScale so slow motion slows every effect
    this.lastNow = null;
    this.wheelAngle = 0;
    this.artLayers = new Map(); // art key -> { color, layers } for the current livery only
    const loop = (now) => {
      this.draw(now);
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }

  setData(derived) { this.data = derived; }
  /** `recent` = the scenario frames up to and including `frame` (about 1.5 s), for event effects. */
  setLive(frame, recent = null) {
    this.live = frame;
    this.recent = frame && recent?.length ? recent : null;
  }
  setSurface(s) { this.surface = s; }
  setAnimate(on) { this.animate = on; }
  setTimeScale(s) { this.timeScale = s; }
  layersFor(key, color) {
    const img = artImage(key);
    if (!img) return null;
    const cached = this.artLayers.get(key);
    if (cached?.color === color) return cached.layers;
    const layers = buildArtLayers(img, BODY_ART[key], color);
    this.artLayers.set(key, { color, layers });
    return layers;
  }

  setHighlight(slot, partId) {
    this.hl = new Set();
    if (!slot) return;
    for (const e of SLOT_ELEMENTS[slot] || []) this.hl.add(e);
    if (slot === 'options' && partId) for (const e of OPTION_ELEMENTS[partId] || ['frame']) this.hl.add(e);
  }

  /**
   * Event feedback from the recent scenario frames. Everything is keyed to scenario time (age =
   * current frame time - event time), so pausing freezes it, scrubbing replays it and slow motion
   * slows it. Null without a live frame.
   */
  feedback(m) {
    const f = this.live;
    const recent = this.recent;
    if (!f || !recent) return null;
    const n = recent.length;
    const G = m.P.GRAVITY;
    const out = {
      gLong: 0, gLat: 0, gTrail: [], slip: 0,
      bumps: [], scrapes: [], impacts: [], landings: [], smoke: [], wear: {}, lastHitAge: Infinity,
      comp: { F: f.air ? 0 : f.compF / m.capacity, R: f.air ? 0 : f.compR / m.capacity, peakF: 0, peakR: 0 },
    };
    for (let j = n - 1; j >= 0 && f.t - recent[j].t < 0.5; j--) {
      if (recent[j].air) continue;
      out.comp.peakF = Math.max(out.comp.peakF, recent[j].compF / m.capacity);
      out.comp.peakR = Math.max(out.comp.peakR, recent[j].compR / m.capacity);
    }
    const gAt = (a, b) => {
      const dt = b.t - a.t;
      if (dt <= 0 || a.air || b.air) return null;
      return {
        long: clamp((b.fwd - a.fwd) / dt / G, -2.5, 2.5),
        lat: clamp((b.speed * wrapAngle(b.heading - a.heading)) / dt / G, -2.5, 2.5),
      };
    };
    const SPAN = 6;
    if (n > SPAN) {
      const g = gAt(recent[n - 1 - SPAN], f);
      if (g) {
        out.gLong = g.long;
        out.gLat = g.lat;
      }
      for (let j = n - 1; j >= SPAN && f.t - recent[j].t < 1; j -= 3) {
        const gj = gAt(recent[j - SPAN], recent[j]);
        if (gj) out.gTrail.push({ ...gj, age: f.t - recent[j].t });
      }
    }
    if (f.speed > 8 && !f.air) out.slip = wrapAngle(f.velDir - f.heading);

    for (let j = 0; j < n; j++) {
      const fr = recent[j];
      const prev = recent[j - 1];
      const age = f.t - fr.t;
      for (const axle of ['F', 'R']) {
        const key = axle === 'F' ? 'compF' : 'compR';
        const on = !fr.air && fr[key] >= m.capacity;
        const was = prev && !prev.air && prev[key] >= m.capacity;
        if (on && !was && age < 0.7) out.bumps.push({ axle, age, over: fr[key] / m.capacity });
      }
      // Rough ground makes many tiny hops; only real flights or firm touchdowns get a readout.
      const land = fr.landing;
      if (land && age < 1.8 && (land.airTime >= 0.1 || land.impact >= 0.5 * m.safeLanding)) out.landings.push({ ...land, age });
      if (fr.drift && j % 3 === 0 && age < 1) out.smoke.push({ age, seed: Math.round(fr.t * 60) });
      for (const h of fr.hits || []) {
        if (h.amount <= 0) continue;
        out.lastHitAge = Math.min(out.lastHitAge, age);
        if (h.cause === 'scrape' && age < 0.5) out.scrapes.push({ age, seed: Math.round(fr.t * 60) });
        if (IMPULSE_CAUSES.has(h.cause)) {
          if (age < 1.8) out.impacts.push({ cause: h.cause, amount: h.amount, age });
        } else if (age < 1) {
          out.wear[h.cause] = (out.wear[h.cause] || 0) + h.amount;
        }
      }
    }
    return out;
  }

  /** Everything both views need, worked out once per frame from the spec. */
  model() {
    const { mods } = this;
    const P = mods.physics;
    const { spec, stats, build, params } = this.data;
    const over = Object.fromEntries(params.map((p) => [p.key, p.overridden]));
    const body = stats.body || 'cherokee';
    const lift = clamp(spec.liftFactor ?? 0.5, 0, P.LIFT_FACTOR_MAX);
    const travel = P.mechOf(spec, 'travel');
    const size = tyreSize(build);
    const live = this.live;
    const liveSurface = live ? (live.surface === 'MUD' || live.surface === 'WATER' ? 'MUD' : /DIRT|ROCK|GRASS|OFFROAD/.test(live.surface) ? 'DIRT' : 'PAVEMENT') : null;
    const surf = liveSurface || this.surface;
    const material = P.materialFor(surf);
    const speed = live ? live.speed : 0;
    const dfLoad = P.mechOf(spec, 'downforce') * (speed / P.RATED_REF_SPEED) ** 2 / clamp(spec.mass ?? 1, 0.2, 5);
    const grip = material.grip * P.mechGripFor(spec, surf) * (1 + dfLoad);
    const installed = new Set(mods.parts.getAllInstalledParts(build).map((p) => p.partId));
    return {
      P, spec, stats, build, over, body, lift, travel, size, surf, grip, dfLoad, installed,
      missing: new Set(mods.parts.REQUIRED_SLOTS.filter((s) => !build.parts?.[s.key]).map((s) => s.key)),
      powerN: (spec.P ?? 4900) / P.NEUTRAL_POWER,
      torqueN: (spec.T ?? 77) / 77,
      color: mods.parts.LIVERY_COLORS[mods.parts.getBuildColorIdx(build)]?.hex || '#2da5ff',
      capacity: P.bottomOutCapacity(lift),
      safeLanding: P.landingSafeSpeed(lift, travel),
      lockDeg: clamp(16 + 14 * (spec.handlingFactor ?? 1), 10, 40),
    };
  }

  draw(now) {
    const dt = this.lastNow == null ? 0 : Math.min(0.05, (now - this.lastNow) / 1000) * this.timeScale;
    this.lastNow = now;
    this.simT += dt;
    const t = this.simT;
    if (!this.data) return;
    const m = this.model();
    m.fx = this.feedback(m);
    const spin = this.live ? this.live.speed : 40;
    this.wheelAngle += (spin / 30) * dt;
    this.drawSide(m, t);
    this.drawTop(m, t);
  }

  // -----------------------------------------------------------------------------------------
  drawSide(m, t) {
    const { ctx, W, H } = fitCanvas(this.side, 840, 290);
    ctx.clearRect(0, 0, W, H);
    const live = this.live;
    const groundY = H - 40;
    const cx = W / 2 - 10;
    // Body art scale: the chassis wheelbase sets it, shrunk (with tyres, ride and travel) to fit the height.
    const art = BODY_ART[ART_FOR_BODY[m.body] || 'suv'];
    const artWb = art.hubs[1] - art.hubs[0];
    const u0 = (WHEELBASE[m.body] || 300) / artWb;
    const z = clamp((groundY - SIDE_TOP_ROOM) / (34.8 + (art.hubY - art.roof) * u0), 0.45, 1);
    const u = u0 * z; // px per art unit
    const wb = artWb * u;
    const R = (m.size ? 30 + (m.size - 28) * 1.6 : 30) * z;
    const xF = cx + wb / 2;
    const xR = cx - wb / 2;
    const artRide = (art.hubY - art.sill) * u;
    const rideH = artRide + m.lift * 34 * z; // body bottom above the hub; the art is drawn at Lift 0
    const tr = clamp(14 + m.lift * 14 + m.travel * 0.9, 4, 64) * z; // travel range (px)

    // Suspension state: s > 0 compresses (body sinks), air droops the wheels.
    let sF = 0;
    let sR = 0;
    let airLift = 0;
    let bottomed = false;
    const history = this.recent?.length ? this.recent : live ? [live] : null;
    const livePitch = live ? bodyPitch(history, history.length - 1, m.P.FOOTPRINT_HALF_LENGTH) : 0;
    if (live) {
      if (live.air) {
        sF = sR = -tr * 0.35;
        airLift = clamp(18 + Math.max(0, live.z - live.g) * 3, 18, 70);
      } else {
        const cF = live.compF / m.capacity;
        const cR = live.compR / m.capacity;
        bottomed = cF >= 1 || cR >= 1;
        sF = clamp(cF, 0, 1.05) * tr * 0.65;
        sR = clamp(cR, 0, 1.05) * tr * 0.65;
        // Rough ground: chatter on scenario time, so it freezes when paused.
        const chatter = clamp((live.rough || 0) * 5, 0, 4) * z;
        sF += chatter * Math.sin(live.t * 91);
        sR += chatter * Math.sin(live.t * 83 + 1.7);
        // Landing settle (the rig's ground is drawn flat, so only the rock relative to the ground
        // shows): nose-down compresses the front and extends the rear, then it rocks back.
        const rock = (livePitch - groundPitch(live, m.P.FOOTPRINT_HALF_LENGTH)) * wb / 2;
        sF = clamp(sF - rock, -tr * 0.35, tr * 0.8);
        sR = clamp(sR + rock, -tr * 0.35, tr * 0.8);
      }
    } else if (this.animate) {
      // Sweep the full travel: full droop (-0.35) to the bump stop (+0.65).
      sF = (0.15 + 0.5 * Math.sin(t * 1.7)) * tr;
      sR = (0.15 + 0.5 * Math.sin(t * 1.7 - 0.9)) * tr;
    }

    // Ground and surface band.
    ctx.fillStyle = COL.ground;
    ctx.fillRect(0, groundY, W, H - groundY);
    ctx.fillStyle = SURFACE_COL[m.surf] || COL.ground;
    ctx.globalAlpha = 0.55;
    ctx.fillRect(0, groundY, W, 6);
    ctx.globalAlpha = 1;
    if (live) {
      // Ground marks at the car's own scale scroll with its position: speed you can see.
      const pxPerWu = wb / (2 * m.P.FOOTPRINT_HALF_LENGTH);
      const gap = 48;
      const off = ((live.u * pxPerWu) % gap + gap) % gap;
      ctx.fillStyle = 'rgba(255,255,255,0.18)';
      for (let x = -off; x < W; x += gap) ctx.fillRect(x, groundY + 1, 14, 3);
    }
    label(ctx, `${m.surf.toLowerCase()}${live ? ' (live)' : ''}`, 12, groundY + 16, { color: COL.muted });

    const bodyF = groundY - R - rideH + sF - airLift;
    const bodyR = groundY - R - rideH + sR - airLift;
    const bodyAt = (x) => lerp(bodyR, bodyF, (x - xR) / wb);
    // Grounded wheels sit on the ground and the body moves; airborne wheels hang at full droop.
    const wheelHubY = (body) => (live?.air ? body + rideH + tr * 0.35 : groundY - R);
    const hFy = wheelHubY(bodyF);
    const hRy = wheelHubY(bodyR);

    // Drag streamlines and wake, scaled across the buildable CdA range (0 = slipperiest build,
    // 1 = draggiest; overrides beyond it keep going a little). Low drag: few thin, fast lines that hug
    // the body and a short calm wake. High drag: many heavy, slow lines that bulge off the nose and
    // roof and a long churning wake.
    const cda = m.spec.cda ?? 1;
    const cdaRange = buildableCdaRange(this.mods.parts);
    const dragN = clamp((cda - cdaRange.lo) / Math.max(0.01, cdaRange.hi - cdaRange.lo), -0.15, 1.3);
    const dragC = clamp(dragN, 0, 1);
    const bodyH = (art.sill - art.roof) * u;
    const flow = (t * lerp(170, 70, dragC)) % 24; // one dash period, so the wrap is seamless
    ctx.save();
    ctx.strokeStyle = m.over.cda ? COL.over : '#7dd3fc';
    ctx.globalAlpha = clamp(0.32 + dragN * 0.55, 0.25, 0.95);
    ctx.lineWidth = clamp(1 + dragN * 2.6, 0.8, 4.4);
    ctx.setLineDash([14, 10]);
    // Paths run nose to tail; a negative offset moves the dashes along them, so the air streams rearward.
    ctx.lineDashOffset = -flow;
    const front = xF + R + 50;
    const lines = 2 + Math.round(dragC * 4);
    const bulge = 8 + Math.max(0, dragN) * 46; // how far the flow is pushed off the body
    for (let i = 0; i < lines; i++) {
      const f = lines > 1 ? i / (lines - 1) : 0.5;
      const y0 = bodyF - bodyH * (0.2 + f * 0.8) - 8;
      ctx.beginPath();
      ctx.moveTo(W - 10, y0);
      ctx.bezierCurveTo(front + 40, y0, front, y0 - bulge * (0.6 + f * 0.6), cx, bodyAt(cx) - bodyH - 6 - bulge * (0.3 + f * 0.5));
      ctx.lineTo(xR - R - 40, bodyR - bodyH * (0.85 - dragC * 0.25) - f * bulge * 0.4);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    const wakeN = 1 + Math.round(dragC * 7);
    const churn = 2 + Math.max(0, dragN) * 14;
    for (let i = 0; i < wakeN; i++) {
      const wx = xR - R - 46 - i * (10 + dragC * 8);
      const wy = bodyR - bodyH * 0.5 + Math.sin(t * (4 + dragC * 6) + i) * churn;
      ctx.beginPath();
      ctx.arc(wx, wy, 3 + i * (0.6 + dragC * 2), 0, Math.PI * 1.5);
      ctx.stroke();
    }
    ctx.restore();
    label(ctx, `drag CdA ${cda.toFixed(2)} (builds ${cdaRange.lo.toFixed(2)}–${cdaRange.hi.toFixed(2)})`, W - 12, 18, { align: 'right', color: m.over.cda ? COL.over : '#7dd3fc' });

    // In the air the whole vehicle (art, overlays, wheels) takes the scenario's pitch about the CG;
    // on the ground the suspension shear below is the only tilt.
    const cgX = cx + 10;
    const cgY = bodyAt(cgX) - bodyH * 0.38;
    const airPitch = live?.air ? livePitch : 0;
    ctx.save();
    if (airPitch) {
      ctx.translate(cgX, cgY);
      ctx.rotate(-airPitch);
      ctx.translate(-cgX, -cgY);
    }

    // Body art, sheared with the body pitch; each wheel well rides with its hub.
    const toXY = ([ax, ay]) => {
      const x = xR + (ax - art.hubs[0]) * u;
      return [x, bodyAt(x) + (ay - art.sill) * u];
    };
    const x0 = toXY([art.x[0], 0])[0];
    const Lb = (art.x[1] - art.x[0]) * u;
    const layers = this.layersFor(ART_FOR_BODY[m.body] || 'suv', m.color);
    if (layers) {
      const artHubY = (bodyY) => bodyY + artRide;
      const wellDy = [(hRy - artHubY(bodyR)) / u, (hFy - artHubY(bodyF)) / u];
      const [rx, ry] = art.arch;
      ctx.save();
      ctx.translate(xR, bodyR);
      ctx.transform(1, (bodyF - bodyR) / wb, 0, 1, 0, 0);
      ctx.scale(u, u);
      ctx.translate(-art.hubs[0], -art.sill);
      ctx.imageSmoothingQuality = 'high';
      layers.wells.forEach((wl, i) => {
        const hx = art.hubs[i];
        ctx.save();
        ctx.beginPath();
        ctx.ellipse(hx, art.hubY, rx, ry, 0, 0, Math.PI * 2);
        ctx.rect(hx - rx * 0.35, art.hubY, rx * 0.7, ART_UNITS);
        ctx.clip();
        ctx.drawImage(wl.shadow, wl.x, wl.y, wl.w, wl.h);
        ctx.drawImage(wl.well, wl.x, wl.y + wellDy[i], wl.w, wl.h);
        ctx.restore();
      });
      ctx.drawImage(layers.body, 0, 0, layers.body.width / layers.k, layers.body.height / layers.k);
      ctx.restore();
    }

    // Roll cage, snorkel, light bar.
    if (m.installed.has('opt_roll_cage')) {
      ctx.save();
      ctx.strokeStyle = COL.steel;
      ctx.lineWidth = 3;
      const g = art.glass.map(toXY);
      ctx.beginPath();
      ctx.moveTo(g[0][0], g[0][1] + 12);
      ctx.lineTo(g[1][0], g[1][1] + 4);
      ctx.lineTo(g[2][0], g[2][1] + 4);
      ctx.lineTo(g[3][0], g[3][1] + 12);
      ctx.moveTo(g[1][0], g[1][1] + 4);
      ctx.lineTo(g[3][0], g[3][1] + 12);
      ctx.stroke();
      if (this.hl.has('cage')) glowOutline(ctx, () => { ctx.beginPath(); ctx.rect(g[0][0] - 4, g[1][1], g[3][0] - g[0][0] + 8, g[0][1] - g[1][1] + 14); });
      ctx.restore();
    }
    if (m.installed.has('opt_snorkel')) {
      const [sx, sy] = toXY(art.snorkel);
      ctx.fillStyle = '#222';
      ctx.fillRect(sx - 3, sy - bodyH * 0.55, 7, bodyH * 0.55);
      if (this.hl.has('snorkel')) glowOutline(ctx, () => { ctx.beginPath(); ctx.rect(sx - 5, sy - bodyH * 0.55 - 2, 11, bodyH * 0.55 + 4); });
    }
    if (m.installed.has('opt_light_bar')) {
      const [lx, ly] = toXY(art.lightbar);
      ctx.fillStyle = '#fff6a8';
      ctx.fillRect(lx - 40, ly - 7, 80, 5);
      if (this.hl.has('lightbar')) glowOutline(ctx, () => { ctx.beginPath(); ctx.rect(lx - 42, ly - 9, 84, 9); });
    }

    // Engine (size: power and torque, glow: power, pulse: rpm).
    if (!m.missing.has('engine')) {
      const ew = 34 + 30 * clamp(m.powerN, 0.4, 2.2);
      const eh = 20 + 16 * clamp(m.torqueN, 0.4, 2.2);
      const [ebx, eby] = toXY(art.engine);
      const ex = ebx - ew / 2;
      const ey = eby - eh;
      const rpm = live ? clamp(live.rpm, 0, 1.2) : 0.5;
      const pulse = 0.65 + 0.35 * Math.sin(t * (6 + rpm * 30));
      const glow = ctx.createRadialGradient(ex + ew / 2, ey + eh / 2, 4, ex + ew / 2, ey + eh / 2, ew);
      glow.addColorStop(0, `rgba(255, 140, 40, ${clamp(0.25 + m.powerN * 0.35, 0.2, 0.95) * pulse})`);
      glow.addColorStop(1, 'rgba(255, 140, 40, 0)');
      ctx.fillStyle = glow;
      ctx.fillRect(ex - ew / 2, ey - eh, ew * 2, eh * 3);
      ctx.fillStyle = '#4b3a2a';
      ctx.strokeStyle = m.over.power || m.over.torque ? COL.over : '#ff9a3c';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(ex, ey, ew, eh, 4);
      ctx.fill();
      ctx.stroke();
      for (let i = 0; i < 4; i++) ctx.fillRect(ex + 4 + i * (ew - 8) / 4, ey - 5, (ew - 8) / 4 - 3, 5);
      if (m.installed.has('opt_turbo') || m.installed.has('opt_supercharger')) {
        ctx.fillStyle = '#c0c8d4';
        ctx.beginPath();
        ctx.arc(ex - 8, ey + eh / 2, 7, 0, Math.PI * 2);
        ctx.fill();
      }
      if (this.hl.has('engine')) glowOutline(ctx, () => { ctx.beginPath(); ctx.roundRect(ex - 4, ey - 9, ew + 8, eh + 13, 6); });
      label(ctx, `P ${Math.round(m.spec.P)} · T ${Math.round(m.spec.T)}`, ex + ew / 2, ey - 16, { align: 'center', color: m.over.power || m.over.torque ? COL.over : '#ffb36b', bold: true });
    } else {
      label(ctx, 'NO ENGINE', xF - 40, bodyAt(xF) - 30, { align: 'center', color: COL.bad, bold: true });
    }

    // Boost flame.
    if (live?.boost) {
      const fx = x0 - 4;
      const fy = bodyR - 10;
      const len = 30 + 25 * (0.5 + 0.5 * Math.sin(t * 53) * Math.sin(t * 37 + 1)); // flicker on the sim clock
      const g = ctx.createLinearGradient(fx, fy, fx - len, fy);
      g.addColorStop(0, 'rgba(120,200,255,0.95)');
      g.addColorStop(1, 'rgba(255,80,20,0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.moveTo(fx, fy - 7);
      ctx.lineTo(fx - len, fy);
      ctx.lineTo(fx, fy + 7);
      ctx.fill();
      label(ctx, 'BOOST', fx - 20, fy - 16, { color: '#7dd3fc', bold: true, align: 'center' });
    }

    // Wing + downforce arrows.
    const df = m.P.mechOf(m.spec, 'downforce');
    if (m.installed.has('opt_spoiler')) {
      const [wx, wy] = toXY(art.wing);
      ctx.fillStyle = '#333c4d';
      ctx.fillRect(wx - 6, wy - 22, 50, 6);
      ctx.fillRect(wx + 8, wy - 16, 4, 16);
      ctx.fillRect(wx + 30, wy - 16, 4, 16);
      if (this.hl.has('wing')) glowOutline(ctx, () => { ctx.beginPath(); ctx.rect(wx - 8, wy - 24, 54, 26); });
    }
    if (m.installed.has('opt_side_skirts') && this.hl.has('skirts')) {
      glowOutline(ctx, () => { ctx.beginPath(); ctx.rect(xR + R, bodyAt(cx) - 8, wb - 2 * R, 10); });
    }
    if (df > 0) {
      const liveScale = live ? 0.4 + (live.speed / (m.spec.topSpeed || 192)) ** 2 : 1;
      const n = Math.max(2, Math.round(df * 14));
      ctx.save();
      ctx.strokeStyle = m.over.downforce ? COL.over : '#a78bfa';
      ctx.lineWidth = 2;
      for (let i = 0; i < n; i++) {
        const ax = xR + (wb * (i + 0.5)) / n;
        const top = bodyAt(ax) - bodyH - 22 - df * 70 * liveScale;
        arrow(ctx, ax, top, ax, bodyAt(ax) - bodyH - 6);
      }
      ctx.restore();
      label(ctx, `downforce ${df.toFixed(2)} g @ rated${live ? ` · +${Math.round(m.dfLoad * 100)}% load now` : ''}`, cx, bodyAt(cx) - bodyH - 36 - df * 70, { align: 'center', color: m.over.downforce ? COL.over : '#a78bfa' });
    }

    // Armour: bumpers (impact), stinger, skid plate (wear + skid), sliders.
    const imp = clamp(m.spec.impactArmor ?? 0, 0, 0.7);
    const plateW = 3 + imp * 22;
    ctx.fillStyle = m.over.impactArmor ? COL.over : COL.steel;
    const bumperF = toXY([art.x[1], art.bumper[0]]);
    const bumperR = toXY([art.x[0], art.bumper[0]]);
    const bumperH = (art.bumper[1] - art.bumper[0]) * u;
    ctx.fillRect(bumperF[0], bumperF[1], plateW, bumperH);
    ctx.fillRect(bumperR[0] - plateW, bumperR[1], plateW, bumperH);
    if (this.hl.has('plates')) glowOutline(ctx, () => { ctx.beginPath(); ctx.rect(bumperF[0] - 2, bumperF[1] - 2, plateW + 4, bumperH + 4); ctx.rect(bumperR[0] - plateW - 2, bumperR[1] - 2, plateW + 4, bumperH + 4); });
    if (m.installed.has('opt_stinger')) {
      ctx.strokeStyle = COL.steel;
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(bumperF[0] + plateW, bumperF[1] + bumperH - 4);
      ctx.lineTo(bumperF[0] + plateW + 26, bumperF[1] - 18);
      ctx.stroke();
      if (this.hl.has('stinger')) glowOutline(ctx, () => { ctx.beginPath(); ctx.rect(bumperF[0] + plateW - 2, bumperF[1] - 22, 32, bumperH + 22); });
    }
    const wear = clamp(m.spec.wearArmor ?? 0, 0, 0.7);
    const skid = m.P.mechOf(m.spec, 'skid');
    const skidT = 2 + (wear + skid) * 10;
    ctx.fillStyle = m.over.wearArmor ? COL.over : '#6b7a90';
    ctx.fillRect(xR + R * 0.6, bodyAt(cx) - 1, wb - R * 1.2, skidT);
    if (this.hl.has('skid')) glowOutline(ctx, () => { ctx.beginPath(); ctx.rect(xR + R * 0.6 - 2, bodyAt(cx) - 3, wb - R * 1.2 + 4, skidT + 4); });
    if (m.installed.has('opt_sliders')) {
      ctx.fillStyle = '#4b5563';
      ctx.fillRect(xR + R + 10, bodyAt(cx) - 12, wb - 2 * R - 20, 6);
      if (this.hl.has('sliders')) glowOutline(ctx, () => { ctx.beginPath(); ctx.rect(xR + R + 8, bodyAt(cx) - 14, wb - 2 * R - 16, 10); });
    }

    // Springs + travel brackets, then wheels.
    const damp = m.P.mechOf(m.spec, 'damping');
    const springCol = damp < 0.95 ? '#60a5fa' : damp > 1.05 ? '#f87171' : '#cbd5e1';
    const drawCorner = (key, x, hubY, bodyY) => {
      const springKey = key === 'F' ? 'springF' : 'springR';
      const missingSusp = m.missing.has('suspension') || m.missing.has(key === 'F' ? 'frontSuspension' : 'rearSuspension');
      // Over the art's own coil-over: mounted at the top of the arch, stretched to the live hub.
      ctx.save();
      ctx.strokeStyle = missingSusp ? COL.bad : bottomed ? COL.bad : springCol;
      ctx.globalAlpha = missingSusp || bottomed ? 1 : 0.75;
      ctx.lineWidth = 3;
      if (missingSusp) ctx.setLineDash([5, 5]);
      const mountY = bodyY + (art.hubY - art.arch[1] + 8 - art.sill) * u;
      spring(ctx, x, mountY, hubY - 4, 7, 5);
      ctx.restore();
      if (this.hl.has(springKey)) glowOutline(ctx, () => { ctx.beginPath(); ctx.rect(x - 11, mountY - 3, 22, hubY - mountY + 4); });
      // Travel bracket beside the spring: full range, static point, live position.
      // The bracket rides with the body: bump stop above, full droop below the hub's rest point.
      const bx = x - R * 0.55 - 20;
      const restHub = bodyY + rideH;
      const topStop = restHub - tr * 0.65;
      const botStop = restHub + tr * 0.35;
      ctx.save();
      ctx.strokeStyle = m.over.travel || m.over.lift ? COL.over : '#94a3b8';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(bx + 4, topStop);
      ctx.lineTo(bx, topStop);
      ctx.lineTo(bx, botStop);
      ctx.lineTo(bx + 4, botStop);
      ctx.stroke();
      ctx.fillStyle = bottomed ? COL.bad : COL.hl;
      ctx.beginPath();
      ctx.arc(bx, hubY, 3, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    };
    drawCorner('R', xR, hRy, bodyR);
    drawCorner('F', xF, hFy, bodyF);

    const drawWheel = (key, x, hubY) => {
      const isFront = key === 'F';
      const missingTyre = m.missing.has('tires');
      const missingAxle = m.missing.has('axle') || m.missing.has(isFront ? 'frontAxle' : 'rearAxle');
      // Contact patch: width = effective grip, colour by how much grip.
      if (!live?.air && !missingTyre) {
        const pw = clamp(R * 1.5 * m.grip, 6, R * 2.4);
        const gc = m.grip >= 1 ? COL.ok : m.grip >= 0.7 ? '#facc15' : COL.bad;
        ctx.save();
        ctx.fillStyle = gc;
        ctx.shadowColor = gc;
        ctx.shadowBlur = 10;
        ctx.fillRect(x - pw / 2, groundY - 2, pw, 5);
        ctx.restore();
      }
      ctx.save();
      ctx.translate(x, hubY);
      ctx.fillStyle = COL.tyre;
      ctx.strokeStyle = missingTyre ? COL.bad : '#2b2b2b';
      ctx.lineWidth = 3;
      if (missingTyre) ctx.setLineDash([5, 5]);
      ctx.beginPath();
      ctx.arc(0, 0, R, 0, Math.PI * 2);
      if (!missingTyre) ctx.fill();
      ctx.stroke();
      ctx.setLineDash([]);
      // Tread blocks rotate with the wheel.
      if (!missingTyre) {
        ctx.strokeStyle = '#333';
        ctx.lineWidth = 4;
        for (let i = 0; i < 12; i++) {
          const a = this.wheelAngle + (i * Math.PI) / 6;
          ctx.beginPath();
          ctx.moveTo(Math.cos(a) * (R - 6), Math.sin(a) * (R - 6));
          ctx.lineTo(Math.cos(a) * R, Math.sin(a) * R);
          ctx.stroke();
        }
      }
      // Brake: disc (or drum) sized by its factor; glows when braking.
      const bf = isFront ? (m.spec.frontBrakeFactor ?? 1) : (m.spec.rearBrakeFactor ?? 1);
      const brakePart = m.build.parts?.[isFront ? 'frontBrakes' : 'rearBrakes']?.partId || '';
      const drum = /drum/.test(brakePart);
      const br = R * (0.3 + 0.2 * clamp(bf, 0, 1.5));
      const heat = live ? clamp(live.brake * (0.4 + bf * 0.6), 0, 1) : 0;
      ctx.fillStyle = heat > 0 ? `rgb(${Math.round(lerp(90, 255, heat))}, ${Math.round(lerp(96, 70, heat))}, 60)` : drum ? '#555b66' : '#6f7785';
      ctx.beginPath();
      ctx.arc(0, 0, br, 0, Math.PI * 2);
      ctx.fill();
      if (!drum) {
        ctx.fillStyle = (isFront ? m.over.frontBrake : m.over.rearBrake) ? COL.over : '#e11d48';
        ctx.fillRect(-br * 0.35, -br - 4, br * 0.7, 8 + br * 0.25);
      }
      ctx.fillStyle = COL.rim;
      ctx.beginPath();
      ctx.arc(0, 0, R * 0.22, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      if (missingAxle) label(ctx, 'NO AXLE', x, hubY, { align: 'center', color: COL.bad, bold: true, bg: 'rgba(0,0,0,0.6)' });
      if (this.hl.has('tires') || (isFront && this.hl.has('steer'))) glowOutline(ctx, () => { ctx.beginPath(); ctx.arc(x, hubY, R + 3, 0, Math.PI * 2); });
      if (this.hl.has(isFront ? 'brakeF' : 'brakeR')) glowOutline(ctx, () => { ctx.beginPath(); ctx.arc(x, hubY, br + 3, 0, Math.PI * 2); });
      if (this.hl.has(isFront ? 'hubF' : 'hubR')) glowOutline(ctx, () => { ctx.beginPath(); ctx.arc(x, hubY, R * 0.3, 0, Math.PI * 2); });
    };
    drawWheel('R', xR, hRy);
    drawWheel('F', xF, hFy);
    ctx.restore();
    if (airPitch) {
      label(ctx, `pitch ${airPitch > 0 ? '+' : ''}${(airPitch * 180 / Math.PI).toFixed(0)}°`, cgX, cgY - bodyH * 0.62 - 26, { align: 'center', color: '#7dd3fc', bold: true, bg: 'rgba(0,0,0,0.45)' });
    }

    // Mass at the centre of gravity (gravity stays vertical).
    const mass = m.spec.mass ?? 1;
    ctx.save();
    ctx.strokeStyle = m.over.mass ? COL.over : '#e2e8f0';
    ctx.lineWidth = 2;
    arrow(ctx, cgX, cgY, cgX, cgY + 16 + mass * 22, 7);
    ctx.fillStyle = '#e2e8f0';
    ctx.beginPath();
    ctx.arc(cgX, cgY, 7, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#0f172a';
    ctx.beginPath();
    ctx.moveTo(cgX, cgY);
    ctx.arc(cgX, cgY, 7, 0, Math.PI / 2);
    ctx.lineTo(cgX, cgY);
    ctx.arc(cgX, cgY, 7, Math.PI, Math.PI * 1.5);
    ctx.fill();
    ctx.restore();
    label(ctx, `${Math.round(mass * 4600).toLocaleString()} lb`, cgX + 12, cgY + 12, { color: m.over.mass ? COL.over : COL.text, bold: true });

    if (m.fx) this.drawSideEffects(ctx, m, { groundY, xF, xR, bodyF, bodyR, bodyAt, bodyH, R, x0, Lb, cx, art, u });

    // Ride height dimension and callouts.
    const dimX = x0 - 40;
    const bottomY = bodyR;
    ctx.save();
    ctx.strokeStyle = m.over.lift ? COL.over : COL.hl;
    ctx.lineWidth = 1.5;
    arrow(ctx, dimX, groundY, dimX, bottomY + 2, 5);
    arrow(ctx, dimX, bottomY + 2, dimX, groundY, 5);
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(dimX - 8, bottomY);
    ctx.lineTo(x0, bottomY);
    ctx.stroke();
    ctx.restore();
    label(ctx, `Lift ${m.lift.toFixed(2)}`, dimX - 8, (groundY + bottomY) / 2 - 8, { align: 'right', color: m.over.lift ? COL.over : COL.hl, bold: true });
    label(ctx, `clears ${m.P.bellyClearance(m.lift).toFixed(2)} wu`, dimX - 8, (groundY + bottomY) / 2 + 8, { align: 'right', color: COL.muted });

    const tyreText = m.size ? `${m.size}" tyres` : 'NO TYRES';
    label(ctx, `${tyreText} · grip ${m.grip.toFixed(2)} on ${m.surf.toLowerCase()}`, W - 12, groundY + 16, { align: 'right', color: m.size ? (m.grip >= 1 ? COL.ok : '#facc15') : COL.bad });
    label(ctx, `travel ${m.travel >= 0 ? '+' : ''}${m.travel.toFixed(0)} · safe landing ${m.safeLanding.toFixed(0)} wu/s · bottom-out ${(m.capacity / m.P.GRAVITY).toFixed(1)} g`, 12, groundY + 32, { color: m.over.travel || m.over.lift ? COL.over : COL.muted });
    label(ctx, `brakes F ${(m.spec.frontBrakeFactor ?? 1).toFixed(2)} / R ${(m.spec.rearBrakeFactor ?? 1).toFixed(2)}`, 12, 18, { color: m.over.frontBrake || m.over.rearBrake ? COL.over : '#fb7185' });

    if (bottomed) label(ctx, 'BOTTOM OUT', cx, 22, { align: 'center', color: COL.bad, bold: true, size: 18 });
    else if (live?.air) label(ctx, 'AIRBORNE · wheels at full droop', cx, 22, { align: 'center', color: '#7dd3fc', bold: true, size: 16 });
    else if (live?.drift) label(ctx, 'DRIFT', cx, 22, { align: 'center', color: '#fbbf24', bold: true, size: 16 });
  }

  /** Side-view event effects from `m.fx` (all ages in scenario seconds). */
  drawSideEffects(ctx, m, g) {
    const fx = m.fx;
    const live = this.live;
    const { groundY, xF, xR, bodyF, bodyR, bodyAt, bodyH, R, x0, Lb, cx, art, u } = g;
    const roofY = Math.min(bodyF, bodyR) - bodyH;
    ctx.save();

    // Bump stop: a burst at the spring's top mount and an expanding ring, per axle.
    for (const b of fx.bumps) {
      const x = b.axle === 'F' ? xF : xR;
      const bodyY = b.axle === 'F' ? bodyF : bodyR;
      const my = bodyY + (art.hubY - art.arch[1] + 8 - art.sill) * u;
      const k = b.age / 0.7;
      ctx.globalAlpha = 1 - k;
      ctx.strokeStyle = COL.bad;
      ctx.lineWidth = 3 * (1 - k) + 1;
      ctx.beginPath();
      ctx.arc(x, my, 8 + k * 46, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = '#ffd1d1';
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2;
        const r = 6 + k * 26;
        ctx.fillRect(x + Math.cos(a) * r - 1.5, my + Math.sin(a) * r - 1.5, 3, 3);
      }
      if (b.age < 0.45) label(ctx, `BUMP STOP ${Math.round(b.over * 100)}%`, x, groundY + 14, { align: 'center', color: COL.bad, bold: true, bg: 'rgba(0,0,0,0.7)' });
    }

    // Belly scrape: sparks sprayed back from the belly.
    for (const s of fx.scrapes) {
      const k = s.age / 0.5;
      for (let i = 0; i < 6; i++) {
        const r1 = rand(s.seed * 7 + i);
        const r2 = rand(s.seed * 13 + i * 3);
        const sx = lerp(xR + R, xF - R, r1);
        const sy = bodyAt(sx) + 3;
        const vx = -(80 + r2 * 160);
        const vy = -(20 + r1 * 60);
        const px = sx + vx * s.age;
        const py = sy + vy * s.age + 300 * s.age * s.age;
        ctx.globalAlpha = 1 - k;
        ctx.strokeStyle = r2 > 0.5 ? '#fde68a' : '#fb923c';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.lineTo(px - vx * 0.03, py - (vy + 600 * s.age) * 0.03);
        ctx.stroke();
      }
    }

    // Drift smoke off the rear tyre.
    for (const s of fx.smoke) {
      const k = s.age;
      const r = 6 + k * 26;
      ctx.globalAlpha = 0.4 * (1 - k);
      ctx.fillStyle = '#cbd5e1';
      ctx.beginPath();
      ctx.arc(xR - R * 0.3 - k * (60 + rand(s.seed) * 40), groundY - 6 - k * (14 + rand(s.seed + 1) * 18), r, 0, Math.PI * 2);
      ctx.fill();
    }

    // Landing: dust at both contact patches, and the impact vs the safe landing speed.
    for (const l of fx.landings) {
      const k = l.age / 1.8;
      const hard = l.impact > m.safeLanding;
      ctx.globalAlpha = Math.max(0, 1 - l.age / 0.8) * 0.8;
      ctx.strokeStyle = hard ? COL.bad : '#e2c9a0';
      ctx.lineWidth = 2;
      for (const x of [xR, xF]) {
        ctx.beginPath();
        ctx.ellipse(x, groundY, R * 0.6 + l.age * 110, 4 + l.age * 10, 0, Math.PI, 0);
        ctx.stroke();
      }
      ctx.globalAlpha = Math.min(1, (1 - k) * 2);
      label(ctx, `LANDED ${l.impact.toFixed(0)} wu/s · safe ${m.safeLanding.toFixed(0)} · ${l.airTime.toFixed(2)} s air`, cx, Math.max(14, roofY - 14 - l.age * 8), {
        align: 'center', bold: true, color: hard ? COL.bad : COL.ok, bg: 'rgba(0,0,0,0.6)',
      });
    }

    // Wall / boulder / flank hits: a burst at the front bumper.
    for (const h of fx.impacts) {
      if (!['wall', 'boulder', 'flank', 'vehicle', 'scenery'].includes(h.cause) || h.age > 0.6) continue;
      const k = h.age / 0.6;
      const bx = x0 + Lb;
      const by = bodyF - bodyH * 0.35;
      ctx.globalAlpha = 1 - k;
      ctx.strokeStyle = '#fbbf24';
      ctx.lineWidth = 3;
      for (let i = 0; i < 7; i++) {
        const a = -Math.PI / 2 + (i / 6 - 0.5) * Math.PI * 0.9;
        ctx.beginPath();
        ctx.moveTo(bx + Math.cos(a) * (6 + k * 10), by + Math.sin(a) * (6 + k * 10));
        ctx.lineTo(bx + Math.cos(a) * (16 + k * 34), by + Math.sin(a) * (16 + k * 34));
        ctx.stroke();
      }
    }

    // Damage popups, merged per cause when hits come in a burst.
    const popups = [];
    for (const h of [...fx.impacts].sort((a, b) => b.age - a.age)) {
      const same = popups.find((p) => p.cause === h.cause && Math.abs(p.age - h.age) < 0.3);
      if (same) same.amount += h.amount;
      else popups.push({ ...h });
    }
    popups.sort((a, b) => a.age - b.age).slice(0, 4).forEach((p, i) => {
      ctx.globalAlpha = clamp((1.8 - p.age) / 0.6, 0, 1);
      label(ctx, `−${p.amount < 0.1 ? p.amount.toFixed(3) : p.amount.toFixed(2)} ${causeLabel(p.cause).toLowerCase()}`, cx + 90, Math.max(14, roofY - 36 - i * 18 - p.age * 14), {
        bold: true, color: '#fca5a5', bg: 'rgba(60,0,0,0.6)',
      });
    });
    ctx.restore();

    // Compression gauge per axle, as a share of the bump stop (top line = bottom-out), with a 0.5 s peak tick.
    for (const axle of ['F', 'R']) {
      const x = axle === 'F' ? xF + R + 8 : xR - R - 14;
      const h = R * 1.6;
      const y1 = groundY - 4;
      const now = fx.comp[axle];
      const peak = fx.comp[`peak${axle}`];
      const scale = h / 1.25;
      ctx.fillStyle = 'rgba(0,0,0,0.55)';
      ctx.fillRect(x - 1, y1 - h - 1, 8, h + 2);
      ctx.fillStyle = now >= 1 ? COL.bad : now > 0.7 ? '#facc15' : COL.ok;
      ctx.fillRect(x, y1 - Math.min(h, now * scale), 6, Math.min(h, now * scale));
      ctx.fillStyle = COL.bad;
      ctx.fillRect(x - 3, y1 - scale - 1, 12, 2);
      if (peak > 0.02) {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(x - 1, y1 - Math.min(h, peak * scale), 8, 2);
      }
      label(ctx, `${Math.round(now * 100)}%`, x + 3, y1 - h - 10, { align: 'center', size: 11, color: now >= 1 ? COL.bad : COL.muted });
    }

    // Integrity bar (flashes on a hit) and the wear running right now.
    const integ = clamp(live.integ ?? 100, 0, 100);
    const bx = 12;
    const by = 32;
    const flash = fx.lastHitAge < 0.25;
    ctx.fillStyle = 'rgba(255,255,255,0.08)';
    ctx.fillRect(bx, by, 130, 7);
    ctx.fillStyle = flash ? '#ffffff' : integ > 60 ? COL.ok : integ > 30 ? '#facc15' : COL.bad;
    ctx.fillRect(bx, by, 130 * integ / 100, 7);
    label(ctx, `integrity ${integ.toFixed(1)}`, bx + 138, by + 4, { color: flash ? '#fca5a5' : COL.muted, size: 12 });
    const wear = Object.entries(fx.wear).filter(([, v]) => v > 0.0005).sort((a, b) => b[1] - a[1]);
    if (wear.length) {
      label(ctx, `wearing: ${wear.slice(0, 3).map(([c, v]) => `${causeLabel(c).toLowerCase()} −${v.toFixed(3)}/s`).join(' · ')}`, bx, by + 18, { color: '#fca5a5', size: 12 });
    }
  }

  /**
   * Top-view effects from `m.fx`: per-wheel load from the measured g (a display estimate, not a
   * physics quantity), CG shift, a g-meter with its trail, slip angle, bump stops, landings, smoke.
   */
  drawTopEffects(ctx, m, g) {
    const fx = m.fx;
    const live = this.live;
    const { W, H, cx, cy, xF, xR, yL, yRt, R, tyreW } = g;
    const wheels = [
      { x: xF, y: yL, axle: 'F', left: true }, { x: xF, y: yRt, axle: 'F', left: false },
      { x: xR, y: yL, axle: 'R', left: true }, { x: xR, y: yRt, axle: 'R', left: false },
    ];
    ctx.save();

    // Drift smoke trails off the rear tyres (the car faces +x, so behind is -x).
    for (const s of fx.smoke) {
      const k = s.age;
      ctx.globalAlpha = 0.35 * (1 - k);
      ctx.fillStyle = '#cbd5e1';
      for (const y of [yL, yRt]) {
        ctx.beginPath();
        ctx.arc(xR - R - k * (90 + rand(s.seed) * 50), y + (rand(s.seed + (y === yL ? 3 : 5)) - 0.5) * 30 * k, 6 + k * 22, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Load per wheel: front/rear from longitudinal g, left/right from lateral g.
    if (!live.air) {
      const front = clamp(0.5 - fx.gLong * 0.18, 0.1, 0.9);
      const leftShare = clamp(0.5 + fx.gLat * 0.2, 0.1, 0.9);
      for (const w of wheels) {
        const load = 4 * (w.axle === 'F' ? front : 1 - front) * (w.left ? leftShare : 1 - leftShare);
        const heavy = clamp((load - 1) / 0.6, 0, 1);
        ctx.globalAlpha = 0.85;
        ctx.strokeStyle = `rgb(${Math.round(lerp(74, 244, heavy))}, ${Math.round(lerp(222, 63, heavy))}, ${Math.round(lerp(128, 94, heavy))})`;
        ctx.lineWidth = 1 + load * 2.5;
        ctx.beginPath();
        ctx.ellipse(w.x, w.y, R * 0.95 + 4, tyreW / 2 + 4 + load * 5, 0, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
      label(ctx, `load F ${Math.round(front * 100)}% · L ${Math.round(leftShare * 100)}%`, xR - R - 40, yL - 30, { color: COL.muted, size: 12 });
    } else {
      ctx.globalAlpha = 1;
      label(ctx, 'AIRBORNE · no tyre load', xR - R - 40, yL - 30, { color: '#38bdf8', size: 12, bold: true });
    }

    // CG shifts toward the loaded corner.
    const cgX = cx - fx.gLong * 30;
    const cgY = cy - fx.gLat * 30;
    ctx.globalAlpha = 1;
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cgX, cgY);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(cgX, cgY, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(cgX - 5, cgY - 1, 10, 2);
    ctx.fillRect(cgX - 1, cgY - 5, 2, 10);

    // Slip: heading vs where the car is really going.
    if (Math.abs(fx.slip) > (3 * Math.PI) / 180) {
      const L = 80;
      const sx = xF + R + 40;
      ctx.lineWidth = 2;
      ctx.strokeStyle = 'rgba(255,255,255,0.5)';
      ctx.beginPath();
      ctx.moveTo(sx, cy);
      ctx.lineTo(sx + L, cy);
      ctx.stroke();
      const ex = sx + Math.cos(fx.slip) * L;
      const ey = cy + Math.sin(fx.slip) * L;
      ctx.strokeStyle = '#22d3ee';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(sx, cy);
      ctx.lineTo(ex, ey);
      ctx.stroke();
      const a = fx.slip;
      ctx.fillStyle = '#22d3ee';
      ctx.beginPath();
      ctx.moveTo(ex, ey);
      ctx.lineTo(ex - Math.cos(a - 0.4) * 10, ey - Math.sin(a - 0.4) * 10);
      ctx.lineTo(ex - Math.cos(a + 0.4) * 10, ey - Math.sin(a + 0.4) * 10);
      ctx.fill();
      label(ctx, `slip ${Math.abs(fx.slip * 180 / Math.PI).toFixed(0)}°`, ex + 6, ey + (fx.slip > 0 ? 14 : -10), { color: '#22d3ee', bold: true, size: 12 });
    }

    // Bump stop: the axle flashes red.
    for (const b of fx.bumps) {
      const x = b.axle === 'F' ? xF : xR;
      const k = b.age / 0.7;
      ctx.globalAlpha = 1 - k;
      ctx.strokeStyle = COL.bad;
      ctx.lineWidth = 10;
      ctx.beginPath();
      ctx.moveTo(x, yL);
      ctx.lineTo(x, yRt);
      ctx.stroke();
      if (b.age < 0.45) label(ctx, 'BUMP STOP', x, cy - 4 - k * 16, { align: 'center', color: COL.bad, bold: true, bg: 'rgba(0,0,0,0.6)' });
    }

    // Landing: rings out from every tyre.
    for (const l of fx.landings) {
      if (l.age > 0.8) continue;
      const k = l.age / 0.8;
      ctx.globalAlpha = 0.8 * (1 - k);
      ctx.strokeStyle = l.impact > m.safeLanding ? COL.bad : '#e2c9a0';
      ctx.lineWidth = 2;
      for (const w of wheels) {
        ctx.beginPath();
        ctx.ellipse(w.x, w.y, R + k * 50, tyreW + k * 30, 0, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
    ctx.restore();

    // G-meter in the car's frame: right = speeding up, down = turning right.
    const gx = W - 52;
    const gy = H - 70;
    const gr = 34;
    const scale = gr / 1.5;
    ctx.save();
    ctx.fillStyle = 'rgba(0,0,0,0.35)';
    ctx.beginPath();
    ctx.arc(gx, gy, gr, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.25)';
    ctx.lineWidth = 1;
    for (const r of [1 / 1.5, 1]) {
      ctx.beginPath();
      ctx.arc(gx, gy, gr * r, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.moveTo(gx - gr, gy);
    ctx.lineTo(gx + gr, gy);
    ctx.moveTo(gx, gy - gr);
    ctx.lineTo(gx, gy + gr);
    ctx.stroke();
    for (const p of fx.gTrail) {
      ctx.globalAlpha = 0.6 * (1 - p.age);
      ctx.fillStyle = '#fbbf24';
      ctx.beginPath();
      ctx.arc(gx + clamp(p.long, -1.5, 1.5) * scale, gy + clamp(p.lat, -1.5, 1.5) * scale, 2, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    ctx.fillStyle = live.air ? '#38bdf8' : '#fbbf24';
    ctx.beginPath();
    ctx.arc(gx + clamp(fx.gLong, -1.5, 1.5) * scale, gy + clamp(fx.gLat, -1.5, 1.5) * scale, 4.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    label(ctx, live.air ? 'g · airborne' : `${Math.hypot(fx.gLong, fx.gLat).toFixed(2)} g`, gx, gy - gr - 10, { align: 'center', size: 12, color: '#fbbf24' });
  }

  // -----------------------------------------------------------------------------------------
  drawTop(m, t) {
    const { ctx, W, H } = fitCanvas(this.top, 760, 290);
    ctx.clearRect(0, 0, W, H);
    const live = this.live;
    const cx = W / 2 - 30;
    const cy = H / 2 - 6;
    const wb = WHEELBASE[m.body] || 300;
    const xF = cx + wb / 2;
    const xR = cx - wb / 2;
    const track = 150;
    const yL = cy - track / 2;
    const yRt = cy + track / 2;
    const R = m.size ? 30 + (m.size - 28) * 1.6 : 30;
    const tyreW = m.size ? 16 + (m.size - 28) * 1.1 : 16;

    // Body outline (off), dashed.
    ctx.save();
    ctx.strokeStyle = m.color;
    ctx.globalAlpha = 0.35;
    ctx.setLineDash([6, 6]);
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(xR - R - 46, yL - 22, wb + 2 * R + 102, track + 44, 18);
    ctx.stroke();
    ctx.restore();
    // Frame rails.
    ctx.fillStyle = '#334155';
    ctx.fillRect(xR - R - 30, cy - 34, wb + 2 * R + 70, 8);
    ctx.fillRect(xR - R - 30, cy + 26, wb + 2 * R + 70, 8);
    for (let i = 0; i < 5; i++) ctx.fillRect(xR - R - 20 + i * ((wb + 2 * R + 40) / 4), cy - 30, 6, 60);

    // Driveline: engine, transmission, transfer case, shafts, diffs.
    const mode = m.spec.drivetrainMode || 'AWD';
    const toFront = mode !== 'RWD';
    const toRear = mode !== 'FWD';
    const ew = 34 + 30 * clamp(m.powerN, 0.4, 2.2);
    const eh = 40 + 14 * clamp(m.torqueN, 0.4, 2.2);
    const ex = xF - 40 - ew;
    const tx = ex - 46;
    const flowSpeed = 40 + 90 * clamp(m.torqueN, 0.3, 2.5);
    const shaftW = 3 + 3 * clamp(m.torqueN, 0.4, 2);
    const noDrive = m.missing.has('drivetrain') || m.missing.has('transmission') || m.missing.has('engine');
    const shaft = (x1, y1, x2, y2, key) => {
      ctx.save();
      ctx.strokeStyle = '#475569';
      ctx.lineWidth = shaftW + 2;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
      if (!noDrive) {
        ctx.strokeStyle = m.over.torque ? COL.over : '#fbbf24';
        ctx.lineWidth = shaftW - 1;
        ctx.setLineDash([8, 10]);
        ctx.lineDashOffset = -((t * flowSpeed) % 18);
        ctx.stroke();
      }
      ctx.restore();
      if (this.hl.has(key)) glowOutline(ctx, () => { ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); });
    };
    const diff = (x, y, locked) => {
      ctx.fillStyle = '#64748b';
      ctx.beginPath();
      ctx.arc(x, y, 12, 0, Math.PI * 2);
      ctx.fill();
      if (locked) label(ctx, 'LOCKED', x, y + 22, { align: 'center', color: '#fbbf24', size: 12, bold: true });
      if (this.hl.has('diffs')) glowOutline(ctx, () => { ctx.beginPath(); ctx.arc(x, y, 15, 0, Math.PI * 2); });
    };
    const locked = m.installed.has('opt_lockers');

    // Axles (beam vs independent halves).
    const axle = (x, key, slot) => {
      const partId = m.build.parts?.[slot]?.partId || m.build.parts?.axle?.partId || '';
      if (!partId) {
        ctx.save();
        ctx.strokeStyle = COL.bad;
        ctx.setLineDash([5, 5]);
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(x, yL);
        ctx.lineTo(x, yRt);
        ctx.stroke();
        ctx.restore();
        label(ctx, 'NO AXLE', x, cy, { align: 'center', color: COL.bad, bold: true, bg: 'rgba(0,0,0,0.6)' });
        return;
      }
      const independent = /independent/.test(partId);
      const heavy = /heavy/.test(partId);
      ctx.save();
      ctx.strokeStyle = independent ? '#94a3b8' : '#64748b';
      ctx.lineWidth = heavy ? 11 : independent ? 4 : 7;
      ctx.beginPath();
      ctx.moveTo(x, yL + 8);
      ctx.lineTo(x, yRt - 8);
      ctx.stroke();
      if (independent) {
        ctx.fillStyle = '#cbd5e1';
        for (const yy of [yL + 18, cy - 16, cy + 16, yRt - 18]) {
          ctx.beginPath();
          ctx.arc(x, yy, 4, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.restore();
      if (this.hl.has(key)) glowOutline(ctx, () => { ctx.beginPath(); ctx.rect(x - 9, yL + 6, 18, track - 12); });
      label(ctx, independent ? 'IFS' : heavy ? 'heavy beam' : 'solid beam', x, yRt + 30, { align: 'center', color: COL.muted, size: 12 });
    };
    axle(xF, 'axleF', 'axle');
    axle(xR, 'axleR', 'axle');

    // Shafts from the gearbox to the driven axles.
    const tcX = tx - 30;
    if (toFront && toRear) {
      shaft(tx, cy, tcX, cy, 'shafts');
      shaft(tcX, cy - 4, xF, cy - 4, 'shafts');
      shaft(tcX, cy + 4, xR, cy + 4, 'shafts');
    } else if (toFront) {
      shaft(ex, cy, xF, cy, 'shafts');
    } else {
      shaft(tx, cy, xR, cy, 'shafts');
    }
    if (toFront) diff(xF, cy, locked);
    if (toRear) diff(xR, cy, locked);
    if (toFront && toRear) {
      ctx.fillStyle = '#52525b';
      ctx.fillRect(tcX - 12, cy - 14, 24, 28);
      label(ctx, mode === 'AWD' ? 'centre diff' : 'transfer case', tcX, cy - 24, { align: 'center', color: COL.muted, size: 12 });
    }

    // Transmission.
    if (!m.missing.has('transmission')) {
      ctx.fillStyle = '#3f3f46';
      ctx.strokeStyle = '#a1a1aa';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(tx, cy - 16, 46, 32, 4);
      ctx.fill();
      ctx.stroke();
      const tlabel = `${m.spec.transmissionMode === 'MANUAL' ? 'MAN' : 'AUTO'} ${m.spec.maxGears}`;
      label(ctx, tlabel, tx + 23, cy, { align: 'center', size: 12, bold: true });
      if (live) label(ctx, `gear ${live.gear}`, tx + 23, cy + 26, { align: 'center', size: 12, color: '#fbbf24' });
    } else {
      label(ctx, 'NO GEARBOX', tx + 23, cy, { align: 'center', color: COL.bad, bold: true });
    }
    if (this.hl.has('trans')) glowOutline(ctx, () => { ctx.beginPath(); ctx.roundRect(tx - 3, cy - 19, 52, 38, 5); });

    // Engine.
    if (!m.missing.has('engine')) {
      const rpm = live ? clamp(live.rpm, 0, 1.2) : 0.5;
      const pulse = 0.65 + 0.35 * Math.sin(t * (6 + rpm * 30));
      const glow = ctx.createRadialGradient(ex + ew / 2, cy, 4, ex + ew / 2, cy, ew);
      glow.addColorStop(0, `rgba(255, 140, 40, ${clamp(0.25 + m.powerN * 0.35, 0.2, 0.95) * pulse})`);
      glow.addColorStop(1, 'rgba(255, 140, 40, 0)');
      ctx.fillStyle = glow;
      ctx.fillRect(ex - ew / 2, cy - eh, ew * 2, eh * 2);
      ctx.fillStyle = '#4b3a2a';
      ctx.strokeStyle = m.over.power || m.over.torque ? COL.over : '#ff9a3c';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(ex, cy - eh / 2, ew, eh, 5);
      ctx.fill();
      ctx.stroke();
      const name = this.mods.parts.PARTS_CATALOG[m.build.parts.engine.partId]?.name || 'engine';
      label(ctx, name, ex + ew / 2, cy - eh / 2 - 10, { align: 'center', size: 12, color: '#ffb36b' });
    }
    if (this.hl.has('engine')) glowOutline(ctx, () => { ctx.beginPath(); ctx.roundRect(ex - 4, cy - eh / 2 - 4, ew + 8, eh + 8, 6); });

    // Wheels: width by tyre size, inner stripe by grip; fronts steer through the lock.
    const steerA = live ? (live.steer || 0) * (m.lockDeg * Math.PI / 180) : (this.animate ? Math.sin(t * 0.9) * (m.lockDeg * Math.PI / 180) : 0);
    const wheel = (x, y, steer, isFront) => {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(steer);
      const L = R * 1.8;
      if (m.missing.has('tires')) {
        ctx.strokeStyle = COL.bad;
        ctx.setLineDash([5, 5]);
        ctx.lineWidth = 2;
        ctx.strokeRect(-L / 2, -tyreW / 2, L, tyreW);
      } else {
        ctx.fillStyle = COL.tyre;
        ctx.fillRect(-L / 2, -tyreW / 2, L, tyreW);
        const gc = m.grip >= 1 ? COL.ok : m.grip >= 0.7 ? '#facc15' : COL.bad;
        ctx.fillStyle = gc;
        ctx.globalAlpha = 0.85;
        const pw = clamp(L * 0.55 * m.grip, 6, L);
        ctx.fillRect(-pw / 2, -tyreW / 2 + 2, pw, tyreW - 4);
        ctx.globalAlpha = 1;
      }
      // Brake rotor on the inboard side.
      const bf = isFront ? (m.spec.frontBrakeFactor ?? 1) : (m.spec.rearBrakeFactor ?? 1);
      const heat = live ? clamp(live.brake * (0.4 + bf * 0.6), 0, 1) : 0;
      const rl = R * (0.6 + 0.6 * clamp(bf, 0, 1.5));
      ctx.fillStyle = heat > 0 ? `rgb(${Math.round(lerp(120, 255, heat))}, 80, 60)` : '#e11d48';
      const inboard = y < cy ? 1 : -1;
      ctx.fillRect(-rl / 2, inboard * (tyreW / 2 + 1) - (inboard < 0 ? 5 : 0), rl, 5);
      ctx.restore();
      if (this.hl.has('tires') || (isFront && this.hl.has('steer'))) glowOutline(ctx, () => { ctx.beginPath(); ctx.rect(x - R * 0.95, y - tyreW / 2 - 3, R * 1.9, tyreW + 6); });
      if (this.hl.has(isFront ? 'brakeF' : 'brakeR')) glowOutline(ctx, () => { ctx.beginPath(); ctx.rect(x - rl / 2 - 2, y - tyreW / 2 - 8, rl + 4, tyreW + 16); });
      // Coil-over at the corner, size by travel.
      const coil = 6 + clamp(m.travel + 12, 0, 32) * 0.35 + m.lift * 4;
      ctx.save();
      ctx.strokeStyle = (m.missing.has('suspension') || (isFront ? m.missing.has('frontSuspension') : m.missing.has('rearSuspension'))) ? COL.bad : '#cbd5e1';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(x + (isFront ? -R - 6 : R + 6), y + (y < cy ? tyreW : -tyreW), coil, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
      if (this.hl.has(isFront ? 'springF' : 'springR')) glowOutline(ctx, () => { ctx.beginPath(); ctx.arc(x + (isFront ? -R - 6 : R + 6), y + (y < cy ? tyreW : -tyreW), coil + 3, 0, Math.PI * 2); });
    };
    wheel(xR, yL, 0, false);
    wheel(xR, yRt, 0, false);
    wheel(xF, yL, steerA, true);
    wheel(xF, yRt, steerA, true);

    if (m.fx) this.drawTopEffects(ctx, m, { W, H, cx, cy, xF, xR, yL, yRt, R, tyreW });

    // Steering lock arc.
    const lock = (m.lockDeg * Math.PI) / 180;
    ctx.save();
    ctx.strokeStyle = m.over.handling ? COL.over : '#38bdf8';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.arc(xF, cy, track / 2 + R + 20, -lock, lock);
    ctx.stroke();
    ctx.restore();
    if (m.missing.has('steering')) label(ctx, 'NO STEERING', xF + R + 30, cy, { color: COL.bad, bold: true });
    else label(ctx, `steering lock ±${m.lockDeg.toFixed(0)}° · handling ${(m.stats.handlingNorm ?? 0).toFixed(2)}`, W - 12, 18, { align: 'right', color: m.over.handling ? COL.over : '#38bdf8' });
    if (this.hl.has('steer')) glowOutline(ctx, () => { ctx.beginPath(); ctx.arc(xF, cy, track / 2 + R + 20, -lock, lock); });

    // Mode + driveline labels.
    label(ctx, `${mode}${noDrive ? ' · NO DRIVE' : ''} · shaft flow = torque`, 12, 18, { color: noDrive ? COL.bad : '#fbbf24', bold: true });
    label(ctx, `tyres ${m.size ? `${m.size}"` : 'missing'} · patch = grip ${m.grip.toFixed(2)} on ${m.surf.toLowerCase()}`, 12, 38, { color: COL.muted });

    // Options as badges.
    const opts = this.mods.parts.getInstalledPartsForSlot(m.build, 'options');
    let bx = 12;
    const by = H - 16;
    if (opts.length) label(ctx, 'options:', bx, by, { color: COL.muted });
    bx += 62;
    for (const o of opts) {
      const name = this.mods.parts.PARTS_CATALOG[o.partId]?.name || o.partId;
      ctx.font = '13px system-ui, sans-serif';
      const w = ctx.measureText(name).width + 14;
      ctx.fillStyle = '#1e3a5f';
      ctx.beginPath();
      ctx.roundRect(bx, by - 10, w, 20, 10);
      ctx.fill();
      if (this.hl.size && (OPTION_ELEMENTS[o.partId] || []).some((e) => this.hl.has(e))) {
        glowOutline(ctx, () => { ctx.beginPath(); ctx.roundRect(bx, by - 10, w, 20, 10); });
      }
      label(ctx, name, bx + 7, by);
      bx += w + 6;
    }
  }
}
