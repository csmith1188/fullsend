// Hidden Notoriety scoring for career contests and tournament rounds.
// Isomorphic: no window/document/localStorage. Infamy is a separate later stat.

import { isVehicleDead, DNF_REASONS } from './config.js';
import { computeBuildStats } from './parts-data.js';

export const NOTORIETY_CAP_LOG = 24;
/** Finishing after a DEAD car was repaired on a pit strip. Stacks with every other finish line. */
export const NOTORIETY_PIT_REVIVAL = 2;
/** Setting a new #1 time for a map. Once per race. */
export const NOTORIETY_MAP_RECORD = 2;

function isQuitRacer(r) {
  return Boolean(r && (r.dnfReason === DNF_REASONS.FORFEIT || r.dnfReason === DNF_REASONS.QUIT));
}

/** Apply the race-end broken UIDs onto a copy so later pit work cannot hide a HUD DEAD finish. */
function buildAtRaceEnd(build, brokenPartUids) {
  if (!build || typeof build !== 'object') return null;
  const broken = new Set(Array.isArray(brokenPartUids) ? brokenPartUids : []);
  if (!broken.size) return build;
  const parts = {};
  for (const [slot, inst] of Object.entries(build.parts || {})) {
    if (!inst) continue;
    parts[slot] = { ...inst, broken: Boolean(inst.broken || broken.has(inst.uid)) };
  }
  return { ...build, parts };
}

function buildIsHudDead(build, axleBrokenEnd = 0, brokenPartUids = []) {
  const atEnd = buildAtRaceEnd(build, brokenPartUids);
  if (!atEnd) return false;
  return isVehicleDead(computeBuildStats(atEnd, { axleBrokenEnd: Number(axleBrokenEnd) || 0 }));
}

/** Snapshot one human racer at race end, after broken parts are known. */
export function snapshotRacerOutcome(racer, { build = null, axleBrokenEnd = 0 } = {}) {
  const r = racer && typeof racer === 'object' ? racer : {};
  const exploded = Boolean(r.exploded);
  const quit = isQuitRacer(r);
  const finished = Boolean(r.finished) && !exploded && !quit;
  const hudDead = buildIsHudDead(
    build,
    r.axleBrokenEnd != null ? r.axleBrokenEnd : axleBrokenEnd,
    r.brokenPartUids,
  );
  const dead = exploded || hudDead;
  const integrity = Number(r.integrity);
  const broken = Array.isArray(r.brokenPartUids) ? r.brokenPartUids.length > 0 : false;
  const damaged = dead || broken || (Number.isFinite(integrity) && integrity < 100);
  const rank = Number(r.rank);
  return {
    quit,
    finished,
    exploded,
    dead,
    damaged,
    // Pit strips only repair a DEAD car (physics.js repairImmobilizingPart).
    revived: finished && Number(r.pitRepairs) > 0,
    rank: Number.isFinite(rank) && rank > 0 ? Math.round(rank) : null,
    integrity: Number.isFinite(integrity) ? integrity : null,
  };
}

/**
 * One career result from the human cars in a contest or tournament round.
 * A finish by either local player counts; otherwise a quit; otherwise a DNF.
 */
export function combineHumanOutcomes(outcomes) {
  const list = (Array.isArray(outcomes) ? outcomes : []).filter(Boolean);
  if (!list.length) {
    return { quit: false, finished: false, exploded: false, dead: false, damaged: false, rank: null };
  }
  const finished = list.filter((o) => o.finished);
  if (finished.length) {
    finished.sort((a, b) => (a.rank || 99) - (b.rank || 99));
    const best = finished[0];
    return {
      quit: false,
      finished: true,
      exploded: false,
      dead: Boolean(best.dead),
      damaged: Boolean(best.damaged || best.dead),
      revived: Boolean(best.revived),
      rank: best.rank,
    };
  }
  const quit = list.some((o) => o.quit);
  const dead = list.some((o) => o.dead);
  const damaged = list.some((o) => o.damaged || o.dead);
  return { quit, finished: false, exploded: list.some((o) => o.exploded), dead, damaged, rank: null };
}

/** Stacked Notoriety change for one contest or tournament round. */
export function notorietyDelta(outcome) {
  const o = outcome || {};
  let delta = 0;
  if (o.quit) {
    if (!o.damaged && !o.dead) delta -= 3;
    if (!o.dead) delta -= 2;
    return delta;
  }
  if (!o.finished) return 0;
  delta += 1;
  if (o.damaged || o.dead) delta += 1;
  if (o.rank === 1) delta += 2;
  else if (o.rank >= 2 && o.rank <= 4) delta += 1;
  if (o.dead) {
    delta += 2;
    if (o.rank === 1) delta += 2;
  }
  if (o.revived) delta += NOTORIETY_PIT_REVIVAL;
  if (o.newRecord) delta += NOTORIETY_MAP_RECORD;
  return delta;
}

export function applyNotoriety(career, delta) {
  if (!career || typeof career !== 'object') return 0;
  const n = Math.round(Number(career.notoriety) || 0) + Math.round(Number(delta) || 0);
  career.notoriety = n;
  return n;
}

function clipName(name, fallback) {
  const s = String(name || '').trim().slice(0, 32);
  return s || fallback;
}

export function winnerNameFromStandings(standings) {
  const rows = Array.isArray(standings) ? standings.slice() : [];
  rows.sort((a, b) => (Number(a.rank) || 99) - (Number(b.rank) || 99));
  const win = rows.find((r) => r && !r.exploded && (r.finished !== false)) || rows[0];
  return clipName(win && (win.name || win.displayName), 'THE FIELD');
}

function isHumanRow(r) {
  return Boolean(r && (r.isHuman || r.isPlayer || r.playerNum));
}

/** The AI rows of a result sheet. */
export function rivalStandings(standings) {
  return (Array.isArray(standings) ? standings : []).filter((r) => r && !isHumanRow(r));
}

/** The other drivers' real results, for the Gazette. Rows without a rank are a points table, not a result. */
export function rivalResults(standings) {
  return rivalStandings(standings)
    .filter((r) => Number(r.rank) > 0)
    .map((r) => ({ name: r.name || r.displayName, rank: r.rank, out: Boolean(r.exploded || r.finished === false) }));
}

function sanitizeRivalResults(raw) {
  return (Array.isArray(raw) ? raw : [])
    .filter((r) => r && r.name && Number(r.rank) > 0)
    .map((r) => ({ name: clipName(r.name, ''), rank: Math.min(8, Math.round(Number(r.rank))), out: Boolean(r.out) }))
    .sort((a, b) => a.rank - b.rank)
    .slice(0, 7);
}

function sanitizeRecordTime(raw) {
  const t = Number(raw);
  return Number.isFinite(t) && t > 0 ? t : null;
}

/** A map record set outside contests and tournaments (time trial, public online race). */
export function sanitizeRecordLogEntry(raw) {
  const recordTime = sanitizeRecordTime(raw && raw.recordTime);
  if (!recordTime || !raw.mapId) return null;
  const { id, mapId, mapName, month, day, yearOffset, weekday } = sanitizeRaceLogEntry(raw);
  return { id, mapId, mapName, month, day, yearOffset, weekday, recordTime };
}

export function sanitizeRaceLogEntry(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const month = Math.max(1, Math.min(12, Math.round(Number(raw.month) || 1)));
  const yearOffset = Math.max(0, Math.floor(Number(raw.yearOffset) || 0));
  const day = Math.max(1, Math.min(31, Math.round(Number(raw.day) || 1)));
  const rank = raw.rank == null ? null : Math.max(1, Math.min(8, Math.round(Number(raw.rank) || 0) || 0)) || null;
  return {
    id: String(raw.id || '').slice(0, 64),
    kind: raw.kind === 'tournament' ? 'tournament' : 'contest',
    cupId: String(raw.cupId || '').slice(0, 24),
    mapId: String(raw.mapId || '').slice(0, 40),
    mapName: String(raw.mapName || '').slice(0, 40),
    classId: String(raw.classId || 'STANDARD').slice(0, 16),
    month,
    day,
    yearOffset,
    weekday: Math.max(0, Math.min(6, Math.round(Number(raw.weekday) || 0))),
    round: Math.max(0, Math.round(Number(raw.round) || 0)),
    quit: Boolean(raw.quit),
    finished: Boolean(raw.finished),
    exploded: Boolean(raw.exploded),
    dead: Boolean(raw.dead),
    damaged: Boolean(raw.damaged),
    revived: Boolean(raw.revived),
    newRecord: Boolean(raw.newRecord),
    recordTime: sanitizeRecordTime(raw.recordTime),
    rank,
    others: sanitizeRivalResults(raw.others),
    winnerName: clipName(raw.winnerName, 'THE FIELD'),
    paper: Boolean(raw.paper),
    delta: Math.round(Number(raw.delta) || 0),
  };
}

export function sanitizeTournamentLog(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const rounds = Array.isArray(raw.rounds) ? raw.rounds.map(sanitizeRaceLogEntry).filter(Boolean).slice(0, 8) : [];
  if (!rounds.length && !raw.id) return null;
  return {
    id: String(raw.id || '').slice(0, 64),
    cupId: String(raw.cupId || '').slice(0, 24),
    classId: String(raw.classId || 'STANDARD').slice(0, 16),
    month: Math.max(1, Math.min(12, Math.round(Number(raw.month) || 1))),
    day: Math.max(1, Math.min(31, Math.round(Number(raw.day) || 1))),
    yearOffset: Math.max(0, Math.floor(Number(raw.yearOffset) || 0)),
    championName: String(raw.championName || '').slice(0, 32),
    playerWon: Boolean(raw.playerWon),
    rounds,
  };
}

export function pushContestLog(career, entry) {
  const clean = sanitizeRaceLogEntry({ ...entry, kind: 'contest' });
  if (!career || !clean) return false;
  if (!Array.isArray(career.contestLog)) career.contestLog = [];
  if (clean.id && career.contestLog.some((e) => e && e.id === clean.id)) return false;
  career.contestLog.push(clean);
  if (career.contestLog.length > NOTORIETY_CAP_LOG) career.contestLog.splice(0, career.contestLog.length - NOTORIETY_CAP_LOG);
  applyNotoriety(career, clean.delta);
  return true;
}

/** Log a map record set outside contests and tournaments, and add its Notoriety. */
export function pushMapRecord(career, entry) {
  const clean = sanitizeRecordLogEntry(entry);
  if (!career || !clean) return false;
  if (!Array.isArray(career.recordLog)) career.recordLog = [];
  if (clean.id && career.recordLog.some((e) => e && e.id === clean.id)) return false;
  career.recordLog = [...career.recordLog, clean].slice(-NOTORIETY_CAP_LOG);
  applyNotoriety(career, NOTORIETY_MAP_RECORD);
  return true;
}

export function pushTournamentRound(career, entry, meta = {}) {
  const clean = sanitizeRaceLogEntry({ ...entry, kind: 'tournament' });
  if (!career || !clean) return false;
  const id = String(meta.id || clean.id || '').slice(0, 64);
  if (!career.tournamentLog || career.tournamentLog.id !== id) {
    career.tournamentLog = sanitizeTournamentLog({
      id,
      cupId: meta.cupId || clean.cupId,
      classId: meta.classId || clean.classId,
      month: clean.month,
      day: clean.day,
      yearOffset: clean.yearOffset,
      championName: '',
      playerWon: false,
      rounds: [],
    });
  }
  const log = career.tournamentLog;
  if (log.rounds.some((r) => r.round === clean.round && r.paper === clean.paper && r.quit === clean.quit)) return false;
  log.rounds.push(clean);
  applyNotoriety(career, clean.delta);
  return true;
}

export function finishTournamentLog(career, { championName = '', playerWon = false } = {}) {
  if (!career || !career.tournamentLog) return false;
  career.tournamentLog.championName = String(championName || '').slice(0, 32);
  career.tournamentLog.playerWon = Boolean(playerWon);
  return true;
}

export function sanitizeGazette(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const headline = String(raw.headline || '').trim().slice(0, 96);
  const dateLabel = String(raw.dateLabel || '').trim().slice(0, 48);
  const body = String(raw.body || '').trim().slice(0, 4000);
  if (!headline || !body) return null;
  return {
    kind: raw.kind === 'tournament' ? 'tournament' : 'contests',
    headline,
    dateLabel,
    body,
    month: Math.max(1, Math.min(12, Math.round(Number(raw.month) || 1))),
    day: Math.max(1, Math.min(31, Math.round(Number(raw.day) || 1))),
    yearOffset: Math.max(0, Math.floor(Number(raw.yearOffset) || 0)),
  };
}
