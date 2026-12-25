// Physics-return: v5 route bakes are unused. The restored c89c504 AI scores branches
// itself. These stubs keep race-sim, the map editor, and generate-assets importing.
// Isomorphic: no window, document or Node APIs.

export const BAKE_VERSION = 0;
export const BAKE_SPACING = 4;
export const BAKE_SEGMENT = 48;
export const BAKE_LINE_FRACS = [-1, -0.5, 0, 0.5, 1];
export const SEG_COLS = [];
export const BUILD_COLS = [];
export const SEG = Object.freeze({});
export const BUILD = Object.freeze({});
export const ROUTE_ARCHETYPES = [];
export const SHARP_CORNER = 0.34;
export const CREST_SLOPE_SPAN = 18;
export const CREST_CONTACT_PROBES = [3.5, 7, 10.5, 14];

export function damageBudget(integrity) {
  return Math.max(0, Number(integrity) || 0);
}

export function aiCornerSpeed(spec, surface, liftFactor, isRain, sharpness, branchHalfW, skill = 1) {
  const handling = spec && spec.handlingFactor ? spec.handlingFactor : 1;
  return 138 * handling * Math.max(0.4, skill);
}

export function routeArchetypeFor() {
  return 'suv';
}

export function routeArchetypeSpec() {
  return null;
}

export function routeVulnerability() {
  return 0;
}

export function bakeBranchRoutes() {
  return null;
}

export function bakeTrackRoutes() {
  return { baked: 0, stale: 0 };
}

export function routeBakeKey() {
  return 'return';
}

export function getRouteBake() {
  return null;
}

export function prepareRouteBakes() {}

export function staleRouteBakes() {
  return [];
}

export function routeBakeDigest() {
  return '00000000';
}
