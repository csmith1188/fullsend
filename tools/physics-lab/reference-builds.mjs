// The four cars the physics overhaul was measured with (baselines/c89c504.json, pg-v1.legacy.json).
//
// Frozen lab fixtures, not game templates: the comparisons against the old physics (fit.mjs, matrix.mjs
// --set baseline, parity.mjs, record-baseline.mjs) only mean something on the exact builds the
// baseline was recorded with. Do not edit or retune them. Everything else uses the shared templates in
// public/data/vehicle-templates.json.
export const REFERENCE_TEMPLATES = [
  { id: 'benchmark_street_car', name: 'STREET CAR', chassisId: 'cars', quality: 'STANDARD', required: { suspension: 'suspension_coilovers', axles: 'axles_independent', frontBrakes: 'front_brakes_disc', rearBrakes: 'rear_brakes_disc', steering: 'steering_rack', engine: 'engine_light', tires: 'tires_28', transmission: 'trans_auto_high', drivetrain: 'drivetrain_rwd' }, options: ['opt_sway_bars', 'opt_turbo', 'opt_intake'] },
  { id: 'benchmark_rally_compact', name: 'RALLY COMPACT', chassisId: 'compact_2dr', quality: 'STANDARD', required: { suspension: 'suspension_spring_shocks', axles: 'axles_independent', frontBrakes: 'front_brakes_disc', rearBrakes: 'rear_brakes_drum', steering: 'steering_rack', engine: 'engine_medium', tires: 'tires_32', transmission: 'trans_auto_med', drivetrain: 'drivetrain_awd' }, options: ['opt_sye', 'opt_skid_plate', 'opt_supercharger'] },
  { id: 'benchmark_trail_suv', name: 'TRAIL SUV', chassisId: 'suv_4dr', quality: 'STANDARD', required: { suspension: 'suspension_bypass', axles: 'axles_straight', frontBrakes: 'front_brakes_disc', rearBrakes: 'rear_brakes_drum', steering: 'steering_pitman', engine: 'engine_v8', tires: 'tires_32', transmission: 'trans_auto_med', drivetrain: 'drivetrain_4wd_select' }, options: ['opt_long_arms', 'opt_roll_cage', 'opt_sliders'] },
  { id: 'benchmark_lifted_truck', name: 'LIFTED TRUCK', chassisId: 'truck', quality: 'STANDARD', required: { suspension: 'suspension_leaf', axles: 'axles_heavy', frontBrakes: 'front_brakes_drum', rearBrakes: 'rear_brakes_drum', steering: 'steering_hydro', engine: 'engine_diesel', tires: 'tires_40', transmission: 'trans_auto_low', drivetrain: 'drivetrain_4wd_tcase' }, options: ['opt_lockers', 'opt_sliders', 'opt_stinger', 'opt_armor', 'opt_supercharger'] },
];
