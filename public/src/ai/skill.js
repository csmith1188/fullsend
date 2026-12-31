// Driver skill (isomorphic rule module, in the compat hash).
//
// A bot's skill (ai.skill: slot tier × cup difficulty, initAIProfile in ai.js) sets how close to
// the car's limits it drives and how often it slips, never what the car can do. What Blue and Black
// bots get on top of that is in one table, CUP_ASSIST: cheaper boost and drift, and more steering;
// never power, armour or anything that depends on where a player is. A skill of exactly 1.0 drives at the planner's own constants,
// so a skill-1.0 bot is the reference driver the route bake and the measuring tools assume.
//
//   cornerUse   share of the yaw limit corners are planned at (PLAN_CORNER_USE ± SKILL_CORNER_SPAN)
//   brakeUse    share of the braking the speed envelope is braked at (PLAN_BRAKE_USE ± SKILL_BRAKE_SPAN)
//   replanSec   seconds between replans (sharper drivers react sooner)
//   horizonMul  × the braking distance the planner looks ahead
//   lapse       a seeded throttle lift: every LAPSE_CHECK_SEC a draw from the bot's own hash (never
//               ai.rngState, so no other random draw moves) starts one with a chance that falls
//               with skill. Only where a lift is harmless (lapseSafe in ai.js).

import { PLAN_CORNER_USE, PLAN_BRAKE_USE } from './line-planner.js';

/** ai.skill at which a bot drives at the planner's constants. */
export const SKILL_REF = 1.0;
/** ai.skill distance from SKILL_REF that moves every margin its full span. */
export const SKILL_RANGE = 0.1;
export const SKILL_CORNER_SPAN = 0.03;
export const SKILL_BRAKE_SPAN = 0.03;
export const SKILL_REPLAN_BASE = 0.1;
export const SKILL_REPLAN_SPAN = 0.03;
export const SKILL_HORIZON_BASE = 1.3;
export const SKILL_HORIZON_SPAN = 0.1;
export const LAPSE_CHECK_SEC = 2;
/** Chance per check of a lapse at skill SKILL_REF - SKILL_RANGE (half that at SKILL_REF, none at the top). */
export const LAPSE_RATE = 0.08;
export const LAPSE_SEC = 0.3;
export const LAPSE_THROTTLE = 0.6;

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/**
 * Cup mastery: which cornering techniques (ai/maneuver.js) a driver of this cup knows, how many
 * entry speeds it compares for each, how often, and how clearly a technique must win.
 * Explicit settings per cup difficulty (CUPS.aiDifficulty: Green 1.0, Blue 1.05, Black 1.10), the
 * same for every class: what a technique is worth to a build comes from the build's own physics.
 * Green has no techniques: it drives the planner's grip line exactly as it always has.
 *
 *   types        techniques compared (ai/maneuver.js TECHNIQUES)
 *   scales       entry speeds compared, × the planned envelope (1 = plain grip, always compared)
 *   chooseSec    seconds between comparisons
 *   commit       seconds a technique already under way is favoured by (no flicker)
 *   margin       seconds a technique must beat plain grip by
 *   corner       + share of the yaw limit corners are planned at (skillMargins)
 *   brake        + share of the braking the envelope is braked at
 *   line         planLine's line options: candidates per stage, fixed lanes, and the seconds a wu of
 *                rise near the car's climb limit costs (climbSec), so a line goes round a pit or
 *                gully side it could stall on, and the seconds a stage right beside drowning
 *                water costs (shoreSec)
 *   reserve      integrity kept back from boost, on top of the wear expected ahead (boostFloor);
 *                undefined = BOOST_RESERVE_BASE
 *   exchange     least seconds a point of integrity must buy to boost at all (boostGainFloor)
 *   wear         × the price of a point of integrity on the line and in route choice: with cheap
 *                boost a point buys more, so ground damage costs more
 *   maxDanger    routes the designer marked over this danger are refused
 * A cup with techniques also brakes for a fork before the planned line shows it (forkEntrySpeedNow
 * in ai.js). Green leaves all of it at the planner's own constants.
 */
export const CUP_MASTERY = Object.freeze({
  green: Object.freeze({ tier: 'green', from: -Infinity, types: null }),
  blue: Object.freeze({
    tier: 'blue', from: 1.04, types: Object.freeze(['grip', 'lift', 'trail', 'drift']),
    scales: Object.freeze([1.12, 1.3]),
    chooseSec: 0.2, commit: 0.1, margin: 0.08,
    corner: 0.02, brake: 0.02, line: Object.freeze({ cands: 12, fixed: 8, climbSec: 0.25, shoreSec: 0.8 }),
    reserve: 24, exchange: 0.004, wear: 2, maxDanger: 1,
  }),
  black: Object.freeze({
    tier: 'black', from: 1.09, types: Object.freeze(['grip', 'lift', 'trail', 'drift', 'driftBoost']),
    scales: Object.freeze([1.12, 1.25, 1.4, 1.6]),
    chooseSec: 0.13, commit: 0.1, margin: 0.03,
    corner: 0.05, brake: 0.04, line: Object.freeze({ cands: 15, fixed: 11, climbSec: 0.25, shoreSec: 0.8 }),
    reserve: 24, exchange: 0, wear: 3, maxDanger: 0.9,
  }),
});

/**
 * Help a cup gives its bots, on top of driving better: the share of the normal integrity that boost
 * and drift cost them, and steering (yaw) as a multiple of their build's own. The same for every
 * class, fixed for the race and never tied to where a player is. Green has none. The physics reads
 * it from the bot's own copy of its spec (applyBotAssist in physics.js), and so does every
 * prediction the bot makes, so it plans with what it really pays.
 */
export const CUP_ASSIST = Object.freeze({
  green: Object.freeze({ boost: 1, drift: 1, steer: 1 }),
  blue: Object.freeze({ boost: 0.5, drift: 0.5, steer: 1.1 }),
  black: Object.freeze({ boost: 0.25, drift: 0.25, steer: 1.2 }),
});

/** The help a racer gets in a cup of this difficulty: none for players or Cedar Valley traffic. */
export function cupAssist(racer, difficulty) {
  if (!racer || racer.isHuman || racer.isPlayer || racer.worldTraffic) return CUP_ASSIST.green;
  return CUP_ASSIST[cupMastery({ difficulty }).tier];
}

/** The mastery settings of a driver, from its cup difficulty alone (never its class or slot). */
export function cupMastery(ai) {
  const d = ai && Number.isFinite(ai.difficulty) ? ai.difficulty : 1;
  return d >= CUP_MASTERY.black.from ? CUP_MASTERY.black : d >= CUP_MASTERY.blue.from ? CUP_MASTERY.blue : CUP_MASTERY.green;
}

/** Skill relative to the reference driver, -1..1 (0 = the planner's constants). */
export function skillDelta(ai) {
  const s = ai && Number.isFinite(ai.skill) ? ai.skill : SKILL_REF;
  return clamp((s - SKILL_REF) / SKILL_RANGE, -1, 1);
}

/** The margins a driver of this skill plans and drives with. */
export function skillMargins(ai) {
  const d = skillDelta(ai);
  const cup = cupMastery(ai);
  return {
    cornerUse: PLAN_CORNER_USE + SKILL_CORNER_SPAN * d + (cup.corner ?? 0),
    brakeUse: PLAN_BRAKE_USE + SKILL_BRAKE_SPAN * d + (cup.brake ?? 0),
    replanSec: SKILL_REPLAN_BASE - SKILL_REPLAN_SPAN * d,
    horizonMul: SKILL_HORIZON_BASE + SKILL_HORIZON_SPAN * d,
  };
}

/** Chance that one lapse check starts a lapse. */
export function lapseChance(ai) {
  return LAPSE_RATE * (1 - skillDelta(ai)) / 2;
}

function mix32(state) {
  let t = (state + 0x6d2b79f5) >>> 0;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return (t ^ (t >>> 14)) >>> 0;
}

/**
 * Advance the bot's lapse clock by dt. Returns the throttle cap this tick (1 = none). `safe` says
 * a lift is harmless here: a check that falls where it is not is skipped, not postponed.
 */
export function stepLapse(ai, dt, safe) {
  if (ai.lapseLeft > 0) {
    ai.lapseLeft = Math.max(0, ai.lapseLeft - dt);
    return LAPSE_THROTTLE;
  }
  ai.lapseCheck -= dt;
  if (ai.lapseCheck > 0) return 1;
  ai.lapseCheck += LAPSE_CHECK_SEC;
  ai.lapseCount = (ai.lapseCount + 1) >>> 0;
  if (!safe) return 1;
  const u = mix32(((ai.profileSeed >>> 0) ^ Math.imul(ai.lapseCount, 0x9e3779b1)) >>> 0) / 4294967296;
  if (u >= lapseChance(ai)) return 1;
  ai.lapseLeft = LAPSE_SEC;
  return LAPSE_THROTTLE;
}
