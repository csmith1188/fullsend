// Spline road grading for the map editor: the math only (no DOM, no imports), so Node tests
// import it directly. brushes.js feeds it the stamp polyline and a height sampler and writes the
// result into the heightmap.
//
// Per spline, five independent operations, applied in this order:
//   1. baseline   straight grade between the spline's end heights (closed loop: start height)
//   2. smoothing  lerp(original centreline height, baseline, strength) when Smooth Road is on
//   3. cut        road = smoothed - cutDepth (optionally tapered in from open ends)
//   4. banking    signed cross slope from curvature x each point's own Bank, when Bank Roads is on
//   5. walls      smoothstep blend from each (banked) road edge back to the original terrain over
//                 the Wall Offset band (wallOffset is measured from the centreline)
// Every height is read from one source snapshot and never from the output.

export const SPLINE_BANK_MAX = 16;        // per-point Bank: outside-edge rise at full curvature (height units)
export const CUT_DEPTH_MAX = 20;          // height units
export const CUT_TAPER_MAX = 160;         // wu of arc
export const PROFILE_STEP = 1;            // wu between centreline profile samples
export const BANK_CURVE_WINDOW = 24;      // wu each side of a point over which its curvature is measured
export const BANK_FULL_RADIUS = 240;      // turn radius (wu) that reaches full bank (generator's 2.4 x dHeading)
export const BANK_MAX_SLOPE = 0.5;        // floor cross slope cap (~27 deg), well under FOLLOW_SLOPE
export const WALL_BAND = 9;               // px of WALL beyond wallOffset when Add walls is on (stamp)

/** Slack at the band's edges, so the grade and the paint stamp put a pixel exactly on one in the same ring. */
export const BAND_EDGE_EPS = 1e-6;

// Mirrors of physics constants (public/src/sim/terrain-contact.js, constants.js). The road-grade
// test asserts they still match.
export const PHYS_FOLLOW_SLOPE = 0.85;
export const PHYS_FACE_SLOPE_MIN = 0.85;  // faceClimbSlope(Lift factor 0.5)
export const PHYS_FACE_SLOPE_MAX = 1.29;  // faceClimbSlope(Lift factor 1.5)
export const PHYS_FLANK_PROBE = 3.5;
export const SURFABLE_SLOPE = 0.6;

export const GRADE_DEFAULTS = Object.freeze({
  smooth: false,
  smoothStrength: 0.5,
  bank: false,
  cutDepth: 0,
  cutTaper: 0,
});

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const smoothstep01 = (t) => {
  const u = clamp(t, 0, 1);
  return u * u * (3 - 2 * u);
};
const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);

/** A control point's Bank, clamped to 0..SPLINE_BANK_MAX (0 when unset). */
export function getPointBank(pt) {
  const b = Number(pt && pt.bank);
  return Number.isFinite(b) && b > 0 ? Math.min(SPLINE_BANK_MAX, b) : 0;
}

/** Normalized grade settings (missing fields take GRADE_DEFAULTS). Never mutates the input. */
export function normalizeGrade(g) {
  const src = g && typeof g === 'object' ? g : {};
  return {
    smooth: Boolean(src.smooth),
    smoothStrength: clamp(num(src.smoothStrength, GRADE_DEFAULTS.smoothStrength), 0, 1),
    bank: Boolean(src.bank),
    cutDepth: clamp(num(src.cutDepth, 0), 0, CUT_DEPTH_MAX),
    cutTaper: clamp(num(src.cutTaper, 0), 0, CUT_TAPER_MAX),
  };
}

/** Compact copy for saving: only fields that differ from the defaults (null when all default). */
export function serializeGrade(g) {
  if (!g || typeof g !== 'object') return null;
  const n = normalizeGrade(g);
  const out = {};
  if (n.smooth) out.smooth = true;
  if (n.smoothStrength !== GRADE_DEFAULTS.smoothStrength) out.smoothStrength = Math.round(n.smoothStrength * 100) / 100;
  if (n.bank) out.bank = true;
  if (n.cutDepth > 0) out.cutDepth = Math.round(n.cutDepth * 10) / 10;
  if (n.cutTaper > 0) out.cutTaper = Math.round(n.cutTaper);
  return Object.keys(out).length ? out : null;
}

/** Arc length along a polyline: cumulative chord lengths (closed adds the wrap segment). */
export function polylineArc(pts, closed) {
  const n = pts.length;
  const arc = new Float64Array(n + 1);
  for (let i = 1; i < n; i++) arc[i] = arc[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  arc[n] = closed && n > 1 ? arc[n - 1] + Math.hypot(pts[0].x - pts[n - 1].x, pts[0].y - pts[n - 1].y) : arc[n - 1];
  return { arc, length: closed ? arc[n] : arc[n - 1] };
}

// Index j with arc[j] <= s < arc[j+1] (binary search).
function arcIndex(arc, count, s) {
  let lo = 0;
  let hi = count - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (arc[mid] <= s) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** Point on the polyline at arc s (closed wraps). */
export function pointAtArc(pts, arcInfo, closed, s) {
  const n = pts.length;
  const { arc, length } = arcInfo;
  let ss = s;
  if (closed) ss = ((ss % length) + length) % length;
  else ss = clamp(ss, 0, length);
  const segCount = closed ? n : n - 1;
  const j = Math.min(arcIndex(arc, segCount + 1, ss), segCount - 1);
  const a = pts[j];
  const b = pts[(j + 1) % n];
  const segLen = arc[j + 1] - arc[j];
  const f = segLen > 1e-9 ? clamp((ss - arc[j]) / segLen, 0, 1) : 0;
  const tx = segLen > 1e-9 ? (b.x - a.x) / segLen : (a.tx ?? 1);
  const ty = segLen > 1e-9 ? (b.y - a.y) / segLen : (a.ty ?? 0);
  return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, tx, ty, nx: -ty, ny: tx, seg: j, frac: f };
}

// Unwrapped heading per polyline sample (from the sample tangents).
function unwrappedHeadings(pts) {
  const n = pts.length;
  const out = new Float64Array(n);
  let prev = 0;
  for (let i = 0; i < n; i++) {
    const p = pts[i];
    let h = Math.atan2(p.ty ?? 0, p.tx ?? 1);
    if (i > 0) {
      while (h - prev > Math.PI) h -= Math.PI * 2;
      while (h - prev < -Math.PI) h += Math.PI * 2;
    }
    out[i] = h;
    prev = h;
  }
  return out;
}

/**
 * Curvature factor in [-1, 1] at each control point: heading change over +-BANK_CURVE_WINDOW of
 * arc around the point, times BANK_FULL_RADIUS. Positive = heading increasing (a right-hand turn
 * in the editor's y-down map space). `ctrlIndex[i]` = polyline sample index of control point i.
 */
export function controlCurvature(pts, arcInfo, closed, ctrlIndex) {
  const n = pts.length;
  const { arc, length } = arcInfo;
  const theta = unwrappedHeadings(pts);
  // Total turning over the loop (closed): heading at sample i + n = theta[i] + turn.
  let turn = 0;
  if (closed && n > 1) {
    let d = theta[0] - theta[n - 1];
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    turn = theta[n - 1] + d - theta[0];
  }
  const thetaAt = (s) => {
    let ss = s;
    let lap = 0;
    if (closed) {
      lap = Math.floor(ss / length);
      ss -= lap * length;
    } else {
      ss = clamp(ss, 0, length);
    }
    const count = closed ? n + 1 : n;
    const j = Math.min(arcIndex(arc, count, ss), count - 2);
    const segLen = arc[j + 1] - arc[j];
    const f = segLen > 1e-9 ? clamp((ss - arc[j]) / segLen, 0, 1) : 0;
    const a = theta[j];
    const b = j + 1 < n ? theta[j + 1] : theta[0] + turn;
    return a + (b - a) * f + lap * turn;
  };
  const out = new Float64Array(ctrlIndex.length);
  for (let i = 0; i < ctrlIndex.length; i++) {
    const s = arc[Math.min(ctrlIndex[i], n - 1)];
    const s0 = closed ? s - BANK_CURVE_WINDOW : Math.max(0, s - BANK_CURVE_WINDOW);
    const s1 = closed ? s + BANK_CURVE_WINDOW : Math.min(length, s + BANK_CURVE_WINDOW);
    const span = s1 - s0;
    const kappa = span > 1e-6 ? (thetaAt(s1) - thetaAt(s0)) / span : 0;
    out[i] = clamp(kappa * BANK_FULL_RADIUS, -1, 1);
  }
  return out;
}

/**
 * Signed cross slope sigma at each control point (height change per wu along +normal, where the
 * normal is (-ty, tx): the driver's right). The outside of the turn rises. Zero for every point
 * when Bank Roads is off.
 */
export function controlBankSlopes(controlPoints, curvature, halfWidths, bankOn) {
  const n = controlPoints.length;
  const sigma = new Float64Array(n);
  const clamped = [];
  if (!bankOn) return { sigma, clamped };
  for (let i = 0; i < n; i++) {
    const hw = Math.max(1, halfWidths[i]);
    // Right turn (curvature > 0): outside = left = -normal side higher, so sigma < 0.
    let s = (-curvature[i] * getPointBank(controlPoints[i])) / hw;
    if (Math.abs(s) > BANK_MAX_SLOPE) {
      clamped.push(i);
      s = Math.sign(s) * BANK_MAX_SLOPE;
    }
    sigma[i] = s;
  }
  return { sigma, clamped };
}

/**
 * Per control point: arc position, curvature factor, bank slope sigma and the clamped indices.
 * Height-independent (the editor's point label and overlay ticks use it without grading).
 */
export function computeControlBanks({ pts, closed, samplesPerSegment, controlPoints, bankOn, arcInfo = null }) {
  const info = arcInfo || polylineArc(pts, closed);
  const nCtrl = controlPoints.length;
  const ctrlIndex = new Int32Array(nCtrl);
  for (let i = 0; i < nCtrl; i++) ctrlIndex[i] = Math.min(pts.length - 1, i * samplesPerSegment);
  const ctrlArc = new Float64Array(nCtrl);
  const ctrlHalfW = new Float64Array(nCtrl);
  for (let i = 0; i < nCtrl; i++) {
    ctrlArc[i] = info.arc[ctrlIndex[i]];
    ctrlHalfW[i] = pts[ctrlIndex[i]].halfWidth;
  }
  const curvature = controlCurvature(pts, info, closed, ctrlIndex);
  const { sigma, clamped } = controlBankSlopes(controlPoints, curvature, ctrlHalfW, bankOn);
  return { ctrlIndex, ctrlArc, ctrlHalfW, curvature, sigma, clamped };
}

/**
 * Build the centreline profile for one spline.
 *   pts            stamp polyline (buildTrackSpline / buildBranchSpline output)
 *   closed         main loop (true) or branch (false)
 *   samplesPerSegment  polyline samples per control segment (control i = sample i * sps)
 *   controlPoints  the spline's raw control points (per-point `bank`)
 *   grade          spline grade settings (normalized here)
 *   sampleHeight   (x, y) => original terrain height (reads the source snapshot only)
 *   override       optional { smooth, cutDepth } forced for this stamp (Re-level only)
 */
export function buildGradeProfile({ pts, closed, samplesPerSegment, controlPoints, grade, sampleHeight, override = null }) {
  const g = normalizeGrade(grade);
  if (override) {
    if (override.smooth === false) g.smooth = false;
    if (Number.isFinite(override.cutDepth)) g.cutDepth = override.cutDepth;
  }
  const arcInfo = polylineArc(pts, closed);
  const L = Math.max(1e-6, arcInfo.length);
  const K = Math.max(1, Math.ceil(L / PROFILE_STEP));
  const ds = L / K;
  const count = K + 1; // closed: sample K == sample 0
  const h0 = new Float64Array(count);
  for (let k = 0; k < count; k++) {
    if (closed && k === K) {
      h0[k] = h0[0];
      continue;
    }
    const p = pointAtArc(pts, arcInfo, closed, k * ds);
    h0[k] = sampleHeight(p.x, p.y);
  }

  const startH = h0[0];
  const endH = closed ? h0[0] : h0[K];
  const kS = g.smooth ? g.smoothStrength : 0;
  const road = new Float64Array(count);
  const base = new Float64Array(count);
  for (let k = 0; k < count; k++) {
    const s = k * ds;
    const b = closed ? startH : startH + (endH - startH) * (s / L);
    base[k] = b;
    const smoothed = h0[k] + (b - h0[k]) * kS;
    let taper = 1;
    if (!closed && g.cutTaper > 0) taper = smoothstep01(Math.min(s, L - s) / g.cutTaper);
    road[k] = smoothed - g.cutDepth * taper;
  }

  // Control points on the polyline, their curvature and bank slopes.
  const nCtrl = controlPoints.length;
  const { ctrlArc, curvature, sigma: ctrlSigma, clamped } = computeControlBanks({
    pts, closed, samplesPerSegment, controlPoints, bankOn: g.bank, arcInfo,
  });

  // Bank slope per profile sample: smoothstep between neighbouring control points (by arc).
  const sigma = new Float64Array(count);
  if (g.bank && nCtrl > 0) {
    for (let k = 0; k < count; k++) sigma[k] = interpControl(ctrlArc, ctrlSigma, closed, L, k * ds);
  }

  return {
    closed,
    length: L,
    count,
    ds,
    grade: g,
    h0,
    base,
    road,
    sigma,
    ctrlArc,
    ctrlCurvature: curvature,
    ctrlSigma,
    clampedPoints: clamped,
    arcInfo,
  };
}

// Smoothstep-eased interpolation of per-control values by arc (closed wraps; open holds ends).
function interpControl(ctrlArc, values, closed, L, s) {
  const n = ctrlArc.length;
  if (n === 1) return values[0];
  if (!closed) {
    if (s <= ctrlArc[0]) return values[0];
    if (s >= ctrlArc[n - 1]) return values[n - 1];
  }
  let i = n - 1;
  for (let j = 0; j < n - 1; j++) {
    if (s >= ctrlArc[j] && s < ctrlArc[j + 1]) {
      i = j;
      break;
    }
  }
  let a = ctrlArc[i];
  let b = i + 1 < n ? ctrlArc[i + 1] : ctrlArc[0] + L;
  let ss = s;
  if (closed && i === n - 1 && ss < a) ss += L; // wrap segment, s before point 0's arc
  const span = b - a;
  const t = span > 1e-9 ? (ss - a) / span : 0;
  const vb = i + 1 < n ? values[i + 1] : values[0];
  return values[i] + (vb - values[i]) * smoothstep01(t);
}

/** Linear sample of a profile array at arc s. */
export function profileAt(profile, arr, s) {
  const { count, ds, closed, length } = profile;
  let ss = s;
  if (closed) ss = ((ss % length) + length) % length;
  const f = clamp(ss / ds, 0, count - 1);
  const k = Math.min(Math.floor(f), count - 2);
  if (k < 0) return arr[0];
  const t = f - k;
  return arr[k] + (arr[k + 1] - arr[k]) * t;
}

export const REGION = Object.freeze({ NONE: 0, FLOOR: 1, BLEND: 2, BAND: 3 });

/**
 * Graded height for one pixel.
 *   s, d, side   arc position of the nearest centreline point, distance to it, side (+1 = +normal)
 *   hw, wo       half width and wall offset there (wallOffset measured from the centreline)
 *   srcH         terrain height the shoulder blends out to at this pixel
 *   groundH      bare ground under this pixel (srcH, without any wall already standing there)
 *   addWalls     raise the WALL band beyond wo
 *   wallHeight   rise of the WALL band above groundH, whatever the road or other walls do
 * Returns { region, h } (h undefined for REGION.NONE).
 */
export function gradedHeight(profile, s, d, side, hw, wo, srcH, groundH, addWalls, wallHeight, out = {}) {
  const road = profileAt(profile, profile.road, s);
  const sigma = profileAt(profile, profile.sigma, s);
  if (d <= hw) {
    out.region = REGION.FLOOR;
    out.h = road + side * d * sigma;
    return out;
  }
  const edge = road + side * hw * sigma;
  const span = wo - hw;
  if (d <= wo + BAND_EDGE_EPS) {
    if (span <= 0.5) {
      out.region = REGION.NONE;
      out.h = undefined;
      return out;
    }
    const f = smoothstep01((d - hw) / span);
    out.region = REGION.BLEND;
    out.h = edge + (srcH - edge) * f;
    return out;
  }
  if (addWalls && d <= wo + WALL_BAND + BAND_EDGE_EPS) {
    out.region = REGION.BAND;
    out.h = groundH + wallHeight;
    return out;
  }
  out.region = REGION.NONE;
  out.h = undefined;
  return out;
}

/** Class of a wall by its peak slope (rise per wu over the physics flank probe). */
export function classifyWallSlope(slope) {
  const s = Math.abs(slope);
  if (s < SURFABLE_SLOPE) return { key: 'surf', label: 'surfable groove' };
  if (s < PHYS_FOLLOW_SLOPE) return { key: 'steep', label: 'steep, followable' };
  if (s < PHYS_FACE_SLOPE_MAX) return { key: 'face-low', label: 'face for low lift' };
  return { key: 'face-all', label: 'face for all builds' };
}

/**
 * Peak wall slope on each side of the road, measured in a graded height field with the physics'
 * own probe length. `heightAt(x, y)` reads the graded result. Samples every `every` wu of arc.
 * Returns { left, right, leftMax, rightMax }: left/right = 90th percentile over the samples of
 * each sample's peak |rise| / PHYS_FLANK_PROBE (so one junction does not label the whole road),
 * *Max = the single worst sample. left = -normal side (the driver's left).
 */
export function measureWallSlopes(profile, pts, heightAt, widthsAt, every = 12) {
  const { length, closed, arcInfo } = profile;
  const probe = PHYS_FLANK_PROBE;
  const peaks = { left: [], right: [] };
  for (let s = 0; s <= length; s += every) {
    const p = pointAtArc(pts, arcInfo, closed, s);
    const { hw, wo } = widthsAt(p);
    for (const side of [-1, 1]) {
      let peak = 0;
      // Up to the Wall Offset only: the raised WALL ring beyond it is a barrier, not the gap wall.
      for (let t = hw - 1; t + probe <= wo - 0.5; t += 1) {
        const a = heightAt(p.x + p.nx * side * t, p.y + p.ny * side * t);
        const b = heightAt(p.x + p.nx * side * (t + probe), p.y + p.ny * side * (t + probe));
        const slope = Math.abs(b - a) / probe;
        if (slope > peak) peak = slope;
      }
      (side < 0 ? peaks.left : peaks.right).push(peak);
    }
  }
  const p90 = (arr) => {
    if (!arr.length) return 0;
    const sorted = arr.slice().sort((a, b) => a - b);
    return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.9))];
  };
  return {
    left: p90(peaks.left),
    right: p90(peaks.right),
    leftMax: peaks.left.length ? Math.max(...peaks.left) : 0,
    rightMax: peaks.right.length ? Math.max(...peaks.right) : 0,
  };
}

/** Bilinear sample of a Float32 height field (clamped to the edges). */
export function bilinear(field, w, h, x, y) {
  const fx = clamp(x, 0, w - 1);
  const fy = clamp(y, 0, h - 1);
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const x1 = Math.min(w - 1, x0 + 1);
  const y1 = Math.min(h - 1, y0 + 1);
  const tx = fx - x0;
  const ty = fy - y0;
  const a = field[y0 * w + x0];
  const b = field[y0 * w + x1];
  const c = field[y1 * w + x0];
  const d = field[y1 * w + x1];
  return (a + (b - a) * tx) * (1 - ty) + (c + (d - c) * tx) * ty;
}
