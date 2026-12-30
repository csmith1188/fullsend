// Race pressure (isomorphic rule module, in the compat hash).
//
// How hard a bot is racing the cars around it, from time gaps to every rival (bots and humans
// alike, isRival): lap progress (totalProgress, which follows branches back onto the lap) times
// the lap's length, over the bot's own speed. A rival ahead within PRESSURE_WINDOW_SEC is chase
// pressure, one behind is defend pressure, each 1 at no gap and 0 at the window's edge, smoothed
// over PRESSURE_SMOOTH_SEC so a car swapping in and out of the window does not flip the bot's
// mind every tick. Chase pressure is for closing a gap: it fades out inside PRESSURE_CONTACT_SEC
// (alongside, where contact can take the integrity it would spend; the traffic reserve applies
// there) and with the bot's own integrity (PRESSURE_INTEGRITY_LO..HI: a damaged car does not push).
//
// What it changes (× PRESSURE_STRENGTH; 0 turns it off):
//   chasing   spends integrity earlier: a lower boost floor, a cheaper wear price, and a little
//             more route danger accepted (all within the bot's class; no speed or grip help)
//   defending keeps a little more integrity in hand. A leader never yields or slows for pressure.
//
// Off in the default context (Cedar Valley traffic). Replaces the old player-only pacing: there is
// no trim for being ahead of the player and no extra spend for being behind the player alone.

import { isRival } from './behavior-context.js';

/** Overall strength (conservative by default; 0 turns pressure off). */
export const PRESSURE_STRENGTH = 0.5;
/** Seconds of gap over which a rival still counts. */
export const PRESSURE_WINDOW_SEC = 3;
/** Least speed (wu/s) a gap is converted to seconds at (a slow or stopped car is not "far"). */
export const PRESSURE_REF_SPEED = 60;
export const PRESSURE_SMOOTH_SEC = 1.5;
/** Gap (s) inside which chase pressure fades to nothing (contact range). */
export const PRESSURE_CONTACT_SEC = 0.5;
/** Integrity under which a bot feels no chase pressure, and from which it feels all of it. */
export const PRESSURE_INTEGRITY_LO = 30;
export const PRESSURE_INTEGRITY_HI = 80;
/** At full chase pressure (before strength): boost floor points given up, wear price share off, risk share on. */
export const PRESSURE_CHASE_RESERVE = 10;
export const PRESSURE_CHASE_WEAR = 0.25;
export const PRESSURE_CHASE_RISK = 0.2;
/** At full defend pressure (before strength): boost floor points kept. */
export const PRESSURE_DEFEND_RESERVE = 4;

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/** Unsmoothed { chase, defend } (0..1) for `racer` against the field. */
export function rawPressure(racer, allRacers, lapLen) {
  let chase = 0;
  let defend = 0;
  if (!racer || !racer.startedRace || racer.finished || !Array.isArray(allRacers)) return { chase, defend };
  const v = Math.max(PRESSURE_REF_SPEED, racer.speed || 0);
  const myP = racer.totalProgress;
  if (!Number.isFinite(myP)) return { chase, defend };
  for (const other of allRacers) {
    if (!isRival(racer, other) || !Number.isFinite(other.totalProgress)) continue;
    const gapSec = ((other.totalProgress - myP) * lapLen) / v;
    if (gapSec >= 0) chase = Math.max(chase, (1 - gapSec / PRESSURE_WINDOW_SEC) * Math.min(1, gapSec / PRESSURE_CONTACT_SEC));
    else defend = Math.max(defend, 1 + gapSec / PRESSURE_WINDOW_SEC);
  }
  const integrity = Number.isFinite(racer.integrity) ? racer.integrity : 100;
  chase *= clamp((integrity - PRESSURE_INTEGRITY_LO) / (PRESSURE_INTEGRITY_HI - PRESSURE_INTEGRITY_LO), 0, 1);
  return { chase: clamp(chase, 0, 1), defend: clamp(defend, 0, 1) };
}

/** Smooth the bot's pressure toward the field's this tick (ai.pressChase / ai.pressDefend). */
export function updatePressure(ai, racer, allRacers, lapLen, dt, rules) {
  const on = rules && rules.pressure && PRESSURE_STRENGTH > 0;
  const raw = on ? rawPressure(racer, allRacers, lapLen) : { chase: 0, defend: 0 };
  const k = clamp(dt / PRESSURE_SMOOTH_SEC, 0, 1);
  ai.pressChase = (ai.pressChase || 0) + (raw.chase - (ai.pressChase || 0)) * k;
  ai.pressDefend = (ai.pressDefend || 0) + (raw.defend - (ai.pressDefend || 0)) * k;
}

/** Boost floor points to add (negative when chasing). */
export function pressureReserve(ai) {
  if (!ai) return 0;
  return PRESSURE_STRENGTH * (PRESSURE_DEFEND_RESERVE * (ai.pressDefend || 0) - PRESSURE_CHASE_RESERVE * (ai.pressChase || 0));
}

/** × the wear price. */
export function pressureWear(ai) {
  return ai ? 1 - PRESSURE_STRENGTH * PRESSURE_CHASE_WEAR * (ai.pressChase || 0) : 1;
}

/** × route risk tolerance. */
export function pressureRisk(ai) {
  return ai ? 1 + PRESSURE_STRENGTH * PRESSURE_CHASE_RISK * (ai.pressChase || 0) : 1;
}
