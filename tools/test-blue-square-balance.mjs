// Headless balance test for 4 vehicle build archetypes across all 5 Blue Square Cup maps.
// Uses the exact runtime Track, Parts/Build calculator, Physics, and AI modules.

import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { fileURLToPath } from 'url';

import { VEHICLES, applyBuildToSpec, SPEED_TO_MPH } from '../public/src/config.js';
import { getMapsByCup, MAX_TERRAIN_HEIGHT, SURFACE_TYPES } from '../public/src/track-data.js';
import { Track } from '../public/src/track.js';
import { computeBuildStats } from '../public/src/parts-data.js';
import { createRacer, stepRacerPhysics, MANUAL_BOOST_WEAR_RATE } from '../public/src/physics.js';
import { initAIProfile, computeAIInput } from '../public/src/ai.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '../public');

// Minimal spec-compliant PNG decoder (supports 8-bit RGB/RGBA/Grayscale, all 5 PNG filter types)
function decodePNG(filePath) {
  const buf = fs.readFileSync(filePath);
  let off = 8; // skip PNG signature
  let width = 0;
  let height = 0;
  let bitDepth = 8;
  let colorType = 6;
  const idatChunks = [];

  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('ascii', off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    off += 12 + len;

    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === 'IDAT') {
      idatChunks.push(data);
    } else if (type === 'IEND') {
      break;
    }
  }

  if (bitDepth !== 8) throw new Error(`Unsupported PNG bitDepth ${bitDepth} in ${filePath}`);
  const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 0 ? 1 : colorType === 4 ? 2 : 0;
  if (!bpp) throw new Error(`Unsupported PNG colorType ${colorType} in ${filePath}`);

  const raw = zlib.inflateSync(Buffer.concat(idatChunks));
  const stride = width * bpp;
  const recon = Buffer.alloc(height * stride);

  function paeth(a, b, c) {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  }

  let inPos = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[inPos++];
    const rowStart = y * stride;
    const prevRow = (y - 1) * stride;
    for (let x = 0; x < stride; x++) {
      const xVal = raw[inPos++];
      const a = x >= bpp ? recon[rowStart + x - bpp] : 0;
      const b = y > 0 ? recon[prevRow + x] : 0;
      const c = (x >= bpp && y > 0) ? recon[prevRow + x - bpp] : 0;
      let val = xVal;
      if (filter === 1) val = (xVal + a) & 0xff;
      else if (filter === 2) val = (xVal + b) & 0xff;
      else if (filter === 3) val = (xVal + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) val = (xVal + paeth(a, b, c)) & 0xff;
      recon[rowStart + x] = val;
    }
  }

  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const s = i * bpp;
    const d = i * 4;
    if (colorType === 6) {
      rgba[d] = recon[s];
      rgba[d + 1] = recon[s + 1];
      rgba[d + 2] = recon[s + 2];
      rgba[d + 3] = recon[s + 3];
    } else if (colorType === 2) {
      rgba[d] = recon[s];
      rgba[d + 1] = recon[s + 1];
      rgba[d + 2] = recon[s + 2];
      rgba[d + 3] = 255;
    } else {
      rgba[d] = recon[s];
      rgba[d + 1] = recon[s];
      rgba[d + 2] = recon[s];
      rgba[d + 3] = 255;
    }
  }
  return { width, height, data: rgba };
}

function loadTrack(mapDef) {
  const surfPath = path.join(PUBLIC_DIR, mapDef.assets.surface);
  const heightPath = path.join(PUBLIC_DIR, mapDef.assets.height);
  const trackSurface = decodePNG(surfPath);
  const trackHeightRaw = decodePNG(heightPath);

  const totalPx = trackHeightRaw.width * trackHeightRaw.height;
  const heightValues = new Float32Array(totalPx);
  const maxHeight = mapDef.maxHeight || MAX_TERRAIN_HEIGHT;
  const scale = maxHeight / 255;
  for (let i = 0; i < totalPx; i++) {
    heightValues[i] = trackHeightRaw.data[i * 4] * scale;
  }
  const trackHeight = {
    width: trackHeightRaw.width,
    height: trackHeightRaw.height,
    maxHeight,
    values: heightValues,
  };
  return new Track(trackSurface, trackHeight, mapDef);
}

function makePart(partId, quality = 'STANDARD') {
  return { partId, quality, broken: false };
}

// 4 Distinct Build Archetypes across the spectrum
const TEST_BUILDS = [
  {
    label: '1. STREET CAR',
    desc: 'Fast, high-handling street car (low lift, tight weight budget)',
    chassisId: 'cars',
    chassisQuality: 'STANDARD',
    parts: {
      frontSuspension: makePart('front_coilovers'),
      rearSuspension: makePart('rear_coilovers'),
      frontAxle: makePart('front_axle_independent'),
      rearAxle: makePart('rear_axle_independent'),
      frontBrakes: makePart('front_brakes_disc'),
      rearBrakes: makePart('rear_brakes_disc'),
      steering: makePart('steering_rack'),
      engine: makePart('engine_light'),
      tires: makePart('tires_28'),
      transmission: makePart('trans_auto_high'),
      drivetrain: makePart('drivetrain_rwd'),
      options: [makePart('opt_sway_bars'), makePart('opt_turbo'), makePart('opt_intake')],
    },
  },
  {
    label: '2. RALLY COMPACT',
    desc: 'Fast agile rally 2-door (light offroad)',
    chassisId: 'compact_2dr',
    chassisQuality: 'STANDARD',
    parts: {
      frontSuspension: makePart('front_spring_shocks'),
      rearSuspension: makePart('rear_spring_shocks'),
      frontAxle: makePart('front_axle_independent'),
      rearAxle: makePart('rear_axle_straight'),
      frontBrakes: makePart('front_brakes_disc'),
      rearBrakes: makePart('rear_brakes_drum'),
      steering: makePart('steering_rack'),
      engine: makePart('engine_medium'),
      tires: makePart('tires_32'),
      transmission: makePart('trans_auto_med'),
      drivetrain: makePart('drivetrain_awd'),
      options: [makePart('opt_sye'), makePart('opt_skid_plate'), makePart('opt_supercharger')],
    },
  },
  {
    label: '3. TRAIL SUV',
    desc: 'High-power V8 4-door all-terrain SUV',
    chassisId: 'suv_4dr',
    chassisQuality: 'STANDARD',
    parts: {
      frontSuspension: makePart('front_bypass'),
      rearSuspension: makePart('rear_spring_shocks'),
      frontAxle: makePart('front_axle_straight'),
      rearAxle: makePart('rear_axle_straight'),
      frontBrakes: makePart('front_brakes_disc'),
      rearBrakes: makePart('rear_brakes_drum'),
      steering: makePart('steering_pitman'),
      engine: makePart('engine_v8'),
      tires: makePart('tires_32'),
      transmission: makePart('trans_auto_med'),
      drivetrain: makePart('drivetrain_4wd_select'),
      options: [makePart('opt_long_arms'), makePart('opt_roll_cage'), makePart('opt_sliders')],
    },
  },
  {
    label: '4. LIFTED TRUCK',
    desc: 'Heavy-torque armored diesel crawler truck',
    chassisId: 'truck',
    chassisQuality: 'STANDARD',
    parts: {
      frontSuspension: makePart('front_leaf'),
      rearSuspension: makePart('rear_leaf'),
      frontAxle: makePart('front_axle_heavy'),
      rearAxle: makePart('rear_axle_heavy'),
      frontBrakes: makePart('front_brakes_drum'),
      rearBrakes: makePart('rear_brakes_drum'),
      steering: makePart('steering_hydro'),
      engine: makePart('engine_diesel'),
      tires: makePart('tires_40'),
      transmission: makePart('trans_auto_low'),
      drivetrain: makePart('drivetrain_4wd_tcase'),
      options: [
        makePart('opt_lockers'),
        makePart('opt_sliders'),
        makePart('opt_stinger'),
        makePart('opt_armor'),
        makePart('opt_supercharger'),
      ],
    },
  },
];

function simulateBuildOnMap(buildDef, track, mapDef) {
  const stats = computeBuildStats(buildDef);
  const spec = applyBuildToSpec(VEHICLES[0], stats);
  const slot = track.getStartGrid(1)[0];
  const initZ = track.getHeightAt(slot.x, slot.y);
  const racer = createRacer(spec, slot, false, 0, initZ, 'AUTO');
  initAIProfile(racer, 0);
  // Normalize AI skill to 1.0 and disable rubber-banding (player=null) for fair build comparison
  racer.ai.skill = 1.0;

  const dt = 1 / 60;
  const maxTime = 240;
  const totalLaps = mapDef.laps || 3;
  const particles = [];

  let raceTime = 0;
  let airTimeTotal = 0;
  let airEvents = 0;
  let wasAirborne = false;
  let paveSpeedSum = 0;
  let paveFrames = 0;
  let offroadSpeedSum = 0;
  let offroadFrames = 0;
  let branchFrames = 0;
  let lastProgress = 0;
  let wreckReason = '';
  let wallHits = 0;
  let prevInt = racer.integrity;
  let boostDmg = 0;
  let otherDmg = 0;
  let pitHeal = 0;

  while (raceTime < maxTime && !racer.finished && !racer.exploded) {
    lastProgress = racer.totalProgress;
    prevInt = racer.integrity;
    const prevRumble = racer.rumble;
    const input = computeAIInput(racer, track, [racer], null, dt);
    stepRacerPhysics(racer, input, track, dt, raceTime, particles, totalLaps);
    raceTime += dt;

    const dInt = racer.integrity - prevInt;
    if (dInt > 0) pitHeal += dInt;
    else if (dInt < 0) {
      const wearMit = 1 - Math.max(0, Math.min(0.70, racer.spec.wearArmor ?? 0));
      const estBoost = racer.manualBoosting ? MANUAL_BOOST_WEAR_RATE * wearMit * dt : 0;
      if (racer.manualBoosting) boostDmg += Math.min(-dInt, estBoost);
      otherDmg += Math.max(0, -dInt - estBoost);
    }
    if (racer.rumble >= 2.75 && prevRumble < 2.75) wallHits++;
    if (racer.exploded) {
      wreckReason = racer.surface === SURFACE_TYPES.OUT_OF_BOUNDS ? 'OOB' : 'INT=0';
    }

    if (racer.airborne) {
      airTimeTotal += dt;
      if (!wasAirborne) airEvents++;
    }
    wasAirborne = racer.airborne;

    if (racer.ai.activeBranchIdx >= 0) branchFrames++;
    if (racer.surface === SURFACE_TYPES.PAVEMENT || racer.surface === SURFACE_TYPES.START_FINISH) {
      paveSpeedSum += racer.speed;
      paveFrames++;
    } else if (
      racer.surface === SURFACE_TYPES.DIRT ||
      racer.surface === SURFACE_TYPES.ROCKS ||
      racer.surface === SURFACE_TYPES.OFFROAD
    ) {
      offroadSpeedSum += racer.speed;
      offroadFrames++;
    }
  }

  return {
    finished: racer.finished && !racer.exploded,
    exploded: racer.exploded,
    wreckReason,
    finishTime: racer.finished && !racer.exploded ? racer.finishTime : maxTime,
    progress: racer.exploded ? lastProgress : racer.totalProgress,
    integrity: Math.max(0, racer.integrity),
    airEvents,
    airTimeTotal,
    wallHits,
    otherDmg,
    boostDmg,
    pitHeal,
    avgPaveMph: paveFrames > 0 ? (paveSpeedSum / paveFrames) * SPEED_TO_MPH : 0,
    avgOffMph: offroadFrames > 0 ? (offroadSpeedSum / offroadFrames) * SPEED_TO_MPH : 0,
    usedBranch: branchFrames > 30,
  };
}

// 1. Print Build Stat Summary
console.log('=== BUILD ARCHETYPE SPECS ===');
console.log(
  'BUILD'.padEnd(18),
  'MPH'.padStart(5),
  'HND'.padStart(5),
  'LIFT'.padStart(5),
  'PWR'.padStart(5),
  'TRQ'.padStart(5),
  'L.ARM'.padStart(6),
  'I.ARM'.padStart(6),
  'W.ARM'.padStart(6),
  'WEIGHT'.padStart(12)
);
for (const b of TEST_BUILDS) {
  const s = computeBuildStats(b);
  const eff = applyBuildToSpec(VEHICLES[0], s);
  console.log(
    b.label.padEnd(18),
    Math.round(eff.topSpeed * SPEED_TO_MPH).toString().padStart(5),
    s.stars.handling.toFixed(1).padStart(5),
    s.stars.lift.toFixed(1).padStart(5),
    s.stars.power.toFixed(1).padStart(5),
    s.stars.torque.toFixed(1).padStart(5),
    `${Math.round(s.liftArmor * 100)}%`.padStart(6),
    `${Math.round(s.impactArmor * 100)}%`.padStart(6),
    `${Math.round(s.wearArmor * 100)}%`.padStart(6),
    `${s.totalWeight}/${s.maxWeight}${s.isOverweight ? '!' : ''}`.padStart(12)
  );
}

// 2. Run across all 5 Blue Square Cup maps
const blueMaps = getMapsByCup('blue-square');
const cupTotals = TEST_BUILDS.map(() => ({ totalTime: 0, finishes: 0, wrecks: 0, points: 0, wins: 0 }));
const CUP_PTS = [10, 6, 4, 2];

for (const mapDef of blueMaps) {
  console.log(`\n=== ${mapDef.name} (${mapDef.badge}) | par ${mapDef.parTime}s ===`);
  const track = loadTrack(mapDef);
  const results = TEST_BUILDS.map((b, idx) => ({
    idx,
    label: b.label,
    res: simulateBuildOnMap(b, track, mapDef),
  }));

  // Rank by finished + fastest time (or progress if DNF/wreck)
  const ranked = [...results].sort((a, b) => {
    if (a.res.finished !== b.res.finished) return a.res.finished ? -1 : 1;
    if (a.res.finished) return a.res.finishTime - b.res.finishTime;
    return b.res.progress - a.res.progress;
  });

  ranked.forEach((entry, rankIdx) => {
    const t = cupTotals[entry.idx];
    t.points += CUP_PTS[rankIdx] || 0;
    if (rankIdx === 0 && entry.res.finished) t.wins++;
    if (entry.res.finished) {
      t.finishes++;
      t.totalTime += entry.res.finishTime;
    } else if (entry.res.exploded) {
      t.wrecks++;
      t.totalTime += 240;
    } else {
      t.totalTime += 240;
    }
  });

  console.log(
    'RANK'.padEnd(5),
    'BUILD'.padEnd(18),
    'RESULT'.padStart(15),
    'INT%'.padStart(5),
    'DMG/BST/PIT'.padStart(13),
    'PAVE'.padStart(6),
    'OFFR'.padStart(6),
    'AIR(n/s)'.padStart(10),
    'BR'.padStart(4)
  );
  ranked.forEach((entry, rankIdx) => {
    const r = entry.res;
    const status = r.finished
      ? `${r.finishTime.toFixed(1)}s`
      : r.exploded
        ? `${r.wreckReason}@${r.progress.toFixed(2)}`
        : `DNF@${r.progress.toFixed(2)}`;
    const dmgStr = `${Math.round(r.otherDmg)}/${Math.round(r.boostDmg)}/${Math.round(r.pitHeal)}`;
    console.log(
      `#${rankIdx + 1}`.padEnd(5),
      entry.label.padEnd(18),
      status.padStart(15),
      `${Math.round(r.integrity)}%`.padStart(5),
      dmgStr.padStart(13),
      `${r.avgPaveMph.toFixed(0)}mph`.padStart(6),
      `${r.avgOffMph.toFixed(0)}mph`.padStart(6),
      `${r.airEvents}/${r.airTimeTotal.toFixed(1)}s`.padStart(10),
      (r.usedBranch ? 'YES' : 'no').padStart(4)
    );
  });
}

console.log('\n=== BLUE SQUARE CUP OVERALL STANDINGS ===');
const standings = TEST_BUILDS.map((b, idx) => ({ label: b.label, ...cupTotals[idx] }))
  .sort((a, b) => b.points - a.points || a.totalTime - b.totalTime);
for (const s of standings) {
  console.log(
    s.label.padEnd(18),
    `${s.points} pts`.padStart(8),
    `${s.wins} wins`.padStart(8),
    `${s.finishes}/${blueMaps.length} fin`.padStart(9),
    `${s.wrecks} wrk`.padStart(7),
    `total ${s.totalTime.toFixed(1)}s`.padStart(14)
  );
}
