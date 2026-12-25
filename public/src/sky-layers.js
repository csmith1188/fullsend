// Browser-only parallax sky layers from public/assets/sky/.
// Clear uses the day art; night uses one of eight moon-phase sky strips.
// Rain uses fullsend-weather-rain.png as the celestial layer; rainy nights tint that
// same strip by moon phase. Storm uses fullsend-weather-storm.png the same way.
// Snow uses fullsend-weather-snow.png with snow-covered trees; a snow storm darkens that strip.
// Hell uses dedicated sky/mountains/foreground strips.
// On a dry Clear/Night sky, fullsend-aurora-overlay.png draws in front of the celestial layer.
// Shared by the WebGL renderer and the 2D canvas fallback renderer.

import { MOON_CYCLE_DAYS, MOON_PHASE_COUNT } from './career-calendar.js';

export const SKY_STRIP_W = 960;
export const SKY_STRIP_H = 136;

/** Back-to-front draw order with horizontal scroll rate (1.0 = locked to camera yaw). */
export const SKY_LAYERS = [
  { id: 'sky', parallax: 1.5 },
  { id: 'mountains', parallax: 1.2 },
  { id: 'trees', parallax: 1.0 },
];

/** Night sky strips in moonPhaseIndex order (full → waning → new → waxing). */
export const MOON_PHASE_SKY_PATHS = [
  'assets/sky/fullsend-night-00-full-sky.png',
  'assets/sky/fullsend-night-01-waning-gibbous-sky.png',
  'assets/sky/fullsend-night-02-third-quarter-sky.png',
  'assets/sky/fullsend-night-03-waning-crescent-sky.png',
  'assets/sky/fullsend-night-04-new-sky.png',
  'assets/sky/fullsend-night-05-waxing-crescent-sky.png',
  'assets/sky/fullsend-night-06-first-quarter-sky.png',
  'assets/sky/fullsend-night-07-waxing-gibbous-sky.png',
];

export const RAIN_SKY_PATH = 'assets/sky/fullsend-weather-rain.png';
export const STORM_SKY_PATH = 'assets/sky/fullsend-weather-storm.png';
export const SNOW_SKY_PATH = 'assets/sky/fullsend-weather-snow.png';

/** Hell parallax strips: celestial sky, mountains, then foreground (drawn in the trees slot). */
export const HELL_SKY_PATHS = [
  'assets/sky/fullsend-hell-sky.png',
  'assets/sky/fullsend-hell-mountains.png',
  'assets/sky/fullsend-hell-foreground.png',
];

export const AURORA_SKY_PATH = 'assets/sky/fullsend-aurora-overlay.png';
/** Aurora sits with the celestial sky strip. */
export const AURORA_PARALLAX = 1.5;

export const SKY_IMAGE_PATHS = [
  ...['day', 'night'].flatMap((time) =>
    SKY_LAYERS.map((layer) => `assets/sky/fullsend-v2-${time}-${layer.id}.png`)
  ),
  ...MOON_PHASE_SKY_PATHS,
  RAIN_SKY_PATH,
  ...HELL_SKY_PATHS,
  AURORA_SKY_PATH,
  STORM_SKY_PATH,
  SNOW_SKY_PATH,
];

const BASE_SKY_IMAGE_COUNT = SKY_LAYERS.length * 2;

// Sun/moon disk center in the sky layer.
const CELESTIAL_X = 211;
const CELESTIAL_Y = 33;
// Full-moon disk bounds; crescents sit on one side of the center and miss (211, 33).
const MOON_BOX = { minX: 197, maxX: 224, minY: 19, maxY: 46 };
// Off-band blobs smaller than this are stars; larger ones are clouds.
const MIN_CLOUD_PIXELS = 40;

// Storm grades: saturation kept, then per-channel multiply.
const STORM_GRADES = {
  rain: { base: 'day', saturation: 0.3, mul: [0.38, 0.44, 0.52] },
  storm: { base: 'day', saturation: 0.22, mul: [0.26, 0.3, 0.38] },
};
/** Night mountains/trees darkened for a rainy night horizon. */
const RAIN_NIGHT_HORIZON_GRADE = { saturation: 0.35, mul: [0.34, 0.34, 0.4] };
/** Darker horizon for a storm night. */
const STORM_NIGHT_HORIZON_GRADE = { saturation: 0.28, mul: [0.22, 0.24, 0.3] };
/** Snow-storm sky is a darker grade of the snow strip. */
const SNOW_STORM_GRADE = { saturation: 0.55, mul: [0.62, 0.68, 0.78] };
const SNOW_STORM_NIGHT_HORIZON_GRADE = { saturation: 0.3, mul: [0.28, 0.32, 0.4] };

// Rain-night celestial tint: new moon nearly black, full moon dim blue-grey clouds.
const RAIN_NIGHT_TINT = {
  saturationNew: 0.25,
  saturationFull: 0.45,
  mulNew: [0.07, 0.08, 0.1],
  mulFull: [0.29, 0.32, 0.38],
};

let skyLayers = null;

/** { clear, rain, storm, rainNight, stormNight, night, hell, nightPhases, rainNightPhases, stormNightPhases, aurora } or null. */
export function getSkyLayers() {
  return skyLayers;
}

function wrapPhase(moonPhase) {
  const n = MOON_PHASE_SKY_PATHS.length;
  const i = Math.round(Number(moonPhase) || 0);
  return ((i % n) + n) % n;
}

/** Night or rain-night canvases for a moon phase; other weather ids return that variant. */
export function skyLayersForWeather(sky, weatherId, moonPhase = 0) {
  if (!sky) return null;
  const phase = wrapPhase(moonPhase);
  if (weatherId === 'night' && sky.nightPhases) return sky.nightPhases[phase] || sky.night;
  if (weatherId === 'rainNight' && sky.rainNightPhases) {
    return sky.rainNightPhases[phase] || sky.rainNight;
  }
  if (weatherId === 'stormNight' && sky.stormNightPhases) {
    return sky.stormNightPhases[phase] || sky.stormNight;
  }
  if (weatherId === 'snowNight' && sky.snowNightPhases) {
    return sky.snowNightPhases[phase] || sky.snowNight;
  }
  if (weatherId === 'snowStormNight' && sky.snowStormNightPhases) {
    return sky.snowStormNightPhases[phase] || sky.snowStormNight;
  }
  return sky[weatherId] || sky.clear;
}

function illuminationForPhase(phase) {
  const age = wrapPhase(phase) * (MOON_CYCLE_DAYS / MOON_PHASE_COUNT);
  return 0.5 * (1 + Math.cos((2 * Math.PI * age) / MOON_CYCLE_DAYS));
}

function rainNightGrade(illumination) {
  const t = illumination < 0 ? 0 : illumination > 1 ? 1 : illumination;
  const lerp = (a, b) => a + (b - a) * t;
  return {
    saturation: lerp(RAIN_NIGHT_TINT.saturationNew, RAIN_NIGHT_TINT.saturationFull),
    mul: [0, 1, 2].map((i) => lerp(RAIN_NIGHT_TINT.mulNew[i], RAIN_NIGHT_TINT.mulFull[i])),
  };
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

function cloneCanvas(src) {
  return toCanvas(src);
}

/** Mix opaque tree pixels toward snow white so the horizon matches a snow-covered course. */
function snowCoverCanvas(src, amount) {
  const canvas = cloneCanvas(src);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] < 8) continue;
    d[i] = Math.round(d[i] + (246 - d[i]) * amount);
    d[i + 1] = Math.round(d[i + 1] + (250 - d[i + 1]) * amount);
    d[i + 2] = Math.round(d[i + 2] + (255 - d[i + 2]) * amount);
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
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

function inMoonBox(p, w) {
  const x = p % w;
  const y = (p / w) | 0;
  return x >= MOON_BOX.minX && x <= MOON_BOX.maxX && y >= MOON_BOX.minY && y <= MOON_BOX.maxY;
}

/**
 * Overcast sky: paint the sun/moon and stars back to their row's band color, keeping clouds.
 * Anything off-band is grouped into 4-connected blobs (wrapping horizontally); blobs that
 * overlap the moon disk, plus blobs too small to be clouds, are erased.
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
      if (p === celestialPx || inMoonBox(p, w)) hasCelestial = true;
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

function buildNightPhase(skyImg, mountains, trees, grade = null) {
  const sky = toCanvas(skyImg);
  const mountainsC = cloneCanvas(mountains);
  const treesC = cloneCanvas(trees);
  if (grade) {
    clearCelestialBodies(sky);
    gradeCanvas(sky, grade);
    gradeCanvas(mountainsC, grade);
    gradeCanvas(treesC, grade);
  }
  return {
    sky,
    mountains: mountainsC,
    trees: treesC,
    topColor: topRowColor(sky),
  };
}

function buildRainNightPhase(rainSkyImg, mountains, trees, phase, horizonGrade = RAIN_NIGHT_HORIZON_GRADE) {
  const sky = toCanvas(rainSkyImg);
  gradeCanvas(sky, rainNightGrade(illuminationForPhase(phase)));
  const mountainsC = cloneCanvas(mountains);
  const treesC = cloneCanvas(trees);
  gradeCanvas(mountainsC, horizonGrade);
  gradeCanvas(treesC, horizonGrade);
  return {
    sky,
    mountains: mountainsC,
    trees: treesC,
    topColor: topRowColor(sky),
  };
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
  for (let i = 0; i < BASE_SKY_IMAGE_COUNT; i++) {
    const path = SKY_IMAGE_PATHS[i];
    const match = path.match(/-(day|night)-(\w+)\.png$/);
    images[match[1]][match[2]] = imageList[i];
  }
  const phaseImages = imageList.slice(
    BASE_SKY_IMAGE_COUNT,
    BASE_SKY_IMAGE_COUNT + MOON_PHASE_SKY_PATHS.length
  );
  const rainSkyImg = imageList[BASE_SKY_IMAGE_COUNT + MOON_PHASE_SKY_PATHS.length];
  const hellStart = BASE_SKY_IMAGE_COUNT + MOON_PHASE_SKY_PATHS.length + 1;
  const hellSkyImg = imageList[hellStart];
  const hellMountainsImg = imageList[hellStart + 1];
  const hellForegroundImg = imageList[hellStart + 2];
  const auroraImg = imageList[hellStart + 3];
  const stormSkyImg = imageList[hellStart + 4];
  const snowSkyImg = imageList[hellStart + 5];
  const nightMountains = images.night.mountains;
  const nightTrees = images.night.trees;
  const nightPhases = phaseImages.map((img) => buildNightPhase(img, nightMountains, nightTrees));
  const rain = buildVariant(images, STORM_GRADES.rain.base, STORM_GRADES.rain);
  rain.sky = toCanvas(rainSkyImg);
  rain.topColor = topRowColor(rain.sky);
  const rainNightPhases = MOON_PHASE_SKY_PATHS.map((_, phase) =>
    buildRainNightPhase(rainSkyImg, nightMountains, nightTrees, phase)
  );
  const storm = buildVariant(images, STORM_GRADES.storm.base, STORM_GRADES.storm);
  storm.sky = toCanvas(stormSkyImg);
  storm.topColor = topRowColor(storm.sky);
  const stormNightPhases = MOON_PHASE_SKY_PATHS.map((_, phase) =>
    buildRainNightPhase(stormSkyImg, nightMountains, nightTrees, phase, STORM_NIGHT_HORIZON_GRADE)
  );
  const snow = buildVariant(images, 'day');
  snow.sky = toCanvas(snowSkyImg);
  snow.trees = snowCoverCanvas(snow.trees, 0.78);
  snow.topColor = topRowColor(snow.sky);
  const snowStorm = buildVariant(images, 'day');
  snowStorm.sky = toCanvas(snowSkyImg);
  gradeCanvas(snowStorm.sky, SNOW_STORM_GRADE);
  snowStorm.trees = snowCoverCanvas(snowStorm.trees, 0.86);
  snowStorm.topColor = topRowColor(snowStorm.sky);
  const snowNightPhases = MOON_PHASE_SKY_PATHS.map((_, phase) =>
    buildRainNightPhase(snowSkyImg, nightMountains, nightTrees, phase)
  );
  const snowStormNightPhases = MOON_PHASE_SKY_PATHS.map((_, phase) =>
    buildRainNightPhase(snowStorm.sky, nightMountains, nightTrees, phase, SNOW_STORM_NIGHT_HORIZON_GRADE)
  );
  const hellSky = toCanvas(hellSkyImg);
  const hell = {
    sky: hellSky,
    mountains: toCanvas(hellMountainsImg),
    trees: toCanvas(hellForegroundImg),
    topColor: topRowColor(hellSky),
  };
  skyLayers = {
    clear: buildVariant(images, 'day'),
    night: nightPhases[0],
    rain,
    storm,
    snow,
    snowstorm: snowStorm,
    rainNight: rainNightPhases[0],
    stormNight: stormNightPhases[0],
    snowNight: snowNightPhases[0],
    snowStormNight: snowStormNightPhases[0],
    hell,
    nightPhases,
    rainNightPhases,
    stormNightPhases,
    snowNightPhases,
    snowStormNightPhases,
    aurora: toCanvas(auroraImg),
  };
  return skyLayers;
}

/** Clear day/night skies can show aurora; rain and Hell cannot. */
export function skyAllowsAurora(weatherId) {
  return weatherId === 'clear' || weatherId === 'night' || !weatherId;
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
