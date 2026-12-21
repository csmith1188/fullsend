// Proving Ground sector manifest (isomorphic data). One entry per test scenario.
//
// Fields (all scenarios):
//   id, fixture       scenario id and the fixture it exercises (P01..X04)
//   path              what the scripted driver follows: { lane, offset } | { lap, lat } | { arc } | { pad }
//   start             { at, speed, gear } where `at` is a lane u, a lap s, or a pad pose
//   end               where the run stops: { u } | { s } | { t } | { speedBelow }
//   drive             speed program: 'full' | { cruise } | { coast } | { brake } | { rest: {...} }
//   surfaces          surfaces the run is expected to cross
//   recipe, seed      geometry recipe name and noise seed (for reproduction)
//   weather           'clear' | 'rain'
//   metrics           what the lab reports for this run
//   expect            the trend the new physics should show (checked from Phase 2 on)
//   timeout           seconds before the run is cut off
//   recovery          how a dev resets after a failed run (PGRESET re-teleports to `start`)
//
// Positions come from the layout module, so moving a fixture moves its scenario.

import { SURFACE_TYPES as S } from '../track-data.js';
import {
  L14_WATER, LANE_FACTS, LANES, P04_ARCS, PG_NOISE_SEED, PROVING_GROUND_VERSION, X02, X03, X04, lapGeometry,
} from './proving-ground.js';

// v2 (physics v5 Phase 5): J03.drops stops before the true gap; J03.gap is its own scenario.
export const MANIFEST_VERSION = 2;
export const MAP_VERSION = PROVING_GROUND_VERSION;

// Pinned digest of the generated layers (computeTrackBufferDigest(track).combined, dry).
// The geometry test fails if the PNGs no longer match: changing a fixture means bumping
// PROVING_GROUND_VERSION, regenerating, re-pinning this and re-recording baselines.
export const MAP_DIGEST = 'e77581ab03792c7a'; // node tools/test-proving-ground.mjs --pin

const lap = () => lapGeometry().features;
const RESET = 'PGRESET re-teleports to start; integrity is restored in Practice';
const COMMON = ['time', 'speedAtGates', 'topSpeed', 'integrityLost', 'airTime', 'maxLandingVz', 'maxLateralError', 'headingChange'];

function laneRun(id, fixture, lane, opts) {
  return {
    id, fixture, path: { lane, offset: opts.offset || 0 },
    start: { at: opts.from ?? 20, speed: opts.speed ?? 0, gear: opts.gear ?? null },
    end: { u: opts.to ?? 2220 },
    drive: opts.drive || 'full',
    gates: opts.gates || [],
    surfaces: opts.surfaces, recipe: opts.recipe || fixture, seed: opts.seed ?? null,
    weather: opts.weather || 'clear', metrics: [...COMMON, ...(opts.metrics || [])],
    expect: opts.expect, timeout: opts.timeout || 60, recovery: RESET,
  };
}

function lapRun(id, fixture, feature, opts) {
  return {
    id, fixture, path: { lap: true, lat: opts.lat || 0 },
    start: { feature, before: opts.before ?? 80, speed: opts.speed ?? 0 },
    end: { feature, after: opts.after ?? 0, endFeature: opts.endFeature || feature },
    drive: opts.drive || 'full', gates: [],
    surfaces: opts.surfaces, recipe: fixture, seed: opts.seed ?? null,
    weather: opts.weather || 'clear', metrics: [...COMMON, ...(opts.metrics || [])],
    expect: opts.expect, timeout: opts.timeout || 60, recovery: RESET,
  };
}

// A gate 60% of the way up each climb (facts are [startU, grade, rise]).
const P05A_GATES = LANE_FACTS.P05A.up.map(([u, g, rise]) => ({ u: u + 0.6 * (rise / g), label: `${g * 100}%` }));

export const SECTORS = [
  // --- P: pace, power, torque, brakes, steering ---
  lapRun('P01.accel', 'P01', 'straight', { before: -40, endFeature: 'straight', surfaces: [S.PAVEMENT], metrics: ['zeroTo30', 'zeroTo60', 'zeroTo80'],
    expect: 'Power raises top speed (equilibrium, no cap); Torque and mass set 0-30' }),
  lapRun('P01.coast', 'P01', 'straight', { before: -200, speed: 160, drive: { coast: true }, surfaces: [S.PAVEMENT], metrics: ['stopDistance'],
    expect: 'Coast distance grows with gear; zero engine braking in neutral/air' }),
  lapRun('P01.brake', 'P01', 'straight', { before: -200, speed: 160, drive: { brake: 1 }, surfaces: [S.PAVEMENT], metrics: ['stopDistance'],
    expect: 'Front brake force exactly 0.5x legacy; stop distance reported' }),
  laneRun('P02.bends', 'P02', 'L19', { drive: { cruise: 150 }, surfaces: [S.PAVEMENT], metrics: ['minSpeed'],
    expect: 'Handling lowers lateral error and keeps speed through the sweeper' }),
  lapRun('P03.hairpins', 'P03', 'bRise', { before: 140, endFeature: 'bFall', drive: { cruise: 70 }, surfaces: [S.PAVEMENT], metrics: ['minSpeed'],
    expect: 'Short wheelbase / handling wins; no rotation at standstill' }),
  ...P04_ARCS.map((a) => ({
    id: `P04.${a.id}`, fixture: 'P04', path: { arc: a.id },
    start: { pad: { x: a.xs + 10, y: a.cy + a.r, heading: 0 }, speed: 0 },
    end: { pad: { y: 2484 } }, drive: 'full', gates: [],
    surfaces: [S.PAVEMENT, S.GRASS], recipe: `P04.${a.id}`, seed: null, weather: 'clear',
    metrics: [...COMMON, 'minSpeed', 'exitSpeed'],
    expect: 'Banked > flat > reverse camber for cornering speed; same for every chassis class',
    timeout: 30, recovery: RESET,
  })),
  laneRun('P05.climb5-30', 'P05', 'L01', { gates: P05A_GATES, surfaces: [S.PAVEMENT], metrics: ['gateSpeeds', 'stalled', 'rollback'],
    expect: '+Torque climbs faster; weak builds stall or roll back on 30%' }),
  laneRun('P05.climb45-60', 'P05', 'L02', { to: 820, gates: [{ u: 190, label: '45%' }, { u: 570, label: '60%' }], surfaces: [S.PAVEMENT], metrics: ['gateSpeeds', 'stalled', 'rollback'],
    expect: 'Only high-torque / low-range builds crest 60%' }),
  laneRun('P06.abrupt-paved', 'P06', 'L02', { from: 870, offset: -15, drive: { cruise: 100 }, surfaces: [S.PAVEMENT], metrics: ['damageByCause'],
    expect: 'Abrupt break damage >= 3x filleted twin for low clearance' }),
  laneRun('P06.fillet-paved', 'P06', 'L02', { from: 870, offset: 15, drive: { cruise: 100 }, surfaces: [S.PAVEMENT], metrics: ['damageByCause'],
    expect: 'Smooth 30% grade costs ~0 integrity' }),
  laneRun('P06.abrupt-dirt', 'P06', 'L03', { from: 870, offset: -15, drive: { cruise: 100 }, surfaces: [S.DIRT], metrics: ['damageByCause'],
    expect: 'Same geometry as paved; material adds abrasion only' }),
  laneRun('P06.fillet-dirt', 'P06', 'L03', { from: 870, offset: 15, drive: { cruise: 100 }, surfaces: [S.DIRT], metrics: ['damageByCause'],
    expect: 'Filleted dirt: abrasion only' }),

  // --- D: dirt, gaps, mounds ---
  laneRun('D01.packed', 'D01', 'L04', { to: 1060, drive: { cruise: 140 }, surfaces: [S.DIRT_TRACK], metrics: ['minSpeed'],
    expect: 'Packed dirt nearly as fast as pavement; low wear' }),
  laneRun('D02.soft-gap', 'D02', 'L05', { surfaces: [S.DIRT_TRACK, S.DIRT], metrics: ['damageByCause'],
    expect: '+1 handling star: less slip, faster, less damage; zero centring force' }),
  laneRun('D02.soft-gap-perturbed', 'D02', 'L05', { offset: 8, surfaces: [S.DIRT_TRACK, S.DIRT], metrics: ['damageByCause'],
    expect: 'Off-line driving costs time and integrity' }),
  laneRun('D03.deep-gap', 'D03', 'L06', { surfaces: [S.DIRT_TRACK, S.DIRT], metrics: ['damageByCause'],
    expect: 'High flanks punish low clearance harder than D02' }),
  laneRun('D04.linked-gaps', 'D04', 'L07', { to: LANE_FACTS.D04.end + 80, surfaces: [S.DIRT_TRACK, S.DIRT], metrics: ['damageByCause', 'minSpeed'],
    expect: 'Tighter radius slows everyone; handling narrows the loss' }),
  laneRun('D05.mounds', 'D05', 'L09', { drive: { cruise: 110 }, surfaces: [S.DIRT], metrics: ['damageByCause'],
    expect: 'Suspension travel and clearance cut mound damage; trucks keep speed' }),
  laneRun('D06.loose', 'D06', 'L21', { surfaces: [S.DIRT], metrics: ['minSpeed'],
    expect: 'Loose dirt: traction-limited launch, corner speed set by tyres' }),

  // --- R: roughness ---
  laneRun('R01.washboard-moguls', 'R01', 'L10', { drive: { cruise: 110 }, surfaces: [S.PAVEMENT, S.DIRT], metrics: ['damageByCause'],
    expect: 'Paved and dirt halves: same geometry damage, dirt adds abrasion' }),
  laneRun('R02.noise-dirt', 'R02', 'L11', { drive: { cruise: 110 }, surfaces: [S.DIRT], seed: PG_NOISE_SEED, metrics: ['damageByCause'],
    expect: 'Damage rises with amplitude; 0.8 wu band costs ~0 (quantization never felt)' }),
  laneRun('R02.noise-paved', 'R02', 'L12', { drive: { cruise: 110 }, surfaces: [S.PAVEMENT], seed: PG_NOISE_SEED, metrics: ['damageByCause'],
    expect: 'Identical geometry to the dirt twin' }),
  laneRun('R03.rocks', 'R03', 'L04', { from: 1150, drive: { cruise: 110 }, surfaces: [S.ROCKS], seed: PG_NOISE_SEED, metrics: ['damageByCause'],
    expect: 'Rock wear >= 2.5x dirt on the same recipe' }),
  laneRun('R04.cross-slope', 'R04', 'L13', { drive: { cruise: 80 }, surfaces: [S.PAVEMENT], metrics: ['meanLateralDrift'],
    expect: 'Same downhill pull for every vehicle (g sin theta); no class term' }),
  // Ends before the S03 pool that fills the tail of the same lane.
  laneRun('R05.bowls', 'R05', 'L14', { to: L14_WATER.u0 - 140, drive: { cruise: 110 }, surfaces: [S.PAVEMENT], metrics: ['damageByCause'],
    expect: 'Deeper / tighter bowls bottom out low clearance' }),

  // --- J: jumps and landings ---
  laneRun('J01.ramps-paved', 'J01', 'L15', { drive: { cruise: 120 }, surfaces: [S.PAVEMENT], metrics: ['jumps', 'flightDistances'],
    expect: 'Flight within 2% of closed form; inputs in the air change nothing' }),
  laneRun('J01.ramps-dirt', 'J01', 'L16', { drive: { cruise: 120 }, surfaces: [S.DIRT], metrics: ['jumps', 'flightDistances'],
    expect: 'Identical flight to the paved twin (1e-6)' }),
  laneRun('J02.crests', 'J02', 'L17', { drive: { cruise: 140 }, surfaces: [S.PAVEMENT, S.DIRT_TRACK, S.DIRT], metrics: ['jumps'],
    expect: 'Tighter crests release earlier at the same speed, on every surface' }),
  // The drops end before the true gap: a flat-lip 60 wu gap is its own scenario (manifest v2).
  laneRun('J03.drops', 'J03', 'L18', { to: LANE_FACTS.J03.gap.start - 40, drive: { cruise: 110 }, surfaces: [S.PAVEMENT], metrics: ['jumps', 'damageByCause'],
    expect: 'Landing damage rises with drop height; armour lowers it, path unchanged' }),
  laneRun('J03.gap', 'J03', 'L18', { from: LANE_FACTS.J03.gap.start - 200, to: LANE_FACTS.J03.end, drive: { cruise: 110 }, surfaces: [S.PAVEMENT], metrics: ['jumps', 'damageByCause'],
    expect: 'A flat-lip 60 wu gap is not cleared at road speed: the car meets the far face (no tunnelling)' }),
  laneRun('J04.landings', 'J04', 'L18', { from: LANE_FACTS.J04.u0 - 60, drive: { cruise: 110 }, surfaces: [S.PAVEMENT], metrics: ['jumps', 'damageByCause'],
    expect: 'Damage: downslope landing < flat < upslope' }),

  // --- S: surfaces and weather (lap sector H, plus wet repeats) ---
  lapRun('S01.grass', 'S01', 'grass', { drive: { cruise: 100 }, surfaces: [S.GRASS], expect: 'Grip and roll resistance per material only' }),
  lapRun('S02.mud', 'S02', 'mud', { drive: { cruise: 100 }, surfaces: [S.MUD], expect: 'Mud: low grip, high rolling resistance; 4WD helps' }),
  lapRun('S03.wade', 'S03', 'water', { drive: { cruise: 100 }, surfaces: [S.DIRT_TRACK, S.WATER], metrics: ['minSpeed'], expect: 'Drag rises with depth; no speed jump at the edge' }),
  laneRun('S03.deep', 'S03', 'L14', { from: L14_WATER.u0 - 120, to: L14_WATER.u1 + 60, drive: { cruise: 60 }, surfaces: [S.DIRT_TRACK, S.WATER], metrics: ['minSpeed', 'dnf'],
    expect: 'Drowning depth follows body height (car first); snorkel extends it' }),
  lapRun('S04.transitions', 'S04', 'mixed', { drive: { cruise: 100 }, surfaces: [S.PAVEMENT, S.DIRT, S.GRASS, S.DIRT_TRACK, S.ROCKS], metrics: ['maxSpeedStep'], expect: 'No per-tick speed jump above the force budget at a boundary' }),
  lapRun('S05.wet-accel', 'S05', 'straight', { before: -40, weather: 'rain', surfaces: [S.PAVEMENT], metrics: ['zeroTo60'], expect: 'Wet: lower grip, same engine' }),
  lapRun('S05.wet-brake', 'S05', 'straight', { before: -200, speed: 160, drive: { brake: 1 }, weather: 'rain', surfaces: [S.PAVEMENT], metrics: ['stopDistance'], expect: 'Wet stop longer than dry' }),
  laneRun('S05.wet-packed', 'S05', 'L04', { to: 1060, drive: { cruise: 140 }, weather: 'rain', surfaces: [S.DIRT_TRACK], expect: 'Wet packed dirt loses more grip than wet pavement' }),

  // --- X: specials ---
  lapRun('X01.boost', 'X01', 'boost', { before: 120, after: 160, speed: 100, lat: 20, surfaces: [S.PAVEMENT, S.BOOST], metrics: ['speedGain'], expect: 'Boost only while grounded; unchanged from legacy' }),
  {
    id: 'X02.wall', fixture: 'X02', path: { pad: true }, start: { pad: { x: X02.x0 + 300 - 220, y: 2600, heading: 0 }, speed: 90 },
    end: { t: 3 }, drive: { cruise: 90 }, gates: [], surfaces: [S.PAVEMENT, S.WALL], recipe: 'X02', seed: null, weather: 'clear',
    metrics: [...COMMON, 'impactSpeed'], expect: 'Wall impulse damage through the one resolver; impact armour reduces it', timeout: 5, recovery: RESET,
  },
  {
    id: 'X02.boulder', fixture: 'X02', path: { pad: true }, start: { pad: { x: X02.boulderX - 100, y: 2600, heading: 0 }, speed: 60 },
    end: { t: 3 }, drive: { cruise: 60 }, gates: [], surfaces: [S.PAVEMENT], recipe: 'X02', seed: null, weather: 'clear',
    metrics: [...COMMON, 'impactSpeed'], expect: 'Static obstacle hit damages once per contact', timeout: 5, recovery: RESET,
  },
  {
    id: 'X02.oob', fixture: 'X02', path: { pad: true }, start: { pad: { x: (X02.oob.x0 + X02.oob.x1) / 2, y: 2600, heading: -Math.PI / 2 }, speed: 40 },
    end: { t: 4 }, drive: { cruise: 40 }, gates: [], surfaces: [S.PAVEMENT, S.OUT_OF_BOUNDS], recipe: 'X02', seed: null, weather: 'clear',
    metrics: [...COMMON, 'dnf'], expect: 'Out of bounds DNF unchanged', timeout: 6, recovery: RESET,
  },
  {
    id: 'X03.loaded', fixture: 'X03', path: { pad: true }, start: { pad: { x: X03.x0 + 20, y: (X03.y0 + X03.y1) / 2, heading: 0 }, speed: 0 },
    end: { pad: { x: X03.x1 - 20 } }, drive: 'full', cargoLbs: 1000, gates: [], surfaces: [S.PAVEMENT], recipe: 'X03', seed: null, weather: 'clear',
    metrics: [...COMMON, 'zeroTo30'], expect: '+mass slows 0-30 by the mass ratio; races strip cargo so this is Practice-only', timeout: 20, recovery: RESET,
  },
  ...X04.rows.map((r) => ({
    id: `X04.rest-${r.id}`, fixture: 'X04', path: { pad: true },
    start: { pad: { x: X04.x0 + 40 + (r.grade ? 80 : 120), y: (r.y0 + r.y1) / 2, heading: 0 }, speed: 0 },
    end: { t: 10 }, drive: { rest: { steer: 1, drift: true } }, gates: [], surfaces: [S.PAVEMENT], recipe: `X04.${r.id}`, seed: null, weather: 'clear',
    metrics: [...COMMON, 'restDisplacement'], expect: 'Heading change < 1e-6 rad at rest; holds on 10%; 25% per torque/brake', timeout: 12, recovery: RESET,
  })),
];

/** The full-lap scenario (race AI driving, one lap, branches available). */
export const LAP_SCENARIO = {
  id: 'LAP', fixture: 'LAP', drive: 'raceAI', laps: 1, timeout: 420,
  metrics: ['lapTime', 'dnf', 'routeChoices', 'integrityLost', 'airTime'],
  expect: 'All legal reference builds finish; chassis spread <= 8% at matched budget',
};

export const FIXTURES = [...new Set([...SECTORS.map((s) => s.fixture)])].sort();

export function sectorById(id) {
  const key = String(id || '').toUpperCase();
  return SECTORS.find((s) => s.id.toUpperCase() === key) || SECTORS.find((s) => s.fixture === key) || null;
}

/**
 * Resolve a scenario's start into a world pose { x, y, heading, speed }.
 * Lap starts sit `before` wu ahead of the feature's start (negative = after it).
 */
export function resolveStartPose(sector) {
  const st = sector.start;
  if (st.pad) return { ...st.pad, speed: st.speed || 0 };
  if (sector.path.lane) {
    const lane = LANES.find((l) => l.id === sector.path.lane);
    const u = st.at;
    const v = lane.center(u) + (sector.path.offset || 0);
    const ahead = lane.center(u + 4) + (sector.path.offset || 0);
    return { x: lane.x0 + u, y: lane.yc + v, heading: Math.atan2(ahead - v, 4), speed: st.speed || 0 };
  }
  const g = lapGeometry();
  const s0 = (lap()[st.feature][0] - (st.before || 0) + g.total) % g.total;
  let i = 0;
  while (i < g.main.length - 1 && g.cum[i + 1] <= s0) i++;
  const p = g.main[i];
  const lat = sector.path.lat || 0;
  return { x: p.x + p.nx * lat, y: p.y + p.ny * lat, heading: p.heading, speed: st.speed || 0, s: s0 };
}

/** Lap arc length where a lap scenario ends. */
export function resolveEndS(sector) {
  const f = lap()[sector.end.endFeature || sector.end.feature];
  return f[1] + (sector.end.after || 0);
}
