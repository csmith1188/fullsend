// Chunks mode: lay saved chunks out on a 3x3 grid, edit across their seams, or open one alone
// to reshape its road. The grid model and the way edits get back to each chunk are in
// chunk-grid.js; this file is the panel, the canvas hand-over and the API calls.

import {
  CHUNK_MAX_HEIGHT,
  CHUNK_SIZE,
  CHUNK_TYPES,
  edgeDelta,
  generateChunkLayers,
  getStarterChunkDef,
  makeChunkDef,
  rotateChunkDef,
  socketLocalPoint,
  validateChunkDef,
} from '/shared/map-chunks.js';
import { ensureMapDoodads } from '/shared/doodads.js';
import { decodeHeightValues, encodeHeightValues } from '/shared/height-codec.js';
import { renderFinalPreviewCanvas } from './brushes.js';
import { preloadPreviewImages } from './preview-props.js';
import {
  GRID_SIDE,
  LAYER_KEYS,
  PROP_KEYS,
  asWords,
  bestTurns,
  blitCell,
  boxOnCanvas,
  cellAt,
  cellOrigin,
  cellProps,
  chunkDefFromCanvas,
  clearHoles,
  commitLayer,
  commitProps,
  composeProps,
  copyChunkDoc,
  gridBounds,
  gridSeams,
  makeChunkDoc,
  propSignature,
  touchDoc,
  uniqueChunkId,
} from './chunk-grid.js';

const $ = (id) => document.getElementById(id);
const CHUNK_ID_RE = /^[a-z0-9][a-z0-9-_]{0,63}$/;
const THUMB_SIZE = 72;
/** Editor snapshot keys -> chunk layer keys */
const LAYER_OF_SNAPSHOT = { map: 'visual', surface: 'surface', mud: 'mud', scenery: 'scenery', height: 'height' };
const SEAM_COLOR = { joined: '#4fd37a', blocked: '#ff5b6b', open: '#f5c542' };

function wordsToBytes(words) {
  return new Uint8ClampedArray(words.buffer, words.byteOffset, words.byteLength);
}

function wordsToFloats(words) {
  return new Float32Array(words.buffer, words.byteOffset, words.length);
}

function canvasFromBytes(bytes) {
  const c = document.createElement('canvas');
  c.width = CHUNK_SIZE;
  c.height = CHUNK_SIZE;
  c.getContext('2d').putImageData(new ImageData(bytes, CHUNK_SIZE, CHUNK_SIZE), 0, 0);
  return c;
}

async function fetchJson(url, options) {
  const res = await fetch(url, options);
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

export function bootChunkEditor(api) {
  const { state } = api;
  const grid = {
    docs: new Map(), // every chunk opened this session, saved or not
    cells: [],
    library: [], // rows from /api/chunks
    picked: null, // library chunk that an empty cell click places
    selected: null, // { cx, cy }
    alone: false, // the selected cell fills the canvas
    bounds: null,
    onCanvas: [], // cells the canvas shows
    busy: false,
    job: null, // promise of the running operation
    thumbs: new Map(), // id -> { rev, url }
  };

  const active = () => state.uiMode === 'chunk';
  const selectedCell = () => grid.selected && cellAt(grid.cells, grid.selected.cx, grid.selected.cy);
  /** One chunk on the canvas: its road spline can be edited too. */
  const isSolo = () => grid.onCanvas.length === 1;
  const takenIds = () => new Set([...grid.library.map((r) => r.id), ...grid.docs.keys()]);
  const dirtyDocs = () => [...grid.docs.values()].filter((d) => d.dirty);

  // -------------------------------------------------------------------------
  // Loading
  // -------------------------------------------------------------------------
  async function refreshLibrary() {
    const { ok, data } = await fetchJson('/api/chunks');
    if (!ok) throw new Error(data.error || 'Could not list chunks');
    grid.library = data.chunks || [];
    if (!grid.picked && grid.library.length) {
      grid.picked = (grid.library.find((r) => r.id === 'straight') || grid.library[0]).id;
    }
  }

  function generatedDoc(def, opts) {
    const made = generateChunkLayers(def);
    return makeChunkDoc(def, { ...made, height: made.heightValues }, opts);
  }

  async function readLayer(url) {
    if (!url) return new Uint8ClampedArray(CHUNK_SIZE * CHUNK_SIZE * 4);
    const img = await api.loadImg(url);
    const c = document.createElement('canvas');
    c.width = CHUNK_SIZE;
    c.height = CHUNK_SIZE;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, CHUNK_SIZE, CHUNK_SIZE);
    return ctx.getImageData(0, 0, CHUNK_SIZE, CHUNK_SIZE).data;
  }

  async function openDoc(id) {
    if (grid.docs.has(id)) return grid.docs.get(id);
    const { ok, status, data } = await fetchJson(`/api/chunks/${encodeURIComponent(id)}`);
    let doc;
    if (ok && data.layerUrls.map && data.layerUrls.surface && data.layerUrls.height) {
      const u = data.layerUrls;
      const [visual, surface, mud, scenery, heightRgba] = await Promise.all(
        [u.map, u.surface, u.mud, u.scenery, u.height].map(readLayer)
      );
      const height = new Float32Array(decodeHeightValues(heightRgba, CHUNK_SIZE, CHUNK_SIZE, data.chunkDef));
      doc = makeChunkDoc({ ...data.chunkDef, id }, { visual, surface, mud, scenery, height });
    } else if (ok) {
      doc = generatedDoc({ ...data.chunkDef, id });
    } else {
      const starter = status === 404 && getStarterChunkDef(id);
      if (!starter) throw new Error(data.error || `Chunk '${id}' did not load`);
      doc = generatedDoc(starter);
    }
    grid.docs.set(id, doc);
    return doc;
  }

  /** One grid operation at a time; a second click while a chunk loads is ignored. */
  function run(fn) {
    if (!grid.busy) grid.job = runNow(fn);
    return grid.job;
  }

  async function runNow(fn) {
    grid.busy = true;
    try {
      await fn();
    } catch (err) {
      console.error(err);
      api.showToast(err.message, 3600);
    } finally {
      grid.busy = false;
      if (active()) renderPanels();
    }
  }

  // -------------------------------------------------------------------------
  // Canvas
  // -------------------------------------------------------------------------
  function canvasWords(key) {
    if (key === 'height') return asWords(state.heightFloat);
    return asWords({
      visual: state.mapImageData,
      surface: state.surfaceImageData,
      mud: state.mudImageData,
      scenery: state.sceneryImageData,
    }[key].data);
  }

  function canvasDef() {
    const { bounds, onCanvas } = grid;
    if (isSolo()) {
      const [cell] = onCanvas;
      const def = rotateChunkDef(structuredClone(grid.docs.get(cell.id).def), cell.turns);
      return { ...def, chunked: true, cup: 'chunk', laps: 0, size: CHUNK_SIZE, pitStrips: [] };
    }
    const def = {
      id: 'chunk-grid',
      name: 'CHUNK GRID',
      chunked: true,
      workspace: true,
      cup: 'chunk',
      laps: 0,
      size: Math.max(bounds.width, bounds.height),
      maxHeight: Math.max(CHUNK_MAX_HEIGHT, ...onCanvas.map((c) => grid.docs.get(c.id).def.maxHeight || 0)),
      heightEncoding: 'rg16',
      controlPoints: [],
      branches: [],
      pitStrips: [],
      chunkSockets: [],
      chunkSplines: [],
      ...composeProps(onCanvas, grid.docs, bounds),
    };
    for (const cell of onCanvas) {
      const o = cellOrigin(cell, bounds);
      const turned = rotateChunkDef(grid.docs.get(cell.id).def, cell.turns);
      def.chunkSplines.push({
        controlPoints: turned.controlPoints.map((p) => ({ ...p, x: p.x + o.x, y: p.y + o.y })),
        trackHalfWidth: turned.trackHalfWidth,
        wallOffset: turned.wallOffset,
      });
      for (const s of turned.sockets) {
        const p = socketLocalPoint(s.edge);
        def.chunkSockets.push({ ...s, x: p.x + o.x, y: p.y + o.y });
      }
    }
    return def;
  }

  /** Put the current cells on the canvas. The layout is new, so the undo history starts over. */
  function rebuildCanvas({ fit = true } = {}) {
    const cell = selectedCell();
    grid.onCanvas = grid.alone && cell ? [cell] : grid.cells.slice();
    grid.bounds = gridBounds(grid.onCanvas);
    api.resetDocument();
    api.allocateBuffers(grid.bounds.width, grid.bounds.height);
    for (const key of LAYER_KEYS) {
      const words = canvasWords(key);
      for (const c of grid.onCanvas) blitCell(grid.docs.get(c.id), c, key, words, grid.bounds);
    }
    state.source = 'chunk';
    state.mapDef = ensureMapDoodads(canvasDef());
    api.syncHeights();
    api.flushAllImageDataToCanvases();
    api.populateInspector();

    // The prop tools fill in defaults when they see a def. Take those as the starting point,
    // so they do not read as edits.
    if (isSolo()) {
      const [c] = grid.onCanvas;
      grid.docs.get(c.id).def = chunkDefFromCanvas(state.mapDef, c.turns);
    } else {
      const seen = new Set();
      for (const c of grid.onCanvas) {
        if (seen.has(c.id)) continue;
        seen.add(c.id);
        const doc = grid.docs.get(c.id);
        doc.def = { ...doc.def, ...cellProps(c, state.mapDef, grid.bounds) };
      }
    }

    state.dirty = dirtyDocs().length > 0;
    api.updateStatusSource();
    if (state.mode === 'spline' && !isSolo()) api.setMode('track');
    if (fit) api.fit2DView();
    api.sync3D(true);
    api.lookAt3D(roadStart());
    api.render2D();
  }

  /** Where the 3D camera starts: on the selected chunk's road, looking along it. */
  function roadStart() {
    const cell = (!grid.alone && selectedCell()) || grid.onCanvas[0];
    const o = cellOrigin(cell, grid.bounds);
    const pts = rotateChunkDef(grid.docs.get(cell.id).def, cell.turns).controlPoints;
    const [a, b] = pts;
    return { x: a.x + o.x, y: a.y + o.y, angle: Math.atan2(b.y - a.y, b.x - a.x) };
  }

  /** Put the picked prop back under the cursor after the prop lists were rebuilt. */
  function rebuildProps() {
    const held = PROP_KEYS.map((key) => {
      const item = state.mapDef[key][api.selectedProp(key)];
      return item ? { key, sig: propSignature(item) } : null;
    }).filter(Boolean);
    Object.assign(state.mapDef, composeProps(grid.onCanvas, grid.docs, grid.bounds));
    ensureMapDoodads(state.mapDef);
    for (const { key, sig } of held) {
      api.selectProp(key, state.mapDef[key].findIndex((p) => propSignature(p) === sig));
    }
  }

  /**
   * Called for every finished edit, undo and redo, before the editor records the result: move the
   * change into its chunks and show it in their other copies.
   */
  function commit(snapshotKeys) {
    if (!active() || !grid.onCanvas.length || !state.mapDef) return;
    const { onCanvas, docs, bounds } = grid;
    const copiesOf = (ids) => {
      const count = (id) => onCanvas.filter((c) => c.id === id).length;
      return onCanvas.filter((c) => ids.has(c.id) && count(c.id) > 1);
    };

    for (const snapshotKey of snapshotKeys.filter((k) => LAYER_OF_SNAPSHOT[k])) {
      const key = LAYER_OF_SNAPSHOT[snapshotKey];
      const words = canvasWords(key);
      const boxes = commitLayer(onCanvas, docs, key, words, bounds);
      const rects = clearHoles(onCanvas, words, bounds);
      for (const c of copiesOf(boxes)) {
        blitCell(docs.get(c.id), c, key, words, bounds, boxes.get(c.id));
        rects.push(boxOnCanvas(c, bounds, boxes.get(c.id)));
      }
      for (const rect of rects) {
        if (key === 'height') api.syncHeights(rect);
        api.flushDirtyRect([snapshotKey], rect);
      }
    }

    if (snapshotKeys.includes('mapDef')) {
      if (isSolo()) {
        const doc = docs.get(onCanvas[0].id);
        const def = chunkDefFromCanvas(state.mapDef, onCanvas[0].turns);
        if (JSON.stringify(def) !== JSON.stringify(doc.def)) {
          doc.def = def;
          touchDoc(doc);
        }
      } else {
        const total = (def) => PROP_KEYS.reduce((n, k) => n + def[k].length, 0);
        const standing = onCanvas.reduce((n, c) => n + total(cellProps(c, state.mapDef, bounds)), 0);
        const strays = total(state.mapDef) - standing;
        const copies = copiesOf(commitProps(onCanvas, docs, state.mapDef, bounds));
        if (strays > 0) api.showToast('Props need a chunk under them, so the one in the empty cell was removed', 3200);
        if (copies.length || strays > 0) {
          rebuildProps();
          api.sync3D(true); // painted layers are synced by the edit itself
        }
      }
    }
    renderPanels();
  }

  // -------------------------------------------------------------------------
  // Grid actions
  // -------------------------------------------------------------------------
  function changeLayout(fn) {
    fn();
    grid.alone = false;
    if (active()) rebuildCanvas();
  }

  function setCell(cx, cy, id) {
    const turns = bestTurns(id, cx, cy, grid.cells, grid.docs);
    const old = cellAt(grid.cells, cx, cy);
    if (old) Object.assign(old, { id, turns });
    else grid.cells.push({ cx, cy, id, turns });
    grid.selected = { cx, cy };
  }

  function clickBoard(cx, cy) {
    if (cellAt(grid.cells, cx, cy)) {
      if (grid.busy) return;
      grid.selected = { cx, cy };
      if (grid.alone) rebuildCanvas();
      renderPanels();
      api.render2D();
      return;
    }
    if (!grid.picked) {
      api.showToast('Pick a chunk in the library first', 2200);
      return;
    }
    run(async () => {
      const { id } = await openDoc(grid.picked);
      changeLayout(() => setCell(cx, cy, id));
    });
  }

  function replaceSelected() {
    const cell = selectedCell();
    if (!cell || !grid.picked) return;
    run(async () => {
      const { id } = await openDoc(grid.picked);
      changeLayout(() => setCell(cell.cx, cell.cy, id));
    });
  }

  function rotateSelected() {
    const cell = selectedCell();
    if (!cell || grid.busy) return;
    cell.turns = (cell.turns + 1) % 4;
    rebuildCanvas({ fit: false });
    renderPanels();
  }

  function removeSelected() {
    const cell = selectedCell();
    if (!cell || grid.busy || grid.cells.length < 2) return;
    changeLayout(() => {
      grid.cells = grid.cells.filter((c) => c !== cell);
      grid.selected = { cx: grid.cells[0].cx, cy: grid.cells[0].cy };
    });
    renderPanels();
  }

  function toggleAlone() {
    if (!selectedCell() || grid.busy) return;
    grid.alone = !grid.alone;
    rebuildCanvas();
    renderPanels();
  }

  function copySelected() {
    const cell = selectedCell();
    if (!cell || grid.busy) return;
    const id = uniqueChunkId(`${cell.id.slice(0, 51)}-copy`, takenIds());
    grid.docs.set(id, copyChunkDoc(grid.docs.get(cell.id), id));
    cell.id = id;
    grid.picked = id;
    rebuildCanvas({ fit: false });
    renderPanels();
    api.showToast(`This cell is now its own chunk, ${id}`, 2400);
  }

  function createChunk() {
    if (grid.busy) return;
    const input = $('new-chunk-id');
    const id = input.value.trim().toLowerCase();
    if (!CHUNK_ID_RE.test(id)) {
      api.showToast('Enter a lowercase chunk ID (e.g. s-bend)', 2800);
      return;
    }
    if (takenIds().has(id)) {
      api.showToast(`Chunk '${id}' already exists`, 2800);
      return;
    }
    const def = makeChunkDef(id, $('new-chunk-type').value, { name: id });
    grid.docs.set(id, generatedDoc(def, { dirty: true }));
    grid.picked = id;
    input.value = '';
    state.dirty = true;
    api.updateStatusSource();
    renderPanels();
    api.showToast(`Created ${id}. Click an empty cell to place it.`, 2600);
  }

  // -------------------------------------------------------------------------
  // Saving
  // -------------------------------------------------------------------------
  function layerPngs(doc) {
    const { def, layers } = doc;
    const bytes = Object.fromEntries(['visual', 'surface', 'mud', 'scenery'].map((k) => [k, wordsToBytes(layers[k])]));
    const heights = wordsToFloats(layers.height);
    const maxHeight = def.maxHeight || CHUNK_MAX_HEIGHT;
    const heightBytes = new Uint8ClampedArray(encodeHeightValues(heights, maxHeight, def.heightEncoding || 'rg16'));
    const png = (b) => canvasFromBytes(b).toDataURL('image/png');
    const preview = renderFinalPreviewCanvas({
      width: CHUNK_SIZE,
      height: CHUNK_SIZE,
      heightFloat: heights,
      mapImageData: new ImageData(bytes.visual, CHUNK_SIZE, CHUNK_SIZE),
      surfaceImageData: new ImageData(bytes.surface, CHUNK_SIZE, CHUNK_SIZE),
      sceneryImageData: new ImageData(bytes.scenery, CHUNK_SIZE, CHUNK_SIZE),
      mapDef: def,
    });
    return {
      map: png(bytes.visual),
      preview: preview.toDataURL('image/png'),
      surface: png(bytes.surface),
      height: png(heightBytes),
      mud: png(bytes.mud),
      scenery: png(bytes.scenery),
    };
  }

  function saveAll() {
    api.cancelGradeSession();
    const docs = dirtyDocs();
    if (!docs.length) {
      api.showToast('Every chunk is already saved', 1800);
      return;
    }
    run(async () => {
      const failed = [];
      for (const doc of docs) {
        const [problem] = validateChunkDef(doc.def);
        if (problem) {
          failed.push(`${doc.id}: ${problem}`);
          continue;
        }
        await preloadPreviewImages(doc.def);
        const { rev } = doc;
        const { ok, status, data } = await fetchJson(`/api/chunks/${encodeURIComponent(doc.id)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chunkDef: doc.def, layers: layerPngs(doc) }),
        });
        if (!ok) failed.push(`${doc.id}: ${data.error || status}`);
        else if (doc.rev === rev) doc.dirty = false;
      }
      await refreshLibrary();
      if (active()) {
        state.dirty = dirtyDocs().length > 0;
        api.updateStatusSource();
      }
      const saved = docs.length - failed.length;
      if (failed.length) api.showToast(`Saved ${saved}, not saved ${failed.join('; ')}`, 5200);
      else api.showToast(`Saved ${saved} chunk${saved === 1 ? '' : 's'} to custom-chunks/`, 2400);
    });
  }

  // -------------------------------------------------------------------------
  // Panels
  // -------------------------------------------------------------------------
  function thumbUrl(id) {
    const doc = grid.docs.get(id);
    if (!doc) return `/custom-chunks/${id}/${id}-preview.png`;
    const cached = grid.thumbs.get(id);
    if (cached && cached.rev === doc.rev) return cached.url;
    const c = document.createElement('canvas');
    c.width = THUMB_SIZE;
    c.height = THUMB_SIZE;
    c.getContext('2d').drawImage(canvasFromBytes(wordsToBytes(doc.layers.visual).slice()), 0, 0, THUMB_SIZE, THUMB_SIZE);
    const url = c.toDataURL('image/png');
    grid.thumbs.set(id, { rev: doc.rev, url });
    return url;
  }

  function thumb(id, turns = 0) {
    const img = document.createElement('img');
    img.alt = '';
    img.draggable = false;
    img.src = thumbUrl(id);
    img.style.transform = `rotate(${turns * 90}deg)`;
    return img;
  }

  function renderBoard(seams) {
    const tiles = [];
    for (let cy = 0; cy < GRID_SIDE; cy++) {
      for (let cx = 0; cx < GRID_SIDE; cx++) {
        const cell = cellAt(grid.cells, cx, cy);
        const btn = document.createElement('button');
        btn.className = 'chunk-cell';
        btn.dataset.cell = `${cx},${cy}`;
        btn.addEventListener('click', () => clickBoard(cx, cy));
        if (cell) {
          const isSelected = cell === selectedCell();
          btn.classList.toggle('active', isSelected);
          btn.title = `${cell.id}, turned ${cell.turns * 90}°`;
          btn.append(thumb(cell.id, cell.turns));
          for (const s of seams.filter((x) => x.cell === cell)) {
            const dot = document.createElement('span');
            dot.className = `seam seam-${s.edge} ${s.status}`;
            btn.append(dot);
          }
        } else {
          btn.classList.add('empty');
          btn.textContent = '+';
          btn.title = grid.picked ? `Place ${grid.picked} here` : 'Pick a chunk in the library first';
        }
        tiles.push(btn);
      }
    }
    $('chunk-board').replaceChildren(...tiles);
  }

  function renderLibrary() {
    const rows = [...takenIds()].sort().map((id) => {
      const doc = grid.docs.get(id);
      const listed = grid.library.find((r) => r.id === id);
      const btn = document.createElement('button');
      btn.className = 'chunk-row';
      btn.dataset.chunk = id;
      btn.classList.toggle('active', id === grid.picked);
      const name = document.createElement('span');
      name.textContent = `${id}${doc && doc.dirty ? ' *' : ''}`;
      const type = document.createElement('small');
      type.textContent = doc ? doc.def.type : listed.type;
      btn.append(thumb(id), name, type);
      btn.addEventListener('click', () => {
        grid.picked = id;
        renderPanels();
      });
      return btn;
    });
    $('chunk-library').replaceChildren(...rows);
  }

  function renderPanels() {
    if (!active()) return;
    const cell = selectedCell();
    const seams = gridSeams(grid.cells, grid.docs);
    renderBoard(seams);
    renderLibrary();

    const blocked = seams.filter((s) => s.status === 'blocked').length;
    $('chunk-seam-status').textContent = blocked
      ? `${blocked} road${blocked === 1 ? '' : 's'} run into a neighbour with no matching road. Rotate or replace a chunk.`
      : 'Green: roads joined. Yellow: open end. Red: blocked.';
    $('chunk-seam-status').classList.toggle('warn', blocked > 0);

    if (cell) {
      const copies = grid.cells.filter((c) => c.id === cell.id).length;
      $('chunk-selected-label').textContent = `${cell.id}, turned ${cell.turns * 90}°`;
      $('chunk-selected-info').textContent = copies > 1
        ? `On the grid ${copies} times. An edit to one copy changes them all; Make Copy gives this cell its own chunk.`
        : 'Rotation is only for this grid. The saved chunk keeps its own orientation.';
    }
    const off = !cell || grid.busy;
    $('btn-chunk-rotate').disabled = off;
    $('btn-chunk-copy').disabled = off;
    $('btn-chunk-remove').disabled = off || grid.cells.length < 2;
    $('btn-chunk-alone').disabled = off || grid.cells.length < 2;
    $('btn-chunk-alone').textContent = grid.alone ? 'Back to Grid' : 'Edit Alone';
    $('btn-chunk-replace').disabled = off || !grid.picked || grid.picked === cell.id;
    $('btn-chunk-replace').textContent = grid.picked ? `Replace Cell with ${grid.picked}` : 'Replace Cell';

    const unsaved = dirtyDocs().length;
    $('btn-save-chunks').disabled = grid.busy || !unsaved;
    $('btn-save-chunks').textContent = unsaved ? `Save Chunks (${unsaved})` : 'Save Chunks';
    const splines = document.querySelector('#mode-buttons [data-mode="spline"]');
    splines.disabled = grid.onCanvas.length > 0 && !isSolo();
    splines.title = splines.disabled ? 'Edit one chunk alone to reshape its road' : '';
  }

  function drawOverlay(ctx) {
    if (!active() || !grid.bounds) return;
    const inv = 1 / Math.max(0.1, state.view.zoom);
    ctx.save();
    ctx.font = `600 ${12 * inv}px system-ui, sans-serif`;
    const picked = selectedCell();
    for (const cell of grid.onCanvas) {
      const o = cellOrigin(cell, grid.bounds);
      const on = cell === picked && !isSolo();
      ctx.strokeStyle = on ? '#f5c542' : 'rgba(255, 255, 255, 0.45)';
      ctx.lineWidth = (on ? 3 : 1) * inv;
      const inset = (on ? 1.5 : 0) * inv;
      ctx.strokeRect(o.x + inset, o.y + inset, CHUNK_SIZE - inset * 2, CHUNK_SIZE - inset * 2);
      const label = `${cell.id}${cell.turns ? ` ${cell.turns * 90}°` : ''}`;
      const w = ctx.measureText(label).width;
      ctx.fillStyle = 'rgba(8, 12, 20, 0.75)';
      ctx.fillRect(o.x + 6 * inv, o.y + 6 * inv, w + 10 * inv, 18 * inv);
      ctx.fillStyle = on ? '#f5c542' : '#e4ecfa';
      ctx.fillText(label, o.x + 11 * inv, o.y + 19 * inv);
    }
    if (!isSolo()) {
      for (const s of gridSeams(grid.onCanvas, grid.docs)) {
        const o = cellOrigin(s.cell, grid.bounds);
        const d = edgeDelta(s.edge);
        const half = CHUNK_SIZE / 2;
        ctx.beginPath();
        ctx.arc(o.x + half + d.dx * half, o.y + half + d.dy * half, 5 * inv, 0, Math.PI * 2);
        ctx.fillStyle = SEAM_COLOR[s.status];
        ctx.fill();
      }
    }
    ctx.restore();
  }

  /** Working in a cell on the canvas selects it in the panel. */
  function selectAt(wx, wy) {
    if (!active() || isSolo() || !grid.bounds) return;
    const cx = grid.bounds.minX + Math.floor(wx / CHUNK_SIZE);
    const cy = grid.bounds.minY + Math.floor(wy / CHUNK_SIZE);
    const cell = cellAt(grid.cells, cx, cy);
    if (!cell || cell === selectedCell()) return;
    grid.selected = { cx, cy };
    renderPanels();
  }

  /** Show the grid. The first visit starts with one chunk in the middle. */
  async function enter() {
    if (grid.busy) await grid.job; // a save or load from the last visit
    await run(async () => {
      if (!grid.library.length) await refreshLibrary();
      if (!grid.cells.length) {
        const { id } = await openDoc(grid.picked || 'straight');
        const mid = Math.floor(GRID_SIDE / 2);
        setCell(mid, mid, id);
      }
      if (active()) rebuildCanvas();
    });
  }

  for (const type of CHUNK_TYPES) $('new-chunk-type').append(new Option(type, type));
  $('btn-chunk-rotate').addEventListener('click', rotateSelected);
  $('btn-chunk-alone').addEventListener('click', toggleAlone);
  $('btn-chunk-copy').addEventListener('click', copySelected);
  $('btn-chunk-remove').addEventListener('click', removeSelected);
  $('btn-chunk-replace').addEventListener('click', replaceSelected);
  $('btn-new-chunk').addEventListener('click', createChunk);
  $('btn-save-chunks').addEventListener('click', saveAll);

  return { enter, commit, drawOverlay, selectAt };
}
