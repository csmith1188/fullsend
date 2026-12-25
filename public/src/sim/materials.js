// Stub leftover for tools that still import MATERIALS during the return.
export const MATERIALS = {
  PAVEMENT: { grip: 1, abrasion: 0 },
  DIRT_TRACK: { grip: 0.9, abrasion: 0 },
  DIRT: { grip: 0.8, abrasion: 0.2 },
  ROCKS: { grip: 0.7, abrasion: 1 },
  OFFROAD: { grip: 0.7, abrasion: 0.7 },
  GRASS: { grip: 0.5, abrasion: 0 },
  MUD: { grip: 0.45, abrasion: 0 },
  ICE: { grip: 0.38, abrasion: 0 },
};
export function materialFor(surface) { return MATERIALS[surface] || MATERIALS.OFFROAD; }
export function computeWaterSpeedScale(submersionRatio) {
  const sub = Math.max(0, Math.min(1, submersionRatio || 0));
  return 1.0 - sub * 0.72;
}
export function terrainRoughness() { return 0; }
export function lowLiftVulnerability(liftFactor) { return 1.35 - (liftFactor ?? 0.5) * 0.75; }
export function dirtResistance() { return 0; }
export function terrainDragCoeff() { return 0; }
