import assert from 'node:assert/strict';
import sqlite3 from 'sqlite3';
import { addCupClear, getHighestClearedClassId, CLASS_TROPHY_METAL } from '../public/src/track-data.js';
import { recordTournamentWin, loadPlayerSave } from '../server/player-service.mjs';

let clears = {};
clears = addCupClear(clears, 'green-circle', 'LOW');
assert.equal(getHighestClearedClassId(clears, 'green-circle'), 'LOW');
assert.equal(CLASS_TROPHY_METAL.LOW, 'bronze');
clears = addCupClear(clears, 'green-circle', 'LOW');
assert.equal(clears['green-circle'].LOW, 2);
clears = addCupClear(clears, 'green-circle', 'HIGH');
assert.equal(getHighestClearedClassId(clears, 'green-circle'), 'HIGH');
assert.equal(CLASS_TROPHY_METAL.HIGH, 'gold');
clears = addCupClear(clears, 'blue-square', 'STD');
assert.equal(getHighestClearedClassId(clears, 'blue-square'), 'STANDARD');
assert.equal(CLASS_TROPHY_METAL.STANDARD, 'silver');
assert.equal(getHighestClearedClassId(clears, 'black-diamond'), null);
const bogus = addCupClear(clears, 'not-a-cup', 'LOW');
assert.deepEqual(bogus, clears);

const rawDb = new sqlite3.Database(':memory:');
const run = (sql, params = []) => new Promise((resolve, reject) => {
  rawDb.run(sql, params, function (err) {
    if (err) reject(err);
    else resolve(this);
  });
});
const get = (sql, params = []) => new Promise((resolve, reject) => {
  rawDb.get(sql, params, (err, row) => (err ? reject(err) : resolve(row)));
});
const db = { run, get };

await run(`CREATE TABLE player_saves (
  user_id INTEGER PRIMARY KEY,
  money INTEGER NOT NULL DEFAULT 2500,
  garage_bays INTEGER NOT NULL DEFAULT 1,
  active_build_idx INTEGER NOT NULL DEFAULT 0,
  builds_json TEXT NOT NULL,
  inventory_json TEXT NOT NULL,
  cup_clears_json TEXT NOT NULL DEFAULT '{}',
  has_job INTEGER NOT NULL DEFAULT 1,
  job_miss_streak INTEGER NOT NULL DEFAULT 0,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
)`);

const first = await recordTournamentWin(db, 7, 'black-diamond', 'LOW');
assert.equal(first.ok, true);
assert.equal(first.player.cupClears['black-diamond'].LOW, 1);
const second = await recordTournamentWin(db, 7, 'black-diamond', 'STANDARD');
assert.equal(getHighestClearedClassId(second.player.cupClears, 'black-diamond'), 'STANDARD');
const loaded = await loadPlayerSave(db, 7);
assert.equal(loaded.cupClears['black-diamond'].LOW, 1);
assert.equal(loaded.cupClears['black-diamond'].STANDARD, 1);
assert.equal(loaded.money, 2500);
const bad = await recordTournamentWin(db, 7, 'nope', 'HIGH');
assert.equal(bad.ok, false);
assert.equal(bad.player.cupClears['black-diamond'].STANDARD, 1);

rawDb.close();
console.log('cup clear checks passed');
