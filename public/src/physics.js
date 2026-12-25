// F-Zero-inspired arcade rallycross physics engine.
// Handles pavement vs. dirt/rock grip, L/R lean-drift, boost pads,
// shield/turbo energy, wall bounces, car-to-car collisions, and lap progress.

import { SURFACE_PHYSICS, TOTAL_LAPS, GEAR_RATIOS, DNF_REASONS, SPEED_TO_MPH, applyBuildToSpec, getVehicleHeight } from './config.js';
import { SURFACE_TYPES, SCENERY_TYPES } from './track-data.js';
import { driveSurfaceFor } from './track.js';
import { STRUCTURE_RACER_MARGIN, structurePushOut } from './structures.js';
import { dummyColorToHex } from './dummy-cars.js';
import { CONTACT_DROOP, ballisticZ, sweepTouchdown, groundGradient, removeNormalVelocity, landingDamage, landingScrub, GRAVITY, notifyLanding } from './sim/jump-predictor.js';
import {
  REQUIRED_SLOTS,
  OPTIONAL_SLOTS,
  PARTS_CATALOG,
  computeBuildStats,
  cloneBuildForRace,
  nextSeededRand,
  getInstalledPartsForSlot,
  compilePartHooksFromBuild,
  runSimHook,
} from './parts-data.js';

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Diagnostic causes for Balance Sim / Rig Lab. Does not change race rules. */
export const DAMAGE_CAUSES = {
  BOOST: 'boost',
  DRIFT: 'drift',
  OVERWEIGHT: 'overweight',
  ENGINE: 'engine',
  ROUGH: 'rough',
  FLANK: 'flank',
  LANDING: 'landing',
  WALL: 'wall',
  VEHICLE: 'vehicle',
  BOULDER: 'boulder',
  SCENERY: 'scenery',
};

let damageObserver = null;

export function setDamageObserver(fn) {
  damageObserver = typeof fn === 'function' ? fn : null;
}

function noteDamage(racer, cause, amount) {
  if (damageObserver && amount > 0) damageObserver(racer, cause, amount);
}

export { setLandingObserver } from './sim/jump-predictor.js';

/**
 * Water speed multiplier proportional to how deep the car is submerged (0 = dry/mud, 1 = fully under).
 */
export function computeWaterSpeedScale(submersionRatio) {
  const sub = clamp(submersionRatio || 0, 0, 1);
  return 1.0 - sub * 0.72;
}

/**
 * Slope variance that separates a smooth dirt groove from rippled mound flanks.
 * Steady climbs count less than cross-slope and sudden pitch changes.
 */
export function terrainRoughness(absLatSlope, pitchAngle, pitchChange) {
  return clamp(
    (absLatSlope || 0) * 1.15 +
      (pitchChange || 0) * 2.4 +
      Math.max(0, (pitchAngle || 0) - 0.08) * 0.55,
    0,
    1.6
  );
}

/** 4th gear converts a neutral engine into the rated-speed torque. */
export const RATED_GEAR_RATIO = 0.90;
/** 1st gear ratio. Launch accel for a neutral 4,600 lb car is calibrated to this. */
export const FIRST_GEAR_RATIO = 1.85;
/** Reverse is a shorter ratio than 1st. */
export const REVERSE_GEAR_RATIO = 2.35;
/** Flat torque points land as this much wheel torque at the normalized midpoint of 0. */
export const TORQUE_FLAT_SCALE = 0.40;
/** Power's direct influence on rated top speed (was 0.21). */
export const POWER_SPEED_COEFF = 0.40;
/** Weight's reduced direct exponent on rated top speed (was 0.28). */
export const WEIGHT_SPEED_EXP = 0.10;
/** Overweight rated top-speed penalty multiplier. */
export const OVERWEIGHT_SPEED_PENALTY = 0.28;
/** Fixed neutral reference speed (82 MPH = 192.1875 world u/s) for Power/Torque speed blending & aero drag. */
export const WHEEL_TORQUE_REF_SPEED = 192.1875;
/** Speed-dependent Power vs. Torque influence weights in wheelTorque(). */
export const POWER_INFLUENCE_LOW = 0.35;
export const POWER_INFLUENCE_HIGH = 1.00;
export const TORQUE_INFLUENCE_LOW = 1.50;
export const TORQUE_INFLUENCE_HIGH = 0.65;
/** Floor on normalized drive output so negative Power/Torque can never yield zero/negative thrust. */
export const MIN_DRIVE_OUTPUT = 0.25;
/** Rolling resistance, scaled by mass. Paid in every gear before the car can accelerate. */
export const ROLL_RESIST = 0.22;
/** Uphill grade resistance per unit of slope, scaled by mass. */
export const GRADE_RESIST = 1.85;
/** Extra dirt-mound resistance per unit of roughness above the groove floor. */
export const ROUGH_RESIST = 0.35;
/** High-speed aerodynamic resistance at WHEEL_TORQUE_REF_SPEED (scales with speed^2, mass-independent). */
export const AERO_RESIST_COEFF = 0.08;
/** How much positive flat torque raises the lugging floor in tall gears (3rd-5th). */
export const TORQUE_LUG_RELIEF = 0.25;
/** Maximum boosted gear cap fraction (prevents stacked 5th-gear * 1.25 runaway). */
export const BOOST_MAX_GEAR_CAP_FRAC = 1.42;
/** Maximum drift-boosted gear cap fraction. */
export const DRIFT_BOOST_MAX_GEAR_CAP_FRAC = 1.24;
/**
 * World units/s^2 per unit of net torque/weight.
 * Neutral 1st gear (ratio 1.85, no flat torque, weight 1) launches at 159.375 * 0.42.
 */
export const TORQUE_ACCEL_SCALE = (159.375 * 0.42) / (FIRST_GEAR_RATIO - ROLL_RESIST);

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
 * Continuous drift wear rate (Integrity/s), scaled by vehicle weight and mitigated by Wear Armor.
 */
export function computeDriftWearRate(weightFactor, speed, wearArmor = 0) {
  if (!(speed > DRIFT_WEAR_MIN_SPEED)) return 0;
  const speedScale = clamp(
    (speed - DRIFT_WEAR_MIN_SPEED) / (DRIFT_WEAR_FULL_SPEED - DRIFT_WEAR_MIN_SPEED),
    0,
    1
  );
  const weight = clamp(weightFactor ?? 1.0, 0.65, 1.85);
  const weightScale = Math.pow(weight / DRIFT_WEAR_REF_WEIGHT, DRIFT_WEAR_WEIGHT_EXP);
  const wearMitigation = 1.0 - clamp(wearArmor ?? 0, 0, 0.70);
  return DRIFT_WEAR_BASE_RATE * weightScale * speedScale * wearMitigation;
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

/** Low-lift vehicles bottom out on berms and hard landings. High lift soaks the hit. */
export function lowLiftVulnerability(liftFactor) {
  return 1.35 - clamp(liftFactor ?? 0.5, 0, 1) * 0.75;
}

/** Off-road camber pull. Light, low-lift cars slot into the groove; heavy lifted rigs do not. */
export function offroadCamberScale(liftFactor, weightFactor) {
  const lift = clamp(liftFactor ?? 0.5, 0, 1);
  const weight = clamp(weightFactor ?? 1, 0.65, 1.85);
  return clamp((1.15 - lift) / weight, 0.35, 1.40);
}

/**
 * Dirt speed, drag, and wear. A smooth groove stays near packed-dirt speed.
 * Rough mounds fall back to the lift curve and cost speed unless push is high.
 */
export function dirtResistance(liftFactor, roughness, push) {
  const lift = clamp(liftFactor ?? 0.5, 0, 1);
  const liftCurve = Math.pow(lift, 2.3);
  // Lift always sets dirt pace. A smooth groove is only a small bonus over the mounds.
  const moundSpeed = 0.40 + 0.48 * liftCurve;
  const grooveSpeed = moundSpeed + 0.08;
  const roughBlend = clamp(((roughness || 0) - 0.16) / 0.85, 0, 1);
  let speedMult = grooveSpeed + (moundSpeed - grooveSpeed) * roughBlend;
  const resistScale = clamp(Math.max(0, (roughness || 0) - 0.12) / Math.max(0.45, push || 0.45), 0, 1.15);
  speedMult *= 1 - resistScale * 0.18;
  speedMult = clamp(speedMult, 0.36, 0.92);
  return {
    speedMult,
    dragMult: 1 + resistScale * 0.75,
    wearPitch: 0.05 + Math.max(0, (roughness || 0) - 0.12) * 1.9,
  };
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
  suspension: 'SUSPENSION',
  axle: 'AXLE',
  frontBrakes: 'FRONT BRAKES',
  rearBrakes: 'REAR BRAKES',
  steering: 'STEERING',
  engine: 'ENGINE',
  tires: 'TIRES',
  transmission: 'TRANS',
  drivetrain: 'DRIVETRAIN',
};

function computeBrokenPartLabels(liveBuild, lostGear = null, tireDragSide = 0) {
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

/** Ground height used when spawning or resetting a car. */
export function restingHeightAt(track, x, y, heading = 0) {
  if (!track || typeof track.getHeightAt !== 'function') return 0;
  return track.getHeightAt(x, y);
}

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
    spec: vehicleSpec,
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
    drivetrainMode: vehicleSpec.drivetrainMode || '4WD',
    hasLightBar: Boolean(mergedCapabilities.ledLightBar || vehicleSpec.hasLightBar),
    hasCucarachaHorn: Boolean(mergedCapabilities.customHorn === 'la_cucaracha' || vehicleSpec.hasCucarachaHorn),
    hasSnorkel: Boolean(mergedCapabilities.deepWaterIntake || vehicleSpec.hasSnorkel),
    waterSubmersion: 0,
    surfacePace: 1,
    fourWdEngaged: vehicleSpec.drivetrainMode === '4WD',
    drivetrainCooldown: 0,
    gear: startGear,
    inReverse: false,
    rpm: startRpm,
    shiftCooldown: 0,
    headlightsOn: true,

    // Progressive single-part breakage state
    brokenPartUids: [],
    brokenPartLabels: computeBrokenPartLabels(liveBuild, lostGear, tireDragSide),
    brokenEvents: [],
    lostGear,
    tireDragSide,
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
    if (c.inst.uid && !racer.brokenPartUids.includes(c.inst.uid)) {
      racer.brokenPartUids.push(c.inst.uid);
    }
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
  racer.brokenPartLabels = computeBrokenPartLabels(racer.liveBuild, racer.lostGear, racer.tireDragSide);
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

/**
 * Progressive single-part breakage on < 0 integrity:
 * Breaks 1 random intact installed part (required or optional) using the racer's
 * deterministic seeded PRNG, restores 25 integrity (required) or 10 (optional),
 * recomputes live vehicle stats & mechanical failure flags, and queues a break event.
 * If no intact parts remain, officially wrecks the vehicle via explodeRacer().
 */
export function syncRacerBrokenParts(racer, brokenUids) {
  const known = new Set(racer.brokenPartUids || []);
  if (known.size === brokenUids.length && brokenUids.every((uid) => known.has(uid))) return;
  racer.brokenPartUids = [...brokenUids];
  if (!racer.liveBuild || !racer.liveBuild.parts) return;
  const broken = new Set(brokenUids);
  for (const installed of Object.values(racer.liveBuild.parts)) {
    for (const inst of Array.isArray(installed) ? installed : [installed]) {
      if (inst && inst.uid && broken.has(inst.uid)) inst.broken = true;
    }
  }
}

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
  const wasNoPower = Boolean(racer.spec && racer.spec.noPowerOutput);

  chosen.inst.broken = true;
  if (chosen.inst.uid && !racer.brokenPartUids.includes(chosen.inst.uid)) {
    racer.brokenPartUids.push(chosen.inst.uid);
  }

  // Restore 25 integrity for required parts, 10 integrity for optional parts
  const restoreIntegrity = chosen.isOptional ? 10 : 25;
  racer.integrity = restoreIntegrity;

  // Recompute live stats, hooks & mechanical failure flags from mutated build
  const newStats = computeBuildStats(racer.liveBuild, {
    cargoWeightLbs: racer.cargoWeightLbs || 0,
  });
  const newSpec = applyBuildToSpec(racer.baseSpec || racer.spec, newStats);
  racer.spec = newSpec;
  racer._partHooks = newStats._compiledHooks || compilePartHooksFromBuild(racer.liveBuild, PARTS_CATALOG, { includeCosmetic: true });
  racer.capabilities = { ...(newStats.capabilities || {}) };
  racer.drivetrainMode = newSpec.drivetrainMode;
  racer.hasLightBar = Boolean(newSpec.hasLightBar);
  racer.hasCucarachaHorn = Boolean(newSpec.hasCucarachaHorn);
  racer.hasSnorkel = Boolean(newSpec.hasSnorkel);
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
  if (newSpec.drivetrainMode !== 'SELECT_4WD' && newSpec.drivetrainMode !== 'SELECT_4LOW') {
    racer.fourWdEngaged = newSpec.drivetrainMode === '4WD' || newSpec.drivetrainMode === '4LOW';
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
  } else if (chosen.slotKey === 'axle') {
    detail = newSpec.noPowerOutput ? 'NO POWER • NO WEAR ARMOR' : 'NO WEAR ARMOR';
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
    detail = 'NO LIFT / LIFT ARMOR';
  } else if (chosen.isOptional) {
    detail = 'BENEFITS LOST (+10 INT)';
  }

  racer.brokenPartLabels = computeBrokenPartLabels(racer.liveBuild, racer.lostGear, racer.tireDragSide);

  racer.brokenEvents.push({
    uid: chosen.inst.uid || null,
    slotKey: chosen.slotKey,
    partId: chosen.inst.partId,
    partName: (def && def.name) || chosen.inst.partId,
    detail,
    isOptional: chosen.isOptional,
    restoreIntegrity,
    causedDead: Boolean(newSpec.noPowerOutput && !wasNoPower),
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
  const rawSurface = track.getSurfaceAt(racer.x, racer.y);
  racer.surface = rawSurface;
  // Ice / snow-storm overlays change the driven surface; getSurfaceAt stays the painted one.
  const surface = driveSurfaceFor(track, rawSurface);
  const surfCfg = SURFACE_PHYSICS[surface] || SURFACE_PHYSICS.OFFROAD;
  const prevGroundZ = track.getHeightAt(racer.x, racer.y);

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
    if (noPowerOutput || steeringBroken) {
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

  // Armor & overweight setup:
  //  - liftArmor: reduces dirt/rock lift damage (and lift-damage slowdown)
  //  - impactArmor: reduces wall, unclimbable hill, and car-to-car impact damage
  //  - wearArmor: reduces overweight wear damage, drift wear damage, and manual boost integrity drain
  const liftFactor = clamp(spec.liftFactor ?? 0.5, 0, 1);
  const liftArmor = clamp(spec.liftArmor ?? (liftFactor * 0.78), 0, 0.92);
  const impactArmor = clamp(spec.impactArmor ?? 0, 0, 0.70);
  const wearArmor = clamp(spec.wearArmor ?? 0, 0, 0.70);
  const liftMitigation = 1.0 - liftArmor;
  const impactMitigation = 1.0 - impactArmor;
  const wearMitigation = 1.0 - wearArmor;
  const overweightRatio = Math.max(0, spec.overweightRatio ?? 0);
  const weightWearMult = spec.weightWearMult ?? 1.0;

  let fatalDamageReason = null;
  const applyIntegrityDamage = (amount, reason, cause = null) => {
    if (noDamage || racer.finished || !(amount > 0)) return;
    let effAmount = amount;
    if (simHooks && simHooks.onDamageAndDurability) {
      const dmgRes = runSimHook(
        racer._partHooks,
        'onDamageAndDurability',
        { racer, track, dt, raceTime, surface, phase: 'integrityDamage', reason },
        { amount: effAmount, reason }
      );
      if (dmgRes && Number.isFinite(dmgRes.amount)) {
        effAmount = Math.max(0, dmgRes.amount);
      }
    }
    if (!(effAmount > 0)) return;
    const wasAlive = racer.integrity >= 0;
    racer.integrity -= effAmount;
    noteDamage(racer, cause || (reason === DNF_REASONS.WEAR ? DAMAGE_CAUSES.ROUGH : DAMAGE_CAUSES.WALL), effAmount);
    if (wasAlive && racer.integrity < 0) {
      fatalDamageReason = reason;
    }
  };

  // Drivetrain mode & mid-race Selectable 4WD toggle (2WD/RWD <-> 4WD)
  if (racer.drivetrainCooldown > 0) racer.drivetrainCooldown = Math.max(0, racer.drivetrainCooldown - dt);
  const baseDriveMode = spec.drivetrainMode || racer.drivetrainMode || '4WD';
  racer.drivetrainMode = baseDriveMode;
  if (baseDriveMode === 'SELECT_4WD' || baseDriveMode === 'SELECT_4LOW' || spec.selectableLockers) {
    if (input.toggle4wd && racer.drivetrainCooldown <= 0) {
      racer.fourWdEngaged = !racer.fourWdEngaged;
      racer.lockersEngaged = racer.fourWdEngaged;
      racer.drivetrainCooldown = 0.15;
    }
  } else {
    racer.fourWdEngaged = baseDriveMode === '4WD' || baseDriveMode === '4LOW';
  }
  let activeDrive = baseDriveMode;
  if (baseDriveMode === 'SELECT_4WD') activeDrive = racer.fourWdEngaged ? '4WD' : 'RWD';
  if (baseDriveMode === 'SELECT_4LOW') activeDrive = racer.fourWdEngaged ? '4LOW' : '4WD';

  // Manual F-Zero turbo boost (consumes Integrity, mitigated by Wear Armor;
  // disabled while airborne, on Pit Strips, at low Integrity, or with no power output!)
  racer.manualBoosting = false;
  const onPitStrip = surface === SURFACE_TYPES.PIT_STRIP;
  if (!racer.airborne && !noPowerOutput && input.boost && !onPitStrip && racer.integrity > LOW_INTEGRITY_ACTION_FLOOR && !racer.finished) {
    racer.manualBoosting = true;
    // Weight raises boost cost (physics-return Phase 2).
    const boostWeightScale = clamp(spec.weightFactor ?? 1.0, 0.65, 1.60);
    let boostDrainRate = MANUAL_BOOST_WEAR_RATE * wearMitigation * boostWeightScale;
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
    const boostApplied = Math.min(racer.integrity, boostDrainRate * dt);
    racer.integrity = Math.max(0, racer.integrity - boostDrainRate * dt);
    noteDamage(racer, DAMAGE_CAUSES.BOOST, boostApplied);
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
    const driftWearRate = computeDriftWearRate(spec.weightFactor ?? 1.0, racer.speed, wearArmor) * driveDriftWearMult;
    const driftApplied = Math.min(racer.integrity, driftWearRate * dt);
    racer.integrity = Math.max(0, racer.integrity - driftWearRate * dt);
    noteDamage(racer, DAMAGE_CAUSES.DRIFT, driftApplied);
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

  const isBoosting = !racer.airborne && (racer.boostTimer > 0 || racer.manualBoosting) && !onPitStrip;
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

  // Surface-aware turning (physics-return Phase 2):
  //  - Pavement / Boost / Pit: Handling only
  //  - Dirt Track: mostly Handling, some Traction (cars / some compacts want this line)
  //  - Dirt / Rough / Rocky: Traction only
  //  - Mud / ice / snow-mud: Traction, no Handling, low lateral friction
  //  - Grass: neither Handling nor Traction
  // Lift no longer turns the car; it still reduces terrain and fall damage.
  const baseHandlingFactor = spec.handlingFactor ?? 1.0;
  const baseTractionFactor = spec.tractionFactor ?? spec.handlingFactor ?? 1.0;
  let frontBrakeFactor = clamp(spec.frontBrakeFactor ?? 1.0, 0.65, 1.35);
  let rearBrakeFactor = clamp(spec.rearBrakeFactor ?? 1.0, 0.65, 1.35);
  const isDirtLike = surface === SURFACE_TYPES.DIRT || surface === SURFACE_TYPES.OFFROAD;
  const isDirtTrack = surface === SURFACE_TYPES.DIRT_TRACK;
  const isRocks = surface === SURFACE_TYPES.ROCKS;
  const carHeight = getVehicleHeight(spec);
  const waterLevel = track.getWaterLevelAt ? track.getWaterLevelAt(racer.x, racer.y) : -1;
  const submergedDepth = waterLevel >= 0 ? Math.max(0, waterLevel - racer.z) : 0;
  const submersionRatio = carHeight > 0 ? submergedDepth / carHeight : 0;
  racer.waterSubmersion = clamp(submersionRatio, 0, 1.5);
  const isIce = surface === SURFACE_TYPES.ICE;
  const isWater = surface === SURFACE_TYPES.WATER && submergedDepth > 0;
  const isMud = surface === SURFACE_TYPES.MUD || isWater || isIce;
  const isGrass = surface === SURFACE_TYPES.GRASS;
  const isPavedSurface =
    surface === SURFACE_TYPES.PAVEMENT ||
    surface === SURFACE_TYPES.START_FINISH ||
    surface === SURFACE_TYPES.BOOST ||
    surface === SURFACE_TYPES.PIT_STRIP;
  const isWetPavement = Boolean(track && track.isRain) && isPavedSurface;

  let effHandlingFactor = baseHandlingFactor;
  if (isGrass) {
    effHandlingFactor = 0.72;
  } else if (isMud) {
    const mudBonus = spec.mudGrip ? 1.18 : 1.0;
    const lockerBonus = spec.selectableLockers && racer.lockersEngaged ? 1.12 : 1.0;
    effHandlingFactor = clamp(baseTractionFactor * mudBonus * lockerBonus, 0.45, 1.75);
  } else if (isDirtTrack) {
    // Mostly Handling, a little Traction: street cars still want the dirt trail.
    effHandlingFactor = clamp(baseHandlingFactor * 0.75 + baseTractionFactor * 0.25, 0.35, 1.65);
  } else if (isDirtLike || isRocks) {
    effHandlingFactor = clamp(baseTractionFactor, 0.45, 1.65);
  } else if (isWetPavement) {
    effHandlingFactor = clamp(baseHandlingFactor * wetPavementHandlingMult(spec.weightFactor ?? 1.0), 0.45, 1.65);
  }
  let effLateralGrip = isWetPavement ? surfCfg.lateralGrip * WET_PAVEMENT_GRIP_MULT : surfCfg.lateralGrip;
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
  // Keep the overhaul rule: no turning in place. Yaw authority is 0 at standstill and full by ~20 MPH.
  const speedRatio = oldSpeed < 1.5 ? 0 : clamp(oldSpeed / 48, 0, 1.0);
  const highSpeedNorm = clamp(racer.speed / 211, 0, 1.30);
  const excessSpeed = Math.max(0, highSpeedNorm - 0.18);
  let speedPenaltyRate = 1.65 / Math.pow(clamp(effHandlingFactor, 0.45, 1.65), 1.15);
  if (activeDrive === 'FWD' && input.throttle > 0.2 && !driftActive) {
    // FWD throttle understeer: accelerating through corners widens turn radius
    speedPenaltyRate *= 1.24;
  } else if ((activeDrive === '4WD' || activeDrive === '4LOW') && isPavedSurface) {
    // Locked 4WD pavement bind: wider turning radius on high-grip asphalt
    speedPenaltyRate *= 1.26;
  }
  const speedTurnMult = driftActive
    ? clamp(1 / (1 + excessSpeed * speedPenaltyRate * 0.22), 0.72, 1.0)
    : clamp(1 / (1 + excessSpeed * speedPenaltyRate), 0.28, 1.0);
  const grassUndersteerScale = activeDrive === 'FWD' ? 0.29 : 0.58;
  const grassHighSpeedUndersteer = (!racer.airborne && isGrass && highSpeedNorm > 0.35)
    ? clamp(1.0 - (highSpeedNorm - 0.35) * grassUndersteerScale, 0.48, 1.0)
    : 1.0;
  const understeerMult = speedTurnMult * grassHighSpeedUndersteer;
  // Gentle trail-brake turn-in when straight; fades out as lateral slip grows so regular braking doesn't worsen oversteer
  const slipFade = 1.0 - clamp((Math.abs(oldLatSpeed) - 10) / 25, 0, 1);
  const trailBrakeTurnBonus = (!racer.airborne && !driftActive && effBrakeInput > 0 && oldFwdSpeed > 25)
    ? (1.0 + effBrakeInput * 0.10 * slipFade)
    : 1.0;
  const rawDriftTurnBonus =
    activeDrive === 'FWD' ? 1.28 :
    (activeDrive === '4WD' || activeDrive === '4LOW') ? 1.38 :
    activeDrive === 'AWD' ? 1.58 :
    1.75;
  const rearDriftTurnScale = 0.88 + 0.14 * rearBrakeFactor;
  const driftTurnBonus = (!racer.airborne && driftActive) ? rawDriftTurnBonus * rearDriftTurnScale : 1.0;
  const driveTurnMult =
    activeDrive === 'RWD' ? 1.04 :
    ((activeDrive === '4WD' || activeDrive === '4LOW') && isPavedSurface) ? 0.90 :
    1.0;
  const airControlMult = racer.airborne ? 0.24 : (surfCfg.steerMult ?? 1.0);
  const steerDir = oldFwdSpeed < -12.5 ? -1 : 1;
  const handlingTurnScale = effHandlingFactor / Math.max(0.4, baseHandlingFactor);
  const turnRate = spec.handling * handlingTurnScale * driveTurnMult * driftTurnBonus * trailBrakeTurnBonus * understeerMult * speedRatio * airControlMult;

  // Steering lock (broken steering) & broken tire pull (drags car to one random side)
  const manualSteer = steeringBroken ? (racer.stuckSteer ?? 0) : (input.steer ?? 0);
  let effectiveSteer = manualSteer;
  if (tiresBroken && racer.tireDragSide !== 0 && !racer.airborne && oldSpeed > 6) {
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
  const leanInput = Number(input.lean) || 0;
  const dHeading = (effectiveSteer * turnRate + leanInput * 0.6 * airControlMult) * headingSteerDir * dt;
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
  if (!racer.airborne && oldFwdSpeed > 19) {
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
  if (!racer.airborne && driftActive && racer.speed > 59.5) {
    const kickMult =
      activeDrive === 'RWD' ? 1.08 :
      activeDrive === 'AWD' ? 0.72 :
      (activeDrive === '4WD' || activeDrive === '4LOW') ? 0.55 :
      0.45;
    const instabilityMult =
      activeDrive === 'RWD' ? 1.0 :
      activeDrive === 'AWD' ? 0.60 :
      (activeDrive === '4WD' || activeDrive === '4LOW') ? 0.55 :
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
  if (!racer.airborne && !driftActive && effBrakeInput > 0 && Math.abs(latSpeed) > 10 && fwdSpeed > 20) {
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
    const targetVisualYaw = clamp(effectiveSteer * 0.24 + leanInput * 0.20 - slipAngle * 0.85, -0.72, 0.72);
  racer.visualYaw += (targetVisualYaw - racer.visualYaw) * Math.min(1, 11 * dt);

  // --- Transmission & Tachometer (Manual 5-Speed, Auto 4-Speed, or Overdrive Auto 5-Speed) ---
  if (racer.shiftCooldown > 0) racer.shiftCooldown = Math.max(0, racer.shiftCooldown - dt);
  const isManualTrans = racer.transmission === 'MANUAL';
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
        racer.shiftCooldown = 0.06;
      }
    } else if (input.shiftDown && racer.shiftCooldown <= 0) {
      const nextG = nextValidManualGear(racer.gear, -1, racer.lostGear, maxGears);
      if (nextG !== racer.gear && (nextG > 0 || oldFwdSpeed <= 20)) {
        racer.gear = nextG;
        racer.shiftCooldown = 0.06;
      }
    }
  } else if (!racer.airborne && racer.shiftCooldown <= 0) {
    // Automatic transmission: upshift near redline (only enter 5th overdrive on flat/downhill straights if equipped),
    // downshift when slowing, climbing grades, or dropping out of overdrive powerband
    const upshiftRpm = racer.gear === 4 ? 0.95 : 0.91;
    const canEnterOverdrive = racer.gear < 4 || racer.prevFwdSlope < 0.04;
    if (racer.rpm > upshiftRpm && racer.gear < maxGears && oldFwdSpeed > 24 && canEnterOverdrive) {
      racer.gear += 1;
      racer.shiftCooldown = 0.22;
    } else if (
      racer.gear > 1 &&
      (
        racer.rpm < 0.44 ||
        (racer.gear === 5 && (racer.rpm < 0.62 || racer.prevFwdSlope > 0.06)) ||
        (racer.prevFwdSlope > 0.16 && racer.rpm < 0.60)
      )
    ) {
      racer.gear -= 1;
      racer.shiftCooldown = 0.22;
    }
  }
  const gearCfg = GEAR_RATIOS[clamp(racer.gear - 1, 0, GEAR_RATIOS.length - 1)];
  racer.inReverse = isManualTrans ? (racer.gear === 0) : false;
  let isReversing = false;

  if (racer.airborne) {
    // Airborne horizontal physics: minimal air drag, no surface slowdown, and no mid-air boost thrust
    // (boost increases engine power, which only drives the vehicle when wheels are grounded).
    const airDrag = input.brake > 0 ? 0.22 : 0.08;
    fwdSpeed -= fwdSpeed * airDrag * dt;
    latSpeed *= Math.exp(-0.9 * dt);
  } else {
    // Grounded acceleration, braking, lift damage, slope gravity & boost.
    // The gearbox converts speed-blended Power & Torque into wheel torque.
    // Boost adds full-authority engine power through the gearbox so acceleration,
    // climb push, and dirt push scale naturally with gearing, mass, and traction.
    const baseEnginePower = spec.enginePower ?? spec.powerFactor ?? 1.0;
    const isDriftBoosting = isBoosting && driftActive;
    const boostPowerMult = isBoosting ? (isDriftBoosting ? DRIFT_BOOST_POWER_MULT : BOOST_POWER_MULT) : 1.0;
    const torqueFlat = spec.torqueFlat ?? 0;
    const weightFactor = clamp(spec.weightFactor ?? 1.0, 0.65, 1.85);
    const mass = effectiveMass(weightFactor, spec.overweightRatio ?? 0);
    const boostWheelBonus = isBoosting
      ? gearCfg.torqueMult * (boostPowerMult - 1) * baseEnginePower
      : 0;
    let gearWheel = wheelTorque(baseEnginePower, torqueFlat, gearCfg.torqueMult, fwdSpeed) + boostWheelBonus;
    let climbWheel = wheelTorque(baseEnginePower, torqueFlat, gearCfg.torqueMult, Math.min(Math.max(0, fwdSpeed), 40)) + boostWheelBonus;
    if (simHooks && simHooks.onPowerAndTorque) {
      const ptRes = runSimHook(
        racer._partHooks,
        'onPowerAndTorque',
        { racer, input, track, dt, raceTime, surface, gear: racer.gear, rpm: racer.rpm, isBoosting, gearRatio: gearCfg.torqueMult, forwardSpeed: fwdSpeed },
        { enginePower: baseEnginePower, torqueFlat, gearWheel, climbWheel }
      );
      if (ptRes) {
        if (Number.isFinite(ptRes.gearWheel)) gearWheel = Math.max(0, ptRes.gearWheel);
        if (Number.isFinite(ptRes.climbWheel)) climbWheel = Math.max(0, ptRes.climbWheel);
      }
    }
    const push = gearWheel / mass;
    const climbPush = climbWheel / mass;
    const isOffroadSurface =
      surface === SURFACE_TYPES.DIRT ||
      surface === SURFACE_TYPES.DIRT_TRACK ||
      surface === SURFACE_TYPES.ROCKS ||
      surface === SURFACE_TYPES.OFFROAD;
    const isPavedClimb =
      surface === SURFACE_TYPES.PAVEMENT ||
      surface === SURFACE_TYPES.START_FINISH ||
      surface === SURFACE_TYPES.BOOST ||
      surface === SURFACE_TYPES.PIT_STRIP;

    // Sample terrain slope early so dirt/rock lift damage can use pitch angle & rate!
    const fwdSlope = track.getSlopeAlong(racer.x, racer.y, nfx, nfy, 3.0);
    const clampedSlope = clamp(fwdSlope, -0.85, 0.85);
    const aheadHeight = track.getHeightAt(racer.x + nfx * 3.5, racer.y + nfy * 3.5);
    const stepSlope = (aheadHeight - racer.z) / 3.5;
    const latSlope = track.getSlopeAlong(racer.x, racer.y, nrx, nry, 3.0);
    const pitchAngle = Math.abs(clampedSlope);
    const pitchChange = Math.max(0, Math.abs(clampedSlope - racer.prevFwdSlope) - 0.04);
    const rawRoughness = terrainRoughness(Math.abs(latSlope), pitchAngle, pitchChange);
    const driveRoughScale = (activeDrive === '4WD' || activeDrive === '4LOW') ? 0.78 : (activeDrive === 'AWD' ? 0.90 : 1.0);
    const roughness = surface === SURFACE_TYPES.DIRT ? rawRoughness * driveRoughScale : rawRoughness;

    let surfSpeedMult = surfCfg.speedMult;
    let surfAccelMult = surfCfg.accelMult;
    let surfDrag = surfCfg.drag;

    // Water behaves as mud, but cuts speed proportionally to how deep the car is submerged
    if (isWater) {
      const clampedSub = clamp(submersionRatio, 0, 1);
      surfSpeedMult *= computeWaterSpeedScale(clampedSub);
      surfAccelMult *= Math.max(0.45, 1.0 - clampedSub * 0.50);
      surfDrag *= 1.0 + clampedSub * 2.2;
    }

    // Drivetrain traction scaling on loose/off-road surfaces
    if (isOffroadSurface || isMud) {
      if ((activeDrive === '4WD' || activeDrive === '4LOW')) surfAccelMult *= 1.16;
      else if (activeDrive === 'AWD') surfAccelMult *= 1.08;
      else if (activeDrive === 'FWD') surfAccelMult *= 0.93;
      else if (activeDrive === 'RWD') surfAccelMult *= (surface === SURFACE_TYPES.DIRT ? 0.93 : 0.88);
    } else if (isGrass) {
      if (activeDrive === 'AWD' || (activeDrive === '4WD' || activeDrive === '4LOW')) surfAccelMult *= 1.08;
      else if (activeDrive === 'FWD') surfAccelMult *= 0.95;
      else if (activeDrive === 'RWD') surfAccelMult *= 0.88;
    }

    // Dirt & Rocks:
    //  - Lift Damage is decoupled from surface speed: depends on speed/distance travelled,
    //    terrain pitch angle, and Lift Armor (Rocks double dirt's lift damage).
    //  - Surface speed & drag depend directly on Lift: higher-lift cars go over dirt/rocks faster!
    //  - Mud has zero lift damage (only low friction + full lift handling bonuses).
    if (isOffroadSurface) {
      const surfaceLiftMult = (isRocks || surface === SURFACE_TYPES.OFFROAD) ? 2.0 : 1.0;
      const dLift = liftFactor - 0.5;
      const liftCurve = Math.pow(liftFactor, 2.3);
      let minLiftMult;
      let maxLiftMult;
      if (isRocks) {
        minLiftMult = 0.38;
        maxLiftMult = 1.12;
      } else if (surface === SURFACE_TYPES.OFFROAD) {
        minLiftMult = 0.40;
        maxLiftMult = 1.10;
      } else {
        minLiftMult = 0.58;
        maxLiftMult = 1.18;
      }

      // Groove floor is packed and fast. Mound flanks keep the lift curve and need torque.
      // Rocks and off-track shoulders stay fully lift-gated.
      let wearPitch = 0.55 + pitchAngle * 3.0 + pitchChange * 1.8;
      if (surface === SURFACE_TYPES.DIRT || surface === SURFACE_TYPES.DIRT_TRACK) {
        // Dirt Track uses the same pace loss as Dirt so cars are not too fast off pavement.
        const dirt = dirtResistance(liftFactor, roughness, push);
        surfSpeedMult = dirt.speedMult;
        wearPitch = surface === SURFACE_TYPES.DIRT_TRACK ? 0 : dirt.wearPitch;
        surfDrag = Math.max(0.32, surfDrag * (1.0 - dLift * 0.95) * dirt.dragMult);
      } else {
        surfSpeedMult = minLiftMult + (maxLiftMult - minLiftMult) * liftCurve;
        surfDrag = Math.max(0.32, surfDrag * (1.0 - dLift * 0.95));
      }
      surfAccelMult = clamp(surfAccelMult * (1.0 + dLift * 0.85), 0.58, 1.48);

      // High-torque rigs retain slightly better momentum through rough off-road surfaces
      const torqueDragRelief = clamp((push - 0.90) * 0.16, 0, 0.18);
      surfDrag = Math.max(0.30, surfDrag * (1.0 - torqueDragRelief));

      if (racer.speed > 18 && surface !== SURFACE_TYPES.DIRT_TRACK) {
        const speedNorm = clamp(racer.speed / 172, 0, 1.4);
        // Steep speed exponent so slowing down genuinely minimizes lift damage, while blasting fast punishes low-lift builds
        const speedDistFactor = Math.pow(speedNorm, 1.85);
        const liftDamageRate = 6.8 * surfaceLiftMult * speedDistFactor * wearPitch * liftMitigation;
        applyIntegrityDamage(liftDamageRate * dt, DNF_REASONS.WEAR, DAMAGE_CAUSES.ROUGH);
      }
    }

    // Soften mud drag modestly for high-torque rigs (without eliminating mud slip/Lift advantage)
    if (isMud) {
      const mudTorqueRelief = clamp((push - 0.90) * 0.14, 0, 0.16);
      surfDrag = Math.max(0.50, surfDrag * (1.0 - mudTorqueRelief));
    }

    if (simHooks && simHooks.onSuspensionAndTerrain) {
      const stRes = runSimHook(
        racer._partHooks,
        'onSuspensionAndTerrain',
        { racer, input, track, dt, raceTime, surface, liftFactor, roughness, submersionRatio, isMud, isWater, isOffroadSurface },
        { phase: 'surface', surfSpeedMult, surfAccelMult, surfDrag }
      );
      if (stRes) {
        if (Number.isFinite(stRes.surfSpeedMult)) surfSpeedMult = Math.max(0.05, stRes.surfSpeedMult);
        if (Number.isFinite(stRes.surfAccelMult)) surfAccelMult = Math.max(0.05, stRes.surfAccelMult);
        if (Number.isFinite(stRes.surfDrag)) surfDrag = Math.max(0.05, stRes.surfDrag);
      }
    }

    // Gear top-speed ceiling & acceleration curve (lugging penalty if too high a gear at low RPM)
    const steerMag = Math.abs(effectiveSteer);
    // Higher effective handling maintains more forward (nose) momentum through both normal turns and drifts!
    const turnMomentumAssist = effHandlingQuality * (driftActive ? 0.88 : 0.68);
    const cornerSpeedCapMult = 1.0 - steerMag * 0.09 * (1.0 - turnMomentumAssist);

    // Dirt / dirt-track pace eases in over a short time. Extra throttle does not deepen the slowdown.
    const paceTarget = surfSpeedMult;
    if (!Number.isFinite(racer.surfacePace)) racer.surfacePace = 1;
    const paceTau = paceTarget < racer.surfacePace ? 0.40 : 0.22;
    racer.surfacePace += (paceTarget - racer.surfacePace) * (1 - Math.exp(-dt / paceTau));
    surfSpeedMult = racer.surfacePace;

    const surfaceTopSpd = spec.topSpeed * surfSpeedMult * cornerSpeedCapMult;
    const gearCapSpd = spec.topSpeed * gearCfg.maxSpeedFrac * cornerSpeedCapMult;
    // On pavement/boost (surfSpeedMult >= 1.0), 5th-gear overdrive can pull past rated 4th-gear topSpeed up to gearCapSpd * surfSpeedMult.
    // On slower off-road surfaces (surfSpeedMult < 1.0), cap by surfaceTopSpd without trapping lower gears!
    let maxSpd = surfSpeedMult >= 1.0
      ? gearCapSpd * surfSpeedMult
      : Math.min(gearCapSpd, surfaceTopSpd);
    let activeGearCap = gearCapSpd;
    const minPowerRpm = racer.gear >= 5 ? 0.60 : (racer.gear === 4 ? 0.48 : 0.34);
    const lugFloor = clamp(0.40 + Math.max(0, torqueFlat) * TORQUE_LUG_RELIEF, 0.40, 0.65);
    const lugMult = (racer.gear >= 3 && racer.rpm < minPowerRpm)
      ? clamp(lugFloor + (racer.rpm / minPowerRpm) * (1.0 - lugFloor), lugFloor, 1.0)
      : 1.0;
    // Progressive upper-RPM taper so gears wind out naturally under all-or-nothing throttle
    const gearProg = clamp(Math.max(0, fwdSpeed) / Math.max(1, maxSpd), 0, 1);
    const powerCurve = 1.0 - 0.28 * gearProg * gearProg;
    const onDirt = surface === SURFACE_TYPES.DIRT;
    const delivered = noPowerOutput ? 0 : (gearWheel * surfAccelMult);
    const resistance = driveResistance({
      weight: mass,
      slope: clampedSlope,
      roughness,
      onDirt,
      forwardSpeed: fwdSpeed,
    });
    let accel = noPowerOutput ? 0 : (torqueAccel(delivered, resistance, mass) * lugMult * powerCurve);
    if (isBoosting) {
      const boostCapFrac = isDriftBoosting
        ? Math.min(DRIFT_BOOST_MAX_GEAR_CAP_FRAC, gearCfg.maxSpeedFrac * 1.12)
        : Math.min(BOOST_MAX_GEAR_CAP_FRAC, gearCfg.maxSpeedFrac * 1.25);
      const boostMaxMult = isDriftBoosting ? 1.10 : 1.22;
      activeGearCap = spec.topSpeed * boostCapFrac;
      maxSpd = Math.max(maxSpd * boostMaxMult, spec.topSpeed * surfSpeedMult * boostCapFrac);
    }

    if (simHooks && simHooks.onAccelAndTopSpeed) {
      const asRes = runSimHook(
        racer._partHooks,
        'onAccelAndTopSpeed',
        { racer, input, track, dt, raceTime, surface, gear: racer.gear, isBoosting, isDriftBoosting },
        { accel, maxSpd, activeGearCap }
      );
      if (asRes) {
        if (Number.isFinite(asRes.accel)) accel = Math.max(0, asRes.accel);
        if (Number.isFinite(asRes.maxSpd)) maxSpd = Math.max(1, asRes.maxSpd);
        if (Number.isFinite(asRes.activeGearCap)) activeGearCap = Math.max(1, asRes.activeGearCap);
      }
    }

    // Cap forward acceleration by total speed so lateral slip cannot stack orthogonally with
    // forward throttle/boost to exceed maxSpd (especially while drifting + boosting).
    const maxFwdForTotalSpeed = Math.sqrt(Math.max(0, maxSpd * maxSpd - latSpeed * latSpeed));

    const effectiveThrottle = noPowerOutput
      ? 0
      : (isBoosting && !racer.inReverse && input.brake <= 0 ? Math.max(input.throttle, 1) : input.throttle);
    let reverseAccel = 0;
    let reverseShortfall = 0;
    const weightBrakeMult = Math.pow(1 / weightFactor, 1.15) / Math.max(1.0, Math.sqrt(weightWearMult));
    const handlingBrakeMult = clamp(0.75 + effHandlingFactor * 0.25, 0.75, 1.15);
    const grassBrakePenalty = isGrass ? (0.72 / (1.0 + highSpeedNorm * 0.95)) : 1.0;
    const wetPaveBrakePenalty = isWetPavement ? WET_PAVEMENT_BRAKE_MULT : 1.0;
    const baseBrakePower = (spec.baseAccel ?? 159.375) * surfAccelMult * weightBrakeMult * handlingBrakeMult * grassBrakePenalty * wetPaveBrakePenalty;

    const applyReverseDrive = (driveInput) => {
      isReversing = true;
      racer.inReverse = true;
      const revSpd = Math.max(0, -fwdSpeed);
      const revWheel = wheelTorque(baseEnginePower, torqueFlat, REVERSE_GEAR_RATIO, revSpd);
      const revSurfMult = Math.max(0.72, surfAccelMult);
      const revResist = driveResistance({
        weight: mass,
        slope: Math.max(0, -clampedSlope),
        roughness,
        onDirt,
        forwardSpeed: revSpd,
      });
      const revProg = clamp(Math.max(0, -fwdSpeed) / 61, 0, 1);
      const revPowerCurve = 1.0 - 0.18 * revProg * revProg;
      reverseAccel = torqueAccel(revWheel * revSurfMult, revResist, mass) * revPowerCurve;
      reverseShortfall = Math.max(0, revResist - revWheel * revSurfMult) / mass * TORQUE_ACCEL_SCALE;
      fwdSpeed -= driveInput * reverseAccel * dt;
    };

    if (input.brake > 0) {
      // Regular braking always takes priority over throttle (supports pressing B while thumb is still on A).
      // Softer progressive deceleration scaled primarily by Front Brakes and Vehicle Weight.
      // Disabled when Front Brakes are broken (frontBrakesBroken -> effBrakeInput === 0).
      // Intentional exception to the c89c504 restore: keep the overhaul weaker brakes.
      const brakePower = baseBrakePower * frontBrakeFactor * 0.5;
      if (fwdSpeed > 12.5) {
        if (effBrakeInput > 0) {
          const speedBrakeTaper = 0.65 + 0.35 * clamp(fwdSpeed / 110, 0, 1);
          const oversteerBrakeRelief = (!driftActive && Math.abs(latSpeed) > 12)
            ? (1.0 - clamp((Math.abs(latSpeed) - 12) / 50, 0, 1) * 0.38)
            : 1.0;
          fwdSpeed -= effBrakeInput * brakePower * 0.62 * speedBrakeTaper * oversteerBrakeRelief * dt;
        }
      } else if (isManualTrans || effectiveThrottle > 0 || noPowerOutput) {
        // Brake to a stop (forward or backward) without engaging reverse
        if (effBrakeInput > 0) {
          if (fwdSpeed > 0) {
            fwdSpeed = Math.max(0, fwdSpeed - effBrakeInput * brakePower * 0.55 * dt);
          } else if (fwdSpeed < 0) {
            fwdSpeed = Math.min(0, fwdSpeed + effBrakeInput * brakePower * 0.55 * dt);
          }
        }
      } else {
        // Automatic transmission: holding Brake at low/zero speed engages high-torque reverse gear
        applyReverseDrive(input.brake);
      }
    } else if (effectiveThrottle > 0) {
      if (isManualTrans && racer.gear === 0) {
        // Manual transmission shifted into R: throttle drives in reverse
        applyReverseDrive(effectiveThrottle);
      } else {
        // 1st gear crawls when torque is close to the grade. A no-torque car still stalls.
        const gradeResist = Math.max(0, clampedSlope) * GRADE_RESIST * mass;
        const liftClearanceEarly = (liftFactor - 0.5) * 0.22;
        const paveClimbBonusEarly = isPavedClimb ? 0.20 : 0;
        const driveClimbBonusEarly = (activeDrive === '4WD' || activeDrive === '4LOW') ? 0.08 : 0;
        const climbLimit = Math.max(0.42, 0.36 + clamp(climbPush, 0.55, 1.75) * 0.28 + liftClearanceEarly + paveClimbBonusEarly + driveClimbBonusEarly);
        if (
          racer.gear === 1 &&
          fwdSpeed < 24 &&
          clampedSlope > 0.02 &&
          stepSlope <= climbLimit &&
          delivered > gradeResist * 0.45 &&
          delivered < gradeResist * 1.25
        ) {
          const crawl = torqueAccel(delivered, resistance - gradeResist, mass) * lugMult * powerCurve * 0.35;
          accel = Math.max(accel, crawl);
        }
        if (fwdSpeed < maxFwdForTotalSpeed) {
          fwdSpeed = Math.min(maxFwdForTotalSpeed, fwdSpeed + effectiveThrottle * accel * dt);
        } else if (fwdSpeed > activeGearCap) {
          // Soft rev-limiter engine braking when over the current gear's speed cap
          fwdSpeed -= (fwdSpeed - activeGearCap) * 5.2 * dt;
        } else if (fwdSpeed > maxSpd) {
          // Carrying momentum onto a slower surface (e.g. pavement -> dirt): bleed speed gradually
          const surfaceBleedRate = Math.max(0.75, surfDrag * 0.90);
          fwdSpeed -= (fwdSpeed - maxSpd) * surfaceBleedRate * dt;
        }
      }
    }

    // Light rear-brake speed scrub when pulling the handbrake/drift at speed without regular brake
    if (driftActive && input.brake <= 0 && fwdSpeed > 32) {
      const rearScrubMult = effectiveThrottle > 0 ? 0.10 : 0.22;
      fwdSpeed = Math.max(20, fwdSpeed - baseBrakePower * rearBrakeFactor * rearScrubMult * dt);
    }

    // Grade is already inside drive torque. Coasting still rolls back down the hill.
    // A throttle that comes up short rolls back only by the missing torque, so a near-miss
    // can downshift instead of being thrown down the grade. Downhill still pulls forward.
    if (clampedSlope > 0.02) {
      const driving = effectiveThrottle > 0 && input.brake <= 0 && !isReversing;
      if (!driving) {
        fwdSpeed -= clampedSlope * 148.0 * dt;
      } else if (accel <= 1) {
        const shortfall = Math.max(0, resistance - delivered) / mass * TORQUE_ACCEL_SCALE;
        fwdSpeed -= shortfall * dt;
      }
    } else if (clampedSlope < -0.02) {
      const downhillSlope = -clampedSlope;
      if (!isReversing) {
        fwdSpeed += downhillSlope * 116.0 * dt;
      } else if (reverseAccel <= 0.5) {
        fwdSpeed += Math.max(downhillSlope * 116.0, reverseShortfall) * dt;
      }
    }

    // 2) Very sudden steep inclines/ledges stall the car if wheel torque cannot clear them.
    // Terrain impacts use low-lift vulnerability (not vehicle weight). Barrier walls stay weight-scaled.
    const liftClearance = (liftFactor - 0.5) * 0.22;
    const paveClimbBonus = isPavedClimb ? 0.20 : 0;
    const driveClimbBonus = (activeDrive === '4WD' || activeDrive === '4LOW') ? 0.08 : 0;
    const maxClimbSlope = Math.max(0.42, 0.36 + clamp(climbPush, 0.55, 1.75) * 0.28 + liftClearance + paveClimbBonus + driveClimbBonus);
    const terrainVuln = lowLiftVulnerability(liftFactor);
    if (stepSlope > maxClimbSlope && fwdSpeed > 0) {
      const excess = stepSlope - maxClimbSlope;
      if (racer.inclineDamageCooldown <= 0 && fwdSpeed > 32) {
        const rawImpact = (5 + excess * 36) * clamp(fwdSpeed / 100, 0.4, 1.5) * terrainVuln;
        const impactDmg = Math.min(28, rawImpact * impactMitigation);
        if (impactDmg >= 1.5) {
          applyIntegrityDamage(impactDmg, DNF_REASONS.IMPACT, DAMAGE_CAUSES.FLANK);
          racer.inclineDamageCooldown = 0.35;
          racer.rumble = Math.max(racer.rumble, Math.min(4.2, 1.8 + impactDmg * 0.16));
          const sparkCount = impactDmg > 6 ? 5 : 2;
          for (let s = 0; s < sparkCount; s++) {
            spawnParticle(
              particles,
              racer.x + nfx * 5 + (Math.random() - 0.5) * 4,
              racer.y + nfy * 5 + (Math.random() - 0.5) * 4,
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
      // Bleed forward speed sharply — effectively stopping forward progress like a wall
      const stallFactor = Math.exp(-(6 + excess * 28) * dt);
      fwdSpeed *= stallFactor;
      if (fwdSpeed < 14) fwdSpeed = -Math.min(28, excess * 51.5);
    }

    // Oblique or sideways contact with a groove wall / berm. Only counts when actually
    // driving into the flank, so sitting in the trough does not scrape the car.
    if (Math.abs(latSpeed) > 36) {
      const sideSign = latSpeed >= 0 ? 1 : -1;
      const sideHeight = track.getHeightAt(
        racer.x + nrx * sideSign * 3.0,
        racer.y + nry * sideSign * 3.0
      );
      const latStep = (sideHeight - racer.z) / 3.0;
      if (latStep > maxClimbSlope) {
        const excess = latStep - maxClimbSlope;
        if (racer.inclineDamageCooldown <= 0) {
          const closing = Math.abs(latSpeed);
          const rawImpact = (4 + excess * 30) * clamp(closing / 90, 0.35, 1.45) * terrainVuln;
          const impactDmg = Math.min(16, rawImpact * impactMitigation);
          if (impactDmg >= 1.5) {
            applyIntegrityDamage(impactDmg, DNF_REASONS.IMPACT, DAMAGE_CAUSES.FLANK);
            racer.inclineDamageCooldown = 0.35;
            racer.rumble = Math.max(racer.rumble, Math.min(4.2, 1.8 + impactDmg * 0.16));
            const sparkCount = impactDmg > 6 ? 4 : 2;
            for (let s = 0; s < sparkCount; s++) {
              spawnParticle(
                particles,
                racer.x + nrx * sideSign * 4 + (Math.random() - 0.5) * 3,
                racer.y + nry * sideSign * 4 + (Math.random() - 0.5) * 3,
                racer.z + 1.2,
                nrx * sideSign * 18 + (Math.random() - 0.5) * 30,
                nry * sideSign * 18 + (Math.random() - 0.5) * 30,
                8 + Math.random() * 10,
                2.0,
                '#ffdd55',
                0.22
              );
            }
          }
        }
        latSpeed *= Math.exp(-(4 + excess * 16) * dt);
        fwdSpeed *= Math.exp(-(excess * 5.5) * dt);
      }
    }

    racer.prevFwdSlope += (clampedSlope - racer.prevFwdSlope) * Math.min(1, 14 * dt);

    // Lateral bank / camber. Pavement banks pull every vehicle. Off-road camber
    // slots light low-lift cars into the groove and mostly lets heavy rigs drive straight.
    const camberScale = isOffroadSurface ? offroadCamberScale(liftFactor, weightFactor) : 1;
    latSpeed -= clamp(latSlope, -0.5, 0.5) * 108 * camberScale * dt;

    // Aerodynamic, surface & cornering-scrub drag
    // Higher effective handling dramatically reduces cornering speed scrub in both normal turns and drifts.
    // Heavier builds carry more coasting/braking inertia against surface drag.
    const coastWeightScale = 1 / Math.pow(clamp(spec.weightFactor ?? 1.0, 0.65, 1.85), 0.55);
    const activeDrag = ((effectiveThrottle > 0 && input.brake <= 0) || isReversing) ? surfDrag * 0.08 : surfDrag * coastWeightScale;
    const cornerScrub = steerMag * 0.16 * (1.0 - turnMomentumAssist);
    fwdSpeed -= fwdSpeed * (activeDrag + cornerScrub) * dt;
    // Only clamp reverse speed and absolute gear ceiling so entering dirt from pavement bleeds speed gradually
    const hardFwdCeiling = Math.max(maxSpd, activeGearCap * 1.05);
    fwdSpeed = clamp(fwdSpeed, -61, hardFwdCeiling);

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
        (activeDrive === '4WD' || activeDrive === '4LOW') ? 0.45 :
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

    // Lean/strafe impulse (Q/E shoulder keys)
    // HEAD inputs no longer send lean. Treat a missing value as 0 so speed cannot go NaN.
    const lean = Number(input.lean) || 0;
    if (lean !== 0) {
      latSpeed += lean * 112.5 * dt;
    }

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
        fwdSpeed = Math.min(maxSpd, fwdSpeed + maxFwdGain * retention);
      } else if (!driftActive) {
        // When using regular (front) brakes to correct oversteer, redirect scrubbed lateral slip
        // into forward momentum so catching a slide doesn't kill your speed
        const brakeRecoveryRetention = clamp(0.35 + 0.32 * frontBrakeFactor, 0.45, 0.78);
        fwdSpeed = Math.min(maxSpd, fwdSpeed + maxFwdGain * brakeRecoveryRetention);
      }
    }

    // Tire smoke / drift skid plumes when sliding hard sideways!
    if (Math.abs(latSpeed) > 34.5 && racer.speed > 62.5 && Math.random() < 0.65) {
      const smokeCol = isMud ? '#6e4a26' : (isOffroadSurface ? '#d9a46c' : (isWetPavement ? '#b8d8f0' : '#d8e0ea'));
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

  // Reassemble world velocity and smoothly enforce speed ceiling (preserving 5th gear & boost)
  racer.vx = nfx * fwdSpeed + nrx * latSpeed;
  racer.vy = nfy * fwdSpeed + nry * latSpeed;
  racer.speed = Math.hypot(racer.vx, racer.vy);
  if (!racer.airborne) {
    const steerMagCap = Math.abs(effectiveSteer);
    const tmCap = effHandlingQuality * (driftActive ? 0.88 : 0.68);
    const turnMultCap = 1.0 - steerMagCap * 0.16 * (1.0 - tmCap);
    const boostGearFrac = isBoosting
      ? (driftActive
          ? Math.max(gearCfg.maxSpeedFrac, Math.min(1.11, gearCfg.maxSpeedFrac * 1.12))
          : Math.max(gearCfg.maxSpeedFrac, Math.min(1.24, gearCfg.maxSpeedFrac * 1.25)))
      : gearCfg.maxSpeedFrac;
    const gearTopCap = fwdSpeed < 0
      ? 61
      : spec.topSpeed * boostGearFrac * turnMultCap;
    if (racer.speed > gearTopCap) {
      const targetSpd = racer.speed - (racer.speed - gearTopCap) * Math.min(1, 3.8 * dt);
      const scale = targetSpd / racer.speed;
      racer.vx *= scale;
      racer.vy *= scale;
      racer.speed = targetSpd;
    }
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

  // Manual transmission engine wear: maxing RPM at redline or bogging/lugging under throttle
  if (isManualTrans && racer.startedRace && !racer.finished && !engineBroken && !noPowerOutput) {
    const throttleIn = input.throttle ?? 0;
    const brakeIn = input.brake ?? 0;
    let engineWearRate = 0;

    // 1) Redline / over-rev wear: pinning RPM at/above 95% with throttle, or over-revving >= 97%
    if ((racer.rpm >= 0.95 && throttleIn > 0.1) || racer.rpm >= 0.97) {
      const redlineSeverity = clamp((racer.rpm - 0.94) / 0.06, 0, 1);
      engineWearRate += MANUAL_REDLINE_WEAR_RATE * redlineSeverity;
    }

    // 2) Bogging / lugging wear: pressing throttle in gears 2-5 below the gear's powerband RPM while grounded
    if (!racer.airborne && !racer.inReverse && racer.gear >= 2 && throttleIn > 0.1 && brakeIn <= 0) {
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

    if (engineWearRate > 0) {
      applyIntegrityDamage(engineWearRate * wearMitigation * dt, DNF_REASONS.WEAR, DAMAGE_CAUSES.ENGINE);
    }
  }

  // Integrate horizontal position
  const nextX = racer.x + racer.vx * dt;
  const nextY = racer.y + racer.vy * dt;
  const nextSurf = track.getSurfaceAt(nextX, nextY);

  // Car-height barrier wall: bounce off if below wall top, otherwise allow jumping over it!
  const wallTopZ = nextSurf === SURFACE_TYPES.WALL ? track.getHeightAt(nextX, nextY) : -Infinity;
  const hitWall = nextSurf === SURFACE_TYPES.WALL && racer.z < wallTopZ - 0.5;

  if (hitWall) {
    // Bounce safely back toward closest road centerline (main track or active branch)
    const closest = track.findClosestRoadCenter
      ? track.findClosestRoadCenter(racer.x, racer.y, racer.splineIdx)
      : track.findClosestSpline(racer.x, racer.y, racer.splineIdx);
    const toCenterX = closest.point.x - racer.x;
    const toCenterY = closest.point.y - racer.y;
    const len = Math.hypot(toCenterX, toCenterY);
    const wallImpactSpeed = Math.hypot(racer.vx, racer.vy);
    let pushX = len > 0.001 ? toCenterX / len : 0;
    let pushY = len > 0.001 ? toCenterY / len : 0;

    // If hitting a wall that crosses the road centerline (e.g. Hourglass Pass far wall),
    // toCenter is tiny or points into the wall — bounce back opposite to velocity instead.
    if (
      len < 4 ||
      track.getSurfaceAt(racer.x + pushX * 4, racer.y + pushY * 4) === SURFACE_TYPES.WALL
    ) {
      if (wallImpactSpeed > 0.001) {
        pushX = -racer.vx / wallImpactSpeed;
        pushY = -racer.vy / wallImpactSpeed;
      } else {
        pushX = -Math.cos(racer.heading);
        pushY = -Math.sin(racer.heading);
      }
    }

    racer.x += pushX * 3.2;
    racer.y += pushY * 3.2;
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
  // Contact, flight and landing.
  // Intentional exception to the c89c504 restore: keep the overhaul ballistic
  // jumps and swept landings (sim/jump-predictor.js), without the v5 force model.
  // -------------------------------------------------------------------------
  const newGroundZ = track.getHeightAt(racer.x, racer.y);
  racer.groundZ = newGroundZ;

  if (!racer.airborne) {
    // Spoilers and side skirts add downforce so small road dips do not launch the car.
    // This is aero hold, not a terrain filter.
    const downforce = Math.max(0, spec.downforce || 0);
    const gContact = GRAVITY * (1 + downforce * Math.pow((racer.speed || 0) / 192.1875, 2));
    const vzBall = racer.vz - gContact * dt;
    const zBall = racer.z + racer.vz * dt - 0.5 * gContact * dt * dt;
    if (zBall <= newGroundZ) {
      racer.z = newGroundZ;
      racer.vz = 0;
    } else {
      racer.vz = vzBall;
      racer.z = zBall;
      if (racer.z - newGroundZ > CONTACT_DROOP) {
        racer.airborne = true;
        racer.airTime = 0;
      }
    }
  } else {
    racer.airTime += dt;
    const zStart = racer.z;
    const xStart = racer.x;
    const yStart = racer.y;
    racer.z = ballisticZ(racer.z, racer.vz, dt);
    racer.vz -= GRAVITY * dt;

    const hit = sweepTouchdown(track, xStart, yStart, zStart, racer.x, racer.y, racer.z);
    if (hit) {
      const landedAirTime = racer.airTime;
      racer.x = hit.x;
      racer.y = hit.y;
      const landZ = restingHeightAt(track, hit.x, hit.y, racer.heading);
      racer.z = landZ;
      racer.groundZ = landZ;
      racer.airborne = false;
      racer.airTime = 0;

      const grad = groundGradient(track, hit.x, hit.y, {});
      const landVel = { vx: racer.vx, vy: racer.vy, vz: racer.vz };
      const impactV = removeNormalVelocity(landVel, grad.hx, grad.hy);
      const scrub = landingScrub(impactV, liftFactor);
      racer.vx = landVel.vx * (1 - scrub);
      racer.vy = landVel.vy * (1 - scrub);
      racer.vz = landVel.vz;
      racer.speed = Math.hypot(racer.vx, racer.vy);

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

      notifyLanding(racer, { x: racer.x, y: racer.y, airTime: racer.airTime, impact: impactV, fallVz: racer.vz, surface: track.getSurfaceAt(racer.x, racer.y) });
      const impactDmg = landingDamage(impactV, liftFactor, impactMitigation);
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
        racer.rumble = Math.min(2.2, 0.8 + landedAirTime * 1.4);
        const puffColor = surface === SURFACE_TYPES.DIRT_TRACK
          ? '#a86d3b'
          : (surface === SURFACE_TYPES.DIRT || surface === SURFACE_TYPES.ROCKS || surface === SURFACE_TYPES.OFFROAD)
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
    racer.trailerGroundZ = track.getHeightAt(racer.trailerX, racer.trailerY);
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
        const wA = clamp(a.spec.weightFactor ?? 1.0, 0.65, 1.85);
        const wB = clamp(b.spec.weightFactor ?? 1.0, 0.65, 1.85);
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
          const impulse = impactSpeed * 0.65 + 14;
          const impulseA = impulse * (2 * shareA);
          const impulseB = impulse * (2 * shareB);
          a.vx -= nx * impulseA;
          a.vy -= ny * impulseA;
          b.vx += nx * impulseB;
          b.vy += ny * impulseB;

          // Car-to-car collision integrity damage (scales linearly from 6..27 across ~1..50 MPH closing speed,
          // multiplied by opponent-to-self weight ratio and Impact Armor mitigation)
          // Heavier vehicles take less damage; lighter vehicles take more damage.
          const baseDamage = clamp(5.65 + impactSpeed * 0.182, 6, 27);

          let dmgA = 0;
          let dmgB = 0;

          if (!a.worldNoDamage && !a.worldDrive && a.collisionDamageCooldown <= 0 && !a.finished) {
            const impactMitA = 1.0 - clamp(a.spec.defenseSide ?? a.spec.impactArmor ?? 0, 0, 0.70);
            const attackB = 1 + clamp(b.spec.attack ?? 0, 0, 1);
            dmgA = baseDamage * clamp(wB / wA, 0.40, 2.25) * impactMitA * attackB;
            a.integrity -= dmgA;
            noteDamage(a, DAMAGE_CAUSES.VEHICLE, dmgA);
            a.collisionDamageCooldown = 0.22;
            a.rumble = Math.max(a.rumble, Math.min(4.2, 1.8 + dmgA * 0.16));
            if (a.integrity < 0) handleIntegrityDepleted(a, particles, DNF_REASONS.IMPACT);
          }

          if (!b.worldNoDamage && !b.worldDrive && b.collisionDamageCooldown <= 0 && !b.finished) {
            const impactMitB = 1.0 - clamp(b.spec.defenseSide ?? b.spec.impactArmor ?? 0, 0, 0.70);
            const attackA = 1 + clamp(a.spec.attack ?? 0, 0, 1);
            dmgB = baseDamage * clamp(wA / wB, 0.40, 2.25) * impactMitB * attackA;
            b.integrity -= dmgB;
            noteDamage(b, DAMAGE_CAUSES.VEHICLE, dmgB);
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
        owner.integrity -= dmg;
        noteDamage(owner, DAMAGE_CAUSES.VEHICLE, dmg);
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
export function boulderImpactDamage(spec, boulderWeight, impactSpeed) {
  const weightFactor = spec && spec.weightFactor ? spec.weightFactor : 1;
  const ratio = Math.max(0.35, Math.min(2.65, (boulderWeight || 1) / Math.max(0.35, weightFactor)));
  const armor = 1 - Math.min(0.70, spec && spec.impactArmor ? spec.impactArmor : 0);
  return Math.min(42, (6 + Math.max(0, impactSpeed) * 0.12) * ratio * armor);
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
        const impactMit = 1.0 - clamp(r.spec.impactArmor ?? 0, 0, 0.70);
        const baseDamage = clamp(2.5 + effectiveImpact * 0.095, 3, 18);
        const weightRatio = clamp(mBoulder / mCar, 0.35, 2.65);
        const dmg = Math.min(42, baseDamage * weightRatio * impactMit);
        r.integrity -= dmg;
        noteDamage(r, DAMAGE_CAUSES.BOULDER, dmg);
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
      racer.integrity -= dmg;
      noteDamage(racer, DAMAGE_CAUSES.SCENERY, dmg);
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

// Leftover names still imported by garage readout / studio during the return.
export { GRAVITY, landingSafeSpeed, predictFlight } from './sim/jump-predictor.js';
export const FOOTPRINT_HALF_LENGTH = 6;
export const AXLE_PROBE = 3;
export const FOLLOW_SLOPE = 2.4;
export function supportHeightAt(track, x, y) {
  return track.getHeightAt(x, y);
}
export function sampleFootprint(track, x, y) {
  return { roughness: 0, height: track.getHeightAt(x, y) };
}
export function estimateBrakingDecel(spec, speed) {
  const factor = spec && spec.frontBrakeFactor ? spec.frontBrakeFactor : 1;
  return 40 * factor * 0.5;
}
export function gearedTopSpeed(spec) {
  return spec && spec.topSpeed ? spec.topSpeed : 192.1875;
}
export const RATED_REF_SPEED = 192.1875;
export const MASS_MIN = 0.65;
export const MASS_MAX = 1.60;
export const LIFT_FACTOR_MAX = 1.15;
export const STAT_SOFT_FLOOR = 0;
export const STAT_SOFT_CEILING = 1;
export const MECH_FIELDS = {};
export function mechDiff() { return {}; }
export function mechOf() { return 0; }
export function mechGripFor() { return 1; }
export function drivelineFromSpec() { return {}; }
export function engineDriveForce() { return 0; }
export function gearRpm() { return 0; }
export function gearTable(spec) {
  const n = Math.max(1, Math.min(GEAR_RATIOS.length, spec?.maxGears || GEAR_RATIOS.length));
  return GEAR_RATIOS.slice(0, n).map((g) => ({ ...g }));
}

// Rig Lab / Balance Sim display helpers. These read the restored arcade numbers;
// they do not change the racer step.
export const NEUTRAL_POWER = 1;
export const MATERIALS = {
  PAVEMENT: { grip: 1 },
  DIRT: { grip: 5.2 / 7.4 },
  DIRT_TRACK: { grip: 4.8 / 7.4 },
  ROCKS: { grip: 4.4 / 7.4 },
  GRASS: { grip: 0.85 / 7.4 },
  MUD: { grip: 1.45 / 7.4 },
};
export function materialFor(surface) {
  const table = {
    PAVEMENT: SURFACE_PHYSICS.PAVEMENT,
    START_FINISH: SURFACE_PHYSICS.START_FINISH,
    DIRT: SURFACE_PHYSICS.DIRT,
    DIRT_TRACK: SURFACE_PHYSICS.DIRT_TRACK,
    ROCKS: SURFACE_PHYSICS.ROCKS,
    GRASS: SURFACE_PHYSICS.GRASS,
    MUD: SURFACE_PHYSICS.MUD,
    WATER: SURFACE_PHYSICS.WATER,
  };
  const row = table[surface] || SURFACE_PHYSICS.PAVEMENT;
  return { grip: (row.lateralGrip || 7.4) / 7.4 };
}
export function handlingSurfaceKind(surface) {
  if (surface === SURFACE_TYPES.PAVEMENT || surface === SURFACE_TYPES.START_FINISH) return 'paved';
  if (surface === SURFACE_TYPES.DIRT_TRACK) return 'track';
  return 'loose';
}
export function effectiveHandlingFor(spec, kind) {
  if (kind === 'paved' || kind === 'track') return spec?.handlingFactor ?? 1;
  return spec?.tractionFactor ?? 1;
}
export function bottomOutCapacity(lift) {
  return GRAVITY * (0.85 + 0.35 * clamp(lift ?? 0.5, 0, LIFT_FACTOR_MAX));
}
export function roughAbsorb(lift) {
  return 0.4 + 1.1 * clamp(lift ?? 0.5, 0, LIFT_FACTOR_MAX);
}
export function bellyClearance(lift) {
  return 0.35 + 0.9 * clamp(lift ?? 0.5, 0, LIFT_FACTOR_MAX);
}
export function faceClimbSlope(lift) {
  return 0.36 + 0.22 * clamp(lift ?? 0.5, 0, LIFT_FACTOR_MAX);
}
export function formatMechTokens() { return []; }
export { landingDamage } from './sim/jump-predictor.js';

