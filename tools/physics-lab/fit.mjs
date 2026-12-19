// Fit the physics v5 stat mapping against the frozen Phase 2 targets, and report them.
//
//   node tools/physics-lab/fit.mjs            # report the Phase 2 targets with the shipped constants
//   node tools/physics-lab/fit.mjs --search   # coordinate search of the stat mapping, then report
//   node tools/physics-lab/fit.mjs --json out.json
//
// Global seeds (g = 135, P = 4,900, rolling 8, aero 17.5 at 192 wu/s, 1st-gear force 76) define
// the neutral car and are not moved by the search unless --fit-first-gear is given. The search
// moves the mapping from build stats to P and T: POWER_STAT_GAIN, TORQUE_STAT_GAIN and
// TORQUE_HIGH_RATIO (sim/constants.js). Copy the winning values there by hand; nothing is
// written to the simulation.
//
// Baseline: baselines/c89c504.json (per-build 0-30, 0-60 and top speed on flat pavement, with
// each build's own gearbox and the lab's manual-shift driver).

import fs from 'node:fs';
import path from 'node:path';
import { BASELINE, REFERENCE_BUILDS, TARGETS } from './targets.mjs';
import { DT, REPO_ROOT, labBuilds, loadSim, makeStrip, parseArgs, round, spawnOnStrip, stepOnStrip, withManualShifts } from './lib.mjs';

const args = parseArgs();
const sim = await loadSim();
const MPH = sim.config.SPEED_TO_MPH;
const base = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'tools/physics-lab/baselines', `${BASELINE}.json`), 'utf8'));
const builds = labBuilds(sim);
const flat = makeStrip();
// The frozen targets apply to the reference builds; the starter is reported alongside them.
const PACE_BUILDS = ['starter', ...REFERENCE_BUILDS];
const TARGET_BUILDS = REFERENCE_BUILDS;

/** Full-throttle run on flat pavement: 0-30, 0-60 and the speed held after it stops changing. */
function accelRun(build, lab = null, maxSec = 60) {
  const { racer, spec } = spawnOnStrip(sim, build, flat, { lab });
  const at = {};
  let lastSecSpeed = 0;
  for (let k = 0; k < maxSec / DT; k++) {
    stepOnStrip(sim, racer, flat, withManualShifts(racer, { throttle: 1 }), k);
    const mph = racer.speed * MPH;
    for (const m of [30, 60]) if (at[m] == null && mph >= m) at[m] = (k + 1) * DT;
    if ((k + 1) % 60 === 0) {
      if (k > 600 && Math.abs(mph - lastSecSpeed) < 0.005) break;
      lastSecSpeed = mph;
    }
  }
  return { zeroTo30: at[30] ?? null, zeroTo60: at[60] ?? null, topMph: racer.speed * MPH, ratedMph: spec.topSpeed * MPH, mass: spec.mass };
}

/** Steepest paved grade the build still climbs from rest at full throttle (speed > 2 wu/s after 15 s). */
function crawlGrade(build, lab = null) {
  const climbs = (grade) => {
    const strip = makeStrip({ height: (x) => x * grade });
    const { racer } = spawnOnStrip(sim, build, strip, { lab });
    for (let k = 0; k < 15 / DT && !racer.exploded; k++) {
      racer.integrity = 100;
      stepOnStrip(sim, racer, strip, withManualShifts(racer, { throttle: 1 }), k);
    }
    return racer.vx > 2;
  };
  let lo = 0;
  let hi = 1.2;
  if (!climbs(lo)) return 0;
  for (let i = 0; i < 12; i++) {
    const mid = (lo + hi) / 2;
    if (climbs(mid)) lo = mid; else hi = mid;
  }
  return lo;
}

/** 1st-gear launch on pavement is limited by tyre grip, not by the engine. */
function gripLimitedLaunch(build, tuning = null) {
  const { spec } = spawnOnStrip(sim, build, flat, { lab: tuning ? { tuning } : null });
  const drive = spec.drivetrainMode === 'SELECT_4WD' ? 'RWD' : spec.drivetrainMode;
  const first = sim.config.GEAR_RATIOS[0];
  const engine = sim.physics.engineDriveForce(spec, first.torqueMult, 0, 0, { gear: 1 });
  const grip = sim.physics.tractionLimit(spec.mass, sim.physics.MATERIALS.PAVEMENT.grip, drive);
  return engine >= grip;
}

function median(values) {
  const v = values.filter((x) => x != null).sort((a, b) => a - b);
  if (!v.length) return null;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

/** The build's legacy top speed counts only where it was a 4th-gear rated speed, not 5th-gear overdrive. */
function legacyTopIsRated(id) {
  const b = base.builds[id];
  return b && b.accel.topMph <= b.ratedMph * 1.05;
}

function objective(tuning) {
  const lab = tuning ? { tuning } : null;
  let err = 0;
  for (const [id, build] of Object.entries(builds)) {
    const b = base.builds[id];
    if (!b) continue;
    const w = TARGET_BUILDS.includes(id) ? 6 : (Number(args["others-weight"] ?? 1));
    const r = accelRun(build, lab, 40);
    const term = (now, was) => (now && was ? Math.log(now / was) ** 2 : 0.25);
    err += w * term(r.zeroTo60, b.accel.zeroTo60) + 0.5 * w * term(r.zeroTo30, b.accel.zeroTo30);
    if (legacyTopIsRated(id)) err += w * term(r.topMph, b.accel.topMph);
  }
  return err;
}

function search() {
  const tuning = {
    powerStatGain: sim.physics.POWER_STAT_GAIN,
    torqueStatGain: sim.physics.TORQUE_STAT_GAIN,
    torqueHighRatio: sim.physics.TORQUE_HIGH_RATIO,
    torqueHighStatGain: sim.physics.TORQUE_HIGH_STAT_GAIN,
  };
  if (args['fit-first-gear']) tuning.firstGearForce = sim.physics.NEUTRAL_FIRST_GEAR_FORCE;
  const steps = { powerStatGain: 0.08, torqueStatGain: 0.08, torqueHighRatio: 0.15, torqueHighStatGain: 0.1, firstGearForce: 6 };
  let best = objective(tuning);
  console.error(`start ${best.toFixed(4)} ${JSON.stringify(tuning)}`);
  for (let round_ = 0; round_ < 4; round_++) {
    for (const key of Object.keys(tuning)) {
      for (const dir of [1, -1]) {
        for (;;) {
          const trial = { ...tuning, [key]: tuning[key] + dir * steps[key] };
          const e = objective(trial);
          if (e < best - 1e-6) { best = e; Object.assign(tuning, trial); console.error(`  ${best.toFixed(4)} ${JSON.stringify(tuning)}`); } else break;
        }
      }
      steps[key] /= 2;
    }
  }
  return { tuning, objective: best };
}

function inRange(value, { range }) {
  const [lo, hi] = range;
  return value != null && (lo == null || value >= lo) && (hi == null || value <= hi);
}

function report(tuning = null) {
  const lab = (extra) => ({ ...(tuning ? { tuning } : {}), ...extra });
  sim.physics.physicsGuard.trips = 0;
  const rows = {};
  for (const id of PACE_BUILDS) {
    const build = builds[id];
    const b = base.builds[id];
    const now = accelRun(build, lab({}));
    const pw = accelRun(build, lab({ powerScale: 1.2 }));
    const tq = accelRun(build, lab({ torqueScale: 1.2 }));
    const ms = accelRun(build, lab({ massScale: 1.2 }));
    rows[id] = {
      transmission: spawnOnStrip(sim, build, flat).spec.transmissionMode,
      massLb: round(now.mass * 4600, 0),
      zeroTo30: round(now.zeroTo30), zeroTo60: round(now.zeroTo60), topMph: round(now.topMph, 1),
      zeroTo60_vsBaseline: round(now.zeroTo60 / b.accel.zeroTo60),
      topSpeed_vsBaseline: round(now.topMph / b.accel.topMph),
      powerPlus20_topSpeedGain: round(pw.topMph / now.topMph - 1),
      torquePlus20_topSpeedChange: round(tq.topMph / now.topMph - 1),
      torquePlus20_zeroTo30Change: round(tq.zeroTo30 / now.zeroTo30 - 1),
      massPlus20_zeroTo30TimeGain: round(ms.zeroTo30 / now.zeroTo30 - 1),
      crawlGrade: round(crawlGrade(build, lab({}))),
      crawlGradeTorquePlus20: round(crawlGrade(build, lab({ torqueScale: 1.2 }))),
      gripLimitedLaunch: gripLimitedLaunch(build, tuning),
    };
  }
  const checks = [];
  for (const key of ['powerPlus20_topSpeedGain', 'torquePlus20_topSpeedChange', 'massPlus20_zeroTo30TimeGain', 'zeroTo60_vsBaseline', 'topSpeed_vsBaseline']) {
    const spec = TARGETS[key];
    if (spec.aggregate === 'median') {
      const value = round(median(TARGET_BUILDS.map((id) => rows[id][key])));
      checks.push({ target: key, build: 'median(reference)', value, pass: inRange(value, spec) });
      continue;
    }
    for (const id of TARGET_BUILDS) {
      if (spec.exemptGripLimited && rows[id].gripLimitedLaunch) {
        checks.push({ target: key, build: id, value: rows[id][key], pass: true, exempt: 'grip-limited launch' });
        continue;
      }
      checks.push({ target: key, build: id, value: rows[id][key], pass: inRange(rows[id][key], spec) });
    }
  }
  for (const id of TARGET_BUILDS) {
    const r = rows[id];
    if (r.gripLimitedLaunch) {
      checks.push({ target: 'torquePlus20_higherCrawlAndLaunch', build: id, value: [r.crawlGrade, r.crawlGradeTorquePlus20, r.torquePlus20_zeroTo30Change], pass: true, exempt: 'grip-limited launch' });
      continue;
    }
    checks.push({ target: 'torquePlus20_higherCrawlAndLaunch', build: id, value: [r.crawlGrade, r.crawlGradeTorquePlus20, r.torquePlus20_zeroTo30Change], pass: r.crawlGradeTorquePlus20 > r.crawlGrade && r.torquePlus20_zeroTo30Change < 0 });
  }
  // Mass no longer saturates: the lightest legal car and the heaviest legal truck stay distinct.
  const light = sim.config.applyBuildToSpec(sim.config.VEHICLES[0], { ...sim.parts.computeBuildStats(builds.benchmark_street_car), totalWeight: 2945 });
  const heavy = sim.config.applyBuildToSpec(sim.config.VEHICLES[0], { ...sim.parts.computeBuildStats(builds.benchmark_street_car), totalWeight: 7900 });
  checks.push({ target: 'mass2945vs7900_distinct', value: [round(light.mass, 4), round(heavy.mass, 4)], pass: heavy.mass / light.mass > 2.6 });
  // Underpowered: the weakest premade truck stalls or rolls back on a grade the reference trucks climb.
  const weak = crawlGrade(builds.premade_truck_low, lab({}));
  checks.push({ target: 'underpowered_stalls', build: 'premade_truck_low', value: round(weak), pass: weak < rows.benchmark_lifted_truck.crawlGrade });
  checks.push({ target: 'physicsGuardTrips', value: sim.physics.physicsGuard.trips, pass: inRange(sim.physics.physicsGuard.trips, TARGETS.physicsGuardTrips) });
  return { tuning, rows, checks };
}

let tuning = null;
if (args.search) {
  const found = search();
  tuning = found.tuning;
  console.log(`\nBest mapping (objective ${found.objective.toFixed(4)}):\n${JSON.stringify(tuning, null, 2)}\n`);
}
const out = report(tuning);
console.log('build'.padEnd(26), 'box'.padEnd(7), 'lb'.padStart(5), '0-30'.padStart(6), '0-60'.padStart(6), 'top'.padStart(6), ' 0-60/b', ' top/b', ' P+20', '  T+20', ' m+20', ' crawl', ' crawlT+20');
for (const [id, r] of Object.entries(out.rows)) {
  console.log(id.padEnd(26), r.transmission.padEnd(7), String(r.massLb).padStart(5), String(r.zeroTo30).padStart(6), String(r.zeroTo60).padStart(6), String(r.topMph).padStart(6),
    String(r.zeroTo60_vsBaseline).padStart(7), String(r.topSpeed_vsBaseline).padStart(6), String(r.powerPlus20_topSpeedGain).padStart(5),
    String(r.torquePlus20_topSpeedChange).padStart(6), String(r.massPlus20_zeroTo30TimeGain).padStart(5), String(r.crawlGrade).padStart(6), String(r.crawlGradeTorquePlus20).padStart(10));
}
console.log('');
for (const c of out.checks) console.log(`${c.exempt ? 'EXEMPT' : c.pass ? 'PASS' : 'FAIL'}  ${c.target}${c.build ? ` ${c.build}` : ''}  ${JSON.stringify(c.value)}${c.exempt ? `  (${c.exempt})` : ''}`);
const failed = out.checks.filter((c) => !c.pass).length;
console.log(`\n${out.checks.length - failed}/${out.checks.length} Phase 2 checks pass.`);
if (args.json) fs.writeFileSync(path.resolve(args.json), `${JSON.stringify(out, null, 1)}\n`);
process.exitCode = failed ? 1 : 0;
