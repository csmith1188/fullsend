// The temporary garage between tournament rounds, end to end: the real game page in headless Chrome
// against the real /api routes on a throwaway database. Races are forfeited so it stays short.
// Run: node tools/test-pit-stop.mjs [--out <dir>]   --out also saves pictures of both menu sizes.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import sqlite3 from 'sqlite3';
import { PIT_GIRL_TOW_KEY, PIT_STOP_QUESTIONS } from '../public/src/cargo.js';
import { startGameServer, launchBrowser } from './test-support/game-browser.mjs';
import { PAGE_HELPERS } from './test-support/menu-scenarios.mjs';
import { setCareerDay } from './test-support/career-day.mjs';
import { makeStarterBuild, loadPlayerStateUnlocked, savePlayerStateUnlocked, loadPlayerSave, withUserLock } from '../server/player-service.mjs';
import { commitRaceWreckDamage } from '../server/race-settlement.mjs';

const outArg = process.argv.indexOf('--out');
const OUT = outArg > 0 ? path.resolve(process.argv[outArg + 1]) : null;
const require = createRequire(import.meta.url);
const userId = 1;

// A throwaway database in place of lib/db.js, before the routes load it.
const dbFile = path.join(os.tmpdir(), `fullsend-pit-stop-${process.pid}.db`);
const raw = new sqlite3.Database(dbFile);
const call = (method) => (sql, params = []) => new Promise((resolve, reject) => {
  raw[method](sql, params, function done(err, rows) { if (err) reject(err); else resolve(method === 'run' ? this : rows); });
});
const db = { db: raw, run: call('run'), get: call('get'), all: call('all') };
await new Promise((resolve, reject) => raw.exec(fs.readFileSync(path.resolve('db/init.sql'), 'utf8'), (err) => (err ? reject(err) : resolve())));
const dbModule = require.resolve('../lib/db.js');
require.cache[dbModule] = { id: dbModule, filename: dbModule, loaded: true, exports: db };
process.env.LIVE_AUTHORITY_TOURNAMENT = '0';
const api = require('../routes/api.js');
const { saveClassSettings } = require('../lib/teacher-settings');

await db.run('INSERT INTO users (id, username, formbar_id) VALUES (1, ?, ?)', ['TestDriver', 1001]);
await saveClassSettings({ allPlayersQuizBypass: true }); // every question has one answer: CONFIRM
let home;
await withUserLock(userId, async () => {
  const state = await loadPlayerStateUnlocked(db, userId);
  const [car, left, tow] = ['HOME RIG', 'LEFT HOME', 'TOW CAR'].map((name) => Object.assign(makeStarterBuild(), { name }));
  tow.stowedIn = PIT_GIRL_TOW_KEY;
  home = car;
  state.builds = [car, left, tow];
  state.activeBuildIdx = 0;
  state.money = 50000;
  const spare = (uid, slot, extra) => ({ uid, partId: car.parts[slot].partId, quality: 'HIGH', broken: false, ...extra });
  state.inventory = [
    spare('bed_brakes', 'frontBrakes', { stowedIn: `b:${car.id}` }),
    spare('garage_brakes', 'frontBrakes'),
    spare('garage_engine', 'engine'),
  ];
  state.career = { ...state.career, sponsorSeen: true };
  await savePlayerStateUnlocked(db, userId, state);
});
await setCareerDay(db, userId, 'tournament');

const session = { userId, save: (done) => done && done() };
const server = await startGameServer({ api: (req, res, next) => { req.session = session; api(req, res, next); } });
const b = await launchBrowser({ width: 1280, height: 720 });
const js = (body) => b.evalJs(`(async () => { const F = window.__FULL_SEND__, T = window.__T; ${body} })()`);
// The view model is one frame behind the game state, so let it catch up before reading it.
const wait = async (expr, label) => {
  await b.waitFor(`(() => { const F = window.__FULL_SEND__, T = window.__T, vm = T.vm; return ${expr}; })()`, label || expr, 45000);
  await js('await T.frames(3);');
};
const press = async (id) => assert.equal(await js(`await T.frames(3); return F.menuUI.activateItemById('${id}');`), true, `button ${id}`);
const labels = () => js(`return T.vm.finishData.buttons.map((x) => x.label + (x.disabled ? ' (off)' : ''));`);
const shot = async (name) => { if (OUT) await b.screenshot(path.join(OUT, `${name}.png`)); };
const answerAll = async () => {
  for (let i = 0; i < PIT_STOP_QUESTIONS + 1; i++) {
    await wait('vm.activeQuiz && !vm.activeQuiz.busy', 'question');
    if (await js('return T.vm.activeQuiz.done;')) break;
    await press('quiz-choice-0');
  }
  const notice = await js('return T.vm.activeQuiz.resultNotice;');
  await press('quiz-cancel-btn');
  return notice;
};
/** Break parts in this race, forfeit it, and go through both result screens. */
const loseRound = async (slots) => {
  await wait(`['COUNTDOWN', 'RACING'].includes(F.state.mode)`, 'race start');
  const save = await loadPlayerSave(db, userId);
  const { tournamentId, round } = await js('return { tournamentId: F.state.tournament.tournamentId, round: F.state.tournament.round };');
  const broke = await commitRaceWreckDamage(db, {
    userId, mode: 'TOURNAMENT', raceId: tournamentId, round, brokenPartUids: slots.map((s) => save.builds[save.activeBuildIdx].parts[s].uid),
  });
  assert.equal(broke.ok, true, broke.error);
  await js('T.vm.actions.forfeitRound(); T.vm.actions.acceptConfirm();');
  await wait(`vm.finishData && vm.finishData._step === 'race' && !vm.finishData.buttons[0].disabled`, 'round saved');
  await press('finish-0');
  await wait(`/RD /.test(vm.finishData.badge) && vm.finishData._step !== 'race'`, 'standings');
};

try {
  await b.openGame(server.baseUrl);
  await b.evalJs(PAGE_HELPERS);
  await js('await T.reset();');
  // Start as from a track POI: the home rig drove there, with the tow truck along.
  await js(`const send = window.fetch; window.fetch = (url, init) => send(url, String(url).endsWith('/tournament/start')
    ? { ...init, body: JSON.stringify({ ...JSON.parse(init.body), fromWorld: true, homeBuildIds: ['${home.id}'] }) } : init);
    F.state.mode = 'TOURNAMENT_MENU'; F.state.selectedTournCupId = 'green-circle'; F.state.selectedTournClassId = 'LOW'; await T.frames(3); T.vm.actions.startTournament();`);
  await wait('vm.vehicleSelectModal', 'vehicle picker');
  await press('veh-select-0');
  await wait('F.state.tournament', 'tournament');
  await js(`F.state.tournament.racePool = { homeBuildIds: ['${home.id}'], includeTow: true };`);

  // Round 1: brakes and tires broke. Change the brakes, press BACK, Pit Girl does the tires.
  await loseRound(['frontBrakes', 'tires']);
  assert.deepEqual(await labels(), ['NEXT', 'QUIT TOURNAMENT'], 'No car check before the garage');
  await shot('standings-before');
  await press('finish-0');
  await wait(`F.state.mode === 'GARAGE' && vm.pitQuestionsLeft != null`, 'pit stop garage');
  const view = await js(`const vm = T.vm; return { left: vm.pitQuestionsLeft, cars: vm.garageFleetIdxs, brakes: vm.getSlotInventory('frontBrakes').map((p) => p.uid), engines: vm.getSlotInventory('engine').length, ids: F.menuUI.active.hitItems.map((h) => h.id) };`);
  assert.equal(view.left, PIT_STOP_QUESTIONS);
  assert.deepEqual(view.cars, [0, 2], 'Only the cars at the track');
  assert.deepEqual(view.brakes, ['bed_brakes'], 'Only the parts at the track');
  assert.equal(view.engines, 0);
  for (const id of ['garage-breakdown-btn', 'garage-dock-btn', 'garage-name-input']) assert.ok(!view.ids.includes(id), `${id} is hidden`);
  const hour = (await loadPlayerSave(db, userId)).career.hour;
  await js(`T.vm.actions.selectGarageSlot('frontBrakes');`);
  await shot('garage-wide');
  await press('garage-insp-remove-0');
  await answerAll();
  await press('garage-insp-inv-0');
  await answerAll();
  assert.equal(await js('return T.vm.pitQuestionsLeft;'), PIT_STOP_QUESTIONS - 2);
  assert.equal((await loadPlayerSave(db, userId)).career.hour, hour, 'Pit stop answers take no career hours');
  // Looking at another car must not change who races.
  await js('T.vm.actions.selectGarageBuild(2); await T.frames(3);');
  assert.equal(await js('return T.vm.displayedBuildIdx;'), 2);
  assert.equal(await js('return F.store.getActiveIndex();'), 0);
  // Escape steps from the parts to the car list, then out. Menus ignore keys right after they open.
  for (let i = 0; i < 5 && await js(`return F.state.mode === 'GARAGE';`); i++) { await new Promise((r) => setTimeout(r, 400)); await b.key('Escape'); await js('await T.frames(5);'); }
  await wait(`F.state.mode === 'FINISHED' && /Pit Girl fixed|Still broken/.test(vm.finishData.subtitle)`, 'back to the standings');
  assert.match(await js('return T.vm.finishData.subtitle;'), /Pit Girl fixed/);
  assert.deepEqual(await labels(), ['NEXT RACE', 'QUIT TOURNAMENT']);
  await shot('standings-after');
  const after = await loadPlayerSave(db, userId);
  assert.equal(after.builds[0].parts.frontBrakes.uid, 'bed_brakes');
  assert.equal(after.builds[0].parts.tires.broken, false);
  assert.ok(after.inventory.find((p) => p.uid === home.parts.frontBrakes.uid).stowedIn, 'Old brakes stay at the track');
  await press('finish-0');

  // Round 2: four required parts broke. Eight questions are not enough, and the last one ends the stop.
  await wait('F.state.tournament.round === 1', 'round 2');
  await loseRound(['engine', 'steering', 'axles', 'transmission']);
  await press('finish-0');
  await wait(`F.state.mode === 'GARAGE' && vm.pitQuestionsLeft != null`, 'second pit stop');
  const partsLeft = [];
  for (const slot of ['engine', 'steering', 'axles']) {
    if (await js(`return F.state.mode !== 'GARAGE';`)) break;
    await js(`T.vm.actions.selectGarageSlot('${slot}'); await T.frames(4); T.vm.actions.repairInstalledPart('${slot}', F.garage.getDisplayedBuildWithStats().build.parts['${slot}'].uid);`);
    partsLeft.push(await answerAll());
    await js('await T.frames(5);');
    if (await js('return F.state.tournament.pitStop.questionsLeft;') === 0) break;
  }
  await wait(`F.state.mode === 'FINISHED' && /Pit Girl fixed|Still broken/.test(vm.finishData.subtitle)`, 'the last question ends the stop');
  assert.equal(await js('return F.state.tournament.pitStop.questionsLeft;'), 0, partsLeft.join(' | '));
  const buttons = await labels();
  assert.deepEqual(buttons, ['CHOOSE VEHICLE', 'NEXT RACE (off)', 'QUIT TOURNAMENT'], 'The tow car covers the broken one');
  await press('finish-0');
  await wait('vm.vehicleSelectModal', 'backup picker');
  await press('veh-select-0');
  await wait(`F.state.tournament.round === 2 && ['COUNTDOWN', 'RACING'].includes(F.state.mode)`, 'round 3 in the tow car');
  assert.equal(await js('return F.store.getActiveBuild().name;'), 'TOW CAR');

  // The 4:3 menus draw the same garage.
  await loseRound(['frontBrakes']);
  await js(`localStorage.setItem('fullsend.aspect43', '1'); T.vm.actions.openSettings(); await T.frames(3);`);
  await js(`if (T.vm.actions.toggleAspect43) T.vm.actions.toggleAspect43(); T.vm.actions.closeSettings(); await T.frames(5);`);
  await press('finish-0');
  await wait(`F.state.mode === 'GARAGE' && vm.pitQuestionsLeft != null`, 'third pit stop');
  await js(`T.vm.actions.selectGarageSlot('frontBrakes'); await T.frames(5);`);
  await shot('garage-43');
  await press('garage-back-btn');
  await wait(`F.state.mode === 'FINISHED' && /Pit Girl fixed|Still broken/.test(vm.finishData.subtitle)`, 'standings');
  assert.deepEqual(await labels(), ['NEXT RACE', 'QUIT TOURNAMENT']);
  assert.deepEqual(b.errors, []);
  console.log('[PASS] Pit stop garage between tournament rounds');
} catch (err) {
  await shot('failure');
  throw err;
} finally {
  await b.close();
  server.close();
  raw.close(() => fs.rmSync(dbFile, { force: true }));
}
process.exit(0);
