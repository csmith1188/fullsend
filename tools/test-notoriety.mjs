// Hidden Notoriety scoring, Gazette skip/filler rules, and Saturday/Sunday issue order.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import sqlite3 from 'sqlite3';
import { DNF_REASONS } from '../public/src/config.js';
import {
  snapshotRacerOutcome,
  combineHumanOutcomes,
  notorietyDelta,
  pushContestLog,
  pushTournamentRound,
  finishTournamentLog,
  pushMapRecord,
} from '../public/src/notoriety.js';
import {
  GAZETTE_BODY_TARGET,
  fillPhrase,
  buildContestGazette,
  buildTournamentGazette,
  issueGazetteOnCareer,
} from '../public/src/gazette.js';
import * as PHRASES from '../public/src/gazette-phrases.js';
import {
  GAZETTE_IMG_W, GAZETTE_FRONT, GAZETTE_BACK, paginateGazetteBody, wrapGazetteLines,
} from '../public/src/gazette-layout.js';
import { VEHICLES } from '../public/src/config.js';
import { MAPS } from '../public/src/track-data.js';
import { isNewMapRecord, recordServerRaceLeaderboardEntry, MAP_PAR_TIMES } from '../server/leaderboard-service.mjs';
import { sanitizeCareer, isSaturday, isSunday } from '../public/src/career-calendar.js';
import { makeDefaultPlayerSave, advanceCareerDayOnState } from '../server/player-service.mjs';

assert.equal(notorietyDelta({ quit: true, damaged: false, dead: false }), -5);
assert.equal(notorietyDelta({ quit: true, damaged: true, dead: false }), -2);
assert.equal(notorietyDelta({ quit: true, damaged: true, dead: true }), 0);
assert.equal(notorietyDelta({ finished: true, damaged: false, rank: 6 }), 1);
assert.equal(notorietyDelta({ finished: true, damaged: true, rank: 6 }), 2);
assert.equal(notorietyDelta({ finished: true, damaged: false, rank: 3 }), 2);
assert.equal(notorietyDelta({ finished: true, damaged: false, rank: 1 }), 3);
assert.equal(notorietyDelta({ finished: true, damaged: true, dead: true, rank: 6 }), 4);
assert.equal(notorietyDelta({ finished: true, damaged: true, dead: true, rank: 1 }), 8);
assert.equal(notorietyDelta({ finished: false, quit: false }), 0);
// A pit strip revival and a new map record each add 2 to any finish.
assert.equal(notorietyDelta({ finished: true, damaged: true, rank: 6, revived: true }), 4);
assert.equal(notorietyDelta({ finished: true, damaged: true, rank: 1, revived: true }), 6);
assert.equal(notorietyDelta({ finished: true, damaged: true, dead: true, rank: 1, revived: true, newRecord: true }), 12);
assert.equal(notorietyDelta({ finished: true, rank: 1, newRecord: true }), 5);
assert.equal(notorietyDelta({ quit: true, damaged: true, revived: true, newRecord: true }), -2, 'a quit earns neither');

/** Every billing the paper can print, as found in running text. */
const BILLING_RE = new RegExp(PHRASES.PLAYER_BILLINGS.map((b) => b.full.slice(1)).join('|'));

{
  const save = makeDefaultPlayerSave();
  const build = save.builds[0];
  const engineUid = build.parts.engine.uid;
  const clean = snapshotRacerOutcome({
    finished: true, exploded: false, rank: 4, integrity: 100, brokenPartUids: [],
  }, { build });
  assert.equal(clean.finished, true);
  assert.equal(clean.dead, false);
  assert.equal(clean.damaged, false);

  const hudDead = snapshotRacerOutcome({
    finished: true, exploded: false, rank: 6, integrity: 40, brokenPartUids: [engineUid],
  }, { build });
  assert.equal(hudDead.dead, true);
  assert.equal(hudDead.finished, true);
  assert.equal(notorietyDelta(hudDead), 4);

  const wreck = snapshotRacerOutcome({
    finished: true, exploded: true, rank: 8, integrity: 0, dnfReason: DNF_REASONS.IMPACT,
  }, { build });
  assert.equal(wreck.finished, false);
  assert.equal(wreck.dead, true);

  const repaired = { exploded: false, rank: 5, integrity: 30, brokenPartUids: [], pitRepairs: 1 };
  const revived = snapshotRacerOutcome({ ...repaired, finished: true }, { build });
  assert.equal(revived.revived, true);
  assert.equal(revived.dead, false);
  assert.equal(notorietyDelta(combineHumanOutcomes([revived])), 4);
  assert.equal(snapshotRacerOutcome({ ...repaired, finished: false }, { build }).revived, false, 'the race must be finished');

  const quit = snapshotRacerOutcome({
    finished: false, dnfReason: DNF_REASONS.QUIT, integrity: 100, brokenPartUids: [],
  }, { build });
  assert.equal(quit.quit, true);
  assert.equal(notorietyDelta(quit), -5);

  const twoP = combineHumanOutcomes([
    { finished: true, rank: 5, dead: false, damaged: true, quit: false },
    { finished: true, rank: 2, dead: false, damaged: false, quit: false },
  ]);
  assert.equal(twoP.rank, 2);
}

function contestEntry(over) {
  return {
    id: over.id || `contest:${over.weekday}`,
    kind: 'contest',
    cupId: 'green-circle',
    mapId: over.mapId,
    mapName: over.mapName,
    classId: 'STANDARD',
    month: 6,
    day: over.day,
    yearOffset: 0,
    weekday: over.weekday,
    quit: Boolean(over.quit),
    finished: over.finished !== false && !over.quit,
    exploded: false,
    dead: Boolean(over.dead),
    damaged: Boolean(over.damaged),
    revived: over.revived,
    newRecord: over.newRecord,
    recordTime: over.recordTime,
    others: over.others,
    rank: over.rank ?? 4,
    winnerName: over.winnerName || 'TARMAC BLITZ',
    delta: over.delta ?? 0,
  };
}

{
  const career = sanitizeCareer({ month: 6, day: 7, yearOffset: 0 });
  assert.equal(isSaturday(career), true);
  assert.equal(buildContestGazette(career, []), null);
  issueGazetteOnCareer(career);
  assert.equal(career.gazette, null);
}

{
  const career = sanitizeCareer({
    month: 6, day: 7, yearOffset: 0,
    contestLog: [contestEntry({
      weekday: 4, day: 5, mapId: 'velocity-flats', mapName: 'VELOCITY FLATS',
      rank: 2, damaged: true, winnerName: 'TARMAC BLITZ',
    })],
  });
  const paper = issueGazetteOnCareer(career);
  assert.ok(paper);
  assert.equal(paper.kind, 'contests');
  assert.match(paper.body, BILLING_RE);
  assert.doesNotMatch(paper.body, /notoriety/i);
  assert.doesNotMatch(paper.headline, /notoriety/i);
  const stories = paper.body.split(/\n\n+/);
  assert.ok(stories.length >= 3, `expected filler stories, got ${stories.length}`);
  assert.ok(stories.filter((s) => !/garage|new driver/i.test(s)).length >= 2, 'other racers get their own stories');
  assert.equal(career.contestLog.length, 0);
}

{
  const career = sanitizeCareer({
    month: 6, day: 7, yearOffset: 0,
    contestLog: [
      contestEntry({ weekday: 0, day: 1, mapId: 'canyon-rally', mapName: 'CANYON RALLYCROSS', quit: true, finished: false, rank: null }),
      contestEntry({ weekday: 1, day: 2, mapId: 'shortcut-circuit', mapName: 'APEX SHORTCUTS', rank: 4, damaged: true }),
      contestEntry({ weekday: 2, day: 3, mapId: 'baja-bypass', mapName: 'BAJA BYPASS', rank: 3 }),
    ],
  });
  const paper = buildContestGazette(career, career.contestLog);
  const stories = paper.body.split(/\n\n+/);
  assert.equal(stories.filter((s) => BILLING_RE.test(s)).length, 3, 'every race the player entered is covered');
  assert.ok(stories.some((s) => !/garage|new driver/i.test(s)), 'a full week still covers other racers');
}

{
  const career = sanitizeCareer({ month: 6, day: 8, yearOffset: 0 });
  assert.equal(isSunday(career), true);
  assert.equal(buildTournamentGazette(career, null), null);
}

{
  const career = sanitizeCareer({ month: 6, day: 8, yearOffset: 0 });
  pushTournamentRound(career, {
    id: 'tourn:t1:0', kind: 'tournament', cupId: 'green-circle', mapId: 'canyon-rally',
    mapName: 'CANYON RALLYCROSS', month: 6, day: 7, yearOffset: 0, weekday: 6, round: 0,
    finished: true, rank: 3, winnerName: 'TARMAC BLITZ', delta: 2,
  }, { id: 't1', cupId: 'green-circle' });
  pushTournamentRound(career, {
    id: 'tourn:t1:1', kind: 'tournament', cupId: 'green-circle', mapId: 'shortcut-circuit',
    mapName: 'APEX SHORTCUTS', month: 6, day: 7, yearOffset: 0, weekday: 6, round: 1,
    quit: true, winnerName: 'APEX NOMAD', delta: -2, damaged: true,
  }, { id: 't1', cupId: 'green-circle' });
  pushTournamentRound(career, {
    id: 'tourn:t1:2', kind: 'tournament', cupId: 'green-circle', mapId: 'baja-bypass',
    mapName: 'BAJA BYPASS', month: 6, day: 7, yearOffset: 0, weekday: 6, round: 2,
    paper: true, winnerName: 'RIDGE CRAWLER', delta: 0,
  }, { id: 't1', cupId: 'green-circle' });
  finishTournamentLog(career, { championName: 'TARMAC BLITZ', playerWon: false });
  const paper = buildTournamentGazette(career, career.tournamentLog);
  assert.equal(paper.kind, 'tournament');
  assert.match(paper.body, /RIDGE CRAWLER/);
  for (const story of paper.body.split(/\n\n+/).slice(0, 4)) assert.match(story, BILLING_RE);
}

{
  const state = makeDefaultPlayerSave();
  state.career.day = 6;
  state.career.hour = 21;
  pushContestLog(state.career, contestEntry({
    weekday: 5, day: 6, mapId: 'endurance-ring', mapName: 'GRAND ENDURANCE',     rank: 1,
    delta: 3,
  }));
  const before = state.career.notoriety;
  assert.equal(before, 3);
  advanceCareerDayOnState(state);
  assert.equal(state.career.day, 7);
  assert.ok(state.career.morningReport);
  assert.ok(state.career.gazette);
  assert.equal(state.career.gazette.kind, 'contests');
  assert.equal(state.career.notoriety, before);
}

{
  const state = makeDefaultPlayerSave();
  state.career.day = 6;
  state.career.hour = 21;
  advanceCareerDayOnState(state);
  assert.equal(state.career.gazette, null);
}

{
  const state = makeDefaultPlayerSave();
  state.career.day = 7;
  state.career.hour = 21;
  advanceCareerDayOnState(state);
  assert.equal(state.career.day, 8);
  assert.equal(state.career.gazette, null);
}

{
  const wrapped = wrapGazetteLines('one two three four five', 8, (s) => s.length);
  assert.ok(wrapped.length >= 2);
  const flow = paginateGazetteBody('alpha beta gamma delta '.repeat(80), {
    lineH: 10,
    measure: (s) => s.length * 6,
    frontCols: [
      { x: 0, y: 0, w: 80, h: 40 },
      { x: 90, y: 0, w: 80, h: 40 },
      { x: 180, y: 0, w: 80, h: 40 },
    ],
    backCols: [
      { x: 0, y: 0, w: 80, h: 80 },
      { x: 90, y: 0, w: 80, h: 80 },
      { x: 180, y: 0, w: 80, h: 80 },
    ],
  });
  assert.equal(flow.pages.length, 2);
  assert.equal(flow.pages[1].side, 'back');
}

{
  const career = sanitizeCareer({
    month: 6, day: 8, yearOffset: 0,
    gazette: {
      kind: 'contests',
      headline: 'SATURDAY PAPER STILL OPEN',
      dateLabel: 'SATURDAY, JUNE 7, YEAR 1',
      body: 'Unread Saturday copy.',
      month: 6, day: 7, yearOffset: 0,
    },
    tournamentLog: {
      id: 't1', cupId: 'green-circle', classId: 'STANDARD',
      month: 6, day: 7, yearOffset: 0, championName: 'TARMAC BLITZ', playerWon: false,
      rounds: [{
        id: 'tourn:t1:0', kind: 'tournament', cupId: 'green-circle', mapId: 'canyon-rally',
        mapName: 'CANYON RALLYCROSS', month: 6, day: 7, yearOffset: 0, weekday: 6, round: 0,
        finished: true, rank: 2, winnerName: 'TARMAC BLITZ',
      }],
    },
  });
  issueGazetteOnCareer(career);
  assert.equal(career.gazette.headline, 'SATURDAY PAPER STILL OPEN');
  career.gazette = null;
  issueGazetteOnCareer(career);
  assert.equal(career.gazette.kind, 'tournament');
}

// Capitals follow the sentence, not the token.
assert.equal(fillPhrase('{P} won. {p} smiled.', { P: 'the rookie', p: 'the rookie' }), 'The rookie won. The rookie smiled.');
assert.equal(fillPhrase('At {map}, {P} won: {p} again!', { map: 'Baja', P: 'the rookie', p: 'the rookie' }), 'At Baja, the rookie won: the rookie again!');

// Phrase rules: no orphan pronouns, and the town never identifies the player.
{
  const lists = Object.entries(PHRASES).filter(([k]) => k !== 'PLAYER_BILLINGS' && k !== 'HEADLINES')
    .flatMap(([, v]) => (Array.isArray(v) ? v : Object.values(v).flat()));
  for (const line of lists) {
    assert.doesNotMatch(line, /\b(he|she|him|his|her|they|them|their)\b/i, line);
    assert.doesNotMatch(line, /Cedar Valley (driver|racer|rookie|car)/i, line);
  }
  assert.equal(new Set(lists).size, lists.length, 'no phrase is listed twice');
}

// Many issues: nothing unfilled, sentences start with capitals, headlines fit, two pages hold the body even at 4:3.
{
  const AI = VEHICLES.filter((v) => v.id.startsWith('ai_')).map((v) => v.name);
  const scale43 = 400 / GAZETTE_IMG_W;
  const cols = (defs) => defs.map((c) => ({ ...c, w: c.w * scale43, h: c.h * scale43 }));
  const backCols = GAZETTE_BACK.columns.map((c) => ({ ...c, h: c.h - (104 - c.y) })); // canvas-ui-43.js _gazetteBackColumns
  const check = (paper, label) => {
    const text = `${paper.headline}\n${paper.body}`;
    assert.doesNotMatch(text, /[{}]|undefined|null|NaN|notoriety/i, label);
    assert.doesNotMatch(paper.body, /(^|[.!?]["']?\s+)[a-z]/m, `${label}: ${paper.body}`);
    assert.ok(paper.headline.length <= 72, `${label}: headline ${paper.headline}`);
    const flow = paginateGazetteBody(paper.body, {
      lineH: 9, measure: (s) => s.length * 4.81, frontCols: cols(GAZETTE_FRONT.columns), backCols: cols(backCols),
    });
    assert.equal(flow.overflow, false, `${label}: ${paper.body.length} letters overflow the 4:3 paper`);
  };
  const outcomes = [
    { rank: 1 }, { rank: 1, dead: true, damaged: true }, { rank: 1, damaged: true, revived: true }, { rank: 3, damaged: true },
    { rank: 7, damaged: true, revived: true }, { rank: 5, dead: true, damaged: true }, { rank: 6 },
    { rank: 2, newRecord: true, recordTime: 61.237 }, { quit: true }, { quit: true, damaged: true },
    { quit: true, damaged: true, dead: true }, { finished: false, rank: null },
    { rank: 1, dead: true, damaged: true, revived: true, newRecord: true, recordTime: 125.5 },
  ];
  const headlines = new Set();
  const bodies = [];
  for (let i = 0; i < 400; i++) {
    const entry = (wd) => {
      const o = outcomes[(i * 7 + wd * 5 + Math.floor(i / 13)) % outcomes.length];
      const map = MAPS[(i + wd) % MAPS.length];
      const order = AI.map((name, k) => ({ name, rank: k + 1 })).slice(0, 7);
      return contestEntry({
        ...o, weekday: wd, day: wd + 1, mapId: map.id, mapName: map.name, winnerName: o.rank === 1 ? 'SOME USER' : AI[(i + wd) % AI.length],
        others: order.map((r, k) => ({ ...r, name: AI[(i + wd + k) % AI.length], out: k === 6 })),
      });
    };
    const day = 7 + 7 * (i % 3);
    const saturday = sanitizeCareer({ month: 6, day, yearOffset: i % 50 });
    const log = Array.from({ length: 1 + (i % 6) }, (_, wd) => entry(wd));
    const paper = buildContestGazette(saturday, log);
    check(paper, `contest ${i}`);
    assert.doesNotMatch(paper.body, /SOME USER/, 'the player is always billed, never printed by account name');
    for (const e of log) if (e.rank !== 1) assert.ok(paper.body.includes(e.winnerName), 'each winner is named');
    headlines.add(paper.headline);
    bodies.push(paper.body);
    const cup = buildTournamentGazette(saturday, {
      id: `t${i}`, cupId: ['green-circle', 'blue-square', 'black-diamond'][i % 3], championName: AI[i % AI.length], playerWon: i % 5 === 0,
      rounds: Array.from({ length: 6 }, (_, r) => ({ ...entry(r), kind: 'tournament', round: r, paper: i % 4 === 0 && r > 3 })),
    });
    check(cup, `tournament ${i}`);
    bodies.push(cup.body);
  }
  const all = bodies.join('\n');
  for (const b of PHRASES.PLAYER_BILLINGS) assert.ok(all.includes(b.full.slice(1)), `${b.full} is used`);
  assert.ok(headlines.size > 100, 'headlines vary');
  assert.ok(bodies.filter((b) => b.length <= GAZETTE_BODY_TARGET).length > bodies.length * 0.8);
}

// A record outside contests: Notoriety once, and a Saturday paper of its own.
{
  const career = sanitizeCareer({ month: 6, day: 7, yearOffset: 0 });
  const record = { id: 'tt:a', mapId: 'baja-bypass', mapName: 'BAJA BYPASS', month: 6, day: 3, yearOffset: 0, weekday: 2, recordTime: 44.219 };
  assert.equal(pushMapRecord(career, record), true);
  assert.equal(pushMapRecord(career, record), false);
  assert.equal(career.notoriety, 2);
  const saved = sanitizeCareer(JSON.parse(JSON.stringify(career)));
  assert.equal(saved.recordLog.length, 1, 'the record survives a save');
  const paper = issueGazetteOnCareer(saved);
  assert.match(paper.body, /0:44\.21/);
  assert.match(paper.body, BILLING_RE);
  assert.match(paper.headline, /BAJA BYPASS/);
  assert.equal(saved.recordLog.length, 0);
}

// New #1: beats every row on the board, seeded rivals included. A tie is not a record.
{
  const raw = new sqlite3.Database(':memory:');
  const call = (fn) => (sql, params = []) => new Promise((resolve, reject) => {
    raw[fn](sql, params, function done(err, rows) { if (err) reject(err); else resolve(fn === 'run' ? { lastID: this.lastID } : rows); });
  });
  const db = { run: call('run'), get: call('get'), all: call('all') };
  await new Promise((resolve, reject) => raw.exec(fs.readFileSync('db/init.sql', 'utf8'), (err) => (err ? reject(err) : resolve())));
  await db.run('INSERT INTO users (id, username, formbar_id) VALUES (1, ?, ?)', ['TestDriver', 1001]);
  const mapId = 'baja-bypass';
  const best = MAP_PAR_TIMES[mapId] * 0.94;
  const post = (finishTime) => recordServerRaceLeaderboardEntry(db, { mapId, userId: 1, finishTime });
  assert.equal((await post(best + 1)).newRecord, false, 'the top rival still holds the board');
  assert.equal((await post(best - 1)).newRecord, true);
  assert.equal((await post(best - 1)).newRecord, false, 'a tie is not a new record');
  assert.equal((await post(best - 2)).newRecord, true, 'beating your own record counts');
  assert.equal(await isNewMapRecord(db, 'not-a-race-map', 1), false);
  raw.close();
}

console.log('notoriety and gazette checks passed');
