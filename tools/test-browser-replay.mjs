// Real Headless Chromium Differential Parity & End-to-End Settlement Test Suite
// Runs real browser code (assets.js, track.js, race-sim.js, physics.js, ai.js) inside
// headless Chrome via CDP, compares tick-by-tick state hashes against Node replay-verifier
// with checkpoint reconciliation DISABLED, and settles via real HTTP endpoints on a temp SQLite DB.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import sqlite3 from 'sqlite3';
import WebSocket from 'ws';

process.env.SILENCE_RACE_AUDIT_LOGS = '1';

import {
  SIM_PROTOCOL_VERSION,
  computeTrackBufferDigest,
  diffSimulationSnapshots,
  simCompatHash,
  checkSimCompat,
} from '../public/src/race-sim.js';
import { simCompatComponents } from '../public/src/sim/compat.js';
import { MAPS } from '../public/src/track-data.js';
import { computeBuildStats } from '../public/src/parts-data.js';
import { loadServerTrack } from '../server/track-loader.mjs';
import { replaySinglePlayerRace } from '../server/replay-verifier.mjs';
import {
  startTimeTrialSession,
  startTournamentSession,
  startContestSession,
  settleTimeTrialFinish,
  settleTournamentRoundFinish,
  settleContestFinish,
  selectTournamentBackupBuild,
  finishTournamentPitStop,
} from '../server/race-settlement.mjs';
import {
  loadPlayerSave,
  creditMoney,
  makeStarterBuild,
  loadPlayerStateUnlocked,
  savePlayerStateUnlocked,
  withUserLock,
} from '../server/player-service.mjs';
import { setCareerDay } from './test-support/career-day.mjs';

const require = createRequire(import.meta.url);
const express = require('express');

function findChromeBinary() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean);
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error('Could not find Chrome/Edge binary. Set CHROME_PATH env var.');
}

function createTempDb() {
  const tmpFile = path.join(os.tmpdir(), `fullsend-browser-test-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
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

async function startTestHttpServer(db) {
  const app = express();
  app.use(express.static(path.resolve('public')));
  app.use(express.json({ limit: '1mb' }));
  // The browser build of parts-registry.js discovers parts through this route (see app.js).
  app.get('/parts-manifest.json', (req, res) => {
    const files = fs.readdirSync(path.resolve('public/src/parts'), { recursive: true })
      .filter((f) => f.endsWith('.js'))
      .map((f) => `parts/${f.split(path.sep).join('/')}`)
      .sort();
    res.json({ files });
  });

  const userId = 1;
  const playerName = 'ChromeDriver';

  const getBoardForMap = async (mapId, uid, weather) => {
    return db.all(
      'SELECT id, player_name AS name, build_name AS build, total_time AS time FROM leaderboard_entries WHERE map_id = ? AND weather = ? ORDER BY total_time ASC LIMIT 6',
      [mapId, weather]
    );
  };

  app.get('/test-harness.html', (req, res) => {
    res.type('html').send(`<!doctype html><html><head><meta charset="utf-8"><title>FullSend Browser Harness</title></head><body><script type="module">
      import { MAPS } from './src/track-data.js';
      import { loadMapBundle } from './src/assets.js';
      import { Track } from './src/track.js';
      import {
        SIM_PROTOCOL_VERSION,
        FIXED_DT,
        REPLAY_CHECKPOINT_INTERVAL,
        createRaceSimulation,
        stepRaceSimulation,
        applyForfeitToSim,
        normalizeRaceInput,
        encodeRaceInputFrame,
        buildCheckpointEntry,
        computeTrackBufferDigest,
        hashSimulationState,
        snapshotSimulationState,
        simCompatHash,
      } from './src/race-sim.js';
      import { simCompatComponents } from './src/sim/compat.js';
      import { initAIProfile, computeAIInput } from './src/ai.js';

      // Shifts like a person with a manual gearbox (as withManualShifts in tools/physics-lab/lib.mjs),
      // reverse included: a driver that cannot leave R sits in it until maxTicks.
      const manualShifts = (r, raw) => {
        const out = { ...raw, shiftUp: false, shiftDown: false };
        if (r.transmission !== 'MANUAL') return out;
        if (raw.reverse) {
          if (r.gear === 0) return { ...out, throttle: Math.max(raw.throttle || 0, raw.brake || 0), brake: 0 };
          return { ...out, throttle: 0, shiftDown: !(r.shiftCooldown > 0) };
        }
        if (r.shiftCooldown > 0) return out;
        if (r.gear === 0) return { ...out, shiftUp: raw.throttle > 0 };
        out.shiftUp = r.rpm >= 0.9 && r.gear < 5;
        out.shiftDown = !out.shiftUp && r.rpm <= 0.35 && r.gear > 1;
        return out;
      };

      window.__HARNESS__ = {
        getCompat() {
          return { hash: simCompatHash(), components: simCompatComponents() };
        },
        async getTrackDigest(mapId, isRain) {
          const mapDef = MAPS.find((m) => m.id === mapId);
          const bundle = await loadMapBundle(mapDef);
          const track = new Track(
            bundle.trackSurface,
            bundle.trackHeight,
            mapDef,
            isRain ? bundle.trackMud : null,
            bundle.trackScenery
          );
          track.setWeather(isRain ? 'rain' : 'clear');
          return computeTrackBufferDigest(track);
        },

        async runBrowserRace(descriptor, options = {}) {
          const { maxTicks = 60 * 300, forceWreck = false, forfeitAtTick = null } = options;
          const mapDef = MAPS.find((m) => m.id === descriptor.mapId);
          const bundle = await loadMapBundle(mapDef);
          const snowMud = descriptor.weather === 'snow' || descriptor.weather === 'snowstorm';
          const track = new Track(
            bundle.trackSurface,
            bundle.trackHeight,
            mapDef,
            descriptor.isRain || snowMud ? bundle.trackMud : null,
            bundle.trackScenery
          );
          track.setWeather(descriptor.weather || (descriptor.isRain ? 'rain' : 'clear'));
          const trackDigest = computeTrackBufferDigest(track);
          const sim = createRaceSimulation(descriptor, track);
          if (!sim.ok) throw new Error(sim.error);

          // Use separate shadow AI profile objects for synthetic human driving so sim.p1.ai / sim.p2.ai stay null like real human racers!
          const p1DriverProxy = { id: 'p1_driver', ai: null };
          initAIProfile(p1DriverProxy, 0, 1.12, descriptor.seed);
          const p2DriverProxy = { id: 'p2_driver', ai: null };
          if (sim.player2Active && sim.p2) {
            initAIProfile(p2DriverProxy, 1, 0.96, descriptor.seed + 31);
          }

          const initialSnapshot = snapshotSimulationState(sim);
          const tickHashes = [];
          const p1InputsRLE = [];
          const p2InputsRLE = [];
          const checkpoints = [];
          const particles = [];
          let forfeited = false;

          for (let t = 0; t < maxTicks; t++) {
            particles.length = 0;
            let p1Input = null;
            let p2Input = null;

            if (!sim.p1.finished) {
              if (forceWreck) {
                // Deliberately slam walls + hold boost to trigger progressive part breakage & wreck
                p1Input = normalizeRaceInput({
                  throttle: 1,
                  brake: 0,
                  steer: (t % 120) < 60 ? 1 : -1,
                  drift: true,
                  boost: true,
                  shiftUp: sim.p1.transmission === 'MANUAL' && sim.p1.rpm >= 0.9 && sim.p1.gear < 5,
                  shiftDown: false,
                });
              } else {
                const raw1 = computeAIInput({ ...sim.p1, ai: p1DriverProxy.ai }, track, sim.racers, sim.p1, FIXED_DT, sim.totalLaps);
                p1Input = normalizeRaceInput(manualShifts(sim.p1, raw1));
              }
              encodeRaceInputFrame(p1InputsRLE, p1Input);
            }

            if (sim.player2Active && sim.p2 && !sim.p2.finished) {
              const raw2 = computeAIInput({ ...sim.p2, ai: p2DriverProxy.ai }, track, sim.racers, sim.p2, FIXED_DT, sim.totalLaps);
              p2Input = normalizeRaceInput(manualShifts(sim.p2, raw2));
              encodeRaceInputFrame(p2InputsRLE, p2Input);
            }

            const stepRes = stepRaceSimulation(sim, {
              p1Input,
              p2Input,
              isRacing: true,
              particles,
            });
            tickHashes.push(hashSimulationState(sim));
            if (sim.tick === 1) {
              var tick1Snapshot = snapshotSimulationState(sim);
            }

            if (sim.tick % REPLAY_CHECKPOINT_INTERVAL === 0) {
              checkpoints.push(buildCheckpointEntry(sim.tick, sim.racers));
            }

            if (forfeitAtTick != null && sim.tick >= forfeitAtTick) {
              forfeited = true;
              applyForfeitToSim(sim);
              break;
            }
            // A car with no power (once stopped) or broken steering quits, as the game's AI does after
            // 3 s (either player: a P2 whose engine broke would otherwise sit until maxTicks, and a car
            // with broken steering can crawl in circles forever).
            const deadCar = (r) => r && !r.finished && r.spec && ((r.spec.noPowerOutput && r.speed < 1) || r.spec.steeringBroken);
            if ((deadCar(sim.p1) || (sim.player2Active && deadCar(sim.p2))) && sim.tick > 180) {
              forfeited = true;
              applyForfeitToSim(sim);
              break;
            }
            if (forceWreck && sim.p1.brokenPartUids.length >= 2 && sim.tick >= 600) {
              forfeited = true;
              applyForfeitToSim(sim);
              break;
            }
            if (stepRes.allHumansDone) {
              break;
            }
          }

          return {
            protocolVersion: SIM_PROTOCOL_VERSION,
            trackDigest,
            ticks: sim.tick,
            raceTime: sim.raceTime,
            forfeited,
            p1: {
              finished: sim.p1.finished,
              exploded: sim.p1.exploded,
              finishTime: sim.p1.finishTime,
              dnfReason: sim.p1.dnfReason,
              brokenPartUids: [...sim.p1.brokenPartUids],
            },
            p2: sim.p2
              ? {
                  finished: sim.p2.finished,
                  exploded: sim.p2.exploded,
                  finishTime: sim.p2.finishTime,
                  dnfReason: sim.p2.dnfReason,
                  brokenPartUids: [...sim.p2.brokenPartUids],
                }
              : null,
            p1InputsRLE,
            p2InputsRLE,
            checkpoints,
            initialSnapshot,
            tick1Snapshot,
            finalSnapshot: snapshotSimulationState(sim),
            tickHashes,
          };
        },
      };
      window.__HARNESS_READY__ = true;
    </script></body></html>`);
  });

  app.post('/api/races/time-trial/start', async (req, res) => {
    const r = await startTimeTrialSession(db, { userId, ...req.body });
    res.status(r.status || 200).json(r.ok ? r.data : r);
  });
  app.post('/api/races/time-trial/finish', async (req, res) => {
    const r = await settleTimeTrialFinish(db, { userId, playerName, ...req.body, getBoardForMap });
    res.status(r.status || 200).json(r.ok ? r.data : r);
  });
  app.post('/api/races/contest/start', async (req, res) => {
    const r = await startContestSession(db, { userId, ...req.body });
    res.status(r.status || 200).json(r.ok ? r.data : r);
  });
  app.post('/api/races/contest/finish', async (req, res) => {
    try {
      const r = await settleContestFinish(db, { userId, ...req.body });
      res.status(r.status || 200).json(r.ok ? r.data : r);
    } catch (err) {
      console.error('[BrowserHarness] Contest settlement error:', err);
      res.status(500).json({ ok: false, code: 'SETTLEMENT_FAILED', error: err?.message || String(err) });
    }
  });
  app.post('/api/races/tournament/start', async (req, res) => {
    const r = await startTournamentSession(db, { userId, ...req.body });
    res.status(r.status || 200).json(r.ok ? r.data : r);
  });
  app.post('/api/races/tournament/select-build', async (req, res) => {
    const r = await selectTournamentBackupBuild(db, { userId, ...req.body });
    res.status(r.status || 200).json(r.ok ? r.data : r);
  });
  app.post('/api/races/tournament/round-finish', async (req, res) => {
    try {
      const r = await settleTournamentRoundFinish(db, { userId, ...req.body });
      res.status(r.status || 200).json(r.ok ? r.data : r);
    } catch (err) {
      console.error('[BrowserHarness] Tournament settlement error:', err);
      res.status(500).json({ ok: false, code: 'SETTLEMENT_FAILED', error: err?.message || String(err) });
    }
  });

  const server = http.createServer(app);
  server.keepAliveTimeout = 10 * 60 * 1000; // races run for longer than the 5 s default between requests
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return { server, baseUrl: `http://127.0.0.1:${port}` };
}

async function launchChromeCdp(targetUrl) {
  const chromePath = findChromeBinary();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fullsend-chrome-'));
  const proc = spawn(
    chromePath,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-sandbox',
      '--remote-debugging-port=0',
      `--user-data-dir=${userDataDir}`,
      targetUrl,
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] }
  );

  const wsUrl = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out waiting for Chrome DevTools WS URL')), 15000);
    let stderrBuf = '';
    proc.stderr.on('data', (chunk) => {
      stderrBuf += chunk.toString();
      const match = stderrBuf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    });
    proc.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Chrome exited early with code ${code}: ${stderrBuf}`));
    });
  });

  // Get the page target WS URL
  const parsed = new URL(wsUrl);
  const targetsResp = await fetch(`http://${parsed.host}/json/list`);
  const targets = await targetsResp.json();
  const pageTarget = targets.find((t) => t.type === 'page') || targets[0];
  assert.ok(pageTarget && pageTarget.webSocketDebuggerUrl, 'No Chrome page target found');

  const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });

  let nextId = 1;
  const pending = new Map();
  ws.on('message', (raw) => {
    const msg = JSON.parse(raw.toString());
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      else resolve(msg.result);
    }
  });

  const cdpSend = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });

  const evalJs = async (expression) => {
    const res = await cdpSend('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(`Browser JS exception: ${JSON.stringify(res.exceptionDetails)}`);
    }
    return res.result ? res.result.value : undefined;
  };

  // Wait for harness module to finish loading
  for (let i = 0; i < 100; i++) {
    const ready = await evalJs('Boolean(window.__HARNESS_READY__)');
    if (ready) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.equal(await evalJs('Boolean(window.__HARNESS_READY__)'), true, 'Browser harness did not load');

  const close = async () => {
    try { ws.close(); } catch { /* ignore */ }
    try { proc.kill(); } catch { /* ignore */ }
    await new Promise((r) => setTimeout(r, 300));
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch { /* ignore */ }
  };

  return { evalJs, close };
}

function assertZeroDivergence(label, descriptor, browserRun) {
  const nodeReplay = replaySinglePlayerRace({
    descriptor,
    p1InputsRLE: browserRun.p1InputsRLE,
    p2InputsRLE: browserRun.p2InputsRLE,
    checkpoints: browserRun.checkpoints,
    forfeit: browserRun.forfeited,
    protocolVersion: browserRun.protocolVersion,
    reconcileCheckpoints: false,
    collectTrace: true,
  });

  assert.equal(nodeReplay.ok, true, `${label}: Node replay failed: ${nodeReplay.error}`);
  assert.equal(
    nodeReplay.diagnostics.trackDigest.combined,
    browserRun.trackDigest.combined,
    `${label}: Track buffer digest mismatch between Chrome and Node!`
  );

  // Check initial snapshot before tick 1
  const initDiff = diffSimulationSnapshots(browserRun.initialSnapshot, nodeReplay.diagnostics.trace.initialSnapshot);
  assert.equal(initDiff, null, `${label}: Initial state diverged before tick 1: ${JSON.stringify(initDiff)}`);

  // Check tick-by-tick hashes
  const bHashes = browserRun.tickHashes;
  const nHashes = nodeReplay.diagnostics.trace.tickHashes;
  assert.equal(nHashes.length, bHashes.length, `${label}: Terminal tick mismatch (browser=${bHashes.length}, node=${nHashes.length})`);
  for (let i = 0; i < bHashes.length; i++) {
    if (bHashes[i] !== nHashes[i]) {
      const t1Diff = i === 0 ? diffSimulationSnapshots(browserRun.tick1Snapshot, nodeReplay.diagnostics.trace.tick1Snapshot, 0) : null;
      assert.fail(`${label}: First divergent tick detected at tick ${i + 1} (browser=${bHashes[i]}, node=${nHashes[i]}) diff=${JSON.stringify(t1Diff)}`);
    }
  }

  // Check exact terminal state
  assert.equal(nodeReplay.p1.exploded, browserRun.p1.exploded, `${label}: P1 exploded mismatch`);
  assert.deepEqual(nodeReplay.p1.brokenPartUids, browserRun.p1.brokenPartUids, `${label}: P1 brokenPartUids mismatch`);
  if (!browserRun.p1.exploded) {
    assert.ok(
      Math.abs(nodeReplay.p1.finishTime - browserRun.p1.finishTime) < 1e-9,
      `${label}: P1 finishTime mismatch (browser=${browserRun.p1.finishTime}, node=${nodeReplay.p1.finishTime})`
    );
  }
  if (browserRun.p2) {
    assert.equal(nodeReplay.p2.exploded, browserRun.p2.exploded, `${label}: P2 exploded mismatch`);
    if (!browserRun.p2.exploded) {
      assert.ok(
        Math.abs(nodeReplay.p2.finishTime - browserRun.p2.finishTime) < 1e-9,
        `${label}: P2 finishTime mismatch`
      );
    }
  }
  return nodeReplay;
}

async function resetHighBuild(db, userId) {
  await withUserLock(userId, async () => {
    const state = await loadPlayerStateUnlocked(db, userId);
    const b1 = makeStarterBuild();
    b1.chassisQuality = 'HIGH';
    for (const k of Object.keys(b1.parts)) {
      if (b1.parts[k] && typeof b1.parts[k] === 'object') b1.parts[k].quality = 'HIGH';
    }
    const b2 = makeStarterBuild();
    b2.name = 'P2 RIG';
    b2.chassisQuality = 'HIGH';
    for (const k of Object.keys(b2.parts)) {
      if (b2.parts[k] && typeof b2.parts[k] === 'object') b2.parts[k].quality = 'HIGH';
    }
    state.builds = [b1, b2];
    state.activeBuildIdx = 0;
    await savePlayerStateUnlocked(db, userId, state);
  });
}

async function main() {
  const db = createTempDb();
  const sql = fs.readFileSync(path.resolve('db/init.sql'), 'utf8');
  await db.exec(sql);
  await db.run('INSERT INTO users (id, username, formbar_id) VALUES (1, ?, ?)', ['ChromeDriver', 2001]);
  await creditMoney(db, 1, 10000);
  await resetHighBuild(db, 1);

  const { server, baseUrl } = await startTestHttpServer(db);
  const chrome = await launchChromeCdp(`${baseUrl}/test-harness.html`);

  try {
    // 0. The browser computes the same simulation compatibility hash as Node.
    {
      const bCompat = await chrome.evalJs('window.__HARNESS__.getCompat()');
      const nComponents = simCompatComponents();
      const differing = Object.keys(nComponents).filter((k) => nComponents[k] !== bCompat.components[k]);
      assert.equal(bCompat.hash, simCompatHash(), `Compat hash differs between Chrome and Node in: ${differing.join(', ')}`);
      const stale = checkSimCompat({ clientCompat: 'v5-stale-0000000000000000' });
      assert.equal(stale && stale.code, 'VERSION_MISMATCH');
      console.log(`[PASS] Browser vs Node simulation compatibility hash (${bCompat.hash}, ${Object.keys(nComponents).length} components)`);
    }

    // 1. Track Buffer Parity across multiple maps (dry & rain)
    const sampleMaps = ['canyon-rally', 'baja-bypass', 'hourglass-pass', 'obsidian-basin'];
    for (const mapId of sampleMaps) {
      for (const isRain of [false, true]) {
        const bDigest = await chrome.evalJs(`window.__HARNESS__.getTrackDigest(${JSON.stringify(mapId)}, ${isRain})`);
        const nTrack = loadServerTrack(mapId, isRain);
        const nDigest = computeTrackBufferDigest(nTrack);
        assert.equal(
          bDigest.combined,
          nDigest.combined,
          `Track buffer mismatch on ${mapId} (rain=${isRain}): chrome=${JSON.stringify(bDigest)} node=${JSON.stringify(nDigest)}`
        );
      }
    }
    console.log(`[PASS] Browser vs Node track buffer byte parity (${sampleMaps.length * 2} map/weather combinations, 0 byte diffs)`);

    // 2. Browser-generated Time Trial (Dry) + HTTP Settlement + Idempotent Retry
    {
      const start = await (await fetch(`${baseUrl}/api/races/time-trial/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mapId: 'canyon-rally', weather: 'clear', clientRequestId: 'br-tt-1', compatHash: (await chrome.evalJs('window.__HARNESS__.getCompat()')).hash }),
      })).json();
      const browserRun = await chrome.evalJs(
        `window.__HARNESS__.runBrowserRace(${JSON.stringify(start.descriptor)}, { maxTicks: 18000 })`
      );
      assertZeroDivergence('Browser Time Trial (clear)', start.descriptor, browserRun);

      const payload = {
        raceId: start.raceId,
        p1Inputs: browserRun.p1InputsRLE,
        p2Inputs: browserRun.p2InputsRLE,
        checkpoints: browserRun.checkpoints,
        forfeit: browserRun.forfeited,
        protocolVersion: browserRun.protocolVersion,
        compatHash: simCompatHash(),
      };
      const fin1 = await (await fetch(`${baseUrl}/api/races/time-trial/finish`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })).json();
      assert.equal(fin1.verified, true);
      const fin2 = await (await fetch(`${baseUrl}/api/races/time-trial/finish`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })).json();
      assert.equal(fin2.idempotentReplay, true);
      console.log(`[PASS] Browser Time Trial parity & HTTP settlement (ticks=${browserRun.ticks}, time=${fin1.p1.finishTime?.toFixed(2)}s, 0 tick divergence)`);
    }

    // 3. Browser-generated Local 2P Split-Screen Time Trial
    {
      await resetHighBuild(db, 1);
      const start = await (await fetch(`${baseUrl}/api/races/time-trial/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mapId: 'canyon-rally', weather: 'rain', player2Active: true, player2BuildIdx: 1 }),
      })).json();
      const browserRun = await chrome.evalJs(
        `window.__HARNESS__.runBrowserRace(${JSON.stringify(start.descriptor)}, { maxTicks: 18000 })`
      );
      assertZeroDivergence('Browser 2P Rain Time Trial', start.descriptor, browserRun);
      const fin = await (await fetch(`${baseUrl}/api/races/time-trial/finish`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          raceId: start.raceId,
          p1Inputs: browserRun.p1InputsRLE,
          p2Inputs: browserRun.p2InputsRLE,
          checkpoints: browserRun.checkpoints,
          forfeit: browserRun.forfeited,
          protocolVersion: browserRun.protocolVersion,
        }),
      })).json();
      assert.equal(fin.verified, true);
      // Both cars keep what they broke (MECHANICS.md, Local 2-Player Split-Screen), named by player.
      assert.ok(fin.brokenParts.every((bp) => bp.uid && (bp.playerNum === 1 || bp.playerNum === 2)), '2P broken parts must name the player');
      console.log(`[PASS] Browser 2P Split-Screen Rain Time Trial parity & settlement (ticks=${browserRun.ticks}, 0 tick divergence)`);
    }

    // 4. Browser-generated Part Breakage & Wreck
    {
      await resetHighBuild(db, 1);
      const start = await (await fetch(`${baseUrl}/api/races/time-trial/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mapId: 'baja-bypass', weather: 'clear' }),
      })).json();
      const browserRun = await chrome.evalJs(
        `window.__HARNESS__.runBrowserRace(${JSON.stringify(start.descriptor)}, { maxTicks: 12000, forceWreck: true })`
      );
      assert.ok(browserRun.p1.brokenPartUids.length > 0 || browserRun.p1.exploded, 'Force-wreck run should break parts or explode');
      assertZeroDivergence('Browser Part Breakage / Wreck', start.descriptor, browserRun);
      const fin = await (await fetch(`${baseUrl}/api/races/time-trial/finish`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          raceId: start.raceId,
          p1Inputs: browserRun.p1InputsRLE,
          p2Inputs: browserRun.p2InputsRLE,
          checkpoints: browserRun.checkpoints,
          forfeit: browserRun.forfeited,
          protocolVersion: browserRun.protocolVersion,
        }),
      })).json();
      assert.equal(fin.verified, true);
      assert.equal(fin.brokenParts.length, browserRun.p1.brokenPartUids.length, 'Verified broken parts must match browser breakage');
      console.log(`[PASS] Browser Part Breakage / Wreck parity & persistence (ticks=${browserRun.ticks}, broken=${fin.brokenParts.length}, 0 tick divergence)`);
    }

    // 5. Browser-generated Contest (8-racer AI grid + boulders)
    {
      await resetHighBuild(db, 1);
      await setCareerDay(db, 1, 'contest');
      const start = await (await fetch(`${baseUrl}/api/races/contest/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cupId: 'green-circle', classId: 'LOW' }),
      })).json();
      const browserRun = await chrome.evalJs(
        `window.__HARNESS__.runBrowserRace(${JSON.stringify(start.descriptor)}, { maxTicks: 30000 })`
      );
      assertZeroDivergence('Browser Contest', start.descriptor, browserRun);
      const fin = await (await fetch(`${baseUrl}/api/races/contest/finish`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contestId: start.contestId,
          p1Inputs: browserRun.p1InputsRLE,
          p2Inputs: browserRun.p2InputsRLE,
          checkpoints: browserRun.checkpoints,
          forfeit: browserRun.forfeited,
          protocolVersion: browserRun.protocolVersion,
        }),
      })).json();
      assert.equal(fin.verified, true);
      console.log(`[PASS] Browser Contest parity & settlement (map=${start.mapId}, ticks=${browserRun.ticks}, won=${fin.won}, payout=$${fin.payout}, 0 tick divergence)`);
    }

    // 6. Browser-generated Complete 6-Round Tournament
    {
      await resetHighBuild(db, 1);
      await setCareerDay(db, 1, 'tournament');
      const beforeBal = (await loadPlayerSave(db, 1)).money;
      const start = await (await fetch(`${baseUrl}/api/races/tournament/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cupId: 'green-circle', classId: 'LOW' }),
      })).json();
      let desc = start.descriptor;
      let finalRes = null;
      for (let rd = 0; rd < 6; rd++) {
        // Run round 0 to full finish in browser; rounds 1..5 run 180 ticks of real browser simulation + forfeit so full suite finishes fast while testing all 6 round transitions!
        const opts = rd === 0 ? { maxTicks: 30000 } : { forfeitAtTick: 180 };
        const browserRun = await chrome.evalJs(
          `window.__HARNESS__.runBrowserRace(${JSON.stringify(desc)}, ${JSON.stringify(opts)})`
        );
        assertZeroDivergence(`Browser Tournament Rd ${rd}`, desc, browserRun);
        const fin = await (await fetch(`${baseUrl}/api/races/tournament/round-finish`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            tournamentId: start.tournamentId,
            round: rd,
            p1Inputs: browserRun.p1InputsRLE,
            p2Inputs: browserRun.p2InputsRLE,
            checkpoints: browserRun.checkpoints,
            forfeit: browserRun.forfeited,
            protocolVersion: browserRun.protocolVersion,
          }),
        })).json();
        assert.equal(fin.verified, true, `Tournament round ${rd} failed: ${JSON.stringify(fin)}`);
        if (rd < 5) {
          assert.ok(fin.nextDescriptor, `Missing nextDescriptor after round ${rd}`);
          desc = (await finishTournamentPitStop(db, { userId: 1, tournamentId: start.tournamentId })).data.nextDescriptor;
          // Race seeds are random: round 0 can finish with two required parts broken in collisions
          // (Pit Girl repairs one). A player then switches to the backup build, and so do we.
          if (!computeBuildStats(desc.p1Build).isRaceReady) {
            const sw = await (await fetch(`${baseUrl}/api/races/tournament/select-build`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ tournamentId: start.tournamentId, buildIdx: 1 }),
            })).json();
            assert.ok(sw.descriptor, `Backup build switch failed after round ${rd}: ${JSON.stringify(sw)}`);
            desc = sw.descriptor;
          }
        } else {
          finalRes = fin;
        }
      }
      const afterBal = (await loadPlayerSave(db, 1)).money;
      assert.equal(afterBal, beforeBal - start.entryFee + finalRes.finalPayout);
      console.log(`[PASS] Browser 6-Round Tournament parity & settlement (finalPayout=$${finalRes.finalPayout}, 0 tick divergence across all 6 rounds)`);
    }

    console.log('\nAll real headless Chromium replay parity & settlement tests passed.');
  } finally {
    await chrome.close();
    server.close();
    await db.close();
  }
}

main().catch((err) => {
  console.error('\nBrowser replay test failed:', err);
  process.exit(1);
});
