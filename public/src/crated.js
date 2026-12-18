// Crated chassis: bare chassis packed into Formbar inventory items.
// Isomorphic (browser + Node). One Formbar item per chassis x livery color.
// Crated chassis are not builds, so they use no garage space.

import {
  CHASSIS_CATALOG,
  CHASSIS_LIST,
  LIVERY_COLORS,
  isBuildBare,
  getBuildColorIdx,
} from './parts-data.js';

/** Dock container key for the Crated list. */
export const CRATED_KEY = 'crated';

/** Quality every chassis has when it comes out of a crate. */
export const CRATED_UNLOAD_QUALITY = 'STANDARD';

/**
 * Short chassis labels used in Formbar item_registry names ("SUV - COBALT").
 * Must match the names in the Formbar DB (db/formbar-crated-chassis.sql).
 */
export const CRATE_CHASSIS_LABELS = Object.freeze({
  cars: 'CAR',
  compact_2dr: 'COMPACT',
  suv_4dr: 'SUV',
  truck: 'TRUCK',
});

export function crateKey(chassisId, colorIdx) {
  return `${chassisId}:${colorIdx}`;
}

export function parseCrateKey(key) {
  const m = /^([a-z0-9_]+):(\d+)$/.exec(String(key || ''));
  if (!m) return null;
  const chassisId = m[1];
  const colorIdx = Number(m[2]);
  if (!CHASSIS_CATALOG[chassisId] || !LIVERY_COLORS[colorIdx]) return null;
  return { chassisId, colorIdx };
}

export function crateItemName(chassisId, colorIdx) {
  const label = CRATE_CHASSIS_LABELS[chassisId];
  const col = LIVERY_COLORS[colorIdx];
  if (!label || !col) return null;
  return `${label} - ${col.name}`;
}

/**
 * Offset from FORMBAR_CRATE_ITEM_START_ID. Must match the row order in
 * db/formbar-crated-chassis.sql (CHASSIS_LIST order, then color order).
 */
export function crateItemOffset(chassisId, colorIdx) {
  const chIdx = CHASSIS_LIST.findIndex((c) => c.id === chassisId);
  if (chIdx < 0 || !LIVERY_COLORS[colorIdx]) return -1;
  return chIdx * LIVERY_COLORS.length + colorIdx;
}

/** Every crate item, in SQL insert order. */
export const CRATE_ITEMS = Object.freeze(
  CHASSIS_LIST.flatMap((ch) => LIVERY_COLORS.map((col, colorIdx) => Object.freeze({
    key: crateKey(ch.id, colorIdx),
    chassisId: ch.id,
    colorIdx,
    offset: crateItemOffset(ch.id, colorIdx),
    name: crateItemName(ch.id, colorIdx),
    chassisName: ch.name,
    colorName: col.name,
  })))
);

const CRATE_BY_NAME = new Map(CRATE_ITEMS.map((c) => [c.name, c]));

export function crateItemByName(name) {
  return CRATE_BY_NAME.get(String(name || '')) || null;
}

/** Crate key for an existing build (its chassis + current livery color). */
export function buildCrateKey(build) {
  if (!build || !CHASSIS_CATALOG[build.chassisId]) return null;
  const colorIdx = getBuildColorIdx(build);
  if (!LIVERY_COLORS[colorIdx]) return null;
  return crateKey(build.chassisId, colorIdx);
}

/** Total number of crates across all keys. */
export function crateTotal(counts) {
  let n = 0;
  for (const v of Object.values(counts || {})) n += Math.max(0, Math.round(Number(v) || 0));
  return n;
}

/**
 * Can this build be packed into a crate? Bare only, free (not stowed/listed),
 * not the minivan, and never the last unlisted vehicle in the garage.
 */
export function canCrateBuild(state, build) {
  if (!build) return { ok: false, error: 'Chassis not found.' };
  if (build.isMinivan) return { ok: false, error: 'The minivan cannot be crated.' };
  if (build.listedForSale) return { ok: false, error: 'Listed chassis cannot be crated.' };
  if (build.stowedIn) return { ok: false, error: 'Unload that chassis first.' };
  if (!isBuildBare(build)) return { ok: false, error: 'Only a bare chassis (no parts attached) fits in a crate.' };
  if (!buildCrateKey(build)) return { ok: false, error: 'That chassis has no crate item.' };
  const unlisted = ((state && state.builds) || []).filter((b) => b && !b.listedForSale && !b.isMinivan);
  if (unlisted.length <= 1) return { ok: false, error: 'You must keep at least 1 vehicle in your garage.' };
  return { ok: true };
}
