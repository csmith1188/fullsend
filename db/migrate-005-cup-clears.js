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

  const hasCupClears = Array.isArray(rows) && rows.some((col) => col.name === 'cup_clears_json');
  if (hasCupClears) {
    console.log('Migration 005: player_saves.cup_clears_json already exists');
    db.close();
    return;
  }

  db.run("ALTER TABLE player_saves ADD COLUMN cup_clears_json TEXT NOT NULL DEFAULT '{}'", (alterErr) => {
    if (alterErr) {
      console.error('Migration 005 failed:', alterErr);
      db.close();
      process.exit(1);
    }
    console.log('Migration 005: added player_saves.cup_clears_json column');
    db.close();
  });
});
