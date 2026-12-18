// Headless Power & Torque Rebalance Benchmark
// Compares representative builds across synthetic dyno/grade/terrain tests and real tracks.
// Run before and after physics changes: node tools/test-power-torque-rebalance.mjs

import { VEHICLES, applyBuildToSpec, SPEED_TO_MPH, GEAR_RATIOS } from '../public/src/config.js';
import { MAPS, SURFACE_TYPES } from '../public/src/track-data.js';
import { computeBuildStats } from '../public/src/parts-data.js';
import { createRacer, stepRacerPhysics, spawnTrackBoulders, resolveBoulderCollisions, stepBoulders } from '../public/src/physics.js';
import { initAIProfile, computeAIInput } from '../public/src/ai.js';
import { loadServerTrack } from '../server/track-loader.mjs';

const DT = 1 / 60;

function makeBuild(name, {
  chassisId = 'suv_4dr',
  quality = 'STANDARD',
  engine = 'engine_medium',
  transmission = 'trans_od_med',
  drivetrain = 'drivetrain_awd',
  tires = 'tires_32',
  frontSuspension = 'front_spring_shocks',
  rearSuspension = 'rear_spring_shocks',
  frontAxle = 'front_axle_straight',
  rearAxle = 'rear_axle_straight',
  frontBrakes = 'front_brakes_disc',
  rearBrakes = 'rear_brakes_disc',
  steering = 'steering_pitman',
  options = [],
} = {}) {
  const mk = (partId, q = quality) => ({ partId, quality: q, broken: false });
  return {
    id: name.toLowerCase().replace(/[^a-z0-9]+/g, '_'),
    name,
    chassisId,
    chassisQuality: quality,
    colorIdx: 0,
    parts: {
      frontSuspension: mk(frontSuspension),
      rearSuspension: mk(rearSuspension),
      frontAxle: mk(frontAxle),
      rearAxle: mk(rearAxle),
      frontBrakes: mk(frontBrakes),
      rearBrakes: mk(rearBrakes),
      steering: mk(steering),
      engine: mk(engine),
      tires: mk(tires),
      transmission: mk(transmission),
      drivetrain: mk(drivetrain),
      options: options.map((id) => mk(id)),
    },
  };
}

function makeStarterExplorer() {
  return makeBuild('Starter Explorer (LOW)', {
    chassisId: 'suv_4dr',
    quality: 'LOW',
    engine: 'engine_light',
    transmission: 'trans_auto_med',
    drivetrain: 'drivetrain_fwd',
    tires: 'tires_28',
    frontSuspension: 'front_leaf',
    rearSuspension: 'rear_leaf',
    frontAxle: 'front_axle_straight',
    rearAxle: 'rear_axle_straight',
    frontBrakes: 'front_brakes_drum',
    rearBrakes: 'rear_brakes_drum',
    steering: 'steering_pitman',
  });
}

function makeSyntheticTrack({ surface = SURFACE_TYPES.PAVEMENT, slope = 0, latSlope = 0, isRain = false } = {}) {
  return {
    width: 100000,
    height: 100000,
    isRain,
    boulders: [],
    collidableScenery: [],
    getSurfaceAt: () => surface,
    getHeightAt: (x, y) => x * slope + y * latSlope,
    getSlopeAlong: (_x, _y, dx, dy) => dx * slope + dy * latSlope,
    getWaterDepthAt: () => 0,
    findNearestSplinePoint: () => ({ t: 0, x: 0, y: 0, tx: 1, ty: 0, dist: 0 }),
    findClosestSpline: () => ({ idx: 0, t: 0, x: 0, y: 0, tx: 1, ty: 0, dist: 0, point: { t: 0, x: 0, y: 0, tx: 1, ty: 0 } }),
    getProgress: () => 0,
  };
}

function runStraightDyno(build, { maxGearsOverride = null, boost = false, durationSec = 28 } = {}) {
  const stats = computeBuildStats(build);
  const spec = applyBuildToSpec(VEHICLES[0], stats);
  if (maxGearsOverride != null) spec.maxGears = maxGearsOverride;
  const track = makeSyntheticTrack({ surface: SURFACE_TYPES.PAVEMENT, slope: 0 });
  const racer = createRacer(spec, { x: 0, y: 0, angle: 0, heading: 0 }, true, 0, 0, spec.transmissionMode || 'AUTO');
  racer.integrity = 100;

  let t30 = null;
  let t60 = null;
  let t80 = null;
  let peakMph = 0;
  let endMph = 0;
  let endGear = 1;
  const particles = [];
  const totalTicks = Math.round(durationSec / DT);

  for (let tick = 1; tick <= totalTicks; tick++) {
    const t = tick * DT;
    // Keep integrity topped up if testing boost
    if (boost) racer.integrity = 100;
    const input = { throttle: 1, brake: 0, steer: 0, lean: 0, drift: false, boost, clutch: false, reverse: false, shiftUp: false, shiftDown: false, toggle4wd: false };
    stepRacerPhysics(racer, input, track, DT, t, particles, 3, false);
    const mph = racer.speed * SPEED_TO_MPH;
    if (mph > peakMph) peakMph = mph;
    if (t30 === null && mph >= 30) t30 = t;
    if (t60 === null && mph >= 60) t60 = t;
    if (t80 === null && mph >= 80) t80 = t;
    if (tick === totalTicks) {
      endMph = mph;
      endGear = racer.gear;
    }
  }

  return {
    ratedMph: spec.topSpeed * SPEED_TO_MPH,
    launchAccel: spec.accel,
    weight: stats.totalWeight,
    powerNorm: stats.powerNorm,
    torqueNorm: stats.torqueNorm,
    peakMph,
    endMph,
    endGear,
    t0_30: t30,
    t30_60: (t30 != null && t60 != null) ? (t60 - t30) : null,
    t60_80: (t60 != null && t80 != null) ? (t80 - t60) : null,
    t0_60: t60,
  };
}

function runGradeTest(build, slope, { surface = SURFACE_TYPES.PAVEMENT, startMph = 35, durationSec = 12 } = {}) {
  const stats = computeBuildStats(build);
  const spec = applyBuildToSpec(VEHICLES[0], stats);
  const track = makeSyntheticTrack({ surface, slope });
  const racer = createRacer(spec, { x: 0, y: 0, angle: 0, heading: 0 }, true, 0, 0, spec.transmissionMode || 'AUTO');
  racer.vx = startMph / SPEED_TO_MPH;
  racer.speed = racer.vx;
  racer.gear = 2;
  const particles = [];
  const ticks = Math.round(durationSec / DT);
  for (let i = 0; i < ticks; i++) {
    racer.integrity = 100;
    stepRacerPhysics(racer, { throttle: 1, brake: 0, steer: 0, lean: 0, drift: false, boost: false, clutch: false, reverse: false, shiftUp: false, shiftDown: false, toggle4wd: false }, track, DT, (i + 1) * DT, particles, 3, false);
  }
  return { steadyMph: racer.speed * SPEED_TO_MPH, gear: racer.gear };
}

function findMaxSustainableIncline(build) {
  let lo = 0.05;
  let hi = 1.10;
  for (let iter = 0; iter < 14; iter++) {
    const mid = (lo + hi) * 0.5;
    const res = runGradeTest(build, mid, { surface: SURFACE_TYPES.DIRT, startMph: 20, durationSec: 8 });
    if (res.steadyMph >= 10) lo = mid;
    else hi = mid;
  }
  return lo;
}

function runRoughDirtTest(build, { latSlope = 0.55, slope = 0.06, durationSec = 14 } = {}) {
  const stats = computeBuildStats(build);
  const spec = applyBuildToSpec(VEHICLES[0], stats);
  const track = makeSyntheticTrack({ surface: SURFACE_TYPES.DIRT, slope, latSlope });
  const racer = createRacer(spec, { x: 0, y: 0, angle: 0, heading: 0 }, true, 0, 0, spec.transmissionMode || 'AUTO');
  const particles = [];
  const ticks = Math.round(durationSec / DT);
  for (let i = 0; i < ticks; i++) {
    racer.integrity = 100;
    stepRacerPhysics(racer, { throttle: 1, brake: 0, steer: 0, lean: 0, drift: false, boost: false, clutch: false, reverse: false, shiftUp: false, shiftDown: false, toggle4wd: false }, track, DT, (i + 1) * DT, particles, 3, false);
  }
  return { steadyMph: racer.speed * SPEED_TO_MPH, gear: racer.gear };
}

function runTrackTime(build, mapId, laps = 3) {
  const track = loadServerTrack(mapId, false);
  const mapDef = MAPS.find((m) => m.id === mapId);
  const stats = computeBuildStats(build);
  const spec = applyBuildToSpec(VEHICLES[0], stats);
  const grid = track.getStartGrid(1);
  const racer = createRacer(spec, grid[0], false, 0, track.getHeightAt(grid[0].x, grid[0].y), spec.transmissionMode || 'AUTO');
  initAIProfile(racer, 0, 1.05, 1337);
  const boulders = spawnTrackBoulders(track, 1337);
  const particles = [];
  const maxTicks = 60 * 240;

  for (let tick = 1; tick <= maxTicks; tick++) {
    const input = computeAIInput(racer, track, [racer], null, DT);
    stepRacerPhysics(racer, input, track, DT, tick * DT, particles, laps, true);
    resolveBoulderCollisions([racer], boulders, particles);
    stepBoulders(boulders, track, DT, particles);
    if (racer.exploded) return { time: null, dnf: racer.dnfReason || 'WRECK', mapName: mapDef.name };
    if (racer.finished) return { time: racer.finishTime, dnf: null, mapName: mapDef.name };
  }
  return { time: null, dnf: 'TIMEOUT', mapName: mapDef.name };
}

function fmt(n, d = 2) {
  return n == null || !Number.isFinite(n) ? '   — ' : n.toFixed(d).padStart(6);
}

const BUILDS = [
  // Starter & Neutral reference
  makeStarterExplorer(),
  // 1. Engine comparison on identical Standard 4-Door SUV (5-speed OD)
  makeBuild('SUV + Inline-4',   { engine: 'engine_light' }),
  makeBuild('SUV + V6 (Neutral)', { engine: 'engine_medium' }),
  makeBuild('SUV + Perf V8',    { engine: 'engine_v8' }),
  makeBuild('SUV + Heavy Diesel', { engine: 'engine_diesel' }),
  // 2. Isolated Power & Torque upgrades on V6 SUV
  makeBuild('SUV V6 + Intake (+1P)',   { engine: 'engine_medium', options: ['opt_intake'] }),
  makeBuild('SUV V6 + Turbo (+3P)',    { engine: 'engine_medium', options: ['opt_turbo'] }),
  makeBuild('SUV V6 + Superch (+1P+3T)', { engine: 'engine_medium', options: ['opt_supercharger'] }),
  makeBuild('SUV V6 + Lockers (+3T)',  { engine: 'engine_medium', options: ['opt_lockers'] }),
  // 3. Transmission gearing on V6 SUV
  makeBuild('SUV V6 + High-Gear OD',   { engine: 'engine_medium', transmission: 'trans_od_high' }),
  makeBuild('SUV V6 + Low-Gear OD',    { engine: 'engine_medium', transmission: 'trans_od_low' }),
  makeBuild('SUV V6 + Auto 4 Med',     { engine: 'engine_medium', transmission: 'trans_auto_med' }),
  // 4. Weight sweeps (same V6 / V8 / Diesel across chassis & armor)
  makeBuild('Car + Inline-4 (Light)',  { chassisId: 'cars', engine: 'engine_light', frontAxle: 'front_axle_independent', rearAxle: 'rear_axle_independent', tires: 'tires_28' }),
  makeBuild('Car + Perf V8 + Turbo',   { chassisId: 'cars', engine: 'engine_v8', frontAxle: 'front_axle_independent', rearAxle: 'rear_axle_independent', tires: 'tires_28', options: ['opt_turbo'] }),
  makeBuild('Truck + V8 (Heavy)',      { chassisId: 'truck', engine: 'engine_v8', frontAxle: 'front_axle_heavy', rearAxle: 'rear_axle_heavy', tires: 'tires_36' }),
  makeBuild('Truck + Diesel (Heavy)',  { chassisId: 'truck', engine: 'engine_diesel', frontAxle: 'front_axle_heavy', rearAxle: 'rear_axle_heavy', tires: 'tires_36' }),
  makeBuild('Truck + Diesel + Armor',  { chassisId: 'truck', engine: 'engine_diesel', frontAxle: 'front_axle_heavy', rearAxle: 'rear_axle_heavy', tires: 'tires_40', options: ['opt_stinger', 'opt_sliders', 'opt_armor', 'opt_roll_cage'] }),
];

console.log('\n=== DYNO, GRADE & ROUGH-TERRAIN BENCHMARK ===');
console.log(
  'Build'.padEnd(28) +
  '  Wt  ' +
  ' Rated' +
  ' 4th  ' +
  ' 5th  ' +
  ' %Rat ' +
  ' 0-30 ' +
  ' 30-60' +
  ' 60-80' +
  ' Gr15%' +
  ' Gr25%' +
  ' MaxGr' +
  ' DirtR'
);
console.log('-'.repeat(106));

for (const b of BUILDS) {
  const d4 = runStraightDyno(b, { maxGearsOverride: 4, durationSec: 22 });
  const d5 = runStraightDyno(b, { durationSec: 28 });
  const g15 = runGradeTest(b, 0.15);
  const g25 = runGradeTest(b, 0.25);
  const maxGr = findMaxSustainableIncline(b) * 100;
  const dirt = runRoughDirtTest(b);
  const pctRated = (d5.endMph / d5.ratedMph) * 100;

  console.log(
    b.name.padEnd(28) +
    String(Math.round(d5.weight)).padStart(6) +
    fmt(d5.ratedMph, 1) +
    fmt(d4.endMph, 1) +
    fmt(d5.endMph, 1) +
    fmt(pctRated, 0) +
    fmt(d5.t0_30, 2) +
    fmt(d5.t30_60, 2) +
    fmt(d5.t60_80, 2) +
    fmt(g15.steadyMph, 1) +
    fmt(g25.steadyMph, 1) +
    fmt(maxGr, 1) +
    fmt(dirt.steadyMph, 1)
  );
}

// Representative track laps for key builds
const TRACK_IDS = ['velocity-flats', 'switchback-gorge', 'velocity-ridge', 'serpent-gorge', 'diablo-bypass', 'mach-canyon'];
const TRACK_BUILDS = [
  BUILDS[0],  // Starter Explorer
  BUILDS[1],  // SUV Inline-4
  BUILDS[2],  // SUV V6
  BUILDS[3],  // SUV V8
  BUILDS[4],  // SUV Diesel
  BUILDS[12], // Car Inline-4
  BUILDS[13], // Car V8 Turbo
  BUILDS[14], // Truck V8
  BUILDS[15], // Truck Diesel
];

console.log('\n=== TRACK LAP BENCHMARKS (3 LAPS, AI) ===');
console.log('Build'.padEnd(26) + TRACK_IDS.map((id) => id.slice(0, 11).padStart(12)).join(''));
console.log('-'.repeat(26 + TRACK_IDS.length * 12));

for (const b of TRACK_BUILDS) {
  let row = b.name.padEnd(26);
  for (const mapId of TRACK_IDS) {
    const res = runTrackTime(b, mapId, 3);
    row += (res.time != null ? `${res.time.toFixed(1)}s` : `DNF(${res.dnf})`).padStart(12);
  }
  console.log(row);
}
