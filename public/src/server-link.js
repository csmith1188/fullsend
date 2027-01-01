// Is the game server there? Every move between places asks it first, and nothing in the career
// carries on without an answer.
// - request(fn): run a server call; while the server is away, wait and retry it.
// - check(): one quick ping, when something hints that the connection dropped.
// Losing the server starts a countdown (`waiting`). It ends with the server back, or with
// onLost(reason) and every waiting request rejected with ServerLinkLostError.
// No DOM, so tools/test-server-link.mjs runs it in Node.

export const RECONNECT_GRACE_MS = 30000;
export const RECONNECT_RETRY_MS = 2000;
/** Waking up this long after the deadline means the computer slept: start the countdown again. */
const OVERSLEPT_MS = 5000;

export class ServerLinkLostError extends Error {
  constructor(reason) {
    super('Lost connection to the server.');
    this.name = 'ServerLinkLostError';
    this.reason = reason;
  }
}

/** No answer, a timeout, or the server failing: try again. A refusal (4xx) is an answer. */
export function isConnectionError(err) {
  const status = Number(err && err.status) || 0;
  return status === 0 || status >= 500;
}

export class ServerLink {
  constructor({
    ping,
    onChange = () => {},
    onLost = () => {},
    isActive = () => true,
    graceMs = RECONNECT_GRACE_MS,
    retryMs = RECONNECT_RETRY_MS,
    now = () => Date.now(),
  }) {
    Object.assign(this, { ping, onChange, onLost, isActive, graceMs, retryMs, now });
    this.waiting = false;
    this.deadline = 0;
    // Goes up each time the link is lost, so calls started before that never resume the game.
    this.epoch = 0;
    this._lostReason = null;
    this._waiters = [];
    this._checking = null;
    this._retryTimer = null;
    this._deadlineTimer = null;
  }

  secondsLeft() {
    return this.waiting ? Math.max(0, Math.ceil((this.deadline - this.now()) / 1000)) : 0;
  }

  /** Ping once. Resolves true when the server answered and the player is still signed in. */
  check() {
    if (!this.isActive()) return Promise.resolve(true);
    if (!this._checking) {
      const epoch = this.epoch;
      this._checking = Promise.resolve()
        .then(() => this.ping())
        .then(() => {
          if (epoch === this.epoch) this._recover();
          return true;
        }, (err) => {
          if (epoch === this.epoch && this.isActive()) this._fail(err);
          return false;
        })
        .finally(() => { this._checking = null; });
    }
    return this._checking;
  }

  /** Run `fn` (safe to repeat), retrying it until the server answers or the countdown runs out. */
  async request(fn) {
    const epoch = this.epoch;
    let since = null;
    for (;;) {
      if (this.waiting) await new Promise((resolve, reject) => this._waiters.push({ resolve, reject }));
      let err = null;
      let result;
      try {
        result = await fn();
      } catch (e) {
        err = e;
      }
      if (epoch !== this.epoch) throw new ServerLinkLostError(this._lostReason);
      if (!err) return result;
      if (err.status !== 401 && !isConnectionError(err)) throw err;
      // A server that answers pings but keeps failing this call runs out of time as well.
      if (since == null) since = this.now();
      this._fail(err, since);
      if (epoch !== this.epoch) throw new ServerLinkLostError(this._lostReason);
    }
  }

  _fail(err, since = this.now()) {
    if (err && err.status === 401) {
      this.lose('session');
      return;
    }
    if (this.waiting) return;
    if (this.now() - since >= this.graceMs) {
      this.lose('timeout');
      return;
    }
    this.waiting = true;
    this._startCountdown(since + this.graceMs);
    this._scheduleRetry();
    this.onChange(true);
  }

  _startCountdown(deadline) {
    this.deadline = deadline;
    clearTimeout(this._deadlineTimer);
    this._deadlineTimer = setTimeout(() => {
      if (this.now() - this.deadline > OVERSLEPT_MS) this._startCountdown(this.now() + this.graceMs);
      else this.lose('timeout');
    }, Math.max(0, deadline - this.now()));
  }

  _scheduleRetry() {
    clearTimeout(this._retryTimer);
    this._retryTimer = setTimeout(async () => {
      await this.check();
      if (this.waiting) this._scheduleRetry();
    }, this.retryMs);
  }

  _stopWaiting() {
    clearTimeout(this._retryTimer);
    clearTimeout(this._deadlineTimer);
    this.waiting = false;
    return this._waiters.splice(0);
  }

  _recover() {
    if (!this.waiting) return;
    const waiters = this._stopWaiting();
    this.onChange(false);
    for (const w of waiters) w.resolve();
  }

  /** Give up. 'timeout' | 'session' (signed out) | 'race' (the live race is gone). */
  lose(reason) {
    this.epoch += 1;
    this._lostReason = reason;
    const wasWaiting = this.waiting;
    const waiters = this._stopWaiting();
    if (wasWaiting) this.onChange(false);
    for (const w of waiters) w.reject(new ServerLinkLostError(reason));
    this.onLost(reason);
  }
}
