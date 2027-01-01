const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const express = require('express');
const config = require('../lib/config');
const db = require('../lib/db');
const formbarInventory = require('../lib/formbar-inventory');
const { get, all, run } = db;
const {
  issueStudentMasteryAttempts,
  gradeStudentMasteryAnswer,
  fetchQuestionsFromOverrideUrl,
  fetchDefaultPickQuestions,
  validateQuizOverrideUrl,
} = require('../lib/quizbank-client');
const {
  fetchLiveFormbarActiveClass,
  normalizeActiveClass,
  isApiKeyOwner,
  fetchUserActiveClass,
  verifyTeacherInClass,
} = require('../lib/formbar-auth');
const {
  COMPLEXITY_MULTIPLIER_STEPS,
  DEFAULT_JOB_REWARD,
  DEFAULT_JOB_RAISE_BONUS,
  DEFAULT_JOB_RAISE_STREAK,
  normalizeComplexityMultiplier,
  normalizeJobReward,
  normalizeJobRaiseBonus,
  normalizeJobRaiseStreak,
  computeJobRewardPerCorrect,
  getEffectiveClassSettings,
  saveClassSettings,
  hasAnyOnlineClassOnlyEnabled,
  getTeacherQuizBypass,
  setTeacherQuizBypass,
  scopeKeyForClass,
} = require('../lib/teacher-settings');
const {
  sessionHasUnansweredQuestion,
  stashUnansweredQuizQuestions,
  takeHeldQuizQuestions,
  pendingGarageActionsEqual,
  questionsGradeWithQuizBank,
} = require('../lib/quiz-session');

const router = express.Router();

const LEADERBOARD_LIMIT = 5;
const LEADERBOARD_WEATHERS = ['clear'];
const WEATHER_PAR_MULT = {
  clear: 1.0,
};

function normalizeLeaderboardWeather(_weather, _isWet = false) {
  return 'clear';
}

const JOB_REWARD_PER_CORRECT = DEFAULT_JOB_REWARD;
const JOB_RAISE_BONUS_DEFAULT = DEFAULT_JOB_RAISE_BONUS;
const JOB_RAISE_STREAK_DEFAULT = DEFAULT_JOB_RAISE_STREAK;
const JOB_ANSWER_MIN_INTERVAL_MS = 350;

// Boards show only times set under the current physics (SIM_PROTOCOL_VERSION in
// public/src/race-sim.js; tools/test-leaderboard-version.mjs keeps them equal).
// Older rows stay in the table, archived.
const LEADERBOARD_PHYSICS_VERSION = 6;
const LEGACY_PHYSICS_VERSION = 4;

const MAP_PAR_TIMES = {
  'canyon-rally': 69,
  'shortcut-circuit': 63,
  'baja-bypass': 48,
  'switchback-gorge': 110,
  'velocity-flats': 67,
  'endurance-ring': 176,
  'razor-shortcuts': 98,
  'diablo-bypass': 71,
  'serpent-gorge': 178,
  'velocity-ridge': 179,
  'hourglass-pass': 143,
  'titan-endurance': 277,
  'obsidian-basin': 232,
  'dagger-cut': 169,
  'cinder-bypass': 189,
  'fang-switchbacks': 308,
  'mach-canyon': 234,
  'abyss-marathon': 403,
};

// Cached ESM module imports (shared isomorphic simulation + server services)
let _esmPromise = null;
function loadEsmModules() {
  if (!_esmPromise) {
    _esmPromise = Promise.all([
      import('../server/player-service.mjs'),
      import('../server/replay-verifier.mjs'),
      import('../server/race-settlement.mjs'),
      import('../server/digipog-reward-service.mjs'),
      import('../public/src/parts-data.js'),
      import('../public/src/track-data.js'),
      import('../public/src/config.js'),
    ]).then(([playerService, replayVerifier, raceSettlement, digipogRewardService, partsData, trackData, gameConfig]) => ({
      playerService,
      replayVerifier,
      raceSettlement,
      digipogRewardService,
      partsData,
      trackData,
      gameConfig,
    }));
  }
  return _esmPromise;
}

function liveAuthorityEnabled(envName) {
  const raw = process.env[envName];
  if (raw == null) return true;
  const normalized = String(raw).trim().toLowerCase();
  return normalized !== '0' && normalized !== 'false';
}

async function markLiveAuthoritySession(mode, raceId, round, enabled) {
  if (!enabled) return;
  const row = await db.get(
    'SELECT meta_json FROM race_sessions WHERE mode = ? AND race_id = ? AND round = ?',
    [mode, raceId, round]
  );
  if (!row) return;
  let meta = {};
  try { meta = JSON.parse(row.meta_json || '{}'); } catch {}
  meta.liveAuthority = true;
  await db.run(
    'UPDATE race_sessions SET meta_json = ?, updated_at = CURRENT_TIMESTAMP WHERE mode = ? AND race_id = ? AND round = ?',
    [JSON.stringify(meta), mode, raceId, round]
  );
}

function sendSettlementResult(res, result) {
  if (result.ok) {
    return res.status(result.status || 200).json(result.data);
  }
  const body = {
    ok: false,
    verified: false,
    code: result.code || 'ERROR',
    error: result.error || 'Request failed.',
  };
  if (result.expectedRound != null) body.expectedRound = result.expectedRound;
  if (result.scope) body.scope = result.scope;
  if (result.serverCompat) body.serverCompat = result.serverCompat;
  if (result.diagnostics) body.diagnostics = result.diagnostics;
  return res.status(result.status || 400).json(body);
}

/** Race-start fields naming the cars driven to a track POI (its race inventory). */
function racePoolBody(body) {
  return {
    fromWorld: Boolean(body?.fromWorld),
    homeBuildIds: Array.isArray(body?.homeBuildIds)
      ? body.homeBuildIds.filter((id) => typeof id === 'string').slice(0, 2)
      : null,
  };
}

/** Teacher console start of a Contest or Tournament. The route checks teacher permission. */
function devStartBody(body) {
  const dev = body?.devStart;
  if (!dev) return null;
  return { mapId: typeof dev.mapId === 'string' ? dev.mapId.slice(0, 64) : null };
}

function randomSeed32() {
  return crypto.randomBytes(4).readUInt32BE(0) || 1;
}

function shuffleArray(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function prepareServerQuestion(q) {
  const rawAnswers = Array.isArray(q.answers) ? q.answers : [];
  let correctIdx = Number.isInteger(q.correctIndex) ? q.correctIndex : -1;
  if ((correctIdx < 0 || correctIdx >= rawAnswers.length) && q.correctAnswer != null) {
    correctIdx = rawAnswers.indexOf(String(q.correctAnswer));
  }
  if (correctIdx < 0) correctIdx = 0;

  const indexed = rawAnswers.map((text, idx) => ({
    text: String(text),
    isCorrect: idx === correctIdx,
  }));
  const shuffled = shuffleArray(indexed);
  const newCorrectIdx = shuffled.findIndex((item) => item.isCorrect);

  return {
    id: q.id ?? null,
    prompt: String(q.prompt || ''),
    choices: shuffled.map((item) => item.text),
    correctIndex: newCorrectIdx >= 0 ? newCorrectIdx : 0,
    hierarchy: q.hierarchy || null,
  };
}

/**
 * Prepare a QuizBank graded-attempt question for display.
 * No local correctIndex — QuizBank grades via chosenAnswer after shuffle.
 */
function prepareMasteryQuestion(q) {
  const rawAnswers = Array.isArray(q.answers) ? q.answers.map((a) => String(a)) : [];
  const choices = shuffleArray(rawAnswers.slice());
  return {
    attemptId: q.attemptId != null ? Number(q.attemptId) : null,
    id: q.id ?? null,
    prompt: String(q.prompt || ''),
    choices,
    hierarchy: q.hierarchy || null,
  };
}

function prepareQuestionsForSession(bundle) {
  const source = bundle && bundle.source === 'mastery' ? 'mastery' : 'local';
  const rawQuestions = Array.isArray(bundle && bundle.questions) ? bundle.questions : [];
  const questions = source === 'mastery'
    ? rawQuestions.map(prepareMasteryQuestion).filter((q) => q.attemptId != null && q.choices.length >= 2)
    : rawQuestions.map(prepareServerQuestion);
  const sourceKey = (bundle && bundle.sourceKey) || null;
  if (sourceKey) {
    for (const q of questions) q.sourceKey = sourceKey;
  }
  return {
    source,
    scope: (bundle && bundle.scope) || null,
    questions,
    gradesWithQuizBank: source === 'mastery' && questions.length > 0 && questions.every((q) => q.attemptId != null),
  };
}

function sanitizeQuestionForClient(q) {
  return {
    id: q.id,
    prompt: q.prompt,
    choices: q.choices,
    hierarchy: q.hierarchy,
  };
}

/**
 * Prefer held unanswered questions, then fetch the remainder.
 * Returns { scope, questions, gradesWithQuizBank, source }.
 */
function overrideSourceKey(url) {
  return `override:${String(url || '').trim()}`;
}

async function collectQuestionsForQuiz(req, count, options = {}) {
  const need = Math.max(1, Math.floor(Number(count) || 1));

  // When a teacher override is active, held questions from another source
  // (mastery, DEFAULT_URL_PICK, or an older override URL) are stale: drop them
  // so the next check actually draws from the override.
  const hasPreloadedClass = Object.prototype.hasOwnProperty.call(options, 'activeClass');
  const activeClass = normalizeActiveClass(
    hasPreloadedClass ? options.activeClass : await resolveSessionActiveClass(req)
  );
  const classSettings = activeClass
    ? options.classSettings || (await getEffectiveClassSettings(activeClass))
    : null;
  options = { ...options, activeClass, classSettings };
  if (classSettings && classSettings.quizOverrideEnabled && classSettings.quizOverrideUrl) {
    const wantKey = overrideSourceKey(classSettings.quizOverrideUrl);
    const heldAll = Array.isArray(req.session && req.session.heldQuizQuestions)
      ? req.session.heldQuizQuestions
      : [];
    if (heldAll.length > 0) {
      req.session.heldQuizQuestions = heldAll.filter((q) => q && q.sourceKey === wantKey);
    }
  }

  const held = takeHeldQuizQuestions(req, need);
  if (held.length >= need) {
    return {
      scope: null,
      questions: held.slice(0, need),
      gradesWithQuizBank: questionsGradeWithQuizBank(held),
      source: questionsGradeWithQuizBank(held) ? 'mastery' : 'local',
    };
  }
  const remaining = need - held.length;
  const bundle = await fetchQuestionsForRequest(req, remaining, options);
  const prepared = prepareQuestionsForSession(bundle);
  const questions = held.concat(prepared.questions);
  return {
    scope: prepared.scope || null,
    questions,
    gradesWithQuizBank: questionsGradeWithQuizBank(questions),
    source: prepared.source || (questionsGradeWithQuizBank(questions) ? 'mastery' : 'local'),
  };
}

/**
 * Grade the current session question. Mastery path uses QuizBank; local uses correctIndex.
 * Returns { isCorrect, correctAnswerText }. Throws QuizBank errors (caller must not mutate game state).
 */
async function resolveQuestionCorrectness(req, currentQ, choiceIdx) {
  if (currentQ && currentQ.attemptId != null) {
    const chosenAnswer = currentQ.choices[choiceIdx];
    if (chosenAnswer == null || String(chosenAnswer).trim() === '') {
      const err = new Error('Valid choiceIdx required');
      err.status = 400;
      throw err;
    }
    const graded = await gradeStudentMasteryAnswer({
      formbarId: req.session.formbarId,
      attemptId: currentQ.attemptId,
      chosenAnswer: String(chosenAnswer),
    });
    return {
      isCorrect: Boolean(graded.correct),
      correctAnswerText: graded.correctAnswer != null
        ? String(graded.correctAnswer)
        : '',
      taskMastery: graded.taskMastery || null,
    };
  }

  const isCorrect = choiceIdx === currentQ.correctIndex;
  return {
    isCorrect,
    correctAnswerText: currentQ.choices[currentQ.correctIndex] || '',
    taskMastery: null,
  };
}

async function ensureSessionFormbarId(req) {
  if (!req || !req.session) return null;
  if (req.session.formbarId != null && Number.isFinite(Number(req.session.formbarId))) {
    return Number(req.session.formbarId);
  }
  if (req.session.userId != null) {
    try {
      const row = await get('SELECT formbar_id FROM users WHERE id = ?', [req.session.userId]);
      if (row && row.formbar_id != null && Number.isFinite(Number(row.formbar_id))) {
        req.session.formbarId = Number(row.formbar_id);
        return req.session.formbarId;
      }
    } catch {
      // ignore lookup error
    }
  }
  return null;
}

async function resolveSessionActiveClass(req) {
  if (!req || !req.session) return null;
  const formbarId = await ensureSessionFormbarId(req);

  if (req.session.formbarToken || req.session.formbarRefreshToken || formbarId != null) {
    try {
      const live = await fetchLiveFormbarActiveClass(req.session.formbarToken || req.session.formbarRefreshToken, {
        formbarId,
        formbarToken: req.session.formbarToken || null,
      });
      if (live.ok) {
        req.session.activeClass = live.activeClass;
        if (live.formbarToken) {
          req.session.formbarToken = live.formbarToken;
        }
        if (live.refreshToken) {
          req.session.formbarRefreshToken = live.refreshToken;
        }
        if (typeof live.permissions === 'number') {
          req.session.permissions = live.permissions;
        }
        const normLive = normalizeActiveClass(live.activeClass);
        if (normLive) return normLive;
        // Live lookup succeeded with no class — trust that over stale session cache.
        if (live.activeClass == null) return null;
      }
    } catch {
      // Fall back to Formbar REST API / cached session activeClass
    }
  }

  if (formbarId != null) {
    try {
      const apiRes = await fetchUserActiveClass(formbarId);
      if (apiRes.ok) {
        req.session.activeClass = apiRes.activeClass;
        return normalizeActiveClass(apiRes.activeClass);
      }
    } catch {
      // Fall back to cached session activeClass
    }
  }

  return normalizeActiveClass(req.session.activeClass);
}

/**
 * Pick quiz questions in strict priority order:
 * 1. If in a class and teacher has set a valid override, use that override (local grade).
 * 2. If in a class, issue QuizBank graded mastery attempts (one attempt per question).
 * 3. If mastery unavailable and DEFAULT_URL_PICK is set, fall back (local grade).
 * 4. If not currently in a class, draw from DEFAULT_URL_PICK in .env (local grade).
 *
 * Returns { source: 'mastery'|'local', scope, questions }.
 */
async function fetchQuestionsForRequest(req, count = 1, options = {}) {
  const hasPreloadedClass = Object.prototype.hasOwnProperty.call(options, 'activeClass');
  const rawActiveClass = hasPreloadedClass
    ? options.activeClass
    : await resolveSessionActiveClass(req);
  const activeClass = normalizeActiveClass(rawActiveClass);

  if (activeClass) {
    const settings = options.classSettings || (await getEffectiveClassSettings(activeClass));
    if (settings && settings.quizOverrideEnabled && settings.quizOverrideUrl) {
      try {
        const override = await fetchQuestionsFromOverrideUrl({
          url: settings.quizOverrideUrl,
          count,
        });
        return { ...override, source: 'local', sourceKey: overrideSourceKey(settings.quizOverrideUrl) };
      } catch (err) {
        console.warn(
          `[API] Quiz override URL invalid or unreachable for class ${activeClass}; falling back to mastery API:`,
          err.message || err
        );
      }
    }
    try {
      return await issueStudentMasteryAttempts({
        formbarId: req.session.formbarId,
        classId: activeClass,
        count,
        sourceApp: 'fullsend',
      });
    } catch (err) {
      if (config.defaultUrlPick) {
        console.warn(
          `[API] QuizBank mastery unavailable for user ${req.session.formbarId} in class ${activeClass} (${err.code || err.status || 'ERROR'}: ${err.message || err}); falling back to DEFAULT_URL_PICK.`
        );
        return fetchDefaultPickQuestions({ count });
      }
      throw err;
    }
  }

  return fetchDefaultPickQuestions({ count });
}

let _leaderboardSchemaPromise = null;
const _seededBoards = new Set();

function ensureLeaderboardSchema() {
  if (!_leaderboardSchemaPromise) {
    _leaderboardSchemaPromise = (async () => {
      const cols = await all('PRAGMA table_info(leaderboard_entries)');
      const hasWeather = Array.isArray(cols) && cols.some((col) => col.name === 'weather');
      if (!hasWeather) {
        await run("ALTER TABLE leaderboard_entries ADD COLUMN weather TEXT NOT NULL DEFAULT 'clear'");
        await run(
          "UPDATE leaderboard_entries SET weather = 'rain' WHERE is_wet = 1 AND (weather IS NULL OR weather = '' OR weather = 'clear')"
        );
      }
      const hasReplayPath = Array.isArray(cols) && cols.some((col) => col.name === 'replay_path');
      if (!hasReplayPath) {
        await run('ALTER TABLE leaderboard_entries ADD COLUMN replay_path TEXT');
      }
      const hasPhysicsVersion = Array.isArray(cols) && cols.some((col) => col.name === 'physics_version');
      if (!hasPhysicsVersion) {
        await run(`ALTER TABLE leaderboard_entries ADD COLUMN physics_version INTEGER NOT NULL DEFAULT ${LEGACY_PHYSICS_VERSION}`);
      }
      await run(
        'CREATE INDEX IF NOT EXISTS idx_leaderboard_map_weather_time ON leaderboard_entries(map_id, weather, total_time ASC)'
      );
      await run(
        'CREATE INDEX IF NOT EXISTS idx_leaderboard_map_weather_version_time ON leaderboard_entries(map_id, weather, physics_version, total_time ASC)'
      );
    })().catch((err) => {
      _leaderboardSchemaPromise = null;
      throw err;
    });
  }
  return _leaderboardSchemaPromise;
}

async function ensureMapRivalsSeeded(mapId, weather = 'clear') {
  await ensureLeaderboardSchema();
  const w = normalizeLeaderboardWeather(weather);
  const cacheKey = `${mapId}:${w}`;
  if (_seededBoards.has(cacheKey)) return;

  const existing = await get(
    'SELECT id FROM leaderboard_entries WHERE map_id = ? AND weather = ? AND physics_version = ? AND is_rival = 1 LIMIT 1',
    [mapId, w, LEADERBOARD_PHYSICS_VERSION]
  );
  if (existing) {
    _seededBoards.add(cacheKey);
    return;
  }

  const basePar = MAP_PAR_TIMES[mapId] || 68;
  const par = basePar * (WEATHER_PAR_MULT[w] || 1.0);
  const wetFlag = w === 'rain' ? 1 : 0;
  const rivals = [
    { name: 'APEX GHOST', build: 'PRO SPEC', time: par * 0.94 },
    { name: 'RALLY ACE', build: 'BAJA PRO', time: par * 1.00 },
    { name: 'CANYON KING', build: 'TRAIL RIG', time: par * 1.07 },
    { name: 'DRIFT WOLF', build: 'STREET 4X4', time: par * 1.15 },
    { name: 'ROOKIE SUV', build: 'STOCK 4X4', time: par * 1.24 },
  ];

  for (const r of rivals) {
    await run(
      `INSERT INTO leaderboard_entries (map_id, user_id, player_name, build_name, total_time, best_lap, is_rival, is_wet, weather, physics_version)
       VALUES (?, NULL, ?, ?, ?, ?, 1, ?, ?, ?)`,
      [mapId, r.name, r.build, r.time, r.time / 3, wetFlag, w, LEADERBOARD_PHYSICS_VERSION]
    );
  }
  _seededBoards.add(cacheKey);
}

async function ensureAllMapRivalsSeeded() {
  await ensureLeaderboardSchema();
  for (const mapId of Object.keys(MAP_PAR_TIMES)) {
    for (const w of LEADERBOARD_WEATHERS) {
      await ensureMapRivalsSeeded(mapId, w);
    }
  }
}

function formatLeaderboardRow(row, currentUserId) {
  return {
    id: row.id,
    name: row.player_name,
    build: row.build_name,
    time: Number(row.total_time),
    bestLap: Number(row.best_lap),
    isRival: Boolean(row.is_rival),
    isWet: false,
    weather: 'clear',
    hasReplay: Boolean(row.replay_path),
    isPlayer: currentUserId != null && Number(row.user_id) === Number(currentUserId),
  };
}

async function getBoardForMap(mapId, currentUserId, weather = 'clear') {
  const w = normalizeLeaderboardWeather(weather);
  await ensureMapRivalsSeeded(mapId, w);
  const rows = await all(
    `SELECT id, user_id, player_name, build_name, total_time, best_lap, is_rival, is_wet, weather, replay_path
     FROM leaderboard_entries
     WHERE map_id = ? AND weather = ? AND physics_version = ?
     ORDER BY total_time ASC, id ASC
     LIMIT ?`,
    [mapId, w, LEADERBOARD_PHYSICS_VERSION, LEADERBOARD_LIMIT]
  );

  return rows.map((row) => formatLeaderboardRow(row, currentUserId));
}

// ---------------------------------------------------------------------------
// Player State Endpoints (Server-Authoritative; no PUT /api/player)
// ---------------------------------------------------------------------------

router.get('/player', async (req, res) => {
  try {
    const userId = req.session.userId;
    if (!userId) return res.status(401).json({ error: 'Authentication required' });

    const { playerService } = await loadEsmModules();
    const state = await playerService.loadPlayerSave(db, userId);
    let onlineClassOnly = false;
    let complexityMultiplier = 1;
    let jobReward = JOB_REWARD_PER_CORRECT;
    let jobRaiseBonus = JOB_RAISE_BONUS_DEFAULT;
    let allPlayersQuizBypass = false;
    try {
      const activeClass = await resolveSessionActiveClass(req);
      const classSettings = await getEffectiveClassSettings(activeClass);
      onlineClassOnly = Boolean(classSettings && classSettings.onlineClassOnly);
      complexityMultiplier = (classSettings && classSettings.complexityMultiplier) || 1;
      jobReward = classSettings && Number.isFinite(Number(classSettings.jobReward))
        ? Number(classSettings.jobReward)
        : JOB_REWARD_PER_CORRECT;
      jobRaiseBonus = classSettings && Number.isFinite(Number(classSettings.jobRaiseBonus))
        ? Number(classSettings.jobRaiseBonus)
        : JOB_RAISE_BONUS_DEFAULT;
      allPlayersQuizBypass = Boolean(classSettings && classSettings.allPlayersQuizBypass);
    } catch {
      onlineClassOnly = false;
      complexityMultiplier = 1;
      jobReward = JOB_REWARD_PER_CORRECT;
      jobRaiseBonus = JOB_RAISE_BONUS_DEFAULT;
      allPlayersQuizBypass = false;
    }
    const quizBypassEnabled = res.locals.isTeacher
      ? await getTeacherQuizBypass(userId)
      : false;
    const effectiveJobReward = computeJobRewardPerCorrect(
      jobReward,
      state.jobRaiseLevel,
      jobRaiseBonus
    );
    return res.json({
      ...state,
      onlineClassOnly,
      complexityMultiplier,
      jobReward,
      jobRaiseBonus,
      effectiveJobReward,
      allPlayersQuizBypass,
      quizBypassEnabled,
    });
  } catch (err) {
    console.error('[API] GET /api/player error:', err);
    return res.status(500).json({ error: 'Failed to load player save' });
  }
});

// ---------------------------------------------------------------------------
// Career Calendar Endpoints
// ---------------------------------------------------------------------------

router.post('/career/advance-day', async (req, res) => {
  try {
    const userId = req.session.userId;
    if (!userId) return res.status(401).json({ error: 'Authentication required' });
    const { playerService } = await loadEsmModules();
    const result = await playerService.advanceCareerDay(db, userId);
    if (!result.ok) {
      return res.status(result.status || 400).json({
        error: result.error,
        code: result.code,
      });
    }
    return res.json(result);
  } catch (err) {
    console.error('[API] POST /api/career/advance-day error:', err);
    return res.status(500).json({ error: 'Failed to advance day' });
  }
});

router.post('/career/ack-morning', async (req, res) => {
  try {
    const userId = req.session.userId;
    if (!userId) return res.status(401).json({ error: 'Authentication required' });
    const { playerService } = await loadEsmModules();
    const result = await playerService.ackMorningReport(db, userId);
    return res.json(result);
  } catch (err) {
    console.error('[API] POST /api/career/ack-morning error:', err);
    return res.status(500).json({ error: 'Failed to acknowledge morning report' });
  }
});

router.post('/career/ack-gazette', async (req, res) => {
  try {
    const userId = req.session.userId;
    if (!userId) return res.status(401).json({ error: 'Authentication required' });
    const { playerService } = await loadEsmModules();
    const result = await playerService.ackGazette(db, userId);
    return res.json(result);
  } catch (err) {
    console.error('[API] POST /api/career/ack-gazette error:', err);
    return res.status(500).json({ error: 'Failed to acknowledge the Gazette' });
  }
});

router.post('/career/tow', async (req, res) => {
  try {
    const userId = req.session.userId;
    if (!userId) return res.status(401).json({ error: 'Authentication required' });
    const { playerService } = await loadEsmModules();
    const result = await playerService.towHome(db, userId, {
      inTown: Boolean(req.body?.inTown),
      passTime: Boolean(req.body?.passTime),
    });
    return res.json(result);
  } catch (err) {
    console.error('[API] POST /api/career/tow error:', err);
    return res.status(500).json({ error: 'Failed to record tow' });
  }
});

router.post('/career/ack-sponsor', async (req, res) => {
  try {
    const userId = req.session.userId;
    if (!userId) return res.status(401).json({ error: 'Authentication required' });
    const { playerService } = await loadEsmModules();
    const result = await playerService.ackCareerSponsor(db, userId);
    if (!result.ok) return res.status(result.status || 400).json({ error: result.error });
    return res.json(result);
  } catch (err) {
    console.error('[API] POST /api/career/ack-sponsor error:', err);
    return res.status(500).json({ error: 'Failed to acknowledge sponsor' });
  }
});

router.post('/career/ticket-visit', async (req, res) => {
  try {
    const userId = req.session.userId;
    if (!userId) return res.status(401).json({ error: 'Authentication required' });
    const { playerService } = await loadEsmModules();
    const result = await playerService.reportLiveTrackTickets(db, userId, {
      visits: req.body?.visits,
      seconds: req.body?.seconds,
      raiseFlag: Boolean(req.body?.raiseFlag),
    });
    return res.json(result);
  } catch (err) {
    console.error('[API] POST /api/career/ticket-visit error:', err);
    return res.status(500).json({ error: 'Failed to record track tickets' });
  }
});

router.post('/career/tick', async (req, res) => {
  try {
    const userId = req.session.userId;
    if (!userId) return res.status(401).json({ error: 'Authentication required' });
    const minutes = Math.max(0, Math.min(24 * 60, Math.round(Number(req.body?.minutes) || 0)));
    const { playerService } = await loadEsmModules();
    const result = await playerService.tickCareerMinutes(db, userId, minutes);
    return res.json(result);
  } catch (err) {
    console.error('[API] POST /api/career/tick error:', err);
    return res.status(500).json({ error: 'Failed to advance career clock' });
  }
});

router.post('/career/jump', async (req, res) => {
  try {
    const userId = req.session.userId;
    if (!userId) return res.status(401).json({ error: 'Authentication required' });
    const { playerService } = await loadEsmModules();
    const result = await playerService.jumpCareerClock(db, userId, req.body?.hour, req.body?.minute);
    return res.json(result);
  } catch (err) {
    console.error('[API] POST /api/career/jump error:', err);
    return res.status(500).json({ error: 'Failed to set career clock' });
  }
});

router.post('/career/away', async (req, res) => {
  try {
    const userId = req.session.userId;
    if (!userId) return res.status(401).json({ error: 'Authentication required' });
    const { playerService } = await loadEsmModules();
    const result = await playerService.setCareerAway(db, userId, Boolean(req.body?.away));
    return res.json(result);
  } catch (err) {
    console.error('[API] POST /api/career/away error:', err);
    return res.status(500).json({ error: 'Failed to update career location' });
  }
});

// Once per page session: a save still marked away from the garage was refreshed or
// disconnected mid-outing and pays the reconnect penalty if it was seen under a minute ago;
// a contest or tournament left mid-race runs the clock to the race end instead.
router.post('/career/resume', async (req, res) => {
  try {
    const userId = req.session.userId;
    if (!userId) return res.status(401).json({ error: 'Authentication required' });
    const { playerService } = await loadEsmModules();
    const result = await playerService.resumeCareerSession(db, userId);
    return res.json(result);
  } catch (err) {
    console.error('[API] POST /api/career/resume error:', err);
    return res.status(500).json({ error: 'Failed to resume career' });
  }
});

router.get('/ledger', async (req, res) => {
  try {
    const userId = req.session.userId;
    if (!userId) return res.status(401).json({ error: 'Authentication required' });
    const { playerService } = await loadEsmModules();
    const result = await playerService.getLedger(db, userId);
    return res.json(result);
  } catch (err) {
    console.error('[API] GET /api/ledger error:', err);
    return res.status(500).json({ error: 'Failed to load ledger' });
  }
});

/** Number of (map, weather) leaderboards whose fastest entry belongs to this user. */
async function countLeaderboardRecordsHeld(userId) {
  const mapIds = Object.keys(MAP_PAR_TIMES);
  if (!mapIds.length) return 0;
  await ensureLeaderboardSchema();
  const row = await get(
    `SELECT COUNT(*) AS n FROM (
       SELECT user_id, is_rival,
              ROW_NUMBER() OVER (PARTITION BY map_id, weather ORDER BY total_time ASC, id ASC) AS rn
       FROM leaderboard_entries
       WHERE map_id IN (${mapIds.map(() => '?').join(',')}) AND physics_version = ?
     ) WHERE rn = 1 AND is_rival = 0 AND user_id = ?`,
    [...mapIds, LEADERBOARD_PHYSICS_VERSION, userId]
  );
  return Number(row && row.n) || 0;
}

router.get('/trophy-room', async (req, res) => {
  try {
    const userId = req.session.userId;
    if (!userId) return res.status(401).json({ error: 'Authentication required' });
    const { playerService } = await loadEsmModules();
    const state = await playerService.loadPlayerSave(db, userId);
    const career = state.career || {};
    const cupClears = state.cupClears || {};
    const stats = { ...(career.stats || {}) };

    // Saves from before stats were tracked: every cup clear is a tournament win,
    // and nobody wins more than they entered.
    let clearCount = 0;
    for (const entry of Object.values(cupClears)) {
      for (const n of Object.values(entry || {})) clearCount += Math.max(0, Math.floor(Number(n) || 0));
    }
    const wins = Array.isArray(career.contestWins) ? career.contestWins : [];
    stats.tournamentsWon = Math.max(Number(stats.tournamentsWon) || 0, clearCount);
    stats.contestsWon = Math.max(Number(stats.contestsWon) || 0, wins.length);
    stats.tournamentsEntered = Math.max(Number(stats.tournamentsEntered) || 0, stats.tournamentsWon);
    stats.contestsEntered = Math.max(Number(stats.contestsEntered) || 0, stats.contestsWon);

    let recordsHeld = 0;
    try {
      recordsHeld = await countLeaderboardRecordsHeld(userId);
    } catch (err) {
      console.error('[API] trophy-room records query failed:', err);
    }
    stats.recordsHeld = recordsHeld;

    return res.json({
      ok: true,
      cupClears,
      stats,
      contestWins: wins.slice().reverse(),
    });
  } catch (err) {
    console.error('[API] GET /api/trophy-room error:', err);
    return res.status(500).json({ error: 'Failed to load trophy room' });
  }
});

router.get('/cargo', async (req, res) => {
  try {
    const userId = req.session.userId;
    if (!userId) return res.status(401).json({ error: 'Authentication required' });
    const { playerService } = await loadEsmModules();
    return res.json(await playerService.getCargoView(db, userId));
  } catch (err) {
    console.error('[API] GET /api/cargo error:', err);
    return res.status(500).json({ error: 'Failed to load cargo' });
  }
});

router.post('/cargo/load', async (req, res) => {
  try {
    const userId = req.session.userId;
    if (!userId) return res.status(401).json({ error: 'Authentication required' });
    const { playerService } = await loadEsmModules();
    const result = await playerService.setCargoLoad(db, userId, {
      key: req.body?.key,
      item: req.body?.item,
      unload: Boolean(req.body?.unload),
    });
    if (!result.ok) return res.status(result.status || 400).json({ error: result.error });
    return res.json(result);
  } catch (err) {
    console.error('[API] POST /api/cargo/load error:', err);
    return res.status(500).json({ error: 'Failed to update cargo' });
  }
});

// Dock > CRATED: bare chassis stored as Formbar inventory items.
// open = read Formbar, load/unload = local only, settle = push the difference to Formbar.
const CRATED_ACTIONS = {
  open: (svc, uid, ctx) => svc.openCrated(db, uid, ctx),
  load: (svc, uid, ctx, body) => svc.loadCrated(db, uid, { buildId: body?.buildId }),
  unload: (svc, uid, ctx, body) => svc.unloadCrated(db, uid, { chassisId: body?.chassisId, colorIdx: body?.colorIdx }),
  settle: (svc, uid, ctx) => svc.settleCrated(db, uid, ctx),
};

router.post('/crated/:action', async (req, res) => {
  const action = CRATED_ACTIONS[req.params.action];
  if (!action) return res.status(404).json({ error: 'Unknown crate action' });
  try {
    const userId = req.session.userId;
    if (!userId) return res.status(401).json({ error: 'Authentication required' });
    const formbarId = await ensureSessionFormbarId(req);
    if (formbarId == null) return res.status(503).json({ error: 'Formbar crates unavailable: no Formbar account linked.' });
    if (!formbarInventory.isConfigured() || !config.crateItemStartId) {
      return res.status(503).json({ error: 'Formbar crates unavailable on this server.' });
    }
    const { playerService } = await loadEsmModules();
    const ctx = { formbarId, inv: formbarInventory, startId: config.crateItemStartId };
    const result = await action(playerService, userId, ctx, req.body);
    if (!result.ok) return res.status(result.status || 400).json({ error: result.error });
    return res.json(result);
  } catch (err) {
    console.error(`[API] POST /api/crated/${req.params.action} error:`, err);
    return res.status(500).json({ error: 'Failed to update crates' });
  }
});

/** Live job pay + complexity for the session's class: Heavy Metal repair prices scale with them. */
async function getShopRepairRates(req) {
  let classSettings = null;
  try {
    classSettings = await getEffectiveClassSettings(await resolveSessionActiveClass(req));
  } catch {
    classSettings = null;
  }
  return {
    jobReward: normalizeJobReward(classSettings && classSettings.jobReward),
    jobRaiseBonus: normalizeJobRaiseBonus(classSettings && classSettings.jobRaiseBonus),
    complexityMultiplier: (classSettings && classSettings.complexityMultiplier) || 1,
  };
}

router.get('/shop/repair-quotes', async (req, res) => {
  try {
    const userId = req.session.userId;
    if (!userId) return res.status(401).json({ error: 'Authentication required' });
    const { playerService } = await loadEsmModules();
    return res.json(await playerService.getShopRepairQuotes(db, userId, await getShopRepairRates(req)));
  } catch (err) {
    console.error('[API] GET /api/shop/repair-quotes error:', err);
    return res.status(500).json({ error: 'Failed to load repair prices' });
  }
});

router.post('/shop/repair', async (req, res) => {
  try {
    const userId = req.session.userId;
    if (!userId) return res.status(401).json({ error: 'Authentication required' });
    const { playerService } = await loadEsmModules();
    const expected = Number(req.body?.expectedPrice);
    const result = await playerService.repairAtShop(db, userId, {
      partUid: req.body?.partUid,
      buildId: req.body?.buildId || null,
      expectedPrice: Number.isFinite(expected) && req.body?.expectedPrice != null ? expected : null,
      rates: await getShopRepairRates(req),
    });
    if (!result.ok) return res.status(result.status || 400).json({ error: result.error });
    return res.json(result);
  } catch (err) {
    console.error('[API] POST /api/shop/repair error:', err);
    return res.status(500).json({ error: 'Failed to repair part' });
  }
});

router.post('/shop/trade', async (req, res) => {
  try {
    const userId = req.session.userId;
    if (!userId) return res.status(401).json({ error: 'Authentication required' });
    const { playerService } = await loadEsmModules();
    const result = await playerService.tradeUpParts(db, userId, {
      uids: req.body?.uids,
      confirm: Boolean(req.body?.confirm),
    });
    if (!result.ok) return res.status(result.status || 400).json({ error: result.error });
    return res.json(result);
  } catch (err) {
    console.error('[API] POST /api/shop/trade error:', err);
    return res.status(500).json({ error: 'Failed to trade parts' });
  }
});

router.post('/career/reset', async (req, res) => {
  try {
    const userId = req.session.userId;
    if (!userId) return res.status(401).json({ error: 'Authentication required' });
    const { playerService } = await loadEsmModules();
    const result = await playerService.resetCareer(db, userId);
    if (!result.ok) return res.status(result.status || 400).json({ error: result.error });
    return res.json(result);
  } catch (err) {
    console.error('[API] POST /api/career/reset error:', err);
    return res.status(500).json({ error: 'Failed to reset career' });
  }
});

function careerHourCrossedMidnight(payload) {
  const career = (payload && payload.career) || (payload && payload.player && payload.player.career) || null;
  const hour = Number(career && career.hour);
  return Number.isFinite(hour) && (hour >= 24 || hour < 6);
}

/** Merge +1 career hour (quiz) into an API result payload. */
async function mergeCareerQuizTick(playerService, db, userId, payload = {}, tickOpts = {}) {
  try {
    const tick = await playerService.tickCareerAfterQuiz(db, userId, tickOpts);
    if (!tick || !tick.ok) return payload;
    if (tick.player) {
      payload.player = tick.player;
      if (payload.playerMoney != null) payload.playerMoney = tick.player.money;
    }
    payload.career = tick.player?.career || null;
    payload.careerNotices = tick.notices || [];
    payload.advancedDay = Boolean(tick.advancedDay);
    if (tick.advancedDay) payload.done = true;
    return payload;
  } catch (err) {
    console.error('[API] career quiz tick failed:', err);
    return payload;
  }
}

router.get('/player/settings', async (req, res) => {
  try {
    const userId = req.session.userId;
    if (!userId) return res.status(401).json({ error: 'Authentication required' });
    const row = await get('SELECT settings_json FROM user_settings WHERE user_id = ?', [userId]);
    let settings = {};
    if (row) settings = JSON.parse(row.settings_json);
    return res.json({ settings });
  } catch (err) {
    console.error('[API] GET /api/player/settings error:', err);
    return res.status(500).json({ error: 'Failed to load user settings' });
  }
});

router.patch('/player/settings', async (req, res) => {
  try {
    const userId = req.session.userId;
    if (!userId) return res.status(401).json({ error: 'Authentication required' });
    const body = req.body || {};
    const hasAudio = Object.prototype.hasOwnProperty.call(body, 'audio');
    const hasControls = Object.prototype.hasOwnProperty.call(body, 'controls');
    const hasDisplay = Object.prototype.hasOwnProperty.call(body, 'display');
    if (!hasAudio && !hasControls && !hasDisplay) {
      return res.status(400).json({ error: 'Audio, control, or display settings are required' });
    }

    const updates = {};
    if (hasAudio) {
      const audio = body.audio;
      if (!audio || typeof audio !== 'object' || Array.isArray(audio)) {
        return res.status(400).json({ error: 'Audio settings are required' });
      }
      const audioSettings = {};
      if (typeof audio.muted === 'boolean') audioSettings.muted = audio.muted;
      if (audio.volumes && typeof audio.volumes === 'object' && !Array.isArray(audio.volumes)) {
        audioSettings.volumes = {};
        for (const key of ['bgm', 'sfx', 'radio', 'engine']) {
          if (audio.volumes[key] === undefined) continue;
          const value = Number(audio.volumes[key]);
          if (!Number.isFinite(value) || value < 0 || value > 1) {
            return res.status(400).json({ error: `Invalid audio volume: ${key}` });
          }
          audioSettings.volumes[key] = Math.round(value * 100) / 100;
        }
      } else {
        return res.status(400).json({ error: 'Audio volumes are required' });
      }
      if (Object.keys(audioSettings.volumes).length !== 4 || audioSettings.muted === undefined) {
        return res.status(400).json({ error: 'Complete audio settings are required' });
      }
      updates.audio = audioSettings;
    }

    if (hasControls) {
      const controls = body.controls;
      if (!controls || typeof controls !== 'object' || Array.isArray(controls)) {
        return res.status(400).json({ error: 'Control settings are required' });
      }
      const controlSettings = {};
      for (const key of ['swapABXY', 'oneHandedControls', 'rumbleEnabled']) {
        if (typeof controls[key] !== 'boolean') {
          return res.status(400).json({ error: `Invalid control setting: ${key}` });
        }
        controlSettings[key] = controls[key];
      }
      if (controls.mobile != null) {
        if (typeof controls.mobile !== 'object' || Array.isArray(controls.mobile)) {
          return res.status(400).json({ error: 'Invalid mobile control settings' });
        }
        const touchIn = controls.mobile.touch && typeof controls.mobile.touch === 'object'
          ? controls.mobile.touch
          : {};
        const tiltIn = controls.mobile.tilt && typeof controls.mobile.tilt === 'object'
          ? controls.mobile.tilt
          : {};
        const clampNum = (v, lo, hi, fallback) => {
          const n = Number(v);
          if (!Number.isFinite(n)) return fallback;
          return Math.max(lo, Math.min(hi, n));
        };
        const layoutIn = controls.mobile.layout && typeof controls.mobile.layout === 'object'
          ? controls.mobile.layout
          : {};
        const layoutDefaults = {
          tiltToggle: { x: 8, y: 52, w: 54, h: 22 },
          handbrake: { x: 8, y: 144, w: 68, h: 38 },
          driveSelect: { x: 80, y: 144, w: 68, h: 38 },
          horn: { x: 192, y: 113, w: 96, h: 72 },
          gear: { x: 8, y: 188, w: 52, h: 72 },
        };
        const sanitizeRect = (raw, fallback) => {
          const src = raw && typeof raw === 'object' ? raw : fallback;
          const w = Math.max(24, Math.min(480, Math.round(Number(src.w) || fallback.w)));
          const h = Math.max(18, Math.min(270, Math.round(Number(src.h) || fallback.h)));
          const x = Math.max(0, Math.min(480 - w, Math.round(Number(src.x) || 0)));
          const y = Math.max(0, Math.min(270 - h, Math.round(Number(src.y) || 0)));
          return { x, y, w, h };
        };
        const layout = {};
        for (const key of Object.keys(layoutDefaults)) {
          layout[key] = sanitizeRect(layoutIn[key], layoutDefaults[key]);
        }
        controlSettings.mobile = {
          touch: {
            steerFullPx: clampNum(touchIn.steerFullPx, 20, 240, 80),
            steerDeadzonePx: clampNum(touchIn.steerDeadzonePx, 0, 40, 8),
            boostBrakeThresholdPx: clampNum(touchIn.boostBrakeThresholdPx, 8, 120, 35),
          },
          tilt: {
            maxSteerTiltDeg: clampNum(tiltIn.maxSteerTiltDeg, 5, 60, 15),
            steerDeadzoneDeg: clampNum(tiltIn.steerDeadzoneDeg, 0, 15, 1.5),
            boostTiltDeg: clampNum(tiltIn.boostTiltDeg, 3, 45, 7.5),
            brakeTiltDeg: clampNum(tiltIn.brakeTiltDeg, 3, 45, 7.5),
            pitchDeadzoneDeg: clampNum(tiltIn.pitchDeadzoneDeg, 0, 20, 2.5),
            steerExponent: clampNum(tiltIn.steerExponent, 0.5, 3, 1.5),
            smoothTauMs: clampNum(tiltIn.smoothTauMs, 0, 250, 60),
            steerSensitivity: clampNum(tiltIn.steerSensitivity, 0.4, 3, 2),
            pitchSensitivity: clampNum(tiltIn.pitchSensitivity, 0.4, 3, 0.5),
            invertSteer: tiltIn.invertSteer === undefined ? false : Boolean(tiltIn.invertSteer),
            invertPitch: tiltIn.invertPitch === undefined ? false : Boolean(tiltIn.invertPitch),
            calibRoll: clampNum(tiltIn.calibRoll, -180, 180, 0),
            calibPitch: clampNum(tiltIn.calibPitch, -180, 180, 0),
          },
          tiltEnabled: controls.mobile.tiltEnabled === undefined
            ? false
            : Boolean(controls.mobile.tiltEnabled),
          layout,
        };
      }
      updates.controls = controlSettings;
    }

    if (hasDisplay) {
      const display = body.display;
      if (!display || typeof display !== 'object' || Array.isArray(display)) {
        return res.status(400).json({ error: 'Display settings are required' });
      }
      if (typeof display.cameraEffects !== 'boolean') {
        return res.status(400).json({ error: 'Invalid display setting: cameraEffects' });
      }
      updates.display = { cameraEffects: display.cameraEffects };
    }

    const row = await get('SELECT settings_json FROM user_settings WHERE user_id = ?', [userId]);
    const stored = row ? JSON.parse(row.settings_json) : {};
    if (updates.controls && stored.controls && typeof stored.controls === 'object') {
      // Merge controls so omitted mobile payload does not wipe a prior mobile block.
      updates.controls = {
        ...stored.controls,
        ...updates.controls,
        mobile: updates.controls.mobile != null
          ? updates.controls.mobile
          : stored.controls.mobile,
      };
    }
    Object.assign(stored, updates);
    await run(
      `INSERT INTO user_settings (user_id, settings_json, updated_at)
       VALUES (?, ?, CURRENT_TIMESTAMP)
       ON CONFLICT(user_id) DO UPDATE SET
         settings_json = excluded.settings_json,
         updated_at = CURRENT_TIMESTAMP`,
      [userId, JSON.stringify(stored)]
    );
    return res.json({ ok: true, settings: stored });
  } catch (err) {
    console.error('[API] PATCH /api/player/settings error:', err);
    return res.status(500).json({ error: 'Failed to save user settings' });
  }
});

router.patch('/player/active-build', async (req, res) => {
  try {
    const userId = req.session.userId;
    if (!userId) return res.status(401).json({ error: 'Authentication required' });

    const { playerService } = await loadEsmModules();
    const result = await playerService.selectActiveBuild(db, userId, req.body?.activeBuildIdx);
    if (!result.ok) return res.status(400).json({ error: result.error });
    return res.json({ ok: true, player: result.player });
  } catch (err) {
    console.error('[API] PATCH /api/player/active-build error:', err);
    return res.status(500).json({ error: 'Failed to select active build' });
  }
});

router.patch('/player/builds/:buildId', async (req, res) => {
  try {
    const userId = req.session.userId;
    if (!userId) return res.status(401).json({ error: 'Authentication required' });

    const { playerService } = await loadEsmModules();
    const result = await playerService.updateBuildCosmetics(db, userId, String(req.params.buildId || ''), {
      name: req.body?.name,
    });
    if (!result.ok) return res.status(400).json({ error: result.error });
    return res.json({ ok: true, player: result.player });
  } catch (err) {
    console.error('[API] PATCH /api/player/builds/:buildId error:', err);
    return res.status(500).json({ error: 'Failed to update build cosmetics' });
  }
});

/** Persist world-drive / open-session part breakage onto a build. */
router.post('/player/broken-parts', async (req, res) => {
  try {
    const userId = req.session.userId;
    if (!userId) return res.status(401).json({ error: 'Authentication required' });

    const buildId = req.body?.buildId != null ? String(req.body.buildId) : null;
    const uids = Array.isArray(req.body?.brokenPartUids) ? req.body.brokenPartUids : [];
    const { playerService } = await loadEsmModules();
    const result = await playerService.commitBrokenPartUids(db, userId, buildId, uids);
    return res.json({ ok: true, brokenParts: result.brokenParts || [], player: result.player });
  } catch (err) {
    console.error('[API] POST /api/player/broken-parts error:', err);
    return res.status(500).json({ error: 'Failed to commit broken parts' });
  }
});

// ---------------------------------------------------------------------------
// Server-Authoritative Rainforest.com & FaceSpace Marketplaces
// ---------------------------------------------------------------------------

router.post('/shop/rainforest/part', async (req, res) => {
  try {
    const userId = req.session.userId;
    if (!userId) return res.status(401).json({ error: 'Authentication required' });

    const { playerService } = await loadEsmModules();
    const result = await playerService.buyRainforestPart(db, userId, {
      partId: req.body?.partId,
      qualityId: req.body?.qualityId,
      shopId: req.body?.shopId,
    });
    if (!result.ok) return res.status(result.status || 400).json({ error: result.error });
    return res.json(result);
  } catch (err) {
    console.error('[API] POST /api/shop/rainforest/part error:', err);
    return res.status(500).json({ error: 'Failed to purchase part' });
  }
});

router.post('/shop/rainforest/tool', async (req, res) => {
  try {
    const userId = req.session.userId;
    if (!userId) return res.status(401).json({ error: 'Authentication required' });

    const { playerService } = await loadEsmModules();
    const result = await playerService.buyRainforestTool(db, userId, {
      toolId: req.body?.toolId,
    });
    if (!result.ok) return res.status(result.status || 400).json({ error: result.error });
    return res.json(result);
  } catch (err) {
    console.error('[API] POST /api/shop/rainforest/tool error:', err);
    return res.status(500).json({ error: 'Failed to purchase tool' });
  }
});

router.get('/shop/facespace', async (req, res) => {
  try {
    const userId = req.session.userId;
    if (!userId) return res.status(401).json({ error: 'Authentication required' });

    const { playerService } = await loadEsmModules();
    const listings = playerService.getOrCreateFaceSpaceListings(userId);
    return res.json({ listings });
  } catch (err) {
    console.error('[API] GET /api/shop/facespace error:', err);
    return res.status(500).json({ error: 'Failed to load FaceSpace listings' });
  }
});

router.post('/shop/facespace/buy', async (req, res) => {
  try {
    const userId = req.session.userId;
    if (!userId) return res.status(401).json({ error: 'Authentication required' });

    const { playerService } = await loadEsmModules();
    const result = await playerService.buyFaceSpaceListing(db, userId, String(req.body?.listingId || ''));
    if (!result.ok) return res.status(result.status || 400).json({ error: result.error });
    return res.json(result);
  } catch (err) {
    console.error('[API] POST /api/shop/facespace/buy error:', err);
    return res.status(500).json({ error: 'Failed to buy FaceSpace listing' });
  }
});

router.post('/shop/facespace/list-part', async (req, res) => {
  try {
    const userId = req.session.userId;
    if (!userId) return res.status(401).json({ error: 'Authentication required' });

    const { playerService } = await loadEsmModules();
    const result = await playerService.queuePartForSale(db, userId, String(req.body?.partUid || ''));
    if (!result.ok) return res.status(result.status || 400).json({ error: result.error });
    return res.json(result);
  } catch (err) {
    console.error('[API] POST /api/shop/facespace/list-part error:', err);
    return res.status(500).json({ error: 'Failed to list part' });
  }
});

router.post('/shop/facespace/cancel-part', async (req, res) => {
  try {
    const userId = req.session.userId;
    if (!userId) return res.status(401).json({ error: 'Authentication required' });

    const { playerService } = await loadEsmModules();
    const result = await playerService.cancelPartSale(db, userId, String(req.body?.partUid || ''));
    if (!result.ok) return res.status(result.status || 400).json({ error: result.error });
    return res.json(result);
  } catch (err) {
    console.error('[API] POST /api/shop/facespace/cancel-part error:', err);
    return res.status(500).json({ error: 'Failed to cancel part listing' });
  }
});

function isUserLockedInOnlineMatch(req, userId) {
  const fn = req.app && req.app.locals && req.app.locals.isUserInActiveOnlineMatch;
  return typeof fn === 'function' ? Boolean(fn(userId)) : false;
}

router.post('/shop/facespace/list-build', async (req, res) => {
  try {
    const userId = req.session.userId;
    if (!userId) return res.status(401).json({ error: 'Authentication required' });
    if (isUserLockedInOnlineMatch(req, userId)) {
      return res.status(409).json({ error: 'Cannot list a vehicle while in an active online match.' });
    }

    const { playerService } = await loadEsmModules();
    const result = await playerService.queueBuildForSale(db, userId, String(req.body?.buildId || ''));
    if (!result.ok) return res.status(result.status || 400).json({ error: result.error });
    return res.json(result);
  } catch (err) {
    console.error('[API] POST /api/shop/facespace/list-build error:', err);
    return res.status(500).json({ error: 'Failed to list chassis' });
  }
});

router.post('/shop/facespace/cancel-build', async (req, res) => {
  try {
    const userId = req.session.userId;
    if (!userId) return res.status(401).json({ error: 'Authentication required' });

    const { playerService } = await loadEsmModules();
    const result = await playerService.cancelBuildSale(db, userId, String(req.body?.buildId || ''));
    if (!result.ok) return res.status(result.status || 400).json({ error: result.error });
    return res.json(result);
  } catch (err) {
    console.error('[API] POST /api/shop/facespace/cancel-build error:', err);
    return res.status(500).json({ error: 'Failed to cancel chassis listing' });
  }
});

// ---------------------------------------------------------------------------
// Server-Authoritative Garage Actions & Bound Mechanic Skill Checks
// ---------------------------------------------------------------------------

router.post('/garage/breakdown', async (req, res) => {
  return res.status(400).json({
    error: 'Break down requires a 5-question mechanic skill check via /api/garage/action/start.',
  });
});

router.post('/garage/action/start', async (req, res) => {
  try {
    const userId = req.session.userId;
    if (!userId) return res.status(401).json({ error: 'Authentication required' });
    if (isUserLockedInOnlineMatch(req, userId)) {
      return res.status(409).json({ error: 'Cannot modify vehicles while in an active online match.' });
    }

    const { playerService } = await loadEsmModules();
    const careerState = await playerService.loadPlayerSave(db, userId);
    const careerGate = playerService.assertCareerAction(careerState.career, 'garage');
    if (!careerGate.ok) {
      return res.status(careerGate.status || 403).json({
        error: careerGate.error,
        code: careerGate.code || 'CAREER_BLOCKED',
      });
    }

    // Work between two tournament rounds: race inventory only, and a limited number of questions.
    let pit = null;
    if (req.body?.tournamentId) {
      const { raceSettlement } = await loadEsmModules();
      const found = await raceSettlement.getOpenPitStop(db, { userId, tournamentId: String(req.body.tournamentId) });
      if (!found.ok) return res.status(found.status).json({ error: found.error, code: 'GARAGE_ACTION_INVALID' });
      pit = found.pitStop;
    }
    const pitStop = pit ? { tournamentId: pit.tournamentId, racePool: pit.racePool } : null;

    const check = await playerService.validateGarageAction(db, userId, {
      pitStop,
      action: req.body?.action,
      buildId: req.body?.buildId || null,
      slotKey: req.body?.slotKey || null,
      partUid: req.body?.partUid || null,
    });
    if (!check.ok) {
      return res.status(check.status || 400).json({ error: check.error, code: 'GARAGE_ACTION_INVALID' });
    }

    const pendingAction = {
      action: check.action,
      buildId: check.buildId,
      slotKey: check.slotKey,
      partUid: check.partUid,
      partName: check.partName,
      quality: check.quality,
      isRepair: check.isRepair,
      inPlace: check.inPlace,
      pitStop,
    };

    // Resume the same unanswered skill check so backing out cannot swap QuizBank questions.
    // Do this before tool consume — the tool was already spent when the session began.
    const existingGarageQuiz = req.session && req.session.activeQuiz;
    if (
      existingGarageQuiz &&
      sessionHasUnansweredQuestion(existingGarageQuiz) &&
      pendingGarageActionsEqual(existingGarageQuiz.pendingAction, pendingAction)
    ) {
      const currentQ = existingGarageQuiz.questions[existingGarageQuiz.currentIndex];
      return req.session.save((saveErr) => {
        if (saveErr) {
          console.error('[API] Quiz session resume save error:', saveErr);
          return res.status(500).json({ error: 'Failed to resume quiz session' });
        }
        return res.json({
          skipped: false,
          resumed: true,
          sessionId: existingGarageQuiz.sessionId,
          requiredStreak: existingGarageQuiz.requiredStreak,
          correctStreak: existingGarageQuiz.correctStreak || 0,
          scope: existingGarageQuiz.scope || null,
          question: sanitizeQuestionForClient(currentQ),
          brokeTool: false,
          brokeToolName: null,
          player: null,
        });
      });
    }

    // Leaving mid-check / switching actions parks unanswered questions for the next quiz.
    if (existingGarageQuiz && sessionHasUnansweredQuestion(existingGarageQuiz)) {
      stashUnansweredQuizQuestions(req, existingGarageQuiz);
    }
    req.session.activeQuiz = null;
    if (req.session.activeJobQuiz && sessionHasUnansweredQuestion(req.session.activeJobQuiz)) {
      stashUnansweredQuizQuestions(req, req.session.activeJobQuiz);
      req.session.activeJobQuiz = null;
    }

    const activeClass = await resolveSessionActiveClass(req);
    const classSettings = await getEffectiveClassSettings(activeClass);
    const complexityMult = (classSettings && classSettings.complexityMultiplier) || 1;
    const planState = await playerService.loadPlayerSave(db, userId);
    const repairPlan = playerService.repairQuizPlanOnState(planState, check, complexityMult);
    const requiredStreak = repairPlan.total;
    const startProgress = check.isRepair ? repairPlan.progress : 0;
    let questionsNeeded = check.isRepair ? Math.max(0, repairPlan.remaining) : requiredStreak;
    if (pit && questionsNeeded > pit.questionsLeft) {
      // A repair keeps its progress for later; a half-done install or removal would be wasted.
      if (!check.isRepair) {
        return res.status(400).json({
          error: `This takes ${questionsNeeded} questions and you have ${pit.questionsLeft} left.`,
          code: 'GARAGE_ACTION_INVALID',
        });
      }
      questionsNeeded = pit.questionsLeft;
    }

    if (check.isRepair && questionsNeeded <= 0) {
      const execRes = await playerService.executeGarageAction(db, userId, pendingAction);
      if (!execRes.ok) {
        return res.status(execRes.status || 400).json({ error: execRes.error, code: 'GARAGE_ACTION_INVALID' });
      }
      return res.json({
        skipped: true,
        resumed: false,
        sessionId: null,
        requiredStreak,
        correctStreak: requiredStreak,
        scope: null,
        question: null,
        brokeTool: false,
        brokeToolName: null,
        brokeItem: Boolean(execRes.brokeItem),
        player: execRes.player,
      });
    }

    // Consume matching mechanic tool up-front: discount already applied in check.requiredStreak.
    // Break roll always runs when a tool was selected, even if streak was already 1.
    let brokeTool = false;
    let brokeToolName = null;
    let toolPlayer = null;
    if (check.toolUid) {
      const toolRes = await playerService.consumeMechanicToolUse(db, userId, {
        toolUid: check.toolUid,
        toolQuality: check.toolQuality,
        toolName: check.toolName,
      });
      brokeTool = Boolean(toolRes && toolRes.brokeTool);
      brokeToolName = toolRes && toolRes.toolName ? toolRes.toolName : check.toolName || null;
      if (toolRes && toolRes.player) toolPlayer = toolRes.player;
    }

    // Question bypass still runs one confirm prompt per required skill-check answer (like Job).
    const shouldBypassQuiz =
      Boolean(classSettings && classSettings.allPlayersQuizBypass) ||
      (res.locals.isTeacher && (await getTeacherQuizBypass(userId)));
    if (shouldBypassQuiz) {
      const isTeacherPrompt = Boolean(res.locals.isTeacher);
      const questions = [];
      for (let i = 0; i < questionsNeeded; i++) {
        questions.push(makeTeacherGarageQuestion(pendingAction, isTeacherPrompt, startProgress + i, requiredStreak));
      }
      const sessionId = crypto.randomBytes(12).toString('hex');
      req.session.activeQuiz = {
        sessionId,
        teacherMode: true,
        isTeacherPrompt,
        requiredStreak,
        correctStreak: startProgress,
        currentIndex: 0,
        scope: null,
        questions,
        gradesWithQuizBank: false,
        pendingAction,
      };
      return req.session.save((saveErr) => {
        if (saveErr) {
          console.error('[API] Quiz bypass session save error:', saveErr);
          return res.status(500).json({ error: 'Failed to initialize quiz session' });
        }
        return res.json({
          skipped: false,
          resumed: false,
          sessionId,
          requiredStreak,
          correctStreak: startProgress,
          scope: null,
          question: sanitizeQuestionForClient(questions[0]),
          brokeTool,
          brokeToolName,
          player: toolPlayer,
        });
      });
    }
    let preparedBundle = await collectQuestionsForQuiz(req, questionsNeeded, {
      activeClass,
      classSettings,
    });
    // Local sources may return fewer questions than requiredStreak; recycle like before.
    if (preparedBundle.source === 'local' && preparedBundle.questions.length > 0) {
      const recycled = [];
      for (let i = 0; i < questionsNeeded; i++) {
        recycled.push(preparedBundle.questions[i % preparedBundle.questions.length]);
      }
      preparedBundle = {
        ...preparedBundle,
        questions: recycled,
        gradesWithQuizBank: questionsGradeWithQuizBank(recycled),
      };
    }
    if (preparedBundle.questions.length === 0) {
      return res.status(404).json({
        error: 'No eligible quiz questions available.',
        code: 'NO_MASTERY_QUESTIONS',
      });
    }

    const sessionId = crypto.randomBytes(12).toString('hex');
    req.session.activeQuiz = {
      sessionId,
      requiredStreak,
      correctStreak: startProgress,
      currentIndex: 0,
      scope: preparedBundle.scope,
      questions: preparedBundle.questions,
      gradesWithQuizBank: preparedBundle.gradesWithQuizBank,
      pendingAction,
    };

    req.session.save((saveErr) => {
      if (saveErr) {
        console.error('[API] Quiz session save error:', saveErr);
        return res.status(500).json({ error: 'Failed to initialize quiz session' });
      }
      return res.json({
        skipped: false,
        resumed: false,
        sessionId,
        requiredStreak,
        correctStreak: startProgress,
        scope: preparedBundle.scope || null,
        question: sanitizeQuestionForClient(preparedBundle.questions[0]),
        brokeTool,
        brokeToolName,
        player: toolPlayer,
      });
    });
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) console.error('[API] POST /api/garage/action/start error:', err);
    return res.status(status).json({
      error: err.message || 'Unable to load QuizBank mastery questions',
      code: err.code || 'QUIZBANK_ERROR',
    });
  }
});

router.post('/quiz/answer', async (req, res) => {
  try {
    const userId = req.session.userId;
    if (!userId) return res.status(401).json({ error: 'Authentication required' });
    if (isUserLockedInOnlineMatch(req, userId)) {
      return res.status(409).json({ error: 'Cannot complete garage actions while in an active online match.' });
    }

    const active = req.session && req.session.activeQuiz;
    if (!active) {
      return res.status(400).json({ error: 'No active quiz session' });
    }

    const body = req.body || {};
    if (!body.sessionId || body.sessionId !== active.sessionId) {
      return res.status(400).json({ error: 'Quiz session mismatch' });
    }

    const choiceIdx = parseInt(body.choiceIdx, 10);
    if (!Number.isFinite(choiceIdx) || choiceIdx < 0) {
      return res.status(400).json({ error: 'Valid choiceIdx required' });
    }

    const currentQ = active.questions[active.currentIndex];
    if (!currentQ) {
      req.session.activeQuiz = null;
      return res.status(400).json({ error: 'Quiz session already completed' });
    }

    const pitStop = (active.pendingAction && active.pendingAction.pitStop) || null;
    if (pitStop) {
      const { raceSettlement } = await loadEsmModules();
      const open = await raceSettlement.getOpenPitStop(db, { userId, tournamentId: pitStop.tournamentId });
      if (!open.ok) {
        req.session.activeQuiz = null;
        return req.session.save(() => res.status(open.status).json({ error: open.error, code: open.code }));
      }
    }

    let graded;
    try {
      graded = await resolveQuestionCorrectness(req, currentQ, choiceIdx);
    } catch (gradeErr) {
      if (gradeErr && gradeErr.code === 'MASTERY_ATTEMPT_ALREADY_GRADED') {
        req.session.activeQuiz = null;
        return req.session.save(() =>
          res.status(400).json({ error: 'Quiz session expired. Please retry the garage action.', code: gradeErr.code })
        );
      }
      const status = gradeErr.status || 502;
      return res.status(status).json({
        error: gradeErr.message || 'Unable to grade QuizBank mastery answer',
        code: gradeErr.code || 'QUIZBANK_ERROR',
      });
    }

    const { playerService, raceSettlement } = await loadEsmModules();
    const isCorrect = graded.isCorrect;

    // Pit stop work is paid for in questions, not career hours.
    let pitQuestionsLeft = null;
    if (pitStop) {
      const spent = await raceSettlement.spendPitStopQuestion(db, { userId, tournamentId: pitStop.tournamentId });
      if (!spent.ok) {
        req.session.activeQuiz = null;
        return req.session.save(() => res.status(spent.status).json({ error: spent.error, code: spent.code }));
      }
      pitQuestionsLeft = spent.questionsLeft;
    }
    const withCareerHour = (payload, tickOpts) => (pitStop
      ? { ...payload, pitQuestionsLeft }
      : mergeCareerQuizTick(playerService, db, userId, payload, tickOpts));

    if (isCorrect) {
      active.correctStreak += 1;
      active.currentIndex += 1;

      if (active.correctStreak >= active.requiredStreak) {
        const pendingAction = active.pendingAction;
        req.session.activeQuiz = null;

        let player = null;
        let count = null;
        let brokeItem = false;
        let fubar = false;
        if (pendingAction) {
          const execRes = await playerService.executeGarageAction(db, userId, pendingAction);
          if (!execRes.ok) {
            return req.session.save(() =>
              res.status(execRes.status || 400).json({ error: execRes.error })
            );
          }
          player = execRes.player;
          count = execRes.count ?? null;
          brokeItem = Boolean(execRes.brokeItem);
          fubar = Boolean(execRes.fubar);
        }

        const result = await withCareerHour({
          correct: true,
          done: true,
          passed: true,
          brokeItem,
          fubar,
          correctStreak: active.correctStreak,
          requiredStreak: active.requiredStreak,
          count,
          player,
        }, { deferDayEnd: true, settleOvernight: true });
        return req.session.save(() => res.json(result));
      }

      const pendingRepair = active.pendingAction;
      let progressPlayer = null;
      if (pendingRepair && pendingRepair.isRepair && pendingRepair.partUid) {
        const saved = await playerService.saveRepairProgress(db, userId, pendingRepair.partUid, active.correctStreak);
        if (pitStop) progressPlayer = saved.player;
      }

      // Out of pit stop questions: the work stops here and a repair keeps its progress.
      if (pitStop && pitQuestionsLeft <= 0) {
        req.session.activeQuiz = null;
        return req.session.save(() => res.json({
          correct: true,
          done: true,
          passed: false,
          interrupted: true,
          brokeItem: false,
          correctStreak: active.correctStreak,
          requiredStreak: active.requiredStreak,
          pitQuestionsLeft,
          player: progressPlayer,
        }));
      }

      const nextQ = active.questions[active.currentIndex];
      const result = await withCareerHour({
        correct: true,
        done: false,
        passed: false,
        brokeItem: false,
        correctStreak: active.correctStreak,
        requiredStreak: active.requiredStreak,
        nextQuestion: sanitizeQuestionForClient(nextQ),
        player: progressPlayer,
      }, { deferDayEnd: true, settleOvernight: false });

      // A repair that is still unfinished stops when the answer puts the clock past midnight.
      // Progress stays on the part; only a failed answer clears it.
      if (pendingRepair && pendingRepair.isRepair && careerHourCrossedMidnight(result)) {
        req.session.activeQuiz = null;
        const settled = await mergeCareerQuizTick(playerService, db, userId, {
          ...result,
          done: true,
          passed: false,
          interrupted: true,
          nextQuestion: undefined,
        }, { deferDayEnd: true, settleOvernight: true, skipHour: true });
        return req.session.save(() => res.json(settled));
      }
      return req.session.save(() => res.json(result));
    }

    // Wrong answer -> server rolls part breakage and updates SQLite if broken
    const pendingAction = active.pendingAction;
    req.session.activeQuiz = null;
    const failRes = await playerService.applyFailedGarageAction(db, userId, pendingAction);

    const result = await withCareerHour({
      correct: false,
      done: true,
      passed: false,
      brokeItem: Boolean(failRes.brokeItem),
      fubar: Boolean(failRes.fubar),
      brokenPartName: failRes.brokenPartName || null,
      correctStreak: active.correctStreak,
      requiredStreak: active.requiredStreak,
      player: failRes.player || null,
    }, { deferDayEnd: true, settleOvernight: true });
    return req.session.save(() => res.json(result));
  } catch (err) {
    console.error('[API] POST /api/quiz/answer error:', err);
    return res.status(500).json({ error: 'Failed to process quiz answer' });
  }
});

// ---------------------------------------------------------------------------
// Mechanic Job Quiz Endpoints (Endless Shift: default $25 credited directly in SQLite)
// ---------------------------------------------------------------------------

const JOB_MAX_MISS_STREAK = 3;
const JOB_HIRE_STREAK = 5;

const GARAGE_ACTION_LABELS = Object.freeze({
  install: 'INSTALL',
  remove: 'REMOVE',
  repair_installed: 'REPAIR IN-PLACE',
  repair_inventory: 'REPAIR',
  breakdown: 'BREAK DOWN',
  strip: 'STRIP ALL PARTS',
});

function makeTeacherGarageQuestion(pendingAction, isTeacher = true, questionIdx = 0, requiredStreak = 1) {
  const prefix = isTeacher ? 'Teacher Mode' : 'Question Bypass';
  const action = pendingAction && pendingAction.action;
  const actionLabel = GARAGE_ACTION_LABELS[action] || String(action || 'GARAGE ACTION').toUpperCase();
  const partName = (pendingAction && pendingAction.partName) || 'part';
  const progress = requiredStreak > 1 ? ` (${questionIdx + 1}/${requiredStreak})` : '';
  return {
    id: `teacher-confirm-garage-${questionIdx}`,
    prompt: `${prefix}: Confirm ${actionLabel} for ${partName}${progress}.`,
    choices: ['CONFIRM'],
    correctIndex: 0,
    hierarchy: null,
  };
}

function makeTeacherJobQuestion(rewardPerCorrect = JOB_REWARD_PER_CORRECT, isTeacher = true, isJobHunt = false) {
  const amt = Math.max(0, Math.floor(Number(rewardPerCorrect) || 0));
  const prefix = isTeacher ? 'Teacher Mode' : 'Question Bypass';
  if (isJobHunt) {
    return {
      id: 'teacher-confirm-hire',
      prompt: `${prefix}: Confirm to get hired for a new Mechanic Job.`,
      choices: ['CONFIRM (GET HIRED)'],
      correctIndex: 0,
      hierarchy: null,
    };
  }
  return {
    id: 'teacher-confirm',
    prompt: `${prefix}: Confirm to collect $${amt.toLocaleString()} for this Mechanic Job shift.`,
    choices: [`CONFIRM (+$${amt.toLocaleString()})`],
    correctIndex: 0,
    hierarchy: null,
  };
}

function buildJobStartPayload({
  sessionId,
  hasJob,
  mode,
  missStreak,
  rewardPerCorrect,
  jobRaiseLevel,
  jobRaiseBonus,
  requiredRaiseStreak,
  baseJobReward,
  scope,
  question,
}) {
  return {
    sessionId,
    hasJob,
    mode,
    missStreak,
    maxMisses: JOB_MAX_MISS_STREAK,
    hireStreak: 0,
    requiredHireStreak: JOB_HIRE_STREAK,
    rewardPerCorrect,
    baseJobReward,
    jobRaiseLevel,
    jobRaiseBonus,
    requiredRaiseStreak,
    correctCount: 0,
    earnedCash: 0,
    scope,
    question,
  };
}

router.post('/quiz/job/start', async (req, res) => {
  try {
    const userId = req.session.userId;
    if (!userId) return res.status(401).json({ error: 'Authentication required' });

    const { playerService } = await loadEsmModules();
    const playerState = await playerService.loadPlayerSave(db, userId);
    const careerGate = playerService.assertCareerAction(playerState.career, 'job');
    if (!careerGate.ok) {
      return res.status(careerGate.status || 403).json({
        error: careerGate.error,
        code: careerGate.code || 'CAREER_BLOCKED',
      });
    }
    const hasJob = playerState.hasJob !== false;
    const mode = hasJob ? 'WORK' : 'JOB_HUNT';
    const missStreak = hasJob ? playerState.jobMissStreak : 0;
    const jobRaiseLevel = Number.isFinite(Number(playerState.jobRaiseLevel))
      ? Math.max(0, Math.floor(Number(playerState.jobRaiseLevel)))
      : 0;
    const jobCorrectStreak = hasJob && Number.isFinite(Number(playerState.jobCorrectStreak))
      ? Math.max(0, Math.floor(Number(playerState.jobCorrectStreak)))
      : 0;

    const activeClass = await resolveSessionActiveClass(req);
    const classSettings = await getEffectiveClassSettings(activeClass);
    const baseJobReward = classSettings && Number.isFinite(Number(classSettings.jobReward))
      ? Number(classSettings.jobReward)
      : JOB_REWARD_PER_CORRECT;
    const jobRaiseBonus = classSettings && Number.isFinite(Number(classSettings.jobRaiseBonus))
      ? Number(classSettings.jobRaiseBonus)
      : JOB_RAISE_BONUS_DEFAULT;
    const requiredRaiseStreak = classSettings && Number.isFinite(Number(classSettings.jobRaiseStreak))
      ? normalizeJobRaiseStreak(classSettings.jobRaiseStreak)
      : JOB_RAISE_STREAK_DEFAULT;
    const rewardPerCorrect = computeJobRewardPerCorrect(baseJobReward, jobRaiseLevel, jobRaiseBonus);

    // Resume unanswered job question so LEAVE JOB cannot fish for a new QuizBank pick.
    const existingJobQuiz = req.session && req.session.activeJobQuiz;
    if (
      existingJobQuiz &&
      sessionHasUnansweredQuestion(existingJobQuiz) &&
      Boolean(existingJobQuiz.hasJob !== false) === hasJob &&
      (existingJobQuiz.mode || (existingJobQuiz.hasJob !== false ? 'WORK' : 'JOB_HUNT')) === mode
    ) {
      existingJobQuiz.hasJob = hasJob;
      existingJobQuiz.mode = mode;
      existingJobQuiz.missStreak = missStreak;
      existingJobQuiz.jobCorrectStreak = jobCorrectStreak;
      existingJobQuiz.jobRaiseLevel = jobRaiseLevel;
      existingJobQuiz.baseJobReward = baseJobReward;
      existingJobQuiz.jobRaiseBonus = jobRaiseBonus;
      existingJobQuiz.requiredRaiseStreak = requiredRaiseStreak;
      existingJobQuiz.rewardPerCorrect = rewardPerCorrect;
      const currentQ = existingJobQuiz.questions[existingJobQuiz.currentIndex];
      return req.session.save((saveErr) => {
        if (saveErr) {
          console.error('[API] Job quiz resume save error:', saveErr);
          return res.status(500).json({ error: 'Failed to resume job quiz session' });
        }
        const payload = buildJobStartPayload({
          sessionId: existingJobQuiz.sessionId,
          hasJob,
          mode,
          missStreak,
          rewardPerCorrect,
          jobRaiseLevel,
          jobRaiseBonus,
          requiredRaiseStreak,
          baseJobReward,
          scope: existingJobQuiz.scope || null,
          question: sanitizeQuestionForClient(currentQ),
        });
        payload.resumed = true;
        payload.correctCount = existingJobQuiz.correctCount || 0;
        payload.earnedCash = existingJobQuiz.earnedCash || 0;
        payload.hireStreak = existingJobQuiz.hireStreak || 0;
        payload.missStreak = existingJobQuiz.missStreak || missStreak;
        return res.json(payload);
      });
    }

    if (existingJobQuiz && sessionHasUnansweredQuestion(existingJobQuiz)) {
      stashUnansweredQuizQuestions(req, existingJobQuiz);
    }
    req.session.activeJobQuiz = null;
    if (req.session.activeQuiz && sessionHasUnansweredQuestion(req.session.activeQuiz)) {
      stashUnansweredQuizQuestions(req, req.session.activeQuiz);
      req.session.activeQuiz = null;
    }

    const shouldBypassQuiz =
      Boolean(classSettings && classSettings.allPlayersQuizBypass) ||
      (res.locals.isTeacher && (await getTeacherQuizBypass(userId)));
    if (shouldBypassQuiz) {
      const teacherQ = makeTeacherJobQuestion(rewardPerCorrect, res.locals.isTeacher, !hasJob);
      const sessionId = crypto.randomBytes(12).toString('hex');
      req.session.activeJobQuiz = {
        sessionId,
        teacherMode: true,
        isTeacherPrompt: Boolean(res.locals.isTeacher),
        hasJob,
        mode,
        missStreak,
        maxMisses: JOB_MAX_MISS_STREAK,
        hireStreak: 0,
        requiredHireStreak: JOB_HIRE_STREAK,
        jobCorrectStreak,
        jobRaiseLevel,
        baseJobReward,
        jobRaiseBonus,
        requiredRaiseStreak,
        rewardPerCorrect,
        scope: null,
        questions: [teacherQ],
        currentIndex: 0,
        correctCount: 0,
        earnedCash: 0,
        lastAnswerAt: 0,
      };
      return req.session.save((saveErr) => {
        if (saveErr) {
          console.error('[API] Job quiz session save error:', saveErr);
          return res.status(500).json({ error: 'Failed to initialize job quiz session' });
        }
        return res.json(buildJobStartPayload({
          sessionId,
          hasJob,
          mode,
          missStreak,
          rewardPerCorrect,
          jobRaiseLevel,
          jobRaiseBonus,
          requiredRaiseStreak,
          baseJobReward,
          scope: null,
          question: sanitizeQuestionForClient(teacherQ),
        }));
      });
    }

    const preparedBundle = await collectQuestionsForQuiz(req, 10, {
      activeClass,
      classSettings,
    });
    if (preparedBundle.questions.length === 0) {
      return res.status(404).json({
        error: 'No eligible quiz questions available.',
        code: 'NO_MASTERY_QUESTIONS',
      });
    }

    const sessionId = crypto.randomBytes(12).toString('hex');
    req.session.activeJobQuiz = {
      sessionId,
      teacherMode: false,
      hasJob,
      mode,
      missStreak,
      maxMisses: JOB_MAX_MISS_STREAK,
      hireStreak: 0,
      requiredHireStreak: JOB_HIRE_STREAK,
      jobCorrectStreak,
      jobRaiseLevel,
      baseJobReward,
      jobRaiseBonus,
      requiredRaiseStreak,
      rewardPerCorrect,
      scope: preparedBundle.scope,
      questions: preparedBundle.questions,
      gradesWithQuizBank: preparedBundle.gradesWithQuizBank,
      currentIndex: 0,
      correctCount: 0,
      earnedCash: 0,
      lastAnswerAt: 0,
    };

    req.session.save((saveErr) => {
      if (saveErr) {
        console.error('[API] Job quiz session save error:', saveErr);
        return res.status(500).json({ error: 'Failed to initialize job quiz session' });
      }
      return res.json(buildJobStartPayload({
        sessionId,
        hasJob,
        mode,
        missStreak,
        rewardPerCorrect,
        jobRaiseLevel,
        jobRaiseBonus,
        requiredRaiseStreak,
        baseJobReward,
        scope: preparedBundle.scope,
        question: sanitizeQuestionForClient(preparedBundle.questions[0]),
      }));
    });
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) console.error('[API] POST /api/quiz/job/start error:', err);
    return res.status(status).json({
      error: err.message || 'Unable to load QuizBank mastery questions',
      code: err.code || 'QUIZBANK_ERROR',
    });
  }
});

router.post('/quiz/job/answer', async (req, res) => {
  try {
    const userId = req.session.userId;
    if (!userId) return res.status(401).json({ error: 'Authentication required' });

    const active = req.session && req.session.activeJobQuiz;
    if (!active) {
      return res.status(400).json({ error: 'No active job quiz session' });
    }

    const body = req.body || {};
    if (!body.sessionId || body.sessionId !== active.sessionId) {
      return res.status(400).json({ error: 'Job quiz session mismatch' });
    }

    const now = Date.now();
    if (active.lastAnswerAt && now - active.lastAnswerAt < JOB_ANSWER_MIN_INTERVAL_MS) {
      return res.status(429).json({ error: 'Answering too fast; please wait a moment.' });
    }

    const choiceIdx = parseInt(body.choiceIdx, 10);
    if (!Number.isFinite(choiceIdx) || choiceIdx < 0) {
      return res.status(400).json({ error: 'Valid choiceIdx required' });
    }

    const currentQ = active.questions[active.currentIndex];
    if (!currentQ) {
      return res.status(400).json({ error: 'Job quiz question unavailable' });
    }

    const { playerService } = await loadEsmModules();

    // Jobs close at 6PM: a shift already open past closing ends without grading or paying.
    const preState = await playerService.loadPlayerSave(db, userId);
    const preGate = playerService.assertCareerAction(preState.career, 'job');
    if (!preGate.ok) {
      req.session.activeJobQuiz = null;
      return req.session.save(() => res.json({
        correct: false,
        answered: false,
        shiftOver: true,
        error: preGate.error,
        code: preGate.code,
        reward: 0,
        correctAnswerText: null,
        hasJob: active.mode !== 'JOB_HUNT',
        mode: active.mode,
        fired: false,
        hired: false,
        raised: false,
        done: true,
        missStreak: active.missStreak || 0,
        maxMisses: Number(active.maxMisses) || JOB_MAX_MISS_STREAK,
        hireStreak: active.hireStreak || 0,
        requiredHireStreak: Number(active.requiredHireStreak) || JOB_HIRE_STREAK,
        correctCount: active.correctCount,
        earnedCash: active.earnedCash,
        playerMoney: null,
        nextQuestion: null,
      }));
    }

    let graded;
    try {
      graded = await resolveQuestionCorrectness(req, currentQ, choiceIdx);
    } catch (gradeErr) {
      if (gradeErr && gradeErr.code === 'MASTERY_ATTEMPT_ALREADY_GRADED') {
        req.session.activeJobQuiz = null;
        return req.session.save(() =>
          res.status(400).json({ error: 'Job quiz session expired. Please restart the job.', code: gradeErr.code })
        );
      }
      const status = gradeErr.status || 502;
      return res.status(status).json({
        error: gradeErr.message || 'Unable to grade QuizBank mastery answer',
        code: gradeErr.code || 'QUIZBANK_ERROR',
      });
    }

    // Only stamp lastAnswerAt after a successful grade so network failures can retry.
    active.lastAnswerAt = now;

    const isCorrect = graded.isCorrect;
    const correctAnswerText = graded.correctAnswerText || '';
    const baseJobReward = Number.isFinite(Number(active.baseJobReward))
      ? Number(active.baseJobReward)
      : (Number.isFinite(Number(active.rewardPerCorrect)) ? Number(active.rewardPerCorrect) : JOB_REWARD_PER_CORRECT);
    const jobRaiseBonus = Number.isFinite(Number(active.jobRaiseBonus))
      ? Number(active.jobRaiseBonus)
      : JOB_RAISE_BONUS_DEFAULT;
    const requiredRaiseStreak = Number(active.requiredRaiseStreak) || JOB_RAISE_STREAK_DEFAULT;
    let jobRaiseLevel = Number.isFinite(Number(active.jobRaiseLevel))
      ? Math.max(0, Math.floor(Number(active.jobRaiseLevel)))
      : 0;
    let rewardPerCorrect = computeJobRewardPerCorrect(baseJobReward, jobRaiseLevel, jobRaiseBonus);
    active.rewardPerCorrect = rewardPerCorrect;
    const isJobHunt = active.mode === 'JOB_HUNT';
    const maxMisses = Number(active.maxMisses) || JOB_MAX_MISS_STREAK;
    const requiredHireStreak = Number(active.requiredHireStreak) || JOB_HIRE_STREAK;

    let reward = 0;
    let playerMoney = null;
    let raised = false;

    if (isJobHunt) {
      if (isCorrect) {
        active.hireStreak = active.teacherMode
          ? requiredHireStreak
          : ((active.hireStreak || 0) + 1);
        if (active.hireStreak >= requiredHireStreak) {
          const hireRes = await playerService.setJobStatus(db, userId, true);
          jobRaiseLevel = hireRes.jobRaiseLevel ?? jobRaiseLevel;
          rewardPerCorrect = computeJobRewardPerCorrect(baseJobReward, jobRaiseLevel, jobRaiseBonus);
          req.session.activeJobQuiz = null;
          const hirePayload = await mergeCareerQuizTick(playerService, db, userId, {
            correct: true,
            reward: 0,
            correctAnswerText: null,
            hasJob: true,
            mode: 'JOB_HUNT',
            fired: false,
            hired: true,
            raised: false,
            done: true,
            missStreak: 0,
            maxMisses,
            hireStreak: active.hireStreak,
            requiredHireStreak,
            jobRaiseLevel,
            jobRaiseBonus,
            rewardPerCorrect,
            correctCount: active.correctCount,
            earnedCash: active.earnedCash,
            playerMoney: null,
            nextQuestion: null,
          });
          return req.session.save(() => res.json(hirePayload));
        }
      } else {
        active.hireStreak = 0;
      }
    } else {
      const progress = await playerService.applyJobWorkAnswerProgress(db, userId, {
        correct: isCorrect,
        raiseStreakNeeded: requiredRaiseStreak,
      });
      active.missStreak = progress.jobMissStreak;
      active.jobCorrectStreak = progress.jobCorrectStreak;
      active.jobRaiseLevel = progress.jobRaiseLevel;
      jobRaiseLevel = progress.jobRaiseLevel;
      raised = Boolean(progress.raised);
      rewardPerCorrect = computeJobRewardPerCorrect(baseJobReward, jobRaiseLevel, jobRaiseBonus);
      active.rewardPerCorrect = rewardPerCorrect;
      active.baseJobReward = baseJobReward;
      active.jobRaiseBonus = jobRaiseBonus;

      if (isCorrect) {
        reward = rewardPerCorrect;
        // Pay uses pre-raise rate for the answer that earned the raise, then bump for next Q.
        if (raised) {
          const priorLevel = Math.max(0, jobRaiseLevel - 1);
          reward = computeJobRewardPerCorrect(baseJobReward, priorLevel, jobRaiseBonus);
          active.rewardPerCorrect = rewardPerCorrect;
        }
        active.correctCount += 1;
        active.earnedCash += reward;
        const creditRes = await playerService.creditMoney(db, userId, reward, { kind: 'wages', label: 'JOB PAY' });
        playerMoney = creditRes.money;
      } else if (active.missStreak >= maxMisses) {
        const fireRes = await playerService.setJobStatus(db, userId, false);
        jobRaiseLevel = fireRes.jobRaiseLevel ?? 0;
        rewardPerCorrect = computeJobRewardPerCorrect(baseJobReward, jobRaiseLevel, jobRaiseBonus);
        req.session.activeJobQuiz = null;
        const firePayload = await mergeCareerQuizTick(playerService, db, userId, {
          correct: false,
          reward: 0,
          correctAnswerText,
          hasJob: false,
          mode: 'WORK',
          fired: true,
          hired: false,
          raised: false,
          done: true,
          missStreak: active.missStreak,
          maxMisses,
          hireStreak: 0,
          requiredHireStreak,
          jobRaiseLevel,
          jobRaiseBonus,
          rewardPerCorrect,
          correctCount: active.correctCount,
          earnedCash: active.earnedCash,
          playerMoney: null,
          nextQuestion: null,
        });
        return req.session.save(() => res.json(firePayload));
      }
    }

    active.currentIndex += 1;

    if (active.currentIndex >= active.questions.length) {
      if (active.teacherMode) {
        active.questions = [makeTeacherJobQuestion(rewardPerCorrect, active.isTeacherPrompt !== false, isJobHunt)];
        active.gradesWithQuizBank = false;
        active.currentIndex = 0;
      } else {
        try {
          const preparedFresh = await collectQuestionsForQuiz(req, 10);
          if (preparedFresh.questions.length === 0) throw new Error('empty refill');
          active.scope = preparedFresh.scope || active.scope;
          active.questions = preparedFresh.questions;
          active.gradesWithQuizBank = preparedFresh.gradesWithQuizBank;
          active.currentIndex = 0;
        } catch {
          // Local recycle only — mastery attempts cannot be re-graded.
          if (questionsGradeWithQuizBank(active.questions) || active.gradesWithQuizBank) {
            req.session.activeJobQuiz = active;
            return req.session.save(() =>
              res.status(502).json({
                error: 'Could not load more QuizBank mastery questions. Please leave and reopen the job.',
                code: 'QUIZBANK_REFILL_FAILED',
                correct: isCorrect,
                reward,
                correctAnswerText: isCorrect ? null : correctAnswerText,
                hasJob: !isJobHunt,
                mode: active.mode,
                fired: false,
                hired: false,
                raised,
                done: true,
                missStreak: active.missStreak || 0,
                maxMisses,
                hireStreak: active.hireStreak || 0,
                requiredHireStreak,
                jobRaiseLevel,
                jobRaiseBonus,
                rewardPerCorrect,
                correctCount: active.correctCount,
                earnedCash: active.earnedCash,
                playerMoney,
                nextQuestion: null,
              })
            );
          }
          active.questions = shuffleArray(active.questions).map((q) => ({
            ...q,
            ...prepareServerQuestion({
              id: q.id,
              prompt: q.prompt,
              answers: q.choices,
              correctIndex: q.correctIndex,
              hierarchy: q.hierarchy,
            }),
          }));
          active.currentIndex = 0;
        }
      }
    }

    const nextQ = active.questions[active.currentIndex];
    const result = await mergeCareerQuizTick(playerService, db, userId, {
      correct: isCorrect,
      reward,
      correctAnswerText: isCorrect ? null : correctAnswerText,
      hasJob: !isJobHunt,
      mode: active.mode,
      fired: false,
      hired: false,
      raised,
      done: false,
      missStreak: active.missStreak || 0,
      maxMisses,
      hireStreak: active.hireStreak || 0,
      requiredHireStreak,
      jobRaiseLevel,
      jobRaiseBonus,
      rewardPerCorrect,
      correctCount: active.correctCount,
      earnedCash: active.earnedCash,
      playerMoney,
      nextQuestion: sanitizeQuestionForClient(nextQ),
    });

    // Jobs close after 6PM or when the day rolls over: this answer counts, then the shift ends.
    const closed = result.career && !playerService.assertCareerAction(result.career, 'job').ok;
    if (result.advancedDay || closed) {
      result.done = true;
      result.shiftOver = true;
      result.nextQuestion = null;
      req.session.activeJobQuiz = null;
    }

    return req.session.save(() => res.json(result));
  } catch (err) {
    console.error('[API] POST /api/quiz/job/answer error:', err);
    return res.status(500).json({ error: 'Failed to verify job quiz answer' });
  }
});

// ---------------------------------------------------------------------------
// Shared Time Trial Leaderboards (Read-only; writes only via verified replay)
// ---------------------------------------------------------------------------

router.get('/leaderboards', async (req, res) => {
  try {
    await ensureAllMapRivalsSeeded();
    const rows = await all(
      `SELECT id, map_id, user_id, player_name, build_name, total_time, best_lap, is_rival, is_wet, weather, replay_path
       FROM leaderboard_entries
       WHERE (weather = 'clear' OR weather IS NULL OR weather = '') AND physics_version = ?
       ORDER BY map_id ASC, total_time ASC, id ASC`,
      [LEADERBOARD_PHYSICS_VERSION]
    );

    const boards = {};
    for (const mapId of Object.keys(MAP_PAR_TIMES)) {
      boards[mapId] = [];
    }

    for (const row of rows) {
      if (!Object.prototype.hasOwnProperty.call(MAP_PAR_TIMES, row.map_id)) continue;
      const list = boards[row.map_id];
      if (list && list.length < LEADERBOARD_LIMIT) {
        list.push(formatLeaderboardRow(row, req.session.userId));
      }
    }

    return res.json({
      weather: 'clear',
      boards,
      weatherBoards: { clear: boards },
    });
  } catch (err) {
    console.error('[API] GET /api/leaderboards error:', err);
    return res.status(500).json({ error: 'Failed to load leaderboards' });
  }
});

// ---------------------------------------------------------------------------
// Server-Verified Single-Player Time Trials & Offline Tournaments
// ---------------------------------------------------------------------------

router.post('/races/time-trial/start', async (req, res) => {
  try {
    const userId = req.session.userId;
    if (!userId) return res.status(401).json({ code: 'AUTH_REQUIRED', error: 'Authentication required' });

    const mapId = String(req.body?.mapId || '').trim();
    if (!Object.prototype.hasOwnProperty.call(MAP_PAR_TIMES, mapId)) {
      return res.status(400).json({ code: 'UNKNOWN_MAP', error: 'Unknown mapId' });
    }

    const { raceSettlement } = await loadEsmModules();
    const result = await raceSettlement.startTimeTrialSession(db, {
      userId,
      mapId,
      weather: req.body?.weather,
      player2Active: Boolean(req.body?.player2Active),
      player2BuildIdx: req.body?.player2BuildIdx,
      clientRequestId: req.body?.clientRequestId,
      // A page that sends no hash predates the check and runs older rules.
      compatHash: typeof req.body?.compatHash === 'string' ? req.body.compatHash.slice(0, 64) : 'missing',
      ...racePoolBody(req.body),
    });
    if (result.ok && liveAuthorityEnabled('LIVE_AUTHORITY_TIME_TRIAL')) {
      result.data.authorityMode = 'live';
      await markLiveAuthoritySession('TIME_TRIAL', result.data.raceId, 0, true);
    }
    return sendSettlementResult(res, result);
  } catch (err) {
    console.error('[API] POST /api/races/time-trial/start error:', err);
    return res.status(500).json({ code: 'START_FAILED', error: 'Failed to start Time Trial session' });
  }
});

router.post('/races/time-trial/wreck', async (req, res) => {
  try {
    const userId = req.session.userId;
    if (!userId) return res.status(401).json({ code: 'AUTH_REQUIRED', error: 'Authentication required' });

    const { raceSettlement } = await loadEsmModules();
    const result = await raceSettlement.commitRaceWreckDamage(db, {
      userId,
      mode: 'TIME_TRIAL',
      raceId: req.body?.raceId,
      round: 0,
      brokenPartUids: req.body?.brokenPartUids,
    });
    return sendSettlementResult(res, result);
  } catch (err) {
    console.error('[API] POST /api/races/time-trial/wreck error:', err);
    return res.status(500).json({ code: 'WRECK_FAILED', error: 'Failed to commit Time Trial wreck damage' });
  }
});

router.get('/races/:raceId/rounds/:round/result', async (req, res) => {
  try {
    const userId = req.session.userId;
    if (!userId) return res.status(401).json({ code: 'AUTH_REQUIRED', error: 'Authentication required' });

    const round = Number(req.params.round);
    if (!Number.isInteger(round) || round < 0) {
      return res.status(400).json({ code: 'ROUND_MISMATCH', error: 'Invalid round.' });
    }

    const raceId = String(req.params.raceId || '').slice(0, 64);
    if (!raceId) {
      return res.status(400).json({ code: 'SESSION_MISSING', error: 'Invalid raceId.' });
    }

    const receipt = await db.get(
      `SELECT mode, status, payout, balance_before, balance_after, response_json
       FROM race_settlement_receipts
       WHERE user_id = ? AND race_id = ? AND round = ?`,
      [userId, raceId, round]
    );
    if (receipt) {
      let response = null;
      try { response = JSON.parse(receipt.response_json); } catch { response = null; }
      if (response) {
        const { digipogRewardService } = await loadEsmModules();
        const liveReward = await digipogRewardService.getDigipogRewardStatus(db, {
          receiptId: response.receiptId || null,
          userId,
          mode: receipt.mode,
          raceId,
          round,
        });
        return res.status(200).json({
          ...response,
          ...(liveReward ? { digipogReward: liveReward } : {}),
          persistedStatus: 'SETTLED',
        });
      }
    }

    const session = await db.get(
      `SELECT status, mode, meta_json, descriptor_json
       FROM race_sessions
       WHERE user_id = ? AND race_id = ? AND round = ?`,
      [userId, raceId, round]
    );
    if (!session) {
      return res.status(404).json({ code: 'SESSION_MISSING', error: 'Race result not found.' });
    }
    if (session.status === 'FINISHING') {
      try {
        let meta = {};
        try { meta = JSON.parse(session.meta_json || '{}'); } catch {}
        if (meta.liveTerminal) {
          const { raceSettlement } = await loadEsmModules();
          let recovery = null;
          if (session.mode === 'TIME_TRIAL') {
            recovery = await raceSettlement.settleLiveTimeTrialFinish(db, {
              userId,
              playerName: req.session.user || 'PLAYER',
              raceId,
              terminalResult: meta.liveTerminal,
            });
          } else if (session.mode === 'CONTEST') {
            recovery = await raceSettlement.settleLiveContestFinish(db, { userId, contestId: raceId, terminalResult: meta.liveTerminal });
          } else if (session.mode === 'TOURNAMENT') {
            recovery = await raceSettlement.settleLiveTournamentRoundFinish(db, {
              userId,
              tournamentId: raceId,
              round,
              terminalResult: meta.liveTerminal,
            });
          }
          if (recovery && recovery.ok) {
            return res.status(200).json({ ...recovery.data, persistedStatus: 'SETTLED' });
          }
        }
      } catch (err) {
        console.error('[API] Live terminal recovery failed:', err);
      }
      return res.status(202).json({ ok: false, code: 'RESULT_PENDING', status: 'PENDING', error: 'Authoritative result is awaiting persistence.' });
    }
    return res.status(409).json({ ok: false, code: 'RESULT_NOT_SETTLED', status: session.status, error: 'Race result is not yet committed.' });
  } catch (err) {
    console.error('[API] GET race result error:', err);
    return res.status(500).json({ code: 'RECEIPT_LOOKUP_FAILED', error: 'Failed to look up race result.' });
  }
});

router.post('/races/time-trial/finish', async (req, res) => {
  try {
    const userId = req.session.userId;
    if (!userId) return res.status(401).json({ code: 'AUTH_REQUIRED', error: 'Authentication required' });

    if (req.body?.raceId) {
      const liveSession = await db.get(
        `SELECT meta_json FROM race_sessions
         WHERE user_id = ? AND mode = 'TIME_TRIAL' AND race_id = ? AND round = 0`,
        [userId, req.body.raceId]
      );
      if (liveSession) {
        let meta = {};
        try { meta = JSON.parse(liveSession.meta_json || '{}'); } catch {}
        if (meta.liveAuthority) {
          return res.status(409).json({
            ok: false,
            code: 'LIVE_AUTHORITY_REQUIRED',
            error: 'This race is live-authoritative. Submit or replay evidence is not accepted.',
          });
        }
      }
    }

    const { raceSettlement } = await loadEsmModules();
    const result = await raceSettlement.settleTimeTrialFinish(db, {
      userId,
      playerName: req.session.user || 'PLAYER',
      raceId: req.body?.raceId,
      p1Inputs: req.body?.p1Inputs,
      p2Inputs: req.body?.p2Inputs,
      checkpoints: req.body?.checkpoints,
      forfeit: Boolean(req.body?.forfeit),
      protocolVersion: req.body?.protocolVersion,
      compatHash: typeof req.body?.compatHash === 'string' ? req.body.compatHash.slice(0, 64) : null,
      clientClaim: req.body?.clientClaim,
      ensureMapRivalsSeeded,
      getBoardForMap,
    });
    return sendSettlementResult(res, result);
  } catch (err) {
    console.error('[API] POST /api/races/time-trial/finish error:', err);
    return res.status(500).json({ code: 'SETTLEMENT_FAILED', error: 'Failed to verify Time Trial run' });
  }
});

router.post('/races/tournament/start', async (req, res) => {
  try {
    const userId = req.session.userId;
    if (!userId) return res.status(401).json({ code: 'AUTH_REQUIRED', error: 'Authentication required' });

    if (req.body?.devStart && !res.locals.isTeacher) {
      return res.status(403).json({ code: 'TEACHER_ONLY', error: 'Teacher permissions required' });
    }
    const { raceSettlement } = await loadEsmModules();
    const result = await raceSettlement.startTournamentSession(db, {
      userId,
      devStart: devStartBody(req.body),
      cupId: req.body?.cupId || 'blue-square',
      classId: req.body?.classId || 'STANDARD',
      player2Active: Boolean(req.body?.player2Active),
      player2BuildIdx: req.body?.player2BuildIdx,
      clientRequestId: req.body?.clientRequestId,
      // A page that sends no hash predates the check and runs older rules.
      compatHash: typeof req.body?.compatHash === 'string' ? req.body.compatHash.slice(0, 64) : 'missing',
      ...racePoolBody(req.body),
      homeBuildId: typeof req.body?.homeBuildId === 'string' ? req.body.homeBuildId : null,
      startIntegrityByBuild: req.body?.startIntegrityByBuild || null,
    });
    if (result.ok && liveAuthorityEnabled('LIVE_AUTHORITY_TOURNAMENT')) {
      result.data.authorityMode = 'live';
      await markLiveAuthoritySession('TOURNAMENT', result.data.tournamentId, 0, true);
    }
    return sendSettlementResult(res, result);
  } catch (err) {
    console.error('[API] POST /api/races/tournament/start error:', err);
    return res.status(500).json({ code: 'START_FAILED', error: 'Failed to start Tournament' });
  }
});

router.post('/races/tournament/select-build', async (req, res) => {
  try {
    const userId = req.session.userId;
    if (!userId) return res.status(401).json({ code: 'AUTH_REQUIRED', error: 'Authentication required' });

    const { raceSettlement } = await loadEsmModules();
    const result = await raceSettlement.selectTournamentBackupBuild(db, {
      userId,
      tournamentId: req.body?.tournamentId,
      buildIdx: req.body?.buildIdx,
      playerNum: Number(req.body?.playerNum) === 2 ? 2 : 1,
    });
    return sendSettlementResult(res, result);
  } catch (err) {
    console.error('[API] POST /api/races/tournament/select-build error:', err);
    return res.status(500).json({ code: 'SELECT_BUILD_FAILED', error: 'Failed to switch tournament build' });
  }
});

// End the temporary garage between rounds: Pit Girl fixes 1 part per car, then the next round is ready.
router.post('/races/tournament/pit-stop/finish', async (req, res) => {
  try {
    const userId = req.session.userId;
    if (!userId) return res.status(401).json({ code: 'AUTH_REQUIRED', error: 'Authentication required' });

    const { raceSettlement } = await loadEsmModules();
    const result = await raceSettlement.finishTournamentPitStop(db, {
      userId,
      tournamentId: req.body?.tournamentId,
    });
    return sendSettlementResult(res, result);
  } catch (err) {
    console.error('[API] POST /api/races/tournament/pit-stop/finish error:', err);
    return res.status(500).json({ code: 'PIT_STOP_FAILED', error: 'Failed to finish the pit stop' });
  }
});

router.post('/races/tournament/abandon', async (req, res) => {
  try {
    const userId = req.session.userId;
    if (!userId) return res.status(401).json({ code: 'AUTH_REQUIRED', error: 'Authentication required' });

    const { raceSettlement } = await loadEsmModules();
    const result = await raceSettlement.recordTournamentAbandon(db, {
      userId,
      tournamentId: req.body?.tournamentId,
    });
    return sendSettlementResult(res, result);
  } catch (err) {
    console.error('[API] POST /api/races/tournament/abandon error:', err);
    return res.status(500).json({ code: 'ABANDON_FAILED', error: 'Failed to record tournament quit' });
  }
});

// Quit Tournament: DNF for the current and every remaining round, then pay out final standings.
router.post('/races/tournament/quit', async (req, res) => {
  try {
    const userId = req.session.userId;
    if (!userId) return res.status(401).json({ code: 'AUTH_REQUIRED', error: 'Authentication required' });

    const { raceSettlement } = await loadEsmModules();
    const result = await raceSettlement.quitTournament(db, {
      userId,
      tournamentId: req.body?.tournamentId,
    });
    return sendSettlementResult(res, result);
  } catch (err) {
    console.error('[API] POST /api/races/tournament/quit error:', err);
    return res.status(500).json({ code: 'QUIT_FAILED', error: 'Failed to record the tournament quit' });
  }
});

router.post('/races/tournament/wreck', async (req, res) => {
  try {
    const userId = req.session.userId;
    if (!userId) return res.status(401).json({ code: 'AUTH_REQUIRED', error: 'Authentication required' });

    const { raceSettlement } = await loadEsmModules();
    const result = await raceSettlement.commitRaceWreckDamage(db, {
      userId,
      mode: 'TOURNAMENT',
      raceId: req.body?.tournamentId,
      round: req.body?.round,
      brokenPartUids: req.body?.brokenPartUids,
    });
    return sendSettlementResult(res, result);
  } catch (err) {
    console.error('[API] POST /api/races/tournament/wreck error:', err);
    return res.status(500).json({ code: 'WRECK_FAILED', error: 'Failed to commit Tournament wreck damage' });
  }
});

router.post('/races/tournament/round-finish', async (req, res) => {
  try {
    const userId = req.session.userId;
    if (!userId) return res.status(401).json({ code: 'AUTH_REQUIRED', error: 'Authentication required' });

    if (req.body?.tournamentId) {
      const round = Number(req.body.round) || 0;
      const liveSession = await db.get(
        `SELECT meta_json FROM race_sessions
         WHERE user_id = ? AND mode = 'TOURNAMENT' AND race_id = ? AND round = ?`,
        [userId, req.body.tournamentId, round]
      );
      if (liveSession) {
        let meta = {};
        try { meta = JSON.parse(liveSession.meta_json || '{}'); } catch {}
        if (meta.liveAuthority) {
          return res.status(409).json({
            ok: false,
            code: 'LIVE_AUTHORITY_REQUIRED',
            error: 'This tournament round is live-authoritative. Replay evidence is not accepted.',
          });
        }
      }
    }

    const { raceSettlement } = await loadEsmModules();
    const result = await raceSettlement.settleTournamentRoundFinish(db, {
      userId,
      tournamentId: req.body?.tournamentId,
      round: req.body?.round,
      p1Inputs: req.body?.p1Inputs,
      p2Inputs: req.body?.p2Inputs,
      checkpoints: req.body?.checkpoints,
      forfeit: Boolean(req.body?.forfeit),
      protocolVersion: req.body?.protocolVersion,
      compatHash: typeof req.body?.compatHash === 'string' ? req.body.compatHash.slice(0, 64) : null,
      clientClaim: req.body?.clientClaim,
    });
    return sendSettlementResult(res, result);
  } catch (err) {
    console.error('[API] POST /api/races/tournament/round-finish error:', err);
    return res.status(500).json({ code: 'SETTLEMENT_FAILED', error: 'Failed to verify Tournament round' });
  }
});

// ---------------------------------------------------------------------------
// Contest Mode (Single Race, Random Cup Map, Winner-Takes-All)
// ---------------------------------------------------------------------------
router.post('/races/contest/start', async (req, res) => {
  try {
    const userId = req.session.userId;
    if (!userId) return res.status(401).json({ code: 'AUTH_REQUIRED', error: 'Authentication required' });

    if (req.body?.devStart && !res.locals.isTeacher) {
      return res.status(403).json({ code: 'TEACHER_ONLY', error: 'Teacher permissions required' });
    }
    const { raceSettlement } = await loadEsmModules();
    const result = await raceSettlement.startContestSession(db, {
      userId,
      devStart: devStartBody(req.body),
      cupId: req.body?.cupId || 'green-circle',
      classId: req.body?.classId || 'STANDARD',
      player2Active: Boolean(req.body?.player2Active),
      player2BuildIdx: req.body?.player2BuildIdx,
      clientRequestId: req.body?.clientRequestId,
      // A page that sends no hash predates the check and runs older rules.
      compatHash: typeof req.body?.compatHash === 'string' ? req.body.compatHash.slice(0, 64) : 'missing',
      ...racePoolBody(req.body),
      startIntegrityByBuild: req.body?.startIntegrityByBuild || null,
    });
    if (result.ok && liveAuthorityEnabled('LIVE_AUTHORITY_CONTEST')) {
      result.data.authorityMode = 'live';
      await markLiveAuthoritySession('CONTEST', result.data.contestId, 0, true);
    }
    return sendSettlementResult(res, result);
  } catch (err) {
    console.error('[API] POST /api/races/contest/start error:', err);
    return res.status(500).json({ code: 'START_FAILED', error: 'Failed to start Contest' });
  }
});

router.post('/races/contest/wreck', async (req, res) => {
  try {
    const userId = req.session.userId;
    if (!userId) return res.status(401).json({ code: 'AUTH_REQUIRED', error: 'Authentication required' });

    const { raceSettlement } = await loadEsmModules();
    const result = await raceSettlement.commitRaceWreckDamage(db, {
      userId,
      mode: 'CONTEST',
      raceId: req.body?.contestId,
      round: 0,
      brokenPartUids: req.body?.brokenPartUids,
    });
    return sendSettlementResult(res, result);
  } catch (err) {
    console.error('[API] POST /api/races/contest/wreck error:', err);
    return res.status(500).json({ code: 'WRECK_FAILED', error: 'Failed to commit Contest wreck damage' });
  }
});

router.post('/races/:raceId/cancel', async (req, res) => {
  try {
    const userId = req.session.userId;
    if (!userId) return res.status(401).json({ code: 'AUTH_REQUIRED', error: 'Authentication required' });
    const mode = String(req.body?.mode || '').toUpperCase();
    if (!['CONTEST', 'TOURNAMENT'].includes(mode)) {
      return res.status(400).json({ code: 'INVALID_CANCEL_MODE', error: 'Invalid race mode.' });
    }
    const raceId = String(req.params.raceId || '').slice(0, 64);
    const round = Number(req.body?.round) || 0;
    const { raceSettlement } = await loadEsmModules();
    const result = await raceSettlement.cancelRaceSession(db, { userId, mode, raceId, round });
    return sendSettlementResult(res, result);
  } catch (err) {
    console.error('[API] POST /api/races/:raceId/cancel error:', err);
    return res.status(500).json({ code: 'CANCEL_FAILED', error: 'Failed to refund and cancel the race.' });
  }
});

router.post('/races/contest/finish', async (req, res) => {
  try {
    const userId = req.session.userId;
    if (!userId) return res.status(401).json({ code: 'AUTH_REQUIRED', error: 'Authentication required' });

    if (req.body?.contestId) {
      const liveSession = await db.get(
        `SELECT meta_json FROM race_sessions
         WHERE user_id = ? AND mode = 'CONTEST' AND race_id = ? AND round = 0`,
        [userId, req.body.contestId]
      );
      if (liveSession) {
        let meta = {};
        try { meta = JSON.parse(liveSession.meta_json || '{}'); } catch {}
        if (meta.liveAuthority) {
          return res.status(409).json({
            ok: false,
            code: 'LIVE_AUTHORITY_REQUIRED',
            error: 'This contest is live-authoritative. Replay evidence is not accepted.',
          });
        }
      }
    }

    const { raceSettlement } = await loadEsmModules();
    const result = await raceSettlement.settleContestFinish(db, {
      userId,
      contestId: req.body?.contestId,
      p1Inputs: req.body?.p1Inputs,
      p2Inputs: req.body?.p2Inputs,
      checkpoints: req.body?.checkpoints,
      forfeit: Boolean(req.body?.forfeit),
      protocolVersion: req.body?.protocolVersion,
      compatHash: typeof req.body?.compatHash === 'string' ? req.body.compatHash.slice(0, 64) : null,
      clientClaim: req.body?.clientClaim,
    });
    return sendSettlementResult(res, result);
  } catch (err) {
    console.error('[API] POST /api/races/contest/finish error:', err);
    return res.status(500).json({ code: 'SETTLEMENT_FAILED', error: 'Failed to verify Contest finish' });
  }
});

// ---------------------------------------------------------------------------
// Online Open Tournament Lobbies (for Join Any Eligible browser)
// ---------------------------------------------------------------------------
router.get('/online/lobbies', async (req, res) => {
  try {
    const getter = req.app && req.app.locals && req.app.locals.getOpenTournamentLobbies;
    const requestedScope = req.query.scope === 'local' ? 'local' : 'global';
    const anyClassOnly = await hasAnyOnlineClassOnlyEnabled();
    const activeClass = (requestedScope === 'local' || anyClassOnly)
      ? await resolveSessionActiveClass(req)
      : (req.session ? req.session.activeClass ?? null : null);
    const classSettings = await getEffectiveClassSettings(activeClass);
    const onlineClassOnly = Boolean(classSettings && classSettings.onlineClassOnly);
    const effectiveScope = (onlineClassOnly || requestedScope === 'local') ? 'local' : 'global';
    const formbarClassId = effectiveScope === 'local' ? activeClass : null;
    const lobbies = typeof getter === 'function'
      ? getter({ scope: effectiveScope, formbarClassId })
      : [];
    return res.json({
      scope: effectiveScope,
      onlineClassOnly,
      lobbies,
    });
  } catch (err) {
    console.error('[API] GET /api/online/lobbies error:', err);
    return res.status(500).json({ error: 'Failed to load open lobbies' });
  }
});

// ---------------------------------------------------------------------------
// Teacher Panel Settings & QuizBank Override Verification
// ---------------------------------------------------------------------------
function requireTeacher(req, res, next) {
  if (!res.locals.isTeacher) {
    return res.status(403).json({ error: 'Teacher permissions required' });
  }
  return next();
}

async function resolveTeacherClassEditPermission(req, activeClass) {
  const teacherFormbarId = await ensureSessionFormbarId(req);
  const apiKeyOwner = await isApiKeyOwner(teacherFormbarId);

  if (!activeClass) {
    if (apiKeyOwner) {
      return {
        canEditClassSettings: true,
        isApiKeyOwner: true,
        isClassOwner: false,
        isTeacherInClass: false,
        classEditBlockedReason: null,
      };
    }
    return {
      canEditClassSettings: false,
      isApiKeyOwner: false,
      isClassOwner: false,
      isTeacherInClass: false,
      classEditBlockedReason:
        'Join a Formbar class you own or teach to edit class settings. Only the server API key owner can edit Server Default.',
    };
  }

  const access = await verifyTeacherInClass(teacherFormbarId, activeClass);
  if (!access.ok) {
    return {
      canEditClassSettings: false,
      isApiKeyOwner: apiKeyOwner,
      isClassOwner: false,
      isTeacherInClass: false,
      classEditBlockedReason: access.error || 'Could not verify your teacher permissions for this Formbar class.',
    };
  }
  if (access.isOwner || access.isTeacherInClass) {
    return {
      canEditClassSettings: true,
      isApiKeyOwner: apiKeyOwner,
      isClassOwner: Boolean(access.isOwner),
      isTeacherInClass: Boolean(access.isTeacherInClass),
      classEditBlockedReason: null,
    };
  }
  return {
    canEditClassSettings: false,
    isApiKeyOwner: apiKeyOwner,
    isClassOwner: false,
    isTeacherInClass: false,
    classEditBlockedReason: `You are not the owner or a teacher of Formbar Class #${activeClass}. Class settings are read-only.`,
  };
}

router.get('/teacher/settings', requireTeacher, async (req, res) => {
  try {
    const userId = req.session.userId;
    const activeClass = await resolveSessionActiveClass(req);
    const scopeKey = scopeKeyForClass(activeClass);
    const perm = await resolveTeacherClassEditPermission(req, activeClass);
    const classSettings = await getEffectiveClassSettings(activeClass);
    const quizBypassEnabled = await getTeacherQuizBypass(userId);
    const { playerService } = await loadEsmModules();
    const playerState = await playerService.loadPlayerSave(db, userId);

    return res.json({
      user: req.session.user,
      activeClass,
      scopeKey,
      canEditClassSettings: perm.canEditClassSettings,
      isApiKeyOwner: perm.isApiKeyOwner,
      isClassOwner: perm.isClassOwner,
      isTeacherInClass: perm.isTeacherInClass,
      classEditBlockedReason: perm.classEditBlockedReason,
      onlineClassOnly: Boolean(classSettings.onlineClassOnly),
      quizOverrideEnabled: Boolean(classSettings.quizOverrideEnabled),
      quizOverrideUrl: classSettings.quizOverrideUrl || '',
      complexityMultiplier: classSettings.complexityMultiplier,
      complexitySteps: COMPLEXITY_MULTIPLIER_STEPS,
      jobReward: classSettings.jobReward,
      jobRaiseBonus: classSettings.jobRaiseBonus,
      jobRaiseStreak: classSettings.jobRaiseStreak,
      allPlayersQuizBypass: Boolean(classSettings.allPlayersQuizBypass),
      quizBypassEnabled: Boolean(quizBypassEnabled),
      money: playerState ? Number(playerState.money) || 0 : 0,
    });
  } catch (err) {
    console.error('[API] GET /api/teacher/settings error:', err);
    return res.status(500).json({ error: 'Failed to load teacher settings' });
  }
});

router.post('/teacher/test-quiz-url', requireTeacher, async (req, res) => {
  try {
    const url = String(req.body?.url || '').trim();
    const result = await fetchQuestionsFromOverrideUrl({ url, count: 1, testOnly: true });
    const sample = result.questions[0];
    return res.json({
      ok: true,
      count: result.questions.length,
      scope: result.scope || null,
      sampleQuestion: {
        prompt: sample.prompt,
        answers: sample.answers,
        correctIndex: sample.correctIndex,
        correctAnswer: sample.correctAnswer,
      },
    });
  } catch (err) {
    const status = err.status || 400;
    return res.status(status).json({
      ok: false,
      error: err.message || 'Failed to verify QuizBank URL',
      code: err.code || 'QUIZ_URL_TEST_FAILED',
    });
  }
});

async function resolveTeacherTargetUser(rawFormbarId, req) {
  const teacherUserId = req.session.userId;
  const teacherUsername = req.session.user || 'Teacher';
  const teacherFormbarId = await ensureSessionFormbarId(req);

  const trimmed = rawFormbarId === undefined || rawFormbarId === null ? '' : String(rawFormbarId).trim();
  if (!trimmed) {
    return {
      ok: true,
      userId: teacherUserId,
      username: teacherUsername,
      formbarId: teacherFormbarId,
      isSelf: true,
    };
  }
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    return { ok: false, status: 400, error: 'Formbar ID must be a positive whole number.' };
  }
  const row = await get(
    'SELECT id, username, formbar_id FROM users WHERE formbar_id = ?',
    [parsed]
  );
  if (!row) {
    return {
      ok: false,
      status: 404,
      error: `No player found with Formbar ID ${parsed}. They must log in at least once first.`,
    };
  }
  const isSelf = row.id === teacherUserId || (teacherFormbarId != null && Number(row.formbar_id) === Number(teacherFormbarId));
  if (isSelf) {
    return {
      ok: true,
      userId: row.id,
      username: row.username,
      formbarId: row.formbar_id,
      isSelf: true,
    };
  }

  // Non-self give commands require the target user to be currently in a class where this teacher is a teacher/owner
  if (teacherFormbarId == null) {
    return {
      ok: false,
      status: 403,
      error: 'Your Formbar ID is missing from your session. Log out and sign back in to give items to students.',
    };
  }

  const targetClassRes = await fetchUserActiveClass(parsed);
  if (!targetClassRes.ok) {
    return {
      ok: false,
      status: 502,
      error: targetClassRes.error || `Could not verify Formbar class for user #${parsed}.`,
    };
  }
  if (!targetClassRes.activeClass) {
    return {
      ok: false,
      status: 403,
      error: `${row.username} (Formbar ID #${parsed}) is not currently in an active Formbar class. You can only give cash or garage unlocks to users in a class where you are a teacher.`,
    };
  }

  const accessRes = await verifyTeacherInClass(teacherFormbarId, targetClassRes.activeClass);
  if (!accessRes.ok) {
    return {
      ok: false,
      status: 502,
      error: accessRes.error || 'Could not verify your teacher permissions for that user\'s Formbar class.',
    };
  }
  if (!accessRes.isOwner && !accessRes.isTeacherInClass) {
    return {
      ok: false,
      status: 403,
      error: `${row.username} (Formbar ID #${parsed}) is in Formbar Class #${targetClassRes.activeClass}, where you are not a teacher.`,
    };
  }

  return {
    ok: true,
    userId: row.id,
    username: row.username,
    formbarId: row.formbar_id,
    isSelf: false,
    targetActiveClass: targetClassRes.activeClass,
  };
}

router.post('/teacher/settings', requireTeacher, async (req, res) => {
  try {
    const userId = req.session.userId;
    const body = req.body || {};

    const activeClass = await resolveSessionActiveClass(req);
    const perm = await resolveTeacherClassEditPermission(req, activeClass);

    const quizBypassEnabled = body.quizBypassEnabled !== undefined ? Boolean(body.quizBypassEnabled) : true;

    let onlineClassOnly = false;
    let quizOverrideEnabled = false;
    let quizOverrideUrl = '';
    let complexityMultiplier = 1;
    let allPlayersQuizBypass = false;
    let jobReward = JOB_REWARD_PER_CORRECT;
    let jobRaiseBonus = JOB_RAISE_BONUS_DEFAULT;
    let jobRaiseStreak = JOB_RAISE_STREAK_DEFAULT;

    if (perm.canEditClassSettings) {
      onlineClassOnly = Boolean(body.onlineClassOnly);
      quizOverrideEnabled = Boolean(body.quizOverrideEnabled);
      quizOverrideUrl = String(body.quizOverrideUrl || '').trim();
      complexityMultiplier = normalizeComplexityMultiplier(body.complexityMultiplier);
      allPlayersQuizBypass = Boolean(body.allPlayersQuizBypass);

      if (body.jobReward !== undefined && body.jobReward !== null && body.jobReward !== '') {
        const parsedJobReward = Math.floor(Number(body.jobReward));
        if (!Number.isFinite(parsedJobReward) || parsedJobReward < 0 || parsedJobReward > 1000000) {
          return res.status(400).json({ error: 'Job reward per question must be a whole number between 0 and 1,000,000.' });
        }
        jobReward = normalizeJobReward(parsedJobReward);
      }

      if (body.jobRaiseBonus !== undefined && body.jobRaiseBonus !== null && body.jobRaiseBonus !== '') {
        const parsedRaiseBonus = Math.floor(Number(body.jobRaiseBonus));
        if (!Number.isFinite(parsedRaiseBonus) || parsedRaiseBonus < 0 || parsedRaiseBonus > 1000000) {
          return res.status(400).json({ error: 'Job raise bonus must be a whole number between 0 and 1,000,000.' });
        }
        jobRaiseBonus = normalizeJobRaiseBonus(parsedRaiseBonus);
      }

      if (body.jobRaiseStreak !== undefined && body.jobRaiseStreak !== null && body.jobRaiseStreak !== '') {
        const parsedRaiseStreak = Math.floor(Number(body.jobRaiseStreak));
        if (!Number.isFinite(parsedRaiseStreak) || parsedRaiseStreak < 1 || parsedRaiseStreak > 10000) {
          return res.status(400).json({ error: 'Questions needed for a raise must be a whole number between 1 and 10,000.' });
        }
        jobRaiseStreak = normalizeJobRaiseStreak(parsedRaiseStreak);
      }

      if (quizOverrideUrl) {
        try {
          validateQuizOverrideUrl(quizOverrideUrl);
        } catch (err) {
          return res.status(400).json({ error: err.message });
        }
      }
      if (quizOverrideEnabled && !quizOverrideUrl) {
        return res.status(400).json({ error: 'Please paste a QuizBank question pick API URL before enabling override.' });
      }
    }

    const hasMoneyUpdate = body.money !== undefined && body.money !== null && body.money !== '';
    let parsedMoney = null;
    let moneyTarget = null;
    if (hasMoneyUpdate) {
      parsedMoney = Math.floor(Number(body.money));
      if (!Number.isFinite(parsedMoney) || parsedMoney < 0 || parsedMoney > 999999999) {
        return res.status(400).json({ error: 'Money must be a whole number between 0 and 999,999,999.' });
      }
      moneyTarget = await resolveTeacherTargetUser(body.moneyTargetFormbarId, req);
      if (!moneyTarget.ok) {
        return res.status(moneyTarget.status).json({ error: moneyTarget.error });
      }
    }

    let effectiveClassSettings;
    let classSettingsSaved = false;
    if (perm.canEditClassSettings) {
      effectiveClassSettings = await saveClassSettings({
        activeClass,
        onlineClassOnly,
        quizOverrideEnabled,
        quizOverrideUrl,
        complexityMultiplier,
        jobReward,
        jobRaiseBonus,
        jobRaiseStreak,
        allPlayersQuizBypass,
        updatedBy: userId,
      });
      classSettingsSaved = true;
    } else {
      effectiveClassSettings = await getEffectiveClassSettings(activeClass);
    }

    const savedBypass = await setTeacherQuizBypass(userId, quizBypassEnabled);

    const { playerService } = await loadEsmModules();
    const teacherState = await playerService.loadPlayerSave(db, userId);
    let teacherMoney = teacherState ? Number(teacherState.money) || 0 : 0;
    let moneyApplied = null;

    if (hasMoneyUpdate && moneyTarget) {
      const targetBefore = moneyTarget.isSelf
        ? teacherState
        : await playerService.loadPlayerSave(db, moneyTarget.userId);
      const moneyBefore = targetBefore ? Number(targetBefore.money) || 0 : 0;
      await run(
        'UPDATE player_saves SET money = ?, updated_at = CURRENT_TIMESTAMP WHERE user_id = ?',
        [parsedMoney, moneyTarget.userId]
      );
      try {
        await playerService.recordLedgerAdjustment(db, moneyTarget.userId, {
          amount: parsedMoney - moneyBefore,
          label: 'TEACHER ADJUST',
        });
      } catch (ledgerErr) {
        console.warn('[API] teacher money ledger entry failed:', ledgerErr);
      }
      if (moneyTarget.isSelf) {
        teacherMoney = parsedMoney;
      }
      moneyApplied = {
        username: moneyTarget.username,
        formbarId: moneyTarget.formbarId,
        isSelf: moneyTarget.isSelf,
        money: parsedMoney,
      };
    }

    return res.json({
      ok: true,
      activeClass,
      scopeKey: effectiveClassSettings.scopeKey,
      canEditClassSettings: perm.canEditClassSettings,
      classSettingsSaved,
      isApiKeyOwner: perm.isApiKeyOwner,
      classEditBlockedReason: perm.classEditBlockedReason,
      onlineClassOnly: Boolean(effectiveClassSettings.onlineClassOnly),
      quizOverrideEnabled: Boolean(effectiveClassSettings.quizOverrideEnabled),
      quizOverrideUrl: effectiveClassSettings.quizOverrideUrl || '',
      complexityMultiplier: effectiveClassSettings.complexityMultiplier,
      jobReward: effectiveClassSettings.jobReward,
      jobRaiseBonus: effectiveClassSettings.jobRaiseBonus,
      jobRaiseStreak: effectiveClassSettings.jobRaiseStreak,
      allPlayersQuizBypass: Boolean(effectiveClassSettings.allPlayersQuizBypass),
      quizBypassEnabled: Boolean(savedBypass),
      money: teacherMoney,
      moneyTarget: moneyApplied,
    });
  } catch (err) {
    console.error('[API] POST /api/teacher/settings error:', err);
    return res.status(500).json({ error: 'Failed to save teacher settings' });
  }
});

// Teacher developer console (` key in-game): edits the teacher's own save only.
router.post('/teacher/dev', requireTeacher, async (req, res) => {
  try {
    const userId = req.session.userId;
    if (!userId) return res.status(401).json({ error: 'Authentication required' });
    const command = String(req.body?.command || '').slice(0, 32);
    const args = Array.isArray(req.body?.args) ? req.body.args.slice(0, 8).map((a) => String(a).slice(0, 32)) : [];
    const { playerService } = await loadEsmModules();
    const result = await playerService.applyTeacherDevCommand(db, userId, command, args);
    if (!result.ok) return res.status(result.status || 400).json({ error: result.error });
    return res.json(result);
  } catch (err) {
    console.error('[API] POST /api/teacher/dev error:', err);
    return res.status(500).json({ error: 'Dev command failed' });
  }
});

router.post('/teacher/unlock-test-garage', requireTeacher, async (req, res) => {
  try {
    const { playerService } = await loadEsmModules();
    const role = req.body?.role;
    if (!playerService.isTeacherGarageRole(role)) {
      return res.status(400).json({ error: "Choose which builds to load: 'stock', 'max' or 'min'." });
    }
    const quality = playerService.parseTeacherGarageQuality(req.body?.quality);
    if (!quality) {
      return res.status(400).json({ error: "Choose part quality: 'LOW', 'STANDARD' or 'HIGH'." });
    }
    const target = await resolveTeacherTargetUser(req.body?.targetFormbarId, req);
    if (!target.ok) {
      return res.status(target.status).json({ error: target.error });
    }
    const result = await playerService.unlockTeacherTestGarage(db, target.userId, role, quality);
    const player = result.player;
    return res.json({
      ok: true,
      role,
      quality,
      garageBays: player.garageBays,
      target: {
        username: target.username,
        formbarId: target.formbarId,
        isSelf: target.isSelf,
      },
      builds: player.builds.map((b) => ({
        name: b.name,
        chassisId: b.chassisId,
        chassisQuality: b.chassisQuality,
      })),
    });
  } catch (err) {
    console.error('[API] POST /api/teacher/unlock-test-garage error:', err);
    return res.status(500).json({ error: 'Failed to unlock test garage' });
  }
});

// ---------------------------------------------------------------------------
// Custom Practice Maps (scanned from custom-maps/<id>/)
// ---------------------------------------------------------------------------
const CUSTOM_MAPS_DIR = path.join(__dirname, '..', 'custom-maps');
const CUSTOM_MAP_ID_RE = /^[a-z0-9][a-z0-9-_]{0,63}$/;

function resolveCustomMapAssets(id, dir, rawAssets) {
  const src = rawAssets && typeof rawAssets === 'object' ? rawAssets : {};
  const resolved = {};
  for (const key of ['map', 'surface', 'height', 'mud', 'scenery']) {
    const fileName = path.basename(String(src[key] || `${id}-${key}.png`));
    const fullPath = path.join(dir, fileName);
    if (fs.existsSync(fullPath)) {
      resolved[key] = `/custom-maps/${encodeURIComponent(id)}/${encodeURIComponent(fileName)}`;
    } else if (key === 'map' || key === 'surface' || key === 'height') {
      return null;
    }
  }
  return resolved;
}

router.get('/custom-maps', (req, res) => {
  try {
    if (!fs.existsSync(CUSTOM_MAPS_DIR)) {
      return res.json({ maps: [] });
    }
    const entries = fs.readdirSync(CUSTOM_MAPS_DIR, { withFileTypes: true });
    const maps = [];
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      const id = ent.name;
      if (!CUSTOM_MAP_ID_RE.test(id)) continue;
      const dir = path.join(CUSTOM_MAPS_DIR, id);
      const jsonPath = path.join(dir, 'track-data.json');
      if (!fs.existsSync(jsonPath)) continue;
      try {
        const data = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
        const assets = resolveCustomMapAssets(id, dir, data.assets);
        if (!assets) continue;
        maps.push({
          id,
          name: String(data.name || id.toUpperCase()),
          badge: String(data.badge || 'CUSTOM TRACK'),
          subtitle: String(data.subtitle || ''),
          cup: String(data.cup || 'custom'),
          size: Number(data.size) || 1024,
          laps: Number(data.laps) || 3,
          parTime: Number(data.parTime) || 68,
        });
      } catch {
        // Skip malformed custom map folders
      }
    }
    maps.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    return res.json({ maps });
  } catch (err) {
    console.error('[API] GET /api/custom-maps error:', err);
    return res.status(500).json({ error: 'Failed to list custom maps' });
  }
});

router.get('/custom-maps/:id', (req, res) => {
  try {
    const id = String(req.params.id || '').trim();
    if (!CUSTOM_MAP_ID_RE.test(id)) {
      return res.status(400).json({ error: 'Invalid custom map ID' });
    }
    const dir = path.join(CUSTOM_MAPS_DIR, id);
    const jsonPath = path.join(dir, 'track-data.json');
    if (!fs.existsSync(jsonPath)) {
      return res.status(404).json({ error: `Custom map '${id}' not found` });
    }
    const data = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
    const assets = resolveCustomMapAssets(id, dir, data.assets);
    if (!assets) {
      return res.status(404).json({ error: `Custom map '${id}' is missing required PNG layers` });
    }
    const mapDef = {
      ...data,
      id,
      name: String(data.name || id.toUpperCase()),
      isCustom: true,
      assets,
    };
    return res.json({ mapDef });
  } catch (err) {
    console.error('[API] GET /api/custom-maps/:id error:', err);
    return res.status(500).json({ error: 'Failed to load custom map' });
  }
});

module.exports = router;
