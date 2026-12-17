// Formbar 3 OAuth JWT verifier + REST helpers.
// Login tokens are verified with Bearer GET /api/v1/user/me (never jwt.decode alone).
// Server-side admin/class calls use the Formbar user API_KEY against FORMBAR_API_URL.

const config = require('./config');
const { getFormbarApiBase, formbarFetch } = require('./formbar-http');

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

function unwrapFormbarUser(payload) {
  if (!payload || typeof payload !== 'object') return null;
  if (payload.user && typeof payload.user === 'object') return payload.user;
  if (payload.data && typeof payload.data === 'object') {
    if (payload.data.user && typeof payload.data.user === 'object') return payload.data.user;
    return payload.data;
  }
  return payload;
}

function extractUserFromPayload(payload) {
  const src = unwrapFormbarUser(payload);
  if (!src || typeof src !== 'object') return null;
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
      (payload && payload.activeClass) ??
      (payload && payload.currentClass) ??
      (payload && payload.currentClassId) ??
      (payload && payload.classId)
  );
  const rawRefresh = src.refreshToken ?? (payload && payload.refreshToken);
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
 * Verify an OAuth redirect JWT via Formbar API Bearer /user/me.
 * Returns { ok: true, user } or { ok: false, error }.
 *
 * @param {string} rawToken
 * @param {{ fetchImpl?: typeof fetch, apiBase?: string }} [options]
 */
async function verifyFormbarToken(rawToken, { fetchImpl, apiBase } = {}) {
  if (typeof rawToken !== 'string') {
    return { ok: false, error: 'Missing token' };
  }
  const token = rawToken.trim();
  if (!token || token.length > 8192) {
    return { ok: false, error: 'Invalid token format' };
  }

  const base = apiBase || getFormbarApiBase();
  if (!base) {
    return { ok: false, error: 'Formbar API URL is not configured' };
  }

  const fetchFn = fetchImpl || globalThis.fetch.bind(globalThis);
  let response;
  try {
    // Plain Bearer fetch for login — do not attach API-key / anonymous-client headers.
    response = await fetchFn(`${base}/user/me`, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(8000),
    });
  } catch (err) {
    return {
      ok: false,
      networkError: true,
      error: `Could not reach Formbar to verify login token: ${err.message || err}`,
    };
  }

  if (!response.ok) {
    return { ok: false, error: `JWT verification failed: Formbar /user/me returned ${response.status}` };
  }

  let payload = null;
  try {
    payload = await response.json();
  } catch {
    return { ok: false, error: 'Formbar /user/me returned invalid JSON' };
  }

  if (!payload || payload.success === false) {
    return { ok: false, error: 'Formbar rejected the login token' };
  }

  const user = extractUserFromPayload(payload);
  if (!user || user.formbarId == null) {
    return { ok: false, error: 'JWT payload is missing user identity' };
  }
  return { ok: true, user, formbarToken: token };
}

/**
 * Refresh the user's live activeClass using the stored OAuth JWT (Bearer /user/me).
 * Falls back to API-key class lookup when only formbarId is available.
 */
async function fetchLiveFormbarActiveClass(
  formbarTokenOrRefresh,
  {
    formbarId = null,
    formbarToken = null,
    fetchImpl,
  } = {}
) {
  const bearer =
    (typeof formbarToken === 'string' && formbarToken.trim()) ||
    (typeof formbarTokenOrRefresh === 'string' && formbarTokenOrRefresh.trim()) ||
    '';

  if (bearer) {
    const verification = await verifyFormbarToken(bearer, { fetchImpl });
    if (verification.ok) {
      return {
        ok: true,
        activeClass: verification.user.activeClass,
        formbarToken: bearer,
        refreshToken: verification.user.refreshToken || null,
        permissions: verification.user.permissions,
      };
    }
    // Token may be expired; fall through to API-key class lookup when possible.
  }

  const uid = formbarId != null && Number.isFinite(Number(formbarId)) ? Number(formbarId) : null;
  if (uid != null) {
    const apiRes = await fetchUserActiveClass(uid, { fetchImpl });
    if (apiRes.ok) {
      return {
        ok: true,
        activeClass: apiRes.activeClass,
        formbarToken: bearer || null,
        refreshToken: null,
      };
    }
    return {
      ok: false,
      error: apiRes.error || 'Could not verify your Formbar class session. Please log out and sign back in.',
    };
  }

  return {
    ok: false,
    error: 'Class info missing from your session. Please log out and sign back in through Formbar.',
  };
}

function unwrapFormbarPayload(json) {
  if (json && typeof json === 'object' && json.data && typeof json.data === 'object') {
    return json.data;
  }
  return json;
}

async function fetchFormbarApiJson(
  endpointPath,
  { apiKey = config.apiKey, timeoutMs = 5000, fetchImpl, bearerToken } = {}
) {
  const key = String(apiKey || '').trim();
  if (!bearerToken && (!key || key === 'change-me')) {
    return {
      ok: false,
      status: 503,
      error: 'Formbar API_KEY is not configured on the Full Send server.',
    };
  }

  // Accept legacy absolute paths (/api/v1/..., /api/...) and normalize to /api/v1-relative.
  let pathName = String(endpointPath || '');
  if (pathName.startsWith('/api/v1/')) pathName = pathName.slice('/api/v1'.length);
  else if (pathName.startsWith('/api/')) pathName = pathName.slice('/api'.length);
  if (!pathName.startsWith('/')) pathName = `/${pathName}`;

  let result;
  try {
    result = await formbarFetch(
      pathName,
      { method: 'GET', redirect: 'manual' },
      {
        apiKey: bearerToken ? undefined : key,
        bearerToken: bearerToken || undefined,
        timeoutMs,
        fetchImpl,
      }
    );
  } catch (err) {
    return {
      ok: false,
      status: 502,
      networkError: true,
      error: err.message || 'Could not reach Formbar API to verify class permissions.',
    };
  }

  if (!result.ok) {
    const json = result.payload;
    const msg =
      (json && (json.error?.message || json.error || json.message)) ||
      `Formbar API returned ${result.status}`;
    return { ok: false, status: result.status, error: String(msg), raw: json };
  }

  return {
    ok: true,
    status: result.status,
    data: unwrapFormbarPayload(result.payload),
    raw: result.payload,
  };
}

let _apiKeyOwnerCache = { fetchedAt: 0, formbarId: null, username: null };
const API_KEY_OWNER_TTL_MS = 5 * 60 * 1000;

/**
 * Resolves the Formbar user ID that owns the server's .env API_KEY via /user/me.
 */
async function getApiKeyOwnerFormbarId({ apiKey = config.apiKey, forceRefresh = false, fetchImpl } = {}) {
  const now = Date.now();
  if (!forceRefresh && _apiKeyOwnerCache.formbarId != null && now - _apiKeyOwnerCache.fetchedAt < API_KEY_OWNER_TTL_MS) {
    return { ok: true, formbarId: _apiKeyOwnerCache.formbarId, username: _apiKeyOwnerCache.username };
  }

  const res = await fetchFormbarApiJson('/user/me', { apiKey, fetchImpl });
  if (!res.ok) {
    console.warn('[FormbarAuth] Could not identify API_KEY owner:', `${res.status} ${res.error}`);
    return { ok: false, formbarId: null, error: res.error || 'Could not identify server API_KEY owner.' };
  }

  const src = res.data && res.data.user && typeof res.data.user === 'object' ? res.data.user : res.data;
  const rawId = src && (src.id ?? src.uid ?? src.userId ?? src.formbarId);
  const formbarId = rawId != null && Number.isFinite(Number(rawId)) ? Number(rawId) : null;
  if (formbarId == null) {
    console.warn('[FormbarAuth] /user/me response missing user ID; keys:', Object.keys(src || {}));
    return { ok: false, formbarId: null, error: 'Formbar /user/me response did not include a user ID.' };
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

  const classRes = await fetchFormbarApiJson(`/user/${encodeURIComponent(uid)}/class`, options);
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

  // Fallback to /user/{id}
  const userRes = await fetchFormbarApiJson(`/user/${encodeURIComponent(uid)}`, options);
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
 * Look up a Formbar class display name by id via GET /class/:id.
 * Returns { ok, classId, className, error }.
 */
async function fetchFormbarClassName(classId, options = {}) {
  const normClass = normalizeActiveClass(classId);
  if (!normClass) {
    return { ok: true, classId: null, className: null };
  }
  const clsRes = await fetchFormbarApiJson(`/class/${encodeURIComponent(normClass)}`, options);
  if (!clsRes.ok || !clsRes.data || typeof clsRes.data !== 'object') {
    return {
      ok: false,
      classId: normClass,
      className: null,
      error: (clsRes && clsRes.error) || 'Could not load Formbar class.',
    };
  }
  const cls = clsRes.data.class && typeof clsRes.data.class === 'object' ? clsRes.data.class : clsRes.data;
  const className = typeof cls.name === 'string'
    ? cls.name.trim()
    : (typeof cls.className === 'string' ? cls.className.trim() : null);
  return {
    ok: true,
    classId: normClass,
    className: className || null,
  };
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

  const clsRes = await fetchFormbarApiJson(`/class/${encodeURIComponent(normClass)}`, options);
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

  if (!isTeacherInClass) {
    const classesRes = await fetchFormbarApiJson(`/user/${encodeURIComponent(tid)}/classes`, options);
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
        // Formbar 3 often returns a flat classes array on data itself via unwrap.
        if (!Array.isArray(d.classes) && Array.isArray(d.data)) enrolledLists.push(d.data);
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
              Number(item.classPermissions ?? item.class_permissions ?? 0) >= 4 ||
              item.isOwner === true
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
  fetchFormbarClassName,
  verifyTeacherInClass,
  fetchFormbarApiJson,
};
