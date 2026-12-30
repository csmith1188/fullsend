// Render-only weather recolor for the track color map. Not a rule module.
// Snow covers grass, out-of-bounds grass, mud, and the spawned mud overlay. A snow storm paints every non-wall pixel as bright snow.
// Hell tints the ground red.

import { SURFACE_TYPES } from './track-data.js';
import { isMudPixel } from './flood-water.js';

function surfaceAtPixel(surfaceData, width, height, x, y) {
  if (!surfaceData || x < 0 || y < 0 || x >= width || y >= height) return SURFACE_TYPES.OUT_OF_BOUNDS;
  const idx = (y * width + x) * 4;
  const r = surfaceData[idx];
  const g = surfaceData[idx + 1];
  const b = surfaceData[idx + 2];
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

function mix(a, b, t) {
  return Math.round(a + (b - a) * t);
}

/**
 * Repeatable 0..1 value for drop/flake n. The bits are fully mixed: a plain multiply and modulo puts
 * the drops on a lattice, which shows as strips of rain at some view sizes (worst at 4:3).
 */
export function scatter01(n) {
  let h = Math.imul(n + 1, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

const snowSheetCache = new WeakMap();

/**
 * Copy of trackMap with weather recolor. Returns the original map when weather does not recolor.
 * trackSurface is the surface PNG pixel buffer ({ width, height, data }).
 */
export function tintTrackMapForWeather(trackMap, trackSurface, weatherId, trackMud = null) {
  if (!trackMap || !trackMap.data) return trackMap;
  if (weatherId !== 'snow' && weatherId !== 'snowstorm' && weatherId !== 'hell') return trackMap;
  const width = trackMap.width;
  const height = trackMap.height;
  const src = trackMap.data;
  const data = new Uint8ClampedArray(src.length);
  data.set(src);
  const surfaceData = trackSurface && trackSurface.data ? trackSurface.data : null;
  const sw = trackSurface ? trackSurface.width : width;
  const sh = trackSurface ? trackSurface.height : height;
  const mudData = trackMud && trackMud.data ? trackMud.data : null;
  const mudW = trackMud ? trackMud.width : 0;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const surf = surfaceData ? surfaceAtPixel(surfaceData, sw, sh, x, y) : SURFACE_TYPES.OFFROAD;
      if (weatherId === 'hell') {
        data[i] = Math.min(255, Math.round(src[i] * 0.55 + 150));
        data[i + 1] = Math.round(src[i + 1] * 0.22);
        data[i + 2] = Math.round(src[i + 2] * 0.18);
        continue;
      }
      if (surf === SURFACE_TYPES.WALL) continue;
      if (weatherId === 'snowstorm') {
        const lum = src[i] * 0.3 + src[i + 1] * 0.5 + src[i + 2] * 0.2;
        data[i] = mix(242, 255, lum / 255);
        data[i + 1] = mix(246, 255, lum / 255);
        data[i + 2] = mix(248, 255, lum / 255);
        continue;
      }
      const grassy = surf === SURFACE_TYPES.GRASS
        || (surf === SURFACE_TYPES.OUT_OF_BOUNDS && src[i + 1] > src[i] && src[i + 1] > src[i + 2]);
      const overlay = Boolean(mudData && x < mudW && y < trackMud.height && isMudPixel(mudData, i));
      const muddy = surf === SURFACE_TYPES.MUD || overlay;
      if (!grassy && !muddy) continue;
      const t = grassy || overlay ? 0.94 : 0.82;
      data[i] = mix(src[i], 252, t);
      data[i + 1] = mix(src[i + 1], 254, t);
      data[i + 2] = mix(src[i + 2], 255, t);
    }
  }
  return { width, height, data, canvas: null };
}

function snowCoverPixels(data, weatherId) {
  const foliage = weatherId === 'snowstorm' ? 0.86 : 0.74;
  const dust = weatherId === 'snowstorm' ? 0.42 : 0.28;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 8) continue;
    const green = data[i + 1] > data[i] + 8 && data[i + 1] > data[i + 2] + 4;
    const t = green ? foliage : dust;
    data[i] = mix(data[i], 246, t);
    data[i + 1] = mix(data[i + 1], 250, t);
    data[i + 2] = mix(data[i + 2], 255, t);
  }
}

/** Snow-covered copy of a scenery sprite sheet. Clear weather returns the original sheet. */
export function snowCoverSheet(sheet, weatherId) {
  if (!sheet || !sheet.canvas) return sheet;
  if (weatherId !== 'snow' && weatherId !== 'snowstorm') return sheet;
  if (typeof document === 'undefined') return sheet;
  let byWeather = snowSheetCache.get(sheet);
  if (!byWeather) {
    byWeather = Object.create(null);
    snowSheetCache.set(sheet, byWeather);
  }
  if (byWeather[weatherId]) return byWeather[weatherId];
  const src = sheet.canvas;
  const canvas = document.createElement('canvas');
  canvas.width = src.width;
  canvas.height = src.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(src, 0, 0);
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  snowCoverPixels(img.data, weatherId);
  ctx.putImageData(img, 0, 0);
  const covered = { ...sheet, canvas };
  byWeather[weatherId] = covered;
  return covered;
}
