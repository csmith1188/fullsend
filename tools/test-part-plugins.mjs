// Verification suite for Full Send's Modular Part Plugin Architecture & Shared Vehicle Templates.
// Run via: node tools/test-part-plugins.mjs

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  PARTS_CATALOG,
  PARTS_LIST,
  computeBuildStats,
  computeBrakeFactor,
  formatEffectsSummary,
  checkPartRequirements,
} from '../public/src/parts-data.js';
import { validatePartDefinition } from '../public/src/parts-registry.js';
import {
  compilePartHooksFromBuild,
  runSimHook,
  runCosmeticHook,
  hasRacerCapability,
} from '../public/src/part-hooks.js';
import { VEHICLES, AI_BUILD_TEMPLATES, applyBuildToSpec } from '../public/src/config.js';
import { createRacer, handleIntegrityDepleted } from '../public/src/physics.js';
import {
  VEHICLE_TEMPLATES,
  getTemplatesByGroup,
  getTemplatesByRole,
  instantiateTemplateBuild,
} from '../public/src/vehicle-templates.js';
import { isTeacherGarageRole, makeStarterBuild, makeTeacherTestGarageBuilds } from '../server/player-service.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CSV_PATH = path.resolve(__dirname, '../public/data/parts.csv');

function parseCsvLine(line) {
  const out = [];
  let cur = '';
  let inQ = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQ) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') inQ = false;
      else cur += ch;
    } else if (ch === '"') inQ = true;
    else if (ch === ',') { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur);
  return out;
}

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`  [PASS] ${name}`);
}

console.log('Running Full Send Part Plugin & Template Verification...\n');

// Phase 7 (part specialization) re-specced Power/Torque on these parts: the free Torque on tyres,
// lockers and 4WD/AWD drivetrains and the raw Power/Torque on transmissions became mechanical
// profiles (gearing, grip per material, low range), and the diesel/V8 pair was split into pull vs
// top end. Prices, weights, IDs and every other stat still match the legacy CSV (decision D5).
const PHASE7_POWER_TORQUE_RESPEC = new Set([
  'engine_v8', 'engine_diesel',
  'trans_auto_low', 'trans_auto_high', 'trans_man_low', 'trans_man_high', 'trans_od_low', 'trans_od_high',
  'drivetrain_awd', 'drivetrain_4wd_tcase', 'drivetrain_4wd_select', 'opt_lockers',
  'tires_28', 'tires_36', 'tires_40',
]);
// The quality / stat progression rebalance removed redundant bonuses that stacked on parts whose real
// job is elsewhere (braking, skid protection, crawl gearing). These are the only other differences
// from the legacy CSV, with their exact new values.
const PROGRESSION_RESPEC = {
  front_brakes_disc: { handling: 0.5 },
  rear_brakes_disc: { handling: 0.5 },
  front_brakes_drum: { wearArmor: 0 },
  rear_brakes_drum: { wearArmor: 0 },
  steering_hydro: { lift: 0 },
  steering_pitman: { lift: 0 },
  drivetrain_4wd_select: { lift: 0 },
  drivetrain_4wd_tcase: { lift: 0 },
  drivetrain_fwd: { wearArmor: 0 },
  opt_skid_plate: { lift: 0, wearArmor: 1 },
  opt_sliders: { lift: 0, wearArmor: 0 },
  opt_sye: { handling: 0, lift: 0 },
  opt_roll_cage: { handling: 0, wearArmor: 0 },
  opt_armor: { wearArmor: 0 },
  opt_stinger: { wearArmor: 0 },
};
// Parts added after the legacy CSV (Phase 7 downforce parts, the classic exhaust).
// and the tire treads that fill the 4 x 4 size / tread grid around the four legacy tires.
const POST_CSV_PARTS = new Set([
  'opt_spoiler', 'opt_side_skirts', 'opt_exhaust',
  'tires_28_rally', 'tires_28_mud', 'tires_28_crawler',
  'tires_32_street', 'tires_32_mud', 'tires_32_crawler',
  'tires_36_street', 'tires_36_rally', 'tires_36_crawler',
  'tires_40_street', 'tires_40_rally', 'tires_40_mud',
]);

// 1. Parity with legacy parts.csv (+ inventory-only mechanic tools)
test('All 73 parts auto-discovered; legacy parts.csv values still match', () => {
  assert.equal(PARTS_LIST.length, 73, 'Expected 73 parts (66 vehicle + 3 tools + 3 trailers + 1 crate)');
  const toolParts = PARTS_LIST.filter((p) => p.slot === 'tool');
  assert.equal(toolParts.length, 3, 'Expected 3 mechanic tools');
  for (const tool of toolParts) {
    assert.equal(tool.category, 'tools');
    assert.equal(tool.required, false);
    assert.ok(['remove', 'repair', 'install'].includes(tool.meta.toolAction), tool.id);
  }
  if (fs.existsSync(CSV_PATH)) {
    const raw = fs.readFileSync(CSV_PATH, 'utf8').replace(/^\uFEFF/, '');
    const lines = raw.split(/\r?\n/).filter((l) => l.trim());
    const headers = parseCsvLine(lines[0]).map((h) => h.trim());
    // CSV covers vehicle parts only; tools are module-only.
    assert.equal(lines.length - 1, 51, 'Expected 51 legacy CSV vehicle parts');

    for (let i = 1; i < lines.length; i++) {
      const cols = parseCsvLine(lines[i]);
      const rec = Object.fromEntries(headers.map((h, idx) => [h, cols[idx] ?? '']));
      const id = rec.id.trim();
      const part = PARTS_CATALOG[id];
      assert.ok(part, `Missing part "${id}"`);
      assert.equal(part.slot, rec.slot.trim());
      assert.equal(part.required, rec.required.trim().toLowerCase() === 'true');
      assert.equal(part.name, rec.name.trim());
      assert.equal(part.baseCost, Number(rec.baseCost));
      assert.equal(part.weight, Number(rec.weight));
      assert.equal(part.complexity, Number(rec.complexity));
      for (const k of ['handling', 'lift', 'power', 'torque', 'wearArmor', 'impactArmor']) {
        if ((k === 'power' || k === 'torque') && PHASE7_POWER_TORQUE_RESPEC.has(id)) continue;
        const expected = PROGRESSION_RESPEC[id]?.[k] ?? Number(rec[k] || 0);
        const actual = Number(part.effects[k] || 0);
        assert.equal(actual, expected, `Stat mismatch ${id}.${k}`);
      }
      if (PHASE7_POWER_TORQUE_RESPEC.has(id)) {
        assert.ok(part.mech, `${id}: re-specced Power/Torque must come with a mech profile`);
      }
      if (rec.transmissionMode.trim()) assert.equal(part.transmissionMode, rec.transmissionMode.trim());
      if (rec.maxGears.trim()) assert.equal(part.maxGears, Number(rec.maxGears.trim()));
      if (rec.drivetrainMode.trim()) assert.equal(part.drivetrainMode, rec.drivetrainMode.trim());
    }
    // Every vehicle part is either in the legacy CSV or declared as added after it.
    const csvIds = new Set(lines.slice(1).map((l) => parseCsvLine(l)[headers.indexOf('id')].trim()));
    for (const part of PARTS_LIST) {
      if (part.slot === 'tool' || part.capabilities?.trailer || part.capabilities?.crate) continue;
      assert.ok(csvIds.has(part.id) || POST_CSV_PARTS.has(part.id), `${part.id} is neither in parts.csv nor in POST_CSV_PARTS`);
    }
  }
});

// 2. Brake factor hooks via onComputeBuildStats
test('Disc and drum brake modules compute exact quality-scaled brake factors via hooks', () => {
  assert.equal(computeBrakeFactor('front_brakes_disc', 'LOW'), 0.95);
  assert.equal(computeBrakeFactor('front_brakes_disc', 'STANDARD'), 1.08);
  assert.equal(computeBrakeFactor('front_brakes_disc', 'HIGH'), 1.25);
  assert.equal(computeBrakeFactor('rear_brakes_drum', 'LOW'), 0.75);
  assert.equal(computeBrakeFactor('rear_brakes_drum', 'STANDARD'), 0.85);
  assert.equal(computeBrakeFactor('rear_brakes_drum', 'HIGH'), 0.95);
});

// 3. Special option hooks: Snorkel, Light Bar, La Cucaracha Horn
test('Snorkel, Light Bar, and La Cucaracha Horn work via plugin hooks & capabilities', () => {
  const tpl = getTemplatesByRole('max')[0];
  const build = instantiateTemplateBuild(tpl, 'STANDARD');
  build.parts.options.push(
    { partId: 'opt_snorkel', quality: 'STANDARD', broken: false },
    { partId: 'opt_light_bar', quality: 'STANDARD', broken: false },
    { partId: 'opt_cucaracha_horn', quality: 'STANDARD', broken: false }
  );

  const stats = computeBuildStats(build);
  assert.equal(stats.hasSnorkel, true);
  assert.equal(stats.hasLightBar, true);
  assert.equal(stats.hasCucarachaHorn, true);
  assert.equal(stats.capabilities.deepWaterIntake, true);
  assert.equal(stats.capabilities.ledLightBar, true);
  assert.equal(stats.capabilities.customHorn, 'la_cucaracha');

  assert.ok(formatEffectsSummary({}, 'STANDARD', 20, 'opt_snorkel').includes('DEEP WATER INTAKE'));
  assert.ok(formatEffectsSummary({}, 'STANDARD', 25, 'opt_light_bar').includes('WIDE LED BEAM'));
  assert.ok(formatEffectsSummary({}, 'STANDARD', 15, 'opt_cucaracha_horn').includes('LA CUCARACHA HORN'));

  const spec = applyBuildToSpec(VEHICLES[0], stats);
  const racer = createRacer(spec, { x: 0, y: 0, heading: 0, t: 0 }, true, 0, 0, 'AUTO', { build });

  assert.equal(hasRacerCapability(racer, 'deepWaterIntake'), true);

  // Snorkel sim hook overrides fatal water submersion
  const sub = runSimHook(racer, 'onSuspensionAndTerrain', { racer }, { phase: 'waterSubmersion', fatalSubmersion: true });
  assert.equal(sub.fatalSubmersion, false);

  // Light bar cosmetic hook enables LED beam
  const beam = runCosmeticHook(racer, 'onVisualEffect', { racer }, { kind: 'headlightBeam', isLed: false, gainMult: 1.0 });
  assert.equal(beam.isLed, true);
  assert.equal(beam.gainMult, 1.2);

  // La Cucaracha cosmetic hook intercepts horn
  let hornCalled = false;
  const audioMock = { playLaCucarachaHorn: () => { hornCalled = true; } };
  const hornRes = runCosmeticHook(racer, 'onAudioEffect', { racer, audio: audioMock }, { kind: 'horn', handled: false });
  assert.equal(hornCalled, true);
  assert.equal(hornRes.handled, true);
});

// 4. Deterministic hook priority, stacking modes (add, multiply, modify, override), and tie-breaking
test('Hook stacking modes (add, multiply, modify, override) and priority order are deterministic', () => {
  const synthCatalog = {
    p_add_a: {
      id: 'p_add_a',
      slot: 'options',
      hooks: {
        sim: {
          onAccelAndTopSpeed: { priority: 1, mode: 'add', handler: () => ({ maxSpd: 10 }) },
        },
      },
    },
    p_mult_b: {
      id: 'p_mult_b',
      slot: 'options',
      hooks: {
        sim: {
          onAccelAndTopSpeed: { priority: 2, mode: 'multiply', handler: () => ({ maxSpd: 1.5 }) },
        },
      },
    },
    p_mod_c: {
      id: 'p_mod_c',
      slot: 'options',
      hooks: {
        sim: {
          onAccelAndTopSpeed: { priority: 3, mode: 'modify', handler: (_ctx, v) => ({ ...v, maxSpd: v.maxSpd + 5 }) },
        },
      },
    },
    p_override_low: {
      id: 'p_override_low',
      slot: 'options',
      hooks: {
        sim: {
          onFuelConsumption: { priority: 5, mode: 'override', handler: () => ({ boostDrainRate: 10 }) },
        },
      },
    },
    p_override_high: {
      id: 'p_override_high',
      slot: 'options',
      hooks: {
        sim: {
          onFuelConsumption: { priority: 20, mode: 'override', handler: () => ({ boostDrainRate: 2 }) },
        },
      },
    },
  };

  const build = {
    parts: {
      options: [
        { partId: 'p_mod_c', quality: 'STANDARD', broken: false },
        { partId: 'p_mult_b', quality: 'STANDARD', broken: false },
        { partId: 'p_add_a', quality: 'STANDARD', broken: false },
        { partId: 'p_override_low', quality: 'STANDARD', broken: false },
        { partId: 'p_override_high', quality: 'STANDARD', broken: false },
      ],
    },
  };

  const compiled = compilePartHooksFromBuild(build, synthCatalog);
  // (100 + 10) * 1.5 + 5 = 170
  const spdRes = runSimHook(compiled, 'onAccelAndTopSpeed', {}, { maxSpd: 100 });
  assert.equal(spdRes.maxSpd, 170);

  // Highest priority override wins (priority 20 -> 2)
  const fuelRes = runSimHook(compiled, 'onFuelConsumption', {}, { boostDrainRate: 25 });
  assert.equal(fuelRes.boostDrainRate, 2);

  // Broken part detaches its hook
  build.parts.options[4].broken = true;
  const compiledAfterBreak = compilePartHooksFromBuild(build, synthCatalog);
  const fuelRes2 = runSimHook(compiledAfterBreak, 'onFuelConsumption', {}, { boostDrainRate: 25 });
  assert.equal(fuelRes2.boostDrainRate, 10);
});

// 5. Validation rejects malformed part modules
test('Schema validator rejects invalid slot, unknown hook, and id mismatch', () => {
  assert.throws(() => validatePartDefinition({ id: 'bad', slot: 'wings', name: 'Bad', baseCost: 10, weight: 10, complexity: 1 }, 'test', 'bad'));
  assert.throws(() => validatePartDefinition({ id: 'foo', slot: 'options', name: 'Foo', baseCost: 10, weight: 10, complexity: 1 }, 'test', 'bar'));
  assert.throws(() => validatePartDefinition({
    id: 'bad_hook',
    slot: 'options',
    name: 'Bad Hook',
    baseCost: 10,
    weight: 10,
    complexity: 1,
    hooks: { sim: { onNonExistentHook: () => {} } },
  }, 'test', 'bad_hook'));
});

// 6. Part requirements validation helper
test('checkPartRequirements enforces chassisIds and minQuality', () => {
  const reqPart = { id: 'test_req', requirements: { chassisIds: ['truck'], minQuality: 'HIGH' } };
  assert.equal(checkPartRequirements(reqPart, { chassisId: 'cars', parts: {} }, 'HIGH').ok, false);
  assert.equal(checkPartRequirements(reqPart, { chassisId: 'truck', parts: {} }, 'STANDARD').ok, false);
  assert.equal(checkPartRequirements(reqPart, { chassisId: 'truck', parts: {} }, 'HIGH').ok, true);
});

// 7. Shared Vehicle Templates integrity
test('Shared vehicle-templates.json ships 8 templates: a maximized and a minimized build per chassis', () => {
  const shipped = VEHICLE_TEMPLATES.filter((t) => t.group !== 'custom');
  assert.equal(shipped.length, 8);
  assert.equal(getTemplatesByGroup('ai').length, 8);
  assert.equal(Object.keys(AI_BUILD_TEMPLATES).length, 8);
  for (const role of ['max', 'min']) {
    assert.deepEqual(getTemplatesByRole(role).map((t) => t.chassisId), ['cars', 'compact_2dr', 'suv_4dr', 'truck'], role);
  }
  // Named after the AI driver who races it.
  for (const tpl of shipped) assert.equal(tpl.name, VEHICLES.find((v) => v.id === tpl.id)?.name, tpl.id);
  // The race AI never shifts, so every template needs an automatic gearbox.
  for (const tpl of shipped) assert.equal(computeBuildStats(instantiateTemplateBuild(tpl)).transmissionMode, 'AUTO', tpl.id);
});

test('Teacher test garage: the Jeep Cherokee starter plus the four builds of the chosen role', () => {
  assert.equal(makeStarterBuild().name, 'JEEP CHEROKEE');
  for (const role of ['max', 'min']) {
    const builds = makeTeacherTestGarageBuilds(role);
    const templates = getTemplatesByRole(role);
    assert.deepEqual(builds.map((b) => b.name), ['JEEP CHEROKEE', ...templates.map((t) => t.name)]);
    templates.forEach((tpl, i) => {
      const parts = builds[i + 1].parts;
      for (const [slot, partId] of Object.entries(tpl.required)) assert.equal(parts[slot].partId, partId, `${tpl.id} ${slot}`);
      assert.deepEqual(parts.options.map((o) => o.partId), tpl.options, `${tpl.id} options`);
    });
  }
  for (const bad of [undefined, null, '', 'MAX', 'benchmark']) {
    assert.equal(isTeacherGarageRole(bad), false);
    assert.throws(() => makeTeacherTestGarageBuilds(bad));
  }
});

// 8. Broken part mid-race detaches hooks cleanly
test('handleIntegrityDepleted recompiles hooks when a part breaks mid-race', () => {
  const build = {
    chassisId: 'suv_4dr',
    chassisQuality: 'STANDARD',
    parts: {
      options: [{ partId: 'opt_snorkel', quality: 'STANDARD', broken: false }],
    },
  };
  const stats = computeBuildStats(build);
  const spec = applyBuildToSpec(VEHICLES[0], stats);
  const racer = createRacer(spec, { x: 0, y: 0, heading: 0, t: 0 }, true, 0, 0, 'AUTO', { build, seed: 42 });
  assert.equal(hasRacerCapability(racer, 'deepWaterIntake'), true);

  handleIntegrityDepleted(racer, [], 'impact');
  assert.equal(hasRacerCapability(racer, 'deepWaterIntake'), false);
  const sub = runSimHook(racer, 'onSuspensionAndTerrain', { racer }, { phase: 'waterSubmersion', fatalSubmersion: true });
  assert.equal(sub.fatalSubmersion, true);
});

console.log(`\nAll ${passed} tests passed!`);
