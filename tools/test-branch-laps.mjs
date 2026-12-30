// A lap through any branch must count.
//
//   node tools/test-branch-laps.mjs
//
// For every race map: one lap on the main road, then one lap through each branch, walked through the
// real lap code (stepRacerPhysics) one spline point at a time. A branch that bypasses a whole lap
// checkpoint window (0.22-0.45, 0.48-0.72, 0.74 on) would leave the car on the same lap.
// Velocity Ridge had such a branch; the last check keeps its road closed where that branch left it.

import assert from 'node:assert/strict';
import { MAPS, SURFACE_TYPES } from '../public/src/track-data.js';
import { branchVoidsLap } from '../public/src/ai.js';
import { loadSim, labBuilds, neutralInput, DT } from './physics-lab/lib.mjs';

const sim = await loadSim();
const P = sim.physics;
const build = labBuilds(sim).starter;
const spec = sim.config.applyBuildToSpec(sim.config.VEHICLES[0], sim.parts.computeBuildStats(build));
const load = (id) => sim.loader.loadServerTrack(id, false);

/** Drive the given points from the grid and return how many laps the lap code counted. */
function lapsCounted(track, points) {
  const n = track.spline.length;
  const grid = track.spline[n - 3];
  const racer = P.createRacer(spec, { x: grid.x, y: grid.y, heading: 0, t: grid.t }, true, 0,
    track.getHeightAt(grid.x, grid.y), spec.transmissionMode, { build, seed: 1 });
  racer.splineIdx = n - 3;
  racer.trackT = grid.t;
  let tick = 0;
  for (const p of points) {
    const z = track.getHeightAt(p.x, p.y);
    Object.assign(racer, { x: p.x, y: p.y, z, groundZ: z, vx: 0, vy: 0, vz: 0, speed: 0, airborne: false });
    P.stepRacerPhysics(racer, neutralInput(), track, DT, tick * DT, [], 99);
    tick += 1;
  }
  assert.ok(racer.startedRace, 'the walk crossed the start line');
  return racer.lap - 1;
}

/** Spline points from index a up to and including b, wrapping past the line. */
function mainRun(track, a, b) {
  const n = track.spline.length;
  const out = [];
  for (let i = a; ; i = (i + 1) % n) {
    out.push(track.spline[i]);
    if (i === b) return out;
  }
}

let checks = 0;
const problems = [];
for (const map of MAPS) {
  const track = load(map.id);
  const n = track.spline.length;
  const lap = (mid) => [...mainRun(track, n - 3, 0), ...mid, ...mainRun(track, 0, 4)];
  const expectLap = (label, points, want = 1) => {
    checks += 1;
    const got = lapsCounted(track, points);
    if (got !== want) problems.push(`${label}: ${got} laps counted, expected ${want}`);
  };
  expectLap(`${map.id} main road`, lap(mainRun(track, 1, n - 1)));
  track.branches.forEach((br, i) => {
    // The bots' own safeguard agrees: none of these is refused as a lap-voiding shortcut.
    if (branchVoidsLap(track, i)) problems.push(`${map.id} branch ${i}: bots refuse it (branchVoidsLap)`);
    // Serpent Gorge's groove is stored from its far end: drive every branch in race direction.
    let along = 0;
    let at = track.findClosestSpline(br.pts[0].x, br.pts[0].y);
    for (const p of br.pts) {
      const next = track.findClosestSpline(p.x, p.y, at.index);
      const d = next.t - at.t;
      along += d - Math.round(d); // shortest way round the lap
      at = next;
    }
    const [pts, from, to] = along < 0
      ? [[...br.pts].reverse(), br.exitIdx, br.entryIdx]
      : [br.pts, br.entryIdx, br.exitIdx];
    if (from < to) {
      expectLap(`${map.id} branch ${i}`, lap([...mainRun(track, 1, from), ...pts, ...mainRun(track, to, n - 1)]));
    } else {
      // Across the start line: leave at the entry, cross on the branch, come round and cross on it again.
      const round = mainRun(track, to, from);
      expectLap(`${map.id} branch ${i} (over the line)`, [...mainRun(track, n - 3, 0), ...mainRun(track, 1, from), ...pts, ...round, ...pts], 2);
    }
  });
}
assert.deepEqual(problems, [], 'every branch gives a counted lap');
console.log(`ok   ${checks} laps counted: the main road and every branch of ${MAPS.length} maps`);

// Velocity Ridge: the removed rock branch left the road at 39% and came back at 78% of the lap.
{
  const track = load('velocity-ridge');
  assert.equal(track.branches.length, 1, 'only the dirt track branch is left');
  for (const [x, y] of [[1337, 859], [1350, 983], [1361, 1062], [1373, 1139]]) {
    assert.equal(track.getSurfaceAt(x, y), SURFACE_TYPES.OUT_OF_BOUNDS, `(${x}, ${y}) on the old branch is out of bounds`);
  }
  // Everywhere around it, a wall stands between the road and out of bounds.
  const kind = (x, y) => {
    const surface = track.getSurfaceAt(x, y);
    return surface === SURFACE_TYPES.WALL ? 'wall' : surface === SURFACE_TYPES.OUT_OF_BOUNDS ? 'out' : 'road';
  };
  const gaps = [];
  let walls = 0;
  for (let y = 760; y < 1290; y++) {
    for (let x = 1180; x < 1500; x++) {
      const here = kind(x, y);
      if (here === 'wall') walls += 1;
      if ((here === 'road' && (kind(x + 1, y) === 'out' || kind(x, y + 1) === 'out'))
        || (here === 'out' && (kind(x + 1, y) === 'road' || kind(x, y + 1) === 'road'))) gaps.push(`${x},${y}`);
    }
  }
  assert.ok(walls > 0, 'the area checked contains road walls');
  assert.deepEqual(gaps.slice(0, 5), [], `${gaps.length} places where the road is open to out of bounds`);
  console.log('ok   velocity-ridge: old branch out of bounds, no gap in the walls around it');
}
