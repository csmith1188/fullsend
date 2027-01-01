// Talking to the Inn guests in the real game page, in both menu sizes: selection order and wrap,
// keyboard and mouse, the dialogue window, and where the selection is afterwards.
// Run: node tools/test-inn-guests-browser.mjs [--out <dir>]   --out also saves pictures.
import assert from 'node:assert/strict';
import path from 'node:path';
import { startGameServer, launchBrowser } from './test-support/game-browser.mjs';
import { INN_GUEST_LINES } from '../public/src/inn-guests.js';

const outArg = process.argv.indexOf('--out');
const OUT = outArg > 0 ? path.resolve(process.argv[outArg + 1]) : null;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const MENU_GRACE_MS = 550; // main.js ignores menu input this long after a menu opens
const KEY_CODES = { ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Enter: 13 };

async function run(url, small) {
  const size = small ? '43' : '169';
  const [width, height] = small ? [800, 600] : [1280, 720];
  const b = await launchBrowser({ width, height });
  try {
    await b.send('Page.addScriptToEvaluateOnNewDocument', { source: `localStorage.setItem('fullsend.aspect43', '${small ? 1 : 0}')` });
    await b.openGame(url);
    const shot = (name) => (OUT ? b.screenshot(path.join(OUT, `inn-${size}-${name}.png`)) : null);
    const frames = () => b.evalJs('new Promise((done) => { let n = 4; const step = () => (n-- > 0 ? requestAnimationFrame(step) : done()); step(); })');
    const press = async (code) => {
      const key = { code, key: code, windowsVirtualKeyCode: KEY_CODES[code] };
      await b.send('Input.dispatchKeyEvent', { type: 'keyDown', ...key });
      await b.send('Input.dispatchKeyEvent', { type: 'keyUp', ...key });
      await frames();
    };
    await b.evalJs(`(async () => {
      const F = window.__FULL_SEND__;
      const { innGuestsTonight } = await import('/src/inn-guests.js');
      const render = F.menuUI.render.bind(F.menuUI);
      F.menuUI.render = (vm, dt) => { window.__vm = vm; render(vm, dt); };
      const career = F.store.getCareer();
      career.hour = 20; career.minute = 0;
      // A night with guests on both near seats, so the areas that overlap are covered.
      for (career.day = 1; career.day < 30; career.day++) {
        const seats = innGuestsTonight(career, F.user.userId ?? F.user.username).map((g) => g.seat);
        if (seats.length >= 5 && seats.includes(4) && seats.includes(5)) break;
      }
      F.state.mode = 'INN_HUB';
    })()`);
    await sleep(MENU_GRACE_MS);
    const view = () => b.evalJs(`(() => { const v = window.__vm; return { mode: v.mode, focus: v.focusId, talk: v.dialogue, guests: v.innGuests.map(({ id, seat }) => ({ id, seat })) }; })()`);
    const { guests } = await view();
    assert.ok(guests.length >= 5, 'a busy night was found');
    const order = ['exit', ...[5, 4, 0, 1, 2, 3].map((seat) => guests.find((g) => g.seat === seat)).filter(Boolean).map((g) => `guest-${g.id}`), 'leave'].map((k) => `inn-spot-${k}`);

    // Once around in both directions. The first press may only show the focus.
    for (let i = 0; i < 2 * order.length && (await view()).focus !== order[0]; i++) await press('ArrowRight');
    for (const [code, want] of [['ArrowRight', [...order.slice(1), order[0]]], ['ArrowLeft', [...order].reverse()]]) {
      for (const [i, id] of want.entries()) {
        await press(code);
        assert.equal((await view()).focus, id, `${size}: ${code}`);
        if (code === 'ArrowRight' && (i < 3 || i === 4)) await shot(`focus-${i}`);
      }
    }
    await press('ArrowRight');
    await press('ArrowUp');
    assert.equal((await view()).focus, 'inn-settings', `${size}: up goes to the title bar`);
    await press('ArrowDown');
    assert.equal((await view()).focus, 'inn-spot-leave', `${size}: down comes back`);

    const finishTalk = async (id) => {
      await sleep(MENU_GRACE_MS);
      assert.equal((await view()).talk?.speakerId, id, `${size}: ${id} talks`);
      if (!(await view()).talk.pageComplete) await press('Enter');
      const { talk } = await view();
      assert.ok(INN_GUEST_LINES[id].includes(talk.visibleText), `${size}: one of ${id}'s lines`);
      await b.waitFor(`(window.__FULL_SEND__.menuUI.active._dialoguePortrait('${id}'))`, `${id} portrait`, 10000);
      await shot(`talk-${id}`);
      await press('Enter');
      const after = await view();
      assert.equal(after.talk, null, `${size}: the window closes`);
      assert.equal(after.mode, 'INN_HUB');
      assert.equal(after.focus, `inn-spot-guest-${id}`, `${size}: back on ${id}`);
      await sleep(MENU_GRACE_MS);
      return talk.visibleText;
    };

    // Keyboard, the same guest three times: never the same line twice in a row.
    const first = order[1].replace('inn-spot-guest-', '');
    for (let i = 0; i < order.length && (await view()).focus !== order[1]; i++) await press('ArrowRight');
    let last = '';
    for (let i = 0; i < 3; i++) {
      await press('Enter');
      const line = await finishTalk(first);
      assert.notEqual(line, last, `${size}: a new line`);
      last = line;
    }

    // Mouse: every guest's face is theirs, and END DAY still has room above the nearest guest.
    const at = (id, fy) => b.evalJs(`(() => {
      const ui = window.__FULL_SEND__.menuUI.active;
      const it = ui.hitItems.find((h) => h.id === '${id}');
      const r = ui.canvas.getBoundingClientRect();
      const [w, h] = ${small ? '[400, 300]' : '[1280, 720]'};
      return { x: r.left + (it.x + it.w / 2) / w * r.width, y: r.top + (it.y + it.h * ${fy}) / h * r.height };
    })()`);
    for (const id of order.slice(1, -1)) {
      const p = await at(id, 0.25);
      await b.click(p.x, p.y);
      await finishTalk(id.replace('inn-spot-guest-', ''));
    }
    const door = await at('inn-spot-exit', 0.2);
    await b.click(door.x, door.y);
    await frames();
    assert.ok(await b.evalJs('Boolean(window.__vm.activeConfirm)'), `${size}: END DAY can be clicked`);
    assert.deepEqual(b.errors, [], `${size}: page errors`);
  } finally {
    await b.close();
  }
}

const server = await startGameServer();
try {
  await Promise.all([run(server.baseUrl, false), run(server.baseUrl, true)]);
} finally {
  server.close();
}
console.log('Inn guest browser checks passed');
