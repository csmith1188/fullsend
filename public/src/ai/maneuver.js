// Cornering techniques (isomorphic rule module, in the compat hash).
//
// The line planner decides where the car goes; its speed envelope assumes the corner is taken on
// grip. This module decides how the corners on that line are driven, before the car turns in: on
// grip, lifting to turn in (FWD), braking into the turn, with a handbrake slide, or with a slide
// under boost, each at a few entry speeds. Every candidate is driven to the same gate on the
// planned line in the transient model (sim/transient-model.js, the racer step's own terms), by the
// very control law the car then uses (maneuverControls), and is scored by
//
//   time to the gate + time still owed there (speed short of the fastest candidate, distance and
//   angle off the line) + integrity spent x its price + a small risk price for the harder techniques.
//
// A candidate that leaves the road, meets a wall or water, or reaches the gate off the line, not
// pointing along it or too fast for what follows is refused before anything is compared. The bot
// gets no control a player lacks: throttle, brake, steer, handbrake, boost.
//
// Work is bounded by counts (candidates, steps), never by the clock, so every machine decides alike.

import { SURFACE_TYPES } from '../track-data.js';
import { driveSurfaceFor } from '../track.js';
import { estimateBrakingDecel, contactHeight, LOW_INTEGRITY_ACTION_FLOOR } from '../physics.js';
import { yawSpeedRamp } from '../sim/tire-model.js';
import { TRANSIENT_DT, activeDriveOf, groundProfile, transientState, copyTransient, stepTransient } from '../sim/transient-model.js';
import { routeDriveMode } from '../sim/route-model.js';

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const wrapAngle = (a) => {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
};

/**
 * Pursuit look-ahead of the control law: the grip driver's own rule (ai.js PLAN_LOOK_*, PLAN_CHORD_*),
 * so a technique reads the line exactly as grip driving does.
 */
export const MAN_LOOK_BASE = 22;
export const MAN_LOOK_GAIN = 0.26;
export const MAN_LOOK_MAX = 95;
export const MAN_LOOK_TURN_SHARE = 0.5;
export const MAN_LOOK_TURN_FLOOR = 0.3;
export const MAN_CHORD_TOL = 2.5;
export const MAN_CHORD_SHRINKS = 4;
/** A slide is started when the line asks for this × the full-lock grip yaw, and is held down to the lower one. */
export const MAN_SLIDE_ON = 1.1;
export const MAN_SLIDE_OFF = 0.55;
/** Least heading error (rad) and speed (wu/s) for a slide (the racer step's kick needs 59.5). */
export const MAN_SLIDE_ERR = 0.16;
export const MAN_SLIDE_SPEED = 62;
/**
 * The line must really turn: its direction this far past the aim has to differ from the car's travel
 * by this much (rad). A sideways step on a straight (round a rock patch) ends where it began, and
 * sliding for it only loses speed.
 */
export const MAN_TURN_REACH = 40;
export const MAN_TURN_MIN = 0.45;
/** Seconds of rollout at most, and the least distance (wu) worth comparing over. */
export const MAN_MAX_SEC = 3.2;
export const MAN_MIN_GATE = 70;
/** The gate lies this many seconds ahead at the present speed (or at the end of the plan). */
export const MAN_GATE_SEC = 2.2;
/** At the gate: most distance off the line (wu), heading error (rad) and speed over the envelope (share). */
export const MAN_GATE_LAT = 14;
export const MAN_GATE_ERR = 0.45;
export const MAN_GATE_OVER = 1.05;
/** Most a candidate may stray from the line on the way (wu). */
export const MAN_STRAY = 26;
/** Seconds a speed deficit at the gate takes to win back (its cost is the ground lost meanwhile). */
export const MAN_SPEED_TAU = 1.1;
/**
 * The line is held while a technique slides the car on it or carries more speed than grip could take
 * it at, and this long after, for at most MAN_HOLD_MAX at a time: it was checked on that line, and a
 * line that moves under a sliding car asks for a different corner every tick. (A new line the car
 * can drive on grip is still taken: updatePlan.) Further than MAN_HOLD_ERR off it, it replans at once.
 */
export const MAN_HOLD_SEC = 0.15;
export const MAN_HOLD_MAX = 2.2;
export const MAN_HOLD_ERR = 22;
/** Seconds of plan left at which a held line is given up for a fresh one, so the exit is always in view. */
export const MAN_HOLD_LEFT = 1.2;
/** Room kept to a wall, water or the edge of the map on both sides of the car (wu). */
export const MAN_CLEAR = 6;
/** Radius of a car for boulders and other cars, and the extra room kept to a boulder (wu). */
export const MAN_BODY = 4.75;
export const MAN_BOULDER_GAP = 3;
/** Reach of a crest's safe lift-off speed along the line (wu). */
export const MAN_CREST_REACH = 20;
/** Seconds over the best score so far at which a rollout is given up. */
export const MAN_PRUNE = 0.2;

/** Techniques, in the order ties go to the simpler one. */
export const TECHNIQUES = Object.freeze({
  grip: Object.freeze({ order: 0, risk: 0 }),
  lift: Object.freeze({ order: 1, risk: 0.01 }),
  trail: Object.freeze({ order: 2, risk: 0.01 }),
  drift: Object.freeze({ order: 3, risk: 0.03 }),
  driftBoost: Object.freeze({ order: 4, risk: 0.04 }),
});

/**
 * The planned line as the rollout reads it: points from the car on, arc length, the envelope, and
 * the ground at each point. Built once per comparison. `crest` ({ dist, safe }) is the next crest
 * that throws the car into a damaging landing: no technique raises the speed over it past `safe`.
 */
export function maneuverPath(track, spec, racer, plan, loc, crest = null) {
  const x = [racer.x];
  const y = [racer.y];
  const s = [0];
  const v = [0];
  const idx = [-1];
  for (let k = loc.next; k < plan.x.length; k++) {
    const n = x.length - 1;
    const l = Math.hypot(plan.x[k] - x[n], plan.y[k] - y[n]);
    if (l < 4 && k + 1 < plan.x.length) continue;
    x.push(plan.x[k]);
    y.push(plan.y[k]);
    s.push(s[n] + l);
    v.push(plan.v[k]);
    idx.push(k);
  }
  const N = x.length;
  if (N < 3) return null;
  v[0] = v[1];
  const slope = new Array(N);
  let h0 = contactHeight(track, x[0], y[0]);
  for (let k = 1; k < N; k++) {
    const h1 = contactHeight(track, x[k], y[k]);
    slope[k - 1] = clamp((h1 - h0) / Math.max(1, s[k] - s[k - 1]), -0.8, 0.8);
    h0 = h1;
  }
  slope[N - 1] = slope[N - 2];
  const surf = x.map((_, k) => driveSurfaceFor(track, track.getSurfaceAt(x[k], y[k])));
  const lip = crest && crest.safe > 0 ? s.map((d) => (Math.abs(d - crest.dist) < MAN_CREST_REACH ? crest.safe : Infinity)) : null;
  return { x, y, s, v, idx, slope, surf, isRain: Boolean(track.isRain), lip, crest: lip ? crest : null, length: s[N - 1], N };
}

/** Speed the envelope allows at each point with every cap raised by `scale`, braked back again. */
export function scaledEnvelope(path, spec, scale, brakeUse, handlingFactor = 1) {
  const { N, s, v, slope, surf, lip } = path;
  const out = new Array(N);
  // The end of the line keeps its own cap: what follows it is not part of the maneuver.
  out[N - 1] = v[N - 1];
  for (let k = N - 2; k >= 0; k--) {
    const cap = lip ? Math.min(v[k] * scale, Math.max(v[k], lip[k])) : v[k] * scale;
    const vn = out[k + 1];
    const aB = Math.max(10, brakeUse * estimateBrakingDecel(spec, Math.min(vn, 400), { surface: surf[k], slope: slope[k], handlingFactor, isRain: path.isRain }));
    out[k] = Math.min(cap, Math.sqrt(vn * vn + 2 * aB * (s[k + 1] - s[k])));
  }
  return out;
}

/** Index of the segment of `path` nearest (x, y), searching on from `from`; writes { k, u, off } to `out`. */
function projectOn(path, x, y, from, out) {
  let best = Infinity;
  const last = Math.min(path.N - 2, from + 3);
  for (let k = from; k <= last; k++) {
    const ax = path.x[k];
    const ay = path.y[k];
    const dx = path.x[k + 1] - ax;
    const dy = path.y[k + 1] - ay;
    const l2 = dx * dx + dy * dy || 1;
    const u = clamp(((x - ax) * dx + (y - ay) * dy) / l2, 0, k === path.N - 2 ? 4 : 1);
    const ex = x - ax - dx * u;
    const ey = y - ay - dy * u;
    const d2 = ex * ex + ey * ey;
    if (d2 < best) { best = d2; out.k = k; out.u = u; }
  }
  out.off = Math.sqrt(best);
  out.s = path.s[out.k] + (path.s[out.k + 1] - path.s[out.k]) * out.u;
  return out;
}

/** Point `d` wu further along the path than arc length `s0` (straight on past the end). */
function pathPoint(path, k, s1, out) {
  while (k < path.N - 2 && path.s[k + 1] < s1) k++;
  const l = path.s[k + 1] - path.s[k] || 1;
  const f = (s1 - path.s[k]) / l;
  out.x = path.x[k] + (path.x[k + 1] - path.x[k]) * f;
  out.y = path.y[k] + (path.y[k + 1] - path.y[k]) * f;
  return out;
}

const aimOut = { x: 0, y: 0 };
const sagOut = { x: 0, y: 0 };

/** How far the path strays from the arc pure pursuit drives to the aim (planChordSag of ai.js on a path). */
function pathSag(path, at, x, y, look, aim) {
  const cx = aim.x - x;
  const cy = aim.y - y;
  const len = Math.sqrt(cx * cx + cy * cy);
  if (len < 1) return 0;
  const ux = cx / len;
  const uy = cy / len;
  const tx = path.x[at.k + 1] - path.x[at.k];
  const ty = path.y[at.k + 1] - path.y[at.k];
  const tl = Math.sqrt(tx * tx + ty * ty) || 1;
  const kappa = (2 * (tx * uy - ty * ux)) / tl / len;
  let err = 0;
  for (let i = 1; i <= 2; i++) {
    const p = pathPoint(path, at.k, at.s + (look * i) / 3, sagOut);
    const rx = p.x - x;
    const ry = p.y - y;
    const along = clamp(rx * ux + ry * uy, 0, len);
    const d = Math.abs(rx * uy - ry * ux - 0.5 * kappa * along * (len - along));
    if (d > err) err = d;
  }
  return err;
}

/**
 * One tick of driving technique `m` ({ type, sliding }) along `path` under envelope `env`: the one
 * control law, for the rollout and the car. `at` is where the car is on the path (projectOn).
 * Writes { throttle, brake, steer, drift, boost } to `out` and updates m.sliding.
 */
export function maneuverControls(st, path, env, at, g, m, out) {
  const v = st.speed;
  // Full-lock yaw on grip at this speed (the racer step's formula, from the ground profile).
  const c = Math.cos(st.heading);
  const s = Math.sin(st.heading);
  const fwd = st.vx * c + st.vy * s;
  const excess = Math.max(0, clamp(v / 211, 0, 1.3) - 0.18);
  const yawGrip = g.turnBase * yawSpeedRamp(fwd / g.yawRamp) * clamp(1 / (1 + excess * g.penalty * g.penaltyThrottle), 0.28, 1);
  const rTurn = yawGrip > 1e-3 ? v / yawGrip : 0;
  let look = clamp(Math.max(MAN_LOOK_BASE + v * MAN_LOOK_GAIN, MAN_LOOK_TURN_SHARE * rTurn), MAN_LOOK_BASE, MAN_LOOK_MAX);
  const floor = clamp(MAN_LOOK_TURN_FLOOR * rTurn, MAN_LOOK_BASE, look);
  let aim = pathPoint(path, at.k, at.s + look, aimOut);
  for (let n = 0; n < MAN_CHORD_SHRINKS && look > floor; n++) {
    if (pathSag(path, at, st.x, st.y, look, aim) <= MAN_CHORD_TOL) break;
    look = Math.max(floor, look * 0.72);
    aim = pathPoint(path, at.k, at.s + look, aimOut);
  }
  const dx = aim.x - st.x;
  const dy = aim.y - st.y;
  const dist = Math.max(10, Math.sqrt(dx * dx + dy * dy));
  const want = Math.atan2(dy, dx);
  const err = wrapAngle(want - st.heading);
  const kappa = (2 * Math.sin(clamp(err, -Math.PI / 2, Math.PI / 2))) / dist;

  const need = yawGrip > 1e-3 ? (kappa * v) / yawGrip : 0;
  let steer = clamp(err * 2.85, -1, 1);
  if (Math.abs(need) > Math.abs(steer)) steer = clamp(need, -1, 1);

  // Speed: the envelope between the path points around the car.
  const u = clamp(at.u, 0, 1);
  const vA = env[at.k];
  const vB = env[at.k + 1];
  const allowed = Math.sqrt(vA * vA + (vB * vB - vA * vA) * u);
  const over = v - allowed;
  let throttle = 1;
  let brake = 0;
  if (over > 3) {
    throttle = 0;
    brake = clamp(0.8 + over / 25, 0.8, 1);
  } else if (over > -3) {
    throttle = clamp(0.88 - (over + 3) / 12, 0.38, 0.88);
  }

  // The slide: started by a turn grip cannot make, let go once the nose has nearly come round.
  let drift = false;
  let boost = false;
  let eased = false;
  const turning = Math.abs(need);
  let corner = m.sliding !== 0;
  if (!corner && m.type !== 'grip' && turning > 1 && fwd > 0) {
    const p = pathPoint(path, at.k, at.s + look + MAN_TURN_REACH, sagOut);
    const px = p.x;
    const py = p.y;
    const q = pathPoint(path, at.k, at.s + look + MAN_TURN_REACH + 12, sagOut);
    const bend = wrapAngle(Math.atan2(q.y - py, q.x - px) - Math.atan2(st.vy, st.vx));
    corner = bend * err > 0 && Math.abs(bend) > MAN_TURN_MIN;
  }
  if (m.type === 'drift' || m.type === 'driftBoost') {
    if (m.sliding) m.sliding = turning > MAN_SLIDE_OFF && err * m.sliding > 0.04 && v > MAN_SLIDE_SPEED - 6 ? m.sliding : 0;
    else if (corner && turning > MAN_SLIDE_ON && Math.abs(err) > MAN_SLIDE_ERR && v > MAN_SLIDE_SPEED && over < 25) m.sliding = Math.sign(err);
    drift = m.sliding !== 0;
    if (drift) {
      steer = m.sliding;
      // A slide scrubs speed by itself; the service brake would only cut the drive.
      if (over < 12) { brake = 0; throttle = 1; }
      if (m.type === 'driftBoost' && brake <= 0) boost = true;
    }
  } else {
    m.sliding = 0;
    if (corner && turning > 1 && Math.abs(err) > 0.12) {
      eased = m.type === 'lift' || m.type === 'trail';
      if (m.type === 'lift') {
        throttle = 0;
      } else if (m.type === 'trail') {
        // Light front brake into the turn: weight on the nose for a little speed.
        throttle = 0;
        brake = Math.max(brake, 0.35);
      }
    }
  }
  out.throttle = throttle;
  out.brake = brake;
  out.steer = steer;
  out.drift = drift;
  out.boost = boost;
  out.eased = eased;
  out.err = err;
  out.need = need;
  return out;
}

/**
 * Drive a build is in on this ground: Selectable 4WD as the AI shifts it (routeDriveMode), so a
 * technique that crosses onto dirt is judged in 4WD there. Any other drivetrain has one mode.
 * (Shifting is instant, so nothing is gained by doing it early; sliding in rear drive on loose
 * ground turns further but measured no faster over a race.)
 */
export function maneuverDrive(spec, surface, fixed) {
  return spec.drivetrainMode === 'SELECT_4WD' ? routeDriveMode(spec, surface) : fixed;
}

const HARD = new Set([SURFACE_TYPES.WALL, SURFACE_TYPES.OUT_OF_BOUNDS]);

/** Whether a car at (x, y) moving along (tx, ty) has solid, dry ground under it and beside it. */
function clearAt(track, x, y, tx, ty) {
  for (let i = -1; i <= 1; i++) {
    const surf = track.getSurfaceAt(x - ty * MAN_CLEAR * i, y + tx * MAN_CLEAR * i);
    if (HARD.has(surf)) return false;
    if (surf === SURFACE_TYPES.WATER && !track.iceActive) return false;
  }
  return true;
}

/**
 * The technique under way, driven from the car as it is: `manV` is the raised envelope at the
 * plan's points (planEnvelope). Returns the controls, or null when the plan is too short to follow.
 */
export function driveManeuver(racer, track, plan, manV, loc, m, brakeAccel, out) {
  const path = { x: [racer.x], y: [racer.y], s: [0], N: 0 };
  const env = [0];
  for (let k = loc.next; k < plan.x.length && k < loc.next + 12; k++) {
    const n = path.x.length - 1;
    const l = Math.hypot(plan.x[k] - path.x[n], plan.y[k] - path.y[n]);
    if (l < 4 && k + 1 < plan.x.length) continue;
    path.x.push(plan.x[k]);
    path.y.push(plan.y[k]);
    path.s.push(path.s[n] + l);
    env.push(manV[k]);
  }
  path.N = path.x.length;
  if (path.N < 3) return null;
  env[0] = Math.sqrt(env[1] * env[1] + 2 * brakeAccel * path.s[1]);
  const g = groundProfile(racer.spec, driveSurfaceFor(track, racer.surface), activeDriveOf(racer), Boolean(track.isRain));
  return maneuverControls(racer, path, env, { k: 0, u: 0, s: 0, off: 0 }, g, m, out);
}

/** The raised envelope at every point of the plan (points behind the car keep the plan's own). */
export function planEnvelope(path, env, plan) {
  const out = plan.v.slice();
  for (let n = 1; n < path.N; n++) out[path.idx[n]] = env[n];
  for (let k = out.length - 2; k >= 0; k--) if (!path.idx.includes(k)) out[k] = Math.max(out[k], out[k + 1]);
  return out;
}

/** Boulders and parked cars within `reach` of the car, as circles moving at their present velocity. */
function nearObstacles(racer, track, boulders, racers, reach) {
  const out = [];
  const near = (o) => (o.x - racer.x) ** 2 + (o.y - racer.y) ** 2 < reach * reach;
  for (const b of boulders || []) {
    if (b.hit || b.despawned || !near(b)) continue;
    out.push({ x: b.x, y: b.y, vx: b.vx || 0, vy: b.vy || 0, r: b.radius + MAN_BODY + MAN_BOULDER_GAP });
  }
  for (const o of racers || []) {
    if (o === racer || o.exploded || (o.id != null && o.id === racer.id) || Math.abs((o.z || 0) - (racer.z || 0)) > 10 || !near(o)) continue;
    if (o.finished || !(Math.abs(o.speed || 0) > 6)) out.push({ x: o.x, y: o.y, vx: 0, vy: 0, r: MAN_BODY * 2 });
  }
  for (const c of track.collidableScenery || []) {
    if (near(c)) out.push({ x: c.x, y: c.y, vx: 0, vy: 0, r: (c.radius || 0) + MAN_BODY });
  }
  return out;
}

const scratch = { state: null };

/**
 * Drive one candidate to the gate. Returns { ok, why, t, v, wear, driftSec, boostSec, off, err, trail }.
 * `climb` is the steepest rise over a step taken for a face.
 */
export function rollManeuver(ctx, cand, record = null) {
  const { track, spec, path, gate, isRain, drive, climb } = ctx;
  const st = copyTransient(scratch.state || (scratch.state = {}), ctx.state);
  const m = { type: cand.type, sliding: cand.sliding || 0 };
  const at = { k: 0, u: 0, s: 0, off: 0 };
  const input = {};
  const res = { ok: false, why: '', t: 0, v: 0, wear: 0, driftSec: 0, boostSec: 0, off: 0, err: 0, slip: 0, used: false, limited: false };
  let z = ctx.z;
  const steps = Math.ceil(MAN_MAX_SEC / TRANSIENT_DT);
  let surf = ctx.surface;
  let over = false;
  for (let i = 0; i < steps; i++) {
    projectOn(path, st.x, st.y, at.k, at);
    if (at.off > MAN_STRAY) { res.why = 'stray'; return res; }
    if (path.crest && !over && at.s >= path.crest.dist) {
      over = true;
      if (cand.scale > 1 && st.speed > path.crest.safe + 2) { res.why = 'crest'; return res; }
    }
    if (at.s >= gate) {
      res.off = at.off;
      const tx = path.x[at.k + 1] - path.x[at.k];
      const ty = path.y[at.k + 1] - path.y[at.k];
      res.err = Math.abs(wrapAngle(Math.atan2(st.vy, st.vx) - Math.atan2(ty, tx)));
      // Time back to the gate itself, so every candidate is timed at the same place.
      res.t = i * TRANSIENT_DT - (at.s - gate) / Math.max(20, st.speed);
      res.v = st.speed;
      res.wear = st.wear;
      // What follows the gate must be drivable on grip: the plan's own envelope, not the raised one.
      const vMax = path.v[at.k + 1];
      if (at.off > MAN_GATE_LAT) res.why = 'off line at gate';
      else if (res.err > MAN_GATE_ERR || Math.abs(wrapAngle(st.heading - Math.atan2(ty, tx))) > MAN_GATE_ERR + 0.2) res.why = 'not lined up at gate';
      else if (st.speed > vMax * MAN_GATE_OVER + 3) res.why = 'too fast at gate';
      else res.ok = true;
      return res;
    }
    const g = groundProfile(spec, surf, maneuverDrive(spec, surf, drive), isRain);
    maneuverControls(st, path, cand.env, at, g, m, input);
    if (i * TRANSIENT_DT > ctx.tMax) { res.why = 'slower'; return res; }
    if (input.drift || input.eased) res.used = true;
    if (input.throttle < 1 || Math.abs(input.need) > 1) res.limited = true;
    if (input.drift) res.driftSec += TRANSIENT_DT;
    if (input.boost) res.boostSec += TRANSIENT_DT;
    if (record) record.push({ x: st.x, y: st.y, v: st.speed, slip: st.slip, drift: input.drift, boost: input.boost, brake: input.brake, throttle: input.throttle, steer: input.steer, heading: st.heading });
    stepTransient(st, input, g, TRANSIENT_DT, path.slope[at.k], 0, ctx.rough);
    if (Math.abs(st.slip) > res.slip) res.slip = Math.abs(st.slip);
    if (st.left <= ctx.integrityFloor && (input.drift || input.boost)) { res.why = 'integrity'; return res; }
    if (i & 1) {
      const l = st.speed || 1;
      const tm = i * TRANSIENT_DT;
      for (const o of ctx.obstacles) {
        const ox = o.x + o.vx * tm - st.x;
        const oy = o.y + o.vy * tm - st.y;
        if (ox * ox + oy * oy < o.r * o.r) { res.why = 'obstacle'; return res; }
      }
      if (!clearAt(track, st.x, st.y, st.vx / l, st.vy / l)) { res.why = 'wall or water'; return res; }
      const h = contactHeight(track, st.x, st.y);
      if (h - z > climb * l * TRANSIENT_DT * 2 + 1.5) { res.why = 'face'; return res; }
      z = h;
      surf = driveSurfaceFor(track, track.getSurfaceAt(st.x, st.y));
    }
  }
  res.why = 'too slow';
  return res;
}

/** Whether the build can use a technique at all right now (broken parts, drivetrain, integrity). */
export function techniqueAvailable(type, spec, drive, integrity, floor) {
  if (type === 'grip') return true;
  if (type === 'lift') return drive === 'FWD';
  if (type === 'trail') return !spec.frontBrakesBroken;
  if (spec.rearBrakesBroken || spec.steeringBroken || spec.tiresBroken) return false;
  if (!(integrity > Math.max(floor, LOW_INTEGRITY_ACTION_FLOOR))) return false;
  if (type === 'driftBoost') return !spec.noPowerOutput;
  return true;
}

/**
 * Compare the techniques of `opts.types` on the plan ahead at the entry speeds of `opts.scales` and
 * return { best, grip, cands, path, gate } or null when the plan is too short. `grip` is plain grip
 * driving at the planned speeds, `best` the lowest score (ties go to the simpler technique).
 */
export function chooseManeuver(racer, track, plan, loc, opts) {
  const spec = racer.spec;
  const path = maneuverPath(track, spec, racer, plan, loc, opts.crest);
  if (!path) return null;
  const gate = Math.min(path.length - 6, Math.max(MAN_MIN_GATE + 20, racer.speed * MAN_GATE_SEC));
  if (gate < MAN_MIN_GATE) return null;
  const handlingFactor = spec.handlingFactor ?? 1;
  const drive = activeDriveOf(racer);
  const floor = opts.floor ?? 0;
  const ctx = {
    track, spec, path, gate, drive, isRain: Boolean(track.isRain), climb: opts.climb ?? 0.8, z: racer.z,
    state: transientState(racer), surface: driveSurfaceFor(track, racer.surface), rough: 0, integrityFloor: floor,
    obstacles: nearObstacles(racer, track, opts.boulders, opts.racers, gate + 40), tMax: Infinity,
  };
  const cands = [];
  const riskScale = opts.riskScale ?? 1;
  const cur = opts.current;
  let vBest = 0;
  let scoreBest = Infinity;
  // Score with the speed deficit against the fastest candidate so far (re-scored at the end).
  const scoreOf = (c) => c.res.t + ((vBest - c.res.v) * MAN_SPEED_TAU) / Math.max(40, vBest) + c.res.wear * opts.wearSec
    + TECHNIQUES[c.type].risk * riskScale - (cur && cur.type === c.type && cur.scale === c.scale ? opts.commit ?? 0 : 0);
  const run = (type, scale, env) => {
    const cand = { type, scale, env, sliding: (cur && cur.type === type && cur.sliding) || 0, score: Infinity };
    // A candidate already slower than the best one's whole score cannot win: stop driving it.
    ctx.tMax = scoreBest + MAN_PRUNE;
    cand.res = rollManeuver(ctx, cand);
    // A technique the line never called for was plain grip driving at that speed.
    if (type !== 'grip' && !cand.res.used) cand.type = 'grip';
    cands.push(cand);
    if (cand.res.ok) {
      if (cand.res.v > vBest) vBest = cand.res.v;
      const sc = scoreOf(cand);
      if (sc < scoreBest) scoreBest = sc;
    }
    return cand;
  };
  const able = (type) => opts.types.includes(type) && techniqueAvailable(type, spec, drive, racer.integrity, floor);
  const grip = run('grip', 1, scaledEnvelope(path, spec, 1, opts.brakeUse, handlingFactor));
  // Flat out to the gate with steering to spare: there is no corner to be faster in.
  if (!cur && grip.res.ok && !grip.res.limited) return { best: grip, grip, cands, path, gate };
  const turnIn = able('lift') ? 'lift' : able('trail') ? 'trail' : null;
  const slide = able('drift');
  const boosted = able('driftBoost') && racer.integrity > (opts.boostFloor ?? 0);
  let turnInMiss = 0;
  let slideMiss = 0;
  for (const scale of opts.scales) {
    // Two entry speeds in a row that fail end that technique's ladder: faster only fails harder.
    const env = scaledEnvelope(path, spec, scale, opts.brakeUse, handlingFactor);
    let plain = false;
    if (slide && slideMiss < 2) {
      const c = run('drift', scale, env);
      slideMiss = c.res.ok || c.res.why === 'slower' ? 0 : slideMiss + 1;
      plain = !c.res.used;
      if (boosted && c.res.used && c.res.ok) run('driftBoost', scale, env);
    }
    if (turnIn && turnInMiss < 2 && !plain) {
      const c = run(turnIn, scale, env);
      turnInMiss = c.res.ok || c.res.why === 'slower' ? 0 : turnInMiss + 1;
    } else if (!slide && !turnIn) {
      run('grip', scale, env);
    }
  }
  let best = null;
  for (const c of cands) {
    c.score = c.res.ok ? scoreOf(c) : Infinity;
    if (c.res.ok && (!best || c.score < best.score - 1e-9
      || (Math.abs(c.score - best.score) <= 1e-9 && TECHNIQUES[c.type].order < TECHNIQUES[best.type].order))) best = c;
  }
  // Tools only: the chosen technique's predicted drive to the gate.
  let trail = null;
  if (opts.trail && best) {
    trail = [];
    ctx.tMax = Infinity;
    rollManeuver(ctx, best, trail);
  }
  return { best, grip, cands, path, gate, trail };
}
