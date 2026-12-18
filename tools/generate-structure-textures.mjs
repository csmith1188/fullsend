// Generates the starter structure texture library in public/assets/structures/.
// Run: npm run generate-structure-textures
// Existing files are kept unless --force is passed (so uploaded/edited textures survive).

import fs from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';

const OUT_DIR = path.resolve(import.meta.dirname, '..', 'public', 'assets', 'structures');
const FORCE = process.argv.includes('--force');
const S = 64;

function hash(x, y, seed = 0) {
  let h = (x * 374761393 + y * 668265263 + seed * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967295;
}

function smoothNoise(x, y, scale, seed) {
  const gx = x / scale;
  const gy = y / scale;
  const x0 = Math.floor(gx);
  const y0 = Math.floor(gy);
  const fx = gx - x0;
  const fy = gy - y0;
  const period = Math.max(1, Math.round(S / scale));
  const w = (ix, iy) => hash(((ix % period) + period) % period, ((iy % period) + period) % period, seed);
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const a = w(x0, y0) + (w(x0 + 1, y0) - w(x0, y0)) * sx;
  const b = w(x0, y0 + 1) + (w(x0 + 1, y0 + 1) - w(x0, y0 + 1)) * sx;
  return a + (b - a) * sy;
}

function clamp255(v) {
  return Math.max(0, Math.min(255, Math.round(v)));
}

function makeTexture(name, shader, W = S, H = S) {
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
      png.data[i] = clamp255(r);
      png.data[i + 1] = clamp255(g);
      png.data[i + 2] = clamp255(b);
      png.data[i + 3] = 255;
    }
  }
  fs.writeFileSync(file, PNG.sync.write(png));
  console.log(`wrote ${name}`);
}

fs.mkdirSync(OUT_DIR, { recursive: true });

// Red brick: 16x8 bricks, running bond, 1px mortar
makeTexture('brick.png', (x, y) => {
  const row = Math.floor(y / 8);
  const bx = (x + (row % 2) * 8) % S;
  const col = Math.floor(bx / 16);
  const mortar = y % 8 === 7 || bx % 16 === 15;
  if (mortar) {
    const m = 168 + hash(x, y, 3) * 20;
    return [m, m - 6, m - 16];
  }
  const tone = hash(col, row, 7) * 34 - 17;
  const grit = hash(x, y, 11) * 18 - 9;
  const edge = y % 8 === 0 ? 14 : 0;
  return [150 + tone + grit + edge, 62 + tone * 0.4 + grit, 46 + grit + edge * 0.5];
});

// Vertical wood planks with grain
makeTexture('wood-planks.png', (x, y) => {
  const plank = Math.floor(x / 8);
  const seam = x % 8 === 0;
  const tone = hash(plank, 0, 21) * 30 - 15;
  const grain = Math.sin((x + smoothNoise(x, y, 8, plank) * 6) * 1.7) * 10;
  const knot = hash(Math.floor(y / 16), plank, 5) > 0.85 && Math.abs((y % 16) - 8) < 2 && Math.abs((x % 8) - 4) < 2 ? -40 : 0;
  const dark = seam ? -48 : 0;
  return [128 + tone + grain + dark + knot, 88 + tone * 0.8 + grain * 0.8 + dark + knot, 52 + tone * 0.5 + grain * 0.5 + dark + knot * 0.6];
});

// Grey corrugated metal siding
makeTexture('corrugated-metal.png', (x, y) => {
  const ridge = Math.cos((x / 8) * Math.PI * 2);
  const base = 150 + ridge * 34 + hash(x, y, 31) * 10;
  const rust = smoothNoise(x, y, 16, 9) > 0.8 ? 1 : 0;
  const seam = y === 0 ? -30 : 0;
  if (rust) return [base * 0.78 + 18 + seam, base * 0.52 + seam, base * 0.34 + seam];
  return [base + seam, base + seam, base + 8 + seam];
});

// Concrete block (cinder block) 32x16
makeTexture('concrete.png', (x, y) => {
  const row = Math.floor(y / 16);
  const bx = (x + (row % 2) * 16) % S;
  const mortar = y % 16 === 15 || bx % 32 === 31;
  const n = smoothNoise(x, y, 4, 41) * 22 + hash(x, y, 43) * 14;
  if (mortar) return [118 + n * 0.3, 116 + n * 0.3, 112 + n * 0.3];
  return [160 + n, 158 + n, 152 + n];
});

// Fieldstone wall
makeTexture('stone.png', (x, y) => {
  // Cheap tileable Voronoi-ish cells: 4x4 jittered seeds with wraparound
  let best = 1e9;
  let second = 1e9;
  let bestId = 0;
  for (let cy = -1; cy <= 4; cy++) {
    for (let cx = -1; cx <= 4; cx++) {
      const wx = ((cx % 4) + 4) % 4;
      const wy = ((cy % 4) + 4) % 4;
      const px = cx * 16 + hash(wx, wy, 51) * 16;
      const py = cy * 16 + hash(wx, wy, 52) * 16;
      const d = (x - px) ** 2 + (y - py) ** 2;
      if (d < best) {
        second = best;
        best = d;
        bestId = wy * 4 + wx;
      } else if (d < second) {
        second = d;
      }
    }
  }
  const edge = Math.sqrt(second) - Math.sqrt(best);
  if (edge < 1.6) return [70, 66, 60];
  const tone = hash(bestId, 0, 53) * 50 - 25;
  const n = hash(x, y, 54) * 16;
  return [138 + tone + n, 132 + tone + n, 120 + tone * 0.8 + n];
});

// Beige lap siding with a window in the middle of each tile
makeTexture('siding-window.png', (x, y) => {
  const inWinX = x >= 20 && x < 44;
  const inWinY = y >= 18 && y < 46;
  if (inWinX && inWinY) {
    const frame = x < 22 || x >= 42 || y < 20 || y >= 44 || x === 31 || x === 32 || y === 31 || y === 32;
    if (frame) return [236, 232, 222];
    const glint = (x - y) % 11 === 0 ? 40 : 0;
    return [64 + glint, 92 + glint, 124 + glint + (46 - y)];
  }
  const board = y % 8;
  const shadow = board === 7 ? -40 : board === 0 ? 14 : 0;
  const n = hash(x, y, 61) * 8;
  return [206 + shadow + n, 190 + shadow + n, 150 + shadow + n];
});

// Dark slate shingles, staggered rows (texture v runs ridge -> eave)
makeTexture('shingles.png', (x, y) => {
  const row = Math.floor(y / 8);
  const sx = (x + (row % 2) * 6) % S;
  const tab = Math.floor(sx / 12);
  const gap = sx % 12 === 0;
  const bottom = y % 8 >= 6;
  const tone = hash(tab, row, 71) * 26 - 13;
  const n = hash(x, y, 72) * 10;
  let v = 74 + tone + n - (bottom ? 22 : 0) - (gap ? 26 : 0);
  return [v, v + 4, v + 12];
});

// Red standing-seam tin roof
makeTexture('tin-roof-red.png', (x, y) => {
  const seam = x % 16;
  const ridge = seam === 0 ? 46 : seam === 1 ? -36 : 0;
  const shade = Math.sin((seam / 16) * Math.PI) * 8;
  const n = hash(x, y, 81) * 8;
  return [168 + ridge + shade + n, 40 + ridge * 0.5 + n, 34 + ridge * 0.5 + n];
});

// Weathered flat tar/gravel roof
makeTexture('tar-roof.png', (x, y) => {
  const n = hash(x, y, 91) * 40 + smoothNoise(x, y, 8, 92) * 20;
  return [52 + n, 52 + n, 56 + n];
});

// ---------------------------------------------------------------------------
// Cedar Valley Garage (CVG) set — used by the "Cedar Valley Garage" editor preset:
//   front wall: cvg-front.png (Fit), gable ends: cvg-side-windows.png, back: cvg-siding.png,
//   roof: cvg-roof.png. Barn-red board-and-batten, cream trim, forest-green metal.
// ---------------------------------------------------------------------------
const CVG = {
  red: [150, 42, 36],
  cream: [232, 222, 196],
  green: [46, 96, 62],
  signGreen: [28, 66, 44],
  glass: [58, 82, 104],
  door: [212, 212, 204],
  wood: [118, 80, 46],
  concrete: [150, 148, 142],
  dark: [24, 22, 20],
};

// Barn-red board-and-batten siding (boardW px per board, battens on board seams)
function cvgSiding(x, y, boardW = 16) {
  const bx = x % boardW;
  const board = Math.floor(x / boardW);
  const streak = smoothNoise(x * 4, y, 16, 101 + board) * 16 - 8;
  const grit = hash(x, y, 103) * 10 - 5;
  const tone = hash(board, 0, 107) * 12 - 6;
  let [r, g, b] = CVG.red;
  let k = 1 + (streak + grit + tone) / 150;
  if (bx < 3) k *= bx === 0 ? 0.92 : 1.16; // batten strip catches light
  else if (bx === 3) k *= 0.62; // shadow cast by the batten
  return [r * k, g * k, b * k];
}

// Barn-red siding tile
makeTexture('cvg-siding.png', (x, y) => cvgSiding(x, y));

// Siding with a cream-trimmed 4-pane shop window (repeats as a row of windows)
makeTexture('cvg-side-windows.png', (x, y) => {
  const x0 = 18;
  const x1 = 46;
  const y0 = 14;
  const y1 = 42;
  if (x >= x0 - 3 && x < x1 + 3 && y >= y1 && y < y1 + 3) return CVG.cream.map((c) => c * 0.86); // sill
  if (x >= x0 && x < x1 && y >= y0 && y < y1) {
    const frame = x < x0 + 2 || x >= x1 - 2 || y < y0 + 2 || y >= y1 - 2 || x === 31 || x === 32 || y === 27 || y === 28;
    if (frame) return CVG.cream;
    const glint = (x - y + 64) % 13 < 2 ? 46 : 0;
    const depth = (y - y0) * 1.2;
    return [CVG.glass[0] + glint - depth * 0.3, CVG.glass[1] + glint - depth * 0.2, CVG.glass[2] + glint];
  }
  return cvgSiding(x, y);
});

// Forest-green standing-seam metal roof (seams run down the slope)
makeTexture('cvg-roof.png', (x, y) => {
  const sx = x % 16;
  const ridge = sx === 0 ? 1.32 : sx === 1 ? 0.66 : 1;
  const shade = 0.94 + Math.sin((sx / 16) * Math.PI) * 0.08;
  const n = 1 + (hash(x, y, 111) * 8 - 4) / 100;
  const k = ridge * shade * n;
  return [CVG.green[0] * k, CVG.green[1] * k, CVG.green[2] * k];
});

// 5x7 pixel font (only the glyphs the sign needs)
const FONT = {
  A: ['.###.', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
  C: ['.###.', '#...#', '#....', '#....', '#....', '#...#', '.###.'],
  D: ['####.', '#...#', '#...#', '#...#', '#...#', '#...#', '####.'],
  E: ['#####', '#....', '#....', '####.', '#....', '#....', '#####'],
  G: ['.###.', '#...#', '#....', '#.###', '#...#', '#...#', '.###.'],
  L: ['#....', '#....', '#....', '#....', '#....', '#....', '#####'],
  R: ['####.', '#...#', '#...#', '####.', '#.#..', '#..#.', '#...#'],
  V: ['#...#', '#...#', '#...#', '#...#', '#...#', '.#.#.', '..#..'],
  Y: ['#...#', '#...#', '.#.#.', '..#..', '..#..', '..#..', '..#..'],
};

function makeCanvas(W, H) {
  const px = new Array(W * H);
  const c = {
    W,
    H,
    get: (x, y) => px[y * W + x],
    set(x, y, rgb) {
      if (x >= 0 && y >= 0 && x < W && y < H) px[y * W + x] = rgb;
    },
    rect(x, y, w, h, rgbOrFn) {
      for (let j = y; j < y + h; j++) {
        for (let i = x; i < x + w; i++) {
          c.set(i, j, typeof rgbOrFn === 'function' ? rgbOrFn(i, j) : rgbOrFn);
        }
      }
    },
    // Pixel width of `str` at `scale` (1px letter gap, spaces = 3 * scale)
    textWidth(str, scale) {
      let w = 0;
      for (const ch of str) w += ch === ' ' ? 3 * scale : 5 * scale + 1;
      return w - 1;
    },
    text(str, x, y, scale, rgb) {
      let cx = x;
      for (const ch of str) {
        if (ch === ' ') {
          cx += 3 * scale;
          continue;
        }
        const g = FONT[ch];
        if (g) {
          for (let gy = 0; gy < 7; gy++) {
            for (let gx = 0; gx < 5; gx++) {
              if (g[gy][gx] === '#') c.rect(cx + gx * scale, y + gy * scale, scale, scale, rgb);
            }
          }
        }
        cx += 5 * scale + 1;
      }
    },
  };
  return c;
}

// Little cedar tree emblem for the sign ends (9 x 15)
function drawCedar(c, x, y) {
  const rows = [
    '....#....', '...###...', '..#####..', '...###...', '..#####..', '.#######.',
    '..#####..', '.#######.', '#########', '.#######.', '#########', '....#....', '....#....',
  ];
  rows.forEach((row, j) => {
    for (let i = 0; i < row.length; i++) {
      if (row[i] === '#') c.set(x + i, y + j, j >= 11 ? [96, 62, 34] : [214, 204, 170]);
    }
  });
}

// Front facade, 256 x 96: meant to be stretched across the whole front wall with Fit
// (preset front wall 72 wide x 27 tall -> same 2.67 aspect).
{
  const W = 256;
  const H = 96;
  const c = makeCanvas(W, H);
  c.rect(0, 0, W, H, (x, y) => cvgSiding(x, y, 16));
  c.rect(0, 0, W, 3, CVG.cream); // fascia trim under the eave
  c.rect(0, 3, W, 1, CVG.cream.map((v) => v * 0.7));

  // Sign board
  const sx = 12;
  const sy = 6;
  const sw = 232;
  const sh = 22;
  c.rect(sx, sy, sw, sh, CVG.cream);
  c.rect(sx + 2, sy + 2, sw - 4, sh - 4, (x, y) => {
    const k = 1 + (hash(x, y, 131) * 8 - 4) / 100;
    return CVG.signGreen.map((v) => v * k);
  });
  c.rect(sx + 1, sy + sh, sw - 2, 1, [70, 20, 18]); // shadow under the sign
  const label = 'CEDAR VALLEY GARAGE';
  const tw = c.textWidth(label, 2);
  const tx = sx + Math.round((sw - tw) / 2);
  const ty = sy + Math.round((sh - 14) / 2);
  c.text(label, tx + 1, ty + 1, 2, [10, 26, 16]); // drop shadow
  c.text(label, tx, ty, 2, CVG.cream);
  drawCedar(c, sx + 5, sy + 4);
  drawCedar(c, sx + sw - 14, sy + 4);

  // Two roll-up bay doors with gooseneck lamps
  const drawBay = (x0) => {
    const y0 = 38;
    const w = 78;
    const h = 52;
    c.rect(x0 - 3, y0 - 3, w + 6, h + 3, CVG.cream); // trim
    c.rect(x0, y0, w, h, (x, y) => {
      const py = (y - y0) % 9;
      const panel = Math.floor((y - y0) / 9);
      let k = 1 - (y - y0) * 0.0018 + (hash(x, y, 141) * 4 - 2) / 100;
      if (py === 8) k *= 0.7; // groove
      else if (py === 0) k *= 1.05;
      // Window row in the second panel
      if (panel === 1 && py >= 2 && py <= 6) {
        const wx = (x - x0 - 5) % 18;
        if (x - x0 >= 5 && x - x0 < w - 3 && wx < 13) {
          const glint = (x - y) % 9 === 0 ? 40 : 0;
          return [CVG.glass[0] + glint, CVG.glass[1] + glint, CVG.glass[2] + glint];
        }
      }
      return CVG.door.map((v) => v * k);
    });
    // Handle
    c.rect(x0 + w / 2 - 4, y0 + h - 6, 8, 2, [90, 92, 96]);
    // Gooseneck lamp centered above the door
    const lx = x0 + w / 2;
    c.rect(lx - 1, 30, 2, 4, [30, 54, 38]);
    c.rect(lx - 4, 33, 8, 2, [30, 54, 38]);
    c.rect(lx - 3, 35, 6, 1, [250, 236, 170]);
  };
  drawBay(18);
  drawBay(106);

  // Office door with window, and a side window
  const ox = 200;
  const oy = 50;
  c.rect(ox - 2, oy - 2, 28, 42, CVG.cream);
  c.rect(ox, oy, 24, 40, (x, y) => {
    const k = 1 + (Math.sin((x - ox) * 1.9 + smoothNoise(x, y, 8, 151) * 3) * 6) / 100;
    return CVG.wood.map((v) => v * k);
  });
  c.rect(ox + 4, oy + 4, 16, 14, CVG.cream);
  c.rect(ox + 5, oy + 5, 14, 12, (x, y) => ((x - y) % 7 === 0 ? [96, 120, 140] : CVG.glass));
  c.rect(ox + 11, oy + 5, 2, 12, CVG.cream);
  c.rect(ox + 18, oy + 24, 3, 3, [214, 186, 90]); // knob
  c.rect(ox - 1, oy - 7, 26, 3, [30, 54, 38]); // small awning
  c.rect(232, 52, 18, 18, CVG.cream);
  c.rect(234, 54, 14, 14, (x, y) => ((x - y) % 8 === 0 ? [96, 120, 140] : CVG.glass));
  c.rect(240, 54, 2, 14, CVG.cream);
  c.rect(231, 70, 20, 2, CVG.cream.map((v) => v * 0.86));

  // Concrete foundation strip
  c.rect(0, 90, W, 6, (x, y) => {
    const k = 1 + (hash(x, y, 161) * 12 - 6) / 100;
    return CVG.concrete.map((v) => v * k);
  });
  c.rect(0, 90, W, 1, CVG.concrete.map((v) => v * 0.7));

  makeTexture('cvg-front.png', (x, y) => c.get(x, y), W, H);
}

console.log(`Structure textures in ${OUT_DIR}`);
