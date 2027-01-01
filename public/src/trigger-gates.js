// Trigger gates: named 2D polygons on a map (mapDef.triggerGates).
//
// Presentation / cutscene only: nothing in the race simulation reads a gate, so this is
// not a rule module. Doodad bindings decide who a gate fires for and which action runs
// (see doodads.js and doodad-runtime.js). ISOMORPHIC: no window / document.

export const GATE_MIN_POINTS = 3;
export const GATE_MAX_POINTS = 64;

export const GATE_WHO = Object.freeze(['p1', 'p2', 'anyPlayer', 'bots', 'anyone']);
export const GATE_OUTPUTS = Object.freeze(['enter', 'exit', 'continuous']);
export const GATE_CONDITION_FIELDS = Object.freeze(['lap', 'raceTime', 'integrity', 'airborneHeight']);
export const GATE_CONDITION_OPS = Object.freeze(['gt', 'lt', 'eq']);

const TIME_EQ_WINDOW = 0.05;
const HEIGHT_EQ_WINDOW = 0.25;

function finiteOr(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function clampName(name, fallback) {
  const s = typeof name === 'string' ? name.trim() : '';
  return (s || fallback).slice(0, 48);
}

/** Clean one polygon point. */
export function normalizeGatePoint(pt) {
  const p = pt && typeof pt === 'object' ? pt : {};
  return {
    x: Math.round(finiteOr(p.x, 0) * 10) / 10,
    y: Math.round(finiteOr(p.y, 0) * 10) / 10,
  };
}

/** Clean one saved gate: { id, name, points }. Drops gates with fewer than 3 points. */
export function normalizeTriggerGate(def, fallbackId = 'gate-1') {
  const d = def && typeof def === 'object' ? def : {};
  const raw = Array.isArray(d.points) ? d.points : [];
  const points = [];
  for (let i = 0; i < raw.length && points.length < GATE_MAX_POINTS; i++) {
    points.push(normalizeGatePoint(raw[i]));
  }
  if (points.length < GATE_MIN_POINTS) return null;
  const id = typeof d.id === 'string' && d.id.trim() ? d.id.trim().slice(0, 40) : fallbackId;
  return {
    id,
    name: clampName(d.name, id),
    points,
  };
}

export function normalizeTriggerGates(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  const used = new Set();
  for (let i = 0; i < list.length; i++) {
    const g = normalizeTriggerGate(list[i], `gate-${i + 1}`);
    if (!g) continue;
    if (used.has(g.id)) g.id = `gate-${i + 1}-${used.size}`;
    used.add(g.id);
    out.push(g);
  }
  return out;
}

/** Even-odd point-in-polygon. Boundary counts as inside. */
export function pointInPolygon(x, y, points) {
  if (!Array.isArray(points) || points.length < GATE_MIN_POINTS) return false;
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const xi = points[i].x;
    const yi = points[i].y;
    const xj = points[j].x;
    const yj = points[j].y;
    const onEdge =
      Math.abs((xj - xi) * (y - yi) - (yj - yi) * (x - xi)) < 1e-6 &&
      x >= Math.min(xi, xj) - 1e-6 &&
      x <= Math.max(xi, xj) + 1e-6 &&
      y >= Math.min(yi, yj) - 1e-6 &&
      y <= Math.max(yi, yj) + 1e-6;
    if (onEdge) return true;
    const intersect = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi + 0) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function insertGatePoint(points, afterIndex, x, y) {
  const next = Array.isArray(points) ? points.map(normalizeGatePoint) : [];
  if (next.length >= GATE_MAX_POINTS) return next;
  const i = Math.max(0, Math.min(next.length, (afterIndex | 0) + 1));
  next.splice(i, 0, normalizeGatePoint({ x, y }));
  return next;
}

/** Remove a vertex. Returns null when the polygon would fall below 3 points (caller deletes the gate). */
export function deleteGatePoint(points, index) {
  const next = Array.isArray(points) ? points.map(normalizeGatePoint) : [];
  if (index < 0 || index >= next.length) return next;
  next.splice(index, 1);
  return next.length < GATE_MIN_POINTS ? null : next;
}

export function nearestGateVertex(points, x, y, maxDist) {
  if (!Array.isArray(points)) return -1;
  let best = -1;
  let bestD = maxDist;
  for (let i = 0; i < points.length; i++) {
    const d = Math.hypot(points[i].x - x, points[i].y - y);
    if (d <= bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}

/** Closest edge whose distance is within maxDist. Returns { index, x, y, dist } or null. */
export function nearestGateEdge(points, x, y, maxDist) {
  if (!Array.isArray(points) || points.length < 2) return null;
  let best = null;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    const t = len2 > 1e-8 ? Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / len2)) : 0;
    const px = a.x + dx * t;
    const py = a.y + dy * t;
    const dist = Math.hypot(x - px, y - py);
    if (dist <= maxDist && (!best || dist < best.dist)) best = { index: i, x: px, y: py, dist };
  }
  return best;
}

export function normalizeBindingWho(who) {
  return GATE_WHO.includes(who) ? who : 'anyone';
}

export function normalizeBindingOutput(output) {
  return GATE_OUTPUTS.includes(output) ? output : 'enter';
}

export function normalizeCondition(cond) {
  const c = cond && typeof cond === 'object' ? cond : {};
  if (!GATE_CONDITION_FIELDS.includes(c.field) || !GATE_CONDITION_OPS.includes(c.op)) return null;
  return {
    field: c.field,
    op: c.op,
    value: Math.round(finiteOr(c.value, 0) * 100) / 100,
  };
}

export function normalizeConditions(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const item of list) {
    const n = normalizeCondition(item);
    if (n) out.push(n);
  }
  return out;
}

function compare(actual, op, value, eqWindow) {
  if (op === 'gt') return actual > value;
  if (op === 'lt') return actual < value;
  return Math.abs(actual - value) <= eqWindow;
}

/**
 * Evaluate extra doodad conditions against one racer.
 * `ctx`: { countedRace, raceTime, terrainHeightAt(x,y) }
 */
export function conditionsPass(conditions, racer, ctx) {
  if (!Array.isArray(conditions) || conditions.length === 0) return true;
  if (!racer) return false;
  const counted = Boolean(ctx && ctx.countedRace);
  for (let i = 0; i < conditions.length; i++) {
    const c = conditions[i];
    if (c.field === 'lap') {
      if (!counted) return false;
      if (!compare(Number(racer.lap) || 0, c.op, c.value, 0)) return false;
    } else if (c.field === 'raceTime') {
      if (!counted) return false;
      const t = Number(ctx && ctx.raceTime) || 0;
      if (!compare(t, c.op, c.value, TIME_EQ_WINDOW)) return false;
    } else if (c.field === 'integrity') {
      if (!compare(Number(racer.integrity) || 0, c.op, c.value, 0)) return false;
    } else if (c.field === 'airborneHeight') {
      let h = 0;
      if (racer.airborne) {
        const ground =
          ctx && typeof ctx.terrainHeightAt === 'function' ? Number(ctx.terrainHeightAt(racer.x, racer.y)) || 0 : 0;
        h = Math.max(0, (Number(racer.z) || 0) - ground);
      }
      if (!compare(h, c.op, c.value, HEIGHT_EQ_WINDOW)) return false;
    }
  }
  return true;
}

/** Whether this racer matches a binding's who-filter. */
export function racerMatchesWho(racer, who, players) {
  if (!racer || racer.exploded) return false;
  const p1 = players && players.p1;
  const p2 = players && players.p2;
  const isP1 = Boolean(p1 && racer === p1);
  const isP2 = Boolean(p2 && racer === p2);
  const isPlayer = isP1 || isP2 || Boolean(racer.isPlayer);
  if (who === 'p1') return isP1 || (racer.isPlayer && (racer.playerNum || 1) === 1);
  if (who === 'p2') return isP2 || (racer.isPlayer && racer.playerNum === 2);
  if (who === 'anyPlayer') return isPlayer;
  if (who === 'bots') return !isPlayer;
  return true;
}
