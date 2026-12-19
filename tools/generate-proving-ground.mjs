// Stamp the Proving Ground PNGs from the recipes in public/src/dev/proving-ground.js.
//
//   node tools/generate-proving-ground.mjs
//
// Heights are written analytically with no blur, in the 16-bit 'rg16' encoding, so calibrated
// grades survive exactly. Writes public/assets/dev-maps/proving-ground-{map,surface,height,mud,
// scenery,preview}.png and prints a digest of the height and surface layers.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import { SCENERY_COLORS, SURFACE_COLORS, SURFACE_TYPES as S } from '../public/src/track-data.js';
import { encodeHeightValues, HEIGHT_ENCODINGS } from '../public/src/height-codec.js';
import {
  L14_WATER, PG_BASE, PG_MAX_HEIGHT, PG_SIZE, PG_WALL_HEIGHT, PROVING_GROUND_MAP, X02,
  branchSample, interiorSample, lapGeometry, lapSample, laneById,
} from '../public/src/dev/proving-ground.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const N = PG_SIZE;
const SURF_CODES = Object.keys(SURFACE_COLORS); // index -> surface name
const CODE = Object.fromEntries(SURF_CODES.map((k, i) => [k, i]));
const WALL = CODE.WALL;
const OFFROAD = CODE.OFFROAD;

const surf = new Uint8Array(N * N).fill(OFFROAD);
const height = new Float64Array(N * N).fill(PG_BASE);
const isWall = new Uint8Array(N * N);
const interior = new Uint8Array(N * N);

// 1. Interior: lanes and pads, sampled analytically at pixel centres.
const t0 = Date.now();
for (let y = 0; y < N; y++) {
  for (let x = 0; x < N; x++) {
    const smp = interiorSample(x + 0.5, y + 0.5);
    if (!smp) continue;
    const i = y * N + x;
    interior[i] = 1;
    if (smp.wall) { isWall[i] = 1; surf[i] = WALL; continue; }
    surf[i] = CODE[smp.surface];
    height[i] = smp.h;
  }
}

// 2. Lap and branches: nearest-centreline stamping. A pixel within a route's half-width is road
//    (nearest route wins); within its wall offset and not road anywhere it is wall.
const geo = lapGeometry();
const routes = [
  { pts: geo.main, closed: true, sample: (s, lat) => lapSample(s, lat) },
  ...geo.branches.map((b, k) => ({ pts: b.pts, closed: false, sample: (s, lat) => branchSample(k, s, lat) })),
];
const roadNorm = new Float32Array(N * N).fill(Infinity);
const roadRoute = new Int8Array(N * N).fill(-1);
const roadS = new Float32Array(N * N);
const roadLat = new Float32Array(N * N);
const wallCand = new Uint8Array(N * N);
routes.forEach((route, ri) => {
  const { pts, closed } = route;
  const nSeg = closed ? pts.length : pts.length - 1;
  let s0 = 0;
  for (let k = 0; k < nSeg; k++) {
    const a = pts[k];
    const b = pts[(k + 1) % pts.length];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    if (len < 1e-9) continue;
    const tx = dx / len;
    const ty = dy / len;
    const wo = Math.max(a.wallOffset, b.wallOffset) + 1;
    const x0 = Math.max(0, Math.floor(Math.min(a.x, b.x) - wo));
    const x1 = Math.min(N - 1, Math.ceil(Math.max(a.x, b.x) + wo));
    const y0 = Math.max(0, Math.floor(Math.min(a.y, b.y) - wo));
    const y1 = Math.min(N - 1, Math.ceil(Math.max(a.y, b.y) + wo));
    for (let py = y0; py <= y1; py++) {
      for (let px = x0; px <= x1; px++) {
        const i = py * N + px;
        if (interior[i]) continue;
        const rx = px + 0.5 - a.x;
        const ry = py + 0.5 - a.y;
        // Clamp to the segment: on the outside of a bend the wedge between two segments projects
        // past both, and only the shared endpoint covers it.
        let t = (rx * tx + ry * ty) / len;
        if (t < 0) t = 0; else if (t > 1) t = 1;
        const along = t * len;
        const ex = rx - tx * along;
        const ey = ry - ty * along;
        const d = Math.hypot(ex, ey);
        const hw = a.halfWidth + (b.halfWidth - a.halfWidth) * t;
        const wOff = a.wallOffset + (b.wallOffset - a.wallOffset) * t;
        if (d <= hw) {
          const norm = d / hw;
          if (norm < roadNorm[i]) {
            roadNorm[i] = norm;
            roadRoute[i] = ri;
            roadS[i] = s0 + along;
            roadLat[i] = (ex * -ty + ey * tx) >= 0 ? d : -d; // + is right of travel (nx = -ty, ny = tx)
          }
        } else if (d <= wOff) {
          wallCand[i] = 1;
        }
      }
    }
    s0 += len;
  }
});
for (let i = 0; i < N * N; i++) {
  if (roadRoute[i] >= 0) {
    const smp = routes[roadRoute[i]].sample(roadS[i], roadLat[i]);
    surf[i] = CODE[smp.surface];
    height[i] = PG_BASE + smp.h;
  } else if (wallCand[i] && !interior[i]) {
    surf[i] = WALL;
    isWall[i] = 1;
  }
}

// 3. Wall tops: highest neighbouring ground within 10 px, plus the standard wall height.
const R = 10;
const ground = new Float64Array(N * N);
for (let i = 0; i < N * N; i++) ground[i] = isWall[i] ? -Infinity : height[i];
const rowMax = new Float64Array(N * N);
for (let y = 0; y < N; y++) {
  for (let x = 0; x < N; x++) {
    let m = -Infinity;
    for (let k = Math.max(0, x - R); k <= Math.min(N - 1, x + R); k++) m = Math.max(m, ground[y * N + k]);
    rowMax[y * N + x] = m;
  }
}
for (let y = 0; y < N; y++) {
  for (let x = 0; x < N; x++) {
    const i = y * N + x;
    if (!isWall[i]) continue;
    let m = -Infinity;
    for (let k = Math.max(0, y - R); k <= Math.min(N - 1, y + R); k++) m = Math.max(m, rowMax[k * N + x]);
    height[i] = (Number.isFinite(m) ? m : PG_BASE) + PG_WALL_HEIGHT;
  }
}
let hMin = Infinity;
let hMax = -Infinity;
for (let i = 0; i < N * N; i++) { hMin = Math.min(hMin, height[i]); hMax = Math.max(hMax, height[i]); }
if (hMin < 0 || hMax > PG_MAX_HEIGHT) throw new Error(`Heights ${hMin}..${hMax} outside 0..${PG_MAX_HEIGHT}`);

// 4. Layers.
const surfaceRgba = new Uint8Array(N * N * 4);
for (let i = 0; i < N * N; i++) {
  const c = SURFACE_COLORS[SURF_CODES[surf[i]]];
  surfaceRgba.set([c[0], c[1], c[2], 255], i * 4);
}
const heightRgba = encodeHeightValues(height, PG_MAX_HEIGHT, HEIGHT_ENCODINGS.RG16);
const mudRgba = new Uint8Array(N * N * 4); // fully transparent: rain changes grip, adds no mud
const sceneryRgba = new Uint8Array(N * N * 4);
const paint = (x, y, rgb) => { const i = (y * N + x) * 4; sceneryRgba.set([rgb[0], rgb[1], rgb[2], 255], i); };
// X02 boulder row.
for (let by = 2520; by <= 2680; by += 40) {
  for (let y = by - 6; y <= by + 6; y++) for (let x = X02.boulderX - 6; x <= X02.boulderX + 6; x++) {
    if ((x - X02.boulderX) ** 2 + (y - by) ** 2 <= 36) paint(x, y, SCENERY_COLORS.STATIC_BOULDER);
  }
}
// S03 water: a rectangle over the dip, rim on base-height ground, so the level sits at PG_BASE.
const water = geo.features.water;
let wy0 = Infinity;
let wy1 = -Infinity;
let wx = 0;
for (let i = 0; i < geo.main.length; i++) {
  if (geo.cum[i] >= water[0] && geo.cum[i] <= water[1]) { wy0 = Math.min(wy0, geo.main[i].y); wy1 = Math.max(wy1, geo.main[i].y); wx = geo.main[i].x; }
}
for (let y = Math.floor(wy0) - 4; y <= Math.ceil(wy1) + 4; y++) for (let x = Math.floor(wx - 52); x <= Math.ceil(wx + 52); x++) paint(x, y, SCENERY_COLORS.WATER_POOL);

// S03 deep water in lane L14. The game levels a pool at the lowest of its edge pixels and their
// outside neighbours, so the pool also covers the lane walls: its long edges are wall tops and
// its ends are flat lane floor (PG_BASE), and the level settles at PG_BASE.
{
  const lane = laneById('L14');
  for (let y = lane.yc - lane.half - 4; y <= lane.yc + lane.half + 4; y++) {
    for (let x = lane.x0 + L14_WATER.u0 - 10; x <= lane.x0 + L14_WATER.u1 + 10; x++) paint(x, y, SCENERY_COLORS.WATER_POOL);
  }
}

// Visual map: surface palette with hill shading, checkered start line.
const PALETTE = {
  OFFROAD: [62, 98, 48], GRASS: [84, 140, 56], MUD: [96, 66, 38], WALL: [196, 64, 56], OUT_OF_BOUNDS: [90, 20, 20],
  PAVEMENT: [92, 94, 104], DIRT: [176, 124, 72], DIRT_TRACK: [146, 96, 58], ROCKS: [128, 120, 116],
  BOOST: [40, 220, 230], PIT_STRIP: [200, 80, 200], START_FINISH: [235, 235, 235],
};
const mapRgba = new Uint8Array(N * N * 4);
for (let y = 0; y < N; y++) {
  for (let x = 0; x < N; x++) {
    const i = y * N + x;
    const name = SURF_CODES[surf[i]];
    let c = PALETTE[name];
    if (name === 'START_FINISH' && ((x >> 2) + (y >> 2)) % 2) c = [24, 24, 24];
    const hx = height[y * N + Math.max(0, x - 1)] - height[y * N + Math.min(N - 1, x + 1)];
    const hy = height[Math.max(0, y - 1) * N + x] - height[Math.min(N - 1, y + 1) * N + x];
    const shade = Math.max(0.55, Math.min(1.45, 1 + (hx + hy) * 0.35));
    mapRgba.set([Math.min(255, c[0] * shade), Math.min(255, c[1] * shade), Math.min(255, c[2] * shade), 255], i * 4);
  }
}
const PV = 512;
const previewRgba = new Uint8Array(PV * PV * 4);
const f = N / PV;
for (let y = 0; y < PV; y++) for (let x = 0; x < PV; x++) {
  const acc = [0, 0, 0];
  for (let k = 0; k < f; k++) for (let j = 0; j < f; j++) {
    const i = ((y * f + k) * N + x * f + j) * 4;
    acc[0] += mapRgba[i]; acc[1] += mapRgba[i + 1]; acc[2] += mapRgba[i + 2];
  }
  previewRgba.set([acc[0] / f / f, acc[1] / f / f, acc[2] / f / f, 255], (y * PV + x) * 4);
}

const outDir = path.join(ROOT, 'public', 'assets', 'dev-maps');
fs.mkdirSync(outDir, { recursive: true });
const write = (rel, w, h, data) => {
  const png = new PNG({ width: w, height: h });
  png.data = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  fs.writeFileSync(path.join(ROOT, 'public', rel), PNG.sync.write(png, { colorType: 6 }));
};
const A = PROVING_GROUND_MAP.assets;
write(A.surface, N, N, surfaceRgba);
write(A.height, N, N, heightRgba);
write(A.mud, N, N, mudRgba);
write(A.scenery, N, N, sceneryRgba);
write(A.map, N, N, mapRgba);
write(A.preview, PV, PV, previewRgba);

const digest = crypto.createHash('sha256').update(heightRgba).update(surfaceRgba).update(sceneryRgba).digest('hex').slice(0, 16);
console.log(`Proving Ground v${PROVING_GROUND_MAP.version}: ${N}x${N}, heights ${hMin.toFixed(2)}..${hMax.toFixed(2)} wu, lap ${geo.total.toFixed(0)} wu, digest ${digest}, ${((Date.now() - t0) / 1000).toFixed(1)} s`);
