const sqlite3 = require('sqlite3');
const path = require('path');

const dbPath = path.resolve(__dirname, 'database.db');
const db = new sqlite3.Database(dbPath);

function all(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => err ? reject(err) : resolve(rows || []));
  });
}

function run(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function (err) {
      if (err) reject(err);
      else resolve({ changes: this.changes, lastID: this.lastID });
    });
  });
}

async function main() {
  const columns = await all('PRAGMA table_info(race_sessions)');
  const names = new Set(columns.map((c) => c.name));
  if (!names.has('owner_token')) {
    await run('ALTER TABLE race_sessions ADD COLUMN owner_token TEXT');
  }
  if (!names.has('owner_heartbeat')) {
    await run('ALTER TABLE race_sessions ADD COLUMN owner_heartbeat DATETIME');
  }
  await run('CREATE INDEX IF NOT EXISTS idx_race_sessions_owner ON race_sessions(owner_token, owner_heartbeat)');
  console.log('Migration 010: private room ownership columns ensured');
  db.close();
}

main().catch((err) => {
  console.error('Migration 010 failed:', err);
  db.close();
  process.exit(1);
});
