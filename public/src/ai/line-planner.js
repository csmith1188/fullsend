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
import { driveSurfaceFor } from '../track.js';
import { contactHeight } from '../sim/terrain-contact.js';
import {
  sampleFootprint,
  sweepFace,
  faceClimbSlope,
  FLANK_PROBE,
  geometryDamageRates,
  abrasionRate,
  materialFor,
  abrasionOn,
  mechOf,
  terrainRoughness,
  estimateBrakingDecel,
  boulderImpactDamage,
  LIFT_FACTOR_MAX,
  BOOST_POWER_MULT,
} from '../physics.js';
import { getVehicleHeight } from '../config.js';
import { hasRacerCapability } from '../part-hooks.js';
import { sustainedSpeed, longitudinalBudget, cornerSpeedForCurvature, minRadiusSpeed, maxClimbGrade, carriesOverPitch } from '../sim/route-model.js';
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
/** Window (wu) each side of a point over which the envelope measures curvature: per wu/s, min, max. */
export const PLAN_KAPPA_WINDOW_GAIN = 0.3;
export const PLAN_KAPPA_WINDOW_MIN = 24;
export const PLAN_KAPPA_WINDOW_MAX = 64;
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
/** How far (wu) to the side of a node opts.line.shoreSec looks for water deep enough to drown the car, and its step. */
const SHORE_REACH = 24;
const SHORE_STEP = 6;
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
/** Height difference (wu) over which another car cannot touch this one (resolveRacerCollisions). */
export const PLAN_CAR_DZ = 10;
/** wu around a ram target's predicted position over which the pull fades to nothing. */
export const PLAN_RAM_GAP = 16;
/** Stages (from the car) a lane intent (defend, yield, evade) applies to. */
export const PLAN_LANE_STAGES = 3;
/** Same radius resolveBoulderCollisions uses for a racer. */
const RACER_RADIUS = 4.75;
/** Measured share of boulders passed within racer + boulder radius + 6 wu that a bot hits (ai.js). */
const BOULDER_HIT_RATE = 0.36;

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

/** Distance (wu) of plan stage k (1-based) from the plan's start. */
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

/** Distances (wu from the plan's start) of the stages that plan `horizon` wu ahead (at most `maxCount`). */
export function stageDistances(horizon, maxCount = Infinity) {
  const ds = [];
  for (let k = 1; ds.length < maxCount && (ds.length < 3 || ds[ds.length - 1] < horizon); k++) ds.push(stageDistance(k));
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

/**
 * Ground under a candidate (track data in the track's current weather): `raw` the painted surface
 * (walls, pits, pads, abrasion), `surf` the one the car drives (driveSurfaceFor), `z` the ground
 * it rides on, footprint, and water depth (none on ice).
 */
export function staticNode(track, st, latQ, dir) {
  let m = staticNodes.get(st);
  if (!m) { m = new Map(); staticNodes.set(st, m); }
  const key = latQ * 2 + (dir < 0 ? 1 : 0);
  let nd = m.get(key);
  if (nd) return nd;
  const x = st.x + st.nx * latQ;
  const y = st.y + st.ny * latQ;
  const raw = track.getSurfaceAt(x, y);
  const surf = driveSurfaceFor(track, raw);
  const blocked = raw === SURFACE_TYPES.WALL || raw === SURFACE_TYPES.OUT_OF_BOUNDS;
  const fx = st.tx * dir;
  const fy = st.ty * dir;
  const fp = blocked ? null : sampleFootprint(track, x, y, fx, fy, -fy, fx, {});
  const grade = fp ? clamp(fp.supportGrade, -0.85, 0.85) : 0;
  nd = {
    x, y, lat: latQ, raw, surf, blocked,
    z: contactHeight(track, x, y),
    grade,
    roughT: fp ? terrainRoughness(Math.abs(fp.cross), Math.abs(grade), 0) : 0,
    // Side slope and the lateral direction it falls toward (+1 / -1 in the station's frame).
    camber: fp ? Math.abs(fp.cross) : 0,
    downhill: fp && fp.cross * dir > 0 ? -1 : 1,
    fp: fp ? { roughness: fp.roughness, kink: fp.kink, cross: fp.cross } : null,
    water: surf === SURFACE_TYPES.WATER && track.getWaterDepthAt ? track.getWaterDepthAt(x, y) : 0,
  };
  m.set(key, nd);
  return nd;
}

/**
 * Build-dependent node values: speed held there, stall, and the static node. The boosted speed held
 * there is `nodeBoost(nd)`, worked out on first use (most nodes never need it).
 */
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
  let deep = false;
  let sub = 0;
  const isRain = Boolean(track.isRain);
  if (!base.blocked) {
    sub = carHeight > 0 ? clamp(base.water / carHeight, 0, 1) : 0;
    deep = base.water >= carHeight * PLAN_WADE_SHARE;
    vHold = sustainedSpeed(spec, base.surf, base.grade, { liftFactor: lift, roughness: base.roughT, submersion: sub, isRain });
  }
  nd = { base, vHold, vBoost: NaN, deep, spec, lift, sub, isRain };
  m.set(key, nd);
  return nd;
}

/** Boosted speed held on a node's ground (0 where it is blocked). */
export function nodeBoost(nd) {
  if (Number.isNaN(nd.vBoost)) {
    const b = nd.base;
    // Boost is disabled on a pit strip (the racer step), so it holds nothing extra there.
    nd.vBoost = b.blocked ? 0 : b.raw === SURFACE_TYPES.PIT_STRIP
      ? nd.vHold
      : sustainedSpeed(nd.spec, b.surf, b.grade, { liftFactor: nd.lift, roughness: b.roughT, submersion: nd.sub, isRain: nd.isRain, powerMult: BOOST_POWER_MULT });
  }
  return nd.vBoost;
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
    + abrasionRate(abrasionOn(materialFor(surf), fp), v) * f.liftMitigation;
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
 *   passGap      × PLAN_CAR_GAP: the room this driver leaves other cars (driver profile)
 *   traffic      Map(racer -> intent) from the driver's traffic decisions (ai.js):
 *                  { mode: 'ram', pull }  seconds credited at the target's predicted position,
 *                                         fading over PLAN_RAM_GAP (the DP takes the hit only
 *                                         when the detour costs less than the pull)
 *                  { mode: 'avoid', scale } × the ordinary car-in-the-way price
 *                  { mode: 'lane', sec }   seconds per near stage (PLAN_LANE_STAGES) for a node in
 *                                         line with that car (fading over the gap): negative
 *                                         holds that line (defend), positive leaves it (yield,
 *                                         evade a rammer behind)
 *   prev         previous plan { chain, step, lat[] } for the commitment cost
 *   pit          { s0, s1, lat, weight } main-loop pit strip to pull toward (weight s/wu/stage)
 *   pitAvoidSec  seconds per stage on a pit strip (the car wants to boost)
 *   blocked      { lat, weight } recently stuck lateral to stay away from (first stages)
 *   air          (s) => true where the car flies (a designed jump's gap): no ground there
 *   boostDist    wu ahead over which the car expects to boost: speeds held there are boosted
 *                ones (a lifted truck holds nearly the same boosted pace on dirt, rock and a
 *                groove, so its straight line wins), and the envelope accelerates boosted
 *   boostGainMin least boost gain (boosted / unboosted held speed, less one) at which ground within
 *                boostDist counts as boosted: the live policy spends boost only where it pays at
 *                least its budget's bar (boost-policy.js spendGainBar), so ground under it is
 *                planned at the unboosted speed (default 0: all ground within boostDist)
 *   startTurnSpan wu over which the car turns onto its first edge (its pursuit look-ahead)
 *   isRain       wet pavement handling
 *   cornerUse    share of the yaw limit corners are planned at (default PLAN_CORNER_USE; the
 *                driver's skill margin, ai/skill.js)
 *   brakeUse     share of the braking the envelope is braked back at (default PLAN_BRAKE_USE)
 *   line         { cands, fixed, climbSec, shoreSec }: candidates per stage and fixed points across the road
 *                (a harder cup's CUP_MASTERY.line; default PLAN_MAX_CANDS, PLAN_FIXED_POINTS), seconds
 *                per wu climbed over what the build climbs from a crawl (default 0), and seconds per
 *                stage right beside water that would drown the car (default 0)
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
  const cornerUse = opts.cornerUse ?? PLAN_CORNER_USE;
  const maxCands = opts.line?.cands ?? PLAN_MAX_CANDS;
  const fixedPoints = opts.line?.fixed ?? PLAN_FIXED_POINTS;
  const shoreSec = canWade ? 0 : opts.line?.shoreSec ?? 0;
  const brakeUse = opts.brakeUse ?? PLAN_BRAKE_USE;
  const ds = stageDistances(clamp(opts.horizon ?? PLAN_MIN_HORIZON, PLAN_MIN_HORIZON, PLAN_MAX_HORIZON));
  const K = ds.length;
  const speed0 = Math.max(0, racer.speed || 0);
  const boostDist = Math.max(0, opts.boostDist || 0);
  const boostGainMin = Math.max(0, opts.boostGainMin || 0);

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
    for (let i = 0; i < fixedPoints; i++) {
      const f = fixedPoints === 1 ? 0.5 : i / (fixedPoints - 1);
      pushCand(cands, lo + (hi - lo) * f, null);
    }
    sg.cands = cands.slice(0, maxCands);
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
      // A car on another level (a bridge over this road, the road under it) cannot be touched.
      if (Math.abs((o.z || 0) - (racer.z || 0)) > PLAN_CAR_DZ) continue;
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
  const traffic = opts.traffic || null;
  const carGap = PLAN_CAR_GAP * (opts.passGap ?? 1);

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
        hazard += groundHazard(track, sg.st, c.lat, nd, canWade, vRef, hasStructures);
        if (shoreSec > 0) hazard += shoreSec * shoreNearness(track, sg.st, c.lat, carHeight);
        if (b.raw === SURFACE_TYPES.PIT_STRIP && opts.pitAvoidSec) hazard += opts.pitAvoidSec;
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
        // Traffic at the time the car gets there, priced by this driver's intent toward each car.
        const tAt = sg.d / vRef;
        for (const o of nearRacers) {
          const intent = traffic ? traffic.get(o) : null;
          if (intent && intent.mode === 'lane') {
            if (k >= PLAN_LANE_STAGES) continue;
            const oLat = (o.x - sg.st.x) * sg.st.nx + (o.y - sg.st.y) * sg.st.ny;
            const dl = Math.abs(c.lat - oLat);
            if (dl < carGap) hazard += intent.sec * (1 - dl / carGap);
            continue;
          }
          const px = o.x + (o.vx || 0) * tAt;
          const py = o.y + (o.vy || 0) * tAt;
          const d = Math.hypot(px - b.x, py - b.y);
          if (intent && intent.mode === 'ram') {
            if (d < PLAN_RAM_GAP) hazard -= intent.pull * (1 - d / PLAN_RAM_GAP);
            continue;
          }
          const scale = intent && intent.mode === 'avoid' ? intent.scale : 1;
          if (d < carGap) hazard += PLAN_CAR_SEC * scale * (1 - d / carGap);
        }
      }
      let vHold = nd.vHold;
      let boosted = false;
      if (sg.d <= boostDist) {
        const vB = nodeBoost(nd);
        // Boosted where boost pays at least the bar (or is all that climbs it).
        if (vB > 0 && (nd.vHold <= 0 || vB / nd.vHold - 1 >= boostGainMin)) { vHold = vB; boosted = true; }
      }
      return {
        lat: c.lat, tag: c.tag, nd, base: b, valid, hazard, vHold, boosted,
        vHoldRun: vHold > 0 ? vHold * PLAN_RUN_FRACTION : PLAN_V_FLOOR,
        stallSec: vHold <= 0 ? PLAN_STALL_SEC : 0, lip: 0, vSafe: Infinity,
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
    base: { x: x0, y: y0, z: racer.z, raw: racer.surface, surf: driveSurfaceFor(track, racer.surface) }, lat: NaN,
    head: heading0, lenIn: Math.max(PLAN_STEP, opts.startTurnSpan || 0), cost: 0, valid: true, v: speed0,
  };
  let prevLayer = [start];
  const layers = [];
  // A car outside the legal range (landed or knocked off its line) must still get a line back
  // onto it: its first edge is not held to the range it starts outside of.
  const carInside = stages[0].mids.length === 0 || segmentInCorridor(x0, y0, 0, 0, stages[0].mids);
  const E = edgeContext(track, spec, lift, climb, wearSec, isRain, speed0, cornerUse, opts.line?.climbSec ?? 0);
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
      for (let i = 0; i < prevLayer.length; i++) {
        const a = prevLayer[i];
        if (!(a.cost + b.hazard < b.cost) || !a.valid) continue;
        if (sg.air && k > 0 && a.lat !== b.lat) continue;
        // From the car itself every way out is allowed (it may be sliding or turned round).
        const c = edgeCost(E, sg, a, b, k > 0, k === 0 ? carInside : sg.midsNarrow, steep, hasObstacles);
        if (c < b.cost) {
          b.cost = c;
          b.from = i;
          b.head = E.head;
          b.lenIn = E.L;
          b.v = E.v;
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
  const endSpeed = (n) => (lastSt.air ? Infinity : endTurnSpeed(spec, n, lastSt.st, E.cornerOpts, cornerUse));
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
  const raw = new Array(K);
  const grade = new Array(K);
  const vHold = new Array(K);
  const boostOn = new Array(K);
  for (let k = 0; k < K; k++) {
    const n = layers[k][best[k]];
    boostOn[k] = n.boosted === true;
    lat[k] = n.lat;
    xs[k] = n.base.x;
    ys[k] = n.base.y;
    surf[k] = stages[k].air ? driveSurfaceFor(track, racer.surface) : n.base.surf;
    raw[k] = stages[k].air ? racer.surface : n.base.raw;
    grade[k] = stages[k].air ? 0 : n.base.grade;
    vHold[k] = n.vHold;
  }
  const env = speedEnvelope(spec, racer, xs, ys, surf, grade, stages.map((s) => s.air), {
    isRain, handlingFactor, lift, heading0, boostDist, boostOn, raw, roadKappa: stages.map((s) => s.st.kappa || 0), vEnd: endSpeed(layers[K - 1][end]),
    cornerUse, brakeUse,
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

// ---------------------------------------------------------------------------
// Shared pricing: ground hazards of a node and the cost of an edge, for the live planner and the
// whole-route search alike (the route search has no car, traffic, pit or previous plan).
// ---------------------------------------------------------------------------

/** Seconds of static trouble on a node's ground: deep water, slick ground, camber, edge, structures. */
function groundHazard(track, st, lat, nd, canWade, vRef, hasStructures) {
  const b = nd.base;
  let hazard = 0;
  if (nd.deep && !canWade) hazard += PLAN_DEEP_WATER_SEC;
  if (b.raw === SURFACE_TYPES.BOOST) hazard -= PLAN_BOOST_PAD_SEC;
  if (b.surf === SURFACE_TYPES.GRASS || b.surf === SURFACE_TYPES.MUD || b.surf === SURFACE_TYPES.ICE) hazard += PLAN_SLICK_SEC * clamp(vRef / 150, 0.3, 1.5);
  if (b.camber > PLAN_CAMBER_FREE) {
    const room = b.downhill < 0 ? lat - st.latMin : st.latMax - lat;
    if (room < PLAN_CAMBER_REACH) {
      hazard += (Math.min(b.camber, PLAN_CAMBER_MAX) - PLAN_CAMBER_FREE) * PLAN_CAMBER_SEC * (1 - Math.max(0, room) / PLAN_CAMBER_REACH);
    }
  }
  // A line close to the legal edge leaves no room for a slide.
  const margin = Math.min(lat - st.latMin, st.latMax - lat) - PLAN_EDGE_CLEARANCE;
  if (margin < PLAN_EDGE_SOFT) hazard += (PLAN_EDGE_SOFT - Math.max(0, margin)) * PLAN_EDGE_SEC_PER_WU;
  if (hasStructures && track.getStructureCollision(b.x, b.y, b.z, RACER_RADIUS + 3)) hazard += PLAN_SCENERY_SEC;
  return hazard;
}

const shoreNodes = new WeakMap(); // station -> Map(lat -> deepest water at each SHORE_STEP to either side)

/**
 * How near a node is to water deep enough to drown the car, 1 (beside it) to 0 (SHORE_REACH away).
 * A bank is slick and falls toward the water, so a car that touches it slides in.
 */
function shoreNearness(track, st, lat, carHeight) {
  if (!track.getWaterDepthAt || track.iceActive) return 0;
  let byLat = shoreNodes.get(st);
  if (!byLat) { byLat = new Map(); shoreNodes.set(st, byLat); }
  let depths = byLat.get(lat);
  if (!depths) {
    depths = [];
    for (let d = SHORE_STEP; d <= SHORE_REACH; d += SHORE_STEP) {
      let deepest = 0;
      for (const side of [-d, d]) deepest = Math.max(deepest, track.getWaterDepthAt(st.x + st.nx * (lat + side), st.y + st.ny * (lat + side)));
      depths.push(deepest);
    }
    byLat.set(lat, depths);
  }
  for (let k = 0; k < depths.length; k++) if (depths[k] >= carHeight * 0.5) return 1 - (k * SHORE_STEP) / SHORE_REACH;
  return 0;
}

function edgeContext(track, spec, lift, climb, wearSec, isRain, speed0, cornerUse = PLAN_CORNER_USE, climbSec = 0) {
  return {
    climbSec, climbMax: climbSec > 0 ? new Map() : null,
    track, spec, lift, climb, wearSec, speed0, cornerUse,
    cornerOpts: { isRain },
    dmgK: groundDamageFactors(spec, lift),
    // Outputs of the last edgeCost call.
    head: 0, L: 0, v: 0, t: 0, dmg: 0, stall: 0, turn: 0,
  };
}

/** Share of the grade a build can climb from a crawl from which an edge's own rise is charged (opts.line.climbSec). */
const EDGE_CLIMB_SHARE = 0.7;
/** Rise (wu) an edge may have before its parts are looked at, and how many parts. */
const EDGE_CLIMB_MIN_RISE = 2;
const EDGE_CLIMB_PARTS = 4;

function climbLimit(E, surf) {
  let g = E.climbMax.get(surf);
  if (g === undefined) {
    g = maxClimbGrade(E.spec, surf, E.cornerOpts);
    E.climbMax.set(surf, g);
  }
  return g;
}

/**
 * Cost (seconds, from a's cost) of the edge a -> b of a stage, or Infinity when it is not allowed
 * or cannot beat b's best. Time at the speed the car holds on b's ground and can corner at
 * (turning at a spread over half of each neighbouring edge, capped at b's crest-safe speed), ground
 * damage at that speed x the wear price, stalls, a crest's landing (once per crest: the rise of
 * the landing cost along the line), scenery and boulders, and faces. Leaves head, L, v, t and the
 * damage (integrity) and stall seconds of the edge on E.
 */
function edgeCost(E, sg, a, b, limitTurn, checkMids, steep, hasObstacles) {
  const ab = a.base;
  const bb = b.base;
  const dx = bb.x - ab.x;
  const dy = bb.y - ab.y;
  const L = Math.sqrt(dx * dx + dy * dy);
  if (L < 1) return Infinity;
  const head = Math.atan2(dy, dx);
  const turn = Math.abs(wrapAngle(head - a.head));
  if (limitTurn && turn > 1.4) return Infinity;
  let v;
  if (sg.air) {
    v = Math.max(PLAN_V_FLOOR, a.v || E.speed0);
  } else {
    const kappa = turn / Math.max(4, (a.lenIn + L) / 2);
    const vCorner = cornerSpeedForCurvature(E.spec, ab.surf, kappa / E.cornerUse, E.cornerOpts);
    let vb = b.vHoldRun < vCorner ? b.vHoldRun : vCorner;
    if (b.vSafe < vb) vb = b.vSafe;
    v = Math.max(PLAN_V_FLOOR, vb);
  }
  const t = L / v;
  let c = a.cost + t + b.hazard;
  if (c >= b.cost) return Infinity;
  let dmg = 0;
  let stall = 0;
  if (!sg.air) {
    if (checkMids && !segmentInCorridor(ab.x, ab.y, dx, dy, sg.mids)) return Infinity;
    dmg = damageRateWith(E.dmgK, bb.fp, bb.raw, v, E.lift) * t;
    c += dmg * E.wearSec;
    // A stall: the car cannot hold a crawl there.
    c += b.stallSec;
    stall = b.stallSec;
    if (b.lip > a.lip) {
      dmg += b.lip - a.lip;
      c += (b.lip - a.lip) * E.wearSec;
    }
    if (c >= b.cost) return Infinity;
    if (hasObstacles) {
      const o = segmentObstacleCost(ab.x, ab.y, bb.x, bb.y, bb.z, sg.scenery, sg.boulders, E.spec, v, E.wearSec);
      c += o;
      stall += o;
    }
    if (E.climbSec > 0 && bb.z > ab.z + EDGE_CLIMB_MIN_RISE) {
      // The rise along the edge itself: a line that cuts up the side of a gully climbs far more
      // than the road does, and the grade at its nodes (along the road) does not show it.
      const hold = EDGE_CLIMB_SHARE * climbLimit(E, bb.surf) * L / EDGE_CLIMB_PARTS;
      let over = 0;
      let z = ab.z;
      for (let k = 1; k <= EDGE_CLIMB_PARTS; k++) {
        const f = k / EDGE_CLIMB_PARTS;
        const zk = k < EDGE_CLIMB_PARTS ? contactHeight(E.track, ab.x + dx * f, ab.y + dy * f) : bb.z;
        if (zk - z > hold) over += zk - z - hold;
        z = zk;
      }
      c += over * E.climbSec;
      stall += over * E.climbSec;
    }
    if (c >= b.cost) return Infinity;
    if (steep && sweepFace(E.track, ab.x, ab.y, bb.x, bb.y, ab.z, E.climb, FLANK_PROBE)) {
      c += PLAN_FACE_SEC;
      stall += PLAN_FACE_SEC;
    }
  }
  E.head = head;
  E.L = L;
  E.v = v;
  E.t = t;
  E.dmg = dmg;
  E.stall = stall;
  E.turn = turn;
  return c;
}

// ---------------------------------------------------------------------------
// Whole-route line (route bake and per-build route costs).
// ---------------------------------------------------------------------------

/** wu between stages of a whole-route line. */
export const ROUTE_STEP = 32;
/** Candidates per stage of a whole-route line. */
export const ROUTE_MAX_CANDS = 9;
/** Chords between the stages this many either side of a stage give its chord candidates. */
export const ROUTE_CHORD_REACH = 4;
/** A pitch the car cannot hold speed on is still carried on momentum over this length (wu). */
export const ROUTE_PITCH_SPAN = 24;
/** Stall seconds are counted per this many wu of road (as the route model's stall rule has them). */
export const ROUTE_STALL_REF = 24;
/** Seconds per unit of grade over what the build climbs, per ROUTE_STALL_REF wu of stall. */
export const ROUTE_STALL_PER_GRADE = 5.8;

/**
 * The line a build drives along a whole route, `length` wu of plan chain from `chain` (see
 * walkChain), with no car, traffic, pit or previous plan: the planner's stations, candidates
 * (band centres, chords across bends, fixed points), node values and edge prices. A pitch the
 * build cannot hold speed on stalls it unless it is carried on momentum (carriesOverPitch).
 * `opts`: wearSec (seconds per point of integrity), isRain, lip(node, st, vRun) -> { lip, safe }
 * (a crest's landing damage at the speed the car holds there and the fastest it may take the crest).
 * Returns null when a station on the way has no legal range, else per stage k = 1..K (index k - 1):
 * d (wu along the chain), L (line length), t (seconds at the speeds the car strings together),
 * v, dmg (integrity), stall (seconds), surf, rough, grade, lat, x, y, vHold / vBoost (speeds held on
 * the stage's ground unboosted / boosted), turn (heading change into the
 * edge, rad), vBoost (boosted speed held on the stage's ground), lip (landing damage there).
 */
export function planRouteLine(track, spec, chain, length, opts = {}) {
  const lift = clamp(spec.liftFactor ?? 0.5, 0, LIFT_FACTOR_MAX);
  const carHeight = getVehicleHeight(spec);
  const canWade = Boolean(spec.hasSnorkel);
  const climb = faceClimbSlope(lift);
  const wearSec = opts.wearSec ?? 0.04;
  const isRain = Boolean(opts.isRain);
  const K = Math.max(1, Math.ceil(length / ROUTE_STEP));
  const step = length / K;
  const hasStructures = Boolean(track.structures && track.structures.length && track.getStructureCollision);
  const scenery = track.collidableScenery || [];

  // Stations.
  const stages = [];
  for (let k = 0; k <= K; k++) {
    const d = k * step;
    const w = walkChain(track, chain, d);
    if (!w.st.valid) return null;
    w.d = d;
    w.air = false;
    w.mids = [];
    w.midsNarrow = false;
    if (k > 0) {
      const prevSt = stages[k - 1].st;
      const endLo = Math.min(prevSt.latMin, w.st.latMin);
      const endHi = Math.max(prevSt.latMax, w.st.latMax);
      w.midsNarrow = stages[k - 1].corridor === w.corridor ? Math.abs(wrapAngle(w.st.heading - prevSt.heading)) > PLAN_MID_TURN : true;
      const dPrev = stages[k - 1].d;
      for (let dm = dPrev + CORRIDOR_DS; dm < d - 1; dm += CORRIDOR_DS) {
        const st = walkChain(track, chain, dm).st;
        w.mids.push({ st, f: (dm - dPrev) / (d - dPrev) });
        if (!st.valid || st.latMin > endLo || st.latMax < endHi) w.midsNarrow = true;
      }
    }
    const st = w.st;
    let lo = st.latMin + PLAN_EDGE_CLEARANCE;
    let hi = st.latMax - PLAN_EDGE_CLEARANCE;
    if (hi < lo) { const m = (st.latMin + st.latMax) / 2; lo = m; hi = m; }
    w.lo = lo;
    w.hi = hi;
    w.ends = [lo, clamp(0, lo, hi), hi].map((lat) => ({ x: st.x + st.nx * lat, y: st.y + st.ny * lat }));
    const r = Math.max(Math.abs(st.latMin), Math.abs(st.latMax)) + ROUTE_STEP + 12;
    w.scenery = scenery.filter((o) => {
      const dx = o.x - st.x;
      const dy = o.y - st.y;
      const rr = r + (o.radius || 0);
      return dx * dx + dy * dy < rr * rr;
    });
    w.boulders = [];
    stages.push(w);
  }

  // Candidates and node values.
  for (let k = 0; k <= K; k++) {
    const sg = stages[k];
    const st = sg.st;
    const cands = [];
    for (const b of st.bands) pushCand(cands, clamp(b.mid, sg.lo, sg.hi), b.kind);
    const ka = Math.max(0, k - ROUTE_CHORD_REACH);
    const kb = Math.min(K, k + ROUTE_CHORD_REACH);
    if (ka < k && kb > k) {
      for (const pa of stages[ka].ends) {
        for (const pb of stages[kb].ends) {
          const l = chordLateral(st, pa.x, pa.y, pb.x, pb.y);
          if (l !== null && l >= sg.lo && l <= sg.hi) pushCand(cands, l, 'chord');
        }
      }
    }
    for (let i = 0; i < PLAN_FIXED_POINTS; i++) {
      const f = PLAN_FIXED_POINTS === 1 ? 0.5 : i / (PLAN_FIXED_POINTS - 1);
      pushCand(cands, sg.lo + (sg.hi - sg.lo) * f, null);
    }
    sg.nodes = cands.slice(0, ROUTE_MAX_CANDS).map((c) => {
      const nd = specNode(track, spec, st, c.lat, 1, lift, carHeight);
      const b = nd.base;
      const valid = !b.blocked;
      const vHold = nd.vHold;
      const vHoldRun = vHold > 0 ? vHold * PLAN_RUN_FRACTION : PLAN_V_FLOOR;
      let stallSec = 0;
      if (valid && !(vHold > 0) && !carriesOverPitch(spec, b.surf, b.grade, ROUTE_PITCH_SPAN, { liftFactor: lift, roughness: b.roughT, isRain })) {
        stallSec = (PLAN_STALL_SEC + Math.max(0, b.grade - maxClimbGrade(spec, b.surf, { isRain })) * ROUTE_STALL_PER_GRADE) * (step / ROUTE_STALL_REF);
      }
      const crest = valid && opts.lip ? opts.lip(b, st, vHoldRun) : null;
      return {
        lat: c.lat, tag: c.tag, nd, base: b, valid,
        hazard: valid ? groundHazard(track, st, c.lat, nd, canWade, Math.max(40, vHoldRun), hasStructures) : 0,
        vHold, vHoldRun, stallSec,
        lip: crest ? crest.lip : 0,
        vSafe: crest && crest.safe < Infinity ? crest.safe : Infinity,
        cost: Infinity, from: -1, head: st.heading, lenIn: step, v: vHoldRun,
        dmgIn: 0, stallIn: 0, turnIn: 0,
      };
    });
  }

  // Dynamic programme.
  const E = edgeContext(track, spec, lift, climb, wearSec, isRain, 0);
  for (const n of stages[0].nodes) if (n.valid) n.cost = n.hazard;
  for (let k = 1; k <= K; k++) {
    const sg = stages[k];
    const prev = stages[k - 1].nodes;
    const steep = stageSteep(sg.st, stages[k - 1].st, climb);
    const hasObstacles = sg.scenery.length > 0;
    for (const b of sg.nodes) {
      if (!b.valid) continue;
      for (let i = 0; i < prev.length; i++) {
        const a = prev[i];
        if (!a.valid || !(a.cost + b.hazard < b.cost)) continue;
        const c = edgeCost(E, sg, a, b, true, sg.midsNarrow, steep, hasObstacles);
        if (c < b.cost) {
          b.cost = c;
          b.from = i;
          b.head = E.head;
          b.lenIn = E.L;
          b.v = E.v;
          b.dmgIn = E.dmg;
          b.stallIn = E.stall;
          b.turnIn = E.turn;
        }
      }
    }
  }
  const last = stages[K].nodes;
  let end = -1;
  for (let j = 0; j < last.length; j++) if (last[j].cost < Infinity && (end < 0 || last[j].cost < last[end].cost)) end = j;
  if (end < 0) return null;
  const path = new Array(K + 1);
  for (let k = K, j = end; k >= 0; k--) {
    path[k] = stages[k].nodes[j];
    j = path[k].from;
  }

  // Speeds the car strings together: no faster than it accelerates between stages (drive less
  // resistance, gravity included), slow enough to brake for the next.
  const vSeq = new Float64Array(K + 1);
  vSeq[0] = path[1].v;
  for (let k = 1; k <= K; k++) {
    const n = path[k];
    const bud = longitudinalBudget(spec, n.base.surf, n.base.grade, vSeq[k - 1], { liftFactor: lift, roughness: n.base.roughT, isRain });
    const acc = (bud.drive - bud.resist) / bud.mass;
    vSeq[k] = Math.min(n.v, Math.sqrt(Math.max(PLAN_V_FLOOR * PLAN_V_FLOOR, vSeq[k - 1] * vSeq[k - 1] + 2 * acc * n.lenIn)));
  }
  for (let k = K - 1; k > 0; k--) {
    const n = path[k];
    const aB = Math.max(20, estimateBrakingDecel(spec, vSeq[k], { surface: n.base.surf, slope: n.base.grade, isRain }));
    vSeq[k] = Math.min(vSeq[k], Math.sqrt(vSeq[k + 1] * vSeq[k + 1] + 2 * aB * path[k + 1].lenIn));
  }
  const out = { K, step, d: [], L: [], t: [], v: [], dmg: [], stall: [], surf: [], raw: [], rough: [], grade: [], lat: [], x: [], y: [], turn: [], vHold: [], vBoost: [], lip: [] };
  for (let k = 1; k <= K; k++) {
    const n = path[k];
    out.d.push(stages[k].d);
    out.L.push(n.lenIn);
    out.t.push(n.lenIn / Math.max(PLAN_V_FLOOR, (vSeq[k - 1] + vSeq[k]) / 2));
    out.v.push(vSeq[k]);
    out.dmg.push(n.dmgIn);
    out.stall.push(n.stallIn);
    out.surf.push(n.base.surf);
    out.raw.push(n.base.raw);
    out.rough.push(n.base.roughT);
    out.grade.push(n.base.grade);
    out.lat.push(n.lat);
    out.x.push(n.base.x);
    out.y.push(n.base.y);
    out.turn.push(n.turnIn);
    out.vHold.push(n.nd.vHold);
    out.vBoost.push(nodeBoost(n.nd));
    out.lip.push(n.lip);
  }
  return out;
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
  const pds = stageDistances(Infinity, prev.lat.length);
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
export function endTurnSpeed(spec, n, st, cornerOpts, cornerUse = PLAN_CORNER_USE) {
  const latRate = Math.cos(n.head) * st.nx + Math.sin(n.head) * st.ny;
  const sinT = Math.min(1, Math.abs(latRate));
  if (sinT < 0.02) return Infinity;
  const cosT = Math.sqrt(1 - sinT * sinT);
  const room = latRate > 0 ? st.latMax - PLAN_EDGE_CLEARANCE - n.lat : n.lat - (st.latMin + PLAN_EDGE_CLEARANCE);
  const r = Math.max(4, room) / Math.max(1e-6, 1 - cosT);
  return Math.max(minRadiusSpeed(spec, n.base.surf, cornerOpts), cornerSpeedForCurvature(spec, n.base.surf, 1 / r / cornerUse, cornerOpts));
}

/**
 * Speed envelope along a line: corner caps (3-point curvature on the car's yaw limit), braked
 * backwards from the horizon (estimateBrakingDecel with the node's surface and grade) and driven
 * forwards from the car's speed (longitudinalBudget). `v` is the most the car may carry at each
 * point, `vf` what it is expected to reach.
 */
export function speedEnvelope(spec, racer, xs, ys, surf, grade, air, { isRain = false, handlingFactor = 1, lift = 0.5, heading0 = 0, boostDist = 0, boostOn = null, raw = null, roadKappa = null, vEnd = Infinity, cornerUse = PLAN_CORNER_USE, brakeUse = PLAN_BRAKE_USE } = {}) {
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
  const w = clamp((racer.speed || 0) * PLAN_KAPPA_WINDOW_GAIN, PLAN_KAPPA_WINDOW_MIN, PLAN_KAPPA_WINDOW_MAX);
  for (let k = 0; k < K; k++) {
    if (air[k]) { cap[k] = Infinity; continue; }
    let i = k + 1;
    let a = i - 1;
    while (a > 0 && cum[i] - cum[a] < w) a--;
    // A window that reaches back to the car measures the car's merge onto the line, which pursuit
    // spreads over its look-ahead (the turn cap in ai.js prices it): measure the line's own bend
    // from the first point at least a window ahead of the car instead.
    if (a === 0 && cum[i] < w) {
      let j = i;
      while (j < K && cum[j] < w) j++;
      a = 1;
      i = Math.max(i, Math.min(K, j));
      if (i <= a) i = Math.min(K, a + 1);
    }
    let b = Math.min(K, i + 1);
    while (b < K && cum[b] - cum[i] < w) b++;
    let kappa;
    if (b === i || i === a) {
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
      ? Math.max(PLAN_V_FLOOR, minRadiusSpeed(spec, surf[k], { isRain }), cornerSpeedForCurvature(spec, surf[k], kappa / cornerUse, { isRain }))
      : (k > 0 ? cap[k - 1] : Infinity);
  }
  if (Number.isFinite(vEnd) && !air[K - 1]) cap[K - 1] = Math.min(cap[K - 1], Math.max(PLAN_V_FLOOR, vEnd));
  const v = new Array(K);
  v[K - 1] = cap[K - 1];
  for (let k = K - 2; k >= 0; k--) {
    const vn = Number.isFinite(v[k + 1]) ? v[k + 1] : 400;
    const aB = air[k + 1] ? 0 : Math.max(10, brakeUse * estimateBrakingDecel(spec, vn, { surface: surf[k], slope: grade[k], handlingFactor, isRain }));
    v[k] = Math.min(cap[k], Math.sqrt(vn * vn + 2 * aB * len[k + 1]));
  }
  const vf = new Array(K);
  let vPrev = Math.max(0, racer.speed || 0);
  for (let k = 0; k < K; k++) {
    let next = vPrev;
    if (!air[k]) {
      const boosted = cum[k + 1] <= boostDist && (raw || surf)[k] !== SURFACE_TYPES.PIT_STRIP && (!boostOn || boostOn[k]);
      const bud = longitudinalBudget(spec, surf[k], grade[k], vPrev, { liftFactor: lift, isRain, powerMult: boosted ? BOOST_POWER_MULT : 1 });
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
export function allowedSpeedNow(spec, racer, plan, fromIdx, distToFirst, { surface, slope = 0, handlingFactor = 1, brakeUse = PLAN_BRAKE_USE, isRain = false } = {}) {
  if (!plan || fromIdx >= plan.v.length) return Infinity;
  const vNext = plan.v[fromIdx];
  if (!Number.isFinite(vNext)) return Infinity;
  const aB = Math.max(10, brakeUse * estimateBrakingDecel(spec, Math.max(vNext, racer.speed || 0), { surface, slope, handlingFactor, isRain }));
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
