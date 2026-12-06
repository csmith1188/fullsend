const path = require('path');
const sqlite3 = require('sqlite3').verbose();

const dbPath = path.join(__dirname, 'database.db');
const db = new sqlite3.Database(dbPath);

function runSql(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function onRun(err) {
      if (err) reject(err);
      else resolve({ lastID: this.lastID, changes: this.changes });
    });
  });
}

function allSql(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => {
      if (err) reject(err);
      else resolve(rows || []);
    });
  });
}

async function main() {
  const cols = await allSql('PRAGMA table_info(player_saves)');
  const hasRev = cols.some((col) => col.name === 'save_revision');
  if (!hasRev) {
    await runSql('ALTER TABLE player_saves ADD COLUMN save_revision INTEGER NOT NULL DEFAULT 0');
    console.log('Migration 009: added player_saves.save_revision column');
  } else {
    console.log('Migration 009: player_saves.save_revision already exists');
  }

  await runSql(`
    CREATE TABLE IF NOT EXISTS race_sessions (
      user_id INTEGER NOT NULL,
      mode TEXT NOT NULL,
      race_id TEXT NOT NULL,
      round INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'STARTED',
      client_request_id TEXT,
      descriptor_json TEXT NOT NULL,
      meta_json TEXT NOT NULL DEFAULT '{}',
      committed_break_uids_json TEXT NOT NULL DEFAULT '[]',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (user_id, mode, race_id, round),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )
  `);

  await runSql(`
    CREATE INDEX IF NOT EXISTS idx_race_sessions_user_mode_status
      ON race_sessions(user_id, mode, status)
  `);

  await runSql(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_race_sessions_client_req
      ON race_sessions(user_id, mode, client_request_id)
      WHERE client_request_id IS NOT NULL
  `);

  await runSql(`
    CREATE TABLE IF NOT EXISTS race_settlement_receipts (
      user_id INTEGER NOT NULL,
      mode TEXT NOT NULL,
      race_id TEXT NOT NULL,
      round INTEGER NOT NULL DEFAULT 0,
      input_digest TEXT NOT NULL,
      status TEXT NOT NULL,
      payout INTEGER NOT NULL DEFAULT 0,
      balance_before INTEGER,
      balance_after INTEGER,
      response_json TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (user_id, mode, race_id, round),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )
  `);

  console.log('Migration 009: ensured race_sessions and race_settlement_receipts tables');
  db.close();
}

main().catch((err) => {
  console.error('Migration 009 failed:', err);
  db.close();
  process.exit(1);
});
