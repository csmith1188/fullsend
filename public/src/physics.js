// F-Zero-inspired arcade rallycross physics engine.
// Handles pavement vs. dirt/rock grip, L/R lean-drift, boost pads,
// shield/turbo energy, wall bounces, car-to-car collisions, and lap progress.

import { SURFACE_PHYSICS, TOTAL_LAPS, GEAR_RATIOS, DNF_REASONS, SPEED_TO_MPH, applyBuildToSpec, getVehicleHeight, isVehicleDead } from './config.js';
import { SURFACE_TYPES, SCENERY_TYPES } from './track-data.js';
import { driveSurfaceFor } from './track.js';
import { STRUCTURE_RACER_MARGIN, structurePushOut } from './structures.js';
import { dummyColorToHex } from './dummy-cars.js';
import {
  REQUIRED_SLOTS,
  OPTIONAL_SLOTS,
  PARTS_CATALOG,
  computeBuildStats,
  immobilizingSlots,
  cloneBuildForRace,
  nextSeededRand,
  getInstalledPartsForSlot,
  compilePartHooksFromBuild,
  runSimHook,
} from './parts-data.js';
export * from './sim/constants.js';
export * from './sim/driveline.js';
export * from './sim/materials.js';
export { DAMAGE_CAUSES, setDamageObserver } from './sim/damage-model.js';
import { DAMAGE_CAUSES, resolveDamage } from './sim/damage-model.js';
import {
  sampleFootprint, axleCompression, geometryDamageRates, abrasionRate, flankContact, flankDamage, heightQuantum, sweepFace,
  faceClimbSlope, supportHeightAt, FOOTPRINT_HALF_LENGTH,
} from './sim/terrain-contact.js';
export * from './sim/terrain-contact.js';
import {
  CONTACT_DROOP, CONTACT_UP_ACCEL, CONTACT_SMOOTH_PER_LEVEL, ballisticZ, sweepTouchdown, groundGradient, removeNormalVelocity,
  landingDamage, landingScrub, airDragScale, notifyLanding, contactGravity,
} from './sim/jump-predictor.js';
export * from './sim/jump-predictor.js';
const FOOTPRINT_SCRATCH = {};
const CONTACT_FOOTPRINT = {};
const LANDING_GRAD = { hx: 0, hy: 0 };
const LANDING_VEL = { vx: 0, vy: 0, vz: 0 };
import {
  REVERSE_GEAR_RATIO, GRAVITY, RATED_REF_SPEED, MASS_MIN, MASS_MAX, REVERSE_SPEED_RANGE, LIFT_FACTOR_MAX,
  LEDGE_BASE_SLOPE, LEDGE_LIFT_GAIN, DIRT_NEUTRAL_PUSH, MANUAL_SHIFT_COOLDOWN, AUTO_SHIFT_COOLDOWN,
  AUTO_SHIFT_CUT, AUTO_REVERSE_MAX_SPEED, AUTO_REVERSE_HOLD, PARKING_HOLD_SPEED, LOCKED_CENTER_BIND, BIND_SCRUB,
  DRIVEN_AXLE_SHARE,
} from './sim/constants.js';
import { mechGripFor, mechOf, tireLateralScale, MECH_GRIP_GROUP } from './sim/mech-profile.js';
export * from './sim/mech-profile.js';
import {
  drivelineFromSpec, gearRpm, engineDriveForce, tractionLimit, slopeSin, slopeCos, aeroForce,
  stepLongitudinal, guardSpeedScale, engineBrakeForce, brakeWeightFactor, serviceBrakeAccel, frontBrakeGripLimit,
  rearBrakeGripLimit, gearTable,
} from './sim/driveline.js';
import {
  longitudinalUsage, lateralGripScale, lateralTractionScale, yawSpeedRamp, holdsLaterally,
} from './sim/tire-model.js';
import {
  computeWaterSpeedScale, terrainRoughness, lowLiftVulnerability, dirtResistance, materialFor, terrainDragCoeff, abrasionOn, looseClimb, climbTraction, MATERIALS,
} from './sim/materials.js';

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Manual turbo boost integrity drain per second before Wear Armor. */
export const MANUAL_BOOST_WEAR_RATE = 25.5;
/** Engine power multiplier while boosting (grounded). Boost is a boost to power, never mid-air speed. */
export const BOOST_POWER_MULT = 3.0;
/** Engine power multiplier while boosting during a drift. */
export const DRIFT_BOOST_POWER_MULT = 1.65;
/** Base drift wear rate (Integrity/s) at light-car weightFactor (0.72) before Wear Armor. */
export const DRIFT_WEAR_BASE_RATE = 9.0;
/** Reference light-car weightFactor (light cars pay low drift wear; heavier rigs scale steeply). */
export const DRIFT_WEAR_REF_WEIGHT = 0.72;
/** Weight exponent for drift wear so heavy builds pay steeply unless mitigated by Wear Armor. */
export const DRIFT_WEAR_WEIGHT_EXP = 1.7;
/** Minimum ground speed (world units/s) before drifting starts causing wear. */
export const DRIFT_WEAR_MIN_SPEED = 25;
/** Speed (world units/s) at which drift wear reaches full rate. */
export const DRIFT_WEAR_FULL_SPEED = 110;
/** Minimum Integrity required to engage manual boost or drift. */
export const LOW_INTEGRITY_ACTION_FLOOR = 8;
/** Max Integrity/s wear from pinning RPM at redline in a Manual transmission (before Wear Armor). */
export const MANUAL_REDLINE_WEAR_RATE = 4.8;
/** Max Integrity/s wear from bogging/lugging the engine in a Manual transmission (before Wear Armor). */
export const MANUAL_BOG_WEAR_RATE = 3.6;

/** Wet-pavement lateral grip and braking multipliers during rain. */
export const WET_PAVEMENT_GRIP_MULT = 0.68;
export const WET_PAVEMENT_BRAKE_MULT = 0.86;

/**
 * Wet-pavement effective handling multiplier during rain.
 * Rain reduces asphalt grip for everyone, with lighter vehicles retaining much
 * more handling than heavier builds (whose lateral inertia and hydroplaning
 * degrade wet-pavement cornering and braking more steeply).
 */
export function wetPavementHandlingMult(weightFactor = 1.0) {
  const w = clamp(weightFactor ?? 1.0, 0.65, 1.85);
  const weightScale = clamp(Math.pow(1.0 / w, 0.45), 0.74, 1.18);
  return clamp(0.84 * weightScale, 0.62, 0.96);
}

/**
 * Which handling blend a surface uses: 'mud' (mud, or water the car is in), 'dirtTrack',
 * 'dirt' (dirt, offroad, rocks), 'wetPaved' (paved in rain) or 'paved' (everything else).
 */
export function handlingSurfaceKind(surface, { isRain = false, inWater = false } = {}) {
  if (surface === SURFACE_TYPES.ICE) return 'mud';
  if (surface === SURFACE_TYPES.MUD || (surface === SURFACE_TYPES.WATER && inWater)) return 'mud';
  if (surface === SURFACE_TYPES.DIRT_TRACK) return 'dirtTrack';
  if (surface === SURFACE_TYPES.DIRT || surface === SURFACE_TYPES.OFFROAD || surface === SURFACE_TYPES.ROCKS) return 'dirt';
  const paved = surface === SURFACE_TYPES.PAVEMENT || surface === SURFACE_TYPES.START_FINISH
    || surface === SURFACE_TYPES.BOOST || surface === SURFACE_TYPES.PIT_STRIP;
  return paved && isRain ? 'wetPaved' : 'paved';
}

/**
 * Effective handling on a surface, before part hooks. The racer step and the AI planner both
 * use this, so the AI judges corners with the handling the car really has there.
 *  - paved: 100% handling; dirt track: 50% handling + full lift bonus;
 *  - dirt/rocks: half the handling bonus + 75% lift bonus; mud: lift bonus only;
 *  - wet paved: handling scaled down by weight.
 */
export function effectiveHandlingFor(spec, kind, liftFactor = clamp(spec?.liftFactor ?? 0.5, 0, LIFT_FACTOR_MAX)) {
  const base = spec?.handlingFactor ?? 1.0;
  const hBonus = base - 1.0;
  const lBonus = (liftFactor - 0.5) * 1.05;
  if (kind === 'mud') return clamp(1.0 + lBonus, 0.45, 1.65);
  if (kind === 'dirtTrack') {
    // Packed dirt: pavement handling scaled by the tyres' grip there, and never worse than loose dirt.
    const packed = base * MATERIALS.DIRT_TRACK.grip / MATERIALS.PAVEMENT.grip;
    return clamp(Math.max(packed, 1.0 + hBonus * 0.5 + lBonus * 0.75), 0.45, 1.65);
  }
  if (kind === 'dirt') return clamp(1.0 + hBonus * 0.5 + lBonus * 0.75, 0.45, 1.65);
  if (kind === 'wetPaved') return clamp(base * wetPavementHandlingMult(spec?.weightFactor ?? 1.0), 0.45, 1.65);
  return base;
}

/**
 * Surface pace on dirt, rocks and offroad as a fraction of rated speed: higher lift crosses them
 * faster; the dirt groove floor depends on roughness. Becomes terrain drag (terrainDragCoeff).
 */
export function offroadPaceMult(surface, liftFactor, roughness) {
  if (surface === SURFACE_TYPES.DIRT) return dirtResistance(liftFactor, roughness, DIRT_NEUTRAL_PUSH).speedMult;
  const liftCurve = Math.pow(liftFactor, 2.3);
  const [minLiftMult, maxLiftMult] = surface === SURFACE_TYPES.ROCKS
    ? [0.38, 1.12]
    : (surface === SURFACE_TYPES.OFFROAD ? [0.40, 1.10] : [0.58, 1.18]);
  return minLiftMult + (maxLiftMult - minLiftMult) * liftCurve;
}

/**
 * Continuous drift wear rate (Integrity/s), scaled by vehicle weight and mitigated by Wear Armor.
 * `wearMult` is a Blue or Black bot's help (spec.driftWearMult); 1 for everyone else.
 */
export function computeDriftWearRate(weightFactor, speed, wearArmor = 0, wearMult = 1) {
  if (!(speed > DRIFT_WEAR_MIN_SPEED)) return 0;
  const speedScale = clamp(
    (speed - DRIFT_WEAR_MIN_SPEED) / (DRIFT_WEAR_FULL_SPEED - DRIFT_WEAR_MIN_SPEED),
    0,
    1
  );
  const weight = clamp(weightFactor ?? 1.0, 0.65, 1.85);
  const weightScale = Math.pow(weight / DRIFT_WEAR_REF_WEIGHT, DRIFT_WEAR_WEIGHT_EXP);
  const wearMitigation = 1.0 - clamp(wearArmor ?? 0, 0, 0.70);
  return DRIFT_WEAR_BASE_RATE * weightScale * speedScale * wearMitigation * wearMult;
}

/**
 * The automatic box only upshifts when the next gear pulls at least as hard at this speed, so it
 * never shifts into a gear that cannot hold the current pace (power-limited, not torque-limited).
 */
function autoUpshiftPays(spec, gear, speed, lostGear) {
  let next = gear + 1;
  if (lostGear != null && next === lostGear) next += 1;
  const gears = gearTable(spec);
  const cur = gears[clamp(gear - 1, 0, gears.length - 1)];
  const nxt = gears[clamp(next - 1, 0, gears.length - 1)];
  if (!cur || !nxt || nxt === cur) return true;
  const driveline = drivelineFromSpec(spec);
  const rated = spec.topSpeed || RATED_REF_SPEED;
  const v = Math.max(0, speed);
  const fCur = engineDriveForce(driveline, cur.torqueMult, gearRpm(v, rated, cur.maxSpeedFrac), v, { gear });
  const fNext = engineDriveForce(driveline, nxt.torqueMult, gearRpm(v, rated, nxt.maxSpeedFrac), v, { gear: next });
  return fNext >= fCur * 0.98;
}

/**
 * Deceleration (wu/s^2) a build can count on when it brakes at `speed` on `surface`: half-scale
 * service brake (capped by front grip, which downforce raises with speed), engine braking in 4th,
 * rolling, aero and gravity on `slope` (rise/run along the travel, + uphill: downhill takes longer
 * to stop). `isRain` (the track's flag) gives pavement its wet tire grip and wet brake penalty.
 * Planning only (AI and lab drivers), so they brake from the same force model the car runs on.
 */
export function estimateBrakingDecel(spec, speed, { surface = SURFACE_TYPES.PAVEMENT, handlingFactor = null, slope = 0, isRain = false } = {}) {
  const surfCfg = SURFACE_PHYSICS[surface] || SURFACE_PHYSICS.OFFROAD;
  const material = materialFor(surface);
  const driveline = drivelineFromSpec(spec);
  const mass = clamp(driveline.mass ?? spec.weightFactor ?? 1, MASS_MIN, MASS_MAX);
  const v = Math.max(0, speed);
  // Yaw inertia (chassis) changes turning, not braking.
  const hf = (handlingFactor ?? spec.handlingFactor ?? 1) / (spec.yawResponse ?? 1);
  const weightBrakeMult = Math.pow(1 / brakeWeightFactor(mass), 1.15) / Math.max(1.0, Math.sqrt(spec.weightWearMult ?? 1));
  const wetBrakeMult = handlingSurfaceKind(surface, { isRain }) === 'wetPaved' ? WET_PAVEMENT_BRAKE_MULT : 1;
  const base = (spec.baseAccel ?? 159.375) * surfCfg.accelMult * weightBrakeMult * clamp(0.75 + hf * 0.25, 0.75, 1.15) * wetBrakeMult;
  const cos = slopeCos(slope);
  // Peak grip as the racer step has it at this speed: tyres per material, plus downforce load.
  const peakGrip = material.grip * mechGripFor(spec, surface, isRain) * (1 + mechOf(spec, 'downforce') * (v / RATED_REF_SPEED) ** 2 / mass);
  const front = spec.frontBrakesBroken
    ? 0
    : Math.min(serviceBrakeAccel(base, clamp(spec.frontBrakeFactor ?? 1, 0.65, 1.35), v), frontBrakeGripLimit(1, peakGrip, cos));
  const rated = spec.topSpeed || RATED_REF_SPEED;
  const gears = gearTable(spec);
  const g4 = gears[Math.min(3, gears.length - 1)];
  const engine = spec.noPowerOutput
    ? 0
    : engineBrakeForce(driveline, rated, g4.torqueMult, Math.min(1, gearRpm(v, rated, g4.maxSpeedFrac)), 0, mechOf(spec, 'engineBrake')) / mass;
  return front + engine + material.c0 * mechOf(spec, 'rollResist') * cos + aeroForce(driveline.cda ?? spec.cda ?? 1, v) / mass
    + GRAVITY * slopeSin(slope);
}

function nextValidManualGear(curGear, dir, lostGear, maxGears = GEAR_RATIOS.length) {
  let g = curGear + dir;
  if (lostGear != null && g === lostGear) {
    g += dir;
  }
  if (g < 0 || g > maxGears) return curGear;
  return g;
}

const BROKEN_SLOT_SHORT_LABELS = {
  suspension: 'SUSP.',
  axles: 'AXLES',
  frontBrakes: 'FRONT BRAKES',
  rearBrakes: 'REAR BRAKES',
  steering: 'STEERING',
  engine: 'ENGINE',
  tires: 'TIRES',
  transmission: 'TRANS',
  drivetrain: 'DRIVETRAIN',
};

/** HUD labels for missing or broken parts; `state` is the racer (or its lostGear / side / end fields). */
export function computeBrokenPartLabels(liveBuild, { lostGear = null, tireDragSide = 0, suspensionBrokenEnd = 0, axleBrokenEnd = 0 } = {}) {
  if (!liveBuild || !liveBuild.parts) return [];
  const labels = [];
  for (const slot of REQUIRED_SLOTS) {
    const inst = liveBuild.parts[slot.key];
    const def = inst ? PARTS_CATALOG[inst.partId] : null;
    if (!inst || !def || inst.broken) {
      let label = BROKEN_SLOT_SHORT_LABELS[slot.key] || slot.label;
      if (slot.key === 'transmission' && lostGear != null) {
        label = `TRANS (NO G${lostGear})`;
      } else if (slot.key === 'tires' && tireDragSide !== 0) {
        label = `TIRES (${tireDragSide < 0 ? 'LEFT' : 'RIGHT'})`;
      } else if (slot.key === 'suspension' && suspensionBrokenEnd) {
        label = `SUSP. (${suspensionBrokenEnd < 0 ? 'FRONT' : 'REAR'})`;
      } else if (slot.key === 'axles' && axleBrokenEnd) {
        label = `AXLES (${axleBrokenEnd < 0 ? 'FRONT' : 'REAR'})`;
      }
      labels.push(label);
    }
  }
  for (const slot of OPTIONAL_SLOTS) {
    const installed = getInstalledPartsForSlot(liveBuild, slot.key);
    for (const inst of installed) {
      if (inst && inst.broken && PARTS_CATALOG[inst.partId]) {
        labels.push(String(PARTS_CATALOG[inst.partId].name || inst.partId).toUpperCase());
      }
    }
  }
  return labels;
}

/**
 * Height a car at rest sits at: its footprint's support height (sim/terrain-contact.js), the same
 * ground the contact model follows. Spawns, resets and touchdowns use it, so a car placed on 8-bit
 * pixel noise does not start a fraction of a unit above its ground and fall with the drive cut.
 */
export function restingHeightAt(track, x, y, heading = 0) {
  return supportHeightAt(track, x, y, Math.cos(heading), Math.sin(heading));
}

// ---------------------------------------------------------------------------
// Barrier walls. A wall stops a car whose body is below its top; a car never ends up on the far
// side of a wall it touched. Only a clean flight over the wall can land beyond it.
// ---------------------------------------------------------------------------
const WALL_CLEAR_MARGIN = 0.5;  // body this far below the wall top still clears it
const WALL_SWEEP_STEP = 0.5;    // path sample spacing (wu): no tunnelling through corners at speed
const WALL_BOUNCE_PUSH = 3.2;   // how far a bounce moves the car off the wall
const WALL_EXIT_REACH = 32;     // how far a clipped car is searched back out of a wall
const WALL_RING_DIRS = 16;
const WALL_RING_COS = new Float64Array(WALL_RING_DIRS);
const WALL_RING_SIN = new Float64Array(WALL_RING_DIRS);
for (let k = 0; k < WALL_RING_DIRS; k++) {
  WALL_RING_COS[k] = Math.cos((k / WALL_RING_DIRS) * Math.PI * 2);
  WALL_RING_SIN[k] = Math.sin((k / WALL_RING_DIRS) * Math.PI * 2);
}

function isWallOrOob(surface) {
  return surface === SURFACE_TYPES.WALL || surface === SURFACE_TYPES.OUT_OF_BOUNDS;
}

/**
 * First wall pixel the car's centre meets on its way from (x0, y0) to (x1, y1) with its body at
 * `z` below the wall top. Returns the last point before it (on the approach side) and the wall
 * point, or null when the path is clear.
 */
function sweepWall(track, x0, y0, x1, y1, z, out) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const n = Math.max(1, Math.ceil(Math.hypot(dx, dy) / WALL_SWEEP_STEP));
  let px = x0;
  let py = y0;
  for (let i = 1; i <= n; i++) {
    const t = i / n;
    const sx = x0 + dx * t;
    const sy = y0 + dy * t;
    if (track.getSurfaceAt(sx, sy) === SURFACE_TYPES.WALL && z < track.getHeightAt(sx, sy) - WALL_CLEAR_MARGIN) {
      out.x = px;
      out.y = py;
      out.hx = sx;
      out.hy = sy;
      return out;
    }
    px = sx;
    py = sy;
  }
  return null;
}
const WALL_SWEEP_HIT = { x: 0, y: 0, hx: 0, hy: 0 };

/**
 * Unit normal of the wall at (x, y), pointing out of it toward (ax, ay) (the approach side).
 * Estimated from which nearby pixels are not wall; falls back to the direction toward (ax, ay).
 */
function wallNormalToward(track, x, y, ax, ay, out) {
  let nx = 0;
  let ny = 0;
  for (let r = 2; r <= 4; r += 2) {
    for (let k = 0; k < WALL_RING_DIRS; k++) {
      if (track.getSurfaceAt(x + WALL_RING_COS[k] * r, y + WALL_RING_SIN[k] * r) !== SURFACE_TYPES.WALL) {
        nx += WALL_RING_COS[k];
        ny += WALL_RING_SIN[k];
      }
    }
  }
  const tx = ax - x;
  const ty = ay - y;
  const tLen = Math.hypot(tx, ty);
  const nLen = Math.hypot(nx, ny);
  if (nLen > 1e-6 && (tLen < 1e-6 || nx * tx + ny * ty > 0)) {
    out.x = nx / nLen;
    out.y = ny / nLen;
  } else if (tLen > 1e-6) {
    out.x = tx / tLen;
    out.y = ty / tLen;
  } else {
    out.x = 0;
    out.y = 0;
  }
  return out;
}
const WALL_NORMAL = { x: 0, y: 0 };

/** True when a car centred at (x, y) and a little further along (dx, dy) is on open ground. */
function wallPushClear(track, x, y, dx, dy) {
  return !isWallOrOob(track.getSurfaceAt(x, y)) && !isWallOrOob(track.getSurfaceAt(x + dx, y + dy));
}

/**
 * Nearest open ground (not wall, not out of bounds) for a car whose centre is inside a wall at
 * (x, y). Searched first straight back along (bx, by) (the way it came in), then in rings, the
 * side facing (bx, by) preferred. Returns the point with a one-unit margin off the wall, or null.
 */
function findWallExit(track, x, y, bx, by, out) {
  const bLen = Math.hypot(bx, by);
  if (bLen > 1e-6) {
    const ux = bx / bLen;
    const uy = by / bLen;
    for (let d = WALL_SWEEP_STEP; d <= WALL_EXIT_REACH; d += WALL_SWEEP_STEP) {
      const sx = x + ux * d;
      const sy = y + uy * d;
      if (!isWallOrOob(track.getSurfaceAt(sx, sy))) {
        const mx = sx + ux;
        const my = sy + uy;
        const useMargin = !isWallOrOob(track.getSurfaceAt(mx, my));
        out.x = useMargin ? mx : sx;
        out.y = useMargin ? my : sy;
        out.nx = ux;
        out.ny = uy;
        return out;
      }
    }
  }
  const ux = bLen > 1e-6 ? bx / bLen : 0;
  const uy = bLen > 1e-6 ? by / bLen : 0;
  for (let r = 1; r <= WALL_EXIT_REACH; r++) {
    let best = -1;
    let bestDot = -Infinity;
    for (let k = 0; k < WALL_RING_DIRS; k++) {
      if (isWallOrOob(track.getSurfaceAt(x + WALL_RING_COS[k] * r, y + WALL_RING_SIN[k] * r))) continue;
      const dot = WALL_RING_COS[k] * ux + WALL_RING_SIN[k] * uy;
      if (dot > bestDot) {
        bestDot = dot;
        best = k;
      }
    }
    if (best >= 0) {
      const c = WALL_RING_COS[best];
      const s = WALL_RING_SIN[best];
      const useMargin = !isWallOrOob(track.getSurfaceAt(x + c * (r + 1), y + s * (r + 1)));
      out.x = x + c * (useMargin ? r + 1 : r);
      out.y = y + s * (useMargin ? r + 1 : r);
      out.nx = c;
      out.ny = s;
      return out;
    }
  }
  return null;
}
const WALL_EXIT = { x: 0, y: 0, nx: 0, ny: 0 };

export function createRacer(vehicleSpec, slot, isPlayer, index, initialZ = 0, transmission = 'AUTO', options = null) {
  const rawBuild = (options && options.build) || (vehicleSpec && vehicleSpec._build) || null;
  const liveBuild = rawBuild ? cloneBuildForRace(rawBuild) : null;
  const baseSpec = (options && options.baseSpec) || (vehicleSpec && vehicleSpec._baseSpec) || { ...vehicleSpec };
  const baseSeed = Number.isFinite(options?.seed) ? (options.seed | 0) : 1337;
  let rngState = (((baseSeed * 1664525) + ((index + 1) * 1013904223)) >>> 0) || 1;

  const rollRand = () => {
    const res = nextSeededRand(rngState);
    rngState = res.nextState;
    return res.value;
  };

  const effTransMode = isPlayer ? transmission : 'AUTO';
  const maxGears = clamp(
    vehicleSpec.maxGears ?? (effTransMode === 'MANUAL' ? GEAR_RATIOS.length : 4),
    1,
    GEAR_RATIOS.length
  );

  // Pre-roll random break effects for any parts that start missing or already broken (e.g. Practice mode)
  let lostGear = null;
  if (
    vehicleSpec.transmissionBroken &&
    !vehicleSpec.transmissionMissing &&
    (vehicleSpec.transmissionMode === 'MANUAL' || transmission === 'MANUAL')
  ) {
    lostGear = 1 + Math.floor(rollRand() * maxGears);
  }
  let tireDragSide = 0;
  if (vehicleSpec.tiresBroken) {
    tireDragSide = rollRand() < 0.5 ? -1 : 1;
  }
  let stuckSteer = null;
  if (vehicleSpec.steeringBroken) {
    stuckSteer = Number(((rollRand() * 2) - 1).toFixed(3));
  }
  // Broken suspension / axles fail at one end (-1 front, 1 rear). The axle end decides which wheels
  // still drive, so the spec is worked out again once it is known.
  let suspensionBrokenEnd = 0;
  if (liveBuild?.parts?.suspension?.broken) suspensionBrokenEnd = rollRand() < 0.5 ? -1 : 1;
  let axleBrokenEnd = 0;
  let liveSpec = vehicleSpec;
  if (liveBuild?.parts?.axles?.broken) {
    axleBrokenEnd = rollRand() < 0.5 ? -1 : 1;
    const cargoWeightLbs = Math.max(0, Number(options && options.cargoWeightLbs) || Number(vehicleSpec.cargoWeightLbs) || 0);
    liveSpec = applyBuildToSpec(baseSpec, computeBuildStats(liveBuild, { cargoWeightLbs, axleBrokenEnd }));
  }

  const startGear = lostGear === 1 ? 2 : 1;
  const startRpm = vehicleSpec.engineBroken ? 0 : 0.14;
  const compiledHooks = liveBuild
    ? compilePartHooksFromBuild(liveBuild, PARTS_CATALOG, { includeCosmetic: true })
    : (vehicleSpec._compiledHooks || compilePartHooksFromBuild(null, PARTS_CATALOG, { includeCosmetic: true }));
  const mergedCapabilities = {
    ...(vehicleSpec.capabilities || {}),
    ...(compiledHooks.capabilities || {}),
  };

  const racer = {
    id: vehicleSpec.id,
    vehicleId: vehicleSpec.id,
    name: vehicleSpec.name,
    brand: vehicleSpec.brand,
    body: vehicleSpec.body || 'suv',
    color: vehicleSpec.color,
    liftNorm: vehicleSpec.liftFactor ?? 0,
    spec: liveSpec,
    baseSpec,
    liveBuild,
    cargoWeightLbs: Math.max(0, Number(options && options.cargoWeightLbs) || Number(vehicleSpec.cargoWeightLbs) || 0),
    _partHooks: compiledHooks,
    capabilities: mergedCapabilities,
    partState: {},
    fuel: 100,
    rngState,
    isPlayer,
    index,
    transmission: effTransMode,
    maxGears,
    drivetrainMode: liveSpec.drivetrainMode || 'AWD',
    hasLightBar: Boolean(mergedCapabilities.ledLightBar || vehicleSpec.hasLightBar),
    hasCucarachaHorn: Boolean(mergedCapabilities.customHorn === 'la_cucaracha' || vehicleSpec.hasCucarachaHorn),
    hasSnorkel: Boolean(mergedCapabilities.deepWaterIntake || vehicleSpec.hasSnorkel),
    waterSubmersion: 0,
    fourWdEngaged: liveSpec.drivetrainMode === '4WD',
    drivetrainCooldown: 0,
    gear: startGear,
    inReverse: false,
    rpm: startRpm,
    shiftCooldown: 0,
    headlightsOn: true,

    // Progressive single-part breakage state
    brokenPartUids: [],
    pitRepairedUids: [], // broke in this race and fixed on a pit strip (settlement keeps the repair)
    pitRepairs: 0,
    brokenPartLabels: computeBrokenPartLabels(liveBuild, { lostGear, tireDragSide, suspensionBrokenEnd, axleBrokenEnd }),
    brokenEvents: [],
    lostGear,
    tireDragSide,
    suspensionBrokenEnd,
    axleBrokenEnd,
    stuckSteer,
    lastSteerInput: 0,
    aiForfeitTimer: 0,

    x: slot.x,
    y: slot.y,
    z: initialZ,
    groundZ: initialZ,
    vx: 0,
    vy: 0,
    vz: 0,
    heading: slot.heading,
    speed: 0,
    visualYaw: 0,
    bounceOffset: 0,
    bouncePhase: index * 1.7,

    // Vertical / airborne state
    airborne: false,
    airTime: 0,
    recentClimbVz: 0,
    landingBoostFlash: 0,
    prevFwdSlope: 0,
    inclineDamageCooldown: 0,
    collisionDamageCooldown: 0,
    exploded: false,
    explodeTimer: 0,
    dnfReason: null,

    surface: SURFACE_TYPES.PAVEMENT,
    integrity: 100,
    recharging: false,
    boostTimer: 0,
    boostPadCooldown: 0,
    manualBoosting: false,
    wasDrifting: false,
    driftExitTimer: 0,
    autoReverseTimer: -1, // -1 = brake released; counts time held at rest (automatic reverse)
    rumble: 0,
    controllerRumble: 0,

    // Lap & ranking state
    splineIdx: -1,
    trackT: slot.t,
    lap: 1,
    sectorPassed: 0, // 0 -> passed 0.25 -> passed 0.50 -> passed 0.75
    totalProgress: slot.t - 1, // Negative just behind start line before lap 1 begins
    startedRace: false,
    finished: false,
    finishTime: 0,
    lapStartTime: 0,
    bestLapTime: Infinity,
    wrongWay: false,
    rank: index + 1,

    // AI tuning (filled by ai.js for non-players)
    ai: null,
  };

  if (compiledHooks && compiledHooks.sim && compiledHooks.sim.onRaceInit) {
    runSimHook(compiledHooks, 'onRaceInit', { racer, slot, isPlayer, index }, racer);
  }
  return racer;
}

export function spawnParticle(particles, x, y, z, vx, vy, vz, size, color, maxLife) {
  if (!particles) return;
  if (particles.length > 300) particles.shift();
  particles.push({ x, y, z, vx, vy, vz, size, color, life: maxLife, maxLife });
}

export function spawnSpeedLineParticle(particles, angle, dist, vDist, len, size, color, maxLife, ownerPlayerNum = 1, tilt = 0) {
  if (!particles) return;
  if (particles.length > 300) particles.shift();
  particles.push({
    kind: 'speedline',
    angle,
    dist,
    vDist,
    len,
    size,
    color,
    life: maxLife,
    maxLife,
    ownerPlayerNum,
    tilt,
  });
}

export function updateParticles(particles, dt) {
  for (let i = particles.length - 1; i >= 0; i--) {
    const p = particles[i];
    p.life -= dt;
    if (p.life <= 0) {
      particles.splice(i, 1);
      continue;
    }
    if (p.kind === 'speedline') {
      p.dist += p.vDist * dt;
      p.vDist += 420 * dt;
      continue;
    }
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    p.z = Math.max(0, p.z + p.vz * dt);
    p.vz -= 18 * dt;
  }
}

/** Record a part as broken in this race. A part fixed on a pit strip can break again. */
function noteBrokenUid(racer, uid) {
  if (!uid) return;
  if (!racer.brokenPartUids.includes(uid)) racer.brokenPartUids.push(uid);
  if (racer.pitRepairedUids) racer.pitRepairedUids = racer.pitRepairedUids.filter((u) => u !== uid);
}

/**
 * Instant wrecks (OOB, drowning) skip progressive single-part breakage, so they
 * break 1–3 random intact parts here (at least 1 required, if any remain).
 * Uses the racer's seeded PRNG so client, replay verifier, and online server agree.
 */
function breakPartsOnInstantWreck(racer, reason) {
  if (racer.deferPartBreakageToServer) return;
  if (!racer.liveBuild || !racer.liveBuild.parts) return;
  if (!Array.isArray(racer.brokenPartUids)) racer.brokenPartUids = [];
  if (!Array.isArray(racer.brokenEvents)) racer.brokenEvents = [];

  const intactRequired = [];
  for (const slot of REQUIRED_SLOTS) {
    const inst = racer.liveBuild.parts[slot.key];
    if (inst && !inst.broken && PARTS_CATALOG[inst.partId]) {
      intactRequired.push({ slotKey: slot.key, inst, isOptional: false });
    }
  }
  const intactOptional = [];
  for (const slot of OPTIONAL_SLOTS) {
    for (const inst of getInstalledPartsForSlot(racer.liveBuild, slot.key)) {
      if (inst && !inst.broken && PARTS_CATALOG[inst.partId]) {
        intactOptional.push({ slotKey: slot.key, inst, isOptional: true });
      }
    }
  }
  const total = intactRequired.length + intactOptional.length;
  if (total === 0) return;

  const rollRand = () => {
    const res = nextSeededRand(racer.rngState);
    racer.rngState = res.nextState;
    return res.value;
  };
  const takeRandom = (arr) => arr.splice(Math.min(arr.length - 1, Math.floor(rollRand() * arr.length)), 1)[0];

  const count = 1 + Math.floor(rollRand() * Math.min(3, total));
  const chosen = [];
  if (intactRequired.length > 0) chosen.push(takeRandom(intactRequired));
  const pool = [...intactRequired, ...intactOptional];
  while (chosen.length < count && pool.length > 0) chosen.push(takeRandom(pool));

  for (const c of chosen) {
    c.inst.broken = true;
    noteBrokenUid(racer, c.inst.uid);
    const def = PARTS_CATALOG[c.inst.partId];
    racer.brokenEvents.push({
      uid: c.inst.uid || null,
      slotKey: c.slotKey,
      partId: c.inst.partId,
      partName: (def && def.name) || c.inst.partId,
      detail: 'WRECKED',
      isOptional: c.isOptional,
      restoreIntegrity: 0,
      causedDead: false,
      wreck: true,
      reason,
    });
  }
  racer.brokenPartLabels = computeBrokenPartLabels(racer.liveBuild, racer);
}

function explodeRacer(racer, particles, reason = DNF_REASONS.IMPACT) {
  if (racer.exploded || racer.finished) return;
  if (reason === DNF_REASONS.OOB || reason === DNF_REASONS.FISHING) {
    breakPartsOnInstantWreck(racer, reason);
  }
  racer.exploded = true;
  racer.dnfReason = reason || DNF_REASONS.IMPACT;
  racer.explodeTimer = 0;
  racer.finished = true;
  racer.vx = 0;
  racer.vy = 0;
  racer.vz = 0;
  racer.speed = 0;
  racer.integrity = 0;
  racer.recharging = false;
  racer.rumble = 4.5;
  racer.controllerRumble = 0;
  racer.totalProgress = -100;

  if (racer._partHooks && racer._partHooks.sim && racer._partHooks.sim.onRaceComplete) {
    runSimHook(
      racer._partHooks,
      'onRaceComplete',
      { racer, finished: false, exploded: true, dnfReason: racer.dnfReason },
      { finished: false, exploded: true, dnfReason: racer.dnfReason }
    );
  }

  const colors = ['#ffffff', '#fff275', '#ff9b26', '#ff3b1f', '#3a3a42'];
  for (let i = 0; i < 38; i++) {
    const ang = Math.random() * Math.PI * 2;
    const spd = 12 + Math.random() * 68;
    const col = colors[Math.floor(Math.random() * colors.length)];
    spawnParticle(
      particles,
      racer.x + (Math.random() - 0.5) * 6,
      racer.y + (Math.random() - 0.5) * 6,
      racer.z + 2 + Math.random() * 5,
      Math.cos(ang) * spd,
      Math.sin(ang) * spd,
      18 + Math.random() * 44,
      3.5 + Math.random() * 4.5,
      col,
      0.55 + Math.random() * 0.55
    );
  }
}

function forfeitAiRacer(racer) {
  if (racer.exploded || racer.finished) return;
  racer.exploded = true;
  racer.dnfReason = DNF_REASONS.FORFEIT;
  racer.explodeTimer = 1.2; // Skip explosion animation since AI forfeited
  racer.finished = true;
  racer.vx = 0;
  racer.vy = 0;
  racer.vz = 0;
  racer.speed = 0;
  racer.recharging = false;
  racer.totalProgress = -100;
}

/** Forget which end was broken once the suspension or axles are whole again (repairs in the open world). */
export function clearRepairedEnds(racer) {
  const parts = (racer.liveBuild && racer.liveBuild.parts) || {};
  if (!parts.suspension || !parts.suspension.broken) racer.suspensionBrokenEnd = 0;
  if (!parts.axles || !parts.axles.broken) racer.axleBrokenEnd = 0;
}

// The spec a helped one was made from, so helping a spec twice never adds up.
const unassisted = new WeakMap();

/**
 * A bot's spec with its cup's help (CUP_ASSIST in ai/skill.js, held on ai.assistBoost, assistDrift and
 * assistSteer): boost and drift wear multipliers, and steering (yaw) on top of its build's. Returns
 * the plain spec when there is none, so players, traffic and Green bots carry no extra field.
 */
export function applyBotAssist(spec, ai) {
  if (!spec) return spec;
  const plain = unassisted.get(spec) || spec;
  const boost = ai && Number.isFinite(ai.assistBoost) ? ai.assistBoost : 1;
  const drift = ai && Number.isFinite(ai.assistDrift) ? ai.assistDrift : 1;
  const steer = ai && Number.isFinite(ai.assistSteer) ? ai.assistSteer : 1;
  if (boost === 1 && drift === 1 && steer === 1) return plain;
  const helped = { ...plain, boostWearMult: boost, driftWearMult: drift, handling: plain.handling * steer };
  unassisted.set(helped, plain);
  return helped;
}

/** Recompute live stats, hooks & mechanical failure flags from racer.liveBuild. Returns the new spec. */
function refreshRacerSpecFromBuild(racer) {
  const newStats = computeBuildStats(racer.liveBuild, {
    cargoWeightLbs: racer.cargoWeightLbs || 0,
    axleBrokenEnd: racer.axleBrokenEnd,
  });
  // A bot keeps its cup's help when a part breaks or is repaired.
  const newSpec = applyBotAssist(applyBuildToSpec(racer.baseSpec || racer.spec, newStats), racer.ai);
  racer.spec = newSpec;
  racer._partHooks = newStats._compiledHooks || compilePartHooksFromBuild(racer.liveBuild, PARTS_CATALOG, { includeCosmetic: true });
  racer.capabilities = { ...(newStats.capabilities || {}) };
  racer.drivetrainMode = newSpec.drivetrainMode;
  racer.hasLightBar = Boolean(newSpec.hasLightBar);
  racer.hasCucarachaHorn = Boolean(newSpec.hasCucarachaHorn);
  racer.hasSnorkel = Boolean(newSpec.hasSnorkel);
  return newSpec;
}

/**
 * Online clients never roll their own breakage or pit repairs. When the server's broken part uids
 * change, break or mend the same parts on the local build and rebuild the spec so prediction matches.
 */
export function syncRacerBrokenParts(racer, brokenUids) {
  const known = new Set(racer.brokenPartUids || []);
  if (known.size === brokenUids.length && brokenUids.every((uid) => known.has(uid))) return;
  racer.brokenPartUids = [...brokenUids];
  if (!racer.liveBuild || !racer.liveBuild.parts) return;
  const broken = new Set(brokenUids);
  for (const installed of Object.values(racer.liveBuild.parts)) {
    for (const inst of Array.isArray(installed) ? installed : [installed]) {
      if (!inst || !inst.uid) continue;
      if (broken.has(inst.uid)) inst.broken = true;
      else if (known.has(inst.uid)) inst.broken = false;
    }
  }
  refreshRacerSpecFromBuild(racer);
}

/**
 * Progressive single-part breakage on < 0 integrity:
 * Breaks 1 random intact installed part (required or optional) using the racer's
 * deterministic seeded PRNG, restores 25 integrity (required) or 10 (optional),
 * recomputes live vehicle stats & mechanical failure flags, and queues a break event.
 * If no intact parts remain, officially wrecks the vehicle via explodeRacer().
 */
export function handleIntegrityDepleted(racer, particles, reason = DNF_REASONS.IMPACT) {
  if (racer.exploded || racer.finished) return false;
  if (racer.deferPartBreakageToServer) {
    racer.integrity = 0;
    return true;
  }
  if (!racer.liveBuild || !racer.liveBuild.parts) {
    explodeRacer(racer, particles, reason);
    return true;
  }

  const intact = [];
  for (const slot of REQUIRED_SLOTS) {
    const inst = racer.liveBuild.parts[slot.key];
    if (inst && !inst.broken && PARTS_CATALOG[inst.partId]) {
      intact.push({ slotKey: slot.key, inst, isOptional: false });
    }
  }
  for (const slot of OPTIONAL_SLOTS) {
    const installed = getInstalledPartsForSlot(racer.liveBuild, slot.key);
    for (const inst of installed) {
      if (inst && !inst.broken && PARTS_CATALOG[inst.partId]) {
        intact.push({ slotKey: slot.key, inst, isOptional: true });
      }
    }
  }

  if (intact.length === 0) {
    explodeRacer(racer, particles, reason);
    return true;
  }

  const rollRand = () => {
    const res = nextSeededRand(racer.rngState);
    racer.rngState = res.nextState;
    return res.value;
  };

  const pickIdx = Math.min(intact.length - 1, Math.floor(rollRand() * intact.length));
  const chosen = intact[pickIdx];
  const def = PARTS_CATALOG[chosen.inst.partId];
  const prevDrive = racer.spec ? racer.spec.drivetrainMode : racer.drivetrainMode;
  const wasDead = isVehicleDead(racer.spec);

  chosen.inst.broken = true;
  noteBrokenUid(racer, chosen.inst.uid);

  // Restore 25 integrity for required parts, 10 integrity for optional parts
  const restoreIntegrity = chosen.isOptional ? 10 : 25;
  racer.integrity = restoreIntegrity;

  // One end of the suspension or axles fails, picked like the tires' side. The part is then broken
  // as a whole, so it leaves the intact list and cannot break again at the other end.
  let brokenEnd = 0;
  if (chosen.slotKey === 'suspension' || chosen.slotKey === 'axles') {
    brokenEnd = rollRand() < 0.5 ? -1 : 1;
    if (chosen.slotKey === 'suspension') racer.suspensionBrokenEnd = brokenEnd;
    else racer.axleBrokenEnd = brokenEnd;
  }
  const endLabel = brokenEnd < 0 ? 'FRONT' : 'REAR';

  const newSpec = refreshRacerSpecFromBuild(racer);
  if (racer._partHooks && racer._partHooks.sim && racer._partHooks.sim.onDamageAndDurability) {
    const breakRes = runSimHook(
      racer._partHooks,
      'onDamageAndDurability',
      { racer, phase: 'partBreak', brokenPartId: chosen.inst.partId, slotKey: chosen.slotKey, reason },
      { restoreIntegrity }
    );
    if (breakRes && Number.isFinite(breakRes.restoreIntegrity)) {
      racer.integrity = clamp(breakRes.restoreIntegrity, 0, 100);
    }
  }
  if (newSpec.drivetrainMode !== 'SELECT_4WD') {
    racer.fourWdEngaged = newSpec.drivetrainMode === '4WD';
  }

  let detail = 'BENEFITS LOST';
  if (chosen.slotKey === 'engine') {
    racer.rpm = 0;
    detail = 'NO POWER / NO ENGINE';
  } else if (chosen.slotKey === 'transmission') {
    if (racer.transmission === 'MANUAL' || newSpec.transmissionMode === 'MANUAL') {
      const mGears = clamp(racer.maxGears ?? newSpec.maxGears ?? GEAR_RATIOS.length, 1, GEAR_RATIOS.length);
      const lostGear = 1 + Math.floor(rollRand() * mGears);
      racer.lostGear = lostGear;
      if (racer.gear === lostGear) {
        racer.gear = lostGear < mGears ? lostGear + 1 : lostGear - 1;
      }
      detail = `LOST GEAR ${lostGear}`;
    } else {
      detail = 'NO POWER OUTPUT';
    }
  } else if (chosen.slotKey === 'steering') {
    racer.stuckSteer = clamp(racer.lastSteerInput ?? 0, -1, 1);
    detail = 'STEERING LOCKED';
  } else if (chosen.slotKey === 'axles') {
    if (newSpec.noPowerOutput) {
      detail = `${endLabel}: NO POWER • NO WEAR ARMOR`;
    } else if (prevDrive !== newSpec.drivetrainMode) {
      detail = `${endLabel}: ${brokenEnd < 0 ? '2WD' : 'FWD'} ONLY • NO WEAR ARMOR`;
    } else {
      detail = `${endLabel}: NO WEAR ARMOR`;
    }
  } else if (chosen.slotKey === 'drivetrain') {
    detail = 'NO POWER OUTPUT';
  } else if (chosen.slotKey === 'frontBrakes') {
    detail = 'NO BRAKING';
  } else if (chosen.slotKey === 'rearBrakes') {
    detail = 'NO DRIFTING';
  } else if (chosen.slotKey === 'tires') {
    const side = rollRand() < 0.5 ? -1 : 1;
    racer.tireDragSide = side;
    detail = side < 0 ? 'PULLING LEFT' : 'PULLING RIGHT';
  } else if (chosen.slotKey === 'suspension') {
    detail = `${endLabel}: NO LIFT / LIFT ARMOR`;
  } else if (chosen.isOptional) {
    detail = 'BENEFITS LOST (+10 INT)';
  }

  racer.brokenPartLabels = computeBrokenPartLabels(racer.liveBuild, racer);

  racer.brokenEvents.push({
    uid: chosen.inst.uid || null,
    slotKey: chosen.slotKey,
    partId: chosen.inst.partId,
    partName: (def && def.name) || chosen.inst.partId,
    detail,
    isOptional: chosen.isOptional,
    restoreIntegrity,
    causedDead: isVehicleDead(newSpec) && !wasDead,
  });

  // Tactile feedback: brief rumble + metallic debris/smoke burst
  racer.rumble = Math.max(racer.rumble, 3.2);
  if (particles) {
    const cols = ['#ffffff', '#ffdd55', '#ff8833', '#555866'];
    for (let i = 0; i < 12; i++) {
      const ang = Math.random() * Math.PI * 2;
      const spd = 16 + Math.random() * 42;
      spawnParticle(
        particles,
        racer.x + (Math.random() - 0.5) * 5,
        racer.y + (Math.random() - 0.5) * 5,
        racer.z + 2 + Math.random() * 3,
        Math.cos(ang) * spd,
        Math.sin(ang) * spd,
        12 + Math.random() * 24,
        2.5 + Math.random() * 2.2,
        cols[i % cols.length],
        0.35 + Math.random() * 0.25
      );
    }
  }
  return false;
}

/** Integrity left after a pit strip spends a full bar on repairing a part. */
export const PIT_REPAIR_INTEGRITY = 10;

/**
 * A DEAD car whose Integrity is full on a pit strip trades it for a repair: one part that
 * immobilizes it is fixed and Integrity drops to PIT_REPAIR_INTEGRITY. Still DEAD, it charges up
 * and repairs again. Online clients wait for the server's repair. Returns true when a part was fixed.
 */
export function repairImmobilizingPart(racer) {
  if (racer.finished || racer.exploded || racer.deferPartBreakageToServer) return false;
  if (!isVehicleDead(racer.spec) || !racer.liveBuild) return false;
  const slotKey = immobilizingSlots(racer.liveBuild, racer.axleBrokenEnd)[0];
  if (!slotKey) return false;

  const inst = racer.liveBuild.parts[slotKey];
  inst.broken = false;
  // Only a part that broke in this race is reported as mended; one that started broken
  // (Practice) never was on the race's damage list.
  if (inst.uid && racer.brokenPartUids.includes(inst.uid)) {
    racer.brokenPartUids = racer.brokenPartUids.filter((u) => u !== inst.uid);
    racer.pitRepairedUids = [...(racer.pitRepairedUids || []), inst.uid];
  }
  racer.pitRepairs = (racer.pitRepairs || 0) + 1;
  racer.integrity = PIT_REPAIR_INTEGRITY;
  if (slotKey === 'steering') racer.stuckSteer = null;
  if (slotKey === 'transmission') racer.lostGear = null;
  clearRepairedEnds(racer);

  const newSpec = refreshRacerSpecFromBuild(racer);
  if (newSpec.drivetrainMode !== 'SELECT_4WD') {
    racer.fourWdEngaged = newSpec.drivetrainMode === '4WD';
  }
  racer.brokenPartLabels = computeBrokenPartLabels(racer.liveBuild, racer);
  const def = PARTS_CATALOG[inst.partId];
  racer.brokenEvents.push({
    uid: inst.uid || null,
    slotKey,
    partId: inst.partId,
    partName: (def && def.name) || inst.partId,
    detail: isVehicleDead(newSpec) ? 'STILL DEAD: KEEP CHARGING' : 'BACK IN THE RACE',
    repaired: true,
  });
  return true;
}

export function stepRacerPhysics(racer, input, track, dt, raceTime, particles, totalLaps = TOTAL_LAPS, countLaps = true, rules = null) {
  // Per-racer world flags only (traffic outside town). Do not apply global rules.world
  // to humans — open world restores player handbrake, boost, and integrity damage.
  const worldDrive = Boolean(racer && racer.worldDrive);
  if (worldDrive && input) {
    input = { ...input, drift: false, boost: false };
  }
  const noDamage = Boolean(racer && racer.worldNoDamage);
  racer.controllerRumble = 0;
  if (racer.exploded) {
    racer.inReverse = false;
    racer.explodeTimer += dt;
    racer.rumble *= Math.exp(-3.5 * dt);
    if (racer.rumble < 0.01) racer.rumble = 0;
    if (racer.explodeTimer < 0.9 && Math.random() < 0.45) {
      spawnParticle(
        particles,
        racer.x + (Math.random() - 0.5) * 8,
        racer.y + (Math.random() - 0.5) * 8,
        racer.z + 2,
        (Math.random() - 0.5) * 14,
        (Math.random() - 0.5) * 14,
        14 + Math.random() * 14,
        4.2,
        Math.random() < 0.4 ? '#ff6a1a' : '#2d2d34',
        0.65
      );
    }
    return;
  }

  const spec = racer.spec;
  const simHooks = racer._partHooks && racer._partHooks.sim;
  const surface = track.getSurfaceAt(racer.x, racer.y);
  const driveSurface = driveSurfaceFor(track, surface);
  racer.surface = surface;
  const surfCfg = SURFACE_PHYSICS[driveSurface] || SURFACE_PHYSICS.OFFROAD;
  const prevGroundZ = track.getDriveHeightAt ? track.getDriveHeightAt(racer.x, racer.y) : track.getHeightAt(racer.x, racer.y);
  // Flying = airborne, or on the ballistic arc above the ground before the suspension droop runs out.
  // A body on its arc has no normal force: no drive, brakes, grade force, grip or steering.
  const groundQuantum = heightQuantum(track);
  const flying = racer.airborne || racer.z > (racer.groundZ ?? prevGroundZ) + groundQuantum + 1e-9;

  if (simHooks && simHooks.onPhysicsStep) {
    runSimHook(racer._partHooks, 'onPhysicsStep', { racer, input, track, dt, raceTime, surface, phase: 'pre' }, racer);
  }

  // Track raw steer input so if steering breaks mid-frame/collision we lock to that exact position
  racer.lastSteerInput = input.steer ?? 0;

  // Per-slot mechanical failure flags
  const engineBroken = Boolean(spec.engineBroken);
  const noPowerOutput = Boolean(spec.noPowerOutput);
  const steeringBroken = Boolean(spec.steeringBroken);
  const frontBrakesBroken = Boolean(spec.frontBrakesBroken);
  const rearBrakesBroken = Boolean(spec.rearBrakesBroken);
  const tiresBroken = Boolean(spec.tiresBroken);

  // AI will always forfeit 3 seconds after losing power/torque output or steering
  if (!racer.isPlayer && !racer.finished && !racer.exploded) {
    const pitRepairPending = !racer.airborne && surface === SURFACE_TYPES.PIT_STRIP
      && immobilizingSlots(racer.liveBuild, racer.axleBrokenEnd).length > 0;
    if (isVehicleDead(spec) && pitRepairPending) {
      // Being repaired on a pit strip: the forfeit clock waits.
    } else if (isVehicleDead(spec)) {
      racer.aiForfeitTimer = (racer.aiForfeitTimer || 0) + dt;
      if (racer.aiForfeitTimer >= 3.0) {
        forfeitAiRacer(racer);
        return;
      }
    } else {
      racer.aiForfeitTimer = 0;
    }
  }

  // Cooldowns & boost pad trigger (only trigger boost pads when grounded)
  if (racer.boostPadCooldown > 0) racer.boostPadCooldown -= dt;
  if (racer.boostTimer > 0) racer.boostTimer = Math.max(0, racer.boostTimer - dt);
  if (racer.landingBoostFlash > 0) racer.landingBoostFlash = Math.max(0, racer.landingBoostFlash - dt);
  if (racer.inclineDamageCooldown > 0) racer.inclineDamageCooldown -= dt;
  if (racer.collisionDamageCooldown > 0) racer.collisionDamageCooldown -= dt;

  if (!racer.airborne && surface === SURFACE_TYPES.BOOST && racer.boostPadCooldown <= 0) {
    racer.boostTimer = 0.85;
    racer.boostPadCooldown = 0.6;
  }

  // F-Zero Pit Strip: the ONLY way to restore Integrity!
  racer.recharging = false;
  if (!racer.airborne && surface === SURFACE_TYPES.PIT_STRIP && racer.integrity < 100) {
    racer.recharging = true;
    racer.integrity = Math.min(100, racer.integrity + 42 * dt);
    if (Math.random() < 0.6) {
      spawnParticle(
        particles,
        racer.x + (Math.random() - 0.5) * 10,
        racer.y + (Math.random() - 0.5) * 10,
        racer.z + 2 + Math.random() * 4,
        (Math.random() - 0.5) * 16,
        (Math.random() - 0.5) * 16,
        16 + Math.random() * 10,
        2.4,
        '#ff66f0',
        0.28
      );
    }
  }
  if (!racer.airborne && surface === SURFACE_TYPES.PIT_STRIP && racer.integrity >= 100 && !(rules && rules.pitRepair === false)) {
    repairImmobilizingPart(racer);
  }

  // Armor & overweight setup:
  //  - liftArmor: reduces dirt/rock lift damage (and lift-damage slowdown)
  //  - impactArmor: reduces wall, unclimbable hill, and car-to-car impact damage
  //  - wearArmor: reduces overweight wear damage, drift wear damage, and manual boost integrity drain
  const liftFactor = clamp(spec.liftFactor ?? 0.5, 0, LIFT_FACTOR_MAX);
  const liftArmor = clamp(spec.liftArmor ?? (liftFactor * 0.78), 0, 0.92);
  const impactArmor = clamp(spec.impactArmor ?? 0, 0, 0.70);
  const wearArmor = clamp(spec.wearArmor ?? 0, 0, 0.70);
  const liftMitigation = 1.0 - liftArmor;
  const impactMitigation = 1.0 - impactArmor;
  const wearMitigation = 1.0 - wearArmor;
  const overweightRatio = Math.max(0, spec.overweightRatio ?? 0);
  const weightWearMult = spec.weightWearMult ?? 1.0;

  let fatalDamageReason = null;
  const damageCtx = { track, dt, raceTime, surface };
  const applyIntegrityDamage = (amount, reason, cause, nonLethal = false) => {
    if (noDamage) return 0;
    const res = resolveDamage(racer, amount, cause, reason, { nonLethal, ctx: damageCtx });
    if (res.fatal) fatalDamageReason = reason;
    return res.applied;
  };

  // Drivetrain mode & mid-race Selectable 4WD toggle (2WD/RWD <-> 4WD)
  if (racer.drivetrainCooldown > 0) racer.drivetrainCooldown = Math.max(0, racer.drivetrainCooldown - dt);
  const baseDriveMode = spec.drivetrainMode || racer.drivetrainMode || 'AWD';
  racer.drivetrainMode = baseDriveMode;
  if (baseDriveMode === 'SELECT_4WD') {
    if (input.toggle4wd && racer.drivetrainCooldown <= 0) {
      racer.fourWdEngaged = !racer.fourWdEngaged;
      racer.drivetrainCooldown = 0.15;
    }
  } else {
    racer.fourWdEngaged = baseDriveMode === '4WD';
  }
  const activeDrive = baseDriveMode === 'SELECT_4WD'
    ? (racer.fourWdEngaged ? '4WD' : 'RWD')
    : baseDriveMode;

  // Manual F-Zero turbo boost (consumes Integrity, mitigated by Wear Armor;
  // disabled while airborne, on Pit Strips, at low Integrity, or with no power output!)
  racer.manualBoosting = false;
  const onPitStrip = surface === SURFACE_TYPES.PIT_STRIP;
  if (!racer.airborne && !noPowerOutput && input.boost && !onPitStrip && racer.integrity > LOW_INTEGRITY_ACTION_FLOOR && !racer.finished) {
    racer.manualBoosting = true;
    let boostDrainRate = MANUAL_BOOST_WEAR_RATE * wearMitigation * (spec.boostWearMult ?? 1);
    if (simHooks && simHooks.onFuelConsumption) {
      const fuelRes = runSimHook(
        racer._partHooks,
        'onFuelConsumption',
        { racer, input, track, dt, raceTime, surface, phase: 'boost' },
        { boostDrainRate, fuelBurnRate: 0 }
      );
      if (fuelRes && Number.isFinite(fuelRes.boostDrainRate)) {
        boostDrainRate = Math.max(0, fuelRes.boostDrainRate);
      }
      if (fuelRes && Number.isFinite(fuelRes.fuelBurnRate) && fuelRes.fuelBurnRate > 0) {
        racer.fuel = Math.max(0, (racer.fuel ?? 100) - fuelRes.fuelBurnRate * dt);
      }
    }
    applyIntegrityDamage(boostDrainRate * dt, DNF_REASONS.WEAR, DAMAGE_CAUSES.BOOST, true);
  } else if (simHooks && simHooks.onFuelConsumption && racer.startedRace && !racer.finished) {
    const fuelRes = runSimHook(
      racer._partHooks,
      'onFuelConsumption',
      { racer, input, track, dt, raceTime, surface, phase: 'cruise' },
      { boostDrainRate: 0, fuelBurnRate: 0 }
    );
    if (fuelRes && Number.isFinite(fuelRes.fuelBurnRate) && fuelRes.fuelBurnRate > 0) {
      racer.fuel = Math.max(0, (racer.fuel ?? 100) - fuelRes.fuelBurnRate * dt);
    }
  }

  // Drift is disabled when Rear Brakes are broken or at low Integrity (<= 8).
  const driftActive = !worldDrive && !rearBrakesBroken && Boolean(input.drift) && racer.integrity > LOW_INTEGRITY_ACTION_FLOOR && !racer.finished;
  const effBrakeInput = frontBrakesBroken ? 0 : (input.brake ?? 0);

  // Drift wear damage over time (scales steeply with vehicle weight, mitigated by Wear Armor)
  if (racer.startedRace && !racer.airborne && driftActive && racer.speed > DRIFT_WEAR_MIN_SPEED) {
    const driveDriftWearMult = activeDrive === 'FWD' ? 0.45 : 1.0;
    const driftWearRate = computeDriftWearRate(spec.weightFactor ?? 1.0, racer.speed, wearArmor, spec.driftWearMult ?? 1) * driveDriftWearMult;
    applyIntegrityDamage(driftWearRate * dt, DNF_REASONS.WEAR, DAMAGE_CAUSES.DRIFT, true);
  }

  // Overweight wear damage over time (mitigated by Wear Armor). Only while moving > 1 MPH.
  if (
    racer.startedRace &&
    !racer.finished &&
    overweightRatio > 0 &&
    racer.speed * SPEED_TO_MPH > 1
  ) {
    const moveScale = 0.35 + 0.65 * clamp(racer.speed / 172, 0, 1.25);
    const wearDamageRate = overweightRatio * 14.0 * moveScale * wearMitigation;
    applyIntegrityDamage(wearDamageRate * dt, DNF_REASONS.WEAR, DAMAGE_CAUSES.OVERWEIGHT);
  }

  const isBoosting = !flying && (racer.boostTimer > 0 || racer.manualBoosting) && !onPitStrip;
  if (driftActive && !racer.airborne && racer.speed > 55 && racer.integrity < 30) {
    racer.rumble = Math.max(racer.rumble, 0.75);
    racer.controllerRumble = 0.75;
  }
  if (isBoosting && racer.integrity < 30) {
    racer.rumble = Math.max(racer.rumble, 0.85);
    racer.controllerRumble = 0.85;
  }

  // Estimate current forward speed for steering authority
  const oldFx = Math.cos(racer.heading);
  const oldFy = Math.sin(racer.heading);
  const oldRx = -oldFy;
  const oldRy = oldFx;
  const oldSpeed = Math.hypot(racer.vx, racer.vy);
  const oldFwdSpeed = racer.vx * oldFx + racer.vy * oldFy;
  const oldLatSpeed = racer.vx * oldRx + racer.vy * oldRy;

  // Surface-aware effective handling blend:
  //  - Pavement / Boost / Pit: 100% handling bonuses, 0% lift handling bonus
  //  - Dirt Track (smooth packed dirt): 50% of normal handling + 100% lift handling bonus, no lift damage
  //  - Dirt / Rocks / Offroad: handling bonuses halved (50%), lift provides partial handling benefits (75%)
  //  - Mud: no handling bonuses (0%), full lift handling bonuses (100%)
  //  - Grass: slick low-friction surface with degraded high-speed turning & braking
  const baseHandlingFactor = spec.handlingFactor ?? 1.0;
  let frontBrakeFactor = clamp(spec.frontBrakeFactor ?? 1.0, 0.65, 1.35);
  let rearBrakeFactor = clamp(spec.rearBrakeFactor ?? 1.0, 0.65, 1.35);
  const carHeight = getVehicleHeight(spec);
  const waterLevel = track.getWaterLevelAt ? track.getWaterLevelAt(racer.x, racer.y) : -1;
  const onIce = driveSurface === SURFACE_TYPES.ICE;
  const submergedDepth = (!onIce && waterLevel >= 0) ? Math.max(0, waterLevel - racer.z) : 0;
  const submersionRatio = carHeight > 0 ? submergedDepth / carHeight : 0;
  racer.waterSubmersion = clamp(submersionRatio, 0, 1.5);
  const isWater = driveSurface === SURFACE_TYPES.WATER && submergedDepth > 0;
  const isMud = driveSurface === SURFACE_TYPES.MUD || isWater;
  const isIce = onIce;
  const isGrass = driveSurface === SURFACE_TYPES.GRASS;
  const isPavedSurface =
    driveSurface === SURFACE_TYPES.PAVEMENT ||
    driveSurface === SURFACE_TYPES.START_FINISH ||
    driveSurface === SURFACE_TYPES.BOOST ||
    driveSurface === SURFACE_TYPES.PIT_STRIP;
  const isWetPavement = Boolean(track && track.isRain) && isPavedSurface;

  let effHandlingFactor = effectiveHandlingFor(
    spec,
    handlingSurfaceKind(driveSurface, { isRain: Boolean(track && track.isRain), inWater: isWater }),
    liftFactor
  );
  let effLateralGrip = isWetPavement ? surfCfg.lateralGrip * WET_PAVEMENT_GRIP_MULT : surfCfg.lateralGrip;
  // Tire tread: a share of its grip here also goes to slide recovery.
  effLateralGrip *= tireLateralScale(spec, driveSurface, isWetPavement);
  if (simHooks && simHooks.onTractionAndHandling) {
    const trRes = runSimHook(
      racer._partHooks,
      'onTractionAndHandling',
      { racer, input, track, dt, raceTime, surface, isWetPavement, isMud, isGrass, driftActive, activeDrive },
      { effHandlingFactor, effLateralGrip, frontBrakeFactor, rearBrakeFactor }
    );
    if (trRes) {
      if (Number.isFinite(trRes.effHandlingFactor)) effHandlingFactor = clamp(trRes.effHandlingFactor, 0.35, 2.0);
      if (Number.isFinite(trRes.effLateralGrip)) effLateralGrip = Math.max(0.2, trRes.effLateralGrip);
      if (Number.isFinite(trRes.frontBrakeFactor)) frontBrakeFactor = clamp(trRes.frontBrakeFactor, 0.4, 2.0);
      if (Number.isFinite(trRes.rearBrakeFactor)) rearBrakeFactor = clamp(trRes.rearBrakeFactor, 0.4, 2.0);
    }
  }
  const effHandlingQuality = clamp((effHandlingFactor - 0.55) / 0.95, 0, 1);

  // Steering & aggressive drift turn-in:
  // Rotate heading FIRST, then project existing world velocity onto the new basis
  // so real inertia naturally creates sideways drift, oversteer, and high-speed understeer!
  // Turn radius is tight when moving slowly and widens progressively with speed;
  // effective Handling directly counteracts the speed-widening penalty.
  // Yaw needs the wheels to be rolling: zero at a standstill (no turning on the spot), legacy curve above 20 wu/s.
  // Steering parts change the speed at which steering reaches full authority (mech yawRamp).
  const speedRatio = yawSpeedRamp(oldFwdSpeed / mechOf(spec, 'yawRamp'));
  const highSpeedNorm = clamp(racer.speed / 211, 0, 1.30);
  const excessSpeed = Math.max(0, highSpeedNorm - 0.18);
  let speedPenaltyRate = 1.65 / Math.pow(clamp(effHandlingFactor, 0.45, 1.65), 1.15);
  if (activeDrive === 'FWD' && input.throttle > 0.2 && !driftActive) {
    // FWD throttle understeer: accelerating through corners widens turn radius
    speedPenaltyRate *= 1.24;
  } else if (activeDrive === '4WD' && isPavedSurface) {
    // Locked 4WD pavement bind: wider turning radius on high-grip asphalt
    speedPenaltyRate *= 1.26;
  }
  const speedTurnMult = driftActive
    ? clamp(1 / (1 + excessSpeed * speedPenaltyRate * 0.22), 0.72, 1.0)
    : clamp(1 / (1 + excessSpeed * speedPenaltyRate), 0.28, 1.0);
  const grassUndersteerScale = activeDrive === 'FWD' ? 0.29 : 0.58;
  const grassHighSpeedUndersteer = (!flying && isGrass && highSpeedNorm > 0.35)
    ? clamp(1.0 - (highSpeedNorm - 0.35) * grassUndersteerScale, 0.48, 1.0)
    : 1.0;
  const understeerMult = speedTurnMult * grassHighSpeedUndersteer;
  // Gentle trail-brake turn-in when straight; fades out as lateral slip grows so regular braking doesn't worsen oversteer
  const slipFade = 1.0 - clamp((Math.abs(oldLatSpeed) - 10) / 25, 0, 1);
  const trailBrakeTurnBonus = (!flying && !driftActive && effBrakeInput > 0 && oldFwdSpeed > 25)
    ? (1.0 + effBrakeInput * 0.10 * slipFade)
    : 1.0;
  const rawDriftTurnBonus =
    activeDrive === 'FWD' ? 1.28 :
    activeDrive === '4WD' ? 1.38 :
    activeDrive === 'AWD' ? 1.58 :
    1.75;
  const rearDriftTurnScale = 0.88 + 0.14 * rearBrakeFactor;
  const driftTurnBonus = (!flying && driftActive) ? rawDriftTurnBonus * rearDriftTurnScale : 1.0;
  const driveTurnMult =
    activeDrive === 'RWD' ? 1.04 :
    (activeDrive === '4WD' && isPavedSurface) ? 0.90 :
    1.0;
  // No steering in the air: the wheels have nothing to push on.
  const airControlMult = flying ? 0 : (surfCfg.steerMult ?? 1.0);
  const steerDir = oldFwdSpeed < 0 ? -1 : 1;
  const handlingTurnScale = effHandlingFactor / Math.max(0.4, baseHandlingFactor);
  const turnRate = spec.handling * handlingTurnScale * driveTurnMult * driftTurnBonus * trailBrakeTurnBonus * understeerMult * speedRatio * airControlMult;

  // Steering lock (broken steering) & broken tire pull (drags car to one random side)
  const manualSteer = steeringBroken ? (racer.stuckSteer ?? 0) : (input.steer ?? 0);
  let effectiveSteer = manualSteer;
  if (tiresBroken && racer.tireDragSide !== 0 && !flying && oldSpeed > 6) {
    const tirePull = racer.tireDragSide * 0.42 * clamp(oldSpeed / 45, 0.25, 1.0);
    effectiveSteer = clamp(effectiveSteer + tirePull, -1.25, 1.25);
  }

  // Trailer reverse: vehicle auto-steers toward the trailer; stick folds the trailer
  // opposite the input (realistic reverse trailer controls).
  const trailerReversing = Boolean(racer.trailerLength > 0) && !racer.exploded && oldFwdSpeed < -8;
  racer.trailerSteerInput = trailerReversing ? clamp(manualSteer, -1, 1) : 0;
  racer.trailerVehicleYawDelta = 0;
  let headingSteerDir = steerDir;
  if (trailerReversing) {
    const fold = Number.isFinite(racer.trailerAngle) ? racer.trailerAngle : 0;
    // Auto-align the nose toward the trailer facing (no reverse steer flip).
    effectiveSteer = clamp(fold / (TRAILER_MAX_ANGLE * 0.85), -1.2, 1.2);
    headingSteerDir = 1;
  }
  // Lean (shoulder strafe) was removed in physics v5: it yawed and pushed the car with no tyre force.
  const dHeading = effectiveSteer * turnRate * headingSteerDir * dt;
  racer.heading += dHeading;
  if (trailerReversing) racer.trailerVehicleYawDelta = dHeading;

  // New basis vectors AFTER steering
  const nfx = Math.cos(racer.heading);
  const nfy = Math.sin(racer.heading);
  const nrx = -nfy;
  const nry = nfx;

  // Project existing world velocity onto NEW heading.
  // Higher effective handling carves more of the velocity vector with the nose (maintaining forward
  // nose momentum instead of losing it all to sideways inertia in the old move direction).
  let fwdSpeed;
  let latSpeed;
  if (!flying && oldFwdSpeed > 19) {
    const surfCarveScale = clamp(effLateralGrip / 7.4, 0.15, 1.0);
    const rawCarve = driftActive
      ? (0.10 + effHandlingQuality * 0.50)
      : (0.14 + effHandlingQuality * 0.52);
    const carveFactor = clamp(rawCarve * surfCarveScale, 0, 0.78);
    const residualAngle = dHeading * (1 - carveFactor);
    const cosR = Math.cos(residualAngle);
    const sinR = Math.sin(residualAngle);
    fwdSpeed = oldFwdSpeed * cosR + oldLatSpeed * sinR;
    latSpeed = -oldFwdSpeed * sinR + oldLatSpeed * cosR;
  } else {
    fwdSpeed = racer.vx * nfx + racer.vy * nfy;
    latSpeed = racer.vx * nrx + racer.vy * nry;
  }

  // Rear-brake tail kick-out + drift yaw instability (better rear brakes kick crisper and hold a cleaner angle)
  if (!flying && driftActive && racer.speed > 59.5) {
    const kickMult =
      activeDrive === 'RWD' ? 1.08 :
      activeDrive === 'AWD' ? 0.72 :
      activeDrive === '4WD' ? 0.55 :
      0.45;
    const instabilityMult =
      activeDrive === 'RWD' ? 1.0 :
      activeDrive === 'AWD' ? 0.60 :
      activeDrive === '4WD' ? 0.55 :
      0.25;
    if (Math.abs(effectiveSteer) > 0.12) {
      // Tail kick-out (opposite steer direction) so rear-brake drifting trades control for angle
      // without injecting free kinetic energy into total speed
      const preKickSpeed = Math.hypot(fwdSpeed, latSpeed);
      latSpeed -= effectiveSteer * 106 * kickMult * rearBrakeFactor * dt;
      const postKickSpeed = Math.hypot(fwdSpeed, latSpeed);
      if (postKickSpeed > preKickSpeed && postKickSpeed > 0.001) {
        const kickScale = preKickSpeed / postKickSpeed;
        fwdSpeed *= kickScale;
        latSpeed *= kickScale;
      }
    }
    // Drift yaw instability: rear end tries to swing out; better rear brakes make the slide more controllable
    if (Math.abs(latSpeed) > 19) {
      const rearControlScale = 1 / clamp(rearBrakeFactor, 0.80, 1.25);
      const instability = (0.36 + Math.max(0, 1.15 - clamp(effHandlingFactor, 0.45, 1.4)) * 0.55) * instabilityMult * rearControlScale;
      racer.heading -= Math.sign(latSpeed) * instability * dt;
    }
  }

  // Regular braking corrects oversteer by aligning the nose back toward the velocity vector
  // (stronger & crisper with better Front Brakes; disabled if Front Brakes are broken)
  if (!flying && !driftActive && effBrakeInput > 0 && Math.abs(latSpeed) > 10 && fwdSpeed > 20) {
    const slipNorm = clamp((Math.abs(latSpeed) - 10) / 40, 0, 1);
    racer.heading += Math.sign(latSpeed) * effBrakeInput * 1.05 * frontBrakeFactor * slipNorm * dt;
  }

  // Track genuine drift exit window (ONLY after releasing the Drift button from a real slide; not on FWD!)
  if (racer.driftExitTimer > 0) racer.driftExitTimer = Math.max(0, racer.driftExitTimer - dt);
  if (!racer.airborne && activeDrive !== 'FWD' && racer.wasDrifting && !driftActive && Math.abs(latSpeed) > 25) {
    racer.driftExitTimer = 0.45;
  }
  racer.wasDrifting = !racer.airborne && activeDrive !== 'FWD' && driftActive && racer.speed > 55;

  // Visual drift/slip yaw spans multiple 16-angle SUV frames when sliding sideways!
  const slipAngle = Math.atan2(latSpeed, Math.max(39, Math.abs(fwdSpeed)));
  const targetVisualYaw = clamp(effectiveSteer * 0.24 - slipAngle * 0.85, -0.72, 0.72);
  racer.visualYaw += (targetVisualYaw - racer.visualYaw) * Math.min(1, 11 * dt);

  // --- Transmission & Tachometer (Manual 5-Speed, Auto 4-Speed, or Overdrive Auto 5-Speed) ---
  if (racer.shiftCooldown > 0) racer.shiftCooldown = Math.max(0, racer.shiftCooldown - dt);
  const isManualTrans = racer.transmission === 'MANUAL';
  // Build gearing (final drive, low range, overdrive) and shift time come from the part profile.
  const gears = gearTable(spec);
  const shiftTimeScale = mechOf(spec, 'shiftTime');
  const manualShiftCooldown = MANUAL_SHIFT_COOLDOWN * shiftTimeScale;
  const autoShiftCooldown = AUTO_SHIFT_COOLDOWN * shiftTimeScale;
  const autoShiftCut = AUTO_SHIFT_CUT * shiftTimeScale;
  const maxGears = clamp(
    racer.maxGears ?? spec.maxGears ?? (isManualTrans ? GEAR_RATIOS.length : 4),
    1,
    GEAR_RATIOS.length
  );
  if (racer.gear > maxGears) racer.gear = maxGears;
  if (racer.lostGear != null && racer.gear === racer.lostGear) {
    racer.gear = racer.lostGear < maxGears ? racer.lostGear + 1 : racer.lostGear - 1;
  }
  if (isManualTrans) {
    if (input.shiftUp && racer.shiftCooldown <= 0) {
      const nextG = nextValidManualGear(racer.gear, 1, racer.lostGear, maxGears);
      if (nextG !== racer.gear) {
        racer.gear = nextG;
        racer.shiftCooldown = manualShiftCooldown;
      }
    } else if (input.shiftDown && racer.shiftCooldown <= 0) {
      const nextG = nextValidManualGear(racer.gear, -1, racer.lostGear, maxGears);
      if (nextG !== racer.gear && (nextG > 0 || oldFwdSpeed <= 20)) {
        racer.gear = nextG;
        racer.shiftCooldown = manualShiftCooldown;
      }
    }
  } else if (!racer.airborne && racer.shiftCooldown <= 0) {
    // Automatic transmission: upshift near redline (only enter 5th overdrive on flat/downhill straights if equipped),
    // downshift when slowing, climbing grades, or dropping out of overdrive powerband
    const upshiftRpm = racer.gear === 4 ? 0.95 : 0.91;
    const canEnterOverdrive = racer.gear < 4 || racer.prevFwdSlope < 0.04;
    // Off throttle the box holds its gear (engine braking on descents) unless the engine over-revs.
    const curGearCfg = gears[clamp(racer.gear - 1, 0, gears.length - 1)];
    const overRevving = gearRpm(oldFwdSpeed, spec.topSpeed, curGearCfg.maxSpeedFrac) > 1.02;
    const onThrottle = (input.throttle ?? 0) > 0 || racer.manualBoosting || racer.boostTimer > 0;
    if (
      racer.gear < maxGears && oldFwdSpeed > 24 &&
      (overRevving || (onThrottle && racer.rpm > upshiftRpm && canEnterOverdrive &&
        autoUpshiftPays(spec, racer.gear, oldFwdSpeed, racer.lostGear)))
    ) {
      racer.gear += 1;
      racer.shiftCooldown = autoShiftCooldown;
    } else if (
      racer.gear > 1 &&
      // Never downshift into a gear that would over-rev at this speed.
      gearRpm(oldFwdSpeed, spec.topSpeed, gears[clamp(racer.gear - 2, 0, gears.length - 1)].maxSpeedFrac) < 0.95 &&
      (
        racer.rpm < 0.44 ||
        (racer.gear === 5 && (racer.rpm < 0.62 || racer.prevFwdSlope > 0.06)) ||
        (racer.prevFwdSlope > 0.16 && racer.rpm < 0.60)
      )
    ) {
      racer.gear -= 1;
      racer.shiftCooldown = autoShiftCooldown;
    }
  }
  // Clutch open for the shift's torque cut: no drive and no engine braking.
  const clutchOpen = isManualTrans ? racer.shiftCooldown > 0 : racer.shiftCooldown > autoShiftCooldown - autoShiftCut;
  const gearCfg = gears[clamp(racer.gear - 1, 0, gears.length - 1)];
  racer.inReverse = isManualTrans ? (racer.gear === 0) : false;
  let isReversing = false;

  if (flying) {
    // Airborne: light aero on the horizontal speed, direction unchanged. No drive, brakes, boost
    // or steering (they need the wheels on the ground), so heading never bends the arc.
    const airMass = clamp(drivelineFromSpec(spec).mass ?? spec.weightFactor ?? 1, MASS_MIN, MASS_MAX);
    const airScale = airDragScale(Math.hypot(fwdSpeed, latSpeed), spec.cda ?? 1, airMass, dt);
    fwdSpeed *= airScale;
    latSpeed *= airScale;
  } else {
    // Grounded acceleration, braking, lift damage, slope gravity & boost.
    // The gearbox converts speed-blended Power & Torque into wheel torque.
    // Boost adds full-authority engine power through the gearbox so acceleration,
    // climb push, and dirt push scale naturally with gearing, mass, and traction.
    // Physics v5: one signed sum of longitudinal forces.
    //   m * dv/dt = drive - rolling - terrain - aero - brakes - m * g * sin(grade)
    // Drive is min(torque through the gear, power / speed, traction). Resistances can stop the car
    // and hold it, never push it backwards. No speed caps: top speed is where drive meets resistance.
    const isDriftBoosting = isBoosting && driftActive;
    const boostPowerMult = isBoosting ? (isDriftBoosting ? DRIFT_BOOST_POWER_MULT : BOOST_POWER_MULT) : 1.0;
    const driveline = drivelineFromSpec(spec);
    const mass = clamp(driveline.mass ?? spec.mass ?? spec.weightFactor ?? 1.0, MASS_MIN, MASS_MAX);
    const cda = driveline.cda ?? spec.cda ?? 1;
    const torqueFlat = spec.torqueFlat ?? 0;
    const ratedSpeed = spec.topSpeed || RATED_REF_SPEED;
    const fwdRpm = gearRpm(Math.max(0, fwdSpeed), ratedSpeed, gearCfg.maxSpeedFrac);
    let engineForce = engineDriveForce(driveline, gearCfg.torqueMult, fwdRpm, Math.max(0, fwdSpeed), {
      gear: racer.gear,
      powerMult: boostPowerMult,
    });
    if (simHooks && simHooks.onPowerAndTorque) {
      // gearWheel / climbWheel are wheel force (mass * wu/s^2) in physics v5.
      const ptRes = runSimHook(
        racer._partHooks,
        'onPowerAndTorque',
        { racer, input, track, dt, raceTime, surface, gear: racer.gear, rpm: racer.rpm, isBoosting, gearRatio: gearCfg.torqueMult, forwardSpeed: fwdSpeed },
        { enginePower: spec.enginePower ?? 1, torqueFlat, power: driveline.P * boostPowerMult, torque: driveline.T * boostPowerMult, gearWheel: engineForce, climbWheel: engineForce }
      );
      if (ptRes && Number.isFinite(ptRes.gearWheel)) engineForce = Math.max(0, ptRes.gearWheel);
    }
    const isOffroadSurface =
      driveSurface === SURFACE_TYPES.DIRT ||
      driveSurface === SURFACE_TYPES.ROCKS ||
      driveSurface === SURFACE_TYPES.OFFROAD;

    // Sample terrain slope early so dirt/rock lift damage can use pitch angle & rate!
    // One footprint sample (wheelbase x track) feeds grade, camber and terrain damage.
    const fp = sampleFootprint(track, racer.x, racer.y, nfx, nfy, nrx, nry, FOOTPRINT_SCRATCH);
    const fwdSlope = fp.supportGrade;
    const clampedSlope = clamp(fwdSlope, -0.85, 0.85);
    const latSlope = fp.cross;
    const pitchAngle = Math.abs(clampedSlope);
    const pitchChange = Math.max(0, Math.abs(clampedSlope - racer.prevFwdSlope) - 0.04);
    const rawRoughness = terrainRoughness(Math.abs(latSlope), pitchAngle, pitchChange);
    const driveRoughScale = activeDrive === '4WD' ? 0.78 : (activeDrive === 'AWD' ? 0.90 : 1.0);
    const roughness = driveSurface === SURFACE_TYPES.DIRT ? rawRoughness * driveRoughScale : rawRoughness;

    // Material: rolling resistance and peak grip. Legacy surface pace (lift curves, water depth,
    // mound roughness) becomes terrain drag that a neutral car balances at that pace.
    // Snow-storm mud and ice change driving numbers; abrasion stays on the original surface.
    const material = materialFor(driveSurface);
    const abrasionMaterial = materialFor(surface);
    // Lockers and drivetrain set grip per material group, tires per surface (wet pavement included).
    let peakGrip = material.grip * mechGripFor(spec, driveSurface, isWetPavement);
    // Downforce adds normal load with the square of speed, so grip grows at speed.
    const downforceLoad = mechOf(spec, 'downforce') * (fwdSpeed / RATED_REF_SPEED) ** 2 / mass;
    peakGrip *= 1 + downforceLoad;
    let surfSpeedMult = surfCfg.speedMult;
    // Brake strength keeps the per-surface multiplier the catalog brake factors were tuned on;
    // tyre grip (frontBrakeGripLimit / rearBrakeGripLimit below) caps the force it produces.
    let brakeSurfMult = surfCfg.accelMult;

    // Water behaves as mud, but cuts speed proportionally to how deep the car is submerged
    if (isWater) {
      const clampedSub = clamp(submersionRatio, 0, 1);
      surfSpeedMult *= computeWaterSpeedScale(clampedSub);
      brakeSurfMult *= Math.max(0.45, 1.0 - clampedSub * 0.50);
      peakGrip *= Math.max(0.45, 1.0 - clampedSub * 0.50);
    }

    // Drivetrain on loose surfaces: traction comes from the driven-axle share in tractionLimit();
    // these drivetrain multipliers act only on brake strength.
    if (isOffroadSurface || isMud || isIce) {
      if (activeDrive === '4WD') brakeSurfMult *= 1.16;
      else if (activeDrive === 'AWD') brakeSurfMult *= 1.08;
      else if (activeDrive === 'FWD') brakeSurfMult *= 0.93;
      else if (activeDrive === 'RWD') brakeSurfMult *= (driveSurface === SURFACE_TYPES.DIRT ? 0.93 : 0.88);
    } else if (isGrass) {
      if (activeDrive === 'AWD' || activeDrive === '4WD') brakeSurfMult *= 1.08;
      else if (activeDrive === 'FWD') brakeSurfMult *= 0.95;
      else if (activeDrive === 'RWD') brakeSurfMult *= 0.88;
    }

    // Dirt & Rocks pace depends on Lift: higher-lift cars go over dirt/rocks faster.
    // (Damage is no longer surface-gated: see the terrain damage block below.)
    if (isOffroadSurface) {
      const dLift = liftFactor - 0.5;
      // Groove floor is packed and fast. Mound flanks keep the lift curve.
      surfSpeedMult = offroadPaceMult(driveSurface, liftFactor, roughness);
      brakeSurfMult = clamp(brakeSurfMult * (1.0 + dLift * 0.85), 0.58, 1.48);
    }

    // Terrain damage: geometry (residual roughness, dips that bottom the suspension out, crests
    // that scrape the belly) is the same on every material; the material adds abrasion per
    // distance (rocks >> dirt, pavement 0). Slowing and Lift reduce every term.
    if (racer.speed > 8 && !racer.finished) {
      const compression = axleCompression(track, racer.x, racer.y, nfx, nfy, fwdSpeed);
      const geo = geometryDamageRates(fp, racer.speed, liftFactor, compression);
      // Suspension damping scales rough-ground harshness; skid plates and sliders guard the belly.
      const skid = mechOf(spec, 'skid');
      geo.rough *= mechOf(spec, 'damping');
      geo.scrape *= 1 - skid;
      geo.bottomOut *= 1 - skid * 0.5;
      if (geo.rough > 0) applyIntegrityDamage(geo.rough * dt, DNF_REASONS.WEAR, DAMAGE_CAUSES.ROUGH);
      if (geo.bottomOut > 0) {
        const dmg = applyIntegrityDamage(geo.bottomOut * impactMitigation * dt, DNF_REASONS.IMPACT, DAMAGE_CAUSES.BOTTOM_OUT);
        if (dmg > 0) racer.rumble = Math.max(racer.rumble, Math.min(4.2, 2.2 + geo.bottomOut * 0.04));
      }
      if (geo.scrape > 0) applyIntegrityDamage(geo.scrape * wearMitigation * dt, DNF_REASONS.WEAR, DAMAGE_CAUSES.SCRAPE);
      const abrasion = abrasionRate(abrasionOn(abrasionMaterial, fp), racer.speed) * liftMitigation;
      if (abrasion > 0) applyIntegrityDamage(abrasion * dt, DNF_REASONS.WEAR, DAMAGE_CAUSES.ABRASION);
    }

    let tractionScale = 1.0;
    if (simHooks && simHooks.onSuspensionAndTerrain) {
      // surfSpeedMult sets the surface pace (terrain drag); surfAccelMult scales traction and brakes.
      const stRes = runSimHook(
        racer._partHooks,
        'onSuspensionAndTerrain',
        { racer, input, track, dt, raceTime, surface, liftFactor, roughness, submersionRatio, isMud, isWater, isOffroadSurface },
        { phase: 'surface', surfSpeedMult, surfAccelMult: brakeSurfMult, surfDrag: surfCfg.drag }
      );
      if (stRes) {
        if (Number.isFinite(stRes.surfSpeedMult)) surfSpeedMult = Math.max(0.05, stRes.surfSpeedMult);
        if (Number.isFinite(stRes.surfAccelMult) && brakeSurfMult > 0) {
          const nextMult = Math.max(0.05, stRes.surfAccelMult);
          tractionScale = nextMult / brakeSurfMult;
          brakeSurfMult = nextMult;
        }
      }
    }

    const steerMag = Math.abs(effectiveSteer);
    // Higher effective handling maintains more forward (nose) momentum through both normal turns and drifts!
    const turnMomentumAssist = effHandlingQuality * (driftActive ? 0.88 : 0.68);

    const gradeCos = slopeCos(clampedSlope);
    const gravityAlong = -mass * GRAVITY * slopeSin(clampedSlope);
    const terrainDrag = terrainDragCoeff(surfSpeedMult, material.c0);
    const absFwd = Math.abs(fwdSpeed);
    // Locked drivelines (lockers, an engaged part-time 4WD centre) scrub on high-grip surfaces in turns.
    const bind = MECH_GRIP_GROUP[surface] === 'gripPaved'
      ? mechOf(spec, 'bind') + (activeDrive === '4WD' ? LOCKED_CENTER_BIND : 0)
      : 0;
    const bindScrub = bind > 0
      ? bind * BIND_SCRUB * peakGrip * GRAVITY * Math.abs(effectiveSteer) * clamp(absFwd / 20, 0, 1)
      : 0;
    const rollingForce = (material.c0 * mechOf(spec, 'rollResist') * gradeCos + terrainDrag * absFwd * absFwd + bindScrub) * mass;
    const dragForce = aeroForce(cda, absFwd);
    // Friction ellipse: cornering uses part of the grip the driven tyres need to put power down.
    const lateralAccel = Math.abs(fwdSpeed * dHeading) / Math.max(dt, 1e-6);
    const traction = tractionLimit(mass, peakGrip * tractionScale, activeDrive, gradeCos) *
      lateralTractionScale(lateralAccel, peakGrip * tractionScale);

    const effectiveThrottle = noPowerOutput
      ? 0
      : (isBoosting && !racer.inReverse && input.brake <= 0 ? Math.max(input.throttle, 1) : input.throttle);
    let driveForce = 0;
    let brakeForce = 0;
    const weightBrakeMult = Math.pow(1 / brakeWeightFactor(mass), 1.15) / Math.max(1.0, Math.sqrt(weightWearMult));
    // Yaw inertia (chassis) changes turning, not braking.
    const handlingBrakeMult = clamp(0.75 + (effHandlingFactor / (spec.yawResponse ?? 1)) * 0.25, 0.75, 1.15);
    const grassBrakePenalty = isGrass ? (0.72 / (1.0 + highSpeedNorm * 0.95)) : 1.0;
    const wetPaveBrakePenalty = isWetPavement ? WET_PAVEMENT_BRAKE_MULT : 1.0;
    const baseBrakePower = (spec.baseAccel ?? 159.375) * brakeSurfMult * weightBrakeMult * handlingBrakeMult * grassBrakePenalty * wetPaveBrakePenalty;

    // A driven gear only drives (and engine-brakes) with the clutch closed.
    if (clutchOpen) engineForce = 0;

    // Automatic reverse is deliberate: come to rest, then hold Brake AUTO_REVERSE_HOLD seconds, or
    // press Brake fresh while already at rest. Already reversing keeps reversing while Brake is held.
    const brakeHeld = input.brake > 0;
    const atRest = Math.abs(fwdSpeed) < AUTO_REVERSE_MAX_SPEED;
    if (!brakeHeld) {
      racer.autoReverseTimer = -1;
    } else if (racer.autoReverseTimer < 0) {
      racer.autoReverseTimer = atRest ? AUTO_REVERSE_HOLD : 0;
    } else if (atRest) {
      racer.autoReverseTimer += dt;
    } else if (fwdSpeed > 0) {
      racer.autoReverseTimer = 0;
    }
    // The timer keeps its value while reversing (brake held, rolling backwards), so reverse continues.
    const autoReverseReady = racer.autoReverseTimer >= AUTO_REVERSE_HOLD;

    // Drive force for a pedal input and wheel force, driving forward (dir 1) or back (-1). On a loose climb
    // the tyres hold less. Tyres spinning at that limit while gravity still wins have no grip left to
    // hold the car as well, so the driven axles' rolling resistance stops adding to it: the car slides
    // back instead of hanging on the slope. It only ever lets a stalled car go, never helps it climb.
    let spinRelief = 0;
    const driveUpTo = (driveInput, wheelForce, dir) => {
      const driveGrade = clampedSlope * dir;
      const available = traction * climbTraction(material, driveGrade);
      const force = driveInput * Math.min(wheelForce, available);
      if (driveInput * wheelForce >= available && force < Math.abs(gravityAlong) && fwdSpeed * dir <= 0) {
        spinRelief = looseClimb(material, driveGrade) * DRIVEN_AXLE_SHARE[activeDrive] *
          material.c0 * mechOf(spec, 'rollResist') * gradeCos * mass;
      }
      return force;
    };

    const applyReverseDrive = (driveInput) => {
      isReversing = true;
      racer.inReverse = true;
      const revSpd = Math.max(0, -fwdSpeed);
      const revRpm = revSpd / REVERSE_SPEED_RANGE;
      const revForce = noPowerOutput ? 0 : engineDriveForce(driveline, REVERSE_GEAR_RATIO, revRpm, revSpd);
      driveForce = -driveUpTo(driveInput, revForce, -1);
    };

    // Service (front) brake force. FRONT_SERVICE_BRAKE_SCALE lives in serviceBrakeAccel only.
    const serviceBrakeForce = effBrakeInput > 0
      ? Math.min(
          effBrakeInput * serviceBrakeAccel(baseBrakePower, frontBrakeFactor, Math.abs(fwdSpeed), { latSpeed, driftActive }) * mass,
          frontBrakeGripLimit(mass, peakGrip * tractionScale, gradeCos)
        )
      : 0;

    if (input.brake > 0) {
      // Regular braking always takes priority over throttle (supports pressing B while thumb is still on A).
      // Disabled when Front Brakes are broken (frontBrakesBroken -> effBrakeInput === 0).
      if (!isManualTrans && !noPowerOutput && effectiveThrottle <= 0 && autoReverseReady) {
        // Automatic transmission: a deliberate stop-and-hold engages reverse gear
        applyReverseDrive(input.brake);
      } else {
        // Brake to a stop (forward or backward) and hold, without engaging reverse
        brakeForce = serviceBrakeForce;
      }
    } else if (effectiveThrottle > 0) {
      if (isManualTrans && racer.gear === 0) {
        // Manual transmission shifted into R: throttle drives in reverse
        applyReverseDrive(effectiveThrottle);
      } else {
        driveForce = driveUpTo(effectiveThrottle, engineForce, 1);
      }
    }

    if (simHooks && simHooks.onAccelAndTopSpeed && driveForce > 0) {
      // Speed caps were removed in physics v5: maxSpd / activeGearCap are the rated speed, read-only.
      const asRes = runSimHook(
        racer._partHooks,
        'onAccelAndTopSpeed',
        { racer, input, track, dt, raceTime, surface, gear: racer.gear, isBoosting, isDriftBoosting },
        { accel: driveForce / mass, maxSpd: ratedSpeed, activeGearCap: ratedSpeed }
      );
      if (asRes && Number.isFinite(asRes.accel)) driveForce = Math.max(0, asRes.accel) * mass;
    }

    // Engine braking through the engaged gear (off throttle), plus over-rev drag. Needs the clutch
    // closed, a working driveline, and the gear turning the way the car is rolling.
    let engineBrake = 0;
    if (!clutchOpen && !noPowerOutput) {
      if (racer.inReverse || isReversing) {
        if (fwdSpeed < 0) {
          const reverseThrottle = driveForce < 0 ? 1 : 0;
          engineBrake = engineBrakeForce(driveline, ratedSpeed, REVERSE_GEAR_RATIO, -fwdSpeed / REVERSE_SPEED_RANGE, reverseThrottle, mechOf(spec, 'engineBrake'));
        }
      } else if (fwdSpeed > 0 && racer.gear >= 1) {
        engineBrake = engineBrakeForce(driveline, ratedSpeed, gearCfg.torqueMult, fwdRpm, driveForce > 0 ? effectiveThrottle : 0, mechOf(spec, 'engineBrake'));
      }
    }
    // Engine braking (over-rev drag included) acts through the driven tyres: it can take no more than
    // their traction, and with the service brakes the tyres can take no more than their grip.
    if (engineBrake > 0) {
      const allTyres = tractionLimit(mass, peakGrip * tractionScale, 'AWD', gradeCos) *
        lateralTractionScale(lateralAccel, peakGrip * tractionScale);
      engineBrake = Math.min(engineBrake, traction, Math.max(0, allTyres - brakeForce));
    }

    // Handbrake parking hold: at (near) rest the Drift button locks the rear wheels, up to rear-tyre grip.
    const parkingHold = (input.drift && !rearBrakesBroken && Math.abs(fwdSpeed) < PARKING_HOLD_SPEED)
      ? Math.min(baseBrakePower * rearBrakeFactor * mass, rearBrakeGripLimit(mass, peakGrip * tractionScale, gradeCos))
      : 0;

    fwdSpeed = stepLongitudinal(fwdSpeed, driveForce + gravityAlong, rollingForce - spinRelief + dragForce + brakeForce + engineBrake + parkingHold, mass, dt);
    const longUsage = longitudinalUsage(Math.abs(driveForce) + brakeForce, mass, peakGrip * tractionScale);

    // Light rear-brake speed scrub when pulling the handbrake/drift at speed without regular brake
    if (driftActive && input.brake <= 0 && fwdSpeed > 32) {
      const rearScrubMult = effectiveThrottle > 0 ? 0.10 : 0.22;
      fwdSpeed = Math.max(20, fwdSpeed - baseBrakePower * rearBrakeFactor * rearScrubMult * dt);
    }

    // Flank contact (ledges, groove walls, berms): ground ahead along the direction of travel that
    // rises more steeply than the car can climb removes the velocity going into it, like a wall
    // with no bounce, and charges damage by that speed squared. One rule for head-on and oblique
    // hits; nothing pushes the car toward a groove centre. Climbable slope comes from Lift.
    const ledgeSlope = faceClimbSlope(liftFactor);
    const planarSpeed = Math.hypot(fwdSpeed, latSpeed);
    if (planarSpeed > 1) {
      const dirX = (nfx * fwdSpeed + nrx * latSpeed) / planarSpeed;
      const dirY = (nfy * fwdSpeed + nry * latSpeed) / planarSpeed;
      const flank = flankContact(track, racer.x, racer.y, racer.z, dirX, dirY, ledgeSlope);
      if (flank) {
        const nF = flank.nx * nfx + flank.ny * nfy;
        const nR = flank.nx * nrx + flank.ny * nry;
        const into = -(fwdSpeed * nF + latSpeed * nR);
        if (into > 0) {
          fwdSpeed += into * nF;
          latSpeed += into * nR;
          const impactDmg = flankDamage(into) * lowLiftVulnerability(liftFactor) * impactMitigation;
          if (impactDmg >= 0.5) {
            applyIntegrityDamage(impactDmg, DNF_REASONS.IMPACT, DAMAGE_CAUSES.FLANK);
            racer.rumble = Math.max(racer.rumble, Math.min(4.2, 1.8 + impactDmg * 0.16));
            const sparkCount = impactDmg > 6 ? 5 : 2;
            for (let sp = 0; sp < sparkCount; sp++) {
              spawnParticle(
                particles,
                racer.x - flank.nx * 4 + (Math.random() - 0.5) * 4,
                racer.y - flank.ny * 4 + (Math.random() - 0.5) * 4,
                racer.z + 1.5,
                (Math.random() - 0.5) * 42,
                (Math.random() - 0.5) * 42,
                10 + Math.random() * 10,
                2.2,
                '#ffdd55',
                0.26
              );
            }
          }
        }
      }
    }

    racer.prevFwdSlope += (clampedSlope - racer.prevFwdSlope) * Math.min(1, 14 * dt);

    // Lateral bank / camber: the same gravity, projected across the slope, for every vehicle.
    // A car at rest stays put while the cross-slope pull is within its grip (static hold).
    const camberAccel = GRAVITY * slopeSin(clamp(latSlope, -0.5, 0.5));
    if (holdsLaterally(fwdSpeed, latSpeed, camberAccel, peakGrip * tractionScale)) {
      latSpeed = 0;
    } else {
      latSpeed -= camberAccel * dt;
    }

    // Cornering scrub. Higher effective handling reduces it in both normal turns and drifts.
    const cornerScrub = steerMag * 0.16 * (1.0 - turnMomentumAssist);
    fwdSpeed -= fwdSpeed * cornerScrub * dt;

    // Lateral grip: pronounced effective-handling & high-speed slip!
    // At high speeds, all builds lose lateral bite (low effective-handling builds slide into uncontrolled drifts).
    const highSpeedGripDrop = 1 / (1 + Math.max(0, highSpeedNorm - 0.35) * (2.05 / clamp(effHandlingFactor, 0.45, 1.5)));
    let grip = effLateralGrip * clamp(effHandlingFactor, 0.45, 1.65) * highSpeedGripDrop;
    if (surface === SURFACE_TYPES.DIRT || surface === SURFACE_TYPES.ROCKS) {
      grip *= spec.offroadGrip;
    }
    if (driftActive) {
      // Controlled sideways drift: drop lateral grip so the tail slides out for tight cornering
      const driftGripMult =
        activeDrive === 'FWD' ? 0.56 :
        activeDrive === '4WD' ? 0.45 :
        activeDrive === 'AWD' ? 0.34 :
        0.24;
      grip *= driftGripMult;
    } else {
      if (effBrakeInput > 0 && fwdSpeed > 15) {
        // Regular braking plants the chassis and strongly damps lateral slip to correct oversteer
        grip *= 1 + effBrakeInput * (0.50 + 0.45 * frontBrakeFactor);
      }
      if (Math.abs(effectiveSteer) < 0.08) {
        // Caster self-centering: when steering returns to center, wheels straighten and
        // settle lateral slide cleanly even on low-Handling builds!
        grip = Math.max(grip * 1.45, isWetPavement ? 2.6 : 3.2);
      }
    }

    // High-speed oversteer kick on low effective-handling cars ONLY while actively steering hard into a corner
    if (!driftActive && effBrakeInput < 0.1 && activeDrive !== 'FWD' && Math.abs(effectiveSteer) > 0.15 && effHandlingFactor < 0.85 && Math.abs(latSpeed) > 40.5 && highSpeedNorm > 0.65) {
      const oversteerScale = activeDrive === 'RWD' ? 1.0 : 0.55;
      racer.heading -= Math.sign(latSpeed) * (0.85 - effHandlingFactor) * 0.9 * oversteerScale * dt;
    }

    // Friction ellipse: drive and braking use part of the tyre the slide recovery needs.
    grip *= lateralGripScale(longUsage);

    // Decay lateral slip toward zero based on effective grip.
    // Higher effective handling redirects more scrubbed lateral momentum into forward (nose) speed
    // instead of burning it off as friction — capped at oldSpeed so turning never creates free energy.
    const conservedSpeed = Math.min(Math.hypot(fwdSpeed, latSpeed), oldSpeed);
    latSpeed *= Math.exp(-grip * dt);
    const maxConservedFwd = Math.sqrt(Math.max(0, conservedSpeed * conservedSpeed - latSpeed * latSpeed));
    const maxFwdGain = Math.max(0, maxConservedFwd - fwdSpeed);
    if (maxFwdGain > 0 && fwdSpeed > 19) {
      if (input.brake < 0.25) {
        const baseRetention = 0.28 + effHandlingQuality * 0.62;
        const baseDriftExitBonus = activeDrive === 'RWD' ? 0.10 : (activeDrive === 'AWD' ? 0.08 : 0.05);
        const driftExitBonus = baseDriftExitBonus * clamp(rearBrakeFactor, 0.80, 1.25);
        const retention = (racer.driftExitTimer > 0 && !driftActive)
          ? Math.min(0.95, baseRetention + driftExitBonus)
          : baseRetention;
        fwdSpeed += maxFwdGain * retention;
      } else if (!driftActive) {
        // When using regular (front) brakes to correct oversteer, redirect scrubbed lateral slip
        // into forward momentum so catching a slide doesn't kill your speed
        const brakeRecoveryRetention = clamp(0.35 + 0.32 * frontBrakeFactor, 0.45, 0.78);
        fwdSpeed += maxFwdGain * brakeRecoveryRetention;
      }
    }

    // Tire smoke / drift skid plumes when sliding hard sideways!
    if (Math.abs(latSpeed) > 34.5 && racer.speed > 62.5 && Math.random() < 0.65) {
      const snowMud = Boolean(track && track.iceActive) && isMud;
      const smokeCol = snowMud ? '#e8f2fa' : (isMud ? '#6e4a26' : (isOffroadSurface ? '#d9a46c' : (isWetPavement ? '#b8d8f0' : '#d8e0ea')));
      spawnParticle(
        particles,
        racer.x - nfx * 5 + (Math.random() - 0.5) * 6,
        racer.y - nfy * 5 + (Math.random() - 0.5) * 6,
        racer.z + 1.2,
        -racer.vx * 0.15 + (Math.random() - 0.5) * 16,
        -racer.vy * 0.15 + (Math.random() - 0.5) * 16,
        6 + Math.random() * 6,
        3.2 + Math.random() * 2,
        smokeCol,
        0.34
      );
    }
  }

  // Reassemble world velocity. The outlier guard is the only speed bound and never trips in play.
  racer.vx = nfx * fwdSpeed + nrx * latSpeed;
  racer.vy = nfy * fwdSpeed + nry * latSpeed;
  racer.speed = Math.hypot(racer.vx, racer.vy);
  const guardScale = guardSpeedScale(racer.speed, 'speed');
  if (guardScale < 1) {
    racer.vx *= guardScale;
    racer.vy *= guardScale;
    racer.speed = Math.hypot(racer.vx, racer.vy);
  }

  // Jackknifed trailers may only reverse along the trailer axis (maintain ±90°).
  constrainReverseForTrailer(racer);

  // Live engine RPM tachometer (0 when engine is broken, free-rev in neutral when other parts cause DEAD, otherwise 0.12 idle .. 1.00 redline)
  if (engineBroken) {
    racer.rpm = 0;
  } else if (noPowerOutput) {
    const gas = clamp(input.throttle ?? 0, 0, 1);
    const targetRpm = 0.12 + gas * 0.86;
    const revRate = targetRpm > racer.rpm ? 10 : 5.5;
    racer.rpm += (targetRpm - racer.rpm) * Math.min(1, revRate * dt);
  } else {
    const gearRefTop = racer.inReverse ? 61 : Math.max(39, spec.topSpeed * gearCfg.maxSpeedFrac);
    const drivenSpeed = racer.inReverse ? Math.max(0, -fwdSpeed) : Math.max(0, fwdSpeed);
    const wheelRpm = clamp(drivenSpeed / gearRefTop, 0, 1.05);
    const revFlare = (racer.airborne && input.throttle > 0) ? 0.88 : ((input.throttle > 0 || isReversing) ? 0.14 : 0);
    const targetRpm = clamp(0.12 + wheelRpm * 0.86 + (wheelRpm < 0.25 ? revFlare * 0.45 : 0), 0.12, 1.0);
    racer.rpm += (targetRpm - racer.rpm) * Math.min(1, 14 * dt);
  }

  // Manual transmission engine wear: redline or bogging/lugging only while the accelerator is down
  if (isManualTrans && racer.startedRace && !racer.finished && !engineBroken && !noPowerOutput) {
    const throttleIn = input.throttle ?? 0;
    const brakeIn = input.brake ?? 0;
    let engineWearRate = 0;

    if (throttleIn > 0.1) {
      // 1) Redline wear: pinning RPM at/above 95% with the accelerator down
      if (racer.rpm >= 0.95) {
        const redlineSeverity = clamp((racer.rpm - 0.94) / 0.06, 0, 1);
        engineWearRate += MANUAL_REDLINE_WEAR_RATE * redlineSeverity;
      }

      // 2) Bogging / lugging wear: gears 2-5 below the gear's powerband RPM while grounded
      if (!racer.airborne && !racer.inReverse && racer.gear >= 2 && brakeIn <= 0) {
        const bogRpm =
          racer.gear >= 5 ? 0.60 :
          racer.gear === 4 ? 0.48 :
          racer.gear === 3 ? 0.36 :
          0.28;
        if (racer.rpm < bogRpm) {
          const bogSeverity = clamp((bogRpm - racer.rpm) / Math.max(0.12, bogRpm - 0.12), 0, 1);
          engineWearRate += MANUAL_BOG_WEAR_RATE * bogSeverity * throttleIn;
        }
      }
    }

    if (engineWearRate > 0) {
      applyIntegrityDamage(engineWearRate * wearMitigation * dt, DNF_REASONS.WEAR, DAMAGE_CAUSES.ENGINE);
    }
  }

  // Integrate horizontal position
  const preMoveX = racer.x;
  const preMoveY = racer.y;
  let nextX = racer.x + racer.vx * dt;
  let nextY = racer.y + racer.vy * dt;
  // Swept face check (grounded or drooping): ground rising steeper than this car can climb stops
  // it at the face, at any speed, with the same response and damage as flank contact. (Airborne
  // cars meet faces through the swept touchdown.)
  if (!racer.airborne) {
    const climbSlope = faceClimbSlope(liftFactor);
    const face = sweepFace(track, racer.x, racer.y, nextX, nextY, racer.z, climbSlope);
    if (face) {
      nextX = face.x;
      nextY = face.y;
      const into = -(racer.vx * face.nx + racer.vy * face.ny);
      if (into > 0) {
        racer.vx += into * face.nx;
        racer.vy += into * face.ny;
        racer.speed = Math.hypot(racer.vx, racer.vy);
        const faceDmg = flankDamage(into) * lowLiftVulnerability(liftFactor) * impactMitigation;
        if (faceDmg >= 0.5) {
          applyIntegrityDamage(faceDmg, DNF_REASONS.IMPACT, DAMAGE_CAUSES.FLANK);
          racer.rumble = Math.max(racer.rumble, Math.min(4.2, 1.8 + faceDmg * 0.16));
        }
      }
    }
  }
  // Car-height barrier wall: bounce off if below wall top, otherwise allow jumping over it! The
  // whole path is swept, so a fast car cannot skip through a wall corner between two ticks.
  const wallHit = sweepWall(track, racer.x, racer.y, nextX, nextY, racer.z, WALL_SWEEP_HIT);
  const hitWall = wallHit !== null;

  if (hitWall) {
    // The car stays on the side it approached from: it bounces from where it was this tick
    // (its path up to the wall is open) along a direction that points out of the wall on that
    // side and lands on open ground (never inside the wall or out of bounds).
    const baseX = racer.x;
    const baseY = racer.y;
    const wallN = wallNormalToward(track, wallHit.hx, wallHit.hy, baseX, baseY, WALL_NORMAL);
    const wallImpactSpeed = Math.hypot(racer.vx, racer.vy);
    const closest = track.findClosestRoadCenter
      ? track.findClosestRoadCenter(racer.x, racer.y, racer.splineIdx)
      : track.findClosestSpline(racer.x, racer.y, racer.splineIdx);
    const toCenterX = closest.point.x - racer.x;
    const toCenterY = closest.point.y - racer.y;
    const len = Math.hypot(toCenterX, toCenterY);
    let pushX = 0;
    let pushY = 0;
    let pushDist = WALL_BOUNCE_PUSH;
    const centerX = len > 0.001 ? toCenterX / len : 0;
    const centerY = len > 0.001 ? toCenterY / len : 0;
    const backX = wallImpactSpeed > 0.001 ? -racer.vx / wallImpactSpeed : -Math.cos(racer.heading);
    const backY = wallImpactSpeed > 0.001 ? -racer.vy / wallImpactSpeed : -Math.sin(racer.heading);
    const reach = WALL_BOUNCE_PUSH;
    const margin = 4 - WALL_BOUNCE_PUSH;
    if (
      // Toward the closest road centreline (main track or active branch), when that is away from
      // this wall. A wall across the centreline (e.g. Hourglass Pass far wall) or a road on the
      // far side of a thin wall fails this test.
      len >= 4 && centerX * wallN.x + centerY * wallN.y > 0 &&
      wallPushClear(track, baseX + centerX * reach, baseY + centerY * reach, centerX * margin, centerY * margin)
    ) {
      pushX = centerX;
      pushY = centerY;
    } else if (
      (wallN.x !== 0 || wallN.y !== 0) &&
      wallPushClear(track, baseX + wallN.x * reach, baseY + wallN.y * reach, wallN.x * margin, wallN.y * margin)
    ) {
      pushX = wallN.x;
      pushY = wallN.y;
    } else if (wallPushClear(track, baseX + backX * reach, baseY + backY * reach, backX * margin, backY * margin)) {
      pushX = backX;
      pushY = backY;
    } else {
      // Nowhere open to move to: stay put and only take the velocity response.
      pushX = wallN.x !== 0 || wallN.y !== 0 ? wallN.x : backX;
      pushY = wallN.x !== 0 || wallN.y !== 0 ? wallN.y : backY;
      pushDist = 0;
    }

    racer.x = baseX + pushX * pushDist;
    racer.y = baseY + pushY * pushDist;
    racer.vx = racer.vx * 0.45 + pushX * 61;
    racer.vy = racer.vy * 0.45 + pushY * 61;
    if (racer.collisionDamageCooldown <= 0) {
      // Wall impact damage scales with vehicle weight (heavier cars take more damage)
      // and impact speed, mitigated by Impact Armor.
      const wallWeightMult = Math.pow(clamp(spec.weightFactor ?? 1.0, 0.65, 1.85), 1.35);
      const wallSpeedMult = clamp(0.45 + (wallImpactSpeed / 160) * 0.75, 0.45, 1.50);
      applyIntegrityDamage(6 * wallWeightMult * wallSpeedMult * impactMitigation, DNF_REASONS.IMPACT, DAMAGE_CAUSES.WALL);
      racer.collisionDamageCooldown = 0.35;
    }
    racer.rumble = 3.8;

    // Emit barrier sparks at current elevation
    for (let s = 0; s < 4; s++) {
      spawnParticle(
        particles,
        racer.x,
        racer.y,
        racer.z + 4,
        (Math.random() - 0.5) * 60,
        (Math.random() - 0.5) * 60,
        12 + Math.random() * 14,
        2.2,
        '#ffee66',
        0.28
      );
    }
  } else {
    // Solid map structures: blocked below the roof line, otherwise the car rides over/onto it.
    const hitStructure = track.getStructureCollision
      ? track.getStructureCollision(nextX, nextY, racer.z, STRUCTURE_RACER_MARGIN)
      : null;
    if (hitStructure) {
      const push = structurePushOut(hitStructure, nextX, nextY, racer.x, racer.y, STRUCTURE_RACER_MARGIN);
      const vn = racer.vx * push.nx + racer.vy * push.ny;
      if (vn < 0) {
        // Reflect the into-wall component (restitution 0.35) and scrub some tangential speed
        const tx = racer.vx - vn * push.nx;
        const ty = racer.vy - vn * push.ny;
        racer.vx = tx * 0.82 - vn * 0.35 * push.nx;
        racer.vy = ty * 0.82 - vn * 0.35 * push.ny;
      }
      // Only move to the pushed-out spot if it is not inside another structure
      if (!track.getStructureCollision(push.x, push.y, racer.z, STRUCTURE_RACER_MARGIN)) {
        racer.x = push.x;
        racer.y = push.y;
      }
      const impactSpeed = Math.max(0, -vn);
      if (impactSpeed > 22 && racer.collisionDamageCooldown <= 0) {
        const wallWeightMult = Math.pow(clamp(spec.weightFactor ?? 1.0, 0.65, 1.85), 1.35);
        const wallSpeedMult = clamp(0.45 + (impactSpeed / 160) * 0.75, 0.45, 1.50);
        applyIntegrityDamage(6 * wallWeightMult * wallSpeedMult * impactMitigation, DNF_REASONS.IMPACT, DAMAGE_CAUSES.WALL);
        racer.collisionDamageCooldown = 0.35;
        racer.rumble = 3.8;
        for (let s = 0; s < 4; s++) {
          spawnParticle(
            particles,
            racer.x,
            racer.y,
            racer.z + 4,
            (Math.random() - 0.5) * 60,
            (Math.random() - 0.5) * 60,
            12 + Math.random() * 14,
            2.2,
            '#ffee66',
            0.28
          );
        }
      }
    } else {
      racer.x = nextX;
      racer.y = nextY;
    }
  }

  // Static scenery collision (only for collidable scenery inside the track zone;
  // scenery outside the track zone and grass tufts are excluded from collidableScenery)
  if (track.collidableScenery && track.collidableScenery.length > 0) {
    resolveSceneryCollisions(racer, track, particles);
    if (racer.exploded) return;
  }

  // Break a random part (or officially wreck if no intact parts remain) when Integrity drops below 0!
  if (racer.integrity < 0 && !racer.finished) {
    if (handleIntegrityDepleted(racer, particles, fatalDamageReason || DNF_REASONS.IMPACT)) {
      return;
    }
  }

  // -------------------------------------------------------------------------
  // Contact, flight and landing (physics v5: sim/jump-predictor.js)
  // -------------------------------------------------------------------------
  // The body rests on its footprint (single-pixel pits and bumps bridged, real edges kept).
  const newGroundZ = sampleFootprint(
    track, racer.x, racer.y, Math.cos(racer.heading), Math.sin(racer.heading), -Math.sin(racer.heading), Math.cos(racer.heading), CONTACT_FOOTPRINT
  ).supportH;
  racer.groundZ = newGroundZ;
  if (!racer.airborne) {
    // Downforce (spoilers, skirts) pulls a grounded or drooping body down harder at speed, so it
    // follows small crests instead of floating off them. In flight only gravity acts.
    const gContact = contactGravity(spec, racer.speed);
    const vzBall = racer.vz - gContact * dt;
    const zBall = racer.z + racer.vz * dt - 0.5 * gContact * dt * dt;
    if (zBall <= newGroundZ + groundQuantum) {
      // The ground carries the body. Its vertical speed follows the ground's, filtered over a
      // distance that grows with the height quantum (zero on 16-bit maps), so 8-bit steps are not
      // felt. The suspension lifts the body at most CONTACT_UP_ACCEL; the rest of a sudden rise is
      // compression (terrain-contact.js), not upward speed.
      const vzGround = (newGroundZ - racer.z) / dt;
      const smoothLen = Math.min(FOOTPRINT_HALF_LENGTH, CONTACT_SMOOTH_PER_LEVEL * groundQuantum);
      const follow = dt / (dt + smoothLen / Math.max(1, Math.abs(racer.speed)));
      const vzFollow = racer.vz + (vzGround - racer.vz) * follow;
      racer.vz = clamp(vzFollow, vzBall, racer.vz + CONTACT_UP_ACCEL * dt);
      racer.z = newGroundZ;
    } else {
      // The ground falls away faster than gravity: the body flies its own arc on drooping
      // suspension, and past the droop the wheels are off the ground. Same rule on every surface.
      racer.vz = vzBall;
      racer.z = zBall;
      if (racer.z - newGroundZ > CONTACT_DROOP) {
        racer.airborne = true;
        racer.airTime = 0;
      }
    }
  } else {
    racer.airTime += dt;
    // One gravity in flight, exact arc. Inputs do not change it.
    const zStart = racer.z;
    racer.z = ballisticZ(racer.z, racer.vz, dt);
    racer.vz -= GRAVITY * dt;
    racer.vz *= guardSpeedScale(racer.vz, 'vz');

    // Swept touchdown along this tick's path (no passing through thin ridges at speed).
    const hit = sweepTouchdown(track, preMoveX, preMoveY, zStart, racer.x, racer.y, racer.z);
    if (hit) {
      const landedAirTime = racer.airTime;
      racer.x = hit.x;
      racer.y = hit.y;
      const landZ = restingHeightAt(track, hit.x, hit.y, racer.heading);
      racer.z = landZ;
      racer.groundZ = landZ;
      racer.airborne = false;
      racer.airTime = 0;

      // The velocity into the ground is removed; its size is the impact. A downslope landing as
      // steep as the fall costs nothing; an upslope adds the climb to the fall.
      const grad = groundGradient(track, hit.x, hit.y, LANDING_GRAD);
      LANDING_VEL.vx = racer.vx;
      LANDING_VEL.vy = racer.vy;
      LANDING_VEL.vz = racer.vz;
      const fallVz = Math.max(0, -racer.vz);
      const impactV = removeNormalVelocity(LANDING_VEL, grad.hx, grad.hy);
      const scrub = landingScrub(impactV, liftFactor, mechOf(spec, 'travel'));
      racer.vx = LANDING_VEL.vx * (1 - scrub);
      racer.vy = LANDING_VEL.vy * (1 - scrub);
      racer.vz = LANDING_VEL.vz;
      racer.speed = Math.hypot(racer.vx, racer.vy);

      // Landing out of bounds after jumping over the wall -> EXPLODE! (never after finishing)
      const landedSurf = track.getSurfaceAt(racer.x, racer.y);
      if (landedSurf === SURFACE_TYPES.OUT_OF_BOUNDS) {
        racer.surface = landedSurf;
        if (!racer.finished) {
          explodeRacer(racer, particles, DNF_REASONS.OOB);
          return;
        }
        racer.vx *= 0.5;
        racer.vy *= 0.5;
      }

      // Every chassis takes landing damage past its suspension's safe speed. Impact Armor scales
      // the damage only (the path is the same with or without it). One event per landing.
      const impactDmg = landingDamage(impactV, liftFactor, impactMitigation, mechOf(spec, 'travel'));
      notifyLanding(racer, { impact: impactV, fallVz, airTime: landedAirTime, x: racer.x, y: racer.y, z: racer.z, surface: landedSurf });
      if (impactDmg > 0 && !racer.finished) {
        applyIntegrityDamage(impactDmg, DNF_REASONS.IMPACT, DAMAGE_CAUSES.LANDING);
        racer.rumble = Math.max(racer.rumble, Math.min(4.2, 1.8 + impactDmg * 0.16));
        if (racer.integrity < 0) {
          if (handleIntegrityDepleted(racer, particles, fatalDamageReason || DNF_REASONS.IMPACT)) {
            return;
          }
        }
      }

      if (landedAirTime > 0.18) {
        racer.rumble = Math.max(racer.rumble, Math.min(2.2, 0.8 + landedAirTime * 1.4));
        // Touchdown suspension dust ring (no free speed boost)
        const puffColor = landedSurf === SURFACE_TYPES.DIRT_TRACK
          ? '#a86d3b'
          : (landedSurf === SURFACE_TYPES.DIRT || landedSurf === SURFACE_TYPES.ROCKS || landedSurf === SURFACE_TYPES.OFFROAD)
            ? '#e0a96d'
            : '#d8eeff';
        for (let k = 0; k < 6; k++) {
          const ang = (k / 6) * Math.PI * 2;
          spawnParticle(
            particles,
            racer.x + Math.cos(ang) * 4,
            racer.y + Math.sin(ang) * 4,
            racer.z + 1.5,
            Math.cos(ang) * 24,
            Math.sin(ang) * 24,
            8 + Math.random() * 6,
            3.2,
            puffColor,
            0.34
          );
        }
      }
    }
  }

  // Wall clip: a car resting on a wall (it came down on the wall top, or was shoved into it) is
  // not over the wall. It goes back out on the side it came from and bounces off like any other
  // wall hit, instead of driving along the top and dropping off the far side out of bounds.
  if (!racer.airborne && track.getSurfaceAt(racer.x, racer.y) === SURFACE_TYPES.WALL) {
    const clipX = racer.x;
    const clipY = racer.y;
    const clipSpeed = Math.hypot(racer.vx, racer.vy);
    // The way it came in: back along its motion, else back along its heading.
    const backX = clipSpeed > 0.001 ? -racer.vx : -Math.cos(racer.heading);
    const backY = clipSpeed > 0.001 ? -racer.vy : -Math.sin(racer.heading);
    const exit = findWallExit(track, clipX, clipY, backX, backY, WALL_EXIT);
    if (exit) {
      racer.x = exit.x;
      racer.y = exit.y;
      const n = wallNormalToward(track, clipX, clipY, exit.x, exit.y, WALL_NORMAL);
      const nx = n.x !== 0 || n.y !== 0 ? n.x : exit.nx;
      const ny = n.x !== 0 || n.y !== 0 ? n.y : exit.ny;
      // Remove the motion into the wall, then the usual wall bounce.
      const vIn = racer.vx * nx + racer.vy * ny;
      if (vIn < 0) {
        racer.vx -= vIn * nx;
        racer.vy -= vIn * ny;
      }
      racer.vx = racer.vx * 0.45 + nx * 61;
      racer.vy = racer.vy * 0.45 + ny * 61;
      racer.speed = Math.hypot(racer.vx, racer.vy);
      const restZ = restingHeightAt(track, racer.x, racer.y, racer.heading);
      racer.z = restZ;
      racer.groundZ = restZ;
      racer.vz = 0;
      racer.airTime = 0;
      if (racer.collisionDamageCooldown <= 0 && !racer.finished) {
        const wallWeightMult = Math.pow(clamp(spec.weightFactor ?? 1.0, 0.65, 1.85), 1.35);
        const wallSpeedMult = clamp(0.45 + (clipSpeed / 160) * 0.75, 0.45, 1.50);
        applyIntegrityDamage(6 * wallWeightMult * wallSpeedMult * impactMitigation, DNF_REASONS.IMPACT, DAMAGE_CAUSES.WALL);
        racer.collisionDamageCooldown = 0.35;
      }
      racer.rumble = 3.8;
      for (let s = 0; s < 4; s++) {
        spawnParticle(
          particles,
          racer.x,
          racer.y,
          racer.z + 4,
          (Math.random() - 0.5) * 60,
          (Math.random() - 0.5) * 60,
          12 + Math.random() * 14,
          2.2,
          '#ffee66',
          0.28
        );
      }
      if (racer.integrity < 0 && !racer.finished) {
        if (handleIntegrityDepleted(racer, particles, fatalDamageReason || DNF_REASONS.IMPACT)) {
          return;
        }
      }
    }
  }

  // Grounded out-of-bounds safety check (if a car lands or rolls out of bounds, explode! Never after finishing)
  if (!racer.airborne && track.getSurfaceAt(racer.x, racer.y) === SURFACE_TYPES.OUT_OF_BOUNDS) {
    racer.surface = SURFACE_TYPES.OUT_OF_BOUNDS;
    if (!racer.finished) {
      explodeRacer(racer, particles, DNF_REASONS.OOB);
      return;
    }
    racer.vx *= 0.85;
    racer.vy *= 0.85;
  }

  // Half-height underwater DNF ("Attempted Fishing Minigame") unless mitigated by a part hook (e.g. Snorkel).
  // Treated identically to a normal wreck.
  if (!racer.finished && !racer.exploded) {
    const postWaterLevel = track.getWaterLevelAt ? track.getWaterLevelAt(racer.x, racer.y) : -1;
    const postOnIce = Boolean(track.iceActive) && track.getSurfaceAt(racer.x, racer.y) === SURFACE_TYPES.WATER;
    const postSubmergedDepth = (!postOnIce && postWaterLevel >= 0) ? Math.max(0, postWaterLevel - racer.z) : 0;
    const postSubmersion = carHeight > 0 ? postSubmergedDepth / carHeight : 0;
    racer.waterSubmersion = clamp(postSubmersion, 0, 1.5);
    let fatalSubmersion = postSubmergedDepth >= carHeight * 0.5;
    if (fatalSubmersion && simHooks && simHooks.onSuspensionAndTerrain) {
      const subRes = runSimHook(
        racer._partHooks,
        'onSuspensionAndTerrain',
        { racer, track, dt, raceTime, surface: SURFACE_TYPES.WATER },
        { phase: 'waterSubmersion', submergedDepth: postSubmergedDepth, carHeight, submersionRatio: postSubmersion, fatalSubmersion }
      );
      if (subRes && typeof subRes.fatalSubmersion === 'boolean') {
        fatalSubmersion = subRes.fatalSubmersion;
      }
    }
    if (fatalSubmersion) {
      racer.surface = SURFACE_TYPES.WATER;
      explodeRacer(racer, particles, DNF_REASONS.FISHING);
      return;
    }
  }

  // No continuous controller or camera terrain rumble; only explicit impacts/drift/boost use shake.
  if (!racer.airborne && racer.speed > 22 && surfCfg.rumble > 0.2) {
    racer.bouncePhase += dt * (16 + racer.speed * 0.13);
    racer.bounceOffset = Math.abs(Math.sin(racer.bouncePhase)) * surfCfg.rumble * 1.4;
  } else {
    racer.bounceOffset *= 0.82;
  }
  racer.rumble *= Math.exp(-4.5 * dt);

  // Emit dirt/rock/grass/mud dust plumes (only when grounded) or turbo exhaust sparks
  if (!racer.airborne && surfCfg.dust && racer.speed > 31 && Math.random() < 0.65) {
    const dustColor = surface === SURFACE_TYPES.GRASS
      ? '#6da84e'
      : surface === SURFACE_TYPES.WATER
        ? '#9ee4ff'
        : surface === SURFACE_TYPES.MUD
          ? '#6e4a26'
          : surface === SURFACE_TYPES.DIRT_TRACK
            ? '#9e683b'
            : surface === SURFACE_TYPES.ROCKS
              ? '#c2b6a8'
              : '#d69c63';
    spawnParticle(
      particles,
      racer.x - nfx * 6 + (Math.random() - 0.5) * 6,
      racer.y - nfy * 6 + (Math.random() - 0.5) * 6,
      racer.z + 1.5,
      -nfx * 14 + (Math.random() - 0.5) * 18,
      -nfy * 14 + (Math.random() - 0.5) * 18,
      8 + Math.random() * 8,
      3.5 + Math.random() * 2.5,
      dustColor,
      0.42
    );
  }
  if (isBoosting && Math.random() < 0.75) {
    spawnParticle(
      particles,
      racer.x - nfx * 7,
      racer.y - nfy * 7,
      racer.z + 3.5,
      -nfx * 30 + (Math.random() - 0.5) * 12,
      -nfy * 30 + (Math.random() - 0.5) * 12,
      4,
      2.8,
      '#4df7ff',
      0.22
    );
  }

  // Emit radial focal-point speed-line particles when driving over 90 MPH
  const mph = racer.speed * SPEED_TO_MPH;
  if (particles && racer.isPlayer && !racer.exploded && mph > 90) {
    const over90 = clamp((mph - 90) / 25, 0, 1);
    const spawnChance = 0.42 + over90 * 0.58;
    const count = (over90 > 0.55 && Math.random() < over90 * 0.65) ? 2 : 1;
    for (let s = 0; s < count; s++) {
      if (s === 0 && Math.random() >= spawnChance) continue;
      let ang = Math.random() * Math.PI * 2;
      // Keep the bottom-center cone around the player SUV mostly clear
      if (ang > 1.22 && ang < 1.92 && Math.random() < 0.72) {
        ang += (ang < 1.57 ? -0.55 : 0.55);
      }
      const startDist = 64 + Math.random() * 44;
      const vDist = 240 + over90 * 240 + Math.random() * 140;
      const len = 10 + over90 * 14 + Math.random() * 10;
      const size = (over90 > 0.4 && Math.random() < 0.35) ? 2 : 1;
      const color = isBoosting
        ? (Math.random() < 0.55 ? '#52ffff' : '#d8fcff')
        : (Math.random() < 0.30 ? '#b8e8ff' : '#ffffff');
      const maxLife = 0.16 + Math.random() * 0.14;
      spawnSpeedLineParticle(
        particles,
        ang,
        startDist,
        vDist,
        len,
        size,
        color,
        maxLife,
        racer.playerNum || 1,
        racer.visualYaw || 0
      );
    }
  }

  // Update spline progress & lap checkpoints
  const closest = track.findClosestSpline(racer.x, racer.y, racer.splineIdx);
  racer.splineIdx = closest.index;
  const prevT = racer.trackT;
  const newT = closest.t;
  racer.trackT = newT;

  // Detect wrong-way driving
  const dotTrack = nfx * closest.point.tx + nfy * closest.point.ty;
  racer.wrongWay = !worldDrive && racer.speed > 39 && dotTrack < -0.35;

  // Track initial start-line crossing from grid (t ~ 0.96..0.99 -> 0.01)
  if (!racer.startedRace) {
    if (prevT > 0.85 && newT < 0.2) {
      racer.startedRace = true;
      racer.lapStartTime = raceTime;
      racer.sectorPassed = 0;
    }
  } else {
    // Anti-cheat sequential sectors: 0.25 -> 0.50 -> 0.75 -> finish wrap
    if (racer.sectorPassed === 0 && newT >= 0.22 && newT < 0.45) racer.sectorPassed = 1;
    else if (racer.sectorPassed === 1 && newT >= 0.48 && newT < 0.72) racer.sectorPassed = 2;
    else if (racer.sectorPassed === 2 && newT >= 0.74) racer.sectorPassed = 3;

    // Crossing start/finish line after passing all sectors
    if (racer.sectorPassed === 3 && prevT > 0.8 && newT < 0.2) {
      const lapDuration = raceTime - racer.lapStartTime;
      racer.lastLapTime = lapDuration;
      if (lapDuration < racer.bestLapTime) racer.bestLapTime = lapDuration;
      racer.lapStartTime = raceTime;
      racer.sectorPassed = 0;

      if (Number.isFinite(totalLaps) && racer.lap >= totalLaps) {
        if (!racer.finished) {
          racer.finished = true;
          racer.finishTime = raceTime;
          if (simHooks && simHooks.onRaceComplete) {
            runSimHook(
              racer._partHooks,
              'onRaceComplete',
              { racer, track, raceTime, finished: true, exploded: false },
              { finished: true, finishTime: raceTime, bestLapTime: racer.bestLapTime }
            );
          }
        }
      } else if (countLaps) {
        racer.lap += 1;
      }
    }
  }

  // Continuous progress value for real-time ranking
  if (racer.finished) {
    const cap = Number.isFinite(totalLaps) ? totalLaps : 99;
    racer.totalProgress = cap + 10 - racer.finishTime * 0.001;
  } else if (!racer.startedRace) {
    racer.totalProgress = newT > 0.5 ? newT - 1 : newT;
  } else {
    // Handle slight overshoot behind finish line before sector 1
    let lapFrac = newT;
    if (racer.sectorPassed === 0 && newT > 0.85) lapFrac = newT - 1;
    racer.totalProgress = (racer.lap - 1) + lapFrac;
  }

  if (simHooks && simHooks.onPhysicsStep) {
    runSimHook(racer._partHooks, 'onPhysicsStep', { racer, input, track, dt, raceTime, surface, phase: 'post' }, racer);
  }

  syncTrailerPose(
    racer,
    track,
    dt,
    Number.isFinite(racer.trailerSteerInput) ? racer.trailerSteerInput : (input ? (input.steer ?? 0) : 0)
  );
}

/**
 * Hitch sits at the tow-vehicle rear bumper (~half of the 9.5 collision
 * diameter). Bed length is hitch → axle so the trailer sits close behind with a
 * small air gap.
 */
export const TRAILER_HITCH_OFFSET = 5.2;
export const TRAILER_MAX_ANGLE = Math.PI / 2;
const TRAILER_JACKKNIFE_EPS = 0.035;
/** Radians of fold per (steer × reverseSpeed × second) while backing up. */
const TRAILER_REVERSE_FOLD_RATE = 0.055;

function normalizeTrailerAngle(a) {
  let x = a;
  while (x > Math.PI) x -= Math.PI * 2;
  while (x < -Math.PI) x += Math.PI * 2;
  return x;
}

/** Straight-line distance from the tow-vehicle center to the trailer axle. */
export function trailerFollowDistance(racer) {
  if (!racer || !(racer.trailerLength > 0)) return 0;
  return TRAILER_HITCH_OFFSET + racer.trailerLength;
}

/**
 * Mild chase-camera pullback while towing so the trailer stays in frame without
 * the old full-span zoom-out.
 */
export function trailerCameraExtra(racer) {
  if (!racer || !(racer.trailerLength > 0)) return 0;
  return clamp(6 + racer.trailerLength * 0.35, 6, 8);
}

export function hitchWorldPos(racer) {
  const heading = racer.heading || 0;
  return {
    x: racer.x - Math.cos(heading) * TRAILER_HITCH_OFFSET,
    y: racer.y - Math.sin(heading) * TRAILER_HITCH_OFFSET,
  };
}

/**
 * When jackknifed at ±90°, reverse velocity may only slide along the trailer
 * axis (maintaining the fold). Forward motion or opposite steer unfolds later
 * in syncTrailerPose.
 */
export function constrainReverseForTrailer(racer) {
  if (!racer || !(racer.trailerLength > 0) || racer.exploded) return;
  const angle = Number.isFinite(racer.trailerAngle) ? racer.trailerAngle : 0;
  if (Math.abs(angle) < TRAILER_MAX_ANGLE - TRAILER_JACKKNIFE_EPS) return;

  const fx = Math.cos(racer.heading);
  const fy = Math.sin(racer.heading);
  const fwdSpeed = racer.vx * fx + racer.vy * fy;
  if (fwdSpeed >= -0.5) return;

  const th = Number.isFinite(racer.trailerHeading)
    ? racer.trailerHeading
    : racer.heading + angle;
  const tfx = Math.cos(th);
  const tfy = Math.sin(th);
  const along = racer.vx * tfx + racer.vy * tfy;
  racer.vx = tfx * along;
  racer.vy = tfy * along;
  racer.speed = Math.hypot(racer.vx, racer.vy);
}

/**
 * Articulated trailer: hitch at the rear bumper, axle on a fixed bed length.
 * Forward pulls the trailer. Reverse: the tow vehicle auto-steers toward the
 * trailer, and stick input folds the trailer opposite the input
 * (`trailerAngle += -steer`), clamped to ±90°.
 */
export function syncTrailerPose(racer, track, dt = 0, steer = 0) {
  if (!racer || !(racer.trailerLength > 0) || racer.exploded) return;
  const bed = racer.trailerLength;
  const hitch = hitchWorldPos(racer);
  const hx = hitch.x;
  const hy = hitch.y;

  const fx = Math.cos(racer.heading);
  const fy = Math.sin(racer.heading);
  const fwdSpeed = (racer.vx || 0) * fx + (racer.vy || 0) * fy;

  let angle = Number.isFinite(racer.trailerAngle) ? racer.trailerAngle : 0;
  const hasAxle = Number.isFinite(racer.trailerX) && Number.isFinite(racer.trailerY);
  const vehicleYawDelta = Number.isFinite(racer.trailerVehicleYawDelta)
    ? racer.trailerVehicleYawDelta
    : 0;

  if (!hasAxle || !(dt > 0)) {
    if (hasAxle) {
      const dx = hx - racer.trailerX;
      const dy = hy - racer.trailerY;
      if (dx * dx + dy * dy > 0.0001) {
        angle = clamp(
          normalizeTrailerAngle(Math.atan2(dy, dx) - racer.heading),
          -TRAILER_MAX_ANGLE,
          TRAILER_MAX_ANGLE
        );
      }
    } else {
      angle = 0;
    }
  } else if (fwdSpeed >= -8) {
    // Forward / coast: hitch pulls the axle; heading tracks hitch from axle.
    const dx = hx - racer.trailerX;
    const dy = hy - racer.trailerY;
    const dist2 = dx * dx + dy * dy;
    if (dist2 > 0.0001 && dist2 < (bed + 80) * (bed + 80)) {
      angle = clamp(
        normalizeTrailerAngle(Math.atan2(dy, dx) - racer.heading),
        -TRAILER_MAX_ANGLE,
        TRAILER_MAX_ANGLE
      );
    }
  } else {
    // Reverse: vehicle already auto-yawed toward the trailer this tick, so the
    // relative fold shrinks by that yaw. Stick input then aims the trailer the
    // opposite way: trailerAngle += -controllerSteer.
    angle -= vehicleYawDelta;
    const revSpeed = Math.max(0, -fwdSpeed);
    const steerIn = clamp(steer, -1, 1);
    angle += -steerIn * Math.max(18, revSpeed) * TRAILER_REVERSE_FOLD_RATE * dt;
    angle = clamp(angle, -TRAILER_MAX_ANGLE, TRAILER_MAX_ANGLE);
  }

  racer.trailerVehicleYawDelta = 0;
  racer.trailerAngle = angle;
  racer.trailerHeading = racer.heading + angle;
  racer.trailerX = hx - Math.cos(racer.trailerHeading) * bed;
  racer.trailerY = hy - Math.sin(racer.trailerHeading) * bed;
  if (track && typeof track.getHeightAt === 'function') {
    racer.trailerGroundZ = track.getDriveHeightAt
      ? track.getDriveHeightAt(racer.trailerX, racer.trailerY)
      : track.getHeightAt(racer.trailerX, racer.trailerY);
  } else if (!Number.isFinite(racer.trailerGroundZ)) {
    racer.trailerGroundZ = Number.isFinite(racer.groundZ) ? racer.groundZ : 0;
  }
}

/** Trailer axle pose, falling back to a straight hitch line before the first step. */
export function trailerWorldPose(racer) {
  const bed = Number(racer && racer.trailerLength) || 0;
  const angle = Number.isFinite(racer.trailerAngle) ? racer.trailerAngle : 0;
  const heading = Number.isFinite(racer.trailerHeading)
    ? racer.trailerHeading
    : (racer.heading || 0) + angle;
  const span = TRAILER_HITCH_OFFSET + bed;
  const x = Number.isFinite(racer.trailerX)
    ? racer.trailerX
    : racer.x - Math.cos(racer.heading || 0) * span;
  const y = Number.isFinite(racer.trailerY)
    ? racer.trailerY
    : racer.y - Math.sin(racer.heading || 0) * span;
  const groundZ = Number.isFinite(racer.trailerGroundZ)
    ? racer.trailerGroundZ
    : (Number.isFinite(racer.groundZ) ? racer.groundZ : 0);
  return { x, y, heading, groundZ, angle };
}

/** Collision weight of a car (heavier cars budge less and take less damage). */
function collisionWeight(spec) {
  return clamp(spec?.weightFactor ?? 1.0, 0.65, 1.85);
}

/**
 * Integrity a car-to-car hit at `closingSpeed` (wu/s along the contact normal) costs the car with
 * `selfSpec`: 6..27 across ~1..50 MPH, times the other-to-self weight ratio and Impact Armor.
 * The one formula resolveRacerCollisions applies and the AI predicts a contact with.
 */
export function vehicleImpactDamage(selfSpec, otherSpec, closingSpeed) {
  const baseDamage = clamp(5.65 + Math.max(0, closingSpeed) * 0.182, 6, 27);
  const impactMit = 1.0 - clamp(selfSpec?.impactArmor ?? 0, 0, 0.70);
  return baseDamage * clamp(collisionWeight(otherSpec) / collisionWeight(selfSpec), 0.40, 2.25) * impactMit;
}

/** Speed change (wu/s, along the normal) a car-to-car hit at `closingSpeed` gives the car with `selfSpec`. */
export function vehicleImpactDeltaV(selfSpec, otherSpec, closingSpeed) {
  const wSelf = collisionWeight(selfSpec);
  const wOther = collisionWeight(otherSpec);
  return (Math.max(0, closingSpeed) * 0.65 + 14) * (2 * (wOther / (wSelf + wOther)));
}

export function resolveRacerCollisions(racers, particles, collisionEvents = null) {
  // Matches the projected visual SUV footprint (~9.5 world units wide)
  const minDist = 9.5;
  const minDist2 = minDist * minDist;

  for (let i = 0; i < racers.length; i++) {
    for (let j = i + 1; j < racers.length; j++) {
      const a = racers[i];
      const b = racers[j];
      if (a.exploded || b.exploded) continue;
      // Allow high-flying SUVs to clear over grounded cars
      if (Math.abs(a.z - b.z) > 10) continue;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const d2 = dx * dx + dy * dy;
      if (d2 > 0.0001 && d2 < minDist2) {
        const d = Math.sqrt(d2);
        const nx = dx / d;
        const ny = dy / d;
        const wA = collisionWeight(a.spec);
        const wB = collisionWeight(b.spec);
        const totalW = wA + wB;
        const shareA = wB / totalW;
        const shareB = wA / totalW;
        const totalSep = (minDist - d) * 1.04;

        a.x -= nx * totalSep * shareA;
        a.y -= ny * totalSep * shareA;
        b.x += nx * totalSep * shareB;
        b.y += ny * totalSep * shareB;

        // Mass-weighted elastic impulse along collision normal (heavier vehicles budge less, lighter get punted harder)
        const rvx = b.vx - a.vx;
        const rvy = b.vy - a.vy;
        const relNorm = rvx * nx + rvy * ny;
        if (relNorm < 0) {
          const impactSpeed = -relNorm;
          const impulseA = vehicleImpactDeltaV(a.spec, b.spec, impactSpeed);
          const impulseB = vehicleImpactDeltaV(b.spec, a.spec, impactSpeed);
          a.vx -= nx * impulseA;
          a.vy -= ny * impulseA;
          b.vx += nx * impulseB;
          b.vy += ny * impulseB;

          // Car-to-car collision integrity damage (vehicleImpactDamage): heavier vehicles take less.
          let dmgA = 0;
          let dmgB = 0;

          if (!a.worldNoDamage && !a.worldDrive && a.collisionDamageCooldown <= 0 && !a.finished) {
            dmgA = resolveDamage(a, vehicleImpactDamage(a.spec, b.spec, impactSpeed), DAMAGE_CAUSES.VEHICLE, DNF_REASONS.IMPACT).applied;
            a.collisionDamageCooldown = 0.22;
            a.rumble = Math.max(a.rumble, Math.min(4.2, 1.8 + dmgA * 0.16));
            if (a.integrity < 0) handleIntegrityDepleted(a, particles, DNF_REASONS.IMPACT);
          }

          if (!b.worldNoDamage && !b.worldDrive && b.collisionDamageCooldown <= 0 && !b.finished) {
            dmgB = resolveDamage(b, vehicleImpactDamage(b.spec, a.spec, impactSpeed), DAMAGE_CAUSES.VEHICLE, DNF_REASONS.IMPACT).applied;
            b.collisionDamageCooldown = 0.22;
            b.rumble = Math.max(b.rumble, Math.min(4.2, 1.8 + dmgB * 0.16));
            if (b.integrity < 0) handleIntegrityDepleted(b, particles, DNF_REASONS.IMPACT);
          }

          if (collisionEvents && (dmgA > 0 || dmgB > 0)) {
            collisionEvents.push({ a, b, dmgA, dmgB });
          }

          // Sparks on bump
          const mx = (a.x + b.x) * 0.5;
          const my = (a.y + b.y) * 0.5;
          const sparkCount = impactSpeed > 45 ? 6 : 3;
          for (let s = 0; s < sparkCount; s++) {
            spawnParticle(
              particles,
              mx,
              my,
              (a.z + b.z) * 0.5 + 4,
              (Math.random() - 0.5) * 55,
              (Math.random() - 0.5) * 55,
              12,
              2.2,
              '#fff07a',
              0.24
            );
          }
        }
      }
    }
  }

  // Trailer axle counts as the tow vehicle. Impact damage lands on the tow
  // vehicle; surface wear and boost drain are not applied again here.
  const hitchOf = (racer) => {
    if (!racer || !(racer.trailerLength > 0) || racer.exploded) return null;
    const pose = trailerWorldPose(racer);
    return { x: pose.x, y: pose.y };
  };
  for (let i = 0; i < racers.length; i++) {
    const hitch = hitchOf(racers[i]);
    if (!hitch) continue;
    for (let j = 0; j < racers.length; j++) {
      if (i === j) continue;
      const other = racers[j];
      if (!other || other.exploded) continue;
      const dx = other.x - hitch.x;
      const dy = other.y - hitch.y;
      const d2 = dx * dx + dy * dy;
      if (!(d2 > 0.0001 && d2 < minDist2)) continue;
      const d = Math.sqrt(d2);
      const nx = dx / d;
      const ny = dy / d;
      const overlap = (minDist - d) * 0.5;
      racers[i].x -= nx * overlap;
      racers[i].y -= ny * overlap;
      other.x += nx * overlap;
      other.y += ny * overlap;
      const owner = racers[i];
      const rel = (other.vx - owner.vx) * nx + (other.vy - owner.vy) * ny;
      if (rel < 0 && !owner.worldNoDamage && !owner.worldDrive && owner.collisionDamageCooldown <= 0 && !owner.finished) {
        const impactSpeed = -rel;
        const baseDamage = clamp(5.65 + impactSpeed * 0.182, 6, 27);
        const impactMit = 1.0 - clamp(owner.spec.impactArmor ?? 0, 0, 0.70);
        const dmg = baseDamage * impactMit;
        resolveDamage(owner, dmg, DAMAGE_CAUSES.VEHICLE, DNF_REASONS.IMPACT);
        owner.collisionDamageCooldown = 0.22;
        owner.rumble = Math.max(owner.rumble, Math.min(4.2, 1.8 + dmg * 0.16));
        if (owner.integrity < 0) handleIntegrityDepleted(owner, particles, DNF_REASONS.IMPACT);
        if (collisionEvents) collisionEvents.push({ a: owner, b: other, dmgA: dmg, dmgB: 0 });
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Track Boulders (spawned on SURFACE_TYPES.ROCKS at map/race spawn)
// ---------------------------------------------------------------------------

function makeBoulderRand(seed) {
  if (seed == null) return Math.random;
  let state = ((seed >>> 0) ^ 0x517cc1b7) >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Spawn boulders of varying random size wherever SURFACE_TYPES.ROCKS exists on the track.
 * Deterministic when `seed != null` (used by seeded Time Trial / Tournament replays).
 */
/**
 * Integrity cost of hitting a boulder of weight `boulderWeight` at `impactSpeed` (the racer step's
 * own rule; the AI route planner prices boulder fields with it). Heavier boulders and lighter
 * cars hurt more; Impact Armor scales the result.
 */
export function boulderImpactDamage(spec, boulderWeight, impactSpeed) {
  const mCar = clamp(spec?.weightFactor ?? 1.0, 0.65, 1.85);
  const impactMit = 1.0 - clamp(spec?.impactArmor ?? 0, 0, 0.70);
  const baseDamage = clamp(2.5 + impactSpeed * 0.095, 3, 18);
  const weightRatio = clamp(boulderWeight / mCar, 0.35, 2.65);
  return Math.min(42, baseDamage * weightRatio * impactMit);
}

export function spawnTrackBoulders(track, seed = null) {
  if (!track) return [];
  const rand = makeBoulderRand(seed);
  const boulders = [];
  const cell = 22;
  const w = track.width;
  const h = track.height;

  const isNearWallOrOob = (x, y) => {
    const pad = 5;
    const s1 = track.getSurfaceAt(x + pad, y);
    const s2 = track.getSurfaceAt(x - pad, y);
    const s3 = track.getSurfaceAt(x, y + pad);
    const s4 = track.getSurfaceAt(x, y - pad);
    return (
      s1 === SURFACE_TYPES.WALL || s1 === SURFACE_TYPES.OUT_OF_BOUNDS ||
      s2 === SURFACE_TYPES.WALL || s2 === SURFACE_TYPES.OUT_OF_BOUNDS ||
      s3 === SURFACE_TYPES.WALL || s3 === SURFACE_TYPES.OUT_OF_BOUNDS ||
      s4 === SURFACE_TYPES.WALL || s4 === SURFACE_TYPES.OUT_OF_BOUNDS
    );
  };

  let nextId = 0;
  for (let gy = 0; gy < h; gy += cell) {
    for (let gx = 0; gx < w; gx += cell) {
      let x = gx + 3 + rand() * (cell - 6);
      let y = gy + 3 + rand() * (cell - 6);
      if (x >= w - 2 || y >= h - 2) continue;

      if (track.getSurfaceAt(x, y) !== SURFACE_TYPES.ROCKS) {
        const cx = gx + cell * 0.5;
        const cy = gy + cell * 0.5;
        if (cx >= w - 2 || cy >= h - 2) continue;
        if (track.getSurfaceAt(cx, cy) !== SURFACE_TYPES.ROCKS) continue;
        x = cx;
        y = cy;
      }

      if (isNearWallOrOob(x, y)) continue;

      // Random boulder size (0.55 = small rock, 1.0 = medium boulder, 1.55 = massive boulder)
      const size = 0.55 + rand() * 1.0;
      const radius = 2.6 * size;
      const height = 5.5 * size;
      const weightFactor = 0.35 + 1.70 * Math.pow(size, 2.35);

      // Keep boulders spaced apart so they don't overlap and vehicles can weave around them
      let tooClose = false;
      for (let i = 0; i < boulders.length; i++) {
        const other = boulders[i];
        const minSep = other.radius + radius + 8.0;
        const dx = x - other.x;
        const dy = y - other.y;
        if (dx * dx + dy * dy < minSep * minSep) {
          tooClose = true;
          break;
        }
      }
      if (tooClose) continue;

      const groundZ = track.getHeightAt(x, y);
      boulders.push({
        id: nextId++,
        x,
        y,
        z: groundZ,
        groundZ,
        vx: 0,
        vy: 0,
        vz: 0,
        size,
        radius,
        height,
        weightFactor,
        variant: Math.floor(rand() * 4) & 3,
        hit: false,
        stoppedTimer: 0,
        despawned: false,
      });
    }
  }

  return boulders;
}

/**
 * Resolve collisions between vehicles and un-hit boulders.
 * Weight scales with boulder size so impact physics & damage react like hitting a car or wall.
 * Once hit, a boulder is marked `hit = true` and no longer collides with any vehicle.
 */
export function resolveBoulderCollisions(racers, boulders, particles) {
  if (!boulders || boulders.length === 0 || !racers || racers.length === 0) return;
  const racerRadius = 4.75; // Half of 9.5 SUV collision diameter

  for (let i = 0; i < racers.length; i++) {
    const r = racers[i];
    if (r.exploded) continue;

    for (let j = 0; j < boulders.length; j++) {
      const b = boulders[j];
      if (b.hit || b.despawned) continue;

      // Airborne vehicles can jump cleanly over boulders
      if (r.z > b.z + b.height + 1.5) continue;

      const minDist = racerRadius + b.radius;
      const dx = b.x - r.x;
      const dy = b.y - r.y;
      const d2 = dx * dx + dy * dy;
      if (d2 >= minDist * minDist) continue;

      const d = Math.sqrt(d2);
      const nx = d > 0.0001 ? dx / d : Math.cos(r.heading);
      const ny = d > 0.0001 ? dy / d : Math.sin(r.heading);

      // Mark hit immediately so it never collides with vehicles again
      b.hit = true;
      b.stoppedTimer = 0;

      const mCar = clamp(r.spec.weightFactor ?? 1.0, 0.65, 1.85);
      const mBoulder = b.weightFactor;
      const totalM = mCar + mBoulder;
      const carShare = mBoulder / totalM;
      const boulderShare = mCar / totalM;

      // Positional separation weighted by inverse mass
      const overlap = minDist - d;
      r.x -= nx * overlap * carShare;
      r.y -= ny * overlap * carShare;
      b.x += nx * overlap * boulderShare;
      b.y += ny * overlap * boulderShare;

      // Impact velocity along collision normal
      const closingSpeed = Math.max(0, r.vx * nx + r.vy * ny);
      const carSpeed = Math.hypot(r.vx, r.vy);
      const effectiveImpact = Math.max(closingSpeed, carSpeed * 0.35);

      // Vehicle impulse & speed scrub (small boulders jolt cars; huge boulders hit like a wall)
      const carImpulse = closingSpeed * 0.98 * Math.pow(carShare, 1.2) + 8 * carShare;
      r.vx -= nx * carImpulse;
      r.vy -= ny * carImpulse;
      const speedKeep = 1.0 - clamp(carShare * 0.20, 0.03, 0.18);
      r.vx *= speedKeep;
      r.vy *= speedKeep;
      r.speed = Math.hypot(r.vx, r.vy);

      // Punt boulder (lighter boulders get launched further; heavy boulders barely budge; no rolling physics)
      const puntSpeed = (effectiveImpact * 1.15 + 24) * boulderShare;
      b.vx = nx * puntSpeed + r.vx * 0.22 * boulderShare;
      b.vy = ny * puntSpeed + r.vy * 0.22 * boulderShare;
      b.vz = clamp(10 + effectiveImpact * 0.22 * boulderShare, 8, 48);

      // Integrity damage scaled by impact speed, boulder-to-car weight ratio, and Impact Armor
      if (r.collisionDamageCooldown <= 0 && !r.finished) {
        const dmg = boulderImpactDamage(r.spec, mBoulder, effectiveImpact);
        resolveDamage(r, dmg, DAMAGE_CAUSES.BOULDER, DNF_REASONS.IMPACT);
        r.collisionDamageCooldown = 0.22;
        r.rumble = Math.max(r.rumble, Math.min(4.2, 1.8 + dmg * 0.16));
        if (r.integrity < 0) handleIntegrityDepleted(r, particles, DNF_REASONS.IMPACT);
      } else {
        r.rumble = Math.max(r.rumble, clamp(1.8 + carShare * 1.8, 1.8, 3.6));
      }

      // Rock chips, dust, and impact sparks
      if (particles) {
        const mx = r.x + nx * racerRadius;
        const my = r.y + ny * racerRadius;
        const chipCount = Math.min(10, 4 + Math.round(b.size * 3));
        const chipColors = ['#9c9186', '#c2b6a8', '#6e645b', '#d6b084'];
        for (let k = 0; k < chipCount; k++) {
          const ang = Math.atan2(ny, nx) + (Math.random() - 0.5) * 2.2;
          const spd = 18 + Math.random() * (32 + effectiveImpact * 0.35);
          spawnParticle(
            particles,
            mx + (Math.random() - 0.5) * 4,
            my + (Math.random() - 0.5) * 4,
            b.z + 2 + Math.random() * (b.height * 0.6),
            Math.cos(ang) * spd,
            Math.sin(ang) * spd,
            14 + Math.random() * 22,
            2.2 + Math.random() * 2.4,
            chipColors[k % chipColors.length],
            0.32 + Math.random() * 0.24
          );
        }
        if (effectiveImpact > 40 && carShare > 0.35) {
          for (let s = 0; s < 4; s++) {
            spawnParticle(
              particles,
              mx,
              my,
              b.z + 3,
              (Math.random() - 0.5) * 58,
              (Math.random() - 0.5) * 58,
              12 + Math.random() * 12,
              2.2,
              '#ffee66',
              0.24
            );
          }
        }
      }
    }
  }
}

/**
 * Resolve collisions between a racer and permanent immovable scenery inside the track zone
 * (static boulders & trees). Scenery outside the track zone and grass tufts are never in
 * `track.collidableScenery`, so no collision is calculated for them.
 */
export function resolveSceneryCollisions(racer, track, particles = null) {
  const scenery = track && track.collidableScenery;
  if (!scenery || scenery.length === 0 || !racer || racer.exploded) return;

  const racerRadius = 4.75; // Half of 9.5 SUV collision diameter

  for (let i = 0; i < scenery.length; i++) {
    const s = scenery[i];

    // Airborne vehicles can clear obstacles if flying above their height
    if (racer.z > s.groundZ + s.height + 1.5) continue;

    const minDist = racerRadius + s.radius;
    const dx = s.x - racer.x;
    const dy = s.y - racer.y;
    const d2 = dx * dx + dy * dy;
    if (d2 >= minDist * minDist) continue;

    const d = Math.sqrt(d2);
    const nx = d > 0.0001 ? dx / d : Math.cos(racer.heading);
    const ny = d > 0.0001 ? dy / d : Math.sin(racer.heading);

    // Static obstacle is immovable: 100% of positional separation applies to the vehicle
    const overlap = minDist - d;
    racer.x -= nx * overlap;
    racer.y -= ny * overlap;

    // Deflect & damp inward velocity while keeping a little tangential slide
    const closingSpeed = Math.max(0, racer.vx * nx + racer.vy * ny);
    const carSpeed = Math.hypot(racer.vx, racer.vy);
    const effectiveImpact = Math.max(closingSpeed, carSpeed * 0.35);

    const impulse = closingSpeed * 1.32 + 10;
    racer.vx -= nx * impulse;
    racer.vy -= ny * impulse;
    racer.vx *= 0.80;
    racer.vy *= 0.80;
    racer.speed = Math.hypot(racer.vx, racer.vy);

    // Impact damage scaled by impact speed and Impact Armor
    if (racer.collisionDamageCooldown <= 0 && !racer.finished) {
      const impactMit = 1.0 - clamp(racer.spec.impactArmor ?? 0, 0, 0.70);
      const baseDamage = clamp(3.5 + effectiveImpact * 0.11, 4, 22);
      const dmg = Math.min(44, baseDamage * impactMit);
      resolveDamage(racer, dmg, DAMAGE_CAUSES.SCENERY, DNF_REASONS.IMPACT);
      racer.collisionDamageCooldown = 0.24;
      racer.rumble = Math.max(racer.rumble, Math.min(4.2, 1.8 + dmg * 0.16));
      if (racer.integrity < 0) {
        if (handleIntegrityDepleted(racer, particles, DNF_REASONS.IMPACT)) {
          return;
        }
      }
    } else {
      racer.rumble = Math.max(racer.rumble, 3.6);
    }

    // Impact debris particles (rock chips for static boulders, bark & foliage for trees)
    if (particles) {
      const mx = racer.x + nx * racerRadius;
      const my = racer.y + ny * racerRadius;
      const isTree = s.type === SCENERY_TYPES.TREE;
      const chipColors = s.dummyCar
        ? [dummyColorToHex(s.dummyCar.color), '#bfe4ff', '#2a2a30', dummyColorToHex(s.dummyCar.color)]
        : s.flagPole
          ? ['#d8dce2', '#9aa2ac', '#f0c850', '#6e7680']
          : s.lightPost
          ? ['#5a6068', '#3a3f46', '#ffe7a8', '#8a9099']
          : isTree
          ? ['#6b4428', '#3e6e2e', '#62993e', '#472c18']
          : ['#9c9186', '#c2b6a8', '#6e645b', '#d6b084'];
      const chipCount = 7;
      for (let k = 0; k < chipCount; k++) {
        const ang = Math.atan2(-ny, -nx) + (Math.random() - 0.5) * 2.2;
        const spd = 18 + Math.random() * (30 + effectiveImpact * 0.30);
        spawnParticle(
          particles,
          mx + (Math.random() - 0.5) * 4,
          my + (Math.random() - 0.5) * 4,
          s.groundZ + 3 + Math.random() * 6,
          Math.cos(ang) * spd,
          Math.sin(ang) * spd,
          14 + Math.random() * 22,
          2.2 + Math.random() * 2.2,
          chipColors[k % chipColors.length],
          0.32 + Math.random() * 0.24
        );
      }
      if (effectiveImpact > 36) {
        for (let k = 0; k < 4; k++) {
          spawnParticle(
            particles,
            mx,
            my,
            s.groundZ + 3,
            (Math.random() - 0.5) * 58,
            (Math.random() - 0.5) * 58,
            12 + Math.random() * 12,
            2.2,
            '#ffee66',
            0.24
          );
        }
      }
    }
  }
}

/**
 * Step hit boulders: simple ballistic hop + sliding ground friction (no rolling),
 * then despawn 1.0 second after coming to a stop.
 */
export function stepBoulders(boulders, track, dt, particles = null) {
  if (!boulders || boulders.length === 0 || !track) return;
  const GRAVITY = 135;

  for (let i = 0; i < boulders.length; i++) {
    const b = boulders[i];
    if (!b.hit || b.despawned) continue;

    // Horizontal motion with simple map-bound & wall check
    const nextX = b.x + b.vx * dt;
    const nextY = b.y + b.vy * dt;
    if (nextX < 2 || nextY < 2 || nextX >= track.width - 2 || nextY >= track.height - 2) {
      b.vx = 0;
      b.vy = 0;
    } else {
      const nextSurf = track.getSurfaceAt(nextX, nextY);
      if (
        (nextSurf === SURFACE_TYPES.WALL && b.z < track.getHeightAt(nextX, nextY) - 0.5) ||
        (track.getStructureCollision && track.getStructureCollision(nextX, nextY, b.z, b.radius || 0))
      ) {
        b.vx *= -0.3;
        b.vy *= -0.3;
      } else {
        b.x = nextX;
        b.y = nextY;
      }
    }

    const groundZ = track.getHeightAt(b.x, b.y);
    b.groundZ = groundZ;

    const isAirborne = b.z > groundZ + 0.05 || b.vz > 0;
    if (isAirborne) {
      b.vz -= GRAVITY * dt;
      b.z += b.vz * dt;
      if (b.z <= groundZ) {
        b.z = groundZ;
        if (b.vz < -24) {
          b.vz = -b.vz * 0.20;
          if (particles) {
            for (let k = 0; k < 3; k++) {
              const ang = (k / 3) * Math.PI * 2 + Math.random();
              spawnParticle(
                particles,
                b.x + Math.cos(ang) * b.radius * 0.6,
                b.y + Math.sin(ang) * b.radius * 0.6,
                b.z + 1,
                Math.cos(ang) * 16,
                Math.sin(ang) * 16,
                6 + Math.random() * 6,
                2.8,
                '#c2b6a8',
                0.28
              );
            }
          }
        } else {
          b.vz = 0;
        }
      }
      const airDrag = Math.exp(-0.35 * dt);
      b.vx *= airDrag;
      b.vy *= airDrag;
    } else {
      b.z = groundZ;
      b.vz = 0;
      // Ground sliding friction (no rolling physics)
      const damp = Math.exp(-3.8 * dt);
      b.vx *= damp;
      b.vy *= damp;
      const spd = Math.hypot(b.vx, b.vy);
      const linearDecel = 26 * dt;
      if (spd <= linearDecel) {
        b.vx = 0;
        b.vy = 0;
      } else {
        const s = (spd - linearDecel) / spd;
        b.vx *= s;
        b.vy *= s;
      }
    }

    const horizSpd = Math.hypot(b.vx, b.vy);
    const isStopped = b.z <= b.groundZ + 0.05 && Math.abs(b.vz) < 0.5 && horizSpd < 1.5;
    if (isStopped) {
      b.vx = 0;
      b.vy = 0;
      b.vz = 0;
      b.stoppedTimer += dt;
      if (b.stoppedTimer >= 1.0) {
        b.despawned = true;
      }
    } else {
      b.stoppedTimer = 0;
    }
  }
}
