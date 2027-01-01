// Teacher console PRACTICE / TIMETRIAL / CONTEST / TOURNAMENT: reading the typed line, then the real
// game page in headless Chrome against the real /api routes on a throwaway database.
// Run: node tools/test-dev-events.mjs

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import sqlite3 from 'sqlite3';
import { parseDevEvent } from '../public/src/dev-events.js';
import { startGameServer, launchBrowser } from './test-support/game-browser.mjs';
import { setCareerDay } from './test-support/career-day.mjs';
import { loadPlayerStateUnlocked, savePlayerStateUnlocked, makeStarterBuild, withUserLock } from '../server/player-service.mjs';
import { startContestSession } from '../server/race-settlement.mjs';

const parse = (line) => {
  const [cmd, ...args] = line.split(' ');
  const r = parseDevEvent(cmd, args);
  return r.message || [r.kind, r.mapDef && r.mapDef.id, r.cup.id, r.classId, r.weatherId].join(' ');
};
assert.equal(parse('practice dagger'), 'PRACTICE dagger-cut black-diamond STANDARD ');
assert.equal(parse('PRACTICE the long shot SNOW'), 'PRACTICE velocity-ridge blue-square STANDARD snow');
assert.equal(parse('tt razor-shortcuts'), 'TIME_TRIAL razor-shortcuts blue-square STANDARD ');
assert.equal(parse('contest mach canyon high'), 'CONTEST mach-canyon black-diamond HIGH ');
assert.equal(parse('contest green'), 'CONTEST  green-circle STANDARD ');
assert.equal(parse('tournament BLUE low'), 'TOURNAMENT  blue-square LOW ');
assert.match(parse('practice velocity'), /matches velocity-flats, velocity-ridge/);
assert.match(parse('tournament dagger'), /Unknown cup/);
assert.match(parse('tt nowhere'), /Unknown map/);
assert.match(parse('contest'), /Usage: CONTEST[\s\S]*abyss-marathon/);
assert.match(parse('tournament list'), /black-diamond/);

const require = createRequire(import.meta.url);
const userId = 1;
const dbFile = path.join(os.tmpdir(), `fullsend-dev-events-${process.pid}.db`);
const raw = new sqlite3.Database(dbFile);
const call = (method) => (sql, params = []) => new Promise((resolve, reject) => {
  raw[method](sql, params, function done(err, rows) { if (err) reject(err); else resolve(method === 'run' ? this : rows); });
});
const db = { db: raw, run: call('run'), get: call('get'), all: call('all') };
await new Promise((resolve, reject) => raw.exec(fs.readFileSync(path.resolve('db/init.sql'), 'utf8'), (err) => (err ? reject(err) : resolve())));
const dbModule = require.resolve('../lib/db.js');
require.cache[dbModule] = { id: dbModule, filename: dbModule, loaded: true, exports: db };
for (const mode of ['TIME_TRIAL', 'CONTEST', 'TOURNAMENT']) process.env[`LIVE_AUTHORITY_${mode}`] = '0';
const api = require('../routes/api.js');

const edit = (change) => withUserLock(userId, async () => {
  const state = await loadPlayerStateUnlocked(db, userId);
  change(state);
  await savePlayerStateUnlocked(db, userId, state);
});
await db.run('INSERT INTO users (id, username, formbar_id) VALUES (1, ?, ?)', ['TestTeacher', 1001]);
await edit((state) => {
  state.builds = [makeStarterBuild()];
  state.activeBuildIdx = 0;
  state.money = 50000;
  state.career = { ...state.career, sponsorSeen: true };
});
await setCareerDay(db, userId, 'tournament'); // Saturday: no contests

let teacher = true;
const session = { userId, save: (done) => done && done() };
const server = await startGameServer({ api: (req, res, next) => { req.session = session; res.locals.isTeacher = teacher; api(req, res, next); } });
const b = await launchBrowser({ width: 960, height: 540 });
const state = (expr) => b.evalJs(`(() => { const s = window.__FULL_SEND__.state; return ${expr}; })()`);
/** Open the console with the real key, type a line and press Enter. */
const type = async (line) => {
  await b.evalJs(`(() => {
    const send = (code, key) => window.dispatchEvent(new KeyboardEvent('keydown', { code, key, bubbles: true, cancelable: true }));
    if (!window.__consoleOpen) send('Backquote', '\`');
    for (const ch of ${JSON.stringify(line)}) send('Key', ch);
    send('Enter', 'Enter');
  })()`);
};
const racing = (mode, map) => b.waitFor(`(() => { const s = window.__FULL_SEND__.state;
  return s.sessionMode === '${mode}' && s.currentMap && s.currentMap.id === '${map}' && ['COUNTDOWN', 'RACING'].includes(s.mode); })()`, `${mode} on ${map}`, 45000);
const consoleText = () => b.evalJs('(window.__lastConsole || []).map((l) => l.text).join("\\n")');
const logged = (text) => b.waitFor(`(window.__lastConsole || []).some((l) => l.text.includes(${JSON.stringify(text)}))`, `console line: ${text}`, 15000)
  .catch(async (err) => { throw new Error(`${err.message}\nconsole:\n${await consoleText()}`); });
const load = async () => {
  await b.openGame(server.baseUrl);
  await b.evalJs(`(() => {
    const F = window.__FULL_SEND__;
    F.user.isTeacher = true;
    const draw = F.menuUI.render.bind(F.menuUI);
    F.menuUI.render = (vm, dt) => { window.__consoleOpen = Boolean(vm.devConsole); if (vm.devConsole) window.__lastConsole = vm.devConsole.lines; draw(vm, dt); };
    F.state.mode = 'GARAGE_HUB';
  })()`);
};

try {
  await load();
  await type('practice dagger snow');
  await racing('PRACTICE', 'dagger-cut');
  assert.equal(await state('s.weather'), 'snow');

  // Straight from Practice into a Time Trial, which then blocks other events.
  await type('tt long shot');
  await racing('TIME_TRIAL', 'velocity-ridge');
  await type('contest mach canyon high');
  await logged('Leave the current race first.');
  assert.equal(await state('s.sessionMode'), 'TIME_TRIAL');

  // The server has the last word on who may do this, and its reason reaches the console.
  teacher = false;
  await load();
  await type('contest dagger');
  await logged('Teacher permissions required');
  teacher = true;
  await type('contest mach canyon high');
  await racing('CONTEST', 'mach-canyon');
  assert.equal(await state('s.contest.classId'), 'HIGH');

  await setCareerDay(db, userId, 'contest'); // Not a Saturday
  await edit((s) => { s.career.hour = 20; });
  await load();
  await type('tournament blue low');
  await racing('TOURNAMENT', 'razor-shortcuts');
  assert.equal(await state('s.tournament.classId'), 'LOW');

  const start = (opts) => startContestSession(db, { userId, cupId: 'green-circle', compatHash: null, ...opts });
  assert.equal((await start({})).code, 'CAREER_EVENING', 'normal starts keep the time limit');
  assert.equal((await start({ devStart: { mapId: 'dagger-cut' } })).code, 'UNKNOWN_MAP', 'the map must be in the cup');
  await edit((s) => { s.career.softLocked = true; });
  assert.equal((await start({ devStart: {} })).code, 'CAREER_SOFT_LOCKED', 'the soft-lock still applies');
  assert.deepEqual(b.errors, []);
  console.log('[PASS] Teacher console event commands');
} finally {
  await b.close();
  server.close();
  raw.close(() => fs.rmSync(dbFile, { force: true }));
}
process.exit(0);
