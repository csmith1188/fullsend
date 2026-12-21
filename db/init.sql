-- Canonical SQLite schema for Full Send (modeled after QuizBank)

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT UNIQUE NOT NULL,
    formbar_id INTEGER UNIQUE,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS player_saves (
    user_id INTEGER PRIMARY KEY,
    money INTEGER NOT NULL DEFAULT 2500,
    garage_bays INTEGER NOT NULL DEFAULT 1,
    active_build_idx INTEGER NOT NULL DEFAULT 0,
    builds_json TEXT NOT NULL,
    inventory_json TEXT NOT NULL,
    cup_clears_json TEXT NOT NULL DEFAULT '{}',
    has_job INTEGER NOT NULL DEFAULT 1,
    job_miss_streak INTEGER NOT NULL DEFAULT 0,
    job_correct_streak INTEGER NOT NULL DEFAULT 0,
    job_raise_level INTEGER NOT NULL DEFAULT 0,
    career_json TEXT NOT NULL DEFAULT '{}',
    save_revision INTEGER NOT NULL DEFAULT 0,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS user_settings (
    user_id INTEGER PRIMARY KEY,
    settings_json TEXT NOT NULL DEFAULT '{}',
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS leaderboard_entries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    map_id TEXT NOT NULL,
    user_id INTEGER,
    player_name TEXT NOT NULL,
    build_name TEXT NOT NULL,
    total_time REAL NOT NULL,
    best_lap REAL NOT NULL,
    is_rival INTEGER NOT NULL DEFAULT 0,
    is_wet INTEGER NOT NULL DEFAULT 0,
    weather TEXT NOT NULL DEFAULT 'clear',
    replay_path TEXT,
    -- Physics the time was set under. Boards show only the current version; older
    -- rows stay archived. Unversioned rows predate physics v5 (migrate-019).
    physics_version INTEGER NOT NULL DEFAULT 4,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_leaderboard_map_time
    ON leaderboard_entries(map_id, total_time ASC);

CREATE TABLE IF NOT EXISTS class_settings (
    scope_key TEXT PRIMARY KEY,
    online_class_only INTEGER NOT NULL DEFAULT 0,
    quiz_override_enabled INTEGER NOT NULL DEFAULT 0,
    quiz_override_url TEXT NOT NULL DEFAULT '',
    complexity_multiplier REAL NOT NULL DEFAULT 1,
    job_reward INTEGER NOT NULL DEFAULT 25,
    job_raise_bonus INTEGER NOT NULL DEFAULT 5,
    job_raise_streak INTEGER NOT NULL DEFAULT 20,
    all_players_quiz_bypass INTEGER NOT NULL DEFAULT 0,
    updated_by INTEGER,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS teacher_preferences (
    user_id INTEGER PRIMARY KEY,
    quiz_bypass_enabled INTEGER NOT NULL DEFAULT 1,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS race_sessions (
    user_id INTEGER NOT NULL,
    mode TEXT NOT NULL,
    race_id TEXT NOT NULL,
    round INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'STARTED',
    client_request_id TEXT,
    descriptor_json TEXT NOT NULL,
    meta_json TEXT NOT NULL DEFAULT '{}',
    committed_break_uids_json TEXT NOT NULL DEFAULT '[]',
    owner_token TEXT,
    owner_heartbeat DATETIME,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (user_id, mode, race_id, round),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_race_sessions_user_mode_status
    ON race_sessions(user_id, mode, status);

CREATE UNIQUE INDEX IF NOT EXISTS idx_race_sessions_client_req
    ON race_sessions(user_id, mode, client_request_id)
    WHERE client_request_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS race_settlement_receipts (
    user_id INTEGER NOT NULL,
    mode TEXT NOT NULL,
    race_id TEXT NOT NULL,
    round INTEGER NOT NULL DEFAULT 0,
    input_digest TEXT NOT NULL,
    status TEXT NOT NULL,
    payout INTEGER NOT NULL DEFAULT 0,
    balance_before INTEGER,
    balance_after INTEGER,
    response_json TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (user_id, mode, race_id, round),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS digipog_rewards (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    receipt_id TEXT NOT NULL UNIQUE,
    user_id INTEGER NOT NULL,
    recipient_formbar_id INTEGER NOT NULL,
    mode TEXT NOT NULL,
    race_id TEXT NOT NULL,
    round INTEGER NOT NULL DEFAULT 0,
    payout INTEGER NOT NULL,
    reward_percent REAL NOT NULL,
    amount INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'PENDING',
    attempts INTEGER NOT NULL DEFAULT 0,
    last_http_status INTEGER,
    last_error TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    awarded_at DATETIME,
    UNIQUE (user_id, mode, race_id, round),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_digipog_rewards_status
    ON digipog_rewards(status, updated_at);

CREATE TABLE IF NOT EXISTS ledger_entries (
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
);

CREATE INDEX IF NOT EXISTS idx_ledger_user_id
    ON ledger_entries(user_id, id DESC);
