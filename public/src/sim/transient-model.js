// Transient model: how a build moves over the next second or two under given controls (isomorphic
// rule module, in the compat hash).
//
// route-model.js answers steady questions (held speed, full-lock yaw, corner caps on grip). A slide
// is not steady: the handbrake turns the nose faster than grip can turn the path, the slip that
// opens then pulls the path round, and speed is lost on the way. This is the racer step
// (stepRacerPhysics in physics.js) reduced to what decides that: yaw, the carve of velocity onto the
// new heading, the handbrake's tail kick, slip recovery and the speed it gives back, the gearbox and
// the signed sum of longitudinal forces. It reads the same constants, material, tyre and driveline
// functions; it never touches a racer, a track, an RNG or an event, so a planner can run it freely.
//
// Left out (callers keep away from them, or price them themselves): flight, walls, faces and
// contact, trailers, part hooks, water depth, broken-tyre pull.
//
// tools/test-ai-behavior.mjs compares it with the real step for every benchmark build.

import { SURFACE_PHYSICS } from '../config.js';
import { SURFACE_TYPES } from '../track-data.js';
import {
  GRAVITY, LIFT_FACTOR_MAX, RATED_REF_SPEED, MASS_MIN, MASS_MAX, LOCKED_CENTER_BIND, BIND_SCRUB,
  AUTO_SHIFT_COOLDOWN, AUTO_SHIFT_CUT,
} from './constants.js';
import {
  drivelineFromSpec, gearTable, gearRpm, engineDriveForce, engineBrakeForce, tractionLimit, slopeSin, slopeCos,
  aeroForce, brakeWeightFactor, serviceBrakeAccel, frontBrakeGripLimit,
} from './driveline.js';
import { climbTraction, materialFor, terrainDragCoeff } from './materials.js';
import { cvars } from './cvars.js';
import { mechGripFor, mechOf, tireLateralScale, MECH_GRIP_GROUP } from './mech-profile.js';
import { longitudinalUsage, lateralGripScale, lateralTractionScale, yawSpeedRamp } from './tire-model.js';
import {
  effectiveHandlingFor, handlingSurfaceKind, WET_PAVEMENT_GRIP_MULT, WET_PAVEMENT_BRAKE_MULT,
  BOOST_POWER_MULT, DRIFT_BOOST_POWER_MULT, MANUAL_BOOST_WEAR_RATE, computeDriftWearRate, LOW_INTEGRITY_ACTION_FLOOR,
} from '../physics.js';
import { surfacePace } from './route-model.js';

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

/** Seconds per step the planner integrates at (two racer ticks). */
export const TRANSIENT_DT = 1 / 30;

const PAVED = new Set([SURFACE_TYPES.PAVEMENT, SURFACE_TYPES.START_FINISH, SURFACE_TYPES.BOOST, SURFACE_TYPES.PIT_STRIP]);
const LOOSE_BRAKE = new Set([SURFACE_TYPES.DIRT, SURFACE_TYPES.ROCKS, SURFACE_TYPES.OFFROAD]);
const SOFT = new Set([SURFACE_TYPES.MUD, SURFACE_TYPES.WATER, SURFACE_TYPES.ICE]);

/** The racer step's per-drivetrain drift values: yaw, tail kick, yaw instability, grip, exit bonus, wear. */
export const DRIFT_BY_DRIVE = Object.freeze({
  RWD: Object.freeze({ yaw: 1.75, kick: 1.08, instability: 1.0, grip: 0.24, exit: 0.10, wear: 1 }),
  AWD: Object.freeze({ yaw: 1.58, kick: 0.72, instability: 0.60, grip: 0.34, exit: 0.08, wear: 1 }),
  '4WD': Object.freeze({ yaw: 1.38, kick: 0.55, instability: 0.55, grip: 0.45, exit: 0.05, wear: 1 }),
  FWD: Object.freeze({ yaw: 1.28, kick: 0.45, instability: 0.25, grip: 0.56, exit: 0.05, wear: 0.45 }),
});

/** Drive the racer is in right now (Selectable 4WD as it is engaged, not as the surface suggests). */
export function activeDriveOf(racer) {
  const mode = racer.spec?.drivetrainMode || racer.drivetrainMode || 'AWD';
  if (mode === 'SELECT_4WD') return racer.fourWdEngaged ? '4WD' : 'RWD';
  return mode;
}

const groundMemo = new WeakMap();

/**
 * Everything the step needs of a build on a surface in a drive mode, worked out once per spec
 * (a broken part gives the racer a new spec object, so stale values are never read).
 */
export function groundProfile(spec, surface, drive, isRain = false) {
  let memo = groundMemo.get(spec);
  if (!memo) { memo = new Map(); groundMemo.set(spec, memo); }
  const key = `${surface}|${drive}|${isRain ? 1 : 0}`;
  const hit = memo.get(key);
  if (hit) return hit;
  const cfg = SURFACE_PHYSICS[surface] || SURFACE_PHYSICS.OFFROAD;
  const lift = clamp(spec.liftFactor ?? 0.5, 0, LIFT_FACTOR_MAX);
  const paved = PAVED.has(surface);
  const wet = paved && isRain;
  const effH = effectiveHandlingFor(spec, handlingSurfaceKind(surface, { isRain }), lift);
  const quality = clamp((effH - 0.55) / 0.95, 0, 1);
  const driveline = drivelineFromSpec(spec);
  const mass = clamp(driveline.mass ?? spec.mass ?? spec.weightFactor ?? 1, MASS_MIN, MASS_MAX);
  const material = materialFor(surface);
  const front = clamp(spec.frontBrakeFactor ?? 1, 0.65, 1.35);
  const rear = clamp(spec.rearBrakeFactor ?? 1, 0.65, 1.35);
  const lateralGrip = cfg.lateralGrip * (wet ? WET_PAVEMENT_GRIP_MULT : 1) * tireLateralScale(spec, surface, wet);
  const carveScale = clamp(lateralGrip / 7.4, 0.15, 1);
  const df = DRIFT_BY_DRIVE[drive] || DRIFT_BY_DRIVE.AWD;
  const paveBind4 = drive === '4WD' && paved;
  const grass = surface === SURFACE_TYPES.GRASS;

  let brakeSurf = cfg.accelMult;
  if (LOOSE_BRAKE.has(surface) || SOFT.has(surface)) {
    brakeSurf *= drive === '4WD' ? 1.16 : drive === 'AWD' ? 1.08 : drive === 'FWD' ? 0.93 : (surface === SURFACE_TYPES.DIRT ? 0.93 : 0.88);
  } else if (grass) {
    brakeSurf *= drive === 'AWD' || drive === '4WD' ? 1.08 : drive === 'FWD' ? 0.95 : 0.88;
  }
  if (LOOSE_BRAKE.has(surface)) brakeSurf = clamp(brakeSurf * (1 + (lift - 0.5) * 0.85), 0.58, 1.48);
  const weightBrake = Math.pow(1 / brakeWeightFactor(mass), 1.15) / Math.max(1, Math.sqrt(spec.weightWearMult ?? 1));
  const handlingBrake = clamp(0.75 + (effH / (spec.yawResponse ?? 1)) * 0.25, 0.75, 1.15);
  const gears = gearTable(spec);

  const out = {
    spec, surface, drive, driveline, mass, gears, lift, front, rear, quality, df,
    topGear: clamp(Math.round(spec.maxGears ?? 4), 1, gears.length),
    rated: spec.topSpeed || RATED_REF_SPEED,
    cda: driveline.cda ?? spec.cda ?? 1,
    // Yaw at full lock before the speed terms, and the speed penalty of the racer step.
    turnBase: (spec.handling ?? 0) * (effH / Math.max(0.4, spec.handlingFactor ?? 1))
      * (drive === 'RWD' ? 1.04 : paveBind4 ? 0.90 : 1) * (cfg.steerMult ?? 1),
    penalty: (1.65 / Math.pow(clamp(effH, 0.45, 1.65), 1.15)) * (paveBind4 ? 1.26 : 1),
    penaltyThrottle: drive === 'FWD' ? 1.24 : 1,
    grassUndersteer: grass ? (drive === 'FWD' ? 0.29 : 0.58) : 0,
    yawRamp: mechOf(spec, 'yawRamp'),
    driftYaw: df.yaw * (0.88 + 0.14 * rear),
    carveGrip: clamp((0.14 + quality * 0.52) * carveScale, 0, 0.78),
    carveDrift: clamp((0.10 + quality * 0.50) * carveScale, 0, 0.78),
    instability: (0.36 + Math.max(0, 1.15 - clamp(effH, 0.45, 1.4)) * 0.55) * df.instability / clamp(rear, 0.80, 1.25),
    oversteer: drive !== 'FWD' && effH < 0.85 ? (0.85 - effH) * 0.9 * (drive === 'RWD' ? 1 : 0.55) : 0,
    // Slip recovery (per second) before the speed drop, and that drop's rate.
    slipGrip: lateralGrip * clamp(effH, 0.45, 1.65)
      * (surface === SURFACE_TYPES.DIRT || surface === SURFACE_TYPES.ROCKS ? (spec.offroadGrip ?? 1) : 1),
    slipDrop: 2.05 / clamp(effH, 0.45, 1.5),
    centreGrip: wet ? 2.6 : 3.2,
    retention: 0.28 + quality * 0.62,
    exitBonus: df.exit * clamp(rear, 0.80, 1.25),
    brakeRetention: clamp(0.35 + 0.32 * front, 0.45, 0.78),
    // Longitudinal.
    peak: material.grip * mechGripFor(spec, surface, wet),
    downforce: mechOf(spec, 'downforce') / mass,
    roll: material.c0 * mechOf(spec, 'rollResist'),
    material,
    c0: material.c0,
    bind: MECH_GRIP_GROUP[surface] === 'gripPaved' ? mechOf(spec, 'bind') + (drive === '4WD' ? LOCKED_CENTER_BIND : 0) : 0,
    brakeBase: (spec.baseAccel ?? 159.375) * brakeSurf * weightBrake * handlingBrake * (wet ? WET_PAVEMENT_BRAKE_MULT : 1),
    grass,
    engineBrake: mechOf(spec, 'engineBrake'),
    shiftCooldown: AUTO_SHIFT_COOLDOWN * mechOf(spec, 'shiftTime'),
    shiftCut: AUTO_SHIFT_CUT * mechOf(spec, 'shiftTime'),
    // Part failures the live controls answer to as well.
    frontBroken: Boolean(spec.frontBrakesBroken),
    rearBroken: Boolean(spec.rearBrakesBroken),
    steerBroken: Boolean(spec.steeringBroken),
    noPower: Boolean(spec.noPowerOutput),
    wearArmor: clamp(spec.wearArmor ?? 0, 0, 0.70),
    // Terrain drag by roughness step (surfacePace of the racer step), filled on demand.
    drag: [],
  };
  memo.set(key, out);
  return out;
}

const ROUGH_STEP = 0.05;

function terrainDragOf(g, roughness) {
  const i = Math.round(clamp(roughness, 0, 1.6) / ROUGH_STEP);
  let d = g.drag[i];
  if (d === undefined) {
    d = terrainDragCoeff(surfacePace(g.spec, g.surface, { liftFactor: g.lift, roughness: i * ROUGH_STEP }), g.c0);
    g.drag[i] = d;
  }
  return d;
}

/** A plain copy of what the model moves: nothing in it refers back to the racer. */
export function transientState(racer) {
  return {
    x: racer.x, y: racer.y, heading: racer.heading, vx: racer.vx || 0, vy: racer.vy || 0,
    speed: Math.hypot(racer.vx || 0, racer.vy || 0),
    gear: Math.max(1, racer.gear || 1), rpm: racer.rpm || 0.12, shiftCooldown: racer.shiftCooldown || 0,
    lostGear: racer.lostGear ?? null,
    boostTimer: racer.boostTimer || 0,
    exitTimer: racer.driftExitTimer || 0,
    wasDrifting: Boolean(racer.wasDrifting),
    stuckSteer: racer.stuckSteer || 0,
    slope: racer.prevFwdSlope || 0,
    left: Number.isFinite(racer.integrity) ? racer.integrity : 100, // integrity left
    wear: 0,        // drift and boost wear spent so far (integrity)
    slip: 0,        // lateral speed after the last step
    fwd: 0,         // forward speed after the last step
    drifting: false,
    boosting: false,
  };
}

/** Copies one model state onto another (rollouts reuse their scratch states). */
export function copyTransient(to, from) {
  for (const k in from) to[k] = from[k];
  return to;
}

/**
 * Advance `s` by `dt` under `input` ({ throttle, brake, steer, drift, boost }) on ground `g`
 * (groundProfile) with forward grade `slope`, cross slope `cross` and roughness `rough`. The terms
 * and their order are the racer step's.
 */
export function stepTransient(s, input, g, dt, slope = 0, cross = 0, rough = 0) {
  const canAct = s.left > LOW_INTEGRITY_ACTION_FLOOR;
  const drifting = Boolean(input.drift) && !g.rearBroken && canAct;
  const brake = input.brake > 0 ? input.brake : 0;
  const frontBrake = g.frontBroken ? 0 : brake;
  const steer = g.steerBroken ? s.stuckSteer : clamp(input.steer || 0, -1, 1);
  const manual = Boolean(input.boost) && canAct && !g.noPower && g.surface !== SURFACE_TYPES.PIT_STRIP;
  const boosting = (manual || s.boostTimer > 0) && g.surface !== SURFACE_TYPES.PIT_STRIP;
  if (s.boostTimer > 0) s.boostTimer = Math.max(0, s.boostTimer - dt);

  // Wear of the two techniques, as the racer step charges it.
  let wear = 0;
  if (manual) wear += MANUAL_BOOST_WEAR_RATE * (1 - g.wearArmor) * (g.spec.boostWearMult ?? 1) * dt;
  if (drifting) wear += computeDriftWearRate(g.spec.weightFactor ?? 1, s.speed, g.wearArmor, g.spec.driftWearMult ?? 1) * g.df.wear * dt;
  s.wear += wear;
  s.left -= wear;

  // Yaw.
  const c0 = Math.cos(s.heading);
  const s0 = Math.sin(s.heading);
  const oldSpeed = Math.sqrt(s.vx * s.vx + s.vy * s.vy);
  const oldFwd = s.vx * c0 + s.vy * s0;
  const oldLat = -s.vx * s0 + s.vy * c0;
  const norm = clamp(s.speed / 211, 0, 1.30);
  const excess = Math.max(0, norm - 0.18);
  const penalty = g.penalty * (input.throttle > 0.2 && !drifting ? g.penaltyThrottle : 1);
  let turn = g.turnBase * yawSpeedRamp(oldFwd / g.yawRamp) * (drifting
    ? clamp(1 / (1 + excess * penalty * 0.22), 0.72, 1) * g.driftYaw
    : clamp(1 / (1 + excess * penalty), 0.28, 1));
  if (g.grassUndersteer > 0 && norm > 0.35) turn *= clamp(1 - (norm - 0.35) * g.grassUndersteer, 0.48, 1);
  if (!drifting && frontBrake > 0 && oldFwd > 25) {
    turn *= 1 + frontBrake * 0.10 * (1 - clamp((Math.abs(oldLat) - 10) / 25, 0, 1));
  }
  const dHeading = steer * turn * (oldFwd < 0 ? -1 : 1) * dt;
  let heading = s.heading + dHeading;
  const nfx = Math.cos(heading);
  const nfy = Math.sin(heading);

  // Velocity on the new heading: part of it is carved round with the nose.
  let fwd;
  let lat;
  if (oldFwd > 19) {
    const residual = dHeading * (1 - (drifting ? g.carveDrift : g.carveGrip));
    const cr = Math.cos(residual);
    const sr = Math.sin(residual);
    fwd = oldFwd * cr + oldLat * sr;
    lat = -oldFwd * sr + oldLat * cr;
  } else {
    fwd = s.vx * nfx + s.vy * nfy;
    lat = -s.vx * nfy + s.vy * nfx;
  }

  // Handbrake tail kick and yaw instability.
  if (drifting && s.speed > 59.5) {
    if (Math.abs(steer) > 0.12) {
      const pre = Math.sqrt(fwd * fwd + lat * lat);
      lat -= steer * 106 * g.df.kick * g.rear * dt;
      const post = Math.sqrt(fwd * fwd + lat * lat);
      if (post > pre && post > 0.001) {
        fwd *= pre / post;
        lat *= pre / post;
      }
    }
    if (Math.abs(lat) > 19) heading -= Math.sign(lat) * g.instability * dt;
  }
  // The service brake pulls the nose back toward the travel.
  if (!drifting && frontBrake > 0 && Math.abs(lat) > 10 && fwd > 20) {
    heading += Math.sign(lat) * frontBrake * 1.05 * g.front * clamp((Math.abs(lat) - 10) / 40, 0, 1) * dt;
  }
  // The exit window opens when a real slide is let go (never on FWD).
  if (s.exitTimer > 0) s.exitTimer = Math.max(0, s.exitTimer - dt);
  if (g.drive !== 'FWD' && s.wasDrifting && !drifting && Math.abs(lat) > 25) s.exitTimer = 0.45;
  s.wasDrifting = g.drive !== 'FWD' && drifting && s.speed > 55;

  // Automatic gearbox.
  if (s.shiftCooldown > 0) s.shiftCooldown = Math.max(0, s.shiftCooldown - dt);
  const top = g.topGear;
  if (s.lostGear != null && s.gear === s.lostGear) s.gear = s.lostGear < top ? s.lostGear + 1 : s.lostGear - 1;
  const onThrottle = input.throttle > 0 || boosting;
  if (s.shiftCooldown <= 0) {
    const cur = g.gears[clamp(s.gear - 1, 0, g.gears.length - 1)];
    const rpmNow = gearRpm(oldFwd, g.rated, cur.maxSpeedFrac);
    if (s.gear < top && oldFwd > 24 && (rpmNow > 1.02
      || (onThrottle && s.rpm > (s.gear === 4 ? 0.95 : 0.91) && (s.gear < 4 || s.slope < 0.04) && upshiftPays(g, s.gear, oldFwd, s.lostGear)))) {
      s.gear += 1;
      s.shiftCooldown = g.shiftCooldown;
    } else if (s.gear > 1 && gearRpm(oldFwd, g.rated, g.gears[s.gear - 2].maxSpeedFrac) < 0.95
      && (s.rpm < 0.44 || (s.gear === 5 && (s.rpm < 0.62 || s.slope > 0.06)) || (s.slope > 0.16 && s.rpm < 0.60))) {
      s.gear -= 1;
      s.shiftCooldown = g.shiftCooldown;
    }
  }
  const clutchOpen = s.shiftCooldown > g.shiftCooldown - g.shiftCut;
  const gear = g.gears[clamp(s.gear - 1, 0, g.gears.length - 1)];

  // Longitudinal forces.
  const mass = g.mass;
  const rpm = gearRpm(Math.max(0, fwd), g.rated, gear.maxSpeedFrac);
  const powerMult = boosting ? (drifting ? DRIFT_BOOST_POWER_MULT : BOOST_POWER_MULT) : 1;
  const throttle = g.noPower ? 0 : (boosting && brake <= 0 ? 1 : clamp(input.throttle || 0, 0, 1));
  const peak = g.peak * (1 + g.downforce * (fwd / RATED_REF_SPEED) ** 2);
  const sl = clamp(slope, -0.85, 0.85);
  const cos = slopeCos(sl);
  const absFwd = Math.abs(fwd);
  const latAccel = Math.abs(fwd * dHeading) / dt;
  const tractionShare = lateralTractionScale(latAccel, peak);
  const traction = tractionLimit(mass, peak, g.drive, cos) * tractionShare;
  const engine = clutchOpen ? 0 : engineDriveForce(g.driveline, gear.torqueMult, rpm, Math.max(0, fwd), { gear: s.gear, powerMult });
  const drive = brake > 0 ? 0 : throttle * Math.min(engine, traction * climbTraction(g.material, sl));
  const base = g.brakeBase * (g.grass ? 0.72 / (1 + norm * 0.95) : 1);
  const brakeForce = frontBrake > 0
    ? Math.min(frontBrake * serviceBrakeAccel(base, g.front, absFwd, { latSpeed: lat, driftActive: drifting }) * mass, frontBrakeGripLimit(mass, peak, cos))
    : 0;
  let engineBrake = 0;
  if (!clutchOpen && !g.noPower && fwd > 0) {
    engineBrake = engineBrakeForce(g.driveline, g.rated, gear.torqueMult, rpm, drive > 0 ? throttle : 0, g.engineBrake);
    if (engineBrake > 0) {
      const all = tractionLimit(mass, peak, 'AWD', cos) * tractionShare;
      engineBrake = Math.min(engineBrake, traction, Math.max(0, all - brakeForce));
    }
  }
  const bindScrub = g.bind > 0 ? g.bind * BIND_SCRUB * peak * GRAVITY * Math.abs(steer) * clamp(absFwd / 20, 0, 1) : 0;
  const resist = (g.roll * cos + terrainDragOf(g, rough) * absFwd * absFwd + bindScrub) * mass
    + Math.abs(aeroForce(g.cda, absFwd)) + brakeForce + engineBrake;
  const push = fwd + (drive / mass - GRAVITY * slopeSin(sl)) * dt;
  const stop = (resist / mass) * dt;
  fwd = Math.abs(push) <= stop ? 0 : (push > 0 ? push - stop : push + stop);
  const usage = longitudinalUsage(drive + brakeForce, mass, peak);
  if (drifting && brake <= 0 && fwd > 32) fwd = Math.max(20, fwd - base * g.rear * (throttle > 0 ? 0.10 : 0.22) * dt);
  s.slope += (sl - s.slope) * Math.min(1, 14 * dt);

  // Camber, corner scrub, slip recovery.
  lat -= GRAVITY * slopeSin(clamp(cross, -cvars.lateralSlopeForceCap, cvars.lateralSlopeForceCap)) * dt;
  fwd -= fwd * Math.abs(steer) * 0.16 * (1 - g.quality * (drifting ? 0.88 : 0.68)) * dt;
  let grip = g.slipGrip / (1 + Math.max(0, norm - 0.35) * g.slipDrop);
  if (drifting) {
    grip *= g.df.grip;
  } else {
    if (frontBrake > 0 && fwd > 15) grip *= 1 + frontBrake * (0.50 + 0.45 * g.front);
    if (Math.abs(steer) < 0.08) grip = Math.max(grip * 1.45, g.centreGrip);
    if (g.oversteer > 0 && frontBrake < 0.1 && Math.abs(steer) > 0.15 && Math.abs(lat) > 40.5 && norm > 0.65) {
      heading -= Math.sign(lat) * g.oversteer * dt;
    }
  }
  grip *= lateralGripScale(usage);
  const conserved = Math.min(Math.sqrt(fwd * fwd + lat * lat), oldSpeed);
  lat *= Math.exp(-grip * dt);
  const gain = Math.sqrt(Math.max(0, conserved * conserved - lat * lat)) - fwd;
  if (gain > 0 && fwd > 19) {
    if (brake < 0.25) fwd += gain * (s.exitTimer > 0 && !drifting ? Math.min(0.95, g.retention + g.exitBonus) : g.retention);
    else if (!drifting) fwd += gain * g.brakeRetention;
  }

  // The racer step rebuilds the velocity on the heading it turned to first (before kick and brake
  // corrections moved the nose), so those open or close slip instead of turning the path.
  s.vx = nfx * fwd - nfy * lat;
  s.vy = nfy * fwd + nfx * lat;
  s.speed = Math.sqrt(s.vx * s.vx + s.vy * s.vy);
  s.heading = heading;
  s.x += s.vx * dt;
  s.y += s.vy * dt;
  s.fwd = fwd;
  s.slip = lat;
  s.drifting = drifting;
  s.boosting = manual;
  const wheel = clamp(Math.max(0, fwd) / Math.max(39, g.rated * gear.maxSpeedFrac), 0, 1.05);
  s.rpm += (clamp(0.12 + wheel * 0.86 + (wheel < 0.25 && input.throttle > 0 ? 0.063 : 0), 0.12, 1) - s.rpm) * Math.min(1, 14 * dt);
  return s;
}

function upshiftPays(g, gear, v, lostGear) {
  let next = gear + 1;
  if (lostGear != null && next === lostGear) next += 1;
  const cur = g.gears[clamp(gear - 1, 0, g.gears.length - 1)];
  const nxt = g.gears[clamp(next - 1, 0, g.gears.length - 1)];
  if (!cur || !nxt || nxt === cur) return true;
  const fCur = engineDriveForce(g.driveline, cur.torqueMult, gearRpm(v, g.rated, cur.maxSpeedFrac), v, { gear });
  const fNext = engineDriveForce(g.driveline, nxt.torqueMult, gearRpm(v, g.rated, nxt.maxSpeedFrac), v, { gear: next });
  return fNext >= fCur * 0.98;
}
