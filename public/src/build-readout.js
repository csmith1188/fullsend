// Build readout for Garage Studio, Balance Sim and Rig Lab on the physics-return branch.
// Numbers come from computeBuildStats + applyBuildToSpec, the same path a racer uses.

import { SPEED_TO_MPH, VEHICLES, applyBuildToSpec } from './config.js';
import { computeBuildStats } from './parts-data.js';
import { estimateBrakingDecel, landingSafeSpeed, GRAVITY } from './physics.js';

export function crestHoldSpeed(spec, radius) {
  const R = Math.max(1, radius || 150);
  const df = Math.max(0, spec?.downforce ?? 0);
  return Math.sqrt(GRAVITY * (1 + df) * R);
}

function resolve(buildOrStats, specMaybe) {
  if (specMaybe) return { stats: buildOrStats, spec: specMaybe };
  if (buildOrStats && buildOrStats.handlingNorm != null && buildOrStats.totals) {
    const stats = buildOrStats;
    return { stats, spec: applyBuildToSpec(VEHICLES[0], stats) };
  }
  const stats = computeBuildStats(buildOrStats);
  return { stats, spec: applyBuildToSpec(VEHICLES[0], stats) };
}

export function buildReadout(buildOrStats, specMaybe = null) {
  const { stats, spec } = resolve(buildOrStats, specMaybe);
  const top = spec.topSpeed || 0;
  const mph = top * SPEED_TO_MPH;
  const brake60 = estimateBrakingDecel(spec, 60 / SPEED_TO_MPH);
  const brakeTop = estimateBrakingDecel(spec, top);
  return {
    stats,
    spec,
    mass: spec.mass ?? spec.weightFactor ?? 1,
    power: spec.P ?? spec.enginePower ?? 1,
    torque: spec.T ?? spec.torqueFlat ?? 1,
    cda: spec.cda ?? 1,
    downforce: spec.downforce ?? 0,
    downforceLoadAtTop: 0,
    launchAccel: spec.accel || 0,
    launch: spec.accel || 0,
    topSpeedMph: mph,
    weight: stats.totalWeight,
    grip: {
      paved: spec.handlingFactor ?? 1,
      dirt: spec.tractionFactor ?? 1,
      mud: spec.tractionFactor ?? 1,
    },
    climb: { paved: 0.42, dirt: 0.36, mud: 0.30 },
    sustainedMph: {
      paved: mph,
      dirt: mph * 0.62,
      mud: mph * 0.48,
    },
    brakeDecel: { at60Mph: brake60, atTop: brakeTop },
    crestHoldMph: { 150: Infinity, 400: Infinity },
    landingSafeSpeed: landingSafeSpeed(spec.liftFactor),
    mech: [],
  };
}

export function readoutRows(buildOrReadout) {
  const r = buildOrReadout && buildOrReadout.topSpeedMph != null
    ? buildOrReadout
    : buildReadout(buildOrReadout);
  return [
    ['Top speed', `${r.topSpeedMph.toFixed(1)} MPH`],
    ['Launch', `${r.launchAccel.toFixed(1)}`],
    ['Weight', `${Math.round(r.weight)} lb`],
    ['Handling', `${((r.spec.handlingFactor ?? 1) * 100).toFixed(0)}%`],
    ['Traction', `${((r.spec.tractionFactor ?? 1) * 100).toFixed(0)}%`],
  ];
}

export function buildLegalityProblems(build) {
  const stats = computeBuildStats(build);
  const problems = [];
  if (stats.missingRequired?.length) problems.push(`Missing ${stats.missingRequired.join(', ')}`);
  if (stats.isOverweight) problems.push(`Overweight (${Math.round(stats.totalWeight)} / ${Math.round(stats.maxWeight)} lb)`);
  return problems;
}
