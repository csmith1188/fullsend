// The 16 tire part icons (public/assets/parts/tires_*.png), made from the four tread pictures in
// tools/tire-art/. The tread is the picture, the diameter is how big it is drawn plus a number badge
// in the tread's colour, so a shop card shows both even at 24 px in 4:3 mode.
// Run: npm run generate-tire-icons   (then npm run generate-ui43-assets)

import fs from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';
import { TIRE_SIZES, TIRE_TREAD_COLOURS, tireId } from '../public/src/parts/tires/_tire-catalog.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const OUT = path.join(ROOT, 'public', 'assets', 'parts');
const SIZE = 256;
const DRAWN_HEIGHT = { 28: 150, 32: 174, 36: 200, 40: 226 }; // px of tire in the icon

const DIGITS = {
  0: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  2: ['01110', '10001', '00001', '00110', '01000', '10000', '11111'],
  3: ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  4: ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  6: ['01110', '10000', '10000', '11110', '10001', '10001', '01110'],
  8: ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
};
const DOT = 9; // px per font dot

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

function put(png, x, y, [r, g, b]) {
  if (x < 0 || y < 0 || x >= png.width || y >= png.height) return;
  const i = (y * png.width + x) * 4;
  png.data.set([r, g, b, 255], i);
}

function fill(png, x0, y0, w, h, colour) {
  for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) put(png, x, y, colour);
}

/** Background colour and the tire's bounding box in a tread picture. */
function measure(src) {
  const at = (x, y) => src.data.subarray((y * src.width + x) * 4, (y * src.width + x) * 4 + 3);
  const bg = [...at(128, 5)];
  let [x0, y0, x1, y1] = [src.width, src.height, 0, 0];
  for (let y = 4; y < src.height - 4; y++) {
    for (let x = 4; x < src.width - 4; x++) {
      const p = at(x, y);
      if (Math.abs(p[0] - bg[0]) + Math.abs(p[1] - bg[1]) + Math.abs(p[2] - bg[2]) < 60) continue;
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    }
  }
  return { bg, x0, y0, x1, y1 };
}

/** Bilinear sample; the picture's own background outside it. */
function sample(src, bg, x, y) {
  const px = (ix, iy) => {
    if (ix < 3 || iy < 3 || ix >= src.width - 3 || iy >= src.height - 3) return bg;
    const i = (iy * src.width + ix) * 4;
    return [src.data[i], src.data[i + 1], src.data[i + 2]];
  };
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const [a, b, c, d] = [px(ix, iy), px(ix + 1, iy), px(ix, iy + 1), px(ix + 1, iy + 1)];
  return [0, 1, 2].map((k) => Math.round((a[k] * (1 - fx) + b[k] * fx) * (1 - fy) + (c[k] * (1 - fx) + d[k] * fx) * fy));
}

function icon(src, diameter, colourHex) {
  const m = measure(src);
  const out = new PNG({ width: SIZE, height: SIZE });
  const scale = DRAWN_HEIGHT[diameter] / (m.y1 - m.y0 + 1);
  const cx = (m.x0 + m.x1) / 2;
  const cy = (m.y0 + m.y1) / 2;
  const ox = SIZE / 2 - 12; // down and left a little: the badge sits top right, the garage prints the quality bottom left
  const oy = SIZE / 2 + 10;
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) put(out, x, y, sample(src, m.bg, cx + (x - ox) / scale, cy + (y - oy) / scale));
  }
  const colour = rgb(colourHex);
  const text = String(diameter);
  const w = (text.length * 6 - 1) * DOT + 4 * DOT;
  const h = 7 * DOT + 3 * DOT;
  const bx = SIZE - w - 6;
  const by = 6;
  fill(out, bx, by, w, h, colour);
  fill(out, bx + 5, by + 5, w - 10, h - 10, [6, 12, 26]);
  [...text].forEach((ch, n) => DIGITS[ch].forEach((row, ry) => [...row].forEach((bit, rx) => {
    if (bit === '1') fill(out, bx + 2 * DOT + (n * 6 + rx) * DOT, by + Math.round(1.5 * DOT) + ry * DOT, DOT, DOT, colour);
  })));
  return out;
}

for (const [tread, colour] of Object.entries(TIRE_TREAD_COLOURS)) {
  const src = PNG.sync.read(fs.readFileSync(path.join(import.meta.dirname, 'tire-art', `${tread}.png`)));
  for (const diameter of Object.keys(TIRE_SIZES).map(Number)) {
    fs.writeFileSync(path.join(OUT, `${tireId(diameter, tread)}.png`), PNG.sync.write(icon(src, diameter, colour)));
  }
}
console.log('wrote 16 tire icons to public/assets/parts/');
