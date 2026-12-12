const path = require('path');
const sqlite3 = require('sqlite3').verbose();

const dbPath = path.join(__dirname, 'database.db');
const db = new sqlite3.Database(dbPath);

db.all('PRAGMA table_info(player_saves)', (err, rows) => {
  if (err) {
    console.error('Migration 017 error inspecting player_saves:', err);
    db.close();
    process.exit(1);
  }

  const hasCol = Array.isArray(rows) && rows.some((col) => col.name === 'career_json');
  if (hasCol) {
    console.log('Migration 017: player_saves.career_json already exists');
    db.close();
    return;
  }

  db.run(
    "ALTER TABLE player_saves ADD COLUMN career_json TEXT NOT NULL DEFAULT '{}'",
    (alterErr) => {
      if (alterErr) {
        console.error('Migration 017 failed:', alterErr);
        db.close();
        process.exit(1);
      }
      console.log('Migration 017: added player_saves.career_json column');
      db.close();
    }
  );
});
