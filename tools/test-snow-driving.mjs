// Snow ice and snow-storm mud driving.
//
//   node tools/test-snow-driving.mjs
//
// Ice is drivable, sits on the water plane, skips the fishing DNF, and grips less than mud.
// A snow storm drives pavement as mud while getSurfaceAt still reports pavement.

import assert from 'node:assert/strict';
import { loadServerTrack } from '../server/track-loader.mjs';
import { driveSurfaceFor } from '../public/src/track.js';
import { MATERIALS } from '../public/src/sim/materials.js';
import { SURFACE_TYPES, SURFACE_COLORS } from '../public/src/track-data.js';
import { tintTrackMapForWeather } from '../public/src/weather-look.js';
import { createRacer, stepRacerPhysics, restingHeightAt } from '../public/src/physics.js';
import { VEHICLES, applyBuildToSpec } from '../public/src/config.js';
import { computeBuildStats } from '../public/src/parts-data.js';
import { labBuilds } from './physics-lab/lib.mjs';
import { loadSim } from './physics-lab/lib.mjs';

assert.ok(MATERIALS.ICE.grip < MATERIALS.MUD.grip);
assert.equal(MATERIALS.ICE.grip, 0.38);
assert.ok(MATERIALS.ICE.c0 < MATERIALS.PAVEMENT.c0);

const grass = SURFACE_COLORS.GRASS;
const pave = SURFACE_COLORS.PAVEMENT;
const wall = SURFACE_COLORS.WALL;
const dirt = SURFACE_COLORS.DIRT;
const dirtTrack = SURFACE_COLORS.DIRT_TRACK;
const pit = SURFACE_COLORS.PIT_STRIP;
const mud = SURFACE_COLORS.MUD;
const offroad = SURFACE_COLORS.OFFROAD;
const oob = SURFACE_COLORS.OUT_OF_BOUNDS;
const snowPixels = [grass, pave, wall, dirt, dirtTrack, pit, mud, offroad, oob];
const snowVisual = [
  grass,
  pave,
  wall,
  dirt,
  dirtTrack,
  pit,
  mud,
  offroad,
  [70, 140, 50],
];
function packPixels(colors) {
  const data = [];
  for (const c of colors) data.push(c[0], c[1], c[2], 255);
  return Uint8ClampedArray.from(data);
}
const snowMap = { width: snowPixels.length, height: 1, data: packPixels(snowVisual) };
const snowSurf = { width: snowPixels.length, height: 1, data: packPixels(snowPixels) };
const tintedSnow = tintTrackMapForWeather(snowMap, snowSurf, 'snow');
assert.ok(tintedSnow.data[0] > 230 && tintedSnow.data[1] > 230 && tintedSnow.data[2] > 230, 'snow grass is nearly white');
assert.deepEqual(
  [...tintedSnow.data.slice(4, 7)],
  pave,
  'snow pavement stays pavement',
);
assert.deepEqual([...tintedSnow.data.slice(8, 11)], wall, 'snow walls stay walls');
assert.deepEqual([...tintedSnow.data.slice(12, 15)], dirt, 'snow dirt stays dirt');
assert.deepEqual([...tintedSnow.data.slice(16, 19)], dirtTrack, 'snow dirt track stays dirt track');
assert.deepEqual([...tintedSnow.data.slice(20, 23)], pit, 'snow pit strip stays pit strip');
assert.ok(tintedSnow.data[24] > 200 && tintedSnow.data[25] > 200 && tintedSnow.data[26] > 200, 'snow mud is washed white');
assert.deepEqual([...tintedSnow.data.slice(28, 31)], offroad, 'snow offroad stays offroad');
assert.ok(tintedSnow.data[32] > 200 && tintedSnow.data[33] > 200 && tintedSnow.data[34] > 200, 'snow out-of-bounds grass is nearly white');

const mudOverlay = { width: snowPixels.length, height: 1, data: new Uint8ClampedArray(snowPixels.length * 4) };
mudOverlay.data[1 * 4 + 3] = 255;
const tintedOverlay = tintTrackMapForWeather(snowMap, snowSurf, 'snow', mudOverlay);
assert.ok(tintedOverlay.data[4] > 230 && tintedOverlay.data[5] > 230 && tintedOverlay.data[6] > 230, 'snow mud overlay on pavement is snow');
assert.deepEqual([...tintedSnow.data.slice(4, 7)], pave, 'snow pavement without the overlay stays pavement');

const tintedStorm = tintTrackMapForWeather(snowMap, snowSurf, 'snowstorm');
assert.ok(tintedStorm.data[4] > 230 && tintedStorm.data[5] > 230 && tintedStorm.data[6] > 230, 'snow storm pavement is bright snow');
assert.deepEqual([...tintedStorm.data.slice(8, 11)], wall, 'snow storm walls stay walls');
assert.ok(tintedStorm.data[12] > 230 && tintedStorm.data[13] > 230, 'snow storm dirt is bright snow');
assert.ok(tintedStorm.data[20] > 230 && tintedStorm.data[21] > 230, 'snow storm pit strip is bright snow');
assert.ok(tintedStorm.data[28] > 230 && tintedStorm.data[29] > 230, 'snow storm offroad is bright snow');

const track = loadServerTrack('canyon-rally', false, 'snow');
assert.equal(track.iceActive, true);
assert.equal(track.isRain, false, 'snow is not wet pavement');
assert.ok(track.mudData, 'snow loads the mud overlay');
const rainTrack = loadServerTrack('canyon-rally', true, 'rain');
assert.equal(rainTrack.isRain, true);
assert.ok(rainTrack.mudData, 'rain still loads the mud overlay');
const dryTrack = loadServerTrack('canyon-rally', false, 'clear');
assert.equal(dryTrack.mudData, null, 'clear weather leaves the mud overlay off');

let overlayX = -1;
let overlayY = -1;
for (let y = 0; y < track.height && overlayX < 0; y += 2) {
  for (let x = 0; x < track.width && overlayX < 0; x += 2) {
    const idx = (y * track.width + x) * 4;
    if (track.mudData[idx + 3] <= 128) continue;
    if (dryTrack.getSurfaceAt(x + 0.5, y + 0.5) === SURFACE_TYPES.PAVEMENT) {
      overlayX = x + 0.5;
      overlayY = y + 0.5;
    }
  }
}
assert.ok(overlayX >= 0, 'canyon-rally snow overlay covers some pavement');
assert.equal(track.getSurfaceAt(overlayX, overlayY), SURFACE_TYPES.MUD);
assert.equal(dryTrack.getSurfaceAt(overlayX, overlayY), SURFACE_TYPES.PAVEMENT);

let iceX = -1;
let iceY = -1;
let paveX = -1;
let paveY = -1;
for (let y = 0; y < track.height && (iceX < 0 || paveX < 0); y += 2) {
  for (let x = 0; x < track.width && (iceX < 0 || paveX < 0); x += 2) {
    const surf = track.getSurfaceAt(x + 0.5, y + 0.5);
    if (iceX < 0 && surf === SURFACE_TYPES.WATER) {
      iceX = x + 0.5;
      iceY = y + 0.5;
    }
    const idx = (y * track.width + x) * 4;
    const onOverlay = track.mudData && track.mudData[idx + 3] > 128;
    if (paveX < 0 && surf === SURFACE_TYPES.PAVEMENT && !onOverlay) {
      paveX = x + 0.5;
      paveY = y + 0.5;
    }
  }
}
assert.ok(iceX >= 0, 'canyon-rally has a water pool');
assert.ok(paveX >= 0, 'canyon-rally has pavement');
assert.equal(track.getSurfaceAt(iceX, iceY), SURFACE_TYPES.WATER);
assert.equal(driveSurfaceFor(track, SURFACE_TYPES.WATER), SURFACE_TYPES.ICE);

const waterLevel = track.getWaterLevelAt(iceX, iceY);
const driveH = track.getDriveHeightAt(iceX, iceY);
assert.ok(driveH >= waterLevel - 1e-6, 'ice ride height is the water plane');
assert.ok(driveH > track.getHeightAt(iceX, iceY), 'ice sits above the pool floor');

const sim = await loadSim();
const builds = labBuilds(sim);
const build = structuredClone(builds[Object.keys(builds)[0]]);
const spec = applyBuildToSpec(VEHICLES[0], computeBuildStats(build));
const z = restingHeightAt(track, iceX, iceY, 0);
assert.ok(Math.abs(z - driveH) < 1.5, `resting height ${z} should follow ice ${driveH}`);

const racer = createRacer(spec, { x: iceX, y: iceY, heading: 0, t: 0 }, true, 0, z, spec.transmissionMode, { build, seed: 1 });
racer.vx = 28;
racer.speed = 28;
const input = { throttle: 1, brake: 0, steer: 0, boost: false, drift: false, handbrake: false, shiftUp: false, shiftDown: false };
for (let i = 0; i < 90; i++) {
  stepRacerPhysics(racer, input, track, 1 / 60, i / 60, [], 3, false);
}
assert.equal(racer.exploded, false, 'ice does not cause the fishing DNF');
assert.ok(racer.z >= waterLevel - 1.2, `car stayed on the ice, z=${racer.z} water=${waterLevel}`);
assert.ok(racer.speed > 4, 'ice is drivable');

const crawl = createRacer(spec, { x: iceX, y: iceY, heading: 0, t: 0 }, true, 0, z, spec.transmissionMode, { build, seed: 2 });
crawl.vx = 0;
crawl.vy = 0;
crawl.speed = 0;
// Measured on the pool itself: within two seconds the car leaves the ice and climbs its rough bank,
// where the speed says how the tires grip rocks, not ice.
let iceTicks = 0;
let iceSpeed = 0;
for (let i = 0; i < 120; i++) {
  stepRacerPhysics(crawl, input, track, 1 / 60, i / 60, [], 3, false);
  if (driveSurfaceFor(track, track.getSurfaceAt(crawl.x, crawl.y)) !== SURFACE_TYPES.ICE) continue;
  iceTicks += 1;
  iceSpeed = Math.max(iceSpeed, crawl.speed);
}
assert.equal(crawl.exploded, false, 'a stopped car on ice does not sink');
assert.ok(iceTicks > 30, `the crawl is measured on the ice, ticks=${iceTicks}`);
assert.ok(iceSpeed > 15, `ice has enough grip to crawl off, speed=${iceSpeed}`);

track.setWeather('snowstorm');
assert.equal(track.getSurfaceAt(paveX, paveY), SURFACE_TYPES.PAVEMENT);
assert.equal(driveSurfaceFor(track, track.getSurfaceAt(paveX, paveY)), SURFACE_TYPES.MUD);
assert.equal(driveSurfaceFor(track, SURFACE_TYPES.BOOST), SURFACE_TYPES.MUD);
assert.equal(driveSurfaceFor(track, SURFACE_TYPES.WALL), SURFACE_TYPES.WALL);
assert.equal(driveSurfaceFor(track, SURFACE_TYPES.OUT_OF_BOUNDS), SURFACE_TYPES.OUT_OF_BOUNDS);

const stormTrack = loadServerTrack('canyon-rally', false, 'snowstorm');
assert.equal(stormTrack.getSurfaceAt(paveX, paveY), SURFACE_TYPES.PAVEMENT);
const stormZ = restingHeightAt(stormTrack, paveX, paveY, 0);
const stormCar = createRacer(spec, { x: paveX, y: paveY, heading: 0, t: 0 }, true, 0, stormZ, spec.transmissionMode, { build, seed: 1 });
stormCar.vx = 20;
stormCar.speed = 20;
stepRacerPhysics(stormCar, input, stormTrack, 1 / 60, 0, [], 3, false);
assert.equal(stormCar.surface, SURFACE_TYPES.PAVEMENT);
assert.equal(driveSurfaceFor(stormTrack, stormCar.surface), SURFACE_TYPES.MUD);

console.log('snow driving ok');
