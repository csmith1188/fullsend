// Cedar Valley Gazette: town-paper copy from contest-week and tournament logs.
// Isomorphic. Never prints the hidden Notoriety number.

import { VEHICLES } from './config.js';
import { MAPS, getCupById, getMapsByCup } from './track-data.js';
import { MONTH_NAMES, WEEKDAY_NAMES, weekdayIndex, isSaturday, isSunday } from './career-calendar.js';
import { sanitizeRaceLogEntry, sanitizeTournamentLog } from './notoriety.js';

export const PLAYER_BILLING = 'the new driver from Cedar Valley Garage';

const AI_NAMES = VEHICLES.filter((v) => String(v.id || '').startsWith('ai_')).map((v) => v.name);

const MONTH_FULL = Object.freeze([
  '', 'JANUARY', 'FEBRUARY', 'MARCH', 'APRIL', 'MAY', 'JUNE',
  'JULY', 'AUGUST', 'SEPTEMBER', 'OCTOBER', 'NOVEMBER', 'DECEMBER',
]);
const WEEKDAY_FULL = Object.freeze([
  'SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY',
]);

function hash32(text) {
  let h = 2166136261;
  const s = String(text || '');
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function pick(list, seed) {
  if (!list.length) return '';
  return list[hash32(seed) % list.length];
}

function mapNameOf(mapId, fallback = '') {
  const m = MAPS.find((row) => row.id === mapId);
  return (m && m.name) || fallback || String(mapId || 'THE CIRCUIT').toUpperCase();
}

function cupNameOf(cupId) {
  const cup = getCupById(cupId);
  return (cup && (cup.shortName || cup.name)) || 'THE CUP';
}

function aiPair(seed) {
  const a = AI_NAMES[hash32(`${seed}:a`) % AI_NAMES.length];
  let b = AI_NAMES[hash32(`${seed}:b`) % AI_NAMES.length];
  if (b === a) b = AI_NAMES[(AI_NAMES.indexOf(a) + 1) % AI_NAMES.length];
  return [a, b];
}

export function gazetteDateLabel(career) {
  const wd = WEEKDAY_FULL[weekdayIndex(career)] || WEEKDAY_NAMES[weekdayIndex(career)] || '';
  const mon = MONTH_FULL[career?.month] || MONTH_NAMES[career?.month] || '';
  const year = (Number(career?.yearOffset) || 0) + 1;
  return `${wd}, ${mon} ${Number(career?.day) || 1}, YEAR ${year}`;
}

function dramaScore(entry) {
  if (!entry) return 0;
  if (entry.finished && entry.dead && entry.rank === 1) return 90;
  if (entry.quit && !entry.damaged && !entry.dead) return 80;
  if (entry.finished && entry.dead) return 70;
  if (entry.quit) return 60;
  if (entry.finished && entry.rank === 1) return 50;
  if (entry.finished && entry.rank >= 2 && entry.rank <= 4) return 40;
  if (entry.finished && entry.damaged) return 30;
  if (entry.finished) return 20;
  return 10;
}

function contestHeadline(entries, fillers) {
  const ranked = entries.slice().sort((a, b) => dramaScore(b) - dramaScore(a));
  const top = ranked[0];
  if (top) {
    const map = top.mapName || mapNameOf(top.mapId);
    if (top.finished && top.dead && top.rank === 1) return `DEAD CAR STILL TAKES THE FLAG AT ${map}`;
    if (top.quit && !top.damaged && !top.dead) return `CLEAN CAR LEAVES ${map}; ${top.winnerName} TAKES THE NIGHT`;
    if (top.finished && top.dead) return `DEAD CAR STILL FINISHES AT ${map}`;
    if (top.quit) return `GARAGE CAR QUITS ${map}; ${top.winnerName} WINS`;
    if (top.finished && top.rank === 1) return `${PLAYER_BILLING.toUpperCase()} WINS ${map}`;
    if (top.winnerName) return `${top.winnerName} TAKES ${map}`;
  }
  const fill = fillers[0];
  if (fill) return `${fill.winner} TAKES ${fill.mapName}`;
  return 'THE WEEK ON THE CIRCUITS';
}

function tournamentHeadline(log) {
  const rounds = log.rounds || [];
  const ranked = rounds.slice().sort((a, b) => dramaScore(b) - dramaScore(a));
  const top = ranked[0];
  const champ = log.championName || 'THE CUP';
  if (top && top.finished && top.dead && top.rank === 1) {
    return `${champ} CUP: DEAD CAR STILL WINS A ROUND`;
  }
  if (top && top.quit && !top.damaged && !top.dead) {
    return `${champ} GOES ON AFTER A CLEAN GARAGE QUIT`;
  }
  if (log.playerWon) return `${PLAYER_BILLING.toUpperCase()} TAKES ${champ}`;
  return `${champ} CUP: ${log.championName || 'A CHAMPION'} HOLDS SATURDAY`;
}

function playerContestStory(entry, seed) {
  const map = entry.mapName || mapNameOf(entry.mapId);
  const cup = cupNameOf(entry.cupId);
  const winner = entry.winnerName || 'The field';
  const [a, b] = aiPair(seed);
  const day = WEEKDAY_FULL[entry.weekday] || 'THAT NIGHT';
  if (entry.quit && !entry.damaged && !entry.dead) {
    return pick([
      `${day} on ${map}, ${winner} took the ${cup} contest. ${a} and ${b} finished the argument. ${PLAYER_BILLING} left while the car was still clean and still running. A healthy stall walking off a grid is the kind of empty place this town notices.`,
      `${map} never got a late look at the garage car. The car was not hurt. ${winner} won. ${a} stayed in the fight. ${PLAYER_BILLING} was gone from a clean grid, and the Gazette prints that as race news, not as a footnote.`,
    ], seed);
  }
  if (entry.quit && entry.dead) {
    return `${day} on ${map}, ${winner} won the ${cup} contest. ${PLAYER_BILLING} was already out of the race, car dead, when the stall went empty. ${a} finished. ${b} finished. The paper records the winner first.`;
  }
  if (entry.quit) {
    return pick([
      `${day} on ${map}, ${winner} took the ${cup} night. ${PLAYER_BILLING} quit while the car could still race, damaged but not dead. ${a} inherited the chaos. ${b} inherited whatever ground was left.`,
      `${map}: ${winner} won. The garage car was hurt and still running, and then it was gone. ${a} and ${b} finished. A damaged quit is still a quit.`,
    ], seed);
  }
  if (entry.finished && entry.dead && entry.rank === 1) {
    return pick([
      `${map} is a long way to be broken. ${PLAYER_BILLING} died late, still pointed at the line, and still got there first. ${a} had the pace. ${b} had the clean laps. Pit Girl called the run over. The clock did not.`,
      `The win at ${map} went to a car that should have been a tow. ${PLAYER_BILLING} crossed first with the HUD already dead. ${winner === 'THE FIELD' ? a : winner} had looked like the night's car until the flag.`,
    ], seed);
  }
  if (entry.finished && entry.dead) {
    return `${day} on ${map}, ${winner} won the ${cup} contest. ${PLAYER_BILLING} lost the car and kept the race: dead, and still across the stripe in ${ordinal(entry.rank)}. ${a} finished angry. The grandstand talked about the dead car that finished.`;
  }
  if (entry.finished && entry.rank === 1 && entry.damaged) {
    return `${winner} is the garage car: ${PLAYER_BILLING} won ${map}, panels marked, ${cup} money paid. ${a} pushed. ${b} pushed. The win still stands.`;
  }
  if (entry.finished && entry.rank === 1) {
    return `${PLAYER_BILLING} won ${map} outright, car intact. ${a} had the other line. ${b} had the late charge. ${cup} paid first place and nobody else.`;
  }
  if (entry.finished && entry.rank >= 2 && entry.rank <= 4 && entry.damaged) {
    return `${winner} took ${map}. ${PLAYER_BILLING} finished ${ordinal(entry.rank)}, car damaged. ${a} made the pits busy. Not a win. Still a podium the town can pin up.`;
  }
  if (entry.finished && entry.rank >= 2 && entry.rank <= 4) {
    return `${winner} won ${map}. ${PLAYER_BILLING} finished ${ordinal(entry.rank)}, car whole. ${a} and ${b} filled the rest of the sheet.`;
  }
  if (entry.finished && entry.damaged) {
    return `${winner} won ${map}. ${PLAYER_BILLING} finished ${ordinal(entry.rank)}, scratched but running. ${a} owned the night's other story.`;
  }
  if (entry.finished) {
    return `${winner} won ${map}. ${PLAYER_BILLING} finished ${ordinal(entry.rank)}, unmarked. ${a} and ${b} raced the rest of the grid.`;
  }
  return `${winner} won ${map}. ${PLAYER_BILLING} did not finish. ${a} and ${b} were still on the sheet when the night closed.`;
}

function ordinal(n) {
  const v = Math.round(Number(n) || 0);
  const s = ['TH', 'ST', 'ND', 'RD'];
  const m = v % 100;
  return `${v}${s[(m - 20) % 10] || s[m] || s[0]}`;
}

function fillerContestStory(cupId, map, seed) {
  const [winner, second] = aiPair(seed);
  const mapName = map.name;
  const cup = cupNameOf(cupId);
  return {
    mapName,
    winner,
    text: pick([
      `${mapName} still ran for the ${cup} field. ${winner} took it. ${second} made the late laps expensive. The Gazette does not invent a driver who was not there.`,
      `${winner} won ${mapName}. ${second} stayed close enough to matter. The town still had a race, even on a night the garage stayed home.`,
    ], seed),
  };
}

function roundStory(entry, seed) {
  const map = entry.mapName || mapNameOf(entry.mapId);
  const winner = entry.winnerName || 'The field';
  const [a] = aiPair(seed);
  if (entry.paper || (entry.quit && entry.paper !== false && !entry.finished)) {
    if (entry.quit && !entry.paper) {
      return playerContestStory(entry, seed);
    }
    if (entry.paper) {
      return `${map}: the remaining field ran the round without the garage car. ${winner} took it. ${a} filled the next place. The cup did not wait.`;
    }
  }
  return playerContestStory({ ...entry, mapName: map, winnerName: winner }, seed);
}

function contestWeekFillers(career, entries) {
  const fillers = [];
  if (entries.length >= 3) return fillers;
  const usedDays = new Set(entries.map((e) => e.weekday));
  const cupId = (entries[0] && entries[0].cupId) || 'green-circle';
  const maps = getMapsByCup(cupId);
  // Walk Sunday–Friday of the week that just ended (career is Saturday morning).
  for (let wd = 0; wd <= 5 && entries.length + fillers.length < 3; wd++) {
    if (usedDays.has(wd)) continue;
    const map = maps[wd % maps.length] || maps[0];
    if (!map) continue;
    const seed = `${career.yearOffset}:${career.month}:${career.day}:fill:${wd}:${map.id}`;
    fillers.push(fillerContestStory(cupId, map, seed));
  }
  return fillers;
}

export function buildContestGazette(career, contestLog) {
  const entries = (Array.isArray(contestLog) ? contestLog : []).map(sanitizeRaceLogEntry).filter((e) => e && e.kind === 'contest');
  if (!entries.length) return null;
  const fillers = contestWeekFillers(career, entries);
  const stories = entries
    .slice()
    .sort((a, b) => a.weekday - b.weekday)
    .map((e, i) => playerContestStory(e, `${e.id}:${i}`));
  for (const fill of fillers) stories.push(fill.text);
  return {
    kind: 'contests',
    headline: contestHeadline(entries, fillers).slice(0, 96),
    dateLabel: gazetteDateLabel(career),
    body: stories.join('\n\n'),
    month: career.month,
    day: career.day,
    yearOffset: career.yearOffset,
  };
}

/** After the calendar rolls: Saturday contest paper, Sunday tournament paper. */
export function issueGazetteOnCareer(career) {
  if (!career || typeof career !== 'object') return null;
  // An unread paper stays until BACK; the next Saturday/Sunday issue waits.
  if (career.gazette && career.gazette.body) return career.gazette;
  let paper = null;
  if (isSaturday(career)) paper = buildContestGazette(career, career.contestLog);
  else if (isSunday(career)) paper = buildTournamentGazette(career, career.tournamentLog);
  if (paper) {
    career.gazette = paper;
    if (paper.kind === 'contests') career.contestLog = [];
    if (paper.kind === 'tournament') career.tournamentLog = null;
  }
  return career.gazette || null;
}

export function buildTournamentGazette(career, tournamentLog) {
  const log = tournamentLog && typeof tournamentLog === 'object' ? tournamentLog : null;
  if (!log || !Array.isArray(log.rounds) || !log.rounds.length) return null;
  const rounds = log.rounds.map(sanitizeRaceLogEntry).filter(Boolean);
  if (!rounds.length) return null;
  const champ = log.championName || winnerNameFromChamp(log);
  const open = `${cupNameOf(log.cupId)} ran Saturday in map order. ${champ} holds the cup. ${PLAYER_BILLING} ${log.playerWon ? 'took the championship' : 'is on the result sheet'}.`;
  const stories = [open, ...rounds.map((r, i) => roundStory(r, `${log.id || 't'}:${r.round}:${i}`))];
  return {
    kind: 'tournament',
    headline: tournamentHeadline({ ...log, championName: champ, rounds }).slice(0, 96),
    dateLabel: gazetteDateLabel(career),
    body: stories.join('\n\n'),
    month: career.month,
    day: career.day,
    yearOffset: career.yearOffset,
  };
}

function winnerNameFromChamp(log) {
  return String(log.championName || 'THE FIELD');
}

export { sanitizeTournamentLog };
