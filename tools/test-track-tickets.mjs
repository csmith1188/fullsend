// Practice-loop tickets: chance, cap, leave, catch-up, day-roll payout, live visits.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  TICKET_PRICE_MIN,
  TICKET_LAP_CAREER_MIN,
  TICKET_MAX_CARS,
  ticketBuyChance,
  ticketOccupancy,
  runTicketOpportunity,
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

{
  const career = makeDefaultCareer();
  career.notoriety = 80;
  career.ticketPrice = 5;
  career.ticketRng = 99;
  career.ticketOnTrack = 0b01111111; // 7 cars
  const before = career.ticketSold;
  // Force every road car's buy roll by repeating until a road car exists.
  career.ticketOnTrack = 0b01111111;
  let flagged = false;
  for (let i = 0; i < 40 && !flagged; i++) {
    career.ticketOnTrack = 0b01111111;
    runTicketOpportunity(career);
    if (career.ticketRaiseFlag) flagged = true;
  }
  assert.equal(ticketOccupancy(0b01111111), 7);
  assert.ok(flagged, 'an 8th successful roll sets the raise flag');
  assert.ok(career.ticketSold >= before);
}

{
  const career = makeDefaultCareer();
  career.notoriety = 40;
  career.ticketRng = 3;
  career.ticketOnTrack = 0b00000001;
  let left = 0;
  const trials = 400;
  for (let i = 0; i < trials; i++) {
    career.ticketOnTrack = 0b00000001;
    runTicketOpportunity(career);
    if (!(career.ticketOnTrack & 1)) left += 1;
  }
  const share = left / trials;
  assert.ok(share > 0.15 && share < 0.35, `about 25% leave after a lap (got ${share.toFixed(2)})`);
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
  state.career.ticketOccSum = 1;
  state.career.ticketOccMin = 1;
  state.career.ticketRaiseFlag = false;
  advanceCareerDayOnState(state);
  assert.equal(state.career.ticketPrice, 5, 'low occupancy drops the price $5');
}

{
  const state = makeDefaultPlayerSave();
  state.career.hour = 20;
  state.career.ticketPrice = 5;
  state.career.ticketOccSum = 0;
  state.career.ticketOccMin = 10;
  advanceCareerDayOnState(state);
  assert.equal(state.career.ticketPrice, 5, 'price never drops below $5');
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
