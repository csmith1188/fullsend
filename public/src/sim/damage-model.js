// Stub: restored physics applies damage inline, as c89c504 did.
export const DAMAGE_CAUSES = Object.freeze({
  BOOST: 'BOOST', DRIFT: 'DRIFT', OVERWEIGHT: 'OVERWEIGHT', ENGINE: 'ENGINE',
  ROUGH: 'ROUGH', LANDING: 'LANDING', WALL: 'WALL', VEHICLE: 'VEHICLE', BOULDER: 'BOULDER',
});
export function setDamageObserver() {}
export function resolveDamage(racer, amount) {
  if (racer) racer.integrity -= amount;
  return amount;
}
