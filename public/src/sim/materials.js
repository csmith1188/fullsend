// Surface material helpers.
// Isomorphic: shared by browser, server and tools. No DOM access.

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Water speed multiplier proportional to how deep the car is submerged (0 = dry/mud, 1 = fully under).
 */
export function computeWaterSpeedScale(submersionRatio) {
  const sub = clamp(submersionRatio || 0, 0, 1);
  return 1.0 - sub * 0.72;
}

/**
 * Slope variance that separates a smooth dirt groove from rippled mound flanks.
 * Steady climbs count less than cross-slope and sudden pitch changes.
 */
export function terrainRoughness(absLatSlope, pitchAngle, pitchChange) {
  return clamp(
    (absLatSlope || 0) * 1.15 +
      (pitchChange || 0) * 2.4 +
      Math.max(0, (pitchAngle || 0) - 0.08) * 0.55,
    0,
    1.6
  );
}

/** Low-lift vehicles bottom out on berms and hard landings. High lift soaks the hit. */
export function lowLiftVulnerability(liftFactor) {
  return 1.35 - clamp(liftFactor ?? 0.5, 0, LIFT_FACTOR_MAX) * 0.75;
}

/** Off-road camber pull. Light, low-lift cars slot into the groove; heavy lifted rigs do not. */
export function offroadCamberScale(liftFactor, weightFactor) {
  const lift = clamp(liftFactor ?? 0.5, 0, LIFT_FACTOR_MAX);
  const weight = clamp(weightFactor ?? 1, 0.65, 1.85);
  return clamp((1.15 - lift) / weight, 0.35, 1.40);
}

/**
 * Dirt speed, drag, and wear. A smooth groove stays near packed-dirt speed.
 * Rough mounds fall back to the lift curve and cost speed unless push is high.
 */
export function dirtResistance(liftFactor, roughness, push) {
  const lift = clamp(liftFactor ?? 0.5, 0, LIFT_FACTOR_MAX);
  const liftCurve = Math.pow(lift, 2.3);
  const liftSpeed = 0.58 + 0.60 * liftCurve;
  const smoothSpeed = 0.94;
  // The trough has some width. Only real mound roughness falls back to the lift curve.
  const roughBlend = clamp(((roughness || 0) - 0.16) / 0.85, 0, 1);
  let speedMult = smoothSpeed + (liftSpeed - smoothSpeed) * roughBlend;
  const resistScale = clamp(Math.max(0, (roughness || 0) - 0.12) / Math.max(0.45, push || 0.45), 0, 1.15);
  speedMult *= 1 - resistScale * 0.24;
  speedMult = clamp(speedMult, 0.42, 0.96);
  return {
    speedMult,
    dragMult: 1 + resistScale * 0.75,
    wearPitch: 0.05 + Math.max(0, (roughness || 0) - 0.12) * 1.9,
  };
}

// ---------------------------------------------------------------------------
// Physics v5 materials.
// ---------------------------------------------------------------------------

import { NEUTRAL_POWER, RATED_REF_SPEED, K_AERO, LIFT_FACTOR_MAX } from './constants.js';

/**
 * Per material: c0 = rolling resistance per unit mass at any speed; grip = peak tyre grip as a
 * multiple of g (drive and, from Phase 3, braking). Water is mud plus a depth term.
 */
// abrasion: underbody / tyre wear per distance (Phase 4), 1.0 = rocks. Geometry damage (roughness,
// kinks, flanks) is separate and identical on every material.
export const MATERIALS = {
  PAVEMENT: { c0: 8, grip: 1.15, abrasion: 0 },
  START_FINISH: { c0: 8, grip: 1.15, abrasion: 0 },
  PIT_STRIP: { c0: 8, grip: 1.15, abrasion: 0 },
  BOOST: { c0: 8, grip: 1.15, abrasion: 0 },
  DIRT_TRACK: { c0: 10, grip: 0.95, abrasion: 0.02 },
  GRASS: { c0: 11, grip: 0.55, abrasion: 0 },
  DIRT: { c0: 14, grip: 0.80, abrasion: 0.03 },
  // Rain mud is wet ground: dirt's rolling resistance at rest (the extra mud loss is speed-dependent
  // terrain drag, so the mud pace is unchanged) with mud grip. Phase 7: a stopped car is held by grip,
  // tyres and driven axles, not by a static bog term.
  MUD: { c0: 14, grip: 0.45, abrasion: 0 },
  WATER: { c0: 18, grip: 0.45, abrasion: 0 },
  ROCKS: { c0: 18, grip: 0.70, abrasion: 1.0 },
  OFFROAD: { c0: 18, grip: 0.70, abrasion: 0.7 },
};

export function materialFor(surface) {
  return MATERIALS[surface] || MATERIALS.OFFROAD;
}

/**
 * Terrain drag coefficient (force per unit mass per (wu/s)^2): bump and soft-ground losses that
 * grow with the square of speed. Chosen so a neutral car's equilibrium on the surface is the
 * legacy surface pace `speedMult` (dirt lift curves, water depth, mound roughness), now reached
 * through resistance instead of a speed cap. Zero at a standstill, so launches and crawls feel
 * the material through c0 and grip. Phase 4 replaces the lift curve with clearance.
 */
export function terrainDragCoeff(speedMult, c0) {
  const s = Math.max(0.05, speedMult);
  const v = s * RATED_REF_SPEED;
  const needed = NEUTRAL_POWER / v - c0 - K_AERO * v * v;
  return Math.max(0, needed) / (v * v);
}
