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

async function main() {
  await runSql(`
    CREATE TABLE IF NOT EXISTS digipog_rewards (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      receipt_id TEXT NOT NULL UNIQUE,
      user_id INTEGER NOT NULL,
      recipient_formbar_id INTEGER NOT NULL,
      mode TEXT NOT NULL,
      race_id TEXT NOT NULL,
      round INTEGER NOT NULL DEFAULT 0,
      payout INTEGER NOT NULL,
      reward_percent REAL NOT NULL,
      amount INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'PENDING',
      attempts INTEGER NOT NULL DEFAULT 0,
      last_http_status INTEGER,
      last_error TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      awarded_at DATETIME,
      UNIQUE (user_id, mode, race_id, round),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )
  `);

  await runSql(`
    CREATE INDEX IF NOT EXISTS idx_digipog_rewards_status
      ON digipog_rewards(status, updated_at)
  `);

  console.log('Migration 014: ensured digipog_rewards table and index');
  db.close();
}

main().catch((err) => {
  console.error('Migration 014 failed:', err);
  db.close();
  process.exit(1);
});
