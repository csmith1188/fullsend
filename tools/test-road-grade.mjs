// Map editor road grading: spline stamping reshapes the heightmap.
//
// Runs the editor's own grading entry point (brushes.js gradeSplineHeights -> road-grade.js) on
// synthetic heightmaps, then drives reference builds through graded channels with the game's
// physics. Usage: node tools/test-road-grade.mjs
//
// brushes.js imports '/shared/...' (the editor server's mount of public/src); a resolve hook maps
// that to the working tree so the test runs the exact module the browser runs.

import { register } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHARED = pathToFileURL(path.join(ROOT, 'public', 'src') + path.sep).href;
const EDITOR = pathToFileURL(path.join(ROOT, 'tools', 'map-editor', 'public') + path.sep).href.toLowerCase();
register(
  'data:text/javascript,' +
    encodeURIComponent(
      `export async function resolve(spec, ctx, next) {
        if (spec.startsWith('/shared/')) return next(new URL(spec.slice(8), ${JSON.stringify(SHARED)}).href, ctx);
        return next(spec, ctx);
      }
      export async function load(url, ctx, next) {
        // The editor's browser modules are ESM without a package.json saying so.
        if (url.toLowerCase().startsWith(${JSON.stringify(EDITOR)}) && url.endsWith('.js')) {
          return next(url, { ...ctx, format: 'module' });
        }
        return next(url, ctx);
      }`
    )
);

const from = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);
const brushes = await from('tools/map-editor/public/brushes.js');
const RG = await from('tools/map-editor/public/road-grade.js');
const { WALL_HEIGHT, SURFACE_TYPES, SURFACE_COLORS } = await from('public/src/track-data.js');

let failures = 0;
let checks = 0;
function check(cond, msg) {
  checks++;
  if (!cond) {
    failures++;
    console.log(`  FAIL ${msg}`);
  }
}
const near = (a, b, tol = 1e-4) => Math.abs(a - b) <= tol;
function section(name) {
  console.log(`- ${name}`);
}

// ---------------------------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------------------------
const W = 512;
const H = 512;
const MAXH = 44;

function makeState(mapDef, heightFn) {
  const heightFloat = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) heightFloat[y * W + x] = heightFn(x, y);
  return {
    width: W,
    height: H,
    mapDef: { maxHeight: MAXH, size: W, ...mapDef },
    heightFloat,
    heightImageData: { data: new Uint8ClampedArray(W * H * 4) },
    surfaceImageData: { data: new Uint8ClampedArray(W * H * 4) },
  };
}

// Main loop far away in a corner (needed by mapDef); tests grade branches unless noted.
const FAR_LOOP = [
  { x: 20, y: 20 },
  { x: 40, y: 20 },
  { x: 40, y: 40 },
  { x: 20, y: 40 },
];
function branchMap(points, { halfWidth = 20, wallOffset = 40, grade = {} } = {}, extra = {}) {
  return {
    trackHalfWidth: 4,
    wallOffset: 8,
    controlPoints: FAR_LOOP,
    branches: [{ terrainMix: 0.5, halfWidth, wallOffset, points, grade }],
    ...extra,
  };
}

/** Grade from a fresh snapshot; returns { state, src, res }. */
function grade(state, target = 'branch:0', opts = {}) {
  const src = state.heightFloat.slice();
  const res = brushes.gradeSplineHeights(state, target, { src, addWalls: false, ...opts });
  return { state, src, res };
}

/** The paint half of a graded stamp, as the editor commits it. */
function paintWalls(state, target = 'branch:0') {
  if (!state.mapImageData) state.mapImageData = { data: new Uint8ClampedArray(W * H * 4) };
  brushes.stampSplineToTrackLayers(state, SURFACE_TYPES.PAVEMENT, target, { addWalls: true, skipWallHeights: true });
}

const at = (state, x, y) => state.heightFloat[y * W + x];
const sameBytes = (a, b) => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
};

// Section 8 hill: flat base 10, symmetric 20-unit hill peaking at x = 256, flat again at A and C.
const hill = (x) => {
  const u = (x - 256) / 400;
  return Math.abs(u) < 0.5 ? 10 + 20 * Math.cos(Math.PI * u) ** 2 : 10;
};
const valley = (x) => {
  const u = (x - 256) / 400;
  return Math.abs(u) < 0.5 ? 30 - 20 * Math.cos(Math.PI * u) ** 2 : 30;
};
const ABC = [
  { x: 56, y: 256 },
  { x: 256, y: 256 },
  { x: 456, y: 256 },
];

// ---------------------------------------------------------------------------------------------
section('Request section 8: hill tables (Cut 0 and Cut 5)');
{
  const rows = [
    { smooth: false, strength: 1.0, B: 20 },
    { smooth: true, strength: 0.0, B: 20 },
    { smooth: true, strength: 0.25, B: 15 },
    { smooth: true, strength: 0.5, B: 10 },
    { smooth: true, strength: 0.75, B: 5 },
    { smooth: true, strength: 1.0, B: 0 },
  ];
  for (const cut of [0, 5]) {
    for (const row of rows) {
      const s = makeState(branchMap(ABC, { grade: { smooth: row.smooth, smoothStrength: row.strength, cutDepth: cut } }), (x) => hill(x));
      grade(s);
      const a = at(s, 56, 256) - 10;
      const b = at(s, 256, 256) - 10;
      const c = at(s, 456, 256) - 10;
      const tag = `smooth=${row.smooth} ${row.strength * 100}% cut=${cut}`;
      check(near(a, -cut) && near(b, row.B - cut) && near(c, -cut), `${tag}: A,B,C = ${a.toFixed(3)}, ${b.toFixed(3)}, ${c.toFixed(3)}; want ${-cut}, ${row.B - cut}, ${-cut}`);
      // 8-bit save keeps it within one height level.
      const q = MAXH / 255;
      const enc = (v) => (Math.round((v / MAXH) * 255) * MAXH) / 255;
      check(Math.abs(enc(at(s, 256, 256)) - at(s, 256, 256)) <= q / 2 + 1e-9, `${tag}: 8-bit encode within half a level`);
    }
  }
}

// ---------------------------------------------------------------------------------------------
section('Toggle matrix: Smooth off ignores strength, Bank off ignores point banks; settings survive');
{
  const curvy = [
    { x: 60, y: 300 },
    { x: 160, y: 300, bank: 16 },
    { x: 260, y: 220, bank: 16 },
    { x: 360, y: 300, bank: 16 },
    { x: 460, y: 300 },
  ];
  const curvyZero = curvy.map(({ bank, ...p }) => p);
  const terrain = (x, y) => 12 + 6 * Math.sin(x * 0.03) + 0.05 * y + 1.5 * Math.cos(x * 0.11 + y * 0.07);
  for (const cut of [0, 5]) {
    for (const wallOffset of [24, 32, 60]) {
      const opts = { halfWidth: 20, wallOffset };
      const mk = (pts, g) => {
        const s = makeState(branchMap(pts, { ...opts, grade: g }), terrain);
        grade(s);
        return s.heightFloat;
      };
      const offStrong = mk(curvy, { smooth: false, smoothStrength: 1, bank: false, cutDepth: cut });
      const offZero = mk(curvyZero, { smooth: false, smoothStrength: 0, bank: false, cutDepth: cut });
      check(sameBytes(offStrong, offZero), `cut=${cut} wo=${wallOffset}: Smooth off @100% + Bank off @16 == strength 0 + bank 0`);
      const onSmooth = mk(curvyZero, { smooth: true, smoothStrength: 0.7, bank: false, cutDepth: cut });
      const onBoth = mk(curvy, { smooth: true, smoothStrength: 0.7, bank: true, cutDepth: cut });
      check(!sameBytes(onSmooth, offZero), `cut=${cut} wo=${wallOffset}: Smooth on changes the road`);
      check(!sameBytes(onBoth, onSmooth), `cut=${cut} wo=${wallOffset}: Bank on changes the road`);
      const bankOnly = mk(curvy, { smooth: false, smoothStrength: 1, bank: true, cutDepth: cut });
      check(!sameBytes(bankOnly, offZero), `cut=${cut} wo=${wallOffset}: Smooth off + Bank on banks the road`);
    }
  }
  // Toggling never touches stored values (normalize/serialize are pure).
  const g = { smooth: false, smoothStrength: 0.8, bank: false, cutDepth: 3 };
  const n = RG.normalizeGrade(g);
  check(n.smoothStrength === 0.8 && n.cutDepth === 3 && g.smoothStrength === 0.8, 'stored Smooth Strength / Cut kept while Smooth Road is off');
  check(RG.serializeGrade(g).smoothStrength === 0.8, 'serialized grade keeps the strength while unchecked');
}

// ---------------------------------------------------------------------------------------------
section('Mandatory transverse leveling (unbanked floors are level across)');
{
  // Steep hillside across a straight road plus bumps: every floor cross-section must be level.
  const terrain = (x, y) => 8 + 0.09 * y + 0.8 * Math.sin(x * 0.2) * Math.cos(y * 0.3);
  const s = makeState(branchMap([{ x: 60, y: 256 }, { x: 256, y: 256 }, { x: 452, y: 256 }], { halfWidth: 20, wallOffset: 36 }), terrain);
  grade(s);
  let worst = 0;
  for (let x = 70; x <= 440; x++) {
    const c = at(s, x, 256);
    for (let dy = -19; dy <= 19; dy++) worst = Math.max(worst, Math.abs(at(s, x, 256 + dy) - c));
  }
  check(worst < 1e-5, `hillside: floor cross-sections level (worst ${worst.toExponential(2)})`);
  // Longitudinal profile still follows the terrain (Smooth off).
  check(near(at(s, 150, 256), terrain(150, 256), 1e-4), 'hillside: centreline keeps the original height with Smooth off');

  // Winding road: sample along normals at each arc position.
  const winding = [
    { x: 60, y: 260 },
    { x: 150, y: 180 },
    { x: 250, y: 320 },
    { x: 350, y: 180 },
    { x: 450, y: 260 },
  ];
  const s2 = makeState(branchMap(winding, { halfWidth: 18, wallOffset: 34, grade: { smooth: true, smoothStrength: 0.5 } }), (x, y) => 10 + 0.06 * x + 4 * Math.sin(y * 0.05));
  const { res } = grade(s2);
  const geo = res.geo;
  const prof = res.profile;
  let worst2 = 0;
  let gradeMax = 0;
  for (let k = 1; k < prof.count; k++) gradeMax = Math.max(gradeMax, Math.abs(prof.road[k] - prof.road[k - 1]) / prof.ds);
  for (let sArc = 20; sArc < prof.length - 20; sArc += 7) {
    const p = RG.pointAtArc(geo.pts, prof.arcInfo, false, sArc);
    const c = RG.bilinear(s2.heightFloat, W, H, p.x, p.y);
    for (let t = -14; t <= 14; t += 2) {
      const v = RG.bilinear(s2.heightFloat, W, H, p.x + p.nx * t, p.y + p.ny * t);
      worst2 = Math.max(worst2, Math.abs(v - c));
    }
  }
  check(worst2 <= gradeMax * 2 + 1e-4, `winding: cross-sections level to pixel resolution (worst ${worst2.toFixed(4)}, grade ${gradeMax.toFixed(3)}/wu)`);
}

// ---------------------------------------------------------------------------------------------
section('Longitudinal smoothing');
{
  const g100 = { smooth: true, smoothStrength: 1 };
  const sh = makeState(branchMap(ABC, { grade: g100 }), (x) => hill(x));
  const sv = makeState(branchMap(ABC, { grade: g100 }), (x) => valley(x) - 20);
  grade(sh);
  grade(sv);
  let diff = 0;
  for (let x = 60; x <= 450; x++) diff = Math.max(diff, Math.abs(at(sh, x, 256) - at(sv, x, 256)));
  check(diff < 1e-4, `100%: hill and valley give the same road (max diff ${diff.toExponential(2)})`);

  const s50 = makeState(branchMap(ABC, { grade: { smooth: true, smoothStrength: 0.5 } }), (x) => hill(x));
  grade(s50);
  let worst = 0;
  for (let x = 60; x <= 450; x += 5) worst = Math.max(worst, Math.abs(at(s50, x, 256) - 10 - (hill(x) - 10) * 0.5));
  check(worst < 1e-4, `50%: deviations halved everywhere (worst ${worst.toExponential(2)})`);

  // Unequal endpoints: constant grade.
  const ramp = (x) => 6 + 0.04 * x + 5 * Math.sin(x * 0.04);
  const sr = makeState(branchMap(ABC, { grade: g100 }), (x) => ramp(x));
  const { res } = grade(sr);
  const r = res.profile.road;
  let curv = 0;
  for (let k = 1; k < res.profile.count - 1; k++) curv = Math.max(curv, Math.abs(r[k + 1] - 2 * r[k] + r[k - 1]));
  check(curv < 1e-9, 'unequal endpoints at 100%: constant grade');
  check(near(r[0], ramp(56), 1e-4) && near(r[res.profile.count - 1], ramp(456), 1e-4), 'unequal endpoints: road meets both end heights');

  // Density independence: same straight path with 3 vs 9 control points.
  const dense = [];
  for (let i = 0; i <= 8; i++) dense.push({ x: 56 + i * 50, y: 256 });
  const sd = makeState(branchMap(dense, { grade: { smooth: true, smoothStrength: 0.6 } }), (x) => hill(x));
  const s3 = makeState(branchMap(ABC, { grade: { smooth: true, smoothStrength: 0.6 } }), (x) => hill(x));
  grade(sd);
  grade(s3);
  let dd = 0;
  for (let x = 60; x <= 450; x++) dd = Math.max(dd, Math.abs(at(sd, x, 256) - at(s3, x, 256)));
  check(dd < 1e-3, `point density does not change the smoothed road (max diff ${dd.toExponential(2)})`);

  // A control point on the hilltop does not pin the hill at 100%.
  check(near(at(sh, 256, 256), 10, 1e-4), 'point on the peak does not keep the peak at 100%');
}

// ---------------------------------------------------------------------------------------------
section('Cut Depth: uniform, independent, never accumulates');
{
  const mk = (cut, extra = {}) => {
    const s = makeState(branchMap(ABC, { grade: { smooth: true, smoothStrength: 0.4, cutDepth: cut, ...extra } }), (x) => hill(x));
    grade(s);
    return s;
  };
  const s0 = mk(0);
  const s5 = mk(5);
  let worst = 0;
  for (let x = 60; x <= 450; x++) for (let dy = -18; dy <= 18; dy += 6) worst = Math.max(worst, Math.abs(at(s0, x, 256 + dy) - 5 - at(s5, x, 256 + dy)));
  check(worst < 1e-4, `Cut 5 lowers the whole floor by exactly 5 (worst ${worst.toExponential(2)})`);

  // Editor preview loop: restore the rect from the snapshot, regrade, many times; then the final
  // settings must equal one grade from the snapshot.
  const terrain = (x, y) => hill(x) + 0.03 * y;
  const s = makeState(branchMap(ABC, { grade: {} }), terrain);
  const S = s.heightFloat.slice();
  let rect = null;
  const restore = () => {
    if (!rect) return;
    for (let y = rect.y0; y <= rect.y1; y++) s.heightFloat.set(S.subarray(y * W + rect.x0, y * W + rect.x1 + 1), y * W + rect.x0);
  };
  const br = s.mapDef.branches[0];
  for (let i = 0; i < 10; i++) {
    br.grade = { smooth: i % 2 === 0, smoothStrength: i / 10, cutDepth: i, bank: i % 3 === 0 };
    br.halfWidth = 16 + i;
    br.wallOffset = 30 + i * 2;
    restore();
    rect = brushes.gradeSplineHeights(s, 'branch:0', { src: S, addWalls: true }).rect;
  }
  br.grade = { smooth: true, smoothStrength: 0.5, cutDepth: 5 };
  br.halfWidth = 20;
  br.wallOffset = 40;
  restore();
  brushes.gradeSplineHeights(s, 'branch:0', { src: S, addWalls: true });
  const once = makeState(branchMap(ABC, { halfWidth: 20, wallOffset: 40, grade: { smooth: true, smoothStrength: 0.5, cutDepth: 5 } }), terrain);
  brushes.gradeSplineHeights(once, 'branch:0', { src: once.heightFloat.slice(), addWalls: true });
  check(sameBytes(s.heightFloat, once.heightFloat), '10 preview recomputes then the final settings == one grade (no accumulation)');

  // Cut works with smoothing off and bank on too.
  const sb = makeState(branchMap(ABC, { grade: { smooth: false, bank: true, cutDepth: 5 } }), (x) => hill(x));
  grade(sb);
  check(near(at(sb, 256, 256), hill(256) - 5, 1e-4), 'Cut applies with Smooth off and Bank on');

  // Optional taper: zero cut at open ends, full cut in the middle.
  const st = mk(5, { cutTaper: 60 });
  const prof = grade(makeState(branchMap(ABC, { grade: { smooth: true, smoothStrength: 0.4, cutDepth: 5, cutTaper: 60 } }), (x) => hill(x))).res.profile;
  check(near(prof.road[0], prof.h0[0], 1e-6) && near(at(st, 256, 256), at(s5, 256, 256), 1e-4), 'Cut Taper: 0 at the ends, full cut past the taper');
}

// ---------------------------------------------------------------------------------------------
section('Wall Offset: blend band only; floor, centreline, outside untouched');
{
  const terrain = (x, y) => 20 + 0.02 * x + 0.5 * Math.sin(y * 0.2);
  const runs = [24, 30, 44, 70].map((wo) => {
    const s = makeState(branchMap(ABC, { halfWidth: 20, wallOffset: wo, grade: { smooth: true, smoothStrength: 0.7, cutDepth: 6 } }), terrain);
    const { src } = grade(s);
    return { wo, s, src };
  });
  let floorDiff = 0;
  for (const r of runs) for (let x = 80; x <= 430; x += 3) for (let dy = -19; dy <= 19; dy++) floorDiff = Math.max(floorDiff, Math.abs(at(r.s, x, 256 + dy) - at(runs[0].s, x, 256 + dy)));
  check(floorDiff < 1e-5, `floor identical for every Wall Offset (max diff ${floorDiff.toExponential(2)})`);
  for (const r of runs) {
    let outside = true;
    let blendChanged = 0;
    for (let x = 80; x <= 430; x += 2) {
      for (let dy = 21; dy <= 100; dy++) {
        for (const sgn of [-1, 1]) {
          const y = 256 + sgn * dy;
          const i = y * W + x;
          if (dy >= r.wo + 1 && r.s.heightFloat[i] !== r.src[i]) outside = false;
          if (dy < r.wo && r.s.heightFloat[i] !== r.src[i]) blendChanged++;
        }
      }
    }
    check(outside, `wo=${r.wo}: terrain beyond Wall Offset bit-identical`);
    check(blendChanged > 0, `wo=${r.wo}: blend band modified`);
  }
  // Wall height = edge to terrain (smoothing excavation + cut), not just Cut Depth.
  const sx = makeState(branchMap(ABC, { halfWidth: 20, wallOffset: 50, grade: { smooth: true, smoothStrength: 1, cutDepth: 5 } }), (x) => hill(x));
  const { src } = grade(sx);
  const wallH = src[(256 + 50) * W + 256] - at(sx, 256, 256 + 20);
  check(near(wallH, 25, 0.05), `wall at the hilltop = 20 excavated + 5 cut (${wallH.toFixed(2)})`);
  // Hillside: asymmetric walls, embankment on the low side.
  const sh = makeState(branchMap(ABC, { halfWidth: 20, wallOffset: 50 }), (x, y) => 20 + 0.15 * (y - 256));
  grade(sh);
  const up = sh.heightFloat[(256 + 49) * W + 256] - at(sh, 256, 256);
  const down = sh.heightFloat[(256 - 49) * W + 256] - at(sh, 256, 256);
  check(up > 3 && down < -3, `hillside: wall up one side (${up.toFixed(2)}), embankment down the other (${down.toFixed(2)})`);
  // Minimum blend width (wo - hw = 4) still blends without a divide by zero.
  const sm = makeState(branchMap(ABC, { halfWidth: 20, wallOffset: 20, grade: { cutDepth: 5 } }), () => 20);
  grade(sm);
  check(Number.isFinite(at(sm, 256, 256 + 22)) && at(sm, 256, 256 + 22) < 20 && at(sm, 256, 256 + 22) > 15, 'Wall Offset at its minimum (hw + 4): sharp, finite wall');
}

// ---------------------------------------------------------------------------------------------
section('Curve-aware per-point banking');
{
  // Arc around (256, 256), radius 150: inside edge is toward the centre.
  const arc = [];
  for (let i = 0; i <= 6; i++) {
    const a = Math.PI * (0.15 + (0.7 * i) / 6);
    arc.push({ x: 256 + Math.cos(a) * 150, y: 256 + Math.sin(a) * 150, bank: 6 });
  }
  const flat = () => 20;
  const s = makeState(branchMap(arc, { halfWidth: 20, wallOffset: 36, grade: { bank: true } }), flat);
  const { res } = grade(s);
  const mid = { x: 256 + Math.cos(Math.PI * 0.5) * 150, y: 256 + Math.sin(Math.PI * 0.5) * 150 };
  const inside = RG.bilinear(s.heightFloat, W, H, mid.x, mid.y - 15);
  const outside = RG.bilinear(s.heightFloat, W, H, mid.x, mid.y + 15);
  check(outside > 20 && inside < 20, `outside of the turn rises (in ${inside.toFixed(2)}, out ${outside.toFixed(2)})`);
  check(near(RG.bilinear(s.heightFloat, W, H, mid.x, mid.y), 20, 0.05), 'bank rotates about the centreline (centre height unchanged)');
  // Reverse direction: same geometry driven the other way banks the same physical side up.
  const s2 = makeState(branchMap(arc.slice().reverse(), { halfWidth: 20, wallOffset: 36, grade: { bank: true } }), flat);
  grade(s2);
  check(RG.bilinear(s2.heightFloat, W, H, mid.x, mid.y + 15) > 20, 'reversed spline: outside still rises');

  // S-curve with straights, per-point strengths, sign change through zero, no overshoot.
  const sc = [
    { x: 30, y: 256 },
    { x: 90, y: 256, bank: 16 }, // straight (4 collinear points around it): must stay 0
    { x: 150, y: 256 },
    { x: 210, y: 256, bank: 8 },
    { x: 280, y: 180, bank: 8 },
    { x: 350, y: 330, bank: 4 },
    { x: 420, y: 256, bank: 0 },
    { x: 480, y: 256 },
  ];
  const ss = makeState(branchMap(sc, { halfWidth: 20, wallOffset: 36, grade: { bank: true } }), flat);
  const ssRes = grade(ss).res;
  const pr = ssRes.profile;
  check(Math.abs(pr.ctrlSigma[1]) < 0.02, `straight point with Bank 16 stays ~level (sigma ${pr.ctrlSigma[1].toFixed(4)})`);
  check(Math.sign(pr.ctrlSigma[4]) !== Math.sign(pr.ctrlSigma[5]) && pr.ctrlSigma[4] !== 0 && pr.ctrlSigma[5] !== 0, 'S-curve: opposite banks at opposite turns');
  check(pr.ctrlSigma[6] === 0, 'point with Bank 0 is level');
  let overshoot = 0;
  let crossesZero = false;
  for (let k = 0; k < pr.count; k++) {
    const sA = k * pr.ds;
    let i = 0;
    while (i < pr.ctrlArc.length - 2 && sA >= pr.ctrlArc[i + 1]) i++;
    const lim = Math.max(Math.abs(pr.ctrlSigma[i]), Math.abs(pr.ctrlSigma[i + 1]));
    overshoot = Math.max(overshoot, Math.abs(pr.sigma[k]) - lim);
    if (k > 0 && sA > pr.ctrlArc[4] && sA < pr.ctrlArc[5] && Math.sign(pr.sigma[k]) !== Math.sign(pr.sigma[k - 1])) crossesZero = true;
  }
  check(overshoot < 1e-9, 'bank interpolation never overshoots its neighbours');
  check(crossesZero, 'bank passes through level between opposite turns');
  // Per-point independence.
  const sc2 = sc.map((p, i) => (i === 4 ? { ...p, bank: 2 } : p));
  const ss2 = makeState(branchMap(sc2, { halfWidth: 20, wallOffset: 36, grade: { bank: true } }), flat);
  const pr2 = grade(ss2).res.profile;
  let outsideChanged = false;
  for (let k = 0; k < pr.count; k++) {
    const sA = k * pr.ds;
    if ((sA < pr.ctrlArc[3] - 1e-6 || sA > pr.ctrlArc[5] + 1e-6) && Math.abs(pr.sigma[k] - pr2.sigma[k]) > 1e-12) outsideChanged = true;
  }
  check(!outsideChanged, 'changing one point only changes the bank on its two neighbouring segments');
  check(sc2[3].bank === 8 && sc2[5].bank === 4, "neighbours' stored banks untouched");
  // Centreline unchanged by bank (road profile identical).
  const sOff = makeState(branchMap(sc, { halfWidth: 20, wallOffset: 36, grade: { bank: false } }), (x) => hill(x));
  const sOn = makeState(branchMap(sc, { halfWidth: 20, wallOffset: 36, grade: { bank: true } }), (x) => hill(x));
  const pOff = grade(sOff).res.profile;
  const pOn = grade(sOn).res.profile;
  check(sameBytes(pOff.road, pOn.road), 'bank never changes centreline height or grade');
  // Edge heights = road +- hw * sigma, walls blend from each edge.
  const k = Math.round(pr.ctrlArc[4] / pr.ds);
  const p3 = RG.pointAtArc(ssRes.geo.pts, pr.arcInfo, false, k * pr.ds);
  // Outside edge (the inside of a tight turn is nearer other parts of the curve).
  const outSide = Math.sign(pr.sigma[k]) || 1;
  const eR = RG.bilinear(ss.heightFloat, W, H, p3.x + p3.nx * 19 * outSide, p3.y + p3.ny * 19 * outSide);
  const want = pr.road[k] + 19 * Math.abs(pr.sigma[k]);
  check(near(eR, want, 0.25), `outside edge = road + hw*|sigma| at a banked point (${eR.toFixed(2)} vs ${want.toFixed(2)})`);
  // Clamp on a narrow road.
  const tight = [
    { x: 100, y: 300 },
    { x: 200, y: 300, bank: 16 },
    { x: 240, y: 240, bank: 16 },
    { x: 200, y: 180, bank: 16 },
    { x: 100, y: 180 },
  ];
  const stg = makeState(branchMap(tight, { halfWidth: 12, wallOffset: 24, grade: { bank: true } }), flat);
  const ptg = grade(stg).res.profile;
  check(ptg.clampedPoints.length > 0 && Math.max(...Array.from(ptg.sigma, Math.abs)) <= RG.BANK_MAX_SLOPE + 1e-12, `bank clamps at ${RG.BANK_MAX_SLOPE} on a narrow tight turn`);
}

// ---------------------------------------------------------------------------------------------
section('Overlaps: main vs branch precedence, hairpin, clipping');
{
  // Main loop through the middle; branch crossing it.
  // Collinear neighbours keep the top edge a straight line at y = 200 for x in 200..300.
  const loop = [
    { x: 100, y: 200 },
    { x: 200, y: 200 },
    { x: 300, y: 200 },
    { x: 412, y: 200 },
    { x: 412, y: 320 },
    { x: 300, y: 320 },
    { x: 200, y: 320 },
    { x: 100, y: 320 },
  ];
  const branchPts = [
    { x: 250, y: 120 },
    { x: 256, y: 200 },
    { x: 262, y: 280 },
  ];
  const mapDef = {
    trackHalfWidth: 20,
    wallOffset: 40,
    controlPoints: loop,
    grade: { cutDepth: 3 },
    branches: [{ terrainMix: 0.5, halfWidth: 12, wallOffset: 30, points: branchPts, grade: { cutDepth: 6 } }],
  };
  const terrain = (x, y) => 20 + 0.02 * x;
  const s = makeState(mapDef, terrain);
  grade(s, 'main');
  const afterMain = s.heightFloat.slice();
  grade(s, 'branch:0');
  // Main floor pixels near the crossing must be untouched by the branch stamp.
  let mainTouched = 0;
  for (let y = 185; y <= 215; y++) for (let x = 230; x <= 290; x++) {
    const i = y * W + x;
    if (Math.abs(y - 200) <= 18 && s.heightFloat[i] !== afterMain[i]) mainTouched++;
  }
  check(mainTouched === 0, `branch stamp leaves the main floor alone (${mainTouched} px changed)`);
  // Branch floor away from the main road is cut.
  check(at(s, 252, 150) < terrain(252, 150) - 5, 'branch floor graded outside the main corridor');
  // Restamping main keeps the branch floor that lies in main's wall blend.
  const afterBranch = s.heightFloat.slice();
  const src = s.heightFloat.slice();
  brushes.gradeSplineHeights(s, 'main', { src, addWalls: false });
  let branchTouched = 0;
  for (let y = 225; y <= 238; y++) {
    const x = 259;
    const i = y * W + x;
    if (s.heightFloat[i] !== afterBranch[i]) branchTouched++;
  }
  check(branchTouched === 0, `main restamp leaves the branch floor in its blend band (${branchTouched} px changed)`);

  // Hairpin: finite output, steps reported rather than spikes.
  // Legs 28 apart with half-width 16: the two floors overlap along the whole hairpin.
  const hairpin = [
    { x: 100, y: 240 },
    { x: 300, y: 240 },
    { x: 320, y: 254 },
    { x: 300, y: 268 },
    { x: 100, y: 268 },
  ];
  const sh = makeState(branchMap(hairpin, { halfWidth: 16, wallOffset: 30, grade: { smooth: true, smoothStrength: 1 } }), (x, y) => 10 + 0.05 * x + 0.1 * y);
  const rh = grade(sh).res;
  let finite = true;
  for (let i = 0; i < sh.heightFloat.length; i++) if (!Number.isFinite(sh.heightFloat[i])) finite = false;
  check(finite, 'hairpin: all heights finite');
  check(rh.stats.steps > 0, `hairpin self-overlap is reported (${rh.stats.steps} step px)`);

  // Clipping at 0.
  const sc = makeState(branchMap(ABC, { grade: { cutDepth: 20 } }), () => 5);
  const rc = grade(sc).res;
  check(rc.stats.clippedLow > 0 && at(sc, 256, 256) === 0, `deep cut on low ground clips at 0 and is counted (${rc.stats.clippedLow} px)`);

  // Wall band: stands on its own ground, does not stack on a re-stamp.
  const sw = makeState(branchMap(ABC, { halfWidth: 20, wallOffset: 36, grade: { cutDepth: 4 } }), () => 20);
  const src1 = sw.heightFloat.slice();
  brushes.gradeSplineHeights(sw, 'branch:0', { src: src1, addWalls: true });
  const band1 = at(sw, 256, 256 + 40);
  paintWalls(sw);
  const src2 = sw.heightFloat.slice();
  brushes.gradeSplineHeights(sw, 'branch:0', { src: src2, addWalls: true });
  const band2 = at(sw, 256, 256 + 40);
  check(near(band1, 20 + WALL_HEIGHT, 1e-4) && near(band2, band1, 1e-4), `WALL band = ground + ${WALL_HEIGHT} and does not stack (${band1.toFixed(2)} -> ${band2.toFixed(2)})`);
}

// ---------------------------------------------------------------------------------------------
section('Wall readout uses the physics thresholds');
{
  const tc = await from('public/src/sim/terrain-contact.js');
  const K = await from('public/src/sim/constants.js');
  check(near(RG.PHYS_FOLLOW_SLOPE, tc.FOLLOW_SLOPE, 1e-9), 'FOLLOW_SLOPE mirror matches');
  check(near(RG.PHYS_FACE_SLOPE_MIN, tc.faceClimbSlope(0.5), 0.005), 'faceClimbSlope(0.5) mirror matches');
  check(near(RG.PHYS_FACE_SLOPE_MAX, tc.faceClimbSlope(K.LIFT_FACTOR_MAX), 0.005), 'faceClimbSlope(max Lift) mirror matches');
  check(near(RG.PHYS_FLANK_PROBE, tc.FLANK_PROBE, 1e-9), 'FLANK_PROBE mirror matches');
  const cls = (hw, wo, cut) => {
    const s = makeState(branchMap(ABC, { halfWidth: hw, wallOffset: wo, grade: { cutDepth: cut } }), () => 20);
    return grade(s).res.stats.walls;
  };
  const wide = cls(20, 44, 5); // blend 24 -> peak ~0.31
  const narrow = cls(20, 24, 5); // blend 4 -> face for all
  check(RG.classifyWallSlope(wide.left).key === 'surf' && RG.classifyWallSlope(wide.right).key === 'surf', `blend 24, cut 5: surfable (${wide.left.toFixed(2)})`);
  check(RG.classifyWallSlope(narrow.left).key === 'face-all', `blend 4, cut 5: face for all (${narrow.left.toFixed(2)})`);
}

// ---------------------------------------------------------------------------------------------
// Physics: graded channels driven by real builds. The channel is graded on a heightmap, saved to
// 8 bits like the editor's PNG, and driven as an analytic strip (physics-lab helpers).
section('Physics: graded channels and gap walls');
{
  const lab = await from('tools/physics-lab/lib.mjs');
  const codec = await from('public/src/height-codec.js');
  const tc = await from('public/src/sim/terrain-contact.js');
  const dm = await from('public/src/sim/damage-model.js');
  const sim = await lab.loadSim(ROOT);
  const builds = lab.labBuilds(sim);
  const buildIds = Object.keys(builds);
  const YC = 256;
  const X0 = 30;
  const channel = (hw, wo, cut, terrainFn = () => 22) => {
    const s = makeState(branchMap([{ x: 10, y: YC }, { x: 256, y: YC }, { x: 502, y: YC }], { halfWidth: hw, wallOffset: wo, grade: { cutDepth: cut } }), terrainFn);
    grade(s);
    // Save/load at 8 bits like the editor.
    const rgba = codec.encodeHeightValues(s.heightFloat, MAXH);
    const values = codec.decodeHeightValues(rgba, W, H, { maxHeight: MAXH });
    const hAt = (x, y) => RG.bilinear(values, W, H, x + X0, y + YC);
    const strip = lab.makeStrip({ surface: 'DIRT_TRACK', height: hAt });
    strip.heightValues = values;
    strip.mapDef = { maxHeight: MAXH };
    return strip;
  };

  // Footprint on graded floors: level, smooth, no ledges (8-bit).
  const hill2 = (x) => 22 + 10 * Math.sin(x * 0.012);
  for (const [hw, wo, cut] of [[18, 40, 3], [10, 14, 6], [30, 70, 10]]) {
    const strip = channel(hw, wo, cut, (x, y) => hill2(x) + 0.08 * (y - YC));
    let worstCross = 0;
    let rough = 0;
    let ledge = false;
    for (let x = 20; x < 420; x += 4) {
      for (const lat of [0, hw - 4]) {
        if (lat > hw - 3) continue;
        const fp = tc.sampleFootprint(strip, x, lat, 1, 0, 0, 1);
        worstCross = Math.max(worstCross, Math.abs(fp.cross));
        rough = Math.max(rough, fp.roughness);
        if (fp.ledge) ledge = true;
      }
    }
    check(worstCross === 0 && rough === 0 && !ledge, `hw=${hw} wo=${wo} cut=${cut} on a hillside: floor cross 0, roughness 0, no ledge (cross ${worstCross}, rough ${rough})`);
  }

  // Drive the centre of shallow/deep x narrow/wide channels: no flight, no geometry damage.
  const geomCauses = new Set(['rough', 'scrape', 'bottomOut', 'flank', 'landing']);
  let damage = [];
  dm.setDamageObserver((r, cause, amt) => {
    if (geomCauses.has(cause)) damage.push({ cause, amt });
  });
  const drive = (strip, buildId, { lat0 = 0, heading0 = 0, steer = 'hold', ticks = 60 * 7 } = {}) => {
    const { racer } = lab.spawnOnStrip(sim, builds[buildId], strip, { speed: 20, seed: 3 });
    racer.y = lat0;
    racer.heading = heading0;
    racer.vx = Math.cos(heading0) * 20;
    racer.vy = Math.sin(heading0) * 20;
    damage = [];
    let air = 0;
    let maxLat = Math.abs(lat0);
    let peakV = 0;
    let minVAfterPeak = Infinity;
    for (let t = 0; t < ticks && racer.x < 400; t++) {
      let st = 0;
      if (steer === 'hold') st = clampN(-racer.y * 0.08 - wrap(racer.heading) * 2.2, -1, 1);
      lab.stepOnStrip(sim, racer, strip, lab.withManualShifts(racer, { throttle: 1, steer: st }), t);
      if (racer.airborne) air++;
      maxLat = Math.max(maxLat, Math.abs(racer.y));
      const v = Math.hypot(racer.vx, racer.vy);
      if (v > peakV) {
        peakV = v;
        minVAfterPeak = v;
      } else if (v < minVAfterPeak) minVAfterPeak = v;
    }
    return { racer, air, maxLat, peakV, minVAfterPeak, dmg: damage.reduce((a, d) => a + d.amt, 0) };
  };
  for (const [hw, wo, cut, label] of [
    [24, 48, 2, 'shallow wide'],
    [12, 26, 3, 'shallow narrow'],
    [24, 34, 8, 'deep wide'],
    [12, 18, 8, 'deep narrow'],
  ]) {
    const strip = channel(hw, wo, cut);
    for (const id of buildIds) {
      const r = drive(strip, id);
      check(r.air === 0 && r.dmg === 0, `${label} channel, ${id}: centreline run has no flight (${r.air}) and no geometry damage (${r.dmg.toFixed(2)})`);
    }
  }

  // Gap walls are terrain: a face wall stops a car aimed at it; a surfable wall lets it ride up.
  const face = channel(12, 16, 8); // blend 4, 8 high -> face for all
  const surf = channel(12, 40, 4); // blend 28, 4 high -> surfable (~0.21)
  for (const id of buildIds) {
    // Physics measures a face along the direction of travel, so aim close to head-on (~63 deg);
    // a shallow oblique line up a steep wall is a legitimate climb.
    // The face kills the run into it; held full throttle against it afterwards is physics' own
    // business (strong builds can creep up a 4 px wall over ~2 s), so only the first second counts.
    const rf = drive(face, id, { heading0: 1.1, steer: 'none', ticks: 60 });
    check(rf.maxLat < 16 && rf.minVAfterPeak < rf.peakV * 0.6, `face wall stops ${id}'s run into it (max lateral ${rf.maxLat.toFixed(1)} < 16, speed ${rf.peakV.toFixed(0)} -> ${rf.minVAfterPeak.toFixed(0)})`);
    const rs = drive(surf, id, { heading0: 0.25, steer: 'none', ticks: 60 * 3 });
    check(rs.maxLat > 12 + 6, `surfable wall: ${id} rides up into the blend (max lateral ${rs.maxLat.toFixed(1)})`);
  }
  dm.setDamageObserver(null);
}

// ---------------------------------------------------------------------------------------------
// Excavation spec (tests A-J): ground at 100, so Max Height 128 (one 8-bit level = 0.502).
// Height pixel (x, y) is the height at world (x, y): the physics' bilinear (Track.getTerrainHeightAt)
// and the grader both use that convention. Straight roads run along y = 256 (row r is at lateral
// r - 256) or y = 256.5 (row r is at lateral r - 256.5), so every lateral of the cross-section
// table lands on a pixel.
// ---------------------------------------------------------------------------------------------
const XMAXH = 128;
const XQ = XMAXH / 255;
const straightAt = (y, n = 3) => Array.from({ length: n }, (_, i) => ({ x: 40 + (432 * i) / (n - 1), y }));
function xState(points, { hw = 5, wo = 10, grade: g = {}, terrain = () => 100, extra = {} } = {}) {
  return makeState(branchMap(points, { halfWidth: hw, wallOffset: wo, grade: g }, { maxHeight: XMAXH, ...extra }), terrain);
}
const rowOf = (lat, centreY) => Math.round(centreY + lat);
const { PNG } = await import(pathToFileURL(path.join(ROOT, 'node_modules', 'pngjs', 'lib', 'png.js')).href);
const codecX = await from('public/src/height-codec.js');
const { Track } = await from('public/src/track.js');

section('Excavation A: flat 100, Cut 20, Road Width 10, Wall Offset 5 per side');
{
  const table = [[-15, 100], [-10, 100], [-7.5, 90], [-5, 80], [0, 80], [5, 80], [7.5, 90], [10, 100], [15, 100]];
  const sInt = xState(straightAt(256), { grade: { cutDepth: 20 } });
  const gInt = grade(sInt);
  const sHalf = xState(straightAt(256.5), { grade: { cutDepth: 20 } });
  grade(sHalf);
  for (const x of [100, 256, 400]) {
    const got = table.map(([lat]) => (Number.isInteger(lat) ? at(sInt, x, rowOf(lat, 256)) : at(sHalf, x, rowOf(lat, 256.5))));
    const ok = table.every(([, want], i) => near(got[i], want, 1e-3));
    check(ok, `x=${x} cross-section ${table.map(([l], i) => `${l}:${got[i].toFixed(2)}`).join(' ')}`);
  }
  let floorBad = 0;
  let outsideBad = 0;
  let wallBad = 0;
  for (let x = 60; x <= 452; x++) {
    for (let lat = -5; lat <= 5; lat++) if (at(sInt, x, rowOf(lat, 256)) !== 80) floorBad++;
    for (const lat of [-6, 6, -9, 9]) {
      const v = at(sInt, x, rowOf(lat, 256));
      if (!(v > 80 && v < 100)) wallBad++;
    }
    for (let lat = 10; lat <= 30; lat++) {
      if (at(sInt, x, rowOf(lat, 256)) !== 100 || at(sInt, x, rowOf(-lat, 256)) !== 100) outsideBad++;
    }
  }
  check(floorBad === 0, `floor is exactly 80 across the full 10 wide, full length (${floorBad} px off)`);
  check(wallBad === 0, `walls rise between 80 and 100 just outside the floor (${wallBad} px off)`);
  check(outsideBad === 0, `terrain beyond Wall Offset stays 100 (${outsideBad} px changed)`);
  const v = brushes.verifyGradeCommit(sInt, gInt.res, gInt.src);
  check(v.requestedCut === 20 && v.effectiveCut === 20, `diagnostics: Cut requested ${v.requestedCut}, applied ${v.effectiveCut}`);
  check(near(v.avgFloorExcavation, 20, 1e-3) && near(v.maxActualCut, 20, 1e-3) && v.maxActualFill === 0, `diagnostics: avg floor lowering ${v.avgFloorExcavation.toFixed(3)}, max cut ${v.maxActualCut}, max fill ${v.maxActualFill}`);
  check(v.floorMissed === 0 && v.maxFloorError <= XQ / 2 + 1e-3 && v.floorModified === v.floorCells && v.floorCells > 0, `diagnostics on the committed 8-bit layer: ${v.floorCells} floor px all changed, 0 missed, max error ${v.maxFloorError.toFixed(3)} <= ${(XQ / 2).toFixed(3)}`);
}

section('Excavation B: Smooth Road and Bank Roads off/on all give 80 on flat ground');
for (const smooth of [false, true]) {
  for (const bank of [false, true]) {
    const pts = straightAt(256).map((p) => ({ ...p, bank: 8 }));
    const s = xState(pts, { grade: { cutDepth: 20, smooth, smoothStrength: 1, bank } });
    grade(s);
    let bad = 0;
    for (let x = 60; x <= 452; x += 3) for (let lat = -5; lat <= 5; lat++) if (!near(at(s, x, rowOf(lat, 256)), 80, 1e-3)) bad++;
    check(bad === 0, `smooth ${smooth ? 'on' : 'off'}, bank ${bank ? 'on' : 'off'}: floor 80 (${bad} px off)`);
  }
}

section('Excavation C: hill 100 -> 120 -> 100, Cut 5');
{
  const hillC = (x) => {
    const u = (x - 256) / 400;
    return Math.abs(u) < 0.5 ? 100 + 20 * Math.cos(Math.PI * u) ** 2 : 100;
  };
  const pts = [{ x: 56, y: 256 }, { x: 256, y: 256 }, { x: 456, y: 256 }];
  for (const [smooth, strength, want] of [
    [false, 1, [95, 115, 95]],
    [true, 0, [95, 115, 95]],
    [true, 0.5, [95, 105, 95]],
    [true, 1, [95, 95, 95]],
  ]) {
    const s = xState(pts, { hw: 12, wo: 24, grade: { cutDepth: 5, smooth, smoothStrength: strength }, terrain: (x) => hillC(x) });
    grade(s);
    const got = [56, 256, 456].map((x) => at(s, x, 256));
    check(got.every((g2, i) => near(g2, want[i], 0.05)), `Smooth ${smooth ? 'on' : 'off'} ${Math.round(strength * 100)}%: start/peak/end ${got.map((g2) => g2.toFixed(2)).join(' / ')} (want ${want.join(' / ')})`);
  }
}

section('Excavation D: hillside leveling (cut side and fill side, floor level across)');
{
  const terrain = (x, y) => 100 + 0.4 * (y - 256) + 5 * Math.sin(x * 0.02);
  const s = xState(straightAt(256), { hw: 12, wo: 24, grade: { cutDepth: 5 }, terrain });
  const g = grade(s);
  let spread = 0;
  let centreErr = 0;
  for (let x = 60; x <= 452; x += 7) {
    const c = at(s, x, 256);
    for (let lat = -12; lat <= 12; lat++) spread = Math.max(spread, Math.abs(at(s, x, rowOf(lat, 256)) - c));
    centreErr = Math.max(centreErr, Math.abs(c - (terrain(x, 256) - 5)));
  }
  check(spread <= 1e-4, `floor level across at every station (max spread ${spread.toFixed(5)})`);
  check(centreErr <= 0.1, `centreline = ground - Cut (max error ${centreErr.toFixed(3)})`);
  const uphill = at(s, 256, rowOf(12, 256)) - g.src[rowOf(12, 256) * W + 256];
  const downhill = at(s, 256, rowOf(-12, 256)) - g.src[rowOf(-12, 256) * W + 256];
  check(uphill < -5 && downhill > -5, `uphill edge cut deeper (${uphill.toFixed(2)}) than the downhill edge (${downhill.toFixed(2)})`);
}

section('Excavation E: Wall Offset changes the walls only');
{
  const runs = [10, 20, 30].map((wo) => {
    const s = xState(straightAt(256), { wo, grade: { cutDepth: 20 } });
    grade(s);
    return { wo, s };
  });
  let floorDiff = 0;
  let outside = 0;
  for (let x = 60; x <= 452; x += 5) {
    for (let lat = -5; lat <= 5; lat++) {
      const r = rowOf(lat, 256);
      if (at(runs[1].s, x, r) !== at(runs[0].s, x, r) || at(runs[2].s, x, r) !== at(runs[0].s, x, r)) floorDiff++;
    }
    for (const { wo, s } of runs) for (const lat of [wo, wo + 5, -wo, -wo - 5]) if (at(s, x, rowOf(lat, 256)) !== 100) outside++;
  }
  check(floorDiff === 0, `floor identical for Wall Offset 5, 15, 25 per side (${floorDiff} px differ)`);
  check(outside === 0, `ground at and beyond each Wall Offset untouched (${outside} px changed)`);
  const mid = runs.map(({ s }) => at(s, 256, rowOf(7, 256)));
  check(mid[0] > mid[1] && mid[1] > mid[2], `wider Wall Offset, gentler wall (lateral 7: ${mid.map((m) => m.toFixed(2)).join(' > ')})`);
}

section('Excavation F: Bank Roads toggle');
{
  const pts = [{ x: 60, y: 420 }, { x: 256, y: 160, bank: 8 }, { x: 452, y: 420 }];
  const make = (bank) => {
    const s = xState(pts, { hw: 20, wo: 40, grade: { cutDepth: 5, bank } });
    const g = grade(s);
    return { s, g };
  };
  const off = make(false);
  const on = make(true);
  // Apex: the polyline point with the smallest y.
  const apex = off.g.res.geo.pts.reduce((a, b) => (b.y < a.y ? b : a));
  const ax = Math.round(apex.x);
  const ay = Math.floor(apex.y);
  const spreadOf = (s) => Math.abs(at(s, ax, ay - 15) - at(s, ax, ay + 15));
  check(spreadOf(off.s) <= 1e-4, `bank off: floor level across at the apex (${spreadOf(off.s).toFixed(4)})`);
  check(spreadOf(on.s) > 1, `bank on: floor tilted across at the apex (${spreadOf(on.s).toFixed(2)})`);
  check(near(at(on.s, ax, ay), at(off.s, ax, ay), 0.6), `centreline height kept by bank (${at(off.s, ax, ay).toFixed(2)} vs ${at(on.s, ax, ay).toFixed(2)})`);
}

section('Excavation G: the excavation survives save and reload');
{
  const s = xState(straightAt(256), { grade: { cutDepth: 20 } });
  grade(s);
  brushes.syncHeightFloatToImageData(s, 0, 0, W - 1, H - 1);
  const png = new PNG({ width: W, height: H });
  png.data = Buffer.from(s.heightImageData.data);
  const decoded = PNG.sync.read(PNG.sync.write(png));
  const loaded = codecX.decodeTrackHeight(decoded, s.mapDef);
  let floorBad = 0;
  let outsideBad = 0;
  for (let x = 60; x <= 452; x += 3) {
    for (let lat = -5; lat <= 5; lat++) if (Math.abs(loaded.values[rowOf(lat, 256) * W + x] - 80) > XQ / 2) floorBad++;
    if (Math.abs(loaded.values[rowOf(20, 256) * W + x] - 100) > XQ / 2) outsideBad++;
  }
  check(floorBad === 0 && outsideBad === 0, `reloaded height PNG: floor 80 and ground 100 within half a level (${floorBad}, ${outsideBad} px off)`);
  const g = { smooth: true, smoothStrength: 0.35, bank: true, cutDepth: 12.5, cutTaper: 40 };
  const back = RG.normalizeGrade(JSON.parse(JSON.stringify({ grade: RG.serializeGrade(g) })).grade);
  check(JSON.stringify(back) === JSON.stringify(RG.normalizeGrade(g)), `grade settings survive JSON save/load (${JSON.stringify(back)})`);
}

section('Excavation H: renderer and physics read the excavated heightmap; a car drives down into it');
{
  const s = xState(straightAt(256), { grade: { cutDepth: 20 } });
  grade(s);
  brushes.syncHeightFloatToImageData(s, 0, 0, W - 1, H - 1);
  const saved = s.heightImageData.data;
  const loaded = codecX.decodeTrackHeight({ width: W, height: H, data: saved }, s.mapDef);
  // mode7-webgl setMapAssets packs round(h * 255 / maxHeight): the editor packs heightFloat, the game
  // packs the decoded PNG. Both must give the saved bytes.
  let editorTex = 0;
  let gameTex = 0;
  for (let i = 0; i < W * H; i++) {
    if (clampN(Math.round(s.heightFloat[i] * (255 / XMAXH)), 0, 255) !== saved[i * 4]) editorTex++;
    if (clampN(Math.round(loaded.values[i] * (255 / XMAXH)), 0, 255) !== saved[i * 4]) gameTex++;
  }
  check(editorTex === 0 && gameTex === 0, `renderer height texture = saved layer, editor and game (${editorTex}, ${gameTex} px differ)`);
  const surf = { width: W, height: H, data: new Uint8ClampedArray(W * H * 4).fill(255) };
  const track = new Track(surf, loaded, { id: 'excavation-h', ...s.mapDef }, null, null);
  const floorPhys = track.getHeightAt(256.5, 256.3);
  const outsidePhys = track.getHeightAt(256.5, 256 + 20);
  check(Math.abs(floorPhys - 80) <= XQ / 2 && Math.abs(outsidePhys - 100) <= XQ / 2, `Track.getHeightAt (physics): floor ${floorPhys.toFixed(2)}, ground ${outsidePhys.toFixed(2)}`);

  // A tapered cut: the road starts at ground level and runs down into a 20-deep groove.
  const lab = await from('tools/physics-lab/lib.mjs');
  const dm = await from('public/src/sim/damage-model.js');
  const sim = await lab.loadSim(ROOT);
  const builds = lab.labBuilds(sim);
  const pts = [{ x: 10, y: 256 }, { x: 256, y: 256 }, { x: 502, y: 256 }];
  const sg = xState(pts, { hw: 12, wo: 18, grade: { cutDepth: 20, cutTaper: 140 } });
  grade(sg);
  const rgba = codecX.encodeHeightValues(sg.heightFloat, XMAXH);
  const values = codecX.decodeHeightValues(rgba, W, H, { maxHeight: XMAXH });
  const X0 = 20;
  const hAt = (x, y) => RG.bilinear(values, W, H, x + X0, y + 256);
  const strip = lab.makeStrip({ surface: 'DIRT_TRACK', height: hAt });
  strip.heightValues = values;
  strip.mapDef = { maxHeight: XMAXH };
  let geomDamage = 0;
  dm.setDamageObserver((r, cause, amt) => {
    if (['rough', 'scrape', 'bottomOut', 'landing'].includes(cause)) geomDamage += amt;
  });
  for (const id of Object.keys(builds)) {
    const { racer } = lab.spawnOnStrip(sim, builds[id], strip, { speed: 15, seed: 5 });
    const z0 = racer.z;
    let floorZ = null;
    let t = 0;
    geomDamage = 0;
    for (; t < 60 * 10 && racer.x < 300; t++) {
      const st = clampN(-racer.y * 0.08 - wrap(racer.heading) * 2.2, -1, 1);
      lab.stepOnStrip(sim, racer, strip, lab.withManualShifts(racer, { throttle: 0.8, steer: st }), t);
      if (racer.x > 200 && floorZ === null && !racer.airborne) floorZ = racer.z;
    }
    check(z0 > 99 && floorZ !== null && Math.abs(floorZ - 80) < 1 && geomDamage === 0, `${id}: drives from the ground (${z0.toFixed(1)}) down into the groove (${floorZ === null ? 'never' : floorZ.toFixed(1)}), no geometry damage (${geomDamage.toFixed(2)})`);
    // Then turn into the wall: 20 high over 6 is a face, the car stays in the groove.
    racer.heading = 1.1;
    const v = Math.hypot(racer.vx, racer.vy);
    racer.vx = Math.cos(1.1) * v;
    racer.vy = Math.sin(1.1) * v;
    let maxLat = Math.abs(racer.y);
    for (let k = 0; k < 60; k++, t++) {
      lab.stepOnStrip(sim, racer, strip, lab.withManualShifts(racer, { throttle: 1, steer: 0 }), t);
      maxLat = Math.max(maxLat, Math.abs(racer.y));
    }
    check(maxLat < 18, `${id}: the groove wall holds it (max lateral ${maxLat.toFixed(1)} < Wall Offset 18)`);
  }
  dm.setDamageObserver(null);
}

section('Excavation I: preview is stable (same settings, same bytes; never accumulates)');
{
  const s = xState(straightAt(256), { grade: { cutDepth: 20 } });
  const S = s.heightFloat.slice();
  const first = brushes.gradeSplineHeights(s, 'branch:0', { src: S, addWalls: false });
  const ref = s.heightFloat.slice();
  let stable = true;
  for (let k = 0; k < 10; k++) {
    s.mapDef.branches[0].grade.cutDepth = k % 2 ? 5 : 20; // move the slider and back
    s.heightFloat.set(S);
    brushes.gradeSplineHeights(s, 'branch:0', { src: S, addWalls: false });
  }
  s.mapDef.branches[0].grade.cutDepth = 20;
  s.heightFloat.set(S);
  brushes.gradeSplineHeights(s, 'branch:0', { src: S, addWalls: false });
  stable = sameBytes(new Uint8Array(ref.buffer), new Uint8Array(s.heightFloat.buffer));
  check(Boolean(first.rect) && stable, 'eleven recomputes with the slider moved in between: identical heights');
  check(at(s, 256, 256) === 80, `still 80 after the preview loop (${at(s, 256, 256)})`);
}

section('Excavation J: sampling independence');
{
  const a = xState(straightAt(256, 3), { grade: { cutDepth: 20 } });
  const b = xState(straightAt(256, 9), { grade: { cutDepth: 20 } });
  grade(a);
  grade(b);
  let diff = 0;
  for (let x = 60; x <= 452; x += 2) for (let lat = -12; lat <= 12; lat++) diff = Math.max(diff, Math.abs(at(a, x, rowOf(lat, 256)) - at(b, x, rowOf(lat, 256))));
  check(diff <= 1e-3, `3 vs 9 control points on the same line: same groove (max diff ${diff.toExponential(2)})`);
}

section('Intersections: lanes inside a road grade; crossings and side-by-side roads keep protection');
{
  // Main loop with a long straight top edge at y = 200, half-width 40, flat ground at 100.
  const loop = [
    { x: 40, y: 200 }, { x: 150, y: 200 }, { x: 256, y: 200 }, { x: 362, y: 200 }, { x: 472, y: 200 },
    { x: 472, y: 470 }, { x: 256, y: 470 }, { x: 40, y: 470 },
  ];
  const withBranch = (points, g = { cutDepth: 10 }, hw = 8, wo = 16) => {
    const s = makeState({ maxHeight: XMAXH, trackHalfWidth: 40, wallOffset: 60, controlPoints: loop, branches: [{ terrainMix: 0.5, halfWidth: hw, wallOffset: wo, points, grade: g }] }, () => 100);
    const gr = grade(s);
    return { s, ...gr, v: brushes.verifyGradeCommit(s, gr.res, gr.src) };
  };

  // A rut inside the main road, running along it: fully excavated.
  const lane = withBranch([{ x: 120, y: 210 }, { x: 256, y: 214 }, { x: 392, y: 210 }]);
  check(lane.v.floorMissed === 0 && lane.res.stats.protected === 0 && lane.v.laneCells > 0, `lane inside the main road: every floor px reaches its target (${lane.v.floorMissed} missed, ${lane.res.stats.protected} protected, ${lane.v.laneCells} lane px)`);
  check(near(at(lane.s, 256, 214), 90, 1e-3), `lane floor lowered by Cut 10 (${at(lane.s, 256, 214)})`);

  // The same rut wandering across the road at ~58 deg mid-run is still a lane.
  const wander = withBranch([{ x: 160, y: 220 }, { x: 200, y: 222 }, { x: 222, y: 186 }, { x: 300, y: 184 }, { x: 340, y: 186 }]);
  check(wander.v.floorMissed === 0 && wander.res.stats.protected === 0, `rut that wanders across the road: fully excavated (${wander.v.floorMissed} missed, ${wander.res.stats.protected} protected)`);

  // A crossing at 90 deg: the main floor is left alone, the branch is cut outside it, and the
  // diagnostics say where and why the floor missed its target.
  const cross = withBranch([{ x: 256, y: 100 }, { x: 256, y: 200 }, { x: 256, y: 300 }]);
  let mainTouched = 0;
  for (let y = 166; y <= 234; y++) for (let x = 246; x <= 266; x++) if (at(cross.s, x, y) !== 100) mainTouched++;
  check(mainTouched === 0, `crossing: main floor untouched (${mainTouched} px changed)`);
  check(near(at(cross.s, 256, 120), 90, 1e-3), `crossing: branch cut outside the main road (${at(cross.s, 256, 120)})`);
  check(cross.v.missedProtected > 0 && cross.v.missedProtected === cross.v.floorMissed, `crossing: diagnostics report the protected floor (${cross.v.missedProtected} px)`);

  // Side by side, floors apart (on the straight; the loop bulges toward it near its corners): the
  // branch's wall blend does not reach onto the main floor.
  const side = withBranch([{ x: 190, y: 146 }, { x: 256, y: 146 }, { x: 322, y: 146 }], { cutDepth: 10 }, 8, 30);
  let sideTouched = 0;
  for (let y = 160; y <= 240; y++) for (let x = 150; x <= 360; x += 3) if (at(side.s, x, y) !== 100) sideTouched++;
  check(sideTouched === 0 && side.res.stats.lane === 0, `side by side: main floor untouched by the branch walls (${sideTouched} px changed, ${side.res.stats.lane} lane px)`);
}

section('Committed-height diagnostics: clipping and Re-level only');
{
  const s = xState(straightAt(256), { hw: 10, wo: 20, grade: { cutDepth: 20 }, terrain: () => 8 });
  const g = grade(s);
  const v = brushes.verifyGradeCommit(s, g.res, g.src);
  check(v.floorMissed > 0 && v.missedClippedLow === v.floorMissed && near(v.avgFloorExcavation, 8, 1e-3), `cut below 0: ${v.missedClippedLow} floor px reported clipped at 0, floor lowered avg ${v.avgFloorExcavation.toFixed(2)} of Cut 20`);
  const s2 = xState(straightAt(256), { grade: { cutDepth: 20 } });
  const S = s2.heightFloat.slice();
  const r2 = brushes.gradeSplineHeights(s2, 'branch:0', { src: S, addWalls: false, override: { smooth: false, cutDepth: 0 } });
  const v2 = brushes.verifyGradeCommit(s2, r2, S);
  check(v2.requestedCut === 20 && v2.effectiveCut === 0 && v2.avgFloorExcavation === 0, `Re-level only: Cut 20 requested, 0 applied, floor lowered ${v2.avgFloorExcavation}`);
}

section('Wall height scales with Max Height');
{
  const riseAt = (maxHeight, wallHeight) => brushes.wallHeightWorld({ maxHeight, wallHeight });
  check(near(riseAt(44, 10), 10), `wallHeight 10 at Max Height 44 is 10 u (${riseAt(44, 10)})`);
  check(near(riseAt(88, 10), 20), `wallHeight 10 at Max Height 88 is 20 u (${riseAt(88, 10)})`);
  check(near(brushes.wallHeightWorld({ maxHeight: 44 }), WALL_HEIGHT), 'missing wallHeight uses the 7.5 default');

  const stampBand = (maxHeight, wallHeight) => {
    const s = makeState(branchMap(ABC, { halfWidth: 20, wallOffset: 36, grade: { cutDepth: 4 } }, { maxHeight, wallHeight }), () => 20);
    s.mapDef.maxHeight = maxHeight;
    const src1 = s.heightFloat.slice();
    brushes.gradeSplineHeights(s, 'branch:0', { src: src1, addWalls: true });
    const band1 = at(s, 256, 256 + 40);
    paintWalls(s);
    const src2 = s.heightFloat.slice();
    brushes.gradeSplineHeights(s, 'branch:0', { src: src2, addWalls: true });
    const band2 = at(s, 256, 256 + 40);
    return { band1, band2, rise: brushes.wallHeightWorld(s.mapDef) };
  };

  const d44 = stampBand(44, 10);
  check(near(d44.band1, 20 + 10, 1e-4) && near(d44.band2, d44.band1, 1e-4), `Max Height 44, wallHeight 10: WALL band = ground + 10 and does not stack (${d44.band1.toFixed(2)})`);
  const d88 = stampBand(88, 10);
  check(near(d88.band1, 20 + 20, 1e-4) && near(d88.band2, d88.band1, 1e-4), `Max Height 88, wallHeight 10: WALL band = ground + 20 and does not stack (${d88.band1.toFixed(2)})`);

  const paint = makeState(branchMap(ABC, { halfWidth: 20, wallOffset: 36 }, { maxHeight: 88, wallHeight: 10 }), () => 20);
  paint.mapImageData = { data: new Uint8ClampedArray(W * H * 4) };
  brushes.stampSplineToTrackLayers(paint, SURFACE_TYPES.DIRT, 'branch:0', { addWalls: true });
  check(near(at(paint, 256, 256 + 40), 20 + 20, 1e-3), `paint-only stamp uses scaled wall height (${at(paint, 256, 256 + 40).toFixed(2)})`);
}

section('Shoulders: offroad beside dirt track, blending to grass beside pavement');
{
  const line = [{ x: 60, y: 256, terrainMix: 0 }, { x: 256, y: 256, terrainMix: 0.5 }, { x: 450, y: 256, terrainMix: 0.5 }];
  for (const under of ['GRASS', 'OUT_OF_BOUNDS', 'WALL']) {
    const s = makeState(branchMap(line, { halfWidth: 18, wallOffset: 40 }), () => 20);
    s.mapImageData = { data: new Uint8ClampedArray(W * H * 4) };
    const d = s.surfaceImageData.data;
    for (let i = 0; i < W * H; i++) d.set([...SURFACE_COLORS[under], 255], i * 4);
    brushes.stampSplineToTrackLayers(s, SURFACE_TYPES.PAVEMENT, 'branch:0', { addWalls: true });
    const code = (x, y) => brushes.classifySurfaceRGB(...d.subarray((y * W + x) * 4, (y * W + x) * 4 + 3));
    const green = (x) => {
      let g = 0;
      for (let y = 285; y < 294; y++) for (let k = -6; k <= 6; k++) {
        const i = (y * W + x + k) * 4;
        g += s.mapImageData.data[i + 1] - s.mapImageData.data[i];
      }
      return g;
    };
    let bad = 0;
    for (let x = 230; x <= 380; x++) for (const y of [220, 230, 280, 290]) if (code(x, y) !== SURFACE_TYPES.OFFROAD) bad++;
    check(bad === 0, `over ${under}: dirt track shoulder is offroad (${bad} px are not)`);
    check(code(110, 288) === SURFACE_TYPES.GRASS, `over ${under}: pavement shoulder is grass`);
    check(code(330, 300) === SURFACE_TYPES.WALL, `over ${under}: the wall follows the shoulder`);
    check(green(110) > green(190) && green(190) > green(330), `over ${under}: the look fades from grass to offroad (${green(110)} > ${green(190)} > ${green(330)})`);
  }
}

section('Walls stand the set height above their own ground');
{
  // Side slope with a hollow beside the road: each side has its own ground height.
  const terrain = (x, y) => 14 + 0.05 * (y - 256) + 1.2 * Math.sin(x * 0.03);
  const cases = [
    ['plain', {}],
    ['raised road', { smooth: true, smoothStrength: 1 }],
    ['cut', { cutDepth: 6 }],
    ['banked', { bank: true }],
  ];
  const curve = [{ x: 60, y: 200 }, { x: 180, y: 290, bank: 16 }, { x: 320, y: 220, bank: 16 }, { x: 450, y: 300 }];
  const stampers = {
    graded: (s, t) => {
      const src = s.heightFloat.slice();
      const res = brushes.gradeSplineHeights(s, t, { src, addWalls: true });
      paintWalls(s, t);
      brushes.dropUnpaintedWalls(s, res, src);
    },
    'paint only': (s, t) => brushes.stampSplineToTrackLayers(s, SURFACE_TYPES.PAVEMENT, t, { addWalls: true }),
  };
  // Worst |wall top - (ground + rise)| over every WALL pixel, against the untouched terrain.
  const worst = (s, ground, rise) => {
    const d = s.surfaceImageData.data;
    let bad = 0;
    let n = 0;
    for (let i = 0; i < W * H; i++) {
      if (!(d[i * 4] > 200 && d[i * 4 + 1] < 60 && d[i * 4 + 2] < 60)) continue;
      n++;
      bad = Math.max(bad, Math.abs(s.heightFloat[i] - (ground(i % W, (i / W) | 0) + rise)));
    }
    return { bad, n };
  };
  const make = (map, ground) => {
    const s = makeState(map, ground);
    s.mapImageData = { data: new Uint8ClampedArray(W * H * 4) };
    return s;
  };
  for (const [how, stamp] of Object.entries(stampers)) {
    for (const [name, g] of cases) {
      const s = make(branchMap(curve, { halfWidth: 18, wallOffset: 34, grade: g }, { wallHeight: 5 }), terrain);
      stamp(s, 'branch:0');
      const first = worst(s, terrain, 5);
      check(first.n > 5000 && first.bad < 1e-3, `${how}, ${name}: every wall pixel is its own ground + 5 (off by ${first.bad.toFixed(3)}, ${first.n} px)`);
      stamp(s, 'branch:0');
      stamp(s, 'branch:0');
      const again = worst(s, terrain, 5);
      check(again.bad < 0.8, `${how}, ${name}: stamping three times does not stack (off by ${again.bad.toFixed(3)})`);
    }
    // A road along the foot of a cliff: a wall lower than the ground beside it is still a wall.
    {
      const cliff = (x, y) => (y > 256 + 44 ? 40 : 12);
      const s = make(branchMap([{ x: 60, y: 256 }, { x: 256, y: 256 }, { x: 450, y: 256 }], { halfWidth: 18, wallOffset: 34 }, { maxHeight: 88, wallHeight: 5 }), cliff);
      const top = () => {
        let m = 0;
        for (let i = 0; i < W * H; i++) if (s.surfaceImageData.data[i * 4] > 200 && s.surfaceImageData.data[i * 4 + 1] < 60) m = Math.max(m, s.heightFloat[i]);
        return m;
      };
      stamp(s, 'branch:0');
      stamp(s, 'branch:0');
      const second = top();
      for (let k = 0; k < 4; k++) stamp(s, 'branch:0');
      check(top() <= 40 + 10 + 0.1 && top() - second < 0.5, `${how}, cliff foot: repeated stamps settle (${second.toFixed(2)} -> ${top().toFixed(2)})`);
    }
    // Two roads whose wall rings touch and overlap: neither builds on the other's walls.
    for (const gap of [72, 76, 82]) {
      const line = (y) => [{ x: 60, y }, { x: 256, y }, { x: 450, y }];
      const s = make(branchMap(line(200), { halfWidth: 18, wallOffset: 34 }, { wallHeight: 5 }), terrain);
      s.mapDef.branches.push({ terrainMix: 0.5, halfWidth: 18, wallOffset: 34, points: line(200 + gap) });
      stamp(s, 'branch:0');
      stamp(s, 'branch:1');
      stamp(s, 'branch:0');
      const r = worst(s, terrain, 5);
      check(r.bad < 0.8, `${how}, roads ${gap} apart: walls beside each other stay at ground + 5 (off by ${r.bad.toFixed(3)})`);
    }
  }
}

section('Remove Walls flattens the active spline only');
{
  const other = [
    { x: 56, y: 120 },
    { x: 256, y: 120 },
    { x: 456, y: 120 },
  ];
  const s = makeState({
    maxHeight: 44,
    trackHalfWidth: 4,
    wallOffset: 8,
    controlPoints: FAR_LOOP,
    branches: [
      { terrainMix: 0.5, halfWidth: 20, wallOffset: 36, points: ABC },
      { terrainMix: 0.5, halfWidth: 16, wallOffset: 28, points: other },
    ],
  }, () => 18);
  s.mapImageData = { data: new Uint8ClampedArray(W * H * 4) };
  const grass = SURFACE_COLORS.GRASS;
  const surf = s.surfaceImageData.data;
  for (let i = 0; i < surf.length; i += 4) {
    surf[i] = grass[0];
    surf[i + 1] = grass[1];
    surf[i + 2] = grass[2];
    surf[i + 3] = 255;
  }
  brushes.stampSplineToTrackLayers(s, SURFACE_TYPES.DIRT, 'branch:0', { addWalls: true });
  brushes.stampSplineToTrackLayers(s, SURFACE_TYPES.DIRT, 'branch:1', { addWalls: true });

  const wallY = 256 + 40;
  const roadH = at(s, 256, 256);
  const shoulderH = at(s, 256, 256 + 28);
  const wallH = at(s, 256, wallY);
  const otherWallH = at(s, 256, 120 + 32);
  const surfAt = (x, y) => {
    const i = (y * W + x) * 4;
    return brushes.classifySurfaceRGB(surf[i], surf[i + 1], surf[i + 2]);
  };
  check(wallH > roadH + 5, `branch 0 wall starts raised (${wallH.toFixed(2)} vs road ${roadH.toFixed(2)})`);
  check(surfAt(256, wallY) === SURFACE_TYPES.WALL, 'branch 0 wall pixel is WALL paint');
  check(surfAt(256, 120 + 32) === SURFACE_TYPES.WALL, 'branch 1 wall pixel is WALL paint');

  const before = s.heightFloat.slice();
  const res = brushes.removeSplineWallHeights(s, 'branch:0');
  check(res.count > 0, `Remove Walls touched ${res.count} pixels`);
  check(at(s, 256, 256) === roadH, 'road height unchanged');
  check(at(s, 256, 256 + 28) === shoulderH, 'shoulder height unchanged');
  check(at(s, 256, wallY) < wallH - 3, `wall ridge flattened (${wallH.toFixed(2)} -> ${at(s, 256, wallY).toFixed(2)})`);
  check(Math.abs(at(s, 256, wallY) - 18) < 1.5, `flattened wall blends toward surrounding ground (${at(s, 256, wallY).toFixed(2)})`);
  check(near(at(s, 256, 120 + 32), otherWallH, 1e-6), 'other spline wall height unchanged');
  check(surfAt(256, wallY) === SURFACE_TYPES.WALL, 'WALL paint stays after Remove Walls');

  let leaked = 0;
  for (let i = 0; i < before.length; i++) {
    if (s.heightFloat[i] === before[i]) continue;
    const x = i % W;
    const y = (i / W) | 0;
    if (surfAt(x, y) !== SURFACE_TYPES.WALL) leaked++;
  }
  check(leaked === 0, `Remove Walls changed only WALL pixels (${leaked} non-wall writes)`);
}

function clampN(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}
function wrap(a) {
  let x = a;
  while (x > Math.PI) x -= Math.PI * 2;
  while (x < -Math.PI) x += Math.PI * 2;
  return x;
}

console.log(`\n${checks - failures}/${checks} checks passed`);
if (failures) {
  console.log(`${failures} FAILED`);
  process.exit(1);
}
