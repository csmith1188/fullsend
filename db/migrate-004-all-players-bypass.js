const path = require('path');
const sqlite3 = require('sqlite3').verbose();

const dbPath = path.join(__dirname, 'database.db');
const db = new sqlite3.Database(dbPath);

db.all('PRAGMA table_info(class_settings)', (err, rows) => {
  if (err) {
    console.error('Migration 004 error inspecting class_settings:', err);
    db.close();
    process.exit(1);
  }

  const cols = new Set((rows || []).map((c) => c.name));
  if (cols.has('all_players_quiz_bypass')) {
    console.log('Migration 004: class_settings.all_players_quiz_bypass already exists');
    db.close();
    return;
  }

  db.run(
    'ALTER TABLE class_settings ADD COLUMN all_players_quiz_bypass INTEGER NOT NULL DEFAULT 0',
    (alterErr) => {
      if (alterErr) {
        console.error('Migration 004 failed:', alterErr);
        db.close();
        process.exit(1);
      }
      console.log('Migration 004: added all_players_quiz_bypass to class_settings');
      db.close();
    }
  );
});
