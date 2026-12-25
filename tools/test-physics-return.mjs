// Headless smoke for the physics-return branch: template spec, one racer step, AI input.
import assert from 'node:assert/strict';
import { VEHICLES, applyBuildToSpec } from '../public/src/config.js';
import { computeBuildStats, checkPartInstall, PARTS_CATALOG, getAdjustedEffects } from '../public/src/parts-data.js';
import { createRacer, stepRacerPhysics } from '../public/src/physics.js';
import { aiChassisRole, computeAIInput, evaluateBranchDesirability, initAIProfile } from '../public/src/ai.js';
import { MAPS, SURFACE_TYPES } from '../public/src/track-data.js';
import { instantiateTemplateBuild, getTemplatesByGroup } from '../public/src/vehicle-templates.js';
import { loadServerTrack } from '../server/track-loader.mjs';
import { stepWorld } from '../public/src/sim/world-step.js';
import { makeStarterBuild } from '../server/player-service.mjs';

function specForTemplate(id) {
  const tpl = getTemplatesByGroup('benchmark').find((t) => t.id === id);
  const build = instantiateTemplateBuild(tpl);
  return applyBuildToSpec(VEHICLES[0], computeBuildStats(build));
}

function fakeTrack() {
  return {
    width: 512,
    height: 512,
    isRain: false,
    iceActive: false,
    snowStorm: false,
    getSurfaceAt: () => SURFACE_TYPES.PAVEMENT,
    getHeightAt: () => 10,
    getSlopeAlong: () => 0,
    getWaterLevelAt: () => -1,
    getNearestSpline: () => ({ idx: 0, t: 0, dist: 0, point: { x: 40, y: 40 } }),
    findClosestSpline: () => ({ idx: 0, t: 0, dist: 0, point: { x: 40, y: 40, tx: 1, ty: 0 } }),
    findClosestRoadCenter: () => ({ idx: 0, t: 0, dist: 0, point: { x: 40, y: 40 } }),
    sampleAtT: () => ({ x: 40, y: 40, tx: 1, ty: 0, nx: 0, ny: 1, halfWidth: 40 }),
    spline: [{ x: 40, y: 40, tx: 1, ty: 0, nx: 0, ny: 1, halfWidth: 40 }],
    branches: [],
    jumps: [],
    structures: [],
    collidableScenery: [],
    pitStrips: [],
    boostPads: [],
    totalLength: 3000,
    mapDef: { laps: 3, trackHalfWidth: 40, controlPoints: [] },
  };
}

const starter = makeStarterBuild();
const starterStats = computeBuildStats(starter);
assert.equal(starterStats.isRaceReady, true, 'starter Explorer is race ready');
assert.ok(starterStats.totalWeight <= starterStats.maxWeight, 'starter is within weight');

const car = specForTemplate('benchmark_street_car');
const truck = specForTemplate('benchmark_lifted_truck');
assert.ok(car.topSpeed > 80, 'car topSpeed');
assert.ok(truck.topSpeed > 80, 'truck topSpeed');
assert.ok(car.handlingFactor > truck.handlingFactor, 'car handles better than truck');
assert.ok(truck.tractionFactor > car.tractionFactor, 'truck has more traction than car');
assert.ok(truck.weightFactor > car.weightFactor, 'truck is heavier');
assert.equal(aiChassisRole(car), 'street', 'car is a street bot');
assert.equal(aiChassisRole(truck), 'heavy', 'truck is a heavy bot');

const low = getAdjustedEffects({ power: 8, handling: -2 }, 'LOW');
const std = getAdjustedEffects({ power: 8, handling: -2 }, 'STANDARD');
const high = getAdjustedEffects({ power: 8, handling: -2 }, 'HIGH');
assert.equal(low.power, 4);
assert.equal(std.power, 6);
assert.equal(high.power, 8);
assert.equal(low.handling, -2);
assert.equal(high.handling, -2);

const fatCar = instantiateTemplateBuild(getTemplatesByGroup('benchmark').find((t) => t.id === 'benchmark_street_car'));
fatCar.parts.options = [
  { partId: 'opt_armor', quality: 'LOW', broken: false },
  { partId: 'opt_roll_cage', quality: 'LOW', broken: false },
  { partId: 'opt_sliders', quality: 'LOW', broken: false },
  { partId: 'opt_long_arms', quality: 'LOW', broken: false },
];
const overweight = checkPartInstall(PARTS_CATALOG.opt_lockers, fatCar, 'LOW');
assert.equal(overweight.ok, false, 'car should refuse a part that exceeds capacity');
assert.equal(overweight.code, 'OVERWEIGHT');

const track = fakeTrack();
const racer = createRacer(car, { x: 40, y: 40, heading: 0 }, true, 0, 10, car.transmissionMode, {
  build: instantiateTemplateBuild(getTemplatesByGroup('benchmark').find((t) => t.id === 'benchmark_street_car')),
  seed: 1,
});
for (let i = 0; i < 30; i++) {
  stepRacerPhysics(racer, { throttle: 1, brake: 0, steer: 0, drift: false, boost: false }, track, 1 / 60, i / 60, null, 3, false);
}
assert.ok(racer.speed > 1, `car accelerated, speed=${racer.speed}`);
assert.equal(racer.exploded, false);

const parked = createRacer(car, { x: 40, y: 40, heading: 0 }, true, 0, 10, car.transmissionMode, {
  build: instantiateTemplateBuild(getTemplatesByGroup('benchmark').find((t) => t.id === 'benchmark_street_car')),
  seed: 3,
});
const heading0 = parked.heading;
for (let i = 0; i < 20; i++) {
  stepRacerPhysics(parked, { throttle: 0, brake: 0, steer: 1, drift: false, boost: false }, track, 1 / 60, i / 60, null, 3, false);
}
assert.ok(Math.abs(parked.heading - heading0) < 0.02, `stopped car turned in place, dHeading=${parked.heading - heading0}`);

const dirtTrack = fakeTrack();
dirtTrack.getSurfaceAt = () => SURFACE_TYPES.DIRT;
const dirtCar = createRacer(car, { x: 40, y: 40, heading: 0 }, true, 0, 10, car.transmissionMode, {
  build: instantiateTemplateBuild(getTemplatesByGroup('benchmark').find((t) => t.id === 'benchmark_street_car')),
  seed: 4,
});
dirtCar.speed = 80;
dirtCar.vx = 80;
for (let i = 0; i < 8; i++) {
  stepRacerPhysics(dirtCar, { throttle: 1, brake: 0, steer: 0, drift: false, boost: false }, dirtTrack, 1 / 60, i / 60, null, 3, false);
}
assert.ok(dirtCar.surfacePace > 0.7, `dirt pace should ease in, pace=${dirtCar.surfacePace}`);
for (let i = 0; i < 50; i++) {
  stepRacerPhysics(dirtCar, { throttle: 1, brake: 0, steer: 0, drift: false, boost: false }, dirtTrack, 1 / 60, i / 60, null, 3, false);
}
assert.ok(dirtCar.surfacePace < 0.62, `low-lift dirt should settle slow, pace=${dirtCar.surfacePace}`);

const ai = createRacer(truck, { x: 48, y: 40, heading: 0 }, false, 1, 10, truck.transmissionMode, {
  build: instantiateTemplateBuild(getTemplatesByGroup('benchmark').find((t) => t.id === 'benchmark_lifted_truck')),
  seed: 2,
});
initAIProfile(ai, 1);
const input = computeAIInput(ai, track, [racer, ai], racer, 1 / 60);
assert.ok(input && typeof input.throttle === 'number', 'AI produced input');

const mapDef = MAPS.find((m) => m.id === 'canyon-rally') || MAPS[0];
const liveTrack = loadServerTrack(mapDef, false);
const grid = liveTrack.getStartGrid(2);
const carBot = createRacer(car, grid[0], false, 1, liveTrack.getHeightAt(grid[0].x, grid[0].y), car.transmissionMode, {
  build: instantiateTemplateBuild(getTemplatesByGroup('benchmark').find((t) => t.id === 'benchmark_street_car')),
  seed: 11,
});
const truckBot = createRacer(truck, grid[1], false, 2, liveTrack.getHeightAt(grid[1].x, grid[1].y), truck.transmissionMode, {
  build: instantiateTemplateBuild(getTemplatesByGroup('benchmark').find((t) => t.id === 'benchmark_lifted_truck')),
  seed: 12,
});
initAIProfile(carBot, 1, 1.0, 11);
initAIProfile(truckBot, 2, 1.0, 12);
carBot.startedRace = true;
truckBot.startedRace = true;
const world = { racers: [carBot, truckBot], track: liveTrack, boulders: [], raceTime: 0, totalLaps: 3 };
for (let i = 0; i < 180; i++) {
  world.raceTime = i / 60;
  stepWorld(world, (r) => computeAIInput(r, liveTrack, world.racers, carBot, 1 / 60, 3, world.boulders), { dt: 1 / 60 });
}
assert.equal(carBot.exploded, false, 'car bot exploded on Canyon Rally');
assert.equal(truckBot.exploded, false, 'truck bot exploded on Canyon Rally');
assert.ok(carBot.speed > 8, `car bot stalled, speed=${carBot.speed}`);
assert.ok(truckBot.speed > 8, `truck bot stalled, speed=${truckBot.speed}`);

const shortcut = loadServerTrack(MAPS.find((m) => m.id === 'shortcut-circuit'), false);
const dirtBranch = shortcut.branches.find((b) => (b.terrainMix ?? 0) >= 0.85) || shortcut.branches[0];
const trackBranch = shortcut.branches.find((b) => (b.terrainMix ?? 1) < 0.85) || shortcut.branches[shortcut.branches.length - 1];
const carChoice = evaluateBranchDesirability(carBot, shortcut, dirtBranch);
const truckChoice = evaluateBranchDesirability(truckBot, shortcut, dirtBranch);
assert.equal(carChoice.take, false, 'car should skip the rocky dirt shortcut');
assert.equal(truckChoice.take, true, 'truck should take the rocky dirt shortcut');
const carTrack = evaluateBranchDesirability(carBot, shortcut, trackBranch);
assert.equal(carTrack.take, true, 'car should take the Dirt Track branch');

const baja = loadServerTrack(MAPS.find((m) => m.id === 'baja-bypass'), false);
const suv = specForTemplate('benchmark_trail_suv');
const suvBot = createRacer(suv, baja.getStartGrid(1)[0], false, 3, baja.getHeightAt(baja.getStartGrid(1)[0].x, baja.getStartGrid(1)[0].y), suv.transmissionMode, {
  build: instantiateTemplateBuild(getTemplatesByGroup('benchmark').find((t) => t.id === 'benchmark_trail_suv')),
  seed: 13,
});
const bajaCar = createRacer(car, baja.getStartGrid(1)[0], false, 4, 10, car.transmissionMode, {
  build: instantiateTemplateBuild(getTemplatesByGroup('benchmark').find((t) => t.id === 'benchmark_street_car')),
  seed: 14,
});
const bajaTruck = createRacer(truck, baja.getStartGrid(1)[0], false, 5, 10, truck.transmissionMode, {
  build: instantiateTemplateBuild(getTemplatesByGroup('benchmark').find((t) => t.id === 'benchmark_lifted_truck')),
  seed: 15,
});
for (const integ of [100, 24]) {
  bajaCar.integrity = integ;
  suvBot.integrity = integ;
  bajaTruck.integrity = integ;
  assert.equal(evaluateBranchDesirability(bajaCar, baja, baja.branches[0]).take, true, `car should take Baja pavement at ${integ}`);
  assert.equal(evaluateBranchDesirability(suvBot, baja, baja.branches[0]).take, false, `SUV should stay on Baja dirt at ${integ}`);
  assert.equal(evaluateBranchDesirability(bajaTruck, baja, baja.branches[0]).take, false, `truck should stay on Baja dirt at ${integ}`);
}

console.log('physics-return smoke ok', {
  carSpeed: Number(racer.speed.toFixed(2)),
  carTop: Number(car.topSpeed.toFixed(1)),
  truckTop: Number(truck.topSpeed.toFixed(1)),
  carBotSpeed: Number(carBot.speed.toFixed(1)),
  truckBotSpeed: Number(truckBot.speed.toFixed(1)),
  carIntegrity: Number(carBot.integrity.toFixed(1)),
  truckIntegrity: Number(truckBot.integrity.toFixed(1)),
});
