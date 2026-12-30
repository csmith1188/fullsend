// AI lab: seeded, headless AI races that measure how bots actually drive, not only how fast.
//
//   node tools/ai-lab/run.mjs                                   Velocity Flats + Ridge, the 8 templates, solo, 3 seeds
//   node tools/ai-lab/run.mjs --maps branch --mode field        every branch map, mixed-class field with collisions
//   node tools/ai-lab/run.mjs --builds ai_magenta@LOW,ai_teal --seeds 1,2,3,4,5
//   options: --maps <ids|branch|all>  --builds <templateId[@QUALITY],...>  --seeds 1,2,3
//            --mode solo|field (solo: every build alone; field: all builds on one grid, collisions on)
//            --copies N (field mode: each build N times, for matched-bot fields)
//            --difficulty 1.0  --laps N  --rain  --out file.json  --src <checkout>  --quiet
//            --weather clear|rain|storm|snow|snowstorm  (race weather; snow freezes water, a snowstorm turns ground to mud)
//            --tiers  (field mode: bots on the race skill tiers, rotated by seed, instead of all on slot 2)
//            --baseline  (write tools/ai-lab/baselines/<commit>-<mode>[-<tag>].json)  --tag name
//            --compare <file.json>  (print this run's summary next to a stored one)
//
// Per racer and per branch section (the stretch of main road a branch bypasses, timed from the
// fork to the merge whichever way the car goes) it records: which route the AI decided on, which
// corridor the car was really in at mid-section, the route cost the AI predicted at the fork
// against the time and damage the section really took, surface occupancy, how much of the time a
// Dirt Track groove was available in the legal corridor and the car was on it, frames outside every
// legal corridor (not distance from the centreline), boost time and wear, damage by cause, stall
// recoveries, pit healing, in field mode ram commitments, rams that reached their target and contact
// damage dealt and taken, the result, the AI's tick cost and a motion digest (same seed and code =
// same digest; a behaviour-neutral change must keep it).

import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';
import { MotionDigest, parseArgs, round } from '../physics-lab/lib.mjs';
import { REFERENCE_TEMPLATES } from '../physics-lab/reference-builds.mjs';
import { TEMPLATE_BUILDS } from '../physics-lab/targets.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..', '..');
const DT = 1 / 60;
const PROBE_EVERY = 3;            // ticks between corridor / groove probes
const STRANDED_TICKS = 60 * 30;   // no progress for 30 s
const DEFAULT_BUILDS = TEMPLATE_BUILDS;
const DEFAULT_MAPS = ['velocity-flats', 'velocity-ridge'];

const args = parseArgs();
const root = args.src ? path.resolve(args.src) : REPO_ROOT;

async function loadLab(rootDir) {
  const from = (rel) => import(pathToFileURL(path.join(rootDir, rel)).href);
  const [config, parts, templates, trackData, physics, ai, worldStep, damage, loader] = await Promise.all([
    from('public/src/config.js'),
    from('public/src/parts-data.js'),
    from('public/src/vehicle-templates.js'),
    from('public/src/track-data.js'),
    from('public/src/physics.js'),
    from('public/src/ai.js'),
    from('public/src/sim/world-step.js'),
    from('public/src/sim/damage-model.js'),
    from('server/track-loader.mjs'),
  ]);
  let trace = null;
  try { trace = await from('public/src/ai/trace.js'); } catch { /* older checkout */ }
  return { config, parts, templates, trackData, physics, ai, worldStep, damage, loader, trace };
}

function gitCommit(dir) {
  try { return execSync('git rev-parse --short HEAD', { cwd: dir }).toString().trim(); } catch { return 'unknown'; }
}
function gitDirty(dir) {
  try { return execSync('git status --porcelain', { cwd: dir }).toString().trim().length > 0; } catch { return false; }
}

const forwardDeltaT = (a, b) => {
  let d = b - a;
  if (d < -0.5) d += 1;
  else if (d > 0.5) d -= 1;
  return d;
};

function surfaceNames(SURFACE_TYPES) {
  const out = {};
  for (const [name, id] of Object.entries(SURFACE_TYPES)) out[id] = name;
  return out;
}

function parseBuildSpec(lab, token) {
  const [id, quality] = token.split('@');
  // The frozen reference builds stay loadable by name, so runs can be compared with the stored baselines.
  const tpl = lab.templates.getTemplateById(id) || REFERENCE_TEMPLATES.find((t) => t.id === id);
  if (!tpl) throw new Error(`Unknown template ${id}`);
  const build = lab.templates.instantiateTemplateBuild(tpl, quality || null);
  return { key: token, id, quality: quality || tpl.quality || 'STANDARD', chassisId: tpl.chassisId, build };
}

/** Legal corridor half-width at a guide point (wall offset), with the map/branch default. */
function wallOffsetAt(point, fallback) {
  return point && Number.isFinite(point.wallOffset) ? point.wallOffset : fallback;
}

/**
 * Is a Dirt Track groove inside the legal corridor across the guide point nearest the car, and how
 * far (wu, across the road) is the car from the nearest groove cell?
 */
function grooveAcross(track, SURFACE_TYPES, pt, wallOff, carLat) {
  const reach = Math.max(4, wallOff - 5);
  let nearest = Infinity;
  for (let l = -reach; l <= reach; l += 2) {
    if (track.getSurfaceAt(pt.x + pt.nx * l, pt.y + pt.ny * l) === SURFACE_TYPES.DIRT_TRACK) {
      nearest = Math.min(nearest, Math.abs(l - carLat));
    }
  }
  return nearest;
}

function runOne(lab, { mapId, entries, seed, mode, difficulty, laps, isRain, weather = null, tiers = false }) {
  const { config, parts, trackData, physics, ai, worldStep, damage, loader } = lab;
  const { SURFACE_TYPES } = trackData;
  const names = surfaceNames(SURFACE_TYPES);
  const track = loader.loadServerTrack(mapId, isRain, weather);
  // Older checkouts (--src) have no weather: their loader ignores it and their Track has no setWeather.
  if (weather && typeof track.setWeather === 'function') track.setWeather(weather);
  const mapDef = track.mapDef;
  const totalLaps = laps || mapDef.laps || 3;
  const field = mode === 'field';
  const grid = track.getStartGrid(field ? entries.length : 1);
  const mainWallDefault = mapDef.wallOffset || 76;
  const branches = track.branches || [];

  const makeRacer = (entry, idx) => {
    const slot = field ? grid[idx] : grid[0];
    const stats = parts.computeBuildStats(entry.build);
    const spec = config.applyBuildToSpec(config.VEHICLES[0], stats);
    const z = physics.restingHeightAt ? physics.restingHeightAt(track, slot.x, slot.y, slot.heading) : track.getHeightAt(slot.x, slot.y);
    const racer = physics.createRacer(spec, slot, false, idx, z, 'AUTO', { build: entry.build, baseSpec: config.VEHICLES[0], seed });
    racer.id = `AI${idx + 1}`;
    racer.isPlayer = false;
    racer.isHuman = false;
    racer.playerNum = 0;
    racer.surface = track.getSurfaceAt(slot.x, slot.y);
    // Every bot on the neutral skill tier (slot 2) so grid order never biases a comparison; the
    // grid lane is still its own. --tiers: the race skill tiers, rotated by seed so no build keeps
    // the same tier.
    ai.initAIProfile(racer, (field && tiers) ? ((idx + seed) % 7) + 1 : 2, difficulty, seed + idx);
    racer.ai.preferredLane = field ? (slot.lane || 0) : 0;
    racer.ai.currentLane = racer.ai.preferredLane;
    return racer;
  };

  const racers = entries.map(makeRacer);
  const sharedBoulders = physics.spawnTrackBoulders(track, seed);
  const ownBoulders = racers.map(() => (field ? sharedBoulders : physics.spawnTrackBoulders(track, seed)));

  const stat = racers.map((r, idx) => ({
    key: entries[idx].key,
    chassisId: entries[idx].chassisId,
    surfaceFrames: {},
    frames: 0,
    offCorridorProbes: 0,
    probes: 0,
    boostFrames: 0,
    driftFrames: 0,
    brakeFrames: 0,
    boostWhileBraking: 0,
    // Techniques: boost and slide at once, handbrake held (any drivetrain), time on each technique.
    boostDriftFrames: 0,
    driftInputFrames: 0,
    techniqueFrames: {},
    techniqueStarts: {},
    prevTechnique: '',
    damageByCause: {},
    pitHeal: 0,
    stallRecoveries: 0,
    runups: 0,
    aiMs: 0,
    aiCalls: 0,
    lapTimes: [],
    sections: [],
    open: branches.map(() => null),
    lastLap: 1,
    lapStart: 0,
    prevT: r.trackT,
    prevIntegrity: r.integrity,
    prevRecovery: 0,
    prevRunup: 0,
    bestProgress: -Infinity,
    bestTick: 0,
    stranded: false,
    // Traffic (field mode): ram commitments, the ones that reached contact with their target, and
    // contact damage this car dealt to others.
    ramCommits: 0,
    ramContacts: 0,
    contactDealt: 0,
    prevRamTarget: '',
  }));
  const byRacer = new Map(racers.map((r, i) => [r, i]));
  const digest = new MotionDigest();

  damage.setDamageObserver((racer, cause, amount) => {
    const i = byRacer.get(racer);
    if (i === undefined) return;
    const s = stat[i];
    s.damageByCause[cause] = (s.damageByCause[cause] || 0) + amount;
    // Section damage is what the route itself costs (terrain, landings, impacts); boost and drift
    // wear are the driver's spending, kept apart so it compares with the route prediction.
    const spend = cause === 'boost' || cause === 'drift';
    for (const sec of s.open) {
      if (!sec) continue;
      if (spend) sec.spend += amount;
      else sec.damage += amount;
    }
  });

  let tick = 0;
  let raceTime = 0;
  const maxTicks = 60 * 60 * Math.max(4, totalLaps * 2.5);
  const lastInput = new Map();
  try {
    while (tick < maxTicks && !racers.every((r, i) => r.finished || r.exploded || stat[i].stranded)) {
      tick += 1;
      raceTime += DT;
      if (lab.trace && lab.trace.setAITraceTick) lab.trace.setAITraceTick(tick);
      const inputFor = (r) => {
        const i = byRacer.get(r);
        if (r.finished || r.exploded || stat[i].stranded) return null;
        const visible = field ? racers : [r];
        const t0 = performance.now();
        const input = ai.computeAIInput(r, track, visible, null, DT, totalLaps, ownBoulders[i]);
        stat[i].aiMs += performance.now() - t0;
        stat[i].aiCalls += 1;
        lastInput.set(r, input);
        return input;
      };
      if (field) {
        const contacts = [];
        worldStep.stepWorld({ racers, track, boulders: sharedBoulders, raceTime, totalLaps }, inputFor, { dt: DT, particles: [], collisionEvents: contacts });
        for (const ev of contacts) {
          const ia = byRacer.get(ev.a);
          const ib = byRacer.get(ev.b);
          if (ia !== undefined) stat[ia].contactDealt += ev.dmgB || 0;
          if (ib !== undefined) stat[ib].contactDealt += ev.dmgA || 0;
          for (const [me, other] of [[ev.a, ev.b], [ev.b, ev.a]]) {
            const im = byRacer.get(me);
            if (im !== undefined && stat[im].prevRamTarget && String(other.id) === stat[im].prevRamTarget) stat[im].ramContacts += 1;
          }
        }
        racers.forEach((r, i) => {
          const tgt = (r.ai && r.ai.ramTarget) || '';
          if (tgt && tgt !== stat[i].prevRamTarget) stat[i].ramCommits += 1;
          stat[i].prevRamTarget = tgt;
        });
      } else {
        racers.forEach((r, i) => {
          worldStep.stepWorld({ racers: [r], track, boulders: ownBoulders[i], raceTime, totalLaps }, inputFor, { dt: DT, particles: [], collide: false });
        });
      }
      digest.add(racers);

      racers.forEach((r, i) => {
        const s = stat[i];
        if (r.finished || r.exploded || s.stranded) {
          for (let b = 0; b < s.open.length; b++) s.open[b] = null;
          return;
        }
        const input = lastInput.get(r) || {};
        s.frames += 1;
        const sn = names[r.surface] || String(r.surface);
        s.surfaceFrames[sn] = (s.surfaceFrames[sn] || 0) + 1;
        if (r.manualBoosting) s.boostFrames += 1;
        if (r.wasDrifting) s.driftFrames += 1;
        if (input.brake > 0.05) s.brakeFrames += 1;
        if (input.drift) s.driftInputFrames += 1;
        if (input.drift && r.manualBoosting) s.boostDriftFrames += 1;
        const tech = (r.ai && r.ai.manType) || '';
        if (tech) {
          s.techniqueFrames[tech] = (s.techniqueFrames[tech] || 0) + 1;
          if (tech !== s.prevTechnique) s.techniqueStarts[tech] = (s.techniqueStarts[tech] || 0) + 1;
        }
        s.prevTechnique = tech;
        if (input.boost && (input.brake > 0.05 || input.reverse)) s.boostWhileBraking += 1;
        if (r.integrity > s.prevIntegrity && r.surface === SURFACE_TYPES.PIT_STRIP) s.pitHeal += r.integrity - s.prevIntegrity;
        s.prevIntegrity = r.integrity;
        const rec = r.ai ? r.ai.recoveryTimer || 0 : 0;
        if (rec > 0 && s.prevRecovery <= 0) s.stallRecoveries += 1;
        s.prevRecovery = rec;
        const ru = r.ai ? r.ai.reverseRunupTimer || 0 : 0;
        if (ru > 0 && s.prevRunup <= 0) s.runups += 1;
        s.prevRunup = ru;

        if (r.lap > s.lastLap) {
          s.lapTimes.push(round(raceTime - s.lapStart, 3));
          s.lapStart = raceTime;
          s.lastLap = r.lap;
        }
        if (r.totalProgress > s.bestProgress + 1e-3) {
          s.bestProgress = r.totalProgress;
          s.bestTick = tick;
        } else if (tick - s.bestTick > STRANDED_TICKS) {
          s.stranded = true;
        }

        const probe = tick % PROBE_EVERY === 0;
        let mainNear = null;
        if (probe) {
          s.probes += 1;
          mainNear = track.findClosestSpline(r.x, r.y, r.splineIdx);
          let legal = mainNear.dist <= wallOffsetAt(mainNear.point, mainWallDefault) + 6;
          for (let b = 0; !legal && b < branches.length; b++) {
            const bc = track.findClosestBranchPoint(branches[b], r.x, r.y);
            if (bc.dist <= wallOffsetAt(bc.point, branches[b].wallOffset) + 6) legal = true;
          }
          if (!legal && !r.airborne) s.offCorridorProbes += 1;
        }

        // Branch sections: from the fork to the merge, whichever way the car goes.
        const t = r.trackT;
        branches.forEach((br, b) => {
          const d = forwardDeltaT(br.entryT, t);
          const dPrev = forwardDeltaT(br.entryT, s.prevT);
          let sec = s.open[b];
          if (!sec && r.startedRace && d >= 0 && d < 0.02 && dPrev < 0) {
            const pred = ai.evaluateBranchDesirability(r, track, br, ownBoulders[i], 0);
            const key = `${r.lap}:${b}`;
            sec = {
              branch: b,
              lap: r.lap,
              start: raceTime,
              damage: 0,
              spend: 0,
              aiTake: r.ai && r.ai.branchDecisions ? Boolean(r.ai.branchDecisions[key]) : null,
              predTake: Boolean(pred.take),
              predDelta: round(pred.deltaSec, 3),
              predBranch: pred.branchDetail ? { time: pred.branchDetail.time, stall: pred.branchDetail.stall, dmg: round(pred.branchDetail.routeDamage + pred.branchDetail.boulderDamage, 2), cost: round(pred.branchCost, 2) } : null,
              predMain: pred.mainDetail ? { time: pred.mainDetail.time, stall: pred.mainDetail.stall, dmg: round(pred.mainDetail.routeDamage + pred.mainDetail.boulderDamage, 2), cost: round(pred.mainCost, 2) } : null,
              branchTerrain: pred.branchTerrainClass,
              mainTerrain: pred.mainTerrainClass,
              intendedAtMid: null,
              routeAtMid: null,
              surfaceFrames: {},
              grooveAvail: 0,
              grooveOn: 0,
              grooveMissSum: 0,
              boostFrames: 0,
            };
            s.open[b] = sec;
          }
          if (!sec) return;
          if (d < -0.01) { s.open[b] = null; return; }               // went backwards out of it
          if (d > br.mainSpanT) {                                     // past the merge
            s.sections.push({
              branch: sec.branch,
              lap: sec.lap,
              time: round(raceTime - sec.start, 3),
              damage: round(sec.damage, 2),
              spend: round(sec.spend, 2),
              route: sec.routeAtMid,
              intended: sec.intendedAtMid,
              aiTake: sec.aiTake,
              predTake: sec.predTake,
              predDelta: sec.predDelta,
              predBranch: sec.predBranch,
              predMain: sec.predMain,
              branchTerrain: sec.branchTerrain,
              mainTerrain: sec.mainTerrain,
              surfaceFrames: sec.surfaceFrames,
              grooveAvail: sec.grooveAvail,
              grooveOn: sec.grooveOn,
              grooveMiss: sec.grooveAvail - sec.grooveOn > 0 ? round(sec.grooveMissSum / (sec.grooveAvail - sec.grooveOn), 1) : 0,
              boostSec: round(sec.boostFrames * DT, 2),
            });
            s.open[b] = null;
            return;
          }
          sec.surfaceFrames[sn] = (sec.surfaceFrames[sn] || 0) + 1;
          if (r.manualBoosting) sec.boostFrames += 1;
          if (sec.routeAtMid === null && d >= br.mainSpanT * 0.5) {
            const bc = track.findClosestBranchPoint(br, r.x, r.y);
            const mc = mainNear || track.findClosestSpline(r.x, r.y, r.splineIdx);
            // Inside both roads (a branch that runs within the main road's width, like a groove
            // through a wide dirt section) the corridor is shared, not one or the other.
            const inBranch = bc.dist <= (Number.isFinite(bc.point.halfWidth) ? bc.point.halfWidth : br.halfWidth);
            const inMain = mc.dist <= (Number.isFinite(mc.point.halfWidth) ? mc.point.halfWidth : (mapDef.trackHalfWidth || 44));
            sec.routeAtMid = inBranch && inMain ? 'shared' : (bc.dist < mc.dist ? 'branch' : 'main');
            sec.intendedAtMid = r.ai && r.ai.activeBranchIdx === b ? 'branch' : 'main';
          }
          if (probe) {
            // The corridor the car is in now: the branch if it is nearer, else the main road.
            const bc = track.findClosestBranchPoint(br, r.x, r.y);
            const mc = mainNear || track.findClosestSpline(r.x, r.y, r.splineIdx);
            const onBranch = bc.dist < mc.dist;
            const pt = onBranch ? bc.point : mc.point;
            const wo = onBranch ? wallOffsetAt(bc.point, br.wallOffset) : wallOffsetAt(mc.point, mainWallDefault);
            const lat = onBranch ? bc.lateral : mc.lateral;
            const miss = grooveAcross(track, SURFACE_TYPES, pt, wo, Number.isFinite(lat) ? lat : 0);
            if (miss < Infinity) {
              sec.grooveAvail += 1;
              if (r.surface === SURFACE_TYPES.DIRT_TRACK) sec.grooveOn += 1;
              else sec.grooveMissSum += miss;
            }
          }
        });
        s.prevT = t;
      });
    }
  } finally {
    damage.setDamageObserver(null);
  }

  const runDigest = digest.hex();
  return racers.map((r, i) => {
    const s = stat[i];
    const total = Math.max(1, s.frames);
    const share = {};
    for (const [k, v] of Object.entries(s.surfaceFrames)) share[k] = round(v / total, 3);
    const dmg = {};
    for (const [k, v] of Object.entries(s.damageByCause)) dmg[k] = round(v, 2);
    return {
      map: mapId,
      seed,
      mode,
      build: s.key,
      chassisId: s.chassisId,
      finished: Boolean(r.finished && !r.exploded),
      time: r.finished && !r.exploded ? round(r.finishTime, 3) : null,
      dnf: r.exploded ? (r.dnfReason || 'exploded') : (r.finished ? null : (s.stranded ? 'stranded' : 'timeout')),
      progress: round(r.totalProgress, 3),
      lapTimes: s.lapTimes,
      integrityEnd: round(r.integrity, 1),
      surfaceShare: share,
      offCorridorShare: round(s.offCorridorProbes / Math.max(1, s.probes), 4),
      boostSec: round(s.boostFrames * DT, 2),
      driftSec: round(s.driftFrames * DT, 2),
      driftInputSec: round(s.driftInputFrames * DT, 2),
      boostDriftSec: round(s.boostDriftFrames * DT, 2),
      techniqueSec: Object.fromEntries(Object.entries(s.techniqueFrames).map(([k, v]) => [k, round(v * DT, 2)])),
      techniqueStarts: s.techniqueStarts,
      brakeSec: round(s.brakeFrames * DT, 2),
      boostWhileBrakingFrames: s.boostWhileBraking,
      damageByCause: dmg,
      pitHeal: round(s.pitHeal, 1),
      stallRecoveries: s.stallRecoveries,
      runups: s.runups,
      ramCommits: s.ramCommits,
      ramContacts: s.ramContacts,
      contactDealt: round(s.contactDealt, 1),
      aiUsPerCall: round((s.aiMs * 1000) / Math.max(1, s.aiCalls), 1),
      sections: s.sections,
      runDigest,
    };
  });
}

// --- summary --------------------------------------------------------------------------------------

const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const sd = (xs) => {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1));
};

function summarize(rows) {
  const groups = new Map();
  for (const r of rows) {
    const k = `${r.map}|${r.build}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  }
  const out = [];
  for (const [k, rs] of groups) {
    const [map, build] = k.split('|');
    const times = rs.filter((r) => r.finished).map((r) => r.time);
    const secs = rs.flatMap((r) => r.sections);
    const byBranch = {};
    for (const sc of secs) {
      const b = (byBranch[sc.branch] ??= { n: 0, aiTake: 0, onBranch: 0, shared: 0, entryFail: 0, grooveAvail: 0, grooveOn: 0, time: [], predErr: [], dmg: [], predDmgErr: [], boost: [] });
      b.n += 1;
      if (sc.intended === 'branch') b.aiTake += 1;
      if (sc.route === 'branch') b.onBranch += 1;
      if (sc.route === 'shared') b.shared += 1;
      else if (sc.intended !== sc.route) b.entryFail += 1;
      b.grooveAvail += sc.grooveAvail;
      b.grooveOn += sc.grooveOn;
      b.time.push(sc.time);
      b.dmg.push(sc.damage);
      b.boost.push(sc.boostSec);
      const taken = sc.route === 'shared' ? sc.intended : sc.route;
      const p = taken === 'branch' ? sc.predBranch : sc.predMain;
      if (p) {
        b.predErr.push(sc.time - (p.time + p.stall));
        b.predDmgErr.push(sc.damage - p.dmg);
      }
    }
    const branchSummary = {};
    for (const [bi, b] of Object.entries(byBranch)) {
      branchSummary[bi] = {
        sections: b.n,
        aiTakeRate: round(b.aiTake / b.n, 2),
        onBranchRate: round(b.onBranch / b.n, 2),
        entryMismatch: b.entryFail,
        sharedCorridor: b.shared,
        grooveRetention: b.grooveAvail > 0 ? round(b.grooveOn / b.grooveAvail, 3) : null,
        timeMean: round(mean(b.time), 2),
        predTimeErrMean: round(mean(b.predErr), 2),
        dmgMean: round(mean(b.dmg), 2),
        predDmgErrMean: round(mean(b.predDmgErr), 2),
        boostSecMean: round(mean(b.boost), 2),
      };
    }
    const dmgCauses = {};
    for (const r of rs) for (const [c, v] of Object.entries(r.damageByCause)) dmgCauses[c] = (dmgCauses[c] || 0) + v / rs.length;
    for (const c of Object.keys(dmgCauses)) dmgCauses[c] = round(dmgCauses[c], 1);
    out.push({
      map,
      build,
      runs: rs.length,
      finishRate: round(times.length / rs.length, 2),
      timeMean: round(mean(times), 2),
      timeSd: round(sd(times), 2),
      dnf: rs.filter((r) => r.dnf).map((r) => r.dnf),
      offCorridorShare: round(mean(rs.map((r) => r.offCorridorShare)), 4),
      boostSec: round(mean(rs.map((r) => r.boostSec)), 1),
      boostWhileBrakingFrames: rs.reduce((a, r) => a + r.boostWhileBrakingFrames, 0),
      stallRecoveries: round(mean(rs.map((r) => r.stallRecoveries)), 1),
      ramCommits: round(mean(rs.map((r) => r.ramCommits || 0)), 1),
      ramContacts: round(mean(rs.map((r) => r.ramContacts || 0)), 1),
      contactDealt: round(mean(rs.map((r) => r.contactDealt || 0)), 1),
      contactTaken: round(mean(rs.map((r) => (r.damageByCause && r.damageByCause.vehicle) || 0)), 1),
      integrityEnd: round(mean(rs.map((r) => r.integrityEnd)), 1),
      aiUsPerCall: round(mean(rs.map((r) => r.aiUsPerCall)), 1),
      damageByCause: dmgCauses,
      branches: branchSummary,
    });
  }
  return out;
}

function printSummary(summary, compareTo = null) {
  const cmp = new Map((compareTo || []).map((s) => [`${s.map}|${s.build}`, s]));
  const f = (v, w = 7) => String(v ?? '-').padStart(w);
  for (const s of summary) {
    const c = cmp.get(`${s.map}|${s.build}`);
    const vs = (a, b, d = 2) => (b == null || a == null ? f(a) : `${f(a)} (${b > a ? '' : '+'}${round(a - b, d)})`);
    console.log(`\n${s.map}  ${s.build}  runs ${s.runs}  finish ${s.finishRate}  time ${c ? vs(s.timeMean, c.timeMean) : f(s.timeMean)} ±${s.timeSd}`
      + `  boost ${s.boostSec}s  end int ${s.integrityEnd}  stalls ${s.stallRecoveries}  off-corridor ${s.offCorridorShare}  ai ${s.aiUsPerCall}us`
      + (s.boostWhileBrakingFrames ? `  BOOST+BRAKE frames ${s.boostWhileBrakingFrames}` : '')
      + (s.dnf.length ? `  DNF ${s.dnf.join(',')}` : ''));
    if (s.ramCommits || s.contactDealt || s.contactTaken) {
      console.log(`   traffic: ram commits ${s.ramCommits} (contact ${s.ramContacts})  contact damage dealt ${s.contactDealt} taken ${s.contactTaken}`);
    }
    console.log(`   damage ${Object.entries(s.damageByCause).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(', ')}`);
    for (const [bi, b] of Object.entries(s.branches)) {
      const cb = c && c.branches ? c.branches[bi] : null;
      console.log(`   br${bi}: AI take ${b.aiTakeRate}  on branch ${b.onBranchRate}  mismatch ${b.entryMismatch}/${b.sections}${b.sharedCorridor ? ` (shared ${b.sharedCorridor})` : ''}`
        + `  groove ${b.grooveRetention ?? '-'}${cb && cb.grooveRetention != null ? ` (was ${cb.grooveRetention})` : ''}`
        + `  time ${b.timeMean}${cb ? ` (was ${cb.timeMean})` : ''}  pred err ${b.predTimeErrMean}s  dmg ${b.dmgMean} (pred err ${b.predDmgErrMean})  boost ${b.boostSecMean}s`);
    }
  }
}

// --- main -----------------------------------------------------------------------------------------

async function main() {
  const lab = await loadLab(root);
  const { MAPS } = lab.trackData;
  let mapIds = args.maps ? String(args.maps).split(',') : DEFAULT_MAPS;
  if (args.maps === 'branch') mapIds = MAPS.filter((m) => (m.branches || []).length > 0).map((m) => m.id);
  if (args.maps === 'all') mapIds = MAPS.map((m) => m.id);
  const buildTokens = args.builds ? String(args.builds).split(',') : DEFAULT_BUILDS;
  const seeds = args.seeds ? String(args.seeds).split(',').map(Number) : [1, 2, 3];
  const mode = args.mode === 'field' ? 'field' : 'solo';
  const copies = Math.max(1, Number(args.copies) || 1);
  const difficulty = Number(args.difficulty) || 1.0;
  const laps = Number(args.laps) || 0;
  const weather = args.weather ? String(args.weather) : (args.rain ? 'rain' : 'clear');
  const isRain = Boolean(args.rain) || weather === 'rain' || weather === 'storm';
  const tiers = Boolean(args.tiers);

  const entries = buildTokens.flatMap((tok) => Array.from({ length: copies }, () => parseBuildSpec(lab, tok)));
  const rows = [];
  const t0 = Date.now();
  for (const mapId of mapIds) {
    for (const seed of seeds) {
      if (mode === 'field') {
        rows.push(...runOne(lab, { mapId, entries, seed, mode, difficulty, laps, isRain, weather, tiers }));
      } else {
        for (const entry of entries) rows.push(...runOne(lab, { mapId, entries: [entry], seed, mode, difficulty, laps, isRain, weather }));
      }
      if (!args.quiet) process.stdout.write(`  ${mapId} seed ${seed} done (${((Date.now() - t0) / 1000).toFixed(0)} s)\n`);
    }
  }
  const summary = summarize(rows);
  const report = {
    tool: 'ai-lab',
    commit: gitCommit(root),
    dirty: gitDirty(root),
    date: new Date().toISOString(),
    config: { maps: mapIds, builds: buildTokens, seeds, mode, copies, difficulty, laps: laps || 'map', isRain, weather, tiers },
    summary,
    rows,
  };
  let compare = null;
  if (args.compare) compare = JSON.parse(fs.readFileSync(path.resolve(String(args.compare)), 'utf8')).summary;
  printSummary(summary, compare);
  let out = args.out ? path.resolve(String(args.out)) : null;
  if (args.baseline) {
    const dir = path.join(HERE, 'baselines');
    fs.mkdirSync(dir, { recursive: true });
    out = path.join(dir, `${report.commit}-${mode}${weather !== 'clear' ? `-${weather}` : ''}${args.tag ? `-${args.tag}` : ''}.json`);
  }
  if (out) {
    fs.writeFileSync(out, `${JSON.stringify(report)}\n`);
    console.log(`\nwrote ${path.relative(process.cwd(), out)}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
