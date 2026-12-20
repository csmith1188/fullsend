// Contact, flight and landing (physics v5, Phase 5). Isomorphic: no DOM.
//
// One set of rules for leaving the ground, flying and touching down, shared by the racer step
// (physics.js), jump detection (track.js), the AI route planner (ai.js) and the tools.
//
//  - Grounded, the body follows the ground. The suspension can push it up at most
//    CONTACT_UP_ACCEL; it cannot pull it down. When the ground falls away faster than gravity
//    the body flies its own ballistic arc; past CONTACT_DROOP of suspension droop the wheels are
//    off the ground and the car is airborne with the velocity it already had. Nothing depends on
//    the surface, on speed thresholds or on caps.
//  - Airborne: one gravity, light aero on the horizontal speed. No drive, brakes, boost or steering.
//  - Touchdown is swept along the tick's path, so a fast car cannot pass through a thin ridge.
//    The velocity into the ground (along its normal) is removed; its size is the impact speed.
//  - Landing damage = LANDING_DAMAGE * (impact - safe)^2. The suspension (Lift) raises the safe
//    speed; Impact Armor scales the damage only, never the path.
import { GRAVITY, LIFT_FACTOR_MAX, RATED_REF_SPEED, MASS_MIN, MASS_MAX } from './constants.js';
import { aeroForce, stepLongitudinal } from './driveline.js';
import { mechOf } from './mech-profile.js';

export const CONTACT_DROOP = 1.0;               // wu of droop before the wheels leave the ground
export const CONTACT_UP_ACCEL = 3 * GRAVITY;    // most upward acceleration the suspension gives the body
export const CONTACT_SMOOTH_PER_LEVEL = 20;     // wu of ground-speed filtering per height level (8-bit maps)
// Safe impact speeds: plan seed 30 / 50 cost 57 of 90 existing-map AI races (crest hops are routine
// on 8-bit maps); 45 / 65 keeps 68 finishing and a 40 wu drop still costs ~42-44 unarmoured.
export const LANDING_SAFE_BASE = 45;            // wu/s of normal impact absorbed at Lift 0
export const LANDING_SAFE_LIFT = 20;            // extra at Lift 1 (long travel)
export const LANDING_DAMAGE = 0.012;            // integrity per (wu/s)^2 beyond the safe speed
export const LANDING_SCRUB = 0.0025;            // horizontal speed fraction lost per wu/s beyond safe
export const LANDING_SCRUB_MAX = 0.2;
export const SWEEP_STEP = 1.0;                  // wu between touchdown samples along a tick's path
export const NORMAL_PROBE = 1.5;                // half-span of the landing-normal gradient probe (wu)

// Tool-only landing observer (not simulation state): the physics lab records every touchdown.
let landingObserver = null;
export function setLandingObserver(fn) {
  landingObserver = typeof fn === 'function' ? fn : null;
}
export function notifyLanding(racer, info) {
  if (landingObserver) landingObserver(racer, info);
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Downward acceleration on a grounded or drooping body at `speed`: gravity plus the build's
 * downforce (spoilers, skirts), which grows with the square of speed and is shared by the mass.
 * A car with downforce follows a crest that would float a car without it. In flight only gravity
 * acts. The racer step and every crest planner read this one formula.
 */
export function contactGravity(spec, speed) {
  return GRAVITY + GRAVITY * mechOf(spec, 'downforce') * (speed / RATED_REF_SPEED) ** 2 /
    clamp(spec?.mass ?? 1, MASS_MIN, MASS_MAX);
}

/** Exact constant-gravity step (no integration error in the arc). */
export function ballisticZ(z, vz, dt) {
  return z + vz * dt - 0.5 * GRAVITY * dt * dt;
}

/**
 * Safe normal impact speed for a Lift factor (0..1). `travel` (wu/s, part mech profile) is extra
 * suspension travel: long-travel bypass shocks and arms raise it, stiff sway bars lower it.
 */
export function landingSafeSpeed(liftFactor, travel = 0) {
  return Math.max(0, LANDING_SAFE_BASE + LANDING_SAFE_LIFT * clamp(liftFactor ?? 0.5, 0, LIFT_FACTOR_MAX) + (travel || 0));
}

/** Integrity lost for a normal impact speed. impactMitigation is 1 - Impact Armor. */
export function landingDamage(impact, liftFactor, impactMitigation = 1, travel = 0) {
  const excess = Math.max(0, impact - landingSafeSpeed(liftFactor, travel));
  return LANDING_DAMAGE * excess * excess * clamp(impactMitigation, 0, 1);
}

/** Fraction of horizontal speed the suspension and tyres scrub on a hard landing (armour-free). */
export function landingScrub(impact, liftFactor, travel = 0) {
  const excess = Math.max(0, impact - landingSafeSpeed(liftFactor, travel));
  return Math.min(LANDING_SCRUB_MAX, excess * LANDING_SCRUB);
}

/** Ground gradient (dh/dx, dh/dy) at a point by central differences. */
export function groundGradient(track, x, y, out = {}) {
  const p = NORMAL_PROBE;
  out.hx = (track.getHeightAt(x + p, y) - track.getHeightAt(x - p, y)) / (2 * p);
  out.hy = (track.getHeightAt(x, y + p) - track.getHeightAt(x, y - p)) / (2 * p);
  return out;
}

/**
 * Speed into a surface with gradient (hx, hy): max(0, -v . n), n = (-hx, -hy, 1) / |.|.
 * Moving down a slope as steep as the fall cancels the impact; landing on an upslope adds to it.
 */
export function normalImpactSpeed(vx, vy, vz, hx, hy) {
  const inv = 1 / Math.sqrt(1 + hx * hx + hy * hy);
  return Math.max(0, -(vz - vx * hx - vy * hy) * inv);
}

/**
 * Remove the into-surface component of (vx, vy, vz) for gradient (hx, hy), in place on `v`.
 * Returns the impact speed (the removed component). Leaving velocity is untouched.
 */
export function removeNormalVelocity(v, hx, hy) {
  const inv = 1 / Math.sqrt(1 + hx * hx + hy * hy);
  const nx = -hx * inv;
  const ny = -hy * inv;
  const nz = inv;
  const vn = v.vx * nx + v.vy * ny + v.vz * nz;
  if (vn >= 0) return 0;
  v.vx -= vn * nx;
  v.vy -= vn * ny;
  v.vz -= vn * nz;
  return -vn;
}

/**
 * First point along a straight path where the body meets the ground, or null.
 * The body moves linearly from (x0, y0, z0) to (x1, y1, z1) within the tick (the arc's curvature
 * inside one tick is far below a height level). Samples every SWEEP_STEP wu, then bisects.
 */
export function sweepTouchdown(track, x0, y0, z0, x1, y1, z1) {
  const dist = Math.hypot(x1 - x0, y1 - y0);
  const n = Math.max(1, Math.ceil(dist / SWEEP_STEP));
  let lo = 0;
  for (let i = 1; i <= n; i++) {
    const f = i / n;
    const x = x0 + (x1 - x0) * f;
    const y = y0 + (y1 - y0) * f;
    const z = z0 + (z1 - z0) * f;
    if (z <= track.getHeightAt(x, y)) {
      let hi = f;
      for (let k = 0; k < 8; k++) {
        const m = (lo + hi) * 0.5;
        const zm = z0 + (z1 - z0) * m;
        if (zm <= track.getHeightAt(x0 + (x1 - x0) * m, y0 + (y1 - y0) * m)) hi = m;
        else lo = m;
      }
      return { f: hi, x: x0 + (x1 - x0) * hi, y: y0 + (y1 - y0) * hi, z: z0 + (z1 - z0) * hi };
    }
    lo = f;
  }
  return null;
}

/** One airborne horizontal step: aero on the speed magnitude, direction unchanged. Returns the scale. */
export function airDragScale(speed, cda, mass, dt) {
  if (speed <= 1e-9) return 1;
  return stepLongitudinal(speed, 0, aeroForce(cda ?? 1, speed), mass, dt) / speed;
}

/**
 * Predict a flight with the racer step's own rules, along one direction.
 *   groundAt(d) -> ground height d wu past the launch point.
 * Starts airborne at height z0 above the datum with vertical speed vz0 and horizontal speed vh0.
 * With `contactAccel` (contactGravity at the launch speed) it starts on the ground instead: the
 * body drops on its drooping suspension under that acceleration, as the racer step does, and only
 * flies (gravity alone) once it is more than CONTACT_DROOP above the ground. If the ground catches
 * it first the car never left: `released` is false and the impact is 0.
 * Returns { released, t, distance, landZ, impactVz, impact (normal, uses landing slope), landSlope }.
 */
export function predictFlight({ z0, vz0, vh0, groundAt, cda = 1, mass = 1, dt = 1 / 60, maxT = 6, contactAccel = null }) {
  let z = z0;
  let vz = vz0;
  let vh = vh0;
  let d = 0;
  let t = 0;
  if (contactAccel != null) {
    let released = false;
    while (t < maxT) {
      const nz = z + vz * dt - 0.5 * contactAccel * dt * dt;
      const nd = d + vh * dt;
      const g = groundAt(nd);
      t += dt;
      if (nz <= g) {
        return { released: false, t, distance: nd, landZ: g, impactVz: 0, impact: 0, landSlope: 0, vh };
      }
      z = nz;
      vz -= contactAccel * dt;
      d = nd;
      if (z - g > CONTACT_DROOP) { released = true; break; }
    }
    if (!released) return { released: false, t, distance: d, landZ: z, impactVz: 0, impact: 0, landSlope: 0, vh };
  }
  while (t < maxT) {
    // Same order as the racer step: aero first, then the move.
    vh *= airDragScale(vh, cda, mass, dt);
    const nz = ballisticZ(z, vz, dt);
    const nvz = vz - GRAVITY * dt;
    const nd = d + vh * dt;
    const gEnd = groundAt(nd);
    if (nz <= gEnd) {
      // Bisect the crossing within this tick.
      let lo = 0;
      let hi = 1;
      for (let k = 0; k < 12; k++) {
        const m = (lo + hi) * 0.5;
        if (z + (nz - z) * m <= groundAt(d + (nd - d) * m)) hi = m;
        else lo = m;
      }
      const landD = d + (nd - d) * hi;
      const landVz = vz + (nvz - vz) * hi;
      const landSlope = (groundAt(landD + NORMAL_PROBE) - groundAt(landD - NORMAL_PROBE)) / (2 * NORMAL_PROBE);
      return {
        released: true,
        t: t + dt * hi,
        distance: landD,
        landZ: groundAt(landD),
        impactVz: -landVz,
        impact: normalImpactSpeed(vh, 0, landVz, landSlope, 0),
        landSlope,
        vh,
      };
    }
    z = nz;
    vz = nvz;
    d = nd;
    t += dt;
  }
  return { released: true, t, distance: d, landZ: z, impactVz: -vz, impact: Math.max(0, -vz), landSlope: 0, vh };
}

/** Vertical speed at a lip: the body leaves along the ground it was following. */
export function launchVz(speed, lipGrade) {
  return speed * lipGrade;
}

/**
 * Lowest launch speed that carries the racer `clearDist` wu past a lip at height lipZ (grade
 * lipGrade) while staying `margin` above clearZ. Deterministic bisection on predictFlight.
 */
export function minLaunchSpeedToClear({ lipZ, lipGrade = 0, clearDist, clearZ, margin = 1, cda = 1, mass = 1, lo = 20, hi = 420 }) {
  const reaches = (v) => {
    const f = predictFlight({
      z0: lipZ,
      vz0: launchVz(v, Math.max(0, lipGrade)),
      vh0: v,
      groundAt: () => clearZ + margin,
      cda,
      mass,
      maxT: 4,
    });
    return f.distance >= clearDist;
  };
  if (!reaches(hi)) return hi;
  for (let i = 0; i < 16; i++) {
    const v = (lo + hi) * 0.5;
    if (reaches(v)) hi = v;
    else lo = v;
  }
  return hi;
}

/** Normal impact speed for a fall of dropHeight onto ground of grade landSlope at horizontal speed. */
export function dropImpactSpeed(dropHeight, speed, landSlope = 0) {
  const vz = -Math.sqrt(2 * GRAVITY * Math.max(0, dropHeight));
  return normalImpactSpeed(speed, 0, vz, landSlope, 0);
}
