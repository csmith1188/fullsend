// Zero-dependency Node.js asset generator for Full Send.
// Generates:
//   assets/track-map.png      (1024x1024 visual rallycross circuit)
//   assets/track-surface.png  (1024x1024 color-coded collision/surface lookup)
//   assets/track-height.png   (1024x1024 grayscale vertical heightmap)
//   assets/suv-sprites.png     (1024x48, 16-angle 64x48 offroad SUV sprite sheet)
//   assets/minivan-sprites.png (1024x48, 16-angle 64x48 mom's minivan sprite sheet)

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { PNG } from 'pngjs';
import { writeCupTrophies } from './generate-cup-trophies.mjs';
import {
  MAPS,
  WALL_THICKNESS,
  WALL_HEIGHT,
  MAX_TERRAIN_HEIGHT,
  SURFACE_COLORS,
  SCENERY_COLORS,
  SCENERY_TYPES,
  buildTrackSpline,
  buildBranchSpline,
  getBranchTerrainMix,
  sampleSplineAtT,
  isTInDirtRanges,
} from '../public/src/track-data.js';
import { decodeHeightValues } from '../public/src/height-codec.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const ASSETS_DIR = path.join(ROOT, 'public', 'assets');
const MAPS_DIR = path.join(ASSETS_DIR, 'maps');
fs.mkdirSync(ASSETS_DIR, { recursive: true });
fs.mkdirSync(MAPS_DIR, { recursive: true });

// ---------------------------------------------------------------------------
// Minimal PNG encoder (RGBA, 8-bit, zlib-compressed)
// ---------------------------------------------------------------------------
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePNG(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter None
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }

  const compressed = zlib.deflateSync(raw, { level: 6 });
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// Deterministic hash noise for terrain texture
function hash2(x, y) {
  let h = (x * 374761393 + y * 668265263) ^ 0x5bf03635;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function setPx(buf, w, x, y, r, g, b, a = 255) {
  if (x < 0 || y < 0 || x >= w) return;
  const idx = (y * w + x) * 4;
  if (idx < 0 || idx + 3 >= buf.length) return;
  buf[idx] = clamp(Math.round(r), 0, 255);
  buf[idx + 1] = clamp(Math.round(g), 0, 255);
  buf[idx + 2] = clamp(Math.round(b), 0, 255);
  buf[idx + 3] = clamp(Math.round(a), 0, 255);
}

// ---------------------------------------------------------------------------
// 1. Track Map + Surface Map + Heightmap Generation (supports all maps + branches)
// ---------------------------------------------------------------------------
function generateTrackMaps(mapDef) {
  const W = mapDef.size || 1024;
  const H = mapDef.size || 1024;
  const maxTerrainH = mapDef.maxHeight || MAX_TERRAIN_HEIGHT;
  const TRACK_HALF_WIDTH = mapDef.trackHalfWidth || 46;
  const WALL_OFFSET = mapDef.wallOffset || 76;
  const dirtRanges = mapDef.dirtRanges || [[0.48, 0.96]];
  const boostSpotList = mapDef.boostPads || [];
  const rockSpotList = mapDef.rockPatches || [];
  const crestSpotList = mapDef.dirtCrests || [];
  const hillSpotList = mapDef.hills || [];
  const dirtLowCfg = mapDef.dirtLowChannel || null;
  const bankScale = mapDef.bankScale || 1.0;
  const waveScale = mapDef.waveScale ?? 1.0;
  const pitSpotList = mapDef.pitStrips || [];
  const branchDefs = mapDef.branches || [];
  const widthZoneList = mapDef.widthZones || [];
  const overpassRampList = mapDef.overpassRamps || [];

  const visual = Buffer.alloc(W * H * 4);
  const surface = Buffer.alloc(W * H * 4);
  const heightBuf = Buffer.alloc(W * H * 4);
  const mudLayer = Buffer.alloc(W * H * 4);

  const spline = buildTrackSpline(32, mapDef);
  const N = spline.length;
  let splineTotalLen = 0;
  for (let i = 0; i < N; i++) {
    const a = spline[i];
    const b = spline[(i + 1) % N];
    splineTotalLen += Math.hypot(b.x - a.x, b.y - a.y);
  }

  function wrapAng(a) {
    while (a > Math.PI) a -= Math.PI * 2;
    while (a < -Math.PI) a += Math.PI * 2;
    return a;
  }
  const rawBank = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const prev = spline[(i - 8 + N) % N];
    const next = spline[(i + 8) % N];
    const dHeading = wrapAng(next.heading - prev.heading);
    rawBank[i] = clamp(-dHeading * 2.4, -1, 1);
  }
  const splineBank = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    let sum = 0;
    const rad = 10;
    for (let k = -rad; k <= rad; k++) sum += rawBank[(i + k + N) % N];
    splineBank[i] = sum / (rad * 2 + 1);
  }

  function smoothstep(edge0, edge1, x) {
    const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
    return t * t * (3 - 2 * t);
  }

  function getDirtBlend(t) {
    let best = 0;
    for (let i = 0; i < dirtRanges.length; i++) {
      const [a, b] = dirtRanges[i];
      const enter = smoothstep(a - 0.03, a + 0.03, t);
      const exit = 1 - smoothstep(b - 0.03, b + 0.03, t);
      const val = enter * exit;
      if (val > best) best = val;
    }
    return best;
  }

  function getTrackDimsAtT(t, sp = null) {
    let halfWidth = (sp && Number.isFinite(sp.halfWidth)) ? sp.halfWidth : TRACK_HALF_WIDTH;
    let wallOffset = (sp && Number.isFinite(sp.wallOffset)) ? sp.wallOffset : WALL_OFFSET;
    for (let i = 0; i < widthZoneList.length; i++) {
      const wz = widthZoneList[i];
      const fade = wz.fade ?? 0.025;
      const enter = smoothstep(wz.tStart - fade, wz.tStart, t);
      const exit = 1 - smoothstep(wz.tEnd, wz.tEnd + fade, t);
      const blend = enter * exit;
      if (blend > 0) {
        halfWidth = halfWidth * (1 - blend) + wz.halfWidth * blend;
        wallOffset = wallOffset * (1 - blend) + wz.wallOffset * blend;
      }
    }
    return { halfWidth, wallOffset };
  }

  function evalTrackHeight(spIdx, lateral, x, y, localHalfWidth = TRACK_HALF_WIDTH) {
    const sp = spline[spIdx];
    const t = sp.t;
    const latNorm = clamp(lateral / Math.max(8, localHalfWidth), -1, 1);
    const dirtBlend = getDirtBlend(t);

    let base =
      (mapDef.hillBase ?? 12.0) +
      (Math.sin(t * Math.PI * 2 - 0.5) * 4.2 +
        Math.sin(t * Math.PI * 4 + 0.8) * 1.8) * waveScale;

    // Dramatic steep hills for pro/Blue Square maps
    for (let i = 0; i < hillSpotList.length; i++) {
      const hDef = hillSpotList[i];
      let dt = t - hDef.t;
      if (dt < -0.5) dt += 1;
      if (dt > 0.5) dt -= 1;
      const halfSpan = hDef.span * 0.5;
      if (Math.abs(dt) < halfSpan) {
        const u = (dt + halfSpan) / hDef.span; // 0..1
        // Smooth steep bell curve (sin^2 gives steep mid-slopes and rounded peaks)
        const s = Math.sin(u * Math.PI);
        base += hDef.height * s * s;
      }
    }

    const bank = splineBank[spIdx];
    const paveOffset = (latNorm * bank * 5.8 * bankScale) + Math.abs(bank) * 1.4 * bankScale;

    // Narrow dirt zones suppress mounds & heavy whoops so tight dirt passes stay clean & drivable
    const narrowScale = widthZoneList.length > 0 ? smoothstep(18, 34, localHalfWidth) : 1.0;

    let dirtWhoops =
      (Math.sin(x * 0.042 + y * 0.036) * 1.2 +
        Math.cos(x * 0.028 - y * 0.048) * 0.9) * (0.25 + 0.75 * narrowScale);
    const dirtCamber = latNorm * bank * 2.4 * narrowScale;

    // Winding low-elevation channel in dirt sections:
    // Cars with less lift can follow the winding low path safely (taking longer),
    // while high-lift rigs can cut straight across the steep flanking mounds!
    let lowPathFactor = 0; // 1 = right inside the winding low channel, 0 = on high mounds
    let channelMoundOffset = 0;
    if (dirtLowCfg && dirtBlend > 0.01 && narrowScale > 0.01) {
      const freq = dirtLowCfg.freq || 15;
      const phase = dirtLowCfg.phase || 0;
      const amp = dirtLowCfg.amp || 0.72;
      const chanW = dirtLowCfg.channelWidth || 0.25;
      const moundH = dirtLowCfg.moundHeight || 7.5;
      const lowCenter =
        Math.sin(t * Math.PI * 2 * freq + phase) * (amp * 0.65) +
        Math.sin(t * Math.PI * 2 * (freq * 1.65) + phase * 1.7) * (amp * 0.35);
      const distFromLow = Math.abs(latNorm - lowCenter);
      const moundBlend = smoothstep(chanW * 0.65, chanW * 1.65, distFromLow);
      lowPathFactor = (1 - moundBlend) * dirtBlend * narrowScale;
      const roughRipple =
        (Math.sin(x * 0.055 - y * 0.045) * 1.3 + Math.cos(x * 0.038 + y * 0.062) * 1.0);
      channelMoundOffset = (moundBlend * (moundH + roughRipple) - (1 - moundBlend) * 1.6) * narrowScale;
      dirtWhoops *= (0.28 + 0.72 * moundBlend);
    }

    let crestBoost = 0;
    let isCrest = false;
    for (let i = 0; i < crestSpotList.length; i++) {
      const c = crestSpotList[i];
      let dt = t - (c.t - c.span * 0.5);
      if (dt < -0.5) dt += 1;
      if (dt > 0.5) dt -= 1;
      if (dt >= 0 && dt <= c.span) {
        const u = dt / c.span;
        if (u < 0.70) {
          const p = u / 0.70;
          crestBoost = c.height * Math.sin(p * Math.PI * 0.5);
        } else {
          const p = (1.0 - u) / 0.30;
          crestBoost = c.height * (p * p);
        }
        isCrest = u > 0.25 && u < 0.78;
        break;
      }
    }
    const dirtOffset = dirtWhoops + dirtCamber + crestBoost + channelMoundOffset;

    return {
      height: base + paveOffset * (1 - dirtBlend) + dirtOffset * dirtBlend,
      baseHeight: base,
      isCrest,
      lowPathFactor,
    };
  }

  const rawHeights = new Float32Array(W * H);
  const isInterior = new Uint8Array(W * H);
  const noBlur = new Uint8Array(W * H);

  // Spatial grid for main spline
  const CELL = 32;
  const GRID_W = Math.ceil(W / CELL);
  const grid = Array.from({ length: GRID_W * GRID_W }, () => []);
  for (let i = 0; i < N; i++) {
    const p = spline[i];
    const gx = clamp(Math.floor(p.x / CELL), 0, GRID_W - 1);
    const gy = clamp(Math.floor(p.y / CELL), 0, GRID_W - 1);
    grid[gy * GRID_W + gx].push(i);
  }

  // Precompute branch splines & spatial grids (for shortcuts & asphalt bypasses)
  const branches = branchDefs.map((bDef, bIdx) => {
    const pts = buildBranchSpline(bDef.points, 24, {
      halfWidth: bDef.halfWidth ?? 26,
      wallOffset: bDef.wallOffset ?? 44,
      terrainMix: getBranchTerrainMix(bDef),
    });
    const bGrid = Array.from({ length: GRID_W * GRID_W }, () => []);
    for (let i = 0; i < pts.length; i++) {
      const gx = clamp(Math.floor(pts[i].x / CELL), 0, GRID_W - 1);
      const gy = clamp(Math.floor(pts[i].y / CELL), 0, GRID_W - 1);
      bGrid[gy * GRID_W + gx].push(i);
    }
    const bPads = (bDef.boostSpots || []).map((uSpot) => {
      const idx = clamp(Math.round(uSpot * (pts.length - 1)), 0, pts.length - 1);
      const pt = pts[idx];
      return { cx: pt.x, cy: pt.y, tx: pt.tx, ty: pt.ty, nx: pt.nx, ny: pt.ny, halfLen: 15, halfWid: 10 };
    });
    return { index: bIdx, def: bDef, pts, grid: bGrid, boostPads: bPads };
  });

  // Precompute boost pads
  const boostPads = boostSpotList.map((spot) => {
    const pt = sampleSplineAtT(spline, spot.t);
    return {
      cx: pt.x + pt.nx * spot.lateral,
      cy: pt.y + pt.ny * spot.lateral,
      tx: pt.tx,
      ty: pt.ty,
      nx: pt.nx,
      ny: pt.ny,
      halfLen: 15,
      halfWid: 10,
    };
  });
  for (const br of branches) {
    for (const bp of br.boostPads) boostPads.push(bp);
  }

  // Precompute rock patches
  const rockPatches = rockSpotList.map((spot) => {
    const pt = sampleSplineAtT(spline, spot.t);
    return {
      cx: pt.x + pt.nx * spot.lateral,
      cy: pt.y + pt.ny * spot.lateral,
      r: spot.radius,
    };
  });

  // Precompute optional mud patches (puddles) and mud strips (can appear anywhere:
  // offtrack, pavement, dirt, or branches)
  const mudPatchList = mapDef.mudPatches || [];
  const mudPatches = mudPatchList.map((spot) => {
    if (Number.isFinite(spot.x) && Number.isFinite(spot.y)) {
      return { cx: spot.x, cy: spot.y, r: spot.radius || 16 };
    }
    const pt = sampleSplineAtT(spline, spot.t);
    return {
      cx: pt.x + pt.nx * (spot.lateral || 0),
      cy: pt.y + pt.ny * (spot.lateral || 0),
      r: spot.radius || 16,
    };
  });
  const mudStripList = mapDef.mudStrips || [];

  // Precompute Rain-Weather Mud Layer zones:
  // 1) Intentional designs from mapDef.rainMud (strips, elongated apex patches, branch bogs)
  // 2) Deterministic "randomish" organic multi-lobe puddles scattered across dirt, shoulders & wet edges
  const rainCfg = mapDef.rainMud || {};
  const rainMudStrips = rainCfg.strips || [];
  const rainMudBranchZones = rainCfg.branchZones || [];
  const rainMudPuddles = [];

  const addRainPuddle = (cx, cy, tx, ty, nx, ny, radius, stretch = 1.0) => {
    const maxR = radius * Math.max(1, stretch) + 10;
    rainMudPuddles.push({
      cx, cy, tx, ty, nx, ny,
      r: radius,
      invStretch: 1 / Math.max(0.5, stretch),
      minX: cx - maxR,
      maxX: cx + maxR,
      minY: cy - maxR,
      maxY: cy + maxR,
    });
  };

  for (const spot of (rainCfg.patches || [])) {
    if (Number.isFinite(spot.x) && Number.isFinite(spot.y)) {
      addRainPuddle(spot.x, spot.y, 1, 0, 0, 1, spot.radius || 22, spot.stretch || 1.0);
    } else {
      const pt = sampleSplineAtT(spline, spot.t);
      addRainPuddle(
        pt.x + pt.nx * (spot.lateral || 0),
        pt.y + pt.ny * (spot.lateral || 0),
        pt.tx, pt.ty, pt.nx, pt.ny,
        spot.radius || 22,
        spot.stretch || 1.35
      );
    }
  }

  // Deterministic seeded PRNG (mulberry32) keyed by map ID for organic randomish mud puddles
  let mudSeed = 2166136261 >>> 0;
  for (let i = 0; i < mapDef.id.length; i++) {
    mudSeed ^= mapDef.id.charCodeAt(i);
    mudSeed = Math.imul(mudSeed, 16777619) >>> 0;
  }
  const randMud = () => {
    mudSeed = (mudSeed + 0x6d2b79f5) >>> 0;
    let z = mudSeed;
    z = Math.imul(z ^ (z >>> 15), z | 1);
    z ^= z + Math.imul(z ^ (z >>> 7), z | 61);
    return ((z ^ (z >>> 14)) >>> 0) / 4294967296;
  };

  const randomCount = rainCfg.randomCount ?? Math.round((W / 1024) * 14);
  const sizeScale = Math.sqrt(W / 1024);
  for (let i = 0; i < randomCount; i++) {
    // Pick a t away from the starting grid (0.045 .. 0.935)
    let t = 0.045 + randMud() * 0.89;
    // Bias ~60% of randomish puddles toward the map's dirt sections where rainwater pools heavily
    if (randMud() < 0.60 && dirtRanges.length > 0) {
      const rng = dirtRanges[Math.floor(randMud() * dirtRanges.length)];
      const lo = Math.max(0.05, rng[0]);
      const hi = Math.min(0.93, rng[1]);
      if (hi > lo) t = lo + randMud() * (hi - lo);
    }
    const pt = sampleSplineAtT(spline, t);
    const dimsAtT = getTrackDimsAtT(t);
    const onDirt = isTInDirtRanges(t, dirtRanges);
    // On dirt: anywhere across track & shoulders; on asphalt: mostly edges/shoulders/runoffs
    let lat;
    if (onDirt) {
      lat = (randMud() * 2 - 1) * (dimsAtT.wallOffset * 0.86);
    } else {
      const side = randMud() < 0.5 ? -1 : 1;
      lat = side * (dimsAtT.halfWidth * (0.45 + randMud() * 0.95));
    }
    const baseR = (13 + randMud() * 14) * sizeScale;
    const stretch = 1.05 + randMud() * 0.65;
    const cx = pt.x + pt.nx * lat;
    const cy = pt.y + pt.ny * lat;
    addRainPuddle(cx, cy, pt.tx, pt.ty, pt.nx, pt.ny, baseR, stretch);

    // Add 1–2 satellite organic lobes so randomish puddles look natural and irregular
    const lobes = randMud() < 0.55 ? 2 : 1;
    for (let l = 0; l < lobes; l++) {
      const ang = randMud() * Math.PI * 2;
      const distOff = baseR * (0.45 + randMud() * 0.55);
      const lx = cx + Math.cos(ang) * distOff;
      const ly = cy + Math.sin(ang) * distOff;
      addRainPuddle(lx, ly, pt.tx, pt.ty, pt.nx, pt.ny, baseR * (0.48 + randMud() * 0.34), 1.0 + randMud() * 0.4);
    }
  }

  // Also sprinkle a couple organic puddles onto branches if this map has them
  for (let b = 0; b < branches.length; b++) {
    const br = branches[b];
    const brPuddles = br.def.surface === 'DIRT' ? 3 : 2;
    for (let k = 0; k < brPuddles; k++) {
      const u = 0.14 + randMud() * 0.72;
      const idx = clamp(Math.round(u * (br.pts.length - 1)), 0, br.pts.length - 1);
      const bp = br.pts[idx];
      const lat = (randMud() * 2 - 1) * (br.def.halfWidth * 0.75);
      const r = (12 + randMud() * 10) * sizeScale;
      addRainPuddle(bp.x + bp.nx * lat, bp.y + bp.ny * lat, bp.tx, bp.ty, bp.nx, bp.ny, r, 1.25);
    }
  }

  let mudPixelCount = 0;
  let interiorPixelCount = 0;

  const startPt = spline[0];

  for (let y = 0; y < H; y++) {
    const gy0 = Math.floor(y / CELL);
    for (let x = 0; x < W; x++) {
      const gx0 = Math.floor(x / CELL);

      // Search nearby grid cells for closest main spline point
      // (When overpassRamps are present, also track closest underpass & overpass points)
      let bestDist2 = Infinity;
      let bestIdx = 0;
      let underBestDist2 = Infinity;
      let underBestIdx = -1;
      let overBestDist2 = Infinity;
      let overBestIdx = -1;
      const activeRampDef = overpassRampList.length > 0 ? overpassRampList[0] : null;
      const searchR = 3;
      for (let dy = -searchR; dy <= searchR; dy++) {
        const gy = gy0 + dy;
        if (gy < 0 || gy >= GRID_W) continue;
        for (let dx = -searchR; dx <= searchR; dx++) {
          const gx = gx0 + dx;
          if (gx < 0 || gx >= GRID_W) continue;
          const bucket = grid[gy * GRID_W + gx];
          for (let k = 0; k < bucket.length; k++) {
            const idx = bucket[k];
            const sp = spline[idx];
            const ddx = x - sp.x;
            const ddy = y - sp.y;
            const d2 = ddx * ddx + ddy * ddy;
            if (d2 < bestDist2) {
              bestDist2 = d2;
              bestIdx = idx;
            }
            if (activeRampDef) {
              const st = sp.t;
              if (st >= activeRampDef.underRange[0] && st <= activeRampDef.underRange[1]) {
                if (d2 < underBestDist2) {
                  underBestDist2 = d2;
                  underBestIdx = idx;
                }
              }
              if (st >= activeRampDef.overRange[0] && st <= activeRampDef.overRange[1]) {
                if (d2 < overBestDist2) {
                  overBestDist2 = d2;
                  overBestIdx = idx;
                }
              }
            }
          }
        }
      }

      // Check closest branch road (if this map has shortcuts or bypasses)
      let bestBr = null;
      let bestBrPt = null;
      let bestBrDist = Infinity;
      for (let b = 0; b < branches.length; b++) {
        const br = branches[b];
        let brD2 = Infinity;
        let brIdx = -1;
        for (let dy = -3; dy <= 3; dy++) {
          const gy = gy0 + dy;
          if (gy < 0 || gy >= GRID_W) continue;
          for (let dx = -3; dx <= 3; dx++) {
            const gx = gx0 + dx;
            if (gx < 0 || gx >= GRID_W) continue;
            const bucket = br.grid[gy * GRID_W + gx];
            for (let k = 0; k < bucket.length; k++) {
              const idx = bucket[k];
              const bp = br.pts[idx];
              const ddx = x - bp.x;
              const ddy = y - bp.y;
              const d2 = ddx * ddx + ddy * ddy;
              if (d2 < brD2) {
                brD2 = d2;
                brIdx = idx;
              }
            }
          }
        }
        if (brIdx >= 0) {
          const d = Math.sqrt(brD2);
          if (d < bestBrDist) {
            bestBrDist = d;
            bestBr = br;
            bestBrPt = br.pts[brIdx];
          }
        }
      }

      // Resolve overpass / underpass crossing priority if activeRampDef is present
      let dist = Math.sqrt(bestDist2);
      let spIdx = bestIdx;
      let sp = spline[spIdx];
      let dims = getTrackDimsAtT(sp.t, sp);
      let localHalfWidth = dims.halfWidth;
      let localWallOffset = dims.wallOffset;
      let inMainRoad = dist <= localHalfWidth;
      let inMainInterior = dist <= localWallOffset;
      let inMainWall = dist > localWallOffset && dist <= localWallOffset + WALL_THICKNESS;
      let rampHeightBoost = 0;
      let isRampLipEdge = false;
      let pixelNoBlur = false;

      if (activeRampDef && (underBestIdx >= 0 || overBestIdx >= 0)) {
        const uDist = underBestIdx >= 0 ? Math.sqrt(underBestDist2) : Infinity;
        const oDist = overBestIdx >= 0 ? Math.sqrt(overBestDist2) : Infinity;
        const uSp = underBestIdx >= 0 ? spline[underBestIdx] : null;
        const oSp = overBestIdx >= 0 ? spline[overBestIdx] : null;
        const uDims = uSp ? getTrackDimsAtT(uSp.t, uSp) : { halfWidth: TRACK_HALF_WIDTH, wallOffset: WALL_OFFSET };
        const oDims = oSp ? getTrackDimsAtT(oSp.t, oSp) : { halfWidth: TRACK_HALF_WIDTH, wallOffset: WALL_OFFSET };

        const inUnderRoad = uDist <= uDims.halfWidth;
        const inUnderInterior = uDist <= uDims.wallOffset;
        const inUnderWall = uDist > uDims.wallOffset && uDist <= uDims.wallOffset + WALL_THICKNESS;

        const inOverRoad = oDist <= oDims.halfWidth;
        const inOverInterior = oDist <= oDims.wallOffset;
        const inOverWall = oDist > oDims.wallOffset && oDist <= oDims.wallOffset + WALL_THICKNESS;

        // Only resolve 2-pass crossing priority where the underpass & overpass corridors actually meet!
        // Outside the crossing, normal bestIdx handles the continuous spline with zero endpoint caps.
        const inCrossingOverlap = (inUnderInterior || inUnderWall) && (inOverInterior || inOverWall);
        const inOverCorner = !inUnderInterior && !inUnderWall && (inOverInterior || inOverWall) && uDist < oDist;
        let isUnderpassPixel = false;
        if (inCrossingOverlap) {
          // Underpass (narrow dirt path + both of its side walls) always stays intact through the crossing,
          // so players on the dirt path stay walled in and players on the asphalt ramp must launch over
          // the near wall, dirt path, and far wall.
          isUnderpassPixel = true;
          spIdx = underBestIdx;
          sp = uSp;
          dist = uDist;
          localHalfWidth = uDims.halfWidth;
          localWallOffset = uDims.wallOffset;
          inMainRoad = inUnderRoad;
          inMainInterior = inUnderInterior;
          inMainWall = inUnderWall;
          pixelNoBlur = true;
        } else if (inOverCorner) {
          // Right outside the underpass wall, keep the overpass road/shoulder/wall intact instead of
          // letting the closer underpass spline mark overpass pixels as out-of-bounds.
          spIdx = overBestIdx;
          sp = oSp;
          dist = oDist;
          localHalfWidth = oDims.halfWidth;
          localWallOffset = oDims.wallOffset;
          inMainRoad = inOverRoad;
          inMainInterior = inOverInterior;
          inMainWall = inOverWall;
        }

        // Apply smooth upward asphalt ramp elevation along the entire ramp approach up to the near wall
        const underEdge = (activeRampDef.underWallOffset || uDims.wallOffset) + WALL_THICKNESS;
        if (!isUnderpassPixel && (inMainInterior || inMainWall) && sp.t >= activeRampDef.rampStartT && sp.t <= activeRampDef.crossT) {
          const rampLipT = activeRampDef.crossT - (underEdge / Math.max(1, splineTotalLen));
          const span = Math.max(0.001, rampLipT - activeRampDef.rampStartT);
          const uRamp = clamp((sp.t - activeRampDef.rampStartT) / span, 0, 1);
          // Smooth entry + crisp kicker slope right up to the launch lip!
          rampHeightBoost = activeRampDef.rampHeight * (0.65 * uRamp + 0.35 * uRamp * uRamp);
          if (uDist <= underEdge + 10) pixelNoBlur = true;
          if (inMainRoad && uDist <= underEdge + 5.5) isRampLipEdge = true;
        } else if (!isUnderpassPixel && (inMainInterior || inMainWall) && sp.t > activeRampDef.crossT && uDist <= underEdge + 10) {
          pixelNoBlur = true;
        }
      }

      const lateral = (x - sp.x) * sp.nx + (y - sp.y) * sp.ny;
      const n1 = hash2(x, y);
      const n2 = hash2(x >> 2, y >> 2);
      const n3 = hash2(x >> 3, y >> 3);

      let vr, vg, vb;
      let surfColor = SURFACE_COLORS.OFFROAD;

      const isCanyonBiome = (x * 0.6 + y * 0.8) > (W * 0.66);
      const trackElev = evalTrackHeight(spIdx, lateral, x, y, localHalfWidth);
      const baseTrackH = (Number.isFinite(dist) ? trackElev.baseHeight : 12.0) + rampHeightBoost;
      let worldHeight = (Number.isFinite(dist) ? trackElev.height : 10.0) + rampHeightBoost;

      const brLocalHalfW = (bestBrPt && Number.isFinite(bestBrPt.halfWidth)) ? bestBrPt.halfWidth : (bestBr ? bestBr.def.halfWidth : 26);
      const brLocalWallOff = (bestBrPt && Number.isFinite(bestBrPt.wallOffset)) ? bestBrPt.wallOffset : (bestBr ? bestBr.def.wallOffset : 44);
      const inBrRoad = bestBr && bestBrDist <= brLocalHalfW;
      const inBrInterior = bestBr && bestBrDist <= brLocalWallOff;
      const inBrWall = bestBr && bestBrDist > brLocalWallOff && bestBrDist <= brLocalWallOff + WALL_THICKNESS;

      const anyInterior = inMainInterior || inBrInterior;
      const anyWall = !anyInterior && (inMainWall || inBrWall);

      if (!anyInterior && !anyWall) {
        const ridgeNoise =
          Math.sin(x * 0.022) * Math.cos(y * 0.022) * 2.5 +
          Math.sin((x + y) * 0.012) * 2.0;
        worldHeight = Math.max(2, baseTrackH - 3.5 + ridgeNoise);
      } else if (anyWall) {
        worldHeight = baseTrackH + WALL_HEIGHT;
      } else if (inBrRoad && !inMainRoad) {
        // Branch terrain elevation: optional crest & winding low gully for dirt shortcuts
        const bDef = bestBr.def;
        const crest = bDef.crestHeight ? Math.sin(bestBrPt.u * Math.PI) * bDef.crestHeight : 0;
        let brMound = 0;
        if (bDef.windingLow && bDef.surface === 'DIRT') {
          const bLatNorm = clamp(((x - bestBrPt.x) * bestBrPt.nx + (y - bestBrPt.y) * bestBrPt.ny) / (bDef.halfWidth || 26), -1, 1);
          const brLowCenter = Math.sin(bestBrPt.u * Math.PI * 5.0) * 0.62;
          const brMoundBlend = smoothstep(0.18, 0.48, Math.abs(bLatNorm - brLowCenter));
          brMound = brMoundBlend * 5.8 - (1 - brMoundBlend) * 1.4;
        }
        worldHeight = baseTrackH + crest + brMound;
      } else if (!inMainRoad && inMainInterior) {
        const shoulderSpan = Math.max(1, localWallOffset - localHalfWidth);
        const shoulderT = clamp((dist - localHalfWidth) / shoulderSpan, 0, 1);
        worldHeight = (trackElev.height + rampHeightBoost) * (1 - shoulderT) + baseTrackH * shoulderT;
      } else if (inBrInterior && !inMainInterior) {
        worldHeight = baseTrackH;
      }

      if (!anyInterior && !anyWall) {
        surfColor = SURFACE_COLORS.OUT_OF_BOUNDS;
        if (isCanyonBiome) {
          vr = 112 + n2 * 26 + n1 * 12;
          vg = 56 + n2 * 16 + n1 * 10;
          vb = 38 + n2 * 12;
        } else {
          vr = 34 + n2 * 16 + n1 * 10;
          vg = 64 + n2 * 20 + n1 * 10;
          vb = 38 + n2 * 12;
        }
      } else if (anyWall) {
        surfColor = SURFACE_COLORS.WALL;
        const isDirtWall = inBrWall ? (bestBr.def.surface === 'DIRT') : sp.isDirt;
        const stripe = ((Math.floor((inBrWall ? bestBrPt.u * 80 : sp.t * 260))) & 1) === 0;
        if (isDirtWall) {
          vr = stripe ? 225 : 95;
          vg = stripe ? 125 : 58;
          vb = stripe ? 42 : 36;
        } else {
          vr = stripe ? 238 : 35;
          vg = stripe ? 52 : 196;
          vb = stripe ? 62 : 245;
        }
      } else if (inBrRoad && !inMainRoad) {
        // Branch drivable road surface (shortcut or bypass!)
        const bDef = bestBr.def;
        const bLat = (x - bestBrPt.x) * bestBrPt.nx + (y - bestBrPt.y) * bestBrPt.ny;
        const mix = (bestBrPt && Number.isFinite(bestBrPt.terrainMix)) ? bestBrPt.terrainMix : getBranchTerrainMix(bDef);
        const hasPointMix = (bDef.points || []).some((pt) => pt && pt.terrainMix !== undefined && pt.terrainMix !== null);
        const hasExplicitMix = Number.isFinite(Number(bDef.terrainMix)) || hasPointMix;
        const useDirt = hasExplicitMix ? mix > 0.40 : (bDef.surface === 'DIRT');
        const useDirtTrack = hasExplicitMix ? (mix > 0.15 && mix <= 0.40) : (bDef.surface === 'DIRT_TRACK');
        if (useDirt) {
          surfColor = SURFACE_COLORS.DIRT;
          let inBrLow = false;
          if (bDef.windingLow) {
            const bLatNorm = clamp(bLat / (brLocalHalfW || 26), -1, 1);
            const brLowCenter = Math.sin(bestBrPt.u * Math.PI * 5.0) * 0.62;
            inBrLow = Math.abs(bLatNorm - brLowCenter) < 0.28;
          }
          const lowShade = inBrLow ? -26 : 0;
          vr = 172 + lowShade + (n1 - 0.5) * 28 + (n2 - 0.5) * 18;
          vg = 110 + lowShade * 0.75 + (n1 - 0.5) * 20 + (n2 - 0.5) * 14;
          vb = 62 + lowShade * 0.5 + (n1 - 0.5) * 14;
          // Difficult shortcuts are studded with rocky patches (kept off the winding low floor)
          const rockThresh = hasExplicitMix ? (1.0 - clamp((mix - 0.55) / 0.45, 0, 1) * 0.72) : 0.56;
          if ((hasExplicitMix ? mix > 0.55 : bDef.rocky) && !inBrLow && n3 > rockThresh) {
            surfColor = SURFACE_COLORS.ROCKS;
            const pebble = hash2(x >> 1, y >> 1);
            vr = 118 + pebble * 48 + (n1 - 0.5) * 18;
            vg = 106 + pebble * 44 + (n1 - 0.5) * 16;
            vb = 98 + pebble * 40 + (n1 - 0.5) * 14;
          }
        } else if (useDirtTrack) {
          // Smooth darker packed dirt track
          surfColor = SURFACE_COLORS.DIRT_TRACK;
          const grain = (n1 - 0.5) * 10 + (n2 - 0.5) * 8;
          vr = 128 + grain;
          vg = 78 + grain * 0.78;
          vb = 44 + grain * 0.55;
        } else {
          // Smooth high-speed asphalt bypass
          surfColor = SURFACE_COLORS.PAVEMENT;
          const asphaltGrain = (n1 - 0.5) * 14 + (n2 - 0.5) * 8;
          vr = 52 + asphaltGrain;
          vg = 58 + asphaltGrain;
          vb = 72 + asphaltGrain;
          if (Math.abs(bLat) < 2.0 && ((Math.floor(bestBrPt.u * 40)) & 1) === 0) {
            vr = 65; vg = 235; vb = 255; // Cyan bypass lane dashes!
          }
        }
      } else if (!inMainRoad) {
        // Off-track shoulder (either main shoulder or branch shoulder)
        const isDirtShoulder = inBrInterior && !inMainInterior
          ? (bestBr.def.surface === 'DIRT')
          : sp.isDirt;
        if (isDirtShoulder) {
          surfColor = SURFACE_COLORS.OFFROAD;
          vr = 152 + n2 * 32 + n1 * 16;
          vg = 92 + n2 * 22 + n1 * 12;
          vb = 52 + n2 * 14;
          if (n3 > 0.84) { vr -= 35; vg -= 25; vb -= 18; }
        } else {
          surfColor = SURFACE_COLORS.GRASS;
          vr = 52 + n2 * 20 + n1 * 14;
          vg = 104 + n2 * 28 + n1 * 14;
          vb = 54 + n2 * 16;
        }
        if (dist <= localHalfWidth + 6 && !inBrRoad) {
          const curbStripe = ((Math.floor(sp.t * 190)) & 1) === 0;
          if (sp.isDirt) {
            vr = curbStripe ? 130 : 95;
            vg = curbStripe ? 88 : 68;
            vb = curbStripe ? 54 : 46;
          } else {
            vr = curbStripe ? 235 : 240;
            vg = curbStripe ? 45 : 240;
            vb = curbStripe ? 55 : 245;
          }
        }
      } else {
        // ON MAIN TRACK!
        if (sp.isDirt) {
          surfColor = SURFACE_COLORS.DIRT;
          const lowFactor = trackElev.lowPathFactor || 0;
          const rut = dirtLowCfg
            ? lowFactor * 1.45
            : Math.exp(-Math.pow((Math.abs(lateral) - 16) / 7, 2));
          // Winding low channel has darker packed-dirt trail; high flanking mounds are lighter dusty ochre
          const moundLight = dirtLowCfg ? (1 - lowFactor) * 16 : 0;
          vr = 178 - rut * 26 + moundLight + (n1 - 0.5) * 26 + (n2 - 0.5) * 18;
          vg = 118 - rut * 19 + moundLight * 0.75 + (n1 - 0.5) * 20 + (n2 - 0.5) * 14;
          vb = 68 - rut * 12 + moundLight * 0.5 + (n1 - 0.5) * 14;

          // Keep rock patches off the winding low floor so low-lift builds have a safe (longer) line
          if (lowFactor < 0.55) {
            for (let r = 0; r < rockPatches.length; r++) {
              const rp = rockPatches[r];
              const rd = Math.hypot(x - rp.cx, y - rp.cy);
              if (rd < rp.r) {
                surfColor = SURFACE_COLORS.ROCKS;
                const pebble = hash2(x >> 1, y >> 1);
                vr = 115 + pebble * 52 + (n1 - 0.5) * 18;
                vg = 104 + pebble * 46 + (n1 - 0.5) * 16;
                vb = 96 + pebble * 42 + (n1 - 0.5) * 14;
                break;
              }
            }
          }
        } else {
          surfColor = SURFACE_COLORS.PAVEMENT;
          const asphaltGrain = (n1 - 0.5) * 16 + (n2 - 0.5) * 8;
          vr = 54 + asphaltGrain;
          vg = 58 + asphaltGrain;
          vb = 68 + asphaltGrain;

          if (Math.abs(lateral) < 2.0 && ((Math.floor(sp.t * 140)) & 1) === 0) {
            vr = 240; vg = 205; vb = 60;
          }
          if (Math.abs(Math.abs(lateral) - (localHalfWidth - 5)) < 1.6) {
            vr = 215; vg = 225; vb = 235;
          }
          // Bright yellow/black launch lip stripes at the top of an asphalt overpass ramp
          if (isRampLipEdge) {
            const stripe = ((Math.floor(lateral / 5)) & 1) === 0;
            vr = stripe ? 250 : 32;
            vg = stripe ? 210 : 34;
            vb = stripe ? 40 : 40;
          }
        }

        // Transition rumble strips at pavement <-> dirt boundaries
        for (let r = 0; r < dirtRanges.length; r++) {
          if (Math.abs(sp.t - dirtRanges[r][0]) < 0.004 || Math.abs(sp.t - dirtRanges[r][1]) < 0.004) {
            const check = (((x >> 2) + (y >> 2)) & 1) === 0;
            vr = check ? 240 : 40;
            vg = check ? 190 : 40;
            vb = check ? 40 : 40;
            break;
          }
        }

        // Start / Finish checkered line around startPt
        const sdx = x - startPt.x;
        const sdy = y - startPt.y;
        const alongStart = sdx * startPt.tx + sdy * startPt.ty;
        const acrossStart = sdx * startPt.nx + sdy * startPt.ny;
        if (Math.abs(alongStart) < 7 && Math.abs(acrossStart) < TRACK_HALF_WIDTH) {
          surfColor = SURFACE_COLORS.START_FINISH;
          const sq = (((Math.floor((alongStart + 7) / 4)) + (Math.floor((acrossStart + 60) / 5))) & 1) === 0;
          vr = sq ? 248 : 22;
          vg = sq ? 248 : 24;
          vb = sq ? 248 : 28;
        }

        if (trackElev.isCrest && Math.abs(lateral) < TRACK_HALF_WIDTH - 4) {
          vr = Math.min(255, vr + 16);
          vg = Math.min(255, vg + 10);
          vb = Math.min(255, vb + 6);
        }

        // F-Zero Pit Strips
        for (let p = 0; p < pitSpotList.length; p++) {
          const pit = pitSpotList[p];
          if (sp.t >= pit.tStart && sp.t <= pit.tEnd && Math.abs(lateral - pit.lateral) <= pit.halfWid) {
            surfColor = SURFACE_COLORS.PIT_STRIP;
            const edge = Math.abs(Math.abs(lateral - pit.lateral) - pit.halfWid) < 1.8;
            const pulse = ((Math.floor(sp.t * 420)) & 1) === 0;
            if (edge) { vr = 255; vg = 230; vb = 255; }
            else if (pulse) { vr = 255; vg = 70; vb = 225; }
            else { vr = 165; vg = 28; vb = 175; }
            break;
          }
        }
      }

      // Optional mud puddles & mud strips (can appear anywhere inside the track interior:
      // offtrack, pavement, dirt, or branches; preserves start/finish, pit strips, boost pads)
      if (
        anyInterior &&
        surfColor !== SURFACE_COLORS.START_FINISH &&
        surfColor !== SURFACE_COLORS.PIT_STRIP &&
        surfColor !== SURFACE_COLORS.BOOST &&
        (mudPatches.length > 0 || mudStripList.length > 0)
      ) {
        let inMud = false;
        for (let m = 0; m < mudPatches.length; m++) {
          const mp = mudPatches[m];
          const md = Math.hypot(x - mp.cx, y - mp.cy);
          const wobble = (n2 - 0.5) * 4.5 + (n3 - 0.5) * 3.0;
          if (md < mp.r + wobble) {
            inMud = true;
            break;
          }
        }
        if (!inMud && mudStripList.length > 0) {
          for (let m = 0; m < mudStripList.length; m++) {
            const ms = mudStripList[m];
            if (sp.t >= ms.tStart && sp.t <= ms.tEnd && Math.abs(lateral - ms.lateral) <= ms.halfWid) {
              inMud = true;
              break;
            }
          }
        }
        if (inMud) {
          surfColor = SURFACE_COLORS.MUD;
          const sheen = n3 > 0.72 ? 14 : 0;
          vr = 78 + (n1 - 0.5) * 18 + (n2 - 0.5) * 14 + sheen;
          vg = 56 + (n1 - 0.5) * 14 + (n2 - 0.5) * 10 + sheen;
          vb = 36 + (n1 - 0.5) * 10 + sheen * 0.7;
        }
      }

      // Boost pads (on main track OR asphalt bypasses!)
      if (inMainRoad || inBrRoad) {
        for (let b = 0; b < boostPads.length; b++) {
          const pad = boostPads[b];
          const bdx = x - pad.cx;
          const bdy = y - pad.cy;
          const along = bdx * pad.tx + bdy * pad.ty;
          const across = bdx * pad.nx + bdy * pad.ny;
          if (Math.abs(along) <= pad.halfLen && Math.abs(across) <= pad.halfWid) {
            surfColor = SURFACE_COLORS.BOOST;
            const chev = ((along - Math.abs(across) * 1.1 + 40) % 8);
            if (chev < 3.6) { vr = 40; vg = 255; vb = 255; }
            else { vr = 15; vg = 95; vb = 190; }
            break;
          }
        }
      }

      const pxIdx = y * W + x;
      rawHeights[pxIdx] = worldHeight;
      if (anyInterior) {
        isInterior[pxIdx] = 1;
        interiorPixelCount++;
      }
      if (pixelNoBlur) noBlur[pxIdx] = 1;

      // Rain-weather mud overlay layer (saved to *-mud.png; transparent where dry)
      // Preserves walls, out-of-bounds, start/finish line, pit strips, and boost pads.
      if (
        anyInterior &&
        surfColor !== SURFACE_COLORS.START_FINISH &&
        surfColor !== SURFACE_COLORS.PIT_STRIP &&
        surfColor !== SURFACE_COLORS.BOOST &&
        surfColor !== SURFACE_COLORS.WALL &&
        surfColor !== SURFACE_COLORS.OUT_OF_BOUNDS
      ) {
        let rainEdge = -1; // > 0 when inside mud; smaller values = closer to rim
        const wobble = (n2 - 0.5) * 5.2 + (n3 - 0.5) * 3.6;

        // 1) Intentional mud strips along main track
        for (let m = 0; m < rainMudStrips.length; m++) {
          const ms = rainMudStrips[m];
          if (sp.t >= ms.tStart && sp.t <= ms.tEnd) {
            const latDiff = Math.abs(lateral - ms.lateral);
            const tEdgeDist = Math.min(sp.t - ms.tStart, ms.tEnd - sp.t) * splineTotalLen;
            const latMargin = (ms.halfWid + wobble * 0.75) - latDiff;
            const tMargin = tEdgeDist + wobble * 0.85;
            const mEdge = Math.min(latMargin, tMargin);
            if (mEdge > rainEdge) rainEdge = mEdge;
          }
        }

        // 2) Intentional branch mud zones (shortcuts / bypasses)
        if (rainEdge <= 0 && inBrInterior && bestBr && rainMudBranchZones.length > 0) {
          const brLat = (x - bestBrPt.x) * bestBrPt.nx + (y - bestBrPt.y) * bestBrPt.ny;
          for (let m = 0; m < rainMudBranchZones.length; m++) {
            const bz = rainMudBranchZones[m];
            if (bz.branchIdx !== bestBr.index) continue;
            if (bestBrPt.u >= bz.uStart && bestBrPt.u <= bz.uEnd) {
              const latMargin = (bz.halfWid + wobble * 0.65) - Math.abs(brLat - (bz.lateral || 0));
              if (latMargin > rainEdge) rainEdge = latMargin;
            }
          }
        }

        // 3) Intentional & randomish organic puddles (fast AABB reject)
        if (rainEdge <= 0) {
          for (let m = 0; m < rainMudPuddles.length; m++) {
            const mp = rainMudPuddles[m];
            if (x < mp.minX || x > mp.maxX || y < mp.minY || y > mp.maxY) continue;
            const dx = x - mp.cx;
            const dy = y - mp.cy;
            const along = (dx * mp.tx + dy * mp.ty) * mp.invStretch;
            const across = dx * mp.nx + dy * mp.ny;
            const md = Math.hypot(along, across);
            const margin = (mp.r + wobble) - md;
            if (margin > rainEdge) {
              rainEdge = margin;
              if (rainEdge > 5) break;
            }
          }
        }

        if (rainEdge > 0) {
          mudPixelCount++;
          // Rich wet rainy mud texture with darkened wet rim & subtle water sheen
          const rimDark = rainEdge < 2.6 ? 0.78 : 1.0;
          const sheen = n3 > 0.70 ? 18 : 0;
          const ripple = Math.sin((x + y) * 0.14) * 5;
          const mr = (74 + (n1 - 0.5) * 18 + (n2 - 0.5) * 14 + ripple + sheen) * rimDark;
          const mg = (52 + (n1 - 0.5) * 14 + (n2 - 0.5) * 10 + ripple * 0.7 + sheen) * rimDark;
          const mb = (32 + (n1 - 0.5) * 10 + ripple * 0.4 + sheen * 0.85) * rimDark;
          setPx(mudLayer, W, x, y, mr, mg, mb, 255);
        }
      }

      setPx(visual, W, x, y, vr, vg, vb, 255);
      setPx(surface, W, x, y, surfColor[0], surfColor[1], surfColor[2], 255);
    }
  }

  // Smooth drivable track interior heightfield (2 separable passes, radius 6).
  // Maps with overpassRamps use noBlur + elevation threshold so ramp cliffs & narrow underpasses stay crisp;
  // all other maps use the exact standard interior blur.
  let hSrc = rawHeights;
  let hTmp = new Float32Array(W * H);
  const blurR = 6;
  const useEdgePreserve = overpassRampList.length > 0;
  const edgeMaxDiff = 10.0;
  for (let pass = 0; pass < 2; pass++) {
    for (let y = 0; y < H; y++) {
      const row = y * W;
      for (let x = 0; x < W; x++) {
        const idx = row + x;
        if (!isInterior[idx] || (useEdgePreserve && noBlur[idx])) {
          hTmp[idx] = hSrc[idx];
          continue;
        }
        const centerH = hSrc[idx];
        let sum = 0;
        let cnt = 0;
        const x0 = Math.max(0, x - blurR);
        const x1 = Math.min(W - 1, x + blurR);
        for (let kx = x0; kx <= x1; kx++) {
          const kIdx = row + kx;
          if (isInterior[kIdx] && (!useEdgePreserve || Math.abs(hSrc[kIdx] - centerH) <= edgeMaxDiff)) {
            sum += hSrc[kIdx];
            cnt++;
          }
        }
        hTmp[idx] = cnt > 0 ? sum / cnt : centerH;
      }
    }
    const hDst = new Float32Array(W * H);
    for (let y = 0; y < H; y++) {
      const y0 = Math.max(0, y - blurR);
      const y1 = Math.min(H - 1, y + blurR);
      for (let x = 0; x < W; x++) {
        const idx = y * W + x;
        if (!isInterior[idx] || (useEdgePreserve && noBlur[idx])) {
          hDst[idx] = hTmp[idx];
          continue;
        }
        const centerH = hTmp[idx];
        let sum = 0;
        let cnt = 0;
        for (let ky = y0; ky <= y1; ky++) {
          const kIdx = ky * W + x;
          if (isInterior[kIdx] && (!useEdgePreserve || Math.abs(hTmp[kIdx] - centerH) <= edgeMaxDiff)) {
            sum += hTmp[kIdx];
            cnt++;
          }
        }
        hDst[idx] = cnt > 0 ? sum / cnt : centerH;
      }
    }
    hSrc = hDst;
  }

  for (let i = 0; i < W * H; i++) {
    const hVal = hSrc[i];
    const gray = clamp(Math.round((hVal / maxTerrainH) * 255), 0, 255);
    const p = i * 4;
    heightBuf[p] = gray;
    heightBuf[p + 1] = gray;
    heightBuf[p + 2] = gray;
    heightBuf[p + 3] = 255;
  }

  const { sceneryLayer, sceneryCounts } = generateSceneryLayer(W, H, surface, hSrc, mapDef);

  const outMap = path.join(ROOT, 'public', mapDef.assets.map);
  const outSurface = path.join(ROOT, 'public', mapDef.assets.surface);
  const outHeight = path.join(ROOT, 'public', mapDef.assets.height);
  const outMud = path.join(ROOT, 'public', mapDef.assets.mud);
  const outScenery = path.join(ROOT, 'public', mapDef.assets.scenery);
  fs.writeFileSync(outMap, encodePNG(W, H, visual));
  fs.writeFileSync(outSurface, encodePNG(W, H, surface));
  fs.writeFileSync(outHeight, encodePNG(W, H, heightBuf));
  fs.writeFileSync(outMud, encodePNG(W, H, mudLayer));
  fs.writeFileSync(outScenery, encodePNG(W, H, sceneryLayer));
  const mudPct = interiorPixelCount > 0 ? ((mudPixelCount / interiorPixelCount) * 100).toFixed(1) : '0.0';
  console.log(
    `Generated ${mapDef.id} (${W}x${H}, maxH=${maxTerrainH}, rainMud=${mudPct}%, ` +
    `scenery=${sceneryCounts.total}[T:${sceneryCounts.trees} B:${sceneryCounts.boulders} G:${sceneryCounts.grass} W:${sceneryCounts.water}]) -> public/${mapDef.assets.map}`
  );
}

function makeSeededRand(str) {
  let s = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    s ^= str.charCodeAt(i);
    s = Math.imul(s, 16777619) >>> 0;
  }
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function drawSceneryCircle(buf, w, h, cx, cy, radius, rgb) {
  const x0 = Math.max(0, Math.floor(cx - radius));
  const x1 = Math.min(w - 1, Math.ceil(cx + radius));
  const y0 = Math.max(0, Math.floor(cy - radius));
  const y1 = Math.min(h - 1, Math.ceil(cy + radius));
  const r2 = radius * radius;
  const [cr, cg, cb] = rgb;
  for (let y = y0; y <= y1; y++) {
    const dy = y + 0.5 - cy;
    const dy2 = dy * dy;
    const row = y * w;
    for (let x = x0; x <= x1; x++) {
      const dx = x + 0.5 - cx;
      if (dx * dx + dy2 <= r2) {
        const idx = (row + x) * 4;
        buf[idx] = cr;
        buf[idx + 1] = cg;
        buf[idx + 2] = cb;
        buf[idx + 3] = 255;
      }
    }
  }
}

function generateSceneryLayer(W, H, surface, heightVals, mapDef) {
  const sceneryLayer = Buffer.alloc(W * H * 4);
  const rand = makeSeededRand(`scenery:${mapDef.id}`);
  const placed = [];
  const sceneryCounts = { total: 0, trees: 0, boulders: 0, grass: 0, water: 0 };

  const oobR = SURFACE_COLORS.OUT_OF_BOUNDS[0];
  const oobG = SURFACE_COLORS.OUT_OF_BOUNDS[1];
  const oobB = SURFACE_COLORS.OUT_OF_BOUNDS[2];

  const isOobPx = (px, py) => {
    const ix = Math.floor(px);
    const iy = Math.floor(py);
    if (ix < 0 || iy < 0 || ix >= W || iy >= H) return false;
    const idx = (iy * W + ix) * 4;
    return surface[idx] === oobR && surface[idx + 1] === oobG && surface[idx + 2] === oobB;
  };

  const isAreaOob = (cx, cy, checkR) => {
    if (!isOobPx(cx, cy)) return false;
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * Math.PI * 2;
      if (!isOobPx(cx + Math.cos(a) * checkR, cy + Math.sin(a) * checkR)) {
        return false;
      }
    }
    return true;
  };

  // -------------------------------------------------------------------------
  // 1. Self-levelling water pools in natural low basins outside the driveable area
  // -------------------------------------------------------------------------
  const waterMask = new Uint8Array(W * H); // 1 = water pixel, 2 = shore buffer around water
  if (heightVals && heightVals.length === W * H) {
    const minima = [];
    const step = 20;
    for (let sy = 20; sy < H - 20; sy += step) {
      for (let sx = 20; sx < W - 20; sx += step) {
        if (!isAreaOob(sx, sy, 8)) continue;
        let cx = sx;
        let cy = sy;
        let ch = heightVals[cy * W + cx];
        // Greedy steepest descent into local terrain valley (staying strictly outside driveable area)
        for (let iter = 0; iter < 24; iter++) {
          let bestX = cx;
          let bestY = cy;
          let bestH = ch;
          for (let dy = -2; dy <= 2; dy += 2) {
            for (let dx = -2; dx <= 2; dx += 2) {
              if (dx === 0 && dy === 0) continue;
              const nx = cx + dx;
              const ny = cy + dy;
              if (nx < 16 || nx >= W - 16 || ny < 16 || ny >= H - 16) continue;
              const nh = heightVals[ny * W + nx];
              if (nh < bestH - 0.01 && isAreaOob(nx, ny, 8)) {
                bestH = nh;
                bestX = nx;
                bestY = ny;
              }
            }
          }
          if (bestX === cx && bestY === cy) break;
          cx = bestX;
          cy = bestY;
          ch = bestH;
        }

        // Deduplicate nearby local minima (keep the deeper point)
        let merged = false;
        for (let i = 0; i < minima.length; i++) {
          const m = minima[i];
          const dx = cx - m.x;
          const dy = cy - m.y;
          if (dx * dx + dy * dy < 52 * 52) {
            if (ch < m.h) {
              m.x = cx;
              m.y = cy;
              m.h = ch;
            }
            merged = true;
            break;
          }
        }
        if (!merged) {
          minima.push({ x: cx, y: cy, h: ch, tie: rand() });
        }
      }
    }

    // Shuffle deterministically with slight preference for lower valleys
    minima.sort((a, b) => (a.h + a.tie * 3.0) - (b.h + b.tie * 3.0));

    const maxPools = Math.max(4, Math.round(7 * (W / 1024) * (W / 1024)));
    const stamp = new Int32Array(W * H);
    let stampId = 0;
    const bfsQueue = [];
    const [wr, wg, wb] = SCENERY_COLORS.WATER_POOL;

    for (let mIdx = 0; mIdx < minima.length && sceneryCounts.water < maxPools; mIdx++) {
      const m = minima[mIdx];
      const startIdx = m.y * W + m.x;
      if (waterMask[startIdx] !== 0) continue;

      const maxR = 42 + rand() * 24;
      const maxR2 = maxR * maxR;
      const tryDepths = [2.8, 2.1, 1.5, 1.0, 0.65];

      for (let dIdx = 0; dIdx < tryDepths.length; dIdx++) {
        const targetH = m.h + tryDepths[dIdx];
        stampId++;
        bfsQueue.length = 0;
        stamp[startIdx] = stampId;
        bfsQueue.push(startIdx);
        let qHead = 0;
        let tooBig = false;

        while (qHead < bfsQueue.length) {
          const cur = bfsQueue[qHead++];
          const px = cur % W;
          const py = (cur - px) / W;

          const neighbors = [
            px > 12 ? cur - 1 : -1,
            px + 1 < W - 12 ? cur + 1 : -1,
            py > 12 ? cur - W : -1,
            py + 1 < H - 12 ? cur + W : -1,
          ];
          for (let k = 0; k < 4; k++) {
            const n = neighbors[k];
            if (n < 0 || stamp[n] === stampId || waterMask[n] !== 0) continue;
            if (heightVals[n] > targetH) continue;
            const nx = n % W;
            const ny = (n - nx) / W;
            const dx = nx - m.x;
            const dy = ny - m.y;
            if (dx * dx + dy * dy > maxR2) continue;
            if (!isAreaOob(nx, ny, 6)) continue;
            stamp[n] = stampId;
            bfsQueue.push(n);
            if (bfsQueue.length > 9000) {
              tooBig = true;
              break;
            }
          }
          if (tooBig) break;
        }

        if (tooBig || bfsQueue.length < 90) continue;

        // Verify self-levelling water elevation (min height along all edge pixels & outside neighbors)
        let minEdgeH = Infinity;
        for (let i = 0; i < bfsQueue.length; i++) {
          const cur = bfsQueue[i];
          const px = cur % W;
          const py = (cur - px) / W;
          let isEdge = false;
          const nbs = [cur - 1, cur + 1, cur - W, cur + W];
          for (let k = 0; k < 4; k++) {
            const n = nbs[k];
            if (stamp[n] !== stampId) {
              isEdge = true;
              if (heightVals[n] < minEdgeH) minEdgeH = heightVals[n];
            }
          }
          if (isEdge && heightVals[cur] < minEdgeH) {
            minEdgeH = heightVals[cur];
          }
        }

        if (!Number.isFinite(minEdgeH) || (minEdgeH - m.h) < 0.25) continue;

        let visibleCount = 0;
        for (let i = 0; i < bfsQueue.length; i++) {
          if (heightVals[bfsQueue[i]] < minEdgeH) visibleCount++;
        }
        if (visibleCount < 70) continue;

        // Commit water pool pixels to sceneryLayer and mark shore buffer
        for (let i = 0; i < bfsQueue.length; i++) {
          const cur = bfsQueue[i];
          waterMask[cur] = 1;
          const p = cur * 4;
          sceneryLayer[p] = wr;
          sceneryLayer[p + 1] = wg;
          sceneryLayer[p + 2] = wb;
          sceneryLayer[p + 3] = 255;
        }
        // Mark 4px shore buffer so sprites & adjacent pools don't overlap water pixels
        for (let i = 0; i < bfsQueue.length; i++) {
          const cur = bfsQueue[i];
          const px = cur % W;
          const py = (cur - px) / W;
          if (
            waterMask[cur - 1] === 1 &&
            waterMask[cur + 1] === 1 &&
            waterMask[cur - W] === 1 &&
            waterMask[cur + W] === 1
          ) {
            continue;
          }
          for (let dy = -4; dy <= 4; dy++) {
            const ny = py + dy;
            if (ny < 0 || ny >= H) continue;
            const row = ny * W;
            for (let dx = -4; dx <= 4; dx++) {
              const nx = px + dx;
              if (nx < 0 || nx >= W) continue;
              const nIdx = row + nx;
              if (waterMask[nIdx] === 0) waterMask[nIdx] = 2;
            }
          }
        }

        sceneryCounts.water++;
        break;
      }
    }
  }

  const isNearWater = (cx, cy, radius) => {
    const ix = Math.floor(cx);
    const iy = Math.floor(cy);
    if (ix < 0 || iy < 0 || ix >= W || iy >= H) return true;
    if (waterMask[iy * W + ix] !== 0) return true;
    const checkR = radius + 2;
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * Math.PI * 2;
      const sx = Math.floor(cx + Math.cos(a) * checkR);
      const sy = Math.floor(cy + Math.sin(a) * checkR);
      if (sx >= 0 && sy >= 0 && sx < W && sy < H && waterMask[sy * W + sx] !== 0) {
        return true;
      }
    }
    return false;
  };

  const tryPlace = (type, cx, cy, radius, allowInsideTrack = false) => {
    const rgb = SCENERY_COLORS[type];
    if (!rgb) return false;
    const margin = Math.ceil(radius) + 6;
    if (cx < margin || cx > W - margin || cy < margin || cy > H - margin) return false;
    if (!allowInsideTrack && !isAreaOob(cx, cy, radius + 6)) return false;
    if (isNearWater(cx, cy, radius)) return false;

    for (let i = 0; i < placed.length; i++) {
      const other = placed[i];
      const minSep = other.radius + radius + 5.0;
      const dx = cx - other.x;
      const dy = cy - other.y;
      if (dx * dx + dy * dy < minSep * minSep) return false;
    }

    placed.push({ type, x: cx, y: cy, radius });
    drawSceneryCircle(sceneryLayer, W, H, cx, cy, radius, rgb);
    sceneryCounts.total++;
    if (type === SCENERY_TYPES.TREE) sceneryCounts.trees++;
    else if (type === SCENERY_TYPES.STATIC_BOULDER) sceneryCounts.boulders++;
    else if (type === SCENERY_TYPES.GRASS_TUFT) sceneryCounts.grass++;
    return true;
  };

  // Optional explicit map-authored scenery items (may be inside or outside track zone)
  if (Array.isArray(mapDef.scenery)) {
    for (let i = 0; i < mapDef.scenery.length; i++) {
      const s = mapDef.scenery[i];
      if (!s || !s.type) continue;
      tryPlace(s.type, s.x, s.y, s.radius || 3.5, true);
    }
  }

  // Procedural scenery outside of the track area (OUT_OF_BOUNDS) on all maps
  const cell = Math.round(34 * Math.pow(W / 1024, 0.25));
  for (let gy = 14; gy < H - 14; gy += cell) {
    for (let gx = 14; gx < W - 14; gx += cell) {
      // Natural organic spacing: leave some open ground between clusters
      if (rand() > 0.62) continue;

      const cx = gx + (0.15 + rand() * 0.70) * cell;
      const cy = gy + (0.15 + rand() * 0.70) * cell;
      if (!isOobPx(cx, cy)) continue;

      const isCanyonBiome = (cx * 0.6 + cy * 0.8) > (W * 0.66);
      const roll = rand();
      let type;
      let radius;

      if (isCanyonBiome) {
        if (roll < 0.48) {
          type = SCENERY_TYPES.STATIC_BOULDER;
          radius = 2.8 + rand() * 2.2;
        } else if (roll < 0.72) {
          type = SCENERY_TYPES.TREE;
          radius = 3.2 + rand() * 1.8;
        } else {
          type = SCENERY_TYPES.GRASS_TUFT;
          radius = 2.4 + rand() * 1.5;
        }
      } else {
        if (roll < 0.50) {
          type = SCENERY_TYPES.TREE;
          radius = 3.4 + rand() * 2.0;
        } else if (roll < 0.86) {
          type = SCENERY_TYPES.GRASS_TUFT;
          radius = 2.4 + rand() * 1.6;
        } else {
          type = SCENERY_TYPES.STATIC_BOULDER;
          radius = 2.8 + rand() * 1.8;
        }
      }

      tryPlace(type, cx, cy, radius, false);
    }
  }

  return { sceneryLayer, sceneryCounts };
}

// ---------------------------------------------------------------------------
// 2. 16-Angle Generic Offroad SUV Sprite Sheet (1024x48, 16 frames of 64x48)
// ---------------------------------------------------------------------------
// Uses a clean 3D box-model software z-buffer rasterizer so all 16 angles
// (0..337.5 deg in 22.5 deg steps) have consistent proportions, lighting,
// chunky tires, spare wheel, roof rack, headlights, and taillights.
// Primary body paint is bright blue (#2088FF) so runtime can palette-swap
// cleanly for AI racers without touching taillights, tires, or windows.

function makeBox(cx, cy, cz, sx, sy, sz, color, tag = 'part') {
  return { cx, cy, cz, sx, sy, sz, color, tag };
}

function buildSUVModel() {
  // Coordinate system:
  //   X: right (+X) / left (-X)
  //   Y: up (+Y)
  //   Z: forward (+Z = nose/front, -Z = rear/tail)
  const BODY = [32, 136, 255];      // Primary body paint (recolorable!)
  const BODY_TRIM = [24, 108, 212]; // Hood/fender trim (recolorable!)
  const DARK = [30, 34, 42];        // Bumpers, chassis, mirrors, roof rack
  const TIRE = [24, 24, 28];        // Knobby offroad tires
  const RIM = [175, 182, 192];      // Alloy rims
  const GLASS = [28, 48, 68];       // Tinted windows
  const HEADLIGHT = [255, 246, 196];
  const TAILLIGHT = [245, 38, 42];
  const AMBER = [255, 175, 25];     // Roof lightbar / turn signals
  const SKID = [155, 162, 170];     // Metal skid plate

  return [
    // Undercarriage / lifted frame
    makeBox(0, 0.34, 0, 1.15, 0.22, 2.35, DARK),
    // Front & rear skid plates
    makeBox(0, 0.32, 1.25, 0.92, 0.22, 0.22, SKID),
    makeBox(0, 0.32, -1.25, 0.92, 0.20, 0.20, DARK),

    // Lower body tub
    makeBox(0, 0.70, -0.05, 1.48, 0.56, 2.55, BODY),
    // Hood (slightly raised boxy front)
    makeBox(0, 0.96, 0.78, 1.38, 0.22, 0.98, BODY_TRIM),
    // Fender flares (4 chunky offroad arches)
    makeBox(-0.77, 0.64, 0.80, 0.16, 0.30, 0.72, DARK),
    makeBox(0.77, 0.64, 0.80, 0.16, 0.30, 0.72, DARK),
    makeBox(-0.77, 0.64, -0.82, 0.16, 0.30, 0.72, DARK),
    makeBox(0.77, 0.64, -0.82, 0.16, 0.30, 0.72, DARK),

    // Cabin / greenhouse
    makeBox(0, 1.32, -0.34, 1.32, 0.62, 1.54, BODY),
    // Windshield & side/rear tinted glass inset
    makeBox(0, 1.32, -0.34, 1.35, 0.42, 1.32, GLASS),
    makeBox(0, 1.32, -0.34, 1.12, 0.42, 1.57, GLASS),

    // Roof cap & offroad roof rack
    makeBox(0, 1.65, -0.34, 1.28, 0.08, 1.48, BODY_TRIM),
    makeBox(0, 1.75, -0.38, 1.18, 0.10, 1.28, DARK),
    // Roof amber LED lightbar at front of rack
    makeBox(0, 1.76, 0.28, 0.92, 0.10, 0.10, AMBER),

    // Front bullbar & grille
    makeBox(0, 0.60, 1.32, 1.42, 0.26, 0.18, DARK),
    makeBox(0, 0.80, 1.30, 0.78, 0.22, 0.14, DARK),
    // Headlights (left & right front)
    makeBox(-0.52, 0.82, 1.26, 0.28, 0.18, 0.12, HEADLIGHT),
    makeBox(0.52, 0.82, 1.26, 0.28, 0.18, 0.12, HEADLIGHT),

    // Rear bumper & taillights
    makeBox(0, 0.56, -1.36, 1.48, 0.22, 0.16, DARK),
    makeBox(-0.58, 0.84, -1.33, 0.22, 0.28, 0.10, TAILLIGHT),
    makeBox(0.58, 0.84, -1.33, 0.22, 0.28, 0.10, TAILLIGHT),

    // Rear-mounted offroad spare tire (iconic SUV silhouette!)
    makeBox(0, 0.96, -1.44, 0.62, 0.62, 0.26, TIRE),
    makeBox(0, 0.96, -1.46, 0.30, 0.30, 0.27, RIM),

    // 4 Oversized chunky offroad tires + rims
    makeBox(-0.84, 0.36, 0.80, 0.36, 0.72, 0.72, TIRE),
    makeBox(0.84, 0.36, 0.80, 0.36, 0.72, 0.72, TIRE),
    makeBox(-0.84, 0.36, -0.82, 0.36, 0.72, 0.72, TIRE),
    makeBox(0.84, 0.36, -0.82, 0.36, 0.72, 0.72, TIRE),

    makeBox(-0.86, 0.36, 0.80, 0.37, 0.34, 0.34, RIM),
    makeBox(0.86, 0.36, 0.80, 0.37, 0.34, 0.34, RIM),
    makeBox(-0.86, 0.36, -0.82, 0.37, 0.34, 0.34, RIM),
    makeBox(0.86, 0.36, -0.82, 0.37, 0.34, 0.34, RIM),
  ];
}

/**
 * 4-Door Boxy Offroad SUV (Jeep Cherokee XJ style):
 * Longer 4-door wagon body, classic vertical-slot grille, rectangular headlights,
 * B/C-pillar greenhouse with 3 side window bays, clean rear liftgate, and roof rails.
 */
function buildCherokeeModel() {
  const BODY = [32, 136, 255];      // Primary body paint (recolorable!)
  const BODY_TRIM = [24, 108, 212]; // Hood/roof trim (recolorable!)
  const DARK = [28, 32, 40];        // Bumpers, flares, grille backing, roof rails
  const TIRE = [24, 24, 28];
  const RIM = [182, 188, 198];
  const GLASS = [26, 46, 68];
  const CHROME = [212, 220, 232];
  const HEADLIGHT = [255, 246, 196];
  const TAILLIGHT = [242, 36, 40];
  const AMBER = [255, 170, 24];
  const SKID = [155, 162, 170];

  return [
    // Longer unibody frame & skid plates
    makeBox(0, 0.32, 0.0, 1.18, 0.20, 2.86, DARK),
    makeBox(0, 0.30, 1.48, 0.96, 0.18, 0.20, SKID),

    // Lower 4-door boxy wagon body (longer wheelbase than 2-door SUV)
    makeBox(0, 0.68, -0.02, 1.50, 0.54, 3.04, BODY),
    // Side lower body cladding strip
    makeBox(-0.76, 0.56, -0.02, 0.04, 0.14, 1.66, DARK),
    makeBox(0.76, 0.56, -0.02, 0.04, 0.14, 1.66, DARK),
    // Long flat boxy XJ hood
    makeBox(0, 0.94, 0.94, 1.42, 0.18, 1.12, BODY_TRIM),

    // Squared-off Jeep fender flares
    makeBox(-0.78, 0.62, 0.98, 0.16, 0.28, 0.72, DARK),
    makeBox(0.78, 0.62, 0.98, 0.16, 0.28, 0.72, DARK),
    makeBox(-0.78, 0.62, -0.96, 0.16, 0.28, 0.72, DARK),
    makeBox(0.78, 0.62, -0.96, 0.16, 0.28, 0.72, DARK),

    // Long 4-door wagon greenhouse (stretches all the way to the flat rear hatch!)
    makeBox(0, 1.24, -0.52, 1.38, 0.54, 1.94, BODY),
    // Windshield & rear liftgate glass
    makeBox(0, 1.24, -0.52, 1.16, 0.38, 1.97, GLASS),
    // Side windows (3 distinct bays separated by B & C pillars!)
    makeBox(0, 1.24, 0.08, 1.41, 0.36, 0.52, GLASS),   // Front door windows
    makeBox(0, 1.24, -0.54, 1.41, 0.36, 0.50, GLASS),  // Rear door windows
    makeBox(0, 1.24, -1.14, 1.41, 0.36, 0.46, GLASS),  // Rear cargo windows

    // Roof cap & classic Cherokee luggage rails + crossbars
    makeBox(0, 1.53, -0.52, 1.34, 0.08, 1.90, BODY_TRIM),
    makeBox(-0.52, 1.60, -0.56, 0.08, 0.08, 1.62, DARK),
    makeBox(0.52, 1.60, -0.56, 0.08, 0.08, 1.62, DARK),
    makeBox(0, 1.61, -0.14, 1.04, 0.06, 0.08, DARK),
    makeBox(0, 1.61, -0.96, 1.04, 0.06, 0.08, DARK),

    // Side mirrors
    makeBox(-0.82, 1.08, 0.28, 0.16, 0.14, 0.12, DARK),
    makeBox(0.82, 1.08, 0.28, 0.16, 0.14, 0.12, DARK),

    // Front bumper, classic vertical-slat grille, rectangular headlights & amber markers
    makeBox(0, 0.52, 1.56, 1.54, 0.20, 0.18, DARK),
    makeBox(0, 0.78, 1.52, 0.84, 0.26, 0.10, DARK),
    // Vertical grille slats (recolorable/chrome contrast)
    makeBox(-0.30, 0.78, 1.55, 0.06, 0.22, 0.08, CHROME),
    makeBox(-0.15, 0.78, 1.55, 0.06, 0.22, 0.08, CHROME),
    makeBox(0.0, 0.78, 1.55, 0.06, 0.22, 0.08, CHROME),
    makeBox(0.15, 0.78, 1.55, 0.06, 0.22, 0.08, CHROME),
    makeBox(0.30, 0.78, 1.55, 0.06, 0.22, 0.08, CHROME),
    makeBox(-0.56, 0.80, 1.51, 0.28, 0.16, 0.10, HEADLIGHT),
    makeBox(0.56, 0.80, 1.51, 0.28, 0.16, 0.10, HEADLIGHT),
    makeBox(-0.58, 0.65, 1.52, 0.24, 0.08, 0.08, AMBER),
    makeBox(0.58, 0.65, 1.52, 0.24, 0.08, 0.08, AMBER),

    // Clean flat rear liftgate (no spare tire!), chrome handle & tall corner taillights
    makeBox(0, 0.52, -1.58, 1.54, 0.20, 0.16, DARK),
    makeBox(0, 0.82, -1.55, 0.34, 0.08, 0.08, CHROME),
    makeBox(-0.64, 0.82, -1.55, 0.20, 0.34, 0.10, TAILLIGHT),
    makeBox(0.64, 0.82, -1.55, 0.20, 0.34, 0.10, TAILLIGHT),

    // 4 Chunky offroad tires + 5-spoke-look alloy rims
    makeBox(-0.84, 0.35, 0.98, 0.34, 0.70, 0.70, TIRE),
    makeBox(0.84, 0.35, 0.98, 0.34, 0.70, 0.70, TIRE),
    makeBox(-0.84, 0.35, -0.96, 0.34, 0.70, 0.70, TIRE),
    makeBox(0.84, 0.35, -0.96, 0.34, 0.70, 0.70, TIRE),

    makeBox(-0.86, 0.35, 0.98, 0.35, 0.34, 0.34, RIM),
    makeBox(0.86, 0.35, 0.98, 0.35, 0.34, 0.34, RIM),
    makeBox(-0.86, 0.35, -0.96, 0.35, 0.34, 0.34, RIM),
    makeBox(0.86, 0.35, -0.96, 0.35, 0.34, 0.34, RIM),
  ];
}

/**
 * Full-Size Lifted Pickup Truck (Ram 1500 style):
 * Bold muscular hood & signature chrome crosshair grille, quad cab forward of center,
 * genuine open pickup bed with recessed dark bedliner & raised side walls, and chrome bumpers.
 */
function buildTruckModel() {
  const BODY = [32, 136, 255];      // Primary body paint (recolorable!)
  const BODY_TRIM = [24, 108, 212]; // Hood bulge / trim (recolorable!)
  const DARK = [26, 30, 38];        // Bedliner, chassis, grille mesh, mirrors
  const BED_FLOOR = [38, 42, 50];   // Slightly lighter dark bed floor for depth
  const TIRE = [22, 22, 26];
  const RIM = [205, 212, 224];      // Bright truck alloy rims
  const CHROME = [222, 230, 242];   // Ram chrome crosshair grille & bumpers
  const GLASS = [26, 46, 68];
  const HEADLIGHT = [255, 248, 204];
  const TAILLIGHT = [245, 34, 40];
  const AMBER = [255, 175, 25];

  return [
    // Heavy-duty ladder frame & front skid plate
    makeBox(0, 0.34, -0.02, 1.24, 0.22, 3.06, DARK),

    // Front clip + cab lower body (from nose +1.62 back to rear of cab -0.22)
    makeBox(0, 0.74, 0.70, 1.62, 0.62, 1.84, BODY),
    // Muscular raised Ram center hood bulge
    makeBox(0, 1.08, 1.12, 1.02, 0.16, 0.94, BODY_TRIM),
    makeBox(0, 1.02, 1.10, 1.54, 0.12, 0.98, BODY),

    // Open pickup bed: recessed floor + painted left/right side walls + tailgate!
    makeBox(0, 0.54, -0.94, 1.56, 0.22, 1.44, BED_FLOOR),      // Bed floor
    makeBox(-0.71, 0.80, -0.94, 0.20, 0.50, 1.46, BODY),       // Left bed wall
    makeBox(0.71, 0.80, -0.94, 0.20, 0.50, 1.46, BODY),        // Right bed wall
    makeBox(-0.71, 1.07, -0.94, 0.22, 0.06, 1.46, DARK),       // Left bed rail cap
    makeBox(0.71, 1.07, -0.94, 0.22, 0.06, 1.46, DARK),        // Right bed rail cap
    makeBox(0, 0.80, -1.60, 1.58, 0.50, 0.16, BODY),           // Rear tailgate
    makeBox(0, 1.07, -1.60, 1.58, 0.06, 0.18, DARK),           // Tailgate cap

    // Fender flares
    makeBox(-0.84, 0.66, 1.06, 0.16, 0.30, 0.78, DARK),
    makeBox(0.84, 0.66, 1.06, 0.16, 0.30, 0.78, DARK),
    makeBox(-0.84, 0.66, -0.98, 0.16, 0.30, 0.78, DARK),
    makeBox(0.84, 0.66, -0.98, 0.16, 0.30, 0.78, DARK),

    // Tall Quad/Crew Cab (positioned cleanly forward of the open bed)
    makeBox(0, 1.34, 0.24, 1.46, 0.62, 1.06, BODY),
    makeBox(0, 1.34, 0.24, 1.24, 0.44, 1.09, GLASS),           // Windshield + rear cab window
    makeBox(0, 1.34, 0.24, 1.49, 0.42, 0.84, GLASS),           // Side cab windows
    makeBox(0, 1.66, 0.24, 1.42, 0.08, 1.00, BODY_TRIM),       // Cab roof
    // Amber cab roof clearance lights (classic full-size truck detail!)
    makeBox(-0.34, 1.72, 0.68, 0.12, 0.06, 0.08, AMBER),
    makeBox(0.0, 1.72, 0.68, 0.14, 0.06, 0.08, AMBER),
    makeBox(0.34, 1.72, 0.68, 0.12, 0.06, 0.08, AMBER),

    // Big tow mirrors
    makeBox(-0.88, 1.16, 0.54, 0.20, 0.18, 0.12, DARK),
    makeBox(0.88, 1.16, 0.54, 0.20, 0.18, 0.12, DARK),

    // Iconic Ram Chrome Crosshair Grille + Chrome Front Bumper + Big Headlights
    makeBox(0, 0.54, 1.66, 1.66, 0.22, 0.18, CHROME),          // Chrome front bumper
    makeBox(0, 0.84, 1.62, 0.96, 0.36, 0.12, DARK),            // Grille mesh recess
    makeBox(0, 0.84, 1.66, 0.98, 0.07, 0.08, CHROME),          // Crosshair horizontal bar
    makeBox(0, 0.84, 1.66, 0.09, 0.36, 0.08, CHROME),          // Crosshair vertical bar
    makeBox(0, 1.01, 1.65, 1.00, 0.06, 0.08, CHROME),          // Grille top chrome bezel
    makeBox(0, 0.67, 1.65, 1.00, 0.06, 0.08, CHROME),          // Grille bottom chrome bezel
    makeBox(-0.64, 0.86, 1.60, 0.30, 0.22, 0.12, HEADLIGHT),
    makeBox(0.64, 0.86, 1.60, 0.30, 0.22, 0.12, HEADLIGHT),

    // Chrome rear bumper, tailgate handle & bold vertical Ram taillights
    makeBox(0, 0.52, -1.70, 1.64, 0.20, 0.16, CHROME),
    makeBox(0, 0.92, -1.69, 0.24, 0.08, 0.06, DARK),
    makeBox(-0.70, 0.82, -1.68, 0.20, 0.38, 0.10, TAILLIGHT),
    makeBox(0.70, 0.82, -1.68, 0.20, 0.38, 0.10, TAILLIGHT),

    // 4 Oversized lifted pickup tires + bright rims
    makeBox(-0.90, 0.38, 1.06, 0.38, 0.76, 0.76, TIRE),
    makeBox(0.90, 0.38, 1.06, 0.38, 0.76, 0.76, TIRE),
    makeBox(-0.90, 0.38, -0.98, 0.38, 0.76, 0.76, TIRE),
    makeBox(0.90, 0.38, -0.98, 0.38, 0.76, 0.76, TIRE),

    makeBox(-0.92, 0.38, 1.06, 0.39, 0.38, 0.38, RIM),
    makeBox(0.92, 0.38, 1.06, 0.39, 0.38, 0.38, RIM),
    makeBox(-0.92, 0.38, -0.98, 0.39, 0.38, 0.38, RIM),
    makeBox(0.92, 0.38, -0.98, 0.39, 0.38, 0.38, RIM),
  ];
}

/**
 * Mom's Minivan — Dodge Caravan silhouette.
 * White one-box body with softened corners, a short nose, a long greenhouse,
 * gray rocker cladding, and plain hubcaps. Body paint is warm white on purpose:
 * the runtime livery swap only recolors blue pixels, so this sheet stays white.
 * Geometry is a lofted rounded cross-section (not axis-aligned boxes).
 */
const MINIVAN_WHITE = [246, 244, 238];
const MINIVAN_CLAD = [78, 80, 88];
const MINIVAN_DARK = [26, 28, 34];
const MINIVAN_GLASS = [24, 38, 54];
const MINIVAN_TIRE = [20, 20, 24];
const MINIVAN_RIM = [176, 180, 188];
const MINIVAN_CHROME = [198, 204, 214];
const MINIVAN_HEADLIGHT = [255, 250, 214];
const MINIVAN_TAILLIGHT = [228, 32, 40];
const MINIVAN_AMBER = [255, 154, 28];
const MINIVAN_PLATE = [214, 198, 142];

function triNormal(a, b, c) {
  const abx = b[0] - a[0];
  const aby = b[1] - a[1];
  const abz = b[2] - a[2];
  const acx = c[0] - a[0];
  const acy = c[1] - a[1];
  const acz = c[2] - a[2];
  return [
    aby * acz - abz * acy,
    abz * acx - abx * acz,
    abx * acy - aby * acx,
  ];
}

function pushTri(tris, a, b, c, color, emissive = false) {
  const n = triNormal(a, b, c);
  const len = Math.hypot(n[0], n[1], n[2]);
  if (len < 1e-7) return;
  tris.push({
    a, b, c, color, emissive,
    n: [n[0] / len, n[1] / len, n[2] / len],
  });
}

function pushTriOutward(tris, a, b, c, color, hint, emissive = false) {
  const n = triNormal(a, b, c);
  if (n[0] * hint[0] + n[1] * hint[1] + n[2] * hint[2] >= 0) {
    pushTri(tris, a, b, c, color, emissive);
  } else {
    pushTri(tris, a, c, b, color, emissive);
  }
}

function addQuadOutward(tris, p0, p1, p2, p3, color, hint, emissive = false) {
  pushTriOutward(tris, p0, p1, p2, color, hint, emissive);
  pushTriOutward(tris, p0, p2, p3, color, hint, emissive);
}

function addBoxMesh(tris, cx, cy, cz, sx, sy, sz, color, emissive = false) {
  const hx = sx * 0.5;
  const hy = sy * 0.5;
  const hz = sz * 0.5;
  const x0 = cx - hx;
  const x1 = cx + hx;
  const y0 = cy - hy;
  const y1 = cy + hy;
  const z0 = cz - hz;
  const z1 = cz + hz;
  const faces = [
    [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], [0, 0, 1]],
    [[x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [0, 0, -1]],
    [[x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [1, 0, 0]],
    [[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], [-1, 0, 0]],
    [[x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], [0, 1, 0]],
    [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], [0, -1, 0]],
  ];
  for (const face of faces) {
    addQuadOutward(tris, face[0], face[1], face[2], face[3], color, face[4], emissive);
  }
}

/** Rounded-rectangle ring in XY, counterclockwise when viewed from +Z. */
function roundedRectRing(hw, y0, y1, radius, seg) {
  const h = Math.max(0.05, y1 - y0);
  const yTop = y0 + h;
  const r = Math.min(Math.max(radius, 0.001), hw * 0.46, h * 0.46);
  const pts = [];
  const corners = [
    [hw - r, y0 + r, -Math.PI / 2, 0],
    [hw - r, yTop - r, 0, Math.PI / 2],
    [-hw + r, yTop - r, Math.PI / 2, Math.PI],
    [-hw + r, y0 + r, Math.PI, Math.PI * 1.5],
  ];
  for (const [ccx, ccy, a0, a1] of corners) {
    for (let i = 0; i < seg; i++) {
      const a = a0 + (a1 - a0) * (i / seg);
      pts.push([ccx + Math.cos(a) * r, ccy + Math.sin(a) * r]);
    }
  }
  return pts;
}

function interpKeys(keys, z) {
  if (z <= keys[0][0]) return [z, keys[0][1], keys[0][2], keys[0][3]];
  const last = keys[keys.length - 1];
  if (z >= last[0]) return [z, last[1], last[2], last[3]];
  for (let i = 0; i < keys.length - 1; i++) {
    const a = keys[i];
    const b = keys[i + 1];
    if (z >= a[0] && z <= b[0]) {
      const t = (z - a[0]) / (b[0] - a[0] || 1);
      return [
        z,
        a[1] + (b[1] - a[1]) * t,
        a[2] + (b[2] - a[2]) * t,
        a[3] + (b[3] - a[3]) * t,
      ];
    }
  }
  return [z, last[1], last[2], last[3]];
}

function minivanArchLift(z) {
  let lift = 0;
  for (const wz of [1.02, -1.10]) {
    const d = Math.abs(z - wz);
    const r = 0.36;
    if (d < r) {
      const h = Math.sqrt(1 - (d * d) / (r * r)) * 0.30;
      if (h > lift) lift = h;
    }
  }
  return lift;
}

function sampleLoft(keys, step, withArch, cornerR, seg) {
  const z0 = keys[0][0];
  const z1 = keys[keys.length - 1][0];
  const stations = [];
  const rings = [];
  for (let z = z0; z <= z1 + step * 0.25; z += step) {
    const s = interpKeys(keys, Math.min(z, z1));
    let y0 = s[1];
    if (withArch) y0 += minivanArchLift(s[0]);
    const y1 = Math.max(y0 + 0.1, s[2]);
    const hw = Math.max(0.08, s[3]);
    stations.push({ z: s[0], y0, y1, hw });
    rings.push(roundedRectRing(hw, y0, y1, cornerR, seg).map(([x, y]) => [x, y, s[0]]));
  }
  return { stations, rings };
}

function addLoft(tris, keys, step, withArch, cornerR, seg, colorOf) {
  const { stations, rings } = sampleLoft(keys, step, withArch, cornerR, seg);
  const n = rings[0].length;
  for (let i = 0; i < rings.length - 1; i++) {
    const zMid = (stations[i].z + stations[i + 1].z) * 0.5;
    for (let k = 0; k < n; k++) {
      const k2 = (k + 1) % n;
      const A = rings[i][k];
      const B = rings[i][k2];
      const C = rings[i + 1][k2];
      const D = rings[i + 1][k];
      const yMid = (A[1] + B[1] + C[1] + D[1]) * 0.25;
      const xMid = (A[0] + B[0] + C[0] + D[0]) * 0.25;
      const col = colorOf(zMid, yMid, xMid);
      pushTri(tris, A, B, D, col);
      pushTri(tris, B, C, D, col);
    }
  }
  const cap = (ring, z, sign) => {
    let cx = 0;
    let cy = 0;
    for (const p of ring) {
      cx += p[0];
      cy += p[1];
    }
    cx /= ring.length;
    cy /= ring.length;
    const center = [cx, cy, z];
    for (let k = 0; k < ring.length; k++) {
      const k2 = (k + 1) % ring.length;
      const yMid = (ring[k][1] + ring[k2][1] + cy) / 3;
      const col = colorOf(z, yMid, 0);
      if (sign > 0) pushTri(tris, center, ring[k], ring[k2], col);
      else pushTri(tris, center, ring[k2], ring[k], col);
    }
  };
  cap(rings[rings.length - 1], stations[stations.length - 1].z, 1);
  cap(rings[0], stations[0].z, -1);
}

function addCylinderX(tris, cx, cy, cz, radius, halfW, color, segs) {
  const left = [];
  const right = [];
  for (let i = 0; i < segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    const y = cy + Math.sin(a) * radius;
    const z = cz + Math.cos(a) * radius;
    left.push([cx - halfW, y, z]);
    right.push([cx + halfW, y, z]);
  }
  for (let i = 0; i < segs; i++) {
    const j = (i + 1) % segs;
    const my = (left[i][1] + left[j][1]) * 0.5 - cy;
    const mz = (left[i][2] + left[j][2]) * 0.5 - cz;
    addQuadOutward(tris, left[i], left[j], right[j], right[i], color, [0, my, mz]);
  }
  const cL = [cx - halfW, cy, cz];
  const cR = [cx + halfW, cy, cz];
  for (let i = 0; i < segs; i++) {
    const j = (i + 1) % segs;
    pushTriOutward(tris, cR, right[i], right[j], color, [1, 0, 0]);
    pushTriOutward(tris, cL, left[i], left[j], color, [-1, 0, 0]);
  }
}

function minivanLowerColor(z, y) {
  if (y < 0.46) return MINIVAN_CLAD;
  if (z > 1.48 && y < 0.60) return MINIVAN_CLAD;
  if (z < -1.46 && y < 0.58) return MINIVAN_CLAD;
  return MINIVAN_WHITE;
}

function buildMinivanMesh() {
  const tris = [];
  const SEG = 3;
  const STEP = 0.07;

  // Blunt Caravan nose: wide fascia, short hood, rounded corners rather than a point.
  // z, y0, y1, halfWidth. Nose is +Z.
  const lowerKeys = [
    [-1.68, 0.42, 0.54, 0.40],
    [-1.56, 0.34, 0.82, 0.66],
    [-1.40, 0.30, 0.98, 0.78],
    [-1.18, 0.28, 1.02, 0.82],
    [0.95, 0.28, 1.02, 0.82],
    [1.14, 0.28, 0.92, 0.80],
    [1.36, 0.30, 0.84, 0.76],
    [1.52, 0.34, 0.78, 0.70],
    [1.64, 0.40, 0.64, 0.56],
  ];
  addLoft(tris, lowerKeys, STEP, true, 0.18, SEG, (z, y) => minivanLowerColor(z, y));

  // Greenhouse stops where the windshield and hatch glass take over.
  const cabinKeys = [
    [-1.30, 0.94, 1.36, 0.60],
    [-1.16, 0.96, 1.56, 0.68],
    [-0.40, 0.96, 1.64, 0.72],
    [0.36, 0.96, 1.64, 0.72],
    [0.56, 0.98, 1.46, 0.64],
  ];
  addLoft(tris, cabinKeys, STEP, false, 0.16, SEG, () => MINIVAN_WHITE);

  const wheelZ = [1.02, -1.10];
  for (const side of [-1, 1]) {
    for (const wz of wheelZ) {
      addCylinderX(tris, side * 0.62, 0.28, wz, 0.32, 0.14, MINIVAN_DARK, 12);
      addCylinderX(tris, side * 0.88, 0.27, wz, 0.25, 0.10, MINIVAN_TIRE, 12);
      addCylinderX(tris, side * 0.92, 0.27, wz, 0.12, 0.11, MINIVAN_RIM, 10);
    }
  }

  // Long side glass on the flat cabin. Gaps read as A/B/C pillars.
  const windows = [
    [0.16, 0.50, 1.06, 1.46],
    [-0.40, 0.00, 1.06, 1.50],
    [-1.08, -0.56, 1.06, 1.46],
  ];
  for (const [z0, z1, y0, y1] of windows) {
    for (const side of [-1, 1]) {
      const x = side * 0.76;
      addQuadOutward(
        tris,
        [x, y0, z0],
        [x, y0, z1],
        [x, y1, z1],
        [x, y1, z0],
        MINIVAN_GLASS,
        [side, 0, 0]
      );
    }
  }

  // Big raked windshield in front of the cabin, not buried in it.
  addQuadOutward(
    tris,
    [-0.54, 1.00, 1.06],
    [0.54, 1.00, 1.06],
    [0.44, 1.54, 0.48],
    [-0.44, 1.54, 0.48],
    MINIVAN_GLASS,
    [0, 0.4, 1]
  );

  // Hatch glass sticks out past the cabin's rear cap so the back view is mostly window.
  addBoxMesh(tris, 0, 1.26, -1.40, 0.92, 0.48, 0.10, MINIVAN_GLASS);

  // Gray door molding, only along the flat middle so it stays on the skin.
  for (const side of [-1, 1]) {
    const x = side * 0.86;
    addQuadOutward(
      tris,
      [x, 0.58, -1.05],
      [x, 0.58, 0.78],
      [x, 0.68, 0.78],
      [x, 0.68, -1.05],
      MINIVAN_CLAD,
      [side, 0, 0]
    );
  }

  // Protruding lamps. Pale pixels vanish on white paint, so housings are dark and lamps are emissive.
  for (const side of [-1, 1]) {
    const x = side * 0.36;
    addBoxMesh(tris, x, 0.74, 1.56, 0.30, 0.14, 0.10, MINIVAN_DARK);
    addBoxMesh(tris, x, 0.75, 1.62, 0.22, 0.09, 0.08, MINIVAN_HEADLIGHT, true);
    addBoxMesh(tris, x, 0.64, 1.60, 0.16, 0.055, 0.06, MINIVAN_AMBER, true);
  }
  addBoxMesh(tris, 0, 0.74, 1.58, 0.22, 0.12, 0.08, MINIVAN_DARK);
  addBoxMesh(tris, 0, 0.74, 1.63, 0.18, 0.032, 0.05, MINIVAN_CHROME);

  for (const side of [-1, 1]) {
    addBoxMesh(tris, side * 0.58, 0.80, -1.58, 0.16, 0.40, 0.10, MINIVAN_TAILLIGHT, true);
  }
  addBoxMesh(tris, 0, 0.50, -1.62, 0.24, 0.11, 0.06, MINIVAN_PLATE);
  // Rear-facing only, so it does not sit on the roof in the front view.
  addQuadOutward(
    tris,
    [-0.10, 1.48, -1.46],
    [0.10, 1.48, -1.46],
    [0.10, 1.54, -1.46],
    [-0.10, 1.54, -1.46],
    MINIVAN_TAILLIGHT,
    [0, 0.2, -1],
    true
  );

  addBoxMesh(tris, -0.90, 1.10, 0.62, 0.16, 0.11, 0.16, MINIVAN_DARK);
  addBoxMesh(tris, 0.90, 1.10, 0.62, 0.16, 0.11, 0.16, MINIVAN_DARK);

  return tris;
}

/**
 * Lightweight Rally / Sport Car (Impreza / Miata / Civic style):
 * Low-slung wide street/rally stance, smaller street tires, sculpted hood with
 * rally scoop, sleek low cabin with B-pillar windows, twin exhausts, and rear wing.
 */
function buildCarModel() {
  const BODY = [32, 136, 255];      // Primary body paint (recolorable!)
  const BODY_TRIM = [24, 108, 212]; // Hood/roof/trunk trim (recolorable!)
  const DARK = [26, 30, 38];        // Splitter, side skirts, diffuser, grille, wing struts
  const TIRE = [22, 22, 26];        // Low-profile street/rally tires
  const RIM = [208, 214, 226];      // Bright sport alloy rims
  const CHROME = [216, 224, 236];   // Exhaust tips & plate trim
  const GLASS = [26, 46, 68];       // Tinted sport glass
  const HEADLIGHT = [255, 248, 204];
  const TAILLIGHT = [245, 34, 42];
  const AMBER = [255, 172, 26];     // Rally fog lights

  return [
    // Low unibody chassis & aerodynamic ground effects
    makeBox(0, 0.22, 0.0, 1.24, 0.14, 2.66, DARK),
    makeBox(0, 0.21, 1.40, 1.50, 0.10, 0.22, DARK),          // Front splitter
    makeBox(0, 0.22, -1.40, 1.48, 0.12, 0.20, DARK),         // Rear diffuser
    makeBox(-0.75, 0.26, 0.0, 0.08, 0.12, 1.32, DARK),       // Left side skirt
    makeBox(0.75, 0.26, 0.0, 0.08, 0.12, 1.32, DARK),        // Right side skirt

    // Sleek low-slung lower body tub
    makeBox(0, 0.48, 0.0, 1.48, 0.38, 2.84, BODY),
    // Front hood deck & Impreza-style rally hood scoop
    makeBox(0, 0.70, 0.86, 1.38, 0.12, 1.02, BODY_TRIM),
    makeBox(0, 0.79, 0.76, 0.48, 0.10, 0.36, BODY),          // Hood scoop
    makeBox(0, 0.79, 0.93, 0.38, 0.07, 0.06, DARK),          // Scoop intake
    // Rear trunk deck
    makeBox(0, 0.70, -1.10, 1.38, 0.10, 0.62, BODY_TRIM),

    // Sleek low-profile greenhouse / cabin
    makeBox(0, 0.92, -0.18, 1.26, 0.40, 1.28, BODY),
    // Windshield & rear window glass
    makeBox(0, 0.92, -0.18, 1.08, 0.30, 1.32, GLASS),
    // Side windows (2 sport bays split by B-pillar)
    makeBox(0, 0.92, 0.10, 1.29, 0.28, 0.46, GLASS),
    makeBox(0, 0.92, -0.44, 1.29, 0.28, 0.44, GLASS),
    // Roof cap
    makeBox(0, 1.14, -0.18, 1.20, 0.06, 1.18, BODY_TRIM),

    // Compact sport side mirrors
    makeBox(-0.74, 0.76, 0.26, 0.14, 0.10, 0.12, BODY_TRIM),
    makeBox(0.74, 0.76, 0.26, 0.14, 0.10, 0.12, BODY_TRIM),

    // Iconic rally rear wing / spoiler
    makeBox(-0.52, 0.86, -1.28, 0.08, 0.24, 0.14, DARK),
    makeBox(0.52, 0.86, -1.28, 0.08, 0.24, 0.14, DARK),
    makeBox(0, 0.99, -1.30, 1.40, 0.07, 0.24, BODY),

    // Front grille intake, sleek headlights & amber rally fog lights
    makeBox(0, 0.46, 1.42, 0.72, 0.16, 0.10, DARK),
    makeBox(-0.52, 0.56, 1.40, 0.30, 0.14, 0.12, HEADLIGHT),
    makeBox(0.52, 0.56, 1.40, 0.30, 0.14, 0.12, HEADLIGHT),
    makeBox(-0.52, 0.38, 1.42, 0.20, 0.10, 0.10, AMBER),
    makeBox(0.52, 0.38, 1.42, 0.20, 0.10, 0.10, AMBER),

    // Wide sport taillights, plate recess & twin chrome exhausts
    makeBox(-0.50, 0.56, -1.42, 0.34, 0.14, 0.10, TAILLIGHT),
    makeBox(0.50, 0.56, -1.42, 0.34, 0.14, 0.10, TAILLIGHT),
    makeBox(0, 0.48, -1.42, 0.30, 0.12, 0.06, CHROME),
    makeBox(-0.42, 0.22, -1.50, 0.14, 0.10, 0.14, CHROME),
    makeBox(0.42, 0.22, -1.50, 0.14, 0.10, 0.14, CHROME),

    // 4 Low-profile street/rally tires + bright alloy rims (bottom at y = 0.0)
    makeBox(-0.76, 0.27, 0.92, 0.30, 0.54, 0.54, TIRE),
    makeBox(0.76, 0.27, 0.92, 0.30, 0.54, 0.54, TIRE),
    makeBox(-0.76, 0.27, -0.92, 0.30, 0.54, 0.54, TIRE),
    makeBox(0.76, 0.27, -0.92, 0.30, 0.54, 0.54, TIRE),

    makeBox(-0.78, 0.27, 0.92, 0.31, 0.30, 0.30, RIM),
    makeBox(0.78, 0.27, 0.92, 0.31, 0.30, 0.30, RIM),
    makeBox(-0.78, 0.27, -0.92, 0.31, 0.30, 0.30, RIM),
    makeBox(0.78, 0.27, -0.92, 0.31, 0.30, 0.30, RIM),
  ];
}

// 6 faces of a unit cube (vertex indices + outward normal)
const CUBE_VERTS = [
  [-0.5, -0.5, -0.5],
  [0.5, -0.5, -0.5],
  [0.5, 0.5, -0.5],
  [-0.5, 0.5, -0.5],
  [-0.5, -0.5, 0.5],
  [0.5, -0.5, 0.5],
  [0.5, 0.5, 0.5],
  [-0.5, 0.5, 0.5],
];

const CUBE_FACES = [
  { idx: [0, 3, 2, 1], n: [0, 0, -1] }, // back (-Z)
  { idx: [4, 5, 6, 7], n: [0, 0, 1] },  // front (+Z)
  { idx: [0, 4, 7, 3], n: [-1, 0, 0] }, // left (-X)
  { idx: [1, 2, 6, 5], n: [1, 0, 0] },  // right (+X)
  { idx: [3, 7, 6, 2], n: [0, 1, 0] },  // top (+Y)
  { idx: [0, 1, 5, 4], n: [0, -1, 0] }, // bottom (-Y)
];

function renderSUVFrame(boxes, yawRad, fw, fh) {
  const rgba = Buffer.alloc(fw * fh * 4);
  const zbuf = new Float32Array(fw * fh).fill(Infinity);

  // Slight downward camera pitch (F-Zero chase view looking slightly down onto hood/roof)
  const pitch = -0.26;
  const cy = Math.cos(yawRad);
  const sy = Math.sin(yawRad);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);

  // Light direction (top-front-left)
  const lx = -0.35;
  const ly = 0.85;
  const lz = -0.4;
  const llen = Math.hypot(lx, ly, lz);

  const camDist = 6.2;
  const focal = 92;

  function transform(x, y, z) {
    // Center Y slightly
    const yc = y - 0.85;
    // Rotate around Y (yaw)
    const rx = x * cy - z * sy;
    const rz = x * sy + z * cy;
    // Rotate around X (pitch)
    const py = yc * cp - rz * sp;
    const pz = yc * sp + rz * cp + camDist;
    const sx = fw * 0.5 + (rx * focal) / pz;
    const syScreen = fh * 0.56 - (py * focal) / pz;
    return { x: sx, y: syScreen, z: pz };
  }

  function transformNormal(nx, ny, nz) {
    const rx = nx * cy - nz * sy;
    const rz = nx * sy + nz * cy;
    const py = ny * cp - rz * sp;
    const pz = ny * sp + rz * cp;
    return [rx, py, pz];
  }

  function rasterTri(v0, v1, v2, r, g, b) {
    const minX = clamp(Math.floor(Math.min(v0.x, v1.x, v2.x)), 0, fw - 1);
    const maxX = clamp(Math.ceil(Math.max(v0.x, v1.x, v2.x)), 0, fw - 1);
    const minY = clamp(Math.floor(Math.min(v0.y, v1.y, v2.y)), 0, fh - 1);
    const maxY = clamp(Math.ceil(Math.max(v0.y, v1.y, v2.y)), 0, fh - 1);

    const denom = (v1.y - v2.y) * (v0.x - v2.x) + (v2.x - v1.x) * (v0.y - v2.y);
    if (Math.abs(denom) < 1e-5) return;

    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        const px = x + 0.5;
        const py = y + 0.5;
        const w0 = ((v1.y - v2.y) * (px - v2.x) + (v2.x - v1.x) * (py - v2.y)) / denom;
        const w1 = ((v2.y - v0.y) * (px - v2.x) + (v0.x - v2.x) * (py - v2.y)) / denom;
        const w2 = 1 - w0 - w1;
        if (w0 >= -0.001 && w1 >= -0.001 && w2 >= -0.001) {
          const z = w0 * v0.z + w1 * v1.z + w2 * v2.z;
          const idx = y * fw + x;
          if (z < zbuf[idx]) {
            zbuf[idx] = z;
            const p = idx * 4;
            rgba[p] = clamp(Math.round(r), 0, 255);
            rgba[p + 1] = clamp(Math.round(g), 0, 255);
            rgba[p + 2] = clamp(Math.round(b), 0, 255);
            rgba[p + 3] = 255;
          }
        }
      }
    }
  }

  for (const box of boxes) {
    const verts = CUBE_VERTS.map(([vx, vy, vz]) =>
      transform(
        box.cx + vx * box.sx,
        box.cy + vy * box.sy,
        box.cz + vz * box.sz
      )
    );

    for (const face of CUBE_FACES) {
      const [tnx, tny, tnz] = transformNormal(face.n[0], face.n[1], face.n[2]);
      // Simple backface cull in view space (camera looks toward +Z)
      if (tnz > 0.25) continue;

      const ndl = Math.max(0, (tnx * lx + tny * ly + tnz * lz) / llen);
      const shade = 0.52 + 0.48 * ndl;
      const r = box.color[0] * shade;
      const g = box.color[1] * shade;
      const b = box.color[2] * shade;

      const a = verts[face.idx[0]];
      const b0 = verts[face.idx[1]];
      const c = verts[face.idx[2]];
      const d = verts[face.idx[3]];
      rasterTri(a, b0, c, r, g, b);
      rasterTri(a, c, d, r, g, b);
    }
  }

  // Add crisp 1px dark retro sprite outline around opaque pixels
  const outlined = Buffer.from(rgba);
  for (let y = 1; y < fh - 1; y++) {
    for (let x = 1; x < fw - 1; x++) {
      const idx = (y * fw + x) * 4;
      if (rgba[idx + 3] !== 0) continue;
      const hasNeighbor =
        rgba[((y - 1) * fw + x) * 4 + 3] > 0 ||
        rgba[((y + 1) * fw + x) * 4 + 3] > 0 ||
        rgba[(y * fw + (x - 1)) * 4 + 3] > 0 ||
        rgba[(y * fw + (x + 1)) * 4 + 3] > 0;
      if (hasNeighbor) {
        outlined[idx] = 14;
        outlined[idx + 1] = 16;
        outlined[idx + 2] = 22;
        outlined[idx + 3] = 255;
      }
    }
  }

  return outlined;
}

function generateVehicleSpriteSheet(boxes, filename) {
  const FRAMES = 16;
  const FW = 64;
  const FH = 48;
  const sheetW = FRAMES * FW;
  const sheet = Buffer.alloc(sheetW * FH * 4);

  // Frame 0 = rear view (+Z away from camera), 4 = right profile, 8 = front view, 12 = left profile
  for (let i = 0; i < FRAMES; i++) {
    const yaw = (i / FRAMES) * Math.PI * 2;
    const frame = renderSUVFrame(boxes, yaw, FW, FH);
    for (let y = 0; y < FH; y++) {
      const srcOff = y * FW * 4;
      const dstOff = (y * sheetW + i * FW) * 4;
      frame.copy(sheet, dstOff, srcOff, srcOff + FW * 4);
    }
  }

  fs.writeFileSync(path.join(ASSETS_DIR, filename), encodePNG(sheetW, FH, sheet));
  console.log(`Generated assets/${filename} (${sheetW}x${FH}, ${FRAMES} angles)`);
}

function renderTriangleFrame(tris, yawRad, fw, fh, shadeOpts = {}) {
  const rgba = Buffer.alloc(fw * fh * 4);
  const zbuf = new Float32Array(fw * fh).fill(Infinity);
  const ambient = shadeOpts.ambient ?? 0.52;
  const diffuse = shadeOpts.diffuse ?? 0.48;

  const pitch = -0.26;
  const cy = Math.cos(yawRad);
  const sy = Math.sin(yawRad);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);

  const lx = -0.35;
  const ly = 0.85;
  const lz = -0.4;
  const llen = Math.hypot(lx, ly, lz);

  const camDist = 6.2;
  const focal = 92;

  function transform(x, y, z) {
    const yc = y - 0.85;
    const rx = x * cy - z * sy;
    const rz = x * sy + z * cy;
    const py = yc * cp - rz * sp;
    const pz = yc * sp + rz * cp + camDist;
    return {
      x: fw * 0.5 + (rx * focal) / pz,
      y: fh * 0.56 - (py * focal) / pz,
      z: pz,
    };
  }

  function transformNormal(nx, ny, nz) {
    const rx = nx * cy - nz * sy;
    const rz = nx * sy + nz * cy;
    const py = ny * cp - rz * sp;
    const pz = ny * sp + rz * cp;
    return [rx, py, pz];
  }

  function rasterTri(v0, v1, v2, r, g, b) {
    const minX = clamp(Math.floor(Math.min(v0.x, v1.x, v2.x)), 0, fw - 1);
    const maxX = clamp(Math.ceil(Math.max(v0.x, v1.x, v2.x)), 0, fw - 1);
    const minY = clamp(Math.floor(Math.min(v0.y, v1.y, v2.y)), 0, fh - 1);
    const maxY = clamp(Math.ceil(Math.max(v0.y, v1.y, v2.y)), 0, fh - 1);
    const denom = (v1.y - v2.y) * (v0.x - v2.x) + (v2.x - v1.x) * (v0.y - v2.y);
    if (Math.abs(denom) < 1e-5) return;

    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        const px = x + 0.5;
        const py = y + 0.5;
        const w0 = ((v1.y - v2.y) * (px - v2.x) + (v2.x - v1.x) * (py - v2.y)) / denom;
        const w1 = ((v2.y - v0.y) * (px - v2.x) + (v0.x - v2.x) * (py - v2.y)) / denom;
        const w2 = 1 - w0 - w1;
        if (w0 >= -0.001 && w1 >= -0.001 && w2 >= -0.001) {
          const z = w0 * v0.z + w1 * v1.z + w2 * v2.z;
          const idx = y * fw + x;
          if (z < zbuf[idx]) {
            zbuf[idx] = z;
            const p = idx * 4;
            rgba[p] = clamp(Math.round(r), 0, 255);
            rgba[p + 1] = clamp(Math.round(g), 0, 255);
            rgba[p + 2] = clamp(Math.round(b), 0, 255);
            rgba[p + 3] = 255;
          }
        }
      }
    }
  }

  for (const tri of tris) {
    const [tnx, tny, tnz] = transformNormal(tri.n[0], tri.n[1], tri.n[2]);
    if (tnz > 0.25) continue;
    const ndl = Math.max(0, (tnx * lx + tny * ly + tnz * lz) / llen);
    let shade = ambient + diffuse * ndl;
    if (tri.emissive) shade = Math.max(shade, 0.9);
    shade = Math.min(1, shade);
    const r = tri.color[0] * shade;
    const g = tri.color[1] * shade;
    const b = tri.color[2] * shade;
    rasterTri(transform(tri.a[0], tri.a[1], tri.a[2]), transform(tri.b[0], tri.b[1], tri.b[2]), transform(tri.c[0], tri.c[1], tri.c[2]), r, g, b);
  }

  const outlined = Buffer.from(rgba);
  for (let y = 1; y < fh - 1; y++) {
    for (let x = 1; x < fw - 1; x++) {
      const idx = (y * fw + x) * 4;
      if (rgba[idx + 3] !== 0) continue;
      const hasNeighbor =
        rgba[((y - 1) * fw + x) * 4 + 3] > 0 ||
        rgba[((y + 1) * fw + x) * 4 + 3] > 0 ||
        rgba[(y * fw + (x - 1)) * 4 + 3] > 0 ||
        rgba[(y * fw + (x + 1)) * 4 + 3] > 0;
      if (hasNeighbor) {
        outlined[idx] = 14;
        outlined[idx + 1] = 16;
        outlined[idx + 2] = 22;
        outlined[idx + 3] = 255;
      }
    }
  }
  return outlined;
}

function generateMeshSpriteSheet(tris, filename, shadeOpts) {
  const FRAMES = 16;
  const FW = 64;
  const FH = 48;
  const sheetW = FRAMES * FW;
  const sheet = Buffer.alloc(sheetW * FH * 4);

  for (let i = 0; i < FRAMES; i++) {
    const yaw = (i / FRAMES) * Math.PI * 2;
    const frame = renderTriangleFrame(tris, yaw, FW, FH, shadeOpts);
    for (let y = 0; y < FH; y++) {
      const srcOff = y * FW * 4;
      const dstOff = (y * sheetW + i * FW) * 4;
      frame.copy(sheet, dstOff, srcOff, srcOff + FW * 4);
    }
  }

  fs.writeFileSync(path.join(ASSETS_DIR, filename), encodePNG(sheetW, FH, sheet));
  console.log(`Generated assets/${filename} (${sheetW}x${FH}, ${FRAMES} angles, ${tris.length} tris)`);
}

function buildTrailerModel(bedLength) {
  const WOOD = [122, 84, 48];
  const FRAME = [48, 52, 58];
  const TIRE = [24, 24, 28];
  const RIM = [175, 182, 192];
  const TAILLIGHT = [245, 38, 42];
  const len = bedLength;
  return [
    makeBox(0, 0.42, -0.15, 1.35, 0.16, len, WOOD),
    makeBox(0, 0.28, -0.15, 1.2, 0.12, len * 0.92, FRAME),
    makeBox(0, 0.36, len * 0.55, 0.18, 0.1, 0.7, FRAME),
    makeBox(-0.62, 0.28, -0.35, 0.28, 0.5, 0.5, TIRE),
    makeBox(0.62, 0.28, -0.35, 0.28, 0.5, 0.5, TIRE),
    makeBox(-0.62, 0.28, 0.15, 0.28, 0.5, 0.5, TIRE),
    makeBox(0.62, 0.28, 0.15, 0.28, 0.5, 0.5, TIRE),
    makeBox(-0.62, 0.28, -0.35, 0.12, 0.22, 0.22, RIM),
    makeBox(0.62, 0.28, -0.35, 0.12, 0.22, 0.22, RIM),
    makeBox(-0.48, 0.55, -len * 0.55, 0.16, 0.16, 0.08, TAILLIGHT),
    makeBox(0.48, 0.55, -len * 0.55, 0.16, 0.16, 0.08, TAILLIGHT),
  ];
}

const spritesOnly = process.argv.includes('--sprites-only');
const minivanOnly = process.argv.includes('--minivan-only');
const trailersOnly = process.argv.includes('--trailers-only');
const mapsOnly = process.argv.includes('--maps-only');
const sceneryOnly = process.argv.includes('--scenery-only');
const cupArg = process.argv.find((a) => a.startsWith('--cup='));
const mapArg = process.argv.find((a) => a.startsWith('--map='));
const filterCup = cupArg ? cupArg.slice('--cup='.length) : null;
const filterMap = mapArg ? mapArg.slice('--map='.length) : null;

if (minivanOnly) {
  generateMeshSpriteSheet(buildMinivanMesh(), 'minivan-sprites.png', { ambient: 0.68, diffuse: 0.32 });
} else if (trailersOnly) {
  generateVehicleSpriteSheet(buildTrailerModel(1.15), 'trailer-small-sprites.png');
  generateVehicleSpriteSheet(buildTrailerModel(1.55), 'trailer-medium-sprites.png');
  generateVehicleSpriteSheet(buildTrailerModel(2.05), 'trailer-large-sprites.png');
} else if (sceneryOnly) {
  for (const mapDef of MAPS) {
    if (filterCup && (mapDef.cup || 'green-circle') !== filterCup) continue;
    if (filterMap && mapDef.id !== filterMap) continue;
    const surfacePath = path.join(ROOT, 'public', mapDef.assets.surface);
    const heightPath = path.join(ROOT, 'public', mapDef.assets.height);
    const surfacePng = PNG.sync.read(fs.readFileSync(surfacePath));
    const heightPng = PNG.sync.read(fs.readFileSync(heightPath));
    const heightVals = decodeHeightValues(heightPng.data, heightPng.width, heightPng.height, mapDef);
    const { sceneryLayer, sceneryCounts } = generateSceneryLayer(
      surfacePng.width,
      surfacePng.height,
      surfacePng.data,
      heightVals,
      mapDef
    );
    const outScenery = path.join(ROOT, 'public', mapDef.assets.scenery);
    fs.writeFileSync(outScenery, encodePNG(surfacePng.width, surfacePng.height, sceneryLayer));
    console.log(
      `Generated scenery ${mapDef.id} (${surfacePng.width}x${surfacePng.height}, ` +
      `total=${sceneryCounts.total}[T:${sceneryCounts.trees} B:${sceneryCounts.boulders} G:${sceneryCounts.grass} W:${sceneryCounts.water}]) -> public/${mapDef.assets.scenery}`
    );
  }
} else {
  if (!spritesOnly) {
    for (const mapDef of MAPS) {
      if (filterCup && (mapDef.cup || 'green-circle') !== filterCup) continue;
      if (filterMap && mapDef.id !== filterMap) continue;
      generateTrackMaps(mapDef);
    }
  }
  if (!mapsOnly) {
    generateVehicleSpriteSheet(buildCarModel(), 'car-sprites.png');
    generateVehicleSpriteSheet(buildSUVModel(), 'suv-sprites.png');
    generateVehicleSpriteSheet(buildCherokeeModel(), 'cherokee-sprites.png');
    generateVehicleSpriteSheet(buildTruckModel(), 'truck-sprites.png');
    generateMeshSpriteSheet(buildMinivanMesh(), 'minivan-sprites.png', { ambient: 0.68, diffuse: 0.32 });
    generateVehicleSpriteSheet(buildTrailerModel(1.15), 'trailer-small-sprites.png');
    generateVehicleSpriteSheet(buildTrailerModel(1.55), 'trailer-medium-sprites.png');
    generateVehicleSpriteSheet(buildTrailerModel(2.05), 'trailer-large-sprites.png');
  }
}

writeCupTrophies();

// New map PNGs change what the AI's baked route costs were measured on: rebake those maps.
if (!spritesOnly && !minivanOnly && !trailersOnly) {
  const regenerated = MAPS
    .filter((m) => (!filterCup || (m.cup || 'green-circle') === filterCup) && (!filterMap || m.id === filterMap))
    .filter((m) => (m.branches || []).length > 0)
    .map((m) => m.id);
  if (regenerated.length > 0) {
    const res = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'route-bake', 'bake-maps.mjs'), ...regenerated, '--quiet'], { stdio: 'inherit' });
    if (res.status !== 0) console.error('Route bake failed: run npm run bake-routes');
  }
}
