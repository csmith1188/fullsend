// Text fitting for menus and HUD: long DNF reasons shorten before an ellipsis, and the two texts
// of a results row never overlap, in both menu sizes. Run: node tools/test-text-fit.mjs

import assert from 'node:assert/strict';
import { DNF_REASONS, getDnfShortLabel } from '../public/src/config.js';
import { fitRow, fitText, fittingVariant } from '../public/src/text-fit.js';

const mono = (charW) => ({ measureText: (s) => ({ width: String(s).length * charW }) });
const ctx = mono(10);
const long = `DNF (${getDnfShortLabel(DNF_REASONS.FISHING)}) | 0 PTS`;

assert.equal(fitText(ctx, long, 1000), long, 'full wording when it fits');
assert.equal(fitText(ctx, long, 300), 'DNF (FISHING MINIGAME) | 0 PTS');
assert.equal(fitText(ctx, long, 220), 'DNF (FISHING) | 0 PTS');
assert.equal(fitText(ctx, long, 100), 'DNF (FISH…');
assert.equal(fitText(ctx, 'CANYON CRUSHER', 80), 'CANYON …');
assert.equal(fitText(ctx, 'CANYON CRUSHER', 80, '...'), 'CANYO...');
assert.equal(fittingVariant(ctx, 'CANYON CRUSHER', 80), null);

let rows = 0;
for (const [charW, rowW, gap] of [[12, 778, 16], [12, 778, 76], [9.6, 788, 16], [5.5, 342, 6], [5.5, 342, 40]]) {
  const c = mono(charW);
  for (const left of ['1ST  SAM', '5TH  THE WIDOWMAKER EXPRESS [BOT]', `3RD  ${'W'.repeat(60)}`]) {
    for (const right of [long, '01:22.45 (LEFT) | +12 PTS', `${'DNF '.repeat(40)}`]) {
      const fit = fitRow(c, left, right, rowW, gap);
      const used = c.measureText(fit.left).width + gap + c.measureText(fit.right).width;
      assert.ok(used <= rowW + 1e-6, `${fit.left} / ${fit.right}: ${used} > ${rowW}`);
      assert.ok(fit.left.length > 4, 'the racer stays readable');
      rows += 1;
    }
  }
}
console.log(`text fit: ${rows} rows and 7 wordings passed`);
