// Physics-return constants. The v5 force-model table is gone; this file now only
// carries the revision stamp used by the compat hash.
// Isomorphic: no DOM.

/** Bump by hand when a behaviour change would otherwise be invisible to the hash. */
export const PHYSICS_REVISION = 'return.5';

export const FIRST_GEAR_RATIO = 1.85;
export const REVERSE_GEAR_RATIO = 2.35;
export const TORQUE_FLAT_SCALE = 0.40;
export const GRAVITY = 135;
export const FRONT_SERVICE_BRAKE_SCALE = 0.5;

export const BASE_GEAR_RATIOS = [
  { gear: 1, maxSpeedFrac: 0.28, torqueMult: 1.85 },
  { gear: 2, maxSpeedFrac: 0.50, torqueMult: 1.48 },
  { gear: 3, maxSpeedFrac: 0.75, torqueMult: 1.15 },
  { gear: 4, maxSpeedFrac: 1.02, torqueMult: 0.90 },
  { gear: 5, maxSpeedFrac: 1.38, torqueMult: 0.65 },
];
