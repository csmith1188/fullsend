// Browser-only loader/cache for texture images: structure textures (public/assets/structures/*)
// and, through createImageLibrary, flag images (flag-render.js).
// Shared by the WebGL renderer, the 2D canvas fallback renderer and the map editor.

/**
 * An image cache rooted at one folder URL. Every entry is
 * { name, image, loaded, failed, pixels:{width,height,data}|null, avg }.
 */
export function createImageLibrary(defaultBase) {
  let baseUrl = defaultBase;
  let version = 0;
  const cache = new Map(); // fileName -> entry

  const lib = {
    /** Override where files are fetched from (map editor serves them elsewhere). */
    setBaseUrl(url) {
      const next = String(url || '').replace(/\/?$/, '/');
      if (next === baseUrl) return;
      baseUrl = next;
      cache.clear();
      version++;
    },
    getUrl(name) {
      return `${baseUrl}${encodeURIComponent(name)}`;
    },
    /** Bumped whenever any image finishes loading or the cache is reset. */
    getVersion() {
      return version;
    },
    /** Forget a cached image so the next request reloads it (e.g. after an upload overwrote it). */
    invalidate(name) {
      if (cache.delete(name)) version++;
    },
    /** Starts loading on first request; `loaded` flips to true asynchronously. */
    get(name) {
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
      img.src = `${lib.getUrl(name)}?v=${Date.now()}`;
      return entry;
    },
    /** Lazily decoded RGBA pixels for CPU sampling (2D fallback renderer). */
    getPixels(entry) {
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
    },
  };
  return lib;
}

const structureLib = createImageLibrary('assets/structures/');

/** Override where texture files are fetched from (map editor serves them elsewhere). */
export function setStructureTextureBaseUrl(url) {
  structureLib.setBaseUrl(url);
}

export function getStructureTextureUrl(name) {
  return structureLib.getUrl(name);
}

/** Bumped whenever any texture finishes loading or the cache is reset. */
export function getStructureTextureVersion() {
  return structureLib.getVersion();
}

/** Forget a cached texture so the next request reloads it (e.g. after an upload overwrote it). */
export function invalidateStructureTexture(name) {
  structureLib.invalidate(name);
}

/**
 * Returns { name, image, loaded, failed, pixels:{width,height,data}|null }.
 * Starts loading on first request; `loaded` flips to true asynchronously.
 */
export function getStructureTexture(name) {
  return structureLib.get(name);
}

/** Lazily decoded RGBA pixels for CPU sampling (2D fallback renderer). */
export function getStructureTexturePixels(entry) {
  return structureLib.getPixels(entry);
}
