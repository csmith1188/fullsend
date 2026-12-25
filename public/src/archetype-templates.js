// Hardcoded drive templates for the physics-return branch.
// Phases 1-3 ignore installed part stats: every drive mode uses one of these four
// archetypes, keyed by chassis. Phase 4 removes this file and lets parts build the
// same numbers again.
//
// Values approximate a typical legal build of each chassis on the restored
// c89c504 handling model. Traction is the off-road turning stat (Phase 2).

export const PHYSICS_RETURN_EPOCH = 1;

/** Chassis id -> archetype template. */
export const ARCHETYPE_TEMPLATES = Object.freeze({
  cars: Object.freeze({
    id: 'cars',
    name: 'CAR',
    body: 'car',
    totalWeight: 2100,
    maxWeight: 3600,
    powerNorm: 0.72,
    torqueNorm: 0.38,
    handlingNorm: 0.78,
    tractionNorm: 0.32,
    liftNorm: 0.18,
    wearArmor: 0.12,
    impactArmor: 0.10,
    attack: 0.15,
    defenseFront: 0.10,
    defenseRear: 0.08,
    defenseSide: 0.08,
    transmissionMode: 'MANUAL',
    maxGears: 5,
    drivetrainMode: 'RWD',
    frontBrakeFactor: 1.08,
    rearBrakeFactor: 1.08,
    downforce: 0.28,
  }),
  compact_2dr: Object.freeze({
    id: 'compact_2dr',
    name: 'COMPACT',
    body: 'suv',
    totalWeight: 2800,
    maxWeight: 4550,
    powerNorm: 0.58,
    torqueNorm: 0.50,
    handlingNorm: 0.62,
    tractionNorm: 0.52,
    liftNorm: 0.38,
    wearArmor: 0.22,
    impactArmor: 0.18,
    attack: 0.22,
    defenseFront: 0.16,
    defenseRear: 0.14,
    defenseSide: 0.16,
    transmissionMode: 'AUTO',
    maxGears: 4,
    drivetrainMode: 'AWD',
    frontBrakeFactor: 1.08,
    rearBrakeFactor: 1.08,
    downforce: 0.16,
  }),
  suv_4dr: Object.freeze({
    id: 'suv_4dr',
    name: 'SUV',
    body: 'cherokee',
    totalWeight: 4200,
    maxWeight: 5900,
    powerNorm: 0.50,
    torqueNorm: 0.58,
    handlingNorm: 0.48,
    tractionNorm: 0.64,
    liftNorm: 0.52,
    wearArmor: 0.34,
    impactArmor: 0.28,
    attack: 0.32,
    defenseFront: 0.26,
    defenseRear: 0.24,
    defenseSide: 0.26,
    transmissionMode: 'AUTO',
    maxGears: 4,
    drivetrainMode: '4WD',
    frontBrakeFactor: 1.00,
    rearBrakeFactor: 1.00,
    downforce: 0.06,
  }),
  truck: Object.freeze({
    id: 'truck',
    name: 'TRUCK',
    body: 'truck',
    totalWeight: 5400,
    maxWeight: 7900,
    powerNorm: 0.46,
    torqueNorm: 0.74,
    handlingNorm: 0.32,
    tractionNorm: 0.78,
    liftNorm: 0.68,
    wearArmor: 0.48,
    impactArmor: 0.42,
    attack: 0.55,
    defenseFront: 0.38,
    defenseRear: 0.32,
    defenseSide: 0.40,
    transmissionMode: 'AUTO',
    maxGears: 4,
    drivetrainMode: '4WD',
    frontBrakeFactor: 0.95,
    rearBrakeFactor: 0.95,
    downforce: 0.04,
  }),
});

const BODY_TO_CHASSIS = Object.freeze({
  car: 'cars',
  suv: 'compact_2dr',
  cherokee: 'suv_4dr',
  truck: 'truck',
  minivan: 'suv_4dr',
});

export function chassisIdForTemplate(buildStats = {}) {
  if (buildStats.chassisId && ARCHETYPE_TEMPLATES[buildStats.chassisId]) {
    return buildStats.chassisId;
  }
  const body = buildStats.body;
  return BODY_TO_CHASSIS[body] || 'suv_4dr';
}

export function archetypeTemplateFor(buildStats = {}) {
  return ARCHETYPE_TEMPLATES[chassisIdForTemplate(buildStats)] || ARCHETYPE_TEMPLATES.suv_4dr;
}

/**
 * Overlay hardcoded archetype stats onto computeBuildStats() output.
 * Cosmetic / capability flags from the live build are kept so horn, lights,
 * snorkel, crate and trailers still work. Driving numbers come from the template.
 */
export function applyArchetypeTemplate(buildStats = {}) {
  const tpl = archetypeTemplateFor(buildStats);
  return {
    ...buildStats,
    chassisId: tpl.id,
    body: buildStats.body || tpl.body,
    totalWeight: tpl.totalWeight,
    maxWeight: tpl.maxWeight,
    powerNorm: tpl.powerNorm,
    torqueNorm: tpl.torqueNorm,
    handlingNorm: tpl.handlingNorm,
    tractionNorm: tpl.tractionNorm,
    liftNorm: tpl.liftNorm,
    wearArmor: tpl.wearArmor,
    impactArmor: tpl.impactArmor,
    attack: tpl.attack,
    defenseFront: tpl.defenseFront,
    defenseRear: tpl.defenseRear,
    defenseSide: tpl.defenseSide,
    liftArmor: Math.min(0.92, tpl.liftNorm * 0.78),
    transmissionMode: tpl.transmissionMode,
    maxGears: tpl.maxGears,
    drivetrainMode: tpl.drivetrainMode,
    baseDrivetrainMode: tpl.drivetrainMode,
    frontBrakeFactor: tpl.frontBrakeFactor,
    rearBrakeFactor: tpl.rearBrakeFactor,
    downforce: (tpl.downforce ?? 0) + (Number(buildStats.downforce) || 0),
    isOverweight: false,
    overweightRatio: 0,
    isRaceReady: true,
    missingRequired: [],
  };
}
