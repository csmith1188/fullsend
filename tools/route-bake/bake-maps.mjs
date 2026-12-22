// Bake the AI route costs of every race map with branches into public/src/track-data.js.
//
//   npm run bake-routes                 bake every map that has branches
//   npm run bake-routes -- canyon-rally  bake only the named maps
//   npm run bake-routes -- --stale      bake only maps whose stored bake is missing or stale
//   npm run bake-routes -- --check      report stale maps and exit 1 if any (writes nothing)
//
// Run after any change to a map's splines, PNG layers or structures, the benchmark templates,
// PHYSICS_REVISION or route-bake.js. See public/src/route-bake.js.

import { MAPS } from '../../public/src/track-data.js';
import { loadServerTrack } from '../../server/track-loader.mjs';
import { bakeTrackRoutes, staleRouteBakes, ROUTE_ARCHETYPES, BUILD } from '../../public/src/route-bake.js';
import { patchRouteBakesInTrackData } from '../map-editor/track-data-writer.mjs';

const args = process.argv.slice(2);
const checkOnly = args.includes('--check');
const staleOnly = args.includes('--stale');
const quiet = args.includes('--quiet');
const ids = args.filter((a) => !a.startsWith('--'));

const unknown = ids.filter((id) => !MAPS.some((m) => m.id === id));
if (unknown.length) {
  console.error(`Unknown map id(s): ${unknown.join(', ')}`);
  process.exit(2);
}

const maps = MAPS.filter((m) => (m.branches || []).length > 0 && (ids.length === 0 || ids.includes(m.id)));
const sum = (rows, c) => rows.reduce((s, r) => s + r[c], 0);
const f1 = (v) => v.toFixed(1).padStart(6);

let staleCount = 0;
for (const mapDef of maps) {
  const track = loadServerTrack(mapDef, false);
  const stale = staleRouteBakes(track);
  if (checkOnly) {
    if (stale.length) {
      staleCount++;
      console.log(`${mapDef.id}: stale branch bake(s) ${stale.join(', ')}`);
    } else if (!quiet) {
      console.log(`${mapDef.id}: ok`);
    }
    continue;
  }
  if (staleOnly && stale.length === 0) {
    if (!quiet) console.log(`${mapDef.id}: up to date`);
    continue;
  }
  const t0 = performance.now();
  const bakes = bakeTrackRoutes(track);
  const res = patchRouteBakesInTrackData(mapDef.id, { bakes });
  console.log(`${mapDef.id}: baked ${bakes.length} branch(es) in ${Math.round(performance.now() - t0)} ms${res.changed ? '' : ' (unchanged)'}`);
  if (quiet) continue;
  bakes.forEach((bake, i) => {
    const br = track.branches[i];
    console.log(`  branch ${i}  danger ${br.danger.toFixed(2)} (main ${track.mainDanger.toFixed(2)})  ${Math.round(br.length)} wu vs main ${Math.round(br.mainSegLength)} wu`);
    for (const a of ROUTE_ARCHETYPES) {
      const b = bake.builds[a.id];
      const m = bake.mainBuilds[a.id];
      console.log(`    ${a.id.padEnd(6)} branch t${f1(sum(b, BUILD.t))} dmg${f1(sum(b, BUILD.dmg))} stall${f1(sum(b, BUILD.stall))} diff ${bake.diff[a.id].toFixed(2)}`
        + `  | main t${f1(sum(m, BUILD.t))} dmg${f1(sum(m, BUILD.dmg))} stall${f1(sum(m, BUILD.stall))} diff ${bake.mainDiff[a.id].toFixed(2)}`);
    }
  });
}

if (checkOnly && staleCount > 0) {
  console.error(`${staleCount} map(s) have stale route bakes: run npm run bake-routes`);
  process.exit(1);
}
