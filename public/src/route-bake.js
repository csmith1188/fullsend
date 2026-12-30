// Baked route costs: what every route of a map costs the four benchmark builds, measured once
// (npm run bake-routes, the map editor's save, generate-assets) and stored on each branch in
// track-data.js as `bake`. The AI reads these numbers and scales them to its own build at race
// time (ai.js evaluateBranchDesirability) instead of sampling the terrain while it races, so its
// route choice is the same every lap and every race.
//
// Road statistics (SEG_COLS, for the editor and the AI's ridge rule): one station every BAKE_SPACING
// wu along the route, on five lines across the road (the centre line and four parallels out to
// BAKE_LINE_REACH of the usable half width), summarised per segment of about BAKE_SEGMENT wu: length,
// surface mix, height variance, grades, roughness, turning, lateral spread and narrow-ridge stall.
// Build rows (BUILD_COLS): the line the build really drives along the route (planRouteLine in
// ai/line-planner.js: the racing-line planner's corridor stations, candidates and edge prices over
// the whole route, with the flight predictor's crest landings), per segment: seconds, integrity
// damage and stall seconds, and that line's own length, surface mix, roughness, steepest climb,
// boostable runway and mean lateral. The AI evaluates its own build the same way at race time
// (routeRowsForSpec); the stored benchmark rows are for tools and the fallback.
//
// A bake is valid only for the inputs in its key (routeBakeKey): bake version, physics revision,
// benchmark templates, spline geometry, structures and the decoded surface / height / water
// buffers. A stale or missing bake is rebaked in memory (deterministic, so server and client agree).
// Isomorphic: no window, document or Node APIs.

import { MAPS, SURFACE_TYPES } from './track-data.js';
import { driveSurfaceFor } from './track.js';
import { contactHeight } from './sim/terrain-contact.js';
import { VEHICLES, applyBuildToSpec } from './config.js';
import { computeBuildStats } from './parts-data.js';
import { getTemplateById, instantiateTemplateBuild } from './vehicle-templates.js';
import {
  terrainRoughness,
  materialFor,
  mechOf,
  effectiveHandlingFor,
  handlingSurfaceKind,
  sampleFootprint,
  geometryDamageRates,
  abrasionRate,
  predictFlight,
  landingDamage,
  contactGravity,
  CONTACT_DROOP,
  LIFT_FACTOR_MAX,
  MASS_MIN,
  MASS_MAX,
  drivelineFromSpec,
} from './physics.js';
import { sustainedSpeed, cornerSpeedForCurvature } from './sim/route-model.js';
import { PHYSICS_REVISION } from './sim/constants.js';
import { planRouteLine, PLAN_CORNER_USE } from './ai/line-planner.js';
import { guideCorridor, groundKey } from './ai/corridor.js';

/** Bump when the bake's sampling or output changes: every stored bake goes stale. */
export const BAKE_VERSION = 2;
/** wu between stations along a route. */
export const BAKE_SPACING = 4;
/** Target segment length (wu) the stations are summarised over. */
export const BAKE_SEGMENT = 48;
/** The five lines across the road, as fractions of the outer line's offset. */
export const BAKE_LINE_FRACS = [-1, -0.5, 0, 0.5, 1];
// Outer lines sit at this share of the usable half width (road edge, at most 6 wu inside the wall).
const BAKE_LINE_REACH = 0.85;

/** Columns of one segment summary row. */
export const SEG_COLS = ['len', 'pav', 'trk', 'dirt', 'rock', 'other', 'hStd', 'gUp', 'gDn', 'rough', 'turn', 'spread', 'ridge'];
/**
 * Columns of one build row: seconds, integrity damage, stall seconds (excluding the ridge column),
 * then the build's chosen line through the segment: its length (wu), surface shares (paved, dirt
 * track, dirt, rock, other), mean roughness, steepest climb grade, boostable runway (wu where the
 * line allows the build's boosted speed: no stall, crest or bend it must slow for) and mean lateral.
 */
export const BUILD_COLS = ['t', 'dmg', 'stall', 'len', 'pav', 'trk', 'dirt', 'rock', 'other', 'rough', 'gUp', 'run', 'lat'];
export const SEG = Object.freeze(Object.fromEntries(SEG_COLS.map((c, i) => [c, i])));
export const BUILD = Object.freeze(Object.fromEntries(BUILD_COLS.map((c, i) => [c, i])));

/** The four benchmark builds the bake measures, one per chassis. */
export const ROUTE_ARCHETYPES = [
  { id: 'street', template: 'benchmark_street_car', chassisId: 'cars', body: 'car' },
  { id: 'rally', template: 'benchmark_rally_compact', chassisId: 'compact_2dr', body: 'suv' },
  { id: 'suv', template: 'benchmark_trail_suv', chassisId: 'suv_4dr', body: 'cherokee' },
  { id: 'truck', template: 'benchmark_lifted_truck', chassisId: 'truck', body: 'truck' },
];
const BODY_ARCHETYPE = { car: 'street', suv: 'rally', cherokee: 'suv', truck: 'truck', minivan: 'suv' };

// ---------------------------------------------------------------------------
// Rules shared with the driving code in ai.js.
// ---------------------------------------------------------------------------

/** Heading change over the look window the bot brakes for. */
export const SHARP_CORNER = 0.34;
/** wu: the launch slope behind a lip is taken over 3 planner steps. */
export const CREST_SLOPE_SPAN = 18;
/** wu past the lip where contact is tested. */
export const CREST_CONTACT_PROBES = [3.5, 7, 10.5, 14];

/** Integrity a bot will risk on one obstacle or crest: a little while healthy, less as it wears. */
export function damageBudget(integrity) {
  return Math.max(1.0, (integrity - 30) * 0.08);
}

/**
 * The driving code's corner speed: what a bot slows to for a corner of `sharpness` (heading change
 * over its look window) on this surface and path width. Used by the driving code and the bake
 * alike, so routes are priced at the speed the bot really takes their corners.
 */
export function aiCornerSpeed(spec, surface, liftFactor, isRain, sharpness, branchHalfW, skill = 1) {
  const effHnd = effectiveHandlingFor(spec, handlingSurfaceKind(surface, { isRain }), liftFactor);
  const paved = surface === SURFACE_TYPES.PAVEMENT || surface === SURFACE_TYPES.START_FINISH
    || surface === SURFACE_TYPES.BOOST || surface === SURFACE_TYPES.PIT_STRIP;
  const lowFloor = (isRain && paved) || surface === SURFACE_TYPES.DIRT_TRACK;
  const widthScale = branchHalfW !== null && branchHalfW !== undefined ? clamp(branchHalfW / 38, 0.68, 0.95) : 1.0;
  const hairpinScale = sharpness > 0.95 ? 0.60 : (sharpness > 0.68 ? 0.76 : 1.0);
  return 138 * clamp(effHnd, lowFloor ? 0.62 : 0.82, 1.42) * widthScale * hairpinScale * clamp(skill, 0.95, 1.08);
}

// ---------------------------------------------------------------------------
// Bake constants.
// ---------------------------------------------------------------------------

// A clean AI run averages below its equilibrium speed (traffic, lines, throttle feathering).
const ROUTE_RUN_FRACTION = 0.88;
// A step the racer step's face rule would stop (a mound flank, a ledge): the car stops and has to
// find another way. Seconds, counted as stall.
const ROUTE_FACE_STALL = 4;
// Stall and ridge seconds are per this many wu of road (the old 24 wu station spacing).
const STALL_REF_SPACING = 24;
// Turning at each station is measured over this window, whatever the spacing.
const CORNER_WINDOW = 48;
// Grade change that counts toward roughness is measured over this distance (wu).
const PITCH_SPAN = 24;
// A path is exposed where the ground EXPOSURE_REACH wu past both edges lies more than EXPOSURE_DROP
// below it and one side falls out of bounds or into a wall: a ridge. Narrower than
// EXPOSED_MIN_HALF_WIDTH, no build holds its crown at racing speed.
const EXPOSURE_REACH = 10;
const EXPOSURE_DROP = 8;
const EXPOSED_MIN_HALF_WIDTH = 16;
// Seconds per point of integrity in the best-line search (the AI prices wear at race time). Measured
// with ai-lab (5 branch maps x 4 benchmarks x 2 seeds, route rows against the sections the bots
// really drove): 0.16 predicted section time and damage best (0.04 / 0.08 / 0.32 no better). The
// search pays more than the live planner's wear price because its line is a whole route long:
// it cannot steer round the rough patch it meets later.
const SEARCH_DAMAGE_SEC = 0.16;
const V_MIN = 18;

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

function wrapAngle(a) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function round(v, digits) {
  if (!Number.isFinite(v)) return 0;
  const f = 10 ** digits;
  const r = Math.round(v * f) / f;
  return Object.is(r, -0) ? 0 : r;
}

// ---------------------------------------------------------------------------
// Benchmark builds.
// ---------------------------------------------------------------------------

const archetypeCache = new Map();

/** Archetype id for a racer spec, by its chassis body. */
export function routeArchetypeFor(spec) {
  return BODY_ARCHETYPE[spec && spec.body] || 'suv';
}

/** Racer spec of a benchmark build, rebuilt when its template changes (Garage Studio reload). */
export function routeArchetypeSpec(id) {
  const arch = ROUTE_ARCHETYPES.find((a) => a.id === id) || ROUTE_ARCHETYPES[2];
  const tpl = getTemplateById(arch.template);
  const sig = tpl ? JSON.stringify([tpl.chassisId, tpl.quality, tpl.required, tpl.options]) : 'none';
  const hit = archetypeCache.get(arch.id);
  if (hit && hit.sig === sig) return hit.spec;
  const spec = tpl
    ? applyBuildToSpec(VEHICLES[0], computeBuildStats(instantiateTemplateBuild(tpl)))
    : { ...VEHICLES[0], body: arch.body };
  archetypeCache.set(arch.id, { sig, spec });
  return spec;
}

// Reference ground for routeVulnerability: rough footprints, belly humps, harsh materials and
// two hard landings at a typical offroad pace.
const VULN_FOOTPRINTS = [{ roughness: 0.4, kink: 0 }, { roughness: 0.8, kink: -0.4 }, { roughness: 0.2, kink: -1.0 }];
const VULN_SPEED = 110;
const VULN_LANDINGS = [70, 100];

/**
 * Integrity a build loses on a fixed set of reference ground (the racer step's geometry damage,
 * abrasion and landing rules with this build's lift, armour, damping, skid and travel). The AI
 * scales a benchmark build's baked damage by the ratio of its own to the benchmark's.
 */
export function routeVulnerability(spec) {
  const lift = clamp(spec.liftFactor ?? 0.5, 0, LIFT_FACTOR_MAX);
  const liftMitigation = 1.0 - clamp(spec.liftArmor ?? (lift * 0.78), 0, 0.92);
  const impactMitigation = 1.0 - clamp(spec.impactArmor ?? 0, 0, 0.70);
  const wearArmor = clamp(spec.wearArmor ?? 0, 0, 0.70);
  const skid = mechOf(spec, 'skid');
  const damping = mechOf(spec, 'damping');
  const travel = mechOf(spec, 'travel');
  let sum = 0;
  for (const fp of VULN_FOOTPRINTS) {
    const geo = geometryDamageRates(fp, VULN_SPEED, lift);
    sum += geo.rough * damping + geo.scrape * (1 - skid) * (1 - wearArmor);
  }
  sum += (abrasionRate(materialFor(SURFACE_TYPES.ROCKS).abrasion, VULN_SPEED)
    + abrasionRate(materialFor(SURFACE_TYPES.DIRT).abrasion, VULN_SPEED)) * liftMitigation;
  for (const impact of VULN_LANDINGS) sum += landingDamage(impact, lift, impactMitigation, travel);
  return sum;
}

// ---------------------------------------------------------------------------
// Route geometry: an interpolated polyline (the runtime splines snap to their sample points).
// ---------------------------------------------------------------------------

function routePolyline(track, branch, isBranch) {
  if (isBranch) {
    return branch.pts.map((p) => ({
      x: p.x, y: p.y,
      halfWidth: Number.isFinite(p.halfWidth) ? p.halfWidth : branch.halfWidth,
      wallOffset: Number.isFinite(p.wallOffset) ? p.wallOffset : branch.wallOffset,
    }));
  }
  const sp = track.spline;
  const n = sp.length;
  const defHalfW = track.mapDef.trackHalfWidth || 44;
  const defWallOff = track.mapDef.wallOffset || 76;
  const out = [];
  const push = (p) => out.push({
    x: p.x, y: p.y,
    halfWidth: Number.isFinite(p.halfWidth) ? p.halfWidth : defHalfW,
    wallOffset: Number.isFinite(p.wallOffset) ? p.wallOffset : defWallOff,
  });
  let i = branch.entryIdx;
  for (let k = 0; k < n && i !== branch.exitIdx; k++) {
    push(sp[i]);
    i = (i + 1) % n;
  }
  push(sp[branch.exitIdx]);
  if (out.length < 2) push(sp[(branch.exitIdx + 1) % n]);
  return out;
}

function makeSampler(poly) {
  const m = poly.length;
  const cum = new Float64Array(m);
  for (let i = 1; i < m; i++) cum[i] = cum[i - 1] + Math.hypot(poly[i].x - poly[i - 1].x, poly[i].y - poly[i - 1].y);
  const len = cum[m - 1];
  // Vertex tangents from the neighbours (as buildBranchSpline has them), blended between vertices.
  const tan = poly.map((p, i) => {
    const a = poly[Math.max(0, i - 1)];
    const b = poly[Math.min(m - 1, i + 1)];
    const d = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    return [(b.x - a.x) / d, (b.y - a.y) / d];
  });
  const at = (s) => {
    const ss = clamp(s, 0, len);
    let lo = 0;
    let hi = m - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (cum[mid] <= ss) lo = mid;
      else hi = mid;
    }
    const segLen = cum[hi] - cum[lo];
    const f = segLen > 1e-9 ? (ss - cum[lo]) / segLen : 0;
    const a = poly[lo];
    const b = poly[hi];
    let tx = tan[lo][0] + (tan[hi][0] - tan[lo][0]) * f;
    let ty = tan[lo][1] + (tan[hi][1] - tan[lo][1]) * f;
    const tl = Math.hypot(tx, ty) || 1;
    tx /= tl;
    ty /= tl;
    return {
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

function pathExposedAt(track, x, y, nx, ny, halfWidth) {
  const h = contactHeight(track, x, y);
  const r = halfWidth + EXPOSURE_REACH;
  const ax = x + nx * r;
  const ay = y + ny * r;
  const bx = x - nx * r;
  const by = y - ny * r;
  if (!(h - contactHeight(track, ax, ay) > EXPOSURE_DROP && h - contactHeight(track, bx, by) > EXPOSURE_DROP)) return false;
  // A car that slips off a crown onto ground it can drive on lands and carries on (the landing is
  // priced by the damage model); only a drop out of bounds or into a wall ends the run.
  const fatal = (sx, sy) => {
    const s = track.getSurfaceAt(sx, sy);
    return s === SURFACE_TYPES.OUT_OF_BOUNDS || s === SURFACE_TYPES.WALL;
  };
  return fatal(ax, ay) || fatal(bx, by);
}

/** Build-independent stations of one route (branch or the main span it bypasses). */
function sampleRoute(track, branch, isBranch) {
  const S = makeSampler(routePolyline(track, branch, isBranch));
  const len = Math.max(1, S.len);
  const n = Math.max(3, Math.ceil(len / BAKE_SPACING) + 1);
  const ds = len / (n - 1);
  const pitchBack = Math.max(1, Math.round(PITCH_SPAN / ds));
  const total = Math.max(1, track.totalLength);
  // Heading ahead of the route: past its end the car is back on the main road after the exit.
  const headingAt = (s) => (s <= len ? S.at(s).heading : track.sampleAtT(branch.exitT + (s - len) / total).heading);
  const fp = {};
  const stations = [];
  for (let i = 0; i < n; i++) {
    const s = i * ds;
    const pt = S.at(s);
    const turn = Math.abs(wrapAngle(S.at(s + CORNER_WINDOW / 2).heading - S.at(s - CORNER_WINDOW / 2).heading));
    const halfW = pt.halfWidth;
    const reach = Math.max(4, Math.min(halfW, pt.wallOffset - 6)) * BAKE_LINE_REACH;
    const back = i >= pitchBack ? stations[i - pitchBack].probes : null;
    const probes = BAKE_LINE_FRACS.map((fr, p) => {
      const lat = fr * reach;
      const x = pt.x + pt.nx * lat;
      const y = pt.y + pt.ny * lat;
      const raw = track.getSurfaceAt(x, y);
      const surf = driveSurfaceFor(track, raw);
      const h = contactHeight(track, x, y);
      if (raw === SURFACE_TYPES.WALL || raw === SURFACE_TYPES.OUT_OF_BOUNDS) return { lat, x, y, h, surf, valid: false };
      // The racer step's own footprint: grade and cross slope on the support surface.
      sampleFootprint(track, x, y, pt.tx, pt.ty, pt.nx, pt.ny, fp);
      const grade = clamp(fp.supportGrade, -0.85, 0.85);
      const prevGrade = back && back[p].valid ? back[p].grade : grade;
      const pitchChange = Math.max(0, Math.abs(grade - prevGrade) - 0.04);
      return {
        lat, x, y, h, surf, valid: true, grade,
        roughT: terrainRoughness(Math.abs(fp.cross), Math.abs(grade), pitchChange),
        fp: { roughness: fp.roughness, kink: fp.kink },
        tx: pt.tx, ty: pt.ty,
      };
    });
    stations.push({
      s, turn, halfW, probes,
      ridge: halfW < EXPOSED_MIN_HALF_WIDTH && pathExposedAt(track, pt.x, pt.y, pt.nx, pt.ny, halfW),
    });
  }
  return { len, n, ds, stations, headingAt, isBranch };
}

// ---------------------------------------------------------------------------
// One build on one route: best line, speeds, damage, stalls per station.
// ---------------------------------------------------------------------------

/** Landing damage of the lip at `probe` at speed v (0 when the car stays down). */
function lipDropCost(track, probe, spec, lift, impactMitigation, travel, cda, mass, v) {
  const gContact = contactGravity(spec, v);
  const groundAt = (dd) => contactHeight(track, probe.x + probe.tx * dd, probe.y + probe.ty * dd);
  const h0 = groundAt(0);
  const approach = clamp((h0 - groundAt(-CREST_SLOPE_SPAN)) / CREST_SLOPE_SPAN, -1, 1);
  let leaves = false;
  for (const dd of CREST_CONTACT_PROBES) {
    const t = dd / Math.max(1, v);
    if (groundAt(dd) < h0 + v * approach * t - 0.5 * gContact * t * t - CONTACT_DROOP) { leaves = true; break; }
  }
  if (!leaves) return 0;
  const flight = predictFlight({ z0: h0, vz0: v * approach, vh0: v, groundAt, cda, mass, maxT: 3, contactAccel: gContact });
  if (!flight.released) return 0;
  return landingDamage(flight.impact, lift, impactMitigation, travel);
}

/** Plan chain and length of one side of a branch: the branch itself, or the main span it bypasses. */
function routeChain(track, branchIdx, isBranch) {
  const main = guideCorridor(track, -1);
  const branch = track.branches[branchIdx];
  const s0 = branch.entryT * main.len;
  if (isBranch) return { chain: { guide: -1, s0, dir: 1, enter: branchIdx }, length: guideCorridor(track, branchIdx).len };
  return { chain: { guide: -1, s0, dir: 1, enter: -1 }, length: Math.max(1, branch.mainSpanT * main.len) };
}

// A boostable stage carries the boosted speed through its bend at least this share of the way.
const RUN_BOOST_SHARE = 0.8;

/**
 * Build rows (BUILD_COLS) of one side of a branch for `spec`, over `nSeg` equal segments: the
 * line planRouteLine finds for this build, its seconds, damage and stalls, and what it drives on.
 */
function routeLip(track, spec) {
  const lift = clamp(spec.liftFactor ?? 0.5, 0, LIFT_FACTOR_MAX);
  const impactMitigation = 1.0 - clamp(spec.impactArmor ?? 0, 0, 0.70);
  const travel = mechOf(spec, 'travel');
  const driveline = drivelineFromSpec(spec);
  const cda = driveline.cda ?? spec.cda ?? 1;
  const mass = clamp(driveline.mass ?? spec.mass ?? 1, MASS_MIN, MASS_MAX);
  const budget = damageBudget(100);
  // A crest: landing damage at the speed the car holds there; over the damage budget the car
  // lifts to the fastest speed that keeps the landing inside it (as the driving code does).
  const lip = (node, st, vRun) => {
    const probe = { x: node.x, y: node.y, tx: st.tx, ty: st.ty };
    const at = (v) => lipDropCost(track, probe, spec, lift, impactMitigation, travel, cda, mass, v);
    const d = at(vRun);
    if (!(d > 0)) return null;
    if (d <= budget) return { lip: d, safe: Infinity };
    if (at(20) > budget) return { lip: at(20), safe: 20 };
    let lo = 20;
    let hi = vRun;
    for (let k = 0; k < 8; k++) {
      const m = (lo + hi) / 2;
      if (at(m) <= budget) lo = m;
      else hi = m;
    }
    return { lip: at(lo), safe: lo };
  };
  return lip;
}

function routeLineRows(track, branchIdx, isBranch, spec, nSeg) {
  const { chain, length } = routeChain(track, branchIdx, isBranch);
  const line = planRouteLine(track, spec, chain, length, { wearSec: SEARCH_DAMAGE_SEC, isRain: Boolean(track.isRain), lip: routeLip(track, spec) });
  const segLen = length / nSeg;
  const acc = Array.from({ length: nSeg }, () => ({ t: 0, dmg: 0, stall: 0, len: 0, pav: 0, trk: 0, dirt: 0, rock: 0, other: 0, rough: 0, gUp: 0, run: 0, lat: 0 }));
  if (!line) {
    // No line gets through: crawl and stall the whole way.
    for (const r of acc) {
      r.t = segLen / V_MIN;
      r.stall = ROUTE_FACE_STALL * (segLen / STALL_REF_SPACING);
      r.len = segLen;
      r.other = segLen;
    }
  } else {
    for (let k = 0; k < line.K; k++) {
      const r = acc[Math.min(nSeg - 1, Math.max(0, Math.floor((line.d[k] - line.step / 2) / segLen)))];
      const L = line.L[k];
      const surf = line.surf[k];
      r.t += line.t[k];
      r.dmg += line.dmg[k];
      r.stall += line.stall[k];
      r.len += L;
      if (PAVED.has(surf)) r.pav += L;
      else if (surf === SURFACE_TYPES.DIRT_TRACK) r.trk += L;
      else if (surf === SURFACE_TYPES.DIRT) r.dirt += L;
      else if (surf === SURFACE_TYPES.ROCKS) r.rock += L;
      else r.other += L;
      r.rough += line.rough[k] * L;
      r.gUp = Math.max(r.gUp, line.grade[k]);
      r.lat += line.lat[k] * L;
      const vB = line.vBoost[k];
      if (!(line.stall[k] > 0) && !(line.lip[k] > 0) && vB > 0
        && cornerSpeedForCurvature(spec, surf, line.turn[k] / Math.max(4, L) / PLAN_CORNER_USE) >= vB * RUN_BOOST_SHARE) r.run += L;
    }
  }
  return acc.map((r) => {
    const len = Math.max(1e-6, r.len);
    return [
      round(r.t, 3), round(r.dmg, 2), round(r.stall, 2), round(r.len, 1),
      round(r.pav / len, 2), round(r.trk / len, 2), round(r.dirt / len, 2), round(r.rock / len, 2), round(r.other / len, 2),
      round(r.rough / len, 3), round(Math.max(0, r.gUp), 3), round(r.run, 1), round(r.lat / len, 1),
    ];
  });
}

// ---------------------------------------------------------------------------
// Segment summaries.
// ---------------------------------------------------------------------------

const PAVED = new Set([SURFACE_TYPES.PAVEMENT, SURFACE_TYPES.START_FINISH, SURFACE_TYPES.BOOST, SURFACE_TYPES.PIT_STRIP]);

function segmentBounds(route) {
  const nSeg = Math.max(1, Math.round(route.len / BAKE_SEGMENT));
  const segLen = route.len / nSeg;
  const segOfS = (s) => Math.min(nSeg - 1, Math.max(0, Math.floor(s / segLen)));
  return { nSeg, segLen, segOfS };
}

function summarizeRoute(route) {
  const { stations, ds } = route;
  const { nSeg, segLen, segOfS } = segmentBounds(route);
  const P = BAKE_LINE_FRACS.length;
  const acc = Array.from({ length: nSeg }, () => ({
    probes: 0, pav: 0, trk: 0, dirt: 0, rock: 0, other: 0,
    hSum: 0, hSq: 0, hN: 0, rough: 0, roughN: 0, turn: 0, stn: 0, spread: 0, ridge: 0,
    lineUp: new Array(P).fill(-Infinity), lineDn: new Array(P).fill(-Infinity), lineOk: new Array(P).fill(true),
    anyUp: -Infinity, anyDn: -Infinity,
  }));
  for (const stn of stations) {
    const a = acc[segOfS(stn.s)];
    a.stn += 1;
    a.turn += stn.turn;
    if (stn.ridge) a.ridge += ROUTE_FACE_STALL * (ds / STALL_REF_SPACING);
    let sh = 0;
    let shSq = 0;
    let sn = 0;
    stn.probes.forEach((pr, p) => {
      a.probes += 1;
      if (PAVED.has(pr.surf)) a.pav += 1;
      else if (pr.surf === SURFACE_TYPES.DIRT_TRACK) a.trk += 1;
      else if (pr.surf === SURFACE_TYPES.DIRT) a.dirt += 1;
      else if (pr.surf === SURFACE_TYPES.ROCKS) a.rock += 1;
      else a.other += 1;
      if (!pr.valid) { a.lineOk[p] = false; return; }
      a.hSum += pr.h;
      a.hSq += pr.h * pr.h;
      a.hN += 1;
      sh += pr.h;
      shSq += pr.h * pr.h;
      sn += 1;
      a.rough += pr.roughT;
      a.roughN += 1;
      a.lineUp[p] = Math.max(a.lineUp[p], pr.grade);
      a.lineDn[p] = Math.max(a.lineDn[p], -pr.grade);
      a.anyUp = Math.max(a.anyUp, pr.grade);
      a.anyDn = Math.max(a.anyDn, -pr.grade);
    });
    if (sn > 1) a.spread += Math.sqrt(Math.max(0, shSq / sn - (sh / sn) ** 2));
  }
  return acc.map((a, k) => {
    const len = k === nSeg - 1 ? route.len - segLen * (nSeg - 1) : segLen;
    const np = Math.max(1, a.probes);
    const mean = a.hN > 0 ? a.hSum / a.hN : 0;
    // Steepest grade on the best line through the segment (a line that hits a wall is unavailable).
    let gUp = Infinity;
    let gDn = Infinity;
    for (let p = 0; p < P; p++) {
      if (!a.lineOk[p] || a.lineUp[p] === -Infinity) continue;
      gUp = Math.min(gUp, a.lineUp[p]);
      gDn = Math.min(gDn, a.lineDn[p]);
    }
    if (gUp === Infinity) {
      gUp = a.anyUp === -Infinity ? 0 : a.anyUp;
      gDn = a.anyDn === -Infinity ? 0 : a.anyDn;
    }
    return [
      round(len, 1),
      round(a.pav / np, 2), round(a.trk / np, 2), round(a.dirt / np, 2), round(a.rock / np, 2), round(a.other / np, 2),
      round(a.hN > 0 ? Math.sqrt(Math.max(0, a.hSq / a.hN - mean * mean)) : 0, 2),
      round(Math.max(0, gUp), 3), round(Math.max(0, gDn), 3),
      round(a.roughN > 0 ? a.rough / a.roughN : 0, 3),
      round(a.stn > 0 ? a.turn / a.stn : 0, 3),
      round(a.stn > 0 ? a.spread / a.stn : 0, 2),
      round(a.ridge, 2),
    ];
  });
}

/**
 * Overall difficulty of a route for one build, 0..1: the share of the route's cost (seconds, plus
 * damage and stalls priced in seconds) above what it would cost at the build's flat pavement speed.
 */
function routeDifficulty(segs, rows, spec) {
  let len = 0;
  let cost = 0;
  for (let k = 0; k < segs.length; k++) {
    len += segs[k][SEG.len];
    cost += rows[k][BUILD.t] + rows[k][BUILD.dmg] * SEARCH_DAMAGE_SEC + rows[k][BUILD.stall] + segs[k][SEG.ridge];
  }
  const ideal = len / Math.max(V_MIN, sustainedSpeed(spec, SURFACE_TYPES.PAVEMENT, 0) * ROUTE_RUN_FRACTION);
  return round(cost > 0 ? clamp(1 - ideal / cost, 0, 1) : 0, 3);
}

function bakeSide(track, branch, isBranch) {
  const route = sampleRoute(track, branch, isBranch);
  const segs = summarizeRoute(route);
  const { nSeg } = segmentBounds(route);
  const branchIdx = track.branches.indexOf(branch);
  const builds = {};
  const diff = {};
  for (const arch of ROUTE_ARCHETYPES) {
    const spec = routeArchetypeSpec(arch.id);
    builds[arch.id] = routeLineRows(track, branchIdx, isBranch, spec, nSeg);
    diff[arch.id] = routeDifficulty(segs, builds[arch.id], spec);
  }
  return { segs, builds, diff };
}

// Per-build rows at race time, keyed by spec identity (a broken part gives the racer a new spec
// object, so stale rows are never read), then by track and side.
const specRowsCache = new WeakMap();
const segCountCache = new WeakMap();

function routeSegCount(track, branchIdx, isBranch) {
  let m = segCountCache.get(track);
  if (!m) { m = new Map(); segCountCache.set(track, m); }
  const key = branchIdx * 2 + (isBranch ? 1 : 0);
  let n = m.get(key);
  if (n === undefined) {
    const len = Math.max(1, makeSampler(routePolyline(track, track.branches[branchIdx], isBranch)).len);
    n = Math.max(1, Math.round(len / BAKE_SEGMENT));
    m.set(key, n);
  }
  return n;
}

/**
 * Build rows (BUILD_COLS) of branch `branchIdx` ('branch' side) or the main span it bypasses
 * ('main') for this racer spec: the same search the bake runs for the benchmark builds, run for
 * the racer's own build. Rows line up with the bake's segments (bake.segs / bake.main).
 */
export function routeRowsForSpec(track, branchIdx, side, spec) {
  let byTrack = specRowsCache.get(spec);
  if (!byTrack) { byTrack = new WeakMap(); specRowsCache.set(spec, byTrack); }
  let m = byTrack.get(track);
  if (!m) { m = new Map(); byTrack.set(track, m); }
  const isBranch = side === 'branch';
  // The ground key keeps rows made in one weather from being read in another (a Track is reused).
  const key = `${groundKey(track)}|${branchIdx * 2 + (isBranch ? 1 : 0)}`;
  let rows = m.get(key);
  if (!rows) {
    rows = routeLineRows(track, branchIdx, isBranch, spec, routeSegCount(track, branchIdx, isBranch));
    m.set(key, rows);
  }
  return rows;
}

/**
 * The line this build drives round the main loop, from the same search as the route rows (ground,
 * faces, crests at the speed it holds, priced at SEARCH_DAMAGE_SEC): { len, step, cum, gain, tB }
 * with cum[k] the damage over the first k stages (k * step wu), gain[k] what a second of boost
 * saves on stage k (boosted / unboosted held speed less one, both capped by the line's own corner
 * there; 0 on a pit strip, a stall or a crest) and tB[k] the seconds it spends boosting there.
 * Null when no line gets round. Cached per spec object, like the rows.
 */
const lapWearCache = new WeakMap();
export function lapWearProfile(track, spec) {
  let byTrack = lapWearCache.get(spec);
  if (!byTrack) { byTrack = new WeakMap(); lapWearCache.set(spec, byTrack); }
  let byGround = byTrack.get(track);
  if (!byGround) { byGround = new Map(); byTrack.set(track, byGround); }
  const g = groundKey(track);
  if (byGround.has(g)) return byGround.get(g);
  const len = guideCorridor(track, -1).len;
  let out = null;
  if (len > 0) {
    const line = planRouteLine(track, spec, { guide: -1, s0: 0, dir: 1, enter: -1 }, len, { wearSec: SEARCH_DAMAGE_SEC, isRain: Boolean(track.isRain), lip: routeLip(track, spec) });
    if (line) {
      const cum = new Float64Array(line.K + 1);
      const gain = new Float32Array(line.K);
      const tB = new Float32Array(line.K);
      for (let k = 0; k < line.K; k++) {
        cum[k + 1] = cum[k] + Math.max(0, line.dmg[k]);
        const surf = line.surf[k];
        const L = line.L[k];
        const cap = cornerSpeedForCurvature(spec, surf, line.turn[k] / Math.max(4, L) / PLAN_CORNER_USE, { isRain: Boolean(track.isRain) });
        const vH = Math.min(line.vHold[k], cap);
        const vB = Math.min(line.vBoost[k], cap);
        if (!(line.stall[k] > 0) && !(line.lip[k] > 0) && line.raw[k] !== SURFACE_TYPES.PIT_STRIP && vH > 0 && vB > 0) {
          gain[k] = Math.max(0, vB / vH - 1);
          tB[k] = L / vB;
        }
      }
      out = { len, step: line.step, cum, gain, tB };
    }
  }
  byGround.set(g, out);
  return out;
}

/**
 * Integrity the main-loop line takes over `dist` wu from arc length `s0` (lapWearProfile),
 * whole laps included; 0 without a profile.
 */
export function lapWearAhead(profile, s0, dist) {
  if (!profile || !(dist > 0)) return 0;
  const { len, step, cum } = profile;
  const K = cum.length - 1;
  const lap = cum[K];
  const at = (s) => {
    const sw = ((s % len) + len) % len;
    const f = sw / step;
    const k = Math.min(K - 1, Math.floor(f));
    return cum[k] + (cum[k + 1] - cum[k]) * (f - k);
  };
  const laps = Math.floor(dist / len);
  const rest = dist - laps * len;
  let d = at(s0 + rest) - at(s0);
  if (d < 0) d += lap;
  return laps * lap + d;
}

/** Bake one branch and the main span it bypasses. */
export function bakeBranchRoutes(track, branch, key = routeBakeKey(track)) {
  const br = bakeSide(track, branch, true);
  const mn = bakeSide(track, branch, false);
  return {
    v: BAKE_VERSION,
    key,
    segs: br.segs,
    main: mn.segs,
    builds: br.builds,
    mainBuilds: mn.builds,
    diff: br.diff,
    mainDiff: mn.diff,
  };
}

/** Fresh bakes for every branch of the track (ignores stored ones). */
export function bakeTrackRoutes(track) {
  const key = routeBakeKey(track);
  return (track.branches || []).map((br) => bakeBranchRoutes(track, br, key));
}

// ---------------------------------------------------------------------------
// Bake key and lookup.
// ---------------------------------------------------------------------------

function makeHasher() {
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ 0x5bd1e995;
  const byte = (x) => {
    a = Math.imul(a ^ x, 0x01000193) >>> 0;
    b = Math.imul(b ^ x, 0x01000193 + 0x2c) >>> 0;
  };
  const int = (v) => {
    byte(v & 0xff);
    byte((v >>> 8) & 0xff);
    byte((v >>> 16) & 0xff);
    byte((v >>> 24) & 0xff);
  };
  const str = (s) => {
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      byte(c & 0xff);
      byte(c >>> 8);
    }
    byte(0xfe);
  };
  return { byte, int, str, hex: () => a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0') };
}

// JSON with sorted keys and 6-digit numbers: the same text from a JS literal or a JSON file.
function canonical(v) {
  if (v === null || v === undefined) return 'null';
  if (typeof v === 'number') return Number.isFinite(v) ? String(round(v, 6)) : 'null';
  if (typeof v === 'string') return JSON.stringify(v);
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (typeof v === 'object') {
    return `{${Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  }
  return 'null';
}

const pointGeom = (p) => ({ x: p.x, y: p.y, halfWidth: p.halfWidth, wallOffset: p.wallOffset });

const keyCache = new WeakMap();

/**
 * Key of everything a bake depends on. Rain does not change it (the stored bake is the dry one),
 * and neither do the danger values, which the AI reads live.
 */
export function routeBakeKey(track) {
  const hit = keyCache.get(track);
  if (hit) return hit;
  const h = makeHasher();
  h.str(`route-bake v${BAKE_VERSION} ${PHYSICS_REVISION}`);
  for (const arch of ROUTE_ARCHETYPES) {
    const tpl = getTemplateById(arch.template);
    h.str(canonical(tpl ? { c: tpl.chassisId, q: tpl.quality || 'STANDARD', r: tpl.required, o: tpl.options } : arch.id));
  }
  const md = track.mapDef || {};
  h.str(canonical({
    hw: md.trackHalfWidth, wo: md.wallOffset, ss: md.splineSamples,
    cp: (md.controlPoints || []).map(pointGeom),
    br: (md.branches || []).map((b) => ({ hw: b.halfWidth, wo: b.wallOffset, pts: (b.points || []).map(pointGeom) })),
    st: md.structures || [],
  }));
  h.int(track.width || 0);
  h.int(track.height || 0);
  const surf = track.surfaceData;
  if (surf) for (let i = 0; i < surf.length; i++) h.byte(surf[i]);
  h.int(track.heightW || 0);
  h.int(track.heightH || 0);
  const hv = track.heightValues;
  if (hv) for (let i = 0; i < hv.length; i++) h.int(Math.round(hv[i] * 1024));
  // Scenery pools only: the stored bake is the clear-weather one, so storm flood water never changes the key.
  const wl = track.floodActive ? track.baseWaterLevelMap : track.waterLevelMap;
  if (wl) for (let i = 0; i < wl.length; i++) h.int(Math.round(wl[i] * 1024));
  const key = h.hex();
  keyCache.set(track, key);
  return key;
}

function isValidBake(bake, key) {
  if (!bake || bake.v !== BAKE_VERSION || bake.key !== key) return false;
  const ok = (segs, builds) => Array.isArray(segs) && segs.length > 0
    && segs.every((r) => Array.isArray(r) && r.length === SEG_COLS.length)
    && builds && ROUTE_ARCHETYPES.every((a) => Array.isArray(builds[a.id]) && builds[a.id].length === segs.length
      && builds[a.id].every((r) => Array.isArray(r) && r.length === BUILD_COLS.length));
  return ok(bake.segs, bake.builds) && ok(bake.main, bake.mainBuilds);
}

const bakeState = new WeakMap();

function isRaceMap(track) {
  const id = track.mapDef && track.mapDef.id;
  return Boolean(id) && MAPS.some((m) => m.id === id);
}

/**
 * The bake for branch `branchIdx`: the stored one when its key matches this track, otherwise a
 * fresh in-memory bake (and one warning per track for a race map, whose bake should be stored).
 */
export function getRouteBake(track, branchIdx) {
  const branch = track && track.branches ? track.branches[branchIdx] : null;
  if (!branch) return null;
  let st = bakeState.get(track);
  if (!st) {
    st = { bakes: [], warned: false };
    bakeState.set(track, st);
  }
  if (st.bakes[branchIdx]) return st.bakes[branchIdx];
  const key = routeBakeKey(track);
  const stored = branch.def && branch.def.bake;
  let bake = stored;
  if (!isValidBake(stored, key)) {
    if (!st.warned && isRaceMap(track)) {
      console.warn(`[route-bake] ${track.mapDef.id}: stored route bake is missing or stale; baking in memory (run npm run bake-routes).`);
      st.warned = true;
    }
    bake = bakeBranchRoutes(track, branch, key);
  }
  st.bakes[branchIdx] = bake;
  return bake;
}

/**
 * Bake (or load) every branch now, and the route rows of every racer spec given, so a race never
 * bakes or searches a route mid-lap (a part that breaks mid-race gives a new spec, searched then).
 */
export function prepareRouteBakes(track, specs = []) {
  const n = track && track.branches ? track.branches.length : 0;
  for (let i = 0; i < n; i++) {
    getRouteBake(track, i);
    for (const spec of specs) {
      if (!spec) continue;
      routeRowsForSpec(track, i, 'branch', spec);
      routeRowsForSpec(track, i, 'main', spec);
    }
  }
  if (track && track.spline && track.spline.length > 1) for (const spec of specs) if (spec) lapWearProfile(track, spec);
  return n;
}

/** Which stored branch bakes are stale or missing for this track (tools and tests). */
export function staleRouteBakes(track) {
  const key = routeBakeKey(track);
  const out = [];
  (track.branches || []).forEach((br, i) => {
    if (!isValidBake(br.def && br.def.bake, key)) out.push(i);
  });
  return out;
}

/**
 * Digest of what the AI's route choice reads on this track: the bake key and the danger values.
 * Part of the race track digest (race-sim.js computeTrackBufferDigest).
 */
export function routeBakeDigest(track) {
  const h = makeHasher();
  h.str(routeBakeKey(track));
  h.str(canonical({
    main: track.mainDanger ?? 0,
    br: (track.branches || []).map((b) => b.danger ?? 0),
  }));
  return h.hex().slice(0, 8);
}
