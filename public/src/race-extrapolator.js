// Isomorphic headless race finish extrapolator.
// When a tournament round ends while some racers (AI or lagging players) have not yet
// crossed the finish line, clones their current state and simulates them forward with
// the shared 60 Hz physics + AI modules until all remaining racers finish or wreck.

import { stepWorld } from './sim/world-step.js';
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
    pitRepairedUids: Array.isArray(r.pitRepairedUids) ? [...r.pitRepairedUids] : [],
    brokenPartLabels: Array.isArray(r.brokenPartLabels) ? [...r.brokenPartLabels] : [],
    brokenEvents: Array.isArray(r.brokenEvents) ? r.brokenEvents.map((e) => ({ ...e })) : [],
    ai: r.ai
      ? {
          ...r.ai,
          branchDecisions: r.ai.branchDecisions ? { ...r.ai.branchDecisions } : {},
          branchDecisionIntegrity: r.ai.branchDecisionIntegrity ? { ...r.ai.branchDecisionIntegrity } : {},
          ramCooldowns: r.ai.ramCooldowns ? { ...r.ai.ramCooldowns } : {},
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
export function extrapolateUnfinishedRacers(args) {
  const steps = extrapolationSteps(args);
  let res = steps.next();
  while (!res.done) res = steps.next();
  return res.value;
}

/**
 * The same extrapolation as a generator that yields after every simulated tick, so a server
 * can spread it over many event-loop turns. Early forfeits leave minutes of racing to simulate.
 * The input racers and boulders are cloned on the first step.
 */
export function* extrapolationSteps({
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
    stepWorld(
      { racers: activeRacers, track, boulders: simBoulders, raceTime: simTime, totalLaps },
      (r) => computeAIInput(r, track, activeRacers, leadRef, dt, totalLaps, simBoulders),
      { dt, particles: dummyParticles },
    );
    yield;
  }

  simRacers.sort(compareRaceResults);
  simRacers.forEach((r, idx) => { r.rank = idx + 1; });
  return simRacers;
}
