// Browser-only parallax sky layers from public/assets/sky/fullsend-v2-{day|night}-{layer}.png.
// Clear/night use the art directly; rain/hell are color-graded storm variants of day/night.
// Shared by the WebGL renderer and the 2D canvas fallback renderer.

export const SKY_STRIP_W = 960;
export const SKY_STRIP_H = 136;

/** Back-to-front draw order with horizontal scroll rate (1.0 = locked to camera yaw). */
export const SKY_LAYERS = [
  { id: 'sky', parallax: 1.5 },
  { id: 'mountains', parallax: 1.2 },
  { id: 'trees', parallax: 1.0 },
];

export const SKY_IMAGE_PATHS = ['day', 'night'].flatMap((time) =>
  SKY_LAYERS.map((layer) => `assets/sky/fullsend-v2-${time}-${layer.id}.png`)
);

// Sun/moon disk center in the sky layer.
const CELESTIAL_X = 211;
const CELESTIAL_Y = 33;
// Off-band blobs smaller than this are stars; larger ones are clouds.
const MIN_CLOUD_PIXELS = 40;

// Storm grades: saturation kept, then per-channel multiply.
const STORM_GRADES = {
  rain: { base: 'day', saturation: 0.3, mul: [0.38, 0.44, 0.52] },
  hell: { base: 'night', saturation: 0.35, mul: [0.34, 0.34, 0.4] },
};

let skyLayers = null;

/** { clear, rain, night, hell } -> { sky, mountains, trees (canvases), topColor: [r,g,b] }, or null. */
export function getSkyLayers() {
  return skyLayers;
}

function toCanvas(img) {
  const c = document.createElement('canvas');
  c.width = SKY_STRIP_W;
  c.height = SKY_STRIP_H;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(img, 0, 0, SKY_STRIP_W, SKY_STRIP_H);
  return c;
}

function rowColor(data, w, y) {
  const counts = new Map();
  let best = 0;
  let bestKey = 0;
  for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    const key = (data[i] << 16) | (data[i + 1] << 8) | data[i + 2];
    const n = (counts.get(key) || 0) + 1;
    counts.set(key, n);
    if (n > best) {
      best = n;
      bestKey = key;
    }
  }
  return [(bestKey >> 16) & 255, (bestKey >> 8) & 255, bestKey & 255];
}

/**
 * Overcast sky: paint the sun/moon and stars back to their row's band color, keeping clouds.
 * Anything off-band is grouped into 4-connected blobs (wrapping horizontally); the blob under
 * the sun/moon center and blobs too small to be clouds are erased.
 */
function clearCelestialBodies(canvas) {
  const w = SKY_STRIP_W;
  const h = SKY_STRIP_H;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  const bands = [];
  for (let y = 0; y < h; y++) bands.push(rowColor(d, w, y));
  const offBand = new Uint8Array(w * h);
  for (let p = 0; p < w * h; p++) {
    const band = bands[(p / w) | 0];
    const i = p * 4;
    offBand[p] = d[i] !== band[0] || d[i + 1] !== band[1] || d[i + 2] !== band[2] ? 1 : 0;
  }
  const celestialPx = CELESTIAL_Y * w + CELESTIAL_X;
  const seen = new Uint8Array(w * h);
  const stack = [];
  for (let start = 0; start < w * h; start++) {
    if (!offBand[start] || seen[start]) continue;
    const blob = [];
    let hasCelestial = false;
    seen[start] = 1;
    stack.push(start);
    while (stack.length) {
      const p = stack.pop();
      blob.push(p);
      if (p === celestialPx) hasCelestial = true;
      const x = p % w;
      const y = (p / w) | 0;
      const neighbors = [
        y * w + ((x + 1) % w),
        y * w + ((x + w - 1) % w),
        y > 0 ? p - w : -1,
        y < h - 1 ? p + w : -1,
      ];
      for (const n of neighbors) {
        if (n >= 0 && offBand[n] && !seen[n]) {
          seen[n] = 1;
          stack.push(n);
        }
      }
    }
    if (!hasCelestial && blob.length >= MIN_CLOUD_PIXELS) continue;
    for (const p of blob) {
      const band = bands[(p / w) | 0];
      const i = p * 4;
      d[i] = band[0];
      d[i + 1] = band[1];
      d[i + 2] = band[2];
    }
  }
  ctx.putImageData(img, 0, 0);
}

function gradeCanvas(canvas, grade) {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const img = ctx.getImageData(0, 0, SKY_STRIP_W, SKY_STRIP_H);
  const d = img.data;
  const s = grade.saturation;
  const [mr, mg, mb] = grade.mul;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] === 0) continue;
    const lum = d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114;
    d[i] = Math.round((lum + (d[i] - lum) * s) * mr);
    d[i + 1] = Math.round((lum + (d[i + 1] - lum) * s) * mg);
    d[i + 2] = Math.round((lum + (d[i + 2] - lum) * s) * mb);
  }
  ctx.putImageData(img, 0, 0);
}

function topRowColor(canvas) {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  return rowColor(ctx.getImageData(0, 0, SKY_STRIP_W, 1).data, SKY_STRIP_W, 0);
}

function buildVariant(images, time, grade = null) {
  const variant = {};
  for (const layer of SKY_LAYERS) {
    const c = toCanvas(images[time][layer.id]);
    if (grade) {
      if (layer.id === 'sky') clearCelestialBodies(c);
      gradeCanvas(c, grade);
    }
    variant[layer.id] = c;
  }
  variant.topColor = topRowColor(variant.sky);
  return variant;
}

/**
 * Build all weather variants from loaded images, in SKY_IMAGE_PATHS order.
 * Leaves the sky unset (renderers fall back to flat sky fills) if any image is missing.
 */
export function setSkyImages(imageList) {
  if (!imageList || imageList.length !== SKY_IMAGE_PATHS.length || imageList.some((img) => !img)) {
    skyLayers = null;
    return null;
  }
  const images = { day: {}, night: {} };
  SKY_IMAGE_PATHS.forEach((path, i) => {
    const [, time, layerId] = path.match(/-(day|night)-(\w+)\.png$/);
    images[time][layerId] = imageList[i];
  });
  skyLayers = {
    clear: buildVariant(images, 'day'),
    night: buildVariant(images, 'night'),
    rain: buildVariant(images, STORM_GRADES.rain.base, STORM_GRADES.rain),
    hell: buildVariant(images, STORM_GRADES.hell.base, STORM_GRADES.hell),
  };
  return skyLayers;
}

/** Sky color above the strip (shown when the horizon dips), crossfaded like the layers. */
export function skyTopColor(daySky, nightSky, nightAlpha) {
  const d = daySky.topColor;
  const n = nightSky.topColor;
  return [0, 1, 2].map((i) => Math.round(d[i] + (n[i] - d[i]) * nightAlpha));
}

/** Positive pixel offset of a layer for a (continuous, unwrapped) camera yaw. */
export function skyLayerScroll(cameraAngle, parallax) {
  const px = (cameraAngle / (Math.PI * 2)) * SKY_STRIP_W * parallax;
  return ((Math.floor(px) % SKY_STRIP_W) + SKY_STRIP_W) % SKY_STRIP_W;
}
