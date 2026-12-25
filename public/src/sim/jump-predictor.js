// Ballistic flight and swept landing for the physics-return branch.
// Kept from the overhaul as an intentional exception to the c89c504 restore.
// Decoupled from the v5 force model: one gravity, no downforce, no mech travel.
// Isomorphic: no DOM.

export const GRAVITY = 135;
export const CONTACT_DROOP = 1.0;
export const LANDING_SAFE_BASE = 45;
export const LANDING_SAFE_LIFT = 20;
export const LANDING_DAMAGE = 0.012;
export const LANDING_SCRUB = 0.0025;
export const LANDING_SCRUB_MAX = 0.2;
export const SWEEP_STEP = 1.0;
export const NORMAL_PROBE = 1.5;

function contactHeight(track, x, y) {
  return typeof track.getDriveHeightAt === 'function' ? track.getDriveHeightAt(x, y) : track.getHeightAt(x, y);
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

export function contactGravity() {
  return GRAVITY;
}

export function ballisticZ(z, vz, dt) {
  return z + vz * dt - 0.5 * GRAVITY * dt * dt;
}

export function landingSafeSpeed(liftFactor) {
  return Math.max(0, LANDING_SAFE_BASE + LANDING_SAFE_LIFT * clamp(liftFactor ?? 0.5, 0, 1.15));
}

export function landingDamage(impact, liftFactor, impactMitigation = 1) {
  const excess = Math.max(0, impact - landingSafeSpeed(liftFactor));
  return LANDING_DAMAGE * excess * excess * clamp(impactMitigation, 0, 1);
}

export function landingScrub(impact, liftFactor) {
  const excess = Math.max(0, impact - landingSafeSpeed(liftFactor));
  return Math.min(LANDING_SCRUB_MAX, excess * LANDING_SCRUB);
}

export function groundGradient(track, x, y, out = {}) {
  const p = NORMAL_PROBE;
  out.hx = (contactHeight(track, x + p, y) - contactHeight(track, x - p, y)) / (2 * p);
  out.hy = (contactHeight(track, x, y + p) - contactHeight(track, x, y - p)) / (2 * p);
  return out;
}

export function normalImpactSpeed(vx, vy, vz, hx, hy) {
  const inv = 1 / Math.sqrt(1 + hx * hx + hy * hy);
  return Math.max(0, -(vz - vx * hx - vy * hy) * inv);
}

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

export function sweepTouchdown(track, x0, y0, z0, x1, y1, z1) {
  const dist = Math.hypot(x1 - x0, y1 - y0);
  const n = Math.max(1, Math.ceil(dist / SWEEP_STEP));
  let lo = 0;
  for (let i = 1; i <= n; i++) {
    const f = i / n;
    const x = x0 + (x1 - x0) * f;
    const y = y0 + (y1 - y0) * f;
    const z = z0 + (z1 - z0) * f;
    if (z <= contactHeight(track, x, y)) {
      let hi = f;
      for (let k = 0; k < 8; k++) {
        const m = (lo + hi) * 0.5;
        const zm = z0 + (z1 - z0) * m;
        if (zm <= contactHeight(track, x0 + (x1 - x0) * m, y0 + (y1 - y0) * m)) hi = m;
        else lo = m;
      }
      return { f: hi, x: x0 + (x1 - x0) * hi, y: y0 + (y1 - y0) * hi, z: z0 + (z1 - z0) * hi };
    }
    lo = f;
  }
  return null;
}

export function airDragScale(speed) {
  if (speed <= 1e-9) return 1;
  return Math.max(0, 1 - 0.08 * (speed / 192.1875) * (speed / 192.1875) * (1 / 60));
}

export function launchVz(speed, lipGrade) {
  return speed * lipGrade;
}

export function predictFlight({ z0, vz0, vh0, groundAt, dt = 1 / 60, maxT = 6 }) {
  let z = z0;
  let vz = vz0;
  let vh = vh0;
  let d = 0;
  let t = 0;
  while (t < maxT) {
    vh *= airDragScale(vh);
    const nz = ballisticZ(z, vz, dt);
    const nvz = vz - GRAVITY * dt;
    const nd = d + vh * dt;
    const gEnd = groundAt(nd);
    if (nz <= gEnd) {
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

export function minLaunchSpeedToClear({ lipZ, lipGrade = 0, clearDist, clearZ, margin = 1, lo = 20, hi = 420 }) {
  const reaches = (v) => {
    const f = predictFlight({
      z0: lipZ,
      vz0: launchVz(v, Math.max(0, lipGrade)),
      vh0: v,
      groundAt: () => clearZ + margin,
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

let landingObserver = null;

export function setLandingObserver(fn) {
  landingObserver = typeof fn === 'function' ? fn : null;
}

export function notifyLanding(racer, info) {
  if (landingObserver) landingObserver(racer, info);
}
