// Run Proving Ground scenarios headlessly through the game's own race tick.
//
// Each scenario is a one-car Practice session on the Proving Ground: P1 is teleported to the
// scenario's start and driven by a scripted driver (pure-pursuit steering on the scenario path,
// a simple speed program). Benchmark drivers are deliberately not the race AI; the full-lap
// scenario is the only one the race AI drives.

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { PNG } from 'pngjs';
import { DT, REPO_ROOT, round, withManualShifts } from './lib.mjs';

/** Shared Proving Ground modules (layout, manifest, codec) always come from the working tree. */
export async function loadProvingGround(root = REPO_ROOT) {
  const from = (rel) => import(pathToFileURL(path.join(root, rel)).href);
  const [layout, sectors, codec] = await Promise.all([
    from('public/src/dev/proving-ground.js'),
    from('public/src/dev/proving-ground-sectors.js'),
    from('public/src/height-codec.js'),
  ]);
  return { layout, sectors, codec, mapDef: layout.PROVING_GROUND_MAP };
}

const trackCache = new Map();
/** Decode the PNGs and build a Track with the given sim's Track class. */
export async function loadProvingGroundTrack(sim, pg, isRain = false) {
  const key = `${sim.root}:${isRain}`;
  if (trackCache.has(key)) return trackCache.get(key);
  const { Track } = await import(pathToFileURL(path.join(sim.root, 'public/src/track.js')).href);
  const read = (rel) => PNG.sync.read(fs.readFileSync(path.join(REPO_ROOT, 'public', rel)));
  const A = pg.mapDef.assets;
  const surface = read(A.surface);
  const height = pg.codec.decodeTrackHeight(read(A.height), pg.mapDef);
  const mud = isRain ? read(A.mud) : null;
  const scenery = read(A.scenery);
  const track = new Track(surface, height, pg.mapDef, mud, scenery);
  trackCache.set(key, track);
  return track;
}

// --- paths ----------------------------------------------------------------------------------

/** Polyline the driver follows: points every ~2 wu, optional closed loop. */
function scenarioPath(pg, sector, track) {
  const { layout } = pg;
  const p = sector.path;
  if (p.lane) {
    const lane = layout.laneById(p.lane);
    const pts = [];
    for (let u = 0; u <= layout.LANE_LEN; u += 2) pts.push({ x: lane.x0 + u, y: lane.yc + lane.center(u) + (p.offset || 0) });
    return { pts, closed: false, lane };
  }
  if (p.lap) {
    const pts = track.spline.map((q) => ({ x: q.x + q.nx * (p.lat || 0), y: q.y + q.ny * (p.lat || 0) }));
    return { pts, closed: true };
  }
  if (p.arc) {
    const a = layout.P04_ARCS.find((k) => k.id === p.arc);
    const pts = [];
    for (let x = a.xs; x < a.cx; x += 2) pts.push({ x, y: a.cy + a.r });
    for (let k = 0; k <= 90; k++) {
      const ang = Math.PI / 2 - (k / 90) * (Math.PI / 2);
      pts.push({ x: a.cx + Math.cos(ang) * a.r, y: a.cy + Math.sin(ang) * a.r });
    }
    for (let y = a.cy - 2; y >= 2480; y -= 2) pts.push({ x: a.cx + a.r, y });
    return { pts, closed: false };
  }
  // pad: straight ahead from the start pose
  const st = sector.start.pad;
  const pts = [];
  for (let d = -20; d <= 800; d += 2) pts.push({ x: st.x + Math.cos(st.heading) * d, y: st.y + Math.sin(st.heading) * d });
  return { pts, closed: false };
}

class PathFollower {
  constructor(path) {
    this.path = path;
    this.idx = -1;
    const cum = [0];
    for (let i = 1; i < path.pts.length; i++) cum.push(cum[i - 1] + Math.hypot(path.pts[i].x - path.pts[i - 1].x, path.pts[i].y - path.pts[i - 1].y));
    this.cum = cum;
    this.length = cum[cum.length - 1];
  }

  /** Nearest point (searching near the last match), returns { idx, s, error }. */
  locate(x, y) {
    const pts = this.path.pts;
    const n = pts.length;
    let best = this.idx;
    let bd = Infinity;
    const scan = (i0, i1) => {
      for (let i = i0; i <= i1; i++) {
        const k = this.path.closed ? ((i % n) + n) % n : Math.max(0, Math.min(n - 1, i));
        const d = (pts[k].x - x) ** 2 + (pts[k].y - y) ** 2;
        if (d < bd) { bd = d; best = k; }
      }
    };
    if (this.idx < 0) scan(0, n - 1);
    else scan(this.idx - 40, this.idx + 80);
    this.idx = best;
    return { idx: best, s: this.cum[best], error: Math.sqrt(bd) };
  }

  /** Point `dist` wu ahead of index idx along the path. */
  ahead(idx, dist) {
    return this.path.pts[this.aheadIndex(idx, dist)];
  }

  /** Index of the point `dist` wu ahead of index idx along the path. */
  aheadIndex(idx, dist) {
    const pts = this.path.pts;
    const n = pts.length;
    let i = idx;
    let rem = dist;
    for (let guard = 0; guard < n && rem > 0; guard++) {
      const j = this.path.closed ? (i + 1) % n : Math.min(n - 1, i + 1);
      if (j === i) break;
      rem -= Math.hypot(pts[j].x - pts[i].x, pts[j].y - pts[i].y);
      i = j;
    }
    return i;
  }
}

// Which way does +steer turn? Measured once per sim so the driver never depends on a convention.
const steerSignCache = new Map();
function steerSign(sim, track) {
  if (steerSignCache.has(sim.root)) return steerSignCache.get(sim.root);
  const desc = sim.raceSim.buildRaceDescriptor({ mode: 'PRACTICE', mapId: track.mapDef.id, seed: 1, p1Build: sim.labBuilds.benchmark_trail_suv });
  const st = sim.raceSim.createRaceSimulation(desc, track);
  const r = st.p1;
  Object.assign(r, { x: 1000, y: 160, heading: 0, vx: 60, vy: 0, speed: 60 });
  r.z = r.groundZ = track.getHeightAt(1000, 160);
  for (let k = 0; k < 20; k++) sim.raceSim.stepRaceSimulation(st, { p1Input: { throttle: 0.5, steer: 1 }, particles: [] });
  const sign = r.heading > 0 ? 1 : -1;
  steerSignCache.set(sim.root, sign);
  return sign;
}

const angleDiff = (a) => { let d = a; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI; return d; };

// --- one scenario ---------------------------------------------------------------------------

export function placeRacer(r, track, pose) {
  r.x = pose.x;
  r.y = pose.y;
  r.heading = pose.heading;
  r.visualYaw = 0;
  r.vx = Math.cos(pose.heading) * (pose.speed || 0);
  r.vy = Math.sin(pose.heading) * (pose.speed || 0);
  r.vz = 0;
  r.speed = pose.speed || 0;
  r.groundZ = track.getHeightAt(pose.x, pose.y);
  r.z = r.groundZ;
  r.airborne = false;
  r.airTime = 0;
  r.prevFwdSlope = 0;
  r.splineIdx = track.findClosestSpline(pose.x, pose.y).index;
  r.trackT = track.spline[r.splineIdx].t;
  r.startedRace = true;
}

/** Gear an automatic would be in at this speed; manual drivers then shift as usual. */
function gearForSpeed(sim, racer, speed) {
  const ratios = sim.config.GEAR_RATIOS;
  const top = racer.spec.topSpeed;
  for (let g = 1; g <= racer.maxGears; g++) {
    if (speed < top * ratios[g - 1].maxSpeedFrac * 0.85) return g;
  }
  return racer.maxGears;
}

export async function runSector(sim, pg, sector, build, { seed = 1, specMutate = null } = {}) {
  const isRain = sector.weather === 'rain';
  const track = await loadProvingGroundTrack(sim, pg, isRain);
  const desc = sim.raceSim.buildRaceDescriptor({ mode: 'PRACTICE', mapId: pg.mapDef.id, seed, isRain, weather: isRain ? 'rain' : 'clear', p1Build: build });
  const st = sim.raceSim.createRaceSimulation(desc, track);
  if (!st.ok) throw new Error(`${sector.id}: ${st.error}`);
  // Rocks surfaces spawn dynamic boulders. They are the X02 obstacle test, not terrain: other
  // sectors measure the ground alone (R03 used to be decided by boulder hits).
  if (sector.fixture !== 'X02' && Array.isArray(st.boulders)) st.boulders.length = 0;
  const r = st.p1;
  // One-variable sweeps (lab only): adjust the spawned spec, e.g. +1 Handling star.
  if (specMutate) specMutate(r.spec);
  if (sector.cargoLbs) {
    r.cargoWeightLbs = sector.cargoLbs;
    r.spec = sim.config.applyBuildToSpec(r.baseSpec, sim.parts.computeBuildStats(r.liveBuild, { cargoWeightLbs: sector.cargoLbs }));
  }
  const pose = pg.sectors.resolveStartPose(sector);
  placeRacer(r, track, pose);
  r.gear = gearForSpeed(sim, r, pose.speed);

  const follower = new PathFollower(scenarioPath(pg, sector, track));
  const sign = steerSign(sim, track);
  const start = follower.locate(r.x, r.y);
  const endS = sector.path.lap ? pg.sectors.resolveEndS(sector) : null;
  const lapTotal = sector.path.lap ? pg.layout.lapGeometry().total : 0;
  const lapS0 = pose.s ?? 0;
  const lapProgress = () => {
    const s = follower.cum[follower.idx];
    return ((s - lapS0) % lapTotal + lapTotal) % lapTotal;
  };
  const lapGoal = endS != null ? ((endS - lapS0) % lapTotal + lapTotal) % lapTotal : null;

  const m = {
    time: 0, distance: 0, topSpeed: r.speed, minSpeed: Infinity, integrityLost: 0, brokenParts: 0,
    airTime: 0, jumps: 0, flights: [], maxLandingVz: 0, maxLateralError: 0, headingChange: 0,
    zeroTo30: null, zeroTo60: null, zeroTo80: null, stopDistance: null, stalled: false, rollback: 0,
    maxSpeedStep: 0, impactSpeed: 0, gateSpeeds: [], dnf: null, exitSpeed: null, endReason: null,
  };
  const MPH = sim.config.SPEED_TO_MPH;
  const x0 = r.x;
  const y0 = r.y;
  const h0 = r.heading;
  let lastIntegrity = r.integrity;
  let lastBroken = r.brokenPartUids.length;
  let wasAir = false;
  let flightFrom = null;
  let lastVz = 0;
  let lastSpeed = r.speed;
  let stallTicks = 0;
  let stuckSec = 0;
  let backing = 0;
  let backSteer = 1;
  m.recoveries = 0;
  let bestS = start.s;
  let gateIdx = 0;
  const gates = sector.gates || [];
  const maxTicks = Math.round((sector.timeout || 60) / DT);
  // Damage by cause (physics v5 resolver only; legacy code has no observer and reports {}).
  m.damageByCause = {};
  const observe = sim.physics.setDamageObserver;
  // Per-flight log (physics v5): release state (last tick in full contact), touchdown, impact.
  m.flightLog = [];
  let lastContact = null;
  let curFlight = null;
  if (observe) {
    observe((who, cause, amount) => {
      if (who !== r) return;
      m.damageByCause[cause] = (m.damageByCause[cause] || 0) + amount;
      if (cause === 'landing' && m.flightLog.length) {
        const f = m.flightLog[m.flightLog.length - 1];
        f.damage += amount;
        f.events += 1;
      }
    });
  }
  if (sim.physics.setLandingObserver) {
    sim.physics.setLandingObserver((who, info) => {
      if (who !== r) return;
      const from = curFlight || lastContact;
      m.flightLog.push({
        from: from ? { x: round(from.x, 3), y: round(from.y, 3), z: round(from.z, 3), vx: round(from.vx, 3), vy: round(from.vy, 3), vz: round(from.vz, 3), s: round(from.s, 1) } : null,
        to: { x: round(info.x, 3), y: round(info.y, 3), z: round(info.z, 3), s: round(follower.locate(info.x, info.y).s, 1) },
        airTime: round(info.airTime, 3), impact: round(info.impact, 2), fallVz: round(info.fallVz ?? 0, 2), damage: 0, events: 0, surface: info.surface,
      });
      curFlight = null;
    });
  }
  const drive = sector.drive;

  for (let k = 0; k < maxTicks; k++) {
    const loc = follower.locate(r.x, r.y);
    const look = Math.max(10, Math.abs(r.speed) * 0.3);
    const target = follower.ahead(loc.idx, look);
    const want = Math.atan2(target.y - r.y, target.x - r.x);
    let steer = Math.max(-1, Math.min(1, angleDiff(want - r.heading) * 2.2 * sign));
    let throttle = 1;
    let brake = 0;
    let drift = false;
    if (drive && typeof drive === 'object') {
      if (drive.cruise != null) {
        throttle = Math.max(0, Math.min(1, (drive.cruise - r.speed) * 0.08));
        brake = r.speed > drive.cruise + 12 ? Math.min(1, (r.speed - drive.cruise - 12) * 0.05) : 0;
      } else if (drive.coast) {
        throttle = 0;
      } else if (drive.brake != null) {
        throttle = 0;
        brake = drive.brake;
      } else if (drive.rest) {
        throttle = 0;
        steer = drive.rest.steer || 0;
        drift = Boolean(drive.rest.drift);
      }
    }
    // Recovery for throttle programs: pinned against something for 1 s, back up 1.2 s with opposite
    // lock (no car can pivot on the spot). Five tries without escaping counts as a stall.
    const drivenProgram = !drive || drive === 'full' || (typeof drive === 'object' && drive.cruise != null);
    let raw = { throttle, brake, steer, drift };
    if (drivenProgram) {
      if (backing > 0) {
        backing -= DT;
        raw = { throttle: 0, brake: 1, reverse: true, steer: backSteer };
      } else {
        stuckSec = throttle > 0.5 && Math.abs(r.speed) < 4 && !r.airborne && m.time > 1.5 ? stuckSec + DT : 0;
        if (stuckSec > 1) { stuckSec = 0; backing = 1.2; backSteer = -steer || 1; m.recoveries += 1; }
      }
    }
    const input = sim.raceSim.normalizeRaceInput(withManualShifts(r, raw));
    sim.raceSim.stepRaceSimulation(st, { p1Input: input, isRacing: true, particles: [] });
    m.time += DT;

    // Observations.
    m.distance += Math.hypot(r.vx, r.vy) * DT;
    m.topSpeed = Math.max(m.topSpeed, r.speed);
    if (m.time > 1) m.minSpeed = Math.min(m.minSpeed, r.speed);
    m.maxSpeedStep = Math.max(m.maxSpeedStep, Math.abs(r.speed - lastSpeed));
    m.impactSpeed = Math.max(m.impactSpeed, lastSpeed - r.speed);
    lastSpeed = r.speed;
    if (r.integrity < lastIntegrity) m.integrityLost += lastIntegrity - r.integrity;
    if (r.brokenPartUids.length > lastBroken) { m.integrityLost += 0; m.brokenParts += r.brokenPartUids.length - lastBroken; }
    lastIntegrity = r.integrity;
    lastBroken = r.brokenPartUids.length;
    if (!r.airborne && r.z - r.groundZ <= 1e-6) {
      lastContact = { x: r.x, y: r.y, z: r.z, vx: r.vx, vy: r.vy, vz: r.vz, s: follower.locate(r.x, r.y).s };
    }
    if (r.airborne) {
      m.airTime += DT;
      if (!wasAir) { m.jumps += 1; flightFrom = { x: r.x, y: r.y }; curFlight = lastContact; }
      lastVz = r.vz;
    } else if (wasAir) {
      m.maxLandingVz = Math.max(m.maxLandingVz, Math.abs(lastVz));
      if (flightFrom) m.flights.push(round(Math.hypot(r.x - flightFrom.x, r.y - flightFrom.y), 1));
    }
    wasAir = r.airborne;
    const now = follower.locate(r.x, r.y);
    m.maxLateralError = Math.max(m.maxLateralError, now.error);
    if (!sector.path.lap) {
      if (now.s > bestS) bestS = now.s;
      m.rollback = Math.max(m.rollback, bestS - now.s);
    }
    m.headingChange = Math.max(m.headingChange, Math.abs(angleDiff(r.heading - h0)));
    const mph = r.speed * MPH;
    if (m.zeroTo30 == null && mph >= 30) m.zeroTo30 = m.time;
    if (m.zeroTo60 == null && mph >= 60) m.zeroTo60 = m.time;
    if (m.zeroTo80 == null && mph >= 80) m.zeroTo80 = m.time;
    if (gateIdx < gates.length && sector.path.lane && r.x - follower.path.lane.x0 >= gates[gateIdx].u) {
      m.gateSpeeds.push({ label: gates[gateIdx].label, mph: round(mph, 1), t: round(m.time, 3) });
      gateIdx += 1;
    }
    if (throttle > 0.5 && r.speed < 1 && m.time > 1.5 && backing <= 0) stallTicks += 1; else stallTicks = 0;
    if (m.recoveries >= 5) { m.stalled = true; m.endReason = 'stalled'; break; }

    // End conditions.
    if (r.exploded || r.finished) { m.dnf = r.dnfReason || 'finished'; m.endReason = 'dnf'; break; }
    if (stallTicks > 180) { m.stalled = true; m.endReason = 'stalled'; break; }
    const e = sector.end;
    if ((drive && (drive.coast || drive.brake != null)) && r.speed < 2) {
      m.stopDistance = round(Math.hypot(r.x - x0, r.y - y0), 2);
      m.endReason = 'stopped';
      break;
    }
    if (e.u != null && sector.path.lane && r.x - follower.path.lane.x0 >= e.u) { m.endReason = 'gate'; break; }
    if (lapGoal != null && m.time > 0.5 && lapProgress() >= lapGoal && lapProgress() < lapGoal + 200) { m.endReason = 'gate'; break; }
    if (e.pad && e.pad.y != null && r.y <= e.pad.y) { m.endReason = 'gate'; break; }
    if (e.pad && e.pad.x != null && r.x >= e.pad.x) { m.endReason = 'gate'; break; }
    if (e.t != null && m.time >= e.t) { m.endReason = 'time'; break; }
  }
  if (!m.endReason) m.endReason = 'timeout';
  if (observe) observe(null);
  if (sim.physics.setLandingObserver) sim.physics.setLandingObserver(null);
  m.exitSpeed = r.speed;
  m.restDisplacement = Math.hypot(r.x - x0, r.y - y0);
  if (!Number.isFinite(m.minSpeed)) m.minSpeed = r.speed;
  m.vehicle = {
    mass: sim.physics.drivelineFromSpec ? sim.physics.drivelineFromSpec(r.spec).mass : r.spec.weightFactor,
    cda: r.spec.cda ?? 1, liftFactor: r.spec.liftFactor ?? 0.5, impactArmor: r.spec.impactArmor ?? 0,
  };
  return finish(m, MPH);
}

function finish(m, MPH) {
  return {
    end: m.endReason,
    time: round(m.time, 3),
    distance: round(m.distance, 1),
    topMph: round(m.topSpeed * MPH, 1),
    minMph: round(m.minSpeed * MPH, 1),
    exitMph: round(m.exitSpeed * MPH, 1),
    integrityLost: round(m.integrityLost, 2),
    brokenParts: m.brokenParts,
    airTime: round(m.airTime, 3),
    jumps: m.jumps,
    flights: m.flights,
    maxLandingVz: round(m.maxLandingVz, 2),
    maxLateralError: round(m.maxLateralError, 2),
    headingChange: round(m.headingChange, 6),
    restDisplacement: round(m.restDisplacement, 4),
    zeroTo30: round(m.zeroTo30),
    zeroTo60: round(m.zeroTo60),
    zeroTo80: round(m.zeroTo80),
    stopDistance: m.stopDistance,
    stalled: m.stalled,
    recoveries: m.recoveries,
    damageByCause: Object.fromEntries(Object.entries(m.damageByCause || {}).map(([k, v]) => [k, round(v, 2)])),
    flightLog: m.flightLog.map((f) => ({ ...f, damage: round(f.damage, 2) })),
    vehicle: m.vehicle,
    rollback: round(m.rollback, 2),
    maxSpeedStepMph: round(m.maxSpeedStep * MPH, 2),
    impactMph: round(m.impactSpeed * MPH, 2),
    gateSpeeds: m.gateSpeeds,
    dnf: m.dnf,
  };
}

/**
 * Full lap with the race AI at P1's wheel (branches available), Practice rules. Practice counts
 * laps forever and never sets `finished`, so the lap is done when physics records a lap time
 * (start line -> all three sectors -> line), and that lap time is the result.
 */
export async function runLap(sim, pg, build, { seed = 7, maxSec = 420 } = {}) {
  const track = await loadProvingGroundTrack(sim, pg, false);
  const desc = sim.raceSim.buildRaceDescriptor({ mode: 'PRACTICE', mapId: pg.mapDef.id, seed, totalLaps: 1, p1Build: build });
  const st = sim.raceSim.createRaceSimulation(desc, track);
  if (!st.ok) throw new Error(`LAP: ${st.error}`);
  const p1 = st.p1;
  sim.ai.initAIProfile(p1, 0, 1.0, seed);
  let integrityLost = 0;
  let last = p1.integrity;
  let air = 0;
  let best = -Infinity;
  let bestTick = 0;
  let stranded = false;
  const branchUse = new Set();
  const lapDone = (r) => Number.isFinite(r.bestLapTime);
  while (st.tick < maxSec / DT && !(lapDone(p1) || p1.exploded)) {
    const raw = sim.ai.computeAIInput(p1, track, st.racers, p1, DT, st.totalLaps, st.boulders);
    sim.raceSim.stepRaceSimulation(st, { p1Input: sim.raceSim.normalizeRaceInput(withManualShifts(p1, raw)), isRacing: true, particles: [] });
    if (p1.integrity < last) integrityLost += last - p1.integrity;
    last = p1.integrity;
    if (p1.airborne) air += DT;
    if (p1.ai && p1.ai.activeBranchIdx != null && p1.ai.activeBranchIdx >= 0) branchUse.add(p1.ai.activeBranchIdx);
    if (p1.totalProgress > best + 1e-3) { best = p1.totalProgress; bestTick = st.tick; } else if (st.tick - bestTick > 30 / DT) { stranded = true; break; }
  }
  const ok = lapDone(p1) && !p1.exploded;
  return {
    finished: ok,
    time: ok ? round(p1.bestLapTime, 3) : null,
    dnf: p1.exploded ? p1.dnfReason : (ok ? null : (stranded ? 'stranded' : 'timeout')),
    progressLaps: round(p1.totalProgress, 3),
    integrityLost: round(integrityLost, 1),
    brokenParts: p1.brokenPartUids.length,
    airTime: round(air, 2),
    branches: [...branchUse].sort(),
    where: ok ? null : { x: round(p1.x, 0), y: round(p1.y, 0) },
  };
}

// --- scripted full lap ------------------------------------------------------------------------

/**
 * A flat, single-surface view of a track (lab harness only): same object otherwise, so the
 * physics sees an endless flat plain of `surface` with no water, walls or scenery.
 */
function flatSurfaceView(track, surface, h = 24) {
  const view = Object.create(track);
  view.getSurfaceAt = () => surface;
  view.getHeightAt = () => h;
  view.getTerrainHeightAt = () => h;
  view.getSlopeAlong = () => 0;
  view.getWaterLevelAt = () => -1;
  view.getWaterDepthAt = () => 0;
  view.getStructureCollision = () => null;
  view.collidableScenery = [];
  return view;
}

/**
 * Tightest steady circle this build can hold at each speed on a flat plain of `surface` (full
 * steer), as [[speed, radius], ...]. The scripted lap driver brakes so it never needs a
 * tighter circle.
 */
export async function turningCapability(sim, pg, build, surface = 'PAVEMENT') {
  const base = await loadProvingGroundTrack(sim, pg, false);
  const track = flatSurfaceView(base, sim.trackData.SURFACE_TYPES[surface]);
  const out = [];
  for (const v of [20, 35, 50, 70, 90, 115, 140, 170, 200, 240]) {
    const desc = sim.raceSim.buildRaceDescriptor({ mode: 'PRACTICE', mapId: pg.mapDef.id, seed: 1, p1Build: build });
    const st = sim.raceSim.createRaceSimulation(desc, track);
    const r = st.p1;
    placeRacer(r, track, { x: 1536, y: 1536, heading: 0, speed: v });
    r.gear = gearForSpeed(sim, r, v);
    let h0 = 0;
    let s0 = 0;
    let n = 0;
    for (let k = 0; k < 150; k++) {
      const thr = Math.max(0, Math.min(1, (v - r.speed) * 0.1));
      const input = withManualShifts(r, { throttle: thr, brake: r.speed > v + 8 ? 0.3 : 0, steer: -1 });
      sim.raceSim.stepRaceSimulation(st, { p1Input: sim.raceSim.normalizeRaceInput(input), particles: [] });
      if (k === 60) { h0 = r.heading; s0 = 0; n = 0; }
      if (k > 60) { s0 += r.speed; n += 1; }
    }
    const yaw = Math.abs(r.heading - h0) / ((150 - 61) * DT);
    const speed = s0 / Math.max(1, n);
    if (yaw > 1e-3 && speed > v * 0.6) out.push([round(speed, 1), round(speed / yaw, 1)]);
  }
  return out;
}

/** Highest speed whose tightest circle fits inside radius R (with a 15% margin). */
function speedForRadius(cap, R) {
  let best = cap.length ? cap[0][0] * 0.6 : 20;
  for (const [v, rmin] of cap) if (rmin <= R * 0.85) best = Math.max(best, v);
  return best;
}

// Scripted lap driver: pure-pursuit lookahead (wu, and seconds of travel) and steering gain.
const LAP_LOOK_MIN = 16;
const LAP_LOOK_TIME = 0.35;
const LAP_STEER_GAIN = 1.6;
// Surfaces with their own turning capability; anything else uses the pavement figures.
const LAP_CAP_SURFACES = ['PAVEMENT', 'DIRT_TRACK', 'DIRT', 'GRASS', 'MUD'];

/** Signed curvature (1 / radius) along a point list, smoothed over ~10 wu. */
function pathCurvature(pts, closed) {
  const n = pts.length;
  const k = new Float64Array(n);
  const at = (i) => (closed ? pts[((i % n) + n) % n] : pts[Math.max(0, Math.min(n - 1, i))]);
  const hd = (i) => { const a = at(i); const b = at(i + 1); return Math.atan2(b.y - a.y, b.x - a.x); };
  let len = 0;
  for (let i = 1; i < n; i++) len += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  const spacing = len / Math.max(1, n - 1);
  const step = Math.max(1, Math.round(10 / spacing));
  for (let i = 0; i < n; i++) k[i] = angleDiff(hd(i + step) - hd(i - step)) / (2 * step * spacing);
  return { k, spacing };
}

function makeRoute(pts, closed) {
  const { k, spacing } = pathCurvature(pts, closed);
  return { follower: new PathFollower({ pts: pts.map((p) => ({ x: p.x, y: p.y })), closed }), curv: k, spacing, closed, n: pts.length };
}

/**
 * One lap with a scripted driver: pure-pursuit steering on the centreline of whichever route
 * it is on (main line, or a branch if it ends up in one), a speed limit from the build's own
 * turning capability with braking at a conservative `decel`, and a plain recovery when it is
 * pinned against something (back up with opposite lock for 1.2 s). Not the race AI: this
 * measures the car, not the AI's corner logic.
 */
export async function runScriptedLap(sim, pg, build, { seed = 1, maxSec = 420, decel = null, onTick = null } = {}) {
  const track = await loadProvingGroundTrack(sim, pg, false);
  const S = sim.trackData.SURFACE_TYPES;
  const caps = {};
  for (const name of LAP_CAP_SURFACES) caps[S[name]] = await turningCapability(sim, pg, build, name);
  const cap = caps[S.PAVEMENT];
  const capAt = (p) => caps[track.getSurfaceAt(p.x, p.y)] || cap;
  const desc = sim.raceSim.buildRaceDescriptor({ mode: 'PRACTICE', mapId: pg.mapDef.id, seed, totalLaps: 1, p1Build: build });
  const st = sim.raceSim.createRaceSimulation(desc, track);
  const r = st.p1;
  const sign = steerSign(sim, track);
  const main = makeRoute(track.spline, true);
  const branches = track.branches.map((b) => makeRoute(b.pts, false));
  let route = main;
  let integrityLost = 0;
  let last = r.integrity;
  let air = 0;
  let best = -Infinity;
  let bestTick = 0;
  let stranded = false;
  let maxErr = 0;
  let stuck = 0;
  let backing = 0;
  let backSteer = 0;
  let recoveries = 0;
  let triesHere = 0;
  const branchUse = new Set();
  const lapDone = (rr) => Number.isFinite(rr.bestLapTime);
  while (st.tick < maxSec / DT && !(lapDone(r) || r.exploded)) {
    let loc = route.follower.locate(r.x, r.y);
    if (st.tick % 10 === 0) {
      if (route === main) {
        branches.forEach((b, i) => {
          b.follower.idx = -1;
          const bl = b.follower.locate(r.x, r.y);
          // Only when clearly inside the branch and off the main road: the groove's swing must
          // not hand the driver over to the parallel C_MOUNDS branch.
          const br = track.branches[i];
          if (bl.idx > 2 && bl.idx < b.n - 4 && bl.error < br.halfWidth * 0.6 && loc.error > 40) { route = b; loc = bl; branchUse.add(br.def.id || i); }
        });
      } else if (loc.idx >= route.n - 3) {
        route = main;
        main.follower.idx = -1;
        loc = main.follower.locate(r.x, r.y);
      }
    }
    maxErr = Math.max(maxErr, loc.error);
    const ti = route.follower.aheadIndex(loc.idx, Math.max(LAP_LOOK_MIN, r.speed * LAP_LOOK_TIME));
    let target = route.follower.path.pts[ti];
    if (route === main) {
      // Take the clear line past rock fields (legacy rocks carry a boulder every ~22 wu).
      const off = pg.layout.lapClearLineAt(route.follower.cum[ti]);
      if (off) {
        const p = track.spline[ti];
        const h = Math.hypot(p.tx, p.ty) || 1;
        target = { x: target.x - (p.ty / h) * off, y: target.y + (p.tx / h) * off };
      }
    }
    const steerWant = Math.max(-1, Math.min(1, angleDiff(Math.atan2(target.y - r.y, target.x - r.x) - r.heading) * LAP_STEER_GAIN * sign));
    // Plan braking with the deceleration the car really has (shared force model), 15% held back.
    const planDecel = decel ?? (sim.physics.estimateBrakingDecel
      ? 0.85 * sim.physics.estimateBrakingDecel(r.spec, r.speed, { surface: r.surface || 'PAVEMENT' })
      : 60);
    const horizon = Math.ceil(((r.speed * r.speed) / (2 * planDecel) + 40) / route.spacing);
    let allowed = Infinity;
    for (let j = 0; j <= horizon; j++) {
      const idx = route.closed ? (loc.idx + j) % route.n : Math.min(route.n - 1, loc.idx + j);
      const c = Math.abs(route.curv[idx]);
      if (c < 1 / 2000) continue;
      const vReq = speedForRadius(capAt(route.follower.path.pts[idx]), 1 / c);
      allowed = Math.min(allowed, Math.sqrt(vReq * vReq + 2 * planDecel * j * route.spacing));
    }
    let input;
    if (backing > 0) {
      backing -= DT;
      input = withManualShifts(r, { throttle: 0, brake: 1, reverse: true, steer: backSteer });
    } else {
      const throttle = r.speed < allowed - 4 ? 1 : Math.max(0, (allowed - r.speed) * 0.1);
      const brake = r.speed > allowed + 6 ? Math.min(1, (r.speed - allowed) * 0.05) : 0;
      input = withManualShifts(r, { throttle, brake, steer: steerWant });
      stuck = throttle > 0.5 && Math.abs(r.speed) < 4 && !r.airborne ? stuck + DT : 0;
      // Pinned (stopped under throttle for 1 s) or shuffling in place (no progress for 3 s,
      // then 6 s, ... after each try).
      if (stuck > 1 || st.tick - bestTick > (3 / DT) * (1 + triesHere)) {
        stuck = 0; backing = 1.2; backSteer = -steerWant || 1; recoveries += 1; triesHere += 1;
      }
    }
    sim.raceSim.stepRaceSimulation(st, { p1Input: sim.raceSim.normalizeRaceInput(input), isRacing: true, particles: [] });
    if (onTick) onTick(st, r, input, { allowed, loc, route: route === main ? 'main' : 'branch', target });
    if (r.integrity < last) integrityLost += last - r.integrity;
    last = r.integrity;
    if (r.airborne) air += DT;
    if (r.totalProgress > best + 1e-3) { best = r.totalProgress; bestTick = st.tick; triesHere = 0; } else if (st.tick - bestTick > 30 / DT) { stranded = true; break; }
  }
  const ok = lapDone(r) && !r.exploded;
  return {
    finished: ok,
    time: ok ? round(r.bestLapTime, 3) : null,
    dnf: r.exploded ? r.dnfReason : (ok ? null : (stranded ? 'stranded' : 'timeout')),
    progressLaps: round(r.totalProgress, 3),
    integrityLost: round(integrityLost, 1),
    brokenParts: r.brokenPartUids.length,
    airTime: round(air, 2),
    maxLateralError: round(maxErr, 1),
    recoveries,
    branches: [...branchUse],
    turning: Object.fromEntries(LAP_CAP_SURFACES.map((n) => [n, caps[S[n]]])),
    where: ok ? null : { x: round(r.x, 0), y: round(r.y, 0) },
  };
}
