// Brush, texture synthesis, mud, scenery, and heightmap sculpting/gradient engines
// for the Full Send Standalone Map Editor.

import {
  SURFACE_COLORS,
  SURFACE_TYPES,
  SCENERY_COLORS,
  SCENERY_TYPES,
  WALL_HEIGHT,
  MAX_TERRAIN_HEIGHT,
  buildTrackSpline,
  buildBranchSpline,
  getBranchTerrainMix,
  sampleSplineAtT,
} from '/shared/track-data.js';
import {
  buildGradeProfile,
  gradedHeight,
  REGION,
  normalizeGrade,
  bilinear,
  measureWallSlopes,
  WALL_BAND,
  BAND_EDGE_EPS,
} from './road-grade.js';
import { FLOOD_WATER_COLOR, buildFloodLevelMap, isFloodPixel } from '/shared/flood-water.js';
import { encodeHeightValues, heightEncodingOf, HEIGHT_ENCODINGS } from '/shared/height-codec.js';

/** Heightmap levels for this map: 65535 on rg16, 255 on the legacy 8-bit path. */
export function heightLevelsOf(mapDef) {
  return heightEncodingOf(mapDef) === HEIGHT_ENCODINGS.RG16 ? 65535 : 255;
}

export function heightQuantumOf(mapDef) {
  const maxH = Number(mapDef && mapDef.maxHeight) || 44;
  return maxH / heightLevelsOf(mapDef);
}

import { drawPreviewPitStrips, drawPreviewStructuresAndProps } from './preview-props.js';
export { getPointBank, SPLINE_BANK_MAX } from './road-grade.js';

/** Ratio wall height at Max Height 44 (same units as the spline Wall Height input). */
export const DEFAULT_WALL_HEIGHT = WALL_HEIGHT;
export const WALL_HEIGHT_REF_MAX = MAX_TERRAIN_HEIGHT;
export const WALL_HEIGHT_MAX = 40;

export function ratioWallHeight(mapDef) {
  const n = Number(mapDef && mapDef.wallHeight);
  if (!Number.isFinite(n) || n < 0) return DEFAULT_WALL_HEIGHT;
  return Math.min(WALL_HEIGHT_MAX, n);
}

/** World-unit wall rise: stored ratio × (maxHeight / 44). */
export function wallHeightWorld(mapDef) {
  const maxH = Number(mapDef && mapDef.maxHeight) || WALL_HEIGHT_REF_MAX;
  return ratioWallHeight(mapDef) * (maxH / WALL_HEIGHT_REF_MAX);
}

export const SURFACE_PALETTE = [
  { type: SURFACE_TYPES.PAVEMENT, label: 'Pavement', color: '#4040ff', rgb: SURFACE_COLORS.PAVEMENT },
  { type: SURFACE_TYPES.DIRT, label: 'Dirt', color: '#ffaa00', rgb: SURFACE_COLORS.DIRT },
  { type: SURFACE_TYPES.DIRT_TRACK, label: 'Dirt Track', color: '#b96400', rgb: SURFACE_COLORS.DIRT_TRACK },
  { type: SURFACE_TYPES.GRASS, label: 'Grass', color: '#82be28', rgb: SURFACE_COLORS.GRASS },
  { type: SURFACE_TYPES.MUD, label: 'Mud', color: '#6e4824', rgb: SURFACE_COLORS.MUD },
  { type: SURFACE_TYPES.ROCKS, label: 'Rocks', color: '#aa55ff', rgb: SURFACE_COLORS.ROCKS },
  { type: SURFACE_TYPES.OFFROAD, label: 'Offroad', color: '#2b2b2b', rgb: SURFACE_COLORS.OFFROAD },
  { type: SURFACE_TYPES.WALL, label: 'Wall', color: '#ff2020', rgb: SURFACE_COLORS.WALL },
  { type: SURFACE_TYPES.OUT_OF_BOUNDS, label: 'Out of Bounds', color: '#800000', rgb: SURFACE_COLORS.OUT_OF_BOUNDS },
  { type: SURFACE_TYPES.BOOST, label: 'Boost Pad', color: '#00ffff', rgb: SURFACE_COLORS.BOOST },
  { type: SURFACE_TYPES.PIT_STRIP, label: 'Pit Strip', color: '#ff00ff', rgb: SURFACE_COLORS.PIT_STRIP },
  { type: SURFACE_TYPES.START_FINISH, label: 'Start / Finish', color: '#00ff00', rgb: SURFACE_COLORS.START_FINISH },
];

export const SCENERY_PALETTE = [
  { type: SCENERY_TYPES.STATIC_BOULDER, label: 'Boulder (Solid)', color: '#ff8c00', rgb: SCENERY_COLORS.STATIC_BOULDER, mode: 'stamp', defaultRadius: 5 },
  { type: SCENERY_TYPES.TREE, label: 'Tree (Solid)', color: '#14a028', rgb: SCENERY_COLORS.TREE, mode: 'stamp', defaultRadius: 8 },
  { type: SCENERY_TYPES.GRASS_TUFT, label: 'Grass Tuft', color: '#b4ff3c', rgb: SCENERY_COLORS.GRASS_TUFT, mode: 'stamp', defaultRadius: 4 },
  { type: SCENERY_TYPES.WATER_POOL, label: 'Water Pool', color: '#1e90ff', rgb: SCENERY_COLORS.WATER_POOL, mode: 'paint', defaultRadius: 22 },
  { type: 'ERASE', label: 'Eraser', color: '#444b5a', rgb: [0, 0, 0], mode: 'erase', defaultRadius: 16 },
];

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Pixel edge length of one edit/render chunk (power-of-two keeps division cheap). */
export const CHUNK_SIZE = 64;

/**
 * Allocate a dirty-chunk bitset covering a w×h map.
 * `allDirty` short-circuits to a full-map rebuild until the first consume.
 */
export function createChunkDirtyGrid(w, h, chunkSize = CHUNK_SIZE) {
  const cols = Math.max(1, Math.ceil(w / chunkSize));
  const rows = Math.max(1, Math.ceil(h / chunkSize));
  return {
    chunkSize,
    cols,
    rows,
    dirty: new Uint8Array(cols * rows),
    allDirty: true,
    dirtyCount: cols * rows,
  };
}

/** Mark every chunk dirty (map load, undo restore, full flush). */
export function markAllChunksDirty(grid) {
  if (!grid) return;
  grid.dirty.fill(1);
  grid.allDirty = true;
  grid.dirtyCount = grid.cols * grid.rows;
}

/** Mark chunks overlapping a pixel AABB dirty. Null/omitted rect => all dirty. */
export function markChunksDirtyForRect(grid, rect, mapW, mapH) {
  if (!grid) return;
  if (!rect) {
    markAllChunksDirty(grid);
    return;
  }
  const cs = grid.chunkSize;
  const x0 = Math.max(0, rect.x0 | 0);
  const y0 = Math.max(0, rect.y0 | 0);
  const x1 = Math.min(mapW - 1, rect.x1 | 0);
  const y1 = Math.min(mapH - 1, rect.y1 | 0);
  if (x0 > x1 || y0 > y1) return;

  const c0 = Math.floor(x0 / cs);
  const r0 = Math.floor(y0 / cs);
  const c1 = Math.floor(x1 / cs);
  const r1 = Math.floor(y1 / cs);
  for (let r = r0; r <= r1; r++) {
    const rowOff = r * grid.cols;
    for (let c = c0; c <= c1; c++) {
      const i = rowOff + c;
      if (!grid.dirty[i]) {
        grid.dirty[i] = 1;
        grid.dirtyCount++;
      }
    }
  }
  if (grid.dirtyCount >= grid.cols * grid.rows) grid.allDirty = true;
}

/**
 * Consume dirty chunks into merged pixel rects (row-wise runs), then clear the grid.
 * Returns [] when nothing is dirty.
 */
export function consumeDirtyChunkRects(grid, mapW, mapH) {
  if (!grid || (!grid.allDirty && grid.dirtyCount <= 0)) return [];

  const cs = grid.chunkSize;
  const { cols, rows } = grid;
  const rects = [];

  if (grid.allDirty) {
    rects.push({ x0: 0, y0: 0, x1: mapW - 1, y1: mapH - 1 });
  } else {
    for (let r = 0; r < rows; r++) {
      let runStart = -1;
      const rowOff = r * cols;
      for (let c = 0; c <= cols; c++) {
        const on = c < cols && grid.dirty[rowOff + c];
        if (on && runStart < 0) runStart = c;
        if (!on && runStart >= 0) {
          const x0 = runStart * cs;
          const y0 = r * cs;
          rects.push({
            x0,
            y0,
            x1: Math.min(mapW - 1, c * cs - 1),
            y1: Math.min(mapH - 1, y0 + cs - 1),
          });
          runStart = -1;
        }
      }
    }
  }

  grid.dirty.fill(0);
  grid.allDirty = false;
  grid.dirtyCount = 0;
  return rects;
}

function expandRect(rect, pad, w, h) {
  return {
    x0: Math.max(0, (rect.x0 | 0) - pad),
    y0: Math.max(0, (rect.y0 | 0) - pad),
    x1: Math.min(w - 1, (rect.x1 | 0) + pad),
    y1: Math.min(h - 1, (rect.y1 | 0) + pad),
  };
}

function unionRects(a, b) {
  if (!a) return b ? { ...b } : null;
  if (!b) return { ...a };
  return {
    x0: Math.min(a.x0, b.x0),
    y0: Math.min(a.y0, b.y0),
    x1: Math.max(a.x1, b.x1),
    y1: Math.max(a.y1, b.y1),
  };
}

// Deterministic hash noise matching tools/generate-assets.mjs
export function hash2(x, y) {
  let h = (x * 374761393 + y * 668265263) ^ 0x5bf03635;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

function valueNoise2D(x, y, seed = 0) {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const xf = x - xi;
  const yf = y - yi;
  const u = xf * xf * (3 - 2 * xf);
  const v = yf * yf * (3 - 2 * yf);

  const sx = xi + seed * 31;
  const sy = yi + seed * 17;
  const v00 = hash2(sx, sy);
  const v10 = hash2(sx + 1, sy);
  const v01 = hash2(sx, sy + 1);
  const v11 = hash2(sx + 1, sy + 1);

  const nx0 = v00 + (v10 - v00) * u;
  const nx1 = v01 + (v11 - v01) * u;
  return nx0 + (nx1 - nx0) * v;
}

function fbmNoise2D(x, y, scale = 18, seed = 0) {
  const inv = 1 / Math.max(2, scale);
  const n1 = valueNoise2D(x * inv, y * inv, seed) * 2 - 1;
  const n2 = valueNoise2D(x * inv * 2.1, y * inv * 2.1, seed + 137) * 2 - 1;
  return clamp(n1 * 0.68 + n2 * 0.32, -1, 1);
}

const PIT_STRIPE_LIGHT = [255, 138, 240];
const PIT_STRIPE_DARK = [216, 78, 236];
const PIT_EDGE_RGB = [255, 255, 255];
const PIT_STRIPE_LEN = 4; // px along the strip per stripe
const PIT_EDGE_WIDTH = 2; // px of white line inside each edge

/**
 * Synthesize textured visual pixel RGB for a given surface type at world (x, y),
 * matching the visual aesthetic of tools/generate-assets.mjs.
 */
export function sampleVisualTextureRGB(surfaceType, x, y) {
  const n1 = hash2(x, y);
  const n2 = hash2(x >> 2, y >> 2);
  const n3 = hash2(x >> 3, y >> 3);

  let r = 60;
  let g = 60;
  let b = 60;

  switch (surfaceType) {
    case SURFACE_TYPES.PAVEMENT: {
      const grain = (n1 - 0.5) * 14 + (n2 - 0.5) * 10;
      r = 56 + grain;
      g = 62 + grain;
      b = 74 + grain;
      break;
    }
    case SURFACE_TYPES.DIRT: {
      r = 172 + (n1 - 0.5) * 28 + (n2 - 0.5) * 18;
      g = 110 + (n1 - 0.5) * 20 + (n2 - 0.5) * 14;
      b = 62 + (n1 - 0.5) * 14;
      break;
    }
    case SURFACE_TYPES.DIRT_TRACK: {
      const grain = (n1 - 0.5) * 10 + (n2 - 0.5) * 8;
      r = 128 + grain;
      g = 78 + grain * 0.78;
      b = 44 + grain * 0.55;
      break;
    }
    case SURFACE_TYPES.GRASS: {
      r = 58 + n2 * 22 + (n1 - 0.5) * 14;
      g = 126 + n2 * 30 + (n1 - 0.5) * 18;
      b = 44 + n2 * 14 + (n1 - 0.5) * 10;
      break;
    }
    case SURFACE_TYPES.MUD: {
      r = 92 + (n1 - 0.5) * 18 + (n2 - 0.5) * 14;
      g = 62 + (n1 - 0.5) * 14 + (n2 - 0.5) * 10;
      b = 34 + (n1 - 0.5) * 10;
      break;
    }
    case SURFACE_TYPES.ROCKS: {
      const rockTone = 104 + n3 * 38 + (n1 - 0.5) * 24;
      r = rockTone * 1.02;
      g = rockTone * 0.96;
      b = rockTone * 0.90;
      break;
    }
    case SURFACE_TYPES.OFFROAD: {
      r = 128 + n2 * 22 + (n1 - 0.5) * 16;
      g = 96 + n2 * 18 + (n1 - 0.5) * 14;
      b = 64 + n2 * 12 + (n1 - 0.5) * 10;
      break;
    }
    case SURFACE_TYPES.WALL: {
      const stripe = (((x >> 3) + (y >> 3)) & 1) === 0;
      r = stripe ? 236 : 38;
      g = stripe ? 54 : 196;
      b = stripe ? 64 : 245;
      break;
    }
    case SURFACE_TYPES.OUT_OF_BOUNDS: {
      r = 44 + n2 * 18 + n1 * 10;
      g = 72 + n2 * 20 + n1 * 10;
      b = 42 + n2 * 12;
      break;
    }
    case SURFACE_TYPES.BOOST: {
      const chevron = (((x + y) >> 2) & 1) === 0;
      r = chevron ? 30 : 120;
      g = chevron ? 225 : 255;
      b = 255;
      break;
    }
    case SURFACE_TYPES.PIT_STRIP: {
      // Freehand painting has no direction, so its stripes follow the map rows. Stamped strips
      // run theirs across the spline instead (stampPitStripToTrackLayers).
      [r, g, b] = ((y >> 2) & 1) === 0 ? PIT_STRIPE_LIGHT : PIT_STRIPE_DARK;
      break;
    }
    case SURFACE_TYPES.START_FINISH: {
      const chk = (((x >> 2) + (y >> 2)) & 1) === 0;
      r = chk ? 245 : 28;
      g = chk ? 245 : 32;
      b = chk ? 245 : 38;
      break;
    }
    default:
      break;
  }

  return [
    clamp(Math.round(r), 0, 255),
    clamp(Math.round(g), 0, 255),
    clamp(Math.round(b), 0, 255),
  ];
}

/**
 * Classify a surface pixel RGB back into a SURFACE_TYPES key (matching Track.getSurfaceAt).
 */
export function classifySurfaceRGB(r, g, b) {
  if (r > 200 && g < 60 && b < 60) return SURFACE_TYPES.WALL;
  if (r > 90 && r <= 180 && g < 50 && b < 50) return SURFACE_TYPES.OUT_OF_BOUNDS;
  if (r > 200 && g < 60 && b > 200) return SURFACE_TYPES.PIT_STRIP;
  if (r < 60 && g > 200 && b > 200) return SURFACE_TYPES.BOOST;
  if (r < 60 && g > 200 && b < 60) return SURFACE_TYPES.START_FINISH;
  if (r > 200 && g > 120 && b < 60) return SURFACE_TYPES.DIRT;
  if (r > 155 && r <= 200 && g > 70 && g <= 130 && b < 50) return SURFACE_TYPES.DIRT_TRACK;
  if (r > 90 && r < 180 && g > 150 && b < 80) return SURFACE_TYPES.GRASS;
  if (r > 80 && r < 145 && g > 50 && g < 110 && b < 70) return SURFACE_TYPES.MUD;
  if (r < 110 && g < 110 && b > 200) return SURFACE_TYPES.PAVEMENT;
  if (r > 130 && g > 50 && b > 200) return SURFACE_TYPES.ROCKS;
  return SURFACE_TYPES.OFFROAD;
}

const WALL_SCAN_DIRS = [
  [1, 0], [-1, 0], [0, 1], [0, -1],
  [1, 1], [-1, 1], [1, -1], [-1, -1],
];

/**
 * Determine which striped wall palette a WALL pixel at (x, y) should use by scanning
 * outward through contiguous WALL pixels along 8 directions to see what surfaces touch it:
 *  1. At least one side touching GRASS   -> Red & Blue  ([238,52,62] / [35,196,245]) (prioritized)
 *  2. At least one side touching OFFROAD -> Orange & Brown ([225,125,42] / [95,58,36])
 *  3. Neither                            -> Black & White ([242,242,246] / [26,28,34])
 */
function sampleWallStripeRGB(surfData, w, h, x, y) {
  let touchesGrass = false;
  let touchesOffroad = false;
  const maxStep = 14;

  for (let d = 0; d < WALL_SCAN_DIRS.length; d++) {
    const dx = WALL_SCAN_DIRS[d][0];
    const dy = WALL_SCAN_DIRS[d][1];
    for (let step = 1; step <= maxStep; step++) {
      const nx = x + dx * step;
      const ny = y + dy * step;
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) break;
      const ni = (ny * w + nx) * 4;
      const surf = classifySurfaceRGB(surfData[ni], surfData[ni + 1], surfData[ni + 2]);
      if (surf === SURFACE_TYPES.WALL) continue;
      if (surf === SURFACE_TYPES.GRASS) {
        touchesGrass = true;
      } else if (surf === SURFACE_TYPES.OFFROAD) {
        touchesOffroad = true;
      }
      break;
    }
    if (touchesGrass) break;
  }

  const stripe = (((x >> 3) + (y >> 3)) & 1) === 0;
  if (touchesGrass) {
    return stripe ? [238, 52, 62] : [35, 196, 245];
  }
  if (touchesOffroad) {
    return stripe ? [225, 125, 42] : [95, 58, 36];
  }
  return stripe ? [242, 242, 246] : [26, 28, 34];
}

/**
 * Override visual map pixels wherever surface code is WALL inside `rect` (padded by 16px
 * so painting grass/offroad next to an existing wall immediately updates its stripe colors).
 */
export function enforceWallVisualOverrides(state, rect) {
  if (!rect) return null;
  const { width: w, height: h } = state;
  const surfData = state.surfaceImageData.data;
  const mapData = state.mapImageData.data;

  const pad = 16;
  const x0 = Math.max(0, (rect.x0 | 0) - pad);
  const y0 = Math.max(0, (rect.y0 | 0) - pad);
  const x1 = Math.min(w - 1, (rect.x1 | 0) + pad);
  const y1 = Math.min(h - 1, (rect.y1 | 0) + pad);

  let anyWall = false;
  for (let y = y0; y <= y1; y++) {
    const rowOff = y * w;
    for (let x = x0; x <= x1; x++) {
      const idx = (rowOff + x) * 4;
      if (surfData[idx] > 200 && surfData[idx + 1] < 60 && surfData[idx + 2] < 60) {
        const [vr, vg, vb] = sampleWallStripeRGB(surfData, w, h, x, y);
        mapData[idx] = vr;
        mapData[idx + 1] = vg;
        mapData[idx + 2] = vb;
        mapData[idx + 3] = 255;
        anyWall = true;
      }
    }
  }

  return anyWall ? { x0, y0, x1, y1 } : rect;
}

function makeBrushShapeMetrics(radius, shape, angleDeg) {
  const isSquare = shape === 'square';
  const rad = ((Number(angleDeg) || 0) * Math.PI) / 180;
  const cosA = isSquare ? Math.cos(rad) : 1;
  const sinA = isSquare ? Math.sin(rad) : 0;
  const extent = isSquare
    ? Math.ceil(radius * (Math.abs(cosA) + Math.abs(sinA)))
    : Math.ceil(radius);
  return { isSquare, cosA, sinA, extent, r2: radius * radius };
}

/**
 * Returns normalized distance [0..1] inside brush shape, or > 1 if outside.
 */
function brushDistNorm(dx, dy, radius, m) {
  if (m.isSquare) {
    const lx = dx * m.cosA + dy * m.sinA;
    const ly = -dx * m.sinA + dy * m.cosA;
    const maxAxis = Math.max(Math.abs(lx), Math.abs(ly));
    return maxAxis / radius;
  }
  const d2 = dx * dx + dy * dy;
  if (d2 > m.r2) return 2;
  return Math.sqrt(d2) / radius;
}

/**
 * Paint a paired track/texture dab onto surface and/or visual map buffers.
 * Walls in the surface code always override the visual texture with generated striped walls.
 * Returns dirty bounding box { x0, y0, x1, y1 } or null.
 */
export function paintTextureDab(state, cx, cy, opts) {
  const { width: w, height: h } = state;
  const radius = Math.max(1, opts.radius || 16);
  const surfaceType = opts.surfaceType || SURFACE_TYPES.DIRT;
  const paintSurface = opts.paintSurface !== false;
  const paintVisual = opts.paintVisual !== false;
  const hardness = clamp(opts.hardness ?? 0.85, 0.05, 1.0);
  const wallMask = opts.wallMask || 'all';
  const surfRGB = SURFACE_COLORS[surfaceType] || SURFACE_COLORS.OFFROAD;
  const bm = makeBrushShapeMetrics(radius, opts.shape, opts.angleDeg);

  const x0 = Math.max(0, Math.floor(cx - bm.extent));
  const y0 = Math.max(0, Math.floor(cy - bm.extent));
  const x1 = Math.min(w - 1, Math.ceil(cx + bm.extent));
  const y1 = Math.min(h - 1, Math.ceil(cy + bm.extent));
  if (x0 > x1 || y0 > y1) return null;

  const surfData = state.surfaceImageData.data;
  const mapData = state.mapImageData.data;

  for (let y = y0; y <= y1; y++) {
    const dy = y - cy;
    const rowOff = y * w;
    for (let x = x0; x <= x1; x++) {
      const dx = x - cx;
      const distNorm = brushDistNorm(dx, dy, radius, bm);
      if (distNorm > 1) continue;
      const pixIdx = rowOff + x;
      if (!passesHeightWallMask(surfData, pixIdx, wallMask)) continue;

      const idx = pixIdx * 4;
      if (paintSurface) {
        surfData[idx] = surfRGB[0];
        surfData[idx + 1] = surfRGB[1];
        surfData[idx + 2] = surfRGB[2];
        surfData[idx + 3] = 255;
      }

      if (paintVisual) {
        const [vr, vg, vb] = sampleVisualTextureRGB(surfaceType, x, y);
        if (hardness >= 0.99 || distNorm <= hardness) {
          mapData[idx] = vr;
          mapData[idx + 1] = vg;
          mapData[idx + 2] = vb;
          mapData[idx + 3] = 255;
        } else {
          const blend = clamp(1 - (distNorm - hardness) / Math.max(0.01, 1 - hardness), 0, 1);
          mapData[idx] = Math.round(mapData[idx] + (vr - mapData[idx]) * blend);
          mapData[idx + 1] = Math.round(mapData[idx + 1] + (vg - mapData[idx + 1]) * blend);
          mapData[idx + 2] = Math.round(mapData[idx + 2] + (vb - mapData[idx + 2]) * blend);
          mapData[idx + 3] = 255;
        }
      }
    }
  }

  return enforceWallVisualOverrides(state, { x0, y0, x1, y1 });
}

/**
 * Flood-fill (paint bucket) contiguous pixels matching the clicked surface code.
 * Respects Wall Lock (`wallMask`) and paired/surface-only/visual-only targets, and
 * automatically updates striped wall visual overrides.
 */
export function floodFillTexture(state, startX, startY, opts) {
  const { width: w, height: h } = state;
  const sx = Math.floor(startX);
  const sy = Math.floor(startY);
  if (sx < 0 || sy < 0 || sx >= w || sy >= h) return null;

  const surfData = state.surfaceImageData.data;
  const mapData = state.mapImageData.data;
  const surfaceType = opts.surfaceType || SURFACE_TYPES.DIRT;
  const paintSurface = opts.paintSurface !== false;
  const paintVisual = opts.paintVisual !== false;
  const wallMask = opts.wallMask || 'all';
  const surfRGB = SURFACE_COLORS[surfaceType] || SURFACE_COLORS.OFFROAD;

  const startIdx = sy * w + sx;
  if (!passesHeightWallMask(surfData, startIdx, wallMask)) return null;

  const s4 = startIdx * 4;
  const seedSurf = classifySurfaceRGB(surfData[s4], surfData[s4 + 1], surfData[s4 + 2]);

  // If painting surface only onto the exact same surface type, nothing would change
  if (seedSurf === surfaceType && !paintVisual) return null;

  const visited = new Uint8Array(w * h);
  const stack = new Int32Array(w * h);
  let sp = 0;
  visited[startIdx] = 1;
  stack[sp++] = startIdx;

  let x0 = sx;
  let y0 = sy;
  let x1 = sx;
  let y1 = sy;
  let count = 0;

  while (sp > 0) {
    const pIdx = stack[--sp];
    const x = pIdx % w;
    const y = (pIdx - x) / w;
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;

    const idx4 = pIdx * 4;
    if (paintSurface) {
      surfData[idx4] = surfRGB[0];
      surfData[idx4 + 1] = surfRGB[1];
      surfData[idx4 + 2] = surfRGB[2];
      surfData[idx4 + 3] = 255;
    }
    if (paintVisual) {
      const [vr, vg, vb] = sampleVisualTextureRGB(surfaceType, x, y);
      mapData[idx4] = vr;
      mapData[idx4 + 1] = vg;
      mapData[idx4 + 2] = vb;
      mapData[idx4 + 3] = 255;
    }
    count++;

    // 4-neighbor expansion
    if (x > 0) {
      const n = pIdx - 1;
      if (!visited[n] && passesHeightWallMask(surfData, n, wallMask)) {
        const n4 = n * 4;
        if (classifySurfaceRGB(surfData[n4], surfData[n4 + 1], surfData[n4 + 2]) === seedSurf) {
          visited[n] = 1;
          stack[sp++] = n;
        }
      }
    }
    if (x + 1 < w) {
      const n = pIdx + 1;
      if (!visited[n] && passesHeightWallMask(surfData, n, wallMask)) {
        const n4 = n * 4;
        if (classifySurfaceRGB(surfData[n4], surfData[n4 + 1], surfData[n4 + 2]) === seedSurf) {
          visited[n] = 1;
          stack[sp++] = n;
        }
      }
    }
    if (y > 0) {
      const n = pIdx - w;
      if (!visited[n] && passesHeightWallMask(surfData, n, wallMask)) {
        const n4 = n * 4;
        if (classifySurfaceRGB(surfData[n4], surfData[n4 + 1], surfData[n4 + 2]) === seedSurf) {
          visited[n] = 1;
          stack[sp++] = n;
        }
      }
    }
    if (y + 1 < h) {
      const n = pIdx + w;
      if (!visited[n] && passesHeightWallMask(surfData, n, wallMask)) {
        const n4 = n * 4;
        if (classifySurfaceRGB(surfData[n4], surfData[n4 + 1], surfData[n4 + 2]) === seedSurf) {
          visited[n] = 1;
          stack[sp++] = n;
        }
      }
    }
  }

  if (count === 0) return null;
  return enforceWallVisualOverrides(state, { x0, y0, x1, y1 });
}

/**
 * Paint or erase the mud layer (`*-mud.png`): mud, or flood water (`opts.flood`).
 * A pixel is one or the other; Track.getSurfaceAt tells them apart with flood-water.js.
 */
export function paintMudDab(state, cx, cy, opts) {
  const { width: w, height: h } = state;
  const radius = Math.max(1, opts.radius || 18);
  const erase = Boolean(opts.erase);
  const flood = Boolean(opts.flood);
  const wallMask = opts.wallMask || 'all';
  const surfData = state.surfaceImageData ? state.surfaceImageData.data : null;
  const bm = makeBrushShapeMetrics(radius, opts.shape, opts.angleDeg);
  const x0 = Math.max(0, Math.floor(cx - bm.extent));
  const y0 = Math.max(0, Math.floor(cy - bm.extent));
  const x1 = Math.min(w - 1, Math.ceil(cx + bm.extent));
  const y1 = Math.min(h - 1, Math.ceil(cy + bm.extent));
  if (x0 > x1 || y0 > y1) return null;

  const mudData = state.mudImageData.data;

  for (let y = y0; y <= y1; y++) {
    const dy = y - cy;
    const rowOff = y * w;
    for (let x = x0; x <= x1; x++) {
      const dx = x - cx;
      if (brushDistNorm(dx, dy, radius, bm) > 1) continue;
      const pixIdx = rowOff + x;
      if (!passesHeightWallMask(surfData, pixIdx, wallMask)) continue;

      const idx = pixIdx * 4;
      if (erase) {
        mudData[idx] = 0;
        mudData[idx + 1] = 0;
        mudData[idx + 2] = 0;
        mudData[idx + 3] = 0;
      } else if (flood) {
        mudData[idx] = FLOOD_WATER_COLOR[0];
        mudData[idx + 1] = FLOOD_WATER_COLOR[1];
        mudData[idx + 2] = FLOOD_WATER_COLOR[2];
        mudData[idx + 3] = 255;
      } else {
        const n = hash2(x, y);
        mudData[idx] = Math.round(92 + (n - 0.5) * 18);
        mudData[idx + 1] = Math.round(60 + (n - 0.5) * 12);
        mudData[idx + 2] = Math.round(30 + (n - 0.5) * 8);
        mudData[idx + 3] = 215;
      }
    }
  }

  return { x0, y0, x1, y1 };
}

/**
 * Stamp or paint scenery layer (`*-scenery.png`).
 */
export function paintSceneryDab(state, cx, cy, opts) {
  const { width: w, height: h } = state;
  const radius = Math.max(1.5, opts.radius || 6);
  const sceneryType = opts.sceneryType || SCENERY_TYPES.STATIC_BOULDER;
  const erase = sceneryType === 'ERASE' || Boolean(opts.erase);
  const wallMask = opts.wallMask || 'all';
  const surfData = state.surfaceImageData ? state.surfaceImageData.data : null;
  const rgb = SCENERY_COLORS[sceneryType] || [255, 140, 0];
  const bm = makeBrushShapeMetrics(radius, opts.shape, opts.angleDeg);

  const x0 = Math.max(0, Math.floor(cx - bm.extent));
  const y0 = Math.max(0, Math.floor(cy - bm.extent));
  const x1 = Math.min(w - 1, Math.ceil(cx + bm.extent));
  const y1 = Math.min(h - 1, Math.ceil(cy + bm.extent));
  if (x0 > x1 || y0 > y1) return null;

  const data = state.sceneryImageData.data;

  for (let y = y0; y <= y1; y++) {
    const dy = y - cy;
    const rowOff = y * w;
    for (let x = x0; x <= x1; x++) {
      const dx = x - cx;
      if (brushDistNorm(dx, dy, radius, bm) > 1) continue;
      const pixIdx = rowOff + x;
      if (!passesHeightWallMask(surfData, pixIdx, wallMask)) continue;
      const idx = pixIdx * 4;
      if (erase) {
        data[idx] = 0;
        data[idx + 1] = 0;
        data[idx + 2] = 0;
        data[idx + 3] = 0;
      } else {
        data[idx] = rgb[0];
        data[idx + 1] = rgb[1];
        data[idx + 2] = rgb[2];
        data[idx + 3] = 255;
      }
    }
  }

  return { x0, y0, x1, y1 };
}

function isWaterSceneryPixel(data, idx4) {
  return data[idx4 + 3] > 128 && data[idx4 + 2] > 180 && data[idx4] < 100 && data[idx4 + 1] > 80;
}

/** Generation-stamp visit scratch so incremental water updates avoid w×h fills/allocs. */
let _visitStampA = new Uint16Array(0);
let _visitStampB = new Uint16Array(0);
let _visitGenA = 0;
let _visitGenB = 0;

function acquireVisitScratch(which, total) {
  if (which === 'a') {
    if (_visitStampA.length < total) {
      _visitStampA = new Uint16Array(total);
      _visitGenA = 1;
    } else {
      _visitGenA = (_visitGenA + 1) & 0xffff;
      if (_visitGenA === 0) {
        _visitStampA.fill(0);
        _visitGenA = 1;
      }
    }
    return { stamp: _visitStampA, gen: _visitGenA };
  }
  if (_visitStampB.length < total) {
    _visitStampB = new Uint16Array(total);
    _visitGenB = 1;
  } else {
    _visitGenB = (_visitGenB + 1) & 0xffff;
    if (_visitGenB === 0) {
      _visitStampB.fill(0);
      _visitGenB = 1;
    }
  }
  return { stamp: _visitStampB, gen: _visitGenB };
}

function visitIsMarked(scratch, idx) {
  return scratch.stamp[idx] === scratch.gen;
}

function visitMark(scratch, idx) {
  scratch.stamp[idx] = scratch.gen;
}

/**
 * Flood one connected water pool starting at `startIdx`, writing self-levelled
 * elevations into `waterLevelMap`. Returns the pool AABB or null if too small.
 * `visit` is a generation-stamp scratch from acquireVisitScratch().
 */
function floodFillWaterPool(sceneryData, heightFloat, waterLevelMap, visit, w, h, startIdx) {
  const queue = [startIdx];
  visitMark(visit, startIdx);
  let head = 0;
  let minEdgeH = Infinity;
  let minInteriorH = Infinity;
  let x0 = startIdx % w;
  let y0 = (startIdx - x0) / w;
  let x1 = x0;
  let y1 = y0;

  while (head < queue.length) {
    const cur = queue[head++];
    const cx = cur % w;
    const cy = (cur - cx) / w;
    if (cx < x0) x0 = cx;
    if (cx > x1) x1 = cx;
    if (cy < y0) y0 = cy;
    if (cy > y1) y1 = cy;

    const curH = heightFloat[cur] || 0;
    if (curH < minInteriorH) minInteriorH = curH;
    let isEdge = false;

    if (cx > 0) {
      const n = cur - 1;
      if (isWaterSceneryPixel(sceneryData, n * 4)) {
        if (!visitIsMarked(visit, n)) { visitMark(visit, n); queue.push(n); }
      } else {
        isEdge = true;
        const nh = heightFloat[n] || 0;
        if (nh < minEdgeH) minEdgeH = nh;
      }
    } else {
      isEdge = true;
    }
    if (cx + 1 < w) {
      const n = cur + 1;
      if (isWaterSceneryPixel(sceneryData, n * 4)) {
        if (!visitIsMarked(visit, n)) { visitMark(visit, n); queue.push(n); }
      } else {
        isEdge = true;
        const nh = heightFloat[n] || 0;
        if (nh < minEdgeH) minEdgeH = nh;
      }
    } else {
      isEdge = true;
    }
    if (cy > 0) {
      const n = cur - w;
      if (isWaterSceneryPixel(sceneryData, n * 4)) {
        if (!visitIsMarked(visit, n)) { visitMark(visit, n); queue.push(n); }
      } else {
        isEdge = true;
        const nh = heightFloat[n] || 0;
        if (nh < minEdgeH) minEdgeH = nh;
      }
    } else {
      isEdge = true;
    }
    if (cy + 1 < h) {
      const n = cur + w;
      if (isWaterSceneryPixel(sceneryData, n * 4)) {
        if (!visitIsMarked(visit, n)) { visitMark(visit, n); queue.push(n); }
      } else {
        isEdge = true;
        const nh = heightFloat[n] || 0;
        if (nh < minEdgeH) minEdgeH = nh;
      }
    } else {
      isEdge = true;
    }

    if (isEdge && curH < minEdgeH) minEdgeH = curH;
  }

  if (queue.length < 4) {
    for (let i = 0; i < queue.length; i++) waterLevelMap[queue[i]] = -1;
    return null;
  }

  const waterLevel = Number.isFinite(minEdgeH) ? minEdgeH : minInteriorH;
  for (let i = 0; i < queue.length; i++) {
    waterLevelMap[queue[i]] = waterLevel;
  }
  return { x0, y0, x1, y1 };
}

/**
 * Compute self-levelling water elevation per pixel from sceneryImageData + heightFloat,
 * matching Track._extractScenery in public/src/track.js.
 * Returns Float32Array(w * h) where -1 means no water pool, or >= 0 is waterLevel.
 */
export function computeWaterLevelMap(sceneryData, heightFloat, w, h, outMap = null) {
  const total = w * h;
  const waterLevelMap = outMap && outMap.length === total ? outMap : new Float32Array(total);
  waterLevelMap.fill(-1);
  if (!sceneryData || !heightFloat) return waterLevelMap;

  const visit = acquireVisitScratch('a', total);
  for (let py = 0; py < h; py++) {
    const rowOff = py * w;
    for (let px = 0; px < w; px++) {
      const startIdx = rowOff + px;
      if (visitIsMarked(visit, startIdx)) continue;
      if (!isWaterSceneryPixel(sceneryData, startIdx * 4)) continue;
      floodFillWaterPool(sceneryData, heightFloat, waterLevelMap, visit, w, h, startIdx);
    }
  }
  return waterLevelMap;
}

/**
 * Incrementally refresh water levels for pools that touch `rect`.
 * Clears stale pool pixels that intersect the edit, then re-floods current scenery water.
 * Returns the union AABB that needs overlay redraw (at least `rect`).
 */
export function updateWaterLevelMapInRect(waterLevelMap, sceneryData, heightFloat, w, h, rect) {
  if (!waterLevelMap || !sceneryData || !heightFloat || !rect) {
    return rect ? { ...rect } : null;
  }

  const seed = expandRect(rect, 1, w, h);
  const total = w * h;
  const visitClear = acquireVisitScratch('a', total);
  let affected = { x0: rect.x0, y0: rect.y0, x1: rect.x1, y1: rect.y1 };

  // Clear any old/new pool that intersects the edit region (follows stale levels OR current water).
  for (let y = seed.y0; y <= seed.y1; y++) {
    const rowOff = y * w;
    for (let x = seed.x0; x <= seed.x1; x++) {
      const startIdx = rowOff + x;
      if (visitIsMarked(visitClear, startIdx)) continue;
      const isWater = isWaterSceneryPixel(sceneryData, startIdx * 4);
      if (!isWater && waterLevelMap[startIdx] < 0) continue;

      const queue = [startIdx];
      visitMark(visitClear, startIdx);
      let head = 0;
      let bx0 = x;
      let by0 = y;
      let bx1 = x;
      let by1 = y;
      while (head < queue.length) {
        const cur = queue[head++];
        const cx = cur % w;
        const cy = (cur - cx) / w;
        if (cx < bx0) bx0 = cx;
        if (cx > bx1) bx1 = cx;
        if (cy < by0) by0 = cy;
        if (cy > by1) by1 = cy;
        waterLevelMap[cur] = -1;

        // Walk 4-neighbors that are current water scenery or still hold a stale level.
        if (cx > 0) {
          const n = cur - 1;
          if (!visitIsMarked(visitClear, n) && (isWaterSceneryPixel(sceneryData, n * 4) || waterLevelMap[n] >= 0)) {
            visitMark(visitClear, n);
            queue.push(n);
          }
        }
        if (cx + 1 < w) {
          const n = cur + 1;
          if (!visitIsMarked(visitClear, n) && (isWaterSceneryPixel(sceneryData, n * 4) || waterLevelMap[n] >= 0)) {
            visitMark(visitClear, n);
            queue.push(n);
          }
        }
        if (cy > 0) {
          const n = cur - w;
          if (!visitIsMarked(visitClear, n) && (isWaterSceneryPixel(sceneryData, n * 4) || waterLevelMap[n] >= 0)) {
            visitMark(visitClear, n);
            queue.push(n);
          }
        }
        if (cy + 1 < h) {
          const n = cur + w;
          if (!visitIsMarked(visitClear, n) && (isWaterSceneryPixel(sceneryData, n * 4) || waterLevelMap[n] >= 0)) {
            visitMark(visitClear, n);
            queue.push(n);
          }
        }
      }
      affected = unionRects(affected, { x0: bx0, y0: by0, x1: bx1, y1: by1 });
    }
  }

  // Recompute pools from current scenery water inside the cleared/affected area.
  const visit = acquireVisitScratch('b', total);
  const rebuild = expandRect(affected, 0, w, h);
  for (let y = rebuild.y0; y <= rebuild.y1; y++) {
    const rowOff = y * w;
    for (let x = rebuild.x0; x <= rebuild.x1; x++) {
      const startIdx = rowOff + x;
      if (visitIsMarked(visit, startIdx)) continue;
      if (!isWaterSceneryPixel(sceneryData, startIdx * 4)) continue;
      const poolRect = floodFillWaterPool(
        sceneryData, heightFloat, waterLevelMap, visit, w, h, startIdx,
      );
      if (poolRect) affected = unionRects(affected, poolRect);
    }
  }

  return affected;
}

function putWaterPixel(dst, idx4, depth) {
  const dNorm = clamp(depth / 10, 0, 1);
  dst[idx4] = Math.round(52 - dNorm * 34);
  dst[idx4 + 1] = Math.round(168 - dNorm * 90);
  dst[idx4 + 2] = Math.round(235 - dNorm * 55);
  dst[idx4 + 3] = Math.round(185 + dNorm * 55);
}

function hasFloodPixels(mudData) {
  for (let i = 0; i < mudData.length; i += 4) if (isFloodPixel(mudData, i)) return true;
  return false;
}

let _mudViewCanvas = null;

/** Mud layer with each flood pixel replaced by `floodPixel(dst, idx4)` (left clear by default). */
function buildMudView(state, floodPixel = null) {
  const src = state.mudImageData.data;
  const out = new ImageData(new Uint8ClampedArray(src), state.width, state.height);
  const dst = out.data;
  for (let i = 0; i < src.length; i += 4) {
    if (!isFloodPixel(src, i)) continue;
    dst[i] = 0;
    dst[i + 1] = 0;
    dst[i + 2] = 0;
    dst[i + 3] = 0;
    if (floodPixel) floodPixel(dst, i);
  }
  return out;
}

/** Draw the mud layer's mud only, for ground colour maps. */
export function drawMudWithoutFlood(ctx, state) {
  if (!hasFloodPixels(state.mudImageData.data)) {
    ctx.drawImage(state.mudCanvas, 0, 0);
    return;
  }
  if (!_mudViewCanvas) _mudViewCanvas = document.createElement('canvas');
  _mudViewCanvas.width = state.width;
  _mudViewCanvas.height = state.height;
  _mudViewCanvas.getContext('2d').putImageData(buildMudView(state), 0, 0);
  ctx.drawImage(_mudViewCanvas, 0, 0);
}

/**
 * Mud layer as a storm shows it: flood paint clipped to the area really under water.
 * Returns null when no flood water is painted (the mud canvas is already right).
 */
export function renderActualFloodOverlay(state) {
  const { width: w, height: h, heightFloat } = state;
  const mud = state.mudImageData.data;
  if (!hasFloodPixels(mud)) return null;
  const pools = computeWaterLevelMap(state.sceneryImageData.data, heightFloat, w, h);
  const levels = buildFloodLevelMap(mud, w, h, (idx) => heightFloat[idx], pools);
  return buildMudView(state, (dst, idx4) => {
    if (!levels) return;
    const depth = levels[idx4 / 4] - heightFloat[idx4 / 4];
    if (depth > 0.05) putWaterPixel(dst, idx4, depth);
  });
}

function paintActualSceneryPixels(src, dst, heightFloat, waterLevelMap, w, rect) {
  const x0 = rect.x0 | 0;
  const y0 = rect.y0 | 0;
  const x1 = rect.x1 | 0;
  const y1 = rect.y1 | 0;
  for (let y = y0; y <= y1; y++) {
    const rowOff = y * w;
    for (let x = x0; x <= x1; x++) {
      const i = rowOff + x;
      const idx4 = i * 4;
      dst[idx4] = 0;
      dst[idx4 + 1] = 0;
      dst[idx4 + 2] = 0;
      dst[idx4 + 3] = 0;
      if (src[idx4 + 3] <= 128) continue;

      if (isWaterSceneryPixel(src, idx4)) {
        const wl = waterLevelMap[i];
        const depth = wl - (heightFloat[i] || 0);
        if (wl >= 0 && depth > 0.05) putWaterPixel(dst, idx4, depth);
      } else {
        dst[idx4] = src[idx4];
        dst[idx4 + 1] = src[idx4 + 1];
        dst[idx4 + 2] = src[idx4 + 2];
        dst[idx4 + 3] = src[idx4 + 3];
      }
    }
  }
}

/**
 * Render scenery overlay where water pixels are clipped strictly to the actual submerged
 * area (`waterLevel > heightFloat`), while boulders/trees/tufts remain visible.
 * When `rects` is provided, only those regions (plus any expanded water pools) are updated.
 */
export function renderActualSceneryOverlay(state, targetImageData, rects = null) {
  const { width: w, height: h, heightFloat } = state;
  const src = state.sceneryImageData.data;
  const dst = targetImageData.data;

  if (!state.waterLevelMap || state.waterLevelMap.length !== w * h) {
    state.waterLevelMap = new Float32Array(w * h);
    state.waterLevelMap.fill(-1);
  }

  const fullMap = !rects || rects.length === 0 || (
    rects.length === 1
    && rects[0].x0 <= 0 && rects[0].y0 <= 0
    && rects[0].x1 >= w - 1 && rects[0].y1 >= h - 1
  );

  if (fullMap) {
    computeWaterLevelMap(src, heightFloat, w, h, state.waterLevelMap);
    paintActualSceneryPixels(src, dst, heightFloat, state.waterLevelMap, w, {
      x0: 0, y0: 0, x1: w - 1, y1: h - 1,
    });
    return [{ x0: 0, y0: 0, x1: w - 1, y1: h - 1 }];
  }

  const flushed = [];
  for (let i = 0; i < rects.length; i++) {
    const affected = updateWaterLevelMapInRect(
      state.waterLevelMap, src, heightFloat, w, h, rects[i],
    );
    if (!affected) continue;
    paintActualSceneryPixels(src, dst, heightFloat, state.waterLevelMap, w, affected);
    flushed.push(affected);
  }
  return flushed;
}

/**
 * Procedurally scatter boulders, trees, and grass tufts across OUT_OF_BOUNDS pixels
 * without overlapping walls, track interior, water pools, or existing scenery.
 */
export function scatterOobScenery(state) {
  const { width: w, height: h } = state;
  const surfData = state.surfaceImageData.data;
  const scData = state.sceneryImageData.data;

  const isOobPx = (x, y) => {
    const ix = Math.round(x);
    const iy = Math.round(y);
    if (ix < 6 || iy < 6 || ix >= w - 6 || iy >= h - 6) return false;
    const idx = (iy * w + ix) * 4;
    return classifySurfaceRGB(surfData[idx], surfData[idx + 1], surfData[idx + 2]) === SURFACE_TYPES.OUT_OF_BOUNDS;
  };

  const hasSceneryNearby = (cx, cy, clearR) => {
    const r = Math.ceil(clearR);
    const x0 = Math.max(0, Math.floor(cx - r));
    const y0 = Math.max(0, Math.floor(cy - r));
    const x1 = Math.min(w - 1, Math.ceil(cx + r));
    const y1 = Math.min(h - 1, Math.ceil(cy + r));
    const r2 = clearR * clearR;
    for (let y = y0; y <= y1; y++) {
      const dy = y - cy;
      const row = y * w;
      for (let x = x0; x <= x1; x++) {
        const dx = x - cx;
        if (dx * dx + dy * dy > r2) continue;
        if (scData[(row + x) * 4 + 3] > 128) return true;
      }
    }
    return false;
  };

  const stampCircle = (cx, cy, radius, rgb) => {
    const x0 = Math.max(0, Math.floor(cx - radius));
    const y0 = Math.max(0, Math.floor(cy - radius));
    const x1 = Math.min(w - 1, Math.ceil(cx + radius));
    const y1 = Math.min(h - 1, Math.ceil(cy + radius));
    const r2 = radius * radius;
    for (let y = y0; y <= y1; y++) {
      const dy = y - cy;
      const row = y * w;
      for (let x = x0; x <= x1; x++) {
        const dx = x - cx;
        if (dx * dx + dy * dy > r2) continue;
        const idx = (row + x) * 4;
        scData[idx] = rgb[0];
        scData[idx + 1] = rgb[1];
        scData[idx + 2] = rgb[2];
        scData[idx + 3] = 255;
      }
    }
  };

  const cell = Math.round(34 * Math.pow(w / 1024, 0.25));
  let placedCount = 0;
  let minX = w - 1;
  let minY = h - 1;
  let maxX = 0;
  let maxY = 0;

  for (let gy = 14; gy < h - 14; gy += cell) {
    for (let gx = 14; gx < w - 14; gx += cell) {
      if (Math.random() > 0.62) continue;
      const cx = gx + (0.15 + Math.random() * 0.70) * cell;
      const cy = gy + (0.15 + Math.random() * 0.70) * cell;
      if (!isOobPx(cx, cy)) continue;

      const roll = Math.random();
      let type;
      let radius;
      if (roll < 0.44) {
        type = SCENERY_TYPES.TREE;
        radius = 3.2 + Math.random() * 2.0;
      } else if (roll < 0.76) {
        type = SCENERY_TYPES.GRASS_TUFT;
        radius = 2.4 + Math.random() * 1.6;
      } else {
        type = SCENERY_TYPES.STATIC_BOULDER;
        radius = 2.8 + Math.random() * 2.0;
      }

      // Ensure full footprint + 4px margin stays inside OUT_OF_BOUNDS
      const checkR = radius + 4;
      if (
        !isOobPx(cx + checkR, cy) || !isOobPx(cx - checkR, cy) ||
        !isOobPx(cx, cy + checkR) || !isOobPx(cx, cy - checkR)
      ) {
        continue;
      }
      if (hasSceneryNearby(cx, cy, radius + 5)) continue;

      const rgb = SCENERY_COLORS[type];
      stampCircle(cx, cy, radius, rgb);
      placedCount++;
      minX = Math.min(minX, Math.max(0, Math.floor(cx - radius)));
      minY = Math.min(minY, Math.max(0, Math.floor(cy - radius)));
      maxX = Math.max(maxX, Math.min(w - 1, Math.ceil(cx + radius)));
      maxY = Math.max(maxY, Math.min(h - 1, Math.ceil(cy + radius)));
    }
  }

  return {
    placedCount,
    rect: placedCount > 0 ? { x0: minX, y0: minY, x1: maxX, y1: maxY } : null,
  };
}

/**
 * Render the final composited top-down preview map (`*-preview.png`) for in-game
 * map previews/minimaps and balance-sim 2D MapView.
 * Composites: visual map + subtle heightmap hillshading + actual submerged water
 * (self-levelled via waterLevelMap) + top-down shaded scenery (trees, boulders, tufts) +
 * pit strip markers, structures and props (await preloadPreviewImages first, or their textures may be missing).
 */
export function renderFinalPreviewCanvas(state) {
  const { width: w, height: h, heightFloat } = state;
  const mapData = state.mapImageData.data;
  const scData = state.sceneryImageData ? state.sceneryImageData.data : null;

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  const outImg = ctx.createImageData(w, h);
  const dst = outImg.data;

  const waterLevelMap = scData ? computeWaterLevelMap(scData, heightFloat, w, h) : null;

  // 1. Base visual map + subtle NW directional hillshading + actual submerged water
  for (let y = 0; y < h; y++) {
    const row = y * w;
    const yUp = y > 0 ? y - 1 : 0;
    const yDn = y + 1 < h ? y + 1 : h - 1;
    for (let x = 0; x < w; x++) {
      const idx = row + x;
      const idx4 = idx * 4;
      let r = mapData[idx4];
      let g = mapData[idx4 + 1];
      let b = mapData[idx4 + 2];

      // Subtle directional relief shading from heightFloat
      if (heightFloat) {
        const xL = x > 0 ? x - 1 : 0;
        const xR = x + 1 < w ? x + 1 : w - 1;
        const dHx = heightFloat[row + xR] - heightFloat[row + xL];
        const dHy = heightFloat[yDn * w + x] - heightFloat[yUp * w + x];
        const shade = clamp(1.0 - (dHx * 0.7 + dHy * 0.7) * 0.045, 0.78, 1.18);
        r = clamp(Math.round(r * shade), 0, 255);
        g = clamp(Math.round(g * shade), 0, 255);
        b = clamp(Math.round(b * shade), 0, 255);
      }

      // Composite actual submerged water where waterLevel > terrain height
      if (waterLevelMap) {
        const wl = waterLevelMap[idx];
        const depth = wl - (heightFloat ? heightFloat[idx] : 0);
        if (wl >= 0 && depth > 0.05) {
          const dNorm = clamp(depth / 10, 0, 1);
          const alpha = clamp(0.68 + dNorm * 0.28, 0.68, 0.96);
          const ripple = (hash2(x >> 1, y >> 1) - 0.5) * 14;
          let wr = 48 - dNorm * 32 + ripple;
          let wg = 158 - dNorm * 82 + ripple;
          let wb = 228 - dNorm * 48 + ripple * 0.6;
          if (depth < 0.75) {
            // Subtle pale shoreline rim
            const rim = (1 - depth / 0.75) * 0.45;
            wr += (210 - wr) * rim;
            wg += (235 - wg) * rim;
            wb += (245 - wb) * rim;
          }
          r = clamp(Math.round(r + (wr - r) * alpha), 0, 255);
          g = clamp(Math.round(g + (wg - g) * alpha), 0, 255);
          b = clamp(Math.round(b + (wb - b) * alpha), 0, 255);
        }
      }

      dst[idx4] = r;
      dst[idx4 + 1] = g;
      dst[idx4 + 2] = b;
      dst[idx4 + 3] = 255;
    }
  }

  ctx.putImageData(outImg, 0, 0);

  // 2. Render discrete scenery components (trees, boulders, grass tufts) with top-down shading
  if (scData) {
    const total = w * h;
    const visited = new Uint8Array(total);
    const classifySc = (idx4) => {
      if (scData[idx4 + 3] <= 128) return 0;
      const r = scData[idx4];
      const g = scData[idx4 + 1];
      const b = scData[idx4 + 2];
      if (b > 180 && r < 100 && g > 80) return 0; // water handled above
      if (r > 190 && g > 80 && g < 200 && b < 80) return 1; // boulder
      if (r < 80 && g > 110 && b < 90) return 2; // tree
      if (r > 130 && g > 200 && b < 110) return 3; // grass tuft
      return 0;
    };

    for (let py = 0; py < h; py++) {
      const row = py * w;
      for (let px = 0; px < w; px++) {
        const startIdx = row + px;
        if (visited[startIdx]) continue;
        const code = classifySc(startIdx * 4);
        if (!code) continue;

        const queue = [startIdx];
        visited[startIdx] = 1;
        let head = 0;
        let sumX = 0;
        let sumY = 0;
        while (head < queue.length) {
          const cur = queue[head++];
          const cx = cur % w;
          const cy = (cur - cx) / w;
          sumX += cx;
          sumY += cy;
          if (cx > 0 && !visited[cur - 1] && classifySc((cur - 1) * 4) === code) { visited[cur - 1] = 1; queue.push(cur - 1); }
          if (cx + 1 < w && !visited[cur + 1] && classifySc((cur + 1) * 4) === code) { visited[cur + 1] = 1; queue.push(cur + 1); }
          if (cy > 0 && !visited[cur - w] && classifySc((cur - w) * 4) === code) { visited[cur - w] = 1; queue.push(cur - w); }
          if (cy + 1 < h && !visited[cur + w] && classifySc((cur + w) * 4) === code) { visited[cur + w] = 1; queue.push(cur + w); }
        }
        const count = queue.length;
        if (count < 4) continue;
        const wx = sumX / count;
        const wy = sumY / count;
        const rad = Math.max(2, Math.sqrt(count / Math.PI));

        if (code === 2) {
          // Tree: soft drop shadow + layered green canopy
          ctx.fillStyle = 'rgba(10, 20, 12, 0.42)';
          ctx.beginPath();
          ctx.arc(wx + 2, wy + 2.5, rad * 1.15, 0, Math.PI * 2);
          ctx.fill();

          ctx.fillStyle = '#1f6e2a';
          ctx.beginPath();
          ctx.arc(wx, wy, rad * 1.1, 0, Math.PI * 2);
          ctx.fill();

          ctx.fillStyle = '#389e42';
          ctx.beginPath();
          ctx.arc(wx - rad * 0.25, wy - rad * 0.25, rad * 0.65, 0, Math.PI * 2);
          ctx.fill();
        } else if (code === 1) {
          // Boulder: shadow + warm stone body + highlight
          ctx.fillStyle = 'rgba(12, 10, 8, 0.42)';
          ctx.beginPath();
          ctx.arc(wx + 1.5, wy + 2, rad * 1.05, 0, Math.PI * 2);
          ctx.fill();

          ctx.fillStyle = '#7e766c';
          ctx.beginPath();
          ctx.arc(wx, wy, rad, 0, Math.PI * 2);
          ctx.fill();

          ctx.fillStyle = '#a89f93';
          ctx.beginPath();
          ctx.arc(wx - rad * 0.25, wy - rad * 0.25, rad * 0.55, 0, Math.PI * 2);
          ctx.fill();
        } else if (code === 3) {
          // Grass tuft: subtle bright green cluster
          ctx.fillStyle = 'rgba(126, 188, 56, 0.78)';
          ctx.beginPath();
          ctx.arc(wx, wy, rad * 0.9, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  }

  // 3. Pit strips as bold markers, then structures and props
  drawPreviewPitStrips(ctx, state.surfaceImageData);
  drawPreviewStructuresAndProps(ctx, state.mapDef);

  return canvas;
}

/**
 * Sync Float32Array height buffer (in 0..maxHeight world units) to the height ImageData
 * for a given dirty rect. rg16 maps write the high byte in red and the low byte in green.
 */
export function syncHeightFloatToImageData(state, x0, y0, x1, y1) {
  const { width: w, height: h, heightFloat, heightImageData } = state;
  const maxH = state.mapDef.maxHeight || 44;
  const encoding = heightEncodingOf(state.mapDef);
  const data = heightImageData.data;

  const cx0 = Math.max(0, x0 | 0);
  const cy0 = Math.max(0, y0 | 0);
  const cx1 = Math.min(w - 1, x1 | 0);
  const cy1 = Math.min(h - 1, y1 | 0);

  for (let y = cy0; y <= cy1; y++) {
    const row = y * w;
    for (let x = cx0; x <= cx1; x++) {
      const idx = row + x;
      const encoded = encodeHeightValues(heightFloat.subarray(idx, idx + 1), maxH, encoding);
      const o = idx * 4;
      data[o] = encoded[0];
      data[o + 1] = encoded[1];
      data[o + 2] = encoded[2];
      data[o + 3] = 255;
    }
  }
}

function isWallAtIndex(surfData, pixIdx) {
  const i = pixIdx << 2;
  return surfData[i] > 200 && surfData[i + 1] < 60 && surfData[i + 2] < 60;
}

function passesHeightWallMask(surfData, pixIdx, wallMask) {
  if (!wallMask || wallMask === 'all' || !surfData) return true;
  const wall = isWallAtIndex(surfData, pixIdx);
  if (wallMask === 'lock_walls') return !wall;
  if (wallMask === 'only_walls') return wall;
  return true;
}

const WALL_GROUND_ITERS = 80;
const WALL_GROUND_RELAX = 1.6;
/** A WALL pixel this far off the ground around it is a standing wall, not terrain. */
const WALL_GROUND_TOL = 0.5;
const wallGroundCache = new WeakMap();

/**
 * Bare ground of a height snapshot: the terrain, with standing walls taken away. Under each patch
 * of WALL pixels the ground is filled in smoothly from the terrain around the patch, so new walls
 * are measured from the ground and never stack on an old wall or on a neighbouring spline's.
 * Cached per snapshot (`src` must not be written afterwards). Returns `src` when there are no walls.
 */
function groundUnderWalls(src, surfData, w, h) {
  if (!surfData) return src;
  const cached = wallGroundCache.get(src);
  if (cached) return cached;
  const total = w * h;
  const todo = new Uint8Array(total);
  let count = 0;
  for (let i = 0; i < total; i++) {
    if (isWallAtIndex(surfData, i)) {
      todo[i] = 1;
      count++;
    }
  }
  if (!count || count === total) {
    wallGroundCache.set(src, src);
    return src;
  }

  // Start from the nearest terrain, working inwards from the edge of each patch.
  const fill = Float32Array.from(src);
  const order = new Int32Array(count);
  let tail = 0;
  const forNeighbours = (i, fn) => {
    const x = i % w;
    if (x > 0) fn(i - 1);
    if (x < w - 1) fn(i + 1);
    if (i >= w) fn(i - w);
    if (i < total - w) fn(i + w);
  };
  for (let i = 0; i < total; i++) {
    if (todo[i] !== 1) continue;
    let sum = 0;
    let n = 0;
    forNeighbours(i, (k) => {
      if (todo[k]) return;
      sum += src[k];
      n++;
    });
    if (!n) continue;
    fill[i] = sum / n;
    order[tail++] = i;
  }
  for (let q = 0; q < tail; q++) todo[order[q]] = 2;
  for (let head = 0; head < tail; head++) {
    const i = order[head];
    forNeighbours(i, (k) => {
      if (todo[k] !== 1) return;
      todo[k] = 2;
      fill[k] = fill[i];
      order[tail++] = k;
    });
  }

  // Then relax, so the ground runs evenly from one side of the wall to the other.
  for (let iter = 0; iter < WALL_GROUND_ITERS; iter++) {
    let maxDelta = 0;
    for (let q = 0; q < tail; q++) {
      const i = order[iter & 1 ? tail - 1 - q : q];
      const x = i % w;
      let sum = 0;
      let n = 0;
      if (x > 0) { sum += fill[i - 1]; n++; }
      if (x < w - 1) { sum += fill[i + 1]; n++; }
      if (i >= w) { sum += fill[i - w]; n++; }
      if (i < total - w) { sum += fill[i + w]; n++; }
      const delta = (sum / n - fill[i]) * WALL_GROUND_RELAX;
      fill[i] += delta;
      if (Math.abs(delta) > maxDelta) maxDelta = Math.abs(delta);
    }
    if (maxDelta < 0.002) break;
  }

  // WALL paint with no wall standing on it is already terrain: keep it exactly.
  for (let q = 0; q < tail; q++) {
    const i = order[q];
    if (Math.abs(src[i] - fill[i]) <= WALL_GROUND_TOL) fill[i] = src[i];
  }
  wallGroundCache.set(src, fill);
  return fill;
}

/**
 * Sculpt heightmap with raise, lower, flatten, plateau, noise, or blend/smooth brush.
 */
export function paintHeightDab(state, cx, cy, opts) {
  const { width: w, height: h, heightFloat } = state;
  const surfData = state.surfaceImageData ? state.surfaceImageData.data : null;
  const maxH = state.mapDef.maxHeight || 44;
  const radius = Math.max(2, opts.radius || 28);
  const strength = clamp(opts.strength ?? 0.35, 0.02, 2.0);
  const mode = opts.mode || 'raise'; // 'raise' | 'lower' | 'flatten' | 'plateau' | 'noise' | 'smooth'
  const targetHeight = clamp(opts.targetHeight ?? 12, 0, maxH);
  const hardness = clamp(opts.hardness ?? 0.5, 0.0, 1.0);
  const noiseScale = Math.max(4, Number(opts.noiseScale) || 18);
  const noiseSeed = Number(opts.noiseSeed) || 0;
  const wallMask = opts.wallMask || 'all'; // 'all' | 'lock_walls' | 'only_walls'
  const bm = makeBrushShapeMetrics(radius, opts.shape, opts.angleDeg);

  const x0 = Math.max(0, Math.floor(cx - bm.extent));
  const y0 = Math.max(0, Math.floor(cy - bm.extent));
  const x1 = Math.min(w - 1, Math.ceil(cx + bm.extent));
  const y1 = Math.min(h - 1, Math.ceil(cy + bm.extent));
  if (x0 > x1 || y0 > y1) return null;

  if (mode === 'smooth') {
    // Snapshot patch (with extra margin for wide multi-ring kernel)
    const s1 = Math.max(2, Math.min(8, Math.round(radius * 0.14)));
    const s2 = Math.max(4, Math.min(18, Math.round(radius * 0.32)));
    const sx0 = Math.max(0, x0 - s2);
    const sy0 = Math.max(0, y0 - s2);
    const sx1 = Math.min(w - 1, x1 + s2);
    const sy1 = Math.min(h - 1, y1 + s2);
    const pw = sx1 - sx0 + 1;
    const ph = sy1 - sy0 + 1;
    const copy = new Float32Array(pw * ph);
    for (let y = sy0; y <= sy1; y++) {
      copy.set(heightFloat.subarray(y * w + sx0, y * w + sx1 + 1), (y - sy0) * pw);
    }

    const offsets = [
      [0, 0, 4],
      [-s1, 0, 3], [s1, 0, 3], [0, -s1, 3], [0, s1, 3],
      [-s1, -s1, 2], [s1, -s1, 2], [-s1, s1, 2], [s1, s1, 2],
      [-s2, 0, 2], [s2, 0, 2], [0, -s2, 2], [0, s2, 2],
      [-s2, -s2, 1], [s2, -s2, 1], [-s2, s2, 1], [s2, s2, 1],
    ];

    const blendRate = clamp(strength * 1.45, 0.25, 1.0);
    for (let y = y0; y <= y1; y++) {
      const dy = y - cy;
      const row = y * w;
      for (let x = x0; x <= x1; x++) {
        const dx = x - cx;
        const distNorm = brushDistNorm(dx, dy, radius, bm);
        if (distNorm > 1) continue;
        const pixIdx = row + x;
        if (!passesHeightWallMask(surfData, pixIdx, wallMask)) continue;

        const t = 1 - distNorm;
        const falloff = Math.pow(t * t * (3 - 2 * t), 0.55);

        let sum = 0;
        let wSum = 0;
        for (let k = 0; k < offsets.length; k++) {
          const ox = clamp(x + offsets[k][0], sx0, sx1);
          const oy = clamp(y + offsets[k][1], sy0, sy1);
          const nIdx = oy * w + ox;
          // Respect wall mask when sampling neighbors so wall heights don't bleed into locked areas
          if (wallMask !== 'all' && !passesHeightWallMask(surfData, nIdx, wallMask)) continue;
          const wt = offsets[k][2];
          sum += copy[(oy - sy0) * pw + (ox - sx0)] * wt;
          wSum += wt;
        }
        if (wSum <= 0) continue;
        const avg = sum / wSum;
        const cur = heightFloat[pixIdx];
        heightFloat[pixIdx] = clamp(cur + (avg - cur) * blendRate * falloff, 0, maxH);
      }
    }
  } else if (mode === 'plateau') {
    const rate = clamp(strength, 0.05, 1.0);
    for (let y = y0; y <= y1; y++) {
      const dy = y - cy;
      const row = y * w;
      for (let x = x0; x <= x1; x++) {
        const dx = x - cx;
        const distNorm = brushDistNorm(dx, dy, radius, bm);
        if (distNorm > 1) continue;
        const pixIdx = row + x;
        if (!passesHeightWallMask(surfData, pixIdx, wallMask)) continue;

        let falloff;
        if (hardness >= 0.99) {
          falloff = 1.0;
        } else if (hardness <= 0.01) {
          falloff = 1 - distNorm;
        } else if (distNorm <= hardness) {
          falloff = 1.0;
        } else {
          const u = (1 - distNorm) / (1 - hardness);
          falloff = u * u * (3 - 2 * u);
        }
        const cur = heightFloat[pixIdx];
        heightFloat[pixIdx] = clamp(cur + (targetHeight - cur) * rate * falloff, 0, maxH);
      }
    }
  } else if (mode === 'noise') {
    const amp = strength * (maxH * 0.04);
    for (let y = y0; y <= y1; y++) {
      const dy = y - cy;
      const row = y * w;
      for (let x = x0; x <= x1; x++) {
        const dx = x - cx;
        const distNorm = brushDistNorm(dx, dy, radius, bm);
        if (distNorm > 1) continue;
        const pixIdx = row + x;
        if (!passesHeightWallMask(surfData, pixIdx, wallMask)) continue;

        const t = 1 - distNorm;
        const falloff = t * t * (3 - 2 * t);
        const n = fbmNoise2D(x, y, noiseScale, noiseSeed);
        heightFloat[pixIdx] = clamp(heightFloat[pixIdx] + n * amp * falloff, 0, maxH);
      }
    }
  } else {
    const deltaScale = (mode === 'lower' ? -1 : 1) * strength * (maxH * 0.032);
    // Raise/Lower only: fraction of the radius that gets the full delta (0 = cone, higher = flat top).
    const peakWidth = mode === 'flatten' ? 0 : clamp(Number(opts.peakWidth) || 0, 0, 0.95);
    for (let y = y0; y <= y1; y++) {
      const dy = y - cy;
      const row = y * w;
      for (let x = x0; x <= x1; x++) {
        const dx = x - cx;
        const distNorm = brushDistNorm(dx, dy, radius, bm);
        if (distNorm > 1) continue;
        const pixIdx = row + x;
        if (!passesHeightWallMask(surfData, pixIdx, wallMask)) continue;

        const t = distNorm <= peakWidth ? 1 : (1 - distNorm) / (1 - peakWidth);
        const falloff = t * t * (3 - 2 * t);
        const cur = heightFloat[pixIdx];
        if (mode === 'flatten') {
          heightFloat[pixIdx] = clamp(cur + (targetHeight - cur) * clamp(strength * 0.6, 0.05, 1) * falloff, 0, maxH);
        } else {
          heightFloat[pixIdx] = clamp(cur + deltaScale * falloff, 0, maxH);
        }
      }
    }
  }

  syncHeightFloatToImageData(state, x0, y0, x1, y1);
  return { x0, y0, x1, y1 };
}

/**
 * Apply a linear height gradient from (ax, ay) to (bx, by).
 * Supports a finite strip width (`width > 0`) or full-canvas (`width <= 0`).
 */
export function applyLinearHeightGradient(state, ax, ay, bx, by, opts) {
  const { width: w, height: h, heightFloat } = state;
  const surfData = state.surfaceImageData ? state.surfaceImageData.data : null;
  const maxH = state.mapDef.maxHeight || 44;
  const dx = bx - ax;
  const dy = by - ay;
  const len = Math.hypot(dx, dy);
  if (len < 1) return null;

  const ux = dx / len;
  const uy = dy / len;
  const nx = -uy;
  const ny = ux;

  const startH = clamp(opts.startHeight ?? 10, 0, maxH);
  const endH = clamp(opts.endHeight ?? 24, 0, maxH);
  const stripHalfW = Number(opts.stripWidth || 0) * 0.5;
  const fullCanvas = stripHalfW <= 0;
  const blendMode = opts.blendMode || 'set'; // 'set' | 'add'
  const wallMask = opts.wallMask || 'all';

  let x0 = 0;
  let y0 = 0;
  let x1 = w - 1;
  let y1 = h - 1;
  if (!fullCanvas) {
    const pad = Math.ceil(stripHalfW + 4);
    x0 = Math.max(0, Math.floor(Math.min(ax, bx) - pad));
    y0 = Math.max(0, Math.floor(Math.min(ay, by) - pad));
    x1 = Math.min(w - 1, Math.ceil(Math.max(ax, bx) + pad));
    y1 = Math.min(h - 1, Math.ceil(Math.max(ay, by) + pad));
  }

  for (let y = y0; y <= y1; y++) {
    const row = y * w;
    for (let x = x0; x <= x1; x++) {
      const pixIdx = row + x;
      if (!passesHeightWallMask(surfData, pixIdx, wallMask)) continue;

      const rx = x - ax;
      const ry = y - ay;
      const along = rx * ux + ry * uy;
      const u = clamp(along / len, 0, 1);

      let mask = 1;
      if (!fullCanvas) {
        if (along < -stripHalfW * 0.25 || along > len + stripHalfW * 0.25) continue;
        const perp = Math.abs(rx * nx + ry * ny);
        if (perp > stripHalfW) continue;
        const edge = 1 - perp / stripHalfW;
        mask = edge < 0.25 ? (edge / 0.25) : 1;
        mask = mask * mask * (3 - 2 * mask);
      }

      const gradVal = startH + (endH - startH) * u;
      const cur = heightFloat[pixIdx];
      const next = blendMode === 'add'
        ? cur + (gradVal - startH) * mask
        : cur + (gradVal - cur) * mask;
      heightFloat[pixIdx] = clamp(next, 0, maxH);
    }
  }

  syncHeightFloatToImageData(state, x0, y0, x1, y1);
  return { x0, y0, x1, y1 };
}

/**
 * Apply a radial height gradient centered at (cx, cy) out to `radius`.
 */
export function applyRadialHeightGradient(state, cx, cy, radius, opts) {
  const { width: w, height: h, heightFloat } = state;
  const surfData = state.surfaceImageData ? state.surfaceImageData.data : null;
  const maxH = state.mapDef.maxHeight || 44;
  if (radius < 1) return null;

  const centerH = clamp(opts.centerHeight ?? 26, 0, maxH);
  const edgeH = clamp(opts.edgeHeight ?? 10, 0, maxH);
  const blendMode = opts.blendMode || 'set'; // 'set' | 'add'
  const wallMask = opts.wallMask || 'all';

  const rCeil = Math.ceil(radius);
  const x0 = Math.max(0, Math.floor(cx - rCeil));
  const y0 = Math.max(0, Math.floor(cy - rCeil));
  const x1 = Math.min(w - 1, Math.ceil(cx + rCeil));
  const y1 = Math.min(h - 1, Math.ceil(cy + rCeil));
  if (x0 > x1 || y0 > y1) return null;

  const r2 = radius * radius;
  for (let y = y0; y <= y1; y++) {
    const dy = y - cy;
    const dy2 = dy * dy;
    const row = y * w;
    for (let x = x0; x <= x1; x++) {
      const dx = x - cx;
      const d2 = dx * dx + dy2;
      if (d2 > r2) continue;
      const pixIdx = row + x;
      if (!passesHeightWallMask(surfData, pixIdx, wallMask)) continue;

      const t = 1 - Math.sqrt(d2) / radius;
      const smooth = t * t * (3 - 2 * t);
      const cur = heightFloat[pixIdx];
      if (blendMode === 'add') {
        const delta = (centerH - edgeH) * smooth;
        heightFloat[pixIdx] = clamp(cur + delta, 0, maxH);
      } else {
        const target = edgeH + (centerH - edgeH) * smooth;
        heightFloat[pixIdx] = clamp(cur + (target - cur) * smooth, 0, maxH);
      }
    }
  }

  syncHeightFloatToImageData(state, x0, y0, x1, y1);
  return { x0, y0, x1, y1 };
}

/**
 * Build a false-color heatmap + optional contour lines canvas for heightmap visualization.
 * When `rects` is provided, only those pixel regions are recalculated.
 */
export function renderHeightHeatmap(state, targetImageData, showContours = true, rects = null) {
  const { width: w, height: h, heightFloat } = state;
  const maxH = Math.max(1, state.mapDef.maxHeight || 44);
  const dst = targetImageData.data;
  const step = maxH / 14;

  const regions = (!rects || rects.length === 0)
    ? [{ x0: 0, y0: 0, x1: w - 1, y1: h - 1 }]
    : rects;

  for (let ri = 0; ri < regions.length; ri++) {
    const region = regions[ri];
    const x0 = Math.max(0, region.x0 | 0);
    const y0 = Math.max(0, region.y0 | 0);
    const x1 = Math.min(w - 1, region.x1 | 0);
    const y1 = Math.min(h - 1, region.y1 | 0);
    if (x0 > x1 || y0 > y1) continue;

    for (let y = y0; y <= y1; y++) {
      const row = y * w;
      for (let x = x0; x <= x1; x++) {
        const val = heightFloat[row + x];
        const norm = clamp(val / maxH, 0, 1);

        // Blue -> Cyan -> Green -> Yellow -> Red -> White elevation ramp
        let r;
        let g;
        let b;
        if (norm < 0.25) {
          const t = norm / 0.25;
          r = 16;
          g = Math.round(40 + t * 170);
          b = Math.round(130 + t * 110);
        } else if (norm < 0.5) {
          const t = (norm - 0.25) / 0.25;
          r = Math.round(16 + t * 44);
          g = Math.round(210 + t * 20);
          b = Math.round(240 - t * 180);
        } else if (norm < 0.75) {
          const t = (norm - 0.5) / 0.25;
          r = Math.round(60 + t * 190);
          g = Math.round(230 - t * 40);
          b = Math.round(60 - t * 35);
        } else {
          const t = (norm - 0.75) / 0.25;
          r = 250;
          g = Math.round(190 - t * 120 + t * 65);
          b = Math.round(25 + t * 215);
        }

        if (showContours && x + 1 < w && y + 1 < h) {
          const b0 = Math.floor(val / step);
          const bx = Math.floor(heightFloat[row + x + 1] / step);
          const by = Math.floor(heightFloat[row + w + x] / step);
          if (b0 !== bx || b0 !== by) {
            r = Math.round(r * 0.45);
            g = Math.round(g * 0.45);
            b = Math.round(b * 0.45);
          }
        }

        const idx = (row + x) * 4;
        dst[idx] = r;
        dst[idx + 1] = g;
        dst[idx + 2] = b;
        dst[idx + 3] = 255;
      }
    }
  }
}

/**
 * Sample both a surface code and a smoothly blended visual texture RGB
 * for a continuous terrainMix in [0, 1] (0 = 100% Pavement, 0.5 = Dirt Track, 1.0 = 100% Dirt).
 * - Surface codes: PAVEMENT (< 0.25), DIRT_TRACK (0.25..0.75), DIRT (> 0.75).
 * - Visual layer blends smoothly from PAVEMENT -> DIRT_TRACK (at 0.5) -> DIRT.
 */
export function sampleTerrainMixPixel(mix, x, y) {
  const m = clamp(Number(mix) || 0, 0, 1);

  let surfaceType;
  if (m < 0.25) surfaceType = SURFACE_TYPES.PAVEMENT;
  else if (m <= 0.75) surfaceType = SURFACE_TYPES.DIRT_TRACK;
  else surfaceType = SURFACE_TYPES.DIRT;

  // Smoothly blended visual texture: PAVEMENT (0.0) -> DIRT_TRACK (0.5) -> DIRT (1.0)
  let sA;
  let sB;
  let t;
  if (m <= 0.5) {
    sA = SURFACE_TYPES.PAVEMENT;
    sB = SURFACE_TYPES.DIRT_TRACK;
    t = m * 2;
  } else {
    sA = SURFACE_TYPES.DIRT_TRACK;
    sB = SURFACE_TYPES.DIRT;
    t = (m - 0.5) * 2;
  }

  const rgbA = sampleVisualTextureRGB(sA, x, y);
  const rgbB = sampleVisualTextureRGB(sB, x, y);
  const n2 = hash2(x >> 2, y >> 2);
  const blend = clamp(t + (n2 - 0.5) * 0.22, 0, 1);
  const visualRGB = [
    clamp(Math.round(rgbA[0] + (rgbB[0] - rgbA[0]) * blend), 0, 255),
    clamp(Math.round(rgbA[1] + (rgbB[1] - rgbA[1]) * blend), 0, 255),
    clamp(Math.round(rgbA[2] + (rgbB[2] - rgbA[2]) * blend), 0, 255),
  ];

  return { surfaceType, visualRGB };
}

/**
 * Sample shoulder (off-track) surface code and visual RGB from terrainMix in [0, 1].
 * - Surface code changes with the road's: GRASS beside pavement (< 0.25), OFFROAD beside dirt track and dirt.
 * - Visual layer blends from GRASS at full pavement to full OFFROAD at dirt track (0.5) and beyond.
 */
function sampleShoulderMixPixel(mix, x, y) {
  const m = clamp(Number(mix) || 0, 0, 1);
  const surfaceType = m >= 0.25 ? SURFACE_TYPES.OFFROAD : SURFACE_TYPES.GRASS;
  const rgbGrass = sampleVisualTextureRGB(SURFACE_TYPES.GRASS, x, y);
  const rgbOff = sampleVisualTextureRGB(SURFACE_TYPES.OFFROAD, x, y);
  const n2 = hash2(x >> 2, y >> 2);
  const blend = m >= 0.5 ? 1 : clamp(m * 2 + (n2 - 0.5) * 0.22, 0, 1);
  const visualRGB = [
    clamp(Math.round(rgbGrass[0] + (rgbOff[0] - rgbGrass[0]) * blend), 0, 255),
    clamp(Math.round(rgbGrass[1] + (rgbOff[1] - rgbGrass[1]) * blend), 0, 255),
    clamp(Math.round(rgbGrass[2] + (rgbOff[2] - rgbGrass[2]) * blend), 0, 255),
  ];
  return { surfaceType, visualRGB };
}

function isDrivableRoadSurface(sType) {
  return (
    sType === SURFACE_TYPES.PAVEMENT ||
    sType === SURFACE_TYPES.DIRT ||
    sType === SURFACE_TYPES.DIRT_TRACK ||
    sType === SURFACE_TYPES.ROCKS ||
    sType === SURFACE_TYPES.START_FINISH ||
    sType === SURFACE_TYPES.BOOST ||
    sType === SURFACE_TYPES.PIT_STRIP
  );
}

function buildSplineSegments(pts, closed, defHalfW, defWallOff, defMix, wallThick) {
  const segs = [];
  const count = closed ? pts.length : pts.length - 1;
  let cumArc = 0;
  for (let i = 0; i < count; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const vx = b.x - a.x;
    const vy = b.y - a.y;
    const len2 = vx * vx + vy * vy;
    const segLen = Math.sqrt(len2);
    const arcA = cumArc;
    cumArc += segLen;
    const hwA = Number.isFinite(a.halfWidth) ? a.halfWidth : defHalfW;
    const hwB = Number.isFinite(b.halfWidth) ? b.halfWidth : defHalfW;
    const woA = Number.isFinite(a.wallOffset) ? a.wallOffset : defWallOff;
    const woB = Number.isFinite(b.wallOffset) ? b.wallOffset : defWallOff;
    const mxA = Number.isFinite(a.terrainMix) ? a.terrainMix : defMix;
    const mxB = Number.isFinite(b.terrainMix) ? b.terrainMix : defMix;
    const pad = Math.max(woA, woB) + wallThick + 2;
    const paramA = closed ? (a.t ?? 0) : (a.u ?? 0);
    let paramB = closed ? (b.t ?? 0) : (b.u ?? 0);
    if (closed && i === count - 1 && paramB < paramA) paramB = 1.0;
    segs.push({
      ax: a.x,
      ay: a.y,
      vx,
      vy,
      invLen2: len2 > 1e-6 ? 1 / len2 : 0,
      minX: Math.min(a.x, b.x) - pad,
      maxX: Math.max(a.x, b.x) + pad,
      minY: Math.min(a.y, b.y) - pad,
      maxY: Math.max(a.y, b.y) + pad,
      hwA,
      hwB,
      woA,
      woB,
      mxA,
      mxB,
      paramA,
      paramB,
      arcA,
      arcB: cumArc,
    });
  }
  return segs;
}

function closestOnSegments(segs, x, y) {
  let minDist2 = Infinity;
  let bestSeg = null;
  let bestFrac = 0;
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    if (x < s.minX || x > s.maxX || y < s.minY || y > s.maxY) continue;
    const wx = x - s.ax;
    const wy = y - s.ay;
    let frac = s.invLen2 > 0 ? (wx * s.vx + wy * s.vy) * s.invLen2 : 0;
    if (frac < 0) frac = 0;
    else if (frac > 1) frac = 1;
    const dx = wx - s.vx * frac;
    const dy = wy - s.vy * frac;
    const d2 = dx * dx + dy * dy;
    if (d2 < minDist2) {
      minDist2 = d2;
      bestSeg = s;
      bestFrac = frac;
    }
  }
  if (!bestSeg) return null;
  return {
    dist: Math.sqrt(minDist2),
    cx: bestSeg.ax + bestSeg.vx * bestFrac,
    cy: bestSeg.ay + bestSeg.vy * bestFrac,
    halfWidth: bestSeg.hwA + (bestSeg.hwB - bestSeg.hwA) * bestFrac,
    wallOffset: bestSeg.woA + (bestSeg.woB - bestSeg.woA) * bestFrac,
    terrainMix: bestSeg.mxA + (bestSeg.mxB - bestSeg.mxA) * bestFrac,
    param: bestSeg.paramA + (bestSeg.paramB - bestSeg.paramA) * bestFrac,
    arcLen: bestSeg.arcA + (bestSeg.arcB - bestSeg.arcA) * bestFrac,
  };
}

// ---------------------------------------------------------------------------
// Spline road grading (heights). Math in road-grade.js; this part finds each pixel's nearest
// centreline point, applies the overlap rules and writes the heightmap.
// ---------------------------------------------------------------------------
export const GRADE_SPS = 48; // polyline samples per control segment (same as the paint stamp)
const GRID_CELL = 16;
const COARSE = 8; // fine segments per coarse chord in the nearest-segment search
// A road running inside another road's floor within this angle of it is a lane of that road.
export const LANE_MAX_ANGLE_DEG = 45;
const LANE_MIN_COS = Math.cos((LANE_MAX_ANGLE_DEG * Math.PI) / 180);

/** The spline a stamp target names: polyline, control points and the object holding `grade`. */
export function getSplineGeometry(mapDef, target = 'main') {
  if (!mapDef) return null;
  if (typeof target === 'string' && target.startsWith('branch:')) {
    const idx = Number(target.slice(7));
    const br = (mapDef.branches || [])[idx];
    if (!br || !Array.isArray(br.points) || br.points.length < 2) return null;
    const defHalfW = br.halfWidth ?? 26;
    const defWallOff = br.wallOffset ?? 44;
    const defMix = getBranchTerrainMix(br);
    const pts = buildBranchSpline(br.points, GRADE_SPS, { halfWidth: defHalfW, wallOffset: defWallOff, terrainMix: defMix });
    return { isBranch: true, idx, host: br, controlPoints: br.points, pts, closed: false, defHalfW, defWallOff, defMix };
  }
  const cps = mapDef.controlPoints || [];
  const defHalfW = mapDef.trackHalfWidth || 46;
  const defWallOff = mapDef.wallOffset || 76;
  if (mapDef.chunked) {
    if (cps.length < 2) return null;
    return {
      isBranch: false,
      idx: -1,
      host: mapDef,
      controlPoints: cps,
      pts: buildBranchSpline(cps, GRADE_SPS, { halfWidth: defHalfW, wallOffset: defWallOff, terrainMix: 0 }),
      closed: false,
      defHalfW,
      defWallOff,
      defMix: 0,
    };
  }
  if (cps.length < 3) return null;
  return { isBranch: false, idx: -1, host: mapDef, controlPoints: cps, pts: buildTrackSpline(GRADE_SPS, mapDef), closed: true, defHalfW, defWallOff, defMix: 0 };
}

// Uniform grid of segment indices; each segment is binned by its (padded) bounding box.
function buildSegGrid(segs, w, h, padOf) {
  const gw = Math.max(1, Math.ceil(w / GRID_CELL));
  const gh = Math.max(1, Math.ceil(h / GRID_CELL));
  const cells = new Array(gw * gh);
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    const pad = padOf(s);
    const bx = s.ax + s.vx;
    const by = s.ay + s.vy;
    const cx0 = clamp(Math.floor((Math.min(s.ax, bx) - pad) / GRID_CELL), 0, gw - 1);
    const cx1 = clamp(Math.floor((Math.max(s.ax, bx) + pad) / GRID_CELL), 0, gw - 1);
    const cy0 = clamp(Math.floor((Math.min(s.ay, by) - pad) / GRID_CELL), 0, gh - 1);
    const cy1 = clamp(Math.floor((Math.max(s.ay, by) + pad) / GRID_CELL), 0, gh - 1);
    for (let cy = cy0; cy <= cy1; cy++) {
      for (let cx = cx0; cx <= cx1; cx++) {
        const k = cy * gw + cx;
        (cells[k] || (cells[k] = [])).push(i);
      }
    }
  }
  return { gw, gh, cells };
}

function gridCell(grid, cx, cy) {
  return grid.cells[cy * grid.gw + cx] || null;
}

// Squared distance from (x, y) to a segment.
function segDist2(s, x, y) {
  const wx = x - s.ax;
  const wy = y - s.ay;
  let frac = s.invLen2 > 0 ? (wx * s.vx + wy * s.vy) * s.invLen2 : 0;
  if (frac < 0) frac = 0;
  else if (frac > 1) frac = 1;
  const dx = wx - s.vx * frac;
  const dy = wy - s.vy * frac;
  return dx * dx + dy * dy;
}

/**
 * Segments of one grid cell that can be the nearest for some pixel in the cell (exact pruning:
 * a segment whose lower-bound distance to the cell exceeds the best upper bound cannot win),
 * and only if some pixel can be within `reach(seg)` of it. Returns null when nothing qualifies.
 */
function nearestCandidates(segs, raw, cx, cy, reach) {
  if (!raw) return null;
  const x0 = cx * GRID_CELL;
  const y0 = cy * GRID_CELL;
  const x1 = x0 + GRID_CELL - 1;
  const y1 = y0 + GRID_CELL - 1;
  const mx = (x0 + x1) * 0.5;
  const my = (y0 + y1) * 0.5;
  const halfDiag = Math.SQRT2 * (GRID_CELL - 1) * 0.5;
  let upper = Infinity;
  const lower = new Float64Array(raw.length);
  for (let k = 0; k < raw.length; k++) {
    const sg = segs[raw[k]];
    const dc = Math.sqrt(segDist2(sg, mx, my));
    lower[k] = Math.max(0, dc - halfDiag);
    // Distance to a segment is convex, so its max over the cell is at a corner.
    const far = Math.sqrt(Math.max(segDist2(sg, x0, y0), segDist2(sg, x1, y0), segDist2(sg, x0, y1), segDist2(sg, x1, y1)));
    if (far < upper) upper = far;
  }
  const out = [];
  for (let k = 0; k < raw.length; k++) {
    if (lower[k] > upper) continue;
    if (lower[k] > reach(segs[raw[k]])) continue;
    out.push(raw[k]);
  }
  return out.length ? out : null;
}

// Other splines, per spline: the segments that can be nearest for some pixel of the cell, kept
// only if some pixel can be inside that spline's interior. Returns an array of index lists.
function otherSplineCandidates(segs, ownerCount, raw, cx, cy) {
  if (!raw) return null;
  const groups = new Array(ownerCount);
  for (let k = 0; k < raw.length; k++) {
    const o = segs[raw[k]].owner;
    (groups[o] || (groups[o] = [])).push(raw[k]);
  }
  const out = [];
  for (let o = 0; o < ownerCount; o++) {
    if (!groups[o]) continue;
    const list = nearestCandidates(segs, groups[o], cx, cy, (sg) => Math.max(sg.woA, sg.woB));
    if (list) out.push(list);
  }
  return out.length ? out : null;
}

/**
 * Grade one spline's road into state.heightFloat, reading heights only from `src` (a snapshot).
 *   target    'main' | 'branch:<idx>'
 *   src       Float32Array source heights (never state.heightFloat itself)
 *   addWalls  raise the WALL band beyond wallOffset: the set wall height above the ground under it
 *   override  optional { smooth: false, cutDepth: 0 } for a Re-level-only stamp
 * Overlap rules: the main road floor always writes; a branch floor never writes over the main
 * floor; wall blends and WALL bands never write over any other spline's floor.
 * Returns { rect, profile, geo, stats } (rect null when nothing to grade).
 */
export function gradeSplineHeights(state, target, { src, addWalls = true, override = null, measureWalls = true } = {}) {
  const { width: w, height: h, mapDef } = state;
  const out = state.heightFloat;
  const geo = getSplineGeometry(mapDef, target);
  if (!geo || geo.pts.length < 2 || !src || !out || src === out) return { rect: null, geo };
  const maxH = Number(mapDef.maxHeight) || 44;
  const quantum = heightQuantumOf(mapDef);
  const band = addWalls ? WALL_BAND : 0;

  const segs = buildSplineSegments(geo.pts, geo.closed, geo.defHalfW, geo.defWallOff, geo.defMix, band);
  if (!segs.length) return { rect: null, geo };
  // Coarse chords (every COARSE fine segments) find the right stretch; fine segments refine it.
  const coarsePts = geo.pts.filter((_, i) => i % COARSE === 0);
  if (!geo.closed && (geo.pts.length - 1) % COARSE !== 0) coarsePts.push(geo.pts[geo.pts.length - 1]);
  const coarse = buildSplineSegments(coarsePts, geo.closed, geo.defHalfW, geo.defWallOff, geo.defMix, band);
  const segGrid = buildSegGrid(coarse, w, h, (s) => Math.max(s.woA, s.woB) + band + 4);
  const nSegs = segs.length;

  // Other splines: floor and interior tests (owner flag isMain).
  const otherSegs = [];
  let otherCount = 0;
  const pushOther = (pts, closed, hw, wo, isMain) => {
    if (pts.length < 2) return;
    const owner = otherCount++;
    for (const s of buildSplineSegments(pts, closed, hw, wo, 0, 0)) {
      s.isMain = isMain;
      s.owner = owner;
      otherSegs.push(s);
    }
  };
  if (geo.isBranch) {
    pushOther(buildTrackSpline(GRADE_SPS, mapDef), true, mapDef.trackHalfWidth || 46, mapDef.wallOffset || 76, true);
  }
  (mapDef.branches || []).forEach((b, bi) => {
    if (geo.isBranch && bi === geo.idx) return;
    if (!b || !Array.isArray(b.points) || b.points.length < 2) return;
    const hw = b.halfWidth ?? 26;
    const wo = b.wallOffset ?? 44;
    pushOther(buildBranchSpline(b.points, GRADE_SPS, { halfWidth: hw, wallOffset: wo, terrainMix: getBranchTerrainMix(b) }), false, hw, wo, false);
  });
  const otherGrid = otherSegs.length ? buildSegGrid(otherSegs, w, h, (s) => Math.max(s.woA, s.woB) + 1) : null;

  // Lanes. Where this road's floor overlaps another road's floor while running along it, this
  // road is a lane of that road (a rut, a split lane), not a crossing: its floor and walls write
  // over that road's floor there. Each continuous stretch of overlap is judged as a whole by its
  // length-weighted mean angle to the other road (a rut that wanders across a wide road is still
  // a lane; a crossing is steep all the way through). Crossings, and roads side by side whose
  // floors do not overlap, keep the protection below. One bit per other spline (owner), per fine
  // segment of this road.
  const laneBits = new Uint32Array(nSegs);
  if (otherGrid && otherCount <= 32) {
    const ownBest = new Float64Array(otherCount);
    const ownSeg = new Int32Array(otherCount);
    const ownFrac = new Float64Array(otherCount);
    const segLen = new Float64Array(nSegs);
    const overlapCos = new Float32Array(nSegs * otherCount).fill(-1); // -1 = floors apart
    for (let k = 0; k < nSegs; k++) {
      const sg = segs[k];
      const len = Math.sqrt(sg.vx * sg.vx + sg.vy * sg.vy);
      segLen[k] = len;
      if (len < 1e-6) continue;
      const mx = sg.ax + sg.vx * 0.5;
      const my = sg.ay + sg.vy * 0.5;
      const gcx = Math.floor(mx / GRID_CELL);
      const gcy = Math.floor(my / GRID_CELL);
      if (gcx < 0 || gcy < 0 || gcx >= otherGrid.gw || gcy >= otherGrid.gh) continue;
      const cell = gridCell(otherGrid, gcx, gcy);
      if (!cell) continue;
      ownBest.fill(Infinity);
      ownSeg.fill(-1);
      for (let c = 0; c < cell.length; c++) {
        const os = otherSegs[cell[c]];
        const wx = mx - os.ax;
        const wy = my - os.ay;
        let frac = os.invLen2 > 0 ? (wx * os.vx + wy * os.vy) * os.invLen2 : 0;
        if (frac < 0) frac = 0;
        else if (frac > 1) frac = 1;
        const dx = wx - os.vx * frac;
        const dy = wy - os.vy * frac;
        const d2 = dx * dx + dy * dy;
        if (d2 < ownBest[os.owner]) {
          ownBest[os.owner] = d2;
          ownSeg[os.owner] = cell[c];
          ownFrac[os.owner] = frac;
        }
      }
      for (let o = 0; o < otherCount; o++) {
        if (ownSeg[o] < 0) continue;
        const os = otherSegs[ownSeg[o]];
        const ohw = os.hwA + (os.hwB - os.hwA) * ownFrac[o];
        const reachLane = ohw + (sg.hwA + sg.hwB) * 0.5;
        if (ownBest[o] > reachLane * reachLane) continue;
        const olen = Math.sqrt(os.vx * os.vx + os.vy * os.vy);
        if (olen < 1e-6) continue;
        overlapCos[k * otherCount + o] = Math.abs(sg.vx * os.vx + sg.vy * os.vy) / (len * olen);
      }
    }
    for (let o = 0; o < otherCount; o++) {
      let k = 0;
      while (k < nSegs) {
        if (overlapCos[k * otherCount + o] < 0) {
          k++;
          continue;
        }
        let k1 = k;
        let wSum = 0;
        let cSum = 0;
        while (k1 < nSegs && overlapCos[k1 * otherCount + o] >= 0) {
          wSum += segLen[k1];
          cSum += segLen[k1] * overlapCos[k1 * otherCount + o];
          k1++;
        }
        if (wSum > 0 && cSum / wSum >= LANE_MIN_COS) {
          for (let j = k; j < k1; j++) laneBits[j] |= 1 << o;
        }
        k = k1;
      }
    }
  }

  const profile = buildGradeProfile({
    pts: geo.pts,
    closed: geo.closed,
    samplesPerSegment: GRADE_SPS,
    controlPoints: geo.controlPoints,
    grade: geo.host.grade,
    sampleHeight: (x, y) => bilinear(src, w, h, x, y),
    override,
  });

  let minX = w - 1;
  let minY = h - 1;
  let maxX = 0;
  let maxY = 0;
  for (const s of segs) {
    if (s.minX < minX) minX = s.minX;
    if (s.minY < minY) minY = s.minY;
    if (s.maxX > maxX) maxX = s.maxX;
    if (s.maxY > maxY) maxY = s.maxY;
  }
  const x0 = clamp(Math.floor(minX), 0, w - 1);
  const y0 = clamp(Math.floor(minY), 0, h - 1);
  const x1 = clamp(Math.ceil(maxX), 0, w - 1);
  const y1 = clamp(Math.ceil(maxY), 0, h - 1);
  const rw = x1 - x0 + 1;
  const rh = y1 - y0 + 1;
  // 0 untouched, 1 floor, 2 blend, 3 band, 4 protected floor, 5 protected blend (MASK_*).
  const mask = new Uint8Array(rw * rh);
  // The height each floor / blend pixel was graded to before clipping (NaN elsewhere), so the
  // committed heightmap can be checked against it (verifyGradeCommit).
  const targets = new Float32Array(rw * rh).fill(NaN);
  const surfData = state.surfaceImageData ? state.surfaceImageData.data : null;

  // Shoulders blend out to the bare ground as well: the paint stamp turns old walls there into shoulder.
  const ground = groundUnderWalls(src, surfData, w, h);
  const wallRise = wallHeightWorld(mapDef);

  const stats = { maxCut: 0, maxFill: 0, clippedLow: 0, clippedHigh: 0, steps: 0, junctionSteps: 0, written: 0, protected: 0, lane: 0 };
  const r = {};
  const reach = (sg) => Math.max(sg.woA, sg.woB) + band;
  const gcx0 = Math.floor(x0 / GRID_CELL);
  const gcx1 = Math.floor(x1 / GRID_CELL);
  const gcy0 = Math.floor(y0 / GRID_CELL);
  const gcy1 = Math.floor(y1 / GRID_CELL);
  for (let gcy = gcy0; gcy <= gcy1; gcy++) {
    for (let gcx = gcx0; gcx <= gcx1; gcx++) {
      const cands = nearestCandidates(coarse, gridCell(segGrid, gcx, gcy), gcx, gcy, (sg) => reach(sg) + 4);
      if (!cands) continue;
      const others = otherGrid ? otherSplineCandidates(otherSegs, otherCount, gridCell(otherGrid, gcx, gcy), gcx, gcy) : null;
      const py0 = Math.max(y0, gcy * GRID_CELL);
      const py1 = Math.min(y1, gcy * GRID_CELL + GRID_CELL - 1);
      const px0 = Math.max(x0, gcx * GRID_CELL);
      const px1 = Math.min(x1, gcx * GRID_CELL + GRID_CELL - 1);
      for (let y = py0; y <= py1; y++) {
        for (let x = px0; x <= px1; x++) {
          // Nearest coarse chord, then the nearest fine segment around it.
          let cBest = -1;
          let cD2 = Infinity;
          for (let c = 0; c < cands.length; c++) {
            const d2c = segDist2(coarse[cands[c]], x, y);
            if (d2c < cD2) {
              cD2 = d2c;
              cBest = cands[c];
            }
          }
          if (cBest < 0) continue;
          let best = null;
          let bestK = -1;
          let bestD2 = Infinity;
          let bestFrac = 0;
          let bestDx = 0;
          let bestDy = 0;
          // The winning chord's own fine segments plus half a chord either side.
          const k0 = cBest * COARSE - COARSE / 2;
          const k1 = (cBest + 1) * COARSE + COARSE / 2;
          for (let kk = k0; kk < k1; kk++) {
            let k = kk;
            if (geo.closed) k = ((k % nSegs) + nSegs) % nSegs;
            else if (k < 0 || k >= nSegs) continue;
            const sg = segs[k];
            const wx = x - sg.ax;
            const wy = y - sg.ay;
            let frac = sg.invLen2 > 0 ? (wx * sg.vx + wy * sg.vy) * sg.invLen2 : 0;
            if (frac < 0) frac = 0;
            else if (frac > 1) frac = 1;
            const dx = wx - sg.vx * frac;
            const dy = wy - sg.vy * frac;
            const d2 = dx * dx + dy * dy;
            if (d2 < bestD2) {
              bestD2 = d2;
              best = sg;
              bestK = k;
              bestFrac = frac;
              bestDx = dx;
              bestDy = dy;
            }
          }
          if (!best) continue;
          const f = bestFrac;
          const hw = best.hwA + (best.hwB - best.hwA) * f;
          const wo = best.woA + (best.woB - best.woA) * f;
          const lim = wo + band + BAND_EDGE_EPS;
          if (bestD2 > lim * lim) continue;
          const d = Math.sqrt(bestD2);
          const segLen = Math.sqrt(best.vx * best.vx + best.vy * best.vy) || 1;
          const nx = -best.vy / segLen;
          const ny = best.vx / segLen;
          const side = bestDx * nx + bestDy * ny >= 0 ? 1 : -1;
          const arcLen = best.arcA + (best.arcB - best.arcA) * f;
          const idx = y * w + x;
          const srcH = src[idx];

          gradedHeight(profile, arcLen, d, side, hw, wo, ground[idx], ground[idx], band > 0, wallRise, r);
          if (r.region === REGION.NONE) continue;

          // Overlap with other splines.
          let inOtherFloor = false;
          let inMainFloor = false;
          let inOtherInterior = false;
          let inLane = false;
          const lanes = laneBits[bestK];
          if (others) {
            // Each other spline: its nearest segment decides (as the paint stamp does).
            for (let o = 0; o < others.length; o++) {
              const list = others[o];
              let os = null;
              let oD2 = Infinity;
              let oFrac = 0;
              for (let c = 0; c < list.length; c++) {
                const sg = otherSegs[list[c]];
                const wx = x - sg.ax;
                const wy = y - sg.ay;
                let frac = sg.invLen2 > 0 ? (wx * sg.vx + wy * sg.vy) * sg.invLen2 : 0;
                if (frac < 0) frac = 0;
                else if (frac > 1) frac = 1;
                const dx = wx - sg.vx * frac;
                const dy = wy - sg.vy * frac;
                const d2 = dx * dx + dy * dy;
                if (d2 < oD2) {
                  oD2 = d2;
                  os = sg;
                  oFrac = frac;
                }
              }
              if (!os) continue;
              const ohw = os.hwA + (os.hwB - os.hwA) * oFrac;
              const owo = os.woA + (os.woB - os.woA) * oFrac;
              if (oD2 <= ohw * ohw) {
                if ((lanes >>> os.owner) & 1) {
                  inLane = true;
                } else {
                  inOtherFloor = true;
                  if (os.isMain) inMainFloor = true;
                }
              }
              if (oD2 <= owo * owo) inOtherInterior = true;
            }
          }
          const mi = (y - y0) * rw + (x - x0);
          if (r.region === REGION.FLOOR) {
            targets[mi] = r.h;
            if (geo.isBranch && inMainFloor) {
              mask[mi] = MASK_PROTECTED_FLOOR;
              stats.protected++;
              continue;
            }
          } else if (r.region === REGION.BLEND) {
            targets[mi] = r.h;
            if (inOtherFloor) {
              mask[mi] = MASK_PROTECTED_BLEND;
              stats.protected++;
              continue;
            }
          } else {
            // WALL band: same exclusions as the paint stamp's WALL ring (never inside a road).
            if (inOtherFloor || inOtherInterior || inLane) continue;
            const param = best.paramA + (best.paramB - best.paramA) * f;
            if (geo.isBranch && (param <= 0.001 || param >= 0.999)) continue;
            if (surfData) {
              const si = idx * 4;
              if (isDrivableRoadSurface(classifySurfaceRGB(surfData[si], surfData[si + 1], surfData[si + 2]))) continue;
            }
          }

          let hv = r.h;
          if (hv < 0) {
            hv = 0;
            stats.clippedLow++;
          } else if (hv > maxH) {
            hv = maxH;
            stats.clippedHigh++;
          }
          out[idx] = hv;
          mask[mi] = r.region;
          stats.written++;
          if (inLane) stats.lane++;
          if (r.region !== REGION.BAND) {
            const delta = hv - srcH;
            if (-delta > stats.maxCut) stats.maxCut = -delta;
            if (delta > stats.maxFill) stats.maxFill = delta;
          }
        }
      }
    }
  }

  // Steps on the floor: neighbouring floor pixels (or a floor pixel and a protected one) that
  // differ by more than a road could (self-overlap at a hairpin, a junction with another road).
  const stepTol = Math.max(0.75, quantum * 3);
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const mi = (y - y0) * rw + (x - x0);
      if (mask[mi] !== REGION.FLOOR) continue;
      const hv = out[y * w + x];
      if (x < x1) {
        const m2 = mask[mi + 1];
        if ((m2 === REGION.FLOOR || m2 >= MASK_PROTECTED_FLOOR) && Math.abs(out[y * w + x + 1] - hv) > stepTol) {
          if (m2 >= MASK_PROTECTED_FLOOR) stats.junctionSteps++;
          else stats.steps++;
        }
      }
      if (y < y1) {
        const m2 = mask[mi + rw];
        if ((m2 === REGION.FLOOR || m2 >= MASK_PROTECTED_FLOOR) && Math.abs(out[(y + 1) * w + x] - hv) > stepTol) {
          if (m2 >= MASK_PROTECTED_FLOOR) stats.junctionSteps++;
          else stats.steps++;
        }
      }
    }
  }

  if (measureWalls) {
    stats.walls = measureWallSlopes(
      profile,
      geo.pts,
      (x, y) => bilinear(out, w, h, x, y),
      (p) => ({ hw: geo.pts[p.seg].halfWidth, wo: geo.pts[p.seg].wallOffset })
    );
  }
  stats.clampedPoints = profile.clampedPoints;
  syncHeightFloatToImageData(state, x0, y0, x1, y1);
  return { rect: { x0, y0, x1, y1 }, profile, geo, stats, mask, targets };
}

/**
 * After the paint pass of a graded stamp: put back the ground (`src`) wherever the grade raised a
 * wall that the paint did not draw (a few pixels where wide and narrow road points meet). An
 * unpainted ridge would read as terrain on the next stamp, and walls would build on it.
 */
export function dropUnpaintedWalls(state, res, src) {
  if (!res || !res.rect || !res.mask) return 0;
  const { x0, y0, x1, y1 } = res.rect;
  const rw = x1 - x0 + 1;
  const surfData = state.surfaceImageData.data;
  let dropped = 0;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const mi = (y - y0) * rw + (x - x0);
      const idx = y * state.width + x;
      if (res.mask[mi] !== REGION.BAND || isWallAtIndex(surfData, idx)) continue;
      state.heightFloat[idx] = src[idx];
      res.mask[mi] = REGION.NONE;
      dropped++;
    }
  }
  if (dropped) syncHeightFloatToImageData(state, x0, y0, x1, y1);
  return dropped;
}

const MASK_PROTECTED_FLOOR = 4;
const MASK_PROTECTED_BLEND = 5;

/**
 * Check a grade against the heightmap as committed: the height layer the map saves
 * (state.heightImageData) and the float buffer, pixel by pixel against the targets the grade
 * computed. `original` is the terrain the grade started from (its src snapshot).
 * Floor pixels count as missed when the committed height is more than half a height level from
 * their target: clipped at 0 or Max Height, or kept by another road's floor.
 */
export function verifyGradeCommit(state, res, original) {
  if (!res || !res.rect || !res.mask || !res.targets || !original) return null;
  const { width: w, mapDef } = state;
  const maxH = Number(mapDef.maxHeight) || 44;
  const q = heightQuantumOf(mapDef);
  const rg16 = heightEncodingOf(mapDef) === HEIGHT_ENCODINGS.RG16;
  const tol = q * 0.5 + 1e-3;
  const hf = state.heightFloat;
  const h8 = state.heightImageData ? state.heightImageData.data : null;
  const { x0, y0, x1, y1 } = res.rect;
  const rw = x1 - x0 + 1;
  const g = res.profile ? res.profile.grade : null;
  const out = {
    requestedCut: Number(gradeRequestedCut(res)) || 0,
    effectiveCut: g ? Number(g.cutDepth) || 0 : 0,
    floorCells: 0,
    floorModified: 0,
    wallCells: 0,
    wallModified: 0,
    maxRequestedCut: 0,
    maxActualCut: 0,
    maxActualFill: 0,
    avgFloorExcavation: 0,
    maxFloorError: 0,
    floorMissed: 0,
    missedClippedLow: 0,
    missedClippedHigh: 0,
    missedProtected: 0,
    intersectionCells: (res.stats ? res.stats.protected + res.stats.lane : 0),
    laneCells: res.stats ? res.stats.lane : 0,
    protectedCells: res.stats ? res.stats.protected : 0,
  };
  let excavation = 0;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const mi = (y - y0) * rw + (x - x0);
      const m = res.mask[mi];
      if (!m || m === REGION.BAND) continue;
      const idx = y * w + x;
      const o = original[idx];
      const f = hf[idx];
      const committed = h8
        ? (rg16 ? (h8[idx * 4] * 256 + h8[idx * 4 + 1]) : h8[idx * 4]) * q
        : f;
      const isFloor = m === REGION.FLOOR || m === MASK_PROTECTED_FLOOR;
      const change = f - o;
      if (-change > out.maxActualCut) out.maxActualCut = -change;
      if (change > out.maxActualFill) out.maxActualFill = change;
      if (!isFloor) {
        out.wallCells++;
        if (Math.abs(change) > 1e-6) out.wallModified++;
        continue;
      }
      const t = res.targets[mi];
      out.floorCells++;
      if (Math.abs(change) > 1e-6) out.floorModified++;
      excavation += o - f;
      if (o - t > out.maxRequestedCut) out.maxRequestedCut = o - t;
      const err = Math.abs(committed - t);
      if (err > out.maxFloorError) out.maxFloorError = err;
      if (err > tol) {
        out.floorMissed++;
        if (m === MASK_PROTECTED_FLOOR) out.missedProtected++;
        else if (t < 0) out.missedClippedLow++;
        else if (t > maxH) out.missedClippedHigh++;
      }
    }
  }
  out.avgFloorExcavation = out.floorCells ? excavation / out.floorCells : 0;
  return out;
}

/** The Cut Depth the spline asks for (before a Re-level-only override). */
function gradeRequestedCut(res) {
  const host = res.geo && res.geo.host;
  return host ? normalizeGrade(host.grade).cutDepth : 0;
}

const WALL_REMOVE_PAD = 4;
const WALL_REMOVE_ITERS = 256;
const WALL_REMOVE_EPS = 0.01;
const WALL_REMOVE_NEIGHBORS = [
  [-1, 0], [1, 0], [0, -1], [0, 1],
  [-1, -1], [1, -1], [-1, 1], [1, 1],
];

function splineSegsForTarget(mapDef, target, wallThick) {
  const geo = getSplineGeometry(mapDef, target);
  if (!geo || geo.pts.length < 2) return null;
  return {
    geo,
    segs: buildSplineSegments(geo.pts, geo.closed, geo.defHalfW, geo.defWallOff, geo.defMix, wallThick),
  };
}

function otherSplineSegLists(mapDef, target, wallThick) {
  const lists = [];
  const isBranch = typeof target === 'string' && target.startsWith('branch:');
  const branchIdx = isBranch ? Number(target.slice(7)) : -1;
  if (isBranch) {
    const main = splineSegsForTarget(mapDef, 'main', wallThick);
    if (main) lists.push(main.segs);
  }
  const branches = mapDef.branches || [];
  for (let i = 0; i < branches.length; i++) {
    if (isBranch && i === branchIdx) continue;
    const other = splineSegsForTarget(mapDef, `branch:${i}`, wallThick);
    if (other) lists.push(other.segs);
  }
  return lists;
}

/**
 * Flatten WALL heights that belong to `target` (`main` | `branch:<idx>`).
 * Non-wall heights stay fixed; wall pixels are filled by neighbor averaging so a ridge
 * blends into the surrounding ground. Surface / visual paint is unchanged.
 * Returns { rect, count }.
 */
export function removeSplineWallHeights(state, target = 'main') {
  const { width: w, height: h, mapDef, heightFloat } = state;
  const surfData = state.surfaceImageData ? state.surfaceImageData.data : null;
  if (!mapDef || !heightFloat || !surfData) return { rect: null, count: 0 };

  const wallThick = WALL_BAND + WALL_REMOVE_PAD;
  const active = splineSegsForTarget(mapDef, target, wallThick);
  if (!active) return { rect: null, count: 0 };
  const others = otherSplineSegLists(mapDef, target, wallThick);

  const mask = new Uint8Array(w * h);
  let count = 0;
  let x0 = w;
  let y0 = h;
  let x1 = -1;
  let y1 = -1;

  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const pix = row + x;
      if (!isWallAtIndex(surfData, pix)) continue;
      const hit = closestOnSegments(active.segs, x, y);
      if (!hit) continue;
      if (!(hit.dist > hit.wallOffset && hit.dist <= hit.wallOffset + wallThick)) continue;

      let owned = true;
      for (let i = 0; i < others.length; i++) {
        const other = closestOnSegments(others[i], x, y);
        if (!other) continue;
        if (other.dist <= other.wallOffset) {
          owned = false;
          break;
        }
        const otherInBand = other.dist > other.wallOffset && other.dist <= other.wallOffset + wallThick;
        if (otherInBand && other.dist + 1e-6 < hit.dist) {
          owned = false;
          break;
        }
      }
      if (!owned) continue;

      mask[pix] = 1;
      count++;
      if (x < x0) x0 = x;
      if (y < y0) y0 = y;
      if (x > x1) x1 = x;
      if (y > y1) y1 = y;
    }
  }

  if (!count) return { rect: null, count: 0 };

  const maxH = Number(mapDef.maxHeight) || 44;
  // Gauss-Seidel Laplace: non-wall heights stay put, wall pixels relax toward their neighbours.
  const work = heightFloat.slice();
  for (let iter = 0; iter < WALL_REMOVE_ITERS; iter++) {
    let maxDelta = 0;
    for (let y = y0; y <= y1; y++) {
      const row = y * w;
      for (let x = x0; x <= x1; x++) {
        const pix = row + x;
        if (!mask[pix]) continue;
        let sum = 0;
        let n = 0;
        for (let k = 0; k < WALL_REMOVE_NEIGHBORS.length; k++) {
          const nx = x + WALL_REMOVE_NEIGHBORS[k][0];
          const ny = y + WALL_REMOVE_NEIGHBORS[k][1];
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          sum += work[ny * w + nx];
          n++;
        }
        if (n <= 0) continue;
        const hv = clamp(sum / n, 0, maxH);
        const delta = Math.abs(hv - work[pix]);
        if (delta > maxDelta) maxDelta = delta;
        work[pix] = hv;
      }
    }
    if (maxDelta < WALL_REMOVE_EPS) break;
  }

  for (let y = y0; y <= y1; y++) {
    const row = y * w;
    for (let x = x0; x <= x1; x++) {
      const pix = row + x;
      if (mask[pix]) heightFloat[pix] = work[pix];
    }
  }

  const rect = { x0, y0, x1, y1 };
  if (state.heightImageData) syncHeightFloatToImageData(state, x0, y0, x1, y1);
  return { rect, count };
}

/**
 * Helper: stamp spline(s) + walls onto surface & visual map layers.
 * - target = 'all': stamps full canvas (main + all branches + OOB outside) for new starter maps.
 * - target = 'main': stamps ONLY the main spline corridor onto existing layers.
 * - target = 'branch:<idx>': stamps ONLY that specific branch spline corridor onto existing layers.
 * Between road and wall it paints a shoulder: offroad beside dirt track and dirt, blending to grass beside pavement.
 */
export function stampSplineToTrackLayers(state, roadSurface = SURFACE_TYPES.PAVEMENT, target = 'all', options = {}) {
  const { width: w, height: h, mapDef } = state;
  const halfW = mapDef.trackHalfWidth || 46;
  const wallOff = mapDef.wallOffset || 76;
  const wallThick = 9;
  const addWalls = options.addWalls !== false;
  const addCenterMarkings = Boolean(options.addCenterMarkings);
  const addEdgeStripes = Boolean(options.addEdgeStripes);
  // Grading (gradeSplineHeights) already wrote the WALL band heights: paint only.
  const writeWallHeights = !options.skipWallHeights;

  const surfData = state.surfaceImageData.data;
  const mapData = state.mapImageData.data;
  // Read before anything is painted: walls rise from the ground they stand on, not from the road.
  const wallGround = addWalls && writeWallHeights && state.heightFloat
    ? groundUnderWalls(state.heightFloat.slice(), surfData, w, h)
    : null;

  // Single-spline stamping mode ('main' or 'branch:<idx>'): only paint within the active spline's corridor
  if (target !== 'all') {
    const isBranch = typeof target === 'string' && target.startsWith('branch:');
    const targetBranchIdx = isBranch ? Number(target.slice(7)) : -1;
    let pts = [];
    let defHalfW = halfW;
    let defWallOff = wallOff;
    let defMix = 0.0;
    if (isBranch) {
      const br = (mapDef.branches || [])[targetBranchIdx];
      if (!br || !Array.isArray(br.points) || br.points.length < 2) {
        return { x0: 0, y0: 0, x1: 0, y1: 0 };
      }
      defHalfW = br.halfWidth ?? 26;
      defWallOff = br.wallOffset ?? 44;
      defMix = getBranchTerrainMix(br);
      pts = buildBranchSpline(br.points, 48, { halfWidth: defHalfW, wallOffset: defWallOff, terrainMix: defMix });
    } else {
      pts = buildTrackSpline(48, mapDef);
    }
    if (pts.length === 0) return { x0: 0, y0: 0, x1: 0, y1: 0 };

    const segs = buildSplineSegments(pts, !isBranch, defHalfW, defWallOff, defMix, addWalls ? wallThick : 0);
    // Thin start/finish band (~6px along-track each side of t=0), matching generate-assets strip width
    const START_FINISH_HALF_LEN = 6;
    const mainTotalArc = !isBranch && segs.length ? (segs[segs.length - 1].arcB || 0) : 0;
    const startFinishParamHalf = mainTotalArc > 1
      ? START_FINISH_HALF_LEN / mainTotalArc
      : 0.002;

    // Build interior segment lists for all OTHER splines so walls are never stamped inside other spline areas
    const otherSegLists = [];
    if (addWalls) {
      if (isBranch) {
        const mainPts = buildTrackSpline(48, mapDef);
        if (mainPts.length >= 2) {
          otherSegLists.push(buildSplineSegments(mainPts, true, halfW, wallOff, 0.0, 0));
        }
      }
      const branches = mapDef.branches || [];
      for (let bi = 0; bi < branches.length; bi++) {
        if (isBranch && bi === targetBranchIdx) continue;
        const b = branches[bi];
        if (!b || !Array.isArray(b.points) || b.points.length < 2) continue;
        const bHalfW = b.halfWidth ?? 26;
        const bWallOff = b.wallOffset ?? 44;
        const bMix = getBranchTerrainMix(b);
        const bPts = buildBranchSpline(b.points, 48, { halfWidth: bHalfW, wallOffset: bWallOff, terrainMix: bMix });
        if (bPts.length >= 2) {
          otherSegLists.push(buildSplineSegments(bPts, false, bHalfW, bWallOff, bMix, 0));
        }
      }
    }

    // Compute tight bounding box for the target spline corridor
    let minX = w - 1;
    let minY = h - 1;
    let maxX = 0;
    let maxY = 0;
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i];
      if (s.minX < minX) minX = s.minX;
      if (s.minY < minY) minY = s.minY;
      if (s.maxX > maxX) maxX = s.maxX;
      if (s.maxY > maxY) maxY = s.maxY;
    }
    const x0 = clamp(Math.floor(minX), 0, w - 1);
    const y0 = clamp(Math.floor(minY), 0, h - 1);
    const x1 = clamp(Math.ceil(maxX), 0, w - 1);
    const y1 = clamp(Math.ceil(maxY), 0, h - 1);

    const heightFloat = state.heightFloat;
    const maxH = Number(mapDef.maxHeight) || 44;
    const wallRise = wallHeightWorld(mapDef);
    let touchedHeight = false;

    for (let y = y0; y <= y1; y++) {
      const row = y * w;
      for (let x = x0; x <= x1; x++) {
        const hit = closestOnSegments(segs, x, y);
        const maxDist = addWalls ? hit ? hit.wallOffset + wallThick : 0 : hit ? hit.wallOffset : 0;
        if (!hit || hit.dist > maxDist + BAND_EDGE_EPS) continue;

        const dist = hit.dist;
        const localHalfW = hit.halfWidth;
        const localWallOff = hit.wallOffset;

        const idx = (row + x) * 4;
        const existingSurf = classifySurfaceRGB(surfData[idx], surfData[idx + 1], surfData[idx + 2]);
        const onExistingRoad = isDrivableRoadSurface(existingSurf);

        let sType = null;
        let visRGB = null;
        let visAlpha = 1.0;
        if (dist <= localHalfW) {
          if (!isBranch && (hit.param < startFinishParamHalf || hit.param > 1 - startFinishParamHalf)) {
            sType = SURFACE_TYPES.START_FINISH;
          } else {
            const sampled = sampleTerrainMixPixel(hit.terrainMix, x, y);
            sType = sampled.surfaceType;
            visRGB = sampled.visualRGB;

            // Optional center markings: yellow dashed line on PAVEMENT, wheel-rut trail tracks on DIRT;
            // DIRT_TRACK remains solid color.
            if (addCenterMarkings) {
              if (sType === SURFACE_TYPES.PAVEMENT) {
                if (dist < 2.0 && ((Math.floor(hit.arcLen / 14)) & 1) === 0) {
                  visRGB = [240, 205, 60];
                }
              } else if (sType === SURFACE_TYPES.DIRT) {
                const rutCenter = localHalfW * 0.36;
                const rutWidth = Math.max(3.5, localHalfW * 0.14);
                const rut = Math.exp(-Math.pow((dist - rutCenter) / rutWidth, 2));
                visRGB = [
                  clamp(Math.round(visRGB[0] - rut * 28), 0, 255),
                  clamp(Math.round(visRGB[1] - rut * 20), 0, 255),
                  clamp(Math.round(visRGB[2] - rut * 13), 0, 255),
                ];
              }
            }

            // Blend visual pixels smoothly into existing road/dirt/track at junctions & lateral overlaps.
            // If blending between PAVEMENT and DIRT, place DIRT_TRACK surface codes in the transition zone.
            if (onExistingRoad) {
              const edgeAlpha = clamp((localHalfW - dist) / Math.max(4, localHalfW * 0.35), 0, 1);
              const endAlpha = isBranch
                ? clamp(Math.min(hit.param, 1 - hit.param) / 0.08, 0, 1)
                : 1.0;
              visAlpha = Math.min(edgeAlpha, endAlpha);
              const isPaveDirtBlend =
                (sType === SURFACE_TYPES.PAVEMENT && existingSurf === SURFACE_TYPES.DIRT) ||
                (sType === SURFACE_TYPES.DIRT && existingSurf === SURFACE_TYPES.PAVEMENT);
              if (isPaveDirtBlend && visAlpha >= 0.2 && visAlpha <= 0.8) {
                sType = SURFACE_TYPES.DIRT_TRACK;
              } else if (visAlpha < 0.5) {
                sType = existingSurf;
              }
            }
          }
        } else if (dist <= localWallOff + BAND_EDGE_EPS) {
          // Don't overwrite existing drivable roads at branch/main junctions with shoulder
          if (onExistingRoad) continue;
          const shoulder = sampleShoulderMixPixel(hit.terrainMix, x, y);
          sType = shoulder.surfaceType;
          visRGB = shoulder.visualRGB;

          // Optional edge stripes / dirt markers right outside the road edge (DIRT_TRACK stays solid)
          const roadSurfForEdge = hit.terrainMix < 0.25
            ? SURFACE_TYPES.PAVEMENT
            : (hit.terrainMix <= 0.75 ? SURFACE_TYPES.DIRT_TRACK : SURFACE_TYPES.DIRT);
          if (addEdgeStripes && dist <= localHalfW + 6 && roadSurfForEdge !== SURFACE_TYPES.DIRT_TRACK) {
            const curbStripe = ((Math.floor(hit.arcLen / 11)) & 1) === 0;
            if (roadSurfForEdge === SURFACE_TYPES.PAVEMENT) {
              visRGB = curbStripe ? [235, 45, 55] : [240, 240, 245];
            } else {
              visRGB = curbStripe ? [130, 88, 54] : [95, 68, 46];
            }
          } else {
            // Smoothly blend the inner road-to-shoulder edge (first ~6px outside halfWidth)
            const roadEdgeT = clamp((dist - localHalfW) / 6, 0, 1);
            if (roadEdgeT < 1) {
              const roadVis = sampleTerrainMixPixel(hit.terrainMix, x, y).visualRGB;
              visRGB = [
                clamp(Math.round(roadVis[0] + (visRGB[0] - roadVis[0]) * roadEdgeT), 0, 255),
                clamp(Math.round(roadVis[1] + (visRGB[1] - roadVis[1]) * roadEdgeT), 0, 255),
                clamp(Math.round(roadVis[2] + (visRGB[2] - roadVis[2]) * roadEdgeT), 0, 255),
              ];
            }
          }

          // Blend off-track visual edges smoothly into existing grass/offroad at branch mouths & outer overlaps
          const onExistingOfftrack = existingSurf === SURFACE_TYPES.GRASS || existingSurf === SURFACE_TYPES.OFFROAD;
          if (onExistingOfftrack && isBranch) {
            const endAlpha = clamp(Math.min(hit.param, 1 - hit.param) / 0.08, 0, 1);
            visAlpha = endAlpha;
            if (visAlpha < 0.5) {
              sType = existingSurf;
            }
          }
        } else {
          if (!addWalls) continue;
          // Don't wall across existing drivable roads, open branch mouths, or inside any other spline's area
          if (onExistingRoad) continue;
          if (isBranch && (hit.param <= 0.001 || hit.param >= 0.999)) continue;
          let insideOtherSpline = false;
          for (let oi = 0; oi < otherSegLists.length; oi++) {
            const otherHit = closestOnSegments(otherSegLists[oi], x, y);
            if (otherHit && otherHit.dist <= otherHit.wallOffset) {
              insideOtherSpline = true;
              break;
            }
          }
          if (insideOtherSpline) continue;
          sType = SURFACE_TYPES.WALL;
        }

        const sRGB = SURFACE_COLORS[sType] || SURFACE_COLORS.OUT_OF_BOUNDS;
        const [vr, vg, vb] = visRGB || sampleVisualTextureRGB(sType, x, y);
        surfData[idx] = sRGB[0];
        surfData[idx + 1] = sRGB[1];
        surfData[idx + 2] = sRGB[2];
        surfData[idx + 3] = 255;

        if (visAlpha < 1.0) {
          mapData[idx] = clamp(Math.round(mapData[idx] + (vr - mapData[idx]) * visAlpha), 0, 255);
          mapData[idx + 1] = clamp(Math.round(mapData[idx + 1] + (vg - mapData[idx + 1]) * visAlpha), 0, 255);
          mapData[idx + 2] = clamp(Math.round(mapData[idx + 2] + (vb - mapData[idx + 2]) * visAlpha), 0, 255);
        } else {
          mapData[idx] = vr;
          mapData[idx + 1] = vg;
          mapData[idx + 2] = vb;
        }
        mapData[idx + 3] = 255;

        if (sType === SURFACE_TYPES.WALL && wallGround) {
          heightFloat[row + x] = clamp(wallGround[row + x] + wallRise, 0, maxH);
          touchedHeight = true;
        }
      }
    }

    if (touchedHeight) {
      syncHeightFloatToImageData(state, x0, y0, x1, y1);
    }

    return enforceWallVisualOverrides(state, { x0, y0, x1, y1 });
  }

  const spline = buildTrackSpline(48, mapDef);
  const mainDefaultMix = roadSurface === SURFACE_TYPES.DIRT ? 1.0 : (roadSurface === SURFACE_TYPES.DIRT_TRACK ? 0.5 : 0.0);
  const mainSegs = buildSplineSegments(spline, true, halfW, wallOff, mainDefaultMix, wallThick);
  const START_FINISH_HALF_LEN_ALL = 6;
  const mainTotalArcAll = mainSegs.length ? (mainSegs[mainSegs.length - 1].arcB || 0) : 0;
  const startFinishParamHalfAll = mainTotalArcAll > 1
    ? START_FINISH_HALF_LEN_ALL / mainTotalArcAll
    : 0.002;
  const branchSegLists = (mapDef.branches || []).map((b) => {
    const mix = getBranchTerrainMix(b);
    const bHalfW = b.halfWidth ?? 26;
    const bWallOff = b.wallOffset ?? 44;
    const pts = buildBranchSpline(b.points || [], 48, { halfWidth: bHalfW, wallOffset: bWallOff, terrainMix: mix });
    return buildSplineSegments(pts, false, bHalfW, bWallOff, mix, wallThick);
  });

  // Stamp outer walls, shoulders, roads, and start/finish line using smooth point-to-segment distance
  const heightFloatAll = state.heightFloat;
  const maxHAll = Number(mapDef.maxHeight) || 44;
  const wallRiseAll = wallHeightWorld(mapDef);
  let touchedHeightAll = false;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const mainHit = closestOnSegments(mainSegs, x, y);
      const inMainRoad = Boolean(mainHit && mainHit.dist <= mainHit.halfWidth);
      const inMainInterior = Boolean(mainHit && mainHit.dist <= mainHit.wallOffset);
      const inMainWall = Boolean(mainHit && !inMainInterior && mainHit.dist <= mainHit.wallOffset + wallThick);

      let bestBrHit = null;
      for (let b = 0; b < branchSegLists.length; b++) {
        const hit = closestOnSegments(branchSegLists[b], x, y);
        if (hit && (!bestBrHit || hit.dist < bestBrHit.dist)) {
          bestBrHit = hit;
        }
      }
      const inBrRoad = Boolean(bestBrHit && bestBrHit.dist <= bestBrHit.halfWidth);
      const inBrInterior = Boolean(bestBrHit && bestBrHit.dist <= bestBrHit.wallOffset);
      const inBrWall = Boolean(bestBrHit && !inBrInterior && bestBrHit.dist <= bestBrHit.wallOffset + wallThick);

      let sType = SURFACE_TYPES.OUT_OF_BOUNDS;
      let visRGB = null;
      if (inMainRoad) {
        sType = (mainHit.param < startFinishParamHalfAll || mainHit.param > 1 - startFinishParamHalfAll)
          ? SURFACE_TYPES.START_FINISH
          : roadSurface;
      } else if (inBrRoad) {
        const sampled = sampleTerrainMixPixel(bestBrHit.terrainMix, x, y);
        sType = sampled.surfaceType;
        visRGB = sampled.visualRGB;
      } else if (inMainInterior || inBrInterior) {
        const shoulderHit = inMainInterior ? mainHit : bestBrHit;
        const shoulder = sampleShoulderMixPixel(shoulderHit.terrainMix, x, y);
        sType = shoulder.surfaceType;
        visRGB = shoulder.visualRGB;
        const roadEdgeT = clamp((shoulderHit.dist - shoulderHit.halfWidth) / 6, 0, 1);
        if (roadEdgeT < 1) {
          const roadVis = inMainInterior
            ? sampleVisualTextureRGB(roadSurface, x, y)
            : sampleTerrainMixPixel(shoulderHit.terrainMix, x, y).visualRGB;
          visRGB = [
            clamp(Math.round(roadVis[0] + (visRGB[0] - roadVis[0]) * roadEdgeT), 0, 255),
            clamp(Math.round(roadVis[1] + (visRGB[1] - roadVis[1]) * roadEdgeT), 0, 255),
            clamp(Math.round(roadVis[2] + (visRGB[2] - roadVis[2]) * roadEdgeT), 0, 255),
          ];
        }
      } else if (addWalls && (inMainWall || inBrWall)) {
        sType = SURFACE_TYPES.WALL;
      }

      const sRGB = SURFACE_COLORS[sType] || SURFACE_COLORS.OUT_OF_BOUNDS;
      const [vr, vg, vb] = visRGB || sampleVisualTextureRGB(sType, x, y);
      const idx = (row + x) * 4;
      surfData[idx] = sRGB[0];
      surfData[idx + 1] = sRGB[1];
      surfData[idx + 2] = sRGB[2];
      surfData[idx + 3] = 255;

      mapData[idx] = vr;
      mapData[idx + 1] = vg;
      mapData[idx + 2] = vb;
      mapData[idx + 3] = 255;

      if (sType === SURFACE_TYPES.WALL && wallGround) {
        heightFloatAll[row + x] = clamp(wallGround[row + x] + wallRiseAll, 0, maxHAll);
        touchedHeightAll = true;
      }
    }
  }

  if (touchedHeightAll) {
    syncHeightFloatToImageData(state, 0, 0, w - 1, h - 1);
  }

  return enforceWallVisualOverrides(state, { x0: 0, y0: 0, x1: w - 1, y1: h - 1 });
}

/**
 * Stamp a single pit strip (by index in mapDef.pitStrips) onto the visual + surface layers.
 * Paints SURFACE_TYPES.PIT_STRIP on the surface layer on the visual layer: magenta/purple
 * stripes across the strip (perpendicular to its spline, so they turn with it) and white edge lines.
 */
export function stampPitStripToTrackLayers(state, pitIdx) {
  const { width: w, height: h, mapDef } = state;
  const pit = (mapDef && mapDef.pitStrips || [])[pitIdx];
  if (!pit) return { x0: 0, y0: 0, x1: 0, y1: 0 };

  const tStart = Number(pit.tStart) || 0;
  const tEnd = Number(pit.tEnd) || 0;
  const lateral = Number(pit.lateral) || 0;
  const halfWid = Math.max(2, Number(pit.halfWid) || 9);

  const branches = mapDef.branches || [];
  const isBranchPit =
    Number.isInteger(pit.branchIdx) &&
    pit.branchIdx >= 0 &&
    pit.branchIdx < branches.length;

  const pts = [];
  if (isBranchPit) {
    const br = branches[pit.branchIdx];
    const bPts = buildBranchSpline(br.points || [], 48, {
      halfWidth: br.halfWidth ?? 26,
      wallOffset: br.wallOffset ?? 44,
      terrainMix: getBranchTerrainMix(br),
    });
    if (bPts.length < 2) return { x0: 0, y0: 0, x1: 0, y1: 0 };
    const u0 = clamp(tStart, 0, 1);
    const u1 = clamp(tEnd, 0, 1);
    const span = Math.abs(u1 - u0);
    if (span <= 1e-4) return { x0: 0, y0: 0, x1: 0, y1: 0 };
    const steps = Math.max(24, Math.ceil(span * 360));
    const sampleBranchU = (uTarget) => {
      let lo = 0;
      let hi = bPts.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (bPts[mid].u < uTarget) lo = mid + 1;
        else hi = mid;
      }
      return bPts[lo];
    };
    for (let i = 0; i <= steps; i++) {
      const pt = sampleBranchU(u0 + ((u1 - u0) * i) / steps);
      pts.push({
        x: pt.x + pt.nx * lateral,
        y: pt.y + pt.ny * lateral,
        halfWidth: halfWid,
        wallOffset: halfWid,
        terrainMix: 0,
      });
    }
  } else {
    const spline = buildTrackSpline(48, mapDef);
    if (spline.length < 2) return { x0: 0, y0: 0, x1: 0, y1: 0 };
    const span = tEnd >= tStart ? (tEnd - tStart) : (1 - tStart + tEnd);
    if (span <= 1e-4) return { x0: 0, y0: 0, x1: 0, y1: 0 };
    const steps = Math.max(24, Math.ceil(span * 480));
    for (let i = 0; i <= steps; i++) {
      const pt = sampleSplineAtT(spline, tStart + (span * i) / steps);
      pts.push({
        x: pt.x + pt.nx * lateral,
        y: pt.y + pt.ny * lateral,
        halfWidth: halfWid,
        wallOffset: halfWid,
        terrainMix: 0,
      });
    }
  }

  const segs = buildSplineSegments(pts, false, halfWid, halfWid, 0, 0).filter((s) => s.invLen2 > 0);
  if (segs.length === 0) return { x0: 0, y0: 0, x1: 0, y1: 0 };
  const firstSeg = segs[0];
  const lastSeg = segs[segs.length - 1];

  // Distance along the strip, carried on straight past both ends so the rounded caps keep striping.
  const stripArcAt = (hit, x, y) => {
    const s = hit.arcLen <= firstSeg.arcA ? firstSeg : (hit.arcLen >= lastSeg.arcB ? lastSeg : null);
    if (!s) return hit.arcLen;
    return hit.arcLen + ((x - hit.cx) * s.vx + (y - hit.cy) * s.vy) * Math.sqrt(s.invLen2);
  };

  let minX = w - 1;
  let minY = h - 1;
  let maxX = 0;
  let maxY = 0;
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    if (s.minX < minX) minX = s.minX;
    if (s.minY < minY) minY = s.minY;
    if (s.maxX > maxX) maxX = s.maxX;
    if (s.maxY > maxY) maxY = s.maxY;
  }
  const x0 = clamp(Math.floor(minX), 0, w - 1);
  const y0 = clamp(Math.floor(minY), 0, h - 1);
  const x1 = clamp(Math.ceil(maxX), 0, w - 1);
  const y1 = clamp(Math.ceil(maxY), 0, h - 1);

  const surfData = state.surfaceImageData.data;
  const mapData = state.mapImageData.data;
  const sRGB = SURFACE_COLORS.PIT_STRIP;

  for (let y = y0; y <= y1; y++) {
    const row = y * w;
    for (let x = x0; x <= x1; x++) {
      const hit = closestOnSegments(segs, x, y);
      if (!hit || hit.dist > halfWid) continue;

      const idx = (row + x) * 4;
      surfData[idx] = sRGB[0];
      surfData[idx + 1] = sRGB[1];
      surfData[idx + 2] = sRGB[2];
      surfData[idx + 3] = 255;

      let rgb = PIT_EDGE_RGB;
      if (hit.dist <= halfWid - PIT_EDGE_WIDTH) {
        const stripe = Math.floor(stripArcAt(hit, x, y) / PIT_STRIPE_LEN);
        rgb = (stripe & 1) === 0 ? PIT_STRIPE_LIGHT : PIT_STRIPE_DARK;
      }
      const [vr, vg, vb] = rgb;
      mapData[idx] = vr;
      mapData[idx + 1] = vg;
      mapData[idx + 2] = vb;
      mapData[idx + 3] = 255;
    }
  }

  return { x0, y0, x1, y1 };
}
