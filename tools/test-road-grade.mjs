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
const { WALL_HEIGHT } = await from('public/src/track-data.js');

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

  // Wall band: anchored to the rim, does not stack on a re-stamp.
  const sw = makeState(branchMap(ABC, { halfWidth: 20, wallOffset: 36, grade: { cutDepth: 4 } }), () => 20);
  const src1 = sw.heightFloat.slice();
  brushes.gradeSplineHeights(sw, 'branch:0', { src: src1, addWalls: true });
  const band1 = at(sw, 256, 256 + 40);
  const src2 = sw.heightFloat.slice();
  brushes.gradeSplineHeights(sw, 'branch:0', { src: src2, addWalls: true });
  const band2 = at(sw, 256, 256 + 40);
  check(near(band1, 20 + WALL_HEIGHT, 1e-4) && near(band2, band1, 1e-4), `WALL band = rim + ${WALL_HEIGHT} and does not stack (${band1.toFixed(2)} -> ${band2.toFixed(2)})`);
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
