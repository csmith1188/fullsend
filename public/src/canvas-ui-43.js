// Menus for 4:3 mode: the core screens laid out for a 400x300 canvas with the pixel font
// (pixel-text.js), scaled up with sharp pixels. Input, hit testing, scrolling, name editing and the
// render() dispatch are CanvasMenuUI's; this class replaces the sizes, the primitives and the
// screens. Item ids and grid columns match the default menus, so keyboard and gamepad navigation
// in main.js works for both. A mode missing from MODES is refused by canRender() and drawn by the
// default menus instead (menu-ui-router.js).

import {
  CanvasMenuUI,
  COL,
  GARAGE_RADIAL_SLOTS,
  expandedLapText,
  expandedRaceLists,
  expandedRowLook,
  expandedRowNote,
  shortRacerName,
} from './canvas-ui.js';
import { SCREEN_43_W as W, SCREEN_43_H as H } from './screen-mode.js';
import { GAZETTE_BACK } from './gazette-layout.js';
import { installPixelText } from './pixel-text.js';
import { VEHICLES, RACE_GRID_SIZE, SPEED_TO_MPH, applyBuildToSpec, getDnfShortLabel, getDnfBannerText } from './config.js';
import { fitRow, fitText, fittingVariant } from './text-fit.js';
import {
  MAPS,
  CUPS,
  CUP_CLASS_LIST,
  getCupById,
  getCupClassById,
  getCupEntryFee,
  getCupPayouts,
  getContestEntryFee,
  getContestPrize,
  getTournamentLaps,
} from './track-data.js';
import {
  ALL_SLOTS,
  REQUIRED_SLOTS,
  CHASSIS_CATALOG,
  PARTS_CATALOG,
  QUALITIES,
  computeBuildStats,
  formatEffectsSummary,
  formatDrivetrainLabel,
  getBuildColorIdx,
  getRainforestPrice,
  getRainforestToolPrice,
  getFaceSpaceSellPrice,
  getFaceSpaceChassisSellPrice,
  getRequiredQuestions,
  previewGarageActionQuestions,
} from './parts-data.js';
import {
  partDamageLabel,
  previewRepairQuestionsForPart,
  repairQuestionLabel,
} from './part-condition.js';
import {
  getToolEffectLabel,
  getInstalledPartsForSlot,
  buildOptionSlotCount,
  checkPartInstall,
  GARAGE_BAY_CAPACITY,
  CHASSIS_GARAGE_SPACE,
  PART_GARAGE_SPACE,
  MAX_GARAGE_BAYS,
} from './parts-data.js';
import { DISPLAY_REQUIRED_SLOTS, SHOP_CATEGORIES, listShopItems } from './part-order.js';
import { LIVERY_COLORS } from './garage.js';
import { isTrailerDef } from './cargo.js';
import { INN_GUESTS, INN_GUEST_CELL_43, INN_SEATS_43 } from './inn-guests.js';
import { INN_TV_RECT_43, INN_TV_WEATHERS } from './inn-tv.js';
import { LAPTOP_BANNERS, LAPTOP_IMG, LAPTOP_IMG_43, drawLaptopClock43 } from './laptop-screen.js';
import { formatTime, hasRankings, ordinal } from './hud.js';
import { RACE_INFO_43 } from './hud-43.js';
import { parseQuizMarkdown } from './markdown.js';

// Pixel font sizes: 8 px draws at 1x (7 px caps), 16 px at 2x, 24 px at 3x, 44 px at 5x; 900 is bold.
const F1 = '700 8px "Courier New", monospace';
const F1B = '900 8px "Courier New", monospace';
const F2 = '700 16px "Courier New", monospace';
const F2B = '900 16px "Courier New", monospace';
const F_HERO = '900 44px "Courier New", monospace';

const BTN_H = 20;
const TAB_H = 16;
const WHEEL_SCALE = 0.25; // wheel pixels to 400x300 pixels (the default menus scroll 0.7 of 1280x720)

const GOLD = { bg: '#1c1808', border: COL.gold, color: COL.gold };
const GREEN = { bg: '#0c2616', border: '#38d86b', color: COL.green };
const BLUE = { bg: '#0c1633', border: '#4667a8', color: COL.cyan };
const RED = { bg: '#401014', border: COL.red, color: '#ff9c9c' };
const TEXT_SOFT = '#dce8ff';
const TEXT_DIM = '#a9c1e2'; // lighter than COL.textDim: thin 1x strokes need the contrast

const MODES = new Set([
  'LOADING', 'GATE', 'RACE_LOADING', 'TITLE', 'GARAGE_HUB', 'INN_HUB', 'WORLD_STOP', 'TIMETRIAL_MENU',
  'TOURNAMENT_MENU', 'CONTEST_MENU', 'GARAGE', 'FACEPLACE', 'RAINFOREST', 'PAUSED', 'FINISHED',
  'BUILD_MENU', 'ONLINE_SINGLE_MENU', 'ONLINE_TOURNAMENT_MENU', 'ONLINE_LOBBY', 'DOCK', 'LEDGER',
  'TROPHY_ROOM', 'CALENDAR', 'GAZETTE',
]);

const STATUS_STYLES = {
  VERIFIED_FINISH: { label: 'VERIFIED', bg: '#0c2a1a', border: '#38d67a', color: '#7dffb2' },
  VERIFIED_DNF: { label: 'VERIFIED DNF', bg: '#261b12', border: '#e08b36', color: '#ffbe7a' },
  REJECTED: { label: 'REJECTED', bg: '#310d12', border: '#ff4d5a', color: '#ff8a93' },
  RETRYABLE_ERROR: { label: 'NETWORK ERROR', bg: '#301d0a', border: '#ff9638', color: '#ffc27a' },
};

const MONTHS = ['', 'JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

/** [button, action, held test for TEST mode]. */
const PAD_ROWS = [
  ['B', 'GAS / CONFIRM', (p) => p.a], ['A', 'BRAKE / BACK', (p) => p.b],
  ['Y', 'TURBO BOOST', (p) => p.x], ['X', 'LIGHTS / HORN', (p) => p.y],
  ['L', '4WD TOGGLE', (p) => p.lb], ['R', 'DRIFT', (p) => p.rb],
  ['◀', 'STEER LEFT', (p) => p.dpadLeft], ['▶', 'STEER RIGHT', (p) => p.dpadRight],
  ['▲', 'SHIFT UP', (p) => p.dpadUp], ['▼', 'SHIFT DOWN', (p) => p.dpadDown],
  ['SELECT', 'MAP / STANDINGS', (p) => p.select], ['START', 'PAUSE / RESUME', (p) => p.start],
];
const KEY_ROWS = [
  ['W', 'GAS', ['KeyW']], ['S', 'BRAKE (+W REV)', ['KeyS']],
  ['A / D', 'STEER', ['KeyA', 'KeyD']], ['ARROWS', 'DRIVE / STEER', ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']],
  ['SPACE', 'TURBO BOOST', ['Space']], ['SHIFT', 'DRIFT', ['ShiftLeft', 'ShiftRight']],
  ['E', 'SHIFT UP', ['KeyE', 'BracketRight']], ['Q', 'SHIFT DOWN', ['KeyQ', 'BracketLeft']],
  ['F', '4WD TOGGLE', ['KeyF']], ['H', 'LIGHTS / HORN', ['KeyH']],
  ['TAB', 'MAP / STANDINGS', ['Tab']], ['ESC / P', 'PAUSE / BACK', ['Escape', 'KeyP']],
];
const ONE_HANDED_ROWS = [
  ['L/R + X / B', 'STEER'], ['UP/DN + Y / A', 'GAS / BRAKE'], ['LB / RB', 'DRIFT'],
  ['TAP + HOLD UP / Y', 'BOOST UNTIL RELEASE'], ['AFTER BOOST', 'TAP TO RE-ARM; NEXT HOLD BOOSTS'],
  ['LT + LB', 'DRIVE'], ['LT + RB', 'LIGHT'], ['RT + LB', 'HORN'],
  ['LT / RT + UP / Y', 'SHIFT UP'], ['LT / RT + DOWN / A', 'SHIFT DOWN'],
  null,
  ['MENU: A / B / X / Y', 'DOWN / RIGHT / LEFT / UP'], ['MENU: LB / RB', 'ACCEPT / CONFIRM'],
  ['MENU: LT / RT', 'CANCEL / BACK'], ['BUTTON SWAP', 'APPLIES TO THIS SCHEME'],
];

/** Office picture hotspots in the full-size picture's pixels (1683 wide), as in CanvasMenuUI. */
const OFFICE_IMG_W = 1683;
const OFFICE_SPOTS = {
  trophy: [[118, 159, 344, 222], [111, 221, 371, 655]],
  calendar: [[401, 155, 652, 464]],
  laptop: [[713, 416, 948, 575]],
  ledger: [[949, 460, 1270, 578]],
  garage: [[1376, 159, 1610, 220], [1351, 222, 1612, 643]],
  leave: [[517, 750, 1307, 934]],
};

/** Inn bar hotspots in the full-size picture's pixels (1683 wide), as in CanvasMenuUI. */
const INN_SPOTS = {
  exit: [68, 222, 238, 524],
  leave: [1470, 128, 1680, 580],
};

const money = (n) => `$${Number(n || 0).toLocaleString()}`;
const qualityOf = (id) => QUALITIES[id || 'STANDARD'] || QUALITIES.STANDARD;

function loadImage(src) {
  const img = new Image();
  img.src = src;
  return img;
}
const imageReady = (img) => Boolean(img && img.complete && img.naturalWidth);

/** Shrink an image without shimmer: halve until close, then one smooth step. */
function shrinkImage(src, w, h) {
  let cur = src;
  let cw = src.naturalWidth || src.width;
  let ch = src.naturalHeight || src.height;
  for (;;) {
    const nw = Math.max(w, Math.ceil(cw / 2));
    const nh = Math.max(h, Math.ceil(ch / 2));
    const c = document.createElement('canvas');
    c.width = nw;
    c.height = nh;
    const g = c.getContext('2d');
    g.imageSmoothingEnabled = true;
    g.drawImage(cur, 0, 0, cw, ch, 0, 0, nw, nh);
    if (nw === w && nh === h) return c;
    cur = c;
    cw = nw;
    ch = nh;
  }
}

export class CanvasMenuUI43 extends CanvasMenuUI {
  constructor(canvas, callbacks = {}) {
    super(canvas, callbacks);
    this._innGuestSheet = null;
    this._bigTrophyImgs = {};
    this.swipeMinPx = 16;
    this._partIndex = null;
    this._partSheets = {};
    this._shrunk = new Map();
    this._garagePane = 'STATS';
    this._garageFocus = null;
    this._garageSlot = null;
  }

  loadArt() {
    const base = super.loadArt();
    const waits = [base];
    const load = (src) => this._startImage(src, waits);
    this._bigTrophyImgs = this._classTrophyImgs;
    this._classTrophyImgs = Object.fromEntries(['bronze', 'silver', 'gold'].map((m) => [m, load(`assets/ui43/trophy-${m}.png`)]));
    this._officeHubImg = load('assets/ui43/office-hub.png');
    this._laptopImg = load('assets/ui43/laptop.png');
    this._barBgImg = load('assets/ui43/bar-background.png');
    this._barFgImg = load('assets/ui43/bar-foreground.png');
    this._innTvImgs = Object.fromEntries(INN_TV_WEATHERS.map((id) => [id, load(`assets/ui43/inn-tv-${id}.png`)]));
    this._innGuestSheet = load('assets/ui43/inn-guests.png');
    waits.push(fetch('assets/ui43/parts.json')
      .then((r) => (r.ok ? r.json() : null))
      .then((idx) => {
        if (!idx) return null;
        const sheets = [];
        for (const size of idx.sizes) this._partSheets[size] = this._startImage(`assets/ui43/parts-${size}.png`, sheets);
        this._partIndex = { cols: idx.cols, at: new Map(idx.ids.map((id, i) => [id, i])) };
        return Promise.all(sheets);
      })
      .catch(() => { /* icons are reduced at runtime instead */ }));
    return Promise.all(waits);
  }

  /** False for a menu mode without a layout here (a new screen): the default menus draw it. */
  canRender(vm) {
    return MODES.has(vm.mode) || Boolean(vm.devConsoleOnly || vm.raceStatus || vm.dialogue);
  }

  // --- Size and input ------------------------------------------------------
  resize() {
    this.dpr = 1;
    if (this.canvas.width !== W) this.canvas.width = W;
    if (this.canvas.height !== H) this.canvas.height = H;
    installPixelText(this.ctx);
    return false;
  }

  _clientToLogical(clientX, clientY) {
    const rect = this.canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return { x: -1, y: -1 };
    return { x: ((clientX - rect.left) / rect.width) * W, y: ((clientY - rect.top) / rect.height) * H };
  }

  _bindEvents() {
    // Registered before the default wheel handler, so scrolling here covers 400x300 distances.
    this.canvas.addEventListener('wheel', (e) => {
      const pt = this._clientToLogical(e.clientX, e.clientY);
      const zone = this.scrollZones.findLast((z) => pt.x >= z.x && pt.x <= z.x + z.w && pt.y >= z.y && pt.y <= z.y + z.h);
      if (!zone) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      const cur = this.scrollOffsets[zone.key] || 0;
      this.scrollOffsets[zone.key] = Math.round(Math.max(0, Math.min(zone.maxScroll, cur + e.deltaY * WHEEL_SCALE)));
    }, { passive: false });
    super._bindEvents();
  }

  /** main.js calls this every frame; a long quiz only follows the focus when it moves, so it can be read. */
  ensureItemVisible(id) {
    if (String(id).startsWith('quiz-choice-')) {
      const moved = this._quizFocus !== null && this._quizFocus !== id;
      this._quizFocus = id;
      if (!moved) return;
    }
    super.ensureItemVisible(id);
  }

  _buildBackdropCanvas() {
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    const g = c.getContext('2d');
    for (let x = 0; x < W; x += 10) {
      g.fillStyle = (x / 10) & 1 ? '#0c1532' : '#101b3d';
      g.fillRect(x, 0, 10, H);
    }
    return c;
  }

  // --- Primitives (1 px lines) ---------------------------------------------
  _box(ctx, x, y, w, h, fill, border, line = 1) {
    ctx.fillStyle = border;
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = fill;
    ctx.fillRect(x + line, y + line, w - line * 2, h - line * 2);
  }

  _drawFrame(ctx, x, y, w, h, fill = COL.frameBg, border = COL.frameBorder) {
    ctx.fillStyle = COL.black;
    ctx.fillRect(x - 1, y - 1, w + 3, h + 3);
    this._box(ctx, x, y, w, h, COL.frameInner, border);
    ctx.fillStyle = fill;
    ctx.fillRect(x + 2, y + 2, w - 4, h - 4);
  }

  _drawSubPanel(ctx, x, y, w, h, fill = COL.panelBg, border = COL.frameInner) {
    this._box(ctx, x, y, w, h, fill, border);
  }

  _text(ctx, str, x, y, color = TEXT_SOFT, { font = F1, align = 'left', maxW = 0, base = 'top' } = {}) {
    ctx.font = font;
    ctx.fillStyle = color;
    ctx.textAlign = align;
    ctx.textBaseline = base;
    ctx.fillText(maxW ? this._fitText(ctx, str, maxW) : String(str), x, y);
  }

  _wrapped(ctx, str, x, y, maxW, lineH, maxLines, color = TEXT_SOFT, font = F1) {
    ctx.font = font;
    ctx.fillStyle = color;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    return this._drawWrappedText(ctx, str, x, y, maxW, lineH, maxLines);
  }

  _drawPill(ctx, x, y, w, h, text, { bg = GOLD.bg, border = GOLD.border, color = GOLD.color, font = F1 } = {}) {
    this._box(ctx, x, y, w, h, bg, border);
    this._text(ctx, String(text || ''), x + w / 2, y + h / 2, color, { font, align: 'center', base: 'middle', maxW: w - 6 });
  }

  /** Pill as wide as its text; returns its width. `right` measures from the right edge x. */
  _tag(ctx, x, y, h, text, style, { font = F1, right = false, maxW = Infinity } = {}) {
    const w = this._measurePillWidth(ctx, text, font, { padX: 10, maxW });
    this._drawPill(ctx, right ? x - w : x, y, w, h, text, { ...style, font });
    return w;
  }

  _drawNoticeToast(ctx, msg, x, y, w, h = 14) {
    if (!msg) return;
    this._box(ctx, x, y, w, h, '#2d240c', COL.gold);
    this._text(ctx, msg, x + 5, y + h / 2, COL.gold, { base: 'middle', maxW: w - 10 });
  }

  _drawScrollbar(ctx, x, y, h, scrollTop, contentH, viewH) {
    if (contentH <= viewH) return;
    this._box(ctx, x, y, 5, h, '#091124', '#2d4c94');
    const thumbH = Math.max(12, Math.round((viewH / contentH) * h));
    ctx.fillStyle = COL.cyan;
    ctx.fillRect(x + 1, y + Math.round((scrollTop / Math.max(1, contentH - viewH)) * (h - thumbH)), 3, thumbH);
  }

  _drawButton(ctx, opts) {
    const {
      id, x, y, w, h = BTN_H, label = '', variant = 'secondary', font = F1, disabled = false, focusId = null,
      clip = null, scrollKey = null, scrollBounds = null, onClick = null, align = 'center', swatchColor = null,
      richLines = null, lineH = 10, sub = '', subColor = TEXT_DIM,
    } = opts;
    const lit = !disabled && (this._isFocused(id, focusId) || this._isHovered(id));
    const palette = {
      gold: ['#f5b822', '#fff2a6', '#ffe066', '#b06e08', '#1c1000'],
      danger: ['#781d22', '#ff8080', '#a83238', '#470f13', '#ffffff'],
      active: ['#2c4a92', COL.gold, '#4f74c4', '#122042', '#ffffff'],
    };
    const [bg, border, hi, lo, text] = lit
      ? ['#d93232', COL.gold, '#ff7575', '#8c1616', '#ffffff']
      : palette[variant] || ['#23386b', '#9bb8eb', '#3f5ea3', '#122042', '#ffffff'];
    const edge = disabled && this._isFocused(id, focusId) ? COL.gold : border;

    ctx.save();
    if (disabled) ctx.globalAlpha = 0.5;
    this._box(ctx, x, y, w, h, bg, edge);
    ctx.fillStyle = hi;
    ctx.fillRect(x + 1, y + 1, w - 2, 1);
    ctx.fillStyle = lo;
    ctx.fillRect(x + 1, y + h - 2, w - 2, 1);

    if (richLines && richLines.length) {
      const textH = richLines.length * lineH;
      this._drawMdLines(ctx, richLines, x + 6, y + Math.round((h - textH) / 2) + 1, w - 12, lineH, richLines.length, font, { baseColor: text });
    } else {
      let left = x + 5;
      if (swatchColor) {
        this._box(ctx, x + 4, y + Math.round((h - 6) / 2), 6, 6, swatchColor, '#ffffff');
        left = x + 13;
      }
      const cy = y + h / 2 - (sub ? 5 : 0);
      const maxW = x + w - 4 - left;
      if (align === 'left') this._text(ctx, label, left, cy, text, { font, base: 'middle', maxW });
      else this._text(ctx, label, swatchColor ? (left + x + w - 4) / 2 : x + w / 2, cy, text, { font, align: 'center', base: 'middle', maxW });
      if (sub) this._text(ctx, sub, x + w / 2, cy + 10, lit ? '#ffe8a3' : subColor, { align: 'center', base: 'middle', maxW: w - 8 });
    }
    ctx.restore();
    if (id && onClick) this._registerHit({ id, x, y, w, h, disabled, clip, scrollKey, scrollBounds, onClick });
  }

  _drawCheckbox(ctx, opts) {
    const { x, y, w, h = BTN_H, checked, label } = opts;
    this._drawButton(ctx, { ...opts, label: '' });
    const by = y + Math.round((h - 11) / 2);
    this._box(ctx, x + 6, by, 11, 11, checked ? COL.gold : '#0c1633', '#ffffff');
    if (checked) this._text(ctx, '✓', x + 9, by + 2, '#1c1000', { font: F1B });
    this._text(ctx, label, x + 24, y + h / 2, '#ffffff', { base: 'middle', maxW: w - 30 });
  }

  /** Selectable card body; returns whether it is lit. */
  _card(ctx, { id, x, y, w, h, active, bg, border, focusId, onClick }) {
    const lit = this._isFocused(id, focusId) || this._isHovered(id);
    this._box(ctx, x, y, w, h, lit ? '#c92a2a' : bg, lit ? COL.gold : border, active || lit ? 2 : 1);
    this._registerHit({ id, x, y, w, h, onClick });
    return lit;
  }

  _shade(ctx, alpha = 0.85) {
    ctx.fillStyle = `rgba(4, 7, 14, ${alpha})`;
    ctx.fillRect(0, 0, W, H);
  }

  /** Centred frame; returns its top-left corner. */
  _centerFrame(ctx, w, h) {
    const x = Math.round((W - w) / 2);
    const y = Math.round((H - h) / 2);
    this._drawFrame(ctx, x, y, w, h);
    return { x, y };
  }

  /** Buttons side by side, centred on the screen. */
  _buttonRow(ctx, y, buttons, focusId, { w = 90, gap = 8, h = BTN_H, maxW = W - 24 } = {}) {
    const n = Math.max(1, buttons.length);
    const bw = Math.min(w, Math.floor((maxW - gap * (n - 1)) / n));
    const x0 = Math.round((W - (bw * buttons.length + gap * (buttons.length - 1))) / 2);
    buttons.forEach((b, i) => this._drawButton(ctx, { ...b, x: x0 + i * (bw + gap), y, w: bw, h, focusId }));
  }

  /** Screen frame with BACK, a title and pills from the right edge; returns the free span between. */
  _screen(ctx, vm, focusId, { backId, onBack, backLabel = 'BACK', title, titleStyle = GOLD, right = [] }) {
    this._drawFrame(ctx, 1, 1, W - 2, H - 2);
    const y = 6;
    const backW = backLabel.length > 4 ? 60 : 38;
    this._drawButton(ctx, { id: backId, x: 6, y, w: backW, h: TAB_H, label: backLabel, variant: 'danger', focusId, onClick: onBack });
    let left = 6 + backW + 4;
    if (title) left += this._tag(ctx, left, y, TAB_H, title, titleStyle, { font: F1B }) + 4;
    let edge = W - 6;
    for (const p of right) if (p) edge -= this._tag(ctx, edge, y, TAB_H, p.text, p.style, { right: true }) + 4;
    return { left, right: edge };
  }

  _icon(partId, size, assets) {
    const idx = this._partIndex;
    const sheet = this._partSheets[size];
    if (idx && idx.at.has(partId) && imageReady(sheet)) {
      const i = idx.at.get(partId);
      return { img: sheet, sx: (i % idx.cols) * size, sy: Math.floor(i / idx.cols) * size };
    }
    const img = assets && assets.partIcons ? assets.partIcons.get(partId) : null;
    if (!img || !(img.naturalWidth || img.width)) return null;
    const key = `${partId}:${size}`;
    if (!this._shrunk.has(key)) this._shrunk.set(key, shrinkImage(img, size, size));
    return { img: this._shrunk.get(key), sx: 0, sy: 0 };
  }

  /** Part icon in a 1 px box; `size` is the icon size (24 or 14), the box is 2 px larger. */
  _drawPartIconBox(ctx, x, y, size, partId, borderColor, assets, emptyLabel = '') {
    this._box(ctx, x, y, size + 2, size + 2, '#0b1426', borderColor || COL.cardBorder);
    const icon = partId ? this._icon(partId, size, assets) : null;
    if (icon) ctx.drawImage(icon.img, icon.sx, icon.sy, size, size, x + 1, y + 1, size, size);
    else if (emptyLabel) this._text(ctx, emptyLabel, x + 1 + size / 2, y + 1 + size / 2, borderColor === COL.red ? COL.red : TEXT_DIM, { align: 'center', base: 'middle' });
  }

  _mapThumb(ctx, mapDef, x, y, size, border) {
    this._box(ctx, x, y, size, size, '#060d20', border);
    const full = this._getMapThumbnail(mapDef);
    if (!full) return; // still loading
    const inner = size - 2;
    const key = `map:${mapDef.id}:${inner}`;
    if (!this._shrunk.has(key)) this._shrunk.set(key, shrinkImage(full, inner, inner));
    ctx.drawImage(this._shrunk.get(key), x + 1, y + 1);
  }

  /** Whole-number star rating: 5 pixel stars, halves dimmed. */
  _rating(ctx, x, y, value, color) {
    for (let i = 1; i <= 5; i++) {
      this._text(ctx, '★', x + (i - 1) * 7, y, value >= i ? color : '#33456b');
      if (value < i && value >= i - 0.5) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(x + (i - 1) * 7, y, 3, 8);
        ctx.clip();
        this._text(ctx, '★', x + (i - 1) * 7, y, color);
        ctx.restore();
      }
    }
  }

  _bar(ctx, x, y, w, h, share, color) {
    this._box(ctx, x, y, w, h, '#14223b', '#355485');
    ctx.fillStyle = color;
    ctx.fillRect(x + 1, y + 1, Math.round((w - 2) * Math.max(0, Math.min(1, share))), h - 2);
  }

  /** Clip to a scroll area and draw its content; `draw(top)` returns the content height. */
  _scrollArea(ctx, key, clip, draw) {
    const top = clip.y - Math.round(this.scrollOffsets[key] || 0);
    ctx.save();
    ctx.beginPath();
    ctx.rect(clip.x, clip.y, clip.w, clip.h);
    ctx.clip();
    const contentH = draw(top);
    ctx.restore();
    const maxScroll = Math.max(0, contentH - clip.h);
    if ((this.scrollOffsets[key] || 0) > maxScroll) this.scrollOffsets[key] = maxScroll;
    this.scrollZones.push({ key, ...clip, maxScroll });
    this._drawScrollbar(ctx, clip.x + clip.w - 5, clip.y, clip.h, this.scrollOffsets[key] || 0, contentH, clip.h);
  }

  // --- Boot, sign-in, loading ----------------------------------------------
  _title(ctx, y) {
    ctx.font = F_HERO;
    const full = ctx.measureText('FULL').width;
    const gap = 18;
    const x = Math.round((W - full - gap - ctx.measureText('SEND').width) / 2);
    for (const [word, wx, shadow, color] of [['FULL', x, '#264fa8', '#ffffff'], ['SEND', x + full + gap, '#b83814', COL.gold]]) {
      this._text(ctx, word, wx + 4, y + 4, COL.black, { font: F_HERO });
      this._text(ctx, word, wx + 2, y + 2, shadow, { font: F_HERO });
      this._text(ctx, word, wx, y, color, { font: F_HERO });
    }
    ['#e83838', '#ff9824', '#ffd836', '#44c8ff'].forEach((c, i) => {
      ctx.fillStyle = c;
      ctx.fillRect(80 + i * 60, y + 48, 60, 5);
    });
  }

  _progress(ctx, y, share) {
    this._box(ctx, 80, y, 240, 14, '#091129', '#fff2a6');
    ctx.fillStyle = COL.gold;
    ctx.fillRect(82, y + 2, Math.round(236 * Math.max(0, Math.min(1, share))), 10);
  }

  _renderBoot(ctx, vm, focusId) {
    const boot = vm.boot || { phase: 'manifest', loaded: 0, total: 1, label: 'CHECKING CACHE', error: '' };
    const ready = boot.phase === 'ready';
    const failed = boot.phase === 'error';
    const share = (Number(boot.loaded) || 0) / Math.max(1, Number(boot.total) || 1);
    this._centerFrame(ctx, 360, 220);
    this._title(ctx, 66);
    this._text(ctx, 'MODE 7 RALLYCROSS', W / 2, 130, COL.cyan, { align: 'center' });
    // No bar at the gate: loading only starts once the player is confirmed.
    if (!ready) this._progress(ctx, 154, share);
    if (failed) {
      ctx.font = F1;
      const lines = this._wrapLines(ctx, String(boot.error || boot.label || 'LOAD FAILED').toUpperCase(), 320).slice(0, 3);
      lines.forEach((l, i) => this._text(ctx, l, W / 2, 180 + i * 11, COL.red, { align: 'center' }));
      this._buttonRow(ctx, 224, [{ id: 'boot-retry-btn', label: 'RETRY', variant: 'gold', onClick: vm.actions.retryBoot }], focusId);
    } else if (ready) {
      this._text(ctx, 'PRESS START / ENTER', W / 2, 188, this.cursorBlink >= 0.5 ? COL.gold : '#ffffff', { font: F2, align: 'center' });
      if (!vm.gateAuthOpen) {
        this._registerHit({ id: 'boot-press-start', x: 0, y: 0, w: W, h: H, hoverSound: false, cursor: 'pointer', onClick: vm.actions.openGateAuth });
      }
    } else {
      this._text(ctx, String(boot.label || '').toUpperCase(), W / 2, 180, '#ffffff', { align: 'center', maxW: 330 });
      if (boot.phase === 'loaded') {
        this._buttonRow(ctx, 224, [{ id: 'boot-start-btn', label: 'START', variant: 'gold', onClick: vm.actions.startLoadedGame }], focusId);
      } else {
        this._text(ctx, `${Math.round(share * 100)}%`, W / 2, 194, TEXT_DIM, { align: 'center' });
      }
    }
  }

  _renderRaceLoading(ctx, vm) {
    const loading = vm.raceLoading || { progress: 0, label: 'PREPARING RACE' };
    const share = Math.max(0, Math.min(1, Number(loading.progress) || 0));
    this._centerFrame(ctx, 360, 200);
    this._title(ctx, 72);
    this._text(ctx, 'PREPARING YOUR RACE', W / 2, 142, COL.cyan, { font: F2, align: 'center' });
    this._progress(ctx, 176, share);
    this._text(ctx, String(loading.label || 'PREPARING RACE').toUpperCase(), W / 2, 200, '#ffffff', { align: 'center', maxW: 330 });
    this._text(ctx, `${Math.round(share * 100)}%`, W / 2, 214, TEXT_DIM, { align: 'center' });
  }

  _renderGateAuthModal(ctx, vm, focusId) {
    this._shade(ctx);
    const loggedIn = Boolean(vm.user && vm.user.isLoggedIn);
    const name = String((vm.user && vm.user.username) || 'PLAYER').toUpperCase();
    const { x, y } = this._centerFrame(ctx, 300, loggedIn ? 212 : 186);
    this._tag(ctx, x + 8, y + 8, 14, 'SIGN IN', GOLD);
    this._text(ctx, 'CHOOSE HOW TO PLAY', W / 2, y + 30, '#ffffff', { font: F2, align: 'center' });
    this._drawSubPanel(ctx, x + 8, y + 52, 284, 32, '#0c1633', '#2d4c94');
    this._wrapped(ctx, loggedIn
      ? `Continue with the ${name} career, or drop the session and play a guest time trial.`
      : 'Log in with Formbar to save your career, or play a guest time trial.', x + 14, y + 57, 272, 11, 2);
    const note = vm.gateAuthError || vm.gateAuthStatus;
    if (note) this._text(ctx, note, W / 2, y + 89, vm.gateAuthError ? '#ff8080' : COL.gold, { align: 'center', maxW: 280 });
    const btn = { x: x + 8, w: 284, h: 22, focusId };
    this._drawButton(ctx, { ...btn, id: 'gate-auth-0', y: y + 102, label: loggedIn ? `CONTINUE AS ${name}` : 'LOG IN WITH FORMBAR', variant: 'gold', onClick: () => vm.actions.chooseGateAuth(0) });
    this._drawButton(ctx, { ...btn, id: 'gate-auth-1', y: y + 128, label: 'PLAY AS GUEST', onClick: () => vm.actions.chooseGateAuth(1) });
    if (loggedIn) this._drawButton(ctx, { ...btn, id: 'gate-auth-2', y: y + 154, label: 'LOG OUT OF FORMBAR', onClick: () => vm.actions.chooseGateAuth(2) });
    this._buttonRow(ctx, y + (loggedIn ? 184 : 158), [{ id: 'gate-auth-back-btn', label: 'BACK', variant: 'danger', onClick: vm.actions.closeGateAuth }], focusId);
  }

  // --- Office, hub rooms, town stops ---------------------------------------
  _clockStyle(vm) {
    return vm.career && vm.career.softLocked ? { bg: '#2a1010', border: COL.red, color: '#ff8080' } : BLUE;
  }

  _renderOfficeHub(ctx, vm, focusId) {
    const picY = 23;
    const scale = W / OFFICE_IMG_W;
    ctx.fillStyle = COL.frameBg;
    ctx.fillRect(0, 0, W, H);
    const ready = imageReady(this._officeHubImg);
    if (ready) {
      ctx.drawImage(this._officeHubImg, 0, picY);
      this._drawOfficeHubClock(ctx, vm, 0, picY, scale);
    }
    ctx.fillStyle = COL.frameBorder;
    ctx.fillRect(0, picY - 1, W, 1);
    ctx.fillRect(0, picY + 222, W, 1);

    let litSpot = null;
    for (const spot of vm.hubActions || []) {
      const id = `hub-spot-${spot.key}`;
      const rects = (OFFICE_SPOTS[spot.key] || []).map(([x0, y0, x1, y1]) => ({
        x: Math.round(x0 * scale),
        y: Math.round(picY + y0 * scale),
        w: Math.round((x1 - x0) * scale),
        h: Math.min(picY + 222, Math.round(picY + y1 * scale)) - Math.round(picY + y0 * scale),
      }));
      for (const r of rects) {
        if (!ready) this._drawSubPanel(ctx, r.x, r.y, r.w, r.h, '#0c1633', '#2d4c94');
        this._registerHit({ id, ...r, onClick: spot.onClick });
      }
      if (!litSpot && (this._isFocused(id, focusId) || this._isHovered(id))) litSpot = { spot, rects };
    }
    if (litSpot) {
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#ff2020';
      for (const r of litSpot.rects) ctx.strokeRect(r.x + 1, r.y + 1, r.w - 2, r.h - 2);
      this._text(ctx, litSpot.spot.label, W / 2, 273, litSpot.spot.variant === 'danger' ? '#ff9c9c' : COL.gold, { font: F2B, align: 'center', base: 'middle', maxW: W - 20 });
    } else {
      this._text(ctx, 'PICK SOMETHING IN THE OFFICE', W / 2, 273, TEXT_DIM, { align: 'center', base: 'middle' });
    }

    let x = 4;
    if (vm.user && vm.user.isTeacher) {
      this._drawButton(ctx, { id: 'hub-teacher', x, y: 3, w: 50, h: TAB_H, label: 'TEACHER', variant: 'gold', focusId, onClick: vm.actions.openTeacherPanel });
      x += 53;
    }
    this._tag(ctx, x, 3, TAB_H, 'CEDAR VALLEY GARAGE', GOLD);
    this._drawButton(ctx, { id: 'hub-settings', x: W - 60, y: 3, w: 56, h: TAB_H, label: 'SETTINGS', focusId, onClick: vm.actions.openSettings });
    if (vm.careerClock) this._tag(ctx, W - 63, 3, TAB_H, vm.careerClock, this._clockStyle(vm), { right: true });
  }

  _renderInnHub(ctx, vm, focusId) {
    const picY = 23;
    const scale = W / OFFICE_IMG_W;
    ctx.fillStyle = COL.frameBg;
    ctx.fillRect(0, 0, W, H);
    const bgReady = imageReady(this._barBgImg);
    const toRect = (x0, y0, x1, y1) => {
      const x = Math.round(x0 * scale);
      const y = Math.round(picY + y0 * scale);
      return { x, y, w: Math.round(x1 * scale) - x, h: Math.round(picY + y1 * scale) - y };
    };
    const spots = (vm.innActions || []).map((spot) => {
      const r = toRect(...INN_SPOTS[spot.key]);
      const id = `inn-spot-${spot.key}`;
      this._registerHit({ id, ...r, onClick: spot.onClick });
      return { id, spot, r };
    });
    spots.push(...this._innGuestSpots(vm, toRect));
    const lit = this._litInnSpot(spots, focusId);
    const drawLitBox = () => {
      if (!lit || (lit.guest && bgReady)) return; // guests get an outline around their shape
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#ff2020';
      ctx.strokeRect(lit.r.x + 1, lit.r.y + 1, lit.r.w - 2, lit.r.h - 2);
    };
    if (bgReady) {
      ctx.drawImage(this._barBgImg, 0, picY);
      const tv = this._innTvImgs[vm.innTvWeather];
      if (imageReady(tv)) ctx.drawImage(tv, INN_TV_RECT_43.x, picY + INN_TV_RECT_43.y);
      this._drawInnClock(ctx, vm, 0, picY, scale);
      drawLitBox(); // on the wall, behind the guests
      if (imageReady(this._innGuestSheet)) {
        const { w: cw, h: ch } = INN_GUEST_CELL_43;
        for (const { id, seat } of vm.innGuests || []) {
          const { x, y, w, h } = INN_SEATS_43[seat];
          const args = [this._innGuestSheet, INN_GUESTS.indexOf(id) * cw, seat * ch, w, h, x, picY + y, w, h];
          if (lit && lit.guest && lit.guest.id === id) this._drawShapeOutline(ctx, 1, ...args);
          ctx.drawImage(...args);
        }
      }
      if (imageReady(this._barFgImg)) ctx.drawImage(this._barFgImg, 0, picY);
    } else {
      for (const { r } of spots) this._drawSubPanel(ctx, r.x, r.y, r.w, r.h, '#0c1633', '#2d4c94');
      drawLitBox();
    }
    ctx.fillStyle = COL.frameBorder;
    ctx.fillRect(0, picY - 1, W, 1);
    ctx.fillRect(0, picY + 222, W, 1);

    if (lit) {
      // Label above the door or guest, as in the 16:9 menus.
      const { spot, r } = lit;
      const w = this._measurePillWidth(ctx, spot.label, F1, { padX: 10 });
      const px = Math.max(2, Math.min(W - w - 2, Math.round(r.x + (r.w - w) / 2)));
      this._tag(ctx, px, r.y - TAB_H - 1, TAB_H, spot.label, spot.variant === 'danger' ? { bg: '#781d22', border: '#ff8080', color: '#ffffff' } : GOLD);
    }
    this._text(ctx, (vm.innGuests || []).length ? 'PICK A DOOR OR TALK TO A GUEST' : 'PICK A DOOR IN THE INN', W / 2, 273, TEXT_DIM, { align: 'center', base: 'middle' });

    let x = 4;
    if (vm.user && vm.user.isTeacher) {
      this._drawButton(ctx, { id: 'inn-teacher', x, y: 3, w: 50, h: TAB_H, label: 'TEACHER', variant: 'gold', focusId, onClick: vm.actions.openTeacherPanel });
      x += 53;
    }
    this._tag(ctx, x, 3, TAB_H, 'THE INN', GOLD);
    this._drawButton(ctx, { id: 'inn-settings', x: W - 60, y: 3, w: 56, h: TAB_H, label: 'SETTINGS', focusId, onClick: vm.actions.openSettings });
    if (vm.careerClock) this._tag(ctx, W - 63, 3, TAB_H, vm.careerClock, this._clockStyle(vm), { right: true });
  }

  _renderLaptop(ctx, vm, focusId) {
    const picY = 23;
    const { w: picW, h: picH } = LAPTOP_IMG_43;
    const scale = picW / LAPTOP_IMG.w;
    ctx.fillStyle = COL.frameBg;
    ctx.fillRect(0, 0, W, H);
    const ready = imageReady(this._laptopImg);
    if (ready) {
      ctx.drawImage(this._laptopImg, 0, picY);
      drawLaptopClock43(ctx, vm.careerTime || '', 0, picY);
    }
    ctx.fillStyle = COL.frameBorder;
    ctx.fillRect(0, picY - 1, W, 1);
    ctx.fillRect(0, picY + picH, W, 1);

    const items = (vm.hubActions || []).map((btn, i) => ({ id: `hub-btn-${i}`, label: btn.label, rect: LAPTOP_BANNERS[i], onClick: btn.onClick }));
    let lit = null;
    for (const { id, label, rect: [x0, y0, x1, y1], onClick } of items) {
      const x = Math.round(x0 * scale);
      const y = Math.round(picY + y0 * scale);
      const w = Math.round(x1 * scale) - x;
      const h = Math.round(picY + y1 * scale) - y;
      if (!ready) this._drawSubPanel(ctx, x, y, w, h, '#0c1633', '#2d4c94');
      if (this._isFocused(id, focusId) || this._isHovered(id)) {
        lit = label;
        ctx.lineWidth = 2;
        ctx.strokeStyle = '#ff2020';
        ctx.strokeRect(x + 1, y + 1, w - 2, h - 2);
      }
      this._registerHit({ id, x, y, w, h, onClick });
    }
    const midY = Math.round((picY + picH + H) / 2);
    if (lit) this._text(ctx, lit, W / 2, midY, COL.gold, { font: F2B, align: 'center', base: 'middle', maxW: W - 20 });
    else this._text(ctx, 'PICK A SITE', W / 2, midY, TEXT_DIM, { align: 'center', base: 'middle' });

    this._drawButton(ctx, { id: 'hub-back', x: 4, y: 3, w: 40, h: TAB_H, label: 'BACK', variant: 'danger', focusId, onClick: vm.actions.hubBack });
    this._tag(ctx, 47, 3, TAB_H, 'LAPTOP', GOLD);
    this._drawButton(ctx, { id: 'hub-settings', x: W - 60, y: 3, w: 56, h: TAB_H, label: 'SETTINGS', focusId, onClick: vm.actions.openSettings });
    if (vm.careerClock) this._tag(ctx, W - 63, 3, TAB_H, vm.careerClock, this._clockStyle(vm), { right: true });
  }

  _renderWorldStop(ctx, vm, focusId) {
    const stop = vm.worldStop || { name: 'STOP', buttons: [] };
    const buttons = stop.buttons || [];
    ctx.font = F2;
    const title = this._wrapLines(ctx, stop.name || 'STOP', 330).slice(0, 2);
    const h = 24 + title.length * 18 + buttons.length * 28;
    const { x, y } = this._centerFrame(ctx, 350, h);
    title.forEach((l, i) => this._text(ctx, l, W / 2, y + 10 + i * 18, COL.gold, { font: F2, align: 'center' }));
    buttons.forEach((btn, i) => this._drawButton(ctx, {
      id: `stop-btn-${i}`, x: x + 10, y: y + 16 + title.length * 18 + i * 28, w: 330, h: 23,
      label: btn.label, variant: btn.variant, focusId, disabled: Boolean(btn.disabled), onClick: btn.disabled ? null : btn.onClick,
    }));
  }

  // --- Race menus ----------------------------------------------------------
  _legalStrip(ctx, vm, y, warnMsg, { builds: only = null, label = 'LEGAL RIGS' } = {}) {
    if (warnMsg) {
      this._drawSubPanel(ctx, 6, y, W - 12, 27, RED.bg, RED.border);
      this._wrapped(ctx, warnMsg, 12, y + 4, W - 24, 10, 2, '#ffb3b3');
      return;
    }
    const builds = only || (Array.isArray(vm.legalRaceBuilds) ? vm.legalRaceBuilds : []);
    this._drawSubPanel(ctx, 6, y, W - 12, 27, '#091129', '#2d4c94');
    this._text(ctx, label, 11, y + 5, COL.cyan);
    this._text(ctx, `${builds.length} READY`, 11, y + 15, TEXT_DIM);
    const shown = builds.slice(0, builds.length > 3 ? 3 : builds.length);
    shown.forEach((entry, i) => {
      const x = 72 + i * 94;
      this._drawSubPanel(ctx, x, y + 3, 91, 21, '#0e1b3d', '#3b5fa3');
      const colorIdx = entry.colorIdx != null ? entry.colorIdx : getBuildColorIdx(entry.build);
      if (vm.garage) vm.garage.drawChassisPreview(ctx, x + 1, y + 4, 25, 19, (entry.stats && entry.stats.body) || 'suv', colorIdx, 0);
      this._text(ctx, (entry.build && entry.build.name) || 'CUSTOM RIG', x + 28, y + 5, '#ffffff', { maxW: 60 });
      this._text(ctx, `${entry.mph || 0} MPH`, x + 28, y + 15, COL.gold);
    });
    if (builds.length > 3) this._text(ctx, `+${builds.length - 3}`, 372, y + 10, COL.cyan, { align: 'center' });
  }

  _raceWarning(vm, fee) {
    const legal = (vm.legalRaceBuildCount || (vm.legalRaceBuilds ? vm.legalRaceBuilds.length : 0)) > 0;
    if (!legal) return { ok: false, text: 'No race-ready vehicles in your Garage. Repair broken parts or install missing required parts!' };
    if (vm.money < fee) return { ok: false, text: `Insufficient cash for the ${money(fee)} entry fee (you have ${money(vm.money)}). Try Job in the Build menu!` };
    return { ok: true, text: '' };
  }

  _cupColors(cup, active) {
    if (!active) return { bg: '#0c1633', border: '#5f86c9' };
    return { bg: cup.symbol === 'CIRCLE' ? '#134726' : cup.symbol === 'DIAMOND' ? '#4a1224' : '#153b7a', border: cup.color };
  }

  _renderTimeTrial(ctx, vm, focusId) {
    const guest = !(vm.user && vm.user.isLoggedIn);
    this._screen(ctx, vm, focusId, {
      backId: 'tt-back-btn', onBack: vm.actions.leaveTimeTrialMenu || vm.actions.openMainMenu, title: 'TIME TRIAL',
      right: [guest ? { text: 'GUEST MODE', style: GOLD } : { text: money(vm.money), style: GREEN }],
    });
    const cup = getCupById(vm.selectedTTCupId);
    const maps = vm.ttCupMaps || MAPS;
    const leftW = 144;
    if (vm.ttCupLocked) {
      this._drawPill(ctx, 6, 26, leftW, TAB_H, cup.name || cup.shortName || 'CUP', { bg: '#0c1633', border: cup.color, color: cup.color });
    } else {
      CUPS.forEach((c, i) => {
        const x = 6 + i * 49;
        const active = c.id === cup.id;
        const lit = this._card(ctx, { id: `tt-cup-${i}`, x, y: 26, w: 46, h: TAB_H, active, ...this._cupColors(c, active), focusId, onClick: () => vm.actions.selectTTCup(c.id) });
        this._drawCupSymbol(ctx, x + 7, 34, 8, c);
        this._text(ctx, String(c.shortName || '').split(' ')[0], x + 13, 30, active || lit ? '#ffffff' : '#c8dcff', { maxW: 32 });
      });
    }
    maps.forEach((m, i) => {
      const y = 46 + i * 31;
      const active = i === vm.selectedTTMapIdx;
      this._card(ctx, { id: `tt-map-${i}`, x: 6, y, w: leftW, h: 28, active, bg: active ? '#1d70d8' : '#0c1633', border: active ? COL.gold : '#5f86c9', focusId, onClick: () => vm.actions.selectTTMap(i) });
      this._text(ctx, `${i + 1}. ${m.name}`, 12, y + 6, '#ffffff', { font: F1B, maxW: leftW - 10 });
      this._text(ctx, m.badge, 12, y + 17, active ? COL.gold : cup.color, { maxW: leftW - 10 });
    });

    const x = 154;
    const w = W - 6 - x;
    const map = maps[vm.selectedTTMapIdx] || maps[0];
    this._drawSubPanel(ctx, x, 26, w, 102, '#0c1633', cup.color);
    this._mapThumb(ctx, map, x + 4, 30, 94, cup.color);
    const ix = x + 104;
    const iw = w - 108;
    this._drawCupSymbol(ctx, ix + 4, 35, 8, cup);
    this._text(ctx, `${cup.shortName} • ${map.laps || 3} LAPS`, ix + 11, 32, cup.color, { maxW: iw - 11 });
    const nameH = this._wrapped(ctx, map.name, ix, 45, iw, 17, 2, '#ffffff', F2);
    this._text(ctx, map.badge, ix, 48 + nameH, COL.gold, { maxW: iw });
    this._wrapped(ctx, map.subtitle || '', ix, 60 + nameH, iw, 10, nameH > 20 ? 3 : 5);

    this._text(ctx, 'TOP TIMES', x + 2, 133, COL.gold);
    this._drawSubPanel(ctx, x, 143, w, 88, '#091129', '#2d4c94');
    (vm.ttBoard || []).slice(0, 5).forEach((entry, i) => this._boardRow(ctx, vm, entry, i, x + 2, 145 + i * 17, w - 4));

    const status = this._raceWarning({ ...vm, money: Infinity }, 0);
    this._legalStrip(ctx, vm, 236, status.text);
    this._buttonRow(ctx, 270, [{ id: 'tt-start-btn', label: 'START', font: F2B, disabled: !status.ok, onClick: vm.actions.startTimeTrial }], focusId, { w: 150, h: 22 });
  }

  _boardRow(ctx, vm, entry, i, x, y, w) {
    if (entry.isPlayer) {
      ctx.fillStyle = 'rgba(53, 208, 255, 0.25)';
      ctx.fillRect(x, y, w, 16);
    }
    if (vm.garage) {
      const buildName = String(entry.build || '').replace(/\s*\(P[12]\)\s*$/i, '').trim().toUpperCase();
      const own = entry.isPlayer ? (vm.builds || []).find((b) => b && b.name && b.name.trim().toUpperCase() === buildName) : null;
      const rival = VEHICLES.find((v) => v.name.toUpperCase() === String(entry.name || '').toUpperCase())
        || VEHICLES[(i + (entry.isPlayer ? 0 : 1)) % VEHICLES.length];
      const body = own ? computeBuildStats(own).body : rival.body || 'suv';
      const rgb = own ? (LIVERY_COLORS[getBuildColorIdx(own)] || LIVERY_COLORS[0]).rgb : rival.color;
      vm.garage.drawVehiclePreviewByRgb(ctx, x + 1, y, 20, 16, body, rgb, 0);
    }
    const time = formatTime(entry.time);
    const color = entry.isPlayer ? COL.cyan : COL.text;
    this._text(ctx, time, x + w - 3, y + 5, color, { align: 'right' });
    let right = x + w - 3 - ctx.measureText(time).width - 5;
    const badge = this._getWeatherBadgeConfig(entry.weather, entry.isWet);
    if (badge) right -= this._tag(ctx, right, y + 2, 12, badge.label, badge, { right: true }) + 3;
    this._text(ctx, `${ordinal(i + 1)} ${entry.name} (${entry.build})`, x + 23, y + 5, color, { maxW: right - x - 23 });
  }

  /** Tournament, contest and custom online tournament setup share one layout. */
  _raceSetup(ctx, vm, focusId, s) {
    const cup = getCupById(s.cupId);
    const cls = getCupClassById(s.classId);
    const fee = s.fee(cup, cls.id);
    this._screen(ctx, vm, focusId, { backId: `${s.prefix}-back-btn`, onBack: s.onBack || vm.actions.openMainMenu, title: s.title, right: [{ text: money(vm.money), style: GREEN }, s.scope] });
    const dy = s.tabs ? 18 : 0; // the tab row takes the place of the prize line
    if (s.tabs) s.tabs();
    const cw = 126;
    const colX = (i) => 6 + i * (cw + 5);

    CUPS.forEach((c, i) => {
      const x = colX(i);
      const active = c.id === cup.id;
      const lit = this._card(ctx, { id: `${s.prefix}-cup-${i}`, x, y: 26 + dy, w: cw, h: 38, active, ...this._cupColors(c, active), focusId, onClick: () => s.onCup(c.id) });
      this._drawCupSymbol(ctx, x + 14, 45 + dy, 16, c);
      this._text(ctx, c.shortName, x + 27, 31 + dy, active || lit ? '#ffffff' : TEXT_SOFT, { font: F1B, maxW: cw - 30 });
      const metal = this._clearedTrophyMetal(vm, c.id);
      const tw = cw - 30 - (metal ? 22 : 0);
      this._text(ctx, c.badge || '', x + 27, 42 + dy, lit ? COL.gold : c.color, { maxW: tw });
      if (c.cashMult) this._text(ctx, `${c.cashMult}X CASH`, x + 27, 52 + dy, lit ? COL.gold : c.color, { maxW: tw });
      const trophy = metal && this._classTrophyImgs[metal];
      if (imageReady(trophy)) ctx.drawImage(trophy, x + cw - 23, 35 + dy);
    });

    CUP_CLASS_LIST.forEach((c, i) => {
      const x = colX(i);
      const active = c.id === cls.id;
      const bg = !active ? '#0a132c' : c.id === 'LOW' ? '#4a2415' : c.id === 'HIGH' ? '#4a3d0a' : '#153463';
      const lit = this._card(ctx, { id: `${s.prefix}-class-${i}`, x, y: 68 + dy, w: cw, h: 36, active, bg, border: active ? c.color : '#4667a8', focusId, onClick: () => s.onClass(c.id) });
      const mid = x + cw / 2;
      this._text(ctx, c.fullLabel, mid, 72 + dy, active || lit ? '#ffffff' : c.color, { font: F1B, align: 'center' });
      this._text(ctx, s.free ? 'FREE ENTRY' : `ENTRY ${money(s.fee(cup, c.id))}`, mid, 83 + dy, active || lit ? '#fff0a8' : TEXT_SOFT, { align: 'center' });
      this._text(ctx, s.free ? `${c.label} BOTS • NO PAYOUT` : `1ST WINS ${money(s.prize(cup, c.id))}`, mid, 93 + dy, COL.green, { align: 'center' });
    });

    if (s.summary) this._drawPill(ctx, 6, 108, W - 12, 14, s.summary(cup, cls), { ...BLUE, color: '#bfeeff' });

    const cellH = 50;
    const maps = s.maps || MAPS;
    this._mapCards(ctx, maps, { y: 126, h: cellH, color: cup.color, label: (m, i) => s.mapLabel(i, getTournamentLaps(cup, m)) });
    if (s.prefix !== 'contest' && maps.length === 5) {
      const x = colX(2);
      const y = 126 + cellH + 4;
      this._drawSubPanel(ctx, x, y, cw, cellH, '#0d1e3d', cup.color);
      this._drawCupSymbol(ctx, x + 13, y + 13, 12, cup);
      this._text(ctx, cup.shortName, x + 24, y + 10, cup.color, { font: F1B, maxW: cw - 28 });
      this._text(ctx, cls.fullLabel, x + 6, y + 25, TEXT_SOFT);
      this._text(ctx, s.free ? 'NO CASH PAYOUT' : 'END PAYOUT ONLY', x + 6, y + 36, TEXT_DIM);
    }

    const status = s.status || this._raceWarning(vm, fee);
    this._legalStrip(ctx, vm, 236, status.text, s.strip);
    this._buttonRow(ctx, 270, [{ id: `${s.prefix}-start-btn`, label: s.startLabel || (fee > 0 ? `START (${money(fee)})` : 'START'), font: F2B, disabled: !status.ok, onClick: s.onStart }], focusId, { w: 210, h: 22 });
  }

  /** 3 x 2 cards of the maps a race menu draws from. */
  _mapCards(ctx, maps, { y: top, h, color, label }) {
    maps.slice(0, 6).forEach((m, i) => {
      const x = 6 + (i % 3) * 131;
      const y = top + Math.floor(i / 3) * (h + 4);
      this._drawSubPanel(ctx, x, y, 126, h, '#0c1633', color);
      this._mapThumb(ctx, m, x + 3, y + Math.round((h - 44) / 2), 44, color);
      const tx = x + 51;
      this._text(ctx, label(m, i), tx, y + 4, COL.cyan, { maxW: 72 });
      this._wrapped(ctx, m.name, tx, y + 15, 72, 9, 2, '#ffffff');
      if (h >= 60) this._wrapped(ctx, m.badge, tx, y + 40, 72, 9, 2, COL.gold);
      else this._text(ctx, m.badge, tx, y + h - 12, COL.gold, { maxW: 72 });
    });
  }

  _renderTournament(ctx, vm, focusId) {
    this._raceSetup(ctx, vm, focusId, {
      prefix: 'tourn', title: 'TOURNAMENT', cupId: vm.selectedTournCupId, classId: vm.selectedTournClassId, maps: vm.tournCupMaps,
      fee: getCupEntryFee,
      prize: (cup, cls) => getCupPayouts(cup, cls)[0],
      summary: (cup, cls) => {
        const p = getCupPayouts(cup, cls.id);
        return `1ST ${money(p[0])} • 2ND ${money(p[1])} • 3RD ${money(p[2])} • 4TH-6TH ${money(Math.round(getCupEntryFee(cup, cls.id) / 2))} BACK`;
      },
      mapLabel: (i, laps) => `RD ${i + 1} • ${laps} LAPS`,
      onCup: (id) => vm.actions.selectTournCup(id),
      onClass: (id) => vm.actions.selectTournClass(id),
      onStart: vm.actions.startTournament,
    });
  }

  _renderContest(ctx, vm, focusId) {
    this._raceSetup(ctx, vm, focusId, {
      prefix: 'contest', title: 'CONTEST', cupId: vm.selectedContestCupId, classId: vm.selectedContestClassId, maps: vm.contestCupMaps,
      fee: getContestEntryFee,
      prize: getContestPrize,
      summary: (cup, cls) => `RANDOM ${cup.shortName} TRACK • 1ST ${money(getContestPrize(cup, cls.id))} • 2ND-6TH $0`,
      mapLabel: (i, laps) => `${laps} LAPS`,
      onCup: (id) => vm.actions.selectContestCup(id),
      onClass: (id) => vm.actions.selectContestClass(id),
      onStart: vm.actions.startContest,
    });
  }

  _renderPracticeWeatherModal(ctx, vm, focusId) {
    this._shade(ctx);
    const options = (vm.practiceWeatherModal && vm.practiceWeatherModal.options) || [];
    const step = Math.min(29, Math.floor(222 / Math.max(1, options.length)));
    const h = 44 + options.length * step + 28;
    const { x, y } = this._centerFrame(ctx, 270, h);
    this._text(ctx, 'PRACTICE WEATHER', W / 2, y + 8, COL.cyan, { font: F2, align: 'center' });
    this._text(ctx, 'SELECT CONDITIONS FOR CANYON RALLYCROSS', W / 2, y + 28, TEXT_DIM, { align: 'center' });
    options.forEach((opt, i) => this._drawButton(ctx, {
      id: `practice-weather-${i}`, x: x + 10, y: y + 41 + i * step, w: 250, h: step - 3, label: opt.label, sub: opt.desc || '', font: F1B,
      variant: opt.id === 'hell' ? 'danger' : 'secondary', focusId, onClick: () => vm.actions.selectPracticeWeather(i),
    }));
    this._drawButton(ctx, { id: 'practice-weather-back-btn', x: x + 10, y: y + h - 27, w: 250, label: 'BACK', variant: 'danger', focusId, onClick: vm.actions.closePracticeWeather });
  }

  _renderVehicleSelectModal(ctx, vm, focusId) {
    this._shade(ctx);
    const v = vm.vehicleSelectModal;
    this._drawFrame(ctx, 4, 4, W - 8, H - 8);
    this._tag(ctx, 10, 10, TAB_H, v.badge || 'SELECT VEHICLE', v.playerNum === 2 ? { bg: '#2b1608', border: COL.orange, color: '#ffb866' } : GOLD, { font: F1B });
    if (v.rightPill) this._tag(ctx, W - 10, 10, TAB_H, v.rightPill, v.entryFee > 0 ? GREEN : BLUE, { right: true });
    this._text(ctx, v.title || 'CHOOSE YOUR RIDE', 11, 31, '#ffffff', { font: F1B, maxW: W - 22 });
    this._text(ctx, v.subtitle || 'SELECT A LEGAL VEHICLE TO CONTINUE', 11, 42, TEXT_DIM, { maxW: W - 22 });

    const entries = Array.isArray(v.entries) ? v.entries : [];
    if (!entries.length) {
      this._drawSubPanel(ctx, 20, 100, W - 40, 74, '#301018', COL.red);
      this._text(ctx, 'NO LEGAL VEHICLES', W / 2, 110, '#ff9c9c', { font: F2, align: 'center' });
      this._wrapped(ctx, v.emptyMessage || 'No race-ready vehicles in your Garage.', 32, 134, W - 64, 11, 3);
    }
    const listBottom = v.errorText ? 246 : 264;
    const step = Math.min(41, Math.floor((listBottom - 55) / Math.max(1, entries.length)));
    entries.forEach((entry, i) => {
      const y = 55 + i * step;
      const h = step - 3;
      const id = `veh-select-${i}`;
      const disabled = Boolean(v.errorText || v.busy);
      const lit = !disabled && (this._isHovered(id) || this._isFocused(id, focusId) || (!focusId && !this.hoveredId && i === vm.vehicleSelectIdx));
      const st = entry.stats;
      this._box(ctx, 10, y, W - 20, h, disabled ? '#151c2e' : lit ? '#c92a2a' : '#0e1d42', disabled ? '#3a4a66' : lit ? COL.gold : '#4e73b5', lit ? 2 : 1);
      if (vm.garage) {
        const colorIdx = entry.colorIdx != null ? entry.colorIdx : getBuildColorIdx(entry.build);
        vm.garage.drawChassisPreview(ctx, 13, y + 2, 44, h - 4, st.body, colorIdx, st.liftNorm);
      }
      const right = `${entry.mph} MPH • ${st.transmissionMode}`;
      this._text(ctx, right, W - 16, y + 7, disabled ? TEXT_DIM : lit ? COL.gold : COL.cyan, { align: 'right' });
      const maxW = W - 16 - ctx.measureText(right).width - 6 - 60;
      const tag = v.playerNum === 2 && v.p1PickedBuildIdx === entry.buildIdx ? 'P1 PICK' : st.isOverweight ? 'OVERWEIGHT' : '';
      const name = `${i + 1}. ${entry.build.name}`;
      this._text(ctx, name, 60, y + 7, disabled ? TEXT_DIM : '#ffffff', { font: F1B, maxW });
      const nameW = Math.min(maxW, ctx.measureText(name).width);
      const extra = tag || `(${st.chassisDef.name})`;
      if (maxW - nameW > 40) this._text(ctx, extra, 65 + nameW, y + 7, tag ? COL.orange : lit ? '#ffe6e6' : TEXT_DIM, { maxW: maxW - nameW - 5 });
      const s = st.stars;
      this._text(ctx, `LIFT ${s.lift.toFixed(1)}  HND ${s.handling.toFixed(1)}  TRQ ${s.torque.toFixed(1)}  PWR ${s.power.toFixed(1)}`, 60, y + h - 14, TEXT_SOFT);
      this._text(ctx, `${st.totalWeight.toLocaleString()}/${st.maxWeight.toLocaleString()} LBS`, W - 16, y + h - 14, st.isOverweight ? COL.orange : lit ? '#ffe6e6' : TEXT_DIM, { align: 'right' });
      this._registerHit({ id, x: 10, y, w: W - 20, h, disabled, onClick: () => vm.actions.selectVehicleEntry(i) });
    });
    if (v.errorText) this._drawPill(ctx, 10, 248, W - 20, 16, v.errorText, RED);

    const buttons = [{ id: 'veh-select-cancel', label: 'BACK', variant: 'danger', onClick: vm.actions.closeVehicleSelect }];
    if (!entries.length && v.canRemovePlayer2) buttons.unshift({ id: 'veh-select-remove-p2', label: 'REMOVE PLAYER 2', variant: 'gold', disabled: Boolean(v.busy), onClick: vm.actions.removePlayer2FromVehicleSelect });
    else if (!entries.length && v.canGoToGarage) buttons.unshift({ id: 'veh-select-garage', label: 'GO TO GARAGE', onClick: vm.actions.goToGarageFromVehicleSelect });
    this._buttonRow(ctx, 269, buttons, focusId, { w: 110 });
  }

  // --- Quiz ----------------------------------------------------------------
  /** Prompt and answers at the largest text that fits; 1x text that does not fit scrolls. */
  _quizLayout(q) {
    const key = JSON.stringify([q.promptText, q.choices, Boolean(q.scopeText)]);
    if (this._quizCache && this._quizCache.key === key) return this._quizCache.layout;
    const ctx = this.ctx;
    this.scrollOffsets.quiz = 0;
    this._quizFocus = null;
    const choices = Array.isArray(q.choices) ? q.choices : [];
    // Indentation in code survives word wrapping as blank characters that do not count as spaces.
    const promptBlocks = parseQuizMarkdown(q.promptText || '').blocks.map((b) => (b.type !== 'code' ? b : {
      ...b, runs: [{ text: (b.runs || []).map((r) => r.text).join('').replace(/^[ \t]+/gm, (s) => '\u2800'.repeat(s.replace(/\t/g, '  ').length)) }],
    }));
    const choiceRuns = choices.map((c, i) => {
      const parsed = parseQuizMarkdown(c);
      const body = parsed.blocks.length
        ? parsed.blocks.flatMap((b, bi) => [...(bi ? [{ text: ' ' }] : []), ...(b.runs || []).map((r) => (b.type === 'code' ? { ...r, code: true } : { ...r }))])
        : [{ text: parsed.plain || String(c || '') }];
      return [{ text: `${i + 1}. `, bold: true }, ...body];
    });
    const top = q.scopeText ? 52 : 41;
    const bottom = 246; // notice and BACK below
    let layout = null;
    ctx.save();
    for (const [pf, pl, cf, cl, scroll] of [[F2, 18, F2, 18], [F2, 18, F1, 10], [F1, 10, F1, 10], [F1, 10, F1, 10, true]]) {
      const w = W - 24 - (scroll ? 7 : 0);
      const prompt = this._layoutMdBlocks(ctx, promptBlocks, w - 14, pf, pl);
      const promptH = prompt.reduce((sum, l) => sum + pl + (l.gapAfter || 0), 0) + 8;
      const rows = choiceRuns.map((runs) => this._wrapMdRuns(ctx, runs, w - 12, cf).map((r) => ({ runs: r, kind: 'paragraph', prefix: '' })));
      // Word wrap leaves the space before a wrapped word at the start of its line.
      for (const line of [prompt, ...rows].flat()) {
        if (!line.codeBlock && line.runs && line.runs[0]) line.runs[0] = { ...line.runs[0], text: String(line.runs[0].text || '').trimStart() };
      }
      const heights = rows.map((r) => Math.max(BTN_H, r.length * cl + 8));
      const total = top + promptH + 5 + heights.reduce((a, b) => a + b + 4, 0);
      if (total <= bottom || scroll) {
        layout = { top, w, scroll, clip: { x: 12, y: top, w: W - 24, h: bottom - top }, prompt, promptH, promptFont: pf, promptLineH: pl, rows, heights, choiceFont: cf, choiceLineH: cl };
        break;
      }
    }
    ctx.restore();
    this._quizCache = { key, layout };
    return layout;
  }

  /** Markdown lines with every code box behind all of the text, so no box covers a neighbour. */
  _drawMdLines(ctx, lines, x, y, maxW, lineH, maxLines, baseFont, { baseColor = '#ffffff' } = {}) {
    const texts = [];
    let cy = y;
    lines.slice(0, maxLines).forEach((line, i) => {
      if (line.codeBlock) {
        ctx.fillStyle = '#071022';
        ctx.fillRect(x - 4, cy - (i && lines[i - 1].codeBlock ? 0 : 2), maxW + 8, lineH + 2);
      }
      if (line.quote) {
        ctx.fillStyle = '#355485';
        ctx.fillRect(x, cy, 2, lineH - 2);
      }
      let tx = x + (line.quote ? 8 : line.codeBlock ? 4 : 0);
      if (line.prefix) {
        ctx.font = this._fontForMdRun(baseFont, { bold: true });
        texts.push([line.prefix, tx, cy, ctx.font, COL.gold]);
        tx += ctx.measureText(line.prefix).width;
      }
      for (const run of line.runs || []) {
        const w = this._measureMdRun(ctx, run, baseFont, { heading: line.heading });
        const color = this._colorForMdRun(run, { heading: line.heading, quote: line.quote, codeBlock: line.codeBlock, baseColor });
        if (run.code && !line.codeBlock) {
          ctx.fillStyle = '#071022';
          ctx.fillRect(tx - 1, cy - 1, w + 1, lineH - 1);
        }
        if (run.link || run.strike) {
          ctx.fillStyle = color;
          ctx.fillRect(tx, cy + (run.strike ? Math.round(lineH * 0.35) : lineH - 2), w, 1);
        }
        texts.push([run.text || '', tx, cy, ctx.font, color]);
        tx += w;
      }
      cy += lineH + (line.gapAfter || 0);
    });
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    for (const [text, tx, ty, font, color] of texts) {
      ctx.font = font;
      ctx.fillStyle = color;
      ctx.fillText(text, tx, ty);
    }
    return cy - y;
  }

  _renderQuizModal(ctx, vm, focusId) {
    this._shade(ctx);
    const q = vm.activeQuiz;
    const L = this._quizLayout(q);
    this._drawFrame(ctx, 4, 4, W - 8, H - 8);
    const job = q.isJob && q.jobMode !== 'JOB_HUNT';
    const need = Math.max(1, q.requiredStreak || 1);
    this._tag(ctx, 10, 9, 14, q.actionLabel || 'SKILL CHECK', GOLD, { maxW: 150 });
    let right = W - 10;
    if (job) right -= this._tag(ctx, right, 9, 14, `EARNED: ${money(q.earnedCash)}`, GREEN, { right: true });
    else if (need > 10) right -= this._tag(ctx, right, 9, 14, `STREAK: ${q.correctStreak || 0} / ${need}`, { ...GREEN, color: COL.gold }, { right: true });
    else {
      const w = need * 8 + 7;
      right -= w;
      this._drawSubPanel(ctx, right, 9, w, 14, GREEN.bg, GREEN.border);
      for (let i = 0; i < need; i++) this._text(ctx, '★', right + 5 + i * 8, 12, i < (q.correctStreak || 0) ? COL.gold : '#33456b');
    }
    if (vm.careerClock) this._tag(ctx, right - 4, 9, 14, vm.careerClock, this._clockStyle(vm), { right: true, maxW: 130 });
    const title = q.isJob ? (q.partName || 'QUESTIONS CORRECT: 0') : (q.quality ? `${q.partName} (${q.quality})` : q.partName);
    this._text(ctx, title || '', 12, 28, '#ffffff', { font: F1B, maxW: W - 24 });
    if (q.scopeText) this._text(ctx, q.scopeText, 12, 39, '#9cc9ff', { maxW: W - 24 });

    const body = (top) => {
      this._drawSubPanel(ctx, 12, top, L.w, L.promptH, '#0c1633', '#2d4c94');
      this._drawMdLines(ctx, L.prompt, 19, top + 5, L.w - 14, L.promptLineH, L.prompt.length, L.promptFont, { baseColor: '#ffffff' });
      let y = top + L.promptH + 5;
      L.rows.forEach((richLines, i) => {
        const h = L.heights[i];
        this._drawButton(ctx, {
          id: `quiz-choice-${i}`, x: 12, y, w: L.w, h, richLines, lineH: L.choiceLineH, font: L.choiceFont, disabled: q.busy, focusId,
          ...(L.scroll ? { clip: L.clip, scrollKey: 'quiz', scrollBounds: { y, h } } : {}), onClick: () => vm.actions.answerQuiz(i),
        });
        y += h + 4;
      });
      return y - 4 - top;
    };
    if (L.scroll) {
      // Touch has no wheel: swipe or tap the question to move through it.
      const move = (dy) => { this.scrollOffsets.quiz = Math.max(0, (this.scrollOffsets.quiz || 0) + dy); };
      this._registerHit({ id: 'quiz-text', ...L.clip, cursor: 'default', hoverSound: false, onSwipe: (dir) => move(dir === 'up' ? 120 : dir === 'down' ? -120 : 0), onTap: () => move(120) });
      this._scrollArea(ctx, 'quiz', L.clip, body);
    } else body(L.top);
    if (q.resultNotice) this._drawNoticeToast(ctx, q.resultNotice, 12, 250, W - 24, 16);
    this._buttonRow(ctx, 270, [{ id: 'quiz-cancel-btn', label: q.cancelLabel || (q.done ? 'CONTINUE' : 'BACK'), variant: q.done ? 'secondary' : 'danger', onClick: vm.actions.closeQuiz }], focusId, { w: 120 });
  }

  // --- Message windows -----------------------------------------------------
  /** Window with pills on top, wrapped text and a button row, as tall as its text needs. */
  _message(ctx, focusId, { tags, title = '', text = '', note = '', noteFont = F1, buttons, w = 320 }) {
    this._shade(ctx);
    ctx.font = F1;
    const lines = text ? this._wrapLines(ctx, text, w - 32) : [];
    const h = 30 + (title ? 22 : 0) + (lines.length ? lines.length * 12 + 16 : 0) + (note ? 22 : 0) + 34;
    const { x, y } = this._centerFrame(ctx, w, h);
    if (tags[1]) this._tag(ctx, x + w - 8, y + 8, 15, tags[1].text, tags[1].style, { right: true });
    this._tag(ctx, x + 8, y + 8, 15, tags[0].text, tags[0].style, { maxW: 190 });
    let cy = y + 30;
    if (title) {
      ctx.font = F2;
      const big = ctx.measureText(title).width <= w - 20;
      this._text(ctx, title, W / 2, cy + (big ? 0 : 4), '#ffffff', { font: big ? F2 : F1B, align: 'center', maxW: w - 16 });
      cy += 22;
    }
    if (lines.length) {
      this._drawSubPanel(ctx, x + 8, cy, w - 16, lines.length * 12 + 10, '#0c1633', '#2d4c94');
      lines.forEach((l, i) => this._text(ctx, l, x + 16, cy + 7 + i * 12));
      cy += lines.length * 12 + 16;
    }
    if (note) this._text(ctx, note, W / 2, cy + 3, COL.cyan, { font: noteFont, align: 'center', maxW: w - 16 });
    this._buttonRow(ctx, y + h - 28, buttons, focusId, { w: 96, maxW: w - 16 });
  }

  _renderConfirmModal(ctx, vm, focusId) {
    const c = vm.activeConfirm;
    const variant = (v) => (v === 'danger' || v === 'gold' ? v : 'secondary');
    const priced = c.price !== null && c.price !== undefined;
    const right = priced ? { text: money(c.price), style: GREEN } : c.rightPill ? { text: c.rightPill, style: RED } : null;
    const buttons = [
      { id: 'confirm-ok-btn', label: c.confirmLabel || 'CONFIRM', variant: variant(c.confirmVariant), onClick: vm.actions.acceptConfirm },
      { id: 'confirm-cancel-btn', label: 'BACK', variant: c.altLabel || c.confirmVariant === 'danger' ? 'secondary' : 'danger', onClick: vm.actions.closeConfirm },
    ];
    if (c.altLabel) buttons.splice(1, 0, { id: 'confirm-alt-btn', label: c.altLabel, variant: variant(c.altVariant), onClick: vm.actions.acceptConfirmAlt });
    this._message(ctx, focusId, {
      tags: [{ text: c.badge || 'CONFIRM PURCHASE', style: GOLD }, right],
      title: c.title || 'BUY ITEM', text: c.desc || '', note: c.balanceText || '', buttons,
    });
  }

  _renderSponsorModal(ctx, vm, focusId) {
    this._message(ctx, focusId, {
      tags: [{ text: 'SPONSORSHIP', style: GOLD }], text: String(vm.sponsorModalText || ''),
      buttons: [{ id: 'sponsor-ack-btn', label: 'I UNDERSTAND', variant: 'gold', onClick: vm.actions.ackSponsor }],
    });
  }

  _renderMorningModal(ctx, vm, focusId) {
    const mm = vm.morningModal;
    const ev = mm.event || {};
    const accents = { tow: COL.red, softLock: COL.red, sleptIn: COL.cyan, shipmentToday: COL.cyan, delivered: COL.green, faceSpace: COL.green, ticketSales: COL.green, ticketPriceUp: COL.gold, ticketPriceDown: COL.cyan };
    const accent = accents[ev.kind] || COL.gold;
    this._message(ctx, focusId, {
      tags: [
        { text: String(ev.title || 'NOTICE'), style: { bg: '#0c1220', border: accent, color: accent } },
        { text: `${mm.dateLabel || ''}  ${mm.index + 1}/${mm.total}`.trim(), style: { bg: '#0c1220', border: TEXT_DIM, color: TEXT_DIM } },
      ],
      text: String(ev.text || ''),
      buttons: [{ id: 'morning-next-btn', label: mm.index >= mm.total - 1 ? 'START DAY' : 'NEXT', variant: 'gold', onClick: vm.actions.nextMorning }],
    });
  }

  _dialoguePortraitSrc(speakerId) {
    return speakerId ? `assets/ui43/dialogue-${speakerId}.png` : '';
  }

  _renderDialogue(ctx, vm, focusId) {
    const d = vm.dialogue;
    ctx.fillStyle = 'rgba(4, 8, 18, 0.42)';
    ctx.fillRect(0, 0, W, H);

    let portrait = this._dialoguePortrait(d.speakerId);
    if (!portrait && d.speakerId) {
      const fallback = `assets/gfx/dialogue/${d.speakerId}.png`;
      if (!this._dialoguePortraits[`${d.speakerId}:full`]) {
        const img = new Image();
        img.src = fallback;
        this._dialoguePortraits[`${d.speakerId}:full`] = img;
      }
      const img = this._dialoguePortraits[`${d.speakerId}:full`];
      if (img.complete && img.naturalWidth) portrait = img;
    }
    if (portrait) {
      const maxH = 268;
      const maxW = 148;
      const scale = Math.min(maxH / (portrait.naturalHeight || portrait.height), maxW / (portrait.naturalWidth || portrait.width));
      const dw = Math.round((portrait.naturalWidth || portrait.width) * scale);
      const dh = Math.round((portrait.naturalHeight || portrait.height) * scale);
      ctx.drawImage(portrait, 4, H - dh, dw, dh);
    }

    const fx = 8;
    const fy = 206;
    const fw = W - 16;
    const fh = 86;
    this._drawFrame(ctx, fx, fy, fw, fh, COL.frameBg, this._isFocused('dialogue-continue', focusId) || this._isHovered('dialogue-continue') ? COL.gold : COL.frameBorder);
    if (d.speakerName) this._tag(ctx, fx + 8, fy - 8, 14, d.speakerName, GOLD, { font: F1B, maxW: 160 });
    this._wrapped(ctx, d.visibleText || '', fx + 8, fy + 14, fw - 16, 11, 5, TEXT_SOFT, F1);
    if (d.pageComplete && this.cursorBlink < 0.55) {
      ctx.fillStyle = COL.gold;
      ctx.beginPath();
      ctx.moveTo(fx + fw - 16, fy + fh - 14);
      ctx.lineTo(fx + fw - 8, fy + fh - 14);
      ctx.lineTo(fx + fw - 12, fy + fh - 8);
      ctx.closePath();
      ctx.fill();
    }
    this._registerHit({
      id: 'dialogue-continue',
      x: 0,
      y: 0,
      w: W,
      h: H,
      hoverSound: false,
      cursor: 'pointer',
      onClick: vm.actions && vm.actions.advanceDialogue,
    });
    void focusId;
  }

  _renderPause(ctx, vm, focusId) {
    const online = vm.sessionMode === 'ONLINE';
    const items = Array.isArray(vm.pauseItems) ? vm.pauseItems : [];
    const head = online ? 44 : 32;
    const w = 210;
    const { x, y } = this._centerFrame(ctx, w, head + items.length * 26 + 6);
    this._text(ctx, online ? 'ONLINE MENU' : (vm.pauseOwner === 2 ? 'P2 PAUSED' : 'PAUSED'), W / 2, y + 9, COL.gold, { font: F2B, align: 'center' });
    if (online) this._text(ctx, 'MATCH CONTINUES LIVE ON SERVER', W / 2, y + 30, COL.cyan, { align: 'center' });
    items.forEach((it, i) => this._drawButton(ctx, { id: it.id, x: x + 20, y: y + head + i * 26, w: w - 40, h: 22, label: it.label, variant: it.variant, font: F1B, focusId, onClick: it.run }));
  }

  _renderFinish(ctx, vm, focusId) {
    const f = vm.finishData;
    if (!f) return;
    this._drawFrame(ctx, 4, 4, W - 8, H - 8);
    const st = STATUS_STYLES[f.verificationStatus];
    const stW = st ? this._tag(ctx, W - 10, 9, 14, st.label, st, { right: true }) + 6 : 0;
    this._tag(ctx, 10, 9, 14, f.badge || 'FINISH', GOLD, { maxW: W - 20 - stW });
    const titleColor = f.verificationStatus === 'REJECTED' ? '#ff6b78' : f.verificationStatus === 'RETRYABLE_ERROR' ? '#ffb357' : COL.gold;
    const title = this._fitHeadline(ctx, f.rankTitle || 'FINISH', W - 24, [F2B, F1B]);
    const titleFont = ctx.font;
    this._text(ctx, title, W / 2, titleFont.includes('16px') ? 28 : 32, titleColor, { font: titleFont, align: 'center', maxW: W - 24 });
    ctx.font = F1;
    const subtitle = f.subtitle || '';
    const subLines = fittingVariant(ctx, subtitle, W - 24) !== null ? 1 : 2;
    if (subLines === 1) this._text(ctx, subtitle, W / 2, 47, TEXT_SOFT, { align: 'center', maxW: W - 24 });
    else {
      ctx.textAlign = 'center';
      ctx.fillStyle = TEXT_SOFT;
      this._drawWrappedText(ctx, subtitle, W / 2, 46, W - 24, 10, 2);
    }
    let y = subLines === 1 ? 59 : 67;
    const dp = f.digipogReward && Number(f.digipogReward.amount) > 0 ? f.digipogReward : null;
    if (dp) {
      const paid = dp.status === 'AWARDED';
      this._drawPill(ctx, 40, y, W - 80, 14, `FORMBAR BONUS: +${Number(dp.amount).toLocaleString()} DIGIPOGS ${paid ? 'AWARDED' : 'PENDING'}`,
        paid ? { bg: '#0c2a1a', border: '#38d67a', color: '#7dffb2' } : { bg: '#2e2108', border: '#ffb347', color: '#ffd479' });
      y += 17;
    }

    const backups = Array.isArray(f.backupBuildIndices) ? f.backupBuildIndices : [];
    const bottom = backups.length ? 224 : 264;
    this._drawSubPanel(ctx, 10, y, W - 20, bottom - y, '#091129', '#2d4c94');
    const rows = (f.rows || []).slice(0, RACE_GRID_SIZE);
    const step = Math.min(24, Math.floor((bottom - y - 4) / Math.max(1, rows.length)));
    rows.forEach((row, i) => this._standingRow(ctx, vm, row, 12, y + 2 + i * step, W - 24, step));

    if (backups.length) {
      this._drawSubPanel(ctx, 10, 227, W - 20, 38, '#0d1e3d', COL.gold);
      const round = f.nextRoundNum ? ` FOR RD ${f.nextRoundNum}` : '';
      this._text(ctx, backups.length > 1 ? `CAR BROKEN! SELECT A BACKUP CAR${round}:` : `CAR BROKEN! BACKUP CAR READY${round}:`, W / 2, 231, COL.gold, { align: 'center' });
      const bw = Math.min(120, Math.floor((W - 32 - 4 * (backups.length - 1)) / backups.length));
      const x0 = Math.round((W - (bw * backups.length + 4 * (backups.length - 1))) / 2);
      backups.forEach((buildIdx, i) => {
        const b = vm.builds[buildIdx];
        if (!b) return;
        this._drawButton(ctx, {
          id: `finish-backup-${buildIdx}`, x: x0 + i * (bw + 4), y: 243, w: bw, h: 18, label: `${buildIdx + 1}. ${b.name}`, align: 'left',
          variant: buildIdx === f.selectedBackupIdx ? 'active' : 'secondary', swatchColor: (LIVERY_COLORS[getBuildColorIdx(b)] || LIVERY_COLORS[0]).hex,
          focusId, onClick: () => f.onSelectBackup && f.onSelectBackup(buildIdx),
        });
      });
    }

    let buttons;
    if (Array.isArray(f.buttons) && f.buttons.length) buttons = f.buttons;
    else {
      buttons = [{ label: f.primaryLabel || 'RACE AGAIN', onClick: f.onPrimary }];
      if (f.showSecondary) buttons.push({ label: f.secondaryLabel || 'TRACKS', onClick: f.onSecondary });
      buttons.push({ label: 'MENU', variant: 'danger', onClick: vm.actions.quitToMenu });
    }
    this._buttonRow(ctx, 270, buttons.map((b, i) => {
      const off = Boolean(b.disabled || !b.onClick);
      return { id: `finish-${i}`, label: b.label, variant: b.variant, disabled: off, onClick: b.disabled ? null : b.onClick };
    }), focusId, { w: 120 });
  }

  _standingRow(ctx, vm, row, x, y, w, step) {
    const gone = Boolean(row.disconnected || row.rowClass === 'disconnected-row');
    const tint = gone ? 'rgba(120, 136, 160, 0.12)' : row.rowClass === 'player2-row' ? 'rgba(255, 136, 48, 0.3)' : row.rowClass === 'player-row' ? 'rgba(53, 208, 255, 0.28)' : null;
    if (tint) {
      ctx.fillStyle = tint;
      ctx.fillRect(x, y, w, step - 1);
    }
    let left = x + 4;
    if (vm.garage && (row.body || row.color)) {
      ctx.save();
      if (gone) ctx.globalAlpha = 0.35;
      vm.garage.drawVehiclePreviewByRgb(ctx, x + 1, y, 26, step - 1, row.body || 'suv', row.color || [180, 200, 230], 0);
      ctx.restore();
      left = x + 30;
    }
    const cy = y + (step - 1) / 2;
    const color = gone ? '#8fa0b8' : row.rowClass === 'player2-row' ? '#ffb866' : row.rowClass === 'player-row' ? COL.cyan : COL.text;
    const badge = this._getWeatherBadgeConfig(row.weather, row.isWet);
    ctx.font = F1;
    const badgeW = badge ? this._measurePillWidth(ctx, badge.label, F1, { padX: 10 }) + 4 : 0;
    ctx.font = F1;
    const fitted = fitRow(ctx, row.left, row.right, x + w - 4 - left, 6 + badgeW);
    this._text(ctx, fitted.right, x + w - 4, cy, color, { align: 'right', base: 'middle' });
    let right = x + w - 4 - fitted.rightW - 6;
    if (badge) right -= this._tag(ctx, right, Math.round(cy - 6), 12, badge.label, badge, { right: true }) + 4;
    this._text(ctx, fitted.left, left, cy, color, { base: 'middle', maxW: right - left });
  }

  // --- Settings ------------------------------------------------------------
  /** Settings window with its tabs; returns the frame's top. */
  _settingsFrame(ctx, vm, focusId, h) {
    this._shade(ctx);
    const { x, y } = this._centerFrame(ctx, 380, h);
    this._drawButton(ctx, { id: 'settings-close-btn', x: x + 8, y: y + 7, w: 38, h: TAB_H, label: 'BACK', variant: 'danger', focusId, onClick: vm.actions.closeSettings });
    this._drawPill(ctx, x + 50, y + 7, 60, TAB_H, 'SETTINGS', { ...GOLD, font: F1B });
    ['audio', 'controls', 'general'].forEach((key, i) => this._drawButton(ctx, {
      id: `settings-tab-${key}`, x: x + 128 + i * 82, y: y + 7, w: 78, h: TAB_H, label: key.toUpperCase(),
      variant: (vm.settingsTab || 'audio') === key ? 'gold' : 'secondary', focusId, onClick: () => vm.actions.setSettingsTab(key),
    }));
    return { x, y };
  }

  _renderAudioSettingsModal(ctx, vm, focusId) {
    const { x, y } = this._settingsFrame(ctx, vm, focusId, 226);
    const vols = vm.audioVolumes || { bgm: 0.5, sfx: 1, radio: 1, engine: 1 };
    this._drawButton(ctx, { id: 'audio-mute-btn', x: x + 282, y: y + 28, w: 90, h: TAB_H, label: vm.muted ? 'UNMUTE ALL' : 'MUTE ALL', variant: vm.muted ? 'danger' : 'secondary', focusId, onClick: vm.actions.toggleMute });
    if (vm.muted) this._text(ctx, 'AUDIO MUTED', x + 12, y + 33, '#ff8080');
    [['bgm', 'BGM MUSIC'], ['sfx', 'GAME SOUND'], ['radio', 'RADIO CALLOUT'], ['engine', 'ENGINE']].forEach(([key, label], i) => {
      const ry = y + 48 + i * 35;
      const focused = focusId === `audio-row-${i}`;
      const val = Math.max(0, Math.min(1, Number(vols[key] ?? 1)));
      this._box(ctx, x + 8, ry, 364, 32, focused ? '#1a2f63' : '#101d42', focused ? COL.gold : '#2b4570', focused ? 2 : 1);
      this._text(ctx, label, x + 16, ry + 16, focused ? COL.gold : COL.text, { base: 'middle' });
      const step = (id, bx, sign) => this._drawButton(ctx, { id: `audio-${id}-${key}`, x: bx, y: ry + 6, w: 20, h: 20, label: sign, font: F2, focusId, onClick: () => vm.actions.adjustAudioVolume(key, sign === '-' ? -0.05 : 0.05) });
      step('dec', x + 106, '-');
      step('inc', x + 308, '+');
      const barX = x + 132;
      const barW = 170;
      const sliderId = `audio-slider-${key}`;
      const hot = focused || this.hoveredId === sliderId || (this.activeDragItem && this.activeDragItem.id === sliderId);
      this._box(ctx, barX, ry + 9, barW, 14, '#070e21', hot ? COL.gold : '#4a6ba3');
      const fillW = Math.round((barW - 4) * val);
      ctx.fillStyle = vm.muted ? '#4a5670' : focused ? COL.gold : COL.cyan;
      ctx.fillRect(barX + 2, ry + 11, fillW, 10);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(barX + Math.min(barW - 5, fillW), ry + 7, 4, 18);
      this._registerHit({
        id: sliderId, x: barX - 2, y: ry + 5, w: barW + 4, h: 22, cursor: 'ew-resize', hoverSound: false,
        onDrag: (px) => vm.actions.setAudioVolume(key, Math.max(0, Math.min(1, (px - barX - 2) / (barW - 4)))),
      });
      this._text(ctx, `${Math.round(val * 100)}%`, x + 366, ry + 16, vm.muted || val < 0.005 ? '#ff8080' : focused ? COL.gold : COL.cyan, { align: 'right', base: 'middle' });
    });
    this._buttonRow(ctx, y + 196, [
      { id: 'audio-restart-btn', label: 'RESTART AUDIO', onClick: vm.actions.restartAudio },
      { id: 'audio-reset-btn', label: 'RESET AUDIO', onClick: vm.actions.resetAudioVolumes },
    ], focusId, { w: 110 });
  }

  _renderGeneralSettingsModal(ctx, vm, focusId) {
    const { x, y } = this._settingsFrame(ctx, vm, focusId, 190);
    this._drawSubPanel(ctx, x + 8, y + 30, 364, 152, '#0c1633', '#2d4c94');
    this._text(ctx, 'GAME & DISPLAY', W / 2, y + 38, COL.cyan, { font: F1B, align: 'center' });
    const row = { x: W / 2 - 100, w: 200, h: 22, focusId };
    this._drawCheckbox(ctx, { ...row, id: 'settings-camera-effects-btn', y: y + 52, label: 'CAMERA ROLL', checked: vm.cameraEffectsEnabled !== false, onClick: vm.actions.toggleCameraEffects });
    this._text(ctx, 'Bank & look into turns, surge on throttle/brake', W / 2, y + 79, TEXT_DIM, { align: 'center' });
    this._drawCheckbox(ctx, { ...row, id: 'settings-aspect43-btn', y: y + 95, label: '4:3 MODE', checked: Boolean(vm.aspect43Enabled), onClick: vm.actions.toggleAspect43 });
    this._text(ctx, 'Draw at 400x300 for 4:3 screens (this device)', W / 2, y + 122, TEXT_DIM, { align: 'center' });
    this._buttonRow(ctx, y + 146, [{ id: 'career-reset-btn', label: 'RESET CAREER', variant: 'danger', onClick: vm.actions.resetCareer }], focusId, { w: 110 });
  }

  _renderControlsModal(ctx, vm, focusId) {
    const { x, y } = this._settingsFrame(ctx, vm, focusId, 270);
    const pad = vm.lastInputDevice === 'gamepad';
    if (vm.lastInputDevice === 'touch') {
      this._drawSubPanel(ctx, x + 8, y + 28, 364, 216, '#060b18', '#2d4c94');
      this._renderMobileControlsPanel(ctx, vm, focusId, x + 8, y + 28, 364, 216);
      this._text(ctx, vm.controlsSettingsSaveError || 'HOLD RIGHT SIDE TO DRIVE • TILT STEERS • CENTER RESETS', W / 2, y + 252, COL.cyan, { align: 'center', maxW: 364 });
      return;
    }
    const testing = Boolean(vm.controlsTestMode);
    const option = (id, bx, w, label, on, onClick) => this._drawButton(ctx, { id, x: bx, y: y + 28, w, h: TAB_H, label, variant: on ? 'gold' : 'secondary', disabled: testing, focusId, onClick });
    option('controls-test-btn', x + 8, 44, testing ? 'TEST: ON' : 'TEST', testing, vm.actions.toggleControlsTest);
    if (pad) {
      option('controls-swap-btn', x + 56, 116, `SWAP A/B + X/Y: ${vm.swapABXY ? 'ON' : 'OFF'}`, vm.swapABXY, vm.actions.toggleABXYSwap);
      option('controls-onehanded-btn', x + 176, 106, `ONE-HANDED: ${vm.oneHandedControls ? 'ON' : 'OFF'}`, vm.oneHandedControls, vm.actions.toggleOneHandedControls);
      option('controls-rumble-btn', x + 286, 86, `RUMBLE: ${vm.rumbleEnabled ? 'ON' : 'OFF'}`, vm.rumbleEnabled, vm.actions.toggleRumble);
    } else {
      this._text(ctx, 'AUTO-SWITCHES ON LAST INPUT', x + 370, y + 33, TEXT_DIM, { align: 'right' });
    }
    this._drawSubPanel(ctx, x + 8, y + 48, 364, 196, '#060b18', '#2d4c94');

    if (pad && vm.oneHandedControls && !testing) {
      ONE_HANDED_ROWS.forEach((row, i) => {
        if (!row) return;
        this._text(ctx, row[0], x + 16, y + 54 + i * 12.5, COL.gold);
        this._text(ctx, row[1], x + 140, y + 54 + i * 12.5, COL.text, { maxW: 226 });
      });
    } else {
      const heldPad = vm.heldPad || {};
      const heldKeys = vm.heldKeys || new Set();
      (pad ? PAD_ROWS : KEY_ROWS).forEach(([label, action, held], i) => {
        const cx = x + 14 + (i % 2) * 178;
        const cy = y + 56 + Math.floor(i / 2) * 31;
        const active = pad ? Boolean(held(heldPad)) : held.some((code) => heldKeys.has(code));
        this._box(ctx, cx, cy, 174, 26, active ? '#4a3d0a' : '#101d42', active ? COL.gold : '#2b4570', active ? 2 : 1);
        this._drawPill(ctx, cx + 5, cy + 5, 48, 16, label, { bg: '#23386b', border: '#9bb8eb', color: '#ffffff', font: F1B });
        this._text(ctx, action, cx + 60, cy + 13, active ? COL.gold : COL.text, { base: 'middle', maxW: 110 });
      });
    }
    const foot = vm.controlsSettingsSaveError || (testing
      ? 'TEST ACTIVE • PRESS B TO STOP TESTING'
      : pad ? 'LEFT STICK ALSO STEERS • R-STICK UP/DN SHIFTS' : '[ AND ] ALSO SHIFT • PRESS A PAD BUTTON OR TOUCH TO SWITCH');
    this._text(ctx, foot, W / 2, y + 252, COL.cyan, { align: 'center', maxW: 364 });
  }

  // --- Garage --------------------------------------------------------------
  _renderGarage(ctx, vm, focusId) {
    const info = vm.garageInfo;
    const viewOnly = vm.garageViewOnly;
    const listing = vm.garageFaceSpaceListing || null;
    if (!info) {
      this._drawFrame(ctx, 1, 1, W - 2, H - 2);
      return;
    }
    const { build, stats } = info;
    const span = this._screen(ctx, vm, focusId, {
      backId: 'garage-back-btn', onBack: vm.actions.closeGarage, backLabel: vm.backIsTow ? 'TOW HOME' : 'BACK', right: [{ text: money(vm.money), style: GREEN }],
    });

    // Name box and status in the top row
    const nameW = 122;
    const pitStop = vm.pitQuestionsLeft !== null;
    const canRename = !viewOnly && !pitStop;
    const nameId = 'garage-name-input';
    this._box(ctx, span.left, 6, nameW, TAB_H, '#091129', this.editingBuildName ? COL.gold : canRename && this._isHovered(nameId) ? COL.cyan : '#4e80b8');
    const shown = this.editingBuildName ? `${this.editNameBuffer}${this.cursorBlink < 0.5 ? '_' : ''}` : build.name;
    this._text(ctx, shown, span.left + 5, 14, '#ffffff', { font: F1B, base: 'middle', maxW: nameW - 8 });
    if (canRename) this._registerHit({ id: nameId, x: span.left, y: 6, w: nameW, h: TAB_H, cursor: 'text', onClick: () => this.startBuildNameEdit(build.name) });
    const ready = stats.isRaceReady && !stats.isOverweight;
    const status = !stats.isRaceReady ? `MISSING ${stats.missingRequired.length} REQ` : `${stats.isOverweight ? 'OVERWEIGHT' : 'READY'} • ${stats.transmissionMode}`;
    this._drawPill(ctx, span.left + nameW + 4, 6, span.right - span.left - nameW - 4, TAB_H, status, ready ? GREEN : RED);

    this._garageFleet(ctx, vm, focusId, listing, viewOnly);
    if (vm.garageNotice) this._drawNoticeToast(ctx, vm.garageNotice, 6, 44, W - 12, 13);
    else {
      this._text(ctx, `${stats.chassisDef.name} (${qualityOf(build.chassisQuality).label})`, 8, 47, TEXT_SOFT);
      if (vm.careerClock) this._text(ctx, vm.careerClock, W - 8, 47, COL.cyan, { align: 'right' });
    }

    // The right pane follows the focus: a car shows its stats, a part slot its inspector.
    if (focusId !== this._garageFocus) {
      this._garageFocus = focusId;
      if (/^garage-(node|insp)-/.test(focusId || '')) this._garagePane = 'PARTS';
      else if (/^garage-(fleet-|dock)/.test(focusId || '')) this._garagePane = 'STATS';
    }
    if (vm.selectedSlotKey !== this._garageSlot) {
      if (this._garageSlot) this._garagePane = 'PARTS';
      this._garageSlot = vm.selectedSlotKey;
    }
    this._garageSlots(ctx, vm, focusId, listing, viewOnly);
    ['STATS', 'PARTS'].forEach((pane, i) => {
      const on = this._garagePane === pane;
      const x = 142 + i * 60;
      this._drawButton(ctx, { id: `garage43-tab-${pane.toLowerCase()}`, x, y: 60, w: 57, h: 14, label: pane, variant: on ? 'gold' : 'secondary', onClick: () => { this._garagePane = pane; } });
    });
    const body = { x: 142, y: 76, w: W - 6 - 142, h: H - 6 - 76 };
    if (this._garagePane === 'STATS') this._garageStats(ctx, vm, body);
    else this._garageInspector(ctx, vm, focusId, body, viewOnly);
  }

  _garageFleet(ctx, vm, focusId, listing, viewOnly) {
    const y = 25;
    if (listing) {
      this._drawPill(ctx, 6, y, W - 12, TAB_H, `FACEPLACE RIG • ${money(listing.price)} • ${CHASSIS_GARAGE_SPACE} SPACE`, { bg: '#132544', border: '#4d94ff', color: '#9ecbff' });
      return;
    }
    const paused = Boolean(vm.garage && vm.garage.isPauseCarView && vm.garage.isPauseCarView());
    const outside = paused && vm.garage.getPreviewBuild ? vm.garage.getPreviewBuild() : null;
    if (outside) {
      this._drawButton(ctx, { id: 'garage-fleet-current', x: 6, y, w: 180, h: TAB_H, label: `CURRENT: ${outside.name}`, variant: 'active', align: 'left', swatchColor: vm.garageInfo.colorHex || '#f6f4ee', focusId });
      return;
    }
    const docked = !viewOnly && vm.pitQuestionsLeft === null;
    const cars = vm.garageFleetIdxs.map((idx) => ({ b: vm.builds[idx], idx })).filter(({ idx }) => !paused || idx === vm.displayedBuildIdx);
    const w = Math.min(130, Math.floor((W - 12 - (docked ? 42 : 0) + 3) / Math.max(1, cars.length)) - 3);
    cars.forEach(({ b, idx }, i) => {
      const ok = computeBuildStats(b).isRaceReady;
      this._drawButton(ctx, {
        id: `garage-fleet-${idx}`, x: 6 + i * (w + 3), y, w: paused ? 180 : w, h: TAB_H, align: 'left',
        label: paused ? `CURRENT: ${b.name}` : `${ok ? '' : '! '}${idx + 1}. ${b.name}`,
        variant: idx === vm.displayedBuildIdx ? 'active' : ok ? 'secondary' : 'danger',
        swatchColor: (LIVERY_COLORS[getBuildColorIdx(b)] || LIVERY_COLORS[0]).hex,
        focusId, onClick: paused ? null : () => vm.actions.selectGarageBuild(idx),
      });
    });
    if (docked) this._drawButton(ctx, { id: 'garage-dock-btn', x: W - 45, y, w: 39, h: TAB_H, label: 'DOCK', variant: 'gold', focusId, onClick: vm.actions.openDock });
  }

  /** The default wheel as a list, in the same order. */
  _garageSlots(ctx, vm, focusId, listing, viewOnly) {
    const { build } = vm.garageInfo;
    const optionSlots = buildOptionSlotCount(build);
    const x = 6;
    const w = 132;
    const rowH = 21;
    GARAGE_RADIAL_SLOTS.forEach((slot, i) => {
      const y = 60 + i * rowH;
      const id = `garage-node-${slot.key}`;
      const installed = getInstalledPartsForSlot(build, slot.key);
      const inst = installed[0] || null;
      const broken = installed.some((p) => p && p.broken);
      const missing = slot.required && !inst;
      const selected = slot.key === vm.selectedSlotKey && this._garagePane === 'PARTS';
      const lit = this._isFocused(id, focusId) || this._isHovered(id);
      const q = inst ? qualityOf(inst.quality) : null;
      this._box(ctx, x, y, w, rowH - 2, lit ? '#c92a2a' : selected ? '#1d3c78' : '#0b1530', lit || selected ? COL.gold : broken || missing ? COL.red : '#2d4c94');
      this._drawPartIconBox(ctx, x + 2, y + 1, 14, inst ? inst.partId : null, broken || missing ? COL.red : q ? q.color : '#355485', vm.assets);
      const label = (ALL_SLOTS.find((s) => s.key === slot.key) || {}).label || slot.short;
      let right = x + w - 4;
      const inv = listing ? 0 : vm.getSlotInvCount(slot.key);
      if (inv > 0) {
        this._text(ctx, `+${inv}`, right, y + 6, lit ? '#ffffff' : COL.green, { font: F1B, align: 'right' });
        right -= ctx.measureText(`+${inv}`).width + 4;
      }
      const state = broken ? 'BRK' : slot.multi ? `${installed.length}/${optionSlots}` : missing ? 'REQ' : q ? q.label.slice(0, 3) : '';
      this._text(ctx, state, right, y + 6, lit ? '#ffffff' : broken || missing ? '#ff8c8c' : q ? q.color : TEXT_DIM, { align: 'right' });
      right -= ctx.measureText(state).width + 4;
      this._text(ctx, label, x + 21, y + 6, lit || selected ? '#ffffff' : TEXT_SOFT, { maxW: right - x - 21 });
      this._registerHit({
        id, x, y, w, h: rowH - 1,
        onHover: () => { this._garagePane = 'PARTS'; vm.actions.hoverGarageSlot(slot.key); },
        onClick: () => { this._garagePane = 'PARTS'; vm.actions.selectGarageSlot(slot.key); },
      });
    });
    const btn = { x, y: 273, w, h: 19, focusId };
    if (vm.pitQuestionsLeft !== null) this._drawPill(ctx, x, 273, w, 19, `QUESTIONS LEFT: ${vm.pitQuestionsLeft}`, { bg: '#1c1808', border: COL.gold, color: COL.gold });
    else if (!viewOnly) this._drawButton(ctx, { ...btn, id: 'garage-breakdown-btn', label: 'BREAK DOWN', onClick: vm.actions.breakDownBuild });
    else if (listing) this._drawButton(ctx, { ...btn, id: 'garage-buyrig-btn', label: `BUY RIG (${money(listing.price)})`, variant: 'gold', onClick: vm.actions.buyInspectedFaceSpaceListing });
  }

  _garageStats(ctx, vm, { x, y, w, h }) {
    const { stats } = vm.garageInfo;
    this._drawSubPanel(ctx, x, y, w, h, COL.panelBg, COL.frameInner);
    [['LIFT', 'lift', COL.purple], ['HANDLING', 'handling', COL.green], ['TORQUE', 'torque', COL.orange], ['POWER', 'power', COL.cyan]].forEach(([label, key, color], i) => {
      const ry = y + 8 + i * 13;
      const val = stats.stars[key];
      this._text(ctx, label, x + 7, ry, color);
      this._rating(ctx, x + 62, ry, val, color);
      this._text(ctx, val.toFixed(1), x + 118, ry, color, { align: 'right' });
    });
    if (vm.garage) vm.garage.drawTurntable(ctx, x + 186, y + 30, 1.15);

    const over = stats.isOverweight;
    const wy = y + 66;
    this._text(ctx, over ? 'OVERWEIGHT: -SPD/HND' : 'WEIGHT', x + 7, wy, over ? '#ff8080' : TEXT_SOFT);
    this._text(ctx, `${stats.totalWeight.toLocaleString()}/${stats.maxWeight.toLocaleString()} LBS`, x + w - 7, wy, over ? '#ff8080' : '#ffffff', { align: 'right' });
    this._bar(ctx, x + 7, wy + 10, w - 14, 7, stats.weightRatio, over ? COL.red : COL.green);

    const eff = applyBuildToSpec(VEHICLES[0], stats);
    const pct = (v) => `-${Math.round(v * 100)}%`;
    const trans = stats.transmissionMode === 'MANUAL' ? `MAN ${stats.maxGears || 5}` : ((stats.maxGears || 4) >= 5 ? 'AUTO 5 OD' : 'AUTO 4');
    [
      ['TOP SPEED', `${Math.round((eff.gearedTopSpeed ?? eff.topSpeed) * SPEED_TO_MPH)} MPH`, COL.cyan],
      ['LAUNCH', `${(eff.accel * SPEED_TO_MPH).toFixed(1)} MPH/S`, COL.orange],
      ['TRANS / DRIVE', `${trans} • ${formatDrivetrainLabel(stats.drivetrainMode)}`, COL.gold],
      ['LIFT ARMOR', pct(stats.liftArmor ?? stats.liftNorm * 0.68), COL.purple],
      ['IMPACT ARMOR', pct(stats.impactArmor ?? 0), COL.green],
      ['WEAR ARMOR', pct(stats.wearArmor ?? 0), '#7ad8ff'],
      ['SPARE PARTS', `${vm.inventoryCount} IN INV`, COL.text],
    ].forEach(([label, value, color], i) => {
      const ry = y + 90 + i * 11;
      this._text(ctx, label, x + 7, ry, TEXT_DIM);
      this._text(ctx, value, x + w - 7, ry, color, { align: 'right' });
    });

    const sp = vm.garageSpace;
    if (sp) {
      const color = sp.used > sp.capacity ? COL.red : sp.used >= sp.capacity ? COL.orange : COL.cyan;
      this._text(ctx, `BAYS (${sp.bays})  ${sp.chassisCount} RIG • ${sp.partCount} INV`, x + 7, y + 171, COL.gold);
      this._text(ctx, `${sp.used}/${sp.capacity} PTS`, x + w - 7, y + 171, color, { align: 'right' });
      this._bar(ctx, x + 7, y + 181, w - 14, 7, sp.capacity > 0 ? sp.used / sp.capacity : 1, color);
    }
    (vm.mechanicTools || []).slice(0, 6).forEach((tool, i) => {
      const color = tool.listedForSale ? TEXT_DIM : qualityOf(tool.quality).color;
      this._drawPartIconBox(ctx, x + 7 + i * 40, y + 191, 24, tool.partId, color, vm.assets, 'TL');
    });
  }

  /** Icon, name, quality and effects of a part, shared by the inspector and the shops. */
  _partText(ctx, def, qualityId, { x, y, w, status, statusColor, title, titleW, effectLines = 2 }) {
    this._text(ctx, title || def.name, x, y, '#ffffff', { font: F1B, maxW: titleW || w });
    this._text(ctx, status, x, y + 11, statusColor, { maxW: w });
    const summary = def.slot === 'tool' ? getToolEffectLabel(def) : formatEffectsSummary(def.effects, qualityId, def.weight, def.id);
    this._wrapped(ctx, summary, x, y + 22, w, 9, effectLines, '#bcd4f2');
  }

  _garageInspector(ctx, vm, focusId, box, viewOnly) {
    const slot = ALL_SLOTS.find((s) => s.key === vm.selectedSlotKey) || ALL_SLOTS[0];
    const required = REQUIRED_SLOTS.some((r) => r.key === slot.key);
    const { build } = vm.garageInfo;
    const installed = getInstalledPartsForSlot(build, slot.key);
    const inventory = vm.getSlotInventory(slot.key);
    const optionSlots = buildOptionSlotCount(build);
    this._drawSubPanel(ctx, box.x, box.y, box.w, box.h, COL.panelBg, COL.frameInner);
    this._text(ctx, `${slot.label} ${required ? '[REQ]' : '[OPT]'}`, box.x + 6, box.y + 5, COL.gold, { font: F1B, maxW: 180 });
    if (vm.garageInspectorLocked) this._text(ctx, '[LOCKED]', box.x + box.w - 6, box.y + 5, COL.cyan, { align: 'right' });

    const mult = (vm.user && Number(vm.user.complexityMultiplier)) || 1;
    const toolPool = [...(vm.inventory || []), ...(vm.listedParts || [])];
    const checks = (def, action) => previewGarageActionQuestions(def.complexity, action, toolPool, mult);
    const repairPlan = (def, action, part) => previewRepairQuestionsForPart({
      complexity: def.complexity,
      action,
      inventory: toolPool,
      complexityMultiplier: mult,
      part,
    });
    const canRemove = !vm.garageSpace || Boolean(vm.garageSpace.canRemovePart);
    const blocked = { OCCUPIED: 'REMOVE INSTALLED FIRST', DUPLICATE: 'ALREADY INSTALLED', OPTIONS_FULL: 'OPTION SLOTS FULL', TRAILER: 'ONE TRAILER ONLY' };
    const clip = { x: box.x + 3, y: box.y + 16, w: box.w - 6, h: box.h - 19 };
    const w = clip.w - 8;

    /** One part with its buttons; returns the height used. */
    const card = (part, y, first, buttons) => {
      const def = PARTS_CATALOG[part.partId];
      const q = qualityOf(part.quality);
      const h = 42 + buttons.length * 19 + 2;
      this._drawSubPanel(ctx, clip.x + 1, y, w, h, part.broken ? '#361016' : COL.cardBg, part.broken ? COL.red : q.color);
      this._drawPartIconBox(ctx, clip.x + 5, y + 5, 24, def.id, part.broken ? COL.red : q.color, vm.assets);
      this._partText(ctx, def, part.quality, { x: clip.x + 36, y: y + 4, w: w - 40, status: part.broken ? `${q.label} • ${partDamageLabel(part)}` : `${q.label} QUALITY`, statusColor: part.broken ? '#ff8080' : q.color });
      const bounds = first ? { y: y - 12, h: h + 12 } : { y, h };
      buttons.forEach((b, i) => this._drawButton(ctx, { ...b, x: clip.x + 5, y: y + 43 + i * 19, w: w - 8, h: 17, focusId, clip, scrollKey: 'garageInspector', scrollBounds: bounds }));
      return h + 4;
    };

    this._scrollArea(ctx, 'garageInspector', clip, (top) => {
      let y = top + 2;
      this._text(ctx, slot.multi ? `INSTALLED (${installed.length}/${optionSlots} OPTION SLOTS)` : 'INSTALLED', clip.x + 3, y, COL.cyan);
      y += 12;
      installed.forEach((inst, idx) => {
        const def = PARTS_CATALOG[inst.partId];
        if (!def) return;
        const buttons = [];
        if (!viewOnly) {
          const hitched = vm.pitQuestionsLeft !== null && isTrailerDef(def);
          if (hitched) buttons.push({ id: `garage-insp-remove-${idx}`, label: 'TRAILER STAYS HITCHED', disabled: true });
          else buttons.push({ id: `garage-insp-remove-${idx}`, label: canRemove ? `REMOVE (${checks(def, 'remove')}Q CHECK)` : 'NO ROOM TO REMOVE', variant: canRemove ? 'danger' : 'secondary', onClick: () => vm.actions.removePart(slot.key, inst.uid) });
          if (inst.broken) buttons.push({ id: `garage-insp-repair-${idx}`, label: repairQuestionLabel(repairPlan(def, 'repair_installed', inst), { inPlace: true }), variant: 'gold', onClick: () => vm.actions.repairInstalledPart(slot.key, inst.uid) });
        }
        y += card(inst, y, idx === 0, buttons);
      });
      if (!installed.length) {
        this._drawSubPanel(ctx, clip.x + 1, y, w, 20, '#091129', required ? COL.red : '#2d4c94');
        const text = required ? `MISSING REQ: ${slot.label}` : slot.multi ? `No options installed (${optionSlots} slots).` : `Nothing installed in ${slot.label}.`;
        this._text(ctx, text, clip.x + 7, y + 7, required ? '#ff8c8c' : TEXT_DIM, { maxW: w - 12 });
        y += 24;
      }
      this._text(ctx, `COMPATIBLE INVENTORY (${inventory.length})`, clip.x + 3, y + 2, COL.gold);
      y += 14;
      inventory.forEach((part, idx) => {
        const def = PARTS_CATALOG[part.partId];
        if (!def) return;
        const buttons = [];
        if (!viewOnly) {
          const id = `garage-insp-inv-${idx}`;
          if (part.broken) buttons.push({ id, label: repairQuestionLabel(repairPlan(def, 'repair_inventory', part)), variant: 'gold', onClick: () => vm.actions.repairPart(part.uid) });
          else {
            const rules = checkPartInstall(def, build, part.quality);
            buttons.push({ id, label: rules.ok ? `INSTALL (${checks(def, 'install')}Q CHECK)` : (blocked[rules.code] || 'CANNOT INSTALL'), disabled: !rules.ok, onClick: () => vm.actions.installPart(slot.key, part.uid) });
          }
        }
        y += card(part, y, idx === 0, buttons);
      });
      if (!inventory.length) {
        this._drawSubPanel(ctx, clip.x + 1, y, w, 30, '#091129', '#243659');
        this._wrapped(ctx, vm.pitQuestionsLeft !== null ? 'No matching parts in your race inventory.' : 'No matching parts in inventory. Buy on Rainforest.com or strip a FaceSpace rig!', clip.x + 7, y + 6, w - 12, 10, 2, TEXT_DIM);
        y += 34;
      }
      return y - top + 2;
    });
  }

  // --- Shops ---------------------------------------------------------------
  /** Two-column scrolling card grid. `draw(item, i, x, y, w)`; cards off screen still take focus. */
  _shopGrid(ctx, key, clip, items, cardH, emptyText, draw) {
    const gap = 4;
    const w = Math.floor((clip.w - 7 - gap) / 2);
    this._scrollArea(ctx, key, clip, (top) => {
      if (!items.length) {
        this._wrapped(ctx, emptyText, clip.x + 30, clip.y + 40, clip.w - 60, 12, 4, TEXT_DIM);
        return 0;
      }
      items.forEach((item, i) => draw(item, i, clip.x + (i % 2) * (w + gap), top + Math.floor(i / 2) * (cardH + gap), w));
      return Math.ceil(items.length / 2) * (cardH + gap) - gap;
    });
  }

  _renderFaceSpace(ctx, vm, focusId) {
    const sp = vm.garageSpace;
    const roomy = sp && sp.free >= CHASSIS_GARAGE_SPACE;
    const buying = vm.fpActiveTab === 'BUY';
    this._screen(ctx, vm, focusId, {
      backId: 'fp-back-btn', onBack: vm.actions.closeShop, backLabel: vm.backIsTow ? 'TOW HOME' : 'BACK', title: 'FACEPLACE',
      titleStyle: { bg: '#132544', border: '#4d94ff', color: '#9ecbff' },
      right: [{ text: money(vm.money), style: GREEN }, sp && { text: `${sp.bays} BAY ${sp.used}/${sp.capacity}`, style: roomy ? BLUE : { bg: '#3a1a12', border: COL.orange, color: '#ffb36b' } }],
    });
    const tab = (i, label, key) => this._drawButton(ctx, { id: `fp-head-${i}`, x: 6 + i * 80, y: 25, w: 77, h: TAB_H, label, variant: vm.fpActiveTab === key ? 'active' : 'secondary', focusId, onClick: () => vm.actions.setFpTab(key) });
    tab(0, 'BUY BUILDS', 'BUY');
    tab(1, 'SELL ITEMS', 'SELL');
    if (vm.fpNotice) this._drawNoticeToast(ctx, vm.fpNotice, 168, 26, W - 174, 14);

    const clip = { x: 6, y: 45, w: W - 12, h: H - 51 };
    const cardH = buying ? 92 : 68;
    const hit = (y, h = cardH) => ({ focusId, clip, scrollKey: 'facespace', scrollBounds: { y, h } });
    if (buying) {
      this._shopGrid(ctx, 'facespace', clip, vm.fpListings || [], cardH, 'All builds sold! FaceSpace restocks when the day changes.', (l, i, x, y, w) => {
        const colorIdx = getBuildColorIdx(l.build);
        this._drawSubPanel(ctx, x, y, w, cardH, COL.cardBg, '#5f86c9');
        this._drawSubPanel(ctx, x + 4, y + 4, 50, 36, '#091129', (LIVERY_COLORS[colorIdx] || LIVERY_COLORS[0]).hex);
        vm.garage.drawChassisPreview(ctx, x + 5, y + 5, 48, 34, l.stats.body, colorIdx, l.stats.liftNorm);
        const tx = x + 58;
        const tw = w - 62;
        this._text(ctx, l.build.name, tx, y + 5, '#ffffff', { font: F1B, maxW: tw });
        this._text(ctx, money(l.price), tx, y + 16, COL.green, { font: F1B });
        this._text(ctx, `${CHASSIS_GARAGE_SPACE} SPACE`, x + w - 5, y + 16, TEXT_DIM, { align: 'right' });
        this._text(ctx, `${l.chassisName} (${qualityOf(l.build.chassisQuality).label})`, tx, y + 27, '#bcd4f2', { maxW: tw });
        const missing = l.stats.missingRequired ? l.stats.missingRequired.length : 0;
        const options = getInstalledPartsForSlot(l.build, 'options');
        this._text(ctx, `${l.stats.isRaceReady ? 'COMPLETE' : `MISSING ${missing}`} • ${REQUIRED_SLOTS.length - missing}/${REQUIRED_SLOTS.length} REQ • ${options.length}/${buildOptionSlotCount(l.build)} OPT`,
          x + 5, y + 44, l.stats.isRaceReady ? COL.green : '#ff8c8c', { maxW: w - 10 });
        const tiles = [...DISPLAY_REQUIRED_SLOTS.map((s) => getInstalledPartsForSlot(l.build, s.key)[0] || null), ...options];
        const max = Math.floor((w - 6) / 18);
        tiles.slice(0, max).forEach((inst, ti) => {
          const px = x + 4 + ti * 18;
          if (ti === max - 1 && tiles.length > max) this._drawPill(ctx, px, y + 54, 16, 16, `+${tiles.length - max + 1}`, BLUE);
          else this._drawPartIconBox(ctx, px, y + 54, 14, inst ? inst.partId : null, !inst || inst.broken ? COL.red : qualityOf(inst.quality).color, vm.assets);
        });
        this._drawButton(ctx, { id: `fp-grid-${i}`, x: x + 4, y: y + cardH - 19, w: w - 8, h: 16, label: 'INSPECT RIG', ...hit(y), onClick: () => vm.actions.inspectFaceSpaceListing(l) });
      });
      return;
    }

    const items = [
      ...(vm.listedBuilds || []).map((build) => ({ build, listed: true })),
      ...(vm.bareBuilds || []).map((build) => ({ build, listed: false })),
      ...(vm.listedParts || []).map((part) => ({ part, listed: true })),
      ...(vm.inventory || []).map((part) => ({ part, listed: false })),
    ];
    const empty = 'No spare parts or bare chassis to sell. Remove parts or break down a build in the Garage first!';
    this._shopGrid(ctx, 'facespace', clip, items, cardH, empty, (entry, i, x, y, w) => {
      const { build, part, listed } = entry;
      const button = (label, opts) => this._drawButton(ctx, { id: `fp-grid-${i}`, x: x + 4, y: y + cardH - 19, w: w - 8, h: 16, label, ...hit(y), ...opts });
      const queued = listed ? 'QUEUED • 50%/DAY' : '';
      if (build) {
        const ch = CHASSIS_CATALOG[build.chassisId];
        if (!ch) return;
        const q = qualityOf(build.chassisQuality);
        const price = getFaceSpaceChassisSellPrice(build.chassisId, build.chassisQuality || 'STANDARD');
        const colorIdx = getBuildColorIdx(build);
        const livery = LIVERY_COLORS[colorIdx] || LIVERY_COLORS[0];
        const keep = !listed && (vm.unlistedBuildCount || 0) <= 1;
        this._drawSubPanel(ctx, x, y, w, cardH, listed ? '#112a3d' : COL.cardBg, listed ? '#38d86b' : livery.hex);
        vm.garage.drawChassisPreview(ctx, x + 4, y + 4, 44, 34, ch.body, colorIdx, 0);
        const tx = x + 50;
        this._text(ctx, build.name || ch.name, tx, y + 5, '#ffffff', { font: F1B, maxW: w - 88 });
        this._text(ctx, `+$${price}`, x + w - 5, y + 5, COL.green, { align: 'right' });
        this._text(ctx, `${q.label} • ${queued || 'BARE CHASSIS'}`, tx, y + 16, q.color, { maxW: w - 54 });
        this._text(ctx, `${ch.name} • ${livery.name}`, tx, y + 27, '#bcd4f2', { maxW: w - 54 });
        this._text(ctx, `FREES ${CHASSIS_GARAGE_SPACE} SPACE`, tx, y + 37, TEXT_DIM, { maxW: w - 54 });
        button(listed ? 'CANCEL CHASSIS LISTING' : keep ? 'KEEP AT LEAST 1 BUILD' : `LIST CHASSIS (+$${price})`, {
          variant: listed ? 'danger' : 'secondary', disabled: keep, onClick: () => (listed ? vm.actions.cancelBuildSale(build) : vm.actions.listBuildForSale(build)),
        });
        return;
      }
      const def = PARTS_CATALOG[part.partId];
      if (!def) return;
      const q = qualityOf(part.quality);
      const price = getFaceSpaceSellPrice(part.partId, part.quality, part.broken);
      this._drawSubPanel(ctx, x, y, w, cardH, listed ? '#112a3d' : part.broken ? '#361016' : COL.cardBg, listed ? '#38d86b' : part.broken ? COL.red : '#5f86c9');
      this._drawPartIconBox(ctx, x + 4, y + 5, 24, def.id, q.color, vm.assets);
      this._text(ctx, `+$${price}`, x + w - 5, y + 5, COL.green, { align: 'right' });
      const status = [q.label, def.slot === 'tool' ? 'TOOL' : '', part.broken ? partDamageLabel(part) : '', queued].filter(Boolean).join(' • ');
      this._partText(ctx, def, part.quality, { x: x + 34, y: y + 5, w: w - 38, titleW: w - 74, status, statusColor: part.broken ? '#ff8080' : q.color });
      button(listed ? 'CANCEL LISTING' : `LIST ${def.slot === 'tool' ? 'TOOL' : 'PART'} (+$${price})`, {
        variant: listed ? 'danger' : 'secondary', onClick: () => (listed ? vm.actions.cancelPartSale(part, def) : vm.actions.listPartForSale(part, def)),
      });
    });
  }

  _renderRainforest(ctx, vm, focusId) {
    const shop = vm.shopProfile || {};
    this._screen(ctx, vm, focusId, {
      backId: 'rf-back-btn', onBack: vm.actions.closeShop, backLabel: vm.backIsTow ? 'TOW HOME' : 'BACK', title: shop.title || 'RAINFOREST.COM',
      titleStyle: { bg: '#2b1f0d', border: COL.orange, color: '#ffd175' }, right: [{ text: money(vm.money), style: GREEN }],
    });
    // Two rows of tabs, each wide enough for its label, spread over the full width.
    ctx.font = F1;
    [SHOP_CATEGORIES.slice(0, 6), SHOP_CATEGORIES.slice(6)].forEach((row, r) => {
      const widths = row.map((c) => ctx.measureText(c.label).width);
      const pad = (W - 12 - 3 * (row.length - 1) - widths.reduce((a, b) => a + b, 0)) / row.length;
      let x = 6;
      row.forEach((cat, i) => {
        const w = Math.floor(widths[i] + pad);
        this._drawButton(ctx, {
          id: `rf-cat-${r * 6 + i}`, x, y: 25 + r * 17, w, h: 15, label: cat.label,
          variant: vm.rfCategory === cat.id ? 'active' : 'secondary', focusId, onClick: () => vm.actions.setRfCategory(cat.id),
        });
        x += w + 3;
      });
    });

    const items = listShopItems(vm.rfCategory, vm.shopProfile);
    const mult = shop.priceMult || 1;
    const pending = Array.isArray(vm.pendingShipments) ? vm.pendingShipments : [];
    const infoY = 60;
    if (vm.rfNotice) this._drawNoticeToast(ctx, vm.rfNotice, 6, infoY - 1, W - 12, 13);
    else if (pending.length) {
      const when = `${MONTHS[pending[0].arriveMonth] || '???'} ${pending[0].arriveDay} 12PM`;
      this._drawNoticeToast(ctx, pending.length === 1 ? `1 ORDER IN TRANSIT · ARRIVES ${when}` : `${pending.length} ORDERS IN TRANSIT · NEXT ${when}`, 6, infoY - 1, W - 12, 13);
    } else {
      const sp = vm.garageSpace;
      this._text(ctx, `${items.length} ITEM${items.length === 1 ? '' : 'S'}`, 8, infoY + 2, COL.cyan);
      if (sp) this._text(ctx, `GARAGE ${sp.used}/${sp.capacity} (${sp.free} FREE)`, W / 2 - 20, infoY + 2, sp.used >= sp.capacity ? COL.orange : '#b8dcff', { align: 'center' });
      this._text(ctx, shop.instant ? `IN STOCK • ${Math.round(mult * 100)}% PRICE` : '2-DAY SHIPPING • LOW + STD', W - 8, infoY + 2, COL.gold, { align: 'right' });
    }

    const clip = { x: 6, y: 74, w: W - 12, h: H - 80 };
    const cardH = 70;
    this._shopGrid(ctx, 'rainforest', clip, items, cardH, 'Nothing in stock here.', (item, i, x, y, w) => {
      const btn = { id: `rf-grid-${i}`, x: x + 4, y: y + cardH - 19, w: w - 8, h: 16, focusId, clip, scrollKey: 'rainforest', scrollBounds: { y, h: cardH } };
      const tool = item.kind === 'tool';
      const buy = () => (tool ? vm.actions.buyRfTool(item.data) : vm.actions.buyRfPart(item.data, item.qualityId));
      if (y + cardH < clip.y || y > clip.y + clip.h) {
        this._registerHit({ ...btn, onClick: buy });
        return;
      }
      this._drawSubPanel(ctx, x, y, w, cardH, COL.cardBg, tool ? COL.gold : '#5f86c9');
      const tx = x + 34;
      const tw = w - 38;
      if (tool) {
        const sp = vm.garageSpace || { bays: 1, used: 0, capacity: GARAGE_BAY_CAPACITY };
        const maxed = item.data.id === 'garage_bay' && sp.bays >= MAX_GARAGE_BAYS;
        const price = getRainforestToolPrice(item.data, sp.bays);
        this._drawPartIconBox(ctx, x + 4, y + 5, 24, null, COL.gold, vm.assets, '+1B');
        this._text(ctx, `${item.data.name} UPGRADE`, tx, y + 5, '#ffffff', { font: F1B, maxW: tw });
        this._text(ctx, `+1 BAY (+${GARAGE_BAY_CAPACITY}) • OWNED ${sp.bays}/${MAX_GARAGE_BAYS}`, tx, y + 16, maxed ? TEXT_DIM : COL.gold, { maxW: tw });
        this._wrapped(ctx, item.data.description || '', tx, y + 27, tw, 9, 2, '#bcd4f2');
        this._drawButton(ctx, { ...btn, label: maxed ? 'MAX BAYS REACHED' : `BUY (${money(price)})`, disabled: maxed, onClick: buy });
        return;
      }
      const part = item.data;
      const q = qualityOf(item.qualityId);
      const price = Math.max(10, Math.round(getRainforestPrice(part.baseCost, item.qualityId || 'STANDARD') * mult / 10) * 10);
      const questions = getRequiredQuestions(part.complexity, false, false, (vm.user && Number(vm.user.complexityMultiplier)) || 1);
      this._drawPartIconBox(ctx, x + 4, y + 5, 24, part.id, q.color, vm.assets);
      this._partText(ctx, part, item.qualityId || 'STANDARD', {
        x: tx, y: y + 5, w: tw, statusColor: q.color,
        status: part.slot === 'tool' ? `TOOL • ${q.label} • ${PART_GARAGE_SPACE} SPACE` : `${part.required ? 'REQ' : 'OPT'} • ${q.label} • ${PART_GARAGE_SPACE} SPACE • ${questions}Q`,
      });
      this._drawButton(ctx, { ...btn, label: `BUY ${part.slot === 'tool' ? 'TOOL' : 'PART'} (${money(price)})`, onClick: buy });
    });
  }

  // --- Build menu, online menus --------------------------------------------
  _renderBuildMenu(ctx, vm, focusId) {
    this._screen(ctx, vm, focusId, {
      backId: 'build-back-btn', onBack: vm.actions.openMainMenu, title: 'BUILD MENU',
      right: [{ text: money(vm.money), style: GREEN }, vm.careerClock && { text: vm.careerClock, style: this._clockStyle(vm) }],
    });
    const locked = Boolean(vm.career && vm.career.softLocked);
    const lockText = 'LOCKED — RESET IN SETTINGS';
    const user = vm.user || {};
    const reward = [user.effectiveJobReward, user.jobReward].map(Number).find(Number.isFinite) ?? 25;
    const evening = !vm.careerBeforeEvening;
    const fired = vm.hasJob === false;
    const jobText = locked ? lockText : evening ? 'CLOSED AFTER 6PM — END THE DAY'
      : fired ? 'FIRED! ANSWER 5 IN A ROW TO GET HIRED' : `ANSWER QUIZ QUESTIONS • +${money(reward)} EACH`;
    const cards = [
      ['GARAGE', 'garage', locked ? lockText : 'INSPECT, INSTALL & REPAIR PARTS', locked, vm.actions.openGarageFromBuild],
      ['PRACTICE', 'practice', vm.legalRaceBuildCount > 0 ? 'CANYON RALLYCROSS • FREE RUN' : 'NO RACE-READY VEHICLES', !vm.legalRaceBuildCount, vm.actions.startPractice],
      [locked ? 'JOB LOCKED' : fired ? 'FIND NEW JOB' : 'JOB', 'job', jobText, locked || evening, vm.actions.openJob],
      ['FACEPLACE', 'facespace', locked ? lockText : 'USED RIGS • SALES ON DAY CHANGE', locked, vm.actions.openFaceSpaceFromBuild],
      ['RAINFOREST.COM', 'rainforest', locked ? lockText : 'NEW PARTS • 2-DAY SHIPPING', locked, vm.actions.openRainforestFromBuild],
    ];
    cards.forEach(([label, icon, sub, disabled, onClick], i) => {
      const top = i < 2;
      const w = top ? 191 : 126;
      const x = top ? 6 + i * 197 : 6 + (i - 2) * 131;
      const y = top ? 28 : 162;
      this._drawButton(ctx, { id: `build-mode-${i}`, x, y, w, h: 130, disabled, focusId, onClick: disabled ? null : onClick });
      ctx.save();
      if (disabled) ctx.globalAlpha = 0.5;
      this._drawMenuIcon(ctx, icon, x + w / 2, y + 34, 36);
      ctx.restore();
      ctx.font = F2;
      const big = ctx.measureText(label).width <= w - 10;
      this._text(ctx, label, x + w / 2, y + 74, disabled ? TEXT_DIM : '#ffffff', { font: big ? F2 : F1B, align: 'center', base: 'middle', maxW: w - 8 });
      ctx.font = F1;
      this._wrapLines(ctx, sub, w - 14).slice(0, 3).forEach((l, li) => this._text(ctx, l, x + w / 2, y + 92 + li * 11, disabled ? '#ff9c9c' : TEXT_SOFT, { align: 'center' }));
    });
  }

  _scopeTag(vm) {
    return vm.onlineScope === 'local' ? { text: 'LOCAL CLASS', style: GOLD } : { text: 'GLOBAL', style: BLUE };
  }

  _renderOnlineSingleMenu(ctx, vm, focusId) {
    const maps = vm.onlineSingleMaps || MAPS;
    const local = vm.onlineScope === 'local';
    this._screen(ctx, vm, focusId, {
      backId: 'online-single-back-btn', onBack: vm.actions.backFromOnlineMenu, title: 'ONLINE CONTEST',
      titleStyle: { bg: '#0c2438', border: COL.cyan, color: COL.cyan }, right: [{ text: money(vm.money), style: GREEN }, this._scopeTag(vm)],
    });
    this._drawSubPanel(ctx, 6, 26, W - 12, 42, '#0c1836', '#2d4c94');
    [
      ['FORMAT', `1 RACE • ${RACE_GRID_SIZE}-PLAYER GRID`, '#ffffff'], ['TRACKS', `RANDOM BLUE SQUARE (${maps.length})`, COL.cyan],
      ['VEHICLES', 'ANY RACE-READY BUILD', COL.gold], ['STAKES', 'NO ENTRY FEE / PAYOUT', COL.green],
    ].forEach(([label, value, color], i) => {
      const x = 12 + (i % 2) * 190;
      const y = 33 + Math.floor(i / 2) * 17;
      this._text(ctx, label, x, y, TEXT_DIM);
      this._text(ctx, value, x + 52, y, color, { maxW: 132 });
    });
    this._mapCards(ctx, maps, { y: 72, h: 62, color: COL.cyan, label: (m, i) => `#${i + 1} • ${m.laps || 3} LAPS` });
    this._drawPill(ctx, 6, 204, W - 12, 14, local ? 'MATCHES ONLY STUDENTS IN YOUR ACTIVE FORMBAR CLASS' : 'MATCHES ANY PLAYER ONLINE ACROSS ALL CLASSES', local ? GOLD : BLUE);
    this._text(ctx, '15S COUNTDOWN AT 2+ PLAYERS • AI BOTS FILL OPEN SLOTS', W / 2, 224, TEXT_DIM, { align: 'center' });
    const status = this._raceWarning(vm, 0);
    this._legalStrip(ctx, vm, 236, status.text);
    this._buttonRow(ctx, 270, [{ id: 'online-single-start-btn', label: 'PLAY ONLINE', font: F2B, disabled: !status.ok, onClick: vm.actions.joinOnlineSingle }], focusId, { w: 210, h: 22 });
  }

  _renderOnlineTournamentMenu(ctx, vm, focusId) {
    const custom = vm.onlineTournTab === 'CREATE_CUSTOM';
    const tabs = () => [['JOIN_ANY', 'JOIN ANY ELIGIBLE'], ['CREATE_CUSTOM', 'CREATE CUSTOM']].forEach(([key, label], i) => this._drawButton(ctx, {
      id: `online-tourn-tab-${i}`, x: 6 + i * 196, y: 25, w: 192, h: 16, label, variant: custom === (i === 1) ? 'active' : 'secondary', focusId, onClick: () => vm.actions.setOnlineTournTab(key),
    }));
    const anyLegal = this._raceWarning(vm, 0);

    if (custom) {
      const cls = getCupClassById(vm.selectedOnlineClassId || 'STANDARD');
      const builds = vm.getLegalBuildsForClass ? vm.getLegalBuildsForClass(cls.id) : [];
      const none = anyLegal.ok && !builds.length ? `No legal vehicles for ${cls.fullLabel} (max ${cls.label} quality parts online).` : '';
      this._raceSetup(ctx, vm, focusId, {
        prefix: 'online-tourn', title: 'ONLINE TOURNAMENT', cupId: vm.selectedOnlineCupId || 'blue-square', classId: cls.id, maps: vm.onlineCupMaps,
        onBack: vm.actions.backFromOnlineMenu, scope: this._scopeTag(vm), tabs, free: true, fee: () => 0, prize: () => 0,
        mapLabel: (i, laps) => `RD ${i + 1} • ${laps} LAPS`,
        onCup: (id) => vm.actions.selectOnlineCup(id),
        onClass: (id) => vm.actions.selectOnlineClass(id),
        status: { ok: builds.length > 0, text: anyLegal.text || none },
        strip: { builds, label: `${cls.label} RIGS` },
        startLabel: 'CREATE LOBBY', onStart: vm.actions.joinOnlineTournament,
      });
      return;
    }

    this._screen(ctx, vm, focusId, {
      backId: 'online-tourn-back-btn', onBack: vm.actions.backFromOnlineMenu, title: 'ONLINE TOURNAMENT',
      right: [{ text: money(vm.money), style: GREEN }, this._scopeTag(vm)],
    });
    tabs();
    const legalFor = (id) => (vm.getLegalBuildCountForClass ? vm.getLegalBuildCountForClass(id) : 0);
    CUP_CLASS_LIST.forEach((cls, i) => {
      const x = 6 + i * 131;
      const n = legalFor(cls.id);
      this._drawSubPanel(ctx, x, 45, 126, 38, n ? '#0c1c3a' : '#261018', n ? cls.color : '#6e2b36');
      this._text(ctx, cls.fullLabel, x + 63, 49, cls.color, { font: F1B, align: 'center' });
      this._text(ctx, cls.id === 'HIGH' ? 'ANY PART QUALITY' : `MAX ${cls.label} PARTS`, x + 63, 60, TEXT_SOFT, { align: 'center' });
      this._text(ctx, n ? `${n} LEGAL VEHICLE${n === 1 ? '' : 'S'}` : 'NO LEGAL VEHICLES', x + 63, 71, n ? COL.green : '#ff9c9c', { align: 'center' });
    });

    const lobbies = Array.isArray(vm.onlineOpenLobbies) ? vm.onlineOpenLobbies : [];
    this._drawSubPanel(ctx, 6, 87, W - 12, 145, '#091430', COL.cyan);
    this._text(ctx, `OPEN ${vm.onlineScope === 'local' ? 'LOCAL CLASS' : 'GLOBAL'} LOBBIES (${lobbies.length})`, 12, 92, COL.cyan, { font: F1B });
    this._text(ctx, 'AUTO-MATCHES A LEGAL GARAGE CAR TO AN OPEN LOBBY', 12, 103, TEXT_DIM);
    if (!lobbies.length) {
      this._drawSubPanel(ctx, 12, 116, W - 24, 110, '#0c1633', '#2b4570');
      this._text(ctx, 'NO OPEN LOBBIES', W / 2, 140, COL.gold, { font: F2, align: 'center' });
      ctx.font = F1;
      this._wrapLines(ctx, 'Press JOIN ANY to wait and auto-join the next open lobby, or switch to CREATE CUSTOM.', 300)
        .forEach((l, i) => this._text(ctx, l, W / 2, 166 + i * 12, TEXT_SOFT, { align: 'center' }));
    }
    lobbies.slice(0, 5).forEach((lob, i) => {
      const cup = getCupById(lob.cupId);
      const cls = getCupClassById(lob.classId);
      const ok = legalFor(cls.id) > 0;
      const id = `online-open-lobby-${i}`;
      const lit = ok && this._isHovered(id);
      const y = 115 + i * 23;
      this._drawSubPanel(ctx, 11, y, W - 22, 21, lit ? '#1a3566' : ok ? '#0e1d3f' : '#241118', lit ? COL.gold : ok ? cup.color : '#6e2b36');
      this._drawCupSymbol(ctx, 23, y + 10.5, 11, cup);
      this._text(ctx, `${cup.shortName} • ${cls.fullLabel}`, 33, y + 10.5, '#ffffff', { base: 'middle', maxW: 158 });
      this._text(ctx, `${lob.playerCount}/${lob.maxPlayers} PLAYERS`, 196, y + 10.5, COL.cyan, { base: 'middle' });
      this._text(ctx, ok ? 'JOIN FREE' : `NO ${cls.label} LEGAL CAR`, W - 17, y + 10.5, ok ? COL.green : '#ff9c9c', { align: 'right', base: 'middle', maxW: 110 });
      if (ok) this._registerHit({ id, x: 11, y, w: W - 22, h: 21, onClick: () => vm.actions.joinSpecificOnlineLobby(cup.id, cls.id) });
    });
    this._legalStrip(ctx, vm, 236, anyLegal.text);
    this._buttonRow(ctx, 270, [{ id: 'online-tourn-join-any-btn', label: 'JOIN ANY', font: F2B, disabled: !anyLegal.ok, onClick: vm.actions.joinOnlineAnyTournament }], focusId, { w: 210, h: 22 });
  }

  _renderOnlineLobby(ctx, vm, focusId) {
    const lobby = vm.onlineLobby || { status: 'CONNECTING', message: 'CONNECTING TO SERVER...', mode: 'single' };
    const tourn = lobby.mode === 'tournament';
    const any = Boolean(lobby.anyEligible || lobby.status === 'SEARCHING_ANY');
    const cls = getCupClassById(lobby.classId || 'STANDARD');
    const cup = getCupById(lobby.cupId || 'blue-square');
    const slots = lobby.maxPlayers || RACE_GRID_SIZE;
    const title = any ? 'ONLINE TOURNAMENT • ANY ELIGIBLE'
      : tourn ? `ONLINE ${lobby.cupName || cup.shortName} • ${lobby.classLabel || cls.fullLabel}` : 'ONLINE CONTEST';
    this._drawFrame(ctx, 1, 1, W - 2, H - 2);
    this._drawButton(ctx, { id: 'online-lobby-back-btn', x: 6, y: 6, w: 38, h: TAB_H, label: 'BACK', variant: 'danger', focusId, onClick: vm.actions.cancelOnline });
    this._tag(ctx, 48, 6, TAB_H, title, tourn ? GOLD : BLUE, { font: F1B, maxW: W - 54 });

    const error = Boolean(lobby.error);
    const waiting = lobby.status === 'LOOKING_FOR_MORE';
    const color = error ? '#ff9c9c' : waiting ? COL.green : COL.cyan;
    this._drawSubPanel(ctx, 6, 27, W - 12, 60, error ? '#3b1016' : waiting ? '#0d261c' : '#091430', error ? COL.red : color);
    const dots = '.'.repeat(1 + (Math.floor(this._animTime * 2.2) % 3));
    const text = error ? String(lobby.error) : `${(lobby.message || 'SEARCHING FOR PLAYER').replace(/\.+$/, '')}${dots}`;
    ctx.font = F2;
    const big = ctx.measureText(text).width <= W - 30;
    ctx.font = big ? F2 : F1B;
    const lines = big ? [text] : this._wrapLines(ctx, text, W - 30).slice(0, error ? 4 : 1);
    lines.forEach((l, i) => this._text(ctx, l, W / 2, 33 + i * 11, color, { font: big ? F2 : F1B, align: 'center' }));
    if (!error) {
      const scope = lobby.onlineClassOnly || lobby.scope === 'local' ? 'LOCAL CLASS' : 'GLOBAL';
      this._text(ctx, any ? `${scope} • JOINS THE FIRST LOBBY YOUR GARAGE IS LEGAL FOR` : `${lobby.playerCount || 0} / ${slots} PLAYERS • ${scope} • FREE ENTRY`, W / 2, 53, '#ffffff', { align: 'center', maxW: W - 24 });
      const left = vm.onlineRemainingSec;
      if (waiting && left != null) {
        this._bar(ctx, 14, 65, W - 28, 6, left / 15, left <= 3.5 ? COL.gold : COL.green);
        this._text(ctx, `STARTING IN ${Math.ceil(left)}S (RESETS WHEN A PLAYER JOINS)`, W / 2, 75, '#ffffff', { align: 'center' });
      } else if (!any) this._text(ctx, `${tourn ? `${cls.label} ` : 'RANDOM BLUE SQUARE TRACK • '}BOTS FILL OPEN SLOTS`, W / 2, 68, TEXT_DIM, { align: 'center' });
    }

    const step = Math.min(30, Math.floor(203 / slots));
    for (let i = 0; i < slots; i++) {
      const y = 91 + i * step;
      const h = step - 2;
      const mid = y + h / 2;
      const p = (lobby.players || [])[i];
      this._drawSubPanel(ctx, 6, y, W - 12, h, p ? '#0f1f44' : '#081024', p ? COL.cyan : '#223561');
      if (p) {
        this._text(ctx, `P${i + 1}`, 12, mid, COL.gold, { font: F1B, base: 'middle' });
        if (vm.garage) vm.garage.drawVehiclePreviewByRgb(ctx, 28, y + 1, 32, h - 2, p.body || 'suv', p.color, p.liftNorm || 0);
        this._text(ctx, String(p.username || 'PLAYER').toUpperCase(), 66, mid, COL.text, { font: F1B, base: 'middle', maxW: 140 });
        this._text(ctx, `${p.buildName || 'CUSTOM RIG'} (${p.chassisName || 'SUV'})`, W - 12, mid, COL.cyan, { align: 'right', base: 'middle', maxW: 176 });
      } else {
        this._text(ctx, `SLOT ${i + 1}`, 12, mid, TEXT_DIM, { base: 'middle' });
        this._text(ctx, waiting ? 'WAITING FOR PLAYER (AI BOT FILL)' : 'SEARCHING...', W - 12, mid, TEXT_DIM, { align: 'right', base: 'middle' });
      }
    }
  }

  _renderOnlineModeModal(ctx, vm, focusId) {
    this._shade(ctx);
    const modal = vm.onlineModeModal || {};
    const options = Array.isArray(modal.options) ? modal.options : [];
    const rows = Math.max(1, Math.ceil(options.length / 2));
    const { x, y } = this._centerFrame(ctx, 320, 34 + rows * 40 + 30);
    this._text(ctx, modal.title || 'PLAY ONLINE', W / 2, y + 9, COL.cyan, { font: F2, align: 'center' });
    options.forEach((opt, i) => this._drawButton(ctx, {
      id: `online-mode-${i}`, x: x + 10 + (i % 2) * 152, y: y + 32 + Math.floor(i / 2) * 40, w: 148, h: 36, label: opt.label, font: F1B,
      disabled: Boolean(opt.disabled), focusId, onClick: opt.disabled ? null : () => vm.actions.selectOnlineMode(i),
    }));
    this._drawButton(ctx, { id: 'online-mode-back-btn', x: x + 10, y: y + 35 + rows * 40, w: 300, label: 'BACK', variant: 'danger', focusId, onClick: vm.actions.closeOnlineMode });
  }

  _renderPracticeCustomMapModal(ctx, vm, focusId) {
    this._shade(ctx);
    const modal = vm.practiceCustomMapModal || {};
    const maps = Array.isArray(modal.maps) ? modal.maps : [];
    const { x, y } = this._centerFrame(ctx, 330, 280);
    this._text(ctx, 'CUSTOM PRACTICE MAPS', W / 2, y + 8, COL.cyan, { font: F2, align: 'center', maxW: 316 });
    this._text(ctx, `SELECT A CUSTOM TRACK • ${modal.weatherLabel || 'CLEAR'}`, W / 2, y + 28, TEXT_DIM, { align: 'center' });
    this._drawSubPanel(ctx, x + 8, y + 40, 314, 198, '#070f24', '#2b4478');
    const clip = { x: x + 11, y: y + 43, w: 308, h: 192 };
    const note = modal.loading ? ['LOADING CUSTOM MAPS...', COL.gold]
      : modal.error && !maps.length ? [String(modal.error).toUpperCase(), '#ff8080']
        : !maps.length ? ['NO CUSTOM MAPS FOUND. ADD TRACK FOLDERS TO custom-maps/', TEXT_DIM] : null;
    if (note) {
      ctx.font = F1;
      this._wrapLines(ctx, note[0], 280).forEach((l, i) => this._text(ctx, l, W / 2, y + 126 + i * 12, note[1], { align: 'center' }));
    } else {
      this._scrollArea(ctx, 'practiceCustomMaps', clip, (top) => {
        maps.forEach((m, i) => {
          const by = top + i * 33;
          this._drawButton(ctx, {
            id: `practice-custom-map-${i}`, x: clip.x, y: by, w: clip.w - 7, h: 30, label: String(m.name || m.id || 'CUSTOM MAP').toUpperCase(), font: F1B,
            sub: `${String(m.badge || 'CUSTOM TRACK').toUpperCase()} • ${m.size || 1024}PX • ${m.id}`, disabled: Boolean(modal.selecting), focusId,
            clip, scrollKey: 'practiceCustomMaps', scrollBounds: { y: by, h: 30 }, onClick: () => vm.actions.selectPracticeCustomMap(i),
          });
        });
        return maps.length * 33;
      });
    }
    if (modal.selecting) this._text(ctx, 'LOADING TRACK DATA...', W / 2, y + 242, COL.gold, { align: 'center' });
    else if (modal.error && maps.length) this._text(ctx, String(modal.error).toUpperCase(), W / 2, y + 242, '#ff8080', { align: 'center', maxW: 310 });
    this._buttonRow(ctx, y + 254, [{ id: 'practice-custom-map-back-btn', label: 'BACK', variant: 'danger', disabled: Boolean(modal.selecting), onClick: vm.actions.closePracticeCustomMap }], focusId, { w: 160 });
  }

  // --- Office: dock, ledger, trophy room, calendar --------------------------
  _renderDock(ctx, vm, focusId) {
    const dock = vm.dock || { title: 'DOCK', containers: [], items: [], cols: 6, action: null };
    const containers = dock.containers || [];
    const items = dock.items || [];
    const cols = dock.cols || 6;
    this._screen(ctx, vm, focusId, {
      backId: 'dock-back', onBack: vm.actions.closeDock, backLabel: vm.backIsTow ? 'TOW HOME' : 'BACK', title: dock.title || 'DOCK',
      right: [{ text: money(vm.money), style: GREEN }],
    });

    const inspectY = 200;
    const step = Math.min(22, Math.floor((inspectY - 30) / Math.max(1, containers.length)));
    containers.forEach((c, i) => {
      const id = `inv-list-${i}`;
      const y = 26 + i * step;
      const h = step - 2;
      const on = (c.key && c.key === dock.selectedKey) || focusId === id;
      this._drawButton(ctx, { id, x: 6, y, w: 142, h, variant: on ? 'active' : 'secondary', focusId, onClick: () => vm.actions.invList(i) });
      const detail = String(c.detail || '');
      ctx.font = F1;
      const dw = Math.min(70, ctx.measureText(detail).width);
      this._text(ctx, c.name, 11, y + h / 2, '#ffffff', { base: 'middle', maxW: 128 - dw });
      this._text(ctx, detail, 143, y + h / 2, '#ffe8a3', { align: 'right', base: 'middle', maxW: 70 });
    });

    const at = (prefix, list) => (String(focusId || '').startsWith(prefix) ? list[Number(String(focusId).slice(prefix.length))] : null);
    const subject = focusId === 'inv-act' && dock.action ? dock.action : at('inv-grid-', items) || at('inv-list-', containers) || containers[0];
    this._drawSubPanel(ctx, 6, inspectY, 142, 94, '#091129', '#2d4c94');
    ctx.font = F1;
    const room = dock.action ? 6 : 8;
    const lines = ((subject && subject.inspect) || []).flatMap((l, i) => this._wrapLines(ctx, String(l), 130).map((t) => [t, i])).slice(0, room);
    lines.forEach(([t, i], n) => this._text(ctx, t, 12, inspectY + 6 + n * 11, i ? TEXT_SOFT : COL.gold));
    if (dock.action) {
      this._drawButton(ctx, {
        id: 'inv-act', x: 10, y: inspectY + 73, w: 134, h: 17, label: dock.action.label || 'TRADE UP', variant: dock.action.enabled ? 'gold' : 'secondary',
        disabled: !dock.action.enabled, focusId, onClick: dock.action.enabled ? vm.actions.confirmTrade : null,
      });
    }

    this._drawSubPanel(ctx, 152, 26, W - 158, 268, '#060d1c', '#2d4c94');
    const clip = { x: 155, y: 29, w: W - 164, h: 262 };
    const gap = 2;
    const cell = Math.floor((clip.w - 6 - gap * (cols - 1)) / cols);
    const cellH = 52;
    if (!items.length) {
      ctx.font = F1;
      this._wrapLines(ctx, dock.emptyText || 'NO PARTS', 180).forEach((l, i) => this._text(ctx, l, clip.x + clip.w / 2, 140 + i * 12, TEXT_DIM, { align: 'center' }));
    }
    const greenDock = dock.kind === 'repair' || dock.kind === 'trade'; // gold means HIGH quality there
    this._scrollArea(ctx, 'inventory', clip, (top) => {
      items.forEach((item, i) => {
        const id = `inv-grid-${i}`;
        const x = clip.x + (i % cols) * (cell + gap);
        const y = top + Math.floor(i / cols) * (cellH + gap);
        this._registerHit({ id, x, y, w: cell, h: cellH, clip, scrollKey: 'inventory', scrollBounds: { y, h: cellH }, onClick: () => vm.actions.invGrid(i) });
        if (y + cellH < clip.y || y > clip.y + clip.h) return;
        const focused = this._isFocused(id, focusId) || this._isHovered(id);
        const mark = focused ? (greenDock ? COL.green : COL.gold) : null;
        const border = item.broken ? COL.red : qualityOf(item.quality).color || COL.cardBorder;
        this._box(ctx, x, y, cell, 32, focused ? '#24407e' : '#0b1426', mark || (item.highlight ? COL.green : border), focused || item.highlight ? 2 : 1);
        const icon = item.partId ? this._icon(item.partId, 24, vm.assets) : null;
        if (item.body && vm.garage) vm.garage.drawChassisPreview(ctx, x + 2, y + 1, cell - 4, 30, item.body, item.colorIdx || 0, 0);
        else if (icon) ctx.drawImage(icon.img, icon.sx, icon.sy, 24, 24, x + Math.round((cell - 24) / 2), y + 4, 24, 24);
        else if (item.kind === 'crate' || item.kind === 'chassis') this._text(ctx, item.kind === 'crate' ? 'CRATE' : 'CHS', x + cell / 2, y + 16, TEXT_DIM, { align: 'center', base: 'middle' });
        if (item.liveryHex) {
          ctx.fillStyle = item.liveryHex;
          ctx.fillRect(x + 3, y + 27, cell - 6, 2);
        }
        if (item.highlight) {
          ctx.fillStyle = COL.green;
          ctx.fillRect(x + cell - 6, y, 6, 6);
        }
        if (item.locked) {
          ctx.fillStyle = 'rgba(6, 13, 28, 0.6)';
          ctx.fillRect(x + 1, y + 1, cell - 2, 30);
          this._text(ctx, 'LOCKED', x + cell / 2, y + 16, '#ffffff', { align: 'center', base: 'middle' });
        }
        ctx.font = F1;
        const name = this._wrapLines(ctx, item.name || 'PART', cell);
        name.slice(0, 2).forEach((l, n) => this._text(ctx, n === 1 && name.length > 2 ? `${l}…` : l, x + cell / 2, y + 34 + n * 9, mark || TEXT_SOFT, { align: 'center', maxW: cell }));
      });
      return Math.ceil(items.length / cols) * (cellH + gap);
    });
  }

  /** Focusable list row background with a colour stripe; null when it is scrolled out of view. */
  _listRow(ctx, { id, clip, scrollKey, y, h, odd, stripe, focusId, onClick }) {
    this._registerHit({ id, x: clip.x, y, w: clip.w - 7, h: h - 1, clip, scrollKey, onClick });
    if (y + h < clip.y || y > clip.y + clip.h) return false;
    const focused = this._isFocused(id, focusId);
    const bg = focused ? '#24407e' : this._isHovered(id) ? '#1b3063' : odd ? '#0c1633' : '#101d42';
    this._box(ctx, clip.x, y, clip.w - 7, h - 1, bg, focused ? COL.gold : bg);
    ctx.fillStyle = stripe;
    ctx.fillRect(clip.x + 1, y + 1, 2, h - 3);
    return true;
  }

  _renderLedger(ctx, vm, focusId) {
    const view = vm.ledgerView || { chips: [], rows: [], loading: true };
    const totals = view.totals || { net: 0, grossIn: 0, out: 0, perCategory: [] };
    this._screen(ctx, vm, focusId, {
      backId: 'ledger-back-btn', onBack: vm.actions.closeLedger, title: 'LEDGER',
      right: [{ text: money(vm.money), style: GREEN }, vm.careerClock && { text: vm.careerClock, style: this._clockStyle(vm) }],
    });
    (view.chips || []).forEach((chip, i) => this._drawButton(ctx, {
      id: `ledger-chip-${i}`, x: 6 + (i % 4) * 98, y: 25 + Math.floor(i / 4) * 17, w: 94, h: 15, label: chip.label, variant: chip.active ? 'active' : 'secondary',
      swatchColor: chip.id === 'ALL' ? null : chip.active ? chip.color : '#3a4660', focusId, onClick: () => vm.actions.toggleLedgerChip(i),
    }));

    const abs = (n) => money(Math.abs(Math.round(Number(n) || 0)));
    const signed = (n) => `${n < 0 ? '-' : n > 0 ? '+' : ''}${abs(n)}`;
    const top = 61;
    this._drawSubPanel(ctx, 6, top, 126, H - 6 - top);
    this._text(ctx, 'NET TOTAL', 12, top + 6, TEXT_DIM);
    ctx.font = F2;
    const net = signed(totals.net);
    this._text(ctx, net, 12, top + 18, totals.net < 0 ? '#ff8080' : COL.green, { font: ctx.measureText(net).width <= 114 ? F2 : F1B });
    this._text(ctx, 'GROSS IN', 12, top + 40, COL.text);
    this._text(ctx, `+${abs(totals.grossIn)}`, 126, top + 40, COL.green, { align: 'right' });
    this._text(ctx, 'OUT', 12, top + 51, COL.text);
    this._text(ctx, `-${abs(totals.out)}`, 126, top + 51, COL.orange, { align: 'right' });
    ctx.fillStyle = '#2d4c94';
    ctx.fillRect(12, top + 63, 114, 1);
    const cats = totals.perCategory || [];
    if (!cats.length) this._text(ctx, 'NONE SELECTED', 12, top + 70, TEXT_DIM);
    cats.forEach((c, i) => {
      const y = top + 68 + i * 23;
      ctx.fillStyle = c.color;
      ctx.fillRect(12, y + 1, 5, 5);
      this._text(ctx, c.label, 21, y, COL.text);
      this._text(ctx, `${c.count} ITEM${c.count === 1 ? '' : 'S'}`, 21, y + 10, TEXT_DIM);
      this._text(ctx, signed(c.net), 126, y + 10, c.net < 0 ? COL.orange : c.net > 0 ? COL.green : TEXT_DIM, { align: 'right' });
    });

    this._drawSubPanel(ctx, 136, top, W - 142, H - 6 - top);
    const clip = { x: 138, y: top + 2, w: W - 146, h: H - 10 - top };
    const rows = view.rows || [];
    if (!rows.length) {
      const msg = view.error || (view.loading ? 'LOADING...' : cats.length ? 'NO TRANSACTIONS' : 'SELECT A CATEGORY ABOVE');
      ctx.font = F1;
      this._wrapLines(ctx, msg, 220).forEach((l, i) => this._text(ctx, l, clip.x + clip.w / 2, top + 60 + i * 12, view.error ? '#ff8080' : TEXT_DIM, { align: 'center' }));
    }
    const rowH = 23;
    this._scrollArea(ctx, 'ledger', clip, (t) => {
      rows.forEach((row, i) => {
        const y = t + i * rowH;
        if (!this._listRow(ctx, { id: `ledger-row-${i}`, clip, scrollKey: 'ledger', y, h: rowH, odd: i & 1, stripe: row.color, focusId, onClick: () => vm.actions.focusLedgerRow(i) })) return;
        const right = clip.x + clip.w - 11;
        this._text(ctx, row.amountText, right, y + 3, row.amount < 0 ? COL.orange : row.amount > 0 ? COL.green : TEXT_DIM, { font: F1B, align: 'right' });
        this._text(ctx, row.label, clip.x + 6, y + 3, COL.text, { maxW: right - clip.x - 12 - ctx.measureText(row.amountText).width });
        this._text(ctx, row.date, clip.x + 6, y + 13, TEXT_DIM);
        this._text(ctx, row.categoryLabel, right, y + 13, row.color, { align: 'right' });
      });
      if (view.truncated && rows.length) this._text(ctx, `SHOWING NEWEST ${rows.length} OF ${view.totalCount}`, clip.x + clip.w / 2, t + rows.length * rowH + 4, TEXT_DIM, { align: 'center' });
      return rows.length * rowH + (view.truncated ? 16 : 0);
    });
  }

  _renderTrophyRoom(ctx, vm, focusId) {
    const view = vm.trophyRoomView || { cups: [], stats: [], rows: [], loading: true };
    this._screen(ctx, vm, focusId, {
      backId: 'trophy-back-btn', onBack: vm.actions.closeTrophyRoom, title: 'TROPHY ROOM',
      right: [vm.careerClock && { text: vm.careerClock, style: this._clockStyle(vm) }],
    });
    const cups = view.cups || [];
    const cw = Math.floor((W - 12 - 4 * (cups.length - 1)) / Math.max(1, cups.length));
    cups.forEach((entry, i) => {
      const { cup } = entry;
      const x = 6 + i * (cw + 4);
      const mid = x + cw / 2;
      this._drawSubPanel(ctx, x, 26, cw, 112, entry.won ? '#101d42' : COL.panelBg, entry.won ? cup.color : COL.frameInner);
      this._drawCupSymbol(ctx, x + 9, 35, 9, cup);
      this._text(ctx, cup.shortName || cup.name, x + 16, 31, entry.won ? cup.color : TEXT_DIM, { maxW: cw - 18 });
      ctx.fillStyle = entry.won ? '#1b3063' : '#0a1229';
      ctx.fillRect(Math.round(mid - 32), 112, 64, 4);
      const img = this._bigTrophyImgs[entry.metal];
      if (imageReady(img)) {
        ctx.save();
        if (!entry.won) ctx.globalAlpha = 0.18;
        ctx.drawImage(img, Math.round(mid - 28), 42);
        ctx.restore();
      }
      if (!entry.won) this._text(ctx, 'NOT WON YET', mid, 78, TEXT_DIM, { align: 'center', base: 'middle' });
      const classes = entry.classes || [];
      const parts = classes.map((c) => [`${c.label[0]}×${c.count}`, c.count > 0 ? c.color : '#5d6f94']);
      parts.forEach(([t, color], n) => this._text(ctx, t, x + (cw * (n + 0.5)) / parts.length, 123, color, { align: 'center' }));
    });

    const stats = view.stats || [];
    const sw = Math.floor((W - 12 - 4 * (stats.length - 1)) / Math.max(1, stats.length));
    stats.forEach((st, i) => {
      const x = 6 + i * (sw + 4);
      this._drawSubPanel(ctx, x, 142, sw, 44);
      const value = view.loading && !view.error && !st.value ? '…' : st.value.toLocaleString();
      this._text(ctx, value, x + sw / 2, 146, st.value > 0 ? COL.gold : TEXT_DIM, { font: F2, align: 'center' });
      ctx.font = F1;
      this._wrapLines(ctx, st.label, sw - 4).slice(0, 2).forEach((l, n) => this._text(ctx, l, x + sw / 2, 165 + n * 10, COL.text, { align: 'center', maxW: sw - 4 }));
    });

    this._drawSubPanel(ctx, 6, 190, W - 12, 104);
    this._text(ctx, 'CONTEST WINS', 12, 195, COL.gold);
    this._text(ctx, 'PRIZE', W - 19, 195, COL.gold, { align: 'right' });
    const clip = { x: 9, y: 205, w: W - 18, h: 86 };
    const rows = view.rows || [];
    if (!rows.length) this._text(ctx, view.error || (view.loading ? 'LOADING...' : 'NO CONTEST WINS YET'), W / 2, 240, view.error ? '#ff8080' : TEXT_DIM, { align: 'center', maxW: W - 40 });
    this._scrollArea(ctx, 'trophyRoom', clip, (t) => {
      rows.forEach((row, i) => {
        const y = t + i * 15;
        if (!this._listRow(ctx, { id: `trophy-row-${i}`, clip, scrollKey: 'trophyRoom', y, h: 15, odd: i & 1, stripe: row.cupColor, focusId, onClick: () => vm.actions.focusTrophyRow(i) })) return;
        this._text(ctx, row.date, 15, y + 3, COL.text, { maxW: 54 });
        this._drawCupSymbol(ctx, 77, y + 7, 8, row.cup);
        this._text(ctx, row.trackName, 86, y + 3, COL.text, { maxW: 170 });
        this._text(ctx, row.classLabel, 262, y + 3, row.classColor);
        this._text(ctx, row.prizeText, W - 19, y + 3, COL.green, { align: 'right' });
      });
      return rows.length * 15;
    });
  }

  _renderCalendar(ctx, vm, focusId) {
    const cal = vm.calendarView;
    const pageH = 600;
    const t = cal ? cal.scrollT : 1;
    const ease = t < 0.5 ? 2 * t * t : 1 - ((-2 * t + 2) ** 2) / 2;
    const oy = Math.round(-(pageH - H) * ease);
    ctx.fillStyle = COL.black;
    ctx.fillRect(0, 0, W, H);
    this._calendarHover = null;
    if (cal) {
      const { page, slide } = cal;
      if (slide) {
        const shift = Math.round(W * (1 - (1 - slide.t) ** 2)) * slide.dir;
        this._drawCalendarPage(ctx, slide.page, -shift, oy, W, pageH);
        this._drawCalendarPage(ctx, page, W * slide.dir - shift, oy, W, pageH);
      } else this._drawCalendarPage(ctx, page, 0, oy, W, pageH);
      if (cal.canPrev) this._getCalendarPhoto(page.month === 1 ? 12 : page.month - 1, page.yearOffset - (page.month === 1 ? 1 : 0));
      if (cal.canNext) this._getCalendarPhoto(page.month === 12 ? 1 : page.month + 1, page.yearOffset + (page.month === 12 ? 1 : 0));
    }
    this._registerHit({
      id: 'calendar-page', x: 0, y: 0, w: W, h: H, cursor: 'default', hoverSound: false,
      onSwipe: vm.actions.calendarSwipe, onTap: vm.actions.calendarShowDates,
    });
    const btn = { y: 4, h: TAB_H, focusId };
    this._drawButton(ctx, { ...btn, id: 'calendar-back', x: 4, w: 42, label: 'BACK', variant: 'danger', onClick: vm.actions.closeCalendar });
    this._drawButton(ctx, { ...btn, id: 'calendar-prev', x: W - 72, w: 32, label: '◀', disabled: !cal || !cal.canPrev, onClick: vm.actions.calendarPrev });
    this._drawButton(ctx, { ...btn, id: 'calendar-next', x: W - 36, w: 32, label: '▶', disabled: !cal || !cal.canNext, onClick: vm.actions.calendarNext });

    // The cells shorten track names, so the day under the mouse (or today) is spelled out below.
    if (cal && t > 0.98) {
      const day = this._calendarHover || cal.page.cells.find((c) => c.isToday);
      this._box(ctx, 0, H - 27, W, 27, '#1a1c45', COL.gold);
      if (!day) {
        this._text(ctx, 'CONTESTS 7PM • SATURDAY TOURNAMENT, ENTER BY NOON', W / 2, H - 17, '#ffffff', { align: 'center' });
        return;
      }
      const tourney = day.events.some((ev) => ev.kind === 'tournament');
      this._text(ctx, `${cal.page.monthLabel.slice(0, 3)} ${day.day}${day.isToday ? ' TODAY' : ''}`, 6, H - 22, COL.gold, { font: F1B });
      const notes = [day.weather ? String(day.weather).toUpperCase() : '', day.delivery ? 'DELIVERY' : '', day.wonContest ? 'CONTEST WON' : '', day.wonTournament ? 'TOURNAMENT WON' : ''];
      this._text(ctx, notes.filter(Boolean).join(' • '), 6, H - 11, '#ffffff', { maxW: 100 });
      if (tourney) this._text(ctx, 'TOURNAMENT • ENTER BY NOON', W - 6, H - 17, '#ff9c9c', { align: 'right' });
      else {
        day.events.forEach((ev, i) => {
          const x = 112 + (i % 2) * 142;
          const y = H - 22 + Math.floor(i / 2) * 11;
          ctx.fillStyle = ev.color || COL.gold;
          ctx.fillRect(x, y + 1, 5, 5);
          this._text(ctx, ev.text, x + 9, y, '#ffffff', { maxW: 130 });
        });
        if (day.events.length < 4) this._text(ctx, 'CONTESTS 7PM', 263, H - 11, '#c8cdf0');
      }
    }
  }

  _gazettePageSize() {
    return { dw: W, dh: H, ox: 0, oy: 0 };
  }

  _gazetteFonts() {
    return { date: F1, headline: F2B, body: F1, lineH: 9, headlineLineH: 16, ink: '#2a2418' };
  }

  _gazetteImages() {
    if (!this._gazetteFront43) {
      this._gazetteFront43 = loadImage('assets/ui43/gazette-front.png');
      this._gazetteBack43 = loadImage('assets/ui43/gazette-back.png');
    }
    return { front: this._gazetteFront43, back: this._gazetteBack43 };
  }

  _gazetteBackColumns() {
    // Keep the overflow copy below the 4:3 BACK / arrow strip.
    const top = 104;
    return GAZETTE_BACK.columns.map((c) => ({ ...c, y: top, h: c.h - (top - c.y) }));
  }

  _renderGazette(ctx, vm, focusId) {
    const gz = vm.gazetteView;
    const { dw, dh, ox, oy } = this._gazettePageSize();
    ctx.fillStyle = COL.black;
    ctx.fillRect(0, 0, W, H);
    if (gz) {
      this._ensureGazetteFlow(ctx, gz, dw);
      if (gz.slide) {
        const p = 1 - (1 - gz.slide.t) ** 2;
        const shift = Math.round(W * p) * gz.slide.dir;
        this._drawGazettePage(ctx, gz, gz.slide.page, ox - shift, oy, dw, dh);
        this._drawGazettePage(ctx, gz, gz.page, ox - shift + W * gz.slide.dir, oy, dw, dh);
      } else this._drawGazettePage(ctx, gz, gz.page, ox, oy, dw, dh);
    }
    this._registerHit({
      id: 'gazette-page', x: 0, y: 0, w: W, h: H, cursor: 'default', hoverSound: false,
      onSwipe: vm.actions.gazetteSwipe,
    });
    const btn = { y: 4, h: TAB_H, focusId };
    this._drawButton(ctx, { ...btn, id: 'gazette-back', x: 4, w: 42, label: 'BACK', variant: 'danger', onClick: vm.actions.closeGazette });
    this._drawButton(ctx, { ...btn, id: 'gazette-prev', x: W - 72, w: 32, label: '◀', disabled: !gz || !gz.canPrev, onClick: vm.actions.gazettePrev });
    this._drawButton(ctx, { ...btn, id: 'gazette-next', x: W - 36, w: 32, label: '▶', disabled: !gz || !gz.canNext, onClick: vm.actions.gazetteNext });
  }

  _drawCalendarPage(ctx, cal, ox, oy, dw, dh) {
    if (ox >= W || ox <= -W) return;
    const scale = dw / 1024;
    const photo = this._getCalendarPhoto(cal.month, cal.yearOffset);
    const shrunk = (key, img, h) => {
      if (!this._shrunk.has(key)) this._shrunk.set(key, shrinkImage(img, dw, h));
      return this._shrunk.get(key);
    };
    if (imageReady(photo)) ctx.drawImage(shrunk(`cal:${cal.month}:${cal.yearOffset}`, photo, dh), ox, oy);
    else {
      ctx.fillStyle = '#1a1c45';
      ctx.fillRect(ox, oy, dw, dh);
      if (imageReady(this._calendarImg)) {
        const grid = shrunk('cal:grid', this._calendarImg, dh);
        const gy = Math.round(800 * scale);
        ctx.drawImage(grid, 0, gy, dw, dh - gy, ox, oy + gy, dw, dh - gy);
      }
    }
    this._drawPill(ctx, ox + W / 2 - 78, Math.min(oy + Math.round(826 * scale) - 9, H - 20), 156, 18, `${cal.monthLabel} · ${cal.yearLabel}`, { bg: '#1a1c45', border: COL.gold, color: COL.gold, font: F1B });

    // Cell interiors of the printed grid, in picture pixels (as in CanvasMenuUI).
    const COLS = [[44, 181], [187, 315], [321, 446], [451, 577], [583, 708], [714, 842], [847, 980]];
    const ROWS = [[939, 1042], [1047, 1145], [1150, 1245], [1250, 1348], [1354, 1460]];
    const slots = new Map();
    for (const cell of cal.cells) {
      const slot = cal.firstWeekday + cell.day - 1;
      const key = Math.min(4, Math.floor(slot / 7)) * 7 + (slot % 7);
      slots.set(key, [...(slots.get(key) || []), cell]);
    }
    for (const [key, list] of slots) {
      const [x0, x1] = COLS[key % 7];
      const [y0, y1] = ROWS[Math.floor(key / 7)];
      const x = ox + Math.round(x0 * scale);
      const y = oy + Math.round(y0 * scale);
      const w = ox + Math.round(x1 * scale) - x;
      const h = oy + Math.round(y1 * scale) - y;
      if (y > H) continue;
      const half = Math.floor(h / 2);
      list.forEach((cell, i) => {
        const r = list.length === 1 ? { x, y, w, h } : { x, y: y + i * half, w, h: half };
        const p = this.pointer;
        if (p.inside && p.x >= r.x && p.x < r.x + r.w && p.y >= r.y && p.y < r.y + r.h) this._calendarHover = cell;
        this._drawCalendarDay(ctx, cell, r, list.length > 1);
      });
      if (list.length > 1) {
        ctx.fillStyle = '#1b1f4a';
        ctx.fillRect(x + 1, y + half, w - 2, 1);
      }
    }
  }

  /** Calendar icon drawn large by the default menu's code, then reduced to 10 px once. */
  _dayIcon(ctx, key, draw, x, y) {
    if (!this._shrunk.has(key)) {
      const big = document.createElement('canvas');
      big.width = 40;
      big.height = 40;
      draw(big.getContext('2d'));
      this._shrunk.set(key, shrinkImage(big, 10, 10));
    }
    ctx.drawImage(this._shrunk.get(key), x, y);
  }

  _drawCalendarDay(ctx, cell, r, compact) {
    const INK = '#1b1f4a';
    this._text(ctx, String(cell.day), r.x + 2, r.y + 2, INK, { font: F1B });
    let ix = r.x + 17;
    const icon = (key, draw) => {
      this._dayIcon(ctx, key, draw, ix, r.y);
      ix += 11;
    };
    if (cell.weather) icon(`wx:${cell.weather}`, (g) => this._drawCalendarWeatherIcon(g, cell.weather, 20, 20, 38));
    const phase = Number.isFinite(cell.moonPhase) ? cell.moonPhase : 0;
    icon(`moon:${phase}`, (g) => this._drawCalendarMoonIcon(g, phase, 20, 20, 50));
    if (cell.delivery) icon('tree', (g) => this._drawCalendarTreeIcon(g, 20, 20, 36));

    const tourney = cell.events.length === 1 && cell.events[0].kind === 'tournament';
    const top = r.y + 11;
    if (tourney) {
      this._text(ctx, 'TOURNEY', r.x + r.w / 2, compact ? top : top + 5, '#c0282d', { font: F1, align: 'center' });
      if (!compact) {
        ctx.fillStyle = '#c0282d';
        ctx.fillRect(r.x + 3, top + 2, r.w - 6, 1);
        ctx.fillRect(r.x + 3, top + 14, r.w - 6, 1);
        this._text(ctx, 'BY NOON', r.x + r.w / 2, top + 17, INK, { align: 'center' });
      }
    } else if (compact) {
      const w = Math.floor((r.w - 4) / Math.max(1, cell.events.length));
      cell.events.forEach((ev, i) => {
        ctx.fillStyle = ev.color || COL.gold;
        ctx.fillRect(r.x + 2 + i * w, top + 1, w - 1, 5);
      });
    } else {
      const step = Math.floor((r.y + r.h - top) / Math.max(1, cell.events.length));
      cell.events.forEach((ev, i) => {
        const y = top + i * step;
        ctx.fillStyle = ev.color || COL.gold;
        ctx.fillRect(r.x + 1, y, r.w - 2, step - (step > 8 ? 1 : 0));
        ctx.font = F1;
        const words = String(ev.text).split(' ');
        while (words.length > 1 && ctx.measureText(words.join(' ')).width > r.w - 3) words.pop();
        this._text(ctx, words.join(' '), r.x + 2, y, '#101225', { maxW: r.w - 3 });
      });
    }

    if (cell.isPast) {
      ctx.fillStyle = 'rgba(243, 230, 207, 0.55)';
      ctx.fillRect(r.x, r.y, r.w, r.h);
      ctx.strokeStyle = 'rgba(27, 31, 74, 0.45)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(r.x + 2, r.y + r.h - 2);
      ctx.lineTo(r.x + r.w - 2, r.y + 2);
      ctx.stroke();
    }
    const prize = Math.min(r.h - 2, 30);
    if (cell.wonContest) this._drawCalendarRibbon(ctx, r.x + r.w / 2, r.y + r.h / 2, prize);
    const cup = this._classTrophyImgs.gold;
    if (cell.wonTournament && imageReady(cup)) {
      const cw = Math.round(prize * (cup.naturalWidth / cup.naturalHeight));
      ctx.drawImage(cup, Math.round(r.x + (r.w - cw) / 2), Math.round(r.y + (r.h - prize) / 2), cw, prize);
    }
    if (cell.isToday) {
      ctx.strokeStyle = '#e0242b';
      ctx.lineWidth = 2;
      ctx.strokeRect(r.x, r.y, r.w, r.h);
    }
  }

  // --- Overlays over a race -------------------------------------------------
  /** Track picture with every racer's position. */
  _raceMap(ctx, vm, rs, racers, x, y, size, r0) {
    this._box(ctx, x, y, size, size, '#070d1c', '#3b5c8a');
    const src = vm.assets && (vm.assets.previewCanvas || vm.assets.minimapCanvas);
    if (src) {
      ctx.save();
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(src, x + 1, y + 1, size - 2, size - 2);
      ctx.restore();
    }
    const span = rs.trackSize || 1024;
    const place = (v, o) => Math.round(o + Math.max(0, Math.min(1, v / span)) * size);
    const weight = (r) => (r.isLocal ? 2 : r.isP2 || r.isHuman ? 1 : 0);
    for (const r of [...racers].filter((q) => !q.disconnected).sort((a, b) => weight(a) - weight(b))) {
      const rx = place(r.x, x);
      const ry = place(r.y, y);
      const edge = r.isLocal ? COL.cyan : r.isP2 ? COL.orange : '#ffffff';
      if (r.exploded) {
        this._text(ctx, '×', rx, ry, COL.red, { font: F1B, align: 'center', base: 'middle' });
        continue;
      }
      const rad = r0 + (weight(r) ? 1 : 0);
      const h = r.heading || 0;
      ctx.fillStyle = edge;
      ctx.beginPath();
      ctx.moveTo(rx + Math.cos(h) * (rad + 5), ry + Math.sin(h) * (rad + 5));
      ctx.lineTo(rx + Math.cos(h + 0.9) * rad, ry + Math.sin(h + 0.9) * rad);
      ctx.lineTo(rx + Math.cos(h - 0.9) * rad, ry + Math.sin(h - 0.9) * rad);
      ctx.fill();
      ctx.beginPath();
      ctx.arc(rx, ry, rad, 0, Math.PI * 2);
      ctx.fillStyle = weight(r) ? edge : '#050914';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(rx, ry, rad - 1.5, 0, Math.PI * 2);
      ctx.fillStyle = `rgb(${(r.color || [180, 200, 230]).slice(0, 3).join(',')})`;
      ctx.fill();
      if (r.mapTag) {
        ctx.font = F1;
        const tw = ctx.measureText(r.mapTag).width + 5;
        const tx = Math.max(x + 2, Math.min(x + size - tw - 2, Math.round(rx - tw / 2)));
        const ty = Math.max(y + 2, ry - rad - 17);
        this._box(ctx, tx, ty, tw, 11, '#050914', edge);
        this._text(ctx, r.mapTag, tx + 3, ty + 2, edge);
      }
    }
  }

  _renderWorldMapOverlay(ctx, vm, rs) {
    this._drawFrame(ctx, 53, 3, 294, 294);
    const racers = (rs.racers || []).filter((r) => r && (r.isLocal || r.isP2 || r.isHuman));
    this._raceMap(ctx, vm, rs, racers, 57, 7, 286, 5);
  }

  _renderRaceStatusOverlay(ctx, vm) {
    const rs = vm.raceStatus;
    if (!rs) return;
    if (rs.sessionMode === 'WORLD') {
      this._renderWorldMapOverlay(ctx, vm, rs);
      return;
    }
    if (rs.expanded) {
      this._renderExpandedRaceInfo(ctx, vm, rs);
      return;
    }
    this._drawFrame(ctx, 2, 2, W - 4, H - 4);
    const ti = rs.isTournament ? rs.tournamentInfo : null;
    const title = ti ? `${rs.isOnline ? 'ONLINE ' : ''}${ti.cupName} • RD ${ti.round + 1}/${ti.totalRounds}`
      : rs.isOnline ? 'ONLINE CONTEST' : rs.sessionMode === 'CONTEST' ? rs.contestTitle || 'CONTEST' : rs.sessionMode === 'TIME_TRIAL' ? 'TIME TRIAL' : 'SINGLE RACE';
    this._text(ctx, title, 8, 8, COL.gold, { font: F1B, maxW: W - 16 });
    const laps = Number.isFinite(rs.totalLaps) ? `${rs.totalLaps} LAPS` : 'OPEN LAPS';
    this._text(ctx, `${String(rs.mapName || '').toUpperCase()} • ${laps} • ${formatTime(rs.raceTime || 0)}`, 8, 19, COL.cyan, { maxW: W - 16 });
    let y = 30;
    if (rs.locked && rs.localStatus) {
      const dnf = Boolean(rs.localStatus.exploded);
      const grace = rs.finishGraceTimer != null ? ` (${Math.max(0, Math.ceil(rs.finishGraceTimer))}S)` : '';
      const state = dnf ? `${getDnfBannerText(rs.localStatus.dnfReason)} (DNF)` : `FINISHED ${ordinal(rs.localStatus.rank)}`;
      this._drawPill(ctx, 7, y, W - 14, 15, `${state} • WAITING FOR PLAYERS${grace}`, dnf ? RED : GREEN);
      y += 18;
    }

    const racers = (rs.racers || []).slice(0, RACE_GRID_SIZE);
    const standings = ti && ti.standings ? ti.standings.slice(0, RACE_GRID_SIZE) : [];
    const listW = 206;
    const bottom = H - 7;
    const lists = standings.length ? 2 : 1;
    const panelH = Math.floor((bottom - y - (lists - 1) * 3) / lists);
    const panel = (py, head, tail, rows, maxStep, tailFor) => {
      this._drawSubPanel(ctx, 7, py, listW, panelH, '#091129', '#2d4c94');
      this._text(ctx, head, 12, py + 4, COL.gold);
      this._text(ctx, tail, 7 + listW - 5, py + 4, TEXT_DIM, { align: 'right' });
      const step = Math.min(maxStep, Math.floor((panelH - 15) / Math.max(1, rows.length)));
      rows.forEach((r, i) => {
        const ry = py + 14 + i * step;
        const mid = ry + (step - 1) / 2;
        const gone = Boolean(r.disconnected || r.rowClass === 'disconnected-row');
        const own = r.rowClass === 'player-row' ? COL.cyan : r.rowClass === 'player2-row' ? '#ffb866' : null;
        if (own && !gone) {
          ctx.fillStyle = own === COL.cyan ? 'rgba(53, 208, 255, 0.22)' : 'rgba(255, 136, 48, 0.25)';
          ctx.fillRect(9, ry, listW - 4, step - 1);
        }
        if (vm.garage) {
          ctx.save();
          if (gone) ctx.globalAlpha = 0.32;
          vm.garage.drawVehiclePreviewByRgb(ctx, 10, ry - 1, 19, step + 1, r.body || 'suv', r.color || [180, 200, 230], 0);
          ctx.restore();
        }
        const dim = '#8fa0b8';
        this._text(ctx, gone && !r.points ? '---' : r.exploded ? 'DNF' : ordinal(r.rank), 31, mid, gone ? dim : r.exploded ? '#ff8080' : r.rank === 1 ? COL.gold : COL.text, { base: 'middle' });
        const used = tailFor(r, mid, gone, dim);
        this._text(ctx, r.name, 54, mid, gone ? dim : own || (r.exploded ? TEXT_DIM : COL.text), { base: 'middle', maxW: 7 + listW - 5 - used - 58 });
      });
    };
    const right = 7 + listW - 5;
    const rightText = (text, mid, color, maxW = 96) => {
      ctx.font = F1;
      const shown = fitText(ctx, text, maxW);
      this._text(ctx, shown, right, mid, color, { align: 'right', base: 'middle' });
      return ctx.measureText(shown).width;
    };
    panel(y, 'RACE STANDINGS', 'STATUS / HP', racers, 26, (r, mid, gone, dim) => {
      if (gone) return rightText(!r.exploded && r.finished && r.finishTime > 0 ? 'FIN (LEFT)' : 'LEFT', mid, dim);
      if (r.exploded) return rightText(getDnfShortLabel(r.dnfReason), mid, '#ff8080', 76);
      if (r.finished) return rightText(`FIN ${formatTime(r.finishTime || 0)}`, mid, COL.green);
      const hp = Math.round(r.integrity);
      this._bar(ctx, right - 26, Math.round(mid - 3), 26, 6, hp / 100, hp > 55 ? COL.green : hp > 28 ? COL.gold : COL.red);
      const lap = Number.isFinite(rs.totalLaps) ? `L${Math.min(r.lap, rs.totalLaps)}/${rs.totalLaps}` : `L${r.lap}`;
      this._text(ctx, lap, right - 30, mid, TEXT_SOFT, { align: 'right', base: 'middle' });
      return 30 + ctx.measureText(lap).width;
    });
    if (standings.length) {
      panel(y + panelH + 3, 'TOURNAMENT', 'OVERALL PTS', standings, 20, (r, mid, gone, dim) => rightText(gone ? `${r.points} PTS • LEFT` : `${r.points} PTS`, mid, gone ? dim : r.rank === 1 ? COL.gold : TEXT_SOFT));
    }
    this._raceMap(ctx, vm, rs, racers, 217, y, W - 7 - 217, 4);
  }

  /** Select / Tab held while racing: the lists on the left and a bigger map in its corner. */
  _renderExpandedRaceInfo(ctx, vm, rs) {
    const { list, map } = RACE_INFO_43;
    this._raceMap(ctx, vm, rs, rs.racers || [], map.x, map.y, map.size, 3);
    if (!hasRankings(rs.sessionMode, rs.racers)) return;
    const { racers, points, title, pointsTitle } = expandedRaceLists(rs);
    const { x, y, w } = list;
    const right = x + w - 4;
    const rowH = points.length ? 10 : 13;
    const section = (top, head, headRight, rows, drawRight) => {
      const h = 12 + rows.length * rowH + 1;
      this._drawFlat(ctx, x, top, w, h);
      if (headRight) this._text(ctx, headRight, right, top + 3, TEXT_DIM, { align: 'right' });
      this._text(ctx, head, x + 4, top + 3, COL.gold, { maxW: w - 8 - (headRight ? 24 : 0) });
      rows.forEach((r, i) => {
        const ry = top + 12 + i * rowH;
        const mid = ry + (rowH - 1) / 2;
        const { gone, own, place, placeColor, nameColor } = expandedRowLook(r);
        if (own) {
          ctx.fillStyle = 'rgba(53, 208, 255, 0.24)';
          ctx.fillRect(x + 1, ry, w - 2, rowH);
        }
        this._text(ctx, place.replace(/\D+$/, '') || (gone ? '-' : 'X'), x + 4, mid, placeColor, { base: 'middle' });
        ctx.fillStyle = `rgb(${(r.color || [180, 200, 230]).slice(0, 3).join(',')})`;
        ctx.fillRect(x + 12, Math.round(mid - 2), 4, 5);
        const used = drawRight(r, mid, gone);
        this._text(ctx, shortRacerName(r.name), x + 19, mid, nameColor, { base: 'middle', maxW: right - used - 4 - (x + 19) });
      });
      return top + h;
    };
    const put = (str, mid, color) => {
      this._text(ctx, str, right, mid, color, { align: 'right', base: 'middle' });
      return ctx.measureText(str).width;
    };
    const next = section(y, title, '', racers, (r, mid, gone) => {
      const note = expandedRowNote(r, gone);
      if (note) return put(note.text, mid, note.color);
      const hp = r.integrity / 100;
      this._bar(ctx, right - 16, Math.round(mid - 2), 16, 5, hp, hp > 0.55 ? COL.green : hp > 0.28 ? COL.gold : COL.red);
      const lap = expandedLapText(r, rs.totalLaps);
      this._text(ctx, lap, right - 19, mid, TEXT_SOFT, { align: 'right', base: 'middle' });
      return 19 + ctx.measureText(lap).width;
    });
    if (points.length) {
      section(next + 2, pointsTitle, 'PTS', points, (r, mid, gone) => put(String(r.points), mid, gone ? TEXT_DIM : r.rank === 1 ? COL.gold : TEXT_SOFT));
    }
  }

  /** See-through panel for info drawn over the live race. */
  _drawFlat(ctx, x, y, w, h) {
    ctx.fillStyle = 'rgba(8, 14, 26, 0.86)';
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = '#2d4c94';
    ctx.lineWidth = 1;
    ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
  }

  _renderDevConsole(ctx, dc) {
    const h = 160;
    ctx.fillStyle = 'rgba(4, 8, 18, 0.92)';
    ctx.fillRect(0, 0, W, h);
    ctx.fillStyle = COL.gold;
    ctx.fillRect(0, h, W, 1);
    this._text(ctx, 'TEACHER DEV CONSOLE', 6, 4, COL.gold);
    this._text(ctx, '`/ESC CLOSE · ↑↓ HISTORY', W - 6, 4, TEXT_DIM, { align: 'right' });
    ctx.font = F1;
    const colors = { cmd: COL.cyan, ok: COL.green, err: '#ff8080', info: COL.text };
    const input = this._wrapLines(ctx, `> ${dc.input}${dc.busy ? ' …' : this.cursorBlink < 0.5 ? '_' : ''}`, W - 12).slice(-3);
    const inputY = h - 2 - input.length * 11;
    const lines = (dc.lines || []).slice(-16).flatMap((line) => this._wrapLines(ctx, String(line.text), W - 12).map((t) => [t, colors[line.kind] || COL.text]));
    lines.slice(-Math.floor((inputY - 20) / 11)).forEach(([t, color], i) => this._text(ctx, t, 6, 16 + i * 11, color));
    ctx.fillStyle = COL.panelBorder;
    ctx.fillRect(6, inputY - 4, W - 12, 1);
    input.forEach((t, i) => this._text(ctx, t, 6, inputY + i * 11, dc.busy ? TEXT_DIM : COL.gold));
  }

  // --- Touch controls -------------------------------------------------------
  /** Settings > Controls while touch is the last input: drive preview left, tilt settings right. */
  _renderMobileControlsPanel(ctx, vm, focusId, px, py, pw, ph) {
    const { touch = {}, tilt = {} } = vm.mobileControls || {};
    const preview = vm.mobileTiltPreview || {};
    const tiltOn = Boolean(vm.mobileTiltEnabled);
    const v = { x: px + 4, y: py + 4, w: pw - 134, h: ph - 8 };
    const horizon = Math.round(v.y + v.h * 0.38);
    const half = v.x + Math.floor(v.w / 2);

    ctx.save();
    ctx.beginPath();
    ctx.rect(v.x, v.y, v.w, v.h);
    ctx.clip();
    ctx.fillStyle = '#5f7fb8';
    ctx.fillRect(v.x, v.y, v.w, horizon - v.y);
    ctx.fillStyle = '#3d4a32';
    ctx.fillRect(v.x, horizon, v.w, v.y + v.h - horizon);
    ctx.fillStyle = '#2a3038';
    ctx.beginPath();
    ctx.moveTo(half - 8, horizon);
    ctx.lineTo(half + 8, horizon);
    ctx.lineTo(v.x + v.w * 0.82, v.y + v.h);
    ctx.lineTo(v.x + v.w * 0.18, v.y + v.h);
    ctx.fill();
    ctx.fillStyle = '#d9b93a';
    for (let y = horizon + 4; y < v.y + v.h; y += 14) ctx.fillRect(half - 1, y, 2, 7);
    ctx.fillStyle = 'rgba(56, 216, 107, 0.12)';
    ctx.fillRect(half, v.y, v.w / 2, v.h);

    const drive = this.mobileDrivePreview;
    const active = Boolean(drive && drive.active);
    const touchSteer = active ? drive.steer : 0;
    const tiltSteer = tiltOn ? Number(preview.steer) || 0 : 0;
    const steer = Math.abs(touchSteer) >= Math.abs(tiltSteer) ? touchSteer : tiltSteer;
    const boosting = Boolean((drive && drive.boost) || (tiltOn && preview.boost));
    const drifting = Boolean((drive && drive.brake) || (tiltOn && preview.brake));
    const car = this._measureMobilePreviewCar(v.x, v.y, v.w, v.h);
    this._stepMobilePreviewFx(v.x, v.y, v.w, v.h, car, steer, boosting, drifting);
    this._drawMobilePreviewFx(ctx, v.x, v.y, v.w, v.h, car, steer, 'smoke');
    this._drawMobilePreviewCar(ctx, vm, v.x, v.y, v.w, v.h, steer, boosting, drifting, car);
    this._drawMobilePreviewFx(ctx, v.x, v.y, v.w, v.h, car, steer, 'boost');
    const scale = v.w / 400;
    if (active) this._drawMobileDriveDiagram(ctx, drive, touch, scale);
    ctx.restore();

    ctx.fillStyle = 'rgba(5, 9, 20, 0.75)';
    ctx.fillRect(v.x, v.y + v.h - 12, v.w, 12);
    const state = boosting ? 'BOOST' : drifting ? 'DRIFT' : active ? 'GAS' : 'IDLE';
    this._text(ctx, `STEER ${steer.toFixed(2)}  ${state}${tiltOn ? '  TILT ON' : ''}`, v.x + 4, v.y + v.h - 10, TEXT_SOFT);
    this._text(ctx, 'DRAG HERE TO DRIVE', half + v.w / 4, v.y + 26, '#b5ffcb', { align: 'center' });
    this._registerHit({
      id: 'mobile-drive-surface', x: half, y: v.y, w: v.w / 2, h: v.h, cursor: 'crosshair', hoverSound: false,
      onClick: () => {}, onDrag: (mx, my) => this._updateMobileDrivePreview(mx, my, { scale }, touch),
    });
    this._drawButton(ctx, { id: 'mobile-calibrate-btn', x: v.x + 4, y: v.y + 4, w: 46, h: 18, label: 'CENTER', variant: 'gold', focusId, onClick: vm.actions.calibrateMobileTilt });
    this._drawButton(ctx, { id: 'mobile-tilt-toggle-btn', x: v.x + 53, y: v.y + 4, w: 60, h: 18, label: tiltOn ? 'TILT: ON' : 'TILT: OFF', variant: tiltOn ? 'gold' : 'secondary', focusId, onClick: vm.actions.toggleMobileTiltPreview });

    const sx = v.x + v.w + 6;
    const sw = px + pw - 6 - sx;
    this._text(ctx, 'SENSITIVITY', sx, py + 6, COL.gold, { font: F1B });
    // 1.00× stands for the coded defaults, as in the default menu.
    const slider = (id, y, label, key, base) => this._drawMobileSensSlider(ctx, vm, focusId, { id, x: sx, y, w: sw, label, value: Number(tilt[key] ?? base) / base, onSet: (ui) => vm.actions.setMobileTiltValue(key, ui * base) });
    slider('mobile-steer-sens', py + 20, 'SIDE', 'steerSensitivity', 2);
    slider('mobile-pitch-sens', py + 57, 'FWD / BACK', 'pitchSensitivity', 0.5);
    const side = { x: sx, w: sw, h: 20, focusId };
    this._drawButton(ctx, { ...side, id: 'mobile-invert-steer-btn', y: py + 97, label: `INV STEER: ${tilt.invertSteer ? 'ON' : 'OFF'}`, variant: tilt.invertSteer ? 'gold' : 'secondary', onClick: () => vm.actions.toggleMobileTiltInvert('steer') });
    this._drawButton(ctx, { ...side, id: 'mobile-invert-pitch-btn', y: py + 120, label: `INV PITCH: ${tilt.invertPitch ? 'ON' : 'OFF'}`, variant: tilt.invertPitch ? 'gold' : 'secondary', onClick: () => vm.actions.toggleMobileTiltInvert('pitch') });
    const angle = (adj, raw) => (Number(adj != null ? adj : raw) || 0).toFixed(1);
    this._text(ctx, `TILT ${angle(preview.adjRoll, preview.rawRoll)}° / ${angle(preview.adjPitch, preview.rawPitch)}°`, sx, py + 147, TEXT_DIM, { maxW: sw });
    this._drawButton(ctx, { ...side, id: 'mobile-reset-btn', y: py + ph - 26, label: 'RESET', variant: 'danger', onClick: vm.actions.resetMobileControls });
  }

  _drawMobileSensSlider(ctx, vm, focusId, { id, x, y, w, label, value, onSet }) {
    const val = Math.max(0.4, Math.min(3, Number(value) || 1));
    const t = (val - 0.4) / 2.6;
    this._text(ctx, label, x, y, COL.text);
    this._text(ctx, `${val.toFixed(2)}×`, x + w, y, COL.cyan, { align: 'right' });
    this._box(ctx, x, y + 12, w, 14, '#070e21', '#4a6ba3');
    ctx.fillStyle = '#38d86b';
    ctx.fillRect(x + 2, y + 14, Math.round((w - 4) * t), 10);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(x + Math.round((w - 4) * t), y + 10, 4, 18);
    this._registerHit({
      id, x: x - 2, y: y + 9, w: w + 4, h: 21, cursor: 'ew-resize', hoverSound: false,
      onDrag: (mx) => onSet(0.4 + Math.max(0, Math.min(1, (mx - x) / w)) * 2.6),
    });
  }

  _drawMobileDriveDiagram(ctx, drive, touch, scale) {
    const { ox, oy } = drive;
    const full = Number(touch.steerFullPx || 80) * scale;
    const bb = Number(touch.boostBrakeThresholdPx || 35) * scale;
    const ring = (rad, color) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(ox, oy, rad, 0, Math.PI * 2);
      ctx.stroke();
    };
    ring(Math.max(2, Number(touch.steerDeadzonePx || 8) * scale), '#ffffff');
    ring(Math.max(3, full), '#52ffff');
    ctx.fillStyle = '#ffe047';
    ctx.fillRect(Math.round(ox - full), Math.round(oy - bb), Math.round(full * 2), 1);
    ctx.fillRect(Math.round(ox - full), Math.round(oy + bb), Math.round(full * 2), 1);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(ox, oy);
    ctx.lineTo(drive.x, drive.y);
    ctx.stroke();
    ctx.fillStyle = drive.boost ? '#ffe047' : drive.brake ? '#ff9a4d' : '#38d86b';
    ctx.beginPath();
    ctx.arc(drive.x, drive.y, 4, 0, Math.PI * 2);
    ctx.fill();
    this._text(ctx, 'BOOST', ox, oy - bb - 10, '#ffe047', { align: 'center' });
    this._text(ctx, 'BRAKE', ox, oy + bb + 4, '#ff9a4d', { align: 'center' });
  }
}
