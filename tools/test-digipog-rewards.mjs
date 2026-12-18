// Automated Test Suite for Formbar Digipog Rewards Integration
// Uses an isolated temporary SQLite database (never touches production db/database.db).

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sqlite3 from 'sqlite3';

process.env.SILENCE_RACE_AUDIT_LOGS = '1';
process.env.SILENCE_DIGIPOG_LOGS = '1';

import {
  calculateDigipogReward,
  enqueueDigipogRewardUnlocked,
  dispatchDigipogReward,
  getDigipogRewardStatus,
  flushPendingDigipogRewards,
  DIGIPOG_STATUS,
} from '../server/digipog-reward-service.mjs';
import {
  startTimeTrialSession,
  startContestSession as startContestToday,
  startTournamentSession as startTournamentToday,
  cancelRaceSession,
  settleLiveTimeTrialFinish,
  settleLiveContestFinish,
  settleLiveTournamentRoundFinish,
} from '../server/race-settlement.mjs';
import { loadPlayerSave, savePlayerStateUnlocked, applyCupClearToState } from '../server/player-service.mjs';
import { getCupById, getMapsByCup, getContestPrize, getTournamentPayout } from '../public/src/track-data.js';
import { VEHICLES } from '../public/src/config.js';
import { setCareerDay } from './test-support/career-day.mjs';

async function startContestSession(db, opts) {
  await setCareerDay(db, opts.userId, 'contest');
  return startContestToday(db, opts);
}

async function startTournamentSession(db, opts) {
  await setCareerDay(db, opts.userId, 'tournament');
  return startTournamentToday(db, opts);
}

const TEST_API_KEY = 'super-secret-formbar-key-987654';
const TEST_OWNER_FORMBAR_ID = 42;
const TEST_PLAYER_FORMBAR_ID = 1001;

function createTempDb() {
  const tmpFile = path.join(os.tmpdir(), `fullsend-digipog-test-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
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
          // ignore
        }
        resolve();
      });
    });
  return { rawDb, run, get, all, exec, close };
}

async function initSchema(db) {
  const sql = fs.readFileSync(path.resolve('db/init.sql'), 'utf8');
  await db.exec(sql);
  await db.run('INSERT INTO users (id, username, formbar_id) VALUES (1, ?, ?)', ['WinnerDriver', TEST_PLAYER_FORMBAR_ID]);
  await db.run('INSERT INTO users (id, username, formbar_id) VALUES (2, ?, ?)', ['NoFormbarUser', null]);
  await loadPlayerSave(db, 1);
  await loadPlayerSave(db, 2);
}

function makeMockDeps({ mode = 'success', rewardPercent = 10 } = {}) {
  const calls = [];
  const logs = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init, body: init?.body ? JSON.parse(init.body) : null });
    if (mode === 'timeout') {
      throw new Error(`Request timed out using ${TEST_API_KEY}`);
    }
    if (mode === '500') {
      return {
        status: 500,
        ok: false,
        json: async () => ({ error: 'Internal Formbar error' }),
      };
    }
    if (mode === '403') {
      return {
        status: 403,
        ok: false,
        json: async () => ({ error: 'Insufficient permissions' }),
      };
    }
    if (mode === '400') {
      return {
        status: 400,
        ok: false,
        json: async () => ({ success: false, message: 'Recipient account not found.' }),
      };
    }
    return {
      status: 200,
      ok: true,
      json: async () => ({ success: true, message: 'Digipogs awarded successfully.' }),
    };
  };
  const getApiKeyOwner = async () => {
    if (mode === 'owner-fail') {
      return { ok: false, formbarId: null, error: 'Formbar /api/user/me unreachable' };
    }
    return { ok: true, formbarId: TEST_OWNER_FORMBAR_ID, username: 'TeacherOwner' };
  };
  const logFn = (event, fields) => {
    logs.push({ event, fields });
  };
  return {
    calls,
    logs,
    deps: {
      fetchImpl,
      getApiKeyOwner,
      formbarApiBase: 'https://formbar.example.test/api/v1',
      apiKey: TEST_API_KEY,
      rewardPercent,
      timeoutMs: 1000,
      logFn,
    },
  };
}

function makeContestTerminal({ rank = 1, exploded = false, raceTime = 62.5 } = {}) {
  const p1 = {
    id: 'P1',
    vehicleId: VEHICLES[0].id,
    playerNum: 1,
    isPlayer: true,
    isHuman: true,
    finished: !exploded,
    exploded,
    rank,
    finishTime: exploded ? null : raceTime,
    bestLapTime: exploded ? null : 20.5,
    brokenPartUids: [],
  };
  const ai1 = {
    id: 'AI1',
    vehicleId: VEHICLES[1].id,
    playerNum: 0,
    isPlayer: false,
    isHuman: false,
    finished: true,
    exploded: false,
    rank: rank === 1 ? 2 : 1,
    finishTime: rank === 1 ? raceTime + 2 : raceTime - 2,
    bestLapTime: 21.0,
    brokenPartUids: [],
  };
  const standings = [p1, ai1].sort((a, b) => a.rank - b.rank);
  return { terminalTick: 3750, raceTime, p1, p2: null, standings };
}

async function runTests() {
  const db = createTempDb();
  try {
    await initSchema(db);

    // 1. Formula & Config
    assert.equal(calculateDigipogReward(500, 10), 50);
    assert.equal(calculateDigipogReward(155, 10), 15, 'must floor fractional digipogs');
    assert.equal(calculateDigipogReward(500, 0), 0, '0% disables digipog rewards');
    assert.equal(calculateDigipogReward(500, -5), 0);
    assert.equal(calculateDigipogReward(0, 10), 0);
    console.log('  [PASS] Formula & percentage edge cases');

    // 2. Live Contest Win -> awards digipogs, leaves cash untouched, verifies API contract & security
    {
      const stateBefore = await loadPlayerSave(db, 1);
      const start = await startContestSession(db, { userId: 1, cupId: 'green-circle', classId: 'STANDARD' });
      assert.equal(start.ok, true);
      const prize = getContestPrize(getCupById('green-circle'), 'STANDARD');
      const expectedDigipogs = Math.floor((prize * 10) / 100);
      const mock = makeMockDeps({ mode: 'success', rewardPercent: 10 });

      const settle = await settleLiveContestFinish(db, {
        userId: 1,
        playerName: 'WinnerDriver',
        contestId: start.data.contestId,
        terminalResult: makeContestTerminal({ rank: 1 }),
        digipogDeps: mock.deps,
      });

      assert.equal(settle.ok, true);
      assert.equal(settle.data.won, true);
      assert.equal(settle.data.payout, prize);
      assert.equal(settle.data.player.money, stateBefore.money - start.data.entryFee + prize, 'digipogs must not deduct from cash payout');
      assert.deepEqual(settle.data.digipogReward, {
        receiptId: `live-contest:${start.data.contestId}:0`,
        amount: expectedDigipogs,
        status: 'AWARDED',
      });
      assert.equal(mock.calls.length, 1);
      assert.equal(mock.calls[0].url, 'https://formbar.example.test/api/v1/digipogs/award');
      assert.equal(mock.calls[0].init.headers.api, TEST_API_KEY);
      assert.deepEqual(mock.calls[0].body, {
        from: TEST_OWNER_FORMBAR_ID,
        to: TEST_PLAYER_FORMBAR_ID,
        amount: expectedDigipogs,
      });

      // Security: API key must never appear in logs or client response
      assert.equal(JSON.stringify(mock.logs).includes(TEST_API_KEY), false);
      assert.equal(JSON.stringify(settle.data).includes(TEST_API_KEY), false);

      // Idempotent replay must NOT call Formbar a second time
      const replay = await settleLiveContestFinish(db, {
        userId: 1,
        playerName: 'WinnerDriver',
        contestId: start.data.contestId,
        terminalResult: makeContestTerminal({ rank: 1 }),
        digipogDeps: mock.deps,
      });
      assert.equal(replay.ok, true);
      assert.equal(replay.data.idempotentReplay, true);
      assert.equal(replay.data.digipogReward.status, 'AWARDED');
      assert.equal(mock.calls.length, 1, 'idempotent replay must not re-dispatch Formbar');
      console.log('  [PASS] Live Contest win, API contract, security, and idempotent replay');
    }

    // 3. Live Contest Loss -> no reward
    {
      const start = await startContestSession(db, { userId: 1, cupId: 'green-circle', classId: 'STANDARD' });
      const mock = makeMockDeps({ mode: 'success', rewardPercent: 10 });
      const settle = await settleLiveContestFinish(db, {
        userId: 1,
        contestId: start.data.contestId,
        terminalResult: makeContestTerminal({ rank: 2 }),
        digipogDeps: mock.deps,
      });
      assert.equal(settle.ok, true);
      assert.equal(settle.data.won, false);
      assert.equal(settle.data.digipogReward, null);
      assert.equal(mock.calls.length, 0);
      console.log('  [PASS] Live Contest loss produces no digipog reward');
    }

    // 4. Disabled via rewardPercent = 0
    {
      const start = await startContestSession(db, { userId: 1, cupId: 'green-circle', classId: 'STANDARD' });
      const mock = makeMockDeps({ mode: 'success', rewardPercent: 0 });
      const settle = await settleLiveContestFinish(db, {
        userId: 1,
        contestId: start.data.contestId,
        terminalResult: makeContestTerminal({ rank: 1 }),
        digipogDeps: mock.deps,
      });
      assert.equal(settle.ok, true);
      assert.equal(settle.data.won, true);
      assert.equal(settle.data.digipogReward, null);
      assert.equal(mock.calls.length, 0);
      console.log('  [PASS] rewardPercent = 0 disables digipog rewards');
    }

    // 5. Live Tournament: non-final rounds get no reward; final round 1st overall awards digipogs even when cup already cleared
    {
      // Pre-clear green-circle STANDARD to max cap (9999) so cupCleared will be strictly false
      const st = await loadPlayerSave(db, 1);
      st.cupClears = { 'green-circle': { STANDARD: 9999 } };
      await savePlayerStateUnlocked(db, 1, st);

      const start = await startTournamentSession(db, { userId: 1, cupId: 'green-circle', classId: 'STANDARD' });
      assert.equal(start.ok, true);
      const tid = start.data.tournamentId;
      const cup = getCupById('green-circle');
      const totalRounds = getMapsByCup('green-circle').length;
      const mock = makeMockDeps({ mode: 'success', rewardPercent: 10 });

      for (let r = 0; r < totalRounds; r++) {
        const res = await settleLiveTournamentRoundFinish(db, {
          userId: 1,
          tournamentId: tid,
          round: r,
          terminalResult: makeContestTerminal({ rank: 1, raceTime: 60 + r }),
          digipogDeps: mock.deps,
        });
        assert.equal(res.ok, true);
        if (r < totalRounds - 1) {
          assert.equal(res.data.isFinalRound, false);
          assert.equal(res.data.digipogReward, null, 'non-final tournament rounds must not award digipogs');
          assert.equal(mock.calls.length, 0);
        } else {
          const expectedPayout = getTournamentPayout(cup, 1, 'STANDARD');
          const expectedDigipogs = Math.floor((expectedPayout * 10) / 100);
          assert.equal(res.data.isFinalRound, true);
          assert.equal(res.data.cupCleared, false, 'cup was already cleared');
          assert.equal(res.data.finalPayout, expectedPayout);
          assert.deepEqual(res.data.digipogReward, {
            receiptId: `live-tourn:${tid}:${r}`,
            amount: expectedDigipogs,
            status: 'AWARDED',
          });
          assert.equal(mock.calls.length, 1);
        }
      }
      console.log('  [PASS] Tournament non-final rounds skipped; 1st overall on already-cleared cup awards digipogs');
    }

    // 6. Live Tournament 2nd overall (podium consolation payout) -> no digipog reward
    {
      const start = await startTournamentSession(db, { userId: 1, cupId: 'green-circle', classId: 'STANDARD' });
      const tid = start.data.tournamentId;
      const cup = getCupById('green-circle');
      const totalRounds = getMapsByCup('green-circle').length;
      const mock = makeMockDeps({ mode: 'success', rewardPercent: 10 });

      for (let r = 0; r < totalRounds; r++) {
        const res = await settleLiveTournamentRoundFinish(db, {
          userId: 1,
          tournamentId: tid,
          round: r,
          terminalResult: makeContestTerminal({ rank: 2, raceTime: 65 + r }),
          digipogDeps: mock.deps,
        });
        assert.equal(res.ok, true);
        assert.equal(res.data.digipogReward, null, '2nd overall tournament payout must not award digipogs');
      }
      assert.equal(mock.calls.length, 0);
      console.log('  [PASS] Tournament 2nd overall consolation payout produces no digipog reward');
    }

    // 7. Time Trial & Cancelled entry refund -> no digipog reward
    {
      const ttMapId = getMapsByCup('green-circle')[0].id;
      const ttStart = await startTimeTrialSession(db, { userId: 1, mapId: ttMapId, weather: 'clear' });
      assert.equal(ttStart.ok, true);
      const ttRes = await settleLiveTimeTrialFinish(db, {
        userId: 1,
        raceId: ttStart.data.raceId,
        terminalResult: makeContestTerminal({ rank: 1 }),
      });
      assert.equal(ttRes.ok, true);
      assert.equal(ttRes.data.digipogReward, undefined);

      const cStart = await startContestSession(db, { userId: 1, cupId: 'green-circle', classId: 'STANDARD' });
      const cCancel = await cancelRaceSession(db, { userId: 1, mode: 'CONTEST', raceId: cStart.data.contestId, round: 0 });
      assert.equal(cCancel.ok, true);
      const rewardForCancel = await getDigipogRewardStatus(db, { userId: 1, raceId: cStart.data.contestId, round: 0 });
      assert.equal(rewardForCancel, null);
      console.log('  [PASS] Time Trial and cancelled entry refund produce no digipog reward');
    }

    // 8. Transaction atomicity: faultHook('before_receipt') rolls back digipog_rewards row & never calls Formbar
    {
      const start = await startContestSession(db, { userId: 1, cupId: 'green-circle', classId: 'STANDARD' });
      const mock = makeMockDeps({ mode: 'success', rewardPercent: 10 });
      const failed = await settleLiveContestFinish(db, {
        userId: 1,
        contestId: start.data.contestId,
        terminalResult: makeContestTerminal({ rank: 1 }),
        faultHook: async (stage) => {
          if (stage === 'before_receipt') throw new Error('Simulated DB crash');
        },
        digipogDeps: mock.deps,
      });
      assert.equal(failed.ok, false);
      assert.equal(mock.calls.length, 0, 'must not call Formbar if DB transaction rolled back');
      const row = await db.get('SELECT * FROM digipog_rewards WHERE race_id = ?', [start.data.contestId]);
      assert.equal(row, undefined, 'digipog_rewards row must roll back with transaction');
      console.log('  [PASS] Transaction rollback removes pending digipog reward and skips Formbar dispatch');
    }

    // 9. Formbar downtime / timeout -> settlement & cash payout still succeed; status is AMBIGUOUS (client sees PENDING) & API key redacted
    {
      const start = await startContestSession(db, { userId: 1, cupId: 'green-circle', classId: 'STANDARD' });
      const mock = makeMockDeps({ mode: 'timeout', rewardPercent: 10 });
      const res = await settleLiveContestFinish(db, {
        userId: 1,
        contestId: start.data.contestId,
        terminalResult: makeContestTerminal({ rank: 1 }),
        digipogDeps: mock.deps,
      });
      assert.equal(res.ok, true, 'Formbar timeout must never fail race settlement');
      assert.equal(res.data.won, true);
      assert.equal(res.data.digipogReward.status, 'PENDING');
      const dbRow = await db.get('SELECT * FROM digipog_rewards WHERE receipt_id = ?', [res.data.receiptId]);
      assert.equal(dbRow.status, DIGIPOG_STATUS.AMBIGUOUS);
      assert.equal(dbRow.last_error.includes(TEST_API_KEY), false, 'API key must be redacted from last_error');
      assert.equal(JSON.stringify(mock.logs).includes(TEST_API_KEY), false, 'API key must be redacted from logs');
      console.log('  [PASS] Formbar timeout preserves cash payout, marks AMBIGUOUS/PENDING, redacts API key');
    }

    // 10. Concurrency & Startup Recovery:
    //     - Concurrent dispatchDigipogReward calls send at most 1 HTTP POST.
    //     - flushPendingDigipogRewards dispatches PENDING rows once and NEVER re-sends DISPATCHING or AMBIGUOUS rows.
    {
      await enqueueDigipogRewardUnlocked(db, {
        userId: 1,
        mode: 'CONTEST',
        raceId: 'concurrent-race',
        round: 0,
        receiptId: 'contest:concurrent-race:0',
        payout: 1000,
        rewardPercent: 10,
      });
      const mock = makeMockDeps({ mode: 'success', rewardPercent: 10 });
      const results = await Promise.all([
        dispatchDigipogReward(db, 'contest:concurrent-race:0', mock.deps),
        dispatchDigipogReward(db, 'contest:concurrent-race:0', mock.deps),
        dispatchDigipogReward(db, 'contest:concurrent-race:0', mock.deps),
      ]);
      assert.equal(mock.calls.length, 1, 'concurrent dispatches must issue strictly 1 HTTP POST');
      assert.equal(results.some((r) => r && r.status === 'AWARDED'), true);

      // Seed one PENDING row and one stale DISPATCHING row, then flush
      await enqueueDigipogRewardUnlocked(db, {
        userId: 1,
        mode: 'CONTEST',
        raceId: 'restart-pending',
        round: 0,
        receiptId: 'contest:restart-pending:0',
        payout: 400,
        rewardPercent: 10,
      });
      await enqueueDigipogRewardUnlocked(db, {
        userId: 1,
        mode: 'CONTEST',
        raceId: 'restart-dispatching',
        round: 0,
        receiptId: 'contest:restart-dispatching:0',
        payout: 400,
        rewardPercent: 10,
      });
      await db.run(`UPDATE digipog_rewards SET status = 'DISPATCHING' WHERE receipt_id = ?`, ['contest:restart-dispatching:0']);

      const flushMock = makeMockDeps({ mode: 'success', rewardPercent: 10 });
      const flushSummary = await flushPendingDigipogRewards(db, flushMock.deps);
      assert.equal(flushSummary.dispatched, 1, 'only PENDING row should be dispatched on startup');
      assert.equal(flushMock.calls.length, 1);
      assert.equal(flushSummary.ambiguous, 2, 'should report the 1 AMBIGUOUS + 1 stale DISPATCHING row without retrying them');

      const pendingAfter = await db.get('SELECT status FROM digipog_rewards WHERE receipt_id = ?', ['contest:restart-pending:0']);
      const staleAfter = await db.get('SELECT status FROM digipog_rewards WHERE receipt_id = ?', ['contest:restart-dispatching:0']);
      assert.equal(pendingAfter.status, DIGIPOG_STATUS.AWARDED);
      assert.equal(staleAfter.status, DIGIPOG_STATUS.DISPATCHING, 'stale DISPATCHING row must not be blindly re-sent');
      console.log('  [PASS] Concurrent dispatch guard and safe startup pending flush');
    }

    console.log('\nAll Formbar digipog reward tests passed!');
  } finally {
    await db.close();
  }
}

runTests().catch((err) => {
  console.error('\nDigipog reward test suite failed:', err);
  process.exit(1);
});
