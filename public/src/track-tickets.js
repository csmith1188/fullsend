// Cedar Valley practice-loop tickets (isomorphic).
// Notoriety draws world traffic onto the garage track out back. Money stays on the
// career save; this module never talks to the network.

import { SPEED_SCALE } from './config.js';
import { WORLD_TRAFFIC_COUNT, WORLD_SPEED_CAP_MPH } from './world-pois.js';
import { SURFACE_TYPES } from './track-data.js';

export const TICKET_PRICE_MIN = 5;
export const TICKET_PRICE_STEP = 5;
export const TICKET_OPEN_HOUR = 6;
export const TICKET_CLOSE_HOUR = 18;
export const TICKET_MAX_CARS = 7;
export const TICKET_LEAVE_CHANCE = 0.25;
export const TICKET_OCC_DROP = 2.5;
export const TICKET_ACCESS_BRANCH = 0;
export const TICKET_LOOP_BRANCH = 3;
/** Cedar Valley main-loop length (wu), from the master spline. */
export const CEDAR_VALLEY_MAIN_LENGTH = 10039.5;
/** Career minutes for one NPC main-road lap at the 40 mph world cap (1 s = 2 min). */
export const TICKET_LAP_CAREER_MIN =
  (CEDAR_VALLEY_MAIN_LENGTH / (WORLD_SPEED_CAP_MPH * SPEED_SCALE)) * 2;
/**
 * Career minutes of a practice-loop visit, measured from visiting cars in the live world
 * sim: buying at the fork to the first line crossing, each full loop lap, and the last
 * line crossing back out to the main road.
 */
export const TICKET_VISIT_ENTRY_MIN = 14;
export const TICKET_VISIT_LAP_MIN = 61;
export const TICKET_VISIT_EXIT_MIN = 19;
/** The track opens empty: occupancy counts only after one main-road lap of traffic. */
export const TICKET_WARMUP_MIN = TICKET_LAP_CAREER_MIN;
/** Counted minutes a day needs before low occupancy may drop the price. */
export const TICKET_DROP_MIN_OBSERVED = 240;
export const TICKET_CHANCE_NOTORIETY = 14;
export const TICKET_CHANCE_BASE = 1.18;

const FORK_REACH = 92;
const LOOP_JOIN_REACH = 48;
const ACCESS_END_REACH = 36;

export function makeDefaultTicketCareer() {
  return {
    ticketPrice: TICKET_PRICE_MIN,
    ticketPool: 0,
    ticketRaiseFlag: false,
    ticketSold: 0,
    ticketOccSum: 0,
    ticketOccMin: 0,
    ticketOnTrack: 0,
    ticketSimMin: 0,
    ticketCars: null,
    ticketRng: 1,
    ticketLiveUsed: 0,
    ticketLiveBudget: 0,
  };
}

/** Minutes until each traffic car's next event, or null when the day has not started. */
function sanitizeTicketCars(raw) {
  if (!Array.isArray(raw) || raw.length !== WORLD_TRAFFIC_COUNT) return null;
  const cars = raw.map(Number);
  return cars.every((m) => Number.isFinite(m) && m >= 0) ? cars : null;
}

export function sanitizeTicketCareer(raw) {
  const d = makeDefaultTicketCareer();
  const src = raw && typeof raw === 'object' ? raw : {};
  let price = Math.round(Number(src.ticketPrice));
  if (!Number.isFinite(price) || price < TICKET_PRICE_MIN) price = TICKET_PRICE_MIN;
  price = TICKET_PRICE_MIN + Math.round((price - TICKET_PRICE_MIN) / TICKET_PRICE_STEP) * TICKET_PRICE_STEP;
  const onTrack = Math.max(0, Math.min(255, Math.floor(Number(src.ticketOnTrack) || 0)));
  return {
    ticketPrice: price,
    ticketPool: Math.max(0, Math.round(Number(src.ticketPool) || 0)),
    ticketRaiseFlag: Boolean(src.ticketRaiseFlag),
    ticketSold: Math.max(0, Math.round(Number(src.ticketSold) || 0)),
    ticketOccSum: Math.max(0, Number(src.ticketOccSum) || 0),
    ticketOccMin: Math.max(0, Number(src.ticketOccMin) || 0),
    ticketOnTrack: onTrack,
    ticketSimMin: Math.max(0, Number(src.ticketSimMin) || 0),
    ticketCars: sanitizeTicketCars(src.ticketCars),
    ticketRng: (Math.floor(Number(src.ticketRng) || 1) >>> 0) || 1,
    ticketLiveUsed: Math.max(0, Math.round(Number(src.ticketLiveUsed) || 0)),
    ticketLiveBudget: Math.max(0, Number(src.ticketLiveBudget) || 0),
  };
}

export function ticketHourOpen(career) {
  const hour = Number(career?.hour);
  const minute = Number(career?.minute) || 0;
  if (!Number.isFinite(hour)) return false;
  const t = hour * 60 + minute;
  return t >= TICKET_OPEN_HOUR * 60 && t < TICKET_CLOSE_HOUR * 60;
}

export function ticketBuyChance(notoriety, price) {
  const n = Math.max(0, Number(notoriety) || 0);
  if (n <= 0) return 0;
  const p = Math.max(TICKET_PRICE_MIN, Number(price) || TICKET_PRICE_MIN);
  const fame = 1 - Math.exp(-n / TICKET_CHANCE_NOTORIETY);
  const chance = TICKET_CHANCE_BASE * fame * (TICKET_PRICE_MIN / p);
  return Math.max(0, Math.min(0.92, chance));
}

export function ticketOccupancy(onTrackMask) {
  let n = 0;
  let bits = Math.max(0, Math.floor(Number(onTrackMask) || 0));
  while (bits) {
    n += bits & 1;
    bits >>= 1;
  }
  return n;
}

export function ticketAverageOccupancy(career) {
  const min = Number(career?.ticketOccMin) || 0;
  if (min <= 0) return 0;
  return (Number(career?.ticketOccSum) || 0) / min;
}

function nextRand(career) {
  let x = (career.ticketRng >>> 0) || 1;
  x ^= x << 13;
  x ^= x >>> 17;
  x ^= x << 5;
  career.ticketRng = x >>> 0;
  return (career.ticketRng >>> 0) / 4294967296;
}

function setOnTrack(career, idx, on) {
  const bit = 1 << idx;
  if (on) career.ticketOnTrack |= bit;
  else career.ticketOnTrack &= ~bit;
}

function isOnTrack(career, idx) {
  return Boolean(career.ticketOnTrack & (1 << idx));
}

function sellTicket(career) {
  const price = Math.max(TICKET_PRICE_MIN, Math.round(Number(career.ticketPrice) || TICKET_PRICE_MIN));
  career.ticketPool = Math.max(0, Math.round(Number(career.ticketPool) || 0) + price);
  career.ticketSold = Math.max(0, Math.round(Number(career.ticketSold) || 0) + 1);
}

/** Length of one visit: laps until the 25% leave roll hits, plus the way in and out. */
export function rollTicketVisitMinutes(rand) {
  let minutes = TICKET_VISIT_ENTRY_MIN + TICKET_VISIT_EXIT_MIN;
  while (rand() >= TICKET_LEAVE_CHANCE) minutes += TICKET_VISIT_LAP_MIN;
  return minutes;
}

/** Spread the traffic around the main road, so each car reaches the fork at its own time. */
function seedTicketCars(career) {
  career.ticketCars = Array.from(
    { length: WORLD_TRAFFIC_COUNT },
    () => nextRand(career) * TICKET_LAP_CAREER_MIN,
  );
}

/**
 * One car's countdown ran out. A visiting car is back on the main road and owes a full lap
 * before the fork. A road car is at the fork: it may buy, and a buyer that finds the track
 * full drives on and sets the raise flag.
 */
function runTicketCarEvent(career, idx) {
  let next = TICKET_LAP_CAREER_MIN;
  if (isOnTrack(career, idx)) {
    setOnTrack(career, idx, false);
  } else if (nextRand(career) < ticketBuyChance(career.notoriety, career.ticketPrice)) {
    if (ticketOccupancy(career.ticketOnTrack) >= TICKET_MAX_CARS) {
      career.ticketRaiseFlag = true;
    } else {
      setOnTrack(career, idx, true);
      sellTicket(career);
      next = rollTicketVisitMinutes(() => nextRand(career));
    }
  }
  career.ticketCars[idx] = next;
}

/** Run open, unheld minutes car by car. The result does not depend on how they are split up. */
function runTicketMinutes(career, minutes) {
  if (!career.ticketCars) seedTicketCars(career);
  const cars = career.ticketCars;
  let left = minutes;
  while (left > 1e-6) {
    const step = Math.min(left, ...cars);
    const counted = Math.max(0, step - Math.max(0, TICKET_WARMUP_MIN - career.ticketSimMin));
    career.ticketOccSum += ticketOccupancy(career.ticketOnTrack) * counted;
    career.ticketOccMin += counted;
    career.ticketSimMin += step;
    left -= step;
    for (let i = 0; i < cars.length; i++) cars[i] = Math.max(0, cars[i] - step);
    for (let i = 0; i < cars.length; i++) {
      if (cars[i] <= 1e-6) runTicketCarEvent(career, i);
    }
  }
}

function clearTicketTraffic(career) {
  career.ticketOnTrack = 0;
  career.ticketCars = null;
}

function eligibleMinutesBetween(hour, minute, addMin) {
  const start = hour * 60 + minute;
  const end = start + addMin;
  const open = TICKET_OPEN_HOUR * 60;
  const close = TICKET_CLOSE_HOUR * 60;
  const a = Math.max(start, open);
  const b = Math.min(end, close);
  return Math.max(0, b - a);
}

/**
 * Advance the ticket sim by `minutes` of career time that just elapsed, starting
 * from `fromHour`:`fromMinute` (the clock before the advance).
 */
export function settleTicketMinutesOnCareer(career, minutes, { fromHour, fromMinute, raceHold = false } = {}) {
  if (!career || typeof career !== 'object') return { sold: 0, minutes: 0 };
  Object.assign(career, sanitizeTicketCareer(career));
  const add = Math.max(0, Math.floor(Number(minutes) || 0));
  if (add <= 0) return { sold: 0, minutes: 0 };
  const hour = Number.isFinite(Number(fromHour)) ? Number(fromHour) : Number(career.hour) || 0;
  const minute = Number.isFinite(Number(fromMinute)) ? Number(fromMinute) : Number(career.minute) || 0;
  const eligible = eligibleMinutesBetween(hour, minute, add);
  if (eligible <= 0 || raceHold) {
    if (!ticketHourOpen({ hour: hour + Math.floor((minute + add) / 60), minute: (minute + add) % 60 })
      && (hour * 60 + minute + add) >= TICKET_CLOSE_HOUR * 60) {
      clearTicketTraffic(career);
    }
    return { sold: 0, minutes: 0 };
  }
  const before = career.ticketSold;
  runTicketMinutes(career, eligible);
  const afterHour = hour + Math.floor((minute + add) / 60);
  const afterMin = (minute + add) % 60;
  if (afterHour * 60 + afterMin >= TICKET_CLOSE_HOUR * 60) clearTicketTraffic(career);
  return { sold: career.ticketSold - before, minutes: eligible };
}

/** Accept live visit reports up to the opportunity cap for reported real seconds. */
export function acceptLiveTicketVisits(career, visits, { raceHold = false, realSeconds = 0, raiseFlag = false } = {}) {
  if (!career || typeof career !== 'object') return { accepted: 0 };
  Object.assign(career, sanitizeTicketCareer(career));
  const secs = Math.max(0, Math.min(30, Number(realSeconds) || 0));
  career.ticketLiveBudget += secs * 2;
  if (raiseFlag) career.ticketRaiseFlag = true;
  const want = Math.max(0, Math.floor(Number(visits) || 0));
  if (want <= 0 || raceHold || !ticketHourOpen(career)) return { accepted: 0 };
  const cap = Math.floor((Number(career.ticketLiveBudget) || 0) / TICKET_LAP_CAREER_MIN) * WORLD_TRAFFIC_COUNT;
  const room = Math.max(0, cap - (Number(career.ticketLiveUsed) || 0));
  const accepted = Math.min(want, room);
  for (let i = 0; i < accepted; i++) sellTicket(career);
  career.ticketLiveUsed += accepted;
  return { accepted };
}

export function settleTicketCatchUpUnlessLive(career, minutes, opts = {}) {
  if (opts.liveCovered) {
    // Live reports own the pool and the raise flag for these minutes. The sim still runs so
    // the morning price sees a full day's occupancy, but its sales and a full track that the
    // player never saw are undone.
    const pool = career.ticketPool;
    const sold = career.ticketSold;
    const raise = career.ticketRaiseFlag;
    settleTicketMinutesOnCareer(career, minutes, opts);
    career.ticketPool = pool;
    career.ticketSold = sold;
    career.ticketRaiseFlag = raise;
    return { sold: 0, minutes };
  }
  return settleTicketMinutesOnCareer(career, minutes, opts);
}

export function payoutTrackTicketsOnCareer(career) {
  if (!career || typeof career !== 'object') {
    return { paid: 0, sold: 0, priceFrom: TICKET_PRICE_MIN, priceTo: TICKET_PRICE_MIN, raised: false, dropped: false };
  }
  Object.assign(career, sanitizeTicketCareer(career));
  const paid = Math.max(0, Math.round(Number(career.ticketPool) || 0));
  const sold = Math.max(0, Math.round(Number(career.ticketSold) || 0));
  const priceFrom = career.ticketPrice;
  const avg = ticketAverageOccupancy(career);
  // Race holds, early nights and tows leave part of the day unsimulated. Too little of it
  // says nothing about demand, so the price stays.
  const judged = career.ticketOccMin >= TICKET_DROP_MIN_OBSERVED;
  let raised = false;
  let dropped = false;
  if (career.ticketRaiseFlag) {
    career.ticketPrice += TICKET_PRICE_STEP;
    career.ticketRaiseFlag = false;
    raised = true;
  } else if (judged && avg <= TICKET_OCC_DROP && career.ticketPrice > TICKET_PRICE_MIN) {
    career.ticketPrice -= TICKET_PRICE_STEP;
    dropped = true;
  }
  const priceTo = career.ticketPrice;
  career.ticketPool = 0;
  career.ticketSold = 0;
  career.ticketOccSum = 0;
  career.ticketOccMin = 0;
  career.ticketSimMin = 0;
  clearTicketTraffic(career);
  career.ticketLiveUsed = 0;
  career.ticketLiveBudget = 0;
  return { paid, sold, priceFrom, priceTo, raised, dropped, avg };
}

export function countLiveTicketVisitors(racers) {
  let n = 0;
  for (const r of racers || []) {
    if (r && r.worldVisit) n += 1;
  }
  return n;
}

function dist(ax, ay, bx, by) {
  return Math.hypot(ax - bx, ay - by);
}

function wrapAngle(a) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function closestOnPts(pts, x, y, hint = -1) {
  let best = 0;
  let bestD = Infinity;
  const n = pts.length;
  const start = hint >= 0 ? Math.max(0, hint - 8) : 0;
  const end = hint >= 0 ? Math.min(n - 1, hint + 12) : n - 1;
  for (let i = start; i <= end; i++) {
    const d = dist(x, y, pts[i].x, pts[i].y);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  if (hint >= 0 && bestD > 40) return closestOnPts(pts, x, y, -1);
  return { index: best, dist: bestD, point: pts[best] };
}

function lookAheadPoint(pts, index, dir, look, closed) {
  const n = pts.length;
  if (n < 2) return pts[0];
  let i = index;
  let left = look;
  let guard = 0;
  while (left > 0 && guard++ < n + 2) {
    let j = i + dir;
    if (closed) j = (j + n) % n;
    else if (j < 0 || j >= n) return pts[Math.max(0, Math.min(n - 1, i))];
    const step = dist(pts[i].x, pts[i].y, pts[j].x, pts[j].y);
    if (step >= left) {
      const t = left / Math.max(1e-6, step);
      return {
        x: pts[i].x + (pts[j].x - pts[i].x) * t,
        y: pts[i].y + (pts[j].y - pts[i].y) * t,
      };
    }
    left -= step;
    i = j;
  }
  return pts[i];
}

function forkPoint(track) {
  const br = track?.branches?.[TICKET_ACCESS_BRANCH];
  if (!br || !br.pts?.length) return null;
  return br.pts[br.pts.length - 1];
}

function loopStart(track) {
  const br = track?.branches?.[TICKET_LOOP_BRANCH];
  return br?.pts?.[0] || null;
}

function accessStart(track) {
  const br = track?.branches?.[TICKET_ACCESS_BRANCH];
  return br?.pts?.[0] || null;
}

export function makeTicketVisitContext(career, { raceHold = false } = {}) {
  const c = career && typeof career === 'object' ? career : {};
  return {
    notoriety: Math.round(Number(c.notoriety) || 0),
    price: sanitizeTicketCareer(c).ticketPrice,
    hour: Number(c.hour) || 0,
    minute: Number(c.minute) || 0,
    raceHold: Boolean(raceHold),
    raiseFlag: Boolean(c.ticketRaiseFlag),
  };
}

function visitsOpen(ctx) {
  if (!ctx || ctx.raceHold) return false;
  return ticketHourOpen(ctx);
}

function racerRand(racer) {
  if (racer.ai && Number.isFinite(racer.ai.rngState)) {
    let x = racer.ai.rngState | 0;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    racer.ai.rngState = x | 0;
    return ((x >>> 0) / 4294967296);
  }
  racer.rngState = ((racer.rngState || 1) * 1664525 + 1013904223) >>> 0;
  return racer.rngState / 4294967296;
}

function startVisit(racer) {
  racer.worldVisit = {
    phase: 'approach',
    hint: -1,
    laps: 0,
    onLine: false,
    leftLine: false,
    rolled: true,
  };
}

function endVisit(racer) {
  racer.worldVisit = null;
  if (racer.ai) {
    racer.ai.activeBranchIdx = -1;
    racer.ai.branchHintIdx = -1;
    racer.ai.approachingBranchIdx = -1;
  }
}

function maybeRollVisit(racer, track, simState) {
  const ctx = simState.ticketCtx;
  if (!visitsOpen(ctx) || racer.worldVisit) {
    if (!racer.worldVisit) racer.ticketForkLock = false;
    return;
  }
  const fork = forkPoint(track);
  if (!fork) return;
  const near = dist(racer.x, racer.y, fork.x, fork.y) < FORK_REACH;
  if (!near) {
    racer.ticketForkLock = false;
    return;
  }
  if (racer.ticketForkLock) return;
  racer.ticketForkLock = true;
  const chance = ticketBuyChance(ctx.notoriety, ctx.price);
  if (racerRand(racer) >= chance) return;
  const visitors = countLiveTicketVisitors(simState.racers);
  if (visitors >= TICKET_MAX_CARS) {
    simState.ticketRaiseLive = true;
    if (simState.ticketCtx) simState.ticketCtx.raiseFlag = true;
    return;
  }
  startVisit(racer);
  simState.ticketLivePending = (simState.ticketLivePending || 0) + 1;
}

function onStartFinish(racer, track) {
  const surf = track.getSurfaceAt(racer.x, racer.y);
  return surf === SURFACE_TYPES.START_FINISH || surf === 'START_FINISH';
}

/** Advance visit phases. Call once per world tick before AI. */
export function updateTicketVisits(simState) {
  if (!simState || !simState.worldRules || !simState.track) return;
  const track = simState.track;
  const ctx = simState.ticketCtx;
  const open = visitsOpen(ctx);
  const loop = track.branches?.[TICKET_LOOP_BRANCH];
  const access = track.branches?.[TICKET_ACCESS_BRANCH];
  for (const racer of simState.racers || []) {
    if (!racer?.worldTraffic || racer.exploded) {
      if (racer) racer.worldVisit = null;
      continue;
    }
    maybeRollVisit(racer, track, simState);
    const visit = racer.worldVisit;
    if (!visit) continue;
    const inTown = racer.x >= 0 && racer.y >= 0 && racer.x < 1024 && racer.y < 1024;
    racer.worldDrive = false;
    racer.worldNoDamage = false;
    if (visit.phase === 'approach') {
      const fork = forkPoint(track);
      if (fork && dist(racer.x, racer.y, fork.x, fork.y) < ACCESS_END_REACH) {
        visit.phase = 'inbound';
        visit.hint = access.pts.length - 1;
      }
    } else if (visit.phase === 'inbound') {
      const start = accessStart(track);
      if (start && dist(racer.x, racer.y, start.x, start.y) < LOOP_JOIN_REACH) {
        visit.phase = 'toLoop';
        visit.hint = -1;
      }
    } else if (visit.phase === 'toLoop') {
      const start = loopStart(track);
      if (start && dist(racer.x, racer.y, start.x, start.y) < LOOP_JOIN_REACH) {
        visit.phase = 'loop';
        visit.hint = 0;
        visit.onLine = onStartFinish(racer, track);
        visit.leftLine = !visit.onLine;
      }
    } else if (visit.phase === 'loop' && loop) {
      const onLine = onStartFinish(racer, track);
      if (!onLine) visit.leftLine = true;
      if (onLine && visit.leftLine) {
        visit.laps += 1;
        visit.leftLine = false;
        const closing = !open;
        if (closing || racerRand(racer) < TICKET_LEAVE_CHANCE) {
          visit.phase = 'toExit';
          visit.hint = -1;
        }
      }
    } else if (visit.phase === 'toExit') {
      const start = accessStart(track);
      if (start && dist(racer.x, racer.y, start.x, start.y) < LOOP_JOIN_REACH) {
        visit.phase = 'outbound';
        visit.hint = 0;
      }
    } else if (visit.phase === 'outbound') {
      const fork = forkPoint(track);
      if (fork && dist(racer.x, racer.y, fork.x, fork.y) < ACCESS_END_REACH && !inTown) {
        endVisit(racer);
      }
    }
  }
}

function visitTarget(racer, track) {
  const visit = racer.worldVisit;
  const access = track.branches[TICKET_ACCESS_BRANCH];
  const loop = track.branches[TICKET_LOOP_BRANCH];
  const look = 28 + Math.max(0, racer.speed || 0) * 0.18;
  if (visit.phase === 'approach') return forkPoint(track);
  if (visit.phase === 'inbound' && access) {
    const hit = closestOnPts(access.pts, racer.x, racer.y, visit.hint);
    visit.hint = hit.index;
    return lookAheadPoint(access.pts, hit.index, -1, look, false);
  }
  if (visit.phase === 'toLoop') return loopStart(track);
  if (visit.phase === 'loop' && loop) {
    const hit = closestOnPts(loop.pts, racer.x, racer.y, visit.hint);
    visit.hint = hit.index;
    return lookAheadPoint(loop.pts, hit.index, 1, look, true);
  }
  if (visit.phase === 'toExit') return accessStart(track);
  if (visit.phase === 'outbound' && access) {
    const hit = closestOnPts(access.pts, racer.x, racer.y, visit.hint);
    visit.hint = hit.index;
    return lookAheadPoint(access.pts, hit.index, 1, look, false);
  }
  return forkPoint(track);
}

/** Race-style controls along the visit route. World traffic still does not ram. */
export function ticketVisitInput(racer, track) {
  const target = visitTarget(racer, track);
  if (!target) return { throttle: 0.6, steer: 0, brake: 0, handbrake: false, boost: false, drift: false };
  const dx = target.x - racer.x;
  const dy = target.y - racer.y;
  const want = Math.atan2(dy, dx);
  const err = wrapAngle(want - (racer.heading || 0));
  const steer = Math.max(-1, Math.min(1, err * 1.8));
  const hard = Math.abs(err) > 0.55;
  const speed = racer.speed || 0;
  let throttle = 1;
  let brake = 0;
  if (hard && speed > 28) {
    throttle = 0;
    brake = 0.7;
  } else if (Math.abs(err) > 0.28 && speed > 42) {
    throttle = 0.35;
    brake = 0.25;
  }
  const boost = !hard && speed > 36 && (racer.integrity || 0) > 55 && racer.worldVisit?.phase === 'loop';
  return { throttle, steer, brake, handbrake: false, boost, drift: false };
}

export function takeTicketLivePending(simState) {
  const n = Math.max(0, Math.floor(Number(simState?.ticketLivePending) || 0));
  if (simState) simState.ticketLivePending = 0;
  return n;
}
