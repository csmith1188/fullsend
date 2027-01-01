// Turn 8-bit terraces in 16-bit heightmaps into slopes (see tools/height-terraces.mjs).
//
//   npm run smooth-heights                     every rg16 race map, and every rg16 map in custom-maps/
//   npm run smooth-heights -- titan-endurance  only the named maps
//   npm run smooth-heights -- --check          report terraced maps and exit 1 if any (writes nothing)
//
// Rewrites the height PNG in place. Maps with real 16-bit heights and 8-bit maps are left alone.
// Afterwards run `npm run bake-routes -- --stale`: the route bake key includes the heightmap.
import fs from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';
import { MAPS } from '../public/src/track-data.js';
import { HEIGHT_ENCODINGS, heightEncodingOf, maxHeightOf } from '../public/src/height-codec.js';
import { LEVEL_16, rg16Values, smoothTerraces, terraceShare, terraceStep } from './height-terraces.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
// A real 16-bit map lands on an 8-bit level now and then (0-2.4% on the shipped ones).
export const TERRACED_SHARE = 0.05;

/** Every map whose height PNG is flagged 16-bit: [{ id, mapDef, file }]. */
export function rg16Maps() {
  const out = MAPS.map((mapDef) => ({ id: mapDef.id, mapDef, file: path.join(ROOT, 'public', mapDef.assets.height) }));
  const customDir = path.join(ROOT, 'custom-maps');
  for (const id of fs.existsSync(customDir) ? fs.readdirSync(customDir) : []) {
    const def = path.join(customDir, id, 'track-data.json');
    const file = path.join(customDir, id, `${id}-height.png`);
    if (fs.existsSync(def) && fs.existsSync(file)) out.push({ id, mapDef: JSON.parse(fs.readFileSync(def, 'utf8')), file });
  }
  return out.filter((m) => heightEncodingOf(m.mapDef) === HEIGHT_ENCODINGS.RG16);
}

function main() {
  const args = process.argv.slice(2);
  const check = args.includes('--check');
  const ids = args.filter((a) => !a.startsWith('--'));
  const all = rg16Maps();
  const unknown = ids.filter((id) => !all.some((m) => m.id === id));
  if (unknown.length) {
    console.error(`No 16-bit map called ${unknown.join(', ')}`);
    process.exit(2);
  }
  let terraced = 0;
  for (const { id, mapDef, file } of all) {
    if (ids.length && !ids.includes(id)) continue;
    const png = PNG.sync.read(fs.readFileSync(file));
    const values = rg16Values(png.data);
    const share = terraceShare(values);
    const label = `${id}: ${(share * 100).toFixed(1)}% of pixels on ${terraceStep(mapDef).toFixed(3)} wu steps`;
    if (share <= TERRACED_SHARE) {
      console.log(`${label}, ok`);
      continue;
    }
    terraced++;
    if (check) {
      console.log(`${label}, TERRACED`);
      continue;
    }
    const smooth = smoothTerraces(values, png.width, png.height);
    let moved = 0;
    for (let i = 0; i < smooth.length; i++) {
      moved = Math.max(moved, Math.abs(smooth[i] - values[i]));
      png.data[i * 4] = smooth[i] >> 8;
      png.data[i * 4 + 1] = smooth[i] & 255;
      png.data[i * 4 + 2] = smooth[i] >> 8;
      png.data[i * 4 + 3] = 255;
    }
    fs.writeFileSync(file, PNG.sync.write(png, { colorType: 2, inputColorType: 6, deflateStrategy: 0 }));
    console.log(`${label}, smoothed (moved at most ${((moved / 65535) * maxHeightOf(mapDef)).toFixed(3)} wu, ${(moved / LEVEL_16).toFixed(2)} steps)`);
  }
  if (check && terraced) {
    console.error(`${terraced} map(s) are 8-bit terraces flagged as 16-bit: run npm run smooth-heights`);
    process.exit(1);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) main();
