const crypto = require('crypto');
const { WebSocketServer, WebSocket } = require('ws');

const WS_MAX_PAYLOAD_BYTES = 4 * 1024;
const HEARTBEAT_INTERVAL_MS = 30000;
const CLIENT_ID_RE = /^[a-f0-9]{16,64}$/i;

function makeGuestUserPayload(defaultJobReward = 25, defaultJobRaiseBonus = 5) {
  return {
    isLoggedIn: false,
    userId: null,
    username: null,
    formbarId: null,
    isTeacher: false,
    onlineClassOnly: false,
    complexityMultiplier: 1,
    jobReward: defaultJobReward,
    jobRaiseBonus: defaultJobRaiseBonus,
    allPlayersQuizBypass: false,
    quizBypassEnabled: false,
  };
}

function sendJson(ws, payload) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    try {
      ws.send(JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

function attachAuthWsServer({
  server,
  sessionMiddleware,
  buildClientUserPayload,
  defaultJobReward = 25,
}) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: WS_MAX_PAYLOAD_BYTES });
  const clientsById = new Map(); // clientId -> entry
  const clientsBySession = new Map(); // sessionId -> Set<entry>

  function bindSession(entry, sessionId, userId = null) {
    if (entry.sessionId && clientsBySession.has(entry.sessionId)) {
      const prevSet = clientsBySession.get(entry.sessionId);
      prevSet.delete(entry);
      if (prevSet.size === 0) {
        clientsBySession.delete(entry.sessionId);
      }
    }
    entry.sessionId = sessionId || null;
    entry.userId = userId ?? null;
    if (entry.sessionId) {
      let set = clientsBySession.get(entry.sessionId);
      if (!set) {
        set = new Set();
        clientsBySession.set(entry.sessionId, set);
      }
      set.add(entry);
    }
  }

  function removeClient(entry) {
    if (clientsById.get(entry.clientId) === entry) {
      clientsById.delete(entry.clientId);
    }
    if (entry.sessionId && clientsBySession.has(entry.sessionId)) {
      const set = clientsBySession.get(entry.sessionId);
      set.delete(entry);
      if (set.size === 0) {
        clientsBySession.delete(entry.sessionId);
      }
    }
  }

  wss.on('error', (err) => {
    console.error('[FullSend] Auth WebSocket server error:', err);
  });

  server.on('upgrade', (req, socket, head) => {
    const urlPath = (req.url || '').split('?')[0];
    if (urlPath !== '/ws/auth') {
      return;
    }

    sessionMiddleware(req, {}, () => {
      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit('connection', ws, req);
      });
    });
  });

  wss.on('connection', async (ws, req) => {
    let requestedClientId = null;
    try {
      const parsed = new URL(req.url || '/ws/auth', 'http://localhost');
      const raw = (parsed.searchParams.get('clientId') || '').trim();
      if (CLIENT_ID_RE.test(raw)) {
        const existing = clientsById.get(raw);
        if (!existing || existing.ws.readyState !== WebSocket.OPEN) {
          requestedClientId = raw;
        }
      }
    } catch {
      requestedClientId = null;
    }

    const clientId = requestedClientId || crypto.randomBytes(16).toString('hex');
    const sessionId = req.sessionID || null;
    const isAuthed = Boolean(req.session && req.session.user && req.session.verifiedAuth);
    const entry = {
      clientId,
      ws,
      sessionId: null,
      userId: isAuthed ? (req.session.userId ?? null) : null,
      isAlive: true,
    };

    clientsById.set(clientId, entry);
    if (sessionId) {
      bindSession(entry, sessionId, entry.userId);
    }

    ws.on('pong', () => {
      entry.isAlive = true;
    });

    ws.on('message', (raw) => {
      entry.isAlive = true;
      let msg;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }
      if (!msg || typeof msg.type !== 'string') return;
      if (msg.type === 'ping') {
        sendJson(ws, { type: 'pong', t: msg.t });
      }
    });

    ws.on('close', () => removeClient(entry));
    ws.on('error', () => removeClient(entry));

    let currentUser = makeGuestUserPayload(defaultJobReward);
    if (typeof buildClientUserPayload === 'function' && isAuthed) {
      try {
        currentUser = await buildClientUserPayload(req.session);
      } catch {
        // Fall back to basic session user payload
        currentUser = {
          ...makeGuestUserPayload(defaultJobReward),
          isLoggedIn: true,
          userId: req.session.userId ?? null,
          username: req.session.user,
          formbarId: req.session.formbarId ?? null,
          isTeacher: typeof req.session.permissions === 'number' && req.session.permissions >= 4,
        };
      }
    }

    sendJson(ws, {
      type: 'auth_ready',
      clientId,
      user: currentUser,
    });
  });

  const heartbeat = setInterval(() => {
    for (const entry of clientsById.values()) {
      if (entry.ws.readyState !== WebSocket.OPEN) {
        removeClient(entry);
        continue;
      }
      if (!entry.isAlive) {
        try {
          entry.ws.terminate();
        } catch {
          // ignore
        }
        removeClient(entry);
        continue;
      }
      entry.isAlive = false;
      try {
        entry.ws.ping();
      } catch {
        removeClient(entry);
      }
    }
  }, HEARTBEAT_INTERVAL_MS);
  if (typeof heartbeat.unref === 'function') {
    heartbeat.unref();
  }

  function notifyLogin({ clientId, oldSessionId, newSessionId, user }) {
    const targets = new Set();
    if (clientId && clientsById.has(clientId)) {
      targets.add(clientsById.get(clientId));
    }
    if (oldSessionId && clientsBySession.has(oldSessionId)) {
      for (const entry of clientsBySession.get(oldSessionId)) {
        targets.add(entry);
      }
    }
    if (newSessionId && clientsBySession.has(newSessionId)) {
      for (const entry of clientsBySession.get(newSessionId)) {
        targets.add(entry);
      }
    }

    let delivered = 0;
    for (const entry of targets) {
      bindSession(entry, newSessionId, user && user.userId != null ? user.userId : null);
      if (sendJson(entry.ws, { type: 'auth_update', user })) {
        delivered += 1;
      }
    }
    return delivered;
  }

  function notifyLogout({ sessionId }) {
    if (!sessionId || !clientsBySession.has(sessionId)) {
      return 0;
    }
    const targets = Array.from(clientsBySession.get(sessionId));
    const guestUser = makeGuestUserPayload(defaultJobReward);
    let delivered = 0;
    for (const entry of targets) {
      bindSession(entry, null, null);
      if (sendJson(entry.ws, { type: 'auth_update', user: guestUser })) {
        delivered += 1;
      }
    }
    return delivered;
  }

  console.log('[FullSend] Auth WebSocket server attached at /ws/auth');
  return { wss, notifyLogin, notifyLogout };
}

module.exports = {
  attachAuthWsServer,
  makeGuestUserPayload,
  CLIENT_ID_RE,
};
