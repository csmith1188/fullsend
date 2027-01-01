import assert from 'node:assert/strict';
import {
  daylightFactor,
  seasonalMinuteShift,
  canStartTournament,
  isBusinessOpen,
  assertCareerAction,
  makeDefaultCareer,
  recordLedger,
  sanitizeCareer,
} from '../public/src/career-calendar.js';
import {
  canLoad,
  loadCargo,
  tradeUpPreview,
  chassisCargoSpace,
  cargoWeightForBuild,
  computeBuildStatsWithCargo,
  partContainerKey,
  unloadCargo,
  listContainers,
  getRacePool,
  pitStopParts,
  stowInRacePool,
  isPitGirlTowLocked,
  PIT_GIRL_TOW_KEY,
} from '../public/src/cargo.js';
import { listDriveableLeaveBuilds, listUnloadableLeaveBuilds, makeMinivanBuild, createWorldSimulation, findInnSpawn, INN_LEAVE_HEADING } from '../public/src/world-drive.js';
import { readFileSync } from 'node:fs';
import { loadServerTrack } from '../server/track-loader.mjs';
import { stepRaceSimulation, hashSimulationState } from '../public/src/race-sim.js';
import { setAIDecisionObserver, setAITraceTick } from '../public/src/ai/trace.js';
import { WORLD_SPEED_CAP_MPH, isInTimeStop, findPoiAt } from '../public/src/world-pois.js';
import { SPEED_SCALE } from '../public/src/config.js';
import { computeBuildStats, PARTS_CATALOG } from '../public/src/parts-data.js';
import {
  TRAILER_HITCH_OFFSET,
  TRAILER_MAX_ANGLE,
  trailerFollowDistance,
  trailerCameraExtra,
  syncTrailerPose,
  constrainReverseForTrailer,
  hitchWorldPos,
} from '../public/src/physics.js';

const june = { month: 6, day: 1, yearOffset: 0, hour: 5, minute: 0 };
assert.equal(seasonalMinuteShift(june), 0);
assert.ok(Math.abs(daylightFactor(june) - 0.5) < 0.02, 'June 1 5:00 is halfway through dawn');
assert.equal(daylightFactor({ ...june, hour: 12 }), 1);
assert.equal(daylightFactor({ ...june, hour: 22 }), 0);

const dec = { month: 12, day: 1, yearOffset: 0, hour: 4, minute: 0 };
assert.ok(seasonalMinuteShift(dec) > 180, 'Dec 1 shift is the seasonal peak');
const after = { month: 12, day: 2, yearOffset: 0, hour: 4, minute: 0 };
assert.equal(seasonalMinuteShift(after), seasonalMinuteShift(dec) - 1);

// Cedar Valley shops: open 6AM up to (not including) 8PM; online shopping has no hours.
const atClock = (hour, minute) => ({ ...makeDefaultCareer(), hour, minute });
assert.equal(isBusinessOpen(atClock(6, 0)), true);
assert.equal(isBusinessOpen(atClock(19, 59)), true);
assert.equal(isBusinessOpen(atClock(20, 0)), false);
assert.equal(isBusinessOpen(atClock(0, 30)), false);
assert.equal(assertCareerAction(atClock(19, 59), 'localShop').ok, true);
assert.equal(assertCareerAction(atClock(20, 0), 'localShop').code, 'CAREER_BUSINESS_CLOSED');
assert.equal(assertCareerAction(atClock(23, 0), 'shop').ok, true);

const satNoon = { ...makeDefaultCareer(), hour: 12, minute: 0 };
satNoon.day = 7;
assert.equal(canStartTournament(satNoon), true);
satNoon.minute = 1;
assert.equal(canStartTournament(satNoon), false);

assert.equal(makeDefaultCareer().innHome, false, 'a new career has not moved home to the Inn yet');
assert.equal(sanitizeCareer({ month: 6, day: 3 }).innHome, true, 'older saves already past the first day wake at the Inn');
assert.equal(sanitizeCareer(makeDefaultCareer()).innHome, false, 'a fresh save keeps the opening garage stay');
const innPoi = findPoiAt(1861, 1516);
assert.ok(innPoi && innPoi.id === 'inn' && innPoi.kind === 'inn', 'the Inn POI sits at 1861, 1516');
const innSpawn = findInnSpawn();
assert.equal(innSpawn.x, 1861);
assert.equal(innSpawn.y, 1516);
assert.equal(innSpawn.heading, INN_LEAVE_HEADING, 'leaving the Inn faces west');

assert.equal(chassisCargoSpace('cars'), 1);
assert.equal(chassisCargoSpace('truck'), 4);

const trailer = {
  uid: 'trail',
  partId: 'opt_trailer_medium',
  quality: 'STANDARD',
  broken: false,
};
const chassis = {
  id: 'race',
  name: 'HAULER',
  chassisId: 'truck',
  chassisQuality: 'STANDARD',
  parts: {},
};
const tow = {
  id: 'tow',
  name: 'TOW RIG',
  chassisId: 'truck',
  chassisQuality: 'STANDARD',
  parts: {
    options: [trailer],
  },
};
const spare = {
  uid: 'spare_tire',
  partId: 'tires_28',
  quality: 'STANDARD',
  broken: false,
  stowedIn: null,
};
const state = {
  builds: [chassis, tow],
  inventory: [spare],
  activeBuildIdx: 1,
};
const loaded = canLoad(state, 'p:trail', { kind: 'chassis', buildId: 'race' });
assert.equal(loaded.ok, true, loaded.error || 'medium trailer should haul a chassis');
assert.equal(loadCargo(state, 'p:trail', { kind: 'chassis', buildId: 'race' }).ok, true);
assert.equal(chassis.stowedIn, 'p:trail');
assert.equal(canLoad(state, 'b:race', { kind: 'chassis', buildId: 'race' }).ok, false);

assert.equal(loadCargo(state, 'b:tow', { kind: 'part', uid: 'spare_tire' }).ok, true);
const spareLbs = PARTS_CATALOG.tires_28.weight;
const hauledLbs = computeBuildStats(chassis).totalWeight;
const cargoLbs = cargoWeightForBuild(state, tow);
assert.equal(cargoLbs, spareLbs + hauledLbs, 'tow cargo includes bed part + hauled chassis');
const withCargo = computeBuildStatsWithCargo(tow, state);
const bareTow = computeBuildStats(tow);
assert.equal(withCargo.cargoWeight, cargoLbs);
assert.equal(withCargo.totalWeight, bareTow.totalWeight + cargoLbs);
assert.ok(partContainerKey(trailer.uid) === 'p:trail');

// Pit Girl Tow: always present, locked 4PM-8PM.
const towState = {
  builds: [],
  inventory: [{ uid: 'tw1', partId: 'tires_28', quality: 'STANDARD', broken: false }],
  activeBuildIdx: 0,
  career: { ...makeDefaultCareer(), hour: 15, minute: 0 },
};
const towC = listContainers(towState).find((c) => c.key === PIT_GIRL_TOW_KEY);
assert.ok(towC && towC.capacity === 8 && towC.kind === 'tow', 'Pit Girl Tow always exists with 8 cargo');
assert.equal(loadCargo(towState, PIT_GIRL_TOW_KEY, { kind: 'part', uid: 'tw1' }).ok, true);
towState.career.hour = 17;
assert.equal(isPitGirlTowLocked(towState.career), true);
assert.equal(unloadCargo(towState, PIT_GIRL_TOW_KEY, { kind: 'part', uid: 'tw1' }).ok, false, 'Tow locked at 5PM');
towState.career.hour = 16;
assert.equal(isPitGirlTowLocked(towState.career), true, '4:00PM is locked');
towState.career.hour = 20;
assert.equal(unloadCargo(towState, PIT_GIRL_TOW_KEY, { kind: 'part', uid: 'tw1' }).ok, true, 'Tow unlocked at 8PM');

// Race pool: driven car + bed + trailer (+ tow at tournaments).
const towChassis = { id: 'towcar', name: 'T', chassisId: 'truck', chassisQuality: 'STANDARD', parts: {}, stowedIn: PIT_GIRL_TOW_KEY };
state.builds.push(towChassis);
const poolNoTow = getRacePool(state, { homeBuildId: 'tow' });
assert.deepEqual([...poolNoTow.buildIds].sort(), ['race', 'tow']);
assert.deepEqual(poolNoTow.containerKeys, ['b:tow', 'p:trail']);
const poolTow = getRacePool(state, { homeBuildId: 'tow', includeTow: true });
assert.ok(poolTow.buildIds.has('towcar') && poolTow.containerKeys.includes(PIT_GIRL_TOW_KEY));
assert.equal(getRacePool(state, { homeBuildId: null, includeTow: true }).buildIds.size, 1, 'Minivan: tow only');
// Split screen: P2's car parked at the POI adds its own bed/trailer.
const p2Home = { id: 'p2home', name: 'P2', chassisId: 'truck', chassisQuality: 'STANDARD', parts: {} };
state.builds.push(p2Home);
const pool2 = getRacePool(state, { homeBuildIds: ['tow', 'p2home'] });
assert.ok(pool2.buildIds.has('p2home') && pool2.buildIds.has('race') && pool2.buildIds.has('tow'));
assert.ok(pool2.containerKeys.includes('b:p2home') && pool2.containerKeys.includes('p:trail'));

// Pit stop: only parts in the pool's containers, and a removed part always finds a place in it.
const pitState = {
  builds: [{ id: 'sw', name: 'SW', chassisId: 'truck', chassisQuality: 'STANDARD', parts: {} }],
  inventory: [
    { uid: 'bed', partId: 'tires_28', quality: 'STANDARD', broken: false, stowedIn: 'b:sw' },
    { uid: 'tow', partId: 'tires_28', quality: 'HIGH', broken: true, stowedIn: PIT_GIRL_TOW_KEY },
    { uid: 'home', partId: 'tires_28', quality: 'HIGH', broken: false },
  ],
};
const pitPool = getRacePool(pitState, { homeBuildId: 'sw', includeTow: true });
const bench = pitStopParts(pitState, pitPool);
assert.deepEqual(bench.map((p) => p.uid), ['bed', 'tow']);
assert.ok(bench.every((p) => !p.stowedIn), 'Race inventory reads as loose parts');
assert.equal(pitState.inventory[0].stowedIn, 'b:sw', 'The save keeps its cargo places');
for (let i = 0; i < 20; i++) {
  const part = { uid: `r${i}`, partId: 'tires_28', quality: 'LOW', broken: true };
  stowInRacePool(pitState, part, pitPool);
  pitState.inventory.push(part);
}
assert.equal(pitState.inventory.filter((p) => p.stowedIn === 'b:sw').length, 4, 'The bed fills first and never overflows');
assert.ok(pitState.inventory.slice(3).every((p) => pitPool.containerKeys.includes(p.stowedIn)));

const preview = tradeUpPreview([
  { quality: 'LOW' },
  { quality: 'HIGH' },
  { quality: 'STANDARD' },
]);
assert.equal(preview.quality, 'STANDARD');
const high = tradeUpPreview([
  { quality: 'HIGH' },
  { quality: 'HIGH' },
  { quality: 'HIGH' },
]);
assert.equal(high.kind, 'chassis');

const career = makeDefaultCareer();
recordLedger(career, { kind: 'spent', amount: 40, label: 'BOLT' });
assert.equal(career.ledger.spent, 40);
assert.equal(career.ledger.receipts.length, 1);

assert.equal(TRAILER_HITCH_OFFSET, 5.2);
const towRacer = {
  x: 100,
  y: 50,
  heading: 0,
  vx: 40,
  vy: 0,
  trailerLength: 3,
  groundZ: 0,
  exploded: false,
};
syncTrailerPose(towRacer, null, 0, 0);
assert.equal(trailerFollowDistance(towRacer), 8.2);
const hitch = hitchWorldPos(towRacer);
assert.ok(Math.abs(hitch.x - (towRacer.x - TRAILER_HITCH_OFFSET)) < 1e-6, 'hitch is behind rear bumper');
assert.ok(Math.abs(towRacer.trailerX - (hitch.x - 3)) < 1e-6, 'axle one bed-length behind hitch');
const camExtra = trailerCameraExtra(towRacer);
assert.ok(camExtra >= 6 && camExtra <= 8, `mild camera extra ${camExtra}`);

// Reverse: stick folds trailer opposite input (trailerAngle += -steer).
towRacer.vx = -30;
towRacer.vy = 0;
towRacer.trailerAngle = 0;
towRacer.trailerVehicleYawDelta = 0;
syncTrailerPose(towRacer, null, 1 / 60, 1);
assert.ok(towRacer.trailerAngle < 0, 'steer +1 folds trailer opposite (negative angle)');

// Vehicle yaw toward the trailer reduces relative fold (auto-align).
const folded = -0.6;
towRacer.trailerAngle = folded;
towRacer.trailerVehicleYawDelta = folded * 0.25;
towRacer.heading += towRacer.trailerVehicleYawDelta;
syncTrailerPose(towRacer, null, 1 / 60, 0);
assert.ok(towRacer.trailerAngle > folded, 'auto vehicle yaw toward trailer unfolds relative angle');

towRacer.trailerAngle = 0;
towRacer.heading = 0;
for (let i = 0; i < 100; i++) {
  towRacer.trailerVehicleYawDelta = 0;
  syncTrailerPose(towRacer, null, 1 / 60, 1);
}
assert.ok(Math.abs(towRacer.trailerAngle) <= TRAILER_MAX_ANGLE + 1e-6, 'fold clamped to 90°');
assert.ok(Math.abs(Math.abs(towRacer.trailerAngle) - TRAILER_MAX_ANGLE) < 0.05, 'held steer reaches jackknife');

const beforeVx = -25;
towRacer.vx = beforeVx;
towRacer.vy = 0;
towRacer.speed = 25;
constrainReverseForTrailer(towRacer);
const alongTrailer = towRacer.vx * Math.cos(towRacer.trailerHeading) + towRacer.vy * Math.sin(towRacer.trailerHeading);
const perp = Math.abs(towRacer.vx * Math.sin(towRacer.trailerHeading) - towRacer.vy * Math.cos(towRacer.trailerHeading));
assert.ok(perp < 0.05, 'jackknife reverse is constrained to trailer axis');
assert.ok(Math.abs(alongTrailer) > 0.1 || Math.abs(towRacer.vx) < Math.abs(beforeVx), 'reverse velocity remapped at lock');

// Forward pull unfolds toward straight.
towRacer.vx = 40;
towRacer.vy = 0;
for (let i = 0; i < 120; i++) {
  towRacer.x += towRacer.vx * (1 / 60);
  syncTrailerPose(towRacer, null, 1 / 60, 0);
}
assert.ok(Math.abs(towRacer.trailerAngle) < 0.35, 'forward travel unfolds trailer');

// Mom's minivan: refused while a driveable car is loaded in a container the Dock can unload.
{
  const isReady = (b) => computeBuildStats(b).isRaceReady;
  const car = { ...makeMinivanBuild(), id: 'only', isMinivan: false, stowedIn: PIT_GIRL_TOW_KEY };
  const at = (hour, build = car) => ({ builds: [build], inventory: [], career: atClock(hour, 0) });
  assert.equal(isReady(car), true);
  assert.equal(listDriveableLeaveBuilds([car], isReady).length, 0, 'loaded car is not in the leave list');
  assert.deepEqual(listUnloadableLeaveBuilds(at(12), isReady), [car], 'loaded driveable car blocks the minivan');
  assert.equal(listUnloadableLeaveBuilds(at(17), isReady).length, 0, 'car in the locked tow does not block');
  assert.equal(listUnloadableLeaveBuilds(at(12, { ...car, parts: {} }), isReady).length, 0, 'loaded bare chassis does not block');
  assert.equal(listUnloadableLeaveBuilds(at(12, { ...car, stowedIn: null }), isReady).length, 0, 'unloaded car is not cargo');
}

// Cedar Valley traffic (AI default context): the world bots drive, never go for anyone, hold their
// lane and the speed cap outside town, and the decision trace does not change the simulation.
{
  const data = JSON.parse(readFileSync(new URL('../custom-maps/master/track-data.json', import.meta.url), 'utf8'));
  const assets = Object.fromEntries(Object.entries(data.assets).map(([k, f]) => [k, `../custom-maps/master/${f}`]));
  const track = loadServerTrack({ ...data, id: 'master', isCustom: true, assets }, false);
  {
    const sim = createWorldSimulation({
      track,
      p1Build: makeMinivanBuild(),
      seed: 7,
      spawn: findInnSpawn(),
    });
    assert.ok(sim.ok, sim.error);
    assert.equal(sim.p1.x, 1861);
    assert.equal(sim.p1.y, 1516);
    assert.ok(Math.abs(sim.p1.heading - Math.PI) < 1e-9, 'Inn spawn heading is west');
  }
  const TICKS = 60 * 30;
  const drive = (observer) => {
    const sim = createWorldSimulation({ track, p1Build: makeMinivanBuild(), seed: 4242 });
    assert.ok(sim.ok, sim.error);
    const hashes = [];
    setAIDecisionObserver(observer);
    try {
      for (let t = 0; t < TICKS; t++) {
        setAITraceTick(t);
        stepRaceSimulation(sim, { p1Input: null, isRacing: true });
        hashes.push(hashSimulationState(sim));
        if (observer) observer.tick?.(sim);
      }
    } finally {
      setAIDecisionObserver(null);
    }
    return { sim, hashes };
  };
  const seen = { traffic: 0, ramCommits: 0, ramTargets: 0, overCap: 0, lockedTicks: 0, moved: 0, laneLow: Infinity };
  const startPos = new Map();
  const observer = (racer, kind, d) => {
    if (!racer.worldTraffic) return;
    if (kind === 'traffic') {
      seen.traffic += 1;
      seen.ramCommits += d.events.filter((e) => e.mode === 'ram').length;
    }
  };
  observer.tick = (sim) => {
    for (const r of sim.racers) {
      if (!r.worldTraffic) continue;
      if (!startPos.has(r)) startPos.set(r, { x: r.x, y: r.y });
      if (r.ai.ramTarget) seen.ramTargets += 1;
      if (!r.worldInTown) {
        seen.lockedTicks += 1;
        // Distance from the centre line toward the car's own side of the road (negative: across it).
        seen.laneLow = Math.min(seen.laneLow, track.findClosestSpline(r.x, r.y).lateral * Math.sign(r.worldLane));
        // The cap lifts the throttle at the cap, so a car may roll a little over it, never far.
        if (r.speed > WORLD_SPEED_CAP_MPH * SPEED_SCALE * 1.15) seen.overCap += 1;
      }
    }
  };
  const traced = drive(observer);
  for (const r of traced.sim.racers) {
    if (r.worldTraffic && Math.hypot(r.x - startPos.get(r).x, r.y - startPos.get(r).y) > 100) seen.moved += 1;
  }
  assert.ok(seen.moved >= 4, `world traffic drives (${seen.moved} cars moved)`);
  assert.equal(seen.ramCommits, 0, 'world traffic never goes for anyone');
  assert.equal(seen.ramTargets, 0, 'and never holds a ram target');
  assert.ok(seen.lockedTicks > 0, 'some traffic is outside town');
  assert.equal(seen.overCap, 0, 'traffic outside town keeps to the speed cap');
  assert.ok(seen.laneLow > 0, `traffic never crosses the centre line, bends included (closest ${seen.laneLow.toFixed(1)} wu)`);
  for (const r of traced.sim.racers) {
    if (r.worldTraffic) assert.equal(isInTimeStop(r.x, r.y), false, 'default traffic stays on the main road when Notoriety is 0');
  }
  const plain = drive(null);
  const first = plain.hashes.findIndex((h, i) => h !== traced.hashes[i]);
  assert.equal(first, -1, `traced and untraced Cedar Valley differ from tick ${first + 1}`);
}

console.log('open world checks passed');
