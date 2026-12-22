// Baked AI route costs (public/src/route-bake.js) and the AI's route choice from them.
//
//   node tools/test-route-bake.mjs
//
// Every race map's stored bake is fresh and equals a fresh bake; every column stays in range; the
// cost of what is left of a route never grows as the car gets further along it; risk tolerance
// moves the right way with rig quality, driver skill and integrity; and the dirt-track regression:
// on Velocity Flats and Velocity Ridge, low and standard rigs take the dirt track instead of the
// rough route beside it, which the best rigs may still take.

import assert from 'node:assert/strict';
import { MAPS } from '../public/src/track-data.js';
import { loadServerTrack } from '../server/track-loader.mjs';
import { VEHICLES, applyBuildToSpec } from '../public/src/config.js';
import { computeBuildStats } from '../public/src/parts-data.js';
import { getTemplateById, instantiateTemplateBuild } from '../public/src/vehicle-templates.js';
import {
  bakeTrackRoutes,
  staleRouteBakes,
  routeBakeDigest,
  ROUTE_ARCHETYPES,
  SEG_COLS,
  SEG,
  BUILD,
} from '../public/src/route-bake.js';
import { evaluateBranchDesirability, initAIProfile, routeRiskTolerance } from '../public/src/ai.js';

let passed = 0;
const check = (name, fn) => {
  fn();
  passed += 1;
  console.log(`  ok  ${name}`);
};

const branchMaps = MAPS.filter((m) => (m.branches || []).length > 0);
const tracks = new Map(branchMaps.map((m) => [m.id, loadServerTrack(m, false)]));

const specCache = new Map();
function benchSpec(templateId, quality) {
  const key = `${templateId}|${quality}`;
  if (!specCache.has(key)) {
    const tpl = getTemplateById(templateId);
    assert.ok(tpl, `template ${templateId}`);
    specCache.set(key, applyBuildToSpec(VEHICLES[0], computeBuildStats(instantiateTemplateBuild(tpl, quality))));
  }
  return specCache.get(key);
}
function bot(templateId, quality, { slot = 3, difficulty = 1.0, integrity = 100 } = {}) {
  const r = { spec: benchSpec(templateId, quality), integrity, speed: 0 };
  initAIProfile(r, slot, difficulty);
  return r;
}

check('every race map with branches has fresh stored bakes (npm run bake-routes)', () => {
  for (const [id, track] of tracks) {
    assert.deepEqual(staleRouteBakes(track), [], `${id}: stale branch bakes`);
  }
});

check('baking is deterministic and the stored bake equals a fresh one', () => {
  for (const id of ['velocity-flats', 'shortcut-circuit']) {
    const track = tracks.get(id);
    const a = bakeTrackRoutes(track);
    const b = bakeTrackRoutes(track);
    assert.deepEqual(a, b, `${id}: two bakes differ`);
    a.forEach((bake, i) => {
      assert.deepEqual(JSON.parse(JSON.stringify(track.branches[i].def.bake)), JSON.parse(JSON.stringify(bake)), `${id} branch ${i}: stored != fresh`);
    });
  }
});

check('every column stays in range', () => {
  const inRange = (v, lo, hi, what) => assert.ok(Number.isFinite(v) && v >= lo && v <= hi, `${what}: ${v} not in [${lo}, ${hi}]`);
  for (const [id, track] of tracks) {
    track.branches.forEach((br, i) => {
      const bake = br.def.bake;
      for (const [side, segs, builds, diff, routeLen] of [
        ['branch', bake.segs, bake.builds, bake.diff, br.length],
        ['main', bake.main, bake.mainBuilds, bake.mainDiff, null],
      ]) {
        const where = `${id} #${i} ${side}`;
        let len = 0;
        segs.forEach((s, k) => {
          assert.equal(s.length, SEG_COLS.length, `${where} seg ${k} width`);
          inRange(s[SEG.len], 1, 400, `${where} seg ${k} len`);
          len += s[SEG.len];
          const mix = s[SEG.pav] + s[SEG.trk] + s[SEG.dirt] + s[SEG.rock] + s[SEG.other];
          inRange(mix, 0.97, 1.03, `${where} seg ${k} surface shares`);
          for (const c of ['pav', 'trk', 'dirt', 'rock', 'other']) inRange(s[SEG[c]], 0, 1, `${where} seg ${k} ${c}`);
          inRange(s[SEG.hStd], 0, 100, `${where} seg ${k} hStd`);
          inRange(s[SEG.gUp], 0, 0.85, `${where} seg ${k} gUp`);
          inRange(s[SEG.gDn], 0, 0.85, `${where} seg ${k} gDn`);
          inRange(s[SEG.rough], 0, 10, `${where} seg ${k} rough`);
          inRange(s[SEG.turn], 0, Math.PI, `${where} seg ${k} turn`);
          inRange(s[SEG.spread], 0, 100, `${where} seg ${k} spread`);
          inRange(s[SEG.ridge], 0, 1000, `${where} seg ${k} ridge`);
        });
        if (routeLen) inRange(len / routeLen, 0.9, 1.1, `${where} baked length vs runtime branch length`);
        for (const a of ROUTE_ARCHETYPES) {
          assert.equal(builds[a.id].length, segs.length, `${where} ${a.id} rows`);
          builds[a.id].forEach((r, k) => {
            inRange(r[BUILD.t], 0, 60, `${where} ${a.id} seg ${k} t`);
            inRange(r[BUILD.dmg], 0, 200, `${where} ${a.id} seg ${k} dmg`);
            inRange(r[BUILD.stall], 0, 1000, `${where} ${a.id} seg ${k} stall`);
          });
          inRange(diff[a.id], 0, 1, `${where} ${a.id} difficulty`);
        }
      }
    });
  }
});

check('what is left of a route never costs more further along it', () => {
  const r = bot('benchmark_rally_compact', 'STANDARD');
  for (const [id, track] of tracks) {
    track.branches.forEach((br, i) => {
      let prevB = Infinity;
      let prevM = Infinity;
      for (const u of [0, 0.2, 0.4, 0.6, 0.8, 0.95]) {
        const e = evaluateBranchDesirability(r, track, br, null, u);
        const tb = e.branchDetail.time + e.branchDetail.stall;
        const tm = e.mainDetail.time + e.mainDetail.stall;
        assert.ok(tb <= prevB + 0.05, `${id} #${i} branch at u=${u}: ${tb} > ${prevB}`);
        assert.ok(tm <= prevM + 0.05, `${id} #${i} main at u=${u}: ${tm} > ${prevM}`);
        prevB = tb;
        prevM = tm;
      }
    });
  }
});

check('risk tolerance rises with rig quality and skill, falls with integrity', () => {
  const low = bot('benchmark_street_car', 'LOW', { slot: 6 });
  const std = bot('benchmark_street_car', 'STANDARD', { slot: 6 });
  const high = bot('benchmark_street_car', 'HIGH', { slot: 6 });
  const highTop = bot('benchmark_street_car', 'HIGH', { slot: 0, difficulty: 1.2 });
  const hurt = bot('benchmark_street_car', 'HIGH', { slot: 0, difficulty: 1.2, integrity: 40 });
  assert.ok(routeRiskTolerance(low) < routeRiskTolerance(std));
  assert.ok(routeRiskTolerance(std) < routeRiskTolerance(high));
  assert.ok(routeRiskTolerance(high) < routeRiskTolerance(highTop));
  assert.ok(routeRiskTolerance(hurt) < routeRiskTolerance(highTop));
});

check('danger is part of the route digest', () => {
  const track = tracks.get('velocity-flats');
  const before = routeBakeDigest(track);
  const keep = track.mainDanger;
  track.mainDanger = 0;
  const after = routeBakeDigest(track);
  track.mainDanger = keep;
  assert.notEqual(before, after);
});

// The dirt-track regression: the rough route beside a dirt track is for rigs and drivers that can
// take it. Low and standard Street Cars and Rally Compacts take the dirt track.
const DIRT_TRACK_CASES = [
  ['velocity-flats', 0],
  ['velocity-ridge', 1],
];
check('low and standard rigs take the dirt track, not the rough route beside it', () => {
  for (const [id, bi] of DIRT_TRACK_CASES) {
    const track = tracks.get(id);
    const br = track.branches[bi];
    assert.ok(br.danger < track.mainDanger, `${id}: the dirt track should be the safer route`);
    for (const tpl of ['benchmark_street_car', 'benchmark_rally_compact']) {
      for (const q of ['LOW', 'STANDARD']) {
        for (const slot of [0, 3, 6]) {
          const e = evaluateBranchDesirability(bot(tpl, q, { slot }), track, br, null, 0);
          assert.ok(e.take, `${id} #${bi}: ${tpl} ${q} slot ${slot} stays on the rough route (delta ${e.deltaSec.toFixed(2)} s)`);
        }
      }
    }
  }
});

check('the danger slider is what moves them on Velocity Flats', () => {
  const track = tracks.get('velocity-flats');
  const keep = track.mainDanger;
  track.mainDanger = 0;
  try {
    const e = evaluateBranchDesirability(bot('benchmark_rally_compact', 'HIGH', { slot: 0 }), track, track.branches[0], null, 0);
    assert.ok(!e.take, 'with no danger the faster rough route wins for a high rig');
  } finally {
    track.mainDanger = keep;
  }
  const e = evaluateBranchDesirability(bot('benchmark_rally_compact', 'HIGH', { slot: 0, difficulty: 1.2 }), track, track.branches[0], null, 0);
  assert.ok(!e.take, 'a high rig with a top driver still takes the faster rough route');
});

console.log(`\nroute bake: ${passed} checks passed`);
