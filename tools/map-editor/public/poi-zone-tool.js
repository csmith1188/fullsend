// POI Zones tool for the Full Send map editor: place / select / move / resize the stops of
// Cedar Valley (mapDef.poiZones). Each zone opens one place from POI_PLACES when a car parks
// inside its radius, and can draw a ring on the ground (see public/src/world-pois.js and
// public/src/poi-markers.js). Zones never block racers. Only the master map uses them.

import {
  POI_MAX_RADIUS,
  POI_MIN_RADIUS,
  POI_PLACES,
  POI_ZONE_DEFAULTS,
  REQUIRED_POI_PLACES,
  getPoiPlace,
  normalizePoiZone,
} from '/shared/world-pois.js';
import { makeDoodadId } from '/shared/doodads.js';

const $ = (id) => document.getElementById(id);
const WORLD_MAP_ID = 'master';

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * @param {object} deps
 *  state, captureSnapshot, pushUndo, render2D, showToast,
 *  onPoiZonesChanged()
 */
export function createPoiZoneTool(deps) {
  const { state, captureSnapshot, pushUndo, render2D, showToast, onPoiZonesChanged } = deps;

  const tool = {
    mode: 'select', // 'select' | 'place'
    selected: -1,
    defaults: { ...POI_ZONE_DEFAULTS },
    drag: null,
    propBefore: null,
  };

  const list = () => {
    if (!state.mapDef) return [];
    if (!Array.isArray(state.mapDef.poiZones)) state.mapDef.poiZones = [];
    return state.mapDef.poiZones;
  };
  const selectedDef = () => list()[tool.selected] || null;
  const placeOf = (def) => getPoiPlace(def.place);
  const colorOf = (def) => def.color || placeOf(def).color;
  const newId = () => makeDoodadId('poiZone', new Set(list().map((z) => z.id)));

  function changed() {
    state.dirty = true;
    onPoiZonesChanged();
  }

  function refresh() {
    syncPanel();
    render2D();
  }

  /** Run one undoable edit. */
  function edit(fn) {
    const before = captureSnapshot(['mapDef']);
    fn();
    pushUndo(before);
    changed();
    refresh();
  }

  function setSelected(idx) {
    tool.selected = idx >= 0 && idx < list().length ? idx : -1;
    const def = selectedDef();
    if (def) {
      // New placements copy the last selected zone
      const { place, radius, marker, color } = normalizePoiZone(def);
      tool.defaults = { place, radius, marker, color };
    }
    refresh();
  }

  // -------------------------------------------------------------------------
  // Pointer interaction (world coordinates)
  // -------------------------------------------------------------------------
  const zoom = () => Math.max(0.15, state.view.zoom);

  function hitTest(wx, wy) {
    const sel = selectedDef();
    // Handle on the east edge: drag to change the radius. Zoomed out it would cover the whole
    // zone, so the middle always moves it.
    if (sel && Math.hypot(wx - sel.x, wy - sel.y) > sel.radius * 0.6
      && Math.hypot(wx - sel.x - sel.radius, wy - sel.y) <= 8 / zoom()) {
      return { kind: 'radius', idx: tool.selected };
    }
    const arr = list();
    const inside = (z) => Math.hypot(wx - z.x, wy - z.y) <= Math.max(z.radius, 9 / zoom());
    if (sel && inside(sel)) return { kind: 'move', idx: tool.selected };
    for (let i = arr.length - 1; i >= 0; i--) if (inside(arr[i])) return { kind: 'move', idx: i };
    return null;
  }

  function onPointerDown(wx, wy, e) {
    if (!state.mapDef) return;
    const hit = hitTest(wx, wy);
    if (e.button === 2) {
      if (hit && hit.kind === 'move') deleteZone(hit.idx);
      return;
    }
    if (e.button !== 0) return;
    if (!hit) {
      if (tool.mode === 'place') placeAt(wx, wy);
      else if (tool.selected !== -1) setSelected(-1);
      return;
    }
    if (hit.idx !== tool.selected) setSelected(hit.idx);
    tool.drag = {
      kind: hit.kind,
      idx: hit.idx,
      startX: wx,
      startY: wy,
      orig: { ...selectedDef() },
      before: captureSnapshot(['mapDef']),
      moved: false,
    };
  }

  function onPointerMove(wx, wy, e) {
    const d = tool.drag;
    if (!d) return false;
    const def = list()[d.idx];
    if (!def) {
      tool.drag = null;
      return false;
    }
    if (d.kind === 'move') {
      const step = e.shiftKey ? 8 : 0.1;
      const snap = (v) => Math.round(Math.round(v / step) * step * 10) / 10;
      def.x = clamp(snap(d.orig.x + wx - d.startX), 0, state.width);
      def.y = clamp(snap(d.orig.y + wy - d.startY), 0, state.height);
    } else {
      def.radius = clamp(Math.round(Math.hypot(wx - def.x, wy - def.y)), POI_MIN_RADIUS, POI_MAX_RADIUS);
    }
    d.moved = true;
    state.dirty = true;
    refresh();
    return true;
  }

  function onPointerUp() {
    const d = tool.drag;
    if (!d) return false;
    tool.drag = null;
    if (d.moved) {
      pushUndo(d.before);
      changed();
      syncPanel();
    }
    return true;
  }

  // -------------------------------------------------------------------------
  // Commands
  // -------------------------------------------------------------------------
  function placeAt(wx, wy) {
    edit(() => {
      list().push(normalizePoiZone({ ...tool.defaults, id: newId(), x: wx, y: wy }));
      tool.selected = list().length - 1;
    });
    showToast(`Placed POI zone: ${placeOf(selectedDef()).name}`, 1200);
  }

  function deleteZone(idx) {
    const def = list()[idx];
    if (!def) return;
    edit(() => {
      list().splice(idx, 1);
      if (tool.selected === idx) tool.selected = -1;
      else if (tool.selected > idx) tool.selected -= 1;
    });
    showToast(`Deleted POI zone: ${placeOf(def).name}`, 1200);
  }

  function duplicateSelected() {
    const def = selectedDef();
    if (!def) return;
    edit(() => {
      const x = clamp(def.x + def.radius * 2 + 8, 0, state.width);
      list().push(normalizePoiZone({ ...def, id: newId(), x }));
      tool.selected = list().length - 1;
    });
  }

  function nudgeSelected(dx, dy) {
    const def = selectedDef();
    if (!def) return;
    edit(() => {
      def.x = clamp(def.x + dx, 0, state.width);
      def.y = clamp(def.y + dy, 0, state.height);
    });
  }

  function onWheel(e) {
    if (!selectedDef()) return false;
    applyProp((d) => { d.radius += e.deltaY < 0 ? 2 : -2; });
    return true;
  }

  function onKeyDown(e) {
    const key = e.key;
    if (e.ctrlKey || e.metaKey) {
      if (key.toLowerCase() !== 'd') return false;
      duplicateSelected();
      return true;
    }
    if (key === 'Delete' || key === 'Backspace') {
      if (tool.selected < 0) return false;
      deleteZone(tool.selected);
      return true;
    }
    if (key === 'Escape') {
      setSelected(-1);
      return true;
    }
    const n = e.shiftKey ? 8 : 1;
    const nudge = { ArrowLeft: [-n, 0], ArrowRight: [n, 0], ArrowUp: [0, -n], ArrowDown: [0, n] }[key];
    if (!nudge) return false;
    nudgeSelected(...nudge);
    return true;
  }

  // -------------------------------------------------------------------------
  // 2D overlay: the zone circle, its pin and the place it opens
  // -------------------------------------------------------------------------
  function drawOverlay(ctx, active) {
    const layer = state.layers.poiZones;
    if (!state.mapDef || !layer || !layer.visible) return;
    const invZ = 1 / zoom();
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    list().forEach((def, i) => {
      const isSel = active && i === tool.selected;
      const color = colorOf(def);
      ctx.beginPath();
      ctx.arc(def.x, def.y, def.radius, 0, Math.PI * 2);
      ctx.globalAlpha = layer.opacity * (isSel ? 0.35 : 0.2);
      ctx.fillStyle = color;
      ctx.fill();
      ctx.globalAlpha = layer.opacity;
      // Dashed: no marker on the ground in the game
      ctx.setLineDash(def.marker ? [] : [5 * invZ, 4 * invZ]);
      ctx.lineWidth = (isSel ? 5 : 4) * invZ;
      ctx.strokeStyle = '#13202c';
      ctx.stroke();
      ctx.lineWidth = (isSel ? 2.6 : 1.8) * invZ;
      ctx.strokeStyle = isSel ? '#ffe14d' : color;
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.beginPath();
      ctx.arc(def.x, def.y, 3 * invZ, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
      ctx.lineWidth = invZ;
      ctx.strokeStyle = '#13202c';
      ctx.stroke();

      ctx.font = `bold ${11 * invZ}px sans-serif`;
      ctx.lineWidth = 3 * invZ;
      const text = placeOf(def).name + (isSel ? ` • ${def.radius}u` : '');
      const ty = def.y - def.radius - 4 * invZ;
      ctx.strokeText(text, def.x, ty);
      ctx.fillStyle = isSel ? '#ffe14d' : '#ffffff';
      ctx.fillText(text, def.x, ty);

      if (isSel) {
        ctx.fillRect(def.x + def.radius - 4 * invZ, def.y - 4 * invZ, 8 * invZ, 8 * invZ);
      }
    });
    ctx.restore();
  }

  // -------------------------------------------------------------------------
  // Panel
  // -------------------------------------------------------------------------
  function warningText() {
    if (!state.mapDef) return '';
    if (state.mapDef.id !== WORLD_MAP_ID) {
      return `The game uses POI zones only in Cedar Valley (custom map "${WORLD_MAP_ID}"). Zones on this map do nothing.`;
    }
    if (!list().length) return 'With no zones, the game uses the original ten stops.';
    const missing = REQUIRED_POI_PLACES.filter((id) => !list().some((z) => z.place === id));
    if (!missing.length) return '';
    return `No zone opens ${missing.map((id) => getPoiPlace(id).name).join(' or ')}. The player starts there, so the game puts it back at its original spot.`;
  }

  function syncPanel() {
    const def = selectedDef();
    const props = normalizePoiZone(def || tool.defaults);
    const label = $('poi-props-label');
    if (!label) return;
    label.textContent = def ? `POI Zone: ${def.id}` : 'New POI Zone Settings';
    $('poi-place').value = props.place;
    if (document.activeElement !== $('poi-radius')) $('poi-radius').value = String(props.radius);
    $('poi-radius-val').textContent = String(props.radius);
    $('poi-marker').checked = props.marker;
    $('poi-place-color').checked = !props.color;
    $('poi-place-color').disabled = !props.marker;
    $('poi-color').value = colorOf(props);
    $('poi-color').disabled = !props.marker;
    $('poi-selected-actions').classList.toggle('hidden', !def);
    const n = list().length;
    const count = `${n} POI zone${n === 1 ? '' : 's'} on this map`;
    $('poi-info').textContent = def
      ? `At (${Math.round(def.x)}, ${Math.round(def.y)}). Park inside the circle to open ${placeOf(def).name} • ${count}`
      : `${count}. Choose "Place New" and click the map.`;
    const warning = warningText();
    $('poi-warning').textContent = warning;
    $('poi-warning').classList.toggle('hidden', !warning);
  }

  /** Apply a property to the selection (undoable) or to the new-zone defaults. */
  function applyProp(mutate, throttled = false) {
    const def = selectedDef();
    if (!def) {
      const d = { ...tool.defaults };
      mutate(d);
      const { place, radius, marker, color } = normalizePoiZone(d);
      tool.defaults = { place, radius, marker, color };
      syncPanel();
      return;
    }
    if (!tool.propBefore) tool.propBefore = captureSnapshot(['mapDef']);
    mutate(def);
    Object.assign(def, normalizePoiZone(def));
    if (!throttled) {
      pushUndo(tool.propBefore);
      tool.propBefore = null;
    }
    changed();
    refresh();
  }

  function bindPanel() {
    const place = $('poi-place');
    place.replaceChildren(...POI_PLACES.map((p) => new Option(p.name, p.id)));
    place.addEventListener('change', () => applyProp((d) => { d.place = place.value; }));
    const radius = $('poi-radius');
    radius.min = String(POI_MIN_RADIUS);
    radius.max = String(POI_MAX_RADIUS);
    radius.addEventListener('input', () => applyProp((d) => { d.radius = Number(radius.value); }, true));
    radius.addEventListener('change', () => applyProp((d) => { d.radius = Number(radius.value); }));
    $('poi-marker').addEventListener('change', (e) => applyProp((d) => { d.marker = e.target.checked; }));
    const color = $('poi-color');
    color.addEventListener('input', () => applyProp((d) => { d.color = color.value; }, true));
    color.addEventListener('change', () => applyProp((d) => { d.color = color.value; }));
    $('poi-place-color').addEventListener('change', (e) => applyProp((d) => { d.color = e.target.checked ? '' : color.value; }));
    $('btn-poi-duplicate').addEventListener('click', duplicateSelected);
    $('btn-poi-deselect').addEventListener('click', () => setSelected(-1));
    $('btn-poi-delete').addEventListener('click', () => deleteZone(tool.selected));
    syncPanel();
  }

  /** Called after load / undo / redo replaced state.mapDef. */
  function onMapDefReplaced() {
    if (state.mapDef) state.mapDef.poiZones = list().map(normalizePoiZone);
    if (tool.selected >= list().length) tool.selected = -1;
    tool.drag = null;
    tool.propBefore = null;
    syncPanel();
  }

  return {
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onWheel,
    onKeyDown,
    drawOverlay,
    bindPanel,
    syncPanel,
    onMapDefReplaced,
    hitTest,
    select: setSelected,
    deselect: () => setSelected(-1),
    setToolMode(mode) {
      tool.mode = mode;
    },
    get selected() {
      return tool.selected;
    },
  };
}
