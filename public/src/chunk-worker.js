// Off-main-thread generate/load for map chunks. Not a rule module.

import { CHUNK_SIZE, generateChunkLayers, generateFieldLayers, getStarterChunkDef, rotateChunkLayers } from './map-chunks.js';
import { decodeTrackHeight } from './height-codec.js';

function copyBuf(src) {
  const out = new Uint8ClampedArray(src.length);
  out.set(src);
  return out;
}

function packLayers(layers) {
  return {
    width: layers.width,
    height: layers.height,
    visual: copyBuf(layers.visual),
    surface: copyBuf(layers.surface),
    mud: copyBuf(layers.mud),
    scenery: copyBuf(layers.scenery),
    heightValues: new Float32Array(layers.heightValues),
    heightRgba: copyBuf(layers.heightRgba),
    sockets: layers.sockets || [],
    controlPoints: layers.controlPoints || [],
  };
}

async function decodePng(url) {
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) return null;
  const blob = await res.blob();
  if (typeof createImageBitmap !== 'function') return null;
  const bmp = await createImageBitmap(blob);
  const canvas = typeof OffscreenCanvas !== 'undefined'
    ? new OffscreenCanvas(bmp.width, bmp.height)
    : null;
  if (!canvas) return null;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(bmp, 0, 0);
  const img = ctx.getImageData(0, 0, bmp.width, bmp.height);
  return { width: img.width, height: img.height, data: img.data };
}

async function loadSaved(id, baseUrl) {
  const root = `${baseUrl || ''}/custom-chunks/${id}`;
  const res = await fetch(`${root}/chunk.json`, { cache: 'no-store' });
  if (!res.ok) return null;
  const def = await res.json();
  const [map, surface, height, mud, scenery] = await Promise.all([
    decodePng(`${root}/${def.assets?.map || `${id}-map.png`}`),
    decodePng(`${root}/${def.assets?.surface || `${id}-surface.png`}`),
    decodePng(`${root}/${def.assets?.height || `${id}-height.png`}`),
    decodePng(`${root}/${def.assets?.mud || `${id}-mud.png`}`),
    decodePng(`${root}/${def.assets?.scenery || `${id}-scenery.png`}`),
  ]);
  // A chunk saved at another size is stale: generate it instead.
  if (!map || !surface || !height || map.width !== CHUNK_SIZE) return null;
  const heightObj = decodeTrackHeight(height, def);
  const empty = generateFieldLayers();
  return {
    def,
    layers: {
      width: CHUNK_SIZE,
      height: CHUNK_SIZE,
      visual: map.data,
      surface: surface.data,
      mud: mud ? mud.data : empty.mud,
      scenery: scenery ? scenery.data : empty.scenery,
      heightValues: heightObj.values,
      heightRgba: height.data,
      sockets: def.sockets || [],
      controlPoints: def.controlPoints || [],
    },
  };
}

/** Posts layers rotated by `turns`, handing their buffers over instead of copying them. */
function reply(reqId, packed, turns) {
  if (!packed) {
    self.postMessage({ reqId, ok: true, packed: null });
    return;
  }
  const layers = packLayers(rotateChunkLayers(packed.layers, turns || 0));
  const buffers = Object.values(layers).filter(ArrayBuffer.isView).map((v) => v.buffer);
  self.postMessage({ reqId, ok: true, packed: { def: packed.def, layers } }, buffers);
}

self.onmessage = async (ev) => {
  const msg = ev.data || {};
  const id = msg.reqId;
  try {
    if (msg.type === 'load') {
      reply(id, await loadSaved(msg.id, msg.baseUrl || ''), msg.turns);
      return;
    }
    const def = msg.def || getStarterChunkDef(msg.id) || { type: 'field' };
    const layers = (!def || def.type === 'field') ? generateFieldLayers() : generateChunkLayers(def);
    reply(id, { def, layers }, msg.turns);
  } catch (err) {
    self.postMessage({ reqId: id, ok: false, error: err && err.message ? err.message : String(err) });
  }
};
