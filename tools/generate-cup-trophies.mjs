// 16-bit championship cup icons for Low (bronze), Std (silver), and High (gold).
// Drawn as hard-edged pixel graphics with a lit rim so they read on the dark tournament cards.

import fs from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';

const W = 56;
const H = 72;

const METALS = {
  bronze: {
    spark: [255, 236, 196],
    hi: [244, 176, 96],
    light: [214, 132, 58],
    mid: [176, 96, 36],
    dark: [122, 62, 22],
    deep: [74, 36, 14],
    mouth: [42, 20, 8],
    medal: [92, 48, 16],
    star: [255, 244, 210],
    starEdge: [214, 156, 80],
  },
  silver: {
    spark: [255, 255, 255],
    hi: [232, 238, 246],
    light: [196, 208, 222],
    mid: [148, 162, 180],
    dark: [96, 110, 128],
    deep: [52, 60, 74],
    mouth: [22, 26, 36],
    medal: [62, 72, 88],
    star: [255, 255, 255],
    starEdge: [186, 198, 214],
  },
  gold: {
    spark: [255, 250, 220],
    hi: [255, 214, 74],
    light: [236, 176, 32],
    mid: [196, 132, 16],
    dark: [140, 84, 8],
    deep: [84, 48, 4],
    mouth: [48, 28, 4],
    medal: [110, 68, 8],
    star: [255, 252, 236],
    starEdge: [230, 180, 64],
  },
};

const BOWL = { cx: 28, cy: 27, rx: 15.2, ry: 16.4 };
const HANDLES = [
  { cx: 12.2, cy: 29, rx: 8.4, ry: 9.2, holeCx: 10.4, holeCy: 29, holeRx: 4.5, holeRy: 5.1 },
  { cx: 43.8, cy: 29, rx: 8.4, ry: 9.2, holeCx: 45.6, holeCy: 29, holeRx: 4.5, holeRy: 5.1 },
];

const EMPTY = 0;
const METAL = 1;
const MOUTH = 2;
const MEDAL = 3;
const STAR = 4;

function idx(x, y) {
  return y * W + x;
}

function inBounds(x, y) {
  return x >= 0 && y >= 0 && x < W && y < H;
}

function insideEllipse(x, y, cx, cy, rx, ry) {
  const dx = (x + 0.5 - cx) / rx;
  const dy = (y + 0.5 - cy) / ry;
  return dx * dx + dy * dy <= 1;
}

function fillEllipse(mask, cx, cy, rx, ry, value) {
  const minY = Math.max(0, Math.floor(cy - ry - 1));
  const maxY = Math.min(H - 1, Math.ceil(cy + ry + 1));
  const minX = Math.max(0, Math.floor(cx - rx - 1));
  const maxX = Math.min(W - 1, Math.ceil(cx + rx + 1));
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      if (insideEllipse(x, y, cx, cy, rx, ry)) mask[idx(x, y)] = value;
    }
  }
}

function fillRect(mask, x0, y0, x1, y1, value) {
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      if (inBounds(x, y)) mask[idx(x, y)] = value;
    }
  }
}

function fillStar(mask, cx, cy, outer, inner, value) {
  const n = 5;
  const tau = Math.PI * 2;
  const seg = tau / n;
  const minY = Math.max(0, Math.floor(cy - outer - 1));
  const maxY = Math.min(H - 1, Math.ceil(cy + outer + 1));
  const minX = Math.max(0, Math.floor(cx - outer - 1));
  const maxX = Math.min(W - 1, Math.ceil(cx + outer + 1));
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const dx = x + 0.5 - cx;
      const dy = y + 0.5 - cy;
      const dist = Math.hypot(dx, dy);
      let ang = Math.atan2(dy, dx) + Math.PI / 2;
      ang = ((ang % tau) + tau) % tau;
      const local = ang % seg;
      const half = seg / 2;
      const t = local <= half ? local / half : (seg - local) / half;
      const radius = outer + (inner - outer) * t;
      if (dist <= radius + 0.15) mask[idx(x, y)] = value;
    }
  }
}

function punchHandleHole(mask, handle) {
  const minY = Math.max(0, Math.floor(handle.holeCy - handle.holeRy - 1));
  const maxY = Math.min(H - 1, Math.ceil(handle.holeCy + handle.holeRy + 1));
  const minX = Math.max(0, Math.floor(handle.holeCx - handle.holeRx - 1));
  const maxX = Math.min(W - 1, Math.ceil(handle.holeCx + handle.holeRx + 1));
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      if (!insideEllipse(x, y, handle.holeCx, handle.holeCy, handle.holeRx, handle.holeRy)) continue;
      if (insideEllipse(x, y, BOWL.cx, BOWL.cy, BOWL.rx, BOWL.ry)) continue;
      mask[idx(x, y)] = EMPTY;
    }
  }
}

function buildMask() {
  const mask = new Uint8Array(W * H);
  for (const handle of HANDLES) {
    fillEllipse(mask, handle.cx, handle.cy, handle.rx, handle.ry, METAL);
  }
  fillEllipse(mask, BOWL.cx, BOWL.cy, BOWL.rx, BOWL.ry, METAL);
  for (const handle of HANDLES) punchHandleHole(mask, handle);

  // Open mouth of the cup, then the badge sitting on the bowl.
  fillEllipse(mask, 28, 18.5, 9.2, 4.2, MOUTH);
  fillEllipse(mask, 28, 32, 6.6, 6.4, MEDAL);
  fillStar(mask, 28, 32.2, 5.8, 2.45, STAR);

  // Stem and two-tier pedestal.
  fillRect(mask, 25, 42, 30, 51, METAL);
  fillEllipse(mask, 28, 52, 12, 4.4, METAL);
  fillEllipse(mask, 28, 63, 20, 6.2, METAL);
  fillRect(mask, 8, 59, 47, 66, METAL);
  fillEllipse(mask, 28, 66.5, 21, 4.2, METAL);
  return mask;
}

function neighborEmpty(mask, x, y, dx, dy) {
  const nx = x + dx;
  const ny = y + dy;
  if (!inBounds(nx, ny)) return true;
  return mask[idx(nx, ny)] === EMPTY;
}

function isSilhouette(mask, x, y) {
  return neighborEmpty(mask, x, y, 0, -1)
    || neighborEmpty(mask, x, y, 0, 1)
    || neighborEmpty(mask, x, y, -1, 0)
    || neighborEmpty(mask, x, y, 1, 0);
}

function litEdge(mask, x, y) {
  return neighborEmpty(mask, x, y, 0, -1) || neighborEmpty(mask, x, y, -1, 0);
}

function shadeEdge(mask, x, y) {
  return neighborEmpty(mask, x, y, 0, 1) || neighborEmpty(mask, x, y, 1, 0);
}

function metalBand(pal, nx, ny) {
  if (nx < -0.42 && ny < -0.15) return pal.spark;
  if (nx < -0.22) return pal.hi;
  if (nx < 0.08) return pal.light;
  if (nx < 0.38) return pal.mid;
  if (nx < 0.68) return pal.dark;
  return pal.deep;
}

function renderTrophy(pal) {
  const mask = buildMask();
  const rgba = Buffer.alloc(W * H * 4);

  const paint = (x, y, rgb) => {
    const o = idx(x, y) * 4;
    rgba[o] = rgb[0];
    rgba[o + 1] = rgb[1];
    rgba[o + 2] = rgb[2];
    rgba[o + 3] = 255;
  };

  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const kind = mask[idx(x, y)];
      if (kind === EMPTY) continue;

      if (kind === MOUTH) {
        const ny = (y + 0.5 - 18.5) / 4.2;
        paint(x, y, ny < -0.35 ? pal.deep : pal.mouth);
        continue;
      }
      if (kind === STAR) {
        const onEdge = [x - 1, x + 1].some((sx) => inBounds(sx, y) && mask[idx(sx, y)] !== STAR)
          || [y - 1, y + 1].some((sy) => inBounds(x, sy) && mask[idx(x, sy)] !== STAR);
        paint(x, y, onEdge ? pal.starEdge : pal.star);
        continue;
      }
      if (kind === MEDAL) {
        paint(x, y, pal.medal);
        continue;
      }

      const inBowl = insideEllipse(x, y, BOWL.cx, BOWL.cy, BOWL.rx, BOWL.ry);
      let nx;
      let ny;
      if (inBowl && y < 46) {
        nx = (x + 0.5 - BOWL.cx) / BOWL.rx;
        ny = (y + 0.5 - BOWL.cy) / BOWL.ry;
      } else if (y < 46) {
        const handle = x < W / 2 ? HANDLES[0] : HANDLES[1];
        nx = (x + 0.5 - handle.cx) / handle.rx;
        ny = (y + 0.5 - handle.cy) / handle.ry;
      } else {
        nx = (x + 0.5 - 28) / 22;
        ny = (y + 0.5 - 58) / 14;
      }

      let rgb = metalBand(pal, nx, ny);
      // Step between the two pedestal tiers.
      if (y === 56 || y === 57) rgb = pal.deep;
      if (isSilhouette(mask, x, y)) {
        if (litEdge(mask, x, y) && !shadeEdge(mask, x, y)) rgb = pal.spark;
        else if (shadeEdge(mask, x, y) && !litEdge(mask, x, y)) rgb = pal.deep;
        else rgb = pal.dark;
      }
      // Bright lip just above the mouth.
      if (y + 1 < H && mask[idx(x, y + 1)] === MOUTH && kind === METAL) rgb = pal.spark;
      paint(x, y, rgb);
    }
  }

  return rgba;
}

function writePng(filePath, width, height, rgba) {
  const png = new PNG({ width, height });
  rgba.copy(png.data);
  fs.writeFileSync(filePath, PNG.sync.write(png));
}

export function writeCupTrophies(dir = path.resolve(import.meta.dirname, '../public/assets/cups')) {
  fs.mkdirSync(dir, { recursive: true });
  for (const [id, pal] of Object.entries(METALS)) {
    const filePath = path.join(dir, `trophy-${id}.png`);
    writePng(filePath, W, H, renderTrophy(pal));
    console.log(`Generated assets/cups/trophy-${id}.png (${W}x${H})`);
  }
}

const invokedDirectly = process.argv[1]
  && process.argv[1].replace(/\\/g, '/').endsWith('tools/generate-cup-trophies.mjs');
if (invokedDirectly) writeCupTrophies();
