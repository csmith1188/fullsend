// One-shot writer for the physics-return Phase 4 parts catalog.
// Run: node tools/generate-phase4-parts.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const partsRoot = path.join(root, 'public', 'src', 'parts');

function writePart(rel, def) {
  const file = path.join(partsRoot, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(def, null, 2)}\n`);
}

function writeJs(rel, source) {
  const file = path.join(partsRoot, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, source);
}

const engines = [
  ['engine_i4_hp', 'Inline-4 High-Power', 520, 270, 1, { power: 8, torque: 2, handling: 1 }],
  ['engine_i4_ht', 'Inline-4 High-Torque', 540, 290, 1, { power: 3, torque: 7 }],
  ['engine_i4_perf', 'Inline-4 Performance', 980, 330, 2, { power: 8, torque: 7 }],
  ['engine_v6_hp', 'V6 High-Power', 780, 370, 2, { power: 11, torque: 4 }],
  ['engine_v6_ht', 'V6 High-Torque', 800, 390, 2, { power: 5, torque: 10 }],
  ['engine_v6_perf', 'V6 Performance', 1280, 440, 3, { power: 11, torque: 10 }],
  ['engine_v8_hp', 'V8 High-Power', 1100, 510, 2, { power: 14, torque: 6, handling: -1 }],
  ['engine_v8_ht', 'V8 High-Torque', 1140, 540, 2, { power: 7, torque: 13, handling: -1 }],
  ['engine_v8_perf', 'V8 Performance', 1680, 590, 3, { power: 14, torque: 13, handling: -1 }],
  ['engine_diesel_hp', 'Diesel High-Power', 980, 550, 2, { power: 9, torque: 8 }],
  ['engine_diesel_ht', 'Diesel High-Torque', 1020, 590, 2, { power: 4, torque: 16 }],
  ['engine_diesel_perf', 'Diesel Performance', 1560, 630, 3, { power: 10, torque: 16 }],
];
for (const [id, name, baseCost, weight, complexity, effects] of engines) {
  writePart(`engines/${id}.js`, {
    id, slot: 'engine', category: 'engines', required: true, name, baseCost, weight, complexity, effects,
    intrinsic: effects.handling < 0 ? ['handling'] : undefined,
  });
}

const gears = {
  low: { torque: 6, power: -4 },
  med: { torque: 2, power: 1 },
  high: { torque: -2, power: 5 },
};
const trans = [
  ['man', 'MANUAL', 5, 'Manual', 450, 160, 1],
  ['auto', 'AUTO', 4, 'Auto', 880, 240, 2],
  ['od', 'AUTO', 5, 'Overdrive Auto', 1040, 250, 2],
];
for (const [prefix, mode, maxGears, label, cost, weight, complexity] of trans) {
  for (const gear of ['low', 'med', 'high']) {
    const id = `trans_${prefix}_${gear}`;
    writePart(`transmissions/${id}.js`, {
      id,
      slot: 'transmission',
      category: 'transmissions',
      required: true,
      name: `${label} ${gear[0].toUpperCase()}${gear.slice(1)}-Gear`,
      baseCost: cost + (gear === 'low' ? 40 : gear === 'high' ? 80 : 0),
      weight,
      complexity,
      effects: gears[gear],
      intrinsic: gears[gear].power < 0 || gears[gear].torque < 0,
      meta: { transmissionMode: mode, maxGears },
    });
  }
}

const drives = [
  ['drivetrain_fwd', 'Front-Wheel Drive', 420, 130, 1, { handling: 1, torque: 1 }, 'FWD'],
  ['drivetrain_2wd', 'Rear-Wheel Drive', 480, 140, 1, { handling: 2, traction: -1 }, 'RWD'],
  ['drivetrain_4wd', 'Four-Wheel Drive', 760, 220, 2, { handling: -2, traction: 4, torque: 2 }, '4WD'],
  ['drivetrain_s4h', 'Selectable 4-High', 980, 230, 2, { traction: 2, torque: 1 }, 'SELECT_4WD'],
  ['drivetrain_s4l', 'Selectable 4-Low', 1180, 250, 3, { traction: 3, torque: 2, handling: -1 }, 'SELECT_4LOW'],
];
for (const [id, name, baseCost, weight, complexity, effects, drivetrainMode] of drives) {
  writePart(`drivetrains/${id}.js`, {
    id, slot: 'drivetrain', category: 'drivetrains', required: true, name, baseCost, weight, complexity, effects,
    intrinsic: true,
    meta: { drivetrainMode },
  });
}

const sizes = {
  28: { weight: 180, torque: 0, handling: 2, lift: 0, cost: 420 },
  32: { weight: 240, torque: 2, handling: 1, lift: 1, cost: 540 },
  36: { weight: 310, torque: 4, handling: 0, lift: 2, cost: 680 },
  40: { weight: 390, torque: 6, handling: -1, lift: 3, cost: 840 },
};
const compounds = {
  street: { handling: 3, traction: -1, torque: 0, extraCost: 0, extraWeight: 0 },
  rally: { handling: 2, traction: 1, torque: 1, extraCost: 80, extraWeight: 10 },
  mud: { handling: -2, traction: 3, torque: 2, extraCost: 90, extraWeight: 20 },
  crawler: { handling: -4, traction: 2, torque: 4, extraCost: 70, extraWeight: 30 },
};
for (const [size, s] of Object.entries(sizes)) {
  for (const [compound, c] of Object.entries(compounds)) {
    const id = `tires_${size}_${compound}`;
    writePart(`tires/${id}.js`, {
      id,
      slot: 'tires',
      category: 'tires',
      required: true,
      name: `${size}" ${compound[0].toUpperCase()}${compound.slice(1)} Tires`,
      baseCost: s.cost + c.extraCost,
      weight: s.weight + c.extraWeight,
      complexity: compound === 'street' ? 1 : 2,
      effects: {
        handling: s.handling + c.handling,
        traction: c.traction,
        torque: s.torque + c.torque,
        lift: s.lift,
      },
      intrinsic: true,
      meta: { tireSize: Number(size), compound },
      featureLabels: compound === 'mud' ? ['MUD / ICE / GRASS GRIP'] : undefined,
    });
  }
}

const suspTypes = {
  leaf: { handling: -3, traction: 0, weight: 280, cost: 280, complexity: 0, capacity: 900 },
  coils: { handling: 3, traction: 0, weight: 190, cost: 720, complexity: 2, capacity: 0 },
  bypass: { handling: 2, traction: 2, weight: 230, cost: 1180, complexity: 3, capacity: 150 },
};
const lifts = { low: 0, std: 3, high: 7 };
for (const [type, t] of Object.entries(suspTypes)) {
  for (const [liftName, lift] of Object.entries(lifts)) {
    const id = `susp_${type}_${liftName}`;
    writePart(`suspension/${id}.js`, {
      id,
      slot: 'suspension',
      category: 'suspension',
      required: true,
      name: `${type[0].toUpperCase()}${type.slice(1)} ${liftName === 'std' ? 'Standard' : liftName[0].toUpperCase()}${liftName.slice(1)} Lift`,
      baseCost: t.cost + lift * 40,
      weight: t.weight + lift * 8,
      complexity: t.complexity,
      effects: { handling: t.handling, traction: t.traction, lift },
      intrinsic: t.handling < 0,
      meta: { weightCapacity: t.capacity },
      featureLabels: t.capacity ? [`+${t.capacity} LB CAPACITY`] : undefined,
    });
  }
}

writePart('axles/axle_independent.js', {
  id: 'axle_independent', slot: 'axle', category: 'axles', required: true,
  name: 'Independent Axles', baseCost: 980, weight: 220, complexity: 2,
  effects: { handling: 3, traction: -1 },
});
writePart('axles/axle_straight.js', {
  id: 'axle_straight', slot: 'axle', category: 'axles', required: true,
  name: 'Straight Axles', baseCost: 720, weight: 420, complexity: 1,
  effects: { wearArmor: 3, traction: 1 },
});
writePart('axles/axle_reinforced.js', {
  id: 'axle_reinforced', slot: 'axle', category: 'axles', required: true,
  name: 'Reinforced Straight Axles', baseCost: 1180, weight: 620, complexity: 2,
  effects: { wearArmor: 5, impactArmor: 3, handling: -1 },
  intrinsic: ['handling'],
  meta: { weightCapacity: 700 },
  featureLabels: ['+700 LB CAPACITY'],
});

writePart('steering/steering_linkage.js', {
  id: 'steering_linkage', slot: 'steering', category: 'steering', required: true,
  name: 'Geometric Linkage', baseCost: 280, weight: 55, complexity: 0,
  effects: { wearArmor: 2, handling: -2 }, intrinsic: ['handling'],
});
writePart('steering/steering_rack.js', {
  id: 'steering_rack', slot: 'steering', category: 'steering', required: true,
  name: 'Rack and Pinion', baseCost: 520, weight: 40, complexity: 2,
  effects: { handling: 3 },
});
writePart('steering/steering_hydro.js', {
  id: 'steering_hydro', slot: 'steering', category: 'steering', required: true,
  name: 'Hydraulic Assist', baseCost: 640, weight: 48, complexity: 2,
  effects: { traction: 3 },
});

function brakeSource(id, slot, name, cost, weight, complexity, effects, factorStd) {
  return `export default {
  id: '${id}',
  slot: '${slot}',
  category: 'brakes',
  required: true,
  name: '${name}',
  baseCost: ${cost},
  weight: ${weight},
  complexity: ${complexity},
  effects: ${JSON.stringify(effects)},
  hooks: {
    sim: {
      onComputeBuildStats: {
        priority: 0,
        mode: 'modify',
        handler(ctx, stats) {
          const q = ctx.quality === 'HIGH' ? 1 : (ctx.quality === 'LOW' ? 0.50 : 0.75);
          const factor = 0.70 + (${factorStd} - 0.70) * q;
          return { ...stats, ${slot === 'rearBrakes' ? 'rearBrakeFactor' : 'frontBrakeFactor'}: factor };
        },
      },
    },
  },
};
`;
}
for (const axle of ['front', 'rear']) {
  const slot = `${axle}Brakes`;
  writeJs(`brakes/${axle}_brakes_drum.js`, brakeSource(`${axle}_brakes_drum`, slot, `${axle === 'front' ? 'Front' : 'Rear'} Drum Brakes`, 220, 58, 0, { handling: -1 }, 0.85));
  writeJs(`brakes/${axle}_brakes_disc.js`, brakeSource(`${axle}_brakes_disc`, slot, `${axle === 'front' ? 'Front' : 'Rear'} Disc Brakes`, 480, 42, 1, { handling: 1 }, 1.08));
  writeJs(`brakes/${axle}_brakes_perf.js`, brakeSource(`${axle}_brakes_perf`, slot, `${axle === 'front' ? 'Front' : 'Rear'} Performance Brakes`, 820, 38, 2, { handling: 2 }, 1.28));
}

const options = [
  ['opt_armor', 'Panel Armor', 740, 180, 2, { defenseFront: 3, defenseRear: 3, defenseSide: 3, impactArmor: 3 }],
  ['opt_sliders', 'Rock Sliders', 520, 90, 1, { defenseSide: 4, impactArmor: 1 }],
  ['opt_stinger', 'Stinger Bumper', 680, 85, 2, { defenseFront: 3, attack: 3 }],
  ['opt_front_recovery', 'Front Recovery Bumper', 540, 55, 1, { defenseFront: 3 }],
  ['opt_rear_recovery', 'Rear Recovery Bumper', 500, 50, 1, { defenseRear: 3 }],
  ['opt_skid_plate', 'Skid Plate', 460, 70, 1, { wearArmor: 2, lift: 1 }],
  ['opt_sye', 'Slip Yoke Eliminator', 580, 25, 2, { wearArmor: 2 }],
  ['opt_lockers', 'Lockers', 660, 115, 1, { handling: -4, traction: 5 }],
  ['opt_auto_lockers', 'Auto Lockers', 980, 120, 2, { handling: -2, traction: 4 }],
  ['opt_selectable_lockers', 'Selectable Lockers', 1380, 125, 3, { traction: 2 }],
  ['opt_sway_bars', 'Sway Bar', 340, 35, 1, { handling: 3, traction: -2 }],
  ['opt_intake', 'Cold Air Intake', 380, 12, 1, { power: 2 }],
  ['opt_turbo', 'Turbocharger', 920, 45, 3, { power: 4 }],
  ['opt_supercharger', 'Supercharger', 980, 55, 3, { power: 3, torque: 2 }],
  ['opt_spoiler', 'Rear Wing Spoiler', 640, 30, 1, { handling: 2 }],
  ['opt_side_skirts', 'Side Skirts', 420, 22, 1, { handling: 2, lift: -1 }],
  ['opt_fiber_body', 'Fiber Body', 1100, -180, 2, { impactArmor: -3 }],
  ['opt_roll_cage', 'Roll Cage', 860, 160, 2, { defenseFront: 2, defenseRear: 2, defenseSide: 2, impactArmor: 3 }],
  ['opt_long_arms', 'Long Arms', 740, 80, 2, { handling: -2, traction: 3 }],
  ['opt_abs', 'Anti-Lock Brakes', 720, 18, 2, {}],
];
for (const [id, name, baseCost, weight, complexity, effects] of options) {
  const extra = {};
  if (id === 'opt_spoiler') extra.featureLabels = ['DOWNFORCE AT SPEED'];
  if (id === 'opt_side_skirts') extra.featureLabels = ['DOWNFORCE AT SPEED'];
  if (id === 'opt_fiber_body') extra.featureLabels = ['LIGHTWEIGHT BODY'];
  if (id === 'opt_selectable_lockers') {
    extra.capabilities = { selectableLockers: true };
    extra.featureLabels = ['TOGGLE LOCKERS'];
  }
  if (id === 'opt_abs') extra.featureLabels = ['ALL-BRAKE BOOST'];
  if (id === 'opt_sye') extra.featureLabels = ['LIFT-SCALED DURABILITY'];
  writePart(`options/${id}.js`, {
    id, slot: 'options', category: 'options', required: false, name,
    baseCost, weight: Math.max(0, weight), complexity, effects,
    intrinsic: Object.values(effects).some((v) => v < 0) || undefined,
    meta: id === 'opt_fiber_body' ? { weightDelta: -180 } : (id === 'opt_sye' ? { sye: true } : undefined),
    ...extra,
  });
}

console.log('phase 4 catalog written');
