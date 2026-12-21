const { all, run } = require('../lib/db');

// Physics v5: leaderboard times are tagged with the physics they were set under.
// Additive and idempotent. Existing rows (all set under older physics) get version 4
// and stay in the table, archived; boards show only the current version, and rivals
// are seeded again for it on first view. Nothing is deleted.
const LEGACY_PHYSICS_VERSION = 4;

async function migrate() {
  const cols = await all('PRAGMA table_info(leaderboard_entries)');
  const names = new Set(cols.map((c) => c.name));
  if (!names.has('physics_version')) {
    await run(
      `ALTER TABLE leaderboard_entries ADD COLUMN physics_version INTEGER NOT NULL DEFAULT ${LEGACY_PHYSICS_VERSION}`
    );
    console.log('[migrate-019] leaderboard_entries.physics_version added; existing rows archived as version 4.');
  }
  await run(
    'CREATE INDEX IF NOT EXISTS idx_leaderboard_map_weather_version_time ON leaderboard_entries(map_id, weather, physics_version, total_time ASC)'
  );
  console.log('[migrate-019] leaderboard_entries.physics_version ensured.');
}

migrate().catch((err) => {
  console.error('[migrate-019] Failed:', err);
  process.exit(1);
});
