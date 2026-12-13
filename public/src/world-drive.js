// Cedar Valley free-drive setup. Shares the race simulation shape so the
// existing 60 Hz stepper can run it, with world rules layered on top.

import { VEHICLES, SPEED_SCALE, buildAiRacerSpec, selectBalancedAiVehicles, applyBuildToSpec } from './config.js';
import { SURFACE_TYPES } from './track-data.js';
import { PARTS_CATALOG, computeBuildStats, getInstalledPartsForSlot } from './parts-data.js';
import { createRacer, spawnTrackBoulders } from './physics.js';
import { initAIProfile } from './ai.js';
import {
  TIME_STOP_SIZE,
  WORLD_TRAFFIC_COUNT,
  WORLD_LANE_OFFSET,
  WORLD_SPEED_CAP_MPH,
  findPoiAt,
} from './world-pois.js';

export const WORLD_SPEED_CAP = WORLD_SPEED_CAP_MPH * SPEED_SCALE;

export function makeMinivanBuild() {
  return {
    id: 'minivan',
    name: "MOM'S MINIVAN",
    chassisId: 'compact_2dr',
    chassisQuality: 'STANDARD',
    colorIdx: 4,
    parts: {},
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

function applyTrailer(racer, build) {
  const cap = trailerOnBuild(build);
  if (!cap) return;
  racer.trailerLength = Number(cap.trailerLength) || 14;
  racer.trailerSheetKey = cap.trailerSheet || 'small';
}

export function findWorldSpawn(track) {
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

function placeOnSpline(track, t, lateral, reverse) {
  const pt = track.sampleAtT(t);
  const heading = (pt.heading || 0) + (reverse ? Math.PI : 0);
  return {
    x: pt.x + (pt.nx || 0) * lateral,
    y: pt.y + (pt.ny || 0) * lateral,
    heading,
  };
}

export function createWorldSimulation({
  track,
  p1Build,
  p1Color = null,
  p2Build = null,
  p2Color = null,
  player2Active = false,
  seed = 1,
} = {}) {
  if (!track || !p1Build) return { ok: false, error: 'Missing world track or vehicle.' };
  const p1Stats = computeBuildStats(p1Build);
  const spawn = findWorldSpawn(track);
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
  });
  p1.id = 'P1';
  p1.vehicleId = 'player_suv';
  p1.isPlayer = true;
  p1.isHuman = true;
  p1.isLocalPlayer = true;
  p1.playerNum = 1;
  p1.worldDrive = true;
  p1.worldNoDamage = true;
  p1.startedRace = true;
  applyTrailer(p1, p1Build);
  racers.push(p1);

  let p2 = null;
  if (player2Active && p2Build) {
    const p2Stats = computeBuildStats(p2Build);
    const p2Base = {
      ...VEHICLES[0],
      id: 'player-suv-2',
      name: `${p2Build.name || 'P2'} (P2)`,
      ...(Array.isArray(p2Color) ? { color: [...p2Color] } : {}),
    };
    const p2Spec = applyBuildToSpec(p2Base, p2Stats);
    const p2Slot = {
      x: spawn.x + Math.cos((spawn.heading || 0) + Math.PI / 2) * 14,
      y: spawn.y + Math.sin((spawn.heading || 0) + Math.PI / 2) * 14,
      heading: spawn.heading || 0,
    };
    p2 = createRacer(p2Spec, p2Slot, true, 1, track.getHeightAt(p2Slot.x, p2Slot.y), p2Stats.transmissionMode || 'AUTO', {
      build: p2Build,
      baseSpec: p2Base,
      seed,
    });
    p2.id = 'P2';
    p2.vehicleId = 'player2_suv';
    p2.isPlayer = true;
    p2.isHuman = true;
    p2.isLocalPlayer = true;
    p2.playerNum = 2;
    p2.worldDrive = true;
    p2.worldNoDamage = true;
    p2.startedRace = true;
    applyTrailer(p2, p2Build);
    racers.push(p2);
  }

  const aiVehicles = selectBalancedAiVehicles([], WORLD_TRAFFIC_COUNT);
  for (let i = 0; i < WORLD_TRAFFIC_COUNT; i++) {
    const reverse = i >= 4;
    const lane = reverse ? -WORLD_LANE_OFFSET : WORLD_LANE_OFFSET;
    const t = ((i % 4) + 0.5) / 4;
    const slot = placeOnSpline(track, t, lane, reverse);
    const aiBase = aiVehicles[i] || VEHICLES[1];
    const spec = buildAiRacerSpec(aiBase, 'STANDARD');
    const racer = createRacer(spec, slot, false, i + 2, track.getHeightAt(slot.x, slot.y), 'AUTO', {
      build: spec._build,
      baseSpec: spec._baseSpec,
      seed: seed + i + 1,
    });
    racer.id = `AI${i + 1}`;
    racer.isPlayer = false;
    racer.isHuman = false;
    racer.isLocalPlayer = false;
    racer.playerNum = 0;
    racer.worldDrive = true;
    racer.worldNoDamage = true;
    racer.worldReverse = reverse;
    racer.worldLane = lane;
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
  };
}
