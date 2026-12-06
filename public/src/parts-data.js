// Complete Chassis, Required Parts, Optional Parts, Quality System,
// and Build Stat Calculator for Full Send.

export const QUALITIES = {
  LOW: {
    id: 'LOW',
    label: 'LOW',
    color: '#ff8a65',
    posMult: 0.70,   // Weakens positive (+) effects
    negMult: 1.35,   // Worsens negative (-) effects
    costMult: 0.60,
    breakChance: 0.50,
  },
  STANDARD: {
    id: 'STANDARD',
    label: 'STD',
    color: '#9ecbff',
    posMult: 1.0,
    negMult: 1.0,
    costMult: 1.0,
    breakChance: 0.35,
  },
  HIGH: {
    id: 'HIGH',
    label: 'HIGH',
    color: '#ffe047',
    posMult: 1.35,   // Amplifies positive (+) effects
    negMult: 0.65,   // Softens negative (-) effects
    costMult: 1.70,
    breakChance: 0.20,
  },
};

export const QUALITY_LIST = [QUALITIES.LOW, QUALITIES.STANDARD, QUALITIES.HIGH];

export const REPAIR_IN_PLACE_BREAK_CHANCE = 0.30;

export const QUALITY_RANK = {
  LOW: 0,
  STANDARD: 1,
  HIGH: 2,
};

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
    // ++ handling, ++ power, -- lift (lightest chassis)
    effects: { handling: 2, power: 2, lift: -2 },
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
    // + handling, - lift
    effects: { handling: 1, lift: -1 },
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
    // - handling, - power, + lift, + torque, + impact armor
    effects: { handling: -1, power: -1, lift: 1, torque: 1, impactArmor: 1 },
  },
};

export function getChassisColorIdx(chassisId) {
  return (CHASSIS_CATALOG[chassisId] || CHASSIS_CATALOG.suv_4dr).colorIdx;
}

export function getBuildColorIdx(build) {
  if (build && Number.isInteger(build.colorIdx)) return build.colorIdx;
  return getChassisColorIdx(build && build.chassisId);
}

export const CHASSIS_LIST = Object.values(CHASSIS_CATALOG);

export const MAX_LIVERY_COLORS = 9;

export const GARAGE_BAY_CAPACITY = 12;
export const CHASSIS_GARAGE_SPACE = 8;
export const PART_GARAGE_SPACE = 1;
export const STARTING_GARAGE_BAYS = 1;
export const MAX_GARAGE_BAYS = 5;
export const GARAGE_BAY_PRICE = 4000;
export const GARAGE_BAY_PRICE_STEP = 4000;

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
  { id: 'CHASSIS', label: 'CHASSIS', kind: 'chassis' },
  { id: 'suspension', label: 'SUSPENSION', kind: 'slot', slots: ['frontSuspension', 'rearSuspension'] },
  { id: 'axles', label: 'AXLES', kind: 'slot', slots: ['frontAxle', 'rearAxle'] },
  { id: 'brakes', label: 'BRAKES', kind: 'slot', slots: ['frontBrakes', 'rearBrakes'] },
  { id: 'steering', label: 'STEERING', kind: 'slot', slots: ['steering'] },
  { id: 'engine', label: 'ENGINE', kind: 'slot', slots: ['engine'] },
  { id: 'tires', label: 'TIRES', kind: 'slot', slots: ['tires'] },
  { id: 'transmission', label: 'TRANS', kind: 'slot', slots: ['transmission'] },
  { id: 'drivetrain', label: 'DRIVE', kind: 'slot', slots: ['drivetrain'] },
  { id: 'options', label: 'OPTIONS', kind: 'slot', slots: ['options'] },
  { id: 'tools', label: 'TOOLS', kind: 'tools' },
];

export function getRainforestCatalogItems(categoryId, liveryColors = []) {
  const items = [];
  const cat = RAINFOREST_CATEGORIES.find((c) => c.id === categoryId) || RAINFOREST_CATEGORIES[0];

  if (cat.kind === 'all' || cat.kind === 'chassis') {
    const colorCount = Math.max(1, liveryColors.length);
    for (const ch of CHASSIS_LIST) {
      for (let colorIdx = 0; colorIdx < colorCount; colorIdx++) {
        items.push({ kind: 'chassis', data: ch, colorIdx });
      }
    }
  }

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
      if (slotSet.has(p.slot)) {
        items.push({ kind: 'part', data: p });
      }
    }
  } else if (cat.kind === 'tools') {
    for (const t of RAINFOREST_TOOLS) {
      items.push({ kind: 'tool', data: t });
    }
  }

  return items;
}

// ---------------------------------------------------------------------------
// Required & Optional Slot Definitions
// ---------------------------------------------------------------------------
export const REQUIRED_SLOTS = [
  { key: 'frontSuspension', label: 'FRONT SUSP.' },
  { key: 'rearSuspension', label: 'REAR SUSP.' },
  { key: 'frontAxle', label: 'FRONT AXLE' },
  { key: 'rearAxle', label: 'REAR AXLE' },
  { key: 'frontBrakes', label: 'FRONT BRAKES' },
  { key: 'rearBrakes', label: 'REAR BRAKES' },
  { key: 'steering', label: 'STEERING' },
  { key: 'engine', label: 'ENGINE' },
  { key: 'tires', label: 'TIRES' },
  { key: 'transmission', label: 'TRANSMISSION' },
  { key: 'drivetrain', label: 'DRIVETRAIN' },
];

export const OPTIONAL_SLOTS = [
  { key: 'options', label: 'OPTIONS', unlimited: true },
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

export function isUnlimitedSlot(slotKey) {
  return ALL_SLOTS.some((s) => s.key === slotKey && Boolean(s.unlimited));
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

// ---------------------------------------------------------------------------
// Parts Catalog (loaded from public/data/parts.csv)
// complexity: 0 (--, 1 Q), 1 (std, 2 Qs), 2 (+, 3 Qs), 3 (++, 4 Qs)
// baseCost: base retail benchmark before Rainforest markup & quality multiplier
// ---------------------------------------------------------------------------
const EFFECT_COLUMNS = [
  'handling',
  'lift',
  'power',
  'torque',
  'wearArmor',
  'impactArmor',
];

function parseCsvRows(text) {
  const clean = text.replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (clean[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  return rows.filter((r) => r.some((cell) => cell.trim() !== ''));
}

function parseBool(val) {
  const s = String(val || '').trim().toLowerCase();
  return s === 'true' || s === '1' || s === 'yes';
}

function parseNum(val, fallback = 0) {
  const s = String(val ?? '').trim();
  if (s === '') return fallback;
  const n = Number(s);
  return Number.isFinite(n) ? n : fallback;
}

export function parsePartsCsv(csvText) {
  const rows = parseCsvRows(csvText);
  if (rows.length < 2) {
    throw new Error('parts.csv is empty or missing data rows');
  }

  const headers = rows[0].map((h) => h.trim());
  const catalog = {};

  for (let i = 1; i < rows.length; i++) {
    const cols = rows[i];
    const rec = {};
    for (let c = 0; c < headers.length; c++) {
      rec[headers[c]] = cols[c] ?? '';
    }

    const id = String(rec.id || '').trim();
    if (!id) continue;

    const effects = {};
    for (const key of EFFECT_COLUMNS) {
      const val = parseNum(rec[key], 0);
      if (val !== 0) effects[key] = val;
    }

    const part = {
      id,
      slot: String(rec.slot || '').trim(),
      required: parseBool(rec.required),
      name: String(rec.name || id).trim(),
      baseCost: parseNum(rec.baseCost, 0),
      weight: parseNum(rec.weight, 0),
      complexity: parseNum(rec.complexity, 1),
      effects,
      icon: `assets/parts/${id}.png`,
    };

    const transmissionMode = String(rec.transmissionMode || '').trim();
    if (transmissionMode) {
      part.transmissionMode = transmissionMode;
    }

    const maxGearsRaw = String(rec.maxGears || '').trim();
    if (maxGearsRaw) {
      part.maxGears = parseNum(maxGearsRaw, 5);
    }

    const drivetrainMode = String(rec.drivetrainMode || '').trim();
    if (drivetrainMode) {
      part.drivetrainMode = drivetrainMode;
    }

    catalog[id] = part;
  }

  return catalog;
}

async function loadPartsCatalogFromCsv() {
  const csvUrl = new URL('../data/parts.csv', import.meta.url);
  let csvText;
  if (csvUrl.protocol === 'file:') {
    const { readFile } = await import('node:fs/promises');
    csvText = await readFile(csvUrl, 'utf8');
  } else {
    const resp = await fetch(csvUrl, { cache: 'no-cache' });
    if (!resp.ok) {
      throw new Error(`Failed to load parts CSV (${csvUrl}): HTTP ${resp.status}`);
    }
    csvText = await resp.text();
  }
  return parsePartsCsv(csvText);
}

export const PARTS_CATALOG = await loadPartsCatalogFromCsv();

export const PARTS_LIST = Object.values(PARTS_CATALOG);

export function getPartIcon(partId) {
  const def = PARTS_CATALOG[partId];
  return def ? def.icon : '';
}

export function getPartsForSlot(slotKey) {
  return PARTS_LIST.filter((p) => p.slot === slotKey);
}

/**
 * Apply quality scaling to raw effect deltas:
 *   Low quality  -> weakens (+) effects and worsens (-) effects
 *   High quality -> amplifies (+) effects and softens (-) effects
 */
export function getAdjustedEffects(rawEffects, qualityId = 'STANDARD') {
  const q = QUALITIES[qualityId] || QUALITIES.STANDARD;
  const out = {};
  for (const [stat, val] of Object.entries(rawEffects || {})) {
    if (!val) continue;
    const scaled = val > 0 ? val * q.posMult : val * q.negMult;
    out[stat] = Number(scaled.toFixed(2));
  }
  return out;
}

/**
 * Format quality-adjusted effects into concise readable strings so players can
 * clearly see how Low/Standard/High quality changes positive & negative stats.
 */
export function formatEffectsSummary(rawEffects, qualityId = 'STANDARD', weight = null, partId = null) {
  const adj = getAdjustedEffects(rawEffects, qualityId);
  const labels = {
    handling: 'HND',
    lift: 'LIFT',
    power: 'PWR',
    torque: 'TRQ',
    wearArmor: 'WEAR ARM',
    impactArmor: 'IMP ARM',
  };
  const tokens = [];
  if (partId === 'opt_light_bar') {
    tokens.push('WIDE LED BEAM');
  } else if (partId === 'opt_cucaracha_horn') {
    tokens.push('LA CUCARACHA HORN');
  } else if (partId === 'opt_snorkel') {
    tokens.push('DEEP WATER INTAKE');
  }
  for (const [k, v] of Object.entries(adj)) {
    const sign = v > 0 ? '+' : '';
    tokens.push(`${sign}${v.toFixed(1)} ${labels[k] || k.toUpperCase()}`);
  }
  if (Number.isFinite(weight) && weight > 0) {
    tokens.push(`${weight} LBS`);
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
 */
export const STAT_NORM_CONFIG = {
  handling: { base: 0.45, slope: 0.032, minNorm: 0.05, maxNorm: 1.0 },
  lift:     { base: 0.28, slope: 0.048, minNorm: 0.00, maxNorm: 1.0 },
  power:    { base: 0.38, slope: 0.045, minNorm: 0.05, maxNorm: 1.0 },
  torque:   { base: 0.38, slope: 0.040, minNorm: 0.05, maxNorm: 1.0 },
};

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

function normalizeStat(statKey, rawVal) {
  const cfg = STAT_NORM_CONFIG[statKey];
  if (!cfg) return 0.5;
  return clamp(cfg.base + rawVal * cfg.slope, cfg.minNorm, cfg.maxNorm);
}

export function computeBrakeFactor(partId, qualityId = 'STANDARD') {
  if (!partId) return 1.0;
  const q = normalizeQualityId(qualityId);
  if (partId.includes('_brakes_disc')) {
    return q === 'HIGH' ? 1.25 : (q === 'LOW' ? 0.95 : 1.08);
  }
  if (partId.includes('_brakes_drum')) {
    return q === 'HIGH' ? 0.95 : (q === 'LOW' ? 0.75 : 0.85);
  }
  return 1.0;
}

/**
 * Compute full effective vehicle stats, decoupled 1-5 star ratings, weight totals,
 * and race readiness from a build's Chassis + installed Required & Optional parts.
 */
export function computeBuildStats(build) {
  const chassisDef = CHASSIS_CATALOG[build.chassisId] || CHASSIS_CATALOG.suv_4dr;
  const totals = {
    handling: 0,
    lift: 0,
    power: 0,
    torque: 0,
    wearArmor: 0,
    impactArmor: 0,
  };

  const addEffects = (raw, quality, negativesOnly = false) => {
    const adj = getAdjustedEffects(raw, quality);
    for (const [k, v] of Object.entries(adj)) {
      if (negativesOnly && v > 0) continue;
      if (k in totals) totals[k] += v;
    }
  };

  // 1. Chassis contribution
  addEffects(chassisDef.effects, build.chassisQuality || 'STANDARD');
  let totalWeight = chassisDef.baseWeight || 2800;
  const maxWeight = chassisDef.maxWeight || 5000;

  // 2. Installed parts contribution & missing/broken required check
  const parts = build.parts || {};
  const missingRequired = [];
  const brokenSlots = {};
  let transmissionMode = 'AUTO';
  let maxGears = 4;
  let transmissionMissing = false;
  let baseDrivetrainMode = 'AWD';
  let frontBrakeFactor = 1.0;
  let rearBrakeFactor = 1.0;

  for (const slot of REQUIRED_SLOTS) {
    const inst = parts[slot.key];
    const def = inst ? PARTS_CATALOG[inst.partId] : null;
    if (!inst || !def) {
      missingRequired.push(slot.label);
      brokenSlots[slot.key] = true;
      if (slot.key === 'transmission') transmissionMissing = true;
    } else if (inst.broken) {
      // Broken parts lose all positive benefits, keep all negative effects, and keep their weight.
      missingRequired.push(slot.label);
      brokenSlots[slot.key] = true;
      addEffects(def.effects, inst.quality, true);
      totalWeight += def.weight || 0;
      if (slot.key === 'transmission' && def.transmissionMode) {
        transmissionMode = def.transmissionMode;
        maxGears = def.maxGears ?? (transmissionMode === 'MANUAL' ? 5 : 4);
      }
      if (slot.key === 'drivetrain' && def.drivetrainMode) {
        baseDrivetrainMode = def.drivetrainMode;
      }
    } else {
      brokenSlots[slot.key] = false;
      addEffects(def.effects, inst.quality, false);
      totalWeight += def.weight || 0;
      if (slot.key === 'transmission' && def.transmissionMode) {
        transmissionMode = def.transmissionMode;
        maxGears = def.maxGears ?? (transmissionMode === 'MANUAL' ? 5 : 4);
      }
      if (slot.key === 'drivetrain' && def.drivetrainMode) {
        baseDrivetrainMode = def.drivetrainMode;
      }
      if (slot.key === 'frontBrakes') {
        frontBrakeFactor = computeBrakeFactor(inst.partId, inst.quality);
      }
      if (slot.key === 'rearBrakes') {
        rearBrakeFactor = computeBrakeFactor(inst.partId, inst.quality);
      }
    }
  }

  let hasLightBar = false;
  let hasCucarachaHorn = false;
  let hasSnorkel = false;
  for (const slot of OPTIONAL_SLOTS) {
    const installed = getInstalledPartsForSlot(build, slot.key);
    for (const inst of installed) {
      if (!inst || !PARTS_CATALOG[inst.partId]) continue;
      const def = PARTS_CATALOG[inst.partId];
      totalWeight += def.weight || 0;
      if (inst.broken) {
        // Broken optional parts lose benefits & special features, keep negatives & weight.
        addEffects(def.effects, inst.quality, true);
      } else {
        addEffects(def.effects, inst.quality, false);
        if (inst.partId === 'opt_light_bar') {
          hasLightBar = true;
        } else if (inst.partId === 'opt_cucaracha_horn') {
          hasCucarachaHorn = true;
        } else if (inst.partId === 'opt_snorkel') {
          hasSnorkel = true;
        }
      }
    }
  }

  // Per-slot mechanical failure flags
  const engineBroken = Boolean(brokenSlots.engine);
  const transmissionBroken = Boolean(brokenSlots.transmission);
  const steeringBroken = Boolean(brokenSlots.steering);
  const frontAxleBroken = Boolean(brokenSlots.frontAxle);
  const rearAxleBroken = Boolean(brokenSlots.rearAxle);
  const drivetrainBroken = Boolean(brokenSlots.drivetrain);
  const frontBrakesBroken = Boolean(brokenSlots.frontBrakes);
  const rearBrakesBroken = Boolean(brokenSlots.rearBrakes);
  const tiresBroken = Boolean(brokenSlots.tires);
  const suspensionBroken = Boolean(brokenSlots.frontSuspension || brokenSlots.rearSuspension);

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

  // Convert raw point totals into decoupled normalized gameplay factors (0..1)
  const handlingNorm = normalizeStat('handling', totals.handling);
  const liftNorm = suspensionBroken ? 0 : normalizeStat('lift', totals.lift);
  const powerNorm = normalizeStat('power', totals.power);
  const torqueNorm = normalizeStat('torque', totals.torque);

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
  //  - wearArmor: reduces overweight wear damage, drift wear damage, and manual boost integrity drain (negated if either axle broken)
  const liftArmor = suspensionBroken ? 0 : clamp(liftNorm * 0.78, 0, 0.92);
  const impactArmor = clamp((totals.impactArmor / 18) * 0.70, 0, 0.70);
  const wearArmor = (frontAxleBroken || rearAxleBroken) ? 0 : clamp(totals.wearArmor * 0.065, 0, 0.70);

  return {
    chassisDef,
    body: chassisDef.body,
    totals,
    handlingNorm,
    liftNorm,
    powerNorm,
    torqueNorm,
    stars,
    totalWeight,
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
    frontBrakeFactor: frontBrakesBroken ? 0 : frontBrakeFactor,
    rearBrakeFactor: rearBrakesBroken ? 0 : rearBrakeFactor,
    hasLightBar,
    hasCucarachaHorn,
    hasSnorkel,
    brokenSlots,
    engineBroken,
    transmissionBroken,
    transmissionMissing,
    steeringBroken,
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
  };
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
