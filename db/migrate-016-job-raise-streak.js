const path = require('path');
const sqlite3 = require('sqlite3').verbose();

const dbPath = path.join(__dirname, 'database.db');
const db = new sqlite3.Database(dbPath);

db.all('PRAGMA table_info(class_settings)', (err, rows) => {
  if (err) {
    console.error('Migration 016 error inspecting class_settings:', err);
    db.close();
    process.exit(1);
  }

  const hasCol = Array.isArray(rows) && rows.some((col) => col.name === 'job_raise_streak');
  if (hasCol) {
    console.log('Migration 016: class_settings.job_raise_streak already exists');
    db.close();
    return;
  }

  db.run(
    'ALTER TABLE class_settings ADD COLUMN job_raise_streak INTEGER NOT NULL DEFAULT 20',
    (alterErr) => {
      if (alterErr) {
        console.error('Migration 016 failed:', alterErr);
        db.close();
        process.exit(1);
      }
      console.log('Migration 016: added class_settings.job_raise_streak column');
      db.close();
    }
  );
});
