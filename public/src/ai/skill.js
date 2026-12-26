// Driver skill (isomorphic rule module, in the compat hash).
//
// A bot's skill (ai.skill: slot tier × cup difficulty, initAIProfile in ai.js) sets how close to
// the car's limits it drives and how often it slips, never what the car can do: no throttle over
// 1, no grip, power or damage help. A skill of exactly 1.0 drives at the planner's own constants,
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

/** Skill relative to the reference driver, -1..1 (0 = the planner's constants). */
export function skillDelta(ai) {
  const s = ai && Number.isFinite(ai.skill) ? ai.skill : SKILL_REF;
  return clamp((s - SKILL_REF) / SKILL_RANGE, -1, 1);
}

/** The margins a driver of this skill plans and drives with. */
export function skillMargins(ai) {
  const d = skillDelta(ai);
  return {
    cornerUse: PLAN_CORNER_USE + SKILL_CORNER_SPAN * d,
    brakeUse: PLAN_BRAKE_USE + SKILL_BRAKE_SPAN * d,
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
