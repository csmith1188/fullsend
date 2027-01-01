// Light Posts tool for the Full Send map editor: place / select / move / turn / aim lamp posts
// (mapDef.lightPosts). Post headings always snap to 15°. The lamp image is a flat panel on top of
// the post facing its heading, tipped down by imagePitch. The light aims by its own rotation
// (relative to the post) and pitch, and lights a pool on the ground through the game's headlight
// path (see public/src/light-posts.js, light-post-render.js).

import {
  LIGHT_POST_DEFAULTS,
  LIGHT_POST_ANGLE_SNAP_DEG,
  LIGHT_POST_MIN_HEIGHT,
  LIGHT_POST_MAX_HEIGHT,
  LIGHT_POST_MAX_IMAGE_PITCH,
  LIGHT_POST_MIN_AREA,
  LIGHT_POST_MAX_AREA,
  LIGHT_POST_MAX_STRENGTH,
  LIGHT_POST_RADIUS,
  normalizeLightPostDef,
  snapLightPostAngle,
  wrapLightAngle,
  buildLightPosts,
} from '/shared/light-posts.js';
import { copyDoodadMeta } from '/shared/doodads.js';
import {
  getLightImage,
  getLightImageVersion,
  invalidateLightImage,
  lampHeadSize,
  lampHeadAspect,
  lampPanelGeometry,
  lightPoolGeometry,
  setLightImageBaseUrl,
} from '/shared/light-post-render.js';

setLightImageBaseUrl('/game-assets/lights/');

const $ = (id) => document.getElementById(id);

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

const DEG = Math.PI / 180;
/** Editable settings copied from the last selected post onto new placements. */
const PROP_KEYS = ['image', 'angle', 'imagePitch', 'height', 'lightAngle', 'lightPitch', 'lightArea', 'lightStrength', 'nightOnly'];

function pickProps(n) {
  const out = {};
  for (const k of PROP_KEYS) out[k] = n[k];
  return out;
}

/** Runtime post for a definition on flat ground (pool geometry for the overlay). */
function runtimeOf(def) {
  return buildLightPosts([def], () => 0)[0];
}

/**
 * @param {object} deps
 *  state, captureSnapshot, pushUndo, render2D, showToast,
 *  onLightPostsChanged(throttled:boolean) -> refresh 3D preview
 */
export function createLightPostTool(deps) {
  const { state, captureSnapshot, pushUndo, render2D, showToast, onLightPostsChanged } = deps;

  const tool = {
    mode: 'select', // 'select' | 'place'
    selected: -1,
    defaults: pickProps(normalizeLightPostDef(LIGHT_POST_DEFAULTS)),
    drag: null,
    images: [],
    propBefore: null,
    lastImageVersion: -1,
  };

  const list = () => {
    if (!state.mapDef) return [];
    if (!Array.isArray(state.mapDef.lightPosts)) state.mapDef.lightPosts = [];
    return state.mapDef.lightPosts;
  };

  const selectedDef = () => {
    const arr = list();
    return tool.selected >= 0 && tool.selected < arr.length ? arr[tool.selected] : null;
  };

  function changed(throttled = false) {
    state.dirty = true;
    onLightPostsChanged(throttled);
  }

  function setSelected(idx) {
    const arr = list();
    tool.selected = idx >= 0 && idx < arr.length ? idx : -1;
    const def = selectedDef();
    // New placements copy the last selected post
    if (def) tool.defaults = pickProps(normalizeLightPostDef(def));
    syncPanel();
    render2D();
  }

  // -------------------------------------------------------------------------
  // Handles
  // -------------------------------------------------------------------------
  const zoomOf = () => Math.max(0.15, state.view.zoom);

  /** Turn handle: behind the post (the "tail"), opposite its heading. */
  function rotateHandle(n) {
    const h = n.angle * DEG;
    const off = 14 / zoomOf();
    return { x: n.x - Math.cos(h) * off, y: n.y - Math.sin(h) * off };
  }

  /** Smallest drawn distance of the aim handle from the lamp (keeps it off the post). */
  const minAimDist = () => 12 / zoomOf();

  /** Aim handle: where the lamp's centre ray meets the ground. */
  function aimHandle(post) {
    const H = Math.max(1, post.topZ - post.groundZ);
    const p = clamp(post.lightPitch, 0.5, 90);
    const d = clamp(H * (Math.cos(p * DEG) / Math.sin(p * DEG)), minAimDist(), 260);
    return { x: post.topX + Math.cos(post.lightYaw) * d, y: post.topY + Math.sin(post.lightYaw) * d };
  }

  function distToSegment(px, py, ax, ay, bx, by) {
    const vx = bx - ax;
    const vy = by - ay;
    const len2 = vx * vx + vy * vy;
    const t = len2 > 1e-6 ? clamp(((px - ax) * vx + (py - ay) * vy) / len2, 0, 1) : 0;
    return Math.hypot(px - (ax + vx * t), py - (ay + vy * t));
  }

  function hitTest(wx, wy) {
    const zoom = zoomOf();
    const sel = selectedDef();
    if (sel) {
      const n = normalizeLightPostDef(sel);
      const r = rotateHandle(n);
      if (Math.hypot(wx - r.x, wy - r.y) <= 7 / zoom) return { kind: 'rotate', idx: tool.selected };
      const a = aimHandle(runtimeOf(n));
      if (Math.hypot(wx - a.x, wy - a.y) <= 7 / zoom) return { kind: 'aim', idx: tool.selected };
    }
    const arr = list();
    const pad = 5 / zoom;
    for (let i = arr.length - 1; i >= 0; i--) {
      const post = runtimeOf(normalizeLightPostDef(arr[i]));
      if (distToSegment(wx, wy, post.x, post.y, post.topX, post.topY) <= 2.5 + pad) return { kind: 'move', idx: i };
      const head = lampHeadSize(post) * 0.5;
      if (Math.hypot(wx - post.topX, wy - post.topY) <= head + pad) return { kind: 'move', idx: i };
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
      if (hit && hit.kind === 'move') deletePost(hit.idx);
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
      orig: normalizeLightPostDef(def),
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
      // Dragging the tail: the post faces away from the cursor
      def.angle = snapLightPostAngle((Math.atan2(o.y - wy, o.x - wx) * 180) / Math.PI);
    } else if (d.kind === 'aim') {
      const post = runtimeOf(o);
      const vx = wx - post.topX;
      const vy = wy - post.topY;
      const dist = Math.hypot(vx, vy);
      const H = Math.max(1, post.topZ - post.groundZ);
      def.lightAngle = wrapLightAngle((Math.atan2(vy, vx) * 180) / Math.PI - o.angle);
      def.lightPitch = dist <= minAimDist() ? 90 : Math.round((Math.atan2(H, dist) * 180) / Math.PI);
    }
    Object.assign(def, normalizeLightPostDef(def));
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
    list().push(normalizeLightPostDef({ ...tool.defaults, x: wx, y: wy }));
    pushUndo(before);
    tool.selected = list().length - 1;
    changed(false);
    syncPanel();
    render2D();
    showToast(`Placed light post #${tool.selected + 1}`, 1200);
  }

  function deletePost(idx) {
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
    showToast(`Deleted light post #${idx + 1}`, 1200);
  }

  function duplicateSelected() {
    const def = selectedDef();
    if (!def) return;
    const before = captureSnapshot(['mapDef']);
    // Offset sideways so a row of lamps along a road is quick to build
    const h = (Number(def.angle) || 0) * DEG;
    const gap = 40;
    list().push(normalizeLightPostDef({ ...def, x: def.x - Math.sin(h) * gap, y: def.y + Math.cos(h) * gap }));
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
    def.angle = snapLightPostAngle((Number(def.angle) || 0) + steps * LIGHT_POST_ANGLE_SNAP_DEG);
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
        deletePost(tool.selected);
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
  // 2D overlay: light pool on the ground, post (base -> top), lamp image at the top
  // -------------------------------------------------------------------------
  function drawOverlay(ctx, active) {
    const layer = state.layers.lightPosts;
    if (!state.mapDef || !layer || !layer.visible) return;
    const arr = list();
    if (!arr.length) return;
    const invZ = 1 / zoomOf();
    ctx.save();
    ctx.globalAlpha = layer.opacity;
    const posts = arr.map((d) => runtimeOf(normalizeLightPostDef(d)));

    // Pools first so posts and handles stay on top
    for (let i = 0; i < posts.length; i++) {
      const post = posts[i];
      const g = lightPoolGeometry(post);
      const isSel = active && i === tool.selected;
      const strength = clamp(post.lightStrength / 1.5, 0.15, 1);
      ctx.save();
      ctx.translate(g.cx, g.cy);
      ctx.rotate(post.lightYaw);
      ctx.beginPath();
      ctx.ellipse(0, 0, g.a, g.b, 0, 0, Math.PI * 2);
      const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, Math.max(g.a, g.b));
      grad.addColorStop(0, `rgba(255, 214, 130, ${(0.38 * strength).toFixed(3)})`);
      grad.addColorStop(1, 'rgba(255, 214, 130, 0.04)');
      ctx.fillStyle = grad;
      ctx.fill();
      ctx.lineWidth = (isSel ? 1.6 : 0.9) * invZ;
      ctx.setLineDash(post.nightOnly ? [4 * invZ, 3 * invZ] : []);
      ctx.strokeStyle = isSel ? 'rgba(255, 225, 77, 0.95)' : 'rgba(255, 200, 90, 0.6)';
      ctx.stroke();
      ctx.restore();
    }

    for (let i = 0; i < posts.length; i++) {
      const post = posts[i];
      const isSel = active && i === tool.selected;
      // Lamp panel seen from above: the image squashed by its pitch, outline, and a tick on the
      // side it faces
      const entry = getLightImage(post.image);
      const panel = lampPanelGeometry(post, lampHeadAspect(entry));
      const [tl, tr, bl, br] = panel.corners;
      if (entry && entry.loaded && entry.image) {
        const img = entry.image;
        const iw = img.naturalWidth || img.width;
        const ih = img.naturalHeight || img.height;
        // A tipped panel's real top edge leans toward the heading, which from above puts the lit
        // (bottom) edge of the image behind and mirrored. Draw it from the bottom edge instead so
        // the lit side points along the heading, unmirrored.
        ctx.save();
        ctx.transform((br.x - bl.x) / iw, (br.y - bl.y) / iw, (tl.x - bl.x) / ih, (tl.y - bl.y) / ih, bl.x, bl.y);
        ctx.imageSmoothingEnabled = true;
        ctx.drawImage(img, 0, 0);
        ctx.restore();
      }
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(tl.x, tl.y);
      ctx.lineTo(tr.x, tr.y);
      ctx.lineTo(br.x, br.y);
      ctx.lineTo(bl.x, bl.y);
      ctx.closePath();
      ctx.lineWidth = (isSel ? 2 : 1.4) * invZ;
      ctx.strokeStyle = isSel ? '#ffe14d' : '#ffd98a';
      ctx.stroke();
      const tick = Math.max(lampHeadSize(post) * 0.6, 8 * invZ) * Math.max(0.35, Math.cos(post.imagePitch * DEG));
      ctx.beginPath();
      ctx.moveTo(panel.cx, panel.cy);
      ctx.lineTo(panel.cx + Math.cos(post.heading) * tick, panel.cy + Math.sin(post.heading) * tick);
      ctx.stroke();

      // Post (a dot from above)
      ctx.beginPath();
      ctx.arc(post.x, post.y, Math.max(LIGHT_POST_RADIUS * 1.6, 2.6 * invZ), 0, Math.PI * 2);
      ctx.fillStyle = '#8a9099';
      ctx.fill();
      ctx.lineWidth = (isSel ? 2 : 1) * invZ;
      ctx.strokeStyle = isSel ? '#ffe14d' : '#2a2e36';
      ctx.stroke();

      if (isSel) {
        const n = normalizeLightPostDef(arr[i]);
        // Turn handle (tail) with a line to the base
        const r = rotateHandle(n);
        ctx.strokeStyle = '#ffe14d';
        ctx.lineWidth = 1.4 * invZ;
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.moveTo(post.x, post.y);
        ctx.lineTo(r.x, r.y);
        ctx.stroke();
        ctx.fillStyle = '#ffe14d';
        const s = 4.5 * invZ;
        ctx.fillRect(r.x - s, r.y - s, s * 2, s * 2);
        // Aim handle with the beam's centre ray
        const a = aimHandle(post);
        ctx.strokeStyle = 'rgba(255, 170, 60, 0.95)';
        ctx.setLineDash([3 * invZ, 2 * invZ]);
        ctx.beginPath();
        ctx.moveTo(post.topX, post.topY);
        ctx.lineTo(a.x, a.y);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.arc(a.x, a.y, 4.5 * invZ, 0, Math.PI * 2);
        ctx.fillStyle = '#ffaa3c';
        ctx.fill();
        ctx.font = `bold ${11 * invZ}px sans-serif`;
        ctx.fillStyle = '#ffe14d';
        ctx.fillText(`${n.angle}° • pitch ${n.imagePitch}° • ${n.height}u`, r.x + 7 * invZ, r.y - 5 * invZ);
        ctx.fillStyle = '#ffcf7a';
        ctx.fillText(`light ${n.lightAngle}° / ${n.lightPitch}° down`, a.x + 7 * invZ, a.y + 15 * invZ);
      }
    }
    ctx.restore();
  }

  // -------------------------------------------------------------------------
  // Panel
  // -------------------------------------------------------------------------
  function currentProps() {
    const def = selectedDef();
    return def ? normalizeLightPostDef(def) : normalizeLightPostDef({ ...tool.defaults, x: 0, y: 0 });
  }

  // Preview: side view of the post (heading to the right) with the beam cone and lamp image
  function drawPreview() {
    const cv = $('lpost-preview');
    if (!cv || cv.offsetParent === null) return;
    const ctx = cv.getContext('2d');
    const W = cv.width;
    const Hc = cv.height;
    ctx.clearRect(0, 0, W, Hc);
    const props = currentProps();
    const post = runtimeOf({ ...props, x: 0, y: 0, angle: 0 });
    const H = post.topZ;
    const g = lightPoolGeometry(post);
    // The beam is drawn in its own vertical plane, folded onto the post's facing plane
    const facing = Math.cos(props.lightAngle * DEG) >= 0 ? 1 : -1;
    const c = Math.hypot(g.cx - post.topX, g.cy - post.topY);
    const near = c - g.a;
    const far = c + g.a;
    const head = lampHeadSize(post);
    const minX = Math.min(-head * 0.5, near * facing, far * facing);
    const maxX = Math.max(head * 0.5, near * facing, far * facing);
    const scale = Math.min((Hc - 12) / (H + head * 0.5), (W - 16) / Math.max(10, maxX - minX));
    const ox = 8 - minX * scale;
    const gy = Hc - 6;
    const toX = (x) => ox + x * scale;
    const toY = (z) => gy - z * scale;

    // Beam cone and its footprint
    const tx = toX(0);
    const ty = toY(H);
    ctx.fillStyle = props.nightOnly ? 'rgba(255, 210, 120, 0.22)' : 'rgba(255, 210, 120, 0.32)';
    ctx.beginPath();
    ctx.moveTo(tx, ty);
    ctx.lineTo(toX(near * facing), gy);
    ctx.lineTo(toX(far * facing), gy);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 190, 80, 0.9)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(toX(near * facing), gy);
    ctx.lineTo(toX(far * facing), gy);
    ctx.stroke();
    // Ground
    ctx.strokeStyle = 'rgba(160, 170, 185, 0.6)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, gy + 0.5);
    ctx.lineTo(W, gy + 0.5);
    ctx.stroke();
    // Post
    ctx.strokeStyle = '#8a9099';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(toX(0), gy);
    ctx.lineTo(tx, ty);
    ctx.stroke();
    // Lamp panel edge-on (it faces right, tipped down by its pitch); the lit face in warm yellow
    const entry = getLightImage(props.image);
    const panel = lampPanelGeometry(post, lampHeadAspect(entry));
    const [tl, , bl] = panel.corners;
    const ax = toX(tl.x);
    const ay = toY(tl.z);
    const bx = toX(bl.x);
    const by = toY(bl.z);
    const len = Math.hypot(bx - ax, by - ay);
    const minLen = 6;
    const grow = len < minLen ? (minLen - len) / 2 / Math.max(1e-6, len) : 0;
    const pax = ax - (bx - ax) * grow;
    const pay = ay - (by - ay) * grow;
    const pbx = bx + (bx - ax) * grow;
    const pby = by + (by - ay) * grow;
    ctx.lineCap = 'butt';
    ctx.strokeStyle = '#3a3f46';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(pax, pay);
    ctx.lineTo(pbx, pby);
    ctx.stroke();
    const nx = panel.nx * 1.6;
    const ny = -panel.nz * 1.6;
    ctx.strokeStyle = '#ffe7a8';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(pax + nx, pay + ny);
    ctx.lineTo(pbx + nx, pby + ny);
    ctx.stroke();
    // Front view of the image in the corner
    const thumbH = 26;
    const thumbW = Math.min(44, thumbH / lampHeadAspect(entry));
    if (entry && entry.loaded && entry.image) {
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(entry.image, W - thumbW - 4, 4, thumbW, thumbW * lampHeadAspect(entry));
    }
  }

  function ensureImageOption(name) {
    if (!name || tool.images.includes(name)) return;
    tool.images.push(name);
    tool.images.sort((a, b) => a.localeCompare(b));
    fillImageSelect();
  }

  function fillImageSelect() {
    const sel = $('lpost-image');
    if (!sel) return;
    const names = tool.images.length ? tool.images : [LIGHT_POST_DEFAULTS.image];
    sel.innerHTML = '';
    for (const n of names) {
      const opt = document.createElement('option');
      opt.value = n;
      opt.textContent = n;
      sel.appendChild(opt);
    }
  }

  /** Range + number readout pairs: [input id, readout id, field]. */
  const SLIDERS = [
    ['lpost-angle', 'lpost-angle-val', 'angle'],
    ['lpost-image-pitch', 'lpost-image-pitch-val', 'imagePitch'],
    ['lpost-light-angle', 'lpost-light-angle-val', 'lightAngle'],
    ['lpost-light-pitch', 'lpost-light-pitch-val', 'lightPitch'],
    ['lpost-light-area', 'lpost-light-area-val', 'lightArea'],
    ['lpost-light-strength', 'lpost-light-strength-val', 'lightStrength'],
  ];

  function syncPanel() {
    const def = selectedDef();
    const props = currentProps();
    ensureImageOption(props.image);
    const label = $('lpost-props-label');
    if (label) label.textContent = def ? `Light Post #${tool.selected + 1}` : 'New Light Post Settings';
    const img = $('lpost-image');
    if (img) img.value = props.image;
    const h = $('lpost-height');
    if (h && document.activeElement !== h) h.value = String(props.height);
    for (const [inputId, valId, field] of SLIDERS) {
      const input = $(inputId);
      if (input && document.activeElement !== input) input.value = String(props[field]);
      const val = $(valId);
      if (val) val.textContent = field === 'lightStrength' ? props[field].toFixed(2) : String(props[field]);
    }
    const night = $('lpost-night-only');
    if (night) night.checked = props.nightOnly;
    const actions = $('lpost-selected-actions');
    if (actions) actions.classList.toggle('hidden', !def);
    const info = $('lpost-info');
    if (info) {
      const n = list().length;
      const count = `${n} light post${n === 1 ? '' : 's'} on this map`;
      if (def) {
        const g = lightPoolGeometry(runtimeOf(props));
        info.textContent = `${props.image} at (${Math.round(props.x)}, ${Math.round(props.y)}), pool ${Math.round(g.a * 2)} x ${Math.round(g.b * 2)} • ${count}`;
      } else {
        info.textContent = `${count}. Choose "Place New" and click the map.`;
      }
    }
    drawPreview();
  }

  /** Apply a property to the selection (undoable) or to the new-post defaults. */
  function applyProp(mutate, throttled = false) {
    const def = selectedDef();
    if (!def) {
      const d = { ...tool.defaults };
      mutate(d);
      tool.defaults = pickProps(normalizeLightPostDef({ ...d, x: 0, y: 0 }));
      syncPanel();
      return;
    }
    if (!tool.propBefore) tool.propBefore = captureSnapshot(['mapDef']);
    mutate(def);
    Object.assign(def, normalizeLightPostDef(def));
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
    // Lamp heads are small on screen: cap very large images at 256px
    const maxDim = 256;
    const scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(img.naturalWidth * scale));
    c.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const cx = c.getContext('2d');
    cx.imageSmoothingEnabled = scale < 1;
    cx.drawImage(img, 0, 0, c.width, c.height);
    const data = c.toDataURL('image/png');

    const post = async (overwrite) => {
      const res = await fetch('/api/light-images', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: file.name, data, overwrite }),
      });
      return { res, body: await res.json().catch(() => ({})) };
    };
    let { res, body } = await post(false);
    if (res.status === 409) {
      if (!window.confirm(`${body.fileName} already exists in public/assets/lights/. Replace it?`)) return null;
      ({ res, body } = await post(true));
    }
    if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
    invalidateLightImage(body.fileName);
    await loadImageList();
    onLightPostsChanged(false);
    return body.fileName;
  }

  async function loadImageList() {
    try {
      const res = await fetch('/api/light-images');
      const data = await res.json();
      tool.images = Array.isArray(data.files) ? data.files : [];
    } catch {
      tool.images = [];
    }
    fillImageSelect();
    syncPanel();
  }

  // Redraw the 2D view and preview when lamp images finish loading
  function tick() {
    if (state.mode === 'props') {
      const v = getLightImageVersion();
      if (v !== tool.lastImageVersion) {
        tool.lastImageVersion = v;
        drawPreview();
        render2D();
      }
    }
    requestAnimationFrame(tick);
  }

  function bindPanel() {
    const img = $('lpost-image');
    if (img) img.addEventListener('change', () => applyProp((d) => { d.image = img.value; }));
    const h = $('lpost-height');
    if (h) {
      h.min = String(LIGHT_POST_MIN_HEIGHT);
      h.max = String(LIGHT_POST_MAX_HEIGHT);
      h.addEventListener('input', () => {
        const v = Number(h.value);
        if (Number.isFinite(v) && v >= LIGHT_POST_MIN_HEIGHT && v <= LIGHT_POST_MAX_HEIGHT) {
          applyProp((d) => { d.height = v; }, true);
        }
      });
      h.addEventListener('change', () => applyProp((d) => { d.height = Number(h.value); }));
    }
    const ranges = {
      'lpost-image-pitch': [0, LIGHT_POST_MAX_IMAGE_PITCH],
      'lpost-light-area': [LIGHT_POST_MIN_AREA, LIGHT_POST_MAX_AREA],
      'lpost-light-strength': [0, LIGHT_POST_MAX_STRENGTH],
    };
    for (const [inputId, , field] of SLIDERS) {
      const input = $(inputId);
      if (!input) continue;
      if (ranges[inputId]) {
        input.min = String(ranges[inputId][0]);
        input.max = String(ranges[inputId][1]);
      }
      input.addEventListener('input', () => applyProp((d) => { d[field] = Number(input.value) || 0; }, true));
      input.addEventListener('change', () => applyProp((d) => { d[field] = Number(input.value) || 0; }));
    }
    const night = $('lpost-night-only');
    if (night) night.addEventListener('change', () => applyProp((d) => { d.nightOnly = night.checked; }));
    $('btn-lpost-duplicate')?.addEventListener('click', duplicateSelected);
    $('btn-lpost-deselect')?.addEventListener('click', () => setSelected(-1));
    $('btn-lpost-delete')?.addEventListener('click', () => deletePost(tool.selected));

    // Image upload: any image file -> PNG -> public/assets/lights/
    const fileInput = $('lpost-image-file');
    $('btn-lpost-upload')?.addEventListener('click', () => {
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
        showToast(`Lamp image '${fileName}' saved to public/assets/lights/`, 2400);
      } catch (err) {
        showToast(`Lamp image upload failed: ${err.message}`, 3600);
      }
    });

    fillImageSelect();
    syncPanel();
    requestAnimationFrame(tick);
  }

  /** Called after load / undo / redo replaced state.mapDef. */
  function onMapDefReplaced() {
    if (state.mapDef && Array.isArray(state.mapDef.lightPosts)) {
      state.mapDef.lightPosts = state.mapDef.lightPosts.map((d) => copyDoodadMeta(d, normalizeLightPostDef(d), 'lightPost'));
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
