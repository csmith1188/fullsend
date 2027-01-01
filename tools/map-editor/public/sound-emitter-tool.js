// Sound Emitters tool for the Full Send map editor: place / select / move looping ambient
// sounds (mapDef.soundEmitters). In game audio.js plays each loop around the listening
// racer, at full volume near the emitter and fading to silence at its distance
// (see public/src/sound-emitters.js). Audio only: emitters never block racers.

import {
  SOUND_EMITTER_DEFAULTS,
  SOUND_EMITTER_MIN_DISTANCE,
  SOUND_EMITTER_MAX_DISTANCE,
  SOUND_EMITTER_FULL_VOLUME_FRACTION,
  normalizeSoundEmitterDef,
} from '/shared/sound-emitters.js';
import { copyDoodadMeta } from '/shared/doodads.js';

const $ = (id) => document.getElementById(id);
const SOUND_URL = '/game-assets/sounds/';

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * @param {object} deps
 *  state, captureSnapshot, pushUndo, render2D, showToast,
 *  onSoundEmittersChanged()
 */
export function createSoundEmitterTool(deps) {
  const { state, captureSnapshot, pushUndo, render2D, showToast, onSoundEmittersChanged } = deps;

  const tool = {
    mode: 'select', // 'select' | 'place'
    selected: -1,
    defaults: { ...SOUND_EMITTER_DEFAULTS },
    drag: null,
    sounds: [],
    propBefore: null,
    preview: null, // HTMLAudioElement while previewing
    soundVersion: 0, // bumped on upload so the preview refetches a replaced file
  };

  const list = () => {
    if (!state.mapDef) return [];
    if (!Array.isArray(state.mapDef.soundEmitters)) state.mapDef.soundEmitters = [];
    return state.mapDef.soundEmitters;
  };

  const selectedDef = () => {
    const arr = list();
    return tool.selected >= 0 && tool.selected < arr.length ? arr[tool.selected] : null;
  };

  function changed() {
    state.dirty = true;
    onSoundEmittersChanged();
  }

  function setSelected(idx) {
    const arr = list();
    tool.selected = idx >= 0 && idx < arr.length ? idx : -1;
    const def = selectedDef();
    if (def) {
      // New placements copy the last selected emitter
      const n = normalizeSoundEmitterDef(def);
      tool.defaults = { sound: n.sound, distance: n.distance, volume: n.volume, startOn: n.startOn, looping: n.looping };
    }
    syncPanel();
    render2D();
  }

  // -------------------------------------------------------------------------
  // Hit testing
  // -------------------------------------------------------------------------
  const iconRadius = () => 5 / Math.max(0.15, state.view.zoom);

  /** Handle on the east edge of the hearing circle: drag to change the distance. */
  function distanceHandle(def) {
    return { x: def.x + def.distance, y: def.y };
  }

  function hitTest(wx, wy) {
    const zoom = Math.max(0.15, state.view.zoom);
    const sel = selectedDef();
    if (sel) {
      const h = distanceHandle(normalizeSoundEmitterDef(sel));
      if (Math.hypot(wx - h.x, wy - h.y) <= 8 / zoom) return { kind: 'distance', idx: tool.selected };
    }
    const arr = list();
    const r = iconRadius() + 3 / zoom;
    for (let i = arr.length - 1; i >= 0; i--) {
      if (Math.hypot(wx - arr[i].x, wy - arr[i].y) <= r) return { kind: 'move', idx: i };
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
      if (hit && hit.kind === 'move') deleteEmitter(hit.idx);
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
      orig: normalizeSoundEmitterDef(def),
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
    } else if (d.kind === 'distance') {
      const dist = Math.hypot(wx - o.x, wy - o.y);
      def.distance = Math.round(clamp(dist, SOUND_EMITTER_MIN_DISTANCE, SOUND_EMITTER_MAX_DISTANCE) / 5) * 5;
    }
    d.moved = true;
    state.dirty = true;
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
      changed();
      syncPanel();
    }
    return true;
  }

  // -------------------------------------------------------------------------
  // Commands
  // -------------------------------------------------------------------------
  function placeAt(wx, wy) {
    const before = captureSnapshot(['mapDef']);
    list().push(normalizeSoundEmitterDef({ ...tool.defaults, x: wx, y: wy }));
    pushUndo(before);
    tool.selected = list().length - 1;
    changed();
    syncPanel();
    render2D();
    showToast(`Placed sound emitter #${tool.selected + 1}`, 1200);
  }

  function deleteEmitter(idx) {
    const arr = list();
    if (idx < 0 || idx >= arr.length) return;
    const before = captureSnapshot(['mapDef']);
    arr.splice(idx, 1);
    pushUndo(before);
    if (tool.selected === idx) tool.selected = -1;
    else if (tool.selected > idx) tool.selected -= 1;
    changed();
    syncPanel();
    render2D();
    showToast(`Deleted sound emitter #${idx + 1}`, 1200);
  }

  function duplicateSelected() {
    const def = selectedDef();
    if (!def) return;
    const before = captureSnapshot(['mapDef']);
    list().push(normalizeSoundEmitterDef({ ...def, x: def.x + 16, y: def.y }));
    pushUndo(before);
    tool.selected = list().length - 1;
    changed();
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
    changed();
    syncPanel();
    render2D();
  }

  function onWheel(e) {
    if (!selectedDef()) return false;
    const step = e.deltaY < 0 ? 10 : -10;
    applyProp((d) => { d.distance = (Number(d.distance) || SOUND_EMITTER_DEFAULTS.distance) + step; });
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
        deleteEmitter(tool.selected);
        return true;
      }
      return false;
    }
    if (key === 'Escape') {
      setSelected(-1);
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
  // 2D overlay: speaker icon, full-volume disc and the hearing circle
  // -------------------------------------------------------------------------
  function drawSpeaker(ctx, x, y, r, isSel) {
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = isSel ? '#ffe14d' : '#7fd4ff';
    ctx.fill();
    ctx.lineWidth = r * 0.22;
    ctx.strokeStyle = '#13202c';
    ctx.stroke();
    // Speaker cone and two sound waves
    ctx.fillStyle = '#13202c';
    ctx.beginPath();
    ctx.moveTo(x - r * 0.55, y - r * 0.22);
    ctx.lineTo(x - r * 0.3, y - r * 0.22);
    ctx.lineTo(x + r * 0.02, y - r * 0.5);
    ctx.lineTo(x + r * 0.02, y + r * 0.5);
    ctx.lineTo(x - r * 0.3, y + r * 0.22);
    ctx.lineTo(x - r * 0.55, y + r * 0.22);
    ctx.closePath();
    ctx.fill();
    ctx.lineWidth = r * 0.12;
    ctx.strokeStyle = '#13202c';
    for (const w of [0.32, 0.56]) {
      ctx.beginPath();
      ctx.arc(x + r * 0.02, y, r * w, -Math.PI / 4, Math.PI / 4);
      ctx.stroke();
    }
  }

  function drawOverlay(ctx, active) {
    const layer = state.layers.soundEmitters;
    if (!state.mapDef || !layer || !layer.visible) return;
    const arr = list();
    if (!arr.length) return;
    const invZ = 1 / Math.max(0.15, state.view.zoom);
    ctx.save();
    ctx.globalAlpha = layer.opacity;
    for (let i = 0; i < arr.length; i++) {
      const def = normalizeSoundEmitterDef(arr[i]);
      const isSel = active && i === tool.selected;
      // Hearing range: dashed outer circle, faint full-volume disc
      ctx.beginPath();
      ctx.arc(def.x, def.y, def.distance * SOUND_EMITTER_FULL_VOLUME_FRACTION, 0, Math.PI * 2);
      ctx.fillStyle = isSel ? 'rgba(255, 225, 77, 0.16)' : 'rgba(127, 212, 255, 0.12)';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(def.x, def.y, def.distance, 0, Math.PI * 2);
      ctx.setLineDash([6 * invZ, 5 * invZ]);
      ctx.lineWidth = (isSel ? 1.8 : 1) * invZ;
      ctx.strokeStyle = isSel ? 'rgba(255, 225, 77, 0.95)' : 'rgba(127, 212, 255, 0.6)';
      ctx.stroke();
      ctx.setLineDash([]);
      drawSpeaker(ctx, def.x, def.y, 5 * invZ, isSel);

      if (isSel) {
        const h = distanceHandle(def);
        ctx.fillStyle = '#ffe14d';
        ctx.fillRect(h.x - 4 * invZ, h.y - 4 * invZ, 8 * invZ, 8 * invZ);
        ctx.font = `bold ${11 * invZ}px sans-serif`;
        ctx.fillText(`${def.distance}u • ${Math.round(def.volume * 100)}%`, h.x + 7 * invZ, h.y - 5 * invZ);
      }
    }
    ctx.restore();
  }

  // -------------------------------------------------------------------------
  // Preview playback (the editor's own <audio>, at the emitter's volume)
  // -------------------------------------------------------------------------
  function stopPreview() {
    if (tool.preview) {
      tool.preview.pause();
      tool.preview = null;
    }
    const btn = $('btn-semit-preview');
    if (btn) btn.textContent = '\u25B6 Preview';
  }

  function togglePreview() {
    if (tool.preview) {
      stopPreview();
      return;
    }
    const props = currentProps();
    const audio = new Audio(`${SOUND_URL}${encodeURIComponent(props.sound)}?v=${tool.soundVersion}`);
    audio.loop = true;
    audio.volume = props.volume;
    audio.play().catch((err) => {
      showToast(`Could not play ${props.sound}: ${err.message}`, 3000);
      stopPreview();
    });
    tool.preview = audio;
    const btn = $('btn-semit-preview');
    if (btn) btn.textContent = '\u25A0 Stop';
  }

  // -------------------------------------------------------------------------
  // Panel
  // -------------------------------------------------------------------------
  function currentProps() {
    const def = selectedDef();
    return def ? normalizeSoundEmitterDef(def) : normalizeSoundEmitterDef({ ...tool.defaults, x: 0, y: 0 });
  }

  function ensureSoundOption(name) {
    if (!name || tool.sounds.includes(name)) return;
    tool.sounds.push(name);
    tool.sounds.sort((a, b) => a.localeCompare(b));
    fillSoundSelect();
  }

  function fillSoundSelect() {
    const sel = $('semit-sound');
    if (!sel) return;
    const names = tool.sounds.length ? tool.sounds : [SOUND_EMITTER_DEFAULTS.sound];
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
    ensureSoundOption(props.sound);
    const label = $('semit-props-label');
    if (label) label.textContent = def ? `Sound Emitter #${tool.selected + 1}` : 'New Sound Emitter Settings';
    const snd = $('semit-sound');
    if (snd) snd.value = props.sound;
    const dist = $('semit-distance');
    if (dist && document.activeElement !== dist) dist.value = String(props.distance);
    const distVal = $('semit-distance-val');
    if (distVal) distVal.textContent = String(props.distance);
    const vol = $('semit-volume');
    if (vol && document.activeElement !== vol) vol.value = String(Math.round(props.volume * 100));
    const volVal = $('semit-volume-val');
    if (volVal) volVal.textContent = String(Math.round(props.volume * 100));
    const startOn = $('semit-start-on');
    if (startOn) startOn.checked = props.startOn !== false;
    const looping = $('semit-looping');
    if (looping) looping.checked = props.looping !== false;
    if (tool.preview) tool.preview.volume = props.volume;
    const actions = $('semit-selected-actions');
    if (actions) actions.classList.toggle('hidden', !def);
    const info = $('semit-info');
    if (info) {
      const n = list().length;
      const count = `${n} sound emitter${n === 1 ? '' : 's'} on this map`;
      const full = Math.round(props.distance * SOUND_EMITTER_FULL_VOLUME_FRACTION);
      info.textContent = def
        ? `${props.sound} at (${Math.round(props.x)}, ${Math.round(props.y)}): full volume within ${full}u, silent past ${props.distance}u • ${count}`
        : `${count}. Choose "Place New" and click the map.`;
    }
  }

  /** Apply a property to the selection (undoable) or to the new-emitter defaults. */
  function applyProp(mutate, throttled = false) {
    const def = selectedDef();
    if (!def) {
      const d = { ...tool.defaults };
      mutate(d);
      const n = normalizeSoundEmitterDef({ ...d, x: 0, y: 0 });
      tool.defaults = { sound: n.sound, distance: n.distance, volume: n.volume, startOn: n.startOn, looping: n.looping };
      syncPanel();
      return;
    }
    if (!tool.propBefore) tool.propBefore = captureSnapshot(['mapDef']);
    const prevSound = def.sound;
    mutate(def);
    Object.assign(def, normalizeSoundEmitterDef(def));
    if (!throttled) {
      pushUndo(tool.propBefore);
      tool.propBefore = null;
    }
    if (tool.preview && def.sound !== prevSound) stopPreview();
    changed();
    syncPanel();
    render2D();
  }

  function readAsDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('Could not read the file'));
      reader.readAsDataURL(file);
    });
  }

  async function uploadSoundFile(file) {
    const data = await readAsDataUrl(file);
    const post = async (overwrite) => {
      const res = await fetch('/api/sounds', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: file.name, data, overwrite }),
      });
      return { res, body: await res.json().catch(() => ({})) };
    };
    let { res, body } = await post(false);
    if (res.status === 409) {
      if (!window.confirm(`${body.fileName} already exists in public/assets/sounds/. Replace it?`)) return null;
      ({ res, body } = await post(true));
    }
    if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
    tool.soundVersion += 1;
    await loadSoundList();
    return body.fileName;
  }

  async function loadSoundList() {
    try {
      const res = await fetch('/api/sounds');
      const data = await res.json();
      tool.sounds = Array.isArray(data.files) ? data.files : [];
    } catch {
      tool.sounds = [];
    }
    fillSoundSelect();
    syncPanel();
  }

  function bindPanel() {
    const snd = $('semit-sound');
    if (snd) snd.addEventListener('change', () => applyProp((d) => { d.sound = snd.value; }));
    const dist = $('semit-distance');
    if (dist) {
      dist.min = String(SOUND_EMITTER_MIN_DISTANCE);
      dist.max = String(SOUND_EMITTER_MAX_DISTANCE);
      dist.addEventListener('input', () => applyProp((d) => { d.distance = Number(dist.value); }, true));
      dist.addEventListener('change', () => applyProp((d) => { d.distance = Number(dist.value); }));
    }
    const vol = $('semit-volume');
    if (vol) {
      vol.addEventListener('input', () => applyProp((d) => { d.volume = Number(vol.value) / 100; }, true));
      vol.addEventListener('change', () => applyProp((d) => { d.volume = Number(vol.value) / 100; }));
    }
    $('semit-start-on')?.addEventListener('change', () => applyProp((d) => { d.startOn = $('semit-start-on').checked; }));
    $('semit-looping')?.addEventListener('change', () => applyProp((d) => { d.looping = $('semit-looping').checked; }));
    $('btn-semit-preview')?.addEventListener('click', togglePreview);
    $('btn-semit-duplicate')?.addEventListener('click', duplicateSelected);
    $('btn-semit-deselect')?.addEventListener('click', () => setSelected(-1));
    $('btn-semit-delete')?.addEventListener('click', () => deleteEmitter(tool.selected));

    // Sound upload: WAV / MP3 / OGG copied as-is to public/assets/sounds/
    const fileInput = $('semit-sound-file');
    $('btn-semit-upload')?.addEventListener('click', () => {
      fileInput.value = '';
      fileInput.click();
    });
    fileInput?.addEventListener('change', async () => {
      const file = fileInput.files && fileInput.files[0];
      if (!file) return;
      try {
        const fileName = await uploadSoundFile(file);
        if (!fileName) return;
        applyProp((d) => { d.sound = fileName; });
        showToast(`Sound '${fileName}' saved to public/assets/sounds/`, 2400);
      } catch (err) {
        showToast(`Sound upload failed: ${err.message}`, 3600);
      }
    });

    fillSoundSelect();
    syncPanel();
  }

  /** Called after load / undo / redo replaced state.mapDef. */
  function onMapDefReplaced() {
    if (state.mapDef && Array.isArray(state.mapDef.soundEmitters)) {
      state.mapDef.soundEmitters = state.mapDef.soundEmitters.map((d) => copyDoodadMeta(d, normalizeSoundEmitterDef(d), 'soundEmitter'));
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
    loadSoundList,
    syncPanel,
    onMapDefReplaced,
    hitTest,
    stopPreview,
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
