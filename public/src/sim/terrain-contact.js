// Stub: restored physics samples height at the car centre, as c89c504 did.
export function sampleFootprint(track, x, y) {
  const h = track && track.getHeightAt ? track.getHeightAt(x, y) : 0;
  return { supportH: h };
}
export function supportHeightAt(track, x, y) {
  return track && track.getHeightAt ? track.getHeightAt(x, y) : 0;
}
