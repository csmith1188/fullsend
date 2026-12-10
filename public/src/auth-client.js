// Persistent Auth WebSocket Client (/ws/auth):
// - Keeps a lightweight WebSocket open across guest & authenticated states
// - Opens Formbar login in a new tab tagged with this socket's clientId
// - Receives live auth_update pushes from the server on OAuth callback or logout
//   so the game canvas never has to reload.
// - BroadcastChannel is a same-origin backup if the WebSocket push is missed.

const AUTH_CHANNEL = 'fullsend-auth';
const LOGIN_WINDOW_NAME = 'fullsend_formbar_login';
const LOGIN_OPEN_COOLDOWN_MS = 1500;
const CLIENT_ID_WAIT_MS = 2500;
const LOGIN_SUPPRESS_AFTER_AUTH_MS = 8000;

class AuthClient {
  constructor() {
    this.ws = null;
    this.clientId = null;
    this.onAuthUpdate = null;
    this.onPopupBlocked = null;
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

  connect({ onAuthUpdate = null, onPopupBlocked = null } = {}) {
    if (typeof onAuthUpdate === 'function') this.onAuthUpdate = onAuthUpdate;
    if (typeof onPopupBlocked === 'function') this.onPopupBlocked = onPopupBlocked;
    this._started = true;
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

  getLoginUrl() {
    if (this.clientId) {
      return `/login?clientId=${encodeURIComponent(this.clientId)}`;
    }
    return '/login';
  }

  /**
   * Opens Formbar login in a dedicated tab. The game tab must stay put so assets
   * stay loaded; do not navigate the current window unless fallbackToRedirect is
   * explicitly requested (teacher tools / non-game pages).
   */
  async openLogin({ fallbackToRedirect = false } = {}) {
    this._bindAuthChannel();
    if (this._started && (!this.ws || this.ws.readyState !== WebSocket.OPEN)) {
      this._openSocket();
    }

    const now = Date.now();
    if (now < this._suppressOpenUntil) {
      // Post-login API 401 races must not reopen Formbar.
      return { ok: false, suppressed: true, url: this.getLoginUrl() };
    }
    if (now - this._lastLoginOpenAt < LOGIN_OPEN_COOLDOWN_MS) {
      return { ok: true, deduped: true, openedInNewTab: true, url: this.getLoginUrl() };
    }
    this._lastLoginOpenAt = now;

    await this._waitForClientId();
    const url = this.getLoginUrl();

    let popup = null;
    try {
      // Named target reuses one tab if input double-fires (click + key).
      // No feature string — browsers open a tab instead of a popup window.
      popup = window.open(url, LOGIN_WINDOW_NAME);
    } catch {
      popup = null;
    }

    if (popup) {
      this._loginPopup = popup;
      try {
        popup.focus();
      } catch {
        // ignore focus restriction
      }
      return { ok: true, openedInNewTab: true, url };
    }

    if (!fallbackToRedirect && this.onPopupBlocked) {
      this.onPopupBlocked(url);
      return { ok: false, blocked: true, url };
    }
    if (fallbackToRedirect) {
      // Last resort only — navigates away and reloads assets.
      window.location.href = url;
      return { ok: true, openedInNewTab: false, url };
    }
    return { ok: false, blocked: true, url };
  }
}

export const authClient = new AuthClient();

export function openFormbarLogin(options) {
  return authClient.openLogin(options);
}
