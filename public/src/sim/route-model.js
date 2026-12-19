// Route model: what the racer step would do on a stretch of ground, answered with the same
// driveline, material, grip and gravity functions it uses. The AI planner, lane scoring and
// speed targets read these instead of keeping their own climb or pull formulas.
// Isomorphic: no window, document or Node APIs.

import { SURFACE_PHYSICS } from '../config.js';
import { SURFACE_TYPES } from '../track-data.js';
import { GRAVITY, LIFT_FACTOR_MAX, RATED_REF_SPEED, MASS_MIN, MASS_MAX } from './constants.js';
import {
  drivelineFromSpec, drivelineSpec, gearTable, gearRpm, engineDriveForce, tractionLimit,
  slopeSin, slopeCos, aeroForce,
} from './driveline.js';
import { materialFor, terrainDragCoeff, computeWaterSpeedScale } from './materials.js';
import { mechGripFor, mechOf } from './mech-profile.js';
import { offroadPaceMult } from '../physics.js';

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

/** Lowest speed the model treats as "still moving" (a crawl). */
export const CRAWL_SPEED = 3;

const LOOSE = new Set([
  SURFACE_TYPES.DIRT, SURFACE_TYPES.ROCKS, SURFACE_TYPES.OFFROAD, SURFACE_TYPES.MUD,
  SURFACE_TYPES.WATER, SURFACE_TYPES.GRASS,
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
 * engine force capped by traction of the driven axles.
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
  let peak = material.grip * mechGripFor(spec, surface);
  if (surface === SURFACE_TYPES.WATER && sub > 0) peak *= Math.max(0.45, 1.0 - sub * 0.5);
  peak *= 1 + mechOf(spec, 'downforce') * (v / RATED_REF_SPEED) ** 2 / mass;
  const traction = tractionLimit(mass, peak, routeDriveMode(spec, surface), cos);
  let engine = 0;
  for (let i = 0; i < top; i++) {
    const g = gears[i];
    const f = engineDriveForce(driveline, g.torqueMult, gearRpm(v, rated, g.maxSpeedFrac), v, { gear: g.gear });
    if (f > engine) engine = f;
  }
  const pace = opts.pace ?? surfacePace(spec, surface, opts);
  const drag = terrainDragCoeff(pace, material.c0);
  const resist = (material.c0 * mechOf(spec, 'rollResist') * cos + drag * v * v) * mass
    + aeroForce(cda, v) + mass * GRAVITY * slopeSin(slope);
  return { drive: Math.min(engine, traction), engine, traction, resist, mass };
}

const sustainedMemo = new WeakMap();

/**
 * Highest speed the car can hold on this surface and grade (drive >= resistance), or 0 if it
 * cannot keep moving at a crawl (it stalls or slides back). Downhill it can exceed rated speed.
 */
export function sustainedSpeed(spec, surface, slope = 0, opts = {}) {
  const s = Math.round(clamp(slope, -1.5, 1.5) * 200) / 200;
  const pace = opts.pace ?? surfacePace(spec, surface, opts);
  const key = `${surface}|${s}|${Math.round(pace * 1000)}|${Math.round((opts.submersion ?? 0) * 100)}`;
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
      for (let k = 0; k < 18; k++) {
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
  const key = `${surface}|${Math.round((opts.submersion ?? 0) * 100)}`;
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

/** The neutral car's steepest paved climb from a crawl (lane scoring scales from it). */
export const NEUTRAL_MAX_CLIMB = maxClimbGrade(NEUTRAL_SPEC, SURFACE_TYPES.PAVEMENT);
