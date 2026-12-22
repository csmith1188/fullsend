// Generates the starter lamp head images for light posts in public/assets/lights/.
// Run: npm run generate-light-images
// Existing files are kept unless --force is passed (so uploaded/edited images survive).
// More can be added from the map editor's Light Posts mode (Upload).

import fs from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';

const OUT_DIR = path.resolve(import.meta.dirname, '..', 'public', 'assets', 'lights');
const FORCE = process.argv.includes('--force');
const SS = 4; // supersamples per axis for smooth edges

/** `shader(x, y)` returns [r, g, b, a] or null (transparent) for a point in pixel space. */
function writePng(name, W, H, shader) {
  const file = path.join(OUT_DIR, name);
  if (!FORCE && fs.existsSync(file)) {
    console.log(`skip  ${name} (exists)`);
    return;
  }
  const png = new PNG({ width: W, height: H });
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const c = shader(x + (sx + 0.5) / SS, y + (sy + 0.5) / SS);
          if (!c) continue;
          const ca = c[3] / 255;
          r += c[0] * ca;
          g += c[1] * ca;
          b += c[2] * ca;
          a += ca;
        }
      }
      const i = (y * W + x) * 4;
      png.data[i] = a > 0 ? Math.round(r / a) : 0;
      png.data[i + 1] = a > 0 ? Math.round(g / a) : 0;
      png.data[i + 2] = a > 0 ? Math.round(b / a) : 0;
      png.data[i + 3] = Math.round((a / (SS * SS)) * 255);
    }
  }
  fs.writeFileSync(file, PNG.sync.write(png));
  console.log(`wrote ${name} (${W}x${H})`);
}

fs.mkdirSync(OUT_DIR, { recursive: true });

// Street lamp: dark cobra-head housing over a glowing warm lens.
{
  const W = 48;
  const H = 24;
  const cx = W / 2;
  writePng('street-lamp.png', W, H, (x, y) => {
    const nx = (x - cx) / (W * 0.48);
    // Housing: upper half-ellipse with a rim
    const hy = (y - 14) / 12;
    if (hy <= 0 && nx * nx + hy * hy <= 1) {
      const light = 0.75 + 0.25 * -hy - 0.15 * nx;
      return [72 * light, 78 * light, 88 * light, 255];
    }
    // Lens: shallow lower half-ellipse, hottest in the middle
    const ly = (y - 14) / 7;
    const lx = (x - cx) / (W * 0.4);
    if (ly > 0 && lx * lx + ly * ly <= 1) {
      const t = 1 - Math.min(1, lx * lx + ly * ly);
      return [255, 214 + 41 * t, 140 + 100 * t, 255];
    }
    return null;
  });
}

// Globe lamp: round frosted globe under a small cap.
{
  const W = 28;
  const H = 32;
  const cx = W / 2;
  writePng('globe-lamp.png', W, H, (x, y) => {
    const capX = (x - cx) / 8;
    const capY = (y - 6) / 4;
    if (y < 8 && capX * capX + capY * capY <= 1) {
      return [58, 62, 70, 255];
    }
    const gx = (x - cx) / 12.5;
    const gy = (y - 19) / 12.5;
    const d = gx * gx + gy * gy;
    if (d <= 1) {
      const t = 1 - d;
      return [255, 222 + 33 * t, 160 + 90 * t, 255];
    }
    return null;
  });
}
