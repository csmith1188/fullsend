// Reduced copies of menu images for 4:3 mode (400x300 menus, public/src/canvas-ui-43.js), written
// to public/assets/ui43/. Averaging every source pixel here looks better than letting the canvas
// shrink a big image, and the browser loads a few KB instead.
// Run: npm run generate-ui43-assets   (after changing the office picture, a trophy or a part icon)
//      node tools/generate-ui43-assets.mjs --check   verifies the files are up to date

import fs from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';

const ASSETS = path.resolve(import.meta.dirname, '..', 'public', 'assets');
const OUT = path.join(ASSETS, 'ui43');
const CHECK = process.argv.includes('--check');
const ICON_SIZES = [24, 14]; // cards, garage list and small tiles
const SHEET_COLS = 10;

/** Box-average `src` to w x h with alpha-weighted colour. */
function reduce(src, w, h) {
  const out = new PNG({ width: w, height: h });
  const kx = src.width / w;
  const ky = src.height / h;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let r = 0; let g = 0; let b = 0; let a = 0; let area = 0;
      const x1 = (x + 1) * kx;
      const y1 = (y + 1) * ky;
      for (let sy = Math.floor(y * ky); sy < Math.min(src.height, Math.ceil(y1)); sy++) {
        const cy = Math.min(sy + 1, y1) - Math.max(sy, y * ky);
        for (let sx = Math.floor(x * kx); sx < Math.min(src.width, Math.ceil(x1)); sx++) {
          const share = cy * (Math.min(sx + 1, x1) - Math.max(sx, x * kx));
          const i = (sy * src.width + sx) * 4;
          const ca = (src.data[i + 3] / 255) * share;
          r += src.data[i] * ca;
          g += src.data[i + 1] * ca;
          b += src.data[i + 2] * ca;
          a += ca;
          area += share;
        }
      }
      const o = (y * w + x) * 4;
      if (a > 0) {
        out.data[o] = Math.round(r / a);
        out.data[o + 1] = Math.round(g / a);
        out.data[o + 2] = Math.round(b / a);
      }
      out.data[o + 3] = Math.round((a / area) * 255);
    }
  }
  return out;
}

const readPng = (file) => PNG.sync.read(fs.readFileSync(file));
let stale = 0;

function emit(name, data) {
  const file = path.join(OUT, name);
  if (!CHECK) {
    fs.writeFileSync(file, data);
    console.log(`wrote ui43/${name} (${data.length} bytes)`);
    return;
  }
  const old = fs.existsSync(file) ? fs.readFileSync(file) : null;
  const same = old && (name.endsWith('.png')
    ? PNG.sync.read(old).data.equals(PNG.sync.read(data).data)
    : old.toString('utf8').replace(/\r\n/g, '\n') === data.toString('utf8'));
  if (!same) {
    stale += 1;
    console.error(`stale: ui43/${name} (run npm run generate-ui43-assets)`);
  }
}

if (!CHECK) fs.mkdirSync(OUT, { recursive: true });

emit('office-hub.png', PNG.sync.write(reduce(readPng(path.join(ASSETS, 'ui', 'office-hub.png')), 400, 222)));
emit('laptop.png', PNG.sync.write(reduce(readPng(path.join(ASSETS, 'ui', 'laptop.png')), 400, 243)));
emit('bar-background.png', PNG.sync.write(reduce(readPng(path.join(ASSETS, 'ui', 'bar-background.png')), 400, 222)));
emit('bar-foreground.png', PNG.sync.write(reduce(readPng(path.join(ASSETS, 'ui', 'bar-foreground.png')), 400, 222)));
const dialogueDir = path.join(ASSETS, 'gfx', 'dialogue');
if (fs.existsSync(dialogueDir)) {
  for (const file of fs.readdirSync(dialogueDir).filter((f) => f.endsWith('.png')).sort()) {
    const src = readPng(path.join(dialogueDir, file));
    const h = 280;
    const w = Math.max(1, Math.round(h * (src.width / src.height)));
    emit(`dialogue-${file}`, PNG.sync.write(reduce(src, w, h)));
  }
}
emit('gazette-front.png', PNG.sync.write(reduce(readPng(path.join(ASSETS, 'ui', 'gazette-front.png')), 400, 300)));
emit('gazette-back.png', PNG.sync.write(reduce(readPng(path.join(ASSETS, 'ui', 'gazette-back.png')), 400, 300)));
for (const metal of ['bronze', 'silver', 'gold']) {
  emit(`trophy-${metal}.png`, PNG.sync.write(reduce(readPng(path.join(ASSETS, 'cups', `trophy-${metal}.png`)), 21, 27)));
}

const ids = fs.readdirSync(path.join(ASSETS, 'parts')).filter((f) => f.endsWith('.png')).map((f) => f.slice(0, -4)).sort();
const icons = ids.map((id) => readPng(path.join(ASSETS, 'parts', `${id}.png`)));
for (const size of ICON_SIZES) {
  const sheet = new PNG({ width: SHEET_COLS * size, height: Math.ceil(ids.length / SHEET_COLS) * size });
  icons.forEach((icon, i) => {
    PNG.bitblt(reduce(icon, size, size), sheet, 0, 0, size, size, (i % SHEET_COLS) * size, Math.floor(i / SHEET_COLS) * size);
  });
  emit(`parts-${size}.png`, PNG.sync.write(sheet));
}
emit('parts.json', Buffer.from(`${JSON.stringify({ cols: SHEET_COLS, sizes: ICON_SIZES, ids })}\n`));

if (CHECK) {
  console.log(stale ? `${stale} file(s) out of date` : 'ui43 images are up to date');
  process.exitCode = stale ? 1 : 0;
}
