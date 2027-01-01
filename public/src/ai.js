// Stat-aware AI rallycross drivers:
// 1. Route planning: at track forks (rocky dirt shortcuts & smooth asphalt bypasses), compares
//    the branch with the main span it bypasses from their baked route costs (route-bake.js: per
//    segment seconds, damage and stalls of four benchmark builds, measured offline on five lines
//    across the road). The racer's chassis benchmark is scaled to its own build; integrity
//    (wear price, routes that would break the car), route danger against the rig's and driver's
//    risk tolerance, live boulders, pits, boost and drift are priced live.
// 2. Lane optimization: evaluates candidate lateral lanes ahead using track-surface.png
//    and track-height.png to avoid unclimbable hills, rapid-incline damage, rocks,
//    grass, and walls while hugging optimal corners and pit strips.

import { getVehicleHeight } from './config.js';
import { SURFACE_TYPES } from './track-data.js';
import { driveSurfaceFor } from './track.js';
import { hasRacerCapability } from './part-hooks.js';
import {
  terrainRoughness,
  lowLiftVulnerability,
  computeDriftWearRate,
  applyBotAssist,
  computeWaterSpeedScale,
  LOW_INTEGRITY_ACTION_FLOOR,
  BOOST_POWER_MULT,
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
  contactGravity,
  CONTACT_DROOP,
  GRAVITY,
  LIFT_FACTOR_MAX,
  MASS_MIN,
  MASS_MAX,
  drivelineFromSpec,
  slopeSin,
  boulderImpactDamage,
  vehicleImpactDamage,
  vehicleImpactDeltaV,
  contactHeight,
} from './physics.js';

import { sustainedSpeed, maxClimbGrade, cruisePull, longitudinalBudget, cornerSpeedForCurvature, fullLockYawRate, minRadiusSpeed } from './sim/route-model.js';
import {
  aiCornerSpeed,
  damageBudget,
  SHARP_CORNER,
  CREST_SLOPE_SPAN,
  CREST_CONTACT_PROBES,
  SEG,
  BUILD,
  getRouteBake,
  lapWearProfile,
  routeArchetypeFor,
  routeRowsForSpec,
} from './route-bake.js';
import { aiTraceActive, emitAIDecision } from './ai/trace.js';
import { boostDrainRate, boostGainOn, refillDistance, expectedWearAhead, boostFloor, spendGainBar, routeBoostCredit, lapBoostBar, boostGainFloor, BOOST_MIN_GAIN } from './ai/boost-policy.js';
import { guidePosition, guideCorridor, groundKey, junctionCorridor, JUNCTION_LEAD } from './ai/corridor.js';
import { applyDriverProfile, profileSeedKey, prof } from './ai/driver-profile.js';
import { resolveBehaviorContext, isRival } from './ai/behavior-context.js';
import { skillMargins, stepLapse, cupMastery, cupAssist, LAPSE_CHECK_SEC } from './ai/skill.js';
import { chooseManeuver, driveManeuver, planEnvelope, maneuverPath, scaledEnvelope, MAN_SLIDE_SPEED, MAN_HOLD_SEC, MAN_HOLD_MAX, MAN_HOLD_ERR, MAN_HOLD_LEFT } from './ai/maneuver.js';
import { updatePressure, pressureReserve, pressureWear, pressureRisk } from './ai/race-pressure.js';
import { planLine, locateOnPlan, pointAlongPlan, allowedSpeedNow, walkChain, PLAN_STEP } from './ai/line-planner.js';

// Same radius resolveBoulderCollisions uses for a racer.
const AI_RACER_RADIUS = 4.75;
// Route pricing of boulder fields. Re-measured Phase 6 with the corridor AI (72 races, 4 benchmark
// builds x 9 boulder maps x 2 seeds, 386 passes): of the boulders a bot passed within racer radius +
// boulder radius + 6 wu, it hit 19% (street 20%, compact 20%, SUV 12%, truck 22%; was 36% with the
// lane AI). The rate does not depend on road width (every boulder sits on 40-60 wu half-width road).
// Seconds a route is charged per point of expected Integrity loss (x1.25 below 75, x1.85 below 55).
// Integrity a route does not cost is spent on boost, so a point is worth what boost buys with it:
// 0.037 s per point measured (30 races, 6 maps x 5 builds, boost on vs off). Re-measured Phase 6
// (45 races, 6 maps x 4 benchmark builds x 2 seeds, after the boost exchange floor): pooled 0.032,
// median 0.027, but 0.003 for the rally compact, 0.020 SUV, 0.078 truck (street car: almost no
// ground boost left). Kept at 0.04: the spread between classes is the finding, not the mean.
const WEAR_SEC_PER_POINT = 0.04;
const BOULDER_ENCOUNTER_CLEARANCE = 6;
const BOULDER_HIT_RATE = 0.19;
// A bot already on a branch goes back to the main road only when that saves this share of the
// rest of the branch.
const BRANCH_LEAVE_FRACTION = 0.06;
// wu from a branch's first point within which a bot committed at the fork, still short of it, is
// on its way in (the fork mouth can sit well off the main road's line).
const BRANCH_ENTRY_REACH = 220;
// Groove-following lane on dirt sections: search step and reach across the road (wu).
const GROOVE_STEP = 2;
const GROOVE_SEARCH = 30;
// Lane whose way from the car crosses a face this car cannot climb: priced like scenery in the way.
const LANE_FACE_COST = 290;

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
// Run-ups at one climb before the bot stops backing down it: past this it is a slope it cannot take
// from here (a bank it stalled into, a ditch), and it turns out of it with the three-point escape
// it uses at walls. (Backing down it again and again, pinned against whatever is behind, never ended.)
const RUNUP_MAX_ATTEMPTS = 4;
// wu/s the bot backs down a climb at for a run-up: faster, down the very slope it stalled on, it
// rolls far past any run-up it needs (65 wu/s backwards, 120 wu off the road onto the grass).
const RUNUP_REVERSE_MAX = 30;
const RUNUP_REVERSE_OVER = 1.4;    // x RUNUP_REVERSE_MAX: past this the bot drives against the roll
const RUNUP_ROLL_MIN = 2;          // wu/s of backward roll that counts as rolling (under AUTO_REVERSE_MAX_SPEED)
const FACE_CAUTION_MIN_SPEED = 40;
// wu/s: lift this far before coasting would only just reach a crest's safe speed (one 0.1 s check of slack).
const CREST_LIFT_MARGIN = 4;
// wu/s under a crest's safe speed the speed the car would coast to it must stay for it to boost
// toward it: a boosting truck gains this much in a few tenths, faster than the lift-off can take
// it back off before the lip.
const CREST_BOOST_MARGIN = 20;
const CREST_LAND_OVER = 6;                      // wu/s a crest flight may land above the line's allowed speed there
const CREST_LINE_MISS = 20;                     // wu a crest flight may land off the line it would have driven (no steering in the air)
const CREST_LANE_BLEND = 60;                    // wu over which the walk moves from the car's lane to the chosen one
const AIM_PULL_IN = [0.6, 0.35, 0.18];
const MAIN_LANE_FRACS = [-0.70, -0.48, -0.26, 0, 0.26, 0.48, 0.70];
const BRANCH_LANE_FRACS = [-0.62, -0.32, 0, 0.32, 0.62];
const LANE_LEEWAY_COST_MARGIN = 11.0;
// Racing line (ai/line-planner.js): replanned every skillMargins(ai).replanSec (ai/skill.js;
// staggered by slot), or at once when the car is this far off its line, changes guide, or nears
// the end of the plan.
// The line is planned on boosted speeds over the boost the bot has in hand above its floor (at most
// PLAN_BOOST_MAX_SEC of it, at no less than PLAN_BOOST_REF_SPEED wu/s), unless boost is held off
// for longer than PLAN_BOOST_COOLDOWN_OK s.
const PLAN_BOOST_MAX_SEC = 2.5;
const PLAN_BOOST_REF_SPEED = 120;
const PLAN_BOOST_COOLDOWN_OK = 0.3;
// Straight boost on a planned line: seconds of boosted acceleration the envelope must leave to start
// a burst and to keep one going, how far (wu/s) below the envelope the boosted speed must stay, the
// heading error past which the car is pointing too far off to boost, and the least gain (s saved
// per s of boost, boostGainOn) worth the wear.
const BOOST_START_SEC = 0.5;
const BOOST_KEEP_SEC = 0.15;
/**
 * Seconds a planned-line straight or climb burst rides on past the last tick its checks all
 * passed: the runway, turn-room and heading checks flicker as the line is replanned, and a burst
 * cut by each flicker came in spurts of a tenth of a second that never built the boosted speed.
 * Time in the air does not count (boost does nothing there; the burst picks up on landing). Hard
 * reasons end it at once: a brake, over the envelope, a turn it is too fast for, a crest, face,
 * boulder or pit, or the integrity floor.
 */
const BOOST_HOLD_SEC = 0.45;
const BOOST_ENVELOPE_GAP = 4;
const BOOST_PLAN_HEADING = 0.6;
const PLAN_OFFLINE_ERR = 12;
// Slip (rad) on a water bank from which a harder cup's driver steers against it, and the most it adds.
const BANK_SLIDE_SLIP = 0.12;
const BANK_SLIDE_MAX = 0.7;
// Pure pursuit on the planned line: look-ahead wu at rest and per wu/s.
const PLAN_LOOK_BASE = 22;
const PLAN_LOOK_GAIN = 0.26;
const PLAN_LOOK_MAX = 95;
/** Look-ahead of at least this share of the car's tightest turning radius at its speed... */
const PLAN_LOOK_TURN_SHARE = 0.5;
/** ...and never shortened (for a snaking plan) below this share of it. */
const PLAN_LOOK_TURN_FLOOR = 0.3;
/** Widest the plan may bow away from the pursuit chord (wu) before the lookahead is shortened. */
const PLAN_CHORD_TOL = 2.5;
const PLAN_CHORD_SHRINKS = 4;
// wu/s over the line's envelope before the bot brakes (below it, it feathers the throttle).
const PLAN_BRAKE_OVER = 3;
const PLAN_FEATHER_BAND = 6;
// Share of the full-lock curvature the steering may ask for before the bot slows, and the speed it
// never slows below for that (steering needs speed to turn the car).
const PLAN_TURN_USE = 0.9;
const PLAN_TURN_FLOOR = 30;
/** Seconds the pursuit turn must stay too fast before the bot brakes for it (it lifts at once). */
const PLAN_TURN_BRAKE_SEC = 0.12;
/**
 * Heading error (rad) the turn cap leaves to be taken out at the car's own pace: the line's bends
 * are already in its envelope, and a few degrees off the aim only means rejoining the line a
 * little later. (Asked of a slow-steering lifted truck at speed, a 6 degree error over the
 * look-ahead was already more than full lock, so it lifted and braked on every wobble.)
 */
const PLAN_TURN_ERR_FREE = 0.12;
// The allowance comes in over this speed range (wu/s): slow, in a tight turn, every degree of
// heading is the turn itself, and the car slows for all of it.
const PLAN_TURN_FREE_V0 = 60;
const PLAN_TURN_FREE_V1 = 120;
/**
 * Seconds the car must stay over the plan's envelope before it brakes for it (it lifts at once),
 * unless it is more than PLAN_ENV_BRAKE_NOW wu/s over. One replan: a corner on the line is in the
 * next plan too, while a dip that only one plan shows (the line it picked from near-equal ones)
 * is gone by then, and braking for it cost the boost run and the speed.
 */
const PLAN_ENV_BRAKE_SEC = 0.1;
const PLAN_ENV_BRAKE_NOW = 25;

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
    // Planned racing line (ai/line-planner.js): where it starts, its points and speed envelope.
    replanTimer: (slotIndex % 6) / 60,
    turnOverTimer: 0,
    // Seconds over the plan's envelope (a brake is confirmed by the next replan) and seconds a
    // planned-line boost burst still rides through a check that fails for a moment.
    envOverTimer: 0,
    boostHold: 0,
    // Least boost gain worth spending on (boostGainBar), from the road ahead to the next pit.
    boostGainBar: 0,
    planGuide: -1,
    planEnter: -1,
    planDir: 1,
    planS0: 0,
    planOx: 0,
    planOy: 0,
    planCost: 0,
    planLat: [],
    planX: [],
    planY: [],
    planV: [],
    rngState: seed != null ? (((seed >>> 0) ^ Math.imul(slotIndex + 1, 0x9e3779b1)) >>> 0) : null,
    // Driver profile (ai/driver-profile.js): class personality with a small seeded individuality.
    profileSeed: profileSeedKey(seed, slotIndex),
    // Ram intent: the rival it is going for ('' = none), seconds left on that commitment, and
    // seconds before it may go for each rival again (by racer id).
    ramTarget: '',
    ramTimer: 0,
    ramCooldowns: {},
    // Race pressure (ai/race-pressure.js) and the skill lapse clock (ai/skill.js).
    pressChase: 0,
    pressDefend: 0,
    lapseCheck: LAPSE_CHECK_SEC * (1 + (slotIndex % 8) / 8),
    lapseLeft: 0,
    lapseCount: 0,
    // Cornering technique under way (ai/maneuver.js): '' = the planner's grip line. Its entry
    // speed scale, raised envelope at the plan's points, slide direction (0 = not sliding),
    // seconds to the next comparison, and how many techniques were started.
    manType: '',
    manScale: 1,
    manV: [],
    manSlide: 0,
    manTimer: 0,
    manHold: 0,
    manHeld: 0,
    manCount: 0,
  };
  // The cup's help to its bots (ai/skill.js CUP_ASSIST), on this bot's own copy of its spec.
  const assist = cupAssist(racer, difficulty);
  racer.ai.assistBoost = assist.boost;
  racer.ai.assistDrift = assist.drift;
  racer.ai.assistSteer = assist.steer;
  racer.spec = applyBotAssist(racer.spec, racer.ai);
  if (racer.spec) applyDriverProfile(racer.ai, racer.spec, racer.ai.profileSeed);
}

const forkBendMemo = new WeakMap();

/** Mean curvature (1/wu) of the way from the main road into a branch (junctionCorridor), and the painted ground at the fork. */
function forkBend(track, branchIdx) {
  let memo = forkBendMemo.get(track);
  if (!memo) { memo = []; forkBendMemo.set(track, memo); }
  if (memo[branchIdx]) return memo[branchIdx];
  const j = junctionCorridor(track, branchIdx, 'entry');
  const p = track.branches[branchIdx].entryPoint;
  let turn = 0;
  if (j) for (let k = 0; k < j.n; k++) turn += (j.station(k).kappa || 0) * j.ds;
  memo[branchIdx] = { kappa: j ? Math.abs(turn) / Math.max(1, j.len) : 0, surf: p ? track.getSurfaceAt(p.x, p.y) : null };
  return memo[branchIdx];
}

/**
 * Highest speed now from which the car can still brake to the corner speed of the turn into the
 * branch it is about to take. Infinity when it is taking none or is already in the turn.
 */
export function forkEntrySpeedNow(racer, track, ai, surface) {
  const i = ai.activeBranchIdx >= 0 ? ai.activeBranchIdx : ai.approachingBranchIdx;
  const br = i >= 0 && track.branches ? track.branches[i] : null;
  if (!br) return Infinity;
  const dT = forwardDeltaT(racer.trackT, br.entryT);
  const dist = dT * track.totalLength - JUNCTION_LEAD;
  if (!(dist > 0) || dT > 0.3) return Infinity;
  const bend = forkBend(track, i);
  if (!(bend.kappa > 1e-4)) return Infinity;
  const isRain = Boolean(track.isRain);
  const ground = driveSurfaceFor(track, bend.surf);
  const margins = skillMargins(ai);
  const vTurn = Math.max(minRadiusSpeed(racer.spec, ground, { isRain }), cornerSpeedForCurvature(racer.spec, ground, bend.kappa / margins.cornerUse, { isRain }));
  if (!(vTurn < racer.speed)) return Infinity;
  const decel = Math.max(10, margins.brakeUse * estimateBrakingDecel(racer.spec, racer.speed, { surface, isRain }));
  return Math.sqrt(vTurn * vTurn + 2 * decel * dist);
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
function crestLiftOffSpeed(racer, track, guideT, lane, budget, branchPath = null, linePointAt = null, lineAllowedAt = null) {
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
  // On a planned line the walk follows the line itself.
  const pointAt = linePointAt || ((d) => {
    const sp = sampleAhead(d);
    const l = laneNow + (lane - laneNow) * Math.min(1, d / CREST_LANE_BLEND);
    return { x: sp.x + sp.nx * l, y: sp.y + sp.ny * l, tx: sp.tx, ty: sp.ty };
  });
  const flat = longitudinalBudget(spec, driveSurfaceFor(track, racer.surface), 0, speed, { isRain: Boolean(track.isRain) });
  const mass = Math.max(0.2, flat.mass);
  const cda = drivelineFromSpec(spec).cda ?? spec.cda ?? 1;
  const aThrottleFlat = (flat.drive - flat.resist) / mass;
  const aCoastFlat = -flat.resist / mass;
  let vT2 = speed * speed;
  let vC2 = speed * speed;
  let prev = pointAt(0);
  let prevH = contactHeight(track, prev.x, prev.y);
  // Heights behind the lip: the body's vertical speed follows a filtered ground slope (the racer
  // step's ground-speed filter), so the launch slope is taken over CREST_SLOPE_SPAN, not one step.
  const back = [prevH, prevH, prevH];
  for (let d = STEP; d <= reach; d += STEP) {
    const lip = pointAt(d);
    const hLip = contactHeight(track, lip.x, lip.y);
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
    const groundAt = (dd) => contactHeight(track, lip.x + lip.tx * dd, lip.y + lip.ty * dd);
    const landingCost = (v) => {
      // Stays in contact if the ground keeps within the droop of the arc for the next few metres.
      // A grounded body is pulled down by gravity plus this build's downforce at that speed (the
      // racer step's contactGravity), so a car with a spoiler holds crests a bare car floats off.
      const gContact = contactGravity(spec, v);
      let leaves = false;
      for (const dd of CREST_CONTACT_PROBES) {
        const t = dd / Math.max(1, v);
        const arcZ = hLip + v * approach * t - 0.5 * gContact * t * t;
        if (groundAt(dd) < arcZ - CONTACT_DROOP) { leaves = true; break; }
      }
      if (!leaves) return 0;
      const offTrack = (f) => {
        // A flight that comes down on a wall or out of bounds ends the race: no budget covers it.
        const surf = track.getSurfaceAt(lip.x + lip.tx * f.distance, lip.y + lip.ty * f.distance);
        return surf === SURFACE_TYPES.WALL || surf === SURFACE_TYPES.OUT_OF_BOUNDS;
      };
      const flight = predictFlight({ z0: hLip, vz0: v * approach, vh0: v, groundAt, cda, mass, maxT: 3, contactAccel: gContact });
      if (!flight.released) return 0;
      if (offTrack(flight)) return Infinity;
      // No steering in the air: a flight that comes down far from where the line has gone by then
      // (the line turns while the car flies straight) leaves it pointed off the road. Never
      // affordable either.
      const onLine = pointAt(d + flight.distance);
      const missX = lip.x + lip.tx * flight.distance - onLine.x;
      const missY = lip.y + lip.ty * flight.distance - onLine.y;
      if (missX * missX + missY * missY > CREST_LINE_MISS * CREST_LINE_MISS) return Infinity;
      // No brakes in the air either: coming down faster than the line allows where it lands
      // (its corner caps braked back to that point) overshoots the corner after the crest.
      if (lineAllowedAt && v > lineAllowedAt(d + flight.distance, v) + CREST_LAND_OVER) return Infinity;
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

// ---------------------------------------------------------------------------
// Route choice: branch vs main, from the baked route costs (route-bake.js).
// ---------------------------------------------------------------------------

// Seconds charged per unit of danger above the driver's risk tolerance, per second of route.
const DANGER_TIME_PER_UNIT = 1.0;
// How fast the charge per unit grows with the excess (x(1 + c x)): half a unit over doubles it.
const DANGER_EXCESS_CURVE = 2.0;
// Lift Armor from which a rig counts as built for rough ground, the armour at which it is fully
// so, and the share of the danger it would otherwise refuse that a fully capable rig accepts.
const RISK_ROUGH_ARMOR_MIN = 0.45;
const RISK_ROUGH_ARMOR_FULL = 0.65;
const RISK_ROUGH_SHARE = 0.85;
// Most a route's packed-dirt line is worth (seconds) to a driver who needs the groove, as a
// tie-break between routes that cost about the same (a personality input later).
export const ROUTE_GROOVE_TIE_SEC = 0.3;
// Stall seconds an optional route may carry before it is refused outright when the main road has
// none (below it the stall is only priced): a brief bog on a pitch is not a rollback off the road.
const BRANCH_STALL_VETO_SEC = 1.0;
// A clean AI run averages below its equilibrium speed (traffic, lines, throttle feathering).
const ROUTE_RUN_FRACTION = 0.88;
// Slow stretch (wu) around a boulder the bot passes at its pass speed.
const BOULDER_SLOW_RUN = 24;
// Integrity margin below which a route counts as breaking the car.
const ROUTE_BREAK_MARGIN = 18;
// Chosen-line surface columns of a route row and the surface each one is driven as.
const ROUTE_SURFACES = [
  [BUILD.pav, SURFACE_TYPES.PAVEMENT],
  [BUILD.trk, SURFACE_TYPES.DIRT_TRACK],
  [BUILD.dirt, SURFACE_TYPES.DIRT],
  [BUILD.rock, SURFACE_TYPES.ROCKS],
  [BUILD.other, SURFACE_TYPES.OFFROAD],
];

export { boostGainOn };

/**
 * Integrity the bot keeps in hand when boosting from main-loop fraction `guideT` (boost-policy.js):
 * a reserve for one hard knock plus the wear the road will take out of this build before the next
 * pit strip or the finish. Shared by the live boost decision, the planner's boost distance and
 * route scoring, so a route is credited only with boost the bot will really spend.
 */
function liveBoostFloor(racer, track, spec, guideT, totalLaps) {
  const lapLen = guideCorridor(track, -1).len;
  const dist = refillDistance(racer, track, guideT, totalLaps);
  return boostFloor(spec, expectedWearAhead(track, spec, guideT * lapLen, dist), prof(racer.ai, 'profReserve') + pressureReserve(racer.ai), cupMastery(racer.ai).reserve);
}

/**
 * Boost budget along the road: the least gain (boostGainOn) worth a second of boost from here to
 * where the integrity comes back (the next pit strip ahead, else the finish), so the integrity the
 * bot holds above its boost floor goes on the ground where boost pays this build most. A lifted
 * truck spends it on dirt and rock (and pavement only with a budget to spare); a street car,
 * which gains most on pavement, there. The road's own surface at each BOOST_BAR_STEP, at the
 * boosted speed held there, less pit strips and bends the car must slow for; a stretch longer than
 * a lap is one lap scaled. Ground the budget only half covers is left out. Recomputed with the
 * route recheck.
 */
const BOOST_BAR_STEP = 16;
const boostGroundMemo = new WeakMap();
function boostGround(spec, surf, lift, isRain) {
  let m = boostGroundMemo.get(spec);
  if (!m) { m = new Map(); boostGroundMemo.set(spec, m); }
  const key = `${surf}|${isRain ? 1 : 0}`;
  let g = m.get(key);
  if (!g) {
    const vB = sustainedSpeed(spec, surf, 0, { liftFactor: lift, isRain, powerMult: BOOST_POWER_MULT });
    g = { gain: boostGainOn(spec, surf, lift, 0, isRain), vB };
    m.set(key, g);
  }
  return g;
}

function boostGainBar(racer, ai, track, spec, lift, floor, guideT, totalLaps) {
  const lapLen = guideCorridor(track, -1).len;
  const dist = refillDistance(racer, track, guideT, totalLaps, BOOST_BAR_STEP);
  const walk = Math.min(dist, lapLen);
  if (walk < BOOST_BAR_STEP) return BOOST_MIN_GAIN;
  const left = Math.max(0, racer.integrity - floor) / boostDrainRate(spec);
  // On the line this build drives round the loop (corner caps included), where there is one.
  const fromLap = lapBoostBar(lapWearProfile(track, spec), guideT * lapLen, dist, left);
  if (fromLap !== null) return fromLap;
  const scale = dist / walk;
  const chain = { guide: ai.planGuide, s0: ai.planS0, dir: ai.planDir, enter: ai.planEnter };
  const isRain = Boolean(track.isRain);
  const byGain = new Map();
  for (let d = BOOST_BAR_STEP / 2; d < walk; d += BOOST_BAR_STEP) {
    const st = walkChain(track, chain, d).st;
    if (!st.valid) continue;
    // Painted surface for pits and walls, driven surface (this weather's) for what boost gains.
    const raw = st.raw[st.reach];
    if (raw === SURFACE_TYPES.PIT_STRIP || raw === SURFACE_TYPES.WALL || raw === SURFACE_TYPES.OUT_OF_BOUNDS) continue;
    const surf = st.surf[st.reach];
    const g = boostGround(spec, surf, lift, isRain);
    if (!(g.gain > BOOST_MIN_GAIN) || !(g.vB > 0)) continue;
    if (cornerSpeedForCurvature(spec, surf, Math.abs(st.kappa), { isRain }) < g.vB * 0.8) continue;
    const key = Math.round(g.gain * 100);
    byGain.set(key, (byGain.get(key) || 0) + (BOOST_BAR_STEP / g.vB) * scale);
  }
  return spendGainBar(byGain, left);
}

// A route's rows for one racer spec: per-segment seconds, damage and stall on the line this build
// drives (route-bake.js routeRowsForSpec: the bake's own search, run for this build), with what
// boost gains on that line's ground. Keyed by spec identity (a broken part gives the racer a new
// spec object), so stale rows are never read.
const routeRowsCache = new WeakMap();

function routeRowsFor(spec, track, bake, branchIdx, side) {
  let bySpec = routeRowsCache.get(spec);
  if (!bySpec) {
    bySpec = new Map();
    routeRowsCache.set(spec, bySpec);
  }
  const cacheKey = `${bake.key}|${groundKey(track)}|${branchIdx}|${side}`;
  const hit = bySpec.get(cacheKey);
  if (hit) return hit;

  const segs = side === 'branch' ? bake.segs : bake.main;
  const rows = routeRowsForSpec(track, branchIdx, side, spec);
  const lift = clamp(spec.liftFactor ?? 0.5, 0, LIFT_FACTOR_MAX);
  const out = segs.map((sg, k) => {
    const r = rows[k];
    // Seconds a second of boost saves here: how much faster this build holds speed boosted on the
    // ground its line crosses.
    let boostGain = 0;
    let wsum = 0;
    for (const [col, surf] of ROUTE_SURFACES) {
      const f = r[col];
      if (!(f > 0)) continue;
      boostGain += f * boostGainOn(spec, surf, lift, r[BUILD.rough], Boolean(track.isRain));
      wsum += f;
    }
    return {
      len: sg[SEG.len],
      t: r[BUILD.t],
      dmg: r[BUILD.dmg],
      // A narrow exposed crown (the ridge column) stalls whatever line is driven on it.
      stall: r[BUILD.stall] + sg[SEG.ridge],
      boostGain: wsum > 0 ? boostGain / wsum : 0,
      // Share of the segment's line where the build can hold its boosted speed.
      runShare: r[BUILD.len] > 0 ? clamp(r[BUILD.run] / r[BUILD.len], 0, 1) : 0,
      turn: sg[SEG.turn],
      pav: r[BUILD.pav],
      trk: r[BUILD.trk],
      off: r[BUILD.dirt] + r[BUILD.rock] + r[BUILD.other],
    };
  });
  const result = { archetype: routeArchetypeFor(spec), rows: out };
  bySpec.set(cacheKey, result);
  return result;
}

/**
 * How much route danger (0..1) this driver accepts: better rigs and better drivers accept more,
 * a damaged car less. The best rigs with top drivers ignore all but the worst danger.
 */
export function routeRiskTolerance(racer) {
  const spec = racer.spec || {};
  const rig = clamp(Number.isFinite(spec.rigQuality) ? spec.rigQuality : 0.5, 0, 1);
  const skill = racer.ai && Number.isFinite(racer.ai.skill) ? racer.ai.skill : 1;
  let base = clamp(0.15 + 0.45 * rig + 0.30 * clamp((skill - 0.95) / 0.15, 0, 1), 0, 1);
  // Rough-ground capability: a lifted, armoured rig is built for the rocky, hilly ground route
  // danger marks (its damage, stalls and landings are priced on their own), a street car is not.
  const liftArmor = clamp(spec.liftArmor ?? (clamp(spec.liftFactor ?? 0.5, 0, LIFT_FACTOR_MAX) * 0.78), 0, 0.92);
  const roughCap = clamp((liftArmor - RISK_ROUGH_ARMOR_MIN) / (RISK_ROUGH_ARMOR_FULL - RISK_ROUGH_ARMOR_MIN), 0, 1);
  base += (1 - base) * roughCap * RISK_ROUGH_SHARE;
  const integrity = Number.isFinite(racer.integrity) ? racer.integrity : 100;
  return clamp(base * (0.55 + 0.45 * clamp((integrity - 30) / 70, 0, 1)) * prof(racer.ai, 'profRisk') * pressureRisk(racer.ai), 0, 1);
}

function isTInSpan(t, startT, spanT) {
  let d = t - startT;
  if (d < 0) d += 1;
  return d >= 0 && d <= spanT;
}

/** Points along a route from fraction u0 on (branch samples, or the main spline it bypasses). */
function routePathPoints(track, branch, side, u0) {
  if (side === 'branch') {
    const pts = branch.pts || [];
    const i0 = Math.max(0, Math.floor(u0 * (pts.length - 1)));
    return pts.slice(i0).map((p) => ({ x: p.x, y: p.y, halfWidth: Number.isFinite(p.halfWidth) ? p.halfWidth : branch.halfWidth }));
  }
  const sp = track.spline || [];
  const n = sp.length;
  if (n < 2) return [];
  const span = ((branch.exitIdx - branch.entryIdx) % n + n) % n;
  const defHalfW = track.mapDef.trackHalfWidth || 44;
  const out = [];
  for (let k = Math.floor(u0 * span); k <= span; k++) {
    const p = sp[(branch.entryIdx + k) % n];
    out.push({ x: p.x, y: p.y, halfWidth: Number.isFinite(p.halfWidth) ? p.halfWidth : defHalfW });
  }
  return out;
}

/**
 * Live boulders on a route, priced as an expectation: each is met with the chance that the bot's
 * path crosses its encounter band, passed at its pass speed and hit at the measured rate.
 */
function routeBoulderCost(spec, integrity, path, boulders, vRoute) {
  if (!boulders || boulders.length === 0 || path.length < 2) return { dmg: 0, time: 0 };
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  let maxHalfW = 0;
  for (const p of path) {
    minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
    maxHalfW = Math.max(maxHalfW, p.halfWidth || 0);
  }
  const pad = maxHalfW + 12;
  let dmg = 0;
  let time = 0;
  for (const b of boulders) {
    if (!b || b.hit || b.despawned) continue;
    if (b.x < minX - pad || b.x > maxX + pad || b.y < minY - pad || b.y > maxY + pad) continue;
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1];
      const c = path[i];
      const dx = c.x - a.x;
      const dy = c.y - a.y;
      const len2 = Math.max(1e-6, dx * dx + dy * dy);
      // Each boulder belongs to the one segment it lies alongside (projection inside [0, 1)).
      const u = ((b.x - a.x) * dx + (b.y - a.y) * dy) / len2;
      if (u < 0 || u >= 1) continue;
      const halfW = c.halfWidth || a.halfWidth || 44;
      if (Math.hypot(b.x - (a.x + dx * u), b.y - (a.y + dy * u)) > halfW) continue;
      const band = 2 * (AI_RACER_RADIUS + b.radius + BOULDER_ENCOUNTER_CLEARANCE);
      const pMeet = Math.min(1, band / Math.max(band, 2 * halfW));
      const vPass = Math.min(vRoute, boulderPassSpeed(spec, b, integrity));
      dmg += pMeet * BOULDER_HIT_RATE * boulderImpactDamage(spec, b.weightFactor ?? 1, vPass * 0.7);
      time += pMeet * Math.max(0, BOULDER_SLOW_RUN / vPass - BOULDER_SLOW_RUN / Math.max(18, vRoute));
      break;
    }
  }
  return { dmg, time };
}

/**
 * Cost of a route (seconds, with integrity, wreck risk, danger and pits priced in) from fraction
 * u0 on, for this racer now. Per-segment seconds, damage and stalls on the line this build drives
 * come from the route search (routeRowsFor); live here are the racer's integrity (wear
 * price, whether the route would break the car), its risk tolerance against the route's danger,
 * live boulders, pit healing, and boost and drift time on what is left of the route.
 */
function scoreBakedRoute(racer, track, branch, branchIdx, bake, side, u0, meta) {
  const spec = racer.spec;
  const { archetype, rows } = routeRowsFor(spec, track, bake, branchIdx, side);
  const liftFactor = clamp(spec.liftFactor ?? 0.5, 0, LIFT_FACTOR_MAX);
  const handlingFactor = spec.handlingFactor ?? 1.0;
  const weightFactor = clamp(spec.weightFactor ?? 1.0, 0.65, 1.85);
  const driveMode = spec.drivetrainMode || racer.drivetrainMode || 'AWD';
  const wearArmor = clamp(spec.wearArmor ?? 0, 0, 0.70);
  const integrity = Number.isFinite(racer.integrity) ? racer.integrity : 100;

  let len = 0;
  for (const r of rows) len += r.len;
  const s0 = u0 * len;
  let acc = 0;
  let totalTime = meta.entryPenaltySec || 0;
  let routeDmg = 0;
  let stallRisk = 0;
  const straightRuns = [];
  let driftCornerTime = 0;
  let restLen = 0;
  let pav = 0;
  let trk = 0;
  let off = 0;
  for (const r of rows) {
    const a = acc;
    acc += r.len;
    if (acc <= s0) continue;
    const f = a >= s0 ? 1 : (acc - s0) / Math.max(1e-6, r.len);
    const t = r.t * f;
    totalTime += t;
    routeDmg += r.dmg * f;
    stallRisk += r.stall * f;
    if (r.runShare > 0) straightRuns.push(t * r.runShare, r.boostGain);
    if (r.turn >= 0.20) driftCornerTime += t;
    restLen += r.len * f;
    pav += r.pav * r.len * f;
    trk += r.trk * r.len * f;
    off += r.off * r.len * f;
  }
  const norm = Math.max(1e-6, pav + trk + off);
  const offShare = off / norm;
  const terrainClass = offShare >= 0.5 ? 'DIRT' : ((trk + off) / norm >= 0.4 ? 'DIRT_TRACK' : 'PAVEMENT');
  const isPavement = terrainClass === 'PAVEMENT';
  const isDirtTrack = terrainClass === 'DIRT_TRACK';

  const vRoute = restLen / Math.max(0.2, totalTime);
  const boulder = meta.boulders && meta.boulders.length > 0
    ? routeBoulderCost(spec, integrity, routePathPoints(track, branch, side, u0), meta.boulders, vRoute)
    : { dmg: 0, time: 0 };
  totalTime += boulder.time;

  // Pit strip healing available along this route (from pre-scanned Track metadata).
  const missingInt = clamp(100 - integrity, 0, 100);
  const routePitNeed = Math.pow(missingInt / 100, 1.25);
  let totalPitLength = 0;
  for (const pit of meta.pitStrips || []) totalPitLength += Math.max(0, pit.length || 0);
  const baseCruiseSpeed = Math.max(40, (spec.topSpeed || 120) * ROUTE_RUN_FRACTION);
  const pitTime = totalPitLength / Math.max(40, baseCruiseSpeed * 0.90);
  const rawHeal = totalPitLength > 0 ? 42 * pitTime : 0;
  const effectiveHeal = Math.min(missingInt, rawHeal);

  const totalWear = routeDmg + boulder.dmg;
  // Pits on the route also repair what the route itself costs (up to full integrity), so two routes
  // that both reach a pit still differ by the damage each takes. Negative = the route ends healthier.
  const healApplied = Math.min(rawHeal, missingInt + totalWear);
  const netWear = totalWear - healApplied;
  const integrityMargin = integrity - totalWear + effectiveHeal;
  const breaks = integrityMargin < ROUTE_BREAK_MARGIN;

  // Boost and drift share one budget: the integrity the route leaves above the floor the bot keeps
  // once past it (meta.boostFloor: reserve + the wear after the merge to the next pit or the
  // finish, liveBoostFloor), spent best gain first over the route's boostable runs as the live
  // policy spends it (routeBoostCredit), then what is left on drift.
  const boostIntFloor = Number.isFinite(meta.boostFloor) ? meta.boostFloor : boostFloor(spec, 0, prof(racer.ai, 'profReserve'), cupMastery(racer.ai).reserve);
  const usableBudget = Math.max(0, integrityMargin - boostIntFloor);
  const boostWearPerSec = boostDrainRate(spec);
  const credit = routeBoostCredit(straightRuns, usableBudget / boostWearPerSec, boostGainFloor(spec, cupMastery(racer.ai).exchange));
  const straightBoostSec = credit.sec;
  const boostTimeSaved = credit.saved + (meta.boostPads || []).length * 0.35;

  let driftTimeSaved = 0;
  const canDrift = driveMode !== 'FWD' && !spec.rearBrakesBroken && handlingFactor >= 0.50 && driftCornerTime > 0;
  if (canDrift) {
    const driftWearRate = computeDriftWearRate(weightFactor, baseCruiseSpeed * 0.85, wearArmor, spec.driftWearMult ?? 1);
    const usableDriftBudget = Math.max(0, usableBudget - straightBoostSec * boostWearPerSec);
    const maxDriftSec = driftWearRate > 0.5 ? usableDriftBudget / driftWearRate : driftCornerTime;
    const viableDriftSec = Math.min(driftCornerTime, maxDriftSec);
    // Drifting cuts cornering loss most effectively on pavement and dirt-track gaps.
    const surfaceDriftGain = isPavement ? 0.14 : (isDirtTrack ? 0.16 : 0.09);
    driftTimeSaved = viableDriftSec * surfaceDriftGain * clamp(handlingFactor, 0.65, 1.35);
  }

  const effectiveTime = Math.max(0.2, totalTime - boostTimeSaved - driftTimeSaved);

  // Integrity is priced at what boost buys with it; a route that would break the car is all but
  // ruled out.
  let wearPenaltySec;
  if (breaks) {
    wearPenaltySec = 30 + (ROUTE_BREAK_MARGIN - integrityMargin) * 1.4;
  } else {
    const lowIntegrityMult = integrity < 55 ? 1.85 : (integrity < 75 ? 1.25 : 1.0);
    wearPenaltySec = netWear * WEAR_SEC_PER_POINT * lowIntegrityMult * prof(racer.ai, 'profWear') * (cupMastery(racer.ai).wear ?? 1);
  }
  const pitRouteBonusSec = effectiveHeal * routePitNeed * 0.14;

  // Danger the driver does not accept costs time in proportion to how long it is exposed to it.
  // Danger far above what the driver accepts costs more than in proportion: a little is a few
  // scrapes, a lot is a wreck (compacts on a danger-1 rock path forfeit on broken parts).
  const danger = clamp(meta.danger || 0, 0, 1);
  const dangerExcess = Math.max(0, danger - routeRiskTolerance(racer));
  const riskPenaltySec = dangerExcess * (1 + DANGER_EXCESS_CURVE * dangerExcess) * DANGER_TIME_PER_UNIT * effectiveTime;

  return {
    cost: effectiveTime + wearPenaltySec - pitRouteBonusSec + stallRisk + riskPenaltySec,
    time: effectiveTime,
    wear: netWear,
    routeDamage: routeDmg,
    boulderDamage: boulder.dmg,
    stallRisk,
    wearPenaltySec,
    heal: effectiveHeal,
    boostTimeSaved,
    driftTimeSaved,
    terrainClass,
    offShare,
    grooveShare: trk / norm,
    breaks,
    danger,
    riskPenaltySec,
    archetype,
  };
}

/** The lap checkpoints of the racer step (stepRacerPhysics): lap share each opens and closes at. */
const LAP_SECTORS = [[0.22, 0.45], [0.48, 0.72], [0.74, Infinity]];
const lapVoidMemo = new WeakMap();

/**
 * Whether driving this branch end to end skips a lap checkpoint, so the lap would not count. The
 * nearest point of the main road moves along the branch as the racer step tracks it.
 */
export function branchVoidsLap(track, branchIdx) {
  let memo = lapVoidMemo.get(track);
  if (!memo) { memo = []; lapVoidMemo.set(track, memo); }
  if (memo[branchIdx] !== undefined) return memo[branchIdx];
  const br = track.branches[branchIdx];
  let voids = false;
  // A branch across the start line begins the next lap's checkpoints: not judged here.
  if (br && br.pts && br.pts.length > 1 && br.exitT > br.entryT) {
    let next = 0;
    while (next < 3 && br.entryT >= LAP_SECTORS[next][0]) next++;
    const seen = (t) => { if (next < 3 && t >= LAP_SECTORS[next][0] && t < LAP_SECTORS[next][1]) next++; };
    let idx = track.findClosestSpline(br.pts[0].x, br.pts[0].y).index;
    for (const p of br.pts) {
      const c = track.findClosestSpline(p.x, p.y, idx);
      idx = c.index;
      seen(c.t);
    }
    for (let t = br.exitT; t < 1; t += 0.002) seen(t);
    voids = next < 3;
  }
  memo[branchIdx] = voids;
  return voids;
}

/**
 * Decide whether this AI build should take `branch` or stay on the main track, from what is left
 * of each from `fromU` on (a bot already on the branch compares the rest of it with the matching
 * rest of the main road; the main span is mapped in proportion). Costs come from the branch's
 * baked route costs (route-bake.js) scaled to this build, with integrity, danger, boulders, pits,
 * boost and drift priced live.
 */
export function evaluateBranchDesirability(racer, track, branch, boulders = null, fromU = 0, opts = {}) {
  const u0 = clamp(fromU || 0, 0, 0.95);
  // The matching point of the main span (a car joining mid-span is further along one than the other).
  const mainU0 = clamp(Number.isFinite(opts.mainFromU) ? opts.mainFromU : u0, 0, 0.95);
  const branchIdx = track.branches.indexOf(branch);
  const bake = branchIdx >= 0 ? getRouteBake(track, branchIdx) : null;
  if (!bake) {
    return { take: false, deltaSec: 0, branchCost: Infinity, mainCost: 0, branchTime: Infinity };
  }

  const handlingFactor = clamp(racer.spec.handlingFactor ?? 1.0, 0.55, 1.5);
  const entryTurnPenalty = (u0 > 0 ? 0 : Math.abs(branch.entryAngleDiff || 0) * 0.42 / handlingFactor) + (opts.joinSec || 0);
  const spanStart = branch.entryT + branch.mainSpanT * mainU0;
  const spanLen = branch.mainSpanT * (1 - mainU0);
  // Pit strips and boost pads on the main-track span this branch bypasses.
  const mainPitStrips = (track.pitStrips || []).filter((pit) => {
    const midT = pit.tEnd >= pit.tStart
      ? (pit.tStart + pit.tEnd) * 0.5
      : ((pit.tStart + pit.tEnd + 1) * 0.5) % 1;
    return isTInSpan(midT, spanStart, spanLen);
  });
  const mainBoostPads = (track.boostPads || []).filter((pad) => isTInSpan(pad.t, spanStart, spanLen));

  // The floor both routes keep once past the merge: the wear from there to the next pit or finish.
  const mergeT = (branch.entryT + branch.mainSpanT) % 1;
  const routeFloor = liveBoostFloor(racer, track, racer.spec, mergeT,
    Number.isFinite(opts.totalLaps) && opts.totalLaps > 0 ? opts.totalLaps : ((track.mapDef && track.mapDef.laps) || 3));
  // Only the pit strips and pads still ahead count.
  const branchEval = scoreBakedRoute(racer, track, branch, branchIdx, bake, 'branch', u0, {
    boostFloor: routeFloor,
    entryPenaltySec: entryTurnPenalty,
    pitStrips: (branch.pitStrips || []).filter((pit) => (pit.uEnd ?? 1) >= u0),
    boostPads: (branch.boostPads || []).filter((pad) => (pad.u ?? 1) >= u0),
    boulders,
    danger: branch.danger,
  });
  const mainEval = scoreBakedRoute(racer, track, branch, branchIdx, bake, 'main', mainU0, {
    boostFloor: routeFloor,
    entryPenaltySec: 0,
    pitStrips: mainPitStrips,
    boostPads: mainBoostPads,
    boulders,
    danger: track.mainDanger,
  });

  // Groove tie-break: between near-equal routes a driver who needs the packed dirt (grooveNeedFor,
  // low rigs) leans to the one whose line runs on more of it, by at most grooveTieSec.
  const grooveTie = (Number.isFinite(opts.grooveTieSec) ? opts.grooveTieSec : ROUTE_GROOVE_TIE_SEC)
    * clamp(grooveNeedFor(clamp(racer.spec.liftFactor ?? 0.5, 0, LIFT_FACTOR_MAX)), 0, 1)
    * prof(racer.ai, 'profGroove')
    * (branchEval.grooveShare - mainEval.grooveShare);
  const branchCost = branchEval.cost - grooveTie;
  const mainCost = mainEval.cost;
  // A bot does not commit to an optional route it cannot climb under power when the main road
  // has no such climb: stalling on a narrow branch rolls it back off the road, which seconds of
  // stall time do not price. Nor does it take a route that would break the car when the other
  // would not, whatever the time.
  const branchStallsOnly = branchEval.stallRisk > BRANCH_STALL_VETO_SEC && !(mainEval.stallRisk > 0);
  let take = branchCost < mainCost && !branchStallsOnly;
  // Why: the cheaper route, unless a hard rule overrides it (listed for tools as vetoes).
  const vetoes = [];
  let reason = branchCost < mainCost ? 'branch cheaper' : 'main cheaper';
  if (branchStallsOnly && branchCost < mainCost) vetoes.push('branch-stalls');
  if (branchEval.breaks && !mainEval.breaks) {
    take = false;
    vetoes.push('branch-breaks-car');
    reason = 'branch would break the car';
  } else if (mainEval.breaks && !branchEval.breaks && !branchStallsOnly) {
    take = true;
    vetoes.push('main-breaks-car');
    reason = 'main would break the car';
  }
  // The worst rocky shortcuts (a ledge with a pit beside it) pay only when nothing goes wrong, and a
  // cheap boost makes them look quicker still: a harder cup's driver knows to leave them.
  if (branch.danger > (cupMastery(racer.ai).maxDanger ?? 1)) {
    if (take) vetoes.push('branch-too-dangerous');
    take = false;
    reason = 'branch too dangerous';
  }
  // A shortcut past a lap checkpoint costs the whole lap, however quick it is.
  if (branchVoidsLap(track, branchIdx)) {
    if (take) vetoes.push('branch-voids-lap');
    take = false;
    reason = 'branch would void the lap';
  }
  return {
    take,
    vetoes,
    reason,
    deltaSec: mainCost - branchCost,
    branchCost,
    mainCost,
    branchTime: branchEval.time,
    branchMix: branchEval.offShare,
    mainMix: mainEval.offShare,
    branchTerrainClass: branchEval.terrainClass,
    mainTerrainClass: mainEval.terrainClass,
    grooveTieSec: grooveTie,
    // Component breakdown for tools (balance-sim map view, physics-lab).
    branchDetail: routeDetail(branchEval),
    mainDetail: routeDetail(mainEval),
  };
}

function routeDetail(e) {
  const r = (v) => Math.round((v || 0) * 100) / 100;
  return {
    time: r(e.time),
    wear: r(e.wear),
    routeDamage: r(e.routeDamage),
    boulderDamage: r(e.boulderDamage),
    heal: r(e.heal),
    stall: r(e.stallRisk),
    wearPenalty: r(e.wearPenaltySec),
    danger: r(e.danger),
    riskPenalty: r(e.riskPenaltySec),
    breaks: Boolean(e.breaks),
    archetype: e.archetype,
    boostTimeSaved: r(e.boostTimeSaved),
    driftTimeSaved: r(e.driftTimeSaved),
    terrainClass: e.terrainClass,
    offShare: r(e.offShare),
    grooveShare: r(e.grooveShare),
  };
}

/** Route decision for the trace (tools only): what was compared and what it led to. */
function traceRoute(racer, branchIdx, phase, info, committed, fromU = 0) {
  emitAIDecision(racer, 'route', {
    branchIdx,
    phase,
    fromU: Math.round(fromU * 1000) / 1000,
    take: Boolean(info.take),
    committed: Boolean(committed),
    refreshed: info.refreshed !== false,
    deltaSec: info.deltaSec,
    branchCost: info.branchCost,
    mainCost: info.mainCost,
    branch: info.branchDetail || null,
    main: info.mainDetail || null,
    vetoes: info.vetoes || [],
    reason: info.reason || '',
    integrity: racer.integrity,
  });
}

/**
 * Decide (or refresh) whether to take a branch. Locked decisions reopen when integrity
 * shifts enough that remaining pit need / wear risk has meaningfully changed.
 */
function resolveBranchDecision(ai, racer, track, branch, branchIdx, forceRecheck = false, boulders = null, totalLaps = null) {
  const decisionKey = `${racer.lap}:${branchIdx}`;
  const prevInt = ai.branchDecisionIntegrity[decisionKey];
  const integrityShift = prevInt == null ? Infinity : Math.abs(racer.integrity - prevInt);
  const needsRefresh = forceRecheck || !(decisionKey in ai.branchDecisions) || integrityShift >= 8;
  if (needsRefresh) {
    const info = evaluateBranchDesirability(racer, track, branch, boulders, 0, { totalLaps });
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

// World traffic outside town follows its own lane this closely: the look-ahead along the lane
// (wu, plus seconds of travel) and how far and how finely the lane's bends are read for braking.
const TRAFFIC_LOOK_BASE = 16;
const TRAFFIC_LOOK_GAIN = 0.2;
const TRAFFIC_LOOK_MAX = 40;
// On the inside of a bend tighter than the car can turn it moves up to this far over toward its own
// shoulder first: in full once its tightest radius is (1 + 1 / gain) times the bend's, read from
// `hold` behind the car to `reach` ahead, moved over at this rate per second.
const TRAFFIC_SHOULDER_SHIFT = 18;
const TRAFFIC_SHOULDER_GAIN = 4;
const TRAFFIC_SHOULDER_REACH = 110;
const TRAFFIC_SHOULDER_HOLD = 36;
const TRAFFIC_SHOULDER_RATE = 2;
const TRAFFIC_SCAN_STEP = 12;
const TRAFFIC_BEND_SPAN = 18;
const TRAFFIC_TURN_USE = 0.8;
const TRAFFIC_BRAKE_USE = 0.6;
const TRAFFIC_MIN_SPEED = 30;

/** The point `d` wu along the main road (dir ±1) from progress `t`, `lane` wu off its centre. */
function trafficLanePoint(track, t, d, dir, lane) {
  const pts = track.spline;
  const at = (((t + (d * dir) / track.totalLength) % 1) + 1) % 1;
  // First sample at or past `at` (past the last one the road closes on sample 0).
  let lo = 0;
  let hi = pts.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (pts[mid].t < at) lo = mid + 1;
    else hi = mid;
  }
  const b = pts[lo % pts.length];
  const a = pts[(lo - 1 + pts.length) % pts.length];
  const span = (b.t - a.t + 1) % 1;
  const f = span > 1e-9 ? ((at - a.t + 1) % 1) / span : 0;
  const mix = (ka, kb) => ka + (kb - ka) * f;
  return {
    x: mix(a.x + a.nx * lane, b.x + b.nx * lane),
    y: mix(a.y + a.ny * lane, b.y + b.ny * lane),
  };
}

/**
 * How far along the road from progress `t` lane-locked traffic aims: where its lane is the look-ahead
 * away from the car. On the inside of a tight bend the lane is much shorter than the road, so this
 * reaches round the bend and the car turns in early instead of running wide across the centre.
 */
function trafficLook(racer, track, t, dir, lane) {
  const look = clamp(TRAFFIC_LOOK_BASE + racer.speed * TRAFFIC_LOOK_GAIN, TRAFFIC_LOOK_BASE, TRAFFIC_LOOK_MAX);
  let d = look;
  while (d < look * 3) {
    const p = trafficLanePoint(track, t, d, dir, lane);
    if (Math.hypot(p.x - racer.x, p.y - racer.y) >= look) break;
    d += 3;
  }
  return d;
}

/** The lane traffic wants now: its own, or further over when a bend inside it is too tight for the car. */
function trafficLaneWanted(racer, track, t, dir, lane, surf) {
  const opts = { isRain: Boolean(track.isRain) };
  const v = minRadiusSpeed(racer.spec, surf, opts);
  const yaw = fullLockYawRate(racer.spec, surf, v, opts);
  if (!(yaw > 1e-3)) return lane;
  const side = Math.sign(lane);
  let kappa = 0;
  for (let d = -TRAFFIC_SHOULDER_HOLD; d <= TRAFFIC_SHOULDER_REACH; d += TRAFFIC_SCAN_STEP) {
    const a = track.sampleAtT(t + ((d - TRAFFIC_BEND_SPAN) * dir) / track.totalLength);
    const b = track.sampleAtT(t + ((d + TRAFFIC_BEND_SPAN) * dir) / track.totalLength);
    // Positive when the road turns toward this lane's side.
    const toward = dir * side * (Math.cos(b.heading) * a.nx + Math.sin(b.heading) * a.ny);
    kappa = Math.max(kappa, toward / (2 * TRAFFIC_BEND_SPAN));
  }
  return lane + side * TRAFFIC_SHOULDER_SHIFT * clamp(((v / yaw) * kappa - 1) * TRAFFIC_SHOULDER_GAIN, 0, 1);
}

/** The speed lane-locked traffic may hold now and still take every bend of its lane ahead. */
function trafficLaneSpeed(racer, track, t, dir, lane, surf) {
  const opts = { isRain: Boolean(track.isRain) };
  const spec = racer.spec;
  const floor = Math.max(TRAFFIC_MIN_SPEED, minRadiusSpeed(spec, surf, opts));
  const aBrake = TRAFFIC_BRAKE_USE * Math.max(20, estimateBrakingDecel(spec, racer.speed, { surface: surf, handlingFactor: spec.handlingFactor ?? 1, ...opts }));
  const reach = (racer.speed * racer.speed) / (2 * aBrake) + TRAFFIC_LOOK_MAX;
  let allowed = Infinity;
  for (let d = 0; d <= reach; d += TRAFFIC_SCAN_STEP) {
    const p = trafficLanePoint(track, t, d - TRAFFIC_BEND_SPAN, dir, lane);
    const q = trafficLanePoint(track, t, d, dir, lane);
    const r = trafficLanePoint(track, t, d + TRAFFIC_BEND_SPAN, dir, lane);
    const turn = Math.abs(wrapAngle(Math.atan2(r.y - q.y, r.x - q.x) - Math.atan2(q.y - p.y, q.x - p.x)));
    const len = (Math.hypot(q.x - p.x, q.y - p.y) + Math.hypot(r.x - q.x, r.y - q.y)) / 2;
    const vc = Math.max(floor, cornerSpeedForCurvature(spec, surf, turn / Math.max(6, len) / TRAFFIC_TURN_USE, opts));
    allowed = Math.min(allowed, Math.sqrt(vc * vc + 2 * aBrake * Math.max(0, d - TRAFFIC_BEND_SPAN)));
  }
  return allowed;
}

/**
 * Score a candidate lateral lane along the active guide path (main spline or branch)
 * based on this AI car's specific stats:
 *  - cruise push (geared power + flat torque, over weight): climb slope & uphill speed loss
 *  - liftFactor & damageResistance: offroad/rock wear, mound roughness, and landing risk
 *  - handlingFactor: corner apex preference & grass slip penalty
 *  - obstacle avoidance: permanent scenery (trees, static boulders) & active spawned rocks
 */
/**
 * Centre of the Dirt Track groove across the road at path sample `sp`, searched outward from
 * `fromLat` (so the bot follows the groove it is in, not another one), within `maxLane` of the
 * centreline. Returns null when there is no groove within GROOVE_SEARCH wu.
 */
function grooveLateralAt(track, sp, fromLat, maxLane) {
  const isGroove = (l) => driveSurfaceFor(track, track.getSurfaceAt(sp.x + sp.nx * l, sp.y + sp.ny * l)) === SURFACE_TYPES.DIRT_TRACK;
  let hit = null;
  for (let k = 0; k * GROOVE_STEP <= GROOVE_SEARCH && hit === null; k++) {
    for (const sgn of k === 0 ? [1] : [1, -1]) {
      const l = fromLat + sgn * k * GROOVE_STEP;
      if (Math.abs(l) <= maxLane && isGroove(l)) { hit = l; break; }
    }
  }
  if (hit === null) return null;
  let a = hit;
  let b = hit;
  while (a - GROOVE_STEP >= -maxLane && isGroove(a - GROOVE_STEP)) a -= GROOVE_STEP;
  while (b + GROOVE_STEP <= maxLane && isGroove(b + GROOVE_STEP)) b += GROOVE_STEP;
  return (a + b) * 0.5;
}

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
  // A lane is one offset for every look point, or a path across the road ({ at: [l0, l1, l2] },
  // e.g. the groove of a dirt section) whose first point stands for it.
  const laneAt = typeof lane === 'number' ? () => lane : (i) => lane.at[i];
  const laneRef = laneAt(0);

  // Mild preference for staying smooth relative to current lane (prevents jitter)
  cost += Math.abs(laneRef - racer.ai.currentLane) * 0.14;

  // Avoid recently stuck/blocked lane so the bot actively picks an alternate line
  if (blockedLane !== null && blockedLaneWeight > 0) {
    const dBlocked = Math.abs(laneRef - blockedLane);
    if (dBlocked < 22) {
      cost += ((22 - dBlocked) / 22) * 180 * blockedLaneWeight;
    }
  }

  // When lining up to enter a chosen branch, pull smoothly toward the branch entrance side
  if (approachBiasLane !== null) {
    cost += Math.abs(laneRef - approachBiasLane) * 0.95;
  }

  // When an available pit strip is ahead (or we are alongside it), pull toward its center
  // proportionally to how much integrity is missing.
  if (pitBiasLane !== null && pitBiasWeight > 0) {
    cost += Math.abs(laneRef - pitBiasLane) * pitBiasWeight;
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
    const wx = sp.x + sp.nx * laneAt(i);
    const wy = sp.y + sp.ny * laneAt(i);
    // A lane offset wider than the turn's radius on its inside stops moving forward: its samples
    // bunch at the centre of the hairpin, and the path out of there is not the road.
    if (prevLook) {
      const pathStep = Math.hypot(sp.x - prevLook.sx, sp.y - prevLook.sy);
      const laneStep = Math.hypot(wx - prevLook.wx, wy - prevLook.wy);
      if (pathStep > 4 && laneStep < pathStep * 0.35) cost += 260;
    }
    // Getting there: a face between the car and its first lane point stops it (the racer step's
    // own rule, sweepFace with this car's faceClimbSlope), however good the lane is beyond.
    if (i === 0 && !racer.airborne && sweepFace(track, racer.x, racer.y, wx, wy, racer.z, faceClimbSlope(liftFactor), FLANK_PROBE)) {
      cost += LANE_FACE_COST;
    }
    // A path lane (a groove) runs its own way across the road: measure its grade along it.
    let ftx = sp.tx;
    let fty = sp.ty;
    let fnx = sp.nx;
    let fny = sp.ny;
    if (typeof lane !== 'number') {
      const last = corridorPts[corridorPts.length - 1];
      const dl = Math.hypot(wx - last.x, wy - last.y);
      if (dl > 1) {
        ftx = (wx - last.x) / dl;
        fty = (wy - last.y) / dl;
        const side = (sp.nx * -sp.ty + sp.ny * sp.tx) >= 0 ? 1 : -1;
        fnx = -fty * side;
        fny = ftx * side;
      }
    }
    prevLook = { sx: sp.x, sy: sp.y, wx, wy };
    corridorPts.push({ x: wx, y: wy });
    const rawSurf = track.getSurfaceAt(wx, wy);
    const surf = driveSurfaceFor(track, rawSurf);

    // 1. Hard boundary & off-track avoidance
    if (rawSurf === SURFACE_TYPES.WALL || rawSurf === SURFACE_TYPES.OUT_OF_BOUNDS) {
      cost += 500;
      continue;
    }
    if (surf === SURFACE_TYPES.ICE) {
      // Ice is drivable, but grip is far below mud.
      cost += 78;
    } else if (surf === SURFACE_TYPES.GRASS) {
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
    }
    if (rawSurf === SURFACE_TYPES.BOOST) {
      cost -= 42;
    } else if (rawSurf === SURFACE_TYPES.PIT_STRIP) {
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
    const maxClimbSlope = maxClimbGrade(spec, surf, { isRain: Boolean(track.isRain) });
    const safeClimbLimit = maxClimbSlope * 0.80;
    const laneFp = sampleFootprint(track, wx, wy, ftx, fty, fnx, fny, LANE_FOOTPRINT);
    const fwdSlope = laneFp.supportGrade;
    const hHere = contactHeight(track, wx, wy);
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
      const latSlopeAbs = Math.abs(track.getSlopeAlong(wx, wy, fnx, fny, 3.0));
      const pitchChange = Math.max(0, Math.abs(fwdSlope - prevSlope) - 0.04);
      const roughness = terrainRoughness(latSlopeAbs, Math.abs(fwdSlope), pitchChange);
      const weakPush = clamp(0.9 / Math.max(0.45, push), 0.5, 2.2);
      cost += roughness * grooveNeed * weakPush * 40;

      const sideHeight = contactHeight(track, wx + fnx * 3.0, wy + fny * 3.0);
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
        cost += Math.abs(laneAt(1) - apexLane) * 0.36 * cornerSharpness * cornerPriority;
      } else {
        cost += Math.abs(laneAt(1) - bankLane) * 0.24 * cornerSharpness * cornerPriority;
      }
    }
  }

  // 4. Car-ahead & pack separation: cleanly overtake nearby racers instead of trading fatal hits
  const spNear = sampleLookFn(0);
  const nx0 = spNear.x + spNear.nx * laneAt(0);
  const ny0 = spNear.y + spNear.ny * laneAt(0);
  const spMid = midPointFn();
  const laneMid = (laneAt(0) + laneAt(1)) * 0.5;
  const mx = spMid.x + spMid.nx * laneMid;
  const my = spMid.y + spMid.ny * laneMid;
  for (const other of allRacers) {
    if (other === racer || (other.id != null && other.id === racer.id) || other.exploded) continue;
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

/** Seconds per point of integrity the line planner charges (x1.25 below 75, x1.85 below 55). */
/**
 * Integrity below which the bot will not drift (drift wear, scaled by lift armour and the wear
 * rate at this speed).
 */
function aiDriftIntegrityFloor(racer) {
  const spec = racer.spec;
  const liftArmor = clamp(spec.liftArmor ?? (clamp(spec.liftFactor ?? 0.5, 0, LIFT_FACTOR_MAX) * 0.78), 0, 0.92);
  const wearArmor = clamp(spec.wearArmor ?? 0, 0, 0.70);
  const rate = computeDriftWearRate(spec.weightFactor ?? 1.0, racer.speed, wearArmor, spec.driftWearMult ?? 1);
  return clamp(Math.round(24 + (1 - liftArmor) * 26 + rate * 0.35), 28, 72);
}

/** Seconds one integrity point is worth to this driver now (wear exchange × profile × condition). */
function lineWearPrice(integrity, ai = null) {
  return WEAR_SEC_PER_POINT * prof(ai, 'profWear') * pressureWear(ai) * (cupMastery(ai).wear ?? 1) * (integrity < 55 ? 1.85 : (integrity < 75 ? 1.25 : 1.0));
}

/** The stored plan as the planner's shape. */
function storedPlan(ai) {
  return { x: ai.planX, y: ai.planY, v: ai.planV, lat: ai.planLat };
}

/** Point and direction `d` wu ahead of the car along its planned line (straight on past the end). */
/**
 * How far the plan (at 1/3 and 2/3 of `look`) strays from the arc pure pursuit will drive: the
 * circle leaving the car along the plan's direction through the aim. A plan of constant curvature lies on
 * that arc (no error); a plan that bends back within the lookahead does not.
 */
function planChordSag(plan, racer, loc, look, aim) {
  const cx = aim.x - racer.x;
  const cy = aim.y - racer.y;
  const len = Math.hypot(cx, cy);
  if (len < 1) return 0;
  const ux = cx / len;
  const uy = cy / len;
  // Signed sine of the plan's own direction at the car against the chord (not the car's heading,
  // which a slide turns away from where the car is going): the arc bulges to that side.
  const p0 = pointAlongPlan(plan, racer.x, racer.y, loc, 0);
  const p1 = pointAlongPlan(plan, racer.x, racer.y, loc, 6);
  const tl = Math.hypot(p1.x - p0.x, p1.y - p0.y);
  if (tl < 1e-6) return 0;
  const sinA = ((p1.x - p0.x) * uy - (p1.y - p0.y) * ux) / tl;
  const kappa = (2 * sinA) / len;
  let err = 0;
  for (let i = 1; i <= 2; i++) {
    const p = pointAlongPlan(plan, racer.x, racer.y, loc, (look * i) / 3);
    const rx = p.x - racer.x;
    const ry = p.y - racer.y;
    const along = clamp(rx * ux + ry * uy, 0, len);
    const off = rx * uy - ry * ux;           // plan point's signed offset from the chord
    const arc = 0.5 * kappa * along * (len - along);   // the arc's offset at the same distance
    const d = Math.abs(off - arc);
    if (d > err) err = d;
  }
  return err;
}

/** The planned line's allowed speed `d` wu ahead of the car, for a car arriving at `v`. */
function planAllowedAt(plan, racer, loc, d, v, surface, handlingFactor, isRain) {
  const p = pointAlongPlan(plan, racer.x, racer.y, loc, d);
  const K = plan.x.length;
  const toIdx = Math.hypot(plan.x[p.idx] - p.x, plan.y[p.idx] - p.y);
  return allowedSpeedNow(racer.spec, { speed: v }, plan, Math.min(p.idx, K - 1), toIdx, { surface, handlingFactor, brakeUse: skillMargins(racer.ai).brakeUse, isRain });
}

function planPointAt(plan, racer, loc, d) {
  const p = pointAlongPlan(plan, racer.x, racer.y, loc, d);
  const q = pointAlongPlan(plan, racer.x, racer.y, loc, d + 4);
  let tx = q.x - p.x;
  let ty = q.y - p.y;
  let l = Math.hypot(tx, ty);
  if (l < 1e-6) {
    const K = plan.x.length;
    tx = K > 1 ? plan.x[K - 1] - plan.x[K - 2] : Math.cos(racer.heading);
    ty = K > 1 ? plan.y[K - 1] - plan.y[K - 2] : Math.sin(racer.heading);
    l = Math.hypot(tx, ty) || 1;
  }
  tx /= l;
  ty /= l;
  // Past the plan's last point, carry on straight along its last direction.
  const total = loc.toNext + plan.x.slice(loc.next + 1).reduce((acc, _, i) => acc
    + Math.hypot(plan.x[loc.next + 1 + i] - plan.x[loc.next + i], plan.y[loc.next + 1 + i] - plan.y[loc.next + i]), 0);
  if (d > total) {
    const K = plan.x.length;
    const extra = d - total;
    return { x: plan.x[K - 1] + tx * extra, y: plan.y[K - 1] + ty * extra, tx, ty };
  }
  return { x: p.x, y: p.y, tx, ty };
}

/**
 * Keep the bot's racing line current: replan on the slot's cadence, or at once when the guide
 * changes (a branch taken, left or being entered), the car is off its line or near the plan's end.
 * Returns { plan, loc, carLat, replanned } or null when no line could be planned.
 */
/**
 * Seconds the car could boost along its plan before the boosted speed (accelerating at `aBoost`
 * from its speed now) reaches the plan's envelope less BOOST_ENVELOPE_GAP: past that it would only
 * have to brake off what boost bought. Stops looking past `tMax`.
 */
function planBoostRunway(planInfo, racer, aBoost, tMax) {
  const plan = planInfo.plan;
  const loc = planInfo.loc;
  const K = plan.x.length;
  const v0 = Math.max(1, racer.speed);
  if (!(aBoost > 0)) return 0;
  let d = loc.toNext;
  for (let k = loc.next; k < K; k++) {
    const vb = Math.sqrt(v0 * v0 + 2 * aBoost * d);
    const t = (vb - v0) / aBoost;
    if (vb > plan.v[k] - BOOST_ENVELOPE_GAP) return t;
    if (t >= tMax) return t;
    if (k + 1 < K) d += Math.hypot(plan.x[k + 1] - plan.x[k], plan.y[k + 1] - plan.y[k]);
  }
  // The plan reaches past the braking distance: what lies beyond it is no corner it saw.
  return tMax;
}



// ---------------------------------------------------------------------------
// Traffic and contact: ram, defend, yield, escape (driver profile + behaviour context).
// ---------------------------------------------------------------------------

/** wu ahead (and to the side) within which a rival can be gone for. */
const RAM_RANGE = 48;
const RAM_SIDE = 30;
/** Least closing speed (wu/s) toward a rival for a ram to be reachable. */
const RAM_MIN_CLOSE = 4;
/**
 * Seconds a car loses per wu/s of sideways shove off its line, and per wu/s of forward speed it
 * loses. Measured Phase 6 (106 shoves of 30 wu/s, 6 maps x 4 benchmark builds x 2 seeds x 3 race
 * times, time to a point 600 wu on against the same run unshoved): sideways 0.0024 (median
 * 0.0022), forward 0.0067 (median 0.0050). A shove off the line is mostly steered back; lost
 * speed has to be driven back.
 */
const RAM_SEC_PER_DV_SIDE = 0.0024;
const RAM_SEC_PER_DV_FWD = 0.006;
/** Least expected net gain (s) to commit to a ram, and the most the planner is pulled by one. */
const RAM_MIN_NET = 0.1;
const RAM_MAX_PULL = 0.6;
/** Seconds a ram commitment lasts, and before the same rival may be gone for again. */
const RAM_COMMIT_SEC = 1.6;
const RAM_COOLDOWN_SEC = 10;
/** Seconds after a ram ends during which that rival is given extra room (× the car-in-the-way price). */
const RAM_BACKOFF_SEC = 2;
const RAM_BACKOFF_SCALE = 3;
/** Centre distance (wu) within which a backed-off rival still closing ahead makes the car lift. */
const RAM_BACKOFF_DIST = 18;
/** Centre distance (wu) that counts as contact (resolveRacerCollisions' 9.5 plus a margin). */
const RAM_CONTACT_DIST = 10.5;
/** wu behind within which a closing car is watched (yield, defend, escape). */
const REAR_WATCH = 40;
/** Least closing speed (wu/s) of a car behind for yield / defend / escape. */
const REAR_CLOSE_MIN = 4;
/** Seconds per near stage for staying in line with a car closing behind (yield, escape × profile). */
const PLAN_CAR_SEC_ESCAPE = 0.3;
/** Most a leader is paid (s per near stage) to hold the line of a rival closing behind. */
const DEFEND_SEC = 0.15;
/** Classes whose contact a car runs from (escape): rigs that can afford to ram. */
const RAMMER_CLASSES = new Set(['suv', 'truck']);

/** Whether this car may go for contact right now (its own safety: not near a crest, fork, pit...). */
function ramSafe(racer, ai, track) {
  if (racer.airborne || racer.finished || !racer.startedRace) return false;
  // In water (not on ice: driveSurfaceFor) or on a pit strip (painted).
  if (driveSurfaceFor(track, racer.surface) === SURFACE_TYPES.WATER || racer.surface === SURFACE_TYPES.PIT_STRIP) return false;
  if (ai.crestSafeSpeed > 0 && ai.crestDist < 90) return false;
  if (ai.escapeTimer > 0 || ai.recoveryTimer > 0 || ai.reverseRunupTimer > 0 || ai.stuckTimer > 0.5) return false;
  if (ai.goAroundSplineIdx >= 0 || ai.approachingBranchIdx >= 0) return false;
  return true;
}

/**
 * Expected value (s) of hitting `other` now: the rival's integrity loss at the wear exchange plus
 * the sideways shove off its line, against this car's own integrity loss and lost forward speed.
 * Contact damage and shove are the racer step's own (vehicleImpactDamage / vehicleImpactDeltaV).
 */
function ramValue(racer, ai, other, closing, nx, ny) {
  const spec = racer.spec;
  const oh = other.heading || 0;
  const lateralShare = Math.abs(nx * Math.sin(oh) - ny * Math.cos(oh));
  const forwardShare = Math.abs(nx * Math.cos(racer.heading || 0) + ny * Math.sin(racer.heading || 0));
  const appetite = prof(ai, 'profRam');
  const benefit = appetite * (vehicleImpactDamage(other.spec, spec, closing) * WEAR_SEC_PER_POINT
    + RAM_SEC_PER_DV_SIDE * vehicleImpactDeltaV(other.spec, spec, closing) * lateralShare);
  const ownDmg = vehicleImpactDamage(spec, other.spec, closing);
  const cost = ownDmg * lineWearPrice(racer.integrity, ai)
    + RAM_SEC_PER_DV_FWD * vehicleImpactDeltaV(spec, other.spec, closing) * forwardShare;
  return { net: benefit - cost, benefit, cost, ownDmg };
}

/**
 * This tick's traffic intents for the line planner (Map racer -> intent, see planLine `traffic`)
 * and whether a rammer is closing behind (escape). Updates the ram commitment and cooldowns.
 */
function updateTrafficIntents(racer, ai, allRacers, rules, dt, boostFloorNow, track) {
  const traffic = new Map();
  const cds = ai.ramCooldowns || (ai.ramCooldowns = {});
  for (const id of Object.keys(cds)) {
    cds[id] -= dt;
    if (!(cds[id] > 0)) delete cds[id];
  }
  ai.ramTimer = Math.max(0, (ai.ramTimer || 0) - dt);
  const h = racer.heading || 0;
  const fx = Math.cos(h);
  const fy = Math.sin(h);
  const canRam = rules.ram && prof(ai, 'profRam') > 0 && ramSafe(racer, ai, track);
  let ramPick = null;
  let rammerBehind = false;
  let backoffLift = false;
  const events = aiTraceActive() ? [] : null;
  const endRam = (why) => {
    if (ai.ramTarget) {
      cds[ai.ramTarget] = RAM_COOLDOWN_SEC;
      if (events) events.push({ target: ai.ramTarget, mode: 'ram end', why });
    }
    ai.ramTarget = '';
    ai.ramTimer = 0;
  };
  for (const o of allRacers || []) {
    if (!o || o === racer || (o.id != null && o.id === racer.id) || o.exploded || !o.spec) continue;
    if (Math.abs((o.z || 0) - (racer.z || 0)) > 10) continue;
    const dx = o.x - racer.x;
    const dy = o.y - racer.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 1e-3 || dist > Math.max(RAM_RANGE, REAR_WATCH) + 10) continue;
    const nx = dx / dist;
    const ny = dy / dist;
    const ahead = dx * fx + dy * fy;
    const side = -dx * fy + dy * fx;
    // Closing speed along the line between the two cars (positive: getting closer).
    const closing = ((racer.vx || 0) - (o.vx || 0)) * nx + ((racer.vy || 0) - (o.vy || 0)) * ny;
    const rival = rules.ram && isRival(racer, o) && Math.abs((o.totalProgress || 0) - (racer.totalProgress || 0)) < 0.5;
    if (ai.ramTarget && o.id === ai.ramTarget) {
      if (dist < RAM_CONTACT_DIST) { endRam('contact'); continue; }
      if (!canRam || !rival || ai.ramTimer <= 0 || ahead < -8 || closing < 0) { endRam(!canRam ? 'unsafe' : ai.ramTimer <= 0 ? 'timeout' : 'lost'); continue; }
      const v = ramValue(racer, ai, o, Math.max(closing, RAM_MIN_CLOSE), nx, ny);
      if (racer.integrity - v.ownDmg <= boostFloorNow) { endRam('integrity'); continue; }
      traffic.set(o, { mode: 'ram', pull: clamp(v.net, 0, RAM_MAX_PULL) });
      continue;
    }
    if (ahead < -2) {
      // Behind: a car closing on this one.
      if (-ahead > REAR_WATCH || Math.abs(side) > RAM_SIDE || closing < REAR_CLOSE_MIN) continue;
      const rammer = RAMMER_CLASSES.has(routeArchetypeFor(o.spec)) && !o.worldTraffic;
      if (rammer && rules.escape && prof(ai, 'profEscape') > 0) {
        rammerBehind = true;
        traffic.set(o, { mode: 'lane', sec: PLAN_CAR_SEC_ESCAPE * prof(ai, 'profEscape') });
      } else if (rules.defend && prof(ai, 'profRam') > 0 && isRival(racer, o)) {
        traffic.set(o, { mode: 'lane', sec: -DEFEND_SEC * Math.min(1, prof(ai, 'profRam')) });
      } else if (prof(ai, 'profYield') > 0) {
        traffic.set(o, { mode: 'lane', sec: PLAN_CAR_SEC_ESCAPE * prof(ai, 'profYield') });
      }
      continue;
    }
    // Just hit (or gave up on): back off instead of grinding into it again.
    if (cds[o.id] > RAM_COOLDOWN_SEC - RAM_BACKOFF_SEC) {
      traffic.set(o, { mode: 'avoid', scale: RAM_BACKOFF_SCALE });
      if (ahead > 0 && dist < RAM_BACKOFF_DIST && closing > 0) backoffLift = true;
      continue;
    }
    // Ahead or alongside: a ram candidate.
    if (!canRam || !rival || ai.ramTarget || cds[o.id] > 0) continue;
    if (ahead > RAM_RANGE || Math.abs(side) > RAM_SIDE || closing < RAM_MIN_CLOSE) continue;
    if (dist / closing > RAM_COMMIT_SEC) continue;
    const v = ramValue(racer, ai, o, closing, nx, ny);
    if (v.net < RAM_MIN_NET || racer.integrity - v.ownDmg <= boostFloorNow) {
      if (events && v.net > 0) events.push({ target: o.id, mode: 'ram veto', net: v.net, why: v.net < RAM_MIN_NET ? 'not worth it' : 'integrity' });
      continue;
    }
    if (!ramPick || v.net > ramPick.v.net) ramPick = { o, v };
  }
  if (ramPick) {
    ai.ramTarget = String(ramPick.o.id);
    ai.ramTimer = RAM_COMMIT_SEC;
    ai.replanTimer = 0;
    traffic.set(ramPick.o, { mode: 'ram', pull: clamp(ramPick.v.net, 0, RAM_MAX_PULL) });
    if (events) events.push({ target: ai.ramTarget, mode: 'ram', net: ramPick.v.net, benefit: ramPick.v.benefit, cost: ramPick.v.cost });
  } else if (ai.ramTarget && ![...traffic.values()].some((t) => t.mode === 'ram')) {
    // The target left the field of view (or exploded).
    endRam('lost');
  }
  if (events && (events.length || traffic.size)) {
    emitAIDecision(racer, 'traffic', {
      context: rules.context,
      events,
      intents: [...traffic.entries()].map(([o, t]) => ({ id: o.id, ...t })),
      cooldowns: { ...cds },
      rammerBehind,
    });
  }
  return { traffic, rammerBehind, backoffLift };
}

function updatePlan(racer, ai, track, allRacers, boulders, ctx) {
  const spec = racer.spec;
  let guide = ai.activeBranchIdx >= 0 ? ai.activeBranchIdx : -1;
  if (guide < 0 && ai.planGuide >= 0 && track.branches[ai.planGuide]) {
    // The route logic hands back to the main road near a branch's end (u >= 0.93); the plan keeps
    // to the branch until its very end, where its chain carries on onto the main road. (A merge at
    // a sharp angle would otherwise be planned from a main-road frame the car is not yet in.)
    const c = guideCorridor(track, ai.planGuide);
    const onIt = guidePosition(track, ai.planGuide, racer.x, racer.y, {});
    if (onIt.s < c.len - 4 && Math.abs(onIt.lat) < c.stationAtS(onIt.s).latMax + 12) guide = ai.planGuide;
  }
  const dir = guide < 0 && racer.worldReverse ? -1 : 1;
  let enter = guide < 0 && dir > 0 && ctx.approachBranch ? ai.approachingBranchIdx : -1;
  if (guide >= 0) {
    // Committed to a branch but not on it yet: plan along the main road into it. (Planning from
    // the branch's own start would put the first stages far ahead of the car.)
    // (Only near the branch's start: a branch that loops back can put a car far along it behind
    // its first point.)
    const p0 = track.branches[guide].pts[0];
    const ahead = (racer.x - p0.x) * Math.cos(p0.heading) + (racer.y - p0.y) * Math.sin(p0.heading);
    if (ahead < 0 && Math.hypot(racer.x - p0.x, racer.y - p0.y) < BRANCH_ENTRY_REACH) {
      enter = guide;
      guide = -1;
    }
  }
  const pos = guidePosition(track, guide, racer.x, racer.y, { trackT: racer.trackT, branchHintIdx: ai.branchHintIdx });
  let have = ai.planLat.length > 0;
  let loc = have ? locateOnPlan(storedPlan(ai), { x: ai.planOx, y: ai.planOy }, racer.x, racer.y) : null;
  ai.replanTimer -= ctx.dt;
  const stale = !have || ai.planGuide !== guide || ai.planEnter !== enter || ai.planDir !== dir
    || loc.err > (ai.manHold > 0 ? MAN_HOLD_ERR : PLAN_OFFLINE_ERR) || loc.next >= ai.planLat.length - 3;
  let replanned = false;
  let fresh = null;
  if (!racer.airborne && (stale || (ai.replanTimer <= 0 && (ai.manSlide === 0 || planLeft(ai, loc) < racer.speed * MAN_HOLD_LEFT)))) {
    const handlingFactor = spec.handlingFactor ?? 1.0;
    const aBrake = Math.max(20, 0.9 * estimateBrakingDecel(spec, racer.speed, { surface: driveSurfaceFor(track, racer.surface), handlingFactor, isRain: Boolean(track.isRain) }));
    const mainLen = guideCorridor(track, -1).len;
    const margins = skillMargins(ai);
    const jp = guide < 0 ? ctx.approachingJump : null;
    const pit = guide < 0 && ctx.targetPit ? ctx.targetPit : null;
    // Boost the bot expects to spend from here (integrity above its floor), unless it is lining up
    // for a pit or is held off boost: the line is planned on the speeds it will really hold.
    let boostDist = 0;
    if (!pit && !racer.finished && ai.boostCooldown <= PLAN_BOOST_COOLDOWN_OK) {
      const floor = liveBoostFloor(racer, track, spec, ctx.guideT, ctx.totalLaps);
      const sec = clamp((racer.integrity - floor) / boostDrainRate(spec), 0, PLAN_BOOST_MAX_SEC);
      boostDist = sec * Math.max(racer.speed, PLAN_BOOST_REF_SPEED);
    }
    fresh = planLine(racer, track, {
      boostDist,
      boostGainMin: Math.max(BOOST_MIN_GAIN, ai.boostGainBar || 0),
      startTurnSpan: clamp(PLAN_LOOK_BASE + racer.speed * PLAN_LOOK_GAIN, PLAN_LOOK_BASE, PLAN_LOOK_MAX),
      chain: { guide, s0: pos.s, dir, enter },
      horizon: (margins.horizonMul * racer.speed * racer.speed) / (2 * aBrake) + 90,
      cornerUse: margins.cornerUse,
      line: cupMastery(ai).line,
      brakeUse: margins.brakeUse,
      wearSec: lineWearPrice(racer.integrity, ai),
      racers: allRacers,
      traffic: ctx.traffic,
      passGap: prof(ai, 'profPassGap'),
      boulders,
      isRain: Boolean(track.isRain),
      prev: have && ai.planGuide === guide
        ? { chain: { guide: ai.planGuide, s0: ai.planS0, dir: ai.planDir, enter: ai.planEnter }, step: PLAN_STEP, lat: ai.planLat }
        : null,
      pit: pit ? { s0: pit.tStart * mainLen, s1: pit.tEnd * mainLen, lat: pit.lateral, weight: ctx.pitNeed * (ctx.inTargetPit ? 0.02 : 0.013) } : null,
      pitAvoidSec: ctx.pitAvoidPenalty > 0 ? ctx.pitAvoidPenalty / 100 : 0,
      blocked: ai.blockedLaneTimer > 0 && ai.blockedLane !== null
        ? { lat: ai.blockedLane, weight: clamp(ai.blockedLaneTimer / 2.0, 0.25, 1.0) }
        : null,
      air: jp
        ? (w) => w.guide === -1 && forwardDeltaT(jp.lipT, w.s / mainLen) > 0 && forwardDeltaT(w.s / mainLen, jp.landT) > 0
        : null,
      withAlternatives: ctx.tracing,
    });
    // Past the speed grip could take the present line at, the technique under way was checked on that
    // line: a new one is only taken when the car can drive it on grip from here.
    // Near the end of the old plan the new one is taken anyway: the way out of the bend matters more.
    if (fresh && !stale && ai.manHold > 0 && planLeft(ai, loc) > racer.speed * MAN_HOLD_LEFT) {
      const f = { x: fresh.x, y: fresh.y, v: fresh.v };
      const l = locateOnPlan(f, { x: racer.x, y: racer.y }, racer.x, racer.y);
      if (racer.speed > allowedSpeedNow(spec, racer, f, l.next, l.toNext, { surface: driveSurfaceFor(track, racer.surface), handlingFactor, brakeUse: margins.brakeUse, isRain: Boolean(track.isRain) }) + 2) {
        fresh = null;
        ai.replanTimer = margins.replanSec;
      }
    }
    if (fresh) {
      ai.planGuide = guide;
      ai.planEnter = enter;
      ai.planDir = dir;
      ai.planS0 = pos.s;
      ai.planOx = racer.x;
      ai.planOy = racer.y;
      ai.planCost = fresh.cost;
      ai.planLat = fresh.lat.slice();
      ai.planX = fresh.x.slice();
      ai.planY = fresh.y.slice();
      ai.planV = fresh.v.map((v) => (Number.isFinite(v) ? Math.min(v, 999) : 999));
      ai.replanTimer = margins.replanSec;
      have = true;
      replanned = true;
      loc = locateOnPlan(storedPlan(ai), { x: ai.planOx, y: ai.planOy }, racer.x, racer.y);
    } else if (stale) {
      ai.planLat = [];
      ai.planX = [];
      ai.planY = [];
      ai.planV = [];
      have = false;
    }
  }
  if (!have) return null;
  return { plan: storedPlan(ai), loc, carLat: pos.lat, replanned, fresh };
}

/** Length of the stored plan ahead of the car (wu). */
function planLeft(ai, loc) {
  let d = loc.toNext;
  for (let k = loc.next; k < ai.planX.length - 1; k++) d += Math.hypot(ai.planX[k + 1] - ai.planX[k], ai.planY[k + 1] - ai.planY[k]);
  return d;
}

/** Where a technique is in the corner (tools): lining up, turning on it, or driving out of it. */
function maneuverPhase(ai, eased = false) {
  if (!ai.manType) return '';
  if (ai.manSlide !== 0 || eased) return 'turn';
  return ai.manHeld > 0 ? 'exit' : 'approach';
}

function clearManeuver(ai) {
  ai.manType = '';
  ai.manScale = 1;
  ai.manSlide = 0;
  ai.manHold = 0;
  ai.manHeld = 0;
  if (ai.manV.length) ai.manV = [];
}

/** The wear price of a technique falls to MAN_WEAR_MIN of the line's own as the integrity to spare grows (over MAN_WEAR_SURPLUS points). */
const MAN_WEAR_SURPLUS = 80;
const MAN_WEAR_MIN = 0.5;
const manOut = {};
const manState = { type: '', sliding: 0 };

/**
 * How this bot drives the corners of its plan (ai/maneuver.js), for cups that know more than grip.
 * Compares techniques every mastery.chooseSec, keeps the chosen one's envelope on the current plan
 * in between, and returns the controls it asks for, or null for the planner's own grip driving.
 */
function updateManeuver(racer, ai, track, planInfo, mastery, ctx) {
  const plan = planInfo.plan;
  const loc = planInfo.loc;
  const spec = racer.spec;
  if (!ctx.allowed || racer.speed < MAN_SLIDE_SPEED - 12 || loc.next >= plan.x.length - 2) {
    if (ai.manType && ctx.tracing) emitAIDecision(racer, 'maneuver', { event: 'abort', type: ai.manType, why: ctx.why || 'no plan or too slow' });
    clearManeuver(ai);
    ai.manTimer = Math.min(ai.manTimer, 0);
    return null;
  }
  ai.manTimer -= ctx.dt;
  if (ai.manTimer <= 0) {
    ai.manTimer = mastery.chooseSec;
    // Nothing to choose on a straight: the envelope never drops under what the car will reach.
    let vMin = Infinity;
    for (let k = loc.next; k < plan.v.length; k++) if (plan.v[k] < vMin) vMin = plan.v[k];
    const choice = ai.manType || vMin < racer.speed * 1.05
      ? chooseManeuver(racer, track, plan, loc, {
        types: mastery.types, scales: mastery.scales, boulders: ctx.boulders, racers: ctx.racers, brakeUse: ctx.brakeUse,
        wearSec: ctx.wearSec, floor: ctx.floor, boostFloor: ctx.boostFloor, climb: ctx.climb, commit: mastery.commit, trail: ctx.tracing, crest: ctx.crest,
        current: ai.manType ? { type: ai.manType, scale: ai.manScale, sliding: ai.manSlide } : null,
      })
      : null;
    let best = choice && choice.best;
    if (best && best.type === 'grip' && best.scale === 1) best = null;
    // A line even grip driving cannot follow is one the next replan will mend: nothing new is
    // started on it (a technique already under way carries on).
    if (best && !choice.grip.res.ok && !ai.manType) best = null;
    if (best && choice.grip.score - best.score < mastery.margin) best = null;
    if (best) {
      if (best.type !== ai.manType) { ai.manCount += 1; ai.manSlide = 0; }
      ai.manType = best.type;
      ai.manScale = best.scale;
      ai.manV = planEnvelope(choice.path, best.env, plan);
    } else {
      clearManeuver(ai);
    }
    if (ctx.tracing && choice) {
      emitAIDecision(racer, 'maneuver', {
        event: 'choose', type: ai.manType || 'grip', scale: ai.manScale, gate: choice.gate, count: ai.manCount,
        phase: maneuverPhase(ai), wearSec: ctx.wearSec, floor: ctx.floor, boostFloor: ctx.boostFloor,
        // What was predicted for the technique taken, and the drive to the gate it was judged on.
        predicted: best ? { t: best.res.t, v: best.res.v, wear: best.res.wear, gain: choice.grip.res.ok ? choice.grip.score - best.score : null } : null,
        trail: best && choice.trail ? choice.trail.filter((_, i) => i % 3 === 0).map((p) => ({ x: p.x, y: p.y, v: p.v, drift: p.drift, boost: p.boost })) : null,
        candidates: choice.cands.map((c) => ({ type: c.type, scale: c.scale, ok: c.res.ok, why: c.res.why, score: Number.isFinite(c.score) ? c.score : null, t: c.res.t, v: c.res.v, wear: c.res.wear, driftSec: c.res.driftSec, boostSec: c.res.boostSec, slip: c.res.slip })),
      });
    }
  } else if (ai.manType && (planInfo.replanned || ai.manV.length !== plan.v.length)) {
    const path = maneuverPath(track, spec, racer, plan, loc, ctx.crest);
    if (path) ai.manV = planEnvelope(path, scaledEnvelope(path, spec, ai.manScale, ctx.brakeUse, spec.handlingFactor ?? 1), plan);
    else clearManeuver(ai);
  }
  if (!ai.manType) return null;
  manState.type = ai.manType;
  manState.sliding = ai.manSlide;
  const aB = Math.max(10, ctx.brakeUse * estimateBrakingDecel(spec, racer.speed, { surface: driveSurfaceFor(track, racer.surface), handlingFactor: spec.handlingFactor ?? 1, isRain: Boolean(track.isRain) }));
  const c = driveManeuver(racer, track, plan, ai.manV, loc, manState, aB, manOut);
  ai.manSlide = c ? manState.sliding : 0;
  // Hold the line while the car slides on it, and from the moment it carries more speed than
  // grip could still take this line at: the technique was checked on this line, not on the next one.
  const pastGrip = racer.speed > allowedSpeedNow(spec, racer, plan, loc.next, loc.toNext, { surface: driveSurfaceFor(track, racer.surface), handlingFactor: spec.handlingFactor ?? 1, brakeUse: ctx.brakeUse, isRain: Boolean(track.isRain) }) + 2;
  if (c && (pastGrip || ai.manSlide !== 0) && ai.manHeld < MAN_HOLD_MAX) {
    ai.manHold = MAN_HOLD_SEC;
    ai.manHeld += ctx.dt;
  } else {
    ai.manHold = Math.max(0, ai.manHold - ctx.dt);
    if (ai.manHold <= 0) ai.manHeld = 0;
  }
  return c;
}

export function computeAIInput(racer, track, allRacers, player, dt, totalLapsOverride = null, boulders = null) {
  if (!racer.ai) initAIProfile(racer, racer.index);
  const ai = racer.ai;
  const spec = racer.spec;
  // A profile made before the spec existed (or before profiles existed) is filled in now.
  if (!Number.isFinite(ai.profWear) && spec) applyDriverProfile(ai, spec, ai.profileSeed ?? profileSeedKey(null, racer.index || 0));
  if (!ai.ramCooldowns) ai.ramCooldowns = {};
  if (ai.ramTarget == null) ai.ramTarget = '';
  if (!Number.isFinite(ai.ramTimer)) ai.ramTimer = 0;
  if (!Number.isFinite(ai.lapseCheck)) {
    ai.pressChase = 0;
    ai.pressDefend = 0;
    ai.lapseCheck = LAPSE_CHECK_SEC;
    ai.lapseLeft = 0;
    ai.lapseCount = 0;
  }
  const behavior = resolveBehaviorContext(racer);
  // Race pressure from the time gaps to every rival (off for world traffic).
  updatePressure(ai, racer, allRacers, guideCorridor(track, -1).len, dt, behavior);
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
        const expectedZ = contactHeight(track, curSplinePt.x, curSplinePt.y);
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
  const worldTrafficLocked = Boolean(racer.worldTraffic && !racer.worldInTown && !racer.worldVisit);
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
      // Exit branch once we reach the merge back onto the main track (or if knocked far off). A
      // car committed at the fork but not yet at the branch's first point is on its way in, not off.
      // Knocked off counts only with the main road near (isAlternateTrackNearby): where the branch
      // runs far from it (a wall, a switchback leg between), dropping the branch would aim the car
      // at whatever main-road leg is nearest, through the wall. The plan leads it back to the branch.
      const p0 = br.pts[0];
      const beforeStart = bc.u <= 0.02 && p0
        && (racer.x - p0.x) * Math.cos(p0.heading) + (racer.y - p0.y) * Math.sin(p0.heading) < 0
        && Math.hypot(racer.x - p0.x, racer.y - p0.y) < BRANCH_ENTRY_REACH;
      let knockedOff = bc.dist > localBrWallOff + 22 && !beforeStart;
      if (knockedOff) {
        const mainNear = track.findClosestSpline(racer.x, racer.y, racer.splineIdx);
        const mainHalfW = (mainNear.point && Number.isFinite(mainNear.point.halfWidth)) ? mainNear.point.halfWidth : (track.mapDef.trackHalfWidth || 46);
        const mainWallOff = (mainNear.point && Number.isFinite(mainNear.point.wallOffset)) ? mainNear.point.wallOffset : (track.mapDef.wallOffset || 76);
        knockedOff = isAlternateTrackNearby(mainNear.dist, mainHalfW, mainWallOff);
      }
      if (bc.u >= 0.93 || knockedOff) {
        ai.activeBranchIdx = -1;
        ai.branchHintIdx = -1;
      } else if (
        !racer.finished &&
        !racer.airborne &&
        bc.u > 0.08 &&
        bc.u < 0.90 &&
        (forceRouteRecheck || ai.stuckTimer > 0.55 || ai.branchStuckTimer > 0.9)
      ) {
        const info = evaluateBranchDesirability(racer, track, br, boulders, bc.u, { totalLaps });
        const decisionKey = `${racer.lap}:${ai.activeBranchIdx}`;
        ai.branchDecisions[decisionKey] = info.take;
        ai.branchDecisionIntegrity[decisionKey] = racer.integrity;

        // Leave the branch when main is clearly better, or remaining branch risk is bad while main is nearby
        // Crossing back to the main road mid-branch is its own risk: leave only for a clear gain.
        const preferMain = !info.take && info.deltaSec < -Math.max(0.55, BRANCH_LEAVE_FRACTION * info.branchTime);
        const tracedBranchIdx = ai.activeBranchIdx;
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
        if (aiTraceActive()) {
          traceRoute(racer, tracedBranchIdx, 'branch-recheck', {
            ...info,
            reason: ai.activeBranchIdx < 0 ? `left branch for main (${preferMain ? 'main clearly better' : 'stuck'})` : (info.take ? 'stay on branch' : 'main better but not by the leave margin, or not reachable'),
          }, ai.activeBranchIdx < 0, bc.u);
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

      if (!forceRouteRecheck && ai.stuckTimer <= 0.5) continue;
      // A face between here and the branch: no way across.
      if (bc.point && sweepFace(track, racer.x, racer.y, bc.point.x, bc.point.y, racer.z, faceClimbSlope(clamp(racer.spec.liftFactor ?? 0.5, 0, LIFT_FACTOR_MAX)), FLANK_PROBE)) continue;
      // What is left of the branch from the join point against what is left of the main span from
      // here, plus the crossing: half the distance across, at the pace the car carries.
      const joinSec = 0.5 * bc.dist / Math.max(30, racer.speed || 0);
      const info = evaluateBranchDesirability(racer, track, br, boulders, bc.u, { mainFromU: dFromEntry / Math.max(1e-6, br.mainSpanT), joinSec, totalLaps });
      if (aiTraceActive()) traceRoute(racer, i, 'main-join', info, false, bc.u);
      if (!info.take) continue;
      // Mid-span joins require a clear benefit (or stuck recovery).
      const clearBenefit = info.deltaSec > 0.45 || ai.stuckTimer > 0.6;
      if (!clearBenefit) continue;

      const score = (info.deltaSec || 0.5) - bc.dist * 0.02;
      if (!bestSwitch || score > bestSwitch.score) {
        bestSwitch = { idx: i, bc, brHalfW, score };
      }
    }
    if (bestSwitch) {
      if (aiTraceActive()) traceRoute(racer, bestSwitch.idx, 'main-join', { take: true, deltaSec: bestSwitch.score, reason: 'joined branch mid-span' }, true, bestSwitch.bc.u);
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
        const info = resolveBranchDecision(ai, racer, track, br, i, forceRouteRecheck, boulders, totalLaps);
        if (info.refreshed && aiTraceActive()) traceRoute(racer, i, 'fork', info, false, 0);
        if (info.take) {
          const distToEntry = Math.hypot(racer.x - br.entryPoint.x, racer.y - br.entryPoint.y);
          const entryHalfW = (br.entryPoint && Number.isFinite(br.entryPoint.halfWidth)) ? br.entryPoint.halfWidth : br.halfWidth;
          // Switch onto branch guidance once near the fork mouth
          if (dT <= 0.022 || distToEntry < entryHalfW * 1.9) {
            if (aiTraceActive()) traceRoute(racer, i, 'fork', { ...info, reason: 'entered branch at the fork mouth' }, true, 0);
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
  // 2. Racing line (ai/line-planner.js) on the main road or the branch, inside the legal corridor.
  //    Before the start, outside town for world traffic, and on a go-around the bot keeps the
  //    lane logic below; it is also the fallback when no line can be planned.
  // -------------------------------------------------------------------------
  const tracing = aiTraceActive();
  const usePlanner = Boolean(racer.startedRace) && !worldTrafficLocked && ai.goAroundSplineIdx < 0;
  const trafficInfo = usePlanner
    ? updateTrafficIntents(racer, ai, allRacers, behavior, dt, boostFloor(spec, 0, prof(ai, 'profReserve'), cupMastery(ai).reserve), track)
    : null;
  const planInfo = usePlanner
    ? updatePlan(racer, ai, track, allRacers, boulders, {
      dt, approachBranch, approachingJump, targetPit, inTargetPit, pitNeed, pitAvoidPenalty, tracing, guideT, totalLaps,
      traffic: trafficInfo ? trafficInfo.traffic : null,
    })
    : null;
  const planActive = Boolean(planInfo);
  if (tracing && planInfo && planInfo.replanned) {
    const fresh = planInfo.fresh;
    const alts = fresh.alts || [];
    emitAIDecision(racer, 'line', {
      guide: ai.planGuide < 0 ? 'main' : 'branch',
      branchIdx: ai.planGuide,
      entering: ai.planEnter,
      planner: true,
      held: false,
      chosenIdx: alts.findIndex((a) => a.chosen),
      currentLane: planInfo.carLat,
      grooveOffered: alts.some((a) => a.tag === 'groove'),
      grooveReason: alts.some((a) => a.tag === 'groove') ? '' : 'no Dirt Track band in the corridor ahead',
      approachBiasLane: null,
      pitBiasLane: targetPit ? targetPit.lateral : null,
      blockedLane: ai.blockedLaneTimer > 0 ? ai.blockedLane : null,
      origin: { x: racer.x, y: racer.y },
      planCost: fresh.cost,
      envelope: fresh.x.map((x, k) => ({ x: Math.round(x * 10) / 10, y: Math.round(fresh.y[k] * 10) / 10, v: Math.round(Math.min(999, fresh.v[k])), vf: Math.round(fresh.vf[k]), cap: Math.round(Math.min(999, fresh.cap[k])), lat: Math.round(fresh.lat[k]), surf: fresh.surf[k] })),
      candidates: alts.map((a) => ({
        label: a.tag ? `${a.tag} ${Math.round(a.lat)}` : `lat ${Math.round(a.lat)}`,
        lane: a.lat,
        at: a.at,
        cost: Math.round(a.cost * 1000) / 1000,
        pts: a.pts.map(([x, y]) => [Math.round(x * 10) / 10, Math.round(y * 10) / 10]),
      })),
    });
  }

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
  // Trace only (tools): every candidate lane scored this tick and how the winner was picked.
  const traceCands = tracing ? [] : null;
  let traceLine = null;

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

    if (!planActive) {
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
      let bestIdx = -1;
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
        if (tracing) traceCands.push({ lane, cost: c });
        if (c < bestCost) {
          bestCost = c;
          bestLane = lane;
          bestIdx = i;
        }
      }
      let heldLane = false;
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
        if (tracing) traceCands.push({ lane: ai.currentLane, cost: curCost, label: 'current' });
        if (curCost < 110 && curCost <= bestCost + LANE_LEEWAY_COST_MARGIN * 0.85) {
          bestLane = ai.currentLane;
          heldLane = true;
        }
      }
      if (tracing) {
        traceLine = {
          guide: 'branch', branchIdx: ai.activeBranchIdx, sampleLookFn, held: heldLane,
          chosenIdx: heldLane ? traceCands.length - 1 : bestIdx,
          grooveOffered: false, grooveReason: 'branches offer fixed lanes only',
          approachBiasLane: null, pitBiasLane: null,
        };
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
      if (tracing) {
        traceCands.push({ lane: bestLane, cost: 0, label: 'grid' });
        traceLine = { guide: 'main', branchIdx: -1, sampleLookFn, held: true, chosenIdx: 0, grooveOffered: false, grooveReason: 'holding grid lane before the start', approachBiasLane: null, pitBiasLane: null };
      }
    } else if (!planActive) {
      const pitBiasLane = targetPit ? targetPit.lateral : null;
      const pitBiasWeight = targetPit ? pitNeed * (inTargetPit ? 2.5 : 1.65) : 0;
      const blockedLaneWeight = ai.blockedLaneTimer > 0 ? clamp(ai.blockedLaneTimer / 2.0, 0.25, 1.0) : 0;
      const maxMainLane = Math.max(8, localMainWallOff - 6);
      const mainCandidateLanes = MAIN_LANE_FRACS.map((f) => clamp(f * localMainHalfW, -maxMainLane, maxMainLane));
      const candidateLanes = targetPit
        ? [...mainCandidateLanes, targetPit.lateral]
        : mainCandidateLanes;
      // The groove of a dirt section, followed from where the car is: one more candidate, priced
      // by the same rules (the meander crosses the fixed lanes, which climb its mound shoulders).
      let grooveTarget = null;
      let grooveReason = 'not on Dirt Track or Dirt now';
      const grooveSurf = driveSurfaceFor(track, racer.surface);
      if (grooveSurf === SURFACE_TYPES.DIRT_TRACK || grooveSurf === SURFACE_TYPES.DIRT) {
        grooveReason = 'no groove found at all three look points';
        const sp0 = sampleLookFn(0);
        let from = (racer.x - sp0.x) * sp0.nx + (racer.y - sp0.y) * sp0.ny;
        const at = [];
        for (let k = 0; k < 3; k++) {
          const g = grooveLateralAt(track, sampleLookFn(k), from, maxMainLane);
          if (g === null) break;
          at.push(g);
          from = g;
        }
        if (at.length === 3) {
          const gT = grooveLateralAt(track, targetSample, at[1], maxMainLane);
          if (gT !== null) {
            grooveTarget = gT;
            candidateLanes.push({ at, target: gT });
            grooveReason = '';
          } else {
            grooveReason = 'no groove at the aim point';
          }
        }
      }
      let bestCost = Infinity;
      let bestIdx = -1;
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
        if (tracing) {
          traceCands.push(typeof lane === 'number'
            ? { lane, cost: c, label: targetPit && i === mainCandidateLanes.length ? 'pit' : null }
            : { lane: lane.target, at: lane.at, cost: c, label: 'groove' });
        }
        if (c < bestCost) {
          bestCost = c;
          bestLane = typeof lane === 'number' ? lane : lane.target;
          bestIdx = i;
        }
      }
      let heldLane = false;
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
        if (tracing) traceCands.push({ lane: ai.currentLane, cost: curCost, label: 'current' });
        if (curCost < 110 && curCost <= bestCost + leewayMargin) {
          bestLane = ai.currentLane;
          heldLane = true;
        }
      }
      if (tracing) {
        traceLine = {
          guide: 'main', branchIdx: -1, sampleLookFn, held: heldLane,
          chosenIdx: heldLane ? traceCands.length - 1 : bestIdx,
          grooveOffered: grooveTarget !== null, grooveReason,
          approachBiasLane, pitBiasLane,
        };
      }
    }
  }
  if (tracing && traceLine) {
    const look = traceLine.sampleLookFn;
    emitAIDecision(racer, 'line', {
      guide: traceLine.guide,
      branchIdx: traceLine.branchIdx,
      held: traceLine.held,
      chosenIdx: traceLine.chosenIdx,
      currentLane: ai.currentLane,
      grooveOffered: traceLine.grooveOffered,
      grooveReason: traceLine.grooveReason,
      approachBiasLane: traceLine.approachBiasLane,
      pitBiasLane: traceLine.pitBiasLane,
      blockedLane: ai.blockedLaneTimer > 0 ? ai.blockedLane : null,
      origin: { x: racer.x, y: racer.y },
      candidates: traceCands.map((c) => {
        const at = c.at || [c.lane, c.lane, c.lane];
        const pts = at.map((l, k) => {
          const sp = look(k);
          return [Math.round((sp.x + sp.nx * l) * 10) / 10, Math.round((sp.y + sp.ny * l) * 10) / 10];
        });
        return { label: c.label || `lane ${Math.round(c.lane)}`, lane: c.lane, at, cost: c.cost, pts };
      }),
    });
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
  const maxClimbNow = maxClimbGrade(spec, driveSurfaceFor(track, racer.surface), { isRain: Boolean(track.isRain) });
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
  // Backing down for a run-up, and driving against the roll that is left after it, is the recovery
  // itself, not another stall: counted as one, it sends the car back again before it has driven at the climb.
  const arrestingRoll = fwdSpeed <= 0.5 && ai.fwdAccelAvg > 5 && !wallAhead && !obstacleAhead;
  if (isStalling && ai.recoveryTimer <= 0 && !(ai.reverseRunupTimer > 0) && !arrestingRoll) {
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
      if (ai.runupAttempts >= 2 && ai.runupAttempts <= RUNUP_MAX_ATTEMPTS) {
        ai.recoveryTimer = 0;
        ai.reverseRunupTimer = clamp(1.5 + ai.runupAttempts * 0.45, 2.1, 3.9);
      }
    }
    // Choose counter-steer direction away from the wall/edge (toward road center or open side)
    const rx = -fy;
    const ry = fx;
    const leftClear = track.getSurfaceAt(racer.x - rx * 14, racer.y - ry * 14) !== SURFACE_TYPES.WALL;
    const rightClear = track.getSurfaceAt(racer.x + rx * 14, racer.y + ry * 14) !== SURFACE_TYPES.WALL;
    if (leftClear && !rightClear) ai.recoverySteer = -0.85;
    else if (rightClear && !leftClear) ai.recoverySteer = 0.85;
    // Repeating an escape at the same spot with no wall forcing a side: keep turning the way the
    // last attempt did. Re-choosing from the aim (which moves as the car shuffles) flips the turn
    // each attempt and the attempts cancel out, so a car boxed in by faces never comes round.
    else if (ai.escapeAttempts > 0 && ai.recoverySteer) ai.recoverySteer = Math.sign(ai.recoverySteer) * 0.85;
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
    if (((obstacleAhead || wallAhead) && !hillStalled) || (hillStalled && ai.runupAttempts > RUNUP_MAX_ATTEMPTS)) {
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
  const trafficLane = worldTrafficLocked && Number.isFinite(racer.worldLane) ? racer.worldLane : null;
  const trafficDir = racer.worldReverse ? -1 : 1;
  let trafficT = 0;
  if (trafficLane !== null) bestLane = trafficLane;
  let tx;
  let ty;
  let planLook = 0;
  if (planActive) {
    // Pure pursuit on the planned line; the lane is where the car really is across its guide.
    ai.currentLane = planInfo.carLat;
    planLook = clamp(PLAN_LOOK_BASE + racer.speed * PLAN_LOOK_GAIN, PLAN_LOOK_BASE, PLAN_LOOK_MAX);
    // A car that turns slowly at this speed (a truck on pavement) aims further ahead, in proportion
    // to its tightest turn: it rejoins its line over a distance it can turn in, instead of being
    // asked for a turn it cannot make and lifting for it.
    const yawNow = fullLockYawRate(spec, driveSurfaceFor(track, racer.surface), racer.speed, { isRain: Boolean(track.isRain) });
    const rTurn = yawNow > 1e-3 ? racer.speed / yawNow : 0;
    planLook = clamp(Math.max(planLook, PLAN_LOOK_TURN_SHARE * rTurn), PLAN_LOOK_BASE, PLAN_LOOK_MAX);
    const lookFloor = clamp(PLAN_LOOK_TURN_FLOOR * rTurn, PLAN_LOOK_BASE, planLook);
    let aim = pointAlongPlan(planInfo.plan, racer.x, racer.y, planInfo.loc, planLook);
    // Pure pursuit cuts the inside of a bend by the chord's sagitta: shorten the lookahead until
    // the plan between the car and the aim stays within PLAN_CHORD_TOL of the straight line to it,
    // so a narrow groove that snakes is followed instead of cut across.
    for (let n = 0; n < PLAN_CHORD_SHRINKS && planLook > lookFloor; n++) {
      if (planChordSag(planInfo.plan, racer, planInfo.loc, planLook, aim) <= PLAN_CHORD_TOL) break;
      planLook = Math.max(lookFloor, planLook * 0.72);
      aim = pointAlongPlan(planInfo.plan, racer.x, racer.y, planInfo.loc, planLook);
    }
    tx = aim.x;
    ty = aim.y;
  } else if (trafficLane !== null) {
    // Pure pursuit along the lane itself, from where the car really is along the road: a far aim
    // point cuts the inside of a bend, across the centre line into oncoming cars.
    const c = track.findClosestSpline(racer.x, racer.y, racer.splineIdx).point;
    trafficT = c.t + ((racer.x - c.x) * Math.cos(c.heading) + (racer.y - c.y) * Math.sin(c.heading)) / track.totalLength;
    const want = trafficLaneWanted(racer, track, trafficT, trafficDir, trafficLane, driveSurfaceFor(track, racer.surface));
    ai.currentLane += (want - ai.currentLane) * Math.min(1, TRAFFIC_SHOULDER_RATE * dt);
    const lane = ai.currentLane;
    const look = trafficLook(racer, track, trafficT, trafficDir, lane);
    const aim = trafficLanePoint(track, trafficT, look, trafficDir, lane);
    aimAt = (frac) => ({ ...trafficLanePoint(track, trafficT, look * frac, trafficDir, lane), nx: 0, ny: 0 });
    tx = aim.x;
    ty = aim.y;
  } else {
    ai.currentLane += (bestLane - ai.currentLane) * Math.min(1, laneRate * dt);
    tx = targetSample.x + targetSample.nx * ai.currentLane;
    ty = targetSample.y + targetSample.ny * ai.currentLane;
  }
  const traceTarget = tracing ? { x: tx, y: ty } : null;
  // Don't steer across ground the racer step would stop us at: the same face rule (sweepFace,
  // faceClimbSlope), along the line to the aim point. Pull the aim point in along the path until
  // that line is clear, so the car follows the corner instead of cutting into the bank.
  // Only a clear line to drivable ground replaces the aim; otherwise the aim stays where it was.
  if (planActive && !racer.airborne) {
    // The same pull-in along the planned line.
    const climb = faceClimbSlope(aiLiftFactor);
    if (sweepFace(track, racer.x, racer.y, tx, ty, racer.z, climb, FLANK_PROBE)) {
      for (const frac of AIM_PULL_IN) {
        const p = pointAlongPlan(planInfo.plan, racer.x, racer.y, planInfo.loc, planLook * frac);
        const surf = track.getSurfaceAt(p.x, p.y);
        if (surf === SURFACE_TYPES.WALL || surf === SURFACE_TYPES.OUT_OF_BOUNDS) continue;
        if (surf === SURFACE_TYPES.WATER && !track.iceActive) continue;
        if (sweepFace(track, racer.x, racer.y, p.x, p.y, racer.z, climb, FLANK_PROBE)) continue;
        tx = p.x;
        ty = p.y;
        break;
      }
    }
  } else if (aimAt && !racer.airborne) {
    const climb = faceClimbSlope(aiLiftFactor);
    if (sweepFace(track, racer.x, racer.y, tx, ty, racer.z, climb, FLANK_PROBE)) {
      for (const frac of AIM_PULL_IN) {
        const s = aimAt(frac);
        const px = s.x + s.nx * ai.currentLane;
        const py = s.y + s.ny * ai.currentLane;
        const surf = track.getSurfaceAt(px, py);
        if (surf === SURFACE_TYPES.WALL || surf === SURFACE_TYPES.OUT_OF_BOUNDS) continue;
        if (surf === SURFACE_TYPES.WATER && !track.iceActive) continue;
        if (sweepFace(track, racer.x, racer.y, px, py, racer.z, climb, FLANK_PROBE)) continue;
        tx = px;
        ty = py;
        break;
      }
    }
  }
  const desiredHeading = Math.atan2(ty - racer.y, tx - racer.x);
  const headingErr = wrapAngle(desiredHeading - racer.heading);

  let steer = clamp(headingErr * 2.85, -1, 1);
  if ((planActive || trafficLane !== null) && !racer.airborne && racer.speed > 20) {
    // Pure pursuit: the curvature that reaches the aim point, steered with the racer step's own
    // full-lock yaw rate (route-model), so the car turns as much as the line needs at any speed.
    const aimDist = Math.max(10, Math.hypot(tx - racer.x, ty - racer.y));
    const kappaCmd = (2 * Math.sin(clamp(headingErr, -Math.PI / 2, Math.PI / 2))) / aimDist;
    const fwdSpeed = racer.vx * Math.cos(racer.heading) + racer.vy * Math.sin(racer.heading);
    const yawMax = fullLockYawRate(spec, driveSurfaceFor(track, racer.surface), racer.speed, { isRain: Boolean(track.isRain), fwdSpeed });
    if (yawMax > 1e-3) {
      const ff = clamp((kappaCmd * racer.speed) / yawMax, -1, 1);
      if (Math.abs(ff) > Math.abs(steer)) steer = ff;
    }
  }

  const mastery = cupMastery(ai);
  // Sliding down a water bank: the nose can point at the line while the car still goes sideways
  // into the deep. A harder cup's driver steers the way it is really going back to the line, and
  // keeps the throttle on without boost until the slide is over.
  let bankSlide = false;
  if (mastery.types && planActive && !racer.airborne && racer.speed > 20 && driveSurfaceFor(track, racer.surface) === SURFACE_TYPES.WATER
    && !hasRacerCapability(racer, 'deepWaterIntake')) {
    const slip = wrapAngle(desiredHeading - Math.atan2(racer.vy, racer.vx)) - headingErr;
    if (Math.abs(slip) > BANK_SLIDE_SLIP) {
      bankSlide = true;
      steer = clamp((headingErr + clamp(slip, -BANK_SLIDE_MAX, BANK_SLIDE_MAX)) * 2.85, -1, 1);
    }
  }
  const maneuverWhy = !racer.startedRace || racer.finished || racer.worldTraffic ? 'not racing'
    : racer.airborne ? 'airborne'
      : ai.recoveryTimer > 0 || ai.escapeTimer > 0 || ai.reverseRunupTimer > 0 || ai.stuckTimer > 0.3 ? 'recovering'
        : approachingJump ? 'jump'
          : inTargetPit || racer.surface === SURFACE_TYPES.PIT_STRIP ? 'pit' : '';
  const maneuverAllowed = !maneuverWhy;

  // Speed modulation based on corner sharpness, narrow branch width, sharp branch entry, AND surface-effective Handling
  const aiSurf = driveSurfaceFor(track, racer.surface);
  const aiOffroad = aiSurf === SURFACE_TYPES.DIRT || aiSurf === SURFACE_TYPES.ROCKS || aiSurf === SURFACE_TYPES.OFFROAD;
  const effectiveSharpness = Math.max(cornerSharpness, approachEntrySharpness * 0.9);
  const sharpCorner = effectiveSharpness > SHARP_CORNER;
  const cornerSafeSpeed = aiCornerSpeed(spec, aiSurf, aiLiftFactor, Boolean(track && track.isRain), effectiveSharpness, activeBranchHalfW, ai.skill);

  // Full throttle: skill sets margins and lapses (ai/skill.js), race pressure the integrity spend
  // (ai/race-pressure.js); nothing trims a bot for where the player is.
  let throttle = 1.0;
  let brake = 0;

  let vAllowed = Infinity;
  let vEnvelope = Infinity;
  let vTurnCap = Infinity;
  let planDrift = false;
  if (planActive) {
    // The planned line's speed envelope: corner caps braked back along the line (shared braking
    // and yaw models), on the main road and branches alike.
    vAllowed = allowedSpeedNow(spec, racer, planInfo.plan, planInfo.loc.next, planInfo.loc.toNext, {
      surface: aiSurf, slope: clamp(aheadSlope, -1, 1), handlingFactor, brakeUse: skillMargins(ai).brakeUse, isRain: Boolean(track.isRain),
    });
    // A harder cup's driver arrives at a fork faster: brake for the turn into the branch from
    // where the car has to, not from where the planned line first shows how tight it is.
    if (mastery.types) vAllowed = Math.min(vAllowed, forkEntrySpeedNow(racer, track, ai, aiSurf));
    vEnvelope = vAllowed;
    // The turn pure pursuit asks for right now (heading error over the aim distance) must be one
    // the car can make at this speed: the line's envelope does not know how the car is pointing.
    const aimDist = Math.max(10, Math.hypot(tx - racer.x, ty - racer.y));
    const kappaNow = (2 * Math.sin(clamp(Math.abs(headingErr) - PLAN_TURN_ERR_FREE * clamp((racer.speed - PLAN_TURN_FREE_V0) / (PLAN_TURN_FREE_V1 - PLAN_TURN_FREE_V0), 0, 1), 0, Math.PI / 2))) / aimDist;
    // Never under the speed the car turns its tightest at: slower only turns it slower.
    const vTurn = Math.max(PLAN_TURN_FLOOR, minRadiusSpeed(spec, aiSurf, { isRain: Boolean(track.isRain) }),
      cornerSpeedForCurvature(spec, aiSurf, kappaNow / PLAN_TURN_USE, { isRain: Boolean(track.isRain) }));
    const over = racer.speed - vAllowed;
    if (over > PLAN_BRAKE_OVER) {
      // The envelope is braked at PLAN_BRAKE_USE of the car's braking: brake that hard once the
      // next replan has confirmed it (or at once when far over).
      ai.envOverTimer += dt;
      throttle = 0;
      if (ai.envOverTimer >= PLAN_ENV_BRAKE_SEC || over > PLAN_ENV_BRAKE_NOW) brake = clamp(0.8 + over / 25, 0.8, 1);
    } else if (over > PLAN_BRAKE_OVER - PLAN_FEATHER_BAND) {
      ai.envOverTimer = 0;
      const f = (over - (PLAN_BRAKE_OVER - PLAN_FEATHER_BAND)) / PLAN_FEATHER_BAND;
      throttle = Math.min(throttle, clamp(0.88 - f * 0.5, 0.38, 0.88));
    } else {
      ai.envOverTimer = 0;
    }
    // Too fast for the turn the car is asking for right now: lift at once, brake as for the
    // envelope once it has lasted PLAN_TURN_BRAKE_SEC. (The heading error jumps for a moment
    // whenever the plan moves, e.g. lining up for a fork; braking hard on every jump costs the
    // run-up a ramp or a climb needs, while a real hairpin keeps asking.)
    const turnOver = racer.speed - vTurn;
    if (turnOver > PLAN_BRAKE_OVER) {
      ai.turnOverTimer += dt;
      throttle = 0;
      if (ai.turnOverTimer >= PLAN_TURN_BRAKE_SEC) brake = Math.max(brake, clamp(0.8 + turnOver / 25, 0.8, 1));
    } else {
      ai.turnOverTimer = 0;
    }
    // Still too fast for that turn on grip once it has lasted: a drift's turn-in helps the nose
    // round, when the speed it keeps (the share over the grip speed) is worth its wear at the
    // price the line pays for integrity. (Speeds are still planned on grip: a held drift's yaw
    // falls away as the slide eats forward speed.)
    if (ai.turnOverTimer >= PLAN_TURN_BRAKE_SEC && Math.abs(headingErr) > 0.18 && racer.speed > 50) {
      const driftCost = computeDriftWearRate(spec.weightFactor ?? 1.0, racer.speed, clamp(spec.wearArmor ?? 0, 0, 0.70), spec.driftWearMult ?? 1)
        * lineWearPrice(racer.integrity, ai);
      planDrift = 1 - vTurn / racer.speed > driftCost;
    }
    vAllowed = Math.min(vAllowed, vTurn);
    vTurnCap = vTurn;
    if (Math.abs(headingErr) > 0.72 && racer.speed > vAllowed * 0.85) {
      throttle = 0;
      brake = Math.max(brake, 0.55);
    }
  } else {
    ai.envOverTimer = 0;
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
      // Flat-ground braking for this build (brake parts, tyre grip, downforce at this speed, engine
      // braking); gravity along the road to each corner is added per corner below.
      const aFlat = estimateBrakingDecel(spec, racer.speed, { surface: aiSurf, handlingFactor, isRain: Boolean(track.isRain) });
      const aBrake = Math.max(20, aFlat);
      const reach = Math.min(720, (racer.speed * racer.speed) / (2 * aBrake) + 160);
      const scanDir = racer.worldReverse ? -1 : 1;
      let brakePointExcess = 0;
      for (let d = 20; d <= reach; d += 30) {
        const a = track.sampleAtT(guideT + (d / track.totalLength) * scanDir);
        const b = track.sampleAtT(guideT + ((d + 140) / track.totalLength) * scanDir);
        const s = Math.abs(wrapAngle(b.heading - a.heading));
        if (s <= SHARP_CORNER) continue;
        const vc = aiCornerSpeed(spec, aiSurf, aiLiftFactor, Boolean(track && track.isRain), s, null, ai.skill) * 1.07;
        // Downhill into the corner the car needs longer to slow down; uphill it stops sooner.
        const grade = (contactHeight(track, a.x, a.y) - racer.z) / Math.max(1, d);
        const aCorner = Math.max(20, aFlat + GRAVITY * slopeSin(clamp(grade, -1, 1)));
        const vAllowed = Math.sqrt(vc * vc + 2 * aCorner * Math.max(0, d - 10));
        if (racer.speed > vAllowed) brakePointExcess = Math.max(brakePointExcess, racer.speed - vAllowed);
      }
      if (brakePointExcess > 0) {
        throttle = 0;
        brake = Math.max(brake, clamp(0.5 + brakePointExcess / 30, 0.5, 1));
      }
    }
    // Lane-locked traffic slows to what its own lane's bends allow, so it does not run wide.
    if (trafficLane !== null && !racer.airborne) {
      vAllowed = trafficLaneSpeed(racer, track, trafficT, trafficDir, trafficLane, aiSurf);
      // ...and no faster than the turn back to its lane allows, when it is off it.
      const kappaNow = (2 * Math.sin(Math.min(Math.abs(headingErr), Math.PI / 2))) / Math.max(10, Math.hypot(tx - racer.x, ty - racer.y));
      vAllowed = Math.min(vAllowed, Math.max(TRAFFIC_MIN_SPEED, minRadiusSpeed(spec, aiSurf, { isRain: Boolean(track.isRain) }),
        cornerSpeedForCurvature(spec, aiSurf, kappaNow / TRAFFIC_TURN_USE, { isRain: Boolean(track.isRain) })));
      const over = racer.speed - vAllowed;
      if (over > 0) {
        throttle = 0;
        if (over > PLAN_BRAKE_OVER) brake = Math.max(brake, clamp(0.5 + over / 30, 0.5, 1));
      }
    }
  }

  // The cornering technique for this plan (cups above Green): chosen before the turn, it takes the
  // place of the grip steering and speed control above. Everything below still outranks it.
  let maneuver = null;
  if (planActive && mastery.types) {
    const manFloor = aiDriftIntegrityFloor(racer);
    const manBoostFloor = maneuverAllowed ? liveBoostFloor(racer, track, spec, guideT, totalLaps) : 0;
    // Integrity to spare over both floors is cheap; near them a slide pays the full exchange.
    const surplus = racer.integrity - Math.max(manFloor, manBoostFloor);
    maneuver = updateManeuver(racer, ai, track, planInfo, mastery, {
      dt, tracing, boulders, racers: allRacers, brakeUse: skillMargins(ai).brakeUse, climb: faceClimbSlope(aiLiftFactor),
      allowed: maneuverAllowed, why: maneuverWhy, wearSec: lineWearPrice(racer.integrity, ai) * clamp(1 - surplus / MAN_WEAR_SURPLUS, MAN_WEAR_MIN, 1),
      floor: manFloor, boostFloor: manBoostFloor,
      // The crest found last tick (crestLiftOffSpeed runs below): its safe speed is never raised.
      crest: ai.crestSafeSpeed > 0 ? { dist: ai.crestDist, safe: ai.crestSafeSpeed } : null,
    });
    if (maneuver) {
      steer = maneuver.steer;
      throttle = maneuver.throttle;
      brake = maneuver.brake;
    }
  }

  // If facing a steep climb, approaching a jump, or recovering from rollback, stay on full throttle!
  // On a planned line the envelope already includes the grade: the climb override only applies
  // while the car is within it.
  if ((aheadSlope > 0.08 || ai.stuckTimer > 0.2 || (approachingJump && Math.abs(headingErr) < 0.38))
      && ((!planActive && trafficLane === null) || racer.speed <= vAllowed || ai.stuckTimer > 0.2)) {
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
    const aFlat = estimateBrakingDecel(spec, v, { surface: aiSurf, handlingFactor, isRain: Boolean(track.isRain) });
    const aBrake = Math.max(20, aFlat);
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
      // Gravity on the road down (or up) to the boulder.
      const grade = clamp((b.z - racer.z) / Math.max(1, along), -1, 1);
      const aBoulder = Math.max(20, aFlat + GRAVITY * slopeSin(grade));
      const vAllowed = Math.sqrt(vPass * vPass + 2 * aBoulder * gap);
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
    const aBrake = Math.max(20, estimateBrakingDecel(spec, v, { surface: aiSurf, handlingFactor, slope: clamp(aheadSlope, -1, 1), isRain: Boolean(track.isRain) }));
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
    const crest = crestLiftOffSpeed(racer, track, guideT, ai.currentLane, budget, activeBranchPath,
      planActive ? (d) => planPointAt(planInfo.plan, racer, planInfo.loc, d) : null,
      planActive ? (d, v) => planAllowedAt(planInfo.plan, racer, planInfo.loc, d, v, aiSurf, handlingFactor, Boolean(track.isRain)) : null);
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

  // The pit strip this bot is lining up for is coming up soon (allows dumping boost right before
  // healing). Only the pit it means to use (targetPit, set once it is missing integrity): integrity
  // spent before a pit it will drive past is not given back.
  let pitAhead = false;
  if (ai.activeBranchIdx < 0 && targetPit && !inTargetPit) {
    const dPit = forwardDeltaT(guideT, targetPit.tStart);
    pitAhead = dPit > 0.005 && dPit < 0.11;
  }

  // Smart aggressive turbo boost & drift-boosting:
  //  - Never boosts mid-air (boost is a boost to engine power, not mid-air thrust).
  //  - Never boosts while on a Pit Strip (boost is disabled on Pit Strips).
  //  - Always boosts when heading toward a jump if below target launch speed!
  //  - Heavy lifted builds save integrity offroad and spend it boosting on pavement straights!
  //  - Low-lift builds preserve enough integrity to survive rough dirt/rock sections without wrecking!
  //  - Keeps extra integrity buffer when in close traffic so pack bumps don't cause wrecks!
  //  - Burns extra integrity when approaching a Pit Strip, chasing a rival close ahead (race pressure), or sprinting to the finish!
  //  - Drift-boosts through corners when off the brake and clear of walls, budgeting combined
  //    boost + drift wear (scaled by Wear Armor, vehicle weight, and cup difficulty/skill).
  ai.boostCooldown -= dt;
  ai.driftBoostCooldown = Math.max(0, (ai.driftBoostCooldown ?? 0) - dt);
  const aiLiftArmor = clamp(spec.liftArmor ?? (aiLiftFactor * 0.78), 0, 0.92);
  const aiWearArmor = clamp(spec.wearArmor ?? 0, 0, 0.70);
  const driftBoostAggro = clamp((ai.driftBoostAggression ?? 0.5) * prof(ai, 'profDrift'), 0.22, 1.0);
  const driveMode = spec.drivetrainMode || racer.drivetrainMode || 'AWD';

  const driftWearRate = computeDriftWearRate(spec.weightFactor ?? 1.0, racer.speed, aiWearArmor, spec.driftWearMult ?? 1);
  const driftIntFloor = aiDriftIntegrityFloor(racer);
  const canSafelyDrift = !racer.finished && racer.integrity > driftIntFloor;
  const allowAiDrift = maneuver !== null || driveMode !== 'FWD' || Math.abs(headingErr) > 0.42;
  const rearBrakesBroken = Boolean(spec.rearBrakesBroken);
  // On a planned line the bot drifts when it is too fast for the turn it is asking for on grip
  // (planDrift); otherwise on the old sharp-corner rule.
  const wantsDrift =
    !racer.airborne &&
    !rearBrakesBroken &&
    allowAiDrift &&
    canSafelyDrift &&
    handlingFactor >= 0.50 &&
    (planActive
      ? (maneuver ? maneuver.drift : planDrift)
      : sharpCorner && Math.abs(headingErr) > 0.18 && racer.speed > 78);

  let inTraffic = false;
  for (const other of allRacers) {
    if (other === racer || (other.id != null && other.id === racer.id) || other.exploded) continue;
    if (Math.hypot(other.x - racer.x, other.y - racer.y) < 22) {
      inTraffic = true;
      break;
    }
  }

  // Integrity kept in hand when boosting (liveBoostFloor, boost-policy.js): a reserve for one hard
  // knock plus the wear the road still takes out of this build before the next pit or the finish,
  // so it falls toward a pit and on the last lap by itself. More in traffic (contact).
  let boostIntFloor = liveBoostFloor(racer, track, spec, guideT, totalLaps);
  if (inTraffic) boostIntFloor += 12;
  // On a planned line boost goes where it pays: a runway along the plan on which the envelope lets
  // the car gain speed for BOOST_START_SEC (BOOST_KEEP_SEC to carry on a burst already running, so
  // it is not cut by a wobble of the aim), on ground where boost adds speed for this build.
  const boostGainHere = boostGainOn(spec, aiSurf, aiLiftFactor, 0, Boolean(track.isRain));
  // Boost goes on the ground where it pays this build most, as far as the integrity above the floor
  // reaches to the next pit (boostGainBar): a lifted truck's dirt and rock before pavement. Any
  // ground on the way into a pit it is about to use.
  if (planActive && (forceRouteRecheck || !(ai.boostGainBar > 0))) {
    // Never under the least gain this build's integrity is worth spending on (boostGainFloor).
    ai.boostGainBar = Math.max(boostGainFloor(spec, mastery.exchange), boostGainBar(racer, ai, track, spec, aiLiftFactor, boostIntFloor, guideT, totalLaps));
  }
  // Running from a rammer closing behind (escape): spend boost on any ground it pays on, not only
  // where the budget would (the integrity floor is unchanged).
  const escapeShare = trafficInfo && trafficInfo.rammerBehind ? clamp(prof(ai, 'profEscape'), 0, 1) : 0;
  const boostGainNeed = BOOST_MIN_GAIN + (1 - escapeShare) * Math.max(0, (ai.boostGainBar || 0) - BOOST_MIN_GAIN);
  let boostRunway = 0;
  if (planActive && !racer.airborne) {
    const need = racer.manualBoosting ? BOOST_KEEP_SEC : BOOST_START_SEC;
    const bud = longitudinalBudget(spec, aiSurf, clamp(aheadSlope, -1, 1), racer.speed, { liftFactor: aiLiftFactor, isRain: Boolean(track.isRain), powerMult: BOOST_POWER_MULT });
    const t = planBoostRunway(planInfo, racer, (bud.drive - bud.resist) / bud.mass, need);
    boostRunway = t >= need ? t : 0;
  }

  const manualBoostWearRate = boostDrainRate(spec);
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

  const crestRoom = !(ai.crestSafeSpeed > 0) || ai.crestCoastSpeed < ai.crestSafeSpeed - CREST_BOOST_MARGIN;
  const canBoostNow = !racer.airborne && racer.surface !== SURFACE_TYPES.PIT_STRIP && !racer.finished && !liftingOff && crestRoom && !boulderCaution && !faceCaution;
  // A burst held over a flicker (BOOST_HOLD_SEC): paused in the air, ended at once by any hard reason.
  if (!racer.airborne) ai.boostHold = Math.max(0, ai.boostHold - dt);
  const holdBurst = planActive && ai.boostHold > 0 && canBoostNow &&
    brake <= 0 &&
    racer.speed < vEnvelope - 2 &&
    ai.turnOverTimer < PLAN_TURN_BRAKE_SEC &&
    Math.abs(headingErr) < BOOST_PLAN_HEADING &&
    racer.integrity > boostIntFloor &&
    !(inTargetPit && pitNeed > 0.30);
  if (!racer.airborne && !holdBurst) ai.boostHold = 0;
  // On a planned line, boost only with room under the turn pursuit is asking for: boosting while
  // lifting for a turn runs the car wide of it (off the line, into whatever is outside the corner).
  const turnRoom = !planActive || racer.speed < vTurnCap - BOOST_ENVELOPE_GAP;
  let boost = false;
  let boostReason = '';
  if (canBoostNow) {
    // A jump's run-up boost keeps under the plan's envelope like any other: the envelope already
    // carries the landing's own limit, and boosting past it only means braking on the ramp.
    if (
      brake <= 0 &&
      (!planActive || racer.speed < vEnvelope - BOOST_ENVELOPE_GAP) &&
      approachingJump &&
      needsJumpBoost &&
      readyToBoostForJump &&
      racer.speed < approachingJump.targetLaunchSpeed * 1.05 &&
      Math.abs(headingErr) < 0.36 &&
      racer.integrity > LOW_INTEGRITY_ACTION_FLOOR + 2
    ) {
      boost = true;
      boostReason = 'jump';
    } else if (brake <= 0 && ai.stuckTimer > 0.45 && racer.integrity > 28 && Math.abs(headingErr) < 0.35) {
      boost = true;
      boostReason = 'unstick';
    } else if (
      brake <= 0 &&
      turnRoom &&
      aheadSlope > 0.14 &&
      push < 0.95 &&
      Math.abs(headingErr) < 0.30 &&
      racer.integrity > 56 &&
      (!aiOffroad || aiLiftFactor >= 0.30)
    ) {
      boost = true;
      boostReason = 'climb';
      if (planActive) ai.boostHold = BOOST_HOLD_SEC;
    } else if (
      wantsDrift &&
      !maneuver &&
      driveMode !== 'FWD' &&
      brake <= 0 &&
      turnRoom &&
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
      boostReason = 'drift';
      throttle = 1.0;
      if (racer.integrity < driftBoostIntFloor + 10) {
        const wearCool = clamp(combinedDriftBoostWear / 24, 0.65, 2.2);
        const aggroCool = 1.35 - driftBoostAggro * 0.70;
        ai.driftBoostCooldown = (0.55 + nextAiRand(ai) * 0.65) * wearCool * aggroCool;
      }
    } else if (
      brake <= 0 &&
      turnRoom &&
      !(inTargetPit && pitNeed > 0.30) &&
      racer.integrity > boostIntFloor &&
      (planActive
        ? boostRunway > 0 && Math.abs(headingErr) < BOOST_PLAN_HEADING && (boostGainHere > boostGainNeed || pitAhead)
        : ai.boostCooldown <= 0 && boostGainHere > boostGainFloor(spec, mastery.exchange) && !sharpCorner && Math.abs(headingErr) < 0.24
          && (!aiOffroad || aiLiftArmor >= 0.35))
    ) {
      // On a planned line the floor alone ends a burst (no cooldown pulses near it); the lane
      // fallback keeps its cooldown.
      boost = true;
      boostReason = 'straight';
      if (planActive) ai.boostHold = BOOST_HOLD_SEC;
      if (!planActive && racer.integrity < boostIntFloor + 8) {
        ai.boostCooldown = 0.9 + nextAiRand(ai) * 0.9;
      }
    } else if (maneuver && maneuver.boost && brake <= 0) {
      boost = true;
      boostReason = 'maneuver';
    } else if (holdBurst) {
      boost = true;
      boostReason = 'held';
    }
    // A boost pad already gives the full boost: manual boost on top of it only costs integrity.
    if (boost && mastery.types && racer.boostTimer > dt) {
      boost = false;
      boostReason = '';
    }
  }

  // 3-point turn / wall-escape / stuck-line reverse recovery
  let reverse = false;
  let finalSteer = steer;
  if (!racer.finished && !racer.airborne) {
    if (ai.reverseRunupTimer > 0) {
      // Held Brake is reverse drive once reverse is engaged (the racer step's auto reverse): backing
      // faster than a run-up needs, ease it so the engine holds the car back, and drive forward
      // against the roll only when that is not enough. Pressed while the car rolls back in a forward
      // gear it only brakes, so let the slope take the car down until reverse can engage.
      const overRev = -fwdSpeed > RUNUP_REVERSE_MAX * RUNUP_REVERSE_OVER;
      const rolling = fwdSpeed < -RUNUP_ROLL_MIN && !racer.inReverse;
      throttle = overRev ? 0.6 : 0;
      brake = overRev || rolling ? 0 : (-fwdSpeed > RUNUP_REVERSE_MAX ? 0.05 : 1.0);
      reverse = !overRev;
      // At rest against the slope behind with reverse engaged: that is all the run-up there is.
      if (racer.inReverse && fwdSpeed > -RUNUP_ROLL_MIN && ai.fwdAccelAvg > 5) ai.reverseRunupTimer = 0;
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
  if (bankSlide && !reverse && Math.abs(headingErr) < Math.PI / 2) {
    // Only drive climbs back up the bank: lifting or braking for the turn lets the car sink.
    throttle = 1;
    brake = 0;
    boost = false;
  }
  // Backing off a rival it just hit that is still close ahead: no throttle, no boost.
  if (trafficInfo && trafficInfo.backoffLift && !racer.finished) {
    throttle = 0;
    boost = false;
  }
  // A skill lapse (ai/skill.js): a short lift, only where a lift costs nothing but time (grounded,
  // racing at speed on the level or downhill, not braking, boosting, lifting for a crest,
  // recovering or in a pit).
  if (racer.startedRace && !racer.finished) {
    const lapseSafe = !racer.airborne && !reverse && !boost && brake === 0 && !liftingOff
      && racer.speed > 40 && aheadSlope < 0.04 && racer.surface !== SURFACE_TYPES.PIT_STRIP
      && !(ai.escapeTimer > 0) && !(ai.recoveryTimer > 0) && !(ai.reverseRunupTimer > 0);
    const cap = stepLapse(ai, dt, lapseSafe);
    if (lapseSafe && cap < 1) throttle = Math.min(throttle, cap);
  }

  // AI with Selectable 4WD engages 4WD on loose/offroad surfaces or steep climbs,
  // and disengages to 2WD (RWD) on flat/downhill pavement for sharper cornering & drifting.
  let toggle4wd = false;
  if (driveMode === 'SELECT_4WD' && !racer.finished) {
    const looseOrSteep =
      driveSurfaceFor(track, racer.surface) === SURFACE_TYPES.DIRT ||
      driveSurfaceFor(track, racer.surface) === SURFACE_TYPES.ROCKS ||
      driveSurfaceFor(track, racer.surface) === SURFACE_TYPES.MUD ||
      driveSurfaceFor(track, racer.surface) === SURFACE_TYPES.WATER ||
      driveSurfaceFor(track, racer.surface) === SURFACE_TYPES.ICE ||
      driveSurfaceFor(track, racer.surface) === SURFACE_TYPES.OFFROAD ||
      driveSurfaceFor(track, racer.surface) === SURFACE_TYPES.GRASS ||
      (racer.prevFwdSlope || 0) > 0.10;
    toggle4wd = looseOrSteep !== Boolean(racer.fourWdEngaged);
  }

  if (tracing) {
    let intent = 'race';
    if (racer.finished) intent = 'finished';
    else if (!racer.startedRace) intent = 'grid';
    else if (ai.reverseRunupTimer > 0) intent = 'runup';
    else if (reverse || (ai.escapeTimer > 0 && ai.recoverySteer)) intent = 'recover';
    else if (boost) intent = 'boost';
    else if (brake > 0) intent = 'brake';
    else if (liftingOff) intent = 'lift';
    else if (targetPit) intent = 'pit';
    emitAIDecision(racer, 'controls', {
      throttle, brake, reverse, steer: finalSteer, drift: !reverse && wantsDrift, boost, toggle4wd,
      intent,
      boostReason: boost ? boostReason : '',
      // Why a straight boost was not taken (tools only): the first condition that failed.
      boostBlock: boost ? '' : (!canBoostNow ? (racer.surface === SURFACE_TYPES.PIT_STRIP ? 'pit strip' : (liftingOff || !crestRoom) ? 'crest' : boulderCaution ? 'boulder' : faceCaution ? 'face' : 'cannot')
        : mastery.types && racer.boostTimer > dt ? 'boost pad' : brake > 0 ? 'braking' : !turnRoom ? 'turn' : (!planActive && ai.boostCooldown > 0) ? 'cooldown' : (inTargetPit && pitNeed > 0.30) ? 'pit line'
          : racer.integrity <= boostIntFloor ? 'floor'
            : planActive ? (boostRunway <= 0 ? 'runway' : Math.abs(headingErr) >= BOOST_PLAN_HEADING ? 'heading' : 'saving for better ground') : 'lane rule'),
      boostGainHere,
      boostGainNeed,
      boostRunway,
      context: racer.worldTraffic ? (worldTrafficLocked ? 'world traffic (lane-locked)' : 'world traffic (in town)') : 'race',
      profile: { wear: ai.profWear, risk: ai.profRisk, reserve: ai.profReserve, groove: ai.profGroove, drift: ai.profDrift, passGap: ai.profPassGap, ram: ai.profRam, escape: ai.profEscape, yield: ai.profYield },
      maneuver: ai.manType ? { type: ai.manType, scale: ai.manScale, phase: maneuverPhase(ai, Boolean(maneuver && maneuver.eased)), count: ai.manCount } : null,
      ramTarget: ai.ramTarget || null,
      escaping: escapeShare > 0,
      route: ai.activeBranchIdx >= 0 ? `branch #${ai.activeBranchIdx + 1}` : (ai.goAroundSplineIdx >= 0 ? 'go-around' : 'main'),
      speed: racer.speed,
      cornerSafeSpeed,
      vAllowed: Number.isFinite(vAllowed) ? vAllowed : null,
      vEnvelope: Number.isFinite(vEnvelope) ? vEnvelope : null,
      vTurn: Number.isFinite(vTurnCap) ? vTurnCap : null,
      planner: planActive,
      integrity: racer.integrity,
      skill: ai.skill,
      pressure: { chase: ai.pressChase, defend: ai.pressDefend },
      lapse: ai.lapseLeft > 0,
      floors: { boost: boostIntFloor, driftBoost: driftBoostIntFloor, drift: driftIntFloor },
      origin: { x: racer.x, y: racer.y },
      target: traceTarget,
      aim: { x: tx, y: ty },
      flags: {
        sharpCorner, boulderCaution, faceCaution, liftingOff,
        approachingJump: Boolean(approachingJump), needsJumpBoost, inTargetPit, pitAhead, inTraffic,
        wallAhead, obstacleAhead, stalling: isStalling, hillStalled,
        recovery: ai.recoveryTimer > 0, escape: ai.escapeTimer > 0, goAround: ai.goAroundSplineIdx >= 0,
        finalLapSprint: onFinalLapSprint,
      },
    });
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
