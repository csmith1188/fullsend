// Route model: what the racer step would do on a stretch of ground, answered with the same
// driveline, material, grip and gravity functions it uses. The AI planner, lane scoring and
// speed targets read these instead of keeping their own climb or pull formulas.
// Isomorphic: no window, document or Node APIs.

import { SURFACE_PHYSICS } from '../config.js';
import { SURFACE_TYPES } from '../track-data.js';
import { GRAVITY, LIFT_FACTOR_MAX, RATED_REF_SPEED, MASS_MIN, MASS_MAX, LEDGE_BASE_SLOPE, LEDGE_LIFT_GAIN } from './constants.js';
import {
  drivelineFromSpec, drivelineSpec, gearTable, gearRpm, engineDriveForce, tractionLimit,
  slopeSin, slopeCos, aeroForce,
} from './driveline.js';
import { materialFor, terrainDragCoeff, computeWaterSpeedScale, climbTraction } from './materials.js';
import { mechGripFor, mechOf } from './mech-profile.js';
import { offroadPaceMult, effectiveHandlingFor, handlingSurfaceKind } from '../physics.js';
import { yawSpeedRamp } from './tire-model.js';

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

/** Lowest speed the model treats as "still moving" (a crawl). */
export const CRAWL_SPEED = 3;

const LOOSE = new Set([
  SURFACE_TYPES.DIRT, SURFACE_TYPES.ROCKS, SURFACE_TYPES.OFFROAD, SURFACE_TYPES.MUD,
  SURFACE_TYPES.WATER, SURFACE_TYPES.ICE, SURFACE_TYPES.GRASS,
]);
const OFFROAD = new Set([SURFACE_TYPES.DIRT, SURFACE_TYPES.ROCKS, SURFACE_TYPES.OFFROAD]);

/** Driven axles on a surface. Selectable 4WD is engaged on loose ground, as the AI drives it. */
export function routeDriveMode(spec, surface) {
  const mode = spec?.drivetrainMode || 'AWD';
  if (mode === 'SELECT_4WD') return LOOSE.has(surface) ? '4WD' : 'RWD';
  return mode;
}

/** Surface pace (fraction of rated speed a neutral car settles at), as the racer step sets it. */
export function surfacePace(spec, surface, { liftFactor = null, roughness = 0, submersion = 0 } = {}) {
  const cfg = SURFACE_PHYSICS[surface] || SURFACE_PHYSICS.OFFROAD;
  const lift = liftFactor ?? clamp(spec?.liftFactor ?? 0.5, 0, LIFT_FACTOR_MAX);
  if (OFFROAD.has(surface)) return offroadPaceMult(surface, lift, roughness);
  if (surface === SURFACE_TYPES.WATER && submersion > 0) return cfg.speedMult * computeWaterSpeedScale(clamp(submersion, 0, 1));
  return cfg.speedMult;
}

function massOf(spec, driveline) {
  return clamp(driveline.mass ?? spec.mass ?? spec.weightFactor ?? 1, MASS_MIN, MASS_MAX);
}

/**
 * Drive force the car can put down and the resistance it meets at speed v on a grade
 * (rise/run, + uphill), in the racer step's units (mass * wu/s^2). Drive is the best gear's
 * engine force capped by traction of the driven axles. `opts.powerMult` scales engine power and
 * torque as the racer step does while boosting (BOOST_POWER_MULT); traction does not change.
 * `opts.isRain` (the track's flag) gives pavement its wet tire grip, here and in the functions below.
 */
export function longitudinalBudget(spec, surface, slope, v, opts = {}) {
  const driveline = drivelineFromSpec(spec);
  const mass = massOf(spec, driveline);
  const cda = driveline.cda ?? spec.cda ?? 1;
  const rated = spec.topSpeed || RATED_REF_SPEED;
  const gears = gearTable(spec);
  const top = clamp(Math.round(spec.maxGears ?? gears.length), 1, gears.length);
  const cos = slopeCos(slope);
  const material = materialFor(surface);
  const sub = clamp(opts.submersion ?? 0, 0, 1);
  let peak = material.grip * mechGripFor(spec, surface, Boolean(opts.isRain));
  if (surface === SURFACE_TYPES.WATER && sub > 0) peak *= Math.max(0.45, 1.0 - sub * 0.5);
  peak *= 1 + mechOf(spec, 'downforce') * (v / RATED_REF_SPEED) ** 2 / mass;
  const traction = tractionLimit(mass, peak, routeDriveMode(spec, surface), cos) * climbTraction(material, slope);
  let engine = 0;
  const powerMult = opts.powerMult ?? 1;
  for (let i = 0; i < top; i++) {
    const g = gears[i];
    const f = engineDriveForce(driveline, g.torqueMult, gearRpm(v, rated, g.maxSpeedFrac), v, { gear: g.gear, powerMult });
    if (f > engine) engine = f;
  }
  const pace = opts.pace ?? surfacePace(spec, surface, opts);
  const drag = terrainDragCoeff(pace, material.c0);
  const resist = (material.c0 * mechOf(spec, 'rollResist') * cos + drag * v * v) * mass
    + aeroForce(cda, v) + mass * GRAVITY * slopeSin(slope);
  return { drive: Math.min(engine, traction), engine, traction, resist, mass };
}

const sustainedMemo = new WeakMap();
const sustainedGrid = new WeakMap();
// Grade (rise/run) and surface pace steps of the solved speeds; speeds between are interpolated.
const SUSTAINED_SLOPE_STEP = 1 / 40;
const SUSTAINED_PACE_STEP = 1 / 50;

/**
 * Highest speed the car can hold on this surface and grade (drive >= resistance), or 0 if it
 * cannot keep moving at a crawl (it stalls or slides back). Downhill it can exceed rated speed.
 * With `opts.powerMult` (BOOST_POWER_MULT) it is the speed the car holds while boosting.
 * Solved every SUSTAINED_SLOPE_STEP of grade and SUSTAINED_PACE_STEP of surface pace (rough dirt)
 * and interpolated between; next to a grade it cannot hold, solved at the grade and pace themselves
 * (to 1/200 and 1/1000), so a stall is never interpolated away.
 */
export function sustainedSpeed(spec, surface, slope = 0, opts = {}) {
  const pace = opts.pace ?? surfacePace(spec, surface, opts);
  const sc = clamp(slope, -1.5, 1.5);
  const f = sc / SUSTAINED_SLOPE_STEP;
  const i0 = Math.floor(f);
  const w = f - i0;
  const g = pace / SUSTAINED_PACE_STEP;
  const j0 = Math.floor(g);
  const u = g - j0;
  // Grid points of this surface / submersion / power variant, by number (no key string per point).
  let memo = sustainedGrid.get(spec);
  if (!memo) { memo = new Map(); sustainedGrid.set(spec, memo); }
  const vk = `${surface}|${Math.round((opts.submersion ?? 0) * 100)}|${opts.powerMult ?? 1}|${opts.isRain ? 1 : 0}`;
  let grid = memo.get(vk);
  if (!grid) { grid = new Map(); memo.set(vk, grid); }
  const at = (i, j) => {
    const key = i * 4096 + j;
    let v = grid.get(key);
    if (v === undefined) {
      v = sustainedAt(spec, surface, i * SUSTAINED_SLOPE_STEP, j * SUSTAINED_PACE_STEP, opts);
      grid.set(key, v);
    }
    return v;
  };
  const a = at(i0, j0);
  const b = w < 1e-9 ? a : at(i0 + 1, j0);
  const c = u < 1e-9 ? a : at(i0, j0 + 1);
  const d = w < 1e-9 ? c : (u < 1e-9 ? b : at(i0 + 1, j0 + 1));
  if (a > 0 && b > 0 && c > 0 && d > 0) return (a + (b - a) * w) * (1 - u) + (c + (d - c) * w) * u;
  return sustainedAt(spec, surface, Math.round(sc * 200) / 200, Math.round(pace * 1000) / 1000, opts);
}

function sustainedAt(spec, surface, s, pace, opts) {
  const key = `${surface}|${s}|${Math.round(pace * 1000)}|${Math.round((opts.submersion ?? 0) * 100)}|${opts.powerMult ?? 1}|${opts.isRain ? 1 : 0}`;
  let memo = sustainedMemo.get(spec);
  if (!memo) { memo = new Map(); sustainedMemo.set(spec, memo); }
  const hit = memo.get(key);
  if (hit !== undefined) return hit;

  const o = { ...opts, pace };
  const net = (v) => {
    const b = longitudinalBudget(spec, surface, s, v, o);
    return b.drive - b.resist;
  };
  let result = 0;
  if (net(CRAWL_SPEED) >= 0) {
    const vMax = 2.5 * (spec.topSpeed || RATED_REF_SPEED);
    let lo = CRAWL_SPEED;
    let hi = null;
    for (let v = CRAWL_SPEED + 8; v <= vMax; v += 8) {
      if (net(v) < 0) { hi = v; break; }
      lo = v;
    }
    if (hi == null) {
      result = vMax;
    } else {
      for (let k = 0; k < 12; k++) {
        const m = (lo + hi) / 2;
        if (net(m) >= 0) lo = m;
        else hi = m;
      }
      result = lo;
    }
  }
  memo.set(key, result);
  return result;
}

const climbMemo = new WeakMap();

/** Steepest grade the car can climb from a crawl on this surface (drive and traction both hold). */
export function maxClimbGrade(spec, surface, opts = {}) {
  const key = `${surface}|${Math.round((opts.submersion ?? 0) * 100)}|${opts.isRain ? 1 : 0}`;
  let memo = climbMemo.get(spec);
  if (!memo) { memo = new Map(); climbMemo.set(spec, memo); }
  const hit = memo.get(key);
  if (hit !== undefined) return hit;
  const holds = (g) => {
    const b = longitudinalBudget(spec, surface, g, CRAWL_SPEED, opts);
    return b.drive >= b.resist;
  };
  let result = 0;
  if (holds(0)) {
    let lo = 0;
    let hi = 2;
    if (holds(hi)) {
      result = hi;
    } else {
      for (let k = 0; k < 24; k++) {
        const m = (lo + hi) / 2;
        if (holds(m)) lo = m;
        else hi = m;
      }
      result = lo;
    }
  }
  memo.set(key, result);
  return result;
}

/** Share of the speed a build holds on the flat that it brings to a steep pitch. */
export const PITCH_ENTRY_SHARE = 0.6;
/** Step (wu) the carry over a pitch is integrated at, and the speed (wu/s) that counts as stalled. */
const PITCH_STEP = 4;
const PITCH_STALL_SPEED = 8;

/**
 * Whether the build keeps moving over `len` wu of a `grade` (it may be steeper than maxClimbGrade)
 * when it arrives at PITCH_ENTRY_SHARE of the speed it holds on the flat on this surface: drive
 * and resistance of the racer step integrated along the pitch. A short steep pitch is carried on
 * momentum; a long one is not.
 */
export function carriesOverPitch(spec, surface, grade, len, opts = {}) {
  if (sustainedSpeed(spec, surface, grade, opts) > 0) return true;
  // A pitch as steep as the face the car can climb (faceClimbSlope in terrain-contact.js) stops
  // it at any speed: momentum carries nothing over it.
  if (grade >= LEDGE_BASE_SLOPE + ((opts.liftFactor ?? 0.5) - 0.5) * LEDGE_LIFT_GAIN) return false;
  const vFlat = sustainedSpeed(spec, surface, 0, opts);
  let v2 = (vFlat * PITCH_ENTRY_SHARE) ** 2;
  const steps = Math.max(1, Math.ceil(len / PITCH_STEP));
  const ds = len / steps;
  for (let i = 0; i < steps; i++) {
    const b = longitudinalBudget(spec, surface, grade, Math.sqrt(Math.max(0, v2)), opts);
    v2 += (2 * (b.drive - b.resist) / b.mass) * ds;
    if (v2 <= PITCH_STALL_SPEED * PITCH_STALL_SPEED) return false;
  }
  return true;
}

const NEUTRAL_SPEC = (() => {
  const d = drivelineSpec({});
  return Object.freeze({ ...d, topSpeed: d.ratedSpeed, maxGears: 5, drivetrainMode: 'AWD' });
})();

function cruiseExcess(spec) {
  const rated = spec.topSpeed || RATED_REF_SPEED;
  const v = rated * 0.55;
  const b = longitudinalBudget(spec, SURFACE_TYPES.PAVEMENT, 0, v);
  return Math.max(0, b.drive - b.resist) / b.mass;
}

const pullMemo = new WeakMap();

/**
 * Spare pulling acceleration at cruise (55% of rated speed, flat pavement) relative to a
 * neutral car: 1 = neutral, above 1 = more pull for hills, sand and passing.
 */
export function cruisePull(spec) {
  let v = pullMemo.get(spec);
  if (v === undefined) {
    v = cruiseExcess(spec) / Math.max(1e-6, cruiseExcess(NEUTRAL_SPEC));
    pullMemo.set(spec, v);
  }
  return v;
}

const PAVED_SURFACES = new Set([
  SURFACE_TYPES.PAVEMENT, SURFACE_TYPES.START_FINISH, SURFACE_TYPES.BOOST, SURFACE_TYPES.PIT_STRIP,
]);

/**
 * Yaw rate (rad/s) at full steering lock and speed v on a surface: the racer step's turnRate with
 * steer 1, no drift and no trail-braking, for the axles the AI drives there (routeDriveMode).
 * `throttle` adds the FWD power understeer. Part hooks on handling are not modelled.
 */
export function fullLockYawRate(spec, surface, v, { isRain = false, throttle = true, fwdSpeed = null } = {}) {
  const lift = clamp(spec?.liftFactor ?? 0.5, 0, LIFT_FACTOR_MAX);
  const effH = effectiveHandlingFor(spec, handlingSurfaceKind(surface, { isRain }), lift);
  const drive = routeDriveMode(spec, surface);
  const paved = PAVED_SURFACES.has(surface);
  const speed = Math.abs(v);
  const highSpeedNorm = clamp(speed / 211, 0, 1.30);
  const excessSpeed = Math.max(0, highSpeedNorm - 0.18);
  let speedPenaltyRate = 1.65 / Math.pow(clamp(effH, 0.45, 1.65), 1.15);
  if (drive === 'FWD' && throttle) speedPenaltyRate *= 1.24;
  else if (drive === '4WD' && paved) speedPenaltyRate *= 1.26;
  const speedTurnMult = clamp(1 / (1 + excessSpeed * speedPenaltyRate), 0.28, 1.0);
  const grassUndersteer = (surface === SURFACE_TYPES.GRASS && highSpeedNorm > 0.35)
    ? clamp(1.0 - (highSpeedNorm - 0.35) * (drive === 'FWD' ? 0.29 : 0.58), 0.48, 1.0)
    : 1.0;
  const driveTurnMult = drive === 'RWD' ? 1.04 : (drive === '4WD' && paved) ? 0.90 : 1.0;
  const steerMult = (SURFACE_PHYSICS[surface] || SURFACE_PHYSICS.OFFROAD).steerMult ?? 1.0;
  const handlingTurnScale = effH / Math.max(0.4, spec?.handlingFactor ?? 1.0);
  // The racer step ramps steering in on the forward speed (a slide has less), understeer on the total.
  const speedRatio = yawSpeedRamp((fwdSpeed ?? speed) / mechOf(spec, 'yawRamp'));
  return (spec?.handling ?? 0) * handlingTurnScale * driveTurnMult * speedTurnMult * grassUndersteer * speedRatio * steerMult;
}

const cornerMemo = new WeakMap();
// log(1e-5) * 50 = -576 (the smallest curvature that is not a straight) up to the cap.
const CORNER_BUCKET_OFFSET = 600;
const CORNER_BUCKET_MAX = 150;
const CORNER_BUCKETS = CORNER_BUCKET_OFFSET + CORNER_BUCKET_MAX + 1;
// Surface name -> small integer for numeric memo keys (the order never changes a result).
const SURFACE_INDEX = new Map(Object.values(SURFACE_TYPES).map((v, i) => [v, i]));

const minRadiusMemo = new WeakMap();

/**
 * The highest speed at which the car still turns its tightest (full-lock radius within 2% of the
 * smallest it has). Below it the steering, not grip, sets the radius: slowing further only turns
 * the car slower, so no corner cap needs to go under it (a turn tighter than that radius is run
 * wide at any speed). Memoised per spec, surface and rain.
 */
export function minRadiusSpeed(spec, surface, opts = {}) {
  const isRain = Boolean(opts.isRain);
  let bySpec = minRadiusMemo.get(spec);
  if (!bySpec) { bySpec = new Map(); minRadiusMemo.set(spec, bySpec); }
  const key = `${surface}|${isRain ? 1 : 0}`;
  const hit = bySpec.get(key);
  if (hit !== undefined) return hit;
  const yawOpts = { isRain, throttle: true };
  const radius = (v) => v / Math.max(1e-6, fullLockYawRate(spec, surface, v, yawOpts));
  const rMin = radius(4);
  let v = 4;
  while (v < 200 && radius(v + 1) <= rMin * 1.02) v += 1;
  bySpec.set(key, v);
  return v;
}

/**
 * Highest speed at which full lock still bends the path to curvature `kappa` (1/wu) on this
 * surface: fullLockYawRate(v) / v >= kappa. In a steady turn the slip angle settles and the path
 * follows the heading, so this is the corner limit the racer step allows. Infinity for a straight.
 */
export function cornerSpeedForCurvature(spec, surface, kappa, opts = {}) {
  const k = Math.abs(kappa);
  if (!(k > 1e-5)) return Infinity;
  // Curvature buckets of ~2%: the memo stays small and the answer is the same for every caller.
  // (A typed array per spec, surface and option set, indexed by bucket: this runs on every edge
  // of the AI's line search.) Buckets past e^3 (a turn tighter than 0.05 wu radius) share one.
  const bucket = Math.min(CORNER_BUCKET_MAX, Math.round(Math.log(k) * 50));
  let si = SURFACE_INDEX.get(surface);
  if (si === undefined) { si = SURFACE_INDEX.size; SURFACE_INDEX.set(surface, si); }
  const isRain = Boolean(opts.isRain);
  const throttle = opts.throttle !== false;
  const variant = (si * 2 + (isRain ? 1 : 0)) * 2 + (throttle ? 1 : 0);
  let tables = cornerMemo.get(spec);
  if (!tables) { tables = []; cornerMemo.set(spec, tables); }
  let table = tables[variant];
  if (!table) { table = new Float64Array(CORNER_BUCKETS).fill(NaN); tables[variant] = table; }
  const hit = table[bucket + CORNER_BUCKET_OFFSET];
  if (hit === hit) return hit;
  const kq = Math.exp(bucket / 50);
  const yawOpts = { isRain, throttle };
  const turns = (v) => fullLockYawRate(spec, surface, v, yawOpts) >= kq * v;
  const vMax = 2.5 * (spec?.topSpeed || RATED_REF_SPEED);
  let result;
  if (turns(vMax)) {
    result = Infinity;
  } else {
    // Below the yaw ramp the rate grows with speed; find the first speed that turns, then the last.
    let lo = 1;
    let found = false;
    for (let v = 4; v <= vMax; v += 4) {
      if (turns(v)) { lo = v; found = true; break; }
    }
    if (!found) {
      result = CRAWL_SPEED;
    } else {
      let hi = vMax;
      for (let i = 0; i < 24; i++) {
        const m = (lo + hi) / 2;
        if (turns(m)) lo = m;
        else hi = m;
      }
      result = lo;
    }
  }
  table[bucket + CORNER_BUCKET_OFFSET] = result;
  return result;
}

