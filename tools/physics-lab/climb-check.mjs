// Climb from rest: can a car that stops on the mandatory route get going again?
//
//   node tools/physics-lab/climb-check.mjs [--map canyon-rally] [--rain] [--both] [--builds starter,premade_cars_low]
//
// Walks each map's main spline (branches are optional routes). Wherever the ground ahead climbs
// (smoothed over CLIMB_PROBE wu) by at least STEEP, or the car stands in mud on any climb, it parks
// each build at rest on the line facing along it and holds full throttle (automatic gearbox) for
// HOLD_SEC. A spot is a trap for a build when it gains less than ESCAPE_DIST wu along the line.
// Steering is a simple line-follow so a car cannot dodge the slope sideways off the road.
//
// Report only: this is the Phase 7 target (tyre and drivetrain grip per material), not a gate.
import { loadSim, labBuilds, parseArgs } from './lib.mjs';

const args = parseArgs();
const sim = await loadSim();
const P = sim.physics;
const S = sim.trackData.SURFACE_TYPES;
const builds = labBuilds(sim);
const DT = 1 / 60;
const CLIMB_PROBE = 24;
const STEEP = 0.12;
const MUD_CLIMB = 0.03;
const HOLD_SEC = 6;
const ESCAPE_DIST = 30;
const SPOT_SPACING = 40; // wu between tested spots

const mapIds = args.map ? String(args.map).split(',') : sim.trackData.MAPS.map((m) => m.id);
const buildIds = args.builds
  ? String(args.builds).split(',')
  : ['starter', 'premade_cars_low', 'premade_compact_2dr_low', 'premade_suv_4dr_low', 'premade_truck_low'];
const rainModes = args.both ? [false, true] : [Boolean(args.rain)];

function specFor(build) {
  return sim.config.applyBuildToSpec(sim.config.VEHICLES[0], sim.parts.computeBuildStats(build));
}

function tryClimb(track, build, spline, i) {
  const p = spline[i];
  const spec = specFor(build);
  const hd = Math.atan2(spline[(i + 2) % spline.length].y - p.y, spline[(i + 2) % spline.length].x - p.x);
  const r = P.createRacer(spec, { x: p.x, y: p.y, heading: hd, t: p.t ?? 0 }, true, 0, P.restingHeightAt(track, p.x, p.y, hd), 'AUTO', { build: structuredClone(build), seed: 1 });
  r.startedRace = true;
  r.transmission = 'AUTO';
  const ux = Math.cos(hd);
  const uy = Math.sin(hd);
  let idx = i;
  let best = 0;
  for (let k = 0; k < HOLD_SEC * 60; k++) {
    while (Math.hypot(spline[(idx + 1) % spline.length].x - r.x, spline[(idx + 1) % spline.length].y - r.y) < 16) idx = (idx + 1) % spline.length;
    const q = spline[(idx + 1) % spline.length];
    let d = Math.atan2(q.y - r.y, q.x - r.x) - r.heading;
    while (d > Math.PI) d -= 2 * Math.PI;
    while (d < -Math.PI) d += 2 * Math.PI;
    P.stepRacerPhysics(r, { throttle: 1, brake: 0, steer: Math.max(-1, Math.min(1, d * 2)), boost: false, drift: false }, track, DT, k * DT, [], 3, false);
    if (r.exploded) break;
    best = Math.max(best, (r.x - p.x) * ux + (r.y - p.y) * uy);
  }
  return best;
}

const traps = [];
let spots = 0;
for (const mapId of mapIds) {
  for (const rain of rainModes) {
    const track = sim.loader.loadServerTrack(mapId, rain);
    const spline = track.spline;
    let lastAt = -Infinity;
    let along = 0;
    for (let i = 0; i < spline.length; i++) {
      const p = spline[i];
      const n = spline[(i + 1) % spline.length];
      along += Math.hypot(n.x - p.x, n.y - p.y);
      if (along - lastAt < SPOT_SPACING) continue;
      const hd = Math.atan2(n.y - p.y, n.x - p.x);
      const h0 = P.restingHeightAt(track, p.x, p.y, hd);
      const h1 = P.restingHeightAt(track, p.x + Math.cos(hd) * CLIMB_PROBE, p.y + Math.sin(hd) * CLIMB_PROBE, hd);
      const grade = (h1 - h0) / CLIMB_PROBE;
      const surface = track.getSurfaceAt(p.x, p.y);
      const mud = surface === S.MUD || surface === S.WATER;
      if (!(grade >= STEEP || (mud && grade >= MUD_CLIMB))) continue;
      lastAt = along;
      spots += 1;
      const stuck = [];
      for (const id of buildIds) {
        const gained = tryClimb(track, builds[id], spline, i);
        if (gained < ESCAPE_DIST) stuck.push(`${id}(${gained.toFixed(0)})`);
      }
      if (stuck.length) {
        traps.push({ mapId, rain, idx: i, x: Math.round(p.x), y: Math.round(p.y), surface, grade: Number(grade.toFixed(3)), stuck });
      }
    }
  }
}

for (const t of traps) {
  console.log(`${t.mapId.padEnd(18)} ${t.rain ? 'rain' : 'dry '} idx ${String(t.idx).padStart(3)} @${t.x},${t.y}  ${String(t.surface).padEnd(10)} grade ${t.grade.toFixed(2)}  stuck: ${t.stuck.join(' ')}`);
}
console.log(`\n${spots} climbing spots tested on ${mapIds.length} map(s) x ${rainModes.length} weather; ${traps.length} trap(s).`);
if (args.json) console.log(JSON.stringify(traps));
