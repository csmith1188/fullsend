// Cedar Valley free-drive setup. Shares the race simulation shape so the
// existing 60 Hz stepper can run it, with world rules layered on top.

import { VEHICLES, SPEED_SCALE, buildAiRacerSpec, selectBalancedAiVehicles, applyBuildToSpec } from './config.js';
import { SURFACE_TYPES } from './track-data.js';
import {
  PARTS_CATALOG,
  REQUIRED_SLOTS,
  computeBuildStats,
  getInstalledPartsForSlot,
  getPartsForSlot,
  getChassisColorIdx,
} from './parts-data.js';
import { createRacer, spawnTrackBoulders, syncTrailerPose } from './physics.js';
import { computeBuildStatsWithCargo, findContainer } from './cargo.js';
import { initAIProfile } from './ai.js';
import {
  TIME_STOP_SIZE,
  WORLD_TRAFFIC_COUNT,
  WORLD_LANE_OFFSET,
  WORLD_SPEED_CAP_MPH,
  WORLD_POIS,
  findPoiAt,
  isInTimeStop,
} from './world-pois.js';
import { makeTicketVisitContext } from './track-tickets.js';

export const WORLD_SPEED_CAP = WORLD_SPEED_CAP_MPH * SPEED_SCALE;

/** Mom's loaner is always this warm white. The sprite sheet is painted the same color. */
export const MINIVAN_COLOR = [246, 244, 238];
/** Separate from the garage active-build sheet so a livery refresh cannot swap in the last car. */
export const MOM_MINIVAN_VEHICLE_ID = 'mom_minivan';

/**
 * Leave-menu vehicles the player can actually drive.
 * Mom's Minivan is the fallback only when this list and listUnloadableLeaveBuilds are empty.
 */
export function listDriveableLeaveBuilds(builds, isReady) {
  const ready = [];
  const list = Array.isArray(builds) ? builds : [];
  for (let idx = 0; idx < list.length; idx++) {
    const build = list[idx];
    if (!build || build.listedForSale || build.stowedIn || build.isMinivan) continue;
    if (typeof isReady === 'function' && !isReady(build)) continue;
    ready.push({ build, idx });
  }
  return ready;
}

/**
 * Driveable vehicles loaded as cargo that the Dock can unload right now. While one exists,
 * the garage does not lend Mom's Minivan. A chassis in the locked Pit Girl Tow (4PM-8PM)
 * does not count: it cannot be unloaded, so blocking on it would trap the player.
 */
export function listUnloadableLeaveBuilds(state, isReady) {
  return ((state && state.builds) || []).filter((build) => {
    if (!build || !build.stowedIn || build.listedForSale || build.isMinivan) return false;
    const container = findContainer(state, build.stowedIn);
    if (!container || container.locked) return false;
    return typeof isReady !== 'function' || isReady(build);
  });
}

/** Same cheapest Low parts as the starter Jeep Cherokee, but Auto Med-Gear (LOW). */
export function makeMinivanBuild() {
  const parts = {};
  for (const slot of REQUIRED_SLOTS) {
    if (slot.key === 'transmission') {
      parts.transmission = {
        uid: 'minivan_transmission',
        partId: 'trans_auto_med',
        quality: 'LOW',
        broken: false,
      };
      continue;
    }
    const candidates = getPartsForSlot(slot.key);
    if (candidates.length === 0) continue;
    const cheapest = candidates.reduce(
      (best, p) => (p.baseCost < best.baseCost ? p : best),
      candidates[0]
    );
    parts[slot.key] = {
      uid: `minivan_${slot.key}`,
      partId: cheapest.id,
      quality: 'LOW',
      broken: false,
    };
  }
  return {
    id: 'minivan',
    name: "MOM'S MINIVAN",
    chassisId: 'suv_4dr',
    chassisQuality: 'LOW',
    colorIdx: getChassisColorIdx('suv_4dr'),
    drivetrainMigrated: true,
    drivetrainSlotMigrated: true,
    parts,
    isMinivan: true,
  };
}

function trailerOnBuild(build) {
  const opts = getInstalledPartsForSlot(build, 'options');
  for (let i = 0; i < opts.length; i++) {
    const def = PARTS_CATALOG[opts[i].partId];
    if (def && def.capabilities && def.capabilities.trailer) {
      return def.capabilities;
    }
  }
  return null;
}

function applyTrailer(racer, build, track) {
  const cap = trailerOnBuild(build);
  if (!cap) return;
  racer.trailerLength = Number(cap.trailerLength) || 14;
  racer.trailerSheetKey = cap.trailerSheet || 'small';
  syncTrailerPose(racer, track);
}

export function getGaragePoi() {
  return WORLD_POIS.find((p) => p.id === 'garage') || null;
}

export function getInnPoi() {
  return WORLD_POIS.find((p) => p.id === 'inn') || null;
}

/** Heading 0 is +X (east); west faces −X. */
export const INN_LEAVE_HEADING = Math.PI;

/** Spawn at the Inn POI, facing west, when leaving the Inn menu. */
export function findInnSpawn() {
  const inn = getInnPoi();
  if (!inn) return { x: 1861, y: 1516, heading: INN_LEAVE_HEADING };
  return { x: inn.x, y: inn.y, heading: INN_LEAVE_HEADING };
}

/** Spawn at the Cedar Valley Garage POI when leaving the hub. */
export function findWorldSpawn(track) {
  const garage = getGaragePoi();
  if (garage) {
    let heading = 0;
    if (track && typeof track.sampleAtT === 'function') {
      let bestDist = Infinity;
      for (let i = 0; i <= 200; i++) {
        const pt = track.sampleAtT(i / 200);
        if (!pt) continue;
        const dx = pt.x - garage.x;
        const dy = pt.y - garage.y;
        const d2 = dx * dx + dy * dy;
        if (d2 < bestDist) {
          bestDist = d2;
          heading = pt.heading || 0;
        }
      }
    }
    return { x: garage.x, y: garage.y, heading };
  }
  if (!track || typeof track.sampleAtT !== 'function') {
    return { x: 400, y: 700, heading: 0 };
  }
  let best = null;
  let bestScore = Infinity;
  for (let i = 0; i <= 200; i++) {
    const t = i / 200;
    const pt = track.sampleAtT(t);
    if (!pt) continue;
    const surface = track.getSurfaceAt ? track.getSurfaceAt(pt.x, pt.y) : null;
    if (surface === SURFACE_TYPES.OUT_OF_BOUNDS || surface === SURFACE_TYPES.WALL) continue;
    const inTown = pt.x >= 0 && pt.y >= 0 && pt.x < TIME_STOP_SIZE && pt.y < TIME_STOP_SIZE;
    if (!inTown) continue;
    const poi = findPoiAt(pt.x, pt.y);
    if (poi) continue;
    const score = pt.x + pt.y;
    if (score < bestScore) {
      bestScore = score;
      best = pt;
    }
  }
  if (best) return { x: best.x, y: best.y, heading: best.heading || 0 };
  const fallback = track.sampleAtT(0.02) || { x: 400, y: 700, heading: 0 };
  return { x: fallback.x, y: fallback.y, heading: fallback.heading || 0 };
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** Integrity a resumed world car starts with (parked at a Time Trial POI); a restore, not damage. */
function applyStartIntegrity(racer, pose) {
  const startInt = pose && pose.integrity != null ? Number(pose.integrity) : NaN;
  if (Number.isFinite(startInt)) racer.integrity = clamp(startInt, 1, 100);
}

function placeOnSpline(track, t, lateral, reverse) {
  const pt = track.sampleAtT(t);
  const heading = (pt.heading || 0) + (reverse ? Math.PI : 0);
  return {
    x: pt.x + (pt.nx || 0) * lateral,
    y: pt.y + (pt.ny || 0) * lateral,
    heading,
  };
}

/** Reset a world traffic NPC to its spawn origin after a town DNF. */
export function respawnWorldTraffic(racer, track) {
  if (!racer || !racer.worldOrigin) return;
  const o = racer.worldOrigin;
  racer.x = o.x;
  racer.y = o.y;
  racer.z = Number.isFinite(o.z) ? o.z : (track ? track.getHeightAt(o.x, o.y) : 0);
  racer.heading = o.heading || 0;
  racer.vx = 0;
  racer.vy = 0;
  racer.vz = 0;
  racer.speed = 0;
  racer.exploded = false;
  racer.explodeTimer = 0;
  racer.finished = false;
  racer.dnfReason = null;
  racer.integrity = 100;
  racer.airborne = false;
  racer.rumble = 0;
  racer.controllerRumble = 0;
  if (Array.isArray(racer.brokenPartUids)) racer.brokenPartUids.length = 0;
  racer.suspensionBrokenEnd = 0;
  racer.axleBrokenEnd = 0;
  if (Array.isArray(racer.brokenEvents)) racer.brokenEvents.length = 0;
  if (racer.liveBuild && racer.liveBuild.parts) {
    for (const key of Object.keys(racer.liveBuild.parts)) {
      const inst = racer.liveBuild.parts[key];
      if (Array.isArray(inst)) {
        for (const p of inst) {
          if (p) p.broken = false;
        }
      } else if (inst) {
        inst.broken = false;
      }
    }
  }
  if (racer.ai) {
    racer.ai.activeBranchIdx = -1;
    racer.ai.branchHintIdx = -1;
    racer.ai.approachingBranchIdx = -1;
    racer.ai.currentLane = Number.isFinite(o.lane) ? o.lane : (racer.worldLane || 0);
    racer.ai.preferredLane = racer.ai.currentLane;
  }
  racer.worldInTown = isInTimeStop(racer.x, racer.y);
  racer.worldDrive = !racer.worldInTown;
  racer.worldNoDamage = !racer.worldInTown;
  racer.worldVisit = null;
  racer.ticketForkLock = false;
}

export function createWorldSimulation({
  track,
  p1Build,
  p1Color = null,
  p2Build = null,
  p2Color = null,
  player2Active = false,
  seed = 1,
  cargoState = null,
  spawn: spawnOverride = null,
  p2Spawn = null,
  career = null,
  ticketRaceHold = false,
} = {}) {
  if (!track || !p1Build) return { ok: false, error: 'Missing world track or vehicle.' };
  const p1Stats = cargoState
    ? computeBuildStatsWithCargo(p1Build, cargoState)
    : computeBuildStats(p1Build);
  // A saved pose (returning from a Time Trial) puts the car back where it was parked.
  const validPose = (pose) => Boolean(pose && Number.isFinite(pose.x) && Number.isFinite(pose.y));
  const spawn = validPose(spawnOverride)
    ? {
        x: spawnOverride.x,
        y: spawnOverride.y,
        heading: Number.isFinite(Number(spawnOverride.heading)) ? Number(spawnOverride.heading) : 0,
      }
    : findWorldSpawn(track);
  const racers = [];

  const p1Base = {
    ...VEHICLES[0],
    name: p1Build.name || 'DRIVER',
    ...(Array.isArray(p1Color) ? { color: [...p1Color] } : {}),
  };
  const p1Spec = applyBuildToSpec(p1Base, p1Stats);
  const p1 = createRacer(p1Spec, spawn, true, 0, track.getHeightAt(spawn.x, spawn.y), p1Stats.transmissionMode || 'AUTO', {
    build: p1Build,
    baseSpec: p1Base,
    seed,
    cargoWeightLbs: p1Stats.cargoWeight || 0,
  });
  p1.id = 'P1';
  p1.vehicleId = p1Build.isMinivan ? MOM_MINIVAN_VEHICLE_ID : 'player_suv';
  p1.isPlayer = true;
  p1.isHuman = true;
  p1.isLocalPlayer = true;
  p1.playerNum = 1;
  p1.startedRace = true;
  applyStartIntegrity(p1, spawnOverride);
  applyTrailer(p1, p1Build, track);
  racers.push(p1);

  let p2 = null;
  if (player2Active && p2Build) {
    const p2Stats = cargoState
      ? computeBuildStatsWithCargo(p2Build, cargoState)
      : computeBuildStats(p2Build);
    const p2Base = {
      ...VEHICLES[0],
      id: 'player-suv-2',
      name: `${p2Build.name || 'P2'} (P2)`,
      ...(Array.isArray(p2Color) ? { color: [...p2Color] } : {}),
    };
    const p2Spec = applyBuildToSpec(p2Base, p2Stats);
    const p2Slot = validPose(p2Spawn)
      ? { x: p2Spawn.x, y: p2Spawn.y, heading: Number(p2Spawn.heading) || 0 }
      : {
          x: spawn.x + Math.cos((spawn.heading || 0) + Math.PI / 2) * 14,
          y: spawn.y + Math.sin((spawn.heading || 0) + Math.PI / 2) * 14,
          heading: spawn.heading || 0,
        };
    p2 = createRacer(p2Spec, p2Slot, true, 1, track.getHeightAt(p2Slot.x, p2Slot.y), p2Stats.transmissionMode || 'AUTO', {
      build: p2Build,
      baseSpec: p2Base,
      seed,
      cargoWeightLbs: p2Stats.cargoWeight || 0,
    });
    p2.id = 'P2';
    p2.vehicleId = p2Build.isMinivan ? MOM_MINIVAN_VEHICLE_ID : 'player2_suv';
    p2.isPlayer = true;
    p2.isHuman = true;
    p2.isLocalPlayer = true;
    p2.playerNum = 2;
    p2.startedRace = true;
    applyStartIntegrity(p2, p2Spawn);
    applyTrailer(p2, p2Build, track);
    racers.push(p2);
  }

  const aiVehicles = selectBalancedAiVehicles([], WORLD_TRAFFIC_COUNT);
  for (let i = 0; i < WORLD_TRAFFIC_COUNT; i++) {
    const reverse = i >= 4;
    const lane = reverse ? -WORLD_LANE_OFFSET : WORLD_LANE_OFFSET;
    const t = ((i % 4) + 0.5) / 4;
    const slot = placeOnSpline(track, t, lane, reverse);
    const z = track.getHeightAt(slot.x, slot.y);
    const aiBase = aiVehicles[i] || VEHICLES[1];
    const spec = buildAiRacerSpec(aiBase, 'STANDARD');
    const racer = createRacer(spec, slot, false, i + 2, z, 'AUTO', {
      build: spec._build,
      baseSpec: spec._baseSpec,
      seed: seed + i + 1,
    });
    racer.id = `AI${i + 1}`;
    racer.isPlayer = false;
    racer.isHuman = false;
    racer.isLocalPlayer = false;
    racer.playerNum = 0;
    racer.worldTraffic = true;
    racer.worldReverse = reverse;
    racer.worldLane = lane;
    racer.worldOrigin = {
      x: slot.x,
      y: slot.y,
      z,
      heading: slot.heading || 0,
      splineT: t,
      lane,
      reverse,
    };
    // Outside-fence defaults until the first sim tick updates zone flags.
    racer.worldInTown = false;
    racer.worldDrive = true;
    racer.worldNoDamage = true;
    racer.worldVisit = null;
    racer.ticketForkLock = false;
    racer.startedRace = true;
    initAIProfile(racer, i, 1, seed + i);
    if (racer.ai) {
      racer.ai.preferredLane = lane;
      racer.ai.currentLane = lane;
    }
    racers.push(racer);
  }

  return {
    ok: true,
    track,
    racers,
    p1,
    p2,
    boulders: spawnTrackBoulders(track, seed),
    totalLaps: Infinity,
    countLaps: false,
    worldRules: true,
    includeAI: true,
    player2Active: Boolean(p2),
    seed,
    raceTime: 0,
    tick: 0,
    sorted: [...racers],
    allHumansDone: false,
    ticketCtx: makeTicketVisitContext(career, { raceHold: ticketRaceHold }),
    ticketLivePending: 0,
    ticketRaiseLive: false,
  };
}
