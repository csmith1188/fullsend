// Pre-race bot revs: every bot revs, bots differ, rpm stays in range, launch hold, reset.
import assert from 'node:assert/strict';
import { GridRevs, GRID_IDLE_RPM, GRID_REV_STYLES } from '../public/src/grid-revs.js';

function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ids = Object.keys(GRID_REV_STYLES);
const bots = ids.map((_, i) => `AI${i}`);
for (let seed = 1; seed <= 300; seed++) {
  for (const fps of [30, 60, 144]) {
    const revs = new GridRevs(seeded(seed));
    const peak = new Map(bots.map((b) => [b, 0]));
    let apart = 0;
    let frames = 0;
    for (let t = 3; t > 0; t -= 1 / fps) {
      const rpms = bots.map((b) => {
        const { rpm, throttle } = revs.update(b, 1 / fps, t);
        assert.ok(rpm >= GRID_IDLE_RPM - 1e-9 && rpm <= 1, `rpm in range (${rpm})`);
        assert.ok(throttle >= 0 && throttle <= 1);
        peak.set(b, Math.max(peak.get(b), rpm));
        return rpm;
      });
      frames++;
      if (Math.max(...rpms) - Math.min(...rpms) > 0.08) apart++;
    }
    assert.equal(new Set([...revs.states.values()].map((s) => s.styleId)).size, ids.length, 'neighbours get different styles');
    for (const [b, p] of peak) assert.ok(p > GRID_IDLE_RPM + 0.05, `${b} revs within a 3 s countdown (seed ${seed}, ${fps} fps, peak ${p})`);
    assert.ok(apart / frames > 0.6, `bots rev apart from each other (${(apart / frames).toFixed(2)})`);
    for (const s of revs.states.values()) {
      if (GRID_REV_STYLES[s.styleId].launch) assert.ok(Math.abs(s.rpm - s.launchRpm) < 0.05, 'holds launch revs at GO');
    }
    revs.reset();
    assert.equal(revs.states.size, 0);
  }
}
console.log('[PASS] Grid revs: every bot revs, styles differ, rpm in range, launch hold, reset');
