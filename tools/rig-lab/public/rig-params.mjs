// Rig parameters: what the Rig Lab shows, how each one is read from a spec, and how an override
// reaches the simulation. Pure: the shared sim modules are passed in (`mods`), so the same file
// runs in the browser (/shared/...) and in Node (tools/rig-lab/smoke.mjs).
//
// An override goes in where the game itself would set the value, so everything derived from it is
// solved again by applyBuildToSpec (rated speed, gearing, traction-capped launch):
//   lab    P, T, mass, CdA through applyBuildToSpec's `lab` scales
//   mech   a field of the build's mechanical profile (stats.mech)
//   stats  a field of computeBuildStats' result
//   spec   written onto the finished spec (Lift, which nothing in applyBuildToSpec re-derives)

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const fx = (d) => (v) => (Number.isFinite(v) ? v.toFixed(d) : '—');
const pct = (v) => (Number.isFinite(v) ? `${Math.round(v * 100)}%` : '—');

export const PARAM_GROUPS = [
  { id: 'drive', label: 'Engine & Driveline' },
  { id: 'chassis', label: 'Suspension & Chassis' },
  { id: 'grip', label: 'Tyres & Handling' },
  { id: 'brakes', label: 'Brakes' },
  { id: 'armor', label: 'Armour' },
];

/** Overridable rig inputs. `range(base)` gives the slider range around the part-derived value. */
export const RIG_PARAMS = [
  { key: 'power', group: 'drive', label: 'Wheel power', unit: 'P', via: 'lab', read: (s) => s.P,
    range: (b) => [Math.round(b * 0.4), Math.round(b * 2.2)], step: 10, fmt: fx(0),
    help: 'Peak power at the wheels. Sets the rated top speed (where power meets rolling + aero drag).' },
  { key: 'torque', group: 'drive', label: 'Low-rpm torque', unit: 'T', via: 'lab', read: (s) => s.T,
    range: (b) => [Math.round(b * 0.4), Math.round(b * 2.2)], step: 1, fmt: fx(0),
    help: 'Pull off the line and up hills (1st gear force = ratio x T).' },
  { key: 'mass', group: 'drive', label: 'Mass', unit: 'x 4600 lb', via: 'lab', read: (s) => s.mass, better: 'lower',
    range: () => [0.3, 2.2], step: 0.01, fmt: (v) => `${v.toFixed(2)} (${Math.round(v * 4600)} lb)`,
    help: 'Real mass. Heavier: slower launch, longer stops, more wall / drift wear, less boulder damage.' },
  { key: 'cda', group: 'drive', label: 'Drag area', unit: 'CdA', via: 'lab', read: (s) => s.cda, better: 'lower',
    range: () => [0.5, 1.8], step: 0.01, fmt: fx(2),
    help: 'Aero drag. Lower: higher top speed from the same power.' },
  { key: 'finalDrive', group: 'drive', label: 'Final drive', unit: 'x', via: 'mech', field: 'finalDrive', better: null,
    read: (s) => s.mechFinalDrive ?? 1, range: () => [0.7, 1.3], step: 0.01, fmt: fx(2),
    help: '>1 shorter gears (more pull, revs out sooner); <1 taller.' },

  { key: 'lift', group: 'chassis', label: 'Lift (ride height)', unit: '', via: 'spec',
    read: (s) => s.liftFactor, range: () => [0, 1.45], step: 0.01, fmt: fx(2),
    help: 'Ride height. Raises bottom-out capacity, belly clearance, rough absorption, face climb and safe landing speed.' },
  { key: 'travel', group: 'chassis', label: 'Suspension travel', unit: 'wu/s', via: 'mech', field: 'travel',
    read: (s) => s.mechTravel ?? 0, range: () => [-12, 20], step: 0.5, fmt: (v) => `${v >= 0 ? '+' : ''}${v.toFixed(1)}`,
    help: 'Extra safe landing speed from long-travel shocks (negative: stiff sway bars).' },
  { key: 'damping', group: 'chassis', label: 'Harshness', unit: 'x', via: 'mech', field: 'damping', better: 'lower',
    read: (s) => s.mechDamping ?? 1, range: () => [0.5, 1.6], step: 0.01, fmt: fx(2),
    help: 'Rough-ground harshness (lower is plusher).' },
  { key: 'downforce', group: 'chassis', label: 'Downforce', unit: 'g @ rated', via: 'mech', field: 'downforce',
    read: (s) => s.mechDownforce ?? 0, range: () => [0, 0.5], step: 0.01, fmt: fx(2),
    help: 'Extra tyre load at speed: more grip and brake, holds crests longer.' },

  { key: 'gripPaved', group: 'grip', label: 'Driveline grip: pavement', unit: 'x', via: 'mech', field: 'gripPaved',
    read: (s) => s.mechGripPaved ?? 1, range: () => [0.7, 1.4], step: 0.01, fmt: fx(2) },
  { key: 'gripLoose', group: 'grip', label: 'Driveline grip: dirt / rocks', unit: 'x', via: 'mech', field: 'gripLoose',
    read: (s) => s.mechGripLoose ?? 1, range: () => [0.7, 1.4], step: 0.01, fmt: fx(2) },
  { key: 'gripMud', group: 'grip', label: 'Driveline grip: mud / water', unit: 'x', via: 'mech', field: 'gripMud',
    read: (s) => s.mechGripMud ?? 1, range: () => [0.7, 1.9], step: 0.01, fmt: fx(2),
    help: 'Lockers and driven-axle hardware. Multiplies the tire grip below.' },
  ...[
    ['tireDry', 'dry pavement'], ['tireWet', 'wet pavement'], ['tireTrack', 'dirt track'], ['tireDirt', 'loose dirt'],
    ['tireSoft', 'grass / mud / water'], ['tireRock', 'rocks / offroad'], ['tireIce', 'ice'],
  ].map(([field, ground]) => ({
    key: field, group: 'grip', label: `Tire: ${ground}`, unit: 'x', via: 'mech', field,
    read: (s) => s[`mech${field[0].toUpperCase()}${field.slice(1)}`] ?? 1, range: () => [0.6, 1.6], step: 0.01, fmt: fx(2),
    help: 'Tire tread. Multiplies the ground\'s own grip for drive, brakes and (half as much) slide recovery.',
  })),
  { key: 'handling', group: 'grip', label: 'Handling stat', unit: 'norm', via: 'stats', field: 'handlingNorm',
    read: (s, st) => st.handlingNorm, range: () => [0.02, 1.14], step: 0.01, fmt: fx(2),
    help: 'Steering response and cornering (soft-capped 0..1.15).' },

  { key: 'frontBrake', group: 'brakes', label: 'Front brake', unit: 'x', via: 'stats', field: 'frontBrakeFactor',
    read: (s) => s.frontBrakeFactor, range: () => [0, 1.5], step: 0.01, fmt: fx(2),
    help: 'Service brake power (disc > drum; 0 = broken).' },
  { key: 'rearBrake', group: 'brakes', label: 'Rear brake', unit: 'x', via: 'stats', field: 'rearBrakeFactor',
    read: (s) => s.rearBrakeFactor, range: () => [0, 1.5], step: 0.01, fmt: fx(2),
    help: 'Rear brake / drift handbrake.' },

  { key: 'impactArmor', group: 'armor', label: 'Impact armour', unit: '', via: 'stats', field: 'impactArmor',
    read: (s) => s.impactArmor, range: () => [0, 0.7], step: 0.01, fmt: pct,
    help: 'Cuts wall, face, boulder, car and landing damage.' },
  { key: 'wearArmor', group: 'armor', label: 'Wear armour', unit: '', via: 'stats', field: 'wearArmor',
    read: (s) => s.wearArmor, range: () => [0, 0.7], step: 0.01, fmt: pct,
    help: 'Cuts boost drain, drift wear and overweight wear.' },
];

export const RIG_PARAM_BY_KEY = Object.fromEntries(RIG_PARAMS.map((p) => [p.key, p]));

function hasOverride(overrides, key) {
  return Boolean(overrides) && Number.isFinite(overrides[key]);
}

/**
 * Spec for a build with overrides. Returns { stats, spec, baseStats, baseSpec }: base* are what
 * the parts alone give (the readout's "part value").
 */
export function deriveSpec(mods, build, overrides = null) {
  const { config, parts } = mods;
  const baseVehicle = config.VEHICLES[0];
  const baseStats = parts.computeBuildStats(build);
  const baseSpec = config.applyBuildToSpec(baseVehicle, baseStats);
  const keys = RIG_PARAMS.filter((p) => hasOverride(overrides, p.key));
  if (keys.length === 0) return { stats: baseStats, spec: baseSpec, baseStats, baseSpec };

  const stats = { ...baseStats, mech: { ...baseStats.mech } };
  for (const p of keys) {
    if (p.via === 'stats') stats[p.field] = overrides[p.key];
    else if (p.via === 'mech') stats.mech[p.field] = overrides[p.key];
  }
  let spec = config.applyBuildToSpec(baseVehicle, stats);
  const lab = {};
  if (hasOverride(overrides, 'power')) lab.powerScale = overrides.power / spec.P;
  if (hasOverride(overrides, 'mass')) lab.massScale = overrides.mass / spec.mass;
  if (hasOverride(overrides, 'cda')) lab.cdaScale = overrides.cda / spec.cda;
  if (Object.keys(lab).length) spec = config.applyBuildToSpec(baseVehicle, stats, lab);
  // T follows P / rated speed, so its scale is taken after power, mass and drag are in.
  if (hasOverride(overrides, 'torque') && spec.T > 0) {
    lab.torqueScale = overrides.torque / spec.T;
    spec = config.applyBuildToSpec(baseVehicle, stats, lab);
  }
  if (hasOverride(overrides, 'lift')) {
    spec.liftFactor = overrides.lift;
    spec.liftArmor = clamp(overrides.lift * 0.78, 0, 0.92);
  }
  return { stats, spec, baseStats, baseSpec };
}

/**
 * Read-only figures worked out from a spec with the shared functions (the same ones the racer
 * step, the AI and the garage use). Rows: { key, label, value, unit, fmt, help }.
 */
export function derivedRows(mods, spec, stats, readout) {
  const P = mods.physics;
  const mph = mods.config.SPEED_TO_MPH;
  const lift = clamp(spec.liftFactor ?? 0.5, 0, P.LIFT_FACTOR_MAX);
  const travel = P.mechOf(spec, 'travel');
  const wear = clamp(spec.wearArmor ?? 0, 0, 0.7);
  const v60 = 60 / mph;
  const medBoulder = 0.35 + 1.7 * 1.0 ** 2.35;
  const infMph = (v) => (Number.isFinite(v) ? `${Math.round(v)} mph` : 'never leaves');
  return [
    { key: 'top', label: 'Top speed (geared)', value: `${readout.topSpeedMph.toFixed(1)} mph`, help: 'Flat-pavement equilibrium the gearbox can hold.' },
    { key: 'launch', label: 'Launch', value: `${readout.launchAccel.toFixed(0)} wu/s²`, help: '1st-gear pull, capped by what the driven tyres put down.' },
    { key: 'climb', label: 'Max climb paved / dirt / mud', value: `${pct(readout.climb.paved)} / ${pct(readout.climb.dirt)} / ${pct(readout.climb.mud)}` },
    { key: 'cruise', label: 'Cruise paved / dirt / mud', value: `${Math.round(readout.sustainedMph.paved)} / ${Math.round(readout.sustainedMph.dirt)} / ${Math.round(readout.sustainedMph.mud)} mph` },
    { key: 'brake', label: 'Brake decel @60 mph / @top', value: `${readout.brakeDecel.at60Mph.toFixed(0)} / ${readout.brakeDecel.atTop.toFixed(0)} wu/s²` },
    { key: 'crest', label: 'Crest hold R150 / R400', value: `${infMph(readout.crestHoldMph[150])} / ${infMph(readout.crestHoldMph[400])}`, help: 'Highest speed the car stays planted over a crest of that radius.' },
    { key: 'safeLand', label: 'Safe landing speed', value: `${P.landingSafeSpeed(lift, travel).toFixed(0)} wu/s`, help: 'Normal impact speed absorbed with no damage (45 + 20 x Lift + travel).' },
    { key: 'bottom', label: 'Bottom-out capacity', value: `${(P.bottomOutCapacity(lift) / P.GRAVITY).toFixed(2)} g`, help: 'Suspension compression before bottom-out damage.' },
    { key: 'belly', label: 'Belly clearance', value: `${P.bellyClearance(lift).toFixed(2)} wu`, help: 'Crest hump the belly clears before scraping.' },
    { key: 'absorb', label: 'Rough absorption', value: `${P.roughAbsorb(lift).toFixed(2)} wu`, help: 'Terrain roughness amplitude soaked up with no damage.' },
    { key: 'face', label: 'Steepest face it drives up', value: pct(P.faceClimbSlope(lift)), help: 'Steeper ground is a face: the car stops and takes flank damage.' },
    { key: 'boost', label: 'Boost drain', value: `${(P.MANUAL_BOOST_WEAR_RATE * (1 - wear)).toFixed(1)} integrity/s`, help: 'Manual boost burns integrity (x3 power while held). Cuts out at 8 integrity.' },
    { key: 'drift', label: 'Drift wear @ 60 mph', value: `${P.computeDriftWearRate(spec.weightFactor, v60, wear).toFixed(1)} integrity/s` },
    { key: 'boulder', label: 'Medium boulder @ 60 mph', value: `${P.boulderImpactDamage(spec, medBoulder, v60).toFixed(1)} damage` },
    { key: 'weight', label: 'Weight / limit', value: `${Math.round(stats.totalWeight)} / ${Math.round(stats.maxWeight)} lb`, warn: stats.isOverweight },
    { key: 'drive', label: 'Drivetrain / gearbox', value: `${spec.drivetrainMode} / ${spec.transmissionMode} ${spec.maxGears}-spd` },
  ];
}
