// Shared 60 Hz Authoritative Room Core
// Used by both PrivateRaceRoom (Time Trial, Contest, Tournament) and OnlineRaceRoom (Public Online)
// so all server-authorized races share one snapshot serializer, one server-input recorder,
// one 60-second human finish window, and one headless AI fast-forward contract.

import { DNF_REASONS } from '../public/src/config.js';
import { computeAIInput } from '../public/src/ai.js';
import { FIXED_DT, isRacerDone, encodeRaceInputFrame, normalizeRaceInput } from '../public/src/race-sim.js';
import { extrapolationSteps } from '../public/src/race-extrapolator.js';
import { specScalars } from '../public/src/sim/state-fields.js';

export const SNAPSHOT_EVERY_TICKS = 1; // 60 Hz authoritative snapshots
export const FINISH_GRACE_SEC = 60; // 1 minute after 1st human finishes before remaining humans get no-part-break DNF
export const MAX_RACE_TIME_SEC = 900; // 15 min hard cap

export { FIXED_DT };

/**
 * Serialize a racer into the canonical network snapshot payload.
 * Must stay in sync with applySnapshotToRacer() in public/src/online-client.js.
 */
export function serializeRacerSnapshot(r, { idOverride = null, disconnected = false } = {}) {
  return {
    id: idOverride || r.id,
    x: r.x,
    y: r.y,
    z: r.z,
    groundZ: r.groundZ,
    vx: r.vx,
    vy: r.vy,
    vz: r.vz,
    heading: r.heading,
    speed: r.speed,
    visualYaw: r.visualYaw,
    bounceOffset: r.bounceOffset,
    bouncePhase: r.bouncePhase,
    airborne: Boolean(r.airborne),
    airTime: r.airTime,
    recentClimbVz: r.recentClimbVz,
    landingBoostFlash: r.landingBoostFlash,
    prevFwdSlope: r.prevFwdSlope,
    inclineDamageCooldown: r.inclineDamageCooldown,
    collisionDamageCooldown: r.collisionDamageCooldown,
    exploded: Boolean(r.exploded),
    explodeTimer: r.explodeTimer,
    dnfReason: r.dnfReason || null,
    disconnected: Boolean(disconnected || r.disconnected || r.dnfReason === DNF_REASONS.QUIT),
    surface: r.surface,
    integrity: r.integrity,
    recharging: Boolean(r.recharging),
    boostTimer: r.boostTimer,
    boostPadCooldown: r.boostPadCooldown,
    manualBoosting: Boolean(r.manualBoosting),
    wasDrifting: Boolean(r.wasDrifting),
    driftExitTimer: r.driftExitTimer,
    rumble: r.rumble,
    controllerRumble: r.controllerRumble || 0,
    gear: r.gear,
    maxGears: r.maxGears,
    inReverse: Boolean(r.inReverse),
    rpm: r.rpm,
    shiftCooldown: r.shiftCooldown,
    fourWdEngaged: Boolean(r.fourWdEngaged),
    drivetrainCooldown: r.drivetrainCooldown || 0,
    drivetrainMode: r.drivetrainMode || (r.spec && r.spec.drivetrainMode) || 'AWD',
    lostGear: r.lostGear ?? null,
    tireDragSide: r.tireDragSide || 0,
    suspensionBrokenEnd: r.suspensionBrokenEnd || 0,
    axleBrokenEnd: r.axleBrokenEnd || 0,
    stuckSteer: r.stuckSteer ?? null,
    engineBroken: Boolean(r.spec && r.spec.engineBroken),
    noPowerOutput: Boolean(r.spec && r.spec.noPowerOutput),
    steeringBroken: Boolean(r.spec && r.spec.steeringBroken),
    frontBrakesBroken: Boolean(r.spec && r.spec.frontBrakesBroken),
    rearBrakesBroken: Boolean(r.spec && r.spec.rearBrakesBroken),
    tiresBroken: Boolean(r.spec && r.spec.tiresBroken),
    suspensionBroken: Boolean(r.spec && r.spec.suspensionBroken),
    wearArmor: r.spec ? (r.spec.wearArmor || 0) : 0,
    liftArmor: r.spec ? (r.spec.liftArmor || 0) : 0,
    liftFactor: r.spec ? (r.spec.liftFactor ?? 0.5) : 0.5,
    capabilities: (r._partHooks && r._partHooks.capabilities) || r.capabilities || (r.spec && r.spec.capabilities) || {},
    hasLightBar: Boolean(r.hasLightBar),
    hasCucarachaHorn: Boolean(r.hasCucarachaHorn),
    hasSnorkel: Boolean(r.hasSnorkel),
    brokenPartLabels: Array.isArray(r.brokenPartLabels) ? r.brokenPartLabels : [],
    pitRepairs: r.pitRepairs || 0,
    // Only sent once something has broken (or was repaired on a pit strip), so an intact field costs nothing. Template-built AI
    // cars have parts without uids, so the labels are what reliably says "this car is broken".
    ...((r.brokenPartLabels && r.brokenPartLabels.length > 0) || (r.brokenPartUids && r.brokenPartUids.length > 0) || r.pitRepairs > 0
      ? { brokenPartUids: r.brokenPartUids || [], specSync: specScalars(r.spec) }
      : {}),
    splineIdx: r.splineIdx,
    trackT: r.trackT,
    lap: r.lap,
    sectorPassed: r.sectorPassed,
    totalProgress: r.totalProgress,
    startedRace: Boolean(r.startedRace),
    finished: Boolean(r.finished),
    finishTime: r.finishTime,
    lapStartTime: r.lapStartTime,
    bestLapTime: Number.isFinite(r.bestLapTime) ? r.bestLapTime : null,
    wrongWay: Boolean(r.wrongWay),
    rank: r.rank,
  };
}

/**
 * Serialize active/hit boulders for snapshots.
 */
export function serializeBouldersSnapshot(boulders, { hitOnly = false } = {}) {
  const out = [];
  if (!Array.isArray(boulders)) return out;
  for (let i = 0; i < boulders.length; i++) {
    const b = boulders[i];
    if (hitOnly && !b.hit && !b.despawned) continue;
    out.push({
      id: b.id != null ? b.id : i,
      x: b.x,
      y: b.y,
      z: b.z,
      groundZ: b.groundZ,
      vx: b.vx || 0,
      vy: b.vy || 0,
      vz: b.vz || 0,
      size: b.size,
      radius: b.radius,
      height: b.height,
      weightFactor: b.weightFactor,
      variant: b.variant || 0,
      hit: Boolean(b.hit),
      stoppedTimer: b.stoppedTimer || 0,
      despawned: Boolean(b.despawned),
    });
  }
  return out;
}

/**
 * Records the inputs the server actually applied on each tick, in the same 5-field RLE that
 * decodeInputsRLEStrict reads. Used for the post-race audit and top-5 disk replays.
 */
export class ServerInputRecorder {
  constructor() {
    this.streams = new Map(); // racerId -> Array<[count, throttle, brake, steer, flags]>
  }

  reset() {
    this.streams.clear();
  }

  record(racerId, appliedInput) {
    let arr = this.streams.get(racerId);
    if (!arr) {
      arr = [];
      this.streams.set(racerId, arr);
    }
    encodeRaceInputFrame(arr, normalizeRaceInput(appliedInput));
  }

  toJSON() {
    return Object.fromEntries(this.streams);
  }
}

/**
 * Input for a player's car while the judges review the result: the AI drives it, never the player.
 * The official result is already captured, so this only moves the car on screen.
 */
export function computeReviewDriverInput(r, { track, racers, leadHuman = null, dt, totalLaps, boulders }) {
  // The AI does not shift by hand; a Manual car would stay in the gear (or Reverse) it finished in.
  if (r.transmission === 'MANUAL') {
    r.transmission = 'AUTO';
    r.inReverse = false;
    r.gear = Math.max(1, r.gear || 1);
  }
  return computeAIInput(r, track, racers, leadHuman, dt, totalLaps, boulders);
}

/**
 * Evaluate the 60-second human finish window on a racing tick.
 * - Starts a 60s countdown when the first human cleanly finishes and other humans are still racing.
 * - When the countdown hits 0, marks remaining racing humans as DNF (TIME_LIMIT) WITHOUT breaking any parts.
 */
export function stepHumanFinishWindow({ humanRacers, finishGraceTimer, dt }) {
  const activeHumans = humanRacers.filter((r) => r && !r.disconnected);
  const allHumansDone = activeHumans.length === 0 || activeHumans.every((r) => isRacerDone(r));
  let nextTimer = finishGraceTimer;
  let graceExpired = false;

  if (!allHumansDone && nextTimer === null) {
    const anyHumanCleanFinish = activeHumans.some((r) => r.finished && !r.exploded);
    if (anyHumanCleanFinish) {
      nextTimer = FINISH_GRACE_SEC;
    }
  }

  if (nextTimer !== null && !allHumansDone) {
    nextTimer = Math.max(0, nextTimer - dt);
    if (nextTimer <= 0) {
      graceExpired = true;
      for (const r of activeHumans) {
        if (!isRacerDone(r)) {
          // Grace-window DNF does NOT break any parts.
          r.finished = true;
          r.exploded = true;
          r.dnfReason = DNF_REASONS.TIME_LIMIT;
          r.graceTimeoutDnf = true;
          r.speed = 0;
          r.vx = 0;
          r.vy = 0;
        }
      }
    }
  }

  const allDoneNow = activeHumans.length === 0 || activeHumans.every((r) => isRacerDone(r));
  return {
    allHumansDone: allDoneNow,
    finishGraceTimer: nextTimer,
    graceExpired,
  };
}

/**
 * Compute official standings from the current live room state.
 * If any AI racers are still running, runs an instant headless extrapolation on a deep clone
 * without mutating the live room racers (so the live room can keep ticking AI visually).
 */
export async function computeOfficialStandingsSnapshot({ racers, track, boulders, raceTime, totalLaps, seed }) {
  const anyAiRunning = racers.some((r) => !r.isHuman && !isRacerDone(r));
  if (!anyAiRunning) {
    const sorted = [...racers].sort((a, b) => {
      const aFin = a.finished && !a.exploded;
      const bFin = b.finished && !b.exploded;
      if (aFin && bFin) return (a.finishTime || Infinity) - (b.finishTime || Infinity);
      if (aFin) return -1;
      if (bFin) return 1;
      return (b.totalProgress || 0) - (a.totalProgress || 0);
    });
    return sorted.map((r, idx) => ({
      ...r,
      rank: idx + 1,
      extrapolated: false,
    }));
  }

  return extrapolateUnfinishedRacersSliced({
    racers,
    track,
    boulders,
    raceTime,
    totalLaps,
    seed,
  });
}

const EXTRAPOLATE_SLICE_MS = 4;
let activeExtrapolations = 0;

/**
 * `extrapolateUnfinishedRacers` in short slices. Run in one go, an early forfeit blocks this
 * process for many seconds and freezes every other race on it. Concurrent runs share one slice.
 */
export async function extrapolateUnfinishedRacersSliced(args) {
  const steps = extrapolationSteps(args);
  activeExtrapolations += 1;
  try {
    for (;;) {
      const sliceStart = performance.now();
      const budgetMs = EXTRAPOLATE_SLICE_MS / activeExtrapolations;
      do {
        const res = steps.next();
        if (res.done) return res.value;
      } while (performance.now() - sliceStart < budgetMs);
      await new Promise((resolve) => setImmediate(resolve));
    }
  } finally {
    activeExtrapolations -= 1;
  }
}
