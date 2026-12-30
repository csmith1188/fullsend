// Phase 6 invariants: stat soft caps, intrinsic drawbacks, chassis physical properties.
//
//   node tools/test-soft-caps.mjs
//
// 1. The curve: strictly increasing, bounded by the soft floor and ceiling (never reached over any
//    reachable raw total), identical to the legacy linear mapping through the middle 60%, and
//    continuous in value and slope at both knees.
// 2. Positive marginal value at the extremes: for every shared template, the starter, and greedy
//    best/worst builds for each stat, one more raw point raises (one less lowers) the effective norm
//    and the physics quantity it drives (Power -> P and rated speed, Torque -> low-rpm torque,
//    Handling -> handling factor and turn rate, Lift -> liftFactor, landing safe speed and
//    bottom-out capacity).
// 3. Install order does not matter: permuting a build's parts gives identical stats and spec.
// 4. Intrinsic drawbacks are the same at every quality; benefits and non-intrinsic drawbacks scale.
// 5. Chassis physical properties: advantages scale with chassis quality, drawbacks do not; a
//    mid-range STANDARD build matches the legacy chassis bonuses (rated speed, launch, handling, lift).
import assert from 'node:assert/strict';
import { loadSim, labBuilds } from './physics-lab/lib.mjs';

const sim = await loadSim();
const { parts, config, physics: P } = sim;
const C = await import('../public/src/sim/constants.js');
const TC = await import('../public/src/sim/terrain-contact.js');
const JP = await import('../public/src/sim/jump-predictor.js');
const builds = labBuilds(sim);
const STATS = ['handling', 'lift', 'power', 'torque'];
let passed = 0;
const check = (name, fn) => {
  fn();
  passed += 1;
  console.log(`  ok  ${name}`);
};

// Reachable raw totals: every slot's most extreme option at the quality that stretches it most.
function greedyBuild(stat, sign, quality) {
  const installed = {};
  for (const slot of parts.REQUIRED_SLOTS) {
    const opts = parts.getPartsForSlot(slot.key);
    const best = opts.reduce((a, b) => (sign * (b.effects[stat] || 0) > sign * (a.effects[stat] || 0) ? b : a));
    installed[slot.key] = { uid: `g_${slot.key}`, partId: best.id, quality, broken: false };
  }
  const options = parts.getPartsForSlot('options').filter((p) => sign * (p.effects[stat] || 0) > 0);
  installed.options = options.map((p, i) => ({ uid: `g_opt_${i}`, partId: p.id, quality, broken: false }));
  const chassisId = Object.keys(parts.CHASSIS_CATALOG).reduce((a, b) => {
    const pa = parts.CHASSIS_PHYSICAL[a];
    const pb = parts.CHASSIS_PHYSICAL[b];
    return stat === 'lift' && sign * pb.clearance > sign * pa.clearance ? b : a;
  });
  return { id: `greedy_${stat}_${sign > 0 ? 'max' : 'min'}`, chassisId, chassisQuality: quality, parts: installed };
}

const extremes = [];
for (const stat of STATS) {
  extremes.push(greedyBuild(stat, 1, 'HIGH'));
  extremes.push(greedyBuild(stat, -1, 'LOW'));
}
const allBuilds = [...Object.values(builds), ...extremes];

check('curve: increasing, bounded, linear in the middle 60%, smooth at the knees', () => {
  for (const stat of STATS) {
    const cfg = parts.STAT_NORM_CONFIG[stat];
    const span = cfg.maxNorm - cfg.minNorm;
    const kneeLo = cfg.minNorm + C.STAT_SOFT_KNEE * span;
    const kneeHi = cfg.maxNorm - C.STAT_SOFT_KNEE * span;
    const rawLo = Math.min(...extremes.map((b) => parts.computeBuildStats(b).totals[stat])) - 2;
    const rawHi = Math.max(...extremes.map((b) => parts.computeBuildStats(b).totals[stat])) + 2;
    let prev = -Infinity;
    for (let raw = rawLo; raw <= rawHi; raw += 0.05) {
      const n = parts.softStatNorm(stat, raw);
      assert.ok(n > prev, `${stat}: not increasing at raw ${raw.toFixed(2)}`);
      assert.ok(n > C.STAT_SOFT_FLOOR && n < C.STAT_SOFT_CEILING, `${stat}: ${n} reaches a bound at raw ${raw.toFixed(2)}`);
      const lin = cfg.base + raw * cfg.slope;
      if (lin >= kneeLo && lin <= kneeHi) assert.ok(Math.abs(n - lin) < 2e-6, `${stat}: middle changed at raw ${raw.toFixed(2)}`);
      prev = n;
    }
    for (const knee of [kneeLo, kneeHi]) {
      const rawK = (knee - cfg.base) / cfg.slope;
      const h = 0.01;
      const left = (parts.softStatNorm(stat, rawK) - parts.softStatNorm(stat, rawK - h)) / h;
      const right = (parts.softStatNorm(stat, rawK + h) - parts.softStatNorm(stat, rawK)) / h;
      assert.ok(Math.abs(left - right) < 0.02 * cfg.slope + 2e-4, `${stat}: slope jumps at the knee ${knee}`);
      assert.ok(Math.abs(parts.softStatNorm(stat, rawK + 1e-7) - parts.softStatNorm(stat, rawK - 1e-7)) < 2e-6, `${stat}: value jumps at the knee`);
    }
  }
});

// One raw point more / less on `stat`, everything else equal.
function specWithRawShift(build, stat, dRaw) {
  const st = parts.computeBuildStats(build);
  const offset = stat === 'lift' ? st.chassisPhysical.clearance : 0;
  const norm = parts.softStatNorm(stat, st.totals[stat] + dRaw, offset);
  const shifted = { ...st, [`${stat}Norm`]: norm };
  return { norm, spec: config.applyBuildToSpec(config.VEHICLES[0], shifted) };
}
const driven = {
  power: (s) => [s.P, s.topSpeed],
  torque: (s) => [s.T],
  handling: (s) => [s.handlingFactor, s.handling],
  lift: (s) => [s.liftFactor, JP.landingSafeSpeed(s.liftFactor), TC.bottomOutCapacity(s.liftFactor)],
};

check('every point counts at the extremes of every build (effective norm and the physics it drives)', () => {
  for (const build of allBuilds) {
    const st = parts.computeBuildStats(build);
    if (st.suspensionBroken) continue;
    for (const stat of STATS) {
      const base = specWithRawShift(build, stat, 0);
      const up = specWithRawShift(build, stat, 1);
      const down = specWithRawShift(build, stat, -1);
      assert.ok(up.norm > base.norm && down.norm < base.norm, `${build.id} ${stat}: norm flat (${down.norm}, ${base.norm}, ${up.norm})`);
      const b = driven[stat](base.spec);
      const u = driven[stat](up.spec);
      const d = driven[stat](down.spec);
      b.forEach((v, i) => {
        assert.ok(u[i] > v, `${build.id} ${stat}: +1 point does not raise quantity ${i} (${v} -> ${u[i]})`);
        assert.ok(d[i] < v, `${build.id} ${stat}: -1 point does not lower quantity ${i} (${v} -> ${d[i]})`);
      });
      assert.ok(st.statDetails[stat].marginal > 0 && st.statDetails[stat].marginalDown > 0, `${build.id} ${stat}: reported marginal not positive`);
    }
  }
});

check('install order does not change stats or spec', () => {
  for (const build of Object.values(builds)) {
    const reversed = { ...build, parts: Object.fromEntries(Object.entries(build.parts).reverse()) };
    if (Array.isArray(build.parts.options)) reversed.parts.options = [...build.parts.options].reverse();
    const a = parts.computeBuildStats(build);
    const b = parts.computeBuildStats(reversed);
    for (const k of ['handlingNorm', 'liftNorm', 'powerNorm', 'torqueNorm', 'totalWeight', 'impactArmor', 'wearArmor']) assert.ok(Math.abs(a[k] - b[k]) <= 1e-12 * Math.max(1, Math.abs(a[k])), `${build.id} ${k}: ${a[k]} vs ${b[k]}`); // sums of three or more parts differ in the last bit
    const sa = config.applyBuildToSpec(config.VEHICLES[0], a);
    const sb = config.applyBuildToSpec(config.VEHICLES[0], b);
    for (const k of ['P', 'T', 'topSpeed', 'handlingFactor', 'liftFactor', 'cda']) assert.equal(sa[k], sb[k], `${build.id} spec ${k}`);
  }
});

check('intrinsic drawbacks do not change with quality; benefits and plain drawbacks do', () => {
  let intrinsicSeen = 0;
  const physicalSeen = new Set();
  for (const def of parts.PARTS_LIST) {
    for (const [stat, v] of Object.entries(def.effects)) {
      const at = (q) => parts.getAdjustedEffects(def.effects, q, def.intrinsic)[stat];
      if (v < 0 && parts.isIntrinsicDrawback(def.intrinsic, stat)) {
        intrinsicSeen += 1;
        assert.equal(at('LOW'), v, `${def.id} ${stat} LOW`);
        assert.equal(at('HIGH'), v, `${def.id} ${stat} HIGH`);
      } else if (Array.isArray(def.intrinsic) && def.intrinsic.includes(stat)) {
        // A named benefit is physical too (tire diameter): fixed at every quality.
        physicalSeen.add(def.slot);
        assert.equal(at('LOW'), v, `${def.id} ${stat} LOW`);
        assert.equal(at('HIGH'), v, `${def.id} ${stat} HIGH`);
      } else if (v < 0) {
        assert.ok(at('HIGH') > v && at('LOW') < v, `${def.id} ${stat}: plain drawback should scale`);
      } else {
        assert.ok(at('HIGH') > v && at('LOW') < v, `${def.id} ${stat}: benefit should scale`);
      }
    }
  }
  assert.ok(intrinsicSeen > 15, 'catalog declares intrinsic drawbacks');
  assert.deepEqual([...physicalSeen], ['tires'], 'only tire size declares fixed benefits');
  const drum = parts.PARTS_CATALOG.front_brakes_drum;
  assert.ok(!parts.isIntrinsicDrawback(drum.intrinsic, 'handling'), 'drum brake handling stays quality-scaled');
});

check('chassis physical properties: advantages scale with quality, drawbacks are fixed', () => {
  for (const [id, base] of Object.entries(parts.CHASSIS_PHYSICAL)) {
    const lo = parts.chassisPhysical(id, 'LOW');
    const std = parts.chassisPhysical(id, 'STANDARD');
    const hi = parts.chassisPhysical(id, 'HIGH');
    assert.deepEqual(std, { ...base }, `${id} STANDARD`);
    const better = { cda: -1, yawInertia: -1, clearance: 1, axleRatio: 1 };
    const neutral = { cda: 1, yawInertia: 1, clearance: 0, axleRatio: 1 };
    for (const [k, dir] of Object.entries(better)) {
      const adv = dir * (base[k] - neutral[k]) > 0;
      if (adv) assert.ok(dir * (hi[k] - std[k]) > 0 && dir * (std[k] - lo[k]) > 0, `${id} ${k}: advantage should scale`);
      else assert.ok(hi[k] === base[k] && lo[k] === base[k], `${id} ${k}: drawback should be fixed`);
    }
  }
});

check('mid-range STANDARD builds match the legacy chassis bonuses', () => {
  // A neutral build (all stats mid-range) on each chassis vs the SUV plus the legacy stat bonus.
  const legacy = { cars: { handling: 2, power: 2, lift: -2 }, compact_2dr: { handling: 1, lift: -1 }, suv_4dr: {}, truck: { handling: -1, power: -1, lift: 1, torque: 1 } };
  const mid = { handling: 2, lift: 5, power: 3, torque: 4 };
  for (const [chassisId, bonus] of Object.entries(legacy)) {
    const physical = parts.chassisPhysical(chassisId, 'STANDARD');
    const stats = (offsets, phys) => {
      const st = { totalWeight: 4600, maxWeight: 5900, isOverweight: false, overweightRatio: 0, chassisPhysical: phys };
      for (const s of STATS) st[`${s}Norm`] = parts.softStatNorm(s, mid[s] + (offsets[s] || 0), s === 'lift' && phys ? phys.clearance : 0);
      return config.applyBuildToSpec(config.VEHICLES[0], st);
    };
    const now = stats({}, physical);
    const old = stats(bonus, null);
    const near = (a, b, tol) => Math.abs(a / b - 1) <= tol;
    assert.ok(near(now.topSpeed, old.topSpeed, 0.01), `${chassisId} rated ${now.topSpeed} vs ${old.topSpeed}`);
    assert.ok(near(now.accel, old.accel, 0.01), `${chassisId} launch ${now.accel} vs ${old.accel}`);
    assert.ok(near(now.handlingFactor, old.handlingFactor, 0.01), `${chassisId} handling ${now.handlingFactor} vs ${old.handlingFactor}`);
    assert.ok(Math.abs(now.liftFactor - old.liftFactor) < 0.005, `${chassisId} lift ${now.liftFactor} vs ${old.liftFactor}`);
  }
});

console.log(`\n${passed} soft-cap checks passed.`);
