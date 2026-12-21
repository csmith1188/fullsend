// Heightmap PNG encodings (isomorphic, no DOM).
//
// Every reader of a *-height.png goes through decodeHeightValues so the browser, the server,
// the replay verifier and the tools can never disagree about terrain.
//
//   (default)  8-bit: red channel, 0..255 -> 0..maxHeight. All shipped race maps use this.
//   'rg16'     16-bit: red = high byte, green = low byte, 0..65535 -> 0..maxHeight. Blue repeats
//              the high byte, so an old 8-bit reader still sees roughly the right terrain.
//              Used by calibrated dev maps whose fixtures need grades exact to 0.5%.

import { MAX_TERRAIN_HEIGHT } from './track-data.js';

export const HEIGHT_ENCODINGS = Object.freeze({ BYTE: 'r8', RG16: 'rg16' });

export function heightEncodingOf(mapDef) {
  return mapDef && mapDef.heightEncoding === HEIGHT_ENCODINGS.RG16 ? HEIGHT_ENCODINGS.RG16 : HEIGHT_ENCODINGS.BYTE;
}

export function maxHeightOf(mapDef) {
  return (mapDef && mapDef.maxHeight) || MAX_TERRAIN_HEIGHT;
}

/**
 * RGBA pixel bytes -> Float32Array of heights in world units.
 * The 8-bit path is the exact expression the game always used, so existing maps decode bit-for-bit.
 */
export function decodeHeightValues(rgba, width, height, mapDef) {
  const total = width * height;
  const values = new Float32Array(total);
  const maxHeight = maxHeightOf(mapDef);
  if (heightEncodingOf(mapDef) === HEIGHT_ENCODINGS.RG16) {
    const scale = maxHeight / 65535;
    for (let i = 0; i < total; i++) values[i] = (rgba[i * 4] * 256 + rgba[i * 4 + 1]) * scale;
  } else {
    const scale = maxHeight / 255;
    for (let i = 0; i < total; i++) values[i] = rgba[i * 4] * scale;
  }
  return values;
}

/** Decode to the { width, height, maxHeight, values } object Track expects. */
export function decodeTrackHeight(image, mapDef) {
  return {
    width: image.width,
    height: image.height,
    maxHeight: maxHeightOf(mapDef),
    values: decodeHeightValues(image.data, image.width, image.height, mapDef),
  };
}

/** Heights in world units -> RGBA bytes in the given encoding (for generators). */
export function encodeHeightValues(values, maxHeight, encoding = HEIGHT_ENCODINGS.BYTE) {
  const rgba = new Uint8Array(values.length * 4);
  const rg16 = encoding === HEIGHT_ENCODINGS.RG16;
  const top = rg16 ? 65535 : 255;
  for (let i = 0; i < values.length; i++) {
    const q = Math.max(0, Math.min(top, Math.round((values[i] / maxHeight) * top)));
    const hi = rg16 ? q >> 8 : q;
    const lo = rg16 ? q & 255 : q;
    rgba[i * 4] = hi;
    rgba[i * 4 + 1] = lo;
    rgba[i * 4 + 2] = hi;
    rgba[i * 4 + 3] = 255;
  }
  return rgba;
}
