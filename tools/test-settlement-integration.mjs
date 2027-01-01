// Automated Settlement, Idempotency, Atomicity & Extrapolator Regression Suite
// Uses an isolated temporary SQLite database (never touches production db/database.db).

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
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
import { computeBuildStats } from '../public/src/parts-data.js';
import { loadServerTrack } from '../server/track-loader.mjs';
import {
  loadPlayerSave,
  creditMoney,
  makeStarterBuild,
  savePlayerStateUnlocked,
  loadPlayerStateUnlocked,
  withUserLock,
  validateGarageAction,
  executeGarageAction,
} from '../server/player-service.mjs';
import { PIT_STOP_QUESTIONS } from '../public/src/cargo.js';
import {
  startTimeTrialSession,
  startTournamentSession,
  startContestSession,
  commitRaceWreckDamage,
  selectTournamentBackupBuild,
  getOpenPitStop,
  spendPitStopQuestion,
  finishTournamentPitStop,
  settleTimeTrialFinish,
  settleTournamentRoundFinish,
  settleContestFinish,
  settleLiveTimeTrialFinish,
  settleLiveTournamentRoundFinish,
  settleLiveContestFinish,
} from '../server/race-settlement.mjs';
import { auditLiveServerRace } from '../server/replay-verifier.mjs';
import { stepHumanFinishWindow, FINISH_GRACE_SEC } from '../server/race-room-core.mjs';
import { recordServerRaceLeaderboardEntry, TOP_REPLAYS_LIMIT } from '../server/leaderboard-service.mjs';
import { setCareerDay } from './test-support/career-day.mjs';
import { getMapsByCup, getCupById, getCupEntryFee, getContestEntryFee, getContestPrize, getTournamentPayout } from '../public/src/track-data.js';

// Race seeds, part uids and breakage rolls are random in production. Pin them here so a scenario
// does not pass or fail depending on whether the scripted driver happened to wreck.
// Set TEST_SEED to explore other sequences. main() pins again before each scenario, so code that
// draws more or fewer random numbers in one cannot change the race seeds of the next.
function pinRandom() {
  let state = (Number(process.env.TEST_SEED) || 1) >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (t ^ (t >>> 14)) >>> 0;
  };
  Math.random = () => next() / 4294967296;
  crypto.randomBytes = (size) => Buffer.from(Array.from({ length: size }, () => next() & 0xff));
}
pinRandom();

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
// Drives a manual car the way a player would. The AI's reverse request (brake + reverse) is an
// automatic-gearbox action: on a manual it shifts down into R and backs out on throttle, then
// shifts back into 1st when the AI stops reversing. Otherwise it shifts by RPM.
function manualHarnessInput(racer, raw) {
  if (racer.transmission !== 'MANUAL') return { ...raw, shiftUp: false, shiftDown: false };
  if (raw.reverse) {
    if (racer.gear > 0) return { ...raw, shiftUp: false, shiftDown: true };
    return { ...raw, throttle: raw.brake > 0 ? raw.brake : 1, brake: 0, shiftUp: false, shiftDown: false };
  }
  if (racer.gear === 0) return { ...raw, shiftUp: true, shiftDown: false };
  return {
    ...raw,
    shiftUp: racer.rpm >= 0.9 && racer.gear < 5,
    shiftDown: racer.rpm <= 0.35 && racer.gear > 1,
  };
}

function simulateDescriptorToFinish(descriptor, { maxTicks = 60 * 240, forceBreakCount = 0, forfeitAtTick = null } = {}) {
  const track = loadServerTrack(descriptor.mapId, Boolean(descriptor.isRain), descriptor.weather);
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
        ...manualHarnessInput(sim.p1, raw1),
        boost: forceBreakCount > 0 && sim.p1.brokenPartUids.length < forceBreakCount ? true : raw1.boost,
      });
      encodeRaceInputFrame(p1RLE, p1Input);
    }

    if (sim.player2Active && sim.p2 && !sim.p2.finished) {
      const raw2 = computeAIInput(sim.p2, track, sim.racers, sim.p2, FIXED_DT, sim.totalLaps);
      p2Input = normalizeRaceInput(manualHarnessInput(sim.p2, raw2));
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
    // A stopped car with no power or broken steering quits, as the game's AI does after 3 s.
    if (sim.p1.spec && (sim.p1.spec.noPowerOutput || sim.p1.spec.steeringBroken) && sim.p1.speed < 1 && sim.tick > 180) {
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
    const secondBackup = makeStarterBuild();
    secondBackup.name = 'BACKUP RIG 2';
    state.builds = [b, backup, secondBackup];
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

  await setCareerDay(db, userId, 'tournament');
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

  let backupIdx = 1;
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
  assert.deepEqual(r0Res.data.pitStop, { open: true, questionsLeft: PIT_STOP_QUESTIONS });
  const earlySwitch = await selectTournamentBackupBuild(db, { userId, tournamentId, buildIdx: 1 });
  assert.equal(earlySwitch.code, 'PIT_STOP_OPEN', 'No backup pick before the pit stop is over');
  const pit0 = await finishTournamentPitStop(db, { userId, tournamentId });
  assert.equal(pit0.ok, true, pit0.error);
  const fixed0 = pit0.data.pitGirlRepairedParts[0];
  if (!r0Res.data.p1.exploded) {
    assert.ok(fixed0, 'Pit Girl must repair single broken required part on clean finish');
    const stillBroken = (r0Res.data.brokenParts || []).map((bp) => bp.uid).filter((uid) => uid !== fixed0.uid);
    if (stillBroken.length === 0) {
      assert.equal(fixed0.uid, firstReqPartUid);
      assert.equal(
        pit0.data.nextDescriptor.p1Build.parts.frontBrakes.broken,
        false,
        'Next round descriptor must reflect Pit Girl repair'
      );
    } else {
      // A race collision broke another required part too (random seed). The Pit Girl repairs the
      // first broken required slot, which may be that one; the other stays broken.
      const repairedUid = fixed0.uid;
      assert.ok(!stillBroken.includes(repairedUid), 'repaired part is no longer listed as broken');
      const nextParts = pit0.data.nextDescriptor.p1Build.parts;
      const repairedSlot = Object.values(nextParts).find((p) => p && p.uid === repairedUid);
      assert.ok(repairedSlot && repairedSlot.broken === false, 'Next round descriptor must reflect Pit Girl repair');
    }
  }
  // Race seeds are random: the scripted driver sometimes wrecks here, or finishes with another
  // required part broken in a collision (Pit Girl repairs one). Either way backup 1 is used up.
  const r0NextReady = !r0Res.data.p1.exploded && computeBuildStats(pit0.data.nextDescriptor.p1Build).isRaceReady;
  if (r0NextReady) {
    currentDescriptor = pit0.data.nextDescriptor;
  } else {
    const sw0 = await selectTournamentBackupBuild(db, { userId, tournamentId, buildIdx: 1 });
    assert.equal(sw0.ok, true);
    currentDescriptor = sw0.data.descriptor;
    backupIdx = 2;
  }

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
  const pit1 = await finishTournamentPitStop(db, { userId, tournamentId });
  assert.ok(
    pit1.data.pitGirlRepairedParts.length === 1 && [reqUidA, reqUidB].includes(pit1.data.pitGirlRepairedParts[0].uid),
    'Pit Girl fixes exactly one broken required part, also after a forfeit (MECHANICS.md)'
  );

  // Switch to the next unused backup vehicle
  const switchRes = await selectTournamentBackupBuild(db, {
    userId,
    tournamentId,
    buildIdx: backupIdx,
  });
  assert.equal(switchRes.ok, true, `Backup build switch failed: ${switchRes.error}`);
  assert.equal(switchRes.data.descriptor.p1Build.name, backupIdx === 1 ? 'BACKUP RIG' : 'BACKUP RIG 2');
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

async function testLiveAuthorityAuditGraceReplaysAndCumulativePoints(db) {
  const insUser = await db.run("INSERT INTO users (username) VALUES ('live_authority_user')");
  const userId = insUser.lastID;
  await creditMoney(db, userId, 8000);
  const tmpReplaysDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fullsend-replays-'));
  const prevReplaysDir = process.env.FULLSEND_REPLAYS_DIR;
  process.env.FULLSEND_REPLAYS_DIR = tmpReplaysDir;

  try {
    // 1. Live Contest settles once without strict client replay + posts to leaderboard
    await setCareerDay(db, userId, 'contest');
    const contestStart = await startContestSession(db, {
      userId,
      cupId: 'green-circle',
      classId: 'LOW',
      clientRequestId: 'live-contest-1',
    });
    assert.equal(contestStart.ok, true);
    const { contestId, descriptor: contestDesc } = contestStart.data;
    const beforeContest = await loadPlayerSave(db, userId);

    const liveContestTerminal = {
      raceId: contestId,
      round: 0,
      terminalTick: 3600,
      raceTime: 60.0,
      mode: 'CONTEST',
      p1: { id: 'P1', vehicleId: 'player_suv', playerNum: 1, finished: true, exploded: false, finishTime: 58.5, bestLapTime: 19.2, rank: 1, brokenPartUids: [] },
      p2: null,
      standings: [
        { id: 'P1', vehicleId: 'player_suv', playerNum: 1, isHuman: true, rank: 1, finished: true, exploded: false, finishTime: 58.5, bestLapTime: 19.2 },
      ],
    };
    const [c1, c2] = await Promise.all([
      settleLiveContestFinish(db, { userId, playerName: 'LIVE_RACER', contestId, terminalResult: liveContestTerminal }),
      settleLiveContestFinish(db, { userId, playerName: 'LIVE_RACER', contestId, terminalResult: liveContestTerminal }),
    ]);
    assert.equal(c1.ok, true, c1.error);
    assert.equal(c2.ok, true, c2.error);
    assert.equal(c1.data.won, true);
    const expectedPrize = getContestPrize(getCupById('green-circle'), 'LOW');
    assert.equal(c1.data.payout, expectedPrize);
    const afterContest = await loadPlayerSave(db, userId);
    assert.equal(afterContest.money, beforeContest.money + expectedPrize, 'Live contest pays exactly once');

    // 2. Grace-window DNF breaks NO parts (60s window)
    const p1Done = { id: 'P1', finished: true, exploded: false, disconnected: false, brokenPartUids: [] };
    const p2Slow = { id: 'P2', finished: false, exploded: false, disconnected: false, brokenPartUids: ['uid_existing'] };
    let graceRes = stepHumanFinishWindow({ humanRacers: [p1Done, p2Slow], finishGraceTimer: null, dt: 1 / 60 });
    assert.equal(graceRes.allHumansDone, false);
    assert.ok(Math.abs(graceRes.finishGraceTimer - (FINISH_GRACE_SEC - 1 / 60)) < 0.05, '60s grace window starts on first human finish');
    graceRes = stepHumanFinishWindow({ humanRacers: [p1Done, p2Slow], finishGraceTimer: 0.01, dt: 0.02 });
    assert.equal(graceRes.allHumansDone, true);
    assert.equal(graceRes.graceExpired, true);
    assert.equal(p2Slow.exploded, true);
    assert.equal(p2Slow.graceTimeoutDnf, true);
    assert.deepEqual(p2Slow.brokenPartUids, ['uid_existing'], 'Grace timeout DNF must NOT break any parts');

    // 3. Live Tournament adds points across Round 0 and Round 1 (no 0-point reset bug!)
    await setCareerDay(db, userId, 'tournament');
    const tStart = await startTournamentSession(db, {
      userId,
      cupId: 'green-circle',
      classId: 'LOW',
      clientRequestId: 'live-tourn-1',
    });
    assert.equal(tStart.ok, true);
    const { tournamentId } = tStart.data;
    const makeWinTerminal = (round) => ({
      raceId: tournamentId,
      round,
      terminalTick: 3600,
      raceTime: 60.0,
      mode: 'TOURNAMENT',
      p1: { id: 'P1', vehicleId: 'player_suv', playerNum: 1, finished: true, exploded: false, finishTime: 57.1 + round, bestLapTime: 18.8, rank: 1, brokenPartUids: [] },
      p2: null,
      standings: [
        { id: 'P1', vehicleId: 'player_suv', playerNum: 1, isHuman: true, rank: 1, finished: true, exploded: false, finishTime: 57.1 + round, bestLapTime: 18.8 },
      ],
    });
    const r0 = await settleLiveTournamentRoundFinish(db, {
      userId,
      playerName: 'LIVE_RACER',
      tournamentId,
      round: 0,
      terminalResult: makeWinTerminal(0),
    });
    assert.equal(r0.ok, true);
    const p1AfterR0 = r0.data.champTable.find((e) => e.playerNum === 1);
    assert.ok(p1AfterR0 && p1AfterR0.points > 0, `Round 0 must credit P1 points (got ${p1AfterR0?.points})`);
    const ptsR0 = p1AfterR0.points;
    assert.ok(r0.data.nextDescriptor && r0.data.nextDescriptor.round === 1, 'Next round descriptor must be created');

    const r1 = await settleLiveTournamentRoundFinish(db, {
      userId,
      playerName: 'LIVE_RACER',
      tournamentId,
      round: 1,
      terminalResult: makeWinTerminal(1),
    });
    assert.equal(r1.ok, true);
    const p1AfterR1 = r1.data.champTable.find((e) => e.playerNum === 1);
    assert.equal(p1AfterR1.points, ptsR0 * 2, `Round 1 must accumulate P1 points (${ptsR0} + ${ptsR0} = ${ptsR0 * 2}, got ${p1AfterR1.points})`);

    // 4. Fast forgiving audit: passes small drift, rejects grossly impossible finish time
    const ttStart = await startTimeTrialSession(db, { userId, mapId: 'canyon-rally', weather: 'clear', clientRequestId: 'audit-tt-1' });
    assert.equal(ttStart.ok, true);
    const ttDesc = ttStart.data.descriptor;
    const simRun = simulateDescriptorToFinish(ttDesc);
    const simP1 = simRun.sim.p1;
    assert.equal(simP1.finished && !simP1.exploded, true, 'Simulated TT should finish cleanly');

    const smallDriftAudit = auditLiveServerRace({
      descriptor: ttDesc,
      serverInputLog: { P1: simRun.p1RLE },
      liveTerminal: {
        terminalTick: simRun.ticks,
        raceTime: simRun.raceTime,
        p1: { finished: true, exploded: false, finishTime: Math.max(2, simP1.finishTime - 1.2) },
      },
    });
    assert.equal(smallDriftAudit.ok, true, `Small drift must pass audit (got ${smallDriftAudit.code}: ${smallDriftAudit.error})`);

    const grossCheatAudit = auditLiveServerRace({
      descriptor: ttDesc,
      serverInputLog: { P1: simRun.p1RLE },
      liveTerminal: {
        terminalTick: simRun.ticks,
        raceTime: simRun.raceTime,
        p1: { finished: true, exploded: false, finishTime: 5.0 },
      },
    });
    assert.equal(grossCheatAudit.ok, false, 'Grossly impossible 5s finish must be rejected by audit');
    assert.equal(grossCheatAudit.verdict, 'GROSS_MISMATCH');

    // 5. Top-5 disk replays per track, on one shared board for all weather (6th slower/displaced run pruned from disk)
    const times = [70, 68, 66, 64, 62, 60];
    for (const t of times) {
      await recordServerRaceLeaderboardEntry(db, {
        mapId: 'baja-bypass',
        weather: 'night',
        isWet: false,
        userId,
        playerName: 'LIVE_RACER',
        buildName: 'TEST RIG',
        finishTime: t,
        bestLapTime: t / 3,
        replayPayload: { mode: 'TIME_TRIAL', raceId: `r-${t}`, serverInputLog: { P1: [[10, 1, 0, 0, 0]] } },
      });
    }
    const savedRows = await db.all(
      `SELECT id, total_time, replay_path FROM leaderboard_entries WHERE map_id = 'baja-bypass' AND weather = 'clear' AND is_rival = 0 AND replay_path IS NOT NULL ORDER BY total_time ASC`
    );
    assert.equal(savedRows.length, TOP_REPLAYS_LIMIT, `Must keep exactly ${TOP_REPLAYS_LIMIT} replay files on disk`);
    for (const row of savedRows) {
      assert.equal(fs.existsSync(path.join(tmpReplaysDir, row.replay_path)), true, `Replay file must exist: ${row.replay_path}`);
    }

    console.log('[PASS] Live authority (contest payout, 60s no-break grace DNF, cumulative tournament points, fast forgiving audit, top-5 disk replays)');
  } finally {
    if (prevReplaysDir === undefined) delete process.env.FULLSEND_REPLAYS_DIR;
    else process.env.FULLSEND_REPLAYS_DIR = prevReplaysDir;
    fs.rmSync(tmpReplaysDir, { recursive: true, force: true });
  }
}

async function testPoiRacePoolBackupAndPitStop(db) {
  const userId = 1;
  await creditMoney(db, userId, 5000);
  let homeId = null;
  let towCarId = null;
  let engineUid = null;
  await withUserLock(userId, async () => {
    const state = await loadPlayerStateUnlocked(db, userId);
    const home = makeStarterBuild();
    home.name = 'HOME RIG';
    const outside = makeStarterBuild();
    outside.name = 'LEFT AT GARAGE';
    const towCar = makeStarterBuild();
    towCar.name = 'TOW CAR';
    towCar.stowedIn = 'tow:pitgirl';
    state.builds = [home, outside, towCar];
    state.activeBuildIdx = 0;
    // Tournaments start Saturday at or before noon (June 7 y0 is a Saturday).
    state.career = { ...(state.career || {}), month: 6, day: 7, yearOffset: 0, hour: 9, minute: 0, softLocked: false };
    const enginePartId = home.parts.engine.partId;
    state.inventory = [
      { uid: 'spare_engine_low', partId: enginePartId, quality: 'LOW', broken: false, stowedIn: 'tow:pitgirl' },
      { uid: 'spare_engine_high', partId: enginePartId, quality: 'HIGH', broken: false, stowedIn: 'tow:pitgirl' },
      { uid: 'garage_engine', partId: enginePartId, quality: 'HIGH', broken: false },
    ];
    homeId = home.id;
    towCarId = towCar.id;
    engineUid = home.parts.engine.uid;
    await savePlayerStateUnlocked(db, userId, state);
  });

  await setCareerDay(db, userId, 'tournament');
  const start = await startTournamentSession(db, {
    userId,
    cupId: 'green-circle',
    classId: 'LOW',
    clientRequestId: 'poi-pool-tourn',
    fromWorld: true,
    homeBuildId: homeId,
  });
  assert.equal(start.ok, true, start.error);
  const { tournamentId } = start.data;

  const outsideSel = await selectTournamentBackupBuild(db, { userId, tournamentId, buildIdx: 1 });
  assert.equal(outsideSel.ok, false, 'A car left at the garage is not an eligible backup');
  assert.equal(outsideSel.code, 'BUILD_NOT_IN_POOL');

  const r0 = await settleLiveTournamentRoundFinish(db, {
    userId,
    playerName: 'POI_RACER',
    tournamentId,
    round: 0,
    terminalResult: {
      raceId: tournamentId,
      round: 0,
      terminalTick: 3600,
      raceTime: 60.0,
      mode: 'TOURNAMENT',
      p1: { id: 'P1', vehicleId: 'player_suv', playerNum: 1, finished: true, exploded: false, finishTime: 58, bestLapTime: 19, rank: 1, brokenPartUids: [engineUid] },
      p2: null,
      standings: [
        { id: 'P1', vehicleId: 'player_suv', playerNum: 1, isHuman: true, rank: 1, finished: true, exploded: false, finishTime: 58, bestLapTime: 19 },
      ],
    },
  });
  assert.equal(r0.ok, true, r0.error);
  assert.equal(r0.data.brokenParts.length, 1, 'The round only reports the damage');
  assert.equal(r0.data.nextDescriptor.p1Build.parts.engine.broken, true, 'Nothing is swapped or fixed before the pit stop');

  const open = await getOpenPitStop(db, { userId, tournamentId });
  assert.equal(open.ok, true, open.error);
  const pitStop = { tournamentId, racePool: open.pitStop.racePool };
  const act = { buildId: homeId, slotKey: 'engine', pitStop };
  const garageSpare = await validateGarageAction(db, userId, { ...act, action: 'install', partUid: 'garage_engine' });
  assert.equal(garageSpare.ok, false, 'Spares left in the garage are out of reach');
  const outsideId = (await loadPlayerSave(db, userId)).builds[1].id;
  const outsideCar = await validateGarageAction(db, userId, { ...act, buildId: outsideId, action: 'remove', partUid: null });
  assert.equal(outsideCar.ok, false, 'Cars left in the garage are out of reach');
  const stripped = await validateGarageAction(db, userId, { ...act, action: 'breakdown' });
  assert.equal(stripped.ok, false, 'No break down at a pit stop');
  assert.equal((await executeGarageAction(db, userId, { ...act, action: 'remove', partUid: engineUid })).ok, true);
  assert.equal((await executeGarageAction(db, userId, { ...act, action: 'install', partUid: 'spare_engine_high' })).ok, true);

  for (let left = PIT_STOP_QUESTIONS - 1; left >= 0; left--) {
    assert.equal((await spendPitStopQuestion(db, { userId, tournamentId })).questionsLeft, left);
  }
  assert.equal((await spendPitStopQuestion(db, { userId, tournamentId })).code, 'PIT_STOP_CLOSED', 'No ninth question');
  assert.equal((await getOpenPitStop(db, { userId, tournamentId })).ok, false);

  const pit = await finishTournamentPitStop(db, { userId, tournamentId });
  assert.equal(pit.ok, true, pit.error);
  assert.deepEqual(pit.data.pitGirlRepairedParts, [], 'Nothing left for Pit Girl after the change');
  assert.equal(pit.data.nextDescriptor.p1Build.parts.engine.uid, 'spare_engine_high', 'The next round races the changed car');
  assert.ok(!pit.data.nextDescriptor.p1Build.parts.engine.stowedIn, 'An installed spare is no longer cargo');
  const again = await finishTournamentPitStop(db, { userId, tournamentId });
  assert.deepEqual(again.data.nextDescriptor, pit.data.nextDescriptor, 'Finishing twice changes nothing');
  const after = await loadPlayerSave(db, userId);
  const oldEngine = after.inventory.find((p) => p.uid === engineUid);
  assert.ok(oldEngine && oldEngine.broken && oldEngine.stowedIn, 'The removed engine stays in the race inventory');
  assert.ok(after.inventory.some((p) => p.uid === 'garage_engine' && !p.stowedIn), 'Garage spares are never used');

  const towIdx = after.builds.findIndex((b) => b.id === towCarId);
  const towSel = await selectTournamentBackupBuild(db, { userId, tournamentId, buildIdx: towIdx });
  assert.equal(towSel.ok, true, `Pit Girl Tow chassis must be an eligible backup: ${towSel.error}`);

  console.log('[PASS] POI race pool limits backups and the pit stop garage');
}

async function testSplitScreenPlayer2Rules(db) {
  const userId = 1;
  await creditMoney(db, userId, 5000);
  let p1Id = null;
  let p2Id = null;
  let elsewhereIdx = -1;
  await withUserLock(userId, async () => {
    const state = await loadPlayerStateUnlocked(db, userId);
    const p1Car = makeStarterBuild();
    p1Car.name = 'P1 CAR';
    const p2Car = makeStarterBuild();
    p2Car.name = 'P2 CAR';
    const elsewhere = makeStarterBuild();
    elsewhere.name = 'AT GARAGE';
    state.builds = [p1Car, p2Car, elsewhere];
    state.activeBuildIdx = 0;
    state.inventory = [];
    state.career = { ...(state.career || {}), month: 6, day: 7, yearOffset: 0, hour: 9, minute: 0, softLocked: false };
    p1Id = p1Car.id;
    p2Id = p2Car.id;
    elsewhereIdx = 2;
    await savePlayerStateUnlocked(db, userId, state);
  });

  await setCareerDay(db, userId, 'tournament');
  const same = await startTournamentSession(db, {
    userId, cupId: 'green-circle', classId: 'LOW', player2Active: true, player2BuildIdx: 0, clientRequestId: '2p-same',
  });
  assert.equal(same.code, 'SAME_VEHICLE', 'P2 may not race P1\'s car');

  await setCareerDay(db, userId, 'tournament');
  const notHere = await startTournamentSession(db, {
    userId, cupId: 'green-circle', classId: 'LOW', player2Active: true, player2BuildIdx: elsewhereIdx,
    clientRequestId: '2p-not-here', fromWorld: true, homeBuildIds: [p1Id, p2Id],
  });
  assert.equal(notHere.code, 'BUILD_NOT_IN_POOL', 'P2 car left at the garage is not at the POI');

  await setCareerDay(db, userId, 'tournament');
  const start = await startTournamentSession(db, {
    userId, cupId: 'green-circle', classId: 'LOW', player2Active: true, player2BuildIdx: 1,
    clientRequestId: '2p-ok', fromWorld: true, homeBuildIds: [p1Id, p2Id],
  });
  assert.equal(start.ok, true, start.error);
  const { tournamentId } = start.data;
  const totalRounds = getMapsByCup('green-circle').length;
  let last = null;
  for (let round = 0; round < totalRounds; round++) {
    last = await settleLiveTournamentRoundFinish(db, {
      userId,
      playerName: 'SPLIT',
      tournamentId,
      round,
      terminalResult: {
        raceId: tournamentId,
        round,
        terminalTick: 3600,
        raceTime: 60,
        mode: 'TOURNAMENT',
        p1: { id: 'P1', playerNum: 1, finished: true, exploded: false, finishTime: 61, bestLapTime: 20, rank: 2, brokenPartUids: [] },
        p2: { id: 'P2', playerNum: 2, finished: true, exploded: false, finishTime: 58, bestLapTime: 19, rank: 1, brokenPartUids: [] },
        standings: [
          { id: 'P2', playerNum: 2, isHuman: true, rank: 1, finished: true, exploded: false, finishTime: 58, bestLapTime: 19 },
          { id: 'P1', playerNum: 1, isHuman: true, rank: 2, finished: true, exploded: false, finishTime: 61, bestLapTime: 20 },
        ],
      },
    });
    assert.equal(last.ok, true, `2P round ${round}: ${last.error}`);
  }
  assert.equal(last.data.isFinalRound, true);
  assert.ok(last.data.cupCleared, 'Tournament is won when only Player 2 wins');
  assert.ok(last.data.finalPayout > 0, 'Player 2 win pays out');

  const tagged = await db.all(
    "SELECT build_name FROM leaderboard_entries WHERE user_id = ? AND (build_name LIKE '%(P2)%' OR build_name LIKE '%(P1)%')",
    [userId]
  );
  assert.equal(tagged.length, 0, 'Split-screen records are saved as Player 1 (no P1/P2 tag)');
  const p2Rows = await db.all("SELECT build_name FROM leaderboard_entries WHERE user_id = ? AND build_name = 'P2 CAR'", [userId]);
  assert.ok(p2Rows.length > 0, 'P2 finishes are recorded under the player');

  // Contest: P2 winning wins the contest.
  await withUserLock(userId, async () => {
    const state = await loadPlayerStateUnlocked(db, userId);
    state.career = { ...(state.career || {}), month: 6, day: 8, yearOffset: 0, hour: 9, minute: 0, softLocked: false };
    state.activeBuildIdx = 0;
    await savePlayerStateUnlocked(db, userId, state);
  });
  await setCareerDay(db, userId, 'contest');
  const cStart = await startContestSession(db, {
    userId, cupId: 'green-circle', classId: 'LOW', player2Active: true, player2BuildIdx: 1, clientRequestId: '2p-contest',
  });
  assert.equal(cStart.ok, true, cStart.error);
  const notorietyBefore = (await loadPlayerSave(db, userId)).career.notoriety;
  const contest = await settleLiveContestFinish(db, {
    userId,
    playerName: 'SPLIT',
    contestId: cStart.data.contestId,
    terminalResult: {
      raceId: cStart.data.contestId,
      round: 0,
      terminalTick: 3600,
      raceTime: 60,
      mode: 'CONTEST',
      p1: { id: 'P1', playerNum: 1, finished: true, exploded: false, finishTime: 61, bestLapTime: 20, rank: 2, brokenPartUids: [] },
      p2: { id: 'P2', playerNum: 2, finished: true, exploded: false, finishTime: 5, bestLapTime: 2, rank: 1, brokenPartUids: [], pitRepairs: 1 },
      standings: [
        { id: 'P2', playerNum: 2, isHuman: true, rank: 1, finished: true, exploded: false, finishTime: 5, bestLapTime: 19 },
        { id: 'P1', playerNum: 1, isHuman: true, rank: 2, finished: true, exploded: false, finishTime: 61, bestLapTime: 20 },
      ],
    },
  });
  assert.equal(contest.ok, true, contest.error);
  assert.equal(contest.data.won, true, 'Contest is won when only Player 2 wins');
  const contestCareer = contest.data.player.career;
  const logged = contestCareer.contestLog.at(-1);
  assert.equal(logged.revived, true, 'a pit strip revival reaches the contest log');
  assert.equal(logged.newRecord, true, 'a new map record reaches the contest log');
  assert.equal(logged.recordTime, 5);
  assert.equal(logged.delta, 7, 'finish 1 + win 2 + revival 2 + record 2');
  assert.equal(contestCareer.notoriety, notorietyBefore + 7);

  // Time Trial: both cars beat the board, which is one record.
  await setCareerDay(db, userId, 'contest');
  const ttStart = await startTimeTrialSession(db, { userId, mapId: 'baja-bypass', clientRequestId: '2p-tt-record', player2Active: true, player2BuildIdx: 1 });
  assert.equal(ttStart.ok, true, ttStart.error);
  const ttCar = (n, finishTime) => ({ id: `P${n}`, playerNum: n, finished: true, exploded: false, finishTime, bestLapTime: 2, rank: n, brokenPartUids: [] });
  const tt = await settleLiveTimeTrialFinish(db, {
    userId,
    playerName: 'SPLIT',
    raceId: ttStart.data.raceId,
    terminalResult: { raceId: ttStart.data.raceId, round: 0, terminalTick: 600, raceTime: 10, mode: 'TIME_TRIAL', p1: ttCar(1, 7), p2: ttCar(2, 6), standings: [] },
  });
  assert.equal(tt.ok, true, tt.error);
  assert.equal(tt.data.player.career.notoriety, contestCareer.notoriety + 2, 'one race gives one record bonus');
  assert.equal(tt.data.player.career.recordLog.at(-1).recordTime, 6);

  console.log('[PASS] Split screen: different cars, P2 pool check, either player wins, P2 records saved as P1');
}

/** Time Trials and Contests pick from the same race inventory as tournaments (Pit Girl Tow included). */
async function testRaceInventoryForTimeTrialAndContest(db) {
  const userId = 1;
  await creditMoney(db, userId, 5000);
  let homeId = null;
  await withUserLock(userId, async () => {
    const state = await loadPlayerStateUnlocked(db, userId);
    const home = makeStarterBuild();
    home.name = 'HOME RIG';
    const outside = makeStarterBuild();
    outside.name = 'LEFT AT GARAGE';
    const towCar = makeStarterBuild();
    towCar.name = 'TOW CAR';
    towCar.stowedIn = 'tow:pitgirl';
    state.builds = [home, outside, towCar];
    state.activeBuildIdx = 2;
    state.inventory = [];
    state.career = { ...(state.career || {}), month: 7, day: 1, yearOffset: 0, hour: 9, minute: 0, softLocked: false };
    homeId = home.id;
    await savePlayerStateUnlocked(db, userId, state);
  });
  const setActive = (idx) => withUserLock(userId, async () => {
    const state = await loadPlayerStateUnlocked(db, userId);
    state.activeBuildIdx = idx;
    await savePlayerStateUnlocked(db, userId, state);
  });
  const mapId = getMapsByCup('green-circle')[0].id;
  const pool = { fromWorld: true, homeBuildIds: [homeId] };

  await setCareerDay(db, userId, 'contest');
  const ttTow = await startTimeTrialSession(db, { userId, mapId, clientRequestId: 'tt-tow', ...pool });
  assert.equal(ttTow.ok, true, `Time Trial must accept a Pit Girl Tow car at a track POI: ${ttTow.error}`);
  const ttLoose = await startTimeTrialSession(db, { userId, mapId, clientRequestId: 'tt-tow-offpoi' });
  assert.equal(ttLoose.code, 'BUILD_STOWED', 'Away from a track POI a loaded car cannot race');

  await setActive(1);
  const ttOutside = await startTimeTrialSession(db, { userId, mapId, clientRequestId: 'tt-outside', ...pool });
  assert.equal(ttOutside.code, 'BUILD_NOT_IN_POOL', 'A car left at the garage is not at the track');
  const cOutside = await startContestSession(db, {
    userId, cupId: 'green-circle', classId: 'LOW', clientRequestId: 'contest-outside', ...pool,
  });
  assert.equal(cOutside.code, 'BUILD_NOT_IN_POOL', 'Contest refuses a car left at the garage');
  assert.equal((await loadPlayerSave(db, userId)).money >= 5000, true, 'A refused start charges no entry fee');

  await setActive(2);
  const cTow = await startContestSession(db, {
    userId, cupId: 'green-circle', classId: 'LOW', clientRequestId: 'contest-tow', ...pool,
  });
  assert.equal(cTow.ok, true, `Contest must accept a Pit Girl Tow car at a track POI: ${cTow.error}`);
  assert.equal(cTow.data.descriptor.p1Build.name, 'TOW CAR');

  console.log('[PASS] Time Trials and Contests race any car in the race inventory (Pit Girl Tow included)');
}

async function main() {
  const db = createTempDb();
  try {
    await initSchema(db);
    pinRandom();
    await testExtrapolatorIsolation();
    pinRandom();
    await testTimeTrialLifecycleAndIdempotency(db);
    pinRandom();
    await testContestAtomicityAndConcurrency(db);
    pinRandom();
    await testFullTournamentWithRejectionRepairAndBackup(db);
    pinRandom();
    await testLiveAuthorityAuditGraceReplaysAndCumulativePoints(db);
    pinRandom();
    await testPoiRacePoolBackupAndPitStop(db);
    pinRandom();
    await testSplitScreenPlayer2Rules(db);
    pinRandom();
    await testRaceInventoryForTimeTrialAndContest(db);
    console.log('\nAll settlement & integration tests passed.');
  } finally {
    await db.close();
  }
}

main().catch((err) => {
  console.error('\nSettlement integration test failed:', err);
  process.exit(1);
});
