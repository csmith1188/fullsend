import assert from 'node:assert/strict';
import {
  daylightFactor,
  seasonalMinuteShift,
  canStartTournament,
  makeDefaultCareer,
  recordLedger,
} from '../public/src/career-calendar.js';
import {
  canLoad,
  loadCargo,
  tradeUpPreview,
  chassisCargoSpace,
} from '../public/src/cargo.js';

const june = { month: 6, day: 1, yearOffset: 0, hour: 5, minute: 0 };
assert.equal(seasonalMinuteShift(june), 0);
assert.ok(Math.abs(daylightFactor(june) - 0.5) < 0.02, 'June 1 5:00 is halfway through dawn');
assert.equal(daylightFactor({ ...june, hour: 12 }), 1);
assert.equal(daylightFactor({ ...june, hour: 22 }), 0);

const dec = { month: 12, day: 1, yearOffset: 0, hour: 4, minute: 0 };
assert.ok(seasonalMinuteShift(dec) > 180, 'Dec 1 shift is the seasonal peak');
const after = { month: 12, day: 2, yearOffset: 0, hour: 4, minute: 0 };
assert.equal(seasonalMinuteShift(after), seasonalMinuteShift(dec) - 1);

const satNoon = { ...makeDefaultCareer(), hour: 12, minute: 0 };
satNoon.day = 7;
assert.equal(canStartTournament(satNoon), true);
satNoon.minute = 1;
assert.equal(canStartTournament(satNoon), false);

assert.equal(chassisCargoSpace('cars'), 1);
assert.equal(chassisCargoSpace('truck'), 4);

const trailer = {
  uid: 'trail',
  partId: 'opt_trailer_medium',
  quality: 'STANDARD',
  broken: false,
};
const chassis = {
  id: 'race',
  name: 'HAULER',
  chassisId: 'truck',
  chassisQuality: 'STANDARD',
  parts: {},
};
const state = {
  builds: [chassis],
  inventory: [trailer],
  activeBuildIdx: 0,
};
const loaded = canLoad(state, 'p:trail', { kind: 'chassis', buildId: 'race' });
assert.equal(loaded.ok, true, loaded.error || 'medium trailer should haul a chassis');
assert.equal(loadCargo(state, 'p:trail', { kind: 'chassis', buildId: 'race' }).ok, true);
assert.equal(chassis.stowedIn, 'p:trail');
assert.equal(canLoad(state, 'b:race', { kind: 'chassis', buildId: 'race' }).ok, false);

const preview = tradeUpPreview([
  { quality: 'LOW' },
  { quality: 'HIGH' },
  { quality: 'STANDARD' },
]);
assert.equal(preview.quality, 'STANDARD');
const high = tradeUpPreview([
  { quality: 'HIGH' },
  { quality: 'HIGH' },
  { quality: 'HIGH' },
]);
assert.equal(high.kind, 'chassis');

const career = makeDefaultCareer();
recordLedger(career, { kind: 'spent', amount: 40, label: 'BOLT' });
assert.equal(career.ledger.spent, 40);
assert.equal(career.ledger.receipts.length, 1);

console.log('open world checks passed');
