// Server-Authoritative Deterministic Replay Verifier for Single-Player Time Trials & Tournaments.
// Re-simulates 60 Hz client input logs using the exact shared physics and seeded AI modules.

import {
  VEHICLES,
  TOTAL_LAPS,
  RACE_GRID_SIZE,
  TOURNAMENT_POINTS,
  DNF_REASONS,
  applyBuildToSpec,
  buildAiRacerSpec,
  selectBalancedAiVehicles,
  getAiVehiclesByIds,
} from '../public/src/config.js';
import { MAPS, getCupById, getCupClassById, getTournamentLaps } from '../public/src/track-data.js';
import { computeBuildStats } from '../public/src/parts-data.js';
import {
  createRacer,
  stepRacerPhysics,
  resolveRacerCollisions,
  spawnTrackBoulders,
  resolveBoulderCollisions,
  stepBoulders,
} from '../public/src/physics.js';
import { initAIProfile, computeAIInput } from '../public/src/ai.js';
import { extrapolateUnfinishedRacers } from '../public/src/race-extrapolator.js';
import { loadServerTrack } from './track-loader.mjs';

export const FIXED_DT = 1 / 60;
export const MAX_REPLAY_TICKS = 60 * 60 * 15; // 15 minutes max per race
export const PLAYER2_VEHICLE_ID = 'player-suv-2';
export { TOURNAMENT_POINTS };

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function isRacerDone(r) {
  return Boolean(r && r.finished && (!r.exploded || r.explodeTimer >= 1.15));
}

function makeNeutralInput() {
  return {
    throttle: 0,
    brake: 0,
    reverse: false,
    steer: 0,
    lean: 0,
    drift: false,
    boost: false,
    shiftUp: false,
    shiftDown: false,
    toggle4wd: false,
  };
}

/**
 * Decode RLE input array: [[count, throttle, brake, steer, flags], ...]
 * flags bitmask: 1=drift, 2=boost, 4=shiftUp, 8=shiftDown, 16=reverse, 32=toggle4wd
 */
export function decodeInputsRLE(rle, maxTicks = MAX_REPLAY_TICKS) {
  if (!Array.isArray(rle)) return [];
  const frames = [];
  for (let i = 0; i < rle.length; i++) {
    const entry = rle[i];
    if (!Array.isArray(entry) || entry.length < 5) continue;
    const count = Math.max(0, Math.min(maxTicks - frames.length, Math.floor(Number(entry[0]) || 0)));
    if (count <= 0) continue;

    const throttle = clamp(Number(entry[1]) || 0, 0, 1);
    const brake = clamp(Number(entry[2]) || 0, 0, 1);
    const steer = clamp(Number(entry[3]) || 0, -1, 1);
    const flags = Number(entry[4]) | 0;
    const frame = {
      throttle,
      brake,
      reverse: Boolean(flags & 16),
      steer,
      lean: 0,
      drift: Boolean(flags & 1),
      boost: Boolean(flags & 2),
      shiftUp: Boolean(flags & 4),
      shiftDown: Boolean(flags & 8),
      toggle4wd: Boolean(flags & 32),
    };

    for (let k = 0; k < count; k++) {
      frames.push(frame);
      if (frames.length >= maxTicks) return frames;
    }
  }
  return frames;
}

/**
 * Deterministically replay a Time Trial or Offline Tournament round on the server.
 */
export function replaySinglePlayerRace({
  mapId,
  build,
  p2Build = null,
  includeAI = false,
  player2Active = false,
  classId = 'STANDARD',
  seed = 1,
  isRain = false,
  totalLaps: totalLapsOverride = null,
  aiVehicleIds = null,
  p1InputsRLE = [],
  p2InputsRLE = [],
  checkpoints = [],
  forfeit = false,
}) {
  const mapDef = MAPS.find((m) => m.id === mapId);
  if (!mapDef) {
    return { ok: false, error: 'Unknown mapId' };
  }

  const stats = computeBuildStats(build);
  if (!stats || !stats.isRaceReady) {
    return { ok: false, error: 'Build is not race-ready' };
  }

  const track = loadServerTrack(mapDef, Boolean(isRain));
  const totalLaps = (Number.isFinite(totalLapsOverride) && totalLapsOverride > 0)
    ? totalLapsOverride
    : (includeAI ? getTournamentLaps(mapDef.cup, mapDef) : (mapDef.laps || TOTAL_LAPS));
  const p2On = Boolean(player2Active);
  const effectiveP2Build = p2On ? (p2Build || build) : null;
  const p2Stats = p2On ? computeBuildStats(effectiveP2Build) : null;
  if (p2On && (!p2Stats || !p2Stats.isRaceReady)) {
    return { ok: false, error: 'Player 2 build is not race-ready' };
  }
  const count = includeAI ? RACE_GRID_SIZE : (p2On ? 2 : 1);
  const grid = track.getStartGrid(count);

  const p1GridIndex = includeAI ? (p2On ? count - 2 : count - 1) : 0;
  const p2GridIndex = includeAI ? count - 1 : 1;
  let aiSlot = 0;
  let aiVehicleIdx = 0;
  const humanChassisIds = p2On
    ? [build.chassisId || stats.body, effectiveP2Build.chassisId || p2Stats.body]
    : [build.chassisId || stats.body];
  let aiVehicles = [];
  if (includeAI) {
    if (Array.isArray(aiVehicleIds) && aiVehicleIds.length > 0) {
      aiVehicles = getAiVehiclesByIds(aiVehicleIds);
    }
    if (aiVehicles.length < count - humanChassisIds.length) {
      aiVehicles = selectBalancedAiVehicles(humanChassisIds, count);
    }
  }
  const cupDef = getCupById(mapDef.cup);
  const aiDifficulty = (cupDef && cupDef.aiDifficulty) || 1.0;
  const cupClass = getCupClassById(classId);

  const racers = [];
  let p1 = null;
  let p2 = null;

  for (let i = 0; i < count; i++) {
    const isP1 = i === 0;
    const isP2 = p2On && i === 1;
    const isHuman = isP1 || isP2;
    let spec;
    let baseSpec;
    let racerBuild = null;
    let slotIdx;

    if (isP1) {
      baseSpec = { ...VEHICLES[0], name: build.name };
      spec = applyBuildToSpec(baseSpec, stats);
      racerBuild = build;
      slotIdx = p1GridIndex;
    } else if (isP2) {
      baseSpec = { ...VEHICLES[0], id: PLAYER2_VEHICLE_ID, name: `${effectiveP2Build.name} (P2)` };
      spec = applyBuildToSpec(baseSpec, p2Stats);
      racerBuild = effectiveP2Build;
      slotIdx = p2GridIndex;
    } else {
      const aiBase = aiVehicles[aiVehicleIdx++] || VEHICLES[1];
      spec = buildAiRacerSpec(aiBase, cupClass.id);
      baseSpec = spec._baseSpec;
      racerBuild = spec._build;
      slotIdx = aiSlot++;
    }

    const slot = grid[slotIdx];
    const initialZ = track.getHeightAt(slot.x, slot.y);
    const transMode = isP1 ? stats.transmissionMode : (isP2 ? p2Stats.transmissionMode : 'AUTO');
    const racer = createRacer(spec, slot, isHuman, i, initialZ, transMode, {
      build: racerBuild,
      baseSpec,
      seed,
    });
    racer.playerNum = isP1 ? 1 : (isP2 ? 2 : 0);
    if (!isHuman) {
      initAIProfile(racer, slotIdx, aiDifficulty, seed);
    }
    racers.push(racer);
    if (isP1) p1 = racer;
    if (isP2) p2 = racer;
  }

  const p1Frames = decodeInputsRLE(p1InputsRLE, MAX_REPLAY_TICKS);
  const p2Frames = p2On ? decodeInputsRLE(p2InputsRLE, MAX_REPLAY_TICKS) : [];
  const maxInputLen = Math.max(p1Frames.length, p2Frames.length);
  // Allow up to 150 trailing ticks after last human input for explosion animation (1.15s = 69 ticks),
  // except on forfeit where the race ends cleanly at the exact pause tick.
  const tickLimit = Math.min(MAX_REPLAY_TICKS, forfeit ? maxInputLen : maxInputLen + 150);

  const dummyParticles = [];
  const boulders = spawnTrackBoulders(track, seed);
  const checkpointMap = new Map();
  if (Array.isArray(checkpoints)) {
    const maxCps = Math.min(checkpoints.length, 600);
    for (let i = 0; i < maxCps; i++) {
      const entry = checkpoints[i];
      if (!Array.isArray(entry) || entry.length < 2) continue;
      const cpTick = Math.floor(Number(entry[0]) || 0);
      if (cpTick > 0 && Array.isArray(entry[1])) {
        checkpointMap.set(cpTick, entry[1]);
      }
    }
  }
  let raceTime = 0;
  let p1InputCursor = 0;
  let p2InputCursor = 0;
  let completed = false;
  let sorted = racers;

  for (let tick = 0; tick < tickLimit; tick++) {
    raceTime += FIXED_DT;
    dummyParticles.length = 0;

    let leadHuman = p1;
    if (p2On && p2 && !p2.finished && (p1.finished || p2.totalProgress > p1.totalProgress)) {
      leadHuman = p2;
    }

    for (const r of racers) {
      let input;
      if (r.playerNum === 1 && !r.finished) {
        input = p1InputCursor < p1Frames.length ? p1Frames[p1InputCursor++] : makeNeutralInput();
      } else if (r.playerNum === 2 && !r.finished) {
        input = p2InputCursor < p2Frames.length ? p2Frames[p2InputCursor++] : makeNeutralInput();
      } else {
        input = computeAIInput(r, track, racers, leadHuman, FIXED_DT, totalLaps);
      }
      stepRacerPhysics(r, input, track, FIXED_DT, raceTime, dummyParticles, totalLaps);
    }

    if (racers.length > 1) {
      resolveRacerCollisions(racers, dummyParticles);
    }
    resolveBoulderCollisions(racers, boulders, dummyParticles);
    stepBoulders(boulders, track, FIXED_DT, dummyParticles);

    // Bounded checkpoint reconciliation prevents cross-engine float ULP drift from
    // compounding over multi-lap races while preserving tight anti-cheat tolerances.
    const cpStates = checkpointMap.get(tick + 1);
    if (cpStates && cpStates.length === racers.length) {
      for (let i = 0; i < racers.length; i++) {
        const r = racers[i];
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
        let dh = ch - r.heading;
        while (dh > Math.PI) dh -= Math.PI * 2;
        while (dh < -Math.PI) dh += Math.PI * 2;
        const intErr = Math.abs(cint - r.integrity);
        if (posErr <= 2.5 && zErr <= 2.0 && velErr <= 6.0 && Math.abs(dh) <= 0.15 && intErr <= 2.5) {
          r.x = cx;
          r.y = cy;
          r.z = cz;
          r.vx = cvx;
          r.vy = cvy;
          r.vz = cvz;
          r.heading = ch;
          r.speed = cspd;
          r.integrity = cint;
        }
      }
    }

    sorted = [...racers].sort((a, b) => b.totalProgress - a.totalProgress);
    sorted.forEach((r, idx) => { r.rank = idx + 1; });

    const allHumansDone = p2On && p2
      ? (isRacerDone(p1) && isRacerDone(p2))
      : isRacerDone(p1);

    if (allHumansDone) {
      completed = true;
      break;
    }
  }

  if (!completed && forfeit) {
    if (!p1.finished && !p1.exploded) {
      p1.finished = true;
      p1.exploded = true;
      p1.dnfReason = DNF_REASONS.FORFEIT;
      p1.speed = 0;
      p1.vx = 0;
      p1.vy = 0;
    }
    if (p2On && p2 && !p2.finished && !p2.exploded) {
      p2.finished = true;
      p2.exploded = true;
      p2.dnfReason = DNF_REASONS.FORFEIT;
      p2.speed = 0;
      p2.vx = 0;
      p2.vy = 0;
    }
    completed = true;
  }

  if (!completed) {
    return {
      ok: false,
      error: 'Race replay did not reach a verified finish or wreck state.',
    };
  }

  let finalSorted = sorted;
  let finalP1 = p1;
  let finalP2 = p2;
  if (includeAI) {
    finalSorted = extrapolateUnfinishedRacers({
      racers,
      track,
      boulders,
      raceTime,
      totalLaps,
      seed,
    });
    finalP1 = finalSorted.find((r) => r.id === p1.id) || p1;
    finalP2 = p2 ? (finalSorted.find((r) => r.id === p2.id) || p2) : null;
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
    raceTime,
    p1: mapRacerSummary(finalP1),
    p2: finalP2 ? mapRacerSummary(finalP2) : null,
    standings: finalSorted.map(mapRacerSummary),
  };
}
