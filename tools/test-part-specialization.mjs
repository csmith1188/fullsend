// Phase 7 acceptance: part specialization.
//
//   node tools/test-part-specialization.mjs [--verbose]
//
// 1. Every mech block is legal and the profile is install-order independent.
// 2. One-swap test: swapping each part into a reference build moves its intended metric the
//    intended way, and the part shows a drawback (some metric gets worse).
// 3. Dominance: within a slot, no part is at least as good on every metric as another part that
//    costs as much or more (features such as transmission mode or drive mode count as their own
//    metric, so different kinds are never compared as equals).
// 4. Quality: a mech benefit scales with quality, a mech drawback does not; a broken part loses
//    its benefits and keeps its drawbacks.
// 5. Sim hook outputs are range-checked (non-finite rejected, out-of-range clamped).
import assert from 'node:assert/strict';
import { computeBuildStats, PARTS_CATALOG, PARTS_LIST, QUALITIES, checkPartRequirements } from '../public/src/parts-data.js';
import { VEHICLES, applyBuildToSpec } from '../public/src/config.js';
import {
  MECH_FIELDS, MECH_FIELD_NAMES, validateMechBlock, combineMech, adjustMechBlock,
} from '../public/src/sim/mech-profile.js';
import {
  drivelineFromSpec, engineDriveForce, engineBrakeForce, gearTable, gearRpm,
} from '../public/src/sim/driveline.js';
import { materialFor, } from '../public/src/sim/materials.js';
import { mechGripFor, mechOf } from '../public/src/sim/mech-profile.js';
import { landingSafeSpeed } from '../public/src/sim/jump-predictor.js';
import { C_ROLL_PAVEMENT, DRIVEN_AXLE_SHARE, GRAVITY, OVER_REV_FALLOFF } from '../public/src/sim/constants.js';
import { runPartHook, sanitizeSimResult, hookGuard } from '../public/src/part-hooks.js';
import { getTemplateById, instantiateTemplateBuild } from '../public/src/vehicle-templates.js';

const VERBOSE = process.argv.includes('--verbose');
let passed = 0;
function check(name, fn) {
  fn();
  passed += 1;
  console.log(`  ok  ${name}`);
}

// ---------------------------------------------------------------------------
// Metrics (all oriented so that higher is better)
// ---------------------------------------------------------------------------

function climbGrade(spec, surface) {
  const mat = materialFor(surface);
  const dl = drivelineFromSpec(spec);
  const m = spec.mass;
  const first = gearTable(spec)[0];
  const mode = spec.drivetrainMode === 'SELECT_4WD' ? '4WD' : spec.drivetrainMode;
  const share = DRIVEN_AXLE_SHARE[mode] ?? 1;
  const grip = mat.grip * mechGripFor(spec, surface);
  const c0 = mat.c0 * mechOf(spec, 'rollResist');
  const engine = engineDriveForce(dl, first.torqueMult, 0, 0, { gear: 1 });
  let lo = 0;
  let hi = 3;
  for (let i = 0; i < 40; i++) {
    const g = (lo + hi) / 2;
    const c = 1 / Math.sqrt(1 + g * g);
    const drive = Math.min(engine, grip * GRAVITY * m * share * c);
    if (drive >= m * (GRAVITY * g * c + c0 * c)) lo = g;
    else hi = g;
  }
  return lo;
}

function metrics(build) {
  const stats = computeBuildStats(build);
  const spec = applyBuildToSpec(VEHICLES[0], stats);
  const gears = gearTable(spec);
  const top = gears[Math.min(gears.length, spec.maxGears) - 1];
  const dl = drivelineFromSpec(spec);
  const v = spec.topSpeed * 0.8;
  const topRpm = gearRpm(v, spec.topSpeed, top.maxSpeedFrac);
  return {
    stats,
    spec,
    m: {
      rated: spec.topSpeed,
      geared: spec.gearedTopSpeed,
      reach: spec.topSpeed * top.maxSpeedFrac * (1 + 1 / OVER_REV_FALLOFF),
      // Engine pull through 1st gear (what gearing and torque change). The garage LAUNCH figure
      // (spec.accel) is this capped by pavement traction, which a gearing swap cannot move.
      launch: Math.max(0, gears[0].torqueMult * spec.T - C_ROLL_PAVEMENT * mechOf(spec, 'rollResist') * spec.mass) / spec.mass,
      climbDirt: climbGrade(spec, 'DIRT'),
      climbMud: climbGrade(spec, 'MUD'),
      climbPaved: climbGrade(spec, 'PAVEMENT'),
      coast: -engineBrakeForce(dl, spec.topSpeed, top.torqueMult, Math.min(1, topRpm), 0, mechOf(spec, 'engineBrake')) / spec.mass,
      handling: spec.handlingFactor,
      lift: spec.liftFactor,
      landing: landingSafeSpeed(spec.liftFactor, mechOf(spec, 'travel')),
      lightness: -stats.totalWeight,
      wearArmor: stats.wearArmor,
      impactArmor: stats.impactArmor,
      // Resolved tire x driveline grip on each ground (rain only changes pavement).
      gripPaved: mechGripFor(spec, 'PAVEMENT'),
      gripWet: mechGripFor(spec, 'PAVEMENT', true),
      gripTrack: mechGripFor(spec, 'DIRT_TRACK'),
      gripLoose: mechGripFor(spec, 'DIRT'),
      gripRocks: mechGripFor(spec, 'ROCKS'),
      gripMud: mechGripFor(spec, 'MUD'),
      gripIce: mechGripFor(spec, 'ICE'),
      roll: -mechOf(spec, 'rollResist'),
      smooth: -mechOf(spec, 'damping'),
      skid: mechOf(spec, 'skid'),
      steer: -mechOf(spec, 'yawRamp'),
      downforce: mechOf(spec, 'downforce'),
      noBind: -mechOf(spec, 'bind'),
      shift: -mechOf(spec, 'shiftTime'),
    },
  };
}

const EPS = 1e-9;
function diff(a, b) {
  const out = {};
  for (const k of Object.keys(a)) out[k] = b[k] - a[k];
  return out;
}

// ---------------------------------------------------------------------------
// Reference builds
// ---------------------------------------------------------------------------

function template(id) {
  const tpl = getTemplateById(id);
  assert.ok(tpl, `missing template ${id}`);
  return instantiateTemplateBuild(tpl, { quality: 'STANDARD' });
}

const BASES = ['premade_suv_4dr_standard', 'premade_truck_standard', 'premade_cars_standard'].map(template);

function swapped(base, part) {
  const b = structuredClone(base);
  if (part.slot === 'options') {
    const opts = Array.isArray(b.parts.options) ? b.parts.options : Object.values(b.parts.options || {});
    const has = opts.some((o) => o && o.partId === part.id);
    if (has) return null;
    b.parts.options = [...opts, { uid: `test_${part.id}`, partId: part.id, quality: 'STANDARD' }];
  } else {
    const cur = b.parts[part.slot];
    if (cur && cur.partId === part.id) return b;
    b.parts[part.slot] = { uid: `test_${part.id}`, partId: part.id, quality: 'STANDARD' };
  }
  return b;
}

function withoutOption(base, partId) {
  const b = structuredClone(base);
  const opts = Array.isArray(b.parts.options) ? b.parts.options : Object.values(b.parts.options || {});
  b.parts.options = opts.filter((o) => o && o.partId !== partId);
  return b;
}

function legalOn(base, part) {
  const res = checkPartRequirements ? checkPartRequirements(part.id, base) : { ok: true };
  return !res || res.ok !== false;
}

/** Reference build that can take this part. */
function baseFor(part) {
  return BASES.find((b) => legalOn(b, part)) || BASES[0];
}

// Intended effect of each specialized part: [metric, +1 better / -1 worse] relative to the slot
// reference (or to not fitting the option). The first entry is the benefit, later entries are
// drawbacks the part must show.
const SLOT_REFERENCE = {
  engine: 'engine_medium', transmission: 'trans_auto_med', drivetrain: 'drivetrain_rwd', tires: 'tires_32',
  suspension: 'suspension_spring_shocks', steering: 'steering_pitman',
};
// Gearbox variants are compared with the medium box of their own kind.
const REFERENCE_OVERRIDE = {
  trans_od_low: 'trans_od_med', trans_od_high: 'trans_od_med',
  trans_man_low: 'trans_man_med', trans_man_high: 'trans_man_med',
};
const INTENT = {
  engine_light: [['lightness', +1], ['climbPaved', -1]],
  engine_v8: [['rated', +1], ['lightness', -1]],
  engine_diesel: [['climbDirt', +1], ['coast', -1], ['lightness', -1]],
  trans_auto_low: [['launch', +1], ['reach', -1]],
  trans_auto_high: [['reach', +1], ['launch', -1]],
  trans_od_med: [['reach', +1], ['rated', -1]],
  trans_od_low: [['launch', +1], ['reach', -1]],
  trans_od_high: [['reach', +1], ['launch', -1]],
  trans_man_low: [['launch', +1], ['reach', -1]],
  trans_man_high: [['reach', +1], ['launch', -1]],
  drivetrain_awd: [['climbMud', +1], ['lightness', -1]],
  drivetrain_4wd_tcase: [['climbDirt', +1], ['handling', -1]],
  drivetrain_4wd_select: [['climbDirt', +1], ['lightness', -1]],
  drivetrain_fwd: [['lightness', +1], ['handling', -1]],
  ...Object.fromEntries([28, 32, 36, 40].flatMap((size) => {
    // Against the 32" Rally reference: the tread sets the grips, the size its own drawback.
    const id = (tread) => ({ '28street': 'tires_28', '32rally': 'tires_32', '36mud': 'tires_36', '40crawler': 'tires_40' }[size + tread] || `tires_${size}_${tread}`);
    const sizeCost = size === 28 ? [['lift', -1]] : size === 32 ? [] : [['handling', -1], ['lightness', -1]];
    const rows = [
      [id('street'), [['gripPaved', +1], ['gripMud', -1], ['gripRocks', -1], ...sizeCost]],
      [id('mud'), [['gripMud', +1], ['gripWet', +1], ['gripIce', +1], ['gripPaved', -1], ['roll', -1], ...sizeCost]],
      [id('crawler'), [['gripRocks', +1], ['gripPaved', -1], ['gripWet', -1], ['roll', -1], ...sizeCost]],
    ];
    if (size !== 32) rows.push([id('rally'), size === 28 ? [['handling', +1], ['lift', -1]] : [['lift', +1], ...sizeCost]]);
    return rows;
  })),
  suspension_coilovers: [['handling', +1], ['landing', -1]],
  suspension_bypass: [['landing', +1], ['lightness', -1]],
  suspension_leaf: [['impactArmor', +1], ['smooth', -1]],
  steering_rack: [['steer', +1], ['lift', -1]],
  steering_hydro: [['steer', +1], ['lightness', -1]],
  opt_turbo: [['rated', +1], ['lightness', -1]],
  opt_supercharger: [['launch', +1], ['lightness', -1]],
  opt_lockers: [['climbMud', +1], ['noBind', -1]],
  opt_long_arms: [['landing', +1], ['handling', -1]],
  opt_sway_bars: [['handling', +1], ['landing', -1]],
  opt_skid_plate: [['skid', +1], ['lightness', -1]],
  opt_sliders: [['skid', +1], ['handling', -1]],
  opt_spoiler: [['downforce', +1], ['rated', -1]],
  opt_side_skirts: [['downforce', +1], ['lift', -1]],
};

console.log('Part specialization (Phase 7)\n');

check('every mech block is legal; profiles stack the same in any install order', () => {
  for (const part of PARTS_LIST) {
    if (!part.mech) continue;
    const res = validateMechBlock(part.mech, part.id);
    assert.ok(res.ok, res.errors.join('; '));
  }
  const parts = PARTS_LIST.filter((p) => p.mech);
  const contribs = parts.map((p, i) => ({ id: p.id, mech: p.mech, posMult: i % 2 ? 1.2 : 0.8, broken: i % 7 === 0 }));
  const a = combineMech(contribs);
  const b = combineMech([...contribs].reverse());
  const c = combineMech([...contribs.slice(5), ...contribs.slice(0, 5)]);
  assert.deepEqual(a, b);
  assert.deepEqual(a, c);
  for (const f of MECH_FIELD_NAMES) {
    assert.ok(a[f] >= MECH_FIELDS[f].min && a[f] <= MECH_FIELDS[f].max, `${f} out of range after stacking`);
  }
  assert.equal(validateMechBlock({ gripMud: 9 }, 'x').ok, false, 'out-of-range field rejected');
  assert.equal(validateMechBlock({ warpDrive: 1 }, 'x').ok, false, 'unknown field rejected');
  assert.equal(validateMechBlock({ gripMud: NaN }, 'x').ok, false, 'non-finite field rejected');
});

const report = [];
check('one-swap: each specialized part moves its intended metric and shows its drawback', () => {
  for (const [partId, intent] of Object.entries(INTENT)) {
    const part = PARTS_CATALOG[partId];
    assert.ok(part, `unknown part ${partId}`);
    const base = baseFor(part);
    let before;
    let after;
    if (part.slot === 'options') {
      before = metrics(withoutOption(base, partId)).m;
      after = metrics(swapped(withoutOption(base, partId), part)).m;
    } else {
      const ref = PARTS_CATALOG[REFERENCE_OVERRIDE[partId] || SLOT_REFERENCE[part.slot]];
      before = metrics(swapped(base, ref)).m;
      after = metrics(swapped(base, part)).m;
    }
    const d = diff(before, after);
    const [[benefit, dir], ...drawbacks] = intent;
    assert.ok(d[benefit] * dir > EPS, `${partId}: ${benefit} should ${dir > 0 ? 'rise' : 'fall'} (moved ${d[benefit]})`);
    for (const [metric, sign] of drawbacks) {
      if (sign === 0) continue;
      assert.ok(d[metric] * sign > EPS, `${partId}: drawback ${metric} should ${sign > 0 ? 'rise' : 'fall'} (moved ${d[metric]})`);
    }
    const worse = Object.entries(d).filter(([, v]) => v < -EPS).map(([k]) => k);
    assert.ok(worse.length > 0, `${partId}: shows no drawback at all`);
    report.push(`${partId.padEnd(24)} +${benefit} ${d[benefit].toFixed(3).padStart(8)}  worse: ${worse.join(', ')}`);
  }
});
if (VERBOSE) console.log(report.map((l) => `      ${l}`).join('\n'));

check('no part dominates a same-slot part that costs as much or more', () => {
  const slots = [...new Set(PARTS_LIST.filter((p) => p.required).map((p) => p.slot))];
  for (const slot of slots) {
    const parts = PARTS_LIST.filter((p) => p.slot === slot);
    const base = baseFor(parts[0]);
    const rows = parts.filter((p) => legalOn(base, p)).map((p) => ({ p, m: metrics(swapped(base, p)).m }));
    for (const a of rows) {
      for (const b of rows) {
        if (a === b || a.p.baseCost > b.p.baseCost) continue;
        // Different kinds of part (auto vs manual, drive modes) offer a feature the metrics cannot rank.
        const kindA = `${a.p.meta?.transmissionMode ?? ''}|${a.p.meta?.maxGears ?? ''}|${a.p.meta?.drivetrainMode ?? ''}`;
        const kindB = `${b.p.meta?.transmissionMode ?? ''}|${b.p.meta?.maxGears ?? ''}|${b.p.meta?.drivetrainMode ?? ''}`;
        if (kindA !== kindB) continue;
        const d = diff(b.m, a.m); // a - b
        const allNoWorse = Object.values(d).every((v) => v >= -EPS);
        const someBetter = Object.values(d).some((v) => v > EPS);
        assert.ok(!(allNoWorse && someBetter),
          `${a.p.id} (${a.p.baseCost}) dominates ${b.p.id} (${b.p.baseCost}) in ${slot}`);
      }
    }
  }
});

check('mech benefits scale with quality, drawbacks do not; broken parts keep only drawbacks', () => {
  const mech = { gripMud: 1.5, gripPaved: 0.94, finalDrive: 0.92 };
  const low = adjustMechBlock(mech, QUALITIES.LOW.posMult);
  const high = adjustMechBlock(mech, QUALITIES.HIGH.posMult);
  assert.ok(high.gripMud > low.gripMud, 'benefit scales');
  assert.equal(high.gripPaved, low.gripPaved, 'drawback fixed');
  assert.equal(high.finalDrive, low.finalDrive, 'tradeoff fixed');
  const broken = adjustMechBlock(mech, 1, true);
  assert.equal(broken.gripMud, undefined, 'broken part loses its benefit');
  assert.equal(broken.gripPaved, 0.94, 'broken part keeps its drawback');
  // End to end: a broken 40" tyre keeps rolling resistance, loses mud and rock grip.
  const base = swapped(BASES[0], PARTS_CATALOG.tires_40);
  const intact = metrics(base).spec;
  base.parts.tires.broken = true;
  const brk = metrics(base).spec;
  assert.ok(mechGripFor(brk, 'MUD') < mechGripFor(intact, 'MUD'));
  assert.ok(mechGripFor(brk, 'ROCKS') < mechGripFor(intact, 'ROCKS'));
  assert.equal(brk.mechRollResist, intact.mechRollResist);
});

check('sim hook outputs are range-checked: non-finite rejected, out of range clamped', () => {
  hookGuard.rejected = 0;
  hookGuard.clamped = 0;
  const prev = { frontBrakeFactor: 1.1, gearWheel: 50 };
  const out = sanitizeSimResult('onComputeBuildStats', 'test_part', prev, { frontBrakeFactor: 9, gearWheel: NaN });
  assert.equal(out.frontBrakeFactor, 2);
  assert.equal(out.gearWheel, 50);
  assert.equal(hookGuard.clamped, 1);
  assert.equal(hookGuard.rejected, 1);
  const compiled = {
    sim: {
      onPowerAndTorque: [
        { partId: 'a', slot: 'engine', quality: 'STANDARD', mode: 'modify', priority: 0, handler: (ctx, cur) => ({ ...cur, gearWheel: -5 }) },
        { partId: 'b', slot: 'engine', quality: 'STANDARD', mode: 'multiply', priority: 1, handler: () => ({ gearWheel: Infinity }) },
      ],
    },
  };
  const res = runPartHook(compiled, 'sim', 'onPowerAndTorque', {}, { gearWheel: 40 });
  assert.equal(res.gearWheel, 0, 'modify result clamped to 0; non-finite multiply ignored');
  // The shipped catalog never trips the guard on a build.
  hookGuard.rejected = 0;
  hookGuard.clamped = 0;
  for (const b of BASES) computeBuildStats(b);
  assert.equal(hookGuard.rejected + hookGuard.clamped, 0, `shipped hooks tripped the guard: ${hookGuard.last}`);
});

console.log(`\n${passed} part specialization checks passed.`);
