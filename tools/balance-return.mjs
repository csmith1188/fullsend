// Headless Phase 5 balance: Dirt Track maps, 4 chassis x 3 qualities, several seeds,
// with and without car contact. Ghost races start every car on the same slot.
//
//   node tools/balance-return.mjs [--laps 1] [--seeds 5] [--maps shortcut-circuit,baja-bypass]

import { VEHICLES, applyBuildToSpec } from '../public/src/config.js';
import { computeBuildStats } from '../public/src/parts-data.js';
import { createRacer, spawnTrackBoulders } from '../public/src/physics.js';
import { initAIProfile, computeAIInput } from '../public/src/ai.js';
import { MAPS } from '../public/src/track-data.js';
import { instantiateTemplateBuild, getTemplatesByGroup } from '../public/src/vehicle-templates.js';
import { loadServerTrack } from '../server/track-loader.mjs';
import { stepWorld } from '../public/src/sim/world-step.js';

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
};
const LAPS = Math.max(1, Number(flag('--laps', 1)) || 1);
const SEED_COUNT = Math.max(1, Number(flag('--seeds', 5)) || 5);
const MAP_FILTER = String(flag('--maps', '')).split(',').map((s) => s.trim()).filter(Boolean);
const MAX_SEC = 420;
const DT = 1 / 60;
const SKILLS = [
  { id: 'green', difficulty: 1.0 },
  { id: 'blue', difficulty: 1.05 },
  { id: 'black', difficulty: 1.10 },
];

function hasDirtTrack(mapDef) {
  return (mapDef.branches || []).some((b) => b.surface === 'DIRT_TRACK' || ((b.terrainMix ?? 1) >= 0.4 && (b.terrainMix ?? 1) <= 0.6))
    || (mapDef.controlPoints || []).some((p) => (p.terrainMix ?? 1) >= 0.4 && (p.terrainMix ?? 1) <= 0.6);
}

const maps = MAPS.filter((m) => hasDirtTrack(m) && (MAP_FILTER.length === 0 || MAP_FILTER.includes(m.id)));
const premades = getTemplatesByGroup('premade');
const chassisIds = ['cars', 'compact_2dr', 'suv_4dr', 'truck'];
const qualities = ['LOW', 'STANDARD', 'HIGH'];

function mean(xs) {
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
}
function stdev(xs) {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / (xs.length - 1));
}

function raceField({ track, entries, seed, collide, difficulty }) {
  const grid = collide ? track.getStartGrid(entries.length) : track.getStartGrid(1);
  const racers = entries.map((entry, idx) => {
    const slot = collide ? (grid[idx] || grid[0]) : grid[0];
    const stats = computeBuildStats(entry.build);
    const spec = applyBuildToSpec(VEHICLES[0], stats);
    const racer = createRacer(spec, slot, false, idx, track.getHeightAt(slot.x, slot.y), spec.transmissionMode, {
      build: entry.build,
      seed: seed + idx * 17,
    });
    racer.startedRace = true;
    racer.vehicleId = entry.id;
    initAIProfile(racer, 2, difficulty, seed + idx);
    racer.ai.preferredLane = 0;
    racer.ai.currentLane = 0;
    return { entry, racer, stats, boulders: collide ? null : spawnTrackBoulders(track, seed) };
  });
  const boulders = collide ? spawnTrackBoulders(track, seed) : [];
  const world = { racers: racers.map((x) => x.racer), track, boulders, raceTime: 0, totalLaps: LAPS };
  const maxTicks = Math.round(MAX_SEC / DT);
  for (let tick = 0; tick < maxTicks; tick++) {
    world.raceTime = tick * DT;
    if (collide) {
      stepWorld(world, (r) => {
        if (r.finished || r.exploded) return null;
        return computeAIInput(r, track, world.racers, null, DT, LAPS, boulders);
      }, { dt: DT, collide: true });
    } else {
      for (const row of racers) {
        if (row.racer.finished || row.racer.exploded) continue;
        stepWorld(
          { racers: [row.racer], track, boulders: row.boulders, raceTime: world.raceTime, totalLaps: LAPS },
          () => computeAIInput(row.racer, track, [row.racer], null, DT, LAPS, row.boulders),
          { dt: DT, collide: false },
        );
      }
    }
    if (racers.every((x) => x.racer.finished || x.racer.exploded)) break;
  }
  return racers.map((row) => ({
    id: row.entry.id,
    chassisId: row.entry.build.chassisId,
    quality: row.entry.build.chassisQuality,
    finishTime: row.racer.finished && row.racer.finishTime > 0 ? row.racer.finishTime : null,
    dnf: Boolean(row.racer.exploded) || !row.racer.finished,
    integrity: row.racer.integrity,
  }));
}

const seeds = Array.from({ length: SEED_COUNT }, (_, i) => 1000 + i * 97);
const results = [];

console.log(`Phase 5 balance  maps=${maps.map((m) => m.id).join(',')}  laps=${LAPS}  seeds=${SEED_COUNT}`);

for (const mapDef of maps) {
  const track = loadServerTrack(mapDef, false);
  for (const skill of SKILLS) {
    for (const quality of qualities) {
      const entries = chassisIds.map((chassisId) => {
        const tpl = premades.find((t) => t.chassisId === chassisId && (t.quality || 'STANDARD') === quality);
        if (!tpl) throw new Error(`missing premade ${chassisId} ${quality}`);
        return { id: `${chassisId}_${quality}`, build: instantiateTemplateBuild(tpl) };
      });
      for (const collide of [false, true]) {
        for (const seed of seeds) {
          const rows = raceField({ track, entries, seed, collide, difficulty: skill.difficulty });
          results.push({ map: mapDef.id, skill: skill.id, quality, collide, seed, rows });
          const times = rows.filter((r) => r.finishTime != null).map((r) => `${r.chassisId}:${r.finishTime.toFixed(1)}`);
          console.log(`  ${mapDef.id} ${skill.id} ${quality} ${collide ? 'contact' : 'ghost'} seed=${seed}  ${times.join(' ') || 'no finishers'}`);
        }
      }
    }
  }
}

function collect(pred) {
  const times = [];
  let dnfs = 0;
  let n = 0;
  for (const race of results) {
    for (const row of race.rows) {
      if (!pred(race, row)) continue;
      n += 1;
      if (row.finishTime == null) dnfs += 1;
      else times.push(row.finishTime);
    }
  }
  return { n, dnfs, mean: mean(times), sd: stdev(times), times };
}

console.log('\n=== Chassis within class/quality (ghost, all skills) ===');
for (const quality of qualities) {
  const byChassis = {};
  for (const chassisId of chassisIds) {
    byChassis[chassisId] = collect((race, row) => !race.collide && race.quality === quality && row.chassisId === chassisId);
  }
  const means = chassisIds.map((id) => byChassis[id].mean).filter((v) => v != null);
  const spread = means.length ? (Math.max(...means) - Math.min(...means)) / mean(means) : null;
  console.log(`  ${quality}: spread ${(spread * 100).toFixed(1)}%  ` + chassisIds.map((id) => `${id} ${byChassis[id].mean?.toFixed(2) ?? 'DNF'}s dnf=${byChassis[id].dnfs}/${byChassis[id].n}`).join('  '));
}

console.log('\n=== Quality gap (ghost, same chassis) ===');
for (const chassisId of chassisIds) {
  const low = collect((race, row) => !race.collide && race.quality === 'LOW' && row.chassisId === chassisId);
  const high = collect((race, row) => !race.collide && race.quality === 'HIGH' && row.chassisId === chassisId);
  const gap = low.mean && high.mean ? (low.mean - high.mean) / high.mean : null;
  console.log(`  ${chassisId}: LOW ${low.mean?.toFixed(2) ?? 'DNF'}s  HIGH ${high.mean?.toFixed(2) ?? 'DNF'}s  gap ${gap == null ? '—' : `${(gap * 100).toFixed(1)}%`}`);
}

console.log('\n=== Difficulty gap (ghost, STANDARD) ===');
for (const skill of SKILLS) {
  const s = collect((race, row) => !race.collide && race.quality === 'STANDARD' && race.skill === skill.id);
  console.log(`  ${skill.id}: ${s.mean?.toFixed(2) ?? 'DNF'}s  dnf=${s.dnfs}/${s.n}`);
}

console.log('\n=== Contact vs ghost (STANDARD, blue) ===');
for (const chassisId of chassisIds) {
  const ghost = collect((race, row) => !race.collide && race.quality === 'STANDARD' && race.skill === 'blue' && row.chassisId === chassisId);
  const contact = collect((race, row) => race.collide && race.quality === 'STANDARD' && race.skill === 'blue' && row.chassisId === chassisId);
  console.log(`  ${chassisId}: ghost ${ghost.mean?.toFixed(2) ?? 'DNF'}s  contact ${contact.mean?.toFixed(2) ?? 'DNF'}s  dnf ${ghost.dnfs}/${ghost.n} vs ${contact.dnfs}/${contact.n}`);
}
