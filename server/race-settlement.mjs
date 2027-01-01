// Server-Authoritative Durable Race Sessions & Atomic Idempotent Settlement Engine
// Persists active race descriptors and settlement receipts in SQLite so failed
// verification or transient DB/network errors never consume sessions, lose replays,
// advance tournaments prematurely, or duplicate payouts.

import crypto from 'node:crypto';
import {
  SIM_PROTOCOL_VERSION,
  PLAYER2_VEHICLE_ID,
  buildRaceDescriptor,
  sanitizeStartIntegrityMap,
  resolveStartIntegrity,
  computeTrackBufferDigest,
  checkSimCompat,
} from '../public/src/race-sim.js';
import {
  VEHICLES,
  RACE_GRID_SIZE,
  TOURNAMENT_POINTS,
  selectBalancedAiVehicles,
  isVehicleDead,
} from '../public/src/config.js';
import {
  MAPS,
  getCupById,
  getCupClassById,
  getMapsByCup,
  getTournamentLaps,
  getCupEntryFee,
  getTournamentPayout,
  getContestEntryFee,
  getContestPrize,
} from '../public/src/track-data.js';
import { computeBuildStats } from '../public/src/parts-data.js';
import { getRacePool, PIT_STOP_QUESTIONS } from '../public/src/cargo.js';
import { detachRaceExtras, buildRaceExtrasStash, parkRaceInventory } from '../public/src/race-extras.js';
import {
  withUserLock,
  loadPlayerStateUnlocked,
  savePlayerStateUnlocked,
  applyBrokenPartUidsToState,
  mendPartUidsInState,
  applyPitGirlRepairToState,
  applyCupClearToState,
  recordMapRecordToState,
  assertCareerAction,
  advanceCareerClockToOnState,
  captureTtBreakSnapshot,
  restoreTtBreakSnapshot,
  ensureCareer,
} from './player-service.mjs';
import { recordLedger, CONTEST_START_HOUR, TOURNAMENT_FIRST_RACE_HOUR, RACE_END_HOUR, logCareerEvent, formatOrdinal } from '../public/src/career-calendar.js';
import { contestMapIndex, bumpCareerStat, recordContestWin, recordTournamentWin, forecastWeatherId, dayIndex } from '../public/src/career-calendar.js';
import { DNF_REASONS } from '../public/src/config.js';
import { weekdayIndex } from '../public/src/career-calendar.js';
import {
  snapshotRacerOutcome,
  combineHumanOutcomes,
  notorietyDelta,
  winnerNameFromStandings,
  rivalStandings,
  rivalResults,
  pushContestLog,
  pushTournamentRound,
  finishTournamentLog,
} from '../public/src/notoriety.js';

function cupDisplayName(cupId) {
  const cup = getCupById(cupId);
  return (cup && (cup.name || cup.shortName)) || String(cupId || 'CUP').toUpperCase();
}

function isForfeitRacer(r) {
  return Boolean(r && (r.dnfReason === DNF_REASONS.FORFEIT || r.dnfReason === DNF_REASONS.QUIT));
}

/** Best clean finishing rank among the human racers, or null. */
function bestHumanRank(...racers) {
  let best = null;
  for (const r of racers) {
    if (!r || !r.finished || r.exploded) continue;
    const rank = Number(r.rank);
    if (Number.isFinite(rank) && rank > 0 && (best == null || rank < best)) best = rank;
  }
  return best;
}

function humanBuildForResult(state, descriptor, meta, key) {
  const buildId = key === 'p2' ? (meta.p2BuildId || descriptor.p2BuildId) : (meta.buildId || descriptor.buildId);
  const fromSave = buildId && Array.isArray(state.builds) ? state.builds.find((b) => b.id === buildId) : null;
  if (fromSave) return fromSave;
  return key === 'p2' ? (descriptor.p2Build || descriptor.p1Build) : descriptor.p1Build;
}

/** The fastest new #1 among one race's leaderboard results, or null. `runs` holds { newRecord, finishTime }. */
function fastestRecordTime(runs) {
  const times = runs.filter((r) => r && r.newRecord).map((r) => r.finishTime);
  return times.length ? Math.min(...times) : null;
}

/** Add a race's new map record to the outcome that Notoriety and the Gazette read. */
function withRecord(outcome, recordTime) {
  return recordTime && outcome.finished ? { ...outcome, newRecord: true, recordTime } : outcome;
}

function raceLogBase(career, { id, kind, cupId, mapId, classId, round = 0, paper = false, standings, outcome }) {
  const map = MAPS.find((m) => m.id === mapId);
  const delta = notorietyDelta(outcome);
  return {
    id,
    kind,
    cupId,
    mapId,
    mapName: (map && map.name) || '',
    classId: classId || 'STANDARD',
    month: career.month,
    day: career.day,
    yearOffset: career.yearOffset,
    weekday: weekdayIndex(career),
    round,
    paper,
    // Only a player win may name a player; a quit round's table can list one first.
    winnerName: winnerNameFromStandings(outcome.finished && outcome.rank === 1 ? standings : rivalStandings(standings)),
    others: rivalResults(standings),
    delta,
    ...outcome,
  };
}

function recordContestNotoriety(state, { contestId, cupId, mapId, classId, p1, p2, player2Active, standings, descriptor, meta, recordTime = null }) {
  const career = ensureCareer(state);
  const o1 = snapshotRacerOutcome(p1, { build: humanBuildForResult(state, descriptor, meta, 'p1'), axleBrokenEnd: p1 && p1.axleBrokenEnd });
  const o2 = player2Active ? snapshotRacerOutcome(p2, { build: humanBuildForResult(state, descriptor, meta, 'p2'), axleBrokenEnd: p2 && p2.axleBrokenEnd }) : null;
  const outcome = withRecord(combineHumanOutcomes([o1, o2]), recordTime);
  return pushContestLog(career, raceLogBase(career, {
    id: `contest:${contestId}`,
    kind: 'contest',
    cupId,
    mapId,
    classId,
    standings,
    outcome,
  }));
}

/** A new #1 set in a time trial: Notoriety now, a Gazette story later. */
function recordTimeTrialRecord(state, { raceId, mapId, runs }) {
  const recordTime = fastestRecordTime(runs);
  if (!recordTime) return false;
  return recordMapRecordToState(state, { id: `tt:${raceId}`, mapId, recordTime });
}

function quitOutcomeFromGarage(state, descriptor, meta, brokenParts) {
  const cars = [
    humanBuildForResult(state, descriptor, meta, 'p1'),
    descriptor && descriptor.player2Active ? humanBuildForResult(state, descriptor, meta, 'p2') : null,
  ].filter(Boolean);
  const dead = cars.some((build) => isVehicleDead(computeBuildStats(build)));
  const damaged = dead || Boolean(brokenParts && brokenParts.length);
  return { quit: true, finished: false, exploded: false, dead, damaged, rank: null };
}

function recordTournamentRoundNotoriety(state, { tournamentId, cupId, mapId, classId, round, p1, p2, player2Active, standings, descriptor, meta, paper = false, outcomeOverride = null, recordTime = null }) {
  const career = ensureCareer(state);
  let outcome = outcomeOverride;
  if (paper) {
    outcome = { quit: false, finished: false, exploded: false, dead: false, damaged: false, rank: null };
  } else if (!outcome) {
    const o1 = snapshotRacerOutcome(p1, { build: humanBuildForResult(state, descriptor, meta, 'p1'), axleBrokenEnd: p1 && p1.axleBrokenEnd });
    const o2 = player2Active ? snapshotRacerOutcome(p2, { build: humanBuildForResult(state, descriptor, meta, 'p2'), axleBrokenEnd: p2 && p2.axleBrokenEnd }) : null;
    outcome = withRecord(combineHumanOutcomes([o1, o2]), recordTime);
  }
  const entry = raceLogBase(career, {
    id: `tourn:${tournamentId}:${round}`,
    kind: 'tournament',
    cupId,
    mapId,
    classId,
    round,
    paper,
    standings,
    outcome,
  });
  if (paper) entry.delta = 0;
  return pushTournamentRound(career, entry, { id: tournamentId, cupId, classId });
}

function championFromTable(champTable) {
  const table = Array.isArray(champTable) ? champTable : [];
  const top = table[0];
  const playerWon = Boolean(top && top.isPlayer);
  return { championName: (top && (top.name || top.displayName)) || 'THE FIELD', playerWon };
}

/** Log a contest result for tomorrow's Morning Report. */
function logContestResultToState(state, { contestId, cupId, won, payout, forfeit, p1, p2 }) {
  const name = cupDisplayName(cupId);
  let ev;
  if (won) {
    ev = { title: 'CONTEST WON', text: `You won the ${name} contest${payout > 0 ? ` and took home $${Number(payout).toLocaleString()}` : ''}.` };
  } else if (forfeit || (isForfeitRacer(p1) && (!p2 || isForfeitRacer(p2)))) {
    ev = { title: 'CONTEST QUIT', text: `You quit the ${name} contest. No prize this time.` };
  } else {
    const rank = bestHumanRank(p1, p2);
    ev = rank
      ? { title: 'CONTEST LOST', text: `You finished ${formatOrdinal(rank)} in the ${name} contest. Only 1st place pays.` }
      : { title: 'CONTEST LOST', text: `You did not finish the ${name} contest. No prize this time.` };
  }
  return logCareerEvent(ensureCareer(state), { kind: 'contest', key: `contest:${contestId}`, ...ev });
}

/** Log a final tournament result for tomorrow's Morning Report. */
function logTournamentResultToState(state, { tournamentId, cupId, champTable, finalPayout }) {
  const name = cupDisplayName(cupId);
  const table = Array.isArray(champTable) ? champTable : [];
  let place = null;
  table.forEach((row, idx) => {
    if (row && row.isPlayer && (place == null || idx + 1 < place)) place = idx + 1;
  });
  const ev = place === 1
    ? { title: 'TOURNAMENT WON', text: `You won the ${name} tournament${finalPayout > 0 ? ` and took home $${Number(finalPayout).toLocaleString()}` : ''}!` }
    : {
        title: 'TOURNAMENT RESULT',
        text: place
          ? `You placed ${formatOrdinal(place)} overall in the ${name} tournament${finalPayout > 0 ? ` and earned $${Number(finalPayout).toLocaleString()}` : ''}.`
          : `The ${name} tournament is over.`,
      };
  return logCareerEvent(ensureCareer(state), { kind: 'tournament', key: `tourn:${tournamentId}`, ...ev });
}
import { replaySinglePlayerRace, auditLiveServerRaceSliced, stampTrackDigest } from './replay-verifier.mjs';

/** Restore soft-lock TT part damage; returns true if state mutated. */
function applySoftLockTtRestoreToState(state) {
  const career = ensureCareer(state);
  if (!career.softLocked || !career.ttBreakSnapshot) return false;
  restoreTtBreakSnapshot(state, career.ttBreakSnapshot);
  career.ttBreakSnapshot = null;
  return true;
}

/** True when every human racer quit/forfeited/disconnected (or the whole run was forfeited). */
function humansForfeited({ forfeit = false, reason = null, p1 = null, p2 = null, player2Active = false } = {}) {
  if (forfeit || reason === 'FORFEIT') return true;
  return isForfeitRacer(p1) && (!player2Active || isForfeitRacer(p2));
}

/**
 * Contest/Tournament end (win, finish, quit, forfeit, disconnect) → clock to 9:00 PM.
 * Forward-only: never rolls the day if it is already 9 PM or later. Returns true if changed.
 */
function applyRaceEndClockToState(state, userId) {
  return Boolean(advanceCareerClockToOnState(state, RACE_END_HOUR, 0, { userId, ticketRaceHold: true }));
}
import {
  ensureMapRivalsSeeded as ensureMapRivalsSeededShared,
  getBoardForMap as getBoardForMapShared,
  recordServerRaceLeaderboardEntry,
  isNewMapRecord,
  LEADERBOARD_PHYSICS_VERSION,
} from './leaderboard-service.mjs';
import { loadServerTrack } from './track-loader.mjs';
import {
  enqueueDigipogRewardUnlocked,
  dispatchDigipogReward,
  getDigipogRewardStatus,
} from './digipog-reward-service.mjs';

/** Race pool for a tournament session, or null for legacy (non-POI) tournaments. */
function racePoolForMeta(state, meta) {
  if (!meta || !meta.racePool) return null;
  return getRacePool(state, {
    homeBuildIds: Array.isArray(meta.racePool.homeBuildIds) ? meta.racePool.homeBuildIds : null,
    homeBuildId: meta.racePool.homeBuildId ?? null,
    includeTow: Boolean(meta.racePool.includeTow),
  });
}

/**
 * Split-screen Player 2 must race a different, race-ready vehicle picked explicitly.
 * Returns { ok: true, build } or a settlement-style error.
 */
function resolvePlayer2Build(state, activeBuild, player2BuildIdx) {
  const idx = Number.isInteger(player2BuildIdx) ? player2BuildIdx : parseInt(player2BuildIdx, 10);
  const build = Number.isInteger(idx) && idx >= 0 ? state.builds[idx] : null;
  const stats = build ? computeBuildStats(build) : null;
  if (!build || build.listedForSale || !stats || !stats.isRaceReady) {
    return { ok: false, status: 400, code: 'BUILD_NOT_READY', error: 'Player 2 build is not race-ready.' };
  }
  if (activeBuild && build.id === activeBuild.id) {
    return { ok: false, status: 400, code: 'SAME_VEHICLE', error: 'Player 2 must pick a different vehicle than Player 1.' };
  }
  return { ok: true, build };
}

/**
 * Race inventory check for a Time Trial / Contest / Tournament start. From a track POI
 * (fromWorld) every racing car must be in the pool: the cars driven there, their bed and
 * trailer cargo, and the Pit Girl Tow. Elsewhere no racing car may be loaded as cargo.
 * Returns { ok: true, racePool } (racePool null off-POI) or a settlement-style error.
 */
function resolveStartRacePool(state, { fromWorld = false, homeBuildIds = null, homeBuildId = null }, builds) {
  const knownId = (id) => typeof id === 'string' && state.builds.some((b) => b && b.id === id);
  const racing = builds.filter(Boolean);
  if (!fromWorld) {
    if (racing.some((b) => b.stowedIn)) {
      return { ok: false, status: 400, code: 'BUILD_STOWED', error: 'That vehicle is loaded as cargo. Unload it first.' };
    }
    return { ok: true, racePool: null };
  }
  const racePool = {
    homeBuildIds: Array.from(new Set([
      ...(Array.isArray(homeBuildIds) ? homeBuildIds : []),
      homeBuildId,
    ].filter(knownId))).slice(0, 2),
    includeTow: true,
  };
  const pool = getRacePool(state, racePool);
  if (racing.some((b) => !pool.buildIds.has(b.id))) {
    return {
      ok: false,
      status: 400,
      code: 'BUILD_NOT_IN_POOL',
      error: 'That vehicle is not here. Race a car you drove, or one in its cargo, trailer, or the Pit Girl Tow.',
    };
  }
  return { ok: true, racePool };
}

/** The human cars of a race: Player 1's, plus Player 2's in split screen (same owner, own build). */
function humanRaceCars(descriptor, meta) {
  const cars = [{ playerNum: 1, key: 'p1', build: descriptor.p1Build, buildId: meta.buildId }];
  if (descriptor.player2Active && descriptor.p2Build) {
    cars.push({ playerNum: 2, key: 'p2', build: descriptor.p2Build, buildId: meta.p2BuildId || descriptor.p2Build.id });
  }
  return cars;
}

/** Uids of every part installed on a race's starting build: the only ones that race can break. */
function installedPartUids(build) {
  return new Set(Object.values(build?.parts || {}).flat().map((p) => p && p.uid).filter(Boolean));
}

/** Tags a split-screen result entry with its player, so the results can say whose part it was. */
function tagPlayer(descriptor, car, entry) {
  return descriptor.player2Active ? { ...entry, playerNum: car.playerNum } : entry;
}

/**
 * Keep the damage of a race on every human car, however it ended (finish, wreck, OOB or forfeit).
 * `priorUids` were committed mid-race; `results.p1` / `results.p2` carry the final brokenPartUids,
 * and pitRepairedUids: parts that broke and were then fixed on a pit strip, so they end up whole.
 * Results are server-verified; a client can never report a repair itself.
 */
function applyRaceBreaksToState(state, descriptor, meta, priorUids, results = {}) {
  const brokenParts = [];
  let changed = false;
  for (const car of humanRaceCars(descriptor, meta)) {
    if (!car.buildId) continue;
    const valid = installedPartUids(car.build);
    const repaired = new Set((results[car.key]?.pitRepairedUids || []).filter((uid) => valid.has(uid)));
    // Only undo damage this race committed.
    const undo = (Array.isArray(priorUids) ? priorUids : []).filter((uid) => repaired.has(uid));
    if (undo.length > 0 && mendPartUidsInState(state, car.buildId, undo)) changed = true;
    const uids = Array.from(new Set([
      ...(Array.isArray(priorUids) ? priorUids : []),
      ...(Array.isArray(results[car.key]?.brokenPartUids) ? results[car.key].brokenPartUids : []),
    ])).filter((uid) => valid.has(uid) && !repaired.has(uid));
    if (uids.length === 0) continue;
    const res = applyBrokenPartUidsToState(state, car.buildId, uids);
    brokenParts.push(...res.brokenParts.map((bp) => tagPlayer(descriptor, car, bp)));
    if (res.changed) changed = true;
  }
  return { brokenParts, changed };
}

/** Put a player's car, as it is in the save now, into a race descriptor. Mutates `descriptor` and `meta`. */
function refreshDescriptorCar(state, descriptor, meta, side, build) {
  const detached = detachRaceExtras(build, state);
  const raceInventory = meta.racePool ? parkRaceInventory(state, meta.racePool) : (descriptor.raceInventory || null);
  descriptor[`${side}Build`] = detached.raceBuild || JSON.parse(JSON.stringify(build));
  descriptor[`${side}Extras`] = detached.extras;
  descriptor[`${side}CargoWeightLbs`] = 0;
  descriptor[`${side}StartIntegrity`] = resolveStartIntegrity(meta.startIntegrityByBuild, build.id);
  descriptor.extras = buildRaceExtrasStash(descriptor.p1Extras || [], descriptor.p2Extras || [], raceInventory);
  descriptor.raceInventory = raceInventory;
  meta.extras = descriptor.extras;
}

/** A fresh stop in the temporary garage, kept in the next round's session until it is finished. */
function openPitStop() {
  return { open: true, questionsLeft: PIT_STOP_QUESTIONS };
}

/** The tournament round waiting to start, with its pit stop. */
async function loadPitStopRow(db, userId, tournamentId) {
  const row = tournamentId && await db.get(
    `SELECT round, descriptor_json, meta_json
     FROM race_sessions
     WHERE user_id = ? AND mode = 'TOURNAMENT' AND race_id = ? AND status = 'STARTED'
     ORDER BY round DESC LIMIT 1`,
    [userId, tournamentId]
  );
  const meta = row ? safeJsonParse(row.meta_json, {}) : null;
  return meta && meta.pitStop ? { row, meta, pitStop: meta.pitStop } : null;
}

const PIT_STOP_CLOSED = Object.freeze({
  ok: false, status: 409, code: 'PIT_STOP_CLOSED', error: 'The pit stop is over.',
});

/** An open pit stop for garage work: `{ ok, pitStop: { tournamentId, racePool, questionsLeft } }`. */
export async function getOpenPitStop(db, { userId, tournamentId }) {
  const found = await loadPitStopRow(db, userId, tournamentId);
  if (!found || !found.pitStop.open || found.pitStop.questionsLeft <= 0) return PIT_STOP_CLOSED;
  return {
    ok: true,
    pitStop: { tournamentId, racePool: found.meta.racePool || null, questionsLeft: found.pitStop.questionsLeft },
  };
}

/** Count one answered question against the pit stop, right or wrong. */
export async function spendPitStopQuestion(db, { userId, tournamentId }) {
  return withUserLock(userId, async () => {
    const found = await loadPitStopRow(db, userId, tournamentId);
    if (!found || !found.pitStop.open || found.pitStop.questionsLeft <= 0) return PIT_STOP_CLOSED;
    found.pitStop.questionsLeft -= 1;
    await db.run(
      `UPDATE race_sessions SET meta_json = ?, updated_at = CURRENT_TIMESTAMP
       WHERE user_id = ? AND mode = 'TOURNAMENT' AND race_id = ? AND round = ?`,
      [JSON.stringify(found.meta), userId, tournamentId, found.row.round]
    );
    return { ok: true, questionsLeft: found.pitStop.questionsLeft };
  });
}

/**
 * End the pit stop: Pit Girl fixes 1 broken part on each human car, then the next round's
 * descriptor takes the cars as they now are. Calling it again returns the same result.
 */
export async function finishTournamentPitStop(db, { userId, tournamentId }) {
  return withUserLock(userId, async () => {
    const found = await loadPitStopRow(db, userId, tournamentId);
    if (!found) {
      return { ok: false, status: 400, code: 'SESSION_MISSING', error: 'No pit stop in progress.' };
    }
    const { row, meta, pitStop } = found;
    const descriptor = safeJsonParse(row.descriptor_json, {});
    let player = await loadPlayerStateUnlocked(db, userId);
    if (pitStop.open) {
      const repairedParts = [];
      for (const car of humanRaceCars(descriptor, meta)) {
        const build = player.builds.find((b) => b.id === car.buildId);
        if (!build) continue;
        const { repairedPart } = applyPitGirlRepairToState(player, build.id);
        if (repairedPart) repairedParts.push(tagPlayer(descriptor, car, repairedPart));
        refreshDescriptorCar(player, descriptor, meta, car.key, build);
      }
      meta.pitStop = { ...pitStop, open: false, repairedParts };
      await withDbTransaction(db, async () => {
        player = await savePlayerStateUnlocked(db, userId, player);
        await db.run(
          `UPDATE race_sessions SET descriptor_json = ?, meta_json = ?, updated_at = CURRENT_TIMESTAMP
           WHERE user_id = ? AND mode = 'TOURNAMENT' AND race_id = ? AND round = ?`,
          [JSON.stringify(descriptor), JSON.stringify(meta), userId, tournamentId, row.round]
        );
      });
    }
    return {
      ok: true,
      status: 200,
      data: {
        ok: true,
        round: row.round,
        pitGirlRepairedParts: meta.pitStop.repairedParts || [],
        nextDescriptor: descriptor,
        player,
      },
    };
  });
}

// Per-DB connection transaction queue to prevent nested BEGIN IMMEDIATE errors on SQLite
const dbTxQueues = new WeakMap();

export async function withDbTransaction(db, fn) {
  const prev = dbTxQueues.get(db) || Promise.resolve();
  let release;
  const current = new Promise((resolve) => {
    release = resolve;
  });
  const chained = prev.then(() => current);
  dbTxQueues.set(db, chained);

  await prev;
  try {
    await db.run('BEGIN IMMEDIATE');
    try {
      const result = await fn();
      await db.run('COMMIT');
      return result;
    } catch (err) {
      try {
        await db.run('ROLLBACK');
      } catch {
        // ignore rollback error if transaction already aborted
      }
      throw err;
    }
  } finally {
    release();
    if (dbTxQueues.get(db) === chained) {
      dbTxQueues.delete(db);
    }
  }
}

function randomSeed32() {
  return crypto.randomBytes(4).readUInt32BE(0) || 1;
}

function makeCorrelationId() {
  return crypto.randomBytes(6).toString('hex');
}

export function computeInputDigest({ p1Inputs, p2Inputs, forfeit }) {
  const canonical = JSON.stringify({
    p1: Array.isArray(p1Inputs) ? p1Inputs : [],
    p2: Array.isArray(p2Inputs) ? p2Inputs : [],
    forfeit: Boolean(forfeit),
  });
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

function computeBuildHash(build) {
  if (!build) return null;
  return crypto
    .createHash('sha256')
    .update(JSON.stringify(build))
    .digest('hex')
    .slice(0, 12);
}

export function logRaceEvent(event, fields = {}) {
  if (process.env.SILENCE_RACE_AUDIT_LOGS === '1') return;
  const payload = {
    ts: new Date().toISOString(),
    event,
    ...fields,
  };
  try {
    console.log(`[RaceAudit] ${JSON.stringify(payload)}`);
  } catch {
    // ignore logging failure
  }
}

/**
 * Secondary anti-cheat audit of a live race against the inputs the server applied.
 *
 * Log-only by default: the verdict is written to the race log after the fact and never touches
 * the result. Set RACE_AUDIT_ENFORCE=1 to wait for the audit and withhold gross mismatches.
 * Returns { verdict, rejection }; rejection is a ready-made response, or null when the result stands.
 */
async function auditLiveResult({ descriptor, serverInputLog, terminalResult, logFields, withheldMessage }) {
  if (!serverInputLog) return { verdict: 'AUDIT_SKIPPED_NO_LOG', rejection: null };
  const enforce = process.env.RACE_AUDIT_ENFORCE === '1';
  const audit = auditLiveServerRaceSliced({ descriptor, serverInputLog, liveTerminal: terminalResult })
    .then((res) => {
      logRaceEvent(res.ok ? 'race.audit' : (enforce ? 'race.audit_reject' : 'race.audit_would_reject'), {
        ...logFields,
        verdict: res.verdict,
        code: res.code,
        error: res.error || res.reason,
        wallMs: res.cpuMs,
      });
      return res;
    });
  if (!enforce) {
    audit.catch((err) => console.warn('[Audit] Log-only audit failed:', err?.message || err));
    return { verdict: 'AUDIT_LOG_ONLY', rejection: null };
  }
  const res = await audit;
  return {
    verdict: res.verdict,
    rejection: res.ok
      ? null
      : {
          ok: false,
          status: 400,
          code: res.code || 'AUDIT_GROSS_MISMATCH',
          error: res.error || withheldMessage,
        },
  };
}

/** Single shared leaderboard — weather variants removed; lighting is time-of-day. */
function normalizeLeaderboardWeather(_weather, _isWet = false) {
  return 'clear';
}

/** Career race weather from today's forecast. Rain, storms, snow, and snow storms load the mud overlay. */
function careerRaceWeather(career) {
  const weather = forecastWeatherId(career);
  return { isRain: weather === 'rain' || weather === 'storm', weather };
}

function safeJsonParse(str, fallback = null) {
  try {
    return JSON.parse(str);
  } catch {
    return fallback;
  }
}

function sanitizeClientRequestId(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().slice(0, 64);
  return trimmed.length > 0 ? trimmed : null;
}

// ---------------------------------------------------------------------------
// Start Sessions (Durable + Idempotent via optional clientRequestId)
// ---------------------------------------------------------------------------

export async function startTimeTrialSession(db, {
  userId,
  mapId,
  weather: _rawWeather, // ignored: weather comes from the career forecast
  player2Active = false,
  player2BuildIdx = null,
  clientRequestId = null,
  compatHash = null,
  fromWorld = false,
  homeBuildIds = null,
}) {
  const correlationId = makeCorrelationId();
  const mapDef = MAPS.find((m) => m.id === mapId);
  if (!mapDef) {
    return { ok: false, status: 400, code: 'UNKNOWN_MAP', error: 'Unknown mapId' };
  }
  // A stale cached page runs different rules: refuse before anything is charged.
  const compatErr = checkSimCompat({ clientCompat: compatHash });
  if (compatErr) return compatErr;
  const reqId = sanitizeClientRequestId(clientRequestId);

  return withUserLock(userId, async () => {
    if (reqId) {
      const existing = await db.get(
        'SELECT race_id, descriptor_json FROM race_sessions WHERE user_id = ? AND mode = ? AND client_request_id = ?',
        [userId, 'TIME_TRIAL', reqId]
      );
      if (existing) {
        const descriptor = safeJsonParse(existing.descriptor_json, {});
        const player = await loadPlayerStateUnlocked(db, userId);
        return {
          ok: true,
          status: 200,
          data: {
            raceId: existing.race_id,
            seed: descriptor.seed,
            mapId: descriptor.mapId,
            weather: descriptor.weather,
            isRain: Boolean(descriptor.isRain),
            descriptor,
            player,
            idempotentReplay: true,
          },
        };
      }
    }

    const state = await loadPlayerStateUnlocked(db, userId);
    const careerGate = assertCareerAction(state.career, 'timeTrial');
    if (!careerGate.ok) {
      return {
        ok: false,
        status: careerGate.status || 400,
        code: careerGate.code || 'CAREER_BLOCKED',
        error: careerGate.error,
      };
    }

    const activeBuild = state.builds[state.activeBuildIdx] || state.builds[0];
    const stats = activeBuild ? computeBuildStats(activeBuild) : null;
    if (!activeBuild || !stats || !stats.isRaceReady) {
      return { ok: false, status: 400, code: 'BUILD_NOT_READY', error: 'Active build is not race-ready.' };
    }

    const p2On = Boolean(player2Active);
    let p2Build = null;
    if (p2On) {
      const p2Res = resolvePlayer2Build(state, activeBuild, player2BuildIdx);
      if (!p2Res.ok) return p2Res;
      p2Build = p2Res.build;
    }
    const poolRes = resolveStartRacePool(state, { fromWorld, homeBuildIds }, [activeBuild, p2Build]);
    if (!poolRes.ok) return poolRes;

    // Soft-lock: snapshot broken parts so TT damage is restored on finish/quit
    const career = ensureCareer(state);
    if (career.softLocked) {
      career.ttBreakSnapshot = captureTtBreakSnapshot(state);
      await savePlayerStateUnlocked(db, userId, state);
    }

    const raceId = crypto.randomBytes(12).toString('hex');
    const seed = randomSeed32();
    // Weather follows the career day's forecast (client request is ignored); boards stay shared.
    const { isRain, weather } = careerRaceWeather(state.career);

    const descriptor = buildRaceDescriptor({
      mode: 'TIME_TRIAL',
      raceId,
      round: 0,
      mapId: mapDef.id,
      weather,
      isRain,
      totalLaps: mapDef.laps || 3,
      includeAI: false,
      classId: 'STANDARD',
      seed,
      player2Active: p2On,
      p1Build: activeBuild,
      p2Build,
      cargoState: state,
    });
    stampTrackDigest(descriptor);

    const meta = {
      buildId: activeBuild.id,
      p2BuildId: p2Build ? p2Build.id : null,
      startedAt: Date.now(),
      extras: descriptor.extras || null,
    };

    await withDbTransaction(db, async () => {
      await db.run(
        `INSERT INTO race_sessions (user_id, mode, race_id, round, status, client_request_id, descriptor_json, meta_json, committed_break_uids_json)
         VALUES (?, 'TIME_TRIAL', ?, 0, 'STARTED', ?, ?, ?, '[]')`,
        [userId, raceId, reqId, JSON.stringify(descriptor), JSON.stringify(meta)]
      );
    });

    const track = loadServerTrack(mapDef, isRain, weather);
    logRaceEvent('race.start', {
      correlationId,
      userId,
      mode: 'TIME_TRIAL',
      raceId,
      round: 0,
      version: SIM_PROTOCOL_VERSION,
      mapId: mapDef.id,
      weather,
      isRain,
      totalLaps: descriptor.totalLaps,
      seed,
      player2Active: p2On,
      p1BuildHash: computeBuildHash(descriptor.p1Build),
      p2BuildHash: computeBuildHash(descriptor.p2Build),
      trackDigest: computeTrackBufferDigest(track)?.combined,
    });

    return {
      ok: true,
      status: 200,
      data: {
        raceId,
        seed,
        mapId: mapDef.id,
        weather,
        isRain,
        descriptor,
        player: state,
      },
    };
  });
}

/** Day and time limits that a teacher console start (`devStart`) may skip. The career soft-lock is not one. */
const CAREER_SCHEDULE_CODES = new Set(['CAREER_WEEKDAY', 'CAREER_EVENING', 'CAREER_NOON']);

export async function startTournamentSession(db, {
  userId,
  cupId = 'blue-square',
  classId = 'STANDARD',
  player2Active = false,
  player2BuildIdx = null,
  clientRequestId = null,
  fromWorld = false,
  homeBuildId = null,
  homeBuildIds = null,
  startIntegrityByBuild = null,
  compatHash = null,
  devStart = null,
}) {
  const correlationId = makeCorrelationId();
  const cup = getCupById(cupId);
  if (!cup) {
    return { ok: false, status: 400, code: 'UNKNOWN_CUP', error: 'Unknown cupId' };
  }
  const compatErr = checkSimCompat({ clientCompat: compatHash });
  if (compatErr) return compatErr;
  const cupClass = getCupClassById(classId);
  const reqId = sanitizeClientRequestId(clientRequestId);

  return withUserLock(userId, async () => {
    if (reqId) {
      const existing = await db.get(
        'SELECT race_id, descriptor_json, meta_json FROM race_sessions WHERE user_id = ? AND mode = ? AND round = 0 AND client_request_id = ?',
        [userId, 'TOURNAMENT', reqId]
      );
      if (existing) {
        const descriptor = safeJsonParse(existing.descriptor_json, {});
        const meta = safeJsonParse(existing.meta_json, {});
        const player = await loadPlayerStateUnlocked(db, userId);
        return {
          ok: true,
          status: 200,
          data: {
            tournamentId: existing.race_id,
            cupId: meta.cupId || cup.id,
            classId: descriptor.classId || cupClass.id,
            entryFee: meta.entryFee || 0,
            round: 0,
            seed: descriptor.seed,
            isRain: Boolean(descriptor.isRain),
            aiVehicleIds: descriptor.aiVehicleIds || [],
            descriptor,
            player,
            idempotentReplay: true,
          },
        };
      }
    }

    const state = await loadPlayerStateUnlocked(db, userId);
    const careerGate = assertCareerAction(state.career, 'tournament');
    if (!careerGate.ok && !(devStart && CAREER_SCHEDULE_CODES.has(careerGate.code))) {
      return {
        ok: false,
        status: careerGate.status || 400,
        code: careerGate.code || 'CAREER_BLOCKED',
        error: careerGate.error,
      };
    }

    const activeBuild = state.builds[state.activeBuildIdx] || state.builds[0];
    const stats = activeBuild ? computeBuildStats(activeBuild) : null;
    if (!activeBuild || !stats || !stats.isRaceReady) {
      return { ok: false, status: 400, code: 'BUILD_NOT_READY', error: 'Active build is not race-ready.' };
    }

    const p2On = Boolean(player2Active);
    let p2Build = null;
    if (p2On) {
      const p2Res = resolvePlayer2Build(state, activeBuild, player2BuildIdx);
      if (!p2Res.ok) return p2Res;
      p2Build = p2Res.build;
    }

    const poolRes = resolveStartRacePool(state, { fromWorld, homeBuildIds, homeBuildId }, [activeBuild, p2Build]);
    if (!poolRes.ok) return poolRes;
    const { racePool } = poolRes;

    const entryFee = getCupEntryFee(cup, cupClass.id);
    if (entryFee > 0 && state.money < entryFee) {
      return {
        ok: false,
        status: 400,
        code: 'INSUFFICIENT_FUNDS',
        error: `Not enough cash ($${entryFee} required, you have $${state.money}).`,
      };
    }

    // Integrity recorded when the player arrived at this track POI; every round resets to it.
    const poiIntegrity = sanitizeStartIntegrityMap(startIntegrityByBuild);
    const cupMaps = getMapsByCup(cup.id);
    const humanChassisIds = p2On
      ? [activeBuild.chassisId, (p2Build || activeBuild).chassisId]
      : [activeBuild.chassisId];
    const aiVehicles = selectBalancedAiVehicles(humanChassisIds, RACE_GRID_SIZE);
    const aiVehicleIds = aiVehicles.map((v) => v.id);

    const standings = [
      {
        id: VEHICLES[0].id,
        name: p2On ? `${activeBuild.name} (P1)` : activeBuild.name,
        isPlayer: true,
        playerNum: 1,
        points: 0,
      },
    ];
    if (p2On) {
      standings.push({
        id: PLAYER2_VEHICLE_ID,
        name: `${(p2Build || activeBuild).name} (P2)`,
        isPlayer: true,
        playerNum: 2,
        points: 0,
      });
    }
    for (const aiVeh of aiVehicles) {
      standings.push({
        id: aiVeh.id,
        name: aiVeh.name,
        isPlayer: false,
        playerNum: 0,
        points: 0,
      });
    }

    const tournamentId = crypto.randomBytes(12).toString('hex');
    const seed = randomSeed32();
    // Every round runs in the day's forecast weather.
    const { isRain, weather } = careerRaceWeather(state.career);
    const firstMap = cupMaps[0];

    const descriptor = buildRaceDescriptor({
      mode: 'TOURNAMENT',
      raceId: tournamentId,
      round: 0,
      mapId: firstMap.id,
      weather,
      isRain,
      totalLaps: getTournamentLaps(cup, firstMap),
      includeAI: true,
      classId: cupClass.id,
      seed,
      player2Active: p2On,
      p1Build: activeBuild,
      p2Build,
      aiVehicleIds,
      cargoState: state,
      startIntegrityByBuild: poiIntegrity,
      racePool,
    });
    stampTrackDigest(descriptor);

    const track = loadServerTrack(firstMap, isRain, weather);
    if (!track) {
      return { ok: false, status: 500, code: 'TRACK_LOAD_FAILED', error: 'Failed to load the tournament track.' };
    }

    const meta = {
      cupId: cup.id,
      classId: cupClass.id,
      entryFee,
      maps: cupMaps.map((m) => m.id),
      totalRounds: cupMaps.length,
      buildId: activeBuild.id,
      p2BuildId: p2Build ? p2Build.id : null,
      standings,
      startedAt: Date.now(),
      careerDay: dayIndex(ensureCareer(state)),
      extras: descriptor.extras || null,
      racePool,
      startIntegrityByBuild: poiIntegrity,
    };

    let savedPlayer = state;
    await withDbTransaction(db, async () => {
      advanceCareerClockToOnState(state, TOURNAMENT_FIRST_RACE_HOUR, 0, { userId, ticketRaceHold: true });
      bumpCareerStat(ensureCareer(state), 'tournamentsEntered', 1);
      if (entryFee > 0) {
        state.money = Math.max(0, Math.round(state.money - entryFee));
        recordLedger(ensureCareer(state), { kind: 'entry', amount: entryFee, label: 'ENTRY FEE' });
      }
      savedPlayer = await savePlayerStateUnlocked(db, userId, state);
      await db.run(
        `INSERT INTO race_sessions (user_id, mode, race_id, round, status, client_request_id, descriptor_json, meta_json, committed_break_uids_json)
         VALUES (?, 'TOURNAMENT', ?, 0, 'STARTED', ?, ?, ?, '[]')`,
        [userId, tournamentId, reqId, JSON.stringify(descriptor), JSON.stringify(meta)]
      );
    });

    logRaceEvent('race.start', {
      correlationId,
      userId,
      mode: 'TOURNAMENT',
      raceId: tournamentId,
      round: 0,
      version: SIM_PROTOCOL_VERSION,
      cupId: cup.id,
      classId: cupClass.id,
      entryFee,
      mapId: firstMap.id,
      isRain,
      totalLaps: descriptor.totalLaps,
      seed,
      player2Active: p2On,
      aiVehicleIds,
      p1BuildHash: computeBuildHash(descriptor.p1Build),
      p2BuildHash: computeBuildHash(descriptor.p2Build),
      trackDigest: computeTrackBufferDigest(track)?.combined,
    });

    return {
      ok: true,
      status: 200,
      data: {
        tournamentId,
        cupId: cup.id,
        classId: cupClass.id,
        entryFee,
        round: 0,
        seed,
        isRain,
        aiVehicleIds,
        descriptor,
        player: savedPlayer,
      },
    };
  });
}

export async function startContestSession(db, {
  userId,
  cupId = 'green-circle',
  classId = 'STANDARD',
  player2Active = false,
  player2BuildIdx = null,
  clientRequestId = null,
  startIntegrityByBuild = null,
  compatHash = null,
  fromWorld = false,
  homeBuildIds = null,
  devStart = null, // Teacher console start: { mapId } picks the map. Routes must check permission.
}) {
  const correlationId = makeCorrelationId();
  const cup = getCupById(cupId);
  if (!cup) {
    return { ok: false, status: 400, code: 'UNKNOWN_CUP', error: 'Unknown cupId' };
  }
  const compatErr = checkSimCompat({ clientCompat: compatHash });
  if (compatErr) return compatErr;
  const cupClass = getCupClassById(classId);
  const devMapId = (devStart && devStart.mapId) || null;
  const devMap = devMapId ? getMapsByCup(cup.id).find((m) => m.id === devMapId) : null;
  if (devMapId && !devMap) {
    return { ok: false, status: 400, code: 'UNKNOWN_MAP', error: 'That map is not in this cup.' };
  }
  const reqId = sanitizeClientRequestId(clientRequestId);

  return withUserLock(userId, async () => {
    if (reqId) {
      const existing = await db.get(
        'SELECT race_id, descriptor_json, meta_json FROM race_sessions WHERE user_id = ? AND mode = ? AND client_request_id = ?',
        [userId, 'CONTEST', reqId]
      );
      if (existing) {
        const descriptor = safeJsonParse(existing.descriptor_json, {});
        const meta = safeJsonParse(existing.meta_json, {});
        const player = await loadPlayerStateUnlocked(db, userId);
        return {
          ok: true,
          status: 200,
          data: {
            contestId: existing.race_id,
            cupId: meta.cupId || cup.id,
            classId: descriptor.classId || cupClass.id,
            mapId: descriptor.mapId,
            entryFee: meta.entryFee || 0,
            prize: meta.prize || 0,
            seed: descriptor.seed,
            weather: descriptor.weather,
            isRain: Boolean(descriptor.isRain),
            aiVehicleIds: descriptor.aiVehicleIds || [],
            descriptor,
            player,
            idempotentReplay: true,
          },
        };
      }
    }

    const state = await loadPlayerStateUnlocked(db, userId);
    const careerGate = assertCareerAction(state.career, 'contest');
    if (!careerGate.ok && !(devStart && CAREER_SCHEDULE_CODES.has(careerGate.code))) {
      return {
        ok: false,
        status: careerGate.status || 400,
        code: careerGate.code || 'CAREER_BLOCKED',
        error: careerGate.error,
      };
    }

    const activeBuild = state.builds[state.activeBuildIdx] || state.builds[0];
    const stats = activeBuild ? computeBuildStats(activeBuild) : null;
    if (!activeBuild || !stats || !stats.isRaceReady) {
      return { ok: false, status: 400, code: 'BUILD_NOT_READY', error: 'Active build is not race-ready.' };
    }

    const p2On = Boolean(player2Active);
    let p2Build = null;
    if (p2On) {
      const p2Res = resolvePlayer2Build(state, activeBuild, player2BuildIdx);
      if (!p2Res.ok) return p2Res;
      p2Build = p2Res.build;
    }
    const poolRes = resolveStartRacePool(state, { fromWorld, homeBuildIds }, [activeBuild, p2Build]);
    if (!poolRes.ok) return poolRes;
    const { racePool } = poolRes;

    const entryFee = getContestEntryFee(cup, cupClass.id);
    const prize = getContestPrize(cup, cupClass.id);
    if (entryFee > 0 && state.money < entryFee) {
      return {
        ok: false,
        status: 400,
        code: 'INSUFFICIENT_FUNDS',
        error: `Not enough cash ($${entryFee} required, you have $${state.money}).`,
      };
    }

    const cupMaps = getMapsByCup(cup.id);
    const mapIdx = contestMapIndex(state.career) % Math.max(1, cupMaps.length);
    const chosenMap = devMap || cupMaps[mapIdx] || cupMaps[0];
    const contestId = crypto.randomBytes(12).toString('hex');
    const seed = randomSeed32();
    // Weather follows the career day's forecast; lighting follows career clock (7:00 PM).
    const { isRain, weather } = careerRaceWeather(state.career);
    const track = loadServerTrack(chosenMap, isRain, weather);
    if (!track) {
      return { ok: false, status: 500, code: 'TRACK_LOAD_FAILED', error: 'Failed to load the contest track.' };
    }

    const descriptor = buildRaceDescriptor({
      mode: 'CONTEST',
      raceId: contestId,
      round: 0,
      mapId: chosenMap.id,
      weather,
      isRain,
      totalLaps: getTournamentLaps(cup, chosenMap),
      includeAI: true,
      classId: cupClass.id,
      seed,
      player2Active: p2On,
      p1Build: activeBuild,
      p2Build,
      cargoState: state,
      startIntegrityByBuild: sanitizeStartIntegrityMap(startIntegrityByBuild),
      racePool,
    });
    stampTrackDigest(descriptor);

    const meta = {
      cupId: cup.id,
      classId: cupClass.id,
      entryFee,
      prize,
      buildId: activeBuild.id,
      p2BuildId: p2Build ? p2Build.id : null,
      extras: descriptor.extras || null,
      racePool,
      startedAt: Date.now(),
      careerDay: dayIndex(ensureCareer(state)),
    };

    let savedPlayer = state;
    await withDbTransaction(db, async () => {
      advanceCareerClockToOnState(state, CONTEST_START_HOUR, 0, { userId, ticketRaceHold: true });
      bumpCareerStat(ensureCareer(state), 'contestsEntered', 1);
      if (entryFee > 0) {
        state.money = Math.max(0, Math.round(state.money - entryFee));
        recordLedger(ensureCareer(state), { kind: 'entry', amount: entryFee, label: 'ENTRY FEE' });
      }
      savedPlayer = await savePlayerStateUnlocked(db, userId, state);
      await db.run(
        `INSERT INTO race_sessions (user_id, mode, race_id, round, status, client_request_id, descriptor_json, meta_json, committed_break_uids_json)
         VALUES (?, 'CONTEST', ?, 0, 'STARTED', ?, ?, ?, '[]')`,
        [userId, contestId, reqId, JSON.stringify(descriptor), JSON.stringify(meta)]
      );
    });

    logRaceEvent('race.start', {
      correlationId,
      userId,
      mode: 'CONTEST',
      raceId: contestId,
      round: 0,
      version: SIM_PROTOCOL_VERSION,
      cupId: cup.id,
      classId: cupClass.id,
      entryFee,
      prize,
      mapId: chosenMap.id,
      weather,
      isRain,
      totalLaps: descriptor.totalLaps,
      seed,
      player2Active: p2On,
      aiVehicleIds: descriptor.aiVehicleIds,
      p1BuildHash: computeBuildHash(descriptor.p1Build),
      p2BuildHash: computeBuildHash(descriptor.p2Build),
      trackDigest: computeTrackBufferDigest(track)?.combined,
    });

    return {
      ok: true,
      status: 200,
      data: {
        contestId,
        cupId: cup.id,
        classId: cupClass.id,
        mapId: chosenMap.id,
        entryFee,
        prize,
        seed,
        weather,
        isRain,
        aiVehicleIds: descriptor.aiVehicleIds,
        descriptor,
        player: savedPlayer,
      },
    };
  });
}

// ---------------------------------------------------------------------------
// Failed Start Cancellation / Entry-Fee Refund
// ---------------------------------------------------------------------------

export async function cancelRaceSession(db, {
  userId,
  mode,
  raceId,
  round = 0,
}) {
  const normalizedMode = String(mode || '').toUpperCase();
  if (!['CONTEST', 'TOURNAMENT'].includes(normalizedMode)) {
    return { ok: false, status: 400, code: 'INVALID_CANCEL_MODE', error: 'Only Contest or Tournament entry fees can be canceled.' };
  }
  if (!raceId) {
    return { ok: false, status: 400, code: 'SESSION_MISSING', error: 'Missing raceId.' };
  }

  return withUserLock(userId, async () => {
    const existing = await db.get(
      `SELECT status, payout, balance_before, balance_after, response_json
       FROM race_settlement_receipts
       WHERE user_id = ? AND mode = ? AND race_id = ? AND round = ?`,
      [userId, `CANCELLED_${normalizedMode}`, raceId, round]
    );
    if (existing) {
      let response = null;
      try { response = JSON.parse(existing.response_json); } catch {}
      return {
        ok: true,
        status: 200,
        data: response || {
          canceled: true,
          refunded: existing.payout,
          playerMoney: existing.balance_after,
          alreadyRefunded: true,
        },
      };
    }

    const sess = await db.get(
      `SELECT status, meta_json FROM race_sessions
       WHERE user_id = ? AND mode = ? AND race_id = ? AND round = ?`,
      [userId, normalizedMode, raceId, round]
    );
    if (!sess) {
      return { ok: false, status: 404, code: 'SESSION_MISSING', error: 'Race session not found.' };
    }
    if (sess.status === 'SETTLED') {
      return { ok: false, status: 409, code: 'RACE_ALREADY_SETTLED', error: 'A settled race cannot be refunded as a failed start.' };
    }
    if (sess.status === 'CANCELLED') {
      const player = await loadPlayerStateUnlocked(db, userId);
      return { ok: true, status: 200, data: { canceled: true, refunded: 0, player, alreadyRefunded: true } };
    }

    let meta = {};
    try { meta = JSON.parse(sess.meta_json || '{}'); } catch {}
    const entryFee = Math.max(0, Number(meta.entryFee) || 0);

    let savedPlayer = null;
    let balanceBefore = 0;
    let balanceAfter = 0;
    let responsePayload = null;
    let careerDayAdvance = null;
    await withDbTransaction(db, async () => {
      const state = await loadPlayerStateUnlocked(db, userId);
      balanceBefore = state.money;
      if (entryFee > 0) {
        state.money = Math.max(0, Math.round(state.money + entryFee));
        recordLedger(ensureCareer(state), { kind: 'entry', amount: -entryFee, label: 'ENTRY REFUND' });
      }
      // A failed start never happened: take back the Trophy Room entry count.
      bumpCareerStat(ensureCareer(state), normalizedMode === 'CONTEST' ? 'contestsEntered' : 'tournamentsEntered', -1);
      careerDayAdvance = null;
      savedPlayer = await savePlayerStateUnlocked(db, userId, state);
      balanceAfter = savedPlayer.money;

      responsePayload = {
        canceled: true,
        refunded: entryFee,
        receiptId: `cancel-${normalizedMode.toLowerCase()}:${raceId}:${round}`,
        raceId,
        mode: normalizedMode,
        round,
        careerDayAdvance,
        player: savedPlayer,
      };
      const digest = crypto.createHash('sha256')
        .update(`cancel:${normalizedMode}:${raceId}:${round}:${entryFee}`)
        .digest('hex');

      await db.run(
        `INSERT INTO race_settlement_receipts
           (user_id, mode, race_id, round, input_digest, status, payout, balance_before, balance_after, response_json)
         VALUES (?, ?, ?, ?, ?, 'CANCELLED', ?, ?, ?, ?)`,
        [userId, `CANCELLED_${normalizedMode}`, raceId, round, digest, entryFee, balanceBefore, balanceAfter, JSON.stringify(responsePayload)]
      );
      await db.run(
        `UPDATE race_sessions
         SET status = 'CANCELLED', updated_at = CURRENT_TIMESTAMP
         WHERE user_id = ? AND mode = ? AND race_id = ? AND round = ?`,
        [userId, normalizedMode, raceId, round]
      );
    });

    return { ok: true, status: 200, data: responsePayload };
  });
}

// ---------------------------------------------------------------------------
// Tournament Abandon (Morning Report log only — no refund, no session change)
// ---------------------------------------------------------------------------

export async function recordTournamentAbandon(db, { userId, tournamentId }) {
  if (!tournamentId || typeof tournamentId !== 'string') {
    return { ok: false, status: 400, code: 'SESSION_MISSING', error: 'Missing tournamentId.' };
  }
  return withUserLock(userId, async () => {
    const sessRow = await db.get(
      `SELECT meta_json FROM race_sessions
       WHERE user_id = ? AND mode = 'TOURNAMENT' AND race_id = ? AND status = 'STARTED'
       ORDER BY round DESC LIMIT 1`,
      [userId, tournamentId]
    );
    if (!sessRow) {
      return { ok: false, status: 404, code: 'SESSION_MISSING', error: 'No tournament in progress.' };
    }
    const meta = safeJsonParse(sessRow.meta_json, {});
    const state = await loadPlayerStateUnlocked(db, userId);
    const logged = logCareerEvent(ensureCareer(state), {
      kind: 'tournament',
      key: `tourn:${tournamentId}`,
      title: 'TOURNAMENT QUIT',
      text: `You quit the ${cupDisplayName(meta.cupId)} tournament. Your entry fee was not refunded.`,
    });
    const sessFull = await db.get(
      `SELECT round, descriptor_json FROM race_sessions
       WHERE user_id = ? AND mode = 'TOURNAMENT' AND race_id = ? AND status = 'STARTED'
       ORDER BY round DESC LIMIT 1`,
      [userId, tournamentId]
    );
    const descriptor = safeJsonParse(sessFull && sessFull.descriptor_json, {});
    const round = Number(sessFull && sessFull.round) || 0;
    const { brokenParts } = applyRaceBreaksToState(state, descriptor, meta, []);
    recordTournamentRoundNotoriety(state, {
      tournamentId,
      cupId: meta.cupId,
      mapId: descriptor.mapId || (Array.isArray(meta.maps) ? meta.maps[round] : ''),
      classId: descriptor.classId || meta.classId,
      round,
      standings: meta.standings,
      descriptor,
      meta,
      outcomeOverride: quitOutcomeFromGarage(state, descriptor, meta, brokenParts),
    });
    const totalRounds = Number(meta.totalRounds) || (Array.isArray(meta.maps) ? meta.maps.length : 6);
    for (let r = round + 1; r < totalRounds; r++) {
      recordTournamentRoundNotoriety(state, {
        tournamentId,
        cupId: meta.cupId,
        mapId: Array.isArray(meta.maps) ? meta.maps[r] : '',
        classId: descriptor.classId || meta.classId,
        round: r,
        standings: meta.standings,
        descriptor,
        meta,
        paper: true,
      });
    }
    finishTournamentLog(ensureCareer(state), championFromTable(meta.standings));
    applyRaceEndClockToState(state, userId);
    const player = await savePlayerStateUnlocked(db, userId, state);
    return { ok: true, status: 200, data: { logged, player } };
  });
}

// ---------------------------------------------------------------------------
// Quit Tournament (DNF for this and every remaining round, then final standings)
// ---------------------------------------------------------------------------

function seededRng(seedText) {
  let h = 2166136261;
  const s = String(seedText);
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  let a = h >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * One unplayed round decided on paper: every human is a DNF (0 PTS) and the rivals finish
 * in a seeded order that favours their form so far. Fully simulating a round costs seconds of
 * server CPU per round, so a quit never runs the physics for races nobody drives.
 */
export function paperRaceRound(standings, { seedText, roundsPlayed = 0 } = {}) {
  const rng = seededRng(seedText);
  const played = Math.max(0, Number(roundsPlayed) || 0);
  const maxPts = TOURNAMENT_POINTS[0] || 12;
  const rivals = standings
    .filter((e) => !e.isPlayer)
    .map((e) => {
      const form = played > 0 ? Math.min(1, (Number(e.points) || 0) / (played * maxPts)) : 0.5;
      return { id: e.id, score: form * 0.6 + rng() };
    })
    .sort((a, b) => b.score - a.score);
  const roundPoints = {};
  const result = [];
  rivals.forEach((r, idx) => {
    const pts = TOURNAMENT_POINTS[idx] || 0;
    roundPoints[r.id] = pts;
    result.push({ id: r.id, rank: idx + 1, roundPoints: pts, exploded: false, dnfReason: null });
  });
  for (const e of standings.filter((s) => s.isPlayer)) {
    roundPoints[e.id] = 0;
    result.push({ id: e.id, rank: result.length + 1, roundPoints: 0, exploded: true, dnfReason: DNF_REASONS.QUIT });
  }
  return { roundPoints, result };
}

export async function quitTournament(db, { userId, tournamentId, digipogDeps = null }) {
  if (!tournamentId || typeof tournamentId !== 'string') {
    return { ok: false, status: 400, code: 'SESSION_MISSING', error: 'Missing tournamentId.' };
  }
  const QUIT_MODE = 'TOURNAMENT_QUIT';
  return withUserLock(userId, async () => {
    const existing = await checkExistingReceipt(db, {
      userId,
      mode: QUIT_MODE,
      raceId: tournamentId,
      round: 0,
      inputDigest: 'quit',
    });
    if (existing) return existing;

    const sessRow = await db.get(
      `SELECT round, status, descriptor_json, meta_json, committed_break_uids_json
       FROM race_sessions
       WHERE user_id = ? AND mode = 'TOURNAMENT' AND race_id = ? AND status IN ('STARTED', 'FINISHING')
       ORDER BY round DESC LIMIT 1`,
      [userId, tournamentId]
    );
    if (!sessRow) {
      return { ok: false, status: 404, code: 'SESSION_MISSING', error: 'No tournament in progress.' };
    }

    const quitRound = Number(sessRow.round) || 0;
    const descriptor = safeJsonParse(sessRow.descriptor_json, {});
    const meta = safeJsonParse(sessRow.meta_json, {});
    const priorBreakUids = safeJsonParse(sessRow.committed_break_uids_json, []);
    const cup = getCupById(meta.cupId);
    const classId = descriptor.classId || meta.classId || 'STANDARD';
    const totalRounds = Number(meta.totalRounds) || (Array.isArray(meta.maps) ? meta.maps.length : 6);
    const lastRound = Math.max(quitRound, totalRounds - 1);

    const standingsMap = new Map(
      (Array.isArray(meta.standings) ? meta.standings : []).map((e) => [e.id, { ...e }])
    );
    const quitRounds = [];
    for (let r = quitRound; r <= lastRound; r++) {
      const current = Array.from(standingsMap.values());
      const paper = paperRaceRound(current, { seedText: `${tournamentId}:${r}`, roundsPlayed: r });
      for (const [id, pts] of Object.entries(paper.roundPoints)) {
        const entry = standingsMap.get(id);
        if (entry) entry.points = (Number(entry.points) || 0) + pts;
      }
      quitRounds.push({
        round: r,
        mapId: Array.isArray(meta.maps) ? meta.maps[r] || null : null,
        roundPoints: paper.roundPoints,
        roundStandings: paper.result,
      });
    }
    const champTable = Array.from(standingsMap.values()).sort((a, b) => b.points - a.points);
    const p1ChampRank = champTable.findIndex((e) => e.playerNum === 1 || (e.isPlayer && !e.playerNum)) + 1;
    const p2ChampRank = descriptor.player2Active ? champTable.findIndex((e) => e.playerNum === 2) + 1 : Infinity;
    const bestChampRank = Math.min(p1ChampRank || Infinity, p2ChampRank || Infinity);
    const playerWon = bestChampRank === 1;
    const finalPayout = Number.isFinite(bestChampRank) ? getTournamentPayout(cup, bestChampRank, classId) : 0;
    const receiptId = `tourn-quit:${tournamentId}`;

    let responsePayload = null;
    let pendingDigipogReward = null;
    let balanceBefore = 0;
    let balanceAfter = 0;
    try {
      await withDbTransaction(db, async () => {
        const state = await loadPlayerStateUnlocked(db, userId);
        balanceBefore = state.money;

        // Damage already committed during the quit round stays. No Pit Girl or spares: nobody raced.
        const { brokenParts } = applyRaceBreaksToState(state, descriptor, meta, priorBreakUids);

        let cupCleared = false;
        if (finalPayout > 0) {
          state.money = Math.max(0, Math.round(state.money + finalPayout));
          recordLedger(ensureCareer(state), { kind: 'winnings', amount: finalPayout, label: 'TOURNAMENT PAYOUT' });
        }
        if (playerWon) {
          bumpCareerStat(ensureCareer(state), 'tournamentsWon', 1);
          recordTournamentWin(ensureCareer(state), {
            cupId: (cup && cup.id) || meta.cupId,
            classId,
            payout: finalPayout,
          });
          cupCleared = Boolean(applyCupClearToState(state, (cup && cup.id) || meta.cupId, classId).changed);
          if (finalPayout > 0) {
            pendingDigipogReward = await enqueueDigipogRewardUnlocked(db, {
              userId,
              mode: 'TOURNAMENT',
              raceId: tournamentId,
              round: lastRound,
              receiptId,
              payout: finalPayout,
              ...(digipogDeps && digipogDeps.rewardPercent !== undefined ? { rewardPercent: digipogDeps.rewardPercent } : {}),
              ...(digipogDeps && digipogDeps.logFn ? { logFn: digipogDeps.logFn } : {}),
            });
          }
        }

        const racesLeft = lastRound - quitRound + 1;
        const placeText = Number.isFinite(bestChampRank) ? `${formatOrdinal(bestChampRank)} overall` : 'out of the running';
        logCareerEvent(ensureCareer(state), {
          kind: 'tournament',
          key: `tourn:${tournamentId}`,
          title: 'TOURNAMENT QUIT',
          text: `You quit the ${cupDisplayName(meta.cupId)} tournament with ${racesLeft} race${racesLeft === 1 ? '' : 's'} left and finished ${placeText}${finalPayout > 0 ? `, earning $${finalPayout.toLocaleString()}` : ''}.`,
        });
        const already = new Set(((ensureCareer(state).tournamentLog && ensureCareer(state).tournamentLog.rounds) || []).map((r) => r.round));
        for (const qr of quitRounds) {
          if (already.has(qr.round)) continue;
          const named = (qr.roundStandings || []).map((row) => {
            const entry = standingsMap.get(row.id) || {};
            return { ...row, name: entry.name || row.id, isPlayer: Boolean(entry.isPlayer), finished: !row.exploded };
          });
          recordTournamentRoundNotoriety(state, {
            tournamentId,
            cupId: meta.cupId,
            mapId: qr.mapId,
            classId,
            round: qr.round,
            standings: named,
            descriptor,
            meta,
            paper: qr.round !== quitRound,
            outcomeOverride: qr.round === quitRound
              ? quitOutcomeFromGarage(state, descriptor, meta, brokenParts)
              : undefined,
          });
        }
        finishTournamentLog(ensureCareer(state), championFromTable(champTable));
        applyRaceEndClockToState(state, userId);

        const savedPlayer = await savePlayerStateUnlocked(db, userId, state);
        balanceAfter = savedPlayer.money;

        responsePayload = {
          verified: true,
          quit: true,
          tournamentId,
          receiptId,
          isFinalRound: true,
          quitRound,
          totalRounds,
          quitRounds,
          champTable,
          finalPayout,
          digipogReward: pendingDigipogReward,
          cupCleared,
          brokenParts,
          player: savedPlayer,
        };

        const responseJson = JSON.stringify(responsePayload);
        await db.run(
          `INSERT INTO race_settlement_receipts
             (user_id, mode, race_id, round, input_digest, status, payout, balance_before, balance_after, response_json)
           VALUES (?, ?, ?, 0, 'quit', 'SETTLED', ?, ?, ?, ?)`,
          [userId, QUIT_MODE, tournamentId, finalPayout, balanceBefore, balanceAfter, responseJson]
        );
        // A stale round-finish for the quit round now meets ALREADY_SETTLED instead of paying twice.
        await db.run(
          `INSERT OR IGNORE INTO race_settlement_receipts
             (user_id, mode, race_id, round, input_digest, status, payout, balance_before, balance_after, response_json)
           VALUES (?, 'TOURNAMENT', ?, ?, 'quit', 'SETTLED', 0, ?, ?, ?)`,
          [userId, tournamentId, quitRound, balanceBefore, balanceAfter, responseJson]
        );
        await db.run(
          `UPDATE race_sessions
           SET status = 'SETTLED', updated_at = CURRENT_TIMESTAMP
           WHERE user_id = ? AND mode = 'TOURNAMENT' AND race_id = ? AND status IN ('STARTED', 'FINISHING')`,
          [userId, tournamentId]
        );
      });
    } catch (err) {
      logRaceEvent('race.error', {
        userId,
        mode: 'TOURNAMENT',
        raceId: tournamentId,
        round: quitRound,
        code: 'QUIT_FAILED',
        error: err && err.message ? err.message : String(err),
      });
      return { ok: false, status: 500, code: 'QUIT_FAILED', error: 'Failed to record the tournament quit. Please retry.' };
    }

    if (pendingDigipogReward && pendingDigipogReward.receiptId) {
      const resolvedReward = await dispatchDigipogReward(db, pendingDigipogReward.receiptId, digipogDeps || {});
      if (resolvedReward) responsePayload.digipogReward = resolvedReward;
    }

    logRaceEvent('race.quit', {
      userId,
      mode: 'TOURNAMENT',
      raceId: tournamentId,
      quitRound,
      totalRounds,
      bestChampRank: Number.isFinite(bestChampRank) ? bestChampRank : null,
      finalPayout,
      balanceBefore,
      balanceAfter,
    });
    return { ok: true, status: 200, data: responsePayload };
  });
}

// ---------------------------------------------------------------------------
// Immediate Wreck Breakage (Anti-Quit Persistence, Race-Safe & Session-Validated)
// ---------------------------------------------------------------------------

export async function commitRaceWreckDamage(db, {
  userId,
  mode,
  raceId,
  round = 0,
  brokenPartUids = [],
}) {
  if (!raceId) {
    return { ok: false, status: 400, code: 'SESSION_MISSING', error: 'Missing raceId.' };
  }
  const parsedRound = Number.isInteger(round) ? round : parseInt(round, 10) || 0;

  return withUserLock(userId, async () => {
    const sessRow = await db.get(
      'SELECT status, descriptor_json, meta_json, committed_break_uids_json FROM race_sessions WHERE user_id = ? AND mode = ? AND race_id = ? AND round = ?',
      [userId, mode, raceId, parsedRound]
    );
    if (!sessRow) {
      return { ok: false, status: 400, code: 'SESSION_MISSING', error: 'Invalid or expired race session.' };
    }
    if (sessRow.status === 'SETTLED') {
      const player = await loadPlayerStateUnlocked(db, userId);
      return { ok: true, status: 200, data: { brokenParts: [], player, alreadySettled: true } };
    }

    const descriptor = safeJsonParse(sessRow.descriptor_json, {});
    const meta = safeJsonParse(sessRow.meta_json, {});
    const uids = Array.isArray(brokenPartUids)
      ? brokenPartUids.filter((u) => typeof u === 'string' && u.length > 0)
      : [];
    if (uids.length === 0) {
      return { ok: true, status: 200, data: { brokenParts: [], player: null } };
    }

    // Only allow UIDs that were installed on a starting build snapshot (either split-screen car)
    const allowed = humanRaceCars(descriptor, meta).map((car) => installedPartUids(car.build));
    const validUids = uids.filter((u) => allowed.some((set) => set.has(u)));
    if (validUids.length === 0) {
      return { ok: true, status: 200, data: { brokenParts: [], player: null } };
    }

    const priorUids = safeJsonParse(sessRow.committed_break_uids_json, []);
    const mergedUids = Array.from(new Set([...(Array.isArray(priorUids) ? priorUids : []), ...validUids]));

    let brokenParts = [];
    let savedPlayer = null;
    await withDbTransaction(db, async () => {
      const state = await loadPlayerStateUnlocked(db, userId);
      const res = applyRaceBreaksToState(state, descriptor, meta, mergedUids);
      brokenParts = res.brokenParts;
      savedPlayer = res.changed ? await savePlayerStateUnlocked(db, userId, state) : state;
      await db.run(
        `UPDATE race_sessions
         SET committed_break_uids_json = ?, updated_at = CURRENT_TIMESTAMP
         WHERE user_id = ? AND mode = ? AND race_id = ? AND round = ?`,
        [JSON.stringify(mergedUids), userId, mode, raceId, parsedRound]
      );
    });

    return {
      ok: true,
      status: 200,
      data: { brokenParts, player: savedPlayer },
    };
  });
}

// ---------------------------------------------------------------------------
// Tournament Backup Build Selection
// ---------------------------------------------------------------------------

export async function selectTournamentBackupBuild(db, { userId, tournamentId, buildIdx, playerNum = 1 }) {
  if (!tournamentId) {
    return { ok: false, status: 400, code: 'SESSION_MISSING', error: 'Invalid or expired Tournament session.' };
  }

  return withUserLock(userId, async () => {
    const sessRow = await db.get(
      `SELECT round, descriptor_json, meta_json
       FROM race_sessions
       WHERE user_id = ? AND mode = 'TOURNAMENT' AND race_id = ? AND status = 'STARTED'
       ORDER BY round DESC LIMIT 1`,
      [userId, tournamentId]
    );
    if (!sessRow) {
      return { ok: false, status: 400, code: 'SESSION_MISSING', error: 'Invalid or expired Tournament session.' };
    }

    const parsedIdx = parseInt(buildIdx, 10);
    const state = await loadPlayerStateUnlocked(db, userId);
    if (!Number.isFinite(parsedIdx) || parsedIdx < 0 || parsedIdx >= state.builds.length) {
      return { ok: false, status: 400, code: 'INVALID_BUILD', error: 'Invalid build index.' };
    }

    const selectedBuild = state.builds[parsedIdx];
    const stats = selectedBuild ? computeBuildStats(selectedBuild) : null;
    if (!selectedBuild || selectedBuild.listedForSale || !stats || !stats.isRaceReady) {
      return { ok: false, status: 400, code: 'BUILD_NOT_READY', error: 'Selected backup build is not race-ready.' };
    }

    const descriptor = safeJsonParse(sessRow.descriptor_json, {});
    const meta = safeJsonParse(sessRow.meta_json, {});
    if (meta.pitStop && meta.pitStop.open) {
      return { ok: false, status: 409, code: 'PIT_STOP_OPEN', error: 'Finish the pit stop before choosing a backup vehicle.' };
    }
    const forP2 = Number(playerNum) === 2;
    if (forP2 && !descriptor.player2Active) {
      return { ok: false, status: 400, code: 'NO_PLAYER_2', error: 'This tournament has no Player 2.' };
    }
    const otherBuildId = forP2 ? meta.buildId : (descriptor.player2Active ? meta.p2BuildId : null);
    if (otherBuildId && selectedBuild.id === otherBuildId) {
      return { ok: false, status: 400, code: 'SAME_VEHICLE', error: 'Both players must race different vehicles.' };
    }
    const pool = racePoolForMeta(state, meta);
    if (!pool && selectedBuild.stowedIn) {
      return { ok: false, status: 400, code: 'BUILD_STOWED', error: 'That vehicle is loaded as cargo. Unload it first.' };
    }
    if (pool && !pool.buildIds.has(selectedBuild.id)) {
      return {
        ok: false,
        status: 400,
        code: 'BUILD_NOT_IN_POOL',
        error: 'That vehicle is not at the track.',
      };
    }
    const side = forP2 ? 'p2' : 'p1';
    const updatedDescriptor = { ...descriptor };
    refreshDescriptorCar(state, updatedDescriptor, meta, side, selectedBuild);
    if (forP2) meta.p2BuildId = selectedBuild.id;
    else meta.buildId = selectedBuild.id;

    let savedPlayer = state;
    await withDbTransaction(db, async () => {
      if (!forP2) state.activeBuildIdx = parsedIdx;
      savedPlayer = await savePlayerStateUnlocked(db, userId, state);
      await db.run(
        `UPDATE race_sessions
         SET descriptor_json = ?, meta_json = ?, committed_break_uids_json = '[]', updated_at = CURRENT_TIMESTAMP
         WHERE user_id = ? AND mode = 'TOURNAMENT' AND race_id = ? AND round = ?`,
        [JSON.stringify(updatedDescriptor), JSON.stringify(meta), userId, tournamentId, sessRow.round]
      );
    });

    return {
      ok: true,
      status: 200,
      data: {
        ok: true,
        round: sessRow.round,
        descriptor: updatedDescriptor,
        player: savedPlayer,
      },
    };
  });
}

// ---------------------------------------------------------------------------
// Shared Receipt Lookup Helper
// ---------------------------------------------------------------------------

async function checkExistingReceipt(db, { userId, mode, raceId, round, inputDigest }) {
  const receipt = await db.get(
    `SELECT input_digest, status, response_json
     FROM race_settlement_receipts
     WHERE user_id = ? AND mode = ? AND race_id = ? AND round = ?`,
    [userId, mode, raceId, round]
  );
  if (!receipt) return null;

  if (receipt.status === 'SETTLED') {
    if (receipt.input_digest !== inputDigest) {
      return {
        ok: false,
        status: 409,
        code: 'ALREADY_SETTLED',
        error: 'This race has already been settled with a different replay.',
      };
    }
    const stored = safeJsonParse(receipt.response_json, null);
    if (stored) {
      const liveReward = await getDigipogRewardStatus(db, {
        receiptId: stored.receiptId || null,
        userId,
        mode,
        raceId,
        round,
      });
      return {
        ok: true,
        status: 200,
        data: {
          ...stored,
          ...(liveReward ? { digipogReward: liveReward } : {}),
          idempotentReplay: true,
        },
      };
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Settle Time Trial Finish
// ---------------------------------------------------------------------------

export async function settleLiveTimeTrialFinish(db, {
  userId,
  playerName = 'PLAYER',
  raceId,
  terminalResult,
  serverInputLog = null,
  ensureMapRivalsSeeded = null,
  getBoardForMap = null,
  faultHook = null,
}) {
  const correlationId = makeCorrelationId();
  if (!raceId || !terminalResult || typeof terminalResult !== 'object') {
    return { ok: false, status: 400, code: 'INVALID_TERMINAL_RESULT', error: 'Missing trusted terminal race result.' };
  }

  const canonicalTerminal = JSON.stringify({
    raceId,
    round: 0,
    terminalTick: Number(terminalResult.terminalTick) || 0,
    raceTime: Number(terminalResult.raceTime) || 0,
    p1: terminalResult.p1 || null,
    p2: terminalResult.p2 || null,
  });
  const inputDigest = crypto.createHash('sha256').update(canonicalTerminal).digest('hex');

  return withUserLock(userId, async () => {
    const existing = await checkExistingReceipt(db, {
      userId,
      mode: 'LIVE_TIME_TRIAL',
      raceId,
      round: 0,
      inputDigest,
    });
    if (existing) return existing;

    const sessRow = await db.get(
      'SELECT status, descriptor_json, meta_json, committed_break_uids_json FROM race_sessions WHERE user_id = ? AND mode = ? AND race_id = ? AND round = 0',
      [userId, 'TIME_TRIAL', raceId]
    );
    if (!sessRow) {
      return { ok: false, status: 400, code: 'SESSION_MISSING', error: 'Invalid or expired Time Trial session.' };
    }

    const descriptor = safeJsonParse(sessRow.descriptor_json, {});
    if (String(descriptor.raceId) !== String(raceId)) {
      return { ok: false, status: 409, code: 'ROUND_MISMATCH', error: 'Terminal result does not match the race descriptor.' };
    }
    const meta = safeJsonParse(sessRow.meta_json, {});

    const audit = await auditLiveResult({
      descriptor,
      serverInputLog,
      terminalResult,
      logFields: { correlationId, userId, mode: 'LIVE_TIME_TRIAL', raceId, round: 0 },
      withheldMessage: 'Race result withheld by anti-cheat audit.',
    });
    if (audit.rejection) return audit.rejection;

    // First durability milestone: freeze the server-produced terminal state
    // before entering the economic transaction or notifying the client.
    try {
      await withDbTransaction(db, async () => {
        const terminalMeta = {
          ...meta,
          liveTerminal: terminalResult,
          liveTerminalDigest: inputDigest,
        };
        await db.run(
          `UPDATE race_sessions
           SET status = 'FINISHING', meta_json = ?, updated_at = CURRENT_TIMESTAMP
           WHERE user_id = ? AND mode = 'TIME_TRIAL' AND race_id = ? AND round = 0`,
          [JSON.stringify(terminalMeta), userId, raceId]
        );
      });
    } catch (err) {
      return {
        ok: false,
        status: 500,
        code: 'TERMINAL_PERSIST_FAILED',
        error: 'Failed to persist the server terminal result. Please retry.',
      };
    }

    const weather = normalizeLeaderboardWeather(descriptor.weather, Boolean(descriptor.isRain));
    const isWet = (weather === 'rain') ? 1 : 0;
    if (typeof ensureMapRivalsSeeded === 'function') {
      await ensureMapRivalsSeeded(descriptor.mapId, weather);
    } else if (typeof db.all === 'function') {
      await ensureMapRivalsSeededShared(db, descriptor.mapId, weather);
    }

    const p1 = terminalResult.p1 || {};
    const p2 = descriptor.player2Active ? (terminalResult.p2 || {}) : null;
    const buildNameBase = String(descriptor.p1Build?.name || 'CUSTOM 4X4').trim().slice(0, 26) || 'CUSTOM 4X4';
    const p2BuildNameBase = String((descriptor.p2Build || descriptor.p1Build)?.name || 'CUSTOM 4X4').trim().slice(0, 26) || 'CUSTOM 4X4';
    const safePlayerName = String(playerName || 'PLAYER').slice(0, 32);

    const replayPayload = serverInputLog
      ? {
          mode: 'TIME_TRIAL',
          raceId,
          round: 0,
          descriptor,
          serverInputLog,
          terminalTick: terminalResult.terminalTick,
          raceTime: terminalResult.raceTime,
        }
      : null;

    let responsePayload = null;
    let careerDayAdvance = null;
    let balanceBefore = 0;
    let balanceAfter = 0;

    try {
      await withDbTransaction(db, async () => {
        const state = await loadPlayerStateUnlocked(db, userId);
        balanceBefore = state.money;
        let stateChanged = false;

        const priorBreakUids = safeJsonParse(sessRow.committed_break_uids_json, []);
        const { brokenParts, changed: breaksChanged } = applyRaceBreaksToState(state, descriptor, meta, priorBreakUids, { p1, p2 });
        if (breaksChanged) stateChanged = true;

        const insertedIds = [];
        const boardRuns = [];
        const insertFinish = async (buildName, racer) => {
          if (!racer?.finished || racer.exploded || !(racer.finishTime > 0)) return;
          const rec = await recordServerRaceLeaderboardEntry(db, {
            mapId: descriptor.mapId,
            weather,
            isWet: Boolean(isWet),
            userId,
            playerName: safePlayerName,
            buildName,
            finishTime: Number(racer.finishTime),
            bestLapTime: racer.bestLapTime,
            totalLaps: descriptor.totalLaps || 3,
            replayPayload,
          });
          if (rec.insertedId) insertedIds.push(rec.insertedId);
          boardRuns.push({ newRecord: rec.newRecord, finishTime: Number(racer.finishTime) });
        };

        if (descriptor.player2Active) {
          // Split-screen P2 records count as Player 1's (same user, no P1/P2 tag).
          await insertFinish(buildNameBase, p1);
          await insertFinish(p2BuildNameBase, p2);
        } else {
          await insertFinish(buildNameBase, p1);
        }

        if (recordTimeTrialRecord(state, { raceId, mapId: descriptor.mapId, runs: boardRuns })) stateChanged = true;
        if (applySoftLockTtRestoreToState(state)) stateChanged = true;
        if (faultHook) await faultHook('before_save');
        const savedPlayer = stateChanged ? await savePlayerStateUnlocked(db, userId, state) : state;
        balanceAfter = savedPlayer.money;

        const board = typeof getBoardForMap === 'function'
          ? await getBoardForMap(descriptor.mapId, userId, weather)
          : (typeof db.all === 'function' ? await getBoardForMapShared(db, descriptor.mapId, userId, weather) : []);
        let bestRank = null;
        for (const id of insertedIds) {
          const idx = board.findIndex((e) => e.id === id);
          if (idx >= 0 && (bestRank == null || idx + 1 < bestRank)) bestRank = idx + 1;
        }

        if (faultHook) await faultHook('before_receipt');

        responsePayload = {
          verified: true,
          liveAuthority: true,
          raceId,
          round: 0,
          receiptId: `live-tt:${raceId}:0`,
          terminalTick: terminalResult.terminalTick,
          p1,
          p2,
          rank: bestRank,
          bestRank,
          insertedLeaderboardIds: insertedIds,
          weather,
          isWet: Boolean(isWet),
          board,
          brokenParts,
          auditVerdict: audit.verdict,
          facePlaceSales: { sold: [], soldBuilds: [], totalEarned: 0, remainingListed: 0 },
          careerDayAdvance,
          player: savedPlayer,
          authorityDigest: inputDigest,
        };

        await db.run(
          `INSERT INTO race_settlement_receipts
             (user_id, mode, race_id, round, input_digest, status, payout, balance_before, balance_after, response_json)
           VALUES (?, 'LIVE_TIME_TRIAL', ?, 0, ?, 'SETTLED', 0, ?, ?, ?)`,
          [userId, raceId, inputDigest, balanceBefore, balanceAfter, JSON.stringify(responsePayload)]
        );
        await db.run(
          `UPDATE race_sessions
           SET status = 'SETTLED', updated_at = CURRENT_TIMESTAMP
           WHERE user_id = ? AND mode = 'TIME_TRIAL' AND race_id = ? AND round = 0`,
          [userId, raceId]
        );
      });
    } catch (err) {
      logRaceEvent('race.error', {
        correlationId,
        userId,
        mode: 'LIVE_TIME_TRIAL',
        raceId,
        round: 0,
        code: 'SETTLEMENT_FAILED',
        error: err && err.message ? err.message : String(err),
      });
      return {
        ok: false,
        status: 500,
        code: 'SETTLEMENT_FAILED',
        error: 'Server result is saved but settlement failed. Please retry.',
      };
    }

    logRaceEvent('race.settle', {
      correlationId,
      userId,
      mode: 'LIVE_TIME_TRIAL',
      raceId,
      round: 0,
      receiptId: responsePayload.receiptId,
      terminalTick: terminalResult.terminalTick,
      payout: 0,
      balanceBefore,
      balanceAfter,
    });
    return { ok: true, status: 200, data: responsePayload };
  });
}

export async function settleTimeTrialFinish(db, {
  userId,
  playerName = 'PLAYER',
  raceId,
  p1Inputs,
  p2Inputs,
  checkpoints,
  forfeit = false,
  protocolVersion = null,
  compatHash = null,
  clientClaim = null,
  ensureMapRivalsSeeded,
  getBoardForMap,
  faultHook = null,
}) {
  const correlationId = makeCorrelationId();
  if (!raceId) {
    return { ok: false, status: 400, code: 'SESSION_MISSING', error: 'Invalid or expired Time Trial session.' };
  }
  const inputDigest = computeInputDigest({ p1Inputs, p2Inputs, forfeit });

  return withUserLock(userId, async () => {
    const existing = await checkExistingReceipt(db, {
      userId,
      mode: 'TIME_TRIAL',
      raceId,
      round: 0,
      inputDigest,
    });
    if (existing) return existing;

    const sessRow = await db.get(
      'SELECT status, descriptor_json, meta_json, committed_break_uids_json FROM race_sessions WHERE user_id = ? AND mode = ? AND race_id = ? AND round = 0',
      [userId, 'TIME_TRIAL', raceId]
    );
    if (!sessRow) {
      return { ok: false, status: 400, code: 'SESSION_MISSING', error: 'Invalid or expired Time Trial session.' };
    }

    const descriptor = safeJsonParse(sessRow.descriptor_json, {});
    const meta = safeJsonParse(sessRow.meta_json, {});
    const priorBreakUids = safeJsonParse(sessRow.committed_break_uids_json, []);

    const replay = replaySinglePlayerRace({
      descriptor,
      p1InputsRLE: p1Inputs,
      p2InputsRLE: p2Inputs,
      checkpoints,
      forfeit: Boolean(forfeit),
      protocolVersion,
      compatHash,
    });

    if (!replay.ok) {
      logRaceEvent('race.reject', {
        correlationId,
        userId,
        mode: 'TIME_TRIAL',
        raceId,
        round: 0,
        mapId: descriptor.mapId,
        weather: descriptor.weather,
        code: replay.code,
        error: replay.error,
        clientClaim: clientClaim || null,
        diagnostics: replay.diagnostics || null,
      });
      return {
        ok: false,
        status: 400,
        code: replay.code || 'INVALID_REPLAY',
        error: replay.error || 'Time Trial replay verification failed.',
        verified: false,
        diagnostics: replay.diagnostics || null,
      };
    }

    const weather = normalizeLeaderboardWeather(descriptor.weather, Boolean(descriptor.isRain));
    const isWetBool = weather === 'rain';
    const isWet = isWetBool ? 1 : 0;
    if (typeof ensureMapRivalsSeeded === 'function') {
      await ensureMapRivalsSeeded(descriptor.mapId, weather);
    }

    const buildNameBase = String(descriptor.p1Build?.name || 'CUSTOM 4X4').trim().slice(0, 26) || 'CUSTOM 4X4';
    const p2BuildNameBase = String((descriptor.p2Build || descriptor.p1Build)?.name || 'CUSTOM 4X4').trim().slice(0, 26) || 'CUSTOM 4X4';
    const safePlayerName = String(playerName || 'PLAYER').slice(0, 32);

    let responsePayload = null;
    let careerDayAdvance = null;
    let balanceBefore = 0;
    let balanceAfter = 0;

    try {
      await withDbTransaction(db, async () => {
        const state = await loadPlayerStateUnlocked(db, userId);
        balanceBefore = state.money;
        let stateChanged = false;

        const brk = applyRaceBreaksToState(state, descriptor, meta, priorBreakUids, replay);
        let brokenParts = brk.brokenParts;
        if (brk.changed) stateChanged = true;

        const insertedIds = [];
        const boardRuns = [];
        for (const r of [replay.p1, descriptor.player2Active ? replay.p2 : null]) {
          if (!r || !r.finished || r.exploded || !(r.finishTime > 0)) continue;
          boardRuns.push({ newRecord: await isNewMapRecord(db, descriptor.mapId, r.finishTime, weather), finishTime: r.finishTime });
        }
        if (descriptor.player2Active) {
          if (replay.p1.finished && !replay.p1.exploded && replay.p1.finishTime > 0) {
            const bestLap = Number.isFinite(replay.p1.bestLapTime) ? replay.p1.bestLapTime : replay.p1.finishTime / 3;
            const ins = await db.run(
              `INSERT INTO leaderboard_entries (map_id, user_id, player_name, build_name, total_time, best_lap, is_rival, is_wet, weather, physics_version)
               VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
              [descriptor.mapId, userId, safePlayerName, buildNameBase.slice(0, 32), replay.p1.finishTime, bestLap, isWet, weather, LEADERBOARD_PHYSICS_VERSION]
            );
            insertedIds.push(ins.lastID);
          }
          if (replay.p2 && replay.p2.finished && !replay.p2.exploded && replay.p2.finishTime > 0) {
            const bestLap = Number.isFinite(replay.p2.bestLapTime) ? replay.p2.bestLapTime : replay.p2.finishTime / 3;
            const ins = await db.run(
              `INSERT INTO leaderboard_entries (map_id, user_id, player_name, build_name, total_time, best_lap, is_rival, is_wet, weather, physics_version)
               VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
              [descriptor.mapId, userId, safePlayerName, p2BuildNameBase.slice(0, 32), replay.p2.finishTime, bestLap, isWet, weather, LEADERBOARD_PHYSICS_VERSION]
            );
            insertedIds.push(ins.lastID);
          }
        } else if (replay.p1.finished && !replay.p1.exploded && replay.p1.finishTime > 0) {
          const bestLap = Number.isFinite(replay.p1.bestLapTime) ? replay.p1.bestLapTime : replay.p1.finishTime / 3;
          const ins = await db.run(
            `INSERT INTO leaderboard_entries (map_id, user_id, player_name, build_name, total_time, best_lap, is_rival, is_wet, weather, physics_version)
             VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
            [descriptor.mapId, userId, safePlayerName, buildNameBase.slice(0, 32), replay.p1.finishTime, bestLap, isWet, weather, LEADERBOARD_PHYSICS_VERSION]
          );
          insertedIds.push(ins.lastID);
        }

        if (recordTimeTrialRecord(state, { raceId, mapId: descriptor.mapId, runs: boardRuns })) stateChanged = true;
        if (applySoftLockTtRestoreToState(state)) stateChanged = true;
        if (faultHook) await faultHook('before_save');
        const savedPlayer = stateChanged ? await savePlayerStateUnlocked(db, userId, state) : state;
        balanceAfter = savedPlayer.money;

        const board = typeof getBoardForMap === 'function'
          ? await getBoardForMap(descriptor.mapId, userId, weather)
          : [];
        let bestRank = null;
        for (const id of insertedIds) {
          const idx = board.findIndex((e) => e.id === id);
          if (idx >= 0 && (bestRank == null || idx + 1 < bestRank)) {
            bestRank = idx + 1;
          }
        }

        if (faultHook) await faultHook('before_receipt');

        responsePayload = {
          verified: true,
          raceId,
          round: 0,
          receiptId: `tt:${raceId}:0`,
          p1: replay.p1,
          p2: replay.p2,
          rank: bestRank,
          bestRank,
          insertedLeaderboardIds: insertedIds,
          weather,
          isWet: isWetBool,
          board,
          brokenParts,
          facePlaceSales: { sold: [], soldBuilds: [], totalEarned: 0, remainingListed: 0 },
          careerDayAdvance,
          player: savedPlayer,
          diagnostics: {
            replayTicks: replay.replayTicks,
            cpuMs: replay.diagnostics?.cpuMs,
            firstDiscrepancy: replay.diagnostics?.firstDiscrepancy || null,
          },
        };

        await db.run(
          `INSERT INTO race_settlement_receipts
             (user_id, mode, race_id, round, input_digest, status, payout, balance_before, balance_after, response_json)
           VALUES (?, 'TIME_TRIAL', ?, 0, ?, 'SETTLED', 0, ?, ?, ?)`,
          [userId, raceId, inputDigest, balanceBefore, balanceAfter, JSON.stringify(responsePayload)]
        );
        await db.run(
          `UPDATE race_sessions
           SET status = 'SETTLED', updated_at = CURRENT_TIMESTAMP
           WHERE user_id = ? AND mode = 'TIME_TRIAL' AND race_id = ? AND round = 0`,
          [userId, raceId]
        );
      });
    } catch (err) {
      logRaceEvent('race.error', {
        correlationId,
        userId,
        mode: 'TIME_TRIAL',
        raceId,
        round: 0,
        code: 'SETTLEMENT_FAILED',
        error: err && err.message ? err.message : String(err),
      });
      return {
        ok: false,
        status: 500,
        code: 'SETTLEMENT_FAILED',
        error: 'Failed to persist Time Trial result. Please retry.',
      };
    }


    logRaceEvent('race.settle', {
      correlationId,
      userId,
      mode: 'TIME_TRIAL',
      raceId,
      round: 0,
      receiptId: responsePayload.receiptId,
      mapId: descriptor.mapId,
      weather,
      replayTicks: replay.replayTicks,
      cpuMs: replay.diagnostics?.cpuMs,
      p1Finished: replay.p1.finished,
      p1Exploded: replay.p1.exploded,
      p1FinishTime: replay.p1.finishTime,
      rank: responsePayload.rank,
      insertedLeaderboardIds: responsePayload.insertedLeaderboardIds,
      balanceBefore,
      balanceAfter,
    });

    return { ok: true, status: 200, data: responsePayload };
  });
}

// ---------------------------------------------------------------------------
// Settle Tournament Round Finish
// ---------------------------------------------------------------------------

export async function settleLiveTournamentRoundFinish(db, {
  userId,
  playerName = 'PLAYER',
  tournamentId,
  round,
  terminalResult,
  serverInputLog = null,
  faultHook = null,
  digipogDeps = null,
}) {
  const correlationId = makeCorrelationId();
  const reqRound = parseInt(round, 10);
  if (!tournamentId || !Number.isInteger(reqRound) || reqRound < 0 || !terminalResult) {
    return { ok: false, status: 400, code: 'INVALID_TERMINAL_RESULT', error: 'Missing live tournament terminal result.' };
  }

  const canonical = JSON.stringify({
    tournamentId,
    round: reqRound,
    terminalTick: Number(terminalResult.terminalTick) || 0,
    raceTime: Number(terminalResult.raceTime) || 0,
    standings: terminalResult.standings || [],
  });
  const inputDigest = crypto.createHash('sha256').update(canonical).digest('hex');

  return withUserLock(userId, async () => {
    const existing = await checkExistingReceipt(db, {
      userId,
      mode: 'LIVE_TOURNAMENT',
      raceId: tournamentId,
      round: reqRound,
      inputDigest,
    });
    if (existing) return existing;

    const sessRow = await db.get(
      `SELECT status, descriptor_json, meta_json, committed_break_uids_json
       FROM race_sessions
       WHERE user_id = ? AND mode = 'TOURNAMENT' AND race_id = ? AND round = ?`,
      [userId, tournamentId, reqRound]
    );
    if (!sessRow) {
      return { ok: false, status: 400, code: 'SESSION_MISSING', error: 'Invalid or expired Tournament session.' };
    }
    if (sessRow.status === 'SETTLED' || sessRow.status === 'CANCELLED') {
      // e.g. the player quit the tournament while this round's room was still settling.
      return { ok: false, status: 409, code: 'ALREADY_SETTLED', error: 'This tournament round is already closed.' };
    }

    const descriptor = safeJsonParse(sessRow.descriptor_json, {});
    const meta = safeJsonParse(sessRow.meta_json, {});
    if (String(descriptor.raceId) !== String(tournamentId)) {
      return { ok: false, status: 409, code: 'ROUND_MISMATCH', error: 'Tournament terminal result does not match the descriptor.' };
    }

    const audit = await auditLiveResult({
      descriptor,
      serverInputLog,
      terminalResult,
      logFields: { correlationId, userId, mode: 'LIVE_TOURNAMENT', raceId: tournamentId, round: reqRound },
      withheldMessage: 'Tournament round result withheld by anti-cheat audit.',
    });
    if (audit.rejection) return audit.rejection;

    await withDbTransaction(db, async () => {
      await db.run(
        `UPDATE race_sessions
         SET status = 'FINISHING', meta_json = ?, updated_at = CURRENT_TIMESTAMP
         WHERE user_id = ? AND mode = 'TOURNAMENT' AND race_id = ? AND round = ?`,
        [JSON.stringify({ ...meta, liveTerminal: terminalResult, liveTerminalDigest: inputDigest }), userId, tournamentId, reqRound]
      );
    });

    const cup = getCupById(meta.cupId);
    const totalRounds = Number(meta.totalRounds) || (Array.isArray(meta.maps) ? meta.maps.length : 6);
    const isFinalRound = reqRound >= totalRounds - 1;
    const standingsCopy = (Array.isArray(meta.standings) ? meta.standings : []).map((e) => ({ ...e }));
    const standingsMap = new Map(standingsCopy.map((e) => [e.id, e]));
    const findStandingsEntry = (r) => {
      if (!r) return null;
      if (standingsMap.has(r.id)) return standingsMap.get(r.id);
      if (r.vehicleId && standingsMap.has(r.vehicleId)) return standingsMap.get(r.vehicleId);
      if (r.playerNum === 1 || r.id === 'P1') {
        return standingsCopy.find((e) => e.playerNum === 1 || e.id === VEHICLES[0].id || (e.isPlayer && !e.playerNum)) || null;
      }
      if (r.playerNum === 2 || r.id === 'P2') {
        return standingsCopy.find((e) => e.playerNum === 2 || e.id === PLAYER2_VEHICLE_ID) || null;
      }
      return null;
    };
    const roundPoints = {};

    const ordered = [...(terminalResult.standings || [])].sort((a, b) => (a.rank || 999) - (b.rank || 999));
    const enrichedRoundStandings = ordered.map((r, idx) => {
      const points = r.exploded ? 0 : (TOURNAMENT_POINTS[idx] || 0);
      const entry = findStandingsEntry(r);
      roundPoints[r.id] = points;
      if (entry) {
        roundPoints[entry.id] = points;
        entry.points = Number(entry.points || 0) + points;
        if (r.body) entry.body = r.body;
        if (r.color) entry.color = r.color;
        if (r.name && !entry.name) entry.name = r.name;
      }
      return {
        ...r,
        id: entry ? entry.id : r.id,
        racerId: r.id,
        name: r.name || (entry && entry.name) || r.id,
        playerNum: r.playerNum ?? (entry ? entry.playerNum : 0),
        isPlayer: Boolean(r.isPlayer || r.isHuman || (entry && entry.isPlayer)),
        rank: idx + 1,
        roundPoints: points,
        totalPoints: entry ? entry.points : points,
      };
    });
    const champTable = Array.from(standingsMap.values()).sort((a, b) => (b.points || 0) - (a.points || 0));

    const weather = normalizeLeaderboardWeather(descriptor.weather, Boolean(descriptor.isRain));
    const isWet = (weather === 'rain');
    const buildNameBase = String(descriptor.p1Build?.name || 'CUSTOM 4X4').trim().slice(0, 26) || 'CUSTOM 4X4';
    const p2BuildNameBase = String((descriptor.p2Build || descriptor.p1Build)?.name || 'CUSTOM 4X4').trim().slice(0, 26) || 'CUSTOM 4X4';
    const safePlayerName = String(playerName || 'PLAYER').slice(0, 32);
    const replayPayload = serverInputLog
      ? {
          mode: 'TOURNAMENT',
          raceId: tournamentId,
          round: reqRound,
          descriptor,
          serverInputLog,
          terminalTick: terminalResult.terminalTick,
          raceTime: terminalResult.raceTime,
        }
      : null;

    let responsePayload = null;
    let careerDayAdvance = null;
    let balanceBefore = 0;
    let balanceAfter = 0;
    let finalPayout = 0;
    let pendingDigipogReward = null;
    const liveTournReceiptId = `live-tourn:${tournamentId}:${reqRound}`;

    try {
      await withDbTransaction(db, async () => {
        const state = await loadPlayerStateUnlocked(db, userId);
        balanceBefore = state.money;
        let stateChanged = false;

        const priorBreakUids = safeJsonParse(sessRow.committed_break_uids_json, []);
        const brk = applyRaceBreaksToState(state, descriptor, meta, priorBreakUids, terminalResult);
        const { brokenParts } = brk;
        if (brk.changed) stateChanged = true;
        // Finish, DNF, or forfeit: the player gets a pit stop, then Pit Girl (finishTournamentPitStop).
        const pitStop = isFinalRound ? null : openPitStop();

        // Post clean human finish times from tournament rounds to the track+weather leaderboard & top-5 replays
        const boardRuns = [];
        if (terminalResult.p1?.finished && !terminalResult.p1?.exploded && terminalResult.p1?.finishTime > 0) {
          const rec = await recordServerRaceLeaderboardEntry(db, {
            mapId: descriptor.mapId,
            weather,
            isWet,
            userId,
            playerName: safePlayerName,
            buildName: buildNameBase,
            finishTime: Number(terminalResult.p1.finishTime),
            bestLapTime: terminalResult.p1.bestLapTime,
            totalLaps: descriptor.totalLaps || 3,
            replayPayload,
          });
          boardRuns.push({ newRecord: rec.newRecord, finishTime: Number(terminalResult.p1.finishTime) });
        }
        if (descriptor.player2Active && terminalResult.p2?.finished && !terminalResult.p2?.exploded && terminalResult.p2?.finishTime > 0) {
          const rec = await recordServerRaceLeaderboardEntry(db, {
            mapId: descriptor.mapId,
            weather,
            isWet,
            userId,
            playerName: safePlayerName,
            buildName: p2BuildNameBase,
            finishTime: Number(terminalResult.p2.finishTime),
            bestLapTime: terminalResult.p2.bestLapTime,
            totalLaps: descriptor.totalLaps || 3,
            replayPayload,
          });
          boardRuns.push({ newRecord: rec.newRecord, finishTime: Number(terminalResult.p2.finishTime) });
        }


        let nextSeed = null;
        let nextIsRain = false;
        let nextDescriptor = null;
        let cupCleared = false;

        if (isFinalRound) {
          const p1Entry = champTable.find((e) => e.playerNum === 1 || (e.isPlayer && !e.playerNum));
          const p1Rank = p1Entry ? champTable.indexOf(p1Entry) + 1 : 999;
          const p2Entry = descriptor.player2Active ? champTable.find((e) => e.playerNum === 2) : null;
          const p2Rank = p2Entry ? champTable.indexOf(p2Entry) + 1 : 999;
          const bestRank = Math.min(p1Rank, p2Rank);
          finalPayout = getTournamentPayout(cup, bestRank, descriptor.classId || 'STANDARD');
          if (finalPayout > 0) {
            state.money = Math.max(0, Math.round(state.money + finalPayout));
            recordLedger(ensureCareer(state), { kind: 'winnings', amount: finalPayout, label: 'TOURNAMENT PAYOUT' });
            stateChanged = true;
          }
          if (p1Rank === 1 || p2Rank === 1) {
            bumpCareerStat(ensureCareer(state), 'tournamentsWon', 1);
            recordTournamentWin(ensureCareer(state), {
              cupId: (cup && cup.id) || meta.cupId,
              classId: descriptor.classId || 'STANDARD',
              payout: finalPayout,
            });
            stateChanged = true;
            const clearRes = applyCupClearToState(state, (cup && cup.id) || meta.cupId, descriptor.classId || 'STANDARD');
            if (clearRes.changed) {
              cupCleared = true;
              stateChanged = true;
            }
            if (finalPayout > 0) {
              pendingDigipogReward = await enqueueDigipogRewardUnlocked(db, {
                userId,
                mode: 'LIVE_TOURNAMENT',
                raceId: tournamentId,
                round: reqRound,
                receiptId: liveTournReceiptId,
                payout: finalPayout,
                ...(digipogDeps && digipogDeps.rewardPercent !== undefined
                  ? { rewardPercent: digipogDeps.rewardPercent }
                  : {}),
                ...(digipogDeps && digipogDeps.logFn ? { logFn: digipogDeps.logFn } : {}),
              });
            }
          }
        } else {
          const nextRound = reqRound + 1;
          // Quit/forfeit/disconnect ends the day's racing at 9 PM; otherwise next round is 1 PM + round.
          if (humansForfeited({ reason: terminalResult.reason, p1: terminalResult.p1, p2: terminalResult.p2, player2Active: descriptor.player2Active })) {
            applyRaceEndClockToState(state, userId);
          } else {
            advanceCareerClockToOnState(state, TOURNAMENT_FIRST_RACE_HOUR + nextRound, 0, { userId, ticketRaceHold: true });
          }
          stateChanged = true;
          nextSeed = randomSeed32();
          // Same day, same weather as the opening round.
          nextIsRain = Boolean(descriptor.isRain);
          const nextMapId = Array.isArray(meta.maps) ? meta.maps[nextRound] : null;
          const nextMapDef = MAPS.find((m) => m.id === nextMapId) || MAPS[0];
          const updatedP1Build = state.builds.find((b) => b.id === meta.buildId) || descriptor.p1Build;
          const updatedP2Build = descriptor.player2Active
            ? (state.builds.find((b) => b.id === meta.p2BuildId) || descriptor.p2Build)
            : null;

          nextDescriptor = buildRaceDescriptor({
            mode: 'TOURNAMENT',
            raceId: tournamentId,
            round: nextRound,
            mapId: nextMapDef.id,
            weather: descriptor.weather || (nextIsRain ? 'rain' : 'clear'),
            isRain: nextIsRain,
            totalLaps: getTournamentLaps(cup || meta.cupId, nextMapDef),
            includeAI: true,
            classId: descriptor.classId || 'STANDARD',
            seed: nextSeed,
            player2Active: Boolean(descriptor.player2Active),
            p1Build: updatedP1Build,
            p2Build: updatedP2Build,
            aiVehicleIds: descriptor.aiVehicleIds,
            cargoState: state,
            startIntegrityByBuild: meta.startIntegrityByBuild || null,
            racePool: meta.racePool || null,
          });
          stampTrackDigest(nextDescriptor);
          await db.run(
            `INSERT INTO race_sessions (user_id, mode, race_id, round, status, descriptor_json, meta_json, committed_break_uids_json)
             VALUES (?, 'TOURNAMENT', ?, ?, 'STARTED', ?, ?, '[]')`,
            [userId, tournamentId, nextRound, JSON.stringify(nextDescriptor), JSON.stringify({
              ...meta,
              liveAuthority: true,
              standings: champTable,
              extras: nextDescriptor.extras || meta.extras || null,
              pitStop,
            })]
          );
        }

        if (recordTournamentRoundNotoriety(state, {
          tournamentId,
          cupId: (cup && cup.id) || meta.cupId,
          mapId: descriptor.mapId,
          classId: descriptor.classId || meta.classId,
          round: reqRound,
          p1: terminalResult.p1,
          p2: terminalResult.p2,
          player2Active: Boolean(descriptor.player2Active),
          standings: enrichedRoundStandings,
          descriptor,
          meta,
          recordTime: fastestRecordTime(boardRuns),
        })) stateChanged = true;
        if (isFinalRound) {
          careerDayAdvance = null;
          if (applyRaceEndClockToState(state, userId)) stateChanged = true;
          if (logTournamentResultToState(state, {
            tournamentId,
            cupId: (cup && cup.id) || meta.cupId,
            champTable,
            finalPayout,
          })) stateChanged = true;
          const champ = championFromTable(champTable);
          finishTournamentLog(ensureCareer(state), champ);
          stateChanged = true;
        }
        if (faultHook) await faultHook('before_save');
        const savedPlayer = stateChanged ? await savePlayerStateUnlocked(db, userId, state) : state;
        balanceAfter = savedPlayer.money;
        if (faultHook) await faultHook('before_receipt');

        responsePayload = {
          verified: true,
          liveAuthority: true,
          tournamentId,
          receiptId: liveTournReceiptId,
          isFinalRound,
          round: reqRound,
          terminalTick: terminalResult.terminalTick,
          p1: terminalResult.p1,
          p2: terminalResult.p2,
          roundStandings: enrichedRoundStandings,
          roundPoints,
          champTable,
          finalPayout,
          digipogReward: pendingDigipogReward,
          cupCleared,
          brokenParts,
          pitStop,
          auditVerdict: audit.verdict,
          facePlaceSales: { sold: [], soldBuilds: [], totalEarned: 0, remainingListed: 0 },
          careerDayAdvance,
          nextSeed,
          nextIsRain,
          nextDescriptor,
          player: savedPlayer,
          authorityDigest: inputDigest,
        };

        await db.run(
          `INSERT INTO race_settlement_receipts
             (user_id, mode, race_id, round, input_digest, status, payout, balance_before, balance_after, response_json)
           VALUES (?, 'LIVE_TOURNAMENT', ?, ?, ?, 'SETTLED', ?, ?, ?, ?)`,
          [userId, tournamentId, reqRound, inputDigest, finalPayout, balanceBefore, balanceAfter, JSON.stringify(responsePayload)]
        );
        await db.run(
          `UPDATE race_sessions
           SET status = 'SETTLED', updated_at = CURRENT_TIMESTAMP
           WHERE user_id = ? AND mode = 'TOURNAMENT' AND race_id = ? AND round = ?`,
          [userId, tournamentId, reqRound]
        );
      });
    } catch (err) {
      logRaceEvent('race.error', {
        correlationId,
        userId,
        mode: 'LIVE_TOURNAMENT',
        raceId: tournamentId,
        round: reqRound,
        code: 'SETTLEMENT_FAILED',
        error: err?.message || String(err),
      });
      return { ok: false, status: 500, code: 'SETTLEMENT_FAILED', error: 'Live tournament result failed to settle. Please retry.' };
    }

    if (pendingDigipogReward && pendingDigipogReward.receiptId) {
      const resolvedReward = await dispatchDigipogReward(
        db,
        pendingDigipogReward.receiptId,
        digipogDeps || {}
      );
      if (resolvedReward) {
        responsePayload.digipogReward = resolvedReward;
      }
    }

    logRaceEvent('race.settle', {
      correlationId,
      userId,
      mode: 'LIVE_TOURNAMENT',
      raceId: tournamentId,
      round: reqRound,
      receiptId: responsePayload.receiptId,
      terminalTick: terminalResult.terminalTick,
      finalPayout,
      balanceBefore,
      balanceAfter,
    });
    return { ok: true, status: 200, data: responsePayload };
  });
}

export async function settleTournamentRoundFinish(db, {
  userId,
  tournamentId,
  round,
  p1Inputs,
  p2Inputs,
  checkpoints,
  forfeit = false,
  protocolVersion = null,
  compatHash = null,
  clientClaim = null,
  faultHook = null,
  digipogDeps = null,
}) {
  const correlationId = makeCorrelationId();
  if (!tournamentId) {
    return { ok: false, status: 400, code: 'SESSION_MISSING', error: 'Invalid or expired Tournament session.' };
  }
  const reqRound = parseInt(round, 10);
  if (!Number.isInteger(reqRound) || reqRound < 0) {
    return { ok: false, status: 400, code: 'ROUND_MISMATCH', error: 'Invalid tournament round.' };
  }
  const inputDigest = computeInputDigest({ p1Inputs, p2Inputs, forfeit });

  return withUserLock(userId, async () => {
    const existing = await checkExistingReceipt(db, {
      userId,
      mode: 'TOURNAMENT',
      raceId: tournamentId,
      round: reqRound,
      inputDigest,
    });
    if (existing) return existing;

    const sessRow = await db.get(
      `SELECT status, descriptor_json, meta_json, committed_break_uids_json
       FROM race_sessions
       WHERE user_id = ? AND mode = 'TOURNAMENT' AND race_id = ? AND round = ?`,
      [userId, tournamentId, reqRound]
    );
    if (!sessRow) {
      const activeOther = await db.get(
        `SELECT round FROM race_sessions
         WHERE user_id = ? AND mode = 'TOURNAMENT' AND race_id = ? AND status = 'STARTED'
         ORDER BY round DESC LIMIT 1`,
        [userId, tournamentId]
      );
      if (activeOther) {
        return {
          ok: false,
          status: 400,
          code: 'ROUND_MISMATCH',
          error: `Tournament round mismatch (expected round ${activeOther.round}, got ${reqRound}).`,
          expectedRound: activeOther.round,
        };
      }
      return { ok: false, status: 400, code: 'SESSION_MISSING', error: 'Invalid or expired Tournament session.' };
    }

    const descriptor = safeJsonParse(sessRow.descriptor_json, {});
    const meta = safeJsonParse(sessRow.meta_json, {});
    const priorBreakUids = safeJsonParse(sessRow.committed_break_uids_json, []);

    const replay = replaySinglePlayerRace({
      descriptor,
      p1InputsRLE: p1Inputs,
      p2InputsRLE: p2Inputs,
      checkpoints,
      forfeit: Boolean(forfeit),
      protocolVersion,
      compatHash,
    });

    if (!replay.ok) {
      logRaceEvent('race.reject', {
        correlationId,
        userId,
        mode: 'TOURNAMENT',
        raceId: tournamentId,
        round: reqRound,
        mapId: descriptor.mapId,
        isRain: Boolean(descriptor.isRain),
        code: replay.code,
        error: replay.error,
        clientClaim: clientClaim || null,
        diagnostics: replay.diagnostics || null,
      });
      return {
        ok: false,
        status: 400,
        code: replay.code || 'INVALID_REPLAY',
        error: replay.error || 'Tournament round replay verification failed.',
        verified: false,
        diagnostics: replay.diagnostics || null,
      };
    }

    const cup = getCupById(meta.cupId);
    const totalRounds = Number(meta.totalRounds) || (Array.isArray(meta.maps) ? meta.maps.length : 6);
    const isFinalRound = reqRound >= totalRounds - 1;

    // Pure standings calculation (do not mutate meta.standings in place before commit)
    const standingsCopy = (Array.isArray(meta.standings) ? meta.standings : []).map((e) => ({ ...e }));
    const standingsMap = new Map(standingsCopy.map((e) => [e.id, e]));
    const roundPoints = {};
    for (const r of replay.standings) {
      roundPoints[r.id] = r.roundPoints;
      const entry = standingsMap.get(r.id);
      if (entry) entry.points += r.roundPoints;
    }
    const champTable = Array.from(standingsMap.values()).sort((a, b) => b.points - a.points);

    let responsePayload = null;
    let careerDayAdvance = null;
    let balanceBefore = 0;
    let balanceAfter = 0;
    let finalPayout = 0;
    let pendingDigipogReward = null;
    const tournReceiptId = `tourn:${tournamentId}:${reqRound}`;

    try {
      await withDbTransaction(db, async () => {
        const state = await loadPlayerStateUnlocked(db, userId);
        balanceBefore = state.money;
        let stateChanged = false;

        const brk = applyRaceBreaksToState(state, descriptor, meta, priorBreakUids, replay);
        const { brokenParts } = brk;
        if (brk.changed) stateChanged = true;
        // Finish, DNF, or forfeit: the player gets a pit stop, then Pit Girl (finishTournamentPitStop).
        const pitStop = isFinalRound ? null : openPitStop();


        let nextSeed = null;
        let nextIsRain = false;
        let nextDescriptor = null;
        let cupCleared = false;

        if (isFinalRound) {
          const p1ChampRank = champTable.findIndex((e) => e.playerNum === 1 || (e.isPlayer && !e.playerNum)) + 1;
          const p2ChampRank = descriptor.player2Active
            ? champTable.findIndex((e) => e.playerNum === 2) + 1
            : Infinity;
          const bestChampRank = Math.min(p1ChampRank, p2ChampRank);
          const p1Won = p1ChampRank === 1;
          const p2Won = p2ChampRank === 1;
          finalPayout = getTournamentPayout(cup, bestChampRank, descriptor.classId || 'STANDARD');
          if (finalPayout > 0) {
            state.money = Math.max(0, Math.round(state.money + finalPayout));
            recordLedger(ensureCareer(state), { kind: 'winnings', amount: finalPayout, label: 'TOURNAMENT PAYOUT' });
            stateChanged = true;
          }
          if (p1Won || p2Won) {
            bumpCareerStat(ensureCareer(state), 'tournamentsWon', 1);
            recordTournamentWin(ensureCareer(state), {
              cupId: (cup && cup.id) || meta.cupId,
              classId: descriptor.classId || 'STANDARD',
              payout: finalPayout,
            });
            stateChanged = true;
            const clearRes = applyCupClearToState(state, (cup && cup.id) || meta.cupId, descriptor.classId || 'STANDARD');
            if (clearRes.changed) {
              cupCleared = true;
              stateChanged = true;
            }
            if (finalPayout > 0) {
              pendingDigipogReward = await enqueueDigipogRewardUnlocked(db, {
                userId,
                mode: 'TOURNAMENT',
                raceId: tournamentId,
                round: reqRound,
                receiptId: tournReceiptId,
                payout: finalPayout,
                ...(digipogDeps && digipogDeps.rewardPercent !== undefined
                  ? { rewardPercent: digipogDeps.rewardPercent }
                  : {}),
                ...(digipogDeps && digipogDeps.logFn ? { logFn: digipogDeps.logFn } : {}),
              });
            }
          }
        } else {
          const nextRound = reqRound + 1;
          // Quit/forfeit/disconnect ends the day's racing at 9 PM; otherwise next round is 1 PM + round.
          if (humansForfeited({ forfeit, p1: replay.p1, p2: replay.p2, player2Active: descriptor.player2Active })) {
            applyRaceEndClockToState(state, userId);
          } else {
            advanceCareerClockToOnState(state, TOURNAMENT_FIRST_RACE_HOUR + nextRound, 0, { userId, ticketRaceHold: true });
          }
          stateChanged = true;
          nextSeed = randomSeed32();
          // Same day, same weather as the opening round.
          nextIsRain = Boolean(descriptor.isRain);
          const nextMapId = Array.isArray(meta.maps) ? meta.maps[nextRound] : null;
          const nextMapDef = MAPS.find((m) => m.id === nextMapId) || MAPS[0];
          const updatedP1Build = state.builds.find((b) => b.id === meta.buildId) || descriptor.p1Build;
          const updatedP2Build = descriptor.player2Active
            ? (state.builds.find((b) => b.id === meta.p2BuildId) || descriptor.p2Build)
            : null;

          nextDescriptor = buildRaceDescriptor({
            mode: 'TOURNAMENT',
            raceId: tournamentId,
            round: nextRound,
            mapId: nextMapDef.id,
            weather: descriptor.weather || (nextIsRain ? 'rain' : 'clear'),
            isRain: nextIsRain,
            totalLaps: getTournamentLaps(cup || meta.cupId, nextMapDef),
            includeAI: true,
            classId: descriptor.classId || 'STANDARD',
            seed: nextSeed,
            player2Active: Boolean(descriptor.player2Active),
            p1Build: updatedP1Build,
            p2Build: updatedP2Build,
            aiVehicleIds: descriptor.aiVehicleIds,
            cargoState: state,
            startIntegrityByBuild: meta.startIntegrityByBuild || null,
            racePool: meta.racePool || null,
          });
          stampTrackDigest(nextDescriptor);

          const nextMeta = {
            ...meta,
            standings: champTable,
            extras: nextDescriptor.extras || meta.extras || null,
            pitStop,
          };

          await db.run(
            `INSERT INTO race_sessions (user_id, mode, race_id, round, status, descriptor_json, meta_json, committed_break_uids_json)
             VALUES (?, 'TOURNAMENT', ?, ?, 'STARTED', ?, ?, '[]')`,
            [userId, tournamentId, nextRound, JSON.stringify(nextDescriptor), JSON.stringify(nextMeta)]
          );
        }

        if (recordTournamentRoundNotoriety(state, {
          tournamentId,
          cupId: (cup && cup.id) || meta.cupId,
          mapId: descriptor.mapId,
          classId: descriptor.classId || meta.classId,
          round: reqRound,
          p1: replay.p1,
          p2: replay.p2,
          player2Active: Boolean(descriptor.player2Active),
          standings: replay.standings,
          descriptor,
          meta,
        })) stateChanged = true;
        if (isFinalRound && applyRaceEndClockToState(state, userId)) stateChanged = true;
        if (isFinalRound && logTournamentResultToState(state, {
          tournamentId,
          cupId: (cup && cup.id) || meta.cupId,
          champTable,
          finalPayout,
        })) stateChanged = true;
        if (isFinalRound) {
          finishTournamentLog(ensureCareer(state), championFromTable(champTable));
          stateChanged = true;
        }

        if (typeof isFinalRound !== 'undefined' ? (isFinalRound || forfeit) : true) {
          careerDayAdvance = null;
        }
        if (faultHook) await faultHook('before_save');
        const savedPlayer = stateChanged ? await savePlayerStateUnlocked(db, userId, state) : state;
        balanceAfter = savedPlayer.money;

        if (faultHook) await faultHook('before_receipt');

        responsePayload = {
          verified: true,
          tournamentId,
          receiptId: tournReceiptId,
          isFinalRound,
          round: reqRound,
          p1: replay.p1,
          p2: replay.p2,
          roundStandings: replay.standings,
          roundPoints,
          champTable,
          finalPayout,
          digipogReward: pendingDigipogReward,
          cupCleared,
          brokenParts,
          pitStop,
          facePlaceSales: { sold: [], soldBuilds: [], totalEarned: 0, remainingListed: 0 },
          careerDayAdvance,
          nextSeed,
          nextIsRain,
          nextDescriptor,
          player: savedPlayer,
          diagnostics: {
            replayTicks: replay.replayTicks,
            cpuMs: replay.diagnostics?.cpuMs,
            firstDiscrepancy: replay.diagnostics?.firstDiscrepancy || null,
          },
        };

        await db.run(
          `INSERT INTO race_settlement_receipts
             (user_id, mode, race_id, round, input_digest, status, payout, balance_before, balance_after, response_json)
           VALUES (?, 'TOURNAMENT', ?, ?, ?, 'SETTLED', ?, ?, ?, ?)`,
          [userId, tournamentId, reqRound, inputDigest, finalPayout, balanceBefore, balanceAfter, JSON.stringify(responsePayload)]
        );
        await db.run(
          `UPDATE race_sessions
           SET status = 'SETTLED', updated_at = CURRENT_TIMESTAMP
           WHERE user_id = ? AND mode = 'TOURNAMENT' AND race_id = ? AND round = ?`,
          [userId, tournamentId, reqRound]
        );
      });
    } catch (err) {
      logRaceEvent('race.error', {
        correlationId,
        userId,
        mode: 'TOURNAMENT',
        raceId: tournamentId,
        round: reqRound,
        code: 'SETTLEMENT_FAILED',
        error: err && err.message ? err.message : String(err),
      });
      return {
        ok: false,
        status: 500,
        code: 'SETTLEMENT_FAILED',
        error: 'Failed to persist Tournament round result. Please retry.',
      };
    }


    if (pendingDigipogReward && pendingDigipogReward.receiptId) {
      const resolvedReward = await dispatchDigipogReward(
        db,
        pendingDigipogReward.receiptId,
        digipogDeps || {}
      );
      if (resolvedReward) {
        responsePayload.digipogReward = resolvedReward;
      }
    }

    logRaceEvent('race.settle', {
      correlationId,
      userId,
      mode: 'TOURNAMENT',
      raceId: tournamentId,
      round: reqRound,
      isFinalRound,
      receiptId: responsePayload.receiptId,
      mapId: descriptor.mapId,
      replayTicks: replay.replayTicks,
      cpuMs: replay.diagnostics?.cpuMs,
      p1Rank: replay.p1.rank,
      p1Exploded: replay.p1.exploded,
      finalPayout,
      balanceBefore,
      balanceAfter,
    });

    return { ok: true, status: 200, data: responsePayload };
  });
}

// ---------------------------------------------------------------------------
// Settle Contest Finish
// ---------------------------------------------------------------------------

export async function settleLiveContestFinish(db, {
  userId,
  playerName = 'PLAYER',
  contestId,
  terminalResult,
  serverInputLog = null,
  faultHook = null,
  digipogDeps = null,
}) {
  const correlationId = makeCorrelationId();
  if (!contestId || !terminalResult) {
    return { ok: false, status: 400, code: 'INVALID_TERMINAL_RESULT', error: 'Missing live contest terminal result.' };
  }
  const canonical = JSON.stringify({
    contestId,
    round: 0,
    terminalTick: Number(terminalResult.terminalTick) || 0,
    raceTime: Number(terminalResult.raceTime) || 0,
    standings: terminalResult.standings || [],
  });
  const inputDigest = crypto.createHash('sha256').update(canonical).digest('hex');

  return withUserLock(userId, async () => {
    const existing = await checkExistingReceipt(db, {
      userId,
      mode: 'LIVE_CONTEST',
      raceId: contestId,
      round: 0,
      inputDigest,
    });
    if (existing) return existing;

    const sessRow = await db.get(
      `SELECT status, descriptor_json, meta_json, committed_break_uids_json
       FROM race_sessions
       WHERE user_id = ? AND mode = 'CONTEST' AND race_id = ? AND round = 0`,
      [userId, contestId]
    );
    if (!sessRow) {
      return { ok: false, status: 400, code: 'SESSION_MISSING', error: 'Invalid or expired Contest session.' };
    }
    const descriptor = safeJsonParse(sessRow.descriptor_json, {});
    const meta = safeJsonParse(sessRow.meta_json, {});
    if (String(descriptor.raceId) !== String(contestId)) {
      return { ok: false, status: 409, code: 'ROUND_MISMATCH', error: 'Contest terminal result does not match the descriptor.' };
    }

    const audit = await auditLiveResult({
      descriptor,
      serverInputLog,
      terminalResult,
      logFields: { correlationId, userId, mode: 'LIVE_CONTEST', raceId: contestId, round: 0 },
      withheldMessage: 'Contest result withheld by anti-cheat audit.',
    });
    if (audit.rejection) return audit.rejection;

    await withDbTransaction(db, async () => {
      await db.run(
        `UPDATE race_sessions
         SET status = 'FINISHING', meta_json = ?, updated_at = CURRENT_TIMESTAMP
         WHERE user_id = ? AND mode = 'CONTEST' AND race_id = ? AND round = 0`,
        [JSON.stringify({ ...meta, liveTerminal: terminalResult, liveTerminalDigest: inputDigest }), userId, contestId]
      );
    });

    const p1Won = Boolean(terminalResult.p1?.finished && !terminalResult.p1?.exploded && terminalResult.p1?.rank === 1);
    const p2Won = Boolean(descriptor.player2Active && terminalResult.p2?.finished && !terminalResult.p2?.exploded && terminalResult.p2?.rank === 1);
    const won = p1Won || p2Won;
    const payout = won ? (Number(meta.prize) || 0) : 0;

    const weather = normalizeLeaderboardWeather(descriptor.weather, Boolean(descriptor.isRain));
    const isWet = (weather === 'rain');
    const buildNameBase = String(descriptor.p1Build?.name || 'CUSTOM 4X4').trim().slice(0, 26) || 'CUSTOM 4X4';
    const p2BuildNameBase = String((descriptor.p2Build || descriptor.p1Build)?.name || 'CUSTOM 4X4').trim().slice(0, 26) || 'CUSTOM 4X4';
    const safePlayerName = String(playerName || 'PLAYER').slice(0, 32);
    const replayPayload = serverInputLog
      ? {
          mode: 'CONTEST',
          raceId: contestId,
          round: 0,
          descriptor,
          serverInputLog,
          terminalTick: terminalResult.terminalTick,
          raceTime: terminalResult.raceTime,
        }
      : null;

    let responsePayload = null;
    let careerDayAdvance = null;
    let balanceBefore = 0;
    let balanceAfter = 0;
    let pendingDigipogReward = null;
    const liveContestReceiptId = `live-contest:${contestId}:0`;
    try {
      await withDbTransaction(db, async () => {
        const state = await loadPlayerStateUnlocked(db, userId);
        balanceBefore = state.money;
        let stateChanged = false;

        const priorBreakUids = safeJsonParse(sessRow.committed_break_uids_json, []);
        const brk = applyRaceBreaksToState(state, descriptor, meta, priorBreakUids, terminalResult);
        let brokenParts = brk.brokenParts;
        if (brk.changed) stateChanged = true;

        // Post clean human finish times from contests to the track+weather leaderboard & top-5 replays
        const boardRuns = [];
        if (terminalResult.p1?.finished && !terminalResult.p1?.exploded && terminalResult.p1?.finishTime > 0) {
          const rec = await recordServerRaceLeaderboardEntry(db, {
            mapId: descriptor.mapId,
            weather,
            isWet,
            userId,
            playerName: safePlayerName,
            buildName: buildNameBase,
            finishTime: Number(terminalResult.p1.finishTime),
            bestLapTime: terminalResult.p1.bestLapTime,
            totalLaps: descriptor.totalLaps || 3,
            replayPayload,
          });
          boardRuns.push({ newRecord: rec.newRecord, finishTime: Number(terminalResult.p1.finishTime) });
        }
        if (descriptor.player2Active && terminalResult.p2?.finished && !terminalResult.p2?.exploded && terminalResult.p2?.finishTime > 0) {
          const rec = await recordServerRaceLeaderboardEntry(db, {
            mapId: descriptor.mapId,
            weather,
            isWet,
            userId,
            playerName: safePlayerName,
            buildName: p2BuildNameBase,
            finishTime: Number(terminalResult.p2.finishTime),
            bestLapTime: terminalResult.p2.bestLapTime,
            totalLaps: descriptor.totalLaps || 3,
            replayPayload,
          });
          boardRuns.push({ newRecord: rec.newRecord, finishTime: Number(terminalResult.p2.finishTime) });
        }

        if (payout > 0) {
          state.money = Math.max(0, Math.round(state.money + payout));
          recordLedger(ensureCareer(state), { kind: 'winnings', amount: payout, label: 'CONTEST PAYOUT' });
          stateChanged = true;
          if (won) {
            pendingDigipogReward = await enqueueDigipogRewardUnlocked(db, {
              userId,
              mode: 'LIVE_CONTEST',
              raceId: contestId,
              round: 0,
              receiptId: liveContestReceiptId,
              payout,
              ...(digipogDeps && digipogDeps.rewardPercent !== undefined
                ? { rewardPercent: digipogDeps.rewardPercent }
                : {}),
              ...(digipogDeps && digipogDeps.logFn ? { logFn: digipogDeps.logFn } : {}),
            });
          }
        }

        if (won) {
          const career = ensureCareer(state);
          bumpCareerStat(career, 'contestsWon', 1);
          recordContestWin(career, {
            cupId: meta.cupId,
            mapId: descriptor.mapId,
            classId: meta.classId || descriptor.classId || 'STANDARD',
            payout,
          });
          stateChanged = true;
        }
        if (applyRaceEndClockToState(state, userId)) stateChanged = true;
        if (logContestResultToState(state, {
          contestId,
          cupId: meta.cupId,
          won,
          payout,
          forfeit: false,
          p1: terminalResult.p1,
          p2: descriptor.player2Active ? terminalResult.p2 : null,
        })) stateChanged = true;
        if (recordContestNotoriety(state, {
          contestId,
          cupId: meta.cupId,
          mapId: descriptor.mapId,
          classId: meta.classId || descriptor.classId,
          p1: terminalResult.p1,
          p2: terminalResult.p2,
          player2Active: Boolean(descriptor.player2Active),
          standings: terminalResult.standings,
          descriptor,
          meta,
          recordTime: fastestRecordTime(boardRuns),
        })) stateChanged = true;

        {
          careerDayAdvance = null;
        }
        if (faultHook) await faultHook('before_save');
        const savedPlayer = stateChanged ? await savePlayerStateUnlocked(db, userId, state) : state;
        balanceAfter = savedPlayer.money;
        if (faultHook) await faultHook('before_receipt');

        responsePayload = {
          verified: true,
          liveAuthority: true,
          contestId,
          receiptId: liveContestReceiptId,
          terminalTick: terminalResult.terminalTick,
          won,
          payout,
          digipogReward: pendingDigipogReward,
          entryFee: meta.entryFee || 0,
          p1: terminalResult.p1,
          p2: terminalResult.p2,
          standings: terminalResult.standings,
          brokenParts,
          auditVerdict: audit.verdict,
          facePlaceSales: { sold: [], soldBuilds: [], totalEarned: 0, remainingListed: 0 },
          careerDayAdvance,
          player: savedPlayer,
          authorityDigest: inputDigest,
        };

        await db.run(
          `INSERT INTO race_settlement_receipts
             (user_id, mode, race_id, round, input_digest, status, payout, balance_before, balance_after, response_json)
           VALUES (?, 'LIVE_CONTEST', ?, 0, ?, 'SETTLED', ?, ?, ?, ?)`,
          [userId, contestId, inputDigest, payout, balanceBefore, balanceAfter, JSON.stringify(responsePayload)]
        );
        await db.run(
          `UPDATE race_sessions
           SET status = 'SETTLED', updated_at = CURRENT_TIMESTAMP
           WHERE user_id = ? AND mode = 'CONTEST' AND race_id = ? AND round = 0`,
          [userId, contestId]
        );
      });
    } catch (err) {
      logRaceEvent('race.error', {
        correlationId,
        userId,
        mode: 'LIVE_CONTEST',
        raceId: contestId,
        round: 0,
        code: 'SETTLEMENT_FAILED',
        error: err?.message || String(err),
      });
      return { ok: false, status: 500, code: 'SETTLEMENT_FAILED', error: 'Live contest result failed to settle. Please retry.' };
    }

    if (pendingDigipogReward && pendingDigipogReward.receiptId) {
      const resolvedReward = await dispatchDigipogReward(
        db,
        pendingDigipogReward.receiptId,
        digipogDeps || {}
      );
      if (resolvedReward) {
        responsePayload.digipogReward = resolvedReward;
      }
    }

    logRaceEvent('race.settle', {
      correlationId,
      userId,
      mode: 'LIVE_CONTEST',
      raceId: contestId,
      round: 0,
      receiptId: responsePayload.receiptId,
      terminalTick: terminalResult.terminalTick,
      payout,
      balanceBefore,
      balanceAfter,
    });
    return { ok: true, status: 200, data: responsePayload };
  });
}

export async function settleContestFinish(db, {
  userId,
  contestId,
  p1Inputs,
  p2Inputs,
  checkpoints,
  forfeit = false,
  protocolVersion = null,
  compatHash = null,
  clientClaim = null,
  faultHook = null,
  digipogDeps = null,
}) {
  const correlationId = makeCorrelationId();
  if (!contestId) {
    return { ok: false, status: 400, code: 'SESSION_MISSING', error: 'Invalid or expired Contest session.' };
  }
  const inputDigest = computeInputDigest({ p1Inputs, p2Inputs, forfeit });

  return withUserLock(userId, async () => {
    const existing = await checkExistingReceipt(db, {
      userId,
      mode: 'CONTEST',
      raceId: contestId,
      round: 0,
      inputDigest,
    });
    if (existing) return existing;

    const sessRow = await db.get(
      `SELECT status, descriptor_json, meta_json, committed_break_uids_json
       FROM race_sessions
       WHERE user_id = ? AND mode = 'CONTEST' AND race_id = ? AND round = 0`,
      [userId, contestId]
    );
    if (!sessRow) {
      return { ok: false, status: 400, code: 'SESSION_MISSING', error: 'Invalid or expired Contest session.' };
    }

    const descriptor = safeJsonParse(sessRow.descriptor_json, {});
    const meta = safeJsonParse(sessRow.meta_json, {});
    const priorBreakUids = safeJsonParse(sessRow.committed_break_uids_json, []);

    const replay = replaySinglePlayerRace({
      descriptor,
      p1InputsRLE: p1Inputs,
      p2InputsRLE: p2Inputs,
      checkpoints,
      forfeit: Boolean(forfeit),
      protocolVersion,
      compatHash,
    });

    if (!replay.ok) {
      logRaceEvent('race.reject', {
        correlationId,
        userId,
        mode: 'CONTEST',
        raceId: contestId,
        round: 0,
        mapId: descriptor.mapId,
        classId: descriptor.classId,
        weather: descriptor.weather,
        code: replay.code,
        error: replay.error,
        clientClaim: clientClaim || null,
        diagnostics: replay.diagnostics || null,
      });
      return {
        ok: false,
        status: 400,
        code: replay.code || 'INVALID_REPLAY',
        error: replay.error || 'Contest replay verification failed.',
        verified: false,
        diagnostics: replay.diagnostics || null,
      };
    }

    const p1Won = Boolean(replay.p1 && replay.p1.finished && !replay.p1.exploded && replay.p1.rank === 1);
    const p2Won = Boolean(descriptor.player2Active && replay.p2 && replay.p2.finished && !replay.p2.exploded && replay.p2.rank === 1);
    const won = p1Won || p2Won;
    const payout = won ? (Number(meta.prize) || 0) : 0;

    let responsePayload = null;
    let careerDayAdvance = null;
    let balanceBefore = 0;
    let balanceAfter = 0;
    let pendingDigipogReward = null;
    const contestReceiptId = `contest:${contestId}:0`;

    try {
      await withDbTransaction(db, async () => {
        const state = await loadPlayerStateUnlocked(db, userId);
        balanceBefore = state.money;
        let stateChanged = false;

        const brk = applyRaceBreaksToState(state, descriptor, meta, priorBreakUids, replay);
        let brokenParts = brk.brokenParts;
        if (brk.changed) stateChanged = true;


        if (payout > 0) {
          state.money = Math.max(0, Math.round(state.money + payout));
          recordLedger(ensureCareer(state), { kind: 'winnings', amount: payout, label: 'CONTEST PAYOUT' });
          stateChanged = true;
          if (won) {
            pendingDigipogReward = await enqueueDigipogRewardUnlocked(db, {
              userId,
              mode: 'CONTEST',
              raceId: contestId,
              round: 0,
              receiptId: contestReceiptId,
              payout,
              ...(digipogDeps && digipogDeps.rewardPercent !== undefined
                ? { rewardPercent: digipogDeps.rewardPercent }
                : {}),
              ...(digipogDeps && digipogDeps.logFn ? { logFn: digipogDeps.logFn } : {}),
            });
          }
        }

        if (won) {
          const career = ensureCareer(state);
          bumpCareerStat(career, 'contestsWon', 1);
          recordContestWin(career, {
            cupId: meta.cupId,
            mapId: descriptor.mapId,
            classId: meta.classId || descriptor.classId || 'STANDARD',
            payout,
          });
          stateChanged = true;
        }
        if (applyRaceEndClockToState(state, userId)) stateChanged = true;
        if (logContestResultToState(state, {
          contestId,
          cupId: meta.cupId,
          won,
          payout,
          forfeit: Boolean(forfeit),
          p1: replay.p1,
          p2: descriptor.player2Active ? replay.p2 : null,
        })) stateChanged = true;
        if (recordContestNotoriety(state, {
          contestId,
          cupId: meta.cupId,
          mapId: descriptor.mapId,
          classId: meta.classId || descriptor.classId,
          p1: replay.p1,
          p2: replay.p2,
          player2Active: Boolean(descriptor.player2Active),
          standings: replay.standings,
          descriptor,
          meta,
        })) stateChanged = true;

        if (typeof isFinalRound !== 'undefined' ? (isFinalRound || forfeit) : true) {
          careerDayAdvance = null;
        }
        if (faultHook) await faultHook('before_save');
        const savedPlayer = stateChanged ? await savePlayerStateUnlocked(db, userId, state) : state;
        balanceAfter = savedPlayer.money;

        if (faultHook) await faultHook('before_receipt');

        responsePayload = {
          verified: true,
          contestId,
          receiptId: contestReceiptId,
          won,
          payout,
          digipogReward: pendingDigipogReward,
          entryFee: meta.entryFee || 0,
          prize: meta.prize || 0,
          p1: replay.p1,
          p2: replay.p2,
          standings: replay.standings,
          brokenParts,
          facePlaceSales: { sold: [], soldBuilds: [], totalEarned: 0, remainingListed: 0 },
          careerDayAdvance,
          player: savedPlayer,
          diagnostics: {
            replayTicks: replay.replayTicks,
            cpuMs: replay.diagnostics?.cpuMs,
            firstDiscrepancy: replay.diagnostics?.firstDiscrepancy || null,
          },
        };

        await db.run(
          `INSERT INTO race_settlement_receipts
             (user_id, mode, race_id, round, input_digest, status, payout, balance_before, balance_after, response_json)
           VALUES (?, 'CONTEST', ?, 0, ?, 'SETTLED', ?, ?, ?, ?)`,
          [userId, contestId, inputDigest, payout, balanceBefore, balanceAfter, JSON.stringify(responsePayload)]
        );
        await db.run(
          `UPDATE race_sessions
           SET status = 'SETTLED', updated_at = CURRENT_TIMESTAMP
           WHERE user_id = ? AND mode = 'CONTEST' AND race_id = ? AND round = 0`,
          [userId, contestId]
        );
      });
    } catch (err) {
      logRaceEvent('race.error', {
        correlationId,
        userId,
        mode: 'CONTEST',
        raceId: contestId,
        round: 0,
        code: 'SETTLEMENT_FAILED',
        error: err && err.message ? err.message : String(err),
      });
      return {
        ok: false,
        status: 500,
        code: 'SETTLEMENT_FAILED',
        error: 'Failed to persist Contest finish. Please retry.',
      };
    }


    if (pendingDigipogReward && pendingDigipogReward.receiptId) {
      const resolvedReward = await dispatchDigipogReward(
        db,
        pendingDigipogReward.receiptId,
        digipogDeps || {}
      );
      if (resolvedReward) {
        responsePayload.digipogReward = resolvedReward;
      }
    }

    logRaceEvent('race.settle', {
      correlationId,
      userId,
      mode: 'CONTEST',
      raceId: contestId,
      round: 0,
      receiptId: responsePayload.receiptId,
      mapId: descriptor.mapId,
      replayTicks: replay.replayTicks,
      cpuMs: replay.diagnostics?.cpuMs,
      won,
      payout,
      balanceBefore,
      balanceAfter,
    });

    return { ok: true, status: 200, data: responsePayload };
  });
}
