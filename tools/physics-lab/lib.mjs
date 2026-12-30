// Shared helpers for the headless physics lab.
//
// loadSim(root) imports the simulation from any checkout of this repo, so exactly the same
// measurement code can run against a frozen legacy commit and against the working tree.

import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { REFERENCE_TEMPLATES } from './reference-builds.mjs';

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const DT = 1 / 60;
const STRANDED_TICKS = 60 * 30; // no progress for 30 s

export async function loadSim(root = REPO_ROOT) {
  const from = (rel) => import(pathToFileURL(path.join(root, rel)).href);
  const [config, physics, parts, templates, trackData, raceSim, ai, loader, room] = await Promise.all([
    from('public/src/config.js'),
    from('public/src/physics.js'),
    from('public/src/parts-data.js'),
    from('public/src/vehicle-templates.js'),
    from('public/src/track-data.js'),
    from('public/src/race-sim.js'),
    from('public/src/ai.js'),
    from('server/track-loader.mjs'),
    from('server/race-room-core.mjs'),
  ]);
  return { root, config, physics, parts, templates, trackData, raceSim, ai, loader, room };
}

export function neutralInput(over = null) {
  return {
    throttle: 0, brake: 0, reverse: false, steer: 0, lean: 0, drift: false, boost: false,
    shiftUp: false, shiftDown: false, toggle4wd: false, ...over,
  };
}

/** Infinite strip running along +x. `height(x, y)` and `surface(x, y)` are analytic. */
export function makeStrip({ surface = 'PAVEMENT', height = () => 0, isRain = false } = {}) {
  const surfaceAt = typeof surface === 'function' ? surface : () => surface;
  return {
    isRain,
    collidableScenery: [],
    branches: [],
    getSurfaceAt: surfaceAt,
    getHeightAt: height,
    getTerrainHeightAt: height,
    getSlopeAlong: (x, y, fx, fy, step = 3) =>
      (height(x + fx * step, y + fy * step) - height(x - fx * step, y - fy * step)) / (2 * step),
    findClosestSpline: () => ({ index: 0, t: 0.5, lateral: 0, point: { tx: 1, ty: 0, x: 0, y: 0 } }),
  };
}

/** The car every new player starts with: cheapest LOW part in each required slot. */
export function starterBuild({ parts }) {
  const installed = {};
  for (const slot of parts.REQUIRED_SLOTS) {
    const cheapest = parts.getPartsForSlot(slot.key).reduce((a, b) => (b.baseCost < a.baseCost ? b : a));
    installed[slot.key] = { uid: `starter_${slot.key}`, partId: cheapest.id, quality: 'LOW', broken: false };
  }
  return { id: 'starter', name: 'STARTER', chassisId: 'suv_4dr', chassisQuality: 'LOW', parts: installed };
}

/**
 * Every build the lab knows by name: the starter, all shared templates, and each template in the
 * other two qualities ('ai_teal@LOW', 'ai_teal@HIGH'). `reference: true` adds the frozen builds of
 * the c89c504 baseline, unless this checkout still ships them itself.
 */
export function labBuilds(sim, { reference = false } = {}) {
  const { getAllTemplates, instantiateTemplateBuild } = sim.templates;
  const out = { starter: starterBuild(sim) };
  for (const tpl of getAllTemplates()) out[tpl.id] = instantiateTemplateBuild(tpl);
  for (const tpl of getAllTemplates()) {
    for (const quality of ['LOW', 'STANDARD', 'HIGH']) {
      if (quality !== (tpl.quality || 'STANDARD')) out[`${tpl.id}@${quality}`] = instantiateTemplateBuild(tpl, quality);
    }
  }
  if (reference) for (const tpl of REFERENCE_TEMPLATES) out[tpl.id] ??= instantiateTemplateBuild(tpl);
  for (const [id, build] of Object.entries(out)) {
    if (!sim.parts.CHASSIS_CATALOG[build.chassisId]) throw new Error(`Build ${id}: unknown chassisId ${build.chassisId}`);
  }
  return out;
}

/** Put a real build on a strip, rolling at `speed` along +x. */
export function spawnOnStrip(sim, build, strip, { speed = 0, gear = 1, transmission = null, seed = 1, lab = null } = {}) {
  const stats = sim.parts.computeBuildStats(build);
  // `lab` (P/T/mass scales, stat-mapping tuning) is understood by physics v5 and ignored by legacy.
  const spec = sim.config.applyBuildToSpec(sim.config.VEHICLES[0], stats, lab);
  const mode = transmission || spec.transmissionMode;
  const racer = sim.physics.createRacer(
    mode === 'MANUAL' ? { ...spec, maxGears: 5 } : spec,
    { x: 0, y: 0, heading: 0, t: 0.5 }, true, 0, strip.getHeightAt(0, 0), mode, { build, seed }
  );
  racer.vx = speed;
  racer.speed = speed;
  racer.gear = gear;
  racer.startedRace = true;
  return { racer, stats, spec };
}

export function stepOnStrip(sim, racer, strip, input, tick) {
  sim.physics.stepRacerPhysics(racer, neutralInput(input), strip, DT, tick * DT, [], 3, false);
}

const DOWNSHIFT_RPM = [0, 0, 0.34, 0.42, 0.54, 0.64]; // just above each gear's bog-wear threshold

/**
 * A competent human on a manual gearbox: shift up before redline, down before the engine bogs.
 * The starter car is a 5-speed manual and the race AI never shifts, so without this every
 * manual build would be measured in first gear. No effect on automatics.
 */
export function withManualShifts(racer, input) {
  if (racer.transmission !== 'MANUAL') return input;
  // Asked to reverse: physics has no reverse input, so a manual driver shifts down into R and uses
  // the throttle there (Brake on a manual only brakes).
  if (input.reverse) {
    if (racer.gear === 0) return { ...input, throttle: Math.max(input.throttle || 0, input.brake || 0), brake: 0 };
    const out = { ...input, throttle: 0 };
    return racer.shiftCooldown > 0 ? out : { ...out, shiftDown: true };
  }
  if (racer.shiftCooldown > 0) return input;
  const forward = !input.reverse && input.throttle > 0;
  if (racer.gear === 0) return forward ? { ...input, shiftUp: true } : input;
  if (racer.rpm > 0.9 && racer.gear < racer.maxGears) return { ...input, shiftUp: true };
  if (racer.gear > 1 && racer.rpm < DOWNSHIFT_RPM[racer.gear]) return { ...input, shiftDown: true };
  return input;
}

/** Digest of motion only (no internal field names), so it is comparable between code versions. */
export class MotionDigest {
  constructor() {
    this.hash = crypto.createHash('sha1');
    this.buf = new Float64Array(8);
  }

  add(racers) {
    const q = (v) => Math.round((Number(v) || 0) * 1e6) / 1e6 + 0;
    for (const r of racers) {
      this.buf.set([q(r.x), q(r.y), q(r.z), q(r.vx), q(r.vy), q(r.vz), q(r.heading), q(r.integrity)]);
      this.hash.update(new Uint8Array(this.buf.buffer));
    }
  }

  hex() {
    return this.hash.digest('hex').slice(0, 16);
  }
}

/**
 * Drive one race with the AI at P1's wheel through the same input path a human uses.
 * Returns the outcome plus a motion digest; `onTick(sim, tick)` can observe.
 */
export function runAiRace(sim, { build, mapId, includeAI = false, seed = 7, isRain = false, maxTicks = 60 * 420, onTick = null }) {
  const { raceSim, ai, loader } = sim;
  const track = loader.loadServerTrack(mapId, isRain);
  const descriptor = raceSim.buildRaceDescriptor({
    mode: includeAI ? 'TOURNAMENT' : 'TIME_TRIAL',
    mapId, weather: isRain ? 'rain' : 'clear', isRain, includeAI, seed, p1Build: build,
  });
  const state = raceSim.createRaceSimulation(descriptor, track);
  if (!state.ok) throw new Error(`${mapId}: ${state.error}`);
  ai.initAIProfile(state.p1, 0, 1.0, seed);

  const digest = new MotionDigest();
  const p1 = state.p1;
  const air = { jumps: 0, longest: 0 };
  let wasAir = false;
  let integrityLost = 0;
  let lastIntegrity = p1.integrity;
  let topSpeed = 0;
  let bestProgress = -Infinity;
  let bestProgressTick = 0;
  let stranded = false;
  const particles = [];
  while (state.tick < maxTicks && !state.racers.every((r) => r.finished || r.exploded)) {
    particles.length = 0;
    const p1Input = p1.finished
      ? null
      : raceSim.normalizeRaceInput(withManualShifts(p1, ai.computeAIInput(p1, track, state.racers, p1, DT, state.totalLaps, state.boulders)));
    raceSim.stepRaceSimulation(state, { p1Input, isRacing: true, particles });
    digest.add(state.racers);
    if (!p1.finished) {
      if (p1.airborne && !wasAir) air.jumps += 1;
      if (p1.airborne) air.longest = Math.max(air.longest, p1.airTime);
      wasAir = p1.airborne;
      topSpeed = Math.max(topSpeed, p1.speed);
      if (p1.integrity < lastIntegrity) integrityLost += lastIntegrity - p1.integrity;
      lastIntegrity = p1.integrity;
      // A human-slot car never auto-forfeits; without this a dead engine would idle to maxTicks.
      if (p1.totalProgress > bestProgress + 1e-3) {
        bestProgress = p1.totalProgress;
        bestProgressTick = state.tick;
      } else if (state.tick - bestProgressTick > STRANDED_TICKS) {
        stranded = true;
        break;
      }
    }
    if (onTick) onTick(state, state.tick);
  }
  return {
    finished: Boolean(p1.finished && !p1.exploded),
    time: p1.finished && !p1.exploded ? p1.finishTime : null,
    dnf: p1.exploded ? (p1.dnfReason || 'unknown') : (p1.finished ? null : (stranded ? 'stranded' : 'timeout')),
    progressLaps: p1.totalProgress,
    ticks: state.tick,
    integrityLost,
    brokenParts: p1.brokenPartUids.length,
    jumps: air.jumps,
    longestAirSec: air.longest,
    topSpeed,
    order: [...state.sorted].map((r) => ({ id: r.id, body: r.body, finished: Boolean(r.finished && !r.exploded), time: r.finished && !r.exploded ? r.finishTime : null })),
    digest: digest.hex(),
  };
}

export function round(v, digits = 3) {
  if (v == null || !Number.isFinite(v)) return null;
  const k = 10 ** digits;
  return Math.round(v * k) / k;
}

export function parseArgs(argv = process.argv.slice(2)) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) { out._.push(argv[i]); continue; }
    const key = argv[i].slice(2);
    const next = argv[i + 1];
    if (next == null || next.startsWith('--')) out[key] = true;
    else { out[key] = next; i++; }
  }
  return out;
}
