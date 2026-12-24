// Planner cost without machine noise: drive one AI time trial, record every line-planner call it
// made, then replay those calls several times (warm caches) and report the best time per plan.
//
//   node tools/ai-lab/plan-bench.mjs [mapId] [templateId]
//
// Compare before/after a planner change on the same map and build; the race itself is the same
// workload only while the plans it makes are the same, so read big changes with that in mind.

import { loadServerTrack } from '../../server/track-loader.mjs';
import { buildRaceDescriptor, createRaceSimulation, stepRaceSimulation, normalizeRaceInput } from '../../public/src/race-sim.js';
import { initAIProfile, computeAIInput } from '../../public/src/ai.js';
import { planLine, PLAN_STEP } from '../../public/src/ai/line-planner.js';
import { estimateBrakingDecel } from '../../public/src/physics.js';
import { getTemplateById, instantiateTemplateBuild } from '../../public/src/vehicle-templates.js';
import { withManualShifts } from '../physics-lab/lib.mjs';

const mapId = process.argv[2] || 'shortcut-circuit';
const id = process.argv[3] || 'benchmark_street_car';
const track = loadServerTrack(mapId, false);
const build = instantiateTemplateBuild(getTemplateById(id));
const state = createRaceSimulation(buildRaceDescriptor({ mode: 'TIME_TRIAL', mapId, includeAI: false, seed: 1, p1Build: build }), track);
initAIProfile(state.p1, 0, 1, 1);

const calls = [];
let lastS0 = null;
let raceMs = 0;
while (state.tick < 60 * 300 && !state.p1.finished) {
  const r = state.p1;
  const before = { x: r.x, y: r.y, z: r.z, heading: r.heading, vx: r.vx, vy: r.vy, speed: r.speed, surface: r.surface, integrity: r.integrity, spec: r.spec };
  const prev = r.ai.planLat.length
    ? { chain: { guide: r.ai.planGuide, s0: r.ai.planS0, dir: r.ai.planDir, enter: r.ai.planEnter }, step: PLAN_STEP, lat: r.ai.planLat.slice() }
    : null;
  const t0 = performance.now();
  const input = computeAIInput(r, track, state.racers, r, 1 / 60, state.totalLaps, state.boulders);
  raceMs += performance.now() - t0;
  if (r.ai.planS0 !== lastS0) {
    lastS0 = r.ai.planS0;
    const aBrake = Math.max(20, 0.9 * estimateBrakingDecel(r.spec, before.speed, { surface: before.surface, handlingFactor: r.spec.handlingFactor ?? 1 }));
    calls.push({
      racer: before,
      opts: {
        chain: { guide: r.ai.planGuide, s0: r.ai.planS0, dir: r.ai.planDir, enter: r.ai.planEnter },
        horizon: (1.3 * before.speed * before.speed) / (2 * aBrake) + 90,
        wearSec: 0.04, racers: [], boulders: state.boulders, prev,
      },
    });
  }
  stepRaceSimulation(state, { p1Input: normalizeRaceInput(withManualShifts(r, input)), isRacing: true, particles: [] });
}
let best = Infinity;
for (let rep = 0; rep < 5; rep++) {
  const t0 = performance.now();
  for (const c of calls) planLine(c.racer, track, c.opts);
  best = Math.min(best, performance.now() - t0);
}
console.log(`${mapId} ${id}: ${state.tick} ticks, ${calls.length} plans; race AI ${(raceMs / state.tick * 1000).toFixed(0)} us/tick (cold, this machine's load included); replay best ${(best / calls.length * 1000).toFixed(0)} us/plan (warm)`);
