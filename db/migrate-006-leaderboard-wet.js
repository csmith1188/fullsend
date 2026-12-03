const path = require('path');
const sqlite3 = require('sqlite3').verbose();

const dbPath = path.join(__dirname, 'database.db');
const db = new sqlite3.Database(dbPath);

db.all('PRAGMA table_info(leaderboard_entries)', (err, rows) => {
  if (err) {
    console.error('Migration error inspecting leaderboard_entries:', err);
    db.close();
    process.exit(1);
  }

  const hasIsWet = Array.isArray(rows) && rows.some((col) => col.name === 'is_wet');
  if (hasIsWet) {
    console.log('Migration 006: leaderboard_entries.is_wet already exists');
    db.close();
    return;
  }

  db.run('ALTER TABLE leaderboard_entries ADD COLUMN is_wet INTEGER NOT NULL DEFAULT 0', (alterErr) => {
    if (alterErr) {
      console.error('Migration 006 failed:', alterErr);
      db.close();
      process.exit(1);
    }
    console.log('Migration 006: added leaderboard_entries.is_wet column');
    db.close();
  });
});
