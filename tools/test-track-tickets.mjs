// Practice-loop tickets: chance, cap, visit length, time skips, day-roll price, live visits.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  TICKET_PRICE_MIN,
  TICKET_LAP_CAREER_MIN,
  TICKET_MAX_CARS,
  ticketBuyChance,
  ticketOccupancy,
  rollTicketVisitMinutes,
  settleTicketCatchUpUnlessLive,
  TICKET_VISIT_ENTRY_MIN,
  TICKET_VISIT_LAP_MIN,
  TICKET_VISIT_EXIT_MIN,
  TICKET_DROP_MIN_OBSERVED,
  TICKET_LOOP_BRANCH,
  settleTicketMinutesOnCareer,
  payoutTrackTicketsOnCareer,
  acceptLiveTicketVisits,
  makeTicketVisitContext,
  CEDAR_VALLEY_MAIN_LENGTH,
} from '../public/src/track-tickets.js';
import { makeDefaultCareer, sanitizeCareer } from '../public/src/career-calendar.js';
import {
  makeDefaultPlayerSave,
  advanceCareerDayOnState,
  advanceCareerMinutesOnState,
  advanceCareerHourOnState,
  advanceCareerClockToOnState,
} from '../server/player-service.mjs';
import { loadServerTrack } from '../server/track-loader.mjs';
import { createWorldSimulation, makeMinivanBuild } from '../public/src/world-drive.js';
import { stepRaceSimulation } from '../public/src/race-sim.js';
import { isInTimeStop } from '../public/src/world-pois.js';
import { WORLD_SPEED_CAP_MPH } from '../public/src/world-pois.js';
import { SPEED_SCALE } from '../public/src/config.js';

{
  const c = sanitizeCareer({ month: 6, day: 3 });
  assert.equal(c.ticketPrice, TICKET_PRICE_MIN);
  assert.equal(c.ticketPool, 0);
  assert.equal(c.notoriety, 0);
}

assert.equal(ticketBuyChance(0, 5), 0, 'Notoriety 0 never buys');
assert.ok(ticketBuyChance(24, 5) > ticketBuyChance(24, 10), 'a $5 rise lowers chance');
assert.ok(ticketBuyChance(30, 5) > ticketBuyChance(10, 5), 'higher Notoriety raises chance');

function dayOccupancy(notoriety, price, seed = 7) {
  const career = makeDefaultCareer();
  career.notoriety = notoriety;
  career.ticketPrice = price;
  career.ticketRng = seed;
  career.hour = 6;
  career.minute = 0;
  settleTicketMinutesOnCareer(career, 12 * 60, { fromHour: 6, fromMinute: 0 });
  return {
    avg: career.ticketOccMin ? career.ticketOccSum / career.ticketOccMin : 0,
    sold: career.ticketSold,
    pool: career.ticketPool,
    raise: career.ticketRaiseFlag,
    price: career.ticketPrice,
  };
}

{
  let low = 0;
  let high = 0;
  for (let seed = 1; seed <= 12; seed++) {
    low += dayOccupancy(22, 5, seed * 13).avg;
    high += dayOccupancy(22, 10, seed * 13).avg;
  }
  low /= 12;
  high /= 12;
  assert.ok(low > high, `price rise cuts occupancy (${low.toFixed(2)} -> ${high.toFixed(2)})`);
  assert.ok(Math.abs(high - 3) < 1.0, `one $5 rise leaves average occupancy near 3 (got ${high.toFixed(2)})`);
}

// A full track turns the 8th buyer away: nobody enters, no sale, and the price will rise.
{
  let flagged = false;
  for (let seed = 1; seed <= 40 && !flagged; seed++) {
    const career = makeDefaultCareer();
    career.notoriety = 80;
    career.ticketRng = seed * 7919;
    career.ticketOnTrack = 0b01111111; // 7 cars
    career.ticketCars = [500, 500, 500, 500, 500, 500, 500, 1];
    settleTicketMinutesOnCareer(career, 5, { fromHour: 10, fromMinute: 0 });
    assert.equal(ticketOccupancy(career.ticketOnTrack), TICKET_MAX_CARS);
    assert.equal(career.ticketSold, 0);
    flagged = career.ticketRaiseFlag;
  }
  assert.ok(flagged, 'an 8th successful roll sets the raise flag');
}

// Visits end on a 25% roll after each practice-loop lap, so they average 4 laps.
{
  let x = 12345;
  const rand = () => { x = (Math.imul(x, 1103515245) + 12345) >>> 0; return x / 4294967296; };
  const trials = 4000;
  const shortest = TICKET_VISIT_ENTRY_MIN + TICKET_VISIT_EXIT_MIN;
  let sum = 0;
  let oneLap = 0;
  for (let i = 0; i < trials; i++) {
    const m = rollTicketVisitMinutes(rand);
    sum += m;
    if (m === shortest) oneLap += 1;
  }
  const mean = shortest + 3 * TICKET_VISIT_LAP_MIN;
  assert.ok(Math.abs(oneLap / trials - 0.25) < 0.04, `about 25% leave after a lap (got ${(oneLap / trials).toFixed(2)})`);
  assert.ok(Math.abs(sum / trials - mean) < mean * 0.06, `visits average ${mean} minutes (got ${(sum / trials).toFixed(0)})`);
}

// A time skip gives the same day however it is split: one jump, hours, or single minutes.
{
  const run = (chunk) => {
    const career = makeDefaultCareer();
    Object.assign(career, { notoriety: 40, ticketRng: 4242 });
    for (let t = 0; t < 720; t += chunk) {
      settleTicketMinutesOnCareer(career, chunk, { fromHour: 6 + Math.floor(t / 60), fromMinute: t % 60 });
    }
    return career;
  };
  const whole = run(720);
  for (const chunk of [60, 1]) {
    const split = run(chunk);
    assert.equal(split.ticketSold, whole.ticketSold, `${chunk}-minute steps sell the same`);
    assert.equal(split.ticketRaiseFlag, whole.ticketRaiseFlag);
    assert.ok(Math.abs(split.ticketOccSum - whole.ticketOccSum) < 0.01);
  }
}

// Time skips do not put everyone on the track at once.
{
  const days = 400;
  let raised = 0;
  let occ = 0;
  let sold = 0;
  let biggestMinute = 0;
  for (let seed = 1; seed <= days; seed++) {
    const d = dayOccupancy(40, 5, seed * 7919);
    raised += d.raise ? 1 : 0;
    occ += d.avg;
    sold += d.sold;
  }
  for (let seed = 1; seed <= 40; seed++) {
    const career = makeDefaultCareer();
    Object.assign(career, { notoriety: 40, ticketRng: seed * 7919 });
    for (let t = 0; t < 720; t++) {
      const res = settleTicketMinutesOnCareer(career, 1, { fromHour: 6 + Math.floor(t / 60), fromMinute: t % 60 });
      biggestMinute = Math.max(biggestMinute, res.sold);
    }
  }
  assert.ok(raised / days < 0.2, `a skipped day at $5 rarely raises the price (got ${(raised / days).toFixed(2)})`);
  assert.ok(raised > 0, 'a skipped day can still raise the price');
  // The live world sim at Notoriety 40 and $5: about 3.3 cars on average and 14 tickets a day.
  assert.ok(occ / days > 2.8 && occ / days < 4.4, `average crowd near the live one (got ${(occ / days).toFixed(2)})`);
  assert.ok(sold / days > 11 && sold / days < 18, `tickets near the live count (got ${(sold / days).toFixed(1)})`);
  assert.ok(biggestMinute <= 3, `buyers arrive spread out (got ${biggestMinute} in one minute)`);
}

// While the player drives, only the live world may sell or raise; the background sim may not.
{
  let simRaised = 0;
  for (let seed = 1; seed <= 300; seed++) {
    const fresh = () => Object.assign(makeDefaultCareer(), { notoriety: 80, ticketRng: seed * 7919 });
    const skip = fresh();
    settleTicketMinutesOnCareer(skip, 720, { fromHour: 6, fromMinute: 0 });
    if (!skip.ticketRaiseFlag) continue;
    simRaised += 1;
    const live = fresh();
    settleTicketCatchUpUnlessLive(live, 720, { fromHour: 6, fromMinute: 0, liveCovered: true });
    assert.equal(live.ticketRaiseFlag, false, 'the background sim cannot raise the price of a driven day');
    assert.equal(live.ticketSold, 0);
    assert.ok(live.ticketOccMin > 0, 'a driven day still counts occupancy');
    acceptLiveTicketVisits(Object.assign(live, { hour: 12 }), 0, { realSeconds: 2, raiseFlag: true });
    settleTicketCatchUpUnlessLive(live, 60, { fromHour: 12, fromMinute: 0, liveCovered: true });
    assert.equal(live.ticketRaiseFlag, true, 'a full track the player saw does raise it');
  }
  assert.ok(simRaised > 0);
}

{
  const career = makeDefaultCareer();
  career.notoriety = 20;
  career.ticketPrice = 5;
  career.ticketRng = 5;
  settleTicketMinutesOnCareer(career, 60, { fromHour: 10, fromMinute: 0 });
  assert.equal(career.ticketPool, career.ticketSold * 5, 'pool equals tickets times current price');
}

{
  const career = makeDefaultCareer();
  career.notoriety = 24;
  career.ticketRng = 8;
  const hour = settleTicketMinutesOnCareer(career, 60, { fromHour: 11, fromMinute: 0 });
  const opps = 60 / TICKET_LAP_CAREER_MIN;
  assert.ok(hour.minutes === 60);
  assert.ok(opps > 0.2 && opps < 0.4, `a quiz hour is a fraction of a main-road lap (${opps.toFixed(2)})`);
  const night = makeDefaultCareer();
  night.notoriety = 40;
  const none = settleTicketMinutesOnCareer(night, 60, { fromHour: 19, fromMinute: 0 });
  assert.equal(none.sold, 0);
  assert.equal(night.ticketPool, 0, 'no sales outside 6:00-18:00');
  const held = makeDefaultCareer();
  held.notoriety = 40;
  const blocked = settleTicketMinutesOnCareer(held, 60, { fromHour: 14, fromMinute: 0, raceHold: true });
  assert.equal(blocked.sold, 0, 'no sales during a tournament session');
}

{
  const state = makeDefaultPlayerSave();
  state.career.hour = 10;
  state.career.notoriety = 28;
  state.career.ticketRng = 21;
  advanceCareerHourOnState(state, 1);
  const sold = state.career.ticketSold;
  const pool = state.career.ticketPool;
  assert.ok(pool === sold * state.career.ticketPrice);
  state.career.hour = 20;
  const money = state.money;
  advanceCareerDayOnState(state);
  assert.equal(state.money, money + pool);
  assert.equal(state.career.ticketPool, 0);
  assert.ok(state.career.ticketPrice >= TICKET_PRICE_MIN);
}

{
  const state = makeDefaultPlayerSave();
  state.career.hour = 20;
  state.career.ticketPrice = 10;
  state.career.ticketOccSum = TICKET_DROP_MIN_OBSERVED;
  state.career.ticketOccMin = TICKET_DROP_MIN_OBSERVED;
  state.career.ticketRaiseFlag = false;
  advanceCareerDayOnState(state);
  assert.equal(state.career.ticketPrice, 5, 'low occupancy drops the price $5');
}

{
  const state = makeDefaultPlayerSave();
  state.career.hour = 20;
  state.career.ticketPrice = 5;
  state.career.ticketOccSum = 0;
  state.career.ticketOccMin = TICKET_DROP_MIN_OBSERVED;
  advanceCareerDayOnState(state);
  assert.equal(state.career.ticketPrice, 5, 'price never drops below $5');
}

// A day that was mostly not simulated says nothing about demand, so the price stays.
{
  const at = (hour) => {
    const state = makeDefaultPlayerSave();
    Object.assign(state.career, { hour, minute: 0, notoriety: 1, ticketPrice: 10 });
    return state;
  };
  const early = at(6);
  advanceCareerDayOnState(early);
  assert.equal(early.career.ticketPrice, 10, 'ending the day at 6:00 AM keeps the price');

  // Drive out to a contest in the morning; entering it jumps to 7:00 PM with sales held.
  const race = at(6);
  advanceCareerMinutesOnState(race, 4 * 60);
  advanceCareerClockToOnState(race, 19, 0, { ticketRaceHold: true });
  advanceCareerDayOnState(race);
  assert.equal(race.career.ticketPrice, 10, 'a contest day keeps the price');

  // A quiet day that was simulated to closing time does drop it.
  const quiet = at(6);
  advanceCareerClockToOnState(quiet, 21, 0);
  assert.equal(quiet.career.ticketOnTrack, 0);
  assert.equal(quiet.career.ticketCars, null, 'traffic clears at closing time');
  advanceCareerDayOnState(quiet);
  assert.equal(quiet.career.ticketPrice, 5, 'a quiet full day drops the price');
  assert.equal(quiet.career.ticketSimMin, 0);
}

// Saves: the countdowns survive a round trip, and older or damaged ones start fresh.
{
  const career = makeDefaultCareer();
  Object.assign(career, { notoriety: 40, ticketRng: 99 });
  settleTicketMinutesOnCareer(career, 300, { fromHour: 6, fromMinute: 0 });
  const saved = sanitizeCareer(JSON.parse(JSON.stringify(career)));
  assert.deepEqual(saved.ticketCars, career.ticketCars);
  assert.ok(Math.abs(saved.ticketSimMin - 300) < 0.01);
  for (const bad of [undefined, 'x', [1, 2], [1, 2, 3, 4, 5, 6, 7, -1], [1, 2, 3, 4, 5, 6, 7, 'x']]) {
    assert.equal(sanitizeCareer({ ...career, ticketCars: bad }).ticketCars, null);
  }
}

{
  const career = makeDefaultCareer();
  career.hour = 10;
  career.awayFromGarage = true;
  const first = acceptLiveTicketVisits(career, 20, { realSeconds: 10 });
  const cap = Math.floor(((10 * 2) / TICKET_LAP_CAREER_MIN) * 8);
  assert.ok(first.accepted <= cap, 'live visits cannot exceed the opportunity cap');
  const held = acceptLiveTicketVisits(career, 3, { realSeconds: 10, raceHold: true });
  assert.equal(held.accepted, 0);
}

{
  const data = JSON.parse(readFileSync(new URL('../custom-maps/master/track-data.json', import.meta.url), 'utf8'));
  const assets = Object.fromEntries(Object.entries(data.assets).map(([k, f]) => [k, `../custom-maps/master/${f}`]));
  const track = loadServerTrack({ ...data, id: 'master', isCustom: true, assets }, false);
  assert.ok(Math.abs(track.totalLength - CEDAR_VALLEY_MAIN_LENGTH) < 2, 'cached main length matches the master spline');
  const loopPts = track.branches[TICKET_LOOP_BRANCH].pts;
  const loopLen = loopPts.reduce((sum, pt, i) => (i ? sum + Math.hypot(pt.x - loopPts[i - 1].x, pt.y - loopPts[i - 1].y) : 0), 0);
  assert.ok(Math.abs(loopLen - 2627) < 80, `practice loop changed length (${loopLen.toFixed(0)}): re-measure TICKET_VISIT_*_MIN`);
  const career = makeDefaultCareer();
  career.notoriety = 60;
  career.ticketPrice = 5;
  career.hour = 10;
  const sim = createWorldSimulation({
    track,
    p1Build: makeMinivanBuild(),
    seed: 77,
    career,
  });
  assert.ok(sim.ok, sim.error);
  sim.ticketCtx = makeTicketVisitContext(career);
  const fork = track.branches[0].pts[track.branches[0].pts.length - 1];
  const npc = sim.racers.find((r) => r.worldTraffic && !r.worldReverse);
  npc.x = fork.x;
  npc.y = fork.y;
  npc.heading = Math.atan2(track.branches[0].pts[0].y - fork.y, track.branches[0].pts[0].x - fork.x);
  let visited = false;
  let raced = false;
  let left = false;
  let onLoop = false;
  const cap = WORLD_SPEED_CAP_MPH * SPEED_SCALE;
  for (let t = 0; t < 60 * 90; t++) {
    stepRaceSimulation(sim, { p1Input: null, isRacing: true });
    for (const r of sim.racers) {
      if (!r.worldTraffic) continue;
      if (r.worldVisit) {
        visited = true;
        if (!r.worldDrive && r.speed > cap * 1.05) raced = true;
        if (r.worldVisit.phase === 'loop') onLoop = true;
      } else if (visited && !isInTimeStop(r.x, r.y) && r.worldDrive) {
        left = true;
      }
    }
    if (visited && onLoop && left) break;
  }
  assert.ok(visited, 'at high Notoriety and $5, some NPCs buy a ticket');
  assert.ok(onLoop, 'a visiting NPC reaches the practice loop');
  assert.ok(raced, 'visiting cars use uncapped race driving');
}

{
  const quiet = makeDefaultCareer();
  quiet.hour = 10;
  const data = JSON.parse(readFileSync(new URL('../custom-maps/master/track-data.json', import.meta.url), 'utf8'));
  const assets = Object.fromEntries(Object.entries(data.assets).map(([k, f]) => [k, `../custom-maps/master/${f}`]));
  const track = loadServerTrack({ ...data, id: 'master', isCustom: true, assets }, false);
  const sim = createWorldSimulation({ track, p1Build: makeMinivanBuild(), seed: 9, career: quiet });
  for (let t = 0; t < 60 * 20; t++) stepRaceSimulation(sim, { p1Input: null, isRacing: true });
  for (const r of sim.racers) {
    if (!r.worldTraffic) continue;
    assert.equal(Boolean(r.worldVisit), false, 'Notoriety 0 traffic never buys a ticket');
    assert.equal(isInTimeStop(r.x, r.y), false, 'Notoriety 0 traffic stays on the main road');
  }
}

console.log('track ticket checks passed');
