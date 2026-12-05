const path = require('path');
const sqlite3 = require('sqlite3').verbose();

const dbPath = path.join(__dirname, 'database.db');
const db = new sqlite3.Database(dbPath);

const MAP_PAR_TIMES = {
  'canyon-rally': 68,
  'shortcut-circuit': 65,
  'baja-bypass': 62,
  'switchback-gorge': 84,
  'velocity-flats': 64,
  'endurance-ring': 112,
  'razor-shortcuts': 102,
  'diablo-bypass': 98,
  'serpent-gorge': 132,
  'velocity-ridge': 100,
  'hourglass-pass': 112,
  'titan-endurance': 175,
  'obsidian-basin': 152,
  'dagger-cut': 86,
  'cinder-bypass': 88,
  'fang-switchbacks': 202,
  'mach-canyon': 146,
  'abyss-marathon': 262,
};

const WEATHER_PAR_MULT = {
  clear: 1.0,
  rain: 1.08,
  night: 1.04,
  hell: 1.14,
};

const LEADERBOARD_WEATHERS = ['clear', 'rain', 'night', 'hell'];

function runSql(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function onRun(err) {
      if (err) reject(err);
      else resolve({ lastID: this.lastID, changes: this.changes });
    });
  });
}

function getSql(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => {
      if (err) reject(err);
      else resolve(row);
    });
  });
}

function allSql(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => {
      if (err) reject(err);
      else resolve(rows || []);
    });
  });
}

async function main() {
  const cols = await allSql('PRAGMA table_info(leaderboard_entries)');
  const hasWeather = cols.some((col) => col.name === 'weather');

  if (!hasWeather) {
    await runSql("ALTER TABLE leaderboard_entries ADD COLUMN weather TEXT NOT NULL DEFAULT 'clear'");
    console.log('Migration 008: added leaderboard_entries.weather column');
  } else {
    console.log('Migration 008: leaderboard_entries.weather already exists');
  }

  await runSql(
    "UPDATE leaderboard_entries SET weather = 'rain' WHERE is_wet = 1 AND (weather IS NULL OR weather = '' OR weather = 'clear')"
  );

  await runSql(
    'CREATE INDEX IF NOT EXISTS idx_leaderboard_map_weather_time ON leaderboard_entries(map_id, weather, total_time ASC)'
  );

  let seededBoards = 0;
  for (const [mapId, basePar] of Object.entries(MAP_PAR_TIMES)) {
    for (const weather of LEADERBOARD_WEATHERS) {
      const existing = await getSql(
        'SELECT id FROM leaderboard_entries WHERE map_id = ? AND weather = ? AND is_rival = 1 LIMIT 1',
        [mapId, weather]
      );
      if (existing) continue;

      const par = basePar * (WEATHER_PAR_MULT[weather] || 1.0);
      const isWet = weather === 'rain' || weather === 'hell' ? 1 : 0;
      const rivals = [
        { name: 'APEX GHOST', build: 'PRO SPEC', time: par * 0.94 },
        { name: 'RALLY ACE', build: 'BAJA PRO', time: par * 1.00 },
        { name: 'CANYON KING', build: 'TRAIL RIG', time: par * 1.07 },
        { name: 'DRIFT WOLF', build: 'STREET 4X4', time: par * 1.15 },
        { name: 'ROOKIE SUV', build: 'STOCK 4X4', time: par * 1.24 },
      ];

      for (const r of rivals) {
        await runSql(
          `INSERT INTO leaderboard_entries (map_id, user_id, player_name, build_name, total_time, best_lap, is_rival, is_wet, weather)
           VALUES (?, NULL, ?, ?, ?, ?, 1, ?, ?)`,
          [mapId, r.name, r.build, r.time, r.time / 3, isWet, weather]
        );
      }
      seededBoards += 1;
    }
  }

  console.log(`Migration 008: ensured weather leaderboards (seeded ${seededBoards} new map/weather boards)`);
  db.close();
}

main().catch((err) => {
  console.error('Migration 008 failed:', err);
  db.close();
  process.exit(1);
});
