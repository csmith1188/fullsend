// Phase 9 balance matrix: builds x maps x seeds of AI time trials, run in parallel, checked against
// the Phase 9 targets in targets.mjs and, for --set baseline, the legacy baseline (baselines/c89c504.json).
//
//   node tools/physics-lab/matrix.mjs                          starter + the 8 templates, every map, 5 seeds
//   node tools/physics-lab/matrix.mjs --set tiers              the 8 templates in LOW, STANDARD and HIGH
//   node tools/physics-lab/matrix.mjs --set baseline           starter + the frozen c89c504 reference builds (the vs-legacy targets)
//   node tools/physics-lab/matrix.mjs --builds starter,ai_gold --maps canyon-rally --seeds 1,7
//   options: --jobs N (default: CPUs - 1)  --out file.json  --src <checkout>  --in file.json (report only)
//            --no-cost (skip the tick-cost sample)  --rain (wet races)  --top N (outlier rows, default 12)
//            --cost-base <c89c504 checkout>: measure the baseline's tick cost on this machine too,
//              interleaved with this checkout's. Without it the ratio uses the stored baseline figures,
//              which only mean something on the machine and load they were recorded with.
//
// Every race is deterministic for a given checkout; only the tick-cost sample depends on the machine.
// Sector times come from the moment the car first crosses each quarter of each lap.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DT, REPO_ROOT, labBuilds, loadSim, neutralInput, parseArgs, round, runAiRace } from './lib.mjs';
import { BASELINE, MAX_BUILDS, MIN_BUILDS, REFERENCE_BUILDS, SEEDS, TARGETS, TEMPLATE_BUILDS, shortBuildName } from './targets.mjs';

const SELF = fileURLToPath(import.meta.url);
const SECTORS_PER_LAP = 4;
const atQuality = (ids, quality) => ids.map((id) => (quality === 'STANDARD' ? id : `${id}@${quality}`));
const SETS = {
  templates: ['starter', ...TEMPLATE_BUILDS],
  tiers: ['LOW', 'STANDARD', 'HIGH'].flatMap((q) => atQuality(TEMPLATE_BUILDS, q)),
  baseline: ['starter', ...REFERENCE_BUILDS],
};
// Builds compared as one budget class (same role and quality, one per chassis).
const MATCHED_GROUPS = {
  reference: REFERENCE_BUILDS,
  ...Object.fromEntries(['LOW', 'STANDARD', 'HIGH'].flatMap((q) => [
    [`max ${q}`, atQuality(MAX_BUILDS, q)],
    [`min ${q}`, atQuality(MIN_BUILDS, q)],
  ])),
};

const args = parseArgs();
const root = args.src ? path.resolve(args.src) : REPO_ROOT;

// --- one race ------------------------------------------------------------------------------------

function raceOne(sim, builds, dm, job, isRain) {
  const causes = {};
  dm?.setDamageObserver?.((r, cause, amount) => { if (r.id === 'P1' || !r.isAI) causes[cause] = (causes[cause] || 0) + amount; });
  let totalLaps = 0;
  const splits = [];
  let nextMark = 1;
  const onTick = (state, tick) => {
    const r = state.p1;
    totalLaps = state.totalLaps;
    if (r.finished || r.exploded) return;
    while (nextMark <= totalLaps * SECTORS_PER_LAP && r.totalProgress >= nextMark / SECTORS_PER_LAP) {
      splits.push(round(tick * DT, 3));
      nextMark += 1;
    }
  };
  const res = runAiRace(sim, { build: structuredClone(builds[job.build]), mapId: job.map, seed: job.seed, isRain, onTick });
  dm?.setDamageObserver?.(null);
  // The finish line closes the last sector.
  if (res.finished) {
    while (splits.length < totalLaps * SECTORS_PER_LAP) splits.push(round(res.time, 3));
    splits[splits.length - 1] = round(res.time, 3);
  }
  return {
    ...job,
    time: round(res.time),
    dnf: res.dnf,
    lapsDone: round(res.progressLaps, 2),
    integrityLost: round(res.integrityLost, 1),
    brokenParts: res.brokenParts,
    jumps: res.jumps,
    longestAirSec: round(res.longestAirSec),
    topSpeed: round(res.topSpeed, 1),
    splits,
    damage: Object.fromEntries(Object.entries(causes).map(([k, v]) => [k, round(v, 1)])),
    digest: res.digest,
  };
}

async function worker() {
  const sim = await loadSim(root);
  const builds = labBuilds(sim, { reference: true });
  let dm = null;
  try { dm = await import(pathToFileURL(path.join(root, 'public/src/sim/damage-model.js')).href); } catch { dm = null; }
  let guard = null;
  try { guard = (await import(pathToFileURL(path.join(root, 'public/src/sim/driveline.js')).href)).physicsGuard || null; } catch { guard = null; }
  const jobs = JSON.parse(fs.readFileSync(args.worker, 'utf8'));
  const out = [];
  for (const job of jobs) {
    out.push(raceOne(sim, builds, dm, job, Boolean(args.rain)));
    process.stdout.write('.');
  }
  fs.writeFileSync(`${args.worker}.out`, JSON.stringify({ runs: out, guardTrips: guard ? guard.trips : null }));
}

// --- tick cost, measured exactly as record-baseline.mjs does ------------------------------------

function tickCost(sim, builds) {
  const out = {};
  for (const [name, mapId, includeAI] of [['solo', 'canyon-rally', false], ['eight', 'canyon-rally', true], ['eightLargeMap', 'abyss-marathon', true]]) {
    const runs = [];
    for (let i = 0; i < 3; i++) {
      const descriptor = sim.raceSim.buildRaceDescriptor({ mode: includeAI ? 'TOURNAMENT' : 'TIME_TRIAL', mapId, includeAI, seed: 7, p1Build: builds.benchmark_trail_suv });
      const state = sim.raceSim.createRaceSimulation(descriptor, sim.loader.loadServerTrack(mapId, false));
      const t0 = performance.now();
      for (let k = 0; k < 6000; k++) {
        sim.raceSim.stepRaceSimulation(state, { p1Input: neutralInput({ throttle: 1, steer: Math.round(Math.sin(k / 40) * 1000) / 1000 }), particles: [] });
      }
      runs.push(((performance.now() - t0) / 6000) * 1000);
    }
    runs.sort((a, b) => a - b);
    out[`${name}UsPerTick`] = round(runs[1], 1);
  }
  return out;
}

function snapshotBytes(sim, builds) {
  const descriptor = sim.raceSim.buildRaceDescriptor({ mode: 'TOURNAMENT', mapId: 'canyon-rally', includeAI: true, seed: 7, p1Build: builds.benchmark_trail_suv });
  const state = sim.raceSim.createRaceSimulation(descriptor, sim.loader.loadServerTrack('canyon-rally', false));
  for (let k = 0; k < 120; k++) sim.raceSim.stepRaceSimulation(state, { p1Input: neutralInput({ throttle: 1 }), particles: [] });
  return JSON.stringify(state.racers.map((r) => sim.room.serializeRacerSnapshot(r))).length;
}

function buildCost(sim, build) {
  const P = sim.parts;
  const q = (id) => (P.QUALITIES?.[id] || P.QUALITIES?.STANDARD || { costMult: 1 }).costMult;
  let total = (P.CHASSIS_CATALOG[build.chassisId]?.baseCost || 0) * q(build.chassisQuality);
  for (const inst of P.getAllInstalledParts(build)) total += (P.PARTS_CATALOG[inst.partId]?.baseCost || 0) * q(inst.quality);
  return Math.round(total);
}

// --- driver ---------------------------------------------------------------------------------------

async function main() {
  const sim = await loadSim(root);
  const builds = labBuilds(sim, { reference: true });
  let data;
  if (args.in) {
    data = JSON.parse(fs.readFileSync(path.resolve(args.in), 'utf8'));
  } else {
    const buildIds = args.builds ? String(args.builds).split(',') : SETS[args.set || 'templates'];
    if (!buildIds) throw new Error(`Unknown --set ${args.set}. Known: ${Object.keys(SETS).join(', ')}`);
    for (const id of buildIds) if (!builds[id]) throw new Error(`Unknown build ${id}`);
    const maps = args.maps ? String(args.maps).split(',') : sim.trackData.MAPS.map((m) => m.id);
    const seeds = args.seeds ? String(args.seeds).split(',').map(Number) : SEEDS;
    const jobs = [];
    for (const map of maps) for (const build of buildIds) for (const seed of seeds) jobs.push({ map, build, seed });
    // Longest maps first so the pool drains evenly.
    const lenOf = (id) => (sim.trackData.MAPS.find((m) => m.id === id)?.parTime || 100);
    jobs.sort((a, b) => lenOf(b.map) - lenOf(a.map));
    const nJobs = Math.max(1, Math.min(Number(args.jobs) || Math.max(1, os.availableParallelism() - 1), jobs.length));
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fs-matrix-'));
    const shards = Array.from({ length: nJobs }, () => []);
    jobs.forEach((j, i) => shards[i % nJobs].push(j));
    const t0 = Date.now();
    process.stderr.write(`${jobs.length} races on ${nJobs} workers `);
    const results = await Promise.all(shards.map((shard, i) => new Promise((resolve, reject) => {
      const file = path.join(tmp, `shard-${i}.json`);
      fs.writeFileSync(file, JSON.stringify(shard));
      const extra = [...(args.src ? ['--src', root] : []), ...(args.rain ? ['--rain'] : [])];
      const child = spawn(process.execPath, [SELF, '--worker', file, ...extra], { stdio: ['ignore', 'pipe', 'inherit'] });
      child.stdout.on('data', (d) => process.stderr.write(d));
      child.on('exit', (code) => (code === 0 ? resolve(JSON.parse(fs.readFileSync(`${file}.out`, 'utf8'))) : reject(new Error(`worker ${i} exited ${code}`))));
    })));
    fs.rmSync(tmp, { recursive: true, force: true });
    process.stderr.write(` ${((Date.now() - t0) / 1000).toFixed(0)} s\n`);
    data = {
      label: args.label || 'matrix',
      code: root,
      rain: Boolean(args.rain),
      builds: Object.fromEntries(buildIds.map((id) => [id, { chassis: builds[id].chassisId, quality: builds[id].chassisQuality, cost: buildCost(sim, builds[id]) }])),
      maps, seeds,
      runs: results.flatMap((r) => r.runs),
      guardTrips: results.reduce((s, r) => s + (r.guardTrips || 0), 0),
      snapshotBytes: snapshotBytes(sim, builds),
      cost: null,
      costBase: null,
    };
    if (!args['no-cost']) {
      if (args['cost-base']) {
        const baseSim = await loadSim(path.resolve(String(args['cost-base'])));
        const baseBuilds = labBuilds(baseSim, { reference: true });
        const mine = [];
        const theirs = [];
        for (let i = 0; i < 3; i++) {
          theirs.push(tickCost(baseSim, baseBuilds));
          mine.push(tickCost(sim, builds));
        }
        const med = (rows) => Object.fromEntries(Object.keys(rows[0]).map((k) => [k, median(rows.map((r) => r[k]))]));
        data.cost = med(mine);
        data.costBase = med(theirs);
      } else {
        data.cost = tickCost(sim, builds);
      }
    }
    const outPath = path.resolve(args.out || path.join(os.tmpdir(), `fs-matrix-${data.label}.json`));
    fs.writeFileSync(outPath, JSON.stringify(data));
    console.log(`wrote ${outPath}`);
  }
  report(data);
}

// --- report ---------------------------------------------------------------------------------------

const median = (a) => {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y);
  const n = s.length;
  return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
};
const fmt = (v, d = 3) => (v == null ? '  -  ' : Number(v).toFixed(d));
const inRange = (v, [lo, hi]) => v != null && (lo == null || v >= lo) && (hi == null || v <= hi);
const verdict = (v, key) => (inRange(v, TARGETS[key].range) ? 'PASS' : 'FAIL');

function report(data) {
  const base = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'tools/physics-lab/baselines', `${BASELINE}.json`), 'utf8'));
  const runsBy = new Map();
  for (const r of data.runs) {
    const k = `${r.map}|${r.build}`;
    if (!runsBy.has(k)) runsBy.set(k, []);
    runsBy.get(k).push(r);
  }
  const buildIds = Object.keys(data.builds);
  const maps = data.maps;
  const fin = (r) => r && !r.dnf && r.time != null;
  const lines = [];
  const say = (s = '') => lines.push(s);

  // 1. Finishes and lap times against legacy.
  say(`Matrix ${data.label}: ${data.runs.length} races, ${buildIds.length} builds x ${maps.length} maps x ${data.seeds.length} seeds${data.rain ? ' (rain)' : ''}`);
  say('');
  say(`${'map'.padEnd(18)} ${buildIds.map((b) => shortBuildName(b).slice(0, 13).padStart(14)).join('')}   vsLegacy`);
  const vsLegacy = buildIds.some((b) => REFERENCE_BUILDS.includes(b));
  const mapRatios = {};
  let lostWorst = 0;
  const lostCells = [];
  const finNew = {};
  const finOld = {};
  for (const map of maps) {
    const cells = [];
    const ratios = [];
    for (const b of buildIds) {
      const runs = runsBy.get(`${map}|${b}`) || [];
      // Laps against the old physics only mean something as a set of the builds it was recorded with.
      const legacy = vsLegacy ? base.laps?.[map]?.[b] || null : null;
      const nFin = runs.filter(fin).length;
      finNew[b] = (finNew[b] || 0) + nFin;
      if (legacy) {
        const oFin = legacy.filter((r) => data.seeds.includes(r.seed) && !r.dnf).length;
        finOld[b] = (finOld[b] || 0) + oFin;
        const lost = oFin - nFin;
        if (lost > lostWorst) lostWorst = lost;
        if (lost > TARGETS.finishesLostPerMapAndBuild.range[1]) lostCells.push(`${map}/${b} ${oFin}->${nFin}`);
        for (const r of runs) {
          const o = legacy.find((x) => x.seed === r.seed);
          if (fin(r) && o && !o.dnf && o.time) ratios.push(r.time / o.time);
        }
      }
      const t = median(runs.filter(fin).map((r) => r.time));
      cells.push(`${fmt(t, 1).padStart(7)} ${String(nFin).padStart(2)}/${runs.length}`.padStart(14));
    }
    mapRatios[map] = ratios.length ? median(ratios) : null;
    say(`${map.padEnd(18)} ${cells.join('')}   ${fmt(mapRatios[map])} (n${ratios.length})`);
  }
  say('');

  // 2. Targets.
  const targetRows = [];
  const badMaps = maps.filter((m) => mapRatios[m] != null && !inRange(mapRatios[m], TARGETS.mapMedianLapTime_vsBaseline.range));
  const ratioVals = maps.map((m) => mapRatios[m]).filter((v) => v != null);
  if (ratioVals.length) {
    targetRows.push(['mapMedianLapTime_vsBaseline', `${fmt(Math.min(...ratioVals))}..${fmt(Math.max(...ratioVals))}`, badMaps.length ? 'FAIL' : 'PASS', badMaps.map((m) => `${m} ${fmt(mapRatios[m])}`).join(', ')]);
  }
  const finBuildRatios = buildIds.filter((b) => finOld[b] != null).map((b) => [b, finOld[b] ? finNew[b] / finOld[b] : null]);
  if (finBuildRatios.length) {
    const worst = finBuildRatios.reduce((a, c) => (c[1] < a[1] ? c : a));
    targetRows.push(['finishesPerBuild_vsBaseline', fmt(worst[1]), verdict(worst[1], 'finishesPerBuild_vsBaseline'), finBuildRatios.map(([b]) => `${shortBuildName(b)} ${finOld[b]}->${finNew[b]}`).join(', ')]);
    targetRows.push(['finishesLostPerMapAndBuild', String(lostWorst), verdict(lostWorst, 'finishesLostPerMapAndBuild'), lostCells.join(', ')]);
  }

  // Matched-budget chassis spread: each build's geometric-mean time relative to the fastest build on
  // that map, over maps where every build in the group finished at least once.
  for (const [group, ids] of Object.entries(MATCHED_GROUPS)) {
    if (!ids.every((id) => buildIds.includes(id))) continue;
    const logs = Object.fromEntries(ids.map((id) => [id, []]));
    let nMaps = 0;
    for (const map of maps) {
      const meds = ids.map((id) => median((runsBy.get(`${map}|${id}`) || []).filter(fin).map((r) => r.time)));
      if (meds.some((m) => m == null)) continue;
      const best = Math.min(...meds);
      ids.forEach((id, i) => logs[id].push(Math.log(meds[i] / best)));
      nMaps += 1;
    }
    if (!nMaps) continue;
    const gm = Object.fromEntries(ids.map((id) => [id, Math.exp(logs[id].reduce((s, v) => s + v, 0) / nMaps)]));
    const spread = Math.max(...Object.values(gm)) / Math.min(...Object.values(gm)) - 1;
    const costs = ids.map((id) => data.builds[id].cost);
    targetRows.push([`chassisSpread_matchedBudget[${group}]`, fmt(spread), verdict(spread, 'chassisSpread_matchedBudget'),
      `${nMaps} maps; ${ids.map((id) => `${shortBuildName(id)} ${fmt(gm[id])} $${data.builds[id].cost}`).join(', ')}; cost spread ${fmt(Math.max(...costs) / Math.min(...costs) - 1)}`]);

    // Sector wins inside the group: median sector time over seeds, winner per sector.
    const wins = Object.fromEntries(ids.map((id) => [id, 0]));
    let nSectors = 0;
    for (const map of maps) {
      const perBuild = ids.map((id) => {
        const runs = (runsBy.get(`${map}|${id}`) || []).filter((r) => fin(r) && r.splits?.length);
        if (!runs.length) return null;
        const n = runs[0].splits.length;
        return Array.from({ length: n }, (_, s) => median(runs.map((r) => r.splits[s] - (s ? r.splits[s - 1] : 0))));
      });
      if (perBuild.some((p) => !p)) continue;
      const n = Math.min(...perBuild.map((p) => p.length));
      for (let s = 0; s < n; s++) {
        let bi = 0;
        for (let i = 1; i < ids.length; i++) if (perBuild[i][s] < perBuild[bi][s]) bi = i;
        wins[ids[bi]] += 1;
        nSectors += 1;
      }
    }
    if (nSectors) {
      const share = Math.max(...Object.values(wins)) / nSectors;
      targetRows.push([`sectorWinShare_anyBuild[${group}]`, fmt(share), verdict(share, 'sectorWinShare_anyBuild'),
        `${nSectors} sectors; ${ids.map((id) => `${shortBuildName(id)} ${wins[id]}`).join(', ')}`]);
    }
  }
  targetRows.push(['physicsGuardTrips', String(data.guardTrips), verdict(data.guardTrips, 'physicsGuardTrips'), '']);
  const costRef = data.costBase || base.cost;
  if (data.cost && costRef) {
    const keys = ['soloUsPerTick', 'eightUsPerTick', 'eightLargeMapUsPerTick'];
    const ratios = keys.map((k) => data.cost[k] / costRef[k]);
    const worst = Math.max(...ratios);
    const how = data.costBase ? 'measured side by side' : 'vs STORED baseline figures (other machine state; use --cost-base)';
    targetRows.push(['tickCost_vsBaseline', fmt(worst, 2), verdict(worst, 'tickCost_vsBaseline'), `${how}: ${keys.map((k, i) => `${k.replace('UsPerTick', '')} ${data.cost[k]}/${costRef[k]}us (${fmt(ratios[i], 2)}x)`).join(', ')}`]);
  }
  if (data.snapshotBytes && base.snapshotBytes) {
    const r = data.snapshotBytes / base.snapshotBytes;
    targetRows.push(['snapshotBytes_vsBaseline', fmt(r), verdict(r, 'snapshotBytes_vsBaseline'), `${data.snapshotBytes} vs ${base.snapshotBytes} bytes`]);
  }
  say('Targets (targets.mjs)');
  for (const [k, v, ok, note] of targetRows) say(`  ${ok}  ${k.padEnd(42)} ${String(v).padStart(12)}  ${note}`);
  say('');

  // 3. Outliers.
  const top = Number(args.top) || 12;
  const dnfs = data.runs.filter((r) => !fin(r));
  const byReason = {};
  for (const r of dnfs) (byReason[r.dnf] ??= []).push(r);
  say(`Did not finish: ${dnfs.length}/${data.runs.length}`);
  for (const [reason, rs] of Object.entries(byReason).sort((a, b) => b[1].length - a[1].length)) {
    const cells = {};
    for (const r of rs) cells[`${r.map}/${shortBuildName(r.build)}`] = (cells[`${r.map}/${shortBuildName(r.build)}`] || 0) + 1;
    say(`  ${reason.padEnd(14)} ${String(rs.length).padStart(3)}  ${Object.entries(cells).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k}${n > 1 ? `x${n}` : ''}`).join(', ')}`);
  }
  const damageTotals = {};
  for (const r of data.runs) for (const [c, v] of Object.entries(r.damage || {})) damageTotals[c] = (damageTotals[c] || 0) + v;
  say(`Damage per race by cause: ${Object.entries(damageTotals).sort((a, b) => b[1] - a[1]).map(([c, v]) => `${c} ${fmt(v / data.runs.length, 1)}`).join(', ')}`);
  const slow = [];
  for (const map of maps) {
    const all = data.runs.filter((r) => r.map === map && fin(r));
    const m = median(all.map((r) => r.time));
    for (const r of all) if (r.time > m * 1.35) slow.push([r.time / m, r]);
  }
  slow.sort((a, b) => b[0] - a[0]);
  say(`Slow finishes (> 1.35x map median): ${slow.length}${slow.length ? `; worst ${slow.slice(0, top).map(([k, r]) => `${r.map}/${shortBuildName(r.build)}/s${r.seed} ${fmt(k, 2)}x`).join(', ')}` : ''}`);
  const air = [...data.runs].sort((a, b) => (b.longestAirSec || 0) - (a.longestAirSec || 0)).slice(0, 5);
  say(`Longest flights: ${air.map((r) => `${r.map}/${shortBuildName(r.build)}/s${r.seed} ${fmt(r.longestAirSec, 2)}s`).join(', ')}`);
  say('');

  // 4. Dominance: A dominates B if A costs no more, finishes every map B finishes as often, and is
  // faster (median) on every map both finish.
  const dom = [];
  for (const a of buildIds) for (const b of buildIds) {
    if (a === b || data.builds[a].cost > data.builds[b].cost) continue;
    let better = 0;
    let ok = true;
    for (const map of maps) {
      const ra = runsBy.get(`${map}|${a}`) || [];
      const rb = runsBy.get(`${map}|${b}`) || [];
      const fa = ra.filter(fin).length;
      const fb = rb.filter(fin).length;
      if (fa < fb) { ok = false; break; }
      const ta = median(ra.filter(fin).map((r) => r.time));
      const tb = median(rb.filter(fin).map((r) => r.time));
      if (ta != null && tb != null) {
        if (ta > tb) { ok = false; break; }
        if (ta < tb) better += 1;
      } else if (fa > fb) better += 1;
    }
    if (ok && better > 0) dom.push(`${a} ($${data.builds[a].cost}) dominates ${b} ($${data.builds[b].cost}) on ${better}/${maps.length} maps`);
  }
  say(`Dominated builds: ${dom.length ? '' : 'none'}`);
  for (const d of dom) say(`  ${d}`);

  console.log(lines.join('\n'));
}

if (args.worker) await worker();
else await main();
