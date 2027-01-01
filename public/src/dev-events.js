// Teacher console event commands: PRACTICE, TIMETRIAL, CONTEST, TOURNAMENT. This only reads the
// typed line; main.js starts the event and the server checks teacher permission.

import { CUPS, MAPS, CUP_CLASSES, getMapsByCup } from './track-data.js';
import { WEATHER_MODES } from './config.js';

export const DEV_EVENT_KINDS = {
  practice: 'PRACTICE',
  timetrial: 'TIME_TRIAL',
  tt: 'TIME_TRIAL',
  contest: 'CONTEST',
  tournament: 'TOURNAMENT',
};

const USAGE = {
  PRACTICE: 'PRACTICE <map> [weather]',
  TIME_TRIAL: 'TIMETRIAL <map>',
  CONTEST: 'CONTEST <map|cup> [LOW|STD|HIGH]',
  TOURNAMENT: 'TOURNAMENT <cup> [LOW|STD|HIGH]',
};

const CLASS_WORDS = { low: 'LOW', std: 'STANDARD', standard: 'STANDARD', high: 'HIGH' };
const words = (text) => String(text || '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).join(' ');

/** Exact id or name first, then the start of either, then any part of either. */
function findMatches(list, query) {
  const keys = (item) => [words(item.id), words(item.name)];
  for (const test of [(k) => k === query, (k) => k.startsWith(query), (k) => k.includes(query)]) {
    const hits = list.filter((item) => keys(item).some(test));
    if (hits.length) return hits;
  }
  return [];
}

function listFor(kind) {
  if (kind === 'TOURNAMENT') return CUPS.map((c) => `${c.id}  ${c.name}`).join('\n');
  return CUPS.map((c) => `${c.id}:\n  ${getMapsByCup(c.id).map((m) => `${m.id}  ${m.name}`).join('\n  ')}`).join('\n');
}

/**
 * Read one event command.
 * Returns { kind, mapDef, cup, classId, weatherId }, or { message } to print instead of starting.
 * A Contest given a cup has a null mapDef: the server uses that cup's map of the day.
 */
export function parseDevEvent(cmd, args = []) {
  const kind = DEV_EVENT_KINDS[String(cmd || '').toLowerCase()];
  if (!kind) return { message: `Unknown event ${cmd}.` };
  const tokens = words(args.join(' ')).split(' ').filter(Boolean);
  if (!tokens.length || tokens[0] === 'list') return { message: `Usage: ${USAGE[kind]}\n${listFor(kind)}` };

  let classId = CUP_CLASSES.STANDARD.id;
  let weatherId = null;
  const last = tokens[tokens.length - 1];
  if (tokens.length > 1) {
    if ((kind === 'CONTEST' || kind === 'TOURNAMENT') && CLASS_WORDS[last]) {
      classId = CLASS_WORDS[last];
      tokens.pop();
    } else if (kind === 'PRACTICE' && Object.hasOwn(WEATHER_MODES, last)) {
      weatherId = last;
      tokens.pop();
    }
  }
  const query = tokens.join(' ');

  const listHint = `${String(cmd).toUpperCase()} LIST shows them all.`;
  const cups = kind === 'CONTEST' || kind === 'TOURNAMENT' ? findMatches(CUPS, query) : [];
  const maps = kind === 'TOURNAMENT' ? [] : findMatches(MAPS, query);
  const hits = [...cups, ...maps];
  if (!hits.length) return { message: `Unknown ${kind === 'TOURNAMENT' ? 'cup' : 'map'} ${query}. ${listHint}` };
  if (hits.length > 1) return { message: `${query} matches ${hits.map((h) => h.id).join(', ')}. Type more of the name.` };

  const mapDef = maps[0] || null;
  const cup = cups[0] || CUPS.find((c) => c.id === mapDef.cup) || CUPS[0];
  return { kind, mapDef, cup, classId, weatherId };
}
