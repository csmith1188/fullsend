// Barrier walls never send a car out of bounds by contact.
//
//   node tools/test-wall-clip.mjs
//
// A car that hits a wall, comes down on its top, or scrapes along it stays on the side it came
// from. Only a clean flight over the wall can land beyond it. Anti-aliased wall edges (thin
// out-of-bounds seams on the road side of a wall) are repaired when a Track loads.

import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { loadSim, labBuilds, makeStrip } from './physics-lab/lib.mjs';

const sim = await loadSim();
const P = sim.physics;
const S = sim.trackData.SURFACE_TYPES;
const DT = 1 / 60;
const builds = labBuilds(sim);
const NEUTRAL = { throttle: 0, brake: 0, steer: 0, boost: false, drift: false, handbrake: false, shiftUp: false, shiftDown: false };
let passed = 0;
const check = (name, fn) => {
  const done = () => {
    passed += 1;
    console.log(`  ok  ${name}`);
  };
  const r = fn();
  if (r && typeof r.then === 'function') return r.then(done);
  return done();
};

// Open pavement for x < 100, a 9-unit wall 7.5 tall, out of bounds beyond.
const WALL_X0 = 100;
const WALL_X1 = 109;
const surface = (x) => (x >= WALL_X1 ? S.OUT_OF_BOUNDS : x >= WALL_X0 ? S.WALL : S.PAVEMENT);
const height = (x) => (x >= WALL_X0 && x < WALL_X1 ? 7.5 : 0);
const strip = makeStrip({ surface: (x) => surface(Math.floor(x)), height: (x) => height(Math.floor(x)) });

function spawn(buildId, { x, y = 0, heading = 0, speed = 0, z = null, vz = 0, airborne = false }) {
  const build = structuredClone(builds[buildId]);
  const spec = sim.config.applyBuildToSpec(sim.config.VEHICLES[0], sim.parts.computeBuildStats(build));
  const g = P.restingHeightAt(strip, x, y, heading);
  const r = P.createRacer(spec, { x, y, heading, t: 0.5 }, true, 0, g, spec.transmissionMode, { build, seed: 1 });
  r.vx = Math.cos(heading) * speed;
  r.vy = Math.sin(heading) * speed;
  r.speed = speed;
  r.groundZ = g;
  r.z = z ?? g;
  r.vz = vz;
  r.airborne = airborne;
  r.gear = 3;
  r.startedRace = true;
  r.integrity = 1e6;
  return r;
}

function run(r, ticks, input = { throttle: 1 }) {
  let maxX = r.x;
  for (let k = 0; k < ticks && !r.exploded; k++) {
    P.stepRacerPhysics(r, { ...NEUTRAL, ...input }, strip, DT, k * DT, [], 3, false);
    r.integrity = 1e6;
    maxX = Math.max(maxX, r.x);
  }
  return maxX;
}

check('full-throttle hits at any angle and speed stay on the approach side', () => {
  for (const buildId of ['starter', 'benchmark_lifted_truck', 'premade_compact_2dr_high']) {
    for (const speed of [40, 120, 220, 340, 480]) {
      for (const deg of [0, 20, 45, 70, 85]) {
        const heading = (deg * Math.PI) / 180;
        const r = spawn(buildId, { x: 60, speed, heading });
        run(r, 120, { throttle: 1, steer: deg > 0 ? -0.4 : 0 });
        assert.ok(!r.exploded, `${buildId} ${speed} wu/s at ${deg}° wrecked (${r.dnfReason})`);
        assert.ok(r.x < WALL_X0, `${buildId} ${speed} wu/s at ${deg}° ended at x=${r.x.toFixed(2)}`);
      }
    }
  }
});

check('a car that comes down on the wall top goes back out on the side it came from', () => {
  for (const buildId of ['starter', 'benchmark_lifted_truck']) {
    for (const vx of [20, 60, 140]) {
      // Airborne over the wall's near edge, sinking: it touches down on the wall top.
      const r = spawn(buildId, { x: 100.5, speed: vx, z: 8.2, vz: -14, airborne: true });
      run(r, 90);
      assert.ok(!r.exploded, `${buildId} landing at ${vx} wu/s wrecked (${r.dnfReason})`);
      assert.ok(r.x < WALL_X0, `${buildId} landing at ${vx} wu/s ended at x=${r.x.toFixed(2)}`);
      assert.notEqual(strip.getSurfaceAt(r.x, r.y), S.WALL);
    }
  }
});

check('a car shoved into the wall is put back on open ground', () => {
  const r = spawn('starter', { x: 103.5, speed: 0 });
  run(r, 2, { throttle: 0 });
  assert.ok(!r.exploded, `wrecked (${r.dnfReason})`);
  assert.ok(r.x < WALL_X0, `ended at x=${r.x.toFixed(2)}`);
});

check('a clean flight over the wall still lands out of bounds', () => {
  const r = spawn('starter', { x: 80, speed: 200, z: 30, vz: 0, airborne: true });
  run(r, 120, { throttle: 0 });
  assert.ok(r.exploded && r.dnfReason === 'oob', `expected an OOB wreck, got exploded=${r.exploded} ${r.dnfReason}`);
});

check('loaded tracks carry no thin out-of-bounds seam between a wall and open ground', () => {
  const track = sim.loader.loadServerTrack('canyon-rally', false);
  assert.ok(track.wallSeamsRepaired > 0, 'canyon-rally is known to ship seam pixels; none were repaired');
  const w = track.width;
  const h = track.height;
  let seams = 0;
  for (let y = 2; y < h - 2; y++) {
    for (let x = 2; x < w - 2; x++) {
      if (track.getSurfaceAt(x, y) !== S.OUT_OF_BOUNDS) continue;
      let oob = 0;
      let wall = 0;
      let open = 0;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const s = track.getSurfaceAt(x + dx, y + dy);
          if (s === S.OUT_OF_BOUNDS) oob++;
          else if (s === S.WALL) wall++;
          else open++;
        }
      }
      if (oob <= 10 && wall > 0 && open > 0) seams++;
    }
  }
  assert.equal(seams, 0, `${seams} seam pixels left on canyon-rally`);
});

await check('seam repair leaves the shared decoded buffer alone: every Track of a map gets the same surface', async () => {
  // The browser keeps one decoded bundle per map and builds a new Track from it for each race
  // (dry, rain, raced again). Repairs must not leak into that buffer, or the next Track differs.
  const { PNG } = await import('pngjs');
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { Track } = await import(pathToFileURL(path.join(sim.root, 'public/src/track.js')).href);
  const mapDef = sim.trackData.MAPS.find((m) => m.id === 'canyon-rally');
  const read = (rel) => PNG.sync.read(fs.readFileSync(path.join(sim.root, 'public', rel)));
  const surf = read(mapDef.assets.surface);
  const hpng = read(mapDef.assets.height);
  const values = new Float32Array(hpng.width * hpng.height);
  const shared = { width: surf.width, height: surf.height, data: surf.data };
  const before = Buffer.from(surf.data);
  const reference = sim.loader.loadServerTrack('canyon-rally', false);
  for (let i = 0; i < values.length; i++) values[i] = reference.heightValues[i];
  const heights = { values, width: hpng.width, height: hpng.height };
  const a = new Track(shared, heights, mapDef);
  const b = new Track(shared, heights, mapDef);
  assert.ok(a.wallSeamsRepaired > 0, 'canyon-rally is known to ship seam pixels');
  assert.ok(Buffer.from(surf.data).equals(before), 'the caller\'s surface buffer was modified');
  assert.equal(b.wallSeamsRepaired, a.wallSeamsRepaired, 'a second Track from the same buffer repaired a different count');
  assert.ok(Buffer.from(a.surfaceData).equals(Buffer.from(b.surfaceData)), 'two Tracks from one buffer disagree');
  assert.ok(Buffer.from(a.surfaceData).equals(Buffer.from(reference.surfaceData)), 'differs from the server track');
});

console.log(`\nWall clip: all ${passed} checks passed.`);
