// Title gate: assets load only after the player is confirmed, and LOG OUT OF FORMBAR ends the
// session and stays on the modal. Real page in headless Chrome, no database or login.
// Run: node tools/test-gate-flow.mjs [--out <dir>]

import assert from 'node:assert/strict';
import path from 'node:path';
import { startGameServer, launchBrowser } from './test-support/game-browser.mjs';

const outArg = process.argv.indexOf('--out');
const OUT = outArg > 0 ? path.resolve(process.argv[outArg + 1]) : null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The throwaway server has no /session/end, so the page's fetch answers it.
const PAGE = `(() => {
  const send = window.fetch;
  window.__calls = []; window.__endOk = true;
  window.fetch = (url, init) => {
    window.__calls.push(String(url));
    return String(url) === '/session/end' ? Promise.resolve(new Response('{}', { status: window.__endOk ? 200 : 500 })) : send(url, init);
  };
  const ui = window.__FULL_SEND__.menuUI, draw = ui.render.bind(ui);
  ui.render = (vm, dt) => { window.__vm = vm; draw(vm, dt); };
})()`;

async function withPage(guest, fn) {
  const server = await startGameServer({ guest });
  const b = await launchBrowser();
  try {
    await b.openGate(server.baseUrl);
    await b.evalJs(PAGE);
    await sleep(700);
    // A new menu ignores keys for a moment, so press again until the page shows the result.
    const press = async (code, until) => {
      for (let i = 0; i < 20; i++) {
        await b.key(code);
        for (let t = 0; t < 12; t++) {
          await sleep(100);
          if (await b.evalJs(`Boolean(${until})`)) return;
        }
      }
      throw new Error(`${code} did not lead to: ${until}`);
    };
    await fn(b, press);
    assert.deepEqual(b.errors, []);
  } finally {
    await b.close();
    server.close();
  }
}
const focus = (id) => `__vm.gateAuthOpen && __vm.focusId === '${id}'`;
const shot = (b, name) => (OUT ? b.screenshot(path.join(OUT, `${name}.png`)) : null);
const LOADS = `__calls.filter((u) => /asset-manifest|api\\/player|leaderboards|facespace/.test(u)).length`;
/** The loading screen waits on START; Enter presses it. */
const entered = async (b, press, name) => {
  await b.waitFor(`__FULL_SEND__.state.boot.phase === 'loaded' && __FULL_SEND__.menuUI.hitItems.some((h) => h.id === 'boot-start-btn')`, 'the START button', 120000);
  await sleep(500);
  assert.equal(await b.evalJs('__FULL_SEND__.state.mode'), 'LOADING', 'the game waits for START');
  await shot(b, name);
  await press('Enter', `!['LOADING', 'GATE'].includes(__FULL_SEND__.state.mode)`);
};

const logOut = withPage(false, async (b, press) => {
  await shot(b, 'gate');
  await press('Enter', focus('gate-auth-0'));
  await shot(b, 'logged-in');
  for (const id of ['gate-auth-1', 'gate-auth-2', 'gate-auth-back-btn']) await press('ArrowDown', focus(id));
  await press('ArrowUp', focus('gate-auth-2'));

  await b.evalJs('__endOk = false');
  await press('Enter', `__vm.gateAuthError === 'COULD NOT END SESSION'`);
  assert.equal(await b.evalJs('__FULL_SEND__.user.isLoggedIn'), true);

  await b.evalJs('__endOk = true');
  await press('Enter', `__vm.gateAuthStatus === 'LOGGED OUT' && ${focus('gate-auth-0')}`);
  assert.equal(await b.evalJs('__FULL_SEND__.user.isLoggedIn'), false);
  await shot(b, 'logged-out');
  await press('ArrowDown', focus('gate-auth-1'));
  await press('ArrowDown', focus('gate-auth-back-btn'));
  assert.equal(await b.evalJs(LOADS), 0, 'nothing loads before the player is confirmed');
  assert.equal(await b.evalJs('Boolean(__FULL_SEND__.state.assets)'), false);
  // The soundfont is the exception: the gate itself has sound.
  assert.deepEqual(await b.evalJs(`performance.getEntriesByType('resource').map((e) => new URL(e.name).pathname).filter((p) => /^\\/assets\\/.*\\.(png|json)$/.test(p))`), []);

  await press('ArrowUp', focus('gate-auth-1'));
  await press('Enter', `__FULL_SEND__.state.mode !== 'GATE'`);
  await entered(b, press, 'loaded-guest');
  assert.equal(await b.evalJs('__FULL_SEND__.state.mode'), 'GARAGE_HUB');
});

const continuing = withPage(false, async (b, press) => {
  await press('Enter', focus('gate-auth-0'));
  await press('Enter', `__FULL_SEND__.state.mode !== 'GATE'`);
  await entered(b, press, 'loaded');
  assert.equal(await b.evalJs(`__calls.filter((u) => u === '/api/player').length`), 1, 'the career loads once');
  // EXIT logs out and returns to the gate; going in again as a guest must not reload the assets.
  await b.evalJs('__vm.actions.exitToGate()');
  await b.waitFor(`__FULL_SEND__.menuUI.activateItemById('confirm-ok-btn')`, 'the LOG OUT? question');
  await b.waitFor(`__FULL_SEND__.state.mode === 'GATE'`, 'the gate');
  await press('Enter', focus('gate-auth-0'));
  await press('ArrowDown', focus('gate-auth-1'));
  await press('Enter', `!['GATE', 'LOADING'].includes(__FULL_SEND__.state.mode)`);
  assert.equal(await b.evalJs(`__calls.filter((u) => /asset-manifest/.test(u)).length`), 1, 'assets load once');
});

await Promise.all([logOut, continuing]);
console.log('Gate flow tests passed');
