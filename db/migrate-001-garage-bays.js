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

  const hasGarageBays = Array.isArray(rows) && rows.some((col) => col.name === 'garage_bays');
  if (hasGarageBays) {
    console.log('Migration 001: player_saves.garage_bays already exists');
    db.close();
    return;
  }

  db.run('ALTER TABLE player_saves ADD COLUMN garage_bays INTEGER NOT NULL DEFAULT 1', (alterErr) => {
    if (alterErr) {
      console.error('Migration 001 failed:', alterErr);
      db.close();
      process.exit(1);
    }
    console.log('Migration 001: added player_saves.garage_bays column');
    db.close();
  });
});
