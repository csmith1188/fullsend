// Every shipped build is legal: the shared templates (stock, maximized and minimized per chassis,
// in every quality) and the starter are race-ready, within their chassis weight limit, eligible
// for the class their quality implies, and produce a finite physics spec inside the stat soft caps.
//
//   node tools/test-build-legality.mjs
import assert from 'node:assert/strict';
import { loadSim, labBuilds } from './physics-lab/lib.mjs';
// The same rules Garage Studio applies when a template is edited or saved.
import { buildLegalityProblems } from '../public/src/build-readout.js';
import { createAiBuild } from '../public/src/config.js';
import { CHASSIS_OPTION_SLOTS, PARTS_CATALOG, QUALITIES, checkPartInstall, computeBuildStats, expandShopCatalog, getPartsForSlot, optionSlotCount } from '../public/src/parts-data.js';

const sim = await loadSim();
const { templates } = sim;
const { makeStarterBuild, generateFaceSpaceListing, validateGarageActionOnState } = await import('../server/player-service.mjs');

const builds = labBuilds(sim);
builds.player_starter = makeStarterBuild();
const qualityOf = (id) => id.split('@')[1] || templates.getTemplateById(id)?.quality || 'STANDARD';
let checked = 0;

for (const [id, build] of Object.entries(builds)) {
  const problems = buildLegalityProblems(build, qualityOf(id));
  assert.deepEqual(problems, [], `${id}: ${problems.join('; ')}`);
  checked += 1;
}

// AI opponents are also legal in the classes their template was not written for.
for (const tpl of templates.getTemplatesByGroup('ai')) {
  for (const cls of ['LOW', 'STANDARD', 'HIGH']) {
    assert.deepEqual(buildLegalityProblems(createAiBuild(tpl.id, cls), cls), [], `${tpl.id} in ${cls}`);
  }
}

// Stock teacher builds stay legal at every quality, with no options.
for (const tpl of templates.getTemplatesByRole('stock')) {
  for (const cls of ['LOW', 'STANDARD', 'HIGH']) {
    const build = templates.instantiateTemplateBuild(tpl, cls);
    assert.deepEqual(buildLegalityProblems(build, cls), [], `${tpl.id} in ${cls}`);
    assert.equal((build.parts.options || []).length, 0, `${tpl.id} ${cls} options`);
  }
}

// Option slots by chassis and chassis quality, enforced by the server's garage action.
assert.deepEqual(CHASSIS_OPTION_SLOTS, {
  cars: { LOW: 2, STANDARD: 3, HIGH: 4 },
  compact_2dr: { LOW: 3, STANDARD: 4, HIGH: 5 },
  suv_4dr: { LOW: 3, STANDARD: 4, HIGH: 5 },
  truck: { LOW: 4, STANDARD: 6, HIGH: 8 },
});
const plainOptions = getPartsForSlot('options').filter((p) => !p.capabilities?.trailer && !p.capabilities?.crate);
for (const chassisId of Object.keys(CHASSIS_OPTION_SLOTS)) {
  for (const chassisQuality of Object.keys(QUALITIES)) {
    const slots = optionSlotCount(chassisId, chassisQuality);
    const build = { id: 'b', chassisId, chassisQuality, parts: { options: [] } };
    const state = { builds: [build], activeBuildIdx: 0, inventory: [], garageBays: 5 };
    const tryInstall = (def) => {
      state.inventory = [{ uid: `u_${def.id}`, partId: def.id, quality: 'LOW', broken: false }];
      return validateGarageActionOnState(state, { action: 'install', buildId: 'b', slotKey: 'options', partUid: `u_${def.id}` });
    };
    for (let i = 0; i < slots; i++) {
      assert.equal(tryInstall(plainOptions[i]).ok, true, `${chassisId} ${chassisQuality} option ${i + 1}/${slots}`);
      build.parts.options.push(state.inventory[0]);
    }
    const full = tryInstall(plainOptions[slots]);
    assert.equal(full.ok, false);
    assert.match(full.error, /Option slots full/);
  }
}

// FaceSpace rigs: random chassis quality, and parts the garage would have allowed.
const seenQualities = new Set();
for (let i = 0; i < 3000; i++) {
  const { build, stats } = generateFaceSpaceListing(i);
  seenQualities.add(build.chassisQuality);
  assert.equal(computeBuildStats(build).isOverweight, false, `FaceSpace rig overweight: ${JSON.stringify(build)}`);
  if (i % 2 === 0) assert.equal(stats.isRaceReady, true, 'even listings are complete');
  const replay = { ...build, parts: {} };
  for (const inst of Object.values(build.parts).flat()) {
    const def = PARTS_CATALOG[inst.partId];
    const rules = checkPartInstall(def, replay, inst.quality);
    assert.equal(rules.ok, true, `FaceSpace rig breaks a build rule: ${rules.reason}`);
    if (def.slot === 'options') replay.parts.options = [...(replay.parts.options || []), inst];
    else replay.parts[def.slot] = inst;
  }
}
assert.deepEqual([...seenQualities].sort(), ['HIGH', 'LOW', 'STANDARD']);

// No shop lists a bare chassis.
assert.ok(expandShopCatalog('ALL').every((item) => item.kind !== 'chassis'));

console.log(`${checked} shipped builds are legal.`);
