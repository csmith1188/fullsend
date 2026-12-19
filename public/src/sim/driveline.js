// Engine, gearbox and drive-force helpers.
// Isomorphic: shared by browser, server and tools. No DOM access.

import {
  FIRST_GEAR_RATIO, TORQUE_FLAT_SCALE, WHEEL_TORQUE_REF_SPEED, POWER_INFLUENCE_LOW, POWER_INFLUENCE_HIGH,
  TORQUE_INFLUENCE_LOW, TORQUE_INFLUENCE_HIGH, MIN_DRIVE_OUTPUT, ROLL_RESIST, GRADE_RESIST, ROUGH_RESIST,
  AERO_RESIST_COEFF, TORQUE_ACCEL_SCALE, POWER_SPEED_COEFF, WEIGHT_SPEED_EXP, OVERWEIGHT_SPEED_PENALTY,
} from './constants.js';

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

export function enginePowerFromDelta(dPower) {
  return Math.max(0.45, 1 + (dPower ?? 0) * 0.55);
}

export function torqueFlatFromDelta(dTorque) {
  return (dTorque ?? 0) * TORQUE_FLAT_SCALE;
}

/**
 * Speed-dependent wheel torque: both Power and Torque benefit from gearing,
 * with Torque dominating low-speed pulling and Power dominating high-speed acceleration.
 */
export function wheelTorque(enginePower, torqueFlat, gearRatio, forwardSpeed = 0) {
  const speedProgress = clamp(Math.max(0, forwardSpeed || 0) / WHEEL_TORQUE_REF_SPEED, 0, 1);
  const powerInfluence = POWER_INFLUENCE_LOW + (POWER_INFLUENCE_HIGH - POWER_INFLUENCE_LOW) * speedProgress;
  const torqueInfluence = TORQUE_INFLUENCE_LOW + (TORQUE_INFLUENCE_HIGH - TORQUE_INFLUENCE_LOW) * speedProgress;
  const driveOutput = Math.max(
    MIN_DRIVE_OUTPUT,
    1 + ((enginePower ?? 1) - 1) * powerInfluence + (torqueFlat ?? 0) * torqueInfluence
  );
  return gearRatio * driveOutput;
}

/** Race mass. Overweight builds fold into the same resistance the torque has to beat. */
export function effectiveMass(weightFactor, overweightRatio = 0) {
  const weight = clamp(weightFactor ?? 1, 0.65, 1.85);
  const overweight = Math.max(0, overweightRatio ?? 0);
  return clamp(weight * (1 + overweight * 0.5), 0.65, 2.4);
}

/** Rolling, grade, dirt-mound (mass-scaled) and aerodynamic (speed^2) resistance. */
export function driveResistance({ weight, slope = 0, roughness = 0, onDirt = false, forwardSpeed = 0 } = {}) {
  const mass = Math.max(0.65, weight ?? 1);
  const roll = ROLL_RESIST * mass;
  const grade = Math.max(0, slope || 0) * GRADE_RESIST * mass;
  const rough = onDirt ? Math.max(0, (roughness || 0) - 0.12) * ROUGH_RESIST * mass : 0;
  const speedNorm = Math.max(0, forwardSpeed || 0) / WHEEL_TORQUE_REF_SPEED;
  const aero = AERO_RESIST_COEFF * speedNorm * speedNorm;
  return roll + grade + rough + aero;
}

/** Net torque divided by mass, in world units/s^2. */
export function torqueAccel(deliveredTorque, resistance, weight, scale = TORQUE_ACCEL_SCALE) {
  const mass = Math.max(0.65, weight ?? 1);
  return Math.max(0, (deliveredTorque ?? 0) - (resistance ?? 0)) / mass * scale;
}

/** Wheel torque per unit mass. Dirt mounds and climb limits read this. */
export function drivePush(enginePower, torqueFlat, gearRatio, weightFactor, overweightRatio = 0, forwardSpeed = 0) {
  const mass = effectiveMass(weightFactor, overweightRatio);
  return wheelTorque(enginePower, torqueFlat, gearRatio, forwardSpeed) / mass;
}

export function resistancePush(enginePower, torqueFlat, gearRatio, weightFactor, overweightRatio = 0, forwardSpeed = 0) {
  return drivePush(enginePower, torqueFlat, gearRatio, weightFactor, overweightRatio, forwardSpeed);
}

/** Rated asphalt speed in 4th gear from Power delta and weight (Torque affects acceleration/pull, not rated cap). */
export function ratedTopSpeed(baseTop, powerDelta, weightFactor, overweightRatio = 0) {
  const powerScale = Math.max(0.55, 1 + (powerDelta ?? 0) * POWER_SPEED_COEFF);
  const weight = clamp(weightFactor ?? 1, 0.65, 1.85);
  const overweight = Math.min(0.55, Math.max(0, overweightRatio ?? 0));
  return baseTop
    * powerScale
    * Math.pow(weight, -WEIGHT_SPEED_EXP)
    * (1 - overweight * OVERWEIGHT_SPEED_PENALTY);
}

/** 1st-gear launch accel on flat pavement (0 MPH), for the garage readout. */
export function launchAccel(enginePower, torqueFlat, weightFactor, overweightRatio = 0, firstGearRatio = FIRST_GEAR_RATIO) {
  const mass = effectiveMass(weightFactor, overweightRatio);
  const delivered = wheelTorque(enginePower, torqueFlat, firstGearRatio, 0);
  return torqueAccel(delivered, ROLL_RESIST * mass, mass);
}

// ---------------------------------------------------------------------------
// Physics v5 driveline.
// ---------------------------------------------------------------------------

import {
  GRAVITY, RATED_REF_SPEED, NEUTRAL_POWER, C_ROLL_PAVEMENT, K_AERO, NEUTRAL_FIRST_GEAR_FORCE,
  TORQUE_HIGH_RATIO, TORQUE_BLEND_LOW_RPM, TORQUE_BLEND_HIGH_RPM, LUG_RPM, LUG_FLOOR,
  OVER_REV_FALLOFF, MIN_DRIVE_SPEED, MIN_GEAR_SPEED_RANGE, POWER_STAT_GAIN, TORQUE_STAT_GAIN,
  TORQUE_STAT_FLOOR, MASS_MIN, MASS_MAX, DRIVEN_AXLE_SHARE, GUARD_MAX_SPEED, GUARD_MAX_VZ,
  TORQUE_HIGH_STAT_GAIN, TORQUE_HIGH_FLOOR,
} from './constants.js';

/** Race mass from build weight in lb (1.0 = 4,600 lb). */
export function massFromWeight(weightLb) {
  const lb = Number.isFinite(weightLb) && weightLb > 0 ? weightLb : 4600;
  return clamp(lb / 4600, MASS_MIN, MASS_MAX);
}

export function powerFromDelta(dPower, gain = POWER_STAT_GAIN) {
  return NEUTRAL_POWER * Math.exp(gain * (dPower ?? 0));
}

export function aeroForce(cda, speed) {
  return K_AERO * (cda ?? 1) * speed * Math.abs(speed);
}

/** Speed where wheel power meets rolling + aero resistance on flat ground. Deterministic bisection. */
export function solveRatedSpeed({ power, mass, cda = 1, cRoll = C_ROLL_PAVEMENT }) {
  let lo = 1;
  let hi = 4000;
  for (let i = 0; i < 64; i++) {
    const v = (lo + hi) / 2;
    if (power / v > cRoll * mass + K_AERO * cda * v * v) lo = v;
    else hi = v;
  }
  return (lo + hi) / 2;
}

const NEUTRAL_RATED = solveRatedSpeed({ power: NEUTRAL_POWER, mass: 1, cda: 1 });
/** Neutral low-rpm torque, as a multiple of the force needed at rated speed. */
export const TORQUE_LOW_NEUTRAL_RATIO = NEUTRAL_FIRST_GEAR_FORCE / (FIRST_GEAR_RATIO * (NEUTRAL_POWER / NEUTRAL_RATED));

/**
 * Everything the force model needs from a build. Gear ranges scale with rated speed (a faster
 * build is geared longer), so wheel torque per gear scales with P / ratedSpeed.
 */
export function drivelineSpec({
  dPower = 0, dTorque = 0, mass = 1, cda = 1, powerScale = 1, torqueScale = 1, tuning = null,
  torqueLowScale = 1, torqueHighScale = 1, cRoll = C_ROLL_PAVEMENT, firstGearRatio = FIRST_GEAR_RATIO,
}) {
  // `tuning` overrides the fitted stat mapping. tools/physics-lab/fit.mjs only.
  const powerGain = tuning?.powerStatGain ?? POWER_STAT_GAIN;
  const torqueGain = tuning?.torqueStatGain ?? TORQUE_STAT_GAIN;
  const highRatio = tuning?.torqueHighRatio ?? TORQUE_HIGH_RATIO;
  const highGain = tuning?.torqueHighStatGain ?? TORQUE_HIGH_STAT_GAIN;
  const lowRatio = tuning?.firstGearForce != null
    ? tuning.firstGearForce / (FIRST_GEAR_RATIO * (NEUTRAL_POWER / NEUTRAL_RATED))
    : TORQUE_LOW_NEUTRAL_RATIO;
  const P = powerFromDelta(dPower, powerGain) * powerScale;
  const ratedSpeed = solveRatedSpeed({ power: P, mass, cda, cRoll });
  const forceAtRated = P / ratedSpeed;
  const torqueStat = Math.max(TORQUE_STAT_FLOOR, 1 + torqueGain * dTorque);
  const T = lowRatio * torqueStat * forceAtRated * torqueScale * torqueLowScale;
  const Thigh = Math.max(TORQUE_HIGH_FLOOR, highRatio * (1 + highGain * dTorque)) * forceAtRated * torqueScale * torqueHighScale;
  const launch = Math.max(0, firstGearRatio * T - cRoll * mass) / mass;
  return { P, T, Thigh, mass, cda, ratedSpeed, launchAccel: launch };
}

/** Engine speed as a fraction of the current gear's range (1 = redline). */
export function gearRpm(speed, ratedSpeed, maxSpeedFrac) {
  return Math.max(0, speed) / Math.max(MIN_GEAR_SPEED_RANGE, (ratedSpeed || RATED_REF_SPEED) * maxSpeedFrac);
}

function torqueBlend(rpm) {
  return clamp((rpm - TORQUE_BLEND_LOW_RPM) / (TORQUE_BLEND_HIGH_RPM - TORQUE_BLEND_LOW_RPM), 0, 1);
}

export function powerCurve(rpm) {
  return rpm <= 1 ? 1 : Math.max(0, 1 - OVER_REV_FALLOFF * (rpm - 1));
}

/**
 * Wheel force the engine can deliver through one gear at `speed` (>= 0), before traction:
 * min(torque * ratio * curve(rpm), P * curve(rpm) / v).
 */
export function engineDriveForce({ P, T, Thigh }, gearRatio, rpm, speed, { gear = 1, powerMult = 1 } = {}) {
  const tLow = T * powerMult;
  const tHigh = Math.max(tLow, Thigh * powerMult);
  let torque = gearRatio * (tLow + (tHigh - tLow) * torqueBlend(rpm));
  if (gear >= 2 && rpm < LUG_RPM) torque *= LUG_FLOOR + (1 - LUG_FLOOR) * (rpm / LUG_RPM);
  const power = (P * powerMult * powerCurve(rpm)) / Math.max(Math.abs(speed), MIN_DRIVE_SPEED);
  return Math.max(0, Math.min(torque, power));
}

/** Most force the driven tyres can put down. */
export function tractionLimit(mass, peakGrip, driveMode, normalScale = 1) {
  const share = DRIVEN_AXLE_SHARE[driveMode] ?? DRIVEN_AXLE_SHARE.AWD;
  return peakGrip * GRAVITY * mass * share * normalScale;
}

/** Along-slope and normal components of gravity for a rise/run slope. */
export function slopeSin(slope) {
  return slope / Math.sqrt(1 + slope * slope);
}

export function slopeCos(slope) {
  return 1 / Math.sqrt(1 + slope * slope);
}

/**
 * Integrate one tick of longitudinal motion. `propulsive` (drive + gravity) is signed;
 * `resist` (rolling, aero, brakes, terrain) is a magnitude that opposes motion. Resistance can
 * bring the car to rest and hold it there, but never pushes it backwards.
 */
export function stepLongitudinal(speed, propulsive, resist, mass, dt) {
  const m = Math.max(MASS_MIN, mass);
  const v = speed + (propulsive / m) * dt;
  const stop = (Math.max(0, resist) / m) * dt;
  if (Math.abs(v) <= stop) return 0;
  return v > 0 ? v - stop : v + stop;
}

/** Trip counter for the outlier guard. Not simulation state: tools read and reset it. */
export const physicsGuard = { trips: 0, last: null };

/** Returns a factor <= 1 that brings speed and vz inside the guard, counting any trip. */
export function guardSpeedScale(speed, reason = 'speed') {
  if (!Number.isFinite(speed)) {
    physicsGuard.trips += 1;
    physicsGuard.last = `${reason}:nonfinite`;
    return 0;
  }
  const limit = reason === 'vz' ? GUARD_MAX_VZ : GUARD_MAX_SPEED;
  if (Math.abs(speed) <= limit) return 1;
  physicsGuard.trips += 1;
  physicsGuard.last = `${reason}:${Math.round(speed)}`;
  return limit / Math.abs(speed);
}

const derivedDriveline = new WeakMap();

/**
 * P, T and Thigh for a spec. Build specs carry them; a bare preset (no P) is solved so that its
 * own topSpeed is the equilibrium, which keeps legacy presets at their listed pace.
 */
export function drivelineFromSpec(spec) {
  if (Number.isFinite(spec.P) && Number.isFinite(spec.T) && Number.isFinite(spec.Thigh)) return spec;
  let out = derivedDriveline.get(spec);
  if (!out) {
    const mass = clamp(spec.mass ?? spec.weightFactor ?? 1, MASS_MIN, MASS_MAX);
    const cda = spec.cda ?? 1;
    const v = Math.max(MIN_GEAR_SPEED_RANGE, spec.topSpeed || RATED_REF_SPEED);
    const P = v * (C_ROLL_PAVEMENT * mass + K_AERO * cda * v * v);
    const dTorque = (spec.torqueFlat ?? 0) / 0.40;
    const torqueStat = Math.max(TORQUE_STAT_FLOOR, 1 + TORQUE_STAT_GAIN * dTorque);
    const Thigh = Math.max(TORQUE_HIGH_FLOOR, TORQUE_HIGH_RATIO * (1 + TORQUE_HIGH_STAT_GAIN * dTorque)) * (P / v);
    out = { P, T: TORQUE_LOW_NEUTRAL_RATIO * torqueStat * (P / v), Thigh, mass, cda };
    derivedDriveline.set(spec, out);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Physics v5, Phase 3: engine braking and the service brake.
// ---------------------------------------------------------------------------

import {
  ENGINE_BRAKE_FIRST_GEAR, OVER_REV_DRAG, FRONT_SERVICE_BRAKE_SCALE, BRAKE_WEIGHT_MIN, BRAKE_WEIGHT_MAX,
  FRONT_BRAKE_AXLE_SHARE,
} from './constants.js';

const ENGINE_BRAKE_RATIO = ENGINE_BRAKE_FIRST_GEAR / (NEUTRAL_POWER / NEUTRAL_RATED);

/**
 * Engine braking force (>= 0) through an engaged gear: E * ratio * rpm * (1 - throttle), plus over-rev
 * drag past redline whatever the throttle. Like drive torque it scales with P / ratedSpeed (gearing).
 * Zero when the clutch is open, the driveline is broken, or the car is airborne (callers decide).
 */
export function engineBrakeForce(driveline, ratedSpeed, gearRatio, rpm, throttle = 0, scale = 1) {
  const forceAtRated = driveline.P / Math.max(1, ratedSpeed || RATED_REF_SPEED);
  const base = ENGINE_BRAKE_RATIO * forceAtRated * (gearRatio / FIRST_GEAR_RATIO) * scale;
  const r = Math.max(0, rpm);
  const off = 1 - clamp(throttle, 0, 1);
  return base * (Math.min(r, 1) * off + Math.max(0, r - 1) * OVER_REV_DRAG);
}

/** Brake weight factor on the legacy curve (so a brake part keeps its catalog meaning). */
export function brakeWeightFactor(mass) {
  return clamp(mass ?? 1, BRAKE_WEIGHT_MIN, BRAKE_WEIGHT_MAX);
}

/**
 * Service (front) brake deceleration in wu/s^2 at full pedal, before the brake input. `base` is
 * the surface- and build-scaled brake power; the legacy speed taper and slide relief stay.
 * FRONT_SERVICE_BRAKE_SCALE is applied here and nowhere else.
 */
export function serviceBrakeAccel(base, frontBrakeFactor, speed, { latSpeed = 0, driftActive = false } = {}) {
  const power = base * frontBrakeFactor;
  if (speed > 12.5) {
    const taper = 0.65 + 0.35 * clamp(speed / 110, 0, 1);
    const relief = (!driftActive && Math.abs(latSpeed) > 12)
      ? 1.0 - clamp((Math.abs(latSpeed) - 12) / 50, 0, 1) * 0.38
      : 1.0;
    return power * 0.62 * taper * relief * FRONT_SERVICE_BRAKE_SCALE;
  }
  return power * 0.55 * FRONT_SERVICE_BRAKE_SCALE;
}

/** Most braking force the front tyres can take. */
export function frontBrakeGripLimit(mass, peakGrip, normalScale = 1) {
  return peakGrip * GRAVITY * mass * FRONT_BRAKE_AXLE_SHARE * normalScale;
}

/** Most braking force the rear tyres can take (handbrake parking hold). */
export function rearBrakeGripLimit(mass, peakGrip, normalScale = 1) {
  return peakGrip * GRAVITY * mass * (1 - FRONT_BRAKE_AXLE_SHARE) * normalScale;
}

// ---------------------------------------------------------------------------
// Physics v5, Phase 7: per-build gearing from the mechanical profile.
// ---------------------------------------------------------------------------

import { BASE_GEAR_RATIOS } from './constants.js';

const gearTableCache = new Map();

/**
 * Gear table for a spec: the base ratios scaled by final drive (all gears), low range (1st) and the
 * top-gear ratio (the highest gear the box has). A taller ratio reaches further per gear and pulls
 * less; a shorter one pulls harder and revs out sooner. Specs without a profile get the base table.
 */
export function gearTable(spec) {
  const fd = Number.isFinite(spec?.mechFinalDrive) ? spec.mechFinalDrive : 1;
  const lr = Number.isFinite(spec?.mechLowRange) ? spec.mechLowRange : 1;
  const tg = Number.isFinite(spec?.mechTopGear) ? spec.mechTopGear : 1;
  const top = clamp(Math.round(spec?.maxGears ?? BASE_GEAR_RATIOS.length), 1, BASE_GEAR_RATIOS.length);
  if (fd === 1 && lr === 1 && tg === 1) return BASE_GEAR_RATIOS;
  const key = `${fd}|${lr}|${tg}|${top}`;
  let table = gearTableCache.get(key);
  if (!table) {
    table = Object.freeze(BASE_GEAR_RATIOS.map((g) => {
      const scale = fd * (g.gear === 1 ? lr : 1) * (g.gear === top && top > 1 ? tg : 1);
      return Object.freeze({ gear: g.gear, maxSpeedFrac: g.maxSpeedFrac / scale, torqueMult: g.torqueMult * scale });
    }));
    gearTableCache.set(key, table);
  }
  return table;
}

/** One gear's entry (1-based gear number, clamped to the table). */
export function gearEntry(spec, gear) {
  const table = gearTable(spec);
  return table[clamp(gear - 1, 0, table.length - 1)];
}

/**
 * Highest flat-pavement speed any of the build's gears can hold (drive >= rolling + aero). Equal to
 * the rated speed when a gear tops out above it; lower when short gearing revs out first.
 */
export function gearedTopSpeed(spec, { cRoll = C_ROLL_PAVEMENT * (spec?.mechRollResist ?? 1) } = {}) {
  const driveline = drivelineFromSpec(spec);
  const mass = clamp(driveline.mass ?? spec.mass ?? 1, MASS_MIN, MASS_MAX);
  const cda = driveline.cda ?? spec.cda ?? 1;
  const rated = spec.topSpeed || RATED_REF_SPEED;
  const table = gearTable(spec);
  const top = clamp(Math.round(spec.maxGears ?? table.length), 1, table.length);
  const net = (g, v) => {
    const rpm = gearRpm(v, rated, g.maxSpeedFrac);
    return engineDriveForce(driveline, g.torqueMult, rpm, v, { gear: g.gear }) - cRoll * mass - K_AERO * cda * v * v;
  };
  let best = 0;
  for (let i = 0; i < top; i++) {
    const g = table[i];
    // Drive is zero past 1 + 1/OVER_REV_FALLOFF of the gear's range; scan down to the last v that holds.
    let v = Math.ceil(Math.max(MIN_GEAR_SPEED_RANGE, rated * g.maxSpeedFrac) * (1 + 1 / OVER_REV_FALLOFF)) + 1;
    while (v > best && net(g, v) < 0) v -= 1;
    if (v <= best) continue;
    let lo = v;
    let hi = v + 1;
    for (let k = 0; k < 24; k++) {
      const m = (lo + hi) / 2;
      if (net(g, m) >= 0) lo = m;
      else hi = m;
    }
    best = Math.max(best, lo);
  }
  return best;
}
