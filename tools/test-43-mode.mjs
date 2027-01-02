// 4:3 mode in a real browser: every menu at 400x300 (items on screen, focus ids present, no
// missing glyphs, no page errors), clicks and wheel in both menu sizes, the toggle, reload, window
// shapes, and the race view with HUD. No database or login is used (test-support/game-browser.mjs).
// Run: node tools/test-43-mode.mjs [--out <dir>]   --out also saves every picture for review.

import fs from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';
import { startGameServer, launchBrowser } from './test-support/game-browser.mjs';
import { PAGE_HELPERS, SCENARIOS } from './test-support/menu-scenarios.mjs';

const outArg = process.argv.indexOf('--out');
const OUT = outArg > 0 ? path.resolve(process.argv[outArg + 1]) : null;
if (OUT) fs.mkdirSync(OUT, { recursive: true });

let passed = 0;
const failures = [];
function check(ok, what) {
  if (ok) passed += 1;
  else {
    failures.push(what);
    console.error(`FAIL ${what}`);
  }
}
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const MENU_GRACE_MS = 550; // main.js ignores menu clicks this long after a menu opens
const save = (name, dataUrl) => {
  if (OUT) fs.writeFileSync(path.join(OUT, `${name}.png`), Buffer.from(dataUrl.split(',')[1], 'base64'));
};

const HOOKS = `(async () => {
  const { installPixelText, missingGlyphs } = await import('/src/pixel-text.js');
  const F = window.__FULL_SEND__, T = window.__T;
  T.missing = new Set();
  T.watch = (ctx) => {
    const draw = ctx.fillText;
    ctx.fillText = function (text, ...rest) {
      for (const g of missingGlyphs(String(text))) T.missing.add(g);
      return draw.call(this, text, ...rest);
    };
  };
  T.watch(F.menuUI.small.ctx);
  T.center = (id) => {
    const ui = F.menuUI.active;
    const it = ui.hitItems.find((h) => h.id === id);
    const r = ui.canvas.getBoundingClientRect();
    const [lw, lh] = ui === F.menuUI.small ? [400, 300] : [1280, 720];
    return it && { x: r.left + (it.x + it.w / 2) / lw * r.width, y: r.top + (it.y + it.h / 2) / lh * r.height };
  };
})()`;

async function openIn43(b, url) {
  await b.send('Page.addScriptToEvaluateOnNewDocument', { source: `if (!localStorage.getItem('fullsend.aspect43')) localStorage.setItem('fullsend.aspect43', '1')` });
  await b.openGame(url);
  await b.evalJs(PAGE_HELPERS);
  await b.evalJs(HOOKS);
  await b.evalJs('__T.frames(5)');
}

const start = (s) => `(async () => { const F = window.__FULL_SEND__, T = window.__T; await T.reset(); T.missing.clear(); ${s.run}; await T.frames(4); })()`;

async function menus(url, part, parts) {
  const b = await launchBrowser({ width: 800, height: 600 });
  try {
    await openIn43(b, url);
    for (const [i, s] of SCENARIOS.entries()) {
      if (i % parts !== part) continue;
      await b.evalJs(start(s));
      if (/^(time-trial|tournament|contest|online-contest|online-create)$/.test(s.name)) await b.waitFor('[...__FULL_SEND__.menuUI.small._mapThumbs.values()].every((e) => e.loaded)', 'map pictures', 15000);
      await b.evalJs('__T.frames(2)');
      const core = s.core !== false;
      const r = await b.evalJs(`(async () => {
        const F = window.__FULL_SEND__, T = window.__T, ui = F.menuUI.active, focus = ${JSON.stringify(s.focus || [])};
        const small = ui === F.menuUI.small;
        const [w, h] = small ? [400, 300] : [1280, 720];
        const zones = new Set(ui.scrollZones.map((z) => z.key));
        const out = ui.hitItems.filter((it) => !(it.scrollKey && zones.has(it.scrollKey)) && (it.x < 0 || it.y < 0 || it.x + it.w > w + 0.5 || it.y + it.h > h + 0.5)).map((it) => it.id);
        const overlap = [];
        const fixed = ui.hitItems.filter((it) => !it.scrollKey && !/^(boot-press-start|calendar-page|gazette-page|mobile-drive-surface|quiz-text|hub-spot.*|inn-spot.*)$/.test(it.id));
        for (let a = 0; a < fixed.length; a++) for (let c = a + 1; c < fixed.length; c++) {
          const p = fixed[a], q = fixed[c];
          if (p.x < q.x + q.w && q.x < p.x + p.w && p.y < q.y + q.h && q.y < p.y + p.h) overlap.push(p.id + '/' + q.id);
        }
        const shot = ui.canvas.toDataURL();
        const ids = new Set(ui.hitItems.map((it) => it.id));
        const gone = focus.filter((id) => !ids.has(id) && !id.startsWith('audio-row'));
        // Focusing each id scrolls it into view and changes the picture.
        const unlit = [], hidden = [];
        if (small) for (const id of focus) {
          T.focus = '-'; await T.frames(2);
          const plain = ui.canvas.toDataURL();
          T.focus = id; await T.frames(2);
          F.menuUI.ensureItemVisible(id); await T.frames(2);
          if (ui.canvas.toDataURL() === plain) unlit.push(id);
          const it = ui.hitItems.find((x) => x.id === id);
          const z = it && it.scrollKey && ui.scrollZones.find((x) => x.key === it.scrollKey);
          if (z && (it.y < z.y - 1 || it.y + it.h > z.y + z.h + 1)) hidden.push(id);
        }
        T.focus = null;
        return { small, out, overlap, gone, unlit, hidden, missing: [...T.missing], shot };
      })()`);
      check(r.small === core, `${s.name}: drawn by the ${core ? '4:3' : 'default'} menus`);
      check(!r.out.length, `${s.name}: items off screen: ${r.out}`);
      if (core) check(!r.overlap.length, `${s.name}: overlapping items: ${r.overlap}`);
      check(!r.gone.length, `${s.name}: focus ids missing: ${r.gone}`);
      check(!r.unlit.length, `${s.name}: focus not visible: ${r.unlit}`);
      check(!r.hidden.length, `${s.name}: focus not scrolled into view: ${r.hidden}`);
      check(!r.missing.length, `${s.name}: no pixel glyph for: ${r.missing.join(' ')}`);
      save(s.name, r.shot);
    }
    check(!b.errors.length, `page errors: ${b.errors.slice(0, 3)}`);
  } finally {
    await b.close();
  }
}

async function input(url) {
  const b = await launchBrowser({ width: 800, height: 600 });
  const clickId = async (id) => {
    const p = await b.evalJs(`__T.center('${id}')`);
    check(Boolean(p), `click target ${id} exists`);
    await sleep(MENU_GRACE_MS);
    if (p) await b.click(p.x, p.y);
    await b.evalJs('__T.frames(3)');
  };
  const is = async (expr, what) => check(await b.evalJs(`Boolean((() => { const F = window.__FULL_SEND__, T = window.__T; return ${expr}; })())`), what);
  const size = 'JSON.stringify([document.getElementById("game-canvas").width, document.getElementById("game-canvas").height, document.getElementById("hud-canvas").width])';
  try {
    await openIn43(b, url);
    await b.evalJs('__T.reset()');
    await is(`${size} === '[400,300,400]'`, 'canvases are 400x300 when the setting is on at load');

    // Clicks land in the 4:3 menus, and the toggle works both ways.
    await clickId('hub-settings');
    await is('T.vm.settingsModal', 'click opens Settings');
    await clickId('settings-tab-general');
    await is(`T.vm.settingsTab === 'general'`, 'click picks the General tab');
    await clickId('settings-aspect43-btn');
    await is(`!T.vm.aspect43Enabled && F.menuUI.active === F.menuUI.standard && ${size} === '[480,270,480]'`, 'the checkbox returns to 16:9');
    await clickId('settings-aspect43-btn');
    await is(`T.vm.aspect43Enabled && F.menuUI.active === F.menuUI.small && ${size} === '[400,300,400]'`, 'the checkbox turns 4:3 back on');
    await clickId('settings-close-btn');

    // Calendar: a swipe changes the month, BACK works, and the page does not take their clicks.
    await b.evalJs(`(async () => { __T.vm.hubActions.find((a) => a.key === 'calendar').onClick(); await __T.frames(4); })()`);
    await sleep(MENU_GRACE_MS);
    const month = await b.evalJs('__T.vm.calendarView.page.month');
    const mouse = (type, x) => b.send('Input.dispatchMouseEvent', { type, x, y: 300, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
    await mouse('mousePressed', 500);
    for (const x of [490, 470, 450]) await mouse('mouseMoved', x);
    await mouse('mouseReleased', 450);
    await sleep(400);
    await is(`T.vm.calendarView.page.month === ${(month % 12) + 1}`, 'a short swipe turns the calendar page');
    await clickId('calendar-back');
    await is(`F.state.mode === 'GARAGE_HUB'`, 'calendar BACK returns to the office');

    // A long quiz: the wheel reads on past the focused answer, and an answer can be clicked.
    await b.evalJs(`(async () => { const F = __FULL_SEND__, T = __T; ${SCENARIOS.find((s) => s.name === 'quiz-long').run}; await T.frames(4); })()`);
    await b.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 400, y: 300, deltaX: 0, deltaY: 200 });
    await b.evalJs('__T.frames(6)');
    await is(`F.menuUI.small.scrollOffsets.quiz === 50`, 'the wheel scrolls a long quiz');
    await b.evalJs('__T.reset()');

    // A screen without a 4:3 layout: letterboxed default menu, clicks still line up.
    await b.evalJs(`(async () => { __FULL_SEND__.state.mode = 'LEDGER'; __FULL_SEND__.menuUI.small.canRender = (vm) => vm.mode !== 'LEDGER'; await __T.frames(4); })()`);
    await is(`(() => { const r = F.menuUI.standard.canvas.getBoundingClientRect(); return F.menuUI.active === F.menuUI.standard && Math.abs(r.width / r.height - 16 / 9) < 0.01 && Math.abs(r.top - 75) < 2; })()`, 'fallback menu is letterboxed at 16:9');
    if (OUT) await b.screenshot(path.join(OUT, 'window-fallback-800x600.png'));
    const back = await b.evalJs(`(__FULL_SEND__.menuUI.hitItems.find((h) => /back/.test(h.id)) || {}).id`);
    await clickId(back);
    await is(`F.state.mode === 'GARAGE_HUB'`, 'click on a fallback BACK returns to the office');
    await b.evalJs('delete __FULL_SEND__.menuUI.small.canRender');

    // Wheel scrolls a shop and the garage list picks slots; the stats/parts tabs work by mouse.
    await b.evalJs(`(async () => { __T.vm.actions.openRainforestFromBuild(); await __T.frames(4); })()`);
    await b.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 400, y: 400, deltaX: 0, deltaY: 200 });
    await b.evalJs('__T.frames(6)');
    await is(`F.menuUI.small.scrollOffsets.rainforest === 50`, 'wheel scrolls by 400x300 distances');
    // Focus on the bottom row of a shop: the list scrolls to its end and stays still.
    for (const [name, prefix] of [['rainforest', 'rf-grid-'], ['faceplace-buy', 'fp-grid-']]) {
      const ys = await b.evalJs(`(async () => {
        const F = __FULL_SEND__, T = __T, ui = F.menuUI.small;
        await T.reset(); ${SCENARIOS.find((s) => s.name === name).run}; await T.frames(4);
        const id = ui.hitItems.filter((h) => h.id.startsWith('${prefix}')).at(-1).id;
        T.focus = id;
        const ys = [];
        const follow = async () => { ui.ensureItemVisible(id); await T.frames(1); }; // every frame, as main.js does
        for (let i = 0; i < 4; i++) await follow();
        for (let i = 0; i < 6; i++) { await follow(); ys.push(ui.hitItems.find((h) => h.id === id).y); }
        T.focus = null;
        return ys;
      })()`);
      check(new Set(ys).size === 1, `${prefix} bottom row holds still when focused: y ${ys}`);
    }
    await b.evalJs(`(async () => { await __T.reset(); __T.vm.actions.openGarage(); await __T.frames(4); })()`);
    await clickId('garage-node-tires');
    await is(`T.vm.selectedSlotKey === 'tires' && F.menuUI.small._garagePane === 'PARTS'`, 'clicking a slot opens its inspector');
    await clickId('garage43-tab-stats');
    await is(`F.menuUI.small._garagePane === 'STATS'`, 'the STATS tab opens the stats');
    // Rename: typed text ends up in the name.
    await clickId('garage-name-input');
    await b.key('KeyZ', 'Z');
    await b.key('Enter');
    await b.evalJs('__T.frames(3)');
    await is(`/Z$/.test(T.vm.garageInfo.build.name)`, 'typing renames the car');

    // The choice survives a reload, off as well as on.
    await b.evalJs('__T.vm.actions.toggleAspect43()');
    await b.openGame(url);
    await is(`${size} === '[480,270,480]'`, 'a reload keeps 16:9 after switching off');
    await b.evalJs(PAGE_HELPERS);
    await b.evalJs('__T.frames(5)');
    await b.evalJs('(async () => { await __T.reset(); __T.vm.actions.toggleAspect43(); __T.vm.actions.openGarage(); await __T.frames(5); })()');

    // Window shapes: the picture is 4:3, centred and inside the window.
    for (const [w, h] of [[800, 600], [1024, 768], [1920, 1080], [500, 900]]) {
      await b.setSize(w, h);
      await sleep(250);
      const r = await b.evalJs(`(() => { const r = document.getElementById('ui-canvas-43').getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; })()`);
      check(Math.abs(r[2] / r[3] - 4 / 3) < 0.01, `${w}x${h}: picture is 4:3 (${r})`);
      check(Math.min(w - r[2], h - r[3]) < 2 && Math.abs(r[0] * 2 + r[2] - w) < 2 && Math.abs(r[1] * 2 + r[3] - h) < 2, `${w}x${h}: picture fills and is centred (${r})`);
      if (OUT) await b.screenshot(path.join(OUT, `window-${w}x${h}.png`));
    }
    check(!b.errors.length, `input page errors: ${b.errors.slice(0, 3)}`);
  } finally {
    await b.close();
  }
}

/** A practice race through the real menus: drive, map overlay, pause, toggle while paused. */
async function drive(url) {
  const b = await launchBrowser({ width: 800, height: 600 });
  const shot = (name) => (OUT ? b.screenshot(path.join(OUT, `drive-${name}.png`)) : null);
  /** Colours in the left fifth of the window, where the race shows beside the pause menu. */
  const raceColors = async () => {
    const png = PNG.sync.read(Buffer.from((await b.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
    const seen = new Set();
    for (let y = 100; y < 500; y++) for (let x = 0; x < 160; x++) seen.add(png.data.readUIntBE((y * png.width + x) * 4, 3));
    return seen.size;
  };
  const press = (type, code, key) => b.send('Input.dispatchKeyEvent', { type, code, key });
  try {
    await openIn43(b, url);
    await b.evalJs(`(async () => { const T = __T; await T.reset(); T.vm.actions.startPractice(); await T.frames(4); T.vm.actions.selectPracticeWeather(0); await T.frames(4); if (T.vm.vehicleSelectModal) T.vm.actions.selectVehicleEntry(0); })()`);
    await b.waitFor(`__FULL_SEND__.state.mode === 'RACING'`, 'the practice race to start', 30000);
    check(await b.evalJs(`document.getElementById('ui-canvas-43').classList.contains('hidden') && document.getElementById('ui-canvas').classList.contains('hidden')`), 'no menu canvas covers the race');
    await press('rawKeyDown', 'KeyW', 'w');
    await sleep(2500);
    await shot('racing');
    await press('rawKeyDown', 'Tab', 'Tab');
    await sleep(300);
    check(await b.evalJs(`(() => { const F = __FULL_SEND__; return F.menuUI.active === F.menuUI.small && !F.menuUI.small.canvas.classList.contains('hidden'); })()`), 'the Tab overlay is drawn by the 4:3 menus');
    check(await b.evalJs(`(() => { const F = __FULL_SEND__, d = F.menuUI.small.ctx.getImageData(150, 50, 110, 200).data; return F.state.raceInfoExpanded === true && d.every((v) => v === 0); })()`), 'the held map leaves the middle of the track clear');
    await shot('map');
    await press('keyUp', 'Tab', 'Tab');
    await press('keyUp', 'KeyW', 'w');
    await sleep(MENU_GRACE_MS);
    await b.key('Escape');
    await sleep(300);
    check(await b.evalJs(`__FULL_SEND__.state.mode === 'PAUSED'`), 'Escape pauses');
    await shot('paused');
    for (const [w, h] of [[480, 270], [400, 300]]) {
      await b.evalJs(`(async () => { __T.vm.actions.toggleAspect43(); await __T.frames(5); })()`);
      const size = await b.evalJs(`(() => { const c = document.getElementById('game-canvas'); return [c.width, c.height]; })()`);
      const colors = await raceColors();
      check(size[0] === w && size[1] === h && colors > 200, `toggling while paused redraws the race at ${w}x${h} (${size}, ${colors} colours)`);
      await shot(`paused-${w}x${h}`);
    }
    check(!b.errors.length, `drive page errors: ${b.errors.slice(0, 3)}`);
  } finally {
    await b.close();
  }
}

/** Race view, HUD and split screen drawn directly with both renderers. */
async function race(url, webgl) {
  const tag = webgl ? 'webgl' : 'software';
  const b = await launchBrowser({ width: 800, height: 600, webgl });
  try {
    await openIn43(b, url);
    const r = await b.evalJs(`(async () => {
      const F = window.__FULL_SEND__, T = window.__T, g = F.state;
      await T.reset();
      const { renderHUD43, renderSplitScreenHUD43 } = await import('/src/hud-43.js');
      T.watch(g.renderer.hudCtx);
      T.missing.clear();
      const p = g.player;
      const cam = { x: p.x - Math.cos(p.heading) * 28, y: p.y - Math.sin(p.heading) * 28, z: (p.z || 0) + 20, angle: p.heading, focalLength: 195, roll: 0, pitchY: 0, rumbleY: 0 };
      const opts = { time: 1, scenery: g.track.scenery, weather: 'clear', structures: g.track.structures };
      const game = document.getElementById('game-canvas'), hud = document.getElementById('hud-canvas');
      const join = () => { const c = document.createElement('canvas'); c.width = 400; c.height = 300; const x = c.getContext('2d'); x.drawImage(game, 0, 0); x.drawImage(hud, 0, 0); return c.toDataURL(); };
      const shots = {};
      for (const roll of [0, 0.05]) {
        g.renderer.clearHud();
        g.renderer.render({ ...cam, roll }, g.racers, [], null, opts);
        shots['race-roll' + roll] = join();
      }
      for (const weather of ['rain', 'storm', 'snow', 'snowstorm', 'fog']) {
        g.renderer.clearHud();
        g.renderer.render(cam, g.racers, [], null, { ...opts, weather });
        shots['weather-' + weather] = join();
      }
      g.renderer.clearHud();
      g.renderer.render(cam, g.racers, [], null, opts);
      renderHUD43(g.renderer.hudCtx, { ...g, mode: 'RACING', raceTime: 72.3, sessionMode: 'CONTEST' }, g.assets);
      shots.hud = join();
      g.renderer.clearHud();
      g.renderer.render(cam, g.racers, [], null, opts);
      renderHUD43(g.renderer.hudCtx, { ...g, mode: 'COUNTDOWN', countdown: 2.4, countdownTimer: 2.4, raceTime: 0, sessionMode: 'TIME_TRIAL' }, g.assets);
      shots.countdown = join();
      g.renderer.clearHud();
      g.renderer.render({ ...cam, roll: 0.05 }, g.racers, [], { x: 0, y: 0, w: 400, h: 150 }, opts);
      g.renderer.render(cam, g.racers, [], { x: 0, y: 150, w: 400, h: 150 }, opts);
      renderSplitScreenHUD43(g.renderer.hudCtx, { ...g, mode: 'RACING', raceTime: 72.3, sessionMode: 'CONTEST', player2: g.racers[1] }, g.assets);
      shots.split = join();
      // The judges review modal is solid: its panel hides the race completely.
      const review = { ...g, mode: 'RACING', raceTime: 72.3, sessionMode: 'CONTEST', raceJudgesReview: true };
      const panelAlpha = () => g.renderer.hudCtx.getImageData(110, 150, 1, 1).data[3];
      g.renderer.clearHud();
      renderHUD43(g.renderer.hudCtx, review, g.assets);
      shots.review = join();
      const solid = [panelAlpha()];
      g.renderer.clearHud();
      renderSplitScreenHUD43(g.renderer.hudCtx, { ...review, player2Active: true, player2: g.racers[1] }, g.assets);
      shots['review-split'] = join();
      solid.push(panelAlpha());
      // Held Tab: a strip that ends above the standings and map the menus draw.
      g.renderer.clearHud();
      renderHUD43(g.renderer.hudCtx, { ...review, raceInfoExpanded: true }, g.assets);
      shots['review-tab'] = join();
      solid.push(g.renderer.hudCtx.getImageData(20, 10, 1, 1).data[3]);
      const listTop = (await import('/src/hud-43.js')).RACE_INFO_43.list.y;
      const stripClear = g.renderer.hudCtx.getImageData(200, listTop, 1, 1).data[3] < 255;
      // Blank view check: many colours, not one flat fill.
      const c = document.createElement('canvas'); c.width = 400; c.height = 300;
      const x = c.getContext('2d'); const im = new Image(); im.src = shots['race-roll0']; await im.decode(); x.drawImage(im, 0, 0);
      const d = x.getImageData(0, 0, 400, 300).data; const seen = new Set();
      for (let i = 0; i < d.length; i += 4) seen.add(d[i] << 16 | d[i + 1] << 8 | d[i + 2]);
      const edge = [0, 299].map((row) => { const s = new Set(); for (let i = 0; i < 400; i++) { const k = (row * 400 + i) * 4; s.add(d[k] << 16 | d[k + 1] << 8 | d[k + 2]); } return s.has(0) && s.size === 1 ? 0 : s.size; });
      return { gl: g.renderer.isWebGL, shots, colors: seen.size, edge, solid, stripClear, missing: [...T.missing] };
    })()`);
    check(Boolean(r.gl) === webgl, `${tag}: expected renderer in use`);
    check(r.colors > 200 && r.edge.every((n) => n > 0), `${tag}: the race view fills 400x300 (${r.colors} colours, edges ${r.edge})`);
    check(r.solid.every((a) => a === 255), `${tag}: the judges review modal is solid (alpha ${r.solid})`);
    check(r.stripClear, `${tag}: the review strip leaves room for the held standings`);
    check(!r.missing.length, `${tag}: HUD characters without a glyph: ${r.missing.join(' ')}`);
    for (const [k, v] of Object.entries(r.shots)) save(`${tag}-${k}`, v);
    check(!b.errors.length, `${tag} page errors: ${b.errors.slice(0, 3)}`);
  } finally {
    await b.close();
  }
}

const srv = await startGameServer();
try {
  const url = srv.baseUrl;
  const jobs = Object.entries({
    'menus 1': () => menus(url, 0, 3), 'menus 2': () => menus(url, 1, 3), 'menus 3': () => menus(url, 2, 3),
    input: () => input(url), drive: () => drive(url), views: async () => { await race(url, true); await race(url, false); },
  });
  const worker = async () => {
    while (jobs.length) {
      const [name, run] = jobs.shift();
      const t0 = Date.now();
      try { await run(); } catch (err) { check(false, `${name}: ${err.stack || err}`); }
      console.log(`${name}: ${((Date.now() - t0) / 1000).toFixed(0)} s`);
    }
  };
  await Promise.all([worker(), worker(), worker()]); // more browsers at once starve each other
} finally {
  srv.close();
}
console.log(`${passed} checks passed, ${failures.length} failed${OUT ? `; pictures in ${OUT}` : ''}`);
process.exitCode = failures.length ? 1 : 0;
