// Curated weight-legal premade builds (3 tiers per chassis: LOW, STANDARD, HIGH)
// and distinct 8-car visual palette for the Balance Simulator.

import { CHASSIS_CATALOG } from '/shared/parts-data.js';

export const MAX_SIM_CARS = 8;
export const DEFAULT_DRIVER_SKILL = 1.05; // Blue Square / Std class default

export const DRIVER_SKILL_PRESETS = [
  { value: 0.90, label: 'Rookie (0.90)' },
  { value: 0.95, label: 'Amateur (0.95)' },
  { value: 1.00, label: 'Green Circle (1.00)' },
  { value: 1.05, label: 'Blue Square Std (1.05)' },
  { value: 1.10, label: 'Black Diamond (1.10)' },
  { value: 1.15, label: 'Ace (1.15)' },
];

export const CAR_PALETTE = [
  '#38bdf8', // 1. Sky Cyan
  '#f43f5e', // 2. Rose Red
  '#facc15', // 3. Sun Yellow
  '#4ade80', // 4. Neon Green
  '#fb923c', // 5. Bright Orange
  '#c084fc', // 6. Electric Violet
  '#2dd4bf', // 7. Mint Teal
  '#f472b6', // 8. Hot Pink
];

export const TIER_LIST = [
  { id: 'LOW', shortLabel: 'LOW', label: 'Low' },
  { id: 'STANDARD', shortLabel: 'STD', label: 'Std' },
  { id: 'HIGH', shortLabel: 'HIGH', label: 'High' },
];

export const CHASSIS_ORDER = ['cars', 'compact_2dr', 'suv_4dr', 'truck'];

export const CHASSIS_SHORT_NAMES = {
  cars: 'Car',
  compact_2dr: '2-Dr Compact',
  suv_4dr: '4-Dr SUV',
  truck: 'Full Truck',
};

function makePart(partId, quality) {
  return { partId, quality, broken: false };
}

// 12 Premades: 4 chassis x 3 part/quality tiers (LOW, STANDARD, HIGH)
export const PREMADE_TEMPLATES = {
  cars: {
    LOW: {
      name: 'Car (LOW)',
      required: {
        frontSuspension: 'front_spring_shocks',
        rearSuspension: 'rear_spring_shocks',
        frontAxle: 'front_axle_independent',
        rearAxle: 'rear_axle_independent',
        frontBrakes: 'front_brakes_drum',
        rearBrakes: 'rear_brakes_drum',
        steering: 'steering_rack',
        engine: 'engine_light',
        tires: 'tires_28',
        transmission: 'trans_auto_med',
        drivetrain: 'drivetrain_fwd',
      },
      options: ['opt_intake'],
    },
    STANDARD: {
      name: 'Car (STD)',
      required: {
        frontSuspension: 'front_coilovers',
        rearSuspension: 'rear_coilovers',
        frontAxle: 'front_axle_independent',
        rearAxle: 'rear_axle_independent',
        frontBrakes: 'front_brakes_disc',
        rearBrakes: 'rear_brakes_disc',
        steering: 'steering_rack',
        engine: 'engine_medium',
        tires: 'tires_28',
        transmission: 'trans_auto_high',
        drivetrain: 'drivetrain_rwd',
      },
      options: ['opt_sway_bars', 'opt_turbo', 'opt_intake'],
    },
    HIGH: {
      name: 'Car (HIGH)',
      required: {
        frontSuspension: 'front_coilovers',
        rearSuspension: 'rear_coilovers',
        frontAxle: 'front_axle_independent',
        rearAxle: 'rear_axle_independent',
        frontBrakes: 'front_brakes_disc',
        rearBrakes: 'rear_brakes_disc',
        steering: 'steering_rack',
        engine: 'engine_medium',
        tires: 'tires_32',
        transmission: 'trans_od_high',
        drivetrain: 'drivetrain_awd',
      },
      options: ['opt_turbo', 'opt_intake', 'opt_sye'],
    },
  },

  compact_2dr: {
    LOW: {
      name: 'Compact (LOW)',
      required: {
        frontSuspension: 'front_leaf',
        rearSuspension: 'rear_leaf',
        frontAxle: 'front_axle_independent',
        rearAxle: 'rear_axle_straight',
        frontBrakes: 'front_brakes_drum',
        rearBrakes: 'rear_brakes_drum',
        steering: 'steering_pitman',
        engine: 'engine_light',
        tires: 'tires_32',
        transmission: 'trans_auto_med',
        drivetrain: 'drivetrain_rwd',
      },
      options: ['opt_skid_plate'],
    },
    STANDARD: {
      name: 'Compact (STD)',
      required: {
        frontSuspension: 'front_spring_shocks',
        rearSuspension: 'rear_spring_shocks',
        frontAxle: 'front_axle_independent',
        rearAxle: 'rear_axle_straight',
        frontBrakes: 'front_brakes_disc',
        rearBrakes: 'rear_brakes_disc',
        steering: 'steering_rack',
        engine: 'engine_medium',
        tires: 'tires_32',
        transmission: 'trans_auto_med',
        drivetrain: 'drivetrain_awd',
      },
      options: ['opt_sye', 'opt_skid_plate', 'opt_supercharger'],
    },
    HIGH: {
      name: 'Compact (HIGH)',
      required: {
        frontSuspension: 'front_bypass',
        rearSuspension: 'rear_bypass',
        frontAxle: 'front_axle_independent',
        rearAxle: 'rear_axle_straight',
        frontBrakes: 'front_brakes_disc',
        rearBrakes: 'rear_brakes_disc',
        steering: 'steering_rack',
        engine: 'engine_v8',
        tires: 'tires_32',
        transmission: 'trans_od_med',
        drivetrain: 'drivetrain_awd',
      },
      options: ['opt_turbo', 'opt_sye', 'opt_intake'],
    },
  },

  suv_4dr: {
    LOW: {
      name: 'SUV (LOW)',
      required: {
        frontSuspension: 'front_leaf',
        rearSuspension: 'rear_leaf',
        frontAxle: 'front_axle_straight',
        rearAxle: 'rear_axle_straight',
        frontBrakes: 'front_brakes_drum',
        rearBrakes: 'rear_brakes_drum',
        steering: 'steering_pitman',
        engine: 'engine_medium',
        tires: 'tires_32',
        transmission: 'trans_auto_med',
        drivetrain: 'drivetrain_awd',
      },
      options: ['opt_skid_plate'],
    },
    STANDARD: {
      name: 'SUV (STD)',
      required: {
        frontSuspension: 'front_bypass',
        rearSuspension: 'rear_spring_shocks',
        frontAxle: 'front_axle_straight',
        rearAxle: 'rear_axle_straight',
        frontBrakes: 'front_brakes_disc',
        rearBrakes: 'rear_brakes_disc',
        steering: 'steering_pitman',
        engine: 'engine_v8',
        tires: 'tires_36',
        transmission: 'trans_auto_med',
        drivetrain: 'drivetrain_4wd_select',
      },
      options: ['opt_long_arms', 'opt_skid_plate', 'opt_turbo', 'opt_sye'],
    },
    HIGH: {
      name: 'SUV (HIGH)',
      required: {
        frontSuspension: 'front_bypass',
        rearSuspension: 'rear_bypass',
        frontAxle: 'front_axle_straight',
        rearAxle: 'rear_axle_straight',
        frontBrakes: 'front_brakes_disc',
        rearBrakes: 'rear_brakes_disc',
        steering: 'steering_hydro',
        engine: 'engine_v8',
        tires: 'tires_36',
        transmission: 'trans_od_med',
        drivetrain: 'drivetrain_4wd_select',
      },
      options: ['opt_long_arms', 'opt_sye', 'opt_turbo', 'opt_supercharger', 'opt_intake'],
    },
  },

  truck: {
    LOW: {
      name: 'Truck (LOW)',
      required: {
        frontSuspension: 'front_leaf',
        rearSuspension: 'rear_leaf',
        frontAxle: 'front_axle_straight',
        rearAxle: 'rear_axle_straight',
        frontBrakes: 'front_brakes_drum',
        rearBrakes: 'rear_brakes_drum',
        steering: 'steering_pitman',
        engine: 'engine_medium',
        tires: 'tires_36',
        transmission: 'trans_auto_low',
        drivetrain: 'drivetrain_4wd_tcase',
      },
      options: ['opt_skid_plate', 'opt_sliders'],
    },
    STANDARD: {
      name: 'Truck (STD)',
      required: {
        frontSuspension: 'front_bypass',
        rearSuspension: 'rear_leaf',
        frontAxle: 'front_axle_heavy',
        rearAxle: 'rear_axle_heavy',
        frontBrakes: 'front_brakes_disc',
        rearBrakes: 'rear_brakes_disc',
        steering: 'steering_hydro',
        engine: 'engine_v8',
        tires: 'tires_36',
        transmission: 'trans_auto_med',
        drivetrain: 'drivetrain_4wd_tcase',
      },
      options: ['opt_roll_cage', 'opt_skid_plate', 'opt_sliders', 'opt_supercharger'],
    },
    HIGH: {
      name: 'Truck (HIGH)',
      required: {
        frontSuspension: 'front_bypass',
        rearSuspension: 'rear_bypass',
        frontAxle: 'front_axle_heavy',
        rearAxle: 'rear_axle_heavy',
        frontBrakes: 'front_brakes_disc',
        rearBrakes: 'rear_brakes_disc',
        steering: 'steering_hydro',
        engine: 'engine_diesel',
        tires: 'tires_40',
        transmission: 'trans_od_med',
        drivetrain: 'drivetrain_4wd_select',
      },
      options: [
        'opt_lockers',
        'opt_skid_plate',
        'opt_stinger',
        'opt_roll_cage',
        'opt_turbo',
        'opt_supercharger',
        'opt_sye',
      ],
    },
  },
};

let nextCarSeq = 1;

export function createBuildFromPremade(chassisId, tier = 'STANDARD') {
  const safeChassis = CHASSIS_CATALOG[chassisId] ? chassisId : 'suv_4dr';
  const safeTier = tier === 'LOW' || tier === 'HIGH' ? tier : 'STANDARD';
  const tpl = PREMADE_TEMPLATES[safeChassis][safeTier];

  const parts = {};
  for (const [slotKey, partId] of Object.entries(tpl.required)) {
    parts[slotKey] = makePart(partId, safeTier);
  }
  parts.options = (tpl.options || []).map((partId) => makePart(partId, safeTier));

  return {
    name: tpl.name,
    chassisId: safeChassis,
    chassisQuality: safeTier,
    parts,
  };
}

export function createCarEntryFromPremade(chassisId, tier = 'STANDARD', colorHex = null) {
  const build = createBuildFromPremade(chassisId, tier);
  const seq = nextCarSeq++;
  return {
    id: `car_${seq}`,
    name: build.name,
    color: colorHex || CAR_PALETTE[(seq - 1) % CAR_PALETTE.length],
    driverSkill: DEFAULT_DRIVER_SKILL,
    showTrail: false,
    sourcePremade: { chassisId: build.chassisId, tier: build.chassisQuality },
    build,
  };
}

export function cloneCarEntry(srcEntry, colorHex = null) {
  const seq = nextCarSeq++;
  const clonedParts = {};
  for (const [k, v] of Object.entries(srcEntry.build.parts || {})) {
    if (Array.isArray(v)) {
      clonedParts[k] = v.map((p) => ({ ...p }));
    } else if (v) {
      clonedParts[k] = { ...v };
    } else {
      clonedParts[k] = null;
    }
  }
  return {
    id: `car_${seq}`,
    name: `${srcEntry.name} (Copy)`,
    color: colorHex || CAR_PALETTE[(seq - 1) % CAR_PALETTE.length],
    driverSkill: Number.isFinite(srcEntry.driverSkill) ? srcEntry.driverSkill : DEFAULT_DRIVER_SKILL,
    showTrail: Boolean(srcEntry.showTrail),
    sourcePremade: srcEntry.sourcePremade ? { ...srcEntry.sourcePremade } : null,
    build: {
      name: `${srcEntry.name} (Copy)`,
      chassisId: srcEntry.build.chassisId,
      chassisQuality: srcEntry.build.chassisQuality,
      parts: clonedParts,
    },
  };
}
