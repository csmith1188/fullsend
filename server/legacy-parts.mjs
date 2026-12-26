// Saves made before suspension and axles were combined hold separate front and rear parts. Each old
// half becomes the combined part of its kind: the front one stays installed, the rear one goes to
// the inventory (whatever the garage limit). A build with only a rear half keeps that one installed.
// Uids, quality, broken and listing flags are kept. Data already converted is left as it is.

const LEGACY_PART_IDS = Object.freeze({
  front_leaf: 'suspension_leaf',
  rear_leaf: 'suspension_leaf',
  front_spring_shocks: 'suspension_spring_shocks',
  rear_spring_shocks: 'suspension_spring_shocks',
  front_coilovers: 'suspension_coilovers',
  rear_coilovers: 'suspension_coilovers',
  front_bypass: 'suspension_bypass',
  rear_bypass: 'suspension_bypass',
  front_axle_independent: 'axles_independent',
  rear_axle_independent: 'axles_independent',
  front_axle_straight: 'axles_straight',
  rear_axle_straight: 'axles_straight',
  front_axle_heavy: 'axles_heavy',
  rear_axle_heavy: 'axles_heavy',
});

const LEGACY_SLOTS = Object.freeze([
  ['suspension', 'frontSuspension', 'rearSuspension'],
  ['axles', 'frontAxle', 'rearAxle'],
]);

/** A part instance under its current part id (the same object when nothing changes). */
export function convertLegacyPart(inst) {
  const partId = inst && typeof inst === 'object' && Object.hasOwn(LEGACY_PART_IDS, inst.partId)
    ? LEGACY_PART_IDS[inst.partId]
    : null;
  return partId ? { ...inst, partId } : inst;
}

/** A build with combined parts, and the halves that no longer fit on it. */
export function convertLegacyBuild(build) {
  const parts = build && typeof build === 'object' ? build.parts : null;
  if (!parts || typeof parts !== 'object') return { build, spares: [] };
  if (!LEGACY_SLOTS.some(([, front, rear]) => front in parts || rear in parts)) return { build, spares: [] };
  const next = { ...parts };
  const spares = [];
  for (const [slot, frontKey, rearKey] of LEGACY_SLOTS) {
    const found = [next[slot], next[frontKey], next[rearKey]]
      .flat()
      .filter((p) => p && typeof p === 'object')
      .map(convertLegacyPart);
    delete next[frontKey];
    delete next[rearKey];
    if (found.length === 0) continue;
    next[slot] = found[0];
    spares.push(...found.slice(1));
  }
  return { build: { ...build, parts: next }, spares };
}

/**
 * Convert the raw JSON of one save: builds, inventory, and parts or cars still being shipped.
 * Returns new values; `changed` is false when there was nothing to convert.
 */
export function convertLegacySave({ builds, inventory, career }) {
  let changed = false;
  const spares = [];
  const convertBuild = (raw) => {
    const res = convertLegacyBuild(raw);
    if (res.build !== raw) changed = true;
    spares.push(...res.spares);
    return res.build;
  };
  const convertPart = (raw) => {
    const part = convertLegacyPart(raw);
    if (part !== raw) changed = true;
    return part;
  };

  const nextBuilds = Array.isArray(builds) ? builds.map(convertBuild) : builds;
  let nextInventory = Array.isArray(inventory) ? inventory.map(convertPart) : inventory;
  let nextCareer = career;
  if (career && Array.isArray(career.pendingShipments)) {
    nextCareer = {
      ...career,
      pendingShipments: career.pendingShipments.map((ship) => {
        if (!ship || !ship.payload) return ship;
        const payload = ship.kind === 'chassis' ? convertBuild(ship.payload) : convertPart(ship.payload);
        return payload === ship.payload ? ship : { ...ship, payload };
      }),
    };
  }
  if (spares.length > 0) nextInventory = [...(Array.isArray(nextInventory) ? nextInventory : []), ...spares];
  return { builds: nextBuilds, inventory: nextInventory, career: nextCareer, changed };
}
