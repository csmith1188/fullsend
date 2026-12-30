// Phase 4 invariants: one damage path, and terrain contact that never feels heightmap quantization.
//
//   node tools/test-damage-paths.mjs
//
// 1. Source check: no integrity is subtracted outside sim/damage-model.js. The only other writes
//    allowed are the listed resets / restores (wreck, part-break restore, pit repair, server sync,
//    replay checkpoints, race start, garage) and they never subtract.
// 2. Footprint: a smooth ramp stored as 8-bit heights (quantized, bilinearly read) has zero
//    roughness, zero kink and zero axle compression; the same ramp as rg16 too.
// 3. Geometry damage takes no material input: identical footprints give identical rates.
// 4. resolveDamage runs the part hook once per event and floors non-lethal wear at zero.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  sampleFootprint, axleCompression, geometryDamageRates, abrasionRate, heightQuantum,
} from '../public/src/sim/terrain-contact.js';
import { resolveDamage, DAMAGE_CAUSES, setDamageObserver } from '../public/src/sim/damage-model.js';
import { MATERIALS } from '../public/src/sim/materials.js';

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
  assert.ok(abrasionRate(MATERIALS.ROCKS.abrasion, 150) >= 2.5 * abrasionRate(MATERIALS.DIRT.abrasion, 150));
});

// ---- 4. Resolver ------------------------------------------------------------------------------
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
