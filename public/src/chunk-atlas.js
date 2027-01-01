// CPU atlas packing for streamed 512x512 chunks. Render-only, not a rule module.

import { CHUNK_SIZE, chunkKey } from './map-chunks.js';

export const ATLAS_SLOTS = 8;
export const ATLAS_SIZE = ATLAS_SLOTS * CHUNK_SIZE;
export const SLOT_MAP_SIZE = 32;

export function packChunkHeightWater(chunk, maxHeight) {
  const n = CHUNK_SIZE;
  const packed = new Uint8Array(n * n * 4);
  const invMax = 255 / maxHeight;
  const water = chunk.waterLevelMap;
  for (let i = 0; i < n * n; i++) {
    const o = i << 2;
    const th = chunk.heightValues[i];
    packed[o] = Math.max(0, Math.min(255, Math.round(th * invMax)));
    if (water) {
      const wl = water[i];
      if (wl > th) {
        packed[o + 1] = Math.max(0, Math.min(255, Math.round(wl * invMax)));
        packed[o + 2] = 255;
      }
    }
    packed[o + 3] = 255;
  }
  return packed;
}

export function slotOrigin(slot) {
  return {
    x: (slot % ATLAS_SLOTS) * CHUNK_SIZE,
    y: Math.floor(slot / ATLAS_SLOTS) * CHUNK_SIZE,
  };
}

export function buildSlotMap(track, originCx, originCy) {
  const data = new Uint8Array(SLOT_MAP_SIZE * SLOT_MAP_SIZE * 4);
  for (const chunk of track.chunks.values()) {
    const rx = chunk.cx - originCx;
    const ry = chunk.cy - originCy;
    if (rx < 0 || ry < 0 || rx >= SLOT_MAP_SIZE || ry >= SLOT_MAP_SIZE) continue;
    const o = (ry * SLOT_MAP_SIZE + rx) * 4;
    data[o] = (chunk.slot + 1) & 255;
    data[o + 3] = 255;
  }
  return data;
}

export function atlasOriginFor(track, x, y) {
  const cx = Math.floor(x / CHUNK_SIZE);
  const cy = Math.floor(y / CHUNK_SIZE);
  return { cx: cx - (SLOT_MAP_SIZE >> 1), cy: cy - (SLOT_MAP_SIZE >> 1) };
}

export { chunkKey };
