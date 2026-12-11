// Server-Authoritative Formbar Digipog Reward Service
// Persists pending rewards atomically alongside settlement receipts, then
// dispatches POST /api/v1/digipogs/award outside the DB transaction with
// duplicate prevention and conservative ambiguity handling.

import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const config = require('../lib/config');
const { getApiKeyOwnerFormbarId } = require('../lib/formbar-auth');

export const DIGIPOG_STATUS = Object.freeze({
  PENDING: 'PENDING',
  DISPATCHING: 'DISPATCHING',
  AWARDED: 'AWARDED',
  FAILED_RETRYABLE: 'FAILED_RETRYABLE',
  FAILED_PERMANENT: 'FAILED_PERMANENT',
  AMBIGUOUS: 'AMBIGUOUS',
});

function sanitizeErrorMessage(raw, secretToRedact = '') {
  let msg = String(raw || '').trim().slice(0, 300);
  const secret = String(secretToRedact || '').trim();
  if (secret && secret.length >= 4 && msg.includes(secret)) {
    msg = msg.split(secret).join('[REDACTED]');
  }
  return msg;
}

function defaultLog(event, fields = {}) {
  if (process.env.SILENCE_DIGIPOG_LOGS === '1') return;
  const payload = {
    ts: new Date().toISOString(),
    event,
    ...fields,
  };
  try {
    console.log(`[DigipogReward] ${JSON.stringify(payload)}`);
  } catch {
    // ignore logging failure
  }
}

/**
 * Calculates the additional digipog reward for a verified cash payout.
 * Returns 0 when disabled (rewardPercent <= 0) or payout <= 0.
 */
export function calculateDigipogReward(payout, rewardPercent = config.digipogRewardPercent) {
  const p = Number(payout);
  const pct = Number(rewardPercent);
  if (!Number.isFinite(p) || p <= 0 || !Number.isFinite(pct) || pct <= 0) {
    return 0;
  }
  return Math.floor((p * pct) / 100);
}

/**
 * Maps an internal DB reward row to a client-safe summary distinguishing
 * confirmed awards ('AWARDED') from unconfirmed/pending rewards ('PENDING').
 */
export function toClientRewardSummary(row) {
  if (!row) return null;
  const amount = Number(row.amount) || 0;
  if (amount <= 0) return null;
  return {
    receiptId: row.receipt_id,
    amount,
    status: row.status === DIGIPOG_STATUS.AWARDED ? DIGIPOG_STATUS.AWARDED : DIGIPOG_STATUS.PENDING,
  };
}

/**
 * Enqueues a PENDING digipog reward inside the caller's active SQLite transaction.
 * Uses INSERT OR IGNORE with UNIQUE constraints on receipt_id and (user_id, mode, race_id, round)
 * so repeated/recovered settlements can never create duplicate reward rows.
 */
export async function enqueueDigipogRewardUnlocked(
  db,
  {
    userId,
    mode,
    raceId,
    round = 0,
    receiptId,
    payout,
    rewardPercent = config.digipogRewardPercent,
    logFn = defaultLog,
  }
) {
  const pct = Number(rewardPercent);
  const amount = calculateDigipogReward(payout, pct);
  if (amount <= 0) return null;

  const userRow = await db.get('SELECT formbar_id FROM users WHERE id = ?', [userId]);
  const rawFormbarId = userRow ? userRow.formbar_id : null;
  const recipientFormbarId =
    rawFormbarId != null && Number.isFinite(Number(rawFormbarId)) ? Number(rawFormbarId) : null;

  if (!recipientFormbarId || recipientFormbarId <= 0) {
    logFn('digipog.skip', {
      receiptId,
      userId,
      mode,
      raceId,
      round,
      payout: Number(payout) || 0,
      amount,
      reason: 'MISSING_FORMBAR_ID',
    });
    return null;
  }

  await db.run(
    `INSERT OR IGNORE INTO digipog_rewards
       (receipt_id, user_id, recipient_formbar_id, mode, race_id, round, payout, reward_percent, amount, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING')`,
    [
      receiptId,
      userId,
      recipientFormbarId,
      mode,
      raceId,
      Number(round) || 0,
      Math.round(Number(payout) || 0),
      pct,
      amount,
    ]
  );

  const row = await db.get(
    `SELECT receipt_id, amount, status
     FROM digipog_rewards
     WHERE receipt_id = ?`,
    [receiptId]
  );

  return toClientRewardSummary(row);
}

/**
 * Reads the latest client-safe reward status for a settlement receipt.
 */
export async function getDigipogRewardStatus(
  db,
  { receiptId = null, userId = null, mode = null, raceId = null, round = 0 } = {}
) {
  if (!db || typeof db.get !== 'function') return null;
  try {
    let row = null;
    if (receiptId) {
      row = await db.get(
        `SELECT receipt_id, amount, status
         FROM digipog_rewards
         WHERE receipt_id = ?`,
        [receiptId]
      );
    } else if (userId != null && raceId) {
      if (mode) {
        row = await db.get(
          `SELECT receipt_id, amount, status
           FROM digipog_rewards
           WHERE user_id = ? AND mode = ? AND race_id = ? AND round = ?`,
          [userId, mode, raceId, Number(round) || 0]
        );
      } else {
        row = await db.get(
          `SELECT receipt_id, amount, status
           FROM digipog_rewards
           WHERE user_id = ? AND race_id = ? AND round = ?
           ORDER BY id DESC LIMIT 1`,
          [userId, raceId, Number(round) || 0]
        );
      }
    }
    return toClientRewardSummary(row);
  } catch {
    return null;
  }
}

/**
 * Dispatches a single PENDING digipog reward to Formbar outside of any DB transaction.
 * Atomically claims the row (PENDING -> DISPATCHING) so concurrent callers or retries
 * can never double-send. Never throws to callers so Formbar downtime never disrupts
 * race completion or cash payouts.
 */
export async function dispatchDigipogReward(
  db,
  receiptId,
  {
    fetchImpl = globalThis.fetch,
    getApiKeyOwner = getApiKeyOwnerFormbarId,
    formbarApiBase = config.formbarApiBase,
    // Legacy alias kept for older callers/tests.
    authUrl = null,
    apiKey = config.apiKey,
    timeoutMs = 5000,
    logFn = defaultLog,
  } = {}
) {
  if (!receiptId || !db) return null;

  try {
    // Atomic claim: only one caller transitions PENDING -> DISPATCHING.
    const claim = await db.run(
      `UPDATE digipog_rewards
       SET status = 'DISPATCHING',
           attempts = attempts + 1,
           updated_at = CURRENT_TIMESTAMP
       WHERE receipt_id = ? AND status = 'PENDING'`,
      [receiptId]
    );

    if (!claim || claim.changes !== 1) {
      const existing = await db.get(
        `SELECT receipt_id, amount, status FROM digipog_rewards WHERE receipt_id = ?`,
        [receiptId]
      );
      return toClientRewardSummary(existing);
    }

    const row = await db.get(
      `SELECT * FROM digipog_rewards WHERE receipt_id = ?`,
      [receiptId]
    );
    if (!row) return null;

    const key = String(apiKey || '').trim();
    if (!key || key === 'change-me') {
      const errMsg = 'Formbar API_KEY is not configured';
      await db.run(
        `UPDATE digipog_rewards
         SET status = 'PENDING',
             last_error = ?,
             updated_at = CURRENT_TIMESTAMP
         WHERE receipt_id = ? AND status = 'DISPATCHING'`,
        [errMsg, receiptId]
      );
      logFn('digipog.deferred', {
        receiptId,
        userId: row.user_id,
        recipientFormbarId: row.recipient_formbar_id,
        mode: row.mode,
        raceId: row.race_id,
        round: row.round,
        amount: row.amount,
        status: DIGIPOG_STATUS.PENDING,
        error: errMsg,
      });
      return toClientRewardSummary({ ...row, status: DIGIPOG_STATUS.PENDING });
    }

    const owner = await getApiKeyOwner({ apiKey: key });
    const fromFormbarId =
      owner && owner.ok && owner.formbarId != null && Number.isFinite(Number(owner.formbarId))
        ? Number(owner.formbarId)
        : null;

    if (!fromFormbarId || fromFormbarId <= 0) {
      const errMsg = sanitizeErrorMessage(
        (owner && owner.error) || 'Could not resolve API_KEY owner Formbar user ID',
        key
      );
      // Safe to return to PENDING because POST /api/v1/digipogs/award was never sent.
      await db.run(
        `UPDATE digipog_rewards
         SET status = 'PENDING',
             last_error = ?,
             updated_at = CURRENT_TIMESTAMP
         WHERE receipt_id = ? AND status = 'DISPATCHING'`,
        [errMsg, receiptId]
      );
      logFn('digipog.deferred', {
        receiptId,
        userId: row.user_id,
        recipientFormbarId: row.recipient_formbar_id,
        mode: row.mode,
        raceId: row.race_id,
        round: row.round,
        amount: row.amount,
        status: DIGIPOG_STATUS.PENDING,
        error: errMsg,
      });
      return toClientRewardSummary({ ...row, status: DIGIPOG_STATUS.PENDING });
    }

    const apiBase = String(formbarApiBase || '').replace(/\/+$/, '')
      || (authUrl
        ? (/\/api\/v1$/i.test(String(authUrl).replace(/\/+$/, ''))
          ? String(authUrl).replace(/\/+$/, '')
          : `${String(authUrl).replace(/\/+$/, '')}/api/v1`)
        : '');
    const endpoint = `${apiBase}/digipogs/award`;
    logFn('digipog.attempt', {
      receiptId,
      userId: row.user_id,
      fromFormbarId,
      recipientFormbarId: row.recipient_formbar_id,
      mode: row.mode,
      raceId: row.race_id,
      round: row.round,
      amount: row.amount,
      attempt: row.attempts,
    });

    let resp;
    try {
      resp = await fetchImpl(endpoint, {
        method: 'POST',
        redirect: 'manual',
        headers: {
          // Single casing only — Node fetch joins API+api into "key, key".
          api: key,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          from: fromFormbarId,
          to: Number(row.recipient_formbar_id),
          amount: Number(row.amount),
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      // Request may have reached Formbar before timeout/reset; mark AMBIGUOUS and do not blindly retry.
      const errMsg = sanitizeErrorMessage(err?.message || String(err), key);
      await db.run(
        `UPDATE digipog_rewards
         SET status = 'AMBIGUOUS',
             last_http_status = NULL,
             last_error = ?,
             updated_at = CURRENT_TIMESTAMP
         WHERE receipt_id = ? AND status = 'DISPATCHING'`,
        [errMsg, receiptId]
      );
      logFn('digipog.ambiguous', {
        receiptId,
        userId: row.user_id,
        recipientFormbarId: row.recipient_formbar_id,
        mode: row.mode,
        raceId: row.race_id,
        round: row.round,
        amount: row.amount,
        status: DIGIPOG_STATUS.AMBIGUOUS,
        error: errMsg,
      });
      return toClientRewardSummary({ ...row, status: DIGIPOG_STATUS.AMBIGUOUS });
    }

    let json = null;
    try {
      json = await resp.json();
    } catch {
      json = null;
    }

    if (resp.status === 200 && json && json.success === true) {
      await db.run(
        `UPDATE digipog_rewards
         SET status = 'AWARDED',
             last_http_status = 200,
             last_error = NULL,
             awarded_at = CURRENT_TIMESTAMP,
             updated_at = CURRENT_TIMESTAMP
         WHERE receipt_id = ? AND status = 'DISPATCHING'`,
        [receiptId]
      );
      logFn('digipog.awarded', {
        receiptId,
        userId: row.user_id,
        recipientFormbarId: row.recipient_formbar_id,
        mode: row.mode,
        raceId: row.race_id,
        round: row.round,
        amount: row.amount,
        status: DIGIPOG_STATUS.AWARDED,
        httpStatus: 200,
      });
      return toClientRewardSummary({ ...row, status: DIGIPOG_STATUS.AWARDED });
    }

    const rawErr =
      (json && (json.error || json.message)) ||
      `Formbar returned HTTP ${resp.status}`;
    const errMsg = sanitizeErrorMessage(rawErr, key);

    if (resp.status >= 400 && resp.status < 500) {
      const nextStatus =
        resp.status === 401 || resp.status === 403 || resp.status === 429
          ? DIGIPOG_STATUS.FAILED_RETRYABLE
          : DIGIPOG_STATUS.FAILED_PERMANENT;
      await db.run(
        `UPDATE digipog_rewards
         SET status = ?,
             last_http_status = ?,
             last_error = ?,
             updated_at = CURRENT_TIMESTAMP
         WHERE receipt_id = ? AND status = 'DISPATCHING'`,
        [nextStatus, resp.status, errMsg, receiptId]
      );
      logFn('digipog.rejected', {
        receiptId,
        userId: row.user_id,
        recipientFormbarId: row.recipient_formbar_id,
        mode: row.mode,
        raceId: row.race_id,
        round: row.round,
        amount: row.amount,
        status: nextStatus,
        httpStatus: resp.status,
        error: errMsg,
      });
      return toClientRewardSummary({ ...row, status: nextStatus });
    }

    // 5xx or unexpected non-4xx response is ambiguous because Formbar may have already credited digipogs.
    await db.run(
      `UPDATE digipog_rewards
       SET status = 'AMBIGUOUS',
           last_http_status = ?,
           last_error = ?,
           updated_at = CURRENT_TIMESTAMP
       WHERE receipt_id = ? AND status = 'DISPATCHING'`,
      [resp.status, errMsg, receiptId]
    );
    logFn('digipog.ambiguous', {
      receiptId,
      userId: row.user_id,
      recipientFormbarId: row.recipient_formbar_id,
      mode: row.mode,
      raceId: row.race_id,
      round: row.round,
      amount: row.amount,
      status: DIGIPOG_STATUS.AMBIGUOUS,
      httpStatus: resp.status,
      error: errMsg,
    });
    return toClientRewardSummary({ ...row, status: DIGIPOG_STATUS.AMBIGUOUS });
  } catch (err) {
    const errMsg = sanitizeErrorMessage(err?.message || String(err), apiKey);
    logFn('digipog.error', {
      receiptId,
      error: errMsg,
    });
    return getDigipogRewardStatus(db, { receiptId });
  }
}

/**
 * Startup recovery helper: dispatches rows still strictly in PENDING state
 * (persisted before a crash prior to any HTTP call) and logs a warning for
 * any stale DISPATCHING or AMBIGUOUS rows without blindly re-sending them.
 */
export async function flushPendingDigipogRewards(db, deps = {}) {
  if (!db || typeof db.all !== 'function') return { dispatched: 0, ambiguous: 0 };
  const logFn = deps.logFn || defaultLog;

  let dispatched = 0;
  try {
    const pendingRows = await db.all(
      `SELECT receipt_id FROM digipog_rewards WHERE status = 'PENDING' ORDER BY id ASC LIMIT 50`
    );
    for (const row of pendingRows) {
      await dispatchDigipogReward(db, row.receipt_id, deps);
      dispatched += 1;
    }

    const ambiguousRows = await db.all(
      `SELECT receipt_id, status, amount, user_id
       FROM digipog_rewards
       WHERE status IN ('DISPATCHING', 'AMBIGUOUS')
       ORDER BY id ASC LIMIT 50`
    );
    if (ambiguousRows.length > 0) {
      logFn('digipog.ambiguous_on_startup', {
        count: ambiguousRows.length,
        receiptIds: ambiguousRows.map((r) => r.receipt_id),
      });
    }
    return { dispatched, ambiguous: ambiguousRows.length };
  } catch (err) {
    logFn('digipog.flush_error', {
      error: sanitizeErrorMessage(err?.message || String(err), deps.apiKey || config.apiKey),
    });
    return { dispatched, ambiguous: 0 };
  }
}
