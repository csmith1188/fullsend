// The judges review on a real contest: the real page in headless Chrome, the real /api routes and the
// real race server on a throwaway database. The AI drives the player's car behind the solid modal,
// held Tab still shows the standings, and the results screen opens when the result is saved.
// Run: node tools/test-judges-review.mjs [--out <dir>]   --out saves the pictures

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import sqlite3 from 'sqlite3';
import { startGameServer, launchBrowser } from './test-support/game-browser.mjs';
import { setCareerDay } from './test-support/career-day.mjs';
import { loadPlayerStateUnlocked, savePlayerStateUnlocked, makeStarterBuild, withUserLock } from '../server/player-service.mjs';
import { PrivateRaceRoom } from '../server/private-race-room.mjs';
import { attachOnlineServer } from '../server/online-server.mjs';

const outArg = process.argv.indexOf('--out');
const OUT = outArg > 0 ? path.resolve(process.argv[outArg + 1]) : null;
if (OUT) fs.mkdirSync(OUT, { recursive: true });

const require = createRequire(import.meta.url);
const userId = 1;
const dbFile = path.join(os.tmpdir(), `fullsend-judges-${process.pid}.db`);
const raw = new sqlite3.Database(dbFile);
const call = (method) => (sql, params = []) => new Promise((resolve, reject) => {
  raw[method](sql, params, function done(err, rows) { if (err) reject(err); else resolve(method === 'run' ? this : rows); });
});
const db = { db: raw, run: call('run'), get: call('get'), all: call('all') };
await new Promise((resolve, reject) => raw.exec(fs.readFileSync(path.resolve('db/init.sql'), 'utf8'), (err) => (err ? reject(err) : resolve())));
const dbModule = require.resolve('../lib/db.js');
require.cache[dbModule] = { id: dbModule, filename: dbModule, loaded: true, exports: db };
process.env.LIVE_AUTHORITY_CONTEST = '1';
const api = require('../routes/api.js');

await db.run('INSERT INTO users (id, username, formbar_id) VALUES (1, ?, ?)', ['TestTeacher', 1001]);
await withUserLock(userId, async () => {
  const state = await loadPlayerStateUnlocked(db, userId);
  state.builds = [makeStarterBuild()];
  state.activeBuildIdx = 0;
  state.money = 50000;
  state.career = { ...state.career, sponsorSeen: true };
  await savePlayerStateUnlocked(db, userId, state);
});
await setCareerDay(db, userId, 'contest');

// The live room, and a gate that keeps the judges reviewing until the checks are done.
let room = null;
let release;
const gate = new Promise((resolve) => { release = resolve; });
const step = PrivateRaceRoom.prototype._stepFixed;
PrivateRaceRoom.prototype._stepFixed = function stepFixed(dt) { room = this; return step.call(this, dt); };
const build = PrivateRaceRoom.prototype._buildOfficialTerminalResult;
PrivateRaceRoom.prototype._buildOfficialTerminalResult = async function held() {
  const result = await build.call(this);
  await gate;
  return result;
};

const session = { userId, user: 'TestTeacher', verifiedAuth: true, save: (done) => done && done() };
const server = await startGameServer({ api: (req, res, next) => { req.session = session; res.locals.isTeacher = true; api(req, res, next); } });
attachOnlineServer({
  server: server.server,
  sessionMiddleware: (req, res, next) => { req.session = session; next(); },
  dbGet: db.get, dbRun: db.run, dbAll: db.all,
});
// app.js answers the login socket; unanswered, Chrome would hold the race socket behind it.
server.server.on('upgrade', (req, socket) => { if (!req.url.startsWith('/ws/online')) socket.destroy(); });
const b = await launchBrowser({ width: 960, height: 540 });
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const state = (expr) => b.evalJs(`(() => { const s = window.__FULL_SEND__.state; return ${expr}; })()`);
const press = (type, code, key) => b.send('Input.dispatchKeyEvent', { type, code, key });
const shot = (name) => (OUT ? b.screenshot(path.join(OUT, `${name}.png`)) : null);
/** Alpha of the HUD canvas at a share of its width and height: 255 is solid. */
const hudAlpha = (fx, fy) => b.evalJs(`(() => { const c = document.getElementById('hud-canvas'); return c.getContext('2d').getImageData(Math.round(c.width * ${fx}), Math.round(c.height * ${fy}), 1, 1).data[3]; })()`);

try {
  await b.openGame(server.baseUrl);
  await b.evalJs(`(() => { const F = window.__FULL_SEND__; F.user.isTeacher = true; F.state.mode = 'GARAGE_HUB';
    const send = (code, key) => window.dispatchEvent(new KeyboardEvent('keydown', { code, key, bubbles: true, cancelable: true }));
    send('Backquote', '\`');
    for (const ch of 'contest green') send('Key', ch);
    send('Enter', 'Enter');
  })()`);
  await b.waitFor(`window.__FULL_SEND__.state.mode === 'RACING'`, 'the contest to start', 60000);
  await press('rawKeyDown', 'KeyW', 'w');
  await sleep(2000);
  assert.ok(room && room.phase === 'RACING', 'the race runs on the race server');
  assert.ok(room.sim.p1.speed > 15, 'the player drives until the flag');
  await press('keyUp', 'KeyW', 'w');

  room.sim.p1.finished = true;
  room.sim.p1.finishTime = room.raceTime;
  await b.waitFor('window.__FULL_SEND__.state.raceJudgesReview === true', 'the judges review', 10000);
  assert.equal(room.phase, 'FINISHING');

  // Braking and steering do nothing: the AI keeps the car moving and the page follows it.
  await press('rawKeyDown', 'KeyS', 's');
  await press('rawKeyDown', 'KeyA', 'a');
  const from = await state('({ x: s.player.x, y: s.player.y })');
  await sleep(3000);
  const to = await state('({ x: s.player.x, y: s.player.y, mode: s.mode })');
  await press('keyUp', 'KeyS', 's');
  await press('keyUp', 'KeyA', 'a');
  assert.ok(Math.hypot(to.x - from.x, to.y - from.y) > 60, 'the AI drives the car on screen');
  assert.ok(Math.hypot(to.x - room.sim.p1.x, to.y - room.sim.p1.y) < 60, 'the page shows the car where the server has it');
  assert.equal(await hudAlpha(0.3, 0.5), 255, 'the modal is solid');
  await shot('review');

  await press('rawKeyDown', 'Tab', 'Tab');
  await sleep(400);
  assert.equal(await state('s.raceInfoExpanded'), true, 'held Tab opens the standings during the review');
  assert.ok(await b.evalJs(`!window.__FULL_SEND__.menuUI.active.canvas.classList.contains('hidden')`), 'the standings are on screen');
  assert.ok(await hudAlpha(0.5, 0.5) < 255, 'the modal is out of the way of the standings');
  assert.equal(await hudAlpha(0.1, 0.08), 255, 'its strip along the top stays solid');
  await shot('review-tab');
  await press('keyUp', 'Tab', 'Tab');
  await sleep(300);
  assert.equal(await hudAlpha(0.3, 0.5), 255, 'the modal is back once Tab is released');

  release();
  await b.waitFor(`window.__FULL_SEND__.state.mode === 'FINISHED'`, 'the results screen', 60000);
  assert.equal(await state('s.raceJudgesReview'), false);
  assert.equal(room.settlementStatus, 'SETTLED', JSON.stringify(room.receipt));
  await sleep(500);
  await shot('results');
  assert.deepEqual(b.errors, []);
  console.log('[PASS] Judges review: AI takeover, solid modal, held standings, results');
} catch (err) {
  // Reported before the cleanup: closing the browser resets the race socket.
  console.error(err, { phase: room && room.phase, mode: await state('s.mode').catch(() => null), errors: b.errors });
  process.exitCode = 1;
}
process.on('uncaughtException', (err) => { if (err.code !== 'ECONNRESET') throw err; });
if (room) room.close();
await b.close();
server.close();
await new Promise((done) => raw.close(done));
fs.rmSync(dbFile, { force: true });
process.exit();
