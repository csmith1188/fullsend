// Runs the real game page in headless Chrome against a throwaway static server, for menu and
// render tests. No database, no .env and no real login: the test player gets a made-up fresh career
// from GET /api/player and every other /api call answers 503. `guest: true` signs nobody in; `api` is a handler tried before those answers.

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import WebSocket from 'ws';

const require = createRequire(import.meta.url);
const express = require('express');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export function findChromeBinary() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean);
  const found = candidates.find((p) => fs.existsSync(p));
  if (!found) throw new Error('Could not find Chrome/Edge binary. Set CHROME_PATH env var.');
  return found;
}

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

export async function startGameServer({ root = ROOT, guest = false, api = null } = {}) {
  const { makeDefaultPlayerSave } = await import(pathToFileURL(path.join(root, 'server', 'player-service.mjs')));
  const save = makeDefaultPlayerSave();
  save.career = { ...(save.career || {}), sponsorSeen: true };
  const pub = path.join(root, 'public');
  const rel = (base, f) => path.relative(base, f).split(path.sep).join('/');
  const app = express();
  app.set('view engine', 'ejs');
  app.set('views', path.join(root, 'views'));
  app.use(express.static(pub));
  app.get('/asset-manifest.json', (req, res) => {
    const files = walk(path.join(pub, 'assets')).map((f) => {
      const st = fs.statSync(f);
      return { path: rel(pub, f), size: st.size, mtimeMs: Math.round(st.mtimeMs) };
    });
    res.json({ files });
  });
  app.get('/parts-manifest.json', (req, res) => {
    const src = path.join(pub, 'src');
    res.json({ files: walk(path.join(src, 'parts')).filter((f) => f.endsWith('.js')).map((f) => rel(src, f)).sort() });
  });
  app.get('/', (req, res) => res.render('index', {
    isLoggedIn: !guest, user: 'TEST DRIVER', userId: guest ? null : 1, formbarId: null, isTeacher: false,
    onlineClassOnly: false, complexityMultiplier: 1, jobReward: 25, jobRaiseBonus: 5,
    allPlayersQuizBypass: false, quizBypassEnabled: false, activeClass: null, activeClassName: null,
  }));
  if (api) app.use('/api', express.json(), api);
  app.use('/api', (req, res) => {
    if (guest) return res.status(401).json({ error: 'Authentication required' });
    if (req.method === 'GET' && req.path === '/player') return res.json(save);
    // The connection check: without these the page would go back to the start screen.
    if (req.path === '/ping' || req.path === '/career/location') return res.json({ ok: true });
    return res.status(503).json({ error: 'Not available in this test' });
  });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    server, // for the race socket (attachOnlineServer)
    close: () => { server.closeAllConnections(); server.close(); },
  };
}

export async function launchBrowser({ width = 1280, height = 720, webgl = true } = {}) {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fullsend-ui-'));
  const proc = spawn(findChromeBinary(), [
    '--headless=new', '--no-sandbox', '--remote-debugging-port=0', '--mute-audio', '--hide-scrollbars',
    ...(webgl ? (process.env.GAME_GPU === 'software' ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--enable-gpu', '--ignore-gpu-blocklist']) : ['--disable-gpu', '--disable-3d-apis']),
    `--window-size=${width},${height}`, `--user-data-dir=${userDataDir}`, 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  const browserWs = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out waiting for Chrome')), 20000);
    let buf = '';
    proc.stderr.on('data', (chunk) => {
      buf += chunk;
      const m = buf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (m) { clearTimeout(timer); resolve(m[1]); }
    });
    proc.on('exit', (code) => { clearTimeout(timer); reject(new Error(`Chrome exited early (${code}): ${buf}`)); });
  });
  const targets = await (await fetch(`http://${new URL(browserWs).host}/json/list`)).json();
  const ws = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });

  let nextId = 1;
  const pending = new Map();
  const errors = [];
  ws.on('message', (raw) => {
    const msg = JSON.parse(raw.toString());
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message)); else resolve(msg.result);
    } else if (msg.method === 'Runtime.exceptionThrown') {
      const d = msg.params.exceptionDetails;
      errors.push((d.exception && d.exception.description) || d.text);
    }
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const evalJs = async (expression) => {
    const res = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (res.exceptionDetails) {
      const d = res.exceptionDetails;
      throw new Error(`Browser: ${(d.exception && d.exception.description) || d.text}`);
    }
    return res.result ? res.result.value : undefined;
  };
  const setSize = (w, h) => send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setFocusEmulationEnabled', { enabled: true });
  await setSize(width, height);

  const waitFor = async (expression, label = expression, timeoutMs = 60000) => {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      if (await evalJs(`Boolean(${expression})`).catch(() => false)) return;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`Timed out waiting for ${label}${errors.length ? `; page errors: ${errors.slice(0, 3)}` : ''}`);
  };
  /** Load the page and wait for the title gate. No assets are loaded yet. */
  const openGate = async (baseUrl) => {
    await send('Page.navigate', { url: `${baseUrl}/` });
    await waitFor(`window.__FULL_SEND__ && window.__FULL_SEND__.state.mode === 'GATE' && !window.__FULL_SEND__.state.assets`, 'title gate');
  };
  /** Load the game, continue as the page's player (or guest) and wait for the assets and first menu. */
  const openGame = async (baseUrl) => {
    await openGate(baseUrl);
    await waitFor(`window.__FULL_SEND__.menuUI.activateItemById('boot-press-start')`, 'PRESS START');
    const choice = (await evalJs('window.__FULL_SEND__.user.isLoggedIn')) ? 'gate-auth-0' : 'gate-auth-1';
    await waitFor(`window.__FULL_SEND__.menuUI.activateItemById('${choice}')`, 'the sign-in choice');
    await waitFor(`window.__FULL_SEND__.menuUI.activateItemById('boot-start-btn')`, 'the START button', 120000);
    await waitFor(`window.__FULL_SEND__.state.assets && !['LOADING', 'GATE'].includes(window.__FULL_SEND__.state.mode)`, 'game boot', 120000);
  };
  const screenshot = async (file) => {
    const { data } = await send('Page.captureScreenshot', { format: 'png' });
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.from(data, 'base64'));
  };
  const click = async (x, y) => {
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
      await send('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: type === 'mouseMoved' ? 0 : 1 });
    }
  };
  const key = async (code, keyName = code) => {
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', code, key: keyName });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', code, key: keyName });
  };
  const close = async () => {
    try { ws.close(); } catch { /* ignore */ }
    if (proc.exitCode === null) {
      const gone = new Promise((r) => { proc.once('exit', r); setTimeout(r, 3000); });
      proc.kill();
      await gone;
    }
    // Chrome's helpers let go of the profile a moment after the main process ends.
    try { fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* ignore */ }
  };
  return { send, evalJs, setSize, waitFor, openGate, openGame, screenshot, click, key, close, errors };
}
