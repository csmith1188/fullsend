// Aggressive AI rallycross drivers for the restored arcade physics:
// 1. Route planning: cars and some compacts take the longer pavement or Dirt Track
//    to avoid dirt damage. Trucks ignore that safety and blast through dirt.
// 2. Lane optimization: evaluates candidate lateral lanes ahead using track-surface.png
//    and track-height.png to avoid unclimbable hills, rapid-incline damage, rocks,
//    grass, and walls while hugging optimal corners and pit strips.
// 3. Contact: heavy bots are willing to hit lighter cars; light bots avoid being hit.

import { GEAR_RATIOS, getVehicleHeight } from './config.js';
import { SURFACE_TYPES } from './track-data.js';
import { hasRacerCapability } from './part-hooks.js';
import {
  drivePush,
  terrainRoughness,
  dirtResistance,
  lowLiftVulnerability,
  computeDriftWearRate,
  wetPavementHandlingMult,
  computeWaterSpeedScale,
  LOW_INTEGRITY_ACTION_FLOOR,
  MANUAL_BOOST_WEAR_RATE,
  WHEEL_TORQUE_REF_SPEED,
} from './physics.js';

// 4th gear: the ratio a clean run wants to hold when estimating resistance.
const CRUISE_TORQUE_MULT = GEAR_RATIOS[3].torqueMult;

const MAIN_LANE_FRACS = [-0.70, -0.48, -0.26, 0, 0.26, 0.48, 0.70];
const BRANCH_LANE_FRACS = [-0.62, -0.32, 0, 0.32, 0.62];
const MAIN_SPLINE_TERRAIN_MIX = 0.50;
const DIRT_TRACK_MIX_MIN = 0.40;
const DIRT_TRACK_MIX_MAX = 0.60;
const TERRAIN_AFFINITY_WEIGHT_SEC = 12.0;
const LANE_LEEWAY_COST_MARGIN = 11.0;

/**
 * Classify a spline/branch's terrain type from its average spline-point terrainMix in [0, 1]:
 *   < 0.40        -> 'PAVEMENT'   (pavement-dominant)
 *   0.40 .. 0.60  -> 'DIRT_TRACK' (40/60 to 60/40 split: dirt-track gap)
 *   > 0.60        -> 'DIRT'       (dirt / rocky offroad-dominant)
 */
export function classifySplineTerrain(avgMix) {
  const mix = clamp(avgMix, 0, 1);
  if (mix >= DIRT_TRACK_MIX_MIN && mix <= DIRT_TRACK_MIX_MAX) return 'DIRT_TRACK';
  if (mix < DIRT_TRACK_MIX_MIN) return 'PAVEMENT';
  return 'DIRT';
}

/**
 * Compute a vehicle build's preferred terrain mix in [0, 1] from Handling vs Lift:
 *   0.0 = 100% Pavement (high handling, low lift — Cars & Compacts)
 *   0.5 = 50/50 balanced (matches the Main Spline)
 *   1.0 = 100% Rocky (high lift, low handling — SUVs & Trucks)
 */
export function computeBuildTerrainPref(spec) {
  const handlingFactor = clamp(spec?.handlingFactor ?? 1.0, 0.70, 1.40);
  const tractionFactor = clamp(spec?.tractionFactor ?? handlingFactor, 0.70, 1.40);
  const handlingNorm = clamp((handlingFactor - 0.78) / 0.52, 0, 1);
  const tractionNorm = clamp((tractionFactor - 0.78) / 0.52, 0, 1);
  return clamp(0.5 + (tractionNorm - handlingNorm) * 0.55, 0, 1);
}

/** Street / mixed / heavy roles used for route choice and contact. */
export function aiChassisRole(spec) {
  const weight = spec?.weightFactor ?? 1;
  const handling = spec?.handlingFactor ?? 1;
  const traction = spec?.tractionFactor ?? 1;
  if (weight >= 1.12 || (traction > handling + 0.12 && weight >= 1.0)) return 'heavy';
  if (weight <= 0.78 || handling > traction + 0.12) return 'street';
  return 'mixed';
}

function wrapAngle(a) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function grooveNeedFor(liftFactor) {
  return clamp((0.78 - liftFactor) * 1.6, 0, 1.15);
}

/** 4th-gear wheel torque per unit weight at cruise speed. Route planning treats this as cruise pull. */
function cruisePush(spec) {
  const enginePower = spec.enginePower ?? spec.powerFactor ?? 1;
  const torqueFlat = spec.torqueFlat ?? 0;
  return drivePush(
    enginePower,
    torqueFlat,
    CRUISE_TORQUE_MULT,
    spec.weightFactor ?? 1,
    spec.overweightRatio ?? 0,
    WHEEL_TORQUE_REF_SPEED * 0.55
  );
}

/** Low-speed wheel torque per unit weight for hill-climb & berm clearance estimation. */
function climbPush(spec) {
  const enginePower = spec.enginePower ?? spec.powerFactor ?? 1;
  const torqueFlat = spec.torqueFlat ?? 0;
  return drivePush(
    enginePower,
    torqueFlat,
    CRUISE_TORQUE_MULT,
    spec.weightFactor ?? 1,
    spec.overweightRatio ?? 0,
    0
  );
}

function forwardDeltaT(fromT, toT) {
  let d = toT - fromT;
  if (d < -0.5) d += 1;
  else if (d > 0.5) d -= 1;
  return d;
}

function nextAiRand(ai) {
  if (!ai || ai.rngState == null) return Math.random();
  let t = (ai.rngState = (ai.rngState + 0x6d2b79f5) >>> 0);
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

export function initAIProfile(racer, slotIndex, difficulty = 1.0, seed = null) {
  const laneOffsets = [-28, 28, -17, 17, -6, 6, -22, 22];
  const skillTiers = [1.02, 1.01, 1.00, 0.992, 0.985, 0.978, 0.972];
  const slotSkill = skillTiers[slotIndex % skillTiers.length];
  // Cup difficulty has to move lap times: Green 1.00, Blue 1.05, Black 1.10.
  const diffBoost = 0.90 + (difficulty - 1.0) * 1.8;
  // Scale drift-boost willingness across cups (1.0 Green -> 1.05 Blue -> 1.10 Black Diamond)
  // and bot skill tiers so all bots can drift-boost, with higher-tier rivals pushing harder.
  const diffAggro = clamp((difficulty - 0.95) / 0.18, 0.25, 0.85);
  const slotAggro = clamp((slotSkill - 0.972) * 3.2, 0, 0.16);
  const driftBoostAggression = clamp(diffAggro + slotAggro, 0.22, 1.0);
  racer.ai = {
    preferredLane: laneOffsets[slotIndex % laneOffsets.length],
    currentLane: laneOffsets[slotIndex % laneOffsets.length],
    skill: slotSkill * diffBoost,
    difficulty,
    boostCooldown: 0.7 + slotIndex * 0.4,
    driftBoostCooldown: 0.4 + slotIndex * 0.25,
    driftBoostAggression,
    stuckTimer: 0,
    stallTimer: 0,
    lastProgressX: racer.x || 0,
    lastProgressY: racer.y || 0,
    recoveryTimer: 0,
    recoverySteer: 0,
    blockedLane: null,
    blockedLaneTimer: 0,
    branchStuckTimer: 0,
    wasAirborne: false,
    activeBranchIdx: -1,
    branchHintIdx: -1,
    approachingBranchIdx: -1,
    branchDecisions: {},
    branchDecisionIntegrity: {},
    routeRecheckTimer: 0,
    goAroundSplineIdx: -1,
    reverseRunupTimer: 0,
    rngState: seed != null ? (((seed >>> 0) ^ Math.imul(slotIndex + 1, 0x9e3779b1)) >>> 0) : null,
  };
}

function isTInSpan(t, startT, spanT) {
  let d = t - startT;
  if (d < 0) d += 1;
  return d >= 0 && d <= spanT;
}

/**
 * Estimate effective traversal cost (seconds + integrity/wear/incline/drop risk) along a sampled
 * spline path (branch or main-track segment) for this racer's build stats and current integrity.
 *
 * Uses the average of spline-point `terrainMix` (NOT pixel surface sampling) to classify terrain:
 *   - avgMix < 0.40       -> PAVEMENT
 *   - 0.40 <= avgMix <= 0.60 -> DIRT_TRACK gap (fast packed dirt, 50% handling + full lift bonus, no lift wear)
 *   - avgMix > 0.60       -> DIRT / ROCKY offroad (lift-dependent speed & wear)
 */
function evaluateRouteOption(samples, totalDist, halfWidth, racer, track, routeMeta = {}) {
  const spec = racer.spec;
  const liftFactor = clamp(spec.liftFactor ?? 0.5, 0, 1);
  const handlingFactor = spec.handlingFactor ?? 1.0;
  const weightFactor = clamp(spec.weightFactor ?? 1.0, 0.65, 1.85);
  const push = cruisePush(spec);
  const cPush = climbPush(spec);
  const driveMode = spec.drivetrainMode || racer.drivetrainMode || 'AWD';
  const has4wd = driveMode === 'AWD' || driveMode === 'SELECT_4WD';

  const avgTerrainMix = clamp(routeMeta.avgTerrainMix ?? MAIN_SPLINE_TERRAIN_MIX, 0, 1);
  const terrainClass = classifySplineTerrain(avgTerrainMix);
  const isPavement = terrainClass === 'PAVEMENT';
  const isDirtTrack = terrainClass === 'DIRT_TRACK';
  const isDirtOffroad = terrainClass === 'DIRT';
  const rockiness = isDirtOffroad ? clamp((avgTerrainMix - DIRT_TRACK_MIX_MAX) / (1 - DIRT_TRACK_MIX_MAX), 0, 1) : 0;

  const liftClearance = (liftFactor - 0.5) * 0.22;
  const paveClimbBonus = isPavement ? 0.20 : 0;
  const driveClimbBonus = has4wd ? 0.08 : 0;
  const maxClimbSlope = Math.max(
    0.42,
    0.36 + clamp(cPush, 0.55, 1.75) * 0.28 + liftClearance + paveClimbBonus + driveClimbBonus
  );
  const safeClimbSlope = maxClimbSlope * 0.85;

  const liftMitigation = 1.0 - clamp(spec.liftArmor ?? (liftFactor * 0.78), 0, 0.92);
  const impactMitigation = 1.0 - clamp(spec.impactArmor ?? 0, 0, 0.70);
  const wearArmor = clamp(spec.wearArmor ?? 0, 0, 0.70);
  const terrainVuln = lowLiftVulnerability(liftFactor);
  const baseCruiseSpeed = Math.max(40, (spec.topSpeed || 120) * 0.88);

  const count = samples.length;
  if (count < 2) {
    return {
      cost: Infinity,
      time: Infinity,
      wear: 0,
      liftDamage: 0,
      inclineDropDamage: 0,
      heal: 0,
      boostTimeSaved: 0,
      driftTimeSaved: 0,
      terrainClass,
    };
  }

  const entryPenaltySec = routeMeta.entryPenaltySec || 0;
  const routePitStrips = routeMeta.pitStrips || [];
  const routeBoostPads = routeMeta.boostPads || [];
  const segDist = totalDist / (count - 1);
  const defaultHalfWidth = halfWidth || 44;

  // Effective handling for this spline's average terrain classification
  const hBonus = handlingFactor - 1.0;
  const lBonus = (liftFactor - 0.5) * 0.9;
  const effHnd = isDirtTrack
    ? clamp(handlingFactor * 0.5, 0.35, 1.65)
    : (isDirtOffroad
        ? clamp(1.0 + hBonus * 0.5 + lBonus * 0.5, 0.45, 1.65)
        : (track.isRain
            ? clamp(handlingFactor * wetPavementHandlingMult(weightFactor), 0.45, 1.65)
            : handlingFactor));

  let totalTime = entryPenaltySec;
  let totalLiftDmg = 0;
  let totalInclineDropDmg = 0;
  let stallRisk = 0;
  let straightTime = 0;
  let driftCornerTime = 0;
  let prevSlope = 0;
  const missingInt = clamp(100 - racer.integrity, 0, 100);
  const routePitNeed = Math.pow(missingInt / 100, 1.25);

  for (let i = 0; i < count; i++) {
    const pt = samples[i];
    const prevPt = samples[Math.max(0, i - 1)];
    const nextPt = samples[Math.min(count - 1, i + 1)];
    const turnAngle = Math.abs(wrapAngle(nextPt.heading - prevPt.heading));
    const localHalfW = (pt && Number.isFinite(pt.halfWidth)) ? pt.halfWidth : defaultHalfWidth;
    const probeSpan = Math.min(localHalfW * 0.5, 20);
    const probeOffsets = [-probeSpan, 0, probeSpan];

    // Sample heightmap across 3 road-corridor offsets (no pixel surface sampling!) to pick the
    // cleanest elevation profile on the road for this station.
    let bestScore = Infinity;
    let bestSegTime = segDist / baseCruiseSpeed;
    let bestLiftDmg = 0;
    let bestInclineDropDmg = 0;
    let bestSlope = 0;
    let bestStall = 0;

    for (let p = 0; p < probeOffsets.length; p++) {
      const lat = probeOffsets[p];
      const wx = pt.x + pt.nx * lat;
      const wy = pt.y + pt.ny * lat;

      const fwdSlope = track.getSlopeAlong(wx, wy, pt.tx, pt.ty, 3.5);
      const hHere = track.getHeightAt(wx, wy);
      const hAhead = track.getHeightAt(wx + pt.tx * 3.5, wy + pt.ty * 3.5);
      const stepSlope = (hAhead - hHere) / 3.5;
      const worstSlope = Math.max(fwdSlope, stepSlope);
      const latSlopeAbs = Math.abs(track.getSlopeAlong(wx, wy, pt.nx, pt.ny, 3.0));
      const pitchChange = Math.max(0, Math.abs(fwdSlope - prevSlope) - 0.04);
      const roughness = isDirtOffroad
        ? terrainRoughness(latSlopeAbs, Math.abs(fwdSlope), pitchChange)
        : 0;

      // Speed & lift damage from average spline-point terrain classification
      let surfSpeedMult = 1.0;
      let estLiftDamageRate = 0;
      if (isPavement) {
        // Slight grip/speed taper as pavement approaches the 40% dirt boundary
        surfSpeedMult = 1.0 - (avgTerrainMix / DIRT_TRACK_MIX_MIN) * 0.03;
      } else if (isDirtTrack) {
        // Dirt Track now loses pace the same way Dirt does.
        surfSpeedMult = dirtResistance(liftFactor, roughness, push).speedMult;
      } else {
        const liftCurve = Math.pow(liftFactor, 2.3);
        const dirt = dirtResistance(liftFactor, roughness, push);
        const rockSpeed = 0.38 + 0.74 * liftCurve;
        surfSpeedMult = dirt.speedMult + (rockSpeed - dirt.speedMult) * rockiness;
        const surfLiftMult = 1.0 + rockiness * 1.0;
        const rockPitch = 0.55 + Math.abs(fwdSlope) * 3.0 + pitchChange * 1.8;
        const pitchFactor = dirt.wearPitch + (rockPitch - dirt.wearPitch) * rockiness;
        const cruiseNorm = clamp((baseCruiseSpeed * surfSpeedMult) / 172, 0.2, 1.4);
        estLiftDamageRate = 6.8 * surfLiftMult * Math.pow(cruiseNorm, 1.85) * pitchFactor * liftMitigation;
      }

      // Slope speed modulation & stall risk
      let slopeSpeedMult = 1.0;
      let probeStall = 0;
      if (worstSlope > safeClimbSlope) {
        const over = worstSlope - safeClimbSlope;
        slopeSpeedMult = clamp(0.45 - over * 1.5, 0.16, 0.45);
        probeStall = 1.1 + over * 5.8;
      } else if (worstSlope > 0.03) {
        slopeSpeedMult = 1 / (1 + worstSlope * (1.85 / clamp(push, 0.55, 1.65)));
      } else if (worstSlope < -0.03) {
        slopeSpeedMult = 1 + Math.min(0.14, -worstSlope * 0.55);
      }

      const cornerFactor = 1 / (1 + turnAngle * (0.55 / clamp(effHnd, 0.35, 1.55)));
      const effSpeed = Math.max(18, baseCruiseSpeed * surfSpeedMult * slopeSpeedMult * cornerFactor);
      const segTime = segDist / effSpeed;

      // 1) Estimated lift wear along this segment
      const segLiftDmg = isDirtOffroad ? estLiftDamageRate * segTime : 0;

      // 2) Estimated incline & drop impact damage matching physics.js
      let segInclineDropDmg = 0;
      if (stepSlope > maxClimbSlope && effSpeed > 32) {
        const excess = stepSlope - maxClimbSlope;
        const rawImpact = (5 + excess * 36) * clamp(effSpeed / 100, 0.4, 1.5) * terrainVuln;
        const impactDmg = Math.min(28, rawImpact * impactMitigation);
        if (impactDmg >= 1.5) {
          // Scale by expected hits over segTime with physics.js 0.35s inclineDamageCooldown
          segInclineDropDmg += impactDmg * clamp(segTime / 0.35, 0.5, 2.0);
        }
      }

      // Drop / crest landing damage when a sudden downward transition launches a low-lift car
      const slopeDrop = prevSlope - fwdSlope;
      if (liftFactor < 0.62 && effSpeed > 85 && (slopeDrop > 0.22 || stepSlope < -0.34)) {
        const dropHeight = Math.max(0, hHere - hAhead) + Math.max(0, slopeDrop - 0.22) * 8.0;
        const estFallV = Math.sqrt(2 * 135 * dropHeight);
        const hFar = track.getHeightAt(wx + pt.tx * 7.0, wy + pt.ty * 7.0);
        const landFwdSlope = (hFar - hAhead) / 3.5;
        const fwdHarsh = landFwdSlope < 0
          ? effSpeed * landFwdSlope
          : effSpeed * Math.max(0, landFwdSlope - 0.22);
        const impactV = Math.max(0, estFallV + fwdHarsh);
        if (impactV > 18) {
          const dropDmg = Math.min(12, impactV * terrainVuln * impactMitigation * 0.08);
          if (dropDmg >= 1.5) segInclineDropDmg += dropDmg;
        }
      }

      const probeScore = segTime + (segLiftDmg + segInclineDropDmg) * 0.16 + probeStall;
      if (probeScore < bestScore) {
        bestScore = probeScore;
        bestSegTime = segTime;
        bestLiftDmg = segLiftDmg;
        bestInclineDropDmg = segInclineDropDmg;
        bestSlope = fwdSlope;
        bestStall = probeStall;
      }
    }

    totalTime += bestSegTime;
    totalLiftDmg += bestLiftDmg;
    totalInclineDropDmg += bestInclineDropDmg;
    stallRisk += bestStall;
    prevSlope = bestSlope;

    if (turnAngle < 0.16 && bestStall <= 0) {
      straightTime += bestSegTime;
    } else if (turnAngle >= 0.20) {
      driftCornerTime += bestSegTime;
    }
  }

  // Pit strip healing available along this route (from pre-scanned Track metadata)
  let totalPitLength = 0;
  for (let i = 0; i < routePitStrips.length; i++) {
    totalPitLength += Math.max(0, routePitStrips[i].length || 0);
  }
  const pitCruiseSpeed = Math.max(40, baseCruiseSpeed * 0.90);
  const pitTime = totalPitLength / pitCruiseSpeed;
  const rawHeal = totalPitLength > 0 ? 42 * pitTime : 0;
  const effectiveHeal = Math.min(missingInt, rawHeal);

  const totalWear = totalLiftDmg + totalInclineDropDmg;
  const netWear = Math.max(0, totalWear - effectiveHeal);
  const integrityMargin = racer.integrity - totalWear + effectiveHeal;

  // Estimate boosting & drifting time savings gated by usable integrity budget
  const aiLiftArmor = clamp(spec.liftArmor ?? (liftFactor * 0.78), 0, 0.92);
  const boostIntFloor = isDirtOffroad
    ? Math.round(42 - aiLiftArmor * 18)
    : Math.round(28 - aiLiftArmor * 12);
  const usableBoostBudget = Math.max(0, integrityMargin - boostIntFloor);
  const boostWearPerSec = Math.max(4, MANUAL_BOOST_WEAR_RATE * (1.0 - wearArmor));
  const maxBoostSec = usableBoostBudget / boostWearPerSec;
  const canOffroadBoost = !isDirtOffroad || aiLiftArmor >= 0.35;
  const straightBoostSec = canOffroadBoost ? Math.min(straightTime, maxBoostSec) : 0;
  const boostTimeSaved = straightBoostSec * 0.22 + routeBoostPads.length * 0.35;

  let driftTimeSaved = 0;
  const canDrift =
    driveMode !== 'FWD' &&
    !spec.rearBrakesBroken &&
    handlingFactor >= 0.50 &&
    driftCornerTime > 0;
  if (canDrift) {
    const driftWearRate = computeDriftWearRate(weightFactor, baseCruiseSpeed * 0.85, wearArmor);
    const driftIntFloor = clamp(Math.round(12 + (1 - aiLiftArmor) * 10 + driftWearRate * 0.15), 12, 36);
    const usableDriftBudget = Math.max(0, integrityMargin - driftIntFloor);
    const maxDriftSec = driftWearRate > 0.5 ? usableDriftBudget / driftWearRate : driftCornerTime;
    const viableDriftSec = Math.min(driftCornerTime, maxDriftSec);
    // Drifting cuts cornering loss most effectively on pavement and dirt-track gaps
    const surfaceDriftGain = isPavement ? 0.14 : (isDirtTrack ? 0.16 : 0.09);
    const handlingDriftScale = clamp(handlingFactor, 0.65, 1.35);
    driftTimeSaved = viableDriftSec * surfaceDriftGain * handlingDriftScale;
  }

  const effectiveTime = Math.max(0.2, totalTime - boostTimeSaved - driftTimeSaved);

  // Convert expected integrity wear (lift + incline/drop), pit healing & wreck risk into seconds
  let wearPenaltySec = 0;
  const role = aiChassisRole(spec);
  if (role === 'heavy') {
    // Trucks spend integrity and ignore dirt damage unless a wreck is imminent.
    wearPenaltySec = integrityMargin < 12 ? 18 + (12 - integrityMargin) : netWear * 0.04;
  } else if (integrityMargin < 14) {
    wearPenaltySec = 22 + (14 - integrityMargin) * 1.2;
  } else {
    const lowIntegrityMult = racer.integrity < 40 ? 1.45 : (racer.integrity < 60 ? 1.15 : 1.0);
    const streetCare = role === 'street' ? 1.35 : 1.0;
    const lowLiftSensitivity = 0.08 + (1 - liftFactor) * 0.36;
    wearPenaltySec = netWear * lowLiftSensitivity * lowIntegrityMult * streetCare;
  }
  const pitRouteBonusSec = effectiveHeal * routePitNeed * 0.14;

  // Build terrain affinity: cars/compacts (low lift, high handling) prefer pavement & dirt-track
  // gaps; trucks/SUVs (high lift) prefer dirt/rock where lift speed & armor actually pay off.
  const buildPref = computeBuildTerrainPref(spec);
  let terrainAffinitySec = Math.abs(buildPref - avgTerrainMix) * TERRAIN_AFFINITY_WEIGHT_SEC;
  let liftMismatchSec = 0;
  if (role === 'street') {
    // Cars / some compacts take the longer pavement or Dirt Track to avoid dirt damage.
    if (isDirtOffroad) liftMismatchSec = 8 + (1 - liftFactor) * 6;
    else if (isDirtTrack) liftMismatchSec = -2;
    else if (isPavement) liftMismatchSec = -3;
  } else if (role === 'heavy') {
    // Trucks ignore pavement / dirt-track safety and blast through dirt.
    terrainAffinitySec *= 0.25;
    if (isDirtOffroad) liftMismatchSec = -4;
  } else if (liftFactor < 0.40 && isDirtOffroad) {
    liftMismatchSec = (0.40 - liftFactor) * 4.0 * (0.35 + rockiness);
  }

  return {
    cost: effectiveTime + wearPenaltySec - pitRouteBonusSec + stallRisk + terrainAffinitySec + liftMismatchSec,
    time: effectiveTime,
    wear: netWear,
    liftDamage: totalLiftDmg,
    inclineDropDamage: totalInclineDropDmg,
    heal: effectiveHeal,
    boostTimeSaved,
    driftTimeSaved,
    terrainClass,
    buildPref,
    terrainAffinitySec,
    liftMismatchSec,
    stallRisk,
  };
}

/**
 * Decide whether this AI build should take `branch` or stay on the main track.
 * Uses the average of spline-point `terrainMix` (NOT pixel surface sampling) with 0.40..0.60
 * classified as a DIRT_TRACK gap, combined with pit strips, lift damage, incline/drop damage,
 * boost/drift availability, and shortest effective traversal time.
 */
export function evaluateBranchDesirability(racer, track, branch) {
  const SAMPLES = 22;
  const branchSamples = [];
  for (let i = 0; i < SAMPLES; i++) {
    const u = i / (SAMPLES - 1);
    branchSamples.push(track.sampleBranchAtU(branch, u));
  }

  const mainSamples = [];
  for (let i = 0; i < SAMPLES; i++) {
    const f = i / (SAMPLES - 1);
    mainSamples.push(track.sampleAtT(branch.entryT + branch.mainSpanT * f));
  }

  const fallbackBranchMix = Number.isFinite(Number(branch.terrainMix))
    ? clamp(Number(branch.terrainMix), 0, 1)
    : (branch.rocky ? 0.9 : (branch.surface === 'PAVEMENT' ? 0.0 : 0.65));
  const mainHasCustomMix = (track.mapDef.controlPoints || []).some(
    (pt) => pt && pt.terrainMix !== undefined && pt.terrainMix !== null && Number.isFinite(Number(pt.terrainMix))
  );

  let branchMixSum = 0;
  let mainMixSum = 0;
  for (let i = 0; i < SAMPLES; i++) {
    const bp = branchSamples[i];
    const mp = mainSamples[i];
    branchMixSum += (bp && Number.isFinite(bp.terrainMix)) ? bp.terrainMix : fallbackBranchMix;
    if (mainHasCustomMix && mp && Number.isFinite(mp.terrainMix)) {
      mainMixSum += mp.terrainMix;
    } else if (mp && typeof mp.isDirt === 'boolean') {
      mainMixSum += mp.isDirt ? 0.85 : 0.0;
    } else {
      mainMixSum += MAIN_SPLINE_TERRAIN_MIX;
    }
  }
  const branchMix = clamp(branchMixSum / SAMPLES, 0, 1);
  const mainMix = clamp(mainMixSum / SAMPLES, 0, 1);

  const handlingFactor = clamp(racer.spec.handlingFactor ?? 1.0, 0.55, 1.5);
  const entryTurnPenalty = Math.abs(branch.entryAngleDiff) * 0.42 / handlingFactor;
  const mainHalfW = track.mapDef.trackHalfWidth || 44;

  // Gather cached pit strips & boost pads along the main-track span corresponding to this branch
  const mainPitStrips = (track.pitStrips || []).filter((pit) => {
    const midT = pit.tEnd >= pit.tStart
      ? (pit.tStart + pit.tEnd) * 0.5
      : ((pit.tStart + pit.tEnd + 1) * 0.5) % 1;
    return isTInSpan(midT, branch.entryT, branch.mainSpanT);
  });
  const mainBoostPads = (track.boostPads || []).filter((pad) =>
    isTInSpan(pad.t, branch.entryT, branch.mainSpanT)
  );

  const branchEval = evaluateRouteOption(branchSamples, branch.length, branch.halfWidth, racer, track, {
    entryPenaltySec: entryTurnPenalty,
    avgTerrainMix: branchMix,
    pitStrips: branch.pitStrips || [],
    boostPads: branch.boostPads || [],
  });
  const mainEval = evaluateRouteOption(mainSamples, branch.mainSegLength, mainHalfW, racer, track, {
    entryPenaltySec: 0,
    avgTerrainMix: mainMix,
    pitStrips: mainPitStrips,
    boostPads: mainBoostPads,
  });

  const buildPref = branchEval.buildPref ?? computeBuildTerrainPref(racer.spec);
  const role = aiChassisRole(racer.spec);
  const branchPace = (branchEval.time || 0) + (branchEval.stallRisk || 0);
  const mainPace = (mainEval.time || 0) + (mainEval.stallRisk || 0);
  let branchCost = branchEval.cost;
  let mainCost = mainEval.cost;
  let take = branchCost < mainCost;

  // Trucks and SUVs stay on dirt when the other line is pavement, even after Integrity
  // drops. Wear must not send them onto a longer asphalt bypass.
  if (role === 'heavy' || role === 'mixed') {
    const branchPaved = branchEval.terrainClass === 'PAVEMENT';
    const mainPaved = mainEval.terrainClass === 'PAVEMENT';
    if (branchPaved && !mainPaved) {
      take = (mainEval.stallRisk || 0) > 1.4 && branchPace < mainPace;
    } else if (!branchPaved && mainPaved) {
      take = (branchEval.stallRisk || 0) <= 1.4 || branchPace <= mainPace;
    } else {
      take = branchPace < mainPace;
    }
    branchCost = branchPace;
    mainCost = mainPace;
  }

  // A branch whose centreline leaves the painted road is not a route.
  let offRoad = 0;
  for (const bp of branchSamples) {
    const surf = track.getSurfaceAt(bp.x, bp.y);
    if (surf === SURFACE_TYPES.OUT_OF_BOUNDS || surf === SURFACE_TYPES.WALL) offRoad += 1;
  }
  if (offRoad >= 3) take = false;
  if (branch.exitPoint) {
    const exitNear = track.findClosestSpline(branch.exitPoint.x, branch.exitPoint.y);
    const exitHalf = exitNear?.point?.halfWidth || track.mapDef.trackHalfWidth || 44;
    if (exitNear && exitNear.dist > exitHalf + 4) take = false;
  }

  const deltaSec = mainCost - branchCost;
  return {
    take,
    deltaSec,
    branchCost,
    mainCost,
    branchMix,
    mainMix,
    branchTerrainClass: branchEval.terrainClass,
    mainTerrainClass: mainEval.terrainClass,
    buildPref,
  };
}

export function shouldTakeBranch(racer, track, branch) {
  return evaluateBranchDesirability(racer, track, branch).take;
}

/**
 * Decide (or refresh) whether to take a branch. Locked decisions reopen when integrity
 * shifts enough that remaining pit need / wear risk has meaningfully changed.
 */
function resolveBranchDecision(ai, racer, track, branch, branchIdx, forceRecheck = false) {
  const decisionKey = `${racer.lap}:${branchIdx}`;
  const prevInt = ai.branchDecisionIntegrity[decisionKey];
  const integrityShift = prevInt == null ? Infinity : Math.abs(racer.integrity - prevInt);
  const needsRefresh = forceRecheck || !(decisionKey in ai.branchDecisions) || integrityShift >= 8;
  if (needsRefresh) {
    const info = evaluateBranchDesirability(racer, track, branch);
    ai.branchDecisions[decisionKey] = info.take;
    ai.branchDecisionIntegrity[decisionKey] = racer.integrity;
    return { ...info, refreshed: true };
  }
  return {
    take: ai.branchDecisions[decisionKey],
    deltaSec: 0,
    refreshed: false,
  };
}

/**
 * True when the alternate guide path is close enough that the bot can cut over without
 * leaving the road corridor (nearby parallel main/branch, not a distant fork).
 */
function isAlternateTrackNearby(dist, roadHalfW, wallOff) {
  const reach = Math.max(
    (Number.isFinite(wallOff) ? wallOff : 44) + 14,
    (Number.isFinite(roadHalfW) ? roadHalfW : 26) * 2.2 + 10
  );
  return dist <= reach;
}

function pointToSegmentDistSq(px, py, ax, ay, bx, by) {
  const vx = bx - ax;
  const vy = by - ay;
  const wx = px - ax;
  const wy = py - ay;
  const len2 = vx * vx + vy * vy;
  if (len2 <= 1e-6) return wx * wx + wy * wy;
  const t = clamp((wx * vx + wy * vy) / len2, 0, 1);
  const dx = px - (ax + vx * t);
  const dy = py - (ay + vy * t);
  return dx * dx + dy * dy;
}

/**
 * Score a candidate lateral lane along the active guide path (main spline or branch)
 * based on this AI car's specific stats:
 *  - cruise push (geared power + flat torque, over weight): climb slope & uphill speed loss
 *  - liftFactor & damageResistance: offroad/rock wear, mound roughness, and landing risk
 *  - handlingFactor: corner apex preference & grass slip penalty
 *  - obstacle avoidance: permanent scenery (trees, static boulders) & active spawned rocks
 */
function scoreCandidateLane(
  lane,
  racer,
  track,
  allRacers,
  turnDir,
  cornerSharpness,
  sampleLookFn,
  midPointFn,
  approachBiasLane = null,
  pitAvoidPenalty = 0,
  approachingJump = null,
  pitNeed = 0,
  pitBiasLane = null,
  pitBiasWeight = 0,
  boulders = null,
  blockedLane = null,
  blockedLaneWeight = 0
) {
  const spec = racer.spec;
  const push = cruisePush(spec);
  const cPush = climbPush(spec);
  const liftFactor = clamp(spec.liftFactor ?? 0.5, 0, 1);
  const handlingFactor = spec.handlingFactor ?? 1.0;
  const liftMitigation = 1.0 - clamp(spec.liftArmor ?? (liftFactor * 0.78), 0, 0.92);
  const impactMitigation = 1.0 - clamp(spec.impactArmor ?? 0, 0, 0.70);
  const grooveNeed = grooveNeedFor(liftFactor);
  const liftClearance = (liftFactor - 0.5) * 0.24;
  const maxClimbSlope = Math.max(0.18, 0.20 + clamp(cPush, 0.50, 1.65) * 0.28 + liftClearance);
  const safeClimbLimit = maxClimbSlope * 0.80;
  const lowIntegrityMult = racer.integrity < 42 ? 1.85 : (racer.integrity < 65 ? 1.25 : 1.0);

  let cost = 0;

  // Mild preference for staying smooth relative to current lane (prevents jitter)
  cost += Math.abs(lane - racer.ai.currentLane) * 0.14;

  // Avoid recently stuck/blocked lane so the bot actively picks an alternate line
  if (blockedLane !== null && blockedLaneWeight > 0) {
    const dBlocked = Math.abs(lane - blockedLane);
    if (dBlocked < 22) {
      cost += ((22 - dBlocked) / 22) * 180 * blockedLaneWeight;
    }
  }

  // When lining up to enter a chosen branch, pull smoothly toward the branch entrance side
  if (approachBiasLane !== null) {
    cost += Math.abs(lane - approachBiasLane) * 0.95;
  }

  // When an available pit strip is ahead (or we are alongside it), pull toward its center
  // proportionally to how much integrity is missing.
  if (pitBiasLane !== null && pitBiasWeight > 0) {
    cost += Math.abs(lane - pitBiasLane) * pitBiasWeight;
  }

  // Sample 3 lookahead distances along this lane and record corridor points for obstacle checks
  let prevSlope = racer.prevFwdSlope || 0;
  const corridorPts = [{ x: racer.x, y: racer.y }];

  for (let i = 0; i < 3; i++) {
    const sp = sampleLookFn(i);
    // If approaching a jump and this lookahead sample lands inside the airborne gap,
    // ignore the ground hazards/walls below the jump trajectory so bots don't swerve off the ramp!
    if (
      approachingJump &&
      sp &&
      typeof sp.t === 'number' &&
      forwardDeltaT(approachingJump.lipT, sp.t) > 0 &&
      forwardDeltaT(sp.t, approachingJump.landT) > 0
    ) {
      continue;
    }
    const wx = sp.x + sp.nx * lane;
    const wy = sp.y + sp.ny * lane;
    corridorPts.push({ x: wx, y: wy });
    const surf = track.getSurfaceAt(wx, wy);

    // 1. Hard boundary & off-track avoidance
    if (surf === SURFACE_TYPES.WALL || surf === SURFACE_TYPES.OUT_OF_BOUNDS) {
      cost += 500;
      continue;
    }
    if (surf === SURFACE_TYPES.GRASS) {
      // Grass wrecks handling & braking at speed
      cost += 45 / clamp(handlingFactor, 0.6, 1.5);
    } else if (surf === SURFACE_TYPES.MUD) {
      // Mud has low friction, no lift damage, and uses full lift handling bonuses
      const mudPenalty = 34 * (1.25 - liftFactor * 0.85);
      cost += Math.max(8, mudPenalty);
    } else if (surf === SURFACE_TYPES.WATER) {
      // Water behaves like mud with depth-proportional slowdown and half-height DNF without snorkel
      const carHeight = getVehicleHeight(spec);
      const waterDepth = track.getWaterDepthAt ? track.getWaterDepthAt(wx, wy) : 0;
      const hasDeepWaterIntake = hasRacerCapability(racer, 'deepWaterIntake') || Boolean(racer.hasSnorkel || (spec && spec.hasSnorkel));
      if (!hasDeepWaterIntake && waterDepth >= carHeight * 0.5) {
        cost += 480;
        continue;
      }
      const sub = clamp(carHeight > 0 ? waterDepth / carHeight : 0, 0, 1);
      const mudPenalty = 34 * (1.25 - liftFactor * 0.85);
      cost += Math.max(8, mudPenalty) + sub * 75;
    } else if (surf === SURFACE_TYPES.OFFROAD) {
      // Rough off-track deals 2x dirt lift damage & slows low-lift rigs
      const wearRisk = liftMitigation * lowIntegrityMult;
      cost += (50 / clamp(push, 0.6, 1.6)) + wearRisk * 34;
    } else if (surf === SURFACE_TYPES.ROCKS) {
      // Rocks double dirt lift damage & slowdown
      const wearRisk = liftMitigation * lowIntegrityMult;
      cost += (22 / clamp(push, 0.6, 1.6)) + wearRisk * 36;
    } else if (surf === SURFACE_TYPES.BOOST) {
      cost -= 42;
    } else if (surf === SURFACE_TYPES.PIT_STRIP) {
      if (pitAvoidPenalty > 0) {
        // Bots know they cannot boost while on a pit strip — stay off it when boosting (e.g. jump approach)
        cost += pitAvoidPenalty;
      } else if (pitNeed > 0.04) {
        // Prioritize pit strips continuously by how much integrity is missing (up to -260 at 0% integrity)
        cost -= 25 + pitNeed * 235;
      }
    } else if (surf === SURFACE_TYPES.DIRT || surf === SURFACE_TYPES.DIRT_TRACK) {
      const laneRole = aiChassisRole(spec);
      if (surf === SURFACE_TYPES.DIRT) {
        if (laneRole === 'street') cost += 16 + (1 - liftFactor) * 14;
        else if (laneRole === 'heavy') cost -= 3;
      } else if (laneRole === 'street') {
        cost -= 5;
      }
    }

    // 2. Terrain incline & climbability check (Torque + Power + Lift aware!)
    const fwdSlope = track.getSlopeAlong(wx, wy, sp.tx, sp.ty, 3.5);
    const hHere = track.getHeightAt(wx, wy);
    const hAhead = track.getHeightAt(wx + sp.tx * 3.5, wy + sp.ty * 3.5);
    const stepSlope = (hAhead - hHere) / 3.5;
    const worstSlope = Math.max(fwdSlope, stepSlope);

    if (worstSlope > safeClimbLimit) {
      // Unclimbable or near-stall hill for this car's Torque/Power -> strongly avoid!
      const over = worstSlope - safeClimbLimit;
      cost += 160 + over * 650;
    } else if (worstSlope > 0.05) {
      // Uphill speed-loss cost: low-torque cars prefer flatter lines, crawlers don't mind hills
      cost += (worstSlope * 45) / clamp(push, 0.55, 1.6);
    } else if (worstSlope < -0.05) {
      // Downhill momentum bonus
      cost += worstSlope * 10;
    }

    // Rapid incline spike / landing risk. Low lift bottoms out; high lift soaks it.
    const spike = worstSlope - prevSlope;
    if (spike > 0.10 && worstSlope > 0.12) {
      const liftVuln = lowLiftVulnerability(liftFactor);
      cost += spike * impactMitigation * liftVuln * lowIntegrityMult * 58;
    }

    // Groove vs mound. Low-lift cars pay heavily to leave the smooth rut.
    // High-lift rigs ignore the winding trough and keep a straighter line.
    if (surf === SURFACE_TYPES.DIRT || surf === SURFACE_TYPES.ROCKS || surf === SURFACE_TYPES.OFFROAD) {
      const latSlopeAbs = Math.abs(track.getSlopeAlong(wx, wy, sp.nx, sp.ny, 3.0));
      const pitchChange = Math.max(0, Math.abs(fwdSlope - prevSlope) - 0.04);
      const roughness = terrainRoughness(latSlopeAbs, Math.abs(fwdSlope), pitchChange);
      const weakPush = clamp(0.9 / Math.max(0.45, push), 0.5, 2.2);
      cost += roughness * grooveNeed * weakPush * 40;

      const sideHeight = track.getHeightAt(wx + sp.nx * 3.0, wy + sp.ny * 3.0);
      const latStep = Math.abs(sideHeight - hHere) / 3.0;
      if (latStep > maxClimbSlope) {
        const excess = latStep - maxClimbSlope;
        cost += excess * lowLiftVulnerability(liftFactor) * impactMitigation * lowIntegrityMult * 85;
      }
    }
    prevSlope = fwdSlope;

    // 3. Cornering & banked-turn line optimization (Handling aware!)
    // Yield corner apex bias when actively prioritizing a pit strip at low integrity.
    if (cornerSharpness > 0.22 && i === 1 && approachBiasLane === null) {
      const cornerPriority = (pitBiasLane !== null && pitNeed > 0.25) ? Math.max(0.15, 1 - pitNeed * 0.85) : 1.0;
      const apexLane = turnDir * 24;
      const bankLane = -turnDir * 16;
      if (handlingFactor >= 1.0) {
        cost += Math.abs(lane - apexLane) * 0.36 * cornerSharpness * cornerPriority;
      } else {
        cost += Math.abs(lane - bankLane) * 0.24 * cornerSharpness * cornerPriority;
      }
    }
  }

  // 4. Car-ahead & pack separation: cleanly overtake nearby racers instead of trading fatal hits
  const spNear = sampleLookFn(0);
  const nx0 = spNear.x + spNear.nx * lane;
  const ny0 = spNear.y + spNear.ny * lane;
  const spMid = midPointFn();
  const mx = spMid.x + spMid.nx * lane;
  const my = spMid.y + spMid.ny * lane;
  const myWeight = spec.weightFactor ?? 1;
  const myRole = aiChassisRole(spec);
  for (const other of allRacers) {
    if (other === racer || other.exploded) continue;
    const otherWeight = other.spec?.weightFactor ?? 1;
    const dNear = Math.hypot(other.x - nx0, other.y - ny0);
    const dMid = Math.hypot(other.x - mx, other.y - my);
    if (myRole === 'heavy' && otherWeight < myWeight - 0.08) {
      // Heavy bots are willing to hit lighter cars.
      if (dNear < 18) cost -= (18 - dNear) * 1.6;
      if (dMid < 16) cost -= (16 - dMid) * 1.1;
    } else if (myRole === 'street' && otherWeight > myWeight + 0.08) {
      // Light bots avoid being hit.
      if (dNear < 20) cost += (20 - dNear) * 5.2;
      if (dMid < 18) cost += (18 - dMid) * 3.6;
    } else {
      if (dNear < 16) cost += (16 - dNear) * 3.4;
      if (dMid < 15) cost += (15 - dMid) * 2.4;
    }
  }

  // 5. Obstacle avoidance: permanent scenery (trees, static boulders) & active spawned rocks
  const racerRadius = 4.75;
  const segCount = corridorPts.length - 1;
  if (segCount > 0) {
    const scenery = track && track.collidableScenery;
    if (scenery && scenery.length > 0) {
      for (let s = 0; s < scenery.length; s++) {
        const obs = scenery[s];
        // Airborne vehicles clear low obstacles cleanly
        if (racer.z > obs.groundZ + obs.height + 1.5) continue;
        const rdx = obs.x - racer.x;
        const rdy = obs.y - racer.y;
        if (rdx * rdx + rdy * rdy > 145 * 145) continue;

        const clearDist = racerRadius + obs.radius + 3.2;
        const clearDist2 = clearDist * clearDist;
        let minD2 = Infinity;
        for (let k = 0; k < segCount; k++) {
          const a = corridorPts[k];
          const b = corridorPts[k + 1];
          const d2 = pointToSegmentDistSq(obs.x, obs.y, a.x, a.y, b.x, b.y);
          if (d2 < minD2) minD2 = d2;
        }
        if (minD2 < clearDist2) {
          const d = Math.sqrt(minD2);
          // Permanent immovable scenery hits like a wall -> near-wall avoidance severity
          cost += 290 + (clearDist - d) * 58;
        }
      }
    }

    // Solid map structures: any corridor sample inside a (grown) footprint below its roof
    if (track && track.structures && track.structures.length > 0 && track.getStructureCollision) {
      const grow = racerRadius + 3.0;
      for (let k = 0; k <= segCount; k++) {
        const p = corridorPts[k];
        if (track.getStructureCollision(p.x, p.y, racer.z, grow)) {
          cost += 320;
        }
        if (k < segCount) {
          const q = corridorPts[k + 1];
          const mx = (p.x + q.x) * 0.5;
          const my = (p.y + q.y) * 0.5;
          if (track.getStructureCollision(mx, my, racer.z, grow)) cost += 320;
        }
      }
    }

    if (boulders && boulders.length > 0) {
      for (let j = 0; j < boulders.length; j++) {
        const b = boulders[j];
        if (b.hit || b.despawned) continue;
        if (racer.z > b.z + b.height + 1.5) continue;
        const rdx = b.x - racer.x;
        const rdy = b.y - racer.y;
        if (rdx * rdx + rdy * rdy > 135 * 135) continue;

        const clearDist = racerRadius + b.radius + 2.8;
        const clearDist2 = clearDist * clearDist;
        let minD2 = Infinity;
        for (let k = 0; k < segCount; k++) {
          const a = corridorPts[k];
          const c = corridorPts[k + 1];
          const d2 = pointToSegmentDistSq(b.x, b.y, a.x, a.y, c.x, c.y);
          if (d2 < minD2) minD2 = d2;
        }
        if (minD2 < clearDist2) {
          const d = Math.sqrt(minD2);
          const weightScale = clamp(b.weightFactor || 1.0, 0.45, 2.4);
          const severity = (95 + weightScale * 85) * (0.6 + impactMitigation * 0.65) * lowIntegrityMult;
          cost += severity + (clearDist - d) * (24 + weightScale * 18);
        }
      }
    }
  }

  return cost;
}

export function computeAIInput(racer, track, allRacers, player, dt, totalLapsOverride = null, boulders = null) {
  if (!racer.ai) initAIProfile(racer, racer.index);
  const ai = racer.ai;
  const spec = racer.spec;
  const push = cruisePush(spec);
  const cPush = climbPush(spec);
  const handlingFactor = spec.handlingFactor ?? 1.0;
  const branches = track.branches || [];
  const jumps = track.jumps || [];

  // -------------------------------------------------------------------------
  // 0. Jump Missed / Crossed-Track Recovery & Approaching-Jump Detection
  // -------------------------------------------------------------------------
  if (ai.reverseRunupTimer > 0) {
    ai.reverseRunupTimer = Math.max(0, ai.reverseRunupTimer - dt);
  }
  if (ai.recoveryTimer > 0) {
    ai.recoveryTimer = Math.max(0, ai.recoveryTimer - dt);
  }
  if (ai.blockedLaneTimer > 0) {
    ai.blockedLaneTimer = Math.max(0, ai.blockedLaneTimer - dt);
    if (ai.blockedLaneTimer <= 0) ai.blockedLane = null;
  }

  const justLanded = Boolean(ai.wasAirborne) && !racer.airborne;
  ai.wasAirborne = Boolean(racer.airborne);

  let guideT = racer.trackT;
  if (ai.goAroundSplineIdx >= 0) {
    const gc = track.findClosestSpline(racer.x, racer.y, ai.goAroundSplineIdx);
    ai.goAroundSplineIdx = gc.index;
    guideT = gc.t;
    // Exit go-around once racer.trackT has synced onto the lower/alternate pass
    if (Math.abs(forwardDeltaT(gc.t, racer.trackT)) < 0.045) {
      ai.goAroundSplineIdx = -1;
      guideT = racer.trackT;
    }
  } else if (!racer.airborne && !racer.finished) {
    let triggeredMissedJump = false;

    if (jumps.length > 0) {
      // Detect if this bot missed a jump (landed short inside/near the gap below clearance height,
      // or dropped off a ramp onto an intersecting underpass road).
      for (let i = 0; i < jumps.length; i++) {
        const jp = jumps[i];
        const gapSpanT = Math.max(0.004, forwardDeltaT(jp.lipT, jp.landT));
        const dFromLip = forwardDeltaT(jp.lipT, racer.trackT);
        const inGap = dFromLip >= -0.006 && dFromLip <= gapSpanT + 0.008;
        const belowClearance = racer.z < jp.clearZ - 1.0;

        if (inGap && belowClearance) {
          if (jp.underpassIdx >= 0) {
            const gc = track.findClosestSpline(racer.x, racer.y, jp.underpassIdx);
            ai.goAroundSplineIdx = gc.index;
            ai.activeBranchIdx = -1;
            ai.branchHintIdx = -1;
            guideT = gc.t;
          } else {
            // Even if static underpass detection missed an angled crossing, check for a nearby lower pass at racer.z
            const altPass = track.findClosestSplineAtElevation
              ? track.findClosestSplineAtElevation(racer.x, racer.y, racer.z, racer.splineIdx, 0.06, 76, 5.5)
              : null;
            if (altPass) {
              ai.goAroundSplineIdx = altPass.index;
              ai.activeBranchIdx = -1;
              ai.branchHintIdx = -1;
              guideT = altPass.t;
            } else if (ai.reverseRunupTimer <= 0) {
              ai.reverseRunupTimer = 1.4;
            }
          }
          triggeredMissedJump = true;
          break;
        }
      }
    }

    // General crossed-track / missed-overpass check:
    // If grounded significantly below the expected height of racer.splineIdx (e.g. just fell off a ramp/bridge
    // onto another part of the track), lock onto the nearby non-adjacent spline pass matching racer.z.
    if (!triggeredMissedJump && ai.activeBranchIdx < 0 && track.findClosestSplineAtElevation && racer.splineIdx >= 0) {
      const curSplinePt = track.spline[racer.splineIdx];
      if (curSplinePt) {
        const expectedZ = track.getHeightAt(curSplinePt.x, curSplinePt.y);
        if ((justLanded || racer.z < expectedZ - 5.0) && racer.z < expectedZ - 4.2) {
          const altPass = track.findClosestSplineAtElevation(racer.x, racer.y, racer.z, racer.splineIdx, 0.06, 72, 5.0);
          if (altPass) {
            ai.goAroundSplineIdx = altPass.index;
            ai.activeBranchIdx = -1;
            ai.branchHintIdx = -1;
            guideT = altPass.t;
          }
        }
      }
    }
  }

  let approachingJump = null;
  let distToJumpLipT = Infinity;
  if (ai.goAroundSplineIdx < 0 && ai.activeBranchIdx < 0 && !racer.finished && jumps.length > 0) {
    for (let i = 0; i < jumps.length; i++) {
      const jp = jumps[i];
      const dToLip = forwardDeltaT(guideT, jp.lipT);
      if (dToLip > 0 && dToLip <= jp.approachSpanT && dToLip < distToJumpLipT) {
        distToJumpLipT = dToLip;
        approachingJump = jp;
      }
    }
  }

  const totalLaps = (Number.isFinite(totalLapsOverride) && totalLapsOverride > 0)
    ? totalLapsOverride
    : ((track.mapDef && track.mapDef.laps) || 3);
  const onFinalLapSprint = racer.lap >= totalLaps && guideT > 0.72;

  // Need to boost for an upcoming jump?
  // Stay off pit strips and boost immediately when we have enough integrity;
  // only allow a brief pit recharge if we arrive critically low (< 20) while still well before the ramp.
  const needsJumpBoost = Boolean(
    approachingJump &&
    (racer.speed < approachingJump.targetLaunchSpeed || (spec.topSpeed || 160) < approachingJump.targetLaunchSpeed * 1.05)
  );
  let readyToBoostForJump = false;
  let mustAvoidPitForJump = false;
  if (approachingJump && needsJumpBoost) {
    const remDist = distToJumpLipT * (track.totalLength || 3000);
    const inFinalRunway = remDist <= 185;
    const critLowEarly = racer.integrity < 20 && !inFinalRunway;
    readyToBoostForJump = !critLowEarly && racer.integrity > LOW_INTEGRITY_ACTION_FLOOR + 2;
    mustAvoidPitForJump = !critLowEarly;
  }
  const pitAvoidPenalty = mustAvoidPitForJump
    ? 180
    : ((racer.integrity >= 92 || (onFinalLapSprint && racer.integrity > 45)) ? 32 : 0);

  // Continuous pit-strip priority based on how much integrity is missing (0 at 100% -> 1.0 at 0%)
  const missingIntFrac = clamp((100 - racer.integrity) / 100, 0, 1);
  const rawPitNeed = Math.pow(missingIntFrac, 1.25);
  const pitNeed = mustAvoidPitForJump
    ? 0
    : (onFinalLapSprint && racer.integrity > 22 ? rawPitNeed * 0.25 : Math.max(rawPitNeed, racer.integrity < 48 ? 0.55 : 0));

  // Detect an available pit strip ahead or alongside us on the main track so bots line up early
  let targetPit = null;
  let inTargetPit = false;
  if (
    ai.activeBranchIdx < 0 &&
    ai.goAroundSplineIdx < 0 &&
    !racer.finished &&
    !mustAvoidPitForJump &&
    pitNeed > 0.06 &&
    track.pitStrips &&
    track.pitStrips.length > 0
  ) {
    const pitApproachSpanT = clamp(260 / Math.max(1200, track.totalLength || 3000), 0.055, 0.13);
    let bestPitDistT = Infinity;
    for (let i = 0; i < track.pitStrips.length; i++) {
      const pit = track.pitStrips[i];
      // Skip pit strips that sit directly on a jump's boost runway when we already have enough integrity to jump
      let pitBlocksJump = false;
      if (racer.integrity >= 20 && jumps.length > 0) {
        for (let j = 0; j < jumps.length; j++) {
          const dPitToLip = forwardDeltaT(pit.tStart, jumps[j].lipT);
          if (dPitToLip >= 0 && dPitToLip <= jumps[j].approachSpanT) {
            pitBlocksJump = true;
            break;
          }
        }
      }
      if (pitBlocksJump) continue;
      const pitLenT = Math.max(0.01, forwardDeltaT(pit.tStart, pit.tEnd));
      const dFromStart = forwardDeltaT(pit.tStart, guideT);
      const isInside = dFromStart >= 0 && dFromStart <= pitLenT;
      if (isInside) {
        targetPit = pit;
        inTargetPit = true;
        break;
      }
      const dToStart = forwardDeltaT(guideT, pit.tStart);
      if (dToStart > 0 && dToStart <= pitApproachSpanT && dToStart < bestPitDistT) {
        bestPitDistT = dToStart;
        targetPit = pit;
      }
    }
  }

  // -------------------------------------------------------------------------
  // 1. Branch Route Planning, Mid-Path Switching & State Transitions
  // -------------------------------------------------------------------------
  // World traffic outside the town fence stays on the main route only (no branches / pathfind).
  const worldTrafficLocked = Boolean(racer.worldTraffic && !racer.worldInTown);
  let approachBranch = null;
  let approachDistT = Infinity;
  ai.routeRecheckTimer = Math.max(0, (ai.routeRecheckTimer || 0) - dt);
  const forceRouteRecheck = ai.routeRecheckTimer <= 0;
  if (forceRouteRecheck) ai.routeRecheckTimer = 0.45;

  if (worldTrafficLocked) {
    ai.activeBranchIdx = -1;
    ai.branchHintIdx = -1;
    ai.approachingBranchIdx = -1;
  }

  // Mid-path: if already on a branch, re-check whether the nearby main track is now better
  // (integrity dropped/healed, wear budget changed, stuck on a bad line, etc.) and cut over.
  if (!worldTrafficLocked && ai.activeBranchIdx >= 0) {
    const br = branches[ai.activeBranchIdx];
    if (!br) {
      ai.activeBranchIdx = -1;
      ai.branchHintIdx = -1;
    } else {
      const bc = track.findClosestBranchPoint(br, racer.x, racer.y, ai.branchHintIdx);
      ai.branchHintIdx = bc.index;
      const localBrWallOff = (bc.point && Number.isFinite(bc.point.wallOffset)) ? bc.point.wallOffset : br.wallOffset;
      // Exit branch once we reach the merge back onto the main track (or if knocked far off)
      if (bc.u >= 0.93 || bc.dist > localBrWallOff + 22) {
        ai.activeBranchIdx = -1;
        ai.branchHintIdx = -1;
      } else if (
        !racer.finished &&
        !racer.airborne &&
        bc.u > 0.08 &&
        bc.u < 0.90 &&
        (forceRouteRecheck || ai.stuckTimer > 0.55 || ai.branchStuckTimer > 0.9)
      ) {
        const info = evaluateBranchDesirability(racer, track, br);
        const decisionKey = `${racer.lap}:${ai.activeBranchIdx}`;
        ai.branchDecisions[decisionKey] = info.take;
        ai.branchDecisionIntegrity[decisionKey] = racer.integrity;

        // Leave the branch when main is clearly better, or remaining branch risk is bad while main is nearby
        const preferMain = !info.take && info.deltaSec < -0.55;
        if (preferMain || (!info.take && (ai.stuckTimer > 0.7 || ai.branchStuckTimer > 1.1))) {
          const mainNear = track.findClosestSpline(racer.x, racer.y, racer.splineIdx);
          const mainHalfW = (mainNear.point && Number.isFinite(mainNear.point.halfWidth))
            ? mainNear.point.halfWidth
            : (track.mapDef.trackHalfWidth || 46);
          const mainWallOff = (mainNear.point && Number.isFinite(mainNear.point.wallOffset))
            ? mainNear.point.wallOffset
            : (track.mapDef.wallOffset || 76);
          if (isAlternateTrackNearby(mainNear.dist, mainHalfW, mainWallOff)) {
            ai.activeBranchIdx = -1;
            ai.branchHintIdx = -1;
            ai.approachingBranchIdx = -1;
            ai.currentLane = clamp(mainNear.lateral, -mainHalfW * 0.7, mainHalfW * 0.7);
            ai.blockedLane = null;
            ai.blockedLaneTimer = 0;
          }
        }
      }
    }
  }

  // Mid-path: while on the main track inside a branch's span, cut onto a nearby better branch
  // when conditions change (not only at the fork mouth).
  if (!worldTrafficLocked && ai.activeBranchIdx < 0 && ai.goAroundSplineIdx < 0 && branches.length > 0 && !racer.finished && !racer.airborne) {
    let bestSwitch = null;
    for (let i = 0; i < branches.length; i++) {
      const br = branches[i];
      const dFromEntry = forwardDeltaT(br.entryT, racer.trackT);
      // Only consider joining once past the entry and before the exit merge
      if (dFromEntry <= 0.012 || dFromEntry >= br.mainSpanT * 0.92) continue;

      const bc = track.findClosestBranchPoint(br, racer.x, racer.y);
      const brHalfW = (bc.point && Number.isFinite(bc.point.halfWidth)) ? bc.point.halfWidth : br.halfWidth;
      const brWallOff = (bc.point && Number.isFinite(bc.point.wallOffset)) ? bc.point.wallOffset : br.wallOffset;
      if (!isAlternateTrackNearby(bc.dist, brHalfW, brWallOff)) continue;
      // Don't leap onto a branch that is already nearly finished from this join point
      if (bc.u < 0.06 || bc.u > 0.88) continue;

      const info = resolveBranchDecision(ai, racer, track, br, i, forceRouteRecheck || ai.stuckTimer > 0.5);
      if (!info.take) continue;
      // Mid-span joins require a fresh re-eval with a clear benefit (or stuck recovery)
      if (!info.refreshed && ai.stuckTimer <= 0.6) continue;
      const clearBenefit = info.deltaSec > 0.45 || ai.stuckTimer > 0.6;
      if (!clearBenefit) continue;

      const score = (info.deltaSec || 0.5) - bc.dist * 0.02;
      if (!bestSwitch || score > bestSwitch.score) {
        bestSwitch = { idx: i, bc, brHalfW, score };
      }
    }
    if (bestSwitch) {
      ai.activeBranchIdx = bestSwitch.idx;
      ai.branchHintIdx = bestSwitch.bc.index;
      ai.approachingBranchIdx = -1;
      ai.currentLane = clamp(bestSwitch.bc.lateral, -bestSwitch.brHalfW * 0.55, bestSwitch.brHalfW * 0.55);
      ai.blockedLane = null;
      ai.blockedLaneTimer = 0;
    }
  }

  if (!worldTrafficLocked && ai.activeBranchIdx < 0 && branches.length > 0 && !racer.finished) {
    for (let i = 0; i < branches.length; i++) {
      const br = branches[i];
      const dT = forwardDeltaT(racer.trackT, br.entryT);
      // Decision window: approaching within 0.085 ahead down to 0.025 past entry
      if (dT > -0.025 && dT < 0.085) {
        const info = resolveBranchDecision(ai, racer, track, br, i, forceRouteRecheck);
        if (info.take) {
          const distToEntry = Math.hypot(racer.x - br.entryPoint.x, racer.y - br.entryPoint.y);
          const entryHalfW = (br.entryPoint && Number.isFinite(br.entryPoint.halfWidth)) ? br.entryPoint.halfWidth : br.halfWidth;
          // Switch onto branch guidance once near the fork mouth
          if (dT <= 0.022 || distToEntry < entryHalfW * 1.9) {
            ai.activeBranchIdx = i;
            ai.branchHintIdx = 0;
            ai.approachingBranchIdx = -1;
            ai.currentLane = 0;
            break;
          }
          if (dT < approachDistT) {
            approachDistT = dT;
            approachBranch = br;
            ai.approachingBranchIdx = i;
          }
        }
      }
    }
    if (!approachBranch) ai.approachingBranchIdx = -1;
  }

  // -------------------------------------------------------------------------
  // 2. Lookahead Sampling & Candidate Lane Selection (Branch OR Main Track)
  // -------------------------------------------------------------------------
  let targetSample;
  let cornerSharpness;
  let turnDir;
  let bestLane = 0;
  let approachEntrySharpness = 0;
  let activeBranchHalfW = null;

  if (ai.activeBranchIdx >= 0) {
    const br = branches[ai.activeBranchIdx];
    const bc = track.findClosestBranchPoint(br, racer.x, racer.y, ai.branchHintIdx);
    ai.branchHintIdx = bc.index;
    const localBrHalfW = (bc.point && Number.isFinite(bc.point.halfWidth)) ? bc.point.halfWidth : br.halfWidth;
    const localBrWallOff = (bc.point && Number.isFinite(bc.point.wallOffset)) ? bc.point.wallOffset : br.wallOffset;
    activeBranchHalfW = localBrHalfW;

    const lookDist = 30 + clamp(racer.speed * 0.24, 0, 34);
    const lookU = lookDist / Math.max(120, br.length);
    const nearU = clamp(bc.u + 14 / Math.max(120, br.length), 0, 1);
    const targetU = bc.u + lookU;
    const farU = bc.u + lookU * 2.1;

    const nearSample = track.sampleBranchAtU(br, nearU);
    if (targetU >= 0.98) {
      // Smoothly aim onto the main track just past the branch exit
      const overDist = (targetU - 0.98) * br.length;
      const overT = overDist / Math.max(400, track.totalLength);
      targetSample = track.sampleAtT(br.exitT + Math.max(0.012, overT));
    } else {
      targetSample = track.sampleBranchAtU(br, targetU);
    }

    const farSample = farU >= 0.98
      ? track.sampleAtT(br.exitT + 0.028)
      : track.sampleBranchAtU(br, farU);

    const signedCorner = wrapAngle(farSample.heading - nearSample.heading);
    cornerSharpness = Math.abs(signedCorner);
    turnDir = Math.sign(signedCorner);

    const lookUs = [
      clamp(bc.u + 16 / Math.max(120, br.length), 0, 1),
      clamp(bc.u + 34 / Math.max(120, br.length), 0, 1),
      clamp(bc.u + 56 / Math.max(120, br.length), 0, 1),
    ];
    const midU = clamp(bc.u + 28 / Math.max(120, br.length), 0, 1);
    const sampleLookFn = (idx) => track.sampleBranchAtU(br, lookUs[idx]);
    const midPointFn = () => track.sampleBranchAtU(br, midU);

    const maxBrLane = Math.max(6, localBrWallOff - 6);
    const branchLanes = BRANCH_LANE_FRACS.map((f) => clamp(f * localBrHalfW, -maxBrLane, maxBrLane));
    const blockedLaneWeight = ai.blockedLaneTimer > 0 ? clamp(ai.blockedLaneTimer / 2.0, 0.25, 1.0) : 0;
    let bestCost = Infinity;
    for (let i = 0; i < branchLanes.length; i++) {
      const lane = branchLanes[i];
      const c = scoreCandidateLane(
        lane,
        racer,
        track,
        allRacers,
        turnDir,
        cornerSharpness,
        sampleLookFn,
        midPointFn,
        null,
        0,
        null,
        0,
        null,
        0,
        boulders,
        ai.blockedLane,
        blockedLaneWeight
      );
      if (c < bestCost) {
        bestCost = c;
        bestLane = lane;
      }
    }
    // Road-corridor leeway on branches: hold current road lane if safely on road & near-optimal
    if (Math.abs(ai.currentLane) <= localBrHalfW * 0.78 && ai.blockedLaneTimer <= 0) {
      const curCost = scoreCandidateLane(
        ai.currentLane,
        racer,
        track,
        allRacers,
        turnDir,
        cornerSharpness,
        sampleLookFn,
        midPointFn,
        null,
        0,
        null,
        0,
        null,
        0,
        boulders,
        ai.blockedLane,
        blockedLaneWeight
      );
      if (curCost < 110 && curCost <= bestCost + LANE_LEEWAY_COST_MARGIN * 0.85) {
        bestLane = ai.currentLane;
      }
    }
  } else {
    // Standard main-spline lookahead (normalized by track.totalLength so 1.5x Blue Square maps
    // have the same world-space lookahead as 1.0x Green Circle maps!)
    const lenScale = 3000 / Math.max(1800, track.totalLength || 3000);
    const driveDir = racer.worldReverse ? -1 : 1;
    const baseLookAheadT = (0.025 + clamp(racer.speed / 5400, 0, 0.025)) * lenScale;
    // Shorten lookahead when decisively changing lanes (pulling off a pit strip to boost for a jump,
    // or snapping onto an available pit strip while missing significant integrity).
    const snappingOffPit = mustAvoidPitForJump && racer.surface === SURFACE_TYPES.PIT_STRIP;
    const snappingOntoPit = inTargetPit && pitNeed > 0.35 && racer.surface !== SURFACE_TYPES.PIT_STRIP;
    const lookAheadT = snappingOffPit
      ? baseLookAheadT * 0.45
      : (snappingOntoPit ? baseLookAheadT * 0.65 : baseLookAheadT);
    const nearSample = track.sampleAtT(guideT + 0.012 * lenScale * driveDir);
    targetSample = track.sampleAtT(guideT + lookAheadT * driveDir);
    const farSample = track.sampleAtT(guideT + baseLookAheadT * 1.85 * driveDir);

    const signedCorner = wrapAngle(farSample.heading - nearSample.heading);
    cornerSharpness = Math.abs(signedCorner);
    turnDir = Math.sign(signedCorner);

    let approachBiasLane = null;
    const localMainHalfW = (nearSample && Number.isFinite(nearSample.halfWidth))
      ? nearSample.halfWidth
      : (track.mapDef.trackHalfWidth || 46);
    const localMainWallOff = (nearSample && Number.isFinite(nearSample.wallOffset))
      ? nearSample.wallOffset
      : (track.mapDef.wallOffset || 76);
    if (approachBranch) {
      approachBiasLane = clamp(approachBranch.entrySide * (localMainHalfW * 0.58), -(localMainWallOff - 8), localMainWallOff - 8);
      if (approachDistT < 0.06) {
        approachEntrySharpness = Math.abs(approachBranch.entryAngleDiff);
      }
    }

    const lookOffsets = [0.010 * lenScale, 0.022 * lenScale, 0.036 * lenScale];
    const sampleLookFn = (idx) => track.sampleAtT(guideT + lookOffsets[idx] * driveDir);
    const midPointFn = () => track.sampleAtT(guideT + 0.018 * lenScale * driveDir);

    if (!racer.startedRace) {
      // Hold assigned staggered grid lane off the line to prevent start-grid collisions
      bestLane = ai.preferredLane;
    } else {
      const pitBiasLane = targetPit ? targetPit.lateral : null;
      const pitBiasWeight = targetPit ? pitNeed * (inTargetPit ? 2.5 : 1.65) : 0;
      const blockedLaneWeight = ai.blockedLaneTimer > 0 ? clamp(ai.blockedLaneTimer / 2.0, 0.25, 1.0) : 0;
      const maxMainLane = Math.max(8, localMainWallOff - 6);
      const mainCandidateLanes = MAIN_LANE_FRACS.map((f) => clamp(f * localMainHalfW, -maxMainLane, maxMainLane));
      const candidateLanes = targetPit
        ? [...mainCandidateLanes, targetPit.lateral]
        : mainCandidateLanes;
      let bestCost = Infinity;
      for (let i = 0; i < candidateLanes.length; i++) {
        const lane = candidateLanes[i];
        const c = scoreCandidateLane(
          lane,
          racer,
          track,
          allRacers,
          turnDir,
          cornerSharpness,
          sampleLookFn,
          midPointFn,
          approachBiasLane,
          pitAvoidPenalty,
          approachingJump,
          pitNeed,
          pitBiasLane,
          pitBiasWeight,
          boulders,
          ai.blockedLane,
          blockedLaneWeight
        );
        if (c < bestCost) {
          bestCost = c;
          bestLane = lane;
        }
      }
      // Road-corridor leeway: bots don't need to micro-snap to one exact line every frame;
      // hold current lane if it stays cleanly on the road and within the leeway cost margin.
      const leewayMargin = (approachBiasLane !== null || (targetPit && pitNeed > 0.20) || mustAvoidPitForJump)
        ? 2.5
        : LANE_LEEWAY_COST_MARGIN;
      if (Math.abs(ai.currentLane) <= localMainHalfW * 0.78 && ai.blockedLaneTimer <= 0) {
        const curCost = scoreCandidateLane(
          ai.currentLane,
          racer,
          track,
          allRacers,
          turnDir,
          cornerSharpness,
          sampleLookFn,
          midPointFn,
          approachBiasLane,
          pitAvoidPenalty,
          approachingJump,
          pitNeed,
          pitBiasLane,
          pitBiasWeight,
          boulders,
          ai.blockedLane,
          blockedLaneWeight
        );
        if (curCost < 110 && curCost <= bestCost + leewayMargin) {
          bestLane = ai.currentLane;
        }
      }
    }
  }

  // -------------------------------------------------------------------------
  // 3. Steering, Stuck-Line Detection, Speed Modulation, Hill Climb & Boost
  // -------------------------------------------------------------------------
  const fx = Math.cos(racer.heading);
  const fy = Math.sin(racer.heading);
  const fwdSpeed = racer.vx * fx + racer.vy * fy;
  const movedDist = Math.hypot(
    racer.x - (ai.lastProgressX ?? racer.x),
    racer.y - (ai.lastProgressY ?? racer.y)
  );
  ai.lastProgressX = racer.x;
  ai.lastProgressY = racer.y;

  const wallAhead = !racer.finished && !racer.airborne && (
    track.getSurfaceAt(racer.x + fx * 10, racer.y + fy * 10) === SURFACE_TYPES.WALL ||
    track.getSurfaceAt(racer.x + fx * 18, racer.y + fy * 18) === SURFACE_TYPES.WALL ||
    track.getSurfaceAt(racer.x + fx * 28, racer.y + fy * 28) === SURFACE_TYPES.WALL
  );
  const bouncingBackward = fwdSpeed < -4;

  // Check if pinned directly behind permanent scenery or an active boulder
  let obstacleAhead = false;
  if (!racer.finished && !racer.airborne && fwdSpeed < 30) {
    const checkX = racer.x + fx * 9;
    const checkY = racer.y + fy * 9;
    const scenery = track && track.collidableScenery;
    if (scenery) {
      for (let i = 0; i < scenery.length; i++) {
        const s = scenery[i];
        if (racer.z > s.groundZ + s.height + 1.5) continue;
        const rSum = 5.5 + s.radius;
        const dx = s.x - checkX;
        const dy = s.y - checkY;
        if (dx * dx + dy * dy < rSum * rSum) {
          obstacleAhead = true;
          break;
        }
      }
    }
    if (!obstacleAhead && track && track.getStructureCollision &&
        track.getStructureCollision(checkX, checkY, racer.z, 5.5)) {
      obstacleAhead = true;
    }
    if (!obstacleAhead && boulders) {
      for (let i = 0; i < boulders.length; i++) {
        const b = boulders[i];
        if (b.hit || b.despawned || racer.z > b.z + b.height + 1.5) continue;
        const rSum = 5.5 + b.radius;
        const dx = b.x - checkX;
        const dy = b.y - checkY;
        if (dx * dx + dy * dy < rSum * rSum) {
          obstacleAhead = true;
          break;
        }
      }
    }
  }

  const aheadSlope = track.getSlopeAlong(racer.x, racer.y, fx, fy, 3.5);
  const hNow = track.getHeightAt(racer.x, racer.y);
  const hStep = track.getHeightAt(racer.x + fx * 3.5, racer.y + fy * 3.5);
  const aheadStepSlope = Math.max(aheadSlope, (hStep - hNow) / 3.5);
  const aiLiftFactor = clamp(spec.liftFactor ?? 0.5, 0, 1);
  const maxClimbNow = Math.max(0.32, 0.30 + clamp(cPush, 0.55, 1.75) * 0.28 + (aiLiftFactor - 0.5) * 0.22);
  const hillStalled = !racer.airborne && aheadStepSlope > maxClimbNow * 0.85 && fwdSpeed < 22;

  if (fwdSpeed < 25 && !racer.finished) {
    ai.stuckTimer += dt;
  } else {
    ai.stuckTimer = Math.max(0, ai.stuckTimer - dt * 2);
  }

  const isStalling = !racer.finished && !racer.airborne && (
    fwdSpeed < 20 ||
    movedDist < 10 * dt ||
    wallAhead && fwdSpeed < 26 ||
    hillStalled
  );
  if (isStalling && ai.recoveryTimer <= 0) {
    ai.stallTimer = (ai.stallTimer || 0) + dt;
    if (ai.activeBranchIdx >= 0) {
      ai.branchStuckTimer = (ai.branchStuckTimer || 0) + dt;
    }
  } else if (!isStalling) {
    ai.stallTimer = Math.max(0, (ai.stallTimer || 0) - dt * 2.5);
    ai.branchStuckTimer = Math.max(0, (ai.branchStuckTimer || 0) - dt * 1.5);
  }

  // Trigger stuck-line recovery when hitting a wall, pinned on an obstacle, or stalled on an unclimbable hill
  if (
    !racer.finished &&
    !racer.airborne &&
    !bouncingBackward &&
    fwdSpeed < 16 &&
    ai.recoveryTimer <= 0 &&
    ai.reverseRunupTimer <= 0 &&
    ((wallAhead && ai.stallTimer > 0.38) ||
      (obstacleAhead && ai.stallTimer > 0.40) ||
      (hillStalled && ai.stallTimer > 0.50) ||
      ai.stallTimer > 0.85 ||
      ai.stuckTimer > 2.4)
  ) {
    ai.blockedLane = ai.currentLane;
    ai.blockedLaneTimer = 2.2;
    ai.recoveryTimer = (hillStalled || ai.stuckTimer > 1.4) ? 2.35 : 0.62;
    // Choose counter-steer direction away from the wall/edge (toward road center or open side)
    const rx = -fy;
    const ry = fx;
    const leftClear = track.getSurfaceAt(racer.x - rx * 14, racer.y - ry * 14) !== SURFACE_TYPES.WALL;
    const rightClear = track.getSurfaceAt(racer.x + rx * 14, racer.y + ry * 14) !== SURFACE_TYPES.WALL;
    if (leftClear && !rightClear) ai.recoverySteer = -0.85;
    else if (rightClear && !leftClear) ai.recoverySteer = 0.85;
    else ai.recoverySteer = ai.currentLane >= 0 ? -0.75 : 0.75;
    ai.stallTimer = 0;

    // If repeatedly stalled on a branch near entry/exit, abort branch guidance back to main track
    if (ai.activeBranchIdx >= 0 && ai.branchStuckTimer > 1.8) {
      const br = branches[ai.activeBranchIdx];
      const bc = br ? track.findClosestBranchPoint(br, racer.x, racer.y, ai.branchHintIdx) : null;
      if (!bc || bc.u < 0.22 || bc.u > 0.78 || ai.branchStuckTimer > 3.2) {
        ai.activeBranchIdx = -1;
        ai.branchHintIdx = -1;
        ai.branchStuckTimer = 0;
      }
    }
  }

  // Smoothly transition toward the chosen optimal lane (faster when pulling off a pit strip to boost for a jump,
  // lining up for an available pit strip when damaged, on branches, or when avoiding a wall/hill)
  let laneRate = ai.stuckTimer > 0.35 || ai.blockedLaneTimer > 0 ? 7.5 : (ai.activeBranchIdx >= 0 ? 6.5 : 5.2);
  if (mustAvoidPitForJump && racer.surface === SURFACE_TYPES.PIT_STRIP) {
    laneRate = 9.5;
  } else if (targetPit && pitNeed > 0.25) {
    laneRate = Math.max(laneRate, 6.5 + pitNeed * 2.8);
  }
  // Outside town, traffic stays locked to its road-side lane (no free pathfinding).
  if (worldTrafficLocked && Number.isFinite(racer.worldLane)) bestLane = racer.worldLane;
  ai.currentLane += (bestLane - ai.currentLane) * Math.min(1, laneRate * dt);

  const tx = targetSample.x + targetSample.nx * ai.currentLane;
  const ty = targetSample.y + targetSample.ny * ai.currentLane;
  const desiredHeading = Math.atan2(ty - racer.y, tx - racer.x);
  const headingErr = wrapAngle(desiredHeading - racer.heading);

  const steer = clamp(headingErr * 2.85, -1, 1);

  // Speed modulation based on corner sharpness, narrow branch width, sharp branch entry, AND surface-effective Handling
  const aiSurf = racer.surface;
  const aiOffroad = aiSurf === SURFACE_TYPES.DIRT || aiSurf === SURFACE_TYPES.DIRT_TRACK || aiSurf === SURFACE_TYPES.ROCKS || aiSurf === SURFACE_TYPES.OFFROAD;
  const aiDirtTrack = aiSurf === SURFACE_TYPES.DIRT_TRACK;
  const aiPaved =
    aiSurf === SURFACE_TYPES.PAVEMENT ||
    aiSurf === SURFACE_TYPES.START_FINISH ||
    aiSurf === SURFACE_TYPES.BOOST ||
    aiSurf === SURFACE_TYPES.PIT_STRIP;
  const aiWetPaved = Boolean(track && track.isRain) && aiPaved;
  const tractionFactor = spec.tractionFactor ?? handlingFactor;
  const effHandlingForCorner = (aiSurf === SURFACE_TYPES.MUD || aiSurf === SURFACE_TYPES.WATER || aiSurf === SURFACE_TYPES.ICE)
    ? clamp(tractionFactor, 0.55, 1.55)
    : (aiDirtTrack
        ? clamp(handlingFactor * 0.75 + tractionFactor * 0.25, 0.45, 1.55)
        : (aiOffroad
            ? clamp(tractionFactor, 0.55, 1.55)
            : (aiWetPaved
                ? clamp(handlingFactor * wetPavementHandlingMult(spec.weightFactor ?? 1.0), 0.50, 1.55)
                : handlingFactor)));
  const effectiveSharpness = Math.max(cornerSharpness, approachEntrySharpness * 0.9);
  const sharpCorner = effectiveSharpness > 0.34;
  const widthScale = activeBranchHalfW !== null ? clamp(activeBranchHalfW / 44, 0.62, 0.92) : 1.0;
  const hairpinScale = effectiveSharpness > 0.95 ? 0.60 : (effectiveSharpness > 0.68 ? 0.76 : 1.0);
  const skillSpeedScale = clamp(ai.skill, 0.86, 1.16);
  const cornerSafeSpeed = 138 * clamp(effHandlingForCorner, (aiWetPaved || aiDirtTrack) ? 0.62 : 0.82, 1.42) * widthScale * hairpinScale * skillSpeedScale;

  // Competitive pacing: keep leaders pushing hard, only lightly ease if >0.55 laps ahead,
  // and ramp up aggression when trailing the player.
  let pace = ai.skill;
  let trailingPlayer = false;
  if (player && !player.finished && !racer.finished) {
    const gap = racer.totalProgress - player.totalProgress;
    if (gap > 0.55) pace *= 0.97;
    else if (gap < -0.10) {
      pace = Math.max(pace, 1.0);
      trailingPlayer = true;
    }
  }

  let throttle = clamp(pace, 0.74, 1.0);
  let brake = 0;

  // Brake when a turn is dangerous. Street cars scrub earlier so they stay off the walls.
  const brakeRole = aiChassisRole(spec);
  const brakeStart = brakeRole === 'street' ? 1.08 : 1.14;
  if (sharpCorner && racer.speed > cornerSafeSpeed * brakeStart) {
    const excess = clamp((racer.speed - cornerSafeSpeed) / 50, 0, 1);
    throttle = 0;
    brake = 0.32 + excess * 0.60;
  } else if (sharpCorner && racer.speed > cornerSafeSpeed) {
    const excess = clamp((racer.speed - cornerSafeSpeed) / Math.max(18, cornerSafeSpeed * 0.16), 0, 1);
    throttle = clamp(0.90 - excess * 0.46, 0.40, 0.90);
    brake = 0;
  } else if (Math.abs(headingErr) > 0.74 && racer.speed > cornerSafeSpeed * 0.88) {
    throttle = 0;
    brake = 0.52;
  }

  if (wallAhead && racer.speed > 36) {
    throttle = 0;
    brake = Math.max(brake, 0.62);
  }
  // Overspeed into a bend or a narrow branch: scrub before the wall, not after the bounce.
  if (racer.speed > cornerSafeSpeed * 1.32 && (sharpCorner || Math.abs(headingErr) > 0.26 || activeBranchHalfW !== null)) {
    throttle = 0;
    brake = Math.max(brake, 0.48);
  }

  // Climbs and jumps stay on throttle only while the car is pointed down the road.
  if (
    Math.abs(headingErr) < 0.42 &&
    (aheadSlope > 0.08 || ai.stuckTimer > 0.2 || (approachingJump && Math.abs(headingErr) < 0.38))
  ) {
    throttle = 1.0;
    brake = 0;
  }

  // Check if a Pit Strip is coming up soon on the main track (allows dumping boost right before healing!)
  let pitAhead = false;
  if (ai.activeBranchIdx < 0 && track.pitStrips && track.pitStrips.length > 0) {
    for (const pit of track.pitStrips) {
      const dPit = forwardDeltaT(guideT, pit.tStart);
      if (dPit > 0.005 && dPit < 0.11) {
        pitAhead = true;
        break;
      }
    }
  }

  // Smart aggressive turbo boost & drift-boosting:
  //  - Never boosts mid-air (boost is a boost to engine power, not mid-air thrust).
  //  - Never boosts while on a Pit Strip (boost is disabled on Pit Strips).
  //  - Always boosts when heading toward a jump if below target launch speed!
  //  - Heavy lifted builds save integrity offroad and spend it boosting on pavement straights!
  //  - Low-lift builds preserve enough integrity to survive rough dirt/rock sections without wrecking!
  //  - Keeps extra integrity buffer when in close traffic so pack bumps don't cause wrecks!
  //  - Burns extra integrity when approaching a Pit Strip, trailing the player, or sprinting to the finish!
  //  - Drift-boosts through corners when off the brake and clear of walls, budgeting combined
  //    boost + drift wear (scaled by Wear Armor, vehicle weight, and cup difficulty/skill).
  ai.boostCooldown -= dt;
  ai.driftBoostCooldown = Math.max(0, (ai.driftBoostCooldown ?? 0) - dt);
  const aiLiftArmor = clamp(spec.liftArmor ?? (aiLiftFactor * 0.78), 0, 0.92);
  const aiWearArmor = clamp(spec.wearArmor ?? 0, 0, 0.70);
  const driftBoostAggro = clamp(ai.driftBoostAggression ?? 0.5, 0.22, 1.0);
  const driveMode = spec.drivetrainMode || racer.drivetrainMode || 'AWD';

  const driftWearRate = computeDriftWearRate(spec.weightFactor ?? 1.0, racer.speed, aiWearArmor);
  const driftIntFloor = clamp(
    Math.round(12 + (1 - aiLiftArmor) * 10 + driftWearRate * 0.15),
    12,
    32
  );
  const canSafelyDrift = !racer.finished && racer.integrity > driftIntFloor;
  const allowAiDrift = driveMode !== 'FWD' || Math.abs(headingErr) > 0.36;
  const rearBrakesBroken = Boolean(spec.rearBrakesBroken);
  const wantsDrift =
    !racer.airborne &&
    !rearBrakesBroken &&
    allowAiDrift &&
    canSafelyDrift &&
    (sharpCorner || Math.abs(headingErr) > 0.22) &&
    Math.abs(headingErr) > 0.12 &&
    racer.speed > 62 &&
    handlingFactor >= 0.42;

  let inTraffic = false;
  for (const other of allRacers) {
    if (other === racer || other.exploded) continue;
    if (Math.hypot(other.x - racer.x, other.y - racer.y) < 22) {
      inTraffic = true;
      break;
    }
  }

  const roleNow = aiChassisRole(spec);
  let boostIntFloor = aiOffroad
    ? Math.round(42 - aiLiftArmor * 14)
    : Math.round(28 - aiLiftArmor * 8);
  if (roleNow === 'heavy') boostIntFloor = Math.max(aiOffroad ? 30 : 14, boostIntFloor - 8);
  if (roleNow === 'street' && aiOffroad) boostIntFloor += 6;

  if (inTraffic && roleNow !== 'heavy') boostIntFloor += 6;
  if (trailingPlayer) boostIntFloor = Math.max(14, boostIntFloor - 8);
  if (pitAhead && !inTraffic) {
    boostIntFloor = Math.min(boostIntFloor, Math.round(28 - aiLiftArmor * 10));
  }
  if (onFinalLapSprint) {
    const sprintFloor = aiOffroad
      ? Math.round(22 - aiLiftArmor * 8)
      : Math.round(16 - aiLiftArmor * 6);
    boostIntFloor = Math.min(boostIntFloor, sprintFloor);
  }

  const manualBoostWearRate = MANUAL_BOOST_WEAR_RATE * (1.0 - aiWearArmor);
  const combinedDriftBoostWear = manualBoostWearRate + driftWearRate;
  // Keep a margin above straight-boost floor so bots preserve integrity for higher-efficiency
  // 3.0x straightaway boosts, while spending surplus integrity (or pre-pit / final-lap reserves)
  // on 1.65x corner drift-boosts.
  const straightReserveMargin = (pitAhead || onFinalLapSprint) ? 4 : 10;
  let driftBoostIntFloor =
    boostIntFloor +
    straightReserveMargin +
    Math.round(combinedDriftBoostWear * 0.24) +
    Math.round((1.0 - driftBoostAggro) * 14);
  if (approachingJump && needsJumpBoost) {
    // Keep a little integrity for an upcoming jump ramp
    driftBoostIntFloor = Math.max(driftBoostIntFloor, 36);
  }
  driftBoostIntFloor = clamp(
    Math.max(driftIntFloor + 4, driftBoostIntFloor),
    Math.max(LOW_INTEGRITY_ACTION_FLOOR + 6, 16),
    52
  );

  const canBoostNow = !racer.airborne && racer.surface !== SURFACE_TYPES.PIT_STRIP && !racer.finished && racer.integrity > 45;
  let boost = false;
  if (canBoostNow) {
    if (
      approachingJump &&
      needsJumpBoost &&
      readyToBoostForJump &&
      racer.speed < approachingJump.targetLaunchSpeed * 1.05 &&
      Math.abs(headingErr) < 0.36 &&
      racer.integrity > LOW_INTEGRITY_ACTION_FLOOR + 2
    ) {
      boost = true;
    } else if (ai.stuckTimer > 0.45 && racer.integrity > 28 && Math.abs(headingErr) < 0.35) {
      boost = true;
    } else if (
      aheadSlope > 0.14 &&
      push < 0.95 &&
      Math.abs(headingErr) < 0.30 &&
      racer.integrity > 28 &&
      (!aiOffroad || aiLiftFactor >= 0.22 || roleNow === 'heavy')
    ) {
      boost = true;
    } else if (
      wantsDrift &&
      driveMode !== 'FWD' &&
      brake <= 0 &&
      !wallAhead &&
      ai.driftBoostCooldown <= 0 &&
      !(inTargetPit && pitNeed > 0.30) &&
      Math.abs(headingErr) < 0.42 &&
      racer.speed < (spec.topSpeed || 160) * 1.07 &&
      racer.speed <= cornerSafeSpeed * (0.98 + driftBoostAggro * 0.08) &&
      effectiveSharpness < 0.42 &&
      racer.integrity > driftBoostIntFloor &&
      (!aiOffroad || aiLiftArmor >= 0.18 || roleNow === 'heavy')
    ) {
      boost = true;
      throttle = 1.0;
      if (racer.integrity < driftBoostIntFloor + 10) {
        const wearCool = clamp(combinedDriftBoostWear / 24, 0.65, 2.2);
        const aggroCool = 1.35 - driftBoostAggro * 0.70;
        ai.driftBoostCooldown = (0.55 + nextAiRand(ai) * 0.65) * wearCool * aggroCool;
      }
    } else if (
      ai.boostCooldown <= 0 &&
      !sharpCorner &&
      racer.speed <= cornerSafeSpeed * 1.18 &&
      !(inTargetPit && pitNeed > 0.30) &&
      Math.abs(headingErr) < 0.24 &&
      racer.integrity > boostIntFloor &&
      (!aiOffroad || aiLiftArmor >= 0.18 || roleNow === 'heavy')
    ) {
      boost = true;
      if (racer.integrity < boostIntFloor + 8) {
        ai.boostCooldown = (aiLiftArmor > 0.60 && !aiOffroad)
          ? (0.9 + nextAiRand(ai) * 0.9)
          : (2.0 + nextAiRand(ai) * 1.5);
      }
    }
  }

  // 3-point turn / wall-escape / stuck-line reverse recovery
  let reverse = false;
  let finalSteer = steer;
  if (!racer.finished && !racer.airborne) {
    if (bouncingBackward) {
      // A wall bounce is not a reverse. Drive forward and steer back onto the road.
      throttle = 1.0;
      brake = 0;
      reverse = false;
      boost = false;
      finalSteer = clamp(headingErr * 2.4, -1, 1);
      ai.recoveryTimer = 0;
      ai.reverseRunupTimer = 0;
    } else if (ai.reverseRunupTimer > 0) {
      throttle = 0;
      brake = 1.0;
      reverse = true;
      boost = false;
      finalSteer = -clamp(headingErr * 1.5, -0.6, 0.6);
    } else if (ai.recoveryTimer > 0) {
      throttle = 0;
      brake = 1.0;
      reverse = true;
      boost = false;
      // Counter-steer while reversing so the nose pivots toward the open road/flatter line
      finalSteer = -(ai.recoverySteer || Math.sign(headingErr || 1) * 0.75);
    } else if (ai.goAroundSplineIdx >= 0 && ((Math.abs(headingErr) > 0.65 && wallAhead) || (Math.abs(headingErr) > 1.35 && fwdSpeed < 20))) {
      throttle = 0;
      brake = 1.0;
      reverse = true;
      boost = false;
      finalSteer = -Math.sign(headingErr || 1);
    }
  }

  if (racer.finished) {
    throttle = 0.5;
    boost = false;
  }

  // AI with Selectable 4WD engages 4WD on loose/offroad surfaces or steep climbs,
  // and disengages to 2WD (RWD) on flat/downhill pavement for sharper cornering & drifting.
  let toggle4wd = false;
  if ((driveMode === 'SELECT_4WD' || driveMode === 'SELECT_4LOW' || spec.selectableLockers) && !racer.finished) {
    const looseOrSteep =
      racer.surface === SURFACE_TYPES.DIRT ||
      racer.surface === SURFACE_TYPES.ROCKS ||
      racer.surface === SURFACE_TYPES.MUD ||
      racer.surface === SURFACE_TYPES.WATER ||
      racer.surface === SURFACE_TYPES.OFFROAD ||
      racer.surface === SURFACE_TYPES.GRASS ||
      (racer.prevFwdSlope || 0) > 0.10;
    toggle4wd = looseOrSteep !== Boolean(racer.fourWdEngaged);
  }

  return {
    throttle,
    brake,
    reverse,
    steer: finalSteer,
    lean: Math.abs(headingErr) > 0.25 ? Math.sign(headingErr) * 0.35 : 0,
    drift: !reverse && wantsDrift,
    boost,
    toggle4wd,
  };
}
