// Build readout: what a build physically is and does, answered with the same functions the racer
// step, the AI planner and the garage use (physics v5). Read-only and isomorphic: Garage Studio,
// the Balance Simulator and the tools display these numbers; nothing in the simulation reads them,
// so this module is not part of the compat hash.

import { SPEED_TO_MPH, VEHICLES, applyBuildToSpec } from './config.js';
import { SURFACE_TYPES } from './track-data.js';
import {
  CHASSIS_CATALOG,
  PARTS_CATALOG,
  computeBuildStats,
  checkBuildClassEligibility,
  checkPartRequirements,
  getAllInstalledParts,
  getInstalledPartsForSlot,
  buildOptionSlotCount,
} from './parts-data.js';
import { sortSlotLabels } from './part-order.js';
import {
  GRAVITY,
  RATED_REF_SPEED,
  MASS_MIN,
  MASS_MAX,
  LIFT_FACTOR_MAX,
  STAT_SOFT_FLOOR,
  STAT_SOFT_CEILING,
  MECH_FIELDS,
  mechDiff,
  mechOf,
  mechGripFor,
  gearedTopSpeed,
  landingSafeSpeed,
  estimateBrakingDecel,
} from './physics.js';
import { maxClimbGrade, sustainedSpeed } from './sim/route-model.js';

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

/** Crest radii (wu) the readout reports hold speeds for: a sharp hump and a long rise. */
export const READOUT_CREST_RADII = Object.freeze([150, 400]);

/**
 * Highest speed (wu/s) a grounded car stays on a convex crest of `radius` wu. It leaves once the
 * crest's centripetal need v^2/R exceeds the downward pull, which is gravity plus downforce
 * (contactGravity: g * (1 + downforce * (v / RATED_REF_SPEED)^2 / mass)). Infinity when enough
 * downforce keeps the car down at any speed.
 */
export function crestHoldSpeed(spec, radius) {
  const mass = clamp(spec?.mass ?? 1, MASS_MIN, MASS_MAX);
  const k = (GRAVITY * mechOf(spec, 'downforce')) / (RATED_REF_SPEED * RATED_REF_SPEED * mass);
  const denom = 1 / Math.max(1e-6, radius) - k;
  return denom > 0 ? Math.sqrt(GRAVITY / denom) : Infinity;
}

/** Extra tyre load (fraction of the car's weight) from downforce at `speed`. */
export function downforceLoadAt(spec, speed) {
  const mass = clamp(spec?.mass ?? 1, MASS_MIN, MASS_MAX);
  return mechOf(spec, 'downforce') * (speed / RATED_REF_SPEED) ** 2 / mass;
}

/** Mech profile fields that differ from neutral, with their labels: [{ field, label, value }]. */
export function mechReadout(profile) {
  return Object.entries(mechDiff(profile)).map(([field, value]) => ({
    field,
    label: MECH_FIELDS[field]?.label || field,
    value,
  }));
}

/**
 * Everything a build designer needs to compare builds under physics v5.
 *   stats  computeBuildStats(build)
 *   spec   applyBuildToSpec(VEHICLES[0], stats)
 * Speeds are wu/s unless the key ends in Mph; grades are rise/run.
 */
export function buildReadout(stats, spec) {
  const top = spec.gearedTopSpeed ?? gearedTopSpeed(spec);
  const lift = clamp(spec.liftFactor ?? 0.5, 0, LIFT_FACTOR_MAX);
  const travel = mechOf(spec, 'travel');
  const surfaces = {
    paved: SURFACE_TYPES.PAVEMENT,
    dirt: SURFACE_TYPES.DIRT,
    mud: SURFACE_TYPES.MUD,
  };
  const climb = {};
  const sustainedMph = {};
  for (const [key, surf] of Object.entries(surfaces)) {
    climb[key] = maxClimbGrade(spec, surf);
    sustainedMph[key] = sustainedSpeed(spec, surf, 0, { liftFactor: lift }) * SPEED_TO_MPH;
  }
  // Tire tread times driveline, per ground the treads are specialized for.
  const grip = {
    paved: mechGripFor(spec, SURFACE_TYPES.PAVEMENT),
    wet: mechGripFor(spec, SURFACE_TYPES.PAVEMENT, true),
    track: mechGripFor(spec, SURFACE_TYPES.DIRT_TRACK),
    dirt: mechGripFor(spec, SURFACE_TYPES.DIRT),
    grass: mechGripFor(spec, SURFACE_TYPES.GRASS),
    mud: mechGripFor(spec, SURFACE_TYPES.MUD),
    rocks: mechGripFor(spec, SURFACE_TYPES.ROCKS),
    ice: mechGripFor(spec, SURFACE_TYPES.ICE),
  };
  const crestHoldMph = {};
  for (const r of READOUT_CREST_RADII) {
    const v = crestHoldSpeed(spec, r);
    crestHoldMph[r] = Number.isFinite(v) ? v * SPEED_TO_MPH : Infinity;
  }
  return {
    topSpeedMph: top * SPEED_TO_MPH,
    ratedSpeedMph: (spec.topSpeed ?? top) * SPEED_TO_MPH,
    launchAccel: spec.accel,
    weightLb: stats.totalWeight,
    maxWeightLb: stats.maxWeight,
    mass: spec.mass,
    power: spec.P,
    torque: spec.T,
    torqueHigh: spec.Thigh,
    cda: spec.cda,
    downforce: mechOf(spec, 'downforce'),
    downforceLoadAtTop: downforceLoadAt(spec, top),
    grip,
    climb,
    sustainedMph,
    brakeDecel: {
      at60Mph: estimateBrakingDecel(spec, 60 / SPEED_TO_MPH),
      atTop: estimateBrakingDecel(spec, top),
    },
    crestHoldMph,
    landingSafeSpeed: landingSafeSpeed(lift, travel),
    travel,
    damping: mechOf(spec, 'damping'),
    skid: mechOf(spec, 'skid'),
    yawRamp: mechOf(spec, 'yawRamp'),
    engineBrake: mechOf(spec, 'engineBrake'),
    handlingFactor: spec.handlingFactor,
    liftFactor: lift,
    yawResponse: spec.yawResponse ?? 1,
    chassis: stats.chassisPhysical || null,
    mech: mechReadout(stats.mech),
    statDetails: stats.statDetails || null,
  };
}

/** Short display rows [label, value] for a readout (shared by the tool UIs). */
export function readoutRows(ro) {
  const pct = (v) => `${Math.round(v * 100)}%`;
  const mph = (v) => (Number.isFinite(v) ? `${Math.round(v)}` : 'never');
  const rows = [
    ['Top Speed (geared)', `${ro.topSpeedMph.toFixed(1)} MPH`],
    ['Launch', `${ro.launchAccel.toFixed(1)} u/s²`],
    ['Mass / P / T', `${ro.mass.toFixed(2)} / ${ro.power.toFixed(0)} / ${ro.torque.toFixed(0)}`],
    ['CdA / Downforce', `${ro.cda.toFixed(2)} / ${ro.downforce > 0 ? `+${pct(ro.downforceLoadAtTop)} grip @ top` : 'none'}`],
    ['Grip Dry / Wet / Track', `${ro.grip.paved.toFixed(2)} / ${ro.grip.wet.toFixed(2)} / ${ro.grip.track.toFixed(2)}`],
    ['Grip Dirt / Grass / Mud', `${ro.grip.dirt.toFixed(2)} / ${ro.grip.grass.toFixed(2)} / ${ro.grip.mud.toFixed(2)}`],
    ['Grip Rocks / Ice', `${ro.grip.rocks.toFixed(2)} / ${ro.grip.ice.toFixed(2)}`],
    ['Cruise Paved / Dirt / Mud', `${mph(ro.sustainedMph.paved)} / ${mph(ro.sustainedMph.dirt)} / ${mph(ro.sustainedMph.mud)} MPH`],
    ['Climb Paved / Dirt / Mud', `${pct(ro.climb.paved)} / ${pct(ro.climb.dirt)} / ${pct(ro.climb.mud)}`],
    ['Brake @60 / @top', `${ro.brakeDecel.at60Mph.toFixed(0)} / ${ro.brakeDecel.atTop.toFixed(0)} u/s²`],
    [`Crest Hold R${READOUT_CREST_RADII.join(' / R')}`, `${READOUT_CREST_RADII.map((r) => mph(ro.crestHoldMph[r])).join(' / ')} MPH`],
    ['Safe Landing', `${ro.landingSafeSpeed.toFixed(0)} u/s (travel ${ro.travel >= 0 ? '+' : ''}${ro.travel.toFixed(0)})`],
  ];
  return rows;
}

/**
 * Why a build would not be legal to ship as a template (the shipped stock / max / min builds), or []
 * when it is: race-ready, within its chassis weight limit, eligible for the class its quality
 * implies, within its chassis's option slots (no duplicates, one trailer), every part's requirements met, stats inside the soft caps, and a finite physics spec.
 * tools/test-build-legality.mjs, Garage Studio's template editor and its save check all use this.
 */
export function buildLegalityProblems(build, classId = 'STANDARD') {
  const problems = [];
  if (!CHASSIS_CATALOG[build?.chassisId]) return [`unknown chassis ${build?.chassisId}`];
  const st = computeBuildStats(build);
  if (!st.isRaceReady) problems.push(`not race-ready (missing ${sortSlotLabels(st.missingRequired).join(', ')})`);
  if (st.isOverweight) problems.push(`overweight ${st.totalWeight} / ${st.maxWeight} lb`);
  const options = getInstalledPartsForSlot(build, 'options');
  const optionSlots = buildOptionSlotCount(build);
  if (options.length > optionSlots) problems.push(`${options.length} options in ${optionSlots} option slots`);
  if (new Set(options.map((o) => o.partId)).size < options.length) problems.push('duplicate options');
  if (options.filter((o) => PARTS_CATALOG[o.partId]?.capabilities?.trailer).length > 1) problems.push('more than one trailer');
  const elig = checkBuildClassEligibility(build, classId);
  if (!elig.eligible) problems.push(`${elig.violatingCount} part(s) above class ${classId}`);
  for (const inst of getAllInstalledParts(build)) {
    const def = PARTS_CATALOG[inst.partId];
    if (!def) { problems.push(`unknown part ${inst.partId}`); continue; }
    const req = checkPartRequirements(def, build, inst.quality);
    if (req && req.ok === false) problems.push(`${inst.partId}: ${req.reason || 'requirements not met'}`);
  }
  for (const k of ['handlingNorm', 'liftNorm', 'powerNorm', 'torqueNorm']) {
    if (!(st[k] > STAT_SOFT_FLOOR && st[k] < STAT_SOFT_CEILING)) problems.push(`${k} ${st[k]} outside the soft caps`);
  }
  const spec = applyBuildToSpec(VEHICLES[0], st);
  for (const k of ['P', 'T', 'Thigh', 'mass', 'cda', 'topSpeed', 'accel', 'handling', 'handlingFactor', 'liftFactor']) {
    if (!(Number.isFinite(spec[k]) && spec[k] > 0)) problems.push(`spec.${k} = ${spec[k]}`);
  }
  if (!(spec.liftFactor < LIFT_FACTOR_MAX)) problems.push(`liftFactor ${spec.liftFactor} at the sanity bound`);
  return problems;
}
