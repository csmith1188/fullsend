const path = require('path');
const sqlite3 = require('sqlite3').verbose();

const dbPath = path.join(__dirname, 'database.db');
const db = new sqlite3.Database(dbPath);

function columnExists(rows, name) {
  return Array.isArray(rows) && rows.some((col) => col.name === name);
}

function runSql(sql) {
  return new Promise((resolve, reject) => {
    db.run(sql, (err) => (err ? reject(err) : resolve()));
  });
}

function pragmaInfo(table) {
  return new Promise((resolve, reject) => {
    db.all(`PRAGMA table_info(${table})`, (err, rows) => (err ? reject(err) : resolve(rows || [])));
  });
}

(async () => {
  try {
    const playerCols = await pragmaInfo('player_saves');
    const classCols = await pragmaInfo('class_settings');
    const alters = [];

    if (!columnExists(playerCols, 'job_correct_streak')) {
      alters.push('ALTER TABLE player_saves ADD COLUMN job_correct_streak INTEGER NOT NULL DEFAULT 0');
    }
    if (!columnExists(playerCols, 'job_raise_level')) {
      alters.push('ALTER TABLE player_saves ADD COLUMN job_raise_level INTEGER NOT NULL DEFAULT 0');
    }
    if (!columnExists(classCols, 'job_raise_bonus')) {
      alters.push('ALTER TABLE class_settings ADD COLUMN job_raise_bonus INTEGER NOT NULL DEFAULT 5');
    }

    if (alters.length === 0) {
      console.log('Migration 015: job raise columns already exist');
      db.close();
      return;
    }

    for (const sql of alters) {
      await runSql(sql);
    }
    console.log('Migration 015: added job_correct_streak, job_raise_level, and/or job_raise_bonus');
    db.close();
  } catch (err) {
    console.error('Migration 015 failed:', err);
    db.close();
    process.exit(1);
  }
})();
