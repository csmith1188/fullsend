// Career-facing part condition: FUBAR, repair question counts, and saved repair progress.
// Not a rule module. Driving only reads `broken`; FUBAR changes garage repair cost.

import { previewGarageActionQuestions } from './parts-data.js';

export const FUBAR_CHANCE = 0.25;
export const FUBAR_REPAIR_MULT = 3;

export function partIsBroken(part) {
  return Boolean(part && part.broken);
}

export function partIsFubar(part) {
  return Boolean(part && part.broken && part.fubar);
}

export function partDamageLabel(part) {
  if (!partIsBroken(part)) return '';
  return partIsFubar(part) ? 'FUBAR' : 'BROKEN';
}

export function repairProgressOf(part) {
  if (!partIsBroken(part)) return 0;
  return Math.max(0, Math.floor(Number(part.repairProgress) || 0));
}

/** Break a part. A part that is already broken keeps its FUBAR flag and repair progress. */
export function markPartBroken(part, rng = Math.random) {
  if (!part) return part;
  const already = Boolean(part.broken);
  part.broken = true;
  if (!already) {
    if (rng() < FUBAR_CHANCE) part.fubar = true;
    else delete part.fubar;
    delete part.repairProgress;
  }
  return part;
}

export function markPartRepaired(part) {
  if (!part) return part;
  part.broken = false;
  delete part.fubar;
  delete part.repairProgress;
  return part;
}

export function repairQuestionsForPart(baseQuestions, part) {
  const n = Math.max(1, Math.floor(Number(baseQuestions) || 1));
  return partIsFubar(part) ? n * FUBAR_REPAIR_MULT : n;
}

export function remainingRepairQuestions(total, part) {
  const need = Math.max(0, Math.floor(Number(total) || 0));
  return Math.max(0, need - repairProgressOf(part));
}

/**
 * Garage skill-check length for a repair, including FUBAR (3×) and saved progress.
 * `remaining` is what the next session still has to answer.
 */
export function previewRepairQuestionsForPart({
  complexity,
  action,
  inventory,
  complexityMultiplier = 1,
  part = null,
} = {}) {
  const base = previewGarageActionQuestions(complexity, action, inventory, complexityMultiplier);
  const total = repairQuestionsForPart(base, part);
  const done = repairProgressOf(part);
  return { total, done, remaining: Math.max(0, total - done) };
}

export function repairQuestionLabel(plan, { inPlace = false } = {}) {
  const remaining = Math.max(1, Number(plan && plan.remaining) || 1);
  const total = Math.max(remaining, Number(plan && plan.total) || remaining);
  const done = Math.max(0, Number(plan && plan.done) || 0);
  if (done > 0 && remaining < total) {
    return inPlace ? `REPAIR IN-PLACE (${remaining}Q LEFT)` : `REPAIR (${remaining}Q LEFT)`;
  }
  return inPlace ? `REPAIR IN-PLACE (${total}Q)` : `REPAIR (${total}Q CHECK)`;
}
