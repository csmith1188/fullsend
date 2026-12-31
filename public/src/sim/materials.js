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

/**
 * Dirt speed, drag, and wear. A smooth groove stays near packed-dirt speed.
 * Rough mounds fall back to the lift curve and cost speed unless push is high.
 */
export function dirtResistance(liftFactor, roughness, push) {
  const lift = clamp(liftFactor ?? 0.5, 0, LIFT_FACTOR_MAX);
  const liftCurve = Math.pow(lift, 2.3);
  const liftSpeed = 0.58 + 0.60 * liftCurve;
  const smoothSpeed = cvars.dirt.smoothSpeed;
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
import { cvars } from './cvars.js';

/**
 * Per material: c0 = rolling resistance per unit mass at any speed; grip = peak tyre grip as a
 * multiple of g (drive and, from Phase 3, braking). Water is mud plus a depth term.
 */
// abrasion: underbody / tyre wear per distance, on the scale ABRASION_DAMAGE is set for. Geometry damage
// (roughness, kinks, flanks) is separate and identical on every material. abrasionSmooth: the wear on
// a smooth, level groove of a material whose rough ground wears more (abrasionOn blends the two).
// climbGrip: share of drive traction left on a steep climb, where loose ground gives way under the
// driven tyres (climbTraction); 1 when absent.
export const MATERIALS = {
  PAVEMENT: { c0: 8, grip: 1.15, abrasion: 0 },
  START_FINISH: { c0: 8, grip: 1.15, abrasion: 0 },
  PIT_STRIP: { c0: 8, grip: 1.15, abrasion: 0 },
  BOOST: { c0: 8, grip: 1.15, abrasion: 0 },
  DIRT_TRACK: { c0: 10, grip: 0.95, abrasion: 0.02 },
  GRASS: { c0: 11, grip: 0.55, abrasion: 0.08 },
  DIRT: { c0: 14, grip: 0.80, abrasion: 0.60, abrasionSmooth: 0.40, climbGrip: 0.65 },
  // Rain mud is wet ground: dirt's rolling resistance at rest (the extra mud loss is speed-dependent
  // terrain drag, so the mud pace is unchanged) with mud grip. Phase 7: a stopped car is held by grip,
  // tyres and driven axles, not by a static bog term.
  MUD: { c0: 14, grip: 0.45, abrasion: 0.05, climbGrip: 0.45 },
  WATER: { c0: 18, grip: 0.45, abrasion: 0 },
  // Ice is slick to steer, but rolling resistance stays low so speed holds, and grip is
  // high enough that a stopped car can crawl off.
  ICE: { c0: 6, grip: 0.38, abrasion: 0 },
  ROCKS: { c0: 18, grip: 0.70, abrasion: 1.4, climbGrip: 0.60 },
  OFFROAD: { c0: 18, grip: 0.70, abrasion: 1.0, climbGrip: 0.60 },
};

export function materialFor(surface) {
  return MATERIALS[surface] || MATERIALS.OFFROAD;
}

/** Uphill grades (rise/run) between which loose ground loses drive traction, from none to climbGrip. */
export const CLIMB_GRIP_START = 0.20;
export const CLIMB_GRIP_FULL = 0.45;
/** Least drive-traction share a loose climb keeps. */
export const CLIMB_TRACTION_MIN = 0.20;

function liveClimbGrip(material) {
  if (material === MATERIALS.DIRT) return cvars.climb.dirt;
  if (material === MATERIALS.ROCKS) return cvars.climb.rocks;
  if (material === MATERIALS.OFFROAD) return cvars.climb.offroad;
  if (material === MATERIALS.MUD) return cvars.climb.mud;
  return material.climbGrip;
}

/**
 * How far a climb is into the range where loose ground gives way: 0 up to CLIMB_GRIP_START (and at
 * any grade on firm ground), 1 from CLIMB_GRIP_FULL. `driveGrade` is the grade in the direction the
 * wheels drive (+ uphill; pass the negated grade in reverse).
 */
export function looseClimb(material, driveGrade) {
  const grip = liveClimbGrip(material);
  const start = cvars.climb.gripStart;
  const full = Math.max(start + 1e-6, cvars.climb.gripFull);
  if (grip === undefined || !(driveGrade > start)) return 0;
  return Math.min(1, (driveGrade - start) / (full - start));
}

/**
 * Multiplier on drive traction for a climb. Drive only: brakes, parking hold, engine braking and
 * cornering keep the material's full grip. The racer step and the route model both read this.
 */
export function climbTraction(material, driveGrade) {
  const grip = liveClimbGrip(material) ?? 1;
  const raw = 1 - (1 - grip) * looseClimb(material, driveGrade);
  return Math.max(cvars.climb.tractionMin, raw);
}

// Footprint readings between which ground stops being a groove floor and is rough: cross slope (mound
// flanks) and residual roughness (wu, ruts and rocks). The grade along the road is left out on
// purpose: a steady climb is not rough ground.
export const GROOVE_CAMBER_SMOOTH = 0.15;
export const GROOVE_CAMBER_ROUGH = 0.45;
export const GROOVE_RESIDUAL_SMOOTH = 0.05;
export const GROOVE_RESIDUAL_ROUGH = 0.35;

/**
 * Abrasion coefficient of a material under a terrain footprint (sampleFootprint). Only a material
 * with abrasionSmooth depends on the footprint. The racer step and the AI's damage estimates both
 * read this.
 */
function liveAbrasion(material) {
  if (material === MATERIALS.DIRT) return { rough: cvars.abrasion.roughDirt, smooth: cvars.abrasion.smoothDirt };
  if (material === MATERIALS.DIRT_TRACK) return { rough: cvars.abrasion.dirtTrack };
  if (material === MATERIALS.GRASS) return { rough: cvars.abrasion.grass };
  if (material === MATERIALS.MUD) return { rough: cvars.abrasion.mud };
  if (material === MATERIALS.ROCKS) return { rough: cvars.abrasion.rocks };
  if (material === MATERIALS.OFFROAD) return { rough: cvars.abrasion.offroad };
  return { rough: material.abrasion, smooth: material.abrasionSmooth };
}

export function abrasionOn(material, fp) {
  const live = liveAbrasion(material);
  const rough = live.rough;
  const smooth = live.smooth;
  if (smooth === undefined || !fp) return rough;
  const camberSpan = Math.max(1e-6, cvars.groove.camberRough - cvars.groove.camberSmooth);
  const residualSpan = Math.max(1e-6, cvars.groove.residualRough - cvars.groove.residualSmooth);
  const camber = Math.max(0, Math.abs(fp.cross) - cvars.groove.camberSmooth) / camberSpan;
  const residual = Math.max(0, fp.roughness - cvars.groove.residualSmooth) / residualSpan;
  return smooth + (rough - smooth) * Math.min(1, camber + residual);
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
