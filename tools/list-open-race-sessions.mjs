// Read-only: list race sessions that are still open (STARTED / FINISHING) and the physics version
// each was issued under. Run it before deploying or rolling back physics (see PHYSICS_ROLLOUT.md).
//
//   node tools/list-open-race-sessions.mjs                 uses db/database.db
//   node tools/list-open-race-sessions.mjs --db path/to/copy.db
//
// Opens the database read-only and never writes to it.

import sqlite3 from 'sqlite3';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argIdx = process.argv.indexOf('--db');
const dbPath = path.resolve(argIdx > 0 ? process.argv[argIdx + 1] : path.join(ROOT, 'db', 'database.db'));
if (!fs.existsSync(dbPath)) {
  console.error(`No database at ${dbPath}`);
  process.exit(2);
}

const db = new sqlite3.Database(dbPath, sqlite3.OPEN_READONLY);
const all = (sql, params = []) => new Promise((resolve, reject) => db.all(sql, params, (e, rows) => (e ? reject(e) : resolve(rows))));

try {
  const rows = await all(
    `SELECT user_id, mode, race_id, round, status, descriptor_json, updated_at
       FROM race_sessions
      WHERE status IN ('STARTED', 'FINISHING')
      ORDER BY updated_at DESC`
  );
  if (!rows.length) {
    console.log(`No open race sessions in ${dbPath}.`);
  } else {
    const byKey = {};
    console.log(`${rows.length} open race session(s) in ${dbPath}:\n`);
    console.log('user_id  mode          status     version  compat                         updated_at           race_id:round');
    for (const r of rows) {
      let d = {};
      try { d = JSON.parse(r.descriptor_json || '{}'); } catch { /* unreadable descriptor */ }
      const version = d.version ?? '?';
      const compat = d.compat || '(none: pre-v5)';
      byKey[`v${version}`] = (byKey[`v${version}`] || 0) + 1;
      console.log(
        `${String(r.user_id).padEnd(8)} ${String(r.mode).padEnd(13)} ${String(r.status).padEnd(10)} ${String(version).padEnd(8)} ${String(compat).slice(0, 30).padEnd(30)} ${String(r.updated_at).padEnd(20)} ${r.race_id}:${r.round}`
      );
    }
    console.log(`\nBy physics version: ${Object.entries(byKey).map(([k, n]) => `${k} ${n}`).join(', ')}`);
  }
} finally {
  db.close();
}
