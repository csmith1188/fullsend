// Stat-aware AI rallycross drivers:
// 1. Route planning: at track forks (rocky dirt shortcuts & smooth asphalt bypasses),
//    evaluates both the branch and the main route using each car's actual build stats
//    (Lift, Torque, Power, Handling, Armor, Weight) and current Integrity to pick the
//    best route for its build.
// 2. Lane optimization: evaluates candidate lateral lanes ahead using track-surface.png
//    and track-height.png to avoid unclimbable hills, rapid-incline damage, rocks,
//    grass, and walls while hugging optimal corners and pit strips.

import { getVehicleHeight } from './config.js';
import { SURFACE_TYPES } from './track-data.js';
import { hasRacerCapability } from './part-hooks.js';
import {
  terrainRoughness,
  lowLiftVulnerability,
  computeDriftWearRate,
  computeWaterSpeedScale,
  LOW_INTEGRITY_ACTION_FLOOR,
  MANUAL_BOOST_WEAR_RATE,
  estimateBrakingDecel,
  materialFor,
  mechOf,
  effectiveHandlingFor,
  handlingSurfaceKind,
  sampleFootprint,
  sweepFace,
  faceClimbSlope,
  FLANK_PROBE,
  FLANK_SAFE_SPEED,
  geometryDamageRates,
  abrasionRate,
  predictFlight,
  landingDamage,
  CONTACT_DROOP,
  GRAVITY,
  LIFT_FACTOR_MAX,
  boulderImpactDamage,
} from './physics.js';

import { sustainedSpeed, maxClimbGrade, cruisePull, longitudinalBudget } from './sim/route-model.js';

const AI_FOOTPRINT = {};
// Same radius resolveBoulderCollisions uses for a racer.
const AI_RACER_RADIUS = 4.75;
// Route pricing of boulder fields. Measured with this AI (80 races, 5 builds x 8 boulder maps x 2 seeds,
// 607 passes): of the boulders a bot passed within racer radius + boulder radius + 6 wu, it hit 36%.
// The rate does not depend on road width (every boulder sits on 40-60 wu half-width road).
// Seconds a route is charged per point of expected Integrity loss (x1.25 below 75, x1.85 below 55).
// Integrity a route does not cost is spent on boost, so a point is worth what boost buys with it:
// 0.037 s per point measured (30 races, 6 maps x 5 builds, boost on vs off).
const WEAR_SEC_PER_POINT = 0.04;
const BOULDER_ENCOUNTER_CLEARANCE = 6;
const BOULDER_HIT_RATE = 0.36;

/** Integrity a bot will risk on one obstacle or crest: a little while healthy, less as it wears. */
function damageBudget(integrity) {
  return Math.max(1.0, (integrity - 30) * 0.08);
}

/**
 * Fastest speed to pass a boulder on the bot's line: its expected hit (measured hit rate x the
 * racer step's impact damage, most hits glancing at ~0.7 of the speed) stays within the damage
 * budget, never below BOULDER_CAUTION_SPEED. Light boulders are taken at pace by a healthy car.
 */
function boulderPassSpeed(spec, boulder, integrity) {
  const budget = damageBudget(integrity);
  const w = boulder.weightFactor ?? 1;
  const cost = (v) => BOULDER_HIT_RATE * boulderImpactDamage(spec, w, v * 0.7);
  let lo = BOULDER_CAUTION_SPEED;
  let hi = 260;
  if (cost(hi) <= budget) return hi;
  if (cost(lo) > budget) return lo;
  for (let k = 0; k < 12; k++) {
    const m = (lo + hi) / 2;
    if (cost(m) <= budget) lo = m;
    else hi = m;
  }
  return lo;
}
// Speed a bot slows to before a boulder on its line: steering is near full authority there and a
// hit costs about half what it does at race pace.
const BOULDER_CAUTION_SPEED = 45;
const LANE_FOOTPRINT = {};
const AHEAD_FOOTPRINT = {};

const ESCAPE_FORWARD_SEC = 0.55;
const ESCAPE_REVERSE_STEP = 0.3;   // s more reverse per repeated recovery at one spot
const ESCAPE_FORWARD_STEP = 0.2;
const ESCAPE_MAX_REPEATS = 5;
const FACE_CAUTION_MIN_SPEED = 40;
// wu/s: lift this far before coasting would only just reach a crest's safe speed (one 0.1 s check of slack).
const CREST_LIFT_MARGIN = 4;
const CREST_LANE_BLEND = 60;                    // wu over which the walk moves from the car's lane to the chosen one
const CREST_SLOPE_SPAN = 18;                    // wu: 3 planner steps
const CREST_CONTACT_PROBES = [3.5, 7, 10.5, 14]; // wu past the lip
const AIM_PULL_IN = [0.6, 0.35, 0.18];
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
    stallTimer: 0,
    lastProgressX: racer.x || 0,
    lastProgressY: racer.y || 0,
    recoveryTimer: 0,
    escapeTimer: 0,
    escapeAttempts: 0,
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
    // Lift-off before crests and drops (crestSafeSpeed 0 = nothing ahead) and run-up recovery.
    crestCheckTimer: 0,
    crestSafeSpeed: 0,
    crestCoastSpeed: 0,
    crestDist: 0,
    runupAttempts: 0,
    runupResetTimer: 0,
    prevFwdSpeed: 0,
    fwdAccelAvg: 0,
    rngState: seed != null ? (((seed >>> 0) ^ Math.imul(slotIndex + 1, 0x9e3779b1)) >>> 0) : null,
  };
}

/**
 * Lift-off speed for the next crest or drop on the AI's line. Walks the main line ahead (at the
 * car's lane), finds where the ground falls away from the car's ballistic arc by more than the
 * suspension droop (the racer step's release rule), predicts the flight with the shared
 * jump-predictor and returns the highest speed whose landing costs no more than `budget`
 * integrity. Speed is carried along the line (route-model drive and resistance, gravity on each
 * step's grade) twice: on throttle, which is what the landing is judged at, and coasting, which is
 * what lifting off now would reach the lip at. Returns null when nothing ahead launches the car
 * into a damaging landing; otherwise { safeSpeed, dist, vThrottle, vCoast }.
 */
function crestLiftOffSpeed(racer, track, guideT, lane, budget, branchPath = null) {
  const spec = racer.spec;
  const total = track.totalLength;
  if (!(total > 0)) return null;
  const speed = Math.max(0, racer.speed);
  const lift = clamp(spec.liftFactor ?? 0.5, 0, LIFT_FACTOR_MAX);
  const impactMit = 1.0 - clamp(spec.impactArmor ?? 0, 0, 0.70);
  const travel = mechOf(spec, 'travel');
  const reach = Math.min(420, 40 + speed * 1.4);
  const STEP = 6;
  // The line ahead: the main spline, or the active branch and then the main line past its exit.
  const sampleAhead = (d) => {
    if (!branchPath) return track.sampleAtT(guideT + d / total);
    const { branch, u } = branchPath;
    const len = Math.max(1, branch.length);
    const uu = u + d / len;
    if (uu <= 1) return track.sampleBranchAtU(branch, uu);
    return track.sampleAtT(branch.exitT + ((uu - 1) * len) / total);
  };
  // Start from where the car actually is across the path and drift toward its chosen lane, so the
  // walk follows the car over the crest it is about to take, not the target lane's.
  const sp0 = sampleAhead(0);
  const laneNow = (racer.x - sp0.x) * sp0.nx + (racer.y - sp0.y) * sp0.ny;
  const pointAt = (d) => {
    const sp = sampleAhead(d);
    const l = laneNow + (lane - laneNow) * Math.min(1, d / CREST_LANE_BLEND);
    return { x: sp.x + sp.nx * l, y: sp.y + sp.ny * l, tx: sp.tx, ty: sp.ty };
  };
  const flat = longitudinalBudget(spec, racer.surface, 0, speed);
  const mass = Math.max(0.2, flat.mass);
  const aThrottleFlat = (flat.drive - flat.resist) / mass;
  const aCoastFlat = -flat.resist / mass;
  let vT2 = speed * speed;
  let vC2 = speed * speed;
  let prev = pointAt(0);
  let prevH = track.getHeightAt(prev.x, prev.y);
  // Heights behind the lip: the body's vertical speed follows a filtered ground slope (the racer
  // step's ground-speed filter), so the launch slope is taken over CREST_SLOPE_SPAN, not one step.
  const back = [prevH, prevH, prevH];
  for (let d = STEP; d <= reach; d += STEP) {
    const lip = pointAt(d);
    const hLip = track.getHeightAt(lip.x, lip.y);
    const stepSlope = clamp((hLip - prevH) / STEP, -1, 1);
    const approach = clamp((hLip - back[0]) / CREST_SLOPE_SPAN, -1, 1);
    back.shift();
    back.push(hLip);
    prev = lip;
    prevH = hLip;
    const aGrade = -GRAVITY * stepSlope / Math.sqrt(1 + stepSlope * stepSlope);
    vT2 = Math.max(0, vT2 + 2 * (aThrottleFlat + aGrade) * STEP);
    vC2 = Math.max(0, vC2 + 2 * (aCoastFlat + aGrade) * STEP);
    const vT = Math.sqrt(vT2);
    const vC = Math.sqrt(vC2);
    const groundAt = (dd) => track.getHeightAt(lip.x + lip.tx * dd, lip.y + lip.ty * dd);
    const landingCost = (v) => {
      // Stays in contact if the ground keeps within the droop of the arc for the next few metres.
      let leaves = false;
      for (const dd of CREST_CONTACT_PROBES) {
        const t = dd / Math.max(1, v);
        const arcZ = hLip + v * approach * t - 0.5 * GRAVITY * t * t;
        if (groundAt(dd) < arcZ - CONTACT_DROOP) { leaves = true; break; }
      }
      if (!leaves) return 0;
      const flight = predictFlight({ z0: hLip, vz0: v * approach, vh0: v, groundAt, maxT: 3 });
      return landingDamage(flight.impact, lift, impactMit, travel);
    };
    if (landingCost(vT) <= budget) continue;
    let lo = 20;
    let hi = vT;
    if (landingCost(lo) > budget) return { safeSpeed: lo, dist: d, vThrottle: vT, vCoast: vC };
    for (let k = 0; k < 10; k++) {
      const m = (lo + hi) / 2;
      if (landingCost(m) <= budget) lo = m;
      else hi = m;
    }
    return { safeSpeed: lo, dist: d, vThrottle: vT, vCoast: vC };
  }
  return null;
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
  const liftFactor = clamp(spec.liftFactor ?? 0.5, 0, LIFT_FACTOR_MAX);
  const handlingFactor = spec.handlingFactor ?? 1.0;
  const weightFactor = clamp(spec.weightFactor ?? 1.0, 0.65, 1.85);
  const driveMode = spec.drivetrainMode || racer.drivetrainMode || 'AWD';

  const avgTerrainMix = clamp(routeMeta.avgTerrainMix ?? MAIN_SPLINE_TERRAIN_MIX, 0, 1);
  const terrainClass = classifySplineTerrain(avgTerrainMix);
  const isPavement = terrainClass === 'PAVEMENT';
  const isDirtTrack = terrainClass === 'DIRT_TRACK';
  const isDirtOffroad = terrainClass === 'DIRT';

  // Mitigation exactly as the racer step applies it.
  const liftMitigation = 1.0 - clamp(spec.liftArmor ?? (liftFactor * 0.78), 0, 0.92);
  const impactMitigation = 1.0 - clamp(spec.impactArmor ?? 0, 0, 0.70);
  const wearArmor = clamp(spec.wearArmor ?? 0, 0, 0.70);
  const skid = mechOf(spec, 'skid');
  const damping = mechOf(spec, 'damping');
  // A clean AI run averages below its equilibrium speed (traffic, lines, throttle feathering).
  const RUN_FRACTION = 0.88;
  const baseCruiseSpeed = Math.max(40, (spec.topSpeed || 120) * RUN_FRACTION);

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
  const isRain = Boolean(track.isRain);

  // Boulders lying on this route (live positions), priced with the racer step's own impact rule.
  let routeBoulders = null;
  if (routeMeta.boulders && routeMeta.boulders.length > 0) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const pt of samples) {
      if (!pt) continue;
      minX = Math.min(minX, pt.x); maxX = Math.max(maxX, pt.x);
      minY = Math.min(minY, pt.y); maxY = Math.max(maxY, pt.y);
    }
    const pad = defaultHalfWidth + 12;
    routeBoulders = routeMeta.boulders.filter((b) => b && !b.hit && !b.despawned
      && b.x >= minX - pad && b.x <= maxX + pad && b.y >= minY - pad && b.y <= maxY + pad);
    if (routeBoulders.length === 0) routeBoulders = null;
  }
  let totalBoulderDmg = 0;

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

    // Three lines across the road; keep the cleanest one for this station.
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
      const surf = track.getSurfaceAt(wx, wy);
      if (surf === SURFACE_TYPES.WALL || surf === SURFACE_TYPES.OUT_OF_BOUNDS) continue;

      // The racer step's own footprint: grade and cross slope on the support surface.
      const fp = sampleFootprint(track, wx, wy, pt.tx, pt.ty, pt.nx, pt.ny, AI_FOOTPRINT);
      const grade = clamp(fp.supportGrade, -0.85, 0.85);
      const pitchChange = Math.max(0, Math.abs(grade - prevSlope) - 0.04);
      const roughness = terrainRoughness(Math.abs(fp.cross), Math.abs(grade), pitchChange);

      // Speed this build can hold here, and whether it can keep moving at all.
      const vHold = sustainedSpeed(spec, surf, grade, { liftFactor, roughness });
      let probeStall = 0;
      let vLine;
      if (vHold <= 0) {
        const over = Math.max(0, grade - maxClimbGrade(spec, surf));
        probeStall = 1.1 + over * 5.8;
        vLine = 18;
      } else {
        vLine = vHold * RUN_FRACTION;
      }

      const effHnd = effectiveHandlingFor(spec, handlingSurfaceKind(surf, { isRain }), liftFactor);
      const cornerFactor = 1 / (1 + turnAngle * (0.55 / clamp(effHnd, 0.35, 1.55)));
      const effSpeed = Math.max(18, vLine * cornerFactor);
      const segTime = segDist / effSpeed;

      // Damage per the shared model: geometry on every surface, abrasion by material.
      const geo = geometryDamageRates(fp, effSpeed, liftFactor);
      const wearRate = geo.rough * damping
        + geo.bottomOut * (1 - skid * 0.5) * impactMitigation
        + geo.scrape * (1 - skid) * (1 - wearArmor)
        + abrasionRate(materialFor(surf).abrasion, effSpeed) * liftMitigation;
      const segLiftDmg = wearRate * segTime;

      // Drop / crest landing: if the ground 3.5 wu ahead falls below the car's ballistic arc by
      // more than the suspension droop, predict the flight with the racer step's own rules
      // (sim/jump-predictor.js) and charge its landing damage.
      let segInclineDropDmg = 0;
      {
        const hHere = track.getHeightAt(wx, wy);
        const hAhead = track.getHeightAt(wx + pt.tx * 3.5, wy + pt.ty * 3.5);
        const t = 3.5 / Math.max(1, effSpeed);
        const arcZ = hHere + effSpeed * prevSlope * t - 0.5 * GRAVITY * t * t;
        if (hAhead < arcZ - CONTACT_DROOP) {
          const flight = predictFlight({
            z0: hHere, vz0: effSpeed * clamp(prevSlope, -1, 1), vh0: effSpeed,
            groundAt: (d) => track.getHeightAt(wx + pt.tx * d, wy + pt.ty * d), maxT: 3,
          });
          segInclineDropDmg += landingDamage(flight.impact, liftFactor, impactMitigation, mechOf(spec, 'travel'));
        }
      }

      const probeScore = segTime + (segLiftDmg + segInclineDropDmg) * 0.16 + probeStall;
      if (probeScore < bestScore) {
        bestScore = probeScore;
        bestSegTime = segTime;
        bestLiftDmg = segLiftDmg;
        bestInclineDropDmg = segInclineDropDmg;
        bestSlope = grade;
        bestStall = probeStall;
      }
    }

    // Boulders in the road corridor of this segment. A bot cannot pick a clean line through a
    // field, so price it as an expectation: each boulder is met with the chance that the bot's
    // path crosses its encounter band, is passed at caution speed, and is hit at the measured rate.
    if (routeBoulders && i > 0) {
      const dx = pt.x - prevPt.x;
      const dy = pt.y - prevPt.y;
      const len2 = Math.max(1e-6, dx * dx + dy * dy);
      const localHalfW = (pt && Number.isFinite(pt.halfWidth)) ? pt.halfWidth : defaultHalfWidth;
      let encounters = 0;
      let hitDmg = 0;
      let slowTime = 0;
      const vBest = segDist / Math.max(1e-6, bestSegTime);
      for (const b of routeBoulders) {
        // Each boulder belongs to the one segment it lies alongside (projection inside [0, 1)).
        const u = ((b.x - prevPt.x) * dx + (b.y - prevPt.y) * dy) / len2;
        if (u < 0 || u >= 1) continue;
        if (Math.hypot(b.x - (prevPt.x + dx * u), b.y - (prevPt.y + dy * u)) > localHalfW) continue;
        const band = 2 * (AI_RACER_RADIUS + b.radius + BOULDER_ENCOUNTER_CLEARANCE);
        const pMeet = Math.min(1, band / Math.max(band, 2 * localHalfW));
        const vPass = Math.min(vBest, boulderPassSpeed(spec, b, racer.integrity));
        encounters += pMeet;
        hitDmg += pMeet * BOULDER_HIT_RATE * boulderImpactDamage(spec, b.weightFactor ?? 1, vPass * 0.7);
        // Time lost passing it slower than the line allows (over the segment, weighted by pMeet).
        slowTime += pMeet * Math.max(0, segDist / vPass - bestSegTime);
      }
      if (encounters > 0) {
        bestSegTime += Math.min(slowTime, Math.max(0, segDist / BOULDER_CAUTION_SPEED - bestSegTime));
        totalBoulderDmg += hitDmg;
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

  const totalWear = totalLiftDmg + totalInclineDropDmg + totalBoulderDmg;
  const netWear = Math.max(0, totalWear - effectiveHeal);
  const integrityMargin = racer.integrity - totalWear + effectiveHeal;

  // Estimate boosting & drifting time savings gated by usable integrity budget
  const aiLiftArmor = clamp(spec.liftArmor ?? (liftFactor * 0.78), 0, 0.92);
  const boostIntFloor = isDirtOffroad
    ? Math.round(74 - aiLiftArmor * 30)
    : Math.round(62 - aiLiftArmor * 28);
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
    const driftIntFloor = clamp(Math.round(24 + (1 - aiLiftArmor) * 26 + driftWearRate * 0.35), 28, 72);
    const usableDriftBudget = Math.max(0, integrityMargin - driftIntFloor);
    const maxDriftSec = driftWearRate > 0.5 ? usableDriftBudget / driftWearRate : driftCornerTime;
    const viableDriftSec = Math.min(driftCornerTime, maxDriftSec);
    // Drifting cuts cornering loss most effectively on pavement and dirt-track gaps
    const surfaceDriftGain = isPavement ? 0.14 : (isDirtTrack ? 0.16 : 0.09);
    const handlingDriftScale = clamp(handlingFactor, 0.65, 1.35);
    driftTimeSaved = viableDriftSec * surfaceDriftGain * handlingDriftScale;
  }

  const effectiveTime = Math.max(0.2, totalTime - boostTimeSaved - driftTimeSaved);

  // Convert expected integrity wear (lift + incline/drop), pit healing & wreck risk into seconds.
  // No build or class preference: the time and damage above already differ by build.
  let wearPenaltySec = 0;
  if (integrityMargin < 18) {
    // Route risks wrecking this vehicle -> massive avoidance penalty
    wearPenaltySec = 30 + (18 - integrityMargin) * 1.4;
  } else {
    const lowIntegrityMult = racer.integrity < 55 ? 1.85 : (racer.integrity < 75 ? 1.25 : 1.0);
    wearPenaltySec = netWear * WEAR_SEC_PER_POINT * lowIntegrityMult;
  }
  const pitRouteBonusSec = effectiveHeal * routePitNeed * 0.14;

  return {
    cost: effectiveTime + wearPenaltySec - pitRouteBonusSec + stallRisk,
    time: effectiveTime,
    wear: netWear,
    liftDamage: totalLiftDmg,
    inclineDropDamage: totalInclineDropDmg,
    boulderDamage: totalBoulderDmg,
    stallRisk,
    wearPenaltySec,
    heal: effectiveHeal,
    boostTimeSaved,
    driftTimeSaved,
    terrainClass,
  };
}

/**
 * Decide whether this AI build should take `branch` or stay on the main track.
 * Uses the average of spline-point `terrainMix` (NOT pixel surface sampling) with 0.40..0.60
 * classified as a DIRT_TRACK gap, combined with pit strips, lift damage, incline/drop damage,
 * boost/drift availability, and shortest effective traversal time.
 */
export function evaluateBranchDesirability(racer, track, branch, boulders = null) {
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
    boulders,
  });
  const mainEval = evaluateRouteOption(mainSamples, branch.mainSegLength, mainHalfW, racer, track, {
    entryPenaltySec: 0,
    avgTerrainMix: mainMix,
    pitStrips: mainPitStrips,
    boostPads: mainBoostPads,
    boulders,
  });

  const branchCost = branchEval.cost;
  const mainCost = mainEval.cost;
  const deltaSec = mainCost - branchCost;
  // A bot does not commit to an optional route it cannot climb under power when the main road
  // has no such climb: stalling on a narrow branch rolls it back off the road, which seconds of
  // stall time do not price.
  const branchStallsOnly = branchEval.stallRisk > 0 && !(mainEval.stallRisk > 0);
  return {
    take: branchCost < mainCost && !branchStallsOnly,
    deltaSec,
    branchCost,
    mainCost,
    branchMix,
    mainMix,
    branchTerrainClass: branchEval.terrainClass,
    mainTerrainClass: mainEval.terrainClass,
    // Component breakdown for tools (balance-sim map view, physics-lab).
    branchDetail: routeDetail(branchEval),
    mainDetail: routeDetail(mainEval),
  };
}

function routeDetail(e) {
  const r = (v) => Math.round((v || 0) * 100) / 100;
  return { time: r(e.time), wear: r(e.wear), liftDamage: r(e.liftDamage), dropDamage: r(e.inclineDropDamage), boulderDamage: r(e.boulderDamage), heal: r(e.heal), stall: r(e.stallRisk), wearPenalty: r(e.wearPenaltySec) };
}

export function shouldTakeBranch(racer, track, branch) {
  return evaluateBranchDesirability(racer, track, branch).take;
}

/**
 * Decide (or refresh) whether to take a branch. Locked decisions reopen when integrity
 * shifts enough that remaining pit need / wear risk has meaningfully changed.
 */
function resolveBranchDecision(ai, racer, track, branch, branchIdx, forceRecheck = false, boulders = null) {
  const decisionKey = `${racer.lap}:${branchIdx}`;
  const prevInt = ai.branchDecisionIntegrity[decisionKey];
  const integrityShift = prevInt == null ? Infinity : Math.abs(racer.integrity - prevInt);
  const needsRefresh = forceRecheck || !(decisionKey in ai.branchDecisions) || integrityShift >= 8;
  if (needsRefresh) {
    const info = evaluateBranchDesirability(racer, track, branch, boulders);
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
  // Pull and climb limits come from the shared force model (sim/route-model.js).
  const push = cruisePull(spec);
  const liftFactor = clamp(spec.liftFactor ?? 0.5, 0, LIFT_FACTOR_MAX);
  const handlingFactor = spec.handlingFactor ?? 1.0;
  const liftMitigation = 1.0 - clamp(spec.liftArmor ?? (liftFactor * 0.78), 0, 0.92);
  const impactMitigation = 1.0 - clamp(spec.impactArmor ?? 0, 0, 0.70);
  const grooveNeed = grooveNeedFor(liftFactor);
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
  let prevLook = null;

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
    // A lane offset wider than the turn's radius on its inside stops moving forward: its samples
    // bunch at the centre of the hairpin, and the path out of there is not the road.
    if (prevLook) {
      const pathStep = Math.hypot(sp.x - prevLook.sx, sp.y - prevLook.sy);
      const laneStep = Math.hypot(wx - prevLook.wx, wy - prevLook.wy);
      if (pathStep > 4 && laneStep < pathStep * 0.35) cost += 260;
    }
    prevLook = { sx: sp.x, sy: sp.y, wx, wy };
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
    }

    // 2. Terrain incline & climbability: the racer step's footprint grade against this build's
    // steepest climb on this surface (traction and drive, sim/route-model.js).
    const maxClimbSlope = maxClimbGrade(spec, surf);
    const safeClimbLimit = maxClimbSlope * 0.80;
    const laneFp = sampleFootprint(track, wx, wy, sp.tx, sp.ty, sp.nx, sp.ny, LANE_FOOTPRINT);
    const fwdSlope = laneFp.supportGrade;
    const hHere = track.getHeightAt(wx, wy);
    const worstSlope = fwdSlope;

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
  const push = cruisePull(spec);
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
  if (ai.escapeTimer > 0) {
    ai.escapeTimer = Math.max(0, ai.escapeTimer - dt);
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
        const info = evaluateBranchDesirability(racer, track, br, boulders);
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

      const info = resolveBranchDecision(ai, racer, track, br, i, forceRouteRecheck || ai.stuckTimer > 0.5, boulders);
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
        const info = resolveBranchDecision(ai, racer, track, br, i, forceRouteRecheck, boulders);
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
  // Nearer aim point on the same guide path (frac of the lookahead), for when the straight line to
  // targetSample would meet a face this car cannot climb (cutting the inside of a banked corner).
  let aimAt = null;
  let cornerSharpness;
  let turnDir;
  let bestLane = 0;
  let approachEntrySharpness = 0;
  let activeBranchHalfW = null;
  let activeBranchPath = null;

  if (ai.activeBranchIdx >= 0) {
    const br = branches[ai.activeBranchIdx];
    const bc = track.findClosestBranchPoint(br, racer.x, racer.y, ai.branchHintIdx);
    ai.branchHintIdx = bc.index;
    activeBranchPath = { branch: br, u: bc.u };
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
    aimAt = (frac) => track.sampleBranchAtU(br, clamp(bc.u + lookU * frac, 0, 0.98));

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
    // Same points for every candidate lane: sample once per tick.
    const lookCache = [];
    let midCache = null;
    const sampleLookFn = (idx) => (lookCache[idx] ??= track.sampleBranchAtU(br, lookUs[idx]));
    const midPointFn = () => (midCache ??= track.sampleBranchAtU(br, midU));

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
    aimAt = (frac) => track.sampleAtT(guideT + lookAheadT * frac * driveDir);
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
    // Same points for every candidate lane: sample once per tick.
    const lookCache = [];
    let midCache = null;
    const sampleLookFn = (idx) => (lookCache[idx] ??= track.sampleAtT(guideT + lookOffsets[idx] * driveDir));
    const midPointFn = () => (midCache ??= track.sampleAtT(guideT + 0.018 * lenScale * driveDir));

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
  // Smoothed forward acceleration (~0.25 s): a slow car still gaining speed on loose or rising
  // ground is not stalled, however long it takes to reach the stall speed.
  const fwdAccelNow = dt > 0 ? (fwdSpeed - (ai.prevFwdSpeed ?? fwdSpeed)) / dt : 0;
  ai.fwdAccelAvg = (ai.fwdAccelAvg ?? 0) + (clamp(fwdAccelNow, -400, 400) - (ai.fwdAccelAvg ?? 0)) * Math.min(1, dt * 4);
  ai.prevFwdSpeed = fwdSpeed;
  const gainingSpeed = fwdSpeed > 0.5 && ai.fwdAccelAvg > 5;

  const wallAhead = !racer.finished && !racer.airborne && (
    track.getSurfaceAt(racer.x + fx * 9, racer.y + fy * 9) === SURFACE_TYPES.WALL ||
    track.getSurfaceAt(racer.x + fx * 16, racer.y + fy * 16) === SURFACE_TYPES.WALL
  );

  // Check if pinned directly behind permanent scenery or an active boulder
  let obstacleAhead = false;
  let obstacleLat = 0; // which side of the nose the obstacle is on (+ right)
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
          obstacleLat = (s.x - racer.x) * -fy + (s.y - racer.y) * fx;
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
          obstacleLat = (b.x - racer.x) * -fy + (b.y - racer.y) * fx;
          break;
        }
      }
    }
  }

  // Grade just ahead on the racer step's support surface, against this build's climb limit there.
  const aheadFp = sampleFootprint(track, racer.x + fx * 4, racer.y + fy * 4, fx, fy, -fy, fx, AHEAD_FOOTPRINT);
  const aheadSlope = aheadFp.supportGrade;
  const aheadStepSlope = aheadSlope;
  const aiLiftFactor = clamp(spec.liftFactor ?? 0.5, 0, LIFT_FACTOR_MAX);
  const maxClimbNow = maxClimbGrade(spec, racer.surface);
  const hillStalled = !racer.airborne && aheadStepSlope > maxClimbNow * 0.85 && fwdSpeed < 22;

  if (fwdSpeed < 25 && !racer.finished) {
    ai.stuckTimer += dt;
  } else {
    ai.stuckTimer = Math.max(0, ai.stuckTimer - dt * 2);
  }
  // Clear the run-up count once the car is properly under way again.
  if (fwdSpeed > 45) {
    ai.runupResetTimer = (ai.runupResetTimer || 0) + dt;
    if (ai.runupResetTimer > 2.5) {
      ai.runupAttempts = 0;
      ai.escapeAttempts = 0;
    }
  }

  // Still gaining speed only counts on open ground: pinned on a boulder or wall, each bounce off it
  // reads as acceleration.
  const isStalling = !racer.finished && !racer.airborne && (
    (fwdSpeed < 20 && !(gainingSpeed && !obstacleAhead && !wallAhead)) ||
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
    ai.recoveryTimer <= 0 &&
    ai.reverseRunupTimer <= 0 &&
    ((wallAhead && ai.stallTimer > 0.38) ||
      (obstacleAhead && ai.stallTimer > 0.40) ||
      (hillStalled && ai.stallTimer > 0.50) ||
      ai.stallTimer > 0.85)
  ) {
    ai.blockedLane = ai.currentLane;
    ai.blockedLaneTimer = 2.2;
    ai.recoveryTimer = hillStalled ? 0.72 : 0.62;
    if (hillStalled) {
      // Stalled on the same climb again (mud, a steep pitch): back straight down it farther each
      // time and take a run-up. Momentum, not a physics exception, gets the car over.
      ai.runupAttempts = (ai.runupAttempts || 0) + 1;
      ai.runupResetTimer = 0;
      if (ai.runupAttempts >= 2) {
        ai.recoveryTimer = 0;
        ai.reverseRunupTimer = clamp(0.8 + ai.runupAttempts * 0.45, 1.4, 3.2);
      }
    }
    // Choose counter-steer direction away from the wall/edge (toward road center or open side)
    const rx = -fy;
    const ry = fx;
    const leftClear = track.getSurfaceAt(racer.x - rx * 14, racer.y - ry * 14) !== SURFACE_TYPES.WALL;
    const rightClear = track.getSurfaceAt(racer.x + rx * 14, racer.y + ry * 14) !== SURFACE_TYPES.WALL;
    if (leftClear && !rightClear) ai.recoverySteer = -0.85;
    else if (rightClear && !leftClear) ai.recoverySteer = 0.85;
    // Pinned on a boulder, tree or structure: swing the nose away from it.
    else if (obstacleAhead) ai.recoverySteer = obstacleLat > 0 ? -0.85 : 0.85;
    else {
      // Both sides open: turn toward where the guide path goes on.
      const aimErr = wrapAngle(Math.atan2(
        targetSample.y + targetSample.ny * ai.currentLane - racer.y,
        targetSample.x + targetSample.nx * ai.currentLane - racer.x
      ) - racer.heading);
      ai.recoverySteer = Math.abs(aimErr) > 0.2 ? Math.sign(aimErr) * 0.85 : (ai.currentLane >= 0 ? -0.75 : 0.75);
    }
    // Pinned on an obstacle or a wall: after backing off, keep turning the same way going forward
    // (a three-point turn), or the next forward push steers straight back into it.
    // Each repeat at the same spot backs off and turns for longer: steering needs speed to turn
    // the car (no pivot at rest), so a short shuffle against a wall never comes round.
    if ((obstacleAhead || wallAhead) && !hillStalled) {
      ai.escapeAttempts = Math.min(ESCAPE_MAX_REPEATS, (ai.escapeAttempts || 0) + 1);
      ai.recoveryTimer += ESCAPE_REVERSE_STEP * (ai.escapeAttempts - 1);
      ai.escapeTimer = ai.recoveryTimer + ESCAPE_FORWARD_SEC + ESCAPE_FORWARD_STEP * (ai.escapeAttempts - 1);
    } else {
      ai.escapeTimer = 0;
    }
    ai.stallTimer = 0;

    // If repeatedly stalled on a branch near entry/exit, abort branch guidance back to main track
    if (ai.activeBranchIdx >= 0 && ai.branchStuckTimer > 1.8) {
      const br = branches[ai.activeBranchIdx];
      const bc = br ? track.findClosestBranchPoint(br, racer.x, racer.y, ai.branchHintIdx) : null;
      if (!bc || bc.u < 0.22 || bc.u > 0.78) {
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

  let tx = targetSample.x + targetSample.nx * ai.currentLane;
  let ty = targetSample.y + targetSample.ny * ai.currentLane;
  // Don't steer across ground the racer step would stop us at: the same face rule (sweepFace,
  // faceClimbSlope), along the line to the aim point. Pull the aim point in along the path until
  // that line is clear, so the car follows the corner instead of cutting into the bank.
  // Only a clear line to drivable ground replaces the aim; otherwise the aim stays where it was.
  if (aimAt && !racer.airborne) {
    const climb = faceClimbSlope(aiLiftFactor);
    if (sweepFace(track, racer.x, racer.y, tx, ty, racer.z, climb, FLANK_PROBE)) {
      for (const frac of AIM_PULL_IN) {
        const s = aimAt(frac);
        const px = s.x + s.nx * ai.currentLane;
        const py = s.y + s.ny * ai.currentLane;
        const surf = track.getSurfaceAt(px, py);
        if (surf === SURFACE_TYPES.WALL || surf === SURFACE_TYPES.OUT_OF_BOUNDS || surf === SURFACE_TYPES.WATER) continue;
        if (sweepFace(track, racer.x, racer.y, px, py, racer.z, climb, FLANK_PROBE)) continue;
        tx = px;
        ty = py;
        break;
      }
    }
  }
  const desiredHeading = Math.atan2(ty - racer.y, tx - racer.x);
  const headingErr = wrapAngle(desiredHeading - racer.heading);

  const steer = clamp(headingErr * 2.85, -1, 1);

  // Speed modulation based on corner sharpness, narrow branch width, sharp branch entry, AND surface-effective Handling
  const aiSurf = racer.surface;
  const aiOffroad = aiSurf === SURFACE_TYPES.DIRT || aiSurf === SURFACE_TYPES.ROCKS || aiSurf === SURFACE_TYPES.OFFROAD;
  const aiDirtTrack = aiSurf === SURFACE_TYPES.DIRT_TRACK;
  const aiPaved =
    aiSurf === SURFACE_TYPES.PAVEMENT ||
    aiSurf === SURFACE_TYPES.START_FINISH ||
    aiSurf === SURFACE_TYPES.BOOST ||
    aiSurf === SURFACE_TYPES.PIT_STRIP;
  const aiWetPaved = Boolean(track && track.isRain) && aiPaved;
  const effHandlingForCorner = effectiveHandlingFor(
    spec,
    handlingSurfaceKind(aiSurf, { isRain: Boolean(track && track.isRain), inWater: aiSurf === SURFACE_TYPES.WATER && (racer.waterSubmersion || 0) > 0 }),
    aiLiftFactor
  );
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

  // Braking point from the shared force model (physics v5 brakes are half strength): scan ahead as far
  // as this car needs to slow down, and brake once the next sharp corner is inside that distance.
  if (ai.activeBranchIdx < 0 && !racer.airborne && racer.speed > 45 && track.totalLength > 0) {
    const aBrake = Math.max(20, estimateBrakingDecel(spec, racer.speed, { surface: aiSurf, handlingFactor }));
    const reach = Math.min(720, (racer.speed * racer.speed) / (2 * aBrake) + 160);
    const scanDir = racer.worldReverse ? -1 : 1;
    let brakePointExcess = 0;
    for (let d = 20; d <= reach; d += 30) {
      const a = track.sampleAtT(guideT + (d / track.totalLength) * scanDir);
      const b = track.sampleAtT(guideT + ((d + 140) / track.totalLength) * scanDir);
      const s = Math.abs(wrapAngle(b.heading - a.heading));
      if (s <= 0.34) continue;
      const scale = s > 0.95 ? 0.60 : (s > 0.68 ? 0.76 : 1.0);
      const vc = 138 * clamp(effHandlingForCorner, (aiWetPaved || aiDirtTrack) ? 0.62 : 0.82, 1.42) * scale * skillSpeedScale * 1.07;
      const vAllowed = Math.sqrt(vc * vc + 2 * aBrake * Math.max(0, d - 10));
      if (racer.speed > vAllowed) brakePointExcess = Math.max(brakePointExcess, racer.speed - vAllowed);
    }
    if (brakePointExcess > 0) {
      throttle = 0;
      brake = Math.max(brake, clamp(0.5 + brakePointExcess / 30, 0.5, 1));
    }
  }

  // If facing a steep climb, approaching a jump, or recovering from rollback, stay on full throttle!
  if (aheadSlope > 0.08 || ai.stuckTimer > 0.2 || (approachingJump && Math.abs(headingErr) < 0.38)) {
    throttle = 1.0;
    brake = 0;
  }

  // Boulders on the line the car is actually travelling: arrive no faster than a speed where it can
  // still steer round them and a hit costs about half (impact damage grows with speed, see
  // boulderImpactDamage). Lateral avoidance alone cannot thread a boulder field at full pace.
  let boulderCaution = false;
  if (boulders && boulders.length > 0 && !racer.airborne && !racer.finished && !approachingJump
      && racer.speed > BOULDER_CAUTION_SPEED) {
    const v = racer.speed;
    const ux = racer.vx / v;
    const uy = racer.vy / v;
    const aBrake = Math.max(20, estimateBrakingDecel(spec, v, { surface: aiSurf, handlingFactor }));
    const reach = (v * v - BOULDER_CAUTION_SPEED * BOULDER_CAUTION_SPEED) / (2 * aBrake) + 30;
    let excess = 0;
    for (let j = 0; j < boulders.length; j++) {
      const b = boulders[j];
      if (b.hit || b.despawned || racer.z > b.z + b.height + 1.5) continue;
      const dx = b.x - racer.x;
      const dy = b.y - racer.y;
      const along = dx * ux + dy * uy;
      if (along < 0 || along > reach) continue;
      if (Math.abs(dx * uy - dy * ux) > AI_RACER_RADIUS + b.radius + 1.5) continue;
      const vPass = boulderPassSpeed(spec, b, racer.integrity);
      if (v <= vPass) continue;
      const gap = Math.max(0, along - AI_RACER_RADIUS - b.radius);
      const vAllowed = Math.sqrt(vPass * vPass + 2 * aBrake * gap);
      if (v > vAllowed) excess = Math.max(excess, v - vAllowed);
    }
    if (excess > 0) {
      boulderCaution = true;
      throttle = 0;
      brake = Math.max(brake, clamp(0.4 + excess / 30, 0.4, 1));
    }
  }

  // A face on the line the car is actually travelling (a groove wall it would slide into, a bank
  // past a bend): the racer step stops it there and charges flank damage for the speed into it.
  // Arrive no faster than that speed costs nothing (FLANK_SAFE_SPEED into the face).
  let faceCaution = false;
  if (!racer.airborne && !racer.finished && !approachingJump && racer.speed > FACE_CAUTION_MIN_SPEED) {
    const v = racer.speed;
    const ux = racer.vx / v;
    const uy = racer.vy / v;
    const aBrake = Math.max(20, estimateBrakingDecel(spec, v, { surface: aiSurf, handlingFactor }));
    const look = (v * v) / (2 * aBrake) + 12;
    const face = sweepFace(track, racer.x, racer.y, racer.x + ux * look, racer.y + uy * look, racer.z,
      faceClimbSlope(aiLiftFactor), FLANK_PROBE);
    if (face) {
      const into = Math.max(0.15, -(ux * face.nx + uy * face.ny));
      const vAtFace = FLANK_SAFE_SPEED / into;
      const gap = Math.hypot(face.x - racer.x, face.y - racer.y);
      const vAllowed = Math.sqrt(vAtFace * vAtFace + 2 * aBrake * gap);
      if (v > vAllowed) {
        faceCaution = true;
        throttle = 0;
        brake = Math.max(brake, clamp(0.4 + (v - vAllowed) / 30, 0.4, 1));
      }
    }
  }

  // Lift off before a crest or drop that would launch this car into a damaging landing (real
  // ballistics, no flight help). Designed jumps that need launch speed are left to the jump logic.
  let liftingOff = false;
  ai.crestCheckTimer = (ai.crestCheckTimer || 0) - dt;
  if (racer.airborne || racer.finished || approachingJump || (ai.activeBranchIdx >= 0 && !activeBranchPath) || ai.goAroundSplineIdx >= 0 || racer.speed < 50) {
    ai.crestSafeSpeed = 0;
    ai.crestCoastSpeed = 0;
    ai.crestDist = 0;
  } else if (ai.crestCheckTimer <= 0) {
    ai.crestCheckTimer = 0.1;
    // Accept a small hit while healthy; tread carefully when integrity is low.
    const budget = damageBudget(racer.integrity);
    const crest = crestLiftOffSpeed(racer, track, guideT, ai.currentLane, budget, activeBranchPath);
    ai.crestSafeSpeed = crest ? crest.safeSpeed : 0;
    ai.crestDist = crest ? crest.dist : 0;
    ai.crestCoastSpeed = crest ? crest.vCoast : 0;
  } else if (ai.crestDist > 0) {
    ai.crestDist = Math.max(0, ai.crestDist - racer.speed * dt);
  }
  if (ai.crestSafeSpeed > 0) {
    // Lift only as late as coasting (rolling, terrain and aero drag, gravity on the grade; engine
    // braking is extra margin) still reaches the lip at the safe speed; brake once even coasting
    // would arrive too fast.
    if (ai.crestCoastSpeed >= ai.crestSafeSpeed - CREST_LIFT_MARGIN) {
      liftingOff = true;
      throttle = 0;
      if (ai.crestCoastSpeed > ai.crestSafeSpeed + CREST_LIFT_MARGIN) {
        brake = Math.max(brake, clamp((ai.crestCoastSpeed - ai.crestSafeSpeed) / 25, 0.3, 1));
      }
    }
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

  const canBoostNow = !racer.airborne && racer.surface !== SURFACE_TYPES.PIT_STRIP && !racer.finished && !liftingOff && !boulderCaution && !faceCaution;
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

  // 3-point turn / wall-escape / stuck-line reverse recovery
  let reverse = false;
  let finalSteer = steer;
  if (!racer.finished && !racer.airborne) {
    if (ai.reverseRunupTimer > 0) {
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
    } else if (ai.escapeTimer > 0 && ai.recoverySteer) {
      throttle = Math.min(throttle || 0.75, 0.75);
      brake = 0;
      boost = false;
      finalSteer = ai.recoverySteer;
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
    lean: 0, // physics v5 has no lean; the AI gets no control a human lacks
    drift: !reverse && wantsDrift,
    boost,
    toggle4wd,
  };
}
