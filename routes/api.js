const crypto = require('crypto');
const express = require('express');
const config = require('../lib/config');
const db = require('../lib/db');
const { get, all, run } = db;
const {
  fetchStudentMasteryQuestions,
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
  normalizeComplexityMultiplier,
  normalizeJobReward,
  getEffectiveClassSettings,
  saveClassSettings,
  hasAnyOnlineClassOnlyEnabled,
  getTeacherQuizBypass,
  setTeacherQuizBypass,
  scopeKeyForClass,
} = require('../lib/teacher-settings');

const router = express.Router();

const LEADERBOARD_LIMIT = 6;
const LEADERBOARD_WEATHERS = ['clear', 'rain', 'night', 'hell'];
const WEATHER_PAR_MULT = {
  clear: 1.0,
  rain: 1.08,
  night: 1.04,
  hell: 1.14,
};

function normalizeLeaderboardWeather(weather, isWet = false) {
  if (typeof weather === 'boolean') {
    return weather ? 'rain' : 'clear';
  }
  if (typeof weather === 'string') {
    const key = weather.trim().toLowerCase();
    if (key === 'wet' || key === 'rain') return 'rain';
    if (key === 'night') return 'night';
    if (key === 'hell') return 'hell';
    if (key === 'clear' || key === 'dry') return 'clear';
  }
  return isWet ? 'rain' : 'clear';
}

const JOB_REWARD_PER_CORRECT = DEFAULT_JOB_REWARD;
const JOB_ANSWER_MIN_INTERVAL_MS = 350;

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

// Cached ESM module imports (shared isomorphic simulation + server services)
let _esmPromise = null;
function loadEsmModules() {
  if (!_esmPromise) {
    _esmPromise = Promise.all([
      import('../server/player-service.mjs'),
      import('../server/replay-verifier.mjs'),
      import('../public/src/parts-data.js'),
      import('../public/src/track-data.js'),
      import('../public/src/config.js'),
    ]).then(([playerService, replayVerifier, partsData, trackData, gameConfig]) => ({
      playerService,
      replayVerifier,
      partsData,
      trackData,
      gameConfig,
    }));
  }
  return _esmPromise;
}

// Server-side in-memory active race sessions (keyed by userId)
const activeTimeTrials = new Map();
const activeTournaments = new Map();
const activeContests = new Map();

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

function sanitizeQuestionForClient(q) {
  return {
    id: q.id,
    prompt: q.prompt,
    choices: q.choices,
    hierarchy: q.hierarchy,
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

  if (req.session.formbarRefreshToken) {
    try {
      const live = await fetchLiveFormbarActiveClass(req.session.formbarRefreshToken);
      if (live.ok) {
        req.session.activeClass = live.activeClass;
        if (live.refreshToken) {
          req.session.formbarRefreshToken = live.refreshToken;
        }
        const normLive = normalizeActiveClass(live.activeClass);
        if (normLive) return normLive;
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
 * 1. If in a class and teacher has set a valid override, use that override.
 * 2. If in a class, use the QuizBank mastery API as normal; if unavailable for
 *    that class/user and DEFAULT_URL_PICK is set, fall back to DEFAULT_URL_PICK.
 * 3. If not currently in a class, draw from DEFAULT_URL_PICK in .env.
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
        return await fetchQuestionsFromOverrideUrl({
          url: settings.quizOverrideUrl,
          count,
        });
      } catch (err) {
        console.warn(
          `[API] Quiz override URL invalid or unreachable for class ${activeClass}; falling back to mastery API:`,
          err.message || err
        );
      }
    }
    try {
      return await fetchStudentMasteryQuestions({
        formbarId: req.session.formbarId,
        classId: activeClass,
        count,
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
      await run(
        'CREATE INDEX IF NOT EXISTS idx_leaderboard_map_weather_time ON leaderboard_entries(map_id, weather, total_time ASC)'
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
    'SELECT id FROM leaderboard_entries WHERE map_id = ? AND weather = ? AND is_rival = 1 LIMIT 1',
    [mapId, w]
  );
  if (existing) {
    _seededBoards.add(cacheKey);
    return;
  }

  const basePar = MAP_PAR_TIMES[mapId] || 68;
  const par = basePar * (WEATHER_PAR_MULT[w] || 1.0);
  const wetFlag = w === 'rain' || w === 'hell' ? 1 : 0;
  const rivals = [
    { name: 'APEX GHOST', build: 'PRO SPEC', time: par * 0.94 },
    { name: 'RALLY ACE', build: 'BAJA PRO', time: par * 1.00 },
    { name: 'CANYON KING', build: 'TRAIL RIG', time: par * 1.07 },
    { name: 'DRIFT WOLF', build: 'STREET 4X4', time: par * 1.15 },
    { name: 'ROOKIE SUV', build: 'STOCK 4X4', time: par * 1.24 },
  ];

  for (const r of rivals) {
    await run(
      `INSERT INTO leaderboard_entries (map_id, user_id, player_name, build_name, total_time, best_lap, is_rival, is_wet, weather)
       VALUES (?, NULL, ?, ?, ?, ?, 1, ?, ?)`,
      [mapId, r.name, r.build, r.time, r.time / 3, wetFlag, w]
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
  const weather = normalizeLeaderboardWeather(row.weather, Boolean(row.is_wet));
  return {
    id: row.id,
    name: row.player_name,
    build: row.build_name,
    time: Number(row.total_time),
    bestLap: Number(row.best_lap),
    isRival: Boolean(row.is_rival),
    isWet: Boolean(row.is_wet) || weather === 'rain' || weather === 'hell',
    weather,
    isPlayer: currentUserId != null && Number(row.user_id) === Number(currentUserId),
  };
}

async function getBoardForMap(mapId, currentUserId, weather = 'clear') {
  const w = normalizeLeaderboardWeather(weather);
  await ensureMapRivalsSeeded(mapId, w);
  const rows = await all(
    `SELECT id, user_id, player_name, build_name, total_time, best_lap, is_rival, is_wet, weather
     FROM leaderboard_entries
     WHERE map_id = ? AND weather = ?
     ORDER BY total_time ASC, id ASC
     LIMIT ?`,
    [mapId, w, LEADERBOARD_LIMIT]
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
    let allPlayersQuizBypass = false;
    try {
      const activeClass = await resolveSessionActiveClass(req);
      const classSettings = await getEffectiveClassSettings(activeClass);
      onlineClassOnly = Boolean(classSettings && classSettings.onlineClassOnly);
      complexityMultiplier = (classSettings && classSettings.complexityMultiplier) || 1;
      jobReward = classSettings && Number.isFinite(Number(classSettings.jobReward))
        ? Number(classSettings.jobReward)
        : JOB_REWARD_PER_CORRECT;
      allPlayersQuizBypass = Boolean(classSettings && classSettings.allPlayersQuizBypass);
    } catch {
      onlineClassOnly = false;
      complexityMultiplier = 1;
      jobReward = JOB_REWARD_PER_CORRECT;
      allPlayersQuizBypass = false;
    }
    const quizBypassEnabled = res.locals.isTeacher
      ? await getTeacherQuizBypass(userId)
      : false;
    return res.json({
      ...state,
      onlineClassOnly,
      complexityMultiplier,
      jobReward,
      allPlayersQuizBypass,
      quizBypassEnabled,
    });
  } catch (err) {
    console.error('[API] GET /api/player error:', err);
    return res.status(500).json({ error: 'Failed to load player save' });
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
      colorIdx: req.body?.colorIdx,
    });
    if (!result.ok) return res.status(400).json({ error: result.error });
    return res.json({ ok: true, player: result.player });
  } catch (err) {
    console.error('[API] PATCH /api/player/builds/:buildId error:', err);
    return res.status(500).json({ error: 'Failed to update build cosmetics' });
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
    });
    if (!result.ok) return res.status(result.status || 400).json({ error: result.error });
    return res.json(result);
  } catch (err) {
    console.error('[API] POST /api/shop/rainforest/part error:', err);
    return res.status(500).json({ error: 'Failed to purchase part' });
  }
});

router.post('/shop/rainforest/chassis', async (req, res) => {
  try {
    const userId = req.session.userId;
    if (!userId) return res.status(401).json({ error: 'Authentication required' });

    const { playerService } = await loadEsmModules();
    const result = await playerService.buyRainforestChassis(db, userId, {
      chassisId: req.body?.chassisId,
      qualityId: req.body?.qualityId,
      colorIdx: req.body?.colorIdx,
    });
    if (!result.ok) return res.status(result.status || 400).json({ error: result.error });
    return res.json(result);
  } catch (err) {
    console.error('[API] POST /api/shop/rainforest/chassis error:', err);
    return res.status(500).json({ error: 'Failed to purchase chassis' });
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
    const check = await playerService.validateGarageAction(db, userId, {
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
    };

    const activeClass = await resolveSessionActiveClass(req);
    const classSettings = await getEffectiveClassSettings(activeClass);

    // Skip quizzes if All Players Question Bypass is enabled for this class,
    // or if server-verified teacher has Teacher Question Bypass enabled.
    const shouldBypassQuiz =
      Boolean(classSettings && classSettings.allPlayersQuizBypass) ||
      (res.locals.isTeacher && (await getTeacherQuizBypass(userId)));
    if (shouldBypassQuiz) {
      req.session.activeQuiz = null;
      const execRes = await playerService.executeGarageAction(db, userId, pendingAction);
      if (!execRes.ok) {
        return res.status(execRes.status || 400).json({ error: execRes.error });
      }
      return req.session.save(() =>
        res.json({
          skipped: true,
          done: true,
          passed: true,
          brokeItem: Boolean(execRes.brokeItem),
          count: execRes.count ?? null,
          player: execRes.player,
        })
      );
    }

    const complexityMult = (classSettings && classSettings.complexityMultiplier) || 1;
    const requiredStreak = Math.max(1, Math.ceil(check.requiredStreak * complexityMult));
    const { scope, questions } = await fetchQuestionsForRequest(req, requiredStreak, {
      activeClass,
      classSettings,
    });

    const prepared = [];
    for (let i = 0; i < requiredStreak; i++) {
      const sourceQ = questions[i % questions.length];
      prepared.push(prepareServerQuestion(sourceQ));
    }

    const sessionId = crypto.randomBytes(12).toString('hex');
    req.session.activeQuiz = {
      sessionId,
      requiredStreak,
      correctStreak: 0,
      currentIndex: 0,
      scope,
      questions: prepared,
      pendingAction,
    };

    req.session.save((saveErr) => {
      if (saveErr) {
        console.error('[API] Quiz session save error:', saveErr);
        return res.status(500).json({ error: 'Failed to initialize quiz session' });
      }
      return res.json({
        skipped: false,
        sessionId,
        requiredStreak,
        correctStreak: 0,
        scope,
        question: sanitizeQuestionForClient(prepared[0]),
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

    const { playerService } = await loadEsmModules();
    const isCorrect = choiceIdx === currentQ.correctIndex;

    if (isCorrect) {
      active.correctStreak += 1;
      active.currentIndex += 1;

      if (active.correctStreak >= active.requiredStreak) {
        const pendingAction = active.pendingAction;
        req.session.activeQuiz = null;

        let player = null;
        let count = null;
        let brokeItem = false;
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
        }

        const result = {
          correct: true,
          done: true,
          passed: true,
          brokeItem,
          correctStreak: active.correctStreak,
          requiredStreak: active.requiredStreak,
          count,
          player,
        };
        return req.session.save(() => res.json(result));
      }

      const nextQ = active.questions[active.currentIndex];
      const result = {
        correct: true,
        done: false,
        passed: false,
        brokeItem: false,
        correctStreak: active.correctStreak,
        requiredStreak: active.requiredStreak,
        nextQuestion: sanitizeQuestionForClient(nextQ),
      };
      return req.session.save(() => res.json(result));
    }

    // Wrong answer -> server rolls part breakage and updates SQLite if broken
    const pendingAction = active.pendingAction;
    req.session.activeQuiz = null;
    const failRes = await playerService.applyFailedGarageAction(db, userId, pendingAction);

    const result = {
      correct: false,
      done: true,
      passed: false,
      brokeItem: Boolean(failRes.brokeItem),
      brokenPartName: failRes.brokenPartName || null,
      correctStreak: active.correctStreak,
      requiredStreak: active.requiredStreak,
      player: failRes.player || null,
    };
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

router.post('/quiz/job/start', async (req, res) => {
  try {
    const userId = req.session.userId;
    if (!userId) return res.status(401).json({ error: 'Authentication required' });

    const { playerService } = await loadEsmModules();
    const playerState = await playerService.loadPlayerSave(db, userId);
    const hasJob = playerState.hasJob !== false;
    const mode = hasJob ? 'WORK' : 'JOB_HUNT';

    const activeClass = await resolveSessionActiveClass(req);
    const classSettings = await getEffectiveClassSettings(activeClass);
    const rewardPerCorrect = classSettings && Number.isFinite(Number(classSettings.jobReward))
      ? Number(classSettings.jobReward)
      : JOB_REWARD_PER_CORRECT;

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
        missStreak: 0,
        maxMisses: JOB_MAX_MISS_STREAK,
        hireStreak: 0,
        requiredHireStreak: JOB_HIRE_STREAK,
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
        return res.json({
          sessionId,
          hasJob,
          mode,
          missStreak: 0,
          maxMisses: JOB_MAX_MISS_STREAK,
          hireStreak: 0,
          requiredHireStreak: JOB_HIRE_STREAK,
          rewardPerCorrect,
          correctCount: 0,
          earnedCash: 0,
          scope: null,
          question: sanitizeQuestionForClient(teacherQ),
        });
      });
    }

    const { scope, questions } = await fetchQuestionsForRequest(req, 10, {
      activeClass,
      classSettings,
    });

    const prepared = questions.map(prepareServerQuestion);
    const sessionId = crypto.randomBytes(12).toString('hex');
    req.session.activeJobQuiz = {
      sessionId,
      teacherMode: false,
      hasJob,
      mode,
      missStreak: 0,
      maxMisses: JOB_MAX_MISS_STREAK,
      hireStreak: 0,
      requiredHireStreak: JOB_HIRE_STREAK,
      rewardPerCorrect,
      scope,
      questions: prepared,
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
      return res.json({
        sessionId,
        hasJob,
        mode,
        missStreak: 0,
        maxMisses: JOB_MAX_MISS_STREAK,
        hireStreak: 0,
        requiredHireStreak: JOB_HIRE_STREAK,
        rewardPerCorrect,
        correctCount: 0,
        earnedCash: 0,
        scope,
        question: sanitizeQuestionForClient(prepared[0]),
      });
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
    active.lastAnswerAt = now;

    const choiceIdx = parseInt(body.choiceIdx, 10);
    if (!Number.isFinite(choiceIdx) || choiceIdx < 0) {
      return res.status(400).json({ error: 'Valid choiceIdx required' });
    }

    const currentQ = active.questions[active.currentIndex];
    if (!currentQ) {
      return res.status(400).json({ error: 'Job quiz question unavailable' });
    }

    const isCorrect = choiceIdx === currentQ.correctIndex;
    const correctAnswerText = currentQ.choices[currentQ.correctIndex] || '';
    const rewardPerCorrect = Number.isFinite(Number(active.rewardPerCorrect))
      ? Number(active.rewardPerCorrect)
      : JOB_REWARD_PER_CORRECT;
    const isJobHunt = active.mode === 'JOB_HUNT';
    const maxMisses = Number(active.maxMisses) || JOB_MAX_MISS_STREAK;
    const requiredHireStreak = Number(active.requiredHireStreak) || JOB_HIRE_STREAK;
    const { playerService } = await loadEsmModules();

    let reward = 0;
    let playerMoney = null;

    if (isJobHunt) {
      if (isCorrect) {
        active.hireStreak = active.teacherMode
          ? requiredHireStreak
          : ((active.hireStreak || 0) + 1);
        if (active.hireStreak >= requiredHireStreak) {
          await playerService.setJobStatus(db, userId, true);
          req.session.activeJobQuiz = null;
          return req.session.save(() =>
            res.json({
              correct: true,
              reward: 0,
              correctAnswerText: null,
              hasJob: true,
              mode: 'JOB_HUNT',
              fired: false,
              hired: true,
              done: true,
              missStreak: 0,
              maxMisses,
              hireStreak: active.hireStreak,
              requiredHireStreak,
              correctCount: active.correctCount,
              earnedCash: active.earnedCash,
              playerMoney: null,
              nextQuestion: null,
            })
          );
        }
      } else {
        active.hireStreak = 0;
      }
    } else {
      if (isCorrect) {
        active.missStreak = 0;
        reward = rewardPerCorrect;
        active.correctCount += 1;
        active.earnedCash += reward;
        const creditRes = await playerService.creditMoney(db, userId, reward);
        playerMoney = creditRes.money;
      } else {
        active.missStreak = (active.missStreak || 0) + 1;
        if (active.missStreak >= maxMisses) {
          await playerService.setJobStatus(db, userId, false);
          req.session.activeJobQuiz = null;
          return req.session.save(() =>
            res.json({
              correct: false,
              reward: 0,
              correctAnswerText,
              hasJob: false,
              mode: 'WORK',
              fired: true,
              hired: false,
              done: true,
              missStreak: active.missStreak,
              maxMisses,
              hireStreak: 0,
              requiredHireStreak,
              correctCount: active.correctCount,
              earnedCash: active.earnedCash,
              playerMoney: null,
              nextQuestion: null,
            })
          );
        }
      }
    }

    active.currentIndex += 1;

    if (active.currentIndex >= active.questions.length) {
      if (active.teacherMode) {
        active.questions = [makeTeacherJobQuestion(rewardPerCorrect, active.isTeacherPrompt !== false, isJobHunt)];
        active.currentIndex = 0;
      } else {
        try {
          const fresh = await fetchQuestionsForRequest(req, 10);
          active.scope = fresh.scope || active.scope;
          active.questions = fresh.questions.map(prepareServerQuestion);
          active.currentIndex = 0;
        } catch {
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
    const result = {
      correct: isCorrect,
      reward,
      correctAnswerText: isCorrect ? null : correctAnswerText,
      hasJob: !isJobHunt,
      mode: active.mode,
      fired: false,
      hired: false,
      done: false,
      missStreak: active.missStreak || 0,
      maxMisses,
      hireStreak: active.hireStreak || 0,
      requiredHireStreak,
      correctCount: active.correctCount,
      earnedCash: active.earnedCash,
      playerMoney,
      nextQuestion: sanitizeQuestionForClient(nextQ),
    };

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
      `SELECT id, map_id, user_id, player_name, build_name, total_time, best_lap, is_rival, is_wet, weather
       FROM leaderboard_entries
       ORDER BY map_id ASC, weather ASC, total_time ASC, id ASC`
    );

    const weatherBoards = {
      clear: {},
      rain: {},
      night: {},
      hell: {},
    };
    for (const w of LEADERBOARD_WEATHERS) {
      for (const mapId of Object.keys(MAP_PAR_TIMES)) {
        weatherBoards[w][mapId] = [];
      }
    }

    for (const row of rows) {
      if (!Object.prototype.hasOwnProperty.call(MAP_PAR_TIMES, row.map_id)) continue;
      const w = normalizeLeaderboardWeather(row.weather, Boolean(row.is_wet));
      const list = weatherBoards[w][row.map_id];
      if (list && list.length < LEADERBOARD_LIMIT) {
        list.push(formatLeaderboardRow(row, req.session.userId));
      }
    }

    const requestedWeather = normalizeLeaderboardWeather(req.query?.weather, false);
    return res.json({
      weather: requestedWeather,
      boards: weatherBoards[requestedWeather],
      weatherBoards,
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
    if (!userId) return res.status(401).json({ error: 'Authentication required' });

    const mapId = String(req.body?.mapId || '').trim();
    if (!Object.prototype.hasOwnProperty.call(MAP_PAR_TIMES, mapId)) {
      return res.status(400).json({ error: 'Unknown mapId' });
    }

    const { playerService, partsData, gameConfig } = await loadEsmModules();
    const state = await playerService.loadPlayerSave(db, userId);
    const activeBuild = state.builds[state.activeBuildIdx] || state.builds[0];
    const stats = activeBuild ? partsData.computeBuildStats(activeBuild) : null;
    if (!activeBuild || !stats || !stats.isRaceReady) {
      return res.status(400).json({ error: 'Active build is not race-ready.' });
    }

    const raceId = crypto.randomBytes(12).toString('hex');
    const seed = randomSeed32();
    const weather = normalizeLeaderboardWeather(req.body?.weather, false); // Defaults to 'clear'
    const isRain = Boolean(gameConfig.getWeatherMode(weather).isRain);
    const player2Active = Boolean(req.body?.player2Active);
    let p2BuildSnapshot = null;
    if (player2Active) {
      const reqP2Idx = Number.isInteger(req.body?.player2BuildIdx) ? req.body.player2BuildIdx : state.activeBuildIdx;
      const p2Build = state.builds[reqP2Idx] || activeBuild;
      const p2Stats = p2Build ? partsData.computeBuildStats(p2Build) : null;
      if (!p2Build || p2Build.listedForSale || !p2Stats || !p2Stats.isRaceReady) {
        return res.status(400).json({ error: 'Player 2 build is not race-ready.' });
      }
      p2BuildSnapshot = JSON.parse(JSON.stringify(p2Build));
    }

    activeTimeTrials.set(String(userId), {
      raceId,
      mapId,
      buildId: activeBuild.id,
      buildSnapshot: JSON.parse(JSON.stringify(activeBuild)),
      p2BuildSnapshot,
      player2Active,
      seed,
      weather,
      isRain,
      startedAt: Date.now(),
      wreckBreakPromise: null,
    });

    return res.json({ raceId, seed, mapId, weather, isRain });
  } catch (err) {
    console.error('[API] POST /api/races/time-trial/start error:', err);
    return res.status(500).json({ error: 'Failed to start Time Trial session' });
  }
});

router.post('/races/time-trial/wreck', async (req, res) => {
  try {
    const userId = req.session.userId;
    if (!userId) return res.status(401).json({ error: 'Authentication required' });

    const session = activeTimeTrials.get(String(userId));
    if (!session || !req.body?.raceId || req.body.raceId !== session.raceId) {
      return res.status(400).json({ error: 'Invalid or expired Time Trial session.' });
    }
    if (session.player2Active) {
      return res.json({ brokenParts: [], player: null });
    }

    const { playerService } = await loadEsmModules();
    const uids = Array.isArray(req.body?.brokenPartUids) ? req.body.brokenPartUids : [];
    if (uids.length === 0) {
      return res.json({ brokenParts: [], player: null });
    }
    if (!Array.isArray(session.committedBreakUids)) session.committedBreakUids = [];
    for (const u of uids) {
      if (typeof u === 'string' && !session.committedBreakUids.includes(u)) {
        session.committedBreakUids.push(u);
      }
    }
    const brk = await playerService.commitBrokenPartUids(db, userId, session.buildId, session.committedBreakUids);
    return res.json({
      brokenParts: brk.brokenParts || [],
      player: brk.player || null,
    });
  } catch (err) {
    console.error('[API] POST /api/races/time-trial/wreck error:', err);
    return res.status(500).json({ error: 'Failed to commit Time Trial wreck damage' });
  }
});

router.post('/races/time-trial/finish', async (req, res) => {
  try {
    const userId = req.session.userId;
    if (!userId) return res.status(401).json({ error: 'Authentication required' });

    const session = activeTimeTrials.get(String(userId));
    if (!session || !req.body?.raceId || req.body.raceId !== session.raceId) {
      return res.status(400).json({ error: 'Invalid or expired Time Trial session.' });
    }
    // Consume session immediately so it cannot be submitted twice
    activeTimeTrials.delete(String(userId));

    const { playerService, replayVerifier } = await loadEsmModules();
    const isForfeit = Boolean(req.body?.forfeit);
    const replay = replayVerifier.replaySinglePlayerRace({
      mapId: session.mapId,
      build: session.buildSnapshot,
      p2Build: session.p2BuildSnapshot || session.buildSnapshot,
      includeAI: false,
      player2Active: session.player2Active,
      seed: session.seed,
      isRain: Boolean(session.isRain),
      p1InputsRLE: req.body?.p1Inputs,
      p2InputsRLE: req.body?.p2Inputs,
      checkpoints: req.body?.checkpoints,
      forfeit: isForfeit,
    });

    if (!replay.ok) {
      return res.status(400).json({ error: replay.error || 'Time Trial replay verification failed.' });
    }

    let brokenParts = [];
    if (!session.player2Active) {
      const verifiedUids = Array.isArray(replay.p1?.brokenPartUids) ? replay.p1.brokenPartUids : [];
      const priorUids = Array.isArray(session.committedBreakUids) ? session.committedBreakUids : [];
      const allUids = Array.from(new Set([...priorUids, ...verifiedUids]));
      if (allUids.length > 0) {
        const brk = await playerService.commitBrokenPartUids(db, userId, session.buildId, allUids);
        brokenParts = brk.brokenParts || [];
      }
    }

    const weather = normalizeLeaderboardWeather(session.weather, Boolean(session.isRain));
    const isWetBool = weather === 'rain' || weather === 'hell';
    const isWet = isWetBool ? 1 : 0;
    await ensureMapRivalsSeeded(session.mapId, weather);
    const buildNameBase = String(session.buildSnapshot.name || 'CUSTOM 4X4').trim().slice(0, 26) || 'CUSTOM 4X4';
    const p2BuildNameBase = String((session.p2BuildSnapshot || session.buildSnapshot).name || 'CUSTOM 4X4').trim().slice(0, 26) || 'CUSTOM 4X4';
    const playerName = String(req.session.user || 'PLAYER').slice(0, 32);

    let rank = null;
    let bestRank = null;

    if (session.player2Active) {
      const insertedIds = [];
      if (replay.p1.finished && !replay.p1.exploded && replay.p1.finishTime > 0) {
        const bestLap = Number.isFinite(replay.p1.bestLapTime) ? replay.p1.bestLapTime : replay.p1.finishTime / 3;
        const ins = await run(
          `INSERT INTO leaderboard_entries (map_id, user_id, player_name, build_name, total_time, best_lap, is_rival, is_wet, weather)
           VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)`,
          [session.mapId, userId, playerName, `${buildNameBase} (P1)`.slice(0, 32), replay.p1.finishTime, bestLap, isWet, weather]
        );
        insertedIds.push(ins.lastID);
      }
      if (replay.p2 && replay.p2.finished && !replay.p2.exploded && replay.p2.finishTime > 0) {
        const bestLap = Number.isFinite(replay.p2.bestLapTime) ? replay.p2.bestLapTime : replay.p2.finishTime / 3;
        const ins = await run(
          `INSERT INTO leaderboard_entries (map_id, user_id, player_name, build_name, total_time, best_lap, is_rival, is_wet, weather)
           VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)`,
          [session.mapId, userId, playerName, `${p2BuildNameBase} (P2)`.slice(0, 32), replay.p2.finishTime, bestLap, isWet, weather]
        );
        insertedIds.push(ins.lastID);
      }
      const board = await getBoardForMap(session.mapId, userId, weather);
      for (const id of insertedIds) {
        const idx = board.findIndex((e) => e.id === id);
        if (idx >= 0 && (bestRank == null || idx + 1 < bestRank)) {
          bestRank = idx + 1;
        }
      }
      rank = bestRank;

      const saleRes = await playerService.resolveFaceSpaceSales(db, userId);
      const listings = playerService.refreshFaceSpaceListings(userId);
      return res.json({
        verified: true,
        p1: replay.p1,
        p2: replay.p2,
        rank,
        bestRank,
        weather,
        isWet: isWetBool,
        board,
        brokenParts,
        facePlaceSales: {
          sold: saleRes.sold,
          soldBuilds: saleRes.soldBuilds,
          totalEarned: saleRes.totalEarned,
          remainingListed: saleRes.remainingListed,
        },
        listings,
        player: saleRes.player,
      });
    }

    if (replay.p1.finished && !replay.p1.exploded && replay.p1.finishTime > 0) {
      const bestLap = Number.isFinite(replay.p1.bestLapTime) ? replay.p1.bestLapTime : replay.p1.finishTime / 3;
      const ins = await run(
        `INSERT INTO leaderboard_entries (map_id, user_id, player_name, build_name, total_time, best_lap, is_rival, is_wet, weather)
         VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)`,
        [session.mapId, userId, playerName, buildNameBase.slice(0, 32), replay.p1.finishTime, bestLap, isWet, weather]
      );
      const board = await getBoardForMap(session.mapId, userId, weather);
      const rankIdx = board.findIndex((e) => e.id === ins.lastID);
      rank = rankIdx >= 0 ? rankIdx + 1 : null;
      bestRank = rank;

      const saleRes = await playerService.resolveFaceSpaceSales(db, userId);
      const listings = playerService.refreshFaceSpaceListings(userId);
      return res.json({
        verified: true,
        p1: replay.p1,
        p2: null,
        rank,
        bestRank,
        weather,
        isWet: isWetBool,
        board,
        brokenParts,
        facePlaceSales: {
          sold: saleRes.sold,
          soldBuilds: saleRes.soldBuilds,
          totalEarned: saleRes.totalEarned,
          remainingListed: saleRes.remainingListed,
        },
        listings,
        player: saleRes.player,
      });
    }

    const board = await getBoardForMap(session.mapId, userId, weather);
    const saleRes = await playerService.resolveFaceSpaceSales(db, userId);
    const listings = playerService.refreshFaceSpaceListings(userId);
    return res.json({
      verified: true,
      p1: replay.p1,
      p2: null,
      rank: null,
      bestRank: null,
      weather,
      isWet: isWetBool,
      board,
      brokenParts,
      facePlaceSales: {
        sold: saleRes.sold,
        soldBuilds: saleRes.soldBuilds,
        totalEarned: saleRes.totalEarned,
        remainingListed: saleRes.remainingListed,
      },
      listings,
      player: saleRes.player,
    });
  } catch (err) {
    console.error('[API] POST /api/races/time-trial/finish error:', err);
    return res.status(500).json({ error: 'Failed to verify Time Trial run' });
  }
});

router.post('/races/tournament/start', async (req, res) => {
  try {
    const userId = req.session.userId;
    if (!userId) return res.status(401).json({ error: 'Authentication required' });

    const { playerService, partsData, trackData, gameConfig, replayVerifier } = await loadEsmModules();
    const cup = trackData.getCupById(req.body?.cupId || 'blue-square');
    if (!cup) return res.status(400).json({ error: 'Unknown cupId' });
    const cupClass = trackData.getCupClassById(req.body?.classId || 'STANDARD');

    const state = await playerService.loadPlayerSave(db, userId);
    const activeBuild = state.builds[state.activeBuildIdx] || state.builds[0];
    const stats = activeBuild ? partsData.computeBuildStats(activeBuild) : null;
    if (!activeBuild || !stats || !stats.isRaceReady) {
      return res.status(400).json({ error: 'Active build is not race-ready.' });
    }

    const player2Active = Boolean(req.body?.player2Active);
    let p2Build = null;
    if (player2Active) {
      const reqP2Idx = Number.isInteger(req.body?.player2BuildIdx) ? req.body.player2BuildIdx : state.activeBuildIdx;
      p2Build = state.builds[reqP2Idx] || activeBuild;
      const p2Stats = p2Build ? partsData.computeBuildStats(p2Build) : null;
      if (!p2Build || p2Build.listedForSale || !p2Stats || !p2Stats.isRaceReady) {
        return res.status(400).json({ error: 'Player 2 build is not race-ready.' });
      }
    }

    const entryFee = trackData.getCupEntryFee(cup, cupClass.id);
    const deductRes = await playerService.deductMoney(db, userId, entryFee);
    if (!deductRes.ok) {
      return res.status(400).json({ error: deductRes.error });
    }

    const cupMaps = trackData.getMapsByCup(cup.id);
    const standings = new Map();
    standings.set(gameConfig.VEHICLES[0].id, {
      id: gameConfig.VEHICLES[0].id,
      name: player2Active ? `${activeBuild.name} (P1)` : activeBuild.name,
      isPlayer: true,
      playerNum: 1,
      points: 0,
    });
    if (player2Active) {
      standings.set(replayVerifier.PLAYER2_VEHICLE_ID, {
        id: replayVerifier.PLAYER2_VEHICLE_ID,
        name: `${(p2Build || activeBuild).name} (P2)`,
        isPlayer: true,
        playerNum: 2,
        points: 0,
      });
    }
    const humanChassisIds = player2Active
      ? [activeBuild.chassisId, (p2Build || activeBuild).chassisId]
      : [activeBuild.chassisId];
    const aiVehicles = gameConfig.selectBalancedAiVehicles(humanChassisIds, gameConfig.RACE_GRID_SIZE);
    const aiVehicleIds = aiVehicles.map((v) => v.id);
    for (const aiVeh of aiVehicles) {
      standings.set(aiVeh.id, {
        id: aiVeh.id,
        name: aiVeh.name,
        isPlayer: false,
        playerNum: 0,
        points: 0,
      });
    }

    const tournamentId = crypto.randomBytes(12).toString('hex');
    const seed = randomSeed32();
    const isRain = crypto.randomInt(5) === 0; // 1-in-5 chance of rain

    activeTournaments.set(String(userId), {
      tournamentId,
      cupId: cup.id,
      cup,
      classId: cupClass.id,
      entryFee,
      maps: cupMaps.map((m) => m.id),
      round: 0,
      totalRounds: cupMaps.length,
      player2Active,
      buildId: activeBuild.id,
      buildSnapshot: JSON.parse(JSON.stringify(activeBuild)),
      p2BuildId: p2Build ? p2Build.id : null,
      p2BuildSnapshot: p2Build ? JSON.parse(JSON.stringify(p2Build)) : null,
      aiVehicleIds,
      standings,
      seed,
      isRain,
      startedAt: Date.now(),
      wreckBreakRound: -1,
      wreckBreakPromise: null,
    });

    return res.json({
      tournamentId,
      cupId: cup.id,
      classId: cupClass.id,
      entryFee,
      round: 0,
      seed,
      isRain,
      aiVehicleIds,
      player: deductRes.player,
    });
  } catch (err) {
    console.error('[API] POST /api/races/tournament/start error:', err);
    return res.status(500).json({ error: 'Failed to start Tournament' });
  }
});

router.post('/races/tournament/select-build', async (req, res) => {
  try {
    const userId = req.session.userId;
    if (!userId) return res.status(401).json({ error: 'Authentication required' });

    const t = activeTournaments.get(String(userId));
    if (!t || !req.body?.tournamentId || req.body.tournamentId !== t.tournamentId) {
      return res.status(400).json({ error: 'Invalid or expired Tournament session.' });
    }

    const { playerService, partsData } = await loadEsmModules();
    const selRes = await playerService.selectActiveBuild(db, userId, req.body?.buildIdx);
    if (!selRes.ok) return res.status(400).json({ error: selRes.error });

    const activeBuild = selRes.player.builds[selRes.player.activeBuildIdx];
    const stats = activeBuild ? partsData.computeBuildStats(activeBuild) : null;
    if (!activeBuild || !stats || !stats.isRaceReady) {
      return res.status(400).json({ error: 'Selected backup build is not race-ready.' });
    }

    t.buildId = activeBuild.id;
    t.buildSnapshot = JSON.parse(JSON.stringify(activeBuild));
    t.wreckBreakRound = -1;
    t.wreckBreakPromise = null;
    return res.json({ ok: true, player: selRes.player });
  } catch (err) {
    console.error('[API] POST /api/races/tournament/select-build error:', err);
    return res.status(500).json({ error: 'Failed to switch tournament build' });
  }
});

router.post('/races/tournament/wreck', async (req, res) => {
  try {
    const userId = req.session.userId;
    if (!userId) return res.status(401).json({ error: 'Authentication required' });

    const t = activeTournaments.get(String(userId));
    if (!t || !req.body?.tournamentId || req.body.tournamentId !== t.tournamentId) {
      return res.status(400).json({ error: 'Invalid or expired Tournament session.' });
    }
    const reqRound = parseInt(req.body?.round, 10);
    if (reqRound !== t.round) {
      return res.status(400).json({ error: 'Tournament round mismatch.' });
    }
    if (t.player2Active) {
      return res.json({ brokenParts: [], player: null });
    }

    const { playerService } = await loadEsmModules();
    const uids = Array.isArray(req.body?.brokenPartUids) ? req.body.brokenPartUids : [];
    if (uids.length === 0) {
      return res.json({ brokenParts: [], player: null });
    }
    if (t.wreckBreakRound !== t.round || !Array.isArray(t.committedBreakUids)) {
      t.wreckBreakRound = t.round;
      t.committedBreakUids = [];
    }
    for (const u of uids) {
      if (typeof u === 'string' && !t.committedBreakUids.includes(u)) {
        t.committedBreakUids.push(u);
      }
    }
    const brk = await playerService.commitBrokenPartUids(db, userId, t.buildId, t.committedBreakUids);
    return res.json({
      brokenParts: brk.brokenParts || [],
      player: brk.player || null,
    });
  } catch (err) {
    console.error('[API] POST /api/races/tournament/wreck error:', err);
    return res.status(500).json({ error: 'Failed to commit Tournament wreck damage' });
  }
});

router.post('/races/tournament/round-finish', async (req, res) => {
  try {
    const userId = req.session.userId;
    if (!userId) return res.status(401).json({ error: 'Authentication required' });

    const t = activeTournaments.get(String(userId));
    if (!t || !req.body?.tournamentId || req.body.tournamentId !== t.tournamentId) {
      return res.status(400).json({ error: 'Invalid or expired Tournament session.' });
    }

    const reqRound = parseInt(req.body?.round, 10);
    if (reqRound !== t.round) {
      return res.status(400).json({ error: 'Tournament round mismatch.' });
    }

    const { playerService, replayVerifier, trackData } = await loadEsmModules();
    const mapId = t.maps[t.round];
    const mapDef = trackData.MAPS.find((m) => m.id === mapId) || null;
    const isForfeit = Boolean(req.body?.forfeit);
    const replay = replayVerifier.replaySinglePlayerRace({
      mapId,
      build: t.buildSnapshot,
      p2Build: t.p2BuildSnapshot || t.buildSnapshot,
      includeAI: true,
      player2Active: t.player2Active,
      classId: t.classId || 'STANDARD',
      seed: t.seed,
      isRain: Boolean(t.isRain),
      totalLaps: trackData.getTournamentLaps(t.cup || t.cupId, mapDef),
      aiVehicleIds: t.aiVehicleIds || null,
      p1InputsRLE: req.body?.p1Inputs,
      p2InputsRLE: req.body?.p2Inputs,
      checkpoints: req.body?.checkpoints,
      forfeit: isForfeit,
    });

    if (!replay.ok) {
      return res.status(400).json({ error: replay.error || 'Tournament round replay verification failed.' });
    }

    const roundPoints = {};
    for (const r of replay.standings) {
      roundPoints[r.id] = r.roundPoints;
      const entry = t.standings.get(r.id);
      if (entry) entry.points += r.roundPoints;
    }

    const champTable = Array.from(t.standings.values()).sort((a, b) => b.points - a.points);
    const isFinalRound = t.round >= t.totalRounds - 1;

    // Commit all parts broken during this round (including on forfeit or finish!)
    let brokenParts = [];
    let pitGirlRepairedPart = null;
    if (!t.player2Active) {
      const verifiedUids = Array.isArray(replay.p1?.brokenPartUids) ? replay.p1.brokenPartUids : [];
      const priorUids = (t.wreckBreakRound === t.round && Array.isArray(t.committedBreakUids)) ? t.committedBreakUids : [];
      const allUids = Array.from(new Set([...priorUids, ...verifiedUids]));
      if (allUids.length > 0) {
        const brk = await playerService.commitBrokenPartUids(db, userId, t.buildId, allUids);
        brokenParts = brk.brokenParts || [];
      }

      // If the player finished a non-final tournament round with exactly 1 broken required part,
      // Pit Girl fixes it before checking eligibility for the next race.
      const p1Finished = !isForfeit && Boolean(replay.p1 && replay.p1.finished && !replay.p1.exploded);
      if (!isFinalRound && p1Finished) {
        const repairRes = await playerService.pitGirlRepairSingleBrokenRequiredPart(db, userId, t.buildId);
        if (repairRes && repairRes.repairedPart) {
          pitGirlRepairedPart = repairRes.repairedPart;
          brokenParts = brokenParts.filter((bp) => bp.uid !== pitGirlRepairedPart.uid);
        }
      }
    }

    const saleRes = await playerService.resolveFaceSpaceSales(db, userId);
    let latestPlayer = saleRes.player;
    const updatedBuild = latestPlayer && Array.isArray(latestPlayer.builds)
      ? latestPlayer.builds.find((b) => b.id === t.buildId)
      : null;
    if (updatedBuild) {
      t.buildSnapshot = JSON.parse(JSON.stringify(updatedBuild));
    }
    let finalPayout = 0;
    let nextSeed = null;
    let nextIsRain = false;

    if (isFinalRound) {
      activeTournaments.delete(String(userId));
      const p1ChampRank = champTable.findIndex((e) => e.playerNum === 1 || (e.isPlayer && !e.playerNum)) + 1;
      const p2ChampRank = t.player2Active ? champTable.findIndex((e) => e.playerNum === 2) + 1 : Infinity;
      const bestChampRank = Math.min(p1ChampRank, p2ChampRank);
      const p1Won = p1ChampRank === 1;
      const p2Won = p2ChampRank === 1;
      finalPayout = trackData.getTournamentPayout(t.cup, bestChampRank, t.classId || 'STANDARD');
      if (finalPayout > 0) {
        const creditRes = await playerService.creditMoney(db, userId, finalPayout);
        latestPlayer = creditRes.player;
      }
      if (p1Won || p2Won) {
        const winRes = await playerService.recordTournamentWin(
          db,
          userId,
          (t.cup && t.cup.id) || t.cupId,
          t.classId || 'STANDARD'
        );
        if (winRes && winRes.player) latestPlayer = winRes.player;
      }
    } else {
      t.round += 1;
      t.seed = randomSeed32();
      t.isRain = crypto.randomInt(5) === 0; // 1-in-5 chance of rain for next round
      nextSeed = t.seed;
      nextIsRain = t.isRain;
    }

    const listings = playerService.refreshFaceSpaceListings(userId);
    return res.json({
      verified: true,
      isFinalRound,
      round: reqRound,
      p1: replay.p1,
      p2: replay.p2,
      roundStandings: replay.standings,
      roundPoints,
      champTable,
      finalPayout,
      brokenParts,
      pitGirlRepairedPart,
      facePlaceSales: {
        sold: saleRes.sold,
        soldBuilds: saleRes.soldBuilds,
        totalEarned: saleRes.totalEarned,
        remainingListed: saleRes.remainingListed,
      },
      listings,
      nextSeed,
      nextIsRain,
      player: latestPlayer,
    });
  } catch (err) {
    console.error('[API] POST /api/races/tournament/round-finish error:', err);
    return res.status(500).json({ error: 'Failed to verify Tournament round' });
  }
});

// ---------------------------------------------------------------------------
// Contest Mode (Single Race, Random Cup Map, Winner-Takes-All)
// ---------------------------------------------------------------------------
router.post('/races/contest/start', async (req, res) => {
  try {
    const userId = req.session.userId;
    if (!userId) return res.status(401).json({ error: 'Authentication required' });

    const { playerService, partsData, trackData, gameConfig } = await loadEsmModules();
    const cup = trackData.getCupById(req.body?.cupId || 'green-circle');
    if (!cup) return res.status(400).json({ error: 'Unknown cupId' });
    const cupClass = trackData.getCupClassById(req.body?.classId || 'STANDARD');

    const state = await playerService.loadPlayerSave(db, userId);
    const activeBuild = state.builds[state.activeBuildIdx] || state.builds[0];
    const stats = activeBuild ? partsData.computeBuildStats(activeBuild) : null;
    if (!activeBuild || !stats || !stats.isRaceReady) {
      return res.status(400).json({ error: 'Active build is not race-ready.' });
    }

    const player2Active = Boolean(req.body?.player2Active);
    let p2Build = null;
    if (player2Active) {
      const reqP2Idx = Number.isInteger(req.body?.player2BuildIdx) ? req.body.player2BuildIdx : state.activeBuildIdx;
      p2Build = state.builds[reqP2Idx] || activeBuild;
      const p2Stats = p2Build ? partsData.computeBuildStats(p2Build) : null;
      if (!p2Build || p2Build.listedForSale || !p2Stats || !p2Stats.isRaceReady) {
        return res.status(400).json({ error: 'Player 2 build is not race-ready.' });
      }
    }

    const entryFee = trackData.getContestEntryFee(cup, cupClass.id);
    const prize = trackData.getContestPrize(cup, cupClass.id);
    const deductRes = await playerService.deductMoney(db, userId, entryFee);
    if (!deductRes.ok) {
      return res.status(400).json({ error: deductRes.error });
    }

    const cupMaps = trackData.getMapsByCup(cup.id);
    const chosenMap = cupMaps[crypto.randomInt(cupMaps.length)] || cupMaps[0];
    const contestId = crypto.randomBytes(12).toString('hex');
    const seed = randomSeed32();
    // Contest weather roll: 55% clear, 20% rain, 15% night, 10% hell
    const weatherRoll = crypto.randomInt(100);
    const weather = weatherRoll < 55
      ? 'clear'
      : weatherRoll < 75
        ? 'rain'
        : weatherRoll < 90
          ? 'night'
          : 'hell';
    const isRain = Boolean(gameConfig.getWeatherMode(weather).isRain);

    activeContests.set(String(userId), {
      contestId,
      cupId: cup.id,
      cup,
      classId: cupClass.id,
      mapId: chosenMap.id,
      entryFee,
      prize,
      player2Active,
      buildId: activeBuild.id,
      buildSnapshot: JSON.parse(JSON.stringify(activeBuild)),
      p2BuildId: p2Build ? p2Build.id : null,
      p2BuildSnapshot: p2Build ? JSON.parse(JSON.stringify(p2Build)) : null,
      seed,
      weather,
      isRain,
      startedAt: Date.now(),
      wreckBreakPromise: null,
    });

    return res.json({
      contestId,
      cupId: cup.id,
      classId: cupClass.id,
      mapId: chosenMap.id,
      entryFee,
      prize,
      seed,
      weather,
      isRain,
      player: deductRes.player,
    });
  } catch (err) {
    console.error('[API] POST /api/races/contest/start error:', err);
    return res.status(500).json({ error: 'Failed to start Contest' });
  }
});

router.post('/races/contest/wreck', async (req, res) => {
  try {
    const userId = req.session.userId;
    if (!userId) return res.status(401).json({ error: 'Authentication required' });

    const c = activeContests.get(String(userId));
    if (!c || !req.body?.contestId || req.body.contestId !== c.contestId) {
      return res.status(400).json({ error: 'Invalid or expired Contest session.' });
    }
    if (c.player2Active) {
      return res.json({ brokenParts: [], player: null });
    }

    const { playerService } = await loadEsmModules();
    const uids = Array.isArray(req.body?.brokenPartUids) ? req.body.brokenPartUids : [];
    if (uids.length === 0) {
      return res.json({ brokenParts: [], player: null });
    }
    if (!Array.isArray(c.committedBreakUids)) c.committedBreakUids = [];
    for (const u of uids) {
      if (typeof u === 'string' && !c.committedBreakUids.includes(u)) {
        c.committedBreakUids.push(u);
      }
    }
    const brk = await playerService.commitBrokenPartUids(db, userId, c.buildId, c.committedBreakUids);
    return res.json({
      brokenParts: brk.brokenParts || [],
      player: brk.player || null,
    });
  } catch (err) {
    console.error('[API] POST /api/races/contest/wreck error:', err);
    return res.status(500).json({ error: 'Failed to commit Contest wreck damage' });
  }
});

router.post('/races/contest/finish', async (req, res) => {
  try {
    const userId = req.session.userId;
    if (!userId) return res.status(401).json({ error: 'Authentication required' });

    const c = activeContests.get(String(userId));
    if (!c || !req.body?.contestId || req.body.contestId !== c.contestId) {
      return res.status(400).json({ error: 'Invalid or expired Contest session.' });
    }
    activeContests.delete(String(userId));

    const { playerService, replayVerifier, trackData } = await loadEsmModules();
    const mapDef = trackData.MAPS.find((m) => m.id === c.mapId) || null;
    const isForfeit = Boolean(req.body?.forfeit);
    const replay = replayVerifier.replaySinglePlayerRace({
      mapId: c.mapId,
      build: c.buildSnapshot,
      p2Build: c.p2BuildSnapshot || c.buildSnapshot,
      includeAI: true,
      player2Active: c.player2Active,
      classId: c.classId || 'STANDARD',
      seed: c.seed,
      isRain: Boolean(c.isRain),
      totalLaps: trackData.getTournamentLaps(c.cup || c.cupId, mapDef),
      p1InputsRLE: req.body?.p1Inputs,
      p2InputsRLE: req.body?.p2Inputs,
      checkpoints: req.body?.checkpoints,
      forfeit: isForfeit,
    });

    if (!replay.ok) {
      console.warn('[API] POST /api/races/contest/finish replay rejected:', {
        userId,
        mapId: c.mapId,
        classId: c.classId,
        isRain: Boolean(c.isRain),
        forfeit: isForfeit,
        error: replay.error,
      });
      return res.status(400).json({ error: replay.error || 'Contest replay verification failed.' });
    }

    // Commit all parts broken during this contest (including on forfeit or finish!)
    let brokenParts = [];
    if (!c.player2Active) {
      const verifiedUids = Array.isArray(replay.p1?.brokenPartUids) ? replay.p1.brokenPartUids : [];
      const priorUids = Array.isArray(c.committedBreakUids) ? c.committedBreakUids : [];
      const allUids = Array.from(new Set([...priorUids, ...verifiedUids]));
      if (allUids.length > 0) {
        const brk = await playerService.commitBrokenPartUids(db, userId, c.buildId, allUids);
        brokenParts = brk.brokenParts || [];
      }
    }

    const p1Won = Boolean(replay.p1 && replay.p1.finished && !replay.p1.exploded && replay.p1.rank === 1);
    const p2Won = Boolean(c.player2Active && replay.p2 && replay.p2.finished && !replay.p2.exploded && replay.p2.rank === 1);
    const won = p1Won || p2Won;
    const payout = won ? c.prize : 0;

    const saleRes = await playerService.resolveFaceSpaceSales(db, userId);
    let latestPlayer = saleRes.player;
    if (payout > 0) {
      const creditRes = await playerService.creditMoney(db, userId, payout);
      latestPlayer = creditRes.player;
    }

    const listings = playerService.refreshFaceSpaceListings(userId);
    return res.json({
      verified: true,
      won,
      payout,
      entryFee: c.entryFee,
      prize: c.prize,
      p1: replay.p1,
      p2: replay.p2,
      standings: replay.standings,
      brokenParts,
      facePlaceSales: {
        sold: saleRes.sold,
        soldBuilds: saleRes.soldBuilds,
        totalEarned: saleRes.totalEarned,
        remainingListed: saleRes.remainingListed,
      },
      listings,
      player: latestPlayer,
    });
  } catch (err) {
    console.error('[API] POST /api/races/contest/finish error:', err);
    return res.status(500).json({ error: 'Failed to verify Contest finish' });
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
      if (!moneyTarget.isSelf) {
        await playerService.loadPlayerSave(db, moneyTarget.userId);
      }
      await run(
        'UPDATE player_saves SET money = ?, updated_at = CURRENT_TIMESTAMP WHERE user_id = ?',
        [parsedMoney, moneyTarget.userId]
      );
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

router.post('/teacher/unlock-test-garage', requireTeacher, async (req, res) => {
  try {
    const target = await resolveTeacherTargetUser(req.body?.targetFormbarId, req);
    if (!target.ok) {
      return res.status(target.status).json({ error: target.error });
    }
    const { playerService } = await loadEsmModules();
    const result = await playerService.unlockTeacherTestGarage(db, target.userId);
    const player = result.player;
    return res.json({
      ok: true,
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

module.exports = router;
