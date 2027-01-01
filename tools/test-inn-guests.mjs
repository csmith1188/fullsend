// Guests at the Inn bar: only from 6 PM, 1 to 6 different characters in different seats, the same
// crowd all evening, and pictures up to date. Run: node tools/test-inn-guests.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { INN_GUESTS, INN_GUEST_ZOOM, INN_SEATS, innGuestsTonight } from '../public/src/inn-guests.js';
import { makeDefaultCareer, nextCalendarDate } from '../public/src/career-calendar.js';

const root = path.resolve(import.meta.dirname, '..');
const layout = JSON.parse(fs.readFileSync(path.join(root, 'assets', 'fullsend-bar-layout.json'), 'utf8'));
assert.deepEqual(
  INN_SEATS.map(({ x, h }) => ({ x, h })),
  [...layout.seats].sort((a, b) => a.depthOrder - b.depthOrder).map((s) => ({
    x: s.centerX, h: Math.round(s.spriteHeight * INN_GUEST_ZOOM),
  })),
  'seats match the bar layout (zoomed), far to near; how high guests sit is tuned by eye',
);
assert.equal(INN_GUESTS.length, 8);

const at = (date, hour, minute = 0) => ({ ...makeDefaultCareer(), ...date, hour, minute });
const seen = { counts: new Set(), seats: new Set(), ids: new Set(), crowds: new Set() };
let date = makeDefaultCareer();
for (let night = 0; night < 120; night++) {
  for (const [hour, minute] of [[6, 0], [12, 0], [17, 59]]) assert.deepEqual(innGuestsTonight(at(date, hour, minute), 7), [], 'nobody before 6 PM');
  const crowd = innGuestsTonight(at(date, 18), 7);
  assert.ok(crowd.length >= 1 && crowd.length <= 6, '1 to 6 guests');
  assert.equal(new Set(crowd.map((g) => g.id)).size, crowd.length, 'nobody twice');
  assert.equal(new Set(crowd.map((g) => g.seat)).size, crowd.length, 'one guest per seat');
  assert.ok(crowd.every((g) => INN_GUESTS.includes(g.id) && INN_SEATS[g.seat]));
  assert.deepEqual(crowd.map((g) => g.seat), crowd.map((g) => g.seat).sort((a, b) => a - b), 'drawn far to near');
  for (const [hour, minute] of [[18, 1], [21, 30], [23, 59], [24, 0]]) assert.deepEqual(innGuestsTonight(at(date, hour, minute), 7), crowd, 'the crowd stays all evening');
  seen.counts.add(crowd.length);
  seen.crowds.add(JSON.stringify(crowd));
  crowd.forEach((g) => { seen.seats.add(g.seat); seen.ids.add(g.id); });
  date = { ...date, ...nextCalendarDate(date) };
}
assert.equal(seen.counts.size, 6, 'every crowd size comes up');
assert.equal(seen.seats.size, 6, 'every seat is used');
assert.equal(seen.ids.size, 8, 'every character visits');
assert.ok(seen.crowds.size > 100, 'nights differ');
assert.notDeepEqual(
  Array.from({ length: 10 }, (_, i) => innGuestsTonight(at({ day: i + 1 }, 20), 1)),
  Array.from({ length: 10 }, (_, i) => innGuestsTonight(at({ day: i + 1 }, 20), 2)),
  'players get different crowds',
);
assert.deepEqual(innGuestsTonight(null), []);

execFileSync(process.execPath, [path.join(root, 'tools', 'generate-inn-guests.mjs'), '--check'], { stdio: 'inherit' });
console.log('Inn guest checks passed');
