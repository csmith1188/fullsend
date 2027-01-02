// Split-screen races on the live race server: both cars follow the server (contacts, finish),
// each player keeps driving after their own finish until the judges review, when the AI takes both cars, and both cars keep
// their damage however the race ends. The tournament backup pick works for either player.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sqlite3 from 'sqlite3';

process.env.SILENCE_RACE_AUDIT_LOGS = '1';

import { OnlineClient } from '../public/src/online-client.js';
import { handleIntegrityDepleted } from '../public/src/physics.js';
import { PrivateRaceRoom } from '../server/private-race-room.mjs';
import { startContestSession, startTournamentSession, selectTournamentBackupBuild } from '../server/race-settlement.mjs';
import {
  makeStarterBuild, loadPlayerSave, withUserLock, loadPlayerStateUnlocked, savePlayerStateUnlocked,
} from '../server/player-service.mjs';
import { setCareerDay } from './test-support/career-day.mjs';

const file = path.join(os.tmpdir(), `fullsend-split-${process.pid}.db`);
const raw = new sqlite3.Database(file);
const call = (fn, sql, params = []) => new Promise((resolve, reject) => {
  raw[fn](sql, params, function done(err, rows) {
    if (err) reject(err);
    else resolve(fn === 'run' ? { lastID: this.lastID, changes: this.changes } : rows);
  });
});
const db = {
  run: (s, p) => call('run', s, p),
  get: (s, p) => call('get', s, p),
  all: async (s, p) => (await call('all', s, p)) || [],
};
await new Promise((resolve, reject) => {
  raw.exec(fs.readFileSync(path.resolve('db/init.sql'), 'utf8'), (err) => (err ? reject(err) : resolve()));
});
const ok = (what) => console.log(`  ok  ${what}`);

const roomFor = (data, id, round = 0) => {
  const sent = [];
  const ws = { readyState: 1, send: (m) => sent.push(JSON.parse(m)) };
  const room = new PrivateRaceRoom({
    id, round, descriptor: data.descriptor, userId: 1, ws, username: 'Split',
    dbGet: db.get, dbRun: db.run, dbAll: db.all, onClose: () => {},
  });
  room.phase = 'RACING';
  return { room, sent, ws };
};
const snapshotFrom = ({ room, sent }) => {
  sent.length = 0;
  room._broadcastSnapshot();
  return sent.find((m) => m.type === 'state_snapshot');
};
const brokenIn = (save, name) => {
  const build = save.builds.find((b) => b.name === name);
  return Object.values(build.parts || {}).flat().filter((p) => p && p.broken).map((p) => p.uid);
};

try {
  await db.run('INSERT INTO users (id, username, formbar_id) VALUES (1, ?, ?)', ['Split', 9001]);
  await loadPlayerSave(db, 1);
  await withUserLock(1, async () => {
    const st = await loadPlayerStateUnlocked(db, 1);
    st.money = 100000;
    st.builds = ['P1 CAR', 'P2 CAR', 'SPARE CAR'].map((name) => Object.assign(makeStarterBuild(), { name }));
    st.activeBuildIdx = 0;
    await savePlayerStateUnlocked(db, 1, st);
  });
  const contest = (tag) => startContestSession(db, {
    userId: 1, cupId: 'green-circle', classId: 'LOW', player2Active: true, player2BuildIdx: 1, clientRequestId: tag,
  });

  // --- The client follows the server for both cars ---
  await setCareerDay(db, 1, 'contest');
  const c1 = await contest('split-1');
  assert.equal(c1.ok, true, c1.error);
  {
    const live = roomFor(c1.data, c1.data.contestId);
    const mirror = roomFor(c1.data, c1.data.contestId); // stands in for the browser's own cars
    const { sim } = live.room;
    const inputs = [];
    const client = new OnlineClient();
    client.connected = true;
    client.privateRaceId = c1.data.contestId;
    client.yourRacerId = 'P1';
    client._send = (m) => { if (m.type === 'input') inputs.push(m.racerId); };
    client.inputReader = () => ({ throttle: 1 });
    client.inputReaderP2 = () => ({ throttle: 1 });
    const local = mirror.room.sim;
    const sync = () => {
      client._handleMessage(snapshotFrom(live));
      client.reconcileLocalPlayer(local.p1, sim.track, sim.totalLaps ?? 3, 'P1');
      client.reconcileLocalPlayer(local.p2, sim.track, sim.totalLaps ?? 3, 'P2');
    };

    // The server shoved Player 2 (a car or a boulder hit it).
    sim.p2.x += 30;
    sim.p2.integrity = 71;
    sync();
    assert.ok(Math.hypot(local.p2.x - sim.p2.x, local.p2.y - sim.p2.y) < 1, 'P2 moves where the server put it');
    assert.equal(Math.round(local.p2.integrity), 71, 'P2 takes the contact damage');
    ok('Player 2 takes server contacts from the same snapshot as Player 1');

    sim.p1.finished = true;
    sync();
    inputs.length = 0;
    client._pumpInput();
    assert.deepEqual(inputs, ['P1', 'P2'], 'P1 can still drive after finishing while P2 races');
    assert.equal(local.p2.finished, false);
    sim.p2.finished = true;
    sync();
    assert.equal(local.p2.finished, true, 'P2 finish reaches the client');
    inputs.length = 0;
    client._pumpInput();
    assert.deepEqual(inputs, ['P1', 'P2'], 'Both cars keep driving after finishing until the judges review');
    live.room.phase = 'FINISHING';
    sync();
    inputs.length = 0;
    client._pumpInput();
    assert.deepEqual(inputs, [], 'Neither player drives during the judges review');
    sim.p2.x -= 30; // back on the road after the shove above
    const from = [sim.p1, sim.p2].map((r) => ({ x: r.x, y: r.y }));
    for (let i = 0; i < 240; i++) live.room._stepFixed(1 / 60);
    [sim.p1, sim.p2].forEach((r, i) => assert.ok(Math.hypot(r.x - from[i].x, r.y - from[i].y) > 20, `the AI drives P${i + 1}`));
    ok('The AI drives both cars during the judges review');
    live.room.phase = 'RACING';
    ok('Player 2 keeps driving after Player 1 is done, and both keep driving after finishing');

    sim.p1.finished = false;
    sync();
    inputs.length = 0;
    client._pumpInput();
    assert.deepEqual(inputs, ['P1', 'P2'], 'P1 still drives after P2 finished');
    ok('Player 1 keeps driving after Player 2 is done');
    live.room.close();
    mirror.room.close();
  }

  // --- Both cars keep their damage on a forfeit ---
  await setCareerDay(db, 1, 'contest');
  const c2 = await contest('split-2');
  assert.equal(c2.ok, true, c2.error);
  {
    const live = roomFor(c2.data, c2.data.contestId);
    const { sim } = live.room;
    for (const r of [sim.p1, sim.p2]) {
      r.integrity = -1;
      handleIntegrityDepleted(r, []);
      assert.equal(r.brokenPartUids.length, 1);
    }
    const [u1] = sim.p1.brokenPartUids;
    const [u2] = sim.p2.brokenPartUids;
    live.room._emitBrokenPartEvents();
    const alerts = live.sent.filter((m) => m.type === 'part_broken');
    assert.deepEqual(alerts.map((m) => m.racerId).sort(), ['P1', 'P2'], 'each player gets their own alert');
    live.room.handleForfeit(live.ws);
    // The server simulates the rest of the field first, which is slow on a busy machine.
    for (let i = 0; i < 3600 && !live.room.receipt; i++) await new Promise((r) => setTimeout(r, 25));
    assert.equal(live.room.settlementStatus, 'SETTLED', JSON.stringify(live.room.receipt));
    live.room.close();
    const save = await loadPlayerSave(db, 1);
    assert.deepEqual(brokenIn(save, 'P1 CAR'), [u1]);
    assert.deepEqual(brokenIn(save, 'P2 CAR'), [u2]);
    assert.deepEqual(live.room.receipt.brokenParts.map((p) => p.playerNum).sort(), [1, 2]);
    ok('a forfeit keeps both cars\' broken parts, labelled by player');
  }

  // --- Tournament backups for either player ---
  await withUserLock(1, async () => {
    const st = await loadPlayerStateUnlocked(db, 1);
    for (const b of st.builds) for (const p of Object.values(b.parts).flat()) if (p) p.broken = false;
    st.builds.push(Object.assign(makeStarterBuild(), { name: 'SPARE 2' }));
    await savePlayerStateUnlocked(db, 1, st);
  });
  await setCareerDay(db, 1, 'tournament');
  const t = await startTournamentSession(db, {
    userId: 1, cupId: 'green-circle', classId: 'LOW', player2Active: true, player2BuildIdx: 1, clientRequestId: 'split-t',
  });
  assert.equal(t.ok, true, t.error);
  {
    const pick = (buildIdx, playerNum) => selectTournamentBackupBuild(db, {
      userId: 1, tournamentId: t.data.tournamentId, buildIdx, playerNum,
    });
    const builds = (await loadPlayerSave(db, 1)).builds;
    const row = async () => JSON.parse((await db.get(
      `SELECT descriptor_json FROM race_sessions WHERE mode = 'TOURNAMENT' AND race_id = ?`, [t.data.tournamentId]
    )).descriptor_json);
    assert.equal((await pick(0, 2)).code, 'SAME_VEHICLE');
    const two = await pick(2, 2);
    assert.equal(two.ok, true, two.error);
    assert.equal((await row()).p2Build.id, builds[2].id);
    assert.equal((await row()).p1Build.id, builds[0].id);
    assert.equal((await loadPlayerSave(db, 1)).activeBuildIdx, 0, 'P2\'s pick leaves P1\'s active car alone');
    assert.equal((await pick(2, 1)).code, 'SAME_VEHICLE');
    const one = await pick(3, 1);
    assert.equal(one.ok, true, one.error);
    assert.equal((await row()).p1Build.id, builds[3].id);
    assert.equal((await row()).p2Build.id, builds[2].id);
    ok('either player can switch to a backup car, never the other player\'s');
  }
  console.log('Split-screen race tests passed.');
} finally {
  await new Promise((r) => raw.close(r));
  fs.rmSync(file, { force: true });
}
process.exit(0);
