const path = require('path');
const sqlite3 = require('sqlite3').verbose();

const dbPath = path.join(__dirname, 'database.db');
const db = new sqlite3.Database(dbPath);

db.run(
  `CREATE TABLE IF NOT EXISTS user_settings (
    user_id INTEGER PRIMARY KEY,
    settings_json TEXT NOT NULL DEFAULT '{}',
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  )`,
  (err) => {
    if (err) {
      console.error('Migration 011 failed:', err);
      db.close();
      process.exit(1);
    }
    db.close((closeErr) => {
      if (closeErr) {
        console.error('Migration 011 close error:', closeErr);
        process.exit(1);
      }
      console.log('Migration 011: ensured user_settings table');
    });
  }
);
