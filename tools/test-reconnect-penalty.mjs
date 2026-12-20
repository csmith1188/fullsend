// Refresh / disconnect penalty: a save still marked away from Cedar Valley Garage pays
// RECONNECT_PENALTY_HOURS on its next page session, with the usual midnight -> 8 AM sleep-in.
import assert from 'node:assert/strict';
import {
  sanitizeCareer,
  LATE_NIGHT_MORNING_HOUR,
  RECONNECT_PENALTY_HOURS,
} from '../public/src/career-calendar.js';
import {
  makeDefaultPlayerSave,
  applyReconnectPenaltyOnState,
} from '../server/player-service.mjs';

assert.equal(RECONNECT_PENALTY_HOURS, 2);

// The flag survives sanitizing; old saves default to not away.
assert.equal(sanitizeCareer({ month: 6, day: 3 }).awayFromGarage, false);
assert.equal(sanitizeCareer({ month: 6, day: 3, awayFromGarage: true }).awayFromGarage, true);

// Not away: nothing happens.
{
  const state = makeDefaultPlayerSave();
  state.career.hour = 10;
  const res = applyReconnectPenaltyOnState(state);
  assert.equal(res.applied, false);
  assert.equal(state.career.hour, 10);
}

// Away during the day: +2 hours, same day, flag cleared.
{
  const state = makeDefaultPlayerSave();
  state.career.hour = 14;
  state.career.minute = 25;
  state.career.awayFromGarage = true;
  const res = applyReconnectPenaltyOnState(state);
  assert.equal(res.applied, true);
  assert.equal(res.advancedDay, false);
  assert.equal(res.minutes, 120);
  assert.equal(state.career.day, 1);
  assert.equal(state.career.hour, 16);
  assert.equal(state.career.minute, 25);
  assert.equal(state.career.awayFromGarage, false);
  // A second session does not pay again.
  assert.equal(applyReconnectPenaltyOnState(state).applied, false);
  assert.equal(state.career.hour, 16);
}

// Away late: the penalty runs into midnight, ends the day, next morning 8 AM; leftover dropped.
{
  const state = makeDefaultPlayerSave();
  state.career.hour = 23;
  state.career.minute = 10;
  state.career.awayFromGarage = true;
  const res = applyReconnectPenaltyOnState(state);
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
  const res = applyReconnectPenaltyOnState(state);
  assert.equal(res.advancedDay, true);
  assert.equal(state.career.hour, LATE_NIGHT_MORNING_HOUR);
}

// Clock already past midnight (garage check ran over): settle the night at 8 AM.
{
  const state = makeDefaultPlayerSave();
  state.career.hour = 1;
  state.career.awayFromGarage = true;
  const res = applyReconnectPenaltyOnState(state);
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
  assert.equal(applyReconnectPenaltyOnState(state).applied, false);
  assert.equal(state.career.hour, 15);
  assert.equal(state.career.awayFromGarage, false);
}

console.log('reconnect penalty: ok');
