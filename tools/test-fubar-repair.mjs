// FUBAR breaks, 3x garage repair questions, Heavy Metal normal price, Dusty trade-up,
// saved repair progress, and midnight interrupt helpers.

import assert from 'node:assert/strict';
import {
  FUBAR_CHANCE,
  markPartBroken,
  markPartRepaired,
  partDamageLabel,
  partIsFubar,
  previewRepairQuestionsForPart,
  remainingRepairQuestions,
  repairProgressOf,
  repairQuestionsForPart,
} from '../public/src/part-condition.js';
import { getRequiredQuestions, getShopRepairQuote, PARTS_CATALOG } from '../public/src/parts-data.js';
import { tradeUpPreview } from '../public/src/cargo.js';
import {
  sanitizePartInstance,
  repairQuizPlanOnState,
  applyBrokenPartUidsToState,
  mendPartUidsInState,
  advanceCareerHourOnState,
  settleOvernightDayOnState,
} from '../server/player-service.mjs';
import { makeDefaultCareer } from '../public/src/career-calendar.js';

let passed = 0;
function check(name, fn) {
  fn();
  passed += 1;
  console.log(`[PASS] ${name}`);
}

check('a new break can become FUBAR and an already-broken part keeps its flag', () => {
  const always = { broken: false };
  markPartBroken(always, () => 0);
  assert.equal(always.broken, true);
  assert.equal(always.fubar, true);
  markPartBroken(always, () => 0.99);
  assert.equal(always.fubar, true, 're-marking a broken part does not reroll FUBAR');

  const never = { broken: false };
  markPartBroken(never, () => 0.99);
  assert.equal(never.broken, true);
  assert.equal(Boolean(never.fubar), false);

  let hits = 0;
  const n = 4000;
  for (let i = 0; i < n; i++) {
    const p = { broken: false };
    markPartBroken(p);
    if (p.fubar) hits += 1;
  }
  const rate = hits / n;
  assert.ok(Math.abs(rate - FUBAR_CHANCE) < 0.04, `FUBAR rate ${rate} should sit near ${FUBAR_CHANCE}`);
});

check('repairing clears FUBAR and saved progress', () => {
  const part = { broken: true, fubar: true, repairProgress: 4 };
  markPartRepaired(part);
  assert.equal(part.broken, false);
  assert.equal(part.fubar, undefined);
  assert.equal(part.repairProgress, undefined);
  assert.equal(partDamageLabel(part), '');
});

check('FUBAR repairs take three times the normal questions; shop quote stays normal', () => {
  const def = PARTS_CATALOG.engine_v8;
  assert.ok(def, 'need an engine part');
  const brokenQs = getRequiredQuestions(def.complexity, true, false, 1);
  const inPlaceQs = getRequiredQuestions(def.complexity, true, true, 1);
  const fubar = { broken: true, fubar: true };
  assert.equal(repairQuestionsForPart(brokenQs, fubar), brokenQs * 3);
  assert.equal(repairQuestionsForPart(inPlaceQs, fubar), inPlaceQs * 3);
  assert.equal(repairQuestionsForPart(brokenQs, { broken: true }), brokenQs);

  const shop = getShopRepairQuote(def, { inPlace: false, jobReward: 25, complexityMultiplier: 1 });
  assert.equal(shop.questions, brokenQs);
  assert.equal(shop.price, brokenQs * 25);

  const plan = previewRepairQuestionsForPart({
    complexity: def.complexity,
    action: 'repair_inventory',
    inventory: [],
    complexityMultiplier: 1,
    part: { ...fubar, repairProgress: 2 },
  });
  assert.equal(plan.total, brokenQs * 3);
  assert.equal(plan.done, 2);
  assert.equal(plan.remaining, brokenQs * 3 - 2);
});

check('saved repair progress only counts while the part stays broken', () => {
  assert.equal(repairProgressOf({ broken: true, repairProgress: 3 }), 3);
  assert.equal(repairProgressOf({ broken: false, repairProgress: 3 }), 0);
  assert.equal(remainingRepairQuestions(9, { broken: true, repairProgress: 4 }), 5);
});

check('saves keep FUBAR and repair progress on broken parts', () => {
  const clean = sanitizePartInstance({
    uid: 'p1',
    partId: 'engine_v8',
    quality: 'STANDARD',
    broken: true,
    fubar: true,
    repairProgress: 5,
  });
  assert.equal(clean.broken, true);
  assert.equal(clean.fubar, true);
  assert.equal(clean.repairProgress, 5);
  const intact = sanitizePartInstance({
    uid: 'p2',
    partId: 'engine_v8',
    quality: 'STANDARD',
    broken: false,
    fubar: true,
    repairProgress: 5,
  });
  assert.equal(intact.broken, false);
  assert.equal(intact.fubar, undefined);
  assert.equal(intact.repairProgress, undefined);
});

check('garage quiz plan triples FUBAR questions and subtracts saved progress', () => {
  const def = PARTS_CATALOG.engine_v8;
  const base = getRequiredQuestions(def.complexity, true, false, 1);
  const state = {
    inventory: [{ uid: 'r1', partId: def.id, quality: 'STANDARD', broken: true, fubar: true, repairProgress: 2 }],
    builds: [],
  };
  const plan = repairQuizPlanOnState(state, {
    isRepair: true,
    inPlace: false,
    partUid: 'r1',
    requiredStreak: base,
  }, 1);
  assert.equal(plan.total, base * 3);
  assert.equal(plan.progress, 2);
  assert.equal(plan.remaining, base * 3 - 2);
  assert.equal(plan.fubar, true);
});

check('race commit can mark a newly broken part FUBAR; pit mend clears it', () => {
  const orig = Math.random;
  Math.random = () => 0;
  try {
    const state = {
      activeBuildIdx: 0,
      builds: [{
        id: 'b1',
        parts: { engine: { uid: 'e1', partId: 'engine_v8', quality: 'STANDARD', broken: false } },
      }],
    };
    const res = applyBrokenPartUidsToState(state, 'b1', ['e1']);
    assert.equal(res.changed, true);
    assert.equal(state.builds[0].parts.engine.broken, true);
    assert.equal(state.builds[0].parts.engine.fubar, true);
    assert.equal(partIsFubar(state.builds[0].parts.engine), true);
    mendPartUidsInState(state, 'b1', ['e1']);
    assert.equal(state.builds[0].parts.engine.broken, false);
    assert.equal(state.builds[0].parts.engine.fubar, undefined);
  } finally {
    Math.random = orig;
  }
});

check("Dusty's trade-up accepts broken and FUBAR parts by quality", () => {
  const preview = tradeUpPreview([
    { quality: 'LOW', broken: true },
    { quality: 'STANDARD', broken: true, fubar: true },
    { quality: 'HIGH' },
  ]);
  assert.equal(preview.ok, true);
  assert.equal(preview.quality, 'STANDARD');
});

check('a repair hour that lands on midnight is overnight and can be settled', () => {
  const state = { career: { ...makeDefaultCareer(), hour: 23, minute: 0 }, inventory: [], builds: [] };
  const tick = advanceCareerHourOnState(state, 1, { deferDayEnd: true });
  assert.equal(tick.advancedDay, false);
  assert.equal(state.career.hour, 0);
  const settled = settleOvernightDayOnState(state);
  assert.equal(settled.advancedDay, true);
  assert.equal(state.career.hour, 8);
});

console.log(`\n${passed} checks passed`);
