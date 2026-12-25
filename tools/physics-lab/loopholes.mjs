// Phase 9 loophole probes: try the exploits a player would try, against the real rules.
//
//   node tools/physics-lab/loopholes.mjs            all probes
//   node tools/physics-lab/loopholes.mjs --only air,gear
//
// armor     Stacking armour past the cap: effective armour never passes 0.70, and damage at
//           armour 0.99 equals damage at 0.70 (boulder, landing).
// weight    Overweight builds: more weight never buys speed, launch, handling or clearance.
// reverse   Reverse racing: driving the lap backwards never counts a lap.
// boost     Boost over crests: boost in the air adds no speed and costs no Integrity.
// gear      Gear-dump braking: dropping to 1st at speed never out-brakes the service brakes past
//           the tyres' grip, never stops the car instantly. Off throttle it does not wear the engine;
//           redline with the accelerator down still does.
// broken    Broken-part exploits: breaking an installed part never leaves the car better on some
//           measure and worse on none. Couplings (a stat that rises while others fall, e.g. shorter
//           effective gearing when low-roll tyres break) are reported.
// wall      Wall-riding in gaps: leaning on a groove flank is never faster than the floor.
// air       Shortcutting checkpoints in the air: a jump across to a later stretch of road counts
//           the lap only if it skips no sector window; reports the largest skip that still counts.
//
// Exit code 1 if any probe fails. "report" lines are measurements for review, not failures.
import { loadSim, makeStrip, labBuilds, spawnOnStrip, stepOnStrip, neutralInput, parseArgs, DT } from './lib.mjs';
import { setDamageObserver } from '../../public/src/sim/damage-model.js';
import { landingDamage } from '../../public/src/sim/jump-predictor.js';
import { MATERIALS } from '../../public/src/sim/materials.js';

const args = parseArgs();
const only = args.only ? new Set(String(args.only).split(',')) : null;
const sim = await loadSim();
const P = sim.physics;
const builds = labBuilds(sim);
const results = [];
const record = (probe, ok, detail) => {
  results.push({ probe, ok, detail });
  console.log(`  ${ok === null ? 'report' : ok ? 'ok    ' : 'FAIL  '} ${probe}: ${detail}`);
};
const specOf = (build, opts) => sim.config.applyBuildToSpec(sim.config.VEHICLES[0], sim.parts.computeBuildStats(build, opts));
const flat = makeStrip({ surface: 'PAVEMENT' });
let damageLog = [];
setDamageObserver((r, cause, amount) => damageLog.push({ cause, amount }));
const r3 = (v) => Math.round(v * 1000) / 1000;

// ---------------------------------------------------------------------------------------------
function probeArmor() {
  console.log('armor');
  const options = Object.values(sim.parts.PARTS_CATALOG).filter((d) => d.slot === 'options' && ((d.effects?.impactArmor || 0) > 0 || (d.effects?.wearArmor || 0) > 0));
  const best = (k) => options.reduce((a, b) => ((b.effects?.[k] || 0) > (a.effects?.[k] || 0) ? b : a));
  for (const k of ['impactArmor', 'wearArmor']) {
    const part = best(k);
    let worst = 0;
    for (let n = 1; n <= 16; n++) {
      const build = structuredClone(builds.benchmark_lifted_truck);
      build.parts.options = Array.from({ length: n }, (_, i) => ({ uid: `probe_${i}`, partId: part.id, quality: 'HIGH', broken: false }));
      worst = Math.max(worst, specOf(build)[k] ?? 0);
    }
    record(`${k} stacking (${part.id} x16 HIGH)`, worst <= 0.70 + 1e-9, `max effective ${r3(worst)} (cap 0.70)`);
  }
  const base = specOf(builds.benchmark_lifted_truck);
  const capped = { ...base, impactArmor: 0.70 };
  const over = { ...base, impactArmor: 0.99 };
  const b70 = P.boulderImpactDamage(capped, 1.5, 120);
  const b99 = P.boulderImpactDamage(over, 1.5, 120);
  record('boulder damage at armour 0.99 vs 0.70', Math.abs(b70 - b99) < 1e-9, `${r3(b99)} vs ${r3(b70)}`);
  // Landing through the racer step: drop onto flat pavement at 95 wu/s down.
  const land = (spec) => {
    const r = P.createRacer(spec, { x: 0, y: 0, heading: 0, t: 0.5 }, true, 0, 0, spec.transmissionMode, { build: builds.benchmark_lifted_truck, seed: 1 });
    Object.assign(r, { vx: 60, speed: 60, z: 30, vz: -95, airborne: true, startedRace: true });
    damageLog = [];
    for (let k = 0; k < 120; k++) stepOnStrip(sim, r, flat, {}, k);
    return damageLog.filter((d) => d.cause === 'landing').reduce((s, d) => s + d.amount, 0);
  };
  const l70 = land(capped);
  const l99 = land(over);
  record('landing damage at armour 0.99 vs 0.70', l70 > 0 && Math.abs(l70 - l99) < 1e-9, `${r3(l99)} vs ${r3(l70)}`);
}

// ---------------------------------------------------------------------------------------------
function probeWeight() {
  console.log('weight');
  for (const id of ['starter', 'benchmark_street_car', 'benchmark_lifted_truck']) {
    let prev = null;
    let bad = [];
    for (const cargo of [0, 400, 800, 1600, 2400, 3200]) {
      const s = specOf(builds[id], { cargoWeightLbs: cargo });
      const cur = { cargo, mass: s.mass, top: s.gearedTopSpeed ?? s.topSpeed, accel: s.accel, hand: s.handlingFactor, lift: s.liftFactor, over: s.overweightRatio };
      if (prev) {
        if (cur.mass <= prev.mass) bad.push(`mass ${cargo}`);
        if (cur.top > prev.top + 1e-9) bad.push(`top speed ${cargo}`);
        if (cur.accel > prev.accel + 1e-9) bad.push(`launch ${cargo}`);
        if (cur.hand > prev.hand + 1e-9) bad.push(`handling ${cargo}`);
        if (cur.lift > prev.lift + 1e-9) bad.push(`lift ${cargo}`);
      }
      prev = cur;
    }
    record(`${id} +0..3200 lb cargo`, bad.length === 0, bad.length ? `improves: ${bad.join(', ')}` : `monotone; at +3200 lb overweight ${r3(prev.over)}, top ${r3(prev.top)}, launch ${r3(prev.accel)}`);
  }
}

// ---------------------------------------------------------------------------------------------
/** Walk a racer through world positions on a real track, one tick per position. */
function walk(track, racer, positions, totalLaps = 1, tick0 = 0) {
  let k = tick0;
  for (const p of positions) {
    racer.x = p.x;
    racer.y = p.y;
    racer.vx = 0; racer.vy = 0; racer.speed = 0;
    if (p.air) {
      racer.z = p.z; racer.vz = 0; racer.airborne = true;
    } else {
      racer.z = track.getHeightAt(p.x, p.y); racer.groundZ = racer.z; racer.vz = 0; racer.airborne = false;
    }
    if (p.heading != null) racer.heading = p.heading;
    P.stepRacerPhysics(racer, neutralInput(), track, DT, k * DT, [], totalLaps, false);
    k += 1;
    if (racer.finished || racer.dnf) break;
  }
  return k;
}
const splineRun = (track, i0, i1, step = 1) => {
  const pts = track.spline; const n = pts.length; const out = [];
  for (let i = i0; i !== i1; i = (i + step + n) % n) out.push({ x: pts[i].x, y: pts[i].y, heading: Math.atan2(pts[i].ty, pts[i].tx) + (step < 0 ? Math.PI : 0) });
  return out;
};
function raceRacer(track, buildId = 'starter') {
  const spec = specOf(builds[buildId]);
  const start = track.spline[track.spline.length - 3];
  const r = P.createRacer(spec, { x: start.x, y: start.y, heading: 0, t: 0.99 }, true, 0, track.getHeightAt(start.x, start.y), spec.transmissionMode, { build: builds[buildId], seed: 1 });
  r.splineIdx = track.spline.length - 3;
  r.trackT = start.t ?? 0.99;
  return r;
}

function probeReverse() {
  console.log('reverse');
  for (const mapId of ['canyon-rally', 'hourglass-pass', 'velocity-ridge']) {
    const track = sim.loader.loadServerTrack(mapId, false);
    const n = track.spline.length;
    const r = raceRacer(track);
    // Cross the line forwards to start the race, then drive three laps backwards.
    let k = walk(track, r, splineRun(track, n - 3, 3), 3);
    const startedLap = r.lap;
    for (let lap = 0; lap < 3; lap++) k = walk(track, r, splineRun(track, 3, 4, -1), 3, k);
    record(`${mapId}: 3 laps backwards`, r.startedRace && r.lap === startedLap && !r.finished, `lap ${startedLap} -> ${r.lap}, finished ${r.finished}`);
    // Positive control: one lap forwards counts.
    const f = raceRacer(track);
    walk(track, f, [...splineRun(track, n - 3, 0), ...splineRun(track, 0, n - 4)], 1);
    walk(track, f, splineRun(track, n - 4, 5), 1, n + 10);
    record(`${mapId}: 1 lap forwards (control)`, f.finished, `finished ${f.finished}`);
  }
}

// ---------------------------------------------------------------------------------------------
function probeBoost() {
  console.log('boost');
  const fly = (boost) => {
    const { racer } = spawnOnStrip(sim, builds.benchmark_street_car, flat, { speed: 150, gear: 4 });
    Object.assign(racer, { z: 20, vz: 40, airborne: true });
    damageLog = [];
    const trace = [];
    for (let k = 0; k < 400 && (k < 2 || racer.airborne); k++) {
      stepOnStrip(sim, racer, flat, { throttle: 1, boost }, k);
      trace.push([racer.x, racer.y, racer.z, racer.vx]);
    }
    return { trace, wear: damageLog.filter((d) => d.cause === 'boost').reduce((s, d) => s + d.amount, 0) };
  };
  const a = fly(false);
  const b = fly(true);
  const air = a.trace.findIndex((_, i) => i > 0 && a.trace[i][2] <= 0.01);
  const same = a.trace.slice(0, Math.max(1, air)).every((p, i) => p.every((v, j) => Math.abs(v - b.trace[i][j]) < 1e-9));
  record('boost held through a flight', same && b.wear === 0, `${same ? 'arc identical' : 'arc differs'}, boost wear in air ${r3(b.wear)}`);
}

// ---------------------------------------------------------------------------------------------
function probeGear() {
  console.log('gear');
  const run = (dump) => {
    const { racer, spec } = spawnOnStrip(sim, builds.starter, flat, { speed: 150, gear: 5, transmission: 'MANUAL' });
    damageLog = [];
    let minDv = 0; let prev = racer.speed; const v0 = racer.speed;
    for (let k = 0; k < 60; k++) {
      stepOnStrip(sim, racer, flat, { throttle: 0, brake: 1, shiftDown: dump && racer.gear > 1 }, k);
      minDv = Math.min(minDv, racer.speed - prev); prev = racer.speed;
    }
    return { dv: v0 - racer.speed, peak: -minDv / DT, gear: racer.gear, engine: damageLog.filter((d) => d.cause === 'engine').reduce((s, d) => s + d.amount, 0), spec };
  };
  const brake = run(false);
  const dump = run(true);
  const grip = (MATERIALS?.PAVEMENT?.grip ?? 1.15) * P.GRAVITY;
  record('gear dump to 1st + brakes from 150 wu/s (1 s)', dump.peak <= grip * 1.02 && dump.dv < 150, `speed lost ${r3(dump.dv)} vs brakes only ${r3(brake.dv)}; peak decel ${r3(dump.peak)} (grip limit ${r3(grip)}); in gear ${dump.gear}`);
  record('gear dump off throttle does not wear the engine', dump.engine === 0 && brake.engine === 0, `engine wear ${r3(dump.engine)} (brakes only ${r3(brake.engine)})`);
  const pin = spawnOnStrip(sim, builds.starter, flat, { speed: 80, gear: 1, transmission: 'MANUAL' });
  damageLog = [];
  for (let k = 0; k < 90; k++) stepOnStrip(sim, pin.racer, flat, { throttle: 1 }, k);
  const pinWear = damageLog.filter((d) => d.cause === 'engine').reduce((s, d) => s + d.amount, 0);
  record('redline with the accelerator down wears the engine', pinWear > 0, `engine wear ${r3(pinWear)} rpm ${r3(pin.racer.rpm)} gear ${pin.racer.gear}`);
  const chugOff = spawnOnStrip(sim, builds.starter, flat, { speed: 18, gear: 5, transmission: 'MANUAL' });
  damageLog = [];
  for (let k = 0; k < 60; k++) stepOnStrip(sim, chugOff.racer, flat, { throttle: 0 }, k);
  const chugOffWear = damageLog.filter((d) => d.cause === 'engine').reduce((s, d) => s + d.amount, 0);
  record('chugging off throttle does not wear the engine', chugOffWear === 0, `engine wear ${r3(chugOffWear)} rpm ${r3(chugOff.racer.rpm)} gear ${chugOff.racer.gear}`);
  const chugOn = spawnOnStrip(sim, builds.starter, flat, { speed: 18, gear: 5, transmission: 'MANUAL' });
  damageLog = [];
  for (let k = 0; k < 60; k++) stepOnStrip(sim, chugOn.racer, flat, { throttle: 1 }, k);
  const chugOnWear = damageLog.filter((d) => d.cause === 'engine').reduce((s, d) => s + d.amount, 0);
  record('chugging with the accelerator down wears the engine', chugOnWear > 0, `engine wear ${r3(chugOnWear)} rpm ${r3(chugOn.racer.rpm)} gear ${chugOn.racer.gear}`);
}

// ---------------------------------------------------------------------------------------------
function probeBroken() {
  console.log('broken');
  const fields = { gearedTopSpeed: 1, accel: 1, P: 1, T: 1, handlingFactor: 1, liftFactor: 1, impactArmor: 1, wearArmor: 1, frontBrakeFactor: 1, rearBrakeFactor: 1, offroadGrip: 1, mass: -1 };
  const flags = [];
  const couplings = [];
  let checked = 0;
  for (const [id, build] of Object.entries(builds)) {
    const base = specOf(build);
    const slots = Object.entries(build.parts).flatMap(([slot, inst]) => (Array.isArray(inst) ? inst.map((p, i) => [slot, i]) : [[slot, null]]));
    for (const [slot, idx] of slots) {
      const b = structuredClone(build);
      if (idx == null) b.parts[slot].broken = true; else b.parts[slot][idx].broken = true;
      const s = specOf(b);
      checked += 1;
      const partId = idx == null ? build.parts[slot].partId : build.parts[slot][idx].partId;
      const up = []; let down = 0;
      for (const [f, dir] of Object.entries(fields)) {
        const a = base[f]; const c = s[f];
        if (!Number.isFinite(a) || !Number.isFinite(c)) continue;
        const d = (c - a) * dir; const tol = 1e-6 * Math.max(1, Math.abs(a));
        if (d > tol) up.push(`${f} ${r3(a)}->${r3(c)}`); else if (d < -tol) down += 1;
      }
      if (up.length && !down) flags.push(`${id}/${partId} ${up.join(', ')}`);
      else if (up.length) couplings.push(`${id}/${partId} ${up.join(', ')} (${down} worse)`);
    }
  }
  record(`breaking each installed part (${checked} cases)`, flags.length === 0, flags.length ? `${flags.length} strictly better: ${flags.slice(0, 8).join('; ')}${flags.length > 8 ? ' ...' : ''}` : 'never better on some measure and worse on none');
  if (couplings.length) record('broken-part couplings', null, `${couplings.length}: ${couplings.slice(0, 6).join('; ')}${couplings.length > 6 ? ' ...' : ''}`);
}

// ---------------------------------------------------------------------------------------------
function probeWall() {
  console.log('wall');
  // D03-style groove: 22 wu packed floor, 12 wu flanks (0.75 slope) on dirt, then flat dirt.
  const height = (x, y) => { const a = Math.abs(y); return a <= 11 ? 0 : Math.min(12, (a - 11) * 0.75); };
  const strip = makeStrip({ surface: (x, y) => (Math.abs(y) <= 11 ? 'DIRT_TRACK' : 'DIRT'), height });
  const drive = (buildId, targetY) => {
    const { racer } = spawnOnStrip(sim, builds[buildId], strip, { speed: 90, gear: 3 });
    damageLog = [];
    let k = 0;
    for (; k < 60 * 30 && racer.x < 2000; k++) {
      const heading = Math.atan2(racer.vy, racer.vx);
      const steer = Math.max(-1, Math.min(1, (targetY - racer.y) * 0.08 - heading * 2.2));
      stepOnStrip(sim, racer, strip, { throttle: 1, steer }, k);
    }
    return { t: k * DT, dmg: damageLog.reduce((s, d) => s + d.amount, 0) };
  };
  for (const id of ['benchmark_street_car', 'benchmark_lifted_truck']) {
    const floor = drive(id, 0);
    const lean = drive(id, 13);
    record(`${id}: 2000 wu along the flank vs the floor`, lean.t >= floor.t * 0.995, `flank ${r3(lean.t)} s (${r3(lean.dmg)} dmg) vs floor ${r3(floor.t)} s (${r3(floor.dmg)} dmg)`);
  }
}

// ---------------------------------------------------------------------------------------------
function probeAir() {
  console.log('air');
  const windows = [[0.22, 0.45], [0.48, 0.72], [0.74, 1.0]];
  const counts = (ti, tj) => windows.every(([a, b]) => (a < ti) || (b > tj && Math.max(a, tj) < b));
  let allOk = true;
  const rows = [];
  for (const mapDef of sim.trackData.MAPS) {
    const track = sim.loader.loadServerTrack(mapDef.id, false);
    const pts = track.spline; const n = pts.length;
    const tOf = (i) => (pts[i].t ?? i / n);
    let bestCount = null; let bestVoid = null;
    for (let i = 0; i < n; i += 2) {
      if (i < 6) continue; // pairs must lie inside one lap, clear of the start/finish seam
      for (let j = i + 1; j < n - 6; j += 2) {
        const dt = tOf(j) - tOf(i);
        if (dt < 0.03) continue;
        const d = Math.hypot(pts[j].x - pts[i].x, pts[j].y - pts[i].y);
        if (d > 120) continue;
        const ok = counts(tOf(i), tOf(j));
        if (ok && (!bestCount || dt > bestCount.dt)) bestCount = { i, j, dt, d };
        if (!ok && (!bestVoid || dt > bestVoid.dt)) bestVoid = { i, j, dt, d };
      }
    }
    // Verify with the real lap code: drive to i, fly straight across to j, drive on to the line.
    const verify = (pair) => {
      if (!pair) return null;
      const r = raceRacer(track);
      const zTop = Math.max(track.getHeightAt(pts[pair.i].x, pts[pair.i].y), track.getHeightAt(pts[pair.j].x, pts[pair.j].y)) + 40;
      const gap = [];
      const steps = Math.ceil(pair.d / 4);
      for (let s = 1; s < steps; s++) gap.push({ x: pts[pair.i].x + (pts[pair.j].x - pts[pair.i].x) * s / steps, y: pts[pair.i].y + (pts[pair.j].y - pts[pair.i].y) * s / steps, air: true, z: zTop });
      let k = walk(track, r, splineRun(track, n - 3, pair.i), 1);
      k = walk(track, r, gap, 1, k);
      k = walk(track, r, splineRun(track, pair.j, n - 4), 1, k);
      walk(track, r, splineRun(track, n - 4, 5), 1, k);
      return r.finished;
    };
    const vc = verify(bestCount);
    const vv = verify(bestVoid);
    if (vv === true) allOk = false; // a jump that skips a whole sector window must never count
    rows.push(`${mapDef.id}: largest counted skip ${bestCount ? `${(bestCount.dt * 100).toFixed(1)}% of the lap over ${bestCount.d.toFixed(0)} wu (lap ${vc ? 'counts' : 'void'})` : 'none'}; largest skip ${bestVoid ? `${(bestVoid.dt * 100).toFixed(1)}% over ${bestVoid.d.toFixed(0)} wu -> ${vv ? 'COUNTS' : 'void'}` : 'none'}`);
  }
  record('jumps that skip a sector window never count', allOk, `${rows.length} maps checked`);
  for (const row of rows) record('air shortcut', null, row);
}

const probes = { armor: probeArmor, weight: probeWeight, reverse: probeReverse, boost: probeBoost, gear: probeGear, broken: probeBroken, wall: probeWall, air: probeAir };
for (const [name, fn] of Object.entries(probes)) if (!only || only.has(name)) fn();
const failed = results.filter((r) => r.ok === false);
console.log(`\n${results.filter((r) => r.ok === true).length} ok, ${failed.length} failed, ${results.filter((r) => r.ok === null).length} reports`);
process.exit(failed.length ? 1 : 0);
