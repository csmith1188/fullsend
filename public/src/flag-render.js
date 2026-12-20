// Flag pole drawing helpers shared by the WebGL renderer, the 2D canvas fallback and the map
// editor. Browser-side and render-only: nothing here affects the simulation, so the wave can
// be tuned freely without touching the compat hash (flag-poles.js holds the rules).

import { createImageLibrary } from './structure-textures.js';

const flagImages = createImageLibrary('assets/flags/');

/** Map editor serves flag images from another folder URL. */
export function setFlagImageBaseUrl(url) {
  flagImages.setBaseUrl(url);
}
export function getFlagImageUrl(name) {
  return flagImages.getUrl(name);
}
export function getFlagImageVersion() {
  return flagImages.getVersion();
}
export function invalidateFlagImage(name) {
  flagImages.invalidate(name);
}
/** { image, loaded, failed, ... }; starts loading on first request. */
export function getFlagImage(name) {
  return flagImages.get(name);
}

/** Vertical strips the cloth is cut into (one quad each). */
export const FLAG_STRIPS = 14;
/** Visual pole radius (world units), finial ball radius and gap from the pole top to the flag. */
export const FLAG_POLE_VISUAL_RADIUS = 0.42;
export const FLAG_FINIAL_RADIUS = 0.75;
/** Height / length of a US flag, used until the image has loaded. */
const DEFAULT_ASPECT = 10 / 19;

/** Height / length of the flag image (clamped so odd uploads still look like a flag). */
export function flagAspect(entry) {
  const img = entry && entry.loaded ? entry.image : null;
  const w = img ? img.naturalWidth || img.width : 0;
  const h = img ? img.naturalHeight || img.height : 0;
  if (!w || !h) return DEFAULT_ASPECT;
  return Math.max(0.3, Math.min(1.2, h / w));
}

function makePoints() {
  const pts = [];
  for (let k = 0; k <= FLAG_STRIPS; k++) pts.push({ x: 0, y: 0, zTop: 0, zBot: 0, u: 0, shade: 1 });
  return pts;
}

/**
 * World-space cloth edge for `pole` at `timeSec`: FLAG_STRIPS + 1 vertical edges from the
 * hoist (u = 0, on the pole) to the fly end (u = 1). A travelling wave runs out from the
 * pole with growing amplitude; `shade` darkens the faces turned away from the light.
 * Reuses `out` (from a previous call) to avoid per-frame allocation.
 */
export function computeFlagCloth(pole, timeSec, aspect = DEFAULT_ASPECT, out = null) {
  const pts = out || makePoints();
  const L = pole.flagLength;
  const H = L * aspect;
  const dirX = Math.cos(pole.heading);
  const dirY = Math.sin(pole.heading);
  const perpX = -dirY;
  const perpY = dirX;
  const seed = pole.seed || 0;
  const top = pole.groundZ + pole.height - FLAG_FINIAL_RADIUS * 1.6;
  // Slow gusts swell and calm the wave
  const gust = 0.8 + 0.2 * Math.sin(timeSec * 0.63 + seed * 1.7) + 0.08 * Math.sin(timeSec * 1.9 + seed);
  const amp = H * 0.2 * gust;
  const speed = 5.4 + 0.8 * Math.sin(seed);
  for (let k = 0; k <= FLAG_STRIPS; k++) {
    const t = k / FLAG_STRIPS;
    const phase = timeSec * speed - t * 7.2 + seed;
    const reach = Math.sqrt(t); // held still at the hoist, free at the fly
    const s = Math.sin(phase);
    const c = Math.cos(phase);
    const lat = amp * reach * s;
    // Rippling shortens the cloth a little along the wind
    const along = t * L * (1 - 0.05 * gust);
    const p = pts[k];
    p.x = pole.x + dirX * along + perpX * lat;
    p.y = pole.y + dirY * along + perpY * lat;
    const dz = -H * 0.07 * t * t + H * 0.045 * reach * Math.sin(phase * 0.85 + 1.3);
    p.zTop = top + dz;
    p.zBot = top + dz - H * (1 - 0.05 * t * gust);
    p.u = t;
    p.shade = Math.max(0.62, Math.min(1.08, 0.9 - 0.24 * c * (0.35 + 0.65 * reach)));
  }
  return pts;
}
