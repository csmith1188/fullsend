// Cedar Valley Gazette: town-paper copy from contest-week and tournament logs.
// Isomorphic. Never prints the hidden Notoriety number. The phrases live in gazette-phrases.js.
//
// The paper covers every racer in the valley. A race story opens with its winner, whoever that is, and
// always says what the player did. Drivers print in capitals and tracks in title case.

import { VEHICLES } from './config.js';
import { MAPS, getCupById, getMapsByCup } from './track-data.js';
import { MONTH_NAMES, WEEKDAY_NAMES, weekdayIndex, isSaturday, isSunday } from './career-calendar.js';
import { sanitizeRaceLogEntry, sanitizeRecordLogEntry, sanitizeTournamentLog } from './notoriety.js';
import * as PHRASES from './gazette-phrases.js';

const AI_NAMES = VEHICLES.filter((v) => String(v.id || '').startsWith('ai_')).map((v) => v.name);

const MONTH_FULL = Object.freeze([
  '', 'JANUARY', 'FEBRUARY', 'MARCH', 'APRIL', 'MAY', 'JUNE',
  'JULY', 'AUGUST', 'SEPTEMBER', 'OCTOBER', 'NOVEMBER', 'DECEMBER',
]);
const WEEKDAY_FULL = Object.freeze([
  'SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY',
]);
const PLACES = Object.freeze(['', 'first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth']);
const COUNTS = Object.freeze(['NO', 'ONE', 'TWO', 'THREE', 'FOUR', 'FIVE', 'SIX', 'SEVEN', 'EIGHT']);

/** Optional copy stops here, so two pages of the 4:3 paper (24 letters a line) hold the whole issue. */
export const GAZETTE_BODY_TARGET = 2400;
/** Races a contest paper covers at least, player races and others together. */
const MIN_CONTEST_RACES = 3;
/** A feat this big takes the tournament headline from the champion. */
const CUP_HEADLINE_FEAT = 80;
const UNKNOWN_WINNER = 'THE FIELD';

function hash32(text) {
  let h = 2166136261;
  const s = String(text || '');
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** Seeded picks for one issue. A list does not repeat an entry until all of it has been used. */
function createPicker(issueSeed) {
  const used = new Map();
  return (list, seed) => {
    let seen = used.get(list);
    if (!seen || seen.size >= list.length) {
      seen = new Set();
      used.set(list, seen);
    }
    const start = hash32(`${issueSeed}:${seed}`) % list.length;
    for (let i = 0; i < list.length; i++) {
      const idx = (start + i) % list.length;
      if (seen.has(idx)) continue;
      seen.add(idx);
      return list[idx];
    }
    return list[start];
  };
}

/** Fill {tokens}. A value that starts a sentence gets a capital first letter. */
export function fillPhrase(template, vars) {
  let out = '';
  let last = 0;
  for (const m of template.matchAll(/\{(\w+)\}/g)) {
    out += template.slice(last, m.index);
    const value = String(vars[m[1]] ?? '');
    const startsSentence = /(^|[.!?]["']?\s+)["']?$/.test(out);
    out += startsSentence ? value.charAt(0).toUpperCase() + value.slice(1) : value;
    last = m.index + m[0].length;
  }
  return out + template.slice(last);
}

function titleCase(text) {
  return String(text || '').toLowerCase().replace(/(^|[\s-])([a-z])/g, (_, gap, letter) => gap + letter.toUpperCase());
}

function mapNameOf(mapId, fallback = '') {
  const m = MAPS.find((row) => row.id === mapId);
  return (m && m.name) || fallback || String(mapId || 'THE CIRCUIT').toUpperCase();
}

function mapOf(entry) {
  return entry.mapName || mapNameOf(entry.mapId);
}

function cupNameOf(cupId) {
  const cup = getCupById(cupId);
  return (cup && (cup.shortName || cup.name)) || 'VALLEY';
}

function placeWord(rank) {
  return PLACES[rank] || 'last';
}

/** Race winner as printed in a story. */
function winnerText(name) {
  return !name || name === UNKNOWN_WINNER ? 'a valley regular' : name;
}

function recordTimeText(sec) {
  const hundredths = Math.floor((Number(sec) || 0) * 100 + 1e-6);
  const mins = Math.floor(hundredths / 6000);
  const rest = hundredths % 6000;
  return `${mins}:${String(Math.floor(rest / 100)).padStart(2, '0')}.${String(rest % 100).padStart(2, '0')}`;
}

/** `n` different AI drivers, none of them in `skip`. */
function pickDrivers(n, seed, skip = []) {
  const pool = AI_NAMES.filter((name) => !skip.includes(name));
  const out = [];
  while (out.length < n && pool.length) {
    out.push(pool.splice(hash32(`${seed}:driver:${out.length}`) % pool.length, 1)[0]);
  }
  return out;
}

export function gazetteDateLabel(career) {
  const wd = WEEKDAY_FULL[weekdayIndex(career)] || WEEKDAY_NAMES[weekdayIndex(career)] || '';
  const mon = MONTH_FULL[career?.month] || MONTH_NAMES[career?.month] || '';
  const year = (Number(career?.yearOffset) || 0) + 1;
  return `${wd}, ${mon} ${Number(career?.day) || 1}, YEAR ${year}`;
}

// ---------------------------------------------------------------------------
// Stories
// ---------------------------------------------------------------------------

function playerWon(entry) {
  return Boolean(entry.finished && entry.rank === 1);
}

function playerResultKey(entry) {
  if (entry.quit) {
    if (entry.dead) return 'quitDead';
    return entry.damaged ? 'quitHurt' : 'quitClean';
  }
  if (!entry.finished) return 'dnf';
  if (entry.dead) return 'deadFinish';
  return entry.rank >= 2 && entry.rank <= 4 ? 'front' : 'back';
}

/** One race the player started: { core, field }. `field` is the optional line about the other drivers. */
function raceStory(entry, pick, seed) {
  const round = entry.kind === 'tournament';
  const billing = pick(PHRASES.PLAYER_BILLINGS, `${seed}:billing`);
  const vars = {
    P: billing.full,
    p: billing.short,
    w: winnerText(entry.winnerName),
    map: titleCase(mapOf(entry)),
    day: titleCase(WEEKDAY_FULL[entry.weekday]),
    cup: titleCase(cupNameOf(entry.cupId)),
    place: placeWord(entry.rank),
    n: entry.round + 1,
    time: recordTimeText(entry.recordTime),
  };
  const say = (list, tag) => fillPhrase(pick(list, `${seed}:${tag}`), vars);
  const lines = [];
  if (playerWon(entry)) {
    lines.push(say(round ? PHRASES.PLAYER_ROUND_WIN : PHRASES.PLAYER_WIN, 'win'));
    if (entry.dead) lines.push(say(PHRASES.DEAD_WIN, 'dead'));
  } else {
    lines.push(say(round ? PHRASES.ROUND_RESULT : PHRASES.CONTEST_RESULT, 'result'));
    lines.push(say(PHRASES.PLAYER_RESULT[playerResultKey(entry)], 'player'));
  }
  if (entry.finished && entry.revived) lines.push(say(PHRASES.PIT_REVIVAL, 'revived'));
  else if (entry.finished && !entry.dead) lines.push(say(PHRASES.CONDITION[entry.damaged ? 'damaged' : 'whole'], 'condition'));
  if (entry.finished && entry.newRecord) lines.push(say(PHRASES.RACE_RECORD, 'record'));
  return { core: lines.join(' '), field: fieldLine(entry, pick, seed) };
}

/** Where other drivers really finished. Empty for logs saved before the field was kept. */
function fieldLine(entry, pick, seed) {
  const others = (entry.others || []).filter((o) => o.name !== entry.winnerName);
  const placed = others.filter((o) => !o.out && o.rank > 0).slice(0, 2);
  const out = others.find((o) => o.out);
  const lines = [];
  if (placed.length) {
    const [a, b] = placed;
    lines.push(fillPhrase(pick(b ? PHRASES.FIELD_PAIR : PHRASES.FIELD_ONE, `${seed}:field`), {
      a: a.name, ra: placeWord(a.rank), b: b && b.name, rb: b && placeWord(b.rank),
    }));
  }
  if (out) lines.push(fillPhrase(pick(PHRASES.FIELD_OUT, `${seed}:out`), { d: out.name }));
  return lines.join(' ');
}

/** A tournament round run without the player. */
function roundWithoutPlayerStory(entry, pick, seed) {
  const billing = pick(PHRASES.PLAYER_BILLINGS, `${seed}:billing`);
  const vars = { P: billing.full, w: winnerText(entry.winnerName), map: titleCase(mapOf(entry)), n: entry.round + 1 };
  const result = fillPhrase(pick(PHRASES.ROUND_RESULT, `${seed}:result`), vars);
  const absent = fillPhrase(pick(PHRASES.ROUND_WITHOUT_PLAYER, `${seed}:absent`), vars);
  return { core: `${result} ${absent}`, field: fieldLine(entry, pick, seed) };
}

function trialRecordStory(record, pick, seed) {
  const billing = pick(PHRASES.PLAYER_BILLINGS, `${seed}:billing`);
  return fillPhrase(pick(PHRASES.TRIAL_RECORD, `${seed}:trial`), {
    P: billing.full,
    map: titleCase(mapOf(record)),
    day: titleCase(WEEKDAY_FULL[record.weekday]),
    time: recordTimeText(record.recordTime),
  });
}

function aroundTownStory(pick, seed) {
  const [w, a] = pickDrivers(2, seed);
  return `Around town: ${fillPhrase(pick(PHRASES.AROUND_TOWN, seed), { w, a })}`;
}

/** Contests from this week's other nights, which the player did not enter. */
function contestWeekFillers(career, entries, cupId, pick) {
  const usedDays = new Set(entries.map((e) => e.weekday));
  const maps = getMapsByCup(cupId);
  // Always at least one race that is not about the player, when the week has a free night.
  const wanted = Math.max(1, MIN_CONTEST_RACES - entries.length);
  const fillers = [];
  for (let wd = 0; wd <= 5 && fillers.length < wanted; wd++) {
    if (usedDays.has(wd)) continue;
    const map = maps[wd % maps.length];
    const seed = `fill:${wd}:${map.id}`;
    const [w, a, b] = pickDrivers(3, `${career.yearOffset}:${career.month}:${career.day}:${seed}`);
    fillers.push({
      weekday: wd,
      mapName: map.name,
      winner: w,
      text: fillPhrase(pick(PHRASES.FILLER, seed), {
        w, a, b, map: titleCase(map.name), day: titleCase(WEEKDAY_FULL[wd]), cup: titleCase(cupNameOf(cupId)),
      }),
    });
  }
  return fillers;
}

// ---------------------------------------------------------------------------
// Headlines
// ---------------------------------------------------------------------------

/** The player's feat in one race: [headline list, weight]. Weight 0 leaves the headline to other drivers. */
function featOf(entry) {
  if (!entry.finished) return [entry.quit && !entry.damaged && !entry.dead ? 'quitClean' : 'other', 0];
  const won = entry.rank === 1;
  if (won && entry.dead) return ['deadWin', 90];
  if (won && entry.revived) return ['revivedWin', 85];
  if (entry.newRecord) return ['record', 80];
  if (entry.revived) return ['revived', 72];
  if (entry.dead) return ['deadFinish', 70];
  if (won) return ['win', 50];
  return ['other', 0];
}

function headline(key, pick, vars) {
  const upper = Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, String(v || '').toUpperCase()]));
  return fillPhrase(pick(PHRASES.HEADLINES[key], `headline:${key}`), upper).slice(0, 96);
}

function playerHeadlineName(pick) {
  return pick(PHRASES.PLAYER_BILLINGS, 'headline').short.replace(/^the /, '');
}

function topFeat(entries) {
  return entries
    .map((entry) => ({ entry, feat: featOf(entry) }))
    .sort((a, b) => b.feat[1] - a.feat[1])[0] || null;
}

function contestHeadline(entries, records, fillers, pick) {
  const H = playerHeadlineName(pick);
  const top = topFeat([...entries, ...records.map((r) => ({ ...r, finished: true, newRecord: true }))]);
  const wins = new Map();
  for (const name of [...entries.filter((e) => !playerWon(e)).map((e) => e.winnerName), ...fillers.map((f) => f.winner)]) {
    if (name && name !== UNKNOWN_WINNER) wins.set(name, (wins.get(name) || 0) + 1);
  }
  const [bestName, bestWins] = [...wins].sort((a, b) => b[1] - a[1])[0] || ['', 0];
  const [key, weight] = top.feat;
  // A plain win gives way to another driver who won more often.
  const outdone = key === 'win' && bestWins > entries.filter(playerWon).length;
  if (weight > 0 && !outdone) return headline(key, pick, { H, MAP: mapOf(top.entry) });
  if (key === 'quitClean') return headline(key, pick, { H, W: winnerText(top.entry.winnerName), MAP: mapOf(top.entry) });
  if (bestWins > 1) return headline('multi', pick, { W: bestName, N: COUNTS[bestWins] });
  return headline('other', pick, { W: winnerText(top.entry.winnerName), MAP: mapOf(top.entry) });
}

function tournamentHeadline(log, champion, entries, pick) {
  const H = playerHeadlineName(pick);
  const CUP = cupNameOf(log.cupId);
  if (log.playerWon) return headline('playerChampion', pick, { H, CUP });
  const top = topFeat(entries);
  if (top && top.feat[1] >= CUP_HEADLINE_FEAT) return headline(top.feat[0], pick, { H, MAP: mapOf(top.entry) });
  return headline('champion', pick, { W: champion, CUP });
}

// ---------------------------------------------------------------------------
// Issues
// ---------------------------------------------------------------------------

/** Required copy always prints. Optional copy joins in the given order while the issue has room. */
function layOutBody(blocks, optional) {
  const length = () => blocks.reduce((sum, b) => sum + b.text.length + 2, 0);
  for (const extra of optional) {
    if (!extra.text || length() + extra.text.length + 1 > GAZETTE_BODY_TARGET) continue;
    if (extra.onto) extra.onto.text += ` ${extra.text}`;
    else blocks.push(extra);
  }
  return blocks.sort((a, b) => a.order - b.order).map((b) => b.text).join('\n\n');
}

function issueOf(career, kind, head, body) {
  return {
    kind,
    headline: head,
    dateLabel: gazetteDateLabel(career),
    body,
    month: career.month,
    day: career.day,
    yearOffset: career.yearOffset,
  };
}

function issueSeed(career, kind) {
  return `${kind}:${career.yearOffset}:${career.month}:${career.day}`;
}

/** The newest record per track, as story blocks. */
function recordBlocks(records, pick, order) {
  return records.map((r, i) => ({ order: order + i, text: trialRecordStory(r, pick, `${r.id}:${i}`) }));
}

function cleanRecords(recordLog) {
  const byMap = new Map();
  for (const raw of Array.isArray(recordLog) ? recordLog : []) {
    const r = sanitizeRecordLogEntry(raw);
    if (r) byMap.set(r.mapId, r);
  }
  return [...byMap.values()].slice(-4);
}

export function buildContestGazette(career, contestLog, recordLog = []) {
  const entries = (Array.isArray(contestLog) ? contestLog : [])
    .map(sanitizeRaceLogEntry)
    .filter((e) => e && e.kind === 'contest')
    .sort((a, b) => a.weekday - b.weekday);
  const records = cleanRecords(recordLog);
  if (!entries.length && !records.length) return null;
  const pick = createPicker(issueSeed(career, 'contests'));
  const recordMap = records.length ? MAPS.find((m) => m.id === records[0].mapId) : null;
  const cupId = (entries[0] && entries[0].cupId) || (recordMap && recordMap.cup) || 'green-circle';

  const blocks = [];
  const fields = [];
  entries.forEach((entry, i) => {
    const story = raceStory(entry, pick, `${entry.id}:${i}`);
    const block = { order: entry.weekday + i / 100, text: story.core };
    blocks.push(block);
    fields.push({ onto: block, text: story.field });
  });
  const fillers = contestWeekFillers(career, entries, cupId, pick);
  blocks.push(...recordBlocks(records, pick, 10));
  const body = layOutBody(blocks, [
    ...fillers.map((f) => ({ order: f.weekday, text: f.text })),
    ...fields,
    { order: 20, text: aroundTownStory(pick, 'town:0') },
    { order: 21, text: aroundTownStory(pick, 'town:1') },
  ]);
  return issueOf(career, 'contests', contestHeadline(entries, records, fillers, pick), body);
}

export function buildTournamentGazette(career, tournamentLog, recordLog = []) {
  const log = tournamentLog && typeof tournamentLog === 'object' ? tournamentLog : null;
  if (!log || !Array.isArray(log.rounds) || !log.rounds.length) return null;
  const rounds = log.rounds.map(sanitizeRaceLogEntry).filter(Boolean).sort((a, b) => a.round - b.round);
  if (!rounds.length) return null;
  const pick = createPicker(issueSeed(career, `tournament:${log.id || ''}`));
  const champion = winnerText(log.championName);

  const blocks = [{ order: -1, text: cupOpening(log, champion, rounds, pick) }];
  const fields = [];
  rounds.forEach((entry, i) => {
    const seed = `${log.id || 't'}:${entry.round}:${i}`;
    const story = entry.paper
      ? roundWithoutPlayerStory(entry, pick, seed)
      : raceStory({ ...entry, kind: 'tournament' }, pick, seed);
    const block = { order: i, text: story.core };
    blocks.push(block);
    fields.push({ onto: block, text: story.field });
  });
  blocks.push(...recordBlocks(cleanRecords(recordLog), pick, 10));
  const body = layOutBody(blocks, [...fields, { order: 20, text: aroundTownStory(pick, 'town:0') }]);
  const started = rounds.filter((r) => !r.paper);
  return issueOf(career, 'tournament', tournamentHeadline(log, champion, started, pick), body);
}

function cupOpening(log, champion, rounds, pick) {
  const billing = pick(PHRASES.PLAYER_BILLINGS, 'opening');
  const started = rounds.filter((r) => !r.paper);
  const won = started.filter(playerWon).length;
  const roundsText = (n) => `${COUNTS[n].toLowerCase()} round${n === 1 ? '' : 's'}`;
  const vars = { P: billing.full, p: billing.short, w: champion, cup: titleCase(cupNameOf(log.cupId)), m: roundsText(rounds.length) };
  const tally = `started ${started.length === rounds.length ? 'every round' : roundsText(started.length)} and won ${COUNTS[won].toLowerCase().replace('no', 'none')}.`;
  const champ = fillPhrase(pick(log.playerWon ? PHRASES.CUP_PLAYER_CHAMPION : PHRASES.CUP_CHAMPION, 'champion'), vars);
  return `${champ} ${fillPhrase(`${log.playerWon ? '{p}' : '{P}'} ${tally}`, vars)}`;
}

/** After the calendar rolls: Saturday contest paper, Sunday tournament paper. */
export function issueGazetteOnCareer(career) {
  if (!career || typeof career !== 'object') return null;
  // An unread paper stays until BACK; the next Saturday/Sunday issue waits.
  if (career.gazette && career.gazette.body) return career.gazette;
  let paper = null;
  if (isSaturday(career)) paper = buildContestGazette(career, career.contestLog, career.recordLog);
  else if (isSunday(career)) paper = buildTournamentGazette(career, career.tournamentLog, career.recordLog);
  if (paper) {
    career.gazette = paper;
    career.recordLog = [];
    if (paper.kind === 'contests') career.contestLog = [];
    if (paper.kind === 'tournament') career.tournamentLog = null;
  }
  return career.gazette || null;
}

export { sanitizeTournamentLog };
