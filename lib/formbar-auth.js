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

module.exports = {
  verifyFormbarToken,
  extractUserFromPayload,
  normalizeActiveClass,
  fetchLiveFormbarActiveClass,
};
