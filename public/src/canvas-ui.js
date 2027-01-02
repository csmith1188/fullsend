// Complete 16-Bit SNES Canvas Menu UI Engine for Full Send.
// Renders ALL menus, setups, radial Garage Workshop, FaceSpace, Rainforest.com,
// Mechanic Skill Check Quiz modal, Purchase Confirm modal, Pause & Finish overlays
// in a single fixed 1280x720 logical canvas space for 100% consistent typography
// and element sizing across every screen.

import { VEHICLES, RACE_GRID_SIZE, SPEED_TO_MPH, SPRITE_SHEET, applyBuildToSpec, getDnfShortLabel, getDnfBannerText } from './config.js';
import {
  GAZETTE_IMG_W,
  GAZETTE_IMG_H,
  GAZETTE_FRONT,
  GAZETTE_BACK,
  paginateGazetteBody,
} from './gazette-layout.js';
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
  getHighestClearedClassId,
  CLASS_TROPHY_METAL,
} from './track-data.js';
import {
  ALL_SLOTS,
  REQUIRED_SLOTS,
  OPTIONAL_SLOTS,
  CHASSIS_LIST,
  CHASSIS_CATALOG,
  PARTS_LIST,
  PARTS_CATALOG,
  QUALITIES,
  computeBuildStats,
  checkBuildClassEligibility,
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
  getAllInstalledParts,
  getInstalledPartsForSlot,
  buildOptionSlotCount,
  checkPartInstall,
  GARAGE_BAY_CAPACITY,
  CHASSIS_GARAGE_SPACE,
  PART_GARAGE_SPACE,
  MAX_GARAGE_BAYS,
} from './parts-data.js';
import { DISPLAY_REQUIRED_SLOTS, DISPLAY_SLOTS, SHOP_CATEGORIES, listShopItems } from './part-order.js';
import { LIVERY_COLORS } from './garage.js';
import { isTrailerDef } from './cargo.js';
import { INN_GUESTS, INN_GUEST_SRC, INN_SEATS, innGuestBox } from './inn-guests.js';
import { SPEAKERS } from './dialogue.js';
import { INN_TV_RECT, INN_TV_WEATHERS } from './inn-tv.js';
import { LAPTOP_BANNERS, LAPTOP_IMG, drawLaptopClock } from './laptop-screen.js';
import { RACE_INFO_WIDE, formatTime, hasRankings, ordinal } from './hud.js';
import { parseQuizMarkdown } from './markdown.js';
import { fitRow, fitText, fittingVariant } from './text-fit.js';

/** Lists and headings of the held Select / Tab race info. */
export function expandedRaceLists(rs) {
  const ti = rs.isTournament ? rs.tournamentInfo : null;
  return {
    racers: (rs.racers || []).slice(0, RACE_GRID_SIZE),
    points: ti && ti.standings ? ti.standings.slice(0, RACE_GRID_SIZE) : [],
    // The status card beside it already says CONTEST and the round.
    title: (rs.sessionMode === 'CONTEST' && String(rs.contestTitle || '').replace(/^CONTEST • | CLASS$/g, '')) || 'RACE STANDINGS',
    pointsTitle: ti ? ti.cupName : '',
  };
}

/** Place text and colours of one row there. */
export function expandedRowLook(r) {
  const gone = Boolean(r.disconnected || r.rowClass === 'disconnected-row');
  const own = !gone && r.rowClass === 'player-row';
  return {
    gone,
    own,
    place: gone ? '---' : r.exploded ? 'DNF' : ordinal(r.rank),
    placeColor: gone ? '#7a8ba3' : r.exploded ? '#ff8080' : r.rank === 1 ? COL.gold : COL.text,
    nameColor: gone ? '#7a8ba3' : own ? COL.cyan : r.rowClass === 'player2-row' ? '#ffb866' : r.exploded ? COL.textDim : COL.text,
  };
}

/** Result shown in place of lap and integrity once a car is out or home; null while it races. */
export function expandedRowNote(r, gone) {
  if (gone) return { text: 'LEFT', color: '#7a8ba3' };
  if (r.exploded) return { text: 'OUT', color: '#ff8080' };
  if (r.finished) return { text: formatTime(r.finishTime || 0), color: COL.green };
  return null;
}

export function expandedLapText(r, totalLaps) {
  return Number.isFinite(totalLaps) ? `L${Math.min(r.lap, totalLaps)}/${totalLaps}` : `L${r.lap}`;
}

/** The own row is highlighted, so its (YOU) and the [BOT] tags only take room from the name. */
export function shortRacerName(name) {
  return String(name || 'RACER').replace(/ (\(YOU\)|\[BOT\])$/, '');
}

export const UI_W = 1280;
export const UI_H = 720;

// Consistent Typography Scale (5 fixed sizes across the entire app)
const FONT = {
  HERO: '900 90px "Courier New", Consolas, monospace',
  TITLE: '900 40px "Courier New", Consolas, monospace',
  HEAD: '900 26px "Courier New", Consolas, monospace',
  BODY: '700 20px "Courier New", Consolas, monospace',
  SMALL: '700 16px "Courier New", Consolas, monospace',
};

const CALENDAR_PHOTO_MONTHS = [
  'january', 'february', 'march', 'april', 'may', 'june',
  'july', 'august', 'september', 'october', 'november', 'december',
];
const WHEEL_SWIPE_COOLDOWN_MS = 350;

// Consistent Element Dimensions
const DIM = {
  BTN_H: 46,
  TAB_H: 38,
  ROW_H: 36,
  PAD: 8,
  GAP: 8,
  BORDER: 3,
  SHADOW: 4,
};

// Crisp 16-Bit SNES Palette (zero soft glow)
export const COL = {
  frameBg: '#13224d',
  frameInner: '#2d4c94',
  frameBorder: '#e6efff',
  panelBg: '#0c1633',
  panelBorder: '#355485',
  cardBg: '#152754',
  cardBorder: '#5f86c9',
  text: '#f4f8ff',
  textDim: '#8fa9cc',
  gold: '#ffd836',
  cyan: '#52e5ff',
  green: '#52ff88',
  red: '#ff5252',
  orange: '#ffaa2b',
  purple: '#d685ff',
  black: '#000000',
};

// Radial Garage Slot Ordering (clockwise starting at 12 o'clock), in the shared display order
// 9 Required slots + 1 multi-part Options category = 10 radial nodes
const RADIAL_SHORT_LABELS = {
  transmission: 'TRANS',
  drivetrain: 'DRIVE',
  steering: 'STEER',
  suspension: 'SUSP',
  frontBrakes: 'FRT BRK',
  rearBrakes: 'REAR BRK',
};
export const GARAGE_RADIAL_SLOTS = DISPLAY_SLOTS.map((s) => ({
  key: s.key,
  short: RADIAL_SHORT_LABELS[s.key] || s.label,
  required: !s.multi,
  multi: Boolean(s.multi),
}));

// Garage Center Arena Geometry (shared with gamepad radial navigation)
export const GARAGE_CENTER = { cx: 594, cy: 422, rx: 204, ry: 184 };

export function getRadialNodePos(idx) {
  const angle = -Math.PI / 2 + (idx / GARAGE_RADIAL_SLOTS.length) * Math.PI * 2;
  return {
    x: Math.round(GARAGE_CENTER.cx + Math.cos(angle) * GARAGE_CENTER.rx),
    y: Math.round(GARAGE_CENTER.cy + Math.sin(angle) * GARAGE_CENTER.ry),
    angle,
  };
}

export class CanvasMenuUI {
  constructor(canvas, callbacks = {}) {
    this.swipeMinPx = 48; // logical px before a press counts as a swipe
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.callbacks = callbacks;

    this.dpr = 1;
    this.pointer = { x: -1, y: -1, inside: false };
    this.hoveredId = null;
    this.activeDragItem = null;
    this.hitItems = [];
    this.scrollZones = [];
    this.scrollOffsets = {
      garageInspector: 0,
      facespace: 0,
      rainforest: 0,
      practiceCustomMaps: 0,
      inventory: 0,
    };

    // Inline build name editor state
    this.editingBuildName = false;
    this.editNameBuffer = '';
    this.cursorBlink = 0;

    // Pre-rendered 16-bit scanline/stripe backdrop canvas
    this._backdropCanvas = this._buildBackdropCanvas();
    this._classTrophyImgs = {};
    this._innTvImgs = {};
    this._innGuestImgs = {};
    this._calendarPhotos = {};
    this._dialoguePortraits = {};
    this._swipe = null; // press on an onSwipe hit item, until it becomes a swipe or a tap
    this._wheelSwipeAt = 0;

    this.resize();
    this._bindEvents();
  }

  /** Start one menu picture; `waits` collects a promise that settles when it loads or fails. */
  _startImage(src, waits) {
    const img = new Image();
    waits.push(new Promise((resolve) => {
      img.onload = resolve;
      img.onerror = resolve;
    }));
    img.src = src;
    return img;
  }

  /** Load the menu pictures. Called by boot() once the player is confirmed at the gate. */
  loadArt() {
    const waits = [];
    const load = (src) => this._startImage(src, waits);
    const loadEach = (ids, url) => Object.fromEntries(ids.map((id) => [id, load(url(id))]));
    this._classTrophyImgs = loadEach(['bronze', 'silver', 'gold'], (m) => `assets/cups/trophy-${m}.png`);
    this._officeHubImg = load('assets/ui/office-hub.png');
    this._laptopImg = load('assets/ui/laptop.png');
    this._barBgImg = load('assets/ui/bar-background.png');
    this._barFgImg = load('assets/ui/bar-foreground.png');
    this._innTvImgs = loadEach(INN_TV_WEATHERS, (id) => `assets/ui/inn-tv-${id}.png`);
    this._innGuestImgs = loadEach(INN_GUESTS, (id) => `assets/ui/inn-guest-${id}.png`);
    this._calendarImg = load('assets/ui/calendar.png');
    this._gazetteFrontImg = load('assets/ui/gazette-front.png');
    this._gazetteBackImg = load('assets/ui/gazette-back.png');
    return Promise.all(waits);
  }

  _buildBackdropCanvas() {
    const c = document.createElement('canvas');
    c.width = UI_W;
    c.height = UI_H;
    const ctx = c.getContext('2d');
    for (let x = 0; x < UI_W; x += 32) {
      ctx.fillStyle = ((x / 32) & 1) === 0 ? '#101b3d' : '#0c1532';
      ctx.fillRect(x, 0, 32, UI_H);
    }
    ctx.fillStyle = 'rgba(0, 0, 0, 0.22)';
    for (let y = 0; y < UI_H; y += 4) {
      ctx.fillRect(0, y, UI_W, 2);
    }
    return c;
  }

  resize() {
    const nextDpr = Math.min(2, window.devicePixelRatio || 1);
    const nextWidth = Math.round(UI_W * nextDpr);
    const nextHeight = Math.round(UI_H * nextDpr);
    const changed = this.dpr !== nextDpr || this.canvas.width !== nextWidth || this.canvas.height !== nextHeight;
    this.dpr = nextDpr;
    if (this.canvas.width !== nextWidth) this.canvas.width = nextWidth;
    if (this.canvas.height !== nextHeight) this.canvas.height = nextHeight;
    return changed;
  }

  _clientToLogical(clientX, clientY) {
    const rect = this.canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return { x: -1, y: -1 };
    return {
      x: ((clientX - rect.left) / rect.width) * UI_W,
      y: ((clientY - rect.top) / rect.height) * UI_H,
    };
  }

  _hitTest(x, y) {
    for (let i = this.hitItems.length - 1; i >= 0; i--) {
      const it = this.hitItems[i];
      if (it.clip) {
        if (x < it.clip.x || x > it.clip.x + it.clip.w || y < it.clip.y || y > it.clip.y + it.clip.h) {
          continue;
        }
      }
      if (x >= it.x && x <= it.x + it.w && y >= it.y && y <= it.y + it.h) {
        return it;
      }
    }
    return null;
  }

  _bindEvents() {
    window.addEventListener('pointerup', (e) => {
      const swipe = this._swipe;
      if (swipe && swipe.pointerId === e.pointerId) {
        this._swipe = null;
        if (swipe.item.onTap) swipe.item.onTap();
      }
      this.activeDragItem = null;
      this._mobileZoneDragKey = null;
      this._clearMobileDrivePreview();
    });
    window.addEventListener('pointercancel', () => {
      this._swipe = null;
      this.activeDragItem = null;
      this._mobileZoneDragKey = null;
      this._clearMobileDrivePreview();
    });

    this.canvas.addEventListener('pointermove', (e) => {
      const pt = this._clientToLogical(e.clientX, e.clientY);
      this.pointer.x = pt.x;
      this.pointer.y = pt.y;
      this.pointer.inside = true;

      if (this.activeDragItem && this.activeDragItem.onDrag) {
        this.activeDragItem.onDrag(pt.x, pt.y);
        this.canvas.style.cursor = 'ew-resize';
        return;
      }

      const swipe = this._swipe;
      if (swipe && swipe.pointerId === e.pointerId) {
        const dx = pt.x - swipe.x;
        const dy = pt.y - swipe.y;
        if (Math.max(Math.abs(dx), Math.abs(dy)) >= this.swipeMinPx) {
          this._swipe = null;
          if (Math.abs(dx) > Math.abs(dy)) swipe.item.onSwipe(dx < 0 ? 'left' : 'right');
          else swipe.item.onSwipe(dy < 0 ? 'up' : 'down');
        }
        return;
      }

      const hit = this._hitTest(pt.x, pt.y);
      const nextId = hit ? hit.id : null;

      if (nextId !== this.hoveredId) {
        this.hoveredId = nextId;
        if (hit && !hit.disabled) {
          if (hit.onHover) hit.onHover();
          if (this.callbacks.onHoverSound && hit.hoverSound !== false) {
            this.callbacks.onHoverSound();
          }
        }
      }

      if (hit && !hit.disabled) {
        this.canvas.style.cursor = hit.cursor || 'pointer';
      } else {
        this.canvas.style.cursor = 'default';
      }
    });

    this.canvas.addEventListener('pointerleave', () => {
      this.pointer.inside = false;
      this.hoveredId = null;
      this.canvas.style.cursor = 'default';
    });

    this.canvas.addEventListener('contextmenu', (e) => {
      e.preventDefault();
    });

    this.canvas.addEventListener('pointerdown', (e) => {
      if (e.button === 2) {
        e.preventDefault();
        if (this.callbacks.onAnyPointer) this.callbacks.onAnyPointer(e);
        if (this.callbacks.isMenuInputBlocked && this.callbacks.isMenuInputBlocked()) return;
        if (this.callbacks.onRightClick) this.callbacks.onRightClick();
        return;
      }
      if (e.button !== 0) return;
      if (this.callbacks.onAnyPointer) this.callbacks.onAnyPointer(e);
      if (this.callbacks.isMenuInputBlocked && this.callbacks.isMenuInputBlocked()) return;
      const pt = this._clientToLogical(e.clientX, e.clientY);
      this.pointer.x = pt.x;
      this.pointer.y = pt.y;
      const hit = this._hitTest(pt.x, pt.y);

      if (this.editingBuildName && (!hit || hit.id !== 'garage-name-input')) {
        this.commitBuildNameEdit();
      }

      if (hit) {
        if (hit.disabled) {
          if (this.callbacks.onErrorSound) this.callbacks.onErrorSound();
          return;
        }
        if (this.callbacks.onAnyClick) this.callbacks.onAnyClick(hit.id);
        if (hit.onDrag) {
          this.activeDragItem = hit;
          hit.onDrag(pt.x, pt.y);
        }
        if (hit.onSwipe) this._swipe = { item: hit, pointerId: e.pointerId, x: pt.x, y: pt.y };
        if (hit.onClick) hit.onClick();
      }
    });

    this.canvas.addEventListener('wheel', (e) => {
      const pt = this._clientToLogical(e.clientX, e.clientY);
      for (let i = this.scrollZones.length - 1; i >= 0; i--) {
        const z = this.scrollZones[i];
        if (pt.x >= z.x && pt.x <= z.x + z.w && pt.y >= z.y && pt.y <= z.y + z.h) {
          e.preventDefault();
          const cur = this.scrollOffsets[z.key] || 0;
          this.scrollOffsets[z.key] = Math.max(0, Math.min(z.maxScroll, cur + e.deltaY * 0.7));
          return;
        }
      }
      // Wheel / trackpad over a swipeable page: one step per flick.
      const hit = this._hitTest(pt.x, pt.y);
      if (!hit || !hit.onSwipe) return;
      e.preventDefault();
      if (this.callbacks.isMenuInputBlocked && this.callbacks.isMenuInputBlocked()) return;
      const now = performance.now();
      if (now - this._wheelSwipeAt < WHEEL_SWIPE_COOLDOWN_MS) return;
      this._wheelSwipeAt = now;
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) hit.onSwipe(e.deltaX > 0 ? 'left' : 'right');
      else if (e.deltaY) hit.onSwipe(e.deltaY > 0 ? 'up' : 'down');
    }, { passive: false });
  }

  startBuildNameEdit(currentName) {
    this.editingBuildName = true;
    this.editNameBuffer = String(currentName || '').toUpperCase().slice(0, 18);
    this.cursorBlink = 0;
  }

  commitBuildNameEdit() {
    if (!this.editingBuildName) return;
    this.editingBuildName = false;
    if (this.callbacks.onBuildNameCommit) {
      this.callbacks.onBuildNameCommit(this.editNameBuffer.trim() || 'CUSTOM RIG');
    }
  }

  handleTextKeyDown(e) {
    if (!this.editingBuildName) return false;
    if (e.code === 'Enter' || e.code === 'Escape') {
      this.commitBuildNameEdit();
      return true;
    }
    if (e.code === 'Backspace') {
      this.editNameBuffer = this.editNameBuffer.slice(0, -1);
      if (this.callbacks.onBuildNameCommit) {
        this.callbacks.onBuildNameCommit(this.editNameBuffer || 'CUSTOM RIG');
      }
      return true;
    }
    if (e.key && e.key.length === 1 && this.editNameBuffer.length < 18) {
      const ch = e.key.toUpperCase();
      if (/^[A-Z0-9 \-_#]$/.test(ch)) {
        this.editNameBuffer += ch;
        if (this.callbacks.onBuildNameCommit) {
          this.callbacks.onBuildNameCommit(this.editNameBuffer);
        }
      }
      return true;
    }
    return true;
  }

  resetScroll(key) {
    if (key) this.scrollOffsets[key] = 0;
    else {
      this.scrollOffsets.garageInspector = 0;
      this.scrollOffsets.facespace = 0;
      this.scrollOffsets.rainforest = 0;
      this.scrollOffsets.ledger = 0;
      this.scrollOffsets.trophyRoom = 0;
      this.scrollOffsets.practiceCustomMaps = 0;
      this.scrollOffsets.inventory = 0;
    }
  }

  ensureItemVisible(itemId) {
    const it = this.hitItems.find((h) => h.id === itemId);
    if (!it || !it.scrollKey || !it.clip) return;
    const pad = 12;
    const top = it.scrollBounds ? it.scrollBounds.y : it.y;
    const bot = it.scrollBounds ? (it.scrollBounds.y + it.scrollBounds.h) : (it.y + it.h);
    const cur = this.scrollOffsets[it.scrollKey] || 0;
    if (top < it.clip.y + pad) {
      const next = cur - (it.clip.y + pad - top);
      // Near the top of the list: snap fully up so headers/padding above the first row aren't left clipped.
      this.scrollOffsets[it.scrollKey] = next <= pad * 3 ? 0 : next;
    } else if (bot > it.clip.y + it.clip.h - pad) {
      // Never past the end of the list: the next draw would clamp it back and the menu would flicker.
      const zone = this.scrollZones.find((z) => z.key === it.scrollKey);
      const next = cur + (bot - (it.clip.y + it.clip.h - pad));
      this.scrollOffsets[it.scrollKey] = zone ? Math.min(zone.maxScroll, next) : next;
    }
  }

  activateItemById(itemId) {
    const it = this.hitItems.find((h) => h.id === itemId);
    if (!it || it.disabled) return false;
    if (it.onClick) it.onClick();
    return true;
  }

  getHitItemsByPrefix(prefix) {
    return this.hitItems.filter((h) => h.id.startsWith(prefix) && !h.disabled);
  }

  // -------------------------------------------------------------------------
  // Drawing Primitives (Consistent 16-Bit SNES Style)
  // -------------------------------------------------------------------------
  _registerHit(item) {
    this.hitItems.push(item);
  }

  _isFocused(id, focusId) {
    return Boolean(focusId && focusId === id);
  }

  _isHovered(id) {
    return Boolean(this.pointer.inside && this.hoveredId === id);
  }

  _drawFrame(ctx, x, y, w, h, fill = COL.frameBg, border = COL.frameBorder) {
    // Hard black pixel shadow
    ctx.fillStyle = COL.black;
    ctx.fillRect(x + DIM.SHADOW + 2, y + DIM.SHADOW + 2, w, h);
    // Outer black outline
    ctx.fillRect(x - 3, y - 3, w + 6, h + 6);
    // Outer border
    ctx.fillStyle = border;
    ctx.fillRect(x, y, w, h);
    // Inner bevel
    ctx.fillStyle = COL.frameInner;
    ctx.fillRect(x + 3, y + 3, w - 6, h - 6);
    // Fill
    ctx.fillStyle = fill;
    ctx.fillRect(x + 6, y + 6, w - 12, h - 12);
  }

  _drawSubPanel(ctx, x, y, w, h, fill = COL.panelBg, border = COL.frameInner) {
    ctx.fillStyle = fill;
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = border;
    ctx.lineWidth = 2;
    ctx.strokeRect(x + 1, y + 1, w - 2, h - 2);
  }

  _measurePillWidth(ctx, text, font = FONT.BODY, { minW = 0, padX = 28, maxW = Infinity } = {}) {
    ctx.save();
    ctx.font = font;
    const tw = Math.ceil(ctx.measureText(String(text || '')).width);
    ctx.restore();
    return Math.min(maxW, Math.max(minW, tw + padX));
  }

  _drawPill(ctx, x, y, w, h, text, { bg = '#1c1808', border = COL.gold, color = COL.gold, font = FONT.BODY } = {}) {
    ctx.fillStyle = COL.black;
    ctx.fillRect(x + 3, y + 3, w, h);
    ctx.fillStyle = bg;
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = border;
    ctx.lineWidth = 2;
    ctx.strokeRect(x + 1, y + 1, w - 2, h - 2);

    ctx.font = font;
    ctx.fillStyle = color;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(this._fitText(ctx, String(text || ''), w - 12), x + w * 0.5, y + h * 0.5 + 1);
  }

  _getWeatherBadgeConfig(weather, isWet = false) {
    const key = typeof weather === 'string' ? weather.trim().toLowerCase() : '';
    if (key === 'hell') {
      return { label: 'HELL', w: 58, bg: '#340d0d', border: '#ff4d4d', color: '#ff9e9e' };
    }
    if (key === 'night') {
      return { label: 'NIGHT', w: 66, bg: '#141436', border: '#7c8cff', color: '#c4cbff' };
    }
    if (key === 'storm') {
      return { label: 'STORM', w: 68, bg: '#14182c', border: '#9eb0e8', color: '#d5defc' };
    }
    if (key === 'fog') {
      return { label: 'FOG', w: 50, bg: '#2a3038', border: '#b4bec8', color: '#e4eaf0' };
    }
    if (key === 'rain' || key === 'wet' || (!key && isWet)) {
      return { label: 'WET', w: 50, bg: '#0c233c', border: COL.cyan, color: '#7ee8ff' };
    }
    return null;
  }

  _drawButton(ctx, opts) {
    const {
      id,
      x,
      y,
      w,
      h = DIM.BTN_H,
      label,
      variant = 'secondary', // 'primary' | 'secondary' | 'gold' | 'danger' | 'fp' | 'rf' | 'active'
      font = FONT.BODY,
      disabled = false,
      focusId = null,
      clip = null,
      scrollKey = null,
      scrollBounds = null,
      onClick = null,
      align = 'center',
      swatchColor = null,
      icon = null,
      iconSize = 36,
      labelOffsetY = 0,
      wrappedLines = null,
      richLines = null,
      lineH = 20,
      padX = 6,
    } = opts;

    const focused = !disabled && this._isFocused(id, focusId);
    const hovered = !disabled && this._isHovered(id);
    const lit = focused || hovered;

    const stdBtn = { bg: '#23386b', border: '#9bb8eb', hi: '#3f5ea3', lo: '#122042', text: '#ffffff' };
    const palette = {
      primary: stdBtn,
      secondary: stdBtn,
      gold: { bg: '#f5b822', border: '#fff2a6', hi: '#ffe066', lo: '#b06e08', text: '#1c1000' },
      danger: { bg: '#781d22', border: '#ff8080', hi: '#a83238', lo: '#470f13', text: '#ffffff' },
      info: { bg: '#0d4f78', border: '#6fd0ff', hi: '#1a7ab0', lo: '#063049', text: '#ffffff' },
      fp: stdBtn,
      rf: stdBtn,
      active: { bg: '#23386b', border: COL.gold, hi: '#3f5ea3', lo: '#122042', text: '#ffffff' },
    };

    const p = lit
      ? { bg: '#d93232', border: COL.gold, hi: '#ff7575', lo: '#8c1616', text: '#ffffff' }
      : (palette[variant] || palette.secondary);

    ctx.save();
    if (disabled) ctx.globalAlpha = 0.45;

    // Hard shadow
    ctx.fillStyle = COL.black;
    ctx.fillRect(x + 4, y + 4, w, h);

    // Body
    ctx.fillStyle = p.bg;
    ctx.fillRect(x, y, w, h);

    // 16-bit inner bevel
    ctx.fillStyle = p.hi;
    ctx.fillRect(x + 2, y + 2, w - 4, 3);
    ctx.fillRect(x + 2, y + 2, 3, h - 4);
    ctx.fillStyle = p.lo;
    ctx.fillRect(x + 2, y + h - 5, w - 4, 3);
    ctx.fillRect(x + w - 5, y + 2, 3, h - 4);

    // Outer border
    ctx.strokeStyle = p.border;
    ctx.lineWidth = focused ? 3 : 2;
    ctx.strokeRect(x + 1, y + 1, w - 2, h - 2);

    const centerY = y + h * 0.5 + labelOffsetY;

    if (icon) {
      const iconGap = 12;
      ctx.font = font;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      const maxTextW = Math.max(24, w - iconSize - iconGap - 24);
      const clipped = this._fitText(ctx, label, maxTextW);
      const textW = ctx.measureText(clipped).width;
      const totalW = iconSize + iconGap + textW;
      const startX = Math.round(x + (w - totalW) * 0.5);
      const iconCx = startX + iconSize * 0.5;
      const textX = startX + iconSize + iconGap;

      this._drawMenuIcon(ctx, icon, iconCx, centerY, iconSize);

      if (p.text === '#ffffff') {
        ctx.fillStyle = COL.black;
        ctx.fillText(clipped, textX + 1.5, centerY + 2);
      }
      ctx.fillStyle = p.text;
      ctx.fillText(clipped, textX, centerY + 0.5);
    } else if (Array.isArray(richLines) && richLines.length > 0) {
      const textX = align === 'left' ? x + padX : x + 6;
      const textMaxW = w - padX - (align === 'left' ? padX : 12);
      const totalTextH = richLines.reduce((sum, line) => sum + lineH + (line.gapAfter || 0), 0);
      const firstLineY = y + Math.max(4, (h - totalTextH) * 0.5) + labelOffsetY;
      this._drawMdLines(ctx, richLines, textX, firstLineY, textMaxW, lineH, richLines.length, font, {
        baseColor: p.text,
        align: align === 'left' ? 'left' : 'center',
        shadow: p.text === '#ffffff',
      });
    } else if (Array.isArray(wrappedLines) && wrappedLines.length > 0) {
      const textX = align === 'left' ? x + padX : x + w * 0.5;
      ctx.font = font;
      ctx.textAlign = align === 'left' ? 'left' : 'center';
      ctx.textBaseline = 'middle';
      const totalTextH = wrappedLines.length * lineH;
      const firstLineCy = y + (h - totalTextH) * 0.5 + lineH * 0.5 + labelOffsetY;
      for (let i = 0; i < wrappedLines.length; i++) {
        const ly = firstLineCy + i * lineH;
        const line = wrappedLines[i];
        if (p.text === '#ffffff') {
          ctx.fillStyle = COL.black;
          ctx.fillText(line, textX + 1.5, ly + 1.5);
        }
        ctx.fillStyle = p.text;
        ctx.fillText(line, textX, ly);
      }
    } else {
      // Optional color swatch
      let textX = align === 'left' ? x + padX : x + w * 0.5;
      if (swatchColor) {
        const sw = 10;
        const sx = x + 6;
        const sy = Math.round(y + (h - sw) * 0.5);
        ctx.fillStyle = swatchColor;
        ctx.fillRect(sx, sy, sw, sw);
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1;
        ctx.strokeRect(sx + 0.5, sy + 0.5, sw - 1, sw - 1);
        if (align === 'left') textX = sx + sw + 5;
        else textX = x + 10 + (w - 10) * 0.5;
      }

      // Label
      ctx.font = font;
      ctx.textAlign = align === 'left' ? 'left' : 'center';
      ctx.textBaseline = 'middle';
      const maxW = w - (swatchColor ? 24 : 8);
      const clipped = this._fitText(ctx, label, maxW);
      if (p.text === '#ffffff') {
        ctx.fillStyle = COL.black;
        ctx.fillText(clipped, textX + 1.5, centerY + 2);
      }
      ctx.fillStyle = p.text;
      ctx.fillText(clipped, textX, centerY + 0.5);
    }

    ctx.restore();

    if (id && onClick) {
      this._registerHit({ id, x, y, w, h, disabled, clip, scrollKey, scrollBounds, onClick });
    }
  }

  _drawMenuIcon(ctx, icon, cx, cy, size = 36) {
    const r = size * 0.5;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    if (icon === 'tournament') {
      // Gold Championship Trophy
      ctx.strokeStyle = '#080e1a';
      ctx.lineWidth = 3;
      // Handles
      ctx.strokeStyle = '#ffe066';
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.arc(-r * 0.52, -r * 0.18, r * 0.28, Math.PI * 0.55, Math.PI * 1.45);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(r * 0.52, -r * 0.18, r * 0.28, -Math.PI * 0.45, Math.PI * 0.45);
      ctx.stroke();
      // Cup body
      ctx.fillStyle = '#ffd23f';
      ctx.strokeStyle = '#080e1a';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(-r * 0.52, -r * 0.65);
      ctx.lineTo(r * 0.52, -r * 0.65);
      ctx.lineTo(r * 0.36, r * 0.08);
      ctx.quadraticCurveTo(0, r * 0.32, -r * 0.36, r * 0.08);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      // Highlight stripe
      ctx.fillStyle = '#fff3a8';
      ctx.fillRect(-r * 0.32, -r * 0.52, r * 0.16, r * 0.48);
      // Stem & base
      ctx.fillStyle = '#e59f16';
      ctx.fillRect(-r * 0.14, r * 0.20, r * 0.28, r * 0.32);
      ctx.strokeRect(-r * 0.14, r * 0.20, r * 0.28, r * 0.32);
      ctx.fillStyle = '#ffd23f';
      ctx.fillRect(-r * 0.46, r * 0.50, r * 0.92, r * 0.24);
      ctx.strokeRect(-r * 0.46, r * 0.50, r * 0.92, r * 0.24);
    } else if (icon === 'contest') {
      // Checkered Racing Flag on Gold Pole
      ctx.strokeStyle = '#080e1a';
      ctx.lineWidth = 2;
      // Pole
      ctx.fillStyle = '#ffd23f';
      ctx.fillRect(-r * 0.56, -r * 0.72, r * 0.16, r * 1.46);
      ctx.strokeRect(-r * 0.56, -r * 0.72, r * 0.16, r * 1.46);
      // Finial ball
      ctx.beginPath();
      ctx.arc(-r * 0.48, -r * 0.76, r * 0.14, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      // Flag body (4x3 checkered grid)
      const fx0 = -r * 0.40;
      const fy0 = -r * 0.68;
      const fw0 = r * 1.12;
      const fh0 = r * 0.84;
      const cols = 4;
      const rows = 3;
      const cw = fw0 / cols;
      const ch = fh0 / rows;
      for (let rr = 0; rr < rows; rr++) {
        for (let cc = 0; cc < cols; cc++) {
          ctx.fillStyle = (rr + cc) % 2 === 0 ? '#ffffff' : '#141e38';
          ctx.fillRect(fx0 + cc * cw, fy0 + rr * ch, cw + 0.5, ch + 0.5);
        }
      }
      ctx.strokeStyle = '#080e1a';
      ctx.lineWidth = 2;
      ctx.strokeRect(fx0, fy0, fw0, fh0);
      // Gold accent trim on top/bottom of flag
      ctx.fillStyle = '#ffd23f';
      ctx.fillRect(fx0, fy0 - 1, fw0, 2);
    } else if (icon === 'timetrial') {
      // Stopwatch
      // Top crown + side button
      ctx.fillStyle = '#c8dcff';
      ctx.strokeStyle = '#080e1a';
      ctx.lineWidth = 2;
      ctx.fillRect(-r * 0.20, -r * 0.84, r * 0.40, r * 0.20);
      ctx.strokeRect(-r * 0.20, -r * 0.84, r * 0.40, r * 0.20);
      ctx.save();
      ctx.rotate(Math.PI * 0.25);
      ctx.fillRect(-r * 0.12, -r * 0.82, r * 0.24, r * 0.18);
      ctx.strokeRect(-r * 0.12, -r * 0.82, r * 0.24, r * 0.18);
      ctx.restore();
      // Outer bezel
      ctx.beginPath();
      ctx.arc(0, r * 0.08, r * 0.66, 0, Math.PI * 2);
      ctx.fillStyle = '#9ecbff';
      ctx.fill();
      ctx.stroke();
      // Dial face
      ctx.beginPath();
      ctx.arc(0, r * 0.08, r * 0.49, 0, Math.PI * 2);
      ctx.fillStyle = '#0c1633';
      ctx.fill();
      // Sweep arc
      ctx.beginPath();
      ctx.moveTo(0, r * 0.08);
      ctx.arc(0, r * 0.08, r * 0.42, -Math.PI * 0.5, Math.PI * 0.15);
      ctx.closePath();
      ctx.fillStyle = 'rgba(53, 208, 255, 0.35)';
      ctx.fill();
      // Hands
      ctx.strokeStyle = '#ffd23f';
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.moveTo(0, r * 0.08);
      ctx.lineTo(0, -r * 0.28);
      ctx.moveTo(0, r * 0.08);
      ctx.lineTo(r * 0.30, r * 0.20);
      ctx.stroke();
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(0, r * 0.08, r * 0.09, 0, Math.PI * 2);
      ctx.fill();
    } else if (icon === 'online') {
      // Globe with network grid
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.68, 0, Math.PI * 2);
      ctx.fillStyle = '#1458a8';
      ctx.fill();
      ctx.strokeStyle = '#080e1a';
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.strokeStyle = '#7ce8ff';
      ctx.lineWidth = 1.8;
      // Equator + parallels
      ctx.beginPath();
      ctx.moveTo(-r * 0.66, 0);
      ctx.lineTo(r * 0.66, 0);
      ctx.moveTo(-r * 0.54, -r * 0.34);
      ctx.lineTo(r * 0.54, -r * 0.34);
      ctx.moveTo(-r * 0.54, r * 0.34);
      ctx.lineTo(r * 0.54, r * 0.34);
      ctx.stroke();
      // Meridians
      ctx.beginPath();
      ctx.ellipse(0, 0, r * 0.34, r * 0.66, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.66, 0, Math.PI * 2);
      ctx.stroke();
      // Signal dot
      ctx.fillStyle = '#38d86b';
      ctx.beginPath();
      ctx.arc(r * 0.48, -r * 0.48, r * 0.18, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#080e1a';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    } else if (icon === 'build' || icon === 'garage') {
      // Mechanic Wrench (and gear accent for garage)
      if (icon === 'garage') {
        // Gear behind wrench
        ctx.fillStyle = '#ffd23f';
        ctx.strokeStyle = '#080e1a';
        ctx.lineWidth = 1.8;
        const gCx = r * 0.24;
        const gCy = r * 0.22;
        for (let i = 0; i < 6; i++) {
          const a = (i * Math.PI) / 3;
          ctx.save();
          ctx.translate(gCx, gCy);
          ctx.rotate(a);
          ctx.fillRect(-r * 0.11, -r * 0.44, r * 0.22, r * 0.88);
          ctx.restore();
        }
        ctx.beginPath();
        ctx.arc(gCx, gCy, r * 0.32, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#1a2c54';
        ctx.beginPath();
        ctx.arc(gCx, gCy, r * 0.13, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.save();
      ctx.rotate(-Math.PI * 0.25);
      // Handle
      ctx.fillStyle = '#dce8ff';
      ctx.strokeStyle = '#080e1a';
      ctx.lineWidth = 2;
      ctx.fillRect(-r * 0.16, -r * 0.18, r * 0.32, r * 0.88);
      ctx.strokeRect(-r * 0.16, -r * 0.18, r * 0.32, r * 0.88);
      // Open jaw head
      ctx.beginPath();
      ctx.arc(0, -r * 0.36, r * 0.38, Math.PI * 0.2, Math.PI * 0.8, true);
      ctx.lineTo(-r * 0.18, -r * 0.22);
      ctx.lineTo(-r * 0.18, -r * 0.48);
      ctx.lineTo(r * 0.18, -r * 0.48);
      ctx.lineTo(r * 0.18, -r * 0.22);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    } else if (icon === 'facespace') {
      // Price Tag / Classifieds Marketplace
      ctx.save();
      ctx.rotate(-0.22);
      ctx.fillStyle = '#4da2ff';
      ctx.strokeStyle = '#080e1a';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(-r * 0.62, -r * 0.12);
      ctx.lineTo(-r * 0.16, -r * 0.58);
      ctx.lineTo(r * 0.62, -r * 0.58);
      ctx.lineTo(r * 0.62, r * 0.34);
      ctx.lineTo(-r * 0.16, r * 0.34);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      // Tag hole
      ctx.fillStyle = '#0c1633';
      ctx.beginPath();
      ctx.arc(-r * 0.24, -r * 0.12, r * 0.12, 0, Math.PI * 2);
      ctx.fill();
      // Dollar sign
      ctx.fillStyle = '#ffffff';
      ctx.font = `900 ${Math.round(size * 0.44)}px "Courier New", Consolas, monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('$', r * 0.20, -r * 0.10);
      ctx.restore();
    } else if (icon === 'rainforest') {
      // Shipping Crate / Package
      ctx.fillStyle = '#e89b3c';
      ctx.strokeStyle = '#080e1a';
      ctx.lineWidth = 2;
      ctx.fillRect(-r * 0.64, -r * 0.56, r * 1.28, r * 1.12);
      ctx.strokeRect(-r * 0.64, -r * 0.56, r * 1.28, r * 1.12);
      // Top flap band
      ctx.fillStyle = '#f5be6b';
      ctx.fillRect(-r * 0.64, -r * 0.56, r * 1.28, r * 0.34);
      ctx.strokeRect(-r * 0.64, -r * 0.56, r * 1.28, r * 0.34);
      // Center tape
      ctx.fillStyle = '#fff2c2';
      ctx.fillRect(-r * 0.15, -r * 0.56, r * 0.30, r * 0.62);
      ctx.strokeRect(-r * 0.15, -r * 0.56, r * 0.30, r * 0.62);
      // Smile arrow
      ctx.strokeStyle = '#080e1a';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.arc(0, r * 0.12, r * 0.34, Math.PI * 0.18, Math.PI * 0.82);
      ctx.stroke();
    } else if (icon === 'practice') {
      // Checkered Racing Flag
      // Pole
      ctx.strokeStyle = '#dce8ff';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(-r * 0.52, -r * 0.66);
      ctx.lineTo(-r * 0.52, r * 0.72);
      ctx.stroke();
      // Flag grid (4x3)
      const fx = -r * 0.46;
      const fy = -r * 0.64;
      const fw = r * 1.08;
      const fh = r * 0.78;
      const cw = fw / 4;
      const ch = fh / 3;
      for (let row = 0; row < 3; row++) {
        for (let col = 0; col < 4; col++) {
          ctx.fillStyle = (row + col) % 2 === 0 ? '#ffffff' : '#111828';
          ctx.fillRect(fx + col * cw, fy + row * ch, cw + 0.5, ch + 0.5);
        }
      }
      ctx.strokeStyle = '#080e1a';
      ctx.lineWidth = 2;
      ctx.strokeRect(fx, fy, fw, fh);
    } else if (icon === 'job') {
      // Briefcase with Dollar Sign
      ctx.strokeStyle = '#080e1a';
      ctx.lineWidth = 2;
      // Handle
      ctx.strokeStyle = '#ffd23f';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(-r * 0.26, -r * 0.42);
      ctx.lineTo(-r * 0.26, -r * 0.66);
      ctx.lineTo(r * 0.26, -r * 0.66);
      ctx.lineTo(r * 0.26, -r * 0.42);
      ctx.stroke();
      // Body
      ctx.fillStyle = '#29a855';
      ctx.strokeStyle = '#080e1a';
      ctx.lineWidth = 2;
      ctx.fillRect(-r * 0.66, -r * 0.42, r * 1.32, r * 0.98);
      ctx.strokeRect(-r * 0.66, -r * 0.42, r * 1.32, r * 0.98);
      // Flap divider
      ctx.fillStyle = '#38d86b';
      ctx.fillRect(-r * 0.66, -r * 0.42, r * 1.32, r * 0.34);
      ctx.strokeRect(-r * 0.66, -r * 0.42, r * 1.32, r * 0.34);
      // Dollar emblem
      ctx.fillStyle = '#ffd23f';
      ctx.font = `900 ${Math.round(size * 0.42)}px "Courier New", Consolas, monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('$', 0, r * 0.22);
    }

    ctx.restore();
  }

  _fitText(ctx, text, maxW) {
    return fitText(ctx, text, maxW);
  }

  /** Largest of `fonts` that holds a wording of `text` uncut; leaves ctx.font set and returns the text. */
  _fitHeadline(ctx, text, maxW, fonts) {
    for (const font of fonts) {
      ctx.font = font;
      const fits = fittingVariant(ctx, text, maxW);
      if (fits !== null) return fits;
    }
    return this._fitText(ctx, text, maxW);
  }

  _wrapLines(ctx, text, maxW) {
    const paragraphs = String(text ?? '').split(/\r?\n/);
    const lines = [];
    for (const para of paragraphs) {
      const words = para.split(/\s+/);
      let cur = '';
      for (const w of words) {
        if (!w) continue;
        const test = cur ? `${cur} ${w}` : w;
        if (ctx.measureText(test).width <= maxW) {
          cur = test;
        } else {
          if (cur) lines.push(cur);
          if (ctx.measureText(w).width <= maxW) {
            cur = w;
          } else {
            let chunk = '';
            for (const ch of w) {
              if (chunk && ctx.measureText(chunk + ch).width > maxW) {
                lines.push(chunk);
                chunk = ch;
              } else {
                chunk += ch;
              }
            }
            cur = chunk;
          }
        }
      }
      if (cur) lines.push(cur);
    }
    return lines.length > 0 ? lines : [''];
  }

  _drawWrappedText(ctx, text, x, y, maxW, lineH, maxLines = 4) {
    const lines = this._wrapLines(ctx, text, maxW);
    const count = Math.min(lines.length, maxLines);
    for (let i = 0; i < count; i++) {
      let line = lines[i];
      if (i === count - 1 && lines.length > maxLines) {
        line = this._fitText(ctx, `${line}…`, maxW);
      }
      ctx.fillText(line, x, y + i * lineH);
    }
    return count * lineH;
  }

  _parseCssFont(font) {
    const str = String(font || FONT.BODY);
    const match = str.match(/^(italic\s+)?(?:(normal|bold|[1-9]00)\s+)?(\d+(?:\.\d+)?px)\s+(.+)$/i);
    if (!match) {
      return { italic: false, weight: '700', size: '20px', family: '"Courier New", Consolas, monospace' };
    }
    return {
      italic: Boolean(match[1]),
      weight: match[2] || '700',
      size: match[3],
      family: match[4],
    };
  }

  _fontForMdRun(baseFont, run = {}, { heading = false } = {}) {
    const parsed = this._parseCssFont(baseFont);
    const italic = parsed.italic || Boolean(run.italic);
    let weight = parsed.weight;
    if (run.bold || heading) weight = '900';
    else if (run.code) weight = '700';
    const style = italic ? 'italic ' : '';
    return `${style}${weight} ${parsed.size} ${parsed.family}`;
  }

  _colorForMdRun(run = {}, { heading = false, quote = false, codeBlock = false, baseColor = '#ffffff' } = {}) {
    if (run.code || codeBlock) return COL.cyan;
    if (run.link) return '#7ec8ff';
    if (heading || run.bold) return heading ? COL.gold : '#fff6c8';
    if (quote || run.italic) return quote ? '#b7c7e6' : '#d7e4ff';
    if (run.strike) return '#9aa8c4';
    return baseColor;
  }

  _measureMdRun(ctx, run, baseFont, opts = {}) {
    ctx.font = this._fontForMdRun(baseFont, run, opts);
    return ctx.measureText(run.text || '').width;
  }

  _wrapMdRuns(ctx, runs, maxW, baseFont, opts = {}) {
    const source = Array.isArray(runs) && runs.length ? runs : [{ text: '' }];
    const lines = [];
    let cur = [];
    let curW = 0;

    const pushLine = () => {
      lines.push(cur.length ? cur : [{ text: '' }]);
      cur = [];
      curW = 0;
    };

    const appendPiece = (piece) => {
      const w = this._measureMdRun(ctx, piece, baseFont, opts);
      if (cur.length && curW + w > maxW) pushLine();
      if (!cur.length && w > maxW) {
        // Hard-break oversized single tokens
        let text = piece.text || '';
        while (text) {
          let lo = 1;
          let hi = text.length;
          let fit = 1;
          while (lo <= hi) {
            const mid = (lo + hi) >> 1;
            const trial = { ...piece, text: text.slice(0, mid) };
            if (this._measureMdRun(ctx, trial, baseFont, opts) <= maxW) {
              fit = mid;
              lo = mid + 1;
            } else {
              hi = mid - 1;
            }
          }
          cur.push({ ...piece, text: text.slice(0, fit) });
          pushLine();
          text = text.slice(fit);
        }
        return;
      }
      cur.push(piece);
      curW += w;
    };

    for (const run of source) {
      const parts = String(run.text ?? '').split(/(\s+)/);
      for (const part of parts) {
        if (!part) continue;
        if (!cur.length && /^\s+$/.test(part)) continue; // no leading wrap spaces
        appendPiece({ ...run, text: part });
      }
    }
    if (cur.length) pushLine();
    return lines.length ? lines : [[{ text: '' }]];
  }

  /**
   * Flatten markdown blocks into drawable rich lines for the quiz modal.
   * Each line: { runs, kind, prefix, codeBlock, quote, heading, gapAfter }
   */
  _layoutMdBlocks(ctx, blocks, maxW, baseFont, lineH) {
    const out = [];
    const listGap = Math.max(2, Math.round(lineH * 0.15));

    for (let bi = 0; bi < blocks.length; bi++) {
      const block = blocks[bi];
      if (block.type === 'blank') {
        if (out.length) out[out.length - 1].gapAfter = Math.max(out[out.length - 1].gapAfter || 0, Math.round(lineH * 0.35));
        continue;
      }

      if (block.type === 'code') {
        const codeText = (block.runs || []).map((r) => r.text).join('');
        const codeLines = String(codeText).split('\n');
        const codeFont = this._fontForMdRun(baseFont, { code: true });
        const padX = 8;
        const innerW = Math.max(20, maxW - padX * 2);
        for (let ci = 0; ci < codeLines.length; ci++) {
          ctx.font = codeFont;
          const wrapped = this._wrapLines(ctx, codeLines[ci] || ' ', innerW);
          for (let wi = 0; wi < wrapped.length; wi++) {
            out.push({
              runs: [{ text: wrapped[wi], code: true }],
              kind: 'code',
              codeBlock: true,
              codePadX: padX,
              heading: false,
              quote: false,
              prefix: '',
              gapAfter: 0,
            });
          }
        }
        if (out.length) out[out.length - 1].gapAfter = Math.max(4, Math.round(lineH * 0.25));
        continue;
      }

      const heading = block.type === 'heading';
      const quote = block.type === 'quote';
      let prefix = '';
      let contentRuns = block.runs || [{ text: '' }];
      let contentMaxW = maxW;

      if (block.type === 'list') {
        prefix = block.ordered ? `${block.index || 1}. ` : '• ';
        ctx.font = this._fontForMdRun(baseFont, { bold: true });
        contentMaxW = Math.max(20, maxW - ctx.measureText(prefix).width);
      } else if (quote) {
        contentMaxW = Math.max(20, maxW - 14);
      }

      const wrapped = this._wrapMdRuns(ctx, contentRuns, contentMaxW, baseFont, { heading });
      wrapped.forEach((runs, idx) => {
        out.push({
          runs,
          kind: block.type,
          heading,
          quote,
          codeBlock: false,
          prefix: idx === 0 ? prefix : (prefix ? ' '.repeat(prefix.length) : ''),
          gapAfter: idx === wrapped.length - 1 ? (heading ? listGap + 2 : listGap) : 0,
        });
      });
    }

    return out.length ? out : [{ runs: [{ text: '' }], kind: 'paragraph', prefix: '', gapAfter: 0 }];
  }

  _measureMdLineWidth(ctx, line, baseFont) {
    let w = 0;
    if (line.prefix) {
      ctx.font = this._fontForMdRun(baseFont, { bold: true });
      w += ctx.measureText(line.prefix).width;
    }
    for (const run of line.runs || []) {
      w += this._measureMdRun(ctx, run, baseFont, { heading: line.heading });
    }
    return w;
  }

  _fitMdLine(ctx, line, maxW, baseFont) {
    const fitted = {
      ...line,
      runs: (line.runs || []).map((r) => ({ ...r })),
    };
    if (this._measureMdLineWidth(ctx, fitted, baseFont) <= maxW) return fitted;

    // Shrink from the end until it fits with an ellipsis on the last run
    while (fitted.runs.length > 1 && this._measureMdLineWidth(ctx, fitted, baseFont) > maxW) {
      const last = fitted.runs[fitted.runs.length - 1];
      if (last.text.length <= 1) fitted.runs.pop();
      else last.text = last.text.slice(0, -1);
    }
    if (!fitted.runs.length) fitted.runs = [{ text: '…' }];
    const last = fitted.runs[fitted.runs.length - 1];
    let text = `${last.text.replace(/…$/g, '')}…`;
    last.text = text;
    while (text.length > 1 && this._measureMdLineWidth(ctx, fitted, baseFont) > maxW) {
      text = `${text.slice(0, -2)}…`;
      last.text = text;
    }
    return fitted;
  }

  _drawMdLines(ctx, lines, x, y, maxW, lineH, maxLines, baseFont, {
    baseColor = '#ffffff',
    align = 'left',
    shadow = false,
  } = {}) {
    const visible = Math.min(lines.length, maxLines);
    let cy = y;

    // Precompute code-block background spans
    const codeSpans = [];
    let spanStart = -1;
    for (let i = 0; i < visible; i++) {
      if (lines[i].codeBlock) {
        if (spanStart < 0) spanStart = i;
      } else if (spanStart >= 0) {
        codeSpans.push([spanStart, i - 1]);
        spanStart = -1;
      }
    }
    if (spanStart >= 0) codeSpans.push([spanStart, visible - 1]);

    const lineY = (idx) => {
      let yy = y;
      for (let i = 0; i < idx; i++) yy += lineH + (lines[i].gapAfter || 0);
      return yy;
    };

    for (const [a, b] of codeSpans) {
      const top = lineY(a) - 3;
      let bottom = lineY(b) + lineH + 3;
      ctx.fillStyle = '#071022';
      ctx.fillRect(x - 4, top, maxW + 8, bottom - top);
      ctx.strokeStyle = '#1e3a66';
      ctx.lineWidth = 1;
      ctx.strokeRect(x - 4, top, maxW + 8, bottom - top);
    }

    for (let i = 0; i < visible; i++) {
      let line = lines[i];
      if (i === visible - 1 && lines.length > maxLines) {
        line = this._fitMdLine(ctx, line, maxW, baseFont);
      }
      cy = lineY(i);

      if (line.quote) {
        ctx.fillStyle = '#355485';
        ctx.fillRect(x, cy, 3, lineH - 2);
      }

      let tx = line.quote ? x + 10 : x;
      if (line.codeBlock) tx = x + (line.codePadX || 8);

      if (align === 'center' && !line.codeBlock && !line.quote) {
        const lw = this._measureMdLineWidth(ctx, line, baseFont);
        tx = x + Math.max(0, (maxW - lw) * 0.5);
      }

      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';

      if (line.prefix) {
        ctx.font = this._fontForMdRun(baseFont, { bold: true });
        const prefixColor = COL.gold;
        if (shadow) {
          ctx.fillStyle = COL.black;
          ctx.fillText(line.prefix, tx + 1.5, cy + 1.5);
        }
        ctx.fillStyle = prefixColor;
        ctx.fillText(line.prefix, tx, cy);
        tx += ctx.measureText(line.prefix).width;
      }

      for (const run of line.runs || []) {
        const font = this._fontForMdRun(baseFont, run, { heading: line.heading });
        ctx.font = font;
        const color = this._colorForMdRun(run, {
          heading: line.heading,
          quote: line.quote,
          codeBlock: line.codeBlock,
          baseColor,
        });
        const text = run.text || '';
        const w = ctx.measureText(text).width;

        if (run.code && !line.codeBlock) {
          ctx.fillStyle = '#071022';
          ctx.fillRect(tx - 2, cy + 1, w + 4, lineH - 2);
          ctx.strokeStyle = '#1e3a66';
          ctx.lineWidth = 1;
          ctx.strokeRect(tx - 2, cy + 1, w + 4, lineH - 2);
        }

        if (shadow && !run.code && !line.codeBlock) {
          ctx.fillStyle = COL.black;
          ctx.fillText(text, tx + 1.5, cy + 1.5);
        }
        ctx.fillStyle = color;
        ctx.fillText(text, tx, cy);

        if (run.link || run.strike) {
          ctx.strokeStyle = color;
          ctx.lineWidth = 1;
          const underlineY = run.strike ? cy + lineH * 0.55 : cy + lineH - 3;
          ctx.beginPath();
          ctx.moveTo(tx, underlineY);
          ctx.lineTo(tx + w, underlineY);
          ctx.stroke();
        }

        tx += w;
      }
    }

    let totalH = 0;
    for (let i = 0; i < visible; i++) totalH += lineH + (lines[i].gapAfter || 0);
    return totalH;
  }

  _drawStars(ctx, x, y, rating, color, size = 14, gap = 4, total = 5) {
    const r = Math.max(0, Math.min(total, Number(rating) || 0));
    ctx.save();
    for (let i = 1; i <= total; i++) {
      const cx = x + (i - 1) * (size + gap) + size * 0.5;
      const cy = y + size * 0.5;
      const fillMode = r >= i ? 'full' : (r >= i - 0.5 ? 'half' : 'empty');
      this._drawSingleStar(ctx, cx, cy, size * 0.48, color, fillMode);
    }
    ctx.restore();
  }

  _drawSingleStar(ctx, cx, cy, radius, color, mode) {
    const pts = [];
    for (let i = 0; i < 10; i++) {
      const rad = (i & 1) === 0 ? radius : radius * 0.45;
      const ang = -Math.PI / 2 + (i * Math.PI) / 5;
      pts.push([cx + Math.cos(ang) * rad, cy + Math.sin(ang) * rad]);
    }
    const trace = () => {
      ctx.beginPath();
      ctx.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
      ctx.closePath();
    };

    trace();
    ctx.fillStyle = '#273754';
    ctx.fill();

    if (mode === 'full') {
      trace();
      ctx.fillStyle = color;
      ctx.fill();
    } else if (mode === 'half') {
      ctx.save();
      ctx.beginPath();
      ctx.rect(cx - radius - 1, cy - radius - 1, radius + 1, radius * 2 + 2);
      ctx.clip();
      trace();
      ctx.fillStyle = color;
      ctx.fill();
      ctx.restore();
    }
  }

  _drawScrollbar(ctx, x, y, h, scrollTop, contentH, viewH) {
    if (contentH <= viewH) return;
    const trackW = 8;
    ctx.fillStyle = '#091124';
    ctx.fillRect(x, y, trackW, h);
    ctx.strokeStyle = '#2d4c94';
    ctx.lineWidth = 1;
    ctx.strokeRect(x + 0.5, y + 0.5, trackW - 1, h - 1);

    const thumbH = Math.max(24, Math.round((viewH / contentH) * h));
    const maxScroll = Math.max(1, contentH - viewH);
    const thumbY = y + Math.round((scrollTop / maxScroll) * (h - thumbH));
    ctx.fillStyle = '#52e5ff';
    ctx.fillRect(x + 1, thumbY, trackW - 2, thumbH);
  }

  _drawPartIconBox(ctx, x, y, size, partId, borderColor, assets, emptyLabel = '') {
    ctx.fillStyle = '#0b1426';
    ctx.fillRect(x, y, size, size);

    const img = partId && assets && assets.partIcons ? assets.partIcons.get(partId) : null;
    if (img) {
      ctx.save();
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(img, x + 2, y + 2, size - 4, size - 4);
      ctx.restore();
      ctx.strokeStyle = borderColor || COL.cardBorder;
      ctx.lineWidth = 2;
      ctx.strokeRect(x + 1, y + 1, size - 2, size - 2);
    } else {
      ctx.save();
      ctx.setLineDash([4, 3]);
      ctx.strokeStyle = borderColor || '#355485';
      ctx.lineWidth = 2;
      ctx.strokeRect(x + 1, y + 1, size - 2, size - 2);
      ctx.restore();
      if (emptyLabel) {
        ctx.font = FONT.SMALL;
        ctx.fillStyle = borderColor === COL.red ? COL.red : COL.textDim;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(emptyLabel, x + size * 0.5, y + size * 0.5);
      }
    }
  }

  _drawNoticeToast(ctx, msg, x, y, w, h = 30) {
    if (!msg) return;
    ctx.fillStyle = '#2d240c';
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = COL.gold;
    ctx.lineWidth = 2;
    ctx.strokeRect(x + 1, y + 1, w - 2, h - 2);
    ctx.font = FONT.SMALL;
    ctx.fillStyle = COL.gold;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(this._fitText(ctx, msg, w - 16), x + 10, y + h * 0.5 + 1);
  }

  _clearedTrophyMetal(vm, cupId) {
    const classId = getHighestClearedClassId(vm && vm.cupClears, cupId);
    return (classId && CLASS_TROPHY_METAL[classId]) || null;
  }

  _drawClassTrophy(ctx, bx, by, bw, bh, metal) {
    const img = this._classTrophyImgs && this._classTrophyImgs[metal];
    if (!img || !img.complete || !img.naturalWidth) return;
    const th = Math.min(92, Math.max(48, bh - 20));
    const tw = Math.round((img.naturalWidth / img.naturalHeight) * th);
    const x = Math.round(bx + bw - tw - 10);
    const y = Math.round(by + (bh - th) * 0.5);
    ctx.save();
    ctx.beginPath();
    ctx.rect(bx + 3, by + 3, bw - 6, bh - 6);
    ctx.clip();
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(img, x, y, tw, th);
    ctx.restore();
  }

  _drawTournamentCupCards(ctx, vm, { innerX, innerW, cupY, cupH, gap, cardW, activeCup, focusId, idPrefix, onSelect }) {
    CUPS.forEach((cup, idx) => {
      const bx = innerX + idx * (cardW + gap);
      const bw = idx === CUPS.length - 1 ? (innerX + innerW - bx) : cardW;
      const id = `${idPrefix}-${idx}`;
      const active = cup.id === activeCup.id;
      const focused = this._isFocused(id, focusId);
      const hovered = this._isHovered(id);
      const lit = focused || hovered;

      ctx.fillStyle = COL.black;
      ctx.fillRect(bx + 3, cupY + 3, bw, cupH);

      const bg = lit
        ? '#c92a2a'
        : active
          ? (cup.symbol === 'CIRCLE' ? '#134726' : (cup.symbol === 'DIAMOND' ? '#4a1224' : '#153b7a'))
          : '#0c1633';
      const border = (lit || active) ? (lit ? COL.gold : cup.color) : '#5f86c9';

      ctx.fillStyle = bg;
      ctx.fillRect(bx, cupY, bw, cupH);
      ctx.strokeStyle = border;
      ctx.lineWidth = (focused || active) ? 3 : 2;
      ctx.strokeRect(bx + 1, cupY + 1, bw - 2, cupH - 2);

      // Large Cup Symbol on left, highest cleared class trophy on right
      const trophyMetal = this._clearedTrophyMetal(vm, cup.id);
      const trophyReserve = trophyMetal ? 88 : 12;
      const symSize = 58;
      this._drawCupSymbol(ctx, bx + 44, cupY + Math.round(cupH * 0.5), symSize, cup);

      const tx = bx + 86;
      const titleMaxW = Math.max(72, bw - 86 - trophyReserve);
      const words = String(cup.shortName || '').trim().split(/\s+/).filter(Boolean);
      const titleLines = words.length >= 2 ? [words[0], words.slice(1).join(' ')] : [cup.shortName || ''];

      ctx.font = FONT.TITLE;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      if (titleLines.length >= 2) {
        const line1 = this._fitText(ctx, titleLines[0], titleMaxW);
        const line2 = this._fitText(ctx, titleLines[1], titleMaxW);
        ctx.fillStyle = COL.black;
        ctx.fillText(line1, tx + 2, cupY + 10);
        ctx.fillText(line2, tx + 2, cupY + 44);
        ctx.fillStyle = (active || lit) ? '#ffffff' : '#dce8ff';
        ctx.fillText(line1, tx, cupY + 8);
        ctx.fillText(line2, tx, cupY + 42);
      } else {
        const line1 = this._fitText(ctx, titleLines[0], titleMaxW);
        ctx.fillStyle = COL.black;
        ctx.fillText(line1, tx + 2, cupY + 24);
        ctx.fillStyle = (active || lit) ? '#ffffff' : '#dce8ff';
        ctx.fillText(line1, tx, cupY + 22);
      }

      // Cup Badge (laps / scale + cash multiplier, without "6 ROUNDS")
      ctx.font = FONT.BODY;
      const multLabel = cup.cashMult ? `${cup.cashMult}X CASH` : '';
      const rawBadge = [cup.badge, multLabel].filter(Boolean).join(' • ');
      const badgeTxt = this._fitText(ctx, rawBadge, titleMaxW);
      ctx.fillStyle = COL.black;
      ctx.fillText(badgeTxt, tx + 2, cupY + 85);
      ctx.fillStyle = lit ? COL.gold : cup.color;
      ctx.fillText(badgeTxt, tx, cupY + 83);

      if (trophyMetal) this._drawClassTrophy(ctx, bx, cupY, bw, cupH, trophyMetal);

      this._registerHit({
        id,
        x: bx,
        y: cupY,
        w: bw,
        h: cupH,
        onClick: () => onSelect(cup.id),
      });
    });
  }

  _drawCupSymbol(ctx, cx, cy, size, cup) {
    const half = size * 0.5;
    ctx.save();
    if (cup.symbol === 'CIRCLE') {
      ctx.beginPath();
      ctx.arc(cx, cy, half, 0, Math.PI * 2);
      ctx.fillStyle = '#091810';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(cx, cy, half - 1.5, 0, Math.PI * 2);
      ctx.fillStyle = cup.color || '#38d86b';
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    } else if (cup.symbol === 'DIAMOND') {
      ctx.beginPath();
      ctx.moveTo(cx, cy - half);
      ctx.lineTo(cx + half, cy);
      ctx.lineTo(cx, cy + half);
      ctx.lineTo(cx - half, cy);
      ctx.closePath();
      ctx.fillStyle = '#090b12';
      ctx.fill();
      ctx.strokeStyle = cup.color || '#ff4d6d';
      ctx.lineWidth = 2;
      ctx.stroke();

      const inner = half * 0.56;
      ctx.beginPath();
      ctx.moveTo(cx, cy - inner);
      ctx.lineTo(cx + inner, cy);
      ctx.lineTo(cx, cy + inner);
      ctx.lineTo(cx - inner, cy);
      ctx.closePath();
      ctx.fillStyle = cup.color || '#ff4d6d';
      ctx.fill();
    } else if (cup.symbol === 'STAR') {
      const tracePath = (r) => {
        ctx.beginPath();
        for (let i = 0; i < 10; i++) {
          const a = -Math.PI / 2 + (i * Math.PI) / 5;
          const pr = i % 2 === 0 ? r : r * 0.5;
          ctx.lineTo(cx + Math.cos(a) * pr, cy + Math.sin(a) * pr);
        }
        ctx.closePath();
      };
      // Slightly oversized so the points carry the same weight as the other symbols.
      ctx.lineJoin = 'round';
      tracePath(half * 1.16);
      ctx.fillStyle = '#1c1604';
      ctx.fill();
      tracePath(half * 1.16 - 2);
      ctx.fillStyle = cup.color || '#ffd83a';
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    } else {
      const rx = Math.round(cx - half);
      const ry = Math.round(cy - half);
      ctx.fillStyle = '#091428';
      ctx.fillRect(rx, ry, size, size);
      ctx.fillStyle = cup.color || '#4da2ff';
      ctx.fillRect(rx + 1.5, ry + 1.5, size - 3, size - 3);
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(rx + 1, ry + 1, size - 2, size - 2);
    }
    ctx.restore();
  }

  _drawCupTabs(ctx, { x, y, w, h = DIM.TAB_H, selectedCupId, focusId, prefix, compact = false, onSelect }) {
    const gap = 8;
    const count = CUPS.length;
    const btnW = Math.floor((w - gap * (count - 1)) / count);

    CUPS.forEach((cup, idx) => {
      const bx = x + idx * (btnW + gap);
      const bw = idx === count - 1 ? (x + w - bx) : btnW;
      const id = `${prefix}-cup-${idx}`;
      const active = cup.id === selectedCupId;
      const focused = this._isFocused(id, focusId);
      const hovered = this._isHovered(id);
      const lit = focused || hovered;

      ctx.fillStyle = COL.black;
      ctx.fillRect(bx + 3, y + 3, bw, h);

      const bg = lit
        ? '#c92a2a'
        : active
          ? (cup.symbol === 'CIRCLE' ? '#134726' : (cup.symbol === 'DIAMOND' ? '#4a1224' : '#153b7a'))
          : '#0c1633';
      const border = (lit || active) ? (lit ? COL.gold : cup.color) : '#5f86c9';

      ctx.fillStyle = bg;
      ctx.fillRect(bx, y, bw, h);
      ctx.strokeStyle = border;
      ctx.lineWidth = (focused || active) ? 3 : 2;
      ctx.strokeRect(bx + 1, y + 1, bw - 2, h - 2);

      const symSize = compact ? 14 : 18;
      const symCx = bx + (compact ? 14 : 20);
      const symCy = y + h * 0.5;
      this._drawCupSymbol(ctx, symCx, symCy, symSize, cup);

      const label = compact ? cup.shortName : `${cup.shortName} (${cup.badge})`;
      ctx.font = compact ? FONT.SMALL : FONT.BODY;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      const tx = symCx + symSize * 0.5 + 8;
      const maxW = bw - (tx - bx) - 8;
      const clipped = this._fitText(ctx, label, maxW);
      ctx.fillStyle = COL.black;
      ctx.fillText(clipped, tx + 1.5, y + h * 0.5 + 2);
      ctx.fillStyle = active || lit ? '#ffffff' : '#c8dcff';
      ctx.fillText(clipped, tx, y + h * 0.5 + 0.5);

      this._registerHit({
        id,
        x: bx,
        y,
        w: bw,
        h,
        onClick: () => onSelect(cup.id),
      });
    });
  }

  _drawClassTabs(ctx, { x, y, w, h = 34, selectedClassId, focusId, prefix, showOnlineHint = false, onSelect }) {
    const gap = 8;
    const count = CUP_CLASS_LIST.length;
    const btnW = Math.floor((w - gap * (count - 1)) / count);
    const activeCls = getCupClassById(selectedClassId);

    CUP_CLASS_LIST.forEach((cls, idx) => {
      const bx = x + idx * (btnW + gap);
      const bw = idx === count - 1 ? (x + w - bx) : btnW;
      const id = `${prefix}-class-${idx}`;
      const active = cls.id === activeCls.id;
      const focused = this._isFocused(id, focusId);
      const hovered = this._isHovered(id);
      const lit = focused || hovered;

      ctx.fillStyle = COL.black;
      ctx.fillRect(bx + 2, y + 2, bw, h);

      const bg = lit
        ? '#c92a2a'
        : active
          ? (cls.id === 'LOW' ? '#4a2415' : (cls.id === 'HIGH' ? '#4a3d0a' : '#153463'))
          : '#0a132c';
      const border = (lit || active) ? (lit ? COL.gold : cls.color) : '#4667a8';

      ctx.fillStyle = bg;
      ctx.fillRect(bx, y, bw, h);
      ctx.strokeStyle = border;
      ctx.lineWidth = (focused || active) ? 2.5 : 1.5;
      ctx.strokeRect(bx + 1, y + 1, bw - 2, h - 2);

      const suffix = showOnlineHint
        ? (cls.id === 'HIGH' ? ' • ANY PARTS' : ` • MAX ${cls.label}`)
        : ` • ${cls.label} BOTS`;
      const label = `${cls.fullLabel}${suffix}`;
      ctx.font = FONT.SMALL;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const clipped = this._fitText(ctx, label, bw - 12);
      ctx.fillStyle = COL.black;
      ctx.fillText(clipped, bx + bw * 0.5 + 1, y + h * 0.5 + 1.5);
      ctx.fillStyle = active || lit ? '#ffffff' : cls.color;
      ctx.fillText(clipped, bx + bw * 0.5, y + h * 0.5);

      this._registerHit({
        id,
        x: bx,
        y,
        w: bw,
        h,
        onClick: () => onSelect(cls.id),
      });
    });
  }

  _drawBuildPickerRow(ctx, { x, y, w, builds, activeIdx, focusId, prefix, onSelect }) {
    const count = builds.length;
    if (count === 0) return;
    const gap = 8;
    const btnW = Math.min(200, Math.floor((w - gap * (count - 1)) / count));
    const totalW = btnW * count + gap * (count - 1);
    const startX = x + Math.round((w - totalW) * 0.5);

    builds.forEach((b, idx) => {
      const st = computeBuildStats(b);
      const col = LIVERY_COLORS[getBuildColorIdx(b)] || LIVERY_COLORS[0];
      const bx = startX + idx * (btnW + gap);
      const label = `${idx + 1}. ${b.name}${st.isRaceReady ? '' : ' [!]'}`;
      this._drawButton(ctx, {
        id: `${prefix}-build-${idx}`,
        x: bx,
        y,
        w: btnW,
        h: DIM.TAB_H,
        label,
        variant: idx === activeIdx ? 'active' : (st.isRaceReady ? 'secondary' : 'danger'),
        font: FONT.SMALL,
        align: 'left',
        swatchColor: col.hex,
        focusId,
        onClick: () => onSelect(idx),
      });
    });
  }

  // -------------------------------------------------------------------------
  // Main Render Entry Point
  // -------------------------------------------------------------------------
  render(vm, dt = 1 / 60) {
    this.cursorBlink = (this.cursorBlink + dt) % 1.0;
    this.hitItems = [];
    this.scrollZones = [];

    const ctx = this.ctx;
    ctx.save();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, UI_W, UI_H);

    // Teacher dev console over live driving: draw only the console on a clear canvas.
    if (vm.devConsoleOnly && vm.devConsole) {
      this._renderDevConsole(ctx, vm.devConsole);
      ctx.restore();
      return;
    }

    const m = vm.mode;
    const isRaceStatus = Boolean(vm.raceStatus && (m === 'RACING' || m === 'COUNTDOWN'));
    const isRaceOverlay = m === 'PAUSED' || m === 'FINISHED' || isRaceStatus;
    const dialogueOverDrive = Boolean(vm.dialogue) && (m === 'RACING' || m === 'COUNTDOWN');

    if (isRaceStatus && vm.raceStatus.expanded) {
      // Driving goes on: nothing over the track but the two panels.
    } else if (dialogueOverDrive) {
      // Keep the live drive visible behind the message window.
    } else if (isRaceOverlay) {
      ctx.fillStyle = isRaceStatus ? 'rgba(4, 8, 18, 0.78)' : 'rgba(4, 8, 18, 0.72)';
      ctx.fillRect(0, 0, UI_W, UI_H);
    } else {
      ctx.drawImage(this._backdropCanvas, 0, 0);
    }

    const modalOpen = Boolean(
      vm.activeConfirm ||
      vm.activeQuiz ||
      vm.vehicleSelectModal ||
      vm.onlineModeModal ||
      vm.practiceWeatherModal ||
      vm.practiceCustomMapModal ||
      vm.settingsModal ||
      vm.gateAuthOpen ||
      vm.dialogue
    );
    const bgFocusId = modalOpen ? null : vm.focusId;

    if (isRaceStatus) this._renderRaceStatusOverlay(ctx, vm);
    else if (m === 'LOADING' || m === 'GATE') this._renderBoot(ctx, vm, bgFocusId);
    else if (m === 'RACE_LOADING') this._renderRaceLoading(ctx, vm);
    else if (m === 'TITLE' || m === 'GARAGE_HUB') this._renderGarageHub(ctx, vm, bgFocusId);
    else if (m === 'INN_HUB') this._renderInnHub(ctx, vm, bgFocusId);
    else if (m === 'DOCK') this._renderDock(ctx, vm, bgFocusId);
    else if (m === 'WORLD_STOP' && !vm.activeQuiz) this._renderWorldStop(ctx, vm, bgFocusId);
    else if (m === 'BUILD_MENU') this._renderBuildMenu(ctx, vm, bgFocusId);
    else if (m === 'ONLINE_SINGLE_MENU') this._renderOnlineSingleMenu(ctx, vm, bgFocusId);
    else if (m === 'ONLINE_TOURNAMENT_MENU') this._renderOnlineTournamentMenu(ctx, vm, bgFocusId);
    else if (m === 'ONLINE_LOBBY') this._renderOnlineLobby(ctx, vm, bgFocusId);
    else if (m === 'TIMETRIAL_MENU') this._renderTimeTrial(ctx, vm, bgFocusId);
    else if (m === 'TOURNAMENT_MENU') this._renderTournament(ctx, vm, bgFocusId);
    else if (m === 'CONTEST_MENU') this._renderContest(ctx, vm, bgFocusId);
    else if (m === 'GARAGE') this._renderGarage(ctx, vm, bgFocusId);
    else if (m === 'FACEPLACE') this._renderFaceSpace(ctx, vm, bgFocusId);
    else if (m === 'RAINFOREST') this._renderRainforest(ctx, vm, bgFocusId);
    else if (m === 'LEDGER') this._renderLedger(ctx, vm, bgFocusId);
    else if (m === 'TROPHY_ROOM') this._renderTrophyRoom(ctx, vm, bgFocusId);
    else if (m === 'CALENDAR') this._renderCalendar(ctx, vm, bgFocusId);
    else if (m === 'GAZETTE') this._renderGazette(ctx, vm, bgFocusId);
    else if (m === 'PAUSED') this._renderPause(ctx, vm, bgFocusId);
    else if (m === 'FINISHED') this._renderFinish(ctx, vm, bgFocusId);

    // If a modal is open, clear background hit items so clicks only hit the modal!
    if (vm.onlineModeModal) {
      this.hitItems = [];
      this.scrollZones = [];
      this._renderOnlineModeModal(ctx, vm, vm.focusId);
    }
    if (vm.practiceWeatherModal) {
      this.hitItems = [];
      this.scrollZones = [];
      this._renderPracticeWeatherModal(ctx, vm, vm.focusId);
    }
    if (vm.practiceCustomMapModal) {
      this.hitItems = [];
      this.scrollZones = [];
      this._renderPracticeCustomMapModal(ctx, vm, vm.focusId);
    }
    if (vm.vehicleSelectModal) {
      this.hitItems = [];
      this.scrollZones = [];
      this._renderVehicleSelectModal(ctx, vm, vm.focusId);
    }
    if (vm.activeQuiz) {
      this.hitItems = [];
      this.scrollZones = [];
      this._renderQuizModal(ctx, vm, vm.focusId);
    }
    if (vm.settingsModal) {
      this.hitItems = [];
      this.scrollZones = [];
      this._renderSettingsModal(ctx, vm, vm.focusId);
    }
    if (vm.sponsorModal) {
      this.hitItems = [];
      this.scrollZones = [];
      this._renderSponsorModal(ctx, vm, vm.focusId);
    }
    if (vm.morningModal && !vm.sponsorModal && !vm.activeConfirm) {
      this.hitItems = [];
      this.scrollZones = [];
      this._renderMorningModal(ctx, vm, vm.focusId);
    }
    if (vm.activeConfirm) {
      this.hitItems = [];
      this.scrollZones = [];
      this._renderConfirmModal(ctx, vm, vm.focusId);
    }
    if (vm.gateAuthOpen) {
      this.hitItems = [];
      this.scrollZones = [];
      this._renderGateAuthModal(ctx, vm, vm.focusId);
    }
    if (vm.dialogue) {
      this.hitItems = [];
      this.scrollZones = [];
      this._renderDialogue(ctx, vm, vm.focusId);
    }
    if (vm.devConsole) {
      this.hitItems = [];
      this.scrollZones = [];
      this._renderDevConsole(ctx, vm.devConsole);
    }

    ctx.restore();
  }

  // Teacher dev console: drop-down terminal across the top of the screen.
  _renderDevConsole(ctx, dc) {
    const h = 340;
    const pad = 14;
    const lineH = 20;
    ctx.save();
    ctx.fillStyle = 'rgba(4, 8, 18, 0.9)';
    ctx.fillRect(0, 0, UI_W, h);
    ctx.fillStyle = COL.gold;
    ctx.fillRect(0, h, UI_W, DIM.BORDER);

    ctx.font = FONT.SMALL;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = COL.gold;
    ctx.fillText('TEACHER DEV CONSOLE', pad, pad - 4);
    ctx.textAlign = 'right';
    ctx.fillStyle = COL.textDim;
    ctx.fillText('`/ESC CLOSE  ·  ↑↓ HISTORY', UI_W - pad, pad - 4);
    ctx.textAlign = 'left';

    const inputY = h - pad - lineH;
    const logTop = pad + lineH + 4;
    const maxLines = Math.max(1, Math.floor((inputY - 6 - logTop) / lineH));
    const lines = dc.lines.slice(-maxLines);
    const kindCol = { cmd: COL.cyan, ok: COL.green, err: COL.red, info: COL.text };
    lines.forEach((line, i) => {
      ctx.fillStyle = kindCol[line.kind] || COL.text;
      ctx.fillText(line.text, pad, logTop + i * lineH);
    });

    ctx.fillStyle = COL.panelBorder;
    ctx.fillRect(pad, inputY - 6, UI_W - pad * 2, 2);
    const caret = this.cursorBlink < 0.5 ? '_' : ' ';
    ctx.fillStyle = dc.busy ? COL.textDim : COL.gold;
    ctx.fillText(`> ${dc.input}${dc.busy ? ' …' : caret}`, pad, inputY);
    ctx.restore();
  }

  _drawWordmark(ctx, heroY) {
    ctx.font = FONT.HERO;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const wFull = ctx.measureText('FULL ').width;
    const wSend = ctx.measureText('SEND').width;
    const startX = UI_W * 0.5 - (wFull + wSend) * 0.5;

    ctx.textAlign = 'left';
    ctx.fillStyle = COL.black;
    ctx.fillText('FULL ', startX + 7, heroY + 7);
    ctx.fillStyle = '#264fa8';
    ctx.fillText('FULL ', startX + 4, heroY + 4);
    ctx.fillStyle = '#ffffff';
    ctx.fillText('FULL ', startX, heroY);

    ctx.fillStyle = COL.black;
    ctx.fillText('SEND', startX + wFull + 7, heroY + 7);
    ctx.fillStyle = '#b83814';
    ctx.fillText('SEND', startX + wFull + 4, heroY + 4);
    ctx.fillStyle = COL.gold;
    ctx.fillText('SEND', startX + wFull, heroY);
  }

  _drawRacingStripe(ctx, stripeY, stripeW = 720) {
    const stripeX = Math.round((UI_W - stripeW) * 0.5);
    ctx.fillStyle = COL.black;
    ctx.fillRect(stripeX + 4, stripeY + 4, stripeW, 12);
    const stripeCols = ['#e83838', '#ff9824', '#ffd836', '#44c8ff'];
    stripeCols.forEach((c, i) => {
      ctx.fillStyle = c;
      ctx.fillRect(stripeX + i * (stripeW / 4), stripeY, stripeW / 4, 12);
    });
    ctx.strokeStyle = COL.black;
    ctx.lineWidth = 2;
    ctx.strokeRect(stripeX, stripeY, stripeW, 12);
  }

  // -------------------------------------------------------------------------
  // 0. BOOT / TITLE GATE
  // -------------------------------------------------------------------------
  _renderBoot(ctx, vm, focusId) {
    const boot = vm.boot || { phase: 'manifest', loaded: 0, total: 1, label: 'CHECKING CACHE', error: '' };
    const fw = 980;
    const fh = 520;
    const fx = Math.round((UI_W - fw) * 0.5);
    const fy = Math.round((UI_H - fh) * 0.5);
    this._drawFrame(ctx, fx, fy, fw, fh);

    this._drawWordmark(ctx, fy + 118);
    this._drawRacingStripe(ctx, fy + 168, 640);

    ctx.font = FONT.BODY;
    ctx.fillStyle = COL.cyan;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('MODE 7 RALLYCROSS', UI_W * 0.5, fy + 214);

    const barW = 720;
    const barH = 28;
    const barX = Math.round((UI_W - barW) * 0.5);
    const barY = fy + 268;
    const total = Math.max(1, Number(boot.total) || 1);
    const loaded = Math.max(0, Math.min(total, Number(boot.loaded) || 0));
    const pct = loaded / total;

    // No bar at the gate: loading only starts once the player is confirmed.
    if (boot.phase !== 'ready') {
      ctx.fillStyle = COL.black;
      ctx.fillRect(barX + 4, barY + 4, barW, barH);
      ctx.fillStyle = '#091129';
      ctx.fillRect(barX, barY, barW, barH);
      ctx.fillStyle = COL.gold;
      ctx.fillRect(barX + 3, barY + 3, Math.max(0, Math.round((barW - 6) * pct)), barH - 6);
      ctx.strokeStyle = '#fff2a6';
      ctx.lineWidth = 2;
      ctx.strokeRect(barX + 1, barY + 1, barW - 2, barH - 2);
    }

    let status = String(boot.label || '').toUpperCase();
    if (boot.phase === 'ready') {
      status = 'PRESS START / ENTER';
    } else if (boot.phase === 'error') {
      status = String(boot.error || boot.label || 'LOAD FAILED').toUpperCase();
    }

    ctx.font = FONT.HEAD;
    const readyDim = boot.phase === 'ready' && this.cursorBlink >= 0.5;
    ctx.fillStyle = boot.phase === 'error' ? COL.red : (readyDim ? COL.gold : '#ffffff');
    ctx.fillText(this._fitText(ctx, status, barW), UI_W * 0.5, barY + 64);

    if (boot.phase === 'loaded') {
      this._drawButton(ctx, {
        id: 'boot-start-btn',
        x: Math.round(UI_W * 0.5 - 110),
        y: fy + fh - 78,
        w: 220,
        h: DIM.BTN_H,
        label: 'START',
        variant: 'gold',
        font: FONT.BODY,
        focusId,
        onClick: vm.actions.startLoadedGame,
      });
    } else if (boot.phase !== 'ready' && boot.phase !== 'error') {
      const pctLabel = `${Math.round(pct * 100)}%`;
      ctx.font = FONT.SMALL;
      ctx.fillStyle = COL.textDim;
      ctx.fillText(pctLabel, UI_W * 0.5, barY + 98);
    }

    if (boot.phase === 'ready' && !vm.gateAuthOpen) {
      this._registerHit({
        id: 'boot-press-start',
        x: 0,
        y: 0,
        w: UI_W,
        h: UI_H,
        hoverSound: false,
        cursor: 'pointer',
        onClick: vm.actions.openGateAuth,
      });
    }

    if (boot.phase === 'error') {
      this._drawButton(ctx, {
        id: 'boot-retry-btn',
        x: Math.round(UI_W * 0.5 - 110),
        y: fy + fh - 78,
        w: 220,
        h: DIM.BTN_H,
        label: 'RETRY',
        variant: 'gold',
        font: FONT.BODY,
        focusId,
        onClick: vm.actions.retryBoot,
      });
    }
  }

  _renderRaceLoading(ctx, vm) {
    const loading = vm.raceLoading || { progress: 0, label: 'PREPARING RACE' };
    const fw = 980;
    const fh = 430;
    const fx = Math.round((UI_W - fw) * 0.5);
    const fy = Math.round((UI_H - fh) * 0.5);
    const barW = 720;
    const barH = 28;
    const barX = Math.round((UI_W - barW) * 0.5);
    const barY = fy + 300;
    const progress = Math.max(0, Math.min(1, Number(loading.progress) || 0));

    this._drawFrame(ctx, fx, fy, fw, fh);
    this._drawWordmark(ctx, fy + 100);
    this._drawRacingStripe(ctx, fy + 150, 640);

    ctx.font = FONT.HEAD;
    ctx.fillStyle = COL.cyan;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('PREPARING YOUR RACE', UI_W * 0.5, fy + 210);

    ctx.fillStyle = COL.black;
    ctx.fillRect(barX + 4, barY + 4, barW, barH);
    ctx.fillStyle = '#091129';
    ctx.fillRect(barX, barY, barW, barH);
    ctx.fillStyle = COL.gold;
    ctx.fillRect(barX + 3, barY + 3, Math.round((barW - 6) * progress), barH - 6);
    ctx.strokeStyle = '#fff2a6';
    ctx.lineWidth = 2;
    ctx.strokeRect(barX + 1, barY + 1, barW - 2, barH - 2);

    ctx.font = FONT.BODY;
    ctx.fillStyle = '#ffffff';
    ctx.fillText(this._fitText(ctx, String(loading.label || 'PREPARING RACE').toUpperCase(), barW), UI_W * 0.5, barY + 64);
    ctx.font = FONT.SMALL;
    ctx.fillStyle = COL.textDim;
    ctx.fillText(`${Math.round(progress * 100)}%`, UI_W * 0.5, barY + 98);
  }

  _renderGateAuthModal(ctx, vm, focusId) {
    ctx.fillStyle = 'rgba(4, 7, 14, 0.85)';
    ctx.fillRect(0, 0, UI_W, UI_H);

    const loggedIn = Boolean(vm.user && vm.user.isLoggedIn);
    const name = String((vm.user && vm.user.username) || 'PLAYER').toUpperCase();
    const fw = 720;
    const fh = loggedIn ? 548 : 480;
    const fx = Math.round((UI_W - fw) * 0.5);
    const fy = Math.round((UI_H - fh) * 0.5);
    this._drawFrame(ctx, fx, fy, fw, fh);

    this._drawPill(ctx, fx + 16, fy + 16, 220, 36, 'SIGN IN', {
      bg: '#1c1808',
      border: COL.gold,
      color: COL.gold,
      font: FONT.SMALL,
    });

    ctx.font = FONT.HEAD;
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText('CHOOSE HOW TO PLAY', UI_W * 0.5, fy + 72);

    const desc = loggedIn
      ? `Continue with the ${name} career, or drop the session and play a guest time trial.`
      : 'Log in with Formbar to save your career, or play a guest time trial.';
    this._drawSubPanel(ctx, fx + 16, fy + 116, fw - 32, 88, '#0c1633', '#2d4c94');
    ctx.font = FONT.BODY;
    ctx.fillStyle = '#dce8ff';
    ctx.textAlign = 'left';
    this._drawWrappedText(ctx, desc, fx + 28, fy + 128, fw - 56, 24, 3);

    if (vm.gateAuthError) {
      ctx.font = FONT.SMALL;
      ctx.fillStyle = COL.red;
      ctx.textAlign = 'center';
      ctx.fillText(this._fitText(ctx, vm.gateAuthError, fw - 32), UI_W * 0.5, fy + 220);
    } else if (vm.gateAuthStatus) {
      ctx.font = FONT.SMALL;
      ctx.fillStyle = COL.gold;
      ctx.textAlign = 'center';
      ctx.fillText(this._fitText(ctx, vm.gateAuthStatus, fw - 32), UI_W * 0.5, fy + 220);
    }

    const btnW = fw - 48;
    const btnX = fx + 24;
    const primary = loggedIn ? `CONTINUE AS ${name}` : 'LOG IN WITH FORMBAR';
    this._drawButton(ctx, {
      id: 'gate-auth-0',
      x: btnX,
      y: fy + 248,
      w: btnW,
      h: 52,
      label: primary,
      variant: 'gold',
      font: FONT.BODY,
      focusId,
      onClick: () => vm.actions.chooseGateAuth(0),
    });
    this._drawButton(ctx, {
      id: 'gate-auth-1',
      x: btnX,
      y: fy + 316,
      w: btnW,
      h: 52,
      label: 'PLAY AS GUEST',
      variant: 'secondary',
      font: FONT.BODY,
      focusId,
      onClick: () => vm.actions.chooseGateAuth(1),
    });
    if (loggedIn) {
      this._drawButton(ctx, {
        id: 'gate-auth-2',
        x: btnX,
        y: fy + 384,
        w: btnW,
        h: 52,
        label: 'LOG OUT OF FORMBAR',
        variant: 'secondary',
        font: FONT.BODY,
        focusId,
        onClick: () => vm.actions.chooseGateAuth(2),
      });
    }
    this._drawButton(ctx, {
      id: 'gate-auth-back-btn',
      x: Math.round(UI_W * 0.5 - 110),
      y: fy + fh - 62,
      w: 220,
      h: DIM.BTN_H,
      label: 'BACK',
      variant: 'danger',
      font: FONT.BODY,
      focusId,
      onClick: vm.actions.closeGateAuth,
    });
  }

  // -------------------------------------------------------------------------
  // 1. TITLE / MAIN MENU
  // -------------------------------------------------------------------------
  _renderTitle(ctx, vm, focusId) {
    const fw = 1160;
    const fh = 660;
    const fx = Math.round((UI_W - fw) * 0.5);
    const fy = Math.round((UI_H - fh) * 0.5);
    this._drawFrame(ctx, fx, fy, fw, fh);

    // Top User Status Bar
    const barX = fx + 14;
    const barY = fy + 14;
    const barW = fw - 28;
    const barH = 48;
    this._drawSubPanel(ctx, barX, barY, barW, barH, '#091129', '#2b4570');

    ctx.font = FONT.BODY;
    ctx.fillStyle = COL.cyan;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const userText = String(vm.user.username || 'GUEST').toUpperCase();
    ctx.fillText(userText, barX + 10, barY + barH * 0.5 + 1);

    // Status pills + Settings/Exit on right of title bar
    const isLoggedIn = Boolean(vm.user && vm.user.isLoggedIn);
    this._drawButton(ctx, {
      id: 'title-exit-btn',
      x: barX + barW - 108,
      y: barY + 5,
      w: 100,
      h: DIM.TAB_H,
      label: 'EXIT',
      variant: 'danger',
      font: FONT.SMALL,
      focusId,
      onClick: vm.actions.exitToGate,
    });

    this._drawButton(ctx, {
      id: 'title-settings-btn',
      x: barX + barW - 236,
      y: barY + 5,
      w: 120,
      h: DIM.TAB_H,
      label: vm.muted ? 'SETTINGS*' : 'SETTINGS',
      variant: vm.muted ? 'danger' : 'secondary',
      font: FONT.SMALL,
      focusId,
      onClick: vm.actions.openSettings,
    });

    // Right-side status pills (left of Settings): career clock, Formbar class, or Guest Mode
    let rightCursor = barX + barW - 244; // left edge of Settings button
    if (isLoggedIn) {
      const classId = vm.user && vm.user.activeClass != null ? String(vm.user.activeClass).trim() : '';
      const className = vm.user && typeof vm.user.activeClassName === 'string'
        ? vm.user.activeClassName.trim()
        : '';
      if (classId) {
        ctx.font = FONT.SMALL;
        const classLabel = className
          ? `${className.toUpperCase()} #${classId}`
          : `CLASS #${classId}`;
        const classW = Math.min(320, Math.max(140, Math.ceil(ctx.measureText(classLabel).width) + 28));
        rightCursor -= classW;
        this._drawPill(ctx, rightCursor, barY + 5, classW, DIM.TAB_H, classLabel, {
          bg: '#1c1808',
          border: COL.gold,
          color: COL.gold,
          font: FONT.SMALL,
        });
        rightCursor -= 8;
      }
      if (vm.careerClock) {
        rightCursor -= 228;
        this._drawPill(ctx, Math.max(barX + 10, rightCursor), barY + 5, 228, DIM.TAB_H, vm.careerClock, {
          bg: vm.career?.softLocked ? '#2a1010' : '#0c1633',
          border: vm.career?.softLocked ? COL.red : '#2d4c94',
          color: vm.career?.softLocked ? COL.red : COL.cyan,
          font: FONT.SMALL,
        });
      }
    } else {
      this._drawPill(ctx, barX + barW - 384, barY + 5, 140, DIM.TAB_H, 'GUEST MODE', {
        bg: '#1c1808',
        border: COL.gold,
        color: COL.gold,
        font: FONT.SMALL,
      });
    }

    this._drawWordmark(ctx, fy + 132);
    this._drawRacingStripe(ctx, fy + 174);

    // Even 2x2: Contest/Tournament/End Day | Time Trial / Online | Build
    const gridX = fx + 36;
    const gridY = fy + 214;
    const gridW = fw - 72;
    const cardGap = 18;
    const cardW = Math.floor((gridW - cardGap) / 2);
    const cardH = 128;
    const col1X = gridX + cardW + cardGap;
    const col1W = gridX + gridW - col1X;

    const career = vm.career || {};
    const softLocked = Boolean(career.softLocked);
    const evening = !vm.careerBeforeEvening;
    let raceLabel = 'CONTEST';
    let raceIcon = 'contest';
    let raceAction = vm.actions.openCareerRace;
    let raceDisabled = softLocked;
    if (softLocked) {
      raceLabel = 'CAREER LOCKED';
      raceAction = null;
      raceDisabled = true;
    } else if (evening) {
      raceLabel = 'END DAY';
      raceIcon = 'timetrial';
    } else if (vm.careerIsSaturday) {
      raceLabel = 'TOURNAMENT';
      raceIcon = 'tournament';
    }

    const ttDisabled = evening;
    const onlineDisabled = evening;

    this._drawButton(ctx, {
      id: 'title-mode-0',
      x: gridX,
      y: gridY,
      w: cardW,
      h: cardH,
      label: raceLabel,
      icon: raceIcon,
      iconSize: 38,
      variant: evening && !softLocked ? 'gold' : 'secondary',
      font: FONT.HEAD,
      focusId,
      disabled: raceDisabled,
      onClick: raceAction,
    });
    this._drawButton(ctx, {
      id: 'title-mode-1',
      x: col1X,
      y: gridY,
      w: col1W,
      h: cardH,
      label: 'TIME TRIAL',
      icon: 'timetrial',
      iconSize: 38,
      variant: 'secondary',
      font: FONT.HEAD,
      focusId,
      disabled: ttDisabled,
      onClick: ttDisabled ? null : vm.actions.openTimeTrial,
    });
    this._drawButton(ctx, {
      id: 'title-mode-2',
      x: gridX,
      y: gridY + cardH + cardGap,
      w: cardW,
      h: cardH,
      label: 'ONLINE',
      icon: 'online',
      iconSize: 38,
      variant: 'secondary',
      font: FONT.HEAD,
      focusId,
      disabled: onlineDisabled,
      onClick: onlineDisabled ? null : vm.actions.openOnline,
    });
    this._drawButton(ctx, {
      id: 'title-mode-3',
      x: col1X,
      y: gridY + cardH + cardGap,
      w: col1W,
      h: cardH,
      label: 'BUILD',
      icon: 'build',
      iconSize: 38,
      variant: 'secondary',
      font: FONT.HEAD,
      focusId,
      onClick: vm.actions.openBuildMenu,
    });

    // Bottom P2 Split-Screen Status Bar
    const p2Y = fy + fh - 66;
    if (vm.player2Active || vm.connectedPads >= 2) {
      const p2Text = vm.player2Active
        ? '2P SPLIT SCREEN ACTIVE'
        : '2P READY';
      this._drawPill(ctx, gridX, p2Y, gridW, 40, p2Text, {
        bg: vm.player2Active ? '#0c2616' : '#0c1633',
        border: vm.player2Active ? '#38d86b' : COL.gold,
        color: vm.player2Active ? COL.green : COL.gold,
        font: FONT.BODY,
      });
    }
  }

  // -------------------------------------------------------------------------
  // 1B. BUILD SUBMENU (GARAGE, PRACTICE / JOB, FACEPLACE, RAINFOREST)
  // -------------------------------------------------------------------------
  _renderBuildMenu(ctx, vm, focusId) {
    const fw = 1140;
    const fh = 640;
    const fx = Math.round((UI_W - fw) * 0.5);
    const fy = Math.round((UI_H - fh) * 0.5);
    this._drawFrame(ctx, fx, fy, fw, fh);

    const innerX = fx + 24;
    const innerW = fw - 48;

    // Header
    this._drawButton(ctx, {
      id: 'build-back-btn',
      x: innerX,
      y: fy + 16,
      w: 110,
      h: 40,
      label: 'BACK',
      variant: 'danger',
      font: FONT.BODY,
      focusId,
      onClick: vm.actions.openMainMenu,
    });
    this._drawPill(ctx, innerX + 122, fy + 16, 220, 40, 'BUILD MENU', {
      bg: '#1c1808',
      border: COL.gold,
      color: COL.gold,
      font: FONT.HEAD,
    });

    this._drawClockPill(ctx, vm, innerX + 354, fx + fw - 204, fy + 16, 40, { align: 'right' });
    this._drawPill(ctx, fx + fw - 192, fy + 16, 168, 40, `$${vm.money.toLocaleString()}`, {
      bg: '#0c2616',
      border: '#38d86b',
      color: COL.green,
      font: FONT.BODY,
    });

    // 5 Build Submenu Cards (2 on top: Garage/Practice, 3 on bottom: Job/FaceSpace/Rainforest)
    const gap = 18;
    const topY = fy + 76;
    const cardH = 250;
    const topCardW = Math.floor((innerW - gap) / 2);
    const botCardW = Math.floor((innerW - gap * 2) / 3);
    const botY = topY + cardH + gap;
    const botLastW = innerX + innerW - (innerX + (botCardW + gap) * 2);

    const softLocked = Boolean(vm.career && vm.career.softLocked);
    const jobClosed = softLocked || !vm.careerBeforeEvening;
    const cards = [
      {
        id: 'build-mode-0',
        x: innerX,
        y: topY,
        w: topCardW,
        h: cardH,
        label: 'GARAGE',
        icon: 'garage',
        sub: softLocked ? 'LOCKED — RESET IN SETTINGS' : 'INSPECT, INSTALL & REPAIR PARTS',
        disabled: softLocked,
        onClick: softLocked ? null : vm.actions.openGarageFromBuild,
      },
      {
        id: 'build-mode-1',
        x: innerX + topCardW + gap,
        y: topY,
        w: topCardW,
        h: cardH,
        label: 'PRACTICE',
        icon: 'practice',
        sub: vm.legalRaceBuildCount > 0 ? 'CANYON RALLYCROSS • FREE RUN' : 'NO RACE-READY VEHICLES',
        disabled: vm.legalRaceBuildCount === 0,
        onClick: vm.actions.startPractice,
      },
      {
        id: 'build-mode-2',
        x: innerX,
        y: botY,
        w: botCardW,
        h: cardH,
        label: softLocked ? 'JOB LOCKED' : (vm.hasJob === false ? 'FIND NEW JOB' : 'JOB'),
        icon: 'job',
        sub: softLocked
          ? 'CAREER LOCKED — RESET IN SETTINGS'
          : (!vm.careerBeforeEvening
            ? 'CLOSED AFTER 6PM — END THE DAY'
            : (vm.hasJob === false
              ? 'FIRED! ANSWER 5 IN A ROW TO GET HIRED'
              : `ANSWER QUIZ QUESTIONS • +$${(vm.user && Number.isFinite(Number(vm.user.effectiveJobReward))
                ? Number(vm.user.effectiveJobReward)
                : (vm.user && Number.isFinite(Number(vm.user.jobReward)) ? Number(vm.user.jobReward) : 25)).toLocaleString()} EACH`)),
        disabled: jobClosed,
        onClick: jobClosed ? null : vm.actions.openJob,
      },
      {
        id: 'build-mode-3',
        x: innerX + botCardW + gap,
        y: botY,
        w: botCardW,
        h: cardH,
        label: 'FACEPLACE',
        icon: 'facespace',
        sub: softLocked ? 'LOCKED — RESET IN SETTINGS' : 'USED RIGS • SALES ON DAY CHANGE',
        disabled: softLocked,
        onClick: softLocked ? null : vm.actions.openFaceSpaceFromBuild,
      },
      {
        id: 'build-mode-4',
        x: innerX + (botCardW + gap) * 2,
        y: botY,
        w: botLastW,
        h: cardH,
        label: 'RAINFOREST.COM',
        icon: 'rainforest',
        sub: softLocked ? 'LOCKED — RESET IN SETTINGS' : 'NEW PARTS • 2-DAY SHIPPING',
        disabled: softLocked,
        onClick: softLocked ? null : vm.actions.openRainforestFromBuild,
      },
    ];

    cards.forEach((c) => {
      this._drawButton(ctx, {
        id: c.id,
        x: c.x,
        y: c.y,
        w: c.w,
        h: c.h,
        label: c.label,
        icon: c.icon,
        iconSize: 38,
        labelOffsetY: -14,
        variant: 'secondary',
        font: FONT.HEAD,
        disabled: c.disabled,
        focusId,
        onClick: c.onClick,
      });
      ctx.font = FONT.SMALL;
      ctx.fillStyle = c.disabled ? '#ff9c9c' : '#dce8ff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(this._fitText(ctx, c.sub, c.w - 24), c.x + c.w * 0.5, c.y + c.h - 40);
    });
  }

  // -------------------------------------------------------------------------
  // -------------------------------------------------------------------------
  // 1C. ONLINE SINGLE RACE MENU
  // -------------------------------------------------------------------------
  _renderOnlineSingleMenu(ctx, vm, focusId) {
    const fw = 1244;
    const fh = 696;
    const fx = Math.round((UI_W - fw) * 0.5);
    const fy = Math.round((UI_H - fh) * 0.5);
    this._drawFrame(ctx, fx, fy, fw, fh);

    const innerX = fx + 18;
    const innerW = fw - 36;
    const singleMaps = vm.onlineSingleMaps || MAPS;
    const isLocal = vm.onlineScope === 'local';
    const legalCount = vm.legalRaceBuildCount || 0;
    const hasAnyLegalCar = legalCount > 0;

    // --- HEADER BAR ---
    const topY = fy + 10;
    this._drawButton(ctx, {
      id: 'online-single-back-btn',
      x: innerX,
      y: topY,
      w: 110,
      h: 40,
      label: 'BACK',
      variant: 'danger',
      font: FONT.BODY,
      focusId,
      onClick: vm.actions.backFromOnlineMenu,
    });
    const headerTitle = 'ONLINE CONTEST';
    const headerW = this._measurePillWidth(ctx, headerTitle, FONT.HEAD, { minW: 260, padX: 28 });
    this._drawPill(ctx, innerX + 122, topY, headerW, 40, headerTitle, {
      bg: '#0c2438',
      border: COL.cyan,
      color: COL.cyan,
      font: FONT.HEAD,
    });

    const scopeLabel = isLocal ? 'LOCAL CLASS' : 'GLOBAL';
    const scopeW = this._measurePillWidth(ctx, scopeLabel, FONT.BODY, { minW: 152, padX: 28 });
    this._drawPill(ctx, innerX + 122 + headerW + 10, topY, scopeW, 40, scopeLabel, {
      bg: isLocal ? '#1c1808' : '#0b2238',
      border: isLocal ? COL.gold : COL.cyan,
      color: isLocal ? COL.gold : COL.cyan,
      font: FONT.BODY,
    });

    const cashText = `$${vm.money.toLocaleString()}`;
    const cashW = this._measurePillWidth(ctx, cashText, FONT.BODY, { minW: 168, padX: 28 });
    this._drawPill(ctx, fx + fw - 18 - cashW, topY, cashW, 40, cashText, {
      bg: '#0c2616',
      border: '#38d86b',
      color: COL.green,
      font: FONT.BODY,
    });

    // --- RULES SUMMARY BANNER ---
    const rulesY = fy + 60;
    const rulesH = 74;
    this._drawSubPanel(ctx, innerX, rulesY, innerW, rulesH, '#0c1836', '#2d4c94');

    const rulesCols = [
      { label: 'FORMAT', val: `1 RACE  •  ${RACE_GRID_SIZE}-PLAYER GRID`, col: '#ffffff' },
      { label: 'TRACK POOL', val: `RANDOM BLUE SQUARE (${singleMaps.length})`, col: COL.cyan },
      { label: 'VEHICLES', val: 'ANY RACE-READY BUILD', col: COL.gold },
      { label: 'STAKES', val: 'FREE  •  NO ENTRY FEE / PAYOUT', col: COL.green },
    ];
    const rColW = Math.floor(innerW / rulesCols.length);
    rulesCols.forEach((rc, idx) => {
      const rx = innerX + idx * rColW;
      if (idx > 0) {
        ctx.fillStyle = '#2d4c94';
        ctx.fillRect(rx, rulesY + 12, 2, rulesH - 24);
      }
      ctx.font = FONT.TINY;
      ctx.fillStyle = COL.textDim;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(rc.label, rx + rColW * 0.5, rulesY + 14);

      ctx.font = FONT.SMALL;
      ctx.fillStyle = rc.col;
      ctx.fillText(this._fitText(ctx, rc.val, rColW - 20), rx + rColW * 0.5, rulesY + 38);
    });

    // --- 3x2 TRACK POOL GRID WITH MAP THUMBNAILS ---
    const gridY = rulesY + rulesH + 12;
    const gap = 12;
    const cardW = Math.floor((innerW - gap * 2) / 3);
    const cardH = 186;

    singleMaps.slice(0, 6).forEach((m, idx) => {
      const col = idx % 3;
      const row = Math.floor(idx / 3);
      const cx = innerX + col * (cardW + gap);
      const cw = col === 2 ? (innerX + innerW - cx) : cardW;
      const cy = gridY + row * (cardH + gap);
      this._drawSubPanel(ctx, cx, cy, cw, cardH, '#0c1633', COL.cyan);

      const thumbSize = 148;
      const thumbX = cx + 14;
      const thumbY = cy + 19;
      ctx.fillStyle = '#060d20';
      ctx.fillRect(thumbX, thumbY, thumbSize, thumbSize);
      const thumbCanvas = this._getMapThumbnail(m);
      if (thumbCanvas) {
        ctx.drawImage(thumbCanvas, thumbX, thumbY, thumbSize, thumbSize);
      } else {
        ctx.font = FONT.TINY;
        ctx.fillStyle = COL.textDim;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('MAP', thumbX + thumbSize * 0.5, thumbY + thumbSize * 0.5);
      }
      ctx.strokeStyle = COL.cyan;
      ctx.lineWidth = 2;
      ctx.strokeRect(thumbX + 0.5, thumbY + 0.5, thumbSize - 1, thumbSize - 1);

      const tx = thumbX + thumbSize + 14;
      const tw = cw - (tx - cx) - 14;

      ctx.font = FONT.SMALL;
      ctx.fillStyle = COL.cyan;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(`POOL #0${idx + 1}  •  ${m.laps || 3} LAPS`, tx, cy + 20);

      ctx.font = FONT.BODY;
      ctx.fillStyle = '#ffffff';
      this._drawWrappedText(ctx, m.name, tx, cy + 50, tw, 26, 2);

      ctx.font = FONT.SMALL;
      ctx.fillStyle = COL.gold;
      this._drawWrappedText(ctx, m.badge || '', tx, cy + 114, tw, 20, 2);
    });

    // 6th Slot: Matchmaking Info Card
    if (singleMaps.length <= 5) {
      const cx = innerX + 2 * (cardW + gap);
      const cw = innerX + innerW - cx;
      const cy = gridY + (cardH + gap);
      this._drawSubPanel(ctx, cx, cy, cw, cardH, '#0d1e3d', isLocal ? COL.gold : COL.cyan);

      ctx.font = FONT.HEAD;
      ctx.fillStyle = isLocal ? COL.gold : COL.cyan;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(isLocal ? 'LOCAL CLASS LOBBY' : 'GLOBAL LOBBY', cx + 16, cy + 18);

      ctx.font = FONT.SMALL;
      ctx.fillStyle = '#dce8ff';
      this._drawWrappedText(
        ctx,
        isLocal
          ? 'Matches only with students currently in your active Formbar class.'
          : 'Matches with any player online across all classes.',
        cx + 16,
        cy + 52,
        cw - 32,
        22,
        2
      );

      ctx.fillStyle = '#a8c4e8';
      ctx.fillText('• 15S LAUNCH COUNTDOWN AT 2+ PLAYERS', cx + 16, cy + 112);
      ctx.fillText('• AI BOTS FILL ANY OPEN GRID SLOTS', cx + 16, cy + 138);
    }

    // --- LEGAL VEHICLES PREVIEW STRIP ---
    const statusY = gridY + 2 * cardH + gap + gap;
    const statusH = 66;
    const warnMsg = !hasAnyLegalCar
      ? 'No race-ready vehicles in your Garage. Repair broken parts or install missing required parts in Garage!'
      : '';
    this._drawLegalVehiclesStrip(ctx, vm, {
      x: innerX,
      y: statusY,
      w: innerW,
      h: statusH,
      warnMsg,
    });

    // --- BOTTOM ACTION BUTTONS ---
    const btnW = 300;
    const btnY = fy + fh - 58;
    this._drawButton(ctx, {
      id: 'online-single-start-btn',
      x: Math.round(UI_W * 0.5 - btnW * 0.5),
      y: btnY,
      w: btnW,
      h: DIM.BTN_H,
      label: 'PLAY ONLINE',
      variant: 'secondary',
      font: FONT.HEAD,
      disabled: !hasAnyLegalCar,
      focusId,
      onClick: vm.actions.joinOnlineSingle,
    });
  }

  // -------------------------------------------------------------------------
  // 1D. ONLINE TOURNAMENT MENU (JOIN ANY ELIGIBLE + CREATE CUSTOM)
  // -------------------------------------------------------------------------
  _renderOnlineTournamentMenu(ctx, vm, focusId) {
    const fw = 1244;
    const fh = 696;
    const fx = Math.round((UI_W - fw) * 0.5);
    const fy = Math.round((UI_H - fh) * 0.5);
    this._drawFrame(ctx, fx, fy, fw, fh);

    const innerX = fx + 18;
    const innerW = fw - 36;
    const isLocal = vm.onlineScope === 'local';
    const activeTab = vm.onlineTournTab === 'CREATE_CUSTOM' ? 'CREATE_CUSTOM' : 'JOIN_ANY';

    // --- HEADER BAR WITH TWO TABS UP TOP ---
    const topY = fy + 10;
    this._drawButton(ctx, {
      id: 'online-tourn-back-btn',
      x: innerX,
      y: topY,
      w: 110,
      h: 40,
      label: 'BACK',
      variant: 'danger',
      font: FONT.SMALL,
      focusId,
      onClick: vm.actions.backFromOnlineMenu,
    });
    const headerTitle = 'ONLINE TOURNAMENT';
    const headerW = this._measurePillWidth(ctx, headerTitle, FONT.HEAD, { minW: 244, padX: 28 });
    const headX = innerX + 122;
    this._drawPill(ctx, headX, topY, headerW, 40, headerTitle, {
      bg: '#1c1808',
      border: COL.gold,
      color: COL.gold,
      font: FONT.HEAD,
    });

    const scopeLabel = isLocal ? 'LOCAL CLASS' : 'GLOBAL';
    const scopeW = this._measurePillWidth(ctx, scopeLabel, FONT.SMALL, { minW: 134, padX: 24 });
    this._drawPill(ctx, headX + headerW + 10, topY, scopeW, 40, scopeLabel, {
      bg: isLocal ? '#1c1808' : '#0b2238',
      border: isLocal ? COL.gold : COL.cyan,
      color: isLocal ? COL.gold : COL.cyan,
      font: FONT.SMALL,
    });

    const tabs = [
      { id: 'online-tourn-tab-0', key: 'JOIN_ANY', label: 'JOIN ANY ELIGIBLE', minW: 244 },
      { id: 'online-tourn-tab-1', key: 'CREATE_CUSTOM', label: 'CREATE CUSTOM', minW: 214 },
    ];
    let tabX = headX + headerW + 10 + scopeW + 14;
    tabs.forEach((tab) => {
      const tabW = this._measurePillWidth(ctx, tab.label, FONT.BODY, { minW: tab.minW, padX: 28 });
      const isSelected = activeTab === tab.key;
      const focused = this._isFocused(tab.id, focusId);
      const hovered = this._isHovered(tab.id);
      const lit = focused || hovered;

      ctx.fillStyle = COL.black;
      ctx.fillRect(tabX + 2, topY + 2, tabW, 40);
      ctx.fillStyle = lit ? '#c92a2a' : (isSelected ? '#1a498f' : '#0c1633');
      ctx.fillRect(tabX, topY, tabW, 40);
      ctx.strokeStyle = lit ? COL.gold : (isSelected ? COL.cyan : '#4667a8');
      ctx.lineWidth = (focused || isSelected) ? 3 : 2;
      ctx.strokeRect(tabX + 1, topY + 1, tabW - 2, 38);

      ctx.font = FONT.BODY;
      ctx.fillStyle = (lit || isSelected) ? '#ffffff' : '#9bb4de';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(tab.label, tabX + tabW * 0.5, topY + 20);

      this._registerHit({
        id: tab.id,
        x: tabX,
        y: topY,
        w: tabW,
        h: 40,
        onClick: () => vm.actions.setOnlineTournTab(tab.key),
      });
      tabX += tabW + 10;
    });

    const cashText = `$${vm.money.toLocaleString()}`;
    const cashW = this._measurePillWidth(ctx, cashText, FONT.BODY, { minW: 168, padX: 28 });
    this._drawPill(ctx, fx + fw - 18 - cashW, topY, cashW, 40, cashText, {
      bg: '#0c2616',
      border: '#38d86b',
      color: COL.green,
      font: FONT.BODY,
    });

    const gap = 12;
    const cardW = Math.floor((innerW - gap * 2) / 3);
    const btnW = 360;
    const btnY = fy + fh - 58;

    if (activeTab === 'JOIN_ANY') {
      // =====================================================================
      // TAB 1: JOIN ANY ELIGIBLE
      // =====================================================================
      const clsY = fy + 60;
      const clsH = 84;
      const legalCount = vm.legalRaceBuildCount || 0;

      CUP_CLASS_LIST.forEach((cls, idx) => {
        const bx = innerX + idx * (cardW + gap);
        const bw = idx === CUP_CLASS_LIST.length - 1 ? (innerX + innerW - bx) : cardW;
        const count = vm.getLegalBuildCountForClass ? vm.getLegalBuildCountForClass(cls.id) : 0;
        const ok = count > 0;
        this._drawSubPanel(
          ctx,
          bx,
          clsY,
          bw,
          clsH,
          ok ? '#0c1c3a' : '#261018',
          ok ? cls.color : '#6e2b36'
        );

        const midX = bx + bw * 0.5;
        ctx.font = FONT.HEAD;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillStyle = cls.color;
        ctx.fillText(cls.fullLabel, midX, clsY + 10);

        const capTxt = cls.id === 'HIGH' ? 'ANY PART QUALITY ALLOWED' : `MAX ${cls.label} QUALITY PARTS`;
        ctx.font = FONT.SMALL;
        ctx.fillStyle = '#dce8ff';
        ctx.fillText(capTxt, midX, clsY + 38);

        ctx.fillStyle = ok ? COL.green : '#ff9c9c';
        ctx.fillText(
          ok ? `${count} LEGAL VEHICLE${count === 1 ? '' : 'S'} READY` : 'NO LEGAL VEHICLES FOR THIS CLASS',
          midX,
          clsY + 58
        );
      });

      // Live Open Lobbies Panel
      const listY = clsY + clsH + gap;
      const listH = 388;
      this._drawSubPanel(ctx, innerX, listY, innerW, listH, '#091430', COL.cyan);

      const openLobbies = Array.isArray(vm.onlineOpenLobbies) ? vm.onlineOpenLobbies : [];
      ctx.font = FONT.HEAD;
      ctx.fillStyle = COL.cyan;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(
        `OPEN ${isLocal ? 'LOCAL CLASS' : 'GLOBAL'} TOURNAMENT LOBBIES (${openLobbies.length})`,
        innerX + 16,
        listY + 14
      );

      ctx.font = FONT.SMALL;
      ctx.fillStyle = COL.textDim;
      ctx.textAlign = 'right';
      ctx.fillText('AUTO-MATCHES YOUR LEGAL GARAGE CAR TO AN OPEN LOBBY', innerX + innerW - 16, listY + 18);

      if (openLobbies.length === 0) {
        this._drawSubPanel(ctx, innerX + 24, listY + 62, innerW - 48, listH - 86, '#0c1633', '#2b4570');
        ctx.font = FONT.HEAD;
        ctx.fillStyle = COL.gold;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('NO OPEN TOURNAMENT LOBBIES RIGHT NOW', innerX + innerW * 0.5, listY + listH * 0.5 - 16);

        ctx.font = FONT.BODY;
        ctx.fillStyle = '#dce8ff';
        ctx.fillText(
          'Press JOIN ANY ELIGIBLE to wait and auto-join the next open lobby, or switch to CREATE CUSTOM.',
          innerX + innerW * 0.5,
          listY + listH * 0.5 + 22
        );
      } else {
        const rowH = 54;
        const rowGap = 8;
        const startY = listY + 56;
        openLobbies.slice(0, 5).forEach((lob, idx) => {
          const ry = startY + idx * (rowH + rowGap);
          const lobCup = getCupById(lob.cupId);
          const lobClass = getCupClassById(lob.classId);
          const legalForClass = vm.getLegalBuildCountForClass ? vm.getLegalBuildCountForClass(lobClass.id) : 0;
          const eligible = legalForClass > 0;
          const hitId = `online-open-lobby-${idx}`;
          const hovered = eligible && this._isHovered(hitId);

          this._drawSubPanel(
            ctx,
            innerX + 16,
            ry,
            innerW - 32,
            rowH,
            hovered ? '#1a3566' : (eligible ? '#0e1d3f' : '#241118'),
            hovered ? COL.gold : (eligible ? lobCup.color : '#6e2b36')
          );

          this._drawCupSymbol(ctx, innerX + 44, ry + rowH * 0.5, 24, lobCup);

          ctx.font = FONT.BODY;
          ctx.fillStyle = '#ffffff';
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.fillText(
            `${lobCup.shortName}  •  ${lobClass.fullLabel}`,
            innerX + 70,
            ry + rowH * 0.5
          );

          ctx.font = FONT.SMALL;
          ctx.fillStyle = COL.cyan;
          ctx.textAlign = 'center';
          ctx.fillText(
            `${lob.playerCount}/${lob.maxPlayers} PLAYERS  •  FREE ENTRY`,
            innerX + innerW * 0.58,
            ry + rowH * 0.5
          );

          const statusTxt = eligible
            ? 'ELIGIBLE'
            : `NO ${lobClass.label} LEGAL CAR`;
          ctx.fillStyle = eligible ? COL.green : '#ff9c9c';
          ctx.textAlign = 'right';
          ctx.fillText(statusTxt, innerX + innerW - 32, ry + rowH * 0.5);

          if (eligible) {
            this._registerHit({
              id: hitId,
              x: innerX + 16,
              y: ry,
              w: innerW - 32,
              h: rowH,
              onClick: () => vm.actions.joinSpecificOnlineLobby(lobCup.id, lobClass.id),
            });
          }
        });
      }

      // Legal Vehicles Strip
      const statusY = listY + listH + gap;
      const statusH = 66;
      const warnMsg = legalCount === 0
        ? 'No race-ready vehicles in your Garage. Repair broken parts or install missing required parts in Garage!'
        : '';
      this._drawLegalVehiclesStrip(ctx, vm, {
        x: innerX,
        y: statusY,
        w: innerW,
        h: statusH,
        warnMsg,
      });

      // Bottom action buttons
      const joinBtnW = 300;
      this._drawButton(ctx, {
        id: 'online-tourn-join-any-btn',
        x: Math.round(UI_W * 0.5 - joinBtnW * 0.5),
        y: btnY,
        w: joinBtnW,
        h: DIM.BTN_H,
        label: 'JOIN ANY',
        variant: 'secondary',
        font: FONT.HEAD,
        disabled: legalCount === 0,
        focusId,
        onClick: vm.actions.joinOnlineAnyTournament,
      });
      return;
    }

    // =======================================================================
    // TAB 2: CREATE CUSTOM (IDENTICAL TO REGULAR TOURNAMENT SETUP)
    // =======================================================================
    const activeCup = getCupById(vm.selectedOnlineCupId || 'blue-square');
    const activeClass = getCupClassById(vm.selectedOnlineClassId || 'STANDARD');
    const cupMaps = vm.onlineCupMaps || MAPS;
    const entryFee = getCupEntryFee(activeCup, activeClass.id);
    const payouts = getCupPayouts(activeCup, activeClass.id);
    const halfRefund = Math.round(entryFee / 2);
    const canAfford = vm.money >= entryFee;
    const eligibleClassBuilds = vm.getLegalBuildsForClass ? vm.getLegalBuildsForClass(activeClass.id) : [];
    const legalClassCount = eligibleClassBuilds.length;
    const hasAnyLegalCar = (vm.legalRaceBuildCount || 0) > 0;

    // --- EXPANDED CUP CARDS ---
    const cupY = fy + 60;
    const cupH = 114;

    this._drawTournamentCupCards(ctx, vm, {
      innerX,
      innerW,
      cupY,
      cupH,
      gap,
      cardW,
      activeCup,
      focusId,
      idPrefix: 'online-tourn-cup',
      onSelect: (cupId) => vm.actions.selectOnlineCup(cupId),
    });

    // --- EXPANDED CLASS BUTTONS ---
    const clsY = cupY + cupH + gap;
    const clsH = 84;

    CUP_CLASS_LIST.forEach((cls, idx) => {
      const bx = innerX + idx * (cardW + gap);
      const bw = idx === CUP_CLASS_LIST.length - 1 ? (innerX + innerW - bx) : cardW;
      const id = `online-tourn-class-${idx}`;
      const active = cls.id === activeClass.id;
      const focused = this._isFocused(id, focusId);
      const hovered = this._isHovered(id);
      const lit = focused || hovered;

      const clsFee = getCupEntryFee(activeCup, cls.id);
      const clsPayouts = getCupPayouts(activeCup, cls.id);
      const capLabel = cls.id === 'HIGH' ? 'ANY PARTS' : `MAX ${cls.label} PARTS`;

      ctx.fillStyle = COL.black;
      ctx.fillRect(bx + 3, clsY + 3, bw, clsH);

      const bg = lit
        ? '#c92a2a'
        : active
          ? (cls.id === 'LOW' ? '#4a2415' : (cls.id === 'HIGH' ? '#4a3d0a' : '#153463'))
          : '#0a132c';
      const border = (lit || active) ? (lit ? COL.gold : cls.color) : '#4667a8';

      ctx.fillStyle = bg;
      ctx.fillRect(bx, clsY, bw, clsH);
      ctx.strokeStyle = border;
      ctx.lineWidth = (focused || active) ? 3 : 2;
      ctx.strokeRect(bx + 1, clsY + 1, bw - 2, clsH - 2);

      const midX = bx + bw * 0.5;
      ctx.font = FONT.HEAD;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillStyle = COL.black;
      ctx.fillText(cls.fullLabel, midX + 2, clsY + 12);
      ctx.fillStyle = (active || lit) ? '#ffffff' : cls.color;
      ctx.fillText(cls.fullLabel, midX, clsY + 10);

      ctx.font = FONT.SMALL;
      ctx.fillStyle = (active || lit) ? '#fff0a8' : '#dce8ff';
      ctx.fillText(
        this._fitText(ctx, `FREE ENTRY  •  ${capLabel}`, bw - 18),
        midX,
        clsY + 40
      );

      ctx.font = FONT.SMALL;
      ctx.fillStyle = COL.green;
      ctx.fillText(
        this._fitText(
          ctx,
          `NO PAYOUT  •  ${cls.botDesc.toUpperCase()}`,
          bw - 18
        ),
        midX,
        clsY + 60
      );

      this._registerHit({
        id,
        x: bx,
        y: clsY,
        w: bw,
        h: clsH,
        onClick: () => vm.actions.selectOnlineClass(cls.id),
      });
    });

    // --- 3x2 SCHEDULE GRID WITH MAP THUMBNAILS ---
    const gridY = clsY + clsH + gap;
    const cardH = 126;

    cupMaps.forEach((m, idx) => {
      const col = idx % 3;
      const row = Math.floor(idx / 3);
      const cx = innerX + col * (cardW + gap);
      const cw = col === 2 ? (innerX + innerW - cx) : cardW;
      const cy = gridY + row * (cardH + gap);
      this._drawSubPanel(ctx, cx, cy, cw, cardH, '#0c1633', activeCup.color);

      const thumbSize = 104;
      const thumbX = cx + 11;
      const thumbY = cy + 11;
      ctx.fillStyle = '#060d20';
      ctx.fillRect(thumbX, thumbY, thumbSize, thumbSize);
      const thumbCanvas = this._getMapThumbnail(m);
      if (thumbCanvas) {
        ctx.drawImage(thumbCanvas, thumbX, thumbY, thumbSize, thumbSize);
      } else {
        ctx.font = FONT.TINY;
        ctx.fillStyle = COL.textDim;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('MAP', thumbX + thumbSize * 0.5, thumbY + thumbSize * 0.5);
      }
      ctx.strokeStyle = activeCup.color;
      ctx.lineWidth = 2;
      ctx.strokeRect(thumbX + 0.5, thumbY + 0.5, thumbSize - 1, thumbSize - 1);

      const tx = thumbX + thumbSize + 12;
      const tw = cw - (tx - cx) - 12;

      ctx.font = FONT.SMALL;
      ctx.fillStyle = COL.cyan;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(`ROUND ${idx + 1} • ${getTournamentLaps(activeCup, m)} LAPS`, tx, cy + 14);

      ctx.font = FONT.BODY;
      ctx.fillStyle = '#ffffff';
      this._drawWrappedText(ctx, m.name, tx, cy + 40, tw, 24, 2);

      ctx.font = FONT.SMALL;
      ctx.fillStyle = COL.gold;
      ctx.fillText(this._fitText(ctx, m.badge, tw), tx, cy + 94);
    });

    // 6th slot: Cup Prize Pool & Online Class Cap Card
    if (cupMaps.length === 5) {
      const cx = innerX + 2 * (cardW + gap);
      const cw = innerX + innerW - cx;
      const cy = gridY + (cardH + gap);
      this._drawSubPanel(ctx, cx, cy, cw, cardH, '#0d1e3d', activeCup.color);
      this._drawCupSymbol(ctx, cx + 28, cy + 28, 24, activeCup);

      ctx.font = FONT.HEAD;
      ctx.fillStyle = activeCup.color;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(this._fitText(ctx, `${activeCup.shortName}`, cw - 62), cx + 48, cy + 15);

      ctx.font = FONT.SMALL;
      ctx.fillStyle = '#dce8ff';
      ctx.fillText(`${activeClass.fullLabel}  •  FREE ENTRY`, cx + 14, cy + 50);
      ctx.fillStyle = COL.green;
      ctx.fillText('NO ENTRY FEE  •  NO CASH PAYOUT', cx + 14, cy + 74);
      ctx.fillStyle = '#a8c4e8';
      ctx.fillText(`${activeClass.botDesc.toUpperCase()}`, cx + 14, cy + 98);
    }

    // --- LEGAL VEHICLES PREVIEW STRIP (FILTERED TO CLASS) ---
    const statusY = gridY + 2 * cardH + gap + gap;
    const statusH = 66;
    const warnMsg = !hasAnyLegalCar
      ? 'No race-ready vehicles in your Garage. Repair broken parts or install missing required parts in Garage!'
      : (legalClassCount === 0
          ? `No legal vehicles for ${activeClass.fullLabel} (max ${activeClass.label} quality parts online).`
          : '');

    this._drawLegalVehiclesStrip(ctx, vm, {
      x: innerX,
      y: statusY,
      w: innerW,
      h: statusH,
      warnMsg,
      builds: eligibleClassBuilds,
      headerLabel: `${activeClass.label} RIGS`,
    });

    // --- BOTTOM ACTION BUTTONS ---
    const createBtnW = 300;
    this._drawButton(ctx, {
      id: 'online-tourn-start-btn',
      x: Math.round(UI_W * 0.5 - createBtnW * 0.5),
      y: btnY,
      w: createBtnW,
      h: DIM.BTN_H,
      label: 'CREATE LOBBY',
      variant: 'secondary',
      font: FONT.HEAD,
      disabled: legalClassCount === 0,
      focusId,
      onClick: vm.actions.joinOnlineTournament,
    });
  }

  // -------------------------------------------------------------------------
  // 2. ONLINE MATCHMAKING LOBBY
  // -------------------------------------------------------------------------
  _renderOnlineLobby(ctx, vm, focusId) {
    const fw = 980;
    const fh = 620;
    const fx = Math.round((UI_W - fw) * 0.5);
    const fy = Math.round((UI_H - fh) * 0.5);
    this._drawFrame(ctx, fx, fy, fw, fh);

    const lobby = vm.onlineLobby || {
      status: 'CONNECTING',
      message: 'CONNECTING TO SERVER...',
      mode: 'single',
      anyEligible: false,
      scope: 'global',
      cupId: 'blue-square',
      cupName: '',
      entryFee: 0,
      playerCount: 0,
      maxPlayers: RACE_GRID_SIZE,
      players: [],
      error: '',
    };
    const isTournLobby = lobby.mode === 'tournament';
    const isAnySearch = Boolean(lobby.anyEligible || lobby.status === 'SEARCHING_ANY');
    const lobbyClass = getCupClassById(lobby.classId || 'STANDARD');
    const lobbyCup = getCupById(lobby.cupId || 'blue-square');
    const lobbyTitle = isAnySearch
      ? 'ONLINE TOURNAMENT • ANY ELIGIBLE'
      : (isTournLobby
          ? `ONLINE ${lobby.cupName || lobbyCup.shortName} • ${lobby.classLabel || lobbyClass.fullLabel}`
          : 'ONLINE CONTEST');

    const innerX = fx + 24;
    const innerW = fw - 48;
    const lobbyBackW = 100;
    this._drawButton(ctx, {
      id: 'online-lobby-back-btn',
      x: innerX,
      y: fy + 16,
      w: lobbyBackW,
      h: 38,
      label: 'BACK',
      variant: 'danger',
      font: FONT.SMALL,
      focusId,
      onClick: vm.actions.cancelOnline,
    });
    const lobbyTitleW = this._measurePillWidth(ctx, lobbyTitle, FONT.BODY, {
      minW: 280,
      padX: 32,
      maxW: innerW - lobbyBackW - 24,
    });
    this._drawPill(ctx, innerX + lobbyBackW + 12, fy + 16, lobbyTitleW, 38, lobbyTitle, {
      bg: '#0c2438',
      border: isTournLobby ? COL.gold : COL.cyan,
      color: isTournLobby ? COL.gold : COL.cyan,
      font: FONT.BODY,
    });

    const remainingSec = vm.onlineRemainingSec;
    const isError = Boolean(lobby.error);
    const isLookingForMore = lobby.status === 'LOOKING_FOR_MORE';

    // Status Banner
    const bannerY = fy + 68;
    const bannerH = isLookingForMore ? 96 : 74;
    this._drawSubPanel(
      ctx,
      innerX,
      bannerY,
      innerW,
      bannerH,
      isError ? '#3b1016' : (isLookingForMore ? '#0d261c' : '#091430'),
      isError ? COL.red : (isLookingForMore ? COL.green : COL.cyan)
    );

    const dots = '.'.repeat(1 + (Math.floor(this._animTime * 2.2) % 3));
    const statusText = isError
      ? lobby.error
      : `${(lobby.message || 'SEARCHING FOR PLAYER').replace(/\.+$/, '')}${dots}`;

    ctx.font = FONT.HEAD;
    ctx.fillStyle = isError ? '#ff9c9c' : (isLookingForMore ? COL.green : COL.cyan);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    if (isError) {
      ctx.font = FONT.SMALL;
      const lines = Math.min(3, this._wrapLines(ctx, statusText, innerW - 32).length);
      this._drawWrappedText(ctx, statusText, UI_W * 0.5, bannerY + Math.round((bannerH - lines * 20) / 2) + 2, innerW - 32, 20, 3);
    } else {
      ctx.fillText(this._fitText(ctx, statusText, innerW - 32), UI_W * 0.5, bannerY + 14);
    }

    if (!isError) {
      const scopeTag = (lobby.onlineClassOnly || lobby.scope === 'local') ? 'LOCAL CLASS' : 'GLOBAL';
      const modeDetail = isAnySearch
        ? `${scopeTag}  •  AUTO-JOINING FIRST OPEN LOBBY WITH A LEGAL CAR IN YOUR GARAGE`
        : (isTournLobby
            ? `${scopeTag}  •  FREE ENTRY  •  ${lobbyClass.label} BOTS FILL OPEN SLOTS`
            : `${scopeTag}  •  RANDOM BLUE SQUARE TRACK  •  NO ENTRY FEE  •  BOTS FILL OPEN SLOTS`);
      const countTxt = isAnySearch
        ? modeDetail
        : `${lobby.playerCount || 0} / ${lobby.maxPlayers || RACE_GRID_SIZE} PLAYERS  •  ${modeDetail}`;
      ctx.font = FONT.SMALL;
      ctx.fillStyle = COL.textDim;
      ctx.fillText(countTxt, UI_W * 0.5, bannerY + 46);
    }

    // 15s countdown bar when 2-5 players are in the lobby
    if (isLookingForMore && remainingSec != null) {
      const barX = innerX + 24;
      const barY = bannerY + 70;
      const barW = innerW - 48;
      const barH = 14;
      const frac = Math.max(0, Math.min(1, remainingSec / 15));
      ctx.fillStyle = '#07101f';
      ctx.fillRect(barX, barY, barW, barH);
      ctx.fillStyle = remainingSec <= 3.5 ? COL.gold : COL.green;
      ctx.fillRect(barX, barY, Math.round(barW * frac), barH);
      ctx.strokeStyle = '#2d4c94';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(barX, barY, barW, barH);

      ctx.font = FONT.TINY;
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(
        `STARTING IN ${Math.ceil(remainingSec)}S (RESETS WHEN NEW PLAYER JOINS)`,
        UI_W * 0.5,
        barY + barH * 0.5 + 0.5
      );
    }

    // 8-slot Lobby Grid
    const listY = bannerY + bannerH + 12;
    const maxSlots = lobby.maxPlayers || RACE_GRID_SIZE;
    const rowH = maxSlots > 6 ? 40 : 44;
    const rowGap = maxSlots > 6 ? 6 : 8;
    const players = lobby.players || [];

    for (let i = 0; i < maxSlots; i++) {
      const ry = listY + i * (rowH + rowGap);
      const p = players[i];
      this._drawSubPanel(
        ctx,
        innerX,
        ry,
        innerW,
        rowH,
        p ? '#0f1f44' : '#081024',
        p ? COL.cyan : '#223561'
      );

      ctx.font = FONT.BODY;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      if (p) {
        ctx.fillStyle = COL.gold;
        ctx.fillText(`P${i + 1}`, innerX + 14, ry + rowH * 0.5);
        if (vm.garage) {
          vm.garage.drawVehiclePreviewByRgb(ctx, innerX + 54, ry + 2, 54, rowH - 4, p.body || 'suv', p.color, p.liftNorm || 0);
        }
        ctx.fillStyle = COL.text;
        ctx.fillText(String(p.username || 'PLAYER').toUpperCase(), innerX + 116, ry + rowH * 0.5);

        ctx.font = FONT.SMALL;
        ctx.fillStyle = COL.cyan;
        ctx.textAlign = 'right';
        ctx.fillText(`${p.buildName || 'CUSTOM RIG'} (${p.chassisName || 'SUV'})`, innerX + innerW - 14, ry + rowH * 0.5);
      } else {
        ctx.fillStyle = COL.textDim;
        ctx.fillText(`SLOT ${i + 1}`, innerX + 14, ry + rowH * 0.5);
        ctx.font = FONT.SMALL;
        ctx.textAlign = 'right';
        ctx.fillText(
          isLookingForMore ? 'WAITING FOR PLAYER (AI BOT FILL)' : 'SEARCHING...',
          innerX + innerW - 14,
          ry + rowH * 0.5
        );
      }
    }
  }

  // -------------------------------------------------------------------------
  // 2B. PLAY ONLINE MODE SELECT MODAL (2x2: Global/Local × Tournament/Contest)
  // -------------------------------------------------------------------------
  _renderOnlineModeModal(ctx, vm, focusId) {
    ctx.fillStyle = 'rgba(4, 7, 14, 0.82)';
    ctx.fillRect(0, 0, UI_W, UI_H);

    const modal = vm.onlineModeModal;
    const options = (modal && Array.isArray(modal.options)) ? modal.options : [];

    const cols = 2;
    const rows = Math.max(1, Math.ceil(options.length / cols));
    const btnW = 260;
    const btnH = 72;
    const btnGapX = 16;
    const btnGapY = 16;
    const backH = 44;
    const gridW = cols * btnW + (cols - 1) * btnGapX;
    const gridH = rows * btnH + Math.max(0, rows - 1) * btnGapY;
    const fw = Math.max(560, gridW + 48);
    const fh = 84 + gridH + backH + 40;
    const fx = Math.round((UI_W - fw) * 0.5);
    const fy = Math.round((UI_H - fh) * 0.5);
    this._drawFrame(ctx, fx, fy, fw, fh);

    ctx.font = FONT.HEAD;
    ctx.fillStyle = COL.cyan;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText((modal && modal.title) || 'PLAY ONLINE', UI_W * 0.5, fy + 22);

    const startX = Math.round((UI_W - gridW) * 0.5);
    const startY = fy + 66;
    options.forEach((opt, idx) => {
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      const bx = startX + col * (btnW + btnGapX);
      const by = startY + row * (btnH + btnGapY);
      this._drawButton(ctx, {
        id: `online-mode-${idx}`,
        x: bx,
        y: by,
        w: btnW,
        h: btnH,
        label: opt.label,
        variant: opt.disabled ? 'secondary' : (opt.scope === 'global' ? 'primary' : 'secondary'),
        font: FONT.BODY,
        focusId,
        disabled: Boolean(opt.disabled),
        onClick: opt.disabled ? null : () => vm.actions.selectOnlineMode(idx),
      });
    });

    const backY = startY + gridH + 18;
    this._drawButton(ctx, {
      id: 'online-mode-back-btn',
      x: Math.round((UI_W - gridW) * 0.5),
      y: backY,
      w: gridW,
      h: backH,
      label: 'BACK',
      variant: 'danger',
      font: FONT.BODY,
      focusId,
      onClick: vm.actions.closeOnlineMode,
    });
  }

  // -------------------------------------------------------------------------
  // 2C. PRACTICE WEATHER SELECT MODAL
  // -------------------------------------------------------------------------
  _renderPracticeWeatherModal(ctx, vm, focusId) {
    ctx.fillStyle = 'rgba(4, 7, 14, 0.82)';
    ctx.fillRect(0, 0, UI_W, UI_H);

    const modal = vm.practiceWeatherModal;
    const options = (modal && Array.isArray(modal.options)) ? modal.options : [];

    const btnW = 420;
    const btnH = 56;
    const btnGap = 8;
    const backH = 44;
    const fw = 480;
    const fh = 104 + options.length * btnH + Math.max(0, options.length - 1) * btnGap + backH + 40;
    const fx = Math.round((UI_W - fw) * 0.5);
    const fy = Math.round((UI_H - fh) * 0.5);
    this._drawFrame(ctx, fx, fy, fw, fh);

    ctx.font = FONT.HEAD;
    ctx.fillStyle = COL.cyan;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText('PRACTICE WEATHER', UI_W * 0.5, fy + 20);

    ctx.font = FONT.SMALL;
    ctx.fillStyle = COL.muted;
    ctx.fillText('SELECT CONDITIONS FOR CANYON RALLYCROSS', UI_W * 0.5, fy + 56);

    const startX = Math.round((UI_W - btnW) * 0.5);
    const startY = fy + 86;
    options.forEach((opt, idx) => {
      const by = startY + idx * (btnH + btnGap);
      const id = `practice-weather-${idx}`;
      const lit = this._isFocused(id, focusId) || this._isHovered(id);
      this._drawButton(ctx, {
        id,
        x: startX,
        y: by,
        w: btnW,
        h: btnH,
        label: opt.label,
        labelOffsetY: -9,
        variant: opt.id === 'hell' ? 'danger' : 'secondary',
        font: FONT.BODY,
        focusId,
        onClick: () => vm.actions.selectPracticeWeather(idx),
      });
      if (opt.desc) {
        ctx.font = FONT.TINY;
        ctx.fillStyle = lit ? '#ffe8a3' : (opt.id === 'hell' ? '#ffaaaa' : COL.muted);
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(opt.desc, UI_W * 0.5, by + btnH - 15);
      }
    });

    const backY = startY + options.length * btnH + Math.max(0, options.length - 1) * btnGap + 14;
    this._drawButton(ctx, {
      id: 'practice-weather-back-btn',
      x: startX,
      y: backY,
      w: btnW,
      h: backH,
      label: 'BACK',
      variant: 'danger',
      font: FONT.BODY,
      focusId,
      onClick: vm.actions.closePracticeWeather,
    });
  }

  _renderPracticeCustomMapModal(ctx, vm, focusId) {
    ctx.fillStyle = 'rgba(4, 7, 14, 0.82)';
    ctx.fillRect(0, 0, UI_W, UI_H);

    const modal = vm.practiceCustomMapModal;
    const maps = (modal && Array.isArray(modal.maps)) ? modal.maps : [];
    const weatherLabel = (modal && modal.weatherLabel) ? modal.weatherLabel : 'CLEAR';

    const fw = 580;
    const fh = 560;
    const fx = Math.round((UI_W - fw) * 0.5);
    const fy = Math.round((UI_H - fh) * 0.5);
    this._drawFrame(ctx, fx, fy, fw, fh);

    ctx.font = FONT.HEAD;
    ctx.fillStyle = COL.cyan;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText('CUSTOM PRACTICE MAPS', UI_W * 0.5, fy + 20);

    ctx.font = FONT.SMALL;
    ctx.fillStyle = COL.muted;
    ctx.fillText(`SELECT A CUSTOM TRACK  •  ${weatherLabel}`, UI_W * 0.5, fy + 56);

    const clip = {
      x: fx + 24,
      y: fy + 88,
      w: fw - 48,
      h: fh - 178,
    };

    // Recessed list well
    ctx.fillStyle = '#070f24';
    ctx.fillRect(clip.x, clip.y, clip.w, clip.h);
    ctx.strokeStyle = '#2b4478';
    ctx.lineWidth = 2;
    ctx.strokeRect(clip.x + 1, clip.y + 1, clip.w - 2, clip.h - 2);

    if (modal && modal.loading) {
      ctx.font = FONT.BODY;
      ctx.fillStyle = COL.gold;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('LOADING CUSTOM MAPS...', UI_W * 0.5, clip.y + clip.h * 0.5);
    } else if (modal && modal.error && maps.length === 0) {
      ctx.font = FONT.SMALL;
      ctx.fillStyle = '#ff8080';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(modal.error).toUpperCase(), UI_W * 0.5, clip.y + clip.h * 0.5);
    } else if (maps.length === 0) {
      ctx.font = FONT.BODY;
      ctx.fillStyle = COL.muted;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('NO CUSTOM MAPS FOUND', UI_W * 0.5, clip.y + clip.h * 0.5 - 12);
      ctx.font = FONT.TINY;
      ctx.fillText('ADD TRACK FOLDERS TO custom-maps/', UI_W * 0.5, clip.y + clip.h * 0.5 + 16);
    } else {
      const scrollKey = 'practiceCustomMaps';
      const btnH = 64;
      const btnGap = 10;
      const pad = 10;
      const totalContentH = pad * 2 + maps.length * btnH + Math.max(0, maps.length - 1) * btnGap;
      const maxScroll = Math.max(0, totalContentH - clip.h);
      if ((this.scrollOffsets[scrollKey] || 0) > maxScroll) {
        this.scrollOffsets[scrollKey] = maxScroll;
      }
      const scrollTop = this.scrollOffsets[scrollKey] || 0;
      const hasScrollbar = totalContentH > clip.h;
      const btnX = clip.x + 10;
      const btnW = clip.w - 20 - (hasScrollbar ? 12 : 0);

      ctx.save();
      ctx.beginPath();
      ctx.rect(clip.x + 2, clip.y + 2, clip.w - 4, clip.h - 4);
      ctx.clip();

      maps.forEach((m, idx) => {
        const by = clip.y + pad + idx * (btnH + btnGap) - scrollTop;
        const id = `practice-custom-map-${idx}`;
        const lit = this._isFocused(id, focusId) || this._isHovered(id);
        const label = String(m.name || m.id || 'CUSTOM MAP').toUpperCase();
        const detail = `${String(m.badge || 'CUSTOM TRACK').toUpperCase()}  •  ${m.size || 1024}PX  •  ${m.id}`;

        this._drawButton(ctx, {
          id,
          x: btnX,
          y: by,
          w: btnW,
          h: btnH,
          label,
          labelOffsetY: -10,
          variant: 'secondary',
          font: FONT.BODY,
          disabled: Boolean(modal && modal.selecting),
          focusId,
          clip,
          scrollKey,
          scrollBounds: { y: by, h: btnH },
          onClick: () => vm.actions.selectPracticeCustomMap(idx),
        });

        ctx.font = FONT.TINY;
        ctx.fillStyle = lit ? '#ffe8a3' : COL.muted;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(detail, btnX + btnW * 0.5, by + btnH - 16);
      });

      ctx.restore();

      this.scrollZones.push({ key: scrollKey, x: clip.x, y: clip.y, w: clip.w, h: clip.h, maxScroll });
      this._drawScrollbar(ctx, clip.x + clip.w - 10, clip.y + 4, clip.h - 8, scrollTop, totalContentH, clip.h);
    }

    if (modal && modal.selecting) {
      ctx.font = FONT.TINY;
      ctx.fillStyle = COL.gold;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('LOADING TRACK DATA...', UI_W * 0.5, fy + fh - 68);
    } else if (modal && modal.error && maps.length > 0) {
      ctx.font = FONT.TINY;
      ctx.fillStyle = '#ff8080';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(modal.error).toUpperCase(), UI_W * 0.5, fy + fh - 68);
    }

    this._drawButton(ctx, {
      id: 'practice-custom-map-back-btn',
      x: Math.round(UI_W * 0.5 - 160),
      y: fy + fh - 58,
      w: 320,
      h: 44,
      label: 'BACK',
      variant: 'danger',
      font: FONT.BODY,
      disabled: Boolean(modal && modal.selecting),
      focusId,
      onClick: vm.actions.closePracticeCustomMap,
    });
  }

  // -------------------------------------------------------------------------
  // 3. TIME TRIAL SETUP
  // -------------------------------------------------------------------------
  _renderTimeTrial(ctx, vm, focusId) {
    const fw = 1244;
    const fh = 696;
    const fx = Math.round((UI_W - fw) * 0.5);
    const fy = Math.round((UI_H - fh) * 0.5);
    this._drawFrame(ctx, fx, fy, fw, fh);

    const innerX = fx + 18;
    const innerW = fw - 36;

    // --- HEADER BAR ---
    const topBarY = fy + 10;
    this._drawButton(ctx, {
      id: 'tt-back-btn',
      x: innerX,
      y: topBarY,
      w: 110,
      h: 40,
      label: 'BACK',
      variant: 'danger',
      font: FONT.BODY,
      focusId,
      onClick: vm.actions.leaveTimeTrialMenu || vm.actions.openMainMenu,
    });
    this._drawPill(ctx, innerX + 122, topBarY, 210, 40, 'TIME TRIAL', {
      bg: '#1c1808',
      border: COL.gold,
      color: COL.gold,
      font: FONT.HEAD,
    });

    if (vm.user && vm.user.isLoggedIn) {
      this._drawPill(ctx, fx + fw - 18 - 168, topBarY, 168, 40, `$${vm.money.toLocaleString()}`, {
        bg: '#0c2616',
        border: '#38d86b',
        color: COL.green,
        font: FONT.BODY,
      });
    } else {
      this._drawPill(ctx, fx + fw - 18 - 168, topBarY, 168, 40, 'GUEST MODE', {
        bg: '#1c1808',
        border: COL.gold,
        color: COL.gold,
        font: FONT.SMALL,
      });
    }

    const leftX = innerX;
    const leftW = 380;
    const rightX = leftX + leftW + 18;
    const rightW = innerX + innerW - rightX;
    const topY = fy + 60;

    // --- LEFT COLUMN: CUP (locked label or tabs) + TRACK LIST ---
    const activeCup = getCupById(vm.selectedTTCupId);
    const cupMaps = vm.ttCupMaps || MAPS;
    const cupLocked = Boolean(vm.ttCupLocked);

    if (cupLocked) {
      this._drawPill(ctx, leftX, topY, leftW, 38, activeCup.name || activeCup.shortName || 'CUP', {
        bg: '#0c1633',
        border: activeCup.color || COL.gold,
        color: activeCup.color || COL.gold,
        font: FONT.SMALL,
      });
    } else {
      this._drawCupTabs(ctx, {
        x: leftX,
        y: topY,
        w: leftW,
        h: 38,
        selectedCupId: activeCup.id,
        focusId,
        prefix: 'tt',
        compact: true,
        onSelect: vm.actions.selectTTCup,
      });
    }

    const listStartY = topY + 48;
    const rowStep = 74;
    const rowH = 66;
    cupMaps.forEach((m, idx) => {
      const my = listStartY + idx * rowStep;
      const active = idx === vm.selectedTTMapIdx;
      const id = `tt-map-${idx}`;
      const focused = this._isFocused(id, focusId);
      const hovered = this._isHovered(id);

      ctx.fillStyle = COL.black;
      ctx.fillRect(leftX + 3, my + 3, leftW, rowH);
      ctx.fillStyle = (focused || hovered) ? '#c92a2a' : (active ? '#1d70d8' : '#0c1633');
      ctx.fillRect(leftX, my, leftW, rowH);
      ctx.strokeStyle = (focused || hovered || active) ? COL.gold : '#5f86c9';
      ctx.lineWidth = (focused || active) ? 3 : 2;
      ctx.strokeRect(leftX + 1, my + 1, leftW - 2, rowH - 2);

      ctx.font = FONT.BODY;
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(this._fitText(ctx, `${idx + 1}. ${m.name}`, leftW - 16), leftX + 10, my + 9);

      ctx.font = FONT.SMALL;
      ctx.fillStyle = active ? COL.gold : activeCup.color;
      ctx.fillText(this._fitText(ctx, m.badge, leftW - 16), leftX + 10, my + 37);

      this._registerHit({
        id,
        x: leftX,
        y: my,
        w: leftW,
        h: rowH,
        onClick: () => vm.actions.selectTTMap(idx),
      });
    });

    // --- RIGHT COLUMN: LARGE SELECTED MAP PREVIEW + LEADERBOARD ---
    const mapDef = cupMaps[vm.selectedTTMapIdx] || cupMaps[0];
    const heroH = 256;
    this._drawSubPanel(ctx, rightX, topY, rightW, heroH, '#0c1633', activeCup.color);

    // Large square map preview image
    const mapSize = 232;
    const mapX = rightX + 12;
    const mapY = topY + 12;
    ctx.fillStyle = '#060d20';
    ctx.fillRect(mapX, mapY, mapSize, mapSize);
    const thumbCanvas = this._getMapThumbnail(mapDef);
    if (thumbCanvas) {
      ctx.drawImage(thumbCanvas, mapX, mapY, mapSize, mapSize);
    } else {
      ctx.font = FONT.SMALL;
      ctx.fillStyle = COL.textDim;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('LOADING MAP...', mapX + mapSize * 0.5, mapY + mapSize * 0.5);
    }
    ctx.strokeStyle = activeCup.color;
    ctx.lineWidth = 2;
    ctx.strokeRect(mapX + 0.5, mapY + 0.5, mapSize - 1, mapSize - 1);

    // Map Info beside large map image
    const infoX = mapX + mapSize + 18;
    const infoW = rightX + rightW - infoX - 14;

    this._drawCupSymbol(ctx, infoX + 10, topY + 24, 18, activeCup);
    ctx.font = FONT.SMALL;
    ctx.fillStyle = activeCup.color;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(
      this._fitText(ctx, `${activeCup.shortName}  •  ${mapDef.laps || 3} LAPS`, infoW - 28),
      infoX + 26,
      topY + 24
    );

    ctx.font = FONT.TITLE;
    ctx.fillStyle = '#ffffff';
    ctx.textBaseline = 'top';
    this._drawWrappedText(ctx, mapDef.name, infoX, topY + 46, infoW, 36, 2);

    ctx.font = FONT.BODY;
    ctx.fillStyle = COL.gold;
    ctx.fillText(this._fitText(ctx, mapDef.badge, infoW), infoX, topY + 126);

    ctx.font = FONT.SMALL;
    ctx.fillStyle = '#dce8ff';
    this._drawWrappedText(ctx, mapDef.subtitle || '', infoX, topY + 160, infoW, 22, 3);

    // Top Times Leaderboard
    const lbHdrY = topY + heroH + 12;
    ctx.font = FONT.SMALL;
    ctx.fillStyle = COL.gold;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText('TOP TIMES', rightX + 2, lbHdrY);

    const lbY = lbHdrY + 22;
    const lbH = 194;
    this._drawSubPanel(ctx, rightX, lbY, rightW, lbH, '#091129', '#2d4c94');
    const board = (vm.ttBoard || []).slice(0, 5);
    board.forEach((entry, idx) => {
      const ry = lbY + 7 + idx * 36;
      if (entry.isPlayer) {
        ctx.fillStyle = 'rgba(53, 208, 255, 0.22)';
        ctx.fillRect(rightX + 4, ry, rightW - 8, 32);
      }
      if (vm.garage) {
        let vBody = null;
        let vColor = null;
        if (entry.isPlayer && Array.isArray(vm.builds)) {
          const entryBuildNorm = String(entry.build || '').replace(/\s*\(P[12]\)\s*$/i, '').trim().toUpperCase();
          const matchedBuild = vm.builds.find((b) => b && b.name && b.name.trim().toUpperCase() === entryBuildNorm);
          if (matchedBuild) {
            vBody = computeBuildStats(matchedBuild).body;
            vColor = (LIVERY_COLORS[getBuildColorIdx(matchedBuild)] || LIVERY_COLORS[0]).rgb;
          }
        }
        if (!vBody) {
          const matchedVeh = VEHICLES.find((v) => v.name.toUpperCase() === String(entry.name || '').toUpperCase());
          const fallbackVeh = matchedVeh || VEHICLES[(idx + (entry.isPlayer ? 0 : 1)) % VEHICLES.length];
          vBody = fallbackVeh.body || 'suv';
          vColor = fallbackVeh.color;
        }
        vm.garage.drawVehiclePreviewByRgb(ctx, rightX + 8, ry + 1, 40, 30, vBody, vColor, 0.2);
      }
      ctx.font = FONT.BODY;
      const timeText = formatTime(entry.time);
      const timeW = Math.ceil(ctx.measureText(timeText).width);
      const rightEdgeX = rightX + rightW - 10;
      let leftMaxEdgeX = rightEdgeX - timeW - 12;
      const weatherBadge = this._getWeatherBadgeConfig(entry.weather, entry.isWet);
      if (weatherBadge) {
        const pillW = weatherBadge.w;
        const pillH = 22;
        const pillX = rightEdgeX - timeW - 10 - pillW;
        this._drawPill(ctx, pillX, ry + 5, pillW, pillH, weatherBadge.label, {
          bg: weatherBadge.bg,
          border: weatherBadge.border,
          color: weatherBadge.color,
          font: FONT.SMALL,
        });
        leftMaxEdgeX = pillX - 10;
      }
      ctx.font = FONT.BODY;
      ctx.fillStyle = entry.isPlayer ? COL.cyan : COL.text;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(
        this._fitText(ctx, `${ordinal(idx + 1)} ${entry.name} (${entry.build})`, Math.max(80, leftMaxEdgeX - (rightX + 54))),
        rightX + 54,
        ry + 16
      );
      ctx.textAlign = 'right';
      ctx.fillText(timeText, rightEdgeX, ry + 16);
    });

    // --- LEGAL VEHICLES PREVIEW STRIP (IMAGES + NAMES) ---
    const hasLegalTT = (vm.legalRaceBuildCount || (vm.legalRaceBuilds ? vm.legalRaceBuilds.length : 0)) > 0;
    const statusY = fy + 558;
    const statusH = 66;
    const warnMsg = !hasLegalTT
      ? 'No race-ready vehicles in your Garage. Repair broken parts or install missing required parts in Garage!'
      : '';
    this._drawLegalVehiclesStrip(ctx, vm, {
      x: innerX,
      y: statusY,
      w: innerW,
      h: statusH,
      warnMsg,
    });

    // --- BOTTOM ACTION BUTTONS ---
    const btnW = 250;
    const btnY = fy + fh - 58;
    this._drawButton(ctx, {
      id: 'tt-start-btn',
      x: Math.round(UI_W * 0.5 - btnW * 0.5),
      y: btnY,
      w: btnW,
      h: DIM.BTN_H,
      label: 'START',
      variant: 'secondary',
      font: FONT.HEAD,
      disabled: !hasLegalTT,
      focusId,
      onClick: vm.actions.startTimeTrial,
    });
  }

  _drawLegalVehiclesStrip(ctx, vm, { x, y, w, h = 66, warnMsg = '', builds = null, headerLabel = 'LEGAL RIGS' }) {
    if (warnMsg) {
      this._drawSubPanel(ctx, x, y, w, h, '#401014', COL.red);
      ctx.font = FONT.BODY;
      ctx.fillStyle = '#ff9c9c';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(this._fitText(ctx, warnMsg, w - 24), x + w * 0.5, y + h * 0.5);
      return;
    }

    const legalBuilds = Array.isArray(builds) ? builds : (Array.isArray(vm.legalRaceBuilds) ? vm.legalRaceBuilds : []);
    this._drawSubPanel(ctx, x, y, w, h, '#091129', '#2d4c94');

    // Left header block inside strip
    ctx.font = FONT.SMALL;
    ctx.fillStyle = COL.cyan;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(this._fitText(ctx, headerLabel, 108), x + 12, y + 14);
    ctx.font = FONT.TINY;
    ctx.fillStyle = COL.textDim;
    ctx.fillText(`${legalBuilds.length} READY`, x + 12, y + 38);

    // Horizontal row of vehicle chips (sprite + name + MPH) — sized to fit 5 cards across
    const listX = x + 124;
    const listW = w - 134;
    const maxVisible = 5;
    const maxShown = Math.min(legalBuilds.length, maxVisible);
    const overflow = legalBuilds.length - maxShown;
    const moreReserve = overflow > 0 ? 86 : 0;
    const chipGap = 8;
    const chipW = maxShown > 0
      ? Math.floor((listW - moreReserve - chipGap * (maxVisible - 1)) / maxVisible)
      : 196;
    const chipH = h - 16;
    const chipY = y + 8;

    for (let i = 0; i < maxShown; i++) {
      const entry = legalBuilds[i];
      const cx = listX + i * (chipW + chipGap);
      this._drawSubPanel(ctx, cx, chipY, chipW, chipH, '#0e1b3d', '#3b5fa3');

      if (vm.garage) {
        const colorIdx = entry.colorIdx != null ? entry.colorIdx : getBuildColorIdx(entry.build);
        vm.garage.drawChassisPreview(
          ctx,
          cx + 4,
          chipY + 3,
          48,
          chipH - 6,
          (entry.stats && entry.stats.body) || 'suv',
          colorIdx,
          (entry.stats && entry.stats.liftNorm) || 0
        );
      }

      const nameX = cx + 56;
      const nameMaxW = Math.max(40, chipW - 62);
      ctx.font = FONT.SMALL;
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(this._fitText(ctx, (entry.build && entry.build.name) || 'CUSTOM RIG', nameMaxW), nameX, chipY + 8);

      ctx.font = FONT.TINY;
      ctx.fillStyle = COL.gold;
      ctx.fillText(`${entry.mph || 0} MPH`, nameX, chipY + 30);
    }

    if (overflow > 0) {
      const moreX = listX + maxShown * (chipW + chipGap);
      const moreW = Math.max(72, x + w - 10 - moreX);
      this._drawPill(ctx, moreX, chipY + Math.round((chipH - 32) * 0.5), moreW, 32, `+${overflow} MORE`, {
        bg: '#0c2438',
        border: COL.cyan,
        color: COL.cyan,
        font: FONT.TINY,
      });
    }
  }

  _getMapThumbnail(mapDef) {
    if (!mapDef || !mapDef.assets || !mapDef.assets.map) return null;
    if (!this._mapThumbs) this._mapThumbs = new Map();
    let entry = this._mapThumbs.get(mapDef.id);
    if (!entry) {
      const img = new Image();
      const mapUrl = mapDef.assets.map;
      const previewUrl = mapDef.assets.preview || mapUrl.replace(/-map\.png$/, '-preview.png');
      let triedFallback = previewUrl === mapUrl;
      entry = { img, canvas: null, loaded: false };
      img.onload = () => {
        const c = document.createElement('canvas');
        c.width = 256;
        c.height = 256;
        const tctx = c.getContext('2d');
        tctx.imageSmoothingEnabled = true;
        tctx.drawImage(img, 0, 0, 256, 256);
        entry.canvas = c;
        entry.loaded = true;
      };
      img.onerror = () => {
        if (!triedFallback) {
          triedFallback = true;
          img.src = mapUrl;
        }
      };
      img.src = previewUrl;
      this._mapThumbs.set(mapDef.id, entry);
    }
    return entry.loaded ? entry.canvas : null;
  }

  // -------------------------------------------------------------------------
  // 4. TOURNAMENT SETUP (CUP SELECTOR + CHAMPIONSHIP SCHEDULE)
  // -------------------------------------------------------------------------
  _renderTournament(ctx, vm, focusId) {
    const fw = 1244;
    const fh = 696;
    const fx = Math.round((UI_W - fw) * 0.5);
    const fy = Math.round((UI_H - fh) * 0.5);
    this._drawFrame(ctx, fx, fy, fw, fh);

    const activeCup = getCupById(vm.selectedTournCupId);
    const activeClass = getCupClassById(vm.selectedTournClassId);
    const cupMaps = vm.tournCupMaps || MAPS;
    const entryFee = getCupEntryFee(activeCup, activeClass.id);
    const payouts = getCupPayouts(activeCup, activeClass.id);
    const halfRefund = Math.round(entryFee / 2);
    const canAfford = vm.money >= entryFee;

    const innerX = fx + 18;
    const innerW = fw - 36;

    // --- HEADER BAR ---
    const topY = fy + 10;
    this._drawButton(ctx, {
      id: 'tourn-back-btn',
      x: innerX,
      y: topY,
      w: 110,
      h: 40,
      label: 'BACK',
      variant: 'danger',
      font: FONT.BODY,
      focusId,
      onClick: vm.actions.openMainMenu,
    });
    this._drawPill(ctx, innerX + 122, topY, 210, 40, 'TOURNAMENT', {
      bg: '#1c1808',
      border: COL.gold,
      color: COL.gold,
      font: FONT.HEAD,
    });

    this._drawPill(ctx, fx + fw - 18 - 168, topY, 168, 40, `$${vm.money.toLocaleString()}`, {
      bg: '#0c2616',
      border: '#38d86b',
      color: COL.green,
      font: FONT.BODY,
    });

    // --- EXPANDED CUP CARDS ---
    const cupY = fy + 60;
    const cupH = 114;
    const gap = 12;
    const cardW = Math.floor((innerW - gap * 2) / 3);

    this._drawTournamentCupCards(ctx, vm, {
      innerX,
      innerW,
      cupY,
      cupH,
      gap,
      cardW,
      activeCup,
      focusId,
      idPrefix: 'tourn-cup',
      onSelect: (cupId) => vm.actions.selectTournCup(cupId),
    });

    // --- EXPANDED CLASS BUTTONS (LARGER HEADER + ENTRY/PRIZES BELOW, NO "X BOTS") ---
    const clsY = cupY + cupH + gap;
    const clsH = 84;

    CUP_CLASS_LIST.forEach((cls, idx) => {
      const bx = innerX + idx * (cardW + gap);
      const bw = idx === CUP_CLASS_LIST.length - 1 ? (innerX + innerW - bx) : cardW;
      const id = `tourn-class-${idx}`;
      const active = cls.id === activeClass.id;
      const focused = this._isFocused(id, focusId);
      const hovered = this._isHovered(id);
      const lit = focused || hovered;

      const clsFee = getCupEntryFee(activeCup, cls.id);
      const clsPayouts = getCupPayouts(activeCup, cls.id);
      const clsHalf = Math.round(clsFee / 2);

      ctx.fillStyle = COL.black;
      ctx.fillRect(bx + 3, clsY + 3, bw, clsH);

      const bg = lit
        ? '#c92a2a'
        : active
          ? (cls.id === 'LOW' ? '#4a2415' : (cls.id === 'HIGH' ? '#4a3d0a' : '#153463'))
          : '#0a132c';
      const border = (lit || active) ? (lit ? COL.gold : cls.color) : '#4667a8';

      ctx.fillStyle = bg;
      ctx.fillRect(bx, clsY, bw, clsH);
      ctx.strokeStyle = border;
      ctx.lineWidth = (focused || active) ? 3 : 2;
      ctx.strokeRect(bx + 1, clsY + 1, bw - 2, clsH - 2);

      const midX = bx + bw * 0.5;
      // Larger Class Header
      ctx.font = FONT.HEAD;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillStyle = COL.black;
      ctx.fillText(cls.fullLabel, midX + 2, clsY + 12);
      ctx.fillStyle = (active || lit) ? '#ffffff' : cls.color;
      ctx.fillText(cls.fullLabel, midX, clsY + 10);

      // Entry Fee & Refund Line
      ctx.font = FONT.SMALL;
      ctx.fillStyle = (active || lit) ? '#fff0a8' : '#dce8ff';
      ctx.fillText(
        this._fitText(ctx, `ENTRY: $${clsFee.toLocaleString()}  •  4TH-6TH: $${clsHalf.toLocaleString()} BACK`, bw - 18),
        midX,
        clsY + 40
      );

      // Top 3 Prizes Line
      ctx.font = FONT.SMALL;
      ctx.fillStyle = COL.green;
      ctx.fillText(
        this._fitText(
          ctx,
          `1ST $${clsPayouts[0].toLocaleString()} • 2ND $${clsPayouts[1].toLocaleString()} • 3RD $${clsPayouts[2].toLocaleString()}`,
          bw - 18
        ),
        midX,
        clsY + 60
      );

      this._registerHit({
        id,
        x: bx,
        y: clsY,
        w: bw,
        h: clsH,
        onClick: () => vm.actions.selectTournClass(cls.id),
      });
    });

    // --- 3x2 SCHEDULE GRID WITH MAP THUMBNAILS ---
    const gridY = clsY + clsH + gap;
    const cardH = 126;

    cupMaps.forEach((m, idx) => {
      const col = idx % 3;
      const row = Math.floor(idx / 3);
      const cx = innerX + col * (cardW + gap);
      const cw = col === 2 ? (innerX + innerW - cx) : cardW;
      const cy = gridY + row * (cardH + gap);
      this._drawSubPanel(ctx, cx, cy, cw, cardH, '#0c1633', activeCup.color);

      // Map Thumbnail on left side of round card
      const thumbSize = 104;
      const thumbX = cx + 11;
      const thumbY = cy + 11;
      ctx.fillStyle = '#060d20';
      ctx.fillRect(thumbX, thumbY, thumbSize, thumbSize);
      const thumbCanvas = this._getMapThumbnail(m);
      if (thumbCanvas) {
        ctx.drawImage(thumbCanvas, thumbX, thumbY, thumbSize, thumbSize);
      } else {
        ctx.font = FONT.TINY;
        ctx.fillStyle = COL.textDim;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('MAP', thumbX + thumbSize * 0.5, thumbY + thumbSize * 0.5);
      }
      ctx.strokeStyle = activeCup.color;
      ctx.lineWidth = 2;
      ctx.strokeRect(thumbX + 0.5, thumbY + 0.5, thumbSize - 1, thumbSize - 1);

      // Round Details on right side of thumbnail
      const tx = thumbX + thumbSize + 12;
      const tw = cw - (tx - cx) - 12;

      ctx.font = FONT.SMALL;
      ctx.fillStyle = COL.cyan;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(`ROUND ${idx + 1} • ${getTournamentLaps(activeCup, m)} LAPS`, tx, cy + 14);

      ctx.font = FONT.BODY;
      ctx.fillStyle = '#ffffff';
      this._drawWrappedText(ctx, m.name, tx, cy + 40, tw, 24, 2);

      ctx.font = FONT.SMALL;
      ctx.fillStyle = COL.gold;
      ctx.fillText(this._fitText(ctx, m.badge, tw), tx, cy + 94);
    });

    // If cup has 5 rounds, fill 6th slot with Cup Prize Pool Card
    if (cupMaps.length === 5) {
      const cx = innerX + 2 * (cardW + gap);
      const cw = innerX + innerW - cx;
      const cy = gridY + (cardH + gap);
      this._drawSubPanel(ctx, cx, cy, cw, cardH, '#0d1e3d', activeCup.color);
      this._drawCupSymbol(ctx, cx + 28, cy + 28, 24, activeCup);

      ctx.font = FONT.HEAD;
      ctx.fillStyle = activeCup.color;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(this._fitText(ctx, `${activeCup.shortName}`, cw - 62), cx + 48, cy + 15);

      ctx.font = FONT.SMALL;
      ctx.fillStyle = '#dce8ff';
      ctx.fillText(`${activeClass.fullLabel}  •  ENTRY $${entryFee.toLocaleString()}`, cx + 14, cy + 50);
      ctx.fillStyle = COL.green;
      ctx.fillText(
        this._fitText(ctx, `1ST $${payouts[0].toLocaleString()} • 2ND $${payouts[1].toLocaleString()} • 3RD $${payouts[2].toLocaleString()}`, cw - 28),
        cx + 14,
        cy + 74
      );
      ctx.fillStyle = '#a8c4e8';
      ctx.fillText(`4TH-6TH: $${halfRefund.toLocaleString()} BACK  •  END PAYOUT ONLY`, cx + 14, cy + 98);
    }

    // --- LEGAL VEHICLES PREVIEW STRIP (IMAGES + NAMES) ---
    const hasLegalTourn = (vm.legalRaceBuildCount || (vm.legalRaceBuilds ? vm.legalRaceBuilds.length : 0)) > 0;
    const statusY = gridY + 2 * cardH + gap + gap;
    const statusH = 66;
    const warnMsg = !hasLegalTourn
      ? 'No race-ready vehicles in your Garage. Repair broken parts or install missing required parts in Garage!'
      : (!canAfford ? `Insufficient cash for $${entryFee.toLocaleString()} entry fee (you have $${vm.money.toLocaleString()}). Try Job in Build menu!` : '');

    this._drawLegalVehiclesStrip(ctx, vm, {
      x: innerX,
      y: statusY,
      w: innerW,
      h: statusH,
      warnMsg,
    });

    // --- BOTTOM ACTION BUTTONS ---
    const btnW = 250;
    const btnY = fy + fh - 58;
    this._drawButton(ctx, {
      id: 'tourn-start-btn',
      x: Math.round(UI_W * 0.5 - btnW * 0.5),
      y: btnY,
      w: btnW,
      h: DIM.BTN_H,
      label: entryFee > 0 ? `START ($${entryFee.toLocaleString()})` : 'START',
      variant: 'secondary',
      font: FONT.HEAD,
      disabled: !hasLegalTourn || !canAfford,
      focusId,
      onClick: vm.actions.startTournament,
    });
  }

  // -------------------------------------------------------------------------
  // 4B. CONTEST SETUP (SINGLE RANDOM-MAP RACE, WINNER TAKES ALL)
  // -------------------------------------------------------------------------
  _renderContest(ctx, vm, focusId) {
    const fw = 1244;
    const fh = 696;
    const fx = Math.round((UI_W - fw) * 0.5);
    const fy = Math.round((UI_H - fh) * 0.5);
    this._drawFrame(ctx, fx, fy, fw, fh);

    const activeCup = getCupById(vm.selectedContestCupId);
    const activeClass = getCupClassById(vm.selectedContestClassId);
    const cupMaps = vm.contestCupMaps || MAPS;
    const entryFee = getContestEntryFee(activeCup, activeClass.id);
    const prize = getContestPrize(activeCup, activeClass.id);
    const canAfford = vm.money >= entryFee;

    const innerX = fx + 18;
    const innerW = fw - 36;

    // --- HEADER BAR ---
    const topY = fy + 10;
    this._drawButton(ctx, {
      id: 'contest-back-btn',
      x: innerX,
      y: topY,
      w: 110,
      h: 40,
      label: 'BACK',
      variant: 'danger',
      font: FONT.BODY,
      focusId,
      onClick: vm.actions.openMainMenu,
    });
    this._drawPill(ctx, innerX + 122, topY, 210, 40, 'CONTEST', {
      bg: '#1c1808',
      border: COL.gold,
      color: COL.gold,
      font: FONT.HEAD,
    });

    this._drawPill(
      ctx,
      innerX + 344,
      topY,
      innerW - 344 - 180,
      40,
      `RANDOM ${activeCup.shortName} TRACK  •  1ST PLACE WINS $${prize.toLocaleString()}  •  2ND-6TH: $0`,
      {
        bg: '#0c1633',
        border: '#4667a8',
        color: COL.cyan,
        font: FONT.SMALL,
      }
    );

    this._drawPill(ctx, fx + fw - 18 - 168, topY, 168, 40, `$${vm.money.toLocaleString()}`, {
      bg: '#0c2616',
      border: '#38d86b',
      color: COL.green,
      font: FONT.BODY,
    });

    // --- EXPANDED CUP CARDS ---
    const cupY = fy + 60;
    const cupH = 114;
    const gap = 12;
    const cardW = Math.floor((innerW - gap * 2) / 3);

    this._drawTournamentCupCards(ctx, vm, {
      innerX,
      innerW,
      cupY,
      cupH,
      gap,
      cardW,
      activeCup,
      focusId,
      idPrefix: 'contest-cup',
      onSelect: (cupId) => vm.actions.selectContestCup(cupId),
    });

    // --- EXPANDED CLASS BUTTONS (ENTRY FEE + 1ST PLACE WINNER-TAKES-ALL PRIZE) ---
    const clsY = cupY + cupH + gap;
    const clsH = 84;

    CUP_CLASS_LIST.forEach((cls, idx) => {
      const bx = innerX + idx * (cardW + gap);
      const bw = idx === CUP_CLASS_LIST.length - 1 ? (innerX + innerW - bx) : cardW;
      const id = `contest-class-${idx}`;
      const active = cls.id === activeClass.id;
      const focused = this._isFocused(id, focusId);
      const hovered = this._isHovered(id);
      const lit = focused || hovered;

      const clsFee = getContestEntryFee(activeCup, cls.id);
      const clsPrize = getContestPrize(activeCup, cls.id);

      ctx.fillStyle = COL.black;
      ctx.fillRect(bx + 3, clsY + 3, bw, clsH);

      const bg = lit
        ? '#c92a2a'
        : active
          ? (cls.id === 'LOW' ? '#4a2415' : (cls.id === 'HIGH' ? '#4a3d0a' : '#153463'))
          : '#0a132c';
      const border = (lit || active) ? (lit ? COL.gold : cls.color) : '#4667a8';

      ctx.fillStyle = bg;
      ctx.fillRect(bx, clsY, bw, clsH);
      ctx.strokeStyle = border;
      ctx.lineWidth = (focused || active) ? 3 : 2;
      ctx.strokeRect(bx + 1, clsY + 1, bw - 2, clsH - 2);

      const midX = bx + bw * 0.5;
      ctx.font = FONT.HEAD;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillStyle = COL.black;
      ctx.fillText(cls.fullLabel, midX + 2, clsY + 12);
      ctx.fillStyle = (active || lit) ? '#ffffff' : cls.color;
      ctx.fillText(cls.fullLabel, midX, clsY + 10);

      ctx.font = FONT.SMALL;
      ctx.fillStyle = (active || lit) ? '#fff0a8' : '#dce8ff';
      ctx.fillText(
        this._fitText(ctx, `ENTRY: $${clsFee.toLocaleString()}  •  ${cls.botDesc.toUpperCase()}`, bw - 18),
        midX,
        clsY + 40
      );

      ctx.font = FONT.SMALL;
      ctx.fillStyle = COL.green;
      ctx.fillText(
        this._fitText(ctx, `1ST PLACE PRIZE: $${clsPrize.toLocaleString()}  (WINNER TAKES ALL)`, bw - 18),
        midX,
        clsY + 60
      );

      this._registerHit({
        id,
        x: bx,
        y: clsY,
        w: bw,
        h: clsH,
        onClick: () => vm.actions.selectContestClass(cls.id),
      });
    });

    // --- 3x2 RANDOM TRACK POOL GRID WITH MAP THUMBNAILS ---
    const gridY = clsY + clsH + gap;
    const cardH = 126;

    cupMaps.forEach((m, idx) => {
      const col = idx % 3;
      const row = Math.floor(idx / 3);
      const cx = innerX + col * (cardW + gap);
      const cw = col === 2 ? (innerX + innerW - cx) : cardW;
      const cy = gridY + row * (cardH + gap);
      this._drawSubPanel(ctx, cx, cy, cw, cardH, '#0c1633', activeCup.color);

      const thumbSize = 104;
      const thumbX = cx + 11;
      const thumbY = cy + 11;
      ctx.fillStyle = '#060d20';
      ctx.fillRect(thumbX, thumbY, thumbSize, thumbSize);
      const thumbCanvas = this._getMapThumbnail(m);
      if (thumbCanvas) {
        ctx.drawImage(thumbCanvas, thumbX, thumbY, thumbSize, thumbSize);
      } else {
        ctx.font = FONT.TINY;
        ctx.fillStyle = COL.textDim;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('MAP', thumbX + thumbSize * 0.5, thumbY + thumbSize * 0.5);
      }
      ctx.strokeStyle = activeCup.color;
      ctx.lineWidth = 2;
      ctx.strokeRect(thumbX + 0.5, thumbY + 0.5, thumbSize - 1, thumbSize - 1);

      const tx = thumbX + thumbSize + 12;
      const tw = cw - (tx - cx) - 12;

      ctx.font = FONT.SMALL;
      ctx.fillStyle = COL.cyan;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(`WEEKDAY MAP • ${getTournamentLaps(activeCup, m)} LAPS`, tx, cy + 14);

      ctx.font = FONT.BODY;
      ctx.fillStyle = '#ffffff';
      this._drawWrappedText(ctx, m.name, tx, cy + 40, tw, 24, 2);

      ctx.font = FONT.SMALL;
      ctx.fillStyle = COL.gold;
      ctx.fillText(this._fitText(ctx, m.badge, tw), tx, cy + 94);
    });

    // --- LEGAL VEHICLES PREVIEW STRIP ---
    const hasLegal = (vm.legalRaceBuildCount || (vm.legalRaceBuilds ? vm.legalRaceBuilds.length : 0)) > 0;
    const statusY = gridY + 2 * cardH + gap + gap;
    const statusH = 66;
    const warnMsg = !hasLegal
      ? 'No race-ready vehicles in your Garage. Repair broken parts or install missing required parts in Garage!'
      : (!canAfford ? `Insufficient cash for $${entryFee.toLocaleString()} entry fee (you have $${vm.money.toLocaleString()}). Try Job in Build menu!` : '');

    this._drawLegalVehiclesStrip(ctx, vm, {
      x: innerX,
      y: statusY,
      w: innerW,
      h: statusH,
      warnMsg,
    });

    // --- BOTTOM ACTION BUTTONS ---
    const btnW = 250;
    const btnY = fy + fh - 58;
    this._drawButton(ctx, {
      id: 'contest-start-btn',
      x: Math.round(UI_W * 0.5 - btnW * 0.5),
      y: btnY,
      w: btnW,
      h: DIM.BTN_H,
      label: entryFee > 0 ? `START ($${entryFee.toLocaleString()})` : 'START',
      variant: 'secondary',
      font: FONT.HEAD,
      disabled: !hasLegal || !canAfford,
      focusId,
      onClick: vm.actions.startContest,
    });
  }

  _renderGarageHub(ctx, vm, focusId) {
    if (vm.hubRoom === 'laptop') this._renderLaptop(ctx, vm, focusId);
    else this._renderOfficeHub(ctx, vm, focusId);
  }

  /**
   * Office laptop: title bar over the CedarNet Browser picture. The three site banners are the
   * menu items; the taskbar clock shows the career time.
   */
  _renderLaptop(ctx, vm, focusId) {
    const BAR_H = 56;
    const scale = (UI_H - BAR_H) / LAPTOP_IMG.h;
    const dw = Math.round(LAPTOP_IMG.w * scale);
    const ox = Math.round((UI_W - dw) * 0.5);
    const oy = BAR_H;

    ctx.fillStyle = COL.black;
    ctx.fillRect(0, 0, UI_W, UI_H);
    const img = this._laptopImg;
    const ready = img && img.complete && img.naturalWidth > 0;
    if (ready) {
      ctx.save();
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(img, ox, oy, dw, UI_H - BAR_H);
      drawLaptopClock(ctx, vm.careerTime || '', ox, oy, scale);
      ctx.restore();
    }

    const items = (vm.hubActions || []).map((btn, i) => ({ id: `hub-btn-${i}`, label: btn.label, rect: LAPTOP_BANNERS[i], onClick: btn.onClick }));
    for (const { id, label, rect: [x0, y0, x1, y1], onClick } of items) {
      const x = Math.round(ox + x0 * scale);
      const y = Math.round(oy + y0 * scale);
      const w = Math.round(ox + x1 * scale) - x;
      const h = Math.round(oy + y1 * scale) - y;
      if (!ready) {
        this._drawSubPanel(ctx, x, y, w, h, '#0c1633', '#2d4c94');
        ctx.font = FONT.BODY;
        ctx.fillStyle = COL.text;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, x + w * 0.5, y + h * 0.5);
      }
      if (this._isFocused(id, focusId) || this._isHovered(id)) {
        ctx.lineWidth = 4;
        ctx.strokeStyle = COL.black;
        ctx.strokeRect(x + 3, y + 3, w - 2, h - 2);
        ctx.strokeStyle = '#ff2020';
        ctx.strokeRect(x + 1, y + 1, w - 2, h - 2);
      }
      this._registerHit({ id, x, y, w, h, onClick });
    }

    ctx.fillStyle = COL.frameBorder;
    ctx.fillRect(0, 0, UI_W, BAR_H);
    ctx.fillStyle = COL.frameBg;
    ctx.fillRect(0, 0, UI_W, BAR_H - 3);
    const topY = Math.round((BAR_H - 3 - DIM.TAB_H) * 0.5);
    this._drawButton(ctx, {
      id: 'hub-back',
      x: 16,
      y: topY,
      w: 100,
      h: DIM.TAB_H,
      label: 'BACK',
      variant: 'danger',
      font: FONT.SMALL,
      focusId,
      onClick: vm.actions.hubBack,
    });
    this._drawPill(ctx, 128, topY, 220, DIM.TAB_H, 'LAPTOP', {
      bg: '#1c1808', border: COL.gold, color: COL.gold, font: FONT.BODY,
    });
    if (vm.careerClock) {
      this._drawPill(ctx, UI_W - 136 - 280, topY, 270, DIM.TAB_H, vm.careerClock, {
        bg: '#0c1633', border: '#2d4c94', color: COL.cyan, font: FONT.SMALL,
      });
    }
    this._drawButton(ctx, {
      id: 'hub-settings',
      x: UI_W - 120,
      y: topY,
      w: 104,
      h: DIM.TAB_H,
      label: 'SETTINGS',
      variant: 'secondary',
      font: FONT.SMALL,
      focusId,
      onClick: vm.actions.openSettings,
    });
  }

  /** Photo page for a month (assets/ui/calendar/<month>-year-<n>.png), loaded on first use. */
  _getCalendarPhoto(month, yearOffset) {
    const name = CALENDAR_PHOTO_MONTHS[month - 1];
    const key = `${name}-year-${yearOffset + 1}`;
    let img = this._calendarPhotos[key];
    if (!img) {
      img = new Image();
      img.src = `assets/ui/calendar/${key}.png`;
      this._calendarPhotos[key] = img;
    }
    return img;
  }

  /**
   * Office Calendar: the month's page drawn 960 wide (centered). Scrolls between the photo
   * (scrollT 0) and the SMTWTFS grid (scrollT 1, image bottom on the screen bottom); changing
   * month slides the old page out sideways. Swipes and the wheel work anywhere on the page.
   */
  _renderCalendar(ctx, vm, focusId) {
    const cal = vm.calendarView;
    const dw = 960;
    const dh = 1440;
    const ox = Math.round((UI_W - dw) * 0.5);
    const t = cal ? cal.scrollT : 1;
    const ease = t < 0.5 ? 2 * t * t : 1 - ((-2 * t + 2) ** 2) / 2;
    const oy = Math.round(-(dh - UI_H) * ease);

    ctx.fillStyle = COL.black;
    ctx.fillRect(0, 0, UI_W, UI_H);

    if (cal) {
      const { page, slide } = cal;
      if (slide) {
        const p = 1 - (1 - slide.t) ** 2;
        const shift = Math.round(UI_W * p) * slide.dir;
        this._drawCalendarPage(ctx, slide.page, ox - shift, oy, dw, dh);
        this._drawCalendarPage(ctx, page, ox - shift + UI_W * slide.dir, oy, dw, dh);
      } else {
        this._drawCalendarPage(ctx, page, ox, oy, dw, dh);
      }
      // Fetch the neighboring photos so they are ready to slide in.
      if (cal.canPrev) this._getCalendarPhoto(page.month === 1 ? 12 : page.month - 1, page.yearOffset - (page.month === 1 ? 1 : 0));
      if (cal.canNext) this._getCalendarPhoto(page.month === 12 ? 1 : page.month + 1, page.yearOffset + (page.month === 12 ? 1 : 0));
    }

    // Whole page takes swipes; a plain tap goes to the dates (buttons registered later win).
    this._registerHit({
      id: 'calendar-page',
      x: 0,
      y: 0,
      w: UI_W,
      h: UI_H,
      cursor: 'default',
      hoverSound: false,
      onSwipe: vm.actions.calendarSwipe,
      onTap: vm.actions.calendarShowDates,
    });

    // Gutter controls: BACK, previous / next month.
    this._drawButton(ctx, {
      id: 'calendar-back',
      x: 20,
      y: 20,
      w: 120,
      h: DIM.TAB_H,
      label: 'BACK',
      variant: 'danger',
      font: FONT.SMALL,
      focusId,
      onClick: vm.actions.closeCalendar,
    });
    const arrowW = 110;
    const arrowH = 110;
    const arrowY = Math.round(UI_H * 0.5 - arrowH * 0.5);
    this._drawButton(ctx, {
      id: 'calendar-prev',
      x: Math.round((ox - arrowW) * 0.5),
      y: arrowY,
      w: arrowW,
      h: arrowH,
      label: '◀',
      font: FONT.TITLE,
      disabled: !cal || !cal.canPrev,
      focusId,
      onClick: vm.actions.calendarPrev,
    });
    this._drawButton(ctx, {
      id: 'calendar-next',
      x: Math.round(ox + dw + (UI_W - ox - dw - arrowW) * 0.5),
      y: arrowY,
      w: arrowW,
      h: arrowH,
      label: '▶',
      font: FONT.TITLE,
      disabled: !cal || !cal.canNext,
      focusId,
      onClick: vm.actions.calendarNext,
    });
  }

  /** One month's page at (ox, oy): photo, month label and filled-in date grid. */
  _drawCalendarPage(ctx, cal, ox, oy, dw, dh) {
    const IMG_W = 1024;
    const IMG_H = 1536;
    const scale = dw / IMG_W;
    const photo = this._getCalendarPhoto(cal.month, cal.yearOffset);
    ctx.save();
    ctx.imageSmoothingEnabled = true;
    if (photo.complete && photo.naturalWidth > 0) {
      ctx.drawImage(photo, ox, oy, dw, dh);
    } else {
      // Photo still loading: blank navy top half over the shared printed grid.
      ctx.fillStyle = '#1a1c45';
      ctx.fillRect(ox, oy, dw, dh);
      const grid = this._calendarImg;
      const gy = 800;
      if (grid.complete && grid.naturalWidth > 0) {
        ctx.drawImage(grid, 0, gy, IMG_W, IMG_H - gy, ox, oy + gy * scale, dw, (IMG_H - gy) * scale);
      }
    }
    ctx.restore();

    // Printed grid, image pixels (sampled from the PNG's grid lines): cell interiors.
    const COLS = [[44, 181], [187, 315], [321, 446], [451, 577], [583, 708], [714, 842], [847, 980]];
    const ROWS = [[939, 1042], [1047, 1145], [1150, 1245], [1250, 1348], [1354, 1460]];
    const sx = (x) => ox + x * scale;
    const sy = (y) => oy + y * scale;
    const cellRect = (row, col) => {
      const x = Math.round(sx(COLS[col][0]));
      const y = Math.round(sy(ROWS[row][0]));
      return { x, y, w: Math.round(sx(COLS[col][1])) - x, h: Math.round(sy(ROWS[row][1])) - y };
    };

    // Month label on the navy band above the grid; rides the screen bottom while on the photo.
    const bandY = Math.min(Math.round(sy(826)), UI_H - 19);
    if (bandY > -30 && bandY < UI_H + 30) {
      ctx.save();
      ctx.font = FONT.HEAD;
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'center';
      const label = `${cal.monthLabel}  ·  ${cal.yearLabel}`;
      const lw = Math.ceil(ctx.measureText(label).width) + 36;
      const cx = ox + dw * 0.5;
      const lx = Math.round(cx - lw * 0.5);
      ctx.fillStyle = '#1a1c45';
      ctx.fillRect(lx, bandY - 17, lw, 34);
      ctx.strokeStyle = COL.gold;
      ctx.lineWidth = 2;
      ctx.strokeRect(lx + 1, bandY - 16, lw - 2, 32);
      ctx.fillStyle = COL.black;
      ctx.fillText(label, cx + 2, bandY + 3);
      ctx.fillStyle = COL.gold;
      ctx.fillText(label, cx, bandY + 1);
      ctx.restore();
    }

    // Lay days onto the 5-row grid; a 6th week shares row 5 (e.g. 23/30).
    const grid = Array.from({ length: 5 }, () => Array.from({ length: 7 }, () => []));
    for (const cell of cal.cells) {
      const slot = cal.firstWeekday + cell.day - 1;
      const row = Math.min(4, Math.floor(slot / 7));
      grid[row][slot % 7].push(cell);
    }
    for (let row = 0; row < 5; row++) {
      for (let col = 0; col < 7; col++) {
        const list = grid[row][col];
        if (!list.length) continue;
        const r = cellRect(row, col);
        if (r.y + r.h < 0 || r.y > UI_H) continue;
        if (list.length === 1) {
          this._drawCalendarDay(ctx, list[0], r, false);
        } else {
          const half = Math.floor(r.h / 2);
          this._drawCalendarDay(ctx, list[0], { x: r.x, y: r.y, w: r.w, h: half - 1 }, true);
          this._drawCalendarDay(ctx, list[1], { x: r.x, y: r.y + half + 1, w: r.w, h: r.h - half - 1 }, true);
          ctx.strokeStyle = '#1b1f4a';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(r.x + 2, r.y + half);
          ctx.lineTo(r.x + r.w - 2, r.y + half);
          ctx.stroke();
        }
      }
    }
  }

  _gazettePageSize() {
    const dh = UI_H;
    const dw = Math.round(dh * (GAZETTE_IMG_W / GAZETTE_IMG_H));
    return { dw, dh, ox: Math.round((UI_W - dw) * 0.5), oy: 0 };
  }

  _gazetteFonts() {
    return { date: FONT.SMALL, headline: FONT.HEAD, body: FONT.SMALL, lineH: 20, headlineLineH: 30, ink: '#2a2418' };
  }

  _gazetteImages() {
    return { front: this._gazetteFrontImg, back: this._gazetteBackImg };
  }

  _renderGazette(ctx, vm, focusId) {
    const gz = vm.gazetteView;
    const { dw, dh, ox, oy } = this._gazettePageSize();
    ctx.fillStyle = COL.black;
    ctx.fillRect(0, 0, UI_W, UI_H);
    if (gz) {
      this._ensureGazetteFlow(ctx, gz, dw);
      if (gz.slide) {
        const p = 1 - (1 - gz.slide.t) ** 2;
        const shift = Math.round(UI_W * p) * gz.slide.dir;
        this._drawGazettePage(ctx, gz, gz.slide.page, ox - shift, oy, dw, dh);
        this._drawGazettePage(ctx, gz, gz.page, ox - shift + UI_W * gz.slide.dir, oy, dw, dh);
      } else {
        this._drawGazettePage(ctx, gz, gz.page, ox, oy, dw, dh);
      }
    }
    this._registerHit({
      id: 'gazette-page',
      x: 0,
      y: 0,
      w: UI_W,
      h: UI_H,
      cursor: 'default',
      hoverSound: false,
      onSwipe: vm.actions.gazetteSwipe,
    });
    this._drawButton(ctx, {
      id: 'gazette-back',
      x: 20,
      y: 20,
      w: 120,
      h: DIM.BTN_H,
      label: 'BACK',
      variant: 'danger',
      font: FONT.SMALL,
      focusId,
      onClick: vm.actions.closeGazette,
    });
    const arrowW = 110;
    const arrowH = 110;
    const arrowY = Math.round(UI_H * 0.5 - arrowH * 0.5);
    this._drawButton(ctx, {
      id: 'gazette-prev',
      x: Math.round((ox - arrowW) * 0.5),
      y: arrowY,
      w: arrowW,
      h: arrowH,
      label: '◀',
      font: FONT.TITLE,
      disabled: !gz || !gz.canPrev,
      focusId,
      onClick: vm.actions.gazettePrev,
    });
    this._drawButton(ctx, {
      id: 'gazette-next',
      x: Math.round(ox + dw + (UI_W - ox - dw - arrowW) * 0.5),
      y: arrowY,
      w: arrowW,
      h: arrowH,
      label: '▶',
      font: FONT.TITLE,
      disabled: !gz || !gz.canNext,
      focusId,
      onClick: vm.actions.gazetteNext,
    });
  }

  _gazetteFrontColumns() {
    return GAZETTE_FRONT.columns;
  }

  _gazetteBackColumns() {
    return GAZETTE_BACK.columns;
  }

  _ensureGazetteFlow(ctx, gz, dw) {
    if (!gz || !gz.paper) return;
    const fonts = this._gazetteFonts();
    const scale = dw / GAZETTE_IMG_W;
    const key = `${fonts.body}:${dw}:${gz.paper.body}`;
    if (gz.flow && gz.flow.key === key) return;
    ctx.font = fonts.body;
    const measure = (s) => ctx.measureText(s).width;
    const mapCols = (cols) => cols.map((c) => ({ x: c.x, y: c.y, w: c.w * scale, h: c.h * scale }));
    gz.flow = {
      key,
      ...paginateGazetteBody(gz.paper.body, {
        lineH: fonts.lineH,
        measure,
        frontCols: mapCols(this._gazetteFrontColumns()),
        backCols: mapCols(this._gazetteBackColumns()),
      }),
    };
    gz.pageCount = gz.flow.pages.length;
    gz.canPrev = gz.page > 0;
    gz.canNext = gz.page < gz.pageCount - 1;
  }

  _drawGazettePage(ctx, gz, pageIdx, ox, oy, dw, dh) {
    const scale = dw / GAZETTE_IMG_W;
    const imgs = this._gazetteImages();
    const img = pageIdx > 0 ? imgs.back : imgs.front;
    ctx.save();
    ctx.imageSmoothingEnabled = true;
    if (img && img.complete && img.naturalWidth > 0) ctx.drawImage(img, ox, oy, dw, dh);
    else {
      ctx.fillStyle = '#e8dcc4';
      ctx.fillRect(ox, oy, dw, dh);
    }
    const fonts = this._gazetteFonts();
    const sx = (x) => ox + x * scale;
    const sy = (y) => oy + y * scale;
    const sw = (w) => w * scale;
    ctx.fillStyle = fonts.ink;
    ctx.textBaseline = 'top';
    if (pageIdx === 0 && gz.paper) {
      ctx.font = fonts.date;
      ctx.textAlign = 'center';
      ctx.fillText(String(gz.paper.dateLabel || ''), sx(GAZETTE_FRONT.date.x + GAZETTE_FRONT.date.w / 2), sy(GAZETTE_FRONT.date.y + 6));
      ctx.font = fonts.headline;
      const hx = sx(GAZETTE_FRONT.headline.x);
      const hw = sw(GAZETTE_FRONT.headline.w);
      const words = String(gz.paper.headline || '').split(/\s+/);
      let line = '';
      let ly = sy(GAZETTE_FRONT.headline.y + 8);
      const lineH = fonts.headlineLineH || 30;
      ctx.textAlign = 'center';
      for (const word of words) {
        const test = line ? `${line} ${word}` : word;
        if (line && ctx.measureText(test).width > hw) {
          ctx.fillText(line, hx + hw / 2, ly);
          line = word;
          ly += lineH;
        } else line = test;
      }
      if (line) ctx.fillText(line, hx + hw / 2, ly);
    }
    ctx.font = fonts.body;
    ctx.textAlign = 'left';
    const flow = gz.flow;
    const page = flow && flow.pages ? flow.pages[pageIdx] : null;
    if (page) {
      const lineH = fonts.lineH;
      page.cols.forEach((col) => {
        let y = sy(col.y);
        for (const text of col.lines) {
          ctx.fillText(text, sx(col.x), y);
          y += lineH;
        }
      });
    }
    ctx.restore();
  }

  /** Moon disk for calendar phase 0–7 (full → waning → new → waxing), centered at (cx, cy). */
  _drawCalendarMoonIcon(ctx, phase, cx, cy, s) {
    const idx = ((Math.round(Number(phase) || 0) % 8) + 8) % 8;
    const rad = s * 0.32;
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, rad, 0, Math.PI * 2);
    ctx.fillStyle = idx === 4 ? '#2a3148' : '#d9dee8';
    ctx.fill();
    if (idx !== 0 && idx !== 4) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, rad - 0.4, 0, Math.PI * 2);
      ctx.clip();
      ctx.fillStyle = '#2a3148';
      const waxing = idx >= 5;
      if (idx === 2 || idx === 6) {
        // Quarters: darken the unlit half. Waxing lights the right limb.
        if (waxing) ctx.fillRect(cx - rad, cy - rad, rad, rad * 2);
        else ctx.fillRect(cx, cy - rad, rad, rad * 2);
      } else {
        const gibbous = idx === 1 || idx === 7;
        const dir = waxing ? -1 : 1;
        const shift = gibbous ? rad * 0.62 : -rad * 0.38;
        ctx.beginPath();
        ctx.ellipse(cx + dir * shift, cy, rad * (gibbous ? 0.72 : 0.92), rad, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
    ctx.beginPath();
    ctx.arc(cx, cy, rad, 0, Math.PI * 2);
    ctx.strokeStyle = '#3c4256';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.restore();
  }

  /** Small ink-style forecast icon centered at (cx, cy), about `s` px wide: sun, rain cloud, storm, snow, fog, or Hell. */
  _drawCalendarWeatherIcon(ctx, kind, cx, cy, s) {
    ctx.save();
    ctx.lineCap = 'round';
    if (kind === 'hell') {
      ctx.fillStyle = '#c41e1e';
      ctx.strokeStyle = '#6b1010';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(cx, cy + s * 0.42);
      ctx.quadraticCurveTo(cx - s * 0.42, cy + s * 0.08, cx - s * 0.16, cy - s * 0.22);
      ctx.quadraticCurveTo(cx - s * 0.02, cy + s * 0.02, cx, cy - s * 0.46);
      ctx.quadraticCurveTo(cx + s * 0.08, cy - s * 0.02, cx + s * 0.22, cy - s * 0.18);
      ctx.quadraticCurveTo(cx + s * 0.44, cy + s * 0.1, cx, cy + s * 0.42);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#ffe14a';
      ctx.beginPath();
      ctx.moveTo(cx, cy + s * 0.28);
      ctx.quadraticCurveTo(cx - s * 0.14, cy + s * 0.06, cx - s * 0.04, cy - s * 0.08);
      ctx.quadraticCurveTo(cx + s * 0.02, cy + s * 0.06, cx + s * 0.12, cy - s * 0.02);
      ctx.quadraticCurveTo(cx + s * 0.16, cy + s * 0.12, cx, cy + s * 0.28);
      ctx.closePath();
      ctx.fill();
    } else if (kind === 'storm') {
      const cy0 = cy - s * 0.16;
      ctx.fillStyle = '#4d5568';
      ctx.strokeStyle = '#2a3144';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(cx - s * 0.22, cy0 + s * 0.04, s * 0.2, Math.PI * 0.5, Math.PI * 1.5);
      ctx.arc(cx - s * 0.02, cy0 - s * 0.14, s * 0.26, Math.PI * 1.05, Math.PI * 1.95);
      ctx.arc(cx + s * 0.26, cy0 + s * 0.04, s * 0.19, Math.PI * 1.5, Math.PI * 0.5);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#ffe14a';
      ctx.strokeStyle = '#c9a000';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(cx + s * 0.02, cy0 + s * 0.22);
      ctx.lineTo(cx - s * 0.16, cy0 + s * 0.52);
      ctx.lineTo(cx - s * 0.02, cy0 + s * 0.52);
      ctx.lineTo(cx - s * 0.12, cy0 + s * 0.86);
      ctx.lineTo(cx + s * 0.2, cy0 + s * 0.42);
      ctx.lineTo(cx + s * 0.04, cy0 + s * 0.42);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    } else if (kind === 'snowstorm') {
      const cy0 = cy - s * 0.16;
      ctx.fillStyle = '#d5deea';
      ctx.strokeStyle = '#6d7c90';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(cx - s * 0.22, cy0 + s * 0.04, s * 0.2, Math.PI * 0.5, Math.PI * 1.5);
      ctx.arc(cx - s * 0.02, cy0 - s * 0.14, s * 0.26, Math.PI * 1.05, Math.PI * 1.95);
      ctx.arc(cx + s * 0.26, cy0 + s * 0.04, s * 0.19, Math.PI * 1.5, Math.PI * 0.5);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.strokeStyle = '#e8f4ff';
      ctx.lineWidth = Math.max(1.2, s * 0.07);
      for (const dx of [-0.22, 0.02, 0.24]) {
        const x = cx + dx * s;
        const y = cy0 + s * 0.36;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x, y + s * 0.16);
        ctx.moveTo(x - s * 0.07, y + s * 0.08);
        ctx.lineTo(x + s * 0.07, y + s * 0.08);
        ctx.stroke();
      }
    } else if (kind === 'fog') {
      // Pale cloud sitting on three staggered bars of mist.
      const cy0 = cy - s * 0.12;
      ctx.fillStyle = '#c3ccd4';
      ctx.strokeStyle = '#5c6874';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(cx - s * 0.22, cy0 + s * 0.02, s * 0.18, Math.PI * 0.5, Math.PI * 1.5);
      ctx.arc(cx - s * 0.02, cy0 - s * 0.12, s * 0.25, Math.PI * 1.05, Math.PI * 1.95);
      ctx.arc(cx + s * 0.25, cy0 + s * 0.02, s * 0.18, Math.PI * 1.5, Math.PI * 0.5);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.strokeStyle = '#7d8a97';
      ctx.lineWidth = Math.max(1.5, s * 0.09);
      for (const [dx, dy, half] of [[-0.06, 0.32, 0.34], [0.08, 0.46, 0.32], [-0.08, 0.6, 0.24]]) {
        ctx.beginPath();
        ctx.moveTo(cx + (dx - half) * s, cy0 + dy * s);
        ctx.lineTo(cx + (dx + half) * s, cy0 + dy * s);
        ctx.stroke();
      }
    } else if (kind === 'snow') {
      ctx.strokeStyle = '#d7ecff';
      ctx.lineWidth = Math.max(1.4, s * 0.08);
      const arm = s * 0.34;
      for (let i = 0; i < 3; i++) {
        const a = (i / 3) * Math.PI;
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(a) * arm, cy + Math.sin(a) * arm);
        ctx.lineTo(cx - Math.cos(a) * arm, cy - Math.sin(a) * arm);
        ctx.stroke();
      }
    } else if (kind === 'rain') {
      // Gray cloud with three blue drops below.
      const cy0 = cy - s * 0.12;
      ctx.fillStyle = '#7d8496';
      ctx.strokeStyle = '#3c4256';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(cx - s * 0.22, cy0 + s * 0.04, s * 0.2, Math.PI * 0.5, Math.PI * 1.5);
      ctx.arc(cx - s * 0.02, cy0 - s * 0.12, s * 0.25, Math.PI * 1.05, Math.PI * 1.95);
      ctx.arc(cx + s * 0.25, cy0 + s * 0.04, s * 0.18, Math.PI * 1.5, Math.PI * 0.5);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.strokeStyle = '#2a6fdb';
      ctx.lineWidth = Math.max(1.5, s * 0.09);
      for (const dx of [-0.24, 0, 0.24]) {
        const x = cx + dx * s;
        const y = cy0 + s * 0.34;
        ctx.beginPath();
        ctx.moveTo(x + s * 0.05, y);
        ctx.lineTo(x - s * 0.03, y + s * 0.2);
        ctx.stroke();
      }
    } else {
      // Yellow sun with eight rays.
      const rad = s * 0.24;
      ctx.strokeStyle = '#e08a00';
      ctx.lineWidth = Math.max(1.5, s * 0.08);
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2;
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(a) * rad * 1.4, cy + Math.sin(a) * rad * 1.4);
        ctx.lineTo(cx + Math.cos(a) * rad * 2, cy + Math.sin(a) * rad * 2);
        ctx.stroke();
      }
      ctx.fillStyle = '#ffc61a';
      ctx.beginPath();
      ctx.arc(cx, cy, rad, 0, Math.PI * 2);
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
    ctx.restore();
  }

  /** Small evergreen (Rainforest.com delivery due) centered at (cx, cy), about `s` px tall. */
  _drawCalendarTreeIcon(ctx, cx, cy, s) {
    ctx.save();
    ctx.fillStyle = '#7a4a22';
    ctx.fillRect(cx - s * 0.08, cy + s * 0.28, s * 0.16, s * 0.22);
    ctx.fillStyle = '#1f9d4d';
    ctx.strokeStyle = '#0d4f27';
    ctx.lineWidth = 1.5;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(cx, cy - s * 0.5);
    ctx.lineTo(cx + s * 0.27, cy - s * 0.1);
    ctx.lineTo(cx + s * 0.14, cy - s * 0.1);
    ctx.lineTo(cx + s * 0.4, cy + s * 0.3);
    ctx.lineTo(cx - s * 0.4, cy + s * 0.3);
    ctx.lineTo(cx - s * 0.14, cy - s * 0.1);
    ctx.lineTo(cx - s * 0.27, cy - s * 0.1);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  /** Blue first-place rosette with two tails (contest win) centered at (cx, cy), `s` px tall. */
  _drawCalendarRibbon(ctx, cx, cy, s) {
    const ry = cy - s * 0.16;
    const rad = s * 0.32;
    ctx.save();
    ctx.lineJoin = 'round';
    ctx.strokeStyle = '#0c2560';
    ctx.lineWidth = 1.5;
    ctx.fillStyle = '#1d4fb8';
    for (const dir of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(cx, ry + rad * 0.4);
      ctx.lineTo(cx + dir * s * 0.12, cy + s * 0.5);
      ctx.lineTo(cx + dir * s * 0.2, cy + s * 0.39);
      ctx.lineTo(cx + dir * s * 0.33, cy + s * 0.42);
      ctx.lineTo(cx + dir * s * 0.2, ry + rad * 0.5);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
    // Pleated edge
    ctx.fillStyle = '#2f6fe4';
    ctx.beginPath();
    for (let i = 0; i < 24; i++) {
      const a = (i / 24) * Math.PI * 2;
      const r = i % 2 ? rad * 0.86 : rad * 1.06;
      ctx.lineTo(cx + Math.cos(a) * r, ry + Math.sin(a) * r);
    }
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#f7f9ff';
    ctx.beginPath();
    ctx.arc(cx, ry, rad * 0.58, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.font = `900 ${Math.round(rad * 0.95)}px "Courier New", Consolas, monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#1d4fb8';
    ctx.fillText('1', cx, ry + 1);
    ctx.restore();
  }

  /** One calendar day: number, today/past marks, contest maps per cup or TOURNAMENT stamp. */
  _drawCalendarDay(ctx, cell, r, compact) {
    const INK = '#1b1f4a';
    const fitFont = (text, maxW, maxPx, minPx) => {
      for (let px = maxPx; px > minPx; px--) {
        ctx.font = `700 ${px}px "Courier New", Consolas, monospace`;
        if (ctx.measureText(text).width <= maxW) return px;
      }
      ctx.font = `700 ${minPx}px "Courier New", Consolas, monospace`;
      return minPx;
    };

    ctx.save();
    ctx.beginPath();
    ctx.rect(r.x, r.y, r.w, r.h);
    ctx.clip();

    // Day number
    const numPx = compact ? 14 : 19;
    ctx.font = `900 ${numPx}px "Courier New", Consolas, monospace`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = INK;
    ctx.fillText(String(cell.day), r.x + 4, r.y + 3);

    // Forecast icon (only days already rolled), then the moon phase, then a delivery tree.
    const moonPhase = Number.isFinite(cell.moonPhase) ? cell.moonPhase : 0;
    if (compact) {
      let iconX = r.x + 12;
      if (cell.weather) {
        this._drawCalendarWeatherIcon(ctx, cell.weather, iconX, r.y + 27, 16);
        iconX += 19;
      }
      this._drawCalendarMoonIcon(ctx, moonPhase, iconX, r.y + 27, 16);
      iconX += 19;
      if (cell.delivery) this._drawCalendarTreeIcon(ctx, iconX, r.y + 27, 16);
    } else {
      const numW = Math.ceil(ctx.measureText(String(cell.day)).width);
      let iconX = r.x + 4 + numW + 15;
      if (cell.weather) {
        this._drawCalendarWeatherIcon(ctx, cell.weather, iconX, r.y + 13, 20);
        iconX += 23;
      }
      this._drawCalendarMoonIcon(ctx, moonPhase, iconX, r.y + 13, 20);
      iconX += 23;
      if (cell.delivery) this._drawCalendarTreeIcon(ctx, iconX, r.y + 13, 20);
    }
    // Split cells keep their icons in a left column; widen it as more icons show.
    const iconCount = 1 + (cell.weather ? 1 : 0) + (cell.delivery ? 1 : 0);
    const iconCol = iconCount >= 3 ? 60 : iconCount === 2 ? 42 : 24;

    const tourney = cell.events.length === 1 && cell.events[0].kind === 'tournament';
    if (tourney) {
      // Red rubber-stamp TOURNAMENT
      const cx = r.x + r.w * 0.5 + (compact ? iconCol * 0.5 - 2 : 0);
      const cy = r.y + r.h * (compact ? 0.5 : 0.56);
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(-0.12);
      const px = fitFont('TOURNAMENT', r.w - (compact ? iconCol + 10 : 18), compact ? 12 : 16, 8);
      ctx.font = `900 ${px}px "Courier New", Consolas, monospace`;
      const tw = Math.ceil(ctx.measureText('TOURNAMENT').width) + 10;
      const th = px + 8;
      ctx.strokeStyle = '#c0282d';
      ctx.lineWidth = 2;
      ctx.strokeRect(-tw / 2, -th / 2, tw, th);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#c0282d';
      ctx.fillText('TOURNAMENT', 0, 1);
      if (!compact) {
        ctx.font = '700 10px "Courier New", Consolas, monospace';
        ctx.fillStyle = INK;
        ctx.fillText('ENTER BY NOON', 0, th / 2 + 10);
      }
      ctx.restore();
    } else {
      if (!compact) {
        ctx.font = '700 10px "Courier New", Consolas, monospace';
        ctx.textAlign = 'right';
        ctx.textBaseline = 'top';
        ctx.fillStyle = '#5a5f86';
        ctx.fillText('7PM', r.x + r.w - 4, r.y + 5);
      }
      const n = cell.events.length;
      const left = compact ? r.x + iconCol : r.x + 3;
      const top = compact ? r.y + 2 : r.y + 25;
      const lineH = Math.floor((r.y + r.h - 2 - top) / Math.max(1, n));
      const tabW = r.x + r.w - 3 - left;
      cell.events.forEach((ev, i) => {
        const y = top + i * lineH;
        const tabH = Math.max(8, lineH - 2);
        ctx.fillStyle = ev.color || COL.gold;
        ctx.fillRect(left, y, tabW, tabH);
        ctx.fillStyle = 'rgba(0,0,0,0.25)';
        ctx.fillRect(left, y + tabH - 2, tabW, 2);
        const maxPx = Math.min(compact ? 10 : 13, tabH - 2);
        fitFont(ev.text, tabW - 6, maxPx, 7);
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = '#101225';
        ctx.fillText(this._fitText(ctx, ev.text, tabW - 6), left + 3, y + tabH * 0.5 + 1);
      });
    }

    if (cell.isPast) {
      ctx.fillStyle = 'rgba(243, 230, 207, 0.55)';
      ctx.fillRect(r.x, r.y, r.w, r.h);
      ctx.strokeStyle = 'rgba(27, 31, 74, 0.45)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(r.x + 4, r.y + r.h - 4);
      ctx.lineTo(r.x + r.w - 4, r.y + 4);
      ctx.stroke();
    }

    // Wins stay bright on top of the past-day fade.
    const prizeH = Math.min(r.h - 6, 78);
    if (cell.wonContest) this._drawCalendarRibbon(ctx, r.x + r.w * 0.5, r.y + r.h * 0.5, prizeH);
    if (cell.wonTournament) {
      const cup = this._classTrophyImgs.gold;
      if (cup.complete && cup.naturalWidth > 0) {
        const cupW = prizeH * (cup.naturalWidth / cup.naturalHeight);
        ctx.imageSmoothingEnabled = true;
        ctx.drawImage(cup, r.x + (r.w - cupW) * 0.5, r.y + (r.h - prizeH) * 0.5, cupW, prizeH);
      }
    }
    ctx.restore();

    if (cell.isToday) {
      ctx.save();
      ctx.strokeStyle = '#e0242b';
      ctx.lineWidth = 4;
      ctx.strokeRect(r.x + 2, r.y + 2, r.w - 4, r.h - 4);
      ctx.restore();
    }
  }

  /**
   * Cedar Valley Garage main hub: title bar over the Office Hub picture. Each menu item is
   * a region of the art (image pixel rects from assets/Mechanic's Garage Office Hub outlines.png);
   * the focused/hovered one gets a red outline plus a caption pill.
   */
  _renderOfficeHub(ctx, vm, focusId) {
    const BAR_H = 56;
    const IMG_W = 1683;
    const IMG_H = 935;
    const scale = (UI_H - BAR_H) / IMG_H;
    const dw = Math.round(IMG_W * scale);
    const dh = UI_H - BAR_H;
    const ox = Math.round((UI_W - dw) * 0.5);
    const oy = BAR_H;

    // Gutters + picture
    ctx.fillStyle = COL.black;
    ctx.fillRect(0, 0, UI_W, UI_H);
    const img = this._officeHubImg;
    const imgReady = img && img.complete && img.naturalWidth > 0;
    if (imgReady) {
      ctx.save();
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(img, ox, oy, dw, dh);
      ctx.restore();
      this._drawOfficeHubClock(ctx, vm, ox, oy, scale);
    } else {
      ctx.fillStyle = COL.frameBg;
      ctx.fillRect(ox, oy, dw, dh);
    }

    // Hotspots in image pixels [x0, y0, x1, y1].
    const SPOT_RECTS = {
      trophy: [[118, 159, 344, 222], [111, 221, 371, 655]],
      calendar: [[401, 155, 652, 464]],
      laptop: [[713, 416, 948, 575]],
      ledger: [[949, 460, 1270, 578]],
      garage: [[1376, 159, 1610, 220], [1351, 222, 1612, 643]],
      leave: [[517, 750, 1307, 934]],
    };
    const toScreen = ([x0, y0, x1, y1]) => {
      const x = Math.round(ox + x0 * scale);
      const y = Math.round(oy + y0 * scale);
      return { x, y, w: Math.round(ox + x1 * scale) - x, h: Math.round(oy + y1 * scale) - y };
    };

    const spots = vm.hubActions || [];
    let litSpot = null;
    spots.forEach((spot) => {
      const rects = (SPOT_RECTS[spot.key] || []).map(toScreen);
      const id = `hub-spot-${spot.key}`;
      const lit = this._isFocused(id, focusId) || this._isHovered(id);
      if (!imgReady) {
        rects.forEach((r) => this._drawSubPanel(ctx, r.x, r.y, r.w, r.h, '#0c1633', '#2d4c94'));
        const r0 = rects[rects.length - 1];
        if (r0) {
          ctx.font = FONT.SMALL;
          ctx.fillStyle = COL.textDim;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(spot.label, r0.x + r0.w * 0.5, r0.y + r0.h * 0.5);
        }
      }
      rects.forEach((r) => this._registerHit({ id, x: r.x, y: r.y, w: r.w, h: r.h, onClick: spot.onClick }));
      if (lit && !litSpot) litSpot = { spot, rects };
    });

    if (litSpot) {
      const { spot, rects } = litSpot;
      const danger = spot.variant === 'danger';
      // Selection outline: black shadow, then a 4px red stroke.
      rects.forEach((r) => {
        ctx.strokeStyle = COL.black;
        ctx.lineWidth = 4;
        ctx.strokeRect(r.x + 3, r.y + 3, r.w, r.h);
        ctx.strokeStyle = '#ff2020';
        ctx.strokeRect(r.x + 1, r.y + 1, r.w, r.h);
      });
      // Caption pill: under the item, or above it when there's no room (the rug).
      const box = rects.reduce((a, r) => ({
        x0: Math.min(a.x0, r.x), y0: Math.min(a.y0, r.y),
        x1: Math.max(a.x1, r.x + r.w), y1: Math.max(a.y1, r.y + r.h),
      }), { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity });
      const pillH = 30;
      const pillW = this._measurePillWidth(ctx, spot.label, FONT.BODY, { minW: 120 });
      let py = box.y1 + 10;
      if (py + pillH > UI_H - 6) py = box.y0 - pillH - 10;
      const px = Math.max(6, Math.min(UI_W - pillW - 6, Math.round((box.x0 + box.x1) * 0.5 - pillW * 0.5)));
      this._drawPill(ctx, px, py, pillW, pillH, spot.label, {
        bg: danger ? '#781d22' : '#1c1808',
        border: danger ? '#ff8080' : COL.gold,
        color: danger ? '#ffffff' : COL.gold,
        font: FONT.BODY,
      });
    }

    // Title bar: TEACHER · CEDAR VALLEY GARAGE · date/clock · SETTINGS
    ctx.fillStyle = COL.frameBorder;
    ctx.fillRect(0, 0, UI_W, BAR_H);
    ctx.fillStyle = COL.frameBg;
    ctx.fillRect(0, 0, UI_W, BAR_H - 3);
    const topY = Math.round((BAR_H - 3 - DIM.TAB_H) * 0.5);
    let titleX = 16;
    if (vm.user && vm.user.isTeacher) {
      this._drawButton(ctx, {
        id: 'hub-teacher',
        x: titleX,
        y: topY,
        w: 120,
        h: DIM.TAB_H,
        label: 'TEACHER',
        variant: 'gold',
        font: FONT.SMALL,
        focusId,
        onClick: vm.actions.openTeacherPanel,
      });
      titleX += 132;
    }
    this._drawPill(ctx, titleX, topY, 300, DIM.TAB_H, 'CEDAR VALLEY GARAGE', {
      bg: '#1c1808', border: COL.gold, color: COL.gold, font: FONT.BODY,
    });
    if (vm.careerClock) {
      this._drawPill(ctx, UI_W - 136 - 280, topY, 270, DIM.TAB_H, vm.careerClock, {
        bg: '#0c1633', border: '#2d4c94', color: COL.cyan, font: FONT.SMALL,
      });
    }
    this._drawButton(ctx, {
      id: 'hub-settings',
      x: UI_W - 120,
      y: topY,
      w: 104,
      h: DIM.TAB_H,
      label: 'SETTINGS',
      variant: 'secondary',
      font: FONT.SMALL,
      focusId,
      onClick: vm.actions.openSettings,
    });
  }

  /**
   * Live analog clock over the wall clock painted in office-hub.png. Hour/minute hands show the
   * career time (career.hour/minute, which doesn't advance in the hub); the second hand just sweeps.
   * Geometry is in image pixels: pivot (712, 199.5), cream face ~36px radius.
   */
  _drawOfficeHubClock(ctx, vm, ox, oy, scale) {
    const cx = ox + 712 * scale;
    const cy = oy + 199.5 * scale;
    const r = 36 * scale;
    const TAU = Math.PI * 2;

    ctx.save();
    // Repaint the face to hide the painted hands.
    const face = ctx.createRadialGradient(cx, cy, 0, cx, cy, r * 0.94);
    face.addColorStop(0, 'rgb(253,199,153)');
    face.addColorStop(0.8, 'rgb(251,194,148)');
    face.addColorStop(1, 'rgb(236,186,145)');
    ctx.fillStyle = face;
    ctx.beginPath();
    ctx.arc(cx, cy, r * 0.94, 0, TAU);
    ctx.fill();

    // Hour ticks (heavier at 12/3/6/9).
    ctx.strokeStyle = '#1e1919';
    ctx.lineCap = 'butt';
    for (let i = 0; i < 12; i += 1) {
      const a = (i / 12) * TAU;
      const major = i % 3 === 0;
      const r0 = r * (major ? 0.66 : 0.72);
      const r1 = r * 0.86;
      ctx.lineWidth = Math.max(1, (major ? 3 : 2) * scale);
      ctx.beginPath();
      ctx.moveTo(cx + Math.sin(a) * r0, cy - Math.cos(a) * r0);
      ctx.lineTo(cx + Math.sin(a) * r1, cy - Math.cos(a) * r1);
      ctx.stroke();
    }
    ctx.restore();
    this._drawClockHands(ctx, vm, cx, cy, r, scale);
  }

  /**
   * Live hands over the clock painted in the Inn bar picture. The painted numerals stay; only the
   * middle of the face is repainted to hide the painted hands (the minute hand's tip reaches
   * between the 1 and 2 marks). Image pixels: pivot (612.5, 180).
   */
  _drawInnClock(ctx, vm, ox, oy, scale) {
    const cx = ox + 612.5 * scale;
    const cy = oy + 180 * scale;
    ctx.save();
    ctx.fillStyle = 'rgb(253,194,138)';
    ctx.beginPath();
    ctx.arc(cx, cy, 24.5 * scale, 0, Math.PI * 2);
    ctx.arc(cx + 18.5 * scale, cy - 16.5 * scale, 3.6 * scale, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    this._drawClockHands(ctx, vm, cx, cy, 34 * scale, scale);
  }

  /** Hour and minute hands at the career time, and a second hand that just sweeps. */
  _drawClockHands(ctx, vm, cx, cy, r, scale) {
    const hour = Number(vm.career?.hour) || 0;
    const minute = Number(vm.career?.minute) || 0;
    const TAU = Math.PI * 2;
    const minAngle = (minute / 60) * TAU;
    const hourAngle = (((hour % 12) + minute / 60) / 12) * TAU;
    const secAngle = ((performance.now() / 60000) % 1) * TAU;

    ctx.save();
    const hand = (angle, len, width, color, tail = 0) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(1, width * scale);
      ctx.beginPath();
      ctx.moveTo(cx - Math.sin(angle) * tail, cy + Math.cos(angle) * tail);
      ctx.lineTo(cx + Math.sin(angle) * len, cy - Math.cos(angle) * len);
      ctx.stroke();
    };
    ctx.lineCap = 'round';
    hand(hourAngle, r * 0.5, 4.5, '#1e1919');
    hand(minAngle, r * 0.76, 3.2, '#1e1919');
    hand(secAngle, r * 0.82, 1.4, '#c81e1e', r * 0.18);

    ctx.fillStyle = '#1e1919';
    ctx.beginPath();
    ctx.arc(cx, cy, Math.max(1.5, 3 * scale), 0, TAU);
    ctx.fill();
    ctx.fillStyle = '#c81e1e';
    ctx.beginPath();
    ctx.arc(cx, cy, Math.max(1, 1.5 * scale), 0, TAU);
    ctx.fill();
    ctx.restore();
  }

  /**
   * Clickable Inn guests, far to near so the nearest one on top gets the click. `toRect` turns a
   * box in bar picture pixels into screen pixels. Call after registering the doors behind them.
   */
  _innGuestSpots(vm, toRect) {
    return (vm.innGuests || []).map((guest) => {
      const { x, y, w, h } = innGuestBox(guest);
      const r = toRect(x, y, x + w, y + h);
      const id = `inn-spot-guest-${guest.id}`;
      this._registerHit({ id, ...r, onClick: guest.onClick });
      return { id, guest, r, spot: { label: SPEAKERS[guest.id].name.toUpperCase() } };
    });
  }

  /** The Inn spot to outline: the one under the mouse, else the selected one. */
  _litInnSpot(spots, focusId) {
    return spots.find((s) => this._isHovered(s.id)) || spots.find((s) => this._isFocused(s.id, focusId));
  }

  /** Red outline `t` wide around the shape of a picture (drawImage arguments); draw the picture over it. */
  _drawShapeOutline(ctx, t, img, sx, sy, sw, sh, dx, dy, dw, dh) {
    const shape = this._outlineCanvas || (this._outlineCanvas = document.createElement('canvas'));
    shape.width = Math.ceil(dw); // also clears it
    shape.height = Math.ceil(dh);
    const sctx = shape.getContext('2d');
    sctx.drawImage(img, sx, sy, sw, sh, 0, 0, dw, dh);
    sctx.globalCompositeOperation = 'source-in';
    sctx.fillStyle = '#ff2020';
    sctx.fillRect(0, 0, shape.width, shape.height);
    for (let ox = -t; ox <= t; ox += t) {
      for (let oy = -t; oy <= t; oy += t) if (ox || oy) ctx.drawImage(shape, dx + ox, dy + oy);
    }
  }

  /**
   * Inn bar scene: title bar over the bar picture. Rear EXIT ends the day; the front door leaves;
   * tonight's guests can be talked to.
   * Hotspots are image pixels on the 1683×935 bar art.
   */
  _renderInnHub(ctx, vm, focusId) {
    const BAR_H = 56;
    const IMG_W = 1683;
    const IMG_H = 935;
    const scale = (UI_H - BAR_H) / IMG_H;
    const dw = Math.round(IMG_W * scale);
    const dh = UI_H - BAR_H;
    const ox = Math.round((UI_W - dw) * 0.5);
    const oy = BAR_H;

    ctx.fillStyle = COL.black;
    ctx.fillRect(0, 0, UI_W, UI_H);
    const bg = this._barBgImg;
    const fg = this._barFgImg;
    const bgReady = bg && bg.complete && bg.naturalWidth > 0;

    const SPOT_RECTS = { exit: [68, 222, 238, 524], leave: [1470, 128, 1680, 580] };
    const toRect = (x0, y0, x1, y1) => {
      const x = Math.round(ox + x0 * scale);
      const y = Math.round(oy + y0 * scale);
      return { x, y, w: Math.round(ox + x1 * scale) - x, h: Math.round(oy + y1 * scale) - y };
    };
    const spots = (vm.innActions || []).map((spot) => {
      const r = toRect(...SPOT_RECTS[spot.key]);
      const id = `inn-spot-${spot.key}`;
      this._registerHit({ id, ...r, onClick: spot.onClick });
      return { id, spot, r };
    });
    spots.push(...this._innGuestSpots(vm, toRect));
    const lit = this._litInnSpot(spots, focusId);
    const drawLitBox = () => {
      if (!lit || (lit.guest && bgReady)) return; // guests get an outline around their shape
      const { r } = lit;
      ctx.lineWidth = 4;
      ctx.strokeStyle = COL.black;
      ctx.strokeRect(r.x + 3, r.y + 3, r.w, r.h);
      ctx.strokeStyle = '#ff2020';
      ctx.strokeRect(r.x + 1, r.y + 1, r.w, r.h);
    };

    if (bgReady) {
      ctx.save();
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(bg, ox, oy, dw, dh);
      // Weather report over the game painted on the TV, until 6 PM.
      const tv = this._innTvImgs[vm.innTvWeather];
      if (tv && tv.complete && tv.naturalWidth > 0) {
        const r = INN_TV_RECT;
        ctx.drawImage(tv, ox + r.x * scale, oy + r.y * scale, r.w * scale, r.h * scale);
      }
      this._drawInnClock(ctx, vm, ox, oy, scale);
      drawLitBox(); // on the wall, behind the guests
      // Tonight's guests, far to near; the counter in front hides their lower bodies.
      ctx.beginPath();
      ctx.rect(ox, oy, dw, dh);
      ctx.clip();
      for (const { id, seat } of vm.innGuests || []) {
        const img = this._innGuestImgs[id];
        if (!img || !img.complete || !img.naturalWidth) continue;
        const { x, y, h } = INN_SEATS[seat];
        const k = (h / INN_GUEST_SRC.h) * scale;
        const w = INN_GUEST_SRC.w * k;
        const args = [img, 0, 0, img.naturalWidth, img.naturalHeight, ox + x * scale - w / 2, oy + y * scale, w, INN_GUEST_SRC.keep * k];
        if (lit && lit.guest && lit.guest.id === id) this._drawShapeOutline(ctx, 3, ...args);
        ctx.drawImage(...args);
      }
      if (fg && fg.complete && fg.naturalWidth > 0) ctx.drawImage(fg, ox, oy, dw, dh);
      ctx.restore();
    } else {
      ctx.fillStyle = COL.frameBg;
      ctx.fillRect(ox, oy, dw, dh);
      for (const { spot, r } of spots) {
        this._drawSubPanel(ctx, r.x, r.y, r.w, r.h, '#0c1633', '#2d4c94');
        ctx.font = FONT.SMALL;
        ctx.fillStyle = COL.textDim;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(spot.label, r.x + r.w * 0.5, r.y + r.h * 0.5);
      }
      drawLitBox();
    }

    if (lit) {
      // Label above the door or guest, over everything else in the picture.
      const { spot, r } = lit;
      const danger = spot.variant === 'danger';
      const pillH = 30;
      const pillW = this._measurePillWidth(ctx, spot.label, FONT.BODY, { minW: 120 });
      const px = Math.max(6, Math.min(UI_W - pillW - 6, Math.round(r.x + r.w * 0.5 - pillW * 0.5)));
      this._drawPill(ctx, px, r.y - pillH - 8, pillW, pillH, spot.label, {
        bg: danger ? '#781d22' : '#1c1808',
        border: danger ? '#ff8080' : COL.gold,
        color: danger ? '#ffffff' : COL.gold,
        font: FONT.BODY,
      });
    }

    ctx.fillStyle = COL.frameBorder;
    ctx.fillRect(0, 0, UI_W, BAR_H);
    ctx.fillStyle = COL.frameBg;
    ctx.fillRect(0, 0, UI_W, BAR_H - 3);
    const topY = Math.round((BAR_H - 3 - DIM.TAB_H) * 0.5);
    let titleX = 16;
    if (vm.user && vm.user.isTeacher) {
      this._drawButton(ctx, {
        id: 'inn-teacher',
        x: titleX,
        y: topY,
        w: 120,
        h: DIM.TAB_H,
        label: 'TEACHER',
        variant: 'gold',
        font: FONT.SMALL,
        focusId,
        onClick: vm.actions.openTeacherPanel,
      });
      titleX += 132;
    }
    this._drawPill(ctx, titleX, topY, 220, DIM.TAB_H, 'THE INN', {
      bg: '#1c1808', border: COL.gold, color: COL.gold, font: FONT.BODY,
    });
    if (vm.careerClock) {
      this._drawPill(ctx, UI_W - 136 - 280, topY, 270, DIM.TAB_H, vm.careerClock, {
        bg: '#0c1633', border: '#2d4c94', color: COL.cyan, font: FONT.SMALL,
      });
    }
    this._drawButton(ctx, {
      id: 'inn-settings',
      x: UI_W - 120,
      y: topY,
      w: 104,
      h: DIM.TAB_H,
      label: 'SETTINGS',
      variant: 'secondary',
      font: FONT.SMALL,
      focusId,
      onClick: vm.actions.openSettings,
    });
  }

  _renderWorldStop(ctx, vm, focusId) {
    const fw = 760;
    const fh = 460;
    const fx = Math.round((UI_W - fw) * 0.5);
    const fy = Math.round((UI_H - fh) * 0.5);
    this._drawFrame(ctx, fx, fy, fw, fh);
    const stop = vm.worldStop || { name: 'STOP', buttons: [] };
    ctx.font = FONT.TITLE;
    ctx.fillStyle = COL.gold;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText(stop.name || 'STOP', UI_W * 0.5, fy + 28);
    (stop.buttons || []).forEach((btn, i) => {
      this._drawButton(ctx, {
        id: `stop-btn-${i}`,
        x: fx + 48,
        y: fy + 100 + i * 64,
        w: fw - 96,
        h: 52,
        label: btn.label,
        variant: btn.variant || 'secondary',
        font: FONT.BODY,
        focusId,
        disabled: Boolean(btn.disabled),
        onClick: btn.disabled ? null : btn.onClick,
      });
    });
  }

  _renderDock(ctx, vm, focusId) {
    const fx = 8;
    const fy = 8;
    const fw = UI_W - 16;
    const fh = UI_H - 16;
    this._drawFrame(ctx, fx, fy, fw, fh);
    const dock = vm.dock || { title: 'DOCK', containers: [], items: [], cols: 6, action: null };
    const containers = dock.containers || [];
    const items = dock.items || [];
    const cols = dock.cols || 6;

    this._drawButton(ctx, {
      id: 'dock-back',
      x: fx + 12,
      y: fy + 12,
      w: 100,
      h: DIM.TAB_H,
      label: vm.backIsTow ? 'TOW HOME' : 'BACK',
      variant: 'danger',
      font: FONT.SMALL,
      focusId,
      onClick: vm.actions.closeDock,
    });
    this._drawPill(ctx, fx + 124, fy + 12, 360, DIM.TAB_H, dock.title || 'DOCK', {
      bg: '#1c1808',
      border: COL.gold,
      color: COL.gold,
      font: FONT.BODY,
    });
    this._drawPill(ctx, fx + fw - 156, fy + 12, 140, DIM.TAB_H, `$${Number(vm.money || 0).toLocaleString()}`, {
      bg: '#0c2616',
      border: '#38d86b',
      color: COL.green,
      font: FONT.BODY,
    });

    const bodyY = fy + 62;
    const bodyH = fh - 74;
    const leftW = Math.round((fw - 36) * 0.33);
    const leftX = fx + 12;
    const rightX = leftX + leftW + 12;
    const rightW = fx + fw - 12 - rightX;
    const inspectorH = 196;
    const listTop = bodyY;
    const listH = bodyH - inspectorH - 10;
    // Shrink rows when there are many containers so the last one (CRATED) always fits.
    const rowGap = containers.length > 7 ? 4 : 8;
    const rowH = Math.max(28, Math.min(46, Math.floor((listH + rowGap) / Math.max(1, containers.length)) - rowGap));

    containers.forEach((c, i) => {
      const y = listTop + i * (rowH + rowGap);
      if (y + rowH > listTop + listH) return;
      const selected = c.key && c.key === dock.selectedKey;
      this._drawButton(ctx, {
        id: `inv-list-${i}`,
        x: leftX,
        y,
        w: leftW,
        h: rowH,
        label: `${c.name}${c.detail ? `  ${c.detail}` : ''}`,
        variant: selected || focusId === `inv-list-${i}` ? 'active' : 'secondary',
        font: FONT.SMALL,
        align: 'left',
        focusId,
        onClick: () => vm.actions.invList(i),
      });
    });

    const inspectY = bodyY + bodyH - inspectorH;
    this._drawSubPanel(ctx, leftX, inspectY, leftW, inspectorH, '#091129', '#2d4c94');
    let lines = [];
    if (focusId === 'inv-act' && dock.action) lines = dock.action.inspect || [];
    else if (focusId && String(focusId).startsWith('inv-grid-')) {
      const item = items[Number(String(focusId).slice('inv-grid-'.length))];
      lines = item && item.inspect ? item.inspect : [];
    } else if (focusId && String(focusId).startsWith('inv-list-')) {
      const container = containers[Number(String(focusId).slice('inv-list-'.length))];
      lines = container && container.inspect ? container.inspect : [];
    } else if (containers[0]) {
      lines = containers[0].inspect || [];
    }
    ctx.font = FONT.SMALL;
    ctx.fillStyle = COL.gold;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText('INSPECTOR', leftX + 12, inspectY + 10);
    ctx.fillStyle = '#dce8ff';
    lines.slice(0, dock.action ? 4 : 6).forEach((line, i) => {
      ctx.fillText(this._fitText(ctx, String(line), leftW - 24), leftX + 12, inspectY + 36 + i * 22);
    });
    if (dock.action) {
      this._drawButton(ctx, {
        id: 'inv-act',
        x: leftX + 12,
        y: inspectY + inspectorH - 50,
        w: leftW - 24,
        h: DIM.TAB_H,
        label: dock.action.label || 'TRADE UP',
        variant: dock.action.enabled ? 'gold' : 'secondary',
        font: FONT.SMALL,
        disabled: !dock.action.enabled,
        focusId,
        onClick: dock.action.enabled ? vm.actions.confirmTrade : null,
      });
    }

    this._drawSubPanel(ctx, rightX, bodyY, rightW, bodyH, '#060d1c', '#2d4c94');
    const clip = { x: rightX + 8, y: bodyY + 8, w: rightW - 16, h: bodyH - 16 };
    const gap = 8;
    const labelH = 18;
    const cell = Math.floor((clip.w - gap * (cols - 1)) / cols);
    const stride = cell + labelH + gap;
    const scrollKey = 'inventory';
    const scrollTop = this.scrollOffsets[scrollKey] || 0;
    ctx.save();
    ctx.beginPath();
    ctx.rect(clip.x, clip.y, clip.w, clip.h);
    ctx.clip();
    if (!items.length) {
      ctx.font = FONT.BODY;
      ctx.fillStyle = COL.textDim;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(dock.emptyText || 'NO PARTS', clip.x + clip.w * 0.5, clip.y + clip.h * 0.5);
    }
    items.forEach((item, i) => {
      const col = i % cols;
      const row = Math.floor(i / cols);
      const x = clip.x + col * (cell + gap);
      const y = clip.y + row * stride - scrollTop;
      const q = QUALITIES[item.quality] || QUALITIES.STANDARD;
      // Border keeps the quality color (gold = HIGH); loaded cargo gets its own green outline below.
      const border = item.broken ? COL.red : (q.color || COL.cardBorder);
      const hasSprite = Boolean(item.body && vm.garage && typeof vm.garage.drawChassisPreview === 'function');
      const iconLabel = hasSprite ? '' : (item.kind === 'crate' ? 'CRATE' : (item.kind === 'chassis' ? 'CHS' : ''));
      this._drawPartIconBox(ctx, x, y, cell, item.partId || null, border, vm.assets, iconLabel);
      if (hasSprite) {
        // One frame of the vehicle sprite in its livery.
        vm.garage.drawChassisPreview(ctx, x + 4, y + 4, cell - 8, cell - 16, item.body, item.colorIdx || 0, 0);
        if (item.kind === 'crate') {
          ctx.font = FONT.SMALL;
          ctx.fillStyle = COL.gold;
          ctx.textAlign = 'left';
          ctx.textBaseline = 'top';
          ctx.fillText('CRATE', x + 5, y + 4);
        }
      }
      if (item.liveryHex) {
        // Livery swatch along the bottom of crate / chassis tiles.
        ctx.fillStyle = item.liveryHex;
        ctx.fillRect(x + 4, y + cell - 10, cell - 8, 6);
      }
      const focused = focusId === `inv-grid-${i}`;
      // Heavy Metal / Dusty's: gold already means HIGH quality, so focus uses the Dock's green highlight.
      const greenFocus = focused && (dock.kind === 'repair' || dock.kind === 'trade');
      if (item.highlight || greenFocus) {
        ctx.strokeStyle = COL.green;
        ctx.lineWidth = 3;
        ctx.strokeRect(x - 2.5, y - 2.5, cell + 5, cell + 5);
        ctx.fillStyle = COL.green;
        ctx.beginPath();
        ctx.moveTo(x + cell - 16, y);
        ctx.lineTo(x + cell, y);
        ctx.lineTo(x + cell, y + 16);
        ctx.closePath();
        ctx.fill();
      }
      if (item.locked) {
        ctx.fillStyle = 'rgba(6, 13, 28, 0.55)';
        ctx.fillRect(x, y, cell, cell);
        ctx.font = FONT.SMALL;
        ctx.fillStyle = COL.textDim;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        ctx.fillText('LOCKED', x + cell * 0.5, y + cell - 4);
      }
      if (focused && !greenFocus) {
        ctx.strokeStyle = COL.gold;
        ctx.lineWidth = 3;
        ctx.strokeRect(x + 1, y + 1, cell - 2, cell - 2);
      }
      ctx.font = FONT.SMALL;
      ctx.fillStyle = focused ? (greenFocus ? COL.green : COL.gold) : '#dce8ff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(this._fitText(ctx, item.name || 'PART', cell), x + cell * 0.5, y + cell + 2);
      this._registerHit({
        id: `inv-grid-${i}`,
        x,
        y,
        w: cell,
        h: cell + labelH,
        clip,
        scrollKey,
        scrollBounds: { y, h: cell + labelH },
        onClick: () => vm.actions.invGrid(i),
      });
    });
    ctx.restore();
    const rows = Math.ceil(items.length / cols);
    const contentH = Math.max(clip.h, rows * stride);
    const maxScroll = Math.max(0, contentH - clip.h);
    if (this.scrollOffsets[scrollKey] > maxScroll) this.scrollOffsets[scrollKey] = maxScroll;
    this.scrollZones.push({ key: scrollKey, x: clip.x, y: clip.y, w: clip.w, h: clip.h, maxScroll });
    this._drawScrollbar(ctx, clip.x + clip.w - 8, clip.y, clip.h, this.scrollOffsets[scrollKey], contentH, clip.h);
  }

  // -------------------------------------------------------------------------
  // 5. GARAGE WORKSHOP (RADIAL CHASSIS CENTER + PART ICONS + INSPECTOR)
  // -------------------------------------------------------------------------
  _renderGarage(ctx, vm, focusId) {
    const fx = 6;
    const fy = 6;
    const fw = UI_W - 12;
    const fh = UI_H - 12;
    this._drawFrame(ctx, fx, fy, fw, fh);

    const info = vm.garageInfo;
    if (!info) return;
    const { build, stats } = info;
    const viewOnly = vm.garageViewOnly;
    const fpListing = vm.garageFaceSpaceListing || null;
    const chQ = QUALITIES[build.chassisQuality || 'STANDARD'] || QUALITIES.STANDARD;

    // --- TOPBAR ---
    const topY = fy + 8;
    this._drawButton(ctx, {
      id: 'garage-back-btn',
      x: fx + 8,
      y: topY,
      w: 88,
      h: DIM.TAB_H,
      label: vm.backIsTow ? 'TOW HOME' : 'BACK',
      variant: 'danger',
      font: FONT.SMALL,
      focusId,
      onClick: vm.actions.closeGarage,
    });
    this._drawPill(ctx, fx + 104, topY, 92, DIM.TAB_H, 'GARAGE', {
      bg: '#1c1808',
      border: COL.gold,
      color: COL.gold,
      font: FONT.BODY,
    });

    // Inline Editable Build Name Box
    const nameX = fx + 204;
    const nameW = 190;
    const nameId = 'garage-name-input';
    const pitStop = vm.pitQuestionsLeft !== null;
    const canRename = !viewOnly && !pitStop;
    const nameHovered = canRename && this._isHovered(nameId);
    ctx.fillStyle = '#091129';
    ctx.fillRect(nameX, topY, nameW, DIM.TAB_H);
    ctx.strokeStyle = this.editingBuildName ? COL.gold : (nameHovered ? COL.cyan : '#4e80b8');
    ctx.lineWidth = 2;
    ctx.strokeRect(nameX + 1, topY + 1, nameW - 2, DIM.TAB_H - 2);

    ctx.font = FONT.BODY;
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const shownName = this.editingBuildName ? this.editNameBuffer : build.name;
    const cursorChar = (this.editingBuildName && this.cursorBlink < 0.5) ? '_' : '';
    ctx.fillText(this._fitText(ctx, `${shownName}${cursorChar}`, nameW - 10), nameX + 6, topY + DIM.TAB_H * 0.5 + 1);

    if (canRename) {
      this._registerHit({
        id: nameId,
        x: nameX,
        y: topY,
        w: nameW,
        h: DIM.TAB_H,
        cursor: 'text',
        onClick: () => this.startBuildNameEdit(build.name),
      });
    }

    // Chassis + Ready Pill
    const clsX = nameX + nameW + 6;
    ctx.font = FONT.SMALL;
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const clsText = `${stats.chassisDef.name} (${chQ.label})`;
    ctx.fillText(this._fitText(ctx, clsText, 168), clsX, topY + DIM.TAB_H * 0.5 + 1);

    const readyText = !stats.isRaceReady
      ? `MISS ${stats.missingRequired.length} REQ`
      : stats.isOverweight
        ? `OVERWT • ${stats.transmissionMode}`
        : `READY • ${stats.transmissionMode}`;
    const readyOk = stats.isRaceReady && !stats.isOverweight;
    this._drawPill(ctx, clsX + 172, topY + 2, 158, DIM.TAB_H - 4, readyText, {
      bg: readyOk ? '#143820' : '#441216',
      border: readyOk ? '#38d86b' : COL.red,
      color: readyOk ? COL.green : '#ff7a7a',
      font: FONT.SMALL,
    });

    const cashW = 120;
    const cashX = fx + fw - 8 - cashW;
    this._drawClockPill(ctx, vm, clsX + 172 + 158 + 8, cashX - 8, topY, DIM.TAB_H);
    this._drawPill(ctx, cashX, topY, cashW, DIM.TAB_H, `$${vm.money.toLocaleString()}`, {
      bg: '#0c2616',
      border: '#38d86b',
      color: COL.green,
      font: FONT.BODY,
    });

    // Divider line
    ctx.fillStyle = '#2d4c94';
    ctx.fillRect(fx + 8, topY + DIM.TAB_H + 5, fw - 16, 2);

    // --- FLEET BAR + NOTICE ---
    const fleetY = topY + DIM.TAB_H + 10;
    let bx = fx + 8;
    if (fpListing) {
      const fpPillW = 360;
      this._drawPill(
        ctx,
        bx,
        fleetY,
        fpPillW,
        DIM.TAB_H,
        `FACEPLACE RIG • $${fpListing.price.toLocaleString()} • ${CHASSIS_GARAGE_SPACE} SPACE`,
        {
          bg: '#132544',
          border: '#4d94ff',
          color: '#9ecbff',
          font: FONT.SMALL,
        }
      );
      bx += fpPillW + 8;
    } else {
      const builds = vm.builds;
      const dispIdx = vm.displayedBuildIdx;
      const pauseCarView = Boolean(vm.garage && typeof vm.garage.isPauseCarView === 'function' && vm.garage.isPauseCarView());
      const outsideBuild = pauseCarView && typeof vm.garage.getPreviewBuild === 'function'
        ? vm.garage.getPreviewBuild()
        : null;
      if (outsideBuild) {
        // Mom's Minivan (not in the fleet): one CURRENT pill, no fleet entries.
        const bw = 186;
        this._drawButton(ctx, {
          id: 'garage-fleet-current',
          x: bx,
          y: fleetY,
          w: bw,
          h: DIM.TAB_H,
          label: `CURRENT: ${outsideBuild.name}`,
          variant: 'active',
          font: FONT.SMALL,
          align: 'left',
          swatchColor: (vm.garageInfo && vm.garageInfo.colorHex) || '#f6f4ee',
          focusId,
          onClick: null,
        });
        bx += bw + 6;
      }
      vm.garageFleetIdxs.forEach((idx) => {
        const b = builds[idx];
        if (outsideBuild) return;
        if (pauseCarView && idx !== dispIdx) return;
        const st = computeBuildStats(b);
        const col = LIVERY_COLORS[getBuildColorIdx(b)] || LIVERY_COLORS[0];
        const bw = 186;
        this._drawButton(ctx, {
          id: `garage-fleet-${idx}`,
          x: bx,
          y: fleetY,
          w: bw,
          h: DIM.TAB_H,
          label: pauseCarView
            ? `CURRENT: ${b.name}`
            : `${idx + 1}. ${b.name}${st.isRaceReady ? '' : ' [!]'}`,
          variant: idx === dispIdx ? 'active' : (st.isRaceReady ? 'secondary' : 'danger'),
          font: FONT.SMALL,
          align: 'left',
          swatchColor: col.hex,
          focusId,
          onClick: pauseCarView ? null : () => vm.actions.selectGarageBuild(idx),
        });
        bx += bw + 6;
      });
    }

    const dockW = 100;
    const dockX = fx + fw - 16 - dockW;
    if (!viewOnly && !fpListing && !pitStop) {
      this._drawButton(ctx, {
        id: 'garage-dock-btn',
        x: dockX,
        y: fleetY,
        w: dockW,
        h: DIM.TAB_H,
        label: 'DOCK',
        variant: 'gold',
        font: FONT.SMALL,
        focusId,
        onClick: vm.actions.openDock,
      });
    }
    if (vm.garageNotice) {
      const nx = bx + 6;
      const rightEdge = (!viewOnly && !fpListing && !pitStop) ? dockX - 8 : fx + fw - 16;
      const nw = rightEdge - nx;
      if (nw > 140) {
        this._drawNoticeToast(ctx, vm.garageNotice, nx, fleetY + 2, nw, 34);
      }
    }

    // --- 3-COLUMN WORKSPACE ---
    const wsY = fleetY + DIM.TAB_H + 8;
    const wsH = fy + fh - 8 - wsY;

    // 1) LEFT COLUMN: STATS
    const leftX = fx + 8;
    const leftW = 304;
    this._drawGarageStatsColumn(
      ctx,
      leftX,
      wsY,
      leftW,
      wsH,
      stats,
      vm.inventoryCount,
      vm.garageSpace,
      vm.mechanicTools || [],
      vm.assets
    );

    // 2) CENTER ARENA: RADIAL CHASSIS + LINES + PART ICONS
    const midX = leftX + leftW + 8;
    const midW = 536;
    this._drawGarageRadialCenter(ctx, midX, wsY, midW, wsH, vm, focusId);

    // 3) RIGHT COLUMN: INSPECTOR
    const inspX = midX + midW + 8;
    const inspW = fx + fw - 8 - inspX;
    this._drawGarageInspectorColumn(ctx, inspX, wsY, inspW, wsH, vm, focusId);
  }

  _drawGarageStatsColumn(ctx, x, y, w, h, stats, invCount, garageSpace, mechanicTools = [], assets = null) {
    this._drawSubPanel(ctx, x, y, w, h, COL.panelBg, COL.frameInner);

    // Heading
    ctx.fillStyle = '#1b2f63';
    ctx.fillRect(x + 2, y + 2, w - 4, 32);
    ctx.fillStyle = '#2d4c94';
    ctx.fillRect(x + 2, y + 34, w - 4, 2);
    ctx.font = FONT.BODY;
    ctx.fillStyle = COL.gold;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText('PERFORMANCE', x + 12, y + 18);

    // 4 Star Rating Cards
    const rows = [
      { label: 'LIFT', val: stats.stars.lift, color: COL.purple },
      { label: 'HANDLING', val: stats.stars.handling, color: COL.green },
      { label: 'TORQUE', val: stats.stars.torque, color: COL.orange },
      { label: 'POWER', val: stats.stars.power, color: COL.cyan },
    ];

    let curY = y + 40;
    this._drawSubPanel(ctx, x + 6, curY, w - 12, 148, '#091129', '#243659');
    rows.forEach((r, i) => {
      const ry = curY + 14 + i * 33;
      ctx.font = FONT.BODY;
      ctx.fillStyle = r.color;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(r.label, x + 12, ry + 8);

      this._drawStars(ctx, x + 128, ry + 1, r.val, r.color, 15, 2, 5);

      ctx.font = FONT.BODY;
      ctx.fillStyle = r.color;
      ctx.textAlign = 'right';
      ctx.fillText(r.val.toFixed(1), x + w - 12, ry + 8);
    });

    // Weight Meter Card
    curY += 154;
    this._drawSubPanel(ctx, x + 6, curY, w - 12, 76, '#091129', stats.isOverweight ? COL.red : '#243659');
    ctx.font = FONT.BODY;
    ctx.fillStyle = '#d8e7ff';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText('WEIGHT', x + 12, curY + 8);

    ctx.textAlign = 'right';
    ctx.fillStyle = stats.isOverweight ? COL.red : '#ffffff';
    ctx.fillText(`${stats.totalWeight.toLocaleString()}/${stats.maxWeight.toLocaleString()}`, x + w - 12, curY + 8);

    // Weight bar
    const barX = x + 12;
    const barY = curY + 36;
    const barW = w - 24;
    const barH = 14;
    ctx.fillStyle = '#14223b';
    ctx.fillRect(barX, barY, barW, barH);
    const pct = Math.min(1, stats.weightRatio);
    ctx.fillStyle = stats.isOverweight ? COL.red : COL.green;
    ctx.fillRect(barX, barY, Math.round(barW * pct), barH);
    ctx.strokeStyle = '#355485';
    ctx.lineWidth = 1;
    ctx.strokeRect(barX + 0.5, barY + 0.5, barW - 1, barH - 1);

    if (stats.isOverweight) {
      ctx.font = FONT.SMALL;
      ctx.fillStyle = COL.red;
      ctx.textAlign = 'left';
      ctx.fillText('OVERWEIGHT: -SPD/HND', x + 12, curY + 54);
    }

    // Derived Specs Card
    curY += 82;
    const eff = applyBuildToSpec(VEHICLES[0], stats);
    // What the car really reaches on flat pavement (rated speed, or less if its gearing revs out
    // first); tools/test-garage-readout.mjs holds it within 2% of the measured speed.
    const topMph = Math.round((eff.gearedTopSpeed ?? eff.topSpeed) * SPEED_TO_MPH);
    const launchMphS = (eff.accel * SPEED_TO_MPH).toFixed(1);
    const liftArmorPct = Math.round((stats.liftArmor ?? stats.liftNorm * 0.68) * 100);
    const impactArmorPct = Math.round((stats.impactArmor ?? 0) * 100);
    const wearArmorPct = Math.round((stats.wearArmor ?? 0) * 100);

    this._drawSubPanel(ctx, x + 6, curY, w - 12, 160, '#091129', '#243659');
    const transLabel = stats.transmissionMode === 'MANUAL'
      ? `MAN ${stats.maxGears || 5}`
      : ((stats.maxGears || 4) >= 5 ? 'AUTO 5 OD' : 'AUTO 4');
    const specLines = [
      ['TOP SPEED', `${topMph} MPH`, COL.cyan],
      ['LAUNCH', `${launchMphS} MPH/S`, COL.orange],
      ['TRANS / DRV', `${transLabel} • ${formatDrivetrainLabel(stats.drivetrainMode)}`, COL.gold],
      ['LIFT ARMOR', `-${liftArmorPct}%`, COL.purple],
      ['IMPACT ARMOR', `-${impactArmorPct}%`, COL.green],
      ['WEAR ARMOR', `-${wearArmorPct}%`, '#7ad8ff'],
      ['SPARE PARTS', `${invCount} IN INV`, COL.text],
    ];
    specLines.forEach(([k, v, col], idx) => {
      const sy = curY + 14 + idx * 22;
      ctx.font = FONT.SMALL;
      ctx.fillStyle = COL.textDim;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(k, x + 12, sy);
      ctx.font = FONT.BODY;
      ctx.fillStyle = col;
      ctx.textAlign = 'right';
      ctx.fillText(v, x + w - 12, sy);
    });

    // Garage Space Card
    if (garageSpace) {
      curY += 166;
      const isFull = garageSpace.used >= garageSpace.capacity;
      const isOver = garageSpace.used > garageSpace.capacity;
      const spBorder = isOver ? COL.red : (isFull ? COL.orange : '#243659');
      this._drawSubPanel(ctx, x + 6, curY, w - 12, 76, '#091129', spBorder);

      ctx.font = FONT.BODY;
      ctx.fillStyle = COL.gold;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(`BAYS (${garageSpace.bays})`, x + 12, curY + 8);

      ctx.textAlign = 'right';
      ctx.fillStyle = isOver ? COL.red : (isFull ? COL.orange : COL.cyan);
      ctx.fillText(`${garageSpace.used}/${garageSpace.capacity} PTS`, x + w - 12, curY + 8);

      const spBarX = x + 12;
      const spBarY = curY + 34;
      const spBarW = w - 24;
      const spBarH = 12;
      ctx.fillStyle = '#14223b';
      ctx.fillRect(spBarX, spBarY, spBarW, spBarH);
      const spPct = garageSpace.capacity > 0 ? Math.min(1, garageSpace.used / garageSpace.capacity) : 1;
      ctx.fillStyle = isOver ? COL.red : (isFull ? COL.orange : COL.cyan);
      ctx.fillRect(spBarX, spBarY, Math.round(spBarW * spPct), spBarH);
      ctx.strokeStyle = '#355485';
      ctx.lineWidth = 1;
      ctx.strokeRect(spBarX + 0.5, spBarY + 0.5, spBarW - 1, spBarH - 1);

      ctx.font = FONT.SMALL;
      ctx.fillStyle = '#9bb6db';
      ctx.textAlign = 'left';
      ctx.fillText(
        this._fitText(ctx, `${garageSpace.chassisCount} RIG (${garageSpace.chassisSpace}) • ${garageSpace.partCount} INV (${garageSpace.partSpace})`, w - 24),
        x + 12,
        curY + 52
      );
      curY += 76;
    }

    // Mechanic tools: single centered row, icons as tall as free space, horizontal space-around
    const tools = Array.isArray(mechanicTools) ? mechanicTools : [];
    if (tools.length > 0) {
      const margin = 8;
      const areaX = x + 6;
      const areaW = w - 12;
      const areaTop = curY + margin;
      const areaBottom = y + h - margin;
      const areaH = areaBottom - areaTop;
      if (areaW >= 24 && areaH >= 24) {
        const n = tools.length;
        // Square icons fill free height (minus inner pad); shrink if they can't fit in a row
        let iconSize = Math.max(24, areaH);
        const maxByWidth = Math.floor(areaW / n);
        if (iconSize > maxByWidth) iconSize = Math.max(24, maxByWidth);

        const freeW = Math.max(0, areaW - n * iconSize);
        const unitW = freeW / n;
        const iy = Math.round(areaTop + (areaH - iconSize) * 0.5);

        const badgeH = Math.max(11, Math.round(iconSize * 0.22));
        const badgeW = Math.max(22, Math.round(iconSize * 0.42));
        const badgeFontPx = Math.max(9, Math.min(14, Math.round(iconSize * 0.16)));

        for (let i = 0; i < n; i++) {
          const tool = tools[i];
          const ix = Math.round(areaX + unitW * 0.5 + i * (iconSize + unitW));

          const q = QUALITIES[tool.quality] || QUALITIES.STANDARD;
          const borderCol = tool.listedForSale ? COL.textDim : q.color;
          const shortLabel = tool.partId === 'tool_ratchet_set'
            ? 'RCH'
            : (tool.partId === 'tool_mig_welder'
              ? 'MIG'
              : (tool.partId === 'tool_jack_set' ? 'JCK' : 'TL'));
          this._drawPartIconBox(ctx, ix, iy, iconSize, tool.partId, borderCol, assets, shortLabel);

          ctx.fillStyle = '#091129';
          ctx.fillRect(ix + 2, iy + iconSize - badgeH - 1, badgeW, badgeH);
          ctx.strokeStyle = borderCol;
          ctx.lineWidth = 1;
          ctx.strokeRect(ix + 2.5, iy + iconSize - badgeH - 0.5, badgeW - 1, badgeH - 1);
          ctx.font = `900 ${badgeFontPx}px "Courier New", Consolas, monospace`;
          ctx.fillStyle = borderCol;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(q.label.slice(0, 3), ix + 2 + badgeW * 0.5, iy + iconSize - badgeH * 0.5 - 1);

          if (tool.listedForSale) {
            ctx.fillStyle = 'rgba(8, 16, 36, 0.55)';
            ctx.fillRect(ix, iy, iconSize, iconSize);
            ctx.font = `900 ${badgeFontPx}px "Courier New", Consolas, monospace`;
            ctx.fillStyle = COL.textDim;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText('SELL', ix + iconSize * 0.5, iy + iconSize * 0.42);
          }
        }
      }
    }
  }

  _drawGarageRadialCenter(ctx, x, y, w, h, vm, focusId) {
    this._drawSubPanel(ctx, x, y, w, h, '#081024', COL.frameInner);
    const { build } = vm.garageInfo;
    const optionSlots = buildOptionSlotCount(build);

    // Heading
    ctx.fillStyle = '#1b2f63';
    ctx.fillRect(x + 2, y + 2, w - 4, 32);
    ctx.fillStyle = '#2d4c94';
    ctx.fillRect(x + 2, y + 34, w - 4, 2);
    ctx.font = FONT.BODY;
    ctx.fillStyle = COL.gold;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(
      `CHASSIS & PARTS (${REQUIRED_SLOTS.length} REQ • ${optionSlots} OPTION SLOTS)`,
      x + 12,
      y + 18
    );

    const cx = GARAGE_CENTER.cx;
    const cy = GARAGE_CENTER.cy;
    const selectedKey = vm.selectedSlotKey;
    // Only gold-lit parts while actively on a part node / inspector — not fleet, BACK, or breakdown
    const hoverId = this.pointer.inside ? this.hoveredId : null;
    const hoverOnNonPart = typeof hoverId === 'string' && (
      hoverId === 'garage-back-btn'
      || hoverId === 'garage-breakdown-btn'
      || hoverId === 'garage-buyrig-btn'
      || hoverId.startsWith('garage-fleet-')
      || hoverId === 'garage-name-input'
    );
    const focusOnPartUi = typeof focusId === 'string'
      && (focusId.startsWith('garage-node-') || focusId.startsWith('garage-insp-'));

    // Subtle blueprint concentric rings
    ctx.save();
    ctx.strokeStyle = 'rgba(72, 130, 210, 0.22)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.ellipse(cx, cy, GARAGE_CENTER.rx, GARAGE_CENTER.ry, 0, 0, Math.PI * 2);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(82, 229, 255, 0.25)';
    ctx.setLineDash([5, 5]);
    ctx.beginPath();
    ctx.ellipse(cx, cy, 108, 92, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();

    // 1. Draw lines from each part icon node to the center chassis
    const nodePositions = GARAGE_RADIAL_SLOTS.map((slot, idx) => {
      const pos = getRadialNodePos(idx);
      const installed = getInstalledPartsForSlot(build, slot.key);
      const inst = installed[0] || null;
      const def = inst ? PARTS_CATALOG[inst.partId] : null;
      const q = inst ? (QUALITIES[inst.quality] || QUALITIES.STANDARD) : null;
      const isSelected = slot.key === selectedKey;
      const isFocused = this._isFocused(`garage-node-${slot.key}`, focusId);
      const isHovered = this._isHovered(`garage-node-${slot.key}`);
      const lit = isHovered || (!hoverOnNonPart && (isFocused || (isSelected && focusOnPartUi)));
      const hasBroken = installed.some((p) => p && p.broken);
      const isMissingReq = slot.required && (!def || hasBroken);
      return { slot, idx, ...pos, installed, inst, def, q, isSelected, isFocused, isHovered, lit, hasBroken, isMissingReq };
    });

    // Draw non-selected lines first, then selected line on top
    const drawConnector = (n) => {
      const lit = n.lit;
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(n.x, n.y);
      if (lit) {
        ctx.strokeStyle = COL.gold;
        ctx.lineWidth = 3;
      } else if (n.isMissingReq || n.hasBroken) {
        ctx.strokeStyle = COL.red;
        ctx.lineWidth = 2;
        ctx.setLineDash([6, 4]);
      } else if (n.slot.multi && n.installed.length > 0) {
        ctx.strokeStyle = COL.cyan;
        ctx.lineWidth = 2.5;
        ctx.globalAlpha = 0.82;
      } else if (n.def) {
        ctx.strokeStyle = n.q ? n.q.color : '#5ca8e8';
        ctx.lineWidth = 2;
        ctx.globalAlpha = 0.72;
      } else {
        ctx.strokeStyle = '#2d4675';
        ctx.lineWidth = 1.5;
        ctx.setLineDash([4, 4]);
      }
      ctx.stroke();
      ctx.restore();
    };

    nodePositions.forEach((n) => { if (!n.isSelected) drawConnector(n); });
    nodePositions.forEach((n) => { if (n.isSelected) drawConnector(n); });

    // 2. Draw the spinning chassis in the center ON TOP of the radial lines
    vm.garage.drawTurntable(ctx, cx, cy, 2.55);

    // 3. Draw part icon nodes around the center
    const iconSize = GARAGE_RADIAL_SLOTS.length > 10 ? 50 : 58;
    const half = Math.round(iconSize * 0.5);

    nodePositions.forEach((n) => {
      const id = `garage-node-${n.slot.key}`;
      const bx = n.x - half;
      const by = n.y - half - 6;
      const lit = n.lit;
      const invCount = vm.getSlotInvCount(n.slot.key);

      // Hard shadow
      ctx.fillStyle = COL.black;
      ctx.fillRect(bx + 3, by + 3, iconSize, iconSize);

      // Outer highlight ring if selected/focused
      if (lit) {
        ctx.fillStyle = n.isFocused ? '#c92a2a' : COL.gold;
        ctx.fillRect(bx - 3, by - 3, iconSize + 6, iconSize + 6);
      }

      const borderCol = lit
        ? COL.gold
        : (n.isMissingReq || n.hasBroken)
          ? COL.red
          : n.slot.multi && n.installed.length > 0
            ? COL.cyan
            : n.q
              ? n.q.color
              : '#355485';

      if (n.slot.multi && n.installed.length >= 2) {
        // Multi-option 2x2 mosaic preview inside the Options node
        ctx.fillStyle = '#0b1426';
        ctx.fillRect(bx, by, iconSize, iconSize);
        const pad = 3;
        const gap = 2;
        const tile = Math.floor((iconSize - pad * 2 - gap) / 2);
        const visible = n.installed.slice(0, 4);
        visible.forEach((optInst, oi) => {
          const tx = bx + pad + (oi % 2) * (tile + gap);
          const ty = by + pad + Math.floor(oi / 2) * (tile + gap);
          if (oi === 3 && n.installed.length > 4) {
            ctx.fillStyle = '#182d57';
            ctx.fillRect(tx, ty, tile, tile);
            ctx.font = '900 13px "Courier New", Consolas, monospace';
            ctx.fillStyle = COL.gold;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(`+${n.installed.length - 3}`, tx + tile * 0.5, ty + tile * 0.5 + 1);
          } else {
            const img = vm.assets && vm.assets.partIcons ? vm.assets.partIcons.get(optInst.partId) : null;
            ctx.fillStyle = '#081024';
            ctx.fillRect(tx, ty, tile, tile);
            if (img) {
              ctx.drawImage(img, tx + 1, ty + 1, tile - 2, tile - 2);
            }
          }
        });
        ctx.strokeStyle = borderCol;
        ctx.lineWidth = 2;
        ctx.strokeRect(bx + 1, by + 1, iconSize - 2, iconSize - 2);
      } else {
        this._drawPartIconBox(
          ctx,
          bx,
          by,
          iconSize,
          n.def ? n.def.id : null,
          borderCol,
          vm.assets,
          n.slot.multi ? `0/${optionSlots}` : (n.slot.required ? 'REQ' : 'OPT')
        );
      }

      // Bottom-left badge: broken indicator, used/total slots for Options, or quality label for single slots
      if (n.hasBroken) {
        ctx.fillStyle = '#441016';
        ctx.fillRect(bx + 2, by + iconSize - 17, 38, 15);
        ctx.strokeStyle = COL.red;
        ctx.lineWidth = 1;
        ctx.strokeRect(bx + 2.5, by + iconSize - 16.5, 37, 14);
        ctx.font = '900 13px "Courier New", Consolas, monospace';
        ctx.fillStyle = '#ff7a7a';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('BRK', bx + 21, by + iconSize - 9);
      } else if (n.slot.multi && n.installed.length > 0) {
        const badgeText = `${n.installed.length}/${optionSlots}`;
        ctx.fillStyle = '#092238';
        ctx.fillRect(bx + 2, by + iconSize - 17, 34, 15);
        ctx.strokeStyle = COL.cyan;
        ctx.lineWidth = 1;
        ctx.strokeRect(bx + 2.5, by + iconSize - 16.5, 33, 14);
        ctx.font = '900 13px "Courier New", Consolas, monospace';
        ctx.fillStyle = COL.cyan;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(badgeText, bx + 19, by + iconSize - 9);
      } else if (n.q) {
        ctx.fillStyle = COL.black;
        ctx.fillRect(bx + 2, by + iconSize - 17, 40, 15);
        ctx.font = '700 13px "Courier New", Consolas, monospace';
        ctx.fillStyle = n.q.color;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(n.q.label, bx + 22, by + iconSize - 9);
      }

      // Inventory count badge (top-right corner)
      if (invCount > 0 && !vm.garageFaceSpaceListing) {
        const badgeW = 30;
        const badgeH = 20;
        ctx.fillStyle = '#144a2a';
        ctx.fillRect(bx + iconSize - badgeW + 4, by - 6, badgeW, badgeH);
        ctx.strokeStyle = COL.green;
        ctx.lineWidth = 1.5;
        ctx.strokeRect(bx + iconSize - badgeW + 4, by - 6, badgeW, badgeH);
        ctx.font = '900 14px "Courier New", Consolas, monospace';
        ctx.fillStyle = COL.green;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(`+${invCount}`, bx + iconSize - badgeW * 0.5 + 4, by + 4);
      }

      // Compact label pill directly below the icon
      const lblW = GARAGE_RADIAL_SLOTS.length > 10 ? 86 : 98;
      const lblH = GARAGE_RADIAL_SLOTS.length > 10 ? 19 : 22;
      const lx = Math.round(n.x - lblW * 0.5);
      const ly = by + iconSize + 3;
      ctx.fillStyle = lit ? '#1d3c78' : '#0b1530';
      ctx.fillRect(lx, ly, lblW, lblH);
      ctx.strokeStyle = lit ? COL.gold : (n.isMissingReq ? COL.red : '#2d4c94');
      ctx.lineWidth = 1.5;
      ctx.strokeRect(lx + 0.5, ly + 0.5, lblW - 1, lblH - 1);

      ctx.font = FONT.SMALL;
      ctx.fillStyle = lit ? COL.gold : (n.isMissingReq ? '#ff8c8c' : '#dce8ff');
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(n.slot.short, n.x, ly + lblH * 0.5 + 0.5);

      // Register hover + click hitbox covering icon + label
      this._registerHit({
        id,
        x: Math.min(bx, lx) - 2,
        y: by - 4,
        w: Math.max(iconSize, lblW) + 4,
        h: iconSize + lblH + 10,
        onHover: () => vm.actions.hoverGarageSlot(n.slot.key),
        onClick: () => vm.actions.selectGarageSlot(n.slot.key),
      });
    });

    // Bottom-right button: BREAK DOWN (normal garage) or BUY RIG (FaceSpace view-only inspect)
    if (vm.pitQuestionsLeft !== null) {
      this._drawPill(ctx, x + w - 198, y + h - 42, 190, 34, `QUESTIONS LEFT: ${vm.pitQuestionsLeft}`, {
        bg: '#1c1808',
        border: COL.gold,
        color: COL.gold,
        font: FONT.SMALL,
      });
    } else if (!vm.garageViewOnly) {
      const bdW = 118;
      const bdH = 34;
      this._drawButton(ctx, {
        id: 'garage-breakdown-btn',
        x: x + w - bdW - 8,
        y: y + h - bdH - 8,
        w: bdW,
        h: bdH,
        label: 'BREAK DOWN',
        variant: 'secondary',
        font: FONT.SMALL,
        focusId,
        onClick: vm.actions.breakDownBuild,
      });
    } else if (vm.garageFaceSpaceListing) {
      const fpL = vm.garageFaceSpaceListing;
      const buyW = 168;
      const buyH = 34;
      this._drawButton(ctx, {
        id: 'garage-buyrig-btn',
        x: x + w - buyW - 8,
        y: y + h - buyH - 8,
        w: buyW,
        h: buyH,
        label: `BUY RIG ($${fpL.price.toLocaleString()})`,
        variant: 'gold',
        font: FONT.SMALL,
        focusId,
        onClick: vm.actions.buyInspectedFaceSpaceListing,
      });
    }
  }

  _drawGarageInspectorColumn(ctx, x, y, w, h, vm, focusId) {
    this._drawSubPanel(ctx, x, y, w, h, COL.panelBg, COL.frameInner);

    // Heading
    ctx.fillStyle = '#1b2f63';
    ctx.fillRect(x + 2, y + 2, w - 4, 32);
    ctx.fillStyle = '#2d4c94';
    ctx.fillRect(x + 2, y + 34, w - 4, 2);
    ctx.font = FONT.BODY;
    ctx.fillStyle = COL.gold;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';

    const slotMeta = ALL_SLOTS.find((s) => s.key === vm.selectedSlotKey) || ALL_SLOTS[0];
    const isReq = REQUIRED_SLOTS.some((r) => r.key === slotMeta.key);
    const isMulti = Boolean(slotMeta.multi);
    const titleMaxW = vm.garageInspectorLocked ? w - 102 : w - 24;
    const slotTag = isReq ? '[REQ]' : '[OPT]';
    ctx.fillText(
      this._fitText(ctx, `INSPECTOR: ${slotMeta.label} ${slotTag}`, titleMaxW),
      x + 12,
      y + 18
    );

    if (vm.garageInspectorLocked) {
      ctx.font = FONT.SMALL;
      ctx.fillStyle = COL.cyan;
      ctx.textAlign = 'right';
      ctx.fillText('[LOCKED]', x + w - 10, y + 18);
    }

    const { build } = vm.garageInfo;
    const installedParts = getInstalledPartsForSlot(build, slotMeta.key);
    const invParts = vm.getSlotInventory(slotMeta.key);
    const viewOnly = vm.garageViewOnly;
    const optionSlots = buildOptionSlotCount(build);

    // Scrollable region inside Inspector
    const clip = { x: x + 4, y: y + 38, w: w - 8, h: h - 42 };
    const innerW = clip.w - 12;
    const scrollTop = this.scrollOffsets.garageInspector || 0;

    ctx.save();
    ctx.beginPath();
    ctx.rect(clip.x, clip.y, clip.w, clip.h);
    ctx.clip();

    let curY = clip.y + 4 - scrollTop;
    const startY = curY;

    // 1. Currently Installed Card(s)
    ctx.font = FONT.SMALL;
    ctx.fillStyle = COL.cyan;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    const instHeader = isMulti
      ? `INSTALLED (${installedParts.length}/${optionSlots} OPTION SLOTS)`
      : 'INSTALLED';
    ctx.fillText(instHeader, clip.x + 4, curY);
    curY += 22;

    const hasSpaceToRemove = !vm.garageSpace || Boolean(vm.garageSpace.canRemovePart);

    if (installedParts.length > 0) {
      installedParts.forEach((inst, idx) => {
        const def = PARTS_CATALOG[inst.partId];
        if (!def) return;
        const q = QUALITIES[inst.quality] || QUALITIES.STANDARD;
        const complexityMult = (vm.user && Number(vm.user.complexityMultiplier)) || 1;
        const invForTools = [
          ...(vm.inventory || []),
          ...(vm.listedParts || []),
        ];
        const reqQs = previewGarageActionQuestions(def.complexity, 'remove', invForTools, complexityMult);
        const inPlacePlan = previewRepairQuestionsForPart({
          complexity: def.complexity,
          action: 'repair_installed',
          inventory: invForTools,
          complexityMultiplier: complexityMult,
          part: inst,
        });
        const cardH = viewOnly ? 104 : (inst.broken ? 198 : 154);
        // Scroll target for keyboard/gamepad focus: the whole card (plus the section header for the first card).
        const cardBounds = idx === 0 ? { y: curY - 22, h: cardH + 22 } : { y: curY, h: cardH };
        this._drawSubPanel(
          ctx,
          clip.x + 2,
          curY,
          innerW - 2,
          cardH,
          inst.broken ? '#361016' : COL.cardBg,
          inst.broken ? COL.red : q.color
        );

        this._drawPartIconBox(ctx, clip.x + 8, curY + 8, 52, def.id, inst.broken ? COL.red : q.color, vm.assets);

        const tx = clip.x + 68;
        const tw = innerW - 76;
        ctx.font = FONT.BODY;
        ctx.fillStyle = '#ffffff';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        ctx.fillText(this._fitText(ctx, def.name, tw), tx, curY + 6);

        ctx.font = FONT.SMALL;
        ctx.fillStyle = inst.broken ? COL.red : q.color;
        ctx.fillText(
          this._fitText(ctx, inst.broken ? `[${q.label}] • ${partDamageLabel(inst)}` : `[${q.label} QUALITY]`, tw),
          tx,
          curY + 30
        );

        ctx.fillStyle = '#a8c4e8';
        this._drawWrappedText(ctx, formatEffectsSummary(def.effects, inst.quality, def.weight, def.id), tx, curY + 52, tw, 20, 2);

        if (!viewOnly) {
          const hitched = vm.pitQuestionsLeft !== null && isTrailerDef(def);
          const removeLabel = hitched ? 'TRAILER STAYS HITCHED' : !hasSpaceToRemove
            ? 'NO ROOM TO REMOVE'
            : `REMOVE (${reqQs}Q CHECK)`;
          this._drawButton(ctx, {
            id: `garage-insp-remove-${idx}`,
            x: clip.x + 8,
            y: curY + 106,
            w: innerW - 14,
            h: DIM.TAB_H,
            label: removeLabel,
            disabled: hitched,
            variant: hasSpaceToRemove ? 'danger' : 'secondary',
            font: FONT.SMALL,
            focusId,
            clip,
            scrollKey: 'garageInspector',
            scrollBounds: cardBounds,
            onClick: () => vm.actions.removePart(slotMeta.key, inst.uid),
          });

          if (inst.broken) {
            this._drawButton(ctx, {
              id: `garage-insp-repair-${idx}`,
              x: clip.x + 8,
              y: curY + 150,
              w: innerW - 14,
              h: DIM.TAB_H,
              label: repairQuestionLabel(inPlacePlan, { inPlace: true }),
              variant: 'gold',
              font: FONT.SMALL,
              focusId,
              clip,
              scrollKey: 'garageInspector',
              scrollBounds: cardBounds,
              onClick: () => vm.actions.repairInstalledPart(slotMeta.key, inst.uid),
            });
          }
        }
        curY += cardH + 8;
      });
      curY += 2;
    } else {
      this._drawSubPanel(ctx, clip.x + 2, curY, innerW - 2, 50, '#091129', isReq ? COL.red : '#2d4c94');
      ctx.font = FONT.SMALL;
      ctx.fillStyle = isReq ? '#ff8c8c' : COL.textDim;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(
        this._fitText(
          ctx,
          isReq
            ? `MISSING REQ: ${slotMeta.label}`
            : (isMulti ? `No options installed (${optionSlots} slots).` : `Nothing installed in ${slotMeta.label}.`),
          innerW - 16
        ),
        clip.x + 10,
        curY + 25
      );
      curY += 60;
    }

    // 2. Compatible Inventory Parts
    ctx.font = FONT.SMALL;
    ctx.fillStyle = COL.gold;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(`COMPATIBLE INVENTORY (${invParts.length})`, clip.x + 4, curY);
    curY += 22;

    if (invParts.length === 0) {
      this._drawSubPanel(ctx, clip.x + 2, curY, innerW - 2, 74, '#091129', '#243659');
      ctx.font = FONT.SMALL;
      ctx.fillStyle = COL.textDim;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      this._drawWrappedText(
        ctx,
        vm.pitQuestionsLeft !== null
          ? 'No matching parts in your race inventory.'
          : 'No matching parts in inventory. Buy on Rainforest.com or strip a FaceSpace rig!',
        clip.x + 10,
        curY + 10,
        innerW - 20,
        20,
        3
      );
      curY += 82;
    } else {
      invParts.forEach((pInst, idx) => {
        const pDef = PARTS_CATALOG[pInst.partId];
        if (!pDef) return;
        const q = QUALITIES[pInst.quality] || QUALITIES.STANDARD;
        const cardH = viewOnly ? 104 : 154;
        const cardBounds = idx === 0 ? { y: curY - 22, h: cardH + 22 } : { y: curY, h: cardH };
        this._drawSubPanel(
          ctx,
          clip.x + 2,
          curY,
          innerW - 2,
          cardH,
          pInst.broken ? '#361016' : COL.cardBg,
          pInst.broken ? COL.red : '#5f86c9'
        );

        this._drawPartIconBox(ctx, clip.x + 8, curY + 8, 52, pDef.id, q.color, vm.assets);

        const tx = clip.x + 68;
        const tw = innerW - 76;
        ctx.font = FONT.BODY;
        ctx.fillStyle = '#ffffff';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        ctx.fillText(this._fitText(ctx, pDef.name, tw), tx, curY + 6);

        ctx.font = FONT.SMALL;
        ctx.fillStyle = pInst.broken ? COL.red : q.color;
        ctx.fillText(pInst.broken ? `[${q.label}] • ${partDamageLabel(pInst)}` : `[${q.label} QUALITY]`, tx, curY + 30);

        ctx.fillStyle = '#a8c4e8';
        this._drawWrappedText(ctx, formatEffectsSummary(pDef.effects, pInst.quality, pDef.weight, pDef.id), tx, curY + 52, tw, 20, 2);

        if (!viewOnly) {
          const complexityMult = (vm.user && Number(vm.user.complexityMultiplier)) || 1;
          const invForTools = [
            ...(vm.inventory || []),
            ...(vm.listedParts || []),
          ];
          if (pInst.broken) {
            const repairPlan = previewRepairQuestionsForPart({
              complexity: pDef.complexity,
              action: 'repair_inventory',
              inventory: invForTools,
              complexityMultiplier: complexityMult,
              part: pInst,
            });
            this._drawButton(ctx, {
              id: `garage-insp-inv-${idx}`,
              x: clip.x + 8,
              y: curY + 106,
              w: innerW - 14,
              h: DIM.TAB_H,
              label: repairQuestionLabel(repairPlan),
              variant: 'gold',
              font: FONT.SMALL,
              focusId,
              clip,
              scrollKey: 'garageInspector',
              scrollBounds: cardBounds,
              onClick: () => vm.actions.repairPart(pInst.uid),
            });
          } else {
            const installQs = previewGarageActionQuestions(
              pDef.complexity,
              'install',
              invForTools,
              complexityMult
            );
            const rules = checkPartInstall(pDef, build, pInst.quality);
            const blockedLabels = {
              OCCUPIED: 'REMOVE INSTALLED FIRST',
              DUPLICATE: 'ALREADY INSTALLED',
              OPTIONS_FULL: 'OPTION SLOTS FULL',
              TRAILER: 'ONE TRAILER ONLY',
            };
            this._drawButton(ctx, {
              id: `garage-insp-inv-${idx}`,
              x: clip.x + 8,
              y: curY + 106,
              w: innerW - 14,
              h: DIM.TAB_H,
              label: rules.ok
                ? `INSTALL (${installQs}Q CHECK)`
                : (blockedLabels[rules.code] || 'CANNOT INSTALL'),
              variant: 'secondary',
              disabled: !rules.ok,
              font: FONT.SMALL,
              focusId,
              clip,
              scrollKey: 'garageInspector',
              scrollBounds: cardBounds,
              onClick: () => vm.actions.installPart(slotMeta.key, pInst.uid),
            });
          }
        }
        curY += cardH + 8;
      });
    }

    ctx.restore();

    const contentH = curY - startY + 12;
    const maxScroll = Math.max(0, contentH - clip.h);
    if (this.scrollOffsets.garageInspector > maxScroll) {
      this.scrollOffsets.garageInspector = maxScroll;
    }
    this.scrollZones.push({ key: 'garageInspector', x: clip.x, y: clip.y, w: clip.w, h: clip.h, maxScroll });
    this._drawScrollbar(ctx, clip.x + clip.w - 8, clip.y, clip.h, this.scrollOffsets.garageInspector, contentH, clip.h);
  }

  // -------------------------------------------------------------------------
  // 6. FACEPLACE MARKETPLACE
  // -------------------------------------------------------------------------
  _renderFaceSpace(ctx, vm, focusId) {
    const fx = 6;
    const fy = 6;
    const fw = UI_W - 12;
    const fh = UI_H - 12;
    this._drawFrame(ctx, fx, fy, fw, fh);

    const topY = fy + 8;
    this._drawButton(ctx, {
      id: 'fp-back-btn',
      x: fx + 8,
      y: topY,
      w: 88,
      h: DIM.TAB_H,
      label: vm.backIsTow ? 'TOW HOME' : 'BACK',
      variant: 'danger',
      font: FONT.SMALL,
      focusId,
      onClick: vm.actions.closeShop,
    });
    this._drawPill(ctx, fx + 104, topY, 152, DIM.TAB_H, 'FACEPLACE', {
      bg: '#132544',
      border: '#4d94ff',
      color: '#9ecbff',
      font: FONT.BODY,
    });
    this._drawPill(ctx, fx + 264, topY, 134, DIM.TAB_H, `$${vm.money.toLocaleString()}`, {
      bg: '#0c2616',
      border: '#38d86b',
      color: COL.green,
      font: FONT.BODY,
    });
    const fpSp = vm.garageSpace;
    if (fpSp) {
      const canFitRig = fpSp.free >= CHASSIS_GARAGE_SPACE;
      this._drawPill(ctx, fx + 406, topY, 138, DIM.TAB_H, `${fpSp.bays}B ${fpSp.used}/${fpSp.capacity}`, {
        bg: canFitRig ? '#102240' : '#3a1a12',
        border: canFitRig ? '#5ca8e8' : COL.orange,
        color: canFitRig ? COL.cyan : '#ffb36b',
        font: FONT.SMALL,
      });
    }

    if (vm.fpNotice) {
      this._drawNoticeToast(ctx, vm.fpNotice, fx + 556, topY + 2, 280, 34);
    }

    // Header buttons right
    let rx = fx + fw - 8;
    rx -= 136;
    this._drawButton(ctx, {
      id: 'fp-head-1',
      x: rx,
      y: topY,
      w: 136,
      h: DIM.TAB_H,
      label: 'SELL ITEMS',
      variant: vm.fpActiveTab === 'SELL' ? 'active' : 'secondary',
      font: FONT.SMALL,
      focusId,
      onClick: () => vm.actions.setFpTab('SELL'),
    });
    rx -= 136 + 6;
    this._drawButton(ctx, {
      id: 'fp-head-0',
      x: rx,
      y: topY,
      w: 136,
      h: DIM.TAB_H,
      label: 'BUY BUILDS',
      variant: vm.fpActiveTab === 'BUY' ? 'active' : 'secondary',
      font: FONT.SMALL,
      focusId,
      onClick: () => vm.actions.setFpTab('BUY'),
    });

    ctx.fillStyle = '#2d4c94';
    ctx.fillRect(fx + 8, topY + DIM.TAB_H + 6, fw - 16, 2);

    // Scrollable 2-column grid
    const clip = { x: fx + 8, y: topY + DIM.TAB_H + 12, w: fw - 16, h: fh - (topY - fy) - DIM.TAB_H - 20 };
    const cols = 2;
    const gap = 10;
    const gridW = clip.w - 14;
    const cardW = Math.floor((gridW - gap) / cols);
    const scrollTop = this.scrollOffsets.facespace || 0;

    ctx.save();
    ctx.beginPath();
    ctx.rect(clip.x, clip.y, clip.w, clip.h);
    ctx.clip();

    let totalContentH = 0;

    if (vm.fpActiveTab === 'BUY') {
      const listings = vm.fpListings || [];
      if (listings.length === 0) {
        ctx.font = FONT.BODY;
        ctx.fillStyle = COL.textDim;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(
          'All builds sold! FaceSpace restocks when the day changes.',
          clip.x + clip.w * 0.5,
          clip.y + 80
        );
        totalContentH = 120;
      } else {
        const cardH = 192;
        listings.forEach((l, idx) => {
          const col = idx % cols;
          const row = Math.floor(idx / cols);
          const cx = clip.x + col * (cardW + gap);
          const cy = clip.y + 4 + row * (cardH + gap) - scrollTop;

          const colorIdx = getBuildColorIdx(l.build);
          const livery = LIVERY_COLORS[colorIdx] || LIVERY_COLORS[0];

          this._drawSubPanel(ctx, cx, cy, cardW, cardH, COL.cardBg, '#5f86c9');

          // Live 3/4 Chassis Preview box
          this._drawSubPanel(ctx, cx + 8, cy + 8, 96, 72, '#091129', livery.hex);
          vm.garage.drawChassisPreview(ctx, cx + 8, cy + 8, 96, 72, l.stats.body, colorIdx, l.stats.liftNorm);

          // Title + Price
          const ix = cx + 112;
          const iw = cardW - 120;
          ctx.font = FONT.HEAD;
          ctx.fillStyle = '#ffffff';
          ctx.textAlign = 'left';
          ctx.textBaseline = 'top';
          ctx.fillText(this._fitText(ctx, l.build.name, iw - 116), ix, cy + 8);

          ctx.font = FONT.HEAD;
          ctx.fillStyle = COL.green;
          ctx.textAlign = 'right';
          ctx.fillText(`$${l.price.toLocaleString()}`, cx + cardW - 10, cy + 8);

          // Meta
          ctx.font = FONT.SMALL;
          ctx.fillStyle = '#9bb6db';
          ctx.textAlign = 'left';
          const chQ = QUALITIES[l.build.chassisQuality || 'STANDARD'] || QUALITIES.STANDARD;
          const statusTxt = l.stats.isRaceReady ? 'COMPLETE' : `MISS ${l.stats.missingRequired.length}`;
          ctx.fillText(
            this._fitText(ctx, `${l.chassisName} (${chQ.label}) • ${CHASSIS_GARAGE_SPACE} SPACE • ${l.stats.totalWeight.toLocaleString()}/${l.stats.maxWeight.toLocaleString()} LBS`, iw),
            ix,
            cy + 36
          );

          const optParts = getInstalledPartsForSlot(l.build, 'options');
          const installedReqCount = REQUIRED_SLOTS.length - (l.stats.missingRequired ? l.stats.missingRequired.length : 0);
          ctx.fillStyle = l.stats.isRaceReady ? COL.green : '#ff8c8c';
          ctx.fillText(
            this._fitText(
              ctx,
              `${statusTxt} • ${installedReqCount}/${REQUIRED_SLOTS.length} REQ • ${optParts.length}/${buildOptionSlotCount(l.build)} OPT`,
              iw
            ),
            ix,
            cy + 58
          );

          // Part images row: all 10 required slots (quality border, or empty red box if missing) + installed options
          const partTiles = [];
          DISPLAY_REQUIRED_SLOTS.forEach((slot) => {
            const inst = getInstalledPartsForSlot(l.build, slot.key)[0] || null;
            partTiles.push({ inst, missing: !inst });
          });
          optParts.forEach((inst) => {
            partTiles.push({ inst, missing: false });
          });

          const boxSize = 44;
          const boxGap = 5;
          const maxBoxes = Math.max(1, Math.floor((cardW - 16 + boxGap) / (boxSize + boxGap)));
          const tilesY = cy + 88;
          const visibleCount = Math.min(partTiles.length, maxBoxes);

          for (let ti = 0; ti < visibleCount; ti++) {
            const px = cx + 8 + ti * (boxSize + boxGap);
            const isOverflow = ti === maxBoxes - 1 && partTiles.length > maxBoxes;
            if (isOverflow) {
              ctx.fillStyle = '#182d57';
              ctx.fillRect(px, tilesY, boxSize, boxSize);
              ctx.strokeStyle = COL.cyan;
              ctx.lineWidth = 2;
              ctx.strokeRect(px + 1, tilesY + 1, boxSize - 2, boxSize - 2);
              ctx.font = FONT.SMALL;
              ctx.fillStyle = COL.gold;
              ctx.textAlign = 'center';
              ctx.textBaseline = 'middle';
              ctx.fillText(`+${partTiles.length - (maxBoxes - 1)}`, px + boxSize * 0.5, tilesY + boxSize * 0.5 + 1);
            } else {
              const tile = partTiles[ti];
              if (tile.missing) {
                ctx.fillStyle = '#260c10';
                ctx.fillRect(px, tilesY, boxSize, boxSize);
                ctx.strokeStyle = COL.red;
                ctx.lineWidth = 2;
                ctx.strokeRect(px + 1, tilesY + 1, boxSize - 2, boxSize - 2);
              } else {
                const q = QUALITIES[tile.inst.quality] || QUALITIES.STANDARD;
                const borderCol = tile.inst.broken ? COL.red : q.color;
                this._drawPartIconBox(ctx, px, tilesY, boxSize, tile.inst.partId, borderCol, vm.assets);
              }
            }
          }

          // Inspect button (opens car in Garage view-only mode)
          this._drawButton(ctx, {
            id: `fp-grid-${idx}`,
            x: cx + 8,
            y: cy + cardH - 46,
            w: cardW - 16,
            h: DIM.TAB_H,
            label: 'INSPECT RIG',
            variant: 'secondary',
            font: FONT.BODY,
            focusId,
            clip,
            scrollKey: 'facespace',
            scrollBounds: { y: cy, h: cardH },
            onClick: () => vm.actions.inspectFaceSpaceListing(l),
          });
        });
        const rows = Math.ceil(listings.length / cols);
        totalContentH = rows * (cardH + gap) + 12;
      }
    } else {
      const items = [
        ...(vm.listedBuilds || []).map((b) => ({ kind: 'chassis', build: b, isListed: true })),
        ...(vm.bareBuilds || []).map((b) => ({ kind: 'chassis', build: b, isListed: false })),
        ...(vm.listedParts || []).map((p) => ({ kind: 'part', part: p, isListed: true })),
        ...(vm.inventory || []).map((p) => ({ kind: 'part', part: p, isListed: false })),
      ];
      if (items.length === 0) {
        ctx.font = FONT.BODY;
        ctx.fillStyle = COL.textDim;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(
          'No spare parts or bare chassis to sell. Remove parts or break down a build in the Garage first!',
          clip.x + clip.w * 0.5,
          clip.y + 80
        );
        totalContentH = 120;
      } else {
        const cardH = 160;
        items.forEach((entry, idx) => {
          const col = idx % cols;
          const row = Math.floor(idx / cols);
          const cx = clip.x + col * (cardW + gap);
          const cy = clip.y + 4 + row * (cardH + gap) - scrollTop;

          if (entry.kind === 'chassis') {
            const b = entry.build;
            const ch = CHASSIS_CATALOG[b.chassisId];
            if (!ch) return;
            const qId = b.chassisQuality || 'STANDARD';
            const q = QUALITIES[qId] || QUALITIES.STANDARD;
            const sellPrice = getFaceSpaceChassisSellPrice(b.chassisId, qId);
            const colorIdx = getBuildColorIdx(b);
            const livery = LIVERY_COLORS[colorIdx] || LIVERY_COLORS[0];
            const mustKeepLast = !entry.isListed && (vm.unlistedBuildCount || 0) <= 1;

            this._drawSubPanel(
              ctx,
              cx,
              cy,
              cardW,
              cardH,
              entry.isListed ? '#112a3d' : COL.cardBg,
              entry.isListed ? '#38d86b' : livery.hex
            );

            this._drawSubPanel(ctx, cx + 8, cy + 8, 84, 64, '#091129', livery.hex);
            vm.garage.drawChassisPreview(ctx, cx + 8, cy + 8, 84, 64, ch.body, colorIdx, 0);

            const ix = cx + 100;
            const iw = cardW - 108;
            ctx.font = FONT.HEAD;
            ctx.fillStyle = '#ffffff';
            ctx.textAlign = 'left';
            ctx.textBaseline = 'top';
            ctx.fillText(this._fitText(ctx, b.name || ch.name, iw - 104), ix, cy + 8);

            ctx.fillStyle = COL.green;
            ctx.textAlign = 'right';
            ctx.fillText(`+$${sellPrice}`, cx + cardW - 10, cy + 8);

            ctx.font = FONT.SMALL;
            ctx.fillStyle = q.color;
            ctx.textAlign = 'left';
            const flags = [
              `[${q.label}]`,
              'BARE CHASSIS',
              entry.isListed ? 'QUEUED • 50%/DAY' : null,
            ].filter(Boolean).join(' • ');
            ctx.fillText(this._fitText(ctx, flags, iw), ix, cy + 38);

            ctx.fillStyle = '#a8c4e8';
            ctx.fillText(
              this._fitText(ctx, `${ch.name} (${livery.name}) • FREES ${CHASSIS_GARAGE_SPACE} SPACE`, iw),
              ix,
              cy + 62
            );

            this._drawButton(ctx, {
              id: `fp-grid-${idx}`,
              x: cx + 8,
              y: cy + cardH - 46,
              w: cardW - 16,
              h: DIM.TAB_H,
              label: entry.isListed
                ? 'CANCEL CHASSIS LISTING'
                : (mustKeepLast ? 'KEEP AT LEAST 1 BUILD' : `LIST CHASSIS ON FACEPLACE (+$${sellPrice})`),
              variant: entry.isListed ? 'danger' : 'secondary',
              font: FONT.SMALL,
              disabled: mustKeepLast,
              focusId,
              clip,
              scrollKey: 'facespace',
              scrollBounds: { y: cy, h: cardH },
              onClick: () => (entry.isListed ? vm.actions.cancelBuildSale(b) : vm.actions.listBuildForSale(b)),
            });
            return;
          }

          const p = entry.part;
          const def = PARTS_CATALOG[p.partId];
          if (!def) return;
          const q = QUALITIES[p.quality] || QUALITIES.STANDARD;
          const sellPrice = getFaceSpaceSellPrice(p.partId, p.quality, p.broken);

          this._drawSubPanel(
            ctx,
            cx,
            cy,
            cardW,
            cardH,
            entry.isListed ? '#112a3d' : (p.broken ? '#361016' : COL.cardBg),
            entry.isListed ? '#38d86b' : (p.broken ? COL.red : '#5f86c9')
          );

          this._drawPartIconBox(ctx, cx + 8, cy + 8, 60, def.id, q.color, vm.assets);

          const ix = cx + 76;
          const iw = cardW - 84;
          ctx.font = FONT.HEAD;
          ctx.fillStyle = '#ffffff';
          ctx.textAlign = 'left';
          ctx.textBaseline = 'top';
          ctx.fillText(this._fitText(ctx, def.name, iw - 104), ix, cy + 8);

          ctx.fillStyle = COL.green;
          ctx.textAlign = 'right';
          ctx.fillText(`+$${sellPrice}`, cx + cardW - 10, cy + 8);

          ctx.font = FONT.SMALL;
          ctx.fillStyle = p.broken ? COL.red : q.color;
          ctx.textAlign = 'left';
          const flags = [
            `[${q.label}]`,
            def.slot === 'tool' ? 'TOOL' : null,
            p.broken ? partDamageLabel(p) : null,
            entry.isListed ? 'QUEUED • 50%/DAY' : null,
          ].filter(Boolean).join(' • ');
          ctx.fillText(this._fitText(ctx, flags, iw), ix, cy + 38);

          ctx.fillStyle = '#a8c4e8';
          const summary = def.slot === 'tool'
            ? getToolEffectLabel(def)
            : formatEffectsSummary(def.effects, p.quality, def.weight, def.id);
          ctx.fillText(this._fitText(ctx, summary, iw), ix, cy + 62);

          this._drawButton(ctx, {
            id: `fp-grid-${idx}`,
            x: cx + 8,
            y: cy + cardH - 46,
            w: cardW - 16,
            h: DIM.TAB_H,
            label: entry.isListed
              ? 'CANCEL LISTING'
              : (def.slot === 'tool'
                ? `LIST TOOL ON FACEPLACE (+$${sellPrice})`
                : `LIST ON FACEPLACE (+$${sellPrice})`),
            variant: entry.isListed ? 'danger' : 'secondary',
            font: FONT.SMALL,
            focusId,
            clip,
            scrollKey: 'facespace',
            scrollBounds: { y: cy, h: cardH },
            onClick: () => (entry.isListed ? vm.actions.cancelPartSale(p, def) : vm.actions.listPartForSale(p, def)),
          });
        });
        const rows = Math.ceil(items.length / cols);
        totalContentH = rows * (cardH + gap) + 12;
      }
    }

    ctx.restore();

    const maxScroll = Math.max(0, totalContentH - clip.h);
    if (this.scrollOffsets.facespace > maxScroll) this.scrollOffsets.facespace = maxScroll;
    this.scrollZones.push({ key: 'facespace', x: clip.x, y: clip.y, w: clip.w, h: clip.h, maxScroll });
    this._drawScrollbar(ctx, clip.x + clip.w - 8, clip.y, clip.h, this.scrollOffsets.facespace, totalContentH, clip.h);
  }

  // -------------------------------------------------------------------------
  // 7. RAINFOREST.COM MARKETPLACE
  // -------------------------------------------------------------------------
  _renderRainforest(ctx, vm, focusId) {
    const fx = 6;
    const fy = 6;
    const fw = UI_W - 12;
    const fh = UI_H - 12;
    this._drawFrame(ctx, fx, fy, fw, fh);

    const topY = fy + 8;
    this._drawButton(ctx, {
      id: 'rf-back-btn',
      x: fx + 8,
      y: topY,
      w: 88,
      h: DIM.TAB_H,
      label: vm.backIsTow ? 'TOW HOME' : 'BACK',
      variant: 'danger',
      font: FONT.SMALL,
      focusId,
      onClick: vm.actions.closeShop,
    });
    const shopTitle = (vm.shopProfile && vm.shopProfile.title) || 'RAINFOREST.COM';
    this._drawPill(ctx, fx + 104, topY, 280, DIM.TAB_H, shopTitle, {
      bg: '#2b1f0d',
      border: COL.orange,
      color: '#ffd175',
      font: FONT.BODY,
    });
    this._drawPill(ctx, fx + fw - 150, topY, 134, DIM.TAB_H, `$${vm.money.toLocaleString()}`, {
      bg: '#0c2616',
      border: '#38d86b',
      color: COL.green,
      font: FONT.BODY,
    });

    if (vm.rfNotice) {
      this._drawNoticeToast(ctx, vm.rfNotice, fx + 400, topY + 2, 680, 34);
    }

    const pending = Array.isArray(vm.pendingShipments) ? vm.pendingShipments : [];
    if (pending.length > 0 && !vm.rfNotice) {
      const first = pending[0];
      const mon = ['', 'JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'][first.arriveMonth] || '???';
      const label = pending.length === 1
        ? `1 ORDER IN TRANSIT · ARRIVES ${mon} ${first.arriveDay} 12PM`
        : `${pending.length} ORDERS IN TRANSIT · NEXT ${mon} ${first.arriveDay} 12PM`;
      this._drawNoticeToast(ctx, label, fx + 400, topY + 2, 680, 34);
    }

    // Subbar: Individual Slot & Category Tabs
    const subY = topY + DIM.TAB_H + 8;
    const shopCats = SHOP_CATEGORIES;
    const catCount = shopCats.length;
    const catGap = 4;
    const availW = fw - 16;
    const cw = Math.floor((availW - catGap * (catCount - 1)) / catCount);
    let cx = fx + 8;
    shopCats.forEach((cat, idx) => {
      const btnW = idx === catCount - 1 ? (fx + fw - 8 - cx) : cw;
      this._drawButton(ctx, {
        id: `rf-cat-${idx}`,
        x: cx,
        y: subY,
        w: btnW,
        h: DIM.TAB_H,
        label: cat.label,
        variant: vm.rfCategory === cat.id ? 'active' : 'secondary',
        font: FONT.SMALL,
        focusId,
        onClick: () => vm.actions.setRfCategory(cat.id),
      });
      cx += btnW + catGap;
    });

    // Build filtered catalog list (slot-sorted parts and tools)
    const items = listShopItems(vm.rfCategory, vm.shopProfile);
    const activeCatMeta = shopCats.find((c) => c.id === vm.rfCategory) || shopCats[0];
    const priceMult = vm.shopProfile && vm.shopProfile.priceMult ? vm.shopProfile.priceMult : 1;

    // Slim info strip below tabs: active category count (left) + garage space (center) + quality scaling (right)
    const infoY = subY + DIM.TAB_H + 6;
    ctx.font = FONT.SMALL;
    ctx.fillStyle = COL.cyan;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(
      `${activeCatMeta.label} (${items.length} ITEM${items.length === 1 ? '' : 'S'})`,
      fx + 12,
      infoY + 10
    );

    const rfSp = vm.garageSpace;
    if (rfSp) {
      ctx.fillStyle = rfSp.used >= rfSp.capacity ? COL.orange : '#b8dcff';
      ctx.textAlign = 'center';
      ctx.fillText(
        `GARAGE: ${rfSp.used}/${rfSp.capacity} PARTS (${rfSp.bays} BAY${rfSp.bays === 1 ? '' : 'S'} • ${rfSp.free} FREE)`,
        fx + fw * 0.5,
        infoY + 10
      );
    }

    ctx.fillStyle = COL.gold;
    ctx.textAlign = 'right';
    ctx.fillText(
      vm.shopProfile && vm.shopProfile.instant
        ? `IN STOCK • ${Math.round(priceMult * 100)}% PRICE`
        : `2-DAY SHIPPING • LOW + STD`,
      fx + fw - 12,
      infoY + 10
    );

    const divY = infoY + 22;
    ctx.fillStyle = '#2d4c94';
    ctx.fillRect(fx + 8, divY, fw - 16, 2);

    // Scrollable 2-column grid
    const clip = { x: fx + 8, y: divY + 6, w: fw - 16, h: fh - (divY - fy) - 14 };
    const cols = 2;
    const gap = 10;
    const gridW = clip.w - 14;
    const cardW = Math.floor((gridW - gap) / cols);
    const cardH = 166;
    const scrollTop = this.scrollOffsets.rainforest || 0;

    ctx.save();
    ctx.beginPath();
    ctx.rect(clip.x, clip.y, clip.w, clip.h);
    ctx.clip();

    items.forEach((item, idx) => {
      const qObj = QUALITIES[item.qualityId || 'STANDARD'] || QUALITIES.STANDARD;
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      const bx = clip.x + col * (cardW + gap);
      const by = clip.y + 4 + row * (cardH + gap) - scrollTop;

      if (by + cardH < clip.y - 20 || by > clip.y + clip.h + 20) {
        // Still register hit for gamepad navigation!
        this._registerHit({
          id: `rf-grid-${idx}`,
          x: bx + 8,
          y: by + cardH - 46,
          w: cardW - 16,
          h: DIM.TAB_H,
          clip,
          scrollKey: 'rainforest',
          scrollBounds: { y: by, h: cardH },
          onClick: () => (
            item.kind === 'tool'
              ? vm.actions.buyRfTool(item.data)
              : vm.actions.buyRfPart(item.data, item.qualityId)
          ),
        });
        return;
      }

      this._drawSubPanel(ctx, bx, by, cardW, cardH, COL.cardBg, item.kind === 'tool' ? COL.gold : '#5f86c9');

      if (item.kind === 'tool') {
        const tool = item.data;
        const sp = vm.garageSpace || { bays: 1, used: 0, capacity: GARAGE_BAY_CAPACITY };
        const atMaxBays = tool.id === 'garage_bay' && sp.bays >= MAX_GARAGE_BAYS;
        const price = getRainforestToolPrice(tool, sp.bays);

        // Procedural 16-bit Garage Bay Icon Box
        this._drawSubPanel(ctx, bx + 8, by + 8, 66, 66, '#091129', COL.gold);
        ctx.save();
        ctx.strokeStyle = COL.gold;
        ctx.fillStyle = '#1b2f63';
        ctx.lineWidth = 2;
        // Garage roof
        ctx.beginPath();
        ctx.moveTo(bx + 15, by + 32);
        ctx.lineTo(bx + 41, by + 16);
        ctx.lineTo(bx + 67, by + 32);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        // Garage bay walls & open door
        ctx.fillStyle = '#14223b';
        ctx.fillRect(bx + 19, by + 32, 44, 34);
        ctx.strokeRect(bx + 19, by + 32, 44, 34);
        ctx.fillStyle = '#070d1e';
        ctx.fillRect(bx + 26, by + 40, 30, 26);
        // "+1" badge inside bay
        ctx.font = FONT.SMALL;
        ctx.fillStyle = COL.green;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('+1B', bx + 41, by + 54);
        ctx.restore();

        const ix = bx + 82;
        const iw = cardW - 90;
        ctx.font = FONT.HEAD;
        ctx.fillStyle = '#ffffff';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        ctx.fillText(this._fitText(ctx, `${tool.name} UPGRADE`, iw - 120), ix, by + 8);

        ctx.fillStyle = atMaxBays ? COL.textDim : COL.green;
        ctx.textAlign = 'right';
        ctx.fillText(atMaxBays ? 'MAXED' : `$${price.toLocaleString()}`, bx + cardW - 10, by + 8);

        ctx.font = FONT.SMALL;
        ctx.fillStyle = atMaxBays ? COL.textDim : COL.gold;
        ctx.textAlign = 'left';
        ctx.fillText(
          this._fitText(ctx, `TOOL • +1 BAY (+${GARAGE_BAY_CAPACITY} PARTS) • OWNED: ${sp.bays}/${MAX_GARAGE_BAYS} BAYS`, iw),
          ix,
          by + 38
        );

        ctx.fillStyle = '#a8c4e8';
        this._drawWrappedText(
          ctx,
          `${tool.description} Current garage: ${sp.used}/${sp.capacity} parts used.`,
          ix,
          by + 62,
          iw,
          20,
          2
        );

        this._drawButton(ctx, {
          id: `rf-grid-${idx}`,
          x: bx + 8,
          y: by + cardH - 46,
          w: cardW - 16,
          h: DIM.TAB_H,
          label: atMaxBays ? `MAX BAYS REACHED (${MAX_GARAGE_BAYS}/${MAX_GARAGE_BAYS})` : `BUY ${tool.name} ($${price.toLocaleString()})`,
          variant: 'secondary',
          disabled: atMaxBays,
          font: FONT.SMALL,
          focusId,
          clip,
          scrollKey: 'rainforest',
          scrollBounds: { y: by, h: cardH },
          onClick: () => vm.actions.buyRfTool(tool),
        });
      } else {
        const part = item.data;
        const qId = item.qualityId || 'STANDARD';
        const price = Math.max(10, Math.round(getRainforestPrice(part.baseCost, qId) * priceMult / 10) * 10);
        const isTool = part.slot === 'tool';
        const complexityMult = (vm.user && Number(vm.user.complexityMultiplier)) || 1;
        const reqQs = getRequiredQuestions(part.complexity, false, false, complexityMult);

        this._drawPartIconBox(ctx, bx + 8, by + 8, 66, part.id, qObj.color, vm.assets);

        const ix = bx + 82;
        const iw = cardW - 90;
        ctx.font = FONT.HEAD;
        ctx.fillStyle = '#ffffff';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        ctx.fillText(this._fitText(ctx, part.name, iw - 110), ix, by + 8);

        ctx.fillStyle = COL.green;
        ctx.textAlign = 'right';
        ctx.fillText(`$${price.toLocaleString()}`, bx + cardW - 10, by + 8);

        ctx.font = FONT.SMALL;
        ctx.fillStyle = qObj.color;
        ctx.textAlign = 'left';
        ctx.fillText(
          this._fitText(
            ctx,
            isTool
              ? `TOOL • ${qObj.label} • ${PART_GARAGE_SPACE} SPACE • INVENTORY`
              : `${part.required ? 'REQ' : 'OPT'} • ${qObj.label} • ${PART_GARAGE_SPACE} SPACE • ${reqQs}Q CHECK`,
            iw
          ),
          ix,
          by + 38
        );

        ctx.fillStyle = '#a8c4e8';
        this._drawWrappedText(ctx, formatEffectsSummary(part.effects, item.qualityId || 'STANDARD', part.weight, part.id), ix, by + 62, iw, 20, 2);

        this._drawButton(ctx, {
          id: `rf-grid-${idx}`,
          x: bx + 8,
          y: by + cardH - 46,
          w: cardW - 16,
          h: DIM.TAB_H,
          label: isTool
            ? `BUY TOOL ($${price.toLocaleString()})`
            : `BUY PART ($${price.toLocaleString()})`,
          variant: 'secondary',
          font: FONT.SMALL,
          focusId,
          clip,
          scrollKey: 'rainforest',
          scrollBounds: { y: by, h: cardH },
          onClick: () => vm.actions.buyRfPart(part, item.qualityId),
        });
      }
    });

    ctx.restore();

    const rows = Math.ceil(items.length / cols);
    const totalContentH = rows * (cardH + gap) + 12;
    const maxScroll = Math.max(0, totalContentH - clip.h);
    if (this.scrollOffsets.rainforest > maxScroll) this.scrollOffsets.rainforest = maxScroll;
    this.scrollZones.push({ key: 'rainforest', x: clip.x, y: clip.y, w: clip.w, h: clip.h, maxScroll });
    this._drawScrollbar(ctx, clip.x + clip.w - 8, clip.y, clip.h, this.scrollOffsets.rainforest, totalContentH, clip.h);
  }

  // -------------------------------------------------------------------------
  // 7B. LEDGER (Office): category chips, totals (left 1/3), line items (right 2/3)
  // -------------------------------------------------------------------------
  _renderLedger(ctx, vm, focusId) {
    const view = vm.ledgerView || {
      chips: [], totals: { net: 0, grossIn: 0, out: 0, perCategory: [] }, rows: [], loading: true, error: '',
    };
    const fx = 6;
    const fy = 6;
    const fw = UI_W - 12;
    const fh = UI_H - 12;
    this._drawFrame(ctx, fx, fy, fw, fh);

    // Top bar
    const topY = fy + 8;
    this._drawButton(ctx, {
      id: 'ledger-back-btn',
      x: fx + 8,
      y: topY,
      w: 88,
      h: DIM.TAB_H,
      label: 'BACK',
      variant: 'danger',
      font: FONT.SMALL,
      focusId,
      onClick: vm.actions.closeLedger,
    });
    this._drawPill(ctx, fx + 104, topY, 220, DIM.TAB_H, 'LEDGER', {
      bg: '#1c1808', border: COL.gold, color: COL.gold, font: FONT.BODY,
    });
    if (vm.careerClock) {
      this._drawPill(ctx, fx + fw - 400, topY, 230, DIM.TAB_H, vm.careerClock, {
        bg: '#0c1633', border: '#2d4c94', color: COL.cyan, font: FONT.SMALL,
      });
    }
    this._drawPill(ctx, fx + fw - 150, topY, 134, DIM.TAB_H, `$${(Number(vm.money) || 0).toLocaleString()}`, {
      bg: '#0c2616', border: '#38d86b', color: COL.green, font: FONT.BODY,
    });

    // Category chips (toggle on/off)
    const chipY = topY + DIM.TAB_H + 8;
    const chips = view.chips || [];
    const chipGap = 4;
    const availW = fw - 16;
    const chipW = chips.length ? Math.floor((availW - chipGap * (chips.length - 1)) / chips.length) : availW;
    let cx = fx + 8;
    chips.forEach((chip, idx) => {
      const w = idx === chips.length - 1 ? (fx + fw - 8 - cx) : chipW;
      this._drawButton(ctx, {
        id: `ledger-chip-${idx}`,
        x: cx,
        y: chipY,
        w,
        h: DIM.TAB_H,
        label: chip.label,
        variant: chip.active ? 'active' : 'secondary',
        font: FONT.SMALL,
        swatchColor: chip.id === 'ALL' ? null : (chip.active ? chip.color : '#3a4660'),
        focusId,
        onClick: () => vm.actions.toggleLedgerChip(idx),
      });
      cx += w + chipGap;
    });

    const bodyY = chipY + DIM.TAB_H + 10;
    const bodyH = fy + fh - 10 - bodyY;
    const leftW = Math.floor((fw - 16 - 10) / 3);
    const leftX = fx + 8;
    const rightX = leftX + leftW + 10;
    const rightW = fx + fw - 8 - rightX;
    const totals = view.totals || { net: 0, grossIn: 0, out: 0, perCategory: [] };
    const money = (n) => `$${Math.abs(Math.round(Number(n) || 0)).toLocaleString()}`;
    const signed = (n) => `${n < 0 ? '-' : n > 0 ? '+' : ''}${money(n)}`;

    // ---- Left third: totals for selected categories
    this._drawSubPanel(ctx, leftX, bodyY, leftW, bodyH, COL.panelBg, COL.frameInner);
    const lx = leftX + 16;
    const lr = leftX + leftW - 16;
    let ly = bodyY + 14;
    ctx.textBaseline = 'top';
    ctx.textAlign = 'left';
    ctx.font = FONT.SMALL;
    ctx.fillStyle = COL.textDim;
    ctx.fillText('NET TOTAL', lx, ly);
    ly += 22;
    ctx.font = FONT.TITLE;
    ctx.fillStyle = totals.net < 0 ? COL.red : COL.green;
    ctx.fillText(this._fitText(ctx, signed(totals.net), leftW - 32), lx, ly);
    ly += 54;

    const statLine = (label, value, color) => {
      ctx.font = FONT.BODY;
      ctx.textAlign = 'left';
      ctx.fillStyle = COL.text;
      ctx.fillText(label, lx, ly);
      ctx.textAlign = 'right';
      ctx.fillStyle = color;
      ctx.fillText(value, lr, ly);
      ly += 30;
    };
    statLine('GROSS IN', `+${money(totals.grossIn)}`, COL.green);
    statLine('OUT', `-${money(totals.out)}`, COL.orange);

    ly += 4;
    ctx.fillStyle = '#2d4c94';
    ctx.fillRect(lx, ly, lr - lx, 2);
    ly += 12;

    ctx.font = FONT.SMALL;
    ctx.textAlign = 'left';
    ctx.fillStyle = COL.textDim;
    ctx.fillText('BY CATEGORY', lx, ly);
    ly += 24;
    const cats = totals.perCategory || [];
    if (!cats.length) {
      ctx.fillStyle = COL.textDim;
      ctx.fillText('NO CATEGORIES SELECTED', lx, ly);
    }
    for (const c of cats) {
      if (ly + 40 > bodyY + bodyH) break;
      ctx.fillStyle = c.color;
      ctx.fillRect(lx, ly + 3, 10, 10);
      ctx.font = FONT.SMALL;
      ctx.textAlign = 'left';
      ctx.fillStyle = COL.text;
      ctx.fillText(`${c.label}`, lx + 16, ly);
      ctx.fillStyle = COL.textDim;
      ctx.fillText(`${c.count} ITEM${c.count === 1 ? '' : 'S'}`, lx + 16, ly + 18);
      ctx.textAlign = 'right';
      ctx.fillStyle = c.net < 0 ? COL.orange : c.net > 0 ? COL.green : COL.textDim;
      ctx.fillText(signed(c.net), lr, ly + 8);
      ly += 42;
    }

    // ---- Right two-thirds: line items
    this._drawSubPanel(ctx, rightX, bodyY, rightW, bodyH, COL.panelBg, COL.frameInner);
    const colDate = rightX + 14;
    const colDesc = rightX + 190;
    const colAmt = rightX + rightW - 24;
    const colCat = colAmt - 260;
    const headY = bodyY + 8;
    ctx.font = FONT.SMALL;
    ctx.textBaseline = 'middle';
    ctx.fillStyle = COL.gold;
    ctx.textAlign = 'left';
    ctx.fillText('DATE', colDate, headY + 12);
    ctx.fillText('DESCRIPTION', colDesc, headY + 12);
    ctx.fillText('CATEGORY', colCat, headY + 12);
    ctx.textAlign = 'right';
    ctx.fillText('AMOUNT', colAmt, headY + 12);
    ctx.fillStyle = '#2d4c94';
    ctx.fillRect(rightX + 8, headY + 28, rightW - 16, 2);

    const clip = { x: rightX + 6, y: headY + 34, w: rightW - 12, h: bodyY + bodyH - (headY + 34) - 6 };
    const rows = view.rows || [];
    const rowH = 38;
    const scrollTop = this.scrollOffsets.ledger || 0;

    if (rows.length === 0) {
      ctx.font = FONT.BODY;
      ctx.textAlign = 'center';
      ctx.fillStyle = view.error ? COL.red : COL.textDim;
      const msg = view.error
        ? view.error
        : view.loading
          ? 'LOADING...'
          : (cats.length ? 'NO TRANSACTIONS' : 'SELECT A CATEGORY ABOVE');
      ctx.fillText(this._fitText(ctx, msg, clip.w - 24), clip.x + clip.w * 0.5, clip.y + 60);
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(clip.x, clip.y, clip.w, clip.h);
    ctx.clip();
    const descMaxW = colCat - colDesc - 12;
    rows.forEach((row, idx) => {
      const id = `ledger-row-${idx}`;
      const ry = clip.y + idx * rowH - scrollTop;
      this._registerHit({
        id,
        x: clip.x,
        y: ry,
        w: clip.w - 10,
        h: rowH - 2,
        clip,
        scrollKey: 'ledger',
        onClick: () => vm.actions.focusLedgerRow(idx),
      });
      if (ry + rowH < clip.y || ry > clip.y + clip.h) return;

      const focused = this._isFocused(id, focusId);
      const hovered = this._isHovered(id);
      ctx.fillStyle = focused ? '#24407e' : hovered ? '#1b3063' : (idx % 2 === 0 ? '#101d42' : '#0c1633');
      ctx.fillRect(clip.x, ry, clip.w - 10, rowH - 2);
      if (focused) {
        ctx.strokeStyle = COL.gold;
        ctx.lineWidth = 2;
        ctx.strokeRect(clip.x + 1, ry + 1, clip.w - 12, rowH - 4);
      }
      // Category color stripe
      ctx.fillStyle = row.color;
      ctx.fillRect(clip.x + 2, ry + 4, 4, rowH - 10);

      const cy = ry + rowH * 0.5;
      ctx.textBaseline = 'middle';
      ctx.font = FONT.SMALL;
      ctx.textAlign = 'left';
      ctx.fillStyle = COL.textDim;
      ctx.fillText(row.date, colDate, cy);
      ctx.fillStyle = COL.text;
      ctx.fillText(this._fitText(ctx, row.label, descMaxW), colDesc, cy);
      ctx.fillStyle = row.color;
      ctx.fillText(this._fitText(ctx, row.categoryLabel, 120), colCat, cy);
      ctx.font = FONT.BODY;
      ctx.textAlign = 'right';
      ctx.fillStyle = row.amount < 0 ? COL.orange : row.amount > 0 ? COL.green : COL.textDim;
      ctx.fillText(row.amountText, colAmt, cy);
    });
    ctx.restore();

    const contentH = rows.length * rowH + (view.truncated ? 30 : 4);
    if (view.truncated && rows.length) {
      const ty = clip.y + rows.length * rowH - scrollTop + 6;
      if (ty > clip.y && ty < clip.y + clip.h) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(clip.x, clip.y, clip.w, clip.h);
        ctx.clip();
        ctx.font = FONT.SMALL;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillStyle = COL.textDim;
        ctx.fillText(`SHOWING NEWEST ${rows.length} OF ${view.totalCount} ENTRIES`, clip.x + clip.w * 0.5, ty);
        ctx.restore();
      }
    }
    const maxScroll = Math.max(0, contentH - clip.h);
    if ((this.scrollOffsets.ledger || 0) > maxScroll) this.scrollOffsets.ledger = maxScroll;
    this.scrollZones.push({ key: 'ledger', x: clip.x, y: clip.y, w: clip.w, h: clip.h, maxScroll });
    this._drawScrollbar(ctx, clip.x + clip.w - 8, clip.y, clip.h, this.scrollOffsets.ledger || 0, contentH, clip.h);
  }

  // -------------------------------------------------------------------------
  // TROPHY ROOM (Office): cup trophies, career stats, contest win history
  // -------------------------------------------------------------------------
  _renderTrophyRoom(ctx, vm, focusId) {
    const view = vm.trophyRoomView || { cups: [], stats: [], rows: [], loading: true, error: '' };
    const fx = 6;
    const fy = 6;
    const fw = UI_W - 12;
    const fh = UI_H - 12;
    this._drawFrame(ctx, fx, fy, fw, fh);

    // Top bar
    const topY = fy + 8;
    this._drawButton(ctx, {
      id: 'trophy-back-btn',
      x: fx + 8,
      y: topY,
      w: 88,
      h: DIM.TAB_H,
      label: 'BACK',
      variant: 'danger',
      font: FONT.SMALL,
      focusId,
      onClick: vm.actions.closeTrophyRoom,
    });
    this._drawPill(ctx, fx + 104, topY, 260, DIM.TAB_H, 'TROPHY ROOM', {
      bg: '#1c1808', border: COL.gold, color: COL.gold, font: FONT.BODY,
    });
    if (vm.careerClock) {
      this._drawPill(ctx, fx + fw - 246, topY, 230, DIM.TAB_H, vm.careerClock, {
        bg: '#0c1633', border: '#2d4c94', color: COL.cyan, font: FONT.SMALL,
      });
    }

    const innerX = fx + 8;
    const innerW = fw - 16;
    const gap = 10;

    // ---- Row 1: one column per cup (name, icon, trophy)
    const cupY = topY + DIM.TAB_H + 8;
    const cupH = 204;
    const cups = view.cups || [];
    const cupW = cups.length ? Math.floor((innerW - gap * (cups.length - 1)) / cups.length) : innerW;
    cups.forEach((entry, idx) => {
      const { cup } = entry;
      const bx = innerX + idx * (cupW + gap);
      const bw = idx === cups.length - 1 ? (innerX + innerW - bx) : cupW;
      this._drawSubPanel(ctx, bx, cupY, bw, cupH, entry.won ? '#101d42' : COL.panelBg, entry.won ? cup.color : COL.frameInner);

      // Header: cup icon + name
      const symSize = 30;
      const nameX = bx + 18 + symSize + 12;
      this._drawCupSymbol(ctx, bx + 18 + symSize * 0.5, cupY + 28, symSize, cup);
      ctx.font = FONT.BODY; // HEAD cuts off "BLACK DIAMOND CUP" at four columns
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      const nameTxt = this._fitText(ctx, cup.name, bx + bw - 14 - nameX);
      ctx.fillStyle = COL.black;
      ctx.fillText(nameTxt, nameX + 2, cupY + 30);
      ctx.fillStyle = entry.won ? cup.color : COL.textDim;
      ctx.fillText(nameTxt, nameX, cupY + 28);

      // Trophy (dim silhouette until earned)
      const img = this._classTrophyImgs && this._classTrophyImgs[entry.metal];
      const th = 112;
      const ty = cupY + 54;
      const tcx = bx + bw * 0.5;
      ctx.fillStyle = entry.won ? '#1b3063' : '#0a1229';
      ctx.fillRect(Math.round(tcx - 56), ty + th - 4, 112, 8);
      if (img && img.complete && img.naturalWidth) {
        const tw = Math.round((img.naturalWidth / img.naturalHeight) * th);
        ctx.save();
        ctx.imageSmoothingEnabled = false;
        ctx.globalAlpha = entry.won ? 1 : 0.16;
        ctx.drawImage(img, Math.round(tcx - tw * 0.5), ty, tw, th);
        ctx.restore();
      }
      if (!entry.won) {
        ctx.font = FONT.BODY;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = COL.black;
        ctx.fillText('NOT WON YET', tcx + 2, ty + th * 0.5 + 2);
        ctx.fillStyle = COL.textDim;
        ctx.fillText('NOT WON YET', tcx, ty + th * 0.5);
      }

      // Tournament wins by class
      ctx.font = FONT.SMALL;
      ctx.textBaseline = 'middle';
      const parts = (entry.classes || []).map((c) => ({ text: `${c.label} x${c.count}`, color: c.count > 0 ? c.color : '#4a5878' }));
      const sep = 22;
      const widths = parts.map((pt) => ctx.measureText(pt.text).width);
      const total = widths.reduce((a, b) => a + b, 0) + sep * Math.max(0, parts.length - 1);
      let px = tcx - total * 0.5;
      ctx.textAlign = 'left';
      parts.forEach((pt, i) => {
        ctx.fillStyle = pt.color;
        ctx.fillText(pt.text, px, cupY + cupH - 18);
        px += widths[i] + sep;
      });
    });

    // ---- Row 2: stat tiles
    const statY = cupY + cupH + gap;
    const statH = 84;
    const stats = view.stats || [];
    const statW = stats.length ? Math.floor((innerW - gap * (stats.length - 1)) / stats.length) : innerW;
    stats.forEach((st, idx) => {
      const sx = innerX + idx * (statW + gap);
      const sw = idx === stats.length - 1 ? (innerX + innerW - sx) : statW;
      this._drawSubPanel(ctx, sx, statY, sw, statH, COL.panelBg, COL.frameInner);
      const scx = sx + sw * 0.5;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = FONT.TITLE;
      const valTxt = view.loading && !view.error && !st.value ? '…' : st.value.toLocaleString();
      ctx.fillStyle = COL.black;
      ctx.fillText(valTxt, scx + 2, statY + 32);
      ctx.fillStyle = st.value > 0 ? COL.gold : COL.textDim;
      ctx.fillText(valTxt, scx, statY + 30);
      ctx.font = FONT.SMALL;
      ctx.fillStyle = COL.text;
      ctx.fillText(this._fitText(ctx, st.label, sw - 16), scx, statY + 66);
    });

    // ---- Row 3: contest wins, newest first
    const listY = statY + statH + gap;
    const listH = fy + fh - 10 - listY;
    this._drawSubPanel(ctx, innerX, listY, innerW, listH, COL.panelBg, COL.frameInner);
    const colDate = innerX + 18;
    const colCup = innerX + 190;
    const colTrack = innerX + 470;
    const colPrize = innerX + innerW - 28;
    const colClass = colPrize - 260;
    const headY = listY + 8;
    ctx.font = FONT.SMALL;
    ctx.textBaseline = 'middle';
    ctx.fillStyle = COL.gold;
    ctx.textAlign = 'left';
    ctx.fillText('CONTEST WINS', colDate, headY + 12);
    ctx.fillText('CUP', colCup, headY + 12);
    ctx.fillText('TRACK', colTrack, headY + 12);
    ctx.fillText('CLASS', colClass, headY + 12);
    ctx.textAlign = 'right';
    ctx.fillText('PRIZE', colPrize, headY + 12);
    ctx.fillStyle = '#2d4c94';
    ctx.fillRect(innerX + 8, headY + 28, innerW - 16, 2);

    const clip = { x: innerX + 6, y: headY + 34, w: innerW - 12, h: listY + listH - (headY + 34) - 6 };
    const rows = view.rows || [];
    const rowH = 38;
    const scrollTop = this.scrollOffsets.trophyRoom || 0;

    if (rows.length === 0) {
      ctx.font = FONT.BODY;
      ctx.textAlign = 'center';
      ctx.fillStyle = view.error ? COL.red : COL.textDim;
      const msg = view.error ? view.error : view.loading ? 'LOADING...' : 'NO CONTEST WINS YET';
      ctx.fillText(this._fitText(ctx, msg, clip.w - 24), clip.x + clip.w * 0.5, clip.y + 50);
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(clip.x, clip.y, clip.w, clip.h);
    ctx.clip();
    rows.forEach((row, idx) => {
      const id = `trophy-row-${idx}`;
      const ry = clip.y + idx * rowH - scrollTop;
      this._registerHit({
        id,
        x: clip.x,
        y: ry,
        w: clip.w - 10,
        h: rowH - 2,
        clip,
        scrollKey: 'trophyRoom',
        onClick: () => vm.actions.focusTrophyRow(idx),
      });
      if (ry + rowH < clip.y || ry > clip.y + clip.h) return;

      const focused = this._isFocused(id, focusId);
      const hovered = this._isHovered(id);
      ctx.fillStyle = focused ? '#24407e' : hovered ? '#1b3063' : (idx % 2 === 0 ? '#101d42' : '#0c1633');
      ctx.fillRect(clip.x, ry, clip.w - 10, rowH - 2);
      if (focused) {
        ctx.strokeStyle = COL.gold;
        ctx.lineWidth = 2;
        ctx.strokeRect(clip.x + 1, ry + 1, clip.w - 12, rowH - 4);
      }
      ctx.fillStyle = row.cupColor;
      ctx.fillRect(clip.x + 2, ry + 4, 4, rowH - 10);

      const cy = ry + rowH * 0.5;
      ctx.textBaseline = 'middle';
      ctx.font = FONT.SMALL;
      ctx.textAlign = 'left';
      ctx.fillStyle = COL.text;
      ctx.fillText(row.date, colDate, cy);
      this._drawCupSymbol(ctx, colCup + 8, cy, 16, row.cup);
      ctx.fillStyle = row.cupColor;
      ctx.fillText(this._fitText(ctx, row.cupName, colTrack - colCup - 40), colCup + 26, cy);
      ctx.fillStyle = COL.text;
      ctx.fillText(this._fitText(ctx, row.trackName, colClass - colTrack - 16), colTrack, cy);
      ctx.fillStyle = row.classColor;
      ctx.fillText(row.classLabel, colClass, cy);
      ctx.font = FONT.BODY;
      ctx.textAlign = 'right';
      ctx.fillStyle = COL.green;
      ctx.fillText(row.prizeText, colPrize, cy);
    });
    ctx.restore();

    const contentH = rows.length * rowH + 4;
    const maxScroll = Math.max(0, contentH - clip.h);
    if ((this.scrollOffsets.trophyRoom || 0) > maxScroll) this.scrollOffsets.trophyRoom = maxScroll;
    this.scrollZones.push({ key: 'trophyRoom', x: clip.x, y: clip.y, w: clip.w, h: clip.h, maxScroll });
    this._drawScrollbar(ctx, clip.x + clip.w - 8, clip.y, clip.h, this.scrollOffsets.trophyRoom || 0, contentH, clip.h);
  }

  // -------------------------------------------------------------------------
  // 8. PAUSE OVERLAY
  // -------------------------------------------------------------------------
  _renderPause(ctx, vm, focusId) {
    const isOnline = vm.sessionMode === 'ONLINE';
    const btns = (Array.isArray(vm.pauseItems) ? vm.pauseItems : []).map((it) => ({
      id: it.id,
      label: it.label,
      variant: it.variant || 'secondary',
      onClick: it.run,
    }));
    const bw = 320;
    const bh = 52;
    const gap = 12;
    const headerH = isOnline ? 108 : 78;
    const fw = 420;
    const fh = headerH + btns.length * (bh + gap) + 18;
    const fx = Math.round((UI_W - fw) * 0.5);
    const fy = Math.round((UI_H - fh) * 0.5);
    this._drawFrame(ctx, fx, fy, fw, fh);

    ctx.font = FONT.TITLE;
    ctx.fillStyle = COL.gold;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText(isOnline ? 'ONLINE MENU' : (vm.pauseOwner === 2 ? 'P2 PAUSED' : 'PAUSED'), UI_W * 0.5, fy + 22);

    if (isOnline) {
      ctx.font = FONT.SMALL;
      ctx.fillStyle = COL.cyan;
      ctx.fillText('MATCH CONTINUES LIVE ON SERVER', UI_W * 0.5, fy + 70);
    }

    const bx = fx + Math.round((fw - bw) * 0.5);
    btns.forEach((b, i) => {
      this._drawButton(ctx, {
        id: b.id,
        x: bx,
        y: fy + headerH + i * (bh + gap),
        w: bw,
        h: bh,
        label: b.label,
        variant: b.variant,
        font: FONT.BODY,
        focusId,
        onClick: b.onClick,
      });
    });
  }

  // -------------------------------------------------------------------------
  // 8B. LIVE RACE STATUS & FULL-SIZE MAP OVERLAY (Select / Tab or Online Done)
  // -------------------------------------------------------------------------
  _renderRaceStatusOverlay(ctx, vm) {
    const rs = vm.raceStatus;
    if (!rs) return;

    // Open world: center-fill map with P1/P2 only — no standings list.
    if (rs.sessionMode === 'WORLD') {
      this._renderWorldMapOverlay(ctx, vm, rs);
      return;
    }
    if (rs.expanded) {
      this._renderExpandedRaceInfo(ctx, vm, rs);
      return;
    }

    const M = 16;
    const mapFrameH = UI_H - M * 2;
    const mapFrameW = mapFrameH; // Square 1:1 to fill vertical space
    const mapFrameX = UI_W - M - mapFrameW;
    const mapFrameY = M;

    const leftX = M;
    const leftY = M;
    const leftW = mapFrameX - M - 14;
    const leftH = mapFrameH;

    // --- LEFT PANEL: Race Places/Status + Tournament Overall Standings ---
    this._drawFrame(ctx, leftX, leftY, leftW, leftH);

    const innerX = leftX + 14;
    const innerW = leftW - 28;
    let cursorY = leftY + 14;

    // Header title
    let headerTitle = 'RACE STATUS';
    if (rs.isTournament && rs.tournamentInfo) {
      const ti = rs.tournamentInfo;
      const prefix = rs.isOnline ? 'ONLINE ' : '';
      headerTitle = `${prefix}${ti.cupName} • RD ${ti.round + 1}/${ti.totalRounds}`;
    } else if (rs.isOnline) {
      headerTitle = 'ONLINE CONTEST';
    } else if (rs.sessionMode === 'CONTEST') {
      headerTitle = rs.contestTitle || 'CONTEST';
    } else if (rs.sessionMode === 'TIME_TRIAL') {
      headerTitle = 'TIME TRIAL';
    } else {
      headerTitle = 'SINGLE RACE';
    }

    ctx.font = FONT.HEAD;
    ctx.fillStyle = COL.gold;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(this._fitText(ctx, headerTitle, innerW), innerX, cursorY);
    cursorY += 30;

    // Track + lap/time subtitle
    const lapsLabel = Number.isFinite(rs.totalLaps) ? `${rs.totalLaps} LAPS` : 'OPEN LAPS';
    const subLine = `${String(rs.mapName || '').toUpperCase()}  •  ${lapsLabel}  •  ${formatTime(rs.raceTime || 0)}`;
    ctx.font = FONT.SMALL;
    ctx.fillStyle = COL.cyan;
    ctx.fillText(this._fitText(ctx, subLine, innerW), innerX, cursorY);
    cursorY += 24;

    // Locked status banner when online player has finished, wrecked, or forfeited
    if (rs.locked && rs.localStatus) {
      const isDnf = Boolean(rs.localStatus.exploded);
      const graceTxt = rs.finishGraceTimer != null
        ? ` (${Math.max(0, Math.ceil(rs.finishGraceTimer))}S)`
        : '';
      const statusPrefix = isDnf
        ? `${getDnfBannerText(rs.localStatus.dnfReason)} (DNF)`
        : `FINISHED ${ordinal(rs.localStatus.rank)}`;
      const bannerText = `${statusPrefix} • WAITING FOR PLAYERS${graceTxt}`;
      this._drawPill(ctx, innerX, cursorY, innerW, 32, bannerText, {
        bg: isDnf ? '#2e0c14' : '#0b2919',
        border: isDnf ? COL.red : COL.green,
        color: isDnf ? COL.gold : COL.green,
        font: FONT.SMALL,
      });
      cursorY += 40;
    }

    const footerH = 6;
    const availH = (leftY + leftH - 12 - footerH) - cursorY;
    const showTourn = Boolean(rs.isTournament && rs.tournamentInfo && rs.tournamentInfo.standings.length > 0);
    const panelGap = 10;
    const racePanelH = showTourn ? Math.floor((availH - panelGap) * 0.53) : availH;

    // --- Section 1: Current Race Places / Status ---
    this._drawSubPanel(ctx, innerX, cursorY, innerW, racePanelH, '#091129', '#2d4c94');

    ctx.font = FONT.SMALL;
    ctx.fillStyle = COL.gold;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText('RACE STANDINGS', innerX + 10, cursorY + 7);
    ctx.fillStyle = COL.textDim;
    ctx.textAlign = 'right';
    ctx.fillText('STATUS / HP', innerX + innerW - 10, cursorY + 7);

    const racers = rs.racers || [];
    const raceListY = cursorY + 28;
    const raceListH = racePanelH - 34;
    const raceRowCount = Math.max(1, Math.min(RACE_GRID_SIZE, racers.length));
    const raceRowH = Math.min(showTourn ? 42 : 52, Math.floor(raceListH / raceRowCount));

    racers.slice(0, RACE_GRID_SIZE).forEach((r, idx) => {
      const ry = raceListY + idx * raceRowH;
      const boxH = Math.max(24, raceRowH - 4);
      const midY = ry + boxH * 0.5 + 1;
      const isDisconnected = Boolean(r.disconnected || r.rowClass === 'disconnected-row');

      if (isDisconnected) {
        ctx.fillStyle = 'rgba(120, 136, 160, 0.10)';
        ctx.fillRect(innerX + 4, ry, innerW - 8, boxH);
      } else if (r.rowClass === 'player-row') {
        ctx.fillStyle = 'rgba(53, 208, 255, 0.20)';
        ctx.fillRect(innerX + 4, ry, innerW - 8, boxH);
      } else if (r.rowClass === 'player2-row') {
        ctx.fillStyle = 'rgba(255, 136, 48, 0.22)';
        ctx.fillRect(innerX + 4, ry, innerW - 8, boxH);
      } else if (idx % 2 === 1) {
        ctx.fillStyle = 'rgba(255, 255, 255, 0.03)';
        ctx.fillRect(innerX + 4, ry, innerW - 8, boxH);
      }

      // Vehicle graphic
      if (vm.garage) {
        ctx.save();
        if (isDisconnected) ctx.globalAlpha = 0.32;
        vm.garage.drawVehiclePreviewByRgb(ctx, innerX + 8, ry + 1, 40, boxH - 2, r.body || 'suv', r.color, r.liftNorm || 0);
        ctx.restore();
      }

      // Rank / DNF badge
      ctx.font = FONT.SMALL;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = isDisconnected
        ? '#687890'
        : (r.exploded ? COL.red : (r.rank === 1 ? COL.gold : COL.text));
      const placeStr = isDisconnected
        ? '---'
        : (r.exploded ? 'DNF' : ordinal(r.rank));
      ctx.fillText(placeStr, innerX + 52, midY);

      // Racer name
      const nameX = innerX + 98;
      const rightReserve = 160;
      ctx.fillStyle = isDisconnected
        ? '#7a8ba3'
        : (r.rowClass === 'player-row'
          ? COL.cyan
          : (r.rowClass === 'player2-row' ? '#ffb866' : (r.exploded ? COL.textDim : COL.text)));
      ctx.fillText(this._fitText(ctx, r.name, innerW - (nameX - innerX) - rightReserve), nameX, midY);

      // Right status: LEFT, DNF, Finished time, or Lap + Integrity bar
      const rightX = innerX + innerW - 10;
      if (isDisconnected) {
        ctx.textAlign = 'right';
        ctx.fillStyle = '#7a8ba3';
        const leftTxt = !r.exploded && r.finished && r.finishTime > 0
          ? `FIN (LEFT)`
          : 'LEFT';
        ctx.fillText(leftTxt, rightX, midY);
      } else if (r.exploded) {
        ctx.textAlign = 'right';
        ctx.fillStyle = COL.red;
        ctx.fillText(this._fitText(ctx, getDnfShortLabel(r.dnfReason), rightReserve - 6), rightX, midY);
      } else if (r.finished) {
        ctx.textAlign = 'right';
        ctx.fillStyle = COL.green;
        ctx.fillText(`FIN ${formatTime(r.finishTime || 0)}`, rightX, midY);
      } else {
        const hpPct = Math.round(r.integrity);
        const barW = 54;
        const barH = 10;
        const barX = rightX - barW;
        const barY = Math.round(midY - barH * 0.5);

        ctx.fillStyle = '#070e20';
        ctx.fillRect(barX, barY, barW, barH);
        const fillW = Math.round((hpPct / 100) * (barW - 2));
        ctx.fillStyle = hpPct > 55 ? COL.green : (hpPct > 28 ? COL.gold : COL.red);
        if (fillW > 0) ctx.fillRect(barX + 1, barY + 1, fillW, barH - 2);
        ctx.strokeStyle = '#3b5c8a';
        ctx.lineWidth = 1;
        ctx.strokeRect(barX + 0.5, barY + 0.5, barW - 1, barH - 1);

        const lapStr = Number.isFinite(rs.totalLaps)
          ? `L${Math.min(r.lap, rs.totalLaps)}/${rs.totalLaps}`
          : `L${r.lap}`;
        ctx.textAlign = 'right';
        ctx.fillStyle = '#dce8ff';
        ctx.fillText(lapStr, barX - 8, midY);
      }
    });

    // --- Section 2: Tournament Overall Standings (Tournament modes only) ---
    if (showTourn) {
      const tournY = cursorY + racePanelH + panelGap;
      const tournH = availH - racePanelH - panelGap;
      this._drawSubPanel(ctx, innerX, tournY, innerW, tournH, '#091129', '#2d4c94');

      ctx.font = FONT.SMALL;
      ctx.fillStyle = COL.gold;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText('TOURNAMENT STANDING', innerX + 10, tournY + 7);
      ctx.fillStyle = COL.textDim;
      ctx.textAlign = 'right';
      ctx.fillText('OVERALL PTS', innerX + innerW - 10, tournY + 7);

      const tRows = rs.tournamentInfo.standings;
      const tListY = tournY + 28;
      const tListH = tournH - 34;
      const tRowCount = Math.max(1, Math.min(RACE_GRID_SIZE, tRows.length));
      const tRowH = Math.min(40, Math.floor(tListH / tRowCount));

      tRows.slice(0, RACE_GRID_SIZE).forEach((entry, idx) => {
        const ry = tListY + idx * tRowH;
        const boxH = Math.max(22, tRowH - 4);
        const midY = ry + boxH * 0.5 + 1;
        const isDisconnected = Boolean(entry.disconnected || entry.rowClass === 'disconnected-row');

        if (isDisconnected) {
          ctx.fillStyle = 'rgba(120, 136, 160, 0.08)';
          ctx.fillRect(innerX + 4, ry, innerW - 8, boxH);
        } else if (entry.rowClass === 'player-row') {
          ctx.fillStyle = 'rgba(53, 208, 255, 0.20)';
          ctx.fillRect(innerX + 4, ry, innerW - 8, boxH);
        } else if (entry.rowClass === 'player2-row') {
          ctx.fillStyle = 'rgba(255, 136, 48, 0.22)';
          ctx.fillRect(innerX + 4, ry, innerW - 8, boxH);
        } else if (idx % 2 === 1) {
          ctx.fillStyle = 'rgba(255, 255, 255, 0.03)';
          ctx.fillRect(innerX + 4, ry, innerW - 8, boxH);
        }

        const c = entry.color || [180, 200, 230];
        if (vm.garage) {
          ctx.save();
          if (isDisconnected) ctx.globalAlpha = 0.32;
          vm.garage.drawVehiclePreviewByRgb(ctx, innerX + 8, ry + 1, 38, boxH - 2, entry.body || 'suv', c, 0);
          ctx.restore();
        }

        ctx.font = FONT.SMALL;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = isDisconnected ? '#687890' : (entry.rank === 1 ? COL.gold : COL.text);
        ctx.fillText(ordinal(entry.rank), innerX + 50, midY);

        const nameX = innerX + 94;
        ctx.fillStyle = isDisconnected
          ? '#7a8ba3'
          : (entry.rowClass === 'player-row'
            ? COL.cyan
            : (entry.rowClass === 'player2-row' ? '#ffb866' : COL.text));
        ctx.fillText(this._fitText(ctx, entry.name, innerW - (nameX - innerX) - 130), nameX, midY);

        ctx.textAlign = 'right';
        ctx.fillStyle = isDisconnected ? '#687890' : (entry.rank === 1 ? COL.gold : '#dce8ff');
        ctx.fillText(isDisconnected ? `${entry.points} PTS • LEFT` : `${entry.points} PTS`, innerX + innerW - 10, midY);
      });
    }

    // --- RIGHT PANEL: Full-Size Track Map filled to vertical space ---
    this._drawFrame(ctx, mapFrameX, mapFrameY, mapFrameW, mapFrameH);

    const mapPad = 10;
    const mapX = mapFrameX + mapPad;
    const mapY = mapFrameY + mapPad;
    const mapSize = mapFrameH - mapPad * 2;
    this._drawRaceMap(ctx, vm, rs, mapX, mapY, mapSize);
  }

  /**
   * Select / Tab held while racing: standings (and tournament points) under the HUD's status card
   * and the map grown from the minimap's corner, with the middle of the track left clear.
   */
  _renderExpandedRaceInfo(ctx, vm, rs) {
    const K = UI_W / 480; // HUD units to menu units
    const { list, map } = RACE_INFO_WIDE;
    const size = Math.round(map.size * K);
    const mapX = Math.round(map.x * K);
    const mapY = Math.round(map.y * K);
    this._drawSubPanel(ctx, mapX, mapY, size, size, '#091129', '#3b5c8a');
    this._drawRaceMap(ctx, vm, rs, mapX + 4, mapY + 4, size - 8, 0.7);

    if (!hasRankings(rs.sessionMode, rs.racers)) return;
    const { racers, points, title, pointsTitle } = expandedRaceLists(rs);
    const x = Math.round(list.x * K);
    const y = Math.round(list.y * K);
    const w = Math.round(list.w * K);
    const right = x + w - 8;
    const headH = 24;
    const rowH = points.length ? 21 : 26;
    const section = (top, head, headRight, rows, drawRight) => {
      const h = headH + rows.length * rowH + 4;
      this._drawSubPanel(ctx, x, top, w, h, 'rgba(8, 14, 26, 0.86)', '#2d4c94');
      ctx.font = FONT.SMALL;
      ctx.textBaseline = 'middle';
      ctx.fillStyle = COL.textDim;
      ctx.textAlign = 'right';
      ctx.fillText(headRight, right, top + 14);
      ctx.fillStyle = COL.gold;
      ctx.textAlign = 'left';
      ctx.fillText(this._fitText(ctx, head, w - 24 - ctx.measureText(headRight).width), x + 8, top + 14);
      rows.forEach((r, i) => {
        const ry = top + headH + i * rowH;
        const mid = ry + rowH * 0.5;
        const { gone, own, place, placeColor, nameColor } = expandedRowLook(r);
        if (own) {
          ctx.fillStyle = 'rgba(53, 208, 255, 0.22)';
          ctx.fillRect(x + 3, ry, w - 6, rowH - 1);
        }
        if (vm.garage) {
          ctx.save();
          if (gone) ctx.globalAlpha = 0.32;
          vm.garage.drawVehiclePreviewByRgb(ctx, x + 40, ry, 28, rowH - 1, r.body || 'suv', r.color || [180, 200, 230], r.liftNorm || 0);
          ctx.restore();
        }
        ctx.font = FONT.SMALL;
        ctx.textBaseline = 'middle';
        ctx.textAlign = 'left';
        ctx.fillStyle = placeColor;
        ctx.fillText(place, x + 8, mid);
        ctx.textAlign = 'right';
        const used = drawRight(r, mid, gone);
        ctx.textAlign = 'left';
        ctx.fillStyle = nameColor;
        ctx.fillText(this._fitText(ctx, shortRacerName(r.name), right - used - 8 - (x + 72)), x + 72, mid);
      });
      return top + h;
    };
    const put = (str, mid, color) => {
      ctx.fillStyle = color;
      ctx.fillText(str, right, mid);
      return ctx.measureText(str).width;
    };
    const next = section(y, title, '', racers, (r, mid, gone) => {
      const note = expandedRowNote(r, gone);
      if (note) return put(note.text, mid, note.color);
      const barW = 36;
      const hp = r.integrity / 100;
      ctx.fillStyle = '#070e20';
      ctx.fillRect(right - barW, Math.round(mid - 5), barW, 9);
      ctx.fillStyle = hp > 0.55 ? COL.green : hp > 0.28 ? COL.gold : COL.red;
      ctx.fillRect(right - barW + 1, Math.round(mid - 4), Math.round((barW - 2) * hp), 7);
      const lap = expandedLapText(r, rs.totalLaps);
      ctx.fillStyle = '#dce8ff';
      ctx.fillText(lap, right - barW - 6, mid);
      return barW + 6 + ctx.measureText(lap).width;
    });
    if (points.length) {
      section(next + 4, pointsTitle, 'PTS', points, (r, mid, gone) => put(String(r.points), mid, gone ? '#7a8ba3' : r.rank === 1 ? COL.gold : '#dce8ff'));
    }
  }

  /** Track picture with every racer's place, heading and tag; `k` scales the markers. */
  _drawRaceMap(ctx, vm, rs, mapX, mapY, mapSize, k = 1) {
    const racers = rs.racers || [];
    ctx.fillStyle = '#070d1c';
    ctx.fillRect(mapX, mapY, mapSize, mapSize);

    const mapSource = (vm.assets && (vm.assets.previewCanvas || vm.assets.minimapCanvas));
    if (mapSource) {
      ctx.save();
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(mapSource, mapX, mapY, mapSize, mapSize);
      ctx.restore();
    }

    // Crisp inner border around the map
    ctx.strokeStyle = '#3b5c8a';
    ctx.lineWidth = 2;
    ctx.strokeRect(mapX + 1, mapY + 1, mapSize - 2, mapSize - 2);

    // Draw player positions on the full-size map (draw local player(s) last so they stay on top)
    const trackSize = rs.trackSize || 1024;
    const drawOrder = [...racers].sort((a, b) => {
      const pa = a.isLocal ? 2 : (a.isP2 || a.isHuman ? 1 : 0);
      const pb = b.isLocal ? 2 : (b.isP2 || b.isHuman ? 1 : 0);
      return pa - pb;
    });

    for (const r of drawOrder) {
      if (r.disconnected) continue;
      const rx = mapX + Math.max(0, Math.min(1, r.x / trackSize)) * mapSize;
      const ry = mapY + Math.max(0, Math.min(1, r.y / trackSize)) * mapSize;

      if (r.exploded) {
        // Bold red X at wreck site
        const s = 8 * k;
        ctx.save();
        ctx.lineCap = 'round';
        ctx.strokeStyle = '#050914';
        ctx.lineWidth = 6;
        ctx.beginPath();
        ctx.moveTo(rx - s, ry - s);
        ctx.lineTo(rx + s, ry + s);
        ctx.moveTo(rx + s, ry - s);
        ctx.lineTo(rx - s, ry + s);
        ctx.stroke();

        ctx.strokeStyle = COL.red;
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(rx - s, ry - s);
        ctx.lineTo(rx + s, ry + s);
        ctx.moveTo(rx + s, ry - s);
        ctx.lineTo(rx - s, ry + s);
        ctx.stroke();
        ctx.restore();
      } else {
        const radius = (r.isLocal ? 13 : (r.isP2 || r.isHuman ? 11 : 10)) * k;
        const h = r.heading || 0;

        // Heading pointer triangle
        const tipDist = radius + 8 * k;
        const baseDist = radius - 2;
        const spread = 0.55;
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(rx + Math.cos(h) * tipDist, ry + Math.sin(h) * tipDist);
        ctx.lineTo(rx + Math.cos(h + spread) * baseDist, ry + Math.sin(h + spread) * baseDist);
        ctx.lineTo(rx + Math.cos(h - spread) * baseDist, ry + Math.sin(h - spread) * baseDist);
        ctx.closePath();
        ctx.fillStyle = r.isLocal ? COL.cyan : (r.isP2 ? COL.orange : '#ffffff');
        ctx.strokeStyle = '#050914';
        ctx.lineWidth = 2;
        ctx.fill();
        ctx.stroke();

        // Marker body circle
        ctx.beginPath();
        ctx.arc(rx, ry, radius, 0, Math.PI * 2);
        ctx.fillStyle = `rgb(${r.color[0]},${r.color[1]},${r.color[2]})`;
        ctx.fill();
        ctx.lineWidth = r.isLocal || r.isP2 ? 3 : 2;
        ctx.strokeStyle = r.isLocal ? COL.cyan : (r.isP2 ? COL.orange : '#050914');
        ctx.stroke();

        // Outer black halo for local / P2 visibility
        if (r.isLocal || r.isP2) {
          ctx.beginPath();
          ctx.arc(rx, ry, radius + 2, 0, Math.PI * 2);
          ctx.lineWidth = 1.5;
          ctx.strokeStyle = '#050914';
          ctx.stroke();
        }

        // Rank number inside marker
        ctx.font = `900 ${Math.round(13 * Math.sqrt(k))}px "Courier New", Consolas, monospace`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.lineWidth = 3;
        ctx.strokeStyle = '#050914';
        ctx.strokeText(String(r.rank), rx, ry + 1);
        ctx.fillStyle = '#ffffff';
        ctx.fillText(String(r.rank), rx, ry + 1);
        ctx.restore();
      }

      // Compact tag pill above human / local player markers
      if (r.mapTag) {
        ctx.save();
        ctx.font = '700 12px "Courier New", Consolas, monospace';
        const tw = Math.ceil(ctx.measureText(r.mapTag).width) + 10;
        const th = 16;
        const tx = Math.max(mapX + 4, Math.min(mapX + mapSize - tw - 4, Math.round(rx - tw * 0.5)));
        const ty = Math.max(mapY + 4, Math.round(ry - 28));
        ctx.fillStyle = 'rgba(5, 9, 20, 0.88)';
        ctx.fillRect(tx, ty, tw, th);
        ctx.strokeStyle = r.isLocal ? COL.cyan : (r.isP2 ? COL.orange : COL.gold);
        ctx.lineWidth = 1;
        ctx.strokeRect(tx + 0.5, ty + 0.5, tw - 1, th - 1);
        ctx.fillStyle = r.isLocal ? COL.cyan : (r.isP2 ? '#ffb866' : '#ffffff');
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(r.mapTag, tx + tw * 0.5, ty + th * 0.5 + 0.5);
        ctx.restore();
      }
    }
  }

  _renderWorldMapOverlay(ctx, vm, rs) {
    const M = 16;
    const mapSize = Math.min(UI_W, UI_H) - M * 2;
    const mapFrameX = Math.round((UI_W - mapSize) * 0.5);
    const mapFrameY = Math.round((UI_H - mapSize) * 0.5);

    this._drawFrame(ctx, mapFrameX, mapFrameY, mapSize, mapSize);

    const mapPad = 10;
    const mapX = mapFrameX + mapPad;
    const mapY = mapFrameY + mapPad;
    const inner = mapSize - mapPad * 2;

    ctx.fillStyle = '#070d1c';
    ctx.fillRect(mapX, mapY, inner, inner);

    const mapSource = (vm.assets && (vm.assets.previewCanvas || vm.assets.minimapCanvas));
    if (mapSource) {
      ctx.save();
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(mapSource, mapX, mapY, inner, inner);
      ctx.restore();
    }

    ctx.strokeStyle = '#3b5c8a';
    ctx.lineWidth = 2;
    ctx.strokeRect(mapX + 1, mapY + 1, inner - 2, inner - 2);

    const trackSize = rs.trackSize || 1024;
    const racers = (rs.racers || []).filter((r) => r && (r.isLocal || r.isP2 || r.isHuman) && !r.disconnected);
    const drawOrder = [...racers].sort((a, b) => {
      const pa = a.isLocal ? 2 : (a.isP2 || a.isHuman ? 1 : 0);
      const pb = b.isLocal ? 2 : (b.isP2 || b.isHuman ? 1 : 0);
      return pa - pb;
    });

    for (const r of drawOrder) {
      const rx = mapX + Math.max(0, Math.min(1, r.x / trackSize)) * inner;
      const ry = mapY + Math.max(0, Math.min(1, r.y / trackSize)) * inner;
      const radius = r.isLocal ? 14 : 12;
      const h = r.heading || 0;

      const tipDist = radius + 8;
      const baseDist = radius - 2;
      const spread = 0.55;
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(rx + Math.cos(h) * tipDist, ry + Math.sin(h) * tipDist);
      ctx.lineTo(rx + Math.cos(h + spread) * baseDist, ry + Math.sin(h + spread) * baseDist);
      ctx.lineTo(rx + Math.cos(h - spread) * baseDist, ry + Math.sin(h - spread) * baseDist);
      ctx.closePath();
      ctx.fillStyle = r.isLocal ? COL.cyan : COL.orange;
      ctx.strokeStyle = '#050914';
      ctx.lineWidth = 2;
      ctx.fill();
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(rx, ry, radius, 0, Math.PI * 2);
      ctx.fillStyle = `rgb(${(r.color && r.color[0]) || 180},${(r.color && r.color[1]) || 200},${(r.color && r.color[2]) || 230})`;
      ctx.fill();
      ctx.lineWidth = 3;
      ctx.strokeStyle = r.isLocal ? COL.cyan : COL.orange;
      ctx.stroke();

      if (r.mapTag) {
        ctx.font = '700 12px "Courier New", Consolas, monospace';
        const tw = Math.ceil(ctx.measureText(r.mapTag).width) + 10;
        const th = 16;
        const tx = Math.max(mapX + 4, Math.min(mapX + inner - tw - 4, Math.round(rx - tw * 0.5)));
        const ty = Math.max(mapY + 4, Math.round(ry - 28));
        ctx.fillStyle = 'rgba(5, 9, 20, 0.88)';
        ctx.fillRect(tx, ty, tw, th);
        ctx.strokeStyle = r.isLocal ? COL.cyan : COL.orange;
        ctx.lineWidth = 1;
        ctx.strokeRect(tx + 0.5, ty + 0.5, tw - 1, th - 1);
        ctx.fillStyle = r.isLocal ? COL.cyan : '#ffb866';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(r.mapTag, tx + tw * 0.5, ty + th * 0.5 + 0.5);
      }
      ctx.restore();
    }
  }

  // -------------------------------------------------------------------------
  // 9. FINISH / STANDINGS OVERLAY
  // -------------------------------------------------------------------------
  _renderFinish(ctx, vm, focusId) {
    const f = vm.finishData;
    if (!f) return;
    const fw = 880;
    const fh = 580;
    const fx = Math.round((UI_W - fw) * 0.5);
    const fy = Math.round((UI_H - fh) * 0.5);
    this._drawFrame(ctx, fx, fy, fw, fh);

    // Badge
    const finishBadge = f.badge || 'FINISH';
    const statusStyles = {
      VERIFIED_FINISH: { label: 'VERIFIED', bg: '#0c2a1a', border: '#38d67a', color: '#7dffb2' },
      VERIFIED_DNF: { label: 'VERIFIED DNF', bg: '#261b12', border: '#e08b36', color: '#ffbe7a' },
      REJECTED: { label: 'REJECTED', bg: '#310d12', border: '#ff4d5a', color: '#ff8a93' },
      RETRYABLE_ERROR: { label: 'NETWORK ERROR', bg: '#301d0a', border: '#ff9638', color: '#ffc27a' },
    };
    const st = f.verificationStatus ? statusStyles[f.verificationStatus] : null;
    // The badge is centred, and moves left when the status tag needs the room.
    const stW = st ? this._measurePillWidth(ctx, st.label, FONT.SMALL, { minW: 110, padX: 16, maxW: 210 }) : 0;
    const badgeRight = fx + fw - 18 - (st ? stW + 8 : 0);
    const finishBadgeW = this._measurePillWidth(ctx, finishBadge, FONT.SMALL, { minW: 440, padX: 32, maxW: badgeRight - fx - 18 });
    this._drawPill(ctx, Math.min(Math.round(UI_W * 0.5 - finishBadgeW * 0.5), badgeRight - finishBadgeW), fy + 16, finishBadgeW, 34, finishBadge, {
      bg: '#1c1808',
      border: COL.gold,
      color: COL.gold,
      font: FONT.SMALL,
    });
    if (st) {
      this._drawPill(ctx, fx + fw - stW - 14, fy + 18, stW, 30, st.label, {
        bg: st.bg,
        border: st.border,
        color: st.color,
        font: FONT.SMALL,
      });
    }

    // Rank Title
    ctx.fillStyle = f.verificationStatus === 'REJECTED'
      ? '#ff6b78'
      : f.verificationStatus === 'RETRYABLE_ERROR'
        ? '#ffb357'
        : COL.gold;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    const rankTitle = this._fitHeadline(ctx, f.rankTitle || 'FINISH', fw - 32, [FONT.TITLE, FONT.HEAD]);
    ctx.fillText(rankTitle, UI_W * 0.5, fy + (ctx.font.includes('26px') ? 67 : 60));

    // Subtitle / time / breakdown
    ctx.font = FONT.BODY;
    ctx.fillStyle = '#dce8ff';
    if (fittingVariant(ctx, f.subtitle || '', fw - 32) !== null) {
      ctx.fillText(this._fitText(ctx, f.subtitle || '', fw - 32), UI_W * 0.5, fy + 108);
    } else {
      ctx.font = FONT.SMALL;
      this._drawWrappedText(ctx, f.subtitle, UI_W * 0.5, fy + 103, fw - 32, 17, 2);
    }

    // Optional Formbar Digipog Reward Banner (distinguishing confirmed vs pending)
    const dp = f.digipogReward && Number(f.digipogReward.amount) > 0 ? f.digipogReward : null;
    if (dp) {
      const dpAwarded = dp.status === 'AWARDED';
      const dpLabel = dpAwarded
        ? `FORMBAR BONUS: +${Number(dp.amount).toLocaleString()} DIGIPOGS AWARDED`
        : `FORMBAR BONUS: +${Number(dp.amount).toLocaleString()} DIGIPOGS PENDING`;
      const dpW = this._measurePillWidth(ctx, dpLabel, FONT.SMALL, {
        minW: 380,
        padX: 28,
        maxW: fw - 44,
      });
      this._drawPill(ctx, Math.round(UI_W * 0.5 - dpW * 0.5), fy + 138, dpW, 26, dpLabel, {
        bg: dpAwarded ? '#0c2a1a' : '#2e2108',
        border: dpAwarded ? '#38d67a' : '#ffb347',
        color: dpAwarded ? '#7dffb2' : '#ffd479',
        font: FONT.SMALL,
      });
    }

    // Standings list
    const backupIndices = Array.isArray(f.backupBuildIndices) ? f.backupBuildIndices : [];
    const hasBackupPicker = backupIndices.length > 0;
    const listX = fx + 18;
    const listY = dp ? fy + 172 : fy + 144;
    const listW = fw - 36;
    const listH = hasBackupPicker ? 264 : (dp ? 320 : 348);
    this._drawSubPanel(ctx, listX, listY, listW, listH, '#091129', '#2d4c94');

    const rows = f.rows || [];
    const rowStep = hasBackupPicker ? 31 : (dp ? 38 : 42);
    const rowH = hasBackupPicker ? 28 : (dp ? 33 : 36);
    const previewH = hasBackupPicker ? 26 : (dp ? 30 : 34);
    const previewW = hasBackupPicker ? 36 : (dp ? 42 : 46);
    rows.slice(0, RACE_GRID_SIZE).forEach((row, idx) => {
      const ry = listY + 6 + idx * rowStep;
      const isDisconnected = Boolean(row.disconnected || row.rowClass === 'disconnected-row');
      if (isDisconnected) {
        ctx.fillStyle = 'rgba(120, 136, 160, 0.10)';
        ctx.fillRect(listX + 4, ry, listW - 8, rowH);
      } else if (row.rowClass === 'player2-row') {
        ctx.fillStyle = 'rgba(255, 136, 48, 0.25)';
        ctx.fillRect(listX + 4, ry, listW - 8, rowH);
      } else if (row.rowClass === 'player-row') {
        ctx.fillStyle = 'rgba(53, 208, 255, 0.22)';
        ctx.fillRect(listX + 4, ry, listW - 8, rowH);
      }
      const hasVehicleGraphic = Boolean(vm.garage && (row.body || row.color));
      if (hasVehicleGraphic) {
        ctx.save();
        if (isDisconnected) ctx.globalAlpha = 0.32;
        vm.garage.drawVehiclePreviewByRgb(ctx, listX + 10, ry + 1, previewW, previewH, row.body || 'suv', row.color || [180, 200, 230], 0);
        ctx.restore();
      }
      const leftTextX = hasVehicleGraphic ? listX + 16 + previewW : listX + 12;
      const rightEdgeX = listX + listW - 12;
      ctx.font = hasBackupPicker ? FONT.SMALL : FONT.BODY;
      const weatherBadge = this._getWeatherBadgeConfig(row.weather, row.isWet);
      const rowText = fitRow(ctx, row.left, row.right, rightEdgeX - leftTextX, 16 + (weatherBadge ? weatherBadge.w + 10 : 0));
      if (weatherBadge) {
        const pillW = weatherBadge.w;
        const pillH = hasBackupPicker ? 18 : 22;
        const pillX = rightEdgeX - Math.ceil(rowText.rightW) - 10 - pillW;
        this._drawPill(ctx, pillX, ry + Math.round((rowH - pillH) * 0.5), pillW, pillH, weatherBadge.label, {
          bg: weatherBadge.bg,
          border: weatherBadge.border,
          color: weatherBadge.color,
          font: FONT.SMALL,
        });
      }
      ctx.font = hasBackupPicker ? FONT.SMALL : FONT.BODY;
      ctx.fillStyle = isDisconnected
        ? '#7a8ba3'
        : (row.rowClass === 'player2-row' ? '#ffb866' : (row.rowClass === 'player-row' ? COL.cyan : COL.text));
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(rowText.left, leftTextX, ry + rowH * 0.5);
      ctx.textAlign = 'right';
      ctx.fillText(rowText.right, rightEdgeX, ry + rowH * 0.5);
    });

    // Backup car selector when active car broke in a tournament but another valid car is in the garage
    if (hasBackupPicker) {
      const pickerY = listY + listH + 8;
      const pickerH = 92;
      this._drawSubPanel(ctx, listX, pickerY, listW, pickerH, '#0d1e3d', COL.gold);

      ctx.font = FONT.SMALL;
      ctx.fillStyle = COL.gold;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      const rdTxt = f.nextRoundNum ? ` FOR RD ${f.nextRoundNum}` : '';
      const promptTxt = backupIndices.length > 1
        ? `CAR BROKEN! SELECT A BACKUP CAR${rdTxt}:`
        : `CAR BROKEN! BACKUP CAR READY${rdTxt}:`;
      ctx.fillText(promptTxt, listX + listW * 0.5, pickerY + 10);

      const bGap = 8;
      const maxRowW = listW - 24;
      const btnW = Math.min(200, Math.floor((maxRowW - bGap * (backupIndices.length - 1)) / backupIndices.length));
      const totalRowW = btnW * backupIndices.length + bGap * (backupIndices.length - 1);
      const startX = listX + Math.round((listW - totalRowW) * 0.5);
      const btnY = pickerY + 38;

      backupIndices.forEach((buildIdx, i) => {
        const b = vm.builds[buildIdx];
        if (!b) return;
        const col = LIVERY_COLORS[getBuildColorIdx(b)] || LIVERY_COLORS[0];
        this._drawButton(ctx, {
          id: `finish-backup-${buildIdx}`,
          x: startX + i * (btnW + bGap),
          y: btnY,
          w: btnW,
          h: DIM.TAB_H,
          label: `${buildIdx + 1}. ${b.name}`,
          variant: buildIdx === f.selectedBackupIdx ? 'active' : 'secondary',
          font: FONT.SMALL,
          align: 'left',
          swatchColor: col.hex,
          focusId,
          onClick: () => f.onSelectBackup && f.onSelectBackup(buildIdx),
        });
      });
    }

    // Bottom Action Buttons
    let btns = [];
    if (Array.isArray(f.buttons) && f.buttons.length > 0) {
      btns = f.buttons.map((b, idx) => ({
        id: `finish-${idx}`,
        label: b.label,
        variant: b.variant || 'secondary',
        disabled: Boolean(b.disabled || !b.onClick),
        onClick: b.disabled ? null : b.onClick,
      }));
    } else {
      btns.push({ id: 'finish-0', label: f.primaryLabel || 'RACE AGAIN', variant: 'secondary', disabled: !f.onPrimary, onClick: f.onPrimary });
      if (f.showSecondary) {
        btns.push({ id: 'finish-1', label: f.secondaryLabel || 'TRACKS', variant: 'secondary', disabled: !f.onSecondary, onClick: f.onSecondary });
      }
      btns.push({ id: `finish-${btns.length}`, label: 'MENU', variant: 'danger', disabled: false, onClick: vm.actions.quitToMenu });
    }

    const gap = 12;
    const maxRowW = fw - 36;
    const bw = Math.min(224, Math.floor((maxRowW - gap * Math.max(0, btns.length - 1)) / Math.max(1, btns.length)));
    const totalW = btns.length * bw + Math.max(0, btns.length - 1) * gap;
    const sx = Math.round((UI_W - totalW) * 0.5);
    const by = fy + fh - 60;

    btns.forEach((b, i) => {
      this._drawButton(ctx, {
        id: b.id,
        x: sx + i * (bw + gap),
        y: by,
        w: bw,
        h: DIM.BTN_H,
        label: b.label,
        variant: b.variant,
        font: btns.length >= 4 ? FONT.SMALL : FONT.BODY,
        disabled: Boolean(b.disabled || !b.onClick),
        focusId,
        onClick: b.onClick,
      });
    });
  }

  // -------------------------------------------------------------------------
  // 10. MECHANIC SKILL CHECK QUIZ MODAL
  // -------------------------------------------------------------------------
  _layoutQuizModal(ctx, q) {
    const baseFw = 880;
    const maxFw = 1200;
    const baseFh = 590;
    const maxFh = 668;
    const marginX = 16;
    const choicePadX = 12;
    const choiceGap = 8;

    const choices = Array.isArray(q.choices) ? q.choices : [];
    const choiceDocs = choices.map((choiceText, idx) => {
      const parsed = parseQuizMarkdown(choiceText);
      const prefixRun = { text: `${idx + 1}. `, bold: true };
      // Prefer a single paragraph-ish line for choices; keep inline styles.
      const bodyRuns = parsed.blocks.length
        ? parsed.blocks.flatMap((b, bi) => {
            const runs = (b.runs || []).map((r) => ({ ...r }));
            if (b.type === 'code') {
              return runs.map((r) => ({ ...r, code: true }));
            }
            if (bi > 0 && runs.length) runs.unshift({ text: ' ' });
            return runs;
          })
        : [{ text: parsed.plain || String(choiceText || '') }];
      return {
        plain: `${idx + 1}. ${parsed.plain || String(choiceText || '')}`,
        runs: [prefixRun, ...bodyRuns],
      };
    });

    // 1. Expand modal horizontally when answers (or a long prompt) need more width
    ctx.font = FONT.BODY;
    let maxChoiceSingleW = 0;
    for (const choice of choiceDocs) {
      const line = { runs: choice.runs, prefix: '', heading: false };
      const w = this._measureMdLineWidth(ctx, line, FONT.BODY);
      if (w > maxChoiceSingleW) maxChoiceSingleW = w;
    }

    let fw = baseFw;
    const neededForChoices = Math.ceil(maxChoiceSingleW + marginX * 2 + choicePadX * 2 + 8);
    if (neededForChoices > fw) {
      fw = Math.min(maxFw, neededForChoices);
    }

    const promptDoc = parseQuizMarkdown(q.promptText || '');
    if (fw < maxFw) {
      const probe = this._layoutMdBlocks(ctx, promptDoc.blocks, fw - 52, FONT.BODY, 26);
      if (probe.length > 3) fw = maxFw;
    }

    // 2. Layout Question Prompt Box, shrinking to reclaim unused vertical space
    const promptOffsetY = q.scopeText ? 118 : 96;
    const promptTextW = fw - 52;
    const promptFontLevels = [
      { font: FONT.BODY, lineH: 26, maxLines: 5 },
      { font: FONT.SMALL, lineH: 21, maxLines: 6 },
      { font: '700 14px "Courier New", Consolas, monospace', lineH: 18, maxLines: 8 },
    ];
    let promptSpec = promptFontLevels[0];
    let promptLines = [];
    for (let i = 0; i < promptFontLevels.length; i++) {
      const level = promptFontLevels[i];
      const lines = this._layoutMdBlocks(ctx, promptDoc.blocks, promptTextW, level.font, level.lineH);
      promptSpec = level;
      promptLines = lines;
      if (lines.length <= level.maxLines) break;
    }
    const promptVisibleLines = Math.min(promptLines.length, promptSpec.maxLines);
    let promptContentH = 0;
    for (let i = 0; i < promptVisibleLines; i++) {
      promptContentH += promptSpec.lineH + (promptLines[i].gapAfter || 0);
    }
    const promptH = Math.max(48, promptContentH + 20);

    // 3. Layout Choices: oversized answers expand horizontally with modal, wrap, and step down font size
    const choiceW = fw - marginX * 2;
    const choiceTextW = choiceW - choicePadX * 2;
    const choiceFontLevels = [
      { font: FONT.BODY, lineH: 24, padY: 12 },
      { font: FONT.SMALL, lineH: 20, padY: 14 },
      { font: '700 14px "Courier New", Consolas, monospace', lineH: 18, padY: 12 },
      { font: '700 12px "Courier New", Consolas, monospace', lineH: 15, padY: 10 },
    ];

    const buildChoiceLayout = (idx, levelIdx) => {
      const level = choiceFontLevels[levelIdx];
      const richLines = this._wrapMdRuns(ctx, choiceDocs[idx].runs, choiceTextW, level.font).map((runs) => ({
        runs,
        kind: 'paragraph',
        prefix: '',
        heading: false,
        quote: false,
        codeBlock: false,
        gapAfter: 0,
      }));
      const h = Math.max(DIM.BTN_H, richLines.length * level.lineH + level.padY);
      return {
        label: choiceDocs[idx].plain,
        levelIdx,
        font: level.font,
        lineH: level.lineH,
        padY: level.padY,
        richLines,
        h,
      };
    };

    const choiceLayouts = choiceDocs.map((choice, idx) => {
      const line = { runs: choice.runs, prefix: '', heading: false };
      if (this._measureMdLineWidth(ctx, line, choiceFontLevels[0].font) <= choiceTextW) {
        return {
          label: choice.plain,
          levelIdx: 0,
          font: choiceFontLevels[0].font,
          lineH: choiceFontLevels[0].lineH,
          padY: choiceFontLevels[0].padY,
          richLines: [{
            runs: choice.runs,
            kind: 'paragraph',
            prefix: '',
            heading: false,
            quote: false,
            codeBlock: false,
            gapAfter: 0,
          }],
          h: DIM.BTN_H,
        };
      }
      return buildChoiceLayout(idx, 1);
    });

    const totalChoicesH = () =>
      choiceLayouts.reduce((sum, c) => sum + c.h, 0) + Math.max(0, choiceLayouts.length - 1) * choiceGap;

    const choicesOffsetY = promptOffsetY + promptH + 10;
    const bottomReserved = 114;

    // Expand modal height up to maxFh if needed before shrinking choice fonts further
    let fh = Math.min(maxFh, Math.max(baseFh, choicesOffsetY + totalChoicesH() + bottomReserved));
    const availChoicesH = fh - choicesOffsetY - bottomReserved;

    // Step down font size on the tallest choices until everything fits cleanly
    while (totalChoicesH() > availChoicesH) {
      let bestIdx = -1;
      let bestH = -1;
      for (let i = 0; i < choiceLayouts.length; i++) {
        if (choiceLayouts[i].levelIdx < choiceFontLevels.length - 1 && choiceLayouts[i].h > bestH) {
          bestH = choiceLayouts[i].h;
          bestIdx = i;
        }
      }
      if (bestIdx === -1) break;
      choiceLayouts[bestIdx] = buildChoiceLayout(bestIdx, choiceLayouts[bestIdx].levelIdx + 1);
    }

    // Safety clamp if extreme text still overflows at smallest font
    while (totalChoicesH() > availChoicesH) {
      let tallestIdx = -1;
      let tallestLines = 1;
      for (let i = 0; i < choiceLayouts.length; i++) {
        if ((choiceLayouts[i].richLines || []).length > tallestLines) {
          tallestLines = choiceLayouts[i].richLines.length;
          tallestIdx = i;
        }
      }
      if (tallestIdx === -1) break;
      const c = choiceLayouts[tallestIdx];
      const keep = c.richLines.length - 1;
      const trimmed = c.richLines.slice(0, keep);
      trimmed[keep - 1] = this._fitMdLine(ctx, trimmed[keep - 1], choiceTextW, c.font);
      c.richLines = trimmed;
      c.h = Math.max(36, trimmed.length * c.lineH + c.padY);
    }

    return {
      fw,
      fh,
      marginX,
      choicePadX,
      choiceGap,
      promptLines,
      promptOffsetY,
      promptH,
      promptFont: promptSpec.font,
      promptLineH: promptSpec.lineH,
      promptMaxLines: promptSpec.maxLines,
      choicesOffsetY,
      choiceW,
      choiceLayouts,
    };
  }

  /** Career clock pill fitted into [left, right]; centered unless opts.align === 'right'. */
  _drawClockPill(ctx, vm, left, right, y, h, opts = {}) {
    if (!vm.careerClock) return;
    const avail = Math.floor(right - left);
    ctx.font = FONT.SMALL;
    const w = Math.min(avail, Math.max(200, Math.ceil(ctx.measureText(vm.careerClock).width) + 28));
    if (w < 140) return;
    const x = opts.align === 'right' ? right - w : Math.round(left + (avail - w) * 0.5);
    const locked = Boolean(vm.career?.softLocked);
    this._drawPill(ctx, x, y, w, h, vm.careerClock, {
      bg: locked ? '#2a1010' : '#0c1633',
      border: locked ? COL.red : '#2d4c94',
      color: locked ? COL.red : COL.cyan,
      font: FONT.SMALL,
    });
  }

  _renderQuizModal(ctx, vm, focusId) {
    ctx.fillStyle = 'rgba(4, 7, 14, 0.85)';
    ctx.fillRect(0, 0, UI_W, UI_H);

    const q = vm.activeQuiz;
    const layout = this._layoutQuizModal(ctx, q);
    const { fw, fh, marginX, choicePadX, choiceGap } = layout;
    const fx = Math.round((UI_W - fw) * 0.5);
    const fy = Math.round((UI_H - fh) * 0.5);
    this._drawFrame(ctx, fx, fy, fw, fh);

    // Top bar: Action badge + Progress stars (or Job Earnings pill)
    const badgeW = q.isJob ? 380 : 260;
    this._drawPill(ctx, fx + marginX, fy + 16, badgeW, 36, q.actionLabel || 'SKILL CHECK', {
      bg: '#1c1808',
      border: COL.gold,
      color: COL.gold,
      font: FONT.BODY,
    });

    let quizRightW;
    if (q.isJob && q.jobMode !== 'JOB_HUNT') quizRightW = 230;
    else {
      const sc = Math.max(1, q.requiredStreak || 1);
      quizRightW = sc <= 10 ? sc * 24 + 24 : 210;
    }
    this._drawClockPill(ctx, vm, fx + marginX + badgeW + 8, fx + fw - marginX - quizRightW - 8, fy + 16, 36);

    if (q.isJob && q.jobMode !== 'JOB_HUNT') {
      const earnedText = `EARNED: $${Number(q.earnedCash || 0).toLocaleString()}`;
      this._drawPill(ctx, fx + fw - marginX - 230, fy + 16, 230, 36, earnedText, {
        bg: '#0c2616',
        border: '#38d86b',
        color: COL.green,
        font: FONT.BODY,
      });
    } else {
      const starCount = Math.max(1, q.requiredStreak || 1);
      if (starCount <= 10) {
        const starsW = starCount * 24 + 24;
        this._drawSubPanel(ctx, fx + fw - marginX - starsW, fy + 16, starsW, 36, '#0c2616', '#38d86b');
        this._drawStars(ctx, fx + fw - 4 - starsW, fy + 25, q.correctStreak || 0, COL.gold, 18, 6, starCount);
      } else {
        const streakTxt = `STREAK: ${q.correctStreak || 0} / ${starCount}`;
        this._drawPill(ctx, fx + fw - marginX - 210, fy + 16, 210, 36, streakTxt, {
          bg: '#0c2616',
          border: '#38d86b',
          color: COL.gold,
          font: FONT.BODY,
        });
      }
    }

    // Part Title & Scope
    ctx.font = FONT.HEAD;
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    const titleLine = q.isJob
      ? (q.partName || 'QUESTIONS CORRECT: 0')
      : (q.quality ? `${q.partName} (${q.quality})` : q.partName);
    ctx.fillText(this._fitText(ctx, titleLine, fw - marginX * 2), fx + marginX, fy + 62);

    if (q.scopeText) {
      ctx.font = FONT.SMALL;
      ctx.fillStyle = '#79b8ff';
      ctx.fillText(this._fitText(ctx, q.scopeText, fw - marginX * 2), fx + marginX, fy + 92);
    }

    // Question Prompt Box (dynamically sized to reclaim unused vertical space)
    const promptY = fy + layout.promptOffsetY;
    const promptH = layout.promptH;
    this._drawSubPanel(ctx, fx + marginX, promptY, fw - marginX * 2, promptH, '#0c1633', '#2d4c94');
    this._drawMdLines(
      ctx,
      layout.promptLines || [],
      fx + 26,
      promptY + 10,
      fw - 52,
      layout.promptLineH,
      layout.promptMaxLines,
      layout.promptFont,
      { baseColor: '#ffffff', align: 'left' }
    );

    // Choices
    let curY = fy + layout.choicesOffsetY;
    layout.choiceLayouts.forEach((choice, idx) => {
      this._drawButton(ctx, {
        id: `quiz-choice-${idx}`,
        x: fx + marginX,
        y: curY,
        w: layout.choiceW,
        h: choice.h,
        label: choice.label,
        richLines: choice.richLines,
        lineH: choice.lineH,
        padX: choicePadX,
        variant: 'secondary',
        font: choice.font,
        align: 'left',
        disabled: q.busy,
        focusId,
        onClick: () => vm.actions.answerQuiz(idx),
      });
      curY += choice.h + choiceGap;
    });

    // Result Notice
    if (q.resultNotice) {
      this._drawNoticeToast(ctx, q.resultNotice, fx + marginX, fy + fh - 106, fw - marginX * 2, 36);
    }

    // Back / Continue Button
    this._drawButton(ctx, {
      id: 'quiz-cancel-btn',
      x: Math.round(UI_W * 0.5 - 110),
      y: fy + fh - 60,
      w: 220,
      h: DIM.BTN_H,
      label: q.cancelLabel || (q.done ? 'CONTINUE' : 'BACK'),
      variant: q.done ? 'secondary' : 'danger',
      font: FONT.BODY,
      focusId,
      onClick: vm.actions.closeQuiz,
    });
  }

  // -------------------------------------------------------------------------
  // 10B. SELECT VEHICLE MODAL (SHOWS ALL LEGAL VEHICLES FOR CURRENT ACTION)
  // -------------------------------------------------------------------------
  _renderVehicleSelectModal(ctx, vm, focusId) {
    ctx.fillStyle = 'rgba(4, 7, 14, 0.86)';
    ctx.fillRect(0, 0, UI_W, UI_H);

    const vsm = vm.vehicleSelectModal;
    if (!vsm) return;

    const fw = 980;
    const fh = 620;
    const fx = Math.round((UI_W - fw) * 0.5);
    const fy = Math.round((UI_H - fh) * 0.5);
    this._drawFrame(ctx, fx, fy, fw, fh);

    const innerX = fx + 24;
    const innerW = fw - 48;

    // Header Row: Badge + Right Pill
    const vsmBadge = vsm.badge || 'SELECT VEHICLE';
    const vsmRightW = vsm.rightPill
      ? this._measurePillWidth(ctx, vsm.rightPill, FONT.BODY, { minW: 200, padX: 28 })
      : 0;
    const vsmBadgeW = this._measurePillWidth(ctx, vsmBadge, FONT.BODY, {
      minW: 230,
      padX: 28,
      maxW: innerW - (vsmRightW ? vsmRightW + 12 : 0),
    });
    const isP2Pick = vsm.playerNum === 2;
    this._drawPill(ctx, innerX, fy + 16, vsmBadgeW, 38, vsmBadge, {
      bg: isP2Pick ? '#2b1608' : '#1c1808',
      border: isP2Pick ? COL.orange : COL.gold,
      color: isP2Pick ? '#ffb866' : COL.gold,
      font: FONT.BODY,
    });

    if (vsm.rightPill) {
      const isFee = vsm.entryFee > 0;
      this._drawPill(ctx, fx + fw - 24 - vsmRightW, fy + 16, vsmRightW, 38, vsm.rightPill, {
        bg: isFee ? '#0c2616' : '#0c2438',
        border: isFee ? '#38d86b' : COL.cyan,
        color: isFee ? COL.green : COL.cyan,
        font: FONT.BODY,
      });
    }

    // Event Title & Rule Subtitle
    ctx.font = FONT.HEAD;
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(this._fitText(ctx, vsm.title || 'CHOOSE YOUR RIDE', innerW), innerX, fy + 64);

    ctx.font = FONT.SMALL;
    ctx.fillStyle = COL.textDim;
    ctx.fillText(this._fitText(ctx, vsm.subtitle || 'SELECT A LEGAL VEHICLE TO CONTINUE', innerW), innerX, fy + 94);

    const listTopY = fy + 122;
    const entries = Array.isArray(vsm.entries) ? vsm.entries : [];
    const hasError = Boolean(vsm.errorText);

    if (entries.length === 0) {
      const boxH = 170;
      const boxY = listTopY + 90;
      this._drawSubPanel(ctx, innerX, boxY, innerW, boxH, '#301018', COL.red);

      ctx.font = FONT.HEAD;
      ctx.fillStyle = '#ff9c9c';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText('NO LEGAL VEHICLES AVAILABLE', UI_W * 0.5, boxY + 26);

      ctx.font = FONT.BODY;
      ctx.fillStyle = '#f4f8ff';
      ctx.textAlign = 'left';
      this._drawWrappedText(
        ctx,
        vsm.emptyMessage || 'No race-ready vehicles in your Garage.',
        innerX + 28,
        boxY + 72,
        innerW - 56,
        28,
        3
      );
    } else {
      const cardH = 74;
      const gap = 8;
      entries.forEach((entry, i) => {
        const cy = listTopY + i * (cardH + gap);
        const id = `veh-select-${i}`;
        const hovered = this._isHovered(id);
        const focused = this._isFocused(id, focusId) || (!focusId && !this.hoveredId && i === vm.vehicleSelectIdx && !hasError);
        const disabled = hasError || Boolean(vsm.busy);

        // Shadow
        ctx.fillStyle = COL.black;
        ctx.fillRect(innerX + 4, cy + 4, innerW, cardH);

        // Card Fill (red highlight when focused/hovered)
        if (disabled) {
          ctx.fillStyle = '#151c2e';
        } else if (hovered || focused) {
          ctx.fillStyle = '#c92a2a';
        } else {
          ctx.fillStyle = '#0e1d42';
        }
        ctx.fillRect(innerX, cy, innerW, cardH);

        // Border
        ctx.strokeStyle = disabled
          ? '#3a4a66'
          : ((hovered || focused) ? COL.gold : '#4e73b5');
        ctx.lineWidth = (hovered || focused) ? 3 : 2;
        ctx.strokeRect(innerX + 1, cy + 1, innerW - 2, cardH - 2);

        const st = entry.stats;
        const previewX = innerX + 10;
        const previewY = cy + 5;
        const previewW = 86;
        const previewH = cardH - 10;
        this._drawSubPanel(ctx, previewX, previewY, previewW, previewH, '#081024', (entry.color && entry.color.hex) || '#4e73b5');
        if (vm.garage) {
          const colorIdx = entry.colorIdx != null ? entry.colorIdx : getBuildColorIdx(entry.build);
          vm.garage.drawChassisPreview(ctx, previewX, previewY, previewW, previewH, st.body, colorIdx, st.liftNorm);
        }

        const contentX = previewX + previewW + 14;

        // Top Row: # + Name + Chassis + Tags (left) | MPH + Trans (right)
        ctx.font = FONT.HEAD;
        ctx.fillStyle = disabled ? '#8b99b2' : '#ffffff';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        const nameTxt = `${i + 1}. ${entry.build.name}`;
        const fittedName = this._fitText(ctx, nameTxt, 280);
        ctx.fillText(fittedName, contentX, cy + 9);
        const nameW = ctx.measureText(fittedName).width;

        ctx.font = FONT.SMALL;
        ctx.fillStyle = (hovered || focused) ? '#ffe6e6' : COL.textDim;
        const chTxt = `(${st.chassisDef.name})`;
        const fittedCh = this._fitText(ctx, chTxt, 155);
        ctx.fillText(fittedCh, contentX + nameW + 8, cy + 15);
        const chW = ctx.measureText(fittedCh).width;

        let tagX = contentX + nameW + chW + 16;
        if (vsm.playerNum === 2 && vsm.p1PickedBuildIdx === entry.buildIdx) {
          this._drawPill(ctx, tagX, cy + 10, 82, 24, 'P1 PICK', {
            bg: '#0c2438',
            border: COL.cyan,
            color: COL.cyan,
            font: FONT.SMALL,
          });
          tagX += 90;
        }
        if (st.isOverweight) {
          this._drawPill(ctx, tagX, cy + 10, 116, 24, 'OVERWEIGHT', {
            bg: '#381e08',
            border: COL.orange,
            color: COL.orange,
            font: FONT.SMALL,
          });
        }

        ctx.font = FONT.BODY;
        ctx.fillStyle = disabled ? '#7f8da6' : ((hovered || focused) ? COL.gold : COL.cyan);
        ctx.textAlign = 'right';
        ctx.fillText(`${entry.mph} MPH  •  ${st.transmissionMode}`, innerX + innerW - 14, cy + 12);

        // Bottom Row: 4 Stat Ratings (left) + Weight (right)
        ctx.font = FONT.SMALL;
        ctx.textAlign = 'left';
        ctx.fillStyle = '#dce8ff';
        const statsLine = `LIFT ${st.stars.lift.toFixed(1)}★   HND ${st.stars.handling.toFixed(1)}★   TRQ ${st.stars.torque.toFixed(1)}★   PWR ${st.stars.power.toFixed(1)}★`;
        ctx.fillText(statsLine, contentX, cy + 46);

        ctx.textAlign = 'right';
        ctx.fillStyle = st.isOverweight ? COL.orange : ((hovered || focused) ? '#ffe6e6' : COL.textDim);
        ctx.fillText(
          `WT ${st.totalWeight.toLocaleString()} / ${st.maxWeight.toLocaleString()} LBS`,
          innerX + innerW - 14,
          cy + 46
        );

        this._registerHit({
          id,
          x: innerX,
          y: cy,
          w: innerW,
          h: cardH,
          disabled,
          onClick: () => vm.actions.selectVehicleEntry(i),
        });
      });
    }

    // Optional error banner (e.g. insufficient cash on Play Again)
    if (vsm.errorText) {
      const errY = fy + fh - 114;
      this._drawSubPanel(ctx, innerX, errY, innerW, 42, '#401014', COL.red);
      ctx.font = FONT.BODY;
      ctx.fillStyle = '#ff9c9c';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(this._fitText(ctx, vsm.errorText, innerW - 24), UI_W * 0.5, errY + 21);
    }

    // Footer Buttons
    const btnY = fy + fh - 60;
    const showGarageBtn = entries.length === 0 && vsm.canGoToGarage;
    const showRemoveP2Btn = entries.length === 0 && vsm.canRemovePlayer2;
    if (showRemoveP2Btn) {
      const btnW = 260;
      this._drawButton(ctx, {
        id: 'veh-select-remove-p2',
        x: Math.round(UI_W * 0.5 - btnW - 10),
        y: btnY,
        w: btnW,
        h: DIM.BTN_H,
        label: 'REMOVE PLAYER 2',
        variant: 'gold',
        font: FONT.BODY,
        disabled: Boolean(vsm.busy),
        focusId,
        onClick: vm.actions.removePlayer2FromVehicleSelect,
      });
      this._drawButton(ctx, {
        id: 'veh-select-cancel',
        x: Math.round(UI_W * 0.5 + 10),
        y: btnY,
        w: 220,
        h: DIM.BTN_H,
        label: 'BACK',
        variant: 'danger',
        font: FONT.BODY,
        focusId,
        onClick: vm.actions.closeVehicleSelect,
      });
    } else if (showGarageBtn) {
      const btnW = 220;
      this._drawButton(ctx, {
        id: 'veh-select-garage',
        x: Math.round(UI_W * 0.5 - btnW - 10),
        y: btnY,
        w: btnW,
        h: DIM.BTN_H,
        label: 'GO TO GARAGE',
        variant: 'secondary',
        font: FONT.BODY,
        focusId,
        onClick: vm.actions.goToGarageFromVehicleSelect,
      });
      this._drawButton(ctx, {
        id: 'veh-select-cancel',
        x: Math.round(UI_W * 0.5 + 10),
        y: btnY,
        w: btnW,
        h: DIM.BTN_H,
        label: 'BACK',
        variant: 'danger',
        font: FONT.BODY,
        focusId,
        onClick: vm.actions.closeVehicleSelect,
      });
    } else {
      this._drawButton(ctx, {
        id: 'veh-select-cancel',
        x: Math.round(UI_W * 0.5 - 110),
        y: btnY,
        w: 220,
        h: DIM.BTN_H,
        label: 'BACK',
        variant: 'danger',
        font: FONT.BODY,
        focusId,
        onClick: vm.actions.closeVehicleSelect,
      });
    }
  }

  // -------------------------------------------------------------------------
  // 10B. SETTINGS MODAL (AUDIO / CONTROLS / GENERAL)
  // -------------------------------------------------------------------------
  _drawSettingsTabBar(ctx, vm, focusId, fx, fy, fw) {
    const tab = vm.settingsTab || 'audio';
    // Header row: [BACK] [SETTINGS] [AUDIO] [CONTROLS] [GENERAL] — BACK leads like other menus
    this._drawButton(ctx, {
      id: 'settings-close-btn',
      x: fx + 18,
      y: fy + 16,
      w: 110,
      h: 38,
      label: 'BACK',
      variant: 'danger',
      font: FONT.BODY,
      focusId,
      onClick: vm.actions.closeSettings,
    });
    this._drawPill(ctx, fx + 140, fy + 16, 140, 38, 'SETTINGS', {
      bg: '#1c1808',
      border: COL.gold,
      color: COL.gold,
      font: FONT.BODY,
    });

    // Equal 8px gaps: AUDIO @292 w112 → CONTROLS @412 → GENERAL @532
    const tabs = [
      { id: 'settings-tab-audio', key: 'audio', label: 'AUDIO', x: fx + 292 },
      { id: 'settings-tab-controls', key: 'controls', label: 'CONTROLS', x: fx + 412 },
      { id: 'settings-tab-general', key: 'general', label: 'GENERAL', x: fx + 532 },
    ];
    tabs.forEach((t) => {
      this._drawButton(ctx, {
        id: t.id,
        x: t.x,
        y: fy + 16,
        w: 112,
        h: 38,
        label: t.label,
        variant: tab === t.key ? 'gold' : 'secondary',
        font: FONT.SMALL,
        focusId,
        onClick: () => vm.actions.setSettingsTab(t.key),
      });
    });
  }

  _renderSettingsModal(ctx, vm, focusId) {
    const tab = vm.settingsTab || 'audio';
    if (tab === 'controls') {
      this._renderControlsModal(ctx, vm, focusId);
      return;
    }
    if (tab === 'general') {
      this._renderGeneralSettingsModal(ctx, vm, focusId);
      return;
    }
    this._renderAudioSettingsModal(ctx, vm, focusId);
  }

  _renderGeneralSettingsModal(ctx, vm, focusId) {
    ctx.fillStyle = 'rgba(4, 7, 14, 0.85)';
    ctx.fillRect(0, 0, UI_W, UI_H);

    const fw = 740;
    const fh = 420;
    const fx = Math.round((UI_W - fw) * 0.5);
    const fy = Math.round((UI_H - fh) * 0.5);
    this._drawFrame(ctx, fx, fy, fw, fh);
    this._drawSettingsTabBar(ctx, vm, focusId, fx, fy, fw);

    const panelX = fx + 18;
    const panelY = fy + 70;
    const panelW = fw - 36;
    const panelH = 330;
    this._drawSubPanel(ctx, panelX, panelY, panelW, panelH, '#0c1633', '#2d4c94');

    ctx.font = FONT.BODY;
    ctx.fillStyle = COL.cyan;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('GAME & DISPLAY', UI_W * 0.5, panelY + 36);

    const btnH = DIM.BTN_H;
    const startY = panelY + 66;

    const checkW = 320;
    this._drawCheckbox(ctx, {
      id: 'settings-camera-effects-btn',
      x: Math.round(UI_W * 0.5 - checkW * 0.5),
      y: startY,
      w: checkW,
      h: btnH,
      label: 'CAMERA ROLL',
      checked: vm.cameraEffectsEnabled !== false,
      focusId,
      onClick: vm.actions.toggleCameraEffects,
    });
    ctx.font = FONT.SMALL;
    ctx.fillStyle = COL.textDim;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('Bank & look into turns, surge on throttle/brake', UI_W * 0.5, startY + btnH + 20);

    const aspectY = startY + btnH + 42;
    this._drawCheckbox(ctx, {
      id: 'settings-aspect43-btn',
      x: Math.round(UI_W * 0.5 - checkW * 0.5),
      y: aspectY,
      w: checkW,
      h: btnH,
      label: '4:3 MODE',
      checked: Boolean(vm.aspect43Enabled),
      focusId,
      onClick: vm.actions.toggleAspect43,
    });
    ctx.font = FONT.SMALL;
    ctx.fillStyle = COL.textDim;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('Draw at 400x300 for 4:3 screens (this device)', UI_W * 0.5, aspectY + btnH + 20);

    const btnW = 200;
    this._drawButton(ctx, {
      id: 'career-reset-btn',
      x: Math.round(UI_W * 0.5 - btnW * 0.5),
      y: aspectY + btnH + 40,
      w: btnW,
      h: btnH,
      label: 'RESET CAREER',
      variant: 'danger',
      font: FONT.SMALL,
      focusId,
      onClick: vm.actions.resetCareer,
    });
  }

  // Focusable checkbox row: a standard button body with a check box drawn at its left edge.
  _drawCheckbox(ctx, opts) {
    const { x, y, w, h = DIM.BTN_H, checked = false } = opts;
    const boxSize = 24;
    const boxX = x + 14;
    this._drawButton(ctx, {
      ...opts,
      h,
      variant: 'secondary',
      font: opts.font || FONT.BODY,
      align: 'left',
      padX: boxSize + 28,
    });
    const boxY = Math.round(y + (h - boxSize) * 0.5);
    ctx.save();
    ctx.fillStyle = COL.black;
    ctx.fillRect(boxX + 2, boxY + 2, boxSize, boxSize);
    ctx.fillStyle = checked ? COL.gold : '#0c1633';
    ctx.fillRect(boxX, boxY, boxSize, boxSize);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2;
    ctx.strokeRect(boxX + 1, boxY + 1, boxSize - 2, boxSize - 2);
    if (checked) {
      ctx.strokeStyle = '#1c1000';
      ctx.lineWidth = 4;
      ctx.lineCap = 'square';
      ctx.beginPath();
      ctx.moveTo(boxX + 6, boxY + 12);
      ctx.lineTo(boxX + 10, boxY + 17);
      ctx.lineTo(boxX + 18, boxY + 7);
      ctx.stroke();
    }
    ctx.restore();
  }

  _renderSponsorModal(ctx, vm, focusId) {
    ctx.fillStyle = 'rgba(4, 7, 14, 0.88)';
    ctx.fillRect(0, 0, UI_W, UI_H);

    const fw = 720;
    const fh = 360;
    const fx = Math.round((UI_W - fw) * 0.5);
    const fy = Math.round((UI_H - fh) * 0.5);
    this._drawFrame(ctx, fx, fy, fw, fh);

    this._drawPill(ctx, fx + 18, fy + 16, 220, 38, 'SPONSORSHIP', {
      bg: '#1c1808',
      border: COL.gold,
      color: COL.gold,
      font: FONT.BODY,
    });

    const text = String(vm.sponsorModalText || '');
    ctx.font = FONT.BODY;
    ctx.fillStyle = COL.text;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    const maxW = fw - 56;
    const words = text.split(' ');
    let line = '';
    let ly = fy + 78;
    for (const w of words) {
      const test = line ? `${line} ${w}` : w;
      if (ctx.measureText(test).width > maxW && line) {
        ctx.fillText(line, fx + 28, ly);
        line = w;
        ly += 28;
      } else {
        line = test;
      }
    }
    if (line) ctx.fillText(line, fx + 28, ly);

    this._drawButton(ctx, {
      id: 'sponsor-ack-btn',
      x: Math.round(UI_W * 0.5 - 110),
      y: fy + fh - 72,
      w: 220,
      h: DIM.BTN_H,
      label: 'I UNDERSTAND',
      variant: 'gold',
      font: FONT.BODY,
      focusId,
      onClick: vm.actions.ackSponsor,
    });
  }

  _renderMorningModal(ctx, vm, focusId) {
    const mm = vm.morningModal;
    const ev = (mm && mm.event) || {};
    ctx.fillStyle = 'rgba(4, 7, 14, 0.85)';
    ctx.fillRect(0, 0, UI_W, UI_H);

    const fw = 720;
    const fh = 360;
    const fx = Math.round((UI_W - fw) * 0.5);
    const fy = Math.round((UI_H - fh) * 0.5);
    this._drawFrame(ctx, fx, fy, fw, fh);

    const KIND_COLORS = {
      tow: COL.red,
      softLock: COL.red,
      sleptIn: COL.cyan,
      shipmentToday: COL.cyan,
      delivered: COL.green,
      faceSpace: COL.green,
      ticketSales: COL.green,
      ticketPriceUp: COL.gold,
      ticketPriceDown: COL.cyan,
      tournamentDay: COL.gold,
      contest: COL.gold,
      tournament: COL.gold,
    };
    const accent = KIND_COLORS[ev.kind] || COL.gold;

    ctx.font = FONT.BODY;
    const title = String(ev.title || 'NOTICE');
    const titleW = Math.min(fw - 260, Math.max(180, Math.ceil(ctx.measureText(title).width) + 40));
    this._drawPill(ctx, fx + 18, fy + 16, titleW, 38, title, {
      bg: '#0c1220',
      border: accent,
      color: accent,
      font: FONT.BODY,
    });

    const counter = `${mm.dateLabel || ''}  ${mm.index + 1}/${mm.total}`.trim();
    ctx.font = FONT.SMALL || FONT.BODY;
    const counterW = Math.ceil(ctx.measureText(counter).width) + 32;
    this._drawPill(ctx, fx + fw - 18 - counterW, fy + 20, counterW, 30, counter, {
      bg: '#0c1220',
      border: COL.textDim,
      color: COL.textDim,
      font: FONT.SMALL || FONT.BODY,
    });

    ctx.font = FONT.BODY;
    ctx.fillStyle = COL.text;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    const maxW = fw - 56;
    const words = String(ev.text || '').split(' ');
    let line = '';
    let ly = fy + 84;
    for (const w of words) {
      const test = line ? `${line} ${w}` : w;
      if (ctx.measureText(test).width > maxW && line) {
        ctx.fillText(line, fx + 28, ly);
        line = w;
        ly += 30;
      } else {
        line = test;
      }
    }
    if (line) ctx.fillText(line, fx + 28, ly);

    const isLast = mm.index >= mm.total - 1;
    this._drawButton(ctx, {
      id: 'morning-next-btn',
      x: Math.round(UI_W * 0.5 - 110),
      y: fy + fh - 72,
      w: 220,
      h: DIM.BTN_H,
      label: isLast ? 'START DAY' : 'NEXT',
      variant: 'gold',
      font: FONT.BODY,
      focusId,
      onClick: vm.actions.nextMorning,
    });
  }

  _dialoguePortraitSrc(speakerId) {
    return speakerId ? `assets/gfx/dialogue/${speakerId}.png` : '';
  }

  _dialoguePortrait(speakerId) {
    const src = this._dialoguePortraitSrc(speakerId);
    if (!src) return null;
    if (!this._dialoguePortraits[speakerId]) {
      const img = new Image();
      img.src = src;
      this._dialoguePortraits[speakerId] = img;
    }
    const img = this._dialoguePortraits[speakerId];
    return img.complete && img.naturalWidth ? img : null;
  }

  _renderDialogue(ctx, vm, focusId) {
    const d = vm.dialogue;
    ctx.fillStyle = 'rgba(4, 8, 18, 0.42)';
    ctx.fillRect(0, 0, UI_W, UI_H);

    const portrait = this._dialoguePortrait(d.speakerId);
    if (portrait) {
      const maxH = 680;
      const maxW = 420;
      const scale = Math.min(maxH / portrait.naturalHeight, maxW / portrait.naturalWidth);
      const dw = Math.round(portrait.naturalWidth * scale);
      const dh = Math.round(portrait.naturalHeight * scale);
      ctx.drawImage(portrait, 18, UI_H - dh, dw, dh);
    }

    const fx = 56;
    const fy = 508;
    const fw = 1168;
    const fh = 188;
    this._drawFrame(ctx, fx, fy, fw, fh, COL.frameBg, this._isFocused('dialogue-continue', focusId) || this._isHovered('dialogue-continue') ? COL.gold : COL.frameBorder);

    if (d.speakerName) {
      ctx.font = FONT.BODY;
      const nameW = Math.min(360, Math.max(140, Math.ceil(ctx.measureText(d.speakerName).width) + 36));
      this._drawPill(ctx, fx + 18, fy - 18, nameW, 36, d.speakerName, {
        bg: '#0c1220',
        border: COL.gold,
        color: COL.gold,
        font: FONT.BODY,
      });
    }

    ctx.font = FONT.BODY;
    ctx.fillStyle = COL.text;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    this._drawWrappedText(ctx, d.visibleText || '', fx + 28, fy + 36, fw - 56, 28, 4);

    if (d.pageComplete && this.cursorBlink < 0.55) {
      ctx.fillStyle = COL.gold;
      ctx.beginPath();
      ctx.moveTo(fx + fw - 42, fy + fh - 36);
      ctx.lineTo(fx + fw - 26, fy + fh - 36);
      ctx.lineTo(fx + fw - 34, fy + fh - 22);
      ctx.closePath();
      ctx.fill();
    }

    this._registerHit({
      id: 'dialogue-continue',
      x: 0,
      y: 0,
      w: UI_W,
      h: UI_H,
      hoverSound: false,
      cursor: 'pointer',
      onClick: vm.actions && vm.actions.advanceDialogue,
    });
    void focusId;
  }

  _renderAudioSettingsModal(ctx, vm, focusId) {
    ctx.fillStyle = 'rgba(4, 7, 14, 0.85)';
    ctx.fillRect(0, 0, UI_W, UI_H);

    const fw = 740;
    const fh = 508;
    const fx = Math.round((UI_W - fw) * 0.5);
    const fy = Math.round((UI_H - fh) * 0.5);
    this._drawFrame(ctx, fx, fy, fw, fh);
    this._drawSettingsTabBar(ctx, vm, focusId, fx, fy, fw);

    const vols = vm.audioVolumes || { bgm: 0.5, sfx: 1, radio: 1, engine: 1 };
    const rows = [
      { key: 'bgm', label: 'BGM MUSIC' },
      { key: 'sfx', label: 'GAME SOUND' },
      { key: 'radio', label: 'RADIO CALLOUT' },
      { key: 'engine', label: 'ENGINE' },
    ];

    this._drawButton(ctx, {
      id: 'audio-mute-btn',
      x: fx + fw - 178,
      y: fy + 62,
      w: 160,
      h: 36,
      label: vm.muted ? 'UNMUTE ALL' : 'MUTE ALL',
      variant: vm.muted ? 'danger' : 'secondary',
      font: FONT.SMALL,
      focusId,
      onClick: vm.actions.toggleMute,
    });

    const panelX = fx + 18;
    const panelY = fy + 106;
    const panelW = fw - 36;
    const panelH = 286;
    this._drawSubPanel(ctx, panelX, panelY, panelW, panelH, '#0c1633', '#2d4c94');

    const rowH = 62;
    const rowGap = 6;
    const startY = panelY + 12;

    rows.forEach((row, idx) => {
      const ry = startY + idx * (rowH + rowGap);
      const rx = panelX + 12;
      const rw = panelW - 24;
      const rowFocusId = `audio-row-${idx}`;
      const isFocused = focusId === rowFocusId;
      const val = Math.max(0, Math.min(1, Number(vols[row.key] ?? 1)));
      const pct = Math.round(val * 100);

      // Row background
      ctx.fillStyle = isFocused ? '#1a2f63' : '#101d42';
      ctx.fillRect(rx, ry, rw, rowH);
      ctx.strokeStyle = isFocused ? COL.gold : '#2b4570';
      ctx.lineWidth = isFocused ? 3 : 2;
      ctx.strokeRect(rx + 1, ry + 1, rw - 2, rowH - 2);

      // Label
      ctx.font = FONT.BODY;
      ctx.fillStyle = isFocused ? COL.gold : COL.text;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(row.label, rx + 14, ry + rowH * 0.5 + 1);

      // Controls geometry: [-] [slider bar] [+] [100%]
      const decX = rx + 214;
      const btnY = ry + Math.round((rowH - 36) * 0.5);
      const btnW = 40;
      const btnH = 36;

      this._drawButton(ctx, {
        id: `audio-dec-${row.key}`,
        x: decX,
        y: btnY,
        w: btnW,
        h: btnH,
        label: '-',
        variant: 'secondary',
        font: FONT.HEAD,
        focusId,
        onClick: () => vm.actions.adjustAudioVolume(row.key, -0.05),
      });

      const barX = decX + btnW + 12;
      const barW = 264;
      const barH = 26;
      const barY = ry + Math.round((rowH - barH) * 0.5);

      const sliderId = `audio-slider-${row.key}`;
      const isHovered = this.hoveredId === sliderId || (this.activeDragItem && this.activeDragItem.id === sliderId);

      // Slider track
      ctx.fillStyle = '#070e21';
      ctx.fillRect(barX, barY, barW, barH);
      ctx.strokeStyle = isHovered || isFocused ? COL.gold : '#4a6ba3';
      ctx.lineWidth = 2;
      ctx.strokeRect(barX + 1, barY + 1, barW - 2, barH - 2);

      // Filled portion
      const innerX = barX + 4;
      const innerY = barY + 4;
      const innerW = barW - 8;
      const innerH = barH - 8;
      const fillW = Math.round(innerW * val);
      if (fillW > 0) {
        ctx.fillStyle = vm.muted ? '#4a5670' : (isFocused ? COL.gold : COL.cyan);
        ctx.fillRect(innerX, innerY, fillW, innerH);
        // 16-bit top highlight stripe
        ctx.fillStyle = vm.muted ? '#63718f' : '#ffffff';
        ctx.globalAlpha = 0.28;
        ctx.fillRect(innerX, innerY, fillW, 4);
        ctx.globalAlpha = 1;
      }

      // Quarter tick marks (25%, 50%, 75%)
      ctx.fillStyle = 'rgba(255, 255, 255, 0.22)';
      for (let t = 1; t <= 3; t++) {
        const tx = Math.round(innerX + innerW * (t * 0.25));
        ctx.fillRect(tx, innerY, 2, innerH);
      }

      // Slider thumb
      const thumbW = 10;
      const thumbX = Math.round(innerX + fillW - thumbW * 0.5);
      ctx.fillStyle = isHovered || isFocused ? '#ffffff' : COL.frameBorder;
      ctx.fillRect(thumbX, barY - 2, thumbW, barH + 4);
      ctx.strokeStyle = COL.black;
      ctx.lineWidth = 2;
      ctx.strokeRect(thumbX, barY - 2, thumbW, barH + 4);

      this.hitItems.push({
        id: sliderId,
        x: barX - 4,
        y: barY - 6,
        w: barW + 8,
        h: barH + 12,
        cursor: 'ew-resize',
        hoverSound: false,
        onDrag: (px) => {
          const ratio = Math.max(0, Math.min(1, (px - innerX) / innerW));
          vm.actions.setAudioVolume(row.key, ratio);
        },
      });

      const incX = barX + barW + 12;
      this._drawButton(ctx, {
        id: `audio-inc-${row.key}`,
        x: incX,
        y: btnY,
        w: btnW,
        h: btnH,
        label: '+',
        variant: 'secondary',
        font: FONT.HEAD,
        focusId,
        onClick: () => vm.actions.adjustAudioVolume(row.key, 0.05),
      });

      // Percentage readout
      ctx.font = FONT.BODY;
      ctx.fillStyle = (vm.muted || pct === 0) ? COL.red : (isFocused ? COL.gold : COL.cyan);
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(`${pct}%`, rx + rw - 12, ry + rowH * 0.5 + 1);
    });

    // Mute status line
    if (vm.muted) {
      ctx.font = FONT.SMALL;
      ctx.fillStyle = COL.red;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('AUDIO MUTED', UI_W * 0.5, panelY + panelH + 24);
    }

    // Audio-only actions (display/career live under GENERAL)
    const btnW = 160;
    const btnGap = 12;
    const btnY = fy + fh - 58;
    const rowStart = Math.round(UI_W * 0.5 - (btnW * 2 + btnGap) * 0.5);
    this._drawButton(ctx, {
      id: 'audio-restart-btn',
      x: rowStart,
      y: btnY,
      w: btnW,
      h: DIM.BTN_H,
      label: 'RESTART AUDIO',
      variant: 'secondary',
      font: FONT.SMALL,
      focusId,
      onClick: vm.actions.restartAudio,
    });
    this._drawButton(ctx, {
      id: 'audio-reset-btn',
      x: rowStart + btnW + btnGap,
      y: btnY,
      w: btnW,
      h: DIM.BTN_H,
      label: 'RESET AUDIO',
      variant: 'secondary',
      font: FONT.SMALL,
      focusId,
      onClick: vm.actions.resetAudioVolumes,
    });
  }

  // -------------------------------------------------------------------------
  // 10C. CONTROLS SCHEME MODAL (16-BIT SNES CONTROLLER & KEYBOARD)
  // -------------------------------------------------------------------------
  _drawControlCallout(ctx, { points, keyLabel, actionLabel, align = 'left', active = false, bounds = null }) {
    if (!points || points.length < 2) return;

    const lineCol = active ? COL.gold : '#ff3838';
    const tip = points[0];
    const prev = points[1];
    const end = points[points.length - 1];

    ctx.save();
    ctx.lineCap = 'square';
    ctx.lineJoin = 'miter';

    // Crisp dark outline behind red leader line so it pops on both shell & dark bg
    ctx.beginPath();
    ctx.moveTo(points[0][0], points[0][1]);
    for (let i = 1; i < points.length; i++) {
      ctx.lineTo(points[i][0], points[i][1]);
    }
    ctx.strokeStyle = COL.black;
    ctx.lineWidth = 6;
    ctx.stroke();

    // Bright 16-bit red (or gold when pressed) leader line
    ctx.strokeStyle = lineCol;
    ctx.lineWidth = 3;
    ctx.stroke();

    // Crisp 16-bit arrowhead pointing directly at the button/key
    const dx = tip[0] - prev[0];
    const dy = tip[1] - prev[1];
    const len = Math.hypot(dx, dy) || 1;
    const ux = dx / len;
    const uy = dy / len;
    const px = -uy;
    const py = ux;
    const headLen = 9;
    const headW = 5.5;
    const bx = tip[0] - ux * headLen;
    const by = tip[1] - uy * headLen;

    ctx.beginPath();
    ctx.moveTo(tip[0], tip[1]);
    ctx.lineTo(bx + px * headW, by + py * headW);
    ctx.lineTo(bx - px * headW, by - py * headW);
    ctx.closePath();
    ctx.fillStyle = COL.black;
    ctx.lineWidth = 2;
    ctx.strokeStyle = COL.black;
    ctx.stroke();
    ctx.fillStyle = lineCol;
    ctx.fill();

    // Label pill at end of callout
    ctx.font = FONT.SMALL;
    const keyW = keyLabel ? Math.ceil(ctx.measureText(keyLabel).width) : 0;
    const sepW = keyLabel && actionLabel ? 10 : 0;
    const actW = actionLabel ? Math.ceil(ctx.measureText(actionLabel).width) : 0;
    const padX = 10;
    const boxW = padX * 2 + keyW + sepW + actW;
    const boxH = 28;

    let bx0;
    if (align === 'right') {
      bx0 = Math.round(end[0] - boxW - 4);
    } else if (align === 'center') {
      bx0 = Math.round(end[0] - boxW * 0.5);
    } else {
      bx0 = Math.round(end[0] + 4);
    }
    let by0 = Math.round(end[1] - boxH * 0.5);

    if (bounds) {
      bx0 = Math.max(bounds.x + 6, Math.min(bounds.x + bounds.w - boxW - 6, bx0));
      by0 = Math.max(bounds.y + 6, Math.min(bounds.y + bounds.h - boxH - 6, by0));
    }

    // 16-bit shadow + box
    ctx.fillStyle = COL.black;
    ctx.fillRect(bx0 + 3, by0 + 3, boxW, boxH);
    ctx.fillStyle = active ? '#282008' : '#101d42';
    ctx.fillRect(bx0, by0, boxW, boxH);
    ctx.strokeStyle = active ? COL.gold : '#ff4d4d';
    ctx.lineWidth = 2;
    ctx.strokeRect(bx0 + 1, by0 + 1, boxW - 2, boxH - 2);

    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const textY = by0 + boxH * 0.5 + 1;
    let tx = bx0 + padX;
    if (keyLabel) {
      ctx.fillStyle = active ? COL.green : COL.gold;
      ctx.fillText(keyLabel, tx, textY);
      tx += keyW + sepW;
    }
    if (actionLabel) {
      ctx.fillStyle = active ? '#ffffff' : COL.text;
      ctx.fillText(actionLabel, tx, textY);
    }

    ctx.restore();
  }

  _clearMobileDrivePreview() {
    this.mobileDrivePreview = null;
  }

  _updateMobileDrivePreview(mx, my, view, touch) {
    if (!this.mobileDrivePreview || !this.mobileDrivePreview.active) {
      this.mobileDrivePreview = {
        active: true,
        ox: mx,
        oy: my,
        x: mx,
        y: my,
        steer: 0,
        boost: false,
        brake: 0,
        throttle: 1,
      };
    }
    const p = this.mobileDrivePreview;
    p.x = mx;
    p.y = my;
    const dx = mx - p.ox;
    const dy = my - p.oy;
    const dead = Number(touch.steerDeadzonePx || 8) * view.scale;
    const full = Math.max(dead + 1, Number(touch.steerFullPx || 80) * view.scale);
    const bb = Number(touch.boostBrakeThresholdPx || 35) * view.scale;
    const adx = Math.abs(dx);
    let steer = 0;
    if (adx > dead) {
      // Billboard preview polarity (drag right → negative); race physics inverts this.
      steer = Math.max(-1, Math.min(1, -Math.sign(dx) * ((adx - dead) / (full - dead))));
    }
    p.steer = steer;
    p.boost = dy <= -bb;
    p.brake = dy >= bb ? 1 : 0;
    p.throttle = p.brake ? 0 : 1;
  }

  _renderMobileControlsPanel(ctx, vm, focusId, panelX, panelY, panelW, panelH) {
    const mobile = vm.mobileControls || { touch: {}, tilt: {} };
    const touch = mobile.touch || {};
    const tilt = mobile.tilt || {};
    const preview = vm.mobileTiltPreview || {};
    const tiltOn = Boolean(vm.mobileTiltEnabled);

    const pad = 12;
    const sideW = 250;
    const viewX = panelX + pad;
    const viewY = panelY + pad;
    const viewW = panelW - pad * 2 - sideW - 10;
    const viewH = panelH - pad * 2;
    const sideX = viewX + viewW + 10;
    const sideY = viewY;

    // --- Race-like preview stage ---
    const horizon = Math.round(viewY + viewH * 0.38);
    const sky = ctx.createLinearGradient(0, viewY, 0, horizon);
    sky.addColorStop(0, '#10204d');
    sky.addColorStop(1, '#bccde8');
    ctx.fillStyle = sky;
    ctx.fillRect(viewX, viewY, viewW, horizon - viewY);
    const ground = ctx.createLinearGradient(0, horizon, 0, viewY + viewH);
    ground.addColorStop(0, '#5a6e4a');
    ground.addColorStop(0.45, '#3d4a32');
    ground.addColorStop(1, '#1c2418');
    ctx.fillStyle = ground;
    ctx.fillRect(viewX, horizon, viewW, viewY + viewH - horizon);

    // Perspective road
    ctx.fillStyle = '#2a3038';
    ctx.beginPath();
    ctx.moveTo(viewX + viewW * 0.5 - 18, horizon);
    ctx.lineTo(viewX + viewW * 0.5 + 18, horizon);
    ctx.lineTo(viewX + viewW * 0.82, viewY + viewH);
    ctx.lineTo(viewX + viewW * 0.18, viewY + viewH);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 224, 71, 0.55)';
    ctx.setLineDash([10, 12]);
    ctx.beginPath();
    ctx.moveTo(viewX + viewW * 0.5, horizon + 4);
    ctx.lineTo(viewX + viewW * 0.5, viewY + viewH - 4);
    ctx.stroke();
    ctx.setLineDash([]);

    // Right-half drive hint
    ctx.fillStyle = 'rgba(56, 216, 107, 0.07)';
    ctx.fillRect(viewX + viewW * 0.5, viewY, viewW * 0.5, viewH);
    ctx.strokeStyle = 'rgba(56, 216, 107, 0.28)';
    ctx.strokeRect(viewX + viewW * 0.5 + 0.5, viewY + 0.5, viewW * 0.5 - 1, viewH - 1);
    ctx.font = FONT.SMALL;
    ctx.fillStyle = 'rgba(56, 216, 107, 0.7)';
    ctx.textAlign = 'center';
    ctx.fillText('TOUCH & DRAG TO DRIVE', viewX + viewW * 0.75, viewY + 18);

    ctx.strokeStyle = '#3d6bb5';
    ctx.lineWidth = 2;
    ctx.strokeRect(viewX + 1, viewY + 1, viewW - 2, viewH - 2);

    const drive = this.mobileDrivePreview;
    const touchSteer = drive && drive.active ? drive.steer : 0;
    const tiltSteer = tiltOn ? (Number(preview.steer) || 0) : 0;
    const steer = Math.abs(touchSteer) >= Math.abs(tiltSteer) ? touchSteer : tiltSteer;
    const boosting = Boolean((drive && drive.boost) || (tiltOn && preview.boost));
    // Drift smoke when tilting back (brake pitch) or dragging down on the drive pad.
    const drifting = Boolean((drive && drive.brake) || (tiltOn && preview.brake));
    const braking = drifting;

    const carAnchor = this._measureMobilePreviewCar(viewX, viewY, viewW, viewH);
    this._stepMobilePreviewFx(viewX, viewY, viewW, viewH, carAnchor, steer, boosting, drifting);
    // Smoke behind the car; boost sparks/speedlines in front — same layering as race.
    this._drawMobilePreviewFx(ctx, viewX, viewY, viewW, viewH, carAnchor, steer, 'smoke');
    this._drawMobilePreviewCar(ctx, vm, viewX, viewY, viewW, viewH, steer, boosting, braking, carAnchor);
    this._drawMobilePreviewFx(ctx, viewX, viewY, viewW, viewH, carAnchor, steer, 'boost');

    // Live status strip
    ctx.font = FONT.SMALL;
    ctx.textAlign = 'left';
    ctx.fillStyle = '#dce8ff';
    const status = `STEER ${steer.toFixed(2)}  ${boosting ? 'BOOST' : (drifting ? 'DRIFT' : (drive && drive.active ? 'GAS' : 'IDLE'))}${tiltOn ? '  • TILT ON' : ''}`;
    ctx.fillText(status, viewX + 12, viewY + viewH - 14);

    // Top-left: CENTER + TILT toggle
    this._drawButton(ctx, {
      id: 'mobile-calibrate-btn',
      x: viewX + 10,
      y: viewY + 10,
      w: 110,
      h: 34,
      label: 'CENTER',
      variant: 'gold',
      font: FONT.SMALL,
      focusId,
      onClick: vm.actions.calibrateMobileTilt,
    });
    this._drawButton(ctx, {
      id: 'mobile-tilt-toggle-btn',
      x: viewX + 128,
      y: viewY + 10,
      w: 110,
      h: 34,
      label: tiltOn ? 'TILT: ON' : 'TILT: OFF',
      variant: tiltOn ? 'gold' : 'secondary',
      font: FONT.SMALL,
      focusId,
      onClick: vm.actions.toggleMobileTiltPreview,
    });

    // Right-half interactive drive surface
    const scale = viewW / 480;
    this.hitItems.push({
      id: 'mobile-drive-surface',
      x: viewX + viewW * 0.5,
      y: viewY,
      w: viewW * 0.5,
      h: viewH,
      cursor: 'crosshair',
      hoverSound: false,
      onClick: () => {},
      onDrag: (mx, my) => {
        this._updateMobileDrivePreview(mx, my, { scale }, touch);
      },
    });

    if (drive && drive.active) {
      this._drawMobileDriveDiagram(ctx, drive, touch, scale);
    }

    // --- Side panel: sensitivity + invert ---
    ctx.fillStyle = '#0a1428';
    ctx.fillRect(sideX, sideY, sideW, viewH);
    ctx.strokeStyle = '#2d4c94';
    ctx.strokeRect(sideX + 0.5, sideY + 0.5, sideW - 1, viewH - 1);

    ctx.font = FONT.BODY;
    ctx.fillStyle = COL.gold;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText('SENSITIVITY', sideX + 14, sideY + 22);

    // UI shows 1.00× at the coded defaults (steer 2.0 / pitch 0.5) without
    // changing those internal multipliers — slider value is relative to baseline.
    const STEER_SENS_UI_BASE = 2;
    const PITCH_SENS_UI_BASE = 0.5;
    const steerInternal = Number(tilt.steerSensitivity ?? STEER_SENS_UI_BASE);
    const pitchInternal = Number(tilt.pitchSensitivity ?? PITCH_SENS_UI_BASE);
    this._drawMobileSensSlider(ctx, vm, focusId, {
      id: 'mobile-steer-sens',
      x: sideX + 14,
      y: sideY + 48,
      w: sideW - 28,
      label: 'SIDE TO SIDE',
      value: steerInternal / STEER_SENS_UI_BASE,
      onSet: (ui) => vm.actions.setMobileTiltValue('steerSensitivity', ui * STEER_SENS_UI_BASE),
    });
    this._drawMobileSensSlider(ctx, vm, focusId, {
      id: 'mobile-pitch-sens',
      x: sideX + 14,
      y: sideY + 128,
      w: sideW - 28,
      label: 'FORWARD / BACK',
      value: pitchInternal / PITCH_SENS_UI_BASE,
      onSet: (ui) => vm.actions.setMobileTiltValue('pitchSensitivity', ui * PITCH_SENS_UI_BASE),
    });

    this._drawButton(ctx, {
      id: 'mobile-invert-steer-btn',
      x: sideX + 14,
      y: sideY + 220,
      w: sideW - 28,
      h: 36,
      label: `INV STEER: ${tilt.invertSteer ? 'ON' : 'OFF'}`,
      variant: tilt.invertSteer ? 'gold' : 'secondary',
      font: FONT.SMALL,
      focusId,
      onClick: () => vm.actions.toggleMobileTiltInvert('steer'),
    });
    this._drawButton(ctx, {
      id: 'mobile-invert-pitch-btn',
      x: sideX + 14,
      y: sideY + 266,
      w: sideW - 28,
      h: 36,
      label: `INV PITCH: ${tilt.invertPitch ? 'ON' : 'OFF'}`,
      variant: tilt.invertPitch ? 'gold' : 'secondary',
      font: FONT.SMALL,
      focusId,
      onClick: () => vm.actions.toggleMobileTiltInvert('pitch'),
    });
    this._drawButton(ctx, {
      id: 'mobile-reset-btn',
      x: sideX + 14,
      y: sideY + viewH - 50,
      w: sideW - 28,
      h: 36,
      label: 'RESET',
      variant: 'danger',
      font: FONT.SMALL,
      focusId,
      onClick: vm.actions.resetMobileControls,
    });

    ctx.font = FONT.SMALL;
    ctx.fillStyle = COL.textDim;
    ctx.textAlign = 'left';
    const roll = Number(preview.adjRoll != null ? preview.adjRoll : preview.rawRoll) || 0;
    const pitch = Number(preview.adjPitch != null ? preview.adjPitch : preview.rawPitch) || 0;
    ctx.fillText(`TILT ${roll.toFixed(1)}° / ${pitch.toFixed(1)}°`, sideX + 14, sideY + 320);
  }

  _drawMobileSensSlider(ctx, vm, focusId, { id, x, y, w, label, value, onSet }) {
    const v = Math.max(0.4, Math.min(3, Number(value) || 1));
    const t = (v - 0.4) / (3 - 0.4);
    ctx.font = FONT.SMALL;
    ctx.fillStyle = COL.text;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, x, y + 8);
    ctx.textAlign = 'right';
    ctx.fillStyle = COL.cyan;
    ctx.fillText(`${v.toFixed(2)}×`, x + w, y + 8);

    const barY = y + 24;
    const barH = 26;
    ctx.fillStyle = '#070e21';
    ctx.fillRect(x, barY, w, barH);
    ctx.strokeStyle = '#4a6ba3';
    ctx.strokeRect(x + 0.5, barY + 0.5, w - 1, barH - 1);
    const fillW = Math.round((w - 8) * t);
    ctx.fillStyle = '#38d86b';
    if (fillW > 0) ctx.fillRect(x + 4, barY + 4, fillW, barH - 8);
    const thumbX = Math.round(x + 4 + (w - 8) * t - 5);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(thumbX, barY - 2, 10, barH + 4);

    this.hitItems.push({
      id,
      x: x - 4,
      y: barY - 6,
      w: w + 8,
      h: barH + 12,
      cursor: 'ew-resize',
      hoverSound: false,
      onDrag: (px) => {
        const ratio = Math.max(0, Math.min(1, (px - x) / w));
        onSet(0.4 + ratio * (3 - 0.4));
      },
    });
  }

  _measureMobilePreviewCar(viewX, viewY, viewW, viewH) {
    const scale = Math.min(viewW, viewH) / 90;
    const dw = Math.round(SPRITE_SHEET.frameW * scale);
    const dh = Math.round(SPRITE_SHEET.frameH * scale);
    const cx = viewX + viewW * 0.5;
    const dy = Math.round(viewY + viewH * 0.72 - dh * 0.86);
    return {
      cx,
      cy: dy + dh * 0.55,
      dx: Math.round(cx - dw * 0.5),
      dy,
      dw,
      dh,
    };
  }

  _drawMobilePreviewCar(ctx, vm, viewX, viewY, viewW, viewH, steer, boosting, braking, measured) {
    const assets = vm.assets;
    const sheet = (assets && assets.suvSheets && assets.suvSheets.get(VEHICLES[0].id))
      || (assets && assets.suvSheetImg);
    const car = measured || this._measureMobilePreviewCar(viewX, viewY, viewW, viewH);
    const { cx, dx, dy, dw, dh } = car;
    if (!sheet) {
      ctx.font = FONT.BODY;
      ctx.fillStyle = COL.textDim;
      ctx.textAlign = 'center';
      ctx.fillText('LOADING VEHICLE…', cx, viewY + viewH * 0.62);
      return car;
    }

    // Rear-view chase: frame 0 ≈ rear; steer yaws the billboard through side frames.
    const yawFrames = Math.round(steer * 3);
    const frame = ((yawFrames % SPRITE_SHEET.frames) + SPRITE_SHEET.frames) % SPRITE_SHEET.frames;

    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.fillStyle = 'rgba(0,0,0,0.45)';
    ctx.beginPath();
    ctx.ellipse(cx, dy + dh * 0.9, dw * 0.34, dh * 0.1, 0, 0, Math.PI * 2);
    ctx.fill();

    // In-race turbo exhaust glow while boosting
    if (boosting) {
      ctx.fillStyle = 'rgba(60, 235, 255, 0.55)';
      ctx.beginPath();
      ctx.ellipse(cx, dy + dh * 0.55, dw * 0.22, dh * 0.12, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    if (braking) ctx.globalAlpha = 0.82;
    ctx.drawImage(
      sheet,
      frame * SPRITE_SHEET.frameW,
      0,
      SPRITE_SHEET.frameW,
      SPRITE_SHEET.frameH,
      dx,
      dy,
      dw,
      dh
    );
    ctx.restore();

    if (boosting) {
      ctx.font = FONT.SMALL;
      ctx.fillStyle = '#52ffff';
      ctx.textAlign = 'center';
      ctx.fillText('BOOST', cx, dy - 8);
    } else if (braking) {
      ctx.font = FONT.SMALL;
      ctx.fillStyle = '#ff9a4d';
      ctx.textAlign = 'center';
      ctx.fillText('DRIFT', cx, dy - 8);
    }
    return car;
  }

  _stepMobilePreviewFx(viewX, viewY, viewW, viewH, car, steer, boosting, drifting) {
    if (!this.mobilePreviewFx) this.mobilePreviewFx = [];
    const particles = this.mobilePreviewFx;
    const dt = 1 / 60;
    const cx = car.cx;
    const cy = car.cy;
    const dw = car.dw || 64;
    const dh = car.dh || 48;

    // Match physics.js boost spark + >90 MPH speedline colors/rates.
    if (boosting) {
      if (Math.random() < 0.75) {
        particles.push({
          kind: 'spark',
          x: cx + (Math.random() - 0.5) * dw * 0.2,
          y: cy + dh * 0.12,
          vx: (Math.random() - 0.5) * 40,
          vy: 50 + Math.random() * 70,
          size: 2.8,
          color: '#4df7ff',
          life: 0.22,
          maxLife: 0.22,
        });
      }
      const spawnChance = 0.7;
      const count = Math.random() < 0.55 ? 2 : 1;
      for (let s = 0; s < count; s++) {
        if (s === 0 && Math.random() >= spawnChance) continue;
        let ang = Math.random() * Math.PI * 2;
        if (ang > 1.22 && ang < 1.92 && Math.random() < 0.72) {
          ang += ang < 1.57 ? -0.55 : 0.55;
        }
        particles.push({
          kind: 'speedline',
          angle: ang,
          dist: 64 + Math.random() * 44,
          vDist: 280 + Math.random() * 160,
          len: 12 + Math.random() * 14,
          size: Math.random() < 0.35 ? 2 : 1,
          color: Math.random() < 0.55 ? '#52ffff' : '#d8fcff',
          life: 0.16 + Math.random() * 0.14,
          maxLife: 0.18,
          tilt: steer * 0.35,
        });
      }
    }

    // Match physics.js tire-smoke drift plumes when sliding / tilting back.
    if (drifting && Math.random() < 0.65) {
      particles.push({
        kind: 'smoke',
        x: cx - dw * 0.15 + (Math.random() - 0.5) * dw * 0.35,
        y: cy + dh * 0.28 + (Math.random() - 0.5) * 8,
        vx: -steer * 30 + (Math.random() - 0.5) * 28,
        vy: 20 + Math.random() * 36,
        size: 3.2 + Math.random() * 2,
        color: '#d8e0ea',
        life: 0.34,
        maxLife: 0.34,
      });
    }

    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      p.life -= dt;
      if (p.life <= 0) {
        particles.splice(i, 1);
        continue;
      }
      if (p.kind === 'speedline') {
        p.dist += p.vDist * dt;
        p.vDist += 420 * dt;
        continue;
      }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vx *= 0.96;
      p.vy *= 0.94;
      if (p.kind === 'smoke') p.size += 18 * dt;
    }
    if (particles.length > 220) particles.splice(0, particles.length - 220);
  }

  _drawMobilePreviewFx(ctx, viewX, viewY, viewW, viewH, car, steer, layer = 'all') {
    const particles = this.mobilePreviewFx;
    if (!particles || !particles.length) return;
    const cx = car.cx;
    const horizonY = Math.round(viewY + viewH * 0.38);
    const focalCx = cx + steer * viewW * 0.08;
    const focalCy = horizonY + 42;
    const xAspect = 1.45;
    const yAspect = 0.85;
    const wantSmoke = layer === 'all' || layer === 'smoke';
    const wantBoost = layer === 'all' || layer === 'boost';

    ctx.save();
    ctx.beginPath();
    ctx.rect(viewX, viewY, viewW, viewH);
    ctx.clip();
    ctx.lineCap = 'butt';

    for (let i = 0; i < particles.length; i++) {
      const p = particles[i];
      const t = 1 - Math.max(0, Math.min(1, p.life / p.maxLife));
      if (p.kind === 'speedline') {
        if (!wantBoost) continue;
        const fadeIn = Math.min(1, t / 0.18);
        const fadeOut = Math.min(1, (1 - t) / 0.32);
        const alpha = fadeIn * fadeOut * 0.68;
        if (alpha <= 0.01) continue;
        const ang = p.angle + (steer * 0.35 - (p.tilt || 0)) * 0.45;
        const ca = Math.cos(ang);
        const sa = Math.sin(ang);
        const dist = p.dist;
        const streakLen = p.len * (0.55 + dist / 140);
        const x0 = focalCx + ca * dist * xAspect;
        const y0 = focalCy + sa * dist * yAspect;
        const x1 = x0 + (ca * xAspect + steer * 0.12) * streakLen;
        const y1 = y0 + sa * streakLen * yAspect;
        ctx.globalAlpha = alpha;
        ctx.strokeStyle = p.color;
        ctx.lineWidth = p.size;
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
        ctx.stroke();
        continue;
      }

      if (p.kind === 'smoke') {
        if (!wantSmoke) continue;
      } else if (!wantBoost) {
        continue;
      }

      const alpha = Math.max(0, Math.min(1, p.life / p.maxLife)) * (p.kind === 'smoke' ? 0.55 : 0.85);
      ctx.globalAlpha = alpha;
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  _drawMobileDriveDiagram(ctx, drive, touch, scale) {
    const ox = drive.ox;
    const oy = drive.oy;
    const x = drive.x;
    const y = drive.y;
    const dz = Number(touch.steerDeadzonePx || 8) * scale;
    const full = Number(touch.steerFullPx || 80) * scale;
    const bb = Number(touch.boostBrakeThresholdPx || 35) * scale;

    ctx.save();
    ctx.globalAlpha = 0.9;
    ctx.strokeStyle = 'rgba(255,255,255,0.35)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(ox, oy, Math.max(2, dz), 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = '#52ffff';
    ctx.beginPath();
    ctx.arc(ox, oy, Math.max(3, full), 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = '#ffe047';
    ctx.beginPath();
    ctx.moveTo(ox - full, oy - bb);
    ctx.lineTo(ox + full, oy - bb);
    ctx.moveTo(ox - full, oy + bb);
    ctx.lineTo(ox + full, oy + bb);
    ctx.stroke();

    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(ox, oy);
    ctx.lineTo(x, y);
    ctx.stroke();
    ctx.fillStyle = drive.boost ? '#ffe047' : (drive.brake ? '#ff9a4d' : '#38d86b');
    ctx.beginPath();
    ctx.arc(x, y, 7, 0, Math.PI * 2);
    ctx.fill();

    ctx.font = FONT.SMALL;
    ctx.textAlign = 'center';
    ctx.fillStyle = '#8fa9cc';
    ctx.fillText('DZ', ox, oy - dz - 6);
    ctx.fillStyle = '#52ffff';
    ctx.fillText('STEER', ox + full + 28, oy + 4);
    ctx.fillStyle = '#ffe047';
    ctx.fillText('BOOST', ox, oy - bb - 8);
    ctx.fillStyle = '#ff9a4d';
    ctx.fillText('BRAKE', ox, oy + bb + 14);
    ctx.restore();
  }

  _renderControlsModal(ctx, vm, focusId) {
    ctx.fillStyle = 'rgba(4, 7, 14, 0.88)';
    ctx.fillRect(0, 0, UI_W, UI_H);

    const fw = 1160;
    const fh = 650;
    const fx = Math.round((UI_W - fw) * 0.5);
    const fy = Math.round((UI_H - fh) * 0.5);
    this._drawFrame(ctx, fx, fy, fw, fh);
    this._drawSettingsTabBar(ctx, vm, focusId, fx, fy, fw);

    const isGamepad = vm.lastInputDevice === 'gamepad';
    const isTouch = vm.lastInputDevice === 'touch';

    // Control options row (below settings tabs) — TEST on keyboard/controller only; gamepad options only on controller scheme
    if (!isTouch) this._drawButton(ctx, {
      id: 'controls-test-btn',
      x: fx + 18,
      y: fy + 62,
      w: 126,
      h: 38,
      label: vm.controlsTestMode ? 'TEST: ON' : 'TEST',
      variant: vm.controlsTestMode ? 'gold' : 'secondary',
      font: FONT.SMALL,
      disabled: vm.controlsTestMode,
      focusId,
      onClick: vm.actions.toggleControlsTest,
    });

    if (isGamepad) {
      this._drawButton(ctx, {
        id: 'controls-swap-btn',
        x: fx + 152,
        y: fy + 62,
        w: 220,
        h: 38,
        label: `SWAP A/B + X/Y: ${vm.swapABXY ? 'ON' : 'OFF'}`,
        variant: vm.swapABXY ? 'gold' : 'secondary',
        font: FONT.SMALL,
        disabled: vm.controlsTestMode,
        focusId,
        onClick: vm.actions.toggleABXYSwap,
      });

      this._drawButton(ctx, {
        id: 'controls-onehanded-btn',
        x: fx + 380,
        y: fy + 62,
        w: 190,
        h: 38,
        label: `ONE-HANDED: ${vm.oneHandedControls ? 'ON' : 'OFF'}`,
        variant: vm.oneHandedControls ? 'gold' : 'secondary',
        font: FONT.SMALL,
        disabled: vm.controlsTestMode,
        focusId,
        onClick: vm.actions.toggleOneHandedControls,
      });

      this._drawButton(ctx, {
        id: 'controls-rumble-btn',
        x: fx + 578,
        y: fy + 62,
        w: 218,
        h: 38,
        label: `RUMBLE: ${vm.rumbleEnabled ? 'ON' : 'OFF'}`,
        variant: vm.rumbleEnabled ? 'gold' : 'secondary',
        font: FONT.SMALL,
        disabled: vm.controlsTestMode,
        focusId,
        onClick: vm.actions.toggleRumble,
      });
    }

    // Right-align with tab-bar baseline
    ctx.font = FONT.SMALL;
    ctx.fillStyle = COL.textDim;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillText('AUTO-SWITCHES ON LAST INPUT', fx + fw - 148, fy + 35);

    // Diagram Arena / Mobile settings — only the active last-input scheme
    const panelX = fx + 18;
    const panelY = fy + 112;
    const panelW = fw - 36;
    const panelH = fh - 150;
    this._drawSubPanel(ctx, panelX, panelY, panelW, panelH, '#060b18', '#2d4c94');

    if (isTouch) {
      this._renderMobileControlsPanel(ctx, vm, focusId, panelX, panelY, panelW, panelH);
      ctx.font = FONT.SMALL;
      ctx.fillStyle = COL.cyan;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(
        vm.controlsSettingsSaveError || 'HOLD RIGHT SIDE TO DRIVE • TILT STEERS THE CAR • CENTER RESETS NEUTRAL',
        UI_W * 0.5,
        fy + fh - 24
      );
      return;
    }

    // Subtle 16-bit pixel grid inside arena
    ctx.save();
    ctx.fillStyle = 'rgba(82, 134, 201, 0.10)';
    for (let gy = panelY + 20; gy < panelY + panelH - 8; gy += 24) {
      for (let gx = panelX + 20; gx < panelX + panelW - 8; gx += 24) {
        ctx.fillRect(gx, gy, 2, 2);
      }
    }
    ctx.restore();

    const bounds = { x: panelX, y: panelY, w: panelW, h: panelH };
    const heldPad = vm.heldPad || {};
    const heldKeys = vm.heldKeys || new Set();

    if (isGamepad && vm.oneHandedControls && !vm.controlsTestMode) {
      const leftX = panelX + 34;
      const rightX = panelX + Math.round(panelW * 0.53);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.font = FONT.BODY;
      ctx.fillStyle = COL.gold;
      ctx.fillText('IN A RACE', leftX, panelY + 36);
      ctx.fillText('IN MENUS', rightX, panelY + 36);

      ctx.font = FONT.SMALL;
      ctx.fillStyle = COL.text;
      const raceRows = [
        'LEFT / RIGHT + X / B: STEER',
        'UP / DOWN + Y / A: GAS / BRAKE',
        'LB / RB: DRIFT',
        'TAP + HOLD UP / Y: BOOST UNTIL RELEASE',
        'AFTER BOOST: TAP TO RE-ARM; NEXT HOLD BOOSTS',
        'LT + LB: DRIVE   •   LT + RB: LIGHT',
        'RT + LB: HORN',
        'LT / RT + UP / Y: SHIFT UP',
        'LT / RT + DOWN / A: SHIFT DOWN',
      ];
      const menuRows = [
        'A / B / X / Y: DOWN / RIGHT / LEFT / UP',
        'LB / RB: ACCEPT / CONFIRM',
        'LT / RT: CANCEL / BACK',
        '',
        'BUTTON SWAP APPLIES TO THIS SCHEME',
      ];
      const rowY = panelY + 76;
      for (let i = 0; i < raceRows.length; i++) {
        ctx.fillText(raceRows[i], leftX, rowY + i * 32);
      }
      for (let i = 0; i < menuRows.length; i++) {
        ctx.fillText(menuRows[i], rightX, rowY + i * 32);
      }
    } else if (isGamepad) {
      const img = vm.assets && vm.assets.controlsSnesImg;
      const imgW = 590;
      const imgH = 256;
      const imgX = Math.round(panelX + (panelW - imgW) * 0.5);
      const imgY = Math.round(panelY + (panelH - imgH) * 0.5) + 4;

      if (img) {
        ctx.save();
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(img, imgX, imgY, imgW, imgH);
        ctx.restore();
      }

      const pt = (u, v) => [Math.round(imgX + imgW * u), Math.round(imgY + imgH * v)];

      // All 11 active SNES controller bindings with crisp bent red callout arrows
      const snesCallouts = [
        {
          // L shoulder bumper -> 4WD Toggle
          points: [pt(0.20, 0.03), [imgX + 42, imgY - 30], [imgX - 30, imgY - 30]],
          keyLabel: 'L',
          actionLabel: '4WD TOGGLE',
          align: 'right',
          active: Boolean(heldPad.lb),
        },
        {
          // D-Pad Left -> Steer Left
          points: [pt(0.143, 0.505), [imgX - 30, Math.round(imgY + imgH * 0.505)]],
          keyLabel: '◀',
          actionLabel: 'STEER LEFT',
          align: 'right',
          active: Boolean(heldPad.dpadLeft),
        },
        {
          // D-Pad Up -> Shift Up
          points: [pt(0.205, 0.38), [Math.round(imgX + imgW * 0.255), Math.round(imgY + imgH * 0.27)], [Math.round(imgX + imgW * 0.255), panelY + 40]],
          keyLabel: '▲',
          actionLabel: 'SHIFT UP',
          align: 'center',
          active: Boolean(heldPad.dpadUp),
        },
        {
          // D-Pad Down -> Shift Down
          points: [pt(0.205, 0.63), [Math.round(imgX + imgW * 0.145), Math.round(imgY + imgH * 0.77)], [Math.round(imgX + imgW * 0.145), panelY + panelH - 80]],
          keyLabel: '▼',
          actionLabel: 'SHIFT DOWN',
          align: 'right',
          active: Boolean(heldPad.dpadDown),
        },
        {
          // D-Pad Right -> Steer Right
          points: [pt(0.268, 0.505), [Math.round(imgX + imgW * 0.312), Math.round(imgY + imgH * 0.61)], [Math.round(imgX + imgW * 0.312), panelY + panelH - 34]],
          keyLabel: '▶',
          actionLabel: 'STEER RIGHT',
          align: 'right',
          active: Boolean(heldPad.dpadRight),
        },
        {
          // Select -> Standings & Map
          points: [pt(0.405, 0.58), [Math.round(imgX + imgW * 0.455), Math.round(imgY + imgH * 0.68)], [Math.round(imgX + imgW * 0.455), panelY + panelH - 78]],
          keyLabel: 'SELECT',
          actionLabel: 'MAP / STANDINGS',
          align: 'center',
          active: Boolean(heldPad.select),
        },
        {
          // Start -> Pause / Resume
          points: [pt(0.518, 0.58), [Math.round(imgX + imgW * 0.68), Math.round(imgY + imgH * 0.84)], [Math.round(imgX + imgW * 0.68), panelY + panelH - 34]],
          keyLabel: 'START',
          actionLabel: 'PAUSE / RESUME',
          align: 'left',
          active: Boolean(heldPad.start),
        },
        {
          // R shoulder bumper -> Drift
          points: [pt(0.80, 0.03), [Math.round(imgX + imgW * 0.84), panelY + 40]],
          keyLabel: 'R',
          actionLabel: 'DRIFT',
          align: 'center',
          active: Boolean(heldPad.rb),
        },
        {
          // Y (left face button, Gamepad btn 2) -> Turbo Boost
          points: [pt(0.695, 0.515), [Math.round(imgX + imgW * 0.635), Math.round(imgY + imgH * 0.28)], [Math.round(imgX + imgW * 0.635), panelY + 82]],
          keyLabel: 'Y',
          actionLabel: 'TURBO BOOST',
          align: 'center',
          active: Boolean(heldPad.x),
        },
        {
          // X (top face button, Gamepad btn 3 / Xbox Y) -> Headlights / Horn
          points: [pt(0.793, 0.345), [imgX + imgW + 28, Math.round(imgY + imgH * 0.20)]],
          keyLabel: 'X',
          actionLabel: 'LIGHTS / HORN',
          align: 'left',
          active: Boolean(heldPad.y),
        },
        {
          // A (right face button, Gamepad btn 1) -> Brake / Back
          points: [pt(0.888, 0.515), [imgX + imgW + 28, Math.round(imgY + imgH * 0.40)]],
          keyLabel: 'A',
          actionLabel: 'BRAKE / BACK',
          align: 'left',
          active: Boolean(heldPad.b),
        },
        {
          // B (bottom face button, Gamepad btn 0) -> Gas / Confirm
          points: [pt(0.793, 0.685), [Math.round(imgX + imgW * 0.88), Math.round(imgY + imgH * 0.84)], [imgX + imgW + 28, Math.round(imgY + imgH * 0.84)]],
          keyLabel: 'B',
          actionLabel: 'GAS / CONFIRM',
          align: 'left',
          active: Boolean(heldPad.a),
        },
      ];

      for (const c of snesCallouts) {
        this._drawControlCallout(ctx, { ...c, bounds });
      }
    } else {
      const img = vm.assets && vm.assets.controlsKeyboardImg;
      const imgW = 630;
      const imgH = 262;
      const imgX = Math.round(panelX + (panelW - imgW) * 0.5);
      const imgY = Math.round(panelY + (panelH - imgH) * 0.5) + 4;

      if (img) {
        ctx.save();
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(img, imgX, imgY, imgW, imgH);
        ctx.restore();
      }

      const pt = (u, v) => [Math.round(imgX + imgW * u), Math.round(imgY + imgH * v)];

      const kbCallouts = [
        {
          // ESC -> Pause / Back
          points: [pt(0.072, 0.195), [imgX - 24, imgY - 12]],
          keyLabel: 'ESC',
          actionLabel: 'PAUSE / BACK',
          align: 'right',
          active: heldKeys.has('Escape'),
        },
        {
          // TAB -> Map / Standings
          points: [pt(0.088, 0.345), [imgX - 24, Math.round(imgY + imgH * 0.31)]],
          keyLabel: 'TAB',
          actionLabel: 'MAP / STANDINGS',
          align: 'right',
          active: heldKeys.has('Tab'),
        },
        {
          // SHIFT -> Drift
          points: [pt(0.106, 0.645), [imgX - 24, Math.round(imgY + imgH * 0.72)]],
          keyLabel: 'SHIFT',
          actionLabel: 'DRIFT',
          align: 'right',
          active: heldKeys.has('ShiftLeft') || heldKeys.has('ShiftRight'),
        },
        {
          // Q -> Shift Down
          points: [pt(0.172, 0.345), [Math.round(imgX + imgW * 0.135), imgY - 18], [Math.round(imgX + imgW * 0.135), panelY + 76]],
          keyLabel: 'Q',
          actionLabel: 'SHIFT DOWN',
          align: 'right',
          active: heldKeys.has('KeyQ') || heldKeys.has('BracketLeft'),
        },
        {
          // W -> Gas
          points: [pt(0.233, 0.345), [Math.round(imgX + imgW * 0.233), panelY + 34]],
          keyLabel: 'W',
          actionLabel: 'GAS',
          align: 'center',
          active: heldKeys.has('KeyW'),
        },
        {
          // E -> Shift Up
          points: [pt(0.295, 0.345), [Math.round(imgX + imgW * 0.335), imgY - 18], [Math.round(imgX + imgW * 0.335), panelY + 76]],
          keyLabel: 'E',
          actionLabel: 'SHIFT UP',
          align: 'left',
          active: heldKeys.has('KeyE') || heldKeys.has('BracketRight'),
        },
        {
          // P -> Pause
          points: [pt(0.735, 0.345), [Math.round(imgX + imgW * 0.735), panelY + 76]],
          keyLabel: 'P',
          actionLabel: 'PAUSE',
          align: 'left',
          active: heldKeys.has('KeyP'),
        },
        {
          // A / D -> Steer
          points: [pt(0.186, 0.495), [Math.round(imgX + imgW * 0.03), panelY + panelH - 80]],
          keyLabel: 'A / D',
          actionLabel: 'STEER',
          align: 'right',
          active: heldKeys.has('KeyA') || heldKeys.has('KeyD'),
        },
        {
          // S -> Brake (with W while stopped: reverse)
          points: [pt(0.249, 0.495), [Math.round(imgX + imgW * 0.17), panelY + panelH - 34]],
          keyLabel: 'S',
          actionLabel: 'BRAKE (+W REV)',
          align: 'right',
          active: heldKeys.has('KeyS'),
        },
        {
          // F -> 4WD Toggle
          points: [pt(0.375, 0.495), [Math.round(imgX + imgW * 0.545), imgY - 18], [Math.round(imgX + imgW * 0.545), panelY + 34]],
          keyLabel: 'F',
          actionLabel: '4WD TOGGLE',
          align: 'center',
          active: heldKeys.has('KeyF'),
        },
        {
          // H -> Headlights / Horn
          points: [pt(0.501, 0.495), [Math.round(imgX + imgW * 0.72), imgY - 18], [Math.round(imgX + imgW * 0.72), panelY + 34]],
          keyLabel: 'H',
          actionLabel: 'LIGHTS / HORN',
          align: 'left',
          active: heldKeys.has('KeyH'),
        },
        {
          // SPACE -> Turbo Boost
          points: [pt(0.465, 0.805), [Math.round(imgX + imgW * 0.465), panelY + panelH - 34]],
          keyLabel: 'SPACE',
          actionLabel: 'TURBO BOOST',
          align: 'center',
          active: heldKeys.has('Space'),
        },
        {
          // Arrow keys -> Drive / Steer
          points: [pt(0.875, 0.83), [imgX + imgW + 24, Math.round(imgY + imgH * 0.83)]],
          keyLabel: 'ARROWS',
          actionLabel: 'DRIVE / STEER',
          align: 'left',
          active: heldKeys.has('ArrowUp') || heldKeys.has('ArrowDown') || heldKeys.has('ArrowLeft') || heldKeys.has('ArrowRight'),
        },
      ];

      for (const c of kbCallouts) {
        this._drawControlCallout(ctx, { ...c, bounds });
      }
    }

    // Bottom status / tip bar
    const footY = fy + fh - 24;
    ctx.font = FONT.SMALL;
    ctx.fillStyle = COL.cyan;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const footText = vm.controlsSettingsSaveError || (vm.controlsTestMode
      ? 'TEST ACTIVE • PRESS B TO STOP TESTING'
      : isGamepad
        ? 'LEFT STICK ALSO STEERS • R-STICK UP/DN SHIFTS • PRESS ANY KEY OR TOUCH TO SWITCH'
        : 'ARROW KEYS ALSO DRIVE/STEER • [ / ] ALSO SHIFT • PRESS ANY CONTROLLER BUTTON OR TOUCH TO SWITCH');
    ctx.fillText(footText, UI_W * 0.5, footY);
  }

  // -------------------------------------------------------------------------
  // 11. PURCHASE CONFIRMATION MODAL
  // -------------------------------------------------------------------------
  _renderConfirmModal(ctx, vm, focusId) {
    ctx.fillStyle = 'rgba(4, 7, 14, 0.85)';
    ctx.fillRect(0, 0, UI_W, UI_H);

    const c = vm.activeConfirm;
    const fw = 660;
    const fh = 360;
    const fx = Math.round((UI_W - fw) * 0.5);
    const fy = Math.round((UI_H - fh) * 0.5);
    this._drawFrame(ctx, fx, fy, fw, fh);

    this._drawPill(ctx, fx + 16, fy + 16, 260, 36, c.badge || 'CONFIRM PURCHASE', {
      bg: '#1c1808',
      border: COL.gold,
      color: COL.gold,
      font: FONT.SMALL,
    });
    if (c.price !== null && c.price !== undefined) {
      this._drawPill(ctx, fx + fw - 166, fy + 16, 150, 36, `$${Number(c.price || 0).toLocaleString()}`, {
        bg: '#0c2616',
        border: '#38d86b',
        color: COL.green,
        font: FONT.BODY,
      });
    } else if (c.rightPill) {
      this._drawPill(ctx, fx + fw - 166, fy + 16, 150, 36, c.rightPill, {
        bg: '#401014',
        border: COL.red,
        color: '#ff9c9c',
        font: FONT.BODY,
      });
    }

    ctx.font = FONT.HEAD;
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText(this._fitText(ctx, c.title || 'BUY ITEM', fw - 32), UI_W * 0.5, fy + 68);

    // Description box only when there is text: a bare price confirm skips it.
    if (c.desc) {
      this._drawSubPanel(ctx, fx + 16, fy + 106, fw - 32, 92, '#0c1633', '#2d4c94');
      ctx.font = FONT.BODY;
      ctx.fillStyle = '#dce8ff';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      this._drawWrappedText(ctx, c.desc, fx + 26, fy + 116, fw - 52, 24, 3);
    }

    ctx.font = c.desc ? FONT.BODY : FONT.HEAD;
    ctx.fillStyle = COL.cyan;
    ctx.textAlign = 'center';
    ctx.fillText(this._fitText(ctx, c.balanceText || '', fw - 32), UI_W * 0.5, c.desc ? fy + 216 : fy + 150);

    const btnW = 190;
    const btnY = fy + fh - 62;
    const variantOf = (v) => (v === 'danger' ? 'danger' : (v === 'gold' ? 'gold' : 'secondary'));
    if (c.altLabel) {
      // Three-way choice: CONFIRM | ALT | BACK
      const gap = 16;
      const startX = Math.round(UI_W * 0.5 - (btnW * 3 + gap * 2) * 0.5);
      const buttons = [
        { id: 'confirm-ok-btn', label: c.confirmLabel || 'CONFIRM', variant: variantOf(c.confirmVariant), onClick: vm.actions.acceptConfirm },
        { id: 'confirm-alt-btn', label: c.altLabel, variant: variantOf(c.altVariant), onClick: vm.actions.acceptConfirmAlt },
        { id: 'confirm-cancel-btn', label: 'BACK', variant: 'secondary', onClick: vm.actions.closeConfirm },
      ];
      buttons.forEach((b, i) => {
        this._drawButton(ctx, {
          ...b,
          x: startX + i * (btnW + gap),
          y: btnY,
          w: btnW,
          h: DIM.BTN_H,
          font: FONT.BODY,
          focusId,
        });
      });
      return;
    }
    this._drawButton(ctx, {
      id: 'confirm-ok-btn',
      x: Math.round(UI_W * 0.5 - btnW - 10),
      y: btnY,
      w: btnW,
      h: DIM.BTN_H,
      label: c.confirmLabel || 'CONFIRM',
      variant: c.confirmVariant === 'danger' ? 'danger' : (c.confirmVariant === 'gold' ? 'gold' : 'secondary'),
      font: FONT.BODY,
      focusId,
      onClick: vm.actions.acceptConfirm,
    });
    this._drawButton(ctx, {
      id: 'confirm-cancel-btn',
      x: Math.round(UI_W * 0.5 + 10),
      y: btnY,
      w: btnW,
      h: DIM.BTN_H,
      label: 'BACK',
      variant: c.confirmVariant === 'danger' ? 'secondary' : 'danger',
      font: FONT.BODY,
      focusId,
      onClick: vm.actions.closeConfirm,
    });
  }
}
