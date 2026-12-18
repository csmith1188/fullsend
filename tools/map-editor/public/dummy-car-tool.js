// Dummy Cars tool for the Full Send map editor: place / select / move / turn parked
// vehicles (mapDef.dummyCars). In game they draw as the chosen vehicle's sprite and block
// racers with a car-length capsule (see public/src/dummy-cars.js).

import { SPRITE_SHEET } from '/shared/config.js';
import {
  getDummyCarVehicles,
  DUMMY_CAR_DEFAULTS,
  DUMMY_CAR_ANGLE_SNAP_DEG,
  DUMMY_CAR_RADIUS,
  DUMMY_CAR_CIRCLE_OFFSET,
  normalizeDummyCarDef,
  resolveDummyCarLook,
  snapDummyCarAngle,
  dummyColorToHex,
  buildDummyCars,
} from '/shared/dummy-cars.js';
import { getDummyCarSpriteSheet } from '/shared/assets.js';

const $ = (id) => document.getElementById(id);

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

// 2D footprint drawn in the overlay (matches the collision capsule's extent)
const HALF_LEN = DUMMY_CAR_CIRCLE_OFFSET + DUMMY_CAR_RADIUS;
const HALF_WID = DUMMY_CAR_RADIUS;

/**
 * @param {object} deps
 *  state, captureSnapshot, pushUndo, render2D, showToast,
 *  getAssets() -> renderer assets holding bodyBaseSheets (for sprite previews),
 *  onDummyCarsChanged(throttled:boolean) -> refresh 3D preview
 */
export function createDummyCarTool(deps) {
  const { state, captureSnapshot, pushUndo, render2D, showToast, getAssets, onDummyCarsChanged } = deps;

  const tool = {
    mode: 'select', // 'select' | 'place'
    snap: true,
    selected: -1,
    defaults: { ...DUMMY_CAR_DEFAULTS },
    drag: null,
  };

  const list = () => {
    if (!state.mapDef) return [];
    if (!Array.isArray(state.mapDef.dummyCars)) state.mapDef.dummyCars = [];
    return state.mapDef.dummyCars;
  };

  const selectedDef = () => {
    const arr = list();
    return tool.selected >= 0 && tool.selected < arr.length ? arr[tool.selected] : null;
  };

  function changed(throttled = false) {
    state.dirty = true;
    onDummyCarsChanged(throttled);
  }

  function setSelected(idx) {
    const arr = list();
    tool.selected = idx >= 0 && idx < arr.length ? idx : -1;
    const def = selectedDef();
    if (def) {
      // New placements copy the last selected car's look and heading
      const n = normalizeDummyCarDef(def);
      tool.defaults = { vehicle: n.vehicle, angle: n.angle };
      if (n.color) tool.defaults.color = n.color.slice();
    }
    syncPanel();
    render2D();
  }

  function snapAngle(deg, bypass = false) {
    return snapDummyCarAngle(deg, tool.snap && !bypass ? DUMMY_CAR_ANGLE_SNAP_DEG : 0.1);
  }

  // -------------------------------------------------------------------------
  // Hit testing
  // -------------------------------------------------------------------------
  function frameOf(def) {
    const h = ((Number(def.angle) || 0) * Math.PI) / 180;
    return { x: def.x, y: def.y, fx: Math.cos(h), fy: Math.sin(h) };
  }

  function toLocal(f, wx, wy) {
    const dx = wx - f.x;
    const dy = wy - f.y;
    // along = forward, side = right (screen-down Y)
    return { along: dx * f.fx + dy * f.fy, side: -dx * f.fy + dy * f.fx };
  }

  function rotateHandle(def) {
    const f = frameOf(def);
    const off = HALF_LEN + 12 / Math.max(0.15, state.view.zoom);
    return { x: f.x + f.fx * off, y: f.y + f.fy * off };
  }

  function hitTest(wx, wy) {
    const zoom = Math.max(0.15, state.view.zoom);
    const sel = selectedDef();
    if (sel) {
      const h = rotateHandle(sel);
      if (Math.hypot(wx - h.x, wy - h.y) <= 8 / zoom) return { kind: 'rotate', idx: tool.selected };
    }
    const arr = list();
    // Small cars are hard to click when zoomed out: pad the hit box to ~5 screen px
    const pad = 5 / zoom;
    for (let i = arr.length - 1; i >= 0; i--) {
      const def = normalizeDummyCarDef(arr[i]);
      const l = toLocal(frameOf(def), wx, wy);
      if (Math.abs(l.along) <= HALF_LEN + pad && Math.abs(l.side) <= HALF_WID + pad) return { kind: 'move', idx: i };
    }
    return null;
  }

  // -------------------------------------------------------------------------
  // Pointer interaction (world coordinates)
  // -------------------------------------------------------------------------
  function onPointerDown(wx, wy, e) {
    if (!state.mapDef) return;
    const hit = hitTest(wx, wy);

    if (e.button === 2) {
      if (hit && hit.kind === 'move') deleteCar(hit.idx);
      return;
    }
    if (e.button !== 0) return;

    if (!hit) {
      if (tool.mode === 'place') placeAt(wx, wy);
      else if (tool.selected !== -1) setSelected(-1);
      return;
    }

    if (hit.idx !== tool.selected) setSelected(hit.idx);
    const def = selectedDef();
    if (!def) return;
    tool.drag = {
      kind: hit.kind,
      idx: hit.idx,
      startX: wx,
      startY: wy,
      orig: normalizeDummyCarDef(def),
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
    const o = d.orig;
    if (d.kind === 'move') {
      let nx = o.x + (wx - d.startX);
      let ny = o.y + (wy - d.startY);
      if (e.shiftKey) {
        nx = Math.round(nx / 8) * 8;
        ny = Math.round(ny / 8) * 8;
      }
      def.x = Math.round(clamp(nx, 0, state.width) * 10) / 10;
      def.y = Math.round(clamp(ny, 0, state.height) * 10) / 10;
    } else if (d.kind === 'rotate') {
      const deg = (Math.atan2(wy - o.y, wx - o.x) * 180) / Math.PI;
      def.angle = snapAngle(deg, e.altKey);
    }
    d.moved = true;
    changed(true);
    syncPanel();
    render2D();
    return true;
  }

  function onPointerUp() {
    const d = tool.drag;
    if (!d) return false;
    tool.drag = null;
    if (d.moved) {
      pushUndo(d.before);
      changed(false);
      syncPanel();
    }
    return true;
  }

  // -------------------------------------------------------------------------
  // Commands
  // -------------------------------------------------------------------------
  function placeAt(wx, wy) {
    const before = captureSnapshot(['mapDef']);
    const def = normalizeDummyCarDef({
      ...tool.defaults,
      x: wx,
      y: wy,
      angle: snapAngle(tool.defaults.angle || 0),
    });
    list().push(def);
    pushUndo(before);
    tool.selected = list().length - 1;
    changed(false);
    syncPanel();
    render2D();
    showToast(`Placed dummy car #${tool.selected + 1}`, 1200);
  }

  function deleteCar(idx) {
    const arr = list();
    if (idx < 0 || idx >= arr.length) return;
    const before = captureSnapshot(['mapDef']);
    arr.splice(idx, 1);
    pushUndo(before);
    if (tool.selected === idx) tool.selected = -1;
    else if (tool.selected > idx) tool.selected -= 1;
    changed(false);
    syncPanel();
    render2D();
    showToast(`Deleted dummy car #${idx + 1}`, 1200);
  }

  function duplicateSelected() {
    const def = selectedDef();
    if (!def) return;
    const before = captureSnapshot(['mapDef']);
    // Offset sideways so a row of parked cars is quick to build
    const f = frameOf(def);
    const gap = HALF_WID * 2 + 3;
    const copy = normalizeDummyCarDef({ ...def, x: def.x - f.fy * gap, y: def.y + f.fx * gap });
    list().push(copy);
    pushUndo(before);
    tool.selected = list().length - 1;
    changed(false);
    syncPanel();
    render2D();
  }

  function rotateSelected(stepDeg) {
    const def = selectedDef();
    if (!def) return;
    const before = captureSnapshot(['mapDef']);
    def.angle = snapAngle((Number(def.angle) || 0) + stepDeg, !tool.snap);
    pushUndo(before);
    changed(false);
    syncPanel();
    render2D();
  }

  function nudgeSelected(dx, dy) {
    const def = selectedDef();
    if (!def) return;
    const before = captureSnapshot(['mapDef']);
    def.x = clamp(def.x + dx, 0, state.width);
    def.y = clamp(def.y + dy, 0, state.height);
    pushUndo(before);
    changed(false);
    syncPanel();
    render2D();
  }

  function onWheel(e) {
    if (!selectedDef()) return false;
    const dir = e.deltaY < 0 ? 1 : -1;
    rotateSelected(dir * (tool.snap ? DUMMY_CAR_ANGLE_SNAP_DEG : 1));
    return true;
  }

  function onKeyDown(e) {
    const key = e.key;
    if ((e.ctrlKey || e.metaKey) && key.toLowerCase() === 'd') {
      duplicateSelected();
      return true;
    }
    if (e.ctrlKey || e.metaKey) return false;
    if (key === 'Delete' || key === 'Backspace') {
      if (tool.selected >= 0) {
        deleteCar(tool.selected);
        return true;
      }
      return false;
    }
    if (key === 'Escape') {
      setSelected(-1);
      return true;
    }
    if (key === 'r' || key === 'R') {
      rotateSelected((e.shiftKey ? -1 : 1) * (tool.snap ? DUMMY_CAR_ANGLE_SNAP_DEG : 1));
      return true;
    }
    const nudge = e.shiftKey ? 8 : 1;
    if (key === 'ArrowLeft') { nudgeSelected(-nudge, 0); return true; }
    if (key === 'ArrowRight') { nudgeSelected(nudge, 0); return true; }
    if (key === 'ArrowUp') { nudgeSelected(0, -nudge); return true; }
    if (key === 'ArrowDown') { nudgeSelected(0, nudge); return true; }
    return false;
  }

  // -------------------------------------------------------------------------
  // 2D overlay: top-down car silhouette in its paint color, windshield at the front
  // -------------------------------------------------------------------------
  function drawOverlay(ctx, active) {
    const layer = state.layers.dummyCars;
    if (!state.mapDef || !layer || !layer.visible) return;
    const arr = list();
    if (!arr.length) return;
    const invZ = 1 / Math.max(0.15, state.view.zoom);
    ctx.save();
    ctx.globalAlpha = layer.opacity;
    for (let i = 0; i < arr.length; i++) {
      const def = normalizeDummyCarDef(arr[i]);
      const look = resolveDummyCarLook(def);
      const isSel = active && i === tool.selected;
      ctx.save();
      ctx.translate(def.x, def.y);
      ctx.rotate((def.angle * Math.PI) / 180);
      // Body
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(-HALF_LEN, -HALF_WID, HALF_LEN * 2, HALF_WID * 2, 2.2);
      else ctx.rect(-HALF_LEN, -HALF_WID, HALF_LEN * 2, HALF_WID * 2);
      ctx.fillStyle = dummyColorToHex(look.color);
      ctx.fill();
      ctx.lineWidth = (isSel ? 2.2 : 1.1) * invZ;
      ctx.strokeStyle = isSel ? '#ffe14d' : 'rgba(10, 12, 16, 0.9)';
      ctx.stroke();
      // Windshield + rear window (front = +x)
      ctx.fillStyle = 'rgba(30, 44, 60, 0.92)';
      ctx.fillRect(HALF_LEN * 0.25, -HALF_WID * 0.72, HALF_LEN * 0.32, HALF_WID * 1.44);
      ctx.fillRect(-HALF_LEN * 0.78, -HALF_WID * 0.66, HALF_LEN * 0.2, HALF_WID * 1.32);
      // Headlights
      ctx.fillStyle = '#fff6c8';
      ctx.fillRect(HALF_LEN - 1.1, -HALF_WID + 0.6, 1.1, 1.6);
      ctx.fillRect(HALF_LEN - 1.1, HALF_WID - 2.2, 1.1, 1.6);
      if (isSel) {
        // Collision circles
        ctx.setLineDash([2 * invZ, 2 * invZ]);
        ctx.strokeStyle = 'rgba(255, 90, 90, 0.95)';
        ctx.lineWidth = 1 * invZ;
        for (const s of [-1, 1]) {
          ctx.beginPath();
          ctx.arc(s * DUMMY_CAR_CIRCLE_OFFSET, 0, DUMMY_CAR_RADIUS, 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.setLineDash([]);
      }
      ctx.restore();

      if (isSel) {
        const h = rotateHandle(def);
        const fr = frameOf(def);
        ctx.strokeStyle = '#ffe14d';
        ctx.lineWidth = 1.4 * invZ;
        ctx.beginPath();
        ctx.moveTo(fr.x + fr.fx * HALF_LEN, fr.y + fr.fy * HALF_LEN);
        ctx.lineTo(h.x, h.y);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(h.x, h.y, 4.5 * invZ, 0, Math.PI * 2);
        ctx.fillStyle = '#ffe14d';
        ctx.fill();
        ctx.font = `bold ${11 * invZ}px sans-serif`;
        ctx.fillStyle = '#ffe14d';
        ctx.fillText(`${Math.round(def.angle)}°`, h.x + 7 * invZ, h.y - 5 * invZ);
      }
    }
    ctx.restore();
  }

  // -------------------------------------------------------------------------
  // Panel
  // -------------------------------------------------------------------------
  function currentProps() {
    const def = selectedDef();
    return def ? normalizeDummyCarDef(def) : normalizeDummyCarDef({ ...tool.defaults, x: 0, y: 0 });
  }

  function drawPreview() {
    const cv = $('dcar-preview');
    if (!cv) return;
    const ctx = cv.getContext('2d');
    ctx.clearRect(0, 0, cv.width, cv.height);
    const props = currentProps();
    // A built runtime car gives the exact sprite-sheet key the game uses
    const [car] = buildDummyCars([props], () => 0);
    const sheet = getDummyCarSpriteSheet(getAssets ? getAssets() : null, car);
    if (!sheet) {
      ctx.fillStyle = dummyColorToHex(car.color);
      ctx.fillRect(24, 22, 48, 20);
      return;
    }
    // Front-three-quarter view, like the in-game camera seeing a car angled toward it
    const frame = 2;
    const fw = SPRITE_SHEET.frameW;
    const fh = SPRITE_SHEET.frameH;
    const scale = Math.min(cv.width / fw, cv.height / fh) * 1.15;
    ctx.imageSmoothingEnabled = false;
    const dw = fw * scale;
    const dh = fh * scale;
    ctx.drawImage(sheet, frame * fw, 0, fw, fh, (cv.width - dw) / 2, (cv.height - dh) / 2 + 4, dw, dh);
  }

  function syncPanel() {
    const def = selectedDef();
    const props = currentProps();
    const label = $('dcar-props-label');
    if (label) label.textContent = def ? `Dummy Car #${tool.selected + 1}` : 'New Dummy Car Settings';
    const sel = $('dcar-vehicle');
    if (sel) sel.value = props.vehicle;
    const ang = $('dcar-angle');
    if (ang) {
      ang.step = tool.snap ? String(DUMMY_CAR_ANGLE_SNAP_DEG) : '1';
      ang.value = String(Math.round(props.angle));
    }
    const angVal = $('dcar-angle-val');
    if (angVal) angVal.textContent = String(Math.round(props.angle));
    const look = resolveDummyCarLook(props);
    const cc = $('dcar-custom-color');
    if (cc) cc.checked = Boolean(props.color);
    const col = $('dcar-color');
    if (col) {
      col.value = dummyColorToHex(look.color);
      col.disabled = !props.color;
    }
    const actions = $('dcar-selected-actions');
    if (actions) actions.classList.toggle('hidden', !def);
    const info = $('dcar-info');
    if (info) {
      const n = list().length;
      info.textContent = def
        ? `${look.name} at (${Math.round(props.x)}, ${Math.round(props.y)}) • ${n} dummy car${n === 1 ? '' : 's'} on this map`
        : `${n} dummy car${n === 1 ? '' : 's'} on this map. Choose "Place New" and click the map.`;
    }
    document.querySelectorAll('#dcar-tool-buttons [data-dtool]').forEach((b) => {
      b.classList.toggle('active', b.dataset.dtool === tool.mode);
    });
    drawPreview();
  }

  /** Apply a property to the selection (undoable) or to the new-car defaults. */
  function applyProp(mutate, throttled = false) {
    const def = selectedDef();
    if (!def) {
      const d = { ...tool.defaults };
      mutate(d);
      tool.defaults = d;
      syncPanel();
      return;
    }
    if (!tool.propBefore) tool.propBefore = captureSnapshot(['mapDef']);
    mutate(def);
    Object.assign(def, normalizeDummyCarDef(def));
    if (!def.color) delete def.color;
    if (!throttled) {
      pushUndo(tool.propBefore);
      tool.propBefore = null;
    }
    changed(throttled);
    syncPanel();
    render2D();
  }

  function bindPanel() {
    const sel = $('dcar-vehicle');
    if (sel) {
      sel.innerHTML = '';
      for (const v of getDummyCarVehicles()) {
        const opt = document.createElement('option');
        opt.value = v.id;
        opt.textContent = `${v.name} (${v.body})`;
        sel.appendChild(opt);
      }
      sel.addEventListener('change', () => applyProp((d) => { d.vehicle = sel.value; }));
    }
    const ang = $('dcar-angle');
    if (ang) {
      ang.addEventListener('input', () => applyProp((d) => { d.angle = Number(ang.value) || 0; }, true));
      ang.addEventListener('change', () => applyProp((d) => { d.angle = Number(ang.value) || 0; }));
    }
    const cc = $('dcar-custom-color');
    const col = $('dcar-color');
    if (cc) {
      cc.addEventListener('change', () => applyProp((d) => {
        if (cc.checked) d.color = col ? col.value : '#ffffff';
        else delete d.color;
      }));
    }
    if (col) {
      col.addEventListener('input', () => applyProp((d) => { d.color = col.value; }, true));
      col.addEventListener('change', () => applyProp((d) => { d.color = col.value; }));
    }
    document.querySelectorAll('#dcar-tool-buttons [data-dtool]').forEach((b) => {
      b.addEventListener('click', () => {
        tool.mode = b.dataset.dtool;
        syncPanel();
      });
    });
    const snap = $('dcar-snap');
    if (snap) {
      snap.addEventListener('change', () => {
        tool.snap = snap.checked;
        syncPanel();
      });
    }
    const dup = $('btn-dcar-duplicate');
    if (dup) dup.addEventListener('click', duplicateSelected);
    const des = $('btn-dcar-deselect');
    if (des) des.addEventListener('click', () => setSelected(-1));
    const del = $('btn-dcar-delete');
    if (del) del.addEventListener('click', () => deleteCar(tool.selected));
    syncPanel();
  }

  /** Called after load / undo / redo replaced state.mapDef. */
  function onMapDefReplaced() {
    if (state.mapDef && Array.isArray(state.mapDef.dummyCars)) {
      state.mapDef.dummyCars = state.mapDef.dummyCars.map((d) => normalizeDummyCarDef(d));
    }
    if (tool.selected >= list().length) tool.selected = -1;
    tool.drag = null;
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
    get selected() {
      return tool.selected;
    },
  };
}
