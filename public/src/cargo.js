// Cargo containers: vehicle beds, trailers, and crates.
// Isomorphic. Mutates player state objects the server already owns.

import {
  CHASSIS_CATALOG,
  CHASSIS_LIST,
  PARTS_CATALOG,
  QUALITIES,
  QUALITY_RANK,
  PART_GARAGE_SPACE,
  getAllInstalledParts,
  getInstalledPartsForSlot,
  isBuildBare,
  computeBuildStats,
} from './parts-data.js';

export const CHASSIS_CARGO_COST = 8;
export const PART_CARGO_COST = 1;

export function isTrailerDef(def) {
  return Boolean(def && def.capabilities && def.capabilities.trailer);
}

export function isCrateDef(def) {
  return Boolean(def && def.capabilities && def.capabilities.crate);
}

export function trailerCargoBonus(def) {
  const n = Number(def && def.capabilities && def.capabilities.cargoBonus);
  return Number.isFinite(n) ? Math.max(0, Math.round(n)) : 0;
}

export function chassisCargoSpace(chassisId) {
  const def = CHASSIS_CATALOG[chassisId];
  const n = Number(def && def.cargoSpace);
  return Number.isFinite(n) ? Math.max(0, Math.round(n)) : 0;
}

export function buildContainerKey(buildId) {
  return `b:${buildId}`;
}

export function partContainerKey(partUid) {
  return `p:${partUid}`;
}

export function getInstalledTrailer(build) {
  const opts = getInstalledPartsForSlot(build, 'options');
  for (let i = 0; i < opts.length; i++) {
    const def = PARTS_CATALOG[opts[i].partId];
    if (isTrailerDef(def)) return { inst: opts[i], def };
  }
  return null;
}

function findPartAnywhere(state, uid) {
  if (!uid) return null;
  const loose = (state.inventory || []).find((p) => p && p.uid === uid);
  if (loose) return { inst: loose, where: 'inventory', build: null };
  for (const build of state.builds || []) {
    const parts = getAllInstalledParts(build);
    const inst = parts.find((p) => p && p.uid === uid);
    if (inst) return { inst, where: 'installed', build };
  }
  return null;
}

export function listContainers(state) {
  const out = [];
  for (const build of state.builds || []) {
    if (!build || build.listedForSale) continue;
    const space = chassisCargoSpace(build.chassisId);
    if (space > 0 && !build.stowedIn) {
      out.push({
        key: buildContainerKey(build.id),
        kind: 'vehicle',
        name: build.name || 'VEHICLE',
        capacity: space,
        holds: 'parts',
        buildId: build.id,
      });
    }
    const trailer = getInstalledTrailer(build);
    if (trailer) {
      out.push({
        key: partContainerKey(trailer.inst.uid),
        kind: 'trailer',
        name: trailer.def.name,
        capacity: trailerCargoBonus(trailer.def),
        holds: 'haul',
        partUid: trailer.inst.uid,
        buildId: build.id,
      });
    }
  }
  for (const part of state.inventory || []) {
    if (!part || part.listedForSale || part.stowedIn) continue;
    const def = PARTS_CATALOG[part.partId];
    if (isTrailerDef(def)) {
      out.push({
        key: partContainerKey(part.uid),
        kind: 'trailer',
        name: def.name,
        capacity: trailerCargoBonus(def),
        holds: 'haul',
        partUid: part.uid,
      });
    } else if (isCrateDef(def)) {
      out.push({
        key: partContainerKey(part.uid),
        kind: 'crate',
        name: def.name,
        capacity: CHASSIS_CARGO_COST,
        holds: 'crate',
        partUid: part.uid,
      });
    }
  }
  return out;
}

export function findContainer(state, key) {
  return listContainers(state).find((c) => c.key === key) || null;
}

export function cargoContents(state, key) {
  const items = [];
  for (const part of state.inventory || []) {
    if (part && part.stowedIn === key) {
      const def = PARTS_CATALOG[part.partId];
      items.push({
        kind: 'part',
        uid: part.uid,
        name: def ? def.name : part.partId,
        quality: part.quality,
        cargo: PART_CARGO_COST,
        broken: Boolean(part.broken),
      });
    }
  }
  for (const build of state.builds || []) {
    if (build && build.stowedIn === key) {
      const ch = CHASSIS_CATALOG[build.chassisId];
      items.push({
        kind: 'chassis',
        buildId: build.id,
        name: build.name || (ch ? ch.name : 'CHASSIS'),
        quality: build.chassisQuality,
        cargo: CHASSIS_CARGO_COST,
        bare: isBuildBare(build),
      });
    }
  }
  return items;
}

export function cargoUsed(state, key) {
  return cargoContents(state, key).reduce((sum, item) => sum + item.cargo, 0);
}

function partWeightLbs(inst) {
  if (!inst) return 0;
  const def = PARTS_CATALOG[inst.partId];
  return Math.max(0, Number(def && def.weight) || 0);
}

/**
 * Pounds for one cargo row. Hauling a chassis counts that build's installed
 * weight plus anything still loaded in its bed / trailer.
 */
export function cargoItemWeightLbs(state, item, visited = null) {
  if (!item) return 0;
  if (item.kind === 'part') {
    const found = findPartAnywhere(state, item.uid);
    return partWeightLbs(found && found.inst);
  }
  if (item.kind === 'chassis') {
    const build = (state.builds || []).find((b) => b && b.id === item.buildId);
    if (!build) return 0;
    const seen = visited || new Set();
    if (seen.has(build.id)) return 0;
    seen.add(build.id);
    const installed = computeBuildStats(build).totalWeight;
    return installed + cargoWeightForBuild(state, build, seen);
  }
  return 0;
}

/**
 * Total pounds of cargo on a vehicle: chassis bed + attached trailer bed.
 */
export function cargoWeightForBuild(state, build, visited = null) {
  if (!state || !build) return 0;
  const seen = visited || new Set();
  let lbs = 0;
  const keys = [buildContainerKey(build.id)];
  const trailer = getInstalledTrailer(build);
  if (trailer) keys.push(partContainerKey(trailer.inst.uid));
  for (let i = 0; i < keys.length; i++) {
    const items = cargoContents(state, keys[i]);
    for (let j = 0; j < items.length; j++) {
      lbs += cargoItemWeightLbs(state, items[j], seen);
    }
  }
  return lbs;
}

/** Build stats with vehicle-bed + attached-trailer cargo folded into totalWeight. */
export function computeBuildStatsWithCargo(build, state) {
  if (!build) return computeBuildStats(build);
  const cargoWeightLbs = cargoWeightForBuild(state, build);
  return computeBuildStats(build, { cargoWeightLbs });
}

function containerExists(state, key) {
  return Boolean(findContainer(state, key));
}

export function reconcileCargo(state) {
  for (const part of state.inventory || []) {
    if (part && part.stowedIn && !containerExists(state, part.stowedIn)) part.stowedIn = null;
  }
  for (const build of state.builds || []) {
    if (build && build.stowedIn && !containerExists(state, build.stowedIn)) build.stowedIn = null;
  }
}

export function looseCargoItems(state) {
  const items = [];
  for (const part of state.inventory || []) {
    if (!part || part.listedForSale || part.stowedIn) continue;
    const def = PARTS_CATALOG[part.partId];
    if (!def || isCrateDef(def)) continue;
    items.push({
      kind: 'part',
      uid: part.uid,
      name: def.name,
      quality: part.quality,
      cargo: PART_CARGO_COST,
      broken: Boolean(part.broken),
      trailer: isTrailerDef(def),
    });
  }
  for (const build of state.builds || []) {
    if (!build || build.listedForSale || build.stowedIn) continue;
    const ch = CHASSIS_CATALOG[build.chassisId];
    items.push({
      kind: 'chassis',
      buildId: build.id,
      name: `${build.name || 'CHASSIS'}`,
      quality: build.chassisQuality,
      cargo: CHASSIS_CARGO_COST,
      bare: isBuildBare(build),
      chassisName: ch ? ch.name : build.chassisId,
    });
  }
  return items;
}

export function canLoad(state, key, item) {
  const container = findContainer(state, key);
  if (!container) return { ok: false, error: 'Container not found.' };
  if (!item) return { ok: false, error: 'Nothing to load.' };
  if (item.kind === 'chassis') {
    const build = (state.builds || []).find((b) => b && b.id === item.buildId);
    if (!build || build.listedForSale) return { ok: false, error: 'Chassis not found.' };
    if (build.stowedIn) return { ok: false, error: 'That chassis is already loaded.' };
    if (container.kind === 'vehicle') {
      return { ok: false, error: 'A chassis only fits in a trailer or a crate.' };
    }
    if (container.kind === 'crate') {
      if (!isBuildBare(build)) return { ok: false, error: 'A crate holds one bare chassis and nothing else.' };
      if (cargoContents(state, key).length > 0) return { ok: false, error: 'That crate is full.' };
      if (container.buildId && container.buildId === build.id) {
        return { ok: false, error: 'Cannot load a vehicle into itself.' };
      }
      return { ok: true, cargo: CHASSIS_CARGO_COST };
    }
    if (container.capacity < CHASSIS_CARGO_COST) {
      return { ok: false, error: 'That trailer is too small for a chassis.' };
    }
    if (cargoUsed(state, key) + CHASSIS_CARGO_COST > container.capacity) {
      return { ok: false, error: 'Not enough trailer space.' };
    }
    if (container.buildId && container.buildId === build.id) {
      return { ok: false, error: 'Cannot load a vehicle into its own trailer.' };
    }
    return { ok: true, cargo: CHASSIS_CARGO_COST };
  }
  const found = findPartAnywhere(state, item.uid);
  if (!found || found.where !== 'inventory') return { ok: false, error: 'Loose part not found.' };
  const def = PARTS_CATALOG[found.inst.partId];
  if (isCrateDef(def)) return { ok: false, error: 'Crates are containers, not cargo.' };
  if (found.inst.stowedIn) return { ok: false, error: 'That part is already loaded.' };
  if (found.inst.listedForSale) return { ok: false, error: 'Listed parts cannot be loaded.' };
  if (container.kind === 'crate') return { ok: false, error: 'A crate holds one bare chassis and nothing else.' };
  if (partContainerKey(found.inst.uid) === key) return { ok: false, error: 'Cannot load a container into itself.' };
  if (cargoUsed(state, key) + PART_CARGO_COST > container.capacity) {
    return { ok: false, error: 'Not enough cargo space.' };
  }
  return { ok: true, cargo: PART_CARGO_COST };
}

export function loadCargo(state, key, item) {
  const check = canLoad(state, key, item);
  if (!check.ok) return check;
  if (item.kind === 'chassis') {
    const build = state.builds.find((b) => b && b.id === item.buildId);
    build.stowedIn = key;
    if (state.activeBuildIdx >= 0 && state.builds[state.activeBuildIdx] === build) {
      const next = state.builds.findIndex((b) => b && !b.stowedIn && !b.listedForSale);
      if (next >= 0) state.activeBuildIdx = next;
    }
  } else {
    const found = findPartAnywhere(state, item.uid);
    found.inst.stowedIn = key;
  }
  return { ok: true };
}

export function unloadCargo(state, key, item) {
  const container = findContainer(state, key);
  if (!container) return { ok: false, error: 'Container not found.' };
  if (item && item.kind === 'chassis') {
    const build = (state.builds || []).find((b) => b && b.id === item.buildId && b.stowedIn === key);
    if (!build) return { ok: false, error: 'That chassis is not in this container.' };
    build.stowedIn = null;
    return { ok: true };
  }
  const found = findPartAnywhere(state, item && item.uid);
  if (!found || found.inst.stowedIn !== key) return { ok: false, error: 'That part is not in this container.' };
  found.inst.stowedIn = null;
  return { ok: true };
}

export function tradeUpPreview(parts) {
  if (!Array.isArray(parts) || parts.length !== 3) return { ok: false, error: 'Load three parts.' };
  const ranks = parts.map((p) => QUALITY_RANK[p.quality] ?? 1);
  const minRank = Math.min(...ranks);
  if (minRank >= QUALITY_RANK.HIGH) {
    return { ok: true, kind: 'chassis', quality: 'HIGH', label: 'A BARE CHASSIS' };
  }
  const nextRank = minRank + 1;
  const quality = Object.keys(QUALITY_RANK).find((id) => QUALITY_RANK[id] === nextRank) || 'STANDARD';
  const q = QUALITIES[quality];
  return { ok: true, kind: 'part', quality, label: `A RANDOM ${q ? q.label : quality} PART` };
}

export function rollTradeUp(parts) {
  const preview = tradeUpPreview(parts);
  if (!preview.ok) return preview;
  if (preview.kind === 'chassis') {
    const chassis = CHASSIS_LIST[Math.floor(Math.random() * CHASSIS_LIST.length)] || CHASSIS_LIST[0];
    return { ...preview, chassisId: chassis.id, colorIdx: chassis.colorIdx };
  }
  const pool = Object.values(PARTS_CATALOG).filter((def) => def && !isCrateDef(def) && def.slot !== 'tool');
  const def = pool[Math.floor(Math.random() * pool.length)];
  return { ...preview, partId: def ? def.id : null };
}

export function partGarageSpace() {
  return PART_GARAGE_SPACE;
}
