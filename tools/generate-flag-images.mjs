// Generates the starter flag image library in public/assets/flags/.
// Run: npm run generate-flag-images
// Existing files are kept unless --force is passed (so uploaded/edited flags survive).
// More flags can be added from the map editor's Flag Poles mode (Upload Image).

import fs from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';

const OUT_DIR = path.resolve(import.meta.dirname, '..', 'public', 'assets', 'flags');
const FORCE = process.argv.includes('--force');

function writePng(name, W, H, shader) {
  const file = path.join(OUT_DIR, name);
  if (!FORCE && fs.existsSync(file)) {
    console.log(`skip  ${name} (exists)`);
    return;
  }
  const png = new PNG({ width: W, height: H });
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const [r, g, b] = shader(x, y);
      const i = (y * W + x) * 4;
      png.data[i] = Math.max(0, Math.min(255, Math.round(r)));
      png.data[i + 1] = Math.max(0, Math.min(255, Math.round(g)));
      png.data[i + 2] = Math.max(0, Math.min(255, Math.round(b)));
      png.data[i + 3] = 255;
    }
  }
  fs.writeFileSync(file, PNG.sync.write(png));
  console.log(`wrote ${name} (${W}x${H})`);
}

/** Even-odd point-in-polygon. */
function inPolygon(px, py, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Five-pointed star, point up, centred at (cx, cy). */
function starPolygon(cx, cy, outer) {
  const inner = outer * 0.382;
  const pts = [];
  for (let k = 0; k < 10; k++) {
    const r = k % 2 === 0 ? outer : inner;
    const a = -Math.PI / 2 + (k * Math.PI) / 5;
    pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
  }
  return pts;
}

fs.mkdirSync(OUT_DIR, { recursive: true });

// United States flag, official proportions (hoist A = 1, fly B = 1.9).
{
  const STRIPE = 8;
  const H = STRIPE * 13; // A
  const W = Math.round(H * 1.9); // B
  const cantonW = Math.round(H * 0.76); // D
  const cantonH = STRIPE * 7; // C
  const RED = [178, 34, 52];
  const WHITE = [255, 255, 255];
  const BLUE = [60, 59, 110];
  const starOuter = (H * 0.0616) / 2; // K / 2
  const stars = [];
  for (let row = 0; row < 9; row++) {
    for (let col = row % 2; col < 11; col += 2) {
      // Spacing E/F = 0.054 A vertically, G/H = 0.063 A horizontally
      stars.push(starPolygon((col + 1) * (cantonW / 12), (row + 1) * (cantonH / 10), starOuter));
    }
  }
  const SS = 4; // supersamples per axis for smooth star edges
  writePng('american-flag.png', W, H, (x, y) => {
    if (x < cantonW && y < cantonH) {
      let cover = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const px = x + (sx + 0.5) / SS;
          const py = y + (sy + 0.5) / SS;
          if (stars.some((poly) => inPolygon(px, py, poly))) cover++;
        }
      }
      const t = cover / (SS * SS);
      return BLUE.map((c, i) => c + (WHITE[i] - c) * t);
    }
    return Math.floor(y / STRIPE) % 2 === 0 ? RED : WHITE;
  });
}
