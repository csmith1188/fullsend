// Server-Authoritative Player State, Garage, and Marketplace Service (ESM)
// All cash, bay, inventory, build, FaceSpace, and skill-check mutations happen here
// and persist directly to SQLite.

import crypto from 'crypto';
import {
  ALL_SLOTS,
  REQUIRED_SLOTS,
  OPTIONAL_SLOTS,
  LEGACY_OPTIONAL_SLOT_KEYS,
  CHASSIS_CATALOG,
  CHASSIS_LIST,
  MAX_LIVERY_COLORS,
  PARTS_CATALOG,
  QUALITIES,
  getRepairInPlaceBreakChance,
  RAINFOREST_TOOLS,
  GARAGE_BAY_CAPACITY,
  CHASSIS_GARAGE_SPACE,
  PART_GARAGE_SPACE,
  STARTING_GARAGE_BAYS,
  MAX_GARAGE_BAYS,
  garageLoosePartCount,
  garageUsedSpace,
  getChassisColorIdx,
  getPartsForSlot,
  getRainforestPrice,
  getRainforestToolPrice,
  getFaceSpaceSellPrice,
  getFaceSpaceChassisSellPrice,
  getRequiredQuestions,
  getShopRepairQuote,
  getAllInstalledParts,
  getInstalledPartsForSlot,
  buildOptionSlotCount,
  checkPartInstall,
  isBuildBare,
  isMultiSlot,
  computeBuildStats,
  findOwnedMechanicTool,
  applyMechanicToolDiscount,
  getToolBreakChance,
  isToolPart,
} from '../public/src/parts-data.js';
import {
  markPartBroken,
  markPartRepaired,
  partIsFubar,
  remainingRepairQuestions,
  repairProgressOf,
  repairQuestionsForPart,
} from '../public/src/part-condition.js';
import { MAPS, addCupClear, sanitizeCupClears } from '../public/src/track-data.js';
import { TEMPLATE_ROLES, getTemplatesByRole, instantiateTemplateBuild } from '../public/src/vehicle-templates.js';
import {
  makeDefaultCareer,
  sanitizeCareer,
  sanitizeCareerLocation,
  clockMinutes,
  assertCareerAction,
  nextCalendarDate,
  isPastDeadline,
  shipmentArriveDate,
  isShipmentDeliverable,
  DAY_START_HOUR,
  DAY_END_HOUR,
  NOON_HOUR,
  isOvernightHour,
  nextMorningHour,
  towEndsDay,
  TOW_ARRIVAL_HOUR,
  CONTEST_START_HOUR,
  TOURNAMENT_FIRST_RACE_HOUR,
  recordLedger,
  LEDGER_CATEGORY_IDS,
  daysInMonth,
  formatCareerClock,
  logCareerEvent,
  buildMorningEvents,
  MORNING_EVENT_CAP,
  ensureWeatherForecast,
  recordDelivery,
  isRainyDay,
  addDays,
  compareDates,
  CAREER_START,
  CAREER_DEADLINE,
  RECONNECT_PENALTY_HOURS,
  RECONNECT_PENALTY_WINDOW_SEC,
  RACE_END_HOUR,
  dayIndex,
  weekdayIndex,
} from '../public/src/career-calendar.js';
import { issueGazetteOnCareer } from '../public/src/gazette.js';
import { pushMapRecord } from '../public/src/notoriety.js';
import {
  settleTicketCatchUpUnlessLive,
  payoutTrackTicketsOnCareer,
  acceptLiveTicketVisits,
} from '../public/src/track-tickets.js';
import { getShopProfile } from '../public/src/world-pois.js';
import {
  reconcileCargo,
  loadCargo,
  unloadCargo,
  listContainers,
  cargoContents,
  looseCargoItems,
  tradeUpPreview,
  rollTradeUp,
  isTrailerDef,
  isCrateDef,
  CHASSIS_CARGO_COST,
  getRacePool,
  pitStopParts,
  stowInRacePool,
} from '../public/src/cargo.js';
import {
  CRATE_ITEMS,
  CRATED_UNLOAD_QUALITY,
  crateKey,
  parseCrateKey,
  crateItemByName,
  buildCrateKey,
  canCrateBuild,
} from '../public/src/crated.js';

import { convertLegacySave } from './legacy-parts.mjs';

export const STARTING_CASH = 2500;
export const MAX_BUILDS = 5;

const STOCK_DRIVETRAIN = {
  axles: 'axles_straight',
  frontBrakes: 'front_brakes_drum',
  rearBrakes: 'rear_brakes_drum',
  steering: 'steering_pitman',
};

const STOCK_DRIVETRAIN_PART_BY_CHASSIS = {
  cars: 'drivetrain_rwd',
  compact_2dr: 'drivetrain_awd',
  suv_4dr: 'drivetrain_awd',
  truck: 'drivetrain_4wd_tcase',
};

export const STOCK_CAR_NAMES_BY_CHASSIS = {
  cars: ['SUBARU IMPREZA', 'MAZDA MIATA', 'HONDA CIVIC'],
  compact_2dr: ['JEEP WRANGLER', 'TOYOTA LAND CRUISER', 'SUZUKI SAMURAI'],
  suv_4dr: ['JEEP CHEROKEE', 'FORD EXPLORER', 'TOYOTA 4RUNNER'],
  truck: ['TOYOTA TACOMA', 'DODGE RAM 1500', 'FORD F150'],
};

const TEACHER_CHASSIS_TYPE = {
  cars: 'CAR',
  compact_2dr: 'COMPACT',
  suv_4dr: 'SUV',
  truck: 'TRUCK',
};

export const TEACHER_GARAGE_QUALITIES = Object.freeze(['LOW', 'STANDARD', 'HIGH']);

// Per-user async mutex to prevent concurrent read-modify-write races (double spend / dupes)
const userLocks = new Map();

export async function withUserLock(userId, fn) {
  const key = String(userId);
  const prev = userLocks.get(key) || Promise.resolve();
  let release;
  const current = new Promise((resolve) => {
    release = resolve;
  });
  const chained = prev.then(() => current);
  userLocks.set(key, chained);

  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (userLocks.get(key) === chained) {
      userLocks.delete(key);
    }
  }
}

export function makeUid(prefix = 'p') {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
}

export function createPartInstance(partId, quality = 'STANDARD', broken = false) {
  const q = QUALITIES[quality] ? quality : 'STANDARD';
  return {
    uid: makeUid('part'),
    partId,
    quality: q,
    broken: Boolean(broken),
  };
}

export function makeStarterBuild() {
  const parts = {};
  for (const slot of REQUIRED_SLOTS) {
    const candidates = getPartsForSlot(slot.key);
    if (candidates.length === 0) continue;
    const cheapest = candidates.reduce(
      (best, p) => (p.baseCost < best.baseCost ? p : best),
      candidates[0]
    );
    parts[slot.key] = createPartInstance(cheapest.id, 'LOW', false);
  }
  return {
    id: makeUid('build'),
    name: 'JEEP CHEROKEE',
    chassisId: 'suv_4dr',
    chassisQuality: 'LOW',
    colorIdx: getChassisColorIdx('suv_4dr'),
    drivetrainMigrated: true,
    drivetrainSlotMigrated: true,
    parts,
  };
}

export function makeDefaultPlayerSave() {
  return {
    money: STARTING_CASH,
    garageBays: STARTING_GARAGE_BAYS,
    activeBuildIdx: 0,
    builds: [makeStarterBuild()],
    inventory: [],
    cupClears: {},
    hasJob: true,
    jobMissStreak: 0,
    jobCorrectStreak: 0,
    jobRaiseLevel: 0,
    career: makeDefaultCareer(),
  };
}

function migrateLegacyOptions(build) {
  if (!build.parts || typeof build.parts !== 'object') build.parts = {};
  let changed = false;

  if (build.parts.options && !Array.isArray(build.parts.options)) {
    build.parts.options = [build.parts.options];
    changed = true;
  }

  for (const legacyKey of LEGACY_OPTIONAL_SLOT_KEYS) {
    const inst = build.parts[legacyKey];
    if (inst) {
      if (!Array.isArray(build.parts.options)) build.parts.options = [];
      if (Array.isArray(inst)) {
        build.parts.options.push(...inst.filter(Boolean));
      } else {
        build.parts.options.push(inst);
      }
      delete build.parts[legacyKey];
      changed = true;
    } else if (legacyKey in build.parts) {
      delete build.parts[legacyKey];
      changed = true;
    }
  }

  if (Array.isArray(build.parts.options) && build.parts.options.length === 0) {
    delete build.parts.options;
    changed = true;
  }
  return changed;
}

function ensureStockDrivetrain(build) {
  if (!build.parts || typeof build.parts !== 'object') build.parts = {};
  if (build.drivetrainMigrated) return false;
  const hasInstalled = getAllInstalledParts(build).length > 0;
  if (!hasInstalled) return false;
  const hasAnyDrivetrain = Object.keys(STOCK_DRIVETRAIN).some((slot) => Boolean(build.parts[slot]));
  if (hasAnyDrivetrain) return false;
  let added = false;
  for (const [slot, partId] of Object.entries(STOCK_DRIVETRAIN)) {
    if (!build.parts[slot]) {
      build.parts[slot] = createPartInstance(partId, 'STANDARD', false);
      added = true;
    }
  }
  return added;
}

function ensureStockDrivetrainSlot(build) {
  if (!build.parts || typeof build.parts !== 'object') build.parts = {};
  if (build.drivetrainSlotMigrated) return false;
  const hasInstalled = getAllInstalledParts(build).length > 0;
  if (!hasInstalled) return false;
  if (build.parts.drivetrain) return false;
  const partId = STOCK_DRIVETRAIN_PART_BY_CHASSIS[build.chassisId] || 'drivetrain_awd';
  const quality = QUALITIES[build.chassisQuality] ? build.chassisQuality : 'STANDARD';
  build.parts.drivetrain = createPartInstance(partId, quality, false);
  return true;
}

export function sanitizePartInstance(raw, expectedSlot = null) {
  if (!raw || typeof raw !== 'object') return null;
  const def = PARTS_CATALOG[raw.partId];
  if (!def) return null;
  if (expectedSlot && def.slot !== expectedSlot) return null;
  // Tools are inventory-only and never install into vehicle slots.
  if (expectedSlot && isToolPart(def)) return null;
  const quality = QUALITIES[raw.quality] ? raw.quality : 'STANDARD';
  const uid = typeof raw.uid === 'string' && raw.uid.trim() ? raw.uid.trim().slice(0, 64) : makeUid('part');
  const inst = {
    uid,
    partId: def.id,
    quality,
    // Mechanic tools break by deletion, not the broken flag.
    broken: isToolPart(def) ? false : Boolean(raw.broken),
  };
  if (inst.broken && raw.fubar) inst.fubar = true;
  if (inst.broken) {
    const progress = Math.max(0, Math.floor(Number(raw.repairProgress) || 0));
    if (progress > 0) inst.repairProgress = progress;
  }
  if (raw.listedForSale) inst.listedForSale = true;
  if (typeof raw.stowedIn === 'string' && raw.stowedIn.length <= 80) inst.stowedIn = raw.stowedIn;
  return inst;
}

export function findPartByUidOnState(state, partUid, buildId = null) {
  if (!partUid) return null;
  if (buildId) {
    const build = (state.builds || []).find((b) => b && b.id === buildId);
    if (!build) return null;
    return getAllInstalledParts(build).find((p) => p && p.uid === partUid) || null;
  }
  const loose = (state.inventory || []).find((p) => p && p.uid === partUid);
  if (loose) return loose;
  for (const build of state.builds || []) {
    const inst = getAllInstalledParts(build).find((p) => p && p.uid === partUid);
    if (inst) return inst;
  }
  return null;
}

/** Full repair question count after class multiplier, including FUBAR. */
export function repairQuizPlanOnState(state, check, complexityMultiplier = 1) {
  const inst = findPartByUidOnState(state, check && check.partUid, check && check.inPlace ? check.buildId : null);
  const discounted = Math.max(1, Math.ceil(Number(check && check.requiredStreak) || 1));
  const mult = Number.isFinite(Number(complexityMultiplier)) && Number(complexityMultiplier) > 0
    ? Number(complexityMultiplier)
    : 1;
  const base = Math.max(1, Math.ceil(discounted * mult));
  const total = check && check.isRepair ? repairQuestionsForPart(base, inst) : base;
  const progress = check && check.isRepair ? repairProgressOf(inst) : 0;
  return {
    total,
    progress: Math.min(progress, total),
    remaining: check && check.isRepair ? remainingRepairQuestions(total, inst) : total,
    fubar: partIsFubar(inst),
    part: inst,
  };
}

export async function saveRepairProgress(db, userId, partUid, progress) {
  return withUserLock(userId, async () => {
    const state = await loadPlayerStateRaw(db, userId);
    const inst = findPartByUidOnState(state, partUid);
    if (!inst || !inst.broken) return { ok: true, player: state };
    const n = Math.max(0, Math.floor(Number(progress) || 0));
    if (n > 0) inst.repairProgress = n;
    else delete inst.repairProgress;
    const player = await savePlayerStateRaw(db, userId, state);
    return { ok: true, player };
  });
}

export async function resetRepairProgress(db, userId, partUid) {
  return saveRepairProgress(db, userId, partUid, 0);
}

export function sanitizeBuild(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const chassisDef = CHASSIS_CATALOG[raw.chassisId] || CHASSIS_CATALOG.suv_4dr;
  const chassisQuality = QUALITIES[raw.chassisQuality] ? raw.chassisQuality : 'STANDARD';
  const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim().slice(0, 64) : makeUid('build');
  const name = String(raw.name || 'CUSTOM RIG').toUpperCase().trim().slice(0, 18) || 'CUSTOM RIG';
  const colorIdx = Number.isInteger(raw.colorIdx)
    ? ((raw.colorIdx % MAX_LIVERY_COLORS) + MAX_LIVERY_COLORS) % MAX_LIVERY_COLORS
    : chassisDef.colorIdx;

  const build = {
    id,
    name,
    chassisId: chassisDef.id,
    chassisQuality,
    colorIdx,
    drivetrainMigrated: Boolean(raw.drivetrainMigrated),
    drivetrainSlotMigrated: Boolean(raw.drivetrainSlotMigrated),
    parts: {},
  };
  if (raw.listedForSale) build.listedForSale = true;
  if (typeof raw.stowedIn === 'string' && raw.stowedIn.length <= 80) build.stowedIn = raw.stowedIn;

  // Migrate legacy optional keys first on a shallow copy
  const srcParts = raw.parts && typeof raw.parts === 'object' ? { ...raw.parts } : {};
  const temp = { parts: srcParts };
  migrateLegacyOptions(temp);

  for (const slot of ALL_SLOTS) {
    const val = temp.parts[slot.key];
    if (!val) continue;
    if (isMultiSlot(slot.key)) {
      const arr = Array.isArray(val) ? val : [val];
      const cleaned = [];
      for (const item of arr) {
        const cleanItem = sanitizePartInstance(item, slot.key);
        if (cleanItem) {
          delete cleanItem.listedForSale;
          cleaned.push(cleanItem);
        }
      }
      if (cleaned.length > 0) build.parts[slot.key] = cleaned;
    } else {
      const cleanItem = sanitizePartInstance(Array.isArray(val) ? val[0] : val, slot.key);
      if (cleanItem) {
        delete cleanItem.listedForSale;
        build.parts[slot.key] = cleanItem;
      }
    }
  }

  if (!build.drivetrainMigrated) {
    ensureStockDrivetrain(build);
    build.drivetrainMigrated = true;
  }
  if (!build.drivetrainSlotMigrated) {
    ensureStockDrivetrainSlot(build);
    build.drivetrainSlotMigrated = true;
  }
  return build;
}

export function getGarageCapacity(state) {
  const bays = Math.min(MAX_GARAGE_BAYS, Math.max(1, Math.round(Number(state.garageBays) || STARTING_GARAGE_BAYS)));
  return bays * GARAGE_BAY_CAPACITY;
}

export function getGarageUsedSpace(state) {
  return garageUsedSpace(state && state.builds, state && state.inventory);
}

export function hasGarageSpace(state, requiredSpace) {
  return getGarageUsedSpace(state) + requiredSpace <= getGarageCapacity(state);
}

export function canRemovePartFromGarage(state) {
  if (hasGarageSpace(state, PART_GARAGE_SPACE)) return true;
  return garageLoosePartCount(state.inventory) === 0 && getGarageUsedSpace(state) <= getGarageCapacity(state);
}

export function getGarageSpaceInfo(state) {
  const bays = Math.min(MAX_GARAGE_BAYS, Math.max(1, Math.round(Number(state.garageBays) || STARTING_GARAGE_BAYS)));
  const capacity = bays * GARAGE_BAY_CAPACITY;
  const chassisCount = state.builds.length;
  const chassisSpace = chassisCount * CHASSIS_GARAGE_SPACE;
  const partCount = garageLoosePartCount(state.inventory);
  const partSpace = partCount * PART_GARAGE_SPACE;
  const used = chassisSpace + partSpace;
  const free = Math.max(0, capacity - used);
  const canRemovePart = canRemovePartFromGarage(state);
  return { bays, maxBays: MAX_GARAGE_BAYS, capacity, used, free, chassisCount, chassisSpace, partCount, partSpace, canRemovePart };
}

const userSaveRevisions = new Map();

function nextSaveRevision(userId, currentRev = 0) {
  const key = String(userId);
  const prev = Math.max(userSaveRevisions.get(key) || 0, Number(currentRev) || 0);
  const next = prev + 1;
  userSaveRevisions.set(key, next);
  return next;
}

// ---------------------------------------------------------------------------
// Ledger (itemized money in/out, `ledger_entries` table)
// ---------------------------------------------------------------------------

/** Categories whose consecutive same-day rows merge into one line (qty++). */
const LEDGER_MERGE_CATEGORIES = new Set(['WAGES']);
export const LEDGER_PAGE_LIMIT = 500;

function isMissingLedgerTable(err) {
  return /no such table: ledger_entries/i.test(String(err && err.message || ''));
}

async function flushLedgerRows(db, userId, rows) {
  try {
    for (const r of rows) {
      if (LEDGER_MERGE_CATEGORIES.has(r.category)) {
        const last = await db.get(
          `SELECT id, category, label, career_month, career_day, career_year_offset
             FROM ledger_entries WHERE user_id = ? ORDER BY id DESC LIMIT 1`,
          [userId]
        );
        if (
          last &&
          last.category === r.category &&
          last.label === r.label &&
          Number(last.career_month) === r.month &&
          Number(last.career_day) === r.day &&
          Number(last.career_year_offset) === r.yearOffset
        ) {
          await db.run(
            `UPDATE ledger_entries
                SET amount = amount + ?, qty = qty + 1, career_hour = ?, career_minute = ?
              WHERE id = ?`,
            [r.amount, r.hour, r.minute, last.id]
          );
          continue;
        }
      }
      await db.run(
        `INSERT INTO ledger_entries
           (user_id, category, label, amount, qty, career_month, career_day, career_year_offset, career_hour, career_minute)
         VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?)`,
        [userId, r.category, r.label, r.amount, r.month, r.day, r.yearOffset, r.hour, r.minute]
      );
    }
  } catch (err) {
    if (isMissingLedgerTable(err)) {
      console.warn('[Ledger] ledger_entries table missing; run `npm run migrate`. Dropped', rows.length, 'row(s).');
      return;
    }
    throw err;
  }
}

/** Itemized ledger for the Ledger menu: all-time per-category sums + newest entries. */
export async function getLedger(db, userId, { limit = LEDGER_PAGE_LIMIT } = {}) {
  const lim = Math.max(1, Math.min(LEDGER_PAGE_LIMIT, Math.round(Number(limit) || LEDGER_PAGE_LIMIT)));
  try {
    const sums = await db.all(
      `SELECT category,
              SUM(CASE WHEN amount > 0 THEN amount ELSE 0 END) AS money_in,
              SUM(CASE WHEN amount < 0 THEN -amount ELSE 0 END) AS money_out,
              SUM(qty) AS cnt
         FROM ledger_entries WHERE user_id = ? GROUP BY category`,
      [userId]
    );
    const rows = await db.all(
      `SELECT id, category, label, amount, qty, career_month, career_day, career_year_offset, career_hour, career_minute
         FROM ledger_entries WHERE user_id = ? ORDER BY id DESC LIMIT ?`,
      [userId, lim]
    );
    const totalRow = await db.get('SELECT COUNT(*) AS n FROM ledger_entries WHERE user_id = ?', [userId]);
    const categories = {};
    for (const c of LEDGER_CATEGORY_IDS) categories[c] = { in: 0, out: 0, count: 0 };
    for (const s of sums || []) {
      if (!categories[s.category]) continue;
      categories[s.category] = {
        in: Math.round(Number(s.money_in) || 0),
        out: Math.round(Number(s.money_out) || 0),
        count: Math.round(Number(s.cnt) || 0),
      };
    }
    return {
      ok: true,
      categories,
      entries: (rows || []).map((r) => ({
        id: r.id,
        category: r.category,
        label: r.label,
        amount: Math.round(Number(r.amount) || 0),
        qty: Math.max(1, Math.round(Number(r.qty) || 1)),
        month: Number(r.career_month) || 1,
        day: Number(r.career_day) || 1,
        yearOffset: Number(r.career_year_offset) || 0,
        hour: Number(r.career_hour) || 0,
        minute: Number(r.career_minute) || 0,
      })),
      totalCount: Math.round(Number(totalRow && totalRow.n) || 0),
    };
  } catch (err) {
    if (isMissingLedgerTable(err)) {
      const categories = {};
      for (const c of LEDGER_CATEGORY_IDS) categories[c] = { in: 0, out: 0, count: 0 };
      return { ok: true, categories, entries: [], totalCount: 0 };
    }
    throw err;
  }
}

/** Record an ADJUSTMENTS row outside of a player-state save (teacher money edits). */
export async function recordLedgerAdjustment(db, userId, { amount, label = 'ADJUSTMENT' } = {}) {
  const delta = Math.round(Number(amount) || 0);
  if (!delta) return;
  const state = await loadPlayerStateRaw(db, userId);
  const c = state.career || {};
  await flushLedgerRows(db, userId, [{
    category: 'ADJUSTMENTS',
    label: String(label).trim().slice(0, 72) || 'ADJUSTMENT',
    amount: delta,
    month: Number(c.month) || 1,
    day: Number(c.day) || 1,
    yearOffset: Number(c.yearOffset) || 0,
    hour: Number(c.hour) || 0,
    minute: Number(c.minute) || 0,
  }]);
}

async function clearLedger(db, userId) {
  try {
    await db.run('DELETE FROM ledger_entries WHERE user_id = ?', [userId]);
  } catch (err) {
    if (!isMissingLedgerTable(err)) throw err;
  }
}

async function savePlayerStateRaw(db, userId, state) {
  const money = Number.isFinite(Number(state.money)) ? Math.max(0, Math.round(Number(state.money))) : STARTING_CASH;
  const garageBays = Number.isFinite(Number(state.garageBays))
    ? Math.min(MAX_GARAGE_BAYS, Math.max(1, Math.round(Number(state.garageBays))))
    : STARTING_GARAGE_BAYS;
  const builds = Array.isArray(state.builds) ? state.builds.slice(0, MAX_BUILDS) : [];
  const inventory = Array.isArray(state.inventory) ? state.inventory : [];
  const activeBuildIdx = Math.max(0, Math.min(Number(state.activeBuildIdx) || 0, Math.max(0, builds.length - 1)));
  const cupClears = sanitizeCupClears(state.cupClears);
  const hasJob = state.hasJob !== false;
  const jobMissStreak = Number.isFinite(Number(state.jobMissStreak))
    ? Math.max(0, Math.floor(Number(state.jobMissStreak)))
    : 0;
  const jobCorrectStreak = Number.isFinite(Number(state.jobCorrectStreak))
    ? Math.max(0, Math.floor(Number(state.jobCorrectStreak)))
    : 0;
  const jobRaiseLevel = Number.isFinite(Number(state.jobRaiseLevel))
    ? Math.max(0, Math.floor(Number(state.jobRaiseLevel)))
    : 0;
  const career = sanitizeCareer(state.career);
  // Roll any missing forecast days (date may have advanced) before persisting.
  ensureWeatherForecast(career);
  // Unsaved ledger rows ride on the career object until here; never persist them in JSON.
  const pendingLedger = Array.isArray(career.pendingLedger) ? career.pendingLedger : [];
  delete career.pendingLedger;
  const saveRevision = nextSaveRevision(userId, state.saveRevision);
  const careerJson = JSON.stringify(career);

  try {
    await db.run(
      `INSERT INTO player_saves (user_id, money, garage_bays, active_build_idx, builds_json, inventory_json, cup_clears_json, has_job, job_miss_streak, job_correct_streak, job_raise_level, career_json, save_revision, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
       ON CONFLICT(user_id) DO UPDATE SET
         money = excluded.money,
         garage_bays = excluded.garage_bays,
         active_build_idx = excluded.active_build_idx,
         builds_json = excluded.builds_json,
         inventory_json = excluded.inventory_json,
         cup_clears_json = excluded.cup_clears_json,
         has_job = excluded.has_job,
         job_miss_streak = excluded.job_miss_streak,
         job_correct_streak = excluded.job_correct_streak,
         job_raise_level = excluded.job_raise_level,
         career_json = excluded.career_json,
         save_revision = excluded.save_revision,
         updated_at = CURRENT_TIMESTAMP`,
      [userId, money, garageBays, activeBuildIdx, JSON.stringify(builds), JSON.stringify(inventory), JSON.stringify(cupClears), hasJob ? 1 : 0, jobMissStreak, jobCorrectStreak, jobRaiseLevel, careerJson, saveRevision]
    );
  } catch (err) {
    const msg = String(err && err.message || '');
    // Graceful fallback for schemas missing career_json and/or save_revision
    if (msg.includes('career_json')) {
      try {
        await db.run(
          `INSERT INTO player_saves (user_id, money, garage_bays, active_build_idx, builds_json, inventory_json, cup_clears_json, has_job, job_miss_streak, job_correct_streak, job_raise_level, save_revision, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
           ON CONFLICT(user_id) DO UPDATE SET
             money = excluded.money,
             garage_bays = excluded.garage_bays,
             active_build_idx = excluded.active_build_idx,
             builds_json = excluded.builds_json,
             inventory_json = excluded.inventory_json,
             cup_clears_json = excluded.cup_clears_json,
             has_job = excluded.has_job,
             job_miss_streak = excluded.job_miss_streak,
             job_correct_streak = excluded.job_correct_streak,
             job_raise_level = excluded.job_raise_level,
             save_revision = excluded.save_revision,
             updated_at = CURRENT_TIMESTAMP`,
          [userId, money, garageBays, activeBuildIdx, JSON.stringify(builds), JSON.stringify(inventory), JSON.stringify(cupClears), hasJob ? 1 : 0, jobMissStreak, jobCorrectStreak, jobRaiseLevel, saveRevision]
        );
      } catch (err2) {
        if (!String(err2 && err2.message || '').includes('save_revision')) throw err2;
        await db.run(
          `INSERT INTO player_saves (user_id, money, garage_bays, active_build_idx, builds_json, inventory_json, cup_clears_json, has_job, job_miss_streak, job_correct_streak, job_raise_level, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
           ON CONFLICT(user_id) DO UPDATE SET
             money = excluded.money,
             garage_bays = excluded.garage_bays,
             active_build_idx = excluded.active_build_idx,
             builds_json = excluded.builds_json,
             inventory_json = excluded.inventory_json,
             cup_clears_json = excluded.cup_clears_json,
             has_job = excluded.has_job,
             job_miss_streak = excluded.job_miss_streak,
             job_correct_streak = excluded.job_correct_streak,
             job_raise_level = excluded.job_raise_level,
             updated_at = CURRENT_TIMESTAMP`,
          [userId, money, garageBays, activeBuildIdx, JSON.stringify(builds), JSON.stringify(inventory), JSON.stringify(cupClears), hasJob ? 1 : 0, jobMissStreak, jobCorrectStreak, jobRaiseLevel]
        );
      }
    } else if (msg.includes('save_revision')) {
      await db.run(
        `INSERT INTO player_saves (user_id, money, garage_bays, active_build_idx, builds_json, inventory_json, cup_clears_json, has_job, job_miss_streak, job_correct_streak, job_raise_level, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
         ON CONFLICT(user_id) DO UPDATE SET
           money = excluded.money,
           garage_bays = excluded.garage_bays,
           active_build_idx = excluded.active_build_idx,
           builds_json = excluded.builds_json,
           inventory_json = excluded.inventory_json,
           cup_clears_json = excluded.cup_clears_json,
           has_job = excluded.has_job,
           job_miss_streak = excluded.job_miss_streak,
           job_correct_streak = excluded.job_correct_streak,
           job_raise_level = excluded.job_raise_level,
           updated_at = CURRENT_TIMESTAMP`,
        [userId, money, garageBays, activeBuildIdx, JSON.stringify(builds), JSON.stringify(inventory), JSON.stringify(cupClears), hasJob ? 1 : 0, jobMissStreak, jobCorrectStreak, jobRaiseLevel]
      );
    } else {
      throw err;
    }
  }

  if (pendingLedger.length) {
    await flushLedgerRows(db, userId, pendingLedger);
  }
  if (state.career && typeof state.career === 'object') delete state.career.pendingLedger;

  return {
    money,
    garageBays,
    activeBuildIdx,
    builds,
    inventory,
    cupClears,
    hasJob,
    jobMissStreak,
    jobCorrectStreak,
    jobRaiseLevel,
    career,
    saveRevision,
  };
}

async function loadPlayerStateRaw(db, userId) {
  let row;
  try {
    row = await db.get(
      'SELECT money, garage_bays, active_build_idx, builds_json, inventory_json, cup_clears_json, has_job, job_miss_streak, job_correct_streak, job_raise_level, career_json, save_revision FROM player_saves WHERE user_id = ?',
      [userId]
    );
  } catch (err) {
    const msg = String(err && err.message || '');
    if (msg.includes('career_json')) {
      try {
        row = await db.get(
          'SELECT money, garage_bays, active_build_idx, builds_json, inventory_json, cup_clears_json, has_job, job_miss_streak, job_correct_streak, job_raise_level, save_revision FROM player_saves WHERE user_id = ?',
          [userId]
        );
      } catch (err2) {
        const msg2 = String(err2 && err2.message || '');
        if (!msg2.includes('save_revision') && !msg2.includes('job_correct_streak') && !msg2.includes('job_raise_level')) {
          throw err2;
        }
        row = await db.get(
          'SELECT money, garage_bays, active_build_idx, builds_json, inventory_json, cup_clears_json, has_job, job_miss_streak FROM player_saves WHERE user_id = ?',
          [userId]
        );
      }
    } else if (!msg.includes('save_revision') && !msg.includes('job_correct_streak') && !msg.includes('job_raise_level')) {
      throw err;
    } else {
      row = await db.get(
        'SELECT money, garage_bays, active_build_idx, builds_json, inventory_json, cup_clears_json, has_job, job_miss_streak FROM player_saves WHERE user_id = ?',
        [userId]
      );
    }
  }

  if (!row) {
    const starter = makeDefaultPlayerSave();
    return await savePlayerStateRaw(db, userId, starter);
  }

  let rawBuilds = [];
  let rawInventory = [];
  try {
    rawBuilds = JSON.parse(row.builds_json);
  } catch {
    rawBuilds = [];
  }
  try {
    rawInventory = JSON.parse(row.inventory_json);
  } catch {
    rawInventory = [];
  }
  let rawClears = {};
  try {
    rawClears = JSON.parse(row.cup_clears_json || '{}');
  } catch {
    rawClears = {};
  }
  let rawCareer = {};
  try {
    rawCareer = JSON.parse(row.career_json || '{}');
  } catch {
    rawCareer = {};
  }

  // Separate front / rear suspension and axles become combined parts (sanitizeBuild would drop them).
  ({ builds: rawBuilds, inventory: rawInventory, career: rawCareer } = convertLegacySave({
    builds: rawBuilds,
    inventory: rawInventory,
    career: rawCareer,
  }));

  let builds = Array.isArray(rawBuilds)
    ? rawBuilds.slice(0, MAX_BUILDS).map(sanitizeBuild).filter(Boolean)
    : [];

  if (builds.length === 0) {
    builds = makeDefaultPlayerSave().builds;
  }

  const inventory = Array.isArray(rawInventory)
    ? rawInventory.map((p) => sanitizePartInstance(p)).filter(Boolean)
    : [];

  const cupClears = sanitizeCupClears(rawClears);
  const career = sanitizeCareer(rawCareer);
  // Older saves (and day rollovers since the last save) get their forecast rolled here.
  ensureWeatherForecast(career);
  // Existing Black Diamond High clears count as story win if not soft-locked yet
  if (!career.softLocked && !career.storyWon) {
    const bdHigh = cupClears?.['black-diamond']?.HIGH;
    if (Number(bdHigh) > 0) career.storyWon = true;
  }
  const persistedRev = Number.isFinite(Number(row.save_revision)) ? Number(row.save_revision) : 0;
  const memRev = userSaveRevisions.get(String(userId)) || 0;
  const saveRevision = Math.max(persistedRev, memRev);
  userSaveRevisions.set(String(userId), saveRevision);

  const state = {
    money: Number.isFinite(Number(row.money)) ? Math.max(0, Math.round(Number(row.money))) : STARTING_CASH,
    garageBays: Number.isFinite(Number(row.garage_bays))
      ? Math.min(MAX_GARAGE_BAYS, Math.max(1, Math.round(Number(row.garage_bays))))
      : STARTING_GARAGE_BAYS,
    activeBuildIdx: Math.max(0, Math.min(Number(row.active_build_idx) || 0, Math.max(0, builds.length - 1))),
    builds,
    inventory,
    cupClears,
    hasJob: row.has_job == null ? true : Boolean(row.has_job),
    jobMissStreak: Number.isFinite(Number(row.job_miss_streak))
      ? Math.max(0, Math.floor(Number(row.job_miss_streak)))
      : 0,
    jobCorrectStreak: Number.isFinite(Number(row.job_correct_streak))
      ? Math.max(0, Math.floor(Number(row.job_correct_streak)))
      : 0,
    jobRaiseLevel: Number.isFinite(Number(row.job_raise_level))
      ? Math.max(0, Math.floor(Number(row.job_raise_level)))
      : 0,
    career,
    saveRevision,
  };

  // Persist server-side migration/sanitization if JSON changed
  const clearsJson = JSON.stringify(cupClears);
  const storedClears = row.cup_clears_json || '{}';
  reconcileCargo(state);
  const careerJson = JSON.stringify(career);
  const storedCareer = row.career_json || '{}';
  if (
    JSON.stringify(builds) !== row.builds_json
    || JSON.stringify(inventory) !== row.inventory_json
    || clearsJson !== storedClears
    || careerJson !== storedCareer
  ) {
    return await savePlayerStateRaw(db, userId, state);
  }

  return state;
}

export async function loadPlayerStateUnlocked(db, userId) {
  return loadPlayerStateRaw(db, userId);
}

export async function savePlayerStateUnlocked(db, userId, state) {
  return savePlayerStateRaw(db, userId, state);
}

export async function loadPlayerSave(db, userId) {
  return withUserLock(userId, () => loadPlayerStateRaw(db, userId));
}

// ---------------------------------------------------------------------------
// Career Calendar
// ---------------------------------------------------------------------------

export function ensureCareer(state) {
  state.career = sanitizeCareer(state.career);
  return state.career;
}

/** Deliver any Rainforest shipments that are due at the current career clock. */
export function deliverDueShipmentsToState(state) {
  const career = ensureCareer(state);
  const delivered = [];
  const remaining = [];

  for (const ship of career.pendingShipments || []) {
    if (!isShipmentDeliverable(ship, career)) {
      remaining.push(ship);
      continue;
    }
    if (ship.kind === 'part' && ship.payload) {
      const inst = sanitizePartInstance(ship.payload);
      if (inst) {
        state.inventory.push(inst);
        delivered.push({ kind: 'part', part: inst, shipmentId: ship.id });
        recordDelivery(career, ship);
      }
    } else if (ship.kind === 'chassis' && ship.payload) {
      const build = sanitizeBuild(ship.payload);
      if (build && state.builds.length < MAX_BUILDS) {
        state.builds.push(build);
        state.activeBuildIdx = state.builds.length - 1;
        delivered.push({ kind: 'chassis', build, shipmentId: ship.id });
        recordDelivery(career, ship);
      } else if (build) {
        // No bay room — keep pending
        remaining.push(ship);
        continue;
      }
    }
  }

  career.pendingShipments = remaining;
  return { delivered, changed: delivered.length > 0 };
}

/**
 * Advance career hour (quiz answers). Returns { advancedDay, faceSpace, delivered, notices }.
 * Mutates state in place; caller persists.
 * `deferDayEnd` wraps past midnight onto 12:00 AM+ without FaceSpace / send-home so a
 * multi-question garage action can finish; `settleOvernight` then ends the day at 8:00 AM.
 */
export function advanceCareerHourOnState(state, hours = 1, { userId = null, deferDayEnd = false, ticketRaceHold = false, ticketLiveCovered = false } = {}) {
  const career = ensureCareer(state);
  const n = Math.max(1, Math.floor(Number(hours) || 1));
  let advancedDay = false;
  let faceSpace = null;
  let delivered = [];
  const notices = [];

  const prevHour = Number.isFinite(Number(career.hour)) ? Number(career.hour) : DAY_START_HOUR;
  const prevMinute = Number(career.minute) || 0;
  settleTicketCatchUpUnlessLive(career, n * 60, {
    fromHour: prevHour,
    fromMinute: prevMinute,
    raceHold: ticketRaceHold,
    liveCovered: ticketLiveCovered,
  });
  career.hour = prevHour + n;

  const crossedNoon = prevHour < NOON_HOUR && career.hour >= NOON_HOUR && career.hour < DAY_END_HOUR;
  if (crossedNoon) {
    const shipRes = deliverDueShipmentsToState(state);
    delivered = shipRes.delivered;
    if (delivered.length) notices.push({ type: 'shipment', delivered });
  }

  if (career.hour >= DAY_END_HOUR) {
    if (deferDayEnd) {
      career.hour -= 24;
      career.minute = 0;
    } else {
      const dayRes = advanceCareerDayOnState(state, { userId });
      advancedDay = true;
      faceSpace = dayRes.faceSpace;
      delivered = delivered.concat(dayRes.delivered || []);
      notices.push(...(dayRes.notices || []));
    }
  }

  return { advancedDay, faceSpace, delivered, notices, career: state.career };
}

/** If the clock is at/after midnight, end the day and start the next morning at 8:00 AM. */
export function settleOvernightDayOnState(state, { userId = null } = {}) {
  const career = ensureCareer(state);
  if (!isOvernightHour(career.hour)) {
    return { advancedDay: false, faceSpace: null, delivered: [], notices: [], career: state.career };
  }
  const dayRes = advanceCareerDayOnState(state, { userId });
  return {
    advancedDay: true,
    faceSpace: dayRes.faceSpace,
    delivered: dayRes.delivered || [],
    notices: dayRes.notices || [],
    career: state.career,
  };
}

/**
 * Advance the open-world clock. 1 real second is 2 in-game minutes (client scale).
 * Crossing noon delivers shipments. Crossing midnight ends the day at 8:00 AM;
 * the client returns the player to Cedar Valley Garage.
 */
export function advanceCareerMinutesOnState(state, minutes, { userId = null, ticketRaceHold = false, ticketLiveCovered = false } = {}) {
  let career = ensureCareer(state);
  let left = Math.max(0, Math.min(24 * 60, Math.floor(Number(minutes) || 0)));
  let advancedDay = false;
  let faceSpace = null;
  const delivered = [];
  const notices = [];
  while (left > 0) {
    const room = 60 - (Number(career.minute) || 0);
    const step = Math.min(room, left);
    settleTicketCatchUpUnlessLive(career, step, {
      fromHour: Number(career.hour) || 0,
      fromMinute: Number(career.minute) || 0,
      raceHold: ticketRaceHold,
      liveCovered: ticketLiveCovered,
    });
    career.minute = (Number(career.minute) || 0) + step;
    left -= step;
    if (career.minute < 60) break;
    career.minute = 0;
    const prevHour = Number(career.hour) || 0;
    career.hour = prevHour + 1;
    if (prevHour < NOON_HOUR && career.hour >= NOON_HOUR && career.hour < DAY_END_HOUR) {
      const shipRes = deliverDueShipmentsToState(state);
      // Delivering replaces state.career: keep counting on the live one, not a discarded copy.
      career = state.career;
      if (shipRes.delivered.length) {
        delivered.push(...shipRes.delivered);
        notices.push({ type: 'shipment', delivered: shipRes.delivered });
      }
    }
    if (career.hour >= DAY_END_HOUR) {
      const dayRes = advanceCareerDayOnState(state, { userId });
      advancedDay = true;
      faceSpace = dayRes.faceSpace;
      if (dayRes.delivered?.length) delivered.push(...dayRes.delivered);
      notices.push(...(dayRes.notices || []));
    }
  }
  return { advancedDay, faceSpace, delivered, notices, career: state.career };
}

/**
 * Advance the clock forward to hour:minute on the current day. Never goes backward and
 * never rolls past midnight: returns null (no change) when the clock is already there or later.
 */
export function advanceCareerClockToOnState(state, hour, minute = 0, { userId = null, ticketRaceHold = false, ticketLiveCovered = false } = {}) {
  const career = ensureCareer(state);
  const target = Math.max(0, Math.min(23, Math.round(Number(hour) || 0))) * 60
    + Math.max(0, Math.min(59, Math.round(Number(minute) || 0)));
  const now = (Number(career.hour) || 0) * 60 + (Number(career.minute) || 0);
  if (target <= now) return null;
  return advanceCareerMinutesOnState(state, target - now, { userId, ticketRaceHold, ticketLiveCovered });
}

export function jumpCareerClockOnState(state, hour, minute = 0, { userId = null, ticketRaceHold = false, ticketLiveCovered = false } = {}) {
  const career = ensureCareer(state);
  const target = Math.max(0, Math.min(23, Math.round(Number(hour) || 0))) * 60
    + Math.max(0, Math.min(59, Math.round(Number(minute) || 0)));
  const now = (Number(career.hour) || 0) * 60 + (Number(career.minute) || 0);
  if (target >= now) return advanceCareerMinutesOnState(state, target - now, { userId, ticketRaceHold, ticketLiveCovered });
  const toMidnight = (24 * 60) - now;
  const first = advanceCareerMinutesOnState(state, toMidnight, { userId, ticketRaceHold, ticketLiveCovered });
  const second = advanceCareerMinutesOnState(state, target, { userId, ticketRaceHold, ticketLiveCovered });
  return {
    advancedDay: true,
    faceSpace: second.faceSpace || first.faceSpace,
    delivered: [...(first.delivered || []), ...(second.delivered || [])],
    notices: [...(first.notices || []), ...(second.notices || [])],
    career: state.career,
  };
}

/**
 * Advance to the next calendar day. Mutates state.
 * FaceSpace sales/refresh require userId for listing store.
 */
export function advanceCareerDayOnState(state, { userId = null, startHour = null } = {}) {
  let career = ensureCareer(state);
  const notices = [];
  const yesterdayLog = Array.isArray(career.dayLog) ? career.dayLog.slice() : [];
  const sleptIn = isOvernightHour(career.hour);
  const unackedEvents = career.morningReport && Array.isArray(career.morningReport.events)
    ? career.morningReport.events.slice()
    : [];

  const ticketPay = payoutTrackTicketsOnCareer(career);
  if (ticketPay.paid > 0) {
    state.money = Math.max(0, Math.round((Number(state.money) || 0) + ticketPay.paid));
    recordLedger(career, {
      kind: 'sales',
      amount: ticketPay.paid,
      label: 'TRACK TICKETS',
    });
    notices.push({ type: 'ticketSales', paid: ticketPay.paid, sold: ticketPay.sold });
  }
  if (ticketPay.raised) notices.push({ type: 'ticketPriceUp', priceTo: ticketPay.priceTo });
  if (ticketPay.dropped) notices.push({ type: 'ticketPriceDown', priceTo: ticketPay.priceTo });

  const saleRes = applyFaceSpaceSalesToState(state);
  let listings = null;
  if (userId != null) {
    listings = refreshFaceSpaceListings(userId);
  }
  // FaceSpace sales call ensureCareer(), which replaces state.career: re-read it so the
  // new date/clock below land on the live career, not a discarded copy.
  career = ensureCareer(state);

  const morningHour = startHour == null || !Number.isFinite(Number(startHour))
    ? nextMorningHour(career)
    : Math.max(0, Math.min(23, Math.round(Number(startHour))));
  const next = nextCalendarDate(career);
  career.month = next.month;
  career.day = next.day;
  career.yearOffset = next.yearOffset;
  career.hour = morningHour;
  career.minute = 0;
  career.innHome = true;
  // Every way a day ends puts the player in bed at the Inn.
  career.awayFromGarage = false;
  career.location = sanitizeCareerLocation({ place: 'inn' });

  if (!career.storyWon && isPastDeadline(career)) {
    career.softLocked = true;
    notices.push({ type: 'softLock' });
  }

  // Noon deliveries only; day starts at 6am so nothing delivers at day start
  // unless already past delivery day (missed noon → deliver on next advance past noon / later day)
  const shipRes = deliverDueShipmentsToState(state);

  if (saleRes.sold?.length || saleRes.soldBuilds?.length) {
    notices.push({
      type: 'faceSpaceSales',
      sold: saleRes.sold,
      soldBuilds: saleRes.soldBuilds,
      totalEarned: saleRes.totalEarned,
    });
  }
  if (shipRes.delivered.length) {
    notices.push({ type: 'shipment', delivered: shipRes.delivered });
  }

  // Morning Report: yesterday's log + overnight notices + today's schedule.
  // Stale "today" items from an unacked earlier report are dropped.
  const STALE_TODAY_KINDS = new Set(['shipmentToday', 'tournamentDay', 'rainToday', 'stormToday', 'snowToday', 'snowStormToday', 'fogToday']);
  const carried = unackedEvents.filter((e) => e && !STALE_TODAY_KINDS.has(e.kind));
  // Re-read: helpers above call ensureCareer(), which replaces state.career.
  const today = ensureCareer(state);
  // Roll the new forecast day before the Morning Report checks today's weather.
  ensureWeatherForecast(today);
  const fresh = buildMorningEvents(today, { yesterday: yesterdayLog, sleptIn, notices });
  const events = carried.concat(fresh).slice(-MORNING_EVENT_CAP);
  today.dayLog = [];
  today.morningReport = events.length
    ? { month: today.month, day: today.day, yearOffset: today.yearOffset, events }
    : null;
  issueGazetteOnCareer(today);

  return {
    faceSpace: {
      sold: saleRes.sold,
      soldBuilds: saleRes.soldBuilds,
      totalEarned: saleRes.totalEarned,
      remainingListed: saleRes.remainingListed,
      listings,
    },
    delivered: shipRes.delivered,
    notices,
    career: state.career,
    softLocked: career.softLocked,
  };
}

export async function advanceCareerDay(db, userId) {
  return withUserLock(userId, async () => {
    const state = await loadPlayerStateRaw(db, userId);
    const gate = assertCareerAction(state.career, 'advanceDay');
    if (!gate.ok) return gate;
    const result = advanceCareerDayOnState(state, { userId });
    const saved = await savePlayerStateRaw(db, userId, state);
    return { ok: true, ...result, player: saved };
  });
}

export async function ackMorningReport(db, userId) {
  return withUserLock(userId, async () => {
    const state = await loadPlayerStateRaw(db, userId);
    ensureCareer(state).morningReport = null;
    const saved = await savePlayerStateRaw(db, userId, state);
    return { ok: true, player: saved };
  });
}

/** A new #1 map time outside contests and tournaments: Notoriety now, a Gazette story later. */
export function recordMapRecordToState(state, { id, mapId, recordTime }) {
  const career = ensureCareer(state);
  const map = MAPS.find((m) => m.id === mapId);
  return pushMapRecord(career, {
    id,
    mapId,
    mapName: (map && map.name) || '',
    month: career.month,
    day: career.day,
    yearOffset: career.yearOffset,
    weekday: weekdayIndex(career),
    recordTime,
  });
}

export async function commitMapRecord(db, userId, record) {
  return withUserLock(userId, async () => {
    const state = await loadPlayerStateRaw(db, userId);
    if (recordMapRecordToState(state, record)) await savePlayerStateRaw(db, userId, state);
  });
}

export async function ackGazette(db, userId) {
  return withUserLock(userId, async () => {
    const state = await loadPlayerStateRaw(db, userId);
    const career = ensureCareer(state);
    career.gazette = null;
    issueGazetteOnCareer(career);
    const saved = await savePlayerStateRaw(db, userId, state);
    return { ok: true, player: saved };
  });
}

/**
 * Log a red (outside-the-fence) open-world tow. Normally goes on today's log (reported
 * tomorrow morning). If an unacked Morning Report exists, the day rolled during this
 * outing (the hub modal blocks leaving otherwise), so the tow belongs in that report.
 * A blue (inside-the-fence) tow is free and is never reported.
 * `toInn`: the tow ran into the next day, so it ended at the Inn instead of the garage.
 */
export function recordTowOnState(state, { inTown = false, toInn = false } = {}) {
  if (inTown) return false;
  const career = ensureCareer(state);
  const ev = {
    kind: 'tow',
    title: 'TOWED BACK',
    text: `You broke down out past town and got towed back to ${toInn ? 'the Inn' : 'Cedar Valley Garage'}. Your damage was kept.`,
  };
  const report = career.morningReport;
  if (report && Array.isArray(report.events) && report.events.length < MORNING_EVENT_CAP) {
    report.events.unshift(ev);
    return true;
  }
  return logCareerEvent(career, ev);
}

/**
 * Apply an open-world tow. Inside the fence nothing changes: no time passes. Outside it, the
 * clock goes forward to TOW_ARRIVAL_HOUR, or the day ends when it is already later (towEndsDay).
 * `passTime` is false when the day already rolled over on the way, so only the log is written.
 * Soft-locked careers are towed without the clock moving.
 */
export function applyTowOnState(state, { userId = null, inTown = false, passTime = false } = {}) {
  if (inTown) return { advancedDay: false };
  const endsDay = passTime && towEndsDay(ensureCareer(state));
  recordTowOnState(state, { inTown, toInn: endsDay || !passTime });
  if (endsDay) return { ...advanceCareerDayOnState(state, { userId }), advancedDay: true };
  if (!passTime || state.career.softLocked) return { advancedDay: false };
  return advanceCareerClockToOnState(state, TOW_ARRIVAL_HOUR, 0, { userId }) || { advancedDay: false };
}

/** Save the parts the open-world cars have broken. `reports`: [{ buildId, uids, townUids }]. */
function applyWorldDamageOnState(state, reports) {
  const townBroken = [];
  let changed = false;
  for (const entry of (Array.isArray(reports) ? reports : []).slice(0, 2)) {
    if (!entry || typeof entry.buildId !== 'string' || !Array.isArray(entry.uids)) continue;
    const res = applyBrokenPartUidsToState(state, entry.buildId, entry.uids.slice(0, 64));
    if (res.changed) changed = true;
    const town = new Set(Array.isArray(entry.townUids) ? entry.townUids : []);
    for (const part of res.brokenParts) if (town.has(part.uid)) townBroken.push(part.uid);
  }
  return { changed, townBroken };
}

/** The free town tow: repair the parts broken inside the fence, on every car. */
function mendTownBrokenOnState(state, uids) {
  if (!uids.length) return false;
  let changed = false;
  for (const build of state.builds) {
    if (mendPartUidsInState(state, build.id, uids)) changed = true;
  }
  return changed;
}

/**
 * Open-world tow home; `advancedDay` in the result means the player wakes at the Inn. Damage, the
 * clock and the new location are saved together. `opId` makes a retry after a lost reply safe.
 */
export async function towHome(db, userId, { inTown = false, passTime = false, opId = null, damage = null } = {}) {
  return withUserLock(userId, async () => {
    const state = await loadPlayerStateRaw(db, userId);
    const id = typeof opId === 'string' && opId ? opId.slice(0, 64) : null;
    const last = ensureCareer(state).lastTow;
    if (id && last && last.id === id) return { ok: true, advancedDay: last.advancedDay, player: state };
    const broken = applyWorldDamageOnState(state, damage);
    if (inTown) {
      mendTownBrokenOnState(state, damage ? broken.townBroken : state.career.location.townBroken);
    }
    const result = applyTowOnState(state, { userId, inTown, passTime });
    const career = ensureCareer(state);
    const atInn = Boolean(result.advancedDay) || (!inTown && !passTime);
    career.location = sanitizeCareerLocation({ place: atInn ? 'inn' : 'garage' });
    career.awayFromGarage = false;
    if (id) career.lastTow = { id, advancedDay: Boolean(result.advancedDay) };
    careerAwaySeenAt.delete(String(userId));
    const saved = await savePlayerStateRaw(db, userId, state);
    return { ok: true, ...result, player: saved };
  });
}

export async function advanceCareerHour(db, userId, hours = 1) {
  return withUserLock(userId, async () => {
    const state = await loadPlayerStateRaw(db, userId);
    // Midnight rollover still advances day even if soft-locked shouldn't happen via quiz (blocked)
    if (state.career?.softLocked) {
      return {
        ok: false,
        status: 403,
        code: 'CAREER_SOFT_LOCKED',
        error: 'Career locked. Reset in Settings.',
        player: state,
      };
    }
    const race = await findUnsettledCareerRace(db, userId, ensureCareer(state));
    const result = advanceCareerHourOnState(state, hours, {
      userId,
      ticketRaceHold: Boolean(race),
      ticketLiveCovered: Boolean(state.career?.awayFromGarage),
    });
    // If hour advance rolled into a new day, FaceSpace refresh needs userId
    if (result.advancedDay && userId != null) {
      const listings = refreshFaceSpaceListings(userId);
      if (result.faceSpace) result.faceSpace.listings = listings;
    }
    const saved = await savePlayerStateRaw(db, userId, state);
    return { ok: true, ...result, player: saved };
  });
}

/** Apply +1 hour after a quiz answer; persists. Safe no-op when soft-locked. */
export async function tickCareerAfterQuiz(db, userId, { deferDayEnd = false, settleOvernight = false, skipHour = false } = {}) {
  return withUserLock(userId, async () => {
    const state = await loadPlayerStateRaw(db, userId);
    if (state.career?.softLocked) {
      return { ok: true, skipped: true, player: state };
    }
    const race = await findUnsettledCareerRace(db, userId, ensureCareer(state));
    const result = skipHour
      ? { advancedDay: false, faceSpace: null, delivered: [], notices: [], career: state.career }
      : advanceCareerHourOnState(state, 1, {
        userId,
        deferDayEnd,
        ticketRaceHold: Boolean(race),
        ticketLiveCovered: Boolean(state.career?.awayFromGarage),
      });
    if (settleOvernight && !result.advancedDay) {
      const settled = settleOvernightDayOnState(state, { userId });
      if (settled.advancedDay) {
        result.advancedDay = true;
        result.faceSpace = settled.faceSpace || result.faceSpace;
        result.delivered = (result.delivered || []).concat(settled.delivered || []);
        result.notices = (result.notices || []).concat(settled.notices || []);
        result.career = settled.career;
      }
    }
    if (result.advancedDay) {
      const listings = refreshFaceSpaceListings(userId);
      if (result.faceSpace) result.faceSpace.listings = listings;
      else result.faceSpace = { listings };
    }
    const saved = await savePlayerStateRaw(db, userId, state);
    return { ok: true, ...result, player: saved };
  });
}

export async function ackCareerSponsor(db, userId) {
  return withUserLock(userId, async () => {
    const state = await loadPlayerStateRaw(db, userId);
    ensureCareer(state).sponsorSeen = true;
    const saved = await savePlayerStateRaw(db, userId, state);
    return { ok: true, player: saved };
  });
}

export async function resetCareer(db, userId) {
  return withUserLock(userId, async () => {
    facePlaceStore.delete(String(userId));
    const starter = makeDefaultPlayerSave();
    // Fresh career still needs sponsor modal
    starter.career.sponsorSeen = false;
    await clearLedger(db, userId);
    const saved = await savePlayerStateRaw(db, userId, starter);
    refreshFaceSpaceListings(userId);
    return { ok: true, player: saved };
  });
}

/** Snapshot broken flags for soft-lock Time Trial restore. */
export function captureTtBreakSnapshot(state) {
  const builds = (state.builds || []).map((b) => ({
    id: b.id,
    parts: Object.fromEntries(
      Object.entries(b.parts || {}).map(([slot, val]) => {
        if (Array.isArray(val)) {
          return [slot, val.map((p) => (p ? {
            uid: p.uid,
            broken: Boolean(p.broken),
            fubar: Boolean(p.broken && p.fubar),
            repairProgress: p.broken ? Math.max(0, Math.floor(Number(p.repairProgress) || 0)) : 0,
          } : null))];
        }
        return [slot, val ? {
          uid: val.uid,
          broken: Boolean(val.broken),
          fubar: Boolean(val.broken && val.fubar),
          repairProgress: val.broken ? Math.max(0, Math.floor(Number(val.repairProgress) || 0)) : 0,
        } : null];
      })
    ),
  }));
  return { builds };
}

export function restoreTtBreakSnapshot(state, snapshot) {
  if (!snapshot || !Array.isArray(snapshot.builds)) return false;
  const byId = new Map(snapshot.builds.map((b) => [b.id, b]));
  let changed = false;
  for (const build of state.builds || []) {
    const snap = byId.get(build.id);
    if (!snap) continue;
    for (const [slot, val] of Object.entries(build.parts || {})) {
      const sVal = snap.parts?.[slot];
      if (Array.isArray(val) && Array.isArray(sVal)) {
        for (let i = 0; i < val.length; i++) {
          if (!val[i] || !sVal[i]) continue;
          if (val[i].uid === sVal[i].uid && Boolean(val[i].broken) !== Boolean(sVal[i].broken)) {
            val[i].broken = Boolean(sVal[i].broken);
            if (val[i].broken) {
              if (sVal[i].fubar) val[i].fubar = true;
              else delete val[i].fubar;
              const progress = Math.max(0, Math.floor(Number(sVal[i].repairProgress) || 0));
              if (progress > 0) val[i].repairProgress = progress;
              else delete val[i].repairProgress;
            } else {
              delete val[i].fubar;
              delete val[i].repairProgress;
            }
            changed = true;
          }
        }
      } else if (val && sVal && val.uid === sVal.uid) {
        if (Boolean(val.broken) !== Boolean(sVal.broken)) {
          val.broken = Boolean(sVal.broken);
          if (val.broken) {
            if (sVal.fubar) val.fubar = true;
            else delete val.fubar;
            const progress = Math.max(0, Math.floor(Number(sVal.repairProgress) || 0));
            if (progress > 0) val.repairProgress = progress;
            else delete val.repairProgress;
          } else {
            delete val.fubar;
            delete val.repairProgress;
          }
          changed = true;
        }
      }
    }
  }
  return changed;
}

export async function beginSoftLockTimeTrial(db, userId) {
  return withUserLock(userId, async () => {
    const state = await loadPlayerStateRaw(db, userId);
    const career = ensureCareer(state);
    if (!career.softLocked) {
      return { ok: true, player: state, softLocked: false };
    }
    career.ttBreakSnapshot = captureTtBreakSnapshot(state);
    const saved = await savePlayerStateRaw(db, userId, state);
    return { ok: true, player: saved, softLocked: true };
  });
}

export async function endSoftLockTimeTrial(db, userId) {
  return withUserLock(userId, async () => {
    const state = await loadPlayerStateRaw(db, userId);
    const career = ensureCareer(state);
    if (!career.softLocked || !career.ttBreakSnapshot) {
      career.ttBreakSnapshot = null;
      const saved = await savePlayerStateRaw(db, userId, state);
      return { ok: true, restored: false, player: saved };
    }
    restoreTtBreakSnapshot(state, career.ttBreakSnapshot);
    career.ttBreakSnapshot = null;
    const saved = await savePlayerStateRaw(db, userId, state);
    return { ok: true, restored: true, player: saved };
  });
}

export { assertCareerAction, sanitizeCareer };

// ---------------------------------------------------------------------------
// Cosmetic Preferences (non-economic)
// ---------------------------------------------------------------------------

export async function selectActiveBuild(db, userId, idx) {
  return withUserLock(userId, async () => {
    const state = await loadPlayerStateRaw(db, userId);
    const parsed = parseInt(idx, 10);
    if (!Number.isFinite(parsed) || state.builds.length === 0) {
      return { ok: false, error: 'Invalid build index' };
    }
    state.activeBuildIdx = Math.max(0, Math.min(parsed, state.builds.length - 1));
    const saved = await savePlayerStateRaw(db, userId, state);
    return { ok: true, player: saved };
  });
}

/** Rename a build. Livery color is fixed when the chassis is bought (no repainting). */
export async function updateBuildCosmetics(db, userId, buildId, { name }) {
  return withUserLock(userId, async () => {
    const state = await loadPlayerStateRaw(db, userId);
    const build = state.builds.find((b) => b.id === buildId);
    if (!build) return { ok: false, error: 'Build not found' };

    if (typeof name === 'string') {
      const cleanName = name.toUpperCase().trim().slice(0, 18);
      if (cleanName) build.name = cleanName;
    }

    const saved = await savePlayerStateRaw(db, userId, state);
    return { ok: true, player: saved };
  });
}

// ---------------------------------------------------------------------------
// Rainforest.com Server-Authoritative Purchases
// ---------------------------------------------------------------------------

function quoteShopPart(def, qualityId, shopId) {
  const shop = getShopProfile(shopId || 'rainforest');
  if (!def) return { ok: false, status: 400, error: 'Unknown part.' };
  if (isCrateDef(def)) {
    if (!shop.sellsCrates) return { ok: false, status: 400, error: 'This shop does not sell crates.' };
    const price = Math.max(10, Math.round(getRainforestPrice(def.baseCost, 'STANDARD') * shop.priceMult / 10) * 10);
    return { ok: true, shop, qualityId: 'STANDARD', price };
  }
  if (def.slot === 'tool' && !shop.sellsTools) {
    return { ok: false, status: 400, error: 'This shop does not sell mechanic tools.' };
  }
  const q = QUALITIES[qualityId] ? qualityId : null;
  if (!q || !shop.qualities.includes(q)) {
    return { ok: false, status: 400, error: 'That quality is not sold here.' };
  }
  const price = Math.max(10, Math.round(getRainforestPrice(def.baseCost, q) * shop.priceMult / 10) * 10);
  return { ok: true, shop, qualityId: q, price };
}

export async function buyRainforestPart(db, userId, { partId, qualityId, shopId = 'rainforest' }) {
  return withUserLock(userId, async () => {
    const def = PARTS_CATALOG[partId];
    const quote = quoteShopPart(def, qualityId, shopId);
    if (!quote.ok) return quote;

    const state = await loadPlayerStateRaw(db, userId);
    const gate = assertCareerAction(state.career, quote.shop.id === 'rainforest' ? 'shop' : 'localShop');
    if (!gate.ok) return gate;

    if (!hasGarageSpace(state, PART_GARAGE_SPACE)) {
      const sp = getGarageSpaceInfo(state);
      return {
        ok: false,
        status: 400,
        error: `Garage full (${sp.used}/${sp.capacity} parts in ${sp.bays} bay${sp.bays === 1 ? '' : 's'}). Sell parts or buy a Bay in Tools!`,
      };
    }

    const { price, shop, qualityId: q } = quote;
    if (state.money < price) {
      return { ok: false, status: 400, error: `Need $${price} (you have $${state.money}).` };
    }

    const inst = createPartInstance(def.id, q, false);
    state.money = Math.round(state.money - price);
    const career = ensureCareer(state);
    recordLedger(career, { kind: 'spent', amount: price, label: `${def.name} (${q})` });
    if (shop.instant) {
      state.inventory.push(inst);
      const saved = await savePlayerStateRaw(db, userId, state);
      return { ok: true, price, part: inst, pending: false, player: saved };
    }
    const arrive = shipmentArriveDate(career);
    const shipment = {
      id: makeUid('ship'),
      kind: 'part',
      payload: inst,
      arriveMonth: arrive.month,
      arriveDay: arrive.day,
      arriveYearOffset: arrive.yearOffset,
    };
    career.pendingShipments.push(shipment);
    const saved = await savePlayerStateRaw(db, userId, state);
    return {
      ok: true,
      price,
      part: inst,
      pending: true,
      shipment,
      player: saved,
    };
  });
}

export async function buyRainforestTool(db, userId, { toolId }) {
  return withUserLock(userId, async () => {
    const tool = RAINFOREST_TOOLS.find((t) => t.id === toolId);
    if (!tool) return { ok: false, status: 400, error: 'Unknown tool.' };

    const state = await loadPlayerStateRaw(db, userId);
    const gate = assertCareerAction(state.career, 'shop');
    if (!gate.ok) return gate;

    if (tool.id === 'garage_bay' && state.garageBays >= MAX_GARAGE_BAYS) {
      return {
        ok: false,
        status: 400,
        error: `Garage is already at maximum capacity (${MAX_GARAGE_BAYS} bays).`,
      };
    }
    const price = getRainforestToolPrice(tool, state.garageBays);
    if (state.money < price) {
      return {
        ok: false,
        status: 400,
        error: `Need $${price.toLocaleString()} (you have $${state.money.toLocaleString()}).`,
      };
    }

    state.money = Math.round(state.money - price);
    recordLedger(ensureCareer(state), { kind: 'spent', amount: price, label: tool.name });
    if (tool.id === 'garage_bay') {
      state.garageBays = Math.min(MAX_GARAGE_BAYS, state.garageBays + 1);
    }
    const saved = await savePlayerStateRaw(db, userId, state);
    return { ok: true, price, tool, garageBays: saved.garageBays, player: saved };
  });
}

// ---------------------------------------------------------------------------
// FaceSpace Server-Side Listings, Purchases, and Sales
// ---------------------------------------------------------------------------

const facePlaceStore = new Map(); // userId -> listing[]

function pickRandom(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

function rollQuality() {
  const r = Math.random();
  if (r < 0.38) return 'LOW';
  if (r < 0.80) return 'STANDARD';
  return 'HIGH';
}

/** Parts for a random rig, following the garage's build rules (checkPartInstall). */
function rollFaceSpaceParts(chassis, chassisQuality, missingSlots) {
  const build = { chassisId: chassis.id, chassisQuality, parts: {} };
  const addRandomPart = (slotKey) => {
    const candidates = getPartsForSlot(slotKey)
      .map((def) => ({ def, quality: rollQuality() }))
      .filter(({ def, quality }) => checkPartInstall(def, build, quality).ok);
    if (candidates.length === 0) return;
    const { def, quality } = pickRandom(candidates);
    const inst = createPartInstance(def.id, quality, false);
    if (isMultiSlot(slotKey)) build.parts[slotKey] = [...(build.parts[slotKey] || []), inst];
    else build.parts[slotKey] = inst;
  };

  for (const slot of REQUIRED_SLOTS) {
    if (!missingSlots.has(slot.key)) addRandomPart(slot.key);
  }
  if (Math.random() < 0.45) {
    const count = Math.min(buildOptionSlotCount(build), Math.random() < 0.35 ? 2 : 1);
    for (let i = 0; i < count; i++) addRandomPart('options');
  }
  return build;
}

export function generateFaceSpaceListing(idx) {
  const chassis = pickRandom(CHASSIS_LIST);
  const chassisQuality = rollQuality();
  const isCompleteListing = idx % 2 === 0;
  const missingCount = isCompleteListing ? 0 : (1 + Math.floor(Math.random() * 3));
  const missingSlots = new Set();
  while (missingSlots.size < missingCount) missingSlots.add(pickRandom(REQUIRED_SLOTS).key);

  // Reroll the parts until the rig is within its chassis weight limit.
  let rolled = rollFaceSpaceParts(chassis, chassisQuality, missingSlots);
  for (let tries = 0; tries < 200 && computeBuildStats(rolled).isOverweight; tries++) {
    rolled = rollFaceSpaceParts(chassis, chassisQuality, missingSlots);
  }
  const { parts } = rolled;
  const rawValue = getAllInstalledParts(rolled).reduce(
    (sum, inst) => sum + PARTS_CATALOG[inst.partId].baseCost * QUALITIES[inst.quality].costMult,
    chassis.baseCost * QUALITIES[chassisQuality].costMult
  );

  const discount = isCompleteListing ? 0.62 : 0.46;
  const price = Math.max(450, Math.round((rawValue * discount) / 25) * 25);

  const namePool = STOCK_CAR_NAMES_BY_CHASSIS[chassis.id] || [chassis.name];
  const build = {
    id: makeUid('fp'),
    name: pickRandom(namePool),
    chassisId: chassis.id,
    chassisQuality,
    colorIdx: chassis.colorIdx,
    drivetrainMigrated: true,
    drivetrainSlotMigrated: true,
    parts,
  };
  const stats = computeBuildStats(build);

  return {
    listingId: makeUid('list'),
    price,
    build,
    stats,
    chassisName: chassis.name,
  };
}

export function refreshFaceSpaceListings(userId) {
  const listings = [];
  for (let i = 0; i < 6; i++) {
    listings.push(generateFaceSpaceListing(i));
  }
  facePlaceStore.set(String(userId), listings);
  return listings;
}

export function getOrCreateFaceSpaceListings(userId) {
  const key = String(userId);
  if (!facePlaceStore.has(key)) {
    return refreshFaceSpaceListings(userId);
  }
  return facePlaceStore.get(key);
}

export async function buyFaceSpaceListing(db, userId, listingId) {
  return withUserLock(userId, async () => {
    const listings = getOrCreateFaceSpaceListings(userId);
    const idx = listings.findIndex((l) => l.listingId === listingId);
    if (idx < 0) return { ok: false, status: 404, error: 'Listing no longer available.' };
    const listing = listings[idx];

    const state = await loadPlayerStateRaw(db, userId);
    const gate = assertCareerAction(state.career, 'shop');
    if (!gate.ok) return gate;
    if (!hasGarageSpace(state, CHASSIS_GARAGE_SPACE)) {
      const sp = getGarageSpaceInfo(state);
      return {
        ok: false,
        status: 400,
        error: `Not enough garage space (need ${CHASSIS_GARAGE_SPACE}, ${sp.free} free in ${sp.bays} bay${sp.bays === 1 ? '' : 's'}). Buy a Bay in Rainforest > Tools!`,
      };
    }
    if (state.builds.length >= MAX_BUILDS) {
      return { ok: false, status: 400, error: `Garage full (max ${MAX_BUILDS} builds).` };
    }
    if (state.money < listing.price) {
      return { ok: false, status: 400, error: `Need $${listing.price} (you have $${state.money}).` };
    }

    state.money = Math.round(state.money - listing.price);
    recordLedger(ensureCareer(state), { kind: 'spent', amount: listing.price, label: 'FACESPACE RIG' });
    // Clone listing build so server listing store cannot be mutated later
    const purchasedBuild = JSON.parse(JSON.stringify(listing.build));
    state.builds.push(purchasedBuild);
    state.activeBuildIdx = state.builds.length - 1;
    listings.splice(idx, 1);

    const saved = await savePlayerStateRaw(db, userId, state);
    return { ok: true, listing, listings, player: saved };
  });
}

export async function queuePartForSale(db, userId, partUid) {
  return withUserLock(userId, async () => {
    const state = await loadPlayerStateRaw(db, userId);
    const gate = assertCareerAction(state.career, 'shop');
    if (!gate.ok) return gate;
    const part = state.inventory.find((p) => p.uid === partUid);
    if (!part) return { ok: false, status: 404, error: 'Part not found in inventory.' };
    if (part.stowedIn) return { ok: false, status: 400, error: 'Unload this part before listing it.' };
    if (part.listedForSale) return { ok: false, status: 400, error: 'Part is already listed.' };

    const price = getFaceSpaceSellPrice(part.partId, part.quality, part.broken);
    part.listedForSale = true;
    const saved = await savePlayerStateRaw(db, userId, state);
    return { ok: true, price, player: saved };
  });
}

export async function cancelPartSale(db, userId, partUid) {
  return withUserLock(userId, async () => {
    const state = await loadPlayerStateRaw(db, userId);
    const part = state.inventory.find((p) => p.uid === partUid);
    if (!part || !part.listedForSale) return { ok: false, status: 404, error: 'Listed part not found.' };

    delete part.listedForSale;
    const saved = await savePlayerStateRaw(db, userId, state);
    return { ok: true, player: saved };
  });
}

export async function queueBuildForSale(db, userId, buildId) {
  return withUserLock(userId, async () => {
    const state = await loadPlayerStateRaw(db, userId);
    const gate = assertCareerAction(state.career, 'shop');
    if (!gate.ok) return gate;
    const b = state.builds.find((x) => x.id === buildId);
    if (!b) return { ok: false, status: 404, error: 'Build not found.' };
    if (b.stowedIn) return { ok: false, status: 400, error: 'Unload this chassis before listing it.' };
    if (b.listedForSale) return { ok: false, status: 400, error: 'Chassis is already listed on FaceSpace.' };
    if (!isBuildBare(b)) {
      return { ok: false, status: 400, error: 'Remove all attached parts before selling this chassis.' };
    }
    const unlistedCount = state.builds.filter((x) => !x.listedForSale).length;
    if (unlistedCount <= 1) {
      return { ok: false, status: 400, error: 'You must keep at least 1 build in your garage.' };
    }

    const price = getFaceSpaceChassisSellPrice(b.chassisId, b.chassisQuality);
    b.listedForSale = true;
    const saved = await savePlayerStateRaw(db, userId, state);
    return { ok: true, price, build: b, player: saved };
  });
}

export async function cancelBuildSale(db, userId, buildId) {
  return withUserLock(userId, async () => {
    const state = await loadPlayerStateRaw(db, userId);
    const b = state.builds.find((x) => x.id === buildId);
    if (!b || !b.listedForSale) return { ok: false, status: 404, error: 'Listed chassis not found.' };

    delete b.listedForSale;
    const saved = await savePlayerStateRaw(db, userId, state);
    return { ok: true, player: saved };
  });
}

export function applyFaceSpaceSalesToState(state) {
  const sold = [];
  const soldBuilds = [];
  let totalEarned = 0;
  const remainingParts = [];

  for (const part of state.inventory) {
    if (part.listedForSale && Math.random() < 0.5) {
      const price = getFaceSpaceSellPrice(part.partId, part.quality, part.broken);
      totalEarned += price;
      sold.push({ part, price });
    } else {
      remainingParts.push(part);
    }
  }

  const activeBuildId = state.builds[state.activeBuildIdx]?.id;
  const remainingBuilds = [];
  let buildsLeft = state.builds.length;
  for (const b of state.builds) {
    if (b.listedForSale && isBuildBare(b) && buildsLeft > 1 && Math.random() < 0.5) {
      const price = getFaceSpaceChassisSellPrice(b.chassisId, b.chassisQuality);
      totalEarned += price;
      soldBuilds.push({ build: b, price });
      buildsLeft--;
    } else {
      remainingBuilds.push(b);
    }
  }

  let changed = false;
  if (sold.length > 0 || soldBuilds.length > 0) {
    state.inventory = remainingParts;
    state.builds = remainingBuilds;
    const newActiveIdx = remainingBuilds.findIndex((b) => b.id === activeBuildId);
    state.activeBuildIdx = newActiveIdx >= 0
      ? newActiveIdx
      : Math.max(0, Math.min(state.activeBuildIdx, remainingBuilds.length - 1));
    state.money = Math.max(0, Math.round(state.money + totalEarned));
    const salesCareer = ensureCareer(state);
    for (const { part, price } of sold) {
      const def = PARTS_CATALOG[part.partId];
      const name = def ? def.name : String(part.partId || 'PART');
      const q = part.quality ? ` (${part.quality}${part.broken ? ', BROKEN' : ''})` : (part.broken ? ' (BROKEN)' : '');
      recordLedger(salesCareer, { kind: 'sales', amount: price, label: `${name}${q}` });
    }
    for (const { build, price } of soldBuilds) {
      const ch = CHASSIS_CATALOG[build.chassisId];
      const name = ch ? ch.name : String(build.name || 'CHASSIS');
      const q = build.chassisQuality ? ` (${build.chassisQuality})` : '';
      recordLedger(salesCareer, { kind: 'sales', amount: price, label: `${name} CHASSIS${q}` });
    }
    changed = true;
  }

  const remainingListed =
    remainingParts.filter((p) => Boolean(p.listedForSale)).length +
    remainingBuilds.filter((b) => Boolean(b.listedForSale)).length;

  return { sold, soldBuilds, totalEarned, remainingListed, changed };
}

export async function resolveFaceSpaceSales(db, userId) {
  return withUserLock(userId, async () => {
    const state = await loadPlayerStateRaw(db, userId);
    const res = applyFaceSpaceSalesToState(state);
    const saved = res.changed ? await savePlayerStateRaw(db, userId, state) : state;
    return {
      sold: res.sold,
      soldBuilds: res.soldBuilds,
      totalEarned: res.totalEarned,
      remainingListed: res.remainingListed,
      player: saved,
    };
  });
}

// ---------------------------------------------------------------------------
// Garage Actions & Server-Authoritative Skill Check Binding
// ---------------------------------------------------------------------------

function attachMechanicToolDiscount(state, result, pool = null) {
  if (!result || !result.ok) return result;
  const tool = findOwnedMechanicTool(pool ? pitStopParts(state, pool) : state.inventory, result.action);
  if (!tool) {
    return {
      ...result,
      toolUid: null,
      toolPartId: null,
      toolQuality: null,
      toolName: null,
    };
  }
  return {
    ...result,
    requiredStreak: applyMechanicToolDiscount(result.requiredStreak, true),
    toolUid: tool.uid,
    toolPartId: tool.partId,
    toolQuality: tool.quality,
    toolName: tool.name,
  };
}

/**
 * `pitStop` is set by the server for work between tournament rounds: `{ tournamentId, racePool }`.
 * With a race pool, only the cars and parts brought to the track can be worked on.
 */
export function validateGarageActionOnState(state, { action, buildId, slotKey, partUid, pitStop = null }) {
  const validActions = new Set(['install', 'remove', 'repair_installed', 'repair_inventory', 'breakdown']);
  if (!validActions.has(action)) {
    return { ok: false, status: 400, error: 'Invalid garage action.' };
  }
  const pool = pitStop && pitStop.racePool ? getRacePool(state, pitStop.racePool) : null;
  if (pitStop && action === 'breakdown') {
    return { ok: false, status: 400, error: 'No time to break down a car between races.' };
  }
  /** Why a loose part cannot be used where the player is, or '' when it can. */
  const partOutOfReach = (inst, doing) => {
    if (pool) return pool.containerKeys.includes(inst.stowedIn) ? '' : 'That part is not at the track.';
    return inst.stowedIn ? `Unload this part from cargo before ${doing}.` : '';
  };

  if (action === 'repair_inventory') {
    const pInst = state.inventory.find((p) => p.uid === partUid);
    if (!pInst || !pInst.broken || pInst.listedForSale) {
      return { ok: false, status: 400, error: 'Broken inventory part not found.' };
    }
    const reach = partOutOfReach(pInst, 'repairing it in the garage');
    if (reach) return { ok: false, status: 400, error: reach };
    const def = PARTS_CATALOG[pInst.partId];
    if (!def) return { ok: false, status: 400, error: 'Unknown part definition.' };
    if (isToolPart(def)) {
      return { ok: false, status: 400, error: 'Mechanic tools cannot be repaired.' };
    }
    const requiredStreak = getRequiredQuestions(def.complexity, true, false);
    return attachMechanicToolDiscount(state, {
      ok: true,
      action,
      buildId: null,
      slotKey: def.slot,
      partUid: pInst.uid,
      partName: def.name,
      quality: pInst.quality,
      isRepair: true,
      inPlace: false,
      requiredStreak,
    }, pool);
  }

  const buildIdx = buildId
    ? state.builds.findIndex((b) => b.id === buildId)
    : state.activeBuildIdx;
  const build = state.builds[buildIdx];
  if (!build || build.listedForSale) {
    return { ok: false, status: 400, error: 'Target build not found or listed for sale.' };
  }
  if (pool && !pool.buildIds.has(build.id)) {
    return { ok: false, status: 400, error: 'That vehicle is not at the track.' };
  }

  if (action === 'breakdown') {
    const totalInstalled = getAllInstalledParts(build).length;
    if (totalInstalled === 0) {
      return { ok: false, status: 400, error: 'No installed parts to strip from this chassis.' };
    }
    if (!hasGarageSpace(state, totalInstalled * PART_GARAGE_SPACE)) {
      const sp = getGarageSpaceInfo(state);
      return {
        ok: false,
        status: 400,
        error: `Need ${totalInstalled} free garage space (${sp.free} free). Sell parts or buy a Bay in Rainforest > Tools!`,
      };
    }
    // Breakdown is intentionally unaffected by mechanic tools.
    return {
      ok: true,
      action: 'breakdown',
      buildId: build.id,
      slotKey: null,
      partUid: null,
      partName: build.name || 'VEHICLE',
      quality: '',
      isRepair: false,
      inPlace: false,
      requiredStreak: 5,
      toolUid: null,
      toolPartId: null,
      toolQuality: null,
      toolName: null,
    };
  }

  if (!ALL_SLOTS.some((s) => s.key === slotKey)) {
    return { ok: false, status: 400, error: 'Invalid slot key.' };
  }

  if (action === 'install') {
    const pInst = state.inventory.find((p) => p.uid === partUid);
    if (!pInst || pInst.broken || pInst.listedForSale) {
      return { ok: false, status: 400, error: 'Intact inventory part not found.' };
    }
    const def = PARTS_CATALOG[pInst.partId];
    if (!def || def.slot !== slotKey) {
      return { ok: false, status: 400, error: 'Part does not fit this slot.' };
    }
    const rules = checkPartInstall(def, build, pInst.quality);
    if (!rules.ok) return { ok: false, status: 400, error: rules.reason };
    if (isTrailerDef(def) && build.stowedIn) {
      return { ok: false, status: 400, error: 'Unload this vehicle from cargo before hitching a trailer.' };
    }
    const reach = partOutOfReach(pInst, 'installing it');
    if (reach) return { ok: false, status: 400, error: reach };
    if (pitStop && isTrailerDef(def)) {
      return { ok: false, status: 400, error: 'Trailers stay as they are until the tournament ends.' };
    }
    const requiredStreak = getRequiredQuestions(def.complexity, false, false);
    return attachMechanicToolDiscount(state, {
      ok: true,
      action,
      buildId: build.id,
      slotKey,
      partUid: pInst.uid,
      partName: def.name,
      quality: pInst.quality,
      isRepair: false,
      inPlace: false,
      requiredStreak,
    }, pool);
  }

  if (action === 'remove') {
    if (!pool && !canRemovePartFromGarage(state)) {
      const sp = getGarageSpaceInfo(state);
      return {
        ok: false,
        status: 400,
        error: `No garage space (${sp.used}/${sp.capacity}) to remove part! Sell parts or buy a Bay in Rainforest > Tools.`,
      };
    }
    const installed = getInstalledPartsForSlot(build, slotKey);
    const inst = partUid ? installed.find((p) => p.uid === partUid) : installed[0];
    if (!inst) return { ok: false, status: 400, error: 'Installed part not found.' };
    const def = PARTS_CATALOG[inst.partId];
    if (!def) return { ok: false, status: 400, error: 'Unknown part definition.' };
    if (pitStop && isTrailerDef(def)) {
      return { ok: false, status: 400, error: 'Trailers stay as they are until the tournament ends.' };
    }
    const requiredStreak = getRequiredQuestions(def.complexity, false, false);
    return attachMechanicToolDiscount(state, {
      ok: true,
      action,
      buildId: build.id,
      slotKey,
      partUid: inst.uid,
      partName: def.name,
      quality: inst.quality,
      isRepair: false,
      inPlace: false,
      requiredStreak,
    }, pool);
  }

  if (action === 'repair_installed') {
    const installed = getInstalledPartsForSlot(build, slotKey);
    const inst = partUid ? installed.find((p) => p.uid === partUid) : installed[0];
    if (!inst || !inst.broken) return { ok: false, status: 400, error: 'Broken installed part not found.' };
    const def = PARTS_CATALOG[inst.partId];
    if (!def) return { ok: false, status: 400, error: 'Unknown part definition.' };
    const requiredStreak = getRequiredQuestions(def.complexity, true, true);
    return attachMechanicToolDiscount(state, {
      ok: true,
      action,
      buildId: build.id,
      slotKey,
      partUid: inst.uid,
      partName: def.name,
      quality: inst.quality,
      isRepair: true,
      inPlace: true,
      requiredStreak,
    }, pool);
  }

  return { ok: false, status: 400, error: 'Unsupported garage action.' };
}

/**
 * Roll tool break chance for a matching owned tool and delete it on break.
 * Always rolls when a toolUid is provided (even if discount was clamped at 1Q).
 */
export function consumeMechanicToolUseOnState(state, { toolUid, toolQuality, toolName } = {}) {
  if (!toolUid) {
    return { brokeTool: false, toolName: null, player: null };
  }
  const idx = state.inventory.findIndex((p) => p && p.uid === toolUid);
  if (idx < 0) {
    return { brokeTool: false, toolName: null, player: null };
  }
  const chance = getToolBreakChance(toolQuality);
  const brokeTool = Math.random() < chance;
  if (!brokeTool) {
    return { brokeTool: false, toolName: toolName || null, player: null };
  }
  const removed = state.inventory.splice(idx, 1)[0];
  const name = toolName || (PARTS_CATALOG[removed.partId] && PARTS_CATALOG[removed.partId].name) || 'Tool';
  return { brokeTool: true, toolName: name, player: null };
}

export async function consumeMechanicToolUse(db, userId, toolInfo) {
  return withUserLock(userId, async () => {
    const state = await loadPlayerStateRaw(db, userId);
    const result = consumeMechanicToolUseOnState(state, toolInfo);
    if (!result.brokeTool) {
      return { ok: true, brokeTool: false, toolName: result.toolName, player: null };
    }
    const player = await savePlayerStateRaw(db, userId, state);
    return { ok: true, brokeTool: true, toolName: result.toolName, player };
  });
}

export async function validateGarageAction(db, userId, params) {
  return withUserLock(userId, async () => {
    const state = await loadPlayerStateRaw(db, userId);
    return validateGarageActionOnState(state, params);
  });
}

export async function executeGarageAction(db, userId, pendingAction) {
  return withUserLock(userId, async () => {
    const state = await loadPlayerStateRaw(db, userId);
    const check = validateGarageActionOnState(state, pendingAction);
    if (!check.ok) return check;

    const { action, buildId, slotKey, partUid } = check;
    const racePool = pendingAction.pitStop && pendingAction.pitStop.racePool;

    if (action === 'repair_inventory') {
      const p = state.inventory.find((x) => x.uid === partUid);
      markPartRepaired(p);
    } else if (action === 'install') {
      const build = state.builds.find((b) => b.id === buildId);
      const invIdx = state.inventory.findIndex((p) => p.uid === partUid);
      const part = state.inventory.splice(invIdx, 1)[0];
      delete part.stowedIn;
      if (!build.parts) build.parts = {};
      if (isMultiSlot(slotKey)) {
        if (!Array.isArray(build.parts[slotKey])) {
          build.parts[slotKey] = build.parts[slotKey] ? [build.parts[slotKey]] : [];
        }
        build.parts[slotKey].push(part);
      } else {
        build.parts[slotKey] = part;
      }
    } else if (action === 'remove') {
      const build = state.builds.find((b) => b.id === buildId);
      let removed = null;
      if (isMultiSlot(slotKey) || Array.isArray(build.parts[slotKey])) {
        const arr = Array.isArray(build.parts[slotKey]) ? build.parts[slotKey] : [build.parts[slotKey]];
        const idx = arr.findIndex((p) => p && p.uid === partUid);
        if (idx >= 0) {
          removed = arr.splice(idx, 1)[0];
          if (arr.length === 0) delete build.parts[slotKey];
          else build.parts[slotKey] = arr;
        }
      } else {
        removed = build.parts[slotKey];
        delete build.parts[slotKey];
      }
      if (!removed) return { ok: false, status: 400, error: 'Installed part no longer present.' };
      if (racePool) stowInRacePool(state, removed, getRacePool(state, racePool));
      state.inventory.push(removed);
    } else if (action === 'repair_installed') {
      const build = state.builds.find((b) => b.id === buildId);
      const installed = getInstalledPartsForSlot(build, slotKey);
      const target = installed.find((p) => p.uid === partUid);
      if (!target) return { ok: false, status: 400, error: 'Installed part no longer present.' };
      // Completing an in-place repair rolls a quality-based break chance (LOW 20%, STD 15%, HIGH 10%).
      const brokeItem = Math.random() < getRepairInPlaceBreakChance(target.quality);
      if (brokeItem) {
        markPartRepaired(target);
        markPartBroken(target);
        const savedBreak = await savePlayerStateRaw(db, userId, state);
        return { ok: true, brokeItem: true, fubar: Boolean(target.fubar), player: savedBreak };
      }
      markPartRepaired(target);
    } else if (action === 'breakdown') {
      const build = state.builds.find((b) => b.id === buildId);
      if (!build || !build.parts) return { ok: false, status: 400, error: 'Build not found.' };
      let count = 0;
      for (const slot of ALL_SLOTS) {
        const val = build.parts[slot.key];
        if (!val) continue;
        if (Array.isArray(val)) {
          for (const item of val) {
            if (item) {
              state.inventory.push(item);
              count++;
            }
          }
        } else {
          state.inventory.push(val);
          count++;
        }
        delete build.parts[slot.key];
      }
      const saved = await savePlayerStateRaw(db, userId, state);
      return { ok: true, count, player: saved };
    }

    const saved = await savePlayerStateRaw(db, userId, state);
    return { ok: true, player: saved };
  });
}

export async function applyFailedGarageAction(db, userId, pendingAction) {
  return withUserLock(userId, async () => {
    const state = await loadPlayerStateRaw(db, userId);
    if (!pendingAction || pendingAction.isRepair) {
      if (pendingAction && pendingAction.isRepair && pendingAction.partUid) {
        const inst = findPartByUidOnState(state, pendingAction.partUid, pendingAction.inPlace ? pendingAction.buildId : null);
        if (inst && inst.broken) {
          delete inst.repairProgress;
          const saved = await savePlayerStateRaw(db, userId, state);
          return { ok: true, brokeItem: false, player: saved };
        }
      }
      return { ok: true, brokeItem: false, player: state };
    }

    if (pendingAction.action === 'breakdown') {
      const build = state.builds.find((b) => b.id === pendingAction.buildId);
      if (!build || !build.parts) {
        return { ok: true, brokeItem: false, player: state };
      }
      const intactParts = getAllInstalledParts(build).filter((p) => p && !p.broken);
      if (intactParts.length === 0) {
        return { ok: true, brokeItem: false, player: state };
      }
      const target = intactParts[Math.floor(Math.random() * intactParts.length)];
      const qCfg = QUALITIES[target.quality] || QUALITIES.STANDARD;
      const brokeItem = Math.random() < qCfg.breakChance;
      if (!brokeItem) {
        return { ok: true, brokeItem: false, player: state };
      }
      markPartBroken(target);
      const def = PARTS_CATALOG[target.partId];
      const saved = await savePlayerStateRaw(db, userId, state);
      return {
        ok: true,
        brokeItem: true,
        fubar: Boolean(target.fubar),
        brokenPartName: (def && def.name) || target.partId,
        player: saved,
      };
    }

    const qCfg = QUALITIES[pendingAction.quality] || QUALITIES.STANDARD;
    const brokeItem = Math.random() < qCfg.breakChance;
    if (!brokeItem) {
      return { ok: true, brokeItem: false, player: state };
    }

    let brokenInst = null;
    if (pendingAction.action === 'install') {
      const p = state.inventory.find((x) => x.uid === pendingAction.partUid);
      if (p) {
        markPartBroken(p);
        brokenInst = p;
      }
    } else if (pendingAction.action === 'remove') {
      const build = state.builds.find((b) => b.id === pendingAction.buildId);
      if (build && build.parts && build.parts[pendingAction.slotKey]) {
        const installed = getInstalledPartsForSlot(build, pendingAction.slotKey);
        const target = installed.find((p) => p.uid === pendingAction.partUid);
        if (target) {
          markPartBroken(target);
          brokenInst = target;
        }
      }
    }

    const saved = await savePlayerStateRaw(db, userId, state);
    return { ok: true, brokeItem: true, fubar: Boolean(brokenInst && brokenInst.fubar), player: saved };
  });
}

export async function breakDownBuild(db, userId, buildId) {
  return withUserLock(userId, async () => {
    const state = await loadPlayerStateRaw(db, userId);
    const build = buildId
      ? state.builds.find((b) => b.id === buildId)
      : state.builds[state.activeBuildIdx];
    if (!build || !build.parts || build.listedForSale) {
      return { ok: false, status: 400, error: 'Build not found or listed for sale.' };
    }

    const totalInstalled = getAllInstalledParts(build).length;
    if (totalInstalled === 0) {
      return { ok: false, status: 400, error: 'No installed parts to strip from this chassis.' };
    }
    if (!hasGarageSpace(state, totalInstalled * PART_GARAGE_SPACE)) {
      const sp = getGarageSpaceInfo(state);
      return {
        ok: false,
        status: 400,
        error: `Need ${totalInstalled} free garage space (${sp.free} free). Sell parts or buy a Bay in Rainforest > Tools!`,
      };
    }

    let count = 0;
    for (const slot of ALL_SLOTS) {
      const val = build.parts[slot.key];
      if (!val) continue;
      if (Array.isArray(val)) {
        for (const item of val) {
          if (item) {
            state.inventory.push(item);
            count++;
          }
        }
      } else {
        state.inventory.push(val);
        count++;
      }
      delete build.parts[slot.key];
    }

    const saved = await savePlayerStateRaw(db, userId, state);
    return { ok: true, count, player: saved };
  });
}

// ---------------------------------------------------------------------------
// Race Consequences: Explosion Breakage & Cash Adjustments
// ---------------------------------------------------------------------------

/**
 * Commit specific installed part UIDs as broken on a player's build in SQLite.
 * Idempotent: already-broken parts are preserved and still reported in brokenParts
 * if requested in `uids`.
 */
export function applyBrokenPartUidsToState(state, buildId = null, uids = []) {
  const build = buildId
    ? state.builds.find((b) => b.id === buildId)
    : state.builds[state.activeBuildIdx];
  if (!build || !build.parts || !Array.isArray(uids) || uids.length === 0) {
    return { brokenParts: [], changed: false };
  }

  const uidSet = new Set(uids.filter((u) => typeof u === 'string' && u.length > 0));
  if (uidSet.size === 0) {
    return { brokenParts: [], changed: false };
  }

  const brokenParts = [];
  let changed = false;
  const visit = (part) => {
    if (!part || !part.uid || !uidSet.has(part.uid)) return;
    if (!part.broken) {
      markPartBroken(part);
      changed = true;
    }
    brokenParts.push({
      uid: part.uid,
      partId: part.partId,
      name: PARTS_CATALOG[part.partId]?.name || part.partId,
      fubar: Boolean(part.fubar),
    });
  };

  for (const slot of REQUIRED_SLOTS) {
    visit(build.parts[slot.key]);
  }
  for (const slot of OPTIONAL_SLOTS) {
    const val = build.parts[slot.key];
    if (Array.isArray(val)) {
      for (const item of val) visit(item);
    } else {
      visit(val);
    }
  }

  return { brokenParts, changed };
}

/** Mark parts whole again on a build: broken earlier in a race, then repaired on a pit strip. */
export function mendPartUidsInState(state, buildId = null, uids = []) {
  const build = buildId
    ? state.builds.find((b) => b.id === buildId)
    : state.builds[state.activeBuildIdx];
  const uidSet = new Set(uids);
  let changed = false;
  for (const part of Object.values((build && build.parts) || {}).flat()) {
    if (!part || !part.broken || !uidSet.has(part.uid)) continue;
    markPartRepaired(part);
    changed = true;
  }
  return changed;
}

export async function commitBrokenPartUids(db, userId, buildId = null, uids = [], repairedUids = []) {
  return withUserLock(userId, async () => {
    const state = await loadPlayerStateRaw(db, userId);
    const mended = mendPartUidsInState(state, buildId, repairedUids);
    const { brokenParts, changed } = applyBrokenPartUidsToState(state, buildId, uids);
    const saved = changed || mended ? await savePlayerStateRaw(db, userId, state) : state;
    return { brokenParts, player: saved };
  });
}

export function applyPitGirlRepairToState(state, buildId = null) {
  const build = buildId
    ? state.builds.find((b) => b.id === buildId)
    : state.builds[state.activeBuildIdx];
  if (!build || !build.parts) {
    return { repairedPart: null, changed: false };
  }

  // Repair 1 broken part: a required part first (it decides legality), else an optional one.
  let target = null;
  for (const slot of REQUIRED_SLOTS) {
    const part = build.parts[slot.key];
    if (part && part.broken) {
      target = { slotKey: slot.key, part };
      break;
    }
  }
  if (!target) {
    for (const slot of OPTIONAL_SLOTS) {
      const val = build.parts[slot.key];
      const list = Array.isArray(val) ? val : (val ? [val] : []);
      const part = list.find((p) => p && p.broken);
      if (part) {
        target = { slotKey: slot.key, part };
        break;
      }
    }
  }

  if (!target) {
    return { repairedPart: null, changed: false };
  }

  const { slotKey, part } = target;
  markPartRepaired(part);
  return {
    repairedPart: {
      uid: part.uid,
      partId: part.partId,
      slotKey,
      name: PARTS_CATALOG[part.partId]?.name || part.partId,
    },
    changed: true,
  };
}

/**
 * Between online tournament rounds (finish, DNF, or forfeit), Pit Girl fixes 1 broken part (required first) before next-round eligibility is checked.
 */
export async function pitGirlRepairSingleBrokenRequiredPart(db, userId, buildId = null) {
  return withUserLock(userId, async () => {
    const state = await loadPlayerStateRaw(db, userId);
    const { repairedPart, changed } = applyPitGirlRepairToState(state, buildId);
    const saved = changed ? await savePlayerStateRaw(db, userId, state) : state;
    return { repairedPart, player: saved };
  });
}

export async function breakRandomPartsOnExplosion(db, userId, buildId = null) {
  return withUserLock(userId, async () => {
    const state = await loadPlayerStateRaw(db, userId);
    const build = buildId
      ? state.builds.find((b) => b.id === buildId)
      : state.builds[state.activeBuildIdx];
    if (!build || !build.parts) {
      return { brokenParts: [], player: state };
    }

    const intactRequired = [];
    for (const slot of REQUIRED_SLOTS) {
      const val = build.parts[slot.key];
      if (val && !val.broken) intactRequired.push(val);
    }

    const intactOptional = [];
    for (const slot of OPTIONAL_SLOTS) {
      const val = build.parts[slot.key];
      if (!val) continue;
      if (Array.isArray(val)) {
        for (const item of val) {
          if (item && !item.broken) intactOptional.push(item);
        }
      } else if (!val.broken) {
        intactOptional.push(val);
      }
    }

    const totalIntact = intactRequired.length + intactOptional.length;
    if (totalIntact === 0) {
      return { brokenParts: [], player: state };
    }

    const shuffle = (arr) => {
      for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [arr[i], arr[j]] = [arr[j], arr[i]];
      }
    };
    shuffle(intactRequired);
    shuffle(intactOptional);

    const maxBreak = Math.min(3, totalIntact);
    const count = 1 + Math.floor(Math.random() * maxBreak);

    // Always break at least 1 required part (if any intact required part exists)
    // so wrecking always renders the vehicle ineligible until repaired or replaced.
    const chosen = [];
    if (intactRequired.length > 0) {
      chosen.push(intactRequired.shift());
    }
    const remainingPool = [...intactRequired, ...intactOptional];
    shuffle(remainingPool);
    while (chosen.length < count && remainingPool.length > 0) {
      chosen.push(remainingPool.shift());
    }

    const brokenParts = [];
    for (const part of chosen) {
      markPartBroken(part);
      brokenParts.push({
        uid: part.uid,
        partId: part.partId,
        name: PARTS_CATALOG[part.partId]?.name || part.partId,
        fubar: Boolean(part.fubar),
      });
    }

    const saved = await savePlayerStateRaw(db, userId, state);
    return { brokenParts, player: saved };
  });
}

export function applyCupClearToState(state, cupId, classId) {
  const nextClears = addCupClear(state.cupClears, cupId, classId);
  if (JSON.stringify(nextClears) === JSON.stringify(state.cupClears || {})) {
    return { changed: false };
  }
  state.cupClears = nextClears;
  // Black Diamond High before soft-lock = story championship win (infinite play)
  if (
    cupId === 'black-diamond'
    && classId === 'HIGH'
    && state.career
    && !state.career.softLocked
  ) {
    ensureCareer(state).storyWon = true;
  }
  return { changed: true };
}

export async function recordTournamentWin(db, userId, cupId, classId) {
  return withUserLock(userId, async () => {
    const state = await loadPlayerStateRaw(db, userId);
    const { changed } = applyCupClearToState(state, cupId, classId);
    if (!changed) {
      return { ok: false, player: state };
    }
    const saved = await savePlayerStateRaw(db, userId, state);
    return { ok: true, player: saved, cupId, classId };
  });
}

export async function setJobStatus(db, userId, hasJob) {
  return withUserLock(userId, async () => {
    const state = await loadPlayerStateRaw(db, userId);
    state.hasJob = Boolean(hasJob);
    if (state.hasJob) {
      state.jobMissStreak = 0;
      state.jobCorrectStreak = 0;
    } else {
      // Fired: clear hidden raise progress and earned raise levels.
      state.jobCorrectStreak = 0;
      state.jobRaiseLevel = 0;
    }
    const saved = await savePlayerStateRaw(db, userId, state);
    return {
      ok: true,
      hasJob: saved.hasJob,
      jobRaiseLevel: saved.jobRaiseLevel,
      jobCorrectStreak: saved.jobCorrectStreak,
      player: saved,
    };
  });
}

export async function setJobMissStreak(db, userId, missStreak) {
  const streak = Number.isFinite(Number(missStreak))
    ? Math.max(0, Math.floor(Number(missStreak)))
    : 0;
  return withUserLock(userId, async () => {
    const state = await loadPlayerStateRaw(db, userId);
    state.jobMissStreak = streak;
    return savePlayerStateRaw(db, userId, state);
  });
}

/**
 * Apply a work-shift answer to persistent job progress.
 * Correct answers advance a hidden streak; every `raiseStreakNeeded` earns a raise level.
 * Wrong answers reset the hidden correct streak (and update miss streak via caller).
 */
export async function applyJobWorkAnswerProgress(db, userId, { correct, raiseStreakNeeded = 20 } = {}) {
  const needed = Math.max(1, Math.floor(Number(raiseStreakNeeded) || 20));
  return withUserLock(userId, async () => {
    const state = await loadPlayerStateRaw(db, userId);
    let raised = false;
    if (correct) {
      state.jobMissStreak = 0;
      state.jobCorrectStreak = (state.jobCorrectStreak || 0) + 1;
      if (state.jobCorrectStreak >= needed) {
        state.jobRaiseLevel = (state.jobRaiseLevel || 0) + 1;
        state.jobCorrectStreak = 0;
        raised = true;
      }
    } else {
      state.jobCorrectStreak = 0;
      state.jobMissStreak = (state.jobMissStreak || 0) + 1;
    }
    const saved = await savePlayerStateRaw(db, userId, state);
    return {
      ok: true,
      raised,
      jobMissStreak: saved.jobMissStreak,
      jobCorrectStreak: saved.jobCorrectStreak,
      jobRaiseLevel: saved.jobRaiseLevel,
      player: saved,
    };
  });
}

export async function creditMoney(db, userId, amount, ledger = null) {
  const delta = Math.max(0, Math.round(Number(amount) || 0));
  return withUserLock(userId, async () => {
    const state = await loadPlayerStateRaw(db, userId);
    if (delta > 0) {
      state.money = Math.max(0, Math.round(state.money + delta));
      if (ledger && ledger.kind) {
        recordLedger(ensureCareer(state), { kind: ledger.kind, amount: delta, label: ledger.label || '' });
      }
      const saved = await savePlayerStateRaw(db, userId, state);
      return { ok: true, money: saved.money, player: saved };
    }
    return { ok: true, money: state.money, player: state };
  });
}

export async function deductMoney(db, userId, amount) {
  const cost = Math.max(0, Math.round(Number(amount) || 0));
  return withUserLock(userId, async () => {
    const state = await loadPlayerStateRaw(db, userId);
    if (cost > 0 && state.money < cost) {
      return { ok: false, money: state.money, error: `Insufficient cash (need $${cost}, have $${state.money}).` };
    }
    if (cost > 0) {
      state.money = Math.max(0, Math.round(state.money - cost));
      const saved = await savePlayerStateRaw(db, userId, state);
      return { ok: true, money: saved.money, player: saved };
    }
    return { ok: true, money: state.money, player: state };
  });
}

// ---------------------------------------------------------------------------
// Teacher Panel Utility: Unlock All 5 Garages & Populate Starter + 4 Template Builds, one per
// chassis, stock / maximized / minimized at LOW, STANDARD or HIGH
// ---------------------------------------------------------------------------

function teacherTemplateRigName(role, tpl, quality) {
  if (role === 'stock') {
    const pool = STOCK_CAR_NAMES_BY_CHASSIS[tpl.chassisId] || [tpl.name];
    return pickRandom(pool);
  }
  const abbr = (QUALITIES[quality] && QUALITIES[quality].label) || quality;
  const chassis = TEACHER_CHASSIS_TYPE[tpl.chassisId] || String(tpl.chassisId || '').toUpperCase();
  return `${abbr}/${chassis}`;
}

export function isTeacherGarageRole(role) {
  return TEMPLATE_ROLES.includes(role);
}

export function isTeacherGarageQuality(quality) {
  return parseTeacherGarageQuality(quality) != null;
}

/** LOW / STANDARD / HIGH, or null when the value is not a test-garage quality. */
export function parseTeacherGarageQuality(quality) {
  if (quality == null || quality === '') return 'STANDARD';
  const key = String(quality).toUpperCase();
  if (key === 'STD') return 'STANDARD';
  return TEACHER_GARAGE_QUALITIES.includes(key) ? key : null;
}

export function makeTeacherTestGarageBuilds(role, quality = 'STANDARD') {
  if (!isTeacherGarageRole(role)) throw new Error(`Unknown test garage role: ${role}`);
  const q = parseTeacherGarageQuality(quality);
  if (!q) throw new Error(`Unknown test garage quality: ${quality}`);
  const builds = [makeStarterBuild()];
  for (const tpl of getTemplatesByRole(role)) {
    const live = instantiateTemplateBuild(tpl, q);
    const parts = {};
    for (const [slotKey, val] of Object.entries(live.parts)) {
      if (Array.isArray(val)) {
        parts[slotKey] = val.map((inst) => createPartInstance(inst.partId, q, false));
      } else if (val && val.partId) {
        parts[slotKey] = createPartInstance(val.partId, q, false);
      }
    }
    const build = sanitizeBuild({
      id: makeUid('build'),
      name: teacherTemplateRigName(role, tpl, q),
      chassisId: live.chassisId,
      chassisQuality: q,
      colorIdx: Number.isInteger(live.colorIdx) ? live.colorIdx : getChassisColorIdx(live.chassisId),
      drivetrainMigrated: true,
      drivetrainSlotMigrated: true,
      parts,
    });
    if (build) builds.push(build);
  }
  return builds.slice(0, MAX_BUILDS);
}

export async function unlockTeacherTestGarage(db, userId, role, quality = 'STANDARD') {
  if (!parseTeacherGarageQuality(quality)) throw new Error(`Unknown test garage quality: ${quality}`);
  const builds = makeTeacherTestGarageBuilds(role, quality);
  return withUserLock(userId, async () => {
    const state = await loadPlayerStateRaw(db, userId);
    state.garageBays = MAX_GARAGE_BAYS;
    state.builds = builds;
    state.activeBuildIdx = 0;
    const saved = await savePlayerStateRaw(db, userId, state);
    return { ok: true, player: saved };
  });
}

export async function tickCareerMinutes(db, userId, minutes) {
  return withUserLock(userId, async () => {
    const state = await loadPlayerStateRaw(db, userId);
    const career = ensureCareer(state);
    if (career.softLocked) return { ok: true, player: state, advancedDay: false, notices: [] };
    const race = await findUnsettledCareerRace(db, userId, career);
    const result = advanceCareerMinutesOnState(state, minutes, {
      userId,
      ticketRaceHold: Boolean(race),
      ticketLiveCovered: Boolean(career.awayFromGarage),
    });
    const player = await savePlayerStateRaw(db, userId, state);
    return {
      ok: true,
      player,
      advancedDay: Boolean(result.advancedDay),
      notices: result.notices || [],
      faceSpace: result.faceSpace || null,
    };
  });
}

export async function reportLiveTrackTickets(db, userId, { visits = 0, seconds = 0, raiseFlag = false } = {}) {
  return withUserLock(userId, async () => {
    const state = await loadPlayerStateRaw(db, userId);
    const career = ensureCareer(state);
    if (career.softLocked || !career.awayFromGarage) {
      return { ok: true, accepted: 0, player: state };
    }
    const race = await findUnsettledCareerRace(db, userId, career);
    const res = acceptLiveTicketVisits(career, visits, {
      raceHold: Boolean(race),
      realSeconds: seconds,
      raiseFlag: Boolean(raiseFlag),
    });
    const player = await savePlayerStateRaw(db, userId, state);
    return { ok: true, accepted: res.accepted, player };
  });
}

export async function jumpCareerClock(db, userId, hour, minute = 0) {
  return withUserLock(userId, async () => {
    const state = await loadPlayerStateRaw(db, userId);
    const race = await findUnsettledCareerRace(db, userId, ensureCareer(state));
    jumpCareerClockOnState(state, hour, minute, {
      userId,
      ticketRaceHold: Boolean(race),
      ticketLiveCovered: Boolean(state.career?.awayFromGarage),
    });
    const player = await savePlayerStateRaw(db, userId, state);
    return { ok: true, player };
  });
}

/**
 * Real time (ms) each away player was last heard from: the drive-out and every heartbeat.
 * Kept in memory only, so a heartbeat costs no save; after a server restart nobody has an
 * entry and the next page session is treated as a long absence.
 */
const careerAwaySeenAt = new Map();

/**
 * The client's position report: sent when the player moves between places, when a car breaks or
 * dies, and as a heartbeat while out. `away` is true from driving out until landing back in the
 * hub, so a page that loads while it is still set was refreshed or lost its connection mid-outing.
 * `damage` (see applyWorldDamageOnState) is the full list of broken parts on the cars being
 * driven; leave it out when they are not on the road. `mendTown` repairs the town breaks on
 * arrival (one player brought a wrecked car home).
 */
export async function reportCareerLocation(db, userId, {
  away = false, place = null, inTown = false, dead = false, damage = null, mendTown = false,
} = {}, { now = Date.now() } = {}) {
  const next = Boolean(away);
  if (next) careerAwaySeenAt.set(String(userId), now);
  else careerAwaySeenAt.delete(String(userId));
  return withUserLock(userId, async () => {
    const state = await loadPlayerStateRaw(db, userId);
    const career = ensureCareer(state);
    const before = JSON.stringify([career.awayFromGarage, career.location]);
    const res = applyWorldDamageOnState(state, damage);
    let townBroken = career.awayFromGarage ? career.location.townBroken : [];
    if (Array.isArray(damage)) townBroken = res.townBroken;
    const mended = Boolean(!next && mendTown) && mendTownBrokenOnState(state, townBroken);
    career.awayFromGarage = next;
    career.location = sanitizeCareerLocation({
      place: place || career.location.place,
      inTown,
      dead: next && dead,
      townBroken: next ? townBroken : [],
    }, career.innHome);
    const changed = res.changed || mended;
    if (!changed && JSON.stringify([next, career.location]) === before) return { ok: true, away: next };
    const player = await savePlayerStateRaw(db, userId, state);
    return changed ? { ok: true, away: next, player } : { ok: true, away: next };
  });
}

/**
 * Today's contest or tournament session that never settled (the page left mid-race), or null.
 * Sessions are stamped with the career day they started on; older or unstamped ones are ignored.
 */
export async function findUnsettledCareerRace(db, userId, career) {
  let rows;
  try {
    rows = await db.all(
      `SELECT mode, race_id, round, meta_json FROM race_sessions
       WHERE user_id = ? AND mode IN ('CONTEST', 'TOURNAMENT') AND status IN ('STARTED', 'FINISHING')
       ORDER BY created_at DESC LIMIT 8`,
      [userId]
    );
  } catch {
    return null;
  }
  const today = dayIndex(career);
  for (const row of rows || []) {
    let meta = null;
    try { meta = JSON.parse(row.meta_json || '{}'); } catch { meta = null; }
    if (meta && Number(meta.careerDay) === today) {
      return { mode: row.mode, raceId: row.race_id, round: Number(row.round) || 0 };
    }
  }
  return null;
}

/**
 * Refresh / disconnect penalty, applied once per new page session.
 *
 * A contest or tournament left mid-race (`race`, from findUnsettledCareerRace) runs out without
 * the player: the clock goes to RACE_END_HOUR, the same as quitting it, instead of the penalty.
 *
 * Otherwise a save still marked `awayFromGarage` clears the flag, and only a page that comes back
 * within RECONNECT_PENALTY_WINDOW_SEC of last being seen (`awayGapMs`; null = unknown, treated as
 * long) advances the clock RECONNECT_PENALTY_HOURS. Reaching midnight ends the day there (next
 * morning 8:00 AM, the same sleep-in as any late night) and the leftover hours are dropped.
 * A clock already past midnight (a garage check that ran over) just settles the night.
 * Undrivable when last seen (`location.dead`): the tow they would have needed happens instead. In
 * town that is the free one, then the rules above; outside it is the red tow, however long the
 * page was gone, and no penalty hours on top. Damage reported during the outing always stays.
 * Soft-locked careers only clear the flag (and get the free town tow).
 */
export function applyReconnectPenaltyOnState(state, { userId = null, awayGapMs = null, race = null } = {}) {
  const career = ensureCareer(state);
  const none = { applied: false, advancedDay: false, minutes: 0, notices: [], faceSpace: null, kind: null };
  const wasAway = career.awayFromGarage;
  const { dead, inTown, townBroken } = career.location;
  career.awayFromGarage = false;
  if (wasAway || race) career.location = sanitizeCareerLocation({ place: 'garage' });
  const towed = wasAway && dead && !race;
  // Undrivable in town: the free tow, which repairs what broke in town.
  if (towed && inTown) mendTownBrokenOnState(state, townBroken);
  if (career.softLocked) return none;
  if (towed && !inTown) {
    const from = clockMinutes(career);
    const tow = applyTowOnState(state, { userId, passTime: true });
    return {
      applied: true,
      advancedDay: Boolean(tow.advancedDay),
      minutes: tow.advancedDay ? 0 : Math.max(0, clockMinutes(state.career) - from),
      notices: tow.notices || [],
      faceSpace: tow.faceSpace || null,
      kind: 'tow',
    };
  }

  let result;
  let minutes = 0;
  let kind;
  if (race) {
    kind = 'race';
    if (isOvernightHour(career.hour)) {
      result = settleOvernightDayOnState(state, { userId });
    } else {
      const before = (Number(career.hour) || 0) * 60 + (Number(career.minute) || 0);
      result = advanceCareerClockToOnState(state, RACE_END_HOUR, 0, { userId, ticketRaceHold: true });
      if (!result) return none;
      const after = state.career;
      minutes = (Number(after.hour) || 0) * 60 + (Number(after.minute) || 0) - before;
    }
  } else {
    if (!wasAway) return none;
    const quick = awayGapMs != null && awayGapMs >= 0 && awayGapMs < RECONNECT_PENALTY_WINDOW_SEC * 1000;
    if (!quick) return none;
    kind = 'refresh';
    if (isOvernightHour(career.hour)) {
      result = settleOvernightDayOnState(state, { userId });
    } else {
      const now = (Number(career.hour) || 0) * 60 + (Number(career.minute) || 0);
      minutes = Math.min(RECONNECT_PENALTY_HOURS * 60, Math.max(0, DAY_END_HOUR * 60 - now));
      result = advanceCareerMinutesOnState(state, minutes, { userId, ticketLiveCovered: false });
    }
  }

  if (result.advancedDay) {
    const today = ensureCareer(state);
    const ev = {
      kind: 'disconnect',
      title: 'LOST CONNECTION',
      text: kind === 'race'
        ? 'You lost connection mid-race. The event ran on without you, and getting back to the garage ran past midnight.'
        : `You left Cedar Valley mid-outing (refresh or disconnect). Getting back to the garage cost ${RECONNECT_PENALTY_HOURS} hours and ran past midnight.`,
    };
    if (today.morningReport && Array.isArray(today.morningReport.events)) {
      today.morningReport.events.unshift(ev);
      today.morningReport.events = today.morningReport.events.slice(0, MORNING_EVENT_CAP);
    } else {
      today.morningReport = { month: today.month, day: today.day, yearOffset: today.yearOffset, events: [ev] };
    }
  }

  return {
    applied: true,
    advancedDay: Boolean(result.advancedDay),
    minutes,
    notices: result.notices || [],
    faceSpace: result.faceSpace || null,
    kind,
  };
}

/** Called once per page session (boot / login). Applies the refresh / disconnect penalty. */
export async function resumeCareerSession(db, userId, { now = Date.now() } = {}) {
  const key = String(userId);
  const seenAt = careerAwaySeenAt.get(key);
  careerAwaySeenAt.delete(key);
  return withUserLock(userId, async () => {
    const state = await loadPlayerStateRaw(db, userId);
    const career = ensureCareer(state);
    const race = await findUnsettledCareerRace(db, userId, career);
    if (!career.awayFromGarage && !race) return { ok: true, penalty: null, wasAway: false, player: state };
    const res = applyReconnectPenaltyOnState(state, {
      userId,
      awayGapMs: seenAt != null ? now - seenAt : null,
      race,
    });
    const player = await savePlayerStateRaw(db, userId, state);
    return {
      ok: true,
      penalty: res.applied
        ? {
          kind: res.kind,
          raceMode: race ? race.mode : null,
          hours: res.kind === 'refresh' ? RECONNECT_PENALTY_HOURS : Math.round(res.minutes / 60),
          minutes: res.minutes,
          advancedDay: res.advancedDay,
        }
        : null,
      wasAway: true,
      player,
    };
  });
}

// ---------------------------------------------------------------------------
// Teacher Developer Console
// ---------------------------------------------------------------------------

/** Parse "18:30", "6pm", "6:15am", "18" into { hour, minute } or null. */
function parseDevClock(text) {
  const m = /^(\d{1,2})(?::(\d{1,2}))?\s*(am|pm)?$/i.exec(String(text || '').trim());
  if (!m) return null;
  let hour = Number(m[1]);
  const minute = m[2] != null ? Number(m[2]) : 0;
  const suffix = m[3] ? m[3].toLowerCase() : null;
  if (suffix) {
    if (hour < 1 || hour > 12) return null;
    if (suffix === 'am') hour = hour === 12 ? 0 : hour;
    else hour = hour === 12 ? 12 : hour + 12;
  }
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return { hour, minute };
}

function devCareerSummary(state) {
  const c = state.career;
  return `${formatCareerClock(c)}  ·  YEAR ${(c.yearOffset || 0) + 1}  ·  $${state.money}${c.softLocked ? '  ·  SOFT-LOCKED' : ''}`;
}

/**
 * Apply one teacher dev-console command to a player's own save.
 * Direct sets (time/date) skip day-roll side effects; `day` runs the normal day advance.
 */
export async function applyTeacherDevCommand(db, userId, command, args = []) {
  const cmd = String(command || '').trim().toLowerCase();
  const argv = Array.isArray(args) ? args.map((a) => String(a ?? '').trim()).filter(Boolean) : [];
  return withUserLock(userId, async () => {
    const state = await loadPlayerStateRaw(db, userId);
    const career = ensureCareer(state);
    const fail = (error) => ({ ok: false, status: 400, error });
    let message = '';
    let changed = true;

    switch (cmd) {
      case 'status':
        changed = false;
        message = devCareerSummary(state);
        break;
      case 'time': {
        const t = parseDevClock(argv.join(''));
        if (!t) return fail('Usage: time HH:MM | 6pm | 6:30am');
        career.hour = t.hour;
        career.minute = t.minute;
        deliverDueShipmentsToState(state);
        message = `Clock set: ${devCareerSummary(state)}`;
        break;
      }
      case 'date': {
        const m = /^(\d{1,2})[/-](\d{1,2})$/.exec(argv[0] || '');
        if (!m) return fail('Usage: date M/D [year]  (year 1 = first career year)');
        const month = Number(m[1]);
        const yearOffset = argv[1] != null ? Number(argv[1]) - 1 : career.yearOffset;
        if (month < 1 || month > 12) return fail('Month must be 1-12.');
        if (!Number.isInteger(yearOffset) || yearOffset < 0 || yearOffset > 9) return fail('Year must be 1-10.');
        const day = Number(m[2]);
        if (day < 1 || day > daysInMonth(month, yearOffset)) return fail(`Day must be 1-${daysInMonth(month, yearOffset)}.`);
        career.month = month;
        career.day = day;
        career.yearOffset = yearOffset;
        if (!career.storyWon && isPastDeadline(career)) career.softLocked = true;
        deliverDueShipmentsToState(state);
        message = `Date set: ${devCareerSummary(state)}`;
        break;
      }
      case 'day': {
        const n = argv[0] == null ? 1 : Number(argv[0]);
        if (!Number.isInteger(n) || n === 0 || Math.abs(n) > 60) {
          return fail('Usage: day [N]  (1 to 60 ends days normally, -1 to -60 goes back)');
        }
        const target = addDays(career, n);
        if (compareDates(target, CAREER_START) < 0 || compareDates(target, CAREER_DEADLINE) > 0) {
          const label = (d) => `${d.month}/${d.day} year ${d.yearOffset + 1}`;
          return fail(`Out of bounds: ${label(target)}. DAY must land between ${label(CAREER_START)} and ${label(CAREER_DEADLINE)}.`);
        }
        if (n > 0) {
          for (let i = 0; i < n; i++) advanceCareerDayOnState(state, { userId });
        } else {
          // Going back only moves the date: sales, deliveries and races are not undone.
          career.month = target.month;
          career.day = target.day;
          career.yearOffset = target.yearOffset;
        }
        const count = Math.abs(n);
        message = `${n > 0 ? 'Advanced' : 'Went back'} ${count} day${count === 1 ? '' : 's'}: ${devCareerSummary(state)}`;
        break;
      }
      case 'money': {
        const raw = argv[0] || '';
        const amount = Number(raw.replace(/[$,]/g, ''));
        if (!raw || !Number.isFinite(amount)) return fail('Usage: money 5000 | money +500 | money -500');
        const relative = /^[+-]/.test(raw);
        const before = state.money;
        state.money = Math.max(0, Math.min(99_999_999, Math.round(relative ? state.money + amount : amount)));
        if (state.money !== before) {
          recordLedger(career, { kind: 'adjust', amount: state.money - before, label: 'DEV CONSOLE' });
        }
        message = `Money: $${state.money}`;
        break;
      }
      case 'weather': {
        const want = String(argv[0] || '').trim().toLowerCase();
        const labelOf = (e) => (e.hell ? 'HELL' : e.fog ? 'FOG' : (e.snow && e.storm ? 'SNOW STORM' : (e.snow ? 'SNOW' : (e.storm ? 'STORM' : (e.rain ? 'RAIN' : 'DRY')))));
        const refreshMorning = () => {
          const report = career.morningReport;
          if (!report || !Array.isArray(report.events)) return;
          report.events = report.events.filter((e) => e && e.kind !== 'rainToday' && e.kind !== 'stormToday' && e.kind !== 'snowToday' && e.kind !== 'snowStormToday' && e.kind !== 'fogToday');
          if (!report.events.length) career.morningReport = null;
        };
        if (want) {
          if (want !== 'storm' && want !== 'rain' && want !== 'snow' && want !== 'snowstorm' && want !== 'fog' && want !== 'hell' && want !== 'clear' && want !== 'dry') {
            return fail('Usage: weather | weather storm | weather rain | weather snow | weather snowstorm | weather fog | weather hell | weather clear');
          }
          ensureWeatherForecast(career);
          const today = career.weatherForecast[0];
          const hell = want === 'hell';
          const snow = want === 'snow' || want === 'snowstorm';
          const storm = want === 'storm' || want === 'snowstorm';
          career.weatherForecast[0] = {
            month: today.month,
            day: today.day,
            yearOffset: today.yearOffset,
            rain: !hell && (storm || want === 'rain' || snow),
            storm: !hell && storm,
            snow: !hell && snow,
            hell,
            fog: want === 'fog',
          };
          refreshMorning();
          message = `Today set to ${labelOf(career.weatherForecast[0])}.`;
          break;
        }
        career.weatherForecast = [];
        ensureWeatherForecast(career);
        // An unread Morning Report must not keep announcing weather that was rerolled away.
        refreshMorning();
        const days = career.weatherForecast.map((e) => `${e.month}/${e.day} ${labelOf(e)}`);
        message = `Weather rerolled (today first):\n${days.slice(0, 4).join('  ·  ')}\n${days.slice(4).join('  ·  ')}`;
        break;
      }
      case 'unlock':
        career.softLocked = false;
        message = `Soft-lock cleared: ${devCareerSummary(state)}`;
        break;
      default:
        return fail(`Unknown command "${cmd}". Type HELP.`);
    }

    const player = changed ? await savePlayerStateRaw(db, userId, state) : state;
    return { ok: true, message, player };
  });
}

export async function getCargoView(db, userId) {
  const state = await loadPlayerSave(db, userId);
  return {
    ok: true,
    containers: listContainers(state),
    loose: looseCargoItems(state),
    contents: Object.fromEntries(listContainers(state).map((c) => [c.key, cargoContents(state, c.key)])),
  };
}

export async function setCargoLoad(db, userId, { key, item, unload = false }) {
  return withUserLock(userId, async () => {
    const state = await loadPlayerStateRaw(db, userId);
    const result = unload ? unloadCargo(state, key, item) : loadCargo(state, key, item);
    if (!result.ok) return { ...result, status: 400 };
    const player = await savePlayerStateRaw(db, userId, state);
    return { ok: true, player };
  });
}

// ---------------------------------------------------------------------------
// Crated chassis (Dock > CRATED) <-> Formbar inventory
// ---------------------------------------------------------------------------
// The route passes `inv` (lib/formbar-inventory.js), `startId`
// (FORMBAR_CRATE_ITEM_START_ID) and the player's `formbarId`. Load/unload only
// change the save; settleCrated pushes the difference to Formbar.

let crateIdCache = { startId: null, ids: null };

/** Map crate key -> Formbar item id, checking every id's name once. */
export async function resolveCrateItemIds(inv, startId) {
  if (!Number.isInteger(startId) || startId <= 0) {
    throw Object.assign(new Error('FORMBAR_CRATE_ITEM_START_ID is not set.'), { code: 'CRATES_UNCONFIGURED' });
  }
  if (crateIdCache.startId === startId && crateIdCache.ids) return crateIdCache.ids;
  const ids = {};
  for (const item of CRATE_ITEMS) {
    const id = startId + item.offset;
    const remote = await inv.getItem(id);
    if (!remote || remote.name !== item.name) {
      throw Object.assign(
        new Error(`Formbar item ${id} should be "${item.name}" but is "${remote ? remote.name : 'missing'}". Check FORMBAR_CRATE_ITEM_START_ID.`),
        { code: 'CRATES_MISMATCH' }
      );
    }
    ids[item.key] = id;
  }
  crateIdCache = { startId, ids };
  return ids;
}

async function readFormbarCrateCounts(inv, formbarId) {
  const rows = await inv.getInventory(formbarId);
  const counts = {};
  for (const row of rows) {
    const item = crateItemByName(row.name);
    if (!item || row.quantity <= 0) continue;
    counts[item.key] = (counts[item.key] || 0) + row.quantity;
  }
  return counts;
}

function removeBuildFromState(state, build) {
  const idx = state.builds.indexOf(build);
  if (idx < 0) return;
  const wasActive = state.activeBuildIdx === idx;
  state.builds.splice(idx, 1);
  if (wasActive) {
    const next = state.builds.findIndex((b) => b && !b.stowedIn && !b.listedForSale);
    state.activeBuildIdx = next >= 0 ? next : 0;
  } else if (state.activeBuildIdx > idx) {
    state.activeBuildIdx -= 1;
  }
  reconcileCargo(state);
}

/**
 * Push career.crateSync to Formbar. Mutates state; the caller saves.
 * baseline is moved forward after each Formbar call, so a retry never repeats one.
 */
async function settleCrateSyncInState(state, { formbarId, inv, ids }) {
  const career = ensureCareer(state);
  const sync = career.crateSync;
  const result = { sent: 0, received: 0, reclaimed: 0, changed: false };
  if (!sync) return result;
  result.changed = true;
  const live = await readFormbarCrateCounts(inv, formbarId);
  const keys = new Set([...Object.keys(sync.counts), ...Object.keys(sync.baseline)]);
  for (const key of keys) {
    const itemId = ids[key];
    if (!itemId) continue;
    const want = sync.counts[key] || 0;
    const base = sync.baseline[key] || 0;
    const delta = want - base;
    if (delta > 0) {
      await inv.giveItem(formbarId, itemId, delta);
      sync.baseline[key] = want;
      result.sent += delta;
    } else if (delta < 0) {
      const need = -delta;
      const take = Math.min(need, live[key] || 0);
      if (take > 0) {
        await inv.takeItem(formbarId, itemId, take);
        sync.baseline[key] = base - take;
        result.received += take;
      }
      let short = need - take;
      // The crate left Formbar (traded away) after it was unpacked here: take the chassis back.
      while (short > 0) {
        const build = state.builds.find((b) => b && sync.unpacked.includes(b.id)
          && buildCrateKey(b) === key && isBuildBare(b) && !b.stowedIn && !b.listedForSale);
        if (!build) break;
        removeBuildFromState(state, build);
        sync.unpacked = sync.unpacked.filter((id) => id !== build.id);
        result.reclaimed += 1;
        short -= 1;
      }
      sync.baseline[key] = want;
    }
  }
  career.crateSync = null;
  return result;
}

function crateSessionFail(err) {
  const code = err && err.code;
  const status = code === 'CRATES_UNCONFIGURED' || code === 'FORMBAR_UNCONFIGURED' || code === 'CRATES_MISMATCH' ? 503 : 502;
  return { ok: false, status, error: (err && err.message) || 'Formbar crate sync failed.' };
}

/** Dock opened: settle anything left over, then read the player's Formbar crates. */
export async function openCrated(db, userId, { formbarId, inv, startId }) {
  return withUserLock(userId, async () => {
    const state = await loadPlayerStateRaw(db, userId);
    let settled = null;
    try {
      const ids = await resolveCrateItemIds(inv, startId);
      settled = await settleCrateSyncInState(state, { formbarId, inv, ids });
      const counts = await readFormbarCrateCounts(inv, formbarId);
      ensureCareer(state).crateSync = { counts: { ...counts }, baseline: { ...counts }, unpacked: [] };
    } catch (err) {
      // Keep any partial settle progress (baseline moves after each Formbar call).
      await savePlayerStateRaw(db, userId, state);
      return crateSessionFail(err);
    }
    const player = await savePlayerStateRaw(db, userId, state);
    return { ok: true, counts: player.career.crateSync.counts, settled, player };
  });
}

export async function loadCrated(db, userId, { buildId }) {
  return withUserLock(userId, async () => {
    const state = await loadPlayerStateRaw(db, userId);
    const career = ensureCareer(state);
    if (!career.crateSync) return { ok: false, status: 409, error: 'Crates are not synced. Reopen the Dock.' };
    const build = state.builds.find((b) => b && b.id === buildId);
    const check = canCrateBuild(state, build);
    if (!check.ok) return { ...check, status: 400 };
    const key = buildCrateKey(build);
    removeBuildFromState(state, build);
    career.crateSync.counts[key] = (career.crateSync.counts[key] || 0) + 1;
    career.crateSync.unpacked = career.crateSync.unpacked.filter((id) => id !== build.id);
    const player = await savePlayerStateRaw(db, userId, state);
    return { ok: true, counts: player.career.crateSync.counts, player };
  });
}

export async function unloadCrated(db, userId, { chassisId, colorIdx }) {
  return withUserLock(userId, async () => {
    const state = await loadPlayerStateRaw(db, userId);
    const career = ensureCareer(state);
    if (!career.crateSync) return { ok: false, status: 409, error: 'Crates are not synced. Reopen the Dock.' };
    const parsed = parseCrateKey(crateKey(chassisId, Number(colorIdx)));
    if (!parsed) return { ok: false, status: 400, error: 'Unknown crate.' };
    const key = crateKey(parsed.chassisId, parsed.colorIdx);
    if ((career.crateSync.counts[key] || 0) <= 0) return { ok: false, status: 400, error: 'No crate like that in your cargo.' };
    if (state.builds.length >= MAX_BUILDS) {
      return { ok: false, status: 400, error: `Garage full (max ${MAX_BUILDS} vehicles).` };
    }
    if (!hasGarageSpace(state, CHASSIS_GARAGE_SPACE)) {
      return { ok: false, status: 400, error: `Need ${CHASSIS_GARAGE_SPACE} free garage space to unload a chassis.` };
    }
    const chassis = CHASSIS_CATALOG[parsed.chassisId];
    const build = {
      id: makeUid('build'),
      name: chassis.name.slice(0, 18),
      chassisId: chassis.id,
      chassisQuality: CRATED_UNLOAD_QUALITY,
      colorIdx: parsed.colorIdx,
      drivetrainMigrated: true,
      drivetrainSlotMigrated: true,
      parts: {},
    };
    state.builds.push(build);
    career.crateSync.counts[key] -= 1;
    if (career.crateSync.counts[key] <= 0) delete career.crateSync.counts[key];
    career.crateSync.unpacked.push(build.id);
    const player = await savePlayerStateRaw(db, userId, state);
    return { ok: true, counts: player.career.crateSync.counts, build, player };
  });
}

/** Dock closed: sync loaded/unloaded crates with Formbar. */
export async function settleCrated(db, userId, { formbarId, inv, startId }) {
  return withUserLock(userId, async () => {
    const state = await loadPlayerStateRaw(db, userId);
    if (!ensureCareer(state).crateSync) return { ok: true, sent: 0, received: 0, reclaimed: 0, player: state };
    let settled;
    try {
      const ids = await resolveCrateItemIds(inv, startId);
      settled = await settleCrateSyncInState(state, { formbarId, inv, ids });
    } catch (err) {
      await savePlayerStateRaw(db, userId, state);
      return crateSessionFail(err);
    }
    const player = await savePlayerStateRaw(db, userId, state);
    return { ok: true, sent: settled.sent, received: settled.received, reclaimed: settled.reclaimed, player };
  });
}

/**
 * Heavy Metal price for one broken part: the normal (not FUBAR) repair or repair-in-place
 * questions times the player's job pay per correct answer (class base + raises).
 * FUBAR still costs the shop the broken-part price, so the shop is the cheap way to fix one.
 */
function quoteShopRepairOnState(state, def, inPlace, { jobReward, jobRaiseBonus, complexityMultiplier } = {}) {
  const raiseLevel = Math.max(0, Math.floor(Number(state.jobRaiseLevel) || 0));
  const effectiveReward = Math.max(0, Math.floor(Number(jobReward) || 0))
    + raiseLevel * Math.max(0, Math.floor(Number(jobRaiseBonus) || 0));
  return getShopRepairQuote(def, { inPlace, jobReward: effectiveReward, complexityMultiplier });
}

/** Quotes for every broken part Heavy Metal can repair, keyed by part uid. */
export async function getShopRepairQuotes(db, userId, rates) {
  const state = await loadPlayerStateRaw(db, userId);
  const quotes = {};
  const add = (inst, inPlace) => {
    const def = inst && inst.broken ? PARTS_CATALOG[inst.partId] : null;
    if (def) quotes[inst.uid] = quoteShopRepairOnState(state, def, inPlace, rates);
  };
  for (const inst of state.inventory || []) {
    if (inst && !inst.listedForSale) add(inst, false);
  }
  for (const build of state.builds || []) {
    if (!build || build.listedForSale) continue;
    for (const inst of getAllInstalledParts(build)) add(inst, true);
  }
  return { ok: true, quotes };
}

export async function repairAtShop(db, userId, { partUid, buildId = null, expectedPrice = null, rates = {} }) {
  return withUserLock(userId, async () => {
    const state = await loadPlayerStateRaw(db, userId);
    const gate = assertCareerAction(state.career, 'localShop');
    if (!gate.ok) return gate;
    let inst = null;
    if (buildId) {
      const build = state.builds.find((b) => b && b.id === buildId);
      if (!build) return { ok: false, status: 404, error: 'Build not found.' };
      inst = getAllInstalledParts(build).find((p) => p && p.uid === partUid) || null;
    } else {
      inst = state.inventory.find((p) => p && p.uid === partUid) || null;
    }
    if (!inst) return { ok: false, status: 404, error: 'Part not found.' };
    if (!inst.broken) return { ok: false, status: 400, error: 'That part is not broken.' };
    const def = PARTS_CATALOG[inst.partId];
    if (!def) return { ok: false, status: 400, error: 'Unknown part.' };
    const { price } = quoteShopRepairOnState(state, def, Boolean(buildId), rates);
    // Never charge a different amount than the confirmation modal showed.
    if (expectedPrice != null && Number(expectedPrice) !== price) {
      return { ok: false, status: 409, error: `Repair price changed to $${price.toLocaleString()}. Try again.` };
    }
    if (state.money < price) return { ok: false, status: 400, error: `Need $${price}.` };
    state.money -= price;
    markPartRepaired(inst);
    recordLedger(ensureCareer(state), { kind: 'repair', amount: price, label: `REPAIR ${def.name}` });
    const player = await savePlayerStateRaw(db, userId, state);
    return { ok: true, price, player };
  });
}

export async function tradeUpParts(db, userId, { uids, confirm = false }) {
  return withUserLock(userId, async () => {
    const state = await loadPlayerStateRaw(db, userId);
    const gate = assertCareerAction(state.career, 'localShop');
    if (!gate.ok) return gate;
    if (!Array.isArray(uids) || uids.length !== 3) {
      return { ok: false, status: 400, error: 'Load three parts.' };
    }
    const parts = uids.map((uid) => state.inventory.find((p) => p && p.uid === uid && !p.stowedIn && !p.listedForSale));
    if (parts.some((p) => !p)) return { ok: false, status: 400, error: 'Each slot needs a loose part.' };
    if (new Set(uids).size !== 3) return { ok: false, status: 400, error: 'Use three different parts.' };
    // Broken and FUBAR parts are accepted; quality still decides the reward.
    const preview = tradeUpPreview(parts);
    if (!preview.ok) return { ...preview, status: 400 };
    if (!confirm) return { ok: true, preview };
    const rolled = rollTradeUp(parts);
    for (const uid of uids) {
      const idx = state.inventory.findIndex((p) => p && p.uid === uid);
      if (idx >= 0) state.inventory.splice(idx, 1);
    }
    if (rolled.kind === 'chassis') {
      if (!hasGarageSpace(state, CHASSIS_GARAGE_SPACE)) {
        return { ok: false, status: 400, error: 'Not enough garage space for a chassis.' };
      }
      const chassis = CHASSIS_CATALOG[rolled.chassisId] || CHASSIS_LIST[0];
      state.builds.push({
        id: makeUid('build'),
        name: chassis.name.slice(0, 18),
        chassisId: chassis.id,
        chassisQuality: 'HIGH',
        colorIdx: chassis.colorIdx,
        drivetrainMigrated: true,
        drivetrainSlotMigrated: true,
        parts: {},
      });
    } else if (rolled.partId) {
      state.inventory.push(createPartInstance(rolled.partId, rolled.quality, false));
    }
    const player = await savePlayerStateRaw(db, userId, state);
    return { ok: true, preview, reward: rolled, player };
  });
}
