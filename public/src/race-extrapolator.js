// Isomorphic headless race finish extrapolator.
// When a tournament round ends while some racers (AI or lagging players) have not yet
// crossed the finish line, clones their current state and simulates them forward with
// the shared 60 Hz physics + AI modules until all remaining racers finish or wreck.

import {
  stepRacerPhysics,
  resolveRacerCollisions,
  resolveBoulderCollisions,
  stepBoulders,
} from './physics.js';
import { cloneBuildForRace } from './parts-data.js';
import { initAIProfile, computeAIInput } from './ai.js';

const DEFAULT_DT = 1 / 60;
const DEFAULT_MAX_SIM_SEC = 180;

function deepClonePlain(val) {
  if (val == null || typeof val !== 'object') return val;
  if (Array.isArray(val)) return val.map((item) => deepClonePlain(item));
  const out = {};
  for (const key of Object.keys(val)) {
    out[key] = deepClonePlain(val[key]);
  }
  return out;
}

function cloneRacerForSim(r, slotIdx, seed) {
  const copy = {
    ...r,
    color: Array.isArray(r.color) ? [...r.color] : r.color,
    spec: r.spec ? deepClonePlain(r.spec) : r.spec,
    baseSpec: r.baseSpec ? deepClonePlain(r.baseSpec) : r.baseSpec,
    liveBuild: r.liveBuild ? cloneBuildForRace(r.liveBuild) : r.liveBuild,
    brokenPartUids: Array.isArray(r.brokenPartUids) ? [...r.brokenPartUids] : [],
    brokenPartLabels: Array.isArray(r.brokenPartLabels) ? [...r.brokenPartLabels] : [],
    brokenEvents: Array.isArray(r.brokenEvents) ? r.brokenEvents.map((e) => ({ ...e })) : [],
    ai: r.ai
      ? {
          ...r.ai,
          branchDecisions: r.ai.branchDecisions ? { ...r.ai.branchDecisions } : {},
        }
      : null,
    extrapolated: false,
  };
  if (!copy.finished && !copy.exploded) {
    copy.extrapolated = true;
    copy.transmission = 'AUTO';
    if (!copy.ai) {
      initAIProfile(copy, slotIdx, 1.0, seed);
    }
  }
  return copy;
}

export function compareRaceResults(a, b) {
  const aDone = Boolean(a.finished && !a.exploded);
  const bDone = Boolean(b.finished && !b.exploded);
  if (aDone && bDone) {
    const dt = (a.finishTime || 0) - (b.finishTime || 0);
    if (dt !== 0) return dt;
  }
  if (aDone !== bDone) return aDone ? -1 : 1;
  if (Boolean(a.exploded) !== Boolean(b.exploded)) {
    return a.exploded ? 1 : -1;
  }
  const progDiff = (b.totalProgress || 0) - (a.totalProgress || 0);
  if (progDiff !== 0) return progDiff;
  return String(a.id || '').localeCompare(String(b.id || ''));
}

/**
 * Extrapolate final placements and finish times for all unfinished, non-exploded racers
 * without mutating the live racer or boulder arrays.
 *
 * @returns {Array} Sorted array of cloned racer states with updated `rank`, `finished`,
 *                  `finishTime`, `exploded`, `dnfReason`, and `extrapolated` flags.
 */
export function extrapolateUnfinishedRacers({
  racers = [],
  track,
  boulders = [],
  raceTime = 0,
  totalLaps = 3,
  dt = DEFAULT_DT,
  maxSimSec = DEFAULT_MAX_SIM_SEC,
  seed = 1,
}) {
  const simRacers = racers.map((r, idx) => cloneRacerForSim(r, idx, seed));

  if (!track || simRacers.length === 0) {
    simRacers.sort(compareRaceResults);
    simRacers.forEach((r, idx) => { r.rank = idx + 1; });
    return simRacers;
  }

  let hasUnfinished = simRacers.some((r) => !r.finished && !r.exploded);
  if (!hasUnfinished) {
    simRacers.sort(compareRaceResults);
    simRacers.forEach((r, idx) => { r.rank = idx + 1; });
    return simRacers;
  }

  const simBoulders = Array.isArray(boulders) ? boulders.map((b) => ({ ...b })) : [];
  const dummyParticles = [];
  const maxTicks = Math.max(1, Math.round(maxSimSec / dt));
  let simTime = raceTime;

  for (let tick = 0; tick < maxTicks; tick++) {
    simTime += dt;
    dummyParticles.length = 0;

    const activeRacers = [];
    for (let i = 0; i < simRacers.length; i++) {
      const r = simRacers[i];
      if (!r.finished && !r.exploded) {
        activeRacers.push(r);
      }
    }

    if (activeRacers.length === 0) break;

    const leadRef = activeRacers[0];
    for (let i = 0; i < activeRacers.length; i++) {
      const r = activeRacers[i];
      const input = computeAIInput(r, track, activeRacers, leadRef, dt, totalLaps, simBoulders);
      stepRacerPhysics(r, input, track, dt, simTime, dummyParticles, totalLaps);
    }

    if (activeRacers.length > 1) {
      resolveRacerCollisions(activeRacers, dummyParticles);
    }
    if (simBoulders.length > 0) {
      resolveBoulderCollisions(activeRacers, simBoulders, dummyParticles);
      stepBoulders(simBoulders, track, dt, dummyParticles);
    }
  }

  simRacers.sort(compareRaceResults);
  simRacers.forEach((r, idx) => { r.rank = idx + 1; });
  return simRacers;
}
