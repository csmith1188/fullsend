// Who sits at the Inn bar tonight, and where. Render-only, not a rule module (Browser + Node).
// The pictures are cut from the full-body characters by tools/generate-inn-guests.mjs.

import { dayIndex } from './career-calendar.js';
import { isInnEvening } from './inn-tv.js';
import { chunkRng } from './map-chunks.js';

/** Ids match dialogue.js SPEAKERS where the character already talks; the last four are the villains. */
export const INN_GUESTS = Object.freeze(['mark', 'dusty', 'ace', 'gravel', 'viper', 'shortcut', 'wrecker', 'ironclad']);

/** Guests are drawn this much larger than in the bar layout, and this far lower (share of their layout height), so they sit at the bar. */
export const INN_GUEST_ZOOM = 1.3;
export const INN_GUEST_DROP = 0.08;

/**
 * Bar seats in the 1683x935 bar picture, far to near (draw in this order): `seats` in
 * assets/fullsend-bar-layout.json with the zoom and drop above and y tuned by eye. x is the middle and y the top
 * of the character's whole 1024x1536 picture, h its full height; the counter hides the lower body.
 */
export const INN_SEATS = Object.freeze([
  { x: 577, y: 258, h: 450 },
  { x: 798, y: 258, h: 450 },
  { x: 1010, y: 258, h: 470 },
  { x: 1225, y: 258, h: 450 },
  { x: 250, y: 291, h: 475 },
  { x: 114, y: 314, h: 520 },
].map(({ x, y, h }) => Object.freeze({ x, y: Math.round(y + h * INN_GUEST_DROP), h: Math.round(h * INN_GUEST_ZOOM) })));

/** Size of the source pictures, and how much of the top is kept (the rest is behind the counter). */
export const INN_GUEST_SRC = Object.freeze({ w: 1024, h: 1536, keep: 960 });
/** 16:9 pictures, sized for the nearest (largest) seat. */
const NEAREST = Math.max(...INN_SEATS.map((s) => s.h)) / INN_GUEST_SRC.h;
export const INN_GUEST_SIZE = Object.freeze({ w: Math.round(INN_GUEST_SRC.w * NEAREST), h: Math.round(INN_GUEST_SRC.keep * NEAREST) });

/** 4:3 sheet (ui43/inn-guests.png): a column per guest and a row per seat, each at its final size. */
const SCALE_43 = 400 / 1683;
export const INN_SEATS_43 = Object.freeze(INN_SEATS.map(({ x, y, h }) => {
  const k = (h * SCALE_43) / INN_GUEST_SRC.h;
  const w = Math.round(INN_GUEST_SRC.w * k);
  return Object.freeze({ x: Math.round(x * SCALE_43 - w / 2), y: Math.round(y * SCALE_43), w, h: Math.round(INN_GUEST_SRC.keep * k) });
}));
export const INN_GUEST_CELL_43 = Object.freeze({ w: Math.max(...INN_SEATS_43.map((s) => s.w)), h: Math.max(...INN_SEATS_43.map((s) => s.h)) });

function textSeed(text) {
  let h = 2166136261;
  for (const ch of text) h = Math.imul(h ^ ch.codePointAt(0), 16777619);
  return h >>> 0;
}

/**
 * Tonight's guests from 6 PM: 1 to 6 different characters in different seats, far to near, as
 * [{ id, seat }]. Empty before 6 PM. The date and `player` decide the draw, so the same crowd stays
 * all evening (also after a reload) and a new one comes the next night.
 */
export function innGuestsTonight(career, player = '') {
  if (!isInnEvening(career)) return [];
  const rng = chunkRng(textSeed(`inn:${player}:${dayIndex(career)}`));
  const shuffled = (list) => {
    const out = [...list];
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  };
  const count = 1 + Math.floor(rng() * INN_SEATS.length);
  const seats = shuffled(INN_SEATS.keys());
  return shuffled(INN_GUESTS).slice(0, count)
    .map((id, i) => ({ id, seat: seats[i] }))
    .sort((a, b) => a.seat - b.seat);
}
