// Longitudinal physics constants.
// Isomorphic: shared by browser, server and tools. No DOM access.

/**
 * Bump by hand for a behaviour change the automatic hash cannot see (e.g. a private helper).
 * Part of SIM_COMPAT_HASH (sim/compat.js) and of every baked route key (route-bake.js).
 */
export const PHYSICS_REVISION = 'v5.36';

/** 1st gear ratio. Launch accel for a neutral 4,600 lb car is calibrated to this. */
export const FIRST_GEAR_RATIO = 1.85;
/** Reverse is a shorter ratio than 1st. */
export const REVERSE_GEAR_RATIO = 2.35;
/** Flat torque points land as this much wheel torque at the normalized midpoint of 0. */
export const TORQUE_FLAT_SCALE = 0.40;

// ---------------------------------------------------------------------------
// Physics v5: signed sum of forces.
//
//   m * dv/dt = F_drive - F_roll - F_aero - F_brake - m * g * sin(grade)
//
// Units: 1 wu = 1 px, speed in wu/s (2.34375 wu/s = 1 mph), mass 1.0 = 4,600 lb,
// force = mass * wu/s^2. The ratios above are the stock driveline references; a build's own
// gear table comes from gearTable(spec) in driveline.js.
// ---------------------------------------------------------------------------

/** One gravity for grade, camber and flight. */
export const GRAVITY = 135;
/** Neutral rated speed: 82 mph. Gear ranges and the aero reference are expressed against it. */
export const RATED_REF_SPEED = 192.1875;
/** Neutral wheel power (mass * wu^2/s^3). Neutral rated speed solves P/v = roll + aero. */
export const NEUTRAL_POWER = 4900;
/** Rolling resistance on pavement, per unit mass. */
export const C_ROLL_PAVEMENT = 8;
/** Aerodynamic drag of a CdA = 1 body at RATED_REF_SPEED. Independent of mass. */
export const AERO_AT_REF = 17.5;
export const K_AERO = AERO_AT_REF / (RATED_REF_SPEED * RATED_REF_SPEED);
/** Neutral 1st-gear wheel force at launch. */
export const NEUTRAL_FIRST_GEAR_FORCE = 76;
/**
 * High-rpm wheel torque, as a multiple of the force a build needs at its rated speed. Above
 * the neutral low-rpm value so every legal build is power-limited, not torque-limited, at
 * rated speed in 4th gear (and in 5th unless Torque is far below neutral).
 */
export const TORQUE_HIGH_RATIO = 1.7;
/** Torque stat's share in the high-rpm torque (mid-range pull). */
export const TORQUE_HIGH_STAT_GAIN = 0.0;
/**
 * Floor on the high-rpm torque ratio: 0.9 (4th gear) * 1.2 > 1, so every build is power-limited
 * at its rated speed in 4th gear whatever its Torque stat.
 */
export const TORQUE_HIGH_FLOOR = 1.2;
/** Engine rpm (fraction of the gear's range) where the torque curve blends from low to high. */
export const TORQUE_BLEND_LOW_RPM = 0.4;
export const TORQUE_BLEND_HIGH_RPM = 0.8;
/** Below this rpm, gears 2+ lug: torque falls toward LUG_FLOOR. 1st gear slips the clutch instead. */
export const LUG_RPM = 0.30;
export const LUG_FLOOR = 0.40;
/** Power falls to zero this fast past redline (rpm 1): 1 / 0.25 of the gear's range. */
export const OVER_REV_FALLOFF = 4;
/** Speed floor in P / v, so power is finite at a standstill. */
export const MIN_DRIVE_SPEED = 1;
/** Reverse gear's speed range at rpm 1. */
export const REVERSE_SPEED_RANGE = 61;
/** Smallest gear speed range, so a very slow build still has a usable 1st gear. */
export const MIN_GEAR_SPEED_RANGE = 39;
/** Power stat: P = NEUTRAL_POWER * exp(POWER_STAT_GAIN * dPower). Fitted by tools/physics-lab/fit.mjs. */
export const POWER_STAT_GAIN = 0.83;
/** Torque stat: low-rpm torque = neutral * (1 + TORQUE_STAT_GAIN * dTorque). Fitted. */
export const TORQUE_STAT_GAIN = 0.30;
export const TORQUE_STAT_FLOOR = 0.45;
/** Mass sanity bounds only (0.2 = 920 lb, 5 = 23,000 lb). Real builds never reach them. */
export const MASS_MIN = 0.2;
export const MASS_MAX = 5;
/** Share of the car's weight on the driven wheels, for the traction limit. */
export const DRIVEN_AXLE_SHARE = { AWD: 1.0, '4WD': 1.0, RWD: 0.62, FWD: 0.55 };
/**
 * Abrupt ledge a car can roll onto, as rise / 3.5 wu run ahead of the car. Geometry only: it does
 * not depend on torque, gear or surface. Lift adds clearance. Replaced by the footprint sampler in
 * Phase 4.
 */
export const LEDGE_BASE_SLOPE = 0.85;
export const LEDGE_LIFT_GAIN = 0.44;
/** Overweight builds sag: lift is reduced by this share of the overweight ratio. */
export const OVERWEIGHT_LIFT_LOSS = 0.5;

/**
 * Outlier guard: the only speed bound left. Far above anything a legal build reaches; the
 * Proving Ground and lab assert it never trips. It exists so a broken hook or NaN cannot
 * launch a car across the map.
 */
export const GUARD_MAX_SPEED = 900;
export const GUARD_MAX_VZ = 600;
/** Mound-roughness reference for the legacy dirt pace curve: neutral 4th-gear pull, torque-independent. */
export const DIRT_NEUTRAL_PUSH = 0.9;

// ---------------------------------------------------------------------------
// Physics v5, Phase 3: gearbox, brakes, reverse, steering, tyres.
// ---------------------------------------------------------------------------

/**
 * Engine braking in 1st gear at redline, neutral build (force). Scales with ratio, rpm and P / rated speed.
 * Seed 30; fitted to 26 so every reference build coasts 1.8-3x the legacy distance in top gear
 * (tools/physics-lab/fit.mjs --phase 3). At 30 the light street car coasted only 1.75x.
 */
export const ENGINE_BRAKE_FIRST_GEAR = 26;
/** Extra engine drag per unit of rpm past redline (multiple of the redline engine brake). Not a speed clamp. */
export const OVER_REV_DRAG = 3;
/** Shift timing. The clutch is open (no drive, no engine braking) for the cut time after a shift. */
export const MANUAL_SHIFT_COOLDOWN = 0.06;
export const AUTO_SHIFT_COOLDOWN = 0.22;
export const AUTO_SHIFT_CUT = 0.06;
/** The one place the front (service) brake is scaled. Rear brake, handbrake and engine braking are not. */
export const FRONT_SERVICE_BRAKE_SCALE = 0.5;
/** Legacy brake weight curve range, kept so catalog brake factors mean what they meant. */
export const BRAKE_WEIGHT_MIN = 0.65;
export const BRAKE_WEIGHT_MAX = 1.60;
/** Share of the car's weight the front brakes can use (caps the service brake by grip). */
export const FRONT_BRAKE_AXLE_SHARE = 0.65;
/** Automatic reverse: below this speed, brake held this long (or a fresh press at rest) selects R. */
export const AUTO_REVERSE_MAX_SPEED = 3;
export const AUTO_REVERSE_HOLD = 0.25;
/** Steering: yaw scales with speed up to this speed (no turning on the spot). */
export const YAW_RAMP_SPEED = 48;
/** Friction ellipse: lateral grip left at full longitudinal use is sqrt(1 - K). */
export const ELLIPSE_LATERAL_K = 0.75;
/** Share of a tire tread's grip difference that reaches slide recovery (tireLateralScale). */
export const TIRE_LATERAL_SHARE = 0.5;
/** Least drive traction left while cornering at the grip limit. */
export const LATERAL_TRACTION_FLOOR = 0.3;
/** Handbrake parking hold: below this speed the Drift button locks the rear wheels (up to rear grip). */
export const PARKING_HOLD_SPEED = 3;

// ---------------------------------------------------------------------------
// Stat soft caps (physics v5, Phase 6). parts-data.js maps raw stat points to an effective norm:
// linear between the lower knee and the stat's own upper knee (STAT_NORM_CONFIG kneeHi), then a
// smooth exponential approach to the ceiling above and to the floor below. Neither is ever reached, so every point
// of a stat is worth something at both ends; the slope is continuous at the knees.
// ---------------------------------------------------------------------------
export const STAT_SOFT_CEILING = 1.15;
export const STAT_SOFT_FLOOR = 0;
/** Fraction of each stat's [min, max] norm range given to the lower soft end. */
export const STAT_SOFT_KNEE = 0.2;
/** Sanity bound on liftFactor in physics: above the soft ceiling plus any chassis clearance. Never binds. */
export const LIFT_FACTOR_MAX = 1.5;

// Physics v5, Phase 7: part mechanical profiles (sim/mech-profile.js).
// Base 5-speed ratios (config.js re-exports these as GEAR_RATIOS). torqueMult converts engine force
// into wheel force; maxSpeedFrac is the gear's redline as a fraction of rated speed. A build's own
// table scales them by final drive, 1st-gear low range and top-gear ratio (driveline.js gearTable).
export const BASE_GEAR_RATIOS = Object.freeze([
  Object.freeze({ gear: 1, maxSpeedFrac: 0.28, torqueMult: 1.85 }),
  Object.freeze({ gear: 2, maxSpeedFrac: 0.50, torqueMult: 1.48 }),
  Object.freeze({ gear: 3, maxSpeedFrac: 0.75, torqueMult: 1.15 }),
  Object.freeze({ gear: 4, maxSpeedFrac: 1.02, torqueMult: 0.90 }),
  Object.freeze({ gear: 5, maxSpeedFrac: 1.38, torqueMult: 0.65 }),
]);
// A locked centre (part-time 4WD engaged) scrubs on high-grip surfaces while turning.
export const LOCKED_CENTER_BIND = 0.08;
// Bind scrub force at full steer = bind * BIND_SCRUB * grip * g * mass (high-grip surfaces only).
export const BIND_SCRUB = 0.25;
