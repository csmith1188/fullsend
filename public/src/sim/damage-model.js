// One damage path (physics v5, Phase 4). Isomorphic: no DOM.
//
// Every integrity loss in the simulation goes through resolveDamage(): mechanical wear (drift,
// boost, overweight, engine), terrain (rough traversal, scrape / bottom-out, abrasion, flank
// contact), landings, walls, other cars, boulders and scenery. Each call is one event: it runs the
// part `onDamageAndDurability` hook once, subtracts once, and reports once. Pit repair, part-break
// restores, sync from the server and replays set integrity directly and are not damage.
import { runSimHook } from '../part-hooks.js';

export const DAMAGE_CAUSES = Object.freeze({
  BOOST: 'boost',
  DRIFT: 'drift',
  OVERWEIGHT: 'overweight',
  ENGINE: 'engine',
  ROUGH: 'rough',
  SCRAPE: 'scrape',
  BOTTOM_OUT: 'bottomOut',
  ABRASION: 'abrasion',
  FLANK: 'flank',
  LANDING: 'landing',
  WALL: 'wall',
  VEHICLE: 'vehicle',
  BOULDER: 'boulder',
  SCENERY: 'scenery',
});

const CAUSE_SET = new Set(Object.values(DAMAGE_CAUSES));

// Tools only (the Proving Ground runner). Not racer state, so it never reaches a hash or snapshot.
let observer = null;
export function setDamageObserver(fn) {
  observer = typeof fn === 'function' ? fn : null;
}

/**
 * Apply one damage event to a racer.
 *   amount     integrity points after the caller's own armor mitigation
 *   cause      a DAMAGE_CAUSES value (what the event was)
 *   reason     the DNF reason recorded if this event wrecks the car
 *   nonLethal  floor integrity at 0 (boost and drift wear never break parts on their own)
 *   ctx        extra fields for the part hook context
 * Returns { applied, fatal }: fatal is true when this event took integrity below zero.
 */
export function resolveDamage(racer, amount, cause, reason, { nonLethal = false, ctx = null } = {}) {
  if (!racer || racer.finished || !(amount > 0)) return { applied: 0, fatal: false };
  if (!CAUSE_SET.has(cause)) throw new Error(`resolveDamage: unknown cause ${cause}`);
  let eff = amount;
  const hooks = racer._partHooks;
  if (hooks && hooks.sim && hooks.sim.onDamageAndDurability) {
    const res = runSimHook(
      hooks,
      'onDamageAndDurability',
      { ...(ctx || {}), racer, phase: 'integrityDamage', reason, cause },
      { amount: eff, reason, cause }
    );
    if (res && Number.isFinite(res.amount)) eff = Math.max(0, res.amount);
  }
  if (!(eff > 0)) return { applied: 0, fatal: false };
  const before = racer.integrity;
  racer.integrity = nonLethal ? Math.max(0, before - eff) : before - eff;
  const applied = before - racer.integrity;
  if (observer && applied > 0) observer(racer, cause, applied);
  return { applied, fatal: before >= 0 && racer.integrity < 0 };
}
