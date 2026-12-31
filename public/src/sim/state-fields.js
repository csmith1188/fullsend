// Declares what every field on a live racer is for (isomorphic, data only).
//
// The parity hash, the diagnostic snapshot, and the snapshot diff all read these lists, so a
// field can no longer be silently skipped. tools/test-sim-state.mjs fails when a racer or AI
// object carries a key that is not listed here: a new gameplay field belongs in FLOATS or EXACT,
// and something only the renderer/audio reads belongs in COSMETIC.

/** Continuous gameplay state. Compared with a tolerance, hashed at 1e-6 precision. */
export const RACER_STATE_FLOATS = [
  'x', 'y', 'z', 'groundZ', 'vx', 'vy', 'vz', 'heading', 'speed', 'integrity',
  'totalProgress', 'trackT', 'rpm', 'airTime', 'recentClimbVz', 'prevFwdSlope',
  'shiftCooldown', 'drivetrainCooldown', 'boostTimer', 'boostPadCooldown', 'driftExitTimer',
  'collisionDamageCooldown', 'inclineDamageCooldown', 'explodeTimer', 'aiForfeitTimer',
  'lastSteerInput', 'stuckSteer', 'autoReverseTimer', 'waterSubmersion', 'fuel', 'cargoWeightLbs',
  'finishTime', 'lapStartTime', 'bestLapTime', 'lastLapTime',
  'trailerLength', 'trailerX', 'trailerY', 'trailerGroundZ', 'trailerHeading', 'trailerAngle',
  'trailerSteerInput', 'trailerVehicleYawDelta',
];

/** Discrete gameplay state. Compared and hashed exactly. */
export const RACER_STATE_EXACT = [
  'lap', 'sectorPassed', 'splineIdx', 'gear', 'maxGears', 'inReverse', 'lostGear',
  'tireDragSide', 'suspensionBrokenEnd', 'axleBrokenEnd', 'transmission', 'drivetrainMode', 'fourWdEngaged', 'hasSnorkel',
  'airborne', 'recharging', 'manualBoosting', 'wasDrifting', 'surface',
  'startedRace', 'finished', 'exploded', 'dnfReason', 'wrongWay', 'rngState',
  'pitRepairs',
];

/** Presentation only. Must never be read back by gameplay code. */
export const RACER_COSMETIC = [
  'visualYaw', 'bounceOffset', 'bouncePhase', 'landingBoostFlash', 'rumble', 'controllerRumble',
  'headlightsOn', 'hasLightBar', 'hasCucarachaHorn', 'brokenPartLabels', 'brokenEvents',
  'trailerSheetKey',
];

/** Identity, configuration and containers that the hash covers through other means (or not at all). */
export const RACER_CONFIG = [
  'id', 'vehicleId', 'name', 'brand', 'body', 'color', 'liftNorm', 'index', 'rank', 'playerNum',
  'isPlayer', 'isHuman', 'isLocalPlayer', 'spec', 'baseSpec', 'liveBuild', '_partHooks',
  'capabilities', 'partState', 'brokenPartUids', 'pitRepairedUids', 'ai',
  'worldVisit', 'ticketForkLock',
];

export const AI_STATE_FLOATS = [
  'preferredLane', 'currentLane', 'skill', 'difficulty', 'boostCooldown', 'driftBoostCooldown',
  'driftBoostAggression', 'stuckTimer', 'stallTimer', 'lastProgressX', 'lastProgressY',
  'recoveryTimer', 'escapeTimer', 'escapeAttempts', 'recoverySteer', 'blockedLane', 'blockedLaneTimer', 'branchStuckTimer',
  'routeRecheckTimer', 'reverseRunupTimer', 'crestCheckTimer', 'crestSafeSpeed', 'crestCoastSpeed', 'crestDist',
  'runupAttempts', 'runupResetTimer', 'prevFwdSpeed', 'fwdAccelAvg',
  'replanTimer', 'turnOverTimer', 'planS0', 'planOx', 'planOy', 'planCost', 'envOverTimer', 'boostHold', 'boostGainBar',
  'profWear', 'profRisk', 'profReserve', 'profGroove', 'profDrift', 'profPassGap', 'profRam', 'profEscape', 'profYield',
  'ramTimer', 'pressChase', 'pressDefend', 'lapseCheck', 'lapseLeft',
  'manScale', 'manTimer', 'manHold', 'manHeld',
  'assistBoost', 'assistDrift', 'assistSteer',
];

export const AI_STATE_EXACT = [
  'wasAirborne', 'activeBranchIdx', 'branchHintIdx', 'approachingBranchIdx', 'goAroundSplineIdx',
  'rngState', 'planGuide', 'planEnter', 'planDir', 'profileSeed', 'ramTarget', 'lapseCount',
  'manType', 'manSlide', 'manCount',
];

/** Number arrays on the AI object (the planned racing line), hashed element by element. */
export const AI_STATE_ARRAYS = ['planLat', 'planX', 'planY', 'planV', 'manV'];

/** Keyed maps on the AI object, covered as sorted [key, value] pairs. */
export const AI_STATE_MAPS = ['branchDecisions', 'branchDecisionIntegrity', 'ramCooldowns'];

export const BOULDER_STATE_FLOATS = ['x', 'y', 'z', 'vx', 'vy', 'vz', 'stoppedTimer'];
export const BOULDER_STATE_EXACT = ['hit', 'despawned'];

/**
 * Plain numbers and flags on a vehicle spec, in sorted key order. This is every value physics
 * reads from the spec, so it is also what a server has to send after a part breaks.
 */
export function specScalars(spec) {
  const out = {};
  if (!spec) return out;
  for (const key of Object.keys(spec).sort()) {
    if (key.charCodeAt(0) === 95) continue; // _private containers
    const v = spec[key];
    if (typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) out[key] = v;
  }
  return out;
}
