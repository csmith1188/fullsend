// Guards the evidence everything else relies on: if the state hash, the recorded inputs, the
// track digest or the online snapshot silently miss something, "the hashes match" proves nothing.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DNF_REASONS, VEHICLES, applyBuildToSpec, getDnfBannerText } from '../public/src/config.js';
import { computeAIInput, initAIProfile } from '../public/src/ai.js';
import { computeBuildStats } from '../public/src/parts-data.js';
import { handleIntegrityDepleted, syncTrailerPose } from '../public/src/physics.js';
import {
  buildRaceDescriptor, computeTrackBufferDigest, createRaceSimulation, decodeInputsRLEStrict,
  diffSimulationSnapshots, hashSimulationState, normalizeRaceInput, snapshotSimulationState,
  stepRaceSimulation, simCompatHash, checkSimCompat, reissueRaceDescriptor, encodeRaceInputFrame,
  SIM_PROTOCOL_VERSION,
} from '../public/src/race-sim.js';
import {
  AI_STATE_EXACT, AI_STATE_FLOATS, AI_STATE_MAPS, AI_STATE_ARRAYS, BOULDER_STATE_EXACT, BOULDER_STATE_FLOATS,
  RACER_CONFIG, RACER_COSMETIC, RACER_STATE_EXACT, RACER_STATE_FLOATS, specScalars,
} from '../public/src/sim/state-fields.js';
import { applySnapshotToRacer } from '../public/src/online-client.js';
import { ServerInputRecorder, serializeRacerSnapshot } from '../server/race-room-core.mjs';
import { auditLiveServerRace, replaySinglePlayerRace, stampTrackDigest } from '../server/replay-verifier.mjs';
import { loadServerTrack } from '../server/track-loader.mjs';
import { labBuilds, loadSim, makeStrip, spawnOnStrip, stepOnStrip, withManualShifts } from './physics-lab/lib.mjs';

const sim = await loadSim();
const builds = labBuilds(sim);
const clone = (v) => structuredClone(v);
let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`  ok  ${name}`);
}

function startRace({ mode = 'TIME_TRIAL', mapId = 'canyon-rally', includeAI = false, build = builds.ai_emerald, seed = 7 } = {}) {
  const track = loadServerTrack(mapId, false);
  const descriptor = buildRaceDescriptor({ mode, mapId, includeAI, seed, p1Build: clone(build) });
  const state = createRaceSimulation(descriptor, track);
  assert.ok(state.ok, state.error);
  return { track, descriptor, state };
}

/** Drive P1 with the AI through the normal input path, recording what was applied. */
function drive(race, ticks, recorder = null, { untilFieldDone = false } = {}) {
  const { state, track } = race;
  const p1 = state.p1;
  if (!p1.ai) initAIProfile(p1, 0, 1.0, 7);
  const done = () => (untilFieldDone
    ? state.racers.every((r) => r.finished || r.exploded)
    : (p1.finished || p1.exploded));
  for (let k = 0; k < ticks && !done(); k++) {
    const raw = computeAIInput(p1, track, state.racers, p1, 1 / 60, state.totalLaps, state.boulders);
    const input = normalizeRaceInput(withManualShifts(p1, raw));
    recorder?.record('P1', input); // same stream key as PrivateRaceRoom
    stepRaceSimulation(state, { p1Input: input, isRacing: true, particles: [] });
  }
  return race;
}

// Field coverage: keep the AI field running even if P1 wrecks, so lap-completion fields appear.
const field = drive(startRace({ mode: 'TOURNAMENT', mapId: 'diablo-bypass', includeAI: true }), 60 * 60, null, { untilFieldDone: true });

// Races strip trailers, so tow one on an open strip to cover the trailer fields.
const towing = (() => {
  const build = clone(builds.ai_emerald);
  build.parts.options = [{ uid: 'tow', partId: 'opt_trailer_small', quality: 'STANDARD', broken: false }];
  const strip = makeStrip();
  const { racer } = spawnOnStrip(sim, build, strip);
  racer.trailerLength = 14; // what world-drive.js sets from the trailer part
  racer.trailerSheetKey = 'small';
  syncTrailerPose(racer, strip);
  for (let k = 0; k < 120; k++) stepOnStrip(sim, racer, strip, { throttle: 1, steer: 0.3 }, k);
  return { tick: 120, raceTime: 2, racers: [racer], boulders: [] };
})();

test('every key on a live racer, AI profile and boulder is declared', () => {
  const known = new Set([...RACER_STATE_FLOATS, ...RACER_STATE_EXACT, ...RACER_COSMETIC, ...RACER_CONFIG]);
  const knownAi = new Set([...AI_STATE_FLOATS, ...AI_STATE_EXACT, ...AI_STATE_MAPS, ...AI_STATE_ARRAYS]);
  for (const r of [...field.state.racers, ...towing.racers]) {
    assert.deepEqual(Object.keys(r).filter((k) => !known.has(k)), [], 'undeclared racer fields');
    if (r.ai) assert.deepEqual(Object.keys(r.ai).filter((k) => !knownAi.has(k)), [], 'undeclared AI fields');
  }
  // A misspelled entry would hash as a constant and hide real divergence.
  const missing = [...RACER_STATE_FLOATS, ...RACER_STATE_EXACT].filter((f) => ![...field.state.racers, ...towing.racers].some((r) => f in r));
  assert.deepEqual(missing, [], 'declared fields that exist on no racer');
});

test('changing any single state field changes the hash and is named by the diff', () => {
  const { state } = field;
  const before = hashSimulationState(state);
  const snapBefore = snapshotSimulationState(state);
  const bump = (v) => {
    if (typeof v === 'number') return Number.isFinite(v) ? v + 1e-4 : 12.5;
    if (typeof v === 'boolean') return !v;
    if (typeof v === 'string') return `${v}~`;
    return 1;
  };
  const check = (obj, key, label) => {
    const old = obj[key];
    obj[key] = bump(old);
    assert.notEqual(hashSimulationState(state), before, `${label} is not hashed`);
    const d = diffSimulationSnapshots(snapBefore, snapshotSimulationState(state));
    assert.ok(d && String(d.field).includes(key), `${label}: diff reported ${JSON.stringify(d)}`);
    obj[key] = old;
  };
  const r = state.racers.find((x) => !x.isPlayer);
  for (const f of [...RACER_STATE_FLOATS, ...RACER_STATE_EXACT]) check(r, f, `racer.${f}`);
  for (const f of Object.keys(specScalars(r.spec))) check(r.spec, f, `spec.${f}`);
  for (const f of [...AI_STATE_FLOATS, ...AI_STATE_EXACT]) check(r.ai, f, `ai.${f}`);
  const towHash = hashSimulationState(towing);
  for (const f of RACER_STATE_FLOATS.filter((k) => k.startsWith('trailer'))) {
    const old = towing.racers[0][f];
    towing.racers[0][f] = old + 1e-4;
    assert.notEqual(hashSimulationState(towing), towHash, `racer.${f} is not hashed`);
    towing.racers[0][f] = old;
  }
  r.brokenPartUids.push('probe');
  assert.notEqual(hashSimulationState(state), before, 'brokenPartUids is not hashed');
  r.brokenPartUids.pop();

  const boulder = Object.fromEntries([...BOULDER_STATE_FLOATS, ...BOULDER_STATE_EXACT].map((k) => [k, 0]));
  const withBoulder = { ...state, boulders: [boulder] };
  const boulderHash = hashSimulationState(withBoulder);
  for (const k of Object.keys(boulder)) {
    boulder[k] = 1;
    assert.notEqual(hashSimulationState(withBoulder), boulderHash, `boulder.${k} is not hashed`);
    boulder[k] = 0;
  }
  assert.equal(hashSimulationState(state), before, 'probes were not fully undone');
});

test('same seed and inputs give the same hash; a different seed does not', () => {
  const run = (seed) => hashSimulationState(drive(startRace({ mode: 'TOURNAMENT', mapId: 'diablo-bypass', includeAI: true, seed }), 400).state);
  assert.equal(run(7), run(7));
  assert.notEqual(run(7), run(8));
});

test('track digest covers heights, surfaces, water and structures', () => {
  const track = Object.create(loadServerTrack('canyon-rally', false));
  const base = computeTrackBufferDigest(track).combined;
  assert.equal(computeTrackBufferDigest(track).combined, base, 'digest is stable');
  track.structures = [...(track.structures || []), { x: 10, y: 10, w: 20, l: 20, h: 5, angle: 0 }];
  assert.notEqual(computeTrackBufferDigest(track).combined, base, 'structures are ignored');
  const digests = ['canyon-rally', 'baja-bypass', 'fang-switchbacks'].map((id) => computeTrackBufferDigest(loadServerTrack(id, false)).combined);
  assert.equal(new Set(digests).size, 3);
});

test('server-recorded inputs decode strictly, including shift and 4WD pulses', () => {
  const recorder = new ServerInputRecorder();
  const sent = [];
  for (let k = 0; k < 300; k++) {
    const raw = { throttle: 0.5 + 0.5 * Math.sin(k / 9), brake: k % 50 === 0 ? 1 : 0, steer: Math.sin(k / 13), shiftUp: k % 37 === 0, shiftDown: k % 91 === 5, toggle4wd: k === 120, boost: k > 200, drift: k % 60 > 50 };
    sent.push(normalizeRaceInput(raw));
    recorder.record('p1', raw);
  }
  const { ok, frames, error } = decodeInputsRLEStrict(JSON.parse(JSON.stringify(recorder.toJSON())).p1);
  assert.ok(ok, error);
  assert.equal(frames.length, sent.length);
  for (let k = 0; k < sent.length; k++) assert.deepEqual(normalizeRaceInput(frames[k]), sent[k], `tick ${k}`);
});

test('live audit replays an honest race to PASS and catches a forged result', () => {
  for (const build of [builds.ai_emerald, builds.starter]) {
    const recorder = new ServerInputRecorder();
    const race = drive(startRace({ build }), 60 * 240, recorder);
    const p1 = race.state.p1;
    assert.ok(p1.finished && !p1.exploded, 'reference drive should finish');
    const args = {
      descriptor: race.descriptor,
      serverInputLog: JSON.parse(JSON.stringify(recorder.toJSON())),
      liveTerminal: { terminalTick: race.state.tick, raceTime: race.state.raceTime, p1: { finished: true, exploded: false, finishTime: p1.finishTime } },
    };
    const honest = auditLiveServerRace(args);
    // Exactly PASS: the PASS_NON_FINISH / AUDIT_SKIPPED verdicts mean nothing was replayed.
    assert.equal(honest.verdict, 'PASS', JSON.stringify(honest));
    assert.equal(honest.replayTicks, race.state.tick, 'audit must replay the whole race');
    const forged = auditLiveServerRace({ ...args, liveTerminal: { ...args.liveTerminal, p1: { ...args.liveTerminal.p1, finishTime: p1.finishTime * 0.6 } } });
    assert.equal(forged.verdict, 'GROSS_MISMATCH', JSON.stringify(forged));
  }
});

test('after a part breaks, an online client ends up with the server\'s exact vehicle', () => {
  for (const hasBuild of [true, false]) {
    const server = drive(startRace({ build: builds.ai_magenta }), 120).state.p1;
    const client = drive(startRace({ build: builds.ai_magenta }), 120).state.p1;
    if (!hasBuild) client.liveBuild = null; // another player's car: no local build to rebuild from
    for (let n = 0; n < 4; n++) {
      server.integrity = -1;
      handleIntegrityDepleted(server, [], DNF_REASONS.IMPACT);
      applySnapshotToRacer(client, JSON.parse(JSON.stringify(serializeRacerSnapshot(server))));
      assert.deepEqual(client.brokenPartUids, server.brokenPartUids);
      assert.deepEqual(specScalars(client.spec), specScalars(server.spec), `spec after break ${n + 1}, hasBuild=${hasBuild}`);
    }
  }
});

test('unknown maps and chassis are errors in competitive modes', () => {
  const p1Build = clone(builds.ai_emerald);
  for (const mode of ['TIME_TRIAL', 'TOURNAMENT', 'CONTEST']) {
    assert.throws(() => buildRaceDescriptor({ mode, mapId: 'no-such-map', seed: 1, p1Build }), /no-such-map/);
  }
  assert.equal(buildRaceDescriptor({ mode: 'PRACTICE', mapId: 'custom-123', seed: 1, p1Build }).mapId, 'custom-123');
  assert.throws(() => loadServerTrack('no-such-map', false));
  const descriptor = buildRaceDescriptor({ mode: 'TIME_TRIAL', mapId: 'canyon-rally', seed: 1, p1Build: { ...p1Build, chassisId: 'car' } });
  const state = createRaceSimulation(descriptor, loadServerTrack('canyon-rally', false));
  assert.equal(state.ok, false);
});

test('every DNF reason the server emits has a banner', () => {
  assert.equal(DNF_REASONS.TIME_LIMIT, 'time_limit');
  for (const reason of Object.values(DNF_REASONS)) assert.ok(getDnfBannerText(reason), reason);
  assert.notEqual(getDnfBannerText(DNF_REASONS.TIME_LIMIT), getDnfBannerText('no-such-reason'));
});

test('lab builds use real chassis', () => {
  for (const [id, build] of Object.entries(builds)) {
    const spec = applyBuildToSpec(VEHICLES[0], computeBuildStats(build));
    assert.ok(spec.topSpeed > 0 && spec.weightFactor > 0, id);
  }
});

test('races made under other rules or another track are refused, then re-issued cleanly', () => {
  const descriptor = stampTrackDigest(buildRaceDescriptor({ mode: 'TIME_TRIAL', mapId: 'canyon-rally', seed: 11, p1Build: clone(builds.ai_magenta) }));
  assert.equal(descriptor.compat, simCompatHash());
  assert.ok(descriptor.compat.startsWith(`v${SIM_PROTOCOL_VERSION}-`));
  assert.match(descriptor.compat, /^v\d+-[\w.]+-[0-9a-f]{16}$/);
  const track = loadServerTrack('canyon-rally', false);
  assert.equal(checkSimCompat({ descriptor, track, clientCompat: simCompatHash() }), null);
  assert.equal(checkSimCompat({ clientCompat: 'missing' })?.scope, 'client');
  assert.equal(checkSimCompat({ descriptor: { ...descriptor, compat: 'v5-v5.7-0000000000000000' } })?.scope, 'session');
  assert.equal(checkSimCompat({ descriptor: { ...descriptor, version: SIM_PROTOCOL_VERSION - 1 } })?.scope, 'session');
  assert.equal(checkSimCompat({ descriptor: { ...descriptor, trackDigest: 'deadbeef' }, track })?.scope, 'track');

  // Record a short honest run, then replay it under each kind of mismatch: refused, never scored.
  const state = createRaceSimulation(descriptor, track);
  const p1 = state.p1;
  initAIProfile(p1, 0, 1.0, 11);
  const rle = [];
  for (let k = 0; k < 600; k++) {
    const input = normalizeRaceInput(withManualShifts(p1, computeAIInput(p1, track, state.racers, p1, 1 / 60, state.totalLaps, state.boulders)));
    encodeRaceInputFrame(rle, input);
    stepRaceSimulation(state, { p1Input: input, isRacing: true, particles: [] });
  }
  const replay = (d, extra = {}) => replaySinglePlayerRace({ descriptor: d, p1InputsRLE: rle, forfeit: true, ...extra });
  assert.equal(replay(descriptor, { compatHash: simCompatHash() }).ok, true);
  for (const [label, d, extra] of [
    ['old rules', { ...descriptor, compat: 'v5-v5.7-0000000000000000' }, {}],
    ['no hash (pre-check session)', { ...descriptor, compat: undefined }, {}],
    ['changed track', { ...descriptor, trackDigest: 'deadbeef:0:0:0:0:0' }, {}],
    ['stale page', descriptor, { compatHash: 'v5-v5.7-0000000000000000' }],
  ]) {
    const res = replay(d, extra);
    assert.equal(res.ok, false, label);
    assert.equal(res.code, 'VERSION_MISMATCH', label);
  }

  // Re-issue keeps the race identity, seed, builds and extras; only the rules move.
  const old = { ...descriptor, compat: 'v5-v5.7-0000000000000000', extras: { parked: true }, p1StartIntegrity: 83 };
  const next = reissueRaceDescriptor(old);
  assert.equal(next.compat, simCompatHash());
  for (const k of ['mode', 'raceId', 'round', 'mapId', 'weather', 'seed', 'totalLaps']) assert.deepEqual(next[k], old[k], k);
  assert.deepEqual(next.p1Build, old.p1Build);
  assert.deepEqual(next.extras, { parked: true });
  assert.equal(next.p1StartIntegrity, 83);
  assert.equal(next.reissuedFrom, 'v5-v5.7-0000000000000000');
  assert.equal(checkSimCompat({ descriptor: stampTrackDigest(next), track }), null);
});

test('every multi-racer loop goes through stepWorld', () => {
  // Racer-racer contact, boulders and the tick-boundary snap live in sim/world-step.js only.
  // Single-racer prediction (online-client) and physics probes in tools may call stepRacerPhysics.
  const worldCallers = [
    'public/src/race-sim.js', 'public/src/main.js', 'public/src/race-extrapolator.js',
    'server/online-server.mjs', 'server/private-race-room.mjs', 'server/replay-verifier.mjs',
    'tools/balance-sim/public/sim-engine.js',
  ];
  const forbidden = /\b(resolveRacerCollisions|resolveBoulderCollisions|stepBoulders|stepRacerPhysics)\s*\(/;
  for (const rel of worldCallers) {
    const src = readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
    const hit = src.split(/\r?\n/).findIndex((line) => forbidden.test(line) && !/^\s*(\/\/|\*)/.test(line));
    assert.equal(hit, -1, `${rel}:${hit + 1} steps the world outside stepWorld`);
  }
  const online = readFileSync(new URL('../public/src/online-client.js', import.meta.url), 'utf8');
  assert.ok(!/resolveRacerCollisions|resolveBoulderCollisions/.test(online), 'online prediction must not resolve contacts');
  assert.equal((online.match(/stepRacerPhysics\(/g) || []).length, (online.match(/quantizeRacerState\(/g) || []).length,
    'every predicted step is snapped like the server');
});

console.log(`\nSimulation state: all ${passed} checks passed.`);
