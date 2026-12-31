// AI behaviour suite: deterministic checks of how bots drive, on real maps and the shared simulation.
//
//   node tools/test-ai-behavior.mjs [part of a check's name]
//
// Phase 0: the decision trace (public/src/ai/trace.js) is read-only. A race stepped with an
// observer installed ends every tick in the same simulation hash as the same race without one, and
// the trace really reports route, line and controls decisions.
//
// Phase 1: corridor racing lines (public/src/ai/corridor.js, ai/line-planner.js) on in-memory
// fixture courses (tools/ai-lab/fixtures.mjs): a snaking groove is followed, also across gaps and on
// a branch; a wide bend is cut at the apex; a pillar and a raised block are driven round; and the
// yaw model the planner and steering use agrees with the racer step.
//
// Phase 4: driver profiles (public/src/ai/driver-profile.js) are deterministic, ranked by class and
// spread at most ±6%; the shared contact model gives the racer step's old numbers; a truck goes for
// a slower street car (one hit, then backs off), never for world traffic, never below its integrity
// floor or on a pit strip; a street car never rams and boosts away from a truck closing behind.

//
// Cup mastery (public/src/ai/maneuver.js, sim/transient-model.js, CUP_MASTERY in ai/skill.js): the
// transient model agrees with the racer step; Green drivers know no technique; each technique beats
// plain grip in the real physics on a corner that suits it; unsafe ones are refused (walls, water,
// boulders, parked cars, broken parts, spent integrity); Blue and Black drivers are quicker than
// Green round the hairpin course without touching anything; traced and untraced Black races hash the
// same; the one shortcut that would void a lap is never taken.

import assert from 'node:assert/strict';
import { loadServerTrack } from '../server/track-loader.mjs';
import { buildRaceDescriptor, createRaceSimulation, stepRaceSimulation, normalizeRaceInput, hashSimulationState } from '../public/src/race-sim.js';
import { initAIProfile, computeAIInput, branchVoidsLap, evaluateBranchDesirability, forkEntrySpeedNow } from '../public/src/ai.js';
import { setAIDecisionObserver, setAITraceTick } from '../public/src/ai/trace.js';
import { getTemplateById, instantiateTemplateBuild } from '../public/src/vehicle-templates.js';
import { driveSurfaceFor } from '../public/src/track.js';
import { SURFACE_TYPES as S } from '../public/src/track-data.js';
import { applyBuildToSpec, VEHICLES } from '../public/src/config.js';
import { computeBuildStats } from '../public/src/parts-data.js';
import { createRacer, restingHeightAt, vehicleImpactDamage, vehicleImpactDeltaV, applyBotAssist, handleIntegrityDepleted, repairImmobilizingPart, computeDriftWearRate, MANUAL_BOOST_WEAR_RATE, DRIFT_WEAR_BASE_RATE } from '../public/src/physics.js';
import { makeDriverProfile, profileSeedKey, CLASS_PROFILES, PROFILE_FIELDS, PROFILE_SPREAD } from '../public/src/ai/driver-profile.js';
import { boostFloor, boostGainFloor, boostGainOn, boostDrainRate } from '../public/src/ai/boost-policy.js';
import { guideCorridor } from '../public/src/ai/corridor.js';
import { stepWorld } from '../public/src/sim/world-step.js';
import { setDamageObserver, DAMAGE_CAUSES } from '../public/src/sim/damage-model.js';
import { fullLockYawRate, routeDriveMode } from '../public/src/sim/route-model.js';
import { guidePosition } from '../public/src/ai/corridor.js';
import { planLine, locateOnPlan, walkChain, staticNode, specNode, nodeBoost, PLAN_CORNER_USE, PLAN_BRAKE_USE } from '../public/src/ai/line-planner.js';
import { skillMargins, lapseChance, stepLapse, LAPSE_THROTTLE, CUP_MASTERY, cupMastery, CUP_ASSIST, cupAssist } from '../public/src/ai/skill.js';
import { chooseManeuver, driveManeuver, maneuverPath, scaledEnvelope, planEnvelope, maneuverDrive, techniqueAvailable } from '../public/src/ai/maneuver.js';
import { TRANSIENT_DT, transientState, groundProfile, stepTransient, activeDriveOf } from '../public/src/sim/transient-model.js';
import { estimateBrakingDecel } from '../public/src/physics.js';
import { rawPressure, updatePressure, pressureReserve, pressureWear, pressureRisk, PRESSURE_WINDOW_SEC, PRESSURE_REF_SPEED } from '../public/src/ai/race-pressure.js';
import { makeFixtureTrack, stadiumPoints, grooveLat, moundHeight } from './ai-lab/fixtures.mjs';
import { REFERENCE_TEMPLATES } from './physics-lab/reference-builds.mjs';
import { loadSim, labBuilds, makeStrip, spawnOnStrip, stepOnStrip, withManualShifts, neutralInput } from './physics-lab/lib.mjs';

const DT = 1 / 60;
/** Part of a check's name on the command line runs only the checks it matches. */
const only = process.argv[2] || '';
let passed = 0;
const check = (name, fn) => {
  if (only && !name.includes(only)) return;
  fn();
  passed += 1;
  console.log(`  ok  ${name}`);
};

/** A tournament race with AI opponents and the AI also driving P1 through the human input path. */
function raceHashes({ mapId, seed, ticks, observer = null, weather = 'clear', difficulty = 1.0 }) {
  const track = loadServerTrack(mapId, weather === 'rain' || weather === 'storm', weather);
  const build = instantiateTemplateBuild(getTemplateById('ai_magenta'));
  const descriptor = buildRaceDescriptor({ mode: 'TOURNAMENT', mapId, includeAI: true, seed, p1Build: build, weather });
  const state = createRaceSimulation(descriptor, track);
  assert.ok(state.ok, state.error);
  initAIProfile(state.p1, 0, difficulty, seed);
  const hashes = [];
  setAIDecisionObserver(observer);
  try {
    for (let k = 0; k < ticks; k++) {
      setAITraceTick(state.tick + 1);
      const p1 = state.p1;
      const p1Input = p1.finished ? null : normalizeRaceInput(computeAIInput(p1, track, state.racers, p1, DT, state.totalLaps, state.boulders));
      stepRaceSimulation(state, { p1Input, isRacing: true, particles: [] });
      hashes.push(hashSimulationState(state));
    }
  } finally {
    setAIDecisionObserver(null);
  }
  return hashes;
}

check('the decision trace is read-only: traced and untraced races hash the same every tick', () => {
  const ticks = 60 * 50;
  const plain = raceHashes({ mapId: 'velocity-flats', seed: 11, ticks });
  const kinds = {};
  const racersSeen = new Set();
  const traced = raceHashes({
    mapId: 'velocity-flats',
    seed: 11,
    ticks,
    observer: (racer, kind, data) => {
      kinds[kind] = (kinds[kind] || 0) + 1;
      racersSeen.add(racer.id);
      // A careless observer must not be able to reach back into the AI through the event.
      assert.equal(typeof data, 'object');
    },
  });
  const first = plain.findIndex((h, i) => h !== traced[i]);
  assert.equal(first, -1, `hash differs from tick ${first + 1}`);
  assert.ok(kinds.controls > 0 && kinds.line > 0, `trace saw controls/line events: ${JSON.stringify(kinds)}`);
  assert.ok(kinds.route > 0, `trace saw route decisions at the Velocity Flats fork: ${JSON.stringify(kinds)}`);
  assert.ok(racersSeen.size >= 2, 'every AI racer reports, not only P1');
});

// ---------------------------------------------------------------------------
// Phase 1 fixtures.
// ---------------------------------------------------------------------------

const BENCH = ['ai_magenta', 'ai_violet', 'ai_emerald', 'ai_teal'];
/** The same rigs in HIGH parts: quick enough for a technique to be worth more than the noise of one bend. */
const BENCH_HIGH = BENCH.map((id) => `${id}@HIGH`);
/** Front-drive car: the only layout with the lift technique. Every shipped template is all-wheel drive. */
const FWD_CAR = {
  id: 'fwd_car', name: 'FWD CAR', chassisId: 'cars', quality: 'LOW',
  required: { ...getTemplateById('ai_magenta').required, transmission: 'trans_auto_med', drivetrain: 'drivetrain_fwd' },
  options: ['opt_intake'],
};
/**
 * A low street car that needs the groove and gains little by boosting (the frozen lab reference). The
 * shipped cars are all-wheel drive on overdrive or rally tires: on a one-lap fixture they boost straight
 * over rough ground, so they cannot show whether the planner finds a groove.
 */
const STREET_CAR = REFERENCE_TEMPLATES.find((t) => t.id === 'benchmark_street_car');
const FIXTURE_CARS = { [FWD_CAR.id]: FWD_CAR, [STREET_CAR.id]: STREET_CAR };
const specs = new Map();
function benchBuild(id) {
  if (!specs.has(id)) {
    const [tplId, quality] = id.split('@');
    const build = instantiateTemplateBuild(FIXTURE_CARS[tplId] || getTemplateById(tplId), quality);
    specs.set(id, { build, spec: applyBuildToSpec(VEHICLES[0], computeBuildStats(build)) });
  }
  return specs.get(id);
}

/** One AI car alone for a lap of a fixture; `onTick(racer)` watches. Damage is totalled by cause. */
function driveFixture(track, id, onTick = null, maxSec = 60, difficulty = 1.0) {
  const { build, spec } = benchBuild(id);
  const g = track.getStartGrid(1)[0];
  const r = createRacer(spec, g, false, 0, restingHeightAt(track, g.x, g.y, g.heading), spec.transmissionMode, { build, seed: 1 });
  r.startedRace = true;
  initAIProfile(r, 0, difficulty, 1);
  const world = { racers: [r], track, boulders: [], totalLaps: 1, raceTime: 0 };
  const damage = {};
  let outside = 0;
  setDamageObserver((who, cause, amount) => { if (who === r) damage[cause] = (damage[cause] || 0) + amount; });
  let t = 0;
  try {
    for (; t < 60 * maxSec && !r.finished; t++) {
      world.raceTime = t * DT;
      stepWorld(world, (rr) => withManualShifts(rr, computeAIInput(rr, track, world.racers, null, DT, 1, [])));
      if (r.surface === S.WALL || r.surface === S.OUT_OF_BOUNDS) outside += 1;
      if (onTick) onTick(r);
    }
  } finally {
    setDamageObserver(null);
  }
  return { racer: r, finished: r.finished, time: t * DT, damage, outside };
}

// The top straight between these route points is the test section.
const inSection = (px, py) => py < 350 && px > 300 && px < 720;
const carInSection = (r) => r.y < 352 && r.x > 340 && r.x < 690;

function grooveTrack({ gaps = false } = {}) {
  return makeFixtureTrack({
    id: gaps ? 'fx-broken-groove' : 'fx-groove',
    paint: ({ x, y, px, py, s, lat }) => {
      if (inSection(px, py)) {
        const gap = gaps && s % 120 < 36;
        if (!gap && Math.abs(lat - grooveLat(s)) < 6) return { surf: S.DIRT_TRACK, h: 20 };
        return { surf: S.OFFROAD, h: moundHeight(x, y) };
      }
      return { surf: S.PAVEMENT, h: 20 };
    },
  }).track;
}

/** Share of the section the car spends within the groove's 12 wu band (gap or not). */
function grooveShare(track, id) {
  let inBand = 0;
  let n = 0;
  const run = driveFixture(track, id, (r) => {
    if (!carInSection(r)) return;
    const pos = guidePosition(track, -1, r.x, r.y, { trackT: r.trackT });
    n += 1;
    if (Math.abs(pos.lat - grooveLat(pos.s)) < 6) inBand += 1;
  });
  return { ...run, share: n > 0 ? inBand / n : 0 };
}

check('a street car follows a snaking packed-dirt groove through rough offroad', () => {
  const run = grooveShare(grooveTrack(), STREET_CAR.id);
  assert.ok(run.finished, 'lap finished');
  assert.equal(run.outside, 0, 'never on a wall or out of bounds');
  // Driving straight across scores ~0.28 (|14 sin| < 6 for 28% of the wave). Phase 3's chronological
  // boost budget spends nearly everything on this one-lap course (the flag is close), so the car
  // boosts through the last waves and runs ~1 wu outside the 12 wu band in the section's final bend
  // (0.80; 0.9 before, without that boost, and 0.2 s slower).
  assert.ok(run.share >= 0.75, `groove share ${run.share.toFixed(2)} >= 0.75`);
});

check('the groove line holds across gaps in the groove', () => {
  const run = grooveShare(grooveTrack({ gaps: true }), STREET_CAR.id);
  assert.ok(run.finished, 'lap finished');
  assert.equal(run.outside, 0, 'never on a wall or out of bounds');
  assert.ok(run.share >= 0.85, `groove share ${run.share.toFixed(2)} >= 0.85`);
});

check('every class cuts a wide bend at the apex and stays inside the walls', () => {
  // Uniform dirt everywhere: the only reason to leave the centreline is a shorter, faster line.
  const { track } = makeFixtureTrack({ id: 'fx-chord', halfWidth: 50, wallOffset: 62, paint: () => ({ surf: S.DIRT, h: 20 }) });
  for (const id of BENCH) {
    // Right-hand bend: the half circle of radius 170 around (762, 512).
    let apex = Infinity;
    const run = driveFixture(track, id, (r) => {
      if (r.x > 762) apex = Math.min(apex, Math.hypot(r.x - 762, r.y - 512));
    });
    assert.ok(run.finished, `${id}: lap finished`);
    assert.equal(run.outside, 0, `${id}: never on a wall or out of bounds`);
    assert.ok(!run.damage.wall && !run.damage.flank, `${id}: no wall or flank damage ${JSON.stringify(run.damage)}`);
    // Clearly inside the centreline at the apex. How far inside depends on the class: a car that is
    // corner-limited on dirt takes a wide out-in-out arc, one that is not cuts closer to the edge.
    assert.ok(apex <= 160, `${id}: apex radius ${apex.toFixed(0)} <= 160 (centreline ~172, inside edge 120)`);
  }
});

check('on a branch the planner lines up on the branch groove', () => {
  const branchPts = [{ x: 330, y: 345 }, { x: 400, y: 470 }, { x: 512, y: 525 }, { x: 624, y: 470 }, { x: 694, y: 345 }];
  const { track } = makeFixtureTrack({
    id: 'fx-branch',
    branch: { points: branchPts, halfWidth: 30, wallOffset: 42 },
    paint: ({ s, lat, route }) => {
      if (route !== 'branch') return { surf: S.PAVEMENT, h: 20 };
      return Math.abs(lat - grooveLat(s, { amp: 10, wave: 200 })) < 6 ? { surf: S.DIRT_TRACK, h: 20 } : { surf: S.OFFROAD, h: 20 };
    },
  });
  const br = track.branches[0];
  const { build, spec } = benchBuild(STREET_CAR.id);
  for (const at of [0.15, 0.3, 0.5]) {
    const p = br.pts[Math.floor(br.pts.length * at)];
    const r = createRacer(spec, { x: p.x, y: p.y, heading: p.heading, t: 0 }, false, 0, restingHeightAt(track, p.x, p.y, p.heading), spec.transmissionMode, { build, seed: 1 });
    r.speed = 90;
    r.vx = Math.cos(p.heading) * 90;
    r.vy = Math.sin(p.heading) * 90;
    const pos = guidePosition(track, 0, r.x, r.y, {});
    const plan = planLine(r, track, { chain: { guide: 0, s0: pos.s, dir: 1, enter: -1 }, horizon: 200 });
    assert.ok(plan, `plan from ${at} of the branch`);
    let onBranch = 0;
    let inGroove = 0;
    for (let k = 1; k < plan.lat.length; k++) {
      if (walkChain(track, plan.chain, plan.ds[k]).guide !== 0) continue;
      onBranch += 1;
      if (plan.surf[k] === S.DIRT_TRACK) inGroove += 1;
    }
    assert.ok(onBranch >= 3, `plan from ${at} has stages on the branch`);
    assert.equal(inGroove, onBranch, `plan from ${at}: every branch stage in the groove (${inGroove}/${onBranch})`);
  }
});

check('a pillar and a raised block beside the line are driven round, not into', () => {
  const { track } = makeFixtureTrack({
    id: 'fx-obstacles',
    paint: ({ x, px, py, lat }) => {
      // A 16 wu pillar just off the bottom straight's centreline (shorter than a planner stage)
      // and a block 24 above the road on the top straight's inside.
      if (py > 600 && Math.abs(x - 512) < 8 && Math.abs(lat - 14) < 8) return { surf: S.WALL, h: 40 };
      if (py < 350 && px > 420 && px < 600 && lat > 12) return { surf: S.DIRT, h: 44 };
      return { surf: S.DIRT, h: 20 };
    },
  });
  assert.equal(track.jumps.length, 0, 'no jump on the fixture (a pillar on the centreline reads as one)');
  for (const id of BENCH) {
    const run = driveFixture(track, id);
    assert.ok(run.finished, `${id}: lap finished`);
    assert.equal(run.outside, 0, `${id}: never on a wall or out of bounds`);
    assert.ok(!run.damage.wall && (run.damage.flank || 0) < 1, `${id}: no wall or face damage ${JSON.stringify(run.damage)}`);
  }
});

const sim = await loadSim();
check('the yaw model the planner steers with matches the racer step within 2%', () => {
  const builds = labBuilds(sim);
  for (const id of BENCH) {
    for (const surf of [S.PAVEMENT, S.DIRT_TRACK, S.DIRT, S.GRASS]) {
      const strip = makeStrip({ surface: surf });
      for (const v0 of [40, 90, 150]) {
        const { racer: r } = spawnOnStrip(sim, builds[id], strip, { speed: v0, gear: 1 });
        // The drive the AI really engages there (Selectable 4WD on loose ground).
        r.fourWdEngaged = routeDriveMode(r.spec, surf) === '4WD';
        let worst = 0;
        for (let k = 0; k < 20; k++) {
          const h0 = r.heading;
          const fwdSpeed = r.vx * Math.cos(r.heading) + r.vy * Math.sin(r.heading);
          const pred = fullLockYawRate(r.spec, surf, r.speed, { throttle: true, fwdSpeed }) / 60;
          stepOnStrip(sim, r, strip, { throttle: 0.6, steer: 1 }, k);
          if (k > 1) worst = Math.max(worst, Math.abs((r.heading - h0) / pred - 1));
        }
        assert.ok(worst <= 0.02, `${id} ${surf} ${v0}: yaw rate off by ${(worst * 100).toFixed(1)}%`);
      }
    }
  }
});

// ---------------------------------------------------------------------------
// Phase 4: driver profiles, traffic and contact.
// ---------------------------------------------------------------------------

check('driver profiles are deterministic, ranked by class and spread at most ±6%', () => {
  const ARCH = { ai_magenta: 'street', ai_violet: 'rally', ai_emerald: 'suv', ai_teal: 'truck' };
  for (const id of BENCH) {
    const { spec } = benchBuild(id);
    const base = CLASS_PROFILES[ARCH[id]];
    assert.deepEqual(makeDriverProfile(spec, 1234), makeDriverProfile(spec, 1234), `${id}: same seed, same profile`);
    let differs = false;
    for (let slot = 0; slot < 16; slot++) {
      const p = makeDriverProfile(spec, profileSeedKey(slot < 8 ? 77 : null, slot));
      for (const [field, key] of PROFILE_FIELDS) {
        if (field === 'reserve') {
          assert.ok(Math.abs(p[key] - base[field]) <= PROFILE_SPREAD * 4 + 1e-9, `${id} ${field}`);
        } else if (base[field] === 0) {
          assert.equal(p[key], 0, `${id}: a ${field} of 0 stays 0`);
        } else {
          assert.ok(Math.abs(p[key] / base[field] - 1) <= PROFILE_SPREAD + 1e-9, `${id} ${field} ${p[key]} within ±6% of ${base[field]}`);
        }
      }
      if (p.profWear !== makeDriverProfile(spec, profileSeedKey(77, 0)).profWear) differs = true;
    }
    assert.ok(differs, `${id}: bots of one class differ`);
  }
  assert.ok(CLASS_PROFILES.truck.ram > CLASS_PROFILES.suv.ram && CLASS_PROFILES.suv.ram > 0, 'trucks ram more than SUVs');
  assert.ok(CLASS_PROFILES.street.ram === 0 && CLASS_PROFILES.rally.ram === 0, 'cars and compacts never ram');
});

check('the shared contact model gives the racer step\'s numbers', () => {
  const w = (s) => Math.min(1.85, Math.max(0.65, s.weightFactor ?? 1));
  for (const a of BENCH) {
    for (const b of BENCH) {
      const A = benchBuild(a).spec;
      const B = benchBuild(b).spec;
      for (const v of [0.5, 12, 40, 160]) {
        const dmg = Math.min(27, Math.max(6, 5.65 + v * 0.182)) * Math.min(2.25, Math.max(0.4, w(B) / w(A))) * (1 - Math.min(0.7, Math.max(0, A.impactArmor ?? 0)));
        assert.equal(vehicleImpactDamage(A, B, v), dmg, `damage ${a} <- ${b} at ${v}`);
        assert.equal(vehicleImpactDeltaV(A, B, v), (v * 0.65 + 14) * (2 * (w(B) / (w(A) + w(B)))), `shove ${a} <- ${b} at ${v}`);
      }
    }
  }
});

/**
 * A car (`rammer`, AI) behind a slower one (`target`) on a wide paved loop. The target coasts on a
 * fixed throttle unless `targetAi`. Returns the trace's ram decisions and the target's contact hits.
 */
function trafficScenario({ rammer = 'ai_teal', target = 'ai_magenta', gap = 34, side = 10, vR = 90, vT = 55, targetAi = false, setup = null, sec = 5, pit = null } = {}) {
  const inPit = (s) => pit && (pit[0] < pit[1] ? s > pit[0] && s < pit[1] : s > pit[0] || s < pit[1]);
  const { track } = makeFixtureTrack({ id: pit ? 'fx-traffic-pit' : 'fx-traffic', halfWidth: 60, wallOffset: 74, paint: ({ s }) => ({ surf: inPit(s) ? S.PIT_STRIP : S.PAVEMENT, h: 20 }) });
  const g = track.getStartGrid(1)[0];
  const place = (id, fwd, lat, v, slot) => {
    const { build, spec } = benchBuild(id);
    const h = g.heading;
    const p = { x: g.x + Math.cos(h) * fwd - Math.sin(h) * lat, y: g.y + Math.sin(h) * fwd + Math.cos(h) * lat, heading: h };
    const r = createRacer(spec, p, false, slot, restingHeightAt(track, p.x, p.y, h), spec.transmissionMode, { build, seed: 1 });
    r.id = `C${slot}`;
    r.startedRace = true;
    r.speed = v;
    r.vx = Math.cos(h) * v;
    r.vy = Math.sin(h) * v;
    initAIProfile(r, slot, 1.0, 1);
    return r;
  };
  const R = place(rammer, 0, 0, vR, 0);
  const Tg = place(target, gap, side, vT, 1);
  if (setup) setup(R, Tg, track);
  const world = { racers: [R, Tg], track, boulders: [], totalLaps: 1, raceTime: 0 };
  const out = { commits: [], ends: [], hits: [], escaping: 0, escBoost: 0, firstEscape: null, track, start: g };
  let tick = 0;
  setAIDecisionObserver((racer, kind, d) => {
    if (kind === 'traffic') {
      for (const e of d.events) {
        if (e.mode === 'ram') out.commits.push({ who: racer.id, ...e });
        else if (e.mode === 'ram end') out.ends.push({ who: racer.id, ...e });
      }
    }
    if (kind === 'controls' && racer === Tg && d.escaping) {
      if (out.firstEscape === null) out.firstEscape = { tick, closing: Math.hypot(R.vx, R.vy) - Math.hypot(Tg.vx, Tg.vy) };
      out.escaping += 1;
      if (d.boost) out.escBoost += 1;
    }
  });
  setDamageObserver((who, cause, amount) => { if (who === Tg && cause === DAMAGE_CAUSES.VEHICLE) out.hits.push(amount); });
  try {
    for (let t = 0; t < 60 * sec; t++) {
      world.raceTime = t * DT;
      tick = t;
      stepWorld(world, (rr) => ((rr === Tg && !targetAi) ? neutralInput({ throttle: 0.45 }) : withManualShifts(rr, computeAIInput(rr, track, world.racers, null, DT, 1, []))));
    }
  } finally {
    setAIDecisionObserver(null);
    setDamageObserver(null);
  }
  return out;
}

check('a truck goes for a slower street car, hits it once and backs off', () => {
  const run = trafficScenario();
  assert.equal(run.commits.length, 1, `one ram commitment (cooldown after): ${JSON.stringify(run.commits)}`);
  assert.equal(run.commits[0].who, 'C0');
  assert.ok(run.ends.some((e) => e.why === 'contact'), `the ram made contact: ${JSON.stringify(run.ends)}`);
  assert.equal(run.hits.length, 1, `one hit, no grinding: ${run.hits.map((h) => h.toFixed(1))}`);
});

check('no ram on world traffic, below the integrity floor or on a pit strip; a street car never rams', () => {
  const world = trafficScenario({ setup: (R, Tg) => { Tg.worldTraffic = true; } });
  assert.equal(world.commits.length, 0, 'world traffic is never a target');
  const low = trafficScenario({ setup: (R) => { R.integrity = boostFloor(R.spec, 0, R.ai.profReserve) + 0.5; } });
  assert.equal(low.commits.length, 0, `not at its integrity floor: ${JSON.stringify(low.commits)} ends ${JSON.stringify(low.ends)}`);
  // Target out of reach at first, so the truck is on the pit strip when it closes in.
  const len = guideCorridor(world.track, -1).len;
  const s0 = guidePosition(world.track, -1, world.start.x, world.start.y, {}).s;
  const pit = trafficScenario({ gap: 90, vT: 40, vR: 90, sec: 3, pit: [(s0 - 20 + len) % len, (s0 + 260) % len] });
  assert.equal(pit.commits.length, 0, 'not on a pit strip');
  assert.equal(pit.hits.length, 0, 'and no contact');
  const street = trafficScenario({ rammer: 'ai_magenta' });
  assert.equal(street.commits.length, 0, 'a street car never rams');
});

check('a street car boosts away from a truck closing behind', () => {
  const run = trafficScenario({ targetAi: true, vT: 60, vR: 110, gap: 30, side: 0 });
  assert.ok(run.escaping > 20, `the street car saw the truck coming (${run.escaping} ticks)`);
  // It reacts while the truck is still gaining on it, not once it has already pulled away.
  assert.ok(run.firstEscape.tick < 30 && run.firstEscape.closing > 0, `escape starts while the truck closes: ${JSON.stringify(run.firstEscape)}`);
  assert.ok(run.escBoost > run.escaping * 0.5, `and boosted away (${run.escBoost} of ${run.escaping} ticks)`);
});

check('skill sets driving margins and lapses, not the car; skill 1.0 is the planner reference', () => {
  const ref = skillMargins({ skill: 1.0 });
  assert.equal(ref.cornerUse, PLAN_CORNER_USE);
  assert.equal(ref.brakeUse, PLAN_BRAKE_USE);
  const lo = skillMargins({ skill: 0.95 });
  const hi = skillMargins({ skill: 1.07 });
  assert.ok(lo.cornerUse < ref.cornerUse && ref.cornerUse < hi.cornerUse, 'corner margin rises with skill');
  assert.ok(lo.brakeUse < ref.brakeUse && ref.brakeUse < hi.brakeUse, 'brake margin rises with skill');
  assert.ok(lo.replanSec > hi.replanSec && lo.horizonMul < hi.horizonMul, 'sharper drivers replan sooner and look further');
  assert.ok(hi.cornerUse <= 1 && hi.brakeUse <= 1, 'never past the limits of the car');
  assert.ok(lapseChance({ skill: 0.95 }) > lapseChance({ skill: 1.0 }) && lapseChance({ skill: 1.0 }) > lapseChance({ skill: 1.07 }));
  assert.equal(lapseChance({ skill: 1.1 }), 0, 'a top driver never lapses');
  // Lapses: seeded per bot, never started where unsafe, never more than a lift.
  const mk = () => ({ skill: 0.95, profileSeed: 12345, lapseCheck: 2, lapseLeft: 0, lapseCount: 0 });
  const a = mk();
  const b = mk();
  let lapseTicks = 0;
  for (let t = 0; t < 60 * 600; t++) {
    const ca = stepLapse(a, DT, true);
    assert.equal(ca, stepLapse(b, DT, true), 'same seed, same lapses');
    assert.ok(ca === 1 || ca === LAPSE_THROTTLE);
    if (ca < 1) lapseTicks++;
  }
  assert.ok(lapseTicks > 0 && lapseTicks < 60 * 600 * 0.02, `lapses are rare (${lapseTicks} ticks in 10 min)`);
  const u = mk();
  for (let t = 0; t < 60 * 600; t++) assert.equal(stepLapse(u, DT, false), 1, 'no lapse starts where a lift is not safe');
});

check('race pressure comes from time gaps to every rival, bots included, never world traffic', () => {
  const lapLen = 3000;
  const v = PRESSURE_REF_SPEED;
  const me = { id: 'me', startedRace: true, totalProgress: 1.5, speed: v, integrity: 100 };
  const at = (sec, extra = {}) => ({ id: `o${sec}`, startedRace: true, totalProgress: 1.5 + (sec * v) / lapLen, speed: v, ...extra });
  const p1 = rawPressure(me, [me, at(1)], lapLen);
  assert.ok(Math.abs(p1.chase - (1 - 1 / PRESSURE_WINDOW_SEC)) < 1e-9 && p1.defend === 0, JSON.stringify(p1));
  const p2 = rawPressure(me, [me, at(-2)], lapLen);
  assert.ok(Math.abs(p2.defend - (1 - 2 / PRESSURE_WINDOW_SEC)) < 1e-9 && p2.chase === 0, JSON.stringify(p2));
  assert.deepEqual(rawPressure(me, [me, at(5)], lapLen), { chase: 0, defend: 0 }, 'out of the window');
  assert.ok(rawPressure(me, [me, at(0.1)], lapLen).chase < rawPressure(me, [me, at(0.6)], lapLen).chase, 'no push once alongside (contact range)');
  assert.equal(rawPressure({ ...me, integrity: 30 }, [me, at(1)], lapLen).chase, 0, 'a damaged car does not push');
  for (const extra of [{ worldTraffic: true }, { finished: true }, { exploded: true }, { startedRace: false }]) {
    assert.deepEqual(rawPressure(me, [me, at(0.5, extra)], lapLen), { chase: 0, defend: 0 }, JSON.stringify(extra));
  }
  // Smoothed, and off in the default context.
  const ai = { pressChase: 0, pressDefend: 0 };
  updatePressure(ai, me, [me, at(0.5)], lapLen, DT, { pressure: true });
  assert.ok(ai.pressChase > 0 && ai.pressChase < 0.05, 'smoothed');
  for (let t = 0; t < 600; t++) updatePressure(ai, me, [me, at(0.5)], lapLen, DT, { pressure: true });
  assert.ok(ai.pressChase > 0.8);
  assert.ok(pressureReserve(ai) < 0 && pressureWear(ai) < 1 && pressureRisk(ai) > 1, 'a chaser spends integrity sooner');
  for (let t = 0; t < 1200; t++) updatePressure(ai, me, [me, at(0.5)], lapLen, DT, { pressure: false });
  assert.ok(ai.pressChase < 1e-3, 'no pressure for world traffic');
  const def = { pressChase: 0, pressDefend: 1 };
  assert.ok(pressureReserve(def) > 0 && pressureWear(def) === 1, 'a leader under pressure keeps a little more in hand');
});

check('a bot chasing another bot lowers its boost floor; the one ahead feels the pressure too', () => {
  // Two AI compacts (no ram appetite) one behind the other; read their state after 2 s, while the gap is still open.
  const sample = (worldTarget) => {
    const cars = [];
    trafficScenario({
      rammer: 'ai_violet', target: 'ai_violet', targetAi: true, gap: 60, side: 0, vR: 60, vT: 60, sec: 2,
      setup: (R, Tg) => { if (worldTarget) Tg.worldTraffic = true; cars.push(R, Tg); },
    });
    return cars;
  };
  const [R, Tg] = sample(false);
  assert.ok(R.ai.pressChase > 0.25, `the chaser feels it (${R.ai.pressChase.toFixed(2)})`);
  assert.ok(pressureReserve(R.ai) < 0, 'and boosts down to a lower floor');
  assert.ok(Tg.ai.pressDefend > 0.4, `so does the bot ahead (${Tg.ai.pressDefend.toFixed(2)})`);
  const [Rw] = sample(true);
  assert.ok(Rw.ai.pressChase < 1e-6, 'world traffic ahead is no pressure');
});

check('boost goes only where it buys more than the integrity is worth (a low-geared street car keeps its own on pavement)', () => {
  const floors = BENCH.map((id) => boostGainFloor(benchBuild(id).spec));
  for (let i = 1; i < floors.length; i++) assert.ok(floors[i] < floors[i - 1], `armoured, slower-wearing rigs boost on less gain: ${floors.map((f) => f.toFixed(3))}`);
  const { track } = makeFixtureTrack({ id: 'fx-boost-pave', halfWidth: 60, wallOffset: 74, paint: () => ({ surf: S.PAVEMENT, h: 20 }) });
  const boostWear = {};
  const cars = [STREET_CAR.id, ...BENCH];
  for (const id of cars) {
    const run = driveFixture(track, id, null, 25);
    boostWear[id] = run.damage.boost || 0;
  }
  for (const id of cars) {
    const { spec } = benchBuild(id);
    const pays = boostGainOn(spec, S.PAVEMENT, spec.liftFactor, 0) > boostGainFloor(spec);
    if (pays) assert.ok(boostWear[id] > 5, `${id} boosts on pavement, where it pays (${boostWear[id].toFixed(1)})`);
    else assert.ok(boostWear[id] < 1, `${id} keeps its integrity on pavement, where boost does not pay for it (${boostWear[id].toFixed(1)})`);
  }
  assert.ok(boostWear[STREET_CAR.id] < 1 && boostWear.ai_teal > 5, JSON.stringify(boostWear));
});

// ---------------------------------------------------------------------------
// Weather: the AI plans on the ground the racer step drives (driveSurfaceFor, getDriveHeightAt).
// ---------------------------------------------------------------------------

// A pool across the whole top straight (banks sloping to 10 wu deep, as a flood-filled pool sits
// in a basin), and a pit strip along the bottom straight's edge.
const POND_X0 = 450;
const POND_X1 = 550;
const POND = (px, py) => py < 450 && px > POND_X0 + 12 && px < POND_X1 - 12;
const pondFloor = (px) => 20 - 10 * clamp01(Math.min(px - POND_X0, POND_X1 - px) / 12);
const clamp01 = (v) => Math.max(0, Math.min(1, v));
const PIT = (px, py, lat) => py > 640 && px > 420 && px < 600 && lat > 18;
function pondTrack() {
  const { track } = makeFixtureTrack({
    id: 'fx-pond',
    paint: ({ px, py, lat }) => {
      if (py < 450 && px > POND_X0 && px < POND_X1) return { surf: S.PAVEMENT, h: pondFloor(px) };
      if (PIT(px, py, lat)) return { surf: S.PIT_STRIP, h: 20 };
      return { surf: S.PAVEMENT, h: 20 };
    },
  });
  // Fixtures have no scenery layer, so the pool's level is set the way Track's flood fill leaves it
  // (getSurfaceAt reads WATER wherever the level is over the ground).
  track.waterLevelMap = new Float32Array(track.width * track.height).fill(-1);
  for (let y = 0; y < track.height; y++) {
    for (let x = 0; x < track.width; x++) {
      if (y < 450 && x > POND_X0 && x < POND_X1 && track.getHeightAt(x + 0.5, y + 0.5) < 19.99) track.waterLevelMap[y * track.width + x] = 20;
    }
  }
  return track;
}
function stationWhere(corridor, test) {
  for (let i = 0; i < corridor.n; i++) {
    const st = corridor.station(i);
    if (st.valid && test(st)) return st;
  }
  return null;
}

check('snow freezes water: corridors and plans drive the ice at its surface, and a bot crosses it dry', () => {
  const track = pondTrack();
  track.setWeather('clear');
  const wet = guideCorridor(track, -1);
  const stW = stationWhere(wet, (st) => POND(st.x, st.y));
  assert.ok(stW, 'a station on the pool');
  const ndW = staticNode(track, stW, 0, 1);
  assert.equal(ndW.surf, S.WATER);
  assert.ok(ndW.water > 9, `open water is deep (${ndW.water})`);
  track.setWeather('snow');
  const ice = guideCorridor(track, -1);
  assert.notEqual(ice, wet, 'corridors are kept per weather (a Track is reused across races)');
  const stI = stationWhere(ice, (st) => POND(st.x, st.y));
  const ndI = staticNode(track, stI, 0, 1);
  assert.equal(ndI.raw, S.WATER);
  assert.equal(ndI.surf, S.ICE);
  assert.equal(ndI.water, 0, 'ice is not water to wade');
  assert.ok(Math.abs(ndI.z - 20) < 0.01 && Math.abs(stI.z - 20) < 0.01, `the plan rides the ice surface (${ndI.z}, ${stI.z})`);
  const { spec } = benchBuild('ai_magenta');
  assert.ok(!specNode(track, spec, stI, 0, 1, spec.liftFactor, 6.9).deep, 'no deep-water hazard on ice');
  let crossed = 0;
  let sunk = 0;
  const run = driveFixture(track, 'ai_magenta', (r) => {
    if (!POND(r.x, r.y) || r.airborne) return;
    crossed += 1;
    if (r.z < 19.5) sunk += 1;
  }, 40);
  assert.ok(run.finished, `finished the lap in snow (${run.time.toFixed(1)} s)`);
  assert.ok(crossed > 0 && sunk === 0, `drove over the ice, never into the pool (${crossed} ticks, ${sunk} low)`);
  track.setWeather('clear');
  assert.equal(guideCorridor(track, -1), wet, 'back in clear weather the clear corridor is used again');
});

check('a snowstorm plans on mud everywhere, but a pit strip stays a pit', () => {
  const track = pondTrack();
  track.setWeather('snowstorm');
  const c = guideCorridor(track, -1);
  const stP = stationWhere(c, (st) => !POND(st.x, st.y) && st.y < 360);
  const nd = staticNode(track, stP, 0, 1);
  assert.equal(nd.raw, S.PAVEMENT);
  assert.equal(nd.surf, S.MUD);
  assert.equal(stP.bands.length, 0, 'no pavement or groove band to follow in a snowstorm');
  const { spec } = benchBuild('ai_violet');
  const stPit = stationWhere(c, (st) => PIT(st.x + st.nx * 30, st.y + st.ny * 30, 30) || PIT(st.x - st.nx * 30, st.y - st.ny * 30, 30));
  assert.ok(stPit, 'a station beside the pit strip');
  const side = PIT(stPit.x + stPit.nx * 30, stPit.y + stPit.ny * 30, 30) ? 30 : -30;
  const pitNd = specNode(track, spec, stPit, side, 1, spec.liftFactor, 6);
  assert.equal(pitNd.base.raw, S.PIT_STRIP);
  assert.equal(pitNd.base.surf, S.MUD);
  assert.equal(nodeBoost(pitNd), pitNd.vHold, 'boost is still off on a snowed-over pit strip');
  const mudNd = specNode(track, spec, stP, 0, 1, spec.liftFactor, 6);
  track.setWeather('clear');
  const paveNd = specNode(track, spec, stationWhere(guideCorridor(track, -1), (st) => !POND(st.x, st.y) && st.y < 360), 0, 1, spec.liftFactor, 6);
  assert.ok(mudNd.vHold < paveNd.vHold * 0.9, `held speed is the mud's (${mudNd.vHold.toFixed(0)} vs ${paveNd.vHold.toFixed(0)} on clear pavement)`);
});

check('the decision trace stays read-only in a snowstorm', () => {
  const ticks = 60 * 20;
  const plain = raceHashes({ mapId: 'velocity-flats', seed: 5, ticks, weather: 'snowstorm' });
  const traced = raceHashes({ mapId: 'velocity-flats', seed: 5, ticks, weather: 'snowstorm', observer: () => {} });
  const first = plain.findIndex((h, i) => h !== traced[i]);
  assert.equal(first, -1, `hash differs from tick ${first + 1}`);
});

// ---------------------------------------------------------------------------
// Cup mastery: cornering techniques.
// ---------------------------------------------------------------------------

check('the transient model agrees with the racer step in grip, lift, trail, drift and boosted drift', () => {
  const builds = labBuilds(sim);
  const scripts = {
    grip: (t) => ({ throttle: 1, steer: t < 0.9 ? 1 : 0 }),
    lift: (t) => ({ throttle: t < 0.6 ? 0 : 1, steer: t < 0.6 ? 1 : 0.1 }),
    trail: (t) => (t < 0.5 ? { brake: 0.35, steer: 1 } : { throttle: 1, steer: 0.4 }),
    drift: (t) => (t < 0.8 ? { throttle: 1, steer: 1, drift: true } : { throttle: 1, steer: -0.3 }),
    driftBoost: (t) => (t < 0.5 ? { throttle: 1, steer: 1, drift: true, boost: true } : { throttle: 1, steer: 0 }),
  };
  const sum = {};
  for (const id of BENCH) {
    for (const surf of [S.PAVEMENT, S.DIRT_TRACK, S.DIRT, S.GRASS]) {
      const strip = makeStrip({ surface: surf });
      for (const v0 of [80, 130, 170]) {
        for (const [name, script] of Object.entries(scripts)) {
          const { racer: r } = spawnOnStrip(sim, builds[id], strip, { speed: v0, gear: v0 > 140 ? 4 : 3 });
          r.fourWdEngaged = routeDriveMode(r.spec, surf) === '4WD';
          for (let k = 0; k < 6; k++) stepOnStrip(sim, r, strip, neutralInput({ throttle: 0.6 }), k);
          const st = transientState(r);
          const g = groundProfile(r.spec, surf, activeDriveOf(r));
          const at = { x: r.x, y: r.y };
          // The model's wear is the technique's own (drift and boost); the ground's abrasion is not in it.
          let spent = 0;
          setDamageObserver((rr, cause, amount) => { if (rr === r && (cause === 'drift' || cause === 'boost')) spent += amount; });
          for (let k = 0; k < 90; k++) stepOnStrip(sim, r, strip, neutralInput(script(k / 60)), k + 6);
          setDamageObserver(null);
          for (let k = 0; k < 1.5 / TRANSIENT_DT; k++) stepTransient(st, script(k * TRANSIENT_DT), g, TRANSIENT_DT);
          const pos = Math.hypot(st.x - r.x, st.y - r.y) / Math.max(1, Math.hypot(r.x - at.x, r.y - at.y));
          const tag = `${id} ${surf} ${v0} ${name}`;
          assert.ok(pos < 0.08, `${tag}: position off by ${(pos * 100).toFixed(1)}% of the way driven`);
          assert.ok(Math.abs(st.speed / r.speed - 1) < 0.10, `${tag}: speed ${st.speed.toFixed(1)} vs ${r.speed.toFixed(1)}`);
          assert.ok(Math.abs(st.wear - spent) < 0.35, `${tag}: wear ${st.wear.toFixed(2)} vs ${spent.toFixed(2)}`);
          const e = (sum[name] ??= { n: 0, pos: 0 });
          e.n += 1;
          e.pos += pos;
        }
      }
    }
  }
  for (const [name, e] of Object.entries(sum)) assert.ok(e.pos / e.n < 0.025, `${name}: mean position error ${((e.pos / e.n) * 100).toFixed(2)}%`);
});

check('the transient model follows every tire tread, dry and in the rain', () => {
  const builds = labBuilds(sim);
  const scripts = {
    grip: (t) => ({ throttle: 1, steer: t < 0.9 ? 1 : 0 }),
    trail: (t) => (t < 0.5 ? { brake: 0.35, steer: 1 } : { throttle: 1, steer: 0.4 }),
    drift: (t) => (t < 0.8 ? { throttle: 1, steer: 1, drift: true } : { throttle: 1, steer: -0.3 }),
  };
  let worst = 0;
  let sum = 0;
  let n = 0;
  for (const [id, treads] of [['ai_magenta', ['tires_28', 'tires_28_rally', 'tires_28_mud', 'tires_28_crawler']], ['ai_emerald', ['tires_32', 'tires_32_street', 'tires_32_mud', 'tires_32_crawler']]]) {
    for (const partId of treads) {
      const build = { ...builds[id], parts: { ...builds[id].parts, tires: { ...builds[id].parts.tires, partId } } };
      for (const [surf, isRain] of [[S.PAVEMENT, false], [S.PAVEMENT, true], [S.DIRT, false], [S.DIRT_TRACK, false]]) {
        const strip = makeStrip({ surface: surf, isRain });
        for (const [name, script] of Object.entries(scripts)) {
          const { racer: r } = spawnOnStrip(sim, build, strip, { speed: 130, gear: 3 });
          r.fourWdEngaged = routeDriveMode(r.spec, surf) === '4WD';
          for (let k = 0; k < 6; k++) stepOnStrip(sim, r, strip, neutralInput({ throttle: 0.6 }), k);
          const st = transientState(r);
          const g = groundProfile(r.spec, surf, activeDriveOf(r), isRain);
          const at = { x: r.x, y: r.y };
          for (let k = 0; k < 90; k++) stepOnStrip(sim, r, strip, neutralInput(script(k / 60)), k + 6);
          for (let k = 0; k < 1.5 / TRANSIENT_DT; k++) stepTransient(st, script(k * TRANSIENT_DT), g, TRANSIENT_DT);
          const pos = Math.hypot(st.x - r.x, st.y - r.y) / Math.max(1, Math.hypot(r.x - at.x, r.y - at.y));
          assert.ok(pos < 0.08, `${id} ${partId} ${surf}${isRain ? ' wet' : ''} ${name}: position off by ${(pos * 100).toFixed(1)}%`);
          worst = Math.max(worst, pos);
          sum += pos;
          n += 1;
        }
      }
    }
  }
  assert.ok(sum / n < 0.025, `mean position error ${((sum / n) * 100).toFixed(2)}%`);
  console.log(`      worst ${(worst * 100).toFixed(1)}%, mean ${((sum / n) * 100).toFixed(1)}% of the way driven`);
});

check('cup mastery: Green has no techniques, Blue a few, Black the most; never by class or slot', () => {
  const at = (difficulty) => cupMastery({ difficulty });
  assert.equal(at(1.0).types, null);
  assert.equal(at(1.05), CUP_MASTERY.blue);
  assert.equal(at(1.10), CUP_MASTERY.black);
  assert.equal(cupMastery(null).types, null);
  assert.ok(CUP_MASTERY.blue.types.every((t) => CUP_MASTERY.black.types.includes(t)));
  assert.ok(CUP_MASTERY.black.types.length > CUP_MASTERY.blue.types.length && CUP_MASTERY.black.scales.length > CUP_MASTERY.blue.scales.length);
  assert.ok(CUP_MASTERY.black.chooseSec < CUP_MASTERY.blue.chooseSec && CUP_MASTERY.black.margin < CUP_MASTERY.blue.margin);
});

check('cup settings leave Green at the planner\'s constants; Blue and Black drive closer to the limit', () => {
  const green = skillMargins({ skill: 1.0, difficulty: 1.0 });
  const blue = skillMargins({ skill: 1.0, difficulty: 1.05 });
  const black = skillMargins({ skill: 1.0, difficulty: 1.10 });
  assert.equal(green.cornerUse, PLAN_CORNER_USE);
  assert.equal(green.brakeUse, PLAN_BRAKE_USE);
  for (const key of ['cornerUse', 'brakeUse']) {
    assert.ok(black[key] > blue[key] && blue[key] > green[key], `${key}: Black over Blue over Green`);
    assert.ok(skillMargins({ skill: 1.2, difficulty: 1.10 })[key] <= 1, `${key}: never past what the car can do`);
  }
  for (const key of ['corner', 'brake', 'line', 'reserve', 'exchange', 'maxDanger']) assert.equal(CUP_MASTERY.green[key], undefined, `Green has no ${key}`);
  assert.equal(CUP_MASTERY.green.wear ?? 1, 1);
});

check('a harder cup brakes for the turn into a branch before the plan shows it', () => {
  // Branch 1 of Diablo Bypass leaves the road at over two radians.
  const track = loadServerTrack('diablo-bypass', false, 'clear');
  const br = track.branches[1];
  const { build, spec } = benchBuild('ai_teal');
  const at = (back, speed) => {
    const t = (br.entryT - back / track.totalLength + 1) % 1;
    const p = br.entryPoint;
    const r = createRacer(spec, { x: p.x, y: p.y, heading: p.heading ?? 0, t }, false, 0, 20, spec.transmissionMode, { build, seed: 1 });
    initAIProfile(r, 0, 1.10, 1);
    r.trackT = t;
    r.speed = speed;
    r.ai.approachingBranchIdx = 1;
    return forkEntrySpeedNow(r, track, r.ai, S.PAVEMENT);
  };
  const near = at(90, 150);
  const far = at(260, 150);
  assert.ok(near < 150, `has to be braking close to the fork (${near.toFixed(0)})`);
  assert.ok(far > near, 'and may go faster further away');
  assert.equal(at(90, 20), Infinity, 'nothing to brake for when slow');
  const r = createRacer(spec, track.getStartGrid(1)[0], false, 0, 20, spec.transmissionMode, { build, seed: 1 });
  initAIProfile(r, 0, 1.10, 1);
  assert.equal(forkEntrySpeedNow(r, track, r.ai, S.PAVEMENT), Infinity, 'no branch, no limit');
});

check('Black drivers refuse the routes marked most dangerous', () => {
  const track = loadServerTrack('fang-switchbacks', false, 'clear');
  const i = track.branches.findIndex((b) => b.danger > CUP_MASTERY.black.maxDanger);
  assert.ok(i >= 0, 'Fang Switchbacks has such a branch');
  let vetoed = 0;
  for (const id of BENCH) {
    const { build, spec } = benchBuild(id);
    const r = createRacer(spec, track.getStartGrid(1)[0], false, 0, 20, spec.transmissionMode, { build, seed: 1 });
    initAIProfile(r, 0, 1.10, 1);
    const e = evaluateBranchDesirability(r, track, track.branches[i], null, 0);
    assert.equal(e.take, false, id);
    if (e.vetoes.includes('branch-too-dangerous')) vetoed += 1;
    initAIProfile(r, 0, 1.0, 1);
    assert.ok(!evaluateBranchDesirability(r, track, track.branches[i], null, 0).vetoes.includes('branch-too-dangerous'), `${id}: Green has no such rule`);
  }
  console.log(`     (${vetoed} of ${BENCH.length} would have taken it)`);
});

check('with climbSec the planner leaves a ditch by its gentle end, not up its side', () => {
  // One half of the first straight is a muddy ditch 14 deep with a steep side; it rises to
  // the road gently further on.
  const depth = (s) => 14 * Math.max(0, Math.min(1, (300 - s) / 140));
  const { track } = makeFixtureTrack({
    id: 'fx-ditch',
    paint: ({ s, lat, py }) => {
      if (py > 400 || s > 300) return { surf: S.PAVEMENT, h: 30 };
      const side = Math.max(0, Math.min(1, (lat - 6) / 12));
      return { surf: side > 0 ? S.MUD : S.PAVEMENT, h: 30 - depth(s) * side };
    },
  });
  const { build, spec } = benchBuild('ai_crimson');
  const st = guideCorridor(track, -1);
  const at = [...Array(st.n).keys()].map((k) => st.station(k)).find((q) => q.s >= 60);
  const x = at.x + at.nx * 26;
  const y = at.y + at.ny * 26;
  const heading = Math.atan2(-at.nx, at.ny);
  const fwd = Math.cos(heading) * Math.cos(at.heading ?? heading) + Math.sin(heading) * Math.sin(at.heading ?? heading) >= 0 ? heading : heading + Math.PI;
  const r = createRacer(spec, { x, y, heading: fwd, t: at.s / st.len }, false, 0, restingHeightAt(track, x, y, fwd), spec.transmissionMode, { build, seed: 1 });
  r.speed = 40; r.vx = Math.cos(fwd) * 40; r.vy = Math.sin(fwd) * 40;
  const steepest = (line) => {
    const plan = planLine(r, track, { chain: { guide: -1, s0: at.s, dir: 1, enter: -1 }, horizon: 300, line });
    let g = 0;
    let [px, py] = [x, y];
    for (let k = 0; k < plan.x.length; k++) {
      for (let j = 1; j <= 4; j++) {
        const a = (j - 1) / 4; const b = j / 4;
        const [dx, dy] = [plan.x[k] - px, plan.y[k] - py];
        const rise = track.getHeightAt(px + dx * b, py + dy * b) - track.getHeightAt(px + dx * a, py + dy * a);
        g = Math.max(g, rise / Math.max(1, Math.hypot(dx, dy) / 4));
      }
      [px, py] = [plan.x[k], plan.y[k]];
    }
    return g;
  };
  const plain = steepest(undefined);
  const careful = steepest(CUP_MASTERY.black.line);
  assert.ok(careful < plain * 0.75, `steepest pitch ${careful.toFixed(2)} vs ${plain.toFixed(2)} without`);
});

check('harder cups keep off the bank of a deep lake, and steer out when they slide onto it', () => {
  // A lake along one side of the first straight: the bank starts 22 wu out and falls to 6 deep.
  const { track } = makeFixtureTrack({
    id: 'fx-lake',
    paint: ({ py, lat }) => ({ surf: S.PAVEMENT, h: py < 400 && lat > 22 ? 20 - Math.min(14, (lat - 22) * 0.3) : 20 }),
  });
  track.waterLevelMap = new Float32Array(track.width * track.height).fill(-1);
  for (let y = 0; y < 450; y++) {
    for (let x = 0; x < track.width; x++) {
      const h = track.getHeightAt(x + 0.5, y + 0.5);
      if (h > 5 && h < 19.9) track.waterLevelMap[y * track.width + x] = 20;
    }
  }
  track.setWeather('clear');
  const corridor = guideCorridor(track, -1);
  const at = [...Array(corridor.n).keys()].map((k) => corridor.station(k)).find((q) => q.s >= 60);
  const { build, spec } = benchBuild('ai_silver');
  const beside = (lat, nose, speed, difficulty) => {
    const heading = Math.atan2(at.ty, at.tx);
    const x = at.x + at.nx * lat;
    const y = at.y + at.ny * lat;
    const r = createRacer(spec, { x, y, heading: heading + nose, t: at.s / corridor.len }, false, 0, restingHeightAt(track, x, y, heading), spec.transmissionMode, { build: structuredClone(build), baseSpec: VEHICLES[0], seed: 1 });
    r.surface = track.getSurfaceAt(x, y);
    initAIProfile(r, 2, difficulty, 1);
    r.startedRace = true;
    r.speed = speed;
    r.vx = Math.cos(heading) * speed;
    r.vy = Math.sin(heading) * speed;
    return r;
  };
  const near = beside(20, 0, 90, 1.10);
  const outermost = (line) => {
    const plan = planLine(near, track, { chain: { guide: -1, s0: at.s, dir: 1, enter: -1 }, horizon: 200, line, pit: { s0: at.s, s1: at.s + 160, lat: 21, weight: 0.01 } });
    return Math.max(...plan.lat.slice(3, 8));
  };
  const plain = outermost({ ...CUP_MASTERY.black.line, shoreSec: 0 });
  const careful = outermost(CUP_MASTERY.black.line);
  assert.ok(careful < plain - 4, `furthest out ${careful.toFixed(0)} vs ${plain.toFixed(0)} without`);

  // On the bank with the nose already turned in, but still going along it.
  const inward = Math.sign(at.tx * -at.ny - at.ty * -at.nx) * 0.35;
  for (const difficulty of [1.05, 1.10]) {
    const r = beside(28, inward, 90, difficulty);
    let wetBoost = 0;
    let wet = 0;
    for (let k = 1; k <= 180; k++) {
      stepWorld({ racers: [r], track, boulders: [], raceTime: k / 60, totalLaps: 1 }, (x) => {
        const input = computeAIInput(x, track, [x], null, 1 / 60, 1, []);
        if (x.surface === S.WATER) { wet += 1; if (input.boost) wetBoost += 1; }
        return input;
      }, { dt: 1 / 60, particles: [], collide: false });
      assert.ok(!r.exploded, `x${difficulty}: drowned after ${(k / 60).toFixed(1)} s`);
    }
    assert.ok(wet > 0, 'it was on the bank');
    assert.notEqual(r.surface, S.WATER, `x${difficulty}: and it left it`);
    console.log(`     (x${difficulty}: ${(wet / 60).toFixed(1)} s in the water, boosting ${(wetBoost / 60).toFixed(1)} s)`);
  }
});

/** A bench car with a cup's driver in it. */
function cupCar(id, difficulty, setup = null) {
  const { build, spec } = benchBuild(id);
  const track = hairpinTrack({ radius: 90 });
  const g = track.getStartGrid(1)[0];
  const r = createRacer(spec, g, false, 0, 20, spec.transmissionMode, { build: structuredClone(build), baseSpec: VEHICLES[0], seed: 3 });
  if (setup) setup(r);
  const plain = r.spec;
  initAIProfile(r, 0, difficulty, 1);
  return { r, plain };
}

check('cup help: Blue and Black bots only, the same for every class, never a player or traffic', () => {
  assert.equal(MANUAL_BOOST_WEAR_RATE, 17.85, 'manual boost drain is 70% of the former 25.5/s');
  assert.equal(DRIFT_WEAR_BASE_RATE, 6.3, 'drift wear base is 70% of the former 9.0/s');
  const { green, blue, black } = CUP_ASSIST;
  assert.deepEqual({ ...green }, { boost: 1, drift: 1, steer: 1 }, 'Green gets none');
  assert.deepEqual({ boost: blue.boost, drift: blue.drift }, { boost: 0.75, drift: 0.75 }, 'Blue pays 75% of boost and drift wear');
  assert.deepEqual({ boost: black.boost, drift: black.drift }, { boost: 0.5, drift: 0.5 }, 'Black pays 50% of boost and drift wear');
  assert.ok(black.boost < blue.boost && blue.boost < 1 && black.drift < blue.drift && blue.drift < 1, 'Black pays least');
  assert.ok(black.steer >= blue.steer && blue.steer >= 1 && black.steer <= 1.2, 'at most 20% more steering');
  for (const id of BENCH) {
    const g = cupCar(id, 1.0);
    assert.equal(g.r.spec, g.plain, `${id}: a Green bot drives the build's own spec`);
    for (const [difficulty, help] of [[1.05, blue], [1.10, black]]) {
      const { r, plain } = cupCar(id, difficulty);
      assert.equal(r.spec.boostWearMult, help.boost);
      assert.equal(r.spec.driftWearMult, help.drift);
      assert.ok(Math.abs(r.spec.handling / plain.handling - help.steer) < 1e-9);
      // Nothing else about the car changes.
      const same = Object.keys(plain).filter((k) => k !== 'handling').every((k) => r.spec[k] === plain[k]);
      assert.ok(same && !('boostWearMult' in plain), `${id}: only boost wear, drift wear and steering differ`);
      initAIProfile(r, 0, difficulty, 1);
      assert.ok(Math.abs(r.spec.handling / plain.handling - help.steer) < 1e-9, 'help never adds up');
    }
    for (const setup of [(r) => { r.isHuman = true; }, (r) => { r.isPlayer = true; }, (r) => { r.worldTraffic = true; }]) {
      const { r, plain } = cupCar(id, 1.10, setup);
      assert.equal(r.spec, plain, `${id}: no help for players or Cedar Valley traffic`);
    }
  }
  assert.equal(cupAssist({}, 1.10), black);
  assert.equal(applyBotAssist(null, {}), null);
});

check('cup help survives a broken part and its repair', () => {
  const help = CUP_ASSIST.black;
  for (const id of BENCH) {
    const { r } = cupCar(id, 1.10);
    const holds = (when) => {
      const plain = applyBotAssist(r.spec, null);
      assert.equal(r.spec.boostWearMult, help.boost, `${id} ${when}`);
      assert.equal(r.spec.driftWearMult, help.drift, `${id} ${when}`);
      assert.ok(Math.abs(r.spec.handling / plain.handling - help.steer) < 1e-9, `${id} ${when}`);
    };
    for (let k = 0; k < 4; k++) {
      const before = r.spec;
      r.integrity = -1;
      handleIntegrityDepleted(r, []);
      if (r.exploded) break;
      assert.notEqual(r.spec, before, `${id}: the break rebuilt the spec`);
      holds(`after break ${k + 1}`);
    }
    r.exploded = false;
    r.integrity = 100;
    if (repairImmobilizingPart(r)) holds('after a repair');
  }
});

check('a helped bot plans with the wear it really pays', () => {
  const strip = makeStrip({ surface: S.PAVEMENT });
  const builds = labBuilds(sim);
  for (const help of [CUP_ASSIST.green, CUP_ASSIST.blue, CUP_ASSIST.black]) {
    for (const id of BENCH) {
      const { racer: r } = spawnOnStrip(sim, builds[id], strip, { speed: 130, gear: 3 });
      r.spec = applyBotAssist(r.spec, { assistBoost: help.boost, assistDrift: help.drift, assistSteer: help.steer });
      for (let k = 0; k < 6; k++) stepOnStrip(sim, r, strip, neutralInput({ throttle: 0.6 }), k);
      const st = transientState(r);
      const g = groundProfile(r.spec, S.PAVEMENT, activeDriveOf(r));
      const at = { x: r.x, y: r.y };
      const spent = { drift: 0, boost: 0 };
      setDamageObserver((rr, cause, amount) => { if (rr === r && cause in spent) spent[cause] += amount; });
      const script = (t) => (t < 0.5 ? { throttle: 1, steer: 1, drift: true, boost: true } : { throttle: 1, steer: 0 });
      for (let k = 0; k < 90; k++) stepOnStrip(sim, r, strip, neutralInput(script(k / 60)), k + 6);
      setDamageObserver(null);
      for (let k = 0; k < 1.5 / TRANSIENT_DT; k++) stepTransient(st, script(k * TRANSIENT_DT), g, TRANSIENT_DT);
      const tag = `${id} boost x${help.boost}`;
      assert.ok(Math.abs(st.wear - spent.drift - spent.boost) < 0.35, `${tag}: wear ${st.wear.toFixed(2)} vs ${(spent.drift + spent.boost).toFixed(2)}`);
      const pos = Math.hypot(st.x - r.x, st.y - r.y) / Math.max(1, Math.hypot(r.x - at.x, r.y - at.y));
      assert.ok(pos < 0.08, `${tag}: position off by ${(pos * 100).toFixed(1)}%`);
      const rate = MANUAL_BOOST_WEAR_RATE * (1 - (r.spec.wearArmor || 0)) * help.boost;
      assert.ok(Math.abs(boostDrainRate(r.spec) - Math.max(1, rate)) < 1e-6, `${tag}: the boost policy uses the same rate`);
      assert.ok(Math.abs(spent.boost - rate * 0.5) < 0.3, `${tag}: the car pays ${spent.boost.toFixed(2)} for half a second`);
    }
  }
  assert.ok(Math.abs(computeDriftWearRate(1, 160, 0, 0.25) - 0.25 * computeDriftWearRate(1, 160, 0)) < 1e-9);
});

/** A course of straights joined by tight half circles on one surface. */
function hairpinTrack({ surf = S.PAVEMENT, radius = 62, halfWidth = 34, wallOffset = 44, half = 300, extra = null } = {}) {
  return makeFixtureTrack({
    id: `fx-hairpin-${surf}-${radius}`,
    controlPoints: stadiumPoints({ half, radius }),
    halfWidth,
    wallOffset,
    paint: (p) => (extra && extra(p)) || { surf, h: 20 },
  }).track;
}

/** A car on the main road `back` wu before the first bend of a hairpin course, at speed, with its plan. */
function atHairpin(track, id, { back = 110, speed = 130, quality = null, setup = null } = {}) {
  const { build, spec } = quality ? (() => {
    const b = instantiateTemplateBuild(getTemplateById(id), quality);
    return { build: b, spec: applyBuildToSpec(VEHICLES[0], computeBuildStats(b)) };
  })() : benchBuild(id);
  const bend = 512 + 300;
  const pts = track.spline;
  let p = pts[0];
  for (const q of pts) if (q.y < 512 && Math.cos(q.heading) > 0.9 && Math.abs(q.x - (bend - back)) < Math.abs(p.x - (bend - back)) + (p.y >= 512 ? 1e6 : 0)) p = q;
  const r = createRacer(spec, { x: p.x, y: p.y, heading: p.heading, t: p.t || 0 }, false, 0, restingHeightAt(track, p.x, p.y, p.heading), spec.transmissionMode, { build, seed: 1 });
  r.startedRace = true;
  r.speed = speed;
  r.vx = Math.cos(p.heading) * speed;
  r.vy = Math.sin(p.heading) * speed;
  r.surface = track.getSurfaceAt(p.x, p.y);
  r.gear = 3;
  initAIProfile(r, 0, 1.1, 1);
  if (setup) setup(r);
  const pos = guidePosition(track, -1, r.x, r.y, {});
  const plan = planLine(r, track, { chain: { guide: -1, s0: pos.s, dir: 1, enter: -1 }, horizon: 420 });
  assert.ok(plan, 'a plan into the hairpin');
  const loc = locateOnPlan(plan, r, r.x, r.y);
  return { r, plan, loc, origin: { x: r.x, y: r.y } };
}

const ALL_TYPES = CUP_MASTERY.black.types;
const chooseAt = (track, h, opts = {}) => chooseManeuver(h.r, track, h.plan, h.loc, {
  types: ALL_TYPES, scales: CUP_MASTERY.black.scales, boulders: [], racers: [h.r], brakeUse: PLAN_BRAKE_USE,
  wearSec: 0.01, floor: 30, boostFloor: 30, climb: 0.8, commit: 0, current: null, ...opts,
});

/** Drive one technique through the plan in the real racer step; time to the gate, speed there. */
function driveTechnique(track, h, type, scale, gate) {
  const { r, plan, origin } = h;
  const path = maneuverPath(track, r.spec, r, plan, h.loc);
  const manV = planEnvelope(path, scaledEnvelope(path, r.spec, scale, PLAN_BRAKE_USE, r.spec.handlingFactor ?? 1), plan);
  const m = { type, sliding: 0 };
  const end = pathAt(path, gate);
  const world = { racers: [r], track, boulders: [], totalLaps: 9, raceTime: 0 };
  let slid = 0;
  for (let k = 0; k < 60 * 6; k++) {
    if ((r.x - end.x) * end.tx + (r.y - end.y) * end.ty >= 0 && Math.hypot(r.x - end.x, r.y - end.y) < 40) {
      return { t: k * DT, v: r.speed, wear: 100 - r.integrity, slid: slid * DT };
    }
    const loc = locateOnPlan(plan, origin, r.x, r.y);
    const aB = Math.max(10, PLAN_BRAKE_USE * estimateBrakingDecel(r.spec, r.speed, { surface: driveSurfaceFor(track, r.surface), handlingFactor: r.spec.handlingFactor ?? 1, isRain: Boolean(track.isRain) }));
    const c = driveManeuver(r, track, plan, manV, loc, m, aB, {});
    if (!c) return null;
    if (c.drift) slid += 1;
    const wantFour = r.spec.drivetrainMode === 'SELECT_4WD' && maneuverDrive(r.spec, r.surface, '') === '4WD';
    stepWorld(world, (rr) => withManualShifts(rr, neutralInput({ throttle: c.throttle, brake: c.brake, steer: c.steer, drift: c.drift, boost: c.boost, toggle4wd: r.spec.drivetrainMode === 'SELECT_4WD' && wantFour !== r.fourWdEngaged })));
    if (r.surface === S.WALL || r.surface === S.OUT_OF_BOUNDS) return null;
  }
  return null;
}

function pathAt(path, s) {
  let k = 0;
  while (k < path.N - 2 && path.s[k + 1] < s) k++;
  const l = path.s[k + 1] - path.s[k] || 1;
  const tx = (path.x[k + 1] - path.x[k]) / l;
  const ty = (path.y[k + 1] - path.y[k]) / l;
  return { x: path.x[k] + tx * (s - path.s[k]), y: path.y[k] + ty * (s - path.s[k]), tx, ty };
}

/** Best candidate of one technique, its prediction and what the real step makes of it and of grip. */
function techniqueTrial(make, type) {
  const h = make();
  const choice = chooseAt(h.track, h, { types: ['grip', type === 'driftBoost' ? 'drift' : type, type] });
  if (!choice) return null;
  const best = choice.cands.filter((c) => c.type === type && c.res.ok).sort((a, b) => a.score - b.score)[0];
  if (!best) return null;
  const real = driveTechnique(h.track, h, type, best.scale, choice.gate);
  const g = make();
  const grip = driveTechnique(g.track, g, 'grip', 1, choice.gate);
  return { best, real, grip, gate: choice.gate };
}

check('each technique beats plain grip in the real physics on a corner that suits it, as predicted', () => {
  const report = [];
  for (const [type, id, surf] of [
    ['drift', 'ai_magenta', S.PAVEMENT],
    ['drift', 'ai_emerald', S.DIRT],
    ['driftBoost', 'ai_magenta', S.PAVEMENT],
    ['trail', 'ai_magenta', S.PAVEMENT],
    ['lift', FWD_CAR.id, S.PAVEMENT],
  ]) {
    let bestGain = -Infinity;
    let note = '';
    for (const radius of [62, 90, 120]) {
      const track = hairpinTrack({ surf, radius });
      for (const speed of [110, 140, 170]) {
        const t = techniqueTrial(() => ({ track, ...atHairpin(track, id, { speed, back: 90 }) }), type);
        if (!t || !t.real || !t.grip) continue;
        // Time saved to the gate, and the speed carried out of it over the next second or so.
        const gain = t.grip.t - t.real.t + ((t.real.v - t.grip.v) * 1.1) / Math.max(t.real.v, t.grip.v);
        assert.ok(Math.abs(t.real.t - t.best.res.t) < 0.15, `${id} ${type} r${radius} v${speed}: gate at ${t.real.t.toFixed(2)} s, predicted ${t.best.res.t.toFixed(2)}`);
        if (gain > bestGain) { bestGain = gain; note = `r${radius} v${speed} ×${t.best.scale}`; }
      }
    }
    assert.ok(bestGain > 0.03, `${id} ${type}: best real gain ${bestGain.toFixed(3)} s ${note}`);
    report.push(`${type} ${id.split('_').slice(1).join(' ')} ${bestGain.toFixed(2)}s`);
  }
  console.log(`      ${report.join(', ')}`);
});

check('unsafe techniques are refused: wall, water, boulder, parked car, broken parts, spent integrity', () => {
  const open = hairpinTrack({ radius: 90 });
  const id = 'ai_magenta';
  const base = atHairpin(open, id, { speed: 150, back: 90 });
  const free = chooseAt(open, base);
  const slides = (c) => c.cands.filter((x) => (x.type === 'drift' || x.type === 'driftBoost') && x.res.ok);
  assert.ok(slides(free).length > 0, 'a slide is on offer in the open hairpin');
  // A boulder and a parked car on the way the chosen technique would go.
  const way = [];
  const withTrail = chooseAt(open, base, { trail: true });
  way.push(withTrail.trail[Math.floor(withTrail.trail.length * 0.6)]);
  const rock = { x: way[0].x, y: way[0].y, vx: 0, vy: 0, radius: 8, hit: false };
  const hit = chooseAt(open, base, { boulders: [rock] });
  assert.ok(hit.cands.some((c) => c.res.why === 'obstacle'), 'a boulder on the way refuses candidates');
  assert.ok(!hit.best || hit.best.res.ok);
  const parked = { id: 'P', x: way[0].x, y: way[0].y, z: base.r.z, speed: 0, finished: false, exploded: false };
  assert.ok(chooseAt(open, base, { racers: [base.r, parked] }).cands.some((c) => c.res.why === 'obstacle'), 'so does a parked car');
  // Broken handbrake or steering, and integrity at the floor: no slide at all.
  for (const flag of ['rearBrakesBroken', 'steeringBroken', 'tiresBroken']) {
    assert.equal(techniqueAvailable('drift', { [flag]: true }, 'RWD', 100, 30), false, flag);
  }
  assert.equal(techniqueAvailable('trail', { frontBrakesBroken: true }, 'RWD', 100, 30), false);
  assert.equal(techniqueAvailable('lift', {}, 'RWD', 100, 30), false, 'lift-off turn-in is a front-drive trait');
  const worn = atHairpin(open, id, { speed: 150, back: 90, setup: (r) => { r.integrity = 25; } });
  assert.equal(chooseAt(open, worn, {}).cands.filter((c) => c.type === 'drift' || c.type === 'driftBoost').length, 0, 'no slide under the floor');
  const low = atHairpin(open, id, { speed: 150, back: 90, setup: (r) => { r.integrity = 60; } });
  assert.equal(chooseAt(open, low, { boostFloor: 70 }).cands.filter((c) => c.type === 'driftBoost').length, 0, 'no boosted slide under the boost floor');
  // Water or a wall painted along the planned way after planning: whatever runs into it is refused.
  for (const surf of [S.WATER, S.WALL]) {
    const blocked = { ...open, getSurfaceAt: (x, y) => (Math.hypot(x - way[0].x, y - way[0].y) < 14 ? surf : open.getSurfaceAt(x, y)) };
    Object.setPrototypeOf(blocked, Object.getPrototypeOf(open));
    const c = chooseAt(blocked, base);
    assert.ok(c.cands.some((x) => x.res.why === 'wall or water'), `${surf} refuses candidates`);
  }
});

check('no technique carries more speed over a crest than its safe lift-off speed', () => {
  const track = hairpinTrack({ radius: 90 });
  const h = atHairpin(track, 'ai_magenta', { speed: 150, back: 90 });
  const free = chooseAt(track, h);
  const fast = free.cands.filter((c) => c.scale > 1 && c.res.ok);
  assert.ok(fast.length > 0, 'faster entries are on offer without a crest');
  const crest = chooseAt(track, h, { crest: { dist: 40, safe: 60 } });
  assert.ok(crest.cands.filter((c) => c.scale > 1).every((c) => !c.res.ok), 'none over a crest that is safe at 60');
  assert.ok(crest.cands.some((c) => c.res.why === 'crest'), 'refused for the crest');
});

check('on wet, muddy and frozen ground the technique chosen drives as predicted and never loses to grip', () => {
  let slides = 0;
  let all = 0;
  for (const [weather, surf] of [['rain', S.PAVEMENT], ['rain', S.DIRT], ['snow', S.PAVEMENT], ['snowstorm', S.DIRT]]) {
    const track = hairpinTrack({ surf, radius: 90 });
    track.setWeather(weather);
    for (const id of BENCH_HIGH) {
      for (const speed of [90, 120, 150]) {
        const note = `${weather} ${surf} ${id} v${speed}`;
        const h = atHairpin(track, id, { speed, back: 90 });
        const choice = chooseAt(track, h);
        // As in ai.js updateManeuver: nothing is started on a line even grip driving cannot follow.
        if (!choice || !choice.best || !choice.grip.res.ok || (choice.best.type === 'grip' && choice.best.scale === 1)) continue;
        const real = driveTechnique(track, h, choice.best.type, choice.best.scale, choice.gate);
        const grip = driveTechnique(track, atHairpin(track, id, { speed, back: 90 }), 'grip', 1, choice.gate);
        assert.ok(real, `${note}: ${choice.best.type} reaches the gate off the walls`);
        assert.ok(Math.abs(real.t - choice.best.res.t) < 0.2, `${note}: ${choice.best.type} gate at ${real.t.toFixed(2)} s, predicted ${choice.best.res.t.toFixed(2)}`);
        assert.ok(!grip || real.t < grip.t + 0.05, `${note}: ${choice.best.type} ${real.t.toFixed(2)} s vs grip ${grip && grip.t.toFixed(2)}`);
        all += 1;
        if (choice.best.type !== 'trail') slides += 1;
      }
    }
  }
  assert.ok(all >= 10 && slides > 0, `${all} techniques chosen in bad weather, ${slides} of them slides`);
  console.log(`      ${all} chosen, ${slides} slides`);
});

check('no manual boost is spent while a boost pad is already boosting the car (Blue and Black)', () => {
  const track = hairpinTrack({ surf: S.DIRT, radius: 90 });
  const boosted = (pad) => {
    let n = 0;
    setAIDecisionObserver((racer, kind, d) => { if (kind === 'controls' && d.boost) n += 1; });
    try {
      driveFixture(track, 'ai_teal', (r) => { if (pad) r.boostTimer = 0.5; }, 12, 1.1);
    } finally {
      setAIDecisionObserver(null);
    }
    return n;
  };
  assert.ok(boosted(false) > 0, 'this truck boosts here without a pad');
  assert.ok(boosted(true) <= 1, 'and not while a pad is boosting it');
});

check('techniques are judged in the drive Selectable 4WD is really in on each surface', () => {
  const { spec } = benchBuild('ai_emerald');
  assert.equal(spec.drivetrainMode, 'SELECT_4WD');
  for (const surf of [S.DIRT, S.PAVEMENT, S.MUD]) assert.equal(maneuverDrive(spec, surf, 'x'), routeDriveMode(spec, surf));
  assert.equal(maneuverDrive(spec, S.DIRT, 'x'), '4WD');
  assert.equal(maneuverDrive(benchBuild('ai_violet').spec, S.DIRT, 'AWD'), 'AWD');
});

check('Blue and Black drivers are quicker than Green round hairpins, use the techniques and hit nothing', () => {
  for (const surf of [S.PAVEMENT, S.DIRT]) {
    // Six bends added up: on a single one-lap course, where a boost burst happens to fall can be
    // worth more than the technique.
    const tracks = [62, 75, 90, 105, 120, 140].map((radius) => hairpinTrack({ surf, radius }));
    for (const id of BENCH_HIGH) {
      const run = (difficulty) => {
        const used = new Set();
        let time = 0;
        for (const track of tracks) {
          const res = driveFixture(track, id, (r) => { if (r.ai.manType) used.add(r.ai.manType); }, 60, difficulty);
          assert.ok(res.finished, `${id} ${surf} ${difficulty}: finished`);
          assert.equal(res.outside, 0, `${id} ${surf} ${difficulty}: never on a wall`);
          assert.ok(!res.damage.wall, `${id} ${surf} ${difficulty}: no wall damage`);
          time += res.time;
        }
        return { time, used };
      };
      const green = run(1.0);
      const blue = run(1.05);
      const black = run(1.10);
      assert.equal(green.used.size, 0, 'Green never starts a technique');
      assert.ok(blue.used.size > 0 && black.used.size > 0, `${id} ${surf}: techniques used`);
      assert.ok(blue.time < green.time, `${id} ${surf}: Blue ${blue.time.toFixed(2)} vs Green ${green.time.toFixed(2)}`);
      assert.ok(black.time < green.time, `${id} ${surf}: Black ${black.time.toFixed(2)} vs Green ${green.time.toFixed(2)}`);
    }
  }
});

check('Cedar Valley traffic never drives a technique, whatever its difficulty', () => {
  const track = hairpinTrack({ radius: 90 });
  const run = driveFixture(track, 'ai_magenta', (r) => { r.worldTraffic = true; assert.equal(r.ai.manType, ''); }, 12, 1.1);
  assert.ok(run.time > 5);
});

check('a Black cup race is deterministic and its decision trace read-only', () => {
  const opts = { mapId: 'serpent-gorge', seed: 5, ticks: 60 * 25, difficulty: 1.1 };
  const plain = raceHashes(opts);
  let chosen = 0;
  const traced = raceHashes({ ...opts, observer: (racer, kind, d) => { if (kind === 'maneuver' && d.type !== 'grip') chosen += 1; } });
  const first = plain.findIndex((h, i) => h !== traced[i]);
  assert.equal(first, -1, `hash differs from tick ${first + 1}`);
  assert.ok(chosen > 0, 'techniques were chosen in it');
});

check('a shortcut that skips a lap checkpoint is never taken', () => {
  // A paved cut across a stadium: it leaves at a third of the lap and comes back near 85%, so the
  // second checkpoint (0.48-0.72) is never seen. No race map has such a branch (test-branch-laps.mjs).
  const { track } = makeFixtureTrack({
    id: 'lap-void',
    branch: { points: [{ x: 905, y: 450 }, { x: 700, y: 455 }, { x: 400, y: 455 }, { x: 115, y: 540 }], halfWidth: 26, wallOffset: 40, surface: 'PAVEMENT' },
    paint: () => ({ surf: S.PAVEMENT, h: 20 }),
  });
  const cut = track.branches[0];
  assert.ok(cut.entryT > 0.22 && cut.entryT < 0.45 && cut.exitT > 0.74, `the cut spans the checkpoint (${cut.entryT.toFixed(2)} to ${cut.exitT.toFixed(2)})`);
  assert.equal(branchVoidsLap(track, 0), true);
  const { build, spec } = benchBuild('ai_teal');
  const g = track.getStartGrid(1)[0];
  const r = createRacer(spec, g, false, 0, restingHeightAt(track, g.x, g.y, g.heading), spec.transmissionMode, { build, seed: 1 });
  initAIProfile(r, 0, 1.0, 1);
  const e = evaluateBranchDesirability(r, track, track.branches[0], null, 0);
  assert.equal(e.take, false);
  assert.equal(e.reason, 'branch would void the lap');
  assert.ok(e.vetoes.includes('branch-voids-lap'), 'it is the faster way: only the checkpoint rule stops it');
  const flats = loadServerTrack('velocity-flats', false, 'clear');
  flats.branches.forEach((_, i) => assert.equal(branchVoidsLap(flats, i), false));
});

console.log(`\nai behaviour: ${passed} checks passed`);
