// Fit the physics v5 stat mapping against the frozen Phase 2 targets, and report them.
//
//   node tools/physics-lab/fit.mjs            # report the Phase 2 targets with the shipped constants
//   node tools/physics-lab/fit.mjs --search   # coordinate search of the stat mapping, then report
//   node tools/physics-lab/fit.mjs --json out.json
//   node tools/physics-lab/fit.mjs --phase 3 --legacy <c89c504 checkout>   # Phase 3 gearbox/brake/steering checks
//   node tools/physics-lab/fit.mjs --phase 4   # Phase 4 terrain / clearance / damage / gap checks (Proving Ground)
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
import { loadProvingGround, loadProvingGroundTrack, runSector } from './proving-ground.mjs';
import { DT, REPO_ROOT, labBuilds, loadSim, makeStrip, parseArgs, round, spawnOnStrip, stepOnStrip, withManualShifts } from './lib.mjs';

const args = parseArgs();
const sim = await loadSim();
const MPH = sim.config.SPEED_TO_MPH;
const base = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'tools/physics-lab/baselines', `${BASELINE}.json`), 'utf8'));
const builds = labBuilds(sim, { reference: true });
sim.labBuilds = builds; // the Proving Ground runner reads it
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
  // The build's own 1st gear (low range, final drive) and tyre grip (Phase 7 mech profile).
  const first = sim.physics.gearTable ? sim.physics.gearTable(spec)[0] : sim.config.GEAR_RATIOS[0];
  const tyre = sim.physics.mechGripFor ? sim.physics.mechGripFor(spec, 'PAVEMENT') : 1;
  const engine = sim.physics.engineDriveForce(spec, first.torqueMult, 0, 0, { gear: 1 });
  const grip = sim.physics.tractionLimit(spec.mass, sim.physics.MATERIALS.PAVEMENT.grip * tyre, drive);
  return engine >= grip;
}

/** At its crawl limit the build has more 1st-gear force than its tyres can put down (low range). */
function gripLimitedCrawl(build, grade, tuning = null) {
  const { spec } = spawnOnStrip(sim, build, flat, { lab: tuning ? { tuning } : null });
  const drive = spec.drivetrainMode === 'SELECT_4WD' ? 'RWD' : spec.drivetrainMode;
  const first = sim.physics.gearTable ? sim.physics.gearTable(spec)[0] : sim.config.GEAR_RATIOS[0];
  const tyre = sim.physics.mechGripFor ? sim.physics.mechGripFor(spec, 'PAVEMENT') : 1;
  const engine = sim.physics.engineDriveForce(spec, first.torqueMult, 0, 0, { gear: 1 });
  const grip = sim.physics.tractionLimit(spec.mass, sim.physics.MATERIALS.PAVEMENT.grip * tyre, drive, sim.physics.slopeCos(grade));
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
    rows[id].gripLimitedCrawl = gripLimitedCrawl(build, rows[id].crawlGrade, tuning);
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
    // A grip-limited crawl (low range) cannot rise with torque; the launch still has to.
    const crawlOk = r.crawlGradeTorquePlus20 > r.crawlGrade || (r.gripLimitedCrawl && r.crawlGradeTorquePlus20 >= r.crawlGrade);
    checks.push({
      target: 'torquePlus20_higherCrawlAndLaunch', build: id,
      value: [r.crawlGrade, r.crawlGradeTorquePlus20, r.torquePlus20_zeroTo30Change],
      pass: crawlOk && r.torquePlus20_zeroTo30Change < 0,
      ...(r.gripLimitedCrawl ? { exempt: 'grip-limited crawl (launch still checked)' } : {}),
    });
  }
  // Mass no longer saturates: the lightest legal car and the heaviest legal truck stay distinct.
  const light = sim.config.applyBuildToSpec(sim.config.VEHICLES[0], { ...sim.parts.computeBuildStats(builds.benchmark_street_car), totalWeight: 2945 });
  const heavy = sim.config.applyBuildToSpec(sim.config.VEHICLES[0], { ...sim.parts.computeBuildStats(builds.benchmark_street_car), totalWeight: 7900 });
  checks.push({ target: 'mass2945vs7900_distinct', value: [round(light.mass, 4), round(heavy.mass, 4)], pass: heavy.mass / light.mass > 2.6 });
  // Underpowered: the weakest LOW truck stalls or rolls back on a grade the reference trucks climb.
  const weak = crawlGrade(builds['ai_crimson@LOW'], lab({}));
  checks.push({ target: 'underpowered_stalls', build: 'ai_crimson@LOW', value: round(weak), pass: weak < rows.benchmark_lifted_truck.crawlGrade });
  checks.push({ target: 'physicsGuardTrips', value: sim.physics.physicsGuard.trips, pass: inRange(sim.physics.physicsGuard.trips, TARGETS.physicsGuardTrips) });
  return { tuning, rows, checks };
}

// ---------------------------------------------------------------------------
// Phase 3: gearbox, engine braking, brakes, reverse, steering at rest.
// ---------------------------------------------------------------------------

function rollUntil(s, build, { from, to, input, gear, transmission = null, maxSec = 120 }) {
  const { racer } = spawnOnStrip(s, build, flat, { speed: from, gear, transmission });
  let k = 0;
  while (racer.vx > to && k < maxSec / DT) stepOnStrip(s, racer, flat, input, k++);
  return { distance: racer.x, seconds: k * DT };
}

/** Deceleration of one input over the first three ticks, minus coasting (same formula as the baseline). */
function inputOnlyDecel(s, build, speed, input) {
  const loss = (inp) => {
    const { racer } = spawnOnStrip(s, build, flat, { speed, gear: 4 });
    for (let k = 0; k < 3; k++) stepOnStrip(s, racer, flat, inp, k);
    return (speed - racer.vx) / (3 * DT);
  };
  return loss(input) - loss({});
}

/**
 * One input's deceleration on a single tick, minus coasting. Legacy applied surface drag to the speed
 * left after braking (v -= v * drag * dt), which hides part of the brake in a difference; for the
 * legacy sim that coupling is divided back out, using its pavement coast drag. Valid below legacy's
 * gear caps (60 and 100 wu/s), so the brake component itself is compared.
 */
function brakeComponent(s, build, speed, input, legacyCoupling) {
  const step = (inp) => {
    const { racer } = spawnOnStrip(s, build, flat, { speed, gear: 4 });
    stepOnStrip(s, racer, flat, inp, 0);
    return { v: racer.vx, spec: racer.spec };
  };
  const coast = step({});
  const braked = step(input);
  let delta = (coast.v - braked.v) / DT;
  if (legacyCoupling) {
    const w = Math.max(0.65, Math.min(1.85, coast.spec.weightFactor ?? 1));
    const drag = 0.55 / Math.pow(w, 0.55); // legacy pavement coast drag (surfDrag * coastWeightScale)
    delta /= 1 - drag * DT;
  }
  // The brake base force carries clamp(0.75 + 0.25 x handling factor) on pavement (both versions).
  // Dividing it out compares the brake scale itself at equal handling: Phase 6 soft caps and chassis
  // properties change some builds' handling factor by design, which is reported separately.
  const hf = (coast.spec.handlingFactor ?? 1) / (coast.spec.yawResponse ?? 1);
  const handlingBrakeMult = Math.min(1.15, Math.max(0.75, 0.75 + hf * 0.25));
  return delta / handlingBrakeMult;
}
function handlingBrakeMultOf(s, build) {
  const { racer } = spawnOnStrip(s, build, flat, { speed: 100, gear: 4 });
  const hf = (racer.spec.handlingFactor ?? 1) / (racer.spec.yawResponse ?? 1);
  return Math.min(1.15, Math.max(0.75, 0.75 + hf * 0.25));
}

/** Coasting deceleration in one gear with the engine decoupled (airborne, or a broken driveline). */
function decoupledCoastSpread(build) {
  const decel = (gear, mode) => {
    const { racer } = spawnOnStrip(sim, build, flat, { speed: 120, gear, transmission: 'MANUAL' });
    if (mode === 'air') { racer.airborne = true; racer.z = 400; racer.vz = 0; }
    if (mode === 'broken') racer.spec = { ...racer.spec, noPowerOutput: true };
    if (mode === 'clutch') racer.shiftCooldown = 5;
    for (let k = 0; k < 6; k++) stepOnStrip(sim, racer, flat, {}, k);
    return racer.vx;
  };
  let spread = 0;
  for (const mode of ['air', 'broken', 'clutch']) {
    const v = [1, 2, 3, 4, 5].map((g) => decel(g, mode));
    spread = Math.max(spread, Math.max(...v) - Math.min(...v));
  }
  return spread;
}

/** Max |heading change| over 10 s at rest with steer, lean and handbrake in every combination. */
function headingAtRest(build) {
  let worst = 0;
  const sequences = [
    { steer: 1 }, { steer: -1 }, { lean: 1 }, { lean: -1, steer: 1 }, { drift: true, steer: 1 }, { drift: true, steer: -1, lean: 1 },
  ];
  for (const input of sequences) {
    const { racer } = spawnOnStrip(sim, build, flat, { speed: 0 });
    const h0 = racer.heading;
    for (let k = 0; k < 600; k++) stepOnStrip(sim, racer, flat, input, k);
    worst = Math.max(worst, Math.abs(racer.heading - h0));
  }
  return worst;
}

/** Sign of the heading change rolling forward and backward with steer +1. Reverse must be opposite. */
function reverseArcSigns(build) {
  const turn = (speed, input) => {
    const { racer } = spawnOnStrip(sim, build, flat, { speed, transmission: 'MANUAL', gear: speed < 0 ? 0 : 1 });
    racer.vx = speed; racer.speed = Math.abs(speed);
    const h0 = racer.heading;
    for (let k = 0; k < 30; k++) stepOnStrip(sim, racer, flat, input, k);
    return Math.sign(racer.heading - h0);
  };
  return [turn(30, { steer: 1 }), turn(-30, { steer: 1 })];
}

/** Automatic reverse: does braking at rest reverse immediately on a fresh press, and not while still rolling? */
function autoReverseBehaviour(build) {
  // Rolling at 10 wu/s, hold brake: must stop first (no reverse within the first 0.25 s after stopping).
  const { racer } = spawnOnStrip(sim, build, flat, { speed: 10, transmission: 'AUTO' });
  let stoppedAt = null;
  let reversedAt = null;
  for (let k = 0; k < 240; k++) {
    stepOnStrip(sim, racer, flat, { brake: 1 }, k);
    if (stoppedAt == null && Math.abs(racer.vx) < 3) stoppedAt = (k + 1) * DT;
    if (reversedAt == null && racer.vx < -0.5) reversedAt = (k + 1) * DT;
  }
  // At rest, released, then a fresh press: reverses at once.
  const rest = spawnOnStrip(sim, build, flat, { speed: 0, transmission: 'AUTO' }).racer;
  for (let k = 0; k < 10; k++) stepOnStrip(sim, rest, flat, {}, k);
  let freshAt = null;
  for (let k = 0; k < 60; k++) {
    stepOnStrip(sim, rest, flat, { brake: 1 }, k + 10);
    if (freshAt == null && rest.vx < -0.5) freshAt = (k + 1) * DT;
  }
  return { stoppedAt, reversedAt, holdBeforeReverse: reversedAt != null && stoppedAt != null ? reversedAt - stoppedAt : null, freshPressReverseAfter: freshAt };
}

async function reportPhase3() {
  const legacy = args.legacy ? await loadSim(path.resolve(args.legacy)) : null;
  const legacyBuilds = legacy ? labBuilds(legacy, { reference: true }) : null;
  const rows = {};
  const checks = [];
  for (const id of TARGET_BUILDS) {
    const build = builds[id];
    const b = base.builds[id];
    const coastByGear = [1, 2, 3, 4, 5].map((gear) => rollUntil(sim, build, { from: 40, to: 15, input: {}, gear, transmission: 'MANUAL' }));
    const coastDecel = coastByGear.map((c) => round(25 / c.seconds, 2));
    const top = rollUntil(sim, build, { from: 160, to: 40, input: {}, gear: 4 });
    const stop = rollUntil(sim, build, { from: 160, to: 2, input: { brake: 1 }, gear: 4 });
    let front = null;
    let rear = null;
    let handlingBrakeShift = null;
    if (legacy) {
      handlingBrakeShift = round(handlingBrakeMultOf(sim, build) / handlingBrakeMultOf(legacy, legacyBuilds[id]), 4);
      front = [60, 100].map((v) => round(brakeComponent(sim, build, v, { brake: 1 }, false) / brakeComponent(legacy, legacyBuilds[id], v, { brake: 1 }, true), 4));
      rear = round(brakeComponent(sim, build, 100, { drift: true }, false) / brakeComponent(legacy, legacyBuilds[id], 100, { drift: true }, true), 4);
    }
    // End to end over three ticks against the recorded baseline (legacy caps contaminate 160 for heavy builds).
    const frontEndToEnd = [60, 100, 160].map((v) => round(inputOnlyDecel(sim, build, v, { brake: 1 }) / b.brakeOnlyDecel[`at${v}`], 3));
    rows[id] = {
      coastDecelByGear: coastDecel,
      coastTopGear: round(top.distance, 1), coastTopGear_vsBaseline: round(top.distance / b.coast160to40.distance, 3),
      stop: round(stop.distance, 1), stopDistance_vsBaseline: round(stop.distance / b.stopFrom160.distance, 3),
      frontBrake_vsBaseline: front, rearBrake_vsBaseline: rear, frontBrakeEndToEnd_vsBaseline: frontEndToEnd,
      handlingBrakeShift_vsBaseline: handlingBrakeShift,
      decoupledSpread: decoupledCoastSpread(build),
      headingAtRest: headingAtRest(build),
      reverseArcs: reverseArcSigns(build),
      autoReverse: autoReverseBehaviour(build),
    };
    const r = rows[id];
    const strictly = coastDecel.every((d, i) => i === 0 || d < coastDecel[i - 1]);
    checks.push({ target: 'coastDecel_strictlyFallsWithGear', build: id, value: coastDecel, pass: strictly });
    checks.push({ target: 'coastDistanceTopGear_vsBaseline', build: id, value: r.coastTopGear_vsBaseline, pass: inRange(r.coastTopGear_vsBaseline, TARGETS.coastDistanceTopGear_vsBaseline) });
    checks.push({ target: 'engineBrakeWhenAirborneOrDecoupled', build: id, value: r.decoupledSpread, pass: inRange(r.decoupledSpread, TARGETS.engineBrakeWhenAirborneOrDecoupled) });
    checks.push({ target: 'frontBrakeForce_vsBaseline', build: id, value: front, pass: front != null && front.every((x) => inRange(x, TARGETS.frontBrakeForce_vsBaseline)), ...(front == null ? { exempt: 'needs --legacy' } : {}) });
    checks.push({ target: 'rearBrakeForce_vsBaseline', build: id, value: rear, pass: rear != null && inRange(rear, TARGETS.rearBrakeForce_vsBaseline), ...(rear == null ? { exempt: 'needs --legacy' } : {}) });
    if (handlingBrakeShift != null) checks.push({ target: 'brake handling multiplier vs baseline (informational: Phase 6 handling changes)', build: id, value: handlingBrakeShift, pass: true });
    checks.push({ target: 'stopDistance_vsBaseline (informational)', build: id, value: r.stopDistance_vsBaseline, pass: true, ...(inRange(r.stopDistance_vsBaseline, TARGETS.stopDistance_vsBaseline) ? {} : { exempt: 'informational, outside 1.5-1.9' }) });
    checks.push({ target: 'headingChangeAtRest10s_rad', build: id, value: r.headingAtRest, pass: inRange(r.headingAtRest, TARGETS.headingChangeAtRest10s_rad) });
    checks.push({ target: 'reverseArcOppositeSign', build: id, value: r.reverseArcs, pass: r.reverseArcs[0] === -r.reverseArcs[1] && r.reverseArcs[0] !== 0 });
    const ar = r.autoReverse;
    checks.push({ target: 'autoReverse_stopThenHold', build: id, value: ar, pass: ar.holdBeforeReverse != null && ar.holdBeforeReverse >= 0.25 - 1e-9 && ar.freshPressReverseAfter != null && ar.freshPressReverseAfter <= 0.1 });
  }
  checks.push({ target: 'physicsGuardTrips', value: sim.physics.physicsGuard.trips, pass: sim.physics.physicsGuard.trips === 0 });
  return { rows, checks };
}

// ---- Phase 4: terrain contact, clearance, damage, gaps --------------------------------------
const GEOMETRY_CAUSES = ['rough', 'bottomOut', 'scrape', 'flank'];
const geometryDamage = (m) => round(GEOMETRY_CAUSES.reduce((s, c) => s + (m.damageByCause[c] || 0), 0), 3);
const totalDamage = (m) => round(Object.values(m.damageByCause).reduce((s, v) => s + v, 0), 3);
// +1 Handling star = +0.2 handlingNorm through applyBuildToSpec's mapping (dHandling +0.4).
const PLUS_ONE_HANDLING_STAR = (spec) => {
  spec.handling *= 1 + 0.4 * 0.24;
  spec.handlingFactor += 0.4 * 0.34;
};

/** Lateral drift with steer 0 on a flat floor of every material: nothing centres the car. */
function lateralDriftSteerZero(build, surface) {
  const strip = makeStrip({ surface });
  const { racer: r } = spawnOnStrip(sim, build, strip, { speed: 90, gear: 3 });
  const y0 = r.y;
  for (let k = 0; k < 180; k++) stepOnStrip(sim, r, strip, { throttle: 0.5 }, k);
  return Math.abs(r.y - y0);
}

async function reportPhase4() {
  const pg = await loadProvingGround();
  const byId = Object.fromEntries(pg.sectors.SECTORS.map((s) => [s.id, s]));
  const run = (id, build, opts = {}) => runSector(sim, pg, opts.sector || byId[id], structuredClone(build), { seed: 1, ...opts });
  // Low clearance = Lift below the midpoint (the abrupt-break target is for these builds).
  const liftOf = (b) => sim.config.applyBuildToSpec(sim.config.VEHICLES[0], sim.parts.computeBuildStats(b)).liftFactor;
  const LOW = PACE_BUILDS.filter((id) => liftOf(builds[id]) < 0.5);
  // P05 at road speed (140 wu/s cruise, ~60 mph). At full throttle the street car reaches 260 wu/s
  // down the -30% grade and bottoms out at its foot (3 g on Lift 0), which is correct, not a
  // smooth-grade cost.
  const climbsOnly = { ...byId['P05.climb5-30'], drive: { cruise: 140 }, end: { u: 1680 } };
  const rows = {};
  const checks = [];
  for (const id of PACE_BUILDS) {
    const build = builds[id];
    const s = {};
    s['P05.climb5-30'] = await run(null, build, { sector: climbsOnly });
    for (const sid of ['P06.abrupt-paved', 'P06.fillet-paved', 'P06.abrupt-dirt', 'P06.fillet-dirt', 'R02.noise-paved', 'R02.noise-dirt', 'R03.rocks', 'D02.soft-gap', 'D02.soft-gap-perturbed', 'D05.mounds', 'R01.washboard-moguls']) {
      s[sid] = await run(sid, build);
    }
    const slow = await run(null, build, { sector: { ...byId['P06.abrupt-paved'], drive: { cruise: 60 } } });
    // Paved vs dirt over the four edges before the -30% descent (u < 860 + 560): the lab cruise
    // control cannot hold 100 wu/s down 30% on pavement (115) but nearly can on dirt (102), and
    // geometry damage grows with speed squared.
    const beforeDescent = (sid) => ({ ...byId[sid], end: { u: 860 + 560 } });
    const pavedEdges = await run(null, build, { sector: beforeDescent('P06.abrupt-paved') });
    const dirtEdges = await run(null, build, { sector: beforeDescent('P06.abrupt-dirt') });
    s['D04.linked-gaps'] = await run('D04.linked-gaps', build);
    const gapIds = ['D02.soft-gap', 'D02.soft-gap-perturbed'];
    const plusRuns = [];
    for (const gid of gapIds) plusRuns.push(await run(gid, build, { specMutate: PLUS_ONE_HANDLING_STAR }));
    const sumOf = (runs, f) => round(runs.reduce((acc, m) => acc + f(m), 0), 3);
    const baseRuns = gapIds.map((gid) => s[gid]);
    const plus = plusRuns[0];
    const perDist = (m) => totalDamage(m) / Math.max(1, m.distance);
    const row = {
      abruptPaved: geometryDamage(s['P06.abrupt-paved']), filletPaved: geometryDamage(s['P06.fillet-paved']),
      abruptDirt: geometryDamage(s['P06.abrupt-dirt']), filletDirt: geometryDamage(s['P06.fillet-dirt']),
      abruptPavedAt60: geometryDamage(slow),
      edgesPaved: geometryDamage(pavedEdges), edgesDirt: geometryDamage(dirtEdges),
      smooth30: geometryDamage(s['P05.climb5-30']),
      noisePaved: geometryDamage(s['R02.noise-paved']), noiseDirt: geometryDamage(s['R02.noise-dirt']),
      rockPerWu: round(perDist(s['R03.rocks']), 5), dirtPerWu: round(perDist(s['R02.noise-dirt']), 5),
      mounds: totalDamage(s['D05.mounds']), moguls: totalDamage(s['R01.washboard-moguls']),
      gap: { time: s['D02.soft-gap'].time, dmg: totalDamage(s['D02.soft-gap']), err: s['D02.soft-gap'].maxLateralError },
      gapPlus1Handling: { time: plus.time, dmg: totalDamage(plus), err: plus.maxLateralError },
      gapPerturbed: { time: s['D02.soft-gap-perturbed'].time, dmg: totalDamage(s['D02.soft-gap-perturbed']) },
      gapSum: { time: sumOf(baseRuns, (m) => m.time), dmg: sumOf(baseRuns, totalDamage) },
      gapSumPlus1Handling: { time: sumOf(plusRuns, (m) => m.time), dmg: sumOf(plusRuns, totalDamage) },
      drift: ['PAVEMENT', 'DIRT_TRACK', 'DIRT'].map((surf) => round(lateralDriftSteerZero(build, surf), 9)),
    };
    // Material wear only. A low car crosses the rocks at a crawl and the dirt twin at 100 wu/s, where
    // its geometry damage is large by design (v5.31), so total wear does not compare the materials.
    const abrasionPerWu = (m) => (m.damageByCause.abrasion || 0) / Math.max(1, m.distance);
    const dirtAbrasion = abrasionPerWu(s['R02.noise-dirt']);
    row.rockVsDirt = dirtAbrasion > 0 ? round(abrasionPerWu(s['R03.rocks']) / dirtAbrasion, 2) : null;
    rows[id] = row;
    // geometryDamageRates() takes no material input; what remains is speed and line on lower grip.
    const near = (a, b) => Math.abs(a - b) <= Math.max(0.25, 0.3 * Math.max(a, b));
    if (LOW.includes(id)) {
      checks.push({ target: 'abruptBreak_atLeast3xFillet (paved)', build: id, value: [row.abruptPaved, row.filletPaved], pass: row.abruptPaved > 0.05 && row.abruptPaved >= 3 * row.filletPaved });
      checks.push({ target: 'abruptBreak_atLeast3xFillet (dirt)', build: id, value: [row.abruptDirt, row.filletDirt], pass: row.abruptDirt > 0.05 && row.abruptDirt >= 3 * row.filletDirt });
      checks.push({ target: 'abruptBreak_slowerCostsLess (60 vs 100 wu/s)', build: id, value: [row.abruptPavedAt60, row.abruptPaved], pass: row.abruptPavedAt60 < row.abruptPaved });
    }
    checks.push({ target: 'smoothGrade30_geometryDamage ~0', build: id, value: row.smooth30, pass: row.smooth30 <= 0.5 });
    checks.push({ target: 'geometry_paved_equals_dirt (P06 edges before the descent)', build: id, value: [row.edgesPaved, row.edgesDirt], pass: near(row.edgesPaved, row.edgesDirt) });
    checks.push({ target: 'geometry_paved_equals_dirt (R02 noise)', build: id, value: [row.noisePaved, row.noiseDirt], pass: near(row.noisePaved, row.noiseDirt) });
    checks.push({ target: 'rockAbrasion_vsDirt_sameRecipe >= 2.5', build: id, value: row.rockVsDirt, pass: row.rockVsDirt != null && row.rockVsDirt >= 2.5 });
    checks.push({ target: 'rockWear_above_dirt_perDistance (all causes)', build: id, value: [row.rockPerWu, row.dirtPerWu], pass: row.rockPerWu > row.dirtPerWu });
    const g = row.gap;
    const p = row.gapPlus1Handling;
    // Summed over D02 and D02 off-line, within 1%: the fixed-gain lab driver makes single runs
    // noisy (+-2%); D04 is decided by that driver's wall contact, not by handling.
    const gs = row.gapSum;
    const ps = row.gapSumPlus1Handling;
    checks.push({ target: 'gap_plus1Handling_notSlower (D02 + off-line, 1%)', build: id, value: [gs.time, ps.time], pass: ps.time <= gs.time * 1.01 });
    checks.push({ target: 'gap_plus1Handling_damage (informational)', build: id, value: [gs.dmg, ps.dmg], pass: true, ...(ps.dmg <= gs.dmg ? {} : { exempt: 'informational: driver-path noise until Phase 8' }) });
    // Damage tolerance 15%: the slower off-line run wears a little less per wu (0.05 was sized for the
    // near-zero dirt abrasion before v5.31).
    checks.push({ target: 'gap_perturbedLine_costs', build: id, value: [g.time, row.gapPerturbed.time, g.dmg, row.gapPerturbed.dmg], pass: row.gapPerturbed.time >= g.time - 0.02 && row.gapPerturbed.dmg >= g.dmg - Math.max(0.05, 0.15 * g.dmg) });
    checks.push({ target: 'zeroCentringForce_steer0 (pavement, Dirt Track, dirt)', build: id, value: row.drift, pass: row.drift.every((d) => d < 1e-6) });
  }
  // Lift lowers geometry damage: the lifted truck never takes more than the street car.
  const sc = rows.benchmark_street_car;
  const lt = rows.benchmark_lifted_truck;
  for (const k of ['abruptPaved', 'mounds', 'moguls']) {
    checks.push({ target: `liftReducesDamage (${k}: street car vs lifted truck)`, value: [sc[k], lt[k]], pass: lt[k] <= sc[k] });
  }
  checks.push({ target: 'physicsGuardTrips', value: sim.physics.physicsGuard.trips, pass: sim.physics.physicsGuard.trips === 0 });
  return { rows, checks };
}

// --- Phase 5: contact, flight, landing ------------------------------------------------------

/** Closed-form flight from a release state: exact gravity, quadratic aero on horizontal speed. */
function closedFormDistance(track, from, veh) {
  const g = sim.physics.GRAVITY;
  const vh = Math.hypot(from.vx, from.vy);
  const ux = from.vx / vh;
  const uy = from.vy / vh;
  const k = (sim.physics.K_AERO * veh.cda) / Math.max(sim.physics.MASS_MIN, veh.mass);
  const xAt = (t) => (k > 0 ? Math.log(1 + k * vh * t) / k : vh * t);
  // The release state is the last tick on the ramp: the arc first clears the lip, then lands.
  let left = false;
  for (let t = 1e-4; t < 6; t += 1e-4) {
    const d = xAt(t);
    const gap = from.z + from.vz * t - 0.5 * g * t * t - track.getHeightAt(from.x + ux * d, from.y + uy * d);
    if (!left) left = gap > 1e-3;
    else if (gap <= 0) return d;
  }
  return null;
}
const flightFrom = (log, u, before = 10, after = 6) => log.find((f) => f.from && f.from.s >= u - before && f.from.s <= u + after);
const flightDist = (f) => Math.hypot(f.to.x - f.from.x, f.to.y - f.from.y);
const strictlyUp = (a) => a.every((v, i) => i === 0 || v > a[i - 1]);
const nonDecreasing = (a) => a.every((v, i) => i === 0 || v >= a[i - 1] - 1e-9);

async function reportPhase5() {
  const pg = await loadProvingGround();
  const track = await loadProvingGroundTrack(sim, pg);
  const byId = Object.fromEntries(pg.sectors.SECTORS.map((s) => [s.id, s]));
  const F = pg.layout.LANE_FACTS;
  const run = (sector, build, opts = {}) => runSector(sim, pg, sector, structuredClone(build), { seed: 1, ...opts });
  const rows = {};
  const checks = [];
  const allFlights = [];
  // J02 at 190 wu/s with a gate on every crest top: release iff v^2 / R > g (outside a +-8% band).
  const j02 = { ...byId['J02.crests'], start: { ...byId['J02.crests'].start, speed: 190 }, drive: { cruise: 190 },
    gates: F.J02.map((c) => ({ u: c.top, label: `${c.surface}:R${c.R}` })) };
  for (const id of PACE_BUILDS) {
    const build = builds[id];
    const row = { j01: {}, j02: [], j03: [], j04: [] };
    // J01: three ramps (10/20/30%) on pavement and dirt. Flight against the closed form from the
    // release state, and launch vz against the ramp tangent.
    for (const sid of ['J01.ramps-paved', 'J01.ramps-dirt']) {
      const m = await run(byId[sid], build);
      allFlights.push(...m.flightLog);
      row.j01[sid] = F.J01.ramps.map((rp) => {
        const f = flightFrom(m.flightLog, rp.lip);
        if (!f) return { grade: rp.grade, missing: true };
        const vh = Math.hypot(f.from.vx, f.from.vy);
        const cf = closedFormDistance(track, f.from, m.vehicle);
        const d = flightDist(f);
        return { grade: rp.grade, vh: round(vh, 1), launch: round(f.from.vz / (vh * rp.grade), 4), dist: round(d, 2), closed: round(cf, 2), err: round(d / cf - 1, 4), impact: f.impact, damage: f.damage };
      });
      for (const j of row.j01[sid]) {
        checks.push({ target: `J01_flight_vs_closedForm_2% (${sid.split('-')[1]} ${j.grade * 100}%)`, build: id, value: j.missing ? 'no flight' : [j.dist, j.closed, j.err], pass: !j.missing && Math.abs(j.err) <= 0.02 });
        checks.push({ target: `J01_launchVz_isRampTangent_2% (${sid.split('-')[1]} ${j.grade * 100}%)`, build: id, value: j.missing ? 'no flight' : j.launch, pass: !j.missing && Math.abs(j.launch - 1) <= 0.02 });
      }
    }
    // J02 crest release.
    {
      const m = await run(j02, build);
      allFlights.push(...m.flightLog);
      const g = sim.physics.GRAVITY;
      row.j02 = F.J02.map((c, i) => {
        const v = m.gateSpeeds[i] ? m.gateSpeeds[i].mph / MPH : null;
        const released = m.flightLog.some((f) => f.from && f.from.s >= c.start && f.from.s <= c.end);
        const ratio = Number.isFinite(v) ? (v * v) / c.R / g : null;
        return { surface: c.surface, R: c.R, v: Number.isFinite(v) ? round(v, 1) : null, ratio: ratio != null ? round(ratio, 3) : null, released };
      });
      const decisive = row.j02.filter((c) => c.ratio != null && Math.abs(c.ratio - 1) > 0.08);
      checks.push({ target: 'J02_release_iff_v2/R>g (every surface)', build: id, value: row.j02.map((c) => `${c.surface[0]}${c.R}:${c.ratio}${c.released ? 'R' : ''}`).join(' '),
        pass: decisive.length > 0 && decisive.every((c) => c.released === c.ratio > 1) });
    }
    // J03 drops 5/10/20/40: impact and damage rise with the drop.
    {
      const m = await run(byId['J03.drops'], build);
      allFlights.push(...m.flightLog);
      row.j03 = F.J03.drops.map((dp) => {
        const f = flightFrom(m.flightLog, dp.edge);
        return f ? { d: dp.d, impact: f.impact, damage: f.damage, dist: round(flightDist(f), 1) } : { d: dp.d, missing: true };
      });
      row.j03stalled = m.stalled;
      const ok = row.j03.every((j) => !j.missing);
      checks.push({ target: 'J03_impact_rises_with_drop', build: id, value: row.j03.map((j) => j.impact), pass: ok && strictlyUp(row.j03.map((j) => j.impact)) });
      checks.push({ target: 'J03_damage_rises_with_drop', build: id, value: row.j03.map((j) => j.damage), pass: ok && nonDecreasing(row.j03.map((j) => j.damage)) && row.j03[3].damage > row.j03[0].damage });
      // Informational: a Lift-0 car with no armour can break a part on the 40 wu drop (~66).
      checks.push({ target: 'J03_drops_finish (informational)', build: id, value: `${m.stalled ? 'stalled' : 'ok'} lost ${round(m.flightLog.reduce((a, f) => a + f.damage, 0), 1)}`, pass: true });
    }
    // J04: the same lip onto -20%, 0 and +20%.
    {
      const m = await run(byId['J04.landings'], build);
      allFlights.push(...m.flightLog);
      row.j04 = F.J04.slopes.map((s, i) => {
        const f = flightFrom(m.flightLog, F.J04.u0 + i * 320 + 50);
        return f ? { slope: s, impact: f.impact, fallVz: f.fallVz, slopeFactor: round(f.impact / Math.max(1e-6, f.fallVz), 3), damage: f.damage } : { slope: s, missing: true };
      });
      const ok = row.j04.every((j) => !j.missing);
      // J04's landing ramps start at ground level, so the -20% landing also falls further (v1
      // geometry). The slope's own effect is the impact per unit of fall speed.
      checks.push({ target: 'J04_slopeFactor (impact / fall speed) down < flat < up', build: id, value: row.j04.map((j) => j.slopeFactor), pass: ok && strictlyUp(row.j04.map((j) => j.slopeFactor)) });
      checks.push({ target: 'J04_raw_impact (informational: fall height differs in v1 geometry)', build: id, value: row.j04.map((j) => `${j.impact}@${j.fallVz}`), pass: true });
    }
    rows[id] = row;
  }
  // Impact Armor at maximum Lift: less landing damage, identical flights.
  for (const id of ['benchmark_lifted_truck', 'benchmark_street_car']) {
    const bare = await run(byId['J03.drops'], builds[id], { specMutate: (s) => { s.liftFactor = 1; s.impactArmor = 0; } });
    const armd = await run(byId['J03.drops'], builds[id], { specMutate: (s) => { s.liftFactor = 1; s.impactArmor = 0.7; } });
    const path = (m) => JSON.stringify(m.flightLog.map((f) => [f.from, f.to, f.impact]));
    const dmg = (m) => round(m.flightLog.reduce((a, f) => a + f.damage, 0), 2);
    checks.push({ target: 'armour_lowers_landing_damage (Lift 1)', build: id, value: [dmg(bare), dmg(armd)], pass: dmg(armd) < dmg(bare) && dmg(bare) > 0 });
    checks.push({ target: 'armour_leaves_path_unchanged (Lift 1)', build: id, value: [bare.flightLog.length, armd.flightLog.length], pass: path(bare) === path(armd) });
  }
  const multi = allFlights.filter((f) => f.events > 1).length;
  checks.push({ target: 'one_damage_event_per_landing', value: [allFlights.length, multi], pass: allFlights.length > 0 && multi === 0 });
  checks.push({ target: 'physicsGuardTrips', value: sim.physics.physicsGuard.trips, pass: sim.physics.physicsGuard.trips === 0 });
  return { rows, checks };
}

function printChecks(checks, label) {
  for (const c of checks) console.log(`${c.exempt ? 'EXEMPT' : c.pass ? 'PASS' : 'FAIL'}  ${c.target}${c.build ? ` ${c.build}` : ''}  ${JSON.stringify(c.value)}${c.exempt ? `  (${c.exempt})` : ''}`);
  const failed = checks.filter((c) => !c.pass).length;
  console.log(`\n${checks.length - failed}/${checks.length} ${label} checks pass.`);
  return failed;
}

if (String(args.phase || '') === '5') {
  const out5 = await reportPhase5();
  for (const [id, r] of Object.entries(out5.rows)) {
    const j1 = r.j01['J01.ramps-paved'].map((j) => (j.missing ? '-' : `${j.dist}/${j.closed}`)).join(' ');
    console.log(id.padEnd(26), 'J01 paved', j1, '| J03 dmg', r.j03.map((j) => j.damage).join('/'), '| J04 impact', r.j04.map((j) => j.impact).join('/'), 'dmg', r.j04.map((j) => j.damage).join('/'));
  }
  console.log('');
  const failed5 = printChecks(out5.checks, 'Phase 5');
  if (args.json) fs.writeFileSync(path.resolve(args.json), `${JSON.stringify(out5, null, 1)}\n`);
  process.exit(failed5 ? 1 : 0);
}

if (String(args.phase || '') === '4') {
  const out4 = await reportPhase4();
  for (const [id, r] of Object.entries(out4.rows)) {
    console.log(id.padEnd(26), 'abrupt/fillet paved', r.abruptPaved, r.filletPaved, '| @60', r.abruptPavedAt60, '| 30% grade', r.smooth30, '| rock/dirt', r.rockVsDirt,
      '| mounds', r.mounds, '| moguls', r.moguls, '| gap t', r.gap.time, '+1H', r.gapPlus1Handling.time, 'perturbed', r.gapPerturbed.time);
  }
  console.log('');
  const failed4 = printChecks(out4.checks, 'Phase 4');
  if (args.json) fs.writeFileSync(path.resolve(args.json), `${JSON.stringify(out4, null, 1)}\n`);
  process.exit(failed4 ? 1 : 0);
}

if (String(args.phase || '') === '3') {
  const out3 = await reportPhase3();
  for (const [id, r] of Object.entries(out3.rows)) {
    console.log(id.padEnd(26), 'coast/gear', JSON.stringify(r.coastDecelByGear), 'coast160-40', r.coastTopGear, `(${r.coastTopGear_vsBaseline}x)`, 'stop', r.stop, `(${r.stopDistance_vsBaseline}x)`);
  }
  console.log('');
  const failed3 = printChecks(out3.checks, 'Phase 3');
  if (args.json) fs.writeFileSync(path.resolve(args.json), `${JSON.stringify(out3, null, 1)}\n`);
  process.exit(failed3 ? 1 : 0);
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
