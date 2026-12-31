// Terrain contact (physics v5, Phase 4). Isomorphic: no DOM.
//
// One footprint sampler feeds the force model (grade, cross slope), the damage model (roughness,
// kinks, flanks) and the AI. Geometry and material are separate: the sampler sees only heights;
// the surface material adds rolling resistance, grip and abrasion elsewhere.
//
// Nine samples over the wheelbase x track (3 rows of 3). Everything derived from them has an
// absolute world-unit deadband (and never less than one height level), so subtle paved dips stay
// quiet on both 8-bit custom maps and 16-bit race maps, while real bumps still count.
import { GRAVITY, LEDGE_BASE_SLOPE, LEDGE_LIFT_GAIN, LIFT_FACTOR_MAX } from './constants.js';
import { heightEncodingOf, maxHeightOf, HEIGHT_ENCODINGS } from '../height-codec.js';
import { cvars } from './cvars.js';
import { CONTACT_SMOOTH_PER_LEVEL } from './jump-predictor.js';

/** Ground the car rides on. Ice sits on the water plane; otherwise this is the terrain height. */
export function contactHeight(track, x, y) {
  return typeof track.getDriveHeightAt === 'function' ? track.getDriveHeightAt(x, y) : track.getHeightAt(x, y);
}

export const FOOTPRINT_HALF_LENGTH = 4.75;
export const FOOTPRINT_HALF_WIDTH = 2.5;
// Ground steeper than this between neighbouring samples is a ledge, wall or drop, not something a
// wheel follows: flank contact, flight and landing handle it, so roughness, scrape and compression
// skip it (otherwise one cliff would count as every kind of damage at once).
export const FOLLOW_SLOPE = LEDGE_BASE_SLOPE;
export const SUPPORT_TOLERANCE = 2.0;     // wu of second difference the support averages on 8-bit maps
export const SUPPORT_LEVELS = 12;         // ...capped at this many height levels (16-bit maps: ~0.02 wu)
export const AXLE_PROBE = 3.0;             // half-span of the per-axle curvature probe (wu)

// Suspension and clearance, from the Lift stat (0..1). World units / g. The bases are low and the Lift
// terms steep on purpose: Lift around 0.9-1.0 takes what it always did, Lift 0 has little to spare.
export const ROUGH_ABSORB_BASE = 0.15;     // residual amplitude the suspension soaks at Lift 0
export const ROUGH_ABSORB_LIFT = 1.05;     // + per unit Lift
export const ROUGH_DAMAGE = 9;             // integrity/s per wu of excess amplitude at 100 wu/s
export const BOTTOM_CAP_BASE = 1.5;        // compression the suspension takes at Lift 0 (x g)
export const BOTTOM_CAP_LIFT = 4.5;        // + per unit Lift
export const BOTTOM_DAMAGE = 25;           // integrity/s per g of excess compression
export const CLEARANCE_BASE = 0.15;        // belly clearance at Lift 0 (wu)
export const CLEARANCE_LIFT = 0.65;        // + per unit Lift
export const SCRAPE_DAMAGE = 18;           // integrity/s per wu of belly contact at 100 wu/s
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
 *   supportGrade  grade of the half of the wheelbase still on followable ground when the other
 *              half is over a ledge (a lip, a drop, the foot of a wall); otherwise grade. The
 *              force model uses it, so a lip does not read as a -85% slope under the wheels.
 *   supportH   height the body rests on, at the centre: the centre samples moved toward the
 *              row (column) means by at most a third of the tolerance (2 wu on 8-bit maps). That
 *              bridges single-pixel pits, bumps and terrace steps; a lip, drop or wall edge shifts
 *              it by at most 0.67 wu (8-bit) or ~0.006 wu (16-bit).
 */
export function sampleFootprint(track, x, y, fx, fy, rx, ry, out = {}) {
  const L = FOOTPRINT_HALF_LENGTH;
  const W = FOOTPRINT_HALF_WIDTH;
  const q = heightQuantum(track);
  const h = out._h || (out._h = new Float64Array(9));
  let k = 0;
  for (let i = -1; i <= 1; i++) {
    for (let j = -1; j <= 1; j++) {
      h[k++] = contactHeight(track, x + fx * L * i + rx * W * j, y + fy * L * i + ry * W * j);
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
  let frontLedge = false;
  let rearLedge = false;
  for (let j = 0; j < 3; j++) {
    if (Math.abs(h[6 + j] - h[3 + j]) > FOLLOW_SLOPE * L) frontLedge = true;
    if (Math.abs(h[3 + j] - h[j]) > FOLLOW_SLOPE * L) rearLedge = true;
  }
  let leftLedge = false;
  let rightLedge = false;
  for (let i = 0; i < 3; i++) {
    if (Math.abs(h[3 * i + 1] - h[3 * i]) > FOLLOW_SLOPE * W) leftLedge = true;
    if (Math.abs(h[3 * i + 2] - h[3 * i + 1]) > FOLLOW_SLOPE * W) rightLedge = true;
  }
  let ledge = frontLedge || rearLedge;
  if (leftLedge || rightLedge) ledge = true;
  // Support height: the middle sample moved toward the mean of three in a line (mean - middle =
  // second difference / 3), by at most a third of the tolerance. Ripples and stair steps up to the
  // tolerance are averaged; a real edge shifts the support by at most tol / 3 and the shift is
  // monotonic (no bump). The tolerance is an absolute world-unit value, so 16-bit maps still
  // bridge subtle paved dips the same way 8-bit maps did.
  out.supportH = supportOf(h, supportCap(track, q));
  let ss = 0;
  k = 0;
  for (let i = -1; i <= 1; i++) {
    for (let j = -1; j <= 1; j++) {
      const r = h[k++] - (mean + grade * L * i + cross * W * j);
      ss += r * r;
    }
  }
  out.grade = grade;
  out.supportGrade = frontLedge && !rearLedge ? (rowC - rowR) / L : rearLedge && !frontLedge ? (rowF - rowC) / L : grade;
  out.cross = cross;
  out.ledge = ledge;
  out.kink = ledge ? 0 : deadband(kinkRaw, Math.max((2 * q) / L, cvars.terrain.kinkDeadband));
  out.roughness = ledge ? 0 : Math.max(0, Math.sqrt(ss / 9) - Math.max(q, cvars.terrain.roughnessDeadband));
  out.centerH = rowC;
  out.quantum = q;
  return out;
}

function supportCap(track, q) {
  // Analytic strips with no heightmap keep the old zero-quantum follow. Real maps use an
  // absolute bridge so 16-bit pavement still ignores subtle dips.
  if (!track || !track.heightValues) return Math.min(SUPPORT_TOLERANCE, SUPPORT_LEVELS * q) / 3;
  return Math.max(cvars.terrain.supportTolerance, Math.min(SUPPORT_TOLERANCE, SUPPORT_LEVELS * q)) / 3;
}

/** Contact slack above the ground before the body counts as flying. */
export function contactFollowSlack(track) {
  const q = heightQuantum(track);
  if (!track || !track.heightValues) return q;
  return Math.max(q, cvars.terrain.contactFollow);
}

/** Ground-speed filter length while the body is carried by the ground. */
export function contactSmoothLength(track) {
  const q = heightQuantum(track);
  const fromLevels = CONTACT_SMOOTH_PER_LEVEL * q;
  if (!track || !track.heightValues) return Math.min(FOOTPRINT_HALF_LENGTH, fromLevels);
  return Math.min(FOOTPRINT_HALF_LENGTH, Math.max(fromLevels, cvars.terrain.contactSmooth));
}
function pick3(a, b, c, cap) {
  const m = (a - 2 * b + c) / 3;
  return b + (m > cap ? cap : m < -cap ? -cap : m);
}
// Support height from nine footprint samples (rear row first; see sampleFootprint).
function supportOf(h, cap) {
  return pick3(pick3(h[0], h[1], h[2], cap), pick3(h[3], h[4], h[5], cap), pick3(h[6], h[7], h[8], cap), cap);
}

const SUPPORT_SCRATCH = new Float64Array(9);
/** Support height (what the body rests on) for a footprint centred at (x, y) facing (fx, fy). */
export function supportHeightAt(track, x, y, fx, fy) {
  const L = FOOTPRINT_HALF_LENGTH;
  const W = FOOTPRINT_HALF_WIDTH;
  const rx = -fy;
  const ry = fx;
  const h = SUPPORT_SCRATCH;
  let k = 0;
  for (let i = -1; i <= 1; i++) {
    for (let j = -1; j <= 1; j++) {
      h[k++] = contactHeight(track, x + fx * L * i + rx * W * j, y + fy * L * i + ry * W * j);
    }
  }
  return supportOf(h, supportCap(track, heightQuantum(track)));
}

/**
 * Suspension compression (wu/s^2): speed^2 times the concave curvature under the worse axle,
 * measured as a second difference over +-AXLE_PROBE on the centreline of the support surface
 * (supportHeightAt: the ground the body rides on). Smooth terrain gives v^2 * curvature; an abrupt
 * edge peaks at v^2 * dGrade / AXLE_PROBE while it passes under the axle (about seven times a 40 wu
 * fillet's), and is sampled several times on the way, so the result does not depend on the tick
 * phase. On 8-bit maps the support bridges pixel noise and ~1 wu terrace steps that look flat in
 * play, so they never bottom the suspension out; on 16-bit maps the support is the raw surface
 * (within ~0.006 wu). Deadbanded by one height level. Stateless.
 */
export function axleCompression(track, x, y, fx, fy, speed) {
  const v = Math.abs(speed);
  if (!(v > 1e-6)) return 0;
  const P = AXLE_PROBE;
  const q = heightQuantum(track);
  const dead = Math.max(2 * q, cvars.terrain.compressionDeadband);
  let worst = 0;
  for (const s of [FOOTPRINT_HALF_LENGTH, -FOOTPRINT_HALF_LENGTH]) {
    const ax = x + fx * s;
    const ay = y + fy * s;
    const hA = supportHeightAt(track, ax + fx * P, ay + fy * P, fx, fy);
    const h0 = supportHeightAt(track, ax, ay, fx, fy);
    const hB = supportHeightAt(track, ax - fx * P, ay - fy * P, fx, fy);
    if (Math.abs(hA - h0) > FOLLOW_SLOPE * P || Math.abs(h0 - hB) > FOLLOW_SLOPE * P) continue;
    const k = deadband(hA - 2 * h0 + hB, dead);
    if (k > worst) worst = k;
  }
  return (v * v * worst) / (P * P);
}

/** Residual amplitude the suspension absorbs, by Lift. */
export function roughAbsorb(lift) {
  return ROUGH_ABSORB_BASE + clamp(lift ?? 0.5, 0, LIFT_FACTOR_MAX) * ROUGH_ABSORB_LIFT;
}
/** Compression (wu/s^2) the suspension takes before bottoming out, by Lift. */
export function bottomOutCapacity(lift) {
  return GRAVITY * (BOTTOM_CAP_BASE + clamp(lift ?? 0.5, 0, LIFT_FACTOR_MAX) * BOTTOM_CAP_LIFT);
}
/** Belly clearance (wu), by Lift. */
export function bellyClearance(lift) {
  return CLEARANCE_BASE + clamp(lift ?? 0.5, 0, LIFT_FACTOR_MAX) * CLEARANCE_LIFT;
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
/**
 * Swept face check for a car on (or drooping just above) the ground moving (x0, y0) -> (x1, y1):
 * the first point where the ground rises more steeply than climbSlope over FLANK_PROBE (the flank
 * probe's own test, applied every FACE_STEP along the path), searched FACE_LEAD beyond the move so
 * the footprint's leading samples, not the centre, meet it. A fast car cannot skip a wall between flank probes. Returns the furthest
 * point it may reach this tick (short of the face by the probe) and the face's outward normal.
 */
export const FACE_STEP = 1.0;
export const FACE_LEAD = FOOTPRINT_HALF_LENGTH + FACE_STEP;
/** Steepest rise (over FLANK_PROBE) a grounded car with this Lift drives up instead of meeting as a face. */
export function faceClimbSlope(liftFactor) {
  return LEDGE_BASE_SLOPE + (liftFactor - 0.5) * LEDGE_LIFT_GAIN;
}
// `step` is FACE_STEP in the racer step; the AI looks along longer paths with a coarser step.
export function sweepFace(track, x0, y0, x1, y1, z, climbSlope, step = FACE_STEP) {
  const dist = Math.hypot(x1 - x0, y1 - y0);
  if (!(dist > 1e-6)) return null;
  const ux = (x1 - x0) / dist;
  const uy = (y1 - y0) / dist;
  const span = dist + FACE_LEAD;
  const n = Math.max(1, Math.ceil(span / step));
  const ds = span / n;
  const q = heightQuantum(track);
  for (let i = 1; i <= n; i++) {
    const s = ds * i;
    const x = x0 + ux * s;
    const y = y0 + uy * s;
    const h = contactHeight(track, x, y);
    // Reference FLANK_PROBE behind along the path (the body itself near the start).
    const back = s - FLANK_PROBE;
    const ref = back <= 0 ? z : contactHeight(track, x0 + ux * back, y0 + uy * back);
    if ((h - ref - q) / FLANK_PROBE > climbSlope) {
      const reach = Math.max(0, Math.min(dist, ds * (i - 1) - FACE_LEAD));
      const gx = contactHeight(track, x + 1.5, y) - contactHeight(track, x - 1.5, y);
      const gy = contactHeight(track, x, y + 1.5) - contactHeight(track, x, y - 1.5);
      const g = Math.hypot(gx, gy);
      return { x: x0 + ux * reach, y: y0 + uy * reach, nx: g > 1e-9 ? -gx / g : -ux, ny: g > 1e-9 ? -gy / g : -uy };
    }
  }
  return null;
}

export function flankContact(track, x, y, z, dx, dy, climbSlope) {
  const q = heightQuantum(track);
  const px = x + dx * FLANK_PROBE;
  const py = y + dy * FLANK_PROBE;
  const step = (contactHeight(track, px, py) - z - q) / FLANK_PROBE;
  if (!(step > climbSlope)) return null;
  const gx = contactHeight(track, px + 1.5, py) - contactHeight(track, px - 1.5, py);
  const gy = contactHeight(track, px, py + 1.5) - contactHeight(track, px, py - 1.5);
  const g = Math.hypot(gx, gy);
  if (g < 1e-9) return { nx: -dx, ny: -dy, step };
  return { nx: -gx / g, ny: -gy / g, step };
}
