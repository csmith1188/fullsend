// The one world tick. Every place that advances racers (races, practice, the open
// world, the online server, replays, the AI extrapolator, the Balance Simulator and
// the physics lab) calls stepWorld, so they all run the same order:
//   racer physics (in grid order) -> racer collisions -> boulders -> tick-boundary snap.
// Isomorphic: no window, document or Node APIs.

import {
  stepRacerPhysics,
  resolveRacerCollisions,
  resolveBoulderCollisions,
  stepBoulders,
} from '../physics.js';

export const WORLD_DT = 1 / 60;

function q6(v) {
  if (!Number.isFinite(v)) return 0;
  const r = Math.round(v * 1e6) / 1e6;
  return Object.is(r, -0) ? 0 : r;
}

/**
 * Snap one racer's continuous state to 1e-6 at a tick boundary, identically on
 * every engine, so 1-ULP differences in Math.sin/cos/exp never compound.
 */
export function quantizeRacerState(r) {
  r.x = q6(r.x);
  r.y = q6(r.y);
  r.z = q6(r.z);
  r.vx = q6(r.vx);
  r.vy = q6(r.vy);
  r.vz = q6(r.vz);
  r.heading = q6(r.heading);
  r.speed = q6(r.speed);
  r.integrity = q6(r.integrity);
  r.totalProgress = q6(r.totalProgress);
  r.rpm = q6(r.rpm);
  r.airTime = q6(r.airTime);
  if (r.finishTime != null && Number.isFinite(r.finishTime)) r.finishTime = q6(r.finishTime);
  if (r.bestLapTime != null && Number.isFinite(r.bestLapTime)) r.bestLapTime = q6(r.bestLapTime);
}

export function quantizeBoulderState(b) {
  b.x = q6(b.x);
  b.y = q6(b.y);
  b.z = q6(b.z);
  b.vx = q6(b.vx || 0);
  b.vy = q6(b.vy || 0);
}

export function quantizeWorld(racers, boulders) {
  if (Array.isArray(racers)) for (let i = 0; i < racers.length; i++) quantizeRacerState(racers[i]);
  if (Array.isArray(boulders)) for (let i = 0; i < boulders.length; i++) quantizeBoulderState(boulders[i]);
}

/**
 * Advance a world by one fixed tick.
 *
 * world:   { racers, track, boulders, raceTime, totalLaps }. raceTime is the time the
 *          caller has already advanced to for this tick; stepWorld never changes it.
 * inputFor(racer, index): the input for this tick, or null to leave that racer
 *          untouched this tick (still collidable).
 * options:
 *   dt               fixed step (default 1/60)
 *   particles        cosmetic particle sink (may be null)
 *   collisionEvents  array to receive racer-racer contact events, or null
 *   countLaps        false in Practice
 *   collide          racer-racer contact (false for ghost runs)
 *   rules            per-racer rule overrides passed to stepRacerPhysics
 *   quantize         snap state at the tick boundary (default true)
 */
export function stepWorld(world, inputFor, {
  dt = WORLD_DT,
  particles = null,
  collisionEvents = null,
  countLaps = true,
  collide = true,
  rules = null,
  quantize = true,
} = {}) {
  const { racers, track, boulders } = world;
  const raceTime = world.raceTime || 0;
  const totalLaps = world.totalLaps;
  for (let i = 0; i < racers.length; i++) {
    const r = racers[i];
    const input = inputFor(r, i);
    if (input == null) continue;
    stepRacerPhysics(r, input, track, dt, raceTime, particles, totalLaps, countLaps, rules);
  }
  if (collide && racers.length > 1) resolveRacerCollisions(racers, particles, collisionEvents);
  if (Array.isArray(boulders) && boulders.length > 0) {
    resolveBoulderCollisions(racers, boulders, particles);
    stepBoulders(boulders, track, dt, particles);
  }
  if (quantize) quantizeWorld(racers, boulders);
  return collisionEvents;
}
