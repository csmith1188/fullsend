// Flood water: blue pixels painted in the mud layer (`*-mud.png`).
//
// They hold water only in a storm, and the same water frozen in a snow storm. In every other
// weather the painted area is plain ground, never mud. Each connected area levels itself like a
// scenery water pool (Track._extractScenery): a flat plane at the lowest ground along its rim.
// A rule module (in the compat hash), shared by the game, the server and the map editor.
// Isomorphic: no DOM access.

export const FLOOD_WATER_COLOR = Object.freeze([30, 144, 255]);

/** Smallest painted area that holds water, the same as a scenery water pool. */
const MIN_FLOOD_PIXELS = 4;

/** Is the mud-layer pixel at byte offset `i` flood water? */
export function isFloodPixel(mudData, i) {
  return mudData[i + 3] > 128
    && mudData[i] < 90
    && mudData[i + 1] > 90 && mudData[i + 1] < 210
    && mudData[i + 2] > 185;
}

/** Is the mud-layer pixel at byte offset `i` mud (painted, and not flood water)? */
export function isMudPixel(mudData, i) {
  return mudData[i + 3] > 128 && !isFloodPixel(mudData, i);
}

/** Weathers in which painted flood water is there (liquid in a storm, ice in a snow storm). */
export function weatherHasFlood(weatherId) {
  return weatherId === 'storm' || weatherId === 'snowstorm';
}

/**
 * Water level per pixel (-1 = none) with the flood water added to `baseLevels`, the scenery pools
 * (may be null). Returns null when the layer has no flood water. `heightAt(index, x, y)` is the raw
 * terrain. Where a flood meets a scenery pool, the pool's surface counts as the ground at the rim,
 * so the flood does not drain into it.
 */
export function buildFloodLevelMap(mudData, w, h, heightAt, baseLevels = null) {
  const total = w * h;
  if (!mudData || mudData.length < total * 4) return null;
  let levels = null;
  let visited = null;
  const queue = [];
  const groundAt = (idx, x, y) => {
    const ground = heightAt(idx, x, y);
    return baseLevels && baseLevels[idx] > ground ? baseLevels[idx] : ground;
  };

  for (let start = 0; start < total; start++) {
    if (!isFloodPixel(mudData, start * 4) || (visited && visited[start])) continue;
    if (!visited) visited = new Uint8Array(total);
    visited[start] = 1;
    queue.length = 0;
    queue.push(start);
    let level = Infinity;

    const visit = (n, x, y) => {
      if (isFloodPixel(mudData, n * 4)) {
        if (!visited[n]) {
          visited[n] = 1;
          queue.push(n);
        }
        return false;
      }
      level = Math.min(level, groundAt(n, x, y));
      return true;
    };

    for (let head = 0; head < queue.length; head++) {
      const cur = queue[head];
      const x = cur % w;
      const y = (cur - x) / w;
      let rim = false;
      if (x === 0 || visit(cur - 1, x - 1, y)) rim = true;
      if (x === w - 1 || visit(cur + 1, x + 1, y)) rim = true;
      if (y === 0 || visit(cur - w, x, y - 1)) rim = true;
      if (y === h - 1 || visit(cur + w, x, y + 1)) rim = true;
      if (rim) level = Math.min(level, groundAt(cur, x, y));
    }

    if (queue.length < MIN_FLOOD_PIXELS) continue;
    if (!levels) {
      levels = new Float32Array(total).fill(-1);
      if (baseLevels) levels.set(baseLevels);
    }
    for (const idx of queue) {
      if (level > levels[idx]) levels[idx] = level;
    }
  }
  return levels;
}
