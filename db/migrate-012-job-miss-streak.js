const path = require('path');
const sqlite3 = require('sqlite3').verbose();

const dbPath = path.join(__dirname, 'database.db');
const db = new sqlite3.Database(dbPath);

db.all('PRAGMA table_info(player_saves)', (err, rows) => {
  if (err) {
    console.error('Migration 012 error inspecting player_saves:', err);
    db.close();
    process.exit(1);
  }

  const hasJobMissStreak = Array.isArray(rows) && rows.some((col) => col.name === 'job_miss_streak');
  if (hasJobMissStreak) {
    console.log('Migration 012: player_saves.job_miss_streak already exists');
    db.close();
    return;
  }

  db.run(
    'ALTER TABLE player_saves ADD COLUMN job_miss_streak INTEGER NOT NULL DEFAULT 0',
    (alterErr) => {
      if (alterErr) {
        console.error('Migration 012 failed:', alterErr);
        db.close();
        process.exit(1);
      }
      console.log('Migration 012: added player_saves.job_miss_streak column');
      db.close();
    }
  );
});
