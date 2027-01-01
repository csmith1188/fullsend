// Map editor workspace modes (Editing, Studio, Chunks) and the chunk grid.
//   node tools/test-map-editor-modes.mjs                 both parts
//   node tools/test-map-editor-modes.mjs --part model    mode and grid logic only (no browser)
//   node tools/test-map-editor-modes.mjs --part page     the real page in headless Chrome only
//   add --shots DIR to write a screenshot of each mode
// The page test answers chunk saves itself, so nothing under custom-chunks/ is written.

import assert from 'node:assert/strict';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';
import { launchBrowser } from './test-support/game-browser.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const shotsAt = process.argv.indexOf('--shots');
const partAt = process.argv.indexOf('--part');
const PART = partAt > 0 ? process.argv[partAt + 1] : 'all';
assert.ok(['all', 'model', 'page'].includes(PART), `unknown part ${PART}`);
const SHOTS = shotsAt > 0 ? path.resolve(process.argv[shotsAt + 1]) : null;

// The editor's modules import '/shared/...', the editor server's mount of public/src.
const SHARED = new URL('../public/src/', import.meta.url);
registerHooks({
  resolve: (spec, ctx, next) => next(spec.startsWith('/shared/') ? new URL(spec.slice(8), SHARED).href : spec, ctx),
});
const { UI_MODES, toolForUiMode } = await import('./map-editor/public/ui-modes.js');
const G = await import('./map-editor/public/chunk-grid.js');
const { CHUNK_SIZE, generateChunkLayers, getStarterChunkDef, rotateChunkLayers } = await import('../public/src/map-chunks.js');

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log(`  ok  ${name}`);
}

if (PART !== 'page') await modelChecks();
if (PART !== 'model') await pageChecks();
console.log(`\n${passed} checks passed`);

// ---------------------------------------------------------------------------
async function modelChecks() {
  console.log('Modes');
  await test('Studio has gates and doodads but no mapping tools', () => {
    const { tools } = UI_MODES.studio;
    for (const t of ['gates', 'cutcam', 'props', 'structure']) assert.ok(tools.includes(t), t);
    for (const t of ['track', 'height', 'mud', 'scenery', 'spline']) assert.ok(!tools.includes(t), t);
    assert.equal(tools[0], 'gates');
  });
  await test('a mode reopens its last tool, never one it does not have', () => {
    assert.equal(toolForUiMode('studio', 'cutcam'), 'cutcam');
    assert.equal(toolForUiMode('studio', 'height'), 'gates');
    assert.equal(toolForUiMode('edit', undefined), 'track');
  });

  // ---------------------------------------------------------------------------
  console.log('Chunk grid');
  function docOf(id) {
    const def = getStarterChunkDef(id);
    const made = generateChunkLayers(def);
    return { made, doc: G.makeChunkDoc(def, { ...made, height: made.heightValues }) };
  }
  const starters = Object.fromEntries(['straight', 'corner'].map((id) => [id, docOf(id)]));
  const freshDocs = () => new Map(Object.entries(starters).map(([id, { made }]) => {
    const def = getStarterChunkDef(id);
    return [id, G.makeChunkDoc(def, { ...made, height: made.heightValues })];
  }));
  const canvasFor = (cells, docs, key) => {
    const bounds = G.gridBounds(cells);
    const words = new Uint32Array(bounds.width * bounds.height);
    for (const c of cells) G.blitCell(docs.get(c.id), c, key, words, bounds);
    return { bounds, words };
  };

  await test('cells are drawn exactly as the game rotates chunks', () => {
    const docs = freshDocs();
    for (let turns = 0; turns < 4; turns++) {
      const cells = [{ cx: 1, cy: 1, id: 'corner', turns }];
      const expected = rotateChunkLayers({ ...starters.corner.made, heightRgba: starters.corner.made.heightRgba }, turns);
      assert.deepEqual(canvasFor(cells, docs, 'surface').words, G.asWords(expected.surface), `surface ${turns}`);
      assert.deepEqual(canvasFor(cells, docs, 'height').words, G.asWords(expected.heightValues), `height ${turns}`);
    }
  });
  await test('an untouched canvas changes no chunk', () => {
    const docs = freshDocs();
    const cells = [{ cx: 0, cy: 0, id: 'corner', turns: 1 }, { cx: 1, cy: 0, id: 'straight', turns: 3 }];
    for (const key of G.LAYER_KEYS) {
      const { bounds, words } = canvasFor(cells, docs, key);
      assert.equal(G.commitLayer(cells, docs, key, words, bounds).size, 0, key);
    }
    assert.ok([...docs.values()].every((d) => !d.dirty));
  });
  await test('a stroke across two copies of a chunk keeps both halves', () => {
    const docs = freshDocs();
    const cells = [{ cx: 0, cy: 0, id: 'straight', turns: 0 }, { cx: 0, cy: 1, id: 'straight', turns: 0 }];
    const { bounds, words } = canvasFor(cells, docs, 'surface');
    const at = (x, y) => y * bounds.width + x;
    words[at(300, CHUNK_SIZE - 1)] = 0xff112233;
    words[at(300, CHUNK_SIZE)] = 0xff445566;
    assert.deepEqual([...G.commitLayer(cells, docs, 'surface', words, bounds)], [['straight', { x0: 300, y0: 0, x1: 300, y1: CHUNK_SIZE - 1 }]]);
    const saved = docs.get('straight').layers.surface;
    assert.equal(saved[(CHUNK_SIZE - 1) * CHUNK_SIZE + 300], 0xff112233);
    assert.equal(saved[300], 0xff445566);
    assert.ok(docs.get('straight').dirty && !docs.get('corner').dirty);
  });
  await test('paint on a turned chunk lands turned back', () => {
    const docs = freshDocs();
    const cells = [{ cx: 0, cy: 0, id: 'straight', turns: 1 }];
    const { bounds, words } = canvasFor(cells, docs, 'visual');
    // (x, y) -> (size-1-y, x): authored (10, 20) is drawn at (1003, 10)
    words[10 * bounds.width + (CHUNK_SIZE - 1 - 20)] = 0xffabcdef;
    G.commitLayer(cells, docs, 'visual', words, bounds);
    assert.equal(docs.get('straight').layers.visual[20 * CHUNK_SIZE + 10], 0xffabcdef);
  });
  await test('empty cells stay empty', () => {
    const cells = [{ cx: 0, cy: 0, id: 'straight', turns: 0 }, { cx: 1, cy: 1, id: 'straight', turns: 0 }];
    const docs = freshDocs();
    const { bounds, words } = canvasFor(cells, docs, 'surface');
    words[5 * bounds.width + CHUNK_SIZE + 5] = 0xffffffff;
    assert.equal(G.clearHoles(cells, words, bounds).length, 1);
    assert.equal(G.clearHoles(cells, words, bounds).length, 0);
    assert.equal(words[5 * bounds.width + CHUNK_SIZE + 5], 0);
    assert.notEqual(words[5 * bounds.width + 5], 0);
  });

  const pole = (x, y, extra = {}) => ({ x, y, angle: 0, height: 32, image: 'a.png', ...extra });
  await test('props go to the chunk they stand on, in its own frame', () => {
    const docs = freshDocs();
    const cells = [{ cx: 0, cy: 0, id: 'straight', turns: 0 }, { cx: 1, cy: 0, id: 'corner', turns: 1 }];
    const bounds = G.gridBounds(cells);
    const mapDef = { ...G.composeProps(cells, docs, bounds) };
    mapDef.flagPoles.push(pole(CHUNK_SIZE + 800, 100, { id: 'flagPole-1', bindings: [] }));
    assert.deepEqual([...G.commitProps(cells, docs, mapDef, bounds)], ['corner']);
    assert.deepEqual(docs.get('corner').def.flagPoles, [pole(100, CHUNK_SIZE - 800, { angle: 270 })]);
    const again = G.composeProps(cells, docs, bounds).flagPoles;
    assert.deepEqual([again.length, again[0].x, again[0].y, again[0].angle], [1, CHUNK_SIZE + 800, 100, 0]);
  });
  await test('a prop dragged between two copies moves instead of doubling', () => {
    const docs = freshDocs();
    docs.get('straight').def.flagPoles = [pole(200, 900)];
    const cells = [{ cx: 0, cy: 0, id: 'straight', turns: 0 }, { cx: 0, cy: 1, id: 'straight', turns: 0 }];
    const bounds = G.gridBounds(cells);
    const mapDef = G.composeProps(cells, docs, bounds);
    assert.equal(mapDef.flagPoles.length, 2);
    mapDef.flagPoles[0].y = CHUNK_SIZE + 50;
    G.commitProps(cells, docs, mapDef, bounds);
    assert.deepEqual(docs.get('straight').def.flagPoles, [pole(200, 50)]);
  });
  await test('undo restores the same prop change in every copy once', () => {
    const a = pole(10, 10);
    const b = pole(20, 20);
    assert.deepEqual(G.mergePropLists([b], [[a], [a]]).list, [a]);
    assert.deepEqual(G.mergePropLists([], [[a], [a]]).list, [a]);
    assert.deepEqual(G.mergePropLists([a, b], [[a, b], [b]]).list, [b]);
    assert.equal(G.mergePropLists([a, b], [[a, b], [b, a]]).changed, false);
  });
  await test('a new chunk is turned to join its neighbours', () => {
    const docs = freshDocs();
    const cells = [{ cx: 1, cy: 1, id: 'straight', turns: 0 }];
    assert.equal(G.bestTurns('straight', 1, 2, cells, docs), 0);
    const turns = G.bestTurns('corner', 1, 0, cells, docs); // needs a road out of its south edge
    const seams = G.gridSeams([...cells, { cx: 1, cy: 0, id: 'corner', turns }], docs);
    assert.equal(seams.filter((s) => s.status === 'joined').length, 1);
    assert.equal(seams.filter((s) => s.status === 'blocked').length, 0);
    const crossed = G.gridSeams([...cells, { cx: 1, cy: 0, id: 'straight', turns: 1 }], docs);
    assert.equal(crossed.filter((s) => s.status === 'blocked').length, 1);
  });
  await test('a copy is a separate chunk with a free name', () => {
    const docs = freshDocs();
    const id = G.uniqueChunkId('straight-copy', new Set(['straight-copy', 'straight-copy-2']));
    assert.equal(id, 'straight-copy-3');
    const copy = G.copyChunkDoc(docs.get('straight'), id);
    copy.layers.visual[0] = 1;
    assert.equal(copy.def.id, id);
    assert.notEqual(docs.get('straight').layers.visual[0], 1);
  });

}

  // ---------------------------------------------------------------------------
async function pageChecks() {
  console.log('Editor page');
  const PORT = 20000 + Math.floor(Math.random() * 20000);
  const server = spawn(process.execPath, [path.join(ROOT, 'tools/map-editor/server.mjs')], {
    env: { ...process.env, MAP_EDITOR_PORT: String(PORT) },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((resolve, reject) => {
    server.stdout.on('data', (d) => String(d).includes('running at') && resolve());
    server.once('exit', (code) => reject(new Error(`Map editor exited (${code})`)));
  });
  const page = await launchBrowser({ width: 1280, height: 800 });
  try {
    const { evalJs, waitFor, click, key } = page;
    const shot = (name) => (SHOTS ? page.screenshot(path.join(SHOTS, `${name}.png`)) : null);
    const ED = 'window.FullSendMapEditor';
    const open = async () => {
      await page.send('Page.navigate', { url: `http://127.0.0.1:${PORT}/` });
      await waitFor(`${ED} && ${ED}.state.mapDef && document.body.dataset.uiMode`, 'editor boot');
    };
    const visible = (sel) => evalJs(`[...document.querySelectorAll(${JSON.stringify(sel)})].some((e) => e.getClientRects().length > 0)`);
    const press = (sel) => evalJs(`document.querySelector(${JSON.stringify(sel)}).click()`);
    /** A real mouse click on an element: fails if something covers it or it is off screen. */
    const mouse = async (sel) => {
      const [x, y] = await evalJs(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.scrollIntoView({ block: 'nearest' });
        const r = e.getBoundingClientRect(); const p = [r.x + r.width / 2, r.y + r.height / 2];
        if (!e.contains(document.elementFromPoint(...p))) throw new Error('not clickable: ' + ${JSON.stringify(sel)}); return p; })()`);
      await click(x, y);
    };
    const worldClick = async (x, y) => {
      const p = await evalJs(`(() => { const r = document.getElementById('canvas-2d').getBoundingClientRect(); const v = ${ED}.state.view;
        return [r.x + v.panX + ${x} * v.zoom, r.y + v.panY + ${y} * v.zoom]; })()`);
      await click(...p);
    };
    const gridReady = () => waitFor(`${ED}.state.source === 'chunk' && ${ED}.state.mapDef && ${ED}.state.mapCanvas`, 'chunk grid');
    const tools = () => evalJs(`[...document.querySelectorAll('#mode-buttons .mode-btn')].filter((b) => b.getClientRects().length).sort((a, b) => a.style.order - b.style.order).map((b) => b.dataset.mode)`);
    const MAP_INFO = ['#meta-id', '#btn-add-branch', '#btn-add-pit'];

    await open();
    await evalJs('localStorage.clear()');
    await open();
    await waitFor(`document.querySelector('#toast').textContent.startsWith('Loaded')`, 'first map');

    await test('all three mode buttons are on screen at 1280, 1024 and 800 px', async () => {
      for (const w of [1280, 1024, 800]) {
        await page.setSize(w, 800);
        for (const m of ['edit', 'studio', 'chunk']) {
          const ok = await evalJs(`(() => { const r = document.querySelector('[data-ui-mode="${m}"]').getBoundingClientRect(); return r.width > 0 && r.right <= innerWidth && r.bottom <= innerHeight; })()`);
          assert.ok(ok, `${m} at ${w}`);
        }
        const last = await evalJs(`document.getElementById('btn-toggle-3d').getBoundingClientRect().right <= innerWidth`);
        assert.ok(last, `3D View button at ${w}`);
      }
      await page.setSize(1280, 800);
    });

    await test('Editing shows map info, branches and pits, not studio or chunk panels', async () => {
      assert.deepEqual(await tools(), UI_MODES.edit.tools);
      for (const s of MAP_INFO) assert.ok(await visible(s), s);
      for (const s of ['#studio-gate-list', '#weather-controller-panel', '#chunk-board', '#btn-save-chunks']) assert.ok(!(await visible(s)), s);
      await shot('editing');
    });

    const mapId = await evalJs(`${ED}.state.mapDef.id`);
    await test('Studio swaps map info for gates, doodads and weather', async () => {
      await mouse('[data-ui-mode="studio"]');
      assert.deepEqual(await tools(), UI_MODES.studio.tools);
      for (const s of [...MAP_INFO, '#brush-shape-buttons', '#chunk-board', '[data-layer-vis="height"]']) assert.ok(!(await visible(s)), s);
      for (const s of ['#btn-studio-new-gate', '#studio-doodad-list', '#weather-controller-panel', '#gate-tool-buttons']) assert.ok(await visible(s), s);
    });
    await test('a gate drawn in Studio is listed, and its list row selects it', async () => {
      await mouse('#btn-studio-new-gate');
      for (const [x, y] of [[300, 300], [420, 300], [420, 420]]) await worldClick(x, y);
      await key('Enter', 'Enter');
      assert.equal(await evalJs(`${ED}.state.mapDef.triggerGates.length`), 1);
      assert.equal(await evalJs(`document.querySelectorAll('#studio-gate-list .outline-row.active').length`), 1);
      await press('#mode-buttons [data-mode="props"]');
      assert.equal(await evalJs(`document.querySelectorAll('#studio-gate-list .outline-row.active').length`), 0);
      await mouse('#studio-gate-list .outline-row');
      assert.equal(await evalJs(`${ED}.state.mode`), 'gates');
      assert.ok(await visible('#btn-gate-delete'));
    });
    await test('a doodad row opens that doodad with its trigger bindings', async () => {
      await press('#mode-buttons [data-mode="props"]');
      await press('#prop-kind-buttons [data-prop-kind="lightpost"]');
      await press('#prop-tool-buttons [data-ptool="place"]');
      await worldClick(600, 300);
      await press('#mode-buttons [data-mode="gates"]');
      await mouse('#studio-doodad-list [data-kind="lightpost"]');
      assert.equal(await evalJs(`${ED}.state.mode`), 'props');
      assert.ok(await visible('#doodad-bindings button'));
      await press('#doodad-bindings button');
      assert.match(await evalJs(`document.querySelector('#studio-gate-list .outline-row').textContent`), /1 trigger/);
      await shot('studio');
    });

    await test('a POI zone can be placed, moved, resized, retargeted and undone', async () => {
      const zones = () => evalJs(`${ED}.state.mapDef.poiZones`);
      const change = (id, value, prop = 'value') => evalJs(`(() => { const e = document.getElementById('${id}'); e.${prop} = ${JSON.stringify(value)}; e.dispatchEvent(new Event('change')); })()`);
      const drag = async (from, to) => {
        const at = await evalJs(`(() => { const r = document.getElementById('canvas-2d').getBoundingClientRect(); const v = ${ED}.state.view;
          return ${JSON.stringify([from, to])}.map(([x, y]) => [r.x + v.panX + x * v.zoom, r.y + v.panY + y * v.zoom]); })()`);
        const send = (type, [x, y], buttons) => page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons, clickCount: 1 });
        await send('mousePressed', at[0], 1);
        await send('mouseMoved', at[1], 1);
        await send('mouseReleased', at[1], 0);
      };
      await press('#mode-buttons [data-mode="props"]');
      await press('#prop-kind-buttons [data-prop-kind="poizone"]');
      await press('#prop-tool-buttons [data-ptool="place"]');
      await worldClick(500, 600);
      let [z] = await zones();
      assert.ok(Math.hypot(z.x - 500, z.y - 600) < 3 && z.place === 'garage' && z.radius === 24 && z.marker);
      assert.ok(await visible('#poi-warning'), 'a race map says its zones do nothing');

      await drag([500, 600], [560, 640]);
      [z] = await zones();
      assert.ok(Math.hypot(z.x - 560, z.y - 640) < 4, `moved to ${z.x}, ${z.y}`);
      await drag([z.x + z.radius, z.y], [z.x + 60, z.y]);
      [z] = await zones();
      assert.ok(Math.abs(z.radius - 60) <= 5, `radius ${z.radius}`);

      assert.equal(await evalJs(`document.getElementById('poi-place').options.length`), 10);
      await change('poi-place', 'ace');
      await change('poi-marker', false, 'checked');
      [z] = await zones();
      assert.deepEqual([z.place, z.marker], ['ace', false]);
      assert.match(await evalJs(`document.querySelector('#studio-doodad-list [data-kind="poizone"]').textContent`), /ACE/);
      await press('#btn-undo');
      await press('#btn-undo');
      [z] = await zones();
      assert.deepEqual([z.place, z.marker], ['garage', true]);
      await shot('poi-zones');
    });
    await test('a prop can be placed inside a POI zone', async () => {
      await press('#prop-kind-buttons [data-prop-kind="flagpole"]');
      const before = await evalJs(`${ED}.state.mapDef.flagPoles.length`);
      await worldClick(575, 655);
      assert.equal(await evalJs(`${ED}.state.mapDef.flagPoles.length`), before + 1);
      await press('#prop-kind-buttons [data-prop-kind="poizone"]');
    });

    await test('Chunks opens the grid with its own sidebar and sets the map aside', async () => {
      await mouse('[data-ui-mode="chunk"]');
      await gridReady();
      assert.deepEqual(await tools(), UI_MODES.chunk.tools);
      for (const s of [...MAP_INFO, '#studio-gate-list', '#map-select', '#btn-overwrite-game']) assert.ok(!(await visible(s)), s);
      for (const s of ['#chunk-board', '#chunk-library', '#btn-save-chunks', '#brush-shape-buttons']) assert.ok(await visible(s), s);
      assert.equal(await evalJs(`document.querySelectorAll('.chunk-cell:not(.empty)').length`), 1);
    });
    await test('clicking empty cells places chunks', async () => {
      assert.match(await evalJs(`document.getElementById('chunk-selected-label').textContent`), /^straight/);
      await mouse('[data-cell="1,2"]');
      await waitFor(`${ED}.state.height === 2048`, 'second chunk');
      await mouse('#chunk-library [data-chunk="corner"]');
      await mouse('[data-cell="1,0"]');
      await waitFor(`${ED}.state.height === 3072`, 'third chunk');
      assert.equal(await evalJs(`document.querySelectorAll('.seam.joined').length`), 2);
      assert.equal(await evalJs(`document.querySelectorAll('.seam.blocked').length`), 0);
      assert.ok(await evalJs(`Boolean(${ED}.track3D)`), '3D preview has a track');
    });
    await test('painting one copy paints the other, and undo takes both back', async () => {
      const px = (x, y) => evalJs(`[...${ED}.state.surfaceImageData.data.slice((${y} * ${ED}.state.width + ${x}) * 4, (${y} * ${ED}.state.width + ${x}) * 4 + 3)].join()`);
      await press('#mode-buttons [data-mode="track"]');
      await press('#surface-swatches .swatch-btn:last-child');
      const before = await px(200, 1024 + 500);
      await worldClick(200, 1024 + 500);
      const painted = await px(200, 1024 + 500);
      assert.notEqual(painted, before);
      assert.equal(await px(200, 2048 + 500), painted);
      assert.match(await evalJs(`document.getElementById('btn-save-chunks').textContent`), /\(1\)/);
      await press('#btn-undo');
      assert.equal(await px(200, 1024 + 500), before);
      assert.equal(await px(200, 2048 + 500), before);
      await press('#btn-redo');
      assert.equal(await px(200, 2048 + 500), painted);
    });
    await test('a prop placed on one copy appears on the other', async () => {
      await press('#mode-buttons [data-mode="props"]');
      assert.ok(!(await visible('[data-prop-kind="poizone"]')) && !(await visible('[data-prop-panel="poizone"]')), 'no POI zones on chunks');
      await press('#prop-kind-buttons [data-prop-kind="flagpole"]');
      await press('#prop-tool-buttons [data-ptool="place"]');
      await worldClick(250, 2048 + 300);
      assert.deepEqual(await evalJs(`${ED}.state.mapDef.flagPoles.map((p) => [Math.round(p.x / 10), Math.round(p.y / 10)]).sort()`), [[25, 132], [25, 235]]);
      await shot('chunks');
    });
    await test('Edit Alone opens one chunk with its spline tool; the grid comes back', async () => {
      assert.ok(await evalJs(`document.querySelector('[data-mode="spline"]').disabled`));
      await mouse('#btn-chunk-alone');
      assert.deepEqual(await evalJs(`[${ED}.state.width, ${ED}.state.height]`), [1024, 1024]);
      await mouse('[data-mode="spline"]');
      assert.equal(await evalJs(`${ED}.state.mode`), 'spline');
      assert.ok((await evalJs(`${ED}.state.mapDef.controlPoints.length`)) >= 2);
      await shot('chunk-alone');
      await mouse('#btn-chunk-alone');
      assert.equal(await evalJs(`${ED}.state.height`), 3072);
      assert.equal(await evalJs(`${ED}.state.mode`), 'track');
    });
    await test('saving sends each changed chunk once, in its own orientation', async () => {
      await evalJs(`window.__saves = []; window.__fetch = window.fetch; window.fetch = (u, o) => (o && o.method === 'POST'
        ? (window.__saves.push({ u, body: JSON.parse(o.body) }), Promise.resolve(new Response('{"ok":true}', { headers: { 'Content-Type': 'application/json' } })))
        : window.__fetch(u, o)); 0`);
      await mouse('#btn-save-chunks');
      await waitFor(`document.getElementById('btn-save-chunks').textContent === 'Save Chunks'`, 'saved');
      const saves = await evalJs(`window.__saves.map((s) => ({ u: s.u, layers: Object.keys(s.body.layers).sort(), def: s.body.chunkDef }))`);
      assert.deepEqual(saves.map((s) => s.u), ['/api/chunks/straight']);
      assert.deepEqual(saves[0].layers, ['height', 'map', 'mud', 'preview', 'scenery', 'surface']);
      assert.equal(saves[0].def.flagPoles.length, 1);
      for (const k of ['chunked', 'workspace', 'triggerGates', 'poiZones', 'weatherController', 'cup']) assert.ok(!(k in saves[0].def), k);
      await evalJs('window.fetch = window.__fetch; 0');
    });
    await test('the map returns from Chunks as it was left, undo included', async () => {
      await mouse('[data-ui-mode="edit"]');
      const s = await evalJs(`(({ source, mapDef, width, dirty, undoStack }) => ({ source, id: mapDef.id, width, size: mapDef.size, dirty, undo: undoStack.length, gates: mapDef.triggerGates.length }))(${ED}.state)`);
      assert.equal(s.id, mapId);
      assert.equal(s.width, s.size);
      assert.equal(s.source, 'game');
      assert.ok(s.dirty && s.undo >= 2 && s.gates === 1);
    });
    await test('the editor reopens in the last mode', async () => {
      await mouse('[data-ui-mode="studio"]');
      await open();
      await waitFor(`document.body.dataset.uiMode === 'studio'`, 'studio after reload');
    });
    await test('no page errors', () => assert.deepEqual(page.errors, []));
  } finally {
    await page.close();
    server.removeAllListeners('exit');
    server.kill();
  }
}
