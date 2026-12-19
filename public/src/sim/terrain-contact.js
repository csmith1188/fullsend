// Terrain contact (physics v5, Phase 4). Isomorphic: no DOM.
//
// One footprint sampler feeds the force model (grade, cross slope), the damage model (roughness,
// kinks, flanks) and the AI. Geometry and material are separate: the sampler sees only heights;
// the surface material adds rolling resistance, grip and abrasion elsewhere.
//
// Nine samples over the wheelbase x track (3 rows of 3). Everything derived from them has a
// deadband of at least one height level, so 8-bit heightmap quantization is never felt as bumps.
import { GRAVITY, LEDGE_BASE_SLOPE } from './constants.js';
import { heightEncodingOf, maxHeightOf, HEIGHT_ENCODINGS } from '../height-codec.js';

export const FOOTPRINT_HALF_LENGTH = 4.75;
export const FOOTPRINT_HALF_WIDTH = 2.5;
// Ground steeper than this between neighbouring samples is a ledge, wall or drop, not something a
// wheel follows: flank contact, flight and landing handle it, so roughness, scrape and compression
// skip it (otherwise one cliff would count as every kind of damage at once).
export const FOLLOW_SLOPE = LEDGE_BASE_SLOPE;
export const AXLE_PROBE = 3.0;             // half-span of the per-axle curvature probe (wu)

// Suspension and clearance, from the Lift stat (0..1). World units / g.
export const ROUGH_ABSORB_BASE = 0.35;     // residual amplitude the suspension soaks at Lift 0
export const ROUGH_ABSORB_LIFT = 0.9;      // + per unit Lift
export const ROUGH_DAMAGE = 9;             // integrity/s per wu of excess amplitude at 100 wu/s
export const BOTTOM_CAP_BASE = 2.5;        // compression the suspension takes at Lift 0 (x g)
export const BOTTOM_CAP_LIFT = 3.5;        // + per unit Lift
export const BOTTOM_DAMAGE = 10;           // integrity/s per g of excess compression
export const CLEARANCE_BASE = 0.3;         // belly clearance at Lift 0 (wu)
export const CLEARANCE_LIFT = 0.5;         // + per unit Lift
export const SCRAPE_DAMAGE = 12;           // integrity/s per wu of belly contact at 100 wu/s
export const ABRASION_DAMAGE = 2.8;        // integrity/s at 100 wu/s for abrasion 1.0 (rocks)
export const FLANK_PROBE = 3.5;            // how far ahead (along travel) a flank is looked for
export const FLANK_SAFE_SPEED = 32;        // speed into a flank that costs nothing
export const FLANK_DAMAGE = 12;            // integrity at 100 wu/s into a flank (speed squared)
export const FLANK_DAMAGE_CAP = 28;

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

/** One height level of this track's heightmap, in world units. */
export function heightQuantum(track) {
  if (!track) return 0;
  if (track._heightQuantum !== undefined) return track._heightQuantum;
  const def = track.mapDef || null;
  const levels = heightEncodingOf(def) === HEIGHT_ENCODINGS.RG16 ? 65535 : 255;
  const q = track.heightValues ? maxHeightOf(def) / levels : 0;
  Object.defineProperty(track, '_heightQuantum', { value: q, enumerable: false, writable: true });
  return q;
}

const deadband = (v, d) => (v > d ? v - d : v < -d ? v + d : 0);

/**
 * Sample the ground under a vehicle at (x, y) facing (fx, fy), right vector (rx, ry).
 * Returns:
 *   grade      dh/ds along the heading over the wheelbase (positive uphill)
 *   cross      dh/dt across the track (positive: right side higher)
 *   kink       grade change across the wheelbase, deadbanded (positive: concave dip / ramp foot,
 *              negative: convex crest / ramp top). Sets the belly hump over a crest.
 *   roughness  RMS residual of the samples about their plane, deadbanded (wu)
 *   centerH    filtered height under the centre
 *   ledge      the footprint spans ground steeper than FOLLOW_SLOPE (kink and roughness are 0)
 */
export function sampleFootprint(track, x, y, fx, fy, rx, ry, out = {}) {
  const L = FOOTPRINT_HALF_LENGTH;
  const W = FOOTPRINT_HALF_WIDTH;
  const q = heightQuantum(track);
  const h = out._h || (out._h = new Float64Array(9));
  let k = 0;
  for (let i = -1; i <= 1; i++) {
    for (let j = -1; j <= 1; j++) {
      h[k++] = track.getHeightAt(x + fx * L * i + rx * W * j, y + fy * L * i + ry * W * j);
    }
  }
  const rowR = (h[0] + h[1] + h[2]) / 3; // rear
  const rowC = (h[3] + h[4] + h[5]) / 3;
  const rowF = (h[6] + h[7] + h[8]) / 3; // front
  const colL = (h[0] + h[3] + h[6]) / 3;
  const colR = (h[2] + h[5] + h[8]) / 3;
  const mean = (rowR + rowC + rowF) / 3;
  const grade = (rowF - rowR) / (2 * L);
  const cross = (colR - colL) / (2 * W);
  const kinkRaw = (rowF - 2 * rowC + rowR) / L;
  let ledge = false;
  for (let j = 0; j < 3 && !ledge; j++) {
    if (Math.abs(h[6 + j] - h[3 + j]) > FOLLOW_SLOPE * L || Math.abs(h[3 + j] - h[j]) > FOLLOW_SLOPE * L) ledge = true;
  }
  for (let i = 0; i < 3 && !ledge; i++) {
    if (Math.abs(h[3 * i + 2] - h[3 * i + 1]) > FOLLOW_SLOPE * W || Math.abs(h[3 * i + 1] - h[3 * i]) > FOLLOW_SLOPE * W) ledge = true;
  }
  let ss = 0;
  k = 0;
  for (let i = -1; i <= 1; i++) {
    for (let j = -1; j <= 1; j++) {
      const r = h[k++] - (mean + grade * L * i + cross * W * j);
      ss += r * r;
    }
  }
  out.grade = grade;
  out.cross = cross;
  out.ledge = ledge;
  out.kink = ledge ? 0 : deadband(kinkRaw, (2 * q) / L);
  out.roughness = ledge ? 0 : Math.max(0, Math.sqrt(ss / 9) - q);
  out.centerH = rowC;
  out.quantum = q;
  return out;
}

/**
 * Suspension compression (wu/s^2): speed^2 times the concave curvature under the worse axle,
 * measured as a second difference over +-AXLE_PROBE on the centreline. Smooth terrain gives
 * v^2 * curvature; an abrupt edge peaks at v^2 * dGrade / AXLE_PROBE while it passes under the axle
 * (about seven times a 40 wu fillet's), and is sampled several times on the way, so the result does
 * not depend on the tick phase. Deadbanded by one height level. Stateless.
 */
export function axleCompression(track, x, y, fx, fy, speed) {
  const v = Math.abs(speed);
  if (!(v > 1e-6)) return 0;
  const P = AXLE_PROBE;
  const dead = 2 * heightQuantum(track);
  let worst = 0;
  for (const s of [FOOTPRINT_HALF_LENGTH, -FOOTPRINT_HALF_LENGTH]) {
    const ax = x + fx * s;
    const ay = y + fy * s;
    const hA = track.getHeightAt(ax + fx * P, ay + fy * P);
    const h0 = track.getHeightAt(ax, ay);
    const hB = track.getHeightAt(ax - fx * P, ay - fy * P);
    if (Math.abs(hA - h0) > FOLLOW_SLOPE * P || Math.abs(h0 - hB) > FOLLOW_SLOPE * P) continue;
    const k = deadband(hA - 2 * h0 + hB, dead);
    if (k > worst) worst = k;
  }
  return (v * v * worst) / (P * P);
}

/** Residual amplitude the suspension absorbs, by Lift. */
export function roughAbsorb(lift) {
  return ROUGH_ABSORB_BASE + clamp(lift ?? 0.5, 0, 1) * ROUGH_ABSORB_LIFT;
}
/** Compression (wu/s^2) the suspension takes before bottoming out, by Lift. */
export function bottomOutCapacity(lift) {
  return GRAVITY * (BOTTOM_CAP_BASE + clamp(lift ?? 0.5, 0, 1) * BOTTOM_CAP_LIFT);
}
/** Belly clearance (wu), by Lift. */
export function bellyClearance(lift) {
  return CLEARANCE_BASE + clamp(lift ?? 0.5, 0, 1) * CLEARANCE_LIFT;
}

/**
 * Geometry damage rates (integrity per second) for a grounded vehicle crossing this footprint at
 * `speed` (wu/s). The same on every material: pavement and dirt twins wear identically.
 *   rough      residual amplitude beyond what the suspension absorbs
 *   bottomOut  axle compression (axleCompression) beyond the suspension capacity (dips, ramp feet, edges)
 *   scrape     belly hump over a crest beyond clearance
 * Slowing reduces every term; Lift reduces every term.
 */
export function geometryDamageRates(fp, speed, lift, compression = 0) {
  const v = Math.abs(speed);
  const s = v / 100;
  const rough = ROUGH_DAMAGE * Math.max(0, fp.roughness - roughAbsorb(lift)) * s * s;
  let bottomOut = 0;
  let scrape = 0;
  if (compression > 0) {
    bottomOut = BOTTOM_DAMAGE * Math.max(0, compression - bottomOutCapacity(lift)) / GRAVITY;
  }
  if (fp.kink < 0) {
    const hump = (-fp.kink * FOOTPRINT_HALF_LENGTH) / 2;
    scrape = SCRAPE_DAMAGE * Math.max(0, hump - bellyClearance(lift)) * s * s;
  }
  return { rough, bottomOut, scrape };
}

/** Material abrasion (integrity per second) at `speed`: distance on a harsh surface. */
export function abrasionRate(abrasion, speed) {
  if (!(abrasion > 0)) return 0;
  const s = Math.abs(speed) / 100;
  return ABRASION_DAMAGE * abrasion * s * Math.sqrt(s);
}

/** Damage for a flank hit at `speedInto` wu/s (before armor): grows with speed squared. */
export function flankDamage(speedInto) {
  if (!(speedInto > FLANK_SAFE_SPEED)) return 0;
  const e = (speedInto * speedInto - FLANK_SAFE_SPEED * FLANK_SAFE_SPEED) / 10000;
  return Math.min(FLANK_DAMAGE_CAP, FLANK_DAMAGE * e);
}

/**
 * Flank contact: ground ahead along the direction of travel (dx, dy) rising more steeply than
 * `climbSlope` from the car's height z. Returns null or { nx, ny } = horizontal unit normal of the
 * flank pointing away from it (downhill), so the caller can remove the velocity going into it.
 */
export function flankContact(track, x, y, z, dx, dy, climbSlope) {
  const q = heightQuantum(track);
  const px = x + dx * FLANK_PROBE;
  const py = y + dy * FLANK_PROBE;
  const step = (track.getHeightAt(px, py) - z - q) / FLANK_PROBE;
  if (!(step > climbSlope)) return null;
  const gx = track.getHeightAt(px + 1.5, py) - track.getHeightAt(px - 1.5, py);
  const gy = track.getHeightAt(px, py + 1.5) - track.getHeightAt(px, py - 1.5);
  const g = Math.hypot(gx, gy);
  if (g < 1e-9) return { nx: -dx, ny: -dy, step };
  return { nx: -gx / g, ny: -gy / g, step };
}
