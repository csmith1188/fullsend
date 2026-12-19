// Proving Ground runner.
//
//   node tools/physics-lab/run.mjs --all                       every scenario x reference builds + full lap
//   node tools/physics-lab/run.mjs --sector P05 --build benchmark_trail_suv
//   node tools/physics-lab/run.mjs --all --out tools/physics-lab/baselines/pg-v1.legacy.json --label legacy
//   options: --builds starter,benchmark_street_car  --builds all  --seed 7  --no-lap  --lap-only  --csv file
//
// Scenario runs are deterministic for a given checkout and map version.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT, labBuilds, loadSim, parseArgs } from './lib.mjs';
import { loadProvingGround, loadProvingGroundTrack, runLap, runScriptedLap, runSector } from './proving-ground.mjs';
import { REFERENCE_BUILDS } from './targets.mjs';

const args = parseArgs();
const sim = await loadSim(args.src ? path.resolve(args.src) : REPO_ROOT);
sim.labBuilds = labBuilds(sim);
const pg = await loadProvingGround();
const seed = Number(args.seed) || 1;

const buildIds = args.builds === 'all'
  ? Object.keys(sim.labBuilds)
  : (args.builds || args.build ? String(args.builds || args.build).split(',') : ['starter', ...REFERENCE_BUILDS]);
for (const id of buildIds) if (!sim.labBuilds[id]) throw new Error(`Unknown build ${id}. Known: ${Object.keys(sim.labBuilds).join(', ')}`);

let sectors = pg.sectors.SECTORS;
if (args.sector) {
  const want = String(args.sector).toUpperCase().split(',');
  sectors = sectors.filter((s) => want.some((w) => s.id.toUpperCase() === w || s.fixture === w || s.id.toUpperCase().startsWith(`${w}.`)));
  if (!sectors.length) throw new Error(`No scenario matches ${args.sector}`);
}
if (args['lap-only']) sectors = [];

/** Commit of the simulation source and whether its physics files had local edits. */
function gitState(root) {
  try {
    const git = (...a) => execFileSync('git', ['-C', root, ...a], { encoding: 'utf8' });
    const dirty = git('status', '--porcelain', '--', 'public/src').split(/\r?\n/).filter(Boolean).map((l) => l.slice(3));
    return { commit: git('rev-parse', '--short', 'HEAD').trim(), dirtySimFiles: dirty };
  } catch {
    return null;
  }
}

const track = await loadProvingGroundTrack(sim, pg, false);
const out = {
  label: args.label || 'run',
  map: { id: pg.mapDef.id, version: pg.mapDef.version, pngDigest: pg.sectors.MAP_DIGEST, digest: sim.raceSim.computeTrackBufferDigest(track).combined },
  code: gitState(sim.root),
  manifestVersion: pg.sectors.MANIFEST_VERSION,
  protocol: sim.raceSim.SIM_PROTOCOL_VERSION,
  seed,
  builds: buildIds,
  sectors: {},
  lap: {},
  lapAI: {},
};

const t0 = Date.now();
for (const sector of sectors) {
  out.sectors[sector.id] = {};
  for (const id of buildIds) out.sectors[sector.id][id] = await runSector(sim, pg, sector, structuredClone(sim.labBuilds[id]), { seed });
}
if (!args['no-lap'] && !args.sector) {
  for (const id of buildIds) out.lap[id] = await runScriptedLap(sim, pg, structuredClone(sim.labBuilds[id]), { seed });
  for (const id of buildIds) out.lapAI[id] = await runLap(sim, pg, structuredClone(sim.labBuilds[id]), { seed: 7 });
}

// Console table: one row per scenario, one column per build.
const short = (id) => id.replace('benchmark_', '').replace('premade_', '').slice(0, 13);
const cell = (r) => {
  if (!r) return '';
  const dmg = r.integrityLost ? ` -${r.integrityLost.toFixed(0)}` : '';
  const tag = r.end === 'gate' || r.end === 'stopped' || r.end === 'time' ? '' : ` ${r.end}${r.dnf ? `:${r.dnf}` : ''}`;
  const main = r.stopDistance != null ? `${r.stopDistance.toFixed(0)}wu` : `${r.time.toFixed(1)}s`;
  return `${main}${dmg}${tag}`;
};
const cols = buildIds.map(short);
console.log(`${'scenario'.padEnd(24)} ${cols.map((c) => c.padStart(22)).join('')}`);
for (const [sid, row] of Object.entries(out.sectors)) {
  console.log(`${sid.padEnd(24)} ${buildIds.map((b) => cell(row[b]).padStart(22)).join('')}`);
}
const lapCell = (l) => (l.finished ? `${l.time.toFixed(1)}s -${l.integrityLost.toFixed(0)}` : `${l.dnf}@${l.progressLaps}`).padStart(22);
if (Object.keys(out.lap).length) {
  console.log(`${'LAP (scripted)'.padEnd(24)} ${buildIds.map((b) => lapCell(out.lap[b])).join('')}`);
  console.log(`${'LAP (race AI)'.padEnd(24)} ${buildIds.map((b) => lapCell(out.lapAI[b])).join('')}`);
}
console.error(`${sectors.length} scenarios x ${buildIds.length} builds in ${((Date.now() - t0) / 1000).toFixed(1)} s`);

if (args.out) {
  fs.writeFileSync(path.resolve(args.out), `${JSON.stringify(out, null, 1)}\n`);
  console.error(`Wrote ${args.out}`);
}
if (args.csv) {
  const rows = [['scenario', 'build', 'end', 'time', 'distance', 'topMph', 'minMph', 'exitMph', 'integrityLost', 'brokenParts', 'airTime', 'jumps', 'maxLandingVz', 'maxLateralError', 'headingChange', 'zeroTo60', 'stopDistance', 'stalled', 'rollback', 'dnf']];
  for (const [sid, row] of Object.entries(out.sectors)) for (const [b, r] of Object.entries(row)) {
    rows.push([sid, b, r.end, r.time, r.distance, r.topMph, r.minMph, r.exitMph, r.integrityLost, r.brokenParts, r.airTime, r.jumps, r.maxLandingVz, r.maxLateralError, r.headingChange, r.zeroTo60, r.stopDistance, r.stalled, r.rollback, r.dnf]);
  }
  fs.writeFileSync(path.resolve(args.csv), `${rows.map((r) => r.join(',')).join('\n')}\n`);
}
