// Bitmap text for 4:3 mode. Browser fonts at 7-9 px turn to blur once the 400x300 picture is
// scaled up, so installPixelText(ctx) makes fillText / measureText on that one context draw a 5x7
// pixel font at whole-number sizes. ctx.font, textAlign, textBaseline and fillStyle work as usual;
// widths are proportional (digits share one width). A character without a glyph uses the browser font.

const CAP_H = 7;
const CELL_H = 8; // caps plus one descender row
const SPACE_W = 3;

// Five hex bytes per glyph: columns left to right, bit 0 = top row. Printable ASCII from '!'.
const ASCII = `
00005F0000 0007000700 147F147F14 242A7F2A12 2313086462 3649562050 0008070300 001C224100
0041221C00 2A1C7F1C2A 08083E0808 0080703000 0808080808 0000606000 2010080402 3E5149453E
00427F4000 7249494946 2141494D33 1814127F10 2745454539 3C4A494931 4121110907 3649494936
464949291E 0000140000 0040340000 0008142241 1414141414 0041221408 0201590906 3E415D594E
7C1211127C 7F49494936 3E41414122 7F4141413E 7F49494941 7F09090901 3E41415173 7F0808087F
00417F4100 2040413F01 7F08142241 7F40404040 7F021C027F 7F0408107F 3E4141413E 7F09090906
3E4151215E 7F09192946 2649494932 01017F0101 3F4040403F 1F2040201F 3F4038403F 6314081463
0304780403 6151494543 007F414141 0204081020 004141417F 0402010204 4040404040 0003070800
2054547840 7F28444438 3844444428 384444287F 3854545418 00087E0902 18A4A49C78 7F08040478
00447D4000 2040403D00 7F10284400 00417F4000 7C04780478 7C08040478 3844444438 FC18242418
18242418FC 7C08040408 4854545424 04043F4424 3C4040207C 1C2040201C 3C4030403C 4428102844
4C9090907C 4464544C44 0008364100 0000770000 0041360800 0201020402`.trim().split(/\s+/);

const SYMBOLS = {
  '•': '1C1C1C', '·': '1818', '—': '0808080808', '–': '08080808', '−': '0808080808',
  '…': '4000400040', '→': '08082A1C08', '←': '081C2A0808', '↑': '04027F0204', '↓': '10207F2010',
  '★': '241C1E1C24', '×': '2214081422', '÷': '08082A0808', '◀': '081C3E7F', '▶': '7F3E1C08',
  '▲': '303C3F3C30', '▼': '061E7E1E06', '°': '020502', '²': '191512', '³': '11150A',
  '√': '10207F0101', 'π': '047C047C44', '±': '44445F4444', '≤': '444A51', '≥': '514A44',
  '≈': '24122412', '≠': '14341C1614', '✓': '102010080402',
};
const ALIAS = { '‘': "'", '’': "'", '“': '"', '”': '"', '\u00a0': ' ', '‐': '-', '‑': '-', '\t': ' ', '\u2800': ' ', '█': '#' };

/** char -> { x, w }: its columns in the atlas. */
const GLYPHS = new Map();
const COLUMNS = [];

function addGlyph(ch, hex) {
  let cols = [];
  for (let i = 0; i < hex.length; i += 2) cols.push(parseInt(hex.slice(i, i + 2), 16));
  if (!/[0-9]/.test(ch)) {
    while (cols.length > 1 && cols[0] === 0) cols.shift();
    while (cols.length > 1 && cols[cols.length - 1] === 0) cols.pop();
  }
  GLYPHS.set(ch, { x: COLUMNS.length, w: cols.length });
  COLUMNS.push(...cols, 0, 0); // room for the bold smear between glyphs
}
ASCII.forEach((hex, i) => addGlyph(String.fromCharCode(33 + i), hex));
for (const [ch, hex] of Object.entries(SYMBOLS)) addGlyph(ch, hex);

function glyphKey(ch) {
  if (GLYPHS.has(ch) || ch === ' ') return ch;
  if (ALIAS[ch]) return ALIAS[ch];
  const base = ch.normalize('NFD')[0]; // accented letters keep their base letter
  return GLYPHS.has(base) ? base : null;
}

/** Whole-number text scale, weight and pixel size for a CSS font string. */
const fontCache = new Map();
function parseFont(font) {
  let f = fontCache.get(font);
  if (!f) {
    const px = Number((/(\d+(?:\.\d+)?)px/.exec(font) || [0, 10])[1]);
    const weight = Number((/\b([1-9]00)\b/.exec(font) || [0, 400])[1]);
    f = { px, scale: Math.max(1, Math.round(px / 9)), bold: weight >= 800 ? 1 : 0 };
    fontCache.set(font, f);
  }
  return f;
}

// One tinted copy of the glyph atlas per colour (row 0 regular, row 1 bold), least recently used out.
const MAX_TINTS = 96;
const tints = new Map();
let mask = null;

function buildMask() {
  mask = document.createElement('canvas');
  mask.width = COLUMNS.length;
  mask.height = CELL_H * 2;
  const g = mask.getContext('2d');
  g.fillStyle = '#ffffff';
  COLUMNS.forEach((bits, x) => {
    for (let y = 0; y < CELL_H; y++) {
      if (!((bits >> y) & 1)) continue;
      g.fillRect(x, y, 1, 1);
      g.fillRect(x, CELL_H + y, 2, 1);
    }
  });
}

function tintedAtlas(color) {
  let c = tints.get(color);
  if (c) {
    tints.delete(color);
    tints.set(color, c);
    return c;
  }
  if (!mask) buildMask();
  c = document.createElement('canvas');
  c.width = mask.width;
  c.height = mask.height;
  const g = c.getContext('2d');
  g.drawImage(mask, 0, 0);
  g.globalCompositeOperation = 'source-in';
  g.fillStyle = color;
  g.fillRect(0, 0, c.width, c.height);
  tints.set(color, c);
  if (tints.size > MAX_TINTS) tints.delete(tints.keys().next().value);
  return c;
}

/** Width of `text` in unscaled pixels, without the gap after the last character. */
function measure(ctx, text, f) {
  let w = 0;
  for (const ch of text) {
    const key = glyphKey(ch);
    if (key === ' ') w += SPACE_W + 1;
    else if (key) w += GLYPHS.get(key).w + 1 + f.bold;
    else w += Math.ceil(nativeMeasure.call(ctx, ch).width / f.scale) + 1;
  }
  return Math.max(0, w - 1);
}

let nativeMeasure = null;
let nativeFill = null;

function pixelMeasureText(text) {
  const f = parseFont(this.font);
  const str = String(text);
  // The gap after the last character counts, so text drawn in pieces keeps its letter spacing.
  const width = str ? (measure(this, str, f) + 1) * f.scale : 0;
  return { width, actualBoundingBoxAscent: CAP_H * f.scale, actualBoundingBoxDescent: f.scale };
}

function pixelFillText(text, x, y) {
  const str = String(text);
  if (!str) return;
  const f = parseFont(this.font);
  const s = f.scale;
  const align = this.textAlign;
  const base = this.textBaseline;
  let px = x;
  if (align === 'center') px = x - (measure(this, str, f) * s) / 2;
  else if (align === 'right' || align === 'end') px = x - measure(this, str, f) * s;
  px = Math.round(px);
  let py;
  if (base === 'middle') py = Math.round(y - (CAP_H * s) / 2);
  else if (base === 'top' || base === 'hanging') py = Math.round(y + Math.max(0, Math.floor((f.px - CAP_H * s) / 2)));
  else if (base === 'bottom') py = Math.round(y - CELL_H * s);
  else py = Math.round(y - CAP_H * s);

  const atlas = tintedAtlas(typeof this.fillStyle === 'string' ? this.fillStyle : '#ffffff');
  const smoothing = this.imageSmoothingEnabled;
  this.imageSmoothingEnabled = false;
  for (const ch of str) {
    const key = glyphKey(ch);
    if (key === ' ') {
      px += (SPACE_W + 1) * s;
    } else if (key) {
      const g = GLYPHS.get(key);
      const w = g.w + f.bold;
      this.drawImage(atlas, g.x, f.bold * CELL_H, w, CELL_H, px, py, w * s, CELL_H * s);
      px += (w + 1) * s;
    } else {
      this.save();
      this.textAlign = 'left';
      this.textBaseline = 'alphabetic';
      nativeFill.call(this, ch, px, py + CAP_H * s);
      this.restore();
      px += (Math.ceil(nativeMeasure.call(this, ch).width / s) + 1) * s;
    }
  }
  this.imageSmoothingEnabled = smoothing;
}

/** Make this context draw its text with the pixel font until uninstallPixelText. */
export function installPixelText(ctx) {
  const proto = Object.getPrototypeOf(ctx);
  nativeMeasure = proto.measureText;
  nativeFill = proto.fillText;
  ctx.fillText = pixelFillText;
  ctx.measureText = pixelMeasureText;
}

export function uninstallPixelText(ctx) {
  delete ctx.fillText;
  delete ctx.measureText;
}

/** Characters in `text` the font has no glyph for (used by tools/test-43-mode.mjs). */
export function missingGlyphs(text) {
  return [...new Set(String(text))].filter((ch) => ch !== '\n' && glyphKey(ch) === null);
}
