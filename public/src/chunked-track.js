// Chunked world that answers the same physics queries as Track.
// Not a rule module: race maps keep the finite Track path.

import { SURFACE_TYPES, SCENERY_TYPES, buildBranchSpline } from './track-data.js';
import { isMudPixel, weatherHasFlood, buildFloodLevelMap } from './flood-water.js';
import { buildStructure, structureTopAt, STRUCTURE_STEP_TOLERANCE } from './structures.js';
import { buildDummyCars } from './dummy-cars.js';
import { buildFlagPoles } from './flag-poles.js';
import { buildLightPosts } from './light-posts.js';
import {
  CHUNK_SIZE,
  CHUNK_MAX_HEIGHT,
  chunkKey,
  worldToChunk,
  generateChunkLayers,
  generateFieldLayers,
  rotateChunkDef,
  rotateChunkLayers,
  translateProp,
  socketLocalPoint,
  SOCKET_HEIGHT,
  SOCKET_CENTER,
} from './map-chunks.js';
import { ATLAS_SLOTS } from './chunk-atlas.js';

const STRUCTURE_GRID_CELL = 32;

function copyBytes(src) {
  const out = new Uint8ClampedArray(src.length);
  out.set(src);
  return out;
}

/** Answers a whole-raster question once per buffer. Placements of one chunk variant share buffers. */
function rememberPerBuffer(scan) {
  const known = new WeakMap();
  return (buffer) => {
    let answer = known.get(buffer);
    if (answer === undefined) {
      answer = scan(buffer);
      known.set(buffer, answer);
    }
    return answer;
  };
}

const hasOutOfBounds = rememberPerBuffer((d) => {
  for (let i = 0; i < d.length; i += 4) if (surfaceClass(d[i], d[i + 1], d[i + 2]) === 2) return true;
  return false;
});

const hasScenery = rememberPerBuffer((d) => {
  for (let i = 3; i < d.length; i += 4) if (d[i] >= 128) return true;
  return false;
});

/** Chunk control points in race direction. Rotated and reversed chunks are authored the other way round. */
function pointsInRaceDirection(points, cell) {
  if (!cell || !cell.inEdge) return points;
  const entry = socketLocalPoint(cell.inEdge);
  const a = points[0];
  const b = points[points.length - 1];
  const startsAtExit = Math.hypot(b.x - entry.x, b.y - entry.y) < Math.hypot(a.x - entry.x, a.y - entry.y);
  return startsAtExit ? [...points].reverse() : points;
}

function surfaceClass(r, g, b) {
  if (r > 200 && g < 60 && b < 60) return 1;
  if (r > 90 && r <= 180 && g < 50 && b < 50) return 2;
  return 0;
}

export class ChunkedTrack {
  constructor(mapDef) {
    this.mapDef = mapDef;
    this.chunked = true;
    this.chunks = new Map();
    this.width = CHUNK_SIZE;
    this.height = CHUNK_SIZE;
    this.originX = 0;
    this.originY = 0;
    this.heightValues = new Float32Array([SOCKET_HEIGHT]);
    this.heightW = 1;
    this.heightH = 1;
    this.surfaceData = null;
    this.mudData = null;
    this.waterLevelMap = null;
    this.baseWaterLevelMap = null;
    this.floodActive = false;
    this.isRain = false;
    this.iceActive = false;
    this.snowStorm = false;
    this.weather = 'clear';
    this.spline = [];
    this.branches = [];
    this.totalLength = 0;
    this.scenery = [];
    this.collidableScenery = [];
    this.waterPools = [];
    this.structures = [];
    this.dummyCars = [];
    this.flagPoles = [];
    this.lightPosts = [];
    this.jumps = [];
    this.boostPads = [];
    this.pitStrips = [];
    this._structGrid = null;
    this._floodCache = null;
    this.atlasSlots = new Map();
    this.maxSlots = ATLAS_SLOTS * ATLAS_SLOTS;
    this.pathOrder = [];
    this.minimapView = null;
  }

  residentCount() {
    return this.chunks.size;
  }

  getChunk(cx, cy) {
    return this.chunks.get(chunkKey(cx, cy)) || null;
  }

  hasChunkAt(x, y) {
    const { cx, cy } = worldToChunk(x, y);
    return this.chunks.has(chunkKey(cx, cy));
  }

  _pixelChunk(ix, iy) {
    const cx = Math.floor(ix / CHUNK_SIZE);
    const cy = Math.floor(iy / CHUNK_SIZE);
    const chunk = this.chunks.get(chunkKey(cx, cy));
    if (!chunk) return null;
    return { chunk, lx: ix - cx * CHUNK_SIZE, ly: iy - cy * CHUNK_SIZE };
  }

  heightPixel(ix, iy) {
    const hit = this._pixelChunk(ix, iy);
    if (!hit) return SOCKET_HEIGHT;
    return hit.chunk.heightValues[hit.ly * CHUNK_SIZE + hit.lx];
  }

  surfacePixel(ix, iy) {
    const hit = this._pixelChunk(ix, iy);
    if (!hit) return null;
    const o = (hit.ly * CHUNK_SIZE + hit.lx) * 4;
    return hit.chunk.surface;
  }

  _repairChunkSeams(chunk) {
    if (!hasOutOfBounds(chunk.surface)) return;
    const n = CHUNK_SIZE;
    const d = chunk.surface;
    const cls = new Uint8Array(n * n);
    for (let p = 0, i = 0; p < n * n; p++, i += 4) {
      cls[p] = surfaceClass(d[i], d[i + 1], d[i + 2]);
    }
    const ox = chunk.cx * n;
    const oy = chunk.cy * n;
    const sampleCls = (lx, ly) => {
      if (lx >= 0 && ly >= 0 && lx < n && ly < n) return cls[ly * n + lx];
      const hit = this._pixelChunk(ox + lx, oy + ly);
      if (!hit) return 2;
      const o = (hit.ly * n + hit.lx) * 4;
      return surfaceClass(hit.chunk.surface[o], hit.chunk.surface[o + 1], hit.chunk.surface[o + 2]);
    };
    const sampleRgb = (lx, ly) => {
      if (lx >= 0 && ly >= 0 && lx < n && ly < n) {
        const o = (ly * n + lx) * 4;
        return [d[o], d[o + 1], d[o + 2], d[o + 3]];
      }
      const hit = this._pixelChunk(ox + lx, oy + ly);
      if (!hit) return [128, 0, 0, 255];
      const o = (hit.ly * n + hit.lx) * 4;
      const s = hit.chunk.surface;
      return [s[o], s[o + 1], s[o + 2], s[o + 3]];
    };
    const own = copyBytes(d);
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        if (cls[y * n + x] !== 2) continue;
        let oob = 0;
        let wall = 0;
        let free = null;
        let freeD2 = Infinity;
        for (let dy = -2; dy <= 2; dy++) {
          for (let dx = -2; dx <= 2; dx++) {
            const c = sampleCls(x + dx, y + dy);
            if (c === 2) oob++;
            else if (c === 1) wall++;
            else {
              const d2 = dx * dx + dy * dy;
              if (d2 < freeD2) {
                freeD2 = d2;
                free = sampleRgb(x + dx, y + dy);
              }
            }
          }
        }
        if (oob <= 10 && wall > 0 && free) {
          const o = (y * n + x) * 4;
          own[o] = free[0];
          own[o + 1] = free[1];
          own[o + 2] = free[2];
          own[o + 3] = free[3];
        }
      }
    }
    chunk.surface = own;
  }

  integrateChunk(placed) {
    const key = chunkKey(placed.cx, placed.cy);
    if (this.chunks.has(key)) return this.chunks.get(key);
    const chunk = {
      ...placed,
      surface: placed.surface,
      visual: placed.visual,
      mud: placed.mud,
      scenery: placed.scenery,
      heightValues: placed.heightValues,
      waterLevelMap: null,
      slot: this._allocSlot(key),
    };
    this.chunks.set(key, chunk);
    this._repairChunkSeams(chunk);
    this._rebuildDerived(chunk.cx, chunk.cy);
    this._updateBounds();
    return chunk;
  }

  removeChunk(cx, cy) {
    const key = chunkKey(cx, cy);
    const chunk = this.chunks.get(key);
    if (!chunk) return;
    this.chunks.delete(key);
    this.atlasSlots.delete(key);
    for (const [k, c] of this.chunks) if (c.slot < 0) c.slot = this._allocSlot(k);
    this._rebuildDerived(cx, cy);
    this._updateBounds();
  }

  /** A free atlas slot, or -1 when the atlas is full (the chunk still drives, it just isn't drawn yet). */
  _allocSlot(key) {
    if (this.atlasSlots.has(key)) return this.atlasSlots.get(key);
    const used = new Set(this.atlasSlots.values());
    let slot = 0;
    while (used.has(slot) && slot < this.maxSlots) slot++;
    if (slot >= this.maxSlots) return -1;
    this.atlasSlots.set(key, slot);
    return slot;
  }

  _updateBounds() {
    if (!this.chunks.size) {
      this.width = CHUNK_SIZE;
      this.height = CHUNK_SIZE;
      this.originX = 0;
      this.originY = 0;
      return;
    }
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const c of this.chunks.values()) {
      minX = Math.min(minX, c.cx);
      minY = Math.min(minY, c.cy);
      maxX = Math.max(maxX, c.cx);
      maxY = Math.max(maxY, c.cy);
    }
    this.originX = minX * CHUNK_SIZE;
    this.originY = minY * CHUNK_SIZE;
    this.width = (maxX - minX + 1) * CHUNK_SIZE;
    this.height = (maxY - minY + 1) * CHUNK_SIZE;
    this.heightW = this.width;
    this.heightH = this.height;
  }

  _worldProps() {
    const structures = [];
    const dummyCars = [];
    const flagPoles = [];
    const lightPosts = [];
    const soundEmitters = [];
    for (const c of this.chunks.values()) {
      const ox = c.cx * CHUNK_SIZE;
      const oy = c.cy * CHUNK_SIZE;
      for (const s of c.def.structures || []) structures.push(translateProp(s, ox, oy));
      for (const s of c.def.dummyCars || []) dummyCars.push(translateProp(s, ox, oy));
      for (const s of c.def.flagPoles || []) flagPoles.push(translateProp(s, ox, oy));
      for (const s of c.def.lightPosts || []) lightPosts.push(translateProp(s, ox, oy));
      for (const s of c.def.soundEmitters || []) soundEmitters.push(translateProp(s, ox, oy));
    }
    this.mapDef = {
      ...this.mapDef,
      structures,
      dummyCars,
      flagPoles,
      lightPosts,
      soundEmitters,
    };
  }

  /** Resident road centreline, in race direction: the order and direction of `pathOrder`. */
  _rebuildSpline() {
    const pts = [];
    const seen = new Set();
    const ordered = [];
    for (const cell of this.pathOrder || []) {
      const c = this.getChunk(cell.cx, cell.cy);
      if (!c || seen.has(chunkKey(c.cx, c.cy))) continue;
      if ((c.def.controlPoints || []).length < 2) continue;
      ordered.push({ c, cell });
      seen.add(chunkKey(c.cx, c.cy));
    }
    for (const c of this.chunks.values()) {
      if (seen.has(chunkKey(c.cx, c.cy))) continue;
      if ((c.def.controlPoints || []).length < 2) continue;
      ordered.push({ c, cell: null });
    }
    for (const { c, cell } of ordered) {
      const ox = c.cx * CHUNK_SIZE;
      const oy = c.cy * CHUNK_SIZE;
      const local = pointsInRaceDirection(c.def.controlPoints, cell).map((p) => ({ ...p, x: p.x + ox, y: p.y + oy }));
      const samples = buildBranchSpline(local, 24, {
        halfWidth: c.def.trackHalfWidth || 46,
        wallOffset: c.def.wallOffset || 76,
        terrainMix: 0,
      });
      for (const s of samples) {
        pts.push({
          ...s,
          t: 0,
          heading: Math.atan2(s.ty, s.tx),
        });
      }
    }
    if (!pts.length) {
      pts.push({ x: SOCKET_CENTER, y: SOCKET_CENTER, tx: 0, ty: 1, nx: -1, ny: 0, t: 0, heading: Math.PI / 2, halfWidth: 46, wallOffset: 76 });
    }
    let len = 0;
    for (let i = 1; i < pts.length; i++) len += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    let acc = 0;
    pts[0].t = 0;
    for (let i = 1; i < pts.length; i++) {
      acc += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
      pts[i].t = len > 0 ? acc / len : 0;
    }
    this.spline = pts;
    this.totalLength = len;
  }

  _extractChunkScenery(chunk) {
    const n = CHUNK_SIZE;
    const data = chunk.scenery;
    if (!data || !hasScenery(data)) return { items: [], pools: [], water: null };
    const visited = new Uint8Array(n * n);
    const items = [];
    const pools = [];
    let water = null;
    const ox = chunk.cx * n;
    const oy = chunk.cy * n;
    const classify = (lx, ly) => {
      if (lx < 0 || ly < 0 || lx >= n || ly >= n) {
        const hit = this._pixelChunk(ox + lx, oy + ly);
        if (!hit || !hit.chunk.scenery) return 0;
        const i = (hit.ly * n + hit.lx) * 4;
        const d = hit.chunk.scenery;
        return classifyData(d, i);
      }
      return classifyData(data, (ly * n + lx) * 4);
    };
    function classifyData(d, i) {
      if (d[i + 3] < 128) return 0;
      const r = d[i];
      const g = d[i + 1];
      const b = d[i + 2];
      if (r > 180 && g > 70 && g < 200 && b < 90) return 1;
      if (r < 100 && g > 100 && b < 100) return 2;
      if (r > 120 && g > 200 && b < 130) return 3;
      if (r < 90 && g > 90 && g < 210 && b > 185) return 4;
      return 0;
    }
    const CODE = [null, SCENERY_TYPES.STATIC_BOULDER, SCENERY_TYPES.TREE, SCENERY_TYPES.GRASS_TUFT, SCENERY_TYPES.WATER_POOL];
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const start = y * n + x;
        if (visited[start]) continue;
        const code = classify(x, y);
        if (!code) continue;
        const queue = [start];
        visited[start] = 1;
        let qh = 0;
        let sumX = 0;
        let sumY = 0;
        let count = 0;
        let minEdgeH = Infinity;
        let minInteriorH = Infinity;
        const isWater = code === 4;
        while (qh < queue.length) {
          const cur = queue[qh++];
          const cx = cur % n;
          const cy = (cur / n) | 0;
          sumX += ox + cx + 0.5;
          sumY += oy + cy + 0.5;
          count++;
          const curH = this.heightPixel(ox + cx, oy + cy);
          if (isWater && curH < minInteriorH) minInteriorH = curH;
          const neigh = [[cx - 1, cy], [cx + 1, cy], [cx, cy - 1], [cx, cy + 1]];
          let edge = false;
          for (const [nx, ny] of neigh) {
            if (classify(nx, ny) === code) {
              if (nx >= 0 && ny >= 0 && nx < n && ny < n) {
                const ni = ny * n + nx;
                if (!visited[ni]) {
                  visited[ni] = 1;
                  queue.push(ni);
                }
              }
            } else if (isWater) {
              edge = true;
              const nh = this.heightPixel(ox + nx, oy + ny);
              if (nh < minEdgeH) minEdgeH = nh;
            }
          }
          if (isWater && edge && curH < minEdgeH) minEdgeH = curH;
        }
        if (count < 4) continue;
        const worldX = sumX / count;
        const worldY = sumY / count;
        if (isWater) {
          const waterLevel = Number.isFinite(minEdgeH) ? minEdgeH : minInteriorH;
          if (!water) {
            water = new Float32Array(n * n);
            water.fill(-1);
          }
          for (const pIdx of queue) water[pIdx] = waterLevel;
          pools.push({
            type: SCENERY_TYPES.WATER_POOL,
            x: worldX,
            y: worldY,
            waterLevel,
            collidable: false,
          });
          continue;
        }
        const type = CODE[code];
        const radius = Math.max(1.5, Math.sqrt(count / Math.PI));
        const surface = this.getSurfaceAt(worldX, worldY);
        const inTrackZone = surface !== SURFACE_TYPES.OUT_OF_BOUNDS && surface !== SURFACE_TYPES.WALL;
        const collidable = inTrackZone && (type === SCENERY_TYPES.STATIC_BOULDER || type === SCENERY_TYPES.TREE);
        items.push({
          type,
          x: worldX,
          y: worldY,
          groundZ: this.getHeightAt(worldX, worldY),
          radius,
          size: type === SCENERY_TYPES.TREE ? radius / 4 : radius / 2.6,
          height: type === SCENERY_TYPES.TREE ? 18 * (radius / 4) : 5.5 * (radius / 2.6),
          variant: ((Math.floor(worldX) * 73 + Math.floor(worldY) * 137) >>> 0) % 4,
          inTrackZone,
          collidable,
        });
      }
    }
    return { items, pools, water };
  }

  /** Refreshes world data after the chunk at (cx, cy) came or went. Only it and its neighbours rescan scenery. */
  _rebuildDerived(cx, cy) {
    this._worldProps();
    this._rebuildSpline();
    this.scenery = [];
    this.collidableScenery = [];
    this.waterPools = [];
    for (const chunk of this.chunks.values()) {
      if (!chunk.extracted || Math.max(Math.abs(chunk.cx - cx), Math.abs(chunk.cy - cy)) <= 1) {
        chunk.extracted = this._extractChunkScenery(chunk);
        chunk.waterLevelMap = chunk.extracted.water;
      }
      const extracted = chunk.extracted;
      this.scenery.push(...extracted.items);
      for (const item of extracted.items) if (item.collidable) this.collidableScenery.push(item);
      this.waterPools.push(...extracted.pools);
    }
    this.setStructures(this.mapDef.structures || []);
    this.setDummyCars(this.mapDef.dummyCars || []);
    this.setFlagPoles(this.mapDef.flagPoles || []);
    this.setLightPosts(this.mapDef.lightPosts || []);
    this.waterLevelMap = null;
    this._applyFlood(weatherHasFlood(this.weather));
  }

  setStructures(defs) {
    const list = Array.isArray(defs) ? defs : [];
    const sample = (x, y) => this.getTerrainHeightAt(x, y);
    this.structures = list.map((def, i) => buildStructure(def, sample, i));
    if (!this.structures.length) {
      this._structGrid = null;
      return this.structures;
    }
    const pad = 8;
    this._structGrid = { cells: new Map() };
    for (const s of this.structures) {
      const c0 = Math.floor((s.minX - pad) / STRUCTURE_GRID_CELL);
      const c1 = Math.floor((s.maxX + pad) / STRUCTURE_GRID_CELL);
      const r0 = Math.floor((s.minY - pad) / STRUCTURE_GRID_CELL);
      const r1 = Math.floor((s.maxY + pad) / STRUCTURE_GRID_CELL);
      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) {
          const k = `${c},${r}`;
          const arr = this._structGrid.cells.get(k) || [];
          arr.push(s);
          this._structGrid.cells.set(k, arr);
        }
      }
    }
    return this.structures;
  }

  _structuresNear(x, y) {
    if (!this._structGrid) return null;
    const c = Math.floor(x / STRUCTURE_GRID_CELL);
    const r = Math.floor(y / STRUCTURE_GRID_CELL);
    return this._structGrid.cells.get(`${c},${r}`) || null;
  }

  getStructureTopAt(x, y, margin = 0) {
    const near = this._structuresNear(x, y);
    if (!near) return -Infinity;
    let top = -Infinity;
    for (const s of near) {
      const t = structureTopAt(s, x, y, margin);
      if (t > top) top = t;
    }
    return top;
  }

  getStructureCollision(x, y, z, margin = 0) {
    const near = this._structuresNear(x, y);
    if (!near) return null;
    for (const s of near) {
      const top = structureTopAt(s, x, y, margin);
      if (top > -Infinity && z < top - STRUCTURE_STEP_TOLERANCE) return s;
    }
    return null;
  }

  setFlagPoles(defs) {
    this.collidableScenery = this.collidableScenery.filter((s) => !s.flagPole);
    this.flagPoles = buildFlagPoles(defs, (x, y) => this.getHeightAt(x, y));
    for (const pole of this.flagPoles) for (const c of pole.collision) this.collidableScenery.push(c);
    return this.flagPoles;
  }

  setLightPosts(defs) {
    this.collidableScenery = this.collidableScenery.filter((s) => !s.lightPost);
    this.lightPosts = buildLightPosts(defs, (x, y) => this.getHeightAt(x, y));
    for (const post of this.lightPosts) for (const c of post.collision) this.collidableScenery.push(c);
    return this.lightPosts;
  }

  setDummyCars(defs) {
    this.collidableScenery = this.collidableScenery.filter((s) => !s.dummyCar);
    this.dummyCars = buildDummyCars(defs, (x, y) => this.getHeightAt(x, y));
    for (const car of this.dummyCars) for (const c of car.collision) this.collidableScenery.push(c);
    return this.dummyCars;
  }

  setWeather(weatherId) {
    const id = String(weatherId || 'clear');
    this.weather = id;
    this.iceActive = id === 'snow' || id === 'snowstorm';
    this.snowStorm = id === 'snowstorm';
    this.isRain = !this.iceActive && (id === 'rain' || id === 'storm');
    this._applyFlood(weatherHasFlood(id));
  }

  _applyFlood(wanted) {
    this.floodActive = false;
    this._floodCache = null;
    if (!wanted) return;
    // Flood is extracted per resident chunk when mud paint is present.
    this.floodActive = true;
  }

  getTerrainHeightAt(x, y) {
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const fx = x - x0;
    const fy = y - y0;
    const h00 = this.heightPixel(x0, y0);
    const h10 = this.heightPixel(x0 + 1, y0);
    const h01 = this.heightPixel(x0, y0 + 1);
    const h11 = this.heightPixel(x0 + 1, y0 + 1);
    const top = h00 + (h10 - h00) * fx;
    const bot = h01 + (h11 - h01) * fx;
    return top + (bot - top) * fy;
  }

  getHeightAt(x, y) {
    const terrain = this.getTerrainHeightAt(x, y);
    if (this._structGrid) {
      const top = this.getStructureTopAt(x, y, 0);
      if (top > terrain) return top;
    }
    return terrain;
  }

  getSlopeAlong(x, y, fx, fy, step = 3.0) {
    const hAhead = this.getHeightAt(x + fx * step, y + fy * step);
    const hBehind = this.getHeightAt(x - fx * step, y - fy * step);
    return (hAhead - hBehind) / (2 * step);
  }

  getWaterLevelAt(x, y) {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    const hit = this._pixelChunk(ix, iy);
    if (!hit || !hit.chunk.waterLevelMap) return -1;
    return hit.chunk.waterLevelMap[hit.ly * CHUNK_SIZE + hit.lx];
  }

  getWaterDepthAt(x, y) {
    const wl = this.getWaterLevelAt(x, y);
    if (wl < 0) return 0;
    const terrainH = this.getHeightAt(x, y);
    return wl > terrainH ? wl - terrainH : 0;
  }

  getDriveHeightAt(x, y) {
    const ground = this.getHeightAt(x, y);
    if (!this.iceActive) return ground;
    const wl = this.getWaterLevelAt(x, y);
    return wl > ground ? wl : ground;
  }

  getSurfaceAt(x, y) {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    const hit = this._pixelChunk(ix, iy);
    if (!hit) return SURFACE_TYPES.OUT_OF_BOUNDS;
    const idx = (hit.ly * CHUNK_SIZE + hit.lx) * 4;
    const d = hit.chunk.surface;
    const r = d[idx];
    const g = d[idx + 1];
    const b = d[idx + 2];
    if (r > 200 && g < 60 && b < 60) return SURFACE_TYPES.WALL;
    if (r > 90 && r <= 180 && g < 50 && b < 50) return SURFACE_TYPES.OUT_OF_BOUNDS;
    if (r > 200 && g < 60 && b > 200) return SURFACE_TYPES.PIT_STRIP;
    if (r < 60 && g > 200 && b > 200) return SURFACE_TYPES.BOOST;
    if (r < 60 && g > 200 && b < 60) return SURFACE_TYPES.START_FINISH;
    if (hit.chunk.waterLevelMap) {
      const wl = hit.chunk.waterLevelMap[hit.ly * CHUNK_SIZE + hit.lx];
      if (wl >= 0 && wl > this.getHeightAt(x, y)) return SURFACE_TYPES.WATER;
    }
    if (hit.chunk.mud && isMudPixel(hit.chunk.mud, idx)) return SURFACE_TYPES.MUD;
    if (r > 200 && g > 120 && b < 60) return SURFACE_TYPES.DIRT;
    if (r > 155 && r <= 200 && g > 70 && g <= 130 && b < 50) return SURFACE_TYPES.DIRT_TRACK;
    if (r > 90 && r < 180 && g > 150 && b < 80) return SURFACE_TYPES.GRASS;
    if (r > 80 && r < 145 && g > 50 && g < 110 && b < 70) return SURFACE_TYPES.MUD;
    if (r < 110 && g < 110 && b > 200) return SURFACE_TYPES.PAVEMENT;
    if (r > 130 && g > 50 && b > 200) return SURFACE_TYPES.ROCKS;
    return SURFACE_TYPES.OFFROAD;
  }

  /**
   * Nearest resident road sample. `Track` starts from the racer's last index, but here every index
   * moves when a chunk loads or unloads, so an old one can hold the car to the wrong leg of a
   * hairpin. The resident road is short enough to search whole.
   */
  findClosestSpline(x, y) {
    const pts = this.spline;
    let bestIdx = 0;
    let bestDist2 = Infinity;
    for (let i = 0; i < pts.length; i++) {
      const dx = x - pts[i].x;
      const dy = y - pts[i].y;
      const d2 = dx * dx + dy * dy;
      if (d2 < bestDist2) {
        bestDist2 = d2;
        bestIdx = i;
      }
    }
    const pt = pts[bestIdx];
    const lateral = (x - pt.x) * pt.nx + (y - pt.y) * pt.ny;
    return { index: bestIdx, point: pt, t: pt.t, dist: Math.sqrt(bestDist2), lateral };
  }

  findClosestSplineAtElevation(x, y, z, excludeIdx = -1, minDeltaT = 0.06, maxHorizDist = 72, maxVertDiff = 5.5) {
    return null;
  }

  findClosestRoadCenter(x, y) {
    return this.findClosestSpline(x, y);
  }

  sampleAtT(t) {
    const pts = this.spline;
    if (!pts.length) return { x: SOCKET_CENTER, y: SOCKET_CENTER, heading: Math.PI / 2, nx: -1, ny: 0, t: 0 };
    const u = Math.max(0, Math.min(1, t));
    let i = 0;
    while (i < pts.length - 1 && pts[i + 1].t < u) i++;
    return pts[i];
  }

  getStartGrid(count) {
    const slots = [];
    const mid = this.spline[Math.floor(this.spline.length / 2)] || this.spline[0];
    for (let i = 0; i < count; i++) {
      slots.push({
        x: mid.x,
        y: mid.y,
        heading: mid.heading,
        t: mid.t,
        lane: 0,
      });
    }
    return slots;
  }

  getSize() {
    return this.width;
  }

  /** Sample visual / packed height for the software renderer. */
  sampleVisual(ix, iy) {
    const hit = this._pixelChunk(ix, iy);
    if (!hit) return [40, 48, 36];
    const o = (hit.ly * CHUNK_SIZE + hit.lx) * 4;
    const v = hit.chunk.visual;
    return [v[o], v[o + 1], v[o + 2]];
  }

  /** Player-centred resident window for the HUD minimap. */
  updateMinimapView(x, y) {
    const span = CHUNK_SIZE * 2.5;
    this.minimapView = {
      originX: x - span / 2,
      originY: y - span / 2,
      size: span,
    };
    return this.minimapView;
  }

  paintMinimap(rgba, size, x, y) {
    const view = this.updateMinimapView(x, y);
    for (let py = 0; py < size; py++) {
      for (let px = 0; px < size; px++) {
        const wx = view.originX + ((px + 0.5) / size) * view.size;
        const wy = view.originY + ((py + 0.5) / size) * view.size;
        const rgb = this.sampleVisual(Math.floor(wx), Math.floor(wy));
        const o = (py * size + px) * 4;
        rgba[o] = rgb[0];
        rgba[o + 1] = rgb[1];
        rgba[o + 2] = rgb[2];
        rgba[o + 3] = 255;
      }
    }
    return view;
  }
}

/** `layersTurned` means the rasters already carry the rotation, as they do coming from the worker. */
export function makePlacedChunk({ cx, cy, def, layers, layersTurned = false, turns = 0, source = 'generate', loadMs = 0 }) {
  const rotatedDef = rotateChunkDef(def, turns);
  const rotatedLayers = layersTurned ? layers : rotateChunkLayers(layers, turns);
  return {
    cx,
    cy,
    turns,
    id: def.id,
    type: def.type,
    def: rotatedDef,
    source,
    loadMs,
    visual: rotatedLayers.visual,
    visualRaw: rotatedLayers.visual,
    surface: rotatedLayers.surface,
    mud: rotatedLayers.mud,
    scenery: rotatedLayers.scenery,
    heightValues: rotatedLayers.heightValues,
    heightRgba: rotatedLayers.heightRgba,
  };
}

export function layersForDef(def) {
  if (!def || def.type === 'field') return generateFieldLayers();
  return generateChunkLayers(def);
}

export { CHUNK_MAX_HEIGHT };
