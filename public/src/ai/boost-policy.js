/**
 * Boost and integrity policy shared by the AI's live boost decision, its line planner and its route
 * scoring (rule module: in the compat hash).
 *
 * Integrity is one budget, spent chronologically: the bot keeps in hand what the road will still
 * take out of it before the integrity comes back (the next pit strip ahead, else the finish), plus
 * a reserve for one hard knock, and spends the rest on boost (and drift boost) on the ground where
 * boost pays this build most.
 *
 *   boostDrainRate     integrity/s a held boost costs this build (the racer step's own rate)
 *   boostGainOn        seconds one second of boost saves on a surface (boosted / unboosted held speed)
 *   refillDistance     wu to the next pit strip ahead or the finish
 *   expectedWearAhead  integrity the road takes over a stretch, on the line this build drives
 *   boostFloor         integrity kept in hand: reserve + expected wear ahead
 *   spendGainBar       least gain worth a second of boost when a budget is spent best gain first
 *   routeBoostCredit   seconds a budget of boost saves on a route's runs, best gain first
 *
 * Isomorphic: no DOM.
 */

import { BOOST_POWER_MULT, MANUAL_BOOST_WEAR_RATE, LOW_INTEGRITY_ACTION_FLOOR } from '../physics.js';
import { LIFT_FACTOR_MAX } from '../sim/constants.js';
import { sustainedSpeed } from '../sim/route-model.js';
import { lapWearProfile, lapWearAhead } from '../route-bake.js';
import { guideCorridor } from './corridor.js';

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

// Reserve (integrity) for one hard knock the road does not predict (a boulder, a bad landing, a
// wall): falls with Lift Armor.
export const BOOST_RESERVE_BASE = 26;
export const BOOST_RESERVE_ARMOR = 12;
// Expected wear ahead = WEAR_LINE_SHARE x the planned line's own ground wear (lapWearProfile)
// + WEAR_PER_KWU per 1000 wu for what the line search cannot see (landings at the speed really
// carried, boulders, contact). Fitted on ai-lab solo races (4 benchmarks x 18 maps x 2 seeds:
// k 0.85, c 1.23); re-measure with the matrix after an AI or physics change.
export const WEAR_LINE_SHARE = 0.85;
export const WEAR_PER_KWU = 1.23;
// Least boost gain worth spending on at all.
export const BOOST_MIN_GAIN = 0.03;
/**
 * Least seconds a point of integrity must buy as boost to be worth spending: the share of time a
 * second of boost saves on that ground (gain / (1 + gain), at held speed: the best case) over the
 * build's boost wear per second. Below it the point is worth more kept, for lines and survival. A
 * light car with no Wear Armor burns integrity several times faster than an armoured rig for the
 * same gain. Measured Phase 6 (48 races, 6 maps x 4 benchmark builds, boost on vs off): a point
 * of boost bought the street car about nothing (slower with boost: it boosts down to its floor
 * and drives the rest of the race in the low-integrity price band), the rally compact 0.009 s,
 * the SUV 0.023 s and the truck 0.065 s; at held speed they could buy at most 0.007-0.008,
 * 0.010-0.015, 0.015-0.024 and 0.016-0.031 on pavement-dirt. Chosen over 0 and 0.009 on the
 * ai-lab solo run (18 maps x 4 builds x 2 seeds): fewest lost finishes (street cars strand without
 * it); the cost is a rally compact about 3 s slower on long paved maps (no pavement boost).
 * Scaled by 1/0.7 with the 70% boost drain so the same ground still has to clear the same gain.
 */
export const BOOST_MIN_EXCHANGE = 0.017;

/** Integrity per second a held boost costs this build (MANUAL_BOOST_WEAR_RATE less Wear Armor, × its cup's help). */
export function boostDrainRate(spec) {
  return Math.max(1, MANUAL_BOOST_WEAR_RATE * (1 - clamp(spec.wearArmor ?? 0, 0, 0.70)) * (spec.boostWearMult ?? 1));
}

/**
 * Seconds one second of boost saves on a surface (and roughness): boosted over unboosted speed the
 * build holds there, less one (route-model with the racer step's BOOST_POWER_MULT). Traction caps
 * it: a street car spinning on rock gains nothing, a lifted truck gains most on dirt and rock.
 */
export function boostGainOn(spec, surface, liftFactor, roughness = 0, isRain = false) {
  const v0 = sustainedSpeed(spec, surface, 0, { liftFactor, roughness, isRain });
  if (!(v0 > 0)) return 0;
  const vB = sustainedSpeed(spec, surface, 0, { liftFactor, roughness, isRain, powerMult: BOOST_POWER_MULT });
  return Math.max(0, vB / v0 - 1);
}

function forwardDelta(from, to) {
  let d = to - from;
  if (d < 0) d += 1;
  return d;
}

/**
 * Wu from main-loop fraction `guideT` to where integrity comes back: the next pit strip ahead
 * (more than `minAhead` wu on) or the finish, whichever is nearer.
 */
export function refillDistance(racer, track, guideT, totalLaps, minAhead = 16) {
  const lapLen = guideCorridor(track, -1).len;
  let dist = clamp(totalLaps - Math.max(0, racer.totalProgress || 0), 0, totalLaps) * lapLen;
  for (const pit of track.pitStrips || []) {
    const dp = forwardDelta(guideT, pit.tStart) * lapLen;
    if (dp > minAhead && dp < dist) dist = dp;
  }
  return dist;
}

/**
 * Integrity the road takes over `dist` wu of the main loop from arc length `s0`, on the line this
 * build drives (lapWearProfile), scaled by the measured share, plus the per-distance allowance for
 * what the line search cannot see. Without a profile (no line gets round) only the allowance.
 */
export function expectedWearAhead(track, spec, s0, dist) {
  if (!(dist > 0)) return 0;
  const profile = track && track.spline && track.spline.length > 1 ? lapWearProfile(track, spec) : null;
  return WEAR_LINE_SHARE * lapWearAhead(profile, s0, dist) + WEAR_PER_KWU * (dist / 1000);
}

/** Seconds a point of integrity buys as boost on ground with this gain, at held speed. */
export function boostExchange(spec, gain) {
  return gain > 0 ? (gain / (1 + gain)) / boostDrainRate(spec) : 0;
}

/** Least gain on which a second of boost is worth this build's integrity (BOOST_MIN_EXCHANGE). */
export function boostGainFloor(spec, minExchange = BOOST_MIN_EXCHANGE) {
  const x = minExchange * boostDrainRate(spec);
  return x >= 1 ? Infinity : Math.max(BOOST_MIN_GAIN, x / (1 - x));
}

/** Integrity this build keeps in hand when boosting, given the wear still ahead of it. */
export function boostFloor(spec, wearAhead, reserveAdd = 0, reserveBase = BOOST_RESERVE_BASE) {
  const lift = clamp(spec.liftFactor ?? 0.5, 0, LIFT_FACTOR_MAX);
  const liftArmor = clamp(spec.liftArmor ?? (lift * 0.78), 0, 0.92);
  // reserveAdd: the driver profile's own reserve (ai/driver-profile.js), points.
  const reserve = reserveBase - BOOST_RESERVE_ARMOR * liftArmor + (reserveAdd || 0);
  return clamp(Math.round(reserve + Math.max(0, wearAhead || 0)), LOW_INTEGRITY_ACTION_FLOOR + 4, 90);
}

/**
 * Least gain worth a second of boost when `budgetSec` seconds of boost are spent best gain first
 * over `byGain` (Map: gain x 100, rounded -> seconds of boostable ground at that gain). Ground the
 * budget only half covers is left out. BOOST_MIN_GAIN when the budget covers it all.
 */
export function spendGainBar(byGain, budgetSec) {
  let left = Math.max(0, budgetSec);
  const keys = [...byGain.keys()].sort((a, b) => b - a);
  for (const k of keys) {
    const t = byGain.get(k);
    if (t <= left) { left -= t; continue; }
    return left >= t * 0.5 ? (k - 0.5) / 100 : (k + 0.5) / 100;
  }
  return BOOST_MIN_GAIN;
}

/**
 * Boost a budget of `budgetSec` seconds buys on a route's runs ([seconds, gain, seconds, gain, ...]),
 * spent best gain first as the live policy does: { sec, saved } (seconds boosted, seconds saved).
 */
export function routeBoostCredit(runs, budgetSec, minGain = BOOST_MIN_GAIN) {
  const order = [];
  for (let i = 0; i + 1 < runs.length; i += 2) if (runs[i] > 0 && runs[i + 1] > minGain) order.push(i);
  order.sort((a, b) => runs[b + 1] - runs[a + 1] || a - b);
  let left = Math.max(0, budgetSec);
  let sec = 0;
  let saved = 0;
  for (const i of order) {
    if (!(left > 0)) break;
    const t = Math.min(runs[i], left);
    left -= t;
    sec += t;
    saved += t * runs[i + 1];
  }
  return { sec, saved };
}


/**
 * Least gain worth a second of boost from main-loop arc length `s0` over `dist` wu with a budget of
 * `budgetSec` seconds of boost, on the line this build drives round the loop (lapWearProfile's
 * gain and tB): its boostable stages bucketed by gain and spent best gain first (spendGainBar).
 * A stretch longer than a lap is one lap scaled. Null without a profile.
 */
export function lapBoostBar(profile, s0, dist, budgetSec) {
  if (!profile || !profile.gain) return null;
  const { len, step, gain, tB } = profile;
  const K = gain.length;
  const walk = Math.min(dist, len);
  if (!(walk >= step)) return BOOST_MIN_GAIN;
  const scale = dist / walk;
  const byGain = new Map();
  const k0 = Math.floor((((s0 % len) + len) % len) / step);
  const n = Math.max(1, Math.round(walk / step));
  for (let i = 0; i < n; i++) {
    const k = (k0 + i) % K;
    if (!(gain[k] > BOOST_MIN_GAIN) || !(tB[k] > 0)) continue;
    const key = Math.round(gain[k] * 100);
    byGain.set(key, (byGain.get(key) || 0) + tB[k] * scale);
  }
  return spendGainBar(byGain, budgetSec);
}


