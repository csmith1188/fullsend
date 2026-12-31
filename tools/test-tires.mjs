// The 4 x 4 tire catalog: 28/32/36/40 inch by Street, Rally, Mud/Weather, Crawler.
//
//   node tools/test-tires.mjs
//
// Catalog and saves, size fixed at every quality and when broken, one tire factor per surface,
// treads and sizes measured with the real racer step, rain, breakage, and no tire that wins everywhere.
import assert from 'node:assert/strict';
import { TIRE_SIZES, TIRE_TREADS, tireId } from '../public/src/parts/tires/_tire-catalog.js';
import {
  MECH_FIELDS, MECH_GRIP_GROUP, TIRE_GRIP_FIELD, mechGripFor, mechOf, tireGripFor, tireLateralScale,
} from '../public/src/sim/mech-profile.js';
import { gearTable } from '../public/src/sim/driveline.js';
import { maxClimbGrade } from '../public/src/sim/route-model.js';
import { listShopItems } from '../public/src/part-order.js';
import { sanitizeBuild, sanitizePartInstance, makeStarterBuild } from '../server/player-service.mjs';
import { loadSim, labBuilds, makeStrip, spawnOnStrip, stepOnStrip, withManualShifts } from './physics-lab/lib.mjs';

const sim = await loadSim();
const { parts, config, physics } = sim;
const BUILDS = labBuilds(sim);
const SIZES = Object.keys(TIRE_SIZES).map(Number);
const TREADS = Object.keys(TIRE_TREADS);
const ALL = SIZES.flatMap((size) => TREADS.map((tread) => ({ size, tread, id: tireId(size, tread) })));
const QUALITIES = ['LOW', 'STANDARD', 'HIGH'];
const RIGS = ['ai_magenta', 'ai_violet', 'ai_emerald', 'ai_teal'];

let passed = 0;
function check(name, fn) {
  fn();
  passed += 1;
  console.log(`  ok  ${name}`);
}

function fit(rig, partId, quality = 'STANDARD', broken = false) {
  const build = structuredClone(BUILDS[rig]);
  build.parts.tires = { uid: 'test_tires', partId, quality, broken };
  const stats = parts.computeBuildStats(build);
  return { build, stats, spec: config.applyBuildToSpec(config.VEHICLES[0], stats) };
}

/** Distance covered in `sec` from rest at full throttle. */
function launch(build, strip, sec = 2) {
  const { racer } = spawnOnStrip(sim, build, strip);
  for (let i = 0; i < sec * 60; i++) stepOnStrip(sim, racer, strip, withManualShifts(racer, { throttle: 1 }), i);
  return racer.x;
}

/** Distance to stop from 80 wu/s. */
function stop(build, strip) {
  const { racer } = spawnOnStrip(sim, build, strip, { speed: 80, gear: 2 });
  for (let i = 0; racer.speed > 8 && i < 1200; i++) stepOnStrip(sim, racer, strip, { brake: 1 }, i);
  return racer.x;
}

/** Sideways speed left after sliding for a third of a second: less is better cornering recovery. */
function slide(build, strip) {
  const { racer } = spawnOnStrip(sim, build, strip, { speed: 60, gear: 2 });
  racer.vy = 14;
  for (let i = 0; i < 20; i++) stepOnStrip(sim, racer, strip, {}, i);
  return Math.abs(racer.vy);
}

console.log('Tire catalog\n');

check('16 tires in one required slot; ids, prices and weights of the four old ones unchanged', () => {
  const tires = parts.PARTS_LIST.filter((p) => p.slot === 'tires');
  assert.deepEqual(tires.map((p) => p.id).sort(), ALL.map((t) => t.id).sort());
  assert.equal(new Set(tires.map((p) => `${p.tireDiameter}|${p.tireTread}`)).size, 16, 'no duplicate variant');
  assert.equal(parts.REQUIRED_SLOTS.filter((s) => s.key === 'tires').length, 1);
  for (const [id, size, tread, cost, weight] of [
    ['tires_28', 28, 'street', 340, 160], ['tires_32', 32, 'rally', 560, 260],
    ['tires_36', 36, 'mud', 880, 400], ['tires_40', 40, 'crawler', 1260, 560],
  ]) {
    const p = parts.PARTS_CATALOG[id];
    assert.deepEqual([p.tireDiameter, p.tireTread, p.baseCost, p.weight], [size, tread, cost, weight], id);
  }
  for (const { size, id } of ALL) assert.ok(parts.PARTS_CATALOG[id].name.startsWith(`${size}" `), id);
});

check('all 48 variants: sold in size and tread order, installable, and survive a save round trip', () => {
  const profile = { id: 't', qualities: QUALITIES, sellsCrates: true, sellsBays: true, sellsTools: true };
  const shop = listShopItems('tires', profile);
  assert.deepEqual(shop.map((i) => `${i.data.id}|${i.qualityId}`), ALL.flatMap((t) => QUALITIES.map((q) => `${t.id}|${q}`)));
  for (const { id } of ALL) {
    for (const quality of QUALITIES) {
      const empty = structuredClone(BUILDS.starter);
      delete empty.parts.tires;
      assert.equal(parts.checkPartInstall(parts.PARTS_CATALOG[id], empty, quality).ok, true, `${id} ${quality}`);
      for (const broken of [false, true]) {
        const inst = { uid: `u_${id}`, partId: id, quality, broken };
        const saved = sanitizePartInstance(JSON.parse(JSON.stringify(inst)), 'tires');
        assert.deepEqual([saved.uid, saved.partId, saved.quality, saved.broken], [inst.uid, id, quality, broken]);
        const build = sanitizeBuild(JSON.parse(JSON.stringify({ ...makeStarterBuild(), parts: { ...makeStarterBuild().parts, tires: inst } })));
        assert.deepEqual([build.parts.tires.uid, build.parts.tires.partId, build.parts.tires.broken], [inst.uid, id, broken]);
      }
    }
  }
  assert.equal(makeStarterBuild().parts.tires.partId, 'tires_28', 'new players still start on 28" Street');
});

check('size is physical: weight, Lift, Handling and gearing are equal at every quality and when broken', () => {
  for (const { size, id } of ALL) {
    const def = parts.PARTS_CATALOG[id];
    const s = TIRE_SIZES[size];
    for (const quality of QUALITIES) {
      const fx = parts.getAdjustedEffects(def.effects, quality, def.intrinsic);
      assert.equal(fx.lift, s.lift, `${id} ${quality} lift`);
      assert.equal(fx.handling ?? 0, s.handling, `${id} ${quality} handling`);
    }
    const ref = fit('ai_emerald', id);
    for (const [quality, broken] of [['LOW', false], ['HIGH', false], ['LOW', true], ['HIGH', true]]) {
      const x = fit('ai_emerald', id, quality, broken);
      const why = `${id} ${quality}${broken ? ' broken' : ''}`;
      assert.equal(x.stats.totalWeight, ref.stats.totalWeight, `${why} weight`);
      assert.equal(x.spec.mechFinalDrive, ref.spec.mechFinalDrive, `${why} gearing`);
      assert.equal(x.stats.liftNorm, ref.stats.liftNorm, `${why} Lift`);
      if (!broken) assert.equal(x.stats.handlingNorm, ref.stats.handlingNorm, `${why} Handling`);
    }
    assert.equal(def.effects.power ?? 0, 0, `${id} adds no Power`);
    assert.equal(def.effects.torque ?? 0, 0, `${id} adds no Torque`);
  }
});

check('tread: quality scales what is good, never what is bad; broken tires keep only the bad', () => {
  for (const { tread, id } of ALL) {
    const [lo, std, hi] = QUALITIES.map((q) => fit('ai_emerald', id, q).spec);
    const brk = fit('ai_emerald', id, 'HIGH', true);
    for (const [field, v] of Object.entries(TIRE_TREADS[tread].mech)) {
      const dir = MECH_FIELDS[field].better === 'lower' ? -1 : 1;
      const good = dir * (v - MECH_FIELDS[field].neutral);
      const [a, b, c, d] = [lo, std, hi, brk.spec].map((s) => dir * mechOf(s, field));
      if (good > 0) {
        assert.ok(a < b && b < c, `${id} ${field} benefit scales`);
        assert.ok(d < a, `${id} ${field} benefit lost when broken`);
      } else {
        assert.ok(a === b && b === c && c === d, `${id} ${field} drawback fixed`);
      }
    }
    if (tread === 'mud' || tread === 'crawler') {
      const ok = fit('ai_emerald', id, 'HIGH').stats;
      assert.ok(brk.stats.wearArmor < ok.wearArmor, `${id} armor lost when broken`);
    }
  }
});

check('every surface reads exactly one tread field, multiplied once with the driveline grip', () => {
  const S = sim.trackData.SURFACE_TYPES;
  const spec = fit('ai_teal', 'tires_36').spec;
  for (const surface of Object.values(S)) {
    if (surface === S.WALL || surface === S.OUT_OF_BOUNDS) continue;
    assert.ok(TIRE_GRIP_FIELD[surface], `${surface} has a tread field`);
    const paved = TIRE_GRIP_FIELD[surface] === 'tireDry';
    for (const rain of [false, true]) {
      const field = paved && rain ? 'tireWet' : TIRE_GRIP_FIELD[surface];
      assert.equal(tireGripFor(spec, surface, rain), mechOf(spec, field), `${surface} rain=${rain}`);
      assert.equal(mechGripFor(spec, surface, rain), mechOf(spec, MECH_GRIP_GROUP[surface]) * mechOf(spec, field));
    }
    // No profile at all: neutral, so bare and older specs drive exactly as before.
    for (const bare of [null, {}, config.VEHICLES[0]]) {
      for (const rain of [false, true]) {
        assert.equal(mechGripFor(bare, surface, rain), 1);
        assert.equal(tireLateralScale(bare, surface, rain), 1);
      }
    }
  }
});

check('each tread is the best of its size on its own ground (launch, climb and slide)', () => {
  const HOME = [
    ['PAVEMENT', false, 'street'], ['PAVEMENT', true, 'mud'], ['DIRT_TRACK', false, 'rally'], ['DIRT', false, 'rally'],
    ['GRASS', false, 'mud'], ['MUD', false, 'mud'], ['ROCKS', false, 'crawler'], ['ICE', false, 'mud'],
  ];
  for (const [surface, isRain, winner] of HOME) {
    const strip = makeStrip({ surface, isRain });
    for (const size of SIZES) {
      // The low-geared climber in HIGH: more pull than grip at every size, so the climbs measure the tread, not
      // the engine. (In STANDARD its engine cannot spin tall 40" tires on pavement, whatever the tread.)
      const rows = TREADS.map((tread) => ({ tread, ...fit('ai_silver@HIGH', tireId(size, tread)) }));
      const home = rows.find((r) => r.tread === winner);
      const where = `${size} ${surface}${isRain ? ' wet' : ''}`;
      for (const r of rows) {
        if (r === home) continue;
        assert.ok(mechGripFor(home.spec, surface, isRain) > mechGripFor(r.spec, surface, isRain), `${where}: ${winner} grips more than ${r.tread}`);
        assert.ok(launch(home.build, strip) > launch(r.build, strip), `${where}: ${winner} launches better than ${r.tread}`);
        assert.ok(slide(home.build, strip) <= slide(r.build, strip) + 1e-9, `${where}: ${winner} slides no longer than ${r.tread}`);
        const [a, b] = [home, r].map((x) => maxClimbGrade(x.spec, surface, { isRain }));
        assert.ok(a >= b, `${where}: ${winner} climbs at least as steep as ${r.tread} (${a} vs ${b})`);
      }
    }
  }
});

check('tread reaches the brakes where the tires, not the pads, are the limit', () => {
  const at = (tread, surface, isRain = false) => stop(fit('ai_magenta', tireId(32, tread)).build, makeStrip({ surface, isRain }));
  assert.ok(at('mud', 'ICE') < at('street', 'ICE') * 0.9, 'mud / weather tires stop shorter on ice');
  assert.ok(at('mud', 'MUD') < at('street', 'MUD') * 0.9, 'and in mud');
  const wet = at('street', 'PAVEMENT', true);
  assert.ok(wet > at('street', 'PAVEMENT') * 1.05, 'the wet braking penalty is still there');
  assert.ok(wet < at('street', 'PAVEMENT') * 1.3, 'and is not applied twice');
});

check('size: bigger is heavier, taller geared, rides higher and handles worse', () => {
  for (const rig of RIGS) {
    for (const tread of TREADS) {
      const row = SIZES.map((size) => fit(rig, tireId(size, tread)));
      for (let i = 1; i < row.length; i++) {
        const [a, b] = [row[i - 1], row[i]];
        const why = `${rig} ${tread} ${SIZES[i - 1]} -> ${SIZES[i]}`;
        assert.ok(b.stats.totalWeight > a.stats.totalWeight, `${why} weight`);
        assert.ok(b.spec.liftFactor > a.spec.liftFactor, `${why} lift`);
        assert.ok(b.spec.handlingFactor < a.spec.handlingFactor, `${why} handling`);
        assert.ok(gearTable(b.spec)[0].torqueMult < gearTable(a.spec)[0].torqueMult, `${why} first gear pull`);
        for (const s of ['PAVEMENT', 'DIRT', 'MUD', 'ROCKS']) assert.equal(mechGripFor(b.spec, s), mechGripFor(a.spec, s), `${why}: no grip from size`);
      }
    }
  }
});

check('final drive keeps the four sizes apart with every gearbox', () => {
  const boxes = parts.PARTS_LIST.filter((p) => p.slot === 'transmission');
  for (const box of boxes) {
    const fd = SIZES.map((size) => {
      const build = structuredClone(BUILDS.ai_teal);
      build.parts.transmission = { uid: 'tb', partId: box.id, quality: 'HIGH', broken: false };
      build.parts.tires = { uid: 'tt', partId: tireId(size, 'rally'), quality: 'STANDARD', broken: false };
      return parts.computeBuildStats(build).mech.finalDrive;
    });
    for (let i = 0; i < SIZES.length; i++) {
      const want = fd[1] * TIRE_SIZES[SIZES[i]].finalDrive;
      assert.ok(Math.abs(fd[i] - want) < 1e-3, `${box.id} ${SIZES[i]}: ${fd[i]} is not clamped (want ${want})`);
    }
  }
});

check('no size and no tread is at least as good everywhere as another', () => {
  const surfaces = [['PAVEMENT'], ['PAVEMENT', true], ['DIRT_TRACK'], ['DIRT'], ['GRASS'], ['MUD'], ['ROCKS'], ['ICE']];
  for (const rig of RIGS) {
    const rows = ALL.map((t) => {
      const { spec, stats } = fit(rig, t.id);
      return {
        id: t.id,
        m: [...surfaces.map(([s, r]) => mechGripFor(spec, s, r)), spec.handlingFactor, spec.liftFactor, -stats.totalWeight,
          gearTable(spec)[0].torqueMult, -mechOf(spec, 'rollResist'), stats.wearArmor, stats.impactArmor],
      };
    });
    for (const a of rows) for (const b of rows) {
      if (a !== b) assert.ok(a.m.some((v, i) => v < b.m[i] - 1e-9), `${rig}: ${a.id} dominates ${b.id}`);
    }
  }
});

check('a race break takes the tread and leaves the size; repair restores the exact spec', () => {
  for (const id of ['tires_28_mud', 'tires_40']) {
    const { build, spec } = fit('ai_emerald', id);
    build.parts = { tires: build.parts.tires };
    const before = config.applyBuildToSpec(config.VEHICLES[0], parts.computeBuildStats(build));
    const racer = physics.createRacer(before, { x: 0, y: 0, heading: 0, t: 0 }, true, 0, 0, 'AUTO', { build, seed: 3 });
    physics.handleIntegrityDepleted(racer, [], 'impact');
    assert.ok(racer.brokenPartUids.includes('test_tires'), `${id} broke`);
    assert.equal(racer.spec.mechFinalDrive, before.mechFinalDrive, `${id} gearing stays`);
    assert.equal(racer.spec.mass, before.mass, `${id} weight stays`);
    assert.ok(mechGripFor(racer.spec, 'MUD') < mechGripFor(before, 'MUD'), `${id} loses its grip`);
    const again = fit('ai_emerald', id);
    assert.deepEqual(again.spec, spec, `${id} repaired`);
  }
});

check('same inputs, same result: every tire is deterministic over a mixed run', () => {
  const surface = (x) => (x < 120 ? 'PAVEMENT' : x < 260 ? 'DIRT' : x < 380 ? 'MUD' : 'ROCKS');
  const run = (id) => {
    const strip = makeStrip({ surface, isRain: true });
    const { racer } = spawnOnStrip(sim, fit('ai_emerald', id).build, strip);
    for (let i = 0; i < 240; i++) stepOnStrip(sim, racer, strip, { throttle: 1, steer: i % 60 < 20 ? 0.4 : 0 }, i);
    return [racer.x, racer.y, racer.vx, racer.vy, racer.heading, racer.integrity];
  };
  const seen = new Set();
  for (const { id } of ALL) {
    const a = run(id);
    assert.deepEqual(a, run(id), id);
    seen.add(a.join());
  }
  assert.equal(seen.size, 16, 'every tire drives differently');
});

console.log(`\n${passed} tire checks passed.`);
