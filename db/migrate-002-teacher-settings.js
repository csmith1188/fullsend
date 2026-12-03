const path = require('path');
const sqlite3 = require('sqlite3').verbose();

const dbPath = path.join(__dirname, 'database.db');
const db = new sqlite3.Database(dbPath);

const statements = [
  `CREATE TABLE IF NOT EXISTS class_settings (
      scope_key TEXT PRIMARY KEY,
      online_class_only INTEGER NOT NULL DEFAULT 0,
      quiz_override_enabled INTEGER NOT NULL DEFAULT 0,
      quiz_override_url TEXT NOT NULL DEFAULT '',
      updated_by INTEGER,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
  )`,
  `CREATE TABLE IF NOT EXISTS teacher_preferences (
      user_id INTEGER PRIMARY KEY,
      quiz_bypass_enabled INTEGER NOT NULL DEFAULT 1,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  )`,
];

db.serialize(() => {
  for (const sql of statements) {
    db.run(sql, (err) => {
      if (err) {
        console.error('Migration 002 failed:', err);
        db.close();
        process.exit(1);
      }
    });
  }
  db.close((err) => {
    if (err) {
      console.error('Migration 002 close error:', err);
      process.exit(1);
    }
    console.log('Migration 002: ensured class_settings and teacher_preferences tables');
  });
});
