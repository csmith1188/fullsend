// Persistent Auth WebSocket Client (/ws/auth):
// - Keeps a lightweight WebSocket open across guest & authenticated states
// - Opens Formbar login in a new tab tagged with this socket's clientId
// - Receives live auth_update pushes from the server on OAuth callback or logout
//   so the game canvas never has to reload.
// - BroadcastChannel is a same-origin backup if the WebSocket push is missed.
// - If the new tab is blocked (common on iOS Safari), falls back to a same-tab
//   redirect that returns to `/` after OAuth without trying to close the window.

const AUTH_CHANNEL = 'fullsend-auth';
const LOGIN_WINDOW_NAME = 'fullsend_formbar_login';
const CLIENT_ID_STORAGE_KEY = 'fullsend_auth_clientId';
const LOGIN_OPEN_COOLDOWN_MS = 1500;
const CLIENT_ID_WAIT_MS = 2500;
const LOGIN_SUPPRESS_AFTER_AUTH_MS = 8000;

function readStoredClientId() {
  if (typeof window === 'undefined' || !window.sessionStorage) return null;
  try {
    const raw = String(window.sessionStorage.getItem(CLIENT_ID_STORAGE_KEY) || '').trim();
    return /^[a-f0-9]{16,64}$/i.test(raw) ? raw : null;
  } catch {
    return null;
  }
}

function writeStoredClientId(clientId) {
  if (typeof window === 'undefined' || !window.sessionStorage) return;
  if (!clientId) return;
  try {
    window.sessionStorage.setItem(CLIENT_ID_STORAGE_KEY, clientId);
  } catch {
    // private mode / quota — ignore
  }
}

class AuthClient {
  constructor() {
    this.ws = null;
    this.clientId = readStoredClientId();
    this.onAuthUpdate = null;
    this.onPopupBlocked = null;
    this.onSocketClosed = null;
    this._reconnectTimer = null;
    this._reconnectDelayMs = 1000;
    this._started = false;
    this._lastLoginOpenAt = 0;
    this._suppressOpenUntil = 0;
    this._clientIdWaiters = [];
    this._authChannel = null;
    this._loginPopup = null;
    this._closePopupTimer = null;
    this._onMessage = null;
  }

  /** Block automatic Formbar re-opens while post-login API hydration settles. */
  suppressLoginOpen(ms = LOGIN_SUPPRESS_AFTER_AUTH_MS) {
    this._suppressOpenUntil = Date.now() + Math.max(0, ms);
    this._closeLoginPopup();
  }

  connect({ onAuthUpdate = null, onPopupBlocked = null, onSocketClosed = null } = {}) {
    if (typeof onSocketClosed === 'function') this.onSocketClosed = onSocketClosed;
    if (typeof onAuthUpdate === 'function') this.onAuthUpdate = onAuthUpdate;
    if (typeof onPopupBlocked === 'function') this.onPopupBlocked = onPopupBlocked;
    this._started = true;
    if (!this.clientId) this.clientId = readStoredClientId();
    this._bindAuthChannel();
    this._bindOpenerMessages();
    this._openSocket();
  }

  _bindOpenerMessages() {
    if (typeof window === 'undefined' || this._onMessage) return;
    this._onMessage = (event) => {
      if (event.origin !== window.location.origin) return;
      const msg = event.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'fullsend_auth_close_login') {
        this._closeLoginPopup();
        return;
      }
      if (msg.type === 'fullsend_auth_update' && msg.user) {
        if (msg.user.isLoggedIn) this.suppressLoginOpen();
        else this._closeLoginPopup();
        if (this.onAuthUpdate) {
          this.onAuthUpdate(msg.user, { source: 'opener' });
        }
      }
    };
    window.addEventListener('message', this._onMessage);
  }

  _bindAuthChannel() {
    if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') return;
    if (this._authChannel) return;
    try {
      this._authChannel = new BroadcastChannel(AUTH_CHANNEL);
      this._authChannel.addEventListener('message', (event) => {
        const msg = event && event.data;
        if (!msg || typeof msg !== 'object') return;
        if (msg.type === 'auth_close_login') {
          this._closeLoginPopup();
          return;
        }
        if (msg.type !== 'auth_update' || !msg.user) return;
        if (msg.user.isLoggedIn) this.suppressLoginOpen();
        else this._closeLoginPopup();
        if (this.onAuthUpdate) {
          this.onAuthUpdate(msg.user, { source: 'broadcast' });
        }
      });
    } catch {
      this._authChannel = null;
    }
  }

  _closeLoginPopup() {
    if (this._closePopupTimer) {
      clearInterval(this._closePopupTimer);
      this._closePopupTimer = null;
    }
    const popup = this._loginPopup;
    if (!popup) return;
    this._loginPopup = null;
    const tryClose = () => {
      try {
        if (!popup.closed) popup.close();
      } catch {
        // ignore cross-origin / already-closed
      }
    };
    tryClose();
    // OAuth redirect pages sometimes ignore the first close; retry briefly.
    let attempts = 0;
    this._closePopupTimer = setInterval(() => {
      attempts += 1;
      tryClose();
      if (attempts >= 10 || popup.closed) {
        clearInterval(this._closePopupTimer);
        this._closePopupTimer = null;
      }
    }, 100);
  }

  _buildWsUrl() {
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const base = `${proto}//${window.location.host}/ws/auth`;
    if (this.clientId) {
      return `${base}?clientId=${encodeURIComponent(this.clientId)}`;
    }
    return base;
  }

  _openSocket() {
    if (typeof window === 'undefined' || typeof WebSocket === 'undefined') return;
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }
    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }

    let ws;
    try {
      ws = new WebSocket(this._buildWsUrl());
    } catch {
      this._scheduleReconnect();
      return;
    }
    this.ws = ws;

    ws.addEventListener('open', () => {
      this._reconnectDelayMs = 1000;
    });

    ws.addEventListener('message', (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }
      if (!msg || typeof msg.type !== 'string') return;

      if (msg.type === 'auth_ready') {
        if (typeof msg.clientId === 'string' && msg.clientId) {
          this.clientId = msg.clientId;
          writeStoredClientId(this.clientId);
          this._flushClientIdWaiters();
        }
        if (msg.user && this.onAuthUpdate) {
          this.onAuthUpdate(msg.user, { source: 'sync' });
        }
      } else if (msg.type === 'auth_update') {
        if (msg.user && msg.user.isLoggedIn) {
          this.suppressLoginOpen();
        } else {
          this._closeLoginPopup();
        }
        if (msg.user && this.onAuthUpdate) {
          this.onAuthUpdate(msg.user, { source: 'push' });
        }
      }
    });

    ws.addEventListener('close', () => {
      if (this.ws === ws) {
        this.ws = null;
      }
      if (this._started) {
        this._scheduleReconnect();
      }
      if (this.onSocketClosed) this.onSocketClosed();
    });

    ws.addEventListener('error', () => {
      // close event will follow and schedule reconnect
    });
  }

  _scheduleReconnect() {
    if (this._reconnectTimer) return;
    const delay = this._reconnectDelayMs;
    this._reconnectDelayMs = Math.min(10000, this._reconnectDelayMs * 2);
    this._reconnectTimer = setTimeout(() => {
      this._reconnectTimer = null;
      if (this._started) {
        this._openSocket();
      }
    }, delay);
  }

  _flushClientIdWaiters() {
    if (!this.clientId || this._clientIdWaiters.length === 0) return;
    const waiters = this._clientIdWaiters.splice(0);
    for (const resolve of waiters) resolve(this.clientId);
  }

  _waitForClientId(timeoutMs = CLIENT_ID_WAIT_MS) {
    if (this.clientId) return Promise.resolve(this.clientId);
    if (this._started && (!this.ws || this.ws.readyState !== WebSocket.OPEN)) {
      this._openSocket();
    }
    return new Promise((resolve) => {
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        resolve(value);
      };
      this._clientIdWaiters.push(finish);
      setTimeout(() => {
        const idx = this._clientIdWaiters.indexOf(finish);
        if (idx >= 0) this._clientIdWaiters.splice(idx, 1);
        finish(this.clientId || null);
      }, timeoutMs);
    });
  }

  getLoginUrl({ includeClientId = true } = {}) {
    if (includeClientId && this.clientId) {
      return `/login?clientId=${encodeURIComponent(this.clientId)}`;
    }
    return '/login';
  }

  _isUsablePopup(popup) {
    if (!popup) return false;
    try {
      return !popup.closed;
    } catch {
      return false;
    }
  }

  _redirectSameTab() {
    // Omit clientId so the OAuth callback treats this as same-tab flow and
    // redirects back to `/` instead of rendering the "close this tab" page.
    const url = this.getLoginUrl({ includeClientId: false });
    window.location.assign(url);
    return { ok: true, openedInNewTab: false, url };
  }

  /**
   * Opens Formbar login in a dedicated tab when possible.
   * Must call window.open synchronously inside the user gesture — awaiting
   * before open breaks iOS Safari and the tab is blocked.
   * On blocked popup, falls back to same-tab redirect (returns to `/` after OAuth).
   */
  async openLogin({ fallbackToRedirect = true } = {}) {
    this._bindAuthChannel();
    if (this._started && (!this.ws || this.ws.readyState !== WebSocket.OPEN)) {
      this._openSocket();
    }
    if (!this.clientId) this.clientId = readStoredClientId();

    const now = Date.now();
    if (now < this._suppressOpenUntil) {
      // Post-login API 401 races must not reopen Formbar.
      return { ok: false, suppressed: true, url: this.getLoginUrl() };
    }
    if (now - this._lastLoginOpenAt < LOGIN_OPEN_COOLDOWN_MS) {
      return { ok: true, deduped: true, openedInNewTab: true, url: this.getLoginUrl() };
    }
    this._lastLoginOpenAt = now;

    // Open under the user gesture first. about:blank keeps the gesture even if
    // we still need a moment for clientId before navigating to /login.
    let popup = null;
    try {
      popup = window.open('about:blank', LOGIN_WINDOW_NAME);
    } catch {
      popup = null;
    }

    if (!this._isUsablePopup(popup)) {
      if (fallbackToRedirect) {
        return this._redirectSameTab();
      }
      if (this.onPopupBlocked) {
        this.onPopupBlocked(this.getLoginUrl({ includeClientId: false }));
      }
      return { ok: false, blocked: true, url: this.getLoginUrl({ includeClientId: false }) };
    }

    this._loginPopup = popup;
    try {
      popup.focus();
    } catch {
      // ignore focus restriction
    }

    // Safe to await now — the window is already open from the gesture.
    if (!this.clientId) {
      await this._waitForClientId(800);
    }
    const url = this.getLoginUrl({ includeClientId: true });
    try {
      if (!this._isUsablePopup(popup)) {
        if (fallbackToRedirect) {
          return this._redirectSameTab();
        }
        if (this.onPopupBlocked) this.onPopupBlocked(url);
        return { ok: false, blocked: true, url };
      }
      popup.location.href = url;
    } catch {
      // Cross-origin or closed mid-flight — treat as blocked.
      if (fallbackToRedirect) {
        return this._redirectSameTab();
      }
      if (this.onPopupBlocked) this.onPopupBlocked(url);
      return { ok: false, blocked: true, url };
    }

    return { ok: true, openedInNewTab: true, url };
  }
}

export const authClient = new AuthClient();

export function openFormbarLogin(options) {
  return authClient.openLogin(options);
}
