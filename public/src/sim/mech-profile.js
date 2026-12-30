// Part mechanical profiles (physics v5, Phase 7). Isomorphic data + pure functions: no DOM.
//
// A part module may carry a `mech` block of plain numbers. It describes what the part does to the
// machine (torque curve, gearing, tyre grip per material, suspension travel, aero), as opposed to
// `effects`, which are the four broad stat points (Power, Torque, Handling, Lift) and armour.
//
// Every field has a neutral value, a legal range, a stacking rule and a "better" direction:
//   multiply  values multiply (1 = neutral)        add  values add (0 = neutral)
//   max       the largest value wins (1 = neutral)
// Quality follows the rule for effects: the beneficial part of a deviation scales with the
// quality's posMult; a drawback is physical and does not scale. Fields with no better direction
// (gearing, engine braking) are tradeoffs and do not scale. A broken part keeps its drawbacks and
// loses its benefits; a part broken at one end of the car ('half') keeps half of them. After stacking, the total is clamped to the field's range.
//
// combineMech() is deterministic for any install order (contributions are sorted by part id
// before they are combined) and quantized to 1e-6 so the result hashes the same everywhere.

import { TIRE_LATERAL_SHARE } from './constants.js';

export const MECH_FIELDS = Object.freeze({
  powerScale: { neutral: 1, min: 0.8, max: 1.25, stack: 'multiply', better: 'higher', label: 'Peak power' },
  torqueLow: { neutral: 1, min: 0.6, max: 1.6, stack: 'multiply', better: 'higher', label: 'Low-rpm pull' },
  torqueHigh: { neutral: 1, min: 0.6, max: 1.6, stack: 'multiply', better: 'higher', label: 'High-rpm pull' },
  parasitic: { neutral: 0, min: 0, max: 0.2, stack: 'add', better: 'lower', label: 'Driveline loss' },
  engineBrake: { neutral: 1, min: 0.4, max: 2.5, stack: 'multiply', better: null, label: 'Engine braking' },
  shiftTime: { neutral: 1, min: 0.5, max: 2, stack: 'multiply', better: 'lower', label: 'Shift time' },
  finalDrive: { neutral: 1, min: 0.7, max: 1.3, stack: 'multiply', better: null, label: 'Final drive (>1 shorter)' },
  topGear: { neutral: 1, min: 0.7, max: 1.2, stack: 'multiply', better: null, label: 'Top-gear ratio (<1 overdrive)' },
  lowRange: { neutral: 1, min: 1, max: 2.2, stack: 'max', better: 'higher', label: '1st-gear crawl ratio' },
  gripPaved: { neutral: 1, min: 0.7, max: 1.4, stack: 'multiply', better: 'higher', label: 'Grip: pavement' },
  gripLoose: { neutral: 1, min: 0.7, max: 1.4, stack: 'multiply', better: 'higher', label: 'Grip: dirt, rocks, grass' },
  gripMud: { neutral: 1, min: 0.7, max: 1.9, stack: 'multiply', better: 'higher', label: 'Grip: mud, water' },
  // Tire tread, one field per ground the treads are specialized for. They multiply the broad grip
  // fields above, which drivetrains and lockers use (tireGripFor / mechGripFor below).
  tireDry: { neutral: 1, min: 0.6, max: 1.6, stack: 'multiply', better: 'higher', label: 'Tire: dry pavement' },
  tireWet: { neutral: 1, min: 0.6, max: 1.6, stack: 'multiply', better: 'higher', label: 'Tire: wet pavement' },
  tireTrack: { neutral: 1, min: 0.6, max: 1.6, stack: 'multiply', better: 'higher', label: 'Tire: packed dirt track' },
  tireDirt: { neutral: 1, min: 0.6, max: 1.6, stack: 'multiply', better: 'higher', label: 'Tire: loose dirt' },
  tireSoft: { neutral: 1, min: 0.6, max: 1.6, stack: 'multiply', better: 'higher', label: 'Tire: grass, mud, water' },
  tireRock: { neutral: 1, min: 0.6, max: 1.6, stack: 'multiply', better: 'higher', label: 'Tire: rocks, offroad' },
  tireIce: { neutral: 1, min: 0.6, max: 1.6, stack: 'multiply', better: 'higher', label: 'Tire: ice' },
  rollResist: { neutral: 1, min: 0.7, max: 1.5, stack: 'multiply', better: 'lower', label: 'Rolling resistance' },
  bind: { neutral: 0, min: 0, max: 0.4, stack: 'add', better: 'lower', label: 'Driveline bind (turning on grip)' },
  travel: { neutral: 0, min: -12, max: 20, stack: 'add', better: 'higher', label: 'Suspension travel (wu/s safe landing)' },
  damping: { neutral: 1, min: 0.5, max: 1.6, stack: 'multiply', better: 'lower', label: 'Rough-ground harshness' },
  skid: { neutral: 0, min: 0, max: 0.8, stack: 'add', better: 'higher', label: 'Underbody protection' },
  cda: { neutral: 1, min: 0.75, max: 1.4, stack: 'multiply', better: 'lower', label: 'Drag area' },
  downforce: { neutral: 0, min: 0, max: 0.5, stack: 'add', better: 'higher', label: 'Downforce (g at rated speed)' },
  yawRamp: { neutral: 1, min: 0.6, max: 1.5, stack: 'multiply', better: 'lower', label: 'Speed for full steering' },
});

export const MECH_FIELD_NAMES = Object.freeze(Object.keys(MECH_FIELDS).sort());

/** Spec scalar name for a profile field (flat numbers so snapshots and hashes carry them). */
const SPEC_KEYS = new Map();
export function mechSpecKey(field) {
  let key = SPEC_KEYS.get(field);
  if (key === undefined) {
    key = `mech${field.charAt(0).toUpperCase()}${field.slice(1)}`;
    SPEC_KEYS.set(field, key);
  }
  return key;
}

function quantize(v) {
  return Math.round(v * 1e6) / 1e6;
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Neutral profile (every field at its neutral value). */
export function neutralMechProfile() {
  const out = {};
  for (const f of MECH_FIELD_NAMES) out[f] = MECH_FIELDS[f].neutral;
  return out;
}

/**
 * Validate a part's `mech` block. Returns { ok, errors, value } where value is a sorted, frozen copy
 * holding only non-neutral fields (or null when there are none).
 */
export function validateMechBlock(raw, partId = 'unknown') {
  const errors = [];
  if (raw == null) return { ok: true, errors, value: null };
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, errors: [`${partId}: mech must be an object of numbers`], value: null };
  }
  const value = {};
  for (const key of Object.keys(raw).sort()) {
    const def = MECH_FIELDS[key];
    const v = raw[key];
    if (!def) { errors.push(`${partId}: unknown mech field "${key}"`); continue; }
    if (typeof v !== 'number' || !Number.isFinite(v)) { errors.push(`${partId}: mech.${key} must be a finite number`); continue; }
    if (v < def.min || v > def.max) { errors.push(`${partId}: mech.${key}=${v} outside [${def.min}, ${def.max}]`); continue; }
    if (v !== def.neutral) value[key] = v;
  }
  return { ok: errors.length === 0, errors, value: Object.keys(value).length ? Object.freeze(value) : null };
}

/** Is a value of `field` a benefit (relative to neutral)? */
export function isMechBenefit(field, v) {
  const def = MECH_FIELDS[field];
  if (!def || !def.better || v === def.neutral) return false;
  return def.better === 'higher' ? v > def.neutral : v < def.neutral;
}

/**
 * One part's contribution after quality and breakage. posMult scales the beneficial deviation;
 * drawbacks and tradeoff fields are unchanged; a broken part drops its benefits. broken 'half'
 * (suspension or axles broken at one end) keeps what one of the two ends contributes: half of an
 * additive benefit, the square root of a multiplying one.
 */
export function adjustMechBlock(mech, posMult = 1, broken = false) {
  const out = {};
  if (!mech) return out;
  for (const field of Object.keys(mech).sort()) {
    const def = MECH_FIELDS[field];
    if (!def) continue;
    const v = mech[field];
    if (isMechBenefit(field, v)) {
      if (broken && broken !== 'half') continue;
      const full = def.neutral + (v - def.neutral) * posMult;
      if (broken !== 'half') out[field] = full;
      else out[field] = def.stack === 'multiply' ? Math.sqrt(full) : def.neutral + (full - def.neutral) / 2;
    } else {
      out[field] = v;
    }
  }
  return out;
}

/**
 * Combine contributions [{ id, mech, posMult, broken }] into a full, clamped profile.
 * Order-independent: contributions are sorted by id (then by original index for duplicates).
 */
export function combineMech(contributions) {
  const list = (contributions || [])
    .map((c, i) => ({ ...c, i }))
    .filter((c) => c && c.mech)
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : a.i - b.i));
  const out = neutralMechProfile();
  for (const c of list) {
    const adj = adjustMechBlock(c.mech, c.posMult ?? 1, c.broken);
    for (const field of Object.keys(adj).sort()) {
      const def = MECH_FIELDS[field];
      const v = adj[field];
      if (def.stack === 'multiply') out[field] *= v;
      else if (def.stack === 'add') out[field] += v;
      else if (def.stack === 'max') out[field] = Math.max(out[field], v);
    }
  }
  for (const field of MECH_FIELD_NAMES) {
    const def = MECH_FIELDS[field];
    out[field] = quantize(clamp(out[field], def.min, def.max));
  }
  return out;
}

/** Fields that differ from neutral, for tooltips and reports. */
export function mechDiff(profile) {
  const out = {};
  for (const f of MECH_FIELD_NAMES) {
    if (profile && profile[f] !== MECH_FIELDS[f].neutral) out[f] = profile[f];
  }
  return out;
}

/** Surface groups the grip fields apply to. */
export const MECH_GRIP_GROUP = Object.freeze({
  PAVEMENT: 'gripPaved', START_FINISH: 'gripPaved', PIT_STRIP: 'gripPaved', BOOST: 'gripPaved',
  DIRT_TRACK: 'gripLoose', DIRT: 'gripLoose', ROCKS: 'gripLoose', OFFROAD: 'gripLoose', GRASS: 'gripLoose',
  MUD: 'gripMud', WATER: 'gripMud', ICE: 'gripMud',
});

/** Tread field for each driven surface. Pavement in rain uses `tireWet` instead of `tireDry`. */
export const TIRE_GRIP_FIELD = Object.freeze({
  PAVEMENT: 'tireDry', START_FINISH: 'tireDry', PIT_STRIP: 'tireDry', BOOST: 'tireDry',
  DIRT_TRACK: 'tireTrack', DIRT: 'tireDirt', GRASS: 'tireSoft', MUD: 'tireSoft', WATER: 'tireSoft',
  ROCKS: 'tireRock', OFFROAD: 'tireRock', ICE: 'tireIce',
});

/** Least and most the parts together can multiply a surface's grip. */
export const TOTAL_GRIP_RANGE = Object.freeze({ min: 0.5, max: 1.9 });

/**
 * Grip multiplier of the tires alone on a driven surface (driveSurfaceFor); 1 without a profile.
 * `isRain` is the track's rain flag: it only matters on pavement (rain mud is its own surface).
 */
export function tireGripFor(spec, surface, isRain = false) {
  let field = TIRE_GRIP_FIELD[surface] || 'tireRock';
  if (isRain && field === 'tireDry') field = 'tireWet';
  const v = spec ? spec[mechSpecKey(field)] : undefined;
  return Number.isFinite(v) ? v : 1;
}

/**
 * Grip multiplier for a surface from a spec (1 when the spec has no profile): the broad material
 * group (drivetrain, lockers) times the tire tread. The one place the two are combined.
 */
export function mechGripFor(spec, surface, isRain = false) {
  const v = spec ? spec[mechSpecKey(MECH_GRIP_GROUP[surface] || 'gripLoose')] : undefined;
  return clamp((Number.isFinite(v) ? v : 1) * tireGripFor(spec, surface, isRain), TOTAL_GRIP_RANGE.min, TOTAL_GRIP_RANGE.max);
}

/**
 * Slide recovery (lateral grip) multiplier of the tires: TIRE_LATERAL_SHARE of the tread's grip
 * advantage or penalty, so treads differ in a slide without changing how steering works.
 */
export function tireLateralScale(spec, surface, isRain = false) {
  return 1 + TIRE_LATERAL_SHARE * (tireGripFor(spec, surface, isRain) - 1);
}

/** Read one profile scalar from a spec, neutral when absent. */
export function mechOf(spec, field) {
  const v = spec ? spec[mechSpecKey(field)] : undefined;
  return Number.isFinite(v) ? v : MECH_FIELDS[field].neutral;
}

/** Copy a profile onto a spec as flat scalars (mechGripMud, ...). */
export function mechSpecScalars(profile) {
  const out = {};
  for (const f of MECH_FIELD_NAMES) out[mechSpecKey(f)] = profile ? profile[f] : MECH_FIELDS[f].neutral;
  return out;
}

// ---------------------------------------------------------------------------
// Tooltip text for a part's mechanical profile (garage and shops).
// ---------------------------------------------------------------------------

const pct = (v) => `${v > 0 ? '+' : ''}${Math.round(v * 100)}%`;
const MECH_TOKEN = {
  powerScale: (v) => `POWER ${pct(v - 1)}`,
  torqueLow: (v) => `LOW-END ${pct(v - 1)}`,
  torqueHigh: (v) => `TOP-END ${pct(v - 1)}`,
  parasitic: (v) => `LOSS ${Math.round(v * 100)}%`,
  engineBrake: (v) => `ENG BRAKE x${v.toFixed(1)}`,
  shiftTime: (v) => `SHIFTS ${pct(v - 1)}`,
  finalDrive: (v) => (v > 1 ? `SHORT GEARS ${pct(v - 1)}` : `TALL GEARS ${pct(v - 1)}`),
  topGear: (v) => (v < 1 ? 'OD TOP GEAR' : `TOP GEAR ${pct(v - 1)}`),
  lowRange: (v) => `LOW RANGE x${v.toFixed(1)}`,
  gripPaved: (v) => `GRIP PAVED ${pct(v - 1)}`,
  gripLoose: (v) => `GRIP DIRT ${pct(v - 1)}`,
  gripMud: (v) => `GRIP MUD ${pct(v - 1)}`,
  tireDry: (v) => `DRY ROAD ${pct(v - 1)}`,
  tireWet: (v) => `WET ROAD ${pct(v - 1)}`,
  tireTrack: (v) => `DIRT TRACK ${pct(v - 1)}`,
  tireDirt: (v) => `DIRT ${pct(v - 1)}`,
  tireSoft: (v) => `MUD/GRASS ${pct(v - 1)}`,
  tireRock: (v) => `ROCKS ${pct(v - 1)}`,
  tireIce: (v) => `ICE ${pct(v - 1)}`,
  rollResist: (v) => `ROLLING ${pct(v - 1)}`,
  bind: () => 'BINDS ON PAVEMENT',
  travel: (v) => `TRAVEL ${v > 0 ? '+' : ''}${Math.round(v)}`,
  damping: (v) => (v < 1 ? `PLUSH ${pct(v - 1)}` : `HARSH ${pct(v - 1)}`),
  skid: (v) => `UNDERBODY ${Math.round(v * 100)}%`,
  cda: (v) => `DRAG ${pct(v - 1)}`,
  downforce: (v) => `DOWNFORCE +${Math.round(v * 100)}`,
  yawRamp: (v) => (v < 1 ? `QUICK STEER ${pct(v - 1)}` : `SLOW STEER ${pct(v - 1)}`),
};

/**
 * Short labels for a part's mechanical profile at a quality (benefits scaled by quality,
 * drawbacks fixed), most significant first. `limit` caps the count for small tooltips.
 */
export function formatMechTokens(mech, posMult = 1, limit = 4) {
  const adj = adjustMechBlock(mech, posMult, false);
  const ranked = [];
  for (const field of Object.keys(adj)) {
    const def = MECH_FIELDS[field];
    const fmt = MECH_TOKEN[field];
    if (!def || !fmt) continue;
    const v = adj[field];
    const span = Math.max(1e-9, def.max - def.min);
    const weight = Math.abs(v - def.neutral) / span;
    if (weight < 1e-6) continue;
    ranked.push({ field, weight, text: fmt(v) });
  }
  ranked.sort((a, b) => b.weight - a.weight || (a.field < b.field ? -1 : 1));
  return ranked.slice(0, limit).map((r) => r.text);
}
