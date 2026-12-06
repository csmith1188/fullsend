// Automated Settlement, Idempotency, Atomicity & Extrapolator Regression Suite
// Uses an isolated temporary SQLite database (never touches production db/database.db).

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sqlite3 from 'sqlite3';

process.env.SILENCE_RACE_AUDIT_LOGS = '1';

import {
  SIM_PROTOCOL_VERSION,
  FIXED_DT,
  buildRaceDescriptor,
  createRaceSimulation,
  stepRaceSimulation,
  normalizeRaceInput,
  encodeRaceInputFrame,
  buildCheckpointEntry,
  REPLAY_CHECKPOINT_INTERVAL,
} from '../public/src/race-sim.js';
import { extrapolateUnfinishedRacers } from '../public/src/race-extrapolator.js';
import { initAIProfile, computeAIInput } from '../public/src/ai.js';
import { loadServerTrack } from '../server/track-loader.mjs';
import {
  loadPlayerSave,
  creditMoney,
  makeStarterBuild,
  savePlayerStateUnlocked,
  loadPlayerStateUnlocked,
  withUserLock,
} from '../server/player-service.mjs';
import {
  startTimeTrialSession,
  startTournamentSession,
  startContestSession,
  commitRaceWreckDamage,
  selectTournamentBackupBuild,
  settleTimeTrialFinish,
  settleTournamentRoundFinish,
  settleContestFinish,
} from '../server/race-settlement.mjs';
import { getCupById, getCupEntryFee, getContestEntryFee, getContestPrize, getTournamentPayout } from '../public/src/track-data.js';

function createTempDb() {
  const tmpFile = path.join(os.tmpdir(), `fullsend-test-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
  const rawDb = new sqlite3.Database(tmpFile);
  const run = (sql, params = []) =>
    new Promise((resolve, reject) => {
      rawDb.run(sql, params, function (err) {
        if (err) reject(err);
        else resolve({ lastID: this.lastID, changes: this.changes });
      });
    });
  const get = (sql, params = []) =>
    new Promise((resolve, reject) => {
      rawDb.get(sql, params, (err, row) => {
        if (err) reject(err);
        else resolve(row);
      });
    });
  const all = (sql, params = []) =>
    new Promise((resolve, reject) => {
      rawDb.all(sql, params, (err, rows) => {
        if (err) reject(err);
        else resolve(rows || []);
      });
    });
  const exec = (sql) =>
    new Promise((resolve, reject) => {
      rawDb.exec(sql, (err) => {
        if (err) reject(err);
        else resolve();
      });
    });
  const close = () =>
    new Promise((resolve) => {
      rawDb.close(() => {
        try {
          if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
        } catch {
          // ignore cleanup error
        }
        resolve();
      });
    });
  return { rawDb, run, get, all, exec, close, tmpFile };
}

async function initSchema(db) {
  const sql = fs.readFileSync(path.resolve('db/init.sql'), 'utf8');
  await db.exec(sql);
  await db.run('INSERT INTO users (id, username, formbar_id) VALUES (1, ?, ?)', ['TestDriver', 1001]);
}

/**
 * Drive a descriptor headlessly using the exact shared race-sim module to produce
 * authentic RLE inputs and checkpoints.
 */
function simulateDescriptorToFinish(descriptor, { maxTicks = 60 * 240, forceBreakCount = 0, forfeitAtTick = null } = {}) {
  const track = loadServerTrack(descriptor.mapId, Boolean(descriptor.isRain));
  const sim = createRaceSimulation(descriptor, track);
  assert.equal(sim.ok, true, `createRaceSimulation failed: ${sim.error}`);

  initAIProfile(sim.p1, 0, 1.12, descriptor.seed);
  if (sim.player2Active && sim.p2) {
    initAIProfile(sim.p2, 1, 1.05, descriptor.seed + 17);
  }

  const p1RLE = [];
  const p2RLE = [];
  const checkpoints = [];
  const particles = [];

  for (let t = 0; t < maxTicks; t++) {
    particles.length = 0;
    let p1Input = null;
    let p2Input = null;

    if (!sim.p1.finished) {
      const raw1 = computeAIInput(sim.p1, track, sim.racers, sim.p1, FIXED_DT, sim.totalLaps);
      p1Input = normalizeRaceInput({
        ...raw1,
        boost: forceBreakCount > 0 && sim.p1.brokenPartUids.length < forceBreakCount ? true : raw1.boost,
        shiftUp: sim.p1.transmission === 'MANUAL' && sim.p1.rpm >= 0.9 && sim.p1.gear < 5,
        shiftDown: sim.p1.transmission === 'MANUAL' && sim.p1.rpm <= 0.35 && sim.p1.gear > 1,
      });
      encodeRaceInputFrame(p1RLE, p1Input);
    }

    if (sim.player2Active && sim.p2 && !sim.p2.finished) {
      const raw2 = computeAIInput(sim.p2, track, sim.racers, sim.p2, FIXED_DT, sim.totalLaps);
      p2Input = normalizeRaceInput({
        ...raw2,
        shiftUp: sim.p2.transmission === 'MANUAL' && sim.p2.rpm >= 0.9 && sim.p2.gear < 5,
        shiftDown: sim.p2.transmission === 'MANUAL' && sim.p2.rpm <= 0.35 && sim.p2.gear > 1,
      });
      encodeRaceInputFrame(p2RLE, p2Input);
    }

    const stepRes = stepRaceSimulation(sim, {
      p1Input,
      p2Input,
      isRacing: true,
      particles,
    });

    if (sim.tick % REPLAY_CHECKPOINT_INTERVAL === 0) {
      checkpoints.push(buildCheckpointEntry(sim.tick, sim.racers));
    }

    if (forfeitAtTick != null && sim.tick >= forfeitAtTick) {
      return { sim, p1RLE, p2RLE, checkpoints, forfeit: true };
    }
    if (sim.p1.spec && sim.p1.spec.noPowerOutput && sim.p1.speed < 1 && sim.tick > 180) {
      return { sim, p1RLE, p2RLE, checkpoints, forfeit: true };
    }
    if (stepRes.allHumansDone) {
      return { sim, p1RLE, p2RLE, checkpoints, forfeit: false };
    }
  }
  throw new Error(`Simulation did not terminate within ${maxTicks} ticks on ${descriptor.mapId}`);
}

async function testExtrapolatorIsolation() {
  const build = makeStarterBuild();
  const descriptor = buildRaceDescriptor({
    mode: 'CONTEST',
    mapId: 'canyon-rally',
    weather: 'clear',
    isRain: false,
    totalLaps: 1,
    includeAI: true,
    classId: 'LOW',
    seed: 4242,
    p1Build: build,
  });
  const track = loadServerTrack('canyon-rally', false);
  const sim = createRaceSimulation(descriptor, track);
  assert.equal(sim.ok, true);

  // Force low integrity on an AI racer so extrapolation triggers part breakage
  sim.racers[1].integrity = 2;
  const beforeSnapshot = JSON.stringify(
    sim.racers.map((r) => ({
      x: r.x,
      y: r.y,
      integrity: r.integrity,
      liveBuild: r.liveBuild,
      brokenPartUids: r.brokenPartUids,
      brokenEvents: r.brokenEvents,
      ai: r.ai,
    }))
  );

  const r1 = extrapolateUnfinishedRacers({
    racers: sim.racers,
    track,
    boulders: sim.boulders,
    raceTime: 0,
    totalLaps: 1,
    seed: 4242,
  });
  const r2 = extrapolateUnfinishedRacers({
    racers: sim.racers,
    track,
    boulders: sim.boulders,
    raceTime: 0,
    totalLaps: 1,
    seed: 4242,
  });

  const afterSnapshot = JSON.stringify(
    sim.racers.map((r) => ({
      x: r.x,
      y: r.y,
      integrity: r.integrity,
      liveBuild: r.liveBuild,
      brokenPartUids: r.brokenPartUids,
      brokenEvents: r.brokenEvents,
      ai: r.ai,
    }))
  );

  assert.equal(afterSnapshot, beforeSnapshot, 'Extrapolator must NOT mutate live racers or nested liveBuild');
  assert.deepEqual(
    r1.map((x) => ({ id: x.id, rank: x.rank, finishTime: x.finishTime, exploded: x.exploded })),
    r2.map((x) => ({ id: x.id, rank: x.rank, finishTime: x.finishTime, exploded: x.exploded })),
    'Repeated extrapolations must be identical'
  );
  console.log('[PASS] Extrapolator deep-clone isolation & repeatability');
}

async function testTimeTrialLifecycleAndIdempotency(db) {
  const userId = 1;
  const reqId = 'tt-req-1';

  // Idempotent start
  const s1 = await startTimeTrialSession(db, { userId, mapId: 'canyon-rally', weather: 'clear', clientRequestId: reqId });
  const s2 = await startTimeTrialSession(db, { userId, mapId: 'canyon-rally', weather: 'clear', clientRequestId: reqId });
  assert.equal(s1.ok, true);
  assert.equal(s2.ok, true);
  assert.equal(s1.data.raceId, s2.data.raceId, 'Duplicate start with same clientRequestId must return same raceId');

  const { raceId, descriptor } = s1.data;

  // 1. Rejected replay (empty input) must NOT consume session
  const bad1 = await settleTimeTrialFinish(db, {
    userId,
    playerName: 'TestDriver',
    raceId,
    p1Inputs: [],
    checkpoints: [],
    protocolVersion: SIM_PROTOCOL_VERSION,
  });
  assert.equal(bad1.ok, false);
  assert.equal(bad1.code, 'REPLAY_INCOMPLETE');

  // 2. Version mismatch must NOT consume session
  const badVer = await settleTimeTrialFinish(db, {
    userId,
    playerName: 'TestDriver',
    raceId,
    p1Inputs: [[10, 1, 0, 0, 0]],
    checkpoints: [],
    protocolVersion: 999,
  });
  assert.equal(badVer.ok, false);
  assert.equal(badVer.code, 'VERSION_MISMATCH');

  // 3. Malformed RLE must be rejected cleanly
  const badRle = await settleTimeTrialFinish(db, {
    userId,
    playerName: 'TestDriver',
    raceId,
    p1Inputs: [[-5, 1, 0, 0, 0]],
    checkpoints: [],
    protocolVersion: SIM_PROTOCOL_VERSION,
  });
  assert.equal(badRle.ok, false);
  assert.equal(badRle.code, 'INVALID_INPUT_LOG');

  // Now simulate legitimate finish on the EXACT same session (proving rejections did not consume it!)
  const runData = simulateDescriptorToFinish(descriptor);

  // Seed 6 faster rivals so our finish is outside top 6 (must still persist!)
  for (let i = 0; i < 6; i++) {
    await db.run(
      `INSERT INTO leaderboard_entries (map_id, user_id, player_name, build_name, total_time, best_lap, is_rival, is_wet, weather)
       VALUES ('canyon-rally', NULL, ?, 'FAST BOT', ?, ?, 1, 0, 'clear')`,
      [`FAST_${i}`, 20 + i, (20 + i) / 3]
    );
  }

  const getBoardForMap = async (mapId, uid, weather) => {
    const rows = await db.all(
      'SELECT id, player_name AS name, build_name AS build, total_time AS time FROM leaderboard_entries WHERE map_id = ? AND weather = ? ORDER BY total_time ASC LIMIT 6',
      [mapId, weather]
    );
    return rows;
  };

  // 4. Inject DB fault mid-transaction -> must roll back atomically and leave session retryable
  const faultRes = await settleTimeTrialFinish(db, {
    userId,
    playerName: 'TestDriver',
    raceId,
    p1Inputs: runData.p1RLE,
    checkpoints: runData.checkpoints,
    protocolVersion: SIM_PROTOCOL_VERSION,
    getBoardForMap,
    faultHook: async (stage) => {
      if (stage === 'before_receipt') throw new Error('Simulated SQLite disk full');
    },
  });
  assert.equal(faultRes.ok, false);
  assert.equal(faultRes.status, 500);
  assert.equal(faultRes.code, 'SETTLEMENT_FAILED');

  const rowsAfterFault = await db.all('SELECT id FROM leaderboard_entries WHERE user_id = ?', [userId]);
  assert.equal(rowsAfterFault.length, 0, 'Rolled-back transaction must NOT leave partial leaderboard rows');

  // 5. Retry exact same finish -> succeeds, persists even though outside top 6!
  const ok1 = await settleTimeTrialFinish(db, {
    userId,
    playerName: 'TestDriver',
    raceId,
    p1Inputs: runData.p1RLE,
    checkpoints: runData.checkpoints,
    protocolVersion: SIM_PROTOCOL_VERSION,
    getBoardForMap,
  });
  assert.equal(ok1.ok, true, `Time Trial retry failed: ${ok1.error}`);
  assert.equal(ok1.data.verified, true);
  assert.equal(ok1.data.rank, null, 'Outside top-6 should have rank=null');
  assert.equal(ok1.data.insertedLeaderboardIds.length, 1, 'Outside top-6 must still persist leaderboard entry');

  // 6. Retry again (idempotent) -> returns same receipt, ZERO duplicate leaderboard entries
  const ok2 = await settleTimeTrialFinish(db, {
    userId,
    playerName: 'TestDriver',
    raceId,
    p1Inputs: runData.p1RLE,
    checkpoints: runData.checkpoints,
    protocolVersion: SIM_PROTOCOL_VERSION,
    getBoardForMap,
  });
  assert.equal(ok2.ok, true);
  assert.equal(ok2.data.idempotentReplay, true);
  const rowsAfterRetry = await db.all('SELECT id FROM leaderboard_entries WHERE user_id = ?', [userId]);
  assert.equal(rowsAfterRetry.length, 1, 'Idempotent retry must NOT duplicate leaderboard entries');

  // 7. Different payload on already-settled raceId -> 409 ALREADY_SETTLED
  const conflict = await settleTimeTrialFinish(db, {
    userId,
    playerName: 'TestDriver',
    raceId,
    p1Inputs: [[1, 1, 0, 0, 0]],
    checkpoints: [],
    forfeit: true,
    protocolVersion: SIM_PROTOCOL_VERSION,
    getBoardForMap,
  });
  assert.equal(conflict.ok, false);
  assert.equal(conflict.status, 409);
  assert.equal(conflict.code, 'ALREADY_SETTLED');

  console.log('[PASS] Time Trial lifecycle, fault rollback, non-top-6 persistence, and idempotency');
}

async function resetFreshBuild(db, userId, { highQuality = false } = {}) {
  await withUserLock(userId, async () => {
    const state = await loadPlayerStateUnlocked(db, userId);
    const b = makeStarterBuild();
    if (highQuality) {
      b.chassisQuality = 'HIGH';
      for (const k of Object.keys(b.parts)) {
        if (b.parts[k] && typeof b.parts[k] === 'object') {
          b.parts[k].quality = 'HIGH';
        }
      }
    }
    const backup = makeStarterBuild();
    backup.name = 'BACKUP RIG';
    state.builds = [b, backup];
    state.activeBuildIdx = 0;
    await savePlayerStateUnlocked(db, userId, state);
  });
}

async function testContestAtomicityAndConcurrency(db) {
  const userId = 1;
  await resetFreshBuild(db, userId, { highQuality: true });
  const before = await loadPlayerSave(db, userId);
  const cup = getCupById('green-circle');
  const entryFee = getContestEntryFee(cup, 'LOW');
  const prize = getContestPrize(cup, 'LOW');

  // Idempotent start (duplicate clientRequestId must deduct entry fee ONCE)
  const [st1, st2] = await Promise.all([
    startContestSession(db, { userId, cupId: 'green-circle', classId: 'LOW', clientRequestId: 'contest-req-1' }),
    startContestSession(db, { userId, cupId: 'green-circle', classId: 'LOW', clientRequestId: 'contest-req-1' }),
  ]);
  assert.equal(st1.ok, true);
  assert.equal(st2.ok, true);
  assert.equal(st1.data.contestId, st2.data.contestId);
  const afterStart = await loadPlayerSave(db, userId);
  assert.equal(afterStart.money, before.money - entryFee, 'Entry fee must be deducted exactly once');

  const { contestId, descriptor } = st1.data;
  // Use a short 1-lap descriptor override? No — test the real descriptor via forfeit + another real finish!
  // First verify rejected finish does NOT consume session
  const rej = await settleContestFinish(db, {
    userId,
    contestId,
    p1Inputs: [],
    checkpoints: [],
    protocolVersion: SIM_PROTOCOL_VERSION,
  });
  assert.equal(rej.ok, false);
  assert.equal(rej.code, 'REPLAY_INCOMPLETE');

  // Simulate real race finish
  const runData = simulateDescriptorToFinish(descriptor, { maxTicks: 60 * 600 });

  // Inject DB fault before receipt -> must roll back balance cleanly
  const fault = await settleContestFinish(db, {
    userId,
    contestId,
    p1Inputs: runData.p1RLE,
    checkpoints: runData.checkpoints,
    forfeit: runData.forfeit,
    protocolVersion: SIM_PROTOCOL_VERSION,
    faultHook: async (stage) => {
      if (stage === 'before_receipt') throw new Error('Simulated crash after credit');
    },
  });
  assert.equal(fault.ok, false);
  assert.equal(fault.code, 'SETTLEMENT_FAILED');
  const afterFault = await loadPlayerSave(db, userId);
  assert.equal(afterFault.money, afterStart.money, 'Rolled-back Contest settlement must not alter balance');

  // Concurrent double-POST of valid finish -> must settle ONCE, no duplicate payout!
  const [fin1, fin2] = await Promise.all([
    settleContestFinish(db, {
      userId,
      contestId,
      p1Inputs: runData.p1RLE,
      checkpoints: runData.checkpoints,
      forfeit: runData.forfeit,
      protocolVersion: SIM_PROTOCOL_VERSION,
    }),
    settleContestFinish(db, {
      userId,
      contestId,
      p1Inputs: runData.p1RLE,
      checkpoints: runData.checkpoints,
      forfeit: runData.forfeit,
      protocolVersion: SIM_PROTOCOL_VERSION,
    }),
  ]);
  assert.equal(fin1.ok, true);
  assert.equal(fin2.ok, true);
  assert.equal(fin1.data.payout, fin2.data.payout);
  const expectedPayout = fin1.data.won ? prize : 0;
  assert.equal(fin1.data.payout, expectedPayout);
  const afterFinish = await loadPlayerSave(db, userId);
  assert.equal(
    afterFinish.money,
    afterStart.money + expectedPayout,
    'Concurrent double-POST must credit Contest prize at most once'
  );

  console.log(`[PASS] Contest atomicity, fault rollback, and concurrent double-POST protection (won=${fin1.data.won}, payout=$${expectedPayout})`);
}

async function testFullTournamentWithRejectionRepairAndBackup(db) {
  const userId = 1;
  // Give player cash and a 2nd race-ready backup build so we can test backup switching
  await creditMoney(db, userId, 5000);
  await resetFreshBuild(db, userId, { highQuality: true });

  const before = await loadPlayerSave(db, userId);
  const cup = getCupById('green-circle');
  const entryFee = getCupEntryFee(cup, 'LOW');

  const startRes = await startTournamentSession(db, {
    userId,
    cupId: 'green-circle',
    classId: 'LOW',
    clientRequestId: 'tourn-req-1',
  });
  assert.equal(startRes.ok, true);
  const { tournamentId } = startRes.data;
  let currentDescriptor = startRes.data.descriptor;

  const afterStart = await loadPlayerSave(db, userId);
  assert.equal(afterStart.money, before.money - entryFee, 'Tournament entry fee deducted once');

  // 1. Reject Round 0 -> must NOT advance round, and submitting Round 1 must return ROUND_MISMATCH!
  const badR0 = await settleTournamentRoundFinish(db, {
    userId,
    tournamentId,
    round: 0,
    p1Inputs: [],
    checkpoints: [],
    protocolVersion: SIM_PROTOCOL_VERSION,
  });
  assert.equal(badR0.ok, false);
  assert.equal(badR0.code, 'REPLAY_INCOMPLETE');

  const mismatchR1 = await settleTournamentRoundFinish(db, {
    userId,
    tournamentId,
    round: 1,
    p1Inputs: [[1, 0, 0, 0, 0]],
    forfeit: true,
    protocolVersion: SIM_PROTOCOL_VERSION,
  });
  assert.equal(mismatchR1.ok, false);
  assert.equal(mismatchR1.code, 'ROUND_MISMATCH');
  assert.equal(mismatchR1.expectedRound, 0);

  // 2. Round 0: commit 1 broken required part via wreck endpoint, then finish cleanly -> Pit Girl must repair it!
  const firstReqPartUid = currentDescriptor.p1Build.parts.frontBrakes.uid;
  const wreckRes = await commitRaceWreckDamage(db, {
    userId,
    mode: 'TOURNAMENT',
    raceId: tournamentId,
    round: 0,
    brokenPartUids: [firstReqPartUid],
  });
  assert.equal(wreckRes.ok, true);
  assert.equal(wreckRes.data.brokenParts.length, 1);

  const r0Run = simulateDescriptorToFinish(currentDescriptor, { maxTicks: 60 * 600 });
  const r0Res = await settleTournamentRoundFinish(db, {
    userId,
    tournamentId,
    round: 0,
    p1Inputs: r0Run.p1RLE,
    checkpoints: r0Run.checkpoints,
    forfeit: r0Run.forfeit,
    protocolVersion: SIM_PROTOCOL_VERSION,
  });
  assert.equal(r0Res.ok, true, `Round 0 failed: ${r0Res.error}`);
  assert.equal(r0Res.data.isFinalRound, false);
  if (!r0Res.data.p1.exploded) {
    assert.ok(r0Res.data.pitGirlRepairedPart, 'Pit Girl must repair single broken required part on clean finish');
    assert.equal(r0Res.data.pitGirlRepairedPart.uid, firstReqPartUid);
    assert.equal(
      r0Res.data.nextDescriptor.p1Build.parts.frontBrakes.broken,
      false,
      'Next round descriptor must reflect Pit Girl repair'
    );
  }
  currentDescriptor = r0Res.data.nextDescriptor;

  // 3. Round 1: forfeit with 2 broken parts -> switch to backup build (idx 1) for Round 2!
  const reqUidA = currentDescriptor.p1Build.parts.engine.uid;
  const reqUidB = currentDescriptor.p1Build.parts.tires.uid;
  await commitRaceWreckDamage(db, {
    userId,
    mode: 'TOURNAMENT',
    raceId: tournamentId,
    round: 1,
    brokenPartUids: [reqUidA, reqUidB],
  });
  const r1Forfeit = simulateDescriptorToFinish(currentDescriptor, { forfeitAtTick: 30 });
  const r1Res = await settleTournamentRoundFinish(db, {
    userId,
    tournamentId,
    round: 1,
    p1Inputs: r1Forfeit.p1RLE,
    checkpoints: r1Forfeit.checkpoints,
    forfeit: true,
    protocolVersion: SIM_PROTOCOL_VERSION,
  });
  assert.equal(r1Res.ok, true);
  assert.equal(r1Res.data.p1.exploded, true);
  assert.equal(r1Res.data.pitGirlRepairedPart, null, 'Forfeit with 2 broken parts must NOT get Pit Girl repair');

  // Switch to backup vehicle (index 1)
  const switchRes = await selectTournamentBackupBuild(db, {
    userId,
    tournamentId,
    buildIdx: 1,
  });
  assert.equal(switchRes.ok, true, `Backup build switch failed: ${switchRes.error}`);
  assert.equal(switchRes.data.descriptor.p1Build.name, 'BACKUP RIG');
  currentDescriptor = switchRes.data.descriptor;

  // 4. Complete Rounds 2, 3, 4, 5 (forfeit fast so test stays quick, and verify final payout + idempotency!)
  let finalRes = null;
  for (let rd = 2; rd < 6; rd++) {
    const run = simulateDescriptorToFinish(currentDescriptor, { forfeitAtTick: 20 });
    const res = await settleTournamentRoundFinish(db, {
      userId,
      tournamentId,
      round: rd,
      p1Inputs: run.p1RLE,
      checkpoints: run.checkpoints,
      forfeit: true,
      protocolVersion: SIM_PROTOCOL_VERSION,
    });
    assert.equal(res.ok, true, `Round ${rd} failed: ${res.error}`);
    if (rd < 5) {
      assert.equal(res.data.isFinalRound, false);
      currentDescriptor = res.data.nextDescriptor;
    } else {
      assert.equal(res.data.isFinalRound, true);
      finalRes = res.data;
    }
  }

  assert.ok(finalRes, 'Final round should return settlement');
  const p1ChampRank = finalRes.champTable.findIndex((e) => e.playerNum === 1 || (e.isPlayer && !e.playerNum)) + 1;
  const expectedPayout = getTournamentPayout(cup, p1ChampRank, 'LOW');
  assert.equal(finalRes.finalPayout, expectedPayout);

  const afterFinal = await loadPlayerSave(db, userId);
  assert.equal(afterFinal.money, afterStart.money + expectedPayout, 'Final tournament payout credited once');

  // Retry final round -> idempotent, NO duplicate payout!
  const lastRun = simulateDescriptorToFinish(currentDescriptor, { forfeitAtTick: 20 });
  const retryFinal = await settleTournamentRoundFinish(db, {
    userId,
    tournamentId,
    round: 5,
    p1Inputs: lastRun.p1RLE,
    checkpoints: lastRun.checkpoints,
    forfeit: true,
    protocolVersion: SIM_PROTOCOL_VERSION,
  });
  assert.equal(retryFinal.ok, true);
  assert.equal(retryFinal.data.idempotentReplay, true);
  const afterRetryFinal = await loadPlayerSave(db, userId);
  assert.equal(afterRetryFinal.money, afterFinal.money, 'Retrying final round must NEVER duplicate payout');

  console.log(`[PASS] Full 6-round Tournament (rejection, Pit Girl repair, backup switch, final payout=$${expectedPayout}, idempotent retry)`);
}

async function main() {
  const db = createTempDb();
  try {
    await initSchema(db);
    await testExtrapolatorIsolation();
    await testTimeTrialLifecycleAndIdempotency(db);
    await testContestAtomicityAndConcurrency(db);
    await testFullTournamentWithRejectionRepairAndBackup(db);
    console.log('\nAll settlement & integration tests passed.');
  } finally {
    await db.close();
  }
}

main().catch((err) => {
  console.error('\nSettlement integration test failed:', err);
  process.exit(1);
});
