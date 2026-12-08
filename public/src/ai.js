// Stat-aware AI rallycross drivers:
// 1. Route planning: at track forks (rocky dirt shortcuts & smooth asphalt bypasses),
//    evaluates both the branch and the main route using each car's actual build stats
//    (Lift, Torque, Power, Handling, Armor, Weight) and current Integrity to pick the
//    best route for its build.
// 2. Lane optimization: evaluates candidate lateral lanes ahead using track-surface.png
//    and track-height.png to avoid unclimbable hills, rapid-incline damage, rocks,
//    grass, and walls while hugging optimal corners and pit strips.

import { SURFACE_PHYSICS, GEAR_RATIOS, getVehicleHeight } from './config.js';
import { SURFACE_TYPES } from './track-data.js';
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
const TERRAIN_AFFINITY_WEIGHT_SEC = 10.0;

/**
 * Compute a vehicle build's preferred terrain mix in [0, 1] from Handling vs Lift:
 *   0.0 = 100% Pavement (high handling, low lift — Cars & Compacts)
 *   0.5 = 50/50 balanced (matches the Main Spline)
 *   1.0 = 100% Rocky (high lift, low handling — SUVs & Trucks)
 */
export function computeBuildTerrainPref(spec) {
  const handlingFactor = clamp(spec?.handlingFactor ?? 1.0, 0.70, 1.40);
  const liftFactor = clamp(spec?.liftFactor ?? 0.5, 0, 1);
  const handlingNorm = clamp((handlingFactor - 0.78) / 0.52, 0, 1);
  return clamp(0.5 + (liftFactor - handlingNorm) * 0.55, 0, 1);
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
  const diffBoost = 1 + Math.max(0, difficulty - 1.0) * 0.45;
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
    activeBranchIdx: -1,
    branchHintIdx: -1,
    approachingBranchIdx: -1,
    branchDecisions: {},
    goAroundSplineIdx: -1,
    reverseRunupTimer: 0,
    rngState: seed != null ? (((seed >>> 0) ^ Math.imul(slotIndex + 1, 0x9e3779b1)) >>> 0) : null,
  };
}

/**
 * Estimate effective traversal cost (seconds + integrity/wear risk) along a sampled
 * path (either a branch spline or the corresponding main-track segment) for this
 * racer's exact build stats and current integrity.
 */
function evaluateRouteOption(samples, totalDist, halfWidth, racer, track, entryPenaltySec = 0) {
  const spec = racer.spec;
  const liftFactor = clamp(spec.liftFactor ?? 0.5, 0, 1);
  const handlingFactor = spec.handlingFactor ?? 1.0;
  const push = cruisePush(spec);
  const cPush = climbPush(spec);
  const grooveNeed = grooveNeedFor(liftFactor);
  const liftClearance = (liftFactor - 0.5) * 0.24;
  const maxClimbSlope = Math.max(0.18, 0.20 + clamp(cPush, 0.50, 1.65) * 0.28 + liftClearance);

  const liftMitigation = 1.0 - clamp(spec.liftArmor ?? (liftFactor * 0.78), 0, 0.92);
  const impactMitigation = 1.0 - clamp(spec.impactArmor ?? 0, 0, 0.70);
  const baseCruiseSpeed = Math.max(40, (spec.topSpeed || 120) * 0.88);

  const count = samples.length;
  if (count < 2) return { cost: Infinity, time: Infinity, wear: 0 };

  const segDist = totalDist / (count - 1);
  const defaultHalfWidth = halfWidth || 44;

  let totalTime = entryPenaltySec;
  let totalWear = 0;
  let totalHeal = 0;
  let stallRisk = 0;
  let prevSlope = 0;
  const missingInt = clamp(100 - racer.integrity, 0, 100);
  const routePitNeed = Math.pow(missingInt / 100, 1.25);

  for (let i = 0; i < count; i++) {
    const pt = samples[i];
    const prevPt = samples[Math.max(0, i - 1)];
    const nextPt = samples[Math.min(count - 1, i + 1)];
    const turnAngle = Math.abs(wrapAngle(nextPt.heading - prevPt.heading));
    const localHalfW = (pt && Number.isFinite(pt.halfWidth)) ? pt.halfWidth : defaultHalfWidth;
    const probeSpan = Math.min(localHalfW * 0.55, 22);
    const probeOffsets = [-probeSpan, 0, probeSpan];

    // Pick the best drivable lateral probe at this station (simulating lane weaving)
    let bestProbeScore = Infinity;
    let bestSegTime = segDist / baseCruiseSpeed;
    let bestSegWear = 0;
    let bestSegHeal = 0;
    let bestSlope = 0;
    let bestStall = 0;

    for (let p = 0; p < probeOffsets.length; p++) {
      const lat = probeOffsets[p];
      const wx = pt.x + pt.nx * lat;
      const wy = pt.y + pt.ny * lat;
      const surf = track.getSurfaceAt(wx, wy);

      if (surf === SURFACE_TYPES.WALL || surf === SURFACE_TYPES.OUT_OF_BOUNDS) {
        continue;
      }

      const surfCfg = SURFACE_PHYSICS[surf] || SURFACE_PHYSICS.OFFROAD;
      const isOffroad =
        surf === SURFACE_TYPES.DIRT ||
        surf === SURFACE_TYPES.ROCKS ||
        surf === SURFACE_TYPES.OFFROAD;
      const isWater = surf === SURFACE_TYPES.WATER;
      const isMud = surf === SURFACE_TYPES.MUD || isWater;
      const carHeight = getVehicleHeight(spec);
      const waterDepth = isWater && track.getWaterDepthAt ? track.getWaterDepthAt(wx, wy) : 0;
      const hasSnorkel = Boolean(racer.hasSnorkel || (spec && spec.hasSnorkel));
      if (isWater && !hasSnorkel && waterDepth >= carHeight * 0.5) {
        continue;
      }

      const fwdSlope = track.getSlopeAlong(wx, wy, pt.tx, pt.ty, 3.5);
      const hHere = track.getHeightAt(wx, wy);
      const hAhead = track.getHeightAt(wx + pt.tx * 3.5, wy + pt.ty * 3.5);
      const stepSlope = (hAhead - hHere) / 3.5;
      const worstSlope = Math.max(fwdSlope, stepSlope);
      const latSlopeAbs = Math.abs(track.getSlopeAlong(wx, wy, pt.nx, pt.ny, 3.0));
      const pitchChange = Math.max(0, Math.abs(fwdSlope - prevSlope) - 0.04);
      const roughness = isOffroad
        ? terrainRoughness(latSlopeAbs, Math.abs(fwdSlope), pitchChange)
        : 0;

      // Estimate surface speed & lift damage matching physics.js.
      // Smooth dirt uses the groove blend; rocks and shoulders stay lift-gated.
      let surfSpeedMult = surfCfg.speedMult;
      if (isWater && waterDepth > 0) {
        surfSpeedMult *= computeWaterSpeedScale(waterDepth / carHeight);
      }
      let estLiftDamageRate = 0;
      if (isOffroad) {
        const surfLiftMult = (surf === SURFACE_TYPES.ROCKS || surf === SURFACE_TYPES.OFFROAD) ? 2.0 : 1.0;
        const liftCurve = Math.pow(liftFactor, 2.3);
        let pitchFactor = 0.55 + Math.abs(fwdSlope) * 3.0 + pitchChange * 1.8;
        if (surf === SURFACE_TYPES.DIRT) {
          const dirt = dirtResistance(liftFactor, roughness, push);
          surfSpeedMult = dirt.speedMult;
          pitchFactor = dirt.wearPitch;
        } else if (surf === SURFACE_TYPES.ROCKS) {
          surfSpeedMult = 0.38 + 0.74 * liftCurve;
        } else {
          surfSpeedMult = 0.40 + 0.70 * liftCurve;
        }
        const cruiseNorm = clamp((baseCruiseSpeed * surfSpeedMult) / 172, 0.2, 1.4);
        estLiftDamageRate = 6.8 * surfLiftMult * Math.pow(cruiseNorm, 1.85) * pitchFactor * liftMitigation;
      }

      let slopeSpeedMult = 1.0;
      let probeStall = 0;
      if (worstSlope > maxClimbSlope * 0.85) {
        const over = worstSlope - maxClimbSlope * 0.85;
        slopeSpeedMult = clamp(0.45 - over * 1.5, 0.18, 0.45);
        probeStall = 1.2 + over * 6.0;
      } else if (worstSlope > 0.03) {
        slopeSpeedMult = 1 / (1 + worstSlope * (1.85 / clamp(push, 0.55, 1.65)));
      } else if (worstSlope < -0.03) {
        slopeSpeedMult = 1 + Math.min(0.14, -worstSlope * 0.55);
      }

      // Cornering speed penalty using surface-blended effective handling
      const hBonus = handlingFactor - 1.0;
      const lBonus = (liftFactor - 0.5) * 0.9;
      const isPaved =
        surf === SURFACE_TYPES.PAVEMENT ||
        surf === SURFACE_TYPES.START_FINISH ||
        surf === SURFACE_TYPES.BOOST ||
        surf === SURFACE_TYPES.PIT_STRIP;
      const effHnd = isMud
        ? clamp(1.0 + lBonus, 0.45, 1.65)
        : (surf === SURFACE_TYPES.DIRT_TRACK
            ? clamp(handlingFactor * 0.5, 0.35, 1.65)
            : (isOffroad
                ? clamp(1.0 + hBonus * 0.5 + lBonus * 0.5, 0.45, 1.65)
                : (track.isRain && isPaved
                    ? clamp(handlingFactor * wetPavementHandlingMult(spec.weightFactor ?? 1.0), 0.45, 1.65)
                    : handlingFactor)));
      const cornerFactor = 1 / (1 + turnAngle * (0.55 / clamp(effHnd, 0.45, 1.5)));
      const effSpeed = Math.max(18, baseCruiseSpeed * surfSpeedMult * slopeSpeedMult * cornerFactor);
      const segTime = segDist / effSpeed;

      let segWear = 0;
      let segHeal = 0;
      if (isOffroad) {
        segWear += estLiftDamageRate * segTime;
      } else if (surf === SURFACE_TYPES.PIT_STRIP && missingInt > 5) {
        segHeal = Math.min(missingInt, 42 * segTime);
      }

      // High-lift rigs prefer the straighter probe. Low-lift cars take the fast groove probe.
      const straightBias = Math.abs(lat) * (1 - grooveNeed) * 0.003;
      const healCredit = segHeal * (0.04 + routePitNeed * 0.14);
      const probeScore = segTime + segWear * 0.14 - healCredit + probeStall + straightBias;
      if (probeScore < bestProbeScore) {
        bestProbeScore = probeScore;
        bestSegTime = segTime;
        bestSegWear = segWear;
        bestSegHeal = segHeal;
        bestSlope = fwdSlope;
        bestStall = probeStall;
      }
    }

    if (!Number.isFinite(bestProbeScore)) {
      totalTime += segDist / 25;
      totalWear += 12;
    } else {
      totalTime += bestSegTime;
      totalWear += bestSegWear;
      totalHeal += bestSegHeal;
      stallRisk += bestStall;
      prevSlope = bestSlope;
    }
  }

  // Convert expected integrity wear, pit healing & survival risk into equivalent seconds.
  // Low-lift / fragile builds strongly value preserving integrity (enables boosting
  // and avoids wrecking or forced pit stops); high-lift crawlers shrug off rough wear.
  const effectiveHeal = Math.min(missingInt, totalHeal);
  const netWear = Math.max(0, totalWear - effectiveHeal);
  const integrityMargin = racer.integrity - totalWear + effectiveHeal;
  let wearPenaltySec = 0;
  if (integrityMargin < 18) {
    // Route risks wrecking this vehicle -> massive avoidance penalty
    wearPenaltySec = 30 + (18 - integrityMargin) * 1.4;
  } else {
    const lowIntegrityMult = racer.integrity < 55 ? 1.85 : (racer.integrity < 75 ? 1.25 : 1.0);
    const lowLiftSensitivity = 0.08 + (1 - liftFactor) * 0.36;
    wearPenaltySec = netWear * lowLiftSensitivity * lowIntegrityMult;
  }
  // Reward routes that pass through an available pit strip proportionally to missing integrity
  const pitRouteBonusSec = effectiveHeal * routePitNeed * 0.12;

  return {
    cost: totalTime + wearPenaltySec - pitRouteBonusSec + stallRisk,
    time: totalTime,
    wear: netWear,
  };
}

/**
 * Decide whether this AI build should take `branch` or stay on the main track.
 * Main spline is always 50/50 (0.50); each branch has a continuous terrainMix in [0, 1]
 * (0 = 100% Pavement, 1 = 100% Rocky). Vehicles favor routes closer to their Handling-vs-Lift
 * build affinity, blended with actual route geometry (length, slopes, pit strips, integrity).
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

  const handlingFactor = clamp(racer.spec.handlingFactor ?? 1.0, 0.55, 1.5);
  const entryTurnPenalty = Math.abs(branch.entryAngleDiff) * 0.42 / handlingFactor;
  const mainHalfW = track.mapDef.trackHalfWidth || 44;

  const branchEval = evaluateRouteOption(branchSamples, branch.length, branch.halfWidth, racer, track, entryTurnPenalty);
  const mainEval = evaluateRouteOption(mainSamples, branch.mainSegLength, mainHalfW, racer, track, 0);

  const buildPref = computeBuildTerrainPref(racer.spec);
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
    mainMixSum += (mainHasCustomMix && mp && Number.isFinite(mp.terrainMix)) ? mp.terrainMix : MAIN_SPLINE_TERRAIN_MIX;
  }
  const branchMix = clamp(branchMixSum / SAMPLES, 0, 1);
  const mainMix = clamp(mainMixSum / SAMPLES, 0, 1);
  const branchDist = Math.abs(buildPref - branchMix);
  const mainDist = Math.abs(buildPref - mainMix);
  const affinitySec = (branchDist - mainDist) * TERRAIN_AFFINITY_WEIGHT_SEC;

  const branchCost = branchEval.cost + affinitySec;
  const mainCost = mainEval.cost;
  const deltaSec = mainCost - branchCost;
  return {
    take: branchCost < mainCost,
    deltaSec,
    branchCost,
    mainCost,
    branchMix,
    mainMix,
    buildPref,
  };
}

export function shouldTakeBranch(racer, track, branch) {
  return evaluateBranchDesirability(racer, track, branch).take;
}

/**
 * Score a candidate lateral lane along the active guide path (main spline or branch)
 * based on this AI car's specific stats:
 *  - cruise push (geared power + flat torque, over weight): climb slope & uphill speed loss
 *  - liftFactor & damageResistance: offroad/rock wear, mound roughness, and landing risk
 *  - handlingFactor: corner apex preference & grass slip penalty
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
  pitBiasWeight = 0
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
  cost += Math.abs(lane - racer.ai.currentLane) * 0.12;

  // When lining up to enter a chosen branch, pull smoothly toward the branch entrance side
  if (approachBiasLane !== null) {
    cost += Math.abs(lane - approachBiasLane) * 0.95;
  }

  // When an available pit strip is ahead (or we are alongside it), pull toward its center
  // proportionally to how much integrity is missing.
  if (pitBiasLane !== null && pitBiasWeight > 0) {
    cost += Math.abs(lane - pitBiasLane) * pitBiasWeight;
  }

  // Sample 3 lookahead distances along this lane
  let prevSlope = racer.prevFwdSlope || 0;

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
      const hasSnorkel = Boolean(racer.hasSnorkel || (spec && spec.hasSnorkel));
      if (!hasSnorkel && waterDepth >= carHeight * 0.5) {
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
  for (const other of allRacers) {
    if (other === racer || other.exploded) continue;
    const dNear = Math.hypot(other.x - nx0, other.y - ny0);
    if (dNear < 16) {
      cost += (16 - dNear) * 3.4;
    }
    const dMid = Math.hypot(other.x - mx, other.y - my);
    if (dMid < 15) {
      cost += (15 - dMid) * 2.4;
    }
  }

  return cost;
}

export function computeAIInput(racer, track, allRacers, player, dt, totalLapsOverride = null) {
  if (!racer.ai) initAIProfile(racer, racer.index);
  const ai = racer.ai;
  const spec = racer.spec;
  const push = cruisePush(spec);
  const handlingFactor = spec.handlingFactor ?? 1.0;
  const branches = track.branches || [];
  const jumps = track.jumps || [];

  // -------------------------------------------------------------------------
  // 0. Jump Missed / Go-Around Recovery & Approaching-Jump Detection
  // -------------------------------------------------------------------------
  if (ai.reverseRunupTimer > 0) {
    ai.reverseRunupTimer = Math.max(0, ai.reverseRunupTimer - dt);
  }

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
  } else if (!racer.airborne && !racer.finished && jumps.length > 0) {
    // Detect if this bot missed a jump (landed short inside the gap below clearance height,
    // or is grounded right in front of a barrier wall blocking the jump spline).
    for (let i = 0; i < jumps.length; i++) {
      const jp = jumps[i];
      const gapSpanT = Math.max(0.004, forwardDeltaT(jp.lipT, jp.landT));
      const dFromLip = forwardDeltaT(jp.lipT, racer.trackT);
      const inGap = dFromLip >= -0.003 && dFromLip <= gapSpanT + 0.004;
      const belowClearance = racer.z < jp.clearZ - 1.0;

      if (inGap && belowClearance) {
        if (jp.underpassIdx >= 0) {
          const gc = track.findClosestSpline(racer.x, racer.y, jp.underpassIdx);
          ai.goAroundSplineIdx = gc.index;
          ai.activeBranchIdx = -1;
          ai.branchHintIdx = -1;
          guideT = gc.t;
        } else if (ai.reverseRunupTimer <= 0) {
          ai.reverseRunupTimer = 1.4;
        }
        break;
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
    : (onFinalLapSprint && racer.integrity > 35 ? rawPitNeed * 0.35 : rawPitNeed);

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
  // 1. Branch Route Planning & State Transitions
  // -------------------------------------------------------------------------
  let approachBranch = null;
  let approachDistT = Infinity;

  if (ai.activeBranchIdx >= 0) {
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
      }
    }
  }

  if (ai.activeBranchIdx < 0 && branches.length > 0 && !racer.finished) {
    for (let i = 0; i < branches.length; i++) {
      const br = branches[i];
      const dT = forwardDeltaT(racer.trackT, br.entryT);
      // Decision window: approaching within 0.085 ahead down to 0.025 past entry
      if (dT > -0.025 && dT < 0.085) {
        const decisionKey = `${racer.lap}:${i}`;
        if (!(decisionKey in ai.branchDecisions)) {
          ai.branchDecisions[decisionKey] = shouldTakeBranch(racer, track, br);
        }
        if (ai.branchDecisions[decisionKey]) {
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
        null
      );
      if (c < bestCost) {
        bestCost = c;
        bestLane = lane;
      }
    }
  } else {
    // Standard main-spline lookahead (normalized by track.totalLength so 1.5x Blue Square maps
    // have the same world-space lookahead as 1.0x Green Circle maps!)
    const lenScale = 3000 / Math.max(1800, track.totalLength || 3000);
    const baseLookAheadT = (0.025 + clamp(racer.speed / 5400, 0, 0.025)) * lenScale;
    // Shorten lookahead when decisively changing lanes (pulling off a pit strip to boost for a jump,
    // or snapping onto an available pit strip while missing significant integrity).
    const snappingOffPit = mustAvoidPitForJump && racer.surface === SURFACE_TYPES.PIT_STRIP;
    const snappingOntoPit = inTargetPit && pitNeed > 0.35 && racer.surface !== SURFACE_TYPES.PIT_STRIP;
    const lookAheadT = snappingOffPit
      ? baseLookAheadT * 0.45
      : (snappingOntoPit ? baseLookAheadT * 0.65 : baseLookAheadT);
    const nearSample = track.sampleAtT(guideT + 0.012 * lenScale);
    targetSample = track.sampleAtT(guideT + lookAheadT);
    const farSample = track.sampleAtT(guideT + baseLookAheadT * 1.85);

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
    const sampleLookFn = (idx) => track.sampleAtT(guideT + lookOffsets[idx]);
    const midPointFn = () => track.sampleAtT(guideT + 0.018 * lenScale);

    if (!racer.startedRace) {
      // Hold assigned staggered grid lane off the line to prevent start-grid collisions
      bestLane = ai.preferredLane;
    } else {
      const pitBiasLane = targetPit ? targetPit.lateral : null;
      const pitBiasWeight = targetPit ? pitNeed * (inTargetPit ? 2.5 : 1.65) : 0;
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
          pitBiasWeight
        );
        if (c < bestCost) {
          bestCost = c;
          bestLane = lane;
        }
      }
    }
  }

  // -------------------------------------------------------------------------
  // 3. Steering, Speed Modulation, Hill Climb & Smart Boost
  // -------------------------------------------------------------------------
  const fx = Math.cos(racer.heading);
  const fy = Math.sin(racer.heading);
  const fwdSpeed = racer.vx * fx + racer.vy * fy;
  if (fwdSpeed < 25 && !racer.finished) {
    ai.stuckTimer += dt;
  } else {
    ai.stuckTimer = Math.max(0, ai.stuckTimer - dt * 2);
  }

  // Smoothly transition toward the chosen optimal lane (faster when pulling off a pit strip to boost for a jump,
  // lining up for an available pit strip when damaged, on branches, or when avoiding a wall/hill)
  let laneRate = ai.stuckTimer > 0.35 ? 7.2 : (ai.activeBranchIdx >= 0 ? 6.5 : 5.2);
  if (mustAvoidPitForJump && racer.surface === SURFACE_TYPES.PIT_STRIP) {
    laneRate = 9.5;
  } else if (targetPit && pitNeed > 0.25) {
    laneRate = Math.max(laneRate, 6.5 + pitNeed * 2.8);
  }
  ai.currentLane += (bestLane - ai.currentLane) * Math.min(1, laneRate * dt);

  const tx = targetSample.x + targetSample.nx * ai.currentLane;
  const ty = targetSample.y + targetSample.ny * ai.currentLane;
  const desiredHeading = Math.atan2(ty - racer.y, tx - racer.x);
  const headingErr = wrapAngle(desiredHeading - racer.heading);

  const steer = clamp(headingErr * 2.85, -1, 1);

  // Speed modulation based on corner sharpness, narrow branch width, sharp branch entry, AND surface-effective Handling
  const aiLiftFactor = clamp(spec.liftFactor ?? 0.5, 0, 1);
  const aiHBonus = handlingFactor - 1.0;
  const aiLBonus = (aiLiftFactor - 0.5) * 1.05;
  const aiSurf = racer.surface;
  const aiOffroad = aiSurf === SURFACE_TYPES.DIRT || aiSurf === SURFACE_TYPES.ROCKS || aiSurf === SURFACE_TYPES.OFFROAD;
  const aiDirtTrack = aiSurf === SURFACE_TYPES.DIRT_TRACK;
  const aiPaved =
    aiSurf === SURFACE_TYPES.PAVEMENT ||
    aiSurf === SURFACE_TYPES.START_FINISH ||
    aiSurf === SURFACE_TYPES.BOOST ||
    aiSurf === SURFACE_TYPES.PIT_STRIP;
  const aiWetPaved = Boolean(track && track.isRain) && aiPaved;
  const effHandlingForCorner = (aiSurf === SURFACE_TYPES.MUD || aiSurf === SURFACE_TYPES.WATER)
    ? clamp(1.0 + aiLBonus, 0.55, 1.55)
    : (aiDirtTrack
        ? clamp(handlingFactor * 0.5, 0.45, 1.55)
        : (aiOffroad
            ? clamp(1.0 + aiHBonus * 0.5 + aiLBonus * 0.75, 0.55, 1.55)
            : (aiWetPaved
                ? clamp(handlingFactor * wetPavementHandlingMult(spec.weightFactor ?? 1.0), 0.50, 1.55)
                : handlingFactor)));
  const effectiveSharpness = Math.max(cornerSharpness, approachEntrySharpness * 0.9);
  const sharpCorner = effectiveSharpness > 0.34;
  const widthScale = activeBranchHalfW !== null ? clamp(activeBranchHalfW / 38, 0.68, 0.95) : 1.0;
  const hairpinScale = effectiveSharpness > 0.95 ? 0.60 : (effectiveSharpness > 0.68 ? 0.76 : 1.0);
  const skillSpeedScale = clamp(ai.skill, 0.95, 1.08);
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

  let throttle = clamp(pace, 0.88, 1.0);
  let brake = 0;

  if (sharpCorner && racer.speed > cornerSafeSpeed * 1.07) {
    // True braking zone for high-speed entry into tight corners (physics ignores brake if throttle > 0)
    const excess = clamp((racer.speed - cornerSafeSpeed) / 48, 0, 1);
    throttle = 0;
    brake = 0.34 + excess * 0.64;
  } else if (sharpCorner && racer.speed > cornerSafeSpeed) {
    // Feather throttle slightly while carving/drifting through the apex
    const excess = clamp((racer.speed - cornerSafeSpeed) / Math.max(18, cornerSafeSpeed * 0.14), 0, 1);
    throttle = clamp(0.88 - excess * 0.50, 0.36, 0.88);
    brake = 0;
  } else if (Math.abs(headingErr) > 0.72 && racer.speed > cornerSafeSpeed * 0.85) {
    throttle = 0;
    brake = 0.55;
  }

  // If facing a steep climb, approaching a jump, or recovering from rollback, stay on full throttle!
  const aheadSlope = track.getSlopeAlong(racer.x, racer.y, fx, fy, 3.5);
  if (aheadSlope > 0.08 || ai.stuckTimer > 0.2 || (approachingJump && Math.abs(headingErr) < 0.38)) {
    throttle = 1.0;
    brake = 0;
  }

  // Check if a Pit Strip is coming up soon on the main track (allows dumping boost right before healing!)
  let pitAhead = false;
  if (ai.activeBranchIdx < 0 && track.mapDef && track.mapDef.pitStrips) {
    for (const pit of track.mapDef.pitStrips) {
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

  const wallAhead = !racer.finished && !racer.airborne && (
    track.getSurfaceAt(racer.x + fx * 9, racer.y + fy * 9) === SURFACE_TYPES.WALL ||
    track.getSurfaceAt(racer.x + fx * 16, racer.y + fy * 16) === SURFACE_TYPES.WALL
  );

  const driftWearRate = computeDriftWearRate(spec.weightFactor ?? 1.0, racer.speed, aiWearArmor);
  const driftIntFloor = clamp(
    Math.round(24 + (1 - aiLiftArmor) * 26 + driftWearRate * 0.35),
    28,
    72
  );
  const canSafelyDrift = !racer.finished && racer.integrity > driftIntFloor;
  const allowAiDrift = driveMode !== 'FWD' || Math.abs(headingErr) > 0.42;
  const rearBrakesBroken = Boolean(spec.rearBrakesBroken);
  const wantsDrift =
    !racer.airborne &&
    !rearBrakesBroken &&
    allowAiDrift &&
    canSafelyDrift &&
    sharpCorner &&
    Math.abs(headingErr) > 0.18 &&
    racer.speed > 78 &&
    handlingFactor >= 0.50;

  let inTraffic = false;
  for (const other of allRacers) {
    if (other === racer || other.exploded) continue;
    if (Math.hypot(other.x - racer.x, other.y - racer.y) < 22) {
      inTraffic = true;
      break;
    }
  }

  let boostIntFloor = aiOffroad
    ? Math.round(74 - aiLiftArmor * 30)   // ~74% for street car, ~59% for rally, ~46% for lifted truck offroad
    : Math.round(62 - aiLiftArmor * 28);  // ~62% for street car, ~49% for rally, ~36% for lifted truck on pavement

  if (inTraffic) boostIntFloor += 12;
  if (trailingPlayer) boostIntFloor = Math.max(32, boostIntFloor - 6);
  if (pitAhead && !inTraffic && (!aiOffroad || aiLiftArmor >= 0.55)) {
    boostIntFloor = Math.min(boostIntFloor, Math.round(46 - aiLiftArmor * 16));
  }
  if (onFinalLapSprint) {
    const sprintFloor = aiOffroad
      ? Math.round(48 - aiLiftArmor * 18)
      : Math.round(34 - aiLiftArmor * 14);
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
    // Preserve integrity for an upcoming jump ramp instead of spending it mid-corner
    driftBoostIntFloor = Math.max(driftBoostIntFloor, 72);
  }
  driftBoostIntFloor = clamp(
    Math.max(driftIntFloor + 10, driftBoostIntFloor),
    Math.max(LOW_INTEGRITY_ACTION_FLOOR + 20, 34),
    88
  );

  const canBoostNow = !racer.airborne && racer.surface !== SURFACE_TYPES.PIT_STRIP && !racer.finished;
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
      racer.integrity > 56 &&
      (!aiOffroad || aiLiftFactor >= 0.30)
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
      racer.integrity > driftBoostIntFloor &&
      (!aiOffroad || aiLiftArmor >= 0.35)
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
      !(inTargetPit && pitNeed > 0.30) &&
      Math.abs(headingErr) < 0.24 &&
      racer.integrity > boostIntFloor &&
      (!aiOffroad || aiLiftArmor >= 0.35)
    ) {
      boost = true;
      if (racer.integrity < boostIntFloor + 8) {
        ai.boostCooldown = (aiLiftArmor > 0.60 && !aiOffroad)
          ? (0.9 + nextAiRand(ai) * 0.9)
          : (2.0 + nextAiRand(ai) * 1.5);
      }
    }
  }

  // 3-point turn / wall-escape reverse when recovering from a missed jump (or standalone jump run-up)
  let reverse = false;
  let finalSteer = steer;
  if (!racer.finished && !racer.airborne) {
    if (ai.reverseRunupTimer > 0) {
      throttle = 0;
      brake = 1.0;
      reverse = true;
      boost = false;
      finalSteer = -clamp(headingErr * 1.5, -0.6, 0.6);
    } else if (ai.goAroundSplineIdx >= 0 && Math.abs(headingErr) > 0.65 && wallAhead) {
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
  if (driveMode === 'SELECT_4WD' && !racer.finished) {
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
