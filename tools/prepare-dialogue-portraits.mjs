// Crops the full-body character pictures into public/assets/gfx/dialogue/<id>.png
// for the NPC dialogue window. Source files already have transparent backgrounds.
// Run: node tools/prepare-dialogue-portraits.mjs
//      node tools/prepare-dialogue-portraits.mjs --check

import fs from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const OUT = path.join(ROOT, 'public', 'assets', 'gfx', 'dialogue');
const CHECK = process.argv.includes('--check');
const PAD = 8;
const ALPHA_MIN = 8;

const SOURCES = {
  pit_girl: 'assets/Smirking Pixel-Art Mechanic in Overalls.png',
  gravel: 'assets/Pixel-Art Trucker Biker in Power Pose.png',
  dusty: 'assets/Rugged Pixel-Art Painter with Beer.png',
  mark: 'assets/Pixel-Art Engineer in Workwear.png',
  ace: 'assets/Pixel-Art Street Racer with Sakura Accents.png',
  county_fair: 'assets/Pixel Derby Girl Office Ready.png',
  viper: 'assets/fullsend-villain-car.png',
  shortcut: 'assets/Corrected Villain Sprite With Map.png',
  wrecker: 'assets/fullsend-villain-suv.png',
  ironclad: 'assets/fullsend-villain-truck.png',
};

function cropOpaque(src) {
  let minX = src.width;
  let minY = src.height;
  let maxX = 0;
  let maxY = 0;
  for (let y = 0; y < src.height; y++) {
    for (let x = 0; x < src.width; x++) {
      if (src.data[(y * src.width + x) * 4 + 3] <= ALPHA_MIN) continue;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  }
  if (maxX < minX) throw new Error('portrait has no opaque pixels');
  minX = Math.max(0, minX - PAD);
  minY = Math.max(0, minY - PAD);
  maxX = Math.min(src.width - 1, maxX + PAD);
  maxY = Math.min(src.height - 1, maxY + PAD);
  const w = maxX - minX + 1;
  const h = maxY - minY + 1;
  const out = new PNG({ width: w, height: h });
  PNG.bitblt(src, out, minX, minY, w, h, 0, 0);
  return out;
}

function samePng(a, b) {
  const pa = PNG.sync.read(a);
  const pb = PNG.sync.read(b);
  return pa.width === pb.width && pa.height === pb.height && pa.data.equals(pb.data);
}

if (!CHECK) fs.mkdirSync(OUT, { recursive: true });

let stale = 0;
for (const [id, rel] of Object.entries(SOURCES)) {
  const srcPath = path.join(ROOT, rel);
  const cropped = cropOpaque(PNG.sync.read(fs.readFileSync(srcPath)));
  const data = PNG.sync.write(cropped);
  const dest = path.join(OUT, `${id}.png`);
  if (!CHECK) {
    fs.writeFileSync(dest, data);
    console.log(`wrote gfx/dialogue/${id}.png (${cropped.width}x${cropped.height}, ${data.length} bytes)`);
    continue;
  }
  const old = fs.existsSync(dest) ? fs.readFileSync(dest) : null;
  if (!old || !samePng(old, data)) {
    stale += 1;
    console.error(`stale: gfx/dialogue/${id}.png (run node tools/prepare-dialogue-portraits.mjs)`);
  }
}

if (CHECK) {
  console.log(stale ? `${stale} portrait(s) out of date` : 'dialogue portraits are up to date');
  process.exitCode = stale ? 1 : 0;
}
