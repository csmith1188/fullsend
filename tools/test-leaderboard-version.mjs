// Leaderboard physics versions (decision D1): times set under older physics stay in the
// table but are archived; boards, records and rivals use the current version only.
// Runs on an in-memory SQLite database, never on db/database.db.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import sqlite3 from 'sqlite3';
import { SIM_PROTOCOL_VERSION } from '../public/src/race-sim.js';
import { MAPS } from '../public/src/track-data.js';
import {
  LEADERBOARD_PHYSICS_VERSION,
  LEGACY_PHYSICS_VERSION,
  MAP_PAR_TIMES,
  ensureLeaderboardSchema,
  getBoardForMap,
  recordServerRaceLeaderboardEntry,
} from '../server/leaderboard-service.mjs';

process.env.FULLSEND_REPLAYS_DIR = fs.mkdtempSync(`${process.env.TEMP || process.env.TMPDIR || '/tmp'}/fullsend-lbv-`);

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`  ok  ${name}`);
}

function memoryDb() {
  const raw = new sqlite3.Database(':memory:');
  const wrap = (method) => (sql, params = []) => new Promise((resolve, reject) => {
    raw[method](sql, params, function cb(err, rows) {
      if (err) reject(err);
      else resolve(method === 'run' ? { lastID: this.lastID, changes: this.changes } : rows);
    });
  });
  return { run: wrap('run'), get: wrap('get'), all: wrap('all'), close: () => new Promise((r) => raw.close(r)) };
}

const apiSrc = fs.readFileSync(new URL('../routes/api.js', import.meta.url), 'utf8');

await test('every copy of the board version and par times agrees', () => {
  assert.equal(LEADERBOARD_PHYSICS_VERSION, SIM_PROTOCOL_VERSION);
  assert.equal(LEGACY_PHYSICS_VERSION, 4);
  const apiVersion = Number(apiSrc.match(/const LEADERBOARD_PHYSICS_VERSION = (\d+);/)?.[1]);
  assert.equal(apiVersion, SIM_PROTOCOL_VERSION, 'routes/api.js LEADERBOARD_PHYSICS_VERSION');
  const block = apiSrc.match(/const MAP_PAR_TIMES = \{([\s\S]*?)\};/)?.[1] || '';
  const apiPars = Object.fromEntries([...block.matchAll(/'([\w-]+)':\s*([\d.]+)/g)].map((m) => [m[1], Number(m[2])]));
  assert.deepEqual(apiPars, MAP_PAR_TIMES, 'routes/api.js MAP_PAR_TIMES matches server/leaderboard-service.mjs');
  assert.deepEqual(Object.keys(MAP_PAR_TIMES).sort(), MAPS.map((m) => m.id).sort(), 'one par time per race map');
  // The client's fallback board (leaderboards.js) seeds from MAPS[].parTime.
  for (const m of MAPS) assert.equal(m.parTime, MAP_PAR_TIMES[m.id], `track-data.js parTime for ${m.id} matches MAP_PAR_TIMES`);
  const init = fs.readFileSync(new URL('../db/init.sql', import.meta.url), 'utf8');
  assert.match(init, /physics_version INTEGER NOT NULL DEFAULT 4/);
});

await test('a pre-v5 table is upgraded additively; old rows are archived, not deleted', async () => {
  const db = memoryDb();
  // The table as it stood before physics v5.
  await db.run(`CREATE TABLE leaderboard_entries (
    id INTEGER PRIMARY KEY AUTOINCREMENT, map_id TEXT NOT NULL, user_id INTEGER, player_name TEXT NOT NULL,
    build_name TEXT NOT NULL, total_time REAL NOT NULL, best_lap REAL NOT NULL, is_rival INTEGER NOT NULL DEFAULT 0,
    is_wet INTEGER NOT NULL DEFAULT 0, weather TEXT NOT NULL DEFAULT 'clear', replay_path TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP)`);
  await db.run(`INSERT INTO leaderboard_entries (map_id, user_id, player_name, build_name, total_time, best_lap, is_rival)
    VALUES ('canyon-rally', 7, 'OLDTIMER', 'V4 RIG', 30.0, 10.0, 0), ('canyon-rally', NULL, 'APEX GHOST', 'PRO SPEC', 63.9, 21.3, 1)`);

  await ensureLeaderboardSchema(db);
  await ensureLeaderboardSchema(db); // idempotent
  const legacy = await db.all('SELECT physics_version FROM leaderboard_entries');
  assert.deepEqual(legacy.map((r) => r.physics_version), [4, 4]);

  // A board from the version just before this one: a player's record and a rival.
  const prev = SIM_PROTOCOL_VERSION - 1;
  await db.run(`INSERT INTO leaderboard_entries (map_id, user_id, player_name, build_name, total_time, best_lap, is_rival, physics_version)
    VALUES ('canyon-rally', 7, 'LASTVERSION', 'PREV RIG', 40.0, 13.0, 0, ?), ('canyon-rally', NULL, 'APEX GHOST', 'PRO SPEC', 45.0, 15.0, 1, ?)`, [prev, prev]);
  const archived = await db.all('SELECT * FROM leaderboard_entries ORDER BY id');

  // First view seeds rivals for the current physics; older, faster times are not shown.
  const board = await getBoardForMap(db, 'canyon-rally', 7);
  assert.equal(board.length, 5);
  assert.ok(board.every((r) => r.isRival), 'only current-version rivals so far');
  assert.ok(!board.some((r) => r.name === 'OLDTIMER' || r.name === 'LASTVERSION'));

  const rec = await recordServerRaceLeaderboardEntry(db, {
    mapId: 'canyon-rally', userId: 7, playerName: 'NEWTIMER', buildName: 'NEW RIG', finishTime: 50, bestLapTime: 16,
    replayPayload: { inputs: [] },
  });
  const row = await db.get('SELECT physics_version, replay_path FROM leaderboard_entries WHERE id = ?', [rec.insertedId]);
  assert.equal(row.physics_version, SIM_PROTOCOL_VERSION);
  assert.ok(row.replay_path, 'top-5 replay saved');
  const saved = JSON.parse(fs.readFileSync(`${process.env.FULLSEND_REPLAYS_DIR}/${row.replay_path}`, 'utf8'));
  assert.equal(saved.simProtocolVersion, SIM_PROTOCOL_VERSION);
  assert.ok(saved.simCompat.startsWith(`v${SIM_PROTOCOL_VERSION}-`));

  const after = await getBoardForMap(db, 'canyon-rally', 7);
  assert.equal(after[0].name, 'NEWTIMER');
  assert.ok(after[0].isPlayer);
  const counts = await db.all('SELECT physics_version v, COUNT(*) n FROM leaderboard_entries GROUP BY physics_version ORDER BY v');
  assert.deepEqual(counts.map((c) => [c.v, c.n]), [[4, 2], [prev, 2], [SIM_PROTOCOL_VERSION, 6]], 'archived rows kept beside the new board');
  assert.deepEqual(await db.all('SELECT * FROM leaderboard_entries WHERE physics_version < ? ORDER BY id', [SIM_PROTOCOL_VERSION]), archived, 'archived rows untouched');
  await db.close();
});

await test('dev and custom maps never get a board row', async () => {
  const db = memoryDb();
  await db.run(fs.readFileSync(new URL('../db/init.sql', import.meta.url), 'utf8')
    .match(/CREATE TABLE IF NOT EXISTS leaderboard_entries[\s\S]*?\n\);/)[0]);
  const rec = await recordServerRaceLeaderboardEntry(db, { mapId: 'proving-ground', userId: 1, finishTime: 10 });
  assert.equal(rec.insertedId, null);
  await db.close();
});

fs.rmSync(process.env.FULLSEND_REPLAYS_DIR, { recursive: true, force: true });
console.log(`\nLeaderboard versions: all ${passed} checks passed.`);
