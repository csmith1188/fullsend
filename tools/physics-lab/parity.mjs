// Prove that a change did not alter driving: run the same races in two checkouts and compare
// every racer's motion on every tick.
//
//   node tools/physics-lab/parity.mjs --base <path to another checkout>

import { REPO_ROOT, labBuilds, loadSim, parseArgs, runAiRace } from './lib.mjs';

const args = parseArgs();
if (!args.base) {
  console.error('Usage: node tools/physics-lab/parity.mjs --base <checkout dir>');
  process.exit(2);
}

const [base, head] = [await loadSim(args.base), await loadSim(REPO_ROOT)];
const cases = [];
for (const mapId of base.trackData.MAPS.map((m) => m.id)) {
  cases.push({ mapId, buildId: 'benchmark_rally_compact', seed: 7 });
}
for (const buildId of ['starter', 'benchmark_street_car', 'benchmark_trail_suv', 'benchmark_lifted_truck']) {
  cases.push({ mapId: 'canyon-rally', buildId, seed: 42 });
  cases.push({ mapId: 'diablo-bypass', buildId, seed: 42 });
}
for (const mapId of ['canyon-rally', 'razor-shortcuts', 'obsidian-basin']) {
  cases.push({ mapId, buildId: 'benchmark_trail_suv', seed: 1337, includeAI: true });
  cases.push({ mapId, buildId: 'benchmark_trail_suv', seed: 1337, includeAI: true, isRain: true });
}

const baseBuilds = labBuilds(base, { reference: true });
const headBuilds = labBuilds(head, { reference: true });
let failed = 0;
for (const { buildId, ...c } of cases) {
  const a = runAiRace(base, { ...c, build: baseBuilds[buildId] });
  const b = runAiRace(head, { ...c, build: headBuilds[buildId] });
  const same = a.digest === b.digest && a.ticks === b.ticks;
  if (!same) failed += 1;
  const label = `${c.mapId} ${buildId} seed ${c.seed}${c.includeAI ? ' +7 AI' : ''}${c.isRain ? ' rain' : ''}`;
  console.log(`${same ? 'SAME' : 'DIFF'}  ${label}  ${a.ticks} ticks  ${a.digest}${same ? '' : ` vs ${b.digest} (${b.ticks} ticks)`}`);
}
console.log(failed ? `\n${failed} of ${cases.length} races differ.` : `\nAll ${cases.length} races are tick-identical.`);
process.exit(failed ? 1 : 0);
