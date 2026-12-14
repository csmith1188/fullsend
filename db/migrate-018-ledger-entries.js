const path = require('path');
const sqlite3 = require('sqlite3').verbose();

// Migration 018: itemized `ledger_entries` table for the Ledger menu.
// Idempotent: creates the table/index if missing, then backfills users with no ledger
// rows from the legacy capped receipts stored in player_saves.career_json.ledger.

const dbPath = path.join(__dirname, 'database.db');
const db = new sqlite3.Database(dbPath);

const run = (sql, params = []) => new Promise((resolve, reject) => {
  db.run(sql, params, function onRun(err) {
    if (err) reject(err);
    else resolve(this);
  });
});
const all = (sql, params = []) => new Promise((resolve, reject) => {
  db.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows || [])));
});

function mapLegacyReceipt(row) {
  if (!row || typeof row !== 'object') return null;
  const label = String(row.label || '').trim().slice(0, 72);
  const dollars = Math.round(Number(row.amount) || 0);
  if (!label || !Number.isFinite(dollars) || dollars === 0) return null;
  const mag = Math.abs(dollars);
  let category;
  let amount;
  switch (String(row.kind || '')) {
    case 'spent':
      category = /^REPAIR\b/i.test(label) ? 'REPAIRS' : 'PURCHASES';
      amount = -mag;
      break;
    case 'entry':
      // Legacy: positive = fee paid (out), negative = refund (in).
      category = 'ENTRY_FEES';
      amount = -dollars;
      break;
    case 'winnings':
      category = 'WINNINGS';
      amount = mag;
      break;
    case 'sales':
      category = 'SALES';
      amount = mag;
      break;
    default:
      return null;
  }
  return {
    category,
    label,
    amount,
    month: Math.max(1, Math.min(12, Math.round(Number(row.month) || 1))),
    day: Math.max(1, Math.min(31, Math.round(Number(row.day) || 1))),
    hour: Math.max(0, Math.min(24, Math.round(Number(row.hour) || 0))),
    minute: Math.max(0, Math.min(59, Math.round(Number(row.minute) || 0))),
  };
}

async function main() {
  await run(`CREATE TABLE IF NOT EXISTS ledger_entries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    category TEXT NOT NULL,
    label TEXT NOT NULL,
    amount INTEGER NOT NULL,
    qty INTEGER NOT NULL DEFAULT 1,
    career_month INTEGER,
    career_day INTEGER,
    career_year_offset INTEGER,
    career_hour INTEGER,
    career_minute INTEGER,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  )`);
  await run('CREATE INDEX IF NOT EXISTS idx_ledger_user_id ON ledger_entries(user_id, id DESC)');

  const cols = await all('PRAGMA table_info(player_saves)');
  if (!cols.some((c) => c.name === 'career_json')) {
    console.log('Migration 018: ledger_entries ready (no career_json to backfill)');
    return;
  }

  const saves = await all(
    `SELECT ps.user_id, ps.career_json FROM player_saves ps
     WHERE NOT EXISTS (SELECT 1 FROM ledger_entries le WHERE le.user_id = ps.user_id)`
  );
  let users = 0;
  let rows = 0;
  for (const save of saves) {
    let career;
    try {
      career = JSON.parse(save.career_json || '{}');
    } catch {
      continue;
    }
    const receipts = career && career.ledger && Array.isArray(career.ledger.receipts) ? career.ledger.receipts : [];
    const yearOffset = Math.max(0, Math.floor(Number(career && career.yearOffset) || 0));
    const mapped = receipts.map(mapLegacyReceipt).filter(Boolean);
    if (!mapped.length) continue;
    await run('BEGIN');
    try {
      for (const r of mapped) {
        await run(
          `INSERT INTO ledger_entries
             (user_id, category, label, amount, qty, career_month, career_day, career_year_offset, career_hour, career_minute)
           VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?)`,
          [save.user_id, r.category, r.label, r.amount, r.month, r.day, yearOffset, r.hour, r.minute]
        );
      }
      await run('COMMIT');
    } catch (err) {
      await run('ROLLBACK').catch(() => {});
      throw err;
    }
    users += 1;
    rows += mapped.length;
  }
  console.log(`Migration 018: ledger_entries ready (backfilled ${rows} receipt(s) for ${users} user(s))`);
}

main()
  .then(() => db.close())
  .catch((err) => {
    console.error('Migration 018 failed:', err);
    db.close();
    process.exit(1);
  });
