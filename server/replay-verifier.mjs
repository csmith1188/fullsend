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
};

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

  const track = loadServerTrack(descriptor.mapId, Boolean(descriptor.isRain));
  const trackDigest = computeTrackBufferDigest(track);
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
    brokenPartUids: Array.isArray(r.brokenPartUids) ? [...r.brokenPartUids] : [],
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
