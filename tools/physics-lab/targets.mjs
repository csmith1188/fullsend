// Acceptance targets for the physics overhaul, fixed before any force-model change.
//
// Relative targets are measured against baselines/c89c504.json. Do not move a number here to make
// a result pass: if a target turns out to be wrong, change it with the reason next to it, and say
// so in the phase report.

export const BASELINE = 'c89c504';
export const SEEDS = [1, 7, 42, 1337, 90210];
/** Frozen builds of the c89c504 baseline (reference-builds.mjs): only for comparisons against it. */
export const REFERENCE_BUILDS = [
  'benchmark_street_car', 'benchmark_rally_compact', 'benchmark_trail_suv', 'benchmark_lifted_truck',
];

/** The 8 shared templates (public/data/vehicle-templates.json), by role: car, compact, SUV, truck. */
export const MAX_BUILDS = ['ai_magenta', 'ai_violet', 'ai_emerald', 'ai_teal'];
export const MIN_BUILDS = ['ai_orange', 'ai_silver', 'ai_gold', 'ai_crimson'];
export const TEMPLATE_BUILDS = [...MAX_BUILDS, ...MIN_BUILDS];

const SHORT_NAMES = {
  ai_magenta: 'car_max', ai_violet: 'compact_max', ai_emerald: 'suv_max', ai_teal: 'truck_max',
  ai_orange: 'car_min', ai_silver: 'compact_min', ai_gold: 'suv_min', ai_crimson: 'truck_min',
};
/** Column label of a lab build id: 'ai_teal@LOW' -> 'truck_max@LOW'. */
export function shortBuildName(id) {
  const [base, quality] = String(id).split('@');
  const name = SHORT_NAMES[base] || base.replace(/^benchmark_/, '');
  return quality ? `${name}@${quality}` : name;
}

/** [min, max]; null means unbounded on that side. `phase` is when the target starts to apply. */
export const TARGETS = {
  // --- Phase 2: force model, mass, power, torque ---
  powerPlus20_topSpeedGain: { phase: 2, range: [0.05, 0.09] },
  torquePlus20_topSpeedChange: { phase: 2, range: [-0.01, 0.01] },
  // Changed in Phase 2 (approved): launch targets do not apply to a build whose 1st-gear launch is
  // grip-limited on pavement (engine force >= driven-tyre traction), because neither torque nor
  // mass can change a traction-limited launch. Grip is a part concern for Phases 6-7.
  massPlus20_zeroTo30TimeGain: { phase: 2, range: [0.12, 0.25], exemptGripLimited: true },
  // Changed in Phase 2 (approved): judged on the median over REFERENCE_BUILDS, not per build. The
  // legacy model let torque act as power at every speed and capped mass at 1.6, so per-build 0-60
  // cannot be held once torque means launch/hills and mass is real (trail SUV 0.83, lifted truck 1.21).
  zeroTo60_vsBaseline: { phase: 2, range: [0.90, 1.10], aggregate: 'median' },
  topSpeed_vsBaseline: { phase: 2, range: [0.90, 1.10] },
  physicsGuardTrips: { phase: 2, range: [0, 0] },

  // --- Phase 3: gears, brakes, steering ---
  // Legacy coasts 40 -> 15 wu/s in the same distance in every gear, so any ordering is new.
  coastDecel_strictlyFallsWithGear: { phase: 3, exact: true },
  coastDistanceTopGear_vsBaseline: { phase: 3, range: [1.8, 3.0] },
  engineBrakeWhenAirborneOrDecoupled: { phase: 3, range: [0, 0] },
  frontBrakeForce_vsBaseline: { phase: 3, range: [0.499, 0.501] },
  rearBrakeForce_vsBaseline: { phase: 3, range: [0.999, 1.001] },
  // Expected, reported, never forced: the 50% cut above is the requirement.
  stopDistance_vsBaseline: { phase: 3, range: [1.5, 1.9], informational: true },
  headingChangeAtRest10s_rad: { phase: 3, range: [0, 1e-6] },

  // --- Phase 4: terrain, damage, gaps ---
  abruptVsFilletedGradeDamage_lowClearance: { phase: 4, range: [3, null] },
  // Changed in v5.31: judged on abrasion, not total wear. Low cars are meant to take heavy geometry
  // damage at speed on rough dirt, and they cross rocks too slowly to take any.
  rockVsDirtWear_sameGeometry: { phase: 4, range: [2.5, null] },
  flatFloorCenteringForce_steerZero: { phase: 4, range: [0, 0] },
  routeChoice_timeDifference: { phase: 4, range: [0, 0.05] },
  quantizationNoiseDamage: { phase: 4, range: [0, 0] },

  // --- Phase 5: flight and landing ---
  flightVsClosedForm_relError: { phase: 5, range: [0, 0.02] },
  pavedVsDirtFlight_absError: { phase: 5, range: [0, 1e-6] },
  damageEventsPerLanding: { phase: 5, range: [1, 1] },
  tunnellingAt400wuPerSec: { phase: 5, range: [0, 0] },

  // --- Phases 6-9: stats, parts, whole races ---
  marginalStatGain: { phase: 6, range: [Number.MIN_VALUE, null] },
  midrangeStat_vsBaseline: { phase: 6, range: [0.999, 1.001] },
  mapMedianLapTime_vsBaseline: { phase: 9, range: [0.88, 1.12] },
  chassisSpread_matchedBudget: { phase: 9, range: [0, 0.08] },
  sectorWinShare_anyBuild: { phase: 9, range: [0, 0.5] },
  // The AI cannot finish every map in legacy either (abyss-marathon 1/20, cinder-bypass 10/20 with
  // the reference builds), so the bar is: no build loses finishes overall, and no map loses more
  // than one of a build's five seeds.
  finishesPerBuild_vsBaseline: { phase: 9, range: [1, null] },
  finishesLostPerMapAndBuild: { phase: 9, range: [0, 1] },

  // --- Every phase ---
  tickCost_vsBaseline: { phase: 0, range: [0, 1.5] },
  snapshotBytes_vsBaseline: { phase: 0, range: [0, 1.10] },
  nodeVsBrowserDivergentTicks: { phase: 0, range: [0, 0] },
};
