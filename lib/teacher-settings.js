const { get, all, run } = require('./db');
const { normalizeActiveClass } = require('./formbar-auth');

const COMPLEXITY_MULTIPLIER_STEPS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4];
const DEFAULT_COMPLEXITY_MULTIPLIER = 1;
const DEFAULT_JOB_REWARD = 25;
const DEFAULT_JOB_RAISE_BONUS = 5;
const DEFAULT_JOB_RAISE_STREAK = 20;

let _tablesReadyPromise = null;

function normalizeComplexityMultiplier(raw) {
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) return DEFAULT_COMPLEXITY_MULTIPLIER;
  let closest = COMPLEXITY_MULTIPLIER_STEPS[0];
  let bestDiff = Math.abs(num - closest);
  for (let i = 1; i < COMPLEXITY_MULTIPLIER_STEPS.length; i++) {
    const step = COMPLEXITY_MULTIPLIER_STEPS[i];
    const diff = Math.abs(num - step);
    if (diff < bestDiff) {
      bestDiff = diff;
      closest = step;
    }
  }
  return closest;
}

function normalizeJobReward(raw) {
  if (raw === undefined || raw === null || raw === '') return DEFAULT_JOB_REWARD;
  const num = Math.floor(Number(raw));
  if (!Number.isFinite(num) || num < 0) return DEFAULT_JOB_REWARD;
  return Math.min(1000000, num);
}

function normalizeJobRaiseBonus(raw) {
  if (raw === undefined || raw === null || raw === '') return DEFAULT_JOB_RAISE_BONUS;
  const num = Math.floor(Number(raw));
  if (!Number.isFinite(num) || num < 0) return DEFAULT_JOB_RAISE_BONUS;
  return Math.min(1000000, num);
}

function normalizeJobRaiseStreak(raw) {
  if (raw === undefined || raw === null || raw === '') return DEFAULT_JOB_RAISE_STREAK;
  const num = Math.floor(Number(raw));
  if (!Number.isFinite(num) || num < 1) return DEFAULT_JOB_RAISE_STREAK;
  return Math.min(10000, num);
}

function computeJobRewardPerCorrect(baseReward, raiseLevel, raiseBonus) {
  const base = normalizeJobReward(baseReward);
  const level = Math.max(0, Math.floor(Number(raiseLevel) || 0));
  const bonus = normalizeJobRaiseBonus(raiseBonus);
  return base + level * bonus;
}

function ensureTeacherSettingsTables() {
  if (!_tablesReadyPromise) {
    _tablesReadyPromise = (async () => {
      await run(`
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
        )
      `);
      const cols = await all('PRAGMA table_info(class_settings)');
      const colNames = new Set((cols || []).map((c) => c.name));
      if (!colNames.has('complexity_multiplier')) {
        await run('ALTER TABLE class_settings ADD COLUMN complexity_multiplier REAL NOT NULL DEFAULT 1');
      }
      if (!colNames.has('job_reward')) {
        await run('ALTER TABLE class_settings ADD COLUMN job_reward INTEGER NOT NULL DEFAULT 25');
      }
      if (!colNames.has('job_raise_bonus')) {
        await run('ALTER TABLE class_settings ADD COLUMN job_raise_bonus INTEGER NOT NULL DEFAULT 5');
      }
      if (!colNames.has('job_raise_streak')) {
        await run('ALTER TABLE class_settings ADD COLUMN job_raise_streak INTEGER NOT NULL DEFAULT 20');
      }
      if (!colNames.has('all_players_quiz_bypass')) {
        await run('ALTER TABLE class_settings ADD COLUMN all_players_quiz_bypass INTEGER NOT NULL DEFAULT 0');
      }
      await run(`
        CREATE TABLE IF NOT EXISTS teacher_preferences (
          user_id INTEGER PRIMARY KEY,
          quiz_bypass_enabled INTEGER NOT NULL DEFAULT 1,
          updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        )
      `);
    })().catch((err) => {
      _tablesReadyPromise = null;
      throw err;
    });
  }
  return _tablesReadyPromise;
}

function scopeKeyForClass(activeClass) {
  const norm = normalizeActiveClass(activeClass);
  return norm ? `class:${norm}` : 'default';
}

function formatClassSettingsRow(row, scopeKey) {
  if (!row) {
    return {
      scopeKey,
      onlineClassOnly: false,
      quizOverrideEnabled: false,
      quizOverrideUrl: '',
      complexityMultiplier: DEFAULT_COMPLEXITY_MULTIPLIER,
      jobReward: DEFAULT_JOB_REWARD,
      jobRaiseBonus: DEFAULT_JOB_RAISE_BONUS,
      jobRaiseStreak: DEFAULT_JOB_RAISE_STREAK,
      allPlayersQuizBypass: false,
      updatedBy: null,
      updatedAt: null,
    };
  }
  return {
    scopeKey: row.scope_key || scopeKey,
    onlineClassOnly: Boolean(row.online_class_only),
    quizOverrideEnabled: Boolean(row.quiz_override_enabled),
    quizOverrideUrl: String(row.quiz_override_url || '').trim(),
    complexityMultiplier: normalizeComplexityMultiplier(row.complexity_multiplier),
    jobReward: normalizeJobReward(row.job_reward),
    jobRaiseBonus: normalizeJobRaiseBonus(row.job_raise_bonus),
    jobRaiseStreak: normalizeJobRaiseStreak(row.job_raise_streak),
    allPlayersQuizBypass: Boolean(row.all_players_quiz_bypass),
    updatedBy: row.updated_by ?? null,
    updatedAt: row.updated_at ?? null,
  };
}

/**
 * Resolve effective class settings for a player in `activeClass`.
 * Prefers the specific `class:<id>` row when present; otherwise falls back to `default`.
 */
async function getEffectiveClassSettings(activeClass) {
  await ensureTeacherSettingsTables();
  const specificKey = scopeKeyForClass(activeClass);
  const selectCols =
    'scope_key, online_class_only, quiz_override_enabled, quiz_override_url, complexity_multiplier, job_reward, job_raise_bonus, job_raise_streak, all_players_quiz_bypass, updated_by, updated_at';
  if (specificKey !== 'default') {
    const specific = await get(
      `SELECT ${selectCols} FROM class_settings WHERE scope_key = ?`,
      [specificKey]
    );
    if (specific) {
      return formatClassSettingsRow(specific, specificKey);
    }
  }
  const fallback = await get(
    `SELECT ${selectCols} FROM class_settings WHERE scope_key = ?`,
    ['default']
  );
  return formatClassSettingsRow(fallback, specificKey);
}

/**
 * Save class-scoped (or default) teacher settings.
 */
async function saveClassSettings({
  activeClass = null,
  onlineClassOnly = false,
  quizOverrideEnabled = false,
  quizOverrideUrl = '',
  complexityMultiplier = DEFAULT_COMPLEXITY_MULTIPLIER,
  jobReward = DEFAULT_JOB_REWARD,
  jobRaiseBonus = DEFAULT_JOB_RAISE_BONUS,
  jobRaiseStreak = DEFAULT_JOB_RAISE_STREAK,
  allPlayersQuizBypass = false,
  updatedBy = null,
}) {
  await ensureTeacherSettingsTables();
  const scopeKey = scopeKeyForClass(activeClass);
  const cleanUrl = String(quizOverrideUrl || '').trim();
  const cleanMult = normalizeComplexityMultiplier(complexityMultiplier);
  const cleanJobReward = normalizeJobReward(jobReward);
  const cleanJobRaiseBonus = normalizeJobRaiseBonus(jobRaiseBonus);
  const cleanJobRaiseStreak = normalizeJobRaiseStreak(jobRaiseStreak);
  await run(
    `INSERT INTO class_settings (
       scope_key, online_class_only, quiz_override_enabled, quiz_override_url,
       complexity_multiplier, job_reward, job_raise_bonus, job_raise_streak, all_players_quiz_bypass, updated_by, updated_at
     )
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
     ON CONFLICT(scope_key) DO UPDATE SET
       online_class_only = excluded.online_class_only,
       quiz_override_enabled = excluded.quiz_override_enabled,
       quiz_override_url = excluded.quiz_override_url,
       complexity_multiplier = excluded.complexity_multiplier,
       job_reward = excluded.job_reward,
       job_raise_bonus = excluded.job_raise_bonus,
       job_raise_streak = excluded.job_raise_streak,
       all_players_quiz_bypass = excluded.all_players_quiz_bypass,
       updated_by = excluded.updated_by,
       updated_at = CURRENT_TIMESTAMP`,
    [
      scopeKey,
      onlineClassOnly ? 1 : 0,
      quizOverrideEnabled ? 1 : 0,
      cleanUrl,
      cleanMult,
      cleanJobReward,
      cleanJobRaiseBonus,
      cleanJobRaiseStreak,
      allPlayersQuizBypass ? 1 : 0,
      updatedBy ?? null,
    ]
  );
  return getEffectiveClassSettings(activeClass);
}

async function hasAnyOnlineClassOnlyEnabled() {
  await ensureTeacherSettingsTables();
  const row = await get(
    'SELECT 1 AS enabled FROM class_settings WHERE online_class_only = 1 LIMIT 1'
  );
  return Boolean(row);
}

async function hasAnyQuizOverrideEnabled() {
  await ensureTeacherSettingsTables();
  const row = await get(
    "SELECT 1 AS enabled FROM class_settings WHERE quiz_override_enabled = 1 AND TRIM(quiz_override_url) != '' LIMIT 1"
  );
  return Boolean(row);
}

async function getTeacherQuizBypass(userId) {
  if (userId == null) return true;
  await ensureTeacherSettingsTables();
  const row = await get(
    'SELECT quiz_bypass_enabled FROM teacher_preferences WHERE user_id = ?',
    [userId]
  );
  if (!row) return true;
  return Boolean(row.quiz_bypass_enabled);
}

async function setTeacherQuizBypass(userId, enabled) {
  if (userId == null) return true;
  await ensureTeacherSettingsTables();
  const val = enabled ? 1 : 0;
  await run(
    `INSERT INTO teacher_preferences (user_id, quiz_bypass_enabled, updated_at)
     VALUES (?, ?, CURRENT_TIMESTAMP)
     ON CONFLICT(user_id) DO UPDATE SET
       quiz_bypass_enabled = excluded.quiz_bypass_enabled,
       updated_at = CURRENT_TIMESTAMP`,
    [userId, val]
  );
  return Boolean(val);
}

module.exports = {
  COMPLEXITY_MULTIPLIER_STEPS,
  DEFAULT_COMPLEXITY_MULTIPLIER,
  DEFAULT_JOB_REWARD,
  DEFAULT_JOB_RAISE_BONUS,
  DEFAULT_JOB_RAISE_STREAK,
  normalizeComplexityMultiplier,
  normalizeJobReward,
  normalizeJobRaiseBonus,
  normalizeJobRaiseStreak,
  computeJobRewardPerCorrect,
  ensureTeacherSettingsTables,
  scopeKeyForClass,
  getEffectiveClassSettings,
  saveClassSettings,
  hasAnyOnlineClassOnlyEnabled,
  hasAnyQuizOverrideEnabled,
  getTeacherQuizBypass,
  setTeacherQuizBypass,
};
