// Persistent Auth WebSocket Client (/ws/auth):
// - Keeps a lightweight WebSocket open across guest & authenticated states
// - Opens Formbar login in a new tab tagged with this socket's clientId
// - Receives live auth_update pushes from the server on OAuth callback or logout
//   so the game canvas never has to reload.

class AuthClient {
  constructor() {
    this.ws = null;
    this.clientId = null;
    this.onAuthUpdate = null;
    this.onPopupBlocked = null;
    this._reconnectTimer = null;
    this._reconnectDelayMs = 1000;
    this._started = false;
  }

  connect({ onAuthUpdate = null, onPopupBlocked = null } = {}) {
    if (typeof onAuthUpdate === 'function') this.onAuthUpdate = onAuthUpdate;
    if (typeof onPopupBlocked === 'function') this.onPopupBlocked = onPopupBlocked;
    this._started = true;
    this._openSocket();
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
        }
        if (msg.user && this.onAuthUpdate) {
          this.onAuthUpdate(msg.user, { source: 'sync' });
        }
      } else if (msg.type === 'auth_update') {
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

  getLoginUrl() {
    if (this.clientId) {
      return `/login?clientId=${encodeURIComponent(this.clientId)}`;
    }
    return '/login';
  }

  openLogin({ fallbackToRedirect = true } = {}) {
    if (this._started && (!this.ws || this.ws.readyState !== WebSocket.OPEN)) {
      this._openSocket();
    }
    const url = this.getLoginUrl();
    const popup = window.open(url, '_blank');
    if (popup) {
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
