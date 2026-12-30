// The one order part slots and shop categories are listed in, everywhere the player sees them
// (garage, shops, FaceSpace, repair lists, HUD) and in the tools.
//
// Display only, and not a rule module. REQUIRED_SLOTS in parts-data.js keeps its own order because
// the seeded part-break roll picks by position in it: reordering that would change race outcomes
// and the compat hash.
// Isomorphic: no window, document or Node APIs.

import {
  ALL_SLOTS,
  PARTS_CATALOG,
  RAINFOREST_CATEGORIES,
  REQUIRED_SLOTS,
  expandShopCatalog,
} from './parts-data.js';

export const SLOT_DISPLAY_ORDER = Object.freeze([
  'engine',
  'transmission',
  'drivetrain',
  'axles',
  'tires',
  'steering',
  'suspension',
  'frontBrakes',
  'rearBrakes',
  'options',
  'tool',
]);

const RANK = new Map(SLOT_DISPLAY_ORDER.map((key, i) => [key, i]));

/** Position of a slot in the display order; unknown slots go last. */
export function slotRank(slotKey) {
  return RANK.get(slotKey) ?? SLOT_DISPLAY_ORDER.length;
}

const byRank = (rankOf) => (a, b) => rankOf(a) - rankOf(b);

export const DISPLAY_REQUIRED_SLOTS = Object.freeze([...REQUIRED_SLOTS].sort(byRank((s) => slotRank(s.key))));
export const DISPLAY_SLOTS = Object.freeze([...ALL_SLOTS].sort(byRank((s) => slotRank(s.key))));

/** Shop tabs: ALL, then the slots (front and rear brakes share a tab), then TOOLS. */
export const SHOP_CATEGORIES = Object.freeze([...RAINFOREST_CATEGORIES].sort(byRank((c) => {
  if (c.kind === 'all') return -1;
  return slotRank(c.kind === 'tools' ? 'tool' : c.slots[0]);
})));

// Crates are option parts, but the shop sells them under TOOLS.
function shopItemRank(item) {
  if (item.kind !== 'part') return slotRank('tool');
  return slotRank(item.data.capabilities && item.data.capabilities.crate ? 'tool' : item.data.slot);
}

// Tires are a size x tread grid: 28" Street, Rally, Mud/Weather, Crawler, then 32", 36", 40".
const TREAD_RANK = new Map(['street', 'rally', 'mud', 'crawler'].map((key, i) => [key, i]));
function tireRank(item) {
  const { tireDiameter, tireTread } = item.data || {};
  return tireDiameter ? tireDiameter * 10 + (TREAD_RANK.get(tireTread) ?? TREAD_RANK.size) : 0;
}

/** expandShopCatalog in display order. Everything that indexes shop items must use this one. */
export function listShopItems(categoryId, profile = null) {
  return expandShopCatalog(categoryId, profile)
    .sort((a, b) => shopItemRank(a) - shopItemRank(b) || tireRank(a) - tireRank(b));
}

/** Installed part instances in display order. */
export function sortInstalledParts(parts) {
  return [...parts].sort(byRank((p) => slotRank(p && PARTS_CATALOG[p.partId] ? PARTS_CATALOG[p.partId].slot : null)));
}

// Slot labels as text: full names (stats.missingRequired) and the short ones on the HUD
// (computeBrokenPartLabels), which may add a detail such as "TRANS (NO G3)".
const LABEL_RANK = new Map([
  ...ALL_SLOTS.map((s) => [s.label, slotRank(s.key)]),
  ['SUSP.', slotRank('suspension')],
  ['TRANS', slotRank('transmission')],
]);

/** Slot labels in display order; anything else (option part names) follows in its own order. */
export function sortSlotLabels(labels) {
  return [...labels].sort(byRank((l) => LABEL_RANK.get(String(l).split(' (')[0]) ?? slotRank('options')));
}
