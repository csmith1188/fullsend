// Rig Lab smoke test: every scenario runs headless on the same code the browser uses, for the
// starter and a couple of templates, finishes, stays finite and produces its readout.
//
//   node tools/rig-lab/smoke.mjs [--verbose]

import assert from 'node:assert/strict';
import { deriveSpec, RIG_PARAMS } from './public/rig-params.mjs';
import { BuildState } from './public/build-state.mjs';
import { SCENARIOS } from './public/scenarios.mjs';
import { runScenario } from './public/sim-runner.mjs';

const verbose = process.argv.includes('--verbose');

const [config, parts, physics, worldStep, trackData, pg, route, readout, templates] = await Promise.all([
  import('../../public/src/config.js'),
  import('../../public/src/parts-data.js'),
  import('../../public/src/physics.js'),
  import('../../public/src/sim/world-step.js'),
  import('../../public/src/track-data.js'),
  import('../../public/src/dev/proving-ground.js'),
  import('../../public/src/sim/route-model.js'),
  import('../../public/src/build-readout.js'),
  import('../../public/src/vehicle-templates.js'),
]);
const mods = { config, parts, physics, worldStep, trackData, pg, route, readout, templates };

let passed = 0;
const check = (name, fn) => {
  fn();
  passed += 1;
  console.log(`  ok  ${name}`);
};

const state = new BuildState(mods);
const tplIds = templates.getAllTemplates().map((t) => t.id);
const builds = [['starter', state.build]];
for (const id of ['ai_teal', 'ai_violet@HIGH']) {
  if (tplIds.includes(id)) {
    state.loadBase(id);
    builds.push([id, state.build]);
  }
}
state.loadBase('starter');

const finiteFrame = (f) => ['u', 'v', 'z', 'g', 'speed', 'integ', 'compF', 'compR'].every((k) => Number.isFinite(f[k]));

for (const [buildId, build] of builds) {
  for (const sc of SCENARIOS) {
    check(`${sc.id} with ${buildId}`, () => {
      const run = runScenario(mods, sc, { build });
      assert.ok(run.frames.length > 10, 'too few frames');
      assert.ok(run.frames.every(finiteFrame), 'non-finite frame');
      assert.ok(run.rows.length > 3, 'no readout rows');
      for (const row of run.rows) {
        if (row.section) continue;
        assert.ok(typeof row.value === 'string' && !/NaN|undefined/.test(row.value), `${row.label}: ${row.value}`);
      }
      if (verbose) {
        for (const row of run.rows) console.log(row.section ? `      -- ${row.section}` : `      ${row.label}: ${row.value}`);
      }
    });
  }
}

check('scenario facts for the starter', () => {
  const run = (id, opts = {}) => runScenario(mods, SCENARIOS.find((s) => s.id === id), { build: builds[0][1], ...opts });
  const launch = run('launch');
  assert.ok(launch.summary.maxSpeed > 100, 'launch never got going');
  const boost = run('boost');
  assert.ok(boost.summary.byCause.boost > 50, 'boost did not drain integrity');
  const crest = run('crest');
  assert.ok(crest.events.launches.length > 0, 'crest at 75 mph did not launch');
  const drop = run('drop', { knob: 60 });
  assert.ok((drop.summary.byCause.landing || 0) > 0, 'a 60 wu drop did no landing damage');
  const wall = run('wall');
  assert.ok((wall.summary.byCause.wall || 0) + (wall.summary.byCause.flank || 0) > 0, 'wall hit did no damage');
  const boulder = run('boulder');
  assert.ok((boulder.summary.byCause.boulder || 0) > 0, 'boulder hit did no damage');
  const drift = run('drift');
  assert.ok((drift.summary.byCause.drift || 0) > 0, 'drift did no wear');
  const grade = run('grade');
  const down = grade.frames.filter((x) => x.u >= grade.course.descStart && x.u < grade.course.descEnd);
  assert.ok(Math.max(...down.map((x) => x.fwd)) * mods.config.SPEED_TO_MPH > 55, 'descents at full throttle did not gain speed from 40 mph');
  assert.ok(grade.frames.some((x) => x.u > grade.course.climbStart + 220), 'never got onto the climbs after the descents');
  const traction = run('traction');
  const launchedOn = new Set(traction.frames.filter((x) => x.throttle === 1).map((x) => x.surface));
  assert.equal(launchedOn.size, 5, `launched on ${[...launchedOn].join(', ')}`);
  const pulls = traction.rows.filter((r) => /wu\/s²/.test(r.value || '') && /^(Pavement|Mud)$/.test(r.label)).map((r) => parseFloat(r.value));
  assert.ok(pulls.length === 2 && pulls[0] > pulls[1], `pavement pull should beat mud: ${pulls}`);
  const winding = run('winding');
  assert.ok(winding.frames[winding.frames.length - 1].u >= winding.course.length, 'did not finish the winding track');
  assert.ok(winding.frames.every((x) => x.surface === 'DIRT_TRACK'), 'left the winding road');
  assert.ok(winding.frames.some((x) => x.drift), 'never drifted on the winding track');
  assert.ok(winding.ghost && !winding.ghost.frames.some((x) => x.drift), 'the grip-only ghost drifted');
  for (const id of ['handling-pavement', 'handling-dirt', 'handling-mud']) {
    const h = run(id);
    const R = h.course.circle.R;
    const onLine = h.frames.filter((x) => x.t < 2).every((x) => Math.abs(Math.hypot(x.u - h.course.circle.u, x.v - h.course.circle.v) - R) < 8);
    assert.ok(onLine, `${id}: the driver could not hold the ${R} wu circle at the entry speed`);
  }
});

check('climb scenarios: every surface, standing start and run-up, rollback', () => {
  const sc = (id) => SCENARIOS.find((s) => s.id === id);
  const climb = (build, surface, grade, opts = {}) => {
    const run = runScenario(mods, sc('climb'), { build, knob: grade, choice: { surface, pitch: String(opts.pitch ?? 500) }, entryMph: opts.entry ?? 0 });
    assert.ok(run.frames.every(finiteFrame), 'non-finite frame');
    let far = -Infinity;
    let back = 0;
    for (const f of run.frames) { far = Math.max(far, f.u); back = Math.max(back, far - f.u); }
    return { up: far >= run.course.top, back };
  };
  const starter = builds[0][1];
  const truck = (quality) => templates.instantiateTemplateBuild(templates.getAllTemplates().find((t) => t.id === 'ai_teal'), quality);
  for (const surface of ['PAVEMENT', 'DIRT_TRACK', 'DIRT', 'ROCKS', 'MUD']) {
    const run = runScenario(mods, sc('grade'), { build: starter, choice: { surface } });
    assert.ok(run.frames.some((f) => f.surface === surface), `grade did not run on ${surface}`);
  }
  // Quality decides how steep the same lifted truck pulls from rest.
  assert.ok(!climb(truck('LOW'), 'DIRT', 0.35).up, 'a LOW lifted truck should need a run-up on 35% dirt');
  assert.ok(climb(truck('STANDARD'), 'DIRT', 0.35).up, 'the STANDARD lifted truck should pull up 35% dirt from rest');
  assert.ok(climb(truck('HIGH'), 'DIRT', 0.4).up, 'the HIGH lifted truck should pull up 40% dirt from rest');
  const stall = climb(starter, 'DIRT', 0.6);
  assert.ok(!stall.up && stall.back > 20, `a 2WD starter should stall and roll back on 60% dirt: ${JSON.stringify(stall)}`);
  assert.ok(climb(starter, 'DIRT', 0.4, { entry: 50, pitch: 60 }).up, 'a run-up should carry a short pitch');
  assert.ok(!climb(starter, 'DIRT', 0.5, { entry: 50 }).up, 'a run-up should not carry a long steep pitch');
});

check('overrides reach the spec and the sim', () => {
  const build = builds[0][1];
  const base = deriveSpec(mods, build, null).spec;
  const over = { power: base.P * 1.5, lift: 1.2, mass: 0.8, torque: base.T * 1.3, frontBrake: 1.3 };
  const { spec } = deriveSpec(mods, build, over);
  assert.ok(Math.abs(spec.P - over.power) < 1e-6 * over.power, `P ${spec.P} vs ${over.power}`);
  assert.ok(Math.abs(spec.T - over.torque) < 1e-6 * over.torque, `T ${spec.T} vs ${over.torque}`);
  assert.ok(Math.abs(spec.mass - 0.8) < 1e-9, `mass ${spec.mass}`);
  assert.equal(spec.liftFactor, 1.2);
  assert.equal(spec.frontBrakeFactor, 1.3);
  assert.ok(spec.topSpeed > base.topSpeed, 'more power and less mass should raise rated speed');
  for (const p of RIG_PARAMS) {
    const v = p.read(spec, { handlingNorm: 0.5 });
    assert.ok(Number.isFinite(v), `${p.key} read ${v}`);
  }
  const sc = SCENARIOS.find((s) => s.id === 'launch');
  const a = runScenario(mods, sc, { build });
  const b = runScenario(mods, sc, { build, overrides: { power: base.P * 1.6 } });
  assert.ok(b.summary.maxSpeed > a.summary.maxSpeed, 'more power did not go faster');
});

check('catalogue clicks: install, second click restores, right click empties', () => {
  const s = new BuildState(mods);
  const before = s.build.parts.engine.partId;
  const other = parts.getPartsForSlot('engine').find((p) => p.id !== before);
  s.click(other.id);
  assert.equal(s.build.parts.engine.partId, other.id);
  s.click(other.id);
  assert.equal(s.build.parts.engine.partId, before);
  s.remove(before);
  assert.equal(s.build.parts.engine, undefined);
  assert.ok(s.derived.problems.length > 0, 'missing engine should be flagged');
  const opt = parts.getPartsForSlot('options').find((p) => !p.capabilities?.crate && !p.capabilities?.trailer);
  s.click(opt.id);
  assert.ok(s.isInstalled(opt.id));
  const prev = s.previewClick(opt.id);
  assert.equal(prev.plan.action, 'remove');
  s.click(opt.id);
  assert.ok(!s.isInstalled(opt.id));
});

check('previous parts: marked, compared, forgotten by right click', () => {
  const s = new BuildState(mods);
  assert.ok(!s.hasPrevious());
  const before = s.build.parts.engine.partId;
  const other = parts.getPartsForSlot('engine').find((p) => p.id !== before);
  s.click(other.id);
  assert.ok(s.hasPrevious());
  assert.ok(s.isPrevious(before));
  const prevBuild = s.previousBuild();
  assert.equal(prevBuild.parts.engine.partId, before);
  assert.equal(s.build.parts.engine.partId, other.id, 'the main build keeps the new part');
  s.click(other.id);
  assert.ok(!s.hasPrevious(), 'second click puts it back and empties the memory');
  s.click(other.id);
  s.remove(other.id);
  assert.ok(!s.hasPrevious(), 'right click forgets the slot');
  const opt = parts.getPartsForSlot('options').find((p) => !p.capabilities?.crate && !p.capabilities?.trailer);
  s.loadBase('starter');
  s.click(opt.id);
  assert.ok(s.hasPrevious());
  assert.ok(!s.previousBuild().parts.options.some((o) => o.partId === opt.id), 'a new option is off in the comparison');
});

console.log(`\n${passed} checks passed`);
