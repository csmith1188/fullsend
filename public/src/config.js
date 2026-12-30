// Core configuration, Mode 7 projection parameters, and vehicle presets.
// Structured so brand-name offroad SUVs/trucks can be expanded cleanly later.

import { computeBuildStats, normalizeQualityId, optionSlotCount, runSimHook } from './parts-data.js';
import { buildAiTemplatesMap } from './vehicle-templates.js';
import { enginePowerFromDelta, torqueFlatFromDelta, massFromWeight, drivelineSpec, gearTable, gearedTopSpeed, tractionLimit } from './sim/driveline.js';
import { neutralMechProfile, mechSpecScalars, mechGripFor } from './sim/mech-profile.js';
import { MATERIALS } from './sim/materials.js';
import { TORQUE_FLAT_SCALE, OVERWEIGHT_LIFT_LOSS, BASE_GEAR_RATIOS, C_ROLL_PAVEMENT } from './sim/constants.js';

export const SCREEN_W = 480;
export const SCREEN_H = 270;
export const HORIZON_Y = 92; // Sky above, Mode 7 ground below

export const TOTAL_LAPS = 3;
// Start sequence: the 3-2-1 countdown. Contest & Tournament races hold on the grid first (a quiet
// delay, then a banter voiceline), so their countdownTimer starts above RACE_COUNTDOWN_SEC.
export const RACE_COUNTDOWN_SEC = 3;
export const PRE_RACE_BANTER_DELAY_SEC = 1;
export const PRE_RACE_BANTER_SEC = 2;

/** How long a car must keep going the wrong way before the warning, so turning on a bypass doesn't trigger it. */
export const WRONG_WAY_DELAY_SEC = 2;

/** Initial countdownTimer for a race, including the pre-race banter hold when it has one. */
export function getRaceStartTimer(hasBanter) {
  return RACE_COUNTDOWN_SEC + (hasBanter ? PRE_RACE_BANTER_DELAY_SEC + PRE_RACE_BANTER_SEC : 0);
}
export const RACE_GRID_SIZE = 8;
export const TOURNAMENT_POINTS = [12, 9, 7, 5, 4, 3, 2, 1];
/** @deprecated Career modes no longer roll weather; Practice still picks weather explicitly. */
export const RAIN_CHANCE = 0;

// 5-speed transmission. torqueMult converts engine power into wheel torque.
// 1st (1.85) matches FIRST_GEAR_RATIO in sim/constants.js; 4th (0.90) holds the rated speed.
// 5th is a short overdrive.
// Defined in sim/constants.js; a build's own table (gearing parts) comes from gearTable(spec).
export const GEAR_RATIOS = BASE_GEAR_RATIOS;
export const SPEED_SCALE = 2.34375; // 2.34375x faster world movement (+25% over 1.875x) while keeping MPH readout identical
export const SPEED_TO_MPH = 1 / SPEED_SCALE; // Maxed Speed SUV (234.375 world units/s) = 100 MPH

export const MODE7 = {
  camHeight: 20,       // Camera elevation above ground plane
  camBackDist: 28,     // Chase distance behind player vehicle
  // Speed surge: camera drifts back when accelerating and closes in when braking, then recovers.
  camSurgeAccelGain: 0.09,   // extra back-distance per world-unit/s² while speeding up
  camSurgeBrakeGain: 0.06,   // forward pull per world-unit/s² while slowing down
  camSurgeMaxBack: 7,        // max extra distance (pull-away)
  camSurgeMaxForward: 13,    // max distance the camera closes in (28 -> 15 at the clamp)
  camSurgeAccelClamp: 300,   // ignore per-tick spikes beyond this (wall hits, respawn, net corrections)
  camSurgeAccelSmooth: 8,    // low-pass rate on measured acceleration (1/s)
  camSurgeEase: 5,           // rate the offset follows its target, incl. recovery (1/s)
  // Turn yaw/roll: on sharp turns the camera looks into the corner and banks toward it.
  // (Measured AI yaw rates: ~1 rad/s typical cornering, 2-3 rad/s sharp turns.)
  camTurnRateClamp: 4.0,     // ignore heading changes faster than this (rad/s): respawns, spin-outs
  camTurnRateSmooth: 6,      // low-pass rate on measured yaw rate (1/s)
  camTurnDeadzone: 0.3,      // yaw rate (rad/s) below which nothing happens (small corrections)
  camTurnFullSpeed: 120,     // speed (world units/s, ~51 MPH) where the effect reaches full strength
  camTurnYawGain: 0.10,      // look-into-turn angle (rad) per rad/s of yaw rate past the deadzone
  camTurnYawMax: 0.15,       // max look-into-turn angle (~8.6 deg)
  camTurnRollGain: 0.055,    // bank angle (rad) per rad/s past the deadzone; negative = lean outward
  camTurnRollMax: 0.075,     // max bank (~4.3 deg); split-screen views use about half
  camTurnEase: 4,            // rate yaw/roll follow their targets, incl. recovery (1/s)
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
    isStorm: false,
    headlights: true,
    ambient: 0.52,
    fogColor: [64, 78, 96],
    headlightGain: 0.75,
    skyFill: '#404e60',
    skyTopFill: '#0a101b',
  },
  storm: {
    id: 'storm',
    label: 'STORM',
    desc: 'HEAVY RAIN & LIGHTNING',
    isRain: true,
    isStorm: true,
    headlights: true,
    ambient: 0.36,
    fogColor: [42, 50, 66],
    headlightGain: 0.95,
    skyFill: '#2a3344',
    skyTopFill: '#070b14',
  },
  snow: {
    id: 'snow',
    label: 'SNOW',
    desc: 'SNOWFALL & ICE',
    isRain: false,
    isSnow: true,
    isStorm: false,
    headlights: false,
    ambient: 0.94,
    fogColor: [214, 224, 236],
    headlightGain: 0.35,
    skyFill: '#d5e2ef',
    skyTopFill: '#8aa0b6',
  },
  snowstorm: {
    id: 'snowstorm',
    label: 'SNOW STORM',
    desc: 'BLIZZARD, ICE & MUD GRIP',
    isRain: false,
    isSnow: true,
    isStorm: true,
    headlights: true,
    ambient: 0.68,
    fogColor: [168, 182, 198],
    headlightGain: 0.95,
    skyFill: '#5c6c80',
    skyTopFill: '#1c2836',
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
    desc: 'THE UNDERWORLD',
    isRain: false,
    headlights: true,
    ambient: 0.28,
    fogColor: [72, 12, 18],
    headlightGain: 1.1,
    skyFill: '#4a0514',
    skyTopFill: '#0e0006',
  },
};

export const WEATHER_LIST = [
  WEATHER_MODES.clear,
  WEATHER_MODES.rain,
  WEATHER_MODES.storm,
  WEATHER_MODES.snow,
  WEATHER_MODES.snowstorm,
  WEATHER_MODES.night,
  WEATHER_MODES.hell,
];

export function getWeatherMode(weatherId, isRain = false) {
  if (weatherId && WEATHER_MODES[weatherId]) {
    return WEATHER_MODES[weatherId];
  }
  return isRain ? WEATHER_MODES.rain : WEATHER_MODES.clear;
}

/** Rain, storms, snow, and snow storms activate each map's mud overlay. Snow draws that overlay as snow. */
export function weatherUsesMudLayer(weatherId) {
  return weatherId === 'rain' || weatherId === 'storm' || weatherId === 'snow' || weatherId === 'snowstorm';
}

function lerpChannel(a, b, t) {
  return Math.round(a + (b - a) * t);
}

function clamp01(v, fallback = 1) {
  if (!Number.isFinite(v)) return fallback;
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function cssRgb(rgb) {
  return `rgb(${rgb[0]},${rgb[1]},${rgb[2]})`;
}

/** Dry new-moon night: headlights and lamps carry the run. */
export const MOON_NEW_AMBIENT = 0.03;
/** Dry full-moon night: bright enough to race with headlights off. */
export const MOON_FULL_AMBIENT = 0.40;
/** Night ambient multiplier under rain and other overcast weather. */
export const INCLEMENT_NIGHT_DIM = 0.45;
/** Headlight gain on a rainy night, darker than a dry night. */
export const RAIN_NIGHT_HEADLIGHT_GAIN = 1.35;

function lerpRgb(from, to, t) {
  return [
    lerpChannel(from[0], to[0], t),
    lerpChannel(from[1], to[1], t),
    lerpChannel(from[2], to[2], t),
  ];
}

/** Night lighting for a moon illumination (1 = full, 0 = new). Rain darkens the same curve. */
export function moonNightLighting(isRain, illumination = 1) {
  const illum = clamp01(illumination, 1);
  const dryAmbient = MOON_NEW_AMBIENT + (MOON_FULL_AMBIENT - MOON_NEW_AMBIENT) * illum;
  const ambient = isRain ? dryAmbient * INCLEMENT_NIGHT_DIM : dryAmbient;
  const fogNew = isRain ? [3, 4, 8] : [4, 6, 12];
  const fogFull = isRain ? [18, 22, 32] : [36, 46, 72];
  const skyNew = isRain ? [3, 4, 8] : [6, 9, 18];
  const skyFull = isRain ? [16, 20, 30] : [28, 38, 70];
  const topNew = isRain ? [1, 1, 3] : [2, 3, 8];
  const topFull = isRain ? [6, 8, 14] : [12, 18, 40];
  return {
    ambient,
    fogColor: lerpRgb(fogNew, fogFull, illum),
    skyFill: cssRgb(lerpRgb(skyNew, skyFull, illum)),
    skyTopFill: cssRgb(lerpRgb(topNew, topFull, illum)),
    headlights: true,
    headlightGain: isRain ? RAIN_NIGHT_HEADLIGHT_GAIN : WEATHER_MODES.night.headlightGain,
    moonIllumination: illum,
  };
}

function applyMoonToNightPreset(weatherMode, illumination) {
  const lit = moonNightLighting(Boolean(weatherMode.isRain || weatherMode.isSnow), illumination);
  return {
    ...weatherMode,
    ambient: lit.ambient,
    fogColor: lit.fogColor,
    skyFill: lit.skyFill,
    skyTopFill: lit.skyTopFill,
    headlights: true,
    headlightGain: lit.headlightGain,
    moonIllumination: lit.moonIllumination,
  };
}

/** Night sky strip target for daylight crossfade (rain → moon-tinted rain, else night). */
export function nightSkyWeatherId(weatherMode) {
  if (!weatherMode) return 'night';
  if (weatherMode.id === 'hell' || weatherMode.id === 'night') return weatherMode.id;
  if (weatherMode.id === 'storm') return 'stormNight';
  if (weatherMode.id === 'snowstorm') return 'snowStormNight';
  if (weatherMode.id === 'snow' || weatherMode.isSnow) return 'snowNight';
  return weatherMode.isRain ? 'rainNight' : 'night';
}

/** Brighten a weather preset for one lightning flash. flash is 0..1. */
export function applyLightningFlash(weatherMode, flash) {
  const t = Math.max(0, Math.min(1, Number(flash) || 0));
  if (!weatherMode || t <= 0.001) return weatherMode;
  return {
    ...weatherMode,
    ambient: weatherMode.ambient + (1.2 - weatherMode.ambient) * t,
    lightningFlash: t,
  };
}

/**
 * Blend a weather preset toward night. daylight 1 is unchanged, 0 is night.
 * Practice/map-editor Night passes daylight null and still takes moon lighting.
 * Hell keeps its own sky and ambient; it is not a rain+night preset.
 */
export function blendDaylight(weatherMode, daylight, moonIllumination = 1) {
  if (!weatherMode) return weatherMode;
  if (weatherMode.id === 'hell') return weatherMode;
  const illum = clamp01(moonIllumination, 1);
  if (daylight == null || !Number.isFinite(daylight) || daylight >= 0.999) {
    if (weatherMode.id === 'night') {
      return applyMoonToNightPreset(weatherMode, illum);
    }
    return weatherMode;
  }
  const t = daylight < 0 ? 0 : daylight > 1 ? 1 : daylight;
  const night = moonNightLighting(Boolean(weatherMode.isRain || weatherMode.isSnow), illum);
  const lerp = (from, to) => from + (to - from) * t;
  const daySky = parseCssTriplet(weatherMode.skyFill);
  const nightSky = parseCssTriplet(night.skyFill);
  const sky = daySky && nightSky
    ? `rgb(${lerpChannel(nightSky[0], daySky[0], t)},${lerpChannel(nightSky[1], daySky[1], t)},${lerpChannel(nightSky[2], daySky[2], t)})`
    : weatherMode.skyFill;
  const dayTop = parseCssTriplet(weatherMode.skyTopFill);
  const nightTop = parseCssTriplet(night.skyTopFill);
  const skyTop = dayTop && nightTop
    ? `rgb(${lerpChannel(nightTop[0], dayTop[0], t)},${lerpChannel(nightTop[1], dayTop[1], t)},${lerpChannel(nightTop[2], dayTop[2], t)})`
    : weatherMode.skyTopFill;
  return {
    ...weatherMode,
    daylight: t,
    ambient: lerp(night.ambient, weatherMode.ambient),
    headlights: t < 0.82 || Boolean(weatherMode.headlights),
    headlightGain: lerp(night.headlightGain, weatherMode.headlightGain || 0),
    fogColor: [
      lerpChannel(night.fogColor[0], weatherMode.fogColor[0], t),
      lerpChannel(night.fogColor[1], weatherMode.fogColor[1], t),
      lerpChannel(night.fogColor[2], weatherMode.fogColor[2], t),
    ],
    skyFill: sky,
    skyTopFill: skyTop,
    moonIllumination: illum,
  };
}

function parseCssTriplet(color) {
  if (!color || typeof color !== 'string') return null;
  const hex = color.trim();
  if (hex[0] === '#' && hex.length === 7) {
    return [
      parseInt(hex.slice(1, 3), 16),
      parseInt(hex.slice(3, 5), 16),
      parseInt(hex.slice(5, 7), 16),
    ];
  }
  const rgb = hex.match(/^rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)$/i);
  if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
  return null;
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
  minivan: 9.0,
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
    color: [235, 58, 52],    // Rally Red (Lighter pavement harasser)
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
    color: [248, 192, 34],   // Baja Gold (Durable pavement sprinter)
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
    color: [44, 204, 96],    // Trail Green (Dirt, mud and rock specialist)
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
    color: [255, 118, 32],   // Sunset Orange (Durable dirt-groove runner)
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
    color: [176, 72, 245],   // Cyber Violet (AWD all-rounder)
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
    color: [48, 214, 206],   // Baja Teal (Heavy armored attacker)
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
    color: [245, 76, 172],   // Rally Magenta (Pavement leader)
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
    color: [212, 226, 244],  // Arctic Silver (Lightweight rock and hill climber)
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

/** DEAD vehicle: a broken part left it with no power output, or with locked steering. */
export function isVehicleDead(spec) {
  return Boolean(spec && (spec.noPowerOutput || spec.steeringBroken));
}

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
  // Rated speed scales roughly with P^0.4, so difficulty's speed scale becomes a power scale.
  const drive = drivelineSpec({
    dPower: dSpeed,
    dTorque: torqueFactor - 1,
    mass: weightFactor,
    cda: baseSpec.cda ?? 1,
    powerScale: Math.pow(Math.max(0.5, difficultyScale), 2.5),
  });

  return {
    ...baseSpec,
    baseAccel: baseSpec.accel * (1 + diffDelta * 1.3),
    topSpeed: drive.ratedSpeed,
    accel: drive.launchAccel,
    P: drive.P,
    T: drive.T,
    Thigh: drive.Thigh,
    mass: drive.mass,
    cda: drive.cda,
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
 *
 * Physics v5: mass is the real build weight (1.0 = 4,600 lb); Power sets wheel power P, Torque
 * sets low-rpm wheel torque T, and the rated top speed is the flat-pavement equilibrium of P
 * against rolling and aero resistance. Overweight builds sag (less lift) and lose handling;
 * the extra weight is already in the mass.
 *
 * `lab` scales P, T or mass before the speed is solved. Physics-lab sweeps only.
 */
/**
 * Soft floor: v unchanged above `knee`; below it an exponential approach to `floor` with slope 1
 * at the knee, so a worse stat is always a little worse and never reaches the floor.
 */
function softFloor(v, floor, knee) {
  if (v >= knee) return v;
  const a = knee - floor;
  return knee - a * (1 - Math.exp(-(knee - v) / a));
}

export function applyBuildToSpec(baseSpec, buildStats, lab = null) {
  const dPower = (buildStats.powerNorm - 0.5) * 2;       // [-0.9 .. +1.0]
  const dTorque = (buildStats.torqueNorm - 0.5) * 2;
  const dHandling = (buildStats.handlingNorm - 0.5) * 2;
  const lift = buildStats.liftNorm;

  const mass = massFromWeight(buildStats.totalWeight || 4600) * (lab?.massScale ?? 1);
  const weightFactor = mass;
  const isOverweight = Boolean(buildStats.isOverweight) && buildStats.totalWeight > buildStats.maxWeight;
  const overweight = isOverweight ? Math.min(0.55, Math.max(0, buildStats.overweightRatio || 0)) : 0;
  // Chassis physical properties (parts-data.js CHASSIS_PHYSICAL): drag area, yaw inertia, axle ratio.
  const physical = buildStats.chassisPhysical || null;
  // Part mechanical profile (sim/mech-profile.js): torque curve, gearing, grip, travel, aero.
  const mech = buildStats.mech || neutralMechProfile();
  const cda = (physical?.cda ?? baseSpec.cda ?? 1) * mech.cda * (lab?.cdaScale ?? 1);
  const yawResponse = 1 / (physical?.yawInertia ?? 1);
  const maxGears = buildStats.maxGears ?? (buildStats.transmissionMode === 'MANUAL' ? 5 : 4);
  const mechScalars = mechSpecScalars(mech);
  const firstGearRatio = gearTable({ ...mechScalars, maxGears })[0].torqueMult;
  const delivered = 1 - mech.parasitic;
  const drive = drivelineSpec({
    dPower,
    dTorque,
    mass,
    cda,
    powerScale: (lab?.powerScale ?? 1) * mech.powerScale * delivered,
    torqueScale: (lab?.torqueScale ?? 1) * (physical?.axleRatio ?? 1) * delivered,
    torqueLowScale: mech.torqueLow,
    torqueHighScale: mech.torqueHigh,
    cRoll: C_ROLL_PAVEMENT * mech.rollResist,
    firstGearRatio,
    tuning: lab?.tuning ?? null,
  });

  const enginePower = enginePowerFromDelta(dPower);
  const torqueFlat = torqueFlatFromDelta(dTorque);
  const powerFactor = enginePower;
  const torqueFactor = Math.max(0.45, 1 + dTorque * 0.55);

  const handlingWeightMult = Math.pow(1 / weightFactor, 0.16) * (1 - overweight * 0.28);
  const weightWearMult = 1 + overweight * 1.8;

  let spec = {
    ...baseSpec,
    baseAccel: baseSpec.accel,
    body: buildStats.body,
    topSpeed: drive.ratedSpeed,
    accel: drive.launchAccel,
    P: drive.P,
    T: drive.T,
    Thigh: drive.Thigh,
    mass: drive.mass,
    cda: drive.cda,
    dPower,
    torqueFactor,
    powerFactor,
    enginePower,
    torqueFlat,
    // Soft floors (were hard floors at 0.80 / 0.78): the worst builds keep about the old value
    // and every handling point still counts.
    handling: baseSpec.handling * softFloor((1 + dHandling * 0.24) * handlingWeightMult, 0.76, 0.92) * yawResponse,
    handlingFactor: softFloor((1 + dHandling * 0.34) * handlingWeightMult, 0.74, 0.90) * yawResponse,
    yawResponse,
    liftFactor: lift * (1 - OVERWEIGHT_LIFT_LOSS * overweight),
    weightFactor,
    weightWearMult,
    overweightRatio: overweight,
    liftArmor: buildStats.liftArmor ?? Math.min(0.92, lift * 0.78),
    impactArmor: buildStats.impactArmor || 0,
    wearArmor: buildStats.wearArmor || 0,
    transmissionMode: buildStats.transmissionMode || 'AUTO',
    maxGears,
    drivetrainMode: buildStats.drivetrainMode || 'AWD',
    baseDrivetrainMode: buildStats.baseDrivetrainMode || buildStats.drivetrainMode || 'AWD',
    frontBrakeFactor: buildStats.frontBrakeFactor ?? 1.0,
    rearBrakeFactor: buildStats.rearBrakeFactor ?? 1.0,
    capabilities: { ...(buildStats.capabilities || {}) },
    _compiledHooks: buildStats._compiledHooks || null,
    hasLightBar: Boolean(buildStats.hasLightBar),
    hasCucarachaHorn: Boolean(buildStats.hasCucarachaHorn),
    hasSnorkel: Boolean(buildStats.hasSnorkel),
    engineBroken: Boolean(buildStats.engineBroken),
    transmissionBroken: Boolean(buildStats.transmissionBroken),
    transmissionMissing: Boolean(buildStats.transmissionMissing),
    steeringBroken: Boolean(buildStats.steeringBroken),
    axlesBroken: Boolean(buildStats.axlesBroken),
    frontAxleBroken: Boolean(buildStats.frontAxleBroken),
    rearAxleBroken: Boolean(buildStats.rearAxleBroken),
    drivetrainBroken: Boolean(buildStats.drivetrainBroken),
    frontBrakesBroken: Boolean(buildStats.frontBrakesBroken),
    rearBrakesBroken: Boolean(buildStats.rearBrakesBroken),
    tiresBroken: Boolean(buildStats.tiresBroken),
    suspensionBroken: Boolean(buildStats.suspensionBroken),
    noPowerOutput: Boolean(buildStats.noPowerOutput),
    rigQuality: buildStats.rigQuality ?? 0.5,
    offroadGrip: baseSpec.offroadGrip * Math.max(0.72, (1 + dHandling * 0.10) * handlingWeightMult),
    ...mechScalars,
  };

  if (buildStats._compiledHooks && buildStats._compiledHooks.sim && buildStats._compiledHooks.sim.onBuildSpec) {
    spec = runSimHook(buildStats._compiledHooks, 'onBuildSpec', { buildStats, baseSpec }, spec);
  }
  // Highest speed the gearbox can actually hold on flat pavement (short gearing can rev out first).
  spec.gearedTopSpeed = gearedTopSpeed(spec);
  // Garage launch figure: 1st-gear pull, but no more than the driven tyres can put down on dry
  // pavement (a light, powerful two-wheel-drive car spins its tyres off the line).
  if (Number.isFinite(spec.accel) && Number.isFinite(spec.mass)) {
    const launchMode = spec.drivetrainMode === 'SELECT_4WD' ? 'RWD' : (spec.drivetrainMode || 'AWD');
    const grip = MATERIALS.PAVEMENT.grip * mechGripFor(spec, 'PAVEMENT');
    const roll = C_ROLL_PAVEMENT * (spec.mechRollResist ?? 1) * spec.mass;
    spec.accel = Math.min(spec.accel, Math.max(0, tractionLimit(spec.mass, grip, launchMode) - roll) / spec.mass);
  }
  return spec;
}

// Curated weight-legal part build templates for the 8 AI opponents (2 per chassis).
// Loaded from public/data/vehicle-templates.json (editable via Garage Studio).
export const AI_BUILD_TEMPLATES = buildAiTemplatesMap();

const BALANCE_CHASSIS_ORDER = ['truck', 'suv_4dr', 'cars', 'compact_2dr'];

// Maximized template first, then the minimized one.
const AI_IDS_BY_CHASSIS = {
  truck: ['ai_teal', 'ai_crimson'],
  suv_4dr: ['ai_emerald', 'ai_gold'],
  cars: ['ai_magenta', 'ai_orange'],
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
  // A lower class has fewer option slots: template options are in priority order, so the last ones go.
  parts.options = (tpl.options || []).slice(0, optionSlotCount(tpl.chassisId, quality)).map((partId) => ({ partId, quality, broken: false }));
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
    speedMult: 0.95,     // Smooth packed dirt: fast, 50% normal handling + full lift handling bonus, no lift damage
    accelMult: 0.92,
    lateralGrip: 6.1,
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
  ICE: {
    label: 'ICE',
    color: '#d7eef8',
    speedMult: 0.96,
    accelMult: 0.88,
    lateralGrip: 0.28,   // Almost no lateral bite
    steerMult: 0.62,
    drag: 0.28,
    rumble: 0.05,
    wearRate: 0.0,
    dust: false,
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
  TIME_LIMIT: 'time_limit',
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
    case DNF_REASONS.TIME_LIMIT:
      return 'OUT OF TIME!';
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
    case DNF_REASONS.TIME_LIMIT:
      return 'OUT OF TIME';
    case DNF_REASONS.IMPACT:
    default:
      return 'WRECKED';
  }
}
