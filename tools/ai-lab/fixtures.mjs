// In-memory fixture courses for the AI behaviour suite (tools/test-ai-behavior.mjs) and ai-lab.
//
// Each course is a closed loop (and optionally a branch) rasterized straight into surface and height
// buffers, so a fixture is exactly the ground it describes: no PNGs, no map editor. A `paint`
// callback decides the surface and height at every (route point, lateral) inside the walls.

import { Track } from '../../public/src/track.js';
import { SURFACE_TYPES, SURFACE_COLORS, buildTrackSpline, buildBranchSpline, getBranchTerrainMix } from '../../public/src/track-data.js';

export const FIXTURE_SIZE = 1024;

const S = SURFACE_TYPES;

/** Stadium loop: two straights joined by half circles, clockwise on screen (x right, y down). */
export function stadiumPoints({ cx = 512, cy = 512, half = 250, radius = 170, arcSteps = 6, straightSteps = 4 } = {}) {
  const pts = [];
  // Integer step counts: a float loop bound can add a duplicate point where an arc meets a
  // straight, and a doubled control point puts a cusp in the spline.
  for (let i = 0; i < straightSteps; i++) pts.push({ x: cx - half + (2 * half * i) / straightSteps, y: cy - radius });
  for (let i = 0; i < arcSteps; i++) {
    const a = -Math.PI / 2 + (Math.PI * i) / arcSteps;
    pts.push({ x: cx + half + Math.cos(a) * radius, y: cy + Math.sin(a) * radius });
  }
  for (let i = 0; i < straightSteps; i++) pts.push({ x: cx + half - (2 * half * i) / straightSteps, y: cy + radius });
  for (let i = 0; i < arcSteps; i++) {
    const a = Math.PI / 2 + (Math.PI * i) / arcSteps;
    pts.push({ x: cx - half + Math.cos(a) * radius, y: cy + Math.sin(a) * radius });
  }
  return pts;
}

function densify(spline, closed) {
  const out = [];
  const n = spline.length;
  let s = 0;
  const m = closed ? n : n - 1;
  for (let i = 0; i < m; i++) {
    const a = spline[i];
    const b = spline[(i + 1) % n];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    const steps = Math.max(1, Math.ceil(len / 0.5));
    for (let k = 0; k < steps; k++) {
      const f = k / steps;
      const nx = a.nx + (b.nx - a.nx) * f;
      const ny = a.ny + (b.ny - a.ny) * f;
      const nl = Math.hypot(nx, ny) || 1;
      out.push({
        x: a.x + (b.x - a.x) * f,
        y: a.y + (b.y - a.y) * f,
        nx: nx / nl,
        ny: ny / nl,
        s: s + len * f,
        halfWidth: a.halfWidth + (b.halfWidth - a.halfWidth) * f,
        wallOffset: a.wallOffset + (b.wallOffset - a.wallOffset) * f,
      });
    }
    s += len;
  }
  return { pts: out, len: s };
}

/**
 * Build a fixture Track. `paint({ x, y, px, py, s, lat, route, halfWidth, wallOffset })` returns
 * (x, y the pixel; px, py the route point it is painted from)
 * { surf, h } for road inside the walls; walls are painted 4 wu thick at the wall offset and
 * everything else is out of bounds. `route` is 'main' or 'branch'.
 */
export function makeFixtureTrack({
  id = 'fixture',
  controlPoints = stadiumPoints(),
  halfWidth = 44,
  wallOffset = 60,
  branch = null,
  paint,
  baseHeight = 20,
  laps = 1,
}) {
  const W = FIXTURE_SIZE;
  const H = FIXTURE_SIZE;
  const mapDef = {
    id,
    controlPoints,
    trackHalfWidth: halfWidth,
    wallOffset,
    laps,
    dirtRanges: [],
    maxHeight: 255,
    branches: branch ? [{ points: branch.points, halfWidth: branch.halfWidth ?? 26, wallOffset: branch.wallOffset ?? 40, surface: branch.surface }] : [],
  };
  const surf = new Array(W * H).fill(S.OUT_OF_BOUNDS);
  const height = new Float32Array(W * H).fill(baseHeight);
  const road = new Uint8Array(W * H);
  const routes = [];
  const main = densify(buildTrackSpline(28, mapDef), true);
  routes.push({ name: 'main', ...main });
  if (branch) {
    // The same spline Track builds for the branch.
    const bDef = mapDef.branches[0];
    const bp = buildBranchSpline(bDef.points, 24, { halfWidth: bDef.halfWidth, wallOffset: bDef.wallOffset, terrainMix: getBranchTerrainMix(bDef) });
    routes.push({ name: 'branch', ...densify(bp, false) });
  }
  const put = (x, y, fn) => {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    if (ix < 0 || iy < 0 || ix >= W || iy >= H) return;
    fn(iy * W + ix);
  };
  // Walls first, then road over them (a wall never cuts another route's road).
  for (const r of routes) {
    for (const p of r.pts) {
      for (let side = -1; side <= 1; side += 2) {
        for (let l = p.wallOffset; l <= p.wallOffset + 4; l += 0.5) {
          put(p.x + p.nx * l * side, p.y + p.ny * l * side, (i) => { if (!road[i]) surf[i] = S.WALL; height[i] = baseHeight + 8; });
        }
      }
    }
  }
  // Branches first, so the main road wins where they overlap at the fork and the merge.
  for (const r of routes.slice().reverse()) {
    for (const p of r.pts) {
      for (let l = -p.wallOffset + 0.5; l < p.wallOffset; l += 0.5) {
        const x = p.x + p.nx * l;
        const y = p.y + p.ny * l;
        const v = paint({ x, y, px: p.x, py: p.y, s: p.s, lat: l, route: r.name, halfWidth: p.halfWidth, wallOffset: p.wallOffset });
        put(x, y, (i) => {
          road[i] = 1;
          surf[i] = v.surf;
          height[i] = v.h;
        });
      }
    }
  }
  const data = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < W * H; i++) {
    const c = SURFACE_COLORS[surf[i]] || SURFACE_COLORS.OFFROAD;
    data[i * 4] = c[0];
    data[i * 4 + 1] = c[1];
    data[i * 4 + 2] = c[2];
    data[i * 4 + 3] = 255;
  }
  const track = new Track({ width: W, height: H, data }, { values: height, width: W, height: H }, mapDef);
  return { track, mapDef, routes };
}

/** Lateral of the meandering groove at arc length s (wu). */
export function grooveLat(s, { amp = 14, wave = 260, phase = 0 } = {}) {
  return amp * Math.sin((s / wave) * Math.PI * 2 + phase);
}

/** Sharp mounds on loose dirt: hard on a low car, smooth only in the groove. */
export function moundHeight(x, y, base = 20, amp = 3.2) {
  return base + amp * Math.abs(Math.sin(x * 0.33) * Math.sin(y * 0.41));
}
