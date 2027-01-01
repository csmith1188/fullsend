// Smooth roads must drive smooth ("road thumping").
//
//   node tools/test-road-smoothness.mjs [mapId ...]
//
// 1. smoothTerraces() turns an 8-bit staircase into a slope, never moves a pixel by more than half an
//    old level, keeps real edges, and leaves real 16-bit heights alone.
// 2. No map flagged 16-bit (race maps, Cedar Valley) still holds 8-bit terraces. The sim takes an rg16
//    map at its word, so each step would be a bump, a bottom-out or a small wall.
// 3. The worst car for it (Lift 0, flat out at 190 wu/s, three lanes) takes next to no geometry damage,
//    meets no face and is not shaken on the paved road of any race map.
// 4. Titan Serpent's dirt hills, the worst offender: no steady integrity loss from the ground's shape.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PNG } from 'pngjs';
import { MAPS } from '../public/src/track-data.js';
import { GRAVITY } from '../public/src/sim/constants.js';
import {
  axleCompression, faceClimbSlope, geometryDamageRates, sampleFootprint, sweepFace,
} from '../public/src/sim/terrain-contact.js';
import { loadServerTrack } from '../server/track-loader.mjs';
import { LEVEL_16, SMOOTH_GRAIN_16, rg16Values, smoothTerraces, terraceShare } from './height-terraces.mjs';
import { TERRACED_SHARE, rg16Maps } from './smooth-height-terraces.mjs';

const only = process.argv.slice(2);
let passed = 0;
const check = (name, fn) => {
  fn();
  passed += 1;
  console.log(`  ok  ${name}`);
};

// --- 1. the smoother ---------------------------------------------------------------------------
{
  const W = 200;
  const H = 40;
  const LIMIT = LEVEL_16 / 2 + SMOOTH_GRAIN_16;
  const field = (f) => Uint16Array.from({ length: W * H }, (_, i) => f(i % W, Math.floor(i / W)));
  const level = (v) => Math.round(v) * LEVEL_16;
  const bend = (v, y = 20) => {
    let worst = 0;
    for (let x = 30; x < W - 30; x++) {
      const i = y * W + x;
      worst = Math.max(worst, Math.abs(v[i + 3] - 2 * v[i] + v[i - 3]) / LEVEL_16);
    }
    return worst;
  };
  const moved = (a, b) => a.reduce((m, v, i) => Math.max(m, Math.abs(v - b[i])), 0);

  check('a terraced 5% grade becomes a slope, within half a level', () => {
    const stairs = field((x) => level(40 + x * 0.05));
    const out = smoothTerraces(stairs, W, H);
    assert.equal(bend(stairs), 1);
    assert.ok(bend(out) < 0.2, `bend ${bend(out)}`);
    assert.ok(moved(stairs, out) <= LIMIT);
  });
  check('a 20-level wall stays a wall', () => {
    const wall = field((x) => level(x < 100 ? 40 : 60));
    const out = smoothTerraces(wall, W, H);
    const i = 20 * W + 100;
    assert.ok((out[i] - out[i - 1]) / LEVEL_16 >= 19, `step ${(out[i] - out[i - 1]) / LEVEL_16}`);
    assert.ok(moved(wall, out) <= LIMIT);
  });
  check('real 16-bit heights are never touched', () => {
    const real = field((x, y) => level(40 + x * 0.05) + 1 + ((x * 7 + y * 13) % 200));
    assert.deepEqual(smoothTerraces(real, W, H), real);
  });
}

// --- 2. the shipped heightmaps -----------------------------------------------------------------
for (const { id, file } of rg16Maps()) {
  if (only.length && !only.includes(id)) continue;
  check(`${id}: real 16-bit heights`, () => {
    const share = terraceShare(rg16Values(PNG.sync.read(fs.readFileSync(file)).data));
    assert.ok(share <= TERRACED_SHARE, `${(share * 100).toFixed(1)}% of pixels sit on 8-bit steps: run npm run smooth-heights -- ${id}`);
  });
}

// --- 3 and 4. driving them ---------------------------------------------------------------------
const SPEED = 190;
const DT = 1 / 60;
const LANES = [-15, 0, 15];
const PAVED = new Set(['PAVEMENT', 'START_FINISH', 'PIT_STRIP', 'BOOST']);
const DIRT = new Set(['DIRT', 'DIRT_TRACK', 'ROCKS']);
// Terraced maps read up to 0.74 damage/s and 3.2 g here; the same maps smoothed, 0.09 and 1.8 g.
const PAVED_DAMAGE = 0.15;
const PAVED_JOLT = 2.0;
const TITAN_DIRT_DAMAGE = 0.5; // 3.1 terraced, 0.09 smoothed

function driveRoute(track) {
  const tally = () => ({ ticks: 0, damage: 0, jolt: 0, faces: 0 });
  const out = { paved: tally(), dirt: tally() };
  const spline = track.spline;
  for (const lane of LANES) {
    let z1 = null;
    let z2 = null;
    let s = 0;
    for (let i = 0; i < spline.length - 1; i++) {
      const a = spline[i];
      const b = spline[i + 1];
      const ds = Math.hypot(b.x - a.x, b.y - a.y);
      if (!(ds > 0)) continue;
      const fx = (b.x - a.x) / ds;
      const fy = (b.y - a.y) / ds;
      for (; s < ds; s += SPEED * DT) {
        const x = a.x + fx * s - fy * lane;
        const y = a.y + fy * s + fx * lane;
        const fp = sampleFootprint(track, x, y, fx, fy, -fy, fx);
        const z = fp.supportH;
        const surface = track.getSurfaceAt(x, y);
        const t = PAVED.has(surface) ? out.paved : DIRT.has(surface) ? out.dirt : null;
        if (t) {
          const rates = geometryDamageRates(fp, SPEED, 0, axleCompression(track, x, y, fx, fy, SPEED));
          t.ticks += 1;
          t.damage += (rates.rough + rates.bottomOut + rates.scrape) * DT;
          // Ledges and walls across the lane are not "the road": cap one tick at 20 g.
          if (z2 !== null) t.jolt += Math.min(20, Math.abs(z - 2 * z1 + z2) / (DT * DT) / GRAVITY) ** 2;
          if (sweepFace(track, x, y, x + fx * SPEED * DT, y + fy * SPEED * DT, z, faceClimbSlope(0))) t.faces += 1;
        }
        z2 = z1;
        z1 = z;
      }
      s -= ds;
    }
  }
  const report = (t) => ({ damage: t.damage / (t.ticks * DT), jolt: Math.sqrt(t.jolt / t.ticks), faces: t.faces, ticks: t.ticks });
  return { paved: report(out.paved), dirt: report(out.dirt) };
}

for (const { id } of MAPS) {
  if (only.length && !only.includes(id)) continue;
  const { paved, dirt } = driveRoute(loadServerTrack(id));
  if (paved.ticks) {
    check(`${id}: paved road flat out, ${paved.damage.toFixed(2)} damage/s, ${paved.jolt.toFixed(2)} g`, () => {
      assert.ok(paved.damage <= PAVED_DAMAGE, `damage ${paved.damage}`);
      assert.ok(paved.jolt <= PAVED_JOLT, `jolt ${paved.jolt}`);
      assert.equal(paved.faces, 0, 'paved road read as a wall');
    });
  }
  if (id === 'titan-endurance') {
    check(`${id}: dirt hills flat out, ${dirt.damage.toFixed(2)} damage/s`, () => {
      assert.ok(dirt.damage <= TITAN_DIRT_DAMAGE, `damage ${dirt.damage}`);
    });
  }
}

console.log(`road smoothness: ${passed} checks passed`);
