// Ledger verification: itemized `ledger_entries` rows written atomically with player saves,
// FaceSpace per-item sales, job-pay merging, totals, and career reset clearing.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sqlite3 from 'sqlite3';
import {
  loadPlayerSave,
  loadPlayerStateUnlocked,
  savePlayerStateUnlocked,
  buyRainforestPart,
  creditMoney,
  applyFaceSpaceSalesToState,
  getLedger,
  recordLedgerAdjustment,
  resetCareer,
  ensureCareer,
  createPartInstance,
} from '../server/player-service.mjs';
import { recordLedger, sanitizeCareer, LEDGER_CATEGORY_IDS } from '../public/src/career-calendar.js';


const here = path.dirname(fileURLToPath(import.meta.url));
const initSql = fs.readFileSync(path.join(here, '..', 'db', 'init.sql'), 'utf-8');

function makeDb() {
  const raw = new sqlite3.Database(':memory:');
  const wrap = (method) => (sql, params = []) => new Promise((resolve, reject) => {
    raw[method](sql, params, function onDone(err, out) {
      if (err) reject(err);
      else resolve(method === 'run' ? this : out);
    });
  });
  const exec = (sql) => new Promise((resolve, reject) => raw.exec(sql, (err) => (err ? reject(err) : resolve())));
  return { run: wrap('run'), get: wrap('get'), all: wrap('all'), exec, close: () => new Promise((r) => raw.close(r)) };
}

const rowsFor = (db, userId) => db.all('SELECT * FROM ledger_entries WHERE user_id = ? ORDER BY id', [userId]);

async function main() {
  const db = makeDb();
  await db.exec(initSql);
  const userId = 7;
  await db.run('INSERT INTO users (id, username) VALUES (?, ?)', [userId, 'ledger_tester']);
  await loadPlayerSave(db, userId);

  // 1. pendingLedger survives ensureCareer re-sanitizing, and is never persisted to career_json.
  {
    const career = sanitizeCareer({});
    recordLedger(career, { kind: 'spent', amount: 40, label: 'BOLT' });
    const again = sanitizeCareer(career);
    assert.equal(again.pendingLedger.length, 1);
    assert.deepEqual(
      { category: again.pendingLedger[0].category, amount: again.pendingLedger[0].amount },
      { category: 'PURCHASES', amount: -40 }
    );
  }

  // 2. Rainforest purchase -> one PURCHASES row of -price.
  const buy = await buyRainforestPart(db, userId, { partId: 'tires_36', qualityId: 'STANDARD' });
  assert.equal(buy.ok, true, buy.error);
  let rows = await rowsFor(db, userId);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].category, 'PURCHASES');
  assert.equal(rows[0].amount, -buy.price);
  const stored = await db.get('SELECT career_json FROM player_saves WHERE user_id = ?', [userId]);
  assert.equal(JSON.parse(stored.career_json).pendingLedger, undefined, 'pendingLedger must not be persisted');

  // 3. Job pay merges into one row per day (qty counts answers).
  await creditMoney(db, userId, 25, { kind: 'wages', label: 'JOB PAY' });
  await creditMoney(db, userId, 30, { kind: 'wages', label: 'JOB PAY' });
  rows = await rowsFor(db, userId);
  const wages = rows.filter((r) => r.category === 'WAGES');
  assert.equal(wages.length, 1);
  assert.equal(wages[0].amount, 55);
  assert.equal(wages[0].qty, 2);
  // Plain creditMoney (no ledger meta) records nothing.
  await creditMoney(db, userId, 10);
  assert.equal((await rowsFor(db, userId)).length, rows.length);

  // 4. FaceSpace sales -> one SALES row per item.
  {
    const state = await loadPlayerStateUnlocked(db, userId);
    const a = createPartInstance('tires_36', 'STANDARD', false);
    const b = createPartInstance('tires_36', 'LOW', false);
    a.listedForSale = true;
    b.listedForSale = true;
    state.inventory.push(a, b);
    const realRandom = Math.random;
    Math.random = () => 0;
    let res;
    try {
      res = applyFaceSpaceSalesToState(state);
    } finally {
      Math.random = realRandom;
    }
    ensureCareer(state); // re-sanitize must keep queued rows
    await savePlayerStateUnlocked(db, userId, state);
    const sales = (await rowsFor(db, userId)).filter((r) => r.category === 'SALES');
    assert.equal(sales.length, res.sold.length);
    assert.ok(sales.length >= 2);
    assert.equal(sales.reduce((s, r) => s + r.amount, 0), res.totalEarned);
    assert.match(sales[0].label, /\(/, 'Sale label should include quality');
  }

  // 5. Teacher-style adjustment keeps its sign.
  await recordLedgerAdjustment(db, userId, { amount: -100, label: 'TEACHER ADJUST' });

  // 6. getLedger totals match the rows.
  const ledger = await getLedger(db, userId);
  rows = await rowsFor(db, userId);
  assert.equal(ledger.totalCount, rows.length);
  assert.equal(ledger.entries[0].id, rows[rows.length - 1].id, 'Newest first');
  for (const cat of LEDGER_CATEGORY_IDS) {
    const catRows = rows.filter((r) => r.category === cat);
    const inSum = catRows.filter((r) => r.amount > 0).reduce((s, r) => s + r.amount, 0);
    const outSum = catRows.filter((r) => r.amount < 0).reduce((s, r) => s - r.amount, 0);
    assert.equal(ledger.categories[cat].in, inSum, `${cat} in`);
    assert.equal(ledger.categories[cat].out, outSum, `${cat} out`);
  }
  assert.equal(ledger.categories.ADJUSTMENTS.out, 100);

  // 7. Career reset clears the ledger.
  await resetCareer(db, userId);
  assert.equal((await rowsFor(db, userId)).length, 0);

  await db.close();
  console.log('test-ledger: all checks passed');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
