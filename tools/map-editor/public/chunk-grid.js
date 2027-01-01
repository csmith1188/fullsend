// Chunk grid model for the map editor: which chunk sits in which cell, and how edits on the
// grid canvas get back to the chunks. No DOM.
//
// A chunk document is kept in its authored orientation. A cell only points at a document and
// turns it, so two cells with the same id are the same chunk: an edit in one shows in both.
// Every layer is held as one 32-bit word per pixel (RGBA, or the bits of a height float).

import {
  CHUNK_SIZE,
  connectionBetween,
  edgeDelta,
  oppositeEdge,
  rotateChunkDef,
  CHUNK_EDGES,
} from '/shared/map-chunks.js';

/** Cells per side. Nine chunks is the neighbourhood the game keeps loaded around a player. */
export const GRID_SIDE = 3;
export const LAYER_KEYS = Object.freeze(['visual', 'surface', 'mud', 'scenery', 'height']);
export const PROP_KEYS = Object.freeze(['structures', 'dummyCars', 'flagPoles', 'lightPosts', 'soundEmitters']);

/** Fields the editor adds to the def on the canvas that do not belong in chunk.json. */
const CANVAS_ONLY = [
  'chunked', 'workspace', 'cup', 'laps', 'chunkSockets', 'chunkSplines',
  'pitStrips', 'triggerGates', 'cameras', 'poiZones', 'weatherController',
];

export function asWords(arr) {
  return new Uint32Array(arr.buffer, arr.byteOffset, arr.byteLength >> 2);
}

export function makeChunkDoc(def, layers, { dirty = false } = {}) {
  const doc = { id: def.id, def, layers: {}, dirty, rev: 0 };
  for (const key of LAYER_KEYS) doc.layers[key] = asWords(layers[key]).slice();
  return doc;
}

export function copyChunkDoc(doc, id) {
  const def = { ...structuredClone(doc.def), id, name: id };
  delete def.assets;
  return makeChunkDoc(def, doc.layers, { dirty: true });
}

export function touchDoc(doc) {
  doc.dirty = true;
  doc.rev += 1;
}

export function uniqueChunkId(base, taken) {
  const root = base.slice(0, 56);
  if (!taken.has(root)) return root;
  for (let i = 2; ; i++) if (!taken.has(`${root}-${i}`)) return `${root}-${i}`;
}

export function cellAt(cells, cx, cy) {
  return cells.find((c) => c.cx === cx && c.cy === cy) || null;
}

/** Cells and pixels covered by the occupied part of the grid. */
export function gridBounds(cells) {
  const xs = cells.map((c) => c.cx);
  const ys = cells.map((c) => c.cy);
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  const cols = Math.max(...xs) - minX + 1;
  const rows = Math.max(...ys) - minY + 1;
  return { minX, minY, cols, rows, width: cols * CHUNK_SIZE, height: rows * CHUNK_SIZE };
}

export function cellOrigin(cell, bounds) {
  return { x: (cell.cx - bounds.minX) * CHUNK_SIZE, y: (cell.cy - bounds.minY) * CHUNK_SIZE };
}

/** Canvas index of authored pixel (x, y) is start + x*stepX + y*stepY, whatever the rotation. */
function cellIndexMap(cell, bounds) {
  const o = cellOrigin(cell, bounds);
  const at = (x, y) => {
    let px = x;
    let py = y;
    for (let i = 0; i < cell.turns; i++) [px, py] = [CHUNK_SIZE - 1 - py, px];
    return (o.y + py) * bounds.width + o.x + px;
  };
  const start = at(0, 0);
  return { start, stepX: at(1, 0) - start, stepY: at(0, 1) - start };
}

const WHOLE_CHUNK = Object.freeze({ x0: 0, y0: 0, x1: CHUNK_SIZE - 1, y1: CHUNK_SIZE - 1 });

/** Draw a chunk layer into its cell; `box` (authored pixels, inclusive) limits it to a part. */
export function blitCell(doc, cell, key, canvasWords, bounds, box = WHOLE_CHUNK) {
  const src = doc.layers[key];
  const { start, stepX, stepY } = cellIndexMap(cell, bounds);
  for (let y = box.y0; y <= box.y1; y++) {
    let i = y * CHUNK_SIZE + box.x0;
    let c = start + y * stepY + box.x0 * stepX;
    for (let x = box.x0; x <= box.x1; x++, i++, c += stepX) canvasWords[c] = src[i];
  }
}

/** The canvas rectangle an authored box covers in a cell. */
export function boxOnCanvas(cell, bounds, box) {
  const { start, stepX, stepY } = cellIndexMap(cell, bounds);
  const a = start + box.x0 * stepX + box.y0 * stepY;
  const b = start + box.x1 * stepX + box.y1 * stepY;
  const [ax, ay] = [a % bounds.width, Math.floor(a / bounds.width)];
  const [bx, by] = [b % bounds.width, Math.floor(b / bounds.width)];
  return { x0: Math.min(ax, bx), y0: Math.min(ay, by), x1: Math.max(ax, bx), y1: Math.max(ay, by) };
}

/**
 * Take one painted layer off the canvas into the chunk documents. Only pixels that differ from
 * the document count, so a stroke across two copies of a chunk keeps both halves.
 * @returns {Map<string, {x0, y0, x1, y1}>} the changed chunks and the authored box that changed
 */
export function commitLayer(cells, docs, key, canvasWords, bounds) {
  const next = new Map();
  const boxes = new Map();
  for (const cell of cells) {
    const base = docs.get(cell.id).layers[key];
    const { start, stepX, stepY } = cellIndexMap(cell, bounds);
    let out = next.get(cell.id);
    let box = boxes.get(cell.id);
    for (let y = 0, i = 0; y < CHUNK_SIZE; y++) {
      let c = start + y * stepY;
      for (let x = 0; x < CHUNK_SIZE; x++, i++, c += stepX) {
        if (canvasWords[c] === base[i]) continue;
        if (!out) {
          out = base.slice();
          next.set(cell.id, out);
          box = { x0: x, y0: y, x1: x, y1: y };
          boxes.set(cell.id, box);
        }
        out[i] = canvasWords[c];
        if (x < box.x0) box.x0 = x;
        if (x > box.x1) box.x1 = x;
        if (y < box.y0) box.y0 = y;
        if (y > box.y1) box.y1 = y;
      }
    }
  }
  for (const [id, words] of next) {
    const doc = docs.get(id);
    doc.layers[key] = words;
    touchDoc(doc);
  }
  return boxes;
}

/**
 * Blank the empty cells inside the bounds: paint there belongs to no chunk.
 * @returns {Array<{x0, y0, x1, y1}>} canvas rectangles that held paint
 */
export function clearHoles(cells, canvasWords, bounds) {
  const cleared = [];
  for (let row = 0; row < bounds.rows; row++) {
    for (let col = 0; col < bounds.cols; col++) {
      if (cellAt(cells, bounds.minX + col, bounds.minY + row)) continue;
      const x0 = col * CHUNK_SIZE;
      const y0 = row * CHUNK_SIZE;
      let painted = false;
      for (let y = y0; y < y0 + CHUNK_SIZE; y++) {
        const at = y * bounds.width + x0;
        for (let i = at; i < at + CHUNK_SIZE; i++) {
          if (!canvasWords[i]) continue;
          canvasWords[i] = 0;
          painted = true;
        }
      }
      if (painted) cleared.push({ x0, y0, x1: x0 + CHUNK_SIZE - 1, y1: y0 + CHUNK_SIZE - 1 });
    }
  }
  return cleared;
}

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------
const round3 = (v) => Math.round(v * 1000) / 1000;

/** A prop as chunk.json stores it: no editor id, no empty bindings, no float noise. */
function cleanProp(item) {
  const walk = (v) => {
    if (typeof v === 'number') return round3(v);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  const out = walk(item);
  delete out.id;
  if (Array.isArray(out.bindings) && !out.bindings.length) delete out.bindings;
  return out;
}

export function propSignature(item) {
  const sort = (v) => {
    if (Array.isArray(v)) return v.map(sort);
    if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sort(v[k])]));
    return v;
  };
  return JSON.stringify(sort(cleanProp(item)));
}

/** Every chunk's props placed on the grid canvas, cell by cell. */
export function composeProps(cells, docs, bounds) {
  const out = Object.fromEntries(PROP_KEYS.map((k) => [k, []]));
  const inside = (v) => Math.min(Math.max(v, 0), CHUNK_SIZE - 0.01);
  for (const cell of cells) {
    const o = cellOrigin(cell, bounds);
    const turned = rotateChunkDef(docs.get(cell.id).def, cell.turns);
    for (const key of PROP_KEYS) {
      for (const item of turned[key] || []) {
        out[key].push({ ...structuredClone(item), x: round3(inside(item.x) + o.x), y: round3(inside(item.y) + o.y) });
      }
    }
  }
  return out;
}

/** The props standing in one cell, back in the chunk's authored frame. */
export function cellProps(cell, mapDef, bounds) {
  const o = cellOrigin(cell, bounds);
  const local = {};
  for (const key of PROP_KEYS) {
    local[key] = (mapDef[key] || [])
      .filter((p) => p.x >= o.x && p.x < o.x + CHUNK_SIZE && p.y >= o.y && p.y < o.y + CHUNK_SIZE)
      .map((p) => ({ ...p, x: p.x - o.x, y: p.y - o.y }));
  }
  const back = rotateChunkDef(local, 4 - cell.turns);
  return Object.fromEntries(PROP_KEYS.map((k) => [k, back[k].map(cleanProp)]));
}

/** Fold what each copy of a chunk added, changed or removed into one list. */
export function mergePropLists(docList, cellLists) {
  const out = docList.slice();
  const sigs = docList.map(propSignature);
  const base = sigs.slice();
  const taken = new Map();
  let changed = false;
  for (const list of cellLists) {
    const left = new Map();
    for (const s of base) left.set(s, (left.get(s) || 0) + 1);
    const seen = new Map();
    const added = [];
    for (const item of list) {
      const s = propSignature(item);
      if (left.get(s) > 0) {
        left.set(s, left.get(s) - 1);
        continue;
      }
      // Undo and redo bring the same change back in every copy: count it once.
      const nth = (seen.get(s) || 0) + 1;
      seen.set(s, nth);
      if (nth <= (taken.get(s) || 0)) continue;
      taken.set(s, nth);
      added.push({ s, item });
    }
    for (const [s, count] of left) {
      for (let k = 0; k < count; k++) {
        const i = sigs.indexOf(s);
        if (i < 0) continue;
        changed = true;
        const repl = added.shift();
        out.splice(i, 1, ...(repl ? [repl.item] : []));
        sigs.splice(i, 1, ...(repl ? [repl.s] : []));
      }
    }
    for (const a of added) {
      changed = true;
      out.push(a.item);
      sigs.push(a.s);
    }
  }
  return { list: out, changed };
}

export function commitProps(cells, docs, mapDef, bounds) {
  const byId = new Map();
  for (const cell of cells) {
    if (!byId.has(cell.id)) byId.set(cell.id, []);
    byId.get(cell.id).push(cellProps(cell, mapDef, bounds));
  }
  const changedIds = new Set();
  for (const [id, lists] of byId) {
    const doc = docs.get(id);
    for (const key of PROP_KEYS) {
      const { list, changed } = mergePropLists(doc.def[key] || [], lists.map((l) => l[key]));
      if (!changed) continue;
      doc.def = { ...doc.def, [key]: list };
      changedIds.add(id);
    }
    if (changedIds.has(id)) touchDoc(doc);
  }
  return changedIds;
}

/** The chunk def behind a single open chunk, turned back and without editor-only fields. */
export function chunkDefFromCanvas(mapDef, turns) {
  const def = rotateChunkDef(structuredClone(mapDef), 4 - turns);
  for (const key of CANVAS_ONLY) delete def[key];
  for (const key of PROP_KEYS) def[key] = (def[key] || []).map(cleanProp);
  return def;
}

// ---------------------------------------------------------------------------
// Road connections
// ---------------------------------------------------------------------------
const turnedSockets = (docs, cell) => rotateChunkDef({ sockets: docs.get(cell.id).def.sockets }, cell.turns);

/** Every used edge: joined to its neighbour, blocked by it, or open (no neighbour). */
export function gridSeams(cells, docs) {
  const seams = [];
  for (const cell of cells) {
    const a = turnedSockets(docs, cell);
    for (const edge of CHUNK_EDGES) {
      const d = edgeDelta(edge);
      const other = cellAt(cells, cell.cx + d.dx, cell.cy + d.dy);
      const used = a.sockets.some((s) => s.edge === edge);
      if (!other) {
        if (used) seams.push({ cell, edge, status: 'open' });
        continue;
      }
      if (edge === 'N' || edge === 'W') continue; // the neighbour reports this seam
      const b = turnedSockets(docs, other);
      if (!used && !b.sockets.some((s) => s.edge === oppositeEdge(edge))) continue;
      seams.push({ cell, edge, status: connectionBetween(a, b, edge) ? 'joined' : 'blocked' });
    }
  }
  return seams;
}

/** The rotation that joins the most roads around an empty cell (the fewest turns on a tie). */
export function bestTurns(id, cx, cy, cells, docs) {
  let best = 0;
  let bestScore = -Infinity;
  const others = cells.filter((c) => c.cx !== cx || c.cy !== cy);
  for (let turns = 0; turns < 4; turns++) {
    let score = 0;
    for (const s of gridSeams([...others, { id, cx, cy, turns }], docs)) {
      if (s.status === 'joined') score += 1;
      else if (s.status === 'blocked') score -= 1;
    }
    if (score > bestScore) {
      best = turns;
      bestScore = score;
    }
  }
  return best;
}
