// Race-session extras: cargo and trailer gear temporarily detached for racing.
// Isomorphic (browser + Node). Garage saves are not mutated — only race clones are stripped.
// EXTRA_PARTS is the forward-looking catalog of what gets parked for a race/tournament.

import { PARTS_CATALOG, cloneBuildForRace } from './parts-data.js';
import {
  isTrailerDef,
  buildContainerKey,
  partContainerKey,
  cargoContents,
  snapshotRaceInventory,
} from './cargo.js';

/**
 * Equipment removed from the selected vehicle for the duration of a race/tournament.
 * Kept as a stable list for a future pit / between-race swap update.
 */
export const EXTRA_PARTS = Object.freeze([
  Object.freeze({
    id: 'vehicle_cargo',
    label: 'Vehicle cargo',
    kind: 'cargo',
    container: 'vehicle',
  }),
  Object.freeze({
    id: 'trailer',
    label: 'Trailer',
    kind: 'option',
    match: 'trailer',
  }),
  Object.freeze({
    id: 'trailer_cargo',
    label: 'Trailer cargo',
    kind: 'cargo',
    container: 'trailer',
  }),
  Object.freeze({
    id: 'race_inventory',
    label: 'Race inventory cargo',
    kind: 'cargo',
    container: 'pool',
  }),
]);

function clonePartInst(inst) {
  if (!inst || typeof inst !== 'object') return null;
  return { ...inst };
}

function snapshotCargoItems(state, key) {
  if (!state || !key) return [];
  return cargoContents(state, key).map((item) => ({ ...item }));
}

function cloneExtrasList(extras) {
  if (!Array.isArray(extras)) return [];
  return extras.map((entry) => {
    if (!entry || typeof entry !== 'object') return entry;
    const copy = { ...entry };
    if (entry.part) copy.part = clonePartInst(entry.part);
    if (Array.isArray(entry.items)) copy.items = entry.items.map((item) => ({ ...item }));
    return copy;
  });
}

/**
 * Clone a build for racing with trailer option parts removed and cargo parked.
 * Does not mutate the garage build or inventory `stowedIn` flags.
 *
 * @param {object|null} build
 * @param {object|null} cargoState Player cargo state (`{ builds, inventory, ... }`) when available
 * @returns {{ raceBuild: object|null, extras: object[], cargoWeightLbs: 0 }}
 */
export function detachRaceExtras(build, cargoState = null) {
  const raceBuild = cloneBuildForRace(build);
  const extras = [];
  if (!raceBuild) {
    return { raceBuild: null, extras, cargoWeightLbs: 0 };
  }

  // Vehicle bed cargo
  if (cargoState && raceBuild.id != null) {
    const bedKey = buildContainerKey(raceBuild.id);
    const bedCargo = snapshotCargoItems(cargoState, bedKey);
    if (bedCargo.length > 0) {
      extras.push({
        extraId: 'vehicle_cargo',
        kind: 'cargo',
        containerKey: bedKey,
        items: bedCargo,
      });
    }
  }

  // Trailer option part(s) + trailer-bed cargo
  const opts = Array.isArray(raceBuild.parts && raceBuild.parts.options)
    ? raceBuild.parts.options
    : [];
  const kept = [];
  for (let i = 0; i < opts.length; i++) {
    const inst = opts[i];
    if (!inst) continue;
    const def = PARTS_CATALOG[inst.partId];
    if (isTrailerDef(def)) {
      extras.push({
        extraId: 'trailer',
        kind: 'option',
        part: clonePartInst(inst),
        defId: inst.partId,
      });
      if (cargoState && inst.uid) {
        const tKey = partContainerKey(inst.uid);
        const trailerCargo = snapshotCargoItems(cargoState, tKey);
        if (trailerCargo.length > 0) {
          extras.push({
            extraId: 'trailer_cargo',
            kind: 'cargo',
            containerKey: tKey,
            trailerUid: inst.uid,
            items: trailerCargo,
          });
        }
      }
      continue;
    }
    kept.push(clonePartInst(inst));
  }
  if (!raceBuild.parts) raceBuild.parts = {};
  raceBuild.parts.options = kept;

  return { raceBuild, extras, cargoWeightLbs: 0 };
}

/**
 * Park race-pool cargo parts for a contest or tournament. Saves stay stowed;
 * the snapshot is the session race inventory until the event ends.
 */
export function parkRaceInventory(cargoState, racePool) {
  if (!cargoState || !racePool) return null;
  const snap = snapshotRaceInventory(cargoState, racePool);
  return {
    extraId: 'race_inventory',
    kind: 'cargo',
    containerKeys: snap.containerKeys,
    items: snap.items,
  };
}

/**
 * Reattach previously detached trailer option(s) onto a race build clone.
 * Cargo stays referenced in the extras list (garage `stowedIn` was never cleared).
 * Used when ending a race/tournament session; safe no-op when extras is empty.
 *
 * @param {object|null} raceBuild
 * @param {object[]} extras
 * @returns {{ build: object|null, extras: object[] }}
 */
export function reattachRaceExtras(raceBuild, extras = []) {
  const build = cloneBuildForRace(raceBuild);
  const list = cloneExtrasList(extras);
  if (!build) return { build: null, extras: list };
  if (!build.parts) build.parts = {};
  if (!Array.isArray(build.parts.options)) build.parts.options = [];

  for (let i = 0; i < list.length; i++) {
    const entry = list[i];
    if (!entry || entry.extraId !== 'trailer' || !entry.part) continue;
    const already = build.parts.options.some((p) => p && p.uid && p.uid === entry.part.uid);
    if (!already) build.parts.options.push(clonePartInst(entry.part));
  }

  return { build, extras: list };
}

/**
 * Merge P1/P2 extras into one session stash for the race/tournament duration.
 */
export function buildRaceExtrasStash(p1Extras = [], p2Extras = [], raceInventory = null) {
  const stash = {
    p1: cloneExtrasList(p1Extras),
    p2: cloneExtrasList(p2Extras),
  };
  if (raceInventory) stash.raceInventory = cloneExtrasList([raceInventory])[0];
  return stash;
}
