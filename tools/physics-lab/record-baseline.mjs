// Record a versioned physics baseline.
//
//   node tools/physics-lab/record-baseline.mjs --src <checkout dir> --label c89c504
//
// Runs analytic strip tests for every named build, AI laps on every map, and a tick-cost sample.
// Everything except `cost` is deterministic for a given checkout.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DT, REPO_ROOT, labBuilds, loadSim, makeStrip, neutralInput, parseArgs, round, runAiRace,
  spawnOnStrip, stepOnStrip, withManualShifts,
} from './lib.mjs';

const args = parseArgs();
const root = path.resolve(args.src || REPO_ROOT);
const label = args.label || 'working-tree';
const sim = await loadSim(root);
const MPH = sim.config.SPEED_TO_MPH;
const builds = labBuilds(sim, { reference: true });
const flat = makeStrip();
const SEEDS = [1, 7, 42, 1337, 90210];

function accelTimes(build) {
  const { racer } = spawnOnStrip(sim, build, flat);
  const at = {};
  for (let k = 0; k < 60 * 60; k++) {
    stepOnStrip(sim, racer, flat, withManualShifts(racer, { throttle: 1 }), k);
    for (const mph of [30, 60, 80]) if (at[mph] == null && racer.speed * MPH >= mph) at[mph] = (k + 1) * DT;
  }
  return { zeroTo30: round(at[30]), zeroTo60: round(at[60]), zeroTo80: round(at[80]), topMph: round(racer.speed * MPH, 1) };
}

function rollUntil(build, { from, to, input, gear, transmission = null, maxSec = 120 }) {
  const { racer } = spawnOnStrip(sim, build, flat, { speed: from, gear, transmission });
  let k = 0;
  while (racer.vx > to && k < maxSec / DT) stepOnStrip(sim, racer, flat, input, k++);
  return { distance: round(racer.x, 1), seconds: round(k * DT) };
}

/** Deceleration of the service brake alone: braking minus coasting from the same state. */
function brakeOnlyDecel(build, speed) {
  const loss = (input) => {
    const { racer } = spawnOnStrip(sim, build, flat, { speed, gear: 4 });
    for (let k = 0; k < 3; k++) stepOnStrip(sim, racer, flat, input, k);
    return (speed - racer.vx) / (3 * DT);
  };
  return round(loss({ brake: 1 }) - loss({}), 2);
}

/** Speed held after 40 s of full throttle up a constant grade (0 = stalled or rolling back). */
function gradeSpeed(build, grade, surface = 'PAVEMENT') {
  const strip = makeStrip({ surface, height: (x) => x * grade });
  const { racer } = spawnOnStrip(sim, build, strip, { speed: 20 });
  for (let k = 0; k < 60 * 40 && !racer.exploded; k++) {
    racer.integrity = 100; // isolate the drivetrain from climb damage
    stepOnStrip(sim, racer, strip, withManualShifts(racer, { throttle: 1 }), k);
  }
  return round(Math.max(0, racer.vx) * MPH, 1);
}

function yawFromRest(build, input) {
  const { racer } = spawnOnStrip(sim, build, flat);
  for (let k = 0; k < 60; k++) stepOnStrip(sim, racer, flat, input, k);
  return round(Math.abs(racer.heading), 4);
}

function measureBuild(build) {
  const { stats, spec } = spawnOnStrip(sim, build, flat);
  const coastByGear = {};
  for (const gear of [1, 2, 3, 4, 5]) {
    coastByGear[gear] = rollUntil(build, { from: 40, to: 15, input: {}, gear, transmission: 'MANUAL' });
  }
  return {
    chassisId: build.chassisId,
    raceReady: Boolean(stats.isRaceReady),
    overweight: Boolean(stats.isOverweight),
    weightLb: stats.totalWeight,
    maxWeightLb: stats.maxWeight,
    weightFactor: round(spec.weightFactor, 4),
    raw: { power: round(stats.totals.power, 2), torque: round(stats.totals.torque, 2), handling: round(stats.totals.handling, 2), lift: round(stats.totals.lift, 2) },
    norm: { power: round(stats.powerNorm), torque: round(stats.torqueNorm), handling: round(stats.handlingNorm), lift: round(stats.liftNorm) },
    armor: { impact: round(stats.impactArmor), wear: round(stats.wearArmor), lift: round(stats.liftArmor) },
    ratedMph: round(spec.topSpeed * MPH, 1),
    accel: accelTimes(build),
    stopFrom160: rollUntil(build, { from: 160, to: 2, input: { brake: 1 }, gear: 4 }),
    coast160to40: rollUntil(build, { from: 160, to: 40, input: {}, gear: 4 }),
    coastByGear,
    brakeOnlyDecel: { at60: brakeOnlyDecel(build, 60), at100: brakeOnlyDecel(build, 100), at160: brakeOnlyDecel(build, 160) },
    gradeMph: Object.fromEntries([0.05, 0.15, 0.3, 0.45, 0.6].map((g) => [g, gradeSpeed(build, g)])),
    yawFromRest: { steer: yawFromRest(build, { steer: 1 }), steerAndDrift: yawFromRest(build, { steer: 1, drift: true }) },
  };
}

/** Bytes of racer state in one eight-car online snapshot, two seconds into a race. */
function snapshotBytes() {
  const descriptor = sim.raceSim.buildRaceDescriptor({ mode: 'TOURNAMENT', mapId: 'canyon-rally', includeAI: true, seed: 7, p1Build: builds.benchmark_trail_suv });
  const state = sim.raceSim.createRaceSimulation(descriptor, sim.loader.loadServerTrack('canyon-rally', false));
  for (let k = 0; k < 120; k++) sim.raceSim.stepRaceSimulation(state, { p1Input: neutralInput({ throttle: 1 }), particles: [] });
  return JSON.stringify(state.racers.map((r) => sim.room.serializeRacerSnapshot(r))).length;
}

function tickCost() {
  const out = {};
  for (const [name, mapId, includeAI] of [['solo', 'canyon-rally', false], ['eight', 'canyon-rally', true], ['eightLargeMap', 'abyss-marathon', true]]) {
    const runs = [];
    for (let i = 0; i < 3; i++) {
      const descriptor = sim.raceSim.buildRaceDescriptor({ mode: includeAI ? 'TOURNAMENT' : 'TIME_TRIAL', mapId, includeAI, seed: 7, p1Build: builds.benchmark_trail_suv });
      const state = sim.raceSim.createRaceSimulation(descriptor, sim.loader.loadServerTrack(mapId, false));
      const t0 = performance.now();
      for (let k = 0; k < 6000; k++) {
        sim.raceSim.stepRaceSimulation(state, { p1Input: neutralInput({ throttle: 1, steer: Math.round(Math.sin(k / 40) * 1000) / 1000 }), particles: [] });
      }
      runs.push(((performance.now() - t0) / 6000) * 1000);
    }
    runs.sort((a, b) => a - b);
    out[`${name}UsPerTick`] = round(runs[1], 1);
  }
  return out;
}

const result = {
  label,
  format: 1,
  sim: { protocol: sim.raceSim.SIM_PROTOCOL_VERSION, dt: DT, speedScale: sim.config.SPEED_SCALE },
  node: process.version,
  builds: {},
  laps: {},
  fields: {},
};

for (const [id, build] of Object.entries(builds)) result.builds[id] = measureBuild(build);
console.error(`Measured ${Object.keys(result.builds).length} builds.`);

const lapBuilds = ['starter', 'benchmark_street_car', 'benchmark_rally_compact', 'benchmark_trail_suv', 'benchmark_lifted_truck'];
for (const map of sim.trackData.MAPS) {
  result.laps[map.id] = {};
  for (const id of lapBuilds) {
    result.laps[map.id][id] = SEEDS.map((seed) => {
      const run = runAiRace(sim, { build: builds[id], mapId: map.id, seed });
      return {
        seed, time: round(run.time), dnf: run.dnf, lapsDone: round(run.progressLaps, 2), integrityLost: round(run.integrityLost, 1),
        brokenParts: run.brokenParts, jumps: run.jumps, longestAirSec: round(run.longestAirSec), topSpeed: round(run.topSpeed, 1), digest: run.digest,
      };
    });
  }
  const field = runAiRace(sim, { build: builds.benchmark_trail_suv, mapId: map.id, includeAI: true, seed: 7 });
  result.fields[map.id] = { order: field.order.map((r) => ({ ...r, time: round(r.time) })), ticks: field.ticks, digest: field.digest };
  console.error(`Raced ${map.id}.`);
}

result.snapshotBytes = snapshotBytes();
result.cost = { cpu: os.cpus()[0]?.model.trim(), ...tickCost() };

const outPath = path.resolve(args.out || path.join(REPO_ROOT, 'tools/physics-lab/baselines', `${label}.json`));
fs.writeFileSync(outPath, `${JSON.stringify(result, null, 1)}\n`);
console.error(`Wrote ${path.relative(REPO_ROOT, outPath)}`);
