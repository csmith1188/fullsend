// Stream 512x512 chunks around the player. Generate or accept loaded layers asynchronously.
// Not a rule module.

import {
  CHUNK_SIZE,
  STREAM_RADIUS,
  STREAM_UNLOAD_RADIUS,
  chunkKey,
  worldToChunk,
  chunkRng,
  pickChunkForEntry,
  otherSocket,
  oppositeEdge,
  edgeDelta,
  makeChunkDef,
  getStarterChunkDef,
  STARTER_CHUNKS,
} from './map-chunks.js';
import { ChunkedTrack, makePlacedChunk, layersForDef } from './chunked-track.js';
import { realizeChunkLayers } from './chunk-realize.js';
import { tintTrackMapForWeather } from './weather-look.js';

function chebyshev(ax, ay, bx, by) {
  return Math.max(Math.abs(ax - bx), Math.abs(ay - by));
}

function chunkOverlapsView(cx, cy, x, y, radius = 480) {
  const ox = cx * CHUNK_SIZE;
  const oy = cy * CHUNK_SIZE;
  const nx = Math.max(ox, Math.min(ox + CHUNK_SIZE, x));
  const ny = Math.max(oy, Math.min(oy + CHUNK_SIZE, y));
  const dx = x - nx;
  const dy = y - ny;
  return dx * dx + dy * dy <= radius * radius;
}

function tintPlaced(placed, weatherId) {
  const src = placed.visualRaw || placed.visual;
  placed.visualRaw = src;
  const tinted = tintTrackMapForWeather(
    { width: CHUNK_SIZE, height: CHUNK_SIZE, data: src },
    { width: CHUNK_SIZE, height: CHUNK_SIZE, data: placed.surface },
    weatherId || 'clear',
    placed.mud ? { width: CHUNK_SIZE, height: CHUNK_SIZE, data: placed.mud } : null
  );
  placed.visual = tinted && tinted.data ? tinted.data : src;
  return placed;
}

export class ChunkStreamer {
  constructor({ seed = 1, startId = 'straight', loadChunk = null, tryLoad = false, weatherId = 'clear' } = {}) {
    this.seed = seed >>> 0 || 1;
    this.rng = chunkRng(this.seed);
    this.startId = startId;
    this.loadChunk = loadChunk;
    this.tryLoad = Boolean(tryLoad || loadChunk);
    this.weatherId = weatherId || 'clear';
    this.waiting = new Map();
    this.playerX = 256;
    this.playerY = 96;
    this.track = new ChunkedTrack({
      id: 'endless-chunks',
      endless: true,
      maxHeight: 88,
      heightEncoding: 'rg16',
      controlPoints: [],
    });
    this.path = [];
    this.pathIndex = new Map();
    this.pending = new Map();
    this.stats = {
      lastLoadMs: 0,
      lastGenMs: 0,
      loads: 0,
      generates: 0,
      unloads: 0,
      atlasUploads: 0,
    };
    this.ready = false;
  }

  pathHead() {
    return this.path[this.path.length - 1] || null;
  }

  pathCell(cx, cy) {
    return this.pathIndex.get(chunkKey(cx, cy)) || null;
  }

  _mayIntegrate(cx, cy, { forceVisible = false, camera = null } = {}) {
    if (forceVisible) return true;
    const here = worldToChunk(this.playerX, this.playerY);
    if (chebyshev(cx, cy, here.cx, here.cy) <= 1) return true;
    const cam = camera || { x: this.playerX, y: this.playerY };
    return !chunkOverlapsView(cx, cy, cam.x, cam.y);
  }

  _integrateWaiting(opts = {}) {
    for (const [key, placed] of [...this.waiting.entries()]) {
      if (!this._mayIntegrate(placed.cx, placed.cy, opts)) continue;
      if (!this.track.getChunk(placed.cx, placed.cy)) this.track.integrateChunk(placed);
      this.waiting.delete(key);
    }
  }

  async ensureChunk(cx, cy, spec, opts = {}) {
    const key = chunkKey(cx, cy);
    if (this.track.getChunk(cx, cy) || this.pending.has(key) || this.waiting.has(key)) {
      this._integrateWaiting(opts);
      return;
    }
    const job = this._realize(cx, cy, spec);
    this.pending.set(key, job);
    try {
      const placed = await job;
      if (this.track.getChunk(cx, cy)) return;
      if (this._mayIntegrate(cx, cy, opts)) this.track.integrateChunk(placed);
      else this.waiting.set(key, placed);
    } finally {
      this.pending.delete(key);
    }
  }

  async _realize(cx, cy, spec) {
    const t0 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    let def = spec.def;
    let layers = null;
    let source = 'generate';
    if (this.loadChunk && def && def.id && def.type !== 'field') {
      try {
        const packed = await this.loadChunk(def.id);
        if (packed && packed.layers) {
          layers = packed.layers;
          if (packed.def) def = packed.def;
          source = 'load';
        } else if (packed && packed.visual) {
          layers = packed;
          source = 'load';
        }
      } catch {
        layers = null;
      }
    }
    if (!layers && def && def.type !== 'field') {
      try {
        const packed = await realizeChunkLayers({
          def,
          id: def.id,
          tryLoad: this.tryLoad,
        });
        if (packed && packed.layers) {
          layers = packed.layers;
          if (packed.def && this.tryLoad) def = packed.def;
          source = packed.source === 'load' ? 'load' : 'generate';
        }
      } catch {
        layers = null;
      }
    }
    if (!layers) {
      layers = layersForDef(def);
      source = 'generate';
    }
    const elapsed = ((typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now()) - t0;
    if (source === 'load') {
      this.stats.loads++;
      this.stats.lastLoadMs = elapsed;
    } else {
      this.stats.generates++;
      this.stats.lastGenMs = elapsed;
    }
    return tintPlaced(makePlacedChunk({
      cx,
      cy,
      def,
      layers,
      turns: spec.turns || 0,
      source,
      loadMs: elapsed,
    }), this.weatherId);
  }

  _rememberPath(cell) {
    this.path.push(cell);
    this.pathIndex.set(chunkKey(cell.cx, cell.cy), cell);
  }

  _placeNeighbor(cell, exitEdge, atHead) {
    if (!cell) return null;
    const sock = (cell.def.sockets || []).find((s) => s.edge === exitEdge);
    if (!sock) return null;
    const d = edgeDelta(exitEdge);
    const nx = cell.cx + d.dx;
    const ny = cell.cy + d.dy;
    if (this.pathIndex.has(chunkKey(nx, ny))) return this.pathCell(nx, ny);
    const entryEdge = oppositeEdge(exitEdge);
    const pick = pickChunkForEntry(entryEdge, this.rng);
    if (!pick) return null;
    const out = otherSocket(pick.def, entryEdge);
    const next = {
      cx: nx,
      cy: ny,
      id: pick.id,
      type: pick.type,
      turns: pick.turns,
      def: pick.def,
      baseDef: getStarterChunkDef(pick.id),
      entryEdge,
      inEdge: atHead ? entryEdge : (out ? out.edge : entryEdge),
      outEdge: atHead ? (out ? out.edge : entryEdge) : entryEdge,
    };
    if (atHead) this.path.push(next);
    else this.path.unshift(next);
    this.pathIndex.set(chunkKey(nx, ny), next);
    return next;
  }

  _extendHead() {
    const head = this.path[this.path.length - 1];
    if (!head) return;
    this._placeNeighbor(head, head.outEdge, true);
  }

  _extendTail() {
    const tail = this.path[0];
    if (!tail) return;
    this._placeNeighbor(tail, tail.inEdge, false);
  }

  async start(playerX = 256, playerY = 400) {
    this.playerX = playerX;
    this.playerY = playerY;
    const startDef = getStarterChunkDef(this.startId) || getStarterChunkDef('straight');
    const socks = startDef.sockets || [];
    this.path = [{
      cx: 0,
      cy: 0,
      id: startDef.id,
      type: startDef.type,
      turns: 0,
      def: startDef,
      baseDef: startDef,
      entryEdge: socks[0] ? socks[0].edge : 'N',
      inEdge: socks[0] ? socks[0].edge : 'N',
      outEdge: socks[1] ? socks[1].edge : 'S',
    }];
    this.pathIndex.set(chunkKey(0, 0), this.path[0]);
    for (let i = 0; i < STREAM_RADIUS; i++) {
      this._extendHead();
      this._extendTail();
    }
    await this.syncAround(playerX, playerY, { forceVisible: true });
    this.ready = true;
    return this.track;
  }

  playerChunk(x, y) {
    return worldToChunk(x, y);
  }

  _pathProgress(cx, cy) {
    const cell = this.pathCell(cx, cy);
    if (!cell) return -1;
    return this.path.indexOf(cell);
  }

  async syncAround(x, y, { forceVisible = false, camera = null } = {}) {
    this.playerX = x;
    this.playerY = y;
    const here = worldToChunk(x, y);
    let idx = this._pathProgress(here.cx, here.cy);
    if (idx < 0) {
      // Stay on the nearest path cell if the car is on a field neighbour.
      let best = 0;
      let bestD = Infinity;
      this.path.forEach((c, i) => {
        const d = chebyshev(c.cx, c.cy, here.cx, here.cy);
        if (d < bestD) {
          bestD = d;
          best = i;
        }
      });
      idx = best;
    }
    let guard = 0;
    while (this.path.length - 1 - idx < STREAM_RADIUS && guard++ < 16) this._extendHead();
    guard = 0;
    while (idx < STREAM_RADIUS && guard++ < 16) {
      this._extendTail();
      idx = this._pathProgress(here.cx, here.cy);
      if (idx < 0) break;
    }

    const needed = [];
    for (let dy = -STREAM_RADIUS; dy <= STREAM_RADIUS; dy++) {
      for (let dx = -STREAM_RADIUS; dx <= STREAM_RADIUS; dx++) {
        needed.push({ cx: here.cx + dx, cy: here.cy + dy });
      }
    }
    if (camera) {
      const cam = worldToChunk(camera.x, camera.y);
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) needed.push({ cx: cam.cx + dx, cy: cam.cy + dy });
      }
    }

    const pathJobs = [];
    const fieldJobs = [];
    for (const cell of needed) {
      const pathCell = this.pathCell(cell.cx, cell.cy);
      if (pathCell) pathJobs.push(this.ensureChunk(cell.cx, cell.cy, { def: pathCell.baseDef || pathCell.def, turns: pathCell.turns || 0 }, { forceVisible, camera }));
      else fieldJobs.push(this.ensureChunk(cell.cx, cell.cy, {
        def: makeChunkDef(`field-${cell.cx}-${cell.cy}`, 'field', { sockets: [], controlPoints: [] }),
        turns: 0,
      }, { forceVisible, camera }));
    }
    await Promise.all(pathJobs);
    await Promise.all(fieldJobs);
    this._integrateWaiting({ forceVisible, camera });
    this.track.pathOrder = this.path.slice();
    this.track._rebuildSpline();

    const cam = camera || { x, y };
    for (const chunk of [...this.track.chunks.values()]) {
      const dist = chebyshev(chunk.cx, chunk.cy, here.cx, here.cy);
      const keepCam = chunkOverlapsView(chunk.cx, chunk.cy, cam.x, cam.y);
      if (dist > STREAM_UNLOAD_RADIUS && !keepCam) {
        this.track.removeChunk(chunk.cx, chunk.cy);
        this.stats.unloads++;
      }
    }
    this.track.updateMinimapView(x, y);
    return this.track;
  }

  setWeather(weatherId) {
    this.weatherId = weatherId || 'clear';
    this.track.setWeather(this.weatherId);
    for (const chunk of this.track.chunks.values()) tintPlaced(chunk, this.weatherId);
    for (const placed of this.waiting.values()) tintPlaced(placed, this.weatherId);
  }

  overlayInfo(x, y) {
    const here = worldToChunk(x, y);
    const resident = [...this.track.chunks.values()].map((c) => ({
      id: c.id,
      type: c.type,
      cx: c.cx,
      cy: c.cy,
      turns: c.turns,
      sockets: (c.def.sockets || []).map((s) => s.edge).join(''),
      slot: c.slot,
    }));
    return {
      here,
      resident,
      residentCount: resident.length,
      pathLength: this.path.length,
      pending: this.pending.size,
      stats: { ...this.stats },
    };
  }
}

export function listEndlessChunkIds() {
  return STARTER_CHUNKS.map((c) => c.id);
}

export { CHUNK_SIZE };
