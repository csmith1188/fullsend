// The 4 x 4 tire catalog: one size profile and one tread profile make all 16 tire parts.
// Each part module in this folder only names its diameter and tread: tirePart(36, 'mud').
// (Files starting with _ are not parts: the registry and the manifests skip them.)
// Isomorphic data: no window, document or Node APIs.
//
// A size is physical: weight, Lift, Handling and final drive are the same at every quality and stay
// when the tires break (the `intrinsic` list). A tread is what quality and breakage act on: grip,
// rolling resistance and armor go through the normal mech / effects rules.

/** Complete set of four. `cost` is the Street set; treads multiply it. */
export const TIRE_SIZES = Object.freeze({
  28: Object.freeze({ weight: 160, lift: -1, handling: 2, finalDrive: 1.10, cost: 340, complexity: 0 }),
  32: Object.freeze({ weight: 260, lift: 1, handling: 0, finalDrive: 1.00, cost: 520, complexity: 1 }),
  36: Object.freeze({ weight: 400, lift: 2, handling: -2, finalDrive: 0.93, cost: 780, complexity: 2 }),
  40: Object.freeze({ weight: 560, lift: 3, handling: -3, finalDrive: 0.85, cost: 1050, complexity: 3 }),
});

/** Grip multiplies the surface's own grip (sim/materials.js); fields are in sim/mech-profile.js. */
export const TIRE_TREADS = Object.freeze({
  street: Object.freeze({
    name: 'Street',
    best: 'BEST: DRY PAVEMENT',
    costMult: 1.0,
    mech: Object.freeze({
      tireDry: 1.15, tireWet: 1.00, tireTrack: 0.90, tireDirt: 0.94, tireSoft: 0.75, tireRock: 0.80, tireIce: 0.85,
      rollResist: 0.92,
    }),
    effects: Object.freeze({}),
  }),
  rally: Object.freeze({
    name: 'Rally',
    best: 'BEST: DIRT',
    costMult: 1.08,
    mech: Object.freeze({
      tireDry: 1.00, tireWet: 1.05, tireTrack: 1.20, tireDirt: 1.15, tireSoft: 1.00, tireRock: 1.00, tireIce: 0.95,
      rollResist: 1.00,
    }),
    effects: Object.freeze({}),
  }),
  mud: Object.freeze({
    name: 'Mud/Weather',
    best: 'BEST: MUD, RAIN, ICE',
    costMult: 1.13,
    mech: Object.freeze({
      tireDry: 0.95, tireWet: 1.15, tireTrack: 1.05, tireDirt: 1.10, tireSoft: 1.35, tireRock: 1.10, tireIce: 1.25,
      rollResist: 1.08,
    }),
    effects: Object.freeze({ wearArmor: 1 }),
  }),
  crawler: Object.freeze({
    name: 'Crawler',
    best: 'BEST: ROCKS',
    costMult: 1.20,
    mech: Object.freeze({
      tireDry: 0.85, tireWet: 0.85, tireTrack: 0.95, tireDirt: 1.05, tireSoft: 1.15, tireRock: 1.35, tireIce: 0.90,
      rollResist: 1.15,
    }),
    effects: Object.freeze({ wearArmor: 1, impactArmor: 1 }),
  }),
});

/** Tread colour on the part icons (rim or bolts in the picture, and the diameter badge). Art only. */
export const TIRE_TREAD_COLOURS = Object.freeze({ street: '#dce8ff', rally: '#52e5ff', mud: '#ffd836', crawler: '#ff8a3d' });

// The four tires that existed before the catalog keep their ids, so saves need no migration.
const LEGACY_IDS = Object.freeze({ '28_street': 'tires_28', '32_rally': 'tires_32', '36_mud': 'tires_36', '40_crawler': 'tires_40' });

/** Part id of a diameter and tread. */
export function tireId(diameter, tread) {
  return LEGACY_IDS[`${diameter}_${tread}`] || `tires_${diameter}_${tread}`;
}

/** The part definition of a diameter and tread. */
export function tirePart(diameter, tread) {
  const size = TIRE_SIZES[diameter];
  const profile = TIRE_TREADS[tread];
  if (!size || !profile) throw new Error(`Unknown tire: ${diameter} ${tread}`);
  const sizeEffects = { handling: size.handling, lift: size.lift };
  return {
    id: tireId(diameter, tread),
    slot: 'tires',
    category: 'tires',
    required: true,
    name: `${diameter}" ${profile.name} Tires`,
    baseCost: Math.round((size.cost * profile.costMult) / 10) * 10,
    weight: size.weight,
    complexity: size.complexity,
    effects: { ...sizeEffects, ...profile.effects },
    // Physical size: not scaled by quality, not lost when broken.
    intrinsic: Object.keys(sizeEffects).filter((k) => sizeEffects[k] !== 0),
    mech: { ...profile.mech, finalDrive: size.finalDrive },
    featureLabels: [profile.best],
    meta: { tireDiameter: Number(diameter), tireTread: tread },
  };
}
