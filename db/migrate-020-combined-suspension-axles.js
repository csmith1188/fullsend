const { all, run } = require('../lib/db');

// Front and rear suspension became one part, and so did front and rear axles. The front part stays
// installed as the combined part; the rear one goes to the inventory, even past the garage limit.
// Idempotent: converted saves are skipped. The server applies the same conversion when it loads a
// save, so a save missed here is still safe.
async function migrate() {
  const { convertLegacySave } = await import('../server/legacy-parts.mjs');
  await run('BEGIN IMMEDIATE');
  try {
    const rows = await all('SELECT user_id, builds_json, inventory_json, career_json FROM player_saves');
    let converted = 0;
    for (const row of rows) {
      let raw;
      try {
        raw = {
          builds: JSON.parse(row.builds_json),
          inventory: JSON.parse(row.inventory_json),
          career: JSON.parse(row.career_json || '{}'),
        };
      } catch (err) {
        console.warn(`[migrate-020] Save of user ${row.user_id} is not valid JSON; skipped.`);
        continue;
      }
      const next = convertLegacySave(raw);
      if (!next.changed) continue;
      await run(
        `UPDATE player_saves
            SET builds_json = ?, inventory_json = ?, career_json = ?,
                save_revision = save_revision + 1, updated_at = CURRENT_TIMESTAMP
          WHERE user_id = ?`,
        [JSON.stringify(next.builds), JSON.stringify(next.inventory), JSON.stringify(next.career), row.user_id]
      );
      converted += 1;
    }
    await run('COMMIT');
    console.log(`[migrate-020] Combined suspension and axles: ${converted} of ${rows.length} save(s) converted.`);
  } catch (err) {
    await run('ROLLBACK').catch(() => {});
    throw err;
  }
}

migrate().catch((err) => {
  console.error('[migrate-020] Failed:', err);
  process.exit(1);
});
