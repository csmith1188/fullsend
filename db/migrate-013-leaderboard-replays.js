const { all, run } = require('../lib/db');

async function migrate() {
  const cols = await all('PRAGMA table_info(leaderboard_entries)');
  const names = new Set(cols.map((c) => c.name));
  if (!names.has('replay_path')) {
    await run('ALTER TABLE leaderboard_entries ADD COLUMN replay_path TEXT');
  }
  await run(
    'CREATE INDEX IF NOT EXISTS idx_leaderboard_map_weather_time ON leaderboard_entries(map_id, weather, total_time ASC)'
  );
  console.log('[migrate-013] leaderboard_entries.replay_path ensured.');
}

migrate().catch((err) => {
  console.error('[migrate-013] Failed:', err);
  process.exit(1);
});
