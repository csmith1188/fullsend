// Camera doodads for the map editor. Place Camera here copies the 3D fly-through pose.

import { CAMERA_DEFAULTS, ensureMapDoodads, makeDoodadId, normalizeCameraDef } from '/shared/doodads.js';

const $ = (id) => document.getElementById(id);

export function createCameraTool(deps) {
  const { state, captureSnapshot, pushUndo, render2D, showToast, viewport3D, onChanged } = deps;
  const changed = () => {
    if (onChanged) onChanged();
  };
  const tool = { selected: -1, lookThrough: false };

  const list = () => {
    if (!state.mapDef) return [];
    if (!Array.isArray(state.mapDef.cameras)) state.mapDef.cameras = [];
    return state.mapDef.cameras;
  };

  const selectedCam = () => {
    const arr = list();
    return tool.selected >= 0 && tool.selected < arr.length ? arr[tool.selected] : null;
  };

  function usedIds() {
    const used = new Set();
    for (const c of list()) if (c && c.id) used.add(c.id);
    return used;
  }

  function setSelected(idx) {
    const arr = list();
    tool.selected = idx >= 0 && idx < arr.length ? idx : -1;
    if (tool.lookThrough && selectedCam()) applyLookThrough();
    syncPanel();
    render2D();
    changed();
  }

  function applyLookThrough() {
    const cam = selectedCam();
    if (!cam || !viewport3D) return;
    viewport3D.camera.x = cam.x;
    viewport3D.camera.y = cam.y;
    viewport3D.camera.z = cam.z;
    viewport3D.camera.angle = cam.angle;
    viewport3D.camera.pitchY = cam.pitchY;
    if (viewport3D.onCameraMove) viewport3D.onCameraMove(viewport3D.camera);
  }

  function placeHere() {
    if (!state.mapDef || !viewport3D) return;
    ensureMapDoodads(state.mapDef);
    const before = captureSnapshot(['mapDef']);
    const pose = viewport3D.camera;
    const id = makeDoodadId('camera', usedIds());
    const cam = normalizeCameraDef({
      id,
      x: pose.x,
      y: pose.y,
      z: pose.z,
      angle: pose.angle,
      pitchY: pose.pitchY,
      bindings: [],
    }, id);
    list().push(cam);
    tool.selected = list().length - 1;
    pushUndo(before);
    state.dirty = true;
    showToast(`Placed ${id} at the 3D camera`, 1800);
    syncPanel();
    render2D();
    changed();
  }

  function hitTest(wx, wy) {
    const arr = list();
    const r = 8 / Math.max(0.15, state.view.zoom);
    for (let i = arr.length - 1; i >= 0; i--) {
      if (Math.hypot(arr[i].x - wx, arr[i].y - wy) <= r) return i;
    }
    return -1;
  }

  function onPointerDown(wx, wy, e) {
    if (e.button === 2) {
      const hi = hitTest(wx, wy);
      if (hi >= 0) {
        const before = captureSnapshot(['mapDef']);
        list().splice(hi, 1);
        if (tool.selected === hi) tool.selected = -1;
        else if (tool.selected > hi) tool.selected -= 1;
        pushUndo(before);
        state.dirty = true;
        syncPanel();
        render2D();
        changed();
      }
      return;
    }
    if (e.button === 0) setSelected(hitTest(wx, wy));
  }

  function drawOverlay(ctx) {
    const zoom = Math.max(0.15, state.view.zoom);
    const inv = 1 / zoom;
    const arr = list();
    for (let i = 0; i < arr.length; i++) {
      const cam = arr[i];
      const coneLen = 70;
      const halfFov = 0.56;
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(cam.x, cam.y);
      ctx.lineTo(cam.x + Math.cos(cam.angle - halfFov) * coneLen, cam.y + Math.sin(cam.angle - halfFov) * coneLen);
      ctx.lineTo(cam.x + Math.cos(cam.angle + halfFov) * coneLen, cam.y + Math.sin(cam.angle + halfFov) * coneLen);
      ctx.closePath();
      ctx.fillStyle = i === tool.selected ? 'rgba(120, 210, 255, 0.28)' : 'rgba(120, 210, 255, 0.12)';
      ctx.fill();
      ctx.strokeStyle = i === tool.selected ? '#7ad2ff' : 'rgba(122, 210, 255, 0.75)';
      ctx.lineWidth = 1.5 * inv;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(cam.x, cam.y, 5 * inv, 0, Math.PI * 2);
      ctx.fillStyle = '#7ad2ff';
      ctx.fill();
      ctx.fillStyle = '#d7f3ff';
      ctx.font = `${11 * inv}px sans-serif`;
      ctx.fillText(cam.id, cam.x + 7 * inv, cam.y - 7 * inv);
      ctx.restore();
    }
  }

  function syncPanel() {
    const cam = selectedCam();
    const label = $('camera-props-label');
    if (label) label.textContent = cam ? `Camera ${cam.id}` : 'No camera selected';
    const info = $('camera-info');
    if (info) {
      info.textContent = cam
        ? `Pose (${Math.round(cam.x)}, ${Math.round(cam.y)}, ${cam.z.toFixed(1)}). Fly the 3D view and Place Camera here to add another.`
        : `${list().length} camera${list().length === 1 ? '' : 's'} on this map. Fly the 3D view, then Place Camera here.`;
    }
    const look = $('camera-look-through');
    if (look) look.checked = tool.lookThrough;
    const actions = $('camera-selected-actions');
    if (actions) actions.classList.toggle('hidden', !cam);
    const sel = $('camera-select');
    if (sel) {
      sel.innerHTML = '';
      const none = document.createElement('option');
      none.value = '-1';
      none.textContent = 'Select a camera…';
      sel.appendChild(none);
      list().forEach((c, i) => {
        const opt = document.createElement('option');
        opt.value = String(i);
        opt.textContent = c.id;
        sel.appendChild(opt);
      });
      sel.value = String(tool.selected);
    }
  }

  function bindPanel() {
    $('btn-place-camera')?.addEventListener('click', placeHere);
    $('btn-place-camera-left')?.addEventListener('click', placeHere);
    $('camera-select')?.addEventListener('change', () => setSelected(Number($('camera-select').value)));
    $('camera-look-through')?.addEventListener('change', () => {
      tool.lookThrough = Boolean($('camera-look-through').checked);
      if (tool.lookThrough) applyLookThrough();
    });
    $('btn-camera-delete')?.addEventListener('click', () => {
      if (tool.selected < 0) return;
      const before = captureSnapshot(['mapDef']);
      list().splice(tool.selected, 1);
      tool.selected = -1;
      pushUndo(before);
      state.dirty = true;
      syncPanel();
      render2D();
      changed();
    });
    $('btn-camera-update')?.addEventListener('click', () => {
      const cam = selectedCam();
      if (!cam || !viewport3D) return;
      const before = captureSnapshot(['mapDef']);
      const pose = viewport3D.camera;
      cam.x = Math.round(pose.x * 10) / 10;
      cam.y = Math.round(pose.y * 10) / 10;
      cam.z = Math.round(pose.z * 10) / 10;
      cam.angle = pose.angle;
      cam.pitchY = pose.pitchY;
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
    syncPanel();
  }

  return {
    onPointerDown,
    drawOverlay,
    bindPanel,
    syncPanel,
    onMapDefReplaced,
    placeHere,
    select: setSelected,
    get selected() {
      return tool.selected;
    },
    getSelected: selectedCam,
  };
}

export { CAMERA_DEFAULTS };
