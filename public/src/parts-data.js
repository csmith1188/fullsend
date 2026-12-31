// Complete Chassis, Required Parts, Optional Parts, Quality System,
// and Build Stat Calculator for Full Send.

import { loadPartsRegistry } from './parts-registry.js';
import { STAT_SOFT_CEILING, STAT_SOFT_FLOOR, STAT_SOFT_KNEE } from './sim/constants.js';
import { combineMech, formatMechTokens } from './sim/mech-profile.js';
import {
  compilePartHooksFromBuild,
  runSimHook,
  runCosmeticHook,
  hasRacerCapability,
  getRacerCapability,
} from './part-hooks.js';

export {
  compilePartHooksFromBuild,
  runSimHook,
  runCosmeticHook,
  hasRacerCapability,
  getRacerCapability,
};

export const QUALITIES = {
  LOW: {
    id: 'LOW',
    label: 'LOW',
    color: '#ff8a65',
    posMult: 0.40,   // Weakens positive (+) effects
    negMult: 1.35,   // Worsens negative (-) effects
    costMult: 0.60,
    breakChance: 0.50,
    repairInPlaceBreakChance: 0.20,
  },
  STANDARD: {
    id: 'STANDARD',
    label: 'STD',
    color: '#9ecbff',
    posMult: 0.80,   // Catalog effects are quoted at 1.0; HIGH goes above them
    negMult: 1.0,
    costMult: 1.0,
    breakChance: 0.35,
    repairInPlaceBreakChance: 0.15,
  },
  HIGH: {
    id: 'HIGH',
    label: 'HIGH',
    color: '#ffe047',
    posMult: 1.35,   // Amplifies positive (+) effects
    negMult: 0.65,   // Softens negative (-) effects
    costMult: 1.70,
    breakChance: 0.20,
    repairInPlaceBreakChance: 0.10,
  },
};

export const QUALITY_LIST = [QUALITIES.LOW, QUALITIES.STANDARD, QUALITIES.HIGH];

/** Break chance rolled after a completed Repair In-Place, by the part's quality. */
export function getRepairInPlaceBreakChance(qualityId = 'STANDARD') {
  const q = QUALITIES[String(qualityId || 'STANDARD').toUpperCase()] || QUALITIES.STANDARD;
  return q.repairInPlaceBreakChance;
}

export const QUALITY_RANK = {
  LOW: 0,
  STANDARD: 1,
  HIGH: 2,
};

/** Trailer frames get lighter as quality rises (better steel / aluminum decks). */
export const TRAILER_WEIGHT_MULT = {
  LOW: 1.2,
  STANDARD: 1.0,
  HIGH: 0.75,
};

/**
 * Installed weight (lbs) of one part at a given quality. Only trailers scale with
 * quality today; every other part uses its catalog weight.
 */
export function getPartWeight(def, qualityId = 'STANDARD') {
  const base = Math.max(0, Number(def && def.weight) || 0);
  if (!def || !def.capabilities || !def.capabilities.trailer) return base;
  const mult = TRAILER_WEIGHT_MULT[normalizeQualityId(qualityId)] ?? 1;
  return Math.round(base * mult);
}

export function normalizeQualityId(qualityId) {
  if (!qualityId) return 'STANDARD';
  const key = String(qualityId).toUpperCase();
  if (key === 'STD') return 'STANDARD';
  return QUALITIES[key] ? key : 'STANDARD';
}

/**
 * Check whether a player's vehicle build is eligible for an online cup class.
 * Online rule: chassis and every installed part must have quality <= classId.
 * Offline tournaments do NOT enforce this restriction (bots only).
 */
export function checkBuildClassEligibility(build, classId = 'STANDARD') {
  const maxAllowedId = normalizeQualityId(classId);
  const maxAllowedRank = QUALITY_RANK[maxAllowedId] ?? 1;
  if (!build) {
    return { eligible: false, maxAllowedId, maxFoundQuality: 'STANDARD', violatingCount: 0 };
  }

  let maxFoundRank = 0;
  let maxFoundQuality = 'LOW';
  let violatingCount = 0;

  const inspectQuality = (q) => {
    const norm = normalizeQualityId(q);
    const rank = QUALITY_RANK[norm] ?? 1;
    if (rank > maxFoundRank) {
      maxFoundRank = rank;
      maxFoundQuality = norm;
    }
    if (rank > maxAllowedRank) {
      violatingCount += 1;
    }
  };

  inspectQuality(build.chassisQuality || 'STANDARD');
  const installed = getAllInstalledParts(build);
  for (const inst of installed) {
    if (!inst) continue;
    inspectQuality(inst.quality || 'STANDARD');
  }

  return {
    eligible: violatingCount === 0,
    maxAllowedId,
    maxFoundQuality,
    violatingCount,
  };
}

// ---------------------------------------------------------------------------
// Chassis Catalog (maps directly to 16-angle sprite sheets)
// ---------------------------------------------------------------------------
export const CHASSIS_CATALOG = {
  cars: {
    id: 'cars',
    name: 'CARS',
    examples: 'Impreza / Miata / Civic',
    body: 'car',
    colorIdx: 3, // Fixed Toxic Green
    baseCost: 1600,
    baseWeight: 1650,
    maxWeight: 3600,
    cargoSpace: 1,
    // Low, slippery and quick to turn; sits low (see CHASSIS_PHYSICAL)
    effects: {},
  },
  compact_2dr: {
    id: 'compact_2dr',
    name: '2-DOOR COMPACT',
    examples: 'Wrangler / FJ',
    body: 'suv',
    colorIdx: 2, // Fixed Sunburst Yellow
    baseCost: 1800,
    baseWeight: 2200,
    maxWeight: 4550,
    cargoSpace: 2,
    // Short wheelbase: turns in quickly; sits a little low
    effects: {},
  },
  suv_4dr: {
    id: 'suv_4dr',
    name: '4-DOOR SUV',
    examples: 'Cherokee / 4Runner / Explorer',
    body: 'cherokee',
    colorIdx: 1, // Fixed Crimson Red
    baseCost: 2000,
    baseWeight: 2800,
    maxWeight: 5900,
    cargoSpace: 3,
    // Neutral
    effects: {},
  },
  truck: {
    id: 'truck',
    name: 'FULL-SIZE TRUCK',
    examples: 'Tacoma / Ram 1500 / F-150',
    body: 'truck',
    colorIdx: 0, // Fixed Cobalt Blue
    baseCost: 2200,
    baseWeight: 3500,
    maxWeight: 7900,
    cargoSpace: 4,
    // Body-on-frame (impact armor); tall, bluff, slow to turn, short axle ratio
    effects: { impactArmor: 1 },
  },
};

/**
 * Chassis identity as physical properties (physics v5, Phase 6), not stat bonuses. Relative to the
 * neutral 4-door SUV:
 *   cda         drag area (rated speed is where power meets rolling + aero drag)
 *   yawInertia  resistance to turning; steering response and slip recovery scale by 1 / yawInertia
 *   clearance   ride height added to the suspension's Lift (linear norm, before the soft cap)
 *   axleRatio   final drive: multiplies wheel torque (launch, hills) without changing rated speed
 * Calibrated so a mid-range STANDARD build matches the legacy chassis bonuses (cars +2 handling
 * +2 power -2 lift; compact +1 handling -1 lift; truck -1 handling -1 power +1 lift +1 torque):
 * a car is slippery (same top speed from less power) and short-geared (same launch); a truck is
 * bluff and tall-geared, so it launches and tops out as before on the same parts.
 * Advantages (cda < 1, yawInertia < 1, clearance > 0, axleRatio > 1) scale with chassis quality
 * like any benefit; disadvantages are intrinsic and do not.
 */
export const CHASSIS_PHYSICAL = Object.freeze({
  cars: Object.freeze({ cda: 0.83, yawInertia: 0.964, clearance: -0.096, axleRatio: 1.161 }),
  compact_2dr: Object.freeze({ cda: 1.0, yawInertia: 0.982, clearance: -0.048, axleRatio: 1.0 }),
  suv_4dr: Object.freeze({ cda: 1.0, yawInertia: 1.0, clearance: 0, axleRatio: 1.0 }),
  truck: Object.freeze({ cda: 1.13, yawInertia: 1.018, clearance: 0.048, axleRatio: 0.95 }),
});

/** Physical properties of a chassis at a quality: advantages scale by the quality's posMult. */
export function chassisPhysical(chassisId, qualityId = 'STANDARD') {
  const base = CHASSIS_PHYSICAL[chassisId] || CHASSIS_PHYSICAL.suv_4dr;
  const q = QUALITIES[normalizeQualityId(qualityId)] || QUALITIES.STANDARD;
  const lowerIsBetter = (v) => (v < 1 ? 1 - (1 - v) * q.posMult : v);
  const higherIsBetter = (v, neutral) => (v > neutral ? neutral + (v - neutral) * q.posMult : v);
  return {
    cda: lowerIsBetter(base.cda),
    yawInertia: lowerIsBetter(base.yawInertia),
    clearance: higherIsBetter(base.clearance, 0),
    axleRatio: higherIsBetter(base.axleRatio, 1),
  };
}

export function getChassisColorIdx(chassisId) {
  return (CHASSIS_CATALOG[chassisId] || CHASSIS_CATALOG.suv_4dr).colorIdx;
}

export function getBuildColorIdx(build) {
  if (build && Number.isInteger(build.colorIdx)) return build.colorIdx;
  return getChassisColorIdx(build && build.chassisId);
}

export const CHASSIS_LIST = Object.values(CHASSIS_CATALOG);

export const LIVERY_COLORS = [
  { name: 'COBALT', rgb: [45, 165, 255], hex: '#2da5ff' },
  { name: 'CRIMSON', rgb: [245, 62, 54], hex: '#f53e36' },
  { name: 'SUNBURST', rgb: [255, 198, 36], hex: '#ffc624' },
  { name: 'TOXIC', rgb: [62, 224, 96], hex: '#3ee060' },
  { name: 'AMETHYST', rgb: [186, 86, 255], hex: '#ba56ff' },
  { name: 'TANGERINE', rgb: [255, 128, 36], hex: '#ff8024' },
  { name: 'BAJA TEAL', rgb: [48, 214, 206], hex: '#30d6ce' },
  { name: 'RALLY MAGENTA', rgb: [245, 76, 172], hex: '#f54cac' },
  { name: 'ARCTIC SILVER', rgb: [212, 226, 244], hex: '#d4e2f4' },
];

export const MAX_LIVERY_COLORS = LIVERY_COLORS.length;

export const GARAGE_BAY_CAPACITY = 12;
export const CHASSIS_GARAGE_SPACE = 8;
export const PART_GARAGE_SPACE = 1;
export const STARTING_GARAGE_BAYS = 1;
export const MAX_GARAGE_BAYS = 5;
export const GARAGE_BAY_PRICE = 4000;
export const GARAGE_BAY_PRICE_STEP = 4000;

/** Loose garage parts: listed FaceSpace parts still count; cargo parts do not. */
export function partUsesGarageSpace(part) {
  return Boolean(part && !part.stowedIn);
}

export function garageLoosePartCount(inventory) {
  if (!Array.isArray(inventory)) return 0;
  let n = 0;
  for (let i = 0; i < inventory.length; i++) {
    if (partUsesGarageSpace(inventory[i])) n += 1;
  }
  return n;
}

export function garageUsedSpace(builds, inventory) {
  const chassisCount = Array.isArray(builds) ? builds.length : 0;
  return chassisCount * CHASSIS_GARAGE_SPACE + garageLoosePartCount(inventory) * PART_GARAGE_SPACE;
}

export function garageCapacityForBays(garageBays) {
  const bays = Math.min(MAX_GARAGE_BAYS, Math.max(1, Math.round(Number(garageBays) || STARTING_GARAGE_BAYS)));
  return bays * GARAGE_BAY_CAPACITY;
}

export function getGarageBayUpgradePrice(currentBays = STARTING_GARAGE_BAYS) {
  const bays = Math.max(STARTING_GARAGE_BAYS, Math.round(Number(currentBays) || STARTING_GARAGE_BAYS));
  const upgradesBought = bays - STARTING_GARAGE_BAYS;
  return GARAGE_BAY_PRICE + upgradesBought * GARAGE_BAY_PRICE_STEP;
}

export function getRainforestToolPrice(tool, currentBays = STARTING_GARAGE_BAYS) {
  if (!tool) return 0;
  if (tool.id === 'garage_bay') {
    return getGarageBayUpgradePrice(currentBays);
  }
  return tool.price;
}

export const RAINFOREST_TOOLS = [
  {
    id: 'garage_bay',
    name: 'GARAGE BAY',
    price: GARAGE_BAY_PRICE,
    description: 'Adds +1 Garage Bay (+12 part spaces; each chassis uses 8).',
  },
];

export const RAINFOREST_CATEGORIES = [
  { id: 'ALL', label: 'ALL', kind: 'all' },
  { id: 'suspension', label: 'SUSPENSION', kind: 'slot', slots: ['suspension'] },
  { id: 'axles', label: 'AXLES', kind: 'slot', slots: ['axles'] },
  { id: 'brakes', label: 'BRAKES', kind: 'slot', slots: ['frontBrakes', 'rearBrakes'] },
  { id: 'steering', label: 'STEERING', kind: 'slot', slots: ['steering'] },
  { id: 'engine', label: 'ENGINE', kind: 'slot', slots: ['engine'] },
  { id: 'tires', label: 'TIRES', kind: 'slot', slots: ['tires'] },
  { id: 'transmission', label: 'TRANS', kind: 'slot', slots: ['transmission'] },
  { id: 'drivetrain', label: 'DRIVE', kind: 'slot', slots: ['drivetrain'] },
  { id: 'options', label: 'OPTIONS', kind: 'slot', slots: ['options'] },
  { id: 'tools', label: 'TOOLS', kind: 'tools' },
];

export function getRainforestCatalogItems(categoryId) {
  const items = [];
  const cat = RAINFOREST_CATEGORIES.find((c) => c.id === categoryId) || RAINFOREST_CATEGORIES[0];

  if (cat.kind === 'all') {
    for (const p of PARTS_LIST) {
      items.push({ kind: 'part', data: p });
    }
    for (const t of RAINFOREST_TOOLS) {
      items.push({ kind: 'tool', data: t });
    }
  } else if (cat.kind === 'slot') {
    const slotSet = new Set(cat.slots || (cat.slot ? [cat.slot] : []));
    for (const p of PARTS_LIST) {
      if (p.capabilities && p.capabilities.crate) continue;
      if (slotSet.has(p.slot)) {
        items.push({ kind: 'part', data: p });
      }
    }
  } else if (cat.kind === 'tools') {
    for (const t of RAINFOREST_TOOLS) {
      items.push({ kind: 'tool', data: t });
    }
    for (const p of PARTS_LIST) {
      if (p.slot === 'tool' || (p.capabilities && p.capabilities.crate)) {
        items.push({ kind: 'part', data: p });
      }
    }
  }

  return items;
}

export function expandShopCatalog(categoryId, profile = null) {
  const shop = profile || {
    id: 'rainforest',
    qualities: ['LOW', 'STANDARD'],
    sellsCrates: true,
    sellsBays: true,
    sellsTools: true,
  };
  const qualities = Array.isArray(shop.qualities) && shop.qualities.length > 0
    ? shop.qualities
    : ['LOW', 'STANDARD'];
  const base = getRainforestCatalogItems(categoryId);
  const out = [];
  for (const item of base) {
    if (item.kind === 'tool') {
      if (!shop.sellsBays) continue;
      out.push(item);
      continue;
    }
    const def = item.data;
    const isCrate = Boolean(def && def.capabilities && def.capabilities.crate);
    const isTool = Boolean(def && def.slot === 'tool');
    if (isCrate) {
      if (!shop.sellsCrates) continue;
      out.push({ ...item, qualityId: 'STANDARD' });
      continue;
    }
    if (isTool) {
      if (!shop.sellsTools) continue;
      for (const qualityId of qualities) {
        out.push({ ...item, qualityId });
      }
      continue;
    }
    for (const qualityId of qualities) {
      out.push({ ...item, qualityId });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Required & Optional Slot Definitions
// ---------------------------------------------------------------------------
// `halfBreak`: one part covers both ends of the car and only one end breaks, so a broken one keeps
// half of its benefits (the racer picks the end: suspensionBrokenEnd / axleBrokenEnd).
export const REQUIRED_SLOTS = [
  { key: 'suspension', label: 'SUSPENSION', halfBreak: true },
  { key: 'axles', label: 'AXLES', halfBreak: true },
  { key: 'frontBrakes', label: 'FRONT BRAKES' },
  { key: 'rearBrakes', label: 'REAR BRAKES' },
  { key: 'steering', label: 'STEERING' },
  { key: 'engine', label: 'ENGINE' },
  { key: 'tires', label: 'TIRES' },
  { key: 'transmission', label: 'TRANSMISSION' },
  { key: 'drivetrain', label: 'DRIVETRAIN' },
];

export const OPTIONAL_SLOTS = [
  { key: 'options', label: 'OPTIONS', multi: true },
];

export const LEGACY_OPTIONAL_SLOT_KEYS = [
  'swayBars',
  'longArms',
  'lockers',
  'sye',
  'stingerBumper',
  'rockSliders',
  'panelArmor',
];

export const ALL_SLOTS = [...REQUIRED_SLOTS, ...OPTIONAL_SLOTS];

/** True for the Options slot, which holds a list of parts (up to optionSlotCount). */
export function isMultiSlot(slotKey) {
  return ALL_SLOTS.some((s) => s.key === slotKey && Boolean(s.multi));
}

/**
 * How many Options a chassis can hold, by chassis type and chassis quality. Everything in the
 * Options slot counts, trailers and broken parts included.
 */
export const CHASSIS_OPTION_SLOTS = Object.freeze({
  cars: Object.freeze({ LOW: 2, STANDARD: 3, HIGH: 4 }),
  compact_2dr: Object.freeze({ LOW: 3, STANDARD: 4, HIGH: 5 }),
  suv_4dr: Object.freeze({ LOW: 3, STANDARD: 4, HIGH: 5 }),
  truck: Object.freeze({ LOW: 4, STANDARD: 6, HIGH: 8 }),
});

export function optionSlotCount(chassisId, qualityId = 'STANDARD') {
  const row = CHASSIS_OPTION_SLOTS[chassisId] || CHASSIS_OPTION_SLOTS.suv_4dr;
  return row[normalizeQualityId(qualityId)];
}

export function buildOptionSlotCount(build) {
  return optionSlotCount(build && build.chassisId, build && build.chassisQuality);
}

export function getInstalledPartsForSlot(build, slotKey) {
  if (!build || !build.parts) return [];
  const raw = build.parts[slotKey];
  if (!raw) return [];
  if (Array.isArray(raw)) return raw.filter(Boolean);
  return [raw];
}

export function getAllInstalledParts(build) {
  if (!build || !build.parts) return [];
  const list = [];
  for (const val of Object.values(build.parts)) {
    if (!val) continue;
    if (Array.isArray(val)) {
      for (const item of val) {
        if (item) list.push(item);
      }
    } else {
      list.push(val);
    }
  }
  return list;
}

/** True if the build already has this catalog partId installed (quality ignored). */
export function buildHasPartId(build, partId) {
  if (!partId) return false;
  return getAllInstalledParts(build).some((inst) => inst && inst.partId === partId);
}

// ---------------------------------------------------------------------------
// Parts Catalog (auto-discovered from public/src/parts/<category>/*.js)
// complexity: 0 (--, 1 Q), 1 (std, 2 Qs), 2 (+, 3 Qs), 3 (++, 4 Qs)
// baseCost: base retail benchmark before Rainforest markup & quality multiplier
// ---------------------------------------------------------------------------
const initialRegistry = await loadPartsRegistry();

export const PARTS_CATALOG = { ...initialRegistry.catalog };

export const PARTS_LIST = [...initialRegistry.list];

export const PARTS_BY_CATEGORY = { ...initialRegistry.byCategory };

/**
 * Hot-reload all part modules from disk / manifest (used by Garage Studio).
 * Mutates PARTS_CATALOG, PARTS_LIST, and PARTS_BY_CATEGORY in place so all
 * module consumers immediately see updated definitions.
 */
export async function reloadPartsCatalog(cacheBust = String(Date.now())) {
  const next = await loadPartsRegistry({ cacheBust });
  for (const k of Object.keys(PARTS_CATALOG)) delete PARTS_CATALOG[k];
  Object.assign(PARTS_CATALOG, next.catalog);
  PARTS_LIST.length = 0;
  PARTS_LIST.push(...next.list);
  for (const k of Object.keys(PARTS_BY_CATEGORY)) delete PARTS_BY_CATEGORY[k];
  Object.assign(PARTS_BY_CATEGORY, next.byCategory);
  return next;
}

export function getPartById(partId) {
  return PARTS_CATALOG[partId] || null;
}

export function getPartIcon(partId) {
  const def = PARTS_CATALOG[partId];
  return def ? def.icon : '';
}

export function getPartsForSlot(slotKey) {
  return PARTS_LIST.filter((p) => p.slot === slotKey);
}

/**
 * Validate optional part `requirements` against a target build.
 * Returns { ok: boolean, reason?: string }.
 */
export function checkPartRequirements(partDef, build, qualityId = 'STANDARD') {
  if (!partDef || !partDef.requirements || !build) return { ok: true };
  const req = partDef.requirements;
  if (Array.isArray(req.chassisIds) && req.chassisIds.length > 0) {
    if (!req.chassisIds.includes(build.chassisId)) {
      return { ok: false, reason: `Requires chassis: ${req.chassisIds.join(', ')}` };
    }
  }
  if (req.minQuality) {
    const minRank = QUALITY_RANK[normalizeQualityId(req.minQuality)] ?? 0;
    const curRank = QUALITY_RANK[normalizeQualityId(qualityId)] ?? 1;
    if (curRank < minRank) {
      return { ok: false, reason: `Requires ${normalizeQualityId(req.minQuality)} quality or higher` };
    }
  }
  if (Array.isArray(req.incompatiblePartIds) && req.incompatiblePartIds.length > 0) {
    const installed = getAllInstalledParts(build);
    for (const inst of installed) {
      if (inst && req.incompatiblePartIds.includes(inst.partId)) {
        return { ok: false, reason: `Incompatible with ${inst.partId}` };
      }
    }
  }
  return { ok: true };
}

/**
 * The build rules for adding one more part to a vehicle: free slot, option slots left on this
 * chassis, no second copy of a part, one trailer, and the part's own requirements. Used by the
 * garage (client and server) and by the FaceSpace build generator.
 * Returns { ok: boolean, code?: string, reason?: string }.
 */
export function checkPartInstall(partDef, build, qualityId = 'STANDARD') {
  if (!partDef || !build) return { ok: false, code: 'UNKNOWN', reason: 'Unknown part or vehicle.' };
  if (isToolPart(partDef)) {
    return { ok: false, code: 'TOOL', reason: 'Mechanic tools cannot be installed on a vehicle.' };
  }
  const caps = partDef.capabilities || {};
  if (caps.crate) {
    return { ok: false, code: 'CRATE', reason: 'Crates are loaded from the Dock, not installed.' };
  }
  const installed = getInstalledPartsForSlot(build, partDef.slot);
  if (!isMultiSlot(partDef.slot) && installed.length > 0) {
    return { ok: false, code: 'OCCUPIED', reason: 'Remove the installed part in this slot before installing a new one.' };
  }
  if (buildHasPartId(build, partDef.id)) {
    return { ok: false, code: 'DUPLICATE', reason: `This vehicle already has ${partDef.name} installed (any quality).` };
  }
  if (isMultiSlot(partDef.slot)) {
    const slots = buildOptionSlotCount(build);
    if (installed.length >= slots) {
      return {
        ok: false,
        code: 'OPTIONS_FULL',
        reason: `Option slots full (${installed.length}/${slots}). Remove an option or use a higher quality chassis.`,
      };
    }
  }
  if (caps.trailer && installed.some((p) => PARTS_CATALOG[p.partId]?.capabilities?.trailer)) {
    return { ok: false, code: 'TRAILER', reason: 'Only one trailer can be installed.' };
  }
  const req = checkPartRequirements(partDef, build, qualityId);
  return req.ok ? req : { ...req, code: 'REQUIREMENTS' };
}

/**
 * True when a part names `stat` in its `intrinsic` list: a physical effect, good or bad, that is the
 * same at every quality and stays when the part breaks (tire size). `intrinsic: true` names none.
 */
export function isPhysicalEffect(intrinsic, stat) {
  return Array.isArray(intrinsic) && intrinsic.includes(stat);
}

/** True when a part declares the drawback on `stat` intrinsic (`intrinsic: true` or a list of stats). */
export function isIntrinsicDrawback(intrinsic, stat) {
  return intrinsic === true || (Array.isArray(intrinsic) && intrinsic.includes(stat));
}

/**
 * Apply quality scaling to raw effect deltas:
 *   Low quality  -> weakens (+) effects and worsens (-) effects
 *   High quality -> amplifies (+) effects and softens (-) effects
 * Intrinsic drawbacks (the physical cost of what the part does: a gear ratio, ride height, axle
 * geometry, mass) are the same at every quality, and so is any effect named in the `intrinsic`
 * list (isPhysicalEffect). `intrinsic` is the part's declaration.
 */
export function getAdjustedEffects(rawEffects, qualityId = 'STANDARD', intrinsic = null) {
  const q = QUALITIES[qualityId] || QUALITIES.STANDARD;
  const out = {};
  for (const [stat, val] of Object.entries(rawEffects || {})) {
    if (!val) continue;
    const fixed = val > 0 ? isPhysicalEffect(intrinsic, stat) : isIntrinsicDrawback(intrinsic, stat);
    const scaled = fixed ? val : val * (val > 0 ? q.posMult : q.negMult);
    out[stat] = Number(scaled.toFixed(2));
  }
  return out;
}

/**
 * Format quality-adjusted effects into concise readable strings so players can
 * clearly see how Low/Standard/High quality changes positive & negative stats.
 */
export function formatEffectsSummary(rawEffects, qualityId = 'STANDARD', weight = null, partId = null) {
  const adj = getAdjustedEffects(rawEffects, qualityId, partId && PARTS_CATALOG[partId] ? PARTS_CATALOG[partId].intrinsic : null);
  const labels = {
    handling: 'HND',
    lift: 'LIFT',
    power: 'PWR',
    torque: 'TRQ',
    wearArmor: 'WEAR ARM',
    impactArmor: 'IMP ARM',
  };
  const tokens = [];
  const def = partId ? PARTS_CATALOG[partId] : null;
  if (def && Array.isArray(def.featureLabels) && def.featureLabels.length > 0) {
    for (const lbl of def.featureLabels) {
      tokens.push(lbl);
    }
  }
  for (const [k, v] of Object.entries(adj)) {
    const sign = v > 0 ? '+' : '';
    tokens.push(`${sign}${v.toFixed(1)} ${labels[k] || k.toUpperCase()}`);
  }
  // What the part does mechanically (gearing, grip per surface, travel...), at this quality.
  if (def && def.mech) {
    const posMult = (QUALITIES[normalizeQualityId(qualityId)] || QUALITIES.STANDARD).posMult ?? 1;
    tokens.push(...formatMechTokens(def.mech, posMult, 3));
  }
  // Callers pass the catalog weight; show the quality-adjusted value (trailers).
  const shownWeight = def && Number.isFinite(weight) ? getPartWeight(def, qualityId) : weight;
  if (Number.isFinite(shownWeight) && shownWeight > 0) {
    tokens.push(`${shownWeight} LBS`);
  }
  return tokens.length > 0 ? tokens.join(' • ') : 'NEUTRAL';
}

export function getRequiredQuestions(complexity, isRepair = false, inPlace = false, complexityMultiplier = 1) {
  const base = Math.max(1, Math.min(4, (complexity ?? 1) + 1));
  const unscaled = inPlace ? base * 2 : (isRepair ? base + 1 : base);
  const mult = Number.isFinite(Number(complexityMultiplier)) && Number(complexityMultiplier) > 0
    ? Number(complexityMultiplier)
    : 1;
  return Math.max(1, Math.ceil(unscaled * mult));
}

/**
 * Heavy Metal shop repair: the skill-check questions the player would have answered
 * (repair, or repair in place when installed) times the job reward per correct answer.
 * No mechanic-tool discount: the shop does the work, not the player's tools.
 */
export function getShopRepairQuote(def, { inPlace = false, jobReward = 0, complexityMultiplier = 1 } = {}) {
  const questions = getRequiredQuestions(def ? def.complexity : 1, true, Boolean(inPlace), complexityMultiplier);
  const reward = Math.max(0, Math.floor(Number(jobReward) || 0));
  return { questions, reward, price: questions * reward };
}

/** Break chance when a mechanic tool is used on a matching garage action. */
export const TOOL_BREAK_CHANCE = Object.freeze({
  LOW: 0.10,
  STANDARD: 0.05,
  HIGH: 0.01,
});

export function isToolPart(defOrPartId) {
  const def = typeof defOrPartId === 'string' ? PARTS_CATALOG[defOrPartId] : defOrPartId;
  return Boolean(def && def.slot === 'tool');
}

/**
 * Map a garage action string to the matching toolAction on tool parts.
 * Breakdown is intentionally unsupported (no tool discount).
 */
export function getToolActionForGarageAction(action) {
  switch (action) {
    case 'remove':
      return 'remove';
    case 'install':
      return 'install';
    case 'repair_inventory':
    case 'repair_installed':
      return 'repair';
    default:
      return null;
  }
}

export function getToolEffectLabel(def) {
  if (!isToolPart(def)) return '';
  const action = def.meta && def.meta.toolAction;
  if (action === 'remove') return 'REMOVE ACTIONS -1Q';
  if (action === 'repair') return 'REPAIR ACTIONS -1Q';
  if (action === 'install') return 'INSTALL ACTIONS -1Q';
  return 'TOOL';
}

export function getToolBreakChance(qualityId = 'STANDARD') {
  const qId = normalizeQualityId(qualityId);
  return TOOL_BREAK_CHANCE[qId] ?? TOOL_BREAK_CHANCE.STANDARD;
}

/**
 * Pick the highest-quality unlisted owned tool that matches a garage action.
 * Discount never stacks; only one tool is selected.
 */
export function findOwnedMechanicTool(inventory, garageAction, catalog = PARTS_CATALOG) {
  const toolAction = getToolActionForGarageAction(garageAction);
  if (!toolAction || !Array.isArray(inventory)) return null;

  let best = null;
  let bestRank = -1;
  for (const inst of inventory) {
    if (!inst || inst.listedForSale || inst.stowedIn) continue;
    const def = catalog[inst.partId];
    if (!def || def.slot !== 'tool') continue;
    if ((def.meta && def.meta.toolAction) !== toolAction) continue;
    const qId = normalizeQualityId(inst.quality);
    const rank = QUALITY_RANK[qId] ?? 1;
    if (rank > bestRank) {
      bestRank = rank;
      best = {
        uid: inst.uid,
        partId: inst.partId,
        quality: qId,
        name: def.name,
        breakChance: getToolBreakChance(qId),
      };
    }
  }
  return best;
}

export function applyMechanicToolDiscount(requiredStreak, hasTool) {
  const streak = Math.max(1, Math.round(Number(requiredStreak) || 1));
  if (!hasTool) return streak;
  return Math.max(1, streak - 1);
}

/**
 * Client/UI preview of garage skill-check length with tool discount + class multiplier.
 * Mirrors server: discount base streak first, then ceil(base * complexityMultiplier).
 */
export function previewGarageActionQuestions(complexity, action, inventory, complexityMultiplier = 1) {
  const isRepair = action === 'repair_inventory' || action === 'repair_installed';
  const inPlace = action === 'repair_installed';
  const base = getRequiredQuestions(complexity, isRepair, inPlace, 1);
  const hasTool = Boolean(findOwnedMechanicTool(inventory, action));
  const discounted = applyMechanicToolDiscount(base, hasTool);
  const mult = Number.isFinite(Number(complexityMultiplier)) && Number(complexityMultiplier) > 0
    ? Number(complexityMultiplier)
    : 1;
  return Math.max(1, Math.ceil(discounted * mult));
}

/** List all tool instances in inventory (including FaceSpace-listed). */
export function listOwnedMechanicTools(inventory, catalog = PARTS_CATALOG) {
  if (!Array.isArray(inventory)) return [];
  const out = [];
  for (const inst of inventory) {
    if (!inst || inst.stowedIn) continue;
    const def = catalog[inst.partId];
    if (!def || def.slot !== 'tool') continue;
    out.push({
      uid: inst.uid,
      partId: inst.partId,
      quality: normalizeQualityId(inst.quality),
      name: def.name,
      listedForSale: Boolean(inst.listedForSale),
      effectLabel: getToolEffectLabel(def),
    });
  }
  out.sort((a, b) => {
    const byName = String(a.name).localeCompare(String(b.name));
    if (byName !== 0) return byName;
    return (QUALITY_RANK[b.quality] ?? 0) - (QUALITY_RANK[a.quality] ?? 0);
  });
  return out;
}

export function getRainforestPrice(baseCost, qualityId = 'STANDARD') {
  const q = QUALITIES[qualityId] || QUALITIES.STANDARD;
  // Rainforest.com sells individual items at a much steeper retail price!
  return Math.round(baseCost * q.costMult * 1.85 / 10) * 10;
}

export function getFaceSpaceSellPrice(partId, qualityId = 'STANDARD', broken = false) {
  const def = PARTS_CATALOG[partId];
  if (!def) return 50;
  const q = QUALITIES[qualityId] || QUALITIES.STANDARD;
  const base = def.baseCost * q.costMult * (broken ? 0.30 : 0.65);
  return Math.max(25, Math.round(base / 5) * 5);
}

export function getFaceSpaceChassisSellPrice(chassisId, qualityId = 'STANDARD') {
  const def = CHASSIS_CATALOG[chassisId];
  if (!def) return 200;
  const q = QUALITIES[qualityId] || QUALITIES.STANDARD;
  const base = def.baseCost * q.costMult * 0.42;
  return Math.max(150, Math.round(base / 25) * 25);
}

export function isBuildBare(build) {
  return getAllInstalledParts(build).length === 0;
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

export function normToStars(norm) {
  return clamp(Math.round((1 + clamp(norm, 0, 1) * 4) * 2) / 2, 1, 5);
}

const STAR_STAT_KEYS = ['handling', 'lift', 'power', 'torque'];

/**
 * Single source of truth mapping raw build stat totals to normalized 0..1 physics
 * factors and 1.0★–5.0★ display ratings (so 1.0★ = physics floor and 5.0★ = physics cap).
 * `base` is the norm at zero raw points, `slope` the gain per point, `kneeHi` the norm where the
 * upper diminishing returns begin. Calibrated on the exact legal maxima measured by
 * tools/stat-progression-audit.mjs: no all-LOW or all-STANDARD build reaches a knee (raw Handling
 * 21.4, Lift 15.9 less chassis clearance, Power 14.7, Torque 12.4) or 5 stars; HIGH specialists do.
 * The bases are as low as LOW rigs can take: lower ones stall LOW trucks on mandatory climbs.
 * Re-run the audit and tools/test-soft-caps.mjs after changing a part's effects or QUALITIES.
 */
export const STAT_NORM_CONFIG = {
  handling: { base: 0.300, slope: 0.0287, minNorm: 0.05, maxNorm: 1.0, kneeHi: 0.915 },
  lift:     { base: 0.255, slope: 0.0417, minNorm: 0.00, maxNorm: 1.0, kneeHi: 0.920 },
  power:    { base: 0.340, slope: 0.0395, minNorm: 0.05, maxNorm: 1.0, kneeHi: 0.920 },
  torque:   { base: 0.360, slope: 0.0445, minNorm: 0.05, maxNorm: 1.0, kneeHi: 0.910 },
};

/**
 * Integrity protection per raw Wear Armor point, and the most any build can have. LOW wear rigs top
 * out near 21%, STANDARD near 42%; only a HIGH wear-focused truck reaches the cap.
 */
export const WEAR_ARMOR_PER_POINT = 0.04;
export const WEAR_ARMOR_MAX = 0.70;

/**
 * Raw stat totals corresponding to the physics floor (min) and physics cap (max)
 * for each star-rated stat.
 */
export const STAT_BOUNDS = Object.fromEntries(
  STAR_STAT_KEYS.map((stat) => {
    const cfg = STAT_NORM_CONFIG[stat];
    return [
      stat,
      {
        min: Number(((cfg.minNorm - cfg.base) / cfg.slope).toFixed(2)),
        max: Number(((cfg.maxNorm - cfg.base) / cfg.slope).toFixed(2)),
      },
    ];
  })
);

const NORM_QUANTUM = 1e6; // effective norms are rounded so every platform derives identical specs

/**
 * Raw stat points -> effective norm (physics v5 soft caps). Linear between the lower knee
 * (STAT_SOFT_KNEE of the [minNorm, maxNorm] range) and the stat's own `kneeHi`; beyond each knee an
 * exponential approach to STAT_SOFT_CEILING / STAT_SOFT_FLOOR with slope 1 at the knee. Strictly
 * increasing, continuous in value and slope, and never reaches either bound. `offset` is added to
 * the linear norm first (chassis clearance for Lift).
 */
export function softStatNorm(statKey, rawVal, offset = 0) {
  const cfg = STAT_NORM_CONFIG[statKey];
  if (!cfg) return 0.5;
  const lin = cfg.base + rawVal * cfg.slope + offset;
  const span = cfg.maxNorm - cfg.minNorm;
  const kneeHi = cfg.kneeHi;
  const kneeLo = cfg.minNorm + STAT_SOFT_KNEE * span;
  let n = lin;
  if (lin > kneeHi) {
    const a = STAT_SOFT_CEILING - kneeHi;
    n = kneeHi + a * (1 - Math.exp(-(lin - kneeHi) / a));
  } else if (lin < kneeLo) {
    const a = kneeLo - STAT_SOFT_FLOOR;
    n = kneeLo - a * (1 - Math.exp(-(kneeLo - lin) / a));
  }
  return Math.round(n * NORM_QUANTUM) / NORM_QUANTUM;
}

/** Raw total, linear norm, effective norm, and the effective gain of one more / one less point. */
export function statDetail(statKey, rawVal, offset = 0) {
  const cfg = STAT_NORM_CONFIG[statKey];
  const effective = softStatNorm(statKey, rawVal, offset);
  return {
    raw: rawVal,
    linear: cfg ? cfg.base + rawVal * cfg.slope + offset : 0.5,
    effective,
    marginal: softStatNorm(statKey, rawVal + 1, offset) - effective,
    marginalDown: effective - softStatNorm(statKey, rawVal - 1, offset),
  };
}

function normalizeStat(statKey, rawVal, offset = 0) {
  return softStatNorm(statKey, rawVal, offset);
}

export function computeBrakeFactor(partId, qualityId = 'STANDARD') {
  const def = partId ? PARTS_CATALOG[partId] : null;
  if (!def || !def.hooks || !def.hooks.sim || !def.hooks.sim.onComputeBuildStats) {
    return 1.0;
  }
  const slotKey = def.slot === 'rearBrakes' ? 'rearBrakeFactor' : 'frontBrakeFactor';
  const tempBuild = { parts: { [def.slot]: { partId, quality: normalizeQualityId(qualityId), broken: false } } };
  const hooks = compilePartHooksFromBuild(tempBuild, PARTS_CATALOG, { includeCosmetic: false });
  const res = runSimHook(hooks, 'onComputeBuildStats', { build: tempBuild }, { frontBrakeFactor: 1.0, rearBrakeFactor: 1.0 });
  return res && Number.isFinite(res[slotKey]) ? res[slotKey] : 1.0;
}

/**
 * Compute full effective vehicle stats, decoupled 1-5 star ratings, weight totals,
 * and race readiness from a build's Chassis + installed Required & Optional parts.
 * options.cargoWeightLbs: cargo on board. options.axleBrokenEnd: which end of broken axles failed
 * (-1 front, 1 rear); without it the drive mode is left alone (garage readout, before the roll).
 */
export function computeBuildStats(build, options = null) {
  const chassisDef = CHASSIS_CATALOG[build.chassisId] || CHASSIS_CATALOG.suv_4dr;
  const totals = {
    handling: 0,
    lift: 0,
    power: 0,
    torque: 0,
    wearArmor: 0,
    impactArmor: 0,
  };

  // benefitShare: 1 intact, 0 broken, 0.5 when only one end of the part is broken
  const addEffects = (raw, quality, benefitShare = 1, intrinsic = null) => {
    const adj = getAdjustedEffects(raw, quality, intrinsic);
    for (const [k, v] of Object.entries(adj)) {
      if (k in totals) totals[k] += v > 0 && !isPhysicalEffect(intrinsic, k) ? v * benefitShare : v;
    }
  };

  // 1. Chassis contribution
  addEffects(chassisDef.effects, build.chassisQuality || 'STANDARD');
  let totalWeight = chassisDef.baseWeight || 2800;
  const maxWeight = chassisDef.maxWeight || 5000;
  const cargoWeightLbs = Math.max(0, Number(options && options.cargoWeightLbs) || 0);

  // 2. Installed parts contribution & missing/broken required check
  const parts = build.parts || {};
  // Mechanical profile contributions (sim/mech-profile.js), combined order-independently below.
  const mechContribs = [];
  const addMech = (def, inst, broken) => {
    if (!def.mech) return;
    const q = QUALITIES[inst.quality] || QUALITIES.STANDARD;
    mechContribs.push({ id: def.id, mech: def.mech, posMult: q.posMult, broken });
  };
  const missingRequired = [];
  const brokenSlots = {};
  let transmissionMode = 'AUTO';
  let maxGears = 4;
  let transmissionMissing = false;
  let baseDrivetrainMode = 'AWD';

  for (const slot of REQUIRED_SLOTS) {
    const inst = parts[slot.key];
    const def = inst ? PARTS_CATALOG[inst.partId] : null;
    if (!inst || !def) {
      missingRequired.push(slot.label);
      brokenSlots[slot.key] = true;
      if (slot.key === 'transmission') transmissionMissing = true;
    } else if (inst.broken) {
      // Broken parts lose their positive benefits (half of them when only one end broke), keep all
      // negative and physical (tire size) effects, and keep their weight.
      missingRequired.push(slot.label);
      brokenSlots[slot.key] = true;
      addEffects(def.effects, inst.quality, slot.halfBreak ? 0.5 : 0, def.intrinsic);
      addMech(def, inst, slot.halfBreak ? 'half' : true);
      totalWeight += getPartWeight(def, inst.quality);
      if (slot.key === 'transmission' && def.transmissionMode) {
        transmissionMode = def.transmissionMode;
        maxGears = def.maxGears ?? (transmissionMode === 'MANUAL' ? 5 : 4);
      }
      if (slot.key === 'drivetrain' && def.drivetrainMode) {
        baseDrivetrainMode = def.drivetrainMode;
      }
    } else {
      brokenSlots[slot.key] = false;
      addEffects(def.effects, inst.quality, 1, def.intrinsic);
      addMech(def, inst, false);
      totalWeight += getPartWeight(def, inst.quality);
      if (slot.key === 'transmission' && def.transmissionMode) {
        transmissionMode = def.transmissionMode;
        maxGears = def.maxGears ?? (transmissionMode === 'MANUAL' ? 5 : 4);
      }
      if (slot.key === 'drivetrain' && def.drivetrainMode) {
        baseDrivetrainMode = def.drivetrainMode;
      }
    }
  }

  for (const slot of OPTIONAL_SLOTS) {
    const installed = getInstalledPartsForSlot(build, slot.key);
    for (const inst of installed) {
      if (!inst || !PARTS_CATALOG[inst.partId]) continue;
      const def = PARTS_CATALOG[inst.partId];
      totalWeight += getPartWeight(def, inst.quality);
      if (inst.broken) {
        // Broken optional parts lose benefits & special features, keep negatives & weight.
        addEffects(def.effects, inst.quality, 0, def.intrinsic);
        addMech(def, inst, true);
      } else {
        addEffects(def.effects, inst.quality, 1, def.intrinsic);
        addMech(def, inst, false);
      }
    }
  }

  // Cargo in the vehicle bed and/or attached trailer bed counts toward curb weight.
  totalWeight += cargoWeightLbs;

  // Rig quality 0..1 (LOW 0, STANDARD 0.5, HIGH 1): chassis and installed required parts.
  // AI drivers in lower-quality rigs accept less route danger (ai.js).
  let qualitySum = QUALITY_RANK[normalizeQualityId(build.chassisQuality)];
  let qualityCount = 1;
  for (const slot of REQUIRED_SLOTS) {
    const inst = parts[slot.key];
    if (!inst || !PARTS_CATALOG[inst.partId]) continue;
    qualitySum += QUALITY_RANK[normalizeQualityId(inst.quality)];
    qualityCount += 1;
  }
  const rigQuality = qualitySum / (2 * qualityCount);

  // Compile active (intact) part hooks & declarative capabilities
  const compiledHooks = compilePartHooksFromBuild(build, PARTS_CATALOG, { includeCosmetic: true });
  const capabilities = compiledHooks.capabilities || {};
  const hasLightBar = Boolean(capabilities.ledLightBar);
  const hasCucarachaHorn = capabilities.customHorn === 'la_cucaracha';
  const hasSnorkel = Boolean(capabilities.deepWaterIntake);

  // Per-slot mechanical failure flags
  const engineBroken = Boolean(brokenSlots.engine);
  const transmissionBroken = Boolean(brokenSlots.transmission);
  const steeringBroken = Boolean(brokenSlots.steering);
  // Missing axles fail at both ends; broken ones at the end the racer rolled.
  const axlesBroken = Boolean(brokenSlots.axles);
  const axlesMissing = axlesBroken && !(parts.axles && PARTS_CATALOG[parts.axles.partId]);
  const axleBrokenEnd = Number(options && options.axleBrokenEnd) || 0;
  const frontAxleBroken = axlesBroken && (axlesMissing || axleBrokenEnd < 0);
  const rearAxleBroken = axlesBroken && (axlesMissing || axleBrokenEnd > 0);
  const drivetrainBroken = Boolean(brokenSlots.drivetrain);
  const frontBrakesBroken = Boolean(brokenSlots.frontBrakes);
  const rearBrakesBroken = Boolean(brokenSlots.rearBrakes);
  const tiresBroken = Boolean(brokenSlots.tires);
  const suspensionBroken = Boolean(brokenSlots.suspension);

  // Axle breakage changes driven-axle behavior and negates all wear armor
  let drivetrainMode = baseDrivetrainMode;
  let axleNoPower = false;
  if (frontAxleBroken && rearAxleBroken) {
    axleNoPower = true;
  } else if (frontAxleBroken) {
    if (baseDrivetrainMode === 'FWD') {
      axleNoPower = true;
    } else if (baseDrivetrainMode === 'AWD' || baseDrivetrainMode === '4WD' || baseDrivetrainMode === 'SELECT_4WD') {
      drivetrainMode = 'RWD';
    }
  } else if (rearAxleBroken) {
    if (baseDrivetrainMode === 'RWD') {
      axleNoPower = true;
    } else if (baseDrivetrainMode === 'AWD' || baseDrivetrainMode === '4WD' || baseDrivetrainMode === 'SELECT_4WD') {
      drivetrainMode = 'FWD';
    }
  }

  const transNoPower = transmissionBroken && (transmissionMissing || transmissionMode !== 'MANUAL');
  const noPowerOutput = engineBroken || drivetrainBroken || transNoPower || axleNoPower;

  const weightRatio = maxWeight > 0 ? totalWeight / maxWeight : 1;
  const isOverweight = totalWeight > maxWeight;
  const overweightRatio = isOverweight ? (totalWeight - maxWeight) / maxWeight : 0;

  // Raw point totals -> effective norms through the soft caps (0 < norm < 1.15). Chassis ride
  // height adds to Lift before the cap; the chassis' other physical properties act in the spec.
  const physical = chassisPhysical(chassisDef.id, build.chassisQuality || 'STANDARD');
  const handlingNorm = normalizeStat('handling', totals.handling);
  const liftNorm = suspensionBroken ? 0 : normalizeStat('lift', totals.lift, physical.clearance);
  const powerNorm = normalizeStat('power', totals.power);
  const torqueNorm = normalizeStat('torque', totals.torque);
  const statDetails = {
    handling: statDetail('handling', totals.handling),
    lift: suspensionBroken ? { ...statDetail('lift', totals.lift, physical.clearance), effective: 0, marginal: 0, marginalDown: 0 } : statDetail('lift', totals.lift, physical.clearance),
    power: statDetail('power', totals.power),
    torque: statDetail('torque', totals.torque),
  };

  // Scale 1.0★–5.0★ display ratings directly from the physics norms (1.0★ = floor, 5.0★ = cap)
  const stars = {
    lift: normToStars(liftNorm),
    handling: normToStars(handlingNorm),
    torque: normToStars(torqueNorm),
    power: normToStars(powerNorm),
  };

  // Three specialized armor types:
  //  - liftArmor: reduces dirt/rock lift damage (derived from Lift stat; negated if suspension broken)
  //  - impactArmor: reduces wall, unclimbable hill, and car collision damage
  //  - wearArmor: reduces overweight wear damage, drift wear damage, and manual boost integrity drain (negated if the axles are broken at either end)
  const liftArmor = suspensionBroken ? 0 : clamp(liftNorm * 0.78, 0, 0.92);
  const impactArmor = clamp((totals.impactArmor / 18) * 0.70, 0, 0.70);
  const wearArmor = axlesBroken ? 0 : clamp(totals.wearArmor * WEAR_ARMOR_PER_POINT, 0, WEAR_ARMOR_MAX);

  // Mom's loaner minivan: keep dedicated silhouette; parts come from the build.
  const isMinivan = Boolean(build && build.isMinivan);

  let result = {
    chassisDef,
    body: isMinivan ? 'minivan' : chassisDef.body,
    totals,
    handlingNorm,
    liftNorm,
    powerNorm,
    torqueNorm,
    statDetails,
    chassisPhysical: physical,
    mech: combineMech(mechContribs),
    stars,
    totalWeight,
    cargoWeight: cargoWeightLbs,
    maxWeight,
    weightRatio,
    overweightRatio,
    isOverweight,
    liftArmor,
    impactArmor,
    wearArmor,
    damageResistance: wearArmor,
    transmissionMode,
    maxGears,
    drivetrainMode,
    baseDrivetrainMode,
    frontBrakeFactor: 1.0,
    rearBrakeFactor: 1.0,
    capabilities,
    hasLightBar,
    hasCucarachaHorn,
    hasSnorkel,
    brokenSlots,
    engineBroken,
    transmissionBroken,
    transmissionMissing,
    steeringBroken,
    axlesBroken,
    frontAxleBroken,
    rearAxleBroken,
    drivetrainBroken,
    frontBrakesBroken,
    rearBrakesBroken,
    tiresBroken,
    suspensionBroken,
    noPowerOutput,
    missingRequired,
    isRaceReady: missingRequired.length === 0,
    isMinivan,
    rigQuality,
    _compiledHooks: compiledHooks,
  };

  // Run authoritative onComputeBuildStats hooks (e.g., disc/drum brake factors, custom stat modifiers)
  if (compiledHooks.sim.onComputeBuildStats) {
    result = runSimHook(compiledHooks, 'onComputeBuildStats', { build, chassisDef }, result);
  }

  // Enforce broken-brake zeroing after part hooks
  if (frontBrakesBroken) result.frontBrakeFactor = 0;
  if (rearBrakesBroken) result.rearBrakeFactor = 0;

  return result;
}

/**
 * Slots whose installed but broken part leaves the car DEAD (isVehicleDead), in repair order.
 * Missing parts are left out: there is nothing to repair. Same rules as computeBuildStats.
 */
export function immobilizingSlots(build, axleBrokenEnd = 0) {
  const parts = (build && build.parts) || {};
  const brokenDef = (key) => (parts[key] && parts[key].broken && PARTS_CATALOG[parts[key].partId]) || null;
  const out = [];
  if (brokenDef('engine')) out.push('engine');
  const trans = brokenDef('transmission');
  if (trans && trans.transmissionMode !== 'MANUAL') out.push('transmission');
  if (brokenDef('drivetrain')) out.push('drivetrain');
  if (brokenDef('axles')) {
    const driveDef = parts.drivetrain ? PARTS_CATALOG[parts.drivetrain.partId] : null;
    const drive = (driveDef && driveDef.drivetrainMode) || 'AWD';
    if ((axleBrokenEnd < 0 && drive === 'FWD') || (axleBrokenEnd > 0 && drive === 'RWD')) out.push('axles');
  }
  if (brokenDef('steering')) out.push('steering');
  return out;
}

export function formatDrivetrainLabel(mode) {
  if (mode === 'SELECT_4WD') return '2/4WD';
  return mode || 'AWD';
}

/**
 * Deep-clone a build's chassis and parts for ephemeral in-race damage mutation.
 */
export function cloneBuildForRace(build) {
  if (!build) return null;
  const clonedParts = {};
  const srcParts = build.parts || {};
  for (const [k, v] of Object.entries(srcParts)) {
    if (Array.isArray(v)) {
      clonedParts[k] = v.filter(Boolean).map((p) => ({ ...p }));
    } else if (v) {
      clonedParts[k] = { ...v };
    } else {
      clonedParts[k] = null;
    }
  }
  return {
    id: build.id,
    name: build.name,
    chassisId: build.chassisId,
    chassisQuality: build.chassisQuality || 'STANDARD',
    colorIdx: build.colorIdx,
    parts: clonedParts,
    ...(build.isMinivan ? { isMinivan: true } : {}),
  };
}

/**
 * Deterministic 32-bit xorshift PRNG helper for isomorphic part-break rolls.
 * Returns { value in [0, 1), nextState }.
 */
export function nextSeededRand(state) {
  let x = (Number(state) | 0) || 0x6d2b79f5;
  x ^= x << 13;
  x ^= x >>> 17;
  x ^= x << 5;
  const unsigned = x >>> 0;
  return { value: unsigned / 4294967296, nextState: unsigned || 1 };
}
