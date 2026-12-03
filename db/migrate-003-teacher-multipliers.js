const path = require('path');
const sqlite3 = require('sqlite3').verbose();

const dbPath = path.join(__dirname, 'database.db');
const db = new sqlite3.Database(dbPath);

db.all('PRAGMA table_info(class_settings)', (err, rows) => {
  if (err) {
    console.error('Migration 003 error inspecting class_settings:', err);
    db.close();
    process.exit(1);
  }

  const cols = new Set((rows || []).map((c) => c.name));
  const alters = [];
  if (!cols.has('complexity_multiplier')) {
    alters.push('ALTER TABLE class_settings ADD COLUMN complexity_multiplier REAL NOT NULL DEFAULT 1');
  }
  if (!cols.has('job_reward')) {
    alters.push('ALTER TABLE class_settings ADD COLUMN job_reward INTEGER NOT NULL DEFAULT 100');
  }

  if (alters.length === 0) {
    console.log('Migration 003: class_settings complexity_multiplier and job_reward already exist');
    db.close();
    return;
  }

  db.serialize(() => {
    for (const sql of alters) {
      db.run(sql, (alterErr) => {
        if (alterErr) {
          console.error('Migration 003 failed:', alterErr);
          db.close();
          process.exit(1);
        }
      });
    }
    db.close((closeErr) => {
      if (closeErr) {
        console.error('Migration 003 close error:', closeErr);
        process.exit(1);
      }
      console.log('Migration 003: added complexity_multiplier and job_reward to class_settings');
    });
  });
});
