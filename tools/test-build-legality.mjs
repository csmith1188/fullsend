// Every shipped build is legal: the shared templates (AI opponents, premades, benchmarks) and the
// starter are race-ready, within their chassis weight limit, eligible for the class their quality
// implies, and produce a finite physics spec inside the stat soft caps.
//
//   node tools/test-build-legality.mjs
import assert from 'node:assert/strict';
import { loadSim, labBuilds } from './physics-lab/lib.mjs';

const sim = await loadSim();
const { parts, config, templates } = sim;
const C = await import('../public/src/sim/constants.js');
const { makeStarterBuild } = await import('../server/player-service.mjs');

const builds = labBuilds(sim);
builds.player_starter = makeStarterBuild();
const qualityOf = Object.fromEntries(templates.getAllTemplates().map((t) => [t.id, t.quality || 'STANDARD']));
let checked = 0;

for (const [id, build] of Object.entries(builds)) {
  assert.ok(parts.CHASSIS_CATALOG[build.chassisId], `${id}: unknown chassis ${build.chassisId}`);
  const st = parts.computeBuildStats(build);
  assert.ok(st.isRaceReady, `${id}: not race-ready (missing ${st.missingRequired.join(', ')})`);
  assert.ok(!st.isOverweight, `${id}: overweight ${st.totalWeight} / ${st.maxWeight} lb`);
  const classId = qualityOf[id] || 'STANDARD';
  const elig = parts.checkBuildClassEligibility(build, classId);
  assert.ok(elig.eligible, `${id}: has ${elig.violatingCount} part(s) above class ${classId}`);
  for (const inst of parts.getAllInstalledParts(build)) {
    const def = parts.PARTS_CATALOG[inst.partId];
    assert.ok(def, `${id}: unknown part ${inst.partId}`);
    const req = parts.checkPartRequirements(def, build, inst.quality);
    assert.ok(!req || req.ok !== false, `${id}: ${inst.partId} requirements not met`);
  }
  for (const k of ['handlingNorm', 'liftNorm', 'powerNorm', 'torqueNorm']) {
    assert.ok(st[k] > C.STAT_SOFT_FLOOR && st[k] < C.STAT_SOFT_CEILING, `${id}: ${k} ${st[k]} outside the soft caps`);
  }
  const spec = config.applyBuildToSpec(config.VEHICLES[0], st);
  for (const k of ['P', 'T', 'Thigh', 'mass', 'cda', 'topSpeed', 'accel', 'handling', 'handlingFactor', 'liftFactor']) {
    assert.ok(Number.isFinite(spec[k]) && spec[k] > 0, `${id}: spec.${k} = ${spec[k]}`);
  }
  assert.ok(spec.liftFactor < C.LIFT_FACTOR_MAX, `${id}: liftFactor ${spec.liftFactor} at the sanity bound`);
  checked += 1;
}

console.log(`${checked} shipped builds are legal.`);
