// Rig parameters for the physics-return branch. Overrides write into computeBuildStats
// or applyBuildToSpec's lab scales, then the same spec the racer uses is solved again.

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

export const RIG_PARAMS = [
  { key: 'power', group: 'drive', label: 'Engine power', unit: 'x', via: 'lab', read: (s) => s.P ?? s.enginePower,
    range: (b) => [Math.max(0.2, b * 0.4), b * 2.2], step: 0.01, fmt: fx(2),
    help: 'Engine power factor. Sets rated top speed.' },
  { key: 'torque', group: 'drive', label: 'Torque', unit: 'x', via: 'lab', read: (s) => s.T ?? s.torqueFlat,
    range: (b) => [Math.max(0.2, b * 0.4), b * 2.2], step: 0.01, fmt: fx(2),
    help: 'Low-speed pull off the line and up hills.' },
  { key: 'mass', group: 'drive', label: 'Mass', unit: 'x 4600 lb', via: 'lab', read: (s) => s.mass ?? s.weightFactor, better: 'lower',
    range: () => [0.3, 2.2], step: 0.01, fmt: (v) => `${v.toFixed(2)} (${Math.round(v * 4600)} lb)`,
    help: 'Weight factor. Heavier cars launch slower and take more wall damage.' },
  { key: 'lift', group: 'chassis', label: 'Lift (ride height)', unit: '', via: 'spec',
    read: (s) => s.liftFactor, range: () => [0, 1.15], step: 0.01, fmt: fx(2),
    help: 'Ride height. Higher lift keeps more pace on dirt and rocks.' },
  { key: 'downforce', group: 'chassis', label: 'Downforce', unit: '', via: 'spec',
    read: (s) => s.downforce ?? 0, range: () => [0, 0.5], step: 0.01, fmt: fx(2),
    help: 'Holds the car on crests. Spoilers and skirts raise this.' },
  { key: 'handling', group: 'grip', label: 'Handling', unit: 'norm', via: 'stats', field: 'handlingNorm',
    read: (s, st) => st.handlingNorm ?? s.handlingFactor, range: () => [0.02, 1.14], step: 0.01, fmt: fx(2),
    help: 'Pavement and Dirt Track turning.' },
  { key: 'traction', group: 'grip', label: 'Traction', unit: 'norm', via: 'stats', field: 'tractionNorm',
    read: (s, st) => st.tractionNorm ?? s.tractionNorm ?? 0.5, range: () => [0.02, 1.14], step: 0.01, fmt: fx(2),
    help: 'Off-road turning on dirt, rocks, mud, ice and snow.' },
  { key: 'frontBrake', group: 'brakes', label: 'Front brake', unit: 'x', via: 'stats', field: 'frontBrakeFactor',
    read: (s) => s.frontBrakeFactor, range: () => [0, 1.5], step: 0.01, fmt: fx(2),
    help: 'Service brake power. Front brakes are half as strong as the old commit.' },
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

export function deriveSpec(mods, build, overrides = null) {
  const { config, parts } = mods;
  const baseVehicle = config.VEHICLES[0];
  const baseStats = parts.computeBuildStats(build);
  const baseSpec = config.applyBuildToSpec(baseVehicle, baseStats);
  const keys = RIG_PARAMS.filter((p) => hasOverride(overrides, p.key));
  if (keys.length === 0) return { stats: baseStats, spec: baseSpec, baseStats, baseSpec };

  const stats = { ...baseStats };
  for (const p of keys) {
    if (p.via === 'stats') stats[p.field] = overrides[p.key];
  }
  const lab = {};
  if (hasOverride(overrides, 'power') && baseSpec.P > 0) lab.powerScale = overrides.power / baseSpec.P;
  if (hasOverride(overrides, 'torque') && baseSpec.T !== 0) lab.torqueScale = overrides.torque / baseSpec.T;
  if (hasOverride(overrides, 'mass') && baseSpec.mass > 0) lab.massScale = overrides.mass / baseSpec.mass;
  let spec = config.applyBuildToSpec(baseVehicle, stats, Object.keys(lab).length ? lab : null);
  if (hasOverride(overrides, 'lift')) {
    spec.liftFactor = overrides.lift;
    spec.liftArmor = clamp(overrides.lift * 0.78, 0, 0.92);
  }
  if (hasOverride(overrides, 'downforce')) spec.downforce = overrides.downforce;
  return { stats, spec, baseStats, baseSpec };
}

export function derivedRows(mods, spec, stats, readout) {
  const P = mods.physics;
  const mph = mods.config.SPEED_TO_MPH;
  const lift = clamp(spec.liftFactor ?? 0.5, 0, P.LIFT_FACTOR_MAX);
  const wear = clamp(spec.wearArmor ?? 0, 0, 0.7);
  const v60 = 60 / mph;
  const medBoulder = 0.35 + 1.7 * 1.0 ** 2.35;
  return [
    { key: 'top', label: 'Top speed', value: `${readout.topSpeedMph.toFixed(1)} mph`, help: 'Rated top speed from power and weight.' },
    { key: 'launch', label: 'Launch', value: `${readout.launchAccel.toFixed(0)} wu/s²`, help: '1st-gear pull from power, torque and weight.' },
    { key: 'handling', label: 'Handling / Traction', value: `${(spec.handlingFactor ?? 1).toFixed(2)} / ${(spec.tractionFactor ?? 1).toFixed(2)}` },
    { key: 'brake', label: 'Brake decel @60 mph / @top', value: `${readout.brakeDecel.at60Mph.toFixed(0)} / ${readout.brakeDecel.atTop.toFixed(0)} wu/s²` },
    { key: 'safeLand', label: 'Safe landing speed', value: `${P.landingSafeSpeed(lift).toFixed(0)} wu/s`, help: 'Normal impact speed absorbed with no damage (45 + 20 x Lift).' },
    { key: 'boost', label: 'Boost drain', value: `${(P.MANUAL_BOOST_WEAR_RATE * (1 - wear) * (spec.weightFactor ?? 1)).toFixed(1)} integrity/s` },
    { key: 'drift', label: 'Drift wear @ 60 mph', value: `${P.computeDriftWearRate(spec.weightFactor, v60, wear).toFixed(1)} integrity/s` },
    { key: 'boulder', label: 'Medium boulder @ 60 mph', value: `${P.boulderImpactDamage(spec, medBoulder, v60).toFixed(1)} damage` },
    { key: 'weight', label: 'Weight / limit', value: `${Math.round(stats.totalWeight)} / ${Math.round(stats.maxWeight)} lb`, warn: stats.isOverweight },
    { key: 'drive', label: 'Drivetrain / gearbox', value: `${spec.drivetrainMode} / ${spec.transmissionMode} ${spec.maxGears}-spd` },
  ];
}
