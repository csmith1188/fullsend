// Hidden Notoriety scoring, Gazette skip/filler rules, and Saturday/Sunday issue order.
import assert from 'node:assert/strict';
import { DNF_REASONS } from '../public/src/config.js';
import {
  snapshotRacerOutcome,
  combineHumanOutcomes,
  notorietyDelta,
  pushContestLog,
  pushTournamentRound,
  finishTournamentLog,
} from '../public/src/notoriety.js';
import {
  PLAYER_BILLING,
  buildContestGazette,
  buildTournamentGazette,
  issueGazetteOnCareer,
} from '../public/src/gazette.js';
import { paginateGazetteBody, wrapGazetteLines } from '../public/src/gazette-layout.js';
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
  assert.match(paper.body, new RegExp(PLAYER_BILLING));
  assert.doesNotMatch(paper.body, /notoriety/i);
  assert.doesNotMatch(paper.headline, /notoriety/i);
  const stories = paper.body.split(/\n\n+/);
  assert.ok(stories.length >= 3, `expected filler stories, got ${stories.length}`);
  assert.match(paper.body, /does not invent a driver who was not there|night the garage stayed home/);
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
  assert.equal(stories.length, 3);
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
  assert.match(paper.body, /remaining field ran the round without the garage car/);
  assert.match(paper.body, new RegExp(PLAYER_BILLING));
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

console.log('notoriety and gazette checks passed');
