// AI racing line inside the legal corridor (corridor.js), main road and branches alike.
//
// A bounded dynamic-programming search over stations ahead of the car. Candidates at each station
// are fixed points across the legal range, the centre of every surface band (a packed-dirt groove,
// a paved strip) and the straight chords from the car to far candidates, so a car can follow a
// winding groove and a truck can drive a straight offroad line through a bend. Everything is
// priced in seconds with the racer step's own models:
//   time      edge length over the speed the car holds there (sustainedSpeed on the node's own
//             surface, grade and roughness) and can corner at (cornerSpeedForCurvature, the full-lock
//             yaw rate of the racer step);
//   damage    geometry damage and abrasion at that speed (the shared damage model) x the wear price;
//   hazards   faces the car cannot climb (sweepFace, an edge the racer step would stop it on), deep
//             water, scenery, structures, live boulders, other cars, pit and branch soft targets,
//             and a small cost for leaving the previous plan (no twitching between near-equal lines).
// The chosen line gets a speed envelope: corner caps, braked backwards (estimateBrakingDecel on the
// node's surface and grade) and driven forwards (longitudinalBudget) from the car's speed.
// Isomorphic and deterministic: no window, document, Node APIs or randomness.

import { SURFACE_TYPES } from '../track-data.js';
import {
  sampleFootprint,
  sweepFace,
  faceClimbSlope,
  FLANK_PROBE,
  geometryDamageRates,
  abrasionRate,
  materialFor,
  mechOf,
  terrainRoughness,
  estimateBrakingDecel,
  boulderImpactDamage,
  LIFT_FACTOR_MAX,
  BOOST_POWER_MULT,
} from '../physics.js';
import { getVehicleHeight } from '../config.js';
import { hasRacerCapability } from '../part-hooks.js';
import { sustainedSpeed, longitudinalBudget, cornerSpeedForCurvature, minRadiusSpeed } from '../sim/route-model.js';
import { guideCorridor, junctionCorridor, wrapAngle, CORRIDOR_CELL, CORRIDOR_DS } from './corridor.js';

/** wu between planning stages near the car (two corridor stations); farther stages are coarser. */
export const PLAN_STEP = 16;
/** Stages at PLAN_STEP, then PLAN_MID_STAGES at 24 wu, then 32 wu. */
export const PLAN_NEAR_STAGES = 8;
export const PLAN_MID_STAGES = 5;
export const PLAN_MIN_HORIZON = 160;
export const PLAN_MAX_HORIZON = 420;
/** Most candidates at one stage. */
export const PLAN_MAX_CANDS = 9;
/** wu kept between a candidate and the corridor's legal edge (about the car's half width). */
export const PLAN_EDGE_CLEARANCE = 8;
/** wu inside the clearance over which a line near the legal edge costs more, and seconds per wu at the edge. */
export const PLAN_EDGE_SOFT = 12;
export const PLAN_EDGE_SEC_PER_WU = 0.012;
/** Fixed points across the legal range at every stage. */
export const PLAN_FIXED_POINTS = 5;
/** Share of the full-lock curvature a line is planned on: the driver's margin. */
export const PLAN_CORNER_USE = 0.85;
/**
 * Window (wu) each side of a point over which the envelope measures curvature: at rest, per wu/s,
 * min, max. The pursuit look-ahead ai.js steers by (PLAN_LOOK_*): pursuit drives a line smoothed
 * over its look-ahead, so a wiggle shorter than that is no corner the car has to slow for.
 */
export const PLAN_KAPPA_WINDOW_BASE = 22;
export const PLAN_KAPPA_WINDOW_GAIN = 0.26;
export const PLAN_KAPPA_WINDOW_MIN = 24;
export const PLAN_KAPPA_WINDOW_MAX = 95;
/** Share of the braking estimate the envelope relies on. */
export const PLAN_BRAKE_USE = 0.9;
/** wu/s: slowest speed any edge is priced at. */
export const PLAN_V_FLOOR = 18;
/** A clean run averages below the equilibrium speed (traffic, feathering): as the route bake. */
export const PLAN_RUN_FRACTION = 0.88;
/** Seconds for an edge the racer step would stop the car on (a face it cannot climb). */
export const PLAN_FACE_SEC = 4;
/** Seconds for scenery or a structure on the line. */
export const PLAN_SCENERY_SEC = 3;
/** Seconds for water deeper than the car can wade (it would drown). */
export const PLAN_DEEP_WATER_SEC = 30;
/** Share of the car's height above which water counts as deep (the racer step drowns it at 0.5). */
export const PLAN_WADE_SHARE = 0.42;
/**
 * Seconds per stage on slick ground (grass, mud) at 150 wu/s, scaled with speed: the car turns and
 * brakes far worse there, which a horizon that ends before the next corner cannot see.
 */
export const PLAN_SLICK_SEC = 0.08;
/**
 * Side slope beside the legal edge: the racer step pushes a moving car down a cross slope at
 * GRAVITY x its sine (clamped at a slope of PLAN_CAMBER_MAX) and grip only damps the slide, so a
 * line along a ridge's flank, with the edge just downhill, drifts off it (a line moved there to pass
 * a boulder, typically). Charged per stage (s per unit of slope above PLAN_CAMBER_FREE), scaled by
 * how little of PLAN_CAMBER_REACH wu is left to the downhill edge: free on the crown and wherever
 * the downhill side has room.
 */
export const PLAN_CAMBER_SEC = 1.0;
export const PLAN_CAMBER_FREE = 0.12;
export const PLAN_CAMBER_MAX = 0.5;
export const PLAN_CAMBER_REACH = 16;
/** Seconds gained over a boost pad. */
export const PLAN_BOOST_PAD_SEC = 0.15;
/** Seconds per wu of distance from the previous plan's line, per stage. */
export const PLAN_COMMIT_SEC_PER_WU = 0.003;
/**
 * Seconds for a node where the car cannot hold even a crawl (it stalls or slides back).
 */
export const PLAN_STALL_SEC = 1.1;
/** Road heading change (rad) between two stages above which segments are checked station by station. */
export const PLAN_MID_TURN = 0.3;
/** How far (wu) past a fork's main-road station a plan into the branch may still start. */
export const PLAN_ENTRY_SLACK = 40;
/** Curvature (1/wu) from which the tightest bend in the horizon gets apex chord candidates. */
export const PLAN_APEX_KAPPA = 0.004;
/** Distance (wu) past the last stage priced at the speed its ground allows. */
export const PLAN_TAIL = 32;
/** Stages (from the car) that pay the commitment cost, fading to nothing at the last. */
export const PLAN_COMMIT_STAGES = 4;
/** Seconds for a car in the way at the predicted time, at zero gap (falls to 0 at PLAN_CAR_GAP). */
export const PLAN_CAR_SEC = 0.6;
/** wu/s below which another car counts as parked: a solid obstacle, not traffic. */
export const PLAN_PARKED_SPEED = 6;
export const PLAN_CAR_GAP = 13;
/** Same radius resolveBoulderCollisions uses for a racer. */
const RACER_RADIUS = 4.75;
/** Measured share of boulders passed within racer + boulder radius + 6 wu that a bot hits (ai.js). */
const BOULDER_HIT_RATE = 0.36;

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

/** Distance (wu) of plan stage k (1-based) from the plan's start, before anchoring (stageDistances). */
export function stageDistance(k) {
  if (k <= PLAN_NEAR_STAGES) return k * PLAN_STEP;
  const near = PLAN_NEAR_STAGES * PLAN_STEP;
  if (k <= PLAN_NEAR_STAGES + PLAN_MID_STAGES) return near + (k - PLAN_NEAR_STAGES) * 24;
  return near + PLAN_MID_STAGES * 24 + (k - PLAN_NEAR_STAGES - PLAN_MID_STAGES) * 32;
}

/** Stages needed to plan `horizon` wu ahead. */
export function stagesFor(horizon) {
  let k = 3;
  while (stageDistance(k) < horizon) k++;
  return k;
}

/**
 * Distances (wu from the plan's start) of the stages that plan `horizon` wu ahead, spaced as
 * stageDistance but anchored to the road: each stage sits on a multiple of its spacing in the arc
 * length `anchor` + d (the chain's own arc length times its direction). Successive plans then
 * share their stations instead of sampling a bend at points that slide with the car (which moved
 * the corner caps, and so the speed envelope, by tens of wu/s from one replan to the next).
 * `maxCount` stops early (a previous plan's first stages).
 */
export function stageDistances(horizon, anchor = 0, maxCount = Infinity) {
  const ds = [];
  const onGrid = (step, from) => Math.ceil((anchor + from) / step - 1e-9) * step - anchor;
  const done = () => ds.length >= maxCount || (ds.length >= 3 && ds[ds.length - 1] >= horizon);
  let d = onGrid(PLAN_STEP, PLAN_STEP / 2);
  for (let k = 0; k < PLAN_NEAR_STAGES && !done(); k++, d += PLAN_STEP) ds.push(d);
  if (!done()) d = onGrid(24, ds[ds.length - 1] + 12);
  for (let k = 0; k < PLAN_MID_STAGES && !done(); k++, d += 24) ds.push(d);
  if (!done()) d = onGrid(32, ds[ds.length - 1] + 16);
  for (; !done(); d += 32) ds.push(d);
  return ds;
}

function distSqToSegment(px, py, ax, ay, bx, by) {
  const vx = bx - ax;
  const vy = by - ay;
  const wx = px - ax;
  const wy = py - ay;
  const len2 = vx * vx + vy * vy;
  if (len2 <= 1e-9) return wx * wx + wy * wy;
  const t = clamp((wx * vx + wy * vy) / len2, 0, 1);
  const dx = px - (ax + vx * t);
  const dy = py - (ay + vy * t);
  return dx * dx + dy * dy;
}

// ---------------------------------------------------------------------------
// Walking the guide: main loop, a branch, or the main loop into a branch being entered.
// ---------------------------------------------------------------------------

/**
 * The station `d` wu along a plan chain from its start: { guide, s0, dir, enter }.
 * guide -1 walks the main loop (dir -1 backwards); with `enter` >= 0 it turns into that branch at
 * the branch's entry. A branch carries on along the main loop past its exit. The stretch either
 * side of a fork or merge is walked on its junction corridor (junctionCorridor), whose stations
 * turn with the line across the corner; arc length still counts as the roads' own.
 * Returns { st, guide, s, corridor }.
 */
export function walkChain(track, chain, d) {
  const { guide, s0, dir = 1, enter = -1 } = chain;
  const main = guideCorridor(track, -1);
  if (guide < 0) {
    if (enter >= 0 && dir > 0) {
      const br = track.branches[enter];
      const sEntry = br.entryT * main.len;
      let toEntry = sEntry - s0;
      if (toEntry < -main.len / 2) toEntry += main.len;
      else if (toEntry > main.len / 2) toEntry -= main.len;
      // A car a little past the fork's station on the main road (on the branch side of it) turns in at once.
      if (toEntry >= -PLAN_ENTRY_SLACK) {
        const jc = junctionCorridor(track, enter, 'entry');
        if (d >= toEntry + jc.tail) return walkChain(track, { guide: enter, s0: 0, dir: 1, enter: -1 }, d - toEntry);
        if (d >= toEntry - jc.mainLen) {
          const js = (d - (toEntry - jc.mainLen)) * (jc.len / jc.span);
          return { st: jc.stationAtS(js), guide: jc.guide, s: js, corridor: jc };
        }
      }
    }
    const s = s0 + d * dir;
    const sw = ((s % main.len) + main.len) % main.len;
    return { st: main.stationAtS(sw), guide: -1, s: sw, corridor: main };
  }
  const c = guideCorridor(track, guide);
  const s = s0 + d;
  const jc = junctionCorridor(track, guide, 'exit');
  if (s <= c.len - jc.tail) return { st: c.stationAtS(s), guide, s, corridor: c };
  if (s <= c.len + jc.mainLen) {
    const js = (s - (c.len - jc.tail)) * (jc.len / jc.span);
    return { st: jc.stationAtS(js), guide: jc.guide, s: js, corridor: jc };
  }
  const sm = c.branch.exitT * main.len + (s - c.len);
  const sw = ((sm % main.len) + main.len) % main.len;
  return { st: main.stationAtS(sw), guide: -1, s: sw, corridor: main };
}

// ---------------------------------------------------------------------------
// Node values.
// ---------------------------------------------------------------------------

const staticNodes = new WeakMap();   // station -> Map(key -> static node)
const specNodes = new WeakMap();     // spec -> WeakMap(station -> Map(key -> dynamic node))

/** Ground under a candidate: surface, height, footprint and water depth (track data only). */
export function staticNode(track, st, latQ, dir) {
  let m = staticNodes.get(st);
  if (!m) { m = new Map(); staticNodes.set(st, m); }
  const key = latQ * 2 + (dir < 0 ? 1 : 0);
  let nd = m.get(key);
  if (nd) return nd;
  const x = st.x + st.nx * latQ;
  const y = st.y + st.ny * latQ;
  const surf = track.getSurfaceAt(x, y);
  const blocked = surf === SURFACE_TYPES.WALL || surf === SURFACE_TYPES.OUT_OF_BOUNDS;
  const fx = st.tx * dir;
  const fy = st.ty * dir;
  const fp = blocked ? null : sampleFootprint(track, x, y, fx, fy, -fy, fx, {});
  const grade = fp ? clamp(fp.supportGrade, -0.85, 0.85) : 0;
  nd = {
    x, y, lat: latQ, surf, blocked,
    z: track.getHeightAt(x, y),
    grade,
    roughT: fp ? terrainRoughness(Math.abs(fp.cross), Math.abs(grade), 0) : 0,
    // Side slope and the lateral direction it falls toward (+1 / -1 in the station's frame).
    camber: fp ? Math.abs(fp.cross) : 0,
    downhill: fp && fp.cross * dir > 0 ? -1 : 1,
    fp: fp ? { roughness: fp.roughness, kink: fp.kink } : null,
    water: surf === SURFACE_TYPES.WATER && track.getWaterDepthAt ? track.getWaterDepthAt(x, y) : 0,
  };
  m.set(key, nd);
  return nd;
}

/** Build-dependent node values: speed held there (and boosted), stall, and the static node. */
export function specNode(track, spec, st, latQ, dir, lift, carHeight) {
  let bySt = specNodes.get(spec);
  if (!bySt) { bySt = new WeakMap(); specNodes.set(spec, bySt); }
  let m = bySt.get(st);
  if (!m) { m = new Map(); bySt.set(st, m); }
  const key = latQ * 2 + (dir < 0 ? 1 : 0);
  let nd = m.get(key);
  if (nd) return nd;
  const base = staticNode(track, st, latQ, dir);
  let vHold = 0;
  let vBoost = 0;
  let deep = false;
  if (!base.blocked) {
    const sub = carHeight > 0 ? clamp(base.water / carHeight, 0, 1) : 0;
    deep = base.water >= carHeight * PLAN_WADE_SHARE;
    vHold = sustainedSpeed(spec, base.surf, base.grade, { liftFactor: lift, roughness: base.roughT, submersion: sub });
    // Boost is disabled on a pit strip (the racer step), so it holds nothing extra there.
    vBoost = base.surf === SURFACE_TYPES.PIT_STRIP
      ? vHold
      : sustainedSpeed(spec, base.surf, base.grade, { liftFactor: lift, roughness: base.roughT, submersion: sub, powerMult: BOOST_POWER_MULT });
  }
  nd = { base, vHold, vBoost, deep };
  m.set(key, nd);
  return nd;
}


/** The build's damage factors on ground (armour, skid plates, damping), read once per plan. */
export function groundDamageFactors(spec, lift) {
  const skid = mechOf(spec, 'skid');
  return {
    liftMitigation: 1.0 - clamp(spec.liftArmor ?? (lift * 0.78), 0, 0.92),
    impactMitigation: 1.0 - clamp(spec.impactArmor ?? 0, 0, 0.70),
    wearArmor: clamp(spec.wearArmor ?? 0, 0, 0.70),
    skid,
    damping: mechOf(spec, 'damping'),
  };
}

function damageRateWith(f, fp, surf, v, lift) {
  if (!fp) return 0;
  const geo = geometryDamageRates(fp, v, lift);
  return geo.rough * f.damping
    + geo.bottomOut * (1 - f.skid * 0.5) * f.impactMitigation
    + geo.scrape * (1 - f.skid) * (1 - f.wearArmor)
    + abrasionRate(materialFor(surf).abrasion, v) * f.liftMitigation;
}

/** Integrity per second on a node's ground at speed v (geometry + abrasion, the racer step's rules). */
export function groundDamageRate(spec, fp, surf, v, lift) {
  return damageRateWith(groundDamageFactors(spec, lift), fp, surf, v, lift);
}

// ---------------------------------------------------------------------------
// Candidates.
// ---------------------------------------------------------------------------

function pushCand(list, lat, tag) {
  // On the corridor's own cells: node values are cached per cell, so a chord that moves a little
  // between replans lands on a node already built.
  const q = Math.round(lat / CORRIDOR_CELL) * CORRIDOR_CELL;
  for (const c of list) if (Math.abs(c.lat - q) < 2.5) { if (tag && !c.tag) c.tag = tag; return; }
  list.push({ lat: q, tag: tag || null });
}

/** Lateral where the straight line a->b crosses a station's normal, or null if it does not. */
function chordLateral(st, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const den = dx * st.tx + dy * st.ty;
  if (Math.abs(den) < 1e-6) return null;
  const u = ((st.x - ax) * st.tx + (st.y - ay) * st.ty) / den;
  if (u < 0 || u > 1) return null;
  const px = ax + dx * u;
  const py = ay + dy * u;
  return (px - st.x) * st.nx + (py - st.y) * st.ny;
}

// ---------------------------------------------------------------------------
// The planner.
// ---------------------------------------------------------------------------

/**
 * Plan a line from the car. `opts`:
 *   chain        { guide, s0, dir, enter } where the plan starts (the car's own arc length)
 *   horizon      wu to plan over
 *   wearSec      seconds per point of integrity
 *   racers       other cars (traffic), boulders (live boulders)
 *   prev         previous plan { chain, step, lat[] } for the commitment cost
 *   pit          { s0, s1, lat, weight } main-loop pit strip to pull toward (weight s/wu/stage)
 *   pitAvoidSec  seconds per stage on a pit strip (the car wants to boost)
 *   blocked      { lat, weight } recently stuck lateral to stay away from (first stages)
 *   air          (s) => true where the car flies (a designed jump's gap): no ground there
 *   boostDist    wu ahead over which the car expects to boost: speeds held there are boosted
 *                ones (a lifted truck holds nearly the same boosted pace on dirt, rock and a
 *                groove, so its straight line wins), and the envelope accelerates boosted
 *   startTurnSpan wu over which the car turns onto its first edge (its pursuit look-ahead)
 *   isRain       wet pavement handling
 * Returns { chain, step, lat[], x[], y[], v[], vf[], cap[], surf[], cost, alts } or null.
 */
export function planLine(racer, track, opts) {
  const spec = racer.spec;
  const chain = opts.chain;
  const dir = chain.dir || 1;
  const lift = clamp(spec.liftFactor ?? 0.5, 0, LIFT_FACTOR_MAX);
  const carHeight = getVehicleHeight(spec);
  const canWade = hasRacerCapability(racer, 'deepWaterIntake') || Boolean(racer.hasSnorkel || spec.hasSnorkel);
  const climb = faceClimbSlope(lift);
  const wearSec = opts.wearSec ?? 0.04;
  const isRain = Boolean(opts.isRain);
  const handlingFactor = spec.handlingFactor ?? 1;
  const ds = stageDistances(clamp(opts.horizon ?? PLAN_MIN_HORIZON, PLAN_MIN_HORIZON, PLAN_MAX_HORIZON), (chain.s0 || 0) * dir);
  const K = ds.length;
  const speed0 = Math.max(0, racer.speed || 0);
  const boostDist = Math.max(0, opts.boostDist || 0);

  // Stations of every stage.
  const stages = [];
  for (let k = 1; k <= K; k++) {
    const d = ds[k - 1];
    const w = walkChain(track, chain, d);
    if (!w.st.valid) return null;
    w.d = d;
    w.air = opts.air ? opts.air(w) : false;
    // Corridor stations between this stage and the one before: a segment must stay inside each
    // one's legal range too, or a pillar or wall shorter than a stage slips between stations.
    const dPrev = k > 1 ? ds[k - 2] : 0;
    w.mids = [];
    // Only a station narrower than both ends can cut a segment between candidates that are
    // PLAN_EDGE_CLEARANCE inside the ends on a gentle bend...
    const prevSt = k > 1 ? stages[k - 2].st : null;
    const endLo = prevSt ? Math.min(prevSt.latMin, w.st.latMin) : w.st.latMin;
    const endHi = prevSt ? Math.max(prevSt.latMax, w.st.latMax) : w.st.latMax;
    // ...and a road that turns hard between the stages (a hairpin, a sharp merge), where it does.
    // Laterals of two corridors (a fork's junction and the road) are not comparable: always check.
    w.midsNarrow = prevSt && stages[k - 2].corridor === w.corridor ? Math.abs(wrapAngle(w.st.heading - prevSt.heading)) > PLAN_MID_TURN : true;
    for (let dm = dPrev + CORRIDOR_DS; dm < d - 1; dm += CORRIDOR_DS) {
      const st = walkChain(track, chain, dm).st;
      w.mids.push({ st, f: (dm - dPrev) / (d - dPrev) });
      if (!st.valid || st.latMin > endLo || st.latMax < endHi) w.midsNarrow = true;
    }
    stages.push(w);
  }

  // Candidates per stage.
  const x0 = racer.x;
  const y0 = racer.y;
  const far = stages[K - 1];
  const farPts = [];
  {
    const st = far.st;
    const lo = st.latMin + PLAN_EDGE_CLEARANCE;
    const hi = st.latMax - PLAN_EDGE_CLEARANCE;
    const add = (lat) => farPts.push({ x: st.x + st.nx * lat, y: st.y + st.ny * lat });
    if (hi > lo) { add(lo); add(hi); add(clamp(0, lo, hi)); } else add((st.latMin + st.latMax) / 2);
    for (const b of st.bands) add(clamp(b.mid, Math.min(lo, hi), Math.max(lo, hi)));
  }
  // The tightest bend in the horizon: lines from the car to either edge at its apex, and from
  // there on to the far stage, are the classic racing line (in wide, out to the far side). The
  // far-stage chords alone run off the road when the horizon ends round the bend.
  const apexLegs = [];
  {
    let kA = -1;
    let kMax = PLAN_APEX_KAPPA;
    for (let k = 1; k < K - 1; k++) {
      const a = Math.abs(stages[k].st.kappa);
      if (!stages[k].air && a > kMax) { kMax = a; kA = k; }
    }
    if (kA >= 0) {
      const st = stages[kA].st;
      const lo = st.latMin + PLAN_EDGE_CLEARANCE;
      const hi = st.latMax - PLAN_EDGE_CLEARANCE;
      if (hi > lo) {
        for (const lat of [lo, hi]) {
          const ax = st.x + st.nx * lat;
          const ay = st.y + st.ny * lat;
          apexLegs.push({ ax: x0, ay: y0, bx: ax, by: ay });
          for (const fp of farPts) apexLegs.push({ ax, ay, bx: fp.x, by: fp.y });
        }
      }
    }
  }
  const prevLatAt = makePrevLookup(track, opts.prev, chain);
  for (let k = 0; k < K; k++) {
    const sg = stages[k];
    const st = sg.st;
    const cands = [];
    if (sg.air && k > 0) {
      // In the air the car keeps the line it launched on.
      for (const c of stages[k - 1].cands) cands.push({ lat: c.lat, tag: c.tag });
      sg.cands = cands;
      continue;
    }
    let lo = st.latMin + PLAN_EDGE_CLEARANCE;
    let hi = st.latMax - PLAN_EDGE_CLEARANCE;
    if (hi < lo) { const m = (st.latMin + st.latMax) / 2; lo = m; hi = m; }
    for (const b of st.bands) {
      // Band centre, held inside the legal range.
      pushCand(cands, clamp(b.mid, lo, hi), b.kind);
    }
    for (const fp of farPts) {
      const l = chordLateral(st, x0, y0, fp.x, fp.y);
      if (l !== null && l >= lo && l <= hi) pushCand(cands, l, 'chord');
    }
    for (const leg of apexLegs) {
      const l = chordLateral(st, leg.ax, leg.ay, leg.bx, leg.by);
      if (l !== null && l >= lo && l <= hi) pushCand(cands, l, 'apex');
    }
    if (opts.pit && sg.guide === -1 && inSpan(sg.s, opts.pit.s0, opts.pit.s1, sg.corridor.len)) pushCand(cands, clamp(opts.pit.lat, lo, hi), 'pit');
    const pl = prevLatAt(sg);
    if (pl !== null) pushCand(cands, clamp(pl, lo, hi), 'prev');
    for (let i = 0; i < PLAN_FIXED_POINTS; i++) {
      const f = PLAN_FIXED_POINTS === 1 ? 0.5 : i / (PLAN_FIXED_POINTS - 1);
      pushCand(cands, lo + (hi - lo) * f, null);
    }
    sg.cands = cands.slice(0, PLAN_MAX_CANDS);
  }

  // Live obstacles near the plan.
  const reach2 = (ds[K - 1] + 40) ** 2;
  const nearRacers = [];
  // Cars parked on the road (finished, or all but stopped) still collide: solid like scenery.
  const parked = [];
  if (opts.racers) {
    for (const o of opts.racers) {
      if (o === racer || (o.id != null && o.id === racer.id) || o.exploded) continue;
      const dx = o.x - x0;
      const dy = o.y - y0;
      if (dx * dx + dy * dy >= reach2) continue;
      if (o.finished || !(Math.abs(o.speed || 0) > PLAN_PARKED_SPEED)) {
        parked.push({ x: o.x, y: o.y, radius: RACER_RADIUS, groundZ: o.z || 0, height: o.spec ? getVehicleHeight(o.spec) : 8 });
      } else {
        nearRacers.push(o);
      }
    }
  }
  const nearBoulders = [];
  if (opts.boulders) {
    for (const b of opts.boulders) {
      if (b.hit || b.despawned) continue;
      const dx = b.x - x0;
      const dy = b.y - y0;
      if (dx * dx + dy * dy < reach2) nearBoulders.push(b);
    }
  }
  const scenery = track.collidableScenery || [];
  const nearScenery = parked;
  for (const s of scenery) {
    const dx = s.x - x0;
    const dy = s.y - y0;
    if (dx * dx + dy * dy < reach2) nearScenery.push(s);
  }
  // Per stage: the obstacles an edge into it could meet (within the corridor and one step back).
  for (let k = 0; k < K; k++) {
    const st = stages[k].st;
    const r = Math.max(Math.abs(st.latMin), Math.abs(st.latMax)) + 32 + 12;
    const near = (o, extra) => {
      const dx = o.x - st.x;
      const dy = o.y - st.y;
      const rr = r + extra;
      return dx * dx + dy * dy < rr * rr;
    };
    stages[k].scenery = nearScenery.filter((o) => near(o, o.radius || 0));
    stages[k].boulders = nearBoulders.filter((o) => near(o, o.radius || 0));
  }
  const hasStructures = Boolean(track.structures && track.structures.length && track.getStructureCollision);
  const vRef = Math.max(40, speed0);

  // Node prices (per stage, per candidate).
  for (let k = 0; k < K; k++) {
    const sg = stages[k];
    sg.nodes = sg.cands.map((c) => {
      const nd = specNode(track, spec, sg.st, c.lat, dir, lift, carHeight);
      const b = nd.base;
      let hazard = 0;
      let valid = !b.blocked;
      if (sg.air) {
        valid = true;
      } else if (valid) {
        if (nd.deep && !canWade) hazard += PLAN_DEEP_WATER_SEC;
        if (b.surf === SURFACE_TYPES.BOOST) hazard -= PLAN_BOOST_PAD_SEC;
        if (b.surf === SURFACE_TYPES.GRASS || b.surf === SURFACE_TYPES.MUD) hazard += PLAN_SLICK_SEC * clamp(vRef / 150, 0.3, 1.5);
        if (b.camber > PLAN_CAMBER_FREE) {
          const room = b.downhill < 0 ? c.lat - sg.st.latMin : sg.st.latMax - c.lat;
          if (room < PLAN_CAMBER_REACH) {
            hazard += (Math.min(b.camber, PLAN_CAMBER_MAX) - PLAN_CAMBER_FREE) * PLAN_CAMBER_SEC * (1 - Math.max(0, room) / PLAN_CAMBER_REACH);
          }
        }
        if (b.surf === SURFACE_TYPES.PIT_STRIP && opts.pitAvoidSec) hazard += opts.pitAvoidSec;
        if (opts.pit && sg.guide === -1 && inSpan(sg.s, opts.pit.s0, opts.pit.s1, sg.corridor.len)) {
          hazard += Math.abs(c.lat - opts.pit.lat) * opts.pit.weight;
        }
        if (opts.blocked && k < 6) {
          const dB = Math.abs(c.lat - opts.blocked.lat);
          if (dB < 22) hazard += ((22 - dB) / 22) * 1.8 * opts.blocked.weight;
        }
        if (opts.approach && sg.guide === -1) {
          // Line up on the side of a fork the car is about to take.
          const dTo = opts.approach.d - sg.d;
          if (dTo > -8 && dTo < 140) hazard += Math.abs(c.lat - opts.approach.lat) * opts.approach.weight * (1 - clamp(dTo, 0, 140) / 160);
        }
        // Hold the near part of the old line (no twitching between equal lines); far stages are free
        // to move, so a better line further on is taken up gradually instead of being priced out.
        if (k < PLAN_COMMIT_STAGES) {
          const pl = prevLatAt(sg);
          if (pl !== null) hazard += Math.abs(c.lat - pl) * PLAN_COMMIT_SEC_PER_WU * (1 - k / PLAN_COMMIT_STAGES);
        }
        // A line close to the legal edge leaves no room for a slide.
        const margin = Math.min(c.lat - sg.st.latMin, sg.st.latMax - c.lat) - PLAN_EDGE_CLEARANCE;
        if (margin < PLAN_EDGE_SOFT) hazard += (PLAN_EDGE_SOFT - Math.max(0, margin)) * PLAN_EDGE_SEC_PER_WU;
        if (hasStructures && track.getStructureCollision(b.x, b.y, b.z, RACER_RADIUS + 3)) hazard += PLAN_SCENERY_SEC;
        // Traffic at the time the car gets there.
        const tAt = sg.d / vRef;
        for (const o of nearRacers) {
          const px = o.x + (o.vx || 0) * tAt;
          const py = o.y + (o.vy || 0) * tAt;
          const d = Math.hypot(px - b.x, py - b.y);
          if (d < PLAN_CAR_GAP) hazard += PLAN_CAR_SEC * (1 - d / PLAN_CAR_GAP);
        }
      }
      const vHold = sg.d <= boostDist ? nd.vBoost : nd.vHold;
      return {
        lat: c.lat, tag: c.tag, nd, base: b, valid, hazard, vHold,
        vHoldRun: vHold > 0 ? vHold * PLAN_RUN_FRACTION : PLAN_V_FLOOR,
        cost: Infinity, from: -1, head: 0, lenIn: PLAN_STEP, v: 0,
      };
    });
  }

  // Dynamic programme. Edge a -> b: time at the speed the car can hold and corner at, damage,
  // faces and obstacles on the segment. Corners use the best incoming direction of a (greedy).
  const heading0 = speed0 > 8 ? Math.atan2(racer.vy, racer.vx) : racer.heading;
  // The car turns onto its first edge over the pursuit look-ahead it steers by, not within one
  // stage: a small offset from the best line is a gentle merge, not a kink to slow down for.
  const start = {
    base: { x: x0, y: y0, z: racer.z, surf: racer.surface }, lat: NaN,
    head: heading0, lenIn: Math.max(PLAN_STEP, opts.startTurnSpan || 0), cost: 0, valid: true, v: speed0,
  };
  let prevLayer = [start];
  const layers = [];
  // A car outside the legal range (landed or knocked off its line) must still get a line back
  // onto it: its first edge is not held to the range it starts outside of.
  const carInside = stages[0].mids.length === 0 || segmentInCorridor(x0, y0, 0, 0, stages[0].mids);
  const cornerOpts = { isRain };
  const dmgK = groundDamageFactors(spec, lift);
  for (let k = 0; k < K; k++) {
    const sg = stages[k];
    const prevSg = k > 0 ? stages[k - 1] : null;
    const layer = sg.nodes;
    // Stations either side of the edge show whether a face is possible (steep cells between them).
    const steep = sg.air ? false : stageSteep(sg.st, prevSg ? prevSg.st : null, climb);
    const hasObstacles = sg.scenery.length > 0 || sg.boulders.length > 0;
    for (let j = 0; j < layer.length; j++) {
      const b = layer[j];
      if (!b.valid) continue;
      const bb = b.base;
      const bx = bb.x;
      const by = bb.y;
      for (let i = 0; i < prevLayer.length; i++) {
        const a = prevLayer[i];
        if (!(a.cost + b.hazard < b.cost) || !a.valid) continue;
        if (sg.air && k > 0 && a.lat !== b.lat) continue;
        const ab = a.base;
        const dx = bx - ab.x;
        const dy = by - ab.y;
        const L = Math.sqrt(dx * dx + dy * dy);
        if (L < 1) continue;
        const head = Math.atan2(dy, dx);
        // Turning at a, spread over half of each neighbouring edge.
        const turn = Math.abs(wrapAngle(head - a.head));
        // From the car itself every way out is allowed (it may be sliding or turned round).
        if (k > 0 && turn > 1.4) continue;
        let v;
        if (sg.air) {
          v = Math.max(PLAN_V_FLOOR, a.v || speed0);
        } else {
          const kappa = turn / Math.max(4, (a.lenIn + L) / 2);
          const vCorner = cornerSpeedForCurvature(spec, ab.surf, kappa / PLAN_CORNER_USE, cornerOpts);
          v = Math.max(PLAN_V_FLOOR, b.vHoldRun < vCorner ? b.vHoldRun : vCorner);
        }
        const t = L / v;
        let c = a.cost + t + b.hazard;
        if (c >= b.cost) continue;
        if (!sg.air) {
          if ((k === 0 ? carInside : sg.midsNarrow) && !segmentInCorridor(ab.x, ab.y, dx, dy, sg.mids)) continue;
          c += damageRateWith(dmgK, bb.fp, bb.surf, v, lift) * t * wearSec;
          if (b.vHold <= 0) c += PLAN_STALL_SEC;  // a stall: the car cannot hold a crawl there
          if (c >= b.cost) continue;
          if (hasObstacles) c += segmentObstacleCost(ab.x, ab.y, bx, by, bb.z, sg.scenery, sg.boulders, spec, v, wearSec);
          if (c >= b.cost) continue;
          if (steep && sweepFace(track, ab.x, ab.y, bx, by, ab.z, climb, FLANK_PROBE)) c += PLAN_FACE_SEC;
        }
        if (c < b.cost) {
          b.cost = c;
          b.from = i;
          b.head = head;
          b.lenIn = L;
          b.v = v;
        }
      }
    }
    layers.push(layer);
    prevLayer = layer;
  }

  // Best terminal node; every terminal's own path is an alternative for the trace.
  const last = layers[K - 1];
  let end = -1;
  // The line goes on past the horizon on the ground it ends on: a tail of PLAN_TAIL at that
  // ground's speed keeps the last stage from ending on slow ground that only looks cheap because
  // nothing after it is priced.
  // A line that ends heading across the road still owes the turn that lines it up with the road
  // before the legal edge it is heading for (endTurnSpeed): priced on the tail, and capped at the
  // envelope's last point. A chord that only looks straight because it is cut off at the horizon
  // is then no cheaper than the line that turns in time, so the plan does not flip between them
  // (and move its speed envelope) from one replan to the next.
  const lastSt = stages[K - 1];
  const endSpeed = (n) => (lastSt.air ? Infinity : endTurnSpeed(spec, n, lastSt.st, cornerOpts));
  const tail = (n) => n.cost + PLAN_TAIL / Math.max(PLAN_V_FLOOR, Math.min(n.vHoldRun, endSpeed(n)));
  for (let j = 0; j < last.length; j++) if (last[j].cost < Infinity && (end < 0 || tail(last[j]) < tail(last[end]))) end = j;
  if (end < 0) return null;
  const backtrack = (j) => {
    const idx = new Array(K);
    for (let k = K - 1; k >= 0; k--) {
      idx[k] = j;
      j = layers[k][j].from;
    }
    return idx;
  };
  const best = backtrack(end);
  const lat = new Array(K);
  const xs = new Array(K);
  const ys = new Array(K);
  const surf = new Array(K);
  const grade = new Array(K);
  const vHold = new Array(K);
  for (let k = 0; k < K; k++) {
    const n = layers[k][best[k]];
    lat[k] = n.lat;
    xs[k] = n.base.x;
    ys[k] = n.base.y;
    surf[k] = stages[k].air ? racer.surface : n.base.surf;
    grade[k] = stages[k].air ? 0 : n.base.grade;
    vHold[k] = n.vHold;
  }
  const env = speedEnvelope(spec, racer, xs, ys, surf, grade, stages.map((s) => s.air), {
    isRain, handlingFactor, lift, heading0, boostDist, roadKappa: stages.map((s) => s.st.kappa || 0), vEnd: endSpeed(layers[K - 1][end]),
  });

  const alts = [];
  if (opts.withAlternatives) {
    for (let j = 0; j < last.length; j++) {
      if (!(last[j].cost < Infinity)) continue;
      const path = backtrack(j);
      alts.push({
        lat: last[j].lat,
        tag: last[j].tag,
        cost: tail(last[j]),
        chosen: j === end,
        pts: path.map((p, k) => [layers[k][p].base.x, layers[k][p].base.y]),
        at: [path[0], path[Math.floor(K / 2)], path[K - 1]].map((p, i) => layers[[0, Math.floor(K / 2), K - 1][i]][p].lat),
      });
    }
  }
  return {
    chain: { ...chain },
    step: PLAN_STEP,
    ds,
    lat, x: xs, y: ys, surf, v: env.v, vf: env.vf, cap: env.cap,
    cost: tail(last[end]),
    alts,
  };
}

function inSpan(s, s0, s1, len) {
  let a = s - s0;
  if (a < 0) a += len;
  let w = s1 - s0;
  if (w < 0) w += len;
  return a <= w;
}

/** Lateral of the previous plan at a stage (same guide, within its length), or null. */
function makePrevLookup(track, prev, chain) {
  if (!prev || !prev.lat || !prev.lat.length || !prev.chain) return () => null;
  const pts = [];
  const pds = stageDistances(Infinity, (prev.chain.s0 || 0) * (prev.chain.dir || 1), prev.lat.length);
  for (let k = 0; k < prev.lat.length; k++) {
    const w = walkChain(track, prev.chain, pds[k]);
    pts.push({ guide: w.guide, s: w.s, lat: prev.lat[k], len: w.corridor.len });
  }
  return (sg) => {
    let best = null;
    let bestD = PLAN_STEP;
    for (const p of pts) {
      if (p.guide !== sg.guide) continue;
      let d = Math.abs(p.s - sg.s);
      if (sg.corridor.closed) d = Math.min(d, p.len - d);
      if (d < bestD) { bestD = d; best = p.lat; }
    }
    return best;
  };
}

/** True when the ground at or between two stations has steps steep enough to be a face. */
/**
 * Whether the segment from (ax, ay) along (dx, dy) stays inside the legal range of every station
 * between its ends (with a racer's radius to spare), measured across each station.
 */
function segmentInCorridor(ax, ay, dx, dy, mids) {
  for (let i = 0; i < mids.length; i++) {
    const m = mids[i];
    const st = m.st;
    if (!st.valid) return false;
    const px = ax + dx * m.f - st.x;
    const py = ay + dy * m.f - st.y;
    const lat = px * st.nx + py * st.ny;
    if (lat < st.latMin + RACER_RADIUS || lat > st.latMax - RACER_RADIUS) return false;
  }
  return true;
}

function stageSteep(st, prevSt, climb) {
  const lim = climb * 0.5;
  const steepIn = (s) => {
    if (!s) return false;
    const k0 = Math.round(s.latMin / CORRIDOR_CELL) + s.reach;
    const k1 = Math.round(s.latMax / CORRIDOR_CELL) + s.reach;
    for (let k = k0; k < k1; k++) if (Math.abs(s.h[k + 1] - s.h[k]) / CORRIDOR_CELL > lim) return true;
    return false;
  };
  if (steepIn(st) || steepIn(prevSt)) return true;
  if (prevSt) {
    // Height change along the road between the stations, on the same cells.
    const d = Math.max(1, Math.hypot(st.x - prevSt.x, st.y - prevSt.y));
    if (Math.abs(st.z - prevSt.z) / d > lim) return true;
  }
  return false;
}

/** Seconds of scenery and boulder trouble on a segment. */
function segmentObstacleCost(ax, ay, bx, by, z, scenery, boulders, spec, v, wearSec) {
  let c = 0;
  for (const s of scenery) {
    if (z > s.groundZ + s.height + 1.5) continue;
    const clear = RACER_RADIUS + s.radius + 2.5;
    if (distSqToSegment(s.x, s.y, ax, ay, bx, by) < clear * clear) c += PLAN_SCENERY_SEC;
  }
  for (const b of boulders) {
    if (z > b.z + b.height + 1.5) continue;
    const clear = RACER_RADIUS + b.radius + 2.8;
    const d2 = distSqToSegment(b.x, b.y, ax, ay, bx, by);
    if (d2 < clear * clear) {
      const hit = boulderImpactDamage(spec, b.weightFactor ?? 1, v * 0.7);
      c += 0.6 + BOULDER_HIT_RATE * hit * wearSec * 4;
    }
  }
  return c;
}

/**
 * Fastest a line may end at when it still has to turn to run along the road: its last edge
 * crosses the road at an angle, so before the legal edge it is heading for (less
 * PLAN_EDGE_CLEARANCE) it must turn through that angle, on a radius of room / (1 - cos angle).
 * Infinity for a line already along the road.
 */
export function endTurnSpeed(spec, n, st, cornerOpts) {
  const latRate = Math.cos(n.head) * st.nx + Math.sin(n.head) * st.ny;
  const sinT = Math.min(1, Math.abs(latRate));
  if (sinT < 0.02) return Infinity;
  const cosT = Math.sqrt(1 - sinT * sinT);
  const room = latRate > 0 ? st.latMax - PLAN_EDGE_CLEARANCE - n.lat : n.lat - (st.latMin + PLAN_EDGE_CLEARANCE);
  const r = Math.max(4, room) / Math.max(1e-6, 1 - cosT);
  return Math.max(minRadiusSpeed(spec, n.base.surf, cornerOpts), cornerSpeedForCurvature(spec, n.base.surf, 1 / r / PLAN_CORNER_USE, cornerOpts));
}

/**
 * Speed envelope along a line: corner caps (3-point curvature on the car's yaw limit), braked
 * backwards from the horizon (estimateBrakingDecel with the node's surface and grade) and driven
 * forwards from the car's speed (longitudinalBudget). `v` is the most the car may carry at each
 * point, `vf` what it is expected to reach.
 */
export function speedEnvelope(spec, racer, xs, ys, surf, grade, air, { isRain = false, handlingFactor = 1, lift = 0.5, heading0 = 0, boostDist = 0, roadKappa = null, vEnd = Infinity } = {}) {
  const K = xs.length;
  const len = new Array(K);
  const head = new Array(K);
  let px = racer.x;
  let py = racer.y;
  for (let k = 0; k < K; k++) {
    len[k] = Math.max(1, Math.hypot(xs[k] - px, ys[k] - py));
    head[k] = Math.atan2(ys[k] - py, xs[k] - px);
    px = xs[k];
    py = ys[k];
  }
  // Curvature over a window either side of each point that grows with speed: pure pursuit drives
  // a smoothed line, so a wiggle shorter than its look-ahead is not a corner the car has to make.
  const ptsX = [racer.x, ...xs];
  const ptsY = [racer.y, ...ys];
  const cum = new Array(K + 1);
  cum[0] = 0;
  for (let k = 1; k <= K; k++) cum[k] = cum[k - 1] + len[k - 1];
  const cap = new Array(K);
  const w = clamp(PLAN_KAPPA_WINDOW_BASE + (racer.speed || 0) * PLAN_KAPPA_WINDOW_GAIN, PLAN_KAPPA_WINDOW_MIN, PLAN_KAPPA_WINDOW_MAX);
  for (let k = 0; k < K; k++) {
    if (air[k]) { cap[k] = Infinity; continue; }
    const i = k + 1;
    // Points within a window of the car: the line's bend there is the car's merge onto it, which
    // pursuit spreads over its look-ahead (the turn cap in ai.js prices it). The first point a
    // window out measures the bend of the line beyond the car, and the braking pass carries its
    // cap back over the distance to it. (A cap measured out there and set on the points before it
    // took that braking distance away, and moved with the car from one replan to the next.)
    if (cum[i] < w && i < K) { cap[k] = Infinity; continue; }
    let a = i - 1;
    while (a > 1 && cum[i] - cum[a] < w) a--;
    let b = Math.min(K, i + 1);
    while (b < K && cum[b] - cum[i] < w) b++;
    let kappa;
    if (b === i || i === a || a === 0) {
      kappa = roadKappa ? Math.abs(roadKappa[k]) : NaN;
    } else {
      const hIn = Math.atan2(ptsY[i] - ptsY[a], ptsX[i] - ptsX[a]);
      const hOut = Math.atan2(ptsY[b] - ptsY[i], ptsX[b] - ptsX[i]);
      const outLen = cum[b] - cum[i];
      // Where the plan ends inside the window the line's last chord is only where the planner
      // happened to stop (it prices nothing past the horizon): measure over the full window and
      // make up the missing share with the road's own bend there, so the far end of the envelope
      // does not move with every replan.
      const span = Math.max(4, ((cum[i] - cum[a]) + Math.max(outLen, w)) / 2);
      kappa = Math.abs(wrapAngle(hOut - hIn)) / span;
      if (outLen < w && roadKappa) {
        const f = outLen / w;
        kappa = kappa * f + Math.abs(roadKappa[k]) * (1 - f);
      }
    }
    cap[k] = Number.isFinite(kappa)
      ? Math.max(PLAN_V_FLOOR, minRadiusSpeed(spec, surf[k], { isRain }), cornerSpeedForCurvature(spec, surf[k], kappa / PLAN_CORNER_USE, { isRain }))
      : (k > 0 ? cap[k - 1] : Infinity);
  }
  if (Number.isFinite(vEnd) && !air[K - 1]) cap[K - 1] = Math.min(cap[K - 1], Math.max(PLAN_V_FLOOR, vEnd));
  const v = new Array(K);
  v[K - 1] = cap[K - 1];
  for (let k = K - 2; k >= 0; k--) {
    const vn = Number.isFinite(v[k + 1]) ? v[k + 1] : 400;
    const aB = air[k + 1] ? 0 : Math.max(10, PLAN_BRAKE_USE * estimateBrakingDecel(spec, vn, { surface: surf[k], slope: grade[k], handlingFactor }));
    v[k] = Math.min(cap[k], Math.sqrt(vn * vn + 2 * aB * len[k + 1]));
  }
  const vf = new Array(K);
  let vPrev = Math.max(0, racer.speed || 0);
  for (let k = 0; k < K; k++) {
    let next = vPrev;
    if (!air[k]) {
      const boosted = cum[k + 1] <= boostDist && surf[k] !== SURFACE_TYPES.PIT_STRIP;
      const bud = longitudinalBudget(spec, surf[k], grade[k], vPrev, { liftFactor: lift, powerMult: boosted ? BOOST_POWER_MULT : 1 });
      const a = (bud.drive - bud.resist) / bud.mass;
      next = Math.sqrt(Math.max(PLAN_V_FLOOR * PLAN_V_FLOOR, vPrev * vPrev + 2 * a * len[k]));
    }
    vf[k] = Math.min(Number.isFinite(v[k]) ? v[k] : next, next);
    vPrev = vf[k];
  }
  return { v, vf, cap, len };
}

/**
 * Most the car may carry right now to keep to a plan's envelope: the braking distance to every
 * point ahead of it on the line (the envelope is already braked back point to point).
 */
export function allowedSpeedNow(spec, racer, plan, fromIdx, distToFirst, { surface, slope = 0, handlingFactor = 1 } = {}) {
  if (!plan || fromIdx >= plan.v.length) return Infinity;
  const vNext = plan.v[fromIdx];
  if (!Number.isFinite(vNext)) return Infinity;
  const aB = Math.max(10, PLAN_BRAKE_USE * estimateBrakingDecel(spec, Math.max(vNext, racer.speed || 0), { surface, slope, handlingFactor }));
  return Math.sqrt(vNext * vNext + 2 * aB * Math.max(0, distToFirst));
}

/**
 * Where the car is along a plan's polyline: the segment it is on (index of the next point),
 * distance to that point, and lateral error. The polyline starts at `origin` (the car when planned).
 */
export function locateOnPlan(plan, origin, x, y) {
  const K = plan.x.length;
  let best = { next: 0, toNext: Math.hypot(plan.x[0] - x, plan.y[0] - y), err: Infinity, along: 0 };
  let bestD2 = Infinity;
  let ax = origin.x;
  let ay = origin.y;
  for (let k = 0; k < K; k++) {
    const bx = plan.x[k];
    const by = plan.y[k];
    const vx = bx - ax;
    const vy = by - ay;
    const l2 = vx * vx + vy * vy;
    const u = l2 > 1e-9 ? clamp(((x - ax) * vx + (y - ay) * vy) / l2, 0, 1) : 0;
    const qx = ax + vx * u;
    const qy = ay + vy * u;
    const d2 = (x - qx) ** 2 + (y - qy) ** 2;
    if (d2 < bestD2) {
      bestD2 = d2;
      best = { next: k, toNext: Math.sqrt(l2) * (1 - u), err: Math.sqrt(d2), u };
    }
    ax = bx;
    ay = by;
  }
  return best;
}

/** Point `dist` wu ahead of the car along a plan's polyline (clamped to its last point). */
export function pointAlongPlan(plan, x, y, loc, dist) {
  const K = plan.x.length;
  let k = loc.next;
  let remaining = dist;
  // Start from the car's projection onto the current segment.
  let px = x;
  let py = y;
  let toNext = Math.hypot(plan.x[k] - px, plan.y[k] - py);
  while (k < K) {
    if (remaining <= toNext) {
      const f = toNext > 1e-9 ? remaining / toNext : 0;
      return { x: px + (plan.x[k] - px) * f, y: py + (plan.y[k] - py) * f, idx: k };
    }
    remaining -= toNext;
    px = plan.x[k];
    py = plan.y[k];
    k++;
    if (k < K) toNext = Math.hypot(plan.x[k] - px, plan.y[k] - py);
  }
  return { x: plan.x[K - 1], y: plan.y[K - 1], idx: K - 1 };
}
