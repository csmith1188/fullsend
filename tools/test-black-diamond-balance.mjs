// Headless verification & balance test for:
// 1. Cup Classes (LOW / STANDARD / HIGH) economics, online eligibility, and part-based AI builds
// 2. All 6 Black Diamond Cup 2x maps (navigability, wreck rate, and Low/Std/High progression)

import { VEHICLES, createAiBuild, buildAiRacerSpec, SPEED_TO_MPH } from '../public/src/config.js';
import {
  CUPS,
  CUP_CLASS_LIST,
  getCupEntryFee,
  getCupPayouts,
  getMapsByCup,
} from '../public/src/track-data.js';
import {
  computeBuildStats,
  checkBuildClassEligibility,
} from '../public/src/parts-data.js';
import { createRacer } from '../public/src/physics.js';
import { stepWorld } from '../public/src/sim/world-step.js';
import { initAIProfile, computeAIInput } from '../public/src/ai.js';
import { loadServerTrack } from '../server/track-loader.mjs';

function fmtTime(sec) {
  if (!Number.isFinite(sec)) return 'DNF';
  const m = Math.floor(sec / 60);
  const s = (sec % 60).toFixed(1).padStart(4, '0');
  return `${m}:${s}`;
}

console.log('=== 1. CUP ECONOMICS ===');
for (const cup of CUPS) {
  for (const cls of CUP_CLASS_LIST) {
    const fee = getCupEntryFee(cup, cls.id);
    const payouts = getCupPayouts(cup, cls.id);
    console.log(
      `  ${cup.shortName.padEnd(14)} | ${cls.label.padEnd(4)} | Entry $${String(fee).padStart(4)} | Payouts: $${payouts.join(' / $')}`
    );
  }
}

console.log('\n=== 2. AI BOT PART BUILDS (WEIGHT & QUALITY CHECK) ===');
let aiErrors = 0;
for (const cls of CUP_CLASS_LIST) {
  for (let i = 1; i < VEHICLES.length; i++) {
    const v = VEHICLES[i];
    const build = createAiBuild(v, cls.id);
    const stats = computeBuildStats(build);
    const elig = checkBuildClassEligibility(build, cls.id);
    const spec = buildAiRacerSpec(v, cls.id);
    const ok = stats.isRaceReady && !stats.isOverweight && elig.eligible;
    if (!ok) aiErrors++;
    console.log(
      `  [${cls.label.padEnd(4)}] ${v.name.padEnd(14)} (${stats.chassisDef.id.padEnd(11)}) ` +
      `wt=${stats.totalWeight}/${stats.maxWeight} ` +
      `top=${(spec.topSpeed * SPEED_TO_MPH).toFixed(1)}mph ` +
      `lift=${(spec.liftFactor * 100).toFixed(0)}% ` +
      `impArm=${(spec.impactArmor * 100).toFixed(0)}% ` +
      `ready=${stats.isRaceReady} elig=${elig.eligible}`
    );
  }
}
if (aiErrors > 0) {
  console.error(`ERROR: ${aiErrors} AI bot builds failed validation!`);
  process.exit(1);
}

console.log('\n=== 3. ONLINE CLASS ELIGIBILITY CHECK ===');
const lowBot = createAiBuild(VEHICLES[2], 'LOW');
const stdBot = createAiBuild(VEHICLES[2], 'STANDARD');
const highBot = createAiBuild(VEHICLES[2], 'HIGH');
const checks = [
  ['LOW build in LOW', checkBuildClassEligibility(lowBot, 'LOW').eligible, true],
  ['STD build in LOW', checkBuildClassEligibility(stdBot, 'LOW').eligible, false],
  ['STD build in STD', checkBuildClassEligibility(stdBot, 'STANDARD').eligible, true],
  ['HIGH build in STD', checkBuildClassEligibility(highBot, 'STANDARD').eligible, false],
  ['HIGH build in HIGH', checkBuildClassEligibility(highBot, 'HIGH').eligible, true],
];
for (const [label, actual, expected] of checks) {
  console.log(`  ${label.padEnd(22)}: ${actual} (expected ${expected}) ${actual === expected ? 'OK' : 'FAIL'}`);
  if (actual !== expected) process.exit(1);
}

console.log('\n=== 4. BLACK DIAMOND CUP 2X MAP SIMULATION (LOW vs STD vs HIGH) ===');
const bdMaps = getMapsByCup('black-diamond');
const DT = 1 / 60;
const MAX_SIM_SEC = 600; // 10 minutes max per 3-lap marathon

function simulateSolo(track, mapDef, aiVehicle, classId) {
  const spec = buildAiRacerSpec(aiVehicle, classId);
  const grid = track.getStartGrid(1);
  const slot = grid[0];
  const initZ = track.getHeightAt(slot.x, slot.y);
  const racer = createRacer(spec, slot, false, 0, initZ, 'AUTO');
  initAIProfile(racer, 0, 1.10, 42);

  const particles = [];
  let t = 0;
  const maxSteps = Math.floor(MAX_SIM_SEC / DT);
  for (let step = 0; step < maxSteps; step++) {
    t += DT;
    particles.length = 0;
    const input = computeAIInput(racer, track, [racer], racer, DT);
    stepWorld({ racers: [racer], track, boulders: null, raceTime: t, totalLaps: mapDef.laps || 3 }, () => input, { dt: DT, particles });
    if (racer.finished) {
      return {
        finished: !racer.exploded,
        exploded: Boolean(racer.exploded),
        time: racer.exploded ? Infinity : racer.finishTime,
        integrity: Math.round(racer.integrity),
        progress: racer.totalProgress,
      };
    }
  }
  return {
    finished: false,
    exploded: false,
    time: Infinity,
    integrity: Math.round(racer.integrity),
    progress: racer.totalProgress,
  };
}

for (const mapDef of bdMaps) {
  const track = loadServerTrack(mapDef);
  console.log(`\nMap: ${mapDef.name} (${mapDef.size}x${mapDef.size}, maxH=${mapDef.maxHeight}, par=${mapDef.parTime}s)`);
  for (const cls of CUP_CLASS_LIST) {
    const results = [];
    for (let i = 1; i < VEHICLES.length; i++) {
      const r = simulateSolo(track, mapDef, VEHICLES[i], cls.id);
      results.push({ name: VEHICLES[i].name, ...r });
    }
    const finishers = results.filter((r) => r.finished);
    const wrecks = results.filter((r) => r.exploded).length;
    const best = finishers.length > 0
      ? finishers.reduce((a, b) => (a.time < b.time ? a : b))
      : null;
    const summary = results
      .map((r) => `${r.name.split(' ')[0]}:${r.exploded ? 'WRECK' : (r.finished ? fmtTime(r.time) : `P${r.progress.toFixed(1)}`)}`)
      .join(' | ');
    console.log(
      `  [${cls.label.padEnd(4)}] fin=${finishers.length}/5 wrecks=${wrecks} best=${best ? fmtTime(best.time) : 'NONE  '} :: ${summary}`
    );
  }
}
