// 512x512 map chunks: sockets, cardinal rotation, starter recipes, and layer generation.
// Isomorphic (no DOM). Not a rule module: existing race maps keep using Track unchanged.

import {
  TRACK_HALF_WIDTH,
  WALL_OFFSET,
  WALL_THICKNESS,
  WALL_HEIGHT,
  SURFACE_COLORS,
  buildBranchSpline,
} from './track-data.js';
import { encodeHeightValues, HEIGHT_ENCODINGS } from './height-codec.js';

export const CHUNK_SIZE = 512;
export const CHUNK_HALF_WIDTH = TRACK_HALF_WIDTH;
export const CHUNK_WALL_OFFSET = WALL_OFFSET;
export const CHUNK_MAX_HEIGHT = 88;
export const CHUNK_HEIGHT_ENCODING = HEIGHT_ENCODINGS.RG16;
export const SOCKET_HEIGHT = 16;
export const SOCKET_CENTER = CHUNK_SIZE / 2;
export const CHUNK_EDGES = Object.freeze(['N', 'E', 'S', 'W']);
export const CHUNK_TYPES = Object.freeze(['straight', 'technical', 'corner']);
export const STREAM_RADIUS = 2;
export const STREAM_UNLOAD_RADIUS = 3;
export const ENDLESS_MAP_ID = 'endless-chunks';

const EDGE_DELTA = Object.freeze({
  N: { dx: 0, dy: -1 },
  E: { dx: 1, dy: 0 },
  S: { dx: 0, dy: 1 },
  W: { dx: -1, dy: 0 },
});
const OPPOSITE = Object.freeze({ N: 'S', E: 'W', S: 'N', W: 'E' });
const ROTATE_EDGE_CW = Object.freeze({ N: 'E', E: 'S', S: 'W', W: 'N' });

export const STARTER_CHUNKS = Object.freeze([
  { id: 'straight', type: 'straight', name: 'Straight', sockets: ['N', 'S'] },
  { id: 'technical', type: 'technical', name: 'Technical', sockets: ['N', 'S'] },
  { id: 'corner', type: 'corner', name: 'Corner', sockets: ['N', 'E'] },
]);

export function chunkKey(cx, cy) {
  return `${cx | 0},${cy | 0}`;
}

export function parseChunkKey(key) {
  const [cx, cy] = String(key).split(',').map(Number);
  return { cx, cy };
}

export function worldToChunk(x, y) {
  return { cx: Math.floor(x / CHUNK_SIZE), cy: Math.floor(y / CHUNK_SIZE) };
}

export function chunkOrigin(cx, cy) {
  return { x: cx * CHUNK_SIZE, y: cy * CHUNK_SIZE };
}

export function oppositeEdge(edge) {
  return OPPOSITE[edge] || null;
}

export function edgeDelta(edge) {
  return EDGE_DELTA[edge] || { dx: 0, dy: 0 };
}

export function rotateEdge(edge, turns) {
  let e = edge;
  const n = ((turns % 4) + 4) % 4;
  for (let i = 0; i < n; i++) e = ROTATE_EDGE_CW[e];
  return e;
}

/** Outward heading in radians: leaving the chunk through this edge. +y is south. */
export function edgeOutwardHeading(edge) {
  if (edge === 'N') return -Math.PI / 2;
  if (edge === 'S') return Math.PI / 2;
  if (edge === 'E') return 0;
  if (edge === 'W') return Math.PI;
  return 0;
}

export function wrapAngle(a) {
  let x = a;
  while (x > Math.PI) x -= Math.PI * 2;
  while (x < -Math.PI) x += Math.PI * 2;
  return x;
}

export function headingsMatch(a, b, tol = 0.08) {
  return Math.abs(wrapAngle(a - b)) <= tol;
}

export function socketLocalPoint(edge) {
  if (edge === 'N') return { x: SOCKET_CENTER, y: 0 };
  if (edge === 'S') return { x: SOCKET_CENTER, y: CHUNK_SIZE - 1 };
  if (edge === 'E') return { x: CHUNK_SIZE - 1, y: SOCKET_CENTER };
  if (edge === 'W') return { x: 0, y: SOCKET_CENTER };
  return { x: SOCKET_CENTER, y: SOCKET_CENTER };
}

export function makeSocket(edge, extras = {}) {
  const p = socketLocalPoint(edge);
  return {
    edge,
    x: p.x,
    y: p.y,
    heading: edgeOutwardHeading(edge),
    halfWidth: extras.halfWidth ?? CHUNK_HALF_WIDTH,
    wallOffset: extras.wallOffset ?? CHUNK_WALL_OFFSET,
    elevation: extras.elevation ?? SOCKET_HEIGHT,
  };
}

export function socketsForType(type) {
  if (type === 'corner') return [makeSocket('N'), makeSocket('E')];
  return [makeSocket('N'), makeSocket('S')];
}

export function typeEdgesAreValid(type, edges) {
  const set = [...new Set(edges)].sort().join('');
  if (type === 'corner') {
    if (edges.length !== 2) return false;
    const a = edges[0];
    const b = edges[1];
    return a !== b && oppositeEdge(a) !== b;
  }
  if (type === 'straight' || type === 'technical') {
    return edges.length === 2 && oppositeEdge(edges[0]) === edges[1];
  }
  if (type === 'field') return edges.length === 0;
  return Boolean(set);
}

function catmullControl(points) {
  return points.map((p) => ({
    x: p.x,
    y: p.y,
    halfWidth: p.halfWidth ?? CHUNK_HALF_WIDTH,
    wallOffset: p.wallOffset ?? CHUNK_WALL_OFFSET,
    terrainMix: p.terrainMix ?? 0,
  }));
}

export function starterControlPoints(type) {
  const c = SOCKET_CENTER;
  const last = CHUNK_SIZE - 1;
  if (type === 'straight') {
    return catmullControl([
      { x: c, y: 0 },
      { x: c, y: 128 },
      { x: c, y: 256 },
      { x: c, y: 384 },
      { x: c, y: last },
    ]);
  }
  if (type === 'technical') {
    return catmullControl([
      { x: c, y: 0 },
      { x: c, y: 70 },
      { x: 318, y: 130 },
      { x: 210, y: 190 },
      { x: 168, y: 250 },
      { x: 230, y: 292 },
      { x: 330, y: 268 },
      { x: 348, y: 330 },
      { x: 250, y: 372 },
      { x: 188, y: 430 },
      { x: c, y: 470 },
      { x: c, y: last },
    ]);
  }
  if (type === 'corner') {
    const pts = [{ x: c, y: 0 }, { x: c, y: 90 }, { x: c, y: 150 }];
    const r = 106;
    const cx = c + r;
    const cy = 150;
    for (let i = 1; i <= 10; i++) {
      const t = (i / 10) * (Math.PI / 2);
      pts.push({ x: cx - Math.cos(t) * r, y: cy + Math.sin(t) * r });
    }
    pts.push({ x: 400, y: c }, { x: last, y: c });
    return catmullControl(pts);
  }
  return [];
}

export function makeChunkDef(id, type, extras = {}) {
  const sockets = extras.sockets || socketsForType(type);
  return {
    id,
    type,
    name: extras.name || id,
    size: CHUNK_SIZE,
    maxHeight: CHUNK_MAX_HEIGHT,
    heightEncoding: CHUNK_HEIGHT_ENCODING,
    trackHalfWidth: CHUNK_HALF_WIDTH,
    wallOffset: CHUNK_WALL_OFFSET,
    controlPoints: extras.controlPoints || starterControlPoints(type),
    sockets,
    structures: extras.structures || [],
    dummyCars: extras.dummyCars || [],
    flagPoles: extras.flagPoles || [],
    lightPosts: extras.lightPosts || [],
    soundEmitters: extras.soundEmitters || [],
    branches: extras.branches || [],
  };
}

export function getStarterChunkDef(id) {
  const row = STARTER_CHUNKS.find((c) => c.id === id || c.type === id);
  if (!row) return null;
  return makeChunkDef(row.id, row.type, { name: row.name });
}

export function listStarterChunkDefs() {
  return STARTER_CHUNKS.map((row) => makeChunkDef(row.id, row.type, { name: row.name }));
}

function fillRgba(n, r, g, b, a = 255) {
  const data = new Uint8ClampedArray(n * n * 4);
  for (let i = 0; i < n * n; i++) {
    const o = i * 4;
    data[o] = r;
    data[o + 1] = g;
    data[o + 2] = b;
    data[o + 3] = a;
  }
  return data;
}

function setPx(data, n, x, y, rgb, a = 255) {
  if (x < 0 || y < 0 || x >= n || y >= n) return;
  const o = (y * n + x) * 4;
  data[o] = rgb[0];
  data[o + 1] = rgb[1];
  data[o + 2] = rgb[2];
  data[o + 3] = a;
}

function nearestOnSpline(samples, x, y) {
  let best = 0;
  let bestD = Infinity;
  let lat = 0;
  for (let i = 0; i < samples.length; i++) {
    const p = samples[i];
    const dx = x - p.x;
    const dy = y - p.y;
    const d2 = dx * dx + dy * dy;
    if (d2 < bestD) {
      bestD = d2;
      best = i;
      lat = dx * p.nx + dy * p.ny;
    }
  }
  return { dist: Math.sqrt(bestD), lat, sample: samples[best] };
}

function applySocketApron(n, surface, visual, height, sockets) {
  const apron = 28;
  for (const sock of sockets) {
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        let along = 0;
        let lat = 0;
        if (sock.edge === 'N') {
          along = y;
          lat = x + 0.5 - SOCKET_CENTER;
        } else if (sock.edge === 'S') {
          along = n - 1 - y;
          lat = x + 0.5 - SOCKET_CENTER;
        } else if (sock.edge === 'W') {
          along = x;
          lat = y + 0.5 - SOCKET_CENTER;
        } else {
          along = n - 1 - x;
          lat = y + 0.5 - SOCKET_CENTER;
        }
        if (along > apron) continue;
        const a = Math.abs(lat);
        const i = y * n + x;
        if (a <= sock.halfWidth) {
          setPx(surface, n, x, y, SURFACE_COLORS.PAVEMENT);
          setPx(visual, n, x, y, [64, 64, 72]);
          height[i] = sock.elevation;
        } else if (a <= sock.halfWidth + 8) {
          setPx(surface, n, x, y, SURFACE_COLORS.GRASS);
          setPx(visual, n, x, y, [92, 140, 48]);
          height[i] = sock.elevation;
        } else if (a <= sock.wallOffset) {
          setPx(surface, n, x, y, SURFACE_COLORS.GRASS);
          setPx(visual, n, x, y, [92, 140, 48]);
          height[i] = sock.elevation;
        } else if (a <= sock.wallOffset + WALL_THICKNESS) {
          setPx(surface, n, x, y, SURFACE_COLORS.WALL);
          setPx(visual, n, x, y, [160, 48, 40]);
          height[i] = sock.elevation + WALL_HEIGHT;
        }
      }
    }
  }
}

/**
 * Stamp a chunk's raster layers from its open spline and sockets.
 * Returns CPU buffers the game, editor, tests, and PNG writer can share.
 */
export function generateChunkLayers(def) {
  const n = CHUNK_SIZE;
  const type = def.type || 'straight';
  const sockets = (def.sockets && def.sockets.length ? def.sockets : socketsForType(type)).map((s) => ({
    ...makeSocket(s.edge, s),
    ...s,
    heading: s.heading ?? edgeOutwardHeading(s.edge),
  }));
  const visual = fillRgba(n, 78, 118, 42);
  const surface = fillRgba(n, SURFACE_COLORS.GRASS[0], SURFACE_COLORS.GRASS[1], SURFACE_COLORS.GRASS[2]);
  const mud = fillRgba(n, 0, 0, 0, 0);
  const scenery = fillRgba(n, 0, 0, 0, 0);
  const height = new Float32Array(n * n);
  height.fill(SOCKET_HEIGHT);

  const pts = def.controlPoints && def.controlPoints.length >= 2
    ? def.controlPoints
    : starterControlPoints(type);
  if (pts.length >= 2) {
    const samples = buildBranchSpline(pts, 18, {
      halfWidth: def.trackHalfWidth || CHUNK_HALF_WIDTH,
      wallOffset: def.wallOffset || CHUNK_WALL_OFFSET,
      terrainMix: 0,
    });
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const hit = nearestOnSpline(samples, x + 0.5, y + 0.5);
        const hw = hit.sample.halfWidth || CHUNK_HALF_WIDTH;
        const wo = hit.sample.wallOffset || CHUNK_WALL_OFFSET;
        const i = y * n + x;
        if (hit.dist <= hw) {
          setPx(surface, n, x, y, SURFACE_COLORS.PAVEMENT);
          setPx(visual, n, x, y, [58, 58, 66]);
          height[i] = SOCKET_HEIGHT;
        } else if (hit.dist <= hw + 10) {
          setPx(surface, n, x, y, SURFACE_COLORS.GRASS);
          setPx(visual, n, x, y, [96, 146, 50]);
          height[i] = SOCKET_HEIGHT + (hit.dist - hw) * 0.02;
        } else if (hit.dist <= wo) {
          height[i] = SOCKET_HEIGHT + 0.4;
        } else if (hit.dist <= wo + WALL_THICKNESS) {
          setPx(surface, n, x, y, SURFACE_COLORS.WALL);
          setPx(visual, n, x, y, [168, 42, 36]);
          height[i] = SOCKET_HEIGHT + WALL_HEIGHT;
        }
      }
    }
  }

  applySocketApron(n, surface, visual, height, sockets);

  const heightRgba = encodeHeightValues(height, def.maxHeight || CHUNK_MAX_HEIGHT, def.heightEncoding || CHUNK_HEIGHT_ENCODING);
  return {
    width: n,
    height: n,
    visual,
    surface,
    mud,
    scenery,
    heightValues: height,
    heightRgba,
    sockets,
    controlPoints: pts,
  };
}

export function generateFieldLayers() {
  const n = CHUNK_SIZE;
  const visual = fillRgba(n, 78, 118, 42);
  const surface = fillRgba(n, SURFACE_COLORS.GRASS[0], SURFACE_COLORS.GRASS[1], SURFACE_COLORS.GRASS[2]);
  const mud = fillRgba(n, 0, 0, 0, 0);
  const scenery = fillRgba(n, 0, 0, 0, 0);
  const height = new Float32Array(n * n);
  height.fill(SOCKET_HEIGHT);
  const heightRgba = encodeHeightValues(height, CHUNK_MAX_HEIGHT, CHUNK_HEIGHT_ENCODING);
  return {
    width: n,
    height: n,
    visual,
    surface,
    mud,
    scenery,
    heightValues: height,
    heightRgba,
    sockets: [],
    controlPoints: [],
  };
}

function rotateIndex(x, y, n, turns) {
  let px = x;
  let py = y;
  const t = ((turns % 4) + 4) % 4;
  for (let i = 0; i < t; i++) {
    const nx = n - 1 - py;
    const ny = px;
    px = nx;
    py = ny;
  }
  return { x: px, y: py };
}

export function rotatePoint(x, y, turns, n = CHUNK_SIZE) {
  let px = x;
  let py = y;
  const t = ((turns % 4) + 4) % 4;
  for (let i = 0; i < t; i++) {
    const nx = n - py;
    const ny = px;
    px = nx;
    py = ny;
  }
  return { x: px, y: py };
}

export function rotateRgba(src, n, turns) {
  const t = ((turns % 4) + 4) % 4;
  if (!t) return src instanceof Uint8ClampedArray ? src : new Uint8ClampedArray(src);
  const out = new Uint8ClampedArray(n * n * 4);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const d = rotateIndex(x, y, n, t);
      const si = (y * n + x) * 4;
      const di = (d.y * n + d.x) * 4;
      out[di] = src[si];
      out[di + 1] = src[si + 1];
      out[di + 2] = src[si + 2];
      out[di + 3] = src[si + 3];
    }
  }
  return out;
}

export function rotateHeights(src, n, turns) {
  const t = ((turns % 4) + 4) % 4;
  if (!t) return src instanceof Float32Array ? src : new Float32Array(src);
  const out = new Float32Array(n * n);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const d = rotateIndex(x, y, n, t);
      out[d.y * n + d.x] = src[y * n + x];
    }
  }
  return out;
}

export function rotateHeading(heading, turns) {
  return wrapAngle(heading + (((turns % 4) + 4) % 4) * (Math.PI / 2));
}

export function rotateSocket(sock, turns) {
  const edge = rotateEdge(sock.edge, turns);
  const p = socketLocalPoint(edge);
  return {
    ...sock,
    edge,
    x: p.x,
    y: p.y,
    heading: edgeOutwardHeading(edge),
  };
}

function rotateProp(item, turns) {
  if (!item) return item;
  const p = rotatePoint(item.x, item.y, turns);
  const next = { ...item, x: p.x, y: p.y };
  if (Number.isFinite(item.angle)) next.angle = (item.angle + (((turns % 4) + 4) % 4) * 90) % 360;
  return next;
}

export function rotateChunkDef(def, turns) {
  const t = ((turns % 4) + 4) % 4;
  if (!t) return { ...def, sockets: (def.sockets || []).map((s) => ({ ...s })), controlPoints: (def.controlPoints || []).map((p) => ({ ...p })) };
  return {
    ...def,
    controlPoints: (def.controlPoints || []).map((p) => {
      const r = rotatePoint(p.x, p.y, t);
      return { ...p, x: r.x, y: r.y };
    }),
    sockets: (def.sockets || []).map((s) => rotateSocket(s, t)),
    structures: (def.structures || []).map((s) => rotateProp(s, t)),
    dummyCars: (def.dummyCars || []).map((s) => rotateProp(s, t)),
    flagPoles: (def.flagPoles || []).map((s) => rotateProp(s, t)),
    lightPosts: (def.lightPosts || []).map((s) => rotateProp(s, t)),
    soundEmitters: (def.soundEmitters || []).map((s) => {
      const p = rotatePoint(s.x, s.y, t);
      return { ...s, x: p.x, y: p.y };
    }),
    branches: (def.branches || []).map((b) => ({
      ...b,
      points: (b.points || []).map((p) => {
        const r = rotatePoint(p.x, p.y, t);
        return { ...p, x: r.x, y: r.y };
      }),
    })),
  };
}

export function rotateChunkLayers(layers, turns) {
  const n = layers.width || CHUNK_SIZE;
  const t = ((turns % 4) + 4) % 4;
  if (!t) return layers;
  return {
    ...layers,
    visual: rotateRgba(layers.visual, n, t),
    surface: rotateRgba(layers.surface, n, t),
    mud: rotateRgba(layers.mud, n, t),
    scenery: rotateRgba(layers.scenery, n, t),
    heightValues: rotateHeights(layers.heightValues, n, t),
    heightRgba: rotateRgba(layers.heightRgba, n, t),
    sockets: (layers.sockets || []).map((s) => rotateSocket(s, t)),
    controlPoints: (layers.controlPoints || []).map((p) => {
      const r = rotatePoint(p.x, p.y, t);
      return { ...p, x: r.x, y: r.y };
    }),
  };
}

export function validateChunkDef(def) {
  const problems = [];
  if (!def || typeof def !== 'object') return ['missing chunk def'];
  if (def.size !== CHUNK_SIZE) problems.push(`size must be ${CHUNK_SIZE}`);
  const type = def.type;
  if (type !== 'field' && !CHUNK_TYPES.includes(type)) problems.push(`unknown type ${type}`);
  const sockets = def.sockets || [];
  const edges = sockets.map((s) => s.edge);
  if (!typeEdgesAreValid(type, edges)) problems.push(`sockets do not match type ${type}`);
  for (const s of sockets) {
    const p = socketLocalPoint(s.edge);
    if (Math.abs(s.x - p.x) > 0.51 || Math.abs(s.y - p.y) > 0.51) {
      problems.push(`socket ${s.edge} is not at the edge center`);
    }
    if (!headingsMatch(s.heading ?? edgeOutwardHeading(s.edge), edgeOutwardHeading(s.edge))) {
      problems.push(`socket ${s.edge} heading is not perpendicular to the edge`);
    }
    if (Math.abs((s.halfWidth ?? CHUNK_HALF_WIDTH) - CHUNK_HALF_WIDTH) > 0.01) {
      problems.push(`socket ${s.edge} halfWidth must be ${CHUNK_HALF_WIDTH}`);
    }
    if (Math.abs((s.elevation ?? SOCKET_HEIGHT) - SOCKET_HEIGHT) > 0.05) {
      problems.push(`socket ${s.edge} elevation must be ${SOCKET_HEIGHT}`);
    }
  }
  if (type !== 'field') {
    const pts = def.controlPoints || [];
    if (pts.length < 2) problems.push('open through-road needs at least 2 control points');
    else {
      for (const s of sockets) {
        const p = socketLocalPoint(s.edge);
        const d0 = Math.hypot(pts[0].x - p.x, pts[0].y - p.y);
        const d1 = Math.hypot(pts[pts.length - 1].x - p.x, pts[pts.length - 1].y - p.y);
        if (d0 > 2 && d1 > 2) problems.push(`spline does not meet socket ${s.edge}`);
      }
    }
  }
  return problems;
}

export function socketsCompatible(a, b) {
  if (!a || !b) return false;
  if (oppositeEdge(a.edge) !== b.edge) return false;
  if (Math.abs((a.halfWidth ?? CHUNK_HALF_WIDTH) - (b.halfWidth ?? CHUNK_HALF_WIDTH)) > 0.01) return false;
  if (Math.abs((a.wallOffset ?? CHUNK_WALL_OFFSET) - (b.wallOffset ?? CHUNK_WALL_OFFSET)) > 0.01) return false;
  if (Math.abs((a.elevation ?? SOCKET_HEIGHT) - (b.elevation ?? SOCKET_HEIGHT)) > 0.05) return false;
  const ha = a.heading ?? edgeOutwardHeading(a.edge);
  const hb = b.heading ?? edgeOutwardHeading(b.edge);
  return headingsMatch(ha, hb + Math.PI) || headingsMatch(ha + Math.PI, hb);
}

export function connectionBetween(chunkA, chunkB, edgeFromA) {
  const sockA = (chunkA.sockets || []).find((s) => s.edge === edgeFromA);
  const sockB = (chunkB.sockets || []).find((s) => s.edge === oppositeEdge(edgeFromA));
  return socketsCompatible(sockA, sockB);
}

/** Seeded 0..1 RNG (mulberry32). */
export function chunkRng(seed) {
  let t = (seed >>> 0) || 1;
  return () => {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Pick a catalog type and rotation so `entryEdge` can receive a road from the previous chunk.
 * `entryEdge` is the edge of the NEW chunk that faces the previous one.
 */
export function pickChunkForEntry(entryEdge, rng, preferId = null) {
  const catalog = STARTER_CHUNKS;
  const wanted = preferId ? catalog.find((c) => c.id === preferId) : null;
  const order = wanted ? [wanted, ...catalog.filter((c) => c !== wanted)] : catalog;
  const ranked = [];
  for (const row of order) {
    for (let turns = 0; turns < 4; turns++) {
      const def = rotateChunkDef(makeChunkDef(row.id, row.type, { name: row.name }), turns);
      if ((def.sockets || []).some((s) => s.edge === entryEdge)) {
        ranked.push({ id: row.id, type: row.type, turns, def });
      }
    }
  }
  if (!ranked.length) return null;
  if (wanted) {
    const hit = ranked.find((r) => r.id === wanted.id);
    if (hit && rng() < 0.55) return hit;
  }
  return ranked[Math.floor(rng() * ranked.length)];
}

export function otherSocket(def, entryEdge) {
  return (def.sockets || []).find((s) => s.edge !== entryEdge) || null;
}

export function translateProp(item, ox, oy) {
  if (!item) return item;
  return { ...item, x: item.x + ox, y: item.y + oy };
}
