// Generate or load chunk layers, preferring a Worker so the drive loop stays free.
// Not a rule module.

import { generateChunkLayers, generateFieldLayers, getStarterChunkDef, rotateChunkLayers } from './map-chunks.js';
import { fetchChunkLayers } from './chunk-assets.js';

let worker = null;
let nextId = 1;
const waiting = new Map();
let workerFailed = false;

function layersFor(def) {
  if (!def || def.type === 'field') return generateFieldLayers();
  return generateChunkLayers(def);
}

function ensureWorker() {
  if (workerFailed || worker) return worker;
  if (typeof Worker === 'undefined') {
    workerFailed = true;
    return null;
  }
  try {
    worker = new Worker(new URL('./chunk-worker.js', import.meta.url), { type: 'module' });
    if (typeof worker.unref === 'function') worker.unref();
    worker.onmessage = (ev) => {
      const msg = ev.data || {};
      const slot = waiting.get(msg.reqId);
      if (!slot) return;
      waiting.delete(msg.reqId);
      if (msg.ok) slot.resolve(msg.packed);
      else slot.reject(new Error(msg.error || 'chunk worker failed'));
    };
    worker.onerror = () => {
      workerFailed = true;
      for (const slot of waiting.values()) slot.reject(new Error('chunk worker error'));
      waiting.clear();
      worker = null;
    };
    return worker;
  } catch {
    workerFailed = true;
    return null;
  }
}

function askWorker(payload) {
  const w = ensureWorker();
  if (!w) return Promise.reject(new Error('no worker'));
  const reqId = nextId++;
  return new Promise((resolve, reject) => {
    waiting.set(reqId, { resolve, reject });
    w.postMessage({ ...payload, reqId });
  });
}

/**
 * Load a saved chunk when present, otherwise generate from the type recipe.
 * Layers come back rotated by `turns`; the returned def is not.
 */
export async function realizeChunkLayers({ def, id, tryLoad = true, baseUrl = '', turns = 0 } = {}) {
  const chunkId = id || (def && def.id);
  if (tryLoad && chunkId && (!def || def.type !== 'field')) {
    try {
      const packed = await askWorker({ type: 'load', id: chunkId, baseUrl, turns });
      if (packed && packed.layers) return { ...packed, source: 'load' };
    } catch {
      try {
        const packed = await fetchChunkLayers(chunkId, baseUrl);
        if (packed && packed.layers) return { ...packed, layers: rotateChunkLayers(packed.layers, turns), source: 'load' };
      } catch {
        /* generate below */
      }
    }
  }
  const recipe = def || getStarterChunkDef(chunkId);
  try {
    const packed = await askWorker({ type: 'generate', id: chunkId, def: recipe, turns });
    if (packed && packed.layers) return { ...packed, source: 'generate' };
  } catch {
    /* main thread fallback */
  }
  return { def: recipe, layers: rotateChunkLayers(layersFor(recipe), turns), source: 'generate' };
}
