// Trigger gate polygons for the map editor. Drag vertices, click an edge to insert a
// point, right-click a vertex to delete. Evaluation settings live on doodad bindings.

import {
  deleteGatePoint,
  insertGatePoint,
  nearestGateEdge,
  nearestGateVertex,
  normalizeTriggerGate,
  pointInPolygon,
} from '/shared/trigger-gates.js';
import { ensureMapDoodads, makeDoodadId } from '/shared/doodads.js';

const $ = (id) => document.getElementById(id);

export function createGateTool(deps) {
  const { state, captureSnapshot, pushUndo, render2D, showToast } = deps;
  const tool = {
    mode: 'select',
    selected: -1,
    drag: null,
    draft: [],
  };

  const list = () => {
    if (!state.mapDef) return [];
    if (!Array.isArray(state.mapDef.triggerGates)) state.mapDef.triggerGates = [];
    return state.mapDef.triggerGates;
  };

  const selectedGate = () => {
    const arr = list();
    return tool.selected >= 0 && tool.selected < arr.length ? arr[tool.selected] : null;
  };

  function usedIds() {
    const used = new Set();
    for (const g of list()) if (g && g.id) used.add(g.id);
    return used;
  }

  function setSelected(idx) {
    const arr = list();
    tool.selected = idx >= 0 && idx < arr.length ? idx : -1;
    syncPanel();
    render2D();
  }

  function hitVertex(wx, wy) {
    const g = selectedGate();
    if (!g) return -1;
    return nearestGateVertex(g.points, wx, wy, 8 / Math.max(0.15, state.view.zoom));
  }

  function hitGate(wx, wy) {
    const arr = list();
    for (let i = arr.length - 1; i >= 0; i--) {
      const g = arr[i];
      if (!g || !g.points) continue;
      if (nearestGateVertex(g.points, wx, wy, 8 / Math.max(0.15, state.view.zoom)) >= 0) return i;
      if (pointInPolygon(wx, wy, g.points)) return i;
    }
    return -1;
  }

  function onPointerDown(wx, wy, e) {
    if (!state.mapDef) return;
    if (tool.mode === 'place' && e.button === 0) {
      tool.draft.push({ x: Math.round(wx * 10) / 10, y: Math.round(wy * 10) / 10 });
      if (tool.draft.length >= 3 && e.detail >= 2) finishDraft();
      syncPanel();
      render2D();
      return;
    }
    if (e.button === 2) {
      const vi = hitVertex(wx, wy);
      if (vi >= 0 && selectedGate()) {
        const before = captureSnapshot(['mapDef']);
        const next = deleteGatePoint(selectedGate().points, vi);
        if (!next) {
          list().splice(tool.selected, 1);
          tool.selected = -1;
        } else {
          selectedGate().points = next;
        }
        pushUndo(before);
        state.dirty = true;
        syncPanel();
        render2D();
        return;
      }
      const hi = hitGate(wx, wy);
      if (hi >= 0) {
        const before = captureSnapshot(['mapDef']);
        list().splice(hi, 1);
        if (tool.selected === hi) tool.selected = -1;
        else if (tool.selected > hi) tool.selected -= 1;
        pushUndo(before);
        state.dirty = true;
        syncPanel();
        render2D();
      }
      return;
    }
    if (e.button !== 0) return;
    const vi = hitVertex(wx, wy);
    if (vi >= 0) {
      tool.drag = { kind: 'vertex', index: vi, before: captureSnapshot(['mapDef']) };
      return;
    }
    const g = selectedGate();
    if (g) {
      const edge = nearestGateEdge(g.points, wx, wy, 7 / Math.max(0.15, state.view.zoom));
      if (edge) {
        const before = captureSnapshot(['mapDef']);
        g.points = insertGatePoint(g.points, edge.index, edge.x, edge.y);
        pushUndo(before);
        state.dirty = true;
        render2D();
        return;
      }
    }
    setSelected(hitGate(wx, wy));
  }

  function finishDraft() {
    if (tool.draft.length < 3) return;
    const before = captureSnapshot(['mapDef']);
    ensureMapDoodads(state.mapDef);
    const id = makeDoodadId('gate', usedIds());
    const gate = normalizeTriggerGate({ id, name: id, points: tool.draft }, id);
    if (gate) {
      list().push(gate);
      tool.selected = list().length - 1;
    }
    tool.draft = [];
    pushUndo(before);
    state.dirty = true;
    syncPanel();
    render2D();
  }

  function onPointerMove(wx, wy) {
    if (!tool.drag || tool.drag.kind !== 'vertex') return false;
    const g = selectedGate();
    if (!g) return false;
    g.points[tool.drag.index] = { x: Math.round(wx * 10) / 10, y: Math.round(wy * 10) / 10 };
    render2D();
    return true;
  }

  function onPointerUp() {
    if (!tool.drag) return false;
    if (tool.drag.before) pushUndo(tool.drag.before);
    tool.drag = null;
    state.dirty = true;
    return true;
  }

  function onKeyDown(e) {
    if (e.key === 'Enter' && tool.draft.length >= 3) {
      finishDraft();
      return true;
    }
    if (e.key === 'Escape') {
      tool.draft = [];
      setSelected(-1);
      return true;
    }
    if ((e.key === 'Delete' || e.key === 'Backspace') && tool.selected >= 0) {
      const before = captureSnapshot(['mapDef']);
      list().splice(tool.selected, 1);
      tool.selected = -1;
      pushUndo(before);
      state.dirty = true;
      syncPanel();
      render2D();
      return true;
    }
    return false;
  }

  function drawOverlay(ctx, isMode) {
    const zoom = Math.max(0.15, state.view.zoom);
    const inv = 1 / zoom;
    const arr = list();
    for (let i = 0; i < arr.length; i++) {
      const g = arr[i];
      if (!g || !g.points || g.points.length < 2) continue;
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(g.points[0].x, g.points[0].y);
      for (let p = 1; p < g.points.length; p++) ctx.lineTo(g.points[p].x, g.points[p].y);
      ctx.closePath();
      ctx.fillStyle = i === tool.selected ? 'rgba(255, 196, 72, 0.22)' : 'rgba(255, 196, 72, 0.10)';
      ctx.fill();
      ctx.strokeStyle = i === tool.selected ? '#ffc448' : 'rgba(255, 196, 72, 0.7)';
      ctx.lineWidth = (i === tool.selected ? 2.2 : 1.4) * inv;
      ctx.stroke();
      if (isMode && i === tool.selected) {
        for (const pt of g.points) {
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, 4.2 * inv, 0, Math.PI * 2);
          ctx.fillStyle = '#ffe08a';
          ctx.fill();
          ctx.strokeStyle = '#1a1408';
          ctx.lineWidth = 1.2 * inv;
          ctx.stroke();
        }
      }
      ctx.fillStyle = '#ffe08a';
      ctx.font = `${11 * inv}px sans-serif`;
      ctx.fillText(g.name || g.id, g.points[0].x + 6 * inv, g.points[0].y - 6 * inv);
      ctx.restore();
    }
    if (tool.draft.length) {
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(tool.draft[0].x, tool.draft[0].y);
      for (let p = 1; p < tool.draft.length; p++) ctx.lineTo(tool.draft[p].x, tool.draft[p].y);
      ctx.strokeStyle = '#ffc448';
      ctx.lineWidth = 1.6 * inv;
      ctx.stroke();
      ctx.restore();
    }
  }

  function syncPanel() {
    const g = selectedGate();
    const label = $('gate-props-label');
    if (label) label.textContent = g ? `Gate ${g.name || g.id}` : (tool.mode === 'place' ? 'New Gate' : 'No gate selected');
    const name = $('gate-name');
    if (name && document.activeElement !== name) name.value = g ? g.name || '' : '';
    const info = $('gate-info');
    if (info) {
      info.textContent = g
        ? `${g.points.length} points. Click an edge to insert a point. Right-click a point to delete.`
        : `${list().length} gate${list().length === 1 ? '' : 's'} on this map. Place New, click points, then Enter or double-click.`;
    }
    const actions = $('gate-selected-actions');
    if (actions) actions.classList.toggle('hidden', !g);
  }

  function setToolMode(mode) {
    tool.mode = mode;
    tool.draft = [];
    document.querySelectorAll('#gate-tool-buttons [data-gtool]').forEach((b) => {
      b.classList.toggle('active', b.dataset.gtool === mode);
    });
    syncPanel();
  }

  function bindPanel() {
    document.querySelectorAll('#gate-tool-buttons [data-gtool]').forEach((b) => {
      b.addEventListener('click', () => setToolMode(b.dataset.gtool));
    });
    $('gate-name')?.addEventListener('change', () => {
      const g = selectedGate();
      if (!g) return;
      const before = captureSnapshot(['mapDef']);
      g.name = String($('gate-name').value || g.id).slice(0, 48);
      pushUndo(before);
      state.dirty = true;
      syncPanel();
      render2D();
    });
    $('btn-gate-delete')?.addEventListener('click', () => {
      if (tool.selected < 0) return;
      const before = captureSnapshot(['mapDef']);
      list().splice(tool.selected, 1);
      tool.selected = -1;
      pushUndo(before);
      state.dirty = true;
      syncPanel();
      render2D();
    });
    syncPanel();
  }

  function onMapDefReplaced() {
    if (state.mapDef) ensureMapDoodads(state.mapDef);
    if (tool.selected >= list().length) tool.selected = -1;
    tool.drag = null;
    tool.draft = [];
    syncPanel();
  }

  return {
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onKeyDown,
    drawOverlay,
    bindPanel,
    syncPanel,
    onMapDefReplaced,
    setToolMode,
    select: setSelected,
    get selected() {
      return tool.selected;
    },
  };
}
