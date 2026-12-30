// NPC decision recorder for the Balance Sim (browser tool only).
//
// The shared AI reports its decisions through public/src/ai/trace.js (setAIDecisionObserver).
// This keeps, per car, the latest event of each kind (for the NPC Decisions panel and the map
// overlays) and a bounded history of *changed* decisions (a route re-evaluated, a different line
// picked, a new intent or boost reason), so repeated frames do not flood it. Events are copied
// on arrival; nothing here touches racer or AI state.

export const TRACE_KINDS = ['route', 'line', 'maneuver', 'controls', 'override'];
const MAX_HISTORY = 4000;

const r1 = (v) => (Number.isFinite(v) ? Math.round(v * 10) / 10 : v);

/** What makes an event a new decision rather than a repeat of the last one of its kind. */
function signature(kind, d) {
  switch (kind) {
    case 'route':
      return `${d.branchIdx}|${d.phase}|${d.take}|${d.committed}|${r1(d.deltaSec)}`;
    case 'line': {
      const c = d.candidates && d.candidates[d.chosenIdx];
      return `${d.guide}|${d.branchIdx}|${c ? c.label : '-'}|${d.held ? 'hold' : 'pick'}`;
    }
    case 'maneuver':
      return `${d.event}|${d.type}|${d.scale}|${d.phase || ''}`;
    case 'controls':
      return `${d.intent}|${d.boostReason || '-'}|${d.brake > 0 ? 'B' : ''}${d.boost ? 'X' : ''}${d.drift ? 'D' : ''}${d.reverse ? 'R' : ''}`;
    default:
      return JSON.stringify(d);
  }
}

/** One line of text for the history list and the CSV. */
export function summarizeEvent(ev) {
  const d = ev.data || {};
  switch (ev.kind) {
    case 'route': {
      const veto = d.vetoes && d.vetoes.length ? ` veto:${d.vetoes.join('+')}` : '';
      return `br#${d.branchIdx + 1} ${d.phase}: ${d.take ? 'TAKE' : 'skip'} Δ${r1(d.deltaSec)}s`
        + ` (branch ${r1(d.branchCost)} vs main ${r1(d.mainCost)})${d.committed ? ' → committed' : ''}${veto}`;
    }
    case 'line': {
      const c = d.candidates && d.candidates[d.chosenIdx];
      return `${d.guide}${d.branchIdx >= 0 ? `#${d.branchIdx + 1}` : ''}: ${d.held ? 'hold' : 'pick'} ${c ? c.label : '?'}`
        + ` (${d.candidates ? d.candidates.length : 0} cands${d.grooveOffered ? ', groove' : ''})`;
    }
    case 'maneuver': {
      if (d.event === 'abort') return `abort ${d.type}: ${d.why}`;
      const p = d.predicted;
      const out = (d.candidates || []).filter((c) => !c.ok).length;
      return `${d.type}${d.scale !== 1 ? ` ×${r1(d.scale * 10) / 10}` : ''} ${d.phase || ''}`
        + `${p ? ` ${p.gain == null ? '' : `saves ${Math.round(p.gain * 100) / 100}s, `}wear ${r1(p.wear)}` : ''}`
        + ` (${(d.candidates || []).length} cands, ${out} refused)`;
    }
    case 'controls':
      return `${d.intent}${d.boostReason ? ` boost:${d.boostReason}` : ''} thr ${r1(d.throttle)} brk ${r1(d.brake)} steer ${r1(d.steer)}`;
    case 'override':
      return `${d.reason}: ${Object.keys(d.changed || {}).join(', ')}`;
    default:
      return ev.kind;
  }
}

function clone(v) {
  return v == null ? v : JSON.parse(JSON.stringify(v));
}

export class DecisionRecorder {
  constructor() {
    this.enabled = false;
    this.cars = new Map();
  }

  reset() {
    this.cars.clear();
  }

  car(carId) {
    let c = this.cars.get(carId);
    if (!c) {
      c = { latest: {}, routeByBranch: {}, history: [], lastSig: {}, counts: {} };
      this.cars.set(carId, c);
    }
    return c;
  }

  record(carId, kind, data, tick, time) {
    const c = this.car(carId);
    const ev = { tick, time, kind, data: clone(data), changed: false };
    c.latest[kind] = ev;
    c.counts[kind] = (c.counts[kind] || 0) + 1;
    if (kind === 'route' && Number.isInteger(data.branchIdx)) c.routeByBranch[data.branchIdx] = ev;
    const sig = signature(kind, data);
    if (c.lastSig[kind] !== sig || kind === 'route' || kind === 'override') {
      ev.changed = true;
      c.lastSig[kind] = sig;
      c.history.push(ev);
      if (c.history.length > MAX_HISTORY) c.history.splice(0, c.history.length - MAX_HISTORY);
    }
  }

  history(carId, kinds = null) {
    const c = this.cars.get(carId);
    if (!c) return [];
    return kinds ? c.history.filter((e) => kinds.has(e.kind)) : c.history;
  }

  /** JSON export: config tags plus every car's change history. */
  toJSON(meta, carNames) {
    const cars = {};
    for (const [id, c] of this.cars) {
      cars[carNames.get(id) || id] = { counts: c.counts, history: c.history };
    }
    return { tool: 'balance-sim npc-trace', meta, cars };
  }

  toCSV(carNames) {
    const esc = (s) => `"${String(s).replace(/"/g, '""')}"`;
    const lines = ['car,tick,time,kind,summary,data'];
    for (const [id, c] of this.cars) {
      for (const ev of c.history) {
        lines.push([esc(carNames.get(id) || id), ev.tick, (ev.time ?? 0).toFixed(3), ev.kind, esc(summarizeEvent(ev)), esc(JSON.stringify(ev.data))].join(','));
      }
    }
    return lines.join('\n');
  }
}
