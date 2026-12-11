// Automated Security & Server-Authority Verification Suite
// Tests JWT verification, server-authoritative economy/garage/locks,
// removed legacy write routes, and deterministic single-player replay verification.

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import sqlite3 from 'sqlite3';
import {
  loadPlayerSave,
  buyRainforestPart,
  buyRainforestTool,
  getOrCreateFaceSpaceListings,
  buyFaceSpaceListing,
  validateGarageAction,
  executeGarageAction,
  deductMoney,
  creditMoney,
  makeDefaultPlayerSave,
  setJobMissStreak,
  setJobStatus,
} from '../server/player-service.mjs';
import { replaySinglePlayerRace } from '../server/replay-verifier.mjs';
import { loadServerTrack } from '../server/track-loader.mjs';
import { MAPS } from '../public/src/track-data.js';
import { TOTAL_LAPS } from '../public/src/config.js';
import {
  buildRaceDescriptor,
  createRaceSimulation,
  stepRaceSimulation,
  normalizeRaceInput,
  encodeRaceInputFrame,
} from '../public/src/race-sim.js';
import { initAIProfile, computeAIInput } from '../public/src/ai.js';

const require = createRequire(import.meta.url);
const { verifyFormbarToken } = require('../lib/formbar-auth');
const { getFormbarApiBase } = require('../lib/formbar-http');
const apiRouter = require('../routes/api.js');

function makeInMemoryDb() {
  const rawDb = new sqlite3.Database(':memory:');
  const run = (sql, params = []) =>
    new Promise((resolve, reject) => {
      rawDb.run(sql, params, function (err) {
        if (err) reject(err);
        else resolve(this);
      });
    });
  const get = (sql, params = []) =>
    new Promise((resolve, reject) => {
      rawDb.get(sql, params, (err, row) => {
        if (err) reject(err);
        else resolve(row);
      });
    });
  const close = () => new Promise((resolve) => rawDb.close(() => resolve()));
  return { rawDb, run, get, close };
}

async function testJwtVerification() {
  const apiBase = getFormbarApiBase() || 'https://formbarapi.yorktechapps.com/api/v1';
  const usersByToken = new Map([
    ['student-token', { id: 42, displayName: 'StudentOne', permissions: 2, activeClass: '11' }],
    ['teacher-token', { id: 7, displayName: 'TeacherOne', permissions: 4, activeClass: null }],
  ]);

  const fetchImpl = async (url, init = {}) => {
    assert.match(String(url), /\/user\/me$/);
    assert.equal(String(url).startsWith(apiBase) || String(url).includes('/api/v1/user/me'), true);
    const auth = String((init.headers && (init.headers.Authorization || init.headers.authorization)) || '');
    assert.match(auth, /^Bearer\s+/i, 'OAuth verify must use Authorization Bearer');
    assert.equal(init.headers?.API || init.headers?.api, undefined, 'OAuth JWT must never be sent as api header');
    const token = auth.replace(/^Bearer\s+/i, '').trim();
    const user = usersByToken.get(token);
    if (!user) {
      return { ok: false, status: 401, json: async () => ({ success: false, error: 'Unauthorized' }) };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ success: true, data: user }),
    };
  };

  // 1. Forged / unknown token rejected by Formbar /user/me
  const forgedHeader = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
  const forgedPayload = Buffer.from(JSON.stringify({ id: 99, displayName: 'EvilStudent', permissions: 5 })).toString('base64url');
  const unsignedToken = `${forgedHeader}.${forgedPayload}.`;
  const resUnsigned = await verifyFormbarToken(unsignedToken, { fetchImpl, apiBase });
  assert.equal(resUnsigned.ok, false, 'Unknown/forged JWT must be rejected');

  // 2. Wrong token rejected
  const resWrong = await verifyFormbarToken('wrong-token', { fetchImpl, apiBase });
  assert.equal(resWrong.ok, false, 'Invalid Formbar token must be rejected');

  // 3. Valid student JWT accepted with permissions < 4
  const resStudent = await verifyFormbarToken('student-token', { fetchImpl, apiBase });
  assert.equal(resStudent.ok, true, 'Valid student JWT must succeed');
  assert.equal(resStudent.user.displayName, 'StudentOne');
  assert.equal(resStudent.user.formbarId, 42);
  assert.equal(resStudent.user.permissions, 2);
  assert.equal(resStudent.user.activeClass, '11');

  // 4. Valid teacher JWT accepted with permissions >= 4
  const resTeacher = await verifyFormbarToken('teacher-token', { fetchImpl, apiBase });
  assert.equal(resTeacher.ok, true, 'Valid teacher JWT must succeed');
  assert.equal(resTeacher.user.permissions, 4);

  console.log('[PASS] Formbar Bearer /user/me JWT verification');
}

async function testRemovedInsecureRoutes() {
  const routes = apiRouter.stack
    .filter((layer) => layer.route)
    .map((layer) => ({
      path: layer.route.path,
      methods: Object.keys(layer.route.methods),
    }));

  const hasPutPlayer = routes.some((r) => r.path === '/player' && r.methods.includes('put'));
  assert.equal(hasPutPlayer, false, 'PUT /api/player must be removed');

  const hasPostLeaderboard = routes.some((r) => r.path === '/leaderboards/:mapId' && r.methods.includes('post'));
  assert.equal(hasPostLeaderboard, false, 'Direct POST /api/leaderboards/:mapId must be removed');

  console.log('[PASS] Legacy client-authoritative write routes removed');
}

async function testServerEconomyAndGarage() {
  const db = makeInMemoryDb();
  await db.run(`
    CREATE TABLE player_saves (
      user_id INTEGER PRIMARY KEY,
      money INTEGER NOT NULL DEFAULT 2500,
      garage_bays INTEGER NOT NULL DEFAULT 1,
      active_build_idx INTEGER NOT NULL DEFAULT 0,
      builds_json TEXT NOT NULL,
      inventory_json TEXT NOT NULL,
      cup_clears_json TEXT NOT NULL DEFAULT '{}',
      has_job INTEGER NOT NULL DEFAULT 1,
      job_miss_streak INTEGER NOT NULL DEFAULT 0,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  const userId = 101;
  const initial = await loadPlayerSave(db, userId);
  assert.equal(initial.money, 2500);
  assert.equal(initial.garageBays, 1);
  assert.equal(initial.jobMissStreak, 0);

  await setJobMissStreak(db, userId, 2);
  assert.equal((await loadPlayerSave(db, userId)).jobMissStreak, 2, 'Job misses should persist in the player save');
  await setJobStatus(db, userId, false);
  assert.equal((await loadPlayerSave(db, userId)).jobMissStreak, 2, 'Firing should retain the final miss streak');
  await setJobStatus(db, userId, true);
  assert.equal((await loadPlayerSave(db, userId)).jobMissStreak, 0, 'Getting rehired should clear the old miss streak');

  // Cannot buy $4,000 garage bay with $2,500
  const bayFail = await buyRainforestTool(db, userId, { toolId: 'garage_bay' });
  assert.equal(bayFail.ok, false, 'Should reject unaffordable garage bay');

  // Cannot buy invalid part or quality
  const badPart = await buyRainforestPart(db, userId, { partId: 'hacked_jet_engine', qualityId: 'HIGH' });
  assert.equal(badPart.ok, false, 'Should reject unknown partId');

  // Concurrent deductMoney race test (user has $2,500; two concurrent $2,000 deductions -> only 1 succeeds)
  const [d1, d2] = await Promise.all([
    deductMoney(db, userId, 2000),
    deductMoney(db, userId, 2000),
  ]);
  assert.equal([d1.ok, d2.ok].filter(Boolean).length, 1, 'Mutex must prevent double-spend');

  // Credit cash and verify valid Rainforest purchase + server-side garage action
  await creditMoney(db, userId, 5000);
  const buyRes = await buyRainforestPart(db, userId, { partId: 'tires_36', qualityId: 'STANDARD' });
  assert.equal(buyRes.ok, true, 'Valid Rainforest part purchase should succeed');

  // Validate removing existing tires computes server-side requiredStreak
  const activeBuild = buyRes.player.builds[0];
  const checkRemove = await validateGarageAction(db, userId, {
    action: 'remove',
    buildId: activeBuild.id,
    slotKey: 'tires',
    partUid: activeBuild.parts.tires.uid,
  });
  assert.equal(checkRemove.ok, true);
  assert.ok(checkRemove.requiredStreak >= 1, 'Server must compute requiredStreak');

  const execRemove = await executeGarageAction(db, userId, checkRemove);
  assert.equal(execRemove.ok, true);
  assert.equal(execRemove.player.builds[0].parts.tires, undefined, 'Tires should be removed from build');

  // FaceSpace listing purchase cannot exceed garage space (1 bay = 12 spaces; 1 chassis=8 + 2 parts=2 -> 10 used, 2 free < 8)
  const listings = getOrCreateFaceSpaceListings(userId);
  assert.equal(listings.length, 6);
  const fpFail = await buyFaceSpaceListing(db, userId, listings[0].listingId);
  assert.equal(fpFail.ok, false, 'Should reject FaceSpace purchase when garage space is insufficient');

  await db.close();
  console.log('[PASS] Server-authoritative economy, mutex lock, and garage mutations');
}

async function testDeterministicReplayVerification() {
  const mapDef = MAPS[0]; // canyon-rally
  const build = makeDefaultPlayerSave().builds[0];

  // 1. Empty input log must be rejected
  const emptyRes = replaySinglePlayerRace({
    mapId: mapDef.id,
    build,
    includeAI: false,
    player2Active: false,
    seed: 12345,
    p1InputsRLE: [],
  });
  assert.equal(emptyRes.ok, false, 'Unfinished/empty replay must be rejected');

  // 2. Simulate a real client Time Trial run using the shared race-sim module, record RLE, and verify exact match
  const track = loadServerTrack(mapDef);
  const totalLaps = mapDef.laps || TOTAL_LAPS;
  const descriptor = buildRaceDescriptor({
    mode: 'TIME_TRIAL',
    mapId: mapDef.id,
    weather: 'clear',
    isRain: false,
    totalLaps,
    includeAI: false,
    seed: 777,
    player2Active: false,
    p1Build: build,
  });
  const sim = createRaceSimulation(descriptor, track);
  assert.equal(sim.ok, true);
  const simRacer = sim.p1;
  initAIProfile(simRacer, 0, 1.0, 777);

  const p1RLE = [];
  const particles = [];
  const FIXED_DT = 1 / 60;

  for (let tick = 0; tick < 60 * 180; tick++) {
    particles.length = 0;
    const raw = computeAIInput(simRacer, track, [simRacer], simRacer, FIXED_DT, totalLaps);
    const input = normalizeRaceInput({
      ...raw,
      shiftUp: simRacer.transmission === 'MANUAL' && simRacer.rpm >= 0.9 && simRacer.gear < 5,
      shiftDown: simRacer.transmission === 'MANUAL' && simRacer.rpm <= 0.35 && simRacer.gear > 1,
    });
    if (!simRacer.finished) {
      encodeRaceInputFrame(p1RLE, input);
    }
    const stepRes = stepRaceSimulation(sim, {
      p1Input: input,
      isRacing: true,
      particles,
    });
    if (stepRes.allHumansDone) {
      break;
    }
  }

  assert.equal(simRacer.finished, true, 'Simulated client run should finish');

  const verified = replaySinglePlayerRace({
    descriptor,
    p1InputsRLE: p1RLE,
    reconcileCheckpoints: false,
  });

  assert.equal(verified.ok, true, `Replay verification failed: ${verified.error}`);
  assert.equal(verified.p1.exploded, simRacer.exploded);
  assert.equal(verified.replayTicks, sim.tick, 'Replay must terminate on exact same tick');
  if (!simRacer.exploded) {
    assert.ok(
      Math.abs(verified.p1.finishTime - simRacer.finishTime) < 1e-9,
      `Finish time mismatch: server=${verified.p1.finishTime} client=${simRacer.finishTime}`
    );
  }
  console.log(
    `[PASS] Deterministic Time Trial replay verified (ticks: ${verified.replayTicks}, RLE entries: ${p1RLE.length}, time: ${verified.p1.finishTime?.toFixed(2) ?? 'WRECKED'}s)`
  );
}

async function main() {
  await testJwtVerification();
  await testRemovedInsecureRoutes();
  await testServerEconomyAndGarage();
  await testDeterministicReplayVerification();
  console.log('\nAll security & server-authority checks passed.');
}

main().catch((err) => {
  console.error('\nSecurity audit test failed:', err);
  process.exit(1);
});
