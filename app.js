// Full Send - Formbar Auxiliary App (Express 5 + SQLite3 + QuizBank Mastery)
const fs = require('fs');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env') });

const http = require('http');
const express = require('express');
const session = require('express-session');
const SQLiteStore = require('connect-sqlite3')(session);

const config = require('./lib/config');
const { get, run, all } = require('./lib/db');
const {
  verifyFormbarToken,
  fetchLiveFormbarActiveClass,
  fetchUserActiveClass,
  fetchFormbarClassName,
  normalizeActiveClass,
} = require('./lib/formbar-auth');
const {
  DEFAULT_JOB_REWARD,
  DEFAULT_JOB_RAISE_BONUS,
  getEffectiveClassSettings,
  hasAnyOnlineClassOnlyEnabled,
  getTeacherQuizBypass,
} = require('./lib/teacher-settings');
const { attachAuthWsServer, CLIENT_ID_RE } = require('./lib/auth-ws');

let authWsHandle = null;

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderAuthCallbackHtml(username, userPayload = null) {
  const safeName = escapeHtml(username || 'Player');
  const payloadJson = JSON.stringify(userPayload || { isLoggedIn: true, username: username || 'Player' })
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>FULL SEND — Signed In</title>
  <style>
    body {
      margin: 0;
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      background: #070d1e;
      color: #e6f0ff;
      font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    }
    .card {
      background: #0e1a3a;
      border: 2px solid #f5c542;
      border-radius: 12px;
      padding: 28px 34px;
      text-align: center;
      max-width: 420px;
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.5);
    }
    h1 {
      margin: 0 0 10px;
      font-size: 22px;
      color: #f5c542;
      letter-spacing: 0.05em;
    }
    p {
      margin: 0 0 18px;
      line-height: 1.5;
      color: #cfe0ff;
    }
    #hint {
      display: none;
      margin-top: 8px;
      font-size: 13px;
      color: #9db4e0;
    }
    .actions {
      display: flex;
      gap: 10px;
      justify-content: center;
      flex-wrap: wrap;
    }
    a, button {
      appearance: none;
      border: 0;
      border-radius: 8px;
      padding: 10px 18px;
      font-size: 14px;
      font-weight: 700;
      cursor: pointer;
      text-decoration: none;
    }
    button {
      background: #f5c542;
      color: #0b1224;
    }
    a {
      background: #1d3269;
      color: #e6f0ff;
    }
  </style>
</head>
<body>
  <div class="card">
    <h1>SIGNED IN TO FULL SEND</h1>
    <p>Logged in as <strong>${safeName}</strong>. Your game tab has been updated — you can close this tab now.</p>
    <div class="actions">
      <button type="button" onclick="window.close()">Close Tab</button>
    </div>
    <p id="hint">If this tab did not close automatically, close it manually and return to your game.</p>
  </div>
  <script>
    (function () {
      var user = ${payloadJson};
      var notified = false;
      function notifyGame() {
        if (notified) return;
        notified = true;
        try {
          if (typeof BroadcastChannel !== 'undefined') {
            var bc = new BroadcastChannel('fullsend-auth');
            bc.postMessage({ type: 'auth_update', user: user });
            bc.postMessage({ type: 'auth_close_login' });
            bc.close();
          }
        } catch (e) {}
        try {
          if (window.opener && !window.opener.closed) {
            window.opener.postMessage({ type: 'fullsend_auth_update', user: user }, window.location.origin);
            window.opener.postMessage({ type: 'fullsend_auth_close_login' }, window.location.origin);
          }
        } catch (e) {}
      }
      function tryClose() {
        try { window.close(); } catch (e) {}
      }
      notifyGame();
      tryClose();
      var tries = 0;
      var timer = setInterval(function () {
        tries += 1;
        tryClose();
        if (tries >= 15) {
          clearInterval(timer);
          var hint = document.getElementById('hint');
          if (hint) hint.style.display = 'block';
        }
      }, 120);
    })();
  </script>
</body>
</html>`;
}

function buildFormbarOAuthUrl(clientId = null) {
  let redirectUrl = config.loginRedirectUrl;
  if (clientId) {
    redirectUrl = `${config.loginRedirectUrl}?clientId=${encodeURIComponent(clientId)}`;
  }
  return `${config.formbarClientUrl}/oauth?redirectURL=${encodeURIComponent(redirectUrl)}`;
}

function resolvePendingAuthClientId(req) {
  const rawQuery = typeof req.query.clientId === 'string' ? req.query.clientId.trim() : '';
  if (CLIENT_ID_RE.test(rawQuery)) return rawQuery;
  const rawSession = req.session && typeof req.session.pendingAuthClientId === 'string'
    ? req.session.pendingAuthClientId.trim()
    : '';
  if (CLIENT_ID_RE.test(rawSession)) return rawSession;
  return null;
}

async function buildClientUserPayload(reqSession) {
  const isLoggedIn = Boolean(reqSession && reqSession.user && reqSession.verifiedAuth);
  if (!isLoggedIn) {
    return {
      isLoggedIn: false,
      userId: null,
      username: null,
      formbarId: null,
      isTeacher: false,
      onlineClassOnly: false,
      complexityMultiplier: 1,
      jobReward: DEFAULT_JOB_REWARD,
      jobRaiseBonus: DEFAULT_JOB_RAISE_BONUS,
      allPlayersQuizBypass: false,
      quizBypassEnabled: false,
      activeClass: null,
      activeClassName: null,
    };
  }

  if (reqSession.userId == null) {
    try {
      const row = await get('SELECT id, formbar_id FROM users WHERE username = ?', [reqSession.user]);
      if (row) {
        reqSession.userId = row.id;
        if (reqSession.formbarId == null && row.formbar_id != null) {
          reqSession.formbarId = row.formbar_id;
        }
      }
    } catch {
      // ignore lookup error; API routes will still guard userId
    }
  }

  const perms = typeof reqSession.permissions === 'number' ? reqSession.permissions : null;
  const isTeacher = perms != null && perms >= 4;

  let onlineClassOnly = false;
  let complexityMultiplier = 1;
  let jobReward = DEFAULT_JOB_REWARD;
  let jobRaiseBonus = DEFAULT_JOB_RAISE_BONUS;
  let allPlayersQuizBypass = false;
  let quizBypassEnabled = false;
  let resolvedActiveClass = reqSession.activeClass ?? null;
  try {
    let gotLiveClass = false;
    if (reqSession.formbarToken || reqSession.formbarRefreshToken || reqSession.formbarId != null) {
      try {
        const live = await fetchLiveFormbarActiveClass(reqSession.formbarToken || reqSession.formbarRefreshToken, {
          formbarId: reqSession.formbarId,
          formbarToken: reqSession.formbarToken || null,
        });
        if (live.ok) {
          reqSession.activeClass = live.activeClass;
          resolvedActiveClass = live.activeClass;
          if (live.formbarToken) {
            reqSession.formbarToken = live.formbarToken;
          }
          if (live.refreshToken) {
            reqSession.formbarRefreshToken = live.refreshToken;
          }
          if (typeof live.permissions === 'number') {
            reqSession.permissions = live.permissions;
          }
          gotLiveClass = true;
        }
      } catch {
        // Fall back to REST API / cached session activeClass
      }
    }
    if (!gotLiveClass && reqSession.formbarId != null) {
      try {
        const apiRes = await fetchUserActiveClass(reqSession.formbarId);
        if (apiRes.ok) {
          reqSession.activeClass = apiRes.activeClass;
          resolvedActiveClass = apiRes.activeClass;
        }
      } catch {
        // Fall back to cached session activeClass
      }
    }
    const classSettings = await getEffectiveClassSettings(resolvedActiveClass);
    onlineClassOnly = Boolean(classSettings && classSettings.onlineClassOnly);
    complexityMultiplier = (classSettings && classSettings.complexityMultiplier) || 1;
    jobReward = classSettings && Number.isFinite(Number(classSettings.jobReward)) ? Number(classSettings.jobReward) : DEFAULT_JOB_REWARD;
    jobRaiseBonus = classSettings && Number.isFinite(Number(classSettings.jobRaiseBonus))
      ? Number(classSettings.jobRaiseBonus)
      : DEFAULT_JOB_RAISE_BONUS;
    allPlayersQuizBypass = Boolean(classSettings && classSettings.allPlayersQuizBypass);
  } catch {
    onlineClassOnly = false;
    complexityMultiplier = 1;
    jobReward = DEFAULT_JOB_REWARD;
    jobRaiseBonus = DEFAULT_JOB_RAISE_BONUS;
    allPlayersQuizBypass = false;
  }
  if (isTeacher && reqSession.userId != null) {
    try {
      quizBypassEnabled = await getTeacherQuizBypass(reqSession.userId);
    } catch {
      quizBypassEnabled = true;
    }
  }

  const activeClass = normalizeActiveClass(resolvedActiveClass);
  let activeClassName = null;
  if (activeClass) {
    const cachedId = normalizeActiveClass(reqSession.activeClassNameFor);
    if (cachedId === activeClass && typeof reqSession.activeClassName === 'string' && reqSession.activeClassName.trim()) {
      activeClassName = reqSession.activeClassName.trim();
    } else {
      try {
        const meta = await fetchFormbarClassName(activeClass);
        if (meta.ok && meta.className) {
          activeClassName = meta.className;
          reqSession.activeClassName = meta.className;
          reqSession.activeClassNameFor = activeClass;
        } else {
          reqSession.activeClassName = null;
          reqSession.activeClassNameFor = activeClass;
        }
      } catch {
        activeClassName = null;
      }
    }
  } else {
    reqSession.activeClassName = null;
    reqSession.activeClassNameFor = null;
  }

  return {
    isLoggedIn: true,
    userId: reqSession.userId ?? null,
    username: reqSession.user,
    formbarId: reqSession.formbarId ?? null,
    isTeacher,
    onlineClassOnly,
    complexityMultiplier,
    jobReward,
    jobRaiseBonus,
    allPlayersQuizBypass,
    quizBypassEnabled,
    activeClass,
    activeClassName,
  };
}

const app = express();
const isHttps = config.thisUrl.startsWith('https://');
if (isHttps) {
  app.set('trust proxy', 1);
}

console.log('[FullSend] Env loaded:', {
  PORT: config.port,
  FORMBAR_CLIENT_URL: config.formbarClientUrl,
  FORMBAR_API_URL: config.formbarApiUrl,
  FORMBAR_API_BASE: config.formbarApiBase,
  AUTH_URL: config.authUrl,
  THIS_URL: config.thisUrl,
  LOGIN_REDIRECT_URL: config.loginRedirectUrl,
  QUIZBANK_URL: config.quizbankUrl,
  DEFAULT_URL_PICK_SET: !!config.defaultUrlPick,
  SESSION_SECRET_SET: !!config.sessionSecret,
  API_KEY_SET: !!config.apiKey,
  oauthRedirectUrl: `${config.formbarClientUrl}/oauth?redirectURL=${encodeURIComponent(config.loginRedirectUrl)}`,
});

// Formbar OAuth always returns to THIS_URL, and session cookies are per-host.
// If the game is opened on another host (localhost vs LAN IP), the login lands
// on THIS_URL's host while the game tab never receives the cookie, so every
// API call 401s and re-prompts login. Pin page loads to the canonical host.
const canonicalHost = (() => {
  try { return new URL(config.thisUrl).host.toLowerCase(); } catch { return null; }
})();
app.use((req, res, next) => {
  if (!canonicalHost || (req.method !== 'GET' && req.method !== 'HEAD')) return next();
  if (req.path !== '/' && req.path !== '/login') return next();
  const host = String(req.get('host') || '').toLowerCase();
  if (!host || host === canonicalHost) return next();
  return res.redirect(302, `${config.thisUrl}${req.originalUrl}`);
});

// View engine & middleware
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.use(express.static(path.join(__dirname, 'public'), {
  setHeaders(res, filePath) {
    if (filePath.endsWith('.js') || filePath.endsWith('.css')) {
      res.setHeader('Cache-Control', 'no-cache');
    }
  },
}));
app.use('/custom-maps', express.static(path.join(__dirname, 'custom-maps'), {
  setHeaders(res) {
    res.setHeader('Cache-Control', 'no-cache');
  },
}));
app.use('/custom-chunks', express.static(path.join(__dirname, 'custom-chunks'), {
  setHeaders(res) {
    res.setHeader('Cache-Control', 'no-cache');
  },
}));
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true }));

app.use((req, res, next) => {
  res.locals.thisUrl = config.thisUrl;
  next();
});

const sessionMiddleware = session({
  store: new SQLiteStore({ db: 'sessions.db', dir: path.join(__dirname, 'db') }),
  secret: config.sessionSecret,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: 'lax',
    secure: isHttps,
  },
});
app.use(sessionMiddleware);

// Expose teacher flag based on server-verified Formbar permissions (4 = Teacher, 5 = Manager)
app.use((req, res, next) => {
  const perms = (req.session && req.session.verifiedAuth && typeof req.session.permissions === 'number')
    ? req.session.permissions
    : null;
  res.locals.isTeacher = perms != null && perms >= 4;
  next();
});

function isAuthenticated(req, res, next) {
  if (!req.session || !req.session.user || !req.session.verifiedAuth) {
    if (req.originalUrl && req.originalUrl.startsWith('/api/')) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    return res.redirect('/login');
  }

  if (req.session.userId == null) {
    get('SELECT id, formbar_id FROM users WHERE username = ?', [req.session.user])
      .then((row) => {
        if (row) {
          req.session.userId = row.id;
          if (req.session.formbarId == null && row.formbar_id != null) {
            req.session.formbarId = row.formbar_id;
          }
        }
        next();
      })
      .catch(() => next());
  } else {
    next();
  }
}

// Debug endpoint (restricted to authenticated teachers)
app.get('/debug', isAuthenticated, async (req, res) => {
  if (!res.locals.isTeacher) {
    return res.status(403).json({ error: 'Teacher permissions required' });
  }
  const oauthUrl = `${config.formbarClientUrl}/oauth?redirectURL=${encodeURIComponent(config.loginRedirectUrl)}`;
  let fetchOAuth = { status: null, ok: null, error: null };
  try {
    const resp = await fetch(oauthUrl, { redirect: 'manual', signal: AbortSignal.timeout(5000) });
    fetchOAuth = { status: resp.status, ok: resp.ok };
  } catch (e) {
    fetchOAuth.error = e.message;
  }

  res.json({
    env: {
      PORT: config.port,
      FORMBAR_CLIENT_URL: config.formbarClientUrl,
      FORMBAR_API_URL: config.formbarApiUrl,
      FORMBAR_API_BASE: config.formbarApiBase,
      AUTH_URL: config.authUrl,
      THIS_URL: config.thisUrl,
      LOGIN_REDIRECT_URL: config.loginRedirectUrl,
      QUIZBANK_URL: config.quizbankUrl,
      DEFAULT_URL_PICK: config.defaultUrlPick || null,
      API_KEY_SET: !!config.apiKey,
      DIGIPOG_REWARD_PERCENT: config.digipogRewardPercent,
      oauthUrl,
    },
    session: req.session
      ? {
          user: req.session.user || null,
          userId: req.session.userId ?? null,
          formbarId: req.session.formbarId ?? null,
          activeClass: req.session.activeClass ?? null,
          hasFormbarToken: Boolean(req.session.formbarToken),
          isTeacher: !!res.locals.isTeacher,
        }
      : null,
    fetchOAuth,
  });
});

// Formbar OAuth login/logout (must be before isAuthenticated)
app.get('/login', async (req, res) => {
  if (req.query.token) {
    const pendingAuthClientId = resolvePendingAuthClientId(req);
    const popupFlow = Boolean(pendingAuthClientId);
    const oldSessionId = req.sessionID || null;

    const verification = await verifyFormbarToken(String(req.query.token));
    if (!verification.ok) {
      console.warn('[FullSend] Rejected OAuth login token:', verification.error);
      const retryUrl = pendingAuthClientId
        ? `/login?clientId=${encodeURIComponent(pendingAuthClientId)}`
        : '/login';
      return res.status(401).send(`Authentication failed: invalid or unverified Formbar token. <a href="${retryUrl}">Try again</a>`);
    }

    const formbarToken = String(req.query.token).trim();
    const { displayName, formbarId, permissions, activeClass, refreshToken } = verification.user;

    try {
      let userId;
      const existingByFormbar = formbarId != null
        ? await get('SELECT id, username FROM users WHERE formbar_id = ?', [formbarId])
        : null;
      const existingByUsername = await get('SELECT id, formbar_id FROM users WHERE username = ?', [displayName]);

      if (existingByFormbar) {
        userId = existingByFormbar.id;
        if (existingByFormbar.username !== displayName && !existingByUsername) {
          await run('UPDATE users SET username = ? WHERE id = ?', [displayName, existingByFormbar.id]);
        }
      } else if (existingByUsername) {
        userId = existingByUsername.id;
        if (formbarId != null && existingByUsername.formbar_id == null) {
          await run('UPDATE users SET formbar_id = ? WHERE id = ?', [formbarId, existingByUsername.id]);
        }
      } else {
        const result = await run(
          'INSERT INTO users (username, formbar_id) VALUES (?, ?)',
          [displayName, formbarId ?? null]
        );
        userId = result.lastID;
      }

      // Regenerate session to prevent session fixation
      req.session.regenerate(async (regenErr) => {
        if (regenErr) {
          console.error('[FullSend] Session regenerate error:', regenErr);
          return res.status(500).send('Login failed');
        }
        req.session.verifiedAuth = true;
        req.session.user = displayName;
        req.session.userId = userId;
        req.session.formbarId = formbarId;
        req.session.permissions = permissions;
        req.session.activeClass = activeClass;
        req.session.formbarToken = formbarToken;
        req.session.formbarRefreshToken = refreshToken;
        // Do not carry the pending popup client id into the authenticated session.
        delete req.session.pendingAuthClientId;

        const userPayload = await buildClientUserPayload(req.session);

        req.session.save((err) => {
          if (err) console.error('[FullSend] Session save error:', err);

          const notifyOriginalTab = () => {
            if (!authWsHandle) return;
            authWsHandle.notifyLogin({
              clientId: pendingAuthClientId,
              oldSessionId,
              newSessionId: req.sessionID,
              user: userPayload,
            });
          };

          // Popup / new-tab login must never load the game here — that would
          // leave a second Full Send instance open and reload assets.
          if (popupFlow) {
            res.setHeader('Cache-Control', 'no-store');
            // Notify only AFTER this response is sent so the new session cookie
            // is in the browser before the game tab hydrates. Notifying earlier
            // caused 401s that re-opened Formbar login.
            res.once('finish', notifyOriginalTab);
            return res.send(renderAuthCallbackHtml(userPayload.username, userPayload));
          }
          notifyOriginalTab();
          res.redirect('/');
        });
      });
    } catch (err) {
      console.error('[FullSend] Login DB error:', err.message);
      if (popupFlow) {
        res.setHeader('Cache-Control', 'no-store');
        return res.status(500).send(renderAuthCallbackHtml('Player', null));
      }
      res.redirect('/');
    }
  } else {
    const rawClientId = typeof req.query.clientId === 'string' ? req.query.clientId.trim() : '';
    const validClientId = CLIENT_ID_RE.test(rawClientId) ? rawClientId : null;

    // Already logged in (same-tab) — do not bounce through Formbar again.
    if (!validClientId && req.session && req.session.user && req.session.verifiedAuth) {
      return res.redirect('/');
    }

    const oauthUrl = buildFormbarOAuthUrl(validClientId);
    if (validClientId && req.session) {
      req.session.pendingAuthClientId = validClientId;
      return req.session.save((err) => {
        if (err) console.error('[FullSend] Session save error before OAuth redirect:', err);
        res.redirect(oauthUrl);
      });
    }
    // Same-tab login must not inherit a stale popup clientId, or the OAuth
    // callback would render the "close this tab" page instead of returning to /.
    if (req.session && req.session.pendingAuthClientId) {
      delete req.session.pendingAuthClientId;
      return req.session.save((err) => {
        if (err) console.error('[FullSend] Session save error before OAuth redirect:', err);
        res.redirect(oauthUrl);
      });
    }
    res.redirect(oauthUrl);
  }
});

app.get('/logout', (req, res) => {
  const oldSessionId = req.sessionID || null;
  req.session.destroy(() => {
    if (authWsHandle && oldSessionId) {
      authWsHandle.notifyLogout({ sessionId: oldSessionId });
    }
    res.redirect('/');
  });
});

// Drop the Formbar session without a navigation so Play as Guest can keep loaded assets.
app.post('/session/end', (req, res) => {
  if (!req.session) {
    return res.json({ ok: true });
  }
  const oldSessionId = req.sessionID || null;
  req.session.destroy((err) => {
    if (err) {
      console.error('[FullSend] Session end error:', err);
      return res.status(500).json({ ok: false, error: 'Failed to end session' });
    }
    if (authWsHandle && oldSessionId) {
      authWsHandle.notifyLogout({ sessionId: oldSessionId });
    }
    res.json({ ok: true });
  });
});

// mtime + size for every file under public/assets. Clients compare this to localStorage
// and append ?v= so unchanged images stay cached and changed images are fetched again.
async function listAssetFiles(dir, root, out) {
  const entries = await fs.promises.readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await listAssetFiles(full, root, out);
    } else if (entry.isFile()) {
      const st = await fs.promises.stat(full);
      out.push({
        path: path.relative(root, full).split(path.sep).join('/'),
        size: st.size,
        mtimeMs: Math.round(st.mtimeMs),
      });
    }
  }
}

app.get('/asset-manifest.json', async (req, res) => {
  try {
    const publicRoot = path.join(__dirname, 'public');
    const files = [];
    await listAssetFiles(path.join(publicRoot, 'assets'), publicRoot, files);
    files.sort((a, b) => a.path.localeCompare(b.path));
    res.setHeader('Cache-Control', 'no-store');
    res.json({ files });
  } catch (err) {
    console.error('[FullSend] Asset manifest error:', err);
    res.status(500).json({ error: 'Failed to build asset manifest' });
  }
});

async function listPartModuleFiles(dir, srcRoot, out) {
  const entries = await fs.promises.readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.name.startsWith('_')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await listPartModuleFiles(full, srcRoot, out);
    } else if (entry.isFile() && entry.name.endsWith('.js')) {
      out.push(path.relative(srcRoot, full).split(path.sep).join('/'));
    }
  }
}

app.get('/parts-manifest.json', async (req, res) => {
  try {
    const srcRoot = path.join(__dirname, 'public', 'src');
    const partsRoot = path.join(srcRoot, 'parts');
    const files = [];
    await listPartModuleFiles(partsRoot, srcRoot, files);
    files.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    res.setHeader('Cache-Control', 'no-store');
    res.json({ files });
  } catch (err) {
    console.error('[FullSend] Parts manifest error:', err);
    res.status(500).json({ error: 'Failed to build parts manifest' });
  }
});

// Authenticated API routes
const apiRouter = require('./routes/api');
app.use('/api', isAuthenticated, apiRouter);

// Return structured JSON for body-parser errors (e.g. HTTP 413 Payload Too Large) on /api/*
app.use((err, req, res, next) => {
  if (!err) return next();
  if (req.originalUrl && req.originalUrl.startsWith('/api/')) {
    if (err.type === 'entity.too.large' || err.status === 413) {
      return res.status(413).json({
        ok: false,
        verified: false,
        code: 'PAYLOAD_TOO_LARGE',
        error: 'Race replay payload exceeded server size limit.',
      });
    }
    if (err.type === 'entity.parse.failed' || err.status === 400) {
      return res.status(400).json({
        ok: false,
        verified: false,
        code: 'INVALID_JSON',
        error: 'Malformed JSON request payload.',
      });
    }
    return res.status(err.status || 500).json({
      ok: false,
      verified: false,
      code: 'SERVER_ERROR',
      error: err.message || 'Internal server error.',
    });
  }
  return next(err);
});

/** Short labels of the stock, maximized and minimized template builds, for the teacher panel hint. */
function testGarageBuildNames() {
  const names = { stock: [], max: [], min: [] };
  try {
    const file = path.join(__dirname, 'public', 'data', 'vehicle-templates.json');
    for (const tpl of JSON.parse(fs.readFileSync(file, 'utf8')).templates) {
      if (names[tpl.role]) names[tpl.role].push(tpl.desc || tpl.name);
    }
  } catch (err) {
    console.error('[Teacher] Could not read vehicle templates:', err.message);
  }
  return {
    stock: names.stock.join('; '),
    max: names.max.join(', '),
    min: names.min.join(', '),
  };
}

// Teacher settings panel (pure HTML page, teacher-only)
app.get('/teacher', isAuthenticated, (req, res) => {
  if (!res.locals.isTeacher) {
    return res.status(403).send('Teacher permissions required.');
  }
  res.render('teacher', {
    testGarageBuildNames: testGarageBuildNames(),
    user: req.session.user,
    userId: req.session.userId ?? null,
    formbarId: req.session.formbarId ?? null,
    activeClass: req.session.activeClass ?? null,
  });
});

// Main game view (accessible without login in limited guest Time Trial mode)
app.get('/', async (req, res) => {
  const payload = await buildClientUserPayload(req.session);
  res.render('index', {
    isLoggedIn: payload.isLoggedIn,
    user: payload.username,
    userId: payload.userId,
    formbarId: payload.formbarId,
    isTeacher: payload.isTeacher,
    onlineClassOnly: payload.onlineClassOnly,
    complexityMultiplier: payload.complexityMultiplier,
    jobReward: payload.jobReward,
    jobRaiseBonus: payload.jobRaiseBonus,
    allPlayersQuizBypass: payload.allPlayersQuizBypass,
    quizBypassEnabled: payload.quizBypassEnabled,
    activeClass: payload.activeClass,
    activeClassName: payload.activeClassName,
  });
});

const server = http.createServer(app);
authWsHandle = attachAuthWsServer({
  server,
  sessionMiddleware,
  buildClientUserPayload,
  defaultJobReward: DEFAULT_JOB_REWARD,
});

import('./server/online-server.mjs')
  .then(({ attachOnlineServer }) => {
    const onlineHandle = attachOnlineServer({
      server,
      sessionMiddleware,
      dbGet: get,
      dbRun: run,
      dbAll: all,
      hasAnyOnlineClassOnlyEnabled,
      getEffectiveClassSettings,
      fetchLiveFormbarActiveClass,
    });
    if (onlineHandle && typeof onlineHandle.getOpenTournamentLobbies === 'function') {
      app.locals.getOpenTournamentLobbies = onlineHandle.getOpenTournamentLobbies;
    }
    if (onlineHandle && typeof onlineHandle.isUserInActiveOnlineMatch === 'function') {
      app.locals.isUserInActiveOnlineMatch = onlineHandle.isUserInActiveOnlineMatch;
    }
    server.listen(config.port, () => {
      console.log(`Full Send server is running at http://localhost:${config.port}`);
      import('./server/digipog-reward-service.mjs')
        .then(({ flushPendingDigipogRewards }) => flushPendingDigipogRewards({ get, run, all }))
        .catch((err) => {
          console.warn('[FullSend] Startup digipog reward flush error:', err && err.message ? err.message : err);
        });
    });
  })
  .catch((err) => {
    console.error('[FullSend] Failed to start online server:', err);
    process.exit(1);
  });
