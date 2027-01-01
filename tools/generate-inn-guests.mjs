// Cuts the full-body character pictures down to what shows above the Inn bar: one picture each for
// the 16:9 menus (public/assets/ui/inn-guest-<id>.png) and one sheet for the 400x300 menus
// (public/assets/ui43/inn-guests.png) with every guest already at each seat's final size.
// Run: npm run generate-inn-guests
//      node tools/generate-inn-guests.mjs --check   verifies the files are up to date

import fs from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';
import { INN_GUESTS, INN_GUEST_SRC, INN_GUEST_SIZE, INN_GUEST_CELL_43, INN_SEATS_43 } from '../public/src/inn-guests.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const CHECK = process.argv.includes('--check');
const ALPHA_MIN = 24; // drops faint specks around the cut-outs

const SOURCES = {
  mark: 'Pixel-Art Engineer in Workwear.png',
  dusty: 'Rugged Pixel-Art Painter with Beer.png',
  ace: 'Pixel-Art Street Racer with Sakura Accents.png',
  gravel: 'Pixel-Art Trucker Biker in Power Pose.png',
  viper: 'fullsend-villain-car.png',
  shortcut: 'Corrected Villain Sprite With Map.png',
  wrecker: 'fullsend-villain-suv.png',
  ironclad: 'fullsend-villain-truck.png',
};

/** Box-average the kept top part of `src` to w x h with alpha-weighted colour. */
function reduce(src, w, h) {
  const out = new PNG({ width: w, height: h });
  const kx = src.width / w;
  const ky = INN_GUEST_SRC.keep / h;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const sum = [0, 0, 0];
      let a = 0;
      let area = 0;
      for (let sy = Math.floor(y * ky); sy < Math.min(src.height, Math.ceil((y + 1) * ky)); sy++) {
        const cy = Math.min(sy + 1, (y + 1) * ky) - Math.max(sy, y * ky);
        for (let sx = Math.floor(x * kx); sx < Math.min(src.width, Math.ceil((x + 1) * kx)); sx++) {
          const share = cy * (Math.min(sx + 1, (x + 1) * kx) - Math.max(sx, x * kx));
          const i = (sy * src.width + sx) * 4;
          area += share;
          if (src.data[i + 3] < ALPHA_MIN) continue;
          const ca = (src.data[i + 3] / 255) * share;
          for (let c = 0; c < 3; c++) sum[c] += src.data[i + c] * ca;
          a += ca;
        }
      }
      if (a > 0) out.data.set([...sum.map((v) => Math.round(v / a)), Math.round((a / area) * 255)], (y * w + x) * 4);
    }
  }
  return out;
}

let stale = 0;
function emit(name, png) {
  const file = path.join(ROOT, 'public', 'assets', name);
  if (!CHECK) {
    const data = PNG.sync.write(png);
    fs.writeFileSync(file, data);
    console.log(`wrote ${name} (${data.length} bytes)`);
  } else if (!fs.existsSync(file) || !PNG.sync.read(fs.readFileSync(file)).data.equals(png.data)) {
    stale += 1;
    console.error(`stale: ${name} (run npm run generate-inn-guests)`);
  }
}

const sheet = new PNG({ width: INN_GUEST_CELL_43.w * INN_GUESTS.length, height: INN_GUEST_CELL_43.h * INN_SEATS_43.length });
INN_GUESTS.forEach((id, col) => {
  const src = PNG.sync.read(fs.readFileSync(path.join(ROOT, 'assets', SOURCES[id])));
  if (src.width !== INN_GUEST_SRC.w || src.height !== INN_GUEST_SRC.h) throw new Error(`${SOURCES[id]} is not ${INN_GUEST_SRC.w}x${INN_GUEST_SRC.h}`);
  emit(`ui/inn-guest-${id}.png`, reduce(src, INN_GUEST_SIZE.w, INN_GUEST_SIZE.h));
  const bySize = new Map();
  INN_SEATS_43.forEach(({ w, h }, row) => {
    if (w > INN_GUEST_CELL_43.w || h > INN_GUEST_CELL_43.h) throw new Error(`seat ${row} is larger than INN_GUEST_CELL_43`);
    const key = `${w}x${h}`;
    if (!bySize.has(key)) bySize.set(key, reduce(src, w, h));
    PNG.bitblt(bySize.get(key), sheet, 0, 0, w, h, col * INN_GUEST_CELL_43.w, row * INN_GUEST_CELL_43.h);
  });
});
emit('ui43/inn-guests.png', sheet);

if (CHECK) {
  console.log(stale ? `${stale} file(s) out of date` : 'Inn guest pictures are up to date');
  process.exitCode = stale ? 1 : 0;
}
