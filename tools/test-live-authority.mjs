import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sqlite3 from 'sqlite3';

process.env.SILENCE_RACE_AUDIT_LOGS = '1';

import {
  startTimeTrialSession,
  startContestSession,
  startTournamentSession,
  settleLiveTimeTrialFinish,
  settleLiveContestFinish,
  settleLiveTournamentRoundFinish,
  cancelRaceSession,
} from '../server/race-settlement.mjs';
import { PrivateRaceRoom } from '../server/private-race-room.mjs';
import { buildRaceDescriptor } from '../public/src/race-sim.js';
import {
  makeStarterBuild,
  loadPlayerSave,
  withUserLock,
  loadPlayerStateUnlocked,
  savePlayerStateUnlocked,
} from '../server/player-service.mjs';
import { VEHICLES, applyBuildToSpec } from '../public/src/config.js';
import { getTournamentPayout } from '../public/src/track-data.js';
import { computeBuildStats } from '../public/src/parts-data.js';
import { createRacer, handleIntegrityDepleted } from '../public/src/physics.js';
import { OnlineClient } from '../public/src/online-client.js';
import { loadServerTrack } from '../server/track-loader.mjs';
import { setCareerDay } from './test-support/career-day.mjs';

function createTempDb() {
  const tmpFile = path.join(os.tmpdir(), `fullsend-live-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
  const rawDb = new sqlite3.Database(tmpFile);
  const run = (sql, params = []) => new Promise((resolve, reject) => {
    rawDb.run(sql, params, function (err) {
      if (err) reject(err);
      else resolve({ lastID: this.lastID, changes: this.changes });
    });
  });
  const get = (sql, params = []) => new Promise((resolve, reject) => {
    rawDb.get(sql, params, (err, row) => err ? reject(err) : resolve(row));
  });
  const all = (sql, params = []) => new Promise((resolve, reject) => {
    rawDb.all(sql, params, (err, rows) => err ? reject(err) : resolve(rows || []));
  });
  const exec = (sql) => new Promise((resolve, reject) => {
    rawDb.exec(sql, (err) => err ? reject(err) : resolve());
  });
  const close = () => new Promise((resolve) => {
    rawDb.close(() => {
      try { if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile); } catch {}
      resolve();
    });
  });
  return { run, get, all, exec, close };
}

async function main() {
  const predictionBuild = makeStarterBuild();
  const predictionSpec = applyBuildToSpec(
    { ...VEHICLES[0], id: 'prediction-authority-test' },
    computeBuildStats(predictionBuild)
  );
  const predictionRacer = createRacer(
    predictionSpec,
    { x: 0, y: 0, heading: 0 },
    true,
    0,
    0,
    'AUTO',
    { build: predictionBuild, seed: 123 }
  );
  const predictionClient = new OnlineClient();
  predictionClient.latestPhase = 'COUNTDOWN';
  predictionClient.stepLocalPrediction(predictionRacer, {}, {}, 1 / 60, 0, [], 1);
  predictionRacer.integrity = -1;
  const hadBrokenEventsBeforePrediction = predictionRacer.brokenEvents.length;
  assert.equal(handleIntegrityDepleted(predictionRacer, []), true);
  assert.equal(predictionRacer.integrity, 0, 'Client prediction should wait for the authoritative break result');
  assert.equal(predictionRacer.brokenPartUids.length, 0, 'Client prediction must not choose a part to break');
  assert.equal(
    predictionRacer.brokenEvents.length,
    hadBrokenEventsBeforePrediction,
    'Client prediction must not emit a local part-break event'
  );
  assert.equal(predictionRacer.exploded, false, 'Client prediction must wait for the authoritative wreck state');

  // A finish the server has not confirmed yet must not drop the car a lap back (every bot "passed" it).
  {
    const totalLaps = 3;
    const track = loadServerTrack('canyon-rally');
    const n = track.spline.length;
    const idx = n - 2;
    const pt = track.spline[idx];
    const racer = createRacer(
      predictionSpec,
      { x: pt.x, y: pt.y, heading: Math.atan2(pt.ty, pt.tx), t: idx / n },
      true, 0, track.getHeightAt(pt.x, pt.y), 'AUTO', { build: predictionBuild, seed: 123 }
    );
    Object.assign(racer, {
      splineIdx: idx, trackT: idx / n, startedRace: true, lap: totalLaps, sectorPassed: 3,
      speed: 150, vx: pt.tx * 150, vy: pt.ty * 150,
    });
    const client = new OnlineClient();
    client.latestPhase = 'RACING';
    let last = totalLaps - 1 + idx / n;
    for (let i = 0; i < 60; i++) {
      client.stepLocalPrediction(racer, { throttle: 1 }, track, 1 / 60, 60 + i / 60, [], totalLaps);
      assert.equal(racer.finished, false, 'Only the server finishes a car');
      assert.ok(
        Math.abs(racer.totalProgress - last) < 0.05,
        `Progress jumped at the finish line: ${last} -> ${racer.totalProgress}`
      );
      last = racer.totalProgress;
    }
    assert.ok(last > totalLaps, 'The car crossed the finish line');

    racer.finished = true;
    racer.finishTime = 60;
    client.authFinished = true;
    client.latestPhase = 'FINISHING';
    const xBefore = racer.x;
    const yBefore = racer.y;
    for (let i = 0; i < 30; i++) {
      client.stepLocalPrediction(racer, { throttle: 1 }, track, 1 / 60, 61 + i / 60, [], totalLaps);
    }
    assert.equal(racer.finished, true, 'A confirmed finish stays finished during the judges review');
    assert.ok(
      Math.hypot(racer.x - xBefore, racer.y - yBefore) < 1e-6,
      'The client does not drive the car during the judges review; it follows the server'
    );
    const sent = [];
    client.connected = true;
    client._send = (m) => sent.push(m);
    client.inputReader = () => ({ throttle: 1 });
    for (const phase of ['FINISHING', 'POST_FINISH_AI']) {
      client.latestPhase = phase;
      client._pumpInput();
    }
    assert.equal(sent.length, 0, 'No player input is sent during the judges review');
  }

  {
    const roomMessages = [];
    const roomSocket = {
      readyState: 1,
      send(message) {
        roomMessages.push(JSON.parse(message));
      },
    };
    const finishBuild = makeStarterBuild();
    const finishDescriptor = buildRaceDescriptor({
      mode: 'TIME_TRIAL',
      raceId: 'live-finish-visual-test',
      round: 0,
      mapId: 'canyon-rally',
      weather: 'clear',
      isRain: false,
      totalLaps: 3,
      includeAI: false,
      seed: 4242,
      player2Active: false,
      p1Build: finishBuild,
    });
    const finishRoom = new PrivateRaceRoom({
      id: 'live-finish-visual-test',
      descriptor: finishDescriptor,
      userId: 1,
      ws: roomSocket,
      username: 'LiveTest',
      dbGet: async () => null,
      dbRun: async () => ({ changes: 0 }),
    });
    finishRoom.phase = 'FINISHING';
    finishRoom.finishLatched = true;
    finishRoom.sim.p1.finished = true;
    finishRoom.sim.p1.finishTime = 12;
    finishRoom.sim.p1.speed = 90;
    finishRoom.sim.p1.vx = Math.cos(finishRoom.sim.p1.heading) * 90;
    finishRoom.sim.p1.vy = Math.sin(finishRoom.sim.p1.heading) * 90;
    finishRoom.sim.p1.transmission = 'MANUAL';
    finishRoom.sim.p1.gear = 0; // crossed the line in Reverse
    const tickBefore = finishRoom.tickCount;
    const xBefore = finishRoom.sim.p1.x;
    const yBefore = finishRoom.sim.p1.y;
    finishRoom.handleInput('P1', {
      raceId: 'live-finish-visual-test',
      round: 0,
      seq: 3,
      input: { throttle: 0, brake: 1, steer: 1 },
    });
    assert.equal(finishRoom.clients.get('P1').latestSeq, 0, 'Player input is refused during settlement');
    // A held input from before the finish must not reach the car either.
    finishRoom.clients.get('P1').latestInput = { ...finishRoom.clients.get('P1').latestInput, brake: 1, steer: 1 };
    for (let i = 0; i < 600; i++) finishRoom._stepFixed(1 / 60);
    assert.equal(finishRoom.sim.p1.transmission, 'AUTO', 'The AI takes a Manual car over in automatic');
    assert.ok(finishRoom.sim.p1.speed > 20, `The AI keeps the car rolling (${finishRoom.sim.p1.speed})`);
    const line = finishRoom.track.spline[finishRoom.sim.p1.splineIdx];
    assert.ok(
      Math.hypot(finishRoom.sim.p1.x - line.x, finishRoom.sim.p1.y - line.y) < 150,
      'The AI keeps the car on the track'
    );
    assert.equal(finishRoom.sim.p1.finishTime, 12, 'The cooldown drive does not change the result');
    assert.ok(finishRoom.tickCount > tickBefore, 'Settlement keeps the live room ticking');
    assert.ok(
      Math.hypot(finishRoom.sim.p1.x - xBefore, finishRoom.sim.p1.y - yBefore) > 0.5,
      'The finished car keeps moving while the room is saving the result'
    );
    assert.ok(
      roomMessages.some((message) => message.type === 'state_snapshot' && message.phase === 'FINISHING'),
      'Settlement keeps broadcasting live snapshots'
    );
    finishRoom.close();
  }

  const db = createTempDb();
  await db.exec(fs.readFileSync(path.resolve('db/init.sql'), 'utf8'));
  await db.run('INSERT INTO users (id, username, formbar_id) VALUES (1, ?, ?)', ['LiveTest', 9001]);

  const start = await startTimeTrialSession(db, {
    userId: 1,
    mapId: 'canyon-rally',
    weather: 'clear',
    player2Active: false,
    clientRequestId: 'live-authority-test',
  });
  assert.equal(start.ok, true, 'Time Trial start failed');

  const terminal = {
    raceId: start.data.raceId,
    round: 0,
    terminalTick: 360,
    raceTime: 6,
    mode: 'TIME_TRIAL',
    reason: 'COMPLETE',
    standings: [],
    p1: {
      id: 'P1',
      playerNum: 1,
      finished: true,
      exploded: false,
      dnfReason: null,
      finishTime: 6,
      bestLapTime: 6,
      rank: 1,
      brokenPartUids: [],
    },
    p2: null,
  };

  const first = await settleLiveTimeTrialFinish(db, {
    userId: 1,
    playerName: 'LiveTest',
    raceId: start.data.raceId,
    terminalResult: terminal,
  });
  assert.equal(first.ok, true, first.error);
  assert.equal(first.data.receiptId, `live-tt:${start.data.raceId}:0`);

  const duplicate = await settleLiveTimeTrialFinish(db, {
    userId: 1,
    playerName: 'LiveTest',
    raceId: start.data.raceId,
    terminalResult: terminal,
  });
  assert.equal(duplicate.ok, true, duplicate.error);
  assert.equal(duplicate.data.receiptId, first.data.receiptId);

  const receiptCount = await db.get(
    `SELECT COUNT(*) AS count FROM race_settlement_receipts WHERE user_id = 1 AND mode = 'LIVE_TIME_TRIAL' AND race_id = ?`,
    [start.data.raceId]
  );
  assert.equal(receiptCount.count, 1, 'Live receipt was duplicated');

  const boardCount = await db.get(
    `SELECT COUNT(*) AS count FROM leaderboard_entries WHERE user_id = 1 AND map_id = 'canyon-rally'`,
    []
  );
  assert.equal(boardCount.count, 1, 'Live terminal finish must insert exactly one board row');

  const twoPlayerBuild = makeStarterBuild();
  const twoPlayerDescriptor = buildRaceDescriptor({
    mode: 'CONTEST',
    raceId: 'live-2p-room-test',
    round: 0,
    mapId: 'canyon-rally',
    weather: 'clear',
    isRain: false,
    totalLaps: 3,
    includeAI: true,
    classId: 'STANDARD',
    seed: 9001,
    player2Active: true,
    p1Build: twoPlayerBuild,
    p2Build: twoPlayerBuild,
  });
  const roomMessages = [];
  const roomSocket = {
    readyState: 3,
    send(message) {
      roomMessages.push(JSON.parse(message));
    },
  };
  const twoPlayerRoom = new PrivateRaceRoom({
    id: 'live-2p-room-test',
    descriptor: twoPlayerDescriptor,
    userId: 1,
    ws: roomSocket,
    username: 'LiveTest',
    dbGet: async () => null,
    dbRun: async () => ({ changes: 0 }),
  });
  twoPlayerRoom.phase = 'RACING';
  twoPlayerRoom.handleInput('P1', {
    raceId: 'live-2p-room-test',
    round: 0,
    seq: 11,
    input: { throttle: 0.4, brake: 0, steer: 0.2 },
  });
  twoPlayerRoom.handleInput('P2', {
    raceId: 'live-2p-room-test',
    round: 0,
    seq: 7,
    input: { throttle: 0.8, brake: 0, steer: -0.3 },
  });
  assert.equal(twoPlayerRoom.clients.get('P1').latestSeq, 11);
  assert.equal(twoPlayerRoom.clients.get('P2').latestSeq, 7);
  twoPlayerRoom.handleInput('P2', {
    raceId: 'live-2p-room-test',
    round: 0,
    seq: 6,
    input: { throttle: 1, brake: 0, steer: 1 },
  });
  assert.equal(twoPlayerRoom.clients.get('P2').latestSeq, 7);
  twoPlayerRoom.clients.get('P2').connected = false;
  roomSocket.readyState = 1;
  twoPlayerRoom._broadcastSnapshot();
  const roomSnapshot = roomMessages.find((message) => message.type === 'state_snapshot');
  assert.ok(roomSnapshot, 'Private room snapshot was not broadcast');
  assert.equal(roomSnapshot.racers.find((r) => r.id === 'P1').disconnected, false);
  assert.equal(roomSnapshot.racers.find((r) => r.id === 'P2').disconnected, true);
  const snapshotAiRacers = roomSnapshot.racers.filter((r) => r.id !== 'P1' && r.id !== 'P2');
  assert.ok(snapshotAiRacers.length > 0, 'Private race snapshot must include AI racers');
  assert.ok(
    snapshotAiRacers.every((r) => !r.disconnected),
    'AI racers must not be marked disconnected'
  );
  twoPlayerRoom.close();

  // Split-screen P2 must race a different car than P1.
  await withUserLock(1, async () => {
    const st = await loadPlayerStateUnlocked(db, 1);
    const p2Car = makeStarterBuild();
    p2Car.name = 'P2 CAR';
    st.builds.push(p2Car);
    await savePlayerStateUnlocked(db, 1, st);
  });
  const p2CarIdx = (await loadPlayerSave(db, 1)).builds.findIndex((b) => b.name === 'P2 CAR');
  const sameCar = await startContestSession(db, {
    userId: 1,
    cupId: 'green-circle',
    classId: 'LOW',
    player2Active: true,
    player2BuildIdx: (await loadPlayerSave(db, 1)).activeBuildIdx,
    clientRequestId: 'live-contest-same-car',
  });
  assert.equal(sameCar.code, 'SAME_VEHICLE', 'P2 cannot race P1\'s car');
  const contestStart = await startContestSession(db, {
    userId: 1,
    cupId: 'green-circle',
    classId: 'LOW',
    player2Active: true,
    player2BuildIdx: p2CarIdx,
    clientRequestId: 'live-contest-test',
  });
  assert.equal(contestStart.ok, true, contestStart.error);
  const beforeCancel = await db.get('SELECT money FROM player_saves WHERE user_id = 1');
  await setCareerDay(db, 1, 'contest'); // the first contest moved the clock to 7:00 PM
  const canceledStart = await startContestSession(db, {
    userId: 1,
    cupId: 'blue-square',
    classId: 'LOW',
    player2Active: false,
    clientRequestId: 'live-contest-cancel-test',
  });
  assert.equal(canceledStart.ok, true, canceledStart.error);
  const canceled = await cancelRaceSession(db, {
    userId: 1,
    mode: 'CONTEST',
    raceId: canceledStart.data.contestId,
    round: 0,
  });
  assert.equal(canceled.ok, true, canceled.error);
  assert.equal(canceled.data.refunded, canceledStart.data.entryFee);
  const canceledAgain = await cancelRaceSession(db, {
    userId: 1,
    mode: 'CONTEST',
    raceId: canceledStart.data.contestId,
    round: 0,
  });
  assert.equal(canceledAgain.ok, true);
  assert.equal(canceledAgain.data.refunded, canceledStart.data.entryFee);
  const afterCancel = await db.get('SELECT money FROM player_saves WHERE user_id = 1');
  assert.equal(afterCancel.money, beforeCancel.money);
  const contestTerminal = {
    raceId: contestStart.data.contestId,
    round: 0,
    terminalTick: 500,
    raceTime: 8,
    mode: 'CONTEST',
    standings: [
      { id: 'P2', rank: 1, finished: true, exploded: false, finishTime: 8 },
      { id: 'P1', rank: 2, finished: true, exploded: false, finishTime: 9 },
    ],
    p1: { id: 'P1', playerNum: 1, finished: true, exploded: false, rank: 2, finishTime: 9, brokenPartUids: ['ignored'] },
    p2: { id: 'P2', playerNum: 2, finished: true, exploded: false, rank: 1, finishTime: 8, brokenPartUids: [] },
  };
  const contestFirst = await settleLiveContestFinish(db, {
    userId: 1,
    contestId: contestStart.data.contestId,
    terminalResult: contestTerminal,
  });
  assert.equal(contestFirst.ok, true, contestFirst.error);
  assert.equal(contestFirst.data.won, true);
  assert.equal(contestFirst.data.payout, contestStart.data.prize);
  const contestDuplicate = await settleLiveContestFinish(db, {
    userId: 1,
    contestId: contestStart.data.contestId,
    terminalResult: contestTerminal,
  });
  assert.equal(contestDuplicate.data.receiptId, contestFirst.data.receiptId);

  await setCareerDay(db, 1, 'tournament');
  const tournStart = await startTournamentSession(db, {
    userId: 1,
    cupId: 'green-circle',
    classId: 'LOW',
    player2Active: false,
    clientRequestId: 'live-tournament-test',
  });
  assert.equal(tournStart.ok, true, tournStart.error);
  let payoutReceipts = 0;
  let finalPayout = 0;
  for (let round = 0; round < 6; round++) {
    const terminal = {
      raceId: tournStart.data.tournamentId,
      round,
      terminalTick: 600 + round,
      raceTime: 10 + round,
      mode: 'TOURNAMENT',
      standings: [{ id: 'P1', rank: 1, finished: true, exploded: false, finishTime: 10 + round }],
      p1: { id: 'P1', playerNum: 1, finished: true, exploded: false, rank: 1, finishTime: 10 + round, brokenPartUids: [] },
      p2: null,
    };
    const settled = await settleLiveTournamentRoundFinish(db, {
      userId: 1,
      tournamentId: tournStart.data.tournamentId,
      round,
      terminalResult: terminal,
    });
    assert.equal(settled.ok, true, settled.error);
    payoutReceipts++;
    if (round === 5) finalPayout = settled.data.finalPayout;
  }
  assert.equal(payoutReceipts, 6);
  assert.equal(finalPayout, getTournamentPayout('green-circle', 1, 'LOW'));

  // Verify PrivateRaceRoom immediately persists broken parts to SQLite before finish/disconnect/forfeit
  const breakStart = await startTimeTrialSession(db, {
    userId: 1,
    mapId: 'canyon-rally',
    weather: 'clear',
    player2Active: false,
    clientRequestId: 'live-immediate-break-test',
  });
  assert.equal(breakStart.ok, true, breakStart.error);

  const breakSent = [];
  const breakWs = {
    readyState: 1,
    send(raw) { breakSent.push(JSON.parse(raw)); },
  };
  const breakRoom = new PrivateRaceRoom({
    id: breakStart.data.raceId,
    descriptor: breakStart.data.descriptor,
    userId: 1,
    ws: breakWs,
    username: 'LiveTest',
    dbGet: db.get,
    dbRun: db.run,
    dbAll: db.all,
    onClose: () => {},
  });
  try {
    breakRoom.phase = 'RACING';
    breakRoom.sim.p1.integrity = -1;
    assert.equal(handleIntegrityDepleted(breakRoom.sim.p1, []), false, 'Breaking a part restores integrity without exploding');
    assert.equal(breakRoom.sim.p1.brokenPartUids.length, 1, 'Expected exactly 1 broken part UID');
    const brokenUid = breakRoom.sim.p1.brokenPartUids[0];
    breakRoom._emitBrokenPartEvents();
    await breakRoom._breakCommitChain;

    // Simulate player disconnecting / closing tab immediately without finishing or waiting for grace timeout
    breakRoom.handleDisconnect();
    breakRoom.close();

    assert.ok(
      breakSent.some((m) => m.type === 'part_broken' && Array.isArray(m.events) && m.events.length === 1),
      'Client must receive part_broken alert immediately'
    );
    assert.ok(
      breakSent.some((m) => m.type === 'player_state_sync' && m.player && Array.isArray(m.brokenParts) && m.brokenParts.some((bp) => bp.uid === brokenUid)),
      'Client must receive player_state_sync with persisted broken part'
    );

    const persistedPlayer = await loadPlayerSave(db, 1);
    const activeBuild = persistedPlayer.builds[persistedPlayer.activeBuildIdx];
    const allParts = Object.values(activeBuild.parts || {}).flat().filter(Boolean);
    const persistedBroken = allParts.find((p) => p.uid === brokenUid);
    assert.ok(persistedBroken && persistedBroken.broken === true, 'Broken part must already be persisted in SQLite after immediate disconnect');
  } finally {
    breakRoom.close();
  }

  console.log('[PASS] Live authority terminal persistence, immediate breakage persistence, and duplicate receipt');
  await db.close();
}

main().catch(async (err) => {
  console.error(err);
  process.exit(1);
});
