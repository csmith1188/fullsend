// Isomorphic career calendar helpers (Browser + Node).
// No window/document/localStorage — used by server and client.

import { NOTORIETY_CAP_LOG, sanitizeRaceLogEntry, sanitizeRecordLogEntry, sanitizeTournamentLog, sanitizeGazette } from './notoriety.js';
import { makeDefaultTicketCareer, sanitizeTicketCareer } from './track-tickets.js';

/** Career opens June 1 (yearOffset 0) treated as Sunday. */
export const CAREER_START = Object.freeze({ month: 6, day: 1, yearOffset: 0 });
/** Soft-lock triggers when advancing past this date without storyWon. */
export const CAREER_DEADLINE = Object.freeze({ month: 7, day: 31, yearOffset: 1 });

export const DAY_START_HOUR = 6;
export const LATE_NIGHT_MORNING_HOUR = 8; // Next morning when a day is ended at/after midnight
export const EVENING_HOUR = 18; // Jobs and contests close after 6:00 PM
export const BUSINESS_OPEN_HOUR = 6; // Cedar Valley shops open at 6:00 AM
export const BUSINESS_CLOSE_HOUR = 20; // Cedar Valley shops close at 8:00 PM
export const TOURNAMENT_ENTRY_HOUR = 12; // Saturday tournaments must be started at or before noon
export const CONTEST_START_HOUR = 19; // Contests take place at 7:00 PM
export const TOURNAMENT_FIRST_RACE_HOUR = 13; // Round 1 starts at 1:00 PM
export const RACE_END_HOUR = 21; // Finishing/quitting a contest or tournament jumps to 9:00 PM
export const TOW_ARRIVAL_HOUR = 21; // A tow from outside the town fence reaches the garage at 9:00 PM
export const DAY_END_HOUR = 24; // Midnight rolls the calendar; clock continues at 12:00 AM
export const NOON_HOUR = 12;
/** Refreshing or losing the connection while out of the garage costs this many career hours. */
export const RECONNECT_PENALTY_HOURS = 2;
/** Only a page that comes back within this many real seconds of last being seen pays the penalty. */
export const RECONNECT_PENALTY_WINDOW_SEC = 60;
/** While away, the client re-confirms it is still out this often (real milliseconds). */
export const CAREER_AWAY_HEARTBEAT_MS = 10000;
/** Open-world pace: 1 real second advances this many career minutes. */
export const GAME_MINUTES_PER_REAL_SECOND = 2;
export const RAINFOREST_SHIP_DAYS = 2;
export const LEDGER_RECEIPT_CAP = 80;
/** A day after a dry day rolls rain with this chance (1 in 5). */
export const WEATHER_RAIN_CHANCE = 0.2;
/** A day after a rain day rolls rain with this chance, so wet spells can run several days. */
export const WEATHER_RAIN_FOLLOW_CHANCE = 0.3;
/** A rolled rain or snow day becomes a storm with this chance. */
export const WEATHER_STORM_CHANCE = 0.3;
/** A dry day becomes a fog day with this chance. Fog is dry: no rain, snow or mud. */
export const WEATHER_FOG_CHANCE = 0.12;
/** Forecast covers today plus this many days ahead. */
export const WEATHER_FORECAST_DAYS = 7;
/** Bump to discard and reroll every save's forecast on its next server load. */
export const WEATHER_FORECAST_VERSION = 4;

export const WEEKDAY_NAMES = Object.freeze([
  'SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT',
]);

export const MONTH_NAMES = Object.freeze([
  '', 'JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN',
  'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC',
]);

const DAYS_IN_MONTH = Object.freeze([0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]);

export function daysInMonth(month, yearOffset = 0) {
  const m = Math.max(1, Math.min(12, Math.round(Number(month) || 1)));
  // Ambiguous non-leap calendar (Feb never falls in the default career window).
  return DAYS_IN_MONTH[m] || 30;
}

export function makeDefaultLedger() {
  return { spent: 0, entryFees: 0, winnings: 0, sales: 0, receipts: [] };
}

/** Ledger categories shared by the server (`ledger_entries.category`) and the Ledger menu chips. */
export const LEDGER_CATEGORIES = Object.freeze([
  Object.freeze({ id: 'WINNINGS', label: 'WINNINGS', color: '#ffd23f' }),
  Object.freeze({ id: 'SALES', label: 'SALES', color: '#38d86b' }),
  Object.freeze({ id: 'PURCHASES', label: 'PURCHASES', color: '#ff9b3d' }),
  Object.freeze({ id: 'ENTRY_FEES', label: 'ENTRY FEES', color: '#ff5c8a' }),
  Object.freeze({ id: 'REPAIRS', label: 'REPAIRS', color: '#52e5ff' }),
  Object.freeze({ id: 'WAGES', label: 'JOB PAY', color: '#7fa8ff' }),
  Object.freeze({ id: 'ADJUSTMENTS', label: 'ADJUST', color: '#b8b8c8' }),
]);
export const LEDGER_CATEGORY_IDS = Object.freeze(LEDGER_CATEGORIES.map((c) => c.id));
export const LEDGER_PENDING_CAP = 200;

/**
 * Map a recordLedger kind + legacy amount to a ledger category and a signed amount
 * (+ money in, - money out). Returns null for kinds that do not move money ('note').
 */
export function ledgerCategoryForKind(kind, amount, label = '') {
  const dollars = Math.round(Number(amount) || 0);
  const mag = Math.abs(dollars);
  switch (kind) {
    case 'spent':
      if (/^REPAIR\b/i.test(String(label || ''))) return { category: 'REPAIRS', signedAmount: -mag };
      return { category: 'PURCHASES', signedAmount: -mag };
    case 'repair': return { category: 'REPAIRS', signedAmount: -mag };
    // Legacy convention: positive = fee paid, negative = refund.
    case 'entry': return { category: 'ENTRY_FEES', signedAmount: -dollars };
    case 'winnings': return { category: 'WINNINGS', signedAmount: mag };
    case 'sales': return { category: 'SALES', signedAmount: mag };
    case 'wages': return { category: 'WAGES', signedAmount: mag };
    // Adjustments carry their own sign.
    case 'adjust': return { category: 'ADJUSTMENTS', signedAmount: dollars };
    default: return null;
  }
}

function sanitizePendingLedgerRow(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const category = String(raw.category || '');
  if (!LEDGER_CATEGORY_IDS.includes(category)) return null;
  const amount = Math.round(Number(raw.amount) || 0);
  if (!Number.isFinite(amount) || amount === 0) return null;
  const label = String(raw.label || '').trim().slice(0, 72) || category;
  return {
    category,
    label,
    amount,
    month: Math.max(1, Math.min(12, Math.round(Number(raw.month) || 1))),
    day: Math.max(1, Math.min(31, Math.round(Number(raw.day) || 1))),
    yearOffset: Math.max(0, Math.floor(Number(raw.yearOffset) || 0)),
    hour: Math.max(0, Math.min(24, Math.round(Number(raw.hour) || 0))),
    minute: Math.max(0, Math.min(59, Math.round(Number(raw.minute) || 0))),
  };
}

const TOWN_BROKEN_CAP = 64;

/**
 * Where the player is, as last reported to the server (reportCareerLocation):
 * `place` is 'garage', 'inn', 'road' or the POI place they are parked at; `inTown` is inside the
 * town fence; `dead` means nobody can drive on, so only a tow gets them home; `townBroken` lists
 * the parts broken inside the fence this outing (the free town tow repairs them).
 */
export function sanitizeCareerLocation(raw, innHome = true) {
  const place = raw && typeof raw.place === 'string' && /^[a-z0-9_-]{1,40}$/i.test(raw.place)
    ? raw.place
    : (innHome ? 'inn' : 'garage');
  return {
    place,
    inTown: Boolean(raw && raw.inTown),
    dead: Boolean(raw && raw.dead),
    townBroken: raw && Array.isArray(raw.townBroken)
      ? [...new Set(raw.townBroken.filter((u) => typeof u === 'string' && u.length > 0 && u.length <= 64))].slice(0, TOWN_BROKEN_CAP)
      : [],
  };
}

export function makeDefaultCareer() {
  return {
    month: CAREER_START.month,
    day: CAREER_START.day,
    yearOffset: CAREER_START.yearOffset,
    hour: DAY_START_HOUR,
    minute: 0,
    sponsorSeen: false,
    storyWon: false,
    softLocked: false,
    pendingShipments: [],
    ttBreakSnapshot: null,
    ledger: makeDefaultLedger(),
    fishTrophies: [],
    dayLog: [],
    morningReport: null,
    awayFromGarage: false,
    // False until the first day ends. A new career starts at Cedar Valley Garage; later mornings start at the Inn.
    innHome: false,
    location: sanitizeCareerLocation(null, false),
    lastTow: null,
    stats: makeDefaultCareerStats(),
    contestWins: [],
    tournamentWins: [],
    notoriety: 0,
    contestLog: [],
    recordLog: [],
    tournamentLog: null,
    gazette: null,
    ...makeDefaultTicketCareer(),
    weatherForecast: [],
    weatherForecastVersion: WEATHER_FORECAST_VERSION,
    weatherHistory: {},
    deliveryHistory: [],
  };
}

// ---------------------------------------------------------------------------
// Daily weather forecast (rolled server-side; client only reads it)
// ---------------------------------------------------------------------------
function sanitizeForecastEntry(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const month = Math.max(1, Math.min(12, Math.round(Number(raw.month) || 1)));
  const yearOffset = Math.max(0, Math.floor(Number(raw.yearOffset) || 0));
  const day = Math.max(1, Math.min(daysInMonth(month, yearOffset), Math.round(Number(raw.day) || 1)));
  const hell = Boolean(raw.hell);
  if (hell) return { month, day, yearOffset, rain: false, storm: false, snow: false, hell: true };
  if (raw.fog) return { month, day, yearOffset, rain: false, storm: false, snow: false, fog: true };
  const storm = Boolean(raw.storm);
  const snow = Boolean(raw.snow);
  return { month, day, yearOffset, rain: Boolean(raw.rain) || storm || snow, storm, snow };
}

/** Storms can roll in every month. April–November stay rain; December–March turn wet days into snow. */
export function stormSeasonActive(dateLike) {
  const month = Math.round(Number(dateLike && dateLike.month) || 0);
  return month >= 1 && month <= 12;
}

/** December through March, a wet day is snow instead of rain. */
export function snowSeasonActive(dateLike) {
  const month = Math.round(Number(dateLike && dateLike.month) || 0);
  return month === 12 || (month >= 1 && month <= 3);
}

// ---------------------------------------------------------------------------
// Calendar history: what past days looked like. Keyed by dayIndex() to keep saves small.
// ---------------------------------------------------------------------------
/** Most days kept in weatherHistory / deliveryHistory (a career is 426 days). */
export const CALENDAR_HISTORY_CAP = 500;
const WEATHER_IDS = Object.freeze(['clear', 'rain', 'storm', 'snow', 'snowstorm', 'fog', 'hell']);

/** { [dayIndex]: weather id }, newest CALENDAR_HISTORY_CAP days. */
function sanitizeWeatherHistory(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const rows = Object.entries(raw)
    .map(([idx, id]) => [Number(idx), id])
    .filter(([idx, id]) => Number.isInteger(idx) && idx >= 0 && WEATHER_IDS.includes(id))
    .sort((a, b) => a[0] - b[0])
    .slice(-CALENDAR_HISTORY_CAP);
  return Object.fromEntries(rows);
}

/** Sorted unique day indexes, newest CALENDAR_HISTORY_CAP. */
function sanitizeDeliveryHistory(raw) {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.filter((idx) => Number.isInteger(idx) && idx >= 0))]
    .sort((a, b) => a - b)
    .slice(-CALENDAR_HISTORY_CAP);
}

/** Remember a delivered shipment's due day, so its calendar icon stays after delivery. */
export function recordDelivery(career, shipment) {
  const idx = dayIndex({
    month: shipment.arriveMonth, day: shipment.arriveDay, yearOffset: shipment.arriveYearOffset,
  });
  career.deliveryHistory = sanitizeDeliveryHistory([...(career.deliveryHistory || []), idx]);
}

/** Weather id the calendar shows for a date: history for past days, else the forecast; null if unknown. */
export function calendarWeatherId(career, dateLike) {
  if (compareDates(dateLike, career) < 0) return career.weatherHistory?.[dayIndex(dateLike)] || null;
  return getForecastForDate(career, dateLike) ? forecastWeatherId(career, dateLike) : null;
}

/** True when a Rainforest.com delivery is due on the date, or was delivered for it. */
export function calendarHasDelivery(career, dateLike) {
  const pending = (career.pendingShipments || []).some((s) => compareDates(dateLike, {
    month: s.arriveMonth, day: s.arriveDay, yearOffset: s.arriveYearOffset,
  }) === 0);
  return pending || (compareDates(dateLike, career) <= 0
    && (career.deliveryHistory || []).includes(dayIndex(dateLike)));
}

function rollForecastDay(date, prevWet, rng) {
  const chance = prevWet ? WEATHER_RAIN_FOLLOW_CHANCE : WEATHER_RAIN_CHANCE;
  const wet = rng() < chance;
  const storm = wet && stormSeasonActive(date) && rng() < WEATHER_STORM_CHANCE;
  const snow = wet && snowSeasonActive(date);
  const fog = !wet && rng() < WEATHER_FOG_CHANCE;
  return {
    month: date.month,
    day: date.day,
    yearOffset: date.yearOffset,
    rain: wet || storm,
    storm,
    snow,
    ...(fog ? { fog } : {}),
  };
}

/**
 * Keep career.weatherForecast covering today .. today + WEATHER_FORECAST_DAYS: moves past
 * days to career.weatherHistory (for the calendar) and rolls rain for any missing day: WEATHER_RAIN_FOLLOW_CHANCE after a rain day,
 * else WEATHER_RAIN_CHANCE. Already-rolled days never change. A save from an older
 * WEATHER_FORECAST_VERSION has its whole forecast rerolled. Call only on the server, so
 * the client cannot pick its weather. Returns true if the forecast changed.
 */
export function ensureWeatherForecast(career, rng = Math.random) {
  if (!career || typeof career !== 'object') return false;
  const todayIdx = dayIndex(career);
  const byIdx = new Map();
  let changed = !Array.isArray(career.weatherForecast);
  const past = {};
  for (const raw of Array.isArray(career.weatherForecast) ? career.weatherForecast : []) {
    const entry = sanitizeForecastEntry(raw);
    const idx = entry ? dayIndex(entry) : -1;
    if (idx >= 0 && idx < todayIdx) past[idx] = forecastWeatherId({ weatherForecast: [entry] }, entry);
  }
  if (Object.keys(past).length) {
    career.weatherHistory = sanitizeWeatherHistory({ ...career.weatherHistory, ...past });
  }
  if (career.weatherForecastVersion !== WEATHER_FORECAST_VERSION) {
    career.weatherForecast = [];
    career.weatherForecastVersion = WEATHER_FORECAST_VERSION;
    changed = true;
  }
  for (const raw of Array.isArray(career.weatherForecast) ? career.weatherForecast : []) {
    const entry = sanitizeForecastEntry(raw);
    const idx = entry ? dayIndex(entry) : -1;
    if (!entry || idx < todayIdx || idx > todayIdx + WEATHER_FORECAST_DAYS || byIdx.has(idx)) {
      changed = true;
      continue;
    }
    byIdx.set(idx, entry);
  }
  const out = [];
  for (let i = 0; i <= WEATHER_FORECAST_DAYS; i++) {
    let entry = byIdx.get(todayIdx + i);
    if (!entry) {
      const date = addDays(career, i);
      // Rolled in date order, so out[i - 1] is always the day before (today has no prior roll).
      const prevWet = i > 0 && Boolean(out[i - 1].rain || out[i - 1].storm);
      entry = rollForecastDay(date, prevWet, rng);
      changed = true;
    }
    out.push(entry);
  }
  career.weatherForecast = out;
  return changed;
}

/** Forecast entry for a date, or null when that day has not been rolled yet. */
export function getForecastForDate(career, dateLike) {
  const list = Array.isArray(career?.weatherForecast) ? career.weatherForecast : [];
  return list.find((e) => e && compareDates(e, dateLike) === 0) || null;
}

/** True when the given date is forecast to rain or storm. Snow days are wet, but they are not rain. */
export function isRainyDay(career, dateLike = career) {
  const entry = getForecastForDate(career, dateLike);
  return Boolean(entry && (entry.rain || entry.storm) && !entry.snow);
}

/** True when the given date is forecast as a rain storm. Snow storms are separate. */
export function isStormDay(career, dateLike = career) {
  const entry = getForecastForDate(career, dateLike);
  return Boolean(entry && entry.storm && !entry.snow);
}

/** True when the given date is forecast as snow or a snow storm. */
export function isSnowDay(career, dateLike = career) {
  const entry = getForecastForDate(career, dateLike);
  return Boolean(entry && entry.snow);
}

/** True when the given date is forecast as a snow storm. */
export function isSnowStormDay(career, dateLike = career) {
  const entry = getForecastForDate(career, dateLike);
  return Boolean(entry && entry.snow && entry.storm);
}

/** True when the given date is forecast as Hell. Hell is a teacher-set environment, never a career roll. */
export function isHellDay(career, dateLike = career) {
  const entry = getForecastForDate(career, dateLike);
  return Boolean(entry && entry.hell);
}

/** True when the given date is forecast as a fog day: heavy fog from morning to night, dry ground. */
export function isFogDay(career, dateLike = career) {
  const entry = getForecastForDate(career, dateLike);
  return Boolean(entry && entry.fog);
}

/** Career race weather id: hell, fog, snowstorm, snow, storm, rain, or clear. */
export function forecastWeatherId(career, dateLike = career) {
  if (isHellDay(career, dateLike)) return 'hell';
  if (isFogDay(career, dateLike)) return 'fog';
  if (isSnowStormDay(career, dateLike)) return 'snowstorm';
  if (isSnowDay(career, dateLike)) return 'snow';
  if (isStormDay(career, dateLike)) return 'storm';
  if (isRainyDay(career, dateLike)) return 'rain';
  return 'clear';
}

// ---------------------------------------------------------------------------
// Trophy Room stats (server-recorded at race start/settle)
// ---------------------------------------------------------------------------
export const CAREER_STAT_KEYS = Object.freeze([
  'contestsEntered', 'contestsWon', 'tournamentsEntered', 'tournamentsWon',
]);
export const CONTEST_WIN_CAP = 500;
export const TOURNAMENT_WIN_CAP = 200;

export function makeDefaultCareerStats() {
  const out = {};
  for (const k of CAREER_STAT_KEYS) out[k] = 0;
  return out;
}

function sanitizeCareerStats(raw) {
  const out = makeDefaultCareerStats();
  if (!raw || typeof raw !== 'object') return out;
  for (const k of CAREER_STAT_KEYS) {
    const n = Math.floor(Number(raw[k]));
    out[k] = Number.isFinite(n) && n > 0 ? Math.min(999999, n) : 0;
  }
  return out;
}

function sanitizeContestWin(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const str = (v) => String(v || '').trim().slice(0, 48);
  const cupId = str(raw.cupId);
  if (!cupId) return null;
  const month = Math.max(1, Math.min(12, Math.round(Number(raw.month) || 1)));
  const yearOffset = Math.max(0, Math.floor(Number(raw.yearOffset) || 0));
  const day = Math.max(1, Math.min(daysInMonth(month, yearOffset), Math.round(Number(raw.day) || 1)));
  const payout = Math.max(0, Math.round(Number(raw.payout) || 0));
  return {
    cupId,
    mapId: str(raw.mapId),
    classId: str(raw.classId) || 'STANDARD',
    payout: Number.isFinite(payout) ? payout : 0,
    month,
    day,
    yearOffset,
  };
}

/** Add `delta` to a Trophy Room counter (floored at 0). Returns true if it changed. */
export function bumpCareerStat(career, key, delta = 1) {
  if (!career || typeof career !== 'object' || !CAREER_STAT_KEYS.includes(key)) return false;
  career.stats = sanitizeCareerStats(career.stats);
  const before = career.stats[key];
  career.stats[key] = Math.max(0, before + Math.round(Number(delta) || 0));
  return career.stats[key] !== before;
}

/** Append a contest win stamped with the current career date (oldest first, capped). */
export function recordContestWin(career, { cupId, mapId = '', classId = 'STANDARD', payout = 0 } = {}) {
  if (!career || typeof career !== 'object') return false;
  const row = sanitizeContestWin({
    cupId, mapId, classId, payout, month: career.month, day: career.day, yearOffset: career.yearOffset,
  });
  if (!row) return false;
  if (!Array.isArray(career.contestWins)) career.contestWins = [];
  career.contestWins.push(row);
  if (career.contestWins.length > CONTEST_WIN_CAP) {
    career.contestWins.splice(0, career.contestWins.length - CONTEST_WIN_CAP);
  }
  return true;
}

/** Append a tournament win stamped with the current career date (oldest first, capped). */
export function recordTournamentWin(career, { cupId, classId = 'STANDARD', payout = 0 } = {}) {
  if (!career || typeof career !== 'object') return false;
  const row = sanitizeContestWin({
    cupId, classId, payout, month: career.month, day: career.day, yearOffset: career.yearOffset,
  });
  if (!row) return false;
  if (!Array.isArray(career.tournamentWins)) career.tournamentWins = [];
  career.tournamentWins.push(row);
  if (career.tournamentWins.length > TOURNAMENT_WIN_CAP) {
    career.tournamentWins.splice(0, career.tournamentWins.length - TOURNAMENT_WIN_CAP);
  }
  return true;
}

export const DAY_LOG_CAP = 12;
export const MORNING_EVENT_CAP = 16;

function sanitizeDayEvent(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const title = String(raw.title || '').trim().slice(0, 32);
  const text = String(raw.text || '').trim().slice(0, 240);
  if (!title && !text) return null;
  const ev = {
    kind: String(raw.kind || 'note').slice(0, 24),
    title: title || 'NOTICE',
    text,
  };
  if (typeof raw.key === 'string' && raw.key.trim()) ev.key = raw.key.trim().slice(0, 64);
  return ev;
}

function sanitizeMorningReport(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const events = Array.isArray(raw.events)
    ? raw.events.map(sanitizeDayEvent).filter(Boolean).slice(0, MORNING_EVENT_CAP)
    : [];
  if (!events.length) return null;
  const month = Math.max(1, Math.min(12, Math.round(Number(raw.month) || 1)));
  const yearOffset = Math.max(0, Math.floor(Number(raw.yearOffset) || 0));
  const day = Math.max(1, Math.min(daysInMonth(month, yearOffset), Math.round(Number(raw.day) || 1)));
  return { month, day, yearOffset, events };
}

/** Record something that happened today; reported in tomorrow's Morning Report. */
export function logCareerEvent(career, { kind = 'note', title = '', text = '', key = null } = {}) {
  if (!career || typeof career !== 'object') return false;
  const ev = sanitizeDayEvent({ kind, title, text, key });
  if (!ev) return false;
  if (!Array.isArray(career.dayLog)) career.dayLog = [];
  if (ev.key && career.dayLog.some((e) => e && e.key === ev.key)) return false;
  career.dayLog.push(ev);
  if (career.dayLog.length > DAY_LOG_CAP) career.dayLog.splice(0, career.dayLog.length - DAY_LOG_CAP);
  return true;
}

function ordinal(n) {
  const v = Math.round(Number(n) || 0);
  const s = ['TH', 'ST', 'ND', 'RD'];
  const m = v % 100;
  return `${v}${s[(m - 20) % 10] || s[m] || s[0]}`;
}
export { ordinal as formatOrdinal };

/**
 * Ordered Morning Report events for the (already advanced) career date.
 * `yesterday` = previous day's dayLog; `notices` = advanceCareerDayOnState notices.
 */
export function buildMorningEvents(career, { yesterday = [], sleptIn = false, notices = [] } = {}) {
  const events = [];
  for (const ev of Array.isArray(yesterday) ? yesterday : []) {
    const clean = sanitizeDayEvent(ev);
    if (clean) events.push(clean);
  }
  if (sleptIn) {
    events.push({
      kind: 'sleptIn',
      title: 'STAYED UP LATE',
      text: `You were out past midnight and slept in. Today starts at ${formatHour(LATE_NIGHT_MORNING_HOUR)}.`,
    });
  }
  for (const n of Array.isArray(notices) ? notices : []) {
    if (!n) continue;
    if (n.type === 'faceSpaceSales' && Number(n.totalEarned) > 0) {
      const count = (n.sold?.length || 0) + (n.soldBuilds?.length || 0);
      events.push({
        kind: 'faceSpace',
        title: 'FACESPACE SALES',
        text: `${count} listing${count === 1 ? '' : 's'} sold overnight for $${Number(n.totalEarned).toLocaleString()}.`,
      });
    } else if (n.type === 'shipment' && n.delivered?.length) {
      events.push({
        kind: 'delivered',
        title: 'DELIVERY ARRIVED',
        text: `${n.delivered.length} Rainforest item${n.delivered.length === 1 ? '' : 's'} arrived at the garage.`,
      });
    } else if (n.type === 'softLock') {
      events.push({
        kind: 'softLock',
        title: 'SPONSOR PULLED OUT',
        text: 'The year is up without a championship. Your sponsor sold the garage and track. Reset your career in Settings.',
      });
    } else if (n.type === 'ticketSales' && Number(n.paid) > 0) {
      const cars = Math.max(0, Math.round(Number(n.sold) || 0));
      events.push({
        kind: 'ticketSales',
        title: 'TRACK TICKETS',
        text: `${cars} car${cars === 1 ? '' : 's'} bought tickets to the track out back, totaling $${Number(n.paid).toLocaleString()}.`,
      });
    } else if (n.type === 'ticketPriceUp') {
      events.push({
        kind: 'ticketPriceUp',
        title: 'TICKET PRICE UP',
        text: `Practice-loop tickets rose $5 to $${Number(n.priceTo) || 0}.`,
      });
    } else if (n.type === 'ticketPriceDown') {
      events.push({
        kind: 'ticketPriceDown',
        title: 'TICKET PRICE DOWN',
        text: `Practice-loop tickets dropped $5 to $${Number(n.priceTo) || 0}.`,
      });
    }
  }
  const arrivingToday = (Array.isArray(career?.pendingShipments) ? career.pendingShipments : [])
    .filter((s) => s && compareDates(career, {
      month: s.arriveMonth, day: s.arriveDay, yearOffset: s.arriveYearOffset,
    }) === 0);
  if (arrivingToday.length) {
    events.push({
      kind: 'shipmentToday',
      title: 'RAINFOREST DELIVERY',
      text: `${arrivingToday.length} Rainforest item${arrivingToday.length === 1 ? ' is' : 's are'} scheduled to arrive at ${formatHour(NOON_HOUR)} today.`,
    });
  }
  if (isSnowStormDay(career)) {
    events.push({
      kind: 'snowStormToday',
      title: 'SNOW STORM TODAY',
      text: 'A snow storm is rolling through all day. Contests, tournaments and time trials will run in the blizzard, with heavy snow.',
    });
  } else if (isSnowDay(career)) {
    events.push({
      kind: 'snowToday',
      title: 'SNOW TODAY',
      text: 'Snow is falling all day. Contests, tournaments and time trials will run in the snow.',
    });
  } else if (isStormDay(career)) {
    events.push({
      kind: 'stormToday',
      title: 'STORM TODAY',
      text: 'A storm is rolling through all day. Contests, tournaments and time trials will run wet, with heavy rain and lightning.',
    });
  } else if (isRainyDay(career)) {
    events.push({
      kind: 'rainToday',
      title: 'RAIN TODAY',
      text: 'Rain is falling all day. Contests, tournaments and time trials will run wet.',
    });
  } else if (isFogDay(career)) {
    events.push({
      kind: 'fogToday',
      title: 'FOG TODAY',
      text: 'Heavy fog is hanging over the valley all day. Roads are dry, but contests, tournaments and time trials will run with a very short view.',
    });
  }
  if (!career?.softLocked && isSaturday(career)) {
    events.push({
      kind: 'tournamentDay',
      title: 'TOURNAMENT DAY',
      text: `Today is a tournament day. Visit a circuit by ${formatHour(TOURNAMENT_ENTRY_HOUR)} to participate.`,
    });
  }
  return events.slice(0, MORNING_EVENT_CAP);
}

function sanitizeLedger(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const num = (v) => {
    const n = Math.round(Number(v) || 0);
    return Number.isFinite(n) ? Math.max(0, n) : 0;
  };
  const receipts = [];
  if (Array.isArray(src.receipts)) {
    for (const row of src.receipts.slice(-LEDGER_RECEIPT_CAP)) {
      if (!row || typeof row !== 'object') continue;
      const label = String(row.label || '').trim().slice(0, 72);
      if (!label) continue;
      const amount = Math.round(Number(row.amount) || 0);
      receipts.push({
        kind: String(row.kind || 'note').slice(0, 16),
        label,
        amount: Number.isFinite(amount) ? amount : 0,
        month: Math.max(1, Math.min(12, Math.round(Number(row.month) || 1))),
        day: Math.max(1, Math.min(31, Math.round(Number(row.day) || 1))),
        hour: Math.max(0, Math.min(23, Math.round(Number(row.hour) || 0))),
        minute: Math.max(0, Math.min(59, Math.round(Number(row.minute) || 0))),
      });
    }
  }
  return {
    spent: num(src.spent),
    entryFees: num(src.entryFees),
    winnings: num(src.winnings),
    sales: num(src.sales),
    receipts,
  };
}

const CRATE_KEY_RE = /^[a-z0-9_]{1,32}:\d{1,2}$/;

function sanitizeCrateCounts(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [key, val] of Object.entries(raw)) {
    if (!CRATE_KEY_RE.test(key)) continue;
    const n = Math.max(0, Math.min(9999, Math.round(Number(val) || 0)));
    if (n > 0) out[key] = n;
  }
  return out;
}

/**
 * Open Dock crate session (see server settleCrated). counts = what the player has now,
 * baseline = what Formbar held when the Dock opened, unpacked = builds made from crates
 * this session. null when nothing is waiting to sync.
 */
function sanitizeCrateSync(raw) {
  if (!raw || typeof raw !== 'object') return null;
  return {
    counts: sanitizeCrateCounts(raw.counts),
    baseline: sanitizeCrateCounts(raw.baseline),
    unpacked: Array.isArray(raw.unpacked)
      ? raw.unpacked.map((id) => String(id || '').slice(0, 64)).filter(Boolean).slice(-200)
      : [],
  };
}

export function sanitizeCareer(raw) {
  const d = makeDefaultCareer();
  if (!raw || typeof raw !== 'object') return d;

  const month = Math.max(1, Math.min(12, Math.round(Number(raw.month) || d.month)));
  const yearOffset = Math.max(0, Math.floor(Number(raw.yearOffset) || 0));
  const maxDay = daysInMonth(month, yearOffset);
  const day = Math.max(1, Math.min(maxDay, Math.round(Number(raw.day) || d.day)));
  let hour = Math.round(Number(raw.hour));
  if (!Number.isFinite(hour)) hour = d.hour;
  hour = Math.max(0, Math.min(DAY_END_HOUR, hour));
  let minute = Math.round(Number(raw.minute));
  if (!Number.isFinite(minute)) minute = 0;
  minute = Math.max(0, Math.min(59, minute));
  if (hour >= DAY_END_HOUR) {
    hour = DAY_END_HOUR;
    minute = 0;
  }

  const pendingShipments = Array.isArray(raw.pendingShipments)
    ? raw.pendingShipments.map(sanitizeShipment).filter(Boolean)
    : [];

  const out = {
    month,
    day,
    yearOffset,
    hour,
    minute,
    sponsorSeen: Boolean(raw.sponsorSeen),
    storyWon: Boolean(raw.storyWon),
    softLocked: Boolean(raw.softLocked),
    pendingShipments,
    ttBreakSnapshot: raw.ttBreakSnapshot && typeof raw.ttBreakSnapshot === 'object'
      ? raw.ttBreakSnapshot
      : null,
    ledger: sanitizeLedger(raw.ledger),
    fishTrophies: Array.isArray(raw.fishTrophies)
      ? raw.fishTrophies.map((name) => String(name || '').trim().slice(0, 32)).filter(Boolean).slice(0, 20)
      : [],
    dayLog: Array.isArray(raw.dayLog)
      ? raw.dayLog.map(sanitizeDayEvent).filter(Boolean).slice(-DAY_LOG_CAP)
      : [],
    morningReport: sanitizeMorningReport(raw.morningReport),
    // Set while the player is out in Cedar Valley; a new page session that finds it set within
    // RECONNECT_PENALTY_WINDOW_SEC pays RECONNECT_PENALTY_HOURS (applyReconnectPenaltyOnState).
    awayFromGarage: Boolean(raw.awayFromGarage),
    // Older saves have no flag: they already finished a first day, so they wake at the Inn.
    innHome: raw.innHome == null ? true : Boolean(raw.innHome),
    location: sanitizeCareerLocation(raw.location, raw.innHome == null ? true : Boolean(raw.innHome)),
    // The last tow request applied, so a retry after a lost reply is not charged twice.
    lastTow: raw.lastTow && typeof raw.lastTow.id === 'string' && raw.lastTow.id
      ? { id: raw.lastTow.id.slice(0, 64), advancedDay: Boolean(raw.lastTow.advancedDay) }
      : null,
    crateSync: sanitizeCrateSync(raw.crateSync),
    stats: sanitizeCareerStats(raw.stats),
    contestWins: Array.isArray(raw.contestWins)
      ? raw.contestWins.slice(-CONTEST_WIN_CAP).map(sanitizeContestWin).filter(Boolean)
      : [],
    tournamentWins: Array.isArray(raw.tournamentWins)
      ? raw.tournamentWins.slice(-TOURNAMENT_WIN_CAP).map(sanitizeContestWin).filter(Boolean)
      : [],
    notoriety: Math.round(Number(raw.notoriety) || 0),
    contestLog: Array.isArray(raw.contestLog)
      ? raw.contestLog.map(sanitizeRaceLogEntry).filter(Boolean).slice(-NOTORIETY_CAP_LOG)
      : [],
    recordLog: Array.isArray(raw.recordLog)
      ? raw.recordLog.map(sanitizeRecordLogEntry).filter(Boolean).slice(-NOTORIETY_CAP_LOG)
      : [],
    tournamentLog: sanitizeTournamentLog(raw.tournamentLog),
    gazette: sanitizeGazette(raw.gazette),
    ...sanitizeTicketCareer(raw),
    weatherForecast: Array.isArray(raw.weatherForecast)
      ? raw.weatherForecast.slice(0, WEATHER_FORECAST_DAYS + 8).map(sanitizeForecastEntry).filter(Boolean)
      : [],
    // Legacy saves have no version (0), so the server rerolls their forecast on load.
    weatherForecastVersion: Math.max(0, Math.floor(Number(raw.weatherForecastVersion) || 0)),
    weatherHistory: sanitizeWeatherHistory(raw.weatherHistory),
    deliveryHistory: sanitizeDeliveryHistory(raw.deliveryHistory),
  };
  // Carry unsaved ledger rows through re-sanitizing (ensureCareer). The server strips
  // this field before writing career_json, so it is never persisted.
  if (Array.isArray(raw.pendingLedger) && raw.pendingLedger.length) {
    const pending = raw.pendingLedger.map(sanitizePendingLedgerRow).filter(Boolean).slice(-LEDGER_PENDING_CAP);
    if (pending.length) out.pendingLedger = pending;
  }
  return out;
}

export function clockMinutes(career) {
  const hour = Math.max(0, Math.min(24, Math.round(Number(career?.hour) || 0)));
  const minute = Math.max(0, Math.min(59, Math.round(Number(career?.minute) || 0)));
  return hour * 60 + minute;
}

export function recordLedger(career, { kind = 'note', amount = 0, label = '' } = {}) {
  if (!career || typeof career !== 'object') return;
  if (!career.ledger || typeof career.ledger !== 'object') career.ledger = makeDefaultLedger();
  const ledger = career.ledger;
  const dollars = Math.round(Number(amount) || 0);
  const text = String(label || kind || 'NOTE').trim().slice(0, 72);
  if ((kind === 'spent' || kind === 'repair') && dollars > 0) ledger.spent = (ledger.spent || 0) + dollars;
  else if (kind === 'entry') ledger.entryFees = (ledger.entryFees || 0) + Math.abs(dollars);
  else if (kind === 'winnings' && dollars > 0) ledger.winnings = (ledger.winnings || 0) + dollars;
  else if (kind === 'sales' && dollars > 0) ledger.sales = (ledger.sales || 0) + dollars;
  if (!Array.isArray(ledger.receipts)) ledger.receipts = [];
  ledger.receipts.push({
    kind: String(kind).slice(0, 16),
    label: text,
    amount: dollars,
    month: career.month || 6,
    day: career.day || 1,
    hour: career.hour || 0,
    minute: career.minute || 0,
  });
  if (ledger.receipts.length > LEDGER_RECEIPT_CAP) {
    ledger.receipts.splice(0, ledger.receipts.length - LEDGER_RECEIPT_CAP);
  }

  // Transient queue flushed into the `ledger_entries` table on the next server save.
  const mapped = ledgerCategoryForKind(kind, dollars, text);
  if (mapped && mapped.signedAmount !== 0) {
    const row = sanitizePendingLedgerRow({
      category: mapped.category,
      label: text,
      amount: mapped.signedAmount,
      month: career.month,
      day: career.day,
      yearOffset: career.yearOffset,
      hour: career.hour,
      minute: career.minute,
    });
    if (row) {
      if (!Array.isArray(career.pendingLedger)) career.pendingLedger = [];
      career.pendingLedger.push(row);
      if (career.pendingLedger.length > LEDGER_PENDING_CAP) {
        career.pendingLedger.splice(0, career.pendingLedger.length - LEDGER_PENDING_CAP);
      }
    }
  }
}

function sanitizeShipment(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const kind = String(raw.kind || '');
  if (!['part', 'chassis'].includes(kind)) return null;
  const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim().slice(0, 64) : null;
  if (!id) return null;
  const month = Math.max(1, Math.min(12, Math.round(Number(raw.arriveMonth) || 1)));
  const yearOffset = Math.max(0, Math.floor(Number(raw.arriveYearOffset) || 0));
  const day = Math.max(1, Math.min(daysInMonth(month, yearOffset), Math.round(Number(raw.arriveDay) || 1)));
  return {
    id,
    kind,
    payload: raw.payload && typeof raw.payload === 'object' ? raw.payload : null,
    arriveMonth: month,
    arriveDay: day,
    arriveYearOffset: yearOffset,
  };
}

/** Absolute day index from career start (June 1 y0 = 0). */
export function dayIndex(dateLike) {
  const month = Math.max(1, Math.min(12, Math.round(Number(dateLike.month) || 1)));
  const yearOffset = Math.max(0, Math.floor(Number(dateLike.yearOffset) || 0));
  const day = Math.max(1, Math.min(daysInMonth(month, yearOffset), Math.round(Number(dateLike.day) || 1)));

  let total = 0;
  for (let y = 0; y < yearOffset; y++) {
    for (let m = 1; m <= 12; m++) total += daysInMonth(m, y);
  }
  for (let m = 1; m < month; m++) total += daysInMonth(m, yearOffset);
  total += day - 1;

  // Offset so June 1 y0 = 0
  let start = 0;
  for (let m = 1; m < CAREER_START.month; m++) start += daysInMonth(m, 0);
  start += CAREER_START.day - 1;
  return total - start;
}

export function addDays(dateLike, days) {
  let idx = dayIndex(dateLike) + Math.floor(Number(days) || 0);
  // Reconstruct from career-start-relative index
  let yearOffset = 0;
  let month = CAREER_START.month;
  let day = CAREER_START.day;

  // Walk forward/back from start
  const startIdx = 0;
  let remaining = idx - startIdx;

  if (remaining >= 0) {
    yearOffset = 0;
    month = CAREER_START.month;
    day = CAREER_START.day;
    // Convert absolute from June 1: start walking from June
    let left = remaining;
    // First finish yearOffset 0 from June
    while (left > 0) {
      const dim = daysInMonth(month, yearOffset);
      const daysLeftInMonth = dim - day;
      if (left <= daysLeftInMonth) {
        day += left;
        left = 0;
      } else {
        left -= daysLeftInMonth + 1;
        day = 1;
        month += 1;
        if (month > 12) {
          month = 1;
          yearOffset += 1;
        }
      }
    }
  } else {
    // Before start — clamp to start
    return { month: CAREER_START.month, day: CAREER_START.day, yearOffset: CAREER_START.yearOffset };
  }

  return { month, day, yearOffset };
}

/** Sunday=0 … Saturday=6. June 1 y0 is Sunday. */
export function weekdayIndex(dateLike) {
  const idx = dayIndex(dateLike);
  return ((idx % 7) + 7) % 7;
}

export function isSaturday(dateLike) {
  return weekdayIndex(dateLike) === 6;
}

export function isSunday(dateLike) {
  return weekdayIndex(dateLike) === 0;
}

export function isContestDay(dateLike) {
  const w = weekdayIndex(dateLike);
  return w >= 0 && w <= 5; // Sun–Fri
}

/** Contest map index into cup map list: Sun=0 … Fri=5. */
export function contestMapIndex(dateLike) {
  const w = weekdayIndex(dateLike);
  if (w < 0 || w > 5) return 0;
  return w;
}

export function isEvening(career) {
  return clockMinutes(career) > EVENING_HOUR * 60;
}

export function isAtOrBeforeEveningGate(career) {
  return clockMinutes(career) <= EVENING_HOUR * 60;
}

export function isAtOrBeforeNoon(career) {
  return clockMinutes(career) <= TOURNAMENT_ENTRY_HOUR * 60;
}

export function compareDates(a, b) {
  const ay = Number(a.yearOffset) || 0;
  const by = Number(b.yearOffset) || 0;
  if (ay !== by) return ay - by;
  const am = Number(a.month) || 1;
  const bm = Number(b.month) || 1;
  if (am !== bm) return am - bm;
  return (Number(a.day) || 1) - (Number(b.day) || 1);
}

export function isPastDeadline(dateLike) {
  return compareDates(dateLike, CAREER_DEADLINE) > 0;
}

export function isOnOrPastDeadline(dateLike) {
  return compareDates(dateLike, CAREER_DEADLINE) >= 0;
}

export function canStartContest(career) {
  if (!career || career.softLocked) return false;
  if (!isAtOrBeforeEveningGate(career)) return false;
  return isContestDay(career);
}

export function canStartTournament(career) {
  if (!career || career.softLocked) return false;
  if (!isSaturday(career)) return false;
  return isAtOrBeforeNoon(career);
}

export function canStartTimeTrialOrOnline(career) {
  return Boolean(career);
}

export function canDoJobOrInterview(career) {
  if (!career || career.softLocked) return false;
  return isAtOrBeforeEveningGate(career);
}

export function canDoGarageAction(career) {
  if (!career || career.softLocked) return false;
  return true; // Garage allowed any hour until soft-lock (quiz still advances clock)
}

export function canShop(career) {
  if (!career || career.softLocked) return false;
  return true;
}

/** Cedar Valley storefronts (Ace's, Mark's, Dusty's, Heavy Metal). Online shopping never closes. */
export function isBusinessOpen(career) {
  const m = clockMinutes(career);
  return m >= BUSINESS_OPEN_HOUR * 60 && m < BUSINESS_CLOSE_HOUR * 60;
}

export function canAdvanceDay(career) {
  if (!career || career.softLocked) return false;
  return true;
}

export function shipmentArriveDate(fromDate) {
  return addDays(fromDate, RAINFOREST_SHIP_DAYS);
}

export function isShipmentDeliverable(shipment, career) {
  if (!shipment || !career) return false;
  const arrive = {
    month: shipment.arriveMonth,
    day: shipment.arriveDay,
    yearOffset: shipment.arriveYearOffset,
  };
  const cmp = compareDates(career, arrive);
  if (cmp > 0) return true; // past delivery day
  if (cmp < 0) return false;
  return (Number(career.hour) || 0) >= NOON_HOUR;
}

export function formatCareerDate(career) {
  const mon = MONTH_NAMES[career?.month] || '???';
  const day = Number(career?.day) || 1;
  const wd = WEEKDAY_NAMES[weekdayIndex(career)] || '???';
  return `${wd} ${mon} ${day}`;
}

export function formatHour(hour, minute = 0) {
  const h = Math.round(Number(hour) || 0);
  const m = Math.max(0, Math.min(59, Math.round(Number(minute) || 0)));
  const mm = String(m).padStart(2, '0');
  if (h === 24 || h === 0) return `12:${mm}AM`;
  if (h === 12) return `12:${mm}PM`;
  if (h > 12) return `${h - 12}:${mm}PM`;
  return `${h}:${mm}AM`;
}

export function formatCareerClock(career) {
  return `${formatCareerDate(career)}  ·  ${formatHour(career?.hour, career?.minute)}`;
}

/** 12:00 AM through just before the normal 6:00 AM start, or hour 24 from a midnight wrap. */
export function isOvernightHour(hour) {
  const h = Math.round(Number(hour) || 0);
  if (!Number.isFinite(h)) return false;
  return h >= DAY_END_HOUR || (h >= 0 && h < DAY_START_HOUR);
}

/** Morning hour used when ending the current day. Overnight endings start at 8:00 AM. */
export function nextMorningHour(career) {
  return isOvernightHour(career?.hour) ? LATE_NIGHT_MORNING_HOUR : DAY_START_HOUR;
}

/**
 * True when a tow from outside the town fence is too late to reach the garage today (after
 * 9:00 PM): it ends the day and the player wakes at the Inn. At 9:00 PM or earlier the tow
 * arrives at the garage at 9:00 PM. A soft-locked career's clock is stopped, so its day never ends.
 */
export function towEndsDay(career) {
  if (!career || career.softLocked) return false;
  const minutes = (Number(career.hour) || 0) * 60 + (Number(career.minute) || 0);
  return isOvernightHour(career.hour) || minutes > TOW_ARRIVAL_HOUR * 60;
}

/** Minutes the dawn and dusk windows have slid since June 1. Reverses after Dec 1. */
export function seasonalMinuteShift(dateLike) {
  const y = Math.max(0, Math.floor(Number(dateLike?.yearOffset) || 0));
  const today = dayIndex(dateLike || CAREER_START);
  const june = dayIndex({ month: 6, day: 1, yearOffset: y });
  const dec = dayIndex({ month: 12, day: 1, yearOffset: y });
  const span = Math.max(1, dec - june);
  if (today >= june && today <= dec) return today - june;
  if (today > dec) return Math.max(0, span - (today - dec));
  const prevDec = dayIndex({ month: 12, day: 1, yearOffset: y - 1 });
  const prevJune = dayIndex({ month: 6, day: 1, yearOffset: y - 1 });
  const prevSpan = Math.max(1, prevDec - prevJune);
  return Math.max(0, prevSpan - (today - prevDec));
}

/** Game moon cycle length. June 1 Year 1 is a full moon; the next full moon is 30 days later. */
export const MOON_CYCLE_DAYS = 30;
export const MOON_PHASE_COUNT = 8;
/** Filename order of the night sky strips: full → waning → new → waxing. */
export const MOON_PHASE_NAMES = Object.freeze([
  'full',
  'waning-gibbous',
  'third-quarter',
  'waning-crescent',
  'new',
  'waxing-crescent',
  'first-quarter',
  'waxing-gibbous',
]);

function wrapMoonAge(age) {
  const cycle = MOON_CYCLE_DAYS;
  return ((age % cycle) + cycle) % cycle;
}

/**
 * Days since the last full moon. June 1 Year 1 midnight is age 0.
 * Includes the career clock when hour/minute are present so a long night can creep.
 */
export function moonAgeDays(dateLike) {
  const idx = dayIndex(dateLike || CAREER_START);
  const hasClock = dateLike && (dateLike.hour != null || dateLike.minute != null);
  const frac = hasClock ? clockMinutes(dateLike) / (24 * 60) : 0;
  return wrapMoonAge(idx + frac);
}

/** 0 = full … 4 = new … 7 = waxing gibbous. Each phase lasts 3.75 days, centered on its named day. */
export function moonPhaseIndex(dateLike) {
  const shifted = wrapMoonAge(moonAgeDays(dateLike) + MOON_CYCLE_DAYS / (MOON_PHASE_COUNT * 2));
  return Math.floor(shifted / (MOON_CYCLE_DAYS / MOON_PHASE_COUNT)) % MOON_PHASE_COUNT;
}

export function moonPhaseName(dateLike) {
  return MOON_PHASE_NAMES[moonPhaseIndex(dateLike)];
}

/** 1 = full moon, 0 = new moon. Continuous cosine; sky art still snaps to eight phases. */
export function moonIllumination(dateLike) {
  const age = moonAgeDays(dateLike);
  return 0.5 * (1 + Math.cos((2 * Math.PI * age) / MOON_CYCLE_DAYS));
}

/** Northern lights season: October through February. */
export function auroraSeasonActive(career) {
  const month = Math.round(Number(career && career.month) || 0);
  return month >= 10 || (month >= 1 && month <= 2);
}

/**
 * Northern-lights opacity for the clear sky. 0 outside October–February.
 * In season: 0 at 9:00 AM, linear fade to 1 at 10:00 PM, then full until 9:00 AM.
 */
export function auroraOpacity(career) {
  if (!auroraSeasonActive(career)) return 0;
  const m = clockMinutes(career);
  const fadeStart = 9 * 60;
  const fadeEnd = 22 * 60;
  if (m <= fadeStart) return m === fadeStart ? 0 : 1;
  if (m >= fadeEnd) return 1;
  return (m - fadeStart) / (fadeEnd - fadeStart);
}

/** 0 = full night, 1 = full day. Dawn and dusk each last two hours. */
export function daylightFactor(career) {
  const shift = seasonalMinuteShift(career);
  const m = clockMinutes(career);
  const dawn0 = 4 * 60 + shift;
  const dawn1 = 6 * 60 + shift;
  const dusk0 = 19 * 60 + shift;
  const dusk1 = 21 * 60 + shift;
  if (m <= dawn0) return 0;
  if (m < dawn1) return (m - dawn0) / (dawn1 - dawn0);
  if (m <= dusk0) return 1;
  if (m < dusk1) return 1 - (m - dusk0) / (dusk1 - dusk0);
  return 0;
}

export const SPONSOR_MODAL_TEXT =
  'You have found a sponsor who will provide a garage and a track. If you do not win a championship in one year, your sponsor will sell the garage and track, and your shot at a offroad racing career is over.';

/**
 * Pure next-day date bump (does not mutate). Caller handles FaceSpace/shipments/soft-lock.
 */
export function nextCalendarDate(career) {
  return addDays(career, 1);
}

/**
 * Assert a career action. Returns { ok: true } or { ok: false, status, error, code }.
 */
export function assertCareerAction(career, action) {
  const c = sanitizeCareer(career);
  switch (action) {
    case 'contest':
      if (c.softLocked) {
        return { ok: false, status: 403, code: 'CAREER_SOFT_LOCKED', error: 'Career locked. Reset in Settings.' };
      }
      if (!isAtOrBeforeEveningGate(c)) {
        return { ok: false, status: 400, code: 'CAREER_EVENING', error: 'Contests close after 6:00 PM.' };
      }
      if (!isContestDay(c)) {
        return { ok: false, status: 400, code: 'CAREER_WEEKDAY', error: 'Contests run Sunday through Friday.' };
      }
      return { ok: true };
    case 'tournament':
      if (c.softLocked) {
        return { ok: false, status: 403, code: 'CAREER_SOFT_LOCKED', error: 'Career locked. Reset in Settings.' };
      }
      if (!isSaturday(c)) {
        return { ok: false, status: 400, code: 'CAREER_WEEKDAY', error: 'Tournaments only run on Saturday.' };
      }
      if (!isAtOrBeforeNoon(c)) {
        return { ok: false, status: 400, code: 'CAREER_NOON', error: 'Tournaments must be started at or before 12:00 PM.' };
      }
      return { ok: true };
    case 'timeTrial':
    case 'online':
      return { ok: true };
    case 'job':
      if (c.softLocked) {
        return { ok: false, status: 403, code: 'CAREER_SOFT_LOCKED', error: 'Career locked. Reset in Settings.' };
      }
      if (!isAtOrBeforeEveningGate(c)) {
        return { ok: false, status: 400, code: 'CAREER_EVENING', error: 'Jobs close after 6PM.' };
      }
      return { ok: true };
    case 'garage':
      if (c.softLocked) {
        return { ok: false, status: 403, code: 'CAREER_SOFT_LOCKED', error: 'Career locked. Reset in Settings.' };
      }
      return { ok: true };
    case 'shop':
      if (c.softLocked) {
        return { ok: false, status: 403, code: 'CAREER_SOFT_LOCKED', error: 'Career locked. Reset in Settings.' };
      }
      return { ok: true };
    case 'localShop':
      if (c.softLocked) {
        return { ok: false, status: 403, code: 'CAREER_SOFT_LOCKED', error: 'Career locked. Reset in Settings.' };
      }
      if (!isBusinessOpen(c)) {
        return {
          ok: false,
          status: 400,
          code: 'CAREER_BUSINESS_CLOSED',
          error: `Closed. Open ${formatHour(BUSINESS_OPEN_HOUR)} to ${formatHour(BUSINESS_CLOSE_HOUR)}.`,
        };
      }
      return { ok: true };
    case 'advanceDay':
      if (c.softLocked) {
        return { ok: false, status: 403, code: 'CAREER_SOFT_LOCKED', error: 'Career locked. Reset in Settings.' };
      }
      return { ok: true };
    case 'practice':
      return { ok: true };
    default:
      return { ok: false, status: 400, code: 'UNKNOWN_ACTION', error: 'Unknown career action.' };
  }
}
