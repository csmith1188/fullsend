// Driver profiles: how a bot of each chassis class weighs wear, risk, boost, grooves, drifting and
// other cars (isomorphic rule module, in the compat hash).
//
// A class profile (CLASS_PROFILES, keyed by routeArchetypeFor(spec): street car, rally compact,
// SUV, truck) scaled per bot by a small seeded individuality (PROFILE_SPREAD). The values only
// scale the AI's own prices and appetites; nothing here touches physics, grip, speed or damage.
// The individuality is drawn from its own hash of the seed and slot, never from ai.rngState, so
// adding or changing a profile field does not shift any other random draw.

import { routeArchetypeFor } from '../route-bake.js';

/** Largest individual deviation from the class value (fraction): 0.06 = ±6%. */
export const PROFILE_SPREAD = 0.06;

/**
 * Per class:
 *   wear     × the integrity price (WEAR_SEC_PER_POINT): higher = saves the car
 *   risk     × route danger tolerance (routeRiskTolerance)
 *   reserve  + boost integrity floor (points)
 *   groove   × the packed-dirt route tie-break (ROUTE_GROOVE_TIE_SEC)
 *   drift    × drift-boost willingness
 *   passGap  × the room it leaves other cars in the line planner
 *   ram      appetite for contact with a rival (0 = never)
 *   escape   how readily it boosts away from a rammer closing behind (0 = never)
 *   yield    how much it moves off the line of a faster car closing behind (0 = never)
 */
export const CLASS_PROFILES = Object.freeze({
  street: Object.freeze({ wear: 1.15, risk: 0.9, reserve: 4, groove: 1.3, drift: 0.9, passGap: 1.1, ram: 0, escape: 1.0, yield: 0.2 }),
  rally: Object.freeze({ wear: 1.0, risk: 1.0, reserve: 0, groove: 1.0, drift: 1.15, passGap: 1.25, ram: 0, escape: 0.6, yield: 0.6 }),
  suv: Object.freeze({ wear: 0.9, risk: 1.08, reserve: -2, groove: 0.6, drift: 1.0, passGap: 1.0, ram: 0.55, escape: 0.2, yield: 0.2 }),
  truck: Object.freeze({ wear: 0.8, risk: 1.15, reserve: -4, groove: 0.3, drift: 0.8, passGap: 0.9, ram: 1.0, escape: 0, yield: 0 }),
});

/** Profile fields in their fixed draw order, and the AI state key each is stored under. */
export const PROFILE_FIELDS = Object.freeze([
  ['wear', 'profWear'], ['risk', 'profRisk'], ['reserve', 'profReserve'], ['groove', 'profGroove'],
  ['drift', 'profDrift'], ['passGap', 'profPassGap'], ['ram', 'profRam'], ['escape', 'profEscape'],
  ['yield', 'profYield'],
]);

/** Neutral profile (every multiplier 1, every offset and appetite 0): what a missing profile reads as. */
export const NEUTRAL_PROFILE = Object.freeze({ profWear: 1, profRisk: 1, profReserve: 0, profGroove: 1, profDrift: 1, profPassGap: 1, profRam: 0, profEscape: 0, profYield: 0 });

/** Seed key for a bot: the race seed and its slot, or the slot alone when there is no seed. */
export function profileSeedKey(seed, slotIndex) {
  const slot = (Math.imul((slotIndex | 0) + 1, 0x9e3779b1) >>> 0);
  return seed == null ? slot : ((seed >>> 0) ^ Math.imul(slot ^ 0x5bd1e995, 0x27d4eb2f)) >>> 0;
}

function mix32(state) {
  let t = (state + 0x6d2b79f5) >>> 0;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return (t ^ (t >>> 14)) >>> 0;
}

/**
 * The profile of a bot driving `spec`: its class values, each scaled by (1 ± PROFILE_SPREAD) from
 * `seedKey` (profileSeedKey). An offset (reserve) moves by the same share of 4 points. A class
 * value of 0 stays 0. Returns the AI state keys (profWear, ...).
 */
export function makeDriverProfile(spec, seedKey = 0) {
  const base = CLASS_PROFILES[routeArchetypeFor(spec)] || CLASS_PROFILES.suv;
  const out = {};
  let state = seedKey >>> 0;
  for (const [field, key] of PROFILE_FIELDS) {
    state = mix32(state);
    const u = (state / 4294967296) * 2 - 1;
    const v = base[field];
    if (field === 'reserve') out[key] = v + u * PROFILE_SPREAD * 4;
    else out[key] = v === 0 ? 0 : v * (1 + u * PROFILE_SPREAD);
  }
  return out;
}

/** Writes the profile onto `ai` (initAIProfile, or the first AI tick when the spec came later). */
export function applyDriverProfile(ai, spec, seedKey) {
  Object.assign(ai, makeDriverProfile(spec, seedKey));
  ai.profileSeed = seedKey >>> 0;
  return ai;
}

/** A profile value with the neutral fallback for an AI object made before profiles existed. */
export function prof(ai, key) {
  const v = ai ? ai[key] : undefined;
  return Number.isFinite(v) ? v : NEUTRAL_PROFILE[key];
}
