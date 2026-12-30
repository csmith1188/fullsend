// Cargo vs garage space, chassis load rules, vehicle cargo weight, race-pool snapshot.

import assert from 'node:assert/strict';
import {
  canLoad,
  loadCargo,
  unloadCargo,
  cargoWeightForBuild,
  computeBuildStatsWithCargo,
  snapshotRaceInventory,
  PIT_GIRL_TOW_KEY,
} from '../public/src/cargo.js';
import {
  garageUsedSpace,
  garageLoosePartCount,
  PARTS_CATALOG,
  computeBuildStats,
  GARAGE_BAY_CAPACITY,
  CHASSIS_GARAGE_SPACE,
} from '../public/src/parts-data.js';
import { getGarageUsedSpace } from '../server/player-service.mjs';
import { PlayerStore } from '../public/src/player-store.js';

const truck = {
  id: 'hauler',
  name: 'HAULER',
  chassisId: 'truck',
  chassisQuality: 'STANDARD',
  parts: {},
};
const spareRig = {
  id: 'spare',
  name: 'SPARE',
  chassisId: 'truck',
  chassisQuality: 'STANDARD',
  parts: {},
};
const bedPart = { uid: 'bed1', partId: 'tires_28', quality: 'STANDARD', broken: false };
const loosePart = { uid: 'loose1', partId: 'engine_light', quality: 'LOW', broken: false };

const state = {
  builds: [truck, spareRig],
  inventory: [bedPart, loosePart],
  activeBuildIdx: 0,
  garageBays: 2,
};

assert.equal(garageLoosePartCount(state.inventory), 2);
assert.equal(garageUsedSpace(state.builds, state.inventory), 2 * CHASSIS_GARAGE_SPACE + 2);
assert.equal(getGarageUsedSpace(state), garageUsedSpace(state.builds, state.inventory));

assert.equal(loadCargo(state, 'b:hauler', { kind: 'part', uid: 'bed1' }).ok, true);
assert.equal(bedPart.stowedIn, 'b:hauler');
assert.equal(garageLoosePartCount(state.inventory), 1, 'cargo parts leave the garage count');
assert.equal(getGarageUsedSpace(state), 2 * CHASSIS_GARAGE_SPACE + 1);

const tireLbs = PARTS_CATALOG.tires_28.weight;
assert.equal(cargoWeightForBuild(state, truck), tireLbs, 'bed part weight is on the vehicle');
assert.equal(
  computeBuildStatsWithCargo(truck, state).totalWeight,
  computeBuildStats(truck).totalWeight + tireLbs
);

const loadedChassis = canLoad(state, PIT_GIRL_TOW_KEY, { kind: 'chassis', buildId: 'hauler' });
assert.equal(loadedChassis.ok, false, 'cannot haul a chassis that still has cargo');
assert.match(loadedChassis.error, /cargo/i);

assert.equal(unloadCargo(state, 'b:hauler', { kind: 'part', uid: 'bed1' }).ok, true);
assert.equal(bedPart.stowedIn, null);
assert.equal(canLoad(state, PIT_GIRL_TOW_KEY, { kind: 'chassis', buildId: 'hauler' }).ok, true);

assert.equal(loadCargo(state, 'b:hauler', { kind: 'part', uid: 'bed1' }).ok, true);
assert.equal(loadCargo(state, PIT_GIRL_TOW_KEY, { kind: 'part', uid: 'loose1' }).ok, true);

// Fill the garage: 2 chassis (16) + remaining loose slots.
const fill = [];
const capacity = 2 * GARAGE_BAY_CAPACITY;
while (garageUsedSpace(state.builds, state.inventory) < capacity) {
  const uid = `fill${fill.length}`;
  const part = { uid, partId: 'tires_28', quality: 'LOW', broken: false };
  fill.push(part);
  state.inventory.push(part);
}
assert.equal(garageUsedSpace(state.builds, state.inventory), capacity);
const blocked = unloadCargo(state, 'b:hauler', { kind: 'part', uid: 'bed1' });
assert.equal(blocked.ok, false, 'cannot unload a cargo part into a full garage');
assert.equal(bedPart.stowedIn, 'b:hauler');
assert.equal(unloadCargo(state, PIT_GIRL_TOW_KEY, { kind: 'part', uid: 'loose1' }).ok, false);

const pool = snapshotRaceInventory(state, { homeBuildId: 'hauler', includeTow: true });
assert.ok(pool.items.some((item) => item.uid === 'bed1'));
assert.ok(pool.items.some((item) => item.uid === 'loose1'));
assert.equal(bedPart.stowedIn, 'b:hauler', 'snapshot does not unstow the save');

const store = new PlayerStore();
store.builds = state.builds;
store.inventory = state.inventory;
store.garageBays = 2;
assert.equal(store.getInventory().some((p) => p.uid === 'bed1'), false, 'garage inventory hides cargo parts');
assert.equal(store.getCargoInventory().some((p) => p.uid === 'bed1'), true);
assert.equal(store.getGarageSpaceInfo().partCount, garageLoosePartCount(state.inventory));

console.log('test-cargo-garage: ok');
