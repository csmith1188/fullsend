// Refresh / disconnect penalty: a save still marked away from Cedar Valley Garage pays
// RECONNECT_PENALTY_HOURS on its next page session if it was last seen under
// RECONNECT_PENALTY_WINDOW_SEC ago, with the usual midnight -> 8 AM sleep-in. A contest or
// tournament left mid-race instead runs the clock to RACE_END_HOUR.
import assert from 'node:assert/strict';
import {
  sanitizeCareer,
  dayIndex,
  LATE_NIGHT_MORNING_HOUR,
  RECONNECT_PENALTY_HOURS,
  RECONNECT_PENALTY_WINDOW_SEC,
  RACE_END_HOUR,
} from '../public/src/career-calendar.js';
import {
  makeDefaultPlayerSave,
  applyReconnectPenaltyOnState,
  findUnsettledCareerRace,
} from '../server/player-service.mjs';

assert.equal(RECONNECT_PENALTY_HOURS, 2);
assert.equal(RECONNECT_PENALTY_WINDOW_SEC, 60);

const QUICK = 5000;

// The flag survives sanitizing; old saves default to not away.
assert.equal(sanitizeCareer({ month: 6, day: 3 }).awayFromGarage, false);
assert.equal(sanitizeCareer({ month: 6, day: 3, awayFromGarage: true }).awayFromGarage, true);

// Not away: nothing happens.
{
  const state = makeDefaultPlayerSave();
  state.career.hour = 10;
  const res = applyReconnectPenaltyOnState(state, { awayGapMs: QUICK });
  assert.equal(res.applied, false);
  assert.equal(state.career.hour, 10);
}

// Away during the day, quick refresh: +2 hours, same day, flag cleared.
{
  const state = makeDefaultPlayerSave();
  state.career.hour = 14;
  state.career.minute = 25;
  state.career.awayFromGarage = true;
  const res = applyReconnectPenaltyOnState(state, { awayGapMs: QUICK });
  assert.equal(res.applied, true);
  assert.equal(res.kind, 'refresh');
  assert.equal(res.advancedDay, false);
  assert.equal(res.minutes, 120);
  assert.equal(state.career.day, 1);
  assert.equal(state.career.hour, 16);
  assert.equal(state.career.minute, 25);
  assert.equal(state.career.awayFromGarage, false);
  // A second session does not pay again.
  assert.equal(applyReconnectPenaltyOnState(state, { awayGapMs: QUICK }).applied, false);
  assert.equal(state.career.hour, 16);
}

// Away, but gone a minute or more (or never seen, e.g. after a server restart): flag cleared, no penalty.
for (const awayGapMs of [RECONNECT_PENALTY_WINDOW_SEC * 1000, 60 * 60 * 1000, null]) {
  const state = makeDefaultPlayerSave();
  state.career.hour = 14;
  state.career.awayFromGarage = true;
  const res = applyReconnectPenaltyOnState(state, { awayGapMs });
  assert.equal(res.applied, false, `gap ${awayGapMs}`);
  assert.equal(state.career.hour, 14);
  assert.equal(state.career.awayFromGarage, false);
}

// Just under the window still pays.
{
  const state = makeDefaultPlayerSave();
  state.career.hour = 9;
  state.career.awayFromGarage = true;
  assert.equal(applyReconnectPenaltyOnState(state, { awayGapMs: RECONNECT_PENALTY_WINDOW_SEC * 1000 - 1 }).applied, true);
  assert.equal(state.career.hour, 11);
}

// Away late: the penalty runs into midnight, ends the day, next morning 8 AM; leftover dropped.
{
  const state = makeDefaultPlayerSave();
  state.career.hour = 23;
  state.career.minute = 10;
  state.career.awayFromGarage = true;
  const res = applyReconnectPenaltyOnState(state, { awayGapMs: QUICK });
  assert.equal(res.applied, true);
  assert.equal(res.advancedDay, true);
  assert.equal(state.career.day, 2);
  assert.equal(state.career.hour, LATE_NIGHT_MORNING_HOUR);
  assert.equal(state.career.minute, 0);
  const kinds = (state.career.morningReport?.events || []).map((e) => e.kind);
  assert.equal(kinds[0], 'disconnect');
  assert.ok(kinds.includes('sleptIn'));
}

// Exactly 10 PM: lands on midnight, which still rolls with the sleep-in.
{
  const state = makeDefaultPlayerSave();
  state.career.hour = 22;
  state.career.awayFromGarage = true;
  const res = applyReconnectPenaltyOnState(state, { awayGapMs: QUICK });
  assert.equal(res.advancedDay, true);
  assert.equal(state.career.hour, LATE_NIGHT_MORNING_HOUR);
}

// Clock already past midnight (garage check ran over): settle the night at 8 AM.
{
  const state = makeDefaultPlayerSave();
  state.career.hour = 1;
  state.career.awayFromGarage = true;
  const res = applyReconnectPenaltyOnState(state, { awayGapMs: QUICK });
  assert.equal(res.advancedDay, true);
  assert.equal(state.career.day, 2);
  assert.equal(state.career.hour, LATE_NIGHT_MORNING_HOUR);
}

// Soft-locked careers only clear the flag.
{
  const state = makeDefaultPlayerSave();
  state.career.hour = 15;
  state.career.softLocked = true;
  state.career.awayFromGarage = true;
  assert.equal(applyReconnectPenaltyOnState(state, { awayGapMs: QUICK }).applied, false);
  assert.equal(state.career.hour, 15);
  assert.equal(state.career.awayFromGarage, false);
}

// Contest left mid-race: clock to 9 PM whatever the gap; no 2-hour penalty on top.
for (const awayGapMs of [QUICK, 60 * 60 * 1000]) {
  const state = makeDefaultPlayerSave();
  state.career.hour = 19;
  state.career.awayFromGarage = true;
  const res = applyReconnectPenaltyOnState(state, { awayGapMs, race: { mode: 'CONTEST', raceId: 'c1', round: 0 } });
  assert.equal(res.applied, true);
  assert.equal(res.kind, 'race');
  assert.equal(res.minutes, 120);
  assert.equal(state.career.hour, RACE_END_HOUR);
  assert.equal(state.career.minute, 0);
  assert.equal(state.career.awayFromGarage, false);
}

// Tournament round 2 (2 PM) refreshed: 9 PM, not 4 PM.
{
  const state = makeDefaultPlayerSave();
  state.career.hour = 14;
  state.career.awayFromGarage = true;
  const res = applyReconnectPenaltyOnState(state, { awayGapMs: QUICK, race: { mode: 'TOURNAMENT', raceId: 't1', round: 1 } });
  assert.equal(res.kind, 'race');
  assert.equal(state.career.hour, RACE_END_HOUR);
}

// The race end never moves the clock backward (already settled past 9 PM).
{
  const state = makeDefaultPlayerSave();
  state.career.hour = 21;
  state.career.minute = 30;
  const res = applyReconnectPenaltyOnState(state, { race: { mode: 'CONTEST', raceId: 'c1', round: 0 } });
  assert.equal(res.applied, false);
  assert.equal(state.career.hour, 21);
  assert.equal(state.career.minute, 30);
}

// Only today's unsettled contest/tournament sessions count; older or unstamped ones are ignored.
{
  const career = makeDefaultPlayerSave().career;
  const today = dayIndex(career);
  const fakeDb = (rows) => ({ all: async () => rows });
  assert.equal(await findUnsettledCareerRace(fakeDb([]), 1, career), null);
  assert.equal(await findUnsettledCareerRace(fakeDb([
    { mode: 'CONTEST', race_id: 'old', round: 0, meta_json: JSON.stringify({ careerDay: today - 1 }) },
    { mode: 'CONTEST', race_id: 'legacy', round: 0, meta_json: '{}' },
  ]), 1, career), null);
  const found = await findUnsettledCareerRace(fakeDb([
    { mode: 'TOURNAMENT', race_id: 't9', round: 2, meta_json: JSON.stringify({ careerDay: today }) },
  ]), 1, career);
  assert.deepEqual(found, { mode: 'TOURNAMENT', raceId: 't9', round: 2 });
  const broken = { all: async () => { throw new Error('no table'); } };
  assert.equal(await findUnsettledCareerRace(broken, 1, career), null);
}

console.log('reconnect penalty: ok');
