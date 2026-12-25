// Client-only storm lightning. Not a sim rule and not in the compat hash.

/** Fresh lightning schedule. */
export function createStormFx() {
  return {
    nextAt: 0,
    start: 0,
    until: 0,
    peak: 0,
    thunderAt: 0,
    thundered: true,
    flash: 0,
  };
}

/**
 * Advance lightning. Returns flash strength 0..1.
 * onThunder(peak) fires once after each strike, delayed like distant thunder.
 */
export function stepStormFx(fx, nowSec, active, onThunder) {
  if (!fx) return 0;
  if (!active) {
    fx.flash = 0;
    fx.nextAt = 0;
    fx.thundered = true;
    return 0;
  }
  if (!fx.nextAt) fx.nextAt = nowSec + 0.7 + Math.random() * 2.4;
  if (nowSec >= fx.nextAt) {
    fx.peak = 0.62 + Math.random() * 0.38;
    fx.start = nowSec;
    fx.until = nowSec + 0.16 + Math.random() * 0.12;
    fx.thunderAt = nowSec + 0.28 + Math.random() * 1.35;
    fx.thundered = false;
    fx.nextAt = nowSec + 3.0 + Math.random() * 6.8;
  }
  if (!fx.thundered && nowSec >= fx.thunderAt) {
    fx.thundered = true;
    if (typeof onThunder === 'function') onThunder(fx.peak);
  }
  if (nowSec >= fx.until || nowSec < fx.start) {
    fx.flash = 0;
    return 0;
  }
  const span = Math.max(0.05, fx.until - fx.start);
  const t = (nowSec - fx.start) / span;
  const pulse = t < 0.32 ? 1 : t < 0.5 ? 0.22 : t < 0.78 ? 0.88 : Math.max(0, (1 - t) / 0.22);
  fx.flash = Math.max(0, Math.min(1, fx.peak * pulse));
  return fx.flash;
}
