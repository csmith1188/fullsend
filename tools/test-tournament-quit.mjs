// Quit Tournament settlement: DNF for the current and every remaining round, rivals' rounds
// decided on paper, final payout from the resulting standings, idempotent, and a quit round
// can never be settled a second time (offline round-finish or live room).
// Uses an isolated temporary SQLite database (never touches db/database.db).

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sqlite3 from 'sqlite3';

process.env.SILENCE_RACE_AUDIT_LOGS = '1';

import { TOURNAMENT_POINTS } from '../public/src/config.js';
import { getCupById, getCupEntryFee, getTournamentPayout } from '../public/src/track-data.js';
import {
  creditMoney,
  loadPlayerSave,
  loadPlayerStateUnlocked,
  makeStarterBuild,
  savePlayerStateUnlocked,
  withUserLock,
} from '../server/player-service.mjs';
import {
  paperRaceRound,
  quitTournament,
  settleLiveTournamentRoundFinish,
  settleTournamentRoundFinish,
  startTournamentSession,
} from '../server/race-settlement.mjs';
import { setCareerDay } from './test-support/career-day.mjs';

import { PrivateRaceRoom } from '../server/private-race-room.mjs';
import { extrapolateUnfinishedRacersSliced } from '../server/race-room-core.mjs';
import { extrapolateUnfinishedRacers } from '../public/src/race-extrapolator.js';

function createTempDb() {
  const tmpFile = path.join(os.tmpdir(), `fullsend-quit-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
  const rawDb = new sqlite3.Database(tmpFile);
  const wrap = (method) => (sql, params = []) => new Promise((resolve, reject) => {
    rawDb[method](sql, params, function cb(err, row) {
      if (err) reject(err);
      else resolve(method === 'run' ? { lastID: this.lastID, changes: this.changes } : (method === 'all' ? (row || []) : row));
    });
  });
  return {
    run: wrap('run'),
    get: wrap('get'),
    all: wrap('all'),
    exec: (sql) => new Promise((resolve, reject) => rawDb.exec(sql, (err) => (err ? reject(err) : resolve()))),
    close: () => new Promise((resolve) => rawDb.close(() => {
      try { fs.unlinkSync(tmpFile); } catch { /* ignore */ }
      resolve();
    })),
  };
}

async function freshPlayer(db, userId) {
  await withUserLock(userId, async () => {
    const state = await loadPlayerStateUnlocked(db, userId);
    state.builds = [makeStarterBuild()];
    state.activeBuildIdx = 0;
    await savePlayerStateUnlocked(db, userId, state);
  });
  await creditMoney(db, userId, 5000);
}

async function startTourn(db, userId, reqId) {
  await setCareerDay(db, userId, 'tournament');
  const res = await startTournamentSession(db, { userId, cupId: 'green-circle', classId: 'LOW', clientRequestId: reqId });
  assert.equal(res.ok, true, `tournament starts (${res.code || ''} ${res.error || ''})`);
  return res.data;
}

function testPaperRace() {
  const standings = [
    { id: 'player_suv', isPlayer: true, playerNum: 1, points: 30 },
    { id: 'a', isPlayer: false, points: 36 },
    { id: 'b', isPlayer: false, points: 3 },
    { id: 'c', isPlayer: false, points: 12 },
  ];
  const one = paperRaceRound(standings, { seedText: 'x:1', roundsPlayed: 3 });
  const two = paperRaceRound(standings, { seedText: 'x:1', roundsPlayed: 3 });
  assert.deepEqual(one, two, 'paper race is deterministic for a seed');
  assert.equal(one.roundPoints.player_suv, 0, 'the human scores 0');
  const human = one.result.find((r) => r.id === 'player_suv');
  assert.equal(human.exploded, true, 'the human is a DNF');
  assert.equal(human.rank, one.result.length, 'the human is classified last');
  const rivalPts = ['a', 'b', 'c'].map((id) => one.roundPoints[id]).sort((x, y) => y - x);
  assert.deepEqual(rivalPts, TOURNAMENT_POINTS.slice(0, 3), 'rivals take the top points in some order');
  console.log('  ok paper race');
}

async function testQuitAtRoundZero(db, userId) {
  await freshPlayer(db, userId);
  const before = await loadPlayerSave(db, userId);
  const cup = getCupById('green-circle');
  const fee = getCupEntryFee(cup, 'LOW');
  const { tournamentId } = await startTourn(db, userId, 'quit-r0');

  const res = await quitTournament(db, { userId, tournamentId });
  assert.equal(res.ok, true, `quit ok (${res.code || ''})`);
  const d = res.data;
  assert.equal(d.quit, true);
  assert.equal(d.quitRound, 0);
  assert.equal(d.quitRounds.length, d.totalRounds, 'a DNF for every round');
  for (const qr of d.quitRounds) assert.equal(qr.roundPoints.player_suv, 0, `round ${qr.round}: player 0 pts`);
  const me = d.champTable.find((e) => e.isPlayer);
  assert.equal(me.points, 0, 'player ends on 0 points');
  for (let i = 1; i < d.champTable.length; i++) {
    assert.ok(d.champTable[i - 1].points >= d.champTable[i].points, 'champ table sorted');
  }
  const rank = d.champTable.indexOf(me) + 1;
  assert.equal(d.finalPayout, getTournamentPayout(cup, rank, 'LOW'), 'payout follows final place');

  const after = await loadPlayerSave(db, userId);
  assert.equal(after.money, before.money - fee + d.finalPayout, 'money: fee once, payout once');
  assert.ok(JSON.stringify(after.career).includes('TOURNAMENT QUIT'), 'Morning Report logs the quit');

  const open = await db.get(
    `SELECT COUNT(*) AS n FROM race_sessions WHERE user_id = ? AND race_id = ? AND status <> 'SETTLED'`,
    [userId, tournamentId]
  );
  assert.equal(open.n, 0, 'no tournament session left open');

  const again = await quitTournament(db, { userId, tournamentId });
  assert.equal(again.ok, true);
  assert.equal(again.data.idempotentReplay, true, 'second quit replays the receipt');
  assert.equal((await loadPlayerSave(db, userId)).money, after.money, 'second quit pays nothing');

  const stale = await settleTournamentRoundFinish(db, {
    userId, tournamentId, round: 0, p1Inputs: [], p2Inputs: [], checkpoints: [], forfeit: true,
  });
  assert.equal(stale.ok, false);
  assert.equal(stale.code, 'ALREADY_SETTLED', 'stale round-finish for the quit round is refused');

  const live = await settleLiveTournamentRoundFinish(db, {
    userId,
    tournamentId,
    round: 0,
    terminalResult: { raceId: tournamentId, round: 0, terminalTick: 60, raceTime: 1, standings: [] },
  });
  assert.equal(live.ok, false);
  assert.equal(live.code, 'ALREADY_SETTLED', 'a live room cannot settle the quit round');
  assert.equal((await loadPlayerSave(db, userId)).money, after.money, 'refused settlements pay nothing');
  console.log(`  ok quit at round 0 (${rank}${rank === 1 ? 'st' : 'th'} overall, $${d.finalPayout})`);
}

async function testLeaderStillWins(db, userId) {
  await freshPlayer(db, userId);
  const cup = getCupById('green-circle');
  const { tournamentId } = await startTourn(db, userId, 'quit-leader');
  // Give the player an unassailable lead going into the quit.
  const row = await db.get(`SELECT meta_json FROM race_sessions WHERE user_id = ? AND race_id = ? AND round = 0`, [userId, tournamentId]);
  const meta = JSON.parse(row.meta_json);
  for (const e of meta.standings) if (e.isPlayer) e.points = 1000;
  await db.run(`UPDATE race_sessions SET meta_json = ? WHERE user_id = ? AND race_id = ? AND round = 0`, [JSON.stringify(meta), userId, tournamentId]);

  const before = await loadPlayerSave(db, userId);
  const res = await quitTournament(db, { userId, tournamentId });
  assert.equal(res.ok, true);
  assert.ok(res.data.champTable[0].isPlayer, 'a big enough lead survives the DNFs');
  assert.equal(res.data.finalPayout, getTournamentPayout(cup, 1, 'LOW'), '1st place pays out');
  const after = await loadPlayerSave(db, userId);
  assert.equal(after.money, before.money + res.data.finalPayout);
  assert.equal(after.career.stats.tournamentsWon, (before.career.stats?.tournamentsWon || 0) + 1, 'counts as a tournament win');
  console.log('  ok leader still wins after quitting');
}

async function testNoTournament(db, userId) {
  const res = await quitTournament(db, { userId, tournamentId: 'nope' });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'SESSION_MISSING');
  console.log('  ok unknown tournament refused');
}

function makeRoom(db, userId, session) {
  const sent = [];
  const ws = { readyState: 1, send: (text) => sent.push(JSON.parse(text)) };
  const room = new PrivateRaceRoom({
    id: session.tournamentId,
    descriptor: session.descriptor,
    userId,
    ws,
    username: 'TestDriver',
    dbGet: db.get,
    dbRun: db.run,
    dbAll: db.all,
  });
  // This test drives the room by hand.
  clearInterval(room.interval);
  return { room, ws, finished: () => sent.find((m) => m.type === 'race_finished') };
}

const sessionStatus = async (db, id) =>
  (await db.get("SELECT status FROM race_sessions WHERE race_id = ? AND round = 0", [id])).status;

async function testLiveRoomQuit(db, userId) {
  const session = await startTourn(db, userId, 'live-quit-1');
  const { room, ws, finished } = makeRoom(db, userId, session);
  await room.handleQuitTournament(ws);
  assert.equal(finished().settlementStatus, 'ABANDONED', 'unfinished round is dropped, not simulated');
  assert.equal(room.closed, true, 'room is closed');
  assert.equal(await sessionStatus(db, session.tournamentId), 'STARTED', 'the quit request still owns the round');
  const res = await quitTournament(db, { userId, tournamentId: session.tournamentId });
  assert.equal(res.ok, true);
  assert.equal(res.data.quitRound, 0);

  // A round the player already finished keeps its real result.
  const second = await startTourn(db, userId, 'live-quit-2');
  const live = makeRoom(db, userId, second);
  live.room.sim.p1.finished = true;
  live.room.sim.p1.finishTime = 1;
  let forfeited = false;
  live.room.handleForfeit = () => { forfeited = true; };
  await live.room.handleQuitTournament(live.ws);
  assert.equal(forfeited, true, 'finished round goes through the normal settlement');
  assert.equal(live.finished(), undefined);
  live.room.close();
  await quitTournament(db, { userId, tournamentId: second.tournamentId });
  console.log('  ok live quit drops an unfinished round at once and keeps a finished one');
}

async function testEarlyForfeitDoesNotStall(db, userId) {
  const session = await startTourn(db, userId, 'live-forfeit-1');
  const { room } = makeRoom(db, userId, session);
  const args = {
    racers: room.sim.racers,
    track: room.track,
    boulders: room.sim.boulders,
    raceTime: 0,
    totalLaps: room.sim.totalLaps,
    seed: room.sim.seed,
    maxSimSec: 20,
  };
  const pick = (list) => list.map((r) => [r.id, r.rank, r.finished, r.exploded, r.finishTime, r.totalProgress]);
  const t0 = performance.now();
  const expected = pick(extrapolateUnfinishedRacers(args));
  const syncMs = performance.now() - t0;

  let turns = 0;
  const timer = setInterval(() => { turns += 1; }, 5);
  const sliced = pick(await extrapolateUnfinishedRacersSliced(args));
  clearInterval(timer);
  assert.deepEqual(sliced, expected, 'slicing does not change the result');
  assert.ok(turns >= 10, `other work runs while the race is simulated (${turns} timer turns)`);
  room.close();
  await quitTournament(db, { userId, tournamentId: session.tournamentId });
  console.log(`  ok early forfeit shares the process (${Math.round(syncMs)} ms of racing, ${turns} timer turns)`);
}

async function main() {
  const db = createTempDb();
  try {
    await db.exec(fs.readFileSync(path.resolve('db/init.sql'), 'utf8'));
    await db.run('INSERT INTO users (id, username, formbar_id) VALUES (1, ?, ?)', ['TestDriver', 1001]);
    testPaperRace();
    await testQuitAtRoundZero(db, 1);
    await testLeaderStillWins(db, 1);
    await testNoTournament(db, 1);
    await testLiveRoomQuit(db, 1);
    await testEarlyForfeitDoesNotStall(db, 1);
    console.log('\nTournament quit tests passed.');
  } finally {
    await db.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
