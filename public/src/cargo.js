// Cargo containers: vehicle beds, trailers, and crates.
// Isomorphic. Mutates player state objects the server already owns.

import {
  CHASSIS_CATALOG,
  CHASSIS_LIST,
  PARTS_CATALOG,
  QUALITIES,
  QUALITY_RANK,
  PART_GARAGE_SPACE,
  garageCapacityForBays,
  garageUsedSpace,
  getAllInstalledParts,
  getInstalledPartsForSlot,
  isBuildBare,
  computeBuildStats,
  ALL_SLOTS,
  checkPartRequirements,
  getRainforestPrice,
  isToolPart,
  getPartWeight,
} from './parts-data.js';
import { clockMinutes } from './career-calendar.js';

export const CHASSIS_CARGO_COST = 8;
export const PART_CARGO_COST = 1;

/** Always-present dock slot: Pit Girl's tow truck. Its contents travel to every tournament. */
export const PIT_GIRL_TOW_KEY = 'tow:pitgirl';
export const PIT_GIRL_TOW_CAPACITY = 8;
export const PIT_GIRL_TOW_LOCK = Object.freeze({ startHour: 16, endHour: 20 });

/** Pit Girl is out with the truck 4:00 PM - 8:00 PM; no loading/unloading then. */
export function isPitGirlTowLocked(career) {
  if (!career) return false;
  const m = clockMinutes(career);
  return m >= PIT_GIRL_TOW_LOCK.startHour * 60 && m < PIT_GIRL_TOW_LOCK.endHour * 60;
}

const TOW_LOCKED_ERROR = 'Pit Girl is out with the tow (4PM-8PM). Tow is locked.';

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
        name: `${build.name || 'VEHICLE'}'s Trailer`,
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
  out.push({
    key: PIT_GIRL_TOW_KEY,
    kind: 'tow',
    name: 'PIT GIRL TOW',
    capacity: PIT_GIRL_TOW_CAPACITY,
    holds: 'haul',
    locked: isPitGirlTowLocked(state && state.career),
  });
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
        fubar: Boolean(part.broken && part.fubar),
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
  return getPartWeight(PARTS_CATALOG[inst.partId], inst.quality);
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
      fubar: Boolean(part.broken && part.fubar),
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
  if (container.locked) return { ok: false, error: TOW_LOCKED_ERROR };
  if (item.kind === 'chassis') {
    const build = (state.builds || []).find((b) => b && b.id === item.buildId);
    if (!build || build.listedForSale) return { ok: false, error: 'Chassis not found.' };
    if (build.stowedIn) return { ok: false, error: 'That chassis is already loaded.' };
    if (container.kind === 'vehicle') {
      return { ok: false, error: 'A chassis only fits in a trailer or a crate.' };
    }
    if (getInstalledTrailer(build)) {
      return { ok: false, error: 'Remove the trailer from that vehicle before loading it.' };
    }
    if (cargoContents(state, buildContainerKey(build.id)).length > 0) {
      return { ok: false, error: 'Unload that chassis\'s cargo before loading it.' };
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

function garageHasRoomForPart(state) {
  const used = garageUsedSpace(state && state.builds, state && state.inventory);
  const capacity = garageCapacityForBays(state && state.garageBays);
  return used + PART_GARAGE_SPACE <= capacity;
}

export function unloadCargo(state, key, item) {
  const container = findContainer(state, key);
  if (!container) return { ok: false, error: 'Container not found.' };
  if (container.locked) return { ok: false, error: TOW_LOCKED_ERROR };
  if (item && item.kind === 'chassis') {
    const build = (state.builds || []).find((b) => b && b.id === item.buildId && b.stowedIn === key);
    if (!build) return { ok: false, error: 'That chassis is not in this container.' };
    build.stowedIn = null;
    return { ok: true };
  }
  const found = findPartAnywhere(state, item && item.uid);
  if (!found || found.inst.stowedIn !== key) return { ok: false, error: 'That part is not in this container.' };
  if (!garageHasRoomForPart(state)) {
    const used = garageUsedSpace(state.builds, state.inventory);
    const capacity = garageCapacityForBays(state.garageBays);
    return { ok: false, error: `Need ${PART_GARAGE_SPACE} free garage space to unload a part (${used}/${capacity}).` };
  }
  found.inst.stowedIn = null;
  return { ok: true };
}

/**
 * Cargo parts in a race pool, snapshotted when a contest or tournament starts.
 * The save keeps `stowedIn`; this list is the session's race inventory.
 */
export function snapshotRaceInventory(state, poolOpts = {}) {
  const pool = getRacePool(state, poolOpts);
  const items = [];
  for (const key of pool.containerKeys) {
    for (const item of cargoContents(state, key)) {
      if (item.kind === 'part') items.push({ ...item, containerKey: key });
    }
  }
  return {
    containerKeys: pool.containerKeys.slice(),
    buildIds: [...pool.buildIds],
    items,
  };
}

/**
 * What a player brought to a POI: the driven car, everything in its bed and its
 * trailer, plus (at tournaments) the Pit Girl Tow.
 * @returns {{ containerKeys: string[], buildIds: Set<string> }}
 */
export function getRacePool(state, { homeBuildIds = null, homeBuildId = null, includeTow = false } = {}) {
  const containerKeys = [];
  const buildIds = new Set();
  const builds = (state && state.builds) || [];
  const ids = Array.isArray(homeBuildIds) ? homeBuildIds.slice() : [];
  if (homeBuildId != null) ids.push(homeBuildId);
  for (const id of ids) {
    if (id == null || buildIds.has(id)) continue;
    const home = builds.find((b) => b && b.id === id);
    if (!home || home.listedForSale || home.isMinivan) continue;
    buildIds.add(home.id);
    containerKeys.push(buildContainerKey(home.id));
    const trailer = getInstalledTrailer(home);
    if (trailer && trailer.inst.uid) containerKeys.push(partContainerKey(trailer.inst.uid));
  }
  if (includeTow) containerKeys.push(PIT_GIRL_TOW_KEY);
  const keySet = new Set(containerKeys);
  for (const b of builds) {
    if (b && !b.listedForSale && b.stowedIn && keySet.has(b.stowedIn)) buildIds.add(b.id);
  }
  return { containerKeys, buildIds };
}

function partSortPrice(inst) {
  const def = PARTS_CATALOG[inst.partId];
  return def ? getRainforestPrice(def.baseCost, inst.quality) : 0;
}

/**
 * Swap broken installed parts on `buildId` for intact spares stowed in `containerKeys`.
 * Highest quality first, then highest price. The broken part takes the spare's cargo spot.
 * @returns {{ swaps: object[], changed: boolean }}
 */
export function applyRaceInventorySpareSwaps(state, buildId, containerKeys = []) {
  const swaps = [];
  const build = state && Array.isArray(state.builds)
    ? state.builds.find((b) => b && b.id === buildId)
    : null;
  if (!build || !build.parts || !Array.isArray(state.inventory)) return { swaps, changed: false };
  const keySet = new Set(containerKeys || []);
  if (keySet.size === 0) return { swaps, changed: false };

  const trySwap = (slotKey, broken, place) => {
    const others = getAllInstalledParts(build).filter((p) => p && p !== broken);
    const candidates = state.inventory.filter((p) => {
      if (!p || p.broken || p.listedForSale || !p.stowedIn || !keySet.has(p.stowedIn)) return false;
      const def = PARTS_CATALOG[p.partId];
      if (!def || def.slot !== slotKey) return false;
      if (isTrailerDef(def) || isCrateDef(def) || isToolPart(def)) return false;
      if (others.some((o) => o.partId === p.partId)) return false;
      return checkPartRequirements(def, build, p.quality).ok;
    });
    if (candidates.length === 0) return;
    candidates.sort((a, b) => {
      const qa = QUALITY_RANK[a.quality] ?? 1;
      const qb = QUALITY_RANK[b.quality] ?? 1;
      if (qb !== qa) return qb - qa;
      return partSortPrice(b) - partSortPrice(a);
    });
    const spare = candidates[0];
    const fromKey = spare.stowedIn;
    const invIdx = state.inventory.indexOf(spare);
    state.inventory.splice(invIdx, 1);
    delete spare.stowedIn;
    place(spare);
    broken.stowedIn = fromKey;
    state.inventory.push(broken);
    const spareDef = PARTS_CATALOG[spare.partId];
    const brokenDef = PARTS_CATALOG[broken.partId];
    swaps.push({
      slotKey,
      removed: { uid: broken.uid, partId: broken.partId, name: brokenDef ? brokenDef.name : broken.partId },
      installed: {
        uid: spare.uid,
        partId: spare.partId,
        name: spareDef ? spareDef.name : spare.partId,
        quality: spare.quality,
      },
    });
  };

  for (const slot of ALL_SLOTS) {
    const val = build.parts[slot.key];
    if (!val) continue;
    if (Array.isArray(val)) {
      for (let i = 0; i < val.length; i++) {
        const inst = val[i];
        if (inst && inst.broken) trySwap(slot.key, inst, (spare) => { val[i] = spare; });
      }
    } else if (val.broken) {
      trySwap(slot.key, val, (spare) => { build.parts[slot.key] = spare; });
    }
  }
  return { swaps, changed: swaps.length > 0 };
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
  // The four treads of a tire size share one ticket, so tires do not crowd out every other part.
  const tickets = new Map();
  for (const def of pool) {
    const key = def.tireDiameter ? `tires_${def.tireDiameter}` : def.id;
    if (!tickets.has(key)) tickets.set(key, []);
    tickets.get(key).push(def);
  }
  const groups = [...tickets.values()];
  const group = groups[Math.floor(Math.random() * groups.length)] || [];
  const def = group[Math.floor(Math.random() * group.length)];
  return { ...preview, partId: def ? def.id : null };
}

export function partGarageSpace() {
  return PART_GARAGE_SPACE;
}
