// Combined suspension and axles: each part equals the old front + rear pair, saves convert (front
// stays installed, rear goes to the inventory), and a break takes one end, once.
//
//   node tools/test-combined-parts.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import {
  PARTS_CATALOG, QUALITIES, REQUIRED_SLOTS, computeBuildStats, getAdjustedEffects, getAllInstalledParts, getPartsForSlot,
} from '../public/src/parts-data.js';
import { adjustMechBlock } from '../public/src/sim/mech-profile.js';
import { VEHICLES, applyBuildToSpec } from '../public/src/config.js';
import { createRacer, handleIntegrityDepleted, syncRacerBrokenParts, clearRepairedEnds } from '../public/src/physics.js';
import { applySnapshotToRacer } from '../public/src/online-client.js';
import { convertLegacySave } from '../server/legacy-parts.mjs';
import { loadPlayerSave } from '../server/player-service.mjs';
import * as roomCore from '../server/race-room-core.mjs';

let passed = 0;
async function check(name, fn) {
  await fn();
  passed += 1;
  console.log(`  ok  ${name}`);
}

// The parts as they were, [front, rear].
const OLD = {
  suspension_leaf: [[260, 165, { handling: -2, lift: 2, wearArmor: 1, impactArmor: 1 }, { damping: 1.1 }], [260, 165, { handling: -1, lift: 2, wearArmor: 1, impactArmor: 1 }, { damping: 1.1 }]],
  suspension_spring_shocks: [[480, 145, { lift: 2, wearArmor: 1 }], [480, 145, { lift: 2, wearArmor: 1 }]],
  suspension_coilovers: [[700, 115, { handling: 2, lift: -1 }, { travel: -3, damping: 1.05 }], [720, 115, { handling: 2, lift: -1 }, { travel: -3, damping: 1.05 }]],
  suspension_bypass: [[1080, 155, { handling: 1, lift: 3, wearArmor: 1 }, { travel: 5, damping: 0.85 }], [1100, 155, { handling: 1, lift: 3, wearArmor: 1 }, { travel: 5, damping: 0.85 }]],
  axles_independent: [[620, 110, { handling: 2, lift: -1 }], [640, 120, { handling: 2, lift: -1 }]],
  axles_straight: [[440, 250, { lift: 1, wearArmor: 1 }], [460, 270, { lift: 1, wearArmor: 1 }]],
  axles_heavy: [[780, 440, { handling: -1, lift: 1, wearArmor: 2, impactArmor: 1 }], [800, 460, { handling: -1, lift: 1, wearArmor: 2, impactArmor: 1 }]],
};
const near = (a, b, eps, msg) => assert.ok(Math.abs(a - b) <= eps, `${msg}: ${a} vs ${b}`);

const p = (partId, uid = partId, extra = {}) => ({ uid, partId, quality: 'STANDARD', broken: false, ...extra });
function makeBuild(over = {}) {
  const parts = {};
  for (const slot of REQUIRED_SLOTS) parts[slot.key] = p(getPartsForSlot(slot.key)[0].id, `u_${slot.key}`);
  return { id: 'b1', name: 'TEST', chassisId: 'suv_4dr', chassisQuality: 'STANDARD', colorIdx: 1, drivetrainMigrated: true, drivetrainSlotMigrated: true, parts: { ...parts, ...over } };
}
function makeRacer(build, seed = 1) {
  const spec = applyBuildToSpec(VEHICLES[0], computeBuildStats(build));
  return createRacer(spec, { x: 0, y: 0, heading: 0, t: 0 }, true, 0, 0, 'AUTO', { build, baseSpec: VEHICLES[0], seed });
}
/** Every other part already broken, so the next break must hit `slotKey`. */
function breakOnly(racer, slotKey) {
  for (const [key, val] of Object.entries(racer.liveBuild.parts)) if (key !== slotKey) val.broken = true;
  racer.integrity = -1;
  handleIntegrityDepleted(racer, null);
  for (const [key, val] of Object.entries(racer.liveBuild.parts)) if (key !== slotKey) val.broken = false;
}

console.log('Combined suspension and axles\n');

await check('each combined part is its old front + rear pair, at every quality', () => {
  assert.equal(REQUIRED_SLOTS.length, 9);
  for (const [id, [front, rear]] of Object.entries(OLD)) {
    const def = PARTS_CATALOG[id];
    assert.equal(def.baseCost, front[0] + rear[0], `${id} cost`);
    assert.equal(def.weight, front[1] + rear[1], `${id} weight`);
    for (const q of Object.keys(QUALITIES)) {
      const now = getAdjustedEffects(def.effects, q, def.intrinsic);
      const halves = [front, rear].map((h) => getAdjustedEffects(h[2], q, def.intrinsic));
      for (const stat of new Set([...Object.keys(now), ...Object.keys(halves[0])])) {
        near(now[stat] || 0, (halves[0][stat] || 0) + (halves[1][stat] || 0), 1e-9, `${id} ${q} ${stat}`);
      }
      const pos = QUALITIES[q].posMult;
      const mech = adjustMechBlock(def.mech, pos);
      const m = [front, rear].map((h) => adjustMechBlock(h[3], pos));
      near(mech.travel || 0, (m[0].travel || 0) + (m[1].travel || 0), 1e-9, `${id} ${q} travel`);
      // Quality scales one combined deviation instead of two halves: under 2% apart, and exact unscaled.
      near(mech.damping || 1, (m[0].damping || 1) * (m[1].damping || 1), 0.02, `${id} ${q} damping`);
      near(def.mech?.damping || 1, (front[3]?.damping || 1) * (rear[3]?.damping || 1), 1e-9, `${id} catalog damping`);
      const half = adjustMechBlock(def.mech, pos, 'half');
      if (def.mech?.damping < 1) near(half.damping, m[0].damping, 0.01, `${id} ${q} one end's damping`);
    }
  }
});

await check('saves: front stays installed, rear goes to the inventory; idempotent', () => {
  const legacy = (parts) => { const b = makeBuild(parts); delete b.parts.suspension; delete b.parts.axles; return b; };
  const builds = [
    legacy({ frontSuspension: p('front_coilovers', 'fs', { quality: 'HIGH' }), rearSuspension: p('rear_leaf', 'rs', { broken: true }), frontAxle: p('front_axle_heavy', 'fa', { broken: true }), rearAxle: p('rear_axle_straight', 'ra') }),
    legacy({ rearSuspension: p('rear_bypass', 'rs2'), frontAxle: null, rearAxle: null }),
  ];
  const inventory = [p('front_bypass', 'i1', { listedForSale: true }), p('rear_axle_independent', 'i2', { broken: true }), p('tires_32', 'i3')];
  const career = { pendingShipments: [
    { id: 's1', kind: 'part', payload: p('rear_spring_shocks', 'sp') },
    { id: 's2', kind: 'chassis', payload: legacy({ frontSuspension: p('front_leaf', 'cf'), rearSuspension: p('rear_leaf', 'cr') }) },
  ] };
  const before = JSON.stringify({ builds, inventory, career });
  const out = convertLegacySave({ builds, inventory, career });
  assert.equal(JSON.stringify({ builds, inventory, career }), before, 'input untouched');
  assert.equal(out.changed, true);
  assert.deepEqual(out.builds[0].parts.suspension, p('suspension_coilovers', 'fs', { quality: 'HIGH' }));
  assert.deepEqual(out.builds[0].parts.axles, p('axles_heavy', 'fa', { broken: true }), 'a broken front stays installed');
  assert.deepEqual(out.builds[1].parts.suspension, p('suspension_bypass', 'rs2'), 'a lone rear stays on the car');
  assert.equal('axles' in out.builds[1].parts, false);
  assert.deepEqual(out.inventory, [
    p('suspension_bypass', 'i1', { listedForSale: true }), p('axles_independent', 'i2', { broken: true }), p('tires_32', 'i3'),
    p('suspension_leaf', 'rs', { broken: true }), p('axles_straight', 'ra'), p('suspension_leaf', 'cr'),
  ]);
  assert.equal(out.career.pendingShipments[0].payload.partId, 'suspension_spring_shocks');
  assert.equal(out.career.pendingShipments[1].payload.parts.suspension.uid, 'cf');
  const again = convertLegacySave(out);
  assert.equal(again.changed, false);
  assert.deepEqual([again.builds, again.inventory, again.career], [out.builds, out.inventory, out.career]);
});

await check('an unconverted save loads through the server, over the garage limit, and is stored converted', async () => {
  const sqlite3 = createRequire(import.meta.url)('sqlite3');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fs-combined-'));
  const raw = new sqlite3.Database(path.join(dir, 't.db'));
  const db = {
    run: (sql, a = []) => new Promise((res, rej) => raw.run(sql, a, function (e) { e ? rej(e) : res(this); })),
    get: (sql, a = []) => new Promise((res, rej) => raw.get(sql, a, (e, r) => (e ? rej(e) : res(r)))),
    all: (sql, a = []) => new Promise((res, rej) => raw.all(sql, a, (e, r) => (e ? rej(e) : res(r)))),
  };
  try {
    await new Promise((res, rej) => raw.exec(fs.readFileSync(new URL('../db/init.sql', import.meta.url), 'utf8'), (e) => (e ? rej(e) : res())));
    await db.run("INSERT INTO users (id, username) VALUES (1, 'x')");
    const build = makeBuild({ frontSuspension: p('front_coilovers', 'fs'), rearSuspension: p('rear_leaf', 'rs'), frontAxle: p('front_axle_straight', 'fa'), rearAxle: p('rear_axle_straight', 'ra') });
    delete build.parts.suspension;
    delete build.parts.axles;
    const full = [1, 2, 3, 4].map((i) => p('tires_32', `t${i}`)); // 8 + 4 = the one bay's 12 spaces
    await db.run('INSERT INTO player_saves (user_id, builds_json, inventory_json) VALUES (1, ?, ?)', [JSON.stringify([build]), JSON.stringify(full)]);
    const state = await loadPlayerSave(db, 1);
    assert.equal(state.garageBays, 1);
    assert.equal(state.builds[0].parts.suspension.partId, 'suspension_coilovers');
    assert.equal(computeBuildStats(state.builds[0]).isRaceReady, true);
    assert.deepEqual(state.inventory.map((i) => i.uid), ['t1', 't2', 't3', 't4', 'rs', 'ra']);
    const row = await db.get('SELECT builds_json, inventory_json FROM player_saves WHERE user_id = 1');
    assert.doesNotMatch(row.builds_json + row.inventory_json, /"(front|rear)_(axle|leaf|coil)/);
  } finally {
    await new Promise((res) => raw.close(res));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

await check('axle break: one end, seeded, with the old effect on every drive mode', () => {
  const expected = {
    drivetrain_fwd: { '-1': [null, true], 1: ['FWD', false] },
    drivetrain_rwd: { '-1': ['RWD', false], 1: [null, true] },
    drivetrain_awd: { '-1': ['RWD', false], 1: ['FWD', false] },
    drivetrain_4wd_tcase: { '-1': ['RWD', false], 1: ['FWD', false] },
    drivetrain_4wd_select: { '-1': ['RWD', false], 1: ['FWD', false] },
  };
  for (const [driveId, byEnd] of Object.entries(expected)) {
    const seen = new Set();
    for (let seed = 1; seed <= 40; seed++) {
      const build = makeBuild({ drivetrain: p(driveId), axles: p('axles_heavy', 'ax') });
      const a = makeRacer(build, seed);
      const b = makeRacer(build, seed);
      breakOnly(a, 'axles');
      breakOnly(b, 'axles');
      assert.equal(a.axleBrokenEnd, b.axleBrokenEnd, 'same seed, same end');
      const end = a.axleBrokenEnd;
      assert.ok(end === -1 || end === 1);
      seen.add(end);
      assert.match(a.brokenEvents[0].detail, end < 0 ? /^FRONT/ : /^REAR/);
      const st = computeBuildStats(a.liveBuild, { axleBrokenEnd: end });
      const [mode, dead] = byEnd[end];
      assert.equal(st.noPowerOutput, dead, `${driveId} end ${end}`);
      if (mode) assert.equal(st.drivetrainMode, mode, `${driveId} end ${end}`);
      assert.equal(st.wearArmor, 0);
      // One of the two ends still gives its bonuses; the drawbacks stay.
      const base = computeBuildStats(build).totals;
      near(st.totals.impactArmor, base.impactArmor - 0.5 * PARTS_CATALOG.axles_heavy.effects.impactArmor * QUALITIES.STANDARD.posMult, 1e-9, 'half the impact armour');
      near(st.totals.handling, base.handling, 1e-9, 'drawback kept');
      // Practice and the open world: a car that starts broken rolls its end and drives accordingly.
      const start = makeRacer(a.liveBuild, seed);
      assert.equal(start.spec.drivetrainMode, byEnd[start.axleBrokenEnd][0] || start.spec.baseDrivetrainMode || start.spec.drivetrainMode);
      assert.equal(start.spec.noPowerOutput, byEnd[start.axleBrokenEnd][1]);
    }
    assert.equal(seen.size, 2, `${driveId}: both ends come up`);
  }
  const none = makeBuild();
  delete none.parts.axles;
  assert.equal(computeBuildStats(none).noPowerOutput, true, 'no axles, no drive');
});

await check('suspension break: one end, no Lift or Lift Armor, half the other bonuses', () => {
  const seen = new Set();
  for (let seed = 1; seed <= 40; seed++) {
    const build = makeBuild({ suspension: p('suspension_bypass', 'su') });
    const r = makeRacer(build, seed);
    breakOnly(r, 'suspension');
    seen.add(r.suspensionBrokenEnd);
    const st = computeBuildStats(r.liveBuild);
    assert.equal(st.liftNorm, 0);
    assert.equal(st.liftArmor, 0);
    const intact = computeBuildStats(build);
    near(st.totals.handling, intact.totals.handling - 0.5 * PARTS_CATALOG.suspension_bypass.effects.handling * QUALITIES.STANDARD.posMult, 1e-9, 'half the handling');
    assert.ok(intact.mech.damping < 1);
    near(st.mech.damping, Math.sqrt(intact.mech.damping), 1e-6, 'one end still damps');
    assert.ok(r.brokenPartLabels.includes(r.suspensionBrokenEnd < 0 ? 'SUSP. (FRONT)' : 'SUSP. (REAR)'));
  }
  assert.deepEqual([...seen].sort(), [-1, 1]);
});

await check('neither can break twice; repair forgets the end', () => {
  for (let seed = 1; seed <= 30; seed++) {
    const r = makeRacer(makeBuild(), seed);
    for (let i = 0; i < 40 && !r.exploded; i++) {
      r.integrity = -1;
      handleIntegrityDepleted(r, null);
    }
    assert.equal(r.exploded, true);
    const slots = r.brokenEvents.map((e) => e.slotKey);
    assert.equal(slots.filter((s) => s === 'suspension').length, 1);
    assert.equal(slots.filter((s) => s === 'axles').length, 1);
    assert.equal(slots.length, getAllInstalledParts(r.liveBuild).length);
    r.liveBuild.parts.axles.broken = false;
    clearRepairedEnds(r);
    assert.equal(r.axleBrokenEnd, 0);
    assert.notEqual(r.suspensionBrokenEnd, 0);
  }
});

await check('online client rebuilds the same car from the server snapshot', () => {
  const serialize = roomCore.serializeRacerSnapshot;
  assert.equal(typeof serialize, 'function');
  for (let seed = 1; seed <= 10; seed++) {
    const build = makeBuild({ drivetrain: p('drivetrain_awd') });
    const server = makeRacer(build, seed);
    const client = makeRacer(build, 999);
    breakOnly(server, 'axles');
    const uids = server.brokenPartUids;
    server.brokenPartUids = [];
    syncRacerBrokenParts(server, uids); // breakOnly left a spec with everything broken
    const snap = JSON.parse(JSON.stringify({ ...serialize(server), brokenPartUids: server.brokenPartUids }));
    applySnapshotToRacer(client, snap);
    assert.equal(client.axleBrokenEnd, server.axleBrokenEnd);
    assert.equal(client.spec.drivetrainMode, server.axleBrokenEnd < 0 ? 'RWD' : 'FWD');
    assert.equal(client.spec.frontAxleBroken, server.axleBrokenEnd < 0);
    assert.equal(client.spec.handlingFactor, applyBuildToSpec(VEHICLES[0], computeBuildStats(server.liveBuild, { axleBrokenEnd: server.axleBrokenEnd })).handlingFactor);
  }
});

console.log(`\n${passed} combined part checks passed.`);
