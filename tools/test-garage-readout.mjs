// The garage's numbers must be what the car really does.
//
// Top speed: the garage shows spec.gearedTopSpeed (rated speed, or less where the gearing revs out
// first). This drives every reference build flat-out on P01's surface and grade (flat dry
// pavement) on an unbounded strip, so every build reaches its equilibrium, and requires the
// measured speed to be within 2% of what the garage shows.
// Launch: the garage's LAUNCH figure (spec.accel) against the measured average 0-12 wu/s, within 5%.
//
//   node tools/test-garage-readout.mjs
import { loadSim, labBuilds, makeStrip, spawnOnStrip, stepOnStrip, withManualShifts } from './physics-lab/lib.mjs';

const TOLERANCE = 0.02;
const LAUNCH_TOLERANCE = 0.05;
const MAX_SEC = 150;

const sim = await loadSim();
const builds = labBuilds(sim);
const strip = makeStrip({ surface: 'PAVEMENT' });

function measureTopSpeed(build) {
  const { racer, spec } = spawnOnStrip(sim, build, strip);
  const window = [];
  let tick = 0;
  for (; tick < MAX_SEC * 60; tick++) {
    stepOnStrip(sim, racer, strip, withManualShifts(racer, { throttle: 1 }), tick);
    window.push(racer.speed);
    if (window.length > 600) window.shift();
    // Settled: under 0.1 wu/s of change across the last 10 seconds (an automatic can hold a gear
    // near redline for a few seconds before its upshift, so a short window stops too early).
    if (window.length === 600 && Math.abs(window[599] - window[0]) < 0.1) break;
  }
  const tail = window.slice(-120);
  return { spec, measured: tail.reduce((a, b) => a + b, 0) / tail.length, sec: tick / 60 };
}

function measureLaunch(build) {
  const { racer } = spawnOnStrip(sim, build, strip);
  let tick = 0;
  for (; tick < 600 && racer.speed < 12; tick++) stepOnStrip(sim, racer, strip, withManualShifts(racer, { throttle: 1 }), tick);
  return racer.speed / Math.max(1, tick) * 60;
}

let failures = 0;
console.log('build'.padEnd(33), 'top'.padStart(8), 'measured'.padStart(9), 'diff'.padStart(7), 'launch'.padStart(8), 'measured'.padStart(9), 'diff'.padStart(7), '  (wu/s, wu/s^2)');
for (const [id, build] of Object.entries(builds)) {
  const stats = sim.parts.computeBuildStats(build);
  if (!stats.isRaceReady) continue;
  // Exactly what the garage computes (canvas-ui.js spec card, main.js build summaries).
  const garage = sim.config.applyBuildToSpec(sim.config.VEHICLES[0], stats);
  const shown = garage.gearedTopSpeed;
  const { measured, sec } = measureTopSpeed(build);
  const diff = (shown - measured) / measured;
  const launch = measureLaunch(build);
  const launchDiff = (garage.accel - launch) / launch;
  const ok = Math.abs(diff) <= TOLERANCE && Number.isFinite(shown) && Math.abs(launchDiff) <= LAUNCH_TOLERANCE;
  if (!ok) failures++;
  console.log(
    `${ok ? 'ok  ' : 'FAIL'} ${id.padEnd(28)}`,
    shown.toFixed(1).padStart(8),
    measured.toFixed(1).padStart(9),
    `${(diff * 100).toFixed(2)}%`.padStart(7),
    garage.accel.toFixed(1).padStart(8),
    launch.toFixed(1).padStart(9),
    `${(launchDiff * 100).toFixed(1)}%`.padStart(7),
    sec >= MAX_SEC ? '  (not settled)' : ''
  );
}

if (failures) {
  console.error(`\n${failures} build(s) show a top speed more than ${TOLERANCE * 100}% or a launch more than ${LAUNCH_TOLERANCE * 100}% from the measured one`);
  process.exit(1);
}
console.log(`\nAll garage top speeds within ${TOLERANCE * 100}% and launches within ${LAUNCH_TOLERANCE * 100}% of the measured values`);
