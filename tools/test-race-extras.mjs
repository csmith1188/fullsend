// Verify race extras: trailer + cargo detach for races, EXTRA_PARTS catalog, reattach.

import assert from 'assert';
import {
  EXTRA_PARTS,
  detachRaceExtras,
  reattachRaceExtras,
  buildRaceExtrasStash,
} from '../public/src/race-extras.js';
import { buildRaceDescriptor } from '../public/src/race-sim.js';
import { getInstalledTrailer } from '../public/src/cargo.js';
import { PARTS_CATALOG, computeBuildStats } from '../public/src/parts-data.js';
import { MAPS } from '../public/src/track-data.js';
import { makeStarterBuild } from '../server/player-service.mjs';

assert.ok(Array.isArray(EXTRA_PARTS) && EXTRA_PARTS.length >= 3, 'EXTRA_PARTS catalog');
assert.deepStrictEqual(
  EXTRA_PARTS.map((e) => e.id),
  ['vehicle_cargo', 'trailer', 'trailer_cargo', 'race_inventory'],
  'EXTRA_PARTS ids'
);

const garageBuild = makeStarterBuild();
garageBuild.id = 'build-race-extras-1';
garageBuild.parts.options = [
  { uid: 'opt-snorkel', partId: 'opt_snorkel', quality: 'STANDARD', broken: false },
  { uid: 'opt-trailer', partId: 'opt_trailer_medium', quality: 'STANDARD', broken: false },
];

const cargoState = {
  builds: [garageBuild],
  inventory: [
    {
      uid: 'cargo-part-1',
      partId: 'engine_light',
      quality: 'LOW',
      broken: false,
      stowedIn: `b:${garageBuild.id}`,
    },
    {
      uid: 'cargo-part-2',
      partId: 'tires_28',
      quality: 'STANDARD',
      broken: false,
      stowedIn: 'p:opt-trailer',
    },
  ],
  activeBuildIdx: 0,
};

assert.ok(getInstalledTrailer(garageBuild), 'garage has trailer');

const { raceBuild, extras, cargoWeightLbs } = detachRaceExtras(garageBuild, cargoState);
assert.strictEqual(cargoWeightLbs, 0);
assert.ok(raceBuild, 'race build');
assert.strictEqual(getInstalledTrailer(raceBuild), null, 'trailer stripped from race build');
assert.ok(
  (raceBuild.parts.options || []).some((p) => p && p.partId === 'opt_snorkel'),
  'non-trailer options kept'
);
assert.ok(extras.some((e) => e.extraId === 'trailer'), 'trailer in extras');
assert.ok(extras.some((e) => e.extraId === 'vehicle_cargo'), 'vehicle cargo in extras');
assert.ok(extras.some((e) => e.extraId === 'trailer_cargo'), 'trailer cargo in extras');

// Garage build untouched
assert.ok(getInstalledTrailer(garageBuild), 'garage trailer still installed');
assert.strictEqual(cargoState.inventory[0].stowedIn, `b:${garageBuild.id}`, 'bed cargo still stowed');
assert.strictEqual(cargoState.inventory[1].stowedIn, 'p:opt-trailer', 'trailer cargo still stowed');

const restored = reattachRaceExtras(raceBuild, extras);
assert.ok(getInstalledTrailer(restored.build), 'reattach puts trailer back on clone');

const stash = buildRaceExtrasStash(extras, []);
assert.ok(stash.p1.length >= 3 && stash.p2.length === 0);

const trailerWeight = PARTS_CATALOG.opt_trailer_medium.weight;
const withTrailerStats = computeBuildStats(garageBuild);
const raceStats = computeBuildStats(raceBuild, { cargoWeightLbs: 0 });
assert.ok(
  withTrailerStats.totalWeight - raceStats.totalWeight >= trailerWeight - 1,
  'race build drops trailer weight'
);

const descriptor = buildRaceDescriptor({
  mode: 'TIME_TRIAL',
  mapId: MAPS[0].id,
  seed: 42,
  p1Build: garageBuild,
  cargoState,
});
assert.strictEqual(descriptor.p1CargoWeightLbs, 0);
assert.strictEqual(getInstalledTrailer(descriptor.p1Build), null);
assert.ok(descriptor.extras && descriptor.extras.p1.length >= 3);
assert.ok(
  (descriptor.p1Build.parts.options || []).some((p) => p && p.partId === 'opt_snorkel'),
  'descriptor keeps non-trailer options'
);

const contest = buildRaceDescriptor({
  mode: 'CONTEST',
  mapId: MAPS[0].id,
  seed: 42,
  p1Build: garageBuild,
  cargoState,
  racePool: { homeBuildId: garageBuild.id, includeTow: true },
});
assert.ok(contest.raceInventory, 'contest parks race inventory');
assert.ok(
  contest.raceInventory.items.some((item) => item.uid === 'cargo-part-1'),
  'bed cargo is in the contest race inventory'
);
assert.ok(
  contest.raceInventory.items.some((item) => item.uid === 'cargo-part-2'),
  'trailer cargo is in the contest race inventory'
);
assert.strictEqual(cargoState.inventory[0].stowedIn, `b:${garageBuild.id}`, 'save cargo stays stowed');
assert.ok(contest.extras.raceInventory, 'extras stash keeps the race inventory');

console.log('test-race-extras: ok');
