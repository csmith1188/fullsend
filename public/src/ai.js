// Stat-aware AI rallycross drivers:
// 1. Route planning: at track forks (rocky dirt shortcuts & smooth asphalt bypasses),
//    evaluates both the branch and the main route using each car's actual build stats
//    (Lift, Torque, Power, Handling, Armor, Weight) and current Integrity to pick the
//    best route for its build.
// 2. Lane optimization: evaluates candidate lateral lanes ahead using track-surface.png
//    and track-height.png to avoid unclimbable hills, rapid-incline damage, rocks,
//    grass, and walls while hugging optimal corners and pit strips.

import { SURFACE_PHYSICS, GEAR_RATIOS } from './config.js';
import { SURFACE_TYPES } from './track-data.js';
import {
  drivePush,
  terrainRoughness,
  dirtResistance,
  lowLiftVulnerability,
  computeDriftWearRate,
  wetPavementHandlingMult,
} from './physics.js';

// 4th gear: the ratio a clean run wants to hold when estimating resistance.
const CRUISE_TORQUE_MULT = GEAR_RATIOS[3].torqueMult;

const MAIN_CANDIDATE_LANES = [-32, -22, -12, 0, 12, 22, 32];
const BRANCH_LANE_FRACS = [-0.62, -0.32, 0, 0.32, 0.62];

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

/** 4th-gear wheel torque per unit weight. Route planning treats this as cruise pull. */
function cruisePush(spec) {
  const enginePower = spec.enginePower ?? spec.powerFactor ?? 1;
  const torqueFlat = spec.torqueFlat ?? 0;
  return drivePush(
    enginePower,
    torqueFlat,
    CRUISE_TORQUE_MULT,
    spec.weightFactor ?? 1,
    spec.overweightRatio ?? 0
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
  const diffBoost = 1 + Math.max(0, difficulty - 1.0) * 0.45;
  racer.ai = {
    preferredLane: laneOffsets[slotIndex % laneOffsets.length],
    currentLane: laneOffsets[slotIndex % laneOffsets.length],
    skill: skillTiers[slotIndex % skillTiers.length] * diffBoost,
    difficulty,
    boostCooldown: 0.7 + slotIndex * 0.4,
    stuckTimer: 0,
    activeBranchIdx: -1,
    branchHintIdx: -1,
    approachingBranchIdx: -1,
    branchDecisions: {},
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
  const grooveNeed = grooveNeedFor(liftFactor);
  const liftClearance = (liftFactor - 0.5) * 0.24;
  const maxClimbSlope = Math.max(0.18, 0.20 + clamp(push, 0.50, 1.65) * 0.28 + liftClearance);

  const liftMitigation = 1.0 - clamp(spec.liftArmor ?? (liftFactor * 0.78), 0, 0.92);
  const impactMitigation = 1.0 - clamp(spec.impactArmor ?? 0, 0, 0.70);
  const baseCruiseSpeed = Math.max(40, (spec.topSpeed || 120) * 0.88);

  const count = samples.length;
  if (count < 2) return { cost: Infinity, time: Infinity, wear: 0 };

  const segDist = totalDist / (count - 1);
  const probeSpan = Math.min(halfWidth * 0.55, 22);
  const probeOffsets = [-probeSpan, 0, probeSpan];

  let totalTime = entryPenaltySec;
  let totalWear = 0;
  let stallRisk = 0;
  let prevSlope = 0;

  for (let i = 0; i < count; i++) {
    const pt = samples[i];
    const prevPt = samples[Math.max(0, i - 1)];
    const nextPt = samples[Math.min(count - 1, i + 1)];
    const turnAngle = Math.abs(wrapAngle(nextPt.heading - prevPt.heading));

    // Pick the best drivable lateral probe at this station (simulating lane weaving)
    let bestProbeScore = Infinity;
    let bestSegTime = segDist / baseCruiseSpeed;
    let bestSegWear = 0;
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
      const isMud = surf === SURFACE_TYPES.MUD;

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
        : (isOffroad
            ? clamp(1.0 + hBonus * 0.5 + lBonus * 0.5, 0.45, 1.65)
            : (track.isRain && isPaved
                ? clamp(handlingFactor * wetPavementHandlingMult(spec.weightFactor ?? 1.0), 0.45, 1.65)
                : handlingFactor));
      const cornerFactor = 1 / (1 + turnAngle * (0.55 / clamp(effHnd, 0.45, 1.5)));
      const effSpeed = Math.max(18, baseCruiseSpeed * surfSpeedMult * slopeSpeedMult * cornerFactor);
      const segTime = segDist / effSpeed;

      let segWear = 0;
      if (isOffroad) {
        segWear += estLiftDamageRate * segTime;
      }

      // High-lift rigs prefer the straighter probe. Low-lift cars take the fast groove probe.
      const straightBias = Math.abs(lat) * (1 - grooveNeed) * 0.003;
      const probeScore = segTime + segWear * 0.14 + probeStall + straightBias;
      if (probeScore < bestProbeScore) {
        bestProbeScore = probeScore;
        bestSegTime = segTime;
        bestSegWear = segWear;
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
      stallRisk += bestStall;
      prevSlope = bestSlope;
    }
  }

  // Convert expected integrity wear & survival risk into equivalent seconds.
  // Low-lift / fragile builds strongly value preserving integrity (enables boosting
  // and avoids wrecking or forced pit stops); high-lift crawlers shrug off rough wear.
  const netWear = Math.max(0, totalWear);
  const integrityMargin = racer.integrity - netWear;
  let wearPenaltySec = 0;
  if (integrityMargin < 18) {
    // Route risks wrecking this vehicle -> massive avoidance penalty
    wearPenaltySec = 30 + (18 - integrityMargin) * 1.4;
  } else {
    const lowIntegrityMult = racer.integrity < 55 ? 1.85 : (racer.integrity < 75 ? 1.25 : 1.0);
    const lowLiftSensitivity = 0.08 + (1 - liftFactor) * 0.36;
    wearPenaltySec = netWear * lowLiftSensitivity * lowIntegrityMult;
  }

  return {
    cost: totalTime + wearPenaltySec + stallRisk,
    time: totalTime,
    wear: netWear,
  };
}

/**
 * Decide whether this AI build should take `branch` or stay on the main track.
 */
export function shouldTakeBranch(racer, track, branch) {
  // Low-lift street builds should avoid steep rocky dirt shortcuts
  const liftFactor = clamp(racer.spec.liftFactor ?? 0.5, 0, 1);
  if (branch.rocky && liftFactor < 0.25) return false;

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

  return branchEval.cost < mainEval.cost;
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
  approachBiasLane = null
) {
  const spec = racer.spec;
  const push = cruisePush(spec);
  const liftFactor = clamp(spec.liftFactor ?? 0.5, 0, 1);
  const handlingFactor = spec.handlingFactor ?? 1.0;
  const liftMitigation = 1.0 - clamp(spec.liftArmor ?? (liftFactor * 0.78), 0, 0.92);
  const impactMitigation = 1.0 - clamp(spec.impactArmor ?? 0, 0, 0.70);
  const grooveNeed = grooveNeedFor(liftFactor);
  const liftClearance = (liftFactor - 0.5) * 0.24;
  const maxClimbSlope = Math.max(0.18, 0.20 + clamp(push, 0.50, 1.65) * 0.28 + liftClearance);
  const safeClimbLimit = maxClimbSlope * 0.80;
  const lowIntegrityMult = racer.integrity < 42 ? 1.85 : (racer.integrity < 65 ? 1.25 : 1.0);

  let cost = 0;

  // Mild preference for staying smooth relative to current lane (prevents jitter)
  cost += Math.abs(lane - racer.ai.currentLane) * 0.12;

  // When lining up to enter a chosen branch, pull smoothly toward the branch entrance side
  if (approachBiasLane !== null) {
    cost += Math.abs(lane - approachBiasLane) * 0.95;
  }

  // Sample 3 lookahead distances along this lane
  let prevSlope = racer.prevFwdSlope || 0;

  for (let i = 0; i < 3; i++) {
    const sp = sampleLookFn(i);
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
      if (racer.integrity < 48) cost -= 155;
      else if (racer.integrity < 72) cost -= 82;
      else if (racer.integrity < 88) cost -= 24;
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
    if (cornerSharpness > 0.22 && i === 1 && approachBiasLane === null) {
      const apexLane = turnDir * 24;
      const bankLane = -turnDir * 16;
      if (handlingFactor >= 1.0) {
        cost += Math.abs(lane - apexLane) * 0.36 * cornerSharpness;
      } else {
        cost += Math.abs(lane - bankLane) * 0.24 * cornerSharpness;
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
      // Exit branch once we reach the merge back onto the main track (or if knocked far off)
      if (bc.u >= 0.93 || bc.dist > br.wallOffset + 22) {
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
          // Switch onto branch guidance once near the fork mouth
          if (dT <= 0.022 || distToEntry < br.halfWidth * 1.9) {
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
    activeBranchHalfW = br.halfWidth;
    const bc = track.findClosestBranchPoint(br, racer.x, racer.y, ai.branchHintIdx);
    ai.branchHintIdx = bc.index;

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

    const branchLanes = BRANCH_LANE_FRACS.map((f) => f * br.halfWidth);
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
    const lookAheadT = (0.025 + clamp(racer.speed / 5400, 0, 0.025)) * lenScale;
    const nearSample = track.sampleAtT(racer.trackT + 0.012 * lenScale);
    targetSample = track.sampleAtT(racer.trackT + lookAheadT);
    const farSample = track.sampleAtT(racer.trackT + lookAheadT * 1.85);

    const signedCorner = wrapAngle(farSample.heading - nearSample.heading);
    cornerSharpness = Math.abs(signedCorner);
    turnDir = Math.sign(signedCorner);

    let approachBiasLane = null;
    if (approachBranch) {
      const mainHalfW = track.mapDef.trackHalfWidth || 44;
      approachBiasLane = clamp(approachBranch.entrySide * (mainHalfW * 0.58), -26, 26);
      if (approachDistT < 0.06) {
        approachEntrySharpness = Math.abs(approachBranch.entryAngleDiff);
      }
    }

    const lookOffsets = [0.010 * lenScale, 0.022 * lenScale, 0.036 * lenScale];
    const sampleLookFn = (idx) => track.sampleAtT(racer.trackT + lookOffsets[idx]);
    const midPointFn = () => track.sampleAtT(racer.trackT + 0.018 * lenScale);

    if (!racer.startedRace) {
      // Hold assigned staggered grid lane off the line to prevent start-grid collisions
      bestLane = ai.preferredLane;
    } else {
      let bestCost = Infinity;
      for (let i = 0; i < MAIN_CANDIDATE_LANES.length; i++) {
        const lane = MAIN_CANDIDATE_LANES[i];
        const c = scoreCandidateLane(
          lane,
          racer,
          track,
          allRacers,
          turnDir,
          cornerSharpness,
          sampleLookFn,
          midPointFn,
          approachBiasLane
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

  // Smoothly transition toward the chosen optimal lane (faster on branches or when avoiding a wall/hill)
  const laneRate = ai.stuckTimer > 0.35 ? 7.2 : (ai.activeBranchIdx >= 0 ? 6.5 : 5.2);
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
  const aiPaved =
    aiSurf === SURFACE_TYPES.PAVEMENT ||
    aiSurf === SURFACE_TYPES.START_FINISH ||
    aiSurf === SURFACE_TYPES.BOOST ||
    aiSurf === SURFACE_TYPES.PIT_STRIP;
  const aiWetPaved = Boolean(track && track.isRain) && aiPaved;
  const effHandlingForCorner = aiSurf === SURFACE_TYPES.MUD
    ? clamp(1.0 + aiLBonus, 0.55, 1.55)
    : (aiOffroad
        ? clamp(1.0 + aiHBonus * 0.5 + aiLBonus * 0.75, 0.55, 1.55)
        : (aiWetPaved
            ? clamp(handlingFactor * wetPavementHandlingMult(spec.weightFactor ?? 1.0), 0.50, 1.55)
            : handlingFactor));
  const effectiveSharpness = Math.max(cornerSharpness, approachEntrySharpness * 0.9);
  const sharpCorner = effectiveSharpness > 0.34;
  const widthScale = activeBranchHalfW !== null ? clamp(activeBranchHalfW / 38, 0.68, 0.95) : 1.0;
  const hairpinScale = effectiveSharpness > 0.95 ? 0.60 : (effectiveSharpness > 0.68 ? 0.76 : 1.0);
  const skillSpeedScale = clamp(ai.skill, 0.95, 1.08);
  const cornerSafeSpeed = 138 * clamp(effHandlingForCorner, aiWetPaved ? 0.62 : 0.82, 1.42) * widthScale * hairpinScale * skillSpeedScale;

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

  // If facing a steep climb or recovering from rollback, stay on full throttle!
  const aheadSlope = track.getSlopeAlong(racer.x, racer.y, fx, fy, 3.5);
  if (aheadSlope > 0.08 || ai.stuckTimer > 0.2) {
    throttle = 1.0;
    brake = 0;
  }

  // Check if a Pit Strip is coming up soon on the main track (allows dumping boost right before healing!)
  let pitAhead = false;
  if (ai.activeBranchIdx < 0 && track.mapDef && track.mapDef.pitStrips) {
    for (const pit of track.mapDef.pitStrips) {
      const dPit = forwardDeltaT(racer.trackT, pit.tStart);
      if (dPit > 0.005 && dPit < 0.11) {
        pitAhead = true;
        break;
      }
    }
  }

  // Smart aggressive turbo boost:
  //  - Heavy lifted builds save integrity offroad and spend it boosting on pavement straights!
  //  - Low-lift builds preserve enough integrity to survive rough dirt/rock sections without wrecking!
  //  - Keeps extra integrity buffer when in close traffic so pack bumps don't cause wrecks!
  //  - Burns extra integrity when approaching a Pit Strip, trailing the player, or sprinting to the finish!
  ai.boostCooldown -= dt;
  const aiLiftArmor = clamp(spec.liftArmor ?? (aiLiftFactor * 0.78), 0, 0.92);
  const totalLaps = (Number.isFinite(totalLapsOverride) && totalLapsOverride > 0)
    ? totalLapsOverride
    : ((track.mapDef && track.mapDef.laps) || 3);
  const onFinalLapSprint = racer.lap >= totalLaps && racer.trackT > 0.72;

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

  let boost = false;
  if (ai.stuckTimer > 0.45 && racer.integrity > 28) {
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
    ai.boostCooldown <= 0 &&
    !sharpCorner &&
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

  if (racer.finished) {
    throttle = 0.5;
    boost = false;
  }

  const driftWearRate = computeDriftWearRate(spec.weightFactor ?? 1.0, racer.speed, spec.wearArmor ?? 0);
  const driftIntFloor = clamp(
    Math.round(24 + (1 - aiLiftArmor) * 26 + driftWearRate * 0.35),
    28,
    72
  );
  const canSafelyDrift = !racer.finished && racer.integrity > driftIntFloor;
  const driveMode = spec.drivetrainMode || racer.drivetrainMode || 'AWD';

  // AI with Selectable 4WD engages 4WD on loose/offroad surfaces or steep climbs,
  // and disengages to 2WD (RWD) on flat/downhill pavement for sharper cornering & drifting.
  let toggle4wd = false;
  if (driveMode === 'SELECT_4WD' && !racer.finished) {
    const looseOrSteep =
      racer.surface === SURFACE_TYPES.DIRT ||
      racer.surface === SURFACE_TYPES.ROCKS ||
      racer.surface === SURFACE_TYPES.MUD ||
      racer.surface === SURFACE_TYPES.OFFROAD ||
      racer.surface === SURFACE_TYPES.GRASS ||
      (racer.prevFwdSlope || 0) > 0.10;
    toggle4wd = looseOrSteep !== Boolean(racer.fourWdEngaged);
  }

  const allowAiDrift = driveMode !== 'FWD' || Math.abs(headingErr) > 0.42;

  return {
    throttle,
    brake,
    steer,
    lean: Math.abs(headingErr) > 0.25 ? Math.sign(headingErr) * 0.35 : 0,
    drift: allowAiDrift && canSafelyDrift && sharpCorner && Math.abs(headingErr) > 0.18 && racer.speed > 78 && handlingFactor >= 0.50,
    boost,
    toggle4wd,
  };
}
