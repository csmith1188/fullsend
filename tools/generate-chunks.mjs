// Write the starter 1024x1024 chunk catalog under custom-chunks/<id>/.
//   node tools/generate-chunks.mjs

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import {
  CHUNK_SIZE,
  generateChunkLayers,
  listStarterChunkDefs,
  validateChunkDef,
} from '../public/src/map-chunks.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'custom-chunks');

function writePng(file, w, h, data) {
  const png = new PNG({ width: w, height: h });
  png.data = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  fs.writeFileSync(file, PNG.sync.write(png, { colorType: 6 }));
}

function previewOf(visual) {
  const n = CHUNK_SIZE;
  const out = new Uint8Array(n * n * 4);
  out.set(visual);
  return out;
}

fs.mkdirSync(OUT, { recursive: true });
for (const def of listStarterChunkDefs()) {
  const problems = validateChunkDef(def);
  if (problems.length) {
    console.error(def.id, problems);
    process.exitCode = 1;
    continue;
  }
  const layers = generateChunkLayers(def);
  const dir = path.join(OUT, def.id);
  fs.mkdirSync(dir, { recursive: true });
  const json = {
    ...def,
    assets: {
      map: `${def.id}-map.png`,
      preview: `${def.id}-preview.png`,
      surface: `${def.id}-surface.png`,
      height: `${def.id}-height.png`,
      mud: `${def.id}-mud.png`,
      scenery: `${def.id}-scenery.png`,
    },
  };
  fs.writeFileSync(path.join(dir, 'chunk.json'), `${JSON.stringify(json, null, 2)}\n`);
  writePng(path.join(dir, `${def.id}-map.png`), CHUNK_SIZE, CHUNK_SIZE, layers.visual);
  writePng(path.join(dir, `${def.id}-preview.png`), CHUNK_SIZE, CHUNK_SIZE, previewOf(layers.visual));
  writePng(path.join(dir, `${def.id}-surface.png`), CHUNK_SIZE, CHUNK_SIZE, layers.surface);
  writePng(path.join(dir, `${def.id}-height.png`), CHUNK_SIZE, CHUNK_SIZE, layers.heightRgba);
  writePng(path.join(dir, `${def.id}-mud.png`), CHUNK_SIZE, CHUNK_SIZE, layers.mud);
  writePng(path.join(dir, `${def.id}-scenery.png`), CHUNK_SIZE, CHUNK_SIZE, layers.scenery);
  console.log(`wrote custom-chunks/${def.id}`);
}
