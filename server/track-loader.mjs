import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { PNG } from 'pngjs';
import { MAPS, MAX_TERRAIN_HEIGHT } from '../../../../Documents/GitHub/fullsend/public/src/track-data.js';
import { Track } from '../../../../Documents/GitHub/fullsend/public/src/track.js';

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
export function loadServerTrack(mapDefOrId, isRain = false) {
  const mapDef = typeof mapDefOrId === 'string'
    ? (MAPS.find((m) => m.id === mapDefOrId) || MAPS[0])
    : (mapDefOrId || MAPS[0]);

  const rainFlag = Boolean(isRain);
  const cacheKey = `${mapDef.id}:${rainFlag ? 'rain' : 'dry'}`;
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

  const totalPx = heightPng.width * heightPng.height;
  const heightValues = new Float32Array(totalPx);
  const maxHeight = mapDef.maxHeight || MAX_TERRAIN_HEIGHT;
  const scale = maxHeight / 255;
  for (let i = 0; i < totalPx; i++) {
    heightValues[i] = heightPng.data[i * 4] * scale;
  }

  const trackHeight = {
    width: heightPng.width,
    height: heightPng.height,
    maxHeight,
    values: heightValues,
  };

  const track = new Track(trackSurface, trackHeight, mapDef, trackMud, trackScenery);
  trackCache.set(cacheKey, track);
  return track;
}
