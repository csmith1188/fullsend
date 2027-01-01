// Server-Authoritative Deterministic Replay Verifier for Single-Player Time Trials,
// Contests, and Offline Tournaments.
// Re-simulates 60 Hz client input logs using the exact shared isomorphic race-sim module.

import { performance } from 'node:perf_hooks';
import {
  SIM_PROTOCOL_VERSION,
  FIXED_DT,
  MAX_REPLAY_TICKS,
  MAX_CHECKPOINTS,
  PLAYER2_VEHICLE_ID,
  TOURNAMENT_POINTS,
  makeNeutralInput,
  decodeInputsRLEStrict,
  decodeInputsRLE,
  buildRaceDescriptor,
  createRaceSimulation,
  stepRaceSimulation,
  applyForfeitToSim,
  computeTrackBufferDigest,
  hashSimulationState,
  snapshotSimulationState,
  checkSimCompat,
  simCompatHash,
} from '../public/src/race-sim.js';
import { extrapolateUnfinishedRacers } from '../public/src/race-extrapolator.js';
import { loadServerTrack } from './track-loader.mjs';

export {
  SIM_PROTOCOL_VERSION,
  FIXED_DT,
  MAX_REPLAY_TICKS,
  PLAYER2_VEHICLE_ID,
  TOURNAMENT_POINTS,
  decodeInputsRLE,
  decodeInputsRLEStrict,
  checkSimCompat,
  simCompatHash,
};

const trackDigestCache = new WeakMap();

/**
 * Record the server track's digest on a session descriptor, so a race that started
 * on different map data is refused rather than scored.
 */
export function stampTrackDigest(descriptor) {
  if (!descriptor || !descriptor.mapId) return descriptor;
  const track = loadServerTrack(descriptor.mapId, Boolean(descriptor.isRain), descriptor.weather);
  if (!track) return descriptor;
  let digest = trackDigestCache.get(track);
  if (digest === undefined) {
    digest = computeTrackBufferDigest(track)?.combined || null;
    trackDigestCache.set(track, digest);
  }
  descriptor.trackDigest = digest;
  return descriptor;
}

function validateCheckpoints(checkpoints) {
  const checkpointMap = new Map();
  let count = 0;
  let lastTick = 0;
  if (checkpoints == null) {
    return { ok: true, checkpointMap, count: 0 };
  }
  if (!Array.isArray(checkpoints)) {
    return { ok: false, code: 'INVALID_CHECKPOINTS', error: 'Checkpoints must be an array.' };
  }
  if (checkpoints.length > MAX_CHECKPOINTS) {
    return {
      ok: false,
      code: 'INVALID_CHECKPOINTS',
      error: `Too many checkpoints (max ${MAX_CHECKPOINTS}).`,
    };
  }
  for (let i = 0; i < checkpoints.length; i++) {
    const entry = checkpoints[i];
    if (!Array.isArray(entry) || entry.length < 2) {
      return { ok: false, code: 'INVALID_CHECKPOINTS', error: `Malformed checkpoint at index ${i}.` };
    }
    const cpTick = entry[0];
    if (typeof cpTick !== 'number' || !Number.isInteger(cpTick) || cpTick <= lastTick || cpTick > MAX_REPLAY_TICKS) {
      return {
        ok: false,
        code: 'INVALID_CHECKPOINTS',
        error: `Invalid or non-monotonic checkpoint tick at index ${i}.`,
      };
    }
    if (!Array.isArray(entry[1])) {
      return { ok: false, code: 'INVALID_CHECKPOINTS', error: `Invalid checkpoint state array at index ${i}.` };
    }
    lastTick = cpTick;
    checkpointMap.set(cpTick, entry[1]);
    count += 1;
  }
  return { ok: true, checkpointMap, count };
}

/**
 * Deterministically replay a Time Trial, Contest, or Offline Tournament round on the server.
 */
export function replaySinglePlayerRace({
  descriptor: inputDescriptor = null,
  mapId,
  build,
  p2Build = null,
  includeAI = false,
  player2Active = false,
  classId = 'STANDARD',
  seed = 1,
  isRain = false,
  weather = null,
  totalLaps: totalLapsOverride = null,
  aiVehicleIds = null,
  p1InputsRLE = [],
  p2InputsRLE = [],
  checkpoints = [],
  forfeit = false,
  protocolVersion = null,
  compatHash = null,
  reconcileCheckpoints = true,
  collectTrace = false,
}) {
  const t0 = performance.now();

  if (protocolVersion != null && Number(protocolVersion) !== SIM_PROTOCOL_VERSION) {
    return {
      ok: false,
      code: 'VERSION_MISMATCH',
      error: `Simulation protocol mismatch (client=${protocolVersion}, server=${SIM_PROTOCOL_VERSION}). Please reload the page.`,
    };
  }

  const descriptor = inputDescriptor
    ? { ...inputDescriptor }
    : buildRaceDescriptor({
        mode: includeAI ? 'TOURNAMENT' : 'TIME_TRIAL',
        mapId,
        weather: weather || (isRain ? 'rain' : 'clear'),
        isRain: Boolean(isRain),
        totalLaps: totalLapsOverride,
        includeAI: Boolean(includeAI),
        classId,
        seed,
        player2Active: Boolean(player2Active),
        p1Build: build,
        p2Build,
        aiVehicleIds,
      });

  const track = loadServerTrack(descriptor.mapId, Boolean(descriptor.isRain), descriptor.weather);
  const trackDigest = computeTrackBufferDigest(track);
  // A stored session must have been made under these exact rules and this exact track.
  const compat = checkSimCompat({ clientCompat: compatHash, descriptor, track });
  if (compat) {
    return {
      ok: false,
      code: compat.code,
      error: compat.error,
      diagnostics: { scope: compat.scope, serverCompat: compat.serverCompat, sessionCompat: descriptor.compat || null, clientCompat: compatHash, trackDigest },
    };
  }
  const sim = createRaceSimulation(descriptor, track);
  if (!sim.ok) {
    return {
      ok: false,
      code: sim.code || 'INVALID_DESCRIPTOR',
      error: sim.error || 'Failed to initialize race simulation.',
      diagnostics: { trackDigest, cpuMs: performance.now() - t0 },
    };
  }

  const p1Decoded = decodeInputsRLEStrict(p1InputsRLE, MAX_REPLAY_TICKS);
  if (!p1Decoded.ok) {
    return {
      ok: false,
      code: p1Decoded.code,
      error: `P1 ${p1Decoded.error}`,
      diagnostics: { trackDigest, cpuMs: performance.now() - t0 },
    };
  }

  const p2Decoded = sim.player2Active
    ? decodeInputsRLEStrict(p2InputsRLE, MAX_REPLAY_TICKS)
    : { ok: true, frames: [], totalTicks: 0 };
  if (!p2Decoded.ok) {
    return {
      ok: false,
      code: p2Decoded.code,
      error: `P2 ${p2Decoded.error}`,
      diagnostics: { trackDigest, cpuMs: performance.now() - t0 },
    };
  }

  const cpCheck = validateCheckpoints(checkpoints);
  if (!cpCheck.ok) {
    return {
      ok: false,
      code: cpCheck.code,
      error: cpCheck.error,
      diagnostics: { trackDigest, cpuMs: performance.now() - t0 },
    };
  }

  const p1Frames = p1Decoded.frames;
  const p2Frames = p2Decoded.frames;
  const maxInputLen = Math.max(p1Frames.length, p2Frames.length);

  if (maxInputLen === 0 && !forfeit) {
    return {
      ok: false,
      code: 'REPLAY_INCOMPLETE',
      error: 'Input log is empty and race was not forfeited.',
      diagnostics: {
        trackDigest,
        p1DecodedTicks: 0,
        p2DecodedTicks: 0,
        replayTicks: 0,
        cpuMs: performance.now() - t0,
      },
    };
  }

  const tickLimit = Math.min(MAX_REPLAY_TICKS, maxInputLen);
  const dummyParticles = [];
  const checkpointMap = cpCheck.checkpointMap;

  let p1InputCursor = 0;
  let p2InputCursor = 0;
  let completed = false;
  let sorted = sim.racers;

  let firstDiscrepancy = null;
  let maxPosErr = 0;
  let maxIntErr = 0;
  let reconciledCount = 0;
  let skippedOutOfBoundsCount = 0;

  const trace = collectTrace
    ? {
        initialSnapshot: snapshotSimulationState(sim),
        tickHashes: [],
      }
    : null;

  for (let tick = 0; tick < tickLimit; tick++) {
    dummyParticles.length = 0;

    const p1Input = (sim.p1 && !sim.p1.finished)
      ? (p1InputCursor < p1Frames.length ? p1Frames[p1InputCursor++] : makeNeutralInput())
      : null;
    const p2Input = (sim.player2Active && sim.p2 && !sim.p2.finished)
      ? (p2InputCursor < p2Frames.length ? p2Frames[p2InputCursor++] : makeNeutralInput())
      : null;

    const stepRes = stepRaceSimulation(sim, {
      p1Input,
      p2Input,
      isRacing: true,
      particles: dummyParticles,
      collectCollisionEvents: false,
    });
    sorted = stepRes.sorted;

    // Diagnostic checkpoint comparison (and bounded reconciliation when enabled)
    const cpStates = checkpointMap.get(sim.tick);
    if (cpStates && cpStates.length === sim.racers.length) {
      for (let i = 0; i < sim.racers.length; i++) {
        const r = sim.racers[i];
        if (r.exploded || r.finished) continue;
        const s = cpStates[i];
        if (!Array.isArray(s) || s.length < 9) continue;
        const [cx, cy, cz, cvx, cvy, cvz, ch, cspd, cint] = s;
        if (
          !Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(cz) ||
          !Number.isFinite(cvx) || !Number.isFinite(cvy) || !Number.isFinite(cvz) ||
          !Number.isFinite(ch) || !Number.isFinite(cspd) || !Number.isFinite(cint)
        ) continue;

        const posErr = Math.hypot(cx - r.x, cy - r.y);
        const zErr = Math.abs(cz - r.z);
        const velErr = Math.hypot(cvx - r.vx, cvy - r.vy);
        const vzErr = Math.abs(cvz - r.vz);
        const spdErr = Math.abs(cspd - r.speed);
        let dh = ch - r.heading;
        while (dh > Math.PI) dh -= Math.PI * 2;
        while (dh < -Math.PI) dh += Math.PI * 2;
        const headingErr = Math.abs(dh);
        const intErr = Math.abs(cint - r.integrity);

        if (posErr > maxPosErr) maxPosErr = posErr;
        if (intErr > maxIntErr) maxIntErr = intErr;

        if (
          !firstDiscrepancy &&
          (posErr > 1e-4 || zErr > 1e-4 || velErr > 1e-4 || vzErr > 1e-4 || headingErr > 1e-4 || intErr > 1e-4)
        ) {
          firstDiscrepancy = {
            tick: sim.tick,
            racerIdx: i,
            racerId: r.id,
            posErr,
            zErr,
            velErr,
            vzErr,
            spdErr,
            headingErr,
            intErr,
          };
        }

        if (reconcileCheckpoints) {
          if (
            posErr <= 2.5 &&
            zErr <= 2.0 &&
            velErr <= 6.0 &&
            vzErr <= 6.0 &&
            spdErr <= 6.0 &&
            headingErr <= 0.15 &&
            intErr <= 2.5
          ) {
            r.x = cx;
            r.y = cy;
            r.z = cz;
            r.vx = cvx;
            r.vy = cvy;
            r.vz = cvz;
            r.heading = ch;
            r.speed = cspd;
            r.integrity = cint;
            reconciledCount += 1;
          } else {
            skippedOutOfBoundsCount += 1;
          }
        }
      }
    }

    if (trace) {
      trace.tickHashes.push(hashSimulationState(sim));
      if (sim.tick === 1) {
        trace.tick1Snapshot = snapshotSimulationState(sim);
      }
    }

    if (stepRes.allHumansDone) {
      completed = true;
      break;
    }
  }

  if (!completed && forfeit) {
    sorted = applyForfeitToSim(sim);
    completed = true;
  }

  const diagnostics = {
    protocolVersion: SIM_PROTOCOL_VERSION,
    trackDigest,
    p1DecodedTicks: p1Frames.length,
    p2DecodedTicks: p2Frames.length,
    replayTicks: sim.tick,
    checkpointCount: cpCheck.count,
    firstDiscrepancy,
    maxPosErr,
    maxIntErr,
    reconciledCount,
    skippedOutOfBoundsCount,
    cpuMs: Math.round((performance.now() - t0) * 100) / 100,
    ...(trace ? { trace: { ...trace, finalSnapshot: snapshotSimulationState(sim) } } : {}),
  };

  if (!completed) {
    return {
      ok: false,
      code: 'REPLAY_INCOMPLETE',
      error: 'Race replay did not reach a verified finish or wreck state.',
      diagnostics,
    };
  }

  let finalSorted = sorted;
  let finalP1 = sim.p1;
  let finalP2 = sim.p2;
  if (sim.includeAI) {
    finalSorted = extrapolateUnfinishedRacers({
      racers: sim.racers,
      track,
      boulders: sim.boulders,
      raceTime: sim.raceTime,
      totalLaps: sim.totalLaps,
      seed: sim.seed,
    });
    finalP1 = finalSorted.find((r) => r.id === sim.p1.id) || sim.p1;
    finalP2 = sim.p2 ? (finalSorted.find((r) => r.id === sim.p2.id) || sim.p2) : null;
  }

  const mapRacerSummary = (r) => ({
    id: r.id,
    name: r.name,
    playerNum: r.playerNum || 0,
    isHuman: Boolean(r.playerNum),
    finished: Boolean(r.finished),
    exploded: Boolean(r.exploded),
    dnfReason: r.dnfReason || null,
    finishTime: r.finished && !r.exploded ? r.finishTime : null,
    bestLapTime: Number.isFinite(r.bestLapTime) ? r.bestLapTime : null,
    rank: r.rank,
    roundPoints: r.exploded ? 0 : (TOURNAMENT_POINTS[r.rank - 1] || 0),
    extrapolated: Boolean(r.extrapolated),
    integrity: Number.isFinite(r.integrity) ? r.integrity : null,
    axleBrokenEnd: Number(r.axleBrokenEnd) || 0,
    brokenPartUids: Array.isArray(r.brokenPartUids) ? [...r.brokenPartUids] : [],
    pitRepairedUids: Array.isArray(r.pitRepairedUids) ? [...r.pitRepairedUids] : [],
    pitRepairs: Number(r.pitRepairs) || 0,
  });

  return {
    ok: true,
    completed: true,
    raceTime: sim.raceTime,
    replayTicks: sim.tick,
    p1: mapRacerSummary(finalP1),
    p2: finalP2 ? mapRacerSummary(finalP2) : null,
    standings: finalSorted.map(mapRacerSummary),
    diagnostics,
  };
}

/**
 * Fast, forgiving secondary anti-cheat audit of a live server-simulated race.
 * Replays ONLY the inputs the server actually applied (from ServerInputRecorder)
 * against the same frozen descriptor & seed, and compares ONLY the human racer(s)
 * against the live terminal outcome.
 *
 * - Passes small drift (up to max(2.5s, 3%)).
 * - Passes if the audit itself encounters an internal error (logged, never blocks legit players).
 * - Flags GROSS_MISMATCH only if a human's live outcome is grossly better than the replay
 *   (impossibly fast finish, or clean finish against a replay wreck / far-incomplete run).
 */
export function auditLiveServerRace(args) {
  const steps = auditSteps(args);
  let res = steps.next();
  while (!res.done) res = steps.next();
  return res.value;
}

const AUDIT_SLICE_MS = 3;
const AUDIT_TICKS_PER_STEP = 10;
let auditQueue = Promise.resolve();

/**
 * Same audit, run in short slices so a full replay (over a second of CPU for an AI race)
 * never stalls the 60 Hz rooms on this process. Audits run one at a time.
 */
export function auditLiveServerRaceSliced(args) {
  const run = async () => {
    const steps = auditSteps(args);
    for (;;) {
      const sliceStart = performance.now();
      do {
        const res = steps.next();
        if (res.done) return res.value;
      } while (performance.now() - sliceStart < AUDIT_SLICE_MS);
      await new Promise((resolve) => setImmediate(resolve));
    }
  };
  const result = auditQueue.then(run);
  auditQueue = result.catch(() => {});
  return result;
}

function* auditSteps({
  descriptor,
  serverInputLog = null,
  liveTerminal = null,
  track = null,
}) {
  const t0 = performance.now();
  try {
    if (!descriptor || !liveTerminal) {
      return {
        ok: true,
        verdict: 'AUDIT_SKIPPED',
        cpuMs: Math.round((performance.now() - t0) * 100) / 100,
        reason: 'Missing descriptor or liveTerminal for audit.',
      };
    }

    const p1Live = liveTerminal.p1 || null;
    const p2Live = descriptor.player2Active ? (liveTerminal.p2 || null) : null;
    const anyCleanHumanFinish =
      Boolean(p1Live && p1Live.finished && !p1Live.exploded) ||
      Boolean(p2Live && p2Live.finished && !p2Live.exploded);

    // Forfeits / wrecks / DNFs never need to be withheld by anti-cheat
    if (!anyCleanHumanFinish) {
      return {
        ok: true,
        verdict: 'PASS_NON_FINISH',
        cpuMs: Math.round((performance.now() - t0) * 100) / 100,
      };
    }

    const p1RLE = serverInputLog && Array.isArray(serverInputLog.P1) ? serverInputLog.P1 : null;
    const p2RLE = serverInputLog && Array.isArray(serverInputLog.P2) ? serverInputLog.P2 : [];
    if (!p1RLE || p1RLE.length === 0) {
      return {
        ok: true,
        verdict: 'AUDIT_SKIPPED_NO_LOG',
        cpuMs: Math.round((performance.now() - t0) * 100) / 100,
      };
    }

    const p1Decoded = decodeInputsRLEStrict(p1RLE, MAX_REPLAY_TICKS);
    const p2Decoded = descriptor.player2Active
      ? decodeInputsRLEStrict(p2RLE, MAX_REPLAY_TICKS)
      : { ok: true, frames: [] };
    if (!p1Decoded.ok || !p2Decoded.ok) {
      return {
        ok: true,
        verdict: 'AUDIT_ERROR_PASSED',
        cpuMs: Math.round((performance.now() - t0) * 100) / 100,
        reason: 'Could not decode server input log.',
      };
    }

    const resolvedTrack = track || loadServerTrack(descriptor.mapId, Boolean(descriptor.isRain), descriptor.weather);
    const sim = createRaceSimulation(descriptor, resolvedTrack);
    if (!sim.ok) {
      return {
        ok: true,
        verdict: 'AUDIT_ERROR_PASSED',
        cpuMs: Math.round((performance.now() - t0) * 100) / 100,
        reason: sim.error || 'Audit sim init failed.',
      };
    }

    const p1Frames = p1Decoded.frames;
    const p2Frames = p2Decoded.frames;
    const maxTicks = Math.min(
      MAX_REPLAY_TICKS,
      Math.max(Number(liveTerminal.terminalTick) || 0, p1Frames.length, p2Frames.length) + 180
    );

    const dummyParticles = [];
    let p1Cursor = 0;
    let p2Cursor = 0;
    for (let tick = 0; tick < maxTicks; tick++) {
      dummyParticles.length = 0;
      const p1Input = (sim.p1 && !sim.p1.finished)
        ? (p1Cursor < p1Frames.length ? p1Frames[p1Cursor++] : makeNeutralInput())
        : null;
      const p2Input = (sim.player2Active && sim.p2 && !sim.p2.finished)
        ? (p2Cursor < p2Frames.length ? p2Frames[p2Cursor++] : makeNeutralInput())
        : null;

      const stepRes = stepRaceSimulation(sim, {
        p1Input,
        p2Input,
        isRacing: true,
        particles: dummyParticles,
        collectCollisionEvents: false,
      });
      if (stepRes.allHumansDone) break;
      if (tick % AUDIT_TICKS_PER_STEP === 0) yield;
    }

    const checkHuman = (label, live, replayRacer) => {
      if (!live || !live.finished || live.exploded) return null;
      const liveTime = Number(live.finishTime);
      if (!Number.isFinite(liveTime) || liveTime < 1.0) {
        return {
          racer: label,
          code: 'IMPOSSIBLE_FINISH_TIME',
          detail: `${label} live finish time (${liveTime}s) is impossibly fast.`,
        };
      }
      if (!replayRacer) return null;
      if (replayRacer.exploded) {
        return {
          racer: label,
          code: 'LIVE_FINISH_REPLAY_WRECK',
          detail: `${label} live clean finish (${liveTime.toFixed(2)}s) vs replay wreck (${replayRacer.dnfReason || 'wreck'}).`,
        };
      }
      if (replayRacer.finished && Number.isFinite(replayRacer.finishTime)) {
        const replayTime = Number(replayRacer.finishTime);
        const allowedDrift = Math.max(2.5, replayTime * 0.03);
        if (replayTime - liveTime > allowedDrift) {
          return {
            racer: label,
            code: 'LIVE_TIME_TOO_FAST',
            detail: `${label} live time (${liveTime.toFixed(2)}s) faster than replay (${replayTime.toFixed(2)}s) beyond tolerance (${allowedDrift.toFixed(2)}s).`,
          };
        }
        return null;
      }
      // Replay did not finish within tick budget — only fail if grossly short of finish line
      const totalLaps = Number(descriptor.totalLaps) || 3;
      const progressShortfall = totalLaps - (Number(replayRacer.totalProgress) || 0);
      if (progressShortfall > 0.35) {
        return {
          racer: label,
          code: 'REPLAY_FAR_INCOMPLETE',
          detail: `${label} live finished (${liveTime.toFixed(2)}s) but replay was ${progressShortfall.toFixed(2)} laps short.`,
        };
      }
      return null;
    };

    const mismatch =
      checkHuman('P1', p1Live, sim.p1) ||
      (descriptor.player2Active ? checkHuman('P2', p2Live, sim.p2) : null);

    const cpuMs = Math.round((performance.now() - t0) * 100) / 100;
    if (mismatch) {
      return {
        ok: false,
        verdict: 'GROSS_MISMATCH',
        code: mismatch.code,
        error: mismatch.detail,
        cpuMs,
        replayTicks: sim.tick,
      };
    }

    return {
      ok: true,
      verdict: 'PASS',
      cpuMs,
      replayTicks: sim.tick,
    };
  } catch (err) {
    console.warn('[Audit] Live audit error (passing live result):', err?.message || err);
    return {
      ok: true,
      verdict: 'AUDIT_ERROR_PASSED',
      cpuMs: Math.round((performance.now() - t0) * 100) / 100,
      reason: err?.message || String(err),
    };
  }
}
