// Teacher debug-console bots: template lookup and a live spawn on a race map.
//
//   node tools/test-dev-bots.mjs

import assert from 'node:assert/strict';
import { loadServerTrack } from '../server/track-loader.mjs';
import { createWorldSimulation } from '../public/src/world-drive.js';
import { instantiateTemplateBuild } from '../public/src/vehicle-templates.js';
import { stepWorld } from '../public/src/sim/world-step.js';
import { computeAIInput } from '../public/src/ai.js';
import {
  listStandardDebugBotTemplates,
  pickRandomStandardTemplate,
  resolveDebugBotTemplate,
  spawnDebugBot,
} from '../public/src/dev-bots.js';

let passed = 0;
const check = (name, fn) => {
  fn();
  passed += 1;
  console.log(`  ok  ${name}`);
};

check('STANDARD templates include the AI field and premade STANDARD builds', () => {
  const ids = listStandardDebugBotTemplates().map((t) => t.id);
  assert.ok(ids.includes('ai_crimson'));
  assert.ok(ids.includes('premade_suv_4dr_standard') || ids.some((id) => id.startsWith('premade_') && id.endsWith('_standard')));
  assert.ok(ids.every((id) => {
    const tpl = resolveDebugBotTemplate(id);
    return tpl && String(tpl.quality || 'STANDARD').toUpperCase() === 'STANDARD';
  }));
});

check('resolve by id, prefix, and display name', () => {
  assert.equal(resolveDebugBotTemplate('ai_gold').id, 'ai_gold');
  assert.equal(resolveDebugBotTemplate('crimson').id, 'ai_crimson');
  assert.equal(resolveDebugBotTemplate('CANYON RUNNER').id, 'ai_crimson');
  assert.equal(resolveDebugBotTemplate('no_such_template'), null);
});

check('a missing query picks a STANDARD template', () => {
  const tpl = pickRandomStandardTemplate(() => 0);
  assert.ok(tpl);
  assert.equal(String(tpl.quality || 'STANDARD').toUpperCase(), 'STANDARD');
});

const track = loadServerTrack('canyon-rally', false);
const starter = instantiateTemplateBuild(resolveDebugBotTemplate('premade_suv_4dr_standard'));

check('spawn a random STANDARD bot and a named template onto Cedar Valley-style traffic', () => {
  const sim = createWorldSimulation({
    track,
    p1Build: starter,
    seed: 11,
  });
  assert.ok(sim.ok, sim.error);
  const before = sim.racers.length;
  const randomTpl = pickRandomStandardTemplate(() => 0.3);
  const a = spawnDebugBot({
    track,
    racers: sim.racers,
    player: sim.p1,
    template: randomTpl,
    seed: 11,
    startedRace: true,
  });
  sim.racers.push(a);
  const named = resolveDebugBotTemplate('benchmark_street_car');
  const b = spawnDebugBot({
    track,
    racers: sim.racers,
    player: sim.p1,
    template: named,
    seed: 11,
    startedRace: true,
  });
  sim.racers.push(b);
  assert.equal(sim.racers.length, before + 2);
  assert.equal(a.isHuman, false);
  assert.ok(a.ai);
  assert.equal(b.templateId, 'benchmark_street_car');
  assert.notEqual(a.vehicleId, b.vehicleId);
  const ax = a.x;
  const ay = a.y;
  const bx = b.x;
  const by = b.y;
  for (let i = 0; i < 90; i++) {
    stepWorld({ racers: sim.racers, track, boulders: sim.boulders }, (r) => {
      if (r.isHuman) return { throttle: 0, brake: 0, steer: 0 };
      return computeAIInput(r, track, sim.racers, sim.p1, 1 / 60, Infinity, sim.boulders);
    }, { dt: 1 / 60, countLaps: false });
  }
  const moved = Math.hypot(a.x - ax, a.y - ay) + Math.hypot(b.x - bx, b.y - by);
  assert.ok(moved > 1, `spawned bots should start driving (moved ${moved.toFixed(2)})`);
});

console.log(`dev bots: ${passed} checks passed`);
