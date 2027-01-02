// Shared text fitting for the menus and the HUD, 16:9 and 4:3. Long DNF reasons get a shorter
// wording before anything is cut off with an ellipsis. Display only: the wording in config.js is
// a rule module (compat hash), so it stays as it is.

import { DNF_REASONS, getDnfShortLabel } from './config.js';

const LONG_REASON = getDnfShortLabel(DNF_REASONS.FISHING);
const SHORTER_REASONS = ['FISHING MINIGAME', 'FISHING'];

/** `text` followed by its shorter wordings, longest first. */
export function textVariants(text) {
  const str = String(text ?? '');
  if (!str.includes(LONG_REASON)) return [str];
  return [str, ...SHORTER_REASONS.map((short) => str.replaceAll(LONG_REASON, short))];
}

/** Longest wording of `text` that fits `maxW` in the current ctx.font, or null. */
export function fittingVariant(ctx, text, maxW) {
  return textVariants(text).find((str) => ctx.measureText(str).width <= maxW) ?? null;
}

/** `text` in `maxW`: full, else a shorter wording, else cut off with `ellipsis`. */
export function fitText(ctx, text, maxW, ellipsis = '…') {
  const fits = fittingVariant(ctx, text, maxW);
  if (fits !== null) return fits;
  const str = textVariants(text).at(-1);
  let lo = 0;
  let hi = str.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (ctx.measureText(`${str.slice(0, mid)}${ellipsis}`).width <= maxW) lo = mid;
    else hi = mid - 1;
  }
  return lo > 0 ? `${str.slice(0, lo)}${ellipsis}` : '';
}

/**
 * Left and right text sharing one row of `maxW` pixels. The right text gives up its long wording
 * before the left one is cut, and never takes more than `maxRightShare` of the row.
 */
export function fitRow(ctx, left, right, maxW, gap, maxRightShare = 0.7) {
  const leftW = ctx.measureText(String(left ?? '')).width;
  const rightText = fittingVariant(ctx, right, maxW - gap - leftW)
    ?? fitText(ctx, textVariants(right).at(-1), maxW * maxRightShare);
  const rightW = ctx.measureText(rightText).width;
  return { left: fitText(ctx, left, maxW - gap - rightW), right: rightText, rightW };
}
