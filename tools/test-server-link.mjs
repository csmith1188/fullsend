// Connection check and position reports: the reconnect countdown (ServerLink) with short timers,
// and what the server keeps of an open-world outing (reportCareerLocation, towHome,
// resumeCareerSession) on a throwaway database.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sqlite3 from 'sqlite3';
import { ServerLink, ServerLinkLostError, isConnectionError, RECONNECT_GRACE_MS } from '../public/src/server-link.js';
import { sanitizeCareer, sanitizeCareerLocation } from '../public/src/career-calendar.js';
import {
  loadPlayerSave, withUserLock, loadPlayerStateUnlocked, savePlayerStateUnlocked,
  reportCareerLocation, towHome, resumeCareerSession, advanceCareerDay,
} from '../server/player-service.mjs';

const ok = (what) => console.log(`  ok  ${what}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const httpError = (status) => Object.assign(new Error(`HTTP ${status}`), { status });

// --- ServerLink -------------------------------------------------------------------------------
assert.equal(RECONNECT_GRACE_MS, 30000);
assert.deepEqual([undefined, 401, 404, 500, 503].map((s) => isConnectionError({ status: s })), [true, false, false, true, true]);

function makeLink(opts = {}) {
  const log = [];
  const server = { up: true };
  const call = async () => { if (!server.up) throw new TypeError('Failed to fetch'); return 'answer'; };
  const link = new ServerLink({
    ping: call, graceMs: 400, retryMs: 30,
    onChange: (w) => log.push(w ? 'waiting' : 'back'),
    onLost: (reason) => log.push(`lost:${reason}`),
    ...opts,
  });
  return { link, server, log, call };
}

{
  const { link, server, log, call } = makeLink();
  assert.equal(await link.request(call), 'answer');
  assert.equal(await link.check(), true);
  assert.deepEqual(log, []);
  server.up = false;
  const pending = link.request(call);
  const second = link.request(call);
  await sleep(80);
  assert.equal(link.waiting, true);
  assert.equal(link.secondsLeft(), 1);
  server.up = true;
  assert.deepEqual(await Promise.all([pending, second]), ['answer', 'answer']);
  assert.deepEqual(log, ['waiting', 'back'], 'one countdown for both calls');
  ok('a call made while the server is away goes through once it is back');
}
{
  const { link, server, log, call } = makeLink();
  server.up = false;
  await assert.rejects(link.request(call), (e) => e instanceof ServerLinkLostError && e.reason === 'timeout');
  assert.deepEqual(log, ['waiting', 'back', 'lost:timeout']);
  server.up = true;
  assert.equal(await link.request(call), 'answer', 'usable again after the start screen');
  ok('the countdown runs out once, and the link works again afterwards');
}
{
  const { link, log } = makeLink();
  await assert.rejects(link.request(async () => { throw httpError(500); }), ServerLinkLostError);
  assert.equal(log.at(-1), 'lost:timeout');
  ok('a call that keeps failing runs out of time even though pings are answered');
}
{
  const { link, log } = makeLink();
  await assert.rejects(link.request(async () => { throw httpError(409); }), /409/);
  assert.deepEqual(log, []);
  await assert.rejects(link.request(async () => { throw httpError(401); }), (e) => e.reason === 'session');
  assert.deepEqual(log, ['lost:session']);
  ok('a refusal is an answer; an ended login goes straight out');
}
{
  const { link, log } = makeLink();
  let finish;
  const slow = link.request(() => new Promise((r) => { finish = r; }));
  link.lose('race');
  finish('late');
  await assert.rejects(slow, ServerLinkLostError);
  assert.deepEqual(log, ['lost:race']);
  const off = makeLink({ isActive: () => false });
  off.server.up = false;
  assert.equal(await off.link.check(), true);
  assert.deepEqual(off.log, []);
  ok('answers from before a loss are dropped, and guests are never checked');
}

// --- Server -----------------------------------------------------------------------------------
assert.deepEqual(sanitizeCareerLocation({ place: '<b>', townBroken: ['a', 'a', 3] }), { place: 'inn', inTown: false, dead: false, townBroken: ['a'] });
assert.equal(sanitizeCareer({ month: 6, day: 3 }).location.place, 'inn', 'older saves are at the Inn');
assert.equal(sanitizeCareer({ month: 6, day: 1, innHome: false }).location.place, 'garage');

const file = path.join(os.tmpdir(), `fullsend-link-${process.pid}.db`);
const raw = new sqlite3.Database(file);
const query = (fn, sql, params = []) => new Promise((resolve, reject) => {
  raw[fn](sql, params, function done(err, rows) {
    if (err) reject(err);
    else resolve(fn === 'run' ? { lastID: this.lastID, changes: this.changes } : rows);
  });
});
const db = {
  run: (s, p) => query('run', s, p),
  get: (s, p) => query('get', s, p),
  all: async (s, p) => (await query('all', s, p)) || [],
};
const USER = 1;
const broken = (save) => Object.values(save.builds[0].parts).flat().filter((p) => p && p.broken).map((p) => p.uid).sort();
const edit = (fn) => withUserLock(USER, async () => {
  const state = await loadPlayerStateUnlocked(db, USER);
  fn(state);
  return savePlayerStateUnlocked(db, USER, state);
});

/** A mended car on day 3, just driven out. Returns its id and two part uids. */
async function driveOut(hour = 10) {
  const save = await edit((state) => {
    for (const p of Object.values(state.builds[0].parts).flat()) if (p) { p.broken = false; delete p.fubar; }
    Object.assign(state.career, { month: 6, day: 3, hour, minute: 0, innHome: true, morningReport: null, awayFromGarage: false });
  });
  await reportCareerLocation(db, USER, { away: true, place: 'road', inTown: true });
  const uids = Object.values(save.builds[0].parts).flat().filter(Boolean).map((p) => p.uid).sort();
  return { buildId: save.builds[0].id, a: uids[0], b: uids[1] };
}

try {
  await new Promise((resolve, reject) => {
    raw.exec(fs.readFileSync(path.resolve('db/init.sql'), 'utf8'), (err) => (err ? reject(err) : resolve()));
  });
  await db.run('INSERT INTO users (id, username, formbar_id) VALUES (1, ?, ?)', ['Link', 9002]);
  await loadPlayerSave(db, USER);

  {
    const { buildId, a, b } = await driveOut();
    const damage = [{ buildId, uids: [a, b], townUids: [a] }];
    const res = await reportCareerLocation(db, USER, { away: true, place: 'road', damage });
    assert.ok(res.player, 'damage comes back with the new save');
    assert.equal((await reportCareerLocation(db, USER, { away: true, place: 'road', damage })).player, undefined, 'a repeat changes nothing');
    let save = await loadPlayerSave(db, USER);
    assert.deepEqual(broken(save), [a, b]);
    assert.deepEqual(save.career.location.townBroken, [a]);
    await reportCareerLocation(db, USER, { away: true, place: 'mark' });
    save = await loadPlayerSave(db, USER);
    assert.equal(save.career.location.place, 'mark');
    assert.deepEqual(save.career.location.townBroken, [a], 'a stop keeps the list');
    await reportCareerLocation(db, USER, { away: false, place: 'garage', damage });
    save = await loadPlayerSave(db, USER);
    assert.deepEqual(broken(save), [a, b], 'driving home repairs nothing');
    assert.deepEqual([save.career.awayFromGarage, save.career.location.place], [false, 'garage']);
    assert.equal((await resumeCareerSession(db, USER)).penalty, null);
    assert.equal((await loadPlayerSave(db, USER)).career.location.place, 'garage', 'a refresh at the garage stays at the garage');
    ok('breaks are saved as they happen and survive driving home and a refresh');
  }
  {
    const { buildId, a, b } = await driveOut();
    await reportCareerLocation(db, USER, { away: false, place: 'garage', mendTown: true, damage: [{ buildId, uids: [a, b], townUids: [a] }] });
    assert.deepEqual(broken(await loadPlayerSave(db, USER)), [b]);
    ok('bringing a wrecked partner home repairs only the town breaks');
  }
  {
    const { buildId, a, b } = await driveOut();
    await towHome(db, USER, { inTown: true, opId: 'blue', damage: [{ buildId, uids: [a, b], townUids: [a] }] });
    const save = await loadPlayerSave(db, USER);
    assert.deepEqual(broken(save), [b]);
    assert.deepEqual([save.career.hour, save.career.awayFromGarage, save.career.location.place], [10, false, 'garage']);
    ok('town tow: free, repairs the town breaks, saved at once');
  }
  {
    const { buildId, a } = await driveOut();
    const tow = { inTown: false, passTime: true, opId: 'red', damage: [{ buildId, uids: [a], townUids: [] }] };
    assert.equal((await towHome(db, USER, tow)).advancedDay, false);
    await edit((state) => { state.career.minute = 30; });
    assert.equal((await towHome(db, USER, tow)).advancedDay, false, 'sent again after a lost reply');
    const save = await loadPlayerSave(db, USER);
    assert.deepEqual([save.career.day, save.career.hour, save.career.location.place], [3, 21, 'garage']);
    assert.deepEqual(broken(save), [a]);
    const late = await towHome(db, USER, { ...tow, opId: 'red2' });
    assert.equal(late.advancedDay, true);
    assert.equal(late.player.career.location.place, 'inn');
    ok('red tow: 9 PM, damage kept, charged once per tow, past 9 PM ends at the Inn');
  }
  for (const gapMs of [5000, 3600000]) {
    const { buildId, a } = await driveOut();
    const now = Date.now();
    await reportCareerLocation(db, USER, { away: true, place: 'road', dead: true, damage: [{ buildId, uids: [a], townUids: [] }] }, { now });
    const res = await resumeCareerSession(db, USER, { now: now + gapMs });
    assert.deepEqual([res.penalty.kind, res.penalty.hours], ['tow', 11]);
    const save = await loadPlayerSave(db, USER);
    assert.deepEqual([save.career.day, save.career.hour, save.career.location.place], [3, 21, 'garage']);
    assert.deepEqual(broken(save), [a]);
  }
  ok('refreshing a wreck outside town is the red tow, however long it took');
  {
    await driveOut(22);
    await reportCareerLocation(db, USER, { away: true, place: 'road', dead: true });
    const res = await resumeCareerSession(db, USER);
    assert.equal(res.penalty.advancedDay, true);
    assert.deepEqual([res.player.career.day, res.player.career.location.place], [4, 'inn']);
    ok('after 9 PM it ends the day at the Inn');
  }
  {
    const { buildId, a, b } = await driveOut();
    await reportCareerLocation(db, USER, { away: true, place: 'road', inTown: true, dead: true, damage: [{ buildId, uids: [a, b], townUids: [a] }] });
    const res = await resumeCareerSession(db, USER);
    assert.equal(res.penalty.kind, 'refresh');
    assert.deepEqual([res.player.career.hour, broken(res.player)], [12, [b]]);
    ok('refreshing a wreck in town is the free tow plus the 2 hours');
  }
  {
    await driveOut();
    const res = await advanceCareerDay(db, USER);
    assert.deepEqual([res.player.career.awayFromGarage, res.player.career.location.place], [false, 'inn']);
    ok('a day that ends puts the player at the Inn');
  }
} finally {
  await new Promise((resolve) => raw.close(resolve));
  fs.rmSync(file, { force: true });
}
console.log('server link: ok');
