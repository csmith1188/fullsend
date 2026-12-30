// Legal driving corridor of a guide road (the main loop, or one branch), as cross-section
// stations. The spline is the middle of the corridor, not a rail: each station records how far
// either side of it the ground is legal (inside the wall offset, short of walls, out of bounds and
// cliff or overpass edges), the surface bands across it (a packed-dirt groove, a paved strip) and
// the road's curvature there. The AI line planner (line-planner.js) chooses its line inside it.
//
// Stations are built lazily, once per Track (a rain Track is its own instance), and depend only on
// the track: every racer, the server and the browser read the same values.
// Isomorphic: no window, document or Node APIs.

import { SURFACE_TYPES } from '../track-data.js';
import { driveSurfaceFor } from '../track.js';
import { contactHeight } from '../sim/terrain-contact.js';

/** wu between stations along the guide. */
export const CORRIDOR_DS = 8;
/** wu between cells across a station. */
export const CORRIDOR_CELL = 2;
/** wu of height between neighbouring cells that ends the road (a cliff, a bridge or overpass edge). */
export const CORRIDOR_CLIFF = 6;
/** wu kept clear of the wall offset: the corridor's legal edge. */
export const CORRIDOR_EDGE_MARGIN = 4;
/** wu over which a station's curvature is measured. */
export const CORRIDOR_KAPPA_WINDOW = 24;
/** Share of the road's half width the corridor's guide may move from its centre line into a bend. */
export const CORRIDOR_GUIDE_SHIFT = 0.75;
/** Radius, in road half widths, below which a bend in the corridor's guide is opened up. */
export const CORRIDOR_GUIDE_RADIUS = 2;
/** Relaxation sweeps of the corridor's guide. */
export const CORRIDOR_GUIDE_SWEEPS = 300;
/** Narrowest surface band (wu) a station reports. */
export const CORRIDOR_MIN_BAND = 4;
/** Main road covered by a fork's or merge's junction corridor (wu). */
export const JUNCTION_LEAD = 64;
/** Branch covered by a junction corridor (wu; at most a third of the branch). */
export const JUNCTION_TAIL = 64;

const PAVED = new Set([SURFACE_TYPES.PAVEMENT, SURFACE_TYPES.START_FINISH, SURFACE_TYPES.BOOST, SURFACE_TYPES.PIT_STRIP]);

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

export function wrapAngle(a) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

/** Band kind of a surface: 'groove' (Dirt Track), 'paved', or null. */
export function bandKind(surf) {
  if (surf === SURFACE_TYPES.DIRT_TRACK) return 'groove';
  if (PAVED.has(surf)) return 'paved';
  return null;
}

/**
 * Arc-length sampler of a polyline: position, tangent blended between vertex tangents, normal,
 * half width and wall offset. `closed` joins the last point back to the first (the main loop).
 */
export function makePolylineSampler(poly, closed) {
  const pts = closed ? [...poly, poly[0]] : poly;
  const m = pts.length;
  const cum = new Float64Array(m);
  for (let i = 1; i < m; i++) cum[i] = cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  const len = cum[m - 1];
  const nOpen = poly.length;
  const tan = pts.map((p, i) => {
    let a;
    let b;
    if (closed) {
      const j = i % nOpen;
      a = poly[(j - 1 + nOpen) % nOpen];
      b = poly[(j + 1) % nOpen];
    } else {
      a = pts[Math.max(0, i - 1)];
      b = pts[Math.min(m - 1, i + 1)];
    }
    const d = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    return [(b.x - a.x) / d, (b.y - a.y) / d];
  });
  const at = (sIn) => {
    const s = closed ? ((sIn % len) + len) % len : clamp(sIn, 0, len);
    let lo = 0;
    let hi = m - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (cum[mid] <= s) lo = mid;
      else hi = mid;
    }
    const segLen = cum[hi] - cum[lo];
    const f = segLen > 1e-9 ? (s - cum[lo]) / segLen : 0;
    const a = pts[lo];
    const b = pts[hi];
    let tx = tan[lo][0] + (tan[hi][0] - tan[lo][0]) * f;
    let ty = tan[lo][1] + (tan[hi][1] - tan[lo][1]) * f;
    const tl = Math.hypot(tx, ty) || 1;
    tx /= tl;
    ty /= tl;
    return {
      s,
      x: a.x + (b.x - a.x) * f,
      y: a.y + (b.y - a.y) * f,
      tx, ty, nx: -ty, ny: tx,
      heading: Math.atan2(ty, tx),
      halfWidth: a.halfWidth + (b.halfWidth - a.halfWidth) * f,
      wallOffset: a.wallOffset + (b.wallOffset - a.wallOffset) * f,
    };
  };
  return { len, at };
}

function mainPolyline(track) {
  const defHalfW = track.mapDef.trackHalfWidth || 44;
  const defWallOff = track.mapDef.wallOffset || 76;
  return track.spline.map((p) => ({
    x: p.x, y: p.y,
    halfWidth: Number.isFinite(p.halfWidth) ? p.halfWidth : defHalfW,
    wallOffset: Number.isFinite(p.wallOffset) ? p.wallOffset : defWallOff,
  }));
}

function branchPolyline(branch) {
  return branch.pts.map((p) => ({
    x: p.x, y: p.y,
    halfWidth: Number.isFinite(p.halfWidth) ? p.halfWidth : branch.halfWidth,
    wallOffset: Number.isFinite(p.wallOffset) ? p.wallOffset : branch.wallOffset,
  }));
}

/**
 * The guide the corridor is built on: the road's polyline with every bend tighter than
 * CORRIDOR_GUIDE_RADIUS road half widths relaxed toward its chord (each such point pulled to the midpoint of its
 * neighbours, held within CORRIDOR_GUIDE_SHIFT of the road's half width of where it started). A spline bend tighter than the road is wide would otherwise fold
 * the stations' normals over each other inside it, and the line across its inside that a driver
 * takes could not be planned. Points sit every `ds` of the road's own arc length, so arc length
 * along the guide is still the road's (track progress, pit, jump and branch positions keep their
 * meaning). Branch ends stay on the road.
 */
function relaxedGuide(sampler, closed, n, ds) {
  const P = new Array(n);
  for (let i = 0; i < n; i++) P[i] = sampler.at(i * ds);
  const qx = new Float64Array(n);
  const qy = new Float64Array(n);
  const maxShift = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    qx[i] = P[i].x;
    qy[i] = P[i].y;
    maxShift[i] = CORRIDOR_GUIDE_SHIFT * P[i].halfWidth;
  }
  const i0 = closed ? 0 : 1;
  const i1 = closed ? n : n - 1;
  for (let it = 0; it < CORRIDOR_GUIDE_SWEEPS; it++) {
    let moved = false;
    for (let i = i0; i < i1; i++) {
      const a = i === 0 ? n - 1 : i - 1;
      const b = i === n - 1 ? 0 : i + 1;
      // Only a bend tighter than CORRIDOR_GUIDE_RADIUS road half widths is opened up: straights
      // and wide bends keep the road's own centre line.
      const ax = qx[i] - qx[a];
      const ay = qy[i] - qy[a];
      const bx = qx[b] - qx[i];
      const by = qy[b] - qy[i];
      const la = Math.hypot(ax, ay);
      const lb = Math.hypot(bx, by);
      const lc = Math.hypot(qx[b] - qx[a], qy[b] - qy[a]);
      if (!(la > 1e-6 && lb > 1e-6 && lc > 1e-6)) continue;
      const kappa = (2 * Math.abs(ax * by - ay * bx)) / (la * lb * lc);
      if (kappa * P[i].halfWidth * CORRIDOR_GUIDE_RADIUS <= 1) continue;
      moved = true;
      let dx = (qx[a] + qx[b]) / 2 - P[i].x;
      let dy = (qy[a] + qy[b]) / 2 - P[i].y;
      const d = Math.hypot(dx, dy);
      if (d > maxShift[i]) { dx *= maxShift[i] / d; dy *= maxShift[i] / d; }
      qx[i] = P[i].x + dx;
      qy[i] = P[i].y + dy;
    }
    if (!moved) break;
  }
  return { P, qx, qy };
}

/** The road's own polyline as a guide (a junction's curve is already smooth). */
function plainGuide(sampler, n, ds) {
  const P = new Array(n);
  const qx = new Float64Array(n);
  const qy = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    P[i] = sampler.at(i * ds);
    qx[i] = P[i].x;
    qy[i] = P[i].y;
  }
  return { P, qx, qy };
}

/**
 * Sampler of a relaxed guide by the road's arc length: position on the guide, tangent and normal
 * of the guide, and the road point it came from (ox, oy, onx, ony) for the legal edge.
 */
function makeGuideSampler(g, closed, n, ds, len) {
  const { P, qx, qy } = g;
  const tan = new Array(n);
  for (let i = 0; i < n; i++) {
    const a = closed ? (i - 1 + n) % n : Math.max(0, i - 1);
    const b = closed ? (i + 1) % n : Math.min(n - 1, i + 1);
    const dx = qx[b] - qx[a];
    const dy = qy[b] - qy[a];
    const d = Math.hypot(dx, dy);
    tan[i] = d > 1e-9 ? [dx / d, dy / d] : [P[i].tx, P[i].ty];
  }
  const at = (sIn) => {
    const s = closed ? ((sIn % len) + len) % len : clamp(sIn, 0, len);
    let lo = Math.floor(s / ds);
    let f = s / ds - lo;
    if (!closed && lo >= n - 1) { lo = n - 2; f = 1; }
    const hi = closed ? (lo + 1) % n : lo + 1;
    lo = closed ? lo % n : lo;
    let tx = tan[lo][0] + (tan[hi][0] - tan[lo][0]) * f;
    let ty = tan[lo][1] + (tan[hi][1] - tan[lo][1]) * f;
    const tl = Math.hypot(tx, ty) || 1;
    tx /= tl;
    ty /= tl;
    const a = P[lo];
    const b = P[hi];
    let otx = a.tx + (b.tx - a.tx) * f;
    let oty = a.ty + (b.ty - a.ty) * f;
    const ol = Math.hypot(otx, oty) || 1;
    otx /= ol;
    oty /= ol;
    const segLen = Math.hypot(qx[hi] - qx[lo], qy[hi] - qy[lo]);
    return {
      s,
      x: qx[lo] + (qx[hi] - qx[lo]) * f,
      y: qy[lo] + (qy[hi] - qy[lo]) * f,
      tx, ty, nx: -ty, ny: tx,
      heading: Math.atan2(ty, tx),
      halfWidth: a.halfWidth + (b.halfWidth - a.halfWidth) * f,
      wallOffset: a.wallOffset + (b.wallOffset - a.wallOffset) * f,
      ox: a.x + (b.x - a.x) * f,
      oy: a.y + (b.y - a.y) * f,
      onx: -oty,
      ony: otx,
      // Road arc length per wu along the guide here (above 1 where the guide cuts a bend).
      rate: segLen > 1e-6 ? ds / segLen : 1,
    };
  };
  return { len, at };
}

/** One cross-section: legal lateral range, cells, surface bands and curvature. */
export function buildStation(track, sampler, closed, s) {
  const p = sampler.at(s);
  const wall = Math.max(p.wallOffset, p.halfWidth + CORRIDOR_EDGE_MARGIN);
  // The guide may sit off the road's centre: scan far enough to reach the road's edges.
  const ox = p.ox ?? p.x;
  const oy = p.oy ?? p.y;
  const onx = p.onx ?? p.nx;
  const ony = p.ony ?? p.ny;
  const shift = Math.hypot(p.x - ox, p.y - oy);
  const reach = Math.max(1, Math.ceil((wall + shift) / CORRIDOR_CELL));
  const count = reach * 2 + 1;
  // raw: the painted surface (walls, out of bounds, pits, pads); surf: the surface the car drives
  // in this weather (driveSurfaceFor: ice on frozen water, mud in a snowstorm); h: the ground it
  // rides on (a frozen pool's surface, not its bed).
  const raw = new Array(count);
  const surf = new Array(count);
  const h = new Float32Array(count);
  for (let k = 0; k < count; k++) {
    const lat = (k - reach) * CORRIDOR_CELL;
    const x = p.x + p.nx * lat;
    const y = p.y + p.ny * lat;
    raw[k] = track.getSurfaceAt(x, y);
    surf[k] = driveSurfaceFor(track, raw[k]);
    h[k] = contactHeight(track, x, y);
  }
  const blocked = (k) => raw[k] === SURFACE_TYPES.WALL || raw[k] === SURFACE_TYPES.OUT_OF_BOUNDS;
  // The legal range grows out from the drivable cell nearest the centre line.
  let c0 = -1;
  for (let d = 0; d <= reach && c0 < 0; d++) {
    if (!blocked(reach + d)) c0 = reach + d;
    else if (!blocked(reach - d)) c0 = reach - d;
  }
  const edge = Math.max(CORRIDOR_CELL, wall - CORRIDOR_EDGE_MARGIN);
  // Lateral of a cell from the road's own centre line (the legal edge is the road's).
  const roadLat = (k) => {
    const lat = (k - reach) * CORRIDOR_CELL;
    return (p.x + p.nx * lat - ox) * onx + (p.y + p.ny * lat - oy) * ony;
  };
  let latMin = 0;
  let latMax = 0;
  let valid = c0 >= 0;
  if (valid) {
    let lo = c0;
    let hi = c0;
    while (lo > 0 && !blocked(lo - 1) && Math.abs(h[lo - 1] - h[lo]) <= CORRIDOR_CLIFF
      && Math.abs(roadLat(lo - 1)) <= edge) lo--;
    while (hi < count - 1 && !blocked(hi + 1) && Math.abs(h[hi + 1] - h[hi]) <= CORRIDOR_CLIFF
      && Math.abs(roadLat(hi + 1)) <= edge) hi++;
    latMin = (lo - reach) * CORRIDOR_CELL;
    latMax = (hi - reach) * CORRIDOR_CELL;
  }
  // Surface bands inside the legal range.
  const bands = [];
  if (valid) {
    const k0 = latMin / CORRIDOR_CELL + reach;
    const k1 = latMax / CORRIDOR_CELL + reach;
    let k = k0;
    while (k <= k1) {
      const kind = bandKind(surf[k]);
      if (!kind) { k++; continue; }
      let e = k;
      while (e + 1 <= k1 && bandKind(surf[e + 1]) === kind) e++;
      const lo = (k - reach) * CORRIDOR_CELL;
      const hi = (e - reach) * CORRIDOR_CELL;
      if (hi - lo + CORRIDOR_CELL >= CORRIDOR_MIN_BAND) bands.push({ kind, lo, hi, mid: (lo + hi) / 2 });
      k = e + 1;
    }
  }
  const half = CORRIDOR_KAPPA_WINDOW / 2;
  const sa = closed ? s - half : Math.max(0, s - half);
  const sb = closed ? s + half : Math.min(sampler.len, s + half);
  const kappa = sb - sa > 1 ? wrapAngle(sampler.at(sb).heading - sampler.at(sa).heading) / (sb - sa) : 0;
  return {
    s: p.s, x: p.x, y: p.y, tx: p.tx, ty: p.ty, nx: p.nx, ny: p.ny, heading: p.heading,
    halfWidth: p.halfWidth, wallOffset: p.wallOffset,
    valid, latMin, latMax, kappa, bands, reach, raw, surf, h, z: h[reach],
  };
}

const corridors = new WeakMap();

/**
 * Which ground the weather gives a track: frozen water (snow), a snowstorm's mud and flood water change the
 * surfaces and heights corridors and plans are built on, and rain changes the tires' grip on
 * pavement, so their caches are kept per ground.
 */
export function groundKey(track) {
  return (track && track.iceActive ? 1 : 0) + (track && track.snowStorm ? 2 : 0) + (track && track.floodActive ? 4 : 0)
    + (track && track.isRain ? 8 : 0);
}

/** The guide -> corridor cache for the track's current ground. */
function corridorCache(track) {
  let byGround = corridors.get(track);
  if (!byGround) { byGround = new Map(); corridors.set(track, byGround); }
  const g = groundKey(track);
  let byGuide = byGround.get(g);
  if (!byGuide) { byGuide = new Map(); byGround.set(g, byGuide); }
  return byGuide;
}

/**
 * Corridor of a guide road: `guide` -1 is the main loop, i >= 0 is branch i. Returns
 * { guide, closed, len, n, ds, station(i), stationAtS(s) } with stations built on first use.
 */
export function guideCorridor(track, guide) {
  const byGuide = corridorCache(track);
  const hit = byGuide.get(guide);
  if (hit) return hit;
  const branch = guide >= 0 ? (track.branches || [])[guide] : null;
  const corridor = makeCorridor(track, guide, branch ? branchPolyline(branch) : mainPolyline(track), !branch, branch);
  byGuide.set(guide, corridor);
  return corridor;
}

/**
 * Corridor across a fork (kind 'entry') or a merge ('exit') of branch `branchIdx`. Its guide is a
 * cubic curve from the main road JUNCTION_LEAD wu before the fork (at the lateral where the branch
 * leaves it, along the main road's heading) to the branch JUNCTION_TAIL wu in (along the branch's
 * heading); a merge mirrors it. The stations then turn with the line a driver takes across the
 * fork's inside instead of folding at the branch's first point, and both ends meet their roads
 * without a kink. The legal range still comes from the cells (walls, OOB, cliffs); on the
 * main-road end it reaches the main road's own edges. Guide id: -2 - 2i (entry), -3 - 2i (exit).
 * Extra fields: mainLen and tail (main-road and branch arc length covered); arc length along the
 * junction is spread evenly over the two (span = mainLen + tail).
 */
export function junctionCorridor(track, branchIdx, kind) {
  const guide = kind === 'entry' ? -2 - 2 * branchIdx : -3 - 2 * branchIdx;
  const byGuide = corridorCache(track);
  const hit = byGuide.get(guide);
  if (hit) return hit;
  const branch = track.branches[branchIdx];
  const main = guideCorridor(track, -1);
  const brSampler = makePolylineSampler(branchPolyline(branch), false);
  const tail = Math.min(JUNCTION_TAIL, brSampler.len / 3);
  const mainLen = JUNCTION_LEAD;
  // Main road end: on the main guide at the branch end's lateral, heading along the main road.
  const mainEnd = (sJoin, sAt, brPt) => {
    const j = main.sampler.at(sJoin);
    const lat = (brPt.x - j.x) * j.nx + (brPt.y - j.y) * j.ny;
    const m = main.sampler.at(sAt);
    const shift = Math.hypot(m.x - (m.ox ?? m.x), m.y - (m.oy ?? m.y));
    return { x: m.x + m.nx * lat, y: m.y + m.ny * lat, tx: m.tx, ty: m.ty, halfWidth: m.halfWidth, wallOffset: m.wallOffset + Math.abs(lat) + shift };
  };
  const brEnd = (sb) => {
    const b = brSampler.at(sb);
    return { x: b.x, y: b.y, tx: b.tx, ty: b.ty, halfWidth: b.halfWidth, wallOffset: b.wallOffset };
  };
  let A;
  let B;
  if (kind === 'entry') {
    const sEntry = branch.entryT * main.len;
    A = mainEnd(sEntry, sEntry - mainLen, brSampler.at(0));
    B = brEnd(tail);
  } else {
    const sExit = branch.exitT * main.len;
    A = brEnd(brSampler.len - tail);
    B = mainEnd(sExit, sExit + mainLen, brSampler.at(brSampler.len));
  }
  const k = Math.hypot(B.x - A.x, B.y - A.y) / 3;
  const c1x = A.x + A.tx * k;
  const c1y = A.y + A.ty * k;
  const c2x = B.x - B.tx * k;
  const c2y = B.y - B.ty * k;
  const steps = Math.max(8, Math.ceil((mainLen + tail) / (CORRIDOR_DS / 2)));
  const poly = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const u = 1 - t;
    const w0 = u * u * u;
    const w1 = 3 * u * u * t;
    const w2 = 3 * u * t * t;
    const w3 = t * t * t;
    poly.push({
      x: w0 * A.x + w1 * c1x + w2 * c2x + w3 * B.x,
      y: w0 * A.y + w1 * c1y + w2 * c2y + w3 * B.y,
      halfWidth: A.halfWidth + (B.halfWidth - A.halfWidth) * t,
      wallOffset: A.wallOffset + (B.wallOffset - A.wallOffset) * t,
    });
  }
  const corridor = makeCorridor(track, guide, poly, false, branch, false);
  corridor.junction = kind;
  corridor.branchIdx = branchIdx;
  corridor.mainLen = mainLen;
  corridor.tail = tail;
  corridor.span = mainLen + tail;
  byGuide.set(guide, corridor);
  return corridor;
}

function makeCorridor(track, guide, poly, closed, branch, relax = true) {
  const road = makePolylineSampler(poly, closed);
  const len = Math.max(1, road.len);
  const n = closed ? Math.max(3, Math.round(len / CORRIDOR_DS)) : Math.max(2, Math.ceil(len / CORRIDOR_DS) + 1);
  const ds = closed ? len / n : len / (n - 1);
  const sampler = makeGuideSampler(relax ? relaxedGuide(road, closed, n, ds) : plainGuide(road, n, ds), closed, n, ds, len);
  const cache = new Array(n);
  const station = (iIn) => {
    const i = closed ? ((iIn % n) + n) % n : clamp(iIn, 0, n - 1);
    let st = cache[i];
    if (!st) {
      st = buildStation(track, sampler, closed, i * ds);
      st.index = i;
      cache[i] = st;
    }
    return st;
  };
  const corridor = {
    guide, closed, len, n, ds, branch, sampler,
    station,
    /** Nearest station index at arc length s. */
    indexAt: (s) => (closed ? Math.round(s / ds) : clamp(Math.round(s / ds), 0, n - 1)),
    stationAtS: (s) => station(closed ? Math.round(s / ds) : clamp(Math.round(s / ds), 0, n - 1)),
  };
  return corridor;
}

/**
 * Arc length of the car along a guide: main loop from racer.trackT (its own progress), a branch
 * from the nearest branch point. Returns { s, lat } in the guide's frame.
 */
export function guidePosition(track, guide, x, y, hint = {}) {
  const c = guideCorridor(track, guide);
  let s;
  if (guide < 0) {
    s = (Number.isFinite(hint.trackT) ? hint.trackT : track.findClosestSpline(x, y, hint.splineIdx ?? -1).t) * c.len;
  } else {
    const bc = track.findClosestBranchPoint(c.branch, x, y, hint.branchHintIdx ?? -1);
    s = bc.u * c.len;
  }
  // Refine to the corridor's own polyline (the runtime spline snaps to its sample points).
  for (let k = 0; k < 3; k++) {
    const p = c.sampler.at(s);
    s += ((x - p.x) * p.tx + (y - p.y) * p.ty) * (p.rate ?? 1);
    if (!c.closed) s = clamp(s, 0, c.len);
  }
  const p = c.sampler.at(s);
  return { s: c.closed ? ((s % c.len) + c.len) % c.len : s, lat: (x - p.x) * p.nx + (y - p.y) * p.ny };
}

/**
 * Walk a guide ahead: the station `d` wu past arc length `s0` (backwards when dir < 0, main loop
 * only). Past a branch's end the walk carries on along the main loop from the branch's exit.
 * Returns { st, guide, s }.
 */
export function walkGuide(track, guide, s0, d, dir = 1) {
  if (guide < 0) {
    const c = guideCorridor(track, -1);
    const s = s0 + d * dir;
    return { st: c.stationAtS(s), guide: -1, s: ((s % c.len) + c.len) % c.len };
  }
  const c = guideCorridor(track, guide);
  const s = s0 + d;
  if (s <= c.len) return { st: c.stationAtS(s), guide, s };
  const main = guideCorridor(track, -1);
  const sm = c.branch.exitT * main.len + (s - c.len);
  return { st: main.stationAtS(sm), guide: -1, s: ((sm % main.len) + main.len) % main.len };
}

/** Lateral of a station's band of `kind` nearest `lat`, or null. */
export function nearestBand(st, kind, lat) {
  let best = null;
  let bestD = Infinity;
  for (const b of st.bands) {
    if (b.kind !== kind) continue;
    const d = lat < b.lo ? b.lo - lat : lat > b.hi ? lat - b.hi : 0;
    if (d < bestD) { bestD = d; best = b; }
  }
  return best;
}

/** Surface (SURFACE_TYPES) of the cell at `lat` on a station (clamped to its scan). */
export function stationSurfaceAt(st, lat) {
  const k = clamp(Math.round(lat / CORRIDOR_CELL) + st.reach, 0, st.surf.length - 1);
  return st.surf[k];
}

/** Largest height step (rise per wu) between cells crossing from lateral a to b on a station. */
export function stationLateralStep(st, a, b) {
  let k0 = Math.round(Math.min(a, b) / CORRIDOR_CELL) + st.reach;
  let k1 = Math.round(Math.max(a, b) / CORRIDOR_CELL) + st.reach;
  k0 = clamp(k0, 0, st.h.length - 1);
  k1 = clamp(k1, 0, st.h.length - 1);
  let worst = 0;
  const up = b >= a ? 1 : -1;
  for (let k = k0; k < k1; k++) {
    // Rise in the direction of travel across the road.
    const rise = (st.h[k + 1] - st.h[k]) * up / CORRIDOR_CELL;
    if (rise > worst) worst = rise;
  }
  return worst;
}
