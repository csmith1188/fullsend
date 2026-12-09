// Curated weight-legal premade builds (3 tiers per chassis: LOW, STANDARD, HIGH)
// and distinct 8-car visual palette for the Balance Simulator.

import { CHASSIS_CATALOG } from '/shared/parts-data.js';
import {
  buildPremadeTemplatesMatrix,
  getAllTemplates,
  instantiateTemplateBuild,
} from '/shared/vehicle-templates.js';

export const MAX_SIM_CARS = 8;
export const DEFAULT_DRIVER_SKILL = 1.05; // Blue Square / Std class default

export const DRIVER_SKILL_PRESETS = [
  { value: 0.90, label: 'Rookie (0.90)' },
  { value: 0.95, label: 'Amateur (0.95)' },
  { value: 1.00, label: 'Green Circle (1.00)' },
  { value: 1.05, label: 'Blue Square Std (1.05)' },
  { value: 1.10, label: 'Black Diamond (1.10)' },
  { value: 1.15, label: 'Ace (1.15)' },
];

export const CAR_PALETTE = [
  '#38bdf8', // 1. Sky Cyan
  '#f43f5e', // 2. Rose Red
  '#facc15', // 3. Sun Yellow
  '#4ade80', // 4. Neon Green
  '#fb923c', // 5. Bright Orange
  '#c084fc', // 6. Electric Violet
  '#2dd4bf', // 7. Mint Teal
  '#f472b6', // 8. Hot Pink
];

export const TIER_LIST = [
  { id: 'LOW', shortLabel: 'LOW', label: 'Low' },
  { id: 'STANDARD', shortLabel: 'STD', label: 'Std' },
  { id: 'HIGH', shortLabel: 'HIGH', label: 'High' },
];

export const CHASSIS_ORDER = ['cars', 'compact_2dr', 'suv_4dr', 'truck'];

export const CHASSIS_SHORT_NAMES = {
  cars: 'Car',
  compact_2dr: '2-Dr Compact',
  suv_4dr: '4-Dr SUV',
  truck: 'Full Truck',
};

function makePart(partId, quality) {
  return { partId, quality, broken: false };
}

// 12 Premades: 4 chassis x 3 part/quality tiers (LOW, STANDARD, HIGH)
// Loaded from public/data/vehicle-templates.json (editable via Garage Studio).
export const PREMADE_TEMPLATES = buildPremadeTemplatesMatrix();

export function getSavedTemplates() {
  return getAllTemplates();
}

export function createCarEntryFromTemplate(tpl, qualityOverride = null, colorHex = null) {
  const build = instantiateTemplateBuild(tpl, qualityOverride);
  const seq = nextCarSeq++;
  return {
    id: `car_${seq}`,
    name: build.name,
    color: colorHex || CAR_PALETTE[(seq - 1) % CAR_PALETTE.length],
    driverSkill: DEFAULT_DRIVER_SKILL,
    showTrail: false,
    sourcePremade: { templateId: tpl.id, chassisId: build.chassisId, tier: build.chassisQuality },
    build,
  };
}

let nextCarSeq = 1;

export function createBuildFromPremade(chassisId, tier = 'STANDARD') {
  const safeChassis = CHASSIS_CATALOG[chassisId] ? chassisId : 'suv_4dr';
  const safeTier = tier === 'LOW' || tier === 'HIGH' ? tier : 'STANDARD';
  const tpl = PREMADE_TEMPLATES[safeChassis][safeTier];

  const parts = {};
  for (const [slotKey, partId] of Object.entries(tpl.required)) {
    parts[slotKey] = makePart(partId, safeTier);
  }
  parts.options = (tpl.options || []).map((partId) => makePart(partId, safeTier));

  return {
    name: tpl.name,
    chassisId: safeChassis,
    chassisQuality: safeTier,
    parts,
  };
}

export function createCarEntryFromPremade(chassisId, tier = 'STANDARD', colorHex = null) {
  const build = createBuildFromPremade(chassisId, tier);
  const seq = nextCarSeq++;
  return {
    id: `car_${seq}`,
    name: build.name,
    color: colorHex || CAR_PALETTE[(seq - 1) % CAR_PALETTE.length],
    driverSkill: DEFAULT_DRIVER_SKILL,
    showTrail: false,
    sourcePremade: { chassisId: build.chassisId, tier: build.chassisQuality },
    build,
  };
}

export function cloneCarEntry(srcEntry, colorHex = null) {
  const seq = nextCarSeq++;
  const clonedParts = {};
  for (const [k, v] of Object.entries(srcEntry.build.parts || {})) {
    if (Array.isArray(v)) {
      clonedParts[k] = v.map((p) => ({ ...p }));
    } else if (v) {
      clonedParts[k] = { ...v };
    } else {
      clonedParts[k] = null;
    }
  }
  return {
    id: `car_${seq}`,
    name: `${srcEntry.name} (Copy)`,
    color: colorHex || CAR_PALETTE[(seq - 1) % CAR_PALETTE.length],
    driverSkill: Number.isFinite(srcEntry.driverSkill) ? srcEntry.driverSkill : DEFAULT_DRIVER_SKILL,
    showTrail: Boolean(srcEntry.showTrail),
    sourcePremade: srcEntry.sourcePremade ? { ...srcEntry.sourcePremade } : null,
    build: {
      name: `${srcEntry.name} (Copy)`,
      chassisId: srcEntry.build.chassisId,
      chassisQuality: srcEntry.build.chassisQuality,
      parts: clonedParts,
    },
  };
}
