// Morning Report: day log -> next-morning modal events.
import assert from 'node:assert/strict';
import {
  logCareerEvent,
  sanitizeCareer,
  LATE_NIGHT_MORNING_HOUR,
  DAY_START_HOUR,
} from '../public/src/career-calendar.js';
import {
  makeDefaultPlayerSave,
  advanceCareerDayOnState,
  advanceCareerMinutesOnState,
  recordTowOnState,
} from '../server/player-service.mjs';

const kinds = (state) => (state.career.morningReport?.events || []).map((e) => e.kind);

// Old saves without the new fields still load.
{
  const c = sanitizeCareer({ month: 6, day: 3 });
  assert.deepEqual(c.dayLog, []);
  assert.equal(c.morningReport, null);
}

// Day log dedupes by key.
{
  const state = makeDefaultPlayerSave();
  assert.equal(logCareerEvent(state.career, { kind: 'contest', key: 'contest:x', title: 'CONTEST WON', text: 'a' }), true);
  assert.equal(logCareerEvent(state.career, { kind: 'contest', key: 'contest:x', title: 'CONTEST WON', text: 'b' }), false);
  assert.equal(state.career.dayLog.length, 1);
}

// Manual end-day before midnight: yesterday's events reported, no sleep-in, log reset.
{
  const state = makeDefaultPlayerSave();
  state.career.hour = 21;
  logCareerEvent(state.career, { kind: 'contest', title: 'CONTEST LOST', text: 'You finished 3RD.' });
  recordTowOnState(state, { inTown: true });
  advanceCareerDayOnState(state);
  assert.equal(state.career.day, 2);
  assert.equal(state.career.hour, DAY_START_HOUR);
  assert.deepEqual(kinds(state), ['contest', 'tow']);
  assert.deepEqual(state.career.dayLog, []);
}

// Midnight rollover: stayed up late + slept in until 8 AM.
{
  const state = makeDefaultPlayerSave();
  state.career.hour = 23;
  state.career.minute = 50;
  const res = advanceCareerMinutesOnState(state, 20);
  assert.equal(res.advancedDay, true);
  assert.equal(state.career.hour, LATE_NIGHT_MORNING_HOUR);
  assert.ok(kinds(state).includes('sleptIn'));
}

// Friday -> Saturday: tournament day; shipment arriving today flagged at noon.
{
  const state = makeDefaultPlayerSave();
  state.career.day = 6; // June 6 is Friday (June 1 = Sunday)
  state.career.hour = 20;
  state.career.pendingShipments = [{
    id: 'ship1', kind: 'part', payload: null, arriveMonth: 6, arriveDay: 7, arriveYearOffset: 0,
  }];
  advanceCareerDayOnState(state);
  assert.equal(state.career.day, 7);
  assert.deepEqual(kinds(state), ['shipmentToday', 'tournamentDay']);
  // Shipment is not delivered at 6 AM.
  assert.equal(state.career.pendingShipments.length, 1);
}

// Unacked report carries over across another roll, dropping stale "today" items.
{
  const state = makeDefaultPlayerSave();
  state.career.day = 6;
  state.career.hour = 20;
  logCareerEvent(state.career, { kind: 'contest', title: 'CONTEST WON', text: 'won' });
  advanceCareerDayOnState(state); // -> Sat
  assert.deepEqual(kinds(state), ['contest', 'tournamentDay']);
  advanceCareerDayOnState(state); // -> Sun, not acked
  assert.deepEqual(kinds(state), ['contest']);
}

// Tow after the day rolled mid-outing lands in the current report.
{
  const state = makeDefaultPlayerSave();
  state.career.hour = 23;
  state.career.minute = 59;
  advanceCareerMinutesOnState(state, 1);
  recordTowOnState(state, { inTown: false });
  assert.equal(kinds(state)[0], 'tow');
  assert.deepEqual(state.career.dayLog, []);
}

console.log('morning report checks passed');
