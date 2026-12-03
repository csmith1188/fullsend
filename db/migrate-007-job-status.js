const path = require('path');
const sqlite3 = require('sqlite3').verbose();

const dbPath = path.join(__dirname, 'database.db');
const db = new sqlite3.Database(dbPath);

db.all('PRAGMA table_info(player_saves)', (err, rows) => {
  if (err) {
    console.error('Migration error inspecting player_saves:', err);
    db.close();
    process.exit(1);
  }

  const hasJobCol = Array.isArray(rows) && rows.some((col) => col.name === 'has_job');
  if (hasJobCol) {
    console.log('Migration 007: player_saves.has_job already exists');
    db.close();
    return;
  }

  db.run('ALTER TABLE player_saves ADD COLUMN has_job INTEGER NOT NULL DEFAULT 1', (alterErr) => {
    if (alterErr) {
      console.error('Migration 007 failed:', alterErr);
      db.close();
      process.exit(1);
    }
    console.log('Migration 007: added player_saves.has_job column');
    db.close();
  });
});
