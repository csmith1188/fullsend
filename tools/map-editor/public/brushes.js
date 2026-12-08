// Brush, texture synthesis, mud, scenery, and heightmap sculpting/gradient engines
// for the Full Send Standalone Map Editor.

import {
  SURFACE_COLORS,
  SURFACE_TYPES,
  SCENERY_COLORS,
  SCENERY_TYPES,
  buildTrackSpline,
  buildBranchSpline,
} from '/shared/track-data.js';

export const SURFACE_PALETTE = [
  { type: SURFACE_TYPES.PAVEMENT, label: 'Pavement', color: '#4040ff', rgb: SURFACE_COLORS.PAVEMENT },
  { type: SURFACE_TYPES.DIRT, label: 'Dirt', color: '#ffaa00', rgb: SURFACE_COLORS.DIRT },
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

// Deterministic hash noise matching tools/generate-assets.mjs
export function hash2(x, y) {
  let h = (x * 374761393 + y * 668265263) ^ 0x5bf03635;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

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
      const band = (((x >> 2) ^ (y >> 2)) & 1) === 0;
      r = band ? 235 : 195;
      g = band ? 60 : 215;
      b = band ? 215 : 245;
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
 * Paint or erase rain mud layer (`*-mud.png`).
 * Track.getSurfaceAt checks `mudData[idx + 3] > 128`.
 */
export function paintMudDab(state, cx, cy, opts) {
  const { width: w, height: h } = state;
  const radius = Math.max(1, opts.radius || 18);
  const erase = Boolean(opts.erase);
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

/**
 * Sync Float32Array height buffer (in 0..maxHeight world units) to grayscale ImageData (0..255)
 * for a given dirty rect.
 */
export function syncHeightFloatToImageData(state, x0, y0, x1, y1) {
  const { width: w, height: h, heightFloat, heightImageData } = state;
  const maxH = state.mapDef.maxHeight || 44;
  const invMax = 255 / Math.max(1, maxH);
  const data = heightImageData.data;

  const cx0 = Math.max(0, x0 | 0);
  const cy0 = Math.max(0, y0 | 0);
  const cx1 = Math.min(w - 1, x1 | 0);
  const cy1 = Math.min(h - 1, y1 | 0);

  for (let y = cy0; y <= cy1; y++) {
    const row = y * w;
    for (let x = cx0; x <= cx1; x++) {
      const g = clamp(Math.round(heightFloat[row + x] * invMax), 0, 255);
      const idx = (row + x) * 4;
      data[idx] = g;
      data[idx + 1] = g;
      data[idx + 2] = g;
      data[idx + 3] = 255;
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

/**
 * Sculpt heightmap with raise, lower, flatten, or blend/smooth brush.
 */
export function paintHeightDab(state, cx, cy, opts) {
  const { width: w, height: h, heightFloat } = state;
  const surfData = state.surfaceImageData ? state.surfaceImageData.data : null;
  const maxH = state.mapDef.maxHeight || 44;
  const radius = Math.max(2, opts.radius || 28);
  const strength = clamp(opts.strength ?? 0.35, 0.02, 2.0);
  const mode = opts.mode || 'raise'; // 'raise' | 'lower' | 'flatten' | 'smooth'
  const targetHeight = clamp(opts.targetHeight ?? 12, 0, maxH);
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
  } else {
    const deltaScale = (mode === 'lower' ? -1 : 1) * strength * (maxH * 0.032);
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
 */
export function renderHeightHeatmap(state, targetImageData, showContours = true) {
  const { width: w, height: h, heightFloat } = state;
  const maxH = Math.max(1, state.mapDef.maxHeight || 44);
  const dst = targetImageData.data;

  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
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
        const step = maxH / 14;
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

/**
 * Helper: stamp the current mapDef spline + branches + walls onto surface & visual map layers.
 * Useful when starting a brand-new custom map from a spline.
 */
export function stampSplineToTrackLayers(state, roadSurface = SURFACE_TYPES.PAVEMENT) {
  const { width: w, height: h, mapDef } = state;
  const halfW = mapDef.trackHalfWidth || 46;
  const wallOff = mapDef.wallOffset || 76;
  const wallThick = 9;

  const spline = buildTrackSpline(28, mapDef);
  const branches = (mapDef.branches || []).map((b) => ({
    def: b,
    pts: buildBranchSpline(b.points || [], 20),
  }));

  const surfData = state.surfaceImageData.data;
  const mapData = state.mapImageData.data;

  // Stamp outer walls, shoulders, roads, and start/finish line using simple distance queries
  const step = 1;
  for (let y = 0; y < h; y += step) {
    const row = y * w;
    for (let x = 0; x < w; x += step) {
      let minDist2 = Infinity;
      let bestIdx = 0;
      for (let i = 0; i < spline.length; i += 2) {
        const p = spline[i];
        const dx = x - p.x;
        const dy = y - p.y;
        const d2 = dx * dx + dy * dy;
        if (d2 < minDist2) {
          minDist2 = d2;
          bestIdx = i;
        }
      }
      const dist = Math.sqrt(minDist2);
      const sp = spline[bestIdx];

      let bestBrDist = Infinity;
      let bestBr = null;
      for (const br of branches) {
        for (let i = 0; i < br.pts.length; i += 2) {
          const p = br.pts[i];
          const d = Math.hypot(x - p.x, y - p.y);
          if (d < bestBrDist) {
            bestBrDist = d;
            bestBr = br;
          }
        }
      }

      const inMainRoad = dist <= halfW;
      const inMainInterior = dist <= wallOff;
      const inMainWall = !inMainInterior && dist <= wallOff + wallThick;

      const inBrRoad = bestBr && bestBrDist <= (bestBr.def.halfWidth || 26);
      const inBrInterior = bestBr && bestBrDist <= (bestBr.def.wallOffset || 44);
      const inBrWall = bestBr && !inBrInterior && bestBrDist <= (bestBr.def.wallOffset || 44) + wallThick;

      let sType = SURFACE_TYPES.OUT_OF_BOUNDS;
      if (inMainRoad) {
        sType = (sp.t < 0.008 || sp.t > 0.992) ? SURFACE_TYPES.START_FINISH : roadSurface;
      } else if (inBrRoad) {
        sType = bestBr.def.surface === 'PAVEMENT' ? SURFACE_TYPES.PAVEMENT : SURFACE_TYPES.DIRT;
      } else if (inMainInterior || inBrInterior) {
        sType = SURFACE_TYPES.GRASS;
      } else if (inMainWall || inBrWall) {
        sType = SURFACE_TYPES.WALL;
      }

      const sRGB = SURFACE_COLORS[sType] || SURFACE_COLORS.OUT_OF_BOUNDS;
      const [vr, vg, vb] = sampleVisualTextureRGB(sType, x, y);
      const idx = (row + x) * 4;
      surfData[idx] = sRGB[0];
      surfData[idx + 1] = sRGB[1];
      surfData[idx + 2] = sRGB[2];
      surfData[idx + 3] = 255;

      mapData[idx] = vr;
      mapData[idx + 1] = vg;
      mapData[idx + 2] = vb;
      mapData[idx + 3] = 255;
    }
  }

  return enforceWallVisualOverrides(state, { x0: 0, y0: 0, x1: w - 1, y1: h - 1 });
}
