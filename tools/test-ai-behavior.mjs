// AI behaviour suite: deterministic checks of how bots drive, on real maps and the shared simulation.
//
//   node tools/test-ai-behavior.mjs
//
// Phase 0: the decision trace (public/src/ai/trace.js) is read-only. A race stepped with an
// observer installed ends every tick in the same simulation hash as the same race without one, and
// the trace really reports route, line and controls decisions.
//
// Phase 1: corridor racing lines (public/src/ai/corridor.js, ai/line-planner.js) on in-memory
// fixture courses (tools/ai-lab/fixtures.mjs): a snaking groove is followed, also across gaps and on
// a branch; a wide bend is cut at the apex; a pillar and a raised block are driven round; and the
// yaw model the planner and steering use agrees with the racer step.

import assert from 'node:assert/strict';
import { loadServerTrack } from '../server/track-loader.mjs';
import { buildRaceDescriptor, createRaceSimulation, stepRaceSimulation, normalizeRaceInput, hashSimulationState } from '../public/src/race-sim.js';
import { initAIProfile, computeAIInput } from '../public/src/ai.js';
import { setAIDecisionObserver, setAITraceTick } from '../public/src/ai/trace.js';
import { getTemplateById, instantiateTemplateBuild } from '../public/src/vehicle-templates.js';
import { SURFACE_TYPES as S } from '../public/src/track-data.js';
import { applyBuildToSpec, VEHICLES } from '../public/src/config.js';
import { computeBuildStats } from '../public/src/parts-data.js';
import { createRacer, restingHeightAt } from '../public/src/physics.js';
import { stepWorld } from '../public/src/sim/world-step.js';
import { setDamageObserver } from '../public/src/sim/damage-model.js';
import { fullLockYawRate, routeDriveMode } from '../public/src/sim/route-model.js';
import { guidePosition } from '../public/src/ai/corridor.js';
import { planLine, walkChain } from '../public/src/ai/line-planner.js';
import { makeFixtureTrack, grooveLat, moundHeight } from './ai-lab/fixtures.mjs';
import { loadSim, labBuilds, makeStrip, spawnOnStrip, stepOnStrip, withManualShifts } from './physics-lab/lib.mjs';

const DT = 1 / 60;
let passed = 0;
const check = (name, fn) => {
  fn();
  passed += 1;
  console.log(`  ok  ${name}`);
};

/** A tournament race with AI opponents and the AI also driving P1 through the human input path. */
function raceHashes({ mapId, seed, ticks, observer = null }) {
  const track = loadServerTrack(mapId, false);
  const build = instantiateTemplateBuild(getTemplateById('benchmark_street_car'));
  const descriptor = buildRaceDescriptor({ mode: 'TOURNAMENT', mapId, includeAI: true, seed, p1Build: build });
  const state = createRaceSimulation(descriptor, track);
  assert.ok(state.ok, state.error);
  initAIProfile(state.p1, 0, 1.0, seed);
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

const BENCH = ['benchmark_street_car', 'benchmark_rally_compact', 'benchmark_trail_suv', 'benchmark_lifted_truck'];
const specs = new Map();
function benchBuild(id) {
  if (!specs.has(id)) {
    const build = instantiateTemplateBuild(getTemplateById(id));
    specs.set(id, { build, spec: applyBuildToSpec(VEHICLES[0], computeBuildStats(build)) });
  }
  return specs.get(id);
}

/** One AI car alone for a lap of a fixture; `onTick(racer)` watches. Damage is totalled by cause. */
function driveFixture(track, id, onTick = null, maxSec = 60) {
  const { build, spec } = benchBuild(id);
  const g = track.getStartGrid(1)[0];
  const r = createRacer(spec, g, false, 0, restingHeightAt(track, g.x, g.y, g.heading), spec.transmissionMode, { build, seed: 1 });
  r.startedRace = true;
  initAIProfile(r, 0, 1.0, 1);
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
  const run = grooveShare(grooveTrack(), 'benchmark_street_car');
  assert.ok(run.finished, 'lap finished');
  assert.equal(run.outside, 0, 'never on a wall or out of bounds');
  // Driving straight across scores ~0.28 (|14 sin| < 6 for 28% of the wave). Phase 3's chronological
  // boost budget spends nearly everything on this one-lap course (the flag is close), so the car
  // boosts through the last waves and runs ~1 wu outside the 12 wu band in the section's final bend
  // (0.80; 0.9 before, without that boost, and 0.2 s slower).
  assert.ok(run.share >= 0.75, `groove share ${run.share.toFixed(2)} >= 0.75`);
});

check('the groove line holds across gaps in the groove', () => {
  const run = grooveShare(grooveTrack({ gaps: true }), 'benchmark_street_car');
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
  const { build, spec } = benchBuild('benchmark_street_car');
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

console.log(`\nai behaviour: ${passed} checks passed`);
