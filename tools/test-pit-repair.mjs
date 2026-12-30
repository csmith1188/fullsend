// Pit strip repair: a DEAD car whose Integrity reaches 100 on a pit strip gets one immobilizing part
// fixed and drops to 10, again and again until it can drive. Also: the repair reaches online clients
// and the career save.
//
//   node tools/test-pit-repair.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sqlite3 from 'sqlite3';
import { PARTS_CATALOG, REQUIRED_SLOTS, computeBuildStats, getPartsForSlot, immobilizingSlots } from '../public/src/parts-data.js';
import { VEHICLES, applyBuildToSpec, isVehicleDead } from '../public/src/config.js';
import { SURFACE_TYPES } from '../public/src/track-data.js';
import { PIT_REPAIR_INTEGRITY, createRacer, handleIntegrityDepleted, repairImmobilizingPart, stepRacerPhysics } from '../public/src/physics.js';
import { applySnapshotToRacer } from '../public/src/online-client.js';
import { loadServerTrack } from '../server/track-loader.mjs';
import { serializeRacerSnapshot } from '../server/race-room-core.mjs';
import { loadPlayerSave } from '../server/player-service.mjs';
import { commitRaceWreckDamage, settleLiveTimeTrialFinish, startTimeTrialSession } from '../server/race-settlement.mjs';

let passed = 0;
async function check(name, fn) {
  await fn();
  passed += 1;
  console.log(`  ok  ${name}`);
}

const DT = 1 / 60;
const track = loadServerTrack('canyon-rally');
let pit = null;
for (let y = 0; y < track.height && !pit; y += 2) {
  for (let x = 0; x < track.width && !pit; x += 2) {
    const on = (dx, dy) => track.getSurfaceAt(x + dx, y + dy) === SURFACE_TYPES.PIT_STRIP;
    if (on(0, 0) && on(4, 0) && on(-4, 0) && on(0, 4) && on(0, -4)) pit = { x, y };
  }
}
assert.ok(pit, 'canyon-rally has a pit strip');
let road = null;
for (const pt of track.spline) {
  if (track.getSurfaceAt(pt.x, pt.y) === SURFACE_TYPES.PAVEMENT) { road = { x: pt.x, y: pt.y }; break; }
}

const partFor = (slot, test = () => true) => getPartsForSlot(slot).find(test).id;
const AUTO = partFor('transmission', (p) => p.transmissionMode !== 'MANUAL');
const MANUAL = partFor('transmission', (p) => p.transmissionMode === 'MANUAL');
const drive = (mode) => partFor('drivetrain', (p) => p.drivetrainMode === mode);

function makeBuild(over = {}) {
  const parts = {};
  for (const { key } of REQUIRED_SLOTS) {
    parts[key] = { uid: `u_${key}`, partId: over[key] || partFor(key), quality: 'STANDARD', broken: false };
  }
  return { id: 'b1', name: 'TEST', chassisId: 'suv_4dr', chassisQuality: 'STANDARD', colorIdx: 1, drivetrainMigrated: true, drivetrainSlotMigrated: true, parts };
}
function makeRacer(build, { isPlayer = true, seed = 1 } = {}) {
  const spec = applyBuildToSpec(VEHICLES[0], computeBuildStats(build));
  const r = createRacer(spec, { x: pit.x, y: pit.y, heading: 0, t: 0 }, isPlayer, 0, track.getHeightAt(pit.x, pit.y), 'AUTO', { build, baseSpec: VEHICLES[0], seed });
  r.startedRace = true;
  return r;
}
/** Break exactly these slots through the real breakage path. */
function breakSlots(racer, slots) {
  for (const slot of slots) {
    const parts = Object.entries(racer.liveBuild.parts);
    const was = parts.map(([, p]) => p.broken);
    for (const [key, p] of parts) if (key !== slot) p.broken = true;
    racer.integrity = -1;
    handleIntegrityDepleted(racer, null);
    parts.forEach(([key, p], i) => { if (key !== slot) p.broken = was[i]; });
  }
  // The spec was built while the others were marked broken: rebuild it.
  racer.spec = applyBuildToSpec(VEHICLES[0], computeBuildStats(racer.liveBuild, { axleBrokenEnd: racer.axleBrokenEnd }));
  racer.brokenEvents.length = 0;
}
/** Hold the car at a spot for some seconds; returns the integrity left right after each repair. */
function hold(racer, seconds, spot = pit, rules = null) {
  const after = [];
  for (let i = 0; i < seconds * 60; i++) {
    Object.assign(racer, { x: spot.x, y: spot.y, vx: 0, vy: 0, speed: 0 });
    const n = racer.pitRepairs;
    stepRacerPhysics(racer, {}, track, DT, i * DT, [], 3, true, rules);
    if (racer.pitRepairs > n) after.push(racer.integrity);
  }
  return after;
}

console.log('Pit strip repair\n');

await check('immobilizingSlots agrees with the DEAD rule for every break combination', () => {
  const keys = ['engine', 'transmission', 'drivetrain', 'axles', 'steering', 'tires'];
  for (const transmission of [AUTO, MANUAL]) {
    for (const drivetrain of getPartsForSlot('drivetrain').map((p) => p.id)) {
      for (const end of [-1, 1]) {
        for (let mask = 0; mask < 1 << keys.length; mask++) {
          const b = makeBuild({ transmission, drivetrain });
          keys.forEach((k, i) => { b.parts[k].broken = Boolean(mask & (1 << i)); });
          const dead = isVehicleDead(computeBuildStats(b, { axleBrokenEnd: end }));
          assert.equal(immobilizingSlots(b, end).length > 0, dead, `${transmission} ${drivetrain} ${end} ${mask}`);
        }
      }
    }
  }
});

await check('one immobilizing part per full bar, then 10 integrity, until the car can drive', () => {
  const r = makeRacer(makeBuild({ transmission: AUTO }));
  breakSlots(r, ['engine', 'steering', 'transmission', 'tires', 'frontBrakes']);
  assert.ok(isVehicleDead(r.spec));
  const after = hold(r, 12);
  assert.deepEqual(after, [PIT_REPAIR_INTEGRITY, PIT_REPAIR_INTEGRITY, PIT_REPAIR_INTEGRITY]);
  assert.equal(PIT_REPAIR_INTEGRITY, 10);
  assert.equal(isVehicleDead(r.spec), false);
  assert.equal(r.stuckSteer, null);
  assert.equal(r.integrity, 100, 'keeps charging once it can drive');
  assert.deepEqual([...r.brokenPartUids].sort(), ['u_frontBrakes', 'u_tires'], 'other broken parts stay broken');
  assert.deepEqual([...r.pitRepairedUids].sort(), ['u_engine', 'u_steering', 'u_transmission']);
  assert.ok(r.brokenEvents.every((e) => e.repaired) && r.brokenEvents.length === 3);
});

await check('a driven axle end is repaired, a car that can still drive is not', () => {
  for (let seed = 1; seed <= 12; seed++) {
    const r = makeRacer(makeBuild({ drivetrain: drive('RWD') }), { seed });
    breakSlots(r, ['axles']);
    const dead = r.axleBrokenEnd === 1;
    assert.equal(isVehicleDead(r.spec), dead);
    assert.equal(hold(r, 4).length, dead ? 1 : 0);
    assert.equal(r.axleBrokenEnd, dead ? 0 : -1);
  }
});

await check('no repair off the strip, after the finish, or in the open world', () => {
  const off = makeRacer(makeBuild());
  breakSlots(off, ['engine']);
  off.integrity = 100;
  assert.equal(hold(off, 1, road).length, 0);
  const done = makeRacer(makeBuild());
  breakSlots(done, ['engine']);
  done.finished = true;
  assert.equal(repairImmobilizingPart(done), false);
  const world = makeRacer(makeBuild());
  breakSlots(world, ['engine']);
  assert.equal(hold(world, 4, pit, { pitRepair: false }).length, 0);
});

await check('an AI car waits for its repair on a strip and still forfeits elsewhere', () => {
  const onPit = makeRacer(makeBuild({ transmission: AUTO }), { isPlayer: false });
  breakSlots(onPit, ['engine', 'drivetrain', 'transmission']);
  assert.equal(hold(onPit, 10).length, 3);
  assert.equal(onPit.finished, false);
  const onRoad = makeRacer(makeBuild(), { isPlayer: false });
  breakSlots(onRoad, ['engine']);
  hold(onRoad, 4, road);
  assert.equal(onRoad.dnfReason != null && onRoad.finished, true);
});

await check('a repaired part can break again', () => {
  const r = makeRacer(makeBuild());
  breakSlots(r, ['engine']);
  hold(r, 3);
  assert.deepEqual(r.pitRepairedUids, ['u_engine']);
  breakSlots(r, ['engine']);
  assert.deepEqual(r.brokenPartUids, ['u_engine']);
  assert.deepEqual(r.pitRepairedUids, []);
});

await check('online clients wait for the server, then get the repaired car', () => {
  const build = makeBuild();
  const server = makeRacer(build);
  const client = makeRacer(build);
  client.deferPartBreakageToServer = true;
  const sync = () => applySnapshotToRacer(client, JSON.parse(JSON.stringify(serializeRacerSnapshot(server))));
  breakSlots(server, ['engine']);
  sync();
  assert.ok(client.spec.engineBroken && client.liveBuild.parts.engine.broken);
  assert.equal(hold(client, 3).length, 0);
  assert.equal(hold(server, 3).length, 1);
  sync();
  assert.equal(isVehicleDead(client.spec), false);
  assert.equal(client.liveBuild.parts.engine.broken, false);
  assert.equal(client.spec.powerFactor, server.spec.powerFactor);
  assert.deepEqual(client.brokenPartUids, []);
});

await check('the career save keeps a pit repair and the rest of the damage', async () => {
  const file = path.join(os.tmpdir(), `fullsend-pit-${process.pid}-${Date.now()}.db`);
  const raw = new sqlite3.Database(file);
  const p = (m) => (sql, params = []) => new Promise((res, rej) => raw[m](sql, params, function done(e, v) { if (e) rej(e); else res(m === 'run' ? { lastID: this.lastID, changes: this.changes } : v); }));
  const db = { run: p('run'), get: p('get'), all: p('all') };
  try {
    await new Promise((res, rej) => raw.exec(fs.readFileSync(new URL('../db/init.sql', import.meta.url), 'utf8'), (e) => (e ? rej(e) : res())));
    await db.run('INSERT INTO users (id, username, formbar_id) VALUES (1, ?, ?)', ['PitTest', 9001]);
    const start = await startTimeTrialSession(db, { userId: 1, mapId: 'canyon-rally', weather: 'clear', player2Active: false, clientRequestId: 'pit' });
    assert.equal(start.ok, true, start.error);
    const partsOf = async () => { const s = await loadPlayerSave(db, 1); return s.builds[s.activeBuildIdx].parts; };
    const { engine, tires } = await partsOf();
    const raceId = start.data.raceId;
    const mid = await commitRaceWreckDamage(db, { userId: 1, mode: 'TIME_TRIAL', raceId, brokenPartUids: [engine.uid, tires.uid] });
    assert.equal(mid.ok, true, mid.error);
    assert.equal((await partsOf()).engine.broken, true);
    const fin = await settleLiveTimeTrialFinish(db, {
      userId: 1, playerName: 'PitTest', raceId,
      terminalResult: {
        raceId, round: 0, terminalTick: 360, raceTime: 6, mode: 'TIME_TRIAL', reason: 'COMPLETE', standings: [], p2: null,
        p1: { id: 'P1', playerNum: 1, finished: true, exploded: false, dnfReason: null, finishTime: 6, bestLapTime: 6, rank: 1, brokenPartUids: [tires.uid], pitRepairedUids: [engine.uid] },
      },
    });
    assert.equal(fin.ok, true, fin.error);
    assert.deepEqual(fin.data.brokenParts.map((b) => b.uid), [tires.uid]);
    const saved = await partsOf();
    assert.deepEqual([saved.engine.broken, saved.tires.broken], [false, true]);
  } finally {
    await new Promise((res) => raw.close(res));
    fs.rmSync(file, { force: true });
  }
});

assert.ok(PARTS_CATALOG[AUTO]);
console.log(`\n${passed} pit repair checks passed.`);
process.exit(0);
