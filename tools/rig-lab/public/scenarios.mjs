// Rig Lab scenarios: a course (height and surface over u along / v across the strip), a scripted
// driver, and the calculations worth showing for that run. Pure data + functions; the sim modules
// arrive through `ctx` (see sim-runner.js scenarioContext), so Node and the browser share this file.

import { DT, timeToSpeed, frameAtU, frameAtT, damageOf } from './sim-runner.mjs';

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const smooth01 = (u) => { const t = clamp(u, 0, 1); return t * t * (3 - 2 * t); };
const TAU = Math.PI * 2;

/** Hold a speed with a little proportional throttle (wu/s). */
function cruise(r, target) {
  const fwd = r.vx * Math.cos(r.heading) + r.vy * Math.sin(r.heading);
  return clamp((target - fwd) / 12 + 0.35, 0, 1);
}

/** Keep the car on the strip's centreline (v = 0, heading 0). */
function laneKeep(r, gain = 1) {
  const v = r.y - 1000; // STRIP_Y0
  let h = r.heading % TAU;
  if (h > Math.PI) h -= TAU;
  if (h < -Math.PI) h += TAU;
  return clamp(-(h * 2.2 + v * 0.035) * gain, -1, 1);
}

/** Symmetric crest of radius R and height H centred at 0 (convex cap, concave toes, length 4a). */
function crest(x, R, H) {
  const a = Math.sqrt(R * H);
  const ax = Math.abs(x);
  if (ax <= a) return H - (ax * ax) / (2 * R);
  if (ax <= 2 * a) return ((2 * a - ax) * (2 * a - ax)) / (2 * R);
  return 0;
}

const fmtS = (v) => (v == null ? 'not reached' : `${v.toFixed(2)} s`);
const fmtMph = (ctx, v) => (Number.isFinite(v) ? `${(v * ctx.mph).toFixed(1)} mph` : '—');
const pct = (v) => `${Math.round(v * 100)}%`;
const vsModel = (measured, model, unit = '', d = 1) => {
  if (!Number.isFinite(measured) || !Number.isFinite(model)) return '—';
  return `${measured.toFixed(d)}${unit}  (model ${model.toFixed(d)}${unit})`;
};

function flat(S, surface = S.PAVEMENT) {
  return { surface: () => surface, height: () => 0 };
}

const wrapAngle = (a) => {
  let d = a % TAU;
  if (d > Math.PI) d -= TAU;
  if (d < -Math.PI) d += TAU;
  return d;
};

/** Stopping distance and time from v0 with the planner's braking estimate on this surface. */
function modelStop(P, spec, v0, surface) {
  let d = 0;
  let t = 0;
  const N = 300;
  for (let i = 0; i < N; i++) {
    const v = v0 * (1 - (i + 0.5) / N);
    const a = Math.max(1, P.estimateBrakingDecel(spec, v, { surface }));
    d += (v * (v0 / N)) / a;
    t += (v0 / N) / a;
  }
  return { d, t };
}

// Handling: a constant-radius corner (right-hand, centre at u = HC_U, v = +R) with the target speed
// rising HC_RAMP mph/s from the entry speed. The car has run wide once it sits HC_WIDE wu outside
// the line for HC_HOLD s; the speed where that streak began is its limit on this radius.
const HC_U = 300;
const HC_RAMP = 4;
const HC_WIDE = 8;
const HC_HOLD = 0.4;

function circleState(r, R) {
  const du = r.x - 200 - HC_U; // STRIP_X0
  const dv = r.y - 1000 - R; // STRIP_Y0
  const phi = Math.atan2(dv, du);
  return { err: Math.hypot(du, dv) - R, tangent: phi + Math.PI / 2 };
}

function handlingScenario(id, surfaceKey, name, entryMph = 20) {
  return {
    id,
    label: `Handling (${name})`,
    blurb: `Hold a constant-radius ${name} corner while the speed rises ${HC_RAMP} mph/s, until the car runs wide.`,
    entryMph,
    entryEditable: true,
    duration: 30,
    topView: true,
    knob: { label: 'Corner radius', min: 40, max: 240, step: 10, value: 100, fmt: (v) => `${v} wu` },
    course: ({ S, knob }) => {
      const R = knob;
      const path = [];
      for (let i = 0; i <= 96; i++) {
        const a = -Math.PI / 2 + (i / 96) * TAU;
        path.push({ u: HC_U + R * Math.cos(a), v: R + R * Math.sin(a) });
      }
      return { ...flat(S, S[surfaceKey]), length: 0, startU: HC_U, markers: [], path, circle: { u: HC_U, v: R, R }, topSpan: 110 };
    },
    input: (r, t, st, ctx) => {
      const { err, tangent } = circleState(r, ctx.knob);
      const want = tangent + clamp(err * 0.15, -0.7, 0.7);
      const steer = clamp(wrapAngle(want - r.heading) * 3, -1, 1);
      return { throttle: cruise(r, (ctx.entryMph + HC_RAMP * t) / ctx.mph), steer };
    },
    until: (r, t, st, ctx) => {
      const { err } = circleState(r, ctx.knob);
      st.wide = err > HC_WIDE ? (st.wide || 0) + DT : 0;
      if (st.wide > HC_HOLD && st.lost == null) st.lost = t;
      // Stop too once the car can no longer gain speed around the corner.
      if (!(r.speed < (st.best ?? 0) + 0.5)) { st.best = r.speed; st.bestT = t; }
      return (st.lost != null && t - st.lost > 1.5) || t - st.bestT > 3;
    },
    metrics(run, ctx) {
      const { P, spec, S, mph } = ctx;
      const surface = S[surfaceKey];
      const c = run.course.circle;
      const f = run.frames.map((x) => ({ ...x, err: Math.hypot(x.u - c.u, x.v - c.v) - c.R, slip: Math.abs(wrapAngle(x.velDir - x.heading)) }));
      let lostIdx = -1;
      let streak = 0;
      for (let i = 0; i < f.length; i++) {
        if (f[i].err > HC_WIDE) {
          streak += DT;
          if (streak > HC_HOLD) { lostIdx = i - Math.round(streak / DT) + 1; break; }
        } else streak = 0;
      }
      const held = lostIdx >= 0 ? f.slice(0, lostIdx) : f;
      const last = held[held.length - 1] || f[0];
      const vLim = lostIdx >= 0 ? f[lostIdx].speed : Math.max(...held.map((x) => x.speed));
      const near = held.filter((x) => x.t > last.t - 0.5);
      const avg = (arr, k) => arr.reduce((a, x) => a + Math.abs(x[k]), 0) / Math.max(1, arr.length);
      const deg = (a) => `${(a * 180 / Math.PI).toFixed(1)}°`;
      const kind = P.handlingSurfaceKind(surface);
      const grip = P.materialFor(surface).grip * P.mechGripFor(spec, surface);
      const rows = [
        { section: `Cornering on a ${c.R} wu radius (${name})` },
        {
          label: 'Held the line up to',
          value: lostIdx >= 0 ? fmtMph(ctx, vLim) : `${fmtMph(ctx, vLim)}  (never ran wide: no more speed)`,
          strong: true,
          help: `Speed where the car first sat more than ${HC_WIDE} wu outside the line for ${HC_HOLD} s. If it never did, the fastest it could get going around the corner.`,
        },
        { label: 'Lateral acceleration there', value: `${(vLim * vLim / c.R / P.GRAVITY).toFixed(2)} g`, help: 'v² / R over gravity.' },
        { label: 'Slip angle near the limit', value: deg(avg(near, 'slip')), help: 'Angle between where the nose points and where the car goes, over the last 0.5 s on the line.' },
        { label: 'Steering used near the limit', value: pct(avg(near, 'steer')) },
        { section: 'Rig on this surface' },
        { label: 'Effective handling', value: P.effectiveHandlingFor(spec, kind).toFixed(2), help: 'effectiveHandlingFor: the handling the racer step and the AI use on this surface (handling and lift).' },
        { label: 'Tyre grip', value: grip.toFixed(2), help: 'Material grip x the tyres\' grip multiplier for that material.' },
        { label: 'Straight-line cruise here (model)', value: `${(ctx.route.sustainedSpeed(spec, surface, 0) * mph).toFixed(0)} mph`, help: 'sustainedSpeed on the flat: the corner can only cost speed from here.' },
        { label: 'Drivetrain', value: spec.drivetrainMode || '—', help: 'FWD understeers under throttle; locked 4WD binds on pavement. Both widen the turn.' },
      ];
      const bands = [];
      for (let m = 30; m <= 120; m += 10) {
        const x = held.find((fr) => fr.speed * mph >= m);
        if (!x) break;
        bands.push({ label: `${m} mph`, value: `slip ${deg(x.slip)}, ${x.err >= 0 ? 'wide' : 'inside'} ${Math.abs(x.err).toFixed(1)} wu, steer ${pct(Math.abs(x.steer))}` });
      }
      if (bands.length) rows.push({ section: 'On the line, by speed' }, ...bands);
      return rows;
    },
  };
}

// Traction: one band per surface. On each, launch from rest to the target speed, brake to a stop,
// then roll (throttle capped at TR_ROLL_THROTTLE, so launch frames are the full-throttle ones) into
// the next band and stop again.
const TR_SURFACES = [['PAVEMENT', 'Pavement'], ['DIRT_TRACK', 'Dirt track'], ['DIRT', 'Dirt'], ['GRASS', 'Grass'], ['MUD', 'Mud']];
/** Surfaces the climbing scenarios run on (keys of SURFACE_TYPES). */
const CLIMB_SURFACES = {
  key: 'surface',
  label: 'Surface',
  value: 'PAVEMENT',
  options: [
    { value: 'PAVEMENT', label: 'Pavement' },
    { value: 'DIRT_TRACK', label: 'Dirt track (packed)' },
    { value: 'DIRT', label: 'Dirt (loose)' },
    { value: 'ROCKS', label: 'Rocks' },
    { value: 'MUD', label: 'Mud' },
  ],
};
const climbSurfaceName = (ctx) => CLIMB_SURFACES.options.find((o) => o.value === ctx.choice.surface).label;
/** Selectable 4WD is driven engaged off the pavement, as the AI and the route model assume. */
const engage4wd = (r, ctx) => ctx.choice.surface !== 'PAVEMENT' && r.drivetrainMode === 'SELECT_4WD' && !r.fourWdEngaged;
const forwardSpeed = (r) => r.vx * Math.cos(r.heading) + r.vy * Math.sin(r.heading);

/** Furthest point reached, the distance rolled back from it and the fastest backward speed. */
function rollbackOf(frames) {
  let far = -Infinity;
  let back = 0;
  let speed = 0;
  for (const f of frames) {
    far = Math.max(far, f.u);
    back = Math.max(back, far - f.u);
    speed = Math.max(speed, -f.fwd);
  }
  return { far, back, speed };
}

const TR_BAND = 500;
const TR_PAD = 15;
const TR_ROLL_THROTTLE = 0.6;
const TR_LAUNCH_MAX = 10;

const tractionScenario = {
  id: 'traction',
  label: 'Traction: launch and brake on each surface',
  blurb: 'From rest on each surface in turn: full throttle to the target speed, full brake to a stop, then roll on to the next surface.',
  entryMph: 0,
  entryEditable: false,
  duration: 120,
  knob: { label: 'Launch to', min: 30, max: 80, step: 5, value: 50, fmt: (v) => `${v} mph` },
  course: ({ S }) => ({
    surface: (u) => S[TR_SURFACES[clamp(Math.floor(u / TR_BAND), 0, TR_SURFACES.length - 1)][0]],
    height: () => 0,
    length: 0,
    startU: TR_PAD,
    markers: TR_SURFACES.map(([, name], i) => ({ u: i * TR_BAND, label: name.toUpperCase() })),
  }),
  input: (r, t, st, ctx) => {
    const { P, S, spec } = ctx;
    const u = r.x - 200; // STRIP_X0
    const fwd = r.vx * Math.cos(r.heading) + r.vy * Math.sin(r.heading);
    const steer = laneKeep(r);
    if (st.phase == null) Object.assign(st, { phase: 'launch', band: 0, t0: t });
    if (st.phase === 'launch') {
      const surface = S[TR_SURFACES[st.band][0]];
      const room = (fwd * fwd) / (2 * Math.max(20, P.estimateBrakingDecel(spec, fwd, { surface }))) + 25;
      if (fwd < ctx.knob / ctx.mph && t - st.t0 < TR_LAUNCH_MAX && u + room < (st.band + 1) * TR_BAND) return { throttle: 1, steer };
      st.phase = 'brake';
    }
    if (st.phase === 'brake') {
      if (fwd > 0.5) return { brake: 1, steer };
      st.phase = st.band < TR_SURFACES.length - 1 ? 'roll' : 'done';
      st.tStop = t;
    }
    if (st.phase === 'roll') {
      if (u < (st.band + 1) * TR_BAND + TR_PAD) return { throttle: Math.min(TR_ROLL_THROTTLE, cruise(r, 60)), steer };
      st.phase = 'settle';
    }
    if (st.phase === 'settle') {
      if (fwd > 0.5) return { brake: 1, steer };
      Object.assign(st, { phase: 'launch', band: st.band + 1, t0: t });
      return { throttle: 1, steer };
    }
    return { steer };
  },
  until: (r, t, st) => st.phase === 'done' && t - st.tStop > 0.5,
  metrics(run, ctx) {
    const { P, S, spec, route, mph, knob } = ctx;
    const f = run.frames;
    const per = TR_SURFACES.map(([key, name], i) => {
      const surface = S[key];
      const lo = i * TR_BAND;
      const hi = lo + TR_BAND;
      const s = f.findIndex((x) => x.u >= lo && x.u < hi && x.throttle === 1);
      const out = { name, surface, grip: P.materialFor(surface).grip * P.mechGripFor(spec, surface) };
      const b = route.longitudinalBudget(spec, surface, 0, 10);
      out.pullModel = (b.drive - b.resist) / b.mass;
      if (s < 0) return out;
      const t0 = f[s].t;
      let e = s;
      while (e < f.length && !f[e].brake) e++;
      const launch = f.slice(s, e);
      const at = (dt) => launch.find((x) => x.t >= t0 + dt);
      const half = at(0.5);
      out.pull = half ? (half.fwd - f[s].fwd) / (half.t - t0) : NaN;
      const hit30 = launch.find((x) => x.fwd >= 30 / mph);
      const hitT = launch.find((x) => x.fwd >= knob / mph);
      out.t30 = hit30 ? hit30.t - t0 : null;
      out.tTarget = hitT ? hitT.t - t0 : null;
      out.reached = launch.length ? Math.max(...launch.map((x) => x.fwd)) : 0;
      if (e < f.length) {
        const bs = f[e];
        const stop = f.slice(e).find((x) => x.fwd < 0.5) || f[f.length - 1];
        out.vB = bs.fwd;
        out.dist = stop.u - bs.u;
        out.distModel = modelStop(P, spec, bs.fwd, surface).d;
      }
      return out;
    });
    const rows = [{ section: `Launch from rest: 0-30 mph / 0-${knob} mph` }];
    for (const x of per) {
      const short = x.tTarget == null ? `not reached (max ${(x.reached * mph).toFixed(0)} mph)` : fmtS(x.tTarget);
      rows.push({ label: x.name, value: `${x.t30 == null ? '—' : x.t30.toFixed(2)} s / ${short}`, warn: x.tTarget == null });
    }
    rows.push({ section: 'Pull in the first 0.5 s (model: drive − resistance at a crawl)' });
    for (const x of per) rows.push({ label: x.name, value: vsModel(x.pull, x.pullModel, ' wu/s²', 0) });
    rows.push({ section: 'Braking to a stop from the speed reached' });
    for (const x of per) {
      rows.push({ label: x.name, value: Number.isFinite(x.dist) ? `${x.dist.toFixed(0)} wu from ${(x.vB * mph).toFixed(0)} mph  (model ${x.distModel.toFixed(0)})` : '—' });
    }
    rows.push({ section: 'Tyre grip (material × tyres)' });
    for (const x of per) rows.push({ label: x.name, value: x.grip.toFixed(2), help: 'Caps both drive and braking force on that surface.' });
    return rows;
  },
};

// Winding dirt track: a packed-dirt road (WIND_HALF wu either side of the centreline) through grass.
// Corners are arcs; `deg` > 0 turns right (heading grows toward +v). The driver follows the line by
// pure pursuit and plans each corner at WIND_PLAN_G g x the rig's effective handling there, braking
// with the planner's own decel; whenever it runs wide with full lock it trims that budget by 5%.
// The run drifts by the AI rule below; the ghost is the same driver without drifting.
const WIND_SEGS = [
  { len: 250 }, { R: 110, deg: 70 }, { len: 100 }, { R: 70, deg: -140 }, { len: 80 }, { R: 90, deg: 110 },
  { R: 55, deg: -60 }, { len: 60 }, { R: 140, deg: 20 }, { len: 150 }, { R: 45, deg: -80 }, { R: 45, deg: 80 }, { len: 250 },
];
const WIND_HALF = 24;
const WIND_STEP = 3;
const WIND_PLAN_G = 0.75;
const WIND_CELL = 16;
const windCache = new Map();

function windingTrack(scale) {
  const hit = windCache.get(scale);
  if (hit) return hit;
  const pts = [{ u: 0, v: 0, h: 0, k: 0 }];
  const corners = [];
  let u = 0;
  let v = 0;
  let h = 0;
  for (const seg of WIND_SEGS) {
    const R = seg.R ? seg.R * scale : Infinity;
    const len = seg.R ? R * Math.abs(seg.deg) * Math.PI / 180 : seg.len;
    const n = Math.max(1, Math.round(len / WIND_STEP));
    const ds = len / n;
    const k = seg.R ? Math.sign(seg.deg) / R : 0;
    const i0 = pts.length - 1;
    for (let j = 0; j < n; j++) {
      h += (k * ds) / 2;
      u += Math.cos(h) * ds;
      v += Math.sin(h) * ds;
      h += (k * ds) / 2;
      pts.push({ u, v, h, k });
    }
    if (seg.R) corners.push({ R, deg: seg.deg, i0, i1: pts.length - 1, u0: pts[i0].u, u1: u });
  }
  const key = (cu, cv) => (cu + 4096) * 8192 + (cv + 4096);
  const grid = new Map();
  pts.forEach((p, i) => {
    const kk = key(Math.floor(p.u / WIND_CELL), Math.floor(p.v / WIND_CELL));
    if (!grid.has(kk)) grid.set(kk, []);
    grid.get(kk).push(i);
  });
  /** Distance from (qu, qv) to the centreline, or Infinity beyond two cells. */
  const distTo = (qu, qv) => {
    const cu = Math.floor(qu / WIND_CELL);
    const cv = Math.floor(qv / WIND_CELL);
    let best = Infinity;
    for (let a = -2; a <= 2; a++) {
      for (let b = -2; b <= 2; b++) {
        const list = grid.get(key(cu + a, cv + b));
        if (!list) continue;
        for (const i of list) {
          const d = (pts[i].u - qu) ** 2 + (pts[i].v - qv) ** 2;
          if (d < best) best = d;
        }
      }
    }
    return Math.sqrt(best);
  };
  const track = { pts, corners, distTo, finishU: u };
  windCache.set(scale, track);
  return track;
}

const cornerName = (c, i) => `Corner ${i + 1}: ${c.deg > 0 ? 'right' : 'left'} ${Math.abs(c.deg)}°, R ${Math.round(c.R)}`;

// Drift rule, as the game AI has it (ai.js wantsDrift): a sharp corner ahead, heading error over
// DRIFT_ERR (FWD: DRIFT_ERR_FWD, it only drifts to rescue a corner), speed over DRIFT_MIN_SPEED,
// handling at least 0.5, rear brakes working and integrity above the AI's wear floor. While it may
// drift, the driver plans corners at DRIFT_PLAN x its grip budget (drifting turns harder).
const DRIFT_ERR = 0.18;
const DRIFT_ERR_FWD = 0.42;
const DRIFT_RELEASE_ERR = 0.08;
const DRIFT_MIN_SPEED = 78;
const DRIFT_SHARP_R = 130;
const DRIFT_PLAN = 1.3;

/** The AI's integrity floor for drifting: lift armour and the drift wear rate at this speed raise it. */
function driftFloor(P, spec, speed) {
  const liftArmor = clamp(spec.liftArmor ?? (spec.liftFactor ?? 0.5) * 0.78, 0, 0.92);
  const rate = P.computeDriftWearRate(spec.weightFactor ?? 1, speed, clamp(spec.wearArmor ?? 0, 0, 0.7));
  return clamp(Math.round(24 + (1 - liftArmor) * 26 + rate * 0.35), 28, 72);
}

function mayDrift(P, spec, r) {
  return !spec.rearBrakesBroken && (spec.handlingFactor ?? 1) >= 0.5 && r.integrity > driftFloor(P, spec, r.speed);
}

/** Winding-track driver; `drift` turns the AI drift rule on. */
function windingInput(drift) {
  return (r, t, st, ctx) => {
    const { P, S, spec } = ctx;
    const wt = windingTrack(ctx.knob);
    const u = r.x - 200; // STRIP_X0
    const v = r.y - 1000; // STRIP_Y0
    const fwd = r.vx * Math.cos(r.heading) + r.vy * Math.sin(r.heading);
    let bi = st.idx ?? 0;
    let best = Infinity;
    for (let j = Math.max(0, bi - 10); j < Math.min(wt.pts.length, bi + 80); j++) {
      const d = (wt.pts[j].u - u) ** 2 + (wt.pts[j].v - v) ** 2;
      if (d < best) { best = d; bi = j; }
    }
    st.idx = bi;
    const p = wt.pts[bi];
    const err = -(u - p.u) * Math.sin(p.h) + (v - p.v) * Math.cos(p.h); // + = toward +v
    const look = clamp(18 + 0.35 * fwd, 18, 70);
    const ahead = Math.round(look / WIND_STEP);
    const q = wt.pts[Math.min(wt.pts.length - 1, bi + ahead)];
    const headingErr = wrapAngle(Math.atan2(q.v - v, q.u - u) - r.heading);
    const steer = clamp(headingErr * 2.5, -1, 1);

    st.budget ??= 1;
    const wide = p.k !== 0 && -err * Math.sign(p.k) > 8;
    if (wide && Math.abs(steer) > 0.95 && t - (st.lastTrim ?? -1) > 0.25) {
      st.budget *= 0.95;
      st.lastTrim = t;
    }

    let sharp = false;
    for (let j = bi; j <= Math.min(wt.pts.length - 1, bi + ahead); j++) {
      if (Math.abs(wt.pts[j].k) * DRIFT_SHARP_R >= 1) { sharp = true; break; }
    }
    const canDrift = drift && !r.airborne && mayDrift(P, spec, r);
    const fwdDrive = spec.drivetrainMode === 'FWD';
    if (!canDrift || !sharp || r.speed < DRIFT_MIN_SPEED * 0.85) st.drifting = false;
    else if (st.drifting) st.drifting = Math.abs(headingErr) > DRIFT_RELEASE_ERR;
    else st.drifting = Math.abs(headingErr) > (fwdDrive ? DRIFT_ERR_FWD : DRIFT_ERR) && r.speed > DRIFT_MIN_SPEED;

    const effH = P.effectiveHandlingFor(spec, P.handlingSurfaceKind(S.DIRT_TRACK));
    const aLat = WIND_PLAN_G * P.GRAVITY * effH * st.budget * (canDrift && !fwdDrive ? DRIFT_PLAN : 1);
    const decel = 0.8 * Math.max(20, P.estimateBrakingDecel(spec, fwd, { surface: S.DIRT_TRACK }));
    const horizon = (fwd * fwd) / (2 * decel) + 60;
    let allowed = Infinity;
    for (let j = bi, dist = 0; j < wt.pts.length && dist < horizon; j++, dist += WIND_STEP) {
      const k = Math.abs(wt.pts[j].k);
      if (k < 1e-6) continue;
      allowed = Math.min(allowed, Math.sqrt(aLat / k + 2 * decel * dist));
    }
    const out = { steer, drift: Boolean(st.drifting) };
    if (fwd > allowed + 3) return { ...out, brake: clamp((fwd - allowed) / 20, 0.2, 1) };
    if (wide && Math.abs(steer) > 0.95) return { ...out, throttle: 0 };
    return { ...out, throttle: fwd < allowed - 2 ? 1 : cruise(r, allowed) };
  };
}

/** Finish time of a frame list on the winding track, or null. */
function windFinish(frames, length) {
  const end = frames[frames.length - 1];
  return end && end.u >= length ? end.t : null;
}

const windingScenario = {
  id: 'winding',
  label: 'Winding dirt track',
  blurb: 'A winding packed-dirt road lined with grass. The driver brakes for each corner at a speed planned from the rig\'s handling and drifts by the game AI\'s rule; the grey ghost drives the same line without drifting.',
  entryMph: 30,
  entryEditable: true,
  duration: 60,
  topView: true,
  knob: { label: 'Corner size', min: 0.6, max: 1.6, step: 0.1, value: 1, fmt: (v) => `${v.toFixed(1)}x` },
  course: ({ S, knob }) => {
    const wt = windingTrack(knob);
    return {
      surface: (u, v) => (wt.distTo(u, v) <= WIND_HALF ? S.DIRT_TRACK : S.GRASS),
      height: () => 0,
      length: wt.finishU,
      markers: wt.corners.map((c, i) => ({ u: c.u0, label: `C${i + 1}` })),
      path: wt.pts.filter((_, i) => i % 3 === 0),
      roadHalf: WIND_HALF,
      topSpan: 150,
      corners: wt.corners,
    };
  },
  input: windingInput(true),
  ghost: { label: 'grip only', input: windingInput(false) },
  until: (r, t, st) => {
    const fwd = r.vx * Math.cos(r.heading) + r.vy * Math.sin(r.heading);
    st.slow = fwd < 3 ? (st.slow || 0) + DT : 0;
    return st.slow > 2;
  },
  metrics(run, ctx) {
    const { P, S, spec, mph } = ctx;
    const c = run.course;
    const wt = windingTrack(ctx.knob);
    const f = run.frames;
    const end = f[f.length - 1];
    const finished = end && end.u >= c.length;
    const offTrack = f.filter((x) => x.surface !== S.DIRT_TRACK).length * DT;
    let maxErr = 0;
    for (const x of f) maxErr = Math.max(maxErr, wt.distTo(x.u, x.v));
    const effH = P.effectiveHandlingFor(spec, P.handlingSurfaceKind(S.DIRT_TRACK));
    const budget = run.driver.budget ?? 1;
    const aPlan = WIND_PLAN_G * P.GRAVITY * effH * budget;
    const ghostT = run.ghost ? windFinish(run.ghost.frames, c.length) : null;
    const driftT = f.filter((x) => x.drift).length * DT;
    const slides = f.filter((x, i) => x.drift && !(f[i - 1]?.drift)).length;
    const fwdDrive = spec.drivetrainMode === 'FWD';
    const may = !spec.rearBrakesBroken && (spec.handlingFactor ?? 1) >= 0.5;
    const rows = [
      { section: 'Run' },
      { label: 'Time to the finish', value: finished ? fmtS(end.t) : `did not finish (${end ? end.u.toFixed(0) : 0} / ${c.length.toFixed(0)} wu)`, strong: true, warn: !finished },
      { label: 'Average speed', value: end ? fmtMph(ctx, run.summary.distance / Math.max(1e-6, end.t)) : '—' },
      { label: 'Time off the road (grass)', value: `${offTrack.toFixed(2)} s`, warn: offTrack > 0 },
      { label: 'Widest off the centreline', value: `${Number.isFinite(maxErr) ? maxErr.toFixed(1) : `> ${2 * WIND_CELL}`} wu  (road edge ${WIND_HALF})`, warn: !(maxErr <= WIND_HALF) },
      { label: 'Corner budget the driver ended on', value: `${(aPlan / P.GRAVITY).toFixed(2)} g  (${pct(budget)} of plan)`, help: `Planned at ${WIND_PLAN_G} g x effective handling on dirt track (x${DRIFT_PLAN} while it may drift, not FWD), cut 5% each time it ran wide on full lock.` },
      { section: 'Drifting (AI rule)' },
      {
        label: 'Drift time',
        value: driftT > 0 ? `${driftT.toFixed(2)} s in ${slides} slide${slides === 1 ? '' : 's'}` : (may ? 'never drifted' : 'not allowed'),
        help: `Drifts with a corner tighter than R ${DRIFT_SHARP_R} ahead, heading error over ${DRIFT_ERR} rad (FWD ${DRIFT_ERR_FWD}), above ${(DRIFT_MIN_SPEED * mph).toFixed(0)} mph, handling >= 0.5, rear brakes working and integrity above the AI's wear floor.`,
      },
      {
        label: 'Integrity spent per second gained',
        value: finished && ghostT != null && ghostT > end.t && damageOf(run, 'drift') > 0
          ? `${(damageOf(run, 'drift') / (ghostT - end.t)).toFixed(1)}  (${damageOf(run, 'drift').toFixed(1)} drift wear)`
          : '—',
        help: 'Drift wear divided by the time drifting saved over the grip-only ghost.',
      },
      { label: 'Integrity floor for drifting', value: `${driftFloor(P, spec, DRIFT_MIN_SPEED)}+ at ${(DRIFT_MIN_SPEED * mph).toFixed(0)} mph`, help: 'The AI stops drifting below this: lift armour lowers it, faster drift wear raises it.' },
      {
        label: 'Grip-only time (ghost)',
        value: ghostT == null ? 'did not finish' : (finished ? `${fmtS(ghostT)}  (drifting ${end.t <= ghostT ? 'gains' : 'loses'} ${Math.abs(ghostT - end.t).toFixed(2)} s)` : fmtS(ghostT)),
        strong: true,
      },
      ...(fwdDrive ? [{ label: 'Front-wheel drive', value: 'drifts only to rescue a corner', help: 'FWD gets the smallest drift turn bonus and no drift exit boost.' }] : []),
      { section: 'Slowest speed in each corner (plan: corner budget at the end)' },
    ];
    c.corners.forEach((cn, i) => {
      const inside = f.filter((x) => x.u >= cn.u0 && x.u <= cn.u1);
      const vMin = inside.length ? Math.min(...inside.map((x) => x.fwd)) : NaN;
      const drifted = inside.some((x) => x.drift) ? ', drifted' : '';
      rows.push({ label: cornerName(cn, i), value: Number.isFinite(vMin) ? `${(vMin * mph).toFixed(0)} mph  (plan ${(Math.sqrt(aPlan * cn.R) * mph).toFixed(0)}${drifted})` : '—' });
    });
    rows.push({ section: 'Rig on dirt track' });
    rows.push({ label: 'Effective handling', value: effH.toFixed(2), help: 'effectiveHandlingFor on dirt track: pavement handling scaled by grip, never worse than loose dirt.' });
    rows.push({ label: 'Tyre grip (track / grass)', value: `${(P.materialFor(S.DIRT_TRACK).grip * P.mechGripFor(spec, S.DIRT_TRACK)).toFixed(2)} / ${(P.materialFor(S.GRASS).grip * P.mechGripFor(spec, S.GRASS)).toFixed(2)}` });
    rows.push({ label: 'Braking decel at 50 mph (model)', value: `${P.estimateBrakingDecel(spec, 50 / mph, { surface: S.DIRT_TRACK }).toFixed(0)} wu/s²` });
    return rows;
  },
};

export const SCENARIOS = [
  // -------------------------------------------------------------------------------------------
  {
    id: 'launch',
    label: 'Launch from rest',
    blurb: 'Full throttle from a standstill on flat dry pavement.',
    entryMph: 0,
    entryEditable: false,
    duration: 14,
    course: ({ S }) => ({ ...flat(S), length: 4200, markers: [] }),
    input: (r) => ({ throttle: 1, steer: laneKeep(r) }),
    metrics(run, ctx) {
      const f = run.frames;
      const { spec, mph } = ctx;
      const t30 = timeToSpeed(f, 30 / mph);
      const t60 = timeToSpeed(f, 60 / mph);
      const at5 = frameAtT(f, 5);
      const early = frameAtT(f, 0.5);
      const reached = Math.max(...f.map((x) => x.fwd));
      return [
        { section: 'Launch' },
        { label: '0-30 mph', value: fmtS(t30), strong: true },
        { label: '0-60 mph', value: fmtS(t60), strong: true },
        { label: 'Speed after 5 s', value: fmtMph(ctx, at5?.fwd) },
        { label: 'Pull in the first 0.5 s', value: vsModel(early ? early.fwd / 0.5 : NaN, spec.accel, ' wu/s²', 0), help: 'Model: the garage launch figure (traction-capped 1st gear).' },
        { label: 'Top speed reached', value: vsModel(reached * mph, (spec.gearedTopSpeed ?? NaN) * mph, ' mph'), help: 'Model: geared top speed. 14 s may not be long enough to reach it.' },
      ];
    },
  },
  // -------------------------------------------------------------------------------------------
  {
    id: 'brake',
    label: 'Braking from speed',
    blurb: 'Full brake pedal from the entry speed to a stop on dry pavement.',
    entryMph: 60,
    entryEditable: true,
    duration: 10,
    course: ({ S }) => ({ ...flat(S), length: 3000 }),
    input: (r) => ({ brake: 1, steer: laneKeep(r) }),
    until: (r) => (r.vx * Math.cos(r.heading) + r.vy * Math.sin(r.heading)) < 0.5,
    tail: 0.3,
    metrics(run, ctx) {
      const { P, spec, mph, entryMph } = ctx;
      const v0 = entryMph / mph;
      const stop = run.frames.find((x) => x.fwd < 0.5) || run.frames[run.frames.length - 1];
      const { d: dModel, t: tModel } = modelStop(P, spec, v0, ctx.S.PAVEMENT);
      const dist = stop ? stop.u : NaN;
      return [
        { section: 'Braking' },
        { label: 'Stopping distance', value: vsModel(dist, dModel, ' wu', 0), strong: true },
        { label: 'Stopping time', value: vsModel(stop ? stop.t : NaN, tModel, ' s', 2) },
        { label: 'Average decel', value: `${(v0 * v0 / (2 * Math.max(1e-6, dist))).toFixed(0)} wu/s²` },
        { label: 'Decel at entry speed (model)', value: `${P.estimateBrakingDecel(spec, v0).toFixed(0)} wu/s²`, help: 'estimateBrakingDecel: front brakes (grip-limited), engine braking, rolling and aero.' },
        { label: 'Front / rear brake factor', value: `${(spec.frontBrakeFactor ?? 1).toFixed(2)} / ${(spec.rearBrakeFactor ?? 1).toFixed(2)}` },
      ];
    },
  },
  // -------------------------------------------------------------------------------------------
  tractionScenario,
  // -------------------------------------------------------------------------------------------
  {
    id: 'grade',
    label: 'Gradual grades (down and up)',
    blurb: 'Full throttle down gentle descents (5-20%), brake back to the entry speed on the flat, then steeper and steeper climbs until the car stalls. Pavement is the baseline.',
    choices: [CLIMB_SURFACES],
    entryMph: 40,
    entryEditable: true,
    duration: 50,
    knob: { label: 'Steepest climb', min: 0.2, max: 0.8, step: 0.05, value: 0.5, fmt: (v) => pct(v) },
    course: ({ S, pg, knob, choice }) => {
      const SEG = 220;
      const descents = [0.05, 0.1, 0.15, 0.2];
      const grades = [];
      for (let g = 0.05; g <= knob + 1e-9; g += 0.05) grades.push(Math.round(g * 100) / 100);
      const segs = [[200, 0]];
      const markers = [];
      let u = 200;
      for (const g of descents) {
        markers.push({ u: u + 20, label: `-${pct(g)}` });
        segs.push([SEG, -g]);
        u += SEG;
      }
      const descEnd = u;
      markers.push({ u: u + 20, label: 'FLAT' });
      segs.push([600, 0]);
      u += 600;
      const climbStart = u;
      for (const g of grades) {
        markers.push({ u: u + 20, label: pct(g) });
        segs.push([SEG, g]);
        u += SEG;
      }
      segs.push([200, 0]);
      const prof = pg.gradeProfile(segs, 30);
      // Start high enough that the bottom of the descents sits at height 0.
      const drop = descents.reduce((a, g) => a + g * SEG, 0);
      return {
        surface: () => S[choice.surface], height: (x) => prof(x) + drop, length: u + 180, markers,
        descents, grades, descStart: 200, descEnd, climbStart, segLen: SEG,
      };
    },
    input: (r, t, st, ctx) => {
      const u = r.x - 200; // STRIP_X0
      const descEnd = 200 + 4 * 220;
      if (u > descEnd && u < descEnd + 600) {
        // Settle on the flat: brake down to the entry speed, then hold it.
        const fwd = r.vx * Math.cos(r.heading) + r.vy * Math.sin(r.heading);
        const target = ctx.entryMph / ctx.mph;
        if (fwd > target + 2) return { brake: clamp((fwd - target) / 25, 0.2, 1), steer: laneKeep(r) };
        return { throttle: cruise(r, target), steer: laneKeep(r) };
      }
      return { throttle: 1, steer: laneKeep(r), toggle4wd: engage4wd(r, ctx) };
    },
    until: (r, t, st) => {
      const fwd = forwardSpeed(r);
      st.slow = fwd < 3 ? (st.slow || 0) + DT : 0;
      return st.slow > 1.2;
    },
    metrics(run, ctx) {
      const { route, spec, S } = ctx;
      const surface = S[ctx.choice.surface];
      const c = run.course;
      const rows = [{ section: `Downhill: speed at the end of each ${c.segLen} wu step (model: speed it could reach)` }];
      for (let i = 0; i < c.descents.length; i++) {
        const g = c.descents[i];
        const f = frameAtU(run.frames, c.descStart + (i + 1) * c.segLen - 20);
        const model = route.sustainedSpeed(spec, surface, -g) * ctx.mph;
        rows.push({ label: `-${pct(g)} grade`, value: f ? `${(f.fwd * ctx.mph).toFixed(0)} mph  (model ${model.toFixed(0)} mph)` : '—' });
      }
      const down = run.frames.filter((x) => x.u >= c.descStart && x.u < c.descEnd);
      const peak = down.length ? Math.max(...down.map((x) => x.fwd)) : NaN;
      rows.push({ label: 'Peak speed downhill', value: vsModel(peak * ctx.mph, (spec.gearedTopSpeed ?? NaN) * ctx.mph, ' mph', 0), strong: true, help: 'Model: geared top speed on the flat. Gravity can carry the car past it; the steps are short, so it rarely reaches the downhill sustained speed.' });
      const settled = frameAtU(run.frames, c.climbStart - 10);
      rows.push({ label: 'Speed into the climbs', value: fmtMph(ctx, settled?.fwd), help: 'After braking back to the entry speed on the flat.' });
      rows.push({ section: `Uphill: speed at the end of each ${c.segLen} wu step (model: speed it could sustain)` });
      let stall = null;
      for (let i = 0; i < c.grades.length; i++) {
        const g = c.grades[i];
        const uEnd = c.climbStart + (i + 1) * c.segLen - 20;
        const f = frameAtU(run.frames, uEnd);
        const model = route.sustainedSpeed(spec, surface, g) * ctx.mph;
        if (!f) {
          if (stall == null) stall = g;
          rows.push({ label: `${pct(g)} grade`, value: `stalled  (model ${model.toFixed(0)} mph)`, warn: true });
        } else {
          rows.push({ label: `${pct(g)} grade`, value: `${(f.fwd * ctx.mph).toFixed(0)} mph  (model ${model.toFixed(0)} mph)` });
        }
      }
      rows.push({ section: 'Climb limit' });
      rows.push({ label: 'Stalled on', value: stall == null ? 'none (climbed everything)' : `${pct(stall)} grade`, strong: true });
      rows.push({ label: 'Max climb (model)', value: pct(route.maxClimbGrade(spec, surface)), help: 'maxClimbGrade: steepest grade the car pulls up from a crawl.' });
      rows.push({ label: 'Rolled back', value: `${rollbackOf(run.frames).back.toFixed(1)} wu by the end of the run` });
      return rows;
    },
  },
  // -------------------------------------------------------------------------------------------
  {
    id: 'climb',
    label: 'One climb: standing start or run-up',
    blurb: 'Full throttle at a single grade: from rest on the slope (entry speed 0) or with a run at it. The throttle stays down after a stall, so a car that runs out of grip shows its rollback.',
    choices: [
      { ...CLIMB_SURFACES, value: 'DIRT' },
      { key: 'pitch', label: 'Pitch', value: '500', options: [{ value: '60', label: 'Short (60 wu)' }, { value: '500', label: 'Long (500 wu)' }] },
    ],
    entryMph: 0,
    entryMin: 0,
    entryEditable: true,
    duration: 30,
    knob: { label: 'Grade', min: 0.1, max: 0.8, step: 0.05, value: 0.4, fmt: (v) => pct(v) },
    course: ({ S, pg, knob, choice, entryMph }) => {
      const foot = 600; // flat behind the climb for a car that rolls all the way back
      const len = Number(choice.pitch);
      const prof = pg.gradeProfile([[foot, 0], [len, knob], [400, 0]], 30);
      return {
        surface: () => S[choice.surface], height: prof, length: foot + len + 120,
        startU: entryMph > 0 ? foot - 30 : foot + 25,
        markers: [{ u: foot, label: pct(knob) }, { u: foot + len, label: 'TOP' }],
        foot, top: foot + len, grade: knob,
      };
    },
    input: (r, t, st, ctx) => ({ throttle: 1, steer: laneKeep(r), toggle4wd: engage4wd(r, ctx) }),
    // Four seconds after the car stops climbing is long enough to see it hold or roll back.
    until: (r, t, st) => {
      st.stalled = t > 0.5 && forwardSpeed(r) < 1 ? (st.stalled || 0) + DT : 0;
      return st.stalled > 4;
    },
    metrics(run, ctx) {
      const { route, spec, S, P } = ctx;
      const surface = S[ctx.choice.surface];
      const c = run.course;
      const f = run.frames;
      const roll = rollbackOf(f);
      const top = frameAtU(f, c.top);
      const stall = top ? null : f.find((x) => x.t > 0.5 && x.fwd < 1);
      const held = route.sustainedSpeed(spec, surface, c.grade);
      return [
        { section: `${climbSurfaceName(ctx)}, ${pct(c.grade)} for ${c.top - c.foot} wu` },
        { label: 'Result', value: top ? 'climbed it' : 'did not reach the top', strong: true, warn: !top },
        { label: 'Speed at the top', value: top ? `${(top.fwd * ctx.mph).toFixed(0)} mph  (model holds ${(held * ctx.mph).toFixed(0)} mph)` : '—' },
        { label: 'Got up the pitch', value: `${clamp(roll.far - c.foot, 0, c.top - c.foot).toFixed(0)} wu` },
        { label: 'Stopped climbing after', value: stall ? fmtS(stall.t) : '—' },
        { label: 'Rolled back', value: `${roll.back.toFixed(1)} wu, up to ${(roll.speed * ctx.mph).toFixed(0)} mph`, warn: roll.back > 5 },
        { section: 'Climb limit (model)' },
        { label: 'Max climb from a crawl', value: pct(route.maxClimbGrade(spec, surface)), help: 'maxClimbGrade: steepest grade the car pulls up from a crawl.' },
        { label: 'Drive traction left on this grade', value: pct(P.climbTraction(P.materialFor(surface), c.grade)), help: 'climbTraction: loose ground gives way under the driven tyres on steep climbs.' },
      ];
    },
  },
  // -------------------------------------------------------------------------------------------
  {
    id: 'surfaces',
    label: 'Pavement → dirt → pavement',
    blurb: 'Full throttle across a band of loose dirt and back onto pavement.',
    entryMph: 50,
    entryEditable: true,
    duration: 20,
    course: ({ S }) => ({
      surface: (u) => (u >= 500 && u < 1200 ? S.DIRT : S.PAVEMENT),
      height: () => 0,
      length: 2000,
      markers: [{ u: 0, label: 'PAVEMENT' }, { u: 500, label: 'DIRT' }, { u: 1200, label: 'PAVEMENT' }],
      bands: [[500, 1200]],
    }),
    input: (r) => ({ throttle: 1, steer: laneKeep(r) }),
    metrics(run, ctx) {
      const { P, spec, S, route } = ctx;
      const f = run.frames;
      const inBand = f.filter((x) => x.u >= 500 && x.u < 1200);
      const before = frameAtU(f, 495);
      const after = frameAtU(f, 1200);
      const end = f[f.length - 1];
      const avg = (arr) => arr.reduce((a, x) => a + x.fwd, 0) / Math.max(1, arr.length);
      const matP = P.MATERIALS.PAVEMENT;
      const matD = P.materialFor(S.DIRT);
      return [
        { section: 'Surface change' },
        { label: 'Speed entering dirt', value: fmtMph(ctx, before?.fwd) },
        { label: 'Average speed on dirt', value: fmtMph(ctx, avg(inBand)), strong: true },
        { label: 'Speed leaving dirt', value: fmtMph(ctx, after?.fwd) },
        { label: 'Speed at the end', value: fmtMph(ctx, end?.fwd) },
        { label: 'Cruise on dirt (model)', value: `${(route.sustainedSpeed(spec, S.DIRT, 0) * ctx.mph).toFixed(0)} mph` },
        { label: 'Tyre grip paved / dirt', value: `${(matP.grip * P.mechGripFor(spec, S.PAVEMENT)).toFixed(2)} / ${(matD.grip * P.mechGripFor(spec, S.DIRT)).toFixed(2)}`, help: 'Material grip x the tyres\' grip multiplier for that material.' },
        { label: 'Dirt abrasion damage', value: damageOf(run, 'abrasion').toFixed(2) },
      ];
    },
  },
  // -------------------------------------------------------------------------------------------
  {
    id: 'drift',
    label: 'Drifting',
    blurb: 'Straight at speed, then 3 s of drift (handbrake) held with full lock, then straighten.',
    entryMph: 60,
    entryEditable: true,
    duration: 6,
    topView: true,
    course: ({ S }) => ({ ...flat(S), length: 4000 }),
    input: (r, t) => {
      if (t < 0.5) return { throttle: 1, steer: laneKeep(r) };
      if (t < 3.5) return { throttle: 1, drift: true, steer: 0.85 };
      return { throttle: 1, steer: 0 };
    },
    metrics(run, ctx) {
      const { P, spec, mph, entryMph } = ctx;
      const f = run.frames;
      const drifting = f.filter((x) => x.t > 0.5 && x.t <= 3.5);
      const a = drifting[0];
      const b = drifting[drifting.length - 1];
      let maxSlip = 0;
      for (const x of drifting) {
        if (x.speed < 5) continue;
        let d = x.velDir - x.heading;
        while (d > Math.PI) d -= TAU;
        while (d < -Math.PI) d += TAU;
        maxSlip = Math.max(maxSlip, Math.abs(d));
      }
      const wear = damageOf(run, 'drift');
      const dur = drifting.length * DT;
      // Front-wheel drive drifts at 0.45x wear (the racer step's own multiplier).
      const driveMult = spec.drivetrainMode === 'FWD' ? 0.45 : 1;
      let modelWear = 0;
      for (const x of drifting) if (!x.air) modelWear += P.computeDriftWearRate(spec.weightFactor, x.speed, spec.wearArmor ?? 0) * driveMult * DT;
      return [
        { section: 'Drift' },
        { label: 'Drift wear (3 s)', value: vsModel(wear, modelWear, '', 2), strong: true, help: 'Model: 9/s x (weight/0.72)^1.7 x speed scale (25-110 wu/s) x (1 - wear armour), x0.45 for FWD, over the speeds the car had.' },
        { label: 'Wear rate at entry speed', value: `${(P.computeDriftWearRate(spec.weightFactor, entryMph / mph, spec.wearArmor ?? 0) * driveMult).toFixed(2)}/s` },
        { label: 'Heading change', value: a && b ? `${((b.heading - a.heading) * 180 / Math.PI).toFixed(0)}°` : '—' },
        { label: 'Average yaw rate', value: a && b ? `${(((b.heading - a.heading) * 180 / Math.PI) / Math.max(1e-6, dur)).toFixed(0)} °/s` : '—' },
        { label: 'Max slip angle', value: `${(maxSlip * 180 / Math.PI).toFixed(0)}°` },
        { label: 'Speed in / out', value: a && b ? `${(a.speed * mph).toFixed(0)} → ${(b.speed * mph).toFixed(0)} mph` : '—' },
      ];
    },
  },
  handlingScenario('handling-pavement', 'PAVEMENT', 'pavement'),
  handlingScenario('handling-dirt', 'DIRT', 'dirt'),
  handlingScenario('handling-mud', 'MUD', 'mud', 10),
  windingScenario,
  // -------------------------------------------------------------------------------------------
  {
    id: 'boost',
    label: 'Boost drain',
    blurb: 'Full throttle with boost held until it cuts out. The ghost car runs without boost.',
    entryMph: 30,
    entryEditable: true,
    duration: 8,
    course: ({ S }) => ({ ...flat(S), length: 6000 }),
    input: (r) => ({ throttle: 1, boost: true, steer: laneKeep(r) }),
    ghost: { label: 'no boost', input: (r) => ({ throttle: 1, steer: laneKeep(r) }) },
    metrics(run, ctx) {
      const { P, spec } = ctx;
      const f = run.frames;
      const boosting = f.filter((x) => x.boost);
      const tBoost = boosting.length * DT;
      const drain = damageOf(run, 'boost');
      const cut = f.find((x, i) => i > 0 && f[i - 1].boost && !x.boost);
      const end = f[f.length - 1];
      const gEnd = run.ghost ? run.ghost.frames[run.ghost.frames.length - 1] : null;
      const at3 = frameAtT(f, 3);
      const g3 = run.ghost ? frameAtT(run.ghost.frames, 3) : null;
      return [
        { section: 'Boost' },
        { label: 'Drain rate', value: vsModel(drain / Math.max(1e-6, tBoost), P.MANUAL_BOOST_WEAR_RATE * (1 - (spec.wearArmor ?? 0)), '/s', 2), strong: true, help: 'Model: 17.85 integrity/s x (1 - wear armour) (a part hook may change it).' },
        { label: 'Boost time until cut-out', value: cut ? `${cut.t.toFixed(2)} s (integrity ${cut.integ.toFixed(1)})` : `${tBoost.toFixed(2)} s (still boosting)` },
        { label: 'Integrity burned', value: drain.toFixed(1) },
        { label: 'Speed at 3 s: boost / none', value: at3 && g3 ? `${(at3.fwd * ctx.mph).toFixed(0)} / ${(g3.fwd * ctx.mph).toFixed(0)} mph` : '—' },
        { label: 'Distance gained over the run', value: end && gEnd ? `${(end.u - gEnd.u).toFixed(0)} wu` : '—' },
      ];
    },
  },
  // -------------------------------------------------------------------------------------------
  {
    id: 'moguls',
    label: 'Moguls',
    blurb: 'A field of rolling dirt moguls (45 wu apart) at a held speed.',
    entryMph: 45,
    entryEditable: true,
    duration: 30,
    knob: { label: 'Mogul height', min: 1, max: 8, step: 0.5, value: 4, fmt: (v) => `${v} wu` },
    course: ({ S, knob }) => ({
      surface: () => S.DIRT,
      height: (u, v) => (u < 100 || u > 1500 ? 0 : (knob / 2) * (1 + Math.sin((TAU * (u - 100)) / 45) * Math.cos((TAU * v) / 90)) * smooth01((u - 100) / 30) * smooth01((1500 - u) / 30)),
      length: 1650,
      markers: [{ u: 100, label: 'MOGULS' }, { u: 1500, label: 'END' }],
    }),
    input: (r, t, st, ctx) => ({ throttle: cruise(r, ctx.entryMph / ctx.mph), steer: laneKeep(r) }),
    metrics: (run, ctx) => roughMetrics(run, ctx),
  },
  // -------------------------------------------------------------------------------------------
  {
    id: 'rough',
    label: 'Very rough terrain',
    blurb: 'Band-limited noise on dirt (ruts, rocks, holes) at a held speed.',
    entryMph: 40,
    entryEditable: true,
    duration: 30,
    knob: { label: 'Roughness amplitude', min: 0.5, max: 6, step: 0.5, value: 3.5, fmt: (v) => `${v} wu` },
    course: ({ S, pg, knob }) => ({
      surface: () => S.DIRT,
      height: (u, v) => (u < 100 || u > 1500 ? 0 : pg.bandNoise(u, v, knob, 22) * smooth01((u - 100) / 30) * smooth01((1500 - u) / 30)),
      length: 1650,
      markers: [{ u: 100, label: 'ROUGH' }, { u: 1500, label: 'END' }],
    }),
    input: (r, t, st, ctx) => ({ throttle: cruise(r, ctx.entryMph / ctx.mph), steer: laneKeep(r) }),
    metrics: (run, ctx) => roughMetrics(run, ctx),
  },
  // -------------------------------------------------------------------------------------------
  {
    id: 'crest',
    label: 'Airborne over a crest',
    blurb: 'A paved crest (radius 150 wu) at a held speed: does the car stay down, and how does it land?',
    entryMph: 75,
    entryEditable: true,
    duration: 12,
    knob: { label: 'Crest height', min: 2, max: 20, step: 1, value: 10, fmt: (v) => `${v} wu` },
    course: ({ S, knob }) => {
      const R = 150;
      const len = 4 * Math.sqrt(R * knob);
      const uc = 400 + len / 2;
      return {
        surface: () => S.PAVEMENT,
        height: (u) => crest(u - uc, R, knob),
        length: 400 + len + 700,
        markers: [{ u: uc, label: `CREST R${R}` }],
        crestR: R,
        crestU: uc,
      };
    },
    input: (r, t, st, ctx) => ({ throttle: cruise(r, ctx.entryMph / ctx.mph), steer: laneKeep(r) }),
    metrics(run, ctx) {
      const { mods } = ctx;
      const hold = mods.readout.crestHoldSpeed(ctx.spec, run.course.crestR);
      const top = frameAtU(run.frames, run.course.crestU);
      return [
        { section: 'Crest' },
        { label: 'Speed at the top', value: fmtMph(ctx, top?.fwd) },
        { label: 'Crest hold speed (model)', value: Number.isFinite(hold) ? fmtMph(ctx, hold) : 'never leaves', help: 'Above this the crest\'s v²/R beats gravity + downforce and the car lifts off.' },
        ...flightRows(run, ctx),
      ];
    },
  },
  // -------------------------------------------------------------------------------------------
  {
    id: 'drop',
    label: 'Hard landing (drop)',
    blurb: 'Drive off a ledge onto flat pavement below.',
    entryMph: 50,
    entryEditable: true,
    duration: 8,
    knob: { label: 'Drop height', min: 4, max: 60, step: 2, value: 24, fmt: (v) => `${v} wu` },
    course: ({ S, knob }) => ({
      surface: () => S.PAVEMENT,
      height: (u) => (u < 300 ? knob : 0),
      length: 1200,
      markers: [{ u: 300, label: `DROP ${knob} wu` }],
    }),
    input: (r, t, st, ctx) => ({ throttle: cruise(r, ctx.entryMph / ctx.mph), steer: laneKeep(r) }),
    metrics: (run, ctx) => [{ section: 'Drop' }, { label: 'Drop height', value: `${ctx.knob} wu` }, ...flightRows(run, ctx)],
  },
  // -------------------------------------------------------------------------------------------
  {
    id: 'wall',
    label: 'Hitting a wall',
    blurb: 'Straight into a barrier wall (7.5 wu tall) at the entry speed.',
    entryMph: 50,
    entryEditable: true,
    duration: 3,
    course: ({ S }) => ({
      surface: (u) => (u >= 409 ? S.OUT_OF_BOUNDS : u >= 400 ? S.WALL : S.PAVEMENT),
      height: (u) => (u >= 400 && u < 409 ? 7.5 : 0),
      length: 0,
      startU: 100,
      wall: { u0: 400, u1: 409, h: 7.5 },
      markers: [{ u: 400, label: 'WALL' }],
    }),
    input: (r, t, st, ctx) => ({ throttle: t < 0.05 || !st.hit ? cruise(r, ctx.entryMph / ctx.mph) : 0, steer: 0 }),
    until: (r, t, st) => {
      if (!st.hit && r.collisionDamageCooldown > 0) st.hit = t;
      return st.hit && t - st.hit > 1.2;
    },
    metrics(run, ctx) {
      const hit = run.events.damage.find((d) => d.cause === 'wall' || d.cause === 'flank');
      const pre = hit ? frameAtT(run.frames, hit.t - DT) : null;
      const post = hit ? frameAtT(run.frames, hit.t + 0.25) : null;
      const dmg = damageOf(run, ['wall', 'flank']);
      return [
        { section: 'Wall impact' },
        { label: 'Impact speed', value: pre ? fmtMph(ctx, pre.speed) : 'no contact' },
        { label: 'Impact damage', value: dmg.toFixed(2), strong: true, warn: dmg > 10 },
        { label: 'What hit', value: hit ? (hit.cause === 'wall' ? 'barrier wall' : 'face (ground too steep to climb)') : '—' },
        { label: 'Rebound speed (0.25 s later)', value: post ? fmtMph(ctx, post.speed) : '—' },
        { label: 'Impact armour', value: pct(ctx.spec.impactArmor ?? 0), help: 'Wall damage = 6 x weight^1.35 x speed factor x (1 - impact armour).' },
      ];
    },
  },
  // -------------------------------------------------------------------------------------------
  {
    id: 'boulder',
    label: 'Hitting a boulder',
    blurb: 'Straight into a loose boulder sitting on the road.',
    entryMph: 50,
    entryEditable: true,
    duration: 3.5,
    knob: { label: 'Boulder size', min: 0.55, max: 1.55, step: 0.05, value: 1.0, fmt: (v) => `${v.toFixed(2)} (${v < 0.8 ? 'rock' : v < 1.25 ? 'boulder' : 'massive'})` },
    course: ({ S, knob }) => ({
      ...flat(S),
      length: 1600,
      boulders: [{ u: 400, v: 0, size: knob }],
      markers: [{ u: 400, label: 'BOULDER' }],
    }),
    input: (r, t, st, ctx) => ({ throttle: cruise(r, ctx.entryMph / ctx.mph), steer: laneKeep(r) }),
    metrics(run, ctx) {
      const { P, spec } = ctx;
      const hit = run.events.damage.find((d) => d.cause === 'boulder');
      const hitIdx = run.frames.findIndex((x) => x.boulders[0]?.hit);
      const pre = hitIdx > 0 ? run.frames[hitIdx - 1] : null;
      const post = hitIdx >= 0 ? frameAtT(run.frames, run.frames[hitIdx].t + 0.2) : null;
      const size = ctx.knob;
      const weight = 0.35 + 1.7 * size ** 2.35;
      const model = pre ? P.boulderImpactDamage(spec, weight, pre.speed) : NaN;
      const last = run.frames[run.frames.length - 1]?.boulders[0];
      return [
        { section: 'Boulder impact' },
        { label: 'Impact speed', value: pre ? fmtMph(ctx, pre.speed) : 'missed' },
        { label: 'Impact damage', value: vsModel(hit ? hit.amount : 0, model, '', 2), strong: true, help: 'Model: boulderImpactDamage(spec, boulder weight, impact speed) - what the AI prices boulders with.' },
        { label: 'Boulder weight vs car', value: `${weight.toFixed(2)} vs ${(spec.weightFactor ?? 1).toFixed(2)}` },
        { label: 'Speed 0.2 s after', value: post ? fmtMph(ctx, post.speed) : '—' },
        { label: 'Boulder punted', value: last ? `${(last.u - 400).toFixed(0)} wu` : '—' },
      ];
    },
  },
];

/** Shared rows for terrain that works the suspension (moguls, rough ground). */
function roughMetrics(run, ctx) {
  const { P, spec } = ctx;
  const lift = clamp(spec.liftFactor ?? 0.5, 0, P.LIFT_FACTOR_MAX);
  const f = run.frames.filter((x) => x.u > 100 && x.u < 1500);
  const dur = f.length * DT;
  const peak = Math.max(0, ...f.map((x) => Math.max(x.compF, x.compR)));
  const cap = P.bottomOutCapacity(lift);
  const bottomTicks = f.filter((x) => Math.max(x.compF, x.compR) > cap).length;
  const air = f.filter((x) => x.air).length * DT;
  const avgSpeed = f.reduce((a, x) => a + x.fwd, 0) / Math.max(1, f.length);
  const roughMean = f.reduce((a, x) => a + x.rough, 0) / Math.max(1, f.length);
  const geo = damageOf(run, ['rough', 'bottomOut', 'scrape', 'landing', 'flank', 'abrasion']);
  return [
    { section: 'Suspension' },
    { label: 'Peak axle compression', value: `${(peak / P.GRAVITY).toFixed(2)} g  (bottom-out at ${(cap / P.GRAVITY).toFixed(2)} g)`, warn: peak > cap },
    { label: 'Time bottomed out', value: `${(bottomTicks * DT).toFixed(2)} s` },
    { label: 'Footprint roughness (mean)', value: `${roughMean.toFixed(2)} wu  (absorbs ${P.roughAbsorb(lift).toFixed(2)})`, warn: roughMean > P.roughAbsorb(lift) },
    { label: 'Time airborne', value: `${air.toFixed(2)} s over ${run.events.launches.length} hop(s)` },
    { label: 'Average speed', value: fmtMph(ctx, avgSpeed) },
    { section: 'Wear over the section' },
    { label: 'Bottom-out damage', value: damageOf(run, 'bottomOut').toFixed(2) },
    { label: 'Rough-ground damage', value: damageOf(run, 'rough').toFixed(2) },
    { label: 'Belly scrape damage', value: damageOf(run, 'scrape').toFixed(2) },
    { label: 'Face / flank damage', value: damageOf(run, 'flank').toFixed(2) },
    { label: 'Landing damage', value: damageOf(run, 'landing').toFixed(2) },
    { label: 'Surface abrasion', value: damageOf(run, 'abrasion').toFixed(2) },
    { label: 'Terrain wear rate', value: `${(geo / Math.max(1e-6, dur)).toFixed(2)} integrity/s`, strong: true },
  ];
}

/** Shared rows for a flight: air time, distance, landing, measured against the shared predictor. */
function flightRows(run, ctx) {
  const { P, spec } = ctx;
  const lift = clamp(spec.liftFactor ?? 0.5, 0, P.LIFT_FACTOR_MAX);
  const travel = P.mechOf(spec, 'travel');
  const safe = P.landingSafeSpeed(lift, travel);
  const launch = run.events.launches[0];
  if (!launch) {
    return [{ section: 'Flight' }, { label: 'Airborne', value: 'no: stayed on the ground', strong: true }];
  }
  const land = run.events.landings.find((l) => l.t > launch.t) || null;
  const pred = launch.predicted;
  const fl = run.frames.filter((x) => x.t > launch.t && (!land || x.t <= land.t + DT));
  const peak = Math.max(0, ...fl.map((x) => x.z - x.g));
  const before = frameAtT(run.frames, launch.t - DT);
  const after = land ? frameAtT(run.frames, land.t + 0.1) : null;
  const dmgModel = land ? P.landingDamage(land.impact, lift, 1 - (spec.impactArmor ?? 0), travel) : NaN;
  const dmg = land ? damageOf(run, 'landing', land.t - 0.05, land.t + 0.05) : 0;
  return [
    { section: 'Flight (measured vs predictFlight from the release)' },
    { label: 'Launch speed', value: fmtMph(ctx, launch.speed) },
    { label: 'Air time', value: land ? vsModel(land.airTime, pred.t, ' s', 2) : 'still flying', strong: true },
    { label: 'Distance', value: land ? vsModel(land.u - launch.u, pred.distance, ' wu', 0) : '—' },
    { label: 'Peak height above ground', value: `${peak.toFixed(1)} wu` },
    { section: 'Landing' },
    { label: 'Impact speed (normal)', value: land ? vsModel(land.impact, pred.impact, ' wu/s', 0) : '—', warn: land && land.impact > safe },
    { label: 'Safe landing speed', value: `${safe.toFixed(0)} wu/s  (45 + 20 x Lift ${lift.toFixed(2)} + travel ${travel.toFixed(0)})` },
    { label: 'Landing damage', value: land ? vsModel(dmg, dmgModel, '', 2) : '—', strong: true, warn: dmg > 5, help: '0.012 x (impact - safe)² x (1 - impact armour).' },
    { label: 'Speed before / after landing', value: before && after ? `${(before.speed * ctx.mph).toFixed(0)} → ${(after.speed * ctx.mph).toFixed(0)} mph` : '—' },
  ];
}

export const SCENARIO_BY_ID = Object.fromEntries(SCENARIOS.map((s) => [s.id, s]));
