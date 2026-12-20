// Flag Poles tool for the Full Send map editor: place / select / move / turn flag poles
// (mapDef.flagPoles). Headings always snap to 15°. In game the pole is a thin collider and
// the flag waves in the wind along the heading (see public/src/flag-poles.js, flag-render.js).

import {
  FLAG_POLE_DEFAULTS,
  FLAG_POLE_ANGLE_SNAP_DEG,
  FLAG_POLE_MIN_HEIGHT,
  FLAG_POLE_MAX_HEIGHT,
  FLAG_POLE_RADIUS,
  normalizeFlagPoleDef,
  snapFlagPoleAngle,
  flagLengthForHeight,
} from '/shared/flag-poles.js';
import {
  getFlagImage,
  getFlagImageVersion,
  invalidateFlagImage,
  flagAspect,
  computeFlagCloth,
} from '/shared/flag-render.js';

const $ = (id) => document.getElementById(id);

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Top-down thickness of the drawn flag (it is a thin sheet seen from above; widened to stay visible). */
const FLAG_DRAW_WIDTH = 3;

/**
 * @param {object} deps
 *  state, captureSnapshot, pushUndo, render2D, showToast,
 *  onFlagPolesChanged(throttled:boolean) -> refresh 3D preview
 */
export function createFlagPoleTool(deps) {
  const { state, captureSnapshot, pushUndo, render2D, showToast, onFlagPolesChanged } = deps;

  const tool = {
    mode: 'select', // 'select' | 'place'
    selected: -1,
    defaults: { ...FLAG_POLE_DEFAULTS },
    drag: null,
    images: [],
    propBefore: null,
    lastImageVersion: -1,
  };

  const list = () => {
    if (!state.mapDef) return [];
    if (!Array.isArray(state.mapDef.flagPoles)) state.mapDef.flagPoles = [];
    return state.mapDef.flagPoles;
  };

  const selectedDef = () => {
    const arr = list();
    return tool.selected >= 0 && tool.selected < arr.length ? arr[tool.selected] : null;
  };

  function changed(throttled = false) {
    state.dirty = true;
    onFlagPolesChanged(throttled);
  }

  function setSelected(idx) {
    const arr = list();
    tool.selected = idx >= 0 && idx < arr.length ? idx : -1;
    const def = selectedDef();
    if (def) {
      // New placements copy the last selected pole
      const n = normalizeFlagPoleDef(def);
      tool.defaults = { image: n.image, angle: n.angle, height: n.height };
    }
    syncPanel();
    render2D();
  }

  // -------------------------------------------------------------------------
  // Hit testing
  // -------------------------------------------------------------------------
  function frameOf(def) {
    const h = ((Number(def.angle) || 0) * Math.PI) / 180;
    return { x: def.x, y: def.y, fx: Math.cos(h), fy: Math.sin(h) };
  }

  function rotateHandle(def) {
    const f = frameOf(def);
    const off = flagLengthForHeight(normalizeFlagPoleDef(def).height) + 10 / Math.max(0.15, state.view.zoom);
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
    const pad = 5 / zoom;
    for (let i = arr.length - 1; i >= 0; i--) {
      const def = normalizeFlagPoleDef(arr[i]);
      // Pole base
      if (Math.hypot(wx - def.x, wy - def.y) <= 2.5 + pad) return { kind: 'move', idx: i };
      // Flag sheet
      const f = frameOf(def);
      const dx = wx - f.x;
      const dy = wy - f.y;
      const along = dx * f.fx + dy * f.fy;
      const side = -dx * f.fy + dy * f.fx;
      if (along >= 0 && along <= flagLengthForHeight(def.height) && Math.abs(side) <= FLAG_DRAW_WIDTH / 2 + pad) {
        return { kind: 'move', idx: i };
      }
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
      if (hit && hit.kind === 'move') deletePole(hit.idx);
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
      orig: normalizeFlagPoleDef(def),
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
      def.angle = snapFlagPoleAngle((Math.atan2(wy - o.y, wx - o.x) * 180) / Math.PI);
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
    list().push(normalizeFlagPoleDef({ ...tool.defaults, x: wx, y: wy }));
    pushUndo(before);
    tool.selected = list().length - 1;
    changed(false);
    syncPanel();
    render2D();
    showToast(`Placed flag pole #${tool.selected + 1}`, 1200);
  }

  function deletePole(idx) {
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
    showToast(`Deleted flag pole #${idx + 1}`, 1200);
  }

  function duplicateSelected() {
    const def = selectedDef();
    if (!def) return;
    const before = captureSnapshot(['mapDef']);
    // Offset sideways so a row of flags is quick to build
    const f = frameOf(def);
    const gap = 12;
    list().push(normalizeFlagPoleDef({ ...def, x: def.x - f.fy * gap, y: def.y + f.fx * gap }));
    pushUndo(before);
    tool.selected = list().length - 1;
    changed(false);
    syncPanel();
    render2D();
  }

  function rotateSelected(steps) {
    const def = selectedDef();
    if (!def) return;
    const before = captureSnapshot(['mapDef']);
    def.angle = snapFlagPoleAngle((Number(def.angle) || 0) + steps * FLAG_POLE_ANGLE_SNAP_DEG);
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
    rotateSelected(e.deltaY < 0 ? 1 : -1);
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
        deletePole(tool.selected);
        return true;
      }
      return false;
    }
    if (key === 'Escape') {
      setSelected(-1);
      return true;
    }
    if (key === 'r' || key === 'R') {
      rotateSelected(e.shiftKey ? -1 : 1);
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
  // 2D overlay: pole base + the flag image laid along the heading
  // -------------------------------------------------------------------------
  function drawOverlay(ctx, active) {
    const layer = state.layers.flagPoles;
    if (!state.mapDef || !layer || !layer.visible) return;
    const arr = list();
    if (!arr.length) return;
    const invZ = 1 / Math.max(0.15, state.view.zoom);
    ctx.save();
    ctx.globalAlpha = layer.opacity;
    for (let i = 0; i < arr.length; i++) {
      const def = normalizeFlagPoleDef(arr[i]);
      const isSel = active && i === tool.selected;
      const len = flagLengthForHeight(def.height);
      const entry = getFlagImage(def.image);
      ctx.save();
      ctx.translate(def.x, def.y);
      ctx.rotate((def.angle * Math.PI) / 180);
      // Flag sheet
      if (entry && entry.loaded && entry.image) {
        ctx.imageSmoothingEnabled = true;
        ctx.drawImage(entry.image, 0, -FLAG_DRAW_WIDTH / 2, len, FLAG_DRAW_WIDTH);
      } else {
        ctx.fillStyle = 'rgba(220, 60, 70, 0.85)';
        ctx.fillRect(0, -FLAG_DRAW_WIDTH / 2, len, FLAG_DRAW_WIDTH);
      }
      ctx.lineWidth = (isSel ? 1.8 : 0.8) * invZ;
      ctx.strokeStyle = isSel ? '#ffe14d' : 'rgba(10, 12, 16, 0.85)';
      ctx.strokeRect(0, -FLAG_DRAW_WIDTH / 2, len, FLAG_DRAW_WIDTH);
      ctx.restore();

      // Pole base (collision circle size, padded so it stays clickable)
      ctx.beginPath();
      ctx.arc(def.x, def.y, Math.max(FLAG_POLE_RADIUS * 1.6, 2.6 * invZ), 0, Math.PI * 2);
      ctx.fillStyle = '#d8dce2';
      ctx.fill();
      ctx.lineWidth = (isSel ? 2 : 1) * invZ;
      ctx.strokeStyle = isSel ? '#ffe14d' : '#2a2e36';
      ctx.stroke();

      if (isSel) {
        const h = rotateHandle(def);
        const fr = frameOf(def);
        ctx.strokeStyle = '#ffe14d';
        ctx.lineWidth = 1.4 * invZ;
        ctx.beginPath();
        ctx.moveTo(fr.x + fr.fx * len, fr.y + fr.fy * len);
        ctx.lineTo(h.x, h.y);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(h.x, h.y, 4.5 * invZ, 0, Math.PI * 2);
        ctx.fillStyle = '#ffe14d';
        ctx.fill();
        ctx.font = `bold ${11 * invZ}px sans-serif`;
        ctx.fillText(`${Math.round(def.angle)}° • ${def.height}u`, h.x + 7 * invZ, h.y - 5 * invZ);
      }
    }
    ctx.restore();
  }

  // -------------------------------------------------------------------------
  // Panel
  // -------------------------------------------------------------------------
  function currentProps() {
    const def = selectedDef();
    return def ? normalizeFlagPoleDef(def) : normalizeFlagPoleDef({ ...tool.defaults, x: 0, y: 0 });
  }

  // Preview: a side view of the pole with the flag waving (animated while the mode is open)
  function drawPreview(timeSec) {
    const cv = $('fpole-preview');
    if (!cv || cv.offsetParent === null) return;
    const ctx = cv.getContext('2d');
    ctx.clearRect(0, 0, cv.width, cv.height);
    const props = currentProps();
    const entry = getFlagImage(props.image);
    const aspect = flagAspect(entry);
    // Fit pole + flag into the canvas: pole height maps to most of the canvas height
    const len = flagLengthForHeight(props.height);
    const scale = Math.min((cv.height - 8) / props.height, (cv.width - 14) / (len * 1.05));
    const baseX = 7;
    const baseY = cv.height - 3;
    // Side view: flag flies to the right (heading 0, camera looking along +y)
    const pole = { x: 0, y: 0, heading: 0, height: props.height, groundZ: 0, flagLength: len, seed: 0.7 };
    const pts = computeFlagCloth(pole, timeSec, aspect);
    ctx.fillStyle = '#c9ced6';
    ctx.fillRect(baseX - 1, baseY - props.height * scale, 2, props.height * scale);
    ctx.fillStyle = '#f2c74d';
    ctx.fillRect(baseX - 2, baseY - props.height * scale - 3, 4, 4);
    if (!entry || !entry.loaded || !entry.image) return;
    const img = entry.image;
    const iw = img.naturalWidth || img.width;
    const ih = img.naturalHeight || img.height;
    ctx.imageSmoothingEnabled = true;
    for (let k = 0; k < pts.length - 1; k++) {
      const a = pts[k];
      const b = pts[k + 1];
      const x0 = baseX + a.x * scale;
      const x1 = baseX + b.x * scale;
      const top = baseY - ((a.zTop + b.zTop) / 2) * scale;
      const bot = baseY - ((a.zBot + b.zBot) / 2) * scale;
      const sx = a.u * iw;
      const sw = Math.max(1, (b.u - a.u) * iw);
      ctx.drawImage(img, sx, 0, sw, ih, x0, top, Math.max(1, x1 - x0 + 0.6), bot - top);
      const dark = 1 - Math.min(1, (a.shade + b.shade) / 2);
      if (dark > 0.02) {
        ctx.fillStyle = `rgba(0,0,0,${dark.toFixed(3)})`;
        ctx.fillRect(x0, top, Math.max(1, x1 - x0 + 0.6), bot - top);
      }
    }
  }

  function ensureImageOption(name) {
    if (!name || tool.images.includes(name)) return;
    tool.images.push(name);
    tool.images.sort((a, b) => a.localeCompare(b));
    fillImageSelect();
  }

  function fillImageSelect() {
    const sel = $('fpole-image');
    if (!sel) return;
    const names = tool.images.length ? tool.images : [FLAG_POLE_DEFAULTS.image];
    sel.innerHTML = '';
    for (const n of names) {
      const opt = document.createElement('option');
      opt.value = n;
      opt.textContent = n;
      sel.appendChild(opt);
    }
  }

  function syncPanel() {
    const def = selectedDef();
    const props = currentProps();
    ensureImageOption(props.image);
    const label = $('fpole-props-label');
    if (label) label.textContent = def ? `Flag Pole #${tool.selected + 1}` : 'New Flag Pole Settings';
    const img = $('fpole-image');
    if (img) img.value = props.image;
    const h = $('fpole-height');
    if (h && document.activeElement !== h) h.value = String(props.height);
    const ang = $('fpole-angle');
    if (ang) ang.value = String(Math.round(props.angle));
    const angVal = $('fpole-angle-val');
    if (angVal) angVal.textContent = String(Math.round(props.angle));
    const actions = $('fpole-selected-actions');
    if (actions) actions.classList.toggle('hidden', !def);
    const info = $('fpole-info');
    if (info) {
      const n = list().length;
      const count = `${n} flag pole${n === 1 ? '' : 's'} on this map`;
      info.textContent = def
        ? `${props.image} at (${Math.round(props.x)}, ${Math.round(props.y)}), flag ${flagLengthForHeight(props.height).toFixed(1)} long • ${count}`
        : `${count}. Choose "Place New" and click the map.`;
    }
    document.querySelectorAll('#fpole-tool-buttons [data-ftool]').forEach((b) => {
      b.classList.toggle('active', b.dataset.ftool === tool.mode);
    });
    drawPreview(performance.now() / 1000);
  }

  /** Apply a property to the selection (undoable) or to the new-pole defaults. */
  function applyProp(mutate, throttled = false) {
    const def = selectedDef();
    if (!def) {
      const d = { ...tool.defaults };
      mutate(d);
      tool.defaults = normalizeFlagPoleDef({ ...d, x: 0, y: 0 });
      delete tool.defaults.x;
      delete tool.defaults.y;
      syncPanel();
      return;
    }
    if (!tool.propBefore) tool.propBefore = captureSnapshot(['mapDef']);
    mutate(def);
    Object.assign(def, normalizeFlagPoleDef(def));
    if (!throttled) {
      pushUndo(tool.propBefore);
      tool.propBefore = null;
    }
    changed(throttled);
    syncPanel();
    render2D();
  }

  async function uploadImageFile(file) {
    const url = URL.createObjectURL(file);
    let img;
    try {
      img = await new Promise((resolve, reject) => {
        const im = new Image();
        im.onload = () => resolve(im);
        im.onerror = () => reject(new Error('Could not decode image'));
        im.src = url;
      });
    } finally {
      URL.revokeObjectURL(url);
    }
    // Flags are small on screen: cap very large images at 512px
    const maxDim = 512;
    const scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(img.naturalWidth * scale));
    c.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const cx = c.getContext('2d');
    cx.imageSmoothingEnabled = scale < 1;
    cx.drawImage(img, 0, 0, c.width, c.height);
    const data = c.toDataURL('image/png');

    const post = async (overwrite) => {
      const res = await fetch('/api/flag-images', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: file.name, data, overwrite }),
      });
      return { res, body: await res.json().catch(() => ({})) };
    };
    let { res, body } = await post(false);
    if (res.status === 409) {
      if (!window.confirm(`${body.fileName} already exists in public/assets/flags/. Replace it?`)) return null;
      ({ res, body } = await post(true));
    }
    if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
    invalidateFlagImage(body.fileName);
    await loadImageList();
    onFlagPolesChanged(false);
    return body.fileName;
  }

  async function loadImageList() {
    try {
      const res = await fetch('/api/flag-images');
      const data = await res.json();
      tool.images = Array.isArray(data.files) ? data.files : [];
    } catch {
      tool.images = [];
    }
    fillImageSelect();
    syncPanel();
  }

  // Animate the preview and redraw the 2D view when images finish loading
  function tick() {
    if (state.mode === 'flagpole') {
      drawPreview(performance.now() / 1000);
      const v = getFlagImageVersion();
      if (v !== tool.lastImageVersion) {
        tool.lastImageVersion = v;
        render2D();
      }
    }
    requestAnimationFrame(tick);
  }

  function bindPanel() {
    const img = $('fpole-image');
    if (img) img.addEventListener('change', () => applyProp((d) => { d.image = img.value; }));
    const h = $('fpole-height');
    if (h) {
      h.min = String(FLAG_POLE_MIN_HEIGHT);
      h.max = String(FLAG_POLE_MAX_HEIGHT);
      h.addEventListener('input', () => {
        const v = Number(h.value);
        if (Number.isFinite(v) && v >= FLAG_POLE_MIN_HEIGHT && v <= FLAG_POLE_MAX_HEIGHT) {
          applyProp((d) => { d.height = v; }, true);
        }
      });
      h.addEventListener('change', () => applyProp((d) => { d.height = Number(h.value); }));
    }
    const ang = $('fpole-angle');
    if (ang) {
      ang.addEventListener('input', () => applyProp((d) => { d.angle = Number(ang.value) || 0; }, true));
      ang.addEventListener('change', () => applyProp((d) => { d.angle = Number(ang.value) || 0; }));
    }
    document.querySelectorAll('#fpole-tool-buttons [data-ftool]').forEach((b) => {
      b.addEventListener('click', () => {
        tool.mode = b.dataset.ftool;
        syncPanel();
      });
    });
    $('btn-fpole-duplicate')?.addEventListener('click', duplicateSelected);
    $('btn-fpole-deselect')?.addEventListener('click', () => setSelected(-1));
    $('btn-fpole-delete')?.addEventListener('click', () => deletePole(tool.selected));

    // Image upload: any image file -> PNG -> public/assets/flags/
    const fileInput = $('fpole-image-file');
    $('btn-fpole-upload')?.addEventListener('click', () => {
      fileInput.value = '';
      fileInput.click();
    });
    fileInput?.addEventListener('change', async () => {
      const file = fileInput.files && fileInput.files[0];
      if (!file) return;
      try {
        const fileName = await uploadImageFile(file);
        if (!fileName) return;
        applyProp((d) => { d.image = fileName; });
        showToast(`Flag image '${fileName}' saved to public/assets/flags/`, 2400);
      } catch (err) {
        showToast(`Flag image upload failed: ${err.message}`, 3600);
      }
    });

    fillImageSelect();
    syncPanel();
    requestAnimationFrame(tick);
  }

  /** Called after load / undo / redo replaced state.mapDef. */
  function onMapDefReplaced() {
    if (state.mapDef && Array.isArray(state.mapDef.flagPoles)) {
      state.mapDef.flagPoles = state.mapDef.flagPoles.map((d) => normalizeFlagPoleDef(d));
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
    loadImageList,
    syncPanel,
    onMapDefReplaced,
    get selected() {
      return tool.selected;
    },
  };
}
