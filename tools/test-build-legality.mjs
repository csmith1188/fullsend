// Every shipped build is legal: the shared templates (AI opponents, premades, benchmarks) and the
// starter are race-ready, within their chassis weight limit, eligible for the class their quality
// implies, and produce a finite physics spec inside the stat soft caps.
//
//   node tools/test-build-legality.mjs
import assert from 'node:assert/strict';
import { loadSim, labBuilds } from './physics-lab/lib.mjs';
// The same rules Garage Studio applies when a template is edited or saved.
import { buildLegalityProblems } from '../public/src/build-readout.js';

const sim = await loadSim();
const { templates } = sim;
const { makeStarterBuild } = await import('../server/player-service.mjs');

const builds = labBuilds(sim);
builds.player_starter = makeStarterBuild();
const qualityOf = Object.fromEntries(templates.getAllTemplates().map((t) => [t.id, t.quality || 'STANDARD']));
let checked = 0;

for (const [id, build] of Object.entries(builds)) {
  const problems = buildLegalityProblems(build, qualityOf[id] || 'STANDARD');
  assert.deepEqual(problems, [], `${id}: ${problems.join('; ')}`);
  checked += 1;
}

console.log(`${checked} shipped builds are legal.`);
