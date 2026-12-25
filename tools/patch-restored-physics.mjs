import fs from 'node:fs';

let physics = fs.readFileSync('public/src/physics.js', 'utf8');

if (!physics.includes("from './track.js'")) {
  physics = physics.replace(
    "import { SURFACE_TYPES, SCENERY_TYPES } from './track-data.js';\n",
    "import { SURFACE_TYPES, SCENERY_TYPES } from './track-data.js';\nimport { driveSurfaceFor } from './track.js';\n",
  );
}

physics = physics.replace(
  `  const surface = track.getSurfaceAt(racer.x, racer.y);
  racer.surface = surface;
  const surfCfg = SURFACE_PHYSICS[surface] || SURFACE_PHYSICS.OFFROAD;`,
  `  const rawSurface = track.getSurfaceAt(racer.x, racer.y);
  racer.surface = rawSurface;
  // Ice / snow-storm overlays change the driven surface; getSurfaceAt stays the painted one.
  const surface = driveSurfaceFor(track, rawSurface);
  const surfCfg = SURFACE_PHYSICS[surface] || SURFACE_PHYSICS.OFFROAD;`,
);

physics = physics.replace(
  '      const brakePower = baseBrakePower * frontBrakeFactor;',
  `      // Intentional exception to the c89c504 restore: keep the overhaul weaker brakes.
      const brakePower = baseBrakePower * frontBrakeFactor * 0.5;`,
);

physics = physics.replace(
  `    const postWaterLevel = track.getWaterLevelAt ? track.getWaterLevelAt(racer.x, racer.y) : -1;
    const postSubmergedDepth = postWaterLevel >= 0 ? Math.max(0, postWaterLevel - racer.z) : 0;`,
  `    const postWaterLevel = track.getWaterLevelAt ? track.getWaterLevelAt(racer.x, racer.y) : -1;
    const postOnIce = Boolean(track.iceActive) && track.getSurfaceAt(racer.x, racer.y) === SURFACE_TYPES.WATER;
    const postSubmergedDepth = (!postOnIce && postWaterLevel >= 0) ? Math.max(0, postWaterLevel - racer.z) : 0;`,
);

if (!physics.includes('export function restingHeightAt')) {
  physics = physics.replace(
    'export function createRacer(',
    `/** Ground height used when spawning or resetting a car. */
export function restingHeightAt(track, x, y, heading = 0) {
  if (!track || typeof track.getHeightAt !== 'function') return 0;
  return track.getHeightAt(x, y);
}

export function createRacer(`,
  );
}

if (!physics.includes('export function syncRacerBrokenParts')) {
  physics = physics.replace(
    'export function handleIntegrityDepleted(',
    `export function syncRacerBrokenParts(racer, brokenUids) {
  const known = new Set(racer.brokenPartUids || []);
  if (known.size === brokenUids.length && brokenUids.every((uid) => known.has(uid))) return;
  racer.brokenPartUids = [...brokenUids];
  if (!racer.liveBuild || !racer.liveBuild.parts) return;
  const broken = new Set(brokenUids);
  for (const installed of Object.values(racer.liveBuild.parts)) {
    for (const inst of Array.isArray(installed) ? installed : [installed]) {
      if (inst && inst.uid && broken.has(inst.uid)) inst.broken = true;
    }
  }
}

export function handleIntegrityDepleted(`,
  );
}

if (!physics.includes('export function boulderImpactDamage')) {
  physics = physics.replace(
    'export function spawnTrackBoulders(',
    `export function boulderImpactDamage(spec, boulderWeight, impactSpeed) {
  const weightFactor = spec && spec.weightFactor ? spec.weightFactor : 1;
  const ratio = Math.max(0.35, Math.min(2.65, (boulderWeight || 1) / Math.max(0.35, weightFactor)));
  const armor = 1 - Math.min(0.70, spec && spec.impactArmor ? spec.impactArmor : 0);
  return Math.min(42, (6 + Math.max(0, impactSpeed) * 0.12) * ratio * armor);
}

export function spawnTrackBoulders(`,
  );
}

if (!physics.includes("from './sim/jump-predictor.js'")) {
  physics = physics.replace(
    "import { dummyColorToHex } from './dummy-cars.js';\n",
    "import { dummyColorToHex } from './dummy-cars.js';\nimport { CONTACT_DROOP, ballisticZ, sweepTouchdown, groundGradient, removeNormalVelocity, landingDamage, landingScrub, GRAVITY } from './sim/jump-predictor.js';\n",
  );
}

const oldJumpStart = '  // -------------------------------------------------------------------------\n  // Vertical Height & Airborne Mechanics (using assets/track-height.png)\n  // -------------------------------------------------------------------------';
const oldJumpEnd = '  // Grounded out-of-bounds safety check (if a car lands or rolls out of bounds, explode! Never after finishing)';
const jumpStartIdx = physics.indexOf(oldJumpStart);
const jumpEndIdx = physics.indexOf(oldJumpEnd);
if (jumpStartIdx < 0 || jumpEndIdx < 0) {
  console.error('jump markers', jumpStartIdx, jumpEndIdx);
  process.exit(1);
}

const ballisticBlock = `  // -------------------------------------------------------------------------
  // Contact, flight and landing.
  // Intentional exception to the c89c504 restore: keep the overhaul ballistic
  // jumps and swept landings (sim/jump-predictor.js), without the v5 force model.
  // -------------------------------------------------------------------------
  const newGroundZ = track.getHeightAt(racer.x, racer.y);
  racer.groundZ = newGroundZ;

  if (!racer.airborne) {
    const vzBall = racer.vz - GRAVITY * dt;
    const zBall = racer.z + racer.vz * dt - 0.5 * GRAVITY * dt * dt;
    if (zBall <= newGroundZ) {
      racer.z = newGroundZ;
      racer.vz = 0;
    } else {
      racer.vz = vzBall;
      racer.z = zBall;
      if (racer.z - newGroundZ > CONTACT_DROOP) {
        racer.airborne = true;
        racer.airTime = 0;
      }
    }
  } else {
    racer.airTime += dt;
    const zStart = racer.z;
    const xStart = racer.x;
    const yStart = racer.y;
    racer.z = ballisticZ(racer.z, racer.vz, dt);
    racer.vz -= GRAVITY * dt;

    const hit = sweepTouchdown(track, xStart, yStart, zStart, racer.x, racer.y, racer.z);
    if (hit) {
      const landedAirTime = racer.airTime;
      racer.x = hit.x;
      racer.y = hit.y;
      const landZ = restingHeightAt(track, hit.x, hit.y, racer.heading);
      racer.z = landZ;
      racer.groundZ = landZ;
      racer.airborne = false;
      racer.airTime = 0;

      const grad = groundGradient(track, hit.x, hit.y, {});
      const landVel = { vx: racer.vx, vy: racer.vy, vz: racer.vz };
      const impactV = removeNormalVelocity(landVel, grad.hx, grad.hy);
      const scrub = landingScrub(impactV, liftFactor);
      racer.vx = landVel.vx * (1 - scrub);
      racer.vy = landVel.vy * (1 - scrub);
      racer.vz = landVel.vz;
      racer.speed = Math.hypot(racer.vx, racer.vy);

      const landedSurf = track.getSurfaceAt(racer.x, racer.y);
      if (landedSurf === SURFACE_TYPES.OUT_OF_BOUNDS) {
        racer.surface = landedSurf;
        if (!racer.finished) {
          explodeRacer(racer, particles, DNF_REASONS.OOB);
          return;
        }
        racer.vx *= 0.5;
        racer.vy *= 0.5;
      }

      const impactDmg = landingDamage(impactV, liftFactor, impactMitigation);
      if (impactDmg > 0 && !racer.finished) {
        applyIntegrityDamage(impactDmg, DNF_REASONS.IMPACT);
        racer.rumble = Math.max(racer.rumble, Math.min(4.2, 1.8 + impactDmg * 0.16));
        if (racer.integrity < 0) {
          if (handleIntegrityDepleted(racer, particles, fatalDamageReason || DNF_REASONS.IMPACT)) {
            return;
          }
        }
      }

      if (landedAirTime > 0.18) {
        racer.rumble = Math.min(2.2, 0.8 + landedAirTime * 1.4);
        const puffColor = surface === SURFACE_TYPES.DIRT_TRACK
          ? '#a86d3b'
          : (surface === SURFACE_TYPES.DIRT || surface === SURFACE_TYPES.ROCKS || surface === SURFACE_TYPES.OFFROAD)
            ? '#e0a96d'
            : '#d8eeff';
        for (let k = 0; k < 6; k++) {
          const ang = (k / 6) * Math.PI * 2;
          spawnParticle(
            particles,
            racer.x + Math.cos(ang) * 4,
            racer.y + Math.sin(ang) * 4,
            racer.z + 1.5,
            Math.cos(ang) * 24,
            Math.sin(ang) * 24,
            8 + Math.random() * 6,
            3.2,
            puffColor,
            0.34
          );
        }
      }
    }
  }

`;

physics = physics.slice(0, jumpStartIdx) + ballisticBlock + physics.slice(jumpEndIdx);
fs.writeFileSync('public/src/physics.js', physics);
console.log('patched', {
  drive: physics.includes('driveSurfaceFor'),
  brakes: physics.includes('frontBrakeFactor * 0.5'),
  jumps: physics.includes('sweepTouchdown'),
  ice: physics.includes('postOnIce'),
});
