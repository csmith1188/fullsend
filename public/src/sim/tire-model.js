// Tyre model: friction ellipse and static hold.
// Isomorphic: shared by browser, server and tools. No DOM access.
//
// The arcade slip recovery (exponential decay of lateral speed by grip) stays in physics.js; this
// module only limits it by how much of the tyre the longitudinal forces are using, and limits drive
// traction by how much the cornering is using.

import { GRAVITY, ELLIPSE_LATERAL_K, LATERAL_TRACTION_FLOOR, YAW_RAMP_SPEED } from './constants.js';

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Share of peak grip used by a longitudinal force (0..1). */
export function longitudinalUsage(force, mass, peakGrip) {
  const cap = peakGrip * GRAVITY * Math.max(0.2, mass);
  return cap > 0 ? clamp(Math.abs(force) / cap, 0, 1) : 1;
}

/** Lateral grip left when the longitudinal forces use `usage` of the tyre. */
export function lateralGripScale(usage) {
  return Math.sqrt(1 - ELLIPSE_LATERAL_K * clamp(usage, 0, 1) ** 2);
}

/** Drive traction left while cornering with this lateral acceleration. */
export function lateralTractionScale(lateralAccel, peakGrip) {
  const cap = peakGrip * GRAVITY;
  const u = cap > 0 ? clamp(Math.abs(lateralAccel) / cap, 0, 1) : 1;
  return Math.max(LATERAL_TRACTION_FLOOR, Math.sqrt(1 - u * u));
}

/** Yaw authority from steering: zero at a standstill, rising linearly to 1 at YAW_RAMP_SPEED. */
export function yawSpeedRamp(speed) {
  return clamp(Math.abs(speed) / YAW_RAMP_SPEED, 0, 1);
}

/** A car at rest stays put sideways when the cross-slope pull is within its grip. */
export function holdsLaterally(fwdSpeed, latSpeed, lateralAccel, peakGrip) {
  return Math.abs(fwdSpeed) < 0.5 && Math.abs(latSpeed) < 2 && Math.abs(lateralAccel) <= peakGrip * GRAVITY;
}
