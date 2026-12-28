// Flood water painted in the mud layer.
//
//   node tools/test-flood-water.mjs
//
// Water in a storm, the same water as ice in a snow storm, plain ground in every other weather.
// Levels follow the scenery pool rule. Weather can change live, and the AI's caches follow it.

import assert from 'node:assert/strict';
import { loadServerTrack } from '../server/track-loader.mjs';
import { Track, driveSurfaceAt } from '../public/src/track.js';
import { SURFACE_TYPES, SCENERY_COLORS, SCENERY_TYPES } from '../public/src/track-data.js';
import { FLOOD_WATER_COLOR, buildFloodLevelMap, isFloodPixel, isMudPixel } from '../public/src/flood-water.js';
import { groundKey } from '../public/src/ai/corridor.js';
import { routeBakeKey } from '../public/src/route-bake.js';
import { computeTrackBufferDigest } from '../public/src/race-sim.js';
import { tintTrackMapForWeather } from '../public/src/weather-look.js';
import { createRacer, stepRacerPhysics } from '../public/src/physics.js';
import { VEHICLES } from '../public/src/config.js';

const paint = (data, w, x0, y0, x1, y1, rgb, a = 255) => {
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) data.set([...rgb, a], (y * w + x) * 4);
};

// --- Level rule on a small grid: ground 10, a 2-deep basin, one low rim cell sets the level ---
{
  const w = 12;
  const h = 12;
  const ground = new Float32Array(w * h).fill(10);
  for (let y = 4; y <= 7; y++) for (let x = 4; x <= 7; x++) ground[y * w + x] = 8;
  const mud = new Uint8Array(w * h * 4);
  paint(mud, w, 3, 3, 8, 8, FLOOD_WATER_COLOR);
  const at = (i) => ground[i];
  let levels = buildFloodLevelMap(mud, w, h, at);
  assert.equal(levels[5 * w + 5], 10, 'fills to the rim');
  assert.equal(levels[0], -1, 'no water outside the paint');
  ground[5 * w + 9] = 9;
  levels = buildFloodLevelMap(mud, w, h, at);
  assert.equal(levels[5 * w + 5], 9, 'a low spot beside the paint lowers the water');

  // A scenery pool there (surface 9.5 over ground 9) holds the flood up instead of draining it
  const base = new Float32Array(w * h).fill(-1);
  base[5 * w + 9] = 9.5;
  levels = buildFloodLevelMap(mud, w, h, at, base);
  assert.equal(levels[5 * w + 5], 9.5);
  assert.equal(levels[5 * w + 9], 9.5, 'the pool keeps its own level');

  assert.equal(buildFloodLevelMap(new Uint8Array(w * h * 4), w, h, at, base), null, 'no paint, no flood');
  const dot = new Uint8Array(w * h * 4);
  paint(dot, w, 5, 5, 7, 5, FLOOD_WATER_COLOR);
  assert.equal(buildFloodLevelMap(dot, w, h, at), null, 'under 4 pixels holds no water');
  assert.ok(isFloodPixel(mud, (5 * w + 5) * 4) && !isMudPixel(mud, (5 * w + 5) * 4));
  assert.ok(isMudPixel([92, 60, 30, 215], 0) && !isFloodPixel([92, 60, 30, 215], 0));
  assert.equal(SCENERY_COLORS[SCENERY_TYPES.WATER_POOL].join(), FLOOD_WATER_COLOR.join(), 'same paint colour as a scenery pool');
}

// --- A real map with a basin dug across the road and flood painted over it, mud beside it ---
const src = loadServerTrack('canyon-rally');
const W = src.width;
const H = src.height;
const spot = src.spline[Math.floor(src.spline.length * 0.4)];
const cx = Math.round(spot.x);
const cy = Math.round(spot.y);
const R = 24;
const RIM = 20;
const DEPTH = 1.5;
const values = new Float32Array(src.heightValues);
const surface = new Uint8Array(src.surfaceData);
const mud = new Uint8Array(W * H * 4);
for (let y = cy - R - 30; y <= cy + R + 30; y++) {
  for (let x = cx - R - 30; x <= cx + R + 30; x++) {
    const inside = Math.abs(x - cx) <= R && Math.abs(y - cy) <= R;
    values[y * W + x] = inside ? RIM - DEPTH : RIM;
    surface.set([184, 98, 28, 255], (y * W + x) * 4);
  }
}
paint(mud, W, cx - R - 2, cy - R - 2, cx + R + 2, cy + R + 2, FLOOD_WATER_COLOR);
paint(mud, W, cx - R - 20, cy - 5, cx - R - 10, cy + 5, [92, 60, 30], 215);
const make = (weather, withMud = true) => {
  const t = new Track(
    { width: W, height: H, data: surface },
    { values, width: W, height: H },
    src.mapDef,
    withMud ? { width: W, height: H, data: mud } : null,
    null,
  );
  t.setWeather(weather);
  return t;
};
const px = cx + 0.5;
const py = cy + 0.5;
const mudX = cx - R - 15;

const clear = make('clear', false);
const dry = clear.getSurfaceAt(px, py);
assert.ok(![SURFACE_TYPES.WATER, SURFACE_TYPES.MUD, SURFACE_TYPES.OUT_OF_BOUNDS].includes(dry), `dry ground is road: ${dry}`);

for (const weather of ['rain', 'snow']) {
  const t = make(weather);
  assert.equal(t.floodActive, false);
  assert.equal(t.getSurfaceAt(px, py), dry, `${weather}: painted flood is plain ground, not mud`);
  assert.equal(t.getWaterLevelAt(px, py), -1);
  assert.equal(t.getSurfaceAt(mudX, py), SURFACE_TYPES.MUD, `${weather}: mud is still mud`);
}

const storm = make('storm');
assert.equal(storm.getSurfaceAt(px, py), SURFACE_TYPES.WATER);
assert.equal(driveSurfaceAt(storm, px, py), SURFACE_TYPES.WATER);
assert.equal(storm.getWaterLevelAt(px, py), RIM);
assert.ok(Math.abs(storm.getWaterDepthAt(px, py) - DEPTH) < 1e-4);
assert.equal(storm.getSurfaceAt(cx - R - 1.5, py), dry, 'paint above the water line stays dry ground');
assert.equal(storm.getSurfaceAt(mudX, py), SURFACE_TYPES.MUD);
assert.ok(storm.getDriveHeightAt(px, py) < RIM - 1, 'liquid: the car rides the bottom');

const snowstorm = make('snowstorm');
assert.equal(driveSurfaceAt(snowstorm, px, py), SURFACE_TYPES.ICE);
assert.equal(snowstorm.getDriveHeightAt(px, py), RIM, 'the car rides the ice');

// --- Live weather change as main.js does it: the mud buffer is swapped, then setWeather ---
const live = make('clear', false);
const pools = live.waterLevelMap;
const digest = (t) => computeTrackBufferDigest(t).combined;
for (const weather of ['storm', 'snowstorm', 'rain', 'storm', 'snow', 'snowstorm', 'clear']) {
  live.mudData = weather === 'clear' ? null : mud;
  live.setWeather(weather);
  const flooded = weather === 'storm' || weather === 'snowstorm';
  assert.equal(live.floodActive, flooded, weather);
  assert.equal(live.getSurfaceAt(px, py), flooded ? SURFACE_TYPES.WATER : dry, weather);
  assert.equal(digest(live), digest(make(weather, weather !== 'clear')), `${weather}: live change equals a fresh load`);
}
assert.equal(live.waterLevelMap, pools, 'the scenery pools come back untouched');

// --- AI caches: each ground has its own key; the stored bake key ignores the flood ---
const keys = ['clear', 'rain', 'storm', 'snow', 'snowstorm'].map((w) => groundKey(make(w)));
assert.equal(keys[0], keys[1]);
assert.equal(new Set(keys).size, 4, `grounds told apart: ${keys}`);
assert.equal(routeBakeKey(storm), routeBakeKey(clear), 'a flood does not make the stored bake stale');

// --- Snow recolours mud paint only ---
{
  const map = { width: 2, height: 1, data: Uint8ClampedArray.from([90, 90, 90, 255, 90, 90, 90, 255]) };
  const surf = { width: 2, height: 1, data: Uint8ClampedArray.from([65, 105, 225, 255, 65, 105, 225, 255]) };
  const layer = { width: 2, height: 1, data: Uint8ClampedArray.from([92, 60, 30, 215, ...FLOOD_WATER_COLOR, 255]) };
  const out = tintTrackMapForWeather(map, surf, 'snow', layer).data;
  assert.ok(out[0] > 230, 'mud paint is snow');
  assert.equal(out[4], 90, 'flood paint leaves the pavement as it is');
}

// --- A car standing in it: wet in a storm, up on the ice in a snow storm ---
const settle = (track) => {
  const r = createRacer(Object.values(VEHICLES)[0], { x: px, y: py, heading: spot.heading || 0 }, true, 0, track.getDriveHeightAt(px, py));
  for (let i = 0; i < 30; i++) stepRacerPhysics(r, { throttle: 0, brake: 0, steer: 0 }, track, 1 / 60);
  return r;
};
const wet = settle(storm);
const iced = settle(snowstorm);
assert.ok(wet.z < RIM - 1, `storm: car sits in the water, z=${wet.z}`);
assert.ok(Math.abs(iced.z - RIM) < 0.2, `snow storm: car sits on the ice, z=${iced.z}`);

console.log('flood water ok');
