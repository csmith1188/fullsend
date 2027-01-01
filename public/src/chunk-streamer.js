// Stream map chunks around the player. Generate or accept loaded layers asynchronously.
// Not a rule module.

import {
  CHUNK_SIZE,
  SOCKET_CENTER,
  STREAM_RADIUS,
  STREAM_KEEP_DISTANCE,
  STREAM_PATH_AHEAD,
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

const FIELD_DEF = makeChunkDef('field', 'field', { sockets: [], controlPoints: [] });

const now = () => ((typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now());

function chebyshev(ax, ay, bx, by) {
  return Math.max(Math.abs(ax - bx), Math.abs(ay - by));
}

function chunkOffset(cx, cy, x, y) {
  const ox = cx * CHUNK_SIZE;
  const oy = cy * CHUNK_SIZE;
  return {
    dx: Math.max(ox - x, 0, x - (ox + CHUNK_SIZE)),
    dy: Math.max(oy - y, 0, y - (oy + CHUNK_SIZE)),
  };
}

function chunkOverlapsView(cx, cy, x, y, radius = 480) {
  const { dx, dy } = chunkOffset(cx, cy, x, y);
  return dx * dx + dy * dy <= radius * radius;
}

function withinKeepDistance(cx, cy, x, y) {
  const { dx, dy } = chunkOffset(cx, cy, x, y);
  return Math.max(dx, dy) <= STREAM_KEEP_DISTANCE;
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
    // Finished rasters by chunk id and rotation. Every placement of a variant shares its buffers.
    this.variants = new Map();
    this.playerX = SOCKET_CENTER;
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
    this.track.pathOrder = this.path;
    this.pending = new Map();
    this.stats = {
      lastLoadMs: 0,
      lastGenMs: 0,
      loads: 0,
      generates: 0,
      placed: 0,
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

  _integrate(placed) {
    if (this.track.getChunk(placed.cx, placed.cy)) return;
    this.track.integrateChunk(placed);
    this.stats.placed++;
  }

  _integrateWaiting(opts = {}) {
    for (const [key, placed] of [...this.waiting.entries()]) {
      if (!this._mayIntegrate(placed.cx, placed.cy, opts)) continue;
      this._integrate(placed);
      this.waiting.delete(key);
    }
  }

  async ensureChunk(cx, cy, spec, opts = {}) {
    const key = chunkKey(cx, cy);
    if (this.track.getChunk(cx, cy) || this.pending.has(key) || this.waiting.has(key)) return;
    const job = this._variant(spec);
    this.pending.set(key, job);
    try {
      const variant = await job;
      // The player may have left while this was being made.
      if (!withinKeepDistance(cx, cy, this.playerX, this.playerY)) return;
      const placed = { ...variant, cx, cy };
      if (this._mayIntegrate(cx, cy, opts)) this._integrate(placed);
      else this.waiting.set(key, placed);
    } finally {
      this.pending.delete(key);
    }
  }

  /** The rotated, weather-tinted raster for a chunk id. Made once per drive, then reused. */
  _variant(spec) {
    const turns = spec.turns || 0;
    const key = `${spec.def.id}:${turns}`;
    let job = this.variants.get(key);
    if (!job) {
      job = this._realize(spec.def, turns);
      this.variants.set(key, job);
      job.catch(() => this.variants.delete(key));
    }
    return job;
  }

  async _realize(baseDef, turns) {
    const t0 = now();
    let def = baseDef;
    let layers = null;
    let layersTurned = false;
    let source = 'generate';
    if (this.loadChunk && def.type !== 'field') {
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
    if (!layers) {
      try {
        const packed = await realizeChunkLayers({ def, id: def.id, tryLoad: this.tryLoad, turns });
        if (packed && packed.layers) {
          layers = packed.layers;
          layersTurned = true;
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
    const elapsed = now() - t0;
    if (source === 'load') {
      this.stats.loads++;
      this.stats.lastLoadMs = elapsed;
    } else {
      this.stats.generates++;
      this.stats.lastGenMs = elapsed;
    }
    return tintPlaced(makePlacedChunk({ cx: 0, cy: 0, def, layers, layersTurned, turns, source, loadMs: elapsed }), this.weatherId);
  }

  /**
   * Edges the road may leave a new cell through. Keeps the road endless: it never turns back
   * toward the start, so it cannot run into itself. It also drops a full extra row before a run
   * reverses, so a cell beside the player is always within STREAM_PATH_AHEAD cells along the
   * road, and is known to be road before its raster loads.
   */
  _allowedExits(prev, entryEdge, atHead) {
    const onward = atHead ? 'S' : 'N';
    if (entryEdge === 'E' || entryEdge === 'W') return [oppositeEdge(entryEdge), onward];
    const prevEntry = atHead ? prev.inEdge : prev.outEdge;
    if (prevEntry === 'E' || prevEntry === 'W') return [oppositeEdge(prevEntry), onward];
    return ['E', 'W', onward];
  }

  _placeNeighbor(cell, exitEdge, atHead) {
    const d = edgeDelta(exitEdge);
    const nx = cell.cx + d.dx;
    const ny = cell.cy + d.dy;
    const entryEdge = oppositeEdge(exitEdge);
    const pick = pickChunkForEntry(entryEdge, this.rng, this._allowedExits(cell, entryEdge, atHead));
    const farEdge = otherSocket(pick.def, entryEdge).edge;
    // inEdge -> outEdge is the race direction for every cell, including those laid behind the start.
    const next = {
      cx: nx,
      cy: ny,
      id: pick.id,
      type: pick.type,
      turns: pick.turns,
      baseDef: getStarterChunkDef(pick.id),
      inEdge: atHead ? entryEdge : farEdge,
      outEdge: atHead ? farEdge : entryEdge,
    };
    if (atHead) this.path.push(next);
    else this.path.unshift(next);
    this.pathIndex.set(chunkKey(nx, ny), next);
  }

  _extendHead() {
    const head = this.path[this.path.length - 1];
    this._placeNeighbor(head, head.outEdge, true);
  }

  _extendTail() {
    const tail = this.path[0];
    this._placeNeighbor(tail, tail.inEdge, false);
  }

  async start(playerX = SOCKET_CENTER, playerY = 96) {
    const startDef = getStarterChunkDef(this.startId) || getStarterChunkDef('straight');
    const first = {
      cx: 0,
      cy: 0,
      id: startDef.id,
      type: startDef.type,
      turns: 0,
      baseDef: startDef,
      inEdge: startDef.sockets[0].edge,
      outEdge: startDef.sockets[1].edge,
    };
    this.path.push(first);
    this.pathIndex.set(chunkKey(0, 0), first);
    await this.syncAround(playerX, playerY, { forceVisible: true });
    this.ready = true;
    return this.track;
  }

  playerChunk(x, y) {
    return worldToChunk(x, y);
  }

  /** The road cell the player is in, or the closest one when they are on a field chunk. */
  _nearestPathCell(here) {
    const exact = this.pathCell(here.cx, here.cy);
    if (exact) return exact;
    let best = this.path[0];
    let bestD = Infinity;
    for (const c of this.path) {
      const d = chebyshev(c.cx, c.cy, here.cx, here.cy);
      if (d < bestD) {
        bestD = d;
        best = c;
      }
    }
    return best;
  }

  _unloadFar(x, y, camera) {
    const cam = camera || { x, y };
    for (const chunk of [...this.track.chunks.values()]) {
      if (withinKeepDistance(chunk.cx, chunk.cy, x, y) || chunkOverlapsView(chunk.cx, chunk.cy, cam.x, cam.y)) continue;
      this.track.removeChunk(chunk.cx, chunk.cy);
      this.stats.unloads++;
    }
    for (const [key, placed] of this.waiting) {
      if (!withinKeepDistance(placed.cx, placed.cy, x, y)) this.waiting.delete(key);
    }
  }

  async syncAround(x, y, { forceVisible = false, camera = null } = {}) {
    this.playerX = x;
    this.playerY = y;
    const here = worldToChunk(x, y);
    const on = this._nearestPathCell(here);
    while (this.path.length - 1 - this.path.indexOf(on) < STREAM_PATH_AHEAD) this._extendHead();
    while (this.path.indexOf(on) < STREAM_PATH_AHEAD) this._extendTail();

    // Free atlas slots before the new row asks for them.
    this._unloadFar(x, y, camera);

    const needed = new Map();
    const need = (c) => {
      for (let dy = -STREAM_RADIUS; dy <= STREAM_RADIUS; dy++) {
        for (let dx = -STREAM_RADIUS; dx <= STREAM_RADIUS; dx++) {
          needed.set(chunkKey(c.cx + dx, c.cy + dy), { cx: c.cx + dx, cy: c.cy + dy });
        }
      }
    };
    need(here);
    if (camera) need(worldToChunk(camera.x, camera.y));

    const jobs = [];
    for (const { cx, cy } of needed.values()) {
      const cell = this.pathCell(cx, cy);
      const spec = cell ? { def: cell.baseDef, turns: cell.turns } : { def: FIELD_DEF, turns: 0 };
      jobs.push(this.ensureChunk(cx, cy, spec, { forceVisible, camera }));
    }
    await Promise.all(jobs);
    this._integrateWaiting({ forceVisible, camera });
    this.track.updateMinimapView(x, y);
    return this.track;
  }

  setWeather(weatherId) {
    const next = weatherId || 'clear';
    const changed = next !== this.weatherId;
    this.weatherId = next;
    this.track.setWeather(next);
    if (!changed) return;
    // Tint each shared raster once, then point its placements at the result.
    const tinted = new Map();
    const retint = (placed) => {
      if (!tinted.has(placed.visualRaw)) tinted.set(placed.visualRaw, tintPlaced({ ...placed }, next).visual);
      placed.visual = tinted.get(placed.visualRaw);
    };
    for (const chunk of this.track.chunks.values()) retint(chunk);
    for (const placed of this.waiting.values()) retint(placed);
    for (const job of this.variants.values()) job.then(retint, () => {});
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
      seed: this.seed,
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
