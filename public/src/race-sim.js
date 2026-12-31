// Shared Isomorphic Race Simulation Module (Browser + Node.js)
// Single source of truth for race initialization, normalized inputs, RLE codec,
// fixed-timestep 60 Hz simulation stepping, track buffer digests, and state diagnostics.

import {
  VEHICLES,
  TOTAL_LAPS,
  RACE_GRID_SIZE,
  TOURNAMENT_POINTS,
  DNF_REASONS,
  SPEED_SCALE,
  applyBuildToSpec,
  buildAiRacerSpec,
  selectBalancedAiVehicles,
  getAiVehiclesByIds,
  getWeatherMode,
} from './config.js';
import { MAPS, getCupById, getCupClassById, getTournamentLaps } from './track-data.js';
import { CHASSIS_CATALOG, computeBuildStats, cloneBuildForRace } from './parts-data.js';
import {
  detachRaceExtras,
  buildRaceExtrasStash,
  parkRaceInventory,
} from './race-extras.js';
import {
  createRacer,
  restingHeightAt,
  spawnTrackBoulders,
} from './physics.js';
import { initAIProfile, computeAIInput } from './ai.js';
import { aiTraceActive, emitAIDecision } from './ai/trace.js';
import { prepareRouteBakes, routeBakeDigest } from './route-bake.js';
import { stepWorld } from './sim/world-step.js';
import { getSimCompatHash } from './sim/compat.js';
export { stepWorld, quantizeRacerState, quantizeWorld } from './sim/world-step.js';
import { isInTimeStop, WORLD_SPEED_CAP_MPH } from './world-pois.js';
import { respawnWorldTraffic } from './world-drive.js';
import { updateTicketVisits, ticketVisitInput } from './track-tickets.js';
import {
  RACER_STATE_FLOATS,
  RACER_STATE_EXACT,
  AI_STATE_FLOATS,
  AI_STATE_EXACT,
  AI_STATE_MAPS,
  AI_STATE_ARRAYS,
  BOULDER_STATE_FLOATS,
  BOULDER_STATE_EXACT,
  specScalars,
} from './sim/state-fields.js';

// 5: physics v5 force model (real mass, P/T/CdA, no speed caps).
// 6: same force model, rebalanced LOW / STANDARD / HIGH part stats (slower laps, new par times).
// Replays and sessions of any other version are rejected.
export const SIM_PROTOCOL_VERSION = 6;
export { EXTRA_PARTS, detachRaceExtras, reattachRaceExtras, buildRaceExtrasStash } from './race-extras.js';
export const FIXED_DT = 1 / 60;

/** Engine compatibility hash for this protocol (see sim/compat.js). */
export function simCompatHash() {
  return getSimCompatHash(SIM_PROTOCOL_VERSION);
}

/** Cedar Valley: pit strips charge Integrity but never fix parts (tows and garages do that). */
const WORLD_STEP_RULES = { pitRepair: false };

/**
 * Refuse a race whose rules are not the ones this process runs. Returns null when
 * compatible, otherwise a VERSION_MISMATCH result (never re-scored, nothing charged).
 *   clientCompat: the hash the browser computed (stale cached page if different)
 *   descriptor:   a stored session descriptor (protocol, engine hash, track digest)
 *   track:        the server's track for that descriptor, to compare its digest
 */
export function checkSimCompat({ clientCompat = null, descriptor = null, track = null } = {}) {
  const current = simCompatHash();
  const mismatch = (scope, error) => ({ ok: false, status: 409, code: 'VERSION_MISMATCH', scope, error, serverCompat: current });
  if (clientCompat != null && String(clientCompat) !== current) {
    return mismatch('client', 'Full Send has been updated. Reload the page to race.');
  }
  if (descriptor) {
    if (Number(descriptor.version) !== SIM_PROTOCOL_VERSION || descriptor.compat !== current) {
      return mismatch('session', 'This race started under a previous version of the game and cannot be scored. Nothing was charged.');
    }
    if (track && descriptor.trackDigest) {
      const digest = computeTrackBufferDigest(track);
      if (!digest || digest.combined !== descriptor.trackDigest) {
        return mismatch('track', 'The track changed after this race started, so it cannot be scored. Nothing was charged.');
      }
    }
  }
  return null;
}
export const MAX_REPLAY_TICKS = 60 * 60 * 15; // 15 minutes max per race
export const MAX_CHECKPOINTS = 600;
export const REPLAY_CHECKPOINT_INTERVAL = 120;
export const PLAYER2_VEHICLE_ID = 'player-suv-2';
export { TOURNAMENT_POINTS };

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Starting integrity for a human car, from a { [buildId]: integrity } map recorded
 * when the player arrived at a track POI. Cars not in the map (or no map) start full.
 */
export function resolveStartIntegrity(startIntegrityByBuild, buildId) {
  if (!startIntegrityByBuild || typeof startIntegrityByBuild !== 'object' || buildId == null) return 100;
  const v = Number(startIntegrityByBuild[buildId]);
  if (!Number.isFinite(v)) return 100;
  return clamp(Math.round(v * 100) / 100, 1, 100);
}

/** Sanitize a client-sent { [buildId]: integrity } map (string keys, 1..100 values, max 4). */
export function sanitizeStartIntegrityMap(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out = {};
  let n = 0;
  for (const [id, val] of Object.entries(raw)) {
    if (n >= 4) break;
    if (typeof id !== 'string' || id.length === 0 || id.length > 64) continue;
    const v = Number(val);
    if (!Number.isFinite(v)) continue;
    out[id] = clamp(Math.round(v * 100) / 100, 1, 100);
    n += 1;
  }
  return n > 0 ? out : null;
}

/**
 * Quantize analog axis to deterministic 1/1000 precision before simulation and encoding.
 * Ensures identical IEEE-754 values across JSON serialization and improves RLE compression.
 */
function quantizeAxis(v, lo, hi) {
  const num = Number(v);
  if (!Number.isFinite(num)) return 0;
  const clamped = clamp(num, lo, hi);
  const q = Math.round(clamped * 1000) / 1000;
  return Object.is(q, -0) ? 0 : q;
}

export function isRacerDone(r) {
  return Boolean(r && (r.finished || r.exploded));
}

export function makeNeutralInput() {
  return {
    throttle: 0,
    brake: 0,
    reverse: false,
    steer: 0,
    lean: 0,
    drift: false,
    boost: false,
    shiftUp: false,
    shiftDown: false,
    toggle4wd: false,
  };
}

/**
 * Normalize raw keyboard/gamepad/AI input into the exact canonical input object
 * consumed by both physics and RLE recording.
 */
export function normalizeRaceInput(raw, { quantize = true } = {}) {
  if (!raw || typeof raw !== 'object') return makeNeutralInput();
  const normAxis = (v, lo, hi) => {
    const num = Number(v);
    if (!Number.isFinite(num)) return 0;
    const c = clamp(num, lo, hi);
    if (!quantize) return Object.is(c, -0) ? 0 : c;
    const q = Math.round(c * 1000) / 1000;
    return Object.is(q, -0) ? 0 : q;
  };
  return {
    throttle: normAxis(raw.throttle, 0, 1),
    brake: normAxis(raw.brake, 0, 1),
    reverse: Boolean(raw.reverse),
    steer: normAxis(raw.steer, -1, 1),
    lean: 0,
    drift: Boolean(raw.drift),
    boost: Boolean(raw.boost),
    shiftUp: Boolean(raw.shiftUp),
    shiftDown: Boolean(raw.shiftDown),
    toggle4wd: Boolean(raw.toggle4wd),
  };
}

export function encodeInputFlags(input) {
  return (
    (input.drift ? 1 : 0) |
    (input.boost ? 2 : 0) |
    (input.shiftUp ? 4 : 0) |
    (input.shiftDown ? 8 : 0) |
    (input.reverse ? 16 : 0) |
    (input.toggle4wd ? 32 : 0)
  );
}

/**
 * Append one normalized input frame to an RLE array:
 *   [[count, throttle, brake, steer, flags], ...]
 * Enforces MAX_REPLAY_TICKS cap if tickCounter is tracked.
 */
export function encodeRaceInputFrame(rleArr, normalizedInput, maxTicks = MAX_REPLAY_TICKS) {
  if (!Array.isArray(rleArr) || !normalizedInput) return false;
  const t = quantizeAxis(normalizedInput.throttle, 0, 1);
  const b = quantizeAxis(normalizedInput.brake, 0, 1);
  const s = quantizeAxis(normalizedInput.steer, -1, 1);
  const flags = encodeInputFlags(normalizedInput);

  // Track total encoded ticks on a non-enumerable or helper count when needed;
  // callers also cap by sess.tickCount <= maxTicks.
  const last = rleArr.length > 0 ? rleArr[rleArr.length - 1] : null;
  if (last && last[1] === t && last[2] === b && last[3] === s && last[4] === flags) {
    if (last[0] < maxTicks) {
      last[0] += 1;
      return true;
    }
    return false;
  }
  rleArr.push([1, t, b, s, flags]);
  return true;
}

/**
 * Strictly decode RLE input array. Rejects malformed entries, non-finite numbers,
 * negative/zero counts, unknown flag bits, or tick counts exceeding maxTicks.
 */
export function decodeInputsRLEStrict(rle, maxTicks = MAX_REPLAY_TICKS) {
  if (!Array.isArray(rle)) {
    return { ok: false, code: 'INVALID_INPUT_LOG', error: 'Input log must be an array.', frames: [], totalTicks: 0 };
  }
  const frames = [];
  let totalTicks = 0;

  for (let i = 0; i < rle.length; i++) {
    const entry = rle[i];
    if (!Array.isArray(entry) || entry.length !== 5) {
      return {
        ok: false,
        code: 'INVALID_INPUT_LOG',
        error: `Malformed RLE entry at index ${i}.`,
        frames: [],
        totalTicks: 0,
      };
    }

    const rawCount = entry[0];
    const rawThrottle = entry[1];
    const rawBrake = entry[2];
    const rawSteer = entry[3];
    const rawFlags = entry[4];

    if (
      typeof rawCount !== 'number' || !Number.isInteger(rawCount) || rawCount <= 0 ||
      typeof rawThrottle !== 'number' || !Number.isFinite(rawThrottle) || rawThrottle < 0 || rawThrottle > 1 ||
      typeof rawBrake !== 'number' || !Number.isFinite(rawBrake) || rawBrake < 0 || rawBrake > 1 ||
      typeof rawSteer !== 'number' || !Number.isFinite(rawSteer) || rawSteer < -1 || rawSteer > 1 ||
      typeof rawFlags !== 'number' || !Number.isInteger(rawFlags) || rawFlags < 0 || (rawFlags & ~63) !== 0
    ) {
      return {
        ok: false,
        code: 'INVALID_INPUT_LOG',
        error: `Out-of-range or non-finite RLE values at index ${i}.`,
        frames: [],
        totalTicks: 0,
      };
    }

    if (totalTicks + rawCount > maxTicks) {
      return {
        ok: false,
        code: 'INPUT_LOG_TOO_LONG',
        error: `Input log exceeds maximum allowed ticks (${maxTicks}).`,
        frames: [],
        totalTicks: 0,
      };
    }

    const frame = {
      throttle: Object.is(rawThrottle, -0) ? 0 : rawThrottle,
      brake: Object.is(rawBrake, -0) ? 0 : rawBrake,
      reverse: Boolean(rawFlags & 16),
      steer: Object.is(rawSteer, -0) ? 0 : rawSteer,
      lean: 0,
      drift: Boolean(rawFlags & 1),
      boost: Boolean(rawFlags & 2),
      shiftUp: Boolean(rawFlags & 4),
      shiftDown: Boolean(rawFlags & 8),
      toggle4wd: Boolean(rawFlags & 32),
    };

    for (let k = 0; k < rawCount; k++) {
      frames.push(frame);
    }
    totalTicks += rawCount;
  }

  return { ok: true, frames, totalTicks };
}

/**
 * Legacy-compatible wrapper returning the decoded frames array (empty on invalid input).
 */
export function decodeInputsRLE(rle, maxTicks = MAX_REPLAY_TICKS) {
  const res = decodeInputsRLEStrict(rle, maxTicks);
  return res.ok ? res.frames : [];
}

/**
 * Fast deterministic FNV-1a 32-bit hash helper (isomorphic).
 */
function fnv1aUpdateByte(h, byte) {
  h ^= (byte & 0xff);
  return Math.imul(h, 0x01000193) >>> 0;
}

function fnv1aUpdateInt32(h, val) {
  const v = val | 0;
  h = fnv1aUpdateByte(h, v & 0xff);
  h = fnv1aUpdateByte(h, (v >>> 8) & 0xff);
  h = fnv1aUpdateByte(h, (v >>> 16) & 0xff);
  h = fnv1aUpdateByte(h, (v >>> 24) & 0xff);
  return h;
}

const _f64Buf = new ArrayBuffer(8);
const _f64View = new Float64Array(_f64Buf);
const _u32View = new Uint32Array(_f64Buf);

function fnv1aUpdateFloat64(h, num) {
  const v = Number.isFinite(num) ? (Object.is(num, -0) ? 0 : num) : 0;
  _f64View[0] = v;
  h = fnv1aUpdateInt32(h, _u32View[0]);
  h = fnv1aUpdateInt32(h, _u32View[1]);
  return h;
}

function fnv1aUpdateString(h, str) {
  const s = String(str ?? '');
  h = fnv1aUpdateInt32(h, s.length);
  for (let i = 0; i < s.length; i++) {
    h = fnv1aUpdateByte(h, s.charCodeAt(i));
  }
  return h;
}

function fnv1aUpdateBytes(h, data) {
  if (!data) return fnv1aUpdateInt32(h, -1);
  const len = data.length >>> 0;
  h = fnv1aUpdateInt32(h, len);
  for (let i = 0; i < len; i++) {
    h = fnv1aUpdateByte(h, data[i]);
  }
  return h;
}

/** Hash a float at 1e-6 precision; NaN/Infinity/null get their own markers instead of reading as 0. */
function hashFloat(h, v) {
  if (v == null) return fnv1aUpdateInt32(h, 0x6e756c6c);
  if (!Number.isFinite(v)) return fnv1aUpdateString(h, String(v));
  return fnv1aUpdateFloat64(h, q6(v));
}

function hashExact(h, v) {
  if (v == null) return fnv1aUpdateInt32(h, 0x6e756c6c);
  if (typeof v === 'number') return fnv1aUpdateFloat64(h, v);
  if (typeof v === 'boolean') return fnv1aUpdateInt32(h, v ? 1 : 2);
  return fnv1aUpdateString(h, v);
}

/** Hash plain nested data (sorted keys; functions and typed-array views are skipped). */
function hashPlainValue(h, v) {
  if (typeof v === 'number') return hashFloat(h, v);
  if (v == null || typeof v !== 'object') return typeof v === 'function' ? h : hashExact(h, v);
  if (Array.isArray(v)) {
    h = fnv1aUpdateInt32(h, v.length);
    for (let i = 0; i < v.length; i++) h = hashPlainValue(h, v[i]);
    return h;
  }
  if (ArrayBuffer.isView(v)) return h;
  for (const key of Object.keys(v).sort()) {
    h = fnv1aUpdateString(h, key);
    h = hashPlainValue(h, v[key]);
  }
  return h;
}

/**
 * Compute a deterministic digest of the Track's physics-relevant decoded buffers
 * (surfaceData, heightValues, mudData, collidableScenery, water levels, structures, dimensions).
 * Used to verify byte-level parity between Browser canvas decoding and Node pngjs decoding.
 */
export function computeTrackBufferDigest(track) {
  if (!track) return null;
  let hSurf = 0x811c9dc5;
  hSurf = fnv1aUpdateInt32(hSurf, track.width || 0);
  hSurf = fnv1aUpdateInt32(hSurf, track.height || 0);
  hSurf = fnv1aUpdateBytes(hSurf, track.surfaceData);

  let hHeight = 0x811c9dc5;
  hHeight = fnv1aUpdateInt32(hHeight, track.heightW || 0);
  hHeight = fnv1aUpdateInt32(hHeight, track.heightH || 0);
  if (track.heightValues) {
    hHeight = fnv1aUpdateInt32(hHeight, track.heightValues.length);
    for (let i = 0; i < track.heightValues.length; i++) {
      // Quantize to integer 1/1024 to be immune to float32 vs float64 representation noise
      hHeight = fnv1aUpdateInt32(hHeight, Math.round(track.heightValues[i] * 1024));
    }
  }

  let hMud = 0x811c9dc5;
  hMud = fnv1aUpdateInt32(hMud, track.isRain ? 1 : 0);
  hMud = fnv1aUpdateBytes(hMud, track.mudData);

  let hScenery = 0x811c9dc5;
  const sc = Array.isArray(track.collidableScenery) ? track.collidableScenery : [];
  hScenery = fnv1aUpdateInt32(hScenery, sc.length);
  for (let i = 0; i < sc.length; i++) {
    const item = sc[i];
    hScenery = fnv1aUpdateInt32(hScenery, Math.round((item.x || 0) * 16));
    hScenery = fnv1aUpdateInt32(hScenery, Math.round((item.y || 0) * 16));
    hScenery = fnv1aUpdateInt32(hScenery, Math.round((item.radius || 0) * 16));
    hScenery = fnv1aUpdateString(hScenery, item.type || '');
  }

  let hWater = 0x811c9dc5;
  if (track.waterLevelMap) {
    hWater = fnv1aUpdateInt32(hWater, track.waterLevelMap.length);
    for (let i = 0; i < track.waterLevelMap.length; i++) {
      hWater = fnv1aUpdateInt32(hWater, Math.round(track.waterLevelMap[i] * 1024));
    }
  }

  // Runtime structures carry derived geometry, so hash the authored definitions plus seated base.
  let hStruct = 0x811c9dc5;
  const structures = Array.isArray(track.structures) ? track.structures : [];
  hStruct = fnv1aUpdateInt32(hStruct, structures.length);
  for (let i = 0; i < structures.length; i++) {
    hStruct = hashPlainValue(hStruct, structures[i]);
  }

  const hex = (h) => h.toString(16).padStart(8, '0');
  // AI route choice: baked route key (spline geometry, buffers, benchmark builds) and danger values.
  const routeHash = Array.isArray(track.branches) && track.mapDef ? routeBakeDigest(track) : '00000000';
  const combined = [...[hSurf, hHeight, hMud, hScenery, hWater, hStruct].map(hex), routeHash].join(':');
  return {
    mapId: track.mapDef ? track.mapDef.id : null,
    isRain: Boolean(track.isRain),
    width: track.width || 0,
    height: track.height || 0,
    sceneryCount: sc.length,
    surfaceHash: hSurf.toString(16).padStart(8, '0'),
    heightHash: hHeight.toString(16).padStart(8, '0'),
    mudHash: hMud.toString(16).padStart(8, '0'),
    sceneryHash: hScenery.toString(16).padStart(8, '0'),
    waterHash: hex(hWater),
    structureHash: hex(hStruct),
    routeHash,
    combined,
  };
}

/**
 * Practice and the open world run maps that are not in MAPS (custom maps, the master map).
 * Every mode that pays out or ranks must name a real MAPS entry.
 */
export function isNonCompetitiveMode(mode) {
  return mode === 'PRACTICE' || mode === 'WORLD';
}

/**
 * Build a canonical race descriptor shared verbatim between server and client.
 */
export function buildRaceDescriptor({
  mode = 'TIME_TRIAL',
  raceId = null,
  round = 0,
  mapId,
  weather = 'clear',
  isRain = null,
  totalLaps = null,
  includeAI = false,
  classId = 'STANDARD',
  seed = 1,
  player2Active = false,
  p1Build,
  p2Build = null,
  aiVehicleIds = null,
  p1Color = null,
  p2Color = null,
  // Cargo/trailer are parked for races; callers may still pass these for API
  // compatibility, but they are forced to 0 after detachRaceExtras.
  p1CargoWeightLbs = 0,
  p2CargoWeightLbs = 0,
  cargoState = null,
  // { [buildId]: integrity } recorded at a track POI; contests/tournaments only.
  startIntegrityByBuild = null,
  // POI race pool ({ homeBuildIds, includeTow }). Contest/tournament starts park its cargo parts.
  racePool = null,
}) {
  const mapDef = MAPS.find((m) => m.id === mapId)
    || (isNonCompetitiveMode(mode) && mapId ? { id: mapId } : null);
  if (!mapDef) throw new Error(`Unknown mapId for a ${mode} race: ${mapId}`);
  const weatherMode = getWeatherMode(weather, isRain != null ? Boolean(isRain) : undefined);
  const effectiveLaps = (Number.isFinite(totalLaps) && totalLaps > 0)
    ? Math.floor(totalLaps)
    : (includeAI ? getTournamentLaps(mapDef.cup, mapDef) : (mapDef.laps || TOTAL_LAPS));
  const p2On = Boolean(player2Active);

  // Park vehicle cargo, trailer option, and trailer cargo for the race session.
  const p1Detached = detachRaceExtras(p1Build, cargoState);
  const frozenP1 = p1Detached.raceBuild;
  const p1Extras = p1Detached.extras;
  const p2Detached = p2On
    ? detachRaceExtras(p2Build || p1Build, cargoState)
    : { raceBuild: null, extras: [], cargoWeightLbs: 0 };
  const frozenP2 = p2Detached.raceBuild;
  const p2Extras = p2Detached.extras;
  const parkPool = (mode === 'CONTEST' || mode === 'TOURNAMENT') && racePool && cargoState;
  const raceInventory = parkPool ? parkRaceInventory(cargoState, racePool) : null;

  // Race builds never carry cargo mass (trailer + bed cargo are in extras).
  const p1Cargo = 0;
  const p2Cargo = 0;
  const p1Stats = frozenP1 ? computeBuildStats(frozenP1, { cargoWeightLbs: p1Cargo }) : null;
  const p2Stats = frozenP2 ? computeBuildStats(frozenP2, { cargoWeightLbs: p2Cargo }) : null;

  let resolvedAiIds = [];
  if (includeAI) {
    const count = RACE_GRID_SIZE;
    const humanChassisIds = p2On
      ? [(frozenP1?.chassisId || p1Stats?.body), (frozenP2?.chassisId || p2Stats?.body)]
      : [(frozenP1?.chassisId || p1Stats?.body)];
    let aiVehicles = [];
    if (Array.isArray(aiVehicleIds) && aiVehicleIds.length > 0) {
      aiVehicles = getAiVehiclesByIds(aiVehicleIds);
    }
    if (aiVehicles.length < count - humanChassisIds.length) {
      aiVehicles = selectBalancedAiVehicles(humanChassisIds, count);
    }
    resolvedAiIds = aiVehicles.map((v) => v.id);
  }

  return {
    version: SIM_PROTOCOL_VERSION,
    compat: simCompatHash(),
    mode,
    raceId,
    round: Number.isInteger(round) ? round : 0,
    mapId: mapDef.id,
    weather: weatherMode.id,
    isRain: Boolean(weatherMode.isRain),
    totalLaps: effectiveLaps,
    includeAI: Boolean(includeAI),
    classId: getCupClassById(classId).id,
    seed: Number.isFinite(Number(seed)) ? (Number(seed) >>> 0 || 1) : 1,
    player2Active: p2On,
    p1Build: frozenP1,
    p2Build: frozenP2,
    aiVehicleIds: resolvedAiIds,
    p1Color: Array.isArray(p1Color) ? [...p1Color] : null,
    p2Color: Array.isArray(p2Color) ? [...p2Color] : null,
    p1CargoWeightLbs: p1Cargo,
    p2CargoWeightLbs: p2Cargo,
    p1Extras,
    p2Extras,
    extras: buildRaceExtrasStash(p1Extras, p2Extras, raceInventory),
    raceInventory,
    p1StartIntegrity: resolveStartIntegrity(startIntegrityByBuild, frozenP1 && frozenP1.id),
    p2StartIntegrity: p2On ? resolveStartIntegrity(startIntegrityByBuild, frozenP2 && frozenP2.id) : 100,
  };
}

/**
 * Rebuild an unsettled session's descriptor under the rules this process runs, after an
 * update landed mid-session. Same mode, race, round, map, weather, laps, seed, builds,
 * AI field, parked extras and start integrity; only the rules (and anything they derive)
 * change. The round is raced again from the start: old inputs are never re-scored.
 */
export function reissueRaceDescriptor(old) {
  const next = buildRaceDescriptor({
    mode: old.mode,
    raceId: old.raceId,
    round: old.round,
    mapId: old.mapId,
    weather: old.weather,
    isRain: old.isRain,
    totalLaps: old.totalLaps,
    includeAI: old.includeAI,
    classId: old.classId,
    seed: old.seed,
    player2Active: old.player2Active,
    p1Build: old.p1Build,
    p2Build: old.p2Build,
    aiVehicleIds: old.aiVehicleIds,
    p1Color: old.p1Color,
    p2Color: old.p2Color,
  });
  next.p1Extras = old.p1Extras ?? next.p1Extras;
  next.p2Extras = old.p2Extras ?? next.p2Extras;
  next.extras = old.extras ?? next.extras;
  next.raceInventory = old.raceInventory ?? next.raceInventory;
  next.p1StartIntegrity = old.p1StartIntegrity ?? next.p1StartIntegrity;
  next.p2StartIntegrity = old.p2StartIntegrity ?? next.p2StartIntegrity;
  next.reissuedFrom = old.compat || `v${old.version ?? '?'}`;
  return next;
}

/**
 * Deterministically create a race simulation state solely from a RaceDescriptor and Track.
 * Never reads global garage/playerStore state.
 */
export function createRaceSimulation(descriptor, track, { allowIncomplete = false } = {}) {
  if (!descriptor || !track) {
    return { ok: false, code: 'INVALID_DESCRIPTOR', error: 'Missing race descriptor or track.' };
  }
  const mapDef = MAPS.find((m) => m.id === descriptor.mapId)
    || (isNonCompetitiveMode(descriptor.mode) ? track.mapDef : null);
  if (!mapDef) {
    return { ok: false, code: 'UNKNOWN_MAP', error: `Unknown mapId: ${descriptor.mapId}` };
  }
  if (typeof track.setWeather === 'function') {
    track.setWeather(descriptor.weather || (descriptor.isRain ? 'rain' : 'clear'));
  }
  // Load (or bake) the AI route costs before the first tick, never mid-race.
  prepareRouteBakes(track);

  // Defensive: races never carry vehicle/trailer cargo or an installed trailer.
  const p1Detached = detachRaceExtras(descriptor.p1Build, null);
  const p1Build = p1Detached.raceBuild;
  const p1CargoWeightLbs = 0;
  for (const build of [p1Build, descriptor.player2Active ? descriptor.p2Build : null]) {
    if (build && !CHASSIS_CATALOG[build.chassisId]) {
      return { ok: false, code: 'UNKNOWN_CHASSIS', error: `Unknown chassisId: ${build.chassisId}` };
    }
  }
  const p1Stats = p1Build ? computeBuildStats(p1Build, { cargoWeightLbs: p1CargoWeightLbs }) : null;
  if (!p1Build || !p1Stats || (!allowIncomplete && !p1Stats.isRaceReady)) {
    return { ok: false, code: 'BUILD_NOT_READY', error: 'Player 1 build is not race-ready.' };
  }

  const p2On = Boolean(descriptor.player2Active);
  const p2Detached = p2On ? detachRaceExtras(descriptor.p2Build || p1Build, null) : { raceBuild: null };
  const p2Build = p2Detached.raceBuild;
  const p2CargoWeightLbs = 0;
  const p2Stats = p2On ? computeBuildStats(p2Build, { cargoWeightLbs: p2CargoWeightLbs }) : null;
  if (p2On && (!p2Build || !p2Stats || (!allowIncomplete && !p2Stats.isRaceReady))) {
    return { ok: false, code: 'BUILD_NOT_READY', error: 'Player 2 build is not race-ready.' };
  }

  const includeAI = Boolean(descriptor.includeAI);
  const seed = Number.isFinite(Number(descriptor.seed)) ? Number(descriptor.seed) : 1337;
  const isPractice = descriptor.mode === 'PRACTICE';
  const totalLaps = isPractice
    ? Infinity
    : ((Number.isFinite(descriptor.totalLaps) && descriptor.totalLaps > 0)
        ? Math.floor(descriptor.totalLaps)
        : (includeAI ? getTournamentLaps(mapDef.cup, mapDef) : (mapDef.laps || TOTAL_LAPS)));

  const count = includeAI ? RACE_GRID_SIZE : (p2On ? 2 : 1);
  const grid = track.getStartGrid(count);
  const p1GridIndex = includeAI ? (p2On ? count - 2 : count - 1) : 0;
  const p2GridIndex = includeAI ? count - 1 : 1;

  const humanChassisIds = p2On
    ? [p1Build.chassisId || p1Stats.body, p2Build.chassisId || p2Stats.body]
    : [p1Build.chassisId || p1Stats.body];

  let aiVehicles = [];
  if (includeAI) {
    if (Array.isArray(descriptor.aiVehicleIds) && descriptor.aiVehicleIds.length > 0) {
      aiVehicles = getAiVehiclesByIds(descriptor.aiVehicleIds);
    }
    if (aiVehicles.length < count - humanChassisIds.length) {
      aiVehicles = selectBalancedAiVehicles(humanChassisIds, count);
    }
  }

  const cupDef = getCupById(mapDef.cup);
  const aiDifficulty = (cupDef && cupDef.aiDifficulty) || 1.0;
  const cupClass = getCupClassById(descriptor.classId || 'STANDARD');

  const racers = [];
  let p1 = null;
  let p2 = null;
  let aiSlot = 0;
  let aiVehicleIdx = 0;

  for (let i = 0; i < count; i++) {
    const isP1 = i === 0;
    const isP2 = p2On && i === 1;
    const isHuman = isP1 || isP2;
    let spec;
    let baseSpec;
    let racerBuild = null;
    let slotIdx;

    if (isP1) {
      baseSpec = {
        ...VEHICLES[0],
        name: p1Build.name,
        ...(Array.isArray(descriptor.p1Color) ? { color: [...descriptor.p1Color] } : {}),
      };
      spec = applyBuildToSpec(baseSpec, p1Stats);
      racerBuild = p1Build;
      slotIdx = p1GridIndex;
    } else if (isP2) {
      baseSpec = {
        ...VEHICLES[0],
        id: PLAYER2_VEHICLE_ID,
        name: `${p2Build.name} (P2)`,
        ...(Array.isArray(descriptor.p2Color) ? { color: [...descriptor.p2Color] } : {}),
      };
      spec = applyBuildToSpec(baseSpec, p2Stats);
      racerBuild = p2Build;
      slotIdx = p2GridIndex;
    } else {
      const aiBase = aiVehicles[aiVehicleIdx++] || VEHICLES[1];
      spec = buildAiRacerSpec(aiBase, cupClass.id);
      baseSpec = spec._baseSpec;
      racerBuild = spec._build;
      slotIdx = aiSlot++;
    }

    const slot = grid[slotIdx];
    const initialZ = restingHeightAt(track, slot.x, slot.y, slot.heading);
    const transMode = isP1 ? p1Stats.transmissionMode : (isP2 ? p2Stats.transmissionMode : 'AUTO');
    const racer = createRacer(spec, slot, isHuman, i, initialZ, transMode, {
      build: racerBuild,
      baseSpec,
      seed,
      cargoWeightLbs: isP1 ? p1CargoWeightLbs : (isP2 ? p2CargoWeightLbs : 0),
    });
    if (isP1) {
      racer.id = 'P1';
      racer.vehicleId = 'player_suv';
      racer.isPlayer = true;
      racer.isHuman = true;
      racer.isLocalPlayer = true;
    } else if (isP2) {
      racer.id = 'P2';
      racer.vehicleId = 'player2_suv';
      racer.isPlayer = true;
      racer.isHuman = true;
      racer.isLocalPlayer = true;
    } else {
      racer.isPlayer = false;
      racer.isHuman = false;
      racer.isLocalPlayer = false;
    }
    racer.playerNum = isP1 ? 1 : (isP2 ? 2 : 0);
    if (isHuman) {
      const startInt = Number(isP1 ? descriptor.p1StartIntegrity : descriptor.p2StartIntegrity);
      if (Number.isFinite(startInt)) racer.integrity = clamp(startInt, 1, 100);
    }
    if (!isHuman) {
      initAIProfile(racer, slotIdx, aiDifficulty, seed);
    }
    racers.push(racer);
    if (isP1) p1 = racer;
    if (isP2) p2 = racer;
  }

  const boulders = spawnTrackBoulders(track, seed);
  // Each AI build's own route costs, searched now rather than at the first fork.
  prepareRouteBakes(track, racers.filter((r) => !r.isHuman).map((r) => r.spec));

  return {
    ok: true,
    descriptor,
    track,
    mapDef,
    racers,
    p1,
    p2,
    boulders,
    totalLaps,
    countLaps: !isPractice,
    includeAI,
    player2Active: p2On,
    seed,
    raceTime: 0,
    tick: 0,
    sorted: [...racers],
    allHumansDone: false,
  };
}

/**
 * Deterministic rankings sort (breaks ties by original racer index/id).
 */
export function sortRacersByProgress(racers) {
  const sorted = [...racers].sort((a, b) => {
    const diff = (b.totalProgress || 0) - (a.totalProgress || 0);
    if (diff !== 0) return diff;
    return (a.index || 0) - (b.index || 0);
  });
  for (let i = 0; i < sorted.length; i++) {
    sorted[i].rank = i + 1;
  }
  return sorted;
}

function q6(v) {
  if (!Number.isFinite(v)) return 0;
  const r = Math.round(v * 1e6) / 1e6;
  return Object.is(r, -0) ? 0 : r;
}

/**
 * Advance the race simulation by exactly one fixed 1/60s tick.
 * Shared verbatim between Browser client and Node replay verifier.
 */
export function stepRaceSimulation(
  simState,
  {
    p1Input = null,
    p2Input = null,
    isRacing = true,
    particles = null,
    collectCollisionEvents = false,
  } = {}
) {
  const { racers, p1, p2, track, boulders, totalLaps, player2Active } = simState;

  if (isRacing) {
    simState.tick += 1;
    simState.raceTime += FIXED_DT;
  }

  let leadHuman = p1;
  if (
    player2Active &&
    p2 &&
    !p2.finished &&
    (p1.finished || p2.totalProgress > p1.totalProgress)
  ) {
    leadHuman = p2;
  }

  const normP1 = p1Input ? normalizeRaceInput(p1Input, { quantize: false }) : makeNeutralInput();
  const normP2 = p2Input ? normalizeRaceInput(p2Input, { quantize: false }) : makeNeutralInput();

  if (isRacing && simState.worldRules) updateTicketVisits(simState);

  const inputFor = (r) => {
    if (simState.worldRules && r.worldTraffic && !r.isHuman) {
      if (r.exploded) {
        respawnWorldTraffic(r, track);
      }
      const inTown = isInTimeStop(r.x, r.y);
      r.worldInTown = inTown;
      const visiting = Boolean(r.worldVisit);
      // Outside town: locked traffic. Inside town or on a ticket visit: race driving.
      r.worldDrive = !inTown && !visiting;
      r.worldNoDamage = !inTown && !visiting;
    }
    if (r.playerNum === 1 && isRacing && !r.finished) return normP1;
    if (r.playerNum === 2 && isRacing && !r.finished) return normP2;
    if (simState.worldRules && r.worldTraffic && r.worldVisit) {
      return ticketVisitInput(r, track);
    }
    let input = computeAIInput(r, track, racers, leadHuman, FIXED_DT, totalLaps, boulders);
    if (
      simState.worldRules
      && r.worldTraffic
      && !r.worldInTown
      && !r.worldVisit
      && r.speed >= WORLD_SPEED_CAP_MPH * SPEED_SCALE
    ) {
      if (aiTraceActive() && (input.throttle !== 0 || input.boost)) {
        emitAIDecision(r, 'override', { reason: 'world speed cap', changed: { throttle: [input.throttle, 0], boost: [input.boost, false] } });
      }
      input = { ...input, throttle: 0, boost: false };
    }
    return input;
  };

  const collisionEvents = collectCollisionEvents ? [] : null;
  stepWorld(simState, inputFor, {
    dt: FIXED_DT,
    particles,
    collisionEvents,
    countLaps: simState.countLaps !== false,
    rules: simState.worldRules ? WORLD_STEP_RULES : null,
  });

  const sorted = sortRacersByProgress(racers);
  simState.sorted = sorted;

  const allHumansDone = player2Active && p2
    ? (isRacerDone(p1) && isRacerDone(p2))
    : isRacerDone(p1);
  simState.allHumansDone = allHumansDone;

  return {
    tick: simState.tick,
    raceTime: simState.raceTime,
    sorted,
    allHumansDone,
    collisionEvents,
  };
}

/**
 * Apply explicit forfeit to unfinished human racers.
 */
export function applyForfeitToSim(simState) {
  const { p1, p2, player2Active } = simState;
  if (p1 && !p1.finished && !p1.exploded) {
    p1.finished = true;
    p1.exploded = true;
    p1.dnfReason = DNF_REASONS.FORFEIT;
    p1.speed = 0;
    p1.vx = 0;
    p1.vy = 0;
  }
  if (player2Active && p2 && !p2.finished && !p2.exploded) {
    p2.finished = true;
    p2.exploded = true;
    p2.dnfReason = DNF_REASONS.FORFEIT;
    p2.speed = 0;
    p2.vx = 0;
    p2.vy = 0;
  }
  simState.sorted = sortRacersByProgress(simState.racers);
  simState.allHumansDone = true;
  return simState.sorted;
}

/**
 * Build a checkpoint tuple for diagnostic comparison.
 */
export function buildCheckpointEntry(tick, racers) {
  return [
    tick,
    racers.map((r) => [r.x, r.y, r.z, r.vx, r.vy, r.vz, r.heading, r.speed, r.integrity]),
  ];
}

function pickFields(src, fields) {
  const out = {};
  for (let i = 0; i < fields.length; i++) {
    const v = src[fields[i]] ?? null;
    // JSON has no Infinity/NaN (bestLapTime starts at Infinity), so spell them out.
    out[fields[i]] = typeof v === 'number' && !Number.isFinite(v) ? String(v) : v;
  }
  return out;
}

/**
 * Capture a structured, JSON-serializable snapshot of all simulation-relevant state
 * for tick-by-tick differential testing and first-divergence diagnosis.
 * Field coverage is declared once in sim/state-fields.js.
 */
export function snapshotSimulationState(simState) {
  return {
    tick: simState.tick,
    raceTime: simState.raceTime,
    racers: simState.racers.map((r) => ({
      id: r.id,
      playerNum: r.playerNum || 0,
      ...pickFields(r, RACER_STATE_FLOATS),
      ...pickFields(r, RACER_STATE_EXACT),
      brokenPartUids: Array.isArray(r.brokenPartUids) ? [...r.brokenPartUids] : [],
      spec: specScalars(r.spec),
      ai: r.ai
        ? {
            ...pickFields(r.ai, AI_STATE_FLOATS),
            ...pickFields(r.ai, AI_STATE_EXACT),
            ...Object.fromEntries(AI_STATE_MAPS.map((k) => [k, { ...(r.ai[k] || {}) }])),
            ...Object.fromEntries(AI_STATE_ARRAYS.map((k) => [k, Array.isArray(r.ai[k]) ? [...r.ai[k]] : []])),
          }
        : null,
    })),
    boulders: (simState.boulders || []).map((b) => ({
      ...pickFields(b, BOULDER_STATE_FLOATS),
      ...pickFields(b, BOULDER_STATE_EXACT),
    })),
  };
}

/**
 * Fast FNV-1a hash of the full simulation state for lightweight per-tick parity checks.
 * Covers the same fields as snapshotSimulationState.
 */
export function hashSimulationState(simState) {
  let h = 0x811c9dc5;
  h = fnv1aUpdateInt32(h, simState.tick || 0);
  h = hashFloat(h, simState.raceTime);
  for (let i = 0; i < simState.racers.length; i++) {
    const r = simState.racers[i];
    for (let f = 0; f < RACER_STATE_FLOATS.length; f++) h = hashFloat(h, r[RACER_STATE_FLOATS[f]]);
    for (let f = 0; f < RACER_STATE_EXACT.length; f++) h = hashExact(h, r[RACER_STATE_EXACT[f]]);
    h = hashPlainValue(h, r.brokenPartUids || []);
    h = hashPlainValue(h, specScalars(r.spec));
    if (r.ai) {
      for (let f = 0; f < AI_STATE_FLOATS.length; f++) h = hashFloat(h, r.ai[AI_STATE_FLOATS[f]]);
      for (let f = 0; f < AI_STATE_EXACT.length; f++) h = hashExact(h, r.ai[AI_STATE_EXACT[f]]);
      for (let f = 0; f < AI_STATE_MAPS.length; f++) h = hashPlainValue(h, r.ai[AI_STATE_MAPS[f]] || {});
      for (let f = 0; f < AI_STATE_ARRAYS.length; f++) h = hashPlainValue(h, r.ai[AI_STATE_ARRAYS[f]] || []);
    }
  }
  const boulders = simState.boulders || [];
  h = fnv1aUpdateInt32(h, boulders.length);
  for (let i = 0; i < boulders.length; i++) {
    const b = boulders[i];
    for (let f = 0; f < BOULDER_STATE_FLOATS.length; f++) h = hashFloat(h, b[BOULDER_STATE_FLOATS[f]]);
    for (let f = 0; f < BOULDER_STATE_EXACT.length; f++) h = hashExact(h, b[BOULDER_STATE_EXACT[f]]);
  }
  return h.toString(16).padStart(8, '0');
}

/** First difference between two plain values, as { path, a, b, delta? }, or null. */
function firstPlainDiff(a, b, floatEps, path) {
  if (typeof a === 'number' && typeof b === 'number') {
    if (a === b || Math.abs(a - b) <= floatEps) return null;
    return { path, a, b, delta: a - b };
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
      const d = firstPlainDiff(a[key], b[key], floatEps, path ? `${path}.${key}` : key);
      if (d) return d;
    }
    return null;
  }
  return (a ?? null) === (b ?? null) ? null : { path, a, b };
}

/**
 * Compare two snapshots from snapshotSimulationState and return the first difference,
 * or null if identical within floatEps. Exact fields must match exactly.
 */
export function diffSimulationSnapshots(a, b, floatEps = 1e-9) {
  if (!a || !b) return { field: 'snapshot', a: Boolean(a), b: Boolean(b) };
  if (a.tick !== b.tick) return { field: 'tick', a: a.tick, b: b.tick };
  if (a.racers.length !== b.racers.length) {
    return { field: 'racers.length', a: a.racers.length, b: b.racers.length };
  }
  for (let i = 0; i < a.racers.length; i++) {
    const ra = a.racers[i];
    const rb = b.racers[i];
    const at = { tick: a.tick, racerIdx: i, racerId: ra.id };
    for (const f of ['id', 'playerNum', ...RACER_STATE_EXACT]) {
      if ((ra[f] ?? null) !== (rb[f] ?? null)) return { ...at, field: f, a: ra[f], b: rb[f] };
    }
    for (const f of ['brokenPartUids', ...RACER_STATE_FLOATS, 'spec', 'ai']) {
      const d = firstPlainDiff(ra[f], rb[f], floatEps, f);
      if (d) return { ...at, field: d.path, a: d.a, b: d.b, delta: d.delta ?? null };
    }
  }
  if (a.boulders.length !== b.boulders.length) {
    return { tick: a.tick, field: 'boulders.length', a: a.boulders.length, b: b.boulders.length };
  }
  for (let i = 0; i < a.boulders.length; i++) {
    const d = firstPlainDiff(a.boulders[i], b.boulders[i], floatEps, '');
    if (d) return { tick: a.tick, boulderIdx: i, field: d.path, a: d.a, b: d.b, delta: d.delta ?? null };
  }
  return null;
}
