// Browser/Node helpers to turn generated or decoded chunk layers into atlas-ready assets.

import { decodeTrackHeight } from './height-codec.js';
import {
  CHUNK_SIZE,
  generateChunkLayers,
  generateFieldLayers,
  getStarterChunkDef,
} from './map-chunks.js';

export function layersFromDecoded({ map, surface, height, mud, scenery, def }) {
  const heightObj = height.values
    ? height
    : decodeTrackHeight(height, def);
  return {
    width: CHUNK_SIZE,
    height: CHUNK_SIZE,
    visual: map.data || map,
    surface: surface.data || surface,
    mud: (mud && (mud.data || mud)) || generateFieldLayers().mud,
    scenery: (scenery && (scenery.data || scenery)) || generateFieldLayers().scenery,
    heightValues: heightObj.values,
    heightRgba: height.data || height,
    sockets: def.sockets || [],
    controlPoints: def.controlPoints || [],
  };
}

export function generateLayersForId(id) {
  const def = getStarterChunkDef(id);
  if (!def) return generateFieldLayers();
  return generateChunkLayers(def);
}

export async function fetchChunkLayers(id, baseUrl = '') {
  const defUrl = `${baseUrl}/custom-chunks/${id}/chunk.json`;
  const res = await fetch(defUrl, { cache: 'no-store' });
  if (!res.ok) return null;
  const def = await res.json();
  const loadImg = async (name) => {
    const r = await fetch(`${baseUrl}/custom-chunks/${id}/${name}`, { cache: 'no-store' });
    if (!r.ok) return null;
    const blob = await r.blob();
    if (typeof createImageBitmap !== 'function') return null;
    const bmp = await createImageBitmap(blob);
    let canvas = null;
    if (typeof OffscreenCanvas !== 'undefined') canvas = new OffscreenCanvas(bmp.width, bmp.height);
    else if (typeof document !== 'undefined') {
      canvas = document.createElement('canvas');
      canvas.width = bmp.width;
      canvas.height = bmp.height;
    }
    if (!canvas) return null;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bmp, 0, 0);
    const img = ctx.getImageData(0, 0, bmp.width, bmp.height);
    return { width: img.width, height: img.height, data: img.data };
  };
  const [map, surface, height, mud, scenery] = await Promise.all([
    loadImg(def.assets?.map || `${id}-map.png`),
    loadImg(def.assets?.surface || `${id}-surface.png`),
    loadImg(def.assets?.height || `${id}-height.png`),
    loadImg(def.assets?.mud || `${id}-mud.png`),
    loadImg(def.assets?.scenery || `${id}-scenery.png`),
  ]);
  if (!map || !surface || !height || map.width !== CHUNK_SIZE) return null;
  return { def, layers: layersFromDecoded({ map, surface, height, mud, scenery, def }) };
}
