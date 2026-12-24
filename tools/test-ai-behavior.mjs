// AI behaviour suite: deterministic checks of how bots drive, on real maps and the shared simulation.
//
//   node tools/test-ai-behavior.mjs
//
// Phase 0: the decision trace (public/src/ai/trace.js) is read-only. A race stepped with an
// observer installed ends every tick in the same simulation hash as the same race without one, and
// the trace really reports route, line and controls decisions.

import assert from 'node:assert/strict';
import { loadServerTrack } from '../server/track-loader.mjs';
import { buildRaceDescriptor, createRaceSimulation, stepRaceSimulation, normalizeRaceInput, hashSimulationState } from '../public/src/race-sim.js';
import { initAIProfile, computeAIInput } from '../public/src/ai.js';
import { setAIDecisionObserver, setAITraceTick } from '../public/src/ai/trace.js';
import { getTemplateById, instantiateTemplateBuild } from '../public/src/vehicle-templates.js';

const DT = 1 / 60;
let passed = 0;
const check = (name, fn) => {
  fn();
  passed += 1;
  console.log(`  ok  ${name}`);
};

/** A tournament race with AI opponents and the AI also driving P1 through the human input path. */
function raceHashes({ mapId, seed, ticks, observer = null }) {
  const track = loadServerTrack(mapId, false);
  const build = instantiateTemplateBuild(getTemplateById('benchmark_street_car'));
  const descriptor = buildRaceDescriptor({ mode: 'TOURNAMENT', mapId, includeAI: true, seed, p1Build: build });
  const state = createRaceSimulation(descriptor, track);
  assert.ok(state.ok, state.error);
  initAIProfile(state.p1, 0, 1.0, seed);
  const hashes = [];
  setAIDecisionObserver(observer);
  try {
    for (let k = 0; k < ticks; k++) {
      setAITraceTick(state.tick + 1);
      const p1 = state.p1;
      const p1Input = p1.finished ? null : normalizeRaceInput(computeAIInput(p1, track, state.racers, p1, DT, state.totalLaps, state.boulders));
      stepRaceSimulation(state, { p1Input, isRacing: true, particles: [] });
      hashes.push(hashSimulationState(state));
    }
  } finally {
    setAIDecisionObserver(null);
  }
  return hashes;
}

check('the decision trace is read-only: traced and untraced races hash the same every tick', () => {
  const ticks = 60 * 50;
  const plain = raceHashes({ mapId: 'velocity-flats', seed: 11, ticks });
  const kinds = {};
  const racersSeen = new Set();
  const traced = raceHashes({
    mapId: 'velocity-flats',
    seed: 11,
    ticks,
    observer: (racer, kind, data) => {
      kinds[kind] = (kinds[kind] || 0) + 1;
      racersSeen.add(racer.id);
      // A careless observer must not be able to reach back into the AI through the event.
      assert.equal(typeof data, 'object');
    },
  });
  const first = plain.findIndex((h, i) => h !== traced[i]);
  assert.equal(first, -1, `hash differs from tick ${first + 1}`);
  assert.ok(kinds.controls > 0 && kinds.line > 0, `trace saw controls/line events: ${JSON.stringify(kinds)}`);
  assert.ok(kinds.route > 0, `trace saw route decisions at the Velocity Flats fork: ${JSON.stringify(kinds)}`);
  assert.ok(racersSeen.size >= 2, 'every AI racer reports, not only P1');
});

console.log(`\nai behaviour: ${passed} checks passed`);
