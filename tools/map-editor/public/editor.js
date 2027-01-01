// Full Send Standalone Map Editor — Main Workspace Controller

import { SURFACE_TYPES, SURFACE_COLORS, SCENERY_TYPES, getBranchTerrainMix, buildTrackSpline } from '/shared/track-data.js';
import {
  SURFACE_PALETTE,
  SCENERY_PALETTE,
  classifySurfaceRGB,
  paintTextureDab,
  floodFillTexture,
  paintMudDab,
  paintSceneryDab,
  scatterOobScenery,
  renderActualSceneryOverlay,
  renderActualFloodOverlay,
  renderFinalPreviewCanvas,
  paintHeightDab,
  applyLinearHeightGradient,
  applyRadialHeightGradient,
  syncHeightFloatToImageData,
  renderHeightHeatmap,
  stampSplineToTrackLayers,
  stampPitStripToTrackLayers,
  getPointBank,
  SPLINE_BANK_MAX,
  gradeSplineHeights,
  dropUnpaintedWalls,
  verifyGradeCommit,
  getSplineGeometry,
  removeSplineWallHeights,
  ratioWallHeight,
  wallHeightWorld,
  WALL_HEIGHT_MAX,
  GRADE_SPS,
  sampleVisualTextureRGB,
  createChunkDirtyGrid,
  markAllChunksDirty,
  markChunksDirtyForRect,
  consumeDirtyChunkRects,
} from './brushes.js';
import { preloadPreviewImages } from './preview-props.js';
import { normalizeGrade, classifyWallSlope, computeControlBanks, CUT_DEPTH_MAX, CUT_TAPER_MAX } from './road-grade.js';
import { SplineEditor } from './spline-editor.js';
import { Viewport3D } from './viewport-3d.js';
import { decodeHeightValues, encodeHeightValues, heightEncodingOf, HEIGHT_ENCODINGS } from '/shared/height-codec.js';
import { heightLevelsOf } from './brushes.js';
import { createStructureTool } from './structure-tool.js';
import { createDummyCarTool } from './dummy-car-tool.js';
import { createFlagPoleTool } from './flag-pole-tool.js';
import { createLightPostTool } from './light-post-tool.js';
import { createSoundEmitterTool } from './sound-emitter-tool.js';
import { createPoiZoneTool } from './poi-zone-tool.js';
import { createPropsTool } from './props-tool.js';
import { bootChunkEditor } from './chunk-editor.js';
import { createGateTool } from './gate-tool.js';
import { createCameraTool } from './camera-tool.js';
import { createDoodadPanel } from './doodad-panel.js';
import { ensureMapDoodads } from '/shared/doodads.js';
import { createStudioPanel } from './studio-panel.js';
import { applyUiLayout, DEFAULT_UI_MODE, isUiMode, readStoredUiMode, storeUiMode, toolForUiMode } from './ui-modes.js';

const $ = (id) => document.getElementById(id);

function createOffscreen(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return { canvas: c, ctx: c.getContext('2d', { willReadFrequently: true }) };
}

function loadImg(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Failed to load ${url}`));
    img.src = url;
  });
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function showToast(msg, duration = 2600) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => el.classList.add('hidden'), duration);
}

// ---------------------------------------------------------------------------
// Global Editor State
// ---------------------------------------------------------------------------
const state = {
  source: 'game', // 'game' | 'custom' | 'chunk'
  fileTargets: {},
  cups: [],
  mapDef: null,
  dirty: false,

  width: 1024,
  height: 1024,

  mapCanvas: null,
  mapCtx: null,
  mapImageData: null,

  surfaceCanvas: null,
  surfaceCtx: null,
  surfaceImageData: null,

  heightCanvas: null,
  heightCtx: null,
  heightImageData: null,
  heightFloat: null,
  // Road grading: live preview session, per-spline restore records, edit generation of heights.
  gradeSession: null,
  gradeRecords: new Map(),
  gradeAnswers: new Map(),
  heightGen: 0,
  lastGradeStats: null,

  heightHeatCanvas: null,
  heightHeatCtx: null,
  heightHeatImageData: null,
  heightHeatChunks: null,

  mudCanvas: null,
  mudCtx: null,
  mudImageData: null,
  // Mud layer with flood water clipped to its real extent (shown outside Mud mode)
  floodViewCanvas: null,
  floodViewCtx: null,
  floodViewUsed: false,
  floodViewDirty: true,

  sceneryCanvas: null,
  sceneryCtx: null,
  sceneryImageData: null,

  actualSceneryCanvas: null,
  actualSceneryCtx: null,
  actualSceneryImageData: null,
  actualSceneryChunks: null,
  waterLevelMap: null,

  // Active mode & tool settings
  mode: 'track', // mapping modes plus structure, props, gates, cutcam, camera
  uiMode: DEFAULT_UI_MODE, // workspace mode: 'edit' | 'studio' | 'chunk' (ui-modes.js)
  toolByUiMode: {}, // the tool last used in each workspace mode
  weatherDoodadOpen: false,
  splineTarget: 'main', // 'main' | 'branch:<idx>'
  brushShape: 'circle', // 'circle' | 'square'
  brushAngleDeg: 0, // 0..90 degrees for square brush
  trackTool: 'brush', // 'brush' | 'fill'
  trackPaintTarget: 'paired', // 'paired' | 'surface' | 'visual'
  surfaceType: SURFACE_TYPES.PAVEMENT,
  trackRadius: 24,
  trackHardness: 0.85,

  heightTool: 'raise', // 'raise' | 'lower' | 'flatten' | 'plateau' | 'noise' | 'smooth' | 'linear' | 'radial'
  heightRadius: 36,
  heightStrength: 0.35,
  heightHardness: 0.50,
  heightPeakWidth: 0, // Raise/Lower: fraction of the radius at full strength
  heightNoiseScale: 18,
  noiseStrokeSeed: 0,
  plateauStrokeHeight: null, // sampled under cursor on mouse-down for Plateau strokes
  heightTarget: 12,
  gradStartH: 24,
  gradEndH: 10,
  gradStripWidth: 120,
  gradBlendMode: 'set',
  gradAutoSample: false,
  heightWallMask: 'all', // 'all' | 'lock_walls' | 'only_walls'
  heightVisMode: 'heatmap', // 'heatmap' | 'grayscale'

  mudTool: 'paint', // 'paint' | 'flood' | 'erase'
  mudRadius: 22,

  sceneryType: SCENERY_TYPES.STATIC_BOULDER,
  sceneryRadius: 6,

  // Layer visibility & opacity
  layers: {
    map: { visible: true, opacity: 1.0 },
    surface: { visible: false, opacity: 0.55 },
    height: { visible: false, opacity: 0.65 },
    mud: { visible: true, opacity: 0.85 },
    scenery: { visible: true, opacity: 1.0 },
    spline: { visible: true, opacity: 1.0 },
    structures: { visible: true, opacity: 0.9 },
    dummyCars: { visible: true, opacity: 1 },
    flagPoles: { visible: true, opacity: 1 },
    lightPosts: { visible: true, opacity: 1 },
    soundEmitters: { visible: true, opacity: 1 },
    poiZones: { visible: true, opacity: 1 },
    triggerGates: { visible: true, opacity: 1 },
    cameras: { visible: true, opacity: 1 },
    grid: { visible: false, opacity: 0.35 },
  },

  // 2D viewport camera
  view: {
    panX: 0,
    panY: 0,
    zoom: 0.7,
  },

  // Pointer & active interaction
  pointerWorld: { x: -1, y: -1, inside: false },
  spaceDown: false,
  panning: false,
  panStart: null,
  painting: false,
  lastPaintPos: null,
  gradDrag: null, // { ax, ay, bx, by }

  // Undo / Redo
  undoStack: [],
  redoStack: [],
  pendingSnapshot: null,
  last3DSyncTime: 0,
};

const splineEditor = new SplineEditor();
const canvas2D = $('canvas-2d');
const ctx2D = canvas2D.getContext('2d');
const viewport2DWrap = $('viewport-2d-wrap');

const viewport3D = new Viewport3D($('canvas-3d'), {
  onCameraMove: () => {
    render2D();
  },
  onStatusChange: (cam, backend) => {
    const deg = Math.round(((cam.angle * 180) / Math.PI + 360) % 360);
    $('vp3d-coords').textContent = `X:${Math.round(cam.x)} Y:${Math.round(cam.y)} Z:${cam.z.toFixed(1)} Yaw:${deg}° (${backend})`;
  },
});

let lastStructure3DSync = 0;
const structureTool = createStructureTool({
  state,
  captureSnapshot,
  pushUndo,
  render2D,
  showToast,
  onStructuresChanged: (throttled) => {
    const now = performance.now();
    if (throttled && now - lastStructure3DSync < 50) return;
    lastStructure3DSync = now;
    viewport3D.updateStructures(state.mapDef);
    updateStatusSource();
  },
});

let lastDummyCar3DSync = 0;
const dummyCarTool = createDummyCarTool({
  state,
  captureSnapshot,
  pushUndo,
  render2D,
  showToast,
  getAssets: () => viewport3D.assets,
  onDummyCarsChanged: (throttled) => {
    const now = performance.now();
    if (throttled && now - lastDummyCar3DSync < 50) return;
    lastDummyCar3DSync = now;
    viewport3D.updateDummyCars(state.mapDef);
    updateStatusSource();
  },
});
viewport3D.onCarSheetsLoaded = () => dummyCarTool.syncPanel();

let lastFlagPole3DSync = 0;
const flagPoleTool = createFlagPoleTool({
  state,
  captureSnapshot,
  pushUndo,
  render2D,
  showToast,
  onFlagPolesChanged: (throttled) => {
    const now = performance.now();
    if (throttled && now - lastFlagPole3DSync < 50) return;
    lastFlagPole3DSync = now;
    viewport3D.updateFlagPoles(state.mapDef);
    updateStatusSource();
  },
});

let lastLightPost3DSync = 0;
const lightPostTool = createLightPostTool({
  state,
  captureSnapshot,
  pushUndo,
  render2D,
  showToast,
  onLightPostsChanged: (throttled) => {
    const now = performance.now();
    if (throttled && now - lastLightPost3DSync < 50) return;
    lastLightPost3DSync = now;
    viewport3D.updateLightPosts(state.mapDef);
    updateStatusSource();
  },
});

const soundEmitterTool = createSoundEmitterTool({
  state,
  captureSnapshot,
  pushUndo,
  render2D,
  showToast,
  onSoundEmittersChanged: () => updateStatusSource(),
});

const poiZoneTool = createPoiZoneTool({
  state,
  captureSnapshot,
  pushUndo,
  render2D,
  showToast,
  onPoiZonesChanged: () => updateStatusSource(),
});

const propsTool = createPropsTool({
  state,
  render2D,
  tools: {
    flagpole: flagPoleTool,
    lightpost: lightPostTool,
    dummycar: dummyCarTool,
    soundemitter: soundEmitterTool,
    poizone: poiZoneTool,
  },
  showLayer: (key) => setLayerVis(key, true),
});

const gateTool = createGateTool({
  state,
  captureSnapshot,
  pushUndo,
  render2D,
  showToast,
});

const cameraTool = createCameraTool({
  state,
  captureSnapshot,
  pushUndo,
  render2D,
  showToast,
  viewport3D,
  onChanged: () => doodadPanel.render(),
});

const doodadPanel = createDoodadPanel({
  state,
  captureSnapshot,
  pushUndo,
  getTargets: currentDoodadTargets,
});

// The prop lists on a map def, and the tool that owns each one's selection
const PROP_TOOLS = {
  structures: { kind: 'structure', tool: structureTool, selected: () => structureTool.tool.selected },
  flagPoles: { kind: 'flagpole', tool: flagPoleTool, selected: () => flagPoleTool.selected },
  lightPosts: { kind: 'lightpost', tool: lightPostTool, selected: () => lightPostTool.selected },
  dummyCars: { kind: 'dummycar', tool: dummyCarTool, selected: () => dummyCarTool.selected },
  soundEmitters: { kind: 'soundemitter', tool: soundEmitterTool, selected: () => soundEmitterTool.selected },
  poiZones: { kind: 'poizone', tool: poiZoneTool, selected: () => poiZoneTool.selected },
};

const studioPanel = createStudioPanel({
  state,
  selectedIndex(kind) {
    if (kind === 'gate') return state.mode === 'gates' ? gateTool.selected : -1;
    if (kind === 'camera') return state.mode === 'cutcam' ? cameraTool.selected : -1;
    if (state.mode !== (kind === 'structure' ? 'structure' : 'props')) return -1;
    return Object.values(PROP_TOOLS).find((p) => p.kind === kind).selected();
  },
  onPick(kind, idx) {
    if (kind === 'gate') {
      setMode('gates');
      gateTool.setToolMode('select');
      gateTool.select(idx);
      bringIntoView(state.mapDef.triggerGates[idx].points);
    } else if (kind === 'camera') {
      setMode('cutcam');
      cameraTool.select(idx);
      bringIntoView([state.mapDef.cameras[idx]]);
    } else {
      const [key, entry] = Object.entries(PROP_TOOLS).find(([, p]) => p.kind === kind);
      setMode(kind === 'structure' ? 'structure' : 'props');
      if (kind === 'structure') entry.tool.select(idx);
      else propsTool.selectItem(kind, idx);
      bringIntoView([state.mapDef[key][idx]]);
    }
    doodadPanel.render();
    render2D();
  },
  onNewGate() {
    if (!state.mapDef) return;
    setMode('gates');
    gateTool.select(-1);
    gateTool.setToolMode('place');
    showToast('Click the corners of the gate, then press Enter', 2600);
  },
});

/** Pan the 2D view to a point set unless its centre is already on screen. */
function bringIntoView(points) {
  const x = points.reduce((s, p) => s + p.x, 0) / points.length;
  const y = points.reduce((s, p) => s + p.y, 0) / points.length;
  const rect = viewport2DWrap.getBoundingClientRect();
  const sx = x * state.view.zoom + state.view.panX;
  const sy = y * state.view.zoom + state.view.panY;
  if (sx >= 0 && sy >= 0 && sx <= rect.width && sy <= rect.height) return;
  state.view.panX = rect.width * 0.5 - x * state.view.zoom;
  state.view.panY = rect.height * 0.5 - y * state.view.zoom;
}

let chunkEditor = null; // set at the end of this file, once the API it uses exists

function currentDoodadTargets() {
  if (!state.mapDef) return [];
  const out = [];
  if (state.weatherDoodadOpen) {
    out.push({ kind: 'weather', item: state.mapDef.weatherController });
  }
  if (state.mode === 'cutcam') {
    const cam = cameraTool.getSelected();
    if (cam) out.push({ kind: 'camera', item: cam });
  }
  if (state.mode === 'props') {
    if (lightPostTool.selected >= 0) {
      out.push({ kind: 'lightPost', item: state.mapDef.lightPosts[lightPostTool.selected] });
    } else if (soundEmitterTool.selected >= 0) {
      out.push({ kind: 'soundEmitter', item: state.mapDef.soundEmitters[soundEmitterTool.selected] });
    } else if (flagPoleTool.selected >= 0) {
      out.push({ kind: 'flagPole', item: state.mapDef.flagPoles[flagPoleTool.selected] });
    } else if (dummyCarTool.selected >= 0) {
      out.push({ kind: 'dummyCar', item: state.mapDef.dummyCars[dummyCarTool.selected] });
    } else if (poiZoneTool.selected >= 0) {
      out.push({ kind: 'poiZone', item: state.mapDef.poiZones[poiZoneTool.selected] });
    }
  }
  if (state.mode === 'structure' && structureTool.tool && structureTool.tool.selected >= 0) {
    out.push({ kind: 'structure', item: state.mapDef.structures[structureTool.tool.selected] });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Buffer Initialization & Undo/Redo Snapshots
// ---------------------------------------------------------------------------
function allocateBuffers(w, h) {
  state.width = w;
  state.height = h;

  const m = createOffscreen(w, h);
  state.mapCanvas = m.canvas;
  state.mapCtx = m.ctx;
  state.mapImageData = m.ctx.createImageData(w, h);

  const s = createOffscreen(w, h);
  state.surfaceCanvas = s.canvas;
  state.surfaceCtx = s.ctx;
  state.surfaceImageData = s.ctx.createImageData(w, h);

  const hg = createOffscreen(w, h);
  state.heightCanvas = hg.canvas;
  state.heightCtx = hg.ctx;
  state.heightImageData = hg.ctx.createImageData(w, h);
  state.heightFloat = new Float32Array(w * h);

  const hh = createOffscreen(w, h);
  state.heightHeatCanvas = hh.canvas;
  state.heightHeatCtx = hh.ctx;
  state.heightHeatImageData = hh.ctx.createImageData(w, h);
  state.heightHeatChunks = createChunkDirtyGrid(w, h);
  markAllChunksDirty(state.heightHeatChunks);

  const md = createOffscreen(w, h);
  state.mudCanvas = md.canvas;
  state.mudCtx = md.ctx;
  state.mudImageData = md.ctx.createImageData(w, h);

  const fv = createOffscreen(w, h);
  state.floodViewCanvas = fv.canvas;
  state.floodViewCtx = fv.ctx;
  state.floodViewUsed = false;
  state.floodViewDirty = true;

  const sc = createOffscreen(w, h);
  state.sceneryCanvas = sc.canvas;
  state.sceneryCtx = sc.ctx;
  state.sceneryImageData = sc.ctx.createImageData(w, h);

  const asc = createOffscreen(w, h);
  state.actualSceneryCanvas = asc.canvas;
  state.actualSceneryCtx = asc.ctx;
  state.actualSceneryImageData = asc.ctx.createImageData(w, h);
  state.actualSceneryChunks = createChunkDirtyGrid(w, h);
  markAllChunksDirty(state.actualSceneryChunks);
  state.waterLevelMap = new Float32Array(w * h);
  state.waterLevelMap.fill(-1);
}

function markDerivedLayersDirty(rect = null) {
  state.floodViewDirty = true;
  markChunksDirtyForRect(state.heightHeatChunks, rect, state.width, state.height);
  markChunksDirtyForRect(state.actualSceneryChunks, rect, state.width, state.height);
}

function flushImageDataRect(ctx, imageData, rect) {
  if (!rect) {
    ctx.putImageData(imageData, 0, 0);
    return;
  }
  const x = rect.x0;
  const y = rect.y0;
  const rw = rect.x1 - rect.x0 + 1;
  const rh = rect.y1 - rect.y0 + 1;
  if (rw <= 0 || rh <= 0) return;
  ctx.putImageData(imageData, 0, 0, x, y, rw, rh);
}

function flushAllImageDataToCanvases() {
  state.mapCtx.putImageData(state.mapImageData, 0, 0);
  state.surfaceCtx.putImageData(state.surfaceImageData, 0, 0);
  state.heightCtx.putImageData(state.heightImageData, 0, 0);
  state.mudCtx.putImageData(state.mudImageData, 0, 0);
  state.sceneryCtx.putImageData(state.sceneryImageData, 0, 0);
  markDerivedLayersDirty(null);
}

function flushDirtyRect(layerKeys, rect) {
  if (!rect) return;
  const x = rect.x0;
  const y = rect.y0;
  const rw = rect.x1 - rect.x0 + 1;
  const rh = rect.y1 - rect.y0 + 1;
  if (rw <= 0 || rh <= 0) return;

  if (layerKeys.some((k) => k === 'mud' || k === 'height' || k === 'scenery')) state.floodViewDirty = true;
  for (const key of layerKeys) {
    if (key === 'map') state.mapCtx.putImageData(state.mapImageData, 0, 0, x, y, rw, rh);
    else if (key === 'surface') state.surfaceCtx.putImageData(state.surfaceImageData, 0, 0, x, y, rw, rh);
    else if (key === 'height') {
      state.heightCtx.putImageData(state.heightImageData, 0, 0, x, y, rw, rh);
      markChunksDirtyForRect(state.heightHeatChunks, rect, state.width, state.height);
      markChunksDirtyForRect(state.actualSceneryChunks, rect, state.width, state.height);
    } else if (key === 'mud') state.mudCtx.putImageData(state.mudImageData, 0, 0, x, y, rw, rh);
    else if (key === 'scenery') {
      state.sceneryCtx.putImageData(state.sceneryImageData, 0, 0, x, y, rw, rh);
      markChunksDirtyForRect(state.actualSceneryChunks, rect, state.width, state.height);
    }
  }
}

function captureSnapshot(layersToSave) {
  const snap = { layers: {} };
  for (const key of layersToSave) {
    if (key === 'map') snap.layers.map = new Uint8ClampedArray(state.mapImageData.data);
    else if (key === 'surface') snap.layers.surface = new Uint8ClampedArray(state.surfaceImageData.data);
    else if (key === 'height') snap.layers.height = new Float32Array(state.heightFloat);
    else if (key === 'mud') snap.layers.mud = new Uint8ClampedArray(state.mudImageData.data);
    else if (key === 'scenery') snap.layers.scenery = new Uint8ClampedArray(state.sceneryImageData.data);
    else if (key === 'mapDef') snap.layers.mapDef = structuredClone(state.mapDef);
  }
  return snap;
}

function restoreSnapshot(snap) {
  state.floodViewDirty = true;
  const keys = Object.keys(snap.layers);
  for (const key of keys) {
    if (key === 'map') {
      state.mapImageData.data.set(snap.layers.map);
      state.mapCtx.putImageData(state.mapImageData, 0, 0);
    } else if (key === 'surface') {
      state.surfaceImageData.data.set(snap.layers.surface);
      state.surfaceCtx.putImageData(state.surfaceImageData, 0, 0);
    } else if (key === 'height') {
      state.heightGen++;
      state.heightFloat.set(snap.layers.height);
      syncHeightFloatToImageData(state, 0, 0, state.width - 1, state.height - 1);
      state.heightCtx.putImageData(state.heightImageData, 0, 0);
      markDerivedLayersDirty(null);
    } else if (key === 'mud') {
      state.mudImageData.data.set(snap.layers.mud);
      state.mudCtx.putImageData(state.mudImageData, 0, 0);
    } else if (key === 'scenery') {
      state.sceneryImageData.data.set(snap.layers.scenery);
      state.sceneryCtx.putImageData(state.sceneryImageData, 0, 0);
      markChunksDirtyForRect(state.actualSceneryChunks, null, state.width, state.height);
    } else if (key === 'mapDef') {
      state.mapDef = structuredClone(snap.layers.mapDef);
      populateInspector();
    }
  }
  chunkEditor?.commit(keys);
  sync3D(true);
  render2D();
}

/** Chunk grids are up to nine times a map, so their undo history is capped by size too. */
const CHUNK_UNDO_BYTES = 768 * 1024 * 1024;

function undoBytes(entry) {
  return [entry.before, entry.after].reduce(
    (n, snap) => n + Object.values(snap.layers).reduce((m, l) => m + (l.byteLength || 0), 0), 0);
}

function pushUndo(beforeSnap) {
  if (!beforeSnap) return;
  const keys = Object.keys(beforeSnap.layers);
  chunkEditor?.commit(keys);
  const afterSnap = captureSnapshot(keys);
  if (keys.includes('height')) state.heightGen++;
  state.undoStack.push({ before: beforeSnap, after: afterSnap });
  if (state.undoStack.length > 24) state.undoStack.shift();
  if (state.uiMode === 'chunk') {
    let bytes = state.undoStack.reduce((n, entry) => n + undoBytes(entry), 0);
    while (bytes > CHUNK_UNDO_BYTES && state.undoStack.length > 1) bytes -= undoBytes(state.undoStack.shift());
  }
  state.redoStack.length = 0;
  state.dirty = true;
  updateStatusSource();
  studioPanel.sync();
}

function doUndo() {
  if (!state.undoStack.length) return;
  cancelGradeSession();
  const entry = state.undoStack.pop();
  state.redoStack.push(entry);
  restoreSnapshot(entry.before);
  scheduleGradePreview();
  showToast('Undid last action', 1200);
}

function doRedo() {
  if (!state.redoStack.length) return;
  cancelGradeSession();
  const entry = state.redoStack.pop();
  state.undoStack.push(entry);
  restoreSnapshot(entry.after);
  scheduleGradePreview();
  showToast('Redid action', 1200);
}

function sync3D(rebuildScenery = false) {
  viewport3D.syncFromEditorState(state, { rebuildScenery });
}

function sync3DThrottled(rebuildScenery = false) {
  const now = performance.now();
  if (now - state.last3DSyncTime > 120) {
    state.last3DSyncTime = now;
    sync3D(rebuildScenery);
  }
}

// ---------------------------------------------------------------------------
// 2D Viewport Coordinate Transforms & Rendering
// ---------------------------------------------------------------------------
function resize2DCanvas() {
  const rect = viewport2DWrap.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  canvas2D.width = Math.max(1, Math.floor(rect.width * dpr));
  canvas2D.height = Math.max(1, Math.floor(rect.height * dpr));
  render2D();
}

function fit2DView() {
  const rect = viewport2DWrap.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const pad = 28;
  const scale = Math.min(
    (rect.width - pad * 2) / state.width,
    (rect.height - pad * 2) / state.height
  );
  state.view.zoom = clamp(scale, 0.05, 4.0);
  state.view.panX = (rect.width - state.width * state.view.zoom) * 0.5;
  state.view.panY = (rect.height - state.height * state.view.zoom) * 0.5;
  $('status-zoom').textContent = `Zoom: ${Math.round(state.view.zoom * 100)}%`;
  render2D();
}

function screenToWorld(clientX, clientY) {
  const rect = canvas2D.getBoundingClientRect();
  const sx = clientX - rect.left;
  const sy = clientY - rect.top;
  return {
    x: (sx - state.view.panX) / state.view.zoom,
    y: (sy - state.view.panY) / state.view.zoom,
  };
}

function render2D() {
  if (!state.mapCanvas) return;
  const dpr = window.devicePixelRatio || 1;
  const cw = canvas2D.width;
  const ch = canvas2D.height;

  ctx2D.save();
  ctx2D.setTransform(1, 0, 0, 1, 0, 0);
  ctx2D.clearRect(0, 0, cw, ch);

  ctx2D.setTransform(
    state.view.zoom * dpr,
    0,
    0,
    state.view.zoom * dpr,
    state.view.panX * dpr,
    state.view.panY * dpr
  );
  ctx2D.imageSmoothingEnabled = state.view.zoom < 1.5;

  // Map border backdrop
  ctx2D.fillStyle = '#04060b';
  ctx2D.fillRect(0, 0, state.width, state.height);

  // 1. Visual Map
  if (state.layers.map.visible && state.layers.map.opacity > 0) {
    ctx2D.globalAlpha = state.layers.map.opacity;
    ctx2D.drawImage(state.mapCanvas, 0, 0);
  }

  // 2. Surface Codes
  if (state.layers.surface.visible && state.layers.surface.opacity > 0) {
    ctx2D.globalAlpha = state.layers.surface.opacity;
    ctx2D.drawImage(state.surfaceCanvas, 0, 0);
  }

  // 3. Heightmap
  if (state.layers.height.visible && state.layers.height.opacity > 0) {
    ctx2D.globalAlpha = state.layers.height.opacity;
    if (state.heightVisMode === 'heatmap') {
      const heatRects = consumeDirtyChunkRects(state.heightHeatChunks, state.width, state.height);
      if (heatRects.length) {
        // Contours sample +1x/+1y neighbors; expand so shared chunk edges stay correct.
        const padded = heatRects.map((r) => ({
          x0: Math.max(0, r.x0 - 1),
          y0: Math.max(0, r.y0 - 1),
          x1: Math.min(state.width - 1, r.x1 + 1),
          y1: Math.min(state.height - 1, r.y1 + 1),
        }));
        renderHeightHeatmap(state, state.heightHeatImageData, true, padded);
        for (const r of padded) flushImageDataRect(state.heightHeatCtx, state.heightHeatImageData, r);
      }
      ctx2D.drawImage(state.heightHeatCanvas, 0, 0);
    } else {
      ctx2D.drawImage(state.heightCanvas, 0, 0);
    }
  }

  // 4. Mud Overlay (raw paint in Mud mode; flood water clipped to its real extent in all other modes)
  if (state.layers.mud.visible && state.layers.mud.opacity > 0) {
    ctx2D.globalAlpha = state.layers.mud.opacity;
    if (state.mode !== 'mud' && state.floodViewDirty && !state.painting) {
      const view = renderActualFloodOverlay(state);
      if (view) state.floodViewCtx.putImageData(view, 0, 0);
      state.floodViewUsed = Boolean(view);
      state.floodViewDirty = false;
    }
    const floodView = state.mode !== 'mud' && state.floodViewUsed;
    ctx2D.drawImage(floodView ? state.floodViewCanvas : state.mudCanvas, 0, 0);
  }

  // 5. Scenery Layer (raw paint mask in Scenery mode; actual submerged water area in all other modes)
  if (state.layers.scenery.visible && state.layers.scenery.opacity > 0) {
    ctx2D.globalAlpha = state.layers.scenery.opacity;
    if (state.mode === 'scenery') {
      ctx2D.drawImage(state.sceneryCanvas, 0, 0);
    } else {
      const sceneryRects = consumeDirtyChunkRects(state.actualSceneryChunks, state.width, state.height);
      if (sceneryRects.length) {
        const flushed = renderActualSceneryOverlay(state, state.actualSceneryImageData, sceneryRects);
        for (const r of flushed) flushImageDataRect(state.actualSceneryCtx, state.actualSceneryImageData, r);
      }
      ctx2D.drawImage(state.actualSceneryCanvas, 0, 0);
    }
  }

  ctx2D.globalAlpha = 1;

  // 6. Optional 64px grid
  if (state.layers.grid.visible) {
    ctx2D.strokeStyle = 'rgba(255, 255, 255, 0.14)';
    ctx2D.lineWidth = 1 / Math.max(0.25, state.view.zoom);
    ctx2D.beginPath();
    for (let x = 0; x <= state.width; x += 64) {
      ctx2D.moveTo(x, 0);
      ctx2D.lineTo(x, state.height);
    }
    for (let y = 0; y <= state.height; y += 64) {
      ctx2D.moveTo(0, y);
      ctx2D.lineTo(state.width, y);
    }
    ctx2D.stroke();
  }

  // 6b. Structures (footprints, roof texture preview, peak line, handles)
  structureTool.drawOverlay(ctx2D, state.mode === 'structure');

  // 6c. Props: dummy cars, flag poles, light posts (light pools, posts, lamp heads)
  propsTool.drawOverlay(ctx2D, state.mode === 'props');

  if (!state.layers.triggerGates || state.layers.triggerGates.visible) {
    ctx2D.globalAlpha = state.layers.triggerGates ? state.layers.triggerGates.opacity : 1;
    gateTool.drawOverlay(ctx2D, state.mode === 'gates');
    ctx2D.globalAlpha = 1;
  }
  if (!state.layers.cameras || state.layers.cameras.visible) {
    ctx2D.globalAlpha = state.layers.cameras ? state.layers.cameras.opacity : 1;
    cameraTool.drawOverlay(ctx2D);
    ctx2D.globalAlpha = 1;
  }

  // 6d. Road grading preview: cut (red) / fill (blue) tint
  const gradeOv = state.gradeSession && state.gradeSession.overlay;
  if (gradeOv) ctx2D.drawImage(gradeOv.canvas, gradeOv.x, gradeOv.y);

  // 7. Spline overlay
  if (state.layers.spline.visible && state.mapDef) {
    splineEditor.drawOverlay(ctx2D, state.mapDef, state.view.zoom, state.mode === 'spline', state.splineTarget);
  }

  chunkEditor?.drawOverlay(ctx2D);
  studioPanel.sync();

  // 8. 3D Camera Position + FOV Cone
  if (viewport3D.active) {
    splineEditor.drawCameraIndicator(ctx2D, viewport3D.camera, state.view.zoom);
  }

  // 9. Active Gradient Drag Preview
  if (state.gradDrag) {
    const { ax, ay, bx, by } = state.gradDrag;
    const invZ = 1 / Math.max(0.25, state.view.zoom);
    ctx2D.save();
    ctx2D.strokeStyle = '#00f0ff';
    ctx2D.lineWidth = 2 * invZ;
    if (state.heightTool === 'linear') {
      ctx2D.beginPath();
      ctx2D.moveTo(ax, ay);
      ctx2D.lineTo(bx, by);
      ctx2D.stroke();
      const sw = Number(state.gradStripWidth || 0);
      if (sw > 0) {
        const len = Math.hypot(bx - ax, by - ay) || 1;
        const nx = -(by - ay) / len;
        const ny = (bx - ax) / len;
        const hw = sw * 0.5;
        ctx2D.setLineDash([5 * invZ, 4 * invZ]);
        ctx2D.beginPath();
        ctx2D.moveTo(ax + nx * hw, ay + ny * hw);
        ctx2D.lineTo(bx + nx * hw, by + ny * hw);
        ctx2D.lineTo(bx - nx * hw, by - ny * hw);
        ctx2D.lineTo(ax - nx * hw, ay - ny * hw);
        ctx2D.closePath();
        ctx2D.stroke();
      }
    } else if (state.heightTool === 'radial') {
      const r = Math.hypot(bx - ax, by - ay);
      ctx2D.beginPath();
      ctx2D.arc(ax, ay, r, 0, Math.PI * 2);
      ctx2D.stroke();
      ctx2D.beginPath();
      ctx2D.moveTo(ax, ay);
      ctx2D.lineTo(bx, by);
      ctx2D.stroke();
    }
    ctx2D.restore();
  }

  // 10. Brush Cursor Ring
  if (state.pointerWorld.inside && !state.panning && !state.gradDrag) {
    let radius = 0;
    if (state.mode === 'track' && state.trackTool === 'brush') radius = state.trackRadius;
    else if (state.mode === 'mud') radius = state.mudRadius;
    else if (state.mode === 'scenery') radius = state.sceneryRadius;
    else if (state.mode === 'height' && !['linear', 'radial'].includes(state.heightTool)) {
      radius = state.heightRadius;
    }

    if (radius > 0) {
      const invZ = 1 / Math.max(0.25, state.view.zoom);
      ctx2D.save();
      ctx2D.strokeStyle = 'rgba(255, 255, 255, 0.9)';
      ctx2D.lineWidth = 1.4 * invZ;
      const peak = state.mode === 'height' && ['raise', 'lower'].includes(state.heightTool)
        ? radius * state.heightPeakWidth
        : 0;
      if (state.brushShape === 'square') {
        ctx2D.translate(state.pointerWorld.x, state.pointerWorld.y);
        ctx2D.rotate((state.brushAngleDeg * Math.PI) / 180);
        ctx2D.strokeRect(-radius, -radius, radius * 2, radius * 2);
        if (peak > 1) {
          ctx2D.setLineDash([4 * invZ, 3 * invZ]);
          ctx2D.strokeRect(-peak, -peak, peak * 2, peak * 2);
        }
      } else {
        ctx2D.beginPath();
        ctx2D.arc(state.pointerWorld.x, state.pointerWorld.y, radius, 0, Math.PI * 2);
        ctx2D.stroke();
        if (peak > 1) {
          ctx2D.setLineDash([4 * invZ, 3 * invZ]);
          ctx2D.beginPath();
          ctx2D.arc(state.pointerWorld.x, state.pointerWorld.y, peak, 0, Math.PI * 2);
          ctx2D.stroke();
        }
      }
      ctx2D.restore();
    }
  }

  // Outer frame border
  ctx2D.strokeStyle = '#36496e';
  ctx2D.lineWidth = 1.5 / Math.max(0.25, state.view.zoom);
  ctx2D.strokeRect(0, 0, state.width, state.height);

  ctx2D.restore();
}

// ---------------------------------------------------------------------------
// Painting & Tool Application
// ---------------------------------------------------------------------------
function applyBrushAt(wx, wy, shiftKey) {
  if (state.mode === 'track') {
    const paintSurface = state.trackPaintTarget === 'paired' || state.trackPaintTarget === 'surface';
    const paintVisual = state.trackPaintTarget === 'paired' || state.trackPaintTarget === 'visual';
    const rect = paintTextureDab(state, wx, wy, {
      radius: state.trackRadius,
      surfaceType: state.surfaceType,
      hardness: state.trackHardness,
      paintSurface,
      paintVisual,
      wallMask: state.heightWallMask,
      shape: state.brushShape,
      angleDeg: state.brushAngleDeg,
    });
    const keys = ['map'];
    if (paintSurface) keys.push('surface');
    flushDirtyRect(keys, rect);
    sync3DThrottled(false);
  } else if (state.mode === 'mud') {
    const rect = paintMudDab(state, wx, wy, {
      radius: state.mudRadius,
      erase: state.mudTool === 'erase' || shiftKey,
      flood: state.mudTool === 'flood',
      wallMask: state.heightWallMask,
      shape: state.brushShape,
      angleDeg: state.brushAngleDeg,
    });
    flushDirtyRect(['mud'], rect);
    sync3DThrottled(false);
  } else if (state.mode === 'scenery') {
    const rect = paintSceneryDab(state, wx, wy, {
      radius: state.sceneryRadius,
      sceneryType: state.sceneryType,
      erase: state.sceneryType === 'ERASE' || shiftKey,
      wallMask: state.heightWallMask,
      shape: state.brushShape,
      angleDeg: state.brushAngleDeg,
    });
    flushDirtyRect(['scenery'], rect);
  } else if (state.mode === 'height') {
    let tool = state.heightTool;
    if (shiftKey && tool === 'raise') tool = 'lower';
    else if (shiftKey && tool === 'lower') tool = 'raise';
    const targetHeight = tool === 'plateau' && Number.isFinite(state.plateauStrokeHeight)
      ? state.plateauStrokeHeight
      : state.heightTarget;
    const rect = paintHeightDab(state, wx, wy, {
      radius: state.heightRadius,
      strength: state.heightStrength,
      hardness: state.heightHardness,
      peakWidth: state.heightPeakWidth,
      noiseScale: state.heightNoiseScale,
      noiseSeed: state.noiseStrokeSeed,
      mode: tool,
      targetHeight,
      wallMask: state.heightWallMask,
      shape: state.brushShape,
      angleDeg: state.brushAngleDeg,
    });
    flushDirtyRect(['height'], rect);
    sync3DThrottled(false);
  }
}

function paintLine(ax, ay, bx, by, shiftKey) {
  const dist = Math.hypot(bx - ax, by - ay);
  let r = 10;
  if (state.mode === 'track') r = state.trackRadius;
  else if (state.mode === 'mud') r = state.mudRadius;
  else if (state.mode === 'scenery') r = state.sceneryRadius;
  else if (state.mode === 'height') r = state.heightRadius;

  const step = Math.max(1.5, r * 0.25);
  const count = Math.max(1, Math.ceil(dist / step));
  for (let i = 1; i <= count; i++) {
    const t = i / count;
    applyBrushAt(ax + (bx - ax) * t, ay + (by - ay) * t, shiftKey);
  }
}

function getAffectedLayersForCurrentMode() {
  if (state.mode === 'track') return ['map', 'surface'];
  if (state.mode === 'height') return ['height'];
  if (state.mode === 'mud') return ['mud'];
  if (state.mode === 'scenery') return ['scenery'];
  if (state.mode === 'spline' || state.mode === 'structure' || state.mode === 'props' || state.mode === 'gates' || state.mode === 'cutcam') return ['mapDef'];
  return [];
}

// ---------------------------------------------------------------------------
// 2D Canvas Pointer & Wheel Events
// ---------------------------------------------------------------------------
canvas2D.addEventListener('contextmenu', (e) => e.preventDefault());

canvas2D.addEventListener('mousedown', (e) => {
  if (!state.mapDef) return;

  // Middle click or Space+Left click -> pan
  if (e.button === 1 || (e.button === 0 && state.spaceDown)) {
    state.panning = true;
    state.panStart = { x: e.clientX - state.view.panX, y: e.clientY - state.view.panY };
    canvas2D.style.cursor = 'grabbing';
    e.preventDefault();
    return;
  }

  const w = screenToWorld(e.clientX, e.clientY);
  chunkEditor?.selectAt(w.x, w.y);

  // Alt+Click eyedropper
  if (e.altKey && e.button === 0) {
    const ix = clamp(Math.floor(w.x), 0, state.width - 1);
    const iy = clamp(Math.floor(w.y), 0, state.height - 1);
    if (state.mode === 'track') {
      const idx = (iy * state.width + ix) * 4;
      const d = state.surfaceImageData.data;
      state.surfaceType = classifySurfaceRGB(d[idx], d[idx + 1], d[idx + 2]);
      updateSurfaceSwatchUI();
      showToast(`Picked surface: ${state.surfaceType}`, 1400);
    } else if (state.mode === 'height') {
      const elev = Math.round(state.heightFloat[iy * state.width + ix] * 10) / 10;
      state.heightTarget = elev;
      $('height-target').value = elev;
      showToast(`Sampled elevation: ${elev.toFixed(1)}`, 1400);
    }
    return;
  }

  // Structures mode (place / select / move / resize / rotate / right-click delete)
  if (state.mode === 'structure') {
    structureTool.onPointerDown(w.x, w.y, e);
    doodadPanel.render();
    render2D();
    return;
  }

  // Props mode: flag poles, light posts, dummy cars (place / select / move / turn / right-click delete)
  if (state.mode === 'props') {
    propsTool.onPointerDown(w.x, w.y, e);
    doodadPanel.render();
    render2D();
    return;
  }

  if (state.mode === 'gates') {
    gateTool.onPointerDown(w.x, w.y, e);
    render2D();
    return;
  }

  if (state.mode === 'cutcam') {
    cameraTool.onPointerDown(w.x, w.y, e);
    doodadPanel.render();
    render2D();
    return;
  }

  // 3D Camera Teleport mode
  if (state.mode === 'camera' && e.button === 0) {
    viewport3D.teleportTo(w.x, w.y);
    render2D();
    showToast(`3D Camera moved to (${Math.round(w.x)}, ${Math.round(w.y)})`, 1200);
    return;
  }

  // Spline editing mode
  if (state.mode === 'spline') {
    const beforeSnap = captureSnapshot(['mapDef']);
    const res = splineEditor.onPointerDown(state.mapDef, w.x, w.y, state.view.zoom, e.button, e.shiftKey);
    if (res.selected) {
      state.splineTarget = res.selected.kind === 'branch' ? `branch:${res.selected.branchIdx}` : 'main';
    }
    syncSplineTargetControls();
    if (res.changed) {
      pushUndo(beforeSnap);
      populateInspector();
      sync3D(false);
      scheduleGradePreview();
    } else if (splineEditor.dragging) {
      state.pendingSnapshot = beforeSnap;
    }
    render2D();
    return;
  }

  if (e.button !== 0) return;

  // Track Paint flood fill (bucket)
  if (state.mode === 'track' && state.trackTool === 'fill') {
    const paintSurface = state.trackPaintTarget === 'paired' || state.trackPaintTarget === 'surface';
    const paintVisual = state.trackPaintTarget === 'paired' || state.trackPaintTarget === 'visual';
    const beforeSnap = captureSnapshot(['map', 'surface']);
    const rect = floodFillTexture(state, w.x, w.y, {
      surfaceType: state.surfaceType,
      paintSurface,
      paintVisual,
      wallMask: state.heightWallMask,
    });
    if (rect) {
      const keys = ['map'];
      if (paintSurface) keys.push('surface');
      flushDirtyRect(keys, rect);
      pushUndo(beforeSnap);
      sync3D(false);
      render2D();
    }
    return;
  }

  // Height gradient drag tools
  if (state.mode === 'height' && (state.heightTool === 'linear' || state.heightTool === 'radial')) {
    state.pendingSnapshot = captureSnapshot(['height']);
    state.gradDrag = { ax: w.x, ay: w.y, bx: w.x, by: w.y };
    render2D();
    return;
  }

  // Scenery stamp mode (single click per boulder/tree/grass tuft)
  const scItem = SCENERY_PALETTE.find((s) => s.type === state.sceneryType);
  if (state.mode === 'scenery' && scItem && scItem.mode === 'stamp' && !e.shiftKey) {
    const beforeSnap = captureSnapshot(['scenery']);
    applyBrushAt(w.x, w.y, false);
    pushUndo(beforeSnap);
    sync3D(true);
    render2D();
    return;
  }

  // Continuous brush stroke
  if (state.mode === 'height' && state.heightTool === 'noise') {
    state.noiseStrokeSeed = Math.floor(Math.random() * 100000);
  }
  if (state.mode === 'height' && state.heightTool === 'plateau') {
    const ix = clamp(Math.floor(w.x), 0, state.width - 1);
    const iy = clamp(Math.floor(w.y), 0, state.height - 1);
    state.plateauStrokeHeight = state.heightFloat[iy * state.width + ix] || 0;
  } else {
    state.plateauStrokeHeight = null;
  }
  state.pendingSnapshot = captureSnapshot(getAffectedLayersForCurrentMode());
  state.painting = true;
  state.lastPaintPos = { x: w.x, y: w.y };
  applyBrushAt(w.x, w.y, e.shiftKey);
  render2D();
});

window.addEventListener('mousemove', (e) => {
  if (state.panning && state.panStart) {
    state.view.panX = e.clientX - state.panStart.x;
    state.view.panY = e.clientY - state.panStart.y;
    render2D();
    return;
  }

  const rect = canvas2D.getBoundingClientRect();
  const inside =
    e.clientX >= rect.left &&
    e.clientX <= rect.right &&
    e.clientY >= rect.top &&
    e.clientY <= rect.bottom;

  const w = screenToWorld(e.clientX, e.clientY);
  state.pointerWorld = { x: w.x, y: w.y, inside };

  if (inside && state.mapDef) {
    updateCursorStatus(w.x, w.y);
  }

  if (state.mode === 'structure' && structureTool.onPointerMove(w.x, w.y, e)) {
    return;
  }
  if (state.mode === 'props' && propsTool.onPointerMove(w.x, w.y, e)) {
    return;
  }
  if (state.mode === 'gates' && gateTool.onPointerMove(w.x, w.y, e)) {
    return;
  }

  if (state.mode === 'spline' && state.mapDef) {
    const res = splineEditor.onPointerMove(state.mapDef, w.x, w.y, state.view.zoom);
    if (res.changed) {
      scheduleGradePreview();
      render2D();
    } else if (inside) {
      render2D();
    }
    return;
  }

  if (state.gradDrag) {
    state.gradDrag.bx = w.x;
    state.gradDrag.by = w.y;
    render2D();
    return;
  }

  if (state.painting && state.lastPaintPos) {
    paintLine(state.lastPaintPos.x, state.lastPaintPos.y, w.x, w.y, e.shiftKey);
    state.lastPaintPos = { x: w.x, y: w.y };
    render2D();
    return;
  }

  if (inside) render2D();
});

window.addEventListener('mouseup', () => {
  if (state.panning) {
    state.panning = false;
    state.panStart = null;
    canvas2D.style.cursor = state.spaceDown ? 'grab' : 'crosshair';
    return;
  }

  if (structureTool.onPointerUp() || propsTool.onPointerUp() || gateTool.onPointerUp()) {
    doodadPanel.render();
    render2D();
    return;
  }

  if (state.mode === 'spline') {
    const wasDragging = splineEditor.onPointerUp();
    if (wasDragging && state.pendingSnapshot) {
      pushUndo(state.pendingSnapshot);
      state.pendingSnapshot = null;
      populateInspector();
      sync3D(false);
      scheduleGradePreview();
    }
    return;
  }

  if (state.gradDrag) {
    const { ax, ay, bx, by } = state.gradDrag;
    state.gradDrag = null;
    let startH = state.gradStartH;
    let endH = state.gradEndH;
    if (state.gradAutoSample) {
      const ix0 = clamp(Math.floor(ax), 0, state.width - 1);
      const iy0 = clamp(Math.floor(ay), 0, state.height - 1);
      const ix1 = clamp(Math.floor(bx), 0, state.width - 1);
      const iy1 = clamp(Math.floor(by), 0, state.height - 1);
      startH = state.heightFloat[iy0 * state.width + ix0];
      endH = state.heightFloat[iy1 * state.width + ix1];
    }

    let dirtyRect = null;
    if (state.heightTool === 'linear') {
      dirtyRect = applyLinearHeightGradient(state, ax, ay, bx, by, {
        startHeight: startH,
        endHeight: endH,
        stripWidth: state.gradStripWidth,
        blendMode: state.gradBlendMode,
        wallMask: state.heightWallMask,
      });
    } else {
      const radius = Math.hypot(bx - ax, by - ay);
      dirtyRect = applyRadialHeightGradient(state, ax, ay, radius, {
        centerHeight: startH,
        edgeHeight: endH,
        blendMode: state.gradBlendMode,
        wallMask: state.heightWallMask,
      });
    }
    if (dirtyRect) {
      flushDirtyRect(['height'], dirtyRect);
      pushUndo(state.pendingSnapshot);
      sync3D(true);
    }
    state.pendingSnapshot = null;
    render2D();
    return;
  }

  if (state.painting) {
    state.painting = false;
    state.lastPaintPos = null;
    state.plateauStrokeHeight = null;
    pushUndo(state.pendingSnapshot);
    state.pendingSnapshot = null;
    sync3D(state.mode === 'scenery' || state.mode === 'height' || state.mode === 'mud');
    render2D();
  }
});

canvas2D.addEventListener('wheel', (e) => {
  e.preventDefault();

  // Ctrl + Mouse Wheel:
  //  - Circle brush: increase/decrease active brush size
  //  - Square brush: rotate between 0 and 90 degrees
  if (e.ctrlKey) {
    const dir = e.deltaY < 0 ? 1 : -1;
    if (state.mode === 'structure') {
      structureTool.onWheel(e);
      render2D();
      return;
    }
    if (state.mode === 'props') {
      propsTool.onWheel(e);
      render2D();
      return;
    }
    if (state.brushShape === 'square') {
      state.brushAngleDeg = clamp(state.brushAngleDeg + dir * 5, 0, 90);
      $('brush-angle').value = String(state.brushAngleDeg);
      $('val-brush-angle').textContent = String(state.brushAngleDeg);
      render2D();
      return;
    }

    // Circle brush -> adjust active mode's brush size
    const step = dir * 4;
    if (state.mode === 'track') {
      state.trackRadius = clamp(state.trackRadius + step, 2, 160);
      $('track-radius').value = String(state.trackRadius);
      $('val-track-radius').textContent = String(state.trackRadius);
    } else if (state.mode === 'height') {
      state.heightRadius = clamp(state.heightRadius + step, 4, 180);
      $('height-radius').value = String(state.heightRadius);
      $('val-height-radius').textContent = String(state.heightRadius);
    } else if (state.mode === 'mud') {
      state.mudRadius = clamp(state.mudRadius + step, 3, 140);
      $('mud-radius').value = String(state.mudRadius);
      $('val-mud-radius').textContent = String(state.mudRadius);
    } else if (state.mode === 'scenery') {
      state.sceneryRadius = clamp(state.sceneryRadius + dir * 2, 2, 80);
      $('scenery-radius').value = String(state.sceneryRadius);
      $('val-scenery-radius').textContent = String(state.sceneryRadius);
    }
    render2D();
    return;
  }

  const rect = canvas2D.getBoundingClientRect();
  const sx = e.clientX - rect.left;
  const sy = e.clientY - rect.top;
  const beforeX = (sx - state.view.panX) / state.view.zoom;
  const beforeY = (sy - state.view.panY) / state.view.zoom;

  const factor = e.deltaY < 0 ? 1.14 : 1 / 1.14;
  state.view.zoom = clamp(state.view.zoom * factor, 0.05, 8.0);
  state.view.panX = sx - beforeX * state.view.zoom;
  state.view.panY = sy - beforeY * state.view.zoom;

  $('status-zoom').textContent = `Zoom: ${Math.round(state.view.zoom * 100)}%`;
  render2D();
}, { passive: false });

// Global keyboard shortcuts
window.addEventListener('keydown', (e) => {
  const tag = document.activeElement && document.activeElement.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

  if (e.code === 'Space' && document.activeElement !== $('canvas-3d')) {
    state.spaceDown = true;
    canvas2D.style.cursor = 'grab';
    e.preventDefault();
  }
  if (
    state.mode === 'structure' &&
    state.mapDef &&
    document.activeElement !== $('canvas-3d') &&
    structureTool.onKeyDown(e)
  ) {
    e.preventDefault();
    return;
  }
  if (
    state.mode === 'props' &&
    state.mapDef &&
    document.activeElement !== $('canvas-3d') &&
    propsTool.onKeyDown(e)
  ) {
    e.preventDefault();
    return;
  }
  if (
    state.mode === 'gates' &&
    state.mapDef &&
    document.activeElement !== $('canvas-3d') &&
    gateTool.onKeyDown(e)
  ) {
    e.preventDefault();
    return;
  }
  if (e.key === 'Escape' && state.gradeSession) {
    e.preventDefault();
    discardGradePreview();
    return;
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
    e.preventDefault();
    if (e.shiftKey) doRedo();
    else doUndo();
  } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
    e.preventDefault();
    doRedo();
  }
});

window.addEventListener('keyup', (e) => {
  if (e.code === 'Space') {
    state.spaceDown = false;
    if (!state.panning) canvas2D.style.cursor = 'crosshair';
  }
});

function updateCursorStatus(wx, wy) {
  const ix = Math.floor(wx);
  const iy = Math.floor(wy);
  if (ix < 0 || iy < 0 || ix >= state.width || iy >= state.height) {
    $('status-cursor').textContent = 'X: — Y: —';
    $('status-surface').textContent = 'Surface: —';
    $('status-elev').textContent = 'Elev: —';
    return;
  }
  const idx = (iy * state.width + ix) * 4;
  const d = state.surfaceImageData.data;
  const surf = classifySurfaceRGB(d[idx], d[idx + 1], d[idx + 2]);
  const elev = state.heightFloat[iy * state.width + ix] || 0;
  $('status-cursor').textContent = `X: ${ix}  Y: ${iy}`;
  $('status-surface').textContent = `Surface: ${surf}`;
  $('status-elev').textContent = `Elev: ${elev.toFixed(1)}`;
}

function updateStatusSource() {
  if (!state.mapDef) return;
  const tag = { game: 'GAME MAP', custom: 'CUSTOM MAP', chunk: 'CHUNKS' }[state.source];
  const star = state.dirty ? ' *' : '';
  $('status-source').textContent = `[${tag}] ${state.mapDef.id}${star}`;
  $('btn-overwrite-game').disabled = state.source !== 'game';
}

// ---------------------------------------------------------------------------
// API: List, Load, New, Save Custom, Overwrite Game Map
// ---------------------------------------------------------------------------
async function refreshMapList(selectValue = null) {
  const res = await fetch('/api/maps');
  const data = await res.json();
  state.cups = data.cups || [];

  const sel = $('map-select');
  sel.innerHTML = '';

  const gameGroup = document.createElement('optgroup');
  gameGroup.label = 'Built-in Game Maps';
  for (const m of data.gameMaps || []) {
    const opt = document.createElement('option');
    opt.value = `game:${m.id}`;
    opt.textContent = `${m.name} (${m.id}) — ${m.size}px`;
    gameGroup.appendChild(opt);
  }
  sel.appendChild(gameGroup);

  const customGroup = document.createElement('optgroup');
  customGroup.label = 'Custom Maps (custom-maps/)';
  if ((data.customMaps || []).length === 0) {
    const opt = document.createElement('option');
    opt.disabled = true;
    opt.textContent = '(No custom maps yet)';
    customGroup.appendChild(opt);
  } else {
    for (const m of data.customMaps) {
      const opt = document.createElement('option');
      opt.value = `custom:${m.id}`;
      opt.textContent = `${m.name} (${m.id}) — ${m.size}px`;
      customGroup.appendChild(opt);
    }
  }
  sel.appendChild(customGroup);

  if (selectValue) sel.value = selectValue;

  // Populate cup dropdown in inspector
  const cupSel = $('meta-cup');
  cupSel.innerHTML = '';
  for (const c of state.cups) {
    const opt = document.createElement('option');
    opt.value = c.id;
    opt.textContent = c.name;
    cupSel.appendChild(opt);
  }
  const customCupOpt = document.createElement('option');
  customCupOpt.value = 'custom';
  customCupOpt.textContent = 'Custom';
  cupSel.appendChild(customCupOpt);
}

/** Map loads and saves that are still running. The workspace mode cannot change under them. */
let mapJobs = 0;

async function asMapJob(job) {
  mapJobs++;
  try {
    return await job();
  } finally {
    mapJobs--;
  }
}

const loadMap = (source, id) => asMapJob(() => loadMapNow(source, id));
const saveCustomMap = (targetId) => asMapJob(() => saveCustomMapNow(targetId));
const overwriteGameMap = () => asMapJob(() => overwriteGameMapNow());

async function loadMapNow(source, id) {
  showToast(`Loading ${source}:${id}…`, 1500);
  const res = await fetch(`/api/maps/${encodeURIComponent(source)}/${encodeURIComponent(id)}`);
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    showToast(`Load failed: ${err.error || res.status}`, 3500);
    return;
  }
  const data = await res.json();
  resetGradeState();
  state.source = data.source;
  state.mapDef = data.mapDef;
  ensureMapDoodads(state.mapDef);
  state.fileTargets = data.fileTargets || {};
  state.dirty = false;
  state.undoStack.length = 0;
  state.redoStack.length = 0;

  const size = state.mapDef.size || 1024;
  allocateBuffers(size, size);

  const loadLayerInto = async (url, ctx, targetImageData, fallbackFill = null) => {
    ctx.clearRect(0, 0, size, size);
    if (url) {
      const img = await loadImg(url);
      ctx.drawImage(img, 0, 0, size, size);
      const loaded = ctx.getImageData(0, 0, size, size);
      targetImageData.data.set(loaded.data);
    } else if (fallbackFill) {
      fallbackFill();
      ctx.putImageData(targetImageData, 0, 0);
    }
  };

  await Promise.all([
    loadLayerInto(data.layerUrls.map, state.mapCtx, state.mapImageData),
    loadLayerInto(data.layerUrls.surface, state.surfaceCtx, state.surfaceImageData),
    loadLayerInto(data.layerUrls.height, state.heightCtx, state.heightImageData, () => {
      const maxH = state.mapDef.maxHeight || 44;
      const encoded = encodeHeightValues(Float32Array.of(10), maxH, heightEncodingOf(state.mapDef));
      const d = state.heightImageData.data;
      for (let i = 0; i < d.length; i += 4) {
        d[i] = encoded[0];
        d[i + 1] = encoded[1];
        d[i + 2] = encoded[2];
        d[i + 3] = 255;
      }
    }),
    loadLayerInto(data.layerUrls.mud, state.mudCtx, state.mudImageData),
    loadLayerInto(data.layerUrls.scenery, state.sceneryCtx, state.sceneryImageData),
  ]);

  // Populate heightFloat from loaded heightImageData
  state.heightFloat.set(decodeHeightValues(state.heightImageData.data, state.width, state.height, state.mapDef));
  markDerivedLayersDirty(null);

  populateInspector();
  updateStatusSource();
  fit2DView();
  sync3D(true);
  viewport3D.snapToStartGrid(state.mapDef);
  render2D();
  showToast(`Loaded ${state.mapDef.name}`, 1800);
}

function createNewCustomMap({ id, name, size, maxHeight, starterSurface }) {
  resetGradeState();
  const half = size * 0.5;
  const rx = size * 0.34;
  const ry = size * 0.30;
  const controlPoints = [];
  const count = 10;
  for (let i = 0; i < count; i++) {
    const ang = -Math.PI * 0.5 + (i / count) * Math.PI * 2;
    controlPoints.push({
      x: Math.round(half + Math.cos(ang) * rx),
      y: Math.round(half + Math.sin(ang) * ry),
    });
  }

  state.source = 'custom';
  state.mapDef = {
    id,
    cup: 'custom',
    name: name || id.toUpperCase(),
    badge: 'CUSTOM TRACK',
    subtitle: 'Created with Full Send Map Editor.',
    size,
    laps: 3,
    parTime: size > 1024 ? 110 : 68,
    maxHeight,
    heightEncoding: 'rg16',
    trackHalfWidth: 46,
    wallOffset: 76,
    wallHeight: 7.5,
    controlPoints,
    branches: [],
    pitStrips: [],
    structures: [],
    dummyCars: [],
    flagPoles: [],
    lightPosts: [],
    soundEmitters: [],
    poiZones: [],
    cameras: [],
    triggerGates: [],
    weatherController: { id: 'weather-1', bindings: [] },
  };
  ensureMapDoodads(state.mapDef);
  state.fileTargets = {
    trackData: `custom-maps/${id}/track-data.json`,
    map: `custom-maps/${id}/${id}-map.png`,
    preview: `custom-maps/${id}/${id}-preview.png`,
    surface: `custom-maps/${id}/${id}-surface.png`,
    height: `custom-maps/${id}/${id}-height.png`,
    mud: `custom-maps/${id}/${id}-mud.png`,
    scenery: `custom-maps/${id}/${id}-scenery.png`,
  };
  state.dirty = true;
  state.undoStack.length = 0;
  state.redoStack.length = 0;

  allocateBuffers(size, size);

  // Base flat elevation (10 world units)
  state.heightFloat.fill(10);
  syncHeightFloatToImageData(state, 0, 0, size - 1, size - 1);

  if (starterSurface === 'BLANK') {
    const grassRGB = SURFACE_COLORS.GRASS;
    const sData = state.surfaceImageData.data;
    const mData = state.mapImageData.data;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const idx = (y * size + x) * 4;
        sData[idx] = grassRGB[0];
        sData[idx + 1] = grassRGB[1];
        sData[idx + 2] = grassRGB[2];
        sData[idx + 3] = 255;
        const [vr, vg, vb] = sampleVisualTextureRGB(SURFACE_TYPES.GRASS, x, y);
        mData[idx] = vr;
        mData[idx + 1] = vg;
        mData[idx + 2] = vb;
        mData[idx + 3] = 255;
      }
    }
  } else {
    stampSplineToTrackLayers(
      state,
      starterSurface === 'DIRT'
        ? SURFACE_TYPES.DIRT
        : (starterSurface === 'DIRT_TRACK' ? SURFACE_TYPES.DIRT_TRACK : SURFACE_TYPES.PAVEMENT)
    );
  }

  flushAllImageDataToCanvases();
  populateInspector();
  updateStatusSource();
  fit2DView();
  sync3D(true);
  viewport3D.snapToStartGrid(state.mapDef);
  render2D();
  showToast(`Created new custom map '${id}' (unsaved)`, 2400);
}

function collectLayerPngPayloads() {
  flushAllImageDataToCanvases();
  const previewCanvas = renderFinalPreviewCanvas(state);
  return {
    map: state.mapCanvas.toDataURL('image/png'),
    preview: previewCanvas.toDataURL('image/png'),
    surface: state.surfaceCanvas.toDataURL('image/png'),
    height: state.heightCanvas.toDataURL('image/png'),
    mud: state.mudCanvas.toDataURL('image/png'),
    scenery: state.sceneryCanvas.toDataURL('image/png'),
  };
}

async function saveCustomMapNow(targetId) {
  const id = String(targetId || '').trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9-_]{0,63}$/.test(id)) {
    showToast('Invalid ID: use lowercase letters, numbers, hyphens, underscores', 3200);
    return;
  }
  const def = state.mapDef;
  await preloadPreviewImages(def);
  if (state.mapDef !== def) {
    showToast('Map changed while saving. Nothing was saved; save again.', 3800);
    return;
  }
  settleGradePreviewBeforeSave();
  showToast(`Saving custom-maps/${id}/…`, 2000);
  const res = await fetch(`/api/maps/custom/${encodeURIComponent(id)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      mapDef: { ...state.mapDef, id },
      layers: collectLayerPngPayloads(),
    }),
  });
  const data = await res.json();
  if (!res.ok) {
    showToast(`Save failed: ${data.error || res.status}`, 3800);
    return;
  }
  state.source = 'custom';
  state.mapDef.id = id;
  state.dirty = false;
  populateInspector();
  updateStatusSource();
  await refreshMapList(`custom:${id}`);
  showToast(`Saved to custom-maps/${id}/ (${data.writtenFiles.length} files)${routeBakeNote(data)}`, 3400);
}

function routeBakeNote(data) {
  if (data.routeBakeError) return ` — AI route bake failed: ${data.routeBakeError}`;
  return data.routesBaked ? `, baked ${data.routesBaked} AI route(s)` : '';
}

async function overwriteGameMapNow() {
  if (state.source !== 'game' || !state.mapDef) return;
  const def = state.mapDef;
  await preloadPreviewImages(def);
  if (state.mapDef !== def) {
    showToast('Map changed while saving. Nothing was saved; save again.', 3800);
    return;
  }
  settleGradePreviewBeforeSave();
  const id = state.mapDef.id;
  showToast(`Overwriting game map '${id}'…`, 2000);
  const res = await fetch(`/api/maps/game/${encodeURIComponent(id)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      mapDef: { ...state.mapDef, mainDanger: Number(state.mapDef.mainDanger) || 0 },
      layers: collectLayerPngPayloads(),
    }),
  });
  const data = await res.json();
  if (!res.ok) {
    showToast(`Overwrite failed: ${data.error || res.status}`, 4000);
    return;
  }
  state.dirty = false;
  updateStatusSource();
  await refreshMapList(`game:${id}`);
  showToast(`Overwrote game map '${id}' + patched track-data.js${routeBakeNote(data)}`, 3600);
}

// ---------------------------------------------------------------------------
// Inspector & UI Wiring
// ---------------------------------------------------------------------------
function populateInspector() {
  const m = state.mapDef;
  if (!m) return;
  $('meta-id').value = m.id || '';
  $('meta-name').value = m.name || '';
  $('meta-badge').value = m.badge || '';
  $('meta-subtitle').value = m.subtitle || '';
  $('meta-cup').value = m.cup || 'green-circle';
  $('meta-laps').value = m.laps ?? 3;
  $('meta-partime').value = m.parTime ?? 68;
  const halfW = m.trackHalfWidth ?? 46;
  const wallOff = m.wallOffset ?? 76;
  $('meta-halfwidth').value = halfW;
  $('meta-walloffset').value = wallOff;
  const maxH = m.maxHeight ?? 44;
  $('meta-maxheight').value = maxH;
  $('height-maxheight').value = maxH;
  $('val-height-ratio').textContent = `${(maxH / heightLevelsOf(m)).toFixed(3)} u/lvl`;
  $('meta-size').value = m.size ?? 1024;
  syncWallHeightControls();

  renderBranchesInspector();
  renderPitsInspector();
  syncSplineTargetControls();
  structureTool.onMapDefReplaced();
  propsTool.onMapDefReplaced();
  gateTool.onMapDefReplaced();
  cameraTool.onMapDefReplaced();
  doodadPanel.render();
}

function getActiveSplineTarget() {
  const m = state.mapDef;
  if (!m) return { kind: 'main' };
  const branches = m.branches || [];
  if (state.splineTarget && state.splineTarget.startsWith('branch:')) {
    const idx = Number(state.splineTarget.slice(7));
    if (Number.isInteger(idx) && idx >= 0 && idx < branches.length) {
      return { kind: 'branch', idx, branch: branches[idx] };
    }
  }
  state.splineTarget = 'main';
  return { kind: 'main' };
}

function formatTerrainMixLabel(mix) {
  const rockyPct = Math.round(clamp(Number(mix) || 0, 0, 1) * 100);
  const pavePct = 100 - rockyPct;
  return `${pavePct}% Pave / ${rockyPct}% Rock`;
}

// Bank = outside-edge rise above the centreline (height units); show the tilt it gives at this width.
function formatBankLabel(bank, halfWidth) {
  const b = clamp(Number(bank) || 0, 0, SPLINE_BANK_MAX);
  if (b <= 0) return 'Off';
  const deg = Math.round((Math.atan2(b, Math.max(1, Number(halfWidth) || 1)) * 180) / Math.PI);
  return `${b.toFixed(1)} (~${deg}\u00b0)`;
}

function getSelectedSplinePoint() {
  const sel = splineEditor.selected;
  const m = state.mapDef;
  if (!sel || !m) return null;
  if (sel.kind === 'main') {
    const pt = (m.controlPoints || [])[sel.index];
    if (!pt) return null;
    return {
      kind: 'main',
      index: sel.index,
      pt,
      defHalfW: m.trackHalfWidth ?? 46,
      defWallOff: m.wallOffset ?? 76,
      defTerrainMix: 0.0,
      hwRange: [12, 120],
      woRange: [20, 180],
      label: `Main Point #${sel.index}`,
    };
  }
  if (sel.kind === 'branch') {
    const br = (m.branches || [])[sel.branchIdx];
    const pt = br && (br.points || [])[sel.index];
    if (!pt) return null;
    return {
      kind: 'branch',
      branchIdx: sel.branchIdx,
      index: sel.index,
      pt,
      defHalfW: br.halfWidth ?? 26,
      defWallOff: br.wallOffset ?? 44,
      defTerrainMix: getBranchTerrainMix(br),
      hwRange: [1, 80],
      woRange: [18, 120],
      label: `Branch #${sel.branchIdx + 1} Pt #${sel.index}`,
    };
  }
  return null;
}

function syncSelectedPointControls() {
  const box = $('selected-point-controls');
  if (!box) return;
  const info = getSelectedSplinePoint();
  if (!info) {
    box.classList.add('hidden');
    return;
  }
  box.classList.remove('hidden');
  const hwCustom = Number.isFinite(Number(info.pt.halfWidth));
  const woCustom = Number.isFinite(Number(info.pt.wallOffset));
  const mxCustom = info.pt.terrainMix !== undefined && info.pt.terrainMix !== null && Number.isFinite(Number(info.pt.terrainMix));
  const bkCustom = getPointBank(info.pt) > 0;
  const hw = hwCustom ? Number(info.pt.halfWidth) : info.defHalfW;
  const wo = woCustom ? Number(info.pt.wallOffset) : info.defWallOff;
  const mx = mxCustom ? clamp(Number(info.pt.terrainMix), 0, 1) : info.defTerrainMix;

  $('selected-point-label').textContent = `${info.label}${(hwCustom || woCustom || mxCustom || bkCustom) ? ' (Custom)' : ' (Default)'}`;
  const hwSlider = $('point-halfwidth');
  const woSlider = $('point-walloffset');
  const mxSlider = $('point-terrainmix');
  hwSlider.min = String(info.hwRange[0]);
  hwSlider.max = String(info.hwRange[1]);
  hwSlider.value = String(Math.round(hw));
  $('val-point-halfwidth').textContent = String(Math.round(hw));

  woSlider.min = String(info.woRange[0]);
  woSlider.max = String(info.woRange[1]);
  woSlider.value = String(Math.round(wo));
  $('val-point-walloffset').textContent = String(Math.round(wo));

  if (mxSlider) {
    mxSlider.value = String(Math.round(mx * 100));
    $('val-point-terrainmix').textContent = formatTerrainMixLabel(mx);
  }

  const bkSlider = $('point-bank');
  if (bkSlider) {
    const bk = getPointBank(info.pt);
    const host = info.kind === 'branch' ? (state.mapDef.branches || [])[info.branchIdx] : state.mapDef;
    const bankOn = normalizeGrade(host && host.grade).bank;
    bkSlider.max = String(SPLINE_BANK_MAX);
    bkSlider.value = String(bk);
    $('val-point-bank').textContent = `${formatBankLabel(bk, hw)}${pointBankDetail(info)}`;
    setRowDisabled('row-point-bank', 'point-bank', !bankOn);
  }

  const makeStartBtn = $('btn-make-start-line');
  if (makeStartBtn) {
    const showMakeStart = info.kind === 'main' && info.index > 0;
    makeStartBtn.classList.toggle('hidden', !showMakeStart);
  }
}

function syncSplineTargetControls() {
  const m = state.mapDef;
  const sel = $('spline-target');
  if (!m || !sel) return;
  const branches = m.branches || [];
  const target = getActiveSplineTarget();

  // Rebuild options to match current branches
  const opts = [`<option value="main">Main Spline (100% Pave / 0% Rock)</option>`];
  branches.forEach((br, idx) => {
    const mixLabel = formatTerrainMixLabel(getBranchTerrainMix(br));
    opts.push(`<option value="branch:${idx}">Branch #${idx + 1} (${mixLabel})</option>`);
  });
  sel.innerHTML = opts.join('');
  sel.value = target.kind === 'branch' ? `branch:${target.idx}` : 'main';

  const hwSlider = $('spline-halfwidth');
  const woSlider = $('spline-walloffset');
  if (target.kind === 'branch') {
    const hw = target.branch.halfWidth ?? 26;
    const wo = target.branch.wallOffset ?? 44;
    hwSlider.min = '1';
    hwSlider.max = '80';
    hwSlider.value = String(hw);
    $('val-spline-halfwidth').textContent = String(hw);
    woSlider.min = '18';
    woSlider.max = '120';
    woSlider.value = String(wo);
    $('val-spline-walloffset').textContent = String(wo);
  } else {
    const hw = m.trackHalfWidth ?? 46;
    const wo = m.wallOffset ?? 76;
    hwSlider.min = '12';
    hwSlider.max = '120';
    hwSlider.value = String(hw);
    $('val-spline-halfwidth').textContent = String(hw);
    woSlider.min = '20';
    woSlider.max = '180';
    woSlider.value = String(wo);
    $('val-spline-walloffset').textContent = String(wo);
  }
  const dangerPct = Math.round(clamp(Number(target.kind === 'branch' ? target.branch.danger : m.mainDanger) || 0, 0, 1) * 100);
  $('spline-danger').value = String(dangerPct);
  $('val-spline-danger').textContent = `${dangerPct}%`;
  const mainActions = $('spline-main-actions');
  const branchActions = $('spline-branch-actions');
  if (mainActions) mainActions.classList.toggle('hidden', target.kind !== 'main');
  if (branchActions) branchActions.classList.toggle('hidden', target.kind !== 'branch');
  const joinBtn = $('btn-join-closest-branch');
  if (joinBtn) joinBtn.disabled = branches.length < 2;
  syncGradeControls();
  syncSelectedPointControls();
  syncWallHeightControls();
  scheduleGradePreview();
}

function syncWallHeightControls() {
  const m = state.mapDef;
  const input = $('spline-wallheight');
  const label = $('val-spline-wallheight');
  if (!m || !input || !label) return;
  const ratio = ratioWallHeight(m);
  input.value = String(ratio);
  const world = wallHeightWorld(m);
  label.textContent = `${ratio} (${world.toFixed(1)} u)`;
}

// ---------------------------------------------------------------------------
// Road grading: controls, live preview session, stamp commit
// ---------------------------------------------------------------------------
// A session grades the active spline from a snapshot S of the heightmap into state.heightFloat,
// so the 2D heights, the heat map and the 3D view all show the result. Every recompute restores
// the previous rect from S first, so previews never accumulate. Stamp commits (undo restores
// `base`, the terrain before the session); Esc / Discard / mode switch / undo restore `base`.

function gradeHostFor(target) {
  const geo = getSplineGeometry(state.mapDef, target);
  return geo ? geo.host : null;
}

function stampOptions() {
  return {
    addWalls: $('chk-stamp-walls') ? $('chk-stamp-walls').checked : true,
    addCenterMarkings: $('chk-stamp-center') ? $('chk-stamp-center').checked : false,
    addEdgeStripes: $('chk-stamp-edges') ? $('chk-stamp-edges').checked : false,
    gradeTerrain: $('chk-stamp-grade') ? $('chk-stamp-grade').checked : true,
  };
}

function gradePreviewWanted() {
  return Boolean(
    state.mapDef &&
      state.heightFloat &&
      state.mode === 'spline' &&
      $('chk-grade-preview')?.checked &&
      stampOptions().gradeTerrain
  );
}

function unionRect(a, b) {
  if (!a) return b ? { ...b } : null;
  if (!b) return { ...a };
  return { x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) };
}

function copyRectInto(dst, src, rect) {
  if (!rect) return;
  const w = state.width;
  for (let y = rect.y0; y <= rect.y1; y++) {
    dst.set(src.subarray(y * w + rect.x0, y * w + rect.x1 + 1), y * w + rect.x0);
  }
}

function extractRect(src, rect) {
  const w = state.width;
  const rw = rect.x1 - rect.x0 + 1;
  const out = new Float32Array(rw * (rect.y1 - rect.y0 + 1));
  for (let y = rect.y0; y <= rect.y1; y++) out.set(src.subarray(y * w + rect.x0, y * w + rect.x1 + 1), (y - rect.y0) * rw);
  return out;
}

function pasteRect(dst, rect, data) {
  const w = state.width;
  const rw = rect.x1 - rect.x0 + 1;
  for (let y = rect.y0; y <= rect.y1; y++) dst.set(data.subarray((y - rect.y0) * rw, (y - rect.y0 + 1) * rw), y * w + rect.x0);
}

function flushHeightRect(rect) {
  if (!rect) return;
  syncHeightFloatToImageData(state, rect.x0, rect.y0, rect.x1, rect.y1);
  flushDirtyRect(['height'], rect);
}

/** Forget sessions and restore records (new map loaded: the buffers are replaced). */
function resetGradeState() {
  state.gradeSession = null;
  state.gradeRecords.clear();
  state.gradeAnswers.clear();
  state.heightGen++;
  state.lastGradeStats = null;
  updateGradeReadout();
}

function openGradeSession(target) {
  if (!state.mapDef || !state.heightFloat) return null;
  const host = gradeHostFor(target);
  if (!host) return null;
  const base = state.heightFloat.slice();
  const S = base.slice();
  let rect = null;
  // Same editor session, nothing else touched the heights since this spline's last stamp:
  // grade from the terrain as it was before that stamp, so a re-stamp is exact.
  const rec = state.gradeRecords.get(target);
  let restored = false;
  if (rec && rec.heightGen === state.heightGen) {
    pasteRect(S, rec.rect, rec.before);
    rect = { ...rec.rect };
    restored = true;
  }
  let override = null;
  if (!restored && host.stamped) {
    let answer = state.gradeAnswers.get(target);
    if (!answer) {
      const st = host.stamped;
      const smoothTxt = st.smooth ? `${Math.round((Number(st.smoothStrength) || 0) * 100)}%` : 'off';
      const ok = window.confirm(
        `This road was already graded in an earlier session (cut ${Number(st.cutDepth) || 0}, smoothing ${smoothTxt}).\n\n` +
          'Grading again starts from the current ground, so cut and smoothing add up.\n\n' +
          'OK = grade again with the current settings\n' +
          'Cancel = re-level only (Cut 0 and no smoothing for this stamp; banking and walls still apply)'
      );
      answer = ok ? 'again' : 'relevel';
      state.gradeAnswers.set(target, answer);
    }
    if (answer === 'relevel') override = { smooth: false, cutDepth: 0 };
  }
  return { target, base, S, rect, dirty: rect ? { ...rect } : null, result: null, override, overlay: null, ms: 0 };
}

function buildGradeOverlay(ses) {
  const r = ses.rect;
  if (!r) {
    ses.overlay = null;
    return;
  }
  const rw = r.x1 - r.x0 + 1;
  const rh = r.y1 - r.y0 + 1;
  let ov = ses.overlay;
  if (!ov || ov.canvas.width !== rw || ov.canvas.height !== rh) {
    const off = createOffscreen(rw, rh);
    ov = { canvas: off.canvas, ctx: off.ctx, img: off.ctx.createImageData(rw, rh) };
  }
  const q = (Number(state.mapDef.maxHeight) || 44) / heightLevelsOf(state.mapDef);
  const data = ov.img.data;
  const hf = state.heightFloat;
  const S = ses.S;
  const w = state.width;
  for (let y = 0; y < rh; y++) {
    for (let x = 0; x < rw; x++) {
      const i = (r.y0 + y) * w + (r.x0 + x);
      const d = hf[i] - S[i];
      const o = (y * rw + x) * 4;
      if (Math.abs(d) <= q) {
        data[o + 3] = 0;
        continue;
      }
      const a = Math.round(Math.min(1, Math.abs(d) / 8) * 120 + 30);
      if (d < 0) {
        data[o] = 255;
        data[o + 1] = 70;
        data[o + 2] = 60;
      } else {
        data[o] = 70;
        data[o + 1] = 150;
        data[o + 2] = 255;
      }
      data[o + 3] = a;
    }
  }
  ov.ctx.putImageData(ov.img, 0, 0);
  ov.x = r.x0;
  ov.y = r.y0;
  ses.overlay = ov;
}

let gradeTrailing3D = 0;
function recomputeGradeSession() {
  const ses = state.gradeSession;
  if (!ses) return;
  const t0 = performance.now();
  const prev = ses.rect;
  if (prev) copyRectInto(state.heightFloat, ses.S, prev);
  const res = gradeSplineHeights(state, ses.target, {
    src: ses.S,
    addWalls: stampOptions().addWalls,
    override: ses.override,
  });
  ses.result = res;
  ses.rect = res.rect;
  const touched = unionRect(prev, res.rect);
  ses.dirty = unionRect(ses.dirty, touched);
  flushHeightRect(touched);
  ses.ms = performance.now() - t0;
  buildGradeOverlay(ses);
  state.lastGradeStats = res.stats
    ? { ...res.stats, ms: ses.ms, override: ses.override, verify: verifyGradeCommit(state, res, ses.S), committed: false }
    : null;
  updateGradeReadout();
  sync3DThrottled(false);
  clearTimeout(gradeTrailing3D);
  gradeTrailing3D = setTimeout(() => sync3D(false), 160);
  render2D();
}

let gradeTimer = 0;
let gradeLastRun = 0;
/**
 * Recompute the preview soon (throttled to ~12/s with a trailing run). Sessions open only in the
 * deferred run, never mid-way through an undo restoring layers.
 */
function scheduleGradePreview() {
  clearTimeout(gradeTimer);
  if (!gradePreviewWanted()) {
    if (state.gradeSession) cancelGradeSession();
    return;
  }
  const wait = Math.max(0, 80 - (performance.now() - gradeLastRun));
  gradeTimer = setTimeout(() => requestAnimationFrame(runGradePreview), wait);
}

function runGradePreview() {
  if (!gradePreviewWanted()) {
    if (state.gradeSession) cancelGradeSession();
    return;
  }
  const target = state.splineTarget || 'main';
  if (state.gradeSession && state.gradeSession.target !== target) cancelGradeSession();
  if (!state.gradeSession) {
    state.gradeSession = openGradeSession(target);
    if (!state.gradeSession) return;
    $('btn-grade-discard')?.classList.remove('hidden');
  }
  gradeLastRun = performance.now();
  recomputeGradeSession();
}

/** Restore the terrain from before the session. */
function cancelGradeSession() {
  const ses = state.gradeSession;
  clearTimeout(gradeTimer);
  if (!ses) return;
  state.gradeSession = null;
  if (ses.dirty) {
    copyRectInto(state.heightFloat, ses.base, ses.dirty);
    flushHeightRect(ses.dirty);
  }
  $('btn-grade-discard')?.classList.add('hidden');
  updateGradeReadout();
  sync3D(false);
  render2D();
}

function discardGradePreview() {
  const chk = $('chk-grade-preview');
  if (chk) chk.checked = false;
  cancelGradeSession();
  showToast('Grading preview discarded', 1400);
}

/** Before saving: a preview must be stamped or discarded so no preview height reaches a PNG. */
function settleGradePreviewBeforeSave() {
  if (!state.gradeSession) return;
  const keep = window.confirm('Stamp the previewed road grading before saving?\n\nOK = stamp it\nCancel = discard the preview');
  if (keep) commitSplineStamp();
  else discardGradePreview();
}

function splineLabel(target) {
  return target.startsWith('branch:') ? `Branch #${Number(target.slice(7)) + 1}` : 'Main Spline';
}

/** Stamp the active spline: grading (unless Grade terrain is off) + surface / visual paint. */
function commitSplineStamp() {
  if (!state.mapDef) return;
  const target = state.splineTarget || 'main';
  const opts = stampOptions();

  if (!opts.gradeTerrain) {
    // Paint only (and the WALL ring height, from the ground it stands on).
    cancelGradeSession();
    const layers = opts.addWalls ? ['map', 'surface', 'height'] : ['map', 'surface'];
    const before = captureSnapshot(layers);
    const rect = stampSplineToTrackLayers(state, SURFACE_TYPES.PAVEMENT, target, opts);
    flushDirtyRect(layers, rect);
    pushUndo(before);
    sync3D(opts.addWalls);
    render2D();
    showToast(`Stamped ${splineLabel(target)} (paint only${opts.addWalls ? ', walls' : ''})`, 2200);
    return;
  }

  let ses = state.gradeSession;
  if (ses && ses.target !== target) {
    cancelGradeSession();
    ses = null;
  }
  if (!ses) {
    ses = openGradeSession(target);
    if (!ses) return;
    state.gradeSession = ses;
  }
  clearTimeout(gradeTimer);
  recomputeGradeSession(); // always grade with the latest settings
  const res = ses.result;
  if (!res || !res.rect) {
    cancelGradeSession();
    showToast(`${splineLabel(target)} has too few points to stamp`, 2200);
    return;
  }

  const before = {
    layers: {
      map: new Uint8ClampedArray(state.mapImageData.data),
      surface: new Uint8ClampedArray(state.surfaceImageData.data),
      height: ses.base,
      mapDef: structuredClone(state.mapDef),
    },
  };
  // Grading ran on the pre-paint surface (WALL ring exclusions); now paint, without the paint
  // stamp's own WALL heights.
  const paintRect = stampSplineToTrackLayers(state, SURFACE_TYPES.PAVEMENT, target, { ...opts, skipWallHeights: true });
  flushDirtyRect(['map', 'surface'], paintRect);
  dropUnpaintedWalls(state, res, ses.S);
  flushHeightRect(ses.dirty);

  const host = gradeHostFor(target);
  const g = normalizeGrade(host && host.grade);
  if (host) {
    host.stamped = ses.override
      ? { cutDepth: 0, smooth: false, smoothStrength: g.smoothStrength }
      : { cutDepth: g.cutDepth, smooth: g.smooth, smoothStrength: g.smoothStrength };
  }
  state.gradeSession = null;
  $('btn-grade-discard')?.classList.add('hidden');
  pushUndo(before);
  // Diagnostics from the heightmap as committed (after the paint pass), not from the targets.
  if (state.lastGradeStats) {
    state.lastGradeStats.verify = verifyGradeCommit(state, res, ses.S);
    state.lastGradeStats.committed = true;
  }
  // Re-stamping this spline later in this editor session starts from the pre-stamp terrain.
  state.gradeRecords.set(target, { rect: { ...res.rect }, before: extractRect(ses.S, res.rect), heightGen: state.heightGen });
  sync3D(true);
  updateGradeReadout();
  render2D();
  const notes = [];
  if (g.smooth && !ses.override) notes.push(`smooth ${Math.round(g.smoothStrength * 100)}%`);
  if (g.bank) notes.push('banked');
  if (g.cutDepth > 0 && !ses.override) notes.push(`cut ${g.cutDepth}`);
  if (ses.override) notes.push('re-level only');
  showToast(`Stamped ${splineLabel(target)}: graded${notes.length ? ` (${notes.join(', ')})` : ''}${opts.addWalls ? ' + walls' : ''}`, 2400);
  if (gradePreviewWanted()) scheduleGradePreview();
}

function updateGradeReadout() {
  const el = $('grade-readout');
  if (!el) return;
  const st = state.lastGradeStats;
  if (!st) {
    el.textContent = 'Preview grading to see wall slopes.';
    return;
  }
  const v = st.verify;
  const lines = [];
  lines.push(state.gradeSession ? 'Preview:' : 'Last stamp (committed heightmap):');
  if (v) {
    const cutTxt = v.requestedCut === v.effectiveCut ? `${v.requestedCut}` : `${v.requestedCut} requested, ${v.effectiveCut} applied`;
    lines.push(`Cut ${cutTxt} · floor lowered avg ${v.avgFloorExcavation.toFixed(1)}`);
    lines.push(`Actual cut max ${v.maxActualCut.toFixed(1)} · fill max ${v.maxActualFill.toFixed(1)}`);
    lines.push(`Floor ${v.floorModified}/${v.floorCells} px changed · walls ${v.wallModified}/${v.wallCells}`);
    lines.push(`Floor vs target: max error ${v.maxFloorError.toFixed(2)}`);
  }
  if (st.walls) {
    const L = classifyWallSlope(st.walls.left);
    const R = classifyWallSlope(st.walls.right);
    lines.push(`Walls L ${st.walls.left.toFixed(2)} ${L.label}`);
    lines.push(`Walls R ${st.walls.right.toFixed(2)} ${R.label}`);
  }
  lines.push(`${Math.round(st.ms || 0)} ms`);
  const warn = [];
  if (v && v.floorMissed) {
    const why = [];
    if (v.missedClippedLow) why.push(`${v.missedClippedLow} hit height 0: raise the ground here or Max Height`);
    if (v.missedClippedHigh) why.push(`${v.missedClippedHigh} hit Max Height`);
    if (v.missedProtected) why.push(`${v.missedProtected} kept as the main road's floor (crossing)`);
    warn.push(`${v.floorMissed} floor px missed their target${why.length ? ` (${why.join('; ')})` : ''}`);
  }
  if (v && v.effectiveCut > 0 && v.floorCells && v.avgFloorExcavation < v.effectiveCut * 0.5) {
    warn.push(`Floor lowered avg ${v.avgFloorExcavation.toFixed(1)}, less than half the Cut ${v.effectiveCut}`);
  }
  if (v && v.protectedCells) warn.push(`${v.protectedCells} px left to another road this one crosses`);
  if (st.clippedHigh && !(v && v.missedClippedHigh)) warn.push(`${st.clippedHigh} wall px clipped at Max Height`);
  if (st.junctionSteps) {
    const host = gradeHostFor(state.gradeSession ? state.gradeSession.target : state.splineTarget || 'main');
    const g = normalizeGrade(host && host.grade);
    const hint = state.splineTarget && state.splineTarget.startsWith('branch:') && g.cutDepth > 0 && !g.cutTaper ? ' (Cut Taper ramps a branch cut in)' : '';
    warn.push(`${st.junctionSteps} step px where this road meets another${hint}`);
  }
  if (st.steps) warn.push(`${st.steps} step px inside the road (overlapping bend?)`);
  if (st.clampedPoints && st.clampedPoints.length) warn.push(`Bank capped at point${st.clampedPoints.length > 1 ? 's' : ''} ${st.clampedPoints.join(', ')}`);
  if (st.override) warn.push('Re-level only (graded in an earlier session)');
  el.innerHTML = '';
  el.appendChild(document.createTextNode(lines.join('\n')));
  if (v && v.laneCells) {
    const span = document.createElement('span');
    span.textContent = `\nLane inside another road: ${v.laneCells} px graded over it`;
    el.appendChild(span);
  }
  for (const w of warn) {
    const span = document.createElement('span');
    span.className = 'warn';
    span.textContent = `\n⚠ ${w}`;
    el.appendChild(span);
  }
}

function setRowDisabled(rowId, inputId, disabled) {
  const row = $(rowId);
  const input = $(inputId);
  if (row) row.classList.toggle('is-disabled', disabled);
  if (input) input.disabled = disabled;
}

/** Show the active spline's grading settings (stored values survive the checkboxes). */
function syncGradeControls() {
  if (!state.mapDef || !$('chk-grade-smooth')) return;
  const target = getActiveSplineTarget();
  const host = target.kind === 'branch' ? target.branch : state.mapDef;
  const g = normalizeGrade(host.grade);
  $('chk-grade-smooth').checked = g.smooth;
  $('grade-smooth-strength').value = String(Math.round(g.smoothStrength * 100));
  $('val-grade-smooth-strength').textContent = `${Math.round(g.smoothStrength * 100)}%`;
  setRowDisabled('row-grade-smooth-strength', 'grade-smooth-strength', !g.smooth);
  $('chk-grade-bank').checked = g.bank;
  $('grade-cut').max = String(CUT_DEPTH_MAX);
  $('grade-cut').value = String(g.cutDepth);
  $('val-grade-cut').textContent = g.cutDepth > 0 ? `${g.cutDepth.toFixed(1)} u` : '0';
  const isMain = target.kind !== 'branch';
  $('grade-taper').max = String(CUT_TAPER_MAX);
  $('grade-taper').value = String(g.cutTaper);
  $('val-grade-taper').textContent = isMain ? 'branches only' : (g.cutTaper > 0 ? `${Math.round(g.cutTaper)} wu` : 'Off');
  setRowDisabled('row-grade-taper', 'grade-taper', isMain);
}

/** Curve / effective-bank text for the selected point's label. */
function pointBankDetail(info) {
  const target = info.kind === 'branch' ? `branch:${info.branchIdx}` : 'main';
  const geo = getSplineGeometry(state.mapDef, target);
  if (!geo) return '';
  const g = normalizeGrade(geo.host.grade);
  const banks = computeControlBanks({
    pts: geo.pts,
    closed: geo.closed,
    samplesPerSegment: GRADE_SPS,
    controlPoints: geo.controlPoints,
    bankOn: true,
  });
  const c = banks.curvature[info.index] || 0;
  const dir = Math.abs(c) < 0.05 ? 'straight' : `${c > 0 ? 'right' : 'left'} curve ${Math.round(Math.abs(c) * 100)}%`;
  if (!g.bank) return ` · ${dir} · Bank Roads off`;
  const sig = Math.abs(banks.sigma[info.index] || 0);
  const deg = Math.round((Math.atan(sig) * 180) / Math.PI);
  const capped = banks.clamped.includes(info.index) ? ' (capped)' : '';
  return ` · ${dir} → ${deg}\u00b0${capped}`;
}

function splitBranchAtIndex(idx) {
  if (!state.mapDef) return;
  const br = (state.mapDef.branches || [])[idx];
  if (!br || !Array.isArray(br.points)) return;

  const sel = splineEditor.selected;
  if (!sel || sel.kind !== 'branch' || sel.branchIdx !== idx) {
    showToast(`Select an interior point on Branch #${idx + 1} first to split it`, 2600);
    return;
  }
  if (sel.index <= 0 || sel.index >= br.points.length - 1) {
    showToast(`Select an interior point (not the first or last point) to split Branch #${idx + 1}`, 2600);
    return;
  }

  const before = captureSnapshot(['mapDef']);
  const firstPts = br.points.slice(0, sel.index + 1).map((p) => ({ ...p }));
  const secondPts = br.points.slice(sel.index).map((p) => ({ ...p }));
  br.points = firstPts;
  const newBranch = {
    ...br,
    points: secondPts,
  };
  state.mapDef.branches.splice(idx + 1, 0, newBranch);

  // Remap pit strips pointing to branches after the inserted branch
  for (const pit of state.mapDef.pitStrips || []) {
    if (Number.isInteger(pit.branchIdx) && pit.branchIdx > idx) {
      pit.branchIdx += 1;
    }
  }

  state.splineTarget = `branch:${idx + 1}`;
  splineEditor.selected = { kind: 'branch', branchIdx: idx + 1, index: 0 };
  pushUndo(before);
  renderBranchesInspector();
  renderPitsInspector();
  syncSplineTargetControls();
  render2D();
  showToast(`Split Branch #${idx + 1} at Pt #${sel.index} into Branch #${idx + 1} & #${idx + 2}`, 2400);
}

function joinClosestBranch(idx) {
  if (!state.mapDef) return;
  const branches = state.mapDef.branches || [];
  if (branches.length < 2 || idx < 0 || idx >= branches.length) {
    showToast('Need at least 2 branches to join', 2200);
    return;
  }
  const brA = branches[idx];
  const aPts = brA && Array.isArray(brA.points) ? brA.points : [];
  if (aPts.length < 2) return;

  // If user specifically selected an endpoint of brA, prioritize joining from that endpoint
  const sel = splineEditor.selected;
  const aEnds = [];
  if (sel && sel.kind === 'branch' && sel.branchIdx === idx && (sel.index === 0 || sel.index === aPts.length - 1)) {
    aEnds.push(sel.index === 0 ? 'start' : 'end');
  } else {
    aEnds.push('start', 'end');
  }

  let best = null;
  for (let j = 0; j < branches.length; j++) {
    if (j === idx) continue;
    const brB = branches[j];
    const bPts = brB && Array.isArray(brB.points) ? brB.points : [];
    if (bPts.length < 2) continue;

    for (const aEnd of aEnds) {
      const pA = aEnd === 'start' ? aPts[0] : aPts[aPts.length - 1];
      for (const bEnd of ['start', 'end']) {
        const pB = bEnd === 'start' ? bPts[0] : bPts[bPts.length - 1];
        const d = Math.hypot(pA.x - pB.x, pA.y - pB.y);
        if (!best || d < best.dist) {
          best = { j, aEnd, bEnd, dist: d };
        }
      }
    }
  }

  if (!best) return;

  const before = captureSnapshot(['mapDef']);
  const bPts = branches[best.j].points;
  const dup = best.dist < 1.0;
  let merged;
  if (best.aEnd === 'end' && best.bEnd === 'start') {
    merged = [...aPts, ...(dup ? bPts.slice(1) : bPts)];
  } else if (best.aEnd === 'end' && best.bEnd === 'end') {
    merged = [...aPts, ...(dup ? bPts.slice(0, -1).reverse() : bPts.slice().reverse())];
  } else if (best.aEnd === 'start' && best.bEnd === 'end') {
    merged = [...bPts, ...(dup ? aPts.slice(1) : aPts)];
  } else {
    merged = [...bPts.slice().reverse(), ...(dup ? aPts.slice(1) : aPts)];
  }

  brA.points = merged.map((p) => ({ ...p }));
  branches.splice(best.j, 1);

  const newIdx = best.j < idx ? idx - 1 : idx;
  for (const pit of state.mapDef.pitStrips || []) {
    if (!Number.isInteger(pit.branchIdx)) continue;
    if (pit.branchIdx === best.j) {
      pit.branchIdx = newIdx;
    } else if (pit.branchIdx > best.j) {
      pit.branchIdx -= 1;
    }
  }

  state.splineTarget = `branch:${newIdx}`;
  splineEditor.selected = null;
  pushUndo(before);
  renderBranchesInspector();
  renderPitsInspector();
  syncSplineTargetControls();
  render2D();
  showToast(`Joined Branch #${idx + 1} with closest Branch #${best.j + 1} (${Math.round(best.dist)}px gap)`, 2400);
}

function flipMainStartDirection() {
  if (!state.mapDef || !Array.isArray(state.mapDef.controlPoints) || state.mapDef.controlPoints.length < 3) return;
  const before = captureSnapshot(['mapDef']);
  const pts = state.mapDef.controlPoints;
  // Keep controlPoints[0] (start/finish anchor) at index 0 and reverse the remaining loop order
  state.mapDef.controlPoints = [pts[0], ...pts.slice(1).reverse()];

  // Mirror main-spline pit strips so they stay at the exact same physical road location
  for (const pit of state.mapDef.pitStrips || []) {
    if (Number.isInteger(pit.branchIdx)) continue;
    const oldStart = Number(pit.tStart) || 0;
    const oldEnd = Number(pit.tEnd) || 0;
    pit.tStart = Math.round((((1 - oldEnd) % 1) + 1) % 1 * 10000) / 10000;
    pit.tEnd = Math.round((((1 - oldStart) % 1) + 1) % 1 * 10000) / 10000;
    pit.lateral = -(Number(pit.lateral) || 0);
  }

  splineEditor.selected = null;
  pushUndo(before);
  renderPitsInspector();
  syncSplineTargetControls();
  viewport3D.snapToStartGrid(state.mapDef);
  render2D();
  showToast('Flipped main spline start line direction', 2000);
}

function makeSelectedPointStartingLine() {
  if (!state.mapDef || !Array.isArray(state.mapDef.controlPoints)) return;
  const info = getSelectedSplinePoint();
  if (!info || info.kind !== 'main') {
    showToast('Select a main spline point first', 2000);
    return;
  }
  if (info.index <= 0) {
    showToast('Selected point is already the starting line', 1800);
    return;
  }

  const pts = state.mapDef.controlPoints;
  const idx = info.index;
  if (idx >= pts.length) return;

  // Find the parametric t of the selected point on the current (pre-rotate) spline
  // so main-spline pit strips can be remapped to the new origin.
  const oldSpline = buildTrackSpline(24, state.mapDef);
  const target = pts[idx];
  let bestT = 0;
  let bestDist = Infinity;
  for (let i = 0; i < oldSpline.length; i++) {
    const d = Math.hypot(oldSpline[i].x - target.x, oldSpline[i].y - target.y);
    if (d < bestDist) {
      bestDist = d;
      bestT = oldSpline[i].t ?? 0;
    }
  }

  const before = captureSnapshot(['mapDef']);
  state.mapDef.controlPoints = [...pts.slice(idx), ...pts.slice(0, idx)];

  // Shift main pit strip params so they stay at the same physical road location
  for (const pit of state.mapDef.pitStrips || []) {
    if (Number.isInteger(pit.branchIdx)) continue;
    const remap = (t) => {
      const v = (((Number(t) || 0) - bestT) % 1 + 1) % 1;
      return Math.round(v * 10000) / 10000;
    };
    pit.tStart = remap(pit.tStart);
    pit.tEnd = remap(pit.tEnd);
  }

  splineEditor.selected = { kind: 'main', index: 0 };
  pushUndo(before);
  renderPitsInspector();
  syncSplineTargetControls();
  viewport3D.snapToStartGrid(state.mapDef);
  render2D();
  showToast(`Moved starting line to former Point #${idx}`, 2200);
}

function renderBranchesInspector() {
  const list = $('branches-list');
  const branches = (state.mapDef && state.mapDef.branches) || [];
  $('branch-count').textContent = String(branches.length);
  list.innerHTML = '';

  branches.forEach((br, idx) => {
    const hw = br.halfWidth ?? 26;
    const wo = br.wallOffset ?? 44;
    const mix = getBranchTerrainMix(br);
    const rockyPct = Math.round(mix * 100);
    const dangerPct = Math.round(clamp(Number(br.danger) || 0, 0, 1) * 100);
    const card = document.createElement('div');
    card.className = 'item-card';
    card.dataset.branchCard = String(idx);
    card.innerHTML = `
      <div class="item-card-head">
        <span>Branch #${idx + 1} (${(br.points || []).length} pts)</span>
        <div class="btn-row">
          <button class="btn btn-sm" data-split-branch="${idx}" data-tooltip="Split this branch into two at the currently selected interior point.">Split</button>
          <button class="btn btn-sm btn-danger" data-del-branch="${idx}" data-tooltip="Delete this alternate branch from the track.">Del</button>
        </div>
      </div>
      <div class="field-row" data-tooltip="Pavement-to-Rocky terrain mix (0% = 100% Pavement, 50% = 50/50 like Main Spline, 100% = 100% Rocky). Drives AI build path picking and stamped surface texture.">
        <label>Terrain Mix <span data-br-mix-label="${idx}">${formatTerrainMixLabel(mix)}</span></label>
        <input type="range" min="0" max="100" value="${rockyPct}" data-br-idx="${idx}" data-br-mix="1" />
      </div>
      <div class="field-row" data-tooltip="AI route danger (0% = safe). Low-quality rigs, weaker drivers and damaged cars avoid dangerous routes; the best rigs and drivers ignore it.">
        <label>Danger <span data-br-danger-label="${idx}">${dangerPct}%</span></label>
        <input type="range" min="0" max="100" value="${dangerPct}" data-br-idx="${idx}" data-br-danger="1" />
      </div>
      <div class="field-row" data-tooltip="Peak hill elevation (world units) added at the branch midpoint as a smooth arch during asset generation.">
        <label>Crest H</label>
        <input type="number" step="0.5" min="0" max="30" value="${br.crestHeight ?? 0}" data-br-idx="${idx}" data-br-key="crestHeight" />
      </div>
      <div class="field-2col">
        <div class="field-row" data-tooltip="Default half-width of the branch road in pixels from its centerline (individual points can override).">
          <label>Half-W</label>
          <input type="number" min="1" max="80" value="${hw}" data-br-idx="${idx}" data-br-key="halfWidth" />
          <input type="range" min="1" max="80" value="${hw}" data-br-idx="${idx}" data-br-slider="halfWidth" />
        </div>
        <div class="field-row" data-tooltip="Default distance in pixels from the branch centerline to its outer boundary walls (individual points can override).">
          <label>Wall Off</label>
          <input type="number" min="18" max="120" value="${wo}" data-br-idx="${idx}" data-br-key="wallOffset" />
          <input type="range" min="18" max="120" value="${wo}" data-br-idx="${idx}" data-br-slider="wallOffset" />
        </div>
      </div>
    `;
    list.appendChild(card);
  });

  list.querySelectorAll('[data-branch-card]').forEach((card) => {
    card.addEventListener('pointerdown', () => {
      const idx = Number(card.dataset.branchCard);
      if (state.splineTarget !== `branch:${idx}`) {
        state.splineTarget = `branch:${idx}`;
        syncSplineTargetControls();
        render2D();
      }
    });
  });

  list.querySelectorAll('[data-split-branch]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      splitBranchAtIndex(Number(btn.dataset.splitBranch));
    });
  });

  list.querySelectorAll('[data-del-branch]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const delIdx = Number(btn.dataset.delBranch);
      const before = captureSnapshot(['mapDef']);
      state.mapDef.branches.splice(delIdx, 1);
      for (const pit of state.mapDef.pitStrips || []) {
        if (!Number.isInteger(pit.branchIdx)) continue;
        if (pit.branchIdx === delIdx) delete pit.branchIdx;
        else if (pit.branchIdx > delIdx) pit.branchIdx -= 1;
      }
      pushUndo(before);
      renderBranchesInspector();
      renderPitsInspector();
      syncSplineTargetControls();
      render2D();
    });
  });

  list.querySelectorAll('[data-br-key]').forEach((el) => {
    el.addEventListener('change', () => {
      const before = captureSnapshot(['mapDef']);
      const idx = Number(el.dataset.brIdx);
      const key = el.dataset.brKey;
      const br = state.mapDef.branches[idx];
      if (!br) return;
      if (el.type === 'checkbox') br[key] = el.checked;
      else if (el.type === 'number') {
        let v = Number(el.value);
        if (key === 'halfWidth') v = clamp(Math.round(Number.isFinite(v) ? v : 26), 1, 80);
        if (key === 'wallOffset') v = clamp(Math.round(v || 44), 18, 120);
        br[key] = v;
        el.value = String(v);
        const slider = list.querySelector(`[data-br-idx="${idx}"][data-br-slider="${key}"]`);
        if (slider) slider.value = String(v);
      } else {
        br[key] = el.value;
      }
      pushUndo(before);
      syncSplineTargetControls();
      render2D();
    });
  });

  list.querySelectorAll('[data-br-slider]').forEach((slider) => {
    let beforeSnap = null;
    slider.addEventListener('pointerdown', () => {
      beforeSnap = captureSnapshot(['mapDef']);
    });
    slider.addEventListener('input', () => {
      if (!beforeSnap) beforeSnap = captureSnapshot(['mapDef']);
      const idx = Number(slider.dataset.brIdx);
      const key = slider.dataset.brSlider;
      const br = state.mapDef.branches[idx];
      if (!br) return;
      const v = Number(slider.value);
      br[key] = v;
      const numInput = list.querySelector(`[data-br-idx="${idx}"][data-br-key="${key}"]`);
      if (numInput) numInput.value = String(v);
      state.splineTarget = `branch:${idx}`;
      syncSplineTargetControls();
      render2D();
    });
    slider.addEventListener('change', () => {
      if (beforeSnap) {
        pushUndo(beforeSnap);
        beforeSnap = null;
      }
    });
  });

  list.querySelectorAll('[data-br-mix]').forEach((slider) => {
    let beforeSnap = null;
    slider.addEventListener('pointerdown', () => {
      beforeSnap = captureSnapshot(['mapDef']);
    });
    slider.addEventListener('input', () => {
      if (!beforeSnap) beforeSnap = captureSnapshot(['mapDef']);
      const idx = Number(slider.dataset.brIdx);
      const br = state.mapDef.branches[idx];
      if (!br) return;
      const mix = clamp(Number(slider.value) / 100, 0, 1);
      br.terrainMix = Math.round(mix * 100) / 100;
      br.surface = br.terrainMix < 0.25 ? 'PAVEMENT' : (br.terrainMix <= 0.75 ? 'DIRT_TRACK' : 'DIRT');
      br.rocky = br.terrainMix >= 0.75;
      const lbl = list.querySelector(`[data-br-mix-label="${idx}"]`);
      if (lbl) lbl.textContent = formatTerrainMixLabel(br.terrainMix);
      state.splineTarget = `branch:${idx}`;
      syncSplineTargetControls();
      render2D();
    });
    slider.addEventListener('change', () => {
      if (beforeSnap) {
        pushUndo(beforeSnap);
        beforeSnap = null;
      }
    });
  });

  list.querySelectorAll('[data-br-danger]').forEach((slider) => {
    let beforeSnap = null;
    slider.addEventListener('pointerdown', () => {
      beforeSnap = captureSnapshot(['mapDef']);
    });
    slider.addEventListener('input', () => {
      if (!beforeSnap) beforeSnap = captureSnapshot(['mapDef']);
      const idx = Number(slider.dataset.brIdx);
      const br = state.mapDef.branches[idx];
      if (!br) return;
      const pct = clamp(Math.round(Number(slider.value) || 0), 0, 100);
      br.danger = pct / 100;
      const lbl = list.querySelector(`[data-br-danger-label="${idx}"]`);
      if (lbl) lbl.textContent = `${pct}%`;
      state.splineTarget = `branch:${idx}`;
      syncSplineTargetControls();
    });
    slider.addEventListener('change', () => {
      if (beforeSnap) {
        pushUndo(beforeSnap);
        beforeSnap = null;
      }
    });
  });
}

function renderPitsInspector() {
  const list = $('pits-list');
  const pits = (state.mapDef && state.mapDef.pitStrips) || [];
  const branches = (state.mapDef && state.mapDef.branches) || [];
  $('pit-count').textContent = String(pits.length);
  list.innerHTML = '';

  pits.forEach((pit, idx) => {
    const hasBranch = Number.isInteger(pit.branchIdx) && pit.branchIdx >= 0 && pit.branchIdx < branches.length;
    const splineOpts = [
      `<option value="main"${!hasBranch ? ' selected' : ''}>Main Spline</option>`,
      ...branches.map((_, bIdx) => `<option value="${bIdx}"${hasBranch && pit.branchIdx === bIdx ? ' selected' : ''}>Branch #${bIdx + 1}</option>`),
    ].join('');
    const card = document.createElement('div');
    card.className = 'item-card';
    card.innerHTML = `
      <div class="item-card-head">
        <span>Pit Strip #${idx + 1}</span>
        <div class="btn-row">
          <button class="btn btn-sm" data-stamp-pit="${idx}" data-tooltip="Stamp this pit strip onto the visual and surface layers.">Stamp</button>
          <button class="btn btn-sm btn-danger" data-del-pit="${idx}" data-tooltip="Delete this pit repair strip from the track.">Del</button>
        </div>
      </div>
      <div class="field-row" data-tooltip="Choose whether this pit repair strip follows the Main Spline or a specific Branch.">
        <label>Spline</label>
        <select data-pit-idx="${idx}" data-pit-branch="1">${splineOpts}</select>
      </div>
      <div class="field-2col">
        <div class="field-row" data-tooltip="Normalized start position along the selected spline (0.00–1.00).">
          <label>tStart</label>
          <input type="number" step="0.01" min="0" max="1" value="${pit.tStart}" data-pit-idx="${idx}" data-pit-key="tStart" />
        </div>
        <div class="field-row" data-tooltip="Normalized end position along the selected spline (0.00–1.00).">
          <label>tEnd</label>
          <input type="number" step="0.01" min="0" max="1" value="${pit.tEnd}" data-pit-idx="${idx}" data-pit-key="tEnd" />
        </div>
      </div>
      <div class="field-2col">
        <div class="field-row" data-tooltip="Lateral offset in pixels from the spline centerline (negative = left side, positive = right side).">
          <label>Lateral</label>
          <input type="number" step="1" min="-80" max="80" value="${pit.lateral}" data-pit-idx="${idx}" data-pit-key="lateral" />
        </div>
        <div class="field-row" data-tooltip="Half-width of the pit repair strip in pixels (total strip width = 2x).">
          <label>Half-Wid</label>
          <input type="number" step="1" min="4" max="30" value="${pit.halfWid ?? 9}" data-pit-idx="${idx}" data-pit-key="halfWid" />
        </div>
      </div>
    `;
    list.appendChild(card);
  });

  list.querySelectorAll('[data-pit-branch]').forEach((sel) => {
    sel.addEventListener('change', () => {
      const before = captureSnapshot(['mapDef']);
      const idx = Number(sel.dataset.pitIdx);
      const pit = state.mapDef.pitStrips[idx];
      if (!pit) return;
      if (sel.value === 'main') {
        delete pit.branchIdx;
      } else {
        pit.branchIdx = Number(sel.value);
      }
      pushUndo(before);
      render2D();
    });
  });

  list.querySelectorAll('[data-stamp-pit]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!state.mapDef) return;
      const idx = Number(btn.dataset.stampPit);
      const before = captureSnapshot(['map', 'surface']);
      const rect = stampPitStripToTrackLayers(state, idx);
      flushDirtyRect(['map', 'surface'], rect);
      pushUndo(before);
      sync3D(false);
      render2D();
      showToast(`Stamped Pit Strip #${idx + 1} onto visual + surface layers`, 2000);
    });
  });

  list.querySelectorAll('[data-del-pit]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const before = captureSnapshot(['mapDef']);
      state.mapDef.pitStrips.splice(Number(btn.dataset.delPit), 1);
      pushUndo(before);
      renderPitsInspector();
      render2D();
    });
  });

  list.querySelectorAll('[data-pit-key]').forEach((el) => {
    el.addEventListener('change', () => {
      const before = captureSnapshot(['mapDef']);
      const idx = Number(el.dataset.pitIdx);
      const key = el.dataset.pitKey;
      if (state.mapDef.pitStrips[idx]) {
        state.mapDef.pitStrips[idx][key] = Number(el.value);
        pushUndo(before);
        render2D();
      }
    });
  });
}

function buildSwatches() {
  const surfWrap = $('surface-swatches');
  surfWrap.innerHTML = '';
  for (const item of SURFACE_PALETTE) {
    const btn = document.createElement('button');
    btn.className = 'swatch-btn';
    btn.dataset.surf = item.type;
    btn.innerHTML = `<span class="swatch-dot" style="background:${item.color}"></span><span>${item.label}</span>`;
    btn.addEventListener('click', () => {
      state.surfaceType = item.type;
      updateSurfaceSwatchUI();
    });
    surfWrap.appendChild(btn);
  }
  updateSurfaceSwatchUI();

  const scWrap = $('scenery-swatches');
  scWrap.innerHTML = '';
  for (const item of SCENERY_PALETTE) {
    const btn = document.createElement('button');
    btn.className = 'swatch-btn';
    btn.dataset.scenery = item.type;
    btn.innerHTML = `<span class="swatch-dot" style="background:${item.color}"></span><span>${item.label}</span>`;
    btn.addEventListener('click', () => {
      state.sceneryType = item.type;
      state.sceneryRadius = item.defaultRadius;
      $('scenery-radius').value = item.defaultRadius;
      $('val-scenery-radius').textContent = String(item.defaultRadius);
      updateScenerySwatchUI();
    });
    scWrap.appendChild(btn);
  }
  updateScenerySwatchUI();
}

function updateSurfaceSwatchUI() {
  document.querySelectorAll('#surface-swatches .swatch-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.surf === state.surfaceType);
  });
}

function updateScenerySwatchUI() {
  document.querySelectorAll('#scenery-swatches .swatch-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.scenery === state.sceneryType);
  });
}

// ---------------------------------------------------------------------------
// Workspace modes: Editing, Studio, Chunks
// ---------------------------------------------------------------------------
// Everything that belongs to the open map. Chunks mode puts its own canvas in these fields, so
// the map waits here with its undo history until Editing or Studio is picked again.
const MAP_DOCUMENT_KEYS = [
  'source', 'fileTargets', 'mapDef', 'dirty', 'width', 'height',
  'mapCanvas', 'mapCtx', 'mapImageData',
  'surfaceCanvas', 'surfaceCtx', 'surfaceImageData',
  'heightCanvas', 'heightCtx', 'heightImageData', 'heightFloat',
  'gradeRecords', 'gradeAnswers', 'lastGradeStats',
  'heightHeatCanvas', 'heightHeatCtx', 'heightHeatImageData', 'heightHeatChunks',
  'mudCanvas', 'mudCtx', 'mudImageData',
  'floodViewCanvas', 'floodViewCtx', 'floodViewUsed', 'floodViewDirty',
  'sceneryCanvas', 'sceneryCtx', 'sceneryImageData',
  'actualSceneryCanvas', 'actualSceneryCtx', 'actualSceneryImageData', 'actualSceneryChunks',
  'waterLevelMap', 'splineTarget', 'view', 'undoStack', 'redoStack',
];
const CAMERA_KEYS = ['x', 'y', 'z', 'angle', 'pitchY'];
let parkedMap = null;

const pick = (obj, keys) => Object.fromEntries(keys.map((k) => [k, obj[k]]));

function clearSelections() {
  gateTool.select(-1);
  cameraTool.select(-1);
  for (const { tool } of Object.values(PROP_TOOLS)) tool.select(-1);
}

/** Start a fresh document: no undo history, grading records or selection from the last one. */
function resetDocument() {
  state.undoStack = [];
  state.redoStack = [];
  state.gradeRecords = new Map();
  state.gradeAnswers = new Map();
  resetGradeState();
  state.splineTarget = 'main';
  clearSelections();
}

function parkMap() {
  clearSelections();
  parkedMap = { fields: pick(state, MAP_DOCUMENT_KEYS), camera: pick(viewport3D.camera, CAMERA_KEYS) };
  state.mapDef = null; // the canvas takes no input until the chunk grid is on it
  state.mapCanvas = null;
  state.view = { ...state.view };
  resetDocument();
  ctx2D.clearRect(0, 0, canvas2D.width, canvas2D.height);
}

function unparkMap() {
  resetDocument();
  Object.assign(state, parkedMap.fields);
  Object.assign(viewport3D.camera, parkedMap.camera);
  parkedMap = null;
  state.heightGen++;
  if (!state.mapDef) return;
  populateInspector();
  updateStatusSource();
  sync3D(true);
}

async function setUiMode(next) {
  if (!isUiMode(next) || next === state.uiMode) return;
  if (mapJobs) {
    showToast('Wait for the map to finish loading or saving', 2200);
    return;
  }
  cancelGradeSession();
  const previous = state.uiMode;
  state.toolByUiMode[previous] = state.mode;
  if (next === 'chunk') {
    propsTool.leaveMapOnlyKind();
    parkMap();
  }
  state.uiMode = next;
  if (previous === 'chunk') unparkMap();
  storeUiMode(next);
  applyUiLayout(next);
  setMode(toolForUiMode(next, state.toolByUiMode[next]));
  resize2DCanvas();
  if (next === 'chunk') await chunkEditor.enter();
}

function setMode(mode) {
  if (mode !== 'spline') cancelGradeSession();
  state.mode = mode;
  document.querySelectorAll('#mode-buttons .mode-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.mode === mode);
  });
  document.querySelectorAll('.tool-section').forEach((sec) => {
    sec.classList.toggle('hidden', sec.dataset.forMode !== mode);
  });

  // Auto-enable helpful layer visibility when switching to height/mud/scenery/spline
  if (mode === 'height' && !state.layers.height.visible) {
    setLayerVis('height', true);
  } else if (mode === 'mud' && !state.layers.mud.visible) {
    setLayerVis('mud', true);
  } else if (mode === 'scenery' && !state.layers.scenery.visible) {
    setLayerVis('scenery', true);
  } else if (mode === 'spline' && !state.layers.spline.visible) {
    setLayerVis('spline', true);
  } else if (mode === 'structure' && !state.layers.structures.visible) {
    setLayerVis('structures', true);
  }
  if (mode === 'structure') structureTool.syncPanel();
  if (mode === 'props') propsTool.onEnter();
  else soundEmitterTool.stopPreview();
  if (mode === 'gates') gateTool.syncPanel();
  if (mode === 'cutcam') cameraTool.syncPanel();
  if (mode === 'spline') scheduleGradePreview();
  doodadPanel.render();
  render2D();
}

function setLayerVis(key, visible) {
  state.layers[key].visible = visible;
  const cb = document.querySelector(`[data-layer-vis="${key}"]`);
  if (cb) cb.checked = visible;
}

function bindUI() {
  buildSwatches();

  // Mode buttons
  document.querySelectorAll('#mode-buttons .mode-btn').forEach((btn) => {
    btn.addEventListener('click', () => setMode(btn.dataset.mode));
  });

  // Brush shape & square angle controls
  document.querySelectorAll('#brush-shape-buttons .sub-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.brushShape = btn.dataset.bshape;
      document.querySelectorAll('#brush-shape-buttons .sub-btn').forEach((b) => {
        b.classList.toggle('active', b.dataset.bshape === state.brushShape);
      });
      $('brush-angle-row').classList.toggle('hidden', state.brushShape !== 'square');
      render2D();
    });
  });
  $('brush-angle').addEventListener('input', (e) => {
    state.brushAngleDeg = clamp(Number(e.target.value), 0, 90);
    $('val-brush-angle').textContent = String(state.brushAngleDeg);
    render2D();
  });

  // Track brush controls
  document.querySelectorAll('#track-tool-buttons .sub-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.trackTool = btn.dataset.ttool;
      document.querySelectorAll('#track-tool-buttons .sub-btn').forEach((b) => {
        b.classList.toggle('active', b.dataset.ttool === state.trackTool);
      });
      render2D();
    });
  });
  $('track-paint-target').addEventListener('change', (e) => {
    state.trackPaintTarget = e.target.value;
  });
  $('track-radius').addEventListener('input', (e) => {
    state.trackRadius = Number(e.target.value);
    $('val-track-radius').textContent = e.target.value;
  });
  $('track-hardness').addEventListener('input', (e) => {
    state.trackHardness = Number(e.target.value) / 100;
    $('val-track-hardness').textContent = e.target.value;
  });

  // Heightmap tool controls
  document.querySelectorAll('#height-tool-buttons .sub-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.heightTool = btn.dataset.htool;
      document.querySelectorAll('#height-tool-buttons .sub-btn').forEach((b) => {
        b.classList.toggle('active', b.dataset.htool === state.heightTool);
      });
      const isGrad = state.heightTool === 'linear' || state.heightTool === 'radial';
      const isPlateau = state.heightTool === 'plateau';
      $('height-brush-opts').classList.toggle('hidden', isGrad);
      $('height-grad-opts').classList.toggle('hidden', !isGrad);
      $('grad-width-row').classList.toggle('hidden', state.heightTool !== 'linear');
      $('height-hardness-row').classList.toggle('hidden', !isPlateau);
      $('height-peak-width-row').classList.toggle('hidden', !['raise', 'lower'].includes(state.heightTool));
      $('height-noise-scale-row').classList.toggle('hidden', state.heightTool !== 'noise');
      $('height-target-row')?.classList.toggle('hidden', isPlateau || isGrad);
      $('height-plateau-hint')?.classList.toggle('hidden', !isPlateau);
    });
  });
  $('height-radius').addEventListener('input', (e) => {
    state.heightRadius = Number(e.target.value);
    $('val-height-radius').textContent = e.target.value;
  });
  $('height-strength').addEventListener('input', (e) => {
    state.heightStrength = Number(e.target.value) / 100;
    $('val-height-strength').textContent = e.target.value;
  });
  $('height-hardness').addEventListener('input', (e) => {
    state.heightHardness = Number(e.target.value) / 100;
    $('val-height-hardness').textContent = e.target.value;
  });
  $('height-peak-width').addEventListener('input', (e) => {
    state.heightPeakWidth = Number(e.target.value) / 100;
    $('val-height-peak-width').textContent = e.target.value;
  });
  $('height-noise-scale').addEventListener('input', (e) => {
    state.heightNoiseScale = Number(e.target.value);
    $('val-height-noise-scale').textContent = e.target.value;
  });
  $('height-target').addEventListener('change', (e) => {
    state.heightTarget = Number(e.target.value);
  });
  $('grad-start-h').addEventListener('change', (e) => { state.gradStartH = Number(e.target.value); });
  $('grad-end-h').addEventListener('change', (e) => { state.gradEndH = Number(e.target.value); });
  $('grad-strip-width').addEventListener('change', (e) => { state.gradStripWidth = Number(e.target.value); });
  $('grad-blend-mode').addEventListener('change', (e) => { state.gradBlendMode = e.target.value; });
  $('grad-auto-sample').addEventListener('change', (e) => { state.gradAutoSample = e.target.checked; });
  $('global-wall-mask').addEventListener('change', (e) => {
    state.heightWallMask = e.target.value;
  });
  $('height-vis-mode').addEventListener('change', (e) => {
    state.heightVisMode = e.target.value;
    render2D();
  });

  // Mud controls
  document.querySelectorAll('#mud-tool-buttons .sub-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.mudTool = btn.dataset.mud;
      document.querySelectorAll('#mud-tool-buttons .sub-btn').forEach((b) => {
        b.classList.toggle('active', b.dataset.mud === state.mudTool);
      });
    });
  });
  $('mud-radius').addEventListener('input', (e) => {
    state.mudRadius = Number(e.target.value);
    $('val-mud-radius').textContent = e.target.value;
  });

  // Scenery radius & OOB scatter
  $('scenery-radius').addEventListener('input', (e) => {
    state.sceneryRadius = Number(e.target.value);
    $('val-scenery-radius').textContent = e.target.value;
  });
  $('btn-scatter-oob-scenery')?.addEventListener('click', () => {
    if (!state.mapDef) return;
    const before = captureSnapshot(['scenery']);
    const { placedCount, rect } = scatterOobScenery(state);
    if (placedCount > 0 && rect) {
      flushDirtyRect(['scenery'], rect);
      pushUndo(before);
      sync3D(true);
      render2D();
      showToast(`Scattered ${placedCount} scenery items in Out-of-Bounds area`, 2200);
    } else {
      showToast('No open Out-of-Bounds space available for scenery', 2200);
    }
  });

  // Layer visibility & opacity
  document.querySelectorAll('[data-layer-vis]').forEach((cb) => {
    cb.addEventListener('change', () => {
      state.layers[cb.dataset.layerVis].visible = cb.checked;
      render2D();
    });
  });
  document.querySelectorAll('[data-layer-op]').forEach((slider) => {
    slider.addEventListener('input', () => {
      state.layers[slider.dataset.layerOp].opacity = Number(slider.value) / 100;
      render2D();
    });
  });

  // Topbar actions
  $('btn-load-map').addEventListener('click', () => {
    const val = $('map-select').value;
    if (!val || !val.includes(':')) return;
    const [source, id] = val.split(':');
    loadMap(source, id);
  });

  $('btn-new-map').addEventListener('click', () => {
    $('new-map-id').value = '';
    $('new-map-name').value = '';
    $('modal-new').classList.remove('hidden');
  });
  $('btn-confirm-new').addEventListener('click', () => {
    const id = $('new-map-id').value.trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9-_]{0,63}$/.test(id)) {
      showToast('Enter a valid lowercase ID (e.g. desert-loop)', 2800);
      return;
    }
    const name = $('new-map-name').value.trim() || id.toUpperCase();
    const size = Number($('new-map-size').value) || 1024;
    const maxHeight = Number($('new-map-maxh').value) || 44;
    const starterSurface = $('new-map-surface').value;
    $('modal-new').classList.add('hidden');
    createNewCustomMap({ id, name, size, maxHeight, starterSurface });
  });

  $('btn-save-custom').addEventListener('click', () => {
    if (!state.mapDef) return;
    if (state.source === 'custom') {
      saveCustomMap(state.mapDef.id);
    } else {
      $('save-as-id').value = `${state.mapDef.id}-custom`;
      $('modal-save-as').classList.remove('hidden');
    }
  });

  $('btn-save-as-custom').addEventListener('click', () => {
    if (!state.mapDef) return;
    $('save-as-id').value = state.source === 'custom' ? state.mapDef.id : `${state.mapDef.id}-custom`;
    $('modal-save-as').classList.remove('hidden');
  });

  $('btn-confirm-save-as').addEventListener('click', () => {
    const id = $('save-as-id').value.trim().toLowerCase();
    $('modal-save-as').classList.add('hidden');
    saveCustomMap(id);
  });

  $('btn-overwrite-game').addEventListener('click', () => {
    if (state.source !== 'game' || !state.mapDef) return;
    const ul = $('overwrite-file-list');
    ul.innerHTML = '';
    for (const file of Object.values(state.fileTargets)) {
      const li = document.createElement('li');
      li.textContent = file;
      ul.appendChild(li);
    }
    $('modal-overwrite').classList.remove('hidden');
  });

  $('btn-confirm-overwrite').addEventListener('click', () => {
    $('modal-overwrite').classList.add('hidden');
    overwriteGameMap();
  });

  document.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', () => {
      $(btn.dataset.closeModal).classList.add('hidden');
    });
  });

  $('btn-undo').addEventListener('click', doUndo);
  $('btn-redo').addEventListener('click', doRedo);
  $('btn-fit-view').addEventListener('click', fit2DView);

  // 3D viewport buttons
  document.querySelectorAll('#ui-mode-switch [data-ui-mode]').forEach((btn) => {
    btn.addEventListener('click', () => setUiMode(btn.dataset.uiMode));
  });
  applyUiLayout(state.uiMode);

  $('btn-weather-doodad')?.addEventListener('click', () => {
    state.weatherDoodadOpen = !state.weatherDoodadOpen;
    $('doodad-bindings-weather')?.classList.toggle('hidden', !state.weatherDoodadOpen);
    doodadPanel.render();
  });

  $('btn-toggle-3d').addEventListener('click', () => {
    const pane = $('viewport-3d-pane');
    const willShow = pane.classList.contains('hidden');
    pane.classList.toggle('hidden', !willShow);
    $('btn-toggle-3d').classList.toggle('btn-active', willShow);
    viewport3D.setVisible(willShow);
    resize2DCanvas();
  });

  $('btn-expand-3d').addEventListener('click', () => {
    const pane = $('viewport-3d-pane');
    const exp = pane.classList.toggle('expanded');
    $('btn-expand-3d').textContent = exp ? 'Dock' : 'Expand';
  });

  $('vp3d-weather').addEventListener('change', (e) => {
    viewport3D.setWeather(e.target.value);
  });

  const snapStart = () => {
    viewport3D.snapToStartGrid(state.mapDef);
    render2D();
  };
  $('btn-snap-start').addEventListener('click', snapStart);
  $('btn-snap-start-left').addEventListener('click', snapStart);

  // Stamp the active spline: road grading (heights) + Terrain Mix surface / visual paint.
  $('btn-stamp-spline').addEventListener('click', () => commitSplineStamp());
  $('btn-grade-discard')?.addEventListener('click', () => discardGradePreview());
  $('chk-grade-preview')?.addEventListener('change', () => scheduleGradePreview());
  $('chk-stamp-grade')?.addEventListener('change', () => scheduleGradePreview());
  $('chk-stamp-walls')?.addEventListener('change', () => scheduleGradePreview());
  $('spline-wallheight')?.addEventListener('change', (e) => {
    if (!state.mapDef) return;
    const v = clamp(Number(e.target.value), 0, WALL_HEIGHT_MAX);
    const next = Number.isFinite(v) ? Math.round(v * 10) / 10 : ratioWallHeight(state.mapDef);
    if (Math.abs(next - ratioWallHeight(state.mapDef)) < 1e-6) {
      syncWallHeightControls();
      return;
    }
    const before = captureSnapshot(['mapDef']);
    state.mapDef.wallHeight = next;
    syncWallHeightControls();
    pushUndo(before);
    scheduleGradePreview();
  });
  $('btn-remove-walls')?.addEventListener('click', () => {
    if (!state.mapDef) return;
    cancelGradeSession();
    const target = state.splineTarget || 'main';
    const before = captureSnapshot(['height']);
    const res = removeSplineWallHeights(state, target);
    if (!res || !res.count) {
      showToast(`No walls to flatten on ${splineLabel(target)}`, 2000);
      return;
    }
    flushHeightRect(res.rect);
    pushUndo(before);
    sync3D(true);
    render2D();
    showToast(`Flattened ${res.count} wall pixels on ${splineLabel(target)}`, 2200);
  });

  const applyMaxHeightChange = (rawVal) => {
    if (!state.mapDef) return;
    cancelGradeSession();
    const newMaxH = clamp(Number(rawVal) || 44, 4, 300);
    const oldMaxH = Math.max(1, Number(state.mapDef.maxHeight) || 44);
    if (Math.abs(newMaxH - oldMaxH) < 1e-4) {
      $('meta-maxheight').value = newMaxH;
      $('height-maxheight').value = newMaxH;
      syncWallHeightControls();
      return;
    }

    // Preserve the grayscale heightmap PNG ratios (0..255) and rescale world-unit heightFloat
    const before = captureSnapshot(['mapDef', 'height']);
    const scale = newMaxH / oldMaxH;
    state.mapDef.maxHeight = newMaxH;
    if (state.heightFloat) {
      for (let i = 0; i < state.heightFloat.length; i++) {
        state.heightFloat[i] = clamp(state.heightFloat[i] * scale, 0, newMaxH);
      }
      syncHeightFloatToImageData(state, 0, 0, state.width - 1, state.height - 1);
      state.heightCtx.putImageData(state.heightImageData, 0, 0);
      markDerivedLayersDirty(null);
    }

    $('meta-maxheight').value = newMaxH;
    $('height-maxheight').value = newMaxH;
    $('val-height-ratio').textContent = `${(newMaxH / heightLevelsOf(state.mapDef)).toFixed(3)} u/lvl`;
    syncWallHeightControls();

    pushUndo(before);
    sync3D(true);
    render2D();
    showToast(`Max Height set to ${newMaxH} (${(newMaxH / heightLevelsOf(state.mapDef)).toFixed(3)} u/lvl)`, 1800);
  };

  // Inspector metadata bindings
  const bindMeta = (elId, key, isNum = false) => {
    $(elId).addEventListener('change', (e) => {
      if (!state.mapDef) return;
      const before = captureSnapshot(['mapDef']);
      state.mapDef[key] = isNum ? Number(e.target.value) : e.target.value;
      pushUndo(before);
      sync3D(false);
      render2D();
    });
  };
  bindMeta('meta-name', 'name');
  bindMeta('meta-badge', 'badge');
  bindMeta('meta-subtitle', 'subtitle');
  bindMeta('meta-cup', 'cup');
  bindMeta('meta-laps', 'laps', true);
  bindMeta('meta-partime', 'parTime', true);
  $('spline-target').addEventListener('change', (e) => {
    state.splineTarget = e.target.value || 'main';
    syncSplineTargetControls();
    render2D();
  });

  const applyMainRoadMetric = (key, rawVal, metaId, minV, maxV) => {
    if (!state.mapDef) return;
    const v = clamp(Math.round(Number(rawVal) || minV), minV, maxV);
    const before = captureSnapshot(['mapDef']);
    state.mapDef[key] = v;
    $(metaId).value = v;
    syncSplineTargetControls();
    pushUndo(before);
    render2D();
  };
  $('meta-halfwidth').addEventListener('change', (e) => {
    applyMainRoadMetric('trackHalfWidth', e.target.value, 'meta-halfwidth', 12, 120);
  });
  $('meta-walloffset').addEventListener('change', (e) => {
    applyMainRoadMetric('wallOffset', e.target.value, 'meta-walloffset', 20, 180);
  });

  const bindSplineSizingSlider = (sliderId, valId, mainKey, branchKey, mainMetaId, mainRange, branchRange) => {
    let beforeSnap = null;
    const slider = $(sliderId);
    slider.addEventListener('pointerdown', () => {
      if (state.mapDef) beforeSnap = captureSnapshot(['mapDef']);
    });
    slider.addEventListener('input', (e) => {
      if (!state.mapDef) return;
      if (!beforeSnap) beforeSnap = captureSnapshot(['mapDef']);
      const target = getActiveSplineTarget();
      if (target.kind === 'branch') {
        const v = clamp(Math.round(Number(e.target.value) || branchRange[0]), branchRange[0], branchRange[1]);
        target.branch[branchKey] = v;
        $(valId).textContent = String(v);
        const list = $('branches-list');
        const numInput = list.querySelector(`[data-br-idx="${target.idx}"][data-br-key="${branchKey}"]`);
        const brSlider = list.querySelector(`[data-br-idx="${target.idx}"][data-br-slider="${branchKey}"]`);
        if (numInput) numInput.value = String(v);
        if (brSlider) brSlider.value = String(v);
      } else {
        const v = clamp(Math.round(Number(e.target.value) || mainRange[0]), mainRange[0], mainRange[1]);
        state.mapDef[mainKey] = v;
        $(mainMetaId).value = String(v);
        $(valId).textContent = String(v);
      }
      render2D();
    });
    slider.addEventListener('change', () => {
      if (beforeSnap) {
        pushUndo(beforeSnap);
        beforeSnap = null;
      }
    });
  };
  bindSplineSizingSlider('spline-halfwidth', 'val-spline-halfwidth', 'trackHalfWidth', 'halfWidth', 'meta-halfwidth', [12, 120], [1, 80]);
  bindSplineSizingSlider('spline-walloffset', 'val-spline-walloffset', 'wallOffset', 'wallOffset', 'meta-walloffset', [20, 180], [18, 120]);

  // Route danger (AI risk) of the active spline: mainDanger on the map, danger on a branch.
  {
    let beforeSnap = null;
    const slider = $('spline-danger');
    slider.addEventListener('pointerdown', () => {
      if (state.mapDef) beforeSnap = captureSnapshot(['mapDef']);
    });
    slider.addEventListener('input', (e) => {
      if (!state.mapDef) return;
      if (!beforeSnap) beforeSnap = captureSnapshot(['mapDef']);
      const pct = clamp(Math.round(Number(e.target.value) || 0), 0, 100);
      const target = getActiveSplineTarget();
      if (target.kind === 'branch') {
        target.branch.danger = pct / 100;
        const brSlider = $('branches-list').querySelector(`[data-br-idx="${target.idx}"][data-br-danger="1"]`);
        if (brSlider) brSlider.value = String(pct);
        const brLabel = $('branches-list').querySelector(`[data-br-danger-label="${target.idx}"]`);
        if (brLabel) brLabel.textContent = `${pct}%`;
      } else {
        state.mapDef.mainDanger = pct / 100;
      }
      $('val-spline-danger').textContent = `${pct}%`;
    });
    slider.addEventListener('change', () => {
      if (beforeSnap) {
        pushUndo(beforeSnap);
        beforeSnap = null;
      }
    });
  }

  // Road grading controls: stored per spline in `grade`, unchecked features keep their values.
  const editActiveGrade = (mutate) => {
    const target = getActiveSplineTarget();
    const host = target.kind === 'branch' ? target.branch : state.mapDef;
    const g = normalizeGrade(host.grade);
    mutate(g);
    host.grade = g;
    syncGradeControls();
    syncSelectedPointControls();
    scheduleGradePreview();
    render2D();
  };
  const bindGradeCheckbox = (id, key) => {
    $(id)?.addEventListener('change', (e) => {
      if (!state.mapDef) return;
      const before = captureSnapshot(['mapDef']);
      editActiveGrade((g) => {
        g[key] = Boolean(e.target.checked);
      });
      pushUndo(before);
    });
  };
  const bindGradeSlider = (id, toValue) => {
    const el = $(id);
    if (!el) return;
    let beforeSnap = null;
    el.addEventListener('pointerdown', () => {
      if (state.mapDef) beforeSnap = captureSnapshot(['mapDef']);
    });
    el.addEventListener('input', (e) => {
      if (!state.mapDef) return;
      if (!beforeSnap) beforeSnap = captureSnapshot(['mapDef']);
      editActiveGrade((g) => toValue(g, Number(e.target.value)));
    });
    el.addEventListener('change', () => {
      if (beforeSnap) {
        pushUndo(beforeSnap);
        beforeSnap = null;
      }
    });
  };
  bindGradeCheckbox('chk-grade-smooth', 'smooth');
  bindGradeCheckbox('chk-grade-bank', 'bank');
  bindGradeSlider('grade-smooth-strength', (g, v) => {
    g.smoothStrength = clamp(Math.round(v) / 100, 0, 1);
  });
  bindGradeSlider('grade-cut', (g, v) => {
    g.cutDepth = clamp(Math.round(v * 2) / 2, 0, CUT_DEPTH_MAX);
  });
  bindGradeSlider('grade-taper', (g, v) => {
    g.cutTaper = clamp(Math.round(v), 0, CUT_TAPER_MAX);
  });
  // Any other spline-panel or branch-inspector edit (widths, offsets, split/join, flip...) re-runs
  // an open preview; a no-op when the preview is off.
  const splinePanel = document.querySelector('[data-for-mode="spline"]');
  if (splinePanel) {
    splinePanel.addEventListener('input', () => scheduleGradePreview());
    splinePanel.addEventListener('click', (e) => {
      if (e.target && e.target.tagName === 'BUTTON' && e.target.id !== 'btn-stamp-spline' && e.target.id !== 'btn-grade-discard') {
        scheduleGradePreview();
      }
    });
  }
  const branchesList = $('branches-list');
  if (branchesList) {
    branchesList.addEventListener('input', () => scheduleGradePreview());
    branchesList.addEventListener('change', () => scheduleGradePreview());
  }

  const bindPointSizingSlider = (sliderId, valId, propKey) => {
    let beforeSnap = null;
    const slider = $(sliderId);
    if (!slider) return;
    slider.addEventListener('pointerdown', () => {
      if (state.mapDef) beforeSnap = captureSnapshot(['mapDef']);
    });
    slider.addEventListener('input', (e) => {
      const info = getSelectedSplinePoint();
      if (!info) return;
      if (!beforeSnap) beforeSnap = captureSnapshot(['mapDef']);
      const range = propKey === 'halfWidth' ? info.hwRange : info.woRange;
      const v = clamp(Math.round(Number(e.target.value) || range[0]), range[0], range[1]);
      info.pt[propKey] = v;
      $(valId).textContent = String(v);
      $('selected-point-label').textContent = `${info.label} (Custom)`;
      render2D();
    });
    slider.addEventListener('change', () => {
      if (beforeSnap) {
        pushUndo(beforeSnap);
        beforeSnap = null;
      }
    });
  };
  bindPointSizingSlider('point-halfwidth', 'val-point-halfwidth', 'halfWidth');
  bindPointSizingSlider('point-walloffset', 'val-point-walloffset', 'wallOffset');

  {
    let beforeSnap = null;
    const mxSlider = $('point-terrainmix');
    if (mxSlider) {
      mxSlider.addEventListener('pointerdown', () => {
        if (state.mapDef) beforeSnap = captureSnapshot(['mapDef']);
      });
      mxSlider.addEventListener('input', (e) => {
        const info = getSelectedSplinePoint();
        if (!info) return;
        if (!beforeSnap) beforeSnap = captureSnapshot(['mapDef']);
        const mix = Math.round(clamp(Number(e.target.value) / 100, 0, 1) * 100) / 100;
        info.pt.terrainMix = mix;
        $('val-point-terrainmix').textContent = formatTerrainMixLabel(mix);
        $('selected-point-label').textContent = `${info.label} (Custom)`;
        render2D();
      });
      mxSlider.addEventListener('change', () => {
        if (beforeSnap) {
          pushUndo(beforeSnap);
          beforeSnap = null;
        }
      });
    }
  }

  {
    let beforeSnap = null;
    const bkSlider = $('point-bank');
    if (bkSlider) {
      bkSlider.addEventListener('pointerdown', () => {
        if (state.mapDef) beforeSnap = captureSnapshot(['mapDef']);
      });
      bkSlider.addEventListener('input', (e) => {
        const info = getSelectedSplinePoint();
        if (!info) return;
        if (!beforeSnap) beforeSnap = captureSnapshot(['mapDef']);
        const bank = Math.round(clamp(Number(e.target.value) || 0, 0, SPLINE_BANK_MAX) * 2) / 2;
        if (bank > 0) info.pt.bank = bank;
        else delete info.pt.bank;
        const hw = Number.isFinite(Number(info.pt.halfWidth)) ? Number(info.pt.halfWidth) : info.defHalfW;
        $('val-point-bank').textContent = formatBankLabel(bank, hw);
        syncSelectedPointControls();
        scheduleGradePreview();
        render2D();
      });
      bkSlider.addEventListener('change', () => {
        if (beforeSnap) {
          pushUndo(beforeSnap);
          beforeSnap = null;
        }
      });
    }
  }

  $('btn-reset-point-sizing')?.addEventListener('click', () => {
    const info = getSelectedSplinePoint();
    if (!info) return;
    const before = captureSnapshot(['mapDef']);
    delete info.pt.halfWidth;
    delete info.pt.wallOffset;
    delete info.pt.terrainMix;
    delete info.pt.bank;
    pushUndo(before);
    syncSelectedPointControls();
    scheduleGradePreview();
    render2D();
  });

  $('btn-make-start-line')?.addEventListener('click', () => {
    makeSelectedPointStartingLine();
  });

  $('btn-flip-start-dir')?.addEventListener('click', () => {
    if (getActiveSplineTarget().kind !== 'main') return;
    flipMainStartDirection();
  });

  $('btn-split-active-branch')?.addEventListener('click', () => {
    const target = getActiveSplineTarget();
    if (target.kind !== 'branch') return;
    splitBranchAtIndex(target.idx);
  });

  $('btn-join-closest-branch')?.addEventListener('click', () => {
    const target = getActiveSplineTarget();
    if (target.kind !== 'branch') return;
    joinClosestBranch(target.idx);
  });

  $('meta-maxheight').addEventListener('change', (e) => applyMaxHeightChange(e.target.value));
  $('height-maxheight').addEventListener('change', (e) => applyMaxHeightChange(e.target.value));

  // Add Branch / Add Pit Strip
  $('btn-add-branch').addEventListener('click', () => {
    if (!state.mapDef) return;
    const before = captureSnapshot(['mapDef']);
    const c = state.width * 0.5;
    state.mapDef.branches.push({
      terrainMix: 0.75,
      surface: 'DIRT',
      halfWidth: 26,
      wallOffset: 44,
      rocky: true,
      windingLow: false,
      crestHeight: 5,
      danger: 0,
      points: [
        { x: Math.round(c - 120), y: Math.round(c - 60) },
        { x: Math.round(c), y: Math.round(c) },
        { x: Math.round(c + 120), y: Math.round(c + 60) },
      ],
    });
    state.splineTarget = `branch:${state.mapDef.branches.length - 1}`;
    pushUndo(before);
    renderBranchesInspector();
    syncSplineTargetControls();
    setMode('spline');
    render2D();
  });

  $('btn-add-pit').addEventListener('click', () => {
    if (!state.mapDef) return;
    const before = captureSnapshot(['mapDef']);
    state.mapDef.pitStrips.push({
      tStart: 0.02,
      tEnd: 0.10,
      lateral: 26,
      halfWid: 9,
    });
    pushUndo(before);
    renderPitsInspector();
    render2D();
  });

  window.addEventListener('resize', resize2DCanvas);
  bindTooltips();
}

function bindTooltips() {
  const tip = $('param-tooltip');
  if (!tip) return;

  let activeTarget = null;

  const positionTooltip = (target) => {
    const rect = target.getBoundingClientRect();
    const tipRect = tip.getBoundingClientRect();
    const pad = 8;

    // Prefer placing to the left of the right sidebar so it never covers inputs
    let left = rect.left - tipRect.width - 10;
    let top = rect.top + (rect.height - tipRect.height) * 0.5;

    if (left < pad) {
      left = Math.min(window.innerWidth - tipRect.width - pad, Math.max(pad, rect.left));
      top = rect.top - tipRect.height - 8;
      if (top < pad) {
        top = rect.bottom + 8;
      }
    }

    top = Math.max(pad, Math.min(window.innerHeight - tipRect.height - pad, top));
    tip.style.left = `${Math.round(left)}px`;
    tip.style.top = `${Math.round(top)}px`;
  };

  const show = (target) => {
    const text = target?.dataset?.tooltip;
    if (!text) return;
    activeTarget = target;
    tip.textContent = text;
    tip.classList.remove('hidden');
    positionTooltip(target);
  };

  const hide = () => {
    activeTarget = null;
    tip.classList.add('hidden');
  };

  document.addEventListener('pointerover', (e) => {
    const target = e.target?.closest?.('[data-tooltip]');
    if (target) {
      if (target !== activeTarget) show(target);
    } else if (activeTarget) {
      hide();
    }
  });

  document.addEventListener('focusin', (e) => {
    const target = e.target?.closest?.('[data-tooltip]');
    if (target) show(target);
  });

  document.addEventListener('focusout', (e) => {
    if (activeTarget && (!e.relatedTarget || !activeTarget.contains(e.relatedTarget))) {
      hide();
    }
  });

  document.addEventListener('scroll', () => {
    if (activeTarget) positionTooltip(activeTarget);
  }, true);

  document.documentElement.addEventListener('pointerleave', hide);
  window.addEventListener('blur', hide);
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
async function boot() {
  bindUI();
  structureTool.bindPanel();
  dummyCarTool.bindPanel();
  flagPoleTool.bindPanel();
  lightPostTool.bindPanel();
  soundEmitterTool.bindPanel();
  poiZoneTool.bindPanel();
  propsTool.bindPanel();
  gateTool.bindPanel();
  cameraTool.bindPanel();
  doodadPanel.render();
  resize2DCanvas();
  await Promise.all([
    refreshMapList(),
    structureTool.loadTextureList(),
    flagPoleTool.loadImageList(),
    lightPostTool.loadImageList(),
    soundEmitterTool.loadSoundList(),
  ]);
  const firstVal = $('map-select').value;
  if (firstVal && firstVal.includes(':')) {
    const [source, id] = firstVal.split(':');
    await loadMap(source, id);
  }
  await setUiMode(readStoredUiMode());
}

boot().catch((err) => {
  console.error(err);
  showToast(`Init error: ${err.message}`, 5000);
});

window.FullSendMapEditor = {
  state,
  allocateBuffers,
  loadImg,
  showToast,
  fit2DView,
  render2D,
  populateInspector,
  updateStatusSource,
  sync3D,
  setMode,
  setUiMode,
  resetDocument,
  cancelGradeSession,
  flushAllImageDataToCanvases,
  flushDirtyRect,
  syncHeights: (r = { x0: 0, y0: 0, x1: state.width - 1, y1: state.height - 1 }) => syncHeightFloatToImageData(state, r.x0, r.y0, r.x1, r.y1),
  selectedProp: (key) => PROP_TOOLS[key].selected(),
  selectProp: (key, idx) => PROP_TOOLS[key].tool.select(idx),
  lookAt3D({ x, y, angle }) {
    Object.assign(viewport3D.camera, { x, y, angle, pitchY: 0, z: viewport3D.sampleGroundHeight(x, y) + 24 });
    render2D();
  },
  get track3D() {
    return viewport3D.track;
  },
};
chunkEditor = bootChunkEditor(window.FullSendMapEditor);
