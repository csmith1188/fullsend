// Structures tool for the Full Send map editor: place / select / move / resize / rotate
// 4-sided structures with ridge roofs, pick texture image files, upload new textures.

import {
  STRUCTURE_DEFAULTS,
  STRUCTURE_LIMITS,
  STRUCTURE_ANGLE_SNAP_DEG,
  normalizeStructureDef,
  snapStructureAngle,
  structureFrame,
  structureToLocal,
  structureToWorld,
  structureCorners,
  structureRidgeLine,
  buildStructure,
  normalizeStructureWalls,
  STRUCTURE_PRESETS,
} from '/shared/structures.js';
import {
  getStructureTexture,
  getStructureTextureUrl,
  getStructureTextureVersion,
  invalidateStructureTexture,
} from '/shared/structure-textures.js';
import { copyDoodadMeta } from '/shared/doodads.js';

const $ = (id) => document.getElementById(id);

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * @param {object} deps
 *  state, captureSnapshot, pushUndo, render2D, showToast,
 *  onStructuresChanged(throttled:boolean)  -> refresh 3D preview
 */
export function createStructureTool(deps) {
  const { state, captureSnapshot, pushUndo, render2D, showToast, onStructuresChanged } = deps;

  const tool = {
    mode: 'select', // 'select' | 'place'
    snap: true,
    selected: -1,
    defaults: { ...STRUCTURE_DEFAULTS },
    drag: null,
    textures: [],
    lastTexVersion: -1,
    uploadSlot: null,
  };

  const list = () => {
    if (!state.mapDef) return [];
    if (!Array.isArray(state.mapDef.structures)) state.mapDef.structures = [];
    return state.mapDef.structures;
  };

  const selectedDef = () => {
    const arr = list();
    return tool.selected >= 0 && tool.selected < arr.length ? arr[tool.selected] : null;
  };

  // Bilinear sample of the editor's live heightmap (raw terrain, no structures)
  function sampleTerrain(x, y) {
    const hf = state.heightFloat;
    if (!hf) return 0;
    const w = state.width;
    const h = state.height;
    const cx = clamp(x, 0, w - 1.001);
    const cy = clamp(y, 0, h - 1.001);
    const x0 = cx | 0;
    const y0 = cy | 0;
    const fx = cx - x0;
    const fy = cy - y0;
    const i = y0 * w + x0;
    const top = hf[i] + (hf[i + 1] - hf[i]) * fx;
    const bot = hf[i + w] + (hf[i + w + 1] - hf[i + w]) * fx;
    return top + (bot - top) * fy;
  }

  function changed(throttled = false) {
    state.dirty = true;
    onStructuresChanged(throttled);
  }

  function setSelected(idx) {
    const arr = list();
    tool.selected = idx >= 0 && idx < arr.length ? idx : -1;
    const def = selectedDef();
    if (def) {
      // New placements copy the last selected structure's look
      const n = normalizeStructureDef(def);
      tool.defaults = { ...n };
      delete tool.defaults.x;
      delete tool.defaults.y;
    }
    syncPanel();
    render2D();
  }

  function snapAngle(deg, bypass = false) {
    return snapStructureAngle(deg, tool.snap && !bypass ? STRUCTURE_ANGLE_SNAP_DEG : 0);
  }

  // -------------------------------------------------------------------------
  // Hit testing
  // -------------------------------------------------------------------------
  function handlePositions(def) {
    const f = structureFrame(def);
    const zoom = Math.max(0.15, state.view.zoom);
    const rotOff = 16 / zoom;
    return {
      frame: f,
      rotate: structureToWorld(f, 0, -f.hd - rotOff),
      rotateBase: structureToWorld(f, 0, -f.hd),
      edges: {
        '+u': structureToWorld(f, f.hw, 0),
        '-u': structureToWorld(f, -f.hw, 0),
        '+v': structureToWorld(f, 0, f.hd),
        '-v': structureToWorld(f, 0, -f.hd),
      },
    };
  }

  function hitTest(wx, wy) {
    const zoom = Math.max(0.15, state.view.zoom);
    const sel = selectedDef();
    if (sel) {
      const hp = handlePositions(sel);
      const rHit = 8 / zoom;
      if (Math.hypot(wx - hp.rotate.x, wy - hp.rotate.y) <= rHit) {
        return { kind: 'rotate', idx: tool.selected };
      }
      for (const [edge, p] of Object.entries(hp.edges)) {
        if (Math.hypot(wx - p.x, wy - p.y) <= 7 / zoom) return { kind: 'resize', edge, idx: tool.selected };
      }
    }
    const arr = list();
    for (let i = arr.length - 1; i >= 0; i--) {
      const def = normalizeStructureDef(arr[i]);
      const f = structureFrame(def);
      const l = structureToLocal(f, wx, wy);
      if (Math.abs(l.u) <= f.hw && Math.abs(l.v) <= f.hd) return { kind: 'move', idx: i };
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
      if (hit && hit.kind === 'move') deleteStructure(hit.idx);
      return;
    }
    if (e.button !== 0) return;

    if (!hit) {
      if (tool.mode === 'place') {
        placeAt(wx, wy);
      } else if (tool.selected !== -1) {
        setSelected(-1);
      }
      return;
    }

    if (hit.idx !== tool.selected) setSelected(hit.idx);
    const def = selectedDef();
    if (!def) return;
    tool.drag = {
      kind: hit.kind,
      edge: hit.edge || null,
      idx: hit.idx,
      startX: wx,
      startY: wy,
      orig: normalizeStructureDef(def),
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
      // Rotation handle sits on the -depth side: handle direction = angle - 90°
      const phi = (Math.atan2(wy - o.y, wx - o.x) * 180) / Math.PI;
      def.angle = snapAngle(phi + 90, e.altKey);
    } else if (d.kind === 'resize') {
      const f = structureFrame(o);
      const axisU = d.edge[1] === 'u';
      const sign = d.edge[0] === '+' ? 1 : -1;
      const l = structureToLocal(f, wx, wy);
      const along = axisU ? l.u : l.v;
      const half = axisU ? f.hw : f.hd;
      const key = axisU ? 'width' : 'depth';
      const [lo, hi] = STRUCTURE_LIMITS[key];
      if (e.shiftKey) {
        // Symmetric about the center
        def[key] = Math.round(clamp(Math.abs(along) * 2, lo, hi));
        def.x = o.x;
        def.y = o.y;
      } else {
        // Keep the opposite edge fixed
        const fixed = -sign * half;
        const size = Math.round(clamp((along - fixed) * sign, lo, hi));
        const mid = fixed + (sign * size) / 2;
        const c = axisU ? structureToWorld(f, mid, 0) : structureToWorld(f, 0, mid);
        def[key] = size;
        def.x = Math.round(c.x * 10) / 10;
        def.y = Math.round(c.y * 10) / 10;
      }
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
    const def = normalizeStructureDef({
      ...tool.defaults,
      x: Math.round(wx * 10) / 10,
      y: Math.round(wy * 10) / 10,
      angle: snapAngle(tool.defaults.angle),
    });
    list().push(def);
    pushUndo(before);
    tool.selected = list().length - 1;
    changed(false);
    syncPanel();
    render2D();
    showToast(`Placed structure #${tool.selected + 1}`, 1200);
  }

  function deleteStructure(idx) {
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
    showToast(`Deleted structure #${idx + 1}`, 1200);
  }

  function duplicateSelected() {
    const def = selectedDef();
    if (!def) return;
    const before = captureSnapshot(['mapDef']);
    const copy = normalizeStructureDef({ ...def, x: def.x + 16, y: def.y + 16 });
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

  /** Ctrl+Wheel in Structures mode. Returns true if consumed. */
  function onWheel(e) {
    if (!selectedDef()) return false;
    const dir = e.deltaY < 0 ? 1 : -1;
    rotateSelected(dir * (tool.snap ? STRUCTURE_ANGLE_SNAP_DEG : 1));
    return true;
  }

  /** Keyboard shortcuts while in Structures mode. Returns true if consumed. */
  function onKeyDown(e) {
    const key = e.key;
    if ((e.ctrlKey || e.metaKey) && key.toLowerCase() === 'd') {
      duplicateSelected();
      return true;
    }
    if (e.ctrlKey || e.metaKey) return false;
    if (key === 'Delete' || key === 'Backspace') {
      if (tool.selected >= 0) {
        deleteStructure(tool.selected);
        return true;
      }
      return false;
    }
    if (key === 'Escape') {
      setSelected(-1);
      return true;
    }
    if (key === 'r' || key === 'R') {
      rotateSelected((e.shiftKey ? -1 : 1) * (tool.snap ? STRUCTURE_ANGLE_SNAP_DEG : 1));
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
  // 2D overlay
  // -------------------------------------------------------------------------
  const patternCache = new Map(); // name -> { image, pattern }

  function getPattern(ctx, name) {
    const tex = getStructureTexture(name);
    if (!tex || !tex.loaded || !tex.image) return null;
    const cached = patternCache.get(name);
    if (cached && cached.image === tex.image) return cached.pattern;
    const pattern = ctx.createPattern(tex.image, 'repeat');
    patternCache.set(name, { image: tex.image, pattern });
    return pattern;
  }

  function drawOverlay(ctx, active) {
    const layer = state.layers.structures;
    if (!state.mapDef || !layer || !layer.visible) return;
    const arr = list();
    if (!arr.length) return;
    const invZ = 1 / Math.max(0.15, state.view.zoom);
    ctx.save();
    ctx.globalAlpha = layer.opacity;
    for (let i = 0; i < arr.length; i++) {
      const def = normalizeStructureDef(arr[i]);
      const isSel = active && i === tool.selected;
      const corners = structureCorners(def);
      ctx.beginPath();
      ctx.moveTo(corners[0].x, corners[0].y);
      for (let k = 1; k < 4; k++) ctx.lineTo(corners[k].x, corners[k].y);
      ctx.closePath();

      // Roof texture preview aligned to the structure axes
      const pattern = getPattern(ctx, def.roofTexture || def.wallTexture);
      const tex = getStructureTexture(def.roofTexture || def.wallTexture);
      if (pattern && tex && tex.image && typeof DOMMatrix !== 'undefined' && pattern.setTransform) {
        const f = structureFrame(def);
        const origin = structureToWorld(f, -f.hw, -f.hd);
        const s = def.texScale / (tex.image.naturalWidth || tex.image.width || 64);
        pattern.setTransform(new DOMMatrix().translate(origin.x, origin.y).rotate(def.angle).scale(s));
        ctx.fillStyle = pattern;
      } else {
        ctx.fillStyle = 'rgba(214, 160, 92, 0.75)';
      }
      ctx.fill();
      ctx.lineWidth = (isSel ? 2.4 : 1.4) * invZ;
      ctx.strokeStyle = isSel ? '#ffe14d' : 'rgba(255, 240, 210, 0.95)';
      ctx.stroke();

      // Peak / ridge line
      if (def.peakHeight > 0) {
        const [a, b] = structureRidgeLine(def);
        ctx.save();
        ctx.setLineDash([5 * invZ, 3 * invZ]);
        ctx.strokeStyle = isSel ? '#ff7a2f' : 'rgba(255, 122, 47, 0.9)';
        ctx.lineWidth = 2 * invZ;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
        ctx.restore();
      }
    }

    // Handles for the selected structure
    const sel = active ? selectedDef() : null;
    if (sel) {
      const def = normalizeStructureDef(sel);
      const hp = handlePositions(def);
      ctx.globalAlpha = 1;
      ctx.strokeStyle = '#ffe14d';
      ctx.lineWidth = 1.4 * invZ;
      ctx.beginPath();
      ctx.moveTo(hp.rotateBase.x, hp.rotateBase.y);
      ctx.lineTo(hp.rotate.x, hp.rotate.y);
      ctx.stroke();
      ctx.fillStyle = '#ffe14d';
      ctx.beginPath();
      ctx.arc(hp.rotate.x, hp.rotate.y, 5 * invZ, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#1a1200';
      ctx.stroke();
      const hs = 4.5 * invZ;
      for (const p of Object.values(hp.edges)) {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(p.x - hs, p.y - hs, hs * 2, hs * 2);
        ctx.strokeStyle = '#1a1200';
        ctx.strokeRect(p.x - hs, p.y - hs, hs * 2, hs * 2);
      }
      // Angle readout near the rotation handle
      ctx.font = `${11 * invZ}px monospace`;
      ctx.fillStyle = '#ffe14d';
      ctx.fillText(`${Math.round(def.angle)}°`, hp.rotate.x + 8 * invZ, hp.rotate.y - 6 * invZ);
      // Wall labels just inside each edge (front = handle side; left/right as seen facing the front)
      const f = hp.frame;
      const inset = 9 * invZ;
      const labels = [
        ['F', structureToWorld(f, 0, -f.hd + inset)],
        ['B', structureToWorld(f, 0, f.hd - inset)],
        ['L', structureToWorld(f, f.hw - inset, 0)],
        ['R', structureToWorld(f, -f.hw + inset, 0)],
      ];
      ctx.font = `bold ${11 * invZ}px monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (const [txt, p] of labels) {
        ctx.fillStyle = 'rgba(10, 12, 20, 0.75)';
        ctx.fillRect(p.x - 6 * invZ, p.y - 6 * invZ, 12 * invZ, 12 * invZ);
        ctx.fillStyle = '#ffe14d';
        ctx.fillText(txt, p.x, p.y + 0.5 * invZ);
      }
    }
    ctx.restore();
  }

  /** Re-render 2D when texture images finish loading. */
  function pollTextureVersion() {
    const v = getStructureTextureVersion();
    if (v !== tool.lastTexVersion) {
      tool.lastTexVersion = v;
      if (state.mapDef && (state.mapDef.structures || []).length) render2D();
      updateThumbs();
    }
  }

  // -------------------------------------------------------------------------
  // Properties panel
  // -------------------------------------------------------------------------
  function targetDef() {
    return selectedDef() || tool.defaults;
  }

  // Slider value -100..100 (0 = centered) <-> ridgePos 0..1
  const offsetFromRidgePos = (pos) => Math.round((pos - 0.5) * 200);

  function formatVal(key, def) {
    if (key === 'peakOffset') {
      const o = offsetFromRidgePos(def.ridgePos);
      if (o === 0) return 'Centered';
      const side = o < 0 ? 'handle side' : 'far side';
      return Math.abs(o) === 100 ? `${o > 0 ? '+' : ''}${o}% (shed, ${side} wall full height)` : `${o > 0 ? '+' : ''}${o}% toward ${side}`;
    }
    const v = def[key];
    if (key === 'angle') return String(Math.round(v));
    if (key === 'foundationHeight' && v === 0) return 'None';
    return String(Math.round(v * 10) / 10);
  }

  function fillTextureSelects() {
    document.querySelectorAll('select.tex-select').forEach((sel) => {
      const cur = sel.value;
      sel.innerHTML = '';
      if (sel.dataset.inherit) {
        const opt = document.createElement('option');
        opt.value = '';
        opt.textContent = '(same as All Walls)';
        sel.appendChild(opt);
      }
      const names = tool.textures.length ? tool.textures : [STRUCTURE_DEFAULTS.wallTexture];
      for (const name of names) {
        const opt = document.createElement('option');
        opt.value = name;
        opt.textContent = name;
        sel.appendChild(opt);
      }
      sel.value = cur;
      if (sel.selectedIndex < 0) sel.selectedIndex = 0;
    });
  }

  // Panel keys: 'wall:<side>' = per-wall texture select, 'fit:<side>' = per-wall Fit checkbox
  function panelValue(def, key) {
    if (key === 'peakOffset') return offsetFromRidgePos(def.ridgePos);
    if (key.startsWith('wall:')) {
      const w = def.walls[key.slice(5)];
      return (w && w.texture) || '';
    }
    if (key.startsWith('fit:')) {
      const w = def.walls[key.slice(4)];
      return Boolean(w && w.fit);
    }
    return def[key];
  }

  function ensureTextureOption(name) {
    if (!name || tool.textures.includes(name)) return;
    tool.textures.push(name);
    tool.textures.sort((a, b) => a.localeCompare(b));
    fillTextureSelects();
  }

  function updateThumbs() {
    const def = normalizeStructureDef(targetDef());
    document.querySelectorAll('[data-tex-thumb]').forEach((el) => {
      const key = el.dataset.texThumb;
      // Per-wall thumbs show the inherited All Walls texture when not overridden
      const name = key.startsWith('wall:') ? (panelValue(def, key) || def.wallTexture) : def[key];
      el.style.backgroundImage = name ? `url("${getStructureTextureUrl(name)}")` : 'none';
      el.title = name || '';
    });
  }

  function syncPanel() {
    const sel = selectedDef();
    const def = normalizeStructureDef(targetDef());
    const label = $('struct-props-label');
    if (label) {
      label.textContent = sel
        ? `Structure #${tool.selected + 1} of ${list().length}`
        : `New Structure Settings (${list().length} placed)`;
    }
    ensureTextureOption(def.wallTexture);
    ensureTextureOption(def.roofTexture);
    ensureTextureOption(def.foundationTexture);
    for (const w of Object.values(def.walls)) ensureTextureOption(w.texture);
    document.querySelectorAll('[data-sprop]').forEach((el) => {
      const v = panelValue(def, el.dataset.sprop);
      if (el.type === 'checkbox') el.checked = Boolean(v);
      else if (document.activeElement !== el) el.value = String(v);
    });
    document.querySelectorAll('[data-sval]').forEach((el) => {
      el.textContent = formatVal(el.dataset.sval, def);
    });
    const angleRange = $('struct-angle-range');
    if (angleRange) angleRange.step = tool.snap ? String(STRUCTURE_ANGLE_SNAP_DEG) : '1';
    $('struct-selected-actions')?.classList.toggle('hidden', !sel);

    const info = $('struct-info');
    if (info) {
      if (sel && state.heightFloat) {
        const rt = buildStructure(sel, sampleTerrain);
        info.innerHTML =
          `Ground under footprint: ${rt.groundMinZ.toFixed(1)} – ${rt.groundMaxZ.toFixed(1)}<br/>` +
          `Base (lowest ground): ${rt.baseZ.toFixed(1)}` +
          (rt.foundationHeight > 0 ? ` &bull; Floor: ${rt.floorZ.toFixed(1)}` : '') +
          ` &bull; Eaves: ${rt.eaveZ.toFixed(1)} &bull; Peak: ${rt.ridgeZ.toFixed(1)}` +
          (rt.eaveZ > rt.floorZ + rt.height + 0.01
            ? '<br/><span style="color:#ffb347">Eaves raised to clear the highest ground point.</span>'
            : '');
      } else {
        info.textContent = tool.mode === 'place'
          ? 'Click on the map to place a structure with these settings.'
          : 'Click a structure to select it, or switch to Place New.';
      }
    }
    updateThumbs();
  }

  function applyProp(key, rawValue, commit, beforeSnap) {
    const sel = selectedDef();
    const target = sel || tool.defaults;
    let v = rawValue;
    if (key === 'wallTexture' || key === 'roofTexture' || key === 'foundationTexture') {
      target[key] = v;
    } else if (key.startsWith('wall:') || key.startsWith('fit:')) {
      // Always build a fresh walls object so defaults and placed structures never share it
      const isFit = key.startsWith('fit:');
      const side = key.slice(isFit ? 4 : 5);
      const walls = normalizeStructureWalls(target.walls);
      const entry = { ...(walls[side] || {}) };
      if (isFit) {
        if (v) entry.fit = true;
        else delete entry.fit;
      } else if (v) {
        entry.texture = v;
      } else {
        delete entry.texture;
      }
      if (entry.texture || entry.fit) walls[side] = entry;
      else delete walls[side];
      target.walls = walls;
    } else if (key === 'peakOffset') {
      v = Number(v);
      if (!Number.isFinite(v)) return;
      target.ridgePos = clamp((v / 100 + 1) / 2, 0, 1);
    } else {
      v = Number(v);
      if (!Number.isFinite(v)) return;
      if (key === 'angle') v = snapAngle(v);
      else if (STRUCTURE_LIMITS[key]) v = clamp(v, STRUCTURE_LIMITS[key][0], STRUCTURE_LIMITS[key][1]);
      target[key] = v;
    }
    if (sel) {
      if (commit && beforeSnap) pushUndo(beforeSnap);
      changed(!commit);
      render2D();
    }
    syncPanel();
  }

  function bindPanel() {
    document.querySelectorAll('#struct-tool-buttons .sub-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        tool.mode = btn.dataset.stool;
        document.querySelectorAll('#struct-tool-buttons .sub-btn').forEach((b) => {
          b.classList.toggle('active', b.dataset.stool === tool.mode);
        });
        syncPanel();
      });
    });

    $('struct-snap')?.addEventListener('change', (e) => {
      tool.snap = e.target.checked;
      const def = selectedDef();
      if (def && tool.snap) {
        const before = captureSnapshot(['mapDef']);
        const snapped = snapAngle(def.angle);
        if (snapped !== def.angle) {
          def.angle = snapped;
          pushUndo(before);
          changed(false);
        }
      }
      syncPanel();
      render2D();
    });

    document.querySelectorAll('[data-sprop]').forEach((el) => {
      const key = el.dataset.sprop;
      let beforeSnap = null;
      const begin = () => {
        if (!beforeSnap && selectedDef()) beforeSnap = captureSnapshot(['mapDef']);
      };
      el.addEventListener('pointerdown', begin);
      el.addEventListener('focus', begin);
      if (el.type === 'range') {
        el.addEventListener('input', () => {
          begin();
          applyProp(key, el.value, false, null);
        });
      }
      el.addEventListener('change', () => {
        begin();
        applyProp(key, el.type === 'checkbox' ? el.checked : el.value, true, beforeSnap);
        beforeSnap = null;
      });
    });

    // Presets (e.g. Cedar Valley Garage): apply to the selection, or to new-placement settings
    const presetSel = $('struct-preset');
    if (presetSel) {
      for (const [id, p] of Object.entries(STRUCTURE_PRESETS)) {
        const opt = document.createElement('option');
        opt.value = id;
        opt.textContent = p.label;
        presetSel.appendChild(opt);
      }
      presetSel.addEventListener('change', () => {
        const preset = STRUCTURE_PRESETS[presetSel.value];
        presetSel.value = '';
        if (!preset) return;
        const sel = selectedDef();
        const { label, ...look } = preset;
        const before = sel ? captureSnapshot(['mapDef']) : null;
        const target = sel || tool.defaults;
        Object.assign(target, look, { walls: normalizeStructureWalls(look.walls) });
        if (sel) {
          pushUndo(before);
          changed(false);
          render2D();
        }
        syncPanel();
        showToast(`Applied preset: ${label}${sel ? '' : ' (next placement)'}`, 1800);
      });
    }

    $('btn-struct-duplicate')?.addEventListener('click', duplicateSelected);
    $('btn-struct-delete')?.addEventListener('click', () => deleteStructure(tool.selected));
    $('btn-struct-deselect')?.addEventListener('click', () => setSelected(-1));

    // Texture upload: any image file -> PNG -> public/assets/structures/
    const fileInput = $('struct-tex-file');
    document.querySelectorAll('[data-upload-slot]').forEach((btn) => {
      btn.addEventListener('click', () => {
        tool.uploadSlot = btn.dataset.uploadSlot;
        fileInput.value = '';
        fileInput.click();
      });
    });
    fileInput?.addEventListener('change', async () => {
      const file = fileInput.files && fileInput.files[0];
      if (!file) return;
      try {
        const fileName = await uploadTextureFile(file);
        if (!fileName) return;
        const slot = tool.uploadSlot || 'wallTexture';
        const before = selectedDef() ? captureSnapshot(['mapDef']) : null;
        applyProp(slot, fileName, true, before);
        showToast(`Texture '${fileName}' saved to public/assets/structures/`, 2400);
      } catch (err) {
        showToast(`Texture upload failed: ${err.message}`, 3600);
      }
    });

    setInterval(pollTextureVersion, 400);
  }

  async function uploadTextureFile(file) {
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
    // Keep texel art crisp; cap very large photos at 512px
    const maxDim = 512;
    const scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(1, Math.round(img.naturalWidth * scale));
    const h = Math.max(1, Math.round(img.naturalHeight * scale));
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const cx = c.getContext('2d');
    cx.imageSmoothingEnabled = scale < 1;
    cx.drawImage(img, 0, 0, w, h);
    const data = c.toDataURL('image/png');

    const post = async (overwrite) => {
      const res = await fetch('/api/structure-textures', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: file.name, data, overwrite }),
      });
      return { res, body: await res.json().catch(() => ({})) };
    };
    let { res, body } = await post(false);
    if (res.status === 409) {
      if (!window.confirm(`${body.fileName} already exists in public/assets/structures/. Replace it?`)) return null;
      ({ res, body } = await post(true));
    }
    if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
    invalidateStructureTexture(body.fileName);
    patternCache.delete(body.fileName);
    await loadTextureList();
    onStructuresChanged(false, true);
    return body.fileName;
  }

  async function loadTextureList() {
    try {
      const res = await fetch('/api/structure-textures');
      const data = await res.json();
      tool.textures = Array.isArray(data.files) ? data.files : [];
    } catch {
      tool.textures = [];
    }
    fillTextureSelects();
    syncPanel();
  }

  /** Call after load/undo so the selection stays valid. */
  function onMapDefReplaced() {
    // Convert any legacy ridgeAxis:'depth' entries to the canonical (rotated) form in place
    const arr = list();
    for (let i = 0; i < arr.length; i++) {
      if (arr[i] && arr[i].ridgeAxis === 'depth') arr[i] = copyDoodadMeta(arr[i], normalizeStructureDef(arr[i]), 'structure');
    }
    if (tool.selected >= arr.length) tool.selected = -1;
    tool.drag = null;
    syncPanel();
  }

  return {
    tool,
    bindPanel,
    loadTextureList,
    syncPanel,
    drawOverlay,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onWheel,
    onKeyDown,
    onMapDefReplaced,
    select: setSelected,
    isDragging: () => Boolean(tool.drag),
  };
}
