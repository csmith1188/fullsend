// The office laptop: where things are in the CedarNet Browser picture (assets/ui/laptop.png) and
// its live taskbar clock. Render-only, shared by the 16:9 and 4:3 menus (Browser + Node).

/** Full-size picture, and the reduced copy used by the 4:3 menus. */
export const LAPTOP_IMG = Object.freeze({ w: 1608, h: 978 });
export const LAPTOP_IMG_43 = Object.freeze({ w: 400, h: 243 });

/** Areas in full-size picture pixels [x0, y0, x1, y1]. Banners are in hubActionsForRoom('laptop') order. */
export const LAPTOP_BANNERS = Object.freeze([
  [8, 158, 1600, 408], // FaceSpace.com
  [8, 413, 1600, 663], // RainForest.com
  [8, 668, 1600, 914], // Play Online
]);

const TRAY_BG = 'rgb(181,182,189)';
const INK = 'rgb(16,17,20)';

/** The lettering of the painted "10:24 PM", with the missing digits and the A drawn to match. */
const GLYPHS = {
  0: ['.###.', '#...#', '#..##', '#.#.#', '##..#', '#...#', '.###.'],
  1: ['..#..', '.##..', '..#..', '..#..', '..#..', '..#..', '.###.'],
  2: ['.###.', '#...#', '....#', '..##.', '.#...', '#....', '#####'],
  3: ['.###.', '#...#', '....#', '..##.', '....#', '#...#', '.###.'],
  4: ['...#.', '..##.', '.#.#.', '#..#.', '#####', '...#.', '...#.'],
  5: ['#####', '#....', '####.', '....#', '....#', '#...#', '.###.'],
  6: ['.###.', '#....', '#....', '####.', '#...#', '#...#', '.###.'],
  7: ['#####', '....#', '...#.', '...#.', '..#..', '..#..', '..#..'],
  8: ['.###.', '#...#', '#...#', '.###.', '#...#', '#...#', '.###.'],
  9: ['.###.', '#...#', '#...#', '.####', '....#', '....#', '.###.'],
  A: ['.###.', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
  P: ['####.', '#...#', '#...#', '####.', '#....', '#....', '#....'],
  M: ['#...#', '##.##', '#.#.#', '#.#.#', '#...#', '#...#', '#...#'],
  ':': ['.', '.', '#', '.', '.', '#', '.'],
  ' ': ['.', '.', '.', '.', '.', '.', '.'],
};

/** Every letter the clock can draw. */
export const LAPTOP_CLOCK_CHARS = Object.freeze(Object.keys(GLYPHS));

/** Draw `text` with its right edge at `right`, one glyph cell being cw x ch canvas pixels. */
function drawClockText(ctx, text, right, top, cw, ch) {
  const glyphs = [...text.replace(/\s*([AP]M)$/, ' $1')].map((c) => GLYPHS[c] || GLYPHS[' ']);
  let x = right - (glyphs.reduce((n, g) => n + g[0].length + 1, 0) - 1) * cw;
  ctx.fillStyle = INK;
  for (const rows of glyphs) {
    rows.forEach((row, y) => {
      for (const run of row.matchAll(/#+/g)) ctx.fillRect(x + run.index * cw, top + y * ch, run[0].length * cw, ch);
    });
    x += (rows[0].length + 1) * cw;
  }
}

/** Cover the painted clock in the full-size picture (drawn at ox, oy and `scale`) with `time`. */
export function drawLaptopClock(ctx, time, ox, oy, scale) {
  ctx.fillStyle = TRAY_BG;
  ctx.fillRect(ox + 1464 * scale, oy + 934 * scale, 130 * scale, 30 * scale);
  drawClockText(ctx, time, ox + 1588 * scale, oy + 939 * scale, 2.75 * scale, 3 * scale);
}

/**
 * The same clock in the reduced picture. Its letters shrink to 5 px there, so they are redrawn at
 * 7 px; the box grows left over the modem lights to fit them.
 */
export function drawLaptopClock43(ctx, time, ox, oy) {
  ctx.fillStyle = TRAY_BG;
  ctx.fillRect(ox + 347, oy + 231, 50, 10);
  ctx.fillStyle = 'rgb(108,112,124)';
  ctx.fillRect(ox + 350, oy + 231, 1, 10);
  ctx.fillStyle = 'rgb(224,224,226)';
  ctx.fillRect(ox + 351, oy + 231, 1, 10);
  drawClockText(ctx, time, ox + 396, oy + 233, 1, 1);
}
