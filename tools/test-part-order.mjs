// Part slots are listed in one order everywhere (public/src/part-order.js), and that order is
// display only: the break roll's REQUIRED_SLOTS order stays as it is.
import assert from 'node:assert/strict';
import { ALL_SLOTS, PARTS_CATALOG, REQUIRED_SLOTS, expandShopCatalog } from '../public/src/parts-data.js';
import {
  DISPLAY_REQUIRED_SLOTS, DISPLAY_SLOTS, SHOP_CATEGORIES, listShopItems, slotRank, sortInstalledParts, sortSlotLabels,
} from '../public/src/part-order.js';
import { GARAGE_RADIAL_SLOTS } from '../public/src/canvas-ui.js';

const ORDER = ['engine', 'transmission', 'drivetrain', 'axles', 'tires', 'steering', 'suspension', 'frontBrakes', 'rearBrakes', 'options'];
const keys = (list) => list.map((s) => s.key);

assert.deepEqual(keys(DISPLAY_SLOTS), ORDER);
assert.deepEqual(keys(DISPLAY_REQUIRED_SLOTS), ORDER.slice(0, -1));
assert.deepEqual(keys(GARAGE_RADIAL_SLOTS), ORDER);
assert.equal(DISPLAY_SLOTS.length, ALL_SLOTS.length);
assert.deepEqual(SHOP_CATEGORIES.map((c) => c.id),
  ['ALL', 'engine', 'transmission', 'drivetrain', 'axles', 'tires', 'steering', 'suspension', 'brakes', 'options', 'tools']);
assert.deepEqual(keys(REQUIRED_SLOTS),
  ['suspension', 'axles', 'frontBrakes', 'rearBrakes', 'steering', 'engine', 'tires', 'transmission', 'drivetrain'],
  'the seeded break roll picks by position in REQUIRED_SLOTS');

for (const { id } of SHOP_CATEGORIES) {
  const items = listShopItems(id);
  assert.equal(items.length, expandShopCatalog(id).length);
  const ranks = items.map((i) => (i.kind !== 'part' || i.data.capabilities?.crate ? slotRank('tool') : slotRank(i.data.slot)));
  assert.deepEqual(ranks, [...ranks].sort((a, b) => a - b), `shop tab ${id}`);
}

const parts = REQUIRED_SLOTS.map((s) => ({ partId: Object.values(PARTS_CATALOG).find((p) => p.slot === s.key).id }));
assert.deepEqual(sortInstalledParts(parts).map((p) => PARTS_CATALOG[p.partId].slot), ORDER.slice(0, -1));
assert.deepEqual(sortSlotLabels(REQUIRED_SLOTS.map((s) => s.label)), DISPLAY_REQUIRED_SLOTS.map((s) => s.label));
assert.deepEqual(
  sortSlotLabels(['SUSP. (REAR)', 'FRONT BRAKES', 'TIRES (LEFT)', 'TRANS (NO G3)', 'SNORKEL', 'ENGINE']),
  ['ENGINE', 'TRANS (NO G3)', 'TIRES (LEFT)', 'SUSP. (REAR)', 'FRONT BRAKES', 'SNORKEL'],
);
console.log('Part order OK');
