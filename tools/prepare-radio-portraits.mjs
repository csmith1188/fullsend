// Cuts the villains' radio portraits (head and shoulders) from their full-body pictures into
// public/assets/gfx/<id>_cropped.png, in the same shape as the other radio portraits.
// Run: node tools/prepare-radio-portraits.mjs
//      node tools/prepare-radio-portraits.mjs --check   verifies the files are up to date

import fs from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const CHECK = process.argv.includes('--check');

// Same width:height as the hand-cut portraits (692x680). The HUD scales them down.
const W = 420;
const H = 413;
const SOURCES = {
  viper: { file: 'fullsend-villain-car.png', x: 280, y: 0 },
  shortcut: { file: 'Corrected Villain Sprite With Map.png', x: 272, y: 0 },
  wrecker: { file: 'fullsend-villain-suv.png', x: 300, y: 0 },
  ironclad: { file: 'fullsend-villain-truck.png', x: 262, y: 0 },
};

let stale = 0;
for (const [id, { file, x, y }] of Object.entries(SOURCES)) {
  const src = PNG.sync.read(fs.readFileSync(path.join(ROOT, 'assets', file)));
  const out = new PNG({ width: W, height: H });
  PNG.bitblt(src, out, x, y, W, H, 0, 0);
  const name = `${id}_cropped.png`;
  const dest = path.join(ROOT, 'public', 'assets', 'gfx', name);
  if (!CHECK) {
    fs.writeFileSync(dest, PNG.sync.write(out));
    console.log(`wrote gfx/${name}`);
  } else if (!fs.existsSync(dest) || !PNG.sync.read(fs.readFileSync(dest)).data.equals(out.data)) {
    stale += 1;
    console.error(`stale: ${name} (run node tools/prepare-radio-portraits.mjs)`);
  }
}
if (CHECK) {
  console.log(stale ? `${stale} file(s) out of date` : 'Radio portraits are up to date');
  process.exitCode = stale ? 1 : 0;
}
