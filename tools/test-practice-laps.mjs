import assert from 'node:assert/strict';
import { FIXED_DT, buildRaceDescriptor, createRaceSimulation, makeNeutralInput } from '../public/src/race-sim.js';
import { MAPS } from '../public/src/track-data.js';
import { stepRacerPhysics } from '../public/src/physics.js';
import { makeStarterBuild } from '../server/player-service.mjs';
import { loadServerTrack } from '../server/track-loader.mjs';

const mapDef = MAPS[0];
const track = loadServerTrack(mapDef, false);
const build = makeStarterBuild();

function createSim(mode, totalLaps) {
  const descriptor = buildRaceDescriptor({
    mode,
    mapId: mapDef.id,
    totalLaps,
    includeAI: false,
    seed: 1,
    p1Build: build,
  });
  const sim = createRaceSimulation(descriptor, track, { allowIncomplete: mode === 'PRACTICE' });
  assert.equal(sim.ok, true);
  return sim;
}

function crossFinishLine(sim) {
  const racer = sim.p1;
  racer.startedRace = true;
  racer.trackT = 0.9;
  racer.sectorPassed = 3;
  racer.lapStartTime = 0;
  track.findClosestSpline = () => ({
    index: racer.splineIdx,
    t: 0.05,
    point: { tx: 1, ty: 0 },
  });

  stepRacerPhysics(racer, makeNeutralInput(), track, FIXED_DT, 10, [], sim.totalLaps, sim.countLaps);
}

const practice = createSim('PRACTICE', Infinity);
assert.equal(practice.totalLaps, Infinity);
assert.equal(practice.countLaps, false);
crossFinishLine(practice);
assert.equal(practice.p1.lap, 1);
assert.equal(practice.p1.finished, false);
assert.equal(practice.p1.bestLapTime, 10);

const timeTrial = createSim('TIME_TRIAL', 3);
assert.equal(timeTrial.totalLaps, 3);
assert.equal(timeTrial.countLaps, true);
crossFinishLine(timeTrial);
assert.equal(timeTrial.p1.lap, 2);

console.log('Practice lap behavior passed.');
