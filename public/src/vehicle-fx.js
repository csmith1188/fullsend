// Render-only vehicle motion: sprung body roll, suspension squash / stretch, and tyre marks.
//
// Everything here is derived from the motion the racers already have (velocity, heading, handling),
// kept outside the racer objects and never read back by gameplay code. It is not a rule module:
// tuning it does not touch the compat hash, snapshots, replays or online play.
//
// main.js owns one VehicleFx, updates it once per drawn frame, and passes it to the renderers as
// options.vehicleFx. Views without one (map editor, balance sim) draw level cars and no marks.

import { MODE7 } from './config.js';
import { SURFACE_TYPES } from './track-data.js';
import { driveSurfaceFor } from './track.js';
import { effectiveHandlingFor, handlingSurfaceKind } from './physics.js';
import { GRAVITY } from './sim/constants.js';

// --- Body roll -------------------------------------------------------------------------------
export const ROLL_PER_G = 0.18;       // rad of lean per g of cornering at handling 1.0
export const ROLL_HANDLING_EXP = 2;   // lean falls with handling to this power (slack cars also corner at fewer g)
export const ROLL_MAX = 0.24;         // rad (~14 deg); the most a steady corner settles at
export const ROLL_SWING_MAX = 0.34;   // rad (~19.5 deg); bump stop for the overshoot past that
// Loose on purpose: the body swings past its settled lean and rocks back, so a quick change of
// direction throws it from one side to the other. [poor handling, good handling]
const ROLL_FREQ = [8, 11];            // rad/s; slower than this lags behind quick steering
const ROLL_DAMPING = [0.16, 0.27];    // 1 = no overshoot
const ROLL_ACCEL_SMOOTH = 25;         // low-pass on the measured acceleration (1/s)

// --- Suspension heave (wu, + = compressed) ---------------------------------------------------
const HEAVE_FREQ = 13;                // rad/s; lower = softer, longer travel
const HEAVE_DAMPING = 0.42;
const HEAVE_ACCEL_SMOOTH = 40;        // 1/s
const BODY_HEIGHT = 9;                // wu; turns travel into a share of the sprite height
export const SQUASH_MAX = 0.24;       // most the sprite flattens (landing)
export const STRETCH_MAX = 0.12;      // most it stretches (wheels hanging in the air)
const WIDTH_SHARE = 0.35;             // how much of the height change goes into width
const HEAVE_DEADBAND = 0.012;         // share of height; at rest the sprite is exactly its own size

// --- Sprite geometry (shares of the sprite frame height) --------------------------------------
export const WHEEL_V = 0.96;          // bottom of the tyres: stays planted while the body moves
export const SEAM_V = 0.70;           // body above leans; wheels below only take up the travel

// --- Tyre marks ------------------------------------------------------------------------------
const MARK_CAPACITY = 3000;           // segments kept; the oldest go first
const MARK_LIFE = 28;                 // s
const MARK_FADE = 8;                  // s of fade-out at the end of the life
const MARK_STEP = 3.5;                // wu between segment ends
const MARK_MAX_STEP = 26;             // a longer hop is a respawn or a correction, not a skid
const MARK_HALF_WIDTH = 0.62;         // wu
const MARK_MIN_SPEED = 40;            // wu/s
const MARK_SLIP_START = 20;           // sideways wu/s where marks begin
const MARK_SLIP_FULL = 55;
const MARK_DRIFT_SLIP_START = 9;      // the same with the rear brakes held (drifting)
const MARK_FRONT_SLIP = 38;           // the front tyres only mark in a full slide
const MARK_MAX_DIST = 260;            // draw distance
// Contact patches in car space: forward, right (+), front axle?
const WHEELS = [
  [-2.4, -3.8, false], [-2.4, 3.8, false],
  [3.2, -3.8, true], [3.2, 3.8, true],
];

const TELEPORT_DIST = 60;             // wu in one frame: restart the springs
const MAX_SUBSTEP = 1 / 120;

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Colour (0-255) and strength of a mark on a driven surface; null where tyres leave none. */
export function tireMarkStyle(surface, iceActive = false) {
  switch (surface) {
    case SURFACE_TYPES.PAVEMENT:
    case SURFACE_TYPES.START_FINISH:
    case SURFACE_TYPES.PIT_STRIP:
    case SURFACE_TYPES.BOOST:
      return { rgb: [16, 16, 19], alpha: 0.62 };
    case SURFACE_TYPES.ICE:
      return { rgb: [150, 176, 196], alpha: 0.45 };
    case SURFACE_TYPES.DIRT:
    case SURFACE_TYPES.DIRT_TRACK:
      return { rgb: [66, 40, 22], alpha: 0.48 };
    case SURFACE_TYPES.ROCKS:
      return { rgb: [48, 42, 38], alpha: 0.34 };
    case SURFACE_TYPES.MUD:
      return iceActive ? { rgb: [104, 116, 130], alpha: 0.5 } : { rgb: [38, 24, 13], alpha: 0.55 };
    case SURFACE_TYPES.GRASS:
    case SURFACE_TYPES.OFFROAD:
      return { rgb: [62, 44, 26], alpha: 0.42 };
    default:
      return null; // water, walls, out of bounds
  }
}

/** Lean (rad) a car settles at; + = toward its right side. latAccel is + to the right (right turn). */
export function rollTargetFor(latAccel, handling) {
  const g = latAccel / GRAVITY;
  const lean = (-g * ROLL_PER_G) / Math.pow(clamp(handling, 0.35, 2), ROLL_HANDLING_EXP);
  return ROLL_MAX * Math.tanh(lean / ROLL_MAX);
}

/** Heave (wu, + = compressed) to a height change as a share of sprite height (- = flatter). */
export function heaveToStretch(heave) {
  const raw = -heave / BODY_HEIGHT;
  const past = Math.sign(raw) * Math.max(0, Math.abs(raw) - HEAVE_DEADBAND);
  const limit = past < 0 ? SQUASH_MAX : STRETCH_MAX;
  return limit * Math.tanh(past / limit);
}

function newBody(r) {
  return {
    x: r.x, y: r.y, vx: r.vx || 0, vy: r.vy || 0, vz: r.vz || 0,
    latAccel: 0, vertAccel: 0,
    roll: 0, rollVel: 0, heave: 0, heaveVel: 0,
    wheels: [null, null, null, null],
  };
}

export class VehicleFx {
  constructor() {
    this._bodies = new WeakMap(); // racer -> springs and wheel trails
    this._marks = [];             // ring buffer of segments
    this._nextMark = 0;
    this._racers = null;
    this._track = null;
    this.time = 0;
  }

  reset() {
    this._bodies = new WeakMap();
    this._marks.length = 0;
    this._nextMark = 0;
  }

  /** Advance by one drawn frame. A new racer list or track (new race, restart) starts clean. */
  update(racers, track, dt) {
    if (racers !== this._racers || track !== this._track) {
      this._racers = racers;
      this._track = track;
      this.reset();
    }
    if (!racers || !track || !(dt > 0)) return;
    this.time += dt;
    for (const r of racers) this._updateRacer(r, track, dt);
  }

  _updateRacer(r, track, dt) {
    let b = this._bodies.get(r);
    if (!b || r.exploded || Math.hypot(r.x - b.x, r.y - b.y) > TELEPORT_DIST) {
      this._bodies.set(r, newBody(r));
      return;
    }
    const surface = driveSurfaceFor(track, track.getSurfaceAt(r.x, r.y));
    const handling = effectiveHandlingFor(
      r.spec,
      handlingSurfaceKind(surface, { isRain: Boolean(track.isRain), inWater: surface === SURFACE_TYPES.WATER })
    );

    // Measured acceleration. Frames without a sim tick read zero and the tick's frame reads more;
    // the low-pass keeps the total, so the result does not depend on the display's refresh rate.
    const fx = Math.cos(r.heading);
    const fy = Math.sin(r.heading);
    const latRaw = (-(r.vx - b.vx) * fy + (r.vy - b.vy) * fx) / dt;
    const vertRaw = (r.vz - b.vz) / dt;
    b.latAccel += (latRaw - b.latAccel) * (1 - Math.exp(-ROLL_ACCEL_SMOOTH * dt));
    b.vertAccel += (vertRaw - b.vertAccel) * (1 - Math.exp(-HEAVE_ACCEL_SMOOTH * dt));
    b.x = r.x; b.y = r.y;
    b.vx = r.vx; b.vy = r.vy; b.vz = r.vz;

    // Poor handling leans further, answers slower and rocks for longer; good handling settles sooner.
    const quality = clamp((handling - 0.45) / 1.2, 0, 1);
    const rollFreq = ROLL_FREQ[0] + (ROLL_FREQ[1] - ROLL_FREQ[0]) * quality;
    const rollDamp = ROLL_DAMPING[0] + (ROLL_DAMPING[1] - ROLL_DAMPING[0]) * quality;
    const rollTarget = r.airborne ? 0 : rollTargetFor(b.latAccel, handling);
    // At rest the springs carry 1 g: that is ride height, 0. Free fall (-1 g) hangs the wheels.
    const heaveTarget = b.vertAccel / (HEAVE_FREQ * HEAVE_FREQ);

    const steps = Math.max(1, Math.ceil(dt / MAX_SUBSTEP));
    const h = dt / steps;
    for (let i = 0; i < steps; i++) {
      b.rollVel += ((rollTarget - b.roll) * rollFreq * rollFreq - 2 * rollDamp * rollFreq * b.rollVel) * h;
      b.roll += b.rollVel * h;
      b.heaveVel += ((heaveTarget - b.heave) * HEAVE_FREQ * HEAVE_FREQ - 2 * HEAVE_DAMPING * HEAVE_FREQ * b.heaveVel) * h;
      b.heave += b.heaveVel * h;
    }
    if (Math.abs(b.roll) > ROLL_SWING_MAX) {
      b.roll = Math.sign(b.roll) * ROLL_SWING_MAX;
      if (b.rollVel * b.roll > 0) b.rollVel = 0;
    }

    this._layMarks(r, b, track);
  }

  _layMarks(r, b, track) {
    const speed = Math.hypot(r.vx, r.vy);
    const lat = Math.abs(-r.vx * Math.sin(r.heading) + r.vy * Math.cos(r.heading));
    const start = r.wasDrifting ? MARK_DRIFT_SLIP_START : MARK_SLIP_START;
    if (r.airborne || speed < MARK_MIN_SPEED || lat <= start) {
      b.wheels.fill(null);
      return;
    }
    const strength = 0.35 + 0.65 * clamp((lat - start) / (MARK_SLIP_FULL - start), 0, 1);
    // The wheels follow the heading the sprite is drawn at; the marks follow the wheels' travel.
    const heading = r.heading + (r.visualYaw || 0);
    const fx = Math.cos(heading);
    const fy = Math.sin(heading);
    for (let i = 0; i < WHEELS.length; i++) {
      const [fwd, side, front] = WHEELS[i];
      if (front && lat < MARK_FRONT_SLIP) {
        b.wheels[i] = null;
        continue;
      }
      const x = r.x + fx * fwd - fy * side;
      const y = r.y + fy * fwd + fx * side;
      const prev = b.wheels[i];
      const dx = prev ? x - prev.x : 0;
      const dy = prev ? y - prev.y : 0;
      const len = Math.hypot(dx, dy);
      if (prev && len < MARK_STEP) continue;
      const style = tireMarkStyle(driveSurfaceFor(track, track.getSurfaceAt(x, y)), track.iceActive);
      if (!style) {
        b.wheels[i] = null;
        continue;
      }
      const z = track.getDriveHeightAt(x, y);
      if (!prev || len > MARK_MAX_STEP) {
        b.wheels[i] = { x, y, z, edge: null };
        continue;
      }
      const nx = (-dy / len) * MARK_HALF_WIDTH;
      const ny = (dx / len) * MARK_HALF_WIDTH;
      const end = [x - nx, y - ny, x + nx, y + ny];
      // Each segment starts on the edge the last one ended on, so a trail has no gaps or overlaps.
      const from = prev.edge || [prev.x - nx, prev.y - ny, prev.x + nx, prev.y + ny];
      this._addMark({
        x0: from[0], y0: from[1], x1: from[2], y1: from[3], za: prev.z,
        x2: end[0], y2: end[1], x3: end[2], y3: end[3], zb: z,
        rgb: style.rgb, alpha: style.alpha * strength, born: this.time,
      });
      b.wheels[i] = { x, y, z, edge: end };
    }
  }

  _addMark(mark) {
    if (this._marks.length < MARK_CAPACITY) {
      this._marks.push(mark);
      return;
    }
    this._marks[this._nextMark] = mark;
    this._nextMark = (this._nextMark + 1) % MARK_CAPACITY;
  }

  get markCount() {
    return this._marks.length;
  }

  /**
   * How to draw a racer's sprite, or null for its plain rectangle.
   * viewYaw = direction from the camera to the car minus the car's drawn heading (0 = seen from
   * behind): the lean shows fully from behind, mirrored from the front, and not at all side-on.
   * @returns {{ roll: number, scaleX: number, scaleY: number } | null} roll: + = clockwise on screen
   */
  poseFor(racer, viewYaw) {
    const b = this._bodies.get(racer);
    if (!b) return null;
    const roll = b.roll * Math.cos(viewYaw);
    const stretch = heaveToStretch(b.heave);
    if (Math.abs(roll) < 0.004 && stretch === 0) return null;
    return { roll, scaleX: 1 - stretch * WIDTH_SHARE, scaleY: 1 + stretch };
  }

  /**
   * Project every visible mark and hand it to emit(q), one reused quad:
   * ax,ay / bx,by = the older end (left, right), cx,cy / dx,dy = the newer end, screen px;
   * z = view depth; wx,wy = world position; rgb, alpha.
   */
  forEachVisibleMark(camera, vpW, vpH, focalX, focalY, horizonY, emit) {
    const fx = Math.cos(camera.angle);
    const fy = Math.sin(camera.angle);
    const kx = focalX / MODE7.fovScale;
    const cx = vpW * 0.5;
    const q = this._quad || (this._quad = {});
    for (const m of this._marks) {
      const left = MARK_LIFE - (this.time - m.born);
      if (left <= 0) continue;
      const dx = m.x0 - camera.x;
      const dy = m.y0 - camera.y;
      const near = dx * fx + dy * fy;
      if (near < 6 || near > MARK_MAX_DIST) continue;
      const depth = (x, y) => (x - camera.x) * fx + (y - camera.y) * fy;
      const zb = depth(m.x1, m.y1);
      const zc = depth(m.x2, m.y2);
      const zd = depth(m.x3, m.y3);
      if (zb < 6 || zc < 6 || zd < 6) continue;
      const sx = (x, y, z) => cx + ((-(x - camera.x) * fy + (y - camera.y) * fx) * kx) / z;
      const sy = (h, z) => horizonY + ((camera.z - h) * focalY) / z;
      q.ax = sx(m.x0, m.y0, near); q.ay = sy(m.za, near);
      q.bx = sx(m.x1, m.y1, zb); q.by = sy(m.za, zb);
      q.cx = sx(m.x2, m.y2, zc); q.cy = sy(m.zb, zc);
      q.dx = sx(m.x3, m.y3, zd); q.dy = sy(m.zb, zd);
      if (Math.max(q.ax, q.bx, q.cx, q.dx) < 0 || Math.min(q.ax, q.bx, q.cx, q.dx) > vpW) continue;
      if (Math.max(q.ay, q.by, q.cy, q.dy) < 0 || Math.min(q.ay, q.by, q.cy, q.dy) > vpH) continue;

      // Far marks are thinner than a pixel: draw them one pixel wide and fainter, not dotted.
      let alpha = m.alpha * Math.min(1, left / MARK_FADE);
      alpha *= Math.min(1, (MARK_MAX_DIST - near) / 60);
      const lx = (q.cx + q.dx - q.ax - q.bx) * 0.5;
      const ly = (q.cy + q.dy - q.ay - q.by) * 0.5;
      const len = Math.hypot(lx, ly);
      if (len > 0.01) {
        const px = -ly / len;
        const py = lx / len;
        const across = ((q.bx + q.dx - q.ax - q.cx) * px + (q.by + q.dy - q.ay - q.cy) * py) * 0.5;
        const thick = Math.abs(across);
        if (thick < 1) {
          const grow = (1 - thick) * 0.5 * (across < 0 ? -1 : 1);
          q.ax -= px * grow; q.ay -= py * grow; q.cx -= px * grow; q.cy -= py * grow;
          q.bx += px * grow; q.by += py * grow; q.dx += px * grow; q.dy += py * grow;
          alpha *= Math.max(0.35, thick);
        }
      }
      if (alpha < 0.02) continue;
      q.z = (near + zb + zc + zd) * 0.25;
      q.wx = m.x0;
      q.wy = m.y0;
      q.rgb = m.rgb;
      q.alpha = alpha;
      emit(q);
    }
  }
}

/**
 * Corners of a leaning, squashed sprite. Tyres stay on the ground line (WHEEL_V); the body above
 * the seam turns about the seam's centre; the strip between takes up the difference, like springs.
 * @param {number} cx  sprite centre x
 * @param {number} top  y of the unposed sprite's top edge
 * @returns {{ body: number[], lower: number[] }} each x,y of top-left, bottom-left, top-right, bottom-right
 */
export function posedSpriteCorners(pose, cx, top, w, h) {
  const halfW = w * 0.5 * pose.scaleX;
  const ground = top + h * WHEEL_V;
  const seam = ground - h * (WHEEL_V - SEAM_V) * pose.scaleY;
  const bodyH = h * SEAM_V * pose.scaleY;
  const cos = Math.cos(pose.roll);
  const sin = Math.sin(pose.roll);
  const sl = [cx - halfW * cos, seam - halfW * sin];
  const sr = [cx + halfW * cos, seam + halfW * sin];
  const ux = bodyH * sin;
  const uy = -bodyH * cos;
  const bottom = ground + h * (1 - WHEEL_V);
  return {
    body: [sl[0] + ux, sl[1] + uy, sl[0], sl[1], sr[0] + ux, sr[1] + uy, sr[0], sr[1]],
    lower: [sl[0], sl[1], cx - halfW, bottom, sr[0], sr[1], cx + halfW, bottom],
  };
}
