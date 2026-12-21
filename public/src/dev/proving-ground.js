// Proving Ground: the calibrated physics test map (isomorphic, data and pure functions only).
//
// Everything about the map's geometry lives here once: the generator stamps PNGs from these
// recipes, the geometry test checks the PNGs against them, and the sector manifest and the
// physics lab read lane positions from them. Change a recipe -> bump PROVING_GROUND_VERSION,
// regenerate (node tools/generate-proving-ground.mjs) and re-record the lab baseline.
//
// Layout (world units; x east, y south; 1 wu = 1 px):
//   - An outer clockwise lap (A straight, B hairpins, C groove-or-mounds, F rough, G jumps-or-
//     bypass, H surfaces, I fast bend). Built from lines and arcs, sampled into dense control
//     points so the runtime spline follows the intended radii.
//   - 22 walled test lanes (L01-L22) in the middle, 2240 long, 60 wide, reached by teleport only.
//   - A row of pads along the bottom of the interior (P04 arcs, X02, X03, X04).
//
// This map is deliberately NOT in MAPS: settlement, leaderboards, cups and online rooms resolve
// maps through MAPS only, so they cannot see it.

import { buildBranchSpline, buildTrackSpline, SURFACE_TYPES as S, WALL_HEIGHT } from '../track-data.js';

export const PROVING_GROUND_ID = 'proving-ground';
export const PROVING_GROUND_VERSION = 1;
export const PG_SIZE = 3072;
export const PG_MAX_HEIGHT = 96;
export const PG_BASE = 24; // ground level; leaves room for dips, drops and climbs
export const PG_NOISE_SEED = 0x5eed01;

// --- small math helpers -------------------------------------------------------------------

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const smooth01 = (u) => { const t = clamp(u, 0, 1); return t * t * (3 - 2 * t); };
const TAU = Math.PI * 2;

/**
 * Piecewise-linear grade profile. segs = [[length, grade], ...]. With fillet > 0 every change of
 * grade is replaced by a constant-curvature blend of that length (centred on the break), so the
 * profile has the same grades and plateau heights but no kink.
 */
export function gradeProfile(segs, fillet = 0) {
  const knots = [{ u: 0, h: 0, g: segs.length ? segs[0][1] : 0 }];
  let u = 0;
  let h = 0;
  for (const [len, g] of segs) {
    u += len;
    h += len * g;
    knots.push({ u, h, g });
  }
  const end = u;
  return (x) => {
    if (x <= 0) return 0;
    if (x >= end) return h;
    // Base piecewise-linear height.
    let i = 0;
    while (i < segs.length - 1 && x > knots[i + 1].u) i++;
    let y = knots[i].h + (x - knots[i].u) * segs[i][1];
    if (fillet > 0) {
      // Blend each interior break within fillet/2: replace the kink with a parabola.
      for (let k = 1; k < segs.length; k++) {
        const ub = knots[k].u;
        const d = x - ub;
        if (Math.abs(d) >= fillet / 2) continue;
        const g0 = segs[k - 1][1];
        const g1 = segs[k][1];
        const a = d + fillet / 2; // 0..fillet
        // Linear-through-break value vs parabolic blend: correction = (g1-g0) * a^2 / (2 fillet) - max(0,d)*(g1-g0)
        y += (g1 - g0) * (a * a) / (2 * fillet) - (g1 - g0) * Math.max(0, d);
      }
    }
    return y;
  };
}

/** Deterministic value noise in [-1, 1] (integer hash, smoothstep interpolation). */
function hashCell(ix, iy, seed) {
  let h = (Math.imul(ix, 0x27d4eb2d) ^ Math.imul(iy, 0x165667b1) ^ seed) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295 * 2 - 1;
}
function valueNoise(x, y, seed) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = smooth01(x - ix);
  const fy = smooth01(y - iy);
  const a = hashCell(ix, iy, seed);
  const b = hashCell(ix + 1, iy, seed);
  const c = hashCell(ix, iy + 1, seed);
  const d = hashCell(ix + 1, iy + 1, seed);
  return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
}
/** Band-limited noise: amplitude amp (peak), feature wavelength wl. */
export function bandNoise(u, v, amp, wl, seed = PG_NOISE_SEED) {
  const n = valueNoise(u / wl, v / wl, seed) * 0.7 + valueNoise(u / (wl * 0.5), v / (wl * 0.5), seed + 1) * 0.3;
  return n * amp;
}

/** Height of a groove cross-section: floor of half-width fw, flanks of width flank up to wallH. */
function grooveSection(d, fw, flank, wallH) {
  const a = Math.abs(d);
  if (a <= fw) return 0;
  return wallH * smooth01((a - fw) / flank);
}

/** Symmetric crest of curvature radius R and height H: convex cap, concave toes. Length 4a. */
function crest(x, R, H) {
  const a = Math.sqrt(R * H);
  const ax = Math.abs(x);
  if (ax <= a) return H - (ax * ax) / (2 * R);
  if (ax <= 2 * a) return ((2 * a - ax) * (2 * a - ax)) / (2 * R);
  return 0;
}
export const crestLength = (R, H) => 4 * Math.sqrt(R * H);

// --- test lanes ---------------------------------------------------------------------------

export const LANE_X0 = 400;
export const LANE_LEN = 2240;
export const LANE_HALF = 30;
export const laneCenterY = (n) => 400 + 96 * (n - 1);

/** Sine centreline built from consecutive periods of given wavelengths (amplitude amp). */
function sinePath(periods, amp, startU) {
  return (u) => {
    let x = u - startU;
    if (x <= 0) return 0;
    for (const wl of periods) {
      if (x < wl) return amp * Math.sin((TAU * x) / wl);
      x -= wl;
    }
    return 0;
  };
}
const sineRadiusToWavelength = (amp, R) => TAU * Math.sqrt(amp * R); // min radius of A sin(kx) = 1/(A k^2)

// P05 climbing profiles (smooth, 40 wu fillets: measures climbing, not breakover).
const P05A_SEGS = [[120, 0], [300, 0.05], [60, 0], [300, -0.05], [60, 0], [240, 0.15], [60, 0], [240, -0.15], [60, 0], [180, 0.30], [60, 0], [180, -0.30]];
const P05B_SEGS = [[120, 0], [140, 0.45], [60, 0], [140, -0.45], [60, 0], [100, 0.60], [60, 0], [100, -0.60]];
const P05A = gradeProfile(P05A_SEGS, 40);
const P05B = gradeProfile(P05B_SEGS, 40);
/** Climbs of a segment list as [startU, grade, rise] (the facts the sectors and tests use). */
const climbsOf = (segs) => {
  const out = [];
  let u = 0;
  for (const [len, g] of segs) {
    if (g > 0) out.push([u, g, len * g]);
    u += len;
  }
  return out;
};
// P06 abrupt breaks and their filleted twins: 0->15, 15->0, 0->30, 30->0.
const P06_SEGS = [[100, 0], [100, 0.15], [120, 0], [100, 0.30], [160, 0], [150, -0.30], [200, 0]];
const P06_ABRUPT = gradeProfile(P06_SEGS, 0);
const P06_FILLET = gradeProfile(P06_SEGS, 40);
const P06_U0 = 860; // where P06 starts in L02 and L03
// J01 ramps: [grade], each ramp 80 long then a clean edge back to ground and 520 flat.
const J01_GRADES = [0.10, 0.20, 0.30];
const j01 = (u) => {
  let x = u - 120;
  for (const g of J01_GRADES) {
    if (x < 0) return 0;
    if (x < 80) return x * g;
    x -= 600;
  }
  return 0;
};
// J02 crests: three radii on three surfaces (H = 4).
const J02_RADII = [200, 400, 800];
const J02_H = 4;
const J02_SURF = [S.PAVEMENT, S.DIRT_TRACK, S.DIRT];
const J02_LAYOUT = (() => {
  const out = [];
  let u = 120;
  for (const surf of J02_SURF) {
    for (const R of J02_RADII) {
      const len = crestLength(R, J02_H);
      out.push({ R, surf, u0: u, uc: u + len / 2, u1: u + len });
      u += len + 60;
    }
  }
  return out;
})();
// J03 drops (base 64): approach 60, ledge drop d, landing 100, recovery up at 25%. Then a true gap.
const J03_DROPS = [5, 10, 20, 40];
const J03_LAYOUT = (() => {
  const out = [];
  let u = 80;
  for (const d of J03_DROPS) {
    const rec = d / 0.25;
    out.push({ d, edge: u + 60, land1: u + 160, rec1: u + 160 + rec });
    u += 160 + rec + 20;
  }
  const gap = { start: u + 60, end: u + 120, depth: 30 };
  return { drops: out, gap, end: u + 220 };
})();
// J04: one 20% ramp (rise 10) per unit, then a landing at -20%, 0 or +20%, then back to base.
const J04_SLOPES = [-0.2, 0, 0.2];
const J04_U0 = J03_LAYOUT.end + 20;
const j04 = (u) => {
  let x = u - J04_U0;
  for (const s of J04_SLOPES) {
    if (x < 0) return 0;
    if (x < 50) return x * 0.2; // ramp to the lip (+10)
    const y = x - 50;
    if (y < 120) return y * s; // landing surface starts at ground level
    if (y < 240) return 120 * s * (1 - (y - 120) / 120); // back to ground
    x -= 320;
  }
  return 0;
};
// R01: washboard (1.5 / 18) then moguls (4 / 45), paved half then dirt half.
const r01 = (u, v) => {
  const x = ((u % 1120) + 1120) % 1120;
  if (x < 60 || x > 1100) return 0;
  if (x < 560) return 0.75 * (1 - Math.cos((TAU * (x - 60)) / 18));
  return 2 * (1 + Math.sin((TAU * (x - 560)) / 45) * Math.sin((TAU * v) / 45)) * smooth01((x - 560) / 30);
};
// R02: band-limited noise in thirds (0.8 / 2 / 4 wu), identical for the dirt and paved twins.
const R02_BANDS = [[100, 780, 0.8, 12], [780, 1460, 2, 20], [1460, 2140, 4, 30]];
const r02 = (u, v) => {
  for (const [a, b, amp, wl] of R02_BANDS) {
    if (u >= a && u < b) return bandNoise(u, v, amp, wl) * smooth01((u - a) / 30) * smooth01((b - u) / 30);
  }
  return 0;
};
// R04 cross slope sections.
const R04_SLOPES = [0.05, 0.10, 0.20, 0.30];
const r04Slope = (u) => {
  let s = 0;
  for (let i = 0; i < R04_SLOPES.length; i++) {
    const a = 120 + i * 500;
    s += (R04_SLOPES[i] - (i ? R04_SLOPES[i - 1] : 0)) * smooth01((u - a) / 60);
  }
  return s * (1 - smooth01((u - 2120) / 60));
};
// R05 bowls: [radius, depth].
const R05_BOWLS = [[60, 6], [80, 8], [100, 10], [120, 14]];
// S03 deep water at the end of L14: depth 0 -> 6 over 400 wu, back to 0 over 100.
export const L14_WATER = { u0: 1660, deep: 2060, u1: 2160, depth: 6 };
const l14Water = (u) => {
  const w = L14_WATER;
  if (u < w.u0 || u >= w.u1) return 0;
  return u < w.deep ? -w.depth * (u - w.u0) / (w.deep - w.u0) : -w.depth * (w.u1 - u) / (w.u1 - w.deep);
};
const r05 = (u, v) => {
  let uc = 200;
  for (const [R, d] of R05_BOWLS) {
    const r = Math.hypot(u - uc - R, v);
    if (r < R) return -d * 0.5 * (1 + Math.cos((Math.PI * r) / R));
    uc += 2 * R + 160;
  }
  return 0;
};
// D-lanes: groove centrelines.
const D02_PATH = (u) => 6 * Math.sin((TAU * (u - 160)) / 400) * smooth01((u - 160) / 160) * (1 - smooth01((u - 1920) / 160));
const D04_WL = [120, 90, 70].map((R) => sineRadiusToWavelength(40, R));
const D04_PATH = sinePath(D04_WL, 40, 200);
const D04_END = 200 + D04_WL.reduce((a, b) => a + b, 0);
// D05 mounds: transverse cosine bumps, 8 high, 40 long, spacing cycles 60..140.
const D05_SPACING = [60, 80, 100, 120, 140];
const d05 = (u) => {
  let x = 140;
  for (let i = 0; x < 2140; i++) {
    if (u >= x && u < x + 40) return 4 * (1 - Math.cos((TAU * (u - x)) / 40));
    x += 40 + D05_SPACING[i % D05_SPACING.length];
  }
  return 0;
};
// P02: two sine bends (amp 50, wl 700) then an R=600 sweeper.
const P02_PATH = (u) => {
  if (u < 120) return 0;
  if (u < 1520) return 50 * Math.sin((TAU * (u - 120)) / 700);
  const x = u - 1580;
  if (x < 0) return 0;
  const half = 260; // sagitta ~59 wu, inside the 156 wu band
  if (x > 2 * half) return 0;
  const R = 600;
  const dx = x - half;
  return -(Math.sqrt(R * R - dx * dx) - Math.sqrt(R * R - half * half)); // arc bulging north
};
// D06: loose dirt flat 900, then S-corners with R=60 and R=100.
const D06_WL = [60, 100].map((R) => sineRadiusToWavelength(40, R));
const D06_PATH = sinePath(D06_WL, 40, 1020);

/**
 * Lane recipes. Each lane: n (row), surface(u, v), height(u, v) relative to base, and center(u)
 * (lateral offset of the intended driving line). Merged lanes (span 2) are 156 wide.
 */
export const LANES = [
  { n: 1, id: 'L01', fixtures: ['P05'], base: PG_BASE, surface: () => S.PAVEMENT, height: (u) => P05A(u) },
  { n: 2, id: 'L02', fixtures: ['P05', 'P06'], base: PG_BASE, divider: (u) => u >= P06_U0,
    surface: () => S.PAVEMENT,
    height: (u, v) => (u < P06_U0 ? P05B(u) : (v < 0 ? P06_ABRUPT(u - P06_U0) : P06_FILLET(u - P06_U0))) },
  { n: 3, id: 'L03', fixtures: ['P06'], base: PG_BASE, divider: (u) => u >= P06_U0,
    surface: () => S.DIRT,
    height: (u, v) => (u < P06_U0 ? 0 : (v < 0 ? P06_ABRUPT(u - P06_U0) : P06_FILLET(u - P06_U0))) },
  { n: 4, id: 'L04', fixtures: ['D01', 'R03'], base: PG_BASE,
    surface: (u) => (u < 1080 ? S.DIRT_TRACK : u < 1140 ? S.PAVEMENT : S.ROCKS),
    height: (u, v) => (u >= 1540 ? bandNoise(u, v, 2, 20) * smooth01((u - 1540) / 30) * smooth01((2200 - u) / 30) : 0) },
  { n: 5, id: 'L05', fixtures: ['D02'], base: PG_BASE, center: D02_PATH,
    surface: (u, v) => (Math.abs(v - D02_PATH(u)) <= 11 ? S.DIRT_TRACK : S.DIRT),
    height: (u, v) => grooveSection(v - D02_PATH(u), 11, 8, 4) },
  { n: 6, id: 'L06', fixtures: ['D03'], base: PG_BASE, center: D02_PATH,
    surface: (u, v) => (Math.abs(v - D02_PATH(u)) <= 11 ? S.DIRT_TRACK : S.DIRT),
    height: (u, v) => grooveSection(v - D02_PATH(u), 11, 10, 12) },
  { n: 7, span: 2, id: 'L07', fixtures: ['D04'], base: PG_BASE, center: D04_PATH,
    surface: (u, v) => (Math.abs(v - D04_PATH(u)) <= 11 ? S.DIRT_TRACK : S.DIRT),
    height: (u, v) => grooveSection(v - D04_PATH(u), 11, 10, 8) * (u < D04_END + 100 ? 1 : 0) },
  { n: 9, id: 'L09', fixtures: ['D05'], base: PG_BASE, surface: () => S.DIRT, height: (u) => d05(u) },
  { n: 10, id: 'L10', fixtures: ['R01'], base: PG_BASE, surface: (u) => (u < 1120 ? S.PAVEMENT : S.DIRT), height: r01 },
  { n: 11, id: 'L11', fixtures: ['R02'], base: PG_BASE, surface: () => S.DIRT, height: r02 },
  { n: 12, id: 'L12', fixtures: ['R02'], base: PG_BASE, surface: () => S.PAVEMENT, height: r02 },
  { n: 13, id: 'L13', fixtures: ['R04'], base: PG_BASE, surface: () => S.PAVEMENT, height: (u, v) => r04Slope(u) * v },
  { n: 14, id: 'L14', fixtures: ['R05', 'S03'], base: PG_BASE, surface: (u) => (u >= L14_WATER.u0 - 40 ? S.DIRT_TRACK : S.PAVEMENT), height: (u, v) => r05(u, v) + l14Water(u) },
  { n: 15, id: 'L15', fixtures: ['J01'], base: PG_BASE, surface: () => S.PAVEMENT, height: j01 },
  { n: 16, id: 'L16', fixtures: ['J01'], base: PG_BASE, surface: () => S.DIRT, height: j01 },
  { n: 17, id: 'L17', fixtures: ['J02'], base: PG_BASE,
    surface: (u) => { const c = J02_LAYOUT.find((k) => u >= k.u0 - 30 && u < k.u1 + 30); return c ? c.surf : S.PAVEMENT; },
    height: (u) => { const c = J02_LAYOUT.find((k) => u >= k.u0 && u < k.u1); return c ? crest(u - c.uc, c.R, J02_H) : 0; } },
  { n: 18, id: 'L18', fixtures: ['J03', 'J04'], base: 64,
    surface: () => S.PAVEMENT,
    height: (u) => {
      if (u >= J04_U0) return j04(u);
      const g = J03_LAYOUT.gap;
      if (u >= g.start && u < g.end) return -g.depth;
      for (const k of J03_LAYOUT.drops) {
        if (u >= k.edge && u < k.land1) return -k.d;
        if (u >= k.land1 && u < k.rec1) return -k.d + (u - k.land1) * 0.25;
      }
      return 0;
    } },
  { n: 19, span: 2, id: 'L19', fixtures: ['P02'], base: PG_BASE, center: P02_PATH, surface: () => S.PAVEMENT, height: () => 0 },
  { n: 21, span: 2, id: 'L21', fixtures: ['D06'], base: PG_BASE, center: D06_PATH, surface: () => S.DIRT, height: () => 0 },
];

for (const lane of LANES) {
  const span = lane.span || 1;
  lane.yc = span === 2 ? (laneCenterY(lane.n) + laneCenterY(lane.n + 1)) / 2 : laneCenterY(lane.n);
  lane.half = span === 2 ? 78 : LANE_HALF;
  lane.x0 = LANE_X0;
  lane.x1 = LANE_X0 + LANE_LEN;
  if (!lane.center) lane.center = () => 0;
}

export function laneById(id) {
  return LANES.find((l) => l.id === id) || null;
}

/** Geometry facts the manifest and tests need (positions are lane u coordinates). */
export const LANE_FACTS = {
  P05A: { up: climbsOf(P05A_SEGS) }, // [startU, grade, rise]
  P05B: { up: climbsOf(P05B_SEGS) },
  P06: { u0: P06_U0, segs: P06_SEGS, fillet: 40, breaks: [100, 200, 320, 420, 580, 730].map((x) => x + P06_U0) },
  J01: { ramps: J01_GRADES.map((g, i) => ({ grade: g, start: 120 + i * 600, lip: 200 + i * 600, rise: 80 * g })) },
  J02: J02_LAYOUT.map((c) => ({ R: c.R, surface: c.surf, start: c.u0, top: c.uc, end: c.u1, H: J02_H })),
  J03: J03_LAYOUT,
  J04: { u0: J04_U0, slopes: J04_SLOPES, lipRise: 10 },
  R02: R02_BANDS.map(([a, b, amp, wl]) => ({ start: a, end: b, amp, wl })),
  R04: R04_SLOPES.map((s, i) => ({ slope: s, start: 180 + i * 500, end: 120 + (i + 1) * 500 })),
  R05: R05_BOWLS,
  D04: { wavelengths: D04_WL, radii: [120, 90, 70], end: D04_END },
  D06: { flatEnd: 1020, radii: [60, 100] },
};

// --- pads ---------------------------------------------------------------------------------

export const PAD_BOX = { x0: 392, x1: 2648, y0: 2470, y1: 2720 };
const ARC_R = 180;
const ARC_HW = 20;
// Three left-hand 90 deg arcs: approach east along y = 2700, turn north, run out to y = 2480.
export const P04_ARCS = [
  { id: 'bank', bank: Math.tan((12 * Math.PI) / 180), xs: 410 },
  { id: 'flat', bank: 0, xs: 820 },
  { id: 'camber', bank: -Math.tan((6 * Math.PI) / 180), xs: 1230 },
].map((a) => ({ ...a, cx: a.xs + 200, cy: 2690 - ARC_R, r: ARC_R, hw: ARC_HW }));

export const X02 = { x0: 1660, x1: 1990, y0: 2480, y1: 2712, wallX: 1950, boulderX: 1800, oob: { x0: 1680, x1: 1740, y0: 2484, y1: 2520 } };
export const X03 = { x0: 2010, x1: 2350, y0: 2480, y1: 2712 };
export const X04 = {
  x0: 2370, x1: 2640,
  rows: [
    { id: 'flat', grade: 0, y0: 2480, y1: 2545 },
    { id: 'g10', grade: 0.10, y0: 2556, y1: 2630 },
    { id: 'g25', grade: 0.25, y0: 2641, y1: 2712 },
  ],
};

function padSample(x, y) {
  for (const a of P04_ARCS) {
    if (x >= a.xs && x < a.cx && Math.abs(y - (a.cy + a.r)) <= a.hw) {
      const blend = smooth01((x - (a.cx - 40)) / 40);
      return { surface: S.PAVEMENT, h: a.bank * (y - (a.cy + a.r)) * blend };
    }
    const dx = x - a.cx;
    const dy = y - a.cy;
    if (dx >= 0 && dy >= 0) {
      const rho = Math.hypot(dx, dy);
      if (Math.abs(rho - a.r) <= a.hw) return { surface: S.PAVEMENT, h: a.bank * (rho - a.r) };
    }
    if (Math.abs(x - (a.cx + a.r)) <= a.hw && y >= 2480 && y < a.cy) {
      const blend = smooth01((a.cy + 40 - y) / 40);
      return { surface: S.PAVEMENT, h: a.bank * (x - (a.cx + a.r)) * blend };
    }
    if (x >= a.xs - 10 && x < a.cx + a.r + a.hw + 10) return { surface: S.GRASS, h: 0 }; // run-off
  }
  if (x >= X02.x0 && x < X02.x1 && y >= X02.y0 && y < X02.y1) {
    const o = X02.oob;
    if (x >= o.x0 && x < o.x1 && y >= o.y0 && y < o.y1) return { surface: S.OUT_OF_BOUNDS, h: 0 };
    if (x >= X02.wallX && x < X02.wallX + 9 && y >= 2500 && y < 2692) return { surface: S.WALL, h: WALL_HEIGHT };
    return { surface: S.PAVEMENT, h: 0 };
  }
  if (x >= X03.x0 && x < X03.x1 && y >= X03.y0 && y < X03.y1) return { surface: S.PAVEMENT, h: 0 };
  if (x >= X04.x0 && x < X04.x1) {
    for (const r of X04.rows) {
      if (y >= r.y0 && y < r.y1) {
        const u = x - X04.x0;
        return { surface: S.PAVEMENT, h: r.grade * clamp(u - 40, 0, 160) };
      }
    }
  }
  return null;
}

/**
 * Analytic sample of the interior (lanes + pads): { surface, h } in absolute world units,
 * or { surface: WALL } for the walls between cells, or null outside the interior.
 * Wall heights are filled in by the generator from neighbouring ground.
 */
export const INTERIOR_BOX = { x0: 352, x1: 2720, y0: 352, y1: 2720 };
export function interiorSample(x, y) {
  const B = INTERIOR_BOX;
  if (x < B.x0 || x >= B.x1 || y < B.y0 || y >= B.y1) return null;
  if (x < B.x0 + 9 || x >= B.x1 - 9 || y < B.y0 + 9 || y >= B.y1 - 9) return { surface: S.WALL, wall: true };
  if (y >= PAD_BOX.y0 && y < PAD_BOX.y1 && x >= PAD_BOX.x0 && x < PAD_BOX.x1) {
    const p = padSample(x, y);
    if (p) return p.surface === S.WALL ? { surface: S.WALL, wall: true } : { surface: p.surface, h: PG_BASE + p.h };
    return { surface: S.WALL, wall: true };
  }
  if (x >= LANE_X0 && x < LANE_X0 + LANE_LEN) {
    for (const lane of LANES) {
      const v = y - lane.yc;
      if (Math.abs(v) > lane.half) continue;
      const u = x - lane.x0;
      if (lane.divider && lane.divider(u) && Math.abs(v) < 3) return { surface: S.WALL, wall: true };
      return { surface: lane.surface(u, v), h: lane.base + lane.height(u, v), lane: lane.id };
    }
  }
  return { surface: S.WALL, wall: true };
}

// --- outer lap ----------------------------------------------------------------------------

/** Path builder: lines and arcs -> points every `step` wu with per-point width. */
function buildPath(start, heading, pieces, step = 16) {
  const pts = [];
  let { x, y } = start;
  let h = heading;
  const push = (w) => pts.push({ x: Math.round(x * 1000) / 1000, y: Math.round(y * 1000) / 1000, ...w });
  push(pieces[0].w);
  for (const p of pieces) {
    if (p.line != null) {
      const n = Math.max(1, Math.round(p.line / step));
      for (let i = 1; i <= n; i++) {
        x += (Math.cos(h) * p.line) / n;
        y += (Math.sin(h) * p.line) / n;
        push(p.w);
      }
    } else {
      // arc: radius r, turn angle deg (+ = right / clockwise on screen, since y points down)
      const turn = (p.deg * Math.PI) / 180;
      const len = Math.abs(turn) * p.r;
      const n = Math.max(2, Math.round(len / Math.min(step, p.r * 0.35)));
      const side = Math.sign(turn);
      const cx = x + Math.cos(h + side * Math.PI / 2) * p.r;
      const cy = y + Math.sin(h + side * Math.PI / 2) * p.r;
      const a0 = Math.atan2(y - cy, x - cx);
      for (let i = 1; i <= n; i++) {
        const a = a0 + (turn * i) / n;
        x = cx + Math.cos(a) * p.r;
        y = cy + Math.sin(a) * p.r;
        push(p.w);
      }
      h += turn;
    }
  }
  return pts;
}

const W_A = { halfWidth: 60, wallOffset: 84 }; // straight incl. pit lane (paved road is +-40)
// Road widths match the race maps (trackHalfWidth 40-50), so the race AI has the room it
// expects; the precise radii are tested by the scripted driver on the centreline.
const W = { halfWidth: 42, wallOffset: 60 };
// R40 was the spec; legacy physics cannot turn a lifted truck tighter than ~45 wu, so the
// mandatory lap uses R55. Tighter turning is measured on the pads instead.
const HAIRPIN_R = 55;
const W_TIGHT = { halfWidth: 40, wallOffset: 52 };
// Width may change by at most this much per wu of length, so narrow sections funnel in.
const WIDTH_TAPER = 0.25;
// The groove's road ends at the flank top (11 floor + 8 flank), so the flank meets the wall
// directly: no shelf between flank and wall for a car to be trapped on.
const W_GROOVE = { halfWidth: 19, wallOffset: 29 };

/** Chicane / S as two opposite arcs giving lateral shift `shift` with radius r. */
function sBend(r, shift, firstRight, w) {
  const deg = (Math.acos(1 - Math.abs(shift) / (2 * r)) * 180) / Math.PI;
  const s = firstRight ? 1 : -1;
  return [{ r, deg: s * deg, w }, { r, deg: -s * deg, w }];
}

const GROOVE_A = 30;
const GROOVE_WL = 256;
let lapCx = 0; // x of the east (C) column, set while building the lap
let grooveY0 = 0;
let groovePeriods = 0;
let lapBEndY = 0;

/** The lap, as dense control points. Start/finish is the first point. */
function buildLapControlPoints() {
  // A: east along y = 160 from the start line to the NE corner.
  const a = buildPath({ x: 560, y: 160 }, 0, [
    { line: 2100, w: W_A },
    { r: 140, deg: 90, w: W }, // -> south at (2800, 300)
    // B: hairpins, chicane, S
    // Hairpin legs run north-south ~300 wu apart so each hairpin is its own corner: the race AI
    // reads corners from the heading change over ~280 wu, and back-to-back opposite hairpins
    // cancel out in that window (it then arrives flat out).
    { line: 400, w: W },
    { r: HAIRPIN_R, deg: -180, w: W_TIGHT }, // hairpin left -> north
    { line: 300, w: W_TIGHT },
    { r: HAIRPIN_R, deg: 180, w: W_TIGHT }, // hairpin right -> south
    { line: 600, w: W_TIGHT },
    { r: HAIRPIN_R, deg: 90, w: W_TIGHT }, // 90 deg right -> west
    { line: 80, w: W_TIGHT },
    { r: HAIRPIN_R, deg: -90, w: W_TIGHT }, // 90 deg left -> south
    { line: 20, w: W },
    ...sBend(80, 60, false, W), // chicane, shifts east 60
    { line: 20, w: W },
    ...sBend(150, 60, true, W), // S, shifts back west 60
  ], 16);
  const last = a[a.length - 1];
  // C: groove, a sine (amp 30, wl 256) southward from the end of B to y = 2560.
  const cx = last.x;
  lapCx = cx;
  // 200 wu of flat lead-in and 160 wu of run-out so the C_MOUNDS branch forks and merges on
  // flat road, never on a groove flank.
  lapBEndY = last.y;
  const grooveStartY = last.y + 200;
  grooveY0 = grooveStartY;
  groovePeriods = Math.floor((2540 - grooveStartY) / GROOVE_WL);
  const grooveEndY = grooveStartY + GROOVE_WL * groovePeriods;
  const c = [];
  for (let y = last.y + 15; y < grooveStartY; y += 15) c.push({ x: cx, y, ...W_GROOVE });
  // The amplitude fades in and out over half a wavelength so the groove leaves and rejoins the
  // straight tangentially (a bare sine starts at a 36 deg kink).
  const half = GROOVE_WL / 2;
  for (let y = grooveStartY; y <= grooveEndY; y += 12) {
    const env = smooth01((y - grooveStartY) / half) * smooth01((grooveEndY - y) / half);
    c.push({ x: cx - GROOVE_A * env * Math.sin((TAU * (y - grooveStartY)) / GROOVE_WL), y, ...W_GROOVE });
  }
  // Then south to y = 2700, the SE corner, F/G westward along y = 2850, the SW corner, H/I north.
  const rest = buildPath({ x: cx, y: grooveEndY }, Math.PI / 2, [
    { line: 2700 - grooveEndY, w: W },
    { r: 150, deg: 90, w: W }, // -> west at y = 2850
    { line: cx - 150 - 400, w: W }, // F and G
    { r: 150, deg: 90, w: W }, // -> north at x = 250
    { line: 2700 - 1300, w: W }, // H surfaces
    ...sBend(600, 40, false, W), // I: fast bend, left then right
    { line: 1300 - 2 * 600 * Math.sin(Math.acos(1 - 40 / 1200)) - 310, w: W },
    { r: 150, deg: 90, w: W }, // -> east to the start
  ], 16);
  rest.shift();
  const lastRest = rest[rest.length - 1];
  // Close: straight from the end of the NW corner to just before the start point.
  const close = [];
  for (let x = lastRest.x + 16; x < 560 - 8; x += 16) close.push({ x, y: lastRest.y, ...W_A });
  return taperWidths([...a, ...c, ...rest, ...close]);
}

/** Narrow the wide side of every width change to a WIDTH_TAPER funnel (closed loop). */
function taperWidths(pts) {
  const n = pts.length;
  const out = pts.map((p) => ({ ...p }));
  for (const key of ['halfWidth', 'wallOffset']) {
    for (let pass = 0; pass < 2; pass++) {
      for (let k = 0; k < 2 * n; k++) {
        const i = k % n;
        const j = (i + n - 1) % n;
        const ds = Math.hypot(out[i].x - out[j].x, out[i].y - out[j].y);
        out[i][key] = Math.min(out[i][key], out[j][key] + WIDTH_TAPER * ds);
      }
      for (let k = 2 * n - 1; k >= 0; k--) {
        const i = k % n;
        const j = (i + 1) % n;
        const ds = Math.hypot(out[i].x - out[j].x, out[i].y - out[j].y);
        out[i][key] = Math.min(out[i][key], out[j][key] + WIDTH_TAPER * ds);
      }
    }
  }
  return out;
}

export const LAP_CONTROL_POINTS = buildLapControlPoints();
export const LAP_SAMPLES = 4;

// Branches: C mounds (straight, east of the groove) and G flat bypass (south of the jumps).
const lapX = lapCx;
// The mound branch forks on the flat lead-in before the groove and merges on the run-out after it.
const C_BRANCH_Y0 = lapBEndY + 20;
const C_BRANCH_Y1 = grooveY0 + GROOVE_WL * groovePeriods + 140;
function branchPoints(from, to, offsetAxis, offset, ramp = 90, step = 30) {
  // Leaves the lap at `from`, runs parallel at `offset`, rejoins at `to` (axis-aligned runs).
  const pts = [];
  const len = Math.hypot(to.x - from.x, to.y - from.y);
  const n = Math.round(len / step);
  for (let i = 0; i <= n; i++) {
    const s = (i / n) * len;
    const k = smooth01(s / ramp) * smooth01((len - s) / ramp);
    const x = from.x + ((to.x - from.x) * i) / n + (offsetAxis === 'x' ? offset * k : 0);
    const y = from.y + ((to.y - from.y) * i) / n + (offsetAxis === 'y' ? offset * k : 0);
    pts.push({ x, y });
  }
  return pts;
}

export const PG_BRANCH_DEFS = [
  { id: 'C_MOUNDS', surface: 'DIRT', terrainMix: 0.9, halfWidth: 20, wallOffset: 30,
    points: branchPoints({ x: lapX, y: C_BRANCH_Y0 }, { x: lapX, y: C_BRANCH_Y1 }, 'x', 100, 160) },
  { id: 'G_BYPASS', surface: 'PAVEMENT', terrainMix: 0, halfWidth: 22, wallOffset: 32,
    points: branchPoints({ x: 1700, y: 2850 }, { x: 560, y: 2850 }, 'y', 100, 160) },
];

// --- lap recipes (heights and surfaces along the lap) ---------------------------------------

let lapCache = null;
/** Spline geometry and s-ranges of each lap feature, computed once from the control points. */
export function lapGeometry() {
  if (lapCache) return lapCache;
  const main = buildTrackSpline(LAP_SAMPLES, { controlPoints: LAP_CONTROL_POINTS, trackHalfWidth: 30, wallOffset: 54, dirtRanges: [] });
  const cum = [0];
  for (let i = 1; i <= main.length; i++) {
    const a = main[i - 1];
    const b = main[i % main.length];
    cum.push(cum[i - 1] + Math.hypot(b.x - a.x, b.y - a.y));
  }
  const total = cum[main.length];
  const sAt = (x, y) => {
    let best = 0;
    let bd = Infinity;
    for (let i = 0; i < main.length; i++) {
      const d = (main[i].x - x) ** 2 + (main[i].y - y) ** 2;
      if (d < bd) { bd = d; best = i; }
    }
    return cum[best];
  };
  const branches = PG_BRANCH_DEFS.map((b) => {
    const pts = buildBranchSpline(b.points, 24, { halfWidth: b.halfWidth, wallOffset: b.wallOffset, terrainMix: b.terrainMix });
    const bc = [0];
    for (let i = 1; i < pts.length; i++) bc.push(bc[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
    return { def: b, pts, cum: bc, length: bc[bc.length - 1] };
  });
  const r = (x0, y0, x1, y1) => [sAt(x0, y0), sAt(x1, y1)];
  const southY = 2850;
  lapCache = {
    main, cum, total, branches,
    features: {
      straight: r(560, 160, 2600, 160),
      pit: r(700, 160, 1300, 160),
      boost: r(2470, 160, 2500, 160),
      bRise: r(2800, 300, 3020, 700),
      bFall: r(3020, 800, lapX, lapBEndY),
      groove: r(lapX, grooveY0 + 20, lapX, grooveY0 + GROOVE_WL * groovePeriods - 20),
      rocksFlat: r(2600, southY, 2420, southY),
      rocksNoise: r(2420, southY, 2200, southY),
      moguls: r(2200, southY, 1980, southY),
      noiseFine: r(1980, southY, 1760, southY),
      jumpRamp: r(1560, southY, 1500, southY),
      dropRise: r(1200, southY, 1000, southY),
      dropLedge: r(940, southY, 900, southY),
      grass: r(250, 2650, 250, 2380),
      mud: r(250, 2380, 250, 2110),
      water: r(250, 2110, 250, 1820),
      mixed: r(250, 1820, 250, 1520),
      bank: r(250, 1300, 250, 1000),
    },
  };
  return lapCache;
}

const inRange = (s, [a, b]) => s >= a && s < b;
const LAP_WATER_DEPTH = 2.5;
const ROCK_CLEAR_LAT = -12;
const LAP_ROCK_ROAD_EDGE = -W.halfWidth; // F and the mixed cells use the standard width

/**
 * Lateral offset of the clear (non-rock) line at main-lap arc length s, when rock lies on the
 * centreline within [s - 10, s + 50]; otherwise 0. Used by the scripted benchmark driver so it
 * measures the car, not boulder hits. (+ lat is right of travel.)
 */
export function lapClearLineAt(s) {
  const f = lapGeometry().features;
  const hits = (a, b) => s + 50 >= a && s - 10 < b;
  if (hits(f.rocksFlat[0], f.rocksNoise[1])) return (ROCK_CLEAR_LAT + LAP_ROCK_ROAD_EDGE) / 2;
  if (hits(f.mixed[0], f.mixed[1])) {
    for (let c = 0; f.mixed[0] + c * 40 < f.mixed[1]; c++) {
      if (MIXED_CYCLE[c % MIXED_CYCLE.length] !== S.ROCKS) continue;
      const a = f.mixed[0] + c * 40;
      if (hits(a, a + 40)) return (ROCK_CLEAR_LAT + LAP_ROCK_ROAD_EDGE) / 2;
    }
  }
  return 0;
}
const MIXED_CYCLE = [S.PAVEMENT, S.DIRT, S.GRASS, S.DIRT_TRACK, S.ROCKS];

/** Main-lap recipe at arc length s and signed lateral offset lat: { surface, h } (relative). */
export function lapSample(s, lat) {
  const g = lapGeometry();
  const f = g.features;
  if (inRange(s, f.straight)) {
    if (lat < -44 && inRange(s, f.pit)) return { surface: S.PIT_STRIP, h: 0 };
    if (inRange(s, f.boost) && lat > 8 && lat < 32) return { surface: S.BOOST, h: 0 };
    if (s < 6) return { surface: S.START_FINISH, h: 0 };
    return { surface: S.PAVEMENT, h: 0 };
  }
  if (s < 6) return { surface: S.START_FINISH, h: 0 };
  if (s >= f.bRise[0] && s < f.bFall[1]) {
    const up = smooth01((s - f.bRise[0]) / (f.bRise[1] - f.bRise[0]));
    const down = smooth01((s - f.bFall[0]) / (f.bFall[1] - f.bFall[0]));
    return { surface: S.PAVEMENT, h: 16 * (up - down) };
  }
  if (inRange(s, f.groove)) {
    const k = smooth01((s - f.groove[0]) / 60) * smooth01((f.groove[1] - s) / 60);
    return { surface: Math.abs(lat) <= 11 ? S.DIRT_TRACK : S.DIRT, h: grooveSection(lat, 11, 8, 4) * k };
  }
  // Rock field on the outer two thirds of the road with an 18 wu dirt line on the inside, the
  // way every race map lays rocks out (patches with a clear line; none is ever full width, and
  // legacy rocks spawn a boulder every 22 wu). Full-width rocks are lane L04 (R03).
  if (inRange(s, f.rocksFlat)) return { surface: lat < ROCK_CLEAR_LAT ? S.DIRT : S.ROCKS, h: 0 };
  if (inRange(s, f.rocksNoise)) return { surface: lat < ROCK_CLEAR_LAT ? S.DIRT : S.ROCKS, h: bandNoise(s, lat, 2, 20) * smooth01((s - f.rocksNoise[0]) / 30) * smooth01((f.rocksNoise[1] - s) / 30) };
  if (inRange(s, f.moguls)) {
    const x = s - f.moguls[0];
    return { surface: S.DIRT, h: 2 * (1 + Math.sin((TAU * x) / 45) * Math.sin((TAU * lat) / 45)) * smooth01(x / 30) * smooth01((f.moguls[1] - s) / 30) };
  }
  if (inRange(s, f.noiseFine)) return { surface: S.DIRT, h: bandNoise(s, lat, 0.8, 12) * smooth01((s - f.noiseFine[0]) / 30) * smooth01((f.noiseFine[1] - s) / 30) };
  if (inRange(s, f.jumpRamp)) return { surface: S.PAVEMENT, h: (s - f.jumpRamp[0]) * 0.2 }; // 20% ramp, clean edge
  if (s >= f.dropRise[0] && s < f.dropLedge[1]) {
    const up = clamp((s - f.dropRise[0]) / (f.dropRise[1] - f.dropRise[0]), 0, 1) * 10;
    return { surface: S.PAVEMENT, h: s < f.dropLedge[0] ? up : 10 }; // 10 wu ledge drop at the end
  }
  if (inRange(s, f.grass)) return { surface: S.GRASS, h: 0 };
  if (inRange(s, f.mud)) return { surface: S.MUD, h: 0 };
  if (inRange(s, f.water)) {
    const x = s - f.water[0];
    const len = f.water[1] - f.water[0];
    // A wade only: legacy drowns a car at half its body height (3.45 wu for a car), and the
    // mandatory line must never be fatal. The 0->6 wu gradient lives in lane L14 instead.
    const depth = x < len * 0.66 ? (x / (len * 0.66)) * LAP_WATER_DEPTH : LAP_WATER_DEPTH * (1 - (x - len * 0.66) / (len * 0.34));
    return { surface: S.DIRT_TRACK, h: -depth };
  }
  if (inRange(s, f.mixed)) {
    const surface = MIXED_CYCLE[Math.floor((s - f.mixed[0]) / 40) % MIXED_CYCLE.length];
    return { surface: surface === S.ROCKS && lat < ROCK_CLEAR_LAT ? S.DIRT : surface, h: 0 };
  }
  if (inRange(s, f.bank)) {
    // Fast bend: first arc banked +12 deg into the turn, second arc -6 deg reverse camber.
    const mid = (f.bank[0] + f.bank[1]) / 2;
    const k = smooth01((s - f.bank[0]) / 40) * smooth01((f.bank[1] - s) / 40);
    const bank = s < mid ? Math.tan((12 * Math.PI) / 180) : -Math.tan((6 * Math.PI) / 180);
    return { surface: S.PAVEMENT, h: bank * lat * k * (s < mid ? 1 : -1) };
  }
  return { surface: S.PAVEMENT, h: 0 };
}

/** Branch recipe at arc length s along the branch and signed lateral lat. */
export function branchSample(branchIdx, s, lat) {
  const b = lapGeometry().branches[branchIdx];
  if (b.def.id === 'C_MOUNDS') {
    const x = s - 200;
    if (x < 0 || s > b.length - 200) return { surface: S.DIRT, h: 0 };
    return { surface: S.DIRT, h: d05(x + 140) };
  }
  return { surface: S.PAVEMENT, h: 0 };
}

/** Mapdef pit strip / boost entries derived from the feature ranges. */
function lapMetaDefs() {
  const g = lapGeometry();
  return {
    pitStrips: [{ tStart: g.features.pit[0] / g.total, tEnd: g.features.pit[1] / g.total, lateral: -52, halfWid: 8 }],
    boostPads: [{ t: (g.features.boost[0] + g.features.boost[1]) / 2 / g.total, lateral: 20 }],
  };
}

export const PROVING_GROUND_MAP = (() => {
  const meta = lapMetaDefs();
  return {
    id: PROVING_GROUND_ID,
    dev: true,
    version: PROVING_GROUND_VERSION,
    name: 'PROVING GROUND',
    badge: 'DEV',
    subtitle: 'Calibrated physics test map (teacher/dev only).',
    size: PG_SIZE,
    laps: 3,
    trackHalfWidth: W.halfWidth,
    wallOffset: W.wallOffset,
    maxHeight: PG_MAX_HEIGHT,
    heightEncoding: 'rg16',
    splineSamples: LAP_SAMPLES,
    assets: {
      map: 'assets/dev-maps/proving-ground-map.png',
      surface: 'assets/dev-maps/proving-ground-surface.png',
      height: 'assets/dev-maps/proving-ground-height.png',
      mud: 'assets/dev-maps/proving-ground-mud.png',
      scenery: 'assets/dev-maps/proving-ground-scenery.png',
      preview: 'assets/dev-maps/proving-ground-preview.png',
    },
    controlPoints: LAP_CONTROL_POINTS,
    dirtRanges: [],
    branches: PG_BRANCH_DEFS.map(({ id, ...b }) => ({ ...b })),
    boostPads: meta.boostPads,
    rockPatches: [],
    dirtCrests: [],
    pitStrips: meta.pitStrips,
    parTime: null,
  };
})();

export const PG_WALL_HEIGHT = WALL_HEIGHT;
export const LAP_C_X = lapX;
