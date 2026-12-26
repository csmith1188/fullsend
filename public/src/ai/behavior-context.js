// Behaviour contexts: what a bot is doing, and so which of its competitive behaviours are allowed
// (isomorphic rule module, in the compat hash).
//
//   race     a race session: full racing (ramming, defending, escaping, pacing against the player)
//   default  Cedar Valley world traffic (racer.worldTraffic): drives the road and avoids other cars,
//            never competes. Outside town it stays lane-locked under the world speed cap (race-sim.js).
//
// A scripted context (NPC script commands: follow a road, go to a spot, cruise, yield, hold) is the
// planned extension; it is deferred until a game feature needs it. It would be resolved here, from
// a script on the racer, and allow the same set as default.
//
// The context is read from flags already on the racer, so no caller of computeAIInput passes one.

export const BEHAVIOR_CONTEXTS = Object.freeze({ RACE: 'race', DEFAULT: 'default' });

const RACE_RULES = Object.freeze({ context: 'race', ram: true, defend: true, escape: true, pacing: true });
const DEFAULT_RULES = Object.freeze({ context: 'default', ram: false, defend: false, escape: false, pacing: false });

/** The behaviour rules for this racer right now. */
export function resolveBehaviorContext(racer) {
  return racer && racer.worldTraffic ? DEFAULT_RULES : RACE_RULES;
}

/** Whether `other` is a rival this racer may compete with (ram, defend against): race cars only. */
export function isRival(racer, other) {
  if (!other || other === racer || (other.id != null && other.id === racer.id)) return false;
  if (other.worldTraffic || other.exploded || other.finished || !other.startedRace) return false;
  return true;
}
