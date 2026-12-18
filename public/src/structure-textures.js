// Browser-only loader/cache for structure texture images (public/assets/structures/*).
// Shared by the WebGL renderer, the 2D canvas fallback renderer and the map editor.

let baseUrl = 'assets/structures/';
let version = 0;
const cache = new Map(); // fileName -> entry

/** Override where texture files are fetched from (map editor serves them elsewhere). */
export function setStructureTextureBaseUrl(url) {
  const next = String(url || '').replace(/\/?$/, '/');
  if (next === baseUrl) return;
  baseUrl = next;
  cache.clear();
  version++;
}

export function getStructureTextureUrl(name) {
  return `${baseUrl}${encodeURIComponent(name)}`;
}

/** Bumped whenever any texture finishes loading or the cache is reset. */
export function getStructureTextureVersion() {
  return version;
}

/** Forget a cached texture so the next request reloads it (e.g. after an upload overwrote it). */
export function invalidateStructureTexture(name) {
  if (cache.delete(name)) version++;
}

/**
 * Returns { name, image, loaded, failed, pixels:{width,height,data}|null }.
 * Starts loading on first request; `loaded` flips to true asynchronously.
 */
export function getStructureTexture(name) {
  if (!name) return null;
  let entry = cache.get(name);
  if (entry) return entry;
  entry = { name, image: null, loaded: false, failed: false, pixels: null, avg: [150, 150, 150] };
  cache.set(name, entry);
  if (typeof Image === 'undefined') return entry;
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.onload = () => {
    entry.image = img;
    entry.loaded = true;
    version++;
  };
  img.onerror = () => {
    entry.failed = true;
    version++;
  };
  img.src = `${getStructureTextureUrl(name)}?v=${Date.now()}`;
  return entry;
}

/** Lazily decoded RGBA pixels for CPU sampling (2D fallback renderer). */
export function getStructureTexturePixels(entry) {
  if (!entry || !entry.loaded || !entry.image) return null;
  if (entry.pixels) return entry.pixels;
  try {
    const w = entry.image.naturalWidth || entry.image.width;
    const h = entry.image.naturalHeight || entry.image.height;
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const cx = c.getContext('2d', { willReadFrequently: true });
    cx.drawImage(entry.image, 0, 0);
    const data = cx.getImageData(0, 0, w, h).data;
    let r = 0;
    let g = 0;
    let b = 0;
    const n = w * h;
    for (let i = 0; i < data.length; i += 4) {
      r += data[i];
      g += data[i + 1];
      b += data[i + 2];
    }
    entry.avg = n ? [r / n, g / n, b / n] : entry.avg;
    entry.pixels = { width: w, height: h, data };
  } catch {
    entry.pixels = null;
  }
  return entry.pixels;
}
