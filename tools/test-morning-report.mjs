// Morning Report: day log -> next-morning modal events.
import assert from 'node:assert/strict';
import {
  logCareerEvent,
  sanitizeCareer,
  LATE_NIGHT_MORNING_HOUR,
  DAY_START_HOUR,
  TOW_ARRIVAL_HOUR,
  towEndsDay,
  WEATHER_FORECAST_VERSION,
  calendarHasDelivery,
  calendarWeatherId,
} from '../public/src/career-calendar.js';
import {
  makeDefaultPlayerSave,
  advanceCareerDayOnState,
  advanceCareerMinutesOnState,
  deliverDueShipmentsToState,
  recordTowOnState,
  applyTowOnState,
} from '../server/player-service.mjs';

// Daily rain is a random roll, so the general checks ignore it (covered separately below).
const kinds = (state) => (state.career.morningReport?.events || [])
  .map((e) => e.kind)
  .filter((k) => k !== 'rainToday' && k !== 'stormToday');
const allKinds = (state) => (state.career.morningReport?.events || []).map((e) => e.kind);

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
  // A blue (inside-the-fence) tow is never reported; a red one is.
  assert.equal(recordTowOnState(state, { inTown: true }), false);
  recordTowOnState(state, { inTown: false });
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
  state.career.weatherForecastVersion = WEATHER_FORECAST_VERSION;
  state.career.weatherForecast = [
    { month: 6, day: 6, yearOffset: 0, rain: false, storm: false, snow: false },
    { month: 6, day: 7, yearOffset: 0, rain: false, storm: false, snow: false },
  ];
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
  state.career.weatherForecastVersion = WEATHER_FORECAST_VERSION;
  state.career.weatherForecast = [
    { month: 6, day: 6, yearOffset: 0, rain: false, storm: false, snow: false },
    { month: 6, day: 7, yearOffset: 0, rain: false, storm: false, snow: false },
    { month: 6, day: 8, yearOffset: 0, rain: false, storm: false, snow: false },
  ];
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

// Tows: garage at 9:00 PM, the Inn the next day when later than that, and free of time in town.
{
  assert.equal(TOW_ARRIVAL_HOUR, 21);
  const at = (hour, minute = 0) => {
    const state = makeDefaultPlayerSave();
    Object.assign(state.career, { hour, minute, innHome: false });
    return state;
  };
  const tow = (state, opts) => {
    const res = applyTowOnState(state, { passTime: true, ...opts });
    const { day, hour, minute } = state.career;
    return { advancedDay: Boolean(res.advancedDay), day, hour, minute };
  };
  const towEvent = (state) => (state.career.morningReport?.events || []).find((e) => e.kind === 'tow');

  // At or before 9:00 PM: same day, 9:00 PM, still at the garage, reported tomorrow.
  for (const [h, m] of [[6, 0], [14, 25], [20, 59], [21, 0]]) {
    const state = at(h, m);
    assert.equal(towEndsDay(state.career), false);
    assert.deepEqual(tow(state), { advancedDay: false, day: 1, hour: 21, minute: 0 }, `towed at ${h}:${m}`);
    assert.equal(state.career.innHome, false);
    advanceCareerDayOnState(state);
    assert.match(towEvent(state).text, /Cedar Valley Garage/);
  }

  // After 9:00 PM: next morning at the Inn. Past midnight also sleeps in.
  for (const [h, m, morning] of [[21, 1, DAY_START_HOUR], [23, 59, DAY_START_HOUR], [1, 30, LATE_NIGHT_MORNING_HOUR]]) {
    const state = at(h, m);
    assert.equal(towEndsDay(state.career), true);
    assert.deepEqual(tow(state), { advancedDay: true, day: 2, hour: morning, minute: 0 }, `towed at ${h}:${m}`);
    assert.equal(state.career.innHome, true);
    assert.match(towEvent(state).text, /the Inn/);
  }

  // Inside the fence: nothing moves at any hour, and nothing is reported.
  for (const h of [10, 23]) {
    const state = at(h, 10);
    assert.deepEqual(tow(state, { inTown: true }), { advancedDay: false, day: 1, hour: h, minute: 10 });
    assert.deepEqual(state.career.dayLog, []);
  }

  // The day already rolled over on the way: the new morning's clock stays put.
  const rolled = at(8);
  assert.deepEqual(tow(rolled, { passTime: false }), { advancedDay: false, day: 1, hour: 8, minute: 0 });

  // Soft-locked: towed to the garage, clock stopped.
  for (const h of [10, 22]) {
    const locked = at(h);
    locked.career.softLocked = true;
    assert.deepEqual(tow(locked), { advancedDay: false, day: 1, hour: h, minute: 0 });
  }

  // A shipment due today still arrives when the tow runs past noon.
  const ship = at(10);
  ship.career.pendingShipments = [{
    id: 'ship1', kind: 'part', payload: makeDefaultPlayerSave().builds[0].parts.engine,
    arriveMonth: 6, arriveDay: 1, arriveYearOffset: 0,
  }];
  tow(ship);
  assert.equal(ship.career.pendingShipments.length, 0);
}

// Weather forecast: rolled 7 days out, kept across day rolls, rain day reported.
{
  const state = makeDefaultPlayerSave();
  state.career.hour = 20;
  state.career.weatherForecastVersion = WEATHER_FORECAST_VERSION;
  state.career.weatherForecast = [
    { month: 6, day: 1, yearOffset: 0, rain: false },
    { month: 6, day: 2, yearOffset: 0, rain: true },
    { month: 6, day: 3, yearOffset: 0, rain: false },
  ];
  advanceCareerDayOnState(state); // -> June 2 (rain)
  assert.equal(state.career.weatherForecast.length, 8);
  assert.deepEqual(state.career.weatherForecast[0], { month: 6, day: 2, yearOffset: 0, rain: true, storm: false, snow: false });
  assert.deepEqual(state.career.weatherForecast.at(-1).day, 9);
  assert.ok(allKinds(state).includes('rainToday'));
  advanceCareerDayOnState(state); // -> June 3 (dry), unacked rain item dropped as stale
  assert.equal(state.career.weatherForecast[0].rain, false);
  assert.ok(!allKinds(state).includes('rainToday'));
}

// Calendar history: past weather and deliveries stay after the day rolls and a save round trip.
{
  const state = makeDefaultPlayerSave();
  state.career.hour = 20;
  state.career.weatherForecast = [
    { month: 6, day: 1, yearOffset: 0, rain: true, storm: true },
    { month: 6, day: 2, yearOffset: 0, rain: true },
    { month: 6, day: 3, yearOffset: 0, rain: false },
  ];
  const part = makeDefaultPlayerSave().builds[0].parts.engine;
  state.career.pendingShipments = [{
    id: 'ship1', kind: 'part', payload: part, arriveMonth: 6, arriveDay: 2, arriveYearOffset: 0,
  }];
  const on = (day) => ({ month: 6, day, yearOffset: 0 });
  assert.equal(calendarHasDelivery(state.career, on(2)), true);
  advanceCareerDayOnState(state); // -> June 2
  state.career.hour = 12;
  assert.equal(deliverDueShipmentsToState(state).delivered.length, 1);
  assert.equal(state.career.pendingShipments.length, 0);
  assert.equal(calendarHasDelivery(state.career, on(2)), true); // still shown on the day itself
  advanceCareerDayOnState(state); // -> June 3
  const career = sanitizeCareer(JSON.parse(JSON.stringify(state.career)));
  assert.equal(calendarWeatherId(career, on(1)), 'storm');
  assert.equal(calendarWeatherId(career, on(2)), 'rain');
  assert.equal(calendarWeatherId(career, on(3)), 'clear');
  assert.equal(calendarWeatherId(career, on(20)), null);
  assert.equal(calendarHasDelivery(career, on(2)), true);
  assert.equal(calendarHasDelivery(career, on(1)), false);
}

// Ticket pool and price changes land in the Morning Report.
{
  const state = makeDefaultPlayerSave();
  state.career.hour = 20;
  state.career.notoriety = 20;
  state.career.ticketPool = 35;
  state.career.ticketSold = 7;
  state.career.ticketRaiseFlag = true;
  state.career.ticketPrice = 5;
  advanceCareerDayOnState(state);
  assert.equal(state.money, makeDefaultPlayerSave().money + 35);
  assert.equal(state.career.ticketPool, 0);
  assert.equal(state.career.ticketPrice, 10);
  assert.ok(kinds(state).includes('ticketSales'));
  assert.ok(kinds(state).includes('ticketPriceUp'));
}

console.log('morning report checks passed');
