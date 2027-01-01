// Asset loader: loads standalone PNGs, caches per-map textures/heightmaps,
// and generates palette-swapped SUV sprite sheets for AI and custom player builds.

import { VEHICLES, SPRITE_SHEET } from './config.js';
import { MAPS } from './track-data.js';
import { decodeTrackHeight } from './height-codec.js';
import { isMudPixel } from './flood-water.js';
import { PARTS_CATALOG, PARTS_LIST } from './parts-data.js';
import { TIRE_TREAD_COLOURS } from './parts/tires/_tire-catalog.js';
import { SKY_IMAGE_PATHS, setSkyImages } from './sky-layers.js';

const ASSET_TOKEN_KEY = 'fullsend.assetTokens';

let assetTokens = null;
let assetForceReload = false;
let bootProgressCb = null;
let bootProgressDone = 0;
let bootProgressTotal = 0;

function assetToken(file) {
  return `${file.mtimeMs}-${file.size}`;
}

function normalizeAssetPath(src) {
  return String(src || '').split('?')[0].replace(/\\/g, '/');
}

function readStoredTokens() {
  if (typeof localStorage === 'undefined') return {};
  try {
    const raw = localStorage.getItem(ASSET_TOKEN_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

/** Append ?v=mtime-size when a manifest is loaded so the browser cache key tracks the file. */
export function resolveAssetUrl(src) {
  const clean = normalizeAssetPath(src);
  if (!clean) return src;
  if (!assetTokens) return clean;
  const token = assetTokens.get(clean);
  if (!token) return clean;
  return `${clean}?v=${token}`;
}

export function setAssetManifest(files) {
  assetTokens = new Map();
  assetForceReload = false;
  if (!Array.isArray(files)) return;
  for (const file of files) {
    if (!file || !file.path) continue;
    assetTokens.set(normalizeAssetPath(file.path), assetToken(file));
  }
}

export function markManifestFailed() {
  assetTokens = null;
  assetForceReload = true;
}

export function countUpdatedAssets(files) {
  const stored = readStoredTokens();
  let updated = 0;
  if (!Array.isArray(files)) return 0;
  for (const file of files) {
    if (!file || !file.path) continue;
    const rel = normalizeAssetPath(file.path);
    if (stored[rel] !== assetToken(file)) updated += 1;
  }
  return updated;
}

export function persistAssetManifest() {
  if (!assetTokens || typeof localStorage === 'undefined') return;
  const obj = {};
  for (const [key, value] of assetTokens) obj[key] = value;
  try {
    localStorage.setItem(ASSET_TOKEN_KEY, JSON.stringify(obj));
  } catch {
    // Private mode or a full quota should not block the game from starting.
  }
}

function loadImageElement(url, src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Failed to load asset: ${src}`));
    img.src = url;
  });
}

function loadImageReloaded(src) {
  const clean = normalizeAssetPath(src);
  return fetch(clean, { cache: 'reload' }).then((resp) => {
    if (!resp.ok) throw new Error(`Failed to load asset: ${src}`);
    return resp.blob();
  }).then((blob) => new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error(`Failed to load asset: ${src}`));
    };
    img.src = url;
  }));
}

function loadImage(src) {
  const task = assetForceReload
    ? loadImageReloaded(src)
    : loadImageElement(resolveAssetUrl(src), src);
  return task.finally(() => {
    if (!bootProgressCb) return;
    bootProgressDone += 1;
    const name = normalizeAssetPath(src).split('/').pop().replace(/\.[^.]+$/, '').toUpperCase();
    bootProgressCb({
      loaded: bootProgressDone,
      total: bootProgressTotal,
      label: name || 'ASSET',
    });
  });
}

function imageToPixelData(img) {
  const c = document.createElement('canvas');
  c.width = img.width;
  c.height = img.height;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0);
  return {
    canvas: c,
    width: img.width,
    height: img.height,
    data: ctx.getImageData(0, 0, img.width, img.height).data,
  };
}

const tintedSheetBase = new WeakMap(); // tinted sheet -> untinted base image
const tailLightSheets = new WeakMap(); // untinted base image -> tail light overlay sheet
const headLightSheets = new WeakMap(); // untinted base image -> headlight overlay sheet

/**
 * Recolor the primary blue body paint pixels of the base SUV sprite sheet
 * into a target RGB livery while preserving tires, windows, headlights, and taillights.
 */
export function createTintedSpriteSheet(baseImg, targetRGB) {
  const c = document.createElement('canvas');
  c.width = baseImg.width;
  c.height = baseImg.height;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(baseImg, 0, 0);

  const imgData = ctx.getImageData(0, 0, c.width, c.height);
  const d = imgData.data;
  const [tr, tg, tb] = targetRGB;

  for (let i = 0; i < d.length; i += 4) {
    const a = d[i + 3];
    if (a === 0) continue;
    const r = d[i];
    const g = d[i + 1];
    const b = d[i + 2];

    if (b > r + 42 && b > 95 && g < b) {
      const shade = Math.min(1.15, b / 245);
      d[i] = Math.min(255, Math.round(tr * shade));
      d[i + 1] = Math.min(255, Math.round(tg * shade));
      d[i + 2] = Math.min(255, Math.round(tb * shade));
    }
  }

  ctx.putImageData(imgData, 0, 0);
  tintedSheetBase.set(c, baseImg);
  return c;
}

const TAIL_LAMPS = {
  cache: tailLightSheets,
  lampRgb: [255, 58, 44],
  haloRgb: [255, 26, 20],
  haloRadius: 4, // sprite pixels
  haloAlpha: 0.5,
  centerFrame: 0, // dead-astern view
  frameReach: 6, // frames either side of centerFrame that can show these lamps
  isLamp: (r, g, b) => r >= 110 && r >= g * 2.4 && r >= b * 2.2,
};
const HEAD_LAMPS = {
  cache: headLightSheets,
  lampRgb: [255, 250, 226],
  haloRgb: [255, 238, 176],
  haloRadius: 7, // wide, so the glow survives the rearview mirror's tiny sprites
  haloAlpha: 0.75,
  centerFrame: 8, // head-on view
  frameReach: 5,
  // The generator's cream headlight color under any of its face shades
  isLamp: (r, g, b) => r >= 100 && g >= r * 0.94 && g <= r && b >= r * 0.72 && b <= r * 0.87,
};

/** True when a racer's tail lights are lit: the same rule as its headlight beam. */
export function racerTailLightsOn(racer, weatherMode) {
  return Boolean(
    racer && weatherMode && weatherMode.headlights
    && !racer.isDummy && !racer.exploded && !racer.disconnected && racer.headlightsOn !== false
  );
}

/**
 * Emissive overlay for a vehicle or trailer sprite sheet: its red lamp pixels at full brightness
 * plus a soft halo, transparent elsewhere, with the same frame layout as the sheet. Lamps are found
 * on the untinted base sheet, so red paint never glows. Built on first use, once per base sheet.
 */
export function getTailLightSheet(sheet) {
  return getLampSheet(sheet, TAIL_LAMPS);
}

/** Same as getTailLightSheet, for the headlights on the front of a vehicle. */
export function getHeadLightSheet(sheet) {
  return getLampSheet(sheet, HEAD_LAMPS);
}

function getLampSheet(sheet, lamps) {
  if (!sheet || !sheet.width) return null;
  const { lampRgb, haloRgb, haloRadius, haloAlpha } = lamps;
  const base = tintedSheetBase.get(sheet) || sheet;
  const cached = lamps.cache.get(base);
  if (cached) return cached;

  const { width, height, data: src } = imageToPixelData(base);
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  const ctx = c.getContext('2d');
  const out = ctx.createImageData(width, height);
  const d = out.data;
  const { frames, frameW } = SPRITE_SHEET;

  for (let f = 0; f < frames; f++) {
    const off = Math.abs(f - lamps.centerFrame);
    if (Math.min(off, frames - off) > lamps.frameReach) continue;
    const x0 = f * frameW;
    const x1 = x0 + frameW;
    for (let y = 0; y < height; y++) {
      for (let x = x0; x < x1; x++) {
        const i = (y * width + x) * 4;
        if (src[i + 3] < 128 || !lamps.isLamp(src[i], src[i + 1], src[i + 2])) continue;
        // Halo stays inside this frame so it cannot bleed into the next view angle
        for (let hy = Math.max(0, y - haloRadius); hy <= Math.min(height - 1, y + haloRadius); hy++) {
          for (let hx = Math.max(x0, x - haloRadius); hx <= Math.min(x1 - 1, x + haloRadius); hx++) {
            const fall = 1 - Math.hypot(hx - x, hy - y) / (haloRadius + 1);
            if (fall <= 0) continue;
            const alpha = Math.round(255 * haloAlpha * fall * fall);
            const h = (hy * width + hx) * 4;
            if (alpha <= d[h + 3]) continue;
            d[h] = haloRgb[0];
            d[h + 1] = haloRgb[1];
            d[h + 2] = haloRgb[2];
            d[h + 3] = alpha;
          }
        }
        d[i] = lampRgb[0];
        d[i + 1] = lampRgb[1];
        d[i + 2] = lampRgb[2];
        d[i + 3] = 255;
      }
    }
  }

  ctx.putImageData(out, 0, 0);
  lamps.cache.set(base, c);
  return c;
}

const mapCache = new Map();

export async function loadMapBundle(mapDef) {
  const cacheKey = mapDef.isCustom ? `custom:${mapDef.id}` : mapDef.id;
  if (mapCache.has(cacheKey)) {
    return mapCache.get(cacheKey);
  }

  const mudPromise = mapDef.assets && mapDef.assets.mud
    ? loadImage(mapDef.assets.mud).catch(() => null)
    : Promise.resolve(null);

  const sceneryPromise = mapDef.assets && mapDef.assets.scenery
    ? loadImage(mapDef.assets.scenery).catch(() => null)
    : Promise.resolve(null);

  const previewUrl = mapDef.assets && (
    mapDef.assets.preview ||
    (mapDef.assets.map ? mapDef.assets.map.replace(/-map\.png$/, '-preview.png') : null)
  );
  const previewPromise = previewUrl && previewUrl !== mapDef.assets.map
    ? loadImage(previewUrl).catch(() => null)
    : Promise.resolve(null);

  const [trackMapImg, trackSurfaceImg, trackHeightImg, trackMudImg, trackSceneryImg, trackPreviewImg] = await Promise.all([
    loadImage(mapDef.assets.map),
    loadImage(mapDef.assets.surface),
    loadImage(mapDef.assets.height),
    mudPromise,
    sceneryPromise,
    previewPromise,
  ]);

  const trackMap = imageToPixelData(trackMapImg);
  const trackSurface = imageToPixelData(trackSurfaceImg);
  const trackHeightRaw = imageToPixelData(trackHeightImg);
  const trackMud = trackMudImg ? imageToPixelData(trackMudImg) : null;
  const trackScenery = trackSceneryImg ? imageToPixelData(trackSceneryImg) : null;

  // Pre-composite rain visual map: slightly darkened wet overcast base + opaque mud layer
  const rainCanvas = document.createElement('canvas');
  rainCanvas.width = trackMap.width;
  rainCanvas.height = trackMap.height;
  const rctx = rainCanvas.getContext('2d', { willReadFrequently: true });
  const rainImgData = rctx.createImageData(trackMap.width, trackMap.height);
  const basePx = trackMap.data;
  const mudPx = trackMud ? trackMud.data : null;
  const rainPx = rainImgData.data;
  for (let i = 0; i < basePx.length; i += 4) {
    if (mudPx && isMudPixel(mudPx, i)) {
      rainPx[i] = mudPx[i];
      rainPx[i + 1] = mudPx[i + 1];
      rainPx[i + 2] = mudPx[i + 2];
      rainPx[i + 3] = 255;
    } else {
      // Wet overcast tint on dry terrain pixels
      rainPx[i] = (basePx[i] * 0.84) | 0;
      rainPx[i + 1] = (basePx[i + 1] * 0.86) | 0;
      rainPx[i + 2] = Math.min(255, ((basePx[i + 2] * 0.91) + 4) | 0);
      rainPx[i + 3] = 255;
    }
  }
  rctx.putImageData(rainImgData, 0, 0);
  const trackMapRain = {
    canvas: rainCanvas,
    width: trackMap.width,
    height: trackMap.height,
    data: rainPx,
  };

  const trackHeight = decodeTrackHeight(trackHeightRaw, mapDef);

  const previewSource = trackPreviewImg || trackSurfaceImg;
  const previewCanvas = document.createElement('canvas');
  previewCanvas.width = 256;
  previewCanvas.height = 256;
  const pctx = previewCanvas.getContext('2d');
  pctx.imageSmoothingEnabled = false;
  pctx.drawImage(previewSource, 0, 0, 256, 256);

  const minimapCanvas = document.createElement('canvas');
  minimapCanvas.width = 76;
  minimapCanvas.height = 76;
  const mctx = minimapCanvas.getContext('2d');
  mctx.imageSmoothingEnabled = false;
  mctx.drawImage(previewSource, 0, 0, 76, 76);

  const minimapRainCanvas = minimapCanvas;

  const bundle = {
    mapId: mapDef.id,
    trackMap,
    trackMapRain,
    trackSurface,
    trackMud,
    trackScenery,
    trackHeight,
    minimapCanvas,
    minimapRainCanvas,
    previewCanvas,
  };
  mapCache.set(cacheKey, bundle);
  return bundle;
}

/**
 * Draw crisp 16-bit style procedural icons for parts that do not yet have a standalone PNG
 * (e.g. axles, steering rack/pitman, spring & shocks).
 */
function createProceduralPartIcon(partId) {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext('2d');
  ctx.imageSmoothingEnabled = false;

  // Dark navy backdrop matching existing part PNGs
  ctx.fillStyle = '#071330';
  ctx.fillRect(0, 0, 64, 64);

  const drawBadge = (text, color) => {
    ctx.fillStyle = 'rgba(0, 0, 0, 0.72)';
    ctx.fillRect(4, 4, 15, 13);
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.strokeRect(4.5, 4.5, 14, 12);
    ctx.font = '900 10px "Courier New", Consolas, monospace';
    ctx.fillStyle = color;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, 11.5, 11);
  };

  if (partId.includes('axles_independent')) {
    // Upper & lower A-arms
    ctx.strokeStyle = '#6f89b0';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(22, 24); ctx.lineTo(8, 28); ctx.lineTo(22, 36);
    ctx.moveTo(42, 24); ctx.lineTo(56, 28); ctx.lineTo(42, 36);
    ctx.stroke();

    // Articulated CV half-shafts
    ctx.strokeStyle = '#52e5ff';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(24, 34); ctx.lineTo(10, 42);
    ctx.moveTo(40, 34); ctx.lineTo(54, 42);
    ctx.stroke();

    // CV rubber boots
    ctx.fillStyle = '#1f293d';
    ctx.fillRect(15, 34, 6, 8);
    ctx.fillRect(43, 34, 6, 8);

    // Wheel hubs
    ctx.fillStyle = '#a8bdd8';
    ctx.fillRect(5, 25, 6, 22);
    ctx.fillRect(53, 25, 6, 22);
    ctx.fillStyle = '#ff9838';
    ctx.fillRect(7, 33, 2, 6);
    ctx.fillRect(55, 33, 2, 6);

    // Center aluminum diff housing
    ctx.fillStyle = '#8fa9cc';
    ctx.beginPath();
    ctx.arc(32, 33, 9, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#dce8ff';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = '#25395e';
    ctx.beginPath();
    ctx.arc(32, 33, 4, 0, Math.PI * 2);
    ctx.fill();

  } else if (partId.includes('axles_straight')) {
    // Solid steel axle tube
    ctx.fillStyle = '#566882';
    ctx.fillRect(7, 29, 50, 9);
    ctx.fillStyle = '#9bb2d1';
    ctx.fillRect(7, 29, 50, 3);
    ctx.fillStyle = '#27344a';
    ctx.fillRect(7, 36, 50, 2);

    // End knuckles / flanges
    ctx.fillStyle = '#7c92b3';
    ctx.fillRect(5, 22, 6, 23);
    ctx.fillRect(53, 22, 6, 23);
    ctx.fillStyle = '#d4e2f7';
    ctx.fillRect(6, 24, 2, 19);
    ctx.fillRect(56, 24, 2, 19);

    // Central round diff pumpkin
    ctx.fillStyle = '#475770';
    ctx.beginPath();
    ctx.arc(32, 33, 12, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#b4c8e6';
    ctx.lineWidth = 2;
    ctx.stroke();
    // Diff bolts
    ctx.fillStyle = '#e6efff';
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      ctx.fillRect(Math.round(32 + Math.cos(a) * 8) - 1, Math.round(33 + Math.sin(a) * 8) - 1, 2, 2);
    }

  } else if (partId.includes('axles_heavy')) {
    // Heavy steel top armor truss
    ctx.fillStyle = '#d98a2b';
    ctx.beginPath();
    ctx.moveTo(9, 28);
    ctx.lineTo(22, 18);
    ctx.lineTo(42, 18);
    ctx.lineTo(55, 28);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = '#ffd836';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Thick heavy axle housing
    ctx.fillStyle = '#445269';
    ctx.fillRect(6, 27, 52, 13);
    ctx.fillStyle = '#8fa4c4';
    ctx.fillRect(6, 27, 52, 3);
    ctx.fillStyle = '#1e2838';
    ctx.fillRect(6, 37, 52, 3);

    // Heavy armored hubs
    ctx.fillStyle = '#7388a8';
    ctx.fillRect(4, 20, 8, 27);
    ctx.fillRect(52, 20, 8, 27);
    ctx.fillStyle = '#ffd836';
    ctx.fillRect(6, 22, 4, 4);
    ctx.fillRect(6, 41, 4, 4);
    ctx.fillRect(54, 22, 4, 4);
    ctx.fillRect(54, 41, 4, 4);

    // Armored ribbed diff cover
    ctx.fillStyle = '#2d3a4f';
    ctx.beginPath();
    ctx.arc(32, 34, 13, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#ffd836';
    ctx.lineWidth = 2.5;
    ctx.stroke();
    ctx.strokeStyle = '#ffaa2b';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(23, 30); ctx.lineTo(41, 30);
    ctx.moveTo(22, 34); ctx.lineTo(42, 34);
    ctx.moveTo(23, 38); ctx.lineTo(41, 38);
    ctx.stroke();

  } else if (partId === 'steering_rack') {
    // Angled pinion steering column
    ctx.strokeStyle = '#b4c8e6';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(24, 34);
    ctx.lineTo(36, 12);
    ctx.stroke();
    ctx.fillStyle = '#52e5ff';
    ctx.fillRect(32, 10, 8, 6);

    // Main horizontal steering rack tube
    ctx.fillStyle = '#7f95b8';
    ctx.fillRect(8, 32, 48, 8);
    ctx.fillStyle = '#dce8ff';
    ctx.fillRect(8, 32, 48, 2);

    // Rubber accordion boots
    ctx.fillStyle = '#1f2a3d';
    for (let i = 0; i < 3; i++) {
      ctx.fillRect(14 + i * 4, 30, 3, 12);
      ctx.fillRect(39 + i * 4, 30, 3, 12);
    }

    // Tie-rod ball joints at ends
    ctx.fillStyle = '#ffaa2b';
    ctx.beginPath();
    ctx.arc(9, 36, 4, 0, Math.PI * 2);
    ctx.arc(55, 36, 4, 0, Math.PI * 2);
    ctx.fill();

    // Pinion gear housing
    ctx.fillStyle = '#52e5ff';
    ctx.fillRect(20, 29, 10, 14);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(20.5, 29.5, 9, 13);
  } else if (partId === 'steering_pitman') {
    // Heavy cast steering gearbox
    ctx.fillStyle = '#556782';
    ctx.fillRect(10, 14, 22, 20);
    ctx.strokeStyle = '#b4c8e6';
    ctx.lineWidth = 2;
    ctx.strokeRect(11, 15, 20, 18);
    // Gearbox bolts
    ctx.fillStyle = '#ffd836';
    ctx.fillRect(13, 17, 3, 3);
    ctx.fillRect(26, 17, 3, 3);
    ctx.fillRect(13, 28, 3, 3);
    ctx.fillRect(26, 28, 3, 3);

    // Thick forged Pitman arm swinging down-right
    ctx.strokeStyle = '#9bb2d1';
    ctx.lineWidth = 8;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(21, 32);
    ctx.lineTo(35, 48);
    ctx.stroke();
    ctx.strokeStyle = '#dce8ff';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(21, 32);
    ctx.lineTo(35, 48);
    ctx.stroke();

    // Drag link bar extending right
    ctx.strokeStyle = '#ffaa2b';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(35, 48);
    ctx.lineTo(56, 44);
    ctx.stroke();

    // Splined sector nut & joint
    ctx.fillStyle = '#ffd836';
    ctx.beginPath();
    ctx.arc(21, 32, 5, 0, Math.PI * 2);
    ctx.arc(35, 48, 5, 0, Math.PI * 2);
    ctx.fill();
  } else if (partId.includes('_spring_shocks')) {
    // Left coil spring
    ctx.strokeStyle = '#52e5ff';
    ctx.lineWidth = 4;
    ctx.beginPath();
    for (let y = 14; y <= 46; y += 8) {
      ctx.moveTo(12, y);
      ctx.lineTo(28, y + 4);
    }
    ctx.stroke();
    ctx.fillStyle = '#8fa9cc';
    ctx.fillRect(10, 10, 20, 4);
    ctx.fillRect(10, 50, 20, 4);

    // Right shock absorber
    ctx.fillStyle = '#ffd836';
    ctx.fillRect(38, 16, 12, 20);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(38.5, 16.5, 11, 19);
    ctx.fillStyle = '#c8dcff';
    ctx.fillRect(42, 36, 4, 14);
    ctx.fillStyle = '#ff6b35';
    ctx.beginPath();
    ctx.arc(44, 13, 4, 0, Math.PI * 2);
    ctx.arc(44, 52, 4, 0, Math.PI * 2);
    ctx.fill();

  } else if (partId.includes('_bypass')) {
    // Remote reservoir bypass shock
    ctx.fillStyle = '#52e5ff';
    ctx.fillRect(14, 14, 14, 28);
    ctx.strokeStyle = '#dce8ff';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(14.5, 14.5, 13, 27);
    // Bypass tubes along main shock body
    ctx.strokeStyle = '#ffaa2b';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(28, 18); ctx.lineTo(35, 18); ctx.lineTo(35, 38); ctx.lineTo(28, 38);
    ctx.stroke();
    // Remote anodized reservoir canister
    ctx.fillStyle = '#ff6b35';
    ctx.fillRect(42, 16, 10, 24);
    ctx.strokeStyle = '#ffd836';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(42.5, 16.5, 9, 23);
    // Braided hose connecting canister
    ctx.strokeStyle = '#b4c8e6';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(21, 14); ctx.quadraticCurveTo(32, 6, 47, 16);
    ctx.stroke();
    // Chrome shaft & eyelets
    ctx.fillStyle = '#dce8ff';
    ctx.fillRect(19, 42, 4, 12);
    ctx.fillStyle = '#ffd836';
    ctx.beginPath();
    ctx.arc(21, 11, 4, 0, Math.PI * 2);
    ctx.arc(21, 55, 4, 0, Math.PI * 2);
    ctx.fill();
  } else if (partId.includes('_brakes_drum')) {
    const isFront = partId.startsWith('front_');
    // Cast iron drum housing
    ctx.fillStyle = '#4c5e78';
    ctx.beginPath();
    ctx.arc(32, 33, 21, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#9bb2d1';
    ctx.lineWidth = 3;
    ctx.stroke();
    // Inner recessed drum face
    ctx.fillStyle = '#2d3a4f';
    ctx.beginPath();
    ctx.arc(32, 33, 14, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#6f89b0';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    // Lug studs
    ctx.fillStyle = '#ffd836';
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2 - Math.PI / 2;
      ctx.beginPath();
      ctx.arc(32 + Math.cos(a) * 8.5, 33 + Math.sin(a) * 8.5, 2.2, 0, Math.PI * 2);
      ctx.fill();
    }
    // Center hub cap
    ctx.fillStyle = '#8fa9cc';
    ctx.beginPath();
    ctx.arc(32, 33, 4, 0, Math.PI * 2);
    ctx.fill();
    drawBadge(isFront ? 'F' : 'R', '#ffaa2b');
  } else if (partId.includes('_brakes_disc')) {
    const isFront = partId.startsWith('front_');
    // Vented steel rotor
    ctx.fillStyle = '#a8bdd8';
    ctx.beginPath();
    ctx.arc(31, 33, 20, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#e6efff';
    ctx.lineWidth = 2;
    ctx.stroke();
    // Cooling slots
    ctx.strokeStyle = '#25395e';
    ctx.lineWidth = 2;
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(31 + Math.cos(a) * 10, 33 + Math.sin(a) * 10);
      ctx.lineTo(31 + Math.cos(a + 0.25) * 17, 33 + Math.sin(a + 0.25) * 17);
      ctx.stroke();
    }
    // Center hat
    ctx.fillStyle = '#3c4e6b';
    ctx.beginPath();
    ctx.arc(31, 33, 8, 0, Math.PI * 2);
    ctx.fill();
    // Red performance caliper on right side
    ctx.fillStyle = '#ff4444';
    ctx.beginPath();
    ctx.arc(31, 33, 22, -0.65, 0.65);
    ctx.arc(31, 33, 13, 0.65, -0.65, true);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = '#ffd836';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    drawBadge(isFront ? 'F' : 'R', '#52e5ff');
  } else if (partId === 'steering_hydro') {
    // Heavy hydraulic ram cylinder
    ctx.fillStyle = '#3b4e6b';
    ctx.fillRect(10, 27, 32, 12);
    ctx.strokeStyle = '#ffd836';
    ctx.lineWidth = 2;
    ctx.strokeRect(10.5, 27.5, 31, 11);
    // Chrome piston rod
    ctx.fillStyle = '#e6efff';
    ctx.fillRect(42, 31, 14, 4);
    ctx.fillStyle = '#ffaa2b';
    ctx.beginPath();
    ctx.arc(9, 33, 4, 0, Math.PI * 2);
    ctx.arc(56, 33, 4, 0, Math.PI * 2);
    ctx.fill();
    // Hydraulic fluid lines
    ctx.strokeStyle = '#52e5ff';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(16, 27); ctx.lineTo(16, 15); ctx.lineTo(36, 15); ctx.lineTo(36, 27);
    ctx.stroke();
    ctx.fillStyle = '#ff6b35';
    ctx.fillRect(22, 11, 8, 8);
  } else if (partId === 'engine_v8') {
    // V8 engine block silhouette with dual valve covers & headers
    ctx.fillStyle = '#475770';
    ctx.fillRect(14, 24, 36, 26);
    ctx.strokeStyle = '#b4c8e6';
    ctx.lineWidth = 2;
    ctx.strokeRect(14.5, 24.5, 35, 25);
    // Dual crimson valve covers in a V
    ctx.fillStyle = '#e63946';
    ctx.beginPath();
    ctx.moveTo(10, 22); ctx.lineTo(24, 12); ctx.lineTo(30, 18); ctx.lineTo(16, 28);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(54, 22); ctx.lineTo(40, 12); ctx.lineTo(34, 18); ctx.lineTo(48, 28);
    ctx.closePath();
    ctx.fill();
    // Chrome intake plenum & V8 badge
    ctx.fillStyle = '#dce8ff';
    ctx.fillRect(24, 16, 16, 14);
    ctx.fillStyle = '#ffd836';
    ctx.font = '900 11px "Courier New", Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('V8', 32, 40);
  } else if (PARTS_CATALOG[partId]?.tireDiameter) {
    // Any tire: drawn as big as its diameter, rim in the tread's colour, lugs coarser off the road
    const { tireDiameter, tireTread } = PARTS_CATALOG[partId];
    const colour = TIRE_TREAD_COLOURS[tireTread] || '#ffaa2b';
    const r = tireDiameter * 0.6;
    ctx.fillStyle = '#1f2633';
    ctx.beginPath();
    ctx.arc(32, 32, r, 0, Math.PI * 2);
    ctx.fill();
    const lug = { street: 2, rally: 4, mud: 6, crawler: 7 }[tireTread] || 4;
    ctx.fillStyle = '#384459';
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      ctx.save();
      ctx.translate(32 + Math.cos(a) * (r - 1), 32 + Math.sin(a) * (r - 1));
      ctx.rotate(a);
      ctx.fillRect(-lug / 2, -3.5, lug, 7);
      ctx.restore();
    }
    ctx.fillStyle = colour;
    ctx.beginPath();
    ctx.arc(32, 32, 12, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#18243d';
    ctx.beginPath();
    ctx.arc(32, 32, 9, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = colour;
    ctx.font = '900 11px "Courier New", Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(tireDiameter), 32, 33);
  } else if (partId === 'opt_turbo') {
    // Snail-shell turbocharger compressor housing
    ctx.fillStyle = '#8fa9cc';
    ctx.beginPath();
    ctx.arc(30, 34, 18, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillRect(30, 16, 22, 11);
    ctx.strokeStyle = '#dce8ff';
    ctx.lineWidth = 2;
    ctx.stroke();
    // Intake inlet + spinning turbine blades
    ctx.fillStyle = '#18243d';
    ctx.beginPath();
    ctx.arc(30, 34, 10, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#52e5ff';
    ctx.lineWidth = 2;
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(30, 34);
      ctx.lineTo(30 + Math.cos(a) * 9, 34 + Math.sin(a) * 9);
      ctx.stroke();
    }
    ctx.fillStyle = '#ffd836';
    ctx.beginPath();
    ctx.arc(30, 34, 3, 0, Math.PI * 2);
    ctx.fill();
  } else if (partId === 'opt_supercharger') {
    // Blower manifold + twin belt-driven pulleys
    ctx.fillStyle = '#7f95b8';
    ctx.fillRect(12, 24, 36, 20);
    ctx.strokeStyle = '#dce8ff';
    ctx.lineWidth = 2;
    ctx.strokeRect(12.5, 24.5, 35, 19);
    // Top scoop / butterfly valves
    ctx.fillStyle = '#ff5252';
    ctx.fillRect(16, 14, 28, 10);
    ctx.fillStyle = '#18243d';
    ctx.fillRect(19, 17, 6, 5);
    ctx.fillRect(27, 17, 6, 5);
    ctx.fillRect(35, 17, 6, 5);
    // Drive belt & pulley on right
    ctx.strokeStyle = '#ffd836';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(48, 34, 7, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = '#ffaa2b';
    ctx.beginPath();
    ctx.arc(48, 34, 3, 0, Math.PI * 2);
    ctx.fill();
  } else if (partId === 'opt_intake') {
    // Bent polished intake tube + red cone air filter
    ctx.strokeStyle = '#c8dcff';
    ctx.lineWidth = 8;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(52, 46);
    ctx.quadraticCurveTo(46, 24, 28, 24);
    ctx.stroke();
    // Red pleated cone filter
    ctx.fillStyle = '#ff4d4d';
    ctx.beginPath();
    ctx.moveTo(28, 15);
    ctx.lineTo(10, 19);
    ctx.lineTo(10, 31);
    ctx.lineTo(28, 33);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = '#ffd836';
    ctx.lineWidth = 1.5;
    ctx.stroke();
  } else if (partId === 'opt_exhaust') {
    // Bent exhaust pipe into a muffler can, chrome tip and sound waves
    ctx.strokeStyle = '#6f85a6';
    ctx.lineWidth = 6;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(8, 18);
    ctx.quadraticCurveTo(12, 34, 22, 36);
    ctx.stroke();
    ctx.fillStyle = '#3a4a64';
    ctx.fillRect(20, 28, 20, 16);
    ctx.strokeStyle = '#dce8ff';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(20.5, 28.5, 19, 15);
    ctx.fillStyle = '#c8dcff';
    ctx.fillRect(40, 32, 6, 8);
    ctx.fillStyle = '#071330';
    ctx.fillRect(44, 34, 2, 4);
    ctx.strokeStyle = '#ffd836';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(46, 36, 6, -0.7, 0.7);
    ctx.moveTo(46 + 11 * Math.cos(-0.7), 36 + 11 * Math.sin(-0.7));
    ctx.arc(46, 36, 11, -0.7, 0.7);
    ctx.stroke();
  } else if (partId === 'opt_roll_cage') {
    // Tubular steel roll cage frame
    ctx.strokeStyle = '#ffaa2b';
    ctx.lineWidth = 4;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(10, 50); ctx.lineTo(18, 16); ctx.lineTo(46, 16); ctx.lineTo(54, 50);
    ctx.moveTo(10, 50); ctx.lineTo(54, 50);
    ctx.moveTo(18, 16); ctx.lineTo(46, 50);
    ctx.moveTo(46, 16); ctx.lineTo(18, 50);
    ctx.stroke();
    // Gusset welds
    ctx.fillStyle = '#ffd836';
    ctx.fillRect(16, 14, 5, 5);
    ctx.fillRect(43, 14, 5, 5);
  } else if (partId === 'opt_skid_plate') {
    // Heavy ribbed steel underbody skid plate
    ctx.fillStyle = '#5c708f';
    ctx.beginPath();
    ctx.moveTo(12, 16); ctx.lineTo(52, 16); ctx.lineTo(46, 50); ctx.lineTo(18, 50);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = '#dce8ff';
    ctx.lineWidth = 2;
    ctx.stroke();
    // Reinforcement ribs & bolts
    ctx.strokeStyle = '#2d3a4f';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(24, 20); ctx.lineTo(26, 46);
    ctx.moveTo(32, 20); ctx.lineTo(32, 46);
    ctx.moveTo(40, 20); ctx.lineTo(38, 46);
    ctx.stroke();
    ctx.fillStyle = '#ffd836';
    ctx.fillRect(15, 19, 3, 3);
    ctx.fillRect(46, 19, 3, 3);
    ctx.fillRect(20, 44, 3, 3);
    ctx.fillRect(41, 44, 3, 3);
  } else if (partId === 'opt_snorkel') {
    // Raised offroad A-pillar snorkel intake with ram-air scoop and water wave accent
    ctx.strokeStyle = '#2e3848';
    ctx.lineWidth = 9;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(16, 46);
    ctx.lineTo(34, 46);
    ctx.lineTo(40, 18);
    ctx.lineTo(46, 18);
    ctx.stroke();
    // Highlight pipe sheen
    ctx.strokeStyle = '#6f85a6';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(18, 44);
    ctx.lineTo(33, 44);
    ctx.lineTo(39, 17);
    ctx.stroke();
    // Top ram-air intake head + grille
    ctx.fillStyle = '#1d2430';
    ctx.fillRect(40, 11, 14, 11);
    ctx.strokeStyle = '#dce8ff';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(40, 11, 14, 11);
    ctx.fillStyle = '#52e5ff';
    ctx.fillRect(49, 13, 3, 7);
    // Water wave accent at base
    ctx.strokeStyle = '#38b6ff';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(10, 54);
    ctx.quadraticCurveTo(18, 50, 26, 54);
    ctx.quadraticCurveTo(34, 58, 42, 54);
    ctx.quadraticCurveTo(48, 51, 54, 54);
    ctx.stroke();
  } else if (partId.startsWith('drivetrain_')) {
    // Top-down 16-bit drivetrain schematic (4 wheels, axles, driveshaft, center diff/transfer case)
    const isFwd = partId === 'drivetrain_fwd';
    const isRwd = partId === 'drivetrain_rwd';
    const isAwd = partId === 'drivetrain_awd';
    const is4wd = partId === 'drivetrain_4wd_tcase';
    const isSelect = partId === 'drivetrain_4wd_select';

    const frontDriven = isFwd || isAwd || is4wd || isSelect;
    const rearDriven = isRwd || isAwd || is4wd || isSelect;

    // Axle shafts
    ctx.fillStyle = frontDriven ? '#52e5ff' : '#3a4a66';
    ctx.fillRect(15, 19, 34, 4);
    ctx.fillStyle = rearDriven ? (is4wd || isSelect ? '#ff9838' : '#52e5ff') : '#3a4a66';
    ctx.fillRect(15, 45, 34, 4);

    // Center driveshaft (not needed on FWD)
    if (!isFwd) {
      ctx.fillStyle = is4wd || isSelect ? '#ffd836' : '#8fa9cc';
      ctx.fillRect(30, 21, 4, 26);
    }

    // Center transfer case / differential box
    if (isAwd) {
      ctx.fillStyle = '#38e878';
      ctx.beginPath();
      ctx.arc(32, 34, 6, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#dce8ff';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    } else if (is4wd || isSelect) {
      ctx.fillStyle = isSelect ? '#ffd836' : '#ff9838';
      ctx.fillRect(25, 28, 14, 12);
      ctx.strokeStyle = '#dce8ff';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(25.5, 28.5, 13, 11);
      if (isSelect) {
        // Toggle switch lever accent
        ctx.fillStyle = '#52e5ff';
        ctx.fillRect(30, 31, 4, 6);
      }
    } else {
      // Front or rear differential hub
      const diffY = isFwd ? 21 : 47;
      ctx.fillStyle = '#8fa9cc';
      ctx.beginPath();
      ctx.arc(32, diffY, 5, 0, Math.PI * 2);
      ctx.fill();
    }

    // 4 wheels (lit when driven, muted slate when unpowered)
    const drawWheel = (wx, wy, driven, col) => {
      ctx.fillStyle = driven ? col : '#25324a';
      ctx.fillRect(wx, wy, 8, 14);
      ctx.strokeStyle = driven ? '#ffffff' : '#4a5f82';
      ctx.lineWidth = 1;
      ctx.strokeRect(wx + 0.5, wy + 0.5, 7, 13);
    };
    const fCol = isSelect ? '#52e5ff' : (is4wd ? '#ff9838' : (isAwd ? '#38e878' : '#52e5ff'));
    const rCol = isSelect ? '#ffd836' : (is4wd ? '#ff9838' : (isAwd ? '#38e878' : '#ff9838'));
    drawWheel(8, 14, frontDriven, fCol);
    drawWheel(48, 14, frontDriven, fCol);
    drawWheel(8, 40, rearDriven, rCol);
    drawWheel(48, 40, rearDriven, rCol);

    // Compact drivetrain badge in top-left
    const badgeTxt = isFwd ? 'F' : (isRwd ? 'R' : (isAwd ? 'A' : (isSelect ? 'S' : '4')));
    const badgeCol = isSelect ? '#ffd836' : (is4wd ? '#ff9838' : (isAwd ? '#38e878' : '#52e5ff'));
    drawBadge(badgeTxt, badgeCol);
  } else {
    // Generic 16-bit mechanical gear fallback
    ctx.strokeStyle = '#9ecbff';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(32, 32, 14, 0, Math.PI * 2);
    ctx.stroke();
  }

  return c;
}

/**
 * Generate a 192x48 sprite sheet (4 distinct 48x48 16-bit faceted canyon boulder sprites)
 * with crisp 1px dark retro outlines, lit top facets, shaded lower faces, and rock cracks.
 */
export function createBoulderSpriteSheet() {
  const frameW = 48;
  const frameH = 48;
  const frames = 4;
  const c = document.createElement('canvas');
  c.width = frameW * frames;
  c.height = frameH;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingEnabled = false;

  // 4 distinct chunky rock polygons (coordinates within 48x48, bottom grounded around y=42)
  const variants = [
    {
      pts: [[11, 41], [6, 32], [9, 19], [18, 11], [31, 12], [40, 21], [42, 34], [36, 42]],
      topFacet: [[9, 19], [18, 11], [31, 12], [28, 22], [17, 23]],
      midFacet: [[6, 32], [9, 19], [17, 23], [28, 22], [35, 31], [22, 34]],
      darkFacet: [[28, 22], [31, 12], [40, 21], [42, 34], [36, 42], [22, 34], [35, 31]],
      baseDark: [[11, 41], [6, 32], [22, 34], [36, 42]],
      palette: { base: '#8d8177', light: '#bfb2a4', mid: '#a3968a', dark: '#5e544d', deep: '#463e39' },
      crack: [[18, 23], [22, 30], [27, 33]],
    },
    {
      pts: [[9, 42], [6, 33], [11, 22], [16, 15], [27, 10], [38, 17], [43, 29], [39, 41]],
      topFacet: [[16, 15], [27, 10], [38, 17], [30, 23], [19, 21]],
      midFacet: [[11, 22], [16, 15], [19, 21], [30, 23], [24, 34], [12, 33]],
      darkFacet: [[30, 23], [38, 17], [43, 29], [39, 41], [24, 34]],
      baseDark: [[9, 42], [6, 33], [12, 33], [24, 34], [39, 41]],
      palette: { base: '#867c74', light: '#b8aea3', mid: '#9b9187', dark: '#57504a', deep: '#3f3a36' },
      crack: [[26, 20], [29, 28], [24, 34]],
    },
    {
      pts: [[10, 42], [5, 34], [8, 24], [15, 13], [26, 13], [35, 16], [42, 26], [40, 38], [33, 42]],
      topFacet: [[8, 24], [15, 13], [26, 13], [35, 16], [26, 23], [14, 25]],
      midFacet: [[5, 34], [8, 24], [14, 25], [26, 23], [31, 33], [17, 36]],
      darkFacet: [[26, 23], [35, 16], [42, 26], [40, 38], [33, 42], [31, 33]],
      baseDark: [[10, 42], [5, 34], [17, 36], [31, 33], [33, 42]],
      palette: { base: '#968371', light: '#cbb7a2', mid: '#ad9984', dark: '#665749', deep: '#4c4036' },
      crack: [[16, 25], [20, 31], [17, 36]],
    },
    {
      pts: [[12, 42], [7, 35], [10, 20], [21, 9], [32, 13], [39, 23], [41, 35], [35, 42]],
      topFacet: [[10, 20], [21, 9], [32, 13], [26, 22], [15, 24]],
      midFacet: [[7, 35], [10, 20], [15, 24], [26, 22], [32, 32], [19, 36]],
      darkFacet: [[26, 22], [32, 13], [39, 23], [41, 35], [35, 42], [32, 32]],
      baseDark: [[12, 42], [7, 35], [19, 36], [32, 32], [35, 42]],
      palette: { base: '#7f7a78', light: '#b2acab', mid: '#948f8c', dark: '#54504f', deep: '#3b3838' },
      crack: [[22, 18], [26, 25], [31, 29]],
    },
  ];

  const fillPoly = (ox, pts, color) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(ox + pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) {
      ctx.lineTo(ox + pts[i][0], pts[i][1]);
    }
    ctx.closePath();
    ctx.fill();
  };

  for (let f = 0; f < frames; f++) {
    const ox = f * frameW;
    const v = variants[f];
    fillPoly(ox, v.pts, v.palette.base);
    fillPoly(ox, v.midFacet, v.palette.mid);
    fillPoly(ox, v.topFacet, v.palette.light);
    fillPoly(ox, v.darkFacet, v.palette.dark);
    fillPoly(ox, v.baseDark, v.palette.deep);

    // Subtle specular rim on top-left edge
    ctx.strokeStyle = '#dfd5c8';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(ox + v.topFacet[0][0] + 1, v.topFacet[0][1]);
    ctx.lineTo(ox + v.topFacet[1][0], v.topFacet[1][1] + 1);
    ctx.lineTo(ox + v.topFacet[2][0] - 1, v.topFacet[2][1] + 1);
    ctx.stroke();

    // Dark rock crack line
    ctx.strokeStyle = v.palette.deep;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(ox + v.crack[0][0], v.crack[0][1]);
    for (let i = 1; i < v.crack.length; i++) {
      ctx.lineTo(ox + v.crack[i][0], v.crack[i][1]);
    }
    ctx.stroke();
  }

  // Pixel-snap alpha & add crisp 1px dark retro sprite outline around each boulder
  const img = ctx.getImageData(0, 0, c.width, c.height);
  const d = img.data;
  const w = c.width;
  const h = c.height;
  for (let i = 0; i < d.length; i += 4) {
    d[i + 3] = d[i + 3] >= 128 ? 255 : 0;
  }
  const copy = new Uint8ClampedArray(d);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const idx = (y * w + x) * 4;
      if (copy[idx + 3] === 0) {
        const hasNeighbor =
          copy[((y - 1) * w + x) * 4 + 3] > 0 ||
          copy[((y + 1) * w + x) * 4 + 3] > 0 ||
          copy[(y * w + (x - 1)) * 4 + 3] > 0 ||
          copy[(y * w + (x + 1)) * 4 + 3] > 0;
        if (hasNeighbor) {
          d[idx] = 28;
          d[idx + 1] = 24;
          d[idx + 2] = 22;
          d[idx + 3] = 255;
        }
      }
    }
  }
  ctx.putImageData(img, 0, 0);

  return {
    canvas: c,
    frameW,
    frameH,
    frames,
  };
}

/**
 * Pixel-snap alpha and add a crisp 1px dark retro sprite outline around all opaque pixels.
 */
function applyPixelOutline(ctx, w, h, outlineRGB = [20, 26, 20]) {
  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    d[i + 3] = d[i + 3] >= 128 ? 255 : 0;
  }
  const copy = new Uint8ClampedArray(d);
  const [or, og, ob] = outlineRGB;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const idx = (y * w + x) * 4;
      if (copy[idx + 3] === 0) {
        const hasNeighbor =
          copy[((y - 1) * w + x) * 4 + 3] > 0 ||
          copy[((y + 1) * w + x) * 4 + 3] > 0 ||
          copy[(y * w + (x - 1)) * 4 + 3] > 0 ||
          copy[(y * w + (x + 1)) * 4 + 3] > 0;
        if (hasNeighbor) {
          d[idx] = or;
          d[idx + 1] = og;
          d[idx + 2] = ob;
          d[idx + 3] = 255;
        }
      }
    }
  }
  ctx.putImageData(img, 0, 0);
}

/**
 * Generate a 256x80 sprite sheet (4 distinct 64x80 16-bit pine & canyon evergreen tree sprites)
 * with shaded trunks, tiered jagged foliage boughs, sunlit top-left highlights, and 1px dark outlines.
 */
export function createTreeSpriteSheet() {
  const frameW = 64;
  const frameH = 80;
  const frames = 4;
  const c = document.createElement('canvas');
  c.width = frameW * frames;
  c.height = frameH;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingEnabled = false;

  const variants = [
    // 0: Classic tall alpine pine
    {
      trunkW: 10, trunkH: 20, trunkColor: '#6b4428', trunkLight: '#8c5c38', trunkDark: '#472c18',
      tiers: [
        { yTop: 40, yBot: 64, halfW: 25 },
        { yTop: 26, yBot: 49, halfW: 21 },
        { yTop: 14, yBot: 35, halfW: 16 },
        { yTop: 5,  yBot: 22, halfW: 10 },
      ],
      dark: '#194726', mid: '#266b36', light: '#44994a', hi: '#70bf5c',
    },
    // 1: Broad dark-spruce evergreen
    {
      trunkW: 11, trunkH: 18, trunkColor: '#5e3c24', trunkLight: '#7d5233', trunkDark: '#3d2515',
      tiers: [
        { yTop: 42, yBot: 66, halfW: 27 },
        { yTop: 27, yBot: 51, halfW: 22 },
        { yTop: 13, yBot: 36, halfW: 16 },
        { yTop: 6,  yBot: 22, halfW: 9 },
      ],
      dark: '#143c24', mid: '#1f5c35', light: '#35854b', hi: '#5ea864',
    },
    // 2: Sunlit olive / canyon pine
    {
      trunkW: 9, trunkH: 22, trunkColor: '#754e32', trunkLight: '#966846', trunkDark: '#4f321e',
      tiers: [
        { yTop: 38, yBot: 61, halfW: 23 },
        { yTop: 24, yBot: 46, halfW: 19 },
        { yTop: 12, yBot: 32, halfW: 14 },
        { yTop: 4,  yBot: 20, halfW: 8 },
      ],
      dark: '#284a22', mid: '#3e6e2e', light: '#62993e', hi: '#8dc255',
    },
    // 3: Compact bushy cedar
    {
      trunkW: 10, trunkH: 17, trunkColor: '#664026', trunkLight: '#875736', trunkDark: '#422816',
      tiers: [
        { yTop: 44, yBot: 67, halfW: 26 },
        { yTop: 30, yBot: 53, halfW: 22 },
        { yTop: 17, yBot: 39, halfW: 17 },
        { yTop: 8,  yBot: 25, halfW: 11 },
      ],
      dark: '#1b4a2b', mid: '#2c7040', light: '#4ba159', hi: '#78c96f',
    },
  ];

  for (let f = 0; f < frames; f++) {
    const ox = f * frameW;
    const v = variants[f];
    const cx = ox + frameW * 0.5;
    const baseY = 75;

    // Trunk (grounded at y=75)
    const tx = Math.round(cx - v.trunkW * 0.5);
    const ty = baseY - v.trunkH;
    ctx.fillStyle = v.trunkColor;
    ctx.fillRect(tx, ty, v.trunkW, v.trunkH);
    // Sunlit left bark edge & shaded right bark edge
    ctx.fillStyle = v.trunkLight;
    ctx.fillRect(tx, ty, Math.max(2, Math.floor(v.trunkW * 0.35)), v.trunkH);
    ctx.fillStyle = v.trunkDark;
    ctx.fillRect(tx + Math.ceil(v.trunkW * 0.65), ty, Math.ceil(v.trunkW * 0.35), v.trunkH);
    // Root flare at base
    ctx.fillStyle = v.trunkDark;
    ctx.fillRect(tx - 2, baseY - 4, v.trunkW + 4, 4);

    // Tiered pine boughs (bottom-up so upper tiers overlap cleanly)
    for (let t = 0; t < v.tiers.length; t++) {
      const tier = v.tiers[t];
      const hw = tier.halfW;
      const yTop = tier.yTop;
      const yBot = tier.yBot;

      // Full shaded silhouette
      ctx.fillStyle = v.dark;
      ctx.beginPath();
      ctx.moveTo(cx, yTop);
      ctx.lineTo(cx + hw, yBot - 3);
      ctx.lineTo(cx + hw * 0.68, yBot);
      ctx.lineTo(cx + hw * 0.32, yBot - 2);
      ctx.lineTo(cx, yBot + 1);
      ctx.lineTo(cx - hw * 0.32, yBot - 2);
      ctx.lineTo(cx - hw * 0.68, yBot);
      ctx.lineTo(cx - hw, yBot - 3);
      ctx.closePath();
      ctx.fill();

      // Mid-tone foliage body
      ctx.fillStyle = v.mid;
      ctx.beginPath();
      ctx.moveTo(cx, yTop);
      ctx.lineTo(cx + hw * 0.72, yBot - 5);
      ctx.lineTo(cx + hw * 0.25, yBot - 3);
      ctx.lineTo(cx - hw * 0.15, yBot - 2);
      ctx.lineTo(cx - hw * 0.72, yBot - 3);
      ctx.lineTo(cx - hw * 0.96, yBot - 4);
      ctx.closePath();
      ctx.fill();

      // Sunlit top-left foliage facet
      ctx.fillStyle = v.light;
      ctx.beginPath();
      ctx.moveTo(cx, yTop);
      ctx.lineTo(cx + hw * 0.16, yBot - 7);
      ctx.lineTo(cx - hw * 0.38, yBot - 5);
      ctx.lineTo(cx - hw * 0.86, yBot - 5);
      ctx.closePath();
      ctx.fill();

      // Crisp 16-bit sunlit tip highlight
      ctx.fillStyle = v.hi;
      ctx.beginPath();
      ctx.moveTo(cx - 1, yTop + 1);
      ctx.lineTo(cx - hw * 0.15, yTop + (yBot - yTop) * 0.55);
      ctx.lineTo(cx - hw * 0.55, yTop + (yBot - yTop) * 0.65);
      ctx.closePath();
      ctx.fill();
    }
  }

  applyPixelOutline(ctx, c.width, c.height, [16, 24, 18]);

  return {
    canvas: c,
    frameW,
    frameH,
    frames,
  };
}

/**
 * Generate a 192x32 sprite sheet (4 distinct 48x32 16-bit grass / scrub tuft sprites)
 * with fanned blades, sunlit tips, dark grounded base, and crisp 1px outlines.
 */
export function createGrassTuftSpriteSheet() {
  const frameW = 48;
  const frameH = 32;
  const frames = 4;
  const c = document.createElement('canvas');
  c.width = frameW * frames;
  c.height = frameH;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingEnabled = false;

  const palettes = [
    { dark: '#235224', mid: '#3c8532', light: '#68b842', hi: '#a6de5b' }, // Lush meadow green
    { dark: '#2b5723', mid: '#4c8c30', light: '#7ec244', hi: '#bae362' }, // Bright spring grass
    { dark: '#475224', mid: '#738236', light: '#a3ad4c', hi: '#d4d66b' }, // Sun-dried canyon scrub
    { dark: '#1e4a28', mid: '#31753b', light: '#57ab4d', hi: '#8cd466' }, // Deep alpine tuft
  ];

  // Blade definitions: [baseOffsetX, tipOffsetX, tipY, width]
  const bladeSets = [
    [[-9, -18, 12, 4], [-5, -10, 6, 4], [-1, -2, 4, 4], [3, 8, 7, 4], [7, 16, 13, 4], [-3, -14, 17, 3], [5, 13, 18, 3]],
    [[-10, -17, 14, 4], [-6, -12, 8, 4], [-2, -4, 5, 4], [2, 5, 4, 4], [6, 14, 9, 4], [9, 18, 15, 3]],
    [[-8, -16, 13, 4], [-4, -9, 7, 4], [0, 1, 5, 4], [4, 10, 8, 4], [8, 17, 14, 4], [-1, -6, 15, 3], [3, 12, 16, 3]],
    [[-9, -15, 11, 4], [-5, -7, 5, 4], [0, 3, 6, 4], [5, 12, 8, 4], [8, 18, 14, 4], [-6, -18, 17, 3]],
  ];

  for (let f = 0; f < frames; f++) {
    const ox = f * frameW;
    const cx = ox + frameW * 0.5;
    const baseY = 28;
    const pal = palettes[f];
    const blades = bladeSets[f];

    // Dark grounded clump base
    ctx.fillStyle = pal.dark;
    ctx.beginPath();
    ctx.ellipse(cx, baseY - 2, 12, 4, 0, 0, Math.PI * 2);
    ctx.fill();

    // Draw each fanned grass blade
    for (let i = 0; i < blades.length; i++) {
      const [bxOff, txOff, tipY, bw] = blades[i];
      const bx = cx + bxOff;
      const tx = cx + txOff;

      // Shadowed blade body
      ctx.fillStyle = pal.dark;
      ctx.beginPath();
      ctx.moveTo(bx - bw * 0.6, baseY);
      ctx.lineTo(tx, tipY);
      ctx.lineTo(bx + bw * 0.6, baseY);
      ctx.closePath();
      ctx.fill();

      // Mid-tone blade
      ctx.fillStyle = pal.mid;
      ctx.beginPath();
      ctx.moveTo(bx - bw * 0.45, baseY - 1);
      ctx.lineTo(tx, tipY);
      ctx.lineTo(bx + bw * 0.35, baseY - 2);
      ctx.closePath();
      ctx.fill();

      // Sunlit upper half
      const midX = (bx + tx) * 0.5;
      const midY = (baseY + tipY) * 0.5;
      ctx.fillStyle = i % 2 === 0 ? pal.hi : pal.light;
      ctx.beginPath();
      ctx.moveTo(midX - bw * 0.28, midY + 1);
      ctx.lineTo(tx, tipY);
      ctx.lineTo(midX + bw * 0.22, midY);
      ctx.closePath();
      ctx.fill();
    }
  }

  applyPixelOutline(ctx, c.width, c.height, [18, 28, 16]);

  return {
    canvas: c,
    frameW,
    frameH,
    frames,
  };
}

function countMapAssetFiles(mapDef) {
  if (!mapDef || !mapDef.assets) return 3;
  let count = 3;
  if (mapDef.assets.mud) count += 1;
  if (mapDef.assets.scenery) count += 1;
  return count;
}

/** Widths the HUDs draw the radio portraits at: 16:9 race, 4:3 race, split screen. */
const RADIO_PORTRAIT_WIDTHS = [161, 150, 95];
/** Rivals whose portraits tools/prepare-radio-portraits.mjs cuts. */
const VILLAIN_IDS = ['viper', 'shortcut', 'wrecker', 'ironclad'];
const radioPortraitSprites = new WeakMap(); // source image -> Map(width -> canvas)

/**
 * The portrait scaled to `width`, made once. Drawing the full-size PNG straight to the HUD makes the
 * browser decode it on its first appearance, which costs a whole frame in the middle of a race.
 */
export function getRadioPortraitSprite(img, width) {
  let sizes = radioPortraitSprites.get(img);
  if (!sizes) radioPortraitSprites.set(img, (sizes = new Map()));
  let sprite = sizes.get(width);
  if (!sprite) {
    sprite = document.createElement('canvas');
    sprite.width = width;
    sprite.height = Math.max(1, Math.round(width * (img.naturalHeight / img.naturalWidth)));
    const ctx = sprite.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, sprite.width, sprite.height);
    ctx.getImageData(0, 0, 1, 1); // canvas drawing is deferred: this makes the decode happen now
    sizes.set(width, sprite);
  }
  return sprite;
}

export async function loadAllAssets(initialMap = MAPS[0], onProgress) {
  const mapDef = initialMap || MAPS[0];
  bootProgressTotal = PARTS_LIST.length + countMapAssetFiles(mapDef) + 15 + VILLAIN_IDS.length + SKY_IMAGE_PATHS.length;
  bootProgressDone = 0;
  bootProgressCb = onProgress || null;
  if (bootProgressCb) {
    bootProgressCb({ loaded: 0, total: bootProgressTotal, label: 'LOADING ASSETS' });
  }

  try {
  const partIconPromises = PARTS_LIST.map((part) =>
    loadImage(part.icon)
      .then((img) => [part.id, img])
      .catch(() => [part.id, null])
  );

  const [
    carSheetImg,
    suvSheetImg,
    cherokeeSheetImg,
    truckSheetImg,
    minivanSheetImg,
    trailerSmallImg,
    trailerMediumImg,
    trailerLargeImg,
    controlsSnesImg,
    controlsKeyboardImg,
    pitGirlRadioImg,
    aceRadioImg,
    davidRadioImg,
    gravelRadioImg,
    markRadioImg,
    villainRadioImgs,
    mapBundle,
    iconEntries,
    skyImages,
  ] = await Promise.all([
    loadImage('assets/car-sprites.png'),
    loadImage('assets/suv-sprites.png'),
    loadImage('assets/cherokee-sprites.png'),
    loadImage('assets/truck-sprites.png'),
    loadImage('assets/minivan-sprites.png'),
    loadImage('assets/trailer-small-sprites.png').catch(() => null),
    loadImage('assets/trailer-medium-sprites.png').catch(() => null),
    loadImage('assets/trailer-large-sprites.png').catch(() => null),
    loadImage('assets/ui/controls-snes.png').catch(() => null),
    loadImage('assets/ui/controls-keyboard.png').catch(() => null),
    loadImage('assets/gfx/pit_girl_radio_cropped.png').catch(() => null),
    loadImage('assets/gfx/ace_cropped.png').catch(() => null),
    loadImage('assets/gfx/david_cropped.png').catch(() => null),
    loadImage('assets/gfx/gravel_cropped.png').catch(() => null),
    loadImage('assets/gfx/mark_cropped.png').catch(() => null),
    Promise.all(VILLAIN_IDS.map((id) => loadImage(`assets/gfx/${id}_cropped.png`).catch(() => null))),
    loadMapBundle(initialMap),
    Promise.all(partIconPromises),
    Promise.all(SKY_IMAGE_PATHS.map((src) => loadImage(src).catch(() => null))),
  ]);
  setSkyImages(skyImages);

  const radioPortraits = {
    pit_girl: pitGirlRadioImg,
    ace: aceRadioImg,
    david: davidRadioImg,
    gravel: gravelRadioImg,
    mark: markRadioImg,
    ...Object.fromEntries(VILLAIN_IDS.map((id, i) => [id, villainRadioImgs[i]])),
  };
  for (const img of Object.values(radioPortraits)) {
    if (img) for (const width of RADIO_PORTRAIT_WIDTHS) getRadioPortraitSprite(img, width);
  }

  const partIcons = new Map();
  for (const [id, img] of iconEntries) {
    partIcons.set(id, img || createProceduralPartIcon(id));
  }

  const bodyBaseSheets = {
    car: carSheetImg,
    suv: suvSheetImg,
    cherokee: cherokeeSheetImg,
    truck: truckSheetImg,
    minivan: minivanSheetImg,
  };

  const suvSheets = new Map();
  for (const v of VEHICLES) {
    const baseImg = bodyBaseSheets[v.body] || suvSheetImg;
    suvSheets.set(v.id, createTintedSpriteSheet(baseImg, v.color));
  }
  // Mom's Minivan is not a garage livery. Keep its sheet off the player_suv slot.
  if (minivanSheetImg) {
    suvSheets.set('mom_minivan', createTintedSpriteSheet(minivanSheetImg, [246, 244, 238]));
  }

  return {
    ...mapBundle,
    suvSheetImg,
    bodyBaseSheets,
    suvSheets,
    trailerSheets: {
      small: trailerSmallImg,
      medium: trailerMediumImg,
      large: trailerLargeImg,
    },
    partIcons,
    controlsSnesImg,
    controlsKeyboardImg,
    pitGirlRadioImg,
    radioPortraits,
    boulderSheet: createBoulderSpriteSheet(),
    treeSheet: createTreeSpriteSheet(),
    grassTuftSheet: createGrassTuftSpriteSheet(),
  };
  } finally {
    bootProgressCb = null;
  }
}

export const PLAYER2_VEHICLE_ID = 'player2_suv';
export const MOM_MINIVAN_VEHICLE_ID = 'mom_minivan';

/** Sprite for a racer. Mom's Minivan never falls through to the garage car's sheet. */
export function getRacerSpriteSheet(assets, racer) {
  if (!assets) return null;
  const sheets = assets.suvSheets;
  if (racer && racer.isDummy) return getDummyCarSpriteSheet(assets, racer);
  const isMinivan = Boolean(
    racer && (racer.body === 'minivan' || racer.vehicleId === MOM_MINIVAN_VEHICLE_ID)
  );
  if (isMinivan) {
    const dedicated = sheets && sheets.get(MOM_MINIVAN_VEHICLE_ID);
    if (dedicated) return dedicated;
    const base = assets.bodyBaseSheets && assets.bodyBaseSheets.minivan;
    if (base) return base;
  }
  if (racer && sheets) {
    const tinted = sheets.get(racer.vehicleId);
    if (tinted) return tinted;
  }
  return assets.suvSheetImg || null;
}

/**
 * Sprite for a parked dummy car (track.dummyCars): its body sheet tinted to its paint,
 * created on first use and cached in assets.suvSheets under the car's `vehicleId` key.
 * Returns null until the body sheets have loaded.
 */
export function getDummyCarSpriteSheet(assets, car) {
  if (!assets || !car) return null;
  if (!assets.suvSheets) assets.suvSheets = new Map();
  const cached = assets.suvSheets.get(car.vehicleId);
  if (cached) return cached;
  const bases = assets.bodyBaseSheets;
  const baseImg = (bases && (bases[car.body] || bases.suv)) || assets.suvSheetImg;
  if (!baseImg || !baseImg.width) return null;
  const sheet = createTintedSpriteSheet(baseImg, car.color || [212, 226, 244]);
  assets.suvSheets.set(car.vehicleId, sheet);
  return sheet;
}

export function applyPlayerLivery(assets, colorRGB, body = 'suv') {
  if (!assets || !assets.suvSheetImg || !colorRGB) return;
  const baseImg = (assets.bodyBaseSheets && assets.bodyBaseSheets[body]) || assets.suvSheetImg;
  assets.suvSheets.set(VEHICLES[0].id, createTintedSpriteSheet(baseImg, colorRGB));
}

export function getPlayer2Color(p1ColorRGB) {
  if (!p1ColorRGB) return [255, 92, 48];
  const [r, g, b] = p1ColorRGB;
  // If Player 1 is already warm red/orange, give Player 2 vivid emerald; otherwise rally orange-red
  if (r > 180 && b < 110) return [44, 232, 128];
  return [255, 92, 48];
}

export function applyPlayer2Livery(assets, colorRGB, body = 'suv') {
  if (!assets || !assets.suvSheetImg || !colorRGB) return;
  const baseImg = (assets.bodyBaseSheets && assets.bodyBaseSheets[body]) || assets.suvSheetImg;
  assets.suvSheets.set(PLAYER2_VEHICLE_ID, createTintedSpriteSheet(baseImg, colorRGB));
}

export function applyCustomLivery(assets, vehicleId, colorRGB, body = 'suv') {
  if (!assets || !assets.suvSheetImg || !vehicleId || !colorRGB) return;
  const baseImg = (assets.bodyBaseSheets && assets.bodyBaseSheets[body]) || assets.suvSheetImg;
  assets.suvSheets.set(vehicleId, createTintedSpriteSheet(baseImg, colorRGB));
}
