// Phase 4 invariants: one damage path, and terrain contact that never feels heightmap quantization.
//
//   node tools/test-damage-paths.mjs
//
// 1. Source check: no integrity is subtracted outside sim/damage-model.js. The only other writes
//    allowed are the listed resets / restores (wreck, part-break restore, pit repair, server sync,
//    replay checkpoints, race start, garage) and they never subtract.
// 2. Footprint: a smooth quantized ramp (8-bit and rg16) has zero roughness, zero kink and
//    zero axle compression once the absolute deadbands are applied.
// 3. Geometry damage takes no material input: identical footprints give identical rates.
// 4. Loose climbs: drive traction falls on steep loose ground only, a stalled car rolls back, brakes
//    still hold, and the route model's climb limit is the one the racer step has.
// 5. resolveDamage runs the part hook once per event and floors non-lethal wear at zero.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  sampleFootprint, axleCompression, geometryDamageRates, abrasionRate, heightQuantum, bottomOutCapacity, bellyClearance, roughAbsorb,
} from '../public/src/sim/terrain-contact.js';
import { resolveDamage, DAMAGE_CAUSES, setDamageObserver } from '../public/src/sim/damage-model.js';
import { MATERIALS, abrasionOn, climbTraction } from '../public/src/sim/materials.js';
import { GRAVITY } from '../public/src/sim/constants.js';
import { maxClimbGrade } from '../public/src/sim/route-model.js';
import { VEHICLES, applyBuildToSpec } from '../public/src/config.js';
import { computeBuildStats } from '../public/src/parts-data.js';
import { instantiateTemplateBuild } from '../public/src/vehicle-templates.js';
import { REFERENCE_TEMPLATES } from './physics-lab/reference-builds.mjs';
import { createRacer, stepRacerPhysics, restingHeightAt } from '../public/src/physics.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let passed = 0;
const check = (name, fn) => {
  fn();
  passed += 1;
  console.log(`  ok  ${name}`);
};

// ---- 1. Source check -------------------------------------------------------------------------
const SCAN = ['public/src', 'server'];
const files = [];
const walk = (dir) => {
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = path.join(dir, e.name);
    if (e.isDirectory()) walk(rel);
    else if (/\.(m?js)$/.test(e.name)) files.push(rel.split(path.sep).join('/'));
  }
};
SCAN.forEach(walk);

// Assignments that are not damage (resets, restores, sync). Matched against the trimmed line.
const ALLOWED_ASSIGN = [
  /^racer\.integrity = 0;$/,                                         // wreck / deferred break
  /^racer\.integrity = restoreIntegrity;$/,                          // part-break restore
  /^racer\.integrity = clamp\(breakRes\.restoreIntegrity, 0, 100\);$/,
  /^racer\.integrity = Math\.min\(100, racer\.integrity \+ 42 \* dt\);$/, // pit repair
  /^racer\.integrity = PIT_REPAIR_INTEGRITY;$/,                       // pit strip traded a full bar for a part
  /integrity = 100;$/,                                               // garage / spawn resets
  /integrity = Math\.max\(p\.integrity, 25\);$/,                     // practice floor
  /integrity = rec\.p[12];$/,                                        // checkpoint restore
  /^r\.integrity = s\.integrity;$/,                                  // online snapshot sync
  /^if \(Number\.isFinite\(startInt\)\) racer\.integrity = clamp\(startInt, 1, 100\);$/,
  /^r\.integrity = q6\(r\.integrity\);$/,                            // quantization
  /^r\.integrity = cint;$/,                                          // replay checkpoint
];

check('no integrity subtraction outside the damage resolver', () => {
  const offenders = [];
  for (const f of files) {
    if (f === 'public/src/sim/damage-model.js') continue;
    const lines = fs.readFileSync(path.join(ROOT, f), 'utf8').split(/\r?\n/);
    lines.forEach((raw, i) => {
      const line = raw.trim();
      if (line.startsWith('//') || line.startsWith('*')) return;
      if (/\.integrity\s*-=/.test(line) || /\.integrity\s*=\s*Math\.max\(0,\s*\w+\.integrity\s*-/.test(line)) {
        offenders.push(`${f}:${i + 1}: ${line}`);
        return;
      }
      if (/\.integrity\s*=(?!=)/.test(line) && !ALLOWED_ASSIGN.some((re) => re.test(line))) {
        offenders.push(`${f}:${i + 1}: ${line}`);
      }
    });
  }
  assert.deepEqual(offenders, [], `integrity written outside the resolver:\n${offenders.join('\n')}`);
});

// ---- 2. Footprint deadband ------------------------------------------------------------------
function quantizedRampTrack({ levels, maxHeight, grade, size = 64 }) {
  const values = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const h = 4 + grade * x;
      values[y * size + x] = Math.round((h / maxHeight) * levels) * (maxHeight / levels);
    }
  }
  return {
    heightValues: values,
    mapDef: { maxHeight, heightEncoding: levels === 255 ? undefined : 'rg16' },
    getHeightAt(x, y) {
      const cx = Math.max(0, Math.min(size - 1.001, x));
      const cy = Math.max(0, Math.min(size - 1.001, y));
      const x0 = cx | 0;
      const y0 = cy | 0;
      const fx = cx - x0;
      const fy = cy - y0;
      const v = (i, j) => values[(y0 + j) * size + x0 + i];
      const top = v(0, 0) + (v(1, 0) - v(0, 0)) * fx;
      const bot = v(0, 1) + (v(1, 1) - v(0, 1)) * fx;
      return top + (bot - top) * fy;
    },
  };
}

for (const [label, levels, maxHeight] of [['8-bit, max 110', 255, 110], ['8-bit, max 44', 255, 44], ['rg16, max 96', 65535, 96]]) {
  check(`smooth quantized ramp feels smooth (${label})`, () => {
    for (const grade of [0, 0.05, 0.12, 0.3]) {
      const track = quantizedRampTrack({ levels, maxHeight, grade });
      assert.ok(heightQuantum(track) > 0);
      let worstRough = 0;
      let worstKink = 0;
      let worstComp = 0;
      for (let k = 0; k < 400; k++) {
        const x = 16 + (k * 0.0731) % 30;
        const y = 20 + (k * 0.113) % 20;
        const a = (k * 0.37) % (2 * Math.PI);
        const fx = Math.cos(a);
        const fy = Math.sin(a);
        const fp = sampleFootprint(track, x, y, fx, fy, -fy, fx, {});
        worstRough = Math.max(worstRough, fp.roughness);
        worstKink = Math.max(worstKink, Math.abs(fp.kink));
        worstComp = Math.max(worstComp, axleCompression(track, x, y, fx, fy, 250));
      }
      assert.equal(worstRough, 0, `roughness on a ${grade} ramp`);
      assert.equal(worstKink, 0, `kink on a ${grade} ramp`);
      assert.equal(worstComp, 0, `axle compression on a ${grade} ramp`);
    }
  });
}

// ---- 3. Geometry is material-independent ------------------------------------------------------
check('geometry damage takes no material input; abrasion is material-only', () => {
  const fp = { roughness: 1.4, kink: -0.4 };
  const a = geometryDamageRates(fp, 140, 0.2, 700);
  const b = geometryDamageRates({ ...fp }, 140, 0.2, 700);
  assert.deepEqual(a, b);
  assert.ok(a.rough > 0 && a.bottomOut > 0 && a.scrape > 0);
  const lifted = geometryDamageRates(fp, 140, 0.9, 700);
  assert.ok(lifted.rough < a.rough && lifted.bottomOut < a.bottomOut && lifted.scrape < a.scrape, 'Lift lowers every geometry term');
  const slower = geometryDamageRates(fp, 70, 0.2, 700 / 4);
  assert.ok(slower.rough < a.rough && slower.bottomOut < a.bottomOut && slower.scrape < a.scrape, 'slowing lowers every geometry term');
  assert.equal(abrasionRate(MATERIALS.PAVEMENT.abrasion, 150), 0);
  assert.ok(abrasionRate(MATERIALS.ROCKS.abrasion, 150) > abrasionRate(MATERIALS.DIRT.abrasion, 150));
  assert.ok(MATERIALS.DIRT.abrasion > MATERIALS.DIRT.abrasionSmooth);
  assert.ok(MATERIALS.DIRT.abrasion < MATERIALS.OFFROAD.abrasion);
});

check('dirt abrasion: smooth groove, mound flank, and a steady grade is not roughness', () => {
  const D = MATERIALS.DIRT;
  const groove = abrasionOn(D, { cross: 0, roughness: 0, grade: 0 });
  assert.equal(groove, D.abrasionSmooth);
  assert.equal(abrasionOn(D, { cross: 0.05, roughness: 0, grade: 0.6, supportGrade: 0.6 }), groove, 'a steady climb wears like the groove');
  assert.equal(abrasionOn(D, { cross: -0.6, roughness: 0 }), D.abrasion, 'mound flank');
  assert.equal(abrasionOn(D, { cross: 0, roughness: 0.6 }), D.abrasion, 'ruts');
  let last = 0;
  for (let c = 0; c <= 0.6; c += 0.02) {
    const a = abrasionOn(D, { cross: c, roughness: 0 });
    assert.ok(a >= last, 'rises with side slope');
    last = a;
  }
  assert.ok(MATERIALS.DIRT_TRACK.abrasion < groove && D.abrasion < MATERIALS.OFFROAD.abrasion);
  assert.equal(abrasionOn(MATERIALS.ROCKS, { cross: 0, roughness: 0 }), MATERIALS.ROCKS.abrasion, 'other materials ignore the footprint');
});

check('low Lift has little suspension to spare; high Lift keeps its old capacity', () => {
  // The values before v5.31 at Lift 0.95 (a lifted truck or SUV).
  assert.ok(Math.abs(bottomOutCapacity(0.95) / GRAVITY - 5.825) < 0.1);
  assert.ok(Math.abs(bellyClearance(0.95) - 0.775) < 0.05);
  assert.ok(Math.abs(roughAbsorb(0.95) - 1.205) < 0.1);
  for (const f of [bottomOutCapacity, bellyClearance, roughAbsorb]) assert.ok(f(0.05) < 0.4 * f(0.95));
});

// ---- 4. Loose climbs --------------------------------------------------------------------------
const slopeTrack = (surface, grade) => ({
  isRain: false,
  collidableScenery: [],
  branches: [],
  getSurfaceAt: () => surface,
  getHeightAt: (x) => 2000 + grade * x,
  getTerrainHeightAt: (x) => 2000 + grade * x,
  getSlopeAlong: (x, y, fx) => grade * fx,
  findClosestSpline: (x, y) => ({ index: 0, t: 0.5, lateral: 0, point: { tx: 1, ty: 0, x, y } }),
});
const NO_INPUT = { throttle: 0, brake: 0, reverse: false, steer: 0, lean: 0, drift: false, boost: false, shiftUp: false, shiftDown: false, toggle4wd: false };
function driveSlope(templateId, surface, grade, input, { seconds = 4, heading = 0 } = {}) {
  const build = instantiateTemplateBuild(REFERENCE_TEMPLATES.find((t) => t.id === templateId));
  const spec = applyBuildToSpec(VEHICLES[0], computeBuildStats(build));
  const track = slopeTrack(surface, grade);
  const r = createRacer(spec, { x: 0, y: 0, heading, t: 0.5 }, true, 0, restingHeightAt(track, 0, 0, heading), 'AUTO', { build, seed: 1 });
  r.startedRace = true;
  for (let k = 0; k < seconds * 60; k++) stepRacerPhysics(r, { ...NO_INPUT, ...input }, track, 1 / 60, k / 60, [], 3, false);
  return { x: r.x, v: r.vx, r, spec };
}

check('climb traction: full on firm ground, downhill and gentle grades; bounded and smooth on loose climbs', () => {
  for (const name of ['PAVEMENT', 'DIRT_TRACK']) assert.equal(climbTraction(MATERIALS[name], 0.8), 1, name);
  for (const name of ['DIRT', 'ROCKS', 'OFFROAD', 'MUD']) {
    const m = MATERIALS[name];
    assert.equal(climbTraction(m, 0), 1);
    assert.equal(climbTraction(m, -0.6), 1, 'downhill');
    assert.equal(climbTraction(m, 0.20), 1, 'loose climb starts at 20%');
    assert.ok(Math.abs(climbTraction(m, 0.45) - m.climbGrip) < 1e-12, 'fully on by 45%');
    assert.ok(Math.abs(climbTraction(m, 2) - Math.max(0.20, m.climbGrip)) < 1e-12, 'bounded');
    assert.ok(climbTraction(m, 2) >= 0.20 - 1e-12, 'never below 0.20');
    let last = 1;
    for (let g = 0; g <= 1; g += 0.01) {
      const c = climbTraction(m, g);
      assert.ok(c <= last && last - c < 0.03, `${name} at ${g}`);
      last = c;
    }
  }
});

check('a stalled car rolls back, boost cannot beat the traction cap, brakes and parking hold still hold', () => {
  const stalled = driveSlope('benchmark_street_car', 'DIRT', 0.55, { throttle: 1 });
  assert.ok(stalled.v < -10 && stalled.x < -10, `rolled back at full throttle: ${stalled.x.toFixed(1)}`);
  assert.ok(!stalled.r.inReverse && stalled.r.gear >= 1, 'still in a forward gear');
  const boosted = driveSlope('benchmark_street_car', 'DIRT', 0.55, { throttle: 1, boost: true });
  assert.ok(boosted.x < -10, 'boost does not add traction');
  for (const input of [{ brake: 1 }, { drift: true }]) {
    const held = driveSlope('benchmark_lifted_truck', 'DIRT', 0.25, input);
    assert.ok(Math.abs(held.x) < 0.5, `${JSON.stringify(input)} let the truck slide ${held.x.toFixed(2)}`);
  }
  assert.ok(driveSlope('benchmark_lifted_truck', 'DIRT', 0.40, { throttle: 1 }).x > 30, 'the lifted truck climbs 40% dirt');
  assert.ok(driveSlope('benchmark_lifted_truck', 'DIRT', 0.50, { throttle: 1 }).x < 3, 'the lifted truck stalls on 50% dirt');
});

check('automatic reverse: gas + brake with no forward speed, and nothing less', () => {
  const { r } = driveSlope('benchmark_lifted_truck', 'PAVEMENT', 0, {}, { seconds: 0.1 });
  const track = slopeTrack('PAVEMENT', 0);
  let k = 0;
  const step = (input) => stepRacerPhysics(r, { ...NO_INPUT, ...input }, track, 1 / 60, k++ / 60, [], 3, false);
  const both = { throttle: 1, brake: 1 };
  r.vx = 30;
  let stopTicks = 0;
  while (r.vx > 0.001 && stopTicks < 600) {
    step(both);
    if (r.vx > 0.001) assert.ok(!r.inReverse, `reverse while rolling forward at ${r.vx.toFixed(2)}`);
    stopTicks += 1;
  }
  assert.ok(stopTicks < 600, 'gas + brake still brakes to a stop');
  for (let i = 0; i < 60; i++) step(both);
  assert.ok(r.inReverse && r.vx < -2, `gas + brake at rest backs up (${r.vx.toFixed(2)})`);
  step({ brake: 1 });
  assert.ok(!r.inReverse, 'releasing the gas leaves reverse');
  for (let i = 0; i < 300; i++) step({ brake: 1 });
  assert.ok(!r.inReverse && Math.abs(r.vx) < 0.01, 'brake alone stops and holds, however long it is held');
  for (let i = 0; i < 60; i++) step(both);
  assert.ok(r.inReverse, 'reverse engages again');
  step({ throttle: 1 });
  assert.ok(!r.inReverse, 'releasing the brake leaves reverse');
  for (let i = 0; i < 120; i++) step({ throttle: 1 });
  assert.ok(r.vx > 2, 'and the gas drives forward');
  for (let i = 0; i < 600 && r.vx > 0.001; i++) step(both);
  for (let i = 0; i < 30; i++) step(both);
  r.vx = 5;
  step(both);
  assert.ok(!r.inReverse, 'a shove forward leaves reverse');
});

check('the route model and the racer step agree on the steepest loose climb', () => {
  for (const id of ['benchmark_street_car', 'benchmark_rally_compact', 'benchmark_lifted_truck']) {
    for (const surface of ['DIRT', 'ROCKS', 'MUD']) {
      const limit = maxClimbGrade(driveSlope(id, surface, 0, {}, { seconds: 0.1 }).spec, surface);
      assert.ok(driveSlope(id, surface, limit - 0.03, { throttle: 1 }).x > 3, `${id} should climb ${(limit - 0.03).toFixed(2)} ${surface}`);
      assert.ok(driveSlope(id, surface, limit + 0.03, { throttle: 1 }).x < 3, `${id} should not climb ${(limit + 0.03).toFixed(2)} ${surface}`);
    }
  }
});

// ---- 5. Resolver ------------------------------------------------------------------------------
check('resolveDamage: one hook call per event, cause recorded, non-lethal floor', () => {
  let calls = 0;
  const seen = [];
  const racer = {
    integrity: 10,
    finished: false,
    _partHooks: { sim: { onDamageAndDurability: [{ partId: 'test', priority: 0, handler: (ctx, v) => { calls += 1; return { ...v, amount: v.amount * 0.5 }; } }] } },
  };
  setDamageObserver((r, cause, amount) => seen.push([cause, amount]));
  try {
    const one = resolveDamage(racer, 4, DAMAGE_CAUSES.FLANK, 'IMPACT');
    assert.equal(calls, 1);
    assert.equal(one.applied, 2);
    assert.equal(racer.integrity, 8);
    resolveDamage(racer, 100, DAMAGE_CAUSES.BOOST, 'WEAR', { nonLethal: true });
    assert.equal(racer.integrity, 0);
    const fatal = resolveDamage(racer, 2, DAMAGE_CAUSES.WALL, 'IMPACT');
    assert.equal(fatal.fatal, true);
    assert.throws(() => resolveDamage(racer, 1, 'made-up-cause', 'IMPACT'));
    assert.deepEqual(seen.map((s) => s[0]), ['flank', 'boost', 'wall']);
  } finally {
    setDamageObserver(null);
  }
});

console.log(`\nDamage paths: all ${passed} checks passed.`);
