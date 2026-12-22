import { BuildState } from './public/build-state.mjs';
import { SCENARIOS } from './public/scenarios.mjs';
import { runScenario } from './public/sim-runner.mjs';
import { deriveSpec } from './public/rig-params.mjs';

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
const state = new BuildState(mods);
for (const base of ['starter', 'benchmark_lifted_truck']) {
  try { state.loadBase(base); } catch { continue; }
  const spec = deriveSpec(mods, state.build, {}).spec;
  const cap = physics.bottomOutCapacity(spec.lift ?? 0.5);
  const variants = [];
  for (const sc of SCENARIOS) variants.push([sc, {}]);
  const by = (id) => SCENARIOS.find((s) => s.id === id);
  variants.push([by('rough'), { knob: 6 }], [by('rough'), { knob: 6, entryMph: 60 }], [by('moguls'), { knob: 8, entryMph: 60 }], [by('crest'), { knob: 20 }]);
  for (const [sc, opts] of variants) {
    const run = runScenario(mods, sc, { build: state.build, ...opts });
    let max = 0; const causes = {};
    for (const f of run.frames) {
      max = Math.max(max, f.compF / cap, f.compR / cap);
      for (const h of f.hits || []) causes[h.cause] = (causes[h.cause] || 0) + 1;
    }
    if (Object.keys(opts).length || max > 0.3) console.log(base, sc.id, JSON.stringify(opts), max.toFixed(2), JSON.stringify(causes));
  }
}
