// Core configuration, Mode 7 projection parameters, and vehicle presets.
// Structured so brand-name offroad SUVs/trucks can be expanded cleanly later.

import { computeBuildStats, normalizeQualityId } from './parts-data.js';
import {
  enginePowerFromDelta,
  torqueFlatFromDelta,
  ratedTopSpeed,
  launchAccel,
  FIRST_GEAR_RATIO,
  TORQUE_FLAT_SCALE,
} from './physics.js';

export const SCREEN_W = 480;
export const SCREEN_H = 270;
export const HORIZON_Y = 92; // Sky above, Mode 7 ground below

export const TOTAL_LAPS = 3;
export const RACE_GRID_SIZE = 8;
export const TOURNAMENT_POINTS = [12, 9, 7, 5, 4, 3, 2, 1];
export const RAIN_CHANCE = 0.2; // 1-in-5 chance of rain when a race starts

// 5-speed transmission. torqueMult converts engine power into wheel torque.
// 1st (1.85) and 4th (0.90) match FIRST_GEAR_RATIO and RATED_GEAR_RATIO in physics.js.
// 5th is a short overdrive.
export const GEAR_RATIOS = [
  { gear: 1, maxSpeedFrac: 0.28, torqueMult: 1.85 },
  { gear: 2, maxSpeedFrac: 0.50, torqueMult: 1.48 },
  { gear: 3, maxSpeedFrac: 0.75, torqueMult: 1.15 },
  { gear: 4, maxSpeedFrac: 1.02, torqueMult: 0.90 },
  { gear: 5, maxSpeedFrac: 1.38, torqueMult: 0.65 },
];
export const SPEED_SCALE = 2.34375; // 2.34375x faster world movement (+25% over 1.875x) while keeping MPH readout identical
export const SPEED_TO_MPH = 1 / SPEED_SCALE; // Maxed Speed SUV (234.375 world units/s) = 100 MPH

export const MODE7 = {
  camHeight: 20,       // Camera elevation above ground plane
  camBackDist: 28,     // Chase distance behind player vehicle
  focalLength: 195,    // Perspective focal length
  fovScale: 1.0,       // Horizontal projection scale
  fogStart: 185,       // World distance where horizon haze begins
  fogEnd: 520,         // World distance where haze reaches full blend
  fogColor: [188, 208, 232],
  rainFogColor: [112, 128, 148],
};

export const WEATHER_MODES = {
  clear: {
    id: 'clear',
    label: 'CLEAR',
    desc: 'DRY DAYLIGHT',
    isRain: false,
    headlights: false,
    ambient: 1.0,
    fogColor: [188, 208, 232],
    headlightGain: 0,
    skyFill: '#bccde8',
    skyTopFill: '#10204d',
  },
  rain: {
    id: 'rain',
    label: 'RAIN',
    desc: 'WET ROADS & MUD ZONES',
    isRain: true,
    headlights: true,
    ambient: 0.52,
    fogColor: [64, 78, 96],
    headlightGain: 0.75,
    skyFill: '#404e60',
    skyTopFill: '#0a101b',
  },
  night: {
    id: 'night',
    label: 'NIGHT',
    desc: 'DARKNESS + HEADLIGHTS',
    isRain: false,
    headlights: true,
    ambient: 0.09,
    fogColor: [6, 9, 18],
    headlightGain: 1.25,
    skyFill: '#060912',
    skyTopFill: '#020308',
  },
  hell: {
    id: 'hell',
    label: 'HELL',
    desc: 'RAIN + VERY DARK NIGHT',
    isRain: true,
    headlights: true,
    ambient: 0.04,
    fogColor: [3, 4, 8],
    headlightGain: 1.35,
    skyFill: '#030408',
    skyTopFill: '#010103',
  },
};

export const WEATHER_LIST = [
  WEATHER_MODES.clear,
  WEATHER_MODES.rain,
  WEATHER_MODES.night,
  WEATHER_MODES.hell,
];

export function getWeatherMode(weatherId, isRain = false) {
  if (weatherId && WEATHER_MODES[weatherId]) {
    return WEATHER_MODES[weatherId];
  }
  return isRain ? WEATHER_MODES.rain : WEATHER_MODES.clear;
}

export const SPRITE_SHEET = {
  frames: 16,
  frameW: 64,
  frameH: 48,
};

// Vehicle world-space heights matching the Mode 7 projected sprite heights for each chassis body.
export const VEHICLE_BODY_HEIGHTS = {
  car: 6.9,
  cherokee: 8.7,
  suv: 9.2,
  truck: 9.5,
};

export function getVehicleHeight(spec) {
  const body = (spec && spec.body) || 'cherokee';
  return VEHICLE_BODY_HEIGHTS[body] ?? 8.5;
}

// Vehicle roster (currently sharing the generic test SUV sprite sheet with
// distinct paint liveries; ready for dedicated brand-name SUV sheets later).
export const VEHICLES = [
  {
    id: 'player_suv',
    name: 'TRAILBLAZER 01',
    brand: 'GENERIC 4X4',
    color: [32, 148, 255],   // Electric Blue (Player)
    topSpeed: 192.1875,      // 82 MPH balanced -> 100 MPH at 100% Speed tune (2.34375x world speed)
    accel: 159.375,
    handling: 1.50,
    offroadGrip: 0.92,
  },
  {
    id: 'ai_crimson',
    name: 'CANYON RUNNER',
    brand: 'GENERIC 4X4',
    body: 'truck',
    color: [235, 58, 52],    // Rally Red (Balanced Rally)
    tune: { lift: 0.48, speed: 0.58 },
    topSpeed: 196.5,
    accel: 165.0,
    handling: 1.56,
    offroadGrip: 0.94,
    weightFactor: 1.35,
    impactArmor: 0.25,
    liftArmorBonus: 0.08,
  },
  {
    id: 'ai_gold',
    name: 'DUNE HAWK',
    brand: 'GENERIC 4X4',
    body: 'cherokee',
    color: [248, 192, 34],   // Baja Gold (Lifted Baja Trophy)
    tune: { lift: 0.78, speed: 0.72 },
    topSpeed: 195.0,
    accel: 166.5,
    handling: 1.58,
    offroadGrip: 0.97,
    weightFactor: 1.10,
    impactArmor: 0.34,
    liftArmorBonus: 0.12,
  },
  {
    id: 'ai_emerald',
    name: 'RIDGE CRAWLER',
    brand: 'GENERIC 4X4',
    body: 'cherokee',
    color: [44, 204, 96],    // Trail Green (High-Torque Rock Crawler)
    tune: { lift: 0.85, speed: 0.24 },
    topSpeed: 195.5,
    accel: 165.0,
    handling: 1.52,
    offroadGrip: 0.98,
    weightFactor: 1.18,
    impactArmor: 0.42,
    liftArmorBonus: 0.14,
  },
  {
    id: 'ai_orange',
    name: 'MOAB VIPER',
    brand: 'GENERIC 4X4',
    body: 'car',
    color: [255, 118, 32],   // Sunset Orange (Low-Lift Speed Interceptor)
    tune: { lift: 0.20, speed: 0.84 },
    topSpeed: 194.5,
    accel: 162.5,
    handling: 1.56,
    offroadGrip: 0.94,
    weightFactor: 0.74,
    impactArmor: 0.24,
    liftArmorBonus: 0.08,
  },
  {
    id: 'ai_violet',
    name: 'APEX NOMAD',
    brand: 'GENERIC 4X4',
    body: 'suv',
    color: [176, 72, 245],   // Cyber Violet (Cornering Specialist)
    tune: { lift: 0.24, speed: 0.52 },
    topSpeed: 194.0,
    accel: 162.5,
    handling: 1.58,
    offroadGrip: 0.93,
    weightFactor: 0.90,
    impactArmor: 0.24,
    liftArmorBonus: 0.08,
  },
  {
    id: 'ai_teal',
    name: 'IRON TITAN',
    brand: 'GENERIC 4X4',
    body: 'truck',
    color: [48, 214, 206],   // Baja Teal (Heavy Diesel Crawler Truck)
    tune: { lift: 0.72, speed: 0.36 },
    topSpeed: 195.0,
    accel: 164.0,
    handling: 1.52,
    offroadGrip: 0.96,
    weightFactor: 1.48,
    impactArmor: 0.38,
    liftArmorBonus: 0.12,
  },
  {
    id: 'ai_magenta',
    name: 'TARMAC BLITZ',
    brand: 'GENERIC 4X4',
    body: 'car',
    color: [245, 76, 172],   // Rally Magenta (AWD Turbo Rally Car)
    tune: { lift: 0.26, speed: 0.78 },
    topSpeed: 194.5,
    accel: 163.0,
    handling: 1.58,
    offroadGrip: 0.95,
    weightFactor: 0.78,
    impactArmor: 0.22,
    liftArmorBonus: 0.08,
  },
  {
    id: 'ai_silver',
    name: 'MESA SCOUT',
    brand: 'GENERIC 4X4',
    body: 'suv',
    color: [212, 226, 244],  // Arctic Silver (Trail-Spec 2-Door Compact)
    tune: { lift: 0.62, speed: 0.56 },
    topSpeed: 194.5,
    accel: 163.5,
    handling: 1.55,
    offroadGrip: 0.95,
    weightFactor: 0.98,
    impactArmor: 0.26,
    liftArmorBonus: 0.10,
  },
];

export const DEFAULT_TUNE = {
  lift: 0.5,   // 0 = max Handling, 1 = max Lift
  speed: 0.5,  // 0 = max Torque,   1 = max Speed
};

/**
 * Apply the two Garage sliders onto a base vehicle spec:
 *   - lift  in [0, 1]: Handling (0) <---> Lift (1)
 *   - speed in [0, 1]: Torque   (0) <---> Speed (1)
 */
export function applyTuneToSpec(baseSpec, tune = DEFAULT_TUNE, difficultyScale = 1.0) {
  const lift = Math.max(0, Math.min(1, tune.lift ?? 0.5));
  const speed = Math.max(0, Math.min(1, tune.speed ?? 0.5));
  const diffDelta = Math.max(0, difficultyScale - 1.0);

  // Signed offsets in [-1, +1] around balanced midpoint 0.5
  const dLift = (lift - 0.5) * 2;     // -1 = max Handling, +1 = max Lift
  const dSpeed = (speed - 0.5) * 2;   // -1 = max Torque,   +1 = max Speed

  const torqueFactor = (1 - dSpeed * 0.43 + (dSpeed < 0 ? -dSpeed * 0.05 : 0)) * (1 + diffDelta * 0.9);
  const powerFactor = Math.max(0.55, (1 + dSpeed * 0.45) * (1 + diffDelta * 0.9));
  const handlingScale = 1 + diffDelta * 0.7;
  const enginePower = Math.max(0.45, powerFactor);
  const torqueFlat = (torqueFactor - 1) * TORQUE_FLAT_SCALE;
  const weightFactor = baseSpec.weightFactor ?? 1.0;

  return {
    ...baseSpec,
    baseAccel: baseSpec.accel * (1 + diffDelta * 1.3),
    topSpeed: ratedTopSpeed(baseSpec.topSpeed, dSpeed, weightFactor, 0) * difficultyScale,
    accel: launchAccel(enginePower, torqueFlat, weightFactor, 0, FIRST_GEAR_RATIO),
    dPower: dSpeed,
    torqueFactor,
    powerFactor,
    enginePower,
    torqueFlat,
    handling: baseSpec.handling * (1 - dLift * 0.34) * handlingScale,
    handlingFactor: (1 - dLift * 0.52) * handlingScale,
    liftFactor: lift,
    weightFactor,
    weightWearMult: 1.0,
    overweightRatio: 0,
    liftArmor: Math.min(0.92, lift * 0.78 + (baseSpec.liftArmorBonus || 0) + diffDelta * 0.85),
    impactArmor: Math.min(0.70, (baseSpec.impactArmor || 0) + diffDelta * 1.4),
    wearArmor: baseSpec.wearArmor || 0,
    frontBrakeFactor: baseSpec.frontBrakeFactor ?? 1.0,
    rearBrakeFactor: baseSpec.rearBrakeFactor ?? 1.0,
    offroadGrip: baseSpec.offroadGrip * (1 - dLift * 0.10 - dSpeed * 0.10),
  };
}

/**
 * Apply computed Chassis + Parts + Quality stats from computeBuildStats(build)
 * onto the player's base vehicle spec.
 * Acceleration, top speed, and handling are derived from Weight, Torque, and Power.
 */
export function applyBuildToSpec(baseSpec, buildStats) {
  const dPower = (buildStats.powerNorm - 0.5) * 2;       // [-0.9 .. +1.0]
  const dTorque = (buildStats.torqueNorm - 0.5) * 2;
  const dHandling = (buildStats.handlingNorm - 0.5) * 2;
  const lift = buildStats.liftNorm;

  // Calibrated around 4,600 lbs (starter 4-Door SUV with axles & steering) so baseline controls stay identical
  const weightFactor = Math.max(0.65, Math.min(1.60, (buildStats.totalWeight || 4600) / 4600));
  const isOverweight = Boolean(buildStats.isOverweight) && buildStats.totalWeight > buildStats.maxWeight;
  const overweight = isOverweight ? Math.min(0.55, Math.max(0, buildStats.overweightRatio || 0)) : 0;

  const enginePower = enginePowerFromDelta(dPower);
  const torqueFlat = torqueFlatFromDelta(dTorque);
  const powerFactor = enginePower;
  const torqueFactor = Math.max(0.45, 1 + dTorque * 0.55);

  const handlingWeightMult = Math.pow(1 / weightFactor, 0.16) * (1 - overweight * 0.28);
  const weightWearMult = 1 + overweight * 1.8;

  return {
    ...baseSpec,
    baseAccel: baseSpec.accel,
    body: buildStats.body,
    topSpeed: ratedTopSpeed(baseSpec.topSpeed, dPower, weightFactor, overweight),
    accel: launchAccel(enginePower, torqueFlat, weightFactor, overweight, FIRST_GEAR_RATIO),
    dPower,
    torqueFactor,
    powerFactor,
    enginePower,
    torqueFlat,
    handling: baseSpec.handling * Math.max(0.80, (1 + dHandling * 0.24) * handlingWeightMult),
    handlingFactor: Math.max(0.78, (1 + dHandling * 0.34) * handlingWeightMult),
    liftFactor: lift,
    weightFactor,
    weightWearMult,
    overweightRatio: overweight,
    liftArmor: buildStats.liftArmor ?? Math.min(0.92, lift * 0.78),
    impactArmor: buildStats.impactArmor || 0,
    wearArmor: buildStats.wearArmor || 0,
    transmissionMode: buildStats.transmissionMode || 'AUTO',
    maxGears: buildStats.maxGears ?? (buildStats.transmissionMode === 'MANUAL' ? 5 : 4),
    drivetrainMode: buildStats.drivetrainMode || 'AWD',
    baseDrivetrainMode: buildStats.baseDrivetrainMode || buildStats.drivetrainMode || 'AWD',
    frontBrakeFactor: buildStats.frontBrakeFactor ?? 1.0,
    rearBrakeFactor: buildStats.rearBrakeFactor ?? 1.0,
    hasLightBar: Boolean(buildStats.hasLightBar),
    hasCucarachaHorn: Boolean(buildStats.hasCucarachaHorn),
    hasSnorkel: Boolean(buildStats.hasSnorkel),
    engineBroken: Boolean(buildStats.engineBroken),
    transmissionBroken: Boolean(buildStats.transmissionBroken),
    transmissionMissing: Boolean(buildStats.transmissionMissing),
    steeringBroken: Boolean(buildStats.steeringBroken),
    frontAxleBroken: Boolean(buildStats.frontAxleBroken),
    rearAxleBroken: Boolean(buildStats.rearAxleBroken),
    drivetrainBroken: Boolean(buildStats.drivetrainBroken),
    frontBrakesBroken: Boolean(buildStats.frontBrakesBroken),
    rearBrakesBroken: Boolean(buildStats.rearBrakesBroken),
    tiresBroken: Boolean(buildStats.tiresBroken),
    suspensionBroken: Boolean(buildStats.suspensionBroken),
    noPowerOutput: Boolean(buildStats.noPowerOutput),
    offroadGrip: baseSpec.offroadGrip * Math.max(0.72, (1 + dHandling * 0.10) * handlingWeightMult),
  };
}

// Curated weight-legal part build templates for the 8 AI opponents (2 per chassis).
// Every AI bot runs all LOW, all STANDARD, or all HIGH quality parts matching the cup class.
export const AI_BUILD_TEMPLATES = {
  ai_crimson: {
    chassisId: 'truck',
    required: {
      frontSuspension: 'front_bypass',
      rearSuspension: 'rear_spring_shocks',
      frontAxle: 'front_axle_straight',
      rearAxle: 'rear_axle_straight',
      frontBrakes: 'front_brakes_disc',
      rearBrakes: 'rear_brakes_disc',
      steering: 'steering_hydro',
      engine: 'engine_v8',
      tires: 'tires_36',
      transmission: 'trans_auto_med',
      drivetrain: 'drivetrain_4wd_tcase',
    },
    options: ['opt_roll_cage', 'opt_skid_plate', 'opt_sliders', 'opt_supercharger'],
  },
  ai_gold: {
    chassisId: 'suv_4dr',
    required: {
      frontSuspension: 'front_bypass',
      rearSuspension: 'rear_bypass',
      frontAxle: 'front_axle_straight',
      rearAxle: 'rear_axle_straight',
      frontBrakes: 'front_brakes_disc',
      rearBrakes: 'rear_brakes_disc',
      steering: 'steering_hydro',
      engine: 'engine_v8',
      tires: 'tires_36',
      transmission: 'trans_auto_med',
      drivetrain: 'drivetrain_4wd_select',
    },
    options: ['opt_long_arms', 'opt_sye', 'opt_turbo', 'opt_skid_plate'],
  },
  ai_emerald: {
    chassisId: 'suv_4dr',
    required: {
      frontSuspension: 'front_bypass',
      rearSuspension: 'rear_leaf',
      frontAxle: 'front_axle_straight',
      rearAxle: 'rear_axle_straight',
      frontBrakes: 'front_brakes_disc',
      rearBrakes: 'rear_brakes_drum',
      steering: 'steering_hydro',
      engine: 'engine_diesel',
      tires: 'tires_36',
      transmission: 'trans_auto_med',
      drivetrain: 'drivetrain_4wd_tcase',
    },
    options: ['opt_lockers', 'opt_skid_plate'],
  },
  ai_orange: {
    chassisId: 'cars',
    required: {
      frontSuspension: 'front_coilovers',
      rearSuspension: 'rear_coilovers',
      frontAxle: 'front_axle_independent',
      rearAxle: 'rear_axle_independent',
      frontBrakes: 'front_brakes_disc',
      rearBrakes: 'rear_brakes_disc',
      steering: 'steering_rack',
      engine: 'engine_medium',
      tires: 'tires_28',
      transmission: 'trans_auto_high',
      drivetrain: 'drivetrain_rwd',
    },
    options: ['opt_sway_bars', 'opt_turbo', 'opt_intake', 'opt_skid_plate'],
  },
  ai_violet: {
    chassisId: 'compact_2dr',
    required: {
      frontSuspension: 'front_spring_shocks',
      rearSuspension: 'rear_spring_shocks',
      frontAxle: 'front_axle_independent',
      rearAxle: 'rear_axle_straight',
      frontBrakes: 'front_brakes_disc',
      rearBrakes: 'rear_brakes_disc',
      steering: 'steering_rack',
      engine: 'engine_medium',
      tires: 'tires_32',
      transmission: 'trans_auto_med',
      drivetrain: 'drivetrain_awd',
    },
    options: ['opt_sye', 'opt_supercharger', 'opt_skid_plate', 'opt_intake'],
  },
  ai_teal: {
    chassisId: 'truck',
    required: {
      frontSuspension: 'front_bypass',
      rearSuspension: 'rear_leaf',
      frontAxle: 'front_axle_heavy',
      rearAxle: 'rear_axle_heavy',
      frontBrakes: 'front_brakes_disc',
      rearBrakes: 'rear_brakes_disc',
      steering: 'steering_hydro',
      engine: 'engine_diesel',
      tires: 'tires_40',
      transmission: 'trans_auto_med',
      drivetrain: 'drivetrain_4wd_select',
    },
    options: ['opt_lockers', 'opt_skid_plate', 'opt_stinger', 'opt_turbo'],
  },
  ai_magenta: {
    chassisId: 'cars',
    required: {
      frontSuspension: 'front_coilovers',
      rearSuspension: 'rear_coilovers',
      frontAxle: 'front_axle_independent',
      rearAxle: 'rear_axle_independent',
      frontBrakes: 'front_brakes_disc',
      rearBrakes: 'rear_brakes_disc',
      steering: 'steering_rack',
      engine: 'engine_medium',
      tires: 'tires_32',
      transmission: 'trans_auto_med',
      drivetrain: 'drivetrain_awd',
    },
    options: ['opt_turbo', 'opt_intake', 'opt_sye'],
  },
  ai_silver: {
    chassisId: 'compact_2dr',
    required: {
      frontSuspension: 'front_spring_shocks',
      rearSuspension: 'rear_spring_shocks',
      frontAxle: 'front_axle_straight',
      rearAxle: 'rear_axle_straight',
      frontBrakes: 'front_brakes_disc',
      rearBrakes: 'rear_brakes_disc',
      steering: 'steering_pitman',
      engine: 'engine_medium',
      tires: 'tires_32',
      transmission: 'trans_auto_med',
      drivetrain: 'drivetrain_4wd_select',
    },
    options: ['opt_turbo', 'opt_intake'],
  },
};

const BALANCE_CHASSIS_ORDER = ['truck', 'suv_4dr', 'cars', 'compact_2dr'];

const AI_IDS_BY_CHASSIS = {
  truck: ['ai_crimson', 'ai_teal'],
  suv_4dr: ['ai_gold', 'ai_emerald'],
  cars: ['ai_orange', 'ai_magenta'],
  compact_2dr: ['ai_violet', 'ai_silver'],
};

const BODY_TO_CHASSIS_ID = {
  truck: 'truck',
  cherokee: 'suv_4dr',
  car: 'cars',
  suv: 'compact_2dr',
};

export function normalizeChassisIdForBalance(chassisOrBody) {
  const key = String(chassisOrBody || '').trim().toLowerCase();
  if (AI_IDS_BY_CHASSIS[key]) return key;
  if (BODY_TO_CHASSIS_ID[key]) return BODY_TO_CHASSIS_ID[key];
  return 'suv_4dr';
}

/**
 * Deterministically select AI opponents to fill `totalRacers` slots while balancing
 * all 4 chassis classes (truck, suv_4dr, cars, compact_2dr) around the known human builds.
 * Example: 1 human in a truck -> 1 truck bot + 2 of each other chassis (total 2 of each).
 */
export function selectBalancedAiVehicles(humanChassisIds = [], totalRacers = RACE_GRID_SIZE) {
  const humans = Array.isArray(humanChassisIds) ? humanChassisIds : [];
  const botCount = Math.max(0, totalRacers - humans.length);
  if (botCount === 0) return [];

  const counts = { truck: 0, suv_4dr: 0, cars: 0, compact_2dr: 0 };
  for (const raw of humans) {
    const ch = normalizeChassisIdForBalance(raw);
    counts[ch] = (counts[ch] || 0) + 1;
  }

  const usedPerChassis = { truck: 0, suv_4dr: 0, cars: 0, compact_2dr: 0 };
  const byId = new Map(VEHICLES.map((v) => [v.id, v]));
  const selected = [];

  for (let i = 0; i < botCount; i++) {
    let bestChassis = BALANCE_CHASSIS_ORDER[0];
    let bestCount = Infinity;

    for (const ch of BALANCE_CHASSIS_ORDER) {
      const pool = AI_IDS_BY_CHASSIS[ch];
      if (usedPerChassis[ch] >= pool.length) continue;
      if (counts[ch] < bestCount) {
        bestCount = counts[ch];
        bestChassis = ch;
      }
    }

    // Fallback if totalRacers ever exceeds 8 and all pools are exhausted
    if (bestCount === Infinity) {
      for (const ch of BALANCE_CHASSIS_ORDER) {
        if (counts[ch] < bestCount) {
          bestCount = counts[ch];
          bestChassis = ch;
        }
      }
    }

    const pool = AI_IDS_BY_CHASSIS[bestChassis];
    const aiId = pool[usedPerChassis[bestChassis] % pool.length];
    const aiVehicle = byId.get(aiId) || VEHICLES[1];
    selected.push(aiVehicle);
    counts[bestChassis] += 1;
    usedPerChassis[bestChassis] += 1;
  }

  return selected;
}

export function getAiVehiclesByIds(vehicleIds = []) {
  if (!Array.isArray(vehicleIds)) return [];
  const byId = new Map(VEHICLES.map((v) => [v.id, v]));
  return vehicleIds
    .map((id) => byId.get(id))
    .filter(Boolean);
}

export function createAiBuild(aiVehicle, classId = 'STANDARD') {
  const quality = normalizeQualityId(classId);
  const id = typeof aiVehicle === 'string' ? aiVehicle : (aiVehicle && aiVehicle.id);
  const tpl = AI_BUILD_TEMPLATES[id] || AI_BUILD_TEMPLATES.ai_gold;
  const parts = {};
  for (const [slotKey, partId] of Object.entries(tpl.required)) {
    parts[slotKey] = { partId, quality, broken: false };
  }
  parts.options = (tpl.options || []).map((partId) => ({ partId, quality, broken: false }));
  return {
    id: `ai_build_${id || 'bot'}_${quality}`,
    name: (typeof aiVehicle === 'object' && aiVehicle && aiVehicle.name) || 'AI RACER',
    chassisId: tpl.chassisId,
    chassisQuality: quality,
    parts,
  };
}

export function buildAiRacerSpec(aiVehicle, classId = 'STANDARD') {
  const aiBase = typeof aiVehicle === 'string'
    ? (VEHICLES.find((v) => v.id === aiVehicle) || VEHICLES[1])
    : (aiVehicle || VEHICLES[1]);
  const build = createAiBuild(aiBase, classId);
  const stats = computeBuildStats(build);
  const baseSpec = {
    ...VEHICLES[0],
    id: aiBase.id,
    name: aiBase.name,
    brand: aiBase.brand,
    color: aiBase.color,
    body: stats.body,
  };
  const spec = applyBuildToSpec(baseSpec, stats);
  spec._build = build;
  spec._baseSpec = baseSpec;
  return spec;
}

// Surface physics multipliers
export const SURFACE_PHYSICS = {
  PAVEMENT: {
    label: 'ASPHALT',
    color: '#66d9ff',
    speedMult: 1.0,
    accelMult: 1.0,
    lateralGrip: 7.4,
    drag: 0.55,
    rumble: 0.0,
    dust: false,
  },
  START_FINISH: {
    label: 'ASPHALT',
    color: '#66d9ff',
    speedMult: 1.0,
    accelMult: 1.0,
    lateralGrip: 7.4,
    drag: 0.55,
    rumble: 0.0,
    dust: false,
  },
  DIRT: {
    label: 'CANYON DIRT',
    color: '#ffae42',
    speedMult: 0.71,
    accelMult: 0.76,
    lateralGrip: 5.2,
    drag: 1.15,
    rumble: 0.7,
    wearRate: 5.5,    // Integrity wear on rough dirt (heavily mitigated by Lift)
    dust: true,
  },
  DIRT_TRACK: {
    label: 'DIRT TRACK',
    color: '#d4823a',
    speedMult: 0.95,     // Smooth packed dirt: fast, 50% normal handling, no lift damage or lift benefits
    accelMult: 0.92,
    lateralGrip: 4.8,
    drag: 0.70,
    rumble: 0.15,
    wearRate: 0.0,
    dust: true,
  },
  ROCKS: {
    label: 'ROCKY TRAIL',
    color: '#d49eff',
    speedMult: 0.56,
    accelMult: 0.60,
    lateralGrip: 4.4,
    drag: 1.75,
    rumble: 1.8,
    wearRate: 16.5,   // Heavy integrity wear on rocks (heavily mitigated by Lift)
    dust: true,
  },
  GRASS: {
    label: 'GRASS (SLIP)',
    color: '#7be362',
    speedMult: 0.93,     // Very little speed loss on pavement off-track grass
    accelMult: 0.90,
    lateralGrip: 0.85,   // Huge handling penalty: very slippery!
    steerMult: 0.58,     // Sluggish turn-in on slick grass
    drag: 0.72,
    rumble: 0.55,
    wearRate: 0.0,
    dust: true,
  },
  MUD: {
    label: 'MUD',
    color: '#a87846',
    speedMult: 0.78,     // Low friction, no lift damage, full lift handling bonuses
    accelMult: 0.74,
    lateralGrip: 1.45,   // Slick muddy surface
    steerMult: 0.85,
    drag: 1.35,
    rumble: 0.35,
    wearRate: 0.0,
    dust: true,
  },
  WATER: {
    label: 'WATER',
    color: '#38b6ff',
    speedMult: 0.78,     // Mud baseline; physics.js cuts speed proportionally to submersion depth
    accelMult: 0.74,
    lateralGrip: 1.45,
    steerMult: 0.85,
    drag: 1.35,
    rumble: 0.35,
    wearRate: 0.0,
    dust: true,
  },
  OFFROAD: {
    label: 'ROUGH OFF-TRACK',
    color: '#ff7d54',
    speedMult: 0.58,     // Heavy slowdown off-track, especially with low Lift
    accelMult: 0.62,
    lateralGrip: 2.1,
    steerMult: 0.86,
    drag: 1.70,
    rumble: 1.7,
    wearRate: 20.0,      // Severe integrity wear on rough off-track terrain
    dust: true,
  },
  BOOST: {
    label: 'BOOST PAD!',
    color: '#35ffff',
    speedMult: 1.38,
    accelMult: 1.4,
    lateralGrip: 6.5,
    drag: 0.35,
    rumble: 0.4,
    dust: false,
  },
  PIT_STRIP: {
    label: 'PIT STRIP (+)',
    color: '#ff66f0',
    speedMult: 0.98,
    accelMult: 0.98,
    lateralGrip: 7.0,
    drag: 0.55,
    rumble: 0.15,
    dust: false,
  },
  WALL: {
    label: 'BARRIER',
    color: '#ff3b3b',
    speedMult: 0.45,
    accelMult: 0.5,
    lateralGrip: 4.0,
    drag: 2.5,
    rumble: 2.5,
    dust: false,
  },
  OUT_OF_BOUNDS: {
    label: 'OUT OF BOUNDS!',
    color: '#ff2b2b',
    speedMult: 0.0,
    accelMult: 0.0,
    lateralGrip: 4.0,
    drag: 3.0,
    rumble: 3.5,
    dust: false,
  },
};

export const DNF_REASONS = {
  IMPACT: 'impact',
  WEAR: 'wear',
  OOB: 'oob',
  FISHING: 'fishing',
  QUIT: 'quit',
  FORFEIT: 'forfeit',
};

export function getDnfBannerText(reason) {
  switch (reason) {
    case DNF_REASONS.WEAR:
      return 'BREAK DOWN!';
    case DNF_REASONS.OOB:
      return 'OUT OF BOUNDS!';
    case DNF_REASONS.FISHING:
      return 'ATTEMPTED FISHING MINIGAME';
    case DNF_REASONS.QUIT:
      return 'QUIT!';
    case DNF_REASONS.FORFEIT:
      return 'FORFEITED!';
    case DNF_REASONS.IMPACT:
    default:
      return 'WRECKED!';
  }
}

export function getDnfShortLabel(reason) {
  switch (reason) {
    case DNF_REASONS.WEAR:
      return 'BREAK DOWN';
    case DNF_REASONS.OOB:
      return 'OUT OF BOUNDS';
    case DNF_REASONS.FISHING:
      return 'ATTEMPTED FISHING MINIGAME';
    case DNF_REASONS.QUIT:
      return 'QUIT';
    case DNF_REASONS.FORFEIT:
      return 'FORFEIT';
    case DNF_REASONS.IMPACT:
    default:
      return 'WRECKED';
  }
}
