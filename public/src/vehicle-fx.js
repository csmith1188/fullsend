// Render-only vehicle motion and damage cues: sprung body roll, suspension squash / stretch,
// tyre marks, oil stains, exhaust smoke, underside sparks, and wheel dust when drive traction
// starts to give way.
//
// Everything here is derived from the motion and damage state the racers already have, kept
// outside the racer objects and never read back by gameplay code. It is not a rule module:
// tuning it does not touch the compat hash, snapshots, replays or online play.
//
// main.js owns one VehicleFx, updates it once per drawn frame, and passes it to the renderers as
// options.vehicleFx. Views without one (map editor, balance sim) draw level cars and no marks.

import { MODE7 } from './config.js';
import { SURFACE_TYPES } from './track-data.js';
import { driveSurfaceFor } from './track.js';
import { effectiveHandlingFor, handlingSurfaceKind, BOOST_POWER_MULT, DRIFT_BOOST_POWER_MULT } from './physics.js';
import { GRAVITY, MASS_MIN, MASS_MAX, RATED_REF_SPEED, REVERSE_GEAR_RATIO } from './sim/constants.js';
import { axleCompression, bottomOutCapacity } from './sim/terrain-contact.js';
import { materialFor, climbTraction } from './sim/materials.js';
import { mechGripFor, mechOf } from './sim/mech-profile.js';
import { drivelineFromSpec, gearTable, gearRpm, engineDriveForce, tractionLimit, slopeSin, slopeCos, aeroForce } from './sim/driveline.js';
import { lateralTractionScale } from './sim/tire-model.js';

// --- Body roll -------------------------------------------------------------------------------
export const ROLL_PER_G = 0.18;       // rad of lean per g of cornering at handling 1.0
export const ROLL_HANDLING_EXP = 2;   // lean falls with handling to this power (slack cars also corner at fewer g)
export const ROLL_MAX = 0.24;         // rad (~14 deg); the most a steady corner settles at
export const ROLL_SWING_MAX = 0.34;   // rad (~19.5 deg); bump stop for the overshoot past that
// Loose on purpose: the body swings past its settled lean and rocks back, so a quick change of
// direction throws it from one side to the other. [poor handling, good handling]
const ROLL_FREQ = [8, 11];            // rad/s; slower than this lags behind quick steering
const ROLL_DAMPING = [0.16, 0.27];    // 1 = no overshoot
const ROLL_ACCEL_SMOOTH = 25;         // low-pass on the measured acceleration (1/s)

// --- Suspension heave (wu, + = compressed) ---------------------------------------------------
const HEAVE_FREQ = 13;                // rad/s; lower = softer, longer travel
const HEAVE_DAMPING = 0.42;
const HEAVE_ACCEL_SMOOTH = 40;        // 1/s
const BODY_HEIGHT = 9;                // wu; turns travel into a share of the sprite height
export const SQUASH_MAX = 0.24;       // most the sprite flattens (landing)
export const STRETCH_MAX = 0.12;      // most it stretches (wheels hanging in the air)
const WIDTH_SHARE = 0.35;             // how much of the height change goes into width
const HEAVE_DEADBAND = 0.012;         // share of height; at rest the sprite is exactly its own size

// --- Sprite geometry (shares of the sprite frame height) --------------------------------------
export const WHEEL_V = 0.96;          // bottom of the tyres: stays planted while the body moves
export const SEAM_V = 0.70;           // body above leans; wheels below only take up the travel

// --- Tyre marks ------------------------------------------------------------------------------
const MARK_CAPACITY = 3000;           // segments kept; the oldest go first
const MARK_LIFE = 28;                 // s
const MARK_FADE = 8;                  // s of fade-out at the end of the life
const MARK_STEP = 3.5;                // wu between segment ends
const MARK_MAX_STEP = 26;             // a longer hop is a respawn or a correction, not a skid
const MARK_HALF_WIDTH = 0.62;         // wu
const MARK_MIN_SPEED = 40;            // wu/s
const MARK_SLIP_START = 20;           // sideways wu/s where marks begin
const MARK_SLIP_FULL = 55;
const MARK_DRIFT_SLIP_START = 9;      // the same with the rear brakes held (drifting)
const MARK_FRONT_SLIP = 38;           // the front tyres only mark in a full slide
const MARK_MAX_DIST = 260;            // draw distance
// Contact patches in car space: forward, right (+), front axle?
const WHEELS = [
  [-2.4, -3.8, false], [-2.4, 3.8, false],
  [3.2, -3.8, true], [3.2, 3.8, true],
];

const TELEPORT_DIST = 60;             // wu in one frame: restart the springs
const MAX_SUBSTEP = 1 / 120;

// --- Damage cues -----------------------------------------------------------------------------
export const SMOKE_INTEGRITY = 50;    // tailpipe smoke starts at this integrity and below
export const SMOKE_BLACK_INTEGRITY = 10; // smoke is fully black at this integrity and below
const STAIN_CAPACITY = 900;
const STAIN_LIFE = 36;
const STAIN_FADE = 10;
const STAIN_STEP = 3.2;               // wu between drips while moving
const STAIN_PARK_SEC = 0.16;          // s between drips while parked
export const VEHICLE_WIDTH = 9.5;     // wu; matches the 9.5 SUV collision diameter
export const STAIN_MAX_RADIUS = VEHICLE_WIDTH; // diameter about twice a vehicle width
const STAIN_RADIUS = [1.45, 3.05];    // wu; a single drip, varied per drop
const STAIN_GROW_SHARE = 0.72;        // how much of a drip's area a stain already under it takes
const STAIN_EASE = 5.5;               // 1/s; visual radius eases toward the grown target
const STAIN_RGB = [22, 14, 8];
const FX_CAPACITY = 840;
const SMOKE_LIFE = [0.85, 1.55];      // s at 50% integrity, at 0
const SMOKE_SIZE = [3.4, 7.4];
const SMOKE_RATE = [10, 32];          // particles per second
const SMOKE_GROW = [1.8, 4.2];
const SPARK_RATE_SCRAPE = 28;
const SPARK_RATE_BOTTOM = 42;
const SPARK_LIFE = 0.36;
const SPARK_SIZE = 3.6;
const SPARK_SPEED_MIN = 10;           // wu/s; a parked scrape does not throw sparks
const BOTTOM_SPEED_MIN = 8;           // same gate as the physics bottom-out damage
const OIL_DRIP_Z = 0.12;

// --- Forward traction dust -------------------------------------------------------------------
const SLIP_OVER_START = 1.0;          // engine force / available drive traction; particles start as wheels spin
const SLIP_OVER_FULL = 1.85;
const SLIP_RATE = [8, 40];            // particles per second at the start of loss, at full spin
const SLIP_LIFE = [0.28, 0.55];
const SLIP_SIZE = [2.3, 4.6];
const SLIP_DRIVE_ACCEL = 6;           // wu/s² of extra forward accel that counts as on the throttle
const SLIP_MIN_SPEED = 3;             // wu/s; a car at rest throws nothing
const SLIP_LAUNCH_SPEED = 16;         // wu/s
const SLIP_LAUNCH_RPM = 0.30;
const SLIP_GRADE_SPAN = 6;            // wu; height sample for the climb grade

/** 0 at SMOKE_INTEGRITY, 1 at 0 integrity. Thickness still grows all the way down. */
export function smokeSeverity(integrity) {
  const i = Number.isFinite(integrity) ? integrity : 100;
  return clamp((SMOKE_INTEGRITY - i) / SMOKE_INTEGRITY, 0, 1);
}

/** 0 at SMOKE_INTEGRITY, 1 at SMOKE_BLACK_INTEGRITY: colour darkens faster than thickness. */
export function smokeDarkness(integrity) {
  const i = Number.isFinite(integrity) ? integrity : 100;
  return clamp((SMOKE_INTEGRITY - i) / (SMOKE_INTEGRITY - SMOKE_BLACK_INTEGRITY), 0, 1);
}

/** White at the smoke threshold, then gray, then black by about 10 integrity. */
export function smokeLook(integrity) {
  const t = smokeSeverity(integrity);
  const d = smokeDarkness(integrity);
  const v = Math.round(236 - d * 214);
  return {
    t,
    d,
    rgb: [v, v, Math.min(255, v + (d < 0.35 ? 6 : 0))],
    color: `rgb(${v},${v},${Math.min(255, v + (d < 0.35 ? 6 : 0))})`,
    size: SMOKE_SIZE[0] + (SMOKE_SIZE[1] - SMOKE_SIZE[0]) * t,
    rate: SMOKE_RATE[0] + (SMOKE_RATE[1] - SMOKE_RATE[0]) * t,
    life: SMOKE_LIFE[0] + (SMOKE_LIFE[1] - SMOKE_LIFE[0]) * t,
    grow: SMOKE_GROW[0] + (SMOKE_GROW[1] - SMOKE_GROW[0]) * t,
    alpha: 0.55 + 0.32 * t,
  };
}

function hash01(n) {
  let t = (n + 0x6d2b79f5) | 0;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

function groundOk(surface) {
  return surface !== SURFACE_TYPES.WATER
    && surface !== SURFACE_TYPES.WALL
    && surface !== SURFACE_TYPES.OUT_OF_BOUNDS;
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Colour (0-255) and strength of a mark on a driven surface; null where tyres leave none. */
export function tireMarkStyle(surface, iceActive = false) {
  switch (surface) {
    case SURFACE_TYPES.PAVEMENT:
    case SURFACE_TYPES.START_FINISH:
    case SURFACE_TYPES.PIT_STRIP:
    case SURFACE_TYPES.BOOST:
      return { rgb: [16, 16, 19], alpha: 0.62 };
    case SURFACE_TYPES.ICE:
      return { rgb: [150, 176, 196], alpha: 0.45 };
    case SURFACE_TYPES.DIRT:
    case SURFACE_TYPES.DIRT_TRACK:
      return { rgb: [66, 40, 22], alpha: 0.48 };
    case SURFACE_TYPES.ROCKS:
      return { rgb: [48, 42, 38], alpha: 0.34 };
    case SURFACE_TYPES.MUD:
      return iceActive ? { rgb: [104, 116, 130], alpha: 0.5 } : { rgb: [38, 24, 13], alpha: 0.55 };
    case SURFACE_TYPES.GRASS:
    case SURFACE_TYPES.OFFROAD:
      return { rgb: [62, 44, 26], alpha: 0.42 };
    default:
      return null; // water, walls, out of bounds
  }
}

function rgbCss(rgb) {
  return `rgb(${rgb[0]},${rgb[1]},${rgb[2]})`;
}

/**
 * Colour of wheel dust / spray when a driven tyre loses forward traction.
 * `underWater` covers a wheel in a pool even if the painted surface is something else.
 * @returns {{ rgb: number[], color: string, spray: boolean } | null}
 */
export function tractionDustStyle(surface, underWater = false) {
  if (underWater || surface === SURFACE_TYPES.WATER) {
    const rgb = [56, 164, 232];
    return { rgb, color: rgbCss(rgb), spray: true };
  }
  switch (surface) {
    case SURFACE_TYPES.PAVEMENT:
    case SURFACE_TYPES.START_FINISH:
    case SURFACE_TYPES.PIT_STRIP:
    case SURFACE_TYPES.BOOST:
      return { rgb: [244, 246, 248], color: rgbCss([244, 246, 248]), spray: false };
    case SURFACE_TYPES.DIRT:
      return { rgb: [210, 180, 140], color: rgbCss([210, 180, 140]), spray: false };
    case SURFACE_TYPES.OFFROAD:
      return { rgb: [179, 164, 140], color: rgbCss([179, 164, 140]), spray: false };
    case SURFACE_TYPES.ROCKS:
      return { rgb: [28, 28, 30], color: rgbCss([28, 28, 30]), spray: false };
    case SURFACE_TYPES.MUD:
      return { rgb: [107, 68, 35], color: rgbCss([107, 68, 35]), spray: false };
    case SURFACE_TYPES.GRASS:
      return { rgb: [61, 154, 58], color: rgbCss([61, 154, 58]), spray: false };
    case SURFACE_TYPES.DIRT_TRACK:
      return { rgb: [196, 160, 106], color: rgbCss([196, 160, 106]), spray: false };
    case SURFACE_TYPES.ICE:
      return { rgb: [220, 236, 246], color: rgbCss([220, 236, 246]), spray: false };
    default:
      return null;
  }
}

function activeDriveFor(r) {
  const spec = r.spec || {};
  const base = r.drivetrainMode || spec.drivetrainMode || 'AWD';
  if (base === 'SELECT_4WD') return r.fourWdEngaged ? '4WD' : 'RWD';
  return base;
}

function wheelUnderWater(track, r, x, y) {
  const painted = track.getSurfaceAt(x, y);
  const driven = driveSurfaceFor(track, painted);
  if (driven === SURFACE_TYPES.WATER) return true;
  if (track.iceActive) return false;
  if (typeof track.getWaterLevelAt !== 'function') return (r.waterSubmersion || 0) > 0.04;
  const wl = track.getWaterLevelAt(x, y);
  if (!(wl >= 0)) return false;
  const ground = typeof track.getTerrainHeightAt === 'function'
    ? track.getTerrainHeightAt(x, y)
    : track.getDriveHeightAt(x, y);
  return wl > ground + 0.12;
}

function driveGradeAt(track, r) {
  const fx = Math.cos(r.heading);
  const fy = Math.sin(r.heading);
  const h0 = track.getDriveHeightAt(r.x - fx * SLIP_GRADE_SPAN * 0.5, r.y - fy * SLIP_GRADE_SPAN * 0.5);
  const h1 = track.getDriveHeightAt(r.x + fx * SLIP_GRADE_SPAN * 0.5, r.y + fy * SLIP_GRADE_SPAN * 0.5);
  return clamp((h1 - h0) / SLIP_GRADE_SPAN, -0.85, 0.85);
}

/**
 * How far a car's driven tyres are past their forward traction, from the same engine and grip
 * limits the racer step uses. 0 while the tyres still hook up, and 0 at rest.
 * @returns {{ severity: number, over: number, engine: number, traction: number, drive: string, driving: boolean }}
 */
export function forwardTractionLoss(r, track, motion = {}) {
  const empty = { severity: 0, over: 0, engine: 0, traction: 0, drive: 'AWD', driving: false };
  if (!r || !track || r.airborne || r.exploded) return empty;
  // Rolling resistance and grade only slow a car that rolls. At rest they would read as throttle below.
  if (Math.hypot(r.vx || 0, r.vy || 0) < SLIP_MIN_SPEED) return empty;
  const spec = r.spec || {};
  if (spec.engineBroken || spec.noPowerOutput) return empty;
  const surface = driveSurfaceFor(track, track.getSurfaceAt(r.x, r.y));
  if (surface === SURFACE_TYPES.WALL || surface === SURFACE_TYPES.OUT_OF_BOUNDS) return empty;

  const drive = activeDriveFor(r);
  const driveline = drivelineFromSpec(spec);
  const mass = clamp(driveline.mass ?? spec.mass ?? spec.weightFactor ?? 1, MASS_MIN, MASS_MAX);
  const heading = r.heading || 0;
  const fx = Math.cos(heading);
  const fy = Math.sin(heading);
  const fwdSpeed = (r.vx || 0) * fx + (r.vy || 0) * fy;
  const reversing = Boolean(r.inReverse) || fwdSpeed < -2;
  const dir = reversing ? -1 : 1;
  const speedForGear = Math.max(0, fwdSpeed * dir);
  const gears = gearTable(spec);
  const gearNum = reversing ? 1 : Math.max(1, r.gear || 1);
  const gearCfg = reversing
    ? { torqueMult: REVERSE_GEAR_RATIO, maxSpeedFrac: gears[0]?.maxSpeedFrac ?? 0.28 }
    : gears[clamp(gearNum - 1, 0, gears.length - 1)];
  const rated = spec.topSpeed || RATED_REF_SPEED;
  const rpm = gearRpm(speedForGear, rated, gearCfg.maxSpeedFrac);
  const boosting = !reversing && (Boolean(r.manualBoosting) || (r.boostTimer || 0) > 0);
  const powerMult = boosting ? (r.wasDrifting ? DRIFT_BOOST_POWER_MULT : BOOST_POWER_MULT) : 1;
  const engine = engineDriveForce(driveline, gearCfg.torqueMult, rpm, speedForGear, {
    gear: reversing ? 1 : gearNum,
    powerMult,
  });

  const material = materialFor(surface);
  const isPaved = surface === SURFACE_TYPES.PAVEMENT || surface === SURFACE_TYPES.START_FINISH
    || surface === SURFACE_TYPES.BOOST || surface === SURFACE_TYPES.PIT_STRIP;
  const isRain = Boolean(track.isRain);
  let peakGrip = material.grip * mechGripFor(spec, surface, isRain && isPaved);
  const downforce = mechOf(spec, 'downforce');
  peakGrip *= 1 + downforce * (fwdSpeed / RATED_REF_SPEED) ** 2 / mass;
  const sub = clamp(r.waterSubmersion || 0, 0, 1);
  if (surface === SURFACE_TYPES.WATER && sub > 0) peakGrip *= Math.max(0.45, 1 - sub * 0.5);

  const grade = driveGradeAt(track, r);
  const driveGrade = grade * dir;
  const latAccel = Number.isFinite(motion.latAccel) ? motion.latAccel : 0;
  const traction = tractionLimit(mass, peakGrip, drive, slopeCos(grade))
    * lateralTractionScale(latAccel, peakGrip)
    * climbTraction(material, driveGrade);

  const fwdAccel = Number.isFinite(motion.fwdAccel) ? motion.fwdAccel : 0;
  const cda = driveline.cda ?? spec.cda ?? 1;
  const resist = (material.c0 * mechOf(spec, 'rollResist') * slopeCos(grade) * mass) + aeroForce(cda, Math.abs(fwdSpeed));
  const coastAccel = -GRAVITY * slopeSin(grade) - Math.sign(fwdSpeed || dir) * resist / mass;
  const extra = dir * (fwdAccel - coastAccel);
  const speed = Math.hypot(r.vx || 0, r.vy || 0);
  const driving = extra > SLIP_DRIVE_ACCEL
    || boosting
    || (speed < SLIP_LAUNCH_SPEED && (r.rpm || 0) > SLIP_LAUNCH_RPM && extra > -4);

  const over = traction > 1e-3 ? engine / traction : 99;
  const severity = driving && over > SLIP_OVER_START
    ? clamp((over - SLIP_OVER_START) / (SLIP_OVER_FULL - SLIP_OVER_START), 0, 1)
    : 0;
  return { severity, over, engine, traction, drive, driving };
}

/** Lean (rad) a car settles at; + = toward its right side. latAccel is + to the right (right turn). */
export function rollTargetFor(latAccel, handling) {
  const g = latAccel / GRAVITY;
  const lean = (-g * ROLL_PER_G) / Math.pow(clamp(handling, 0.35, 2), ROLL_HANDLING_EXP);
  return ROLL_MAX * Math.tanh(lean / ROLL_MAX);
}

/** Heave (wu, + = compressed) to a height change as a share of sprite height (- = flatter). */
export function heaveToStretch(heave) {
  const raw = -heave / BODY_HEIGHT;
  const past = Math.sign(raw) * Math.max(0, Math.abs(raw) - HEAVE_DEADBAND);
  const limit = past < 0 ? SQUASH_MAX : STRETCH_MAX;
  return limit * Math.tanh(past / limit);
}

function newBody(r) {
  return {
    x: r.x, y: r.y, vx: r.vx || 0, vy: r.vy || 0, vz: r.vz || 0,
    latAccel: 0, vertAccel: 0, fwdAccel: 0,
    roll: 0, rollVel: 0, heave: 0, heaveVel: 0,
    wheels: [null, null, null, null],
    oilX: r.x, oilY: r.y,
    smokeAcc: 0, sparkAcc: 0, slipAcc: 0, dripAcc: STAIN_PARK_SEC, seed: 1, bottoming: false,
  };
}

export class VehicleFx {
  constructor() {
    this._bodies = new WeakMap(); // racer -> springs and wheel trails
    this._marks = [];             // ring buffer of segments
    this._nextMark = 0;
    this._stains = [];            // oil blobs
    this._nextStain = 0;
    this._fx = [];                // smoke and sparks
    this._racers = null;
    this._track = null;
    this._tick = 0;
    this.time = 0;
  }

  reset() {
    this._bodies = new WeakMap();
    this._marks.length = 0;
    this._nextMark = 0;
    this._stains.length = 0;
    this._nextStain = 0;
    this._fx.length = 0;
  }

  /** Advance by one drawn frame. A new racer list or track (new race, restart) starts clean. */
  update(racers, track, dt) {
    if (racers !== this._racers || track !== this._track) {
      this._racers = racers;
      this._track = track;
      this.reset();
    }
    if (!racers || !track || !(dt > 0)) return;
    this.time += dt;
    this._tick++;
    for (const r of racers) this._updateRacer(r, track, dt);
    this._easeStains(dt);
    this._stepFx(track, dt);
  }

  _updateRacer(r, track, dt) {
    let b = this._bodies.get(r);
    if (!b || r.exploded || Math.hypot(r.x - b.x, r.y - b.y) > TELEPORT_DIST) {
      this._bodies.set(r, newBody(r));
      return;
    }
    const surface = driveSurfaceFor(track, track.getSurfaceAt(r.x, r.y));
    const handling = effectiveHandlingFor(
      r.spec,
      handlingSurfaceKind(surface, { isRain: Boolean(track.isRain), inWater: surface === SURFACE_TYPES.WATER })
    );

    // Measured acceleration. Frames without a sim tick read zero and the tick's frame reads more;
    // the low-pass keeps the total, so the result does not depend on the display's refresh rate.
    const fx = Math.cos(r.heading);
    const fy = Math.sin(r.heading);
    const latRaw = (-(r.vx - b.vx) * fy + (r.vy - b.vy) * fx) / dt;
    const fwdRaw = ((r.vx - b.vx) * fx + (r.vy - b.vy) * fy) / dt;
    const vertRaw = (r.vz - b.vz) / dt;
    b.latAccel += (latRaw - b.latAccel) * (1 - Math.exp(-ROLL_ACCEL_SMOOTH * dt));
    b.fwdAccel += (fwdRaw - b.fwdAccel) * (1 - Math.exp(-ROLL_ACCEL_SMOOTH * dt));
    b.vertAccel += (vertRaw - b.vertAccel) * (1 - Math.exp(-HEAVE_ACCEL_SMOOTH * dt));
    b.x = r.x; b.y = r.y;
    b.vx = r.vx; b.vy = r.vy; b.vz = r.vz;

    // Poor handling leans further, answers slower and rocks for longer; good handling settles sooner.
    const quality = clamp((handling - 0.45) / 1.2, 0, 1);
    const rollFreq = ROLL_FREQ[0] + (ROLL_FREQ[1] - ROLL_FREQ[0]) * quality;
    const rollDamp = ROLL_DAMPING[0] + (ROLL_DAMPING[1] - ROLL_DAMPING[0]) * quality;
    const rollTarget = r.airborne ? 0 : rollTargetFor(b.latAccel, handling);
    // At rest the springs carry 1 g: that is ride height, 0. Free fall (-1 g) hangs the wheels.
    const heaveTarget = b.vertAccel / (HEAVE_FREQ * HEAVE_FREQ);

    const steps = Math.max(1, Math.ceil(dt / MAX_SUBSTEP));
    const h = dt / steps;
    for (let i = 0; i < steps; i++) {
      b.rollVel += ((rollTarget - b.roll) * rollFreq * rollFreq - 2 * rollDamp * rollFreq * b.rollVel) * h;
      b.roll += b.rollVel * h;
      b.heaveVel += ((heaveTarget - b.heave) * HEAVE_FREQ * HEAVE_FREQ - 2 * HEAVE_DAMPING * HEAVE_FREQ * b.heaveVel) * h;
      b.heave += b.heaveVel * h;
    }
    if (Math.abs(b.roll) > ROLL_SWING_MAX) {
      b.roll = Math.sign(b.roll) * ROLL_SWING_MAX;
      if (b.rollVel * b.roll > 0) b.rollVel = 0;
    }

    this._layMarks(r, b, track);
    this._emitDamageFx(r, b, track, dt);
    this._emitTractionFx(r, b, track, dt);
  }

  _emitDamageFx(r, b, track, dt) {
    if (r.exploded) return;
    const spec = r.spec || {};
    const heading = r.heading + (r.visualYaw || 0);
    const fx = Math.cos(heading);
    const fy = Math.sin(heading);
    const surface = driveSurfaceFor(track, track.getSurfaceAt(r.x, r.y));
    const dry = groundOk(surface);
    const speed = Math.hypot(r.vx || 0, r.vy || 0);

    if ((spec.engineBroken || spec.transmissionBroken) && !r.airborne && dry) {
      this._layOil(r, b, track, dt, spec.engineBroken && spec.transmissionBroken);
    }

    const integrity = Number.isFinite(r.integrity) ? r.integrity : 100;
    if (integrity <= SMOKE_INTEGRITY) {
      const look = smokeLook(integrity);
      b.smokeAcc += look.rate * dt;
      while (b.smokeAcc >= 1) {
        b.smokeAcc -= 1;
        this._spawnSmoke(r, b, fx, fy, look);
      }
    } else {
      b.smokeAcc = 0;
    }

    let sparkRate = 0;
    let sparkFwd = 0;
    let sparkSide = 0;
    if (!r.airborne && dry) {
      if ((spec.frontAxleBroken || spec.rearAxleBroken || spec.axlesBroken || spec.tiresBroken) && speed > SPARK_SPEED_MIN) {
        sparkRate += SPARK_RATE_SCRAPE;
        if (spec.frontAxleBroken && !spec.rearAxleBroken) sparkFwd = 3.2;
        else if (spec.rearAxleBroken && !spec.frontAxleBroken) sparkFwd = -2.4;
        if (spec.tiresBroken && r.tireDragSide) sparkSide = r.tireDragSide * 3.4;
      }
      let bottoming = false;
      if (speed > BOTTOM_SPEED_MIN) {
        const nfx = Math.cos(r.heading);
        const nfy = Math.sin(r.heading);
        const fwdSpeed = (r.vx || 0) * nfx + (r.vy || 0) * nfy;
        const compression = axleCompression(track, r.x, r.y, nfx, nfy, fwdSpeed);
        bottoming = compression > bottomOutCapacity(spec.liftFactor);
        if (bottoming) {
          sparkRate += SPARK_RATE_BOTTOM;
          sparkFwd = 0;
        }
      }
      if (bottoming && !b.bottoming) b.sparkAcc += 4;
      b.bottoming = bottoming;
    } else {
      b.bottoming = false;
    }
    if (sparkRate > 0) {
      b.sparkAcc += sparkRate * dt;
      while (b.sparkAcc >= 1) {
        b.sparkAcc -= 1;
        this._spawnSpark(r, b, fx, fy, sparkFwd, sparkSide);
      }
    } else {
      b.sparkAcc = 0;
    }
  }

  _emitTractionFx(r, b, track, dt) {
    if (r.exploded) {
      b.slipAcc = 0;
      return;
    }
    const loss = forwardTractionLoss(r, track, { fwdAccel: b.fwdAccel, latAccel: b.latAccel });
    if (!(loss.severity > 0)) {
      b.slipAcc = 0;
      return;
    }
    const heading = r.heading + (r.visualYaw || 0);
    const fx = Math.cos(heading);
    const fy = Math.sin(heading);
    const rate = SLIP_RATE[0] + (SLIP_RATE[1] - SLIP_RATE[0]) * loss.severity;
    b.slipAcc += rate * dt;
    const driven = [];
    for (let i = 0; i < WHEELS.length; i++) {
      const front = WHEELS[i][2];
      if (loss.drive === 'FWD' && !front) continue;
      if (loss.drive === 'RWD' && front) continue;
      driven.push(i);
    }
    if (!driven.length) return;
    while (b.slipAcc >= 1) {
      b.slipAcc -= 1;
      const i = driven[Math.floor(hash01((b.seed = (b.seed + 7 + this._tick) | 0)) * driven.length) % driven.length];
      this._spawnSlip(r, b, track, fx, fy, WHEELS[i], loss.severity);
    }
  }

  _spawnSlip(r, b, track, fx, fy, wheel, severity) {
    b.seed = (b.seed + 11 + this._tick) | 0;
    const u = hash01(b.seed);
    const v = hash01(b.seed + 13);
    const w = hash01(b.seed + 29);
    const [fwd, side] = wheel;
    const x = r.x + fx * fwd - fy * side;
    const y = r.y + fy * fwd + fx * side;
    const underWater = wheelUnderWater(track, r, x, y);
    const surface = driveSurfaceFor(track, track.getSurfaceAt(x, y));
    const style = tractionDustStyle(surface, underWater);
    if (!style) return;
    const life = SLIP_LIFE[0] + (SLIP_LIFE[1] - SLIP_LIFE[0]) * (0.45 + 0.55 * severity) * (0.8 + v * 0.4);
    const size = SLIP_SIZE[0] + (SLIP_SIZE[1] - SLIP_SIZE[0]) * (0.4 + 0.6 * severity) * (0.75 + u * 0.5);
    const back = 10 + u * 16 + severity * 10;
    const lift = style.spray ? 12 + w * 14 : 5 + w * 8;
    this._addFx({
      kind: 'slip',
      x: x + (u - 0.5) * 0.8,
      y: y + (v - 0.5) * 0.8,
      z: track.getDriveHeightAt(x, y) + 0.55 + w * 0.4,
      vx: -fx * back + (r.vx || 0) * 0.08 + (u - 0.5) * 10,
      vy: -fy * back + (r.vy || 0) * 0.08 + (v - 0.5) * 10,
      vz: lift,
      size,
      grow: style.spray ? 1.4 : 2.2 + severity * 1.6,
      color: style.color,
      life,
      maxLife: life,
      alpha0: style.spray ? 0.72 : 0.58 + 0.28 * severity,
    });
  }

  _layOil(r, b, track, dt, heavy) {
    const x = r.x;
    const y = r.y;
    const z = track.getDriveHeightAt(x, y) + OIL_DRIP_Z;
    const speed = Math.hypot(r.vx || 0, r.vy || 0);
    if (speed < 6) {
      b.dripAcc += dt * (heavy ? 1.35 : 1);
      if (b.dripAcc < STAIN_PARK_SEC) return;
      b.dripAcc = 0;
      this._dropOil(x, y, z, b, heavy);
      b.oilX = x;
      b.oilY = y;
      return;
    }
    const step = heavy ? STAIN_STEP * 0.7 : STAIN_STEP;
    const dist = Math.hypot(x - b.oilX, y - b.oilY);
    if (dist < step) return;
    if (dist > MARK_MAX_STEP) {
      b.oilX = x;
      b.oilY = y;
      return;
    }
    this._dropOil(x, y, z, b, heavy);
    b.oilX = x;
    b.oilY = y;
  }

  _dripRadius(b, heavy) {
    b.seed = (b.seed + 5 + this._tick) | 0;
    const u = hash01(b.seed);
    const span = STAIN_RADIUS[1] - STAIN_RADIUS[0];
    return (STAIN_RADIUS[0] + u * span) * (heavy ? 1.12 : 1);
  }

  /** A drip whose centre lands in a live stain grows that stain; otherwise it starts a new one. */
  _dropOil(x, y, z, b, heavy) {
    const drip = this._dripRadius(b, heavy);
    const hit = this._stainAt(x, y);
    if (hit) {
      const grown = Math.sqrt(hit.targetRadius * hit.targetRadius + drip * drip * STAIN_GROW_SHARE);
      hit.targetRadius = Math.min(STAIN_MAX_RADIUS, grown);
      hit.born = this.time;
      hit.z = z;
      return hit;
    }
    return this._addStain(x, y, z, drip);
  }

  _stainAt(x, y) {
    let best = null;
    let bestD = Infinity;
    for (const s of this._stains) {
      if (this.time - s.born > STAIN_LIFE) continue;
      const reach = Math.max(s.radius, s.targetRadius);
      const d = Math.hypot(x - s.x, y - s.y);
      if (d <= reach && d < bestD) {
        best = s;
        bestD = d;
      }
    }
    return best;
  }

  _easeStains(dt) {
    const k = 1 - Math.exp(-STAIN_EASE * dt);
    for (const s of this._stains) {
      if (s.radius >= s.targetRadius - 1e-4) continue;
      s.radius += (s.targetRadius - s.radius) * k;
      this._setStainQuad(s);
    }
  }

  _addStain(x, y, z, radius) {
    const stain = {
      x, y, z, radius, targetRadius: radius, born: this.time, rgb: STAIN_RGB, alpha: 0.84,
    };
    this._setStainQuad(stain);
    if (this._stains.length < STAIN_CAPACITY) this._stains.push(stain);
    else {
      this._stains[this._nextStain] = stain;
      this._nextStain = (this._nextStain + 1) % STAIN_CAPACITY;
    }
    return stain;
  }

  _setStainQuad(s) {
    const r = s.radius;
    s.x0 = s.x - r; s.y0 = s.y - r;
    s.x1 = s.x + r; s.y1 = s.y - r;
    s.x2 = s.x - r; s.y2 = s.y + r;
    s.x3 = s.x + r; s.y3 = s.y + r;
    s.za = s.z; s.zb = s.z;
  }

  _spawnSmoke(r, b, fx, fy, look) {
    b.seed = (b.seed + 1 + this._tick) | 0;
    const u = hash01(b.seed);
    const v = hash01(b.seed + 17);
    const w = hash01(b.seed + 41);
    const rear = 6.4;
    this._addFx({
      kind: 'smoke',
      x: r.x - fx * rear + (u - 0.5) * 1.4,
      y: r.y - fy * rear + (v - 0.5) * 1.4,
      z: (r.z || 0) + 3.8 + w * 0.8,
      vx: (r.vx || 0) * 0.12 + (u - 0.5) * 5,
      vy: (r.vy || 0) * 0.12 + (v - 0.5) * 5,
      vz: 12 + w * 8,
      size: look.size * (0.75 + u * 0.4),
      grow: look.grow,
      color: look.color,
      life: look.life * (0.85 + v * 0.3),
      maxLife: look.life,
      alpha0: look.alpha,
    });
  }

  _spawnSpark(r, b, fx, fy, fwd, side) {
    b.seed = (b.seed + 3 + this._tick) | 0;
    const u = hash01(b.seed);
    const v = hash01(b.seed + 9);
    const w = hash01(b.seed + 23);
    const rx = -fy;
    const ry = fx;
    this._addFx({
      kind: 'spark',
      x: r.x + fx * (fwd - 1.4) + rx * side + (u - 0.5) * 2.2,
      y: r.y + fy * (fwd - 1.4) + ry * side + (v - 0.5) * 2.2,
      z: (r.z || 0) + 0.45,
      vx: -fx * (16 + u * 22) - (r.vx || 0) * 0.08 + (u - 0.5) * 18,
      vy: -fy * (16 + v * 22) - (r.vy || 0) * 0.08 + (v - 0.5) * 18,
      vz: 8 + w * 16,
      size: SPARK_SIZE * (0.7 + u * 0.6),
      grow: 0,
      color: w > 0.55 ? '#ff5a28' : '#ff1e0c',
      life: SPARK_LIFE * (0.7 + v * 0.6),
      maxLife: SPARK_LIFE,
      alpha0: 1,
    });
  }

  _addFx(p) {
    if (this._fx.length < FX_CAPACITY) this._fx.push(p);
    else this._fx.shift();
  }

  _stepFx(track, dt) {
    for (let i = this._fx.length - 1; i >= 0; i--) {
      const p = this._fx[i];
      p.life -= dt;
      if (p.life <= 0) {
        this._fx.splice(i, 1);
        continue;
      }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      if (p.kind === 'smoke') {
        p.size += p.grow * dt;
        p.vx *= Math.exp(-1.4 * dt);
        p.vy *= Math.exp(-1.4 * dt);
        p.vz *= Math.exp(-0.6 * dt);
      } else if (p.kind === 'slip') {
        p.size += (p.grow || 0) * dt;
        p.vx *= Math.exp(-1.8 * dt);
        p.vy *= Math.exp(-1.8 * dt);
        p.vz -= 22 * dt;
        const ground = track.getDriveHeightAt(p.x, p.y) + 0.08;
        if (p.z < ground) {
          p.z = ground;
          p.vz *= -0.12;
          p.vx *= 0.55;
          p.vy *= 0.55;
        }
      } else {
        p.vz -= 32 * dt;
        const ground = track.getDriveHeightAt(p.x, p.y) + 0.05;
        if (p.z < ground) {
          p.z = ground;
          p.vz *= -0.25;
          p.vx *= 0.6;
          p.vy *= 0.6;
        }
      }
    }
  }

  _layMarks(r, b, track) {
    const speed = Math.hypot(r.vx, r.vy);
    const lat = Math.abs(-r.vx * Math.sin(r.heading) + r.vy * Math.cos(r.heading));
    const start = r.wasDrifting ? MARK_DRIFT_SLIP_START : MARK_SLIP_START;
    if (r.airborne || speed < MARK_MIN_SPEED || lat <= start) {
      b.wheels.fill(null);
      return;
    }
    const strength = 0.35 + 0.65 * clamp((lat - start) / (MARK_SLIP_FULL - start), 0, 1);
    // The wheels follow the heading the sprite is drawn at; the marks follow the wheels' travel.
    const heading = r.heading + (r.visualYaw || 0);
    const fx = Math.cos(heading);
    const fy = Math.sin(heading);
    for (let i = 0; i < WHEELS.length; i++) {
      const [fwd, side, front] = WHEELS[i];
      if (front && lat < MARK_FRONT_SLIP) {
        b.wheels[i] = null;
        continue;
      }
      const x = r.x + fx * fwd - fy * side;
      const y = r.y + fy * fwd + fx * side;
      const prev = b.wheels[i];
      const dx = prev ? x - prev.x : 0;
      const dy = prev ? y - prev.y : 0;
      const len = Math.hypot(dx, dy);
      if (prev && len < MARK_STEP) continue;
      const style = tireMarkStyle(driveSurfaceFor(track, track.getSurfaceAt(x, y)), track.iceActive);
      if (!style) {
        b.wheels[i] = null;
        continue;
      }
      const z = track.getDriveHeightAt(x, y);
      if (!prev || len > MARK_MAX_STEP) {
        b.wheels[i] = { x, y, z, edge: null };
        continue;
      }
      const nx = (-dy / len) * MARK_HALF_WIDTH;
      const ny = (dx / len) * MARK_HALF_WIDTH;
      const end = [x - nx, y - ny, x + nx, y + ny];
      // Each segment starts on the edge the last one ended on, so a trail has no gaps or overlaps.
      const from = prev.edge || [prev.x - nx, prev.y - ny, prev.x + nx, prev.y + ny];
      this._addMark({
        x0: from[0], y0: from[1], x1: from[2], y1: from[3], za: prev.z,
        x2: end[0], y2: end[1], x3: end[2], y3: end[3], zb: z,
        rgb: style.rgb, alpha: style.alpha * strength, born: this.time,
      });
      b.wheels[i] = { x, y, z, edge: end };
    }
  }

  _addMark(mark) {
    if (this._marks.length < MARK_CAPACITY) {
      this._marks.push(mark);
      return;
    }
    this._marks[this._nextMark] = mark;
    this._nextMark = (this._nextMark + 1) % MARK_CAPACITY;
  }

  get markCount() {
    return this._marks.length;
  }

  get stainCount() {
    return this._stains.length;
  }

  /** Live oil stains, for tests and drawing helpers. */
  forEachStain(emit) {
    for (const s of this._stains) {
      if (this.time - s.born <= STAIN_LIFE) emit(s);
    }
  }

  get particleCount() {
    return this._fx.length;
  }

  countParticles(kind) {
    let n = 0;
    for (const p of this._fx) if (!kind || p.kind === kind) n++;
    return n;
  }

  /**
   * How to draw a racer's sprite, or null for its plain rectangle.
   * viewYaw = direction from the camera to the car minus the car's drawn heading (0 = seen from
   * behind): the lean shows fully from behind, mirrored from the front, and not at all side-on.
   * @returns {{ roll: number, scaleX: number, scaleY: number } | null} roll: + = clockwise on screen
   */
  poseFor(racer, viewYaw) {
    const b = this._bodies.get(racer);
    if (!b) return null;
    const roll = b.roll * Math.cos(viewYaw);
    const stretch = heaveToStretch(b.heave);
    if (Math.abs(roll) < 0.004 && stretch === 0) return null;
    return { roll, scaleX: 1 - stretch * WIDTH_SHARE, scaleY: 1 + stretch };
  }

  /** Every visible tyre mark and oil stain, projected (see projectGroundQuads). */
  forEachVisibleMark(camera, vpW, vpH, focalX, focalY, horizonY, emit) {
    const walk = (list, life, fade, round) => {
      projectGroundQuads(list, camera, vpW, vpH, focalX, focalY, horizonY, {
        maxDist: MARK_MAX_DIST,
        alphaOf: (m) => {
          const left = life - (this.time - m.born);
          return left <= 0 ? 0 : m.alpha * Math.min(1, left / fade);
        },
        round,
        minLight: 0,
      }, emit);
    };
    walk(this._marks, MARK_LIFE, MARK_FADE, false);
    walk(this._stains, STAIN_LIFE, STAIN_FADE, true);
  }

  /** Damage smoke and sparks in world space, same shape the renderers already draw for dust. */
  forEachParticle(emit) {
    const p = this._particle || (this._particle = {});
    for (const src of this._fx) {
      const t = clamp(src.life / src.maxLife, 0, 1);
      p.x = src.x;
      p.y = src.y;
      p.z = src.z;
      p.size = src.size;
      p.color = src.color;
      p.alpha = (src.alpha0 ?? 1) * t;
      emit(p);
    }
  }
}

const groundQuad = {}; // reused: emit() must not keep it

/**
 * Project quads lying on the ground (tyre marks, oil stains, POI rings) and hand each visible one
 * to emit(q), one reused quad: ax,ay / bx,by = the older end (left, right), cx,cy / dx,dy = the
 * newer end, screen px; z = view depth; wx,wy = world position; rgb, alpha; minLight = the least
 * share of daylight it is drawn with.
 * @param {{ x0, y0, x1, y1, x2, y2, x3, y3, za, zb, rgb }[]} list
 * @param {{ maxDist: number, alphaOf: (m) => number, round: boolean, minLight: number }} look
 */
export function projectGroundQuads(list, camera, vpW, vpH, focalX, focalY, horizonY, look, emit) {
  const fx = Math.cos(camera.angle);
  const fy = Math.sin(camera.angle);
  const kx = focalX / MODE7.fovScale;
  const cx = vpW * 0.5;
  const q = groundQuad;
  const depth = (x, y) => (x - camera.x) * fx + (y - camera.y) * fy;
  const sx = (x, y, z) => cx + ((-(x - camera.x) * fy + (y - camera.y) * fx) * kx) / z;
  const sy = (h, z) => horizonY + ((camera.z - h) * focalY) / z;
  for (const m of list) {
    const near = depth(m.x0, m.y0);
    if (near < 6 || near > look.maxDist) continue;
    let alpha = look.alphaOf(m);
    if (alpha <= 0) continue;
    const zb = depth(m.x1, m.y1);
    const zc = depth(m.x2, m.y2);
    const zd = depth(m.x3, m.y3);
    if (zb < 6 || zc < 6 || zd < 6) continue;
    q.ax = sx(m.x0, m.y0, near); q.ay = sy(m.za, near);
    q.bx = sx(m.x1, m.y1, zb); q.by = sy(m.za, zb);
    q.cx = sx(m.x2, m.y2, zc); q.cy = sy(m.zb, zc);
    q.dx = sx(m.x3, m.y3, zd); q.dy = sy(m.zb, zd);
    if (Math.max(q.ax, q.bx, q.cx, q.dx) < 0 || Math.min(q.ax, q.bx, q.cx, q.dx) > vpW) continue;
    if (Math.max(q.ay, q.by, q.cy, q.dy) < 0 || Math.min(q.ay, q.by, q.cy, q.dy) > vpH) continue;

    // Far marks are thinner than a pixel: draw them one pixel wide and fainter, not dotted.
    alpha *= Math.min(1, (look.maxDist - near) / 60);
    const lx = (q.cx + q.dx - q.ax - q.bx) * 0.5;
    const ly = (q.cy + q.dy - q.ay - q.by) * 0.5;
    const len = Math.hypot(lx, ly);
    if (len > 0.01) {
      const px = -ly / len;
      const py = lx / len;
      const across = ((q.bx + q.dx - q.ax - q.cx) * px + (q.by + q.dy - q.ay - q.cy) * py) * 0.5;
      const thick = Math.abs(across);
      if (thick < 1) {
        const grow = (1 - thick) * 0.5 * (across < 0 ? -1 : 1);
        q.ax -= px * grow; q.ay -= py * grow; q.cx -= px * grow; q.cy -= py * grow;
        q.bx += px * grow; q.by += py * grow; q.dx += px * grow; q.dy += py * grow;
        alpha *= Math.max(0.35, thick);
      }
    }
    if (alpha < 0.02) continue;
    q.z = (near + zb + zc + zd) * 0.25;
    q.wx = m.x0;
    q.wy = m.y0;
    q.rgb = m.rgb;
    q.alpha = alpha;
    q.round = look.round;
    q.minLight = look.minLight;
    emit(q);
  }
}

/**
 * Corners of a leaning, squashed sprite. Tyres stay on the ground line (WHEEL_V); the body above
 * the seam turns about the seam's centre; the strip between takes up the difference, like springs.
 * @param {number} cx  sprite centre x
 * @param {number} top  y of the unposed sprite's top edge
 * @returns {{ body: number[], lower: number[] }} each x,y of top-left, bottom-left, top-right, bottom-right
 */
export function posedSpriteCorners(pose, cx, top, w, h) {
  const halfW = w * 0.5 * pose.scaleX;
  const ground = top + h * WHEEL_V;
  const seam = ground - h * (WHEEL_V - SEAM_V) * pose.scaleY;
  const bodyH = h * SEAM_V * pose.scaleY;
  const cos = Math.cos(pose.roll);
  const sin = Math.sin(pose.roll);
  const sl = [cx - halfW * cos, seam - halfW * sin];
  const sr = [cx + halfW * cos, seam + halfW * sin];
  const ux = bodyH * sin;
  const uy = -bodyH * cos;
  const bottom = ground + h * (1 - WHEEL_V);
  return {
    body: [sl[0] + ux, sl[1] + uy, sl[0], sl[1], sr[0] + ux, sr[1] + uy, sr[0], sr[1]],
    lower: [sl[0], sl[1], cx - halfW, bottom, sr[0], sr[1], cx + halfW, bottom],
  };
}
