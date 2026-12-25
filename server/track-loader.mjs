import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { PNG } from 'pngjs';
import { MAPS } from '../public/src/track-data.js';
import { decodeTrackHeight } from '../public/src/height-codec.js';
import { Track } from '../public/src/track.js';
import { weatherUsesMudLayer } from '../public/src/config.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');

const trackCache = new Map();

function decodePngFile(relAssetPath) {
  const fullPath = path.join(PUBLIC_DIR, relAssetPath);
  const raw = fs.readFileSync(fullPath);
  return PNG.sync.read(raw);
}

/**
 * Load and cache a server-side Track instance (surface + heightmap + optional rain mud PNGs) for a mapDef.
 */
export function loadServerTrack(mapDefOrId, isRain = false, weather = null) {
  const mapDef = typeof mapDefOrId === 'string'
    ? MAPS.find((m) => m.id === mapDefOrId)
    : mapDefOrId;
  if (!mapDef) throw new Error(`Unknown map: ${mapDefOrId}`);

  const mode = weather || (isRain ? 'rain' : 'clear');
  const rainFlag = weatherUsesMudLayer(mode) || (!weather && Boolean(isRain));
  const cacheKey = `${mapDef.id}:${mode}`;
  if (trackCache.has(cacheKey)) {
    return trackCache.get(cacheKey);
  }

  const surfacePng = decodePngFile(mapDef.assets.surface);
  const heightPng = decodePngFile(mapDef.assets.height);

  const trackSurface = {
    width: surfacePng.width,
    height: surfacePng.height,
    data: surfacePng.data,
  };

  let trackMud = null;
  if (rainFlag && mapDef.assets && mapDef.assets.mud) {
    const mudFullPath = path.join(PUBLIC_DIR, mapDef.assets.mud);
    if (fs.existsSync(mudFullPath)) {
      const mudPng = decodePngFile(mapDef.assets.mud);
      trackMud = {
        width: mudPng.width,
        height: mudPng.height,
        data: mudPng.data,
      };
    }
  }

  let trackScenery = null;
  if (mapDef.assets && mapDef.assets.scenery) {
    const sceneryFullPath = path.join(PUBLIC_DIR, mapDef.assets.scenery);
    if (fs.existsSync(sceneryFullPath)) {
      const sceneryPng = decodePngFile(mapDef.assets.scenery);
      trackScenery = {
        width: sceneryPng.width,
        height: sceneryPng.height,
        data: sceneryPng.data,
      };
    }
  }

  const trackHeight = decodeTrackHeight(heightPng, mapDef);

  const track = new Track(trackSurface, trackHeight, mapDef, trackMud, trackScenery);
  track.setWeather(mode);
  trackCache.set(cacheKey, track);
  return track;
}
