// Formbar OAuth JWT token parser / verifier.
// Uses cryptographic jwt.verify() when FORMBAR_JWT_SECRET (or JWT_SECRET) is set;
// otherwise falls back to jwt.decode() for compatibility with current Formbar OAuth
// until the Formbar JWT signing patch is deployed.

const jwt = require('jsonwebtoken');
const config = require('./config');

function normalizeActiveClass(raw) {
  if (raw === null || raw === undefined || raw === false) return null;
  if (typeof raw === 'object') {
    const nested = raw.id ?? raw.classId ?? raw.key ?? null;
    return normalizeActiveClass(nested);
  }
  const str = String(raw).trim();
  const lower = str.toLowerCase();
  if (
    !str ||
    lower === 'null' ||
    lower === 'undefined' ||
    lower === 'false' ||
    lower === 'none' ||
    lower === 'noclass' ||
    lower === '0'
  ) {
    return null;
  }
  if (/^-?\d+$/.test(str) && Number(str) <= 0) {
    return null;
  }
  return str;
}

function extractUserFromPayload(payload) {
  if (!payload || typeof payload !== 'object') return null;
  const src = (payload.user && typeof payload.user === 'object') ? payload.user : payload;
  const displayName = String(src.displayName || src.username || src.name || '').trim();
  if (!displayName) return null;

  const rawId = src.id != null ? src.id : (src.uid != null ? src.uid : src.sub);
  const formbarId = rawId != null && Number.isFinite(Number(rawId)) ? Number(rawId) : null;
  const permissions = Number.isFinite(Number(src.permissions)) ? Number(src.permissions) : 0;
  const activeClass = normalizeActiveClass(
    src.activeClass ??
      src.currentClass ??
      src.currentClassId ??
      src.classId ??
      payload.activeClass ??
      payload.currentClass ??
      payload.currentClassId ??
      payload.classId
  );
  const rawRefresh = src.refreshToken ?? payload.refreshToken;
  const refreshToken = typeof rawRefresh === 'string' && rawRefresh.trim() ? rawRefresh.trim() : null;

  return {
    displayName,
    formbarId,
    permissions,
    activeClass,
    refreshToken,
  };
}

/**
 * Verifies a Formbar OAuth JWT cryptographically if FORMBAR_JWT_SECRET (or JWT_SECRET)
 * is configured; otherwise decodes the Formbar OAuth JWT payload.
 *
 * Returns { ok: true, user: { displayName, formbarId, permissions } } or { ok: false, error }.
 */
async function verifyFormbarToken(rawToken, { secret = config.formbarJwtSecret } = {}) {
  if (typeof rawToken !== 'string') {
    return { ok: false, error: 'Missing token' };
  }
  const token = rawToken.trim();
  if (!token || token.length > 4096) {
    return { ok: false, error: 'Invalid token format' };
  }

  let decoded;
  if (secret) {
    try {
      decoded = jwt.verify(token, secret);
    } catch (err) {
      return { ok: false, error: `JWT verification failed: ${err.message}` };
    }
  } else {
    decoded = jwt.decode(token);
  }

  const user = extractUserFromPayload(decoded);
  if (!user) {
    return { ok: false, error: 'JWT payload is missing user identity' };
  }
  return { ok: true, user };
}

/**
 * Queries Formbar's OAuth refresh flow to get the user's live activeClass at this moment.
 * Formbar's GET /oauth?redirectURL=...&refreshToken=... calls createUserData() which reads
 * live in-memory classInformation.users[email].activeClass and redirects with a fresh JWT.
 */
async function fetchLiveFormbarActiveClass(
  refreshToken,
  { authUrl = config.authUrl, loginRedirectUrl = config.loginRedirectUrl, secret = config.formbarJwtSecret } = {}
) {
  const tokenStr = typeof refreshToken === 'string' ? refreshToken.trim() : '';
  if (!tokenStr) {
    return {
      ok: false,
      error: 'Class info missing from your session. Please log out and sign back in through Formbar.',
    };
  }

  const refreshUrl =
    `${authUrl}/oauth?redirectURL=${encodeURIComponent(loginRedirectUrl)}&refreshToken=${encodeURIComponent(tokenStr)}`;

  let resp;
  try {
    resp = await fetch(refreshUrl, {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(5000),
    });
  } catch (err) {
    return {
      ok: false,
      networkError: true,
      error: 'Could not reach Formbar to verify your current class. Please try again.',
    };
  }

  const location = resp.headers.get('location') || '';
  if (!location) {
    return {
      ok: false,
      error: 'Your Formbar session could not be refreshed. Please log out and sign back in through Formbar.',
    };
  }

  let freshToken = null;
  try {
    const parsed = new URL(location, authUrl);
    freshToken = parsed.searchParams.get('token');
  } catch {
    freshToken = null;
  }

  if (!freshToken) {
    return {
      ok: false,
      error: 'Your Formbar session expired. Please log out and sign back in through Formbar.',
    };
  }

  const verification = await verifyFormbarToken(freshToken, { secret });
  if (!verification.ok) {
    return {
      ok: false,
      error: 'Could not verify your Formbar class session. Please log out and sign back in.',
    };
  }

  return {
    ok: true,
    activeClass: verification.user.activeClass,
    refreshToken: verification.user.refreshToken || tokenStr,
  };
}

// ---------------------------------------------------------------------------
// Formbar REST API Helpers (API key owner, class ownership & user membership)
// ---------------------------------------------------------------------------

function unwrapFormbarPayload(json) {
  if (json && typeof json === 'object' && json.data && typeof json.data === 'object') {
    return json.data;
  }
  return json;
}

async function fetchFormbarApiJson(
  endpointPath,
  { authUrl = config.authUrl, apiKey = config.apiKey, timeoutMs = 5000 } = {}
) {
  const key = String(apiKey || '').trim();
  if (!key || key === 'change-me') {
    return {
      ok: false,
      status: 503,
      error: 'Formbar API_KEY is not configured on the Full Send server.',
    };
  }
  const url = `${String(authUrl || '').replace(/\/+$/, '')}${endpointPath}`;
  let resp;
  try {
    resp = await fetch(url, {
      method: 'GET',
      redirect: 'manual',
      headers: {
        API: key,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    return {
      ok: false,
      status: 502,
      networkError: true,
      error: 'Could not reach Formbar API to verify class permissions.',
    };
  }

  let json = null;
  try {
    json = await resp.json();
  } catch {
    json = null;
  }

  if (!resp.ok) {
    const msg = (json && (json.error || json.message)) || `Formbar API returned ${resp.status}`;
    return { ok: false, status: resp.status, error: String(msg), raw: json };
  }

  return {
    ok: true,
    status: resp.status,
    data: unwrapFormbarPayload(json),
    raw: json,
  };
}

let _apiKeyOwnerCache = { fetchedAt: 0, formbarId: null, username: null };
const API_KEY_OWNER_TTL_MS = 5 * 60 * 1000;

/**
 * Resolves the Formbar user ID that owns the server's .env API_KEY via /api/me (legacy)
 * with fallback to /api/user/me and /api/v1/user/me.
 */
async function getApiKeyOwnerFormbarId({ authUrl = config.authUrl, apiKey = config.apiKey, forceRefresh = false } = {}) {
  const now = Date.now();
  if (!forceRefresh && _apiKeyOwnerCache.formbarId != null && now - _apiKeyOwnerCache.fetchedAt < API_KEY_OWNER_TTL_MS) {
    return { ok: true, formbarId: _apiKeyOwnerCache.formbarId, username: _apiKeyOwnerCache.username };
  }

  const endpoints = ['/api/me', '/api/user/me', '/api/v1/user/me'];
  let res = null;
  for (const ep of endpoints) {
    const attempt = await fetchFormbarApiJson(ep, { authUrl, apiKey });
    if (attempt.ok && attempt.data && typeof attempt.data === 'object') {
      res = attempt;
      break;
    }
    res = attempt;
  }

  if (!res || !res.ok) {
    console.warn('[FormbarAuth] Could not identify API_KEY owner:', res ? `${res.status} ${res.error}` : 'no response');
    return { ok: false, formbarId: null, error: (res && res.error) || 'Could not identify server API_KEY owner.' };
  }

  const src = res.data && res.data.user && typeof res.data.user === 'object' ? res.data.user : res.data;
  const rawId = src && (src.id ?? src.uid ?? src.userId ?? src.formbarId);
  const formbarId = rawId != null && Number.isFinite(Number(rawId)) ? Number(rawId) : null;
  if (formbarId == null) {
    console.warn('[FormbarAuth] /api/me response missing user ID; keys:', Object.keys(src || {}));
    return { ok: false, formbarId: null, error: 'Formbar /api/me response did not include a user ID.' };
  }
  const username = String(src.displayName || src.username || src.name || '').trim() || null;
  _apiKeyOwnerCache = { fetchedAt: now, formbarId, username };
  return { ok: true, formbarId, username };
}

async function isApiKeyOwner(formbarId, options = {}) {
  if (formbarId == null || !Number.isFinite(Number(formbarId))) return false;
  const owner = await getApiKeyOwnerFormbarId(options);
  if (!owner.ok || owner.formbarId == null) return false;
  return Number(owner.formbarId) === Number(formbarId);
}

/**
 * Queries Formbar for a specific user's currently active class ID.
 */
async function fetchUserActiveClass(targetFormbarId, options = {}) {
  const uid = Number(targetFormbarId);
  if (!Number.isInteger(uid) || uid <= 0) {
    return { ok: false, activeClass: null, error: 'Invalid Formbar user ID.' };
  }

  const classRes = await fetchFormbarApiJson(`/api/user/${encodeURIComponent(uid)}/class`, options);
  if (classRes.ok && classRes.data != null) {
    const d = classRes.data;
    const rawClass =
      d && typeof d === 'object'
        ? (d.activeClass ?? d.classId ?? d.currentClass ?? d.currentClassId ?? (d.class && d.class.id) ?? d.id)
        : d;
    const norm = normalizeActiveClass(rawClass);
    if (norm) {
      return { ok: true, activeClass: norm };
    }
  }

  // Fallback to /api/user/{id} (handles Formbar versions where /class is unavailable, returns 404/non-200, or returns empty)
  const userRes = await fetchFormbarApiJson(`/api/user/${encodeURIComponent(uid)}`, options);
  if (userRes.ok && userRes.data && typeof userRes.data === 'object') {
    const u = userRes.data.user && typeof userRes.data.user === 'object'
      ? userRes.data.user
      : userRes.data;
    const rawClass = u.activeClass ?? u.currentClass ?? u.currentClassId ?? u.classId ?? (u.class && u.class.id);
    return { ok: true, activeClass: normalizeActiveClass(rawClass) };
  }

  if (classRes.ok || classRes.status === 404 || userRes.status === 404) {
    return { ok: true, activeClass: null };
  }

  console.warn(
    `[FormbarAuth] fetchUserActiveClass(${uid}) failed: /class=${classRes.status} (${classRes.error}), /user=${userRes.status} (${userRes.error})`
  );
  return { ok: false, activeClass: null, error: userRes.error || classRes.error || 'Could not look up user active class in Formbar.' };
}

function hasTeacherRoleTag(entry) {
  if (!entry || typeof entry !== 'object') return false;
  const checkRole = (r) => {
    if (!r) return false;
    const name = typeof r === 'string' ? r : (r.name || r.role || r.key || '');
    const lower = String(name).toLowerCase();
    return lower === 'teacher' || lower === 'owner' || lower === 'manager' || lower === 'admin';
  };
  if (checkRole(entry.role) || checkRole(entry.classRole)) return true;
  if (Array.isArray(entry.roles) && entry.roles.some(checkRole)) return true;
  if (Array.isArray(entry.classRoles) && entry.classRoles.some(checkRole)) return true;
  if (entry.isTeacher === true || entry.isOwner === true) return true;
  return false;
}

function extractEntryId(entry) {
  if (entry == null) return null;
  if (typeof entry === 'number' || typeof entry === 'string') {
    const n = Number(entry);
    return Number.isFinite(n) ? n : null;
  }
  if (typeof entry === 'object') {
    const raw = entry.id ?? entry.userId ?? entry.user_id ?? entry.uid ?? entry.formbarId;
    const n = Number(raw);
    return raw != null && Number.isFinite(n) ? n : null;
  }
  return null;
}

/**
 * Checks via Formbar REST API whether `teacherFormbarId` owns or is a teacher in `classId`.
 * Returns { ok, isOwner, isTeacherInClass, className, error }.
 */
async function verifyTeacherInClass(teacherFormbarId, classId, options = {}) {
  const tid = Number(teacherFormbarId);
  const normClass = normalizeActiveClass(classId);
  if (!Number.isInteger(tid) || tid <= 0 || !normClass) {
    return { ok: true, isOwner: false, isTeacherInClass: false, className: null };
  }

  let isOwner = false;
  let isTeacherInClass = false;
  let className = null;
  let anySuccess = false;
  let lastError = null;

  // 1. Inspect class snapshot (/api/class/{id})
  const clsRes = await fetchFormbarApiJson(`/api/class/${encodeURIComponent(normClass)}`, options);
  if (clsRes.ok && clsRes.data && typeof clsRes.data === 'object') {
    anySuccess = true;
    const cls = clsRes.data.class && typeof clsRes.data.class === 'object' ? clsRes.data.class : clsRes.data;
    className = typeof cls.name === 'string' ? cls.name : (typeof cls.className === 'string' ? cls.className : null);

    const ownerId = extractEntryId(cls.owner ?? cls.ownerId ?? cls.owner_id ?? cls.teacher ?? cls.teacherId ?? cls.teacher_id);
    if (ownerId != null && ownerId === tid) {
      isOwner = true;
      isTeacherInClass = true;
    }

    if (!isTeacherInClass && Array.isArray(cls.teachers)) {
      if (cls.teachers.some((t) => extractEntryId(t) === tid)) {
        isTeacherInClass = true;
      }
    }

    const memberSource = cls.students && typeof cls.students === 'object'
      ? cls.students
      : (cls.users && typeof cls.users === 'object' ? cls.users : null);
    if (!isTeacherInClass && memberSource) {
      const studentEntries = Array.isArray(memberSource) ? memberSource : Object.values(memberSource);
      for (const st of studentEntries) {
        if (!st || typeof st !== 'object') continue;
        if (extractEntryId(st) !== tid) continue;
        const clsPerm = st.classPermissions ?? st.class_permissions;
        if (
          hasTeacherRoleTag(st) ||
          (clsPerm != null && Number.isFinite(Number(clsPerm)) && Number(clsPerm) >= 4) ||
          (clsPerm == null && st.permissions != null && Number.isFinite(Number(st.permissions)) && Number(st.permissions) >= 4)
        ) {
          isTeacherInClass = true;
        }
        break;
      }
    }
  } else if (!clsRes.ok) {
    lastError = clsRes.error;
  }

  // 2. Fallback/supplement: check /api/user/{id}/ownedClasses (legacy) and /api/user/{id}/classes
  if (!isTeacherInClass) {
    let classesRes = await fetchFormbarApiJson(`/api/user/${encodeURIComponent(tid)}/ownedClasses`, options);
    if (!classesRes.ok) {
      classesRes = await fetchFormbarApiJson(`/api/user/${encodeURIComponent(tid)}/classes`, options);
    }
    if (classesRes.ok && classesRes.data) {
      anySuccess = true;
      const d = classesRes.data;
      const ownedLists = [];
      const enrolledLists = [];
      if (Array.isArray(d)) {
        ownedLists.push(d);
      } else if (typeof d === 'object') {
        if (Array.isArray(d.owned)) ownedLists.push(d.owned);
        if (Array.isArray(d.ownedClasses)) ownedLists.push(d.ownedClasses);
        if (Array.isArray(d.classes)) enrolledLists.push(d.classes);
        if (Array.isArray(d.enrolled)) enrolledLists.push(d.enrolled);
        if (Array.isArray(d.enrolledClasses)) enrolledLists.push(d.enrolledClasses);
      }

      for (const list of ownedLists) {
        for (const item of list) {
          const cid = normalizeActiveClass(typeof item === 'object' ? (item.id ?? item.classId ?? item.key) : item);
          if (cid !== normClass) continue;
          const itemOwner = typeof item === 'object' ? extractEntryId(item.owner ?? item.ownerId ?? item.owner_id) : null;
          if (itemOwner == null || itemOwner === tid || item.isOwner === true) {
            isOwner = true;
            isTeacherInClass = true;
          } else if (
            hasTeacherRoleTag(item) ||
            Number(item.classPermissions ?? item.class_permissions ?? 0) >= 4
          ) {
            isTeacherInClass = true;
          }
        }
      }

      if (!isTeacherInClass) {
        for (const list of enrolledLists) {
          for (const item of list) {
            if (!item || typeof item !== 'object') continue;
            const cid = normalizeActiveClass(item.id ?? item.classId ?? item.key);
            if (cid !== normClass) continue;
            const itemOwner = extractEntryId(item.owner ?? item.ownerId ?? item.owner_id);
            if (itemOwner != null && itemOwner === tid) {
              isOwner = true;
              isTeacherInClass = true;
            } else if (
              hasTeacherRoleTag(item) ||
              Number(item.classPermissions ?? item.class_permissions ?? 0) >= 4
            ) {
              isTeacherInClass = true;
            }
          }
        }
      }
    } else if (!classesRes.ok && !lastError) {
      lastError = classesRes.error;
    }
  }

  if (!anySuccess) {
    return {
      ok: false,
      isOwner: false,
      isTeacherInClass: false,
      className: null,
      error: lastError || 'Could not verify class ownership with Formbar.',
    };
  }

  return { ok: true, isOwner, isTeacherInClass, className };
}

module.exports = {
  verifyFormbarToken,
  extractUserFromPayload,
  normalizeActiveClass,
  fetchLiveFormbarActiveClass,
  getApiKeyOwnerFormbarId,
  isApiKeyOwner,
  fetchUserActiveClass,
  verifyTeacherInClass,
};
