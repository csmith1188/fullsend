// Draws the weather report shown on the Inn TV before 6 PM: one picture per career weather, for the
// 16:9 menus (public/assets/ui/inn-tv-<weather>.png) and, drawn separately so it stays readable at
// that size, for the 400x300 menus (public/assets/ui43/inn-tv-<weather>.png).
// The screen position comes from assets/fullsend-bar-layout.json and the curved edge from
// assets/fullsend-bar-crt-mask.png, so the game can draw each picture straight over the bar.
// Run: npm run generate-inn-tv
//      node tools/generate-inn-tv.mjs --check   verifies the files are up to date

import fs from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';
import { INN_TV_WEATHERS, INN_TV_RECT, INN_TV_RECT_43 } from '../public/src/inn-tv.js';
import { getWeatherMode } from '../public/src/config.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const CHECK = process.argv.includes('--check');
const BAR_W_43 = 400;

const INK = '#170d1c';
const SKIN = '#f0b07c';
const SKIN_DARK = '#c77d52';
const HAIR = '#6b3520';
const HAIR_LIGHT = '#9a5630';
const COAT = '#f2b632';
const COAT_DARK = '#bd7a1c';
const COAT_LIGHT = '#ffdc6e';
const SHIRT = '#f6f0e4';
const TIE = '#c8283c';
const GOLD = '#ffd23f';
const NAVY = '#101c44';

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

/** Same numbers every run, so the files only change when the drawing does. */
function seeded(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((n) => (n + 0.5) / 16);

/** Hard-edged pixel canvas. `clip` keeps drawing inside pixels that are already painted. */
class Layer {
  constructor(w, h) {
    this.w = w;
    this.h = h;
    this.px = new Array(w * h).fill(null);
    this.clip = false;
  }

  set(x, y, color) {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    if (ix < 0 || iy < 0 || ix >= this.w || iy >= this.h) return;
    const i = iy * this.w + ix;
    if (this.clip && !this.px[i]) return;
    this.px[i] = rgb(color);
  }

  /** Runs `draw` so that it only recolours what is already there (shadows, highlights). */
  inside(draw) {
    this.clip = true;
    draw();
    this.clip = false;
  }

  fill(test, color, x0 = 0, y0 = 0, x1 = this.w, y1 = this.h) {
    for (let y = Math.max(0, Math.floor(y0)); y < Math.min(this.h, y1); y++) {
      for (let x = Math.max(0, Math.floor(x0)); x < Math.min(this.w, x1); x++) {
        if (test(x + 0.5, y + 0.5)) this.set(x, y, color);
      }
    }
  }

  rect(x, y, w, h, color) {
    this.fill(() => true, color, x, y, x + w, y + h);
  }

  ellipse(cx, cy, rx, ry, color) {
    this.fill((x, y) => ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1, color, cx - rx - 1, cy - ry - 1, cx + rx + 1, cy + ry + 1);
  }

  poly(points, color) {
    this.fill((x, y) => {
      let inside = false;
      for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
        const [ax, ay] = points[i];
        const [bx, by] = points[j];
        if ((ay > y) !== (by > y) && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside;
      }
      return inside;
    }, color);
  }

  /** Round-ended limb or stroke from a to b, radius r0 at a and r1 at b. */
  limb(ax, ay, bx, by, r0, color, r1 = r0) {
    const len2 = (bx - ax) ** 2 + (by - ay) ** 2 || 1;
    this.fill((x, y) => {
      const t = Math.max(0, Math.min(1, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / len2));
      const r = r0 + (r1 - r0) * t;
      return (x - ax - (bx - ax) * t) ** 2 + (y - ay - (by - ay) * t) ** 2 <= r * r;
    }, color);
  }

  /** One-pixel line. */
  line(ax, ay, bx, by, color) {
    const n = Math.max(1, Math.round(Math.max(Math.abs(bx - ax), Math.abs(by - ay))));
    for (let i = 0; i <= n; i++) this.set(Math.round(ax + ((bx - ax) * i) / n), Math.round(ay + ((by - ay) * i) / n), color);
  }

  /** Vertical colour ramp, dithered between neighbouring steps. */
  ramp(y0, y1, colors) {
    for (let y = y0; y < y1; y++) {
      const t = ((y - y0) / Math.max(1, y1 - y0 - 1)) * (colors.length - 1);
      for (let x = 0; x < this.w; x++) {
        const step = Math.floor(t) + (t % 1 > BAYER[(y % 4) * 4 + (x % 4)] ? 1 : 0);
        this.set(x, y, colors[Math.min(colors.length - 1, step)]);
      }
    }
  }

  /** Characters map to colours; space and '.' are left alone. */
  sprite(x, y, rows, colors) {
    rows.forEach((row, j) => [...row].forEach((ch, i) => {
      if (colors[ch]) this.set(x + i, y + j, colors[ch]);
    }));
  }

  /** Dark edge around everything painted so far. */
  outline(color, radius = 1) {
    const src = this.px.slice();
    const reach = Math.ceil(radius);
    for (let y = 0; y < this.h; y++) {
      for (let x = 0; x < this.w; x++) {
        if (src[y * this.w + x]) continue;
        let near = false;
        for (let j = -reach; j <= reach && !near; j++) {
          for (let i = -reach; i <= reach && !near; i++) {
            const nx = x + i;
            const ny = y + j;
            near = i * i + j * j <= radius * radius && nx >= 0 && ny >= 0 && nx < this.w && ny < this.h && Boolean(src[ny * this.w + nx]);
          }
        }
        if (near) this.px[y * this.w + x] = rgb(color);
      }
    }
  }

  over(top) {
    top.px.forEach((c, i) => {
      if (c) this.px[i] = c;
    });
  }
}

// ---------------------------------------------------------------------------
// Lettering
// ---------------------------------------------------------------------------
const FONT_BIG = {
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  C: ['01111', '10000', '10000', '10000', '10000', '10000', '01111'],
  D: ['11110', '10001', '10001', '10001', '10001', '10001', '11110'],
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  F: ['11111', '10000', '10000', '11110', '10000', '10000', '10000'],
  G: ['01111', '10000', '10000', '10011', '10001', '10001', '01111'],
  H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
  I: ['111', '010', '010', '010', '010', '010', '111'],
  L: ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
  M: ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
  N: ['10001', '11001', '10101', '10101', '10011', '10001', '10001'],
  O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
  T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  W: ['10001', '10001', '10001', '10101', '10101', '11011', '10001'],
  Y: ['10001', '10001', '01010', '00100', '00100', '00100', '00100'],
  ' ': ['00', '00', '00', '00', '00', '00', '00'],
};
const FONT_SMALL = {
  A: ['010', '101', '111', '101', '101'],
  C: ['011', '100', '100', '100', '011'],
  E: ['111', '100', '110', '100', '111'],
  F: ['111', '100', '110', '100', '100'],
  G: ['0111', '1000', '1011', '1001', '0111'],
  H: ['101', '101', '111', '101', '101'],
  I: ['1', '1', '1', '1', '1'],
  L: ['100', '100', '100', '100', '111'],
  M: ['10001', '11011', '10101', '10001', '10001'],
  N: ['1001', '1101', '1011', '1001', '1001'],
  O: ['111', '101', '101', '101', '111'],
  R: ['110', '101', '110', '101', '101'],
  S: ['111', '100', '111', '001', '111'],
  T: ['111', '010', '010', '010', '010'],
  W: ['10001', '10001', '10101', '11011', '10001'],
  ' ': ['0', '0', '0', '0', '0'],
};

const glyph = (font, ch) => {
  if (!font[ch]) throw new Error(`generate-inn-tv: no letter drawn for "${ch}"`);
  return font[ch];
};
const textWidth = (font, text, scale) => [...text].reduce((w, ch) => w + (glyph(font, ch)[0].length + 1) * scale, -scale);

function drawText(layer, font, text, x, y, scale, color) {
  let cx = x;
  for (const ch of text) {
    const rows = glyph(font, ch);
    rows.forEach((row, j) => [...row].forEach((bit, i) => {
      if (bit === '1') layer.rect(cx + i * scale, y + j * scale, scale, scale, color);
    }));
    cx += (rows[0].length + 1) * scale;
  }
}

// ---------------------------------------------------------------------------
// What each weather looks like. Colours are shared by both sizes.
// ---------------------------------------------------------------------------
const LOOKS = {
  clear: {
    sky: ['#2467c8', '#3a8ae0', '#62b0f0', '#9cd6f8', '#d8f0f4'],
    far: '#6f8fc4', peak: '#eef6ff', near: '#3f9a4c', nearLight: '#6cc45a', trees: '#1f6238', accent: '#1d6fd0',
  },
  rain: {
    sky: ['#26364f', '#364b68', '#4b6480', '#688297', '#8aa0aa'],
    far: '#46586f', peak: '#8b9cab', near: '#2f6248', nearLight: '#3f7a55', trees: '#1a3d35',
    cloud: ['#b9c6d4', '#8697ab', '#5b6c84'], accent: '#2b62a8',
  },
  storm: {
    sky: ['#120f2c', '#1e1a44', '#302a60', '#443c7a', '#5c5290'],
    far: '#2a2650', peak: '#5f5990', near: '#1d3b3c', nearLight: '#2a514a', trees: '#0e2226',
    cloud: ['#7d78a6', '#55507f', '#332f58'], accent: '#5b35a8',
  },
  snow: {
    sky: ['#6f93bf', '#8fb0d4', '#aecae4', '#cbe0f0', '#e4f0f8'],
    far: '#8ba6c8', peak: '#ffffff', near: '#dcebf6', nearLight: '#ffffff', trees: '#3f6a6c',
    cloud: ['#ffffff', '#d3e0ee', '#a3b8d0'], accent: '#2c7fb4',
  },
  snowstorm: {
    sky: ['#4a5b78', '#61758f', '#7c90a8', '#98abbf', '#b5c5d4'],
    far: '#7488a2', peak: '#c9d7e4', near: '#c3d3e2', nearLight: '#e6eff7', trees: '#54727c',
    cloud: ['#dbe5ee', '#a9b9ca', '#73859c'], accent: '#3a5c8c',
  },
  fog: {
    sky: ['#8e9ca8', '#a0adb7', '#b2bdc5', '#c4cdd3', '#d5dbdf'],
    far: '#a3b0b9', peak: '#b4bfc7', near: '#7f9690', nearLight: '#95a9a3', trees: '#5f7a78',
    cloud: ['#f4f7f8', '#d3dbe0', '#9dabb5'], accent: '#56707f',
  },
  hell: {
    sky: ['#2a0610', '#560c14', '#8c1a14', '#c83c14', '#f47a1c'],
    far: '#4a0c16', peak: '#ff9a2a', near: '#2c080e', nearLight: '#6c1414', trees: '#14040a', accent: '#a01414',
  },
};

// ---------------------------------------------------------------------------
// 16:9 picture (219x150)
// ---------------------------------------------------------------------------
const FLOOR = 118; // top of the caption bar

function pine(layer, x, y, h, color, cap) {
  for (let k = 0; k < 3; k++) {
    const top = y - h + k * h * 0.26;
    const half = h * (0.17 + k * 0.08);
    layer.poly([[x, top], [x + half, top + h * 0.42], [x - half, top + h * 0.42]], color);
    if (cap) layer.poly([[x, top], [x + half * 0.55, top + h * 0.2], [x - half * 0.55, top + h * 0.2]], cap);
  }
  layer.rect(x - 1, y - 3, 2, 3, color);
}

function flame(layer, x, y, w, h, lean = 0) {
  const tongue = (k, color) => layer.poly([
    [x - w * 0.5 * k, y], [x - w * 0.42 * k, y - h * 0.4 * k], [x - w * 0.16 * k, y - h * 0.28 * k],
    [x + lean * k, y - h * k], [x + w * 0.2 * k, y - h * 0.34 * k], [x + w * 0.44 * k, y - h * 0.52 * k], [x + w * 0.5 * k, y],
  ], color);
  tongue(1, '#e8381c');
  tongue(0.72, '#ff8a1e');
  tongue(0.42, '#ffe45c');
}

function cloudBig(layer, cx, cy, [light, mid, dark]) {
  const c = new Layer(layer.w, layer.h);
  const puffs = [[-26, 6, 15, 11], [-10, -4, 17, 15], [10, -7, 18, 16], [28, 4, 15, 12], [0, 9, 34, 9]];
  for (const [x, y, rx, ry] of puffs) c.ellipse(cx + x, cy + y, rx, ry, dark);
  c.inside(() => {
    for (const [x, y, rx, ry] of puffs) c.ellipse(cx + x - 1, cy + y - 4, rx, ry, mid);
    for (const [x, y, rx, ry] of puffs.slice(0, 4)) c.ellipse(cx + x - 3, cy + y - 7, rx * 0.78, ry * 0.7, light);
  });
  c.outline(INK, 1.5);
  layer.over(c);
}

function sunBig(layer, cx, cy) {
  const s = new Layer(layer.w, layer.h);
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    const reach = i % 2 ? 31 : 37;
    const at = (r, d) => [cx + Math.cos(a + d) * r, cy + Math.sin(a + d) * r];
    s.poly([at(24, -0.15), at(reach, 0), at(24, 0.15)], i % 2 ? '#ffb02e' : '#ffd23f');
  }
  s.ellipse(cx, cy, 21, 21, '#ffb02e');
  s.ellipse(cx - 1, cy - 1, 19, 19, '#ffdf4f');
  s.ellipse(cx - 5, cy - 6, 9, 8, '#fff6b4');
  s.outline('#a04a10', 1.5);
  layer.over(s);
}

function boltBig(layer, x, y) {
  const b = new Layer(layer.w, layer.h);
  b.poly([[x + 8, y], [x - 6, y + 22], [x + 2, y + 22], [x - 6, y + 46], [x + 15, y + 16], [x + 6, y + 16], [x + 16, y]], '#ffe14a');
  b.poly([[x + 9, y], [x - 1, y + 19], [x + 3, y + 19], [x + 12, y]], '#fffbd0');
  b.outline(INK, 1.5);
  layer.over(b);
}

function flakeBig(layer, cx, cy, r) {
  const f = new Layer(layer.w, layer.h);
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2 + Math.PI / 6;
    const at = (d, turn = 0) => [cx + Math.cos(a) * d + Math.cos(a + turn) * (turn ? r * 0.3 : 0), cy + Math.sin(a) * d + Math.sin(a + turn) * (turn ? r * 0.3 : 0)];
    f.limb(cx, cy, ...at(r), 1, '#ffffff');
    f.limb(...at(r * 0.58), ...at(r * 0.58, 0.9), 0.8, '#ffffff');
    f.limb(...at(r * 0.58), ...at(r * 0.58, -0.9), 0.8, '#ffffff');
  }
  f.outline('#2f5f94', 1.2);
  layer.over(f);
}

function fallBig(layer, weather, { count, seed, front = false }) {
  const rand = seeded(seed);
  for (let i = 0; i < count; i++) {
    const x = rand() * 240 - 8;
    const y = rand() * FLOOR;
    if (front && Math.abs(x - 158) < 20 && y > 24 && y < 72) continue; // keep the face clear
    if (weather === 'rain') layer.limb(x, y, x - 2, y + 7, 0.7, front ? '#d4ecff' : '#9cc4e6');
    if (weather === 'storm') layer.limb(x, y, x - 6, y + 9, 0.7, front ? '#cfd4ff' : '#8c90d0');
    if (weather === 'snow') layer.ellipse(x, y, 1 + rand() * 1.1, 1 + rand() * 1.1, '#ffffff');
    if (weather === 'snowstorm') {
      if (i % 3) layer.ellipse(x, y, 1.1 + rand() * 1.2, 1.1 + rand(), '#ffffff');
      else layer.limb(x, y, x - 9, y + 3, 0.7, '#f2f8ff');
    }
    if (weather === 'hell') layer.rect(x, y, 1 + (i % 2), 1 + (i % 2), i % 3 ? '#ffb02e' : '#fff08a');
  }
}

const MIST = ['#eef2f4', '#dbe2e6'];

/** Rolling bank of mist: solid along the middle, breaking up into dither at its top and bottom. */
function mistBank(layer, y, half, { color = MIST[0], x0 = 0, x1 = layer.w, wave = 2, phase = 0, dense = 1 } = {}) {
  for (let py = Math.floor(y - half - wave); py <= y + half + wave; py++) {
    for (let px = x0; px < x1; px++) {
      const mid = y + Math.sin(px * 0.09 + phase) * wave;
      const ends = Math.min(1, (px - x0 + 1) / 14, (x1 - px) / 14);
      const cover = (1 - Math.abs(py - mid) / half) * 1.6 * dense * (x0 > 0 || x1 < layer.w ? ends : 1);
      if (cover > BAYER[(py & 3) * 4 + (px & 3)]) layer.set(px, py, color);
    }
  }
}

function sceneBig(weather) {
  const look = LOOKS[weather];
  const s = new Layer(INN_TV_RECT.w, INN_TV_RECT.h);
  const snowy = weather === 'snow' || weather === 'snowstorm';
  s.ramp(0, 96, look.sky);

  // Cedar Valley: far range, hill line, pines.
  const range = [[0, 84], [16, 66], [28, 74], [50, 50], [66, 68], [80, 60], [100, 78], [124, 56], [144, 74], [168, 52], [190, 72], [206, 60], [219, 70]];
  s.poly([[0, 120], ...range, [219, 120]], look.far);
  for (const [x, y] of [[50, 50], [124, 56], [168, 52], [16, 66], [206, 60]]) {
    s.poly([[x, y], [x + 9, y + 10], [x + 4, y + 8], [x, y + 13], [x - 4, y + 8], [x - 8, y + 10]], look.peak);
  }
  s.poly([[0, 96], [30, 88], [70, 93], [110, 86], [160, 94], [219, 88], [219, 120], [0, 120]], look.nearLight);
  s.poly([[0, 102], [40, 96], [90, 101], [140, 95], [219, 101], [219, 120], [0, 120]], look.near);
  for (const [x, y, h] of [[8, 108, 24], [20, 112, 30], [84, 108, 20], [96, 113, 26], [200, 108, 26], [212, 114, 32]]) {
    if (weather === 'hell') {
      s.limb(x, y, x, y - h, 1.6, look.trees, 0.8);
      s.limb(x, y - h * 0.5, x + 6, y - h * 0.8, 1, look.trees);
      s.limb(x, y - h * 0.35, x - 5, y - h * 0.65, 1, look.trees);
    } else {
      pine(s, x, y, h, look.trees, snowy ? '#f4faff' : null);
    }
  }

  const ICON = [52, 36];
  if (weather === 'clear') {
    sunBig(s, 52, 42);
  } else if (weather === 'hell') {
    // A skull in the smoke over a burning valley.
    const k = new Layer(s.w, s.h);
    k.ellipse(52, 36, 20, 18, '#f6dcae');
    k.rect(41, 48, 22, 12, '#f6dcae');
    k.inside(() => {
      k.ellipse(66, 46, 12, 20, '#cf9a62');
      k.ellipse(50, 34, 17, 16, '#f6dcae');
    });
    k.ellipse(44, 38, 6, 6, '#2a0610');
    k.ellipse(60, 38, 6, 6, '#2a0610');
    k.ellipse(44, 39, 2.4, 2.4, '#ff5a1e');
    k.ellipse(60, 39, 2.4, 2.4, '#ff5a1e');
    k.poly([[52, 44], [55, 50], [49, 50]], '#2a0610');
    for (const x of [45, 50, 55, 60]) k.rect(x - 1, 54, 1, 6, '#6a2a1a');
    k.outline(INK, 1.5);
    for (const [x, w, h, lean] of [[30, 18, 30, -3], [41, 20, 42, 2], [54, 22, 48, -2], [66, 20, 40, 3], [76, 16, 28, 4]]) flame(s, x, 46, w, h, lean);
    s.over(k);
    for (const [x, w, h, lean] of [[10, 20, 26, 2], [30, 18, 18, -2], [52, 22, 28, 3], [74, 18, 20, -2], [94, 20, 26, 2], [116, 18, 18, 0], [200, 24, 34, -3], [216, 20, 24, 0]]) flame(s, x, 119, w, h, lean);
  } else if (weather === 'fog') {
    mistBank(s, 62, 9, { color: MIST[1], phase: 1, dense: 0.8 });
    mistBank(s, 82, 10, { phase: 2.4 });
    mistBank(s, 104, 11, { color: MIST[1], phase: 4 });
    cloudBig(s, ICON[0], ICON[1], look.cloud);
    const bars = new Layer(s.w, s.h);
    for (const [x0, x1, y] of [[18, 72, 62], [30, 86, 71], [22, 66, 80]]) bars.limb(x0, y, x1, y, 2.2, '#ffffff');
    bars.outline('#5b6d7a', 1.5);
    s.over(bars);
  } else {
    fallBig(s, weather, { count: { rain: 90, storm: 120, snow: 60, snowstorm: 130 }[weather], seed: 7 });
    if (weather === 'storm') boltBig(s, 48, 46);
    if (weather === 'snow') {
      flakeBig(s, 32, 70, 9);
      flakeBig(s, 54, 78, 10);
      flakeBig(s, 76, 68, 8);
    }
    if (weather === 'snowstorm') {
      flakeBig(s, 30, 72, 9);
      flakeBig(s, 70, 74, 9);
      boltBig(s, 46, 50);
    }
    if (weather === 'rain') {
      const d = new Layer(s.w, s.h);
      for (const [x, y] of [[30, 64], [48, 72], [66, 64], [39, 84], [58, 86]]) {
        d.ellipse(x, y + 3, 4, 4.5, '#4aa8f0');
        d.poly([[x, y - 7], [x + 3.6, y + 2], [x - 3.6, y + 2]], '#4aa8f0');
        d.rect(x - 2, y + 2, 1, 3, '#d8f2ff');
      }
      d.outline(INK, 1.2);
      s.over(d);
    }
    cloudBig(s, ICON[0], ICON[1], look.cloud);
  }
  return s;
}

/** Open umbrella with its top at x, y (or blown inside out); the handle runs down to `hand`. */
function umbrellaBig(layer, x, y, hand, blownOut) {
  const u = new Layer(layer.w, layer.h);
  if (blownOut) {
    u.limb(hand[0], hand[1], x + 6, y + 18, 1.3, '#8a8fa4');
    for (const [k, color] of [[0, '#d8304a'], [1, '#f4ecdc'], [2, '#d8304a'], [3, '#f4ecdc'], [4, '#a81e38']]) {
      const edge = (n) => [x - 26 + n * 14, y - 6 + [0, 7, 3, 8, -2, 4][n]];
      const [ax, ay] = edge(k);
      const [bx, by] = edge(k + 1);
      u.poly([[x + 6, y + 24], [ax, ay], [(ax + bx) / 2, (ay + by) / 2 + 5], [bx, by]], color);
    }
  } else {
    const span = 44;
    const dome = (half, color) => u.fill((px, py) => py < y + 22 && ((px - x) / half) ** 2 + ((py - y - 22) / 23) ** 2 <= 1, color);
    dome(span, '#d8304a');
    dome(span * 0.64, '#f4ecdc');
    dome(span * 0.24, '#d8304a');
    u.inside(() => u.fill((px, py) => ((px - x + 7) / span) ** 2 + ((py - y - 26) / 25) ** 2 > 1 && px > x, '#8c1a34'));
    for (const n of [-36, -18, 0, 18, 36]) u.ellipse(x + n, y + 23, 8, 4, n % 36 ? '#f4ecdc' : '#d8304a');
    const canopy = u.px.slice();
    u.limb(hand[0], hand[1], x, y - 1, 1.3, '#8a8fa4');
    canopy.forEach((c, i) => {
      if (c) u.px[i] = c;
    });
  }
  u.outline(INK, 1.5);
  layer.over(u);
}

function reporterBig(layer, weather) {
  const cx = 158;
  const cold = weather === 'snow' || weather === 'snowstorm';
  const parka = weather === 'snowstorm';
  const coat = parka ? '#d8482c' : COAT;
  const coatDark = parka ? '#96261e' : COAT_DARK;
  const coatLight = parka ? '#f47c50' : COAT_LIGHT;
  const glove = cold ? '#2f5fa8' : SKIN;
  const umbrella = weather === 'rain' || weather === 'storm';
  const hand = umbrella ? [cx + 21, 90] : [cx + 9, 98];
  if (weather === 'rain') umbrellaBig(layer, cx + 2, 7, hand, false);
  if (weather === 'storm') umbrellaBig(layer, cx + 14, 11, hand, true);

  const r = new Layer(layer.w, layer.h);
  // Body
  r.poly([[cx - 12, 71], [cx + 12, 71], [cx + 27, 77], [cx + 33, 88], [cx + 35, 120], [cx - 33, 120], [cx - 31, 88], [cx - 26, 77]], coat);
  r.inside(() => {
    r.poly([[cx + 12, 71], [cx + 40, 76], [cx + 40, 120], [cx + 14, 120], [cx + 20, 96]], coatDark);
    r.poly([[cx - 12, 71], [cx - 26, 76], [cx - 32, 88], [cx - 28, 88], [cx - 23, 79], [cx - 10, 74]], coatLight);
  });
  if (parka) {
    r.rect(cx - 1, 76, 3, 44, '#5a1414');
    for (const y of [84, 96, 108]) r.rect(cx - 3, y, 7, 2, '#e8dcc0');
    r.rect(cx - 24, 102, 15, 2, coatDark);
  } else {
    r.poly([[cx - 10, 69], [cx + 10, 69], [cx + 1, 104], [cx - 1, 104]], SHIRT);
    r.poly([[cx - 11, 70], [cx - 19, 80], [cx - 13, 84], [cx - 16, 88], [cx - 1, 108], [cx - 2, 100]], coatDark);
    r.poly([[cx + 11, 70], [cx + 19, 80], [cx + 13, 84], [cx + 16, 88], [cx + 1, 108], [cx + 2, 100]], '#9a5e14');
    r.line(cx - 11, 71, cx - 1, 106, INK);
    r.line(cx + 11, 71, cx + 1, 106, INK);
    if (weather === 'storm') {
      r.poly([[cx - 3, 73], [cx + 3, 73], [cx + 14, 82], [cx + 30, 80], [cx + 27, 88], [cx + 10, 89], [cx - 2, 80]], TIE);
    } else {
      r.poly([[cx - 3, 73], [cx + 3, 73], [cx + 2, 78], [cx + 4, 95], [cx, 101], [cx - 4, 95], [cx - 2, 78]], TIE);
      r.line(cx - 2, 86, cx + 2, 83, '#ff8a8a');
      r.line(cx - 3, 93, cx + 3, 89, '#ff8a8a');
    }
    r.rect(cx + 15, 92, 9, 2, INK);
    r.poly([[cx + 16, 92], [cx + 18, 87], [cx + 20, 91], [cx + 22, 87], [cx + 23, 92]], SHIRT);
  }
  // Neck and head
  r.rect(cx - 6, 60, 12, 12, SKIN_DARK);
  r.ellipse(cx - 14, 50, 3, 4.5, SKIN);
  r.ellipse(cx + 14, 50, 3, 4.5, SKIN_DARK);
  r.ellipse(cx, 47, 14, 15, SKIN);
  r.ellipse(cx, 54, 11.5, 12, SKIN);
  r.inside(() => {
    r.poly([[cx + 9, 36], [cx + 15, 40], [cx + 15, 62], [cx + 2, 68], [cx + 8, 60], [cx + 10, 50]], SKIN_DARK);
    r.ellipse(cx - 8, 55, 3, 2, cold ? '#f0705c' : '#f59c74');
    r.ellipse(cx + 7, 55, 3, 2, cold ? '#d8503f' : '#d98a5c');
  });

  // Face
  const brow = weather === 'storm' || weather === 'hell' ? 40 : 42;
  r.rect(cx - 10, brow, 7, 2, HAIR);
  r.rect(cx + 3, brow, 7, 2, HAIR);
  if (weather === 'clear') {
    r.rect(cx - 12, 45, 24, 2, INK);
    r.poly([[cx - 12, 45], [cx - 1, 45], [cx - 2, 52], [cx - 9, 53]], INK);
    r.poly([[cx + 1, 45], [cx + 12, 45], [cx + 9, 53], [cx + 2, 52]], INK);
    r.line(cx - 9, 50, cx - 5, 46, '#6fb8f0');
    r.line(cx + 4, 50, cx + 8, 46, '#6fb8f0');
  } else if (parka) {
    r.rect(cx - 9, 48, 6, 2, INK);
    r.rect(cx + 3, 48, 6, 2, INK);
  } else {
    const wide = weather === 'storm' || weather === 'hell';
    for (const ex of [cx - 7, cx + 6]) {
      r.ellipse(ex, 47.5, wide ? 4 : 3.2, wide ? 4 : 3, '#ffffff');
      r.rect(ex - (wide ? 1 : 2), wide ? 46 : 46, 2, 3, INK);
    }
  }
  r.rect(cx - 2, 49, 2, 5, SKIN_DARK);
  r.rect(cx - 3, 53, 5, 2, SKIN_DARK);
  if (weather === 'storm' || weather === 'hell') {
    r.ellipse(cx, 63, 5, 3.6, '#5a1220');
    r.rect(cx - 3, 60, 7, 1, '#ffffff');
  } else if (parka) {
    r.rect(cx - 5, 61, 10, 3, INK);
    r.rect(cx - 4, 61, 8, 1, '#ffffff');
    r.rect(cx - 1, 61, 1, 2, INK);
  } else {
    r.poly([[cx - 6, 60], [cx + 6, 60], [cx + 3, 65], [cx - 3, 65]], '#7a1a28');
    r.rect(cx - 5, 60, 10, 2, '#ffffff');
  }
  const stache = parka ? '#dcecf8' : HAIR;
  r.poly([[cx, 55], [cx + 8, 58], [cx + 10, 61], [cx + 3, 60], [cx, 59], [cx - 3, 60], [cx - 10, 61], [cx - 8, 58]], stache);
  if (parka) for (const [x, h] of [[-8, 5], [-5, 3], [5, 4], [8, 5]]) r.rect(cx + x, 61, 1, h, '#bfe4fa');

  // Hair or hat
  if (weather === 'snow') {
    r.poly([[cx - 15, 42], [cx - 13, 32], [cx - 6, 27], [cx + 6, 27], [cx + 13, 32], [cx + 15, 42]], '#2f5fa8');
    r.inside(() => r.poly([[cx + 5, 27], [cx + 16, 32], [cx + 16, 42], [cx + 9, 42]], '#1e3f78'));
    r.rect(cx - 16, 38, 32, 5, '#f4ecdc');
    for (let x = cx - 14; x < cx + 16; x += 4) r.rect(x, 38, 1, 5, '#b8ac98');
    r.ellipse(cx, 24, 5, 4.5, '#f4ecdc');
    r.poly([[cx - 14, 68], [cx + 14, 68], [cx + 16, 77], [cx - 16, 77]], '#d8304a');
    r.poly([[cx + 5, 75], [cx + 13, 75], [cx + 15, 98], [cx + 7, 98]], '#d8304a');
    for (const x of [-10, -2, 6]) r.poly([[cx + x, 68], [cx + x + 4, 68], [cx + x + 2, 77], [cx + x - 2, 77]], '#f4ecdc');
    r.rect(cx + 6, 84, 9, 3, '#f4ecdc');
    r.rect(cx + 7, 92, 8, 3, '#f4ecdc');
  } else if (parka) {
    const hood = new Layer(r.w, r.h);
    hood.ellipse(cx, 49, 21, 24, coat);
    hood.inside(() => hood.poly([[cx + 6, 24], [cx + 24, 30], [cx + 24, 76], [cx + 12, 76]], coatDark));
    for (let i = 0; i < 26; i++) {
      const a = (i / 26) * Math.PI * 2;
      hood.ellipse(cx + Math.cos(a) * 15.5, 49 + Math.sin(a) * 18, 3.6, 3.6, i % 2 ? '#cbb48c' : '#ead9b4');
    }
    hood.fill((x, y) => ((x - cx) / 13) ** 2 + ((y - 50) / 15.5) ** 2 <= 1, INK);
    // Keep the face, drop it into the hood opening.
    for (let y = 0; y < r.h; y++) {
      for (let x = 0; x < r.w; x++) {
        const c = hood.px[y * r.w + x];
        if (c && ((x + 0.5 - cx) / 12) ** 2 + ((y + 0.5 - 51) / 14.5) ** 2 > 1) r.px[y * r.w + x] = c;
      }
    }
    r.poly([[cx - 16, 30], [cx - 8, 24], [cx + 8, 24], [cx + 16, 31], [cx + 8, 28], [cx - 7, 28]], '#ffffff');
    r.poly([[cx - 29, 80], [cx - 24, 74], [cx - 15, 73], [cx - 18, 79], [cx - 24, 80]], '#ffffff');
    r.poly([[cx + 16, 73], [cx + 25, 74], [cx + 31, 82], [cx + 24, 80], [cx + 19, 79]], '#ffffff');
  } else {
    const hair = weather === 'hell' ? '#2a1414' : HAIR;
    const shine = weather === 'hell' ? '#5a2418' : HAIR_LIGHT;
    r.poly([[cx - 15, 46], [cx - 16, 36], [cx - 10, 28], [cx + 2, 26], [cx + 12, 30], [cx + 16, 38], [cx + 15, 47], [cx + 12, 42], [cx + 10, 37], [cx - 2, 38], [cx - 9, 35], [cx - 12, 41]], hair);
    r.poly([[cx - 9, 32], [cx + 2, 29], [cx + 9, 32], [cx + 1, 31]], shine);
    if (weather === 'storm') {
      r.poly([[cx - 4, 28], [cx + 10, 22], [cx + 26, 24], [cx + 17, 28], [cx + 30, 32], [cx + 17, 34], [cx + 24, 41], [cx + 13, 39], [cx + 6, 33]], hair);
      r.line(cx + 8, 26, cx + 20, 25, shine);
      r.line(cx + 10, 31, cx + 22, 32, shine);
    }
    if (weather === 'hell') {
      for (const [x, w, h, lean] of [[-9, 10, 16, -3], [0, 13, 23, 1], [9, 11, 17, 4]]) flame(r, cx + x, 33, w, h, lean);
      r.ellipse(cx - 9, 58, 2.5, 1.6, '#5a3a30');
      r.ellipse(cx + 8, 50, 2, 1.6, '#5a3a30');
      r.ellipse(cx - 12, 42, 1.4, 2.4, '#8fdcff');
      r.ellipse(cx + 12, 55, 1.4, 2.4, '#8fdcff');
      r.ellipse(cx - 20, 96, 5, 4, '#5a2c14');
      r.ellipse(cx + 24, 108, 5, 4, '#4a2010');
      r.ellipse(cx - 20, 96, 2, 1.5, '#ff7a1e');
    }
  }

  // Microphone arm, or the hand on the umbrella
  const arm = new Layer(r.w, r.h);
  arm.limb(cx + 28, 86, cx + 35, 108, 7, coatDark, 6.5);
  arm.limb(cx + 35, 108, hand[0] + 5, hand[1] + 5, 6.5, coatDark, 5);
  if (umbrella) {
    arm.limb(hand[0] + 1, hand[1] + 9, hand[0] - 1, 72, 1.3, '#8a8fa4');
  } else {
    arm.limb(hand[0] - 1, hand[1] + 3, hand[0] - 5, hand[1] - 12, 1.8, '#3a3c4c');
    arm.ellipse(hand[0] - 6, hand[1] - 15, 4.4, 4.8, '#70748a');
    arm.ellipse(hand[0] - 7, hand[1] - 17, 2, 2, '#b8bccc');
    arm.rect(hand[0] - 9, hand[1] - 10, 8, 4, '#d8304a');
  }
  arm.ellipse(hand[0], hand[1], 5.2, 4.8, glove);
  arm.outline(INK, 1);
  // Pointing arm
  const point = new Layer(r.w, r.h);
  point.limb(cx - 25, 85, cx - 42, 92, 7, coat, 6.5);
  point.limb(cx - 42, 92, cx - 55, 74, 6.5, coat, 5);
  point.inside(() => {
    point.limb(cx - 24, 90, cx - 42, 98, 4, coatDark);
    point.limb(cx - 45, 97, cx - 52, 82, 2, coatDark);
    point.limb(cx - 30, 81, cx - 40, 86, 1.2, coatLight);
  });
  point.limb(cx - 55, 74, cx - 57, 71, 5, parka ? '#ead9b4' : SHIRT);
  point.ellipse(cx - 60, 66, 5.4, 5.2, glove);
  point.limb(cx - 62, 64, cx - 71, 55, 1.9, glove, 1.5);
  point.limb(cx - 57, 63, cx - 57, 58, 1.6, glove);
  point.outline(INK, 1);

  r.outline(INK, 1.5);
  layer.over(r);
  layer.over(arm);
  layer.over(point);
}

function captionBig(layer, weather, label) {
  const { accent } = LOOKS[weather];
  const top = FLOOR;
  layer.rect(0, top, layer.w, layer.h - top, NAVY);
  layer.rect(0, top, layer.w, 2, GOLD);
  layer.rect(0, top + 2, layer.w, 1, INK);
  layer.poly([[0, top + 3], [78, top + 3], [70, layer.h], [0, layer.h]], GOLD);
  layer.poly([[78, top + 3], [81, top + 3], [73, layer.h], [70, layer.h]], INK);
  layer.poly([[81, top + 3], [layer.w, top + 3], [layer.w, layer.h], [73, layer.h]], accent);
  layer.rect(73, layer.h - 5, layer.w, 5, NAVY);
  drawText(layer, FONT_BIG, 'TODAY', 9, top + 7, 2, NAVY);
  const x = 82 + Math.round((layer.w - 10 - 82 - textWidth(FONT_BIG, label, 2)) / 2);
  drawText(layer, FONT_BIG, label, x + 1, top + 8, 2, INK);
  drawText(layer, FONT_BIG, label, x, top + 7, 2, '#ffffff');
}

function drawBig(weather, label) {
  const s = sceneBig(weather);
  reporterBig(s, weather);
  const front = { rain: 14, storm: 26, snow: 16, snowstorm: 46, hell: 30 }[weather];
  if (front) fallBig(s, weather, { count: front, seed: 23, front: true });
  if (weather === 'fog') {
    // Mist drifts in front of the reporter, below the face.
    mistBank(s, 112, 9, { phase: 0.6 });
    mistBank(s, 97, 4, { color: MIST[1], x0: 128, x1: 219, phase: 2, dense: 0.7 });
  }
  captionBig(s, weather, label);
  return s;
}

// ---------------------------------------------------------------------------
// 4:3 picture (53x37): every pixel placed for that size
// ---------------------------------------------------------------------------
const FLOOR_43 = 28;

const HEADS_43 = {
  clear: ['..hhhhh..', '.hhHHhhh.', '.hsssssh.', '.sKKKKKs.', '.sKKsKKd.', '.sssdssd.', '..hhhhd..', '..swwsd..', '...ssd...'],
  rain: ['..hhhhh..', '.hhHHhhh.', '.hsssssh.', '.ssssssd.', '.sKssKsd.', '.sssdssd.', '..hhhhd..', '..swwsd..', '...ssd...'],
  storm: ['..hhhhhhh', '.hhHHhhhhh', '.hsssshhh', '.sWWsWWdh', '.sWKsWKd.', '.sssdssd.', '..hhhhd..', '..smmsd..', '...ssd...'],
  fog: ['..hhhhh..', '.hhHHhhh.', '.hsssssh.', '.ssssssd.', '.sKssKsd.', '.sssdssd.', '..hhhhd..', '..swwsd..', '...ssd...'],
  snow: ['...ccc...', '..bbbbB..', '.bbbbbBB.', '.ccccccc.', '.sKssKsd.', '.rssdsrd.', '..hhhhd..', '..swwsd..', '...ssd...'],
  snowstorm: ['..wwwww..', '.ppppppP.', 'pcccccccP', 'pcssssscP', 'pcKKsKKcP', 'pcssdsscP', 'pcwwwwwcP', 'pccsmscPP', '.pcccccP.'],
  hell: ['.f.fy.f..', '.fyyyyff.', '.hhhhhhh.', '.sWWsWWd.', '.sWKsWKd.', '.sssdssd.', '..hhhhd..', '..smmsd..', '...ssd...'],
};

function reporter43(layer, weather) {
  const parka = weather === 'snowstorm';
  const cold = parka || weather === 'snow';
  const coat = parka ? '#e0502f' : COAT;
  const coatDark = parka ? '#9c2a20' : COAT_DARK;
  const colors = {
    h: weather === 'hell' ? '#3a1816' : HAIR, H: HAIR_LIGHT, s: SKIN, d: SKIN_DARK, K: INK, W: '#ffffff', w: '#ffffff', m: '#6a1420',
    c: '#f0e4c8', b: '#2f6fc0', B: '#1e4480', r: '#f0705c', p: coat, P: coatDark, f: '#ff6a1e', y: '#ffe04a',
  };
  if (weather === 'rain') {
    const u = new Layer(layer.w, layer.h);
    u.sprite(27, 1, ['......rrwwrr......', '...rrrrwwwwrrrr...', '.rrrrrwwwwwwrrrrr.', 'rrrrrwwwwwwwwrrrrr', 'rr..rr..ww..rr..rr'], { r: '#e0344e', w: '#f6eede' });
    u.line(44, 5, 44, 24, '#9aa0b4');
    u.outline(INK);
    layer.over(u);
  }
  if (weather === 'storm') {
    const u = new Layer(layer.w, layer.h);
    u.sprite(40, 2, ['r....w....r', 'rr..www..rr', '.rrrwwwrrr.', '..rrwwwrr..', '....www....'], { r: '#e0344e', w: '#f6eede' });
    u.line(45, 7, 45, 24, '#9aa0b4');
    u.outline(INK);
    layer.over(u);
  }

  const r = new Layer(layer.w, layer.h);
  const top = weather === 'rain' ? 7 : 5;
  const x = 31;
  const y = top + 9;
  r.sprite(x - 2, y, ['...ccwwwdd...', '..cccwtwddd..', '.ccccwtwdddd.', '.ccccctddddd.', '.ccccctddddd.'], {
    c: coat, d: coatDark, w: parka ? coat : SHIRT, t: parka ? INK : TIE,
  });
  r.rect(x - 1, y + 5, 11, 20, coat);
  r.rect(x + 5, y + 5, 5, 20, coatDark);
  if (weather === 'snow') r.sprite(x, y - 1, ['.rrwrrwr.', '.....rr..', '.....rr..', '.....ww..'], { r: '#d8304a', w: '#f6eede' });
  // Pointing arm
  r.limb(x - 0.5, y + 4, x - 5, y + 4, 1.4, coat);
  r.limb(x - 5, y + 4, x - 6.5, y + 1, 1.3, coat);
  r.rect(x - 9, y - 2, 2, 2, cold ? '#2f6fc0' : SKIN);
  r.set(x - 10, y - 3, cold ? '#2f6fc0' : SKIN);
  // Other hand: on the umbrella, or a microphone
  if (weather === 'rain' || weather === 'storm') {
    r.rect(x + 12, y + 3, 3, 2, SKIN);
    r.limb(x + 10, y + 7, x + 13, y + 6, 1.2, coatDark);
  } else {
    r.rect(x + 3, y + 5, 2, 2, cold ? '#2f6fc0' : SKIN);
    r.rect(x + 3, y + 3, 2, 2, '#aeb4c8');
  }
  r.sprite(x, top, HEADS_43[weather], colors);
  r.outline(INK);
  layer.over(r);
}

const CLOUD_43 = ['......llll......', '.....llllllm....', '..ll.llllllm.mm.', '.llllllllllmmmmm', 'lllllmmlmmmmmmmm', 'mmmmmmmmmmmmmddd', '.dddddddddddddd.'];
const PINE_43 = ['..t..', '..t..', '.ttt.', '..t..', '.ttt.', 'ttttt', '.ttt.', 'ttttt', '..t..'];

function icon43(layer, weather) {
  const look = LOOKS[weather];
  const i = new Layer(layer.w, layer.h);
  if (weather === 'clear') {
    i.ellipse(13, 12, 5, 5, '#ffd83c');
    i.ellipse(12, 11, 2.4, 2.4, '#fff6b4');
    for (const [x, y, w, h] of [[12, 3, 2, 2], [12, 19, 2, 2], [4, 11, 2, 2], [20, 11, 2, 2], [6, 5, 2, 2], [18, 5, 2, 2], [6, 17, 2, 2], [18, 17, 2, 2]]) i.rect(x, y, w, h, '#ffc02e');
    i.outline('#a04a10');
  } else if (weather === 'hell') {
    i.sprite(7, 2, ['..f....f....', '..ff..fff..f', '.fff.ffyf.ff', '.fyffyyyffyf', '..wwwwwwww..', '.wwwwwwwwwv.', '.wKKwwwKKwv.', '.wKOwwwKOwv.', '.wwwwKwwwwv.', '..wwwwwwvv..', '...wKwKwv...', '...wKwKwv...'], {
      f: '#ff5a1e', y: '#ffd83c', w: '#f6dcae', v: '#cf9a62', K: '#2a0610', O: '#ff7a1e',
    });
    i.outline(INK);
  } else {
    const [l, m, d] = look.cloud;
    const bolt = weather === 'storm' || weather === 'snowstorm';
    if (bolt) i.sprite(11, 11, ['..yyy', '.yyy.', 'yyyyy', '..yy.', '.yy..', '.y...', 'y....'], { y: '#ffe14a' });
    if (weather === 'rain') {
      for (const [x, y] of [[7, 13], [12, 15], [17, 13], [9, 19], [15, 20]]) i.sprite(x, y, ['.b', 'bb', 'bb'], { b: '#62bcff' });
    }
    const flakes = { snow: [[6, 13], [12, 16], [17, 13]], snowstorm: [[5, 13], [18, 13]] }[weather] || [];
    i.sprite(5, 3, CLOUD_43, { l, m, d });
    if (weather === 'fog') for (const [x, y, w] of [[4, 12, 14], [7, 16, 15], [5, 20, 11]]) i.rect(x, y, w, 2, '#ffffff');
    i.outline({ snow: '#2f5f94', fog: '#4f6270' }[weather] || INK);
    for (const [x, y] of flakes) i.sprite(x, y, ['.bwb.', 'wbwbw', 'bwwwb', 'wbwbw', '.bwb.'], { w: '#ffffff', b: '#2f66a8' });
  }
  layer.over(i);
}

function fall43(layer, weather, count, seed) {
  const rand = seeded(seed);
  for (let n = 0; n < count; n++) {
    const x = Math.floor(rand() * 56);
    const y = Math.floor(rand() * FLOOR_43);
    if (weather === 'rain') layer.line(x, y, x, y + 1, '#a8d0f0');
    if (weather === 'storm') layer.line(x, y, x - 1, y + 2, '#9ca0e0');
    if (weather === 'snow') layer.set(x, y, '#ffffff');
    if (weather === 'snowstorm') layer.line(x, y, x - (n % 2), y, '#ffffff');
    if (weather === 'hell') layer.set(x, y, n % 2 ? '#ffb02e' : '#fff08a');
  }
}

function draw43(weather, label) {
  const look = LOOKS[weather];
  const s = new Layer(INN_TV_RECT_43.w, INN_TV_RECT_43.h);
  s.ramp(0, 24, look.sky);
  s.poly([[0, 21], [6, 15], [10, 19], [17, 13], [24, 20], [33, 14], [42, 20], [49, 14], [53, 17], [53, 37], [0, 37]], look.far);
  s.rect(0, 23, 53, 2, look.nearLight);
  s.rect(0, 25, 53, 12, look.near);
  for (const [x, y] of [[0, 18], [18, 19], [23, 17], [44, 19], [48, 17]]) s.sprite(x, y, PINE_43, { t: look.trees });
  if (weather === 'hell') for (const x of [3, 10, 17, 24, 50]) s.sprite(x - 2, 23, ['..f..', '.ff.f', 'ffyff', 'fyyyf', 'yyyyy'], { f: '#ff5a1e', y: '#ffd83c' });
  if (weather === 'fog') for (const [y, phase] of [[16, 0], [24, 2]]) mistBank(s, y, 3, { color: MIST[1], wave: 1, phase, dense: 0.7 });
  fall43(s, weather, { rain: 34, storm: 34, snow: 30, snowstorm: 60 }[weather] || 0, 5);
  icon43(s, weather);
  reporter43(s, weather);
  fall43(s, weather, { rain: 5, storm: 8, snow: 5, snowstorm: 16, hell: 9 }[weather] || 0, 11);
  if (weather === 'fog') mistBank(s, 26, 2.5, { wave: 1, phase: 1 });
  s.rect(0, FLOOR_43, 53, 9, look.accent);
  s.rect(0, FLOOR_43, 53, 1, GOLD);
  const x = Math.round((53 - textWidth(FONT_SMALL, label, 1)) / 2);
  drawText(s, FONT_SMALL, label, x, FLOOR_43 + 2, 1, '#ffffff');
  return s;
}

// ---------------------------------------------------------------------------
// Curved screen edge and output
// ---------------------------------------------------------------------------
const mask = PNG.sync.read(fs.readFileSync(path.join(ROOT, 'assets', 'fullsend-bar-crt-mask.png')));
const layout = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets', 'fullsend-bar-layout.json'), 'utf8'));

/** Average mask alpha over one output pixel; `k` is how many bar-picture pixels it covers. */
function maskAlpha(x, y, k) {
  let sum = 0;
  let area = 0;
  for (let sy = Math.floor(y * k); sy < Math.ceil((y + 1) * k); sy++) {
    const h = Math.min(sy + 1, (y + 1) * k) - Math.max(sy, y * k);
    for (let sx = Math.floor(x * k); sx < Math.ceil((x + 1) * k); sx++) {
      const share = h * (Math.min(sx + 1, (x + 1) * k) - Math.max(sx, x * k));
      sum += mask.data[(sy * mask.width + sx) * 4 + 3] * share;
      area += share;
    }
  }
  return Math.round(sum / area);
}

function toPng(layer, rect, k) {
  const png = new PNG({ width: rect.w, height: rect.h });
  layer.px.forEach((c, i) => {
    const alpha = maskAlpha(rect.x + (i % rect.w), rect.y + Math.floor(i / rect.w), k);
    png.data.set([...(c || [0, 0, 0]), alpha], i * 4);
  });
  return png;
}

const b = layout.crt.overlayBounds;
if (b.x !== INN_TV_RECT.x || b.y !== INN_TV_RECT.y || b.width !== INN_TV_RECT.w || b.height !== INN_TV_RECT.h) {
  throw new Error('generate-inn-tv: INN_TV_RECT in public/src/inn-tv.js does not match assets/fullsend-bar-layout.json');
}

let stale = 0;
for (const weather of INN_TV_WEATHERS) {
  const { label } = getWeatherMode(weather);
  for (const [dir, png] of [
    ['ui', toPng(drawBig(weather, label), INN_TV_RECT, 1)],
    ['ui43', toPng(draw43(weather, label), INN_TV_RECT_43, mask.width / BAR_W_43)],
  ]) {
    const name = `${dir}/inn-tv-${weather}.png`;
    const file = path.join(ROOT, 'public', 'assets', name);
    if (!CHECK) {
      const data = PNG.sync.write(png);
      fs.writeFileSync(file, data);
      console.log(`wrote ${name} (${data.length} bytes)`);
    } else if (!fs.existsSync(file) || !PNG.sync.read(fs.readFileSync(file)).data.equals(png.data)) {
      stale += 1;
      console.error(`stale: ${name} (run npm run generate-inn-tv)`);
    }
  }
}
if (CHECK) {
  console.log(stale ? `${stale} file(s) out of date` : 'Inn TV pictures are up to date');
  process.exitCode = stale ? 1 : 0;
}
