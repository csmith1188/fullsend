// Chunk create/load/save/rotate and a multi-chunk workspace on top of the map editor.

import {
  CHUNK_SIZE,
  generateChunkLayers,
  getStarterChunkDef,
  listStarterChunkDefs,
  makeChunkDef,
  rotateChunkDef,
  rotateChunkLayers,
  validateChunkDef,
  connectionBetween,
  oppositeEdge,
  CHUNK_TYPES,
  edgeDelta,
  socketLocalPoint,
} from '/shared/map-chunks.js';
import { decodeHeightValues, encodeHeightValues } from '/shared/height-codec.js';

const $ = (id) => document.getElementById(id);

function blitLayer(ctx, imageData, src, x0, y0, n) {
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const si = (y * n + x) * 4;
      const di = ((y0 + y) * imageData.width + (x0 + x)) * 4;
      imageData.data[di] = src[si];
      imageData.data[di + 1] = src[si + 1];
      imageData.data[di + 2] = src[si + 2];
      imageData.data[di + 3] = src[si + 3];
    }
  }
  ctx.putImageData(imageData, 0, 0);
}

function extractTile(imageData, x0, y0, n) {
  const out = new Uint8ClampedArray(n * n * 4);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const si = ((y0 + y) * imageData.width + (x0 + x)) * 4;
      const di = (y * n + x) * 4;
      out[di] = imageData.data[si];
      out[di + 1] = imageData.data[si + 1];
      out[di + 2] = imageData.data[si + 2];
      out[di + 3] = imageData.data[si + 3];
    }
  }
  return out;
}

function canvasFromRgba(data, n) {
  const c = document.createElement('canvas');
  c.width = n;
  c.height = n;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(n, n);
  img.data.set(data);
  ctx.putImageData(img, 0, 0);
  return c.toDataURL('image/png');
}

export function bootChunkEditor(api) {
  const workspace = { cells: [] };

  async function refreshChunkList(selectId = null) {
    const res = await fetch('/api/chunks');
    const data = await res.json();
    const sel = $('chunk-select');
    if (!sel) return;
    sel.innerHTML = '';
    for (const row of data.chunks || []) {
      const opt = document.createElement('option');
      opt.value = row.id;
      opt.textContent = `${row.id} (${row.type})`;
      sel.appendChild(opt);
    }
    if (selectId) sel.value = selectId;
  }

  function applyLayersToEditor(def, layers) {
    api.allocateBuffers(CHUNK_SIZE, CHUNK_SIZE);
    const st = api.state;
    st.source = 'chunk';
    st.mapDef = {
      ...def,
      chunked: true,
      cup: 'chunk',
      laps: 0,
      size: CHUNK_SIZE,
    };
    const put = (ctx, imageData, src) => {
      imageData.data.set(src);
      ctx.putImageData(imageData, 0, 0);
    };
    put(st.mapCtx, st.mapImageData, layers.visual);
    put(st.surfaceCtx, st.surfaceImageData, layers.surface);
    put(st.mudCtx, st.mudImageData, layers.mud);
    put(st.sceneryCtx, st.sceneryImageData, layers.scenery);
    st.heightFloat.set(layers.heightValues);
    const encoded = encodeHeightValues(layers.heightValues, def.maxHeight || 88, def.heightEncoding || 'rg16');
    st.heightImageData.data.set(encoded);
    st.heightCtx.putImageData(st.heightImageData, 0, 0);
    workspace.cells = [{
      id: def.id,
      cx: 0,
      cy: 0,
      turns: 0,
      def: st.mapDef,
      layers: {
        visual: new Uint8ClampedArray(layers.visual),
        surface: new Uint8ClampedArray(layers.surface),
        mud: new Uint8ClampedArray(layers.mud),
        scenery: new Uint8ClampedArray(layers.scenery),
        heightValues: new Float32Array(layers.heightValues),
      },
    }];
    api.populateInspector();
    api.fit2DView();
    api.sync3D(true);
    api.render2D();
  }

  async function loadChunk(id) {
    const res = await fetch(`/api/chunks/${encodeURIComponent(id)}`);
    if (!res.ok) {
      const generated = getStarterChunkDef(id);
      if (!generated) {
        api.showToast(`Chunk ${id} not found`, 2800);
        return;
      }
      applyLayersToEditor(generated, generateChunkLayers(generated));
      api.showToast(`Generated starter ${id}`, 1800);
      return;
    }
    const data = await res.json();
    const load = async (url) => {
      if (!url) return null;
      const img = await api.loadImg(url);
      const c = document.createElement('canvas');
      c.width = CHUNK_SIZE;
      c.height = CHUNK_SIZE;
      const ctx = c.getContext('2d');
      ctx.drawImage(img, 0, 0, CHUNK_SIZE, CHUNK_SIZE);
      return ctx.getImageData(0, 0, CHUNK_SIZE, CHUNK_SIZE).data;
    };
    const visual = await load(data.layerUrls.map);
    const surface = await load(data.layerUrls.surface);
    const heightRgba = await load(data.layerUrls.height);
    const mud = (await load(data.layerUrls.mud)) || new Uint8ClampedArray(CHUNK_SIZE * CHUNK_SIZE * 4);
    const scenery = (await load(data.layerUrls.scenery)) || new Uint8ClampedArray(CHUNK_SIZE * CHUNK_SIZE * 4);
    const heightValues = decodeHeightValues(heightRgba, CHUNK_SIZE, CHUNK_SIZE, data.chunkDef);
    applyLayersToEditor(data.chunkDef, { visual, surface, mud, scenery, heightValues });
    api.showToast(`Loaded chunk ${id}`, 1800);
  }

  function currentChunkDef() {
    const def = api.state.mapDef;
    if (!def || !def.chunked) return null;
    return def;
  }

  async function saveChunk() {
    const def = currentChunkDef();
    if (!def) {
      api.showToast('Load or create a chunk first', 2400);
      return;
    }
    if (workspace.cells.length > 1) {
      await saveWorkspace();
      return;
    }
    const problems = validateChunkDef(def);
    if (problems.length) {
      api.showToast(problems[0], 3600);
      return;
    }
    api.flushAllImageDataToCanvases();
    const res = await fetch(`/api/chunks/${encodeURIComponent(def.id)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chunkDef: def, layers: api.collectLayerPngPayloads() }),
    });
    const data = await res.json();
    if (!res.ok) {
      api.showToast(data.error || 'Save failed', 3600);
      return;
    }
    await refreshChunkList(def.id);
    api.showToast(`Saved custom-chunks/${def.id}/`, 2200);
  }

  function rotateCurrent() {
    const def = currentChunkDef();
    if (!def || api.state.width !== CHUNK_SIZE) {
      api.showToast('Rotate works on a single 512 chunk', 2400);
      return;
    }
    api.flushAllImageDataToCanvases();
    const st = api.state;
    const layers = {
      width: CHUNK_SIZE,
      visual: new Uint8ClampedArray(st.mapImageData.data),
      surface: new Uint8ClampedArray(st.surfaceImageData.data),
      mud: new Uint8ClampedArray(st.mudImageData.data),
      scenery: new Uint8ClampedArray(st.sceneryImageData.data),
      heightValues: new Float32Array(st.heightFloat),
      heightRgba: new Uint8ClampedArray(st.heightImageData.data),
      sockets: def.sockets,
      controlPoints: def.controlPoints,
    };
    const rotated = rotateChunkLayers(layers, 1);
    const nextDef = rotateChunkDef(def, 1);
    applyLayersToEditor(nextDef, rotated);
    api.showToast('Rotated chunk 90°', 1600);
  }

  function snapshotOpenChunk() {
    if (workspace.cells.length !== 1 || api.state.width !== CHUNK_SIZE) return;
    api.flushAllImageDataToCanvases();
    const st = api.state;
    workspace.cells[0].def = st.mapDef;
    workspace.cells[0].layers = {
      visual: new Uint8ClampedArray(st.mapImageData.data),
      surface: new Uint8ClampedArray(st.surfaceImageData.data),
      mud: new Uint8ClampedArray(st.mudImageData.data),
      scenery: new Uint8ClampedArray(st.sceneryImageData.data),
      heightValues: new Float32Array(st.heightFloat),
    };
  }

  async function loadChunkRecord(id) {
    const res = await fetch(`/api/chunks/${encodeURIComponent(id)}`);
    if (res.ok) {
      const data = await res.json();
      const load = async (url) => {
        if (!url) return null;
        const img = await api.loadImg(url);
        const c = document.createElement('canvas');
        c.width = CHUNK_SIZE;
        c.height = CHUNK_SIZE;
        const ctx = c.getContext('2d');
        ctx.drawImage(img, 0, 0, CHUNK_SIZE, CHUNK_SIZE);
        return ctx.getImageData(0, 0, CHUNK_SIZE, CHUNK_SIZE).data;
      };
      const visual = await load(data.layerUrls.map);
      const surface = await load(data.layerUrls.surface);
      const heightRgba = await load(data.layerUrls.height);
      const mud = (await load(data.layerUrls.mud)) || new Uint8ClampedArray(CHUNK_SIZE * CHUNK_SIZE * 4);
      const scenery = (await load(data.layerUrls.scenery)) || new Uint8ClampedArray(CHUNK_SIZE * CHUNK_SIZE * 4);
      const heightValues = decodeHeightValues(heightRgba, CHUNK_SIZE, CHUNK_SIZE, data.chunkDef);
      return { def: data.chunkDef, layers: { visual, surface, mud, scenery, heightValues } };
    }
    const def = getStarterChunkDef(id) || makeChunkDef(id, 'straight');
    const gen = generateChunkLayers(def);
    return {
      def,
      layers: {
        visual: gen.visual,
        surface: gen.surface,
        mud: gen.mud,
        scenery: gen.scenery,
        heightValues: gen.heightValues,
      },
    };
  }

  async function placeBeside() {
    const sel = $('chunk-select');
    const id = sel && sel.value;
    if (!id) return;
    if (!workspace.cells.length) {
      await loadChunk(id);
      return;
    }
    snapshotOpenChunk();
    const packed = await loadChunkRecord(id);
    const last = workspace.cells[workspace.cells.length - 1];
    const dir = ($('chunk-place-dir') && $('chunk-place-dir').value) || 'E';
    const delta = edgeDelta(dir);
    const next = {
      id: packed.def.id,
      cx: last.cx + delta.dx,
      cy: last.cy + delta.dy,
      turns: 0,
      def: packed.def,
      layers: packed.layers,
    };
    if (workspace.cells.some((c) => c.cx === next.cx && c.cy === next.cy)) {
      api.showToast(`Cell ${next.cx},${next.cy} is already occupied`, 2400);
      return;
    }
    const lastUses = (last.def.sockets || []).some((s) => s.edge === dir);
    const nextUses = (packed.def.sockets || []).some((s) => s.edge === oppositeEdge(dir));
    if ((lastUses || nextUses) && !connectionBetween(last.def, packed.def, dir)) {
      api.showToast(`Sockets do not match ${last.id} ${dir} to ${packed.def.id}`, 3600);
      return;
    }
    workspace.cells.push(next);
    await rebuildWorkspace();
  }

  async function rebuildWorkspace() {
    const cells = workspace.cells;
    const minX = Math.min(...cells.map((c) => c.cx));
    const minY = Math.min(...cells.map((c) => c.cy));
    const maxX = Math.max(...cells.map((c) => c.cx));
    const maxY = Math.max(...cells.map((c) => c.cy));
    const w = (maxX - minX + 1) * CHUNK_SIZE;
    const h = (maxY - minY + 1) * CHUNK_SIZE;
    api.allocateBuffers(w, h);
    const st = api.state;
    st.mapDef = {
      ...(cells[0].def || {}),
      id: 'chunk-workspace',
      name: 'CHUNK WORKSPACE',
      chunked: true,
      workspace: true,
      size: Math.max(w, h),
      controlPoints: [],
      chunkSockets: [],
      chunkSplines: [],
    };
    for (const cell of cells) {
      let def = cell.def;
      let layers = cell.layers;
      if (!layers) {
        const packed = await loadChunkRecord(cell.id);
        def = packed.def;
        layers = packed.layers;
        cell.layers = layers;
      }
      cell.def = def;
      const visual = layers.visual;
      const surface = layers.surface;
      const mud = layers.mud;
      const scenery = layers.scenery;
      const heightValues = layers.heightValues;
      const x0 = (cell.cx - minX) * CHUNK_SIZE;
      const y0 = (cell.cy - minY) * CHUNK_SIZE;
      blitLayer(st.mapCtx, st.mapImageData, visual, x0, y0, CHUNK_SIZE);
      blitLayer(st.surfaceCtx, st.surfaceImageData, surface, x0, y0, CHUNK_SIZE);
      blitLayer(st.mudCtx, st.mudImageData, mud, x0, y0, CHUNK_SIZE);
      blitLayer(st.sceneryCtx, st.sceneryImageData, scenery, x0, y0, CHUNK_SIZE);
      for (let y = 0; y < CHUNK_SIZE; y++) {
        for (let x = 0; x < CHUNK_SIZE; x++) {
          st.heightFloat[(y0 + y) * w + (x0 + x)] = heightValues[y * CHUNK_SIZE + x];
        }
      }
      const ox = x0;
      const oy = y0;
      const pts = (def.controlPoints || []).map((p) => ({ ...p, x: p.x + ox, y: p.y + oy }));
      st.mapDef.chunkSplines.push({ controlPoints: pts, trackHalfWidth: def.trackHalfWidth, wallOffset: def.wallOffset });
      for (const sock of def.sockets || []) {
        const p = socketLocalPoint(sock.edge);
        st.mapDef.chunkSockets.push({ ...sock, x: p.x + ox, y: p.y + oy });
      }
    }
    const encoded = encodeHeightValues(st.heightFloat, 88, 'rg16');
    st.heightImageData.data.set(encoded);
    st.heightCtx.putImageData(st.heightImageData, 0, 0);
    api.fit2DView();
    api.sync3D(true);
    api.render2D();
    api.showToast(`Workspace ${cells.length} chunks`, 1800);
  }

  async function saveWorkspace() {
    const st = api.state;
    api.flushAllImageDataToCanvases();
    const minX = Math.min(...workspace.cells.map((c) => c.cx));
    const minY = Math.min(...workspace.cells.map((c) => c.cy));
    for (let i = 0; i < workspace.cells.length; i++) {
      const cell = workspace.cells[i];
      const x0 = (cell.cx - minX) * CHUNK_SIZE;
      const y0 = (cell.cy - minY) * CHUNK_SIZE;
      const visual = extractTile(st.mapImageData, x0, y0, CHUNK_SIZE);
      const surface = extractTile(st.surfaceImageData, x0, y0, CHUNK_SIZE);
      const mud = extractTile(st.mudImageData, x0, y0, CHUNK_SIZE);
      const scenery = extractTile(st.sceneryImageData, x0, y0, CHUNK_SIZE);
      const hv = new Float32Array(CHUNK_SIZE * CHUNK_SIZE);
      for (let y = 0; y < CHUNK_SIZE; y++) {
        for (let x = 0; x < CHUNK_SIZE; x++) {
          hv[y * CHUNK_SIZE + x] = st.heightFloat[(y0 + y) * st.width + (x0 + x)];
        }
      }
      const height = encodeHeightValues(hv, cell.def.maxHeight || 88, cell.def.heightEncoding || 'rg16');
      const problems = validateChunkDef(cell.def);
      for (const edge of ['E', 'S']) {
        const d = edgeDelta(edge);
        const neighbor = workspace.cells.find((c) => c.cx === cell.cx + d.dx && c.cy === cell.cy + d.dy);
        if (!neighbor) continue;
        const used = (cell.def.sockets || []).some((s) => s.edge === edge)
          || (neighbor.def.sockets || []).some((s) => s.edge === oppositeEdge(edge));
        if (used && !connectionBetween(cell.def, neighbor.def, edge)) {
          api.showToast(`Connection mismatch ${cell.id} ${edge} to ${neighbor.id}`, 3600);
          return;
        }
      }
      if (problems.length) {
        api.showToast(`${cell.id}: ${problems[0]}`, 3600);
        return;
      }
      const res = await fetch(`/api/chunks/${encodeURIComponent(cell.def.id)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chunkDef: cell.def,
          layers: {
            map: canvasFromRgba(visual, CHUNK_SIZE),
            preview: canvasFromRgba(visual, CHUNK_SIZE),
            surface: canvasFromRgba(surface, CHUNK_SIZE),
            height: canvasFromRgba(height, CHUNK_SIZE),
            mud: canvasFromRgba(mud, CHUNK_SIZE),
            scenery: canvasFromRgba(scenery, CHUNK_SIZE),
          },
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        api.showToast(data.error || `Save failed ${cell.def.id}`, 3600);
        return;
      }
    }
    api.showToast('Saved workspace chunks independently', 2400);
  }

  function createChunk() {
    const type = CHUNK_TYPES[0];
    const id = `chunk-${Date.now().toString(36)}`;
    const def = makeChunkDef(id, type, { name: id });
    applyLayersToEditor(def, generateChunkLayers(def));
    api.showToast(`Created ${id}`, 1800);
  }

  $('btn-load-chunk')?.addEventListener('click', () => loadChunk($('chunk-select').value));
  $('btn-save-chunk')?.addEventListener('click', () => saveChunk());
  $('btn-rotate-chunk')?.addEventListener('click', () => rotateCurrent());
  $('btn-new-chunk')?.addEventListener('click', () => createChunk());
  $('btn-place-chunk')?.addEventListener('click', () => placeBeside());
  refreshChunkList().catch(() => {});
}
