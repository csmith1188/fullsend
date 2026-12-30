// Runs one Rig Lab scenario through the real world tick (stepWorld) on an in-memory strip and
// records every tick for playback. Pure: the shared sim modules are passed in (`mods`), so the
// browser and tools/rig-lab/smoke.mjs run the same code.

import { deriveSpec } from './rig-params.mjs';

export const DT = 1 / 60;
// The strip lives well inside a large map so boulder and wall code that checks map bounds is happy.
export const STRIP_X0 = 200;
export const STRIP_Y0 = 1000;
const STRIP_W = 60000;
const STRIP_H = 2000;

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

/**
 * A duck-typed track (the members the racer step reads) over a course defined in course
 * coordinates: u along the strip from the start line, v across it (+v = right of travel).
 */
export function makeCourseStrip(course) {
  const surfaceAt = (x, y) => course.surface(x - STRIP_X0, y - STRIP_Y0);
  const heightAt = (x, y) => course.height(x - STRIP_X0, y - STRIP_Y0);
  return {
    isRain: false,
    width: STRIP_W,
    height: STRIP_H,
    collidableScenery: [],
    branches: [],
    getSurfaceAt: surfaceAt,
    getHeightAt: heightAt,
    getTerrainHeightAt: heightAt,
    getSlopeAlong: (x, y, fx, fy, step = 3) =>
      (heightAt(x + fx * step, y + fy * step) - heightAt(x - fx * step, y - fy * step)) / (2 * step),
    findClosestSpline: (x) => ({ index: 0, t: 0.5, lateral: 0, point: { tx: 1, ty: 0, x, y: STRIP_Y0 } }),
  };
}

export function neutralInput(over = null) {
  return {
    throttle: 0, brake: 0, reverse: false, steer: 0, lean: 0, drift: false, boost: false,
    shiftUp: false, shiftDown: false, toggle4wd: false, ...over,
  };
}

const DOWNSHIFT_RPM = [0, 0, 0.34, 0.42, 0.54, 0.64];

/** A competent driver on a manual box: shift up before redline, down before the engine bogs. */
export function withManualShifts(racer, input) {
  if (racer.transmission !== 'MANUAL' || racer.shiftCooldown > 0) return input;
  if (racer.gear === 0) return input.throttle > 0 ? { ...input, shiftUp: true } : input;
  if (racer.rpm > 0.9 && racer.gear < racer.maxGears) return { ...input, shiftUp: true };
  if (racer.gear > 1 && racer.rpm < DOWNSHIFT_RPM[racer.gear]) return { ...input, shiftDown: true };
  return input;
}

/** Lowest gear whose range still covers `speed` (so a rolling start is not over-revving in 1st). */
function gearForSpeed(P, spec, speed, maxGears) {
  const table = P.gearTable(spec);
  const rated = spec.topSpeed || P.RATED_REF_SPEED;
  for (let i = 0; i < Math.min(maxGears, table.length); i++) {
    if (speed < rated * table[i].maxSpeedFrac * 0.92) return i + 1;
  }
  return Math.max(1, Math.min(maxGears, table.length));
}

/** Concave curvature under one axle (wu/s^2), the same probe axleCompression takes the worse of. */
function axleCompressionAt(P, track, x, y, fx, fy, s, speed) {
  const v = Math.abs(speed);
  if (!(v > 1e-6)) return 0;
  const A = P.AXLE_PROBE;
  const ax = x + fx * s;
  const ay = y + fy * s;
  const hA = P.supportHeightAt(track, ax + fx * A, ay + fy * A, fx, fy);
  const h0 = P.supportHeightAt(track, ax, ay, fx, fy);
  const hB = P.supportHeightAt(track, ax - fx * A, ay - fy * A, fx, fy);
  if (Math.abs(hA - h0) > P.FOLLOW_SLOPE * A || Math.abs(h0 - hB) > P.FOLLOW_SLOPE * A) return 0;
  return Math.max(0, (v * v * (hA - 2 * h0 + hB)) / (A * A));
}

function makeBoulder(id, x, y, groundZ, size) {
  return {
    id, x, y, z: groundZ, groundZ, vx: 0, vy: 0, vz: 0,
    size, radius: 2.6 * size, height: 5.5 * size, weightFactor: 0.35 + 1.7 * size ** 2.35,
    variant: 0, hit: false, stoppedTimer: 0, despawned: false,
  };
}

/** Scenario context handed to course(), input(), until() and metrics(). */
export function scenarioContext(mods, spec, { entryMph = null, knob = null, choice = {} } = {}) {
  return {
    mods,
    P: mods.physics,
    S: mods.trackData.SURFACE_TYPES,
    pg: mods.pg,
    route: mods.route,
    spec,
    mph: mods.config.SPEED_TO_MPH,
    entryMph,
    knob,
    choice,
  };
}

/**
 * Simulate a scenario. Returns { frames, events, course, strip, spec, ctx, ghost, summary }.
 *   build, overrides   the rig (overrides are re-applied if a part breaks mid-run)
 *   entryMph, knob     the scenario's controls (defaults from the scenario)
 *   choice             { key: value } for the scenario's `choices` lists (defaults: each list's value)
 */
export function runScenario(mods, scenario, { build, overrides = null, entryMph = null, knob = null, choice = null, seed = 1, inputFn = null, ghost = true } = {}) {
  const P = mods.physics;
  const { spec } = deriveSpec(mods, build, overrides);
  const entry = Number.isFinite(entryMph) ? entryMph : scenario.entryMph ?? 0;
  const knobValue = scenario.knob ? (Number.isFinite(knob) ? knob : scenario.knob.value) : null;
  const choiceValue = Object.fromEntries((scenario.choices || []).map((c) => [c.key, choice?.[c.key] ?? c.value]));
  const ctx = scenarioContext(mods, spec, { entryMph: entry, knob: knobValue, choice: choiceValue });
  const course = scenario.course(ctx);
  const strip = makeCourseStrip(course);
  const heading = 0;
  const x0 = STRIP_X0 + (course.startU ?? 0);
  const y0 = STRIP_Y0;
  const z0 = P.restingHeightAt(strip, x0, y0, heading);
  const racer = P.createRacer(spec, { x: x0, y: y0, heading, t: 0.5 }, true, 0, z0, spec.transmissionMode, { build, seed });
  racer.startedRace = true;
  const v0 = entry / ctx.mph;
  racer.vx = v0;
  racer.speed = v0;
  racer.gear = gearForSpeed(P, spec, v0, racer.maxGears);
  const boulders = (course.boulders || []).map((b, i) => {
    const bx = STRIP_X0 + b.u;
    const by = STRIP_Y0 + (b.v || 0);
    return makeBoulder(i, bx, by, strip.getHeightAt(bx, by), b.size ?? 1);
  });
  const world = { racers: [racer], track: strip, boulders, raceTime: 0, totalLaps: 3 };
  const events = { damage: [], landings: [], launches: [] };
  const frames = [];
  const particles = [];
  const hasOverrides = Boolean(overrides) && Object.keys(overrides).length > 0;
  const state = {};
  let currentSpec = racer.spec;
  let t = 0;
  let wasAir = false;
  let endTimer = null;
  const maxTicks = Math.round((scenario.duration ?? 10) / DT);
  const inputFor = inputFn || scenario.input;

  P.setDamageObserver((r, cause, applied) => {
    if (r === racer) events.damage.push({ t, cause, amount: applied, u: r.x - STRIP_X0 });
  });
  P.setLandingObserver((r, info) => {
    if (r === racer) events.landings.push({ t, u: info.x - STRIP_X0, airTime: info.airTime, impact: info.impact, fallVz: info.fallVz, surface: info.surface });
  });
  try {
    for (let tick = 0; tick < maxTicks; tick++) {
      t = tick * DT;
      world.raceTime = t;
      const raw = neutralInput(inputFor(racer, t, state, ctx));
      const input = withManualShifts(racer, raw);
      particles.length = 0;
      const damageMark = events.damage.length;
      const landingMark = events.landings.length;
      mods.worldStep.stepWorld(world, () => input, { particles, countLaps: false });
      if (hasOverrides && racer.spec !== currentSpec) {
        // A part broke and the racer rebuilt its spec from the parts: put the overrides back.
        racer.spec = deriveSpec(mods, racer.liveBuild || build, overrides).spec;
      }
      currentSpec = racer.spec;
      const fx = Math.cos(racer.heading);
      const fy = Math.sin(racer.heading);
      const speed = Math.hypot(racer.vx, racer.vy);
      const fwd = racer.vx * fx + racer.vy * fy;
      if (racer.airborne && !wasAir) {
        const dir = Math.atan2(racer.vy, racer.vx);
        const cx = Math.cos(dir);
        const cy = Math.sin(dir);
        const rx = racer.x;
        const ry = racer.y;
        const pred = P.predictFlight({
          z0: racer.z, vz0: racer.vz, vh0: speed,
          groundAt: (d) => strip.getHeightAt(rx + d * cx, ry + d * cy),
          cda: racer.spec.cda ?? 1, mass: racer.spec.mass ?? 1,
        });
        events.launches.push({ t, u: racer.x - STRIP_X0, speed, vz: racer.vz, z: racer.z, predicted: pred });
      }
      wasAir = racer.airborne;
      const g = strip.getHeightAt(racer.x, racer.y);
      const L = P.FOOTPRINT_HALF_LENGTH;
      const fp = P.sampleFootprint(strip, racer.x, racer.y, fx, fy, -fy, fx, {});
      frames.push({
        t: t + DT,
        u: racer.x - STRIP_X0,
        v: racer.y - STRIP_Y0,
        z: racer.z,
        g,
        gF: P.supportHeightAt(strip, racer.x + fx * L, racer.y + fy * L, fx, fy),
        gR: P.supportHeightAt(strip, racer.x - fx * L, racer.y - fy * L, fx, fy),
        vz: racer.vz,
        speed,
        fwd,
        heading: racer.heading,
        velDir: Math.atan2(racer.vy, racer.vx),
        air: racer.airborne,
        integ: racer.integrity,
        gear: racer.gear,
        rpm: racer.rpm,
        surface: racer.surface,
        boost: racer.manualBoosting,
        drift: Boolean(input.drift) && !racer.airborne,
        throttle: input.throttle,
        brake: input.brake,
        steer: input.steer,
        compF: racer.airborne ? 0 : axleCompressionAt(P, strip, racer.x, racer.y, fx, fy, L, speed),
        compR: racer.airborne ? 0 : axleCompressionAt(P, strip, racer.x, racer.y, fx, fy, -L, speed),
        rough: racer.airborne ? 0 : fp.roughness,
        exploded: racer.exploded,
        boulders: boulders.map((b) => ({ u: b.x - STRIP_X0, v: b.y - STRIP_Y0, z: b.z, r: b.radius, h: b.height, hit: b.hit })),
        // This tick's damage (cause + amount) and landing, for the rig views' event effects.
        hits: events.damage.length > damageMark ? events.damage.slice(damageMark).map(({ cause, amount }) => ({ cause, amount })) : null,
        landing: events.landings[landingMark] ? { impact: events.landings[landingMark].impact, airTime: events.landings[landingMark].airTime } : null,
      });
      if (racer.exploded && endTimer == null) endTimer = 0.6;
      if (endTimer == null && scenario.until && scenario.until(racer, t + DT, state, ctx, frames)) endTimer = scenario.tail ?? 0.4;
      if (endTimer == null && course.length && racer.x - STRIP_X0 > course.length) endTimer = 0;
      if (endTimer != null) {
        endTimer -= DT;
        if (endTimer <= 0) break;
      }
    }
  } finally {
    P.setDamageObserver(null);
    P.setLandingObserver(null);
  }

  const run = { frames, events, course, strip, spec: racer.spec, startSpec: spec, ctx, racer, scenario, driver: state };
  if (ghost && scenario.ghost) {
    const g = runScenario(mods, scenario, { build, overrides, entryMph: entry, knob: knobValue, choice: choiceValue, seed, inputFn: scenario.ghost.input, ghost: false });
    run.ghost = { label: scenario.ghost.label, frames: g.frames, events: g.events };
  }
  run.summary = summarize(mods, run);
  run.rows = [...(scenario.metrics ? scenario.metrics(run, ctx) : []), ...commonRows(mods, run)];
  return run;
}

const CAUSE_LABELS = {
  boost: 'Boost drain', drift: 'Drift wear', overweight: 'Overweight wear', engine: 'Engine (bog / redline)',
  rough: 'Rough ground', scrape: 'Belly scrape', bottomOut: 'Bottom-out', abrasion: 'Surface abrasion',
  flank: 'Face / flank hit', landing: 'Hard landing', wall: 'Wall impact', vehicle: 'Car contact',
  boulder: 'Boulder impact', scenery: 'Scenery impact',
};
export function causeLabel(cause) {
  return CAUSE_LABELS[cause] || cause;
}

function summarize(mods, run) {
  const byCause = {};
  for (const d of run.events.damage) byCause[d.cause] = (byCause[d.cause] || 0) + d.amount;
  const frames = run.frames;
  const last = frames[frames.length - 1] || null;
  let maxSpeed = 0;
  let airTime = 0;
  let distance = 0;
  for (let i = 0; i < frames.length; i++) {
    const f = frames[i];
    if (f.speed > maxSpeed) maxSpeed = f.speed;
    if (f.air) airTime += DT;
    if (i > 0) distance += Math.hypot(f.u - frames[i - 1].u, f.v - frames[i - 1].v);
  }
  const total = Object.values(byCause).reduce((a, b) => a + b, 0);
  return {
    byCause,
    totalDamage: total,
    finalIntegrity: last ? last.integ : 100,
    duration: last ? last.t : 0,
    distance,
    maxSpeed,
    airTime,
    exploded: Boolean(run.racer.exploded),
    dnfReason: run.racer.dnfReason || null,
    brokenParts: (run.racer.brokenPartLabels || []).slice(),
  };
}

function commonRows(mods, run) {
  const s = run.summary;
  const mph = mods.config.SPEED_TO_MPH;
  const rows = [{ section: 'Damage over the run' }];
  const causes = Object.entries(s.byCause).filter(([, a]) => a >= 0.005).sort((a, b) => b[1] - a[1]);
  if (causes.length === 0) rows.push({ label: 'Damage', value: 'none' });
  for (const [cause, amount] of causes) {
    rows.push({ label: causeLabel(cause), value: `${amount.toFixed(2)}`, cause, warn: amount >= 5 });
  }
  rows.push({ label: 'Total damage', value: s.totalDamage.toFixed(2), strong: true });
  rows.push({ label: 'Integrity at end', value: `${s.finalIntegrity.toFixed(1)} / 100`, warn: s.finalIntegrity < 25 });
  if (s.exploded || s.dnfReason) rows.push({ label: 'Result', value: `DNF (${s.dnfReason || 'wrecked'})`, warn: true });
  else rows.push({ label: 'Result', value: 'Finished' });
  rows.push({ label: 'Max speed', value: `${(s.maxSpeed * mph).toFixed(1)} mph` });
  rows.push({ label: 'Time / distance', value: `${s.duration.toFixed(2)} s / ${s.distance.toFixed(0)} wu` });
  return rows;
}

// --- small helpers the scenario metrics share ----------------------------------------------

/** First time the forward speed reaches `wu` (wu/s), or null. */
export function timeToSpeed(frames, wu) {
  for (const f of frames) if (f.fwd >= wu) return f.t;
  return null;
}

/** Frame nearest to course position u (first pass), or null. */
export function frameAtU(frames, u) {
  for (const f of frames) if (f.u >= u) return f;
  return null;
}

/** Frame nearest to time t. */
export function frameAtT(frames, t) {
  if (!frames.length) return null;
  const i = clamp(Math.round(t / DT) - 1, 0, frames.length - 1);
  return frames[i];
}

export function damageOf(run, causes, from = -Infinity, to = Infinity) {
  const set = new Set(Array.isArray(causes) ? causes : [causes]);
  let sum = 0;
  for (const d of run.events.damage) if (set.has(d.cause) && d.t >= from && d.t <= to) sum += d.amount;
  return sum;
}
