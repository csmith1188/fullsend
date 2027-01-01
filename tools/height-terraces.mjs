// Terraces in 16-bit heightmaps: find them and smooth them out.
//
// A heightmap first painted in 8 bits and then flagged `heightEncoding: 'rg16'` still climbs in steps
// of maxHeight / 255 (0.94 wu on Titan Serpent). The sim reads an rg16 map as exact, so it feels
// every step as a bump, a bottom-out or a small wall. Such a pixel is easy to spot: its 16-bit value
// is a multiple of 257 (the old level in both bytes).
//
// smoothTerraces() rebuilds the slope between the steps. A terrace pixel only ever moves within half
// an old level, i.e. within the rounding error of the 8-bit save, so lips, walls and ramps stay where
// they are. Pixels with real 16-bit heights never move.
import { maxHeightOf } from '../public/src/height-codec.js';

/** 16-bit value of one 8-bit level. */
export const LEVEL_16 = 257;

// Smoothed heights are rounded to this many 16-bit steps (0.03 wu on the tallest map, far below every
// terrain deadband). The full 16 bits would be noise that makes the PNGs twice as large.
export const SMOOTH_GRAIN_16 = 8;

/** 16-bit values of an rg16 height PNG's RGBA bytes. */
export function rg16Values(rgba) {
  const out = new Uint16Array(rgba.length / 4);
  for (let i = 0; i < out.length; i++) out[i] = rgba[i * 4] * 256 + rgba[i * 4 + 1];
  return out;
}

/** Share of pixels (0..1) sitting exactly on an old 8-bit level. About 1/257 on a real 16-bit map. */
export function terraceShare(values16) {
  let n = 0;
  for (let i = 0; i < values16.length; i++) if (values16[i] % LEVEL_16 === 0) n++;
  return n / values16.length;
}

/** Height of one old 8-bit level of this map, in world units. */
export function terraceStep(mapDef) {
  return maxHeightOf(mapDef) / 255;
}

// Distances (px) the slope is averaged over, widest first: wide passes turn long terraces on gentle
// grades into ramps, narrow ones round off what is left.
const PASSES = [64, 48, 32, 24, 16, 12, 8, 6, 4, 3, 2, 1];
const CYCLES = 3;
const FINISH_PASSES = 12;
// A pair of pixels either side is used only if it lies within this many levels of a straight line
// through the middle one. Rounding alone reaches 2; more than that is a real edge and is left alone.
const LINE_TOLERANCE = 1;

/**
 * @param {Uint16Array} values16 rg16 heights
 * @returns {Uint16Array} the same map with the terraces turned into slopes
 */
export function smoothTerraces(values16, width, height) {
  const n = width * height;
  const base = new Float32Array(n);
  const terrace = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    base[i] = values16[i] / LEVEL_16;
    terrace[i] = values16[i] % LEVEL_16 === 0 ? 1 : 0;
  }
  let cur = Float32Array.from(base);
  let next = Float32Array.from(base);
  const pass = (d) => {
    const row = d * width;
    for (let y = 0; y < height; y++) {
      const inY = y >= d && y < height - d;
      for (let x = 0; x < width; x++) {
        const i = y * width + x;
        const c = cur[i];
        if (!terrace[i]) continue;
        const inX = x >= d && x < width - d;
        let sum = c;
        let count = 1;
        if (inX) {
          const m = (cur[i - d] + cur[i + d]) * 0.5;
          if (Math.abs(m - c) <= LINE_TOLERANCE) { sum += m; count++; }
        }
        if (inY) {
          const m = (cur[i - row] + cur[i + row]) * 0.5;
          if (Math.abs(m - c) <= LINE_TOLERANCE) { sum += m; count++; }
        }
        if (inX && inY) {
          const a = (cur[i - row - d] + cur[i + row + d]) * 0.5;
          if (Math.abs(a - c) <= LINE_TOLERANCE) { sum += a; count++; }
          const b = (cur[i - row + d] + cur[i + row - d]) * 0.5;
          if (Math.abs(b - c) <= LINE_TOLERANCE) { sum += b; count++; }
        }
        const v = sum / count;
        const q = base[i];
        next[i] = v < q - 0.5 ? q - 0.5 : v > q + 0.5 ? q + 0.5 : v;
      }
    }
    const t = cur;
    cur = next;
    next = t;
  };
  for (let c = 0; c < CYCLES; c++) for (const d of PASSES) pass(d);
  for (let k = 0; k < FINISH_PASSES; k++) pass(1);

  const out = new Uint16Array(n);
  for (let i = 0; i < n; i++) {
    out[i] = terrace[i] ? Math.max(0, Math.min(65535, Math.round((cur[i] * LEVEL_16) / SMOOTH_GRAIN_16) * SMOOTH_GRAIN_16)) : values16[i];
  }
  return out;
}
