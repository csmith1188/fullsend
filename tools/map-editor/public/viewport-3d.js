// Live 3D In-Game Mode 7 Fly-Through Viewport for Full Send Map Editor.
// Reuses public/src/mode7-webgl.js (with 2D Mode7Renderer fallback) and public/src/track.js.

import { SCREEN_W, SCREEN_H, MODE7, weatherUsesMudLayer } from '/shared/config.js';
import { buildTrackSpline } from '/shared/track-data.js';
import { Track } from '/shared/track.js';
import { WebGLMode7Renderer } from '/shared/mode7-webgl.js';
import { Mode7Renderer } from '/shared/mode7.js';
import {
  createBoulderSpriteSheet,
  createTreeSpriteSheet,
  createGrassTuftSpriteSheet,
} from '/shared/assets.js';
import { setStructureTextureBaseUrl } from '/shared/structure-textures.js';
import { setFlagImageBaseUrl } from '/shared/flag-render.js';
import { setLightImageBaseUrl } from '/shared/light-post-render.js';
import { SKY_IMAGE_PATHS, setSkyImages } from '/shared/sky-layers.js';
import { createStormFx, stepStormFx } from '/shared/storm-fx.js';
import { tintTrackMapForWeather } from '/shared/weather-look.js';
import { PoiMarkers } from '/shared/poi-markers.js';
import { poiFromZone } from '/shared/world-pois.js';
import { drawMudWithoutFlood } from './brushes.js';

// The editor serves public/assets/ at /game-assets/
setStructureTextureBaseUrl('/game-assets/structures/');
setFlagImageBaseUrl('/game-assets/flags/');
setLightImageBaseUrl('/game-assets/lights/');

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

export class Viewport3D {
  constructor(canvas, opts = {}) {
    this.canvas = canvas;
    this.canvas.width = SCREEN_W;
    this.canvas.height = SCREEN_H;
    this.onCameraMove = opts.onCameraMove || null;
    this.onStatusChange = opts.onStatusChange || null;

    this.sheets = {
      boulderSheet: createBoulderSpriteSheet(),
      treeSheet: createTreeSpriteSheet(),
      grassTuftSheet: createGrassTuftSpriteSheet(),
    };
    this._poiMarkers = new PoiMarkers();
    this.weather = 'clear';
    this.active = true;
    this.isLooking = false;
    this.hasFocus = false;
    this.keys = new Set();

    this.camera = {
      x: 512,
      y: 512,
      z: 36,
      angle: 0,
      pitchY: 0,
      rumbleY: 0,
      focalLength: MODE7.focalLength,
    };

    this.editorState = null;
    this.track = null;
    this.rainMapCanvas = document.createElement('canvas');
    this.rainMapCtx = this.rainMapCanvas.getContext('2d');
    this.assets = {
      trackMap: null,
      trackHeight: null,
      boulderSheet: this.sheets.boulderSheet,
      treeSheet: this.sheets.treeSheet,
      grassTuftSheet: this.sheets.grassTuftSheet,
    };

    // Vehicle body sprite sheets for dummy cars (tinted per car on first draw)
    this.assets.bodyBaseSheets = {};
    this.assets.suvSheets = new Map();
    this.onCarSheetsLoaded = null;
    this._loadCarSheets();
    this._loadSkyImages();

    this.renderer = null;
    this.backendLabel = 'WebGL 2';
    this._initRenderer();
    this._bindControls();

    this._lastTime = performance.now();
    this._rafId = 0;
    this._startLoop();
  }

  _initRenderer() {
    try {
      this.renderer = new WebGLMode7Renderer(this.canvas, this.assets, null);
      this.backendLabel = 'WebGL 2';
    } catch {
      this.renderer = new Mode7Renderer(this.canvas, this.assets, null);
      this.backendLabel = '2D Canvas';
    }
  }

  _bindControls() {
    let lastX = 0;
    let lastY = 0;

    const releaseLook = () => {
      this.isLooking = false;
      this.canvas.classList.remove('looking');
      if (document.pointerLockElement === this.canvas && document.exitPointerLock) {
        try {
          document.exitPointerLock();
        } catch {
          // ignore
        }
      }
    };

    this.canvas.tabIndex = 0;
    this.canvas.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      this.canvas.focus();
      this.hasFocus = true;
      this.isLooking = true;
      lastX = e.clientX;
      lastY = e.clientY;
      this.canvas.classList.add('looking');
      if (this.canvas.requestPointerLock) {
        try {
          const maybePromise = this.canvas.requestPointerLock();
          if (maybePromise && typeof maybePromise.catch === 'function') {
            maybePromise.catch(() => {});
          }
        } catch {
          // Fallback to relative drag if pointer lock is blocked
        }
      }
      e.preventDefault();
    });

    window.addEventListener('mousemove', (e) => {
      if (!this.isLooking) return;
      const locked = document.pointerLockElement === this.canvas;
      const dx = locked ? (e.movementX || 0) : (e.clientX - lastX);
      const dy = locked ? (e.movementY || 0) : (e.clientY - lastY);
      lastX = e.clientX;
      lastY = e.clientY;

      this.camera.angle += dx * 0.0045;
      this.camera.pitchY = clamp(this.camera.pitchY - dy * 0.45, -220, 175);
      if (this.onCameraMove) this.onCameraMove(this.camera);
    });

    window.addEventListener('mouseup', (e) => {
      if (e.button === 0 && this.isLooking) {
        releaseLook();
      }
    });

    document.addEventListener('pointerlockchange', () => {
      if (document.pointerLockElement === this.canvas && !this.isLooking) {
        // Button was released before async pointer lock completed
        if (document.exitPointerLock) document.exitPointerLock();
      } else if (document.pointerLockElement !== this.canvas && this.isLooking) {
        // User pressed Escape or focus changed while locked
        this.isLooking = false;
        this.canvas.classList.remove('looking');
      }
    });

    this.canvas.addEventListener('focus', () => {
      this.hasFocus = true;
    });
    this.canvas.addEventListener('blur', () => {
      this.hasFocus = false;
      this.keys.clear();
      releaseLook();
    });

    this.canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      const step = e.deltaY < 0 ? 4 : -4;
      this.camera.z = clamp(this.camera.z + step, 6, 260);
      if (this.onCameraMove) this.onCameraMove(this.camera);
    }, { passive: false });

    window.addEventListener('keydown', (e) => {
      // Only fly when 3D viewport is focused or mouse-looking, and never while typing in an input
      const tag = document.activeElement && document.activeElement.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (!this.hasFocus && !this.isLooking) return;

      const k = e.key.toLowerCase();
      if (['w', 'a', 's', 'd', 'q', 'e', 'shift', ' ', 'c'].includes(k)) {
        this.keys.add(k);
        e.preventDefault();
      }
    });

    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.key.toLowerCase());
    });
  }

  setWeather(weatherId) {
    this.weather = weatherId || 'clear';
    if (this.editorState) {
      this.syncFromEditorState(this.editorState, { rebuildScenery: true });
    }
  }

  setVisible(visible) {
    this.active = Boolean(visible);
  }

  /**
   * Sync live editor layer buffers into GPU textures + Track scenery/water pools.
   */
  syncFromEditorState(editorState, opts = {}) {
    this.editorState = editorState;
    if (!editorState) return;
    const { width: w, height: h, mapDef } = editorState;
    const maxHeight = mapDef.maxHeight || 44;
    const isRain = this.weather === 'rain' || this.weather === 'storm';
    const mudOn = weatherUsesMudLayer(this.weather);

    // Composite mud onto visual map when previewing rain or storm weather
    let colorCanvas = editorState.mapCanvas;
    let colorData = editorState.mapImageData.data;
    if (isRain) {
      if (this.rainMapCanvas.width !== w || this.rainMapCanvas.height !== h) {
        this.rainMapCanvas.width = w;
        this.rainMapCanvas.height = h;
      }
      this.rainMapCtx.clearRect(0, 0, w, h);
      this.rainMapCtx.drawImage(editorState.mapCanvas, 0, 0);
      // Flood water is drawn by the renderer as a water plane, not as ground colour
      drawMudWithoutFlood(this.rainMapCtx, editorState);
      colorCanvas = this.rainMapCanvas;
      colorData = this.rainMapCtx.getImageData(0, 0, w, h).data;
    }
    const tinted = tintTrackMapForWeather(
      { width: w, height: h, data: colorData },
      { width: w, height: h, data: editorState.surfaceImageData.data },
      this.weather,
      mudOn ? { width: w, height: h, data: editorState.mudImageData.data } : null
    );
    if (tinted !== colorData && tinted.data !== colorData) {
      colorData = tinted.data;
      colorCanvas = null;
    }

    // Wrap in fresh objects so Mode7WebGLRenderer detects reference change and re-uploads textures
    const trackMapObj = { width: w, height: h, data: colorData, canvas: colorCanvas };
    const trackHeightObj = { width: w, height: h, values: editorState.heightFloat, maxHeight };

    this.assets.trackMap = trackMapObj;
    this.assets.trackHeight = trackHeightObj;

    // Rebuild Track (scenery + waterLevelMap) when requested (on load or scenery/height stroke end)
    if (opts.rebuildScenery !== false || !this.track) {
      const trackSurface = { width: w, height: h, data: editorState.surfaceImageData.data };
      const trackMud = mudOn ? { width: w, height: h, data: editorState.mudImageData.data } : null;
      const trackScenery = { width: w, height: h, data: editorState.sceneryImageData.data };
      try {
        this.track = new Track(trackSurface, trackHeightObj, mapDef, trackMud, trackScenery);
        this.track.setWeather(this.weather);
      } catch {
        this.track = null;
      }
    } else if (this.track) {
      this.track.setWeather(this.weather);
    }

    if (this.renderer && typeof this.renderer.setMapAssets === 'function') {
      this.renderer.setMapAssets(this.assets, this.track ? this.track.waterLevelMap : null);
    } else if (this.renderer) {
      this.renderer.assets = this.assets;
    }
  }

  /** Re-seat + re-mesh structures after an edit without rebuilding the whole Track. */
  updateStructures(mapDef) {
    if (this.track && typeof this.track.setStructures === 'function') {
      this.track.setStructures((mapDef && mapDef.structures) || []);
      // Dummy cars, flag poles and light posts can sit on roofs, so re-seat them too
      this.updateDummyCars(mapDef);
      this.updateFlagPoles(mapDef);
      this.updateLightPosts(mapDef);
    }
  }

  /** Rebuild parked dummy cars (sprites + collision) after an edit. */
  updateDummyCars(mapDef) {
    if (this.track && typeof this.track.setDummyCars === 'function') {
      this.track.setDummyCars((mapDef && mapDef.dummyCars) || []);
    }
  }

  /** Rebuild flag poles (re-seat + collision) after an edit. */
  updateFlagPoles(mapDef) {
    if (this.track && typeof this.track.setFlagPoles === 'function') {
      this.track.setFlagPoles((mapDef && mapDef.flagPoles) || []);
    }
  }

  /** Rebuild light posts (re-seat + collision) after an edit. */
  updateLightPosts(mapDef) {
    if (this.track && typeof this.track.setLightPosts === 'function') {
      this.track.setLightPosts((mapDef && mapDef.lightPosts) || []);
    }
  }

  _loadCarSheets() {
    const bodies = ['suv', 'car', 'cherokee', 'truck', 'minivan'];
    let pending = bodies.length;
    for (const body of bodies) {
      const img = new Image();
      const done = () => {
        pending -= 1;
        if (img.naturalWidth) {
          this.assets.bodyBaseSheets[body] = img;
          if (body === 'suv') this.assets.suvSheetImg = img;
        }
        if (pending === 0) {
          // Drop any fallback tints made before every body sheet arrived
          this.assets.suvSheets.clear();
          if (this.onCarSheetsLoaded) this.onCarSheetsLoaded();
        }
      };
      img.onload = done;
      img.onerror = done;
      img.src = `/game-assets/${body}-sprites.png`;
    }
  }

  _loadSkyImages() {
    const load = (src) =>
      new Promise((resolve) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => resolve(null);
        img.src = src;
      });
    Promise.all(
      SKY_IMAGE_PATHS.map((path) => load(`/game-assets/${path.replace(/^assets\//, '')}`))
    ).then((images) => setSkyImages(images));
  }

  snapToStartGrid(mapDef) {
    if (!mapDef || !Array.isArray(mapDef.controlPoints) || mapDef.controlPoints.length < 3) {
      this.camera.x = (mapDef && mapDef.size ? mapDef.size : 1024) * 0.5;
      this.camera.y = this.camera.x;
      this.camera.z = 40;
      this.camera.angle = 0;
      this.camera.pitchY = 0;
      return;
    }
    const spline = buildTrackSpline(24, mapDef);
    const startPt = spline[0];
    const backDist = 36;
    this.camera.x = startPt.x - startPt.tx * backDist;
    this.camera.y = startPt.y - startPt.ty * backDist;
    this.camera.angle = startPt.heading;
    this.camera.pitchY = 0;
    const groundZ = this.sampleGroundHeight(this.camera.x, this.camera.y);
    this.camera.z = groundZ + (MODE7.camHeight || 20) + 4;
    if (this.onCameraMove) this.onCameraMove(this.camera);
  }

  teleportTo(wx, wy) {
    this.camera.x = wx;
    this.camera.y = wy;
    const groundZ = this.sampleGroundHeight(wx, wy);
    this.camera.z = Math.max(this.camera.z, groundZ + (MODE7.camHeight || 20) + 6);
    if (this.onCameraMove) this.onCameraMove(this.camera);
  }

  sampleGroundHeight(x, y) {
    if (!this.editorState || !this.editorState.heightFloat) return 10;
    const { width: w, height: h, heightFloat } = this.editorState;
    const ix = clamp(Math.floor(x), 0, w - 1);
    const iy = clamp(Math.floor(y), 0, h - 1);
    return heightFloat[iy * w + ix] || 0;
  }

  _stepCamera(dt) {
    if (!this.keys.size) return false;
    const boost = this.keys.has('shift') ? 2.6 : 1.0;
    const moveSpeed = 135 * boost;
    const vertSpeed = 70 * boost;

    const fx = Math.cos(this.camera.angle);
    const fy = Math.sin(this.camera.angle);
    // Right vector (clockwise perpendicular in screen-down Y coords)
    const rx = -fy;
    const ry = fx;

    let fwd = 0;
    let strafe = 0;
    let vert = 0;

    if (this.keys.has('w')) fwd += 1;
    if (this.keys.has('s')) fwd -= 1;
    if (this.keys.has('d')) strafe += 1;
    if (this.keys.has('a')) strafe -= 1;
    if (this.keys.has('e') || this.keys.has(' ')) vert += 1;
    if (this.keys.has('q') || this.keys.has('c')) vert -= 1;

    if (fwd === 0 && strafe === 0 && vert === 0) return false;

    const len = Math.hypot(fwd, strafe);
    if (len > 1) {
      fwd /= len;
      strafe /= len;
    }

    const size = this.editorState ? this.editorState.width : 1024;
    this.camera.x = clamp(this.camera.x + (fx * fwd + rx * strafe) * moveSpeed * dt, -120, size + 120);
    this.camera.y = clamp(this.camera.y + (fy * fwd + ry * strafe) * moveSpeed * dt, -120, size + 120);

    const groundZ = this.sampleGroundHeight(this.camera.x, this.camera.y);
    const minZ = groundZ + 3.5;
    this.camera.z = clamp(this.camera.z + vert * vertSpeed * dt, minZ, 260);
    if (this.onCameraMove) this.onCameraMove(this.camera);
    return true;
  }

  _startLoop() {
    const tick = (now) => {
      const dt = Math.min(0.05, Math.max(0.001, (now - this._lastTime) / 1000));
      this._lastTime = now;

      if (this.active && this.renderer && this.assets.trackMap && this.assets.trackHeight) {
        this._stepCamera(dt);
        const isRain = this.weather === 'rain' || this.weather === 'storm';
        const lightningFlash = this.weather === 'storm'
          ? stepStormFx(this._stormFx || (this._stormFx = createStormFx()), now * 0.001, true)
          : stepStormFx(this._stormFx || (this._stormFx = createStormFx()), now * 0.001, false);
        const zones = this.editorState && this.editorState.mapDef && this.editorState.mapDef.poiZones;
        this.renderer.render(this.camera, [], [], null, {
          // Only the zones really on the map: no stand-in default stops here
          poiMarkers: this._poiMarkers.update(zones && zones.length ? zones.map(poiFromZone) : [], this.track, now * 0.001),
          weather: this.weather,
          isRain,
          lightningFlash,
          scenery: this.track ? this.track.scenery : null,
          structures: this.track ? this.track.structures : null,
          dummyCars: this.track ? this.track.dummyCars : null,
          flagPoles: this.track ? this.track.flagPoles : null,
          lightPosts: this.track ? this.track.lightPosts : null,
          time: now * 0.001,
          waterLevelMap: this.track ? this.track.waterLevelMap : null,
        });
        if (this.onStatusChange) {
          this.onStatusChange(this.camera, this.backendLabel);
        }
      }

      this._rafId = requestAnimationFrame(tick);
    };
    this._rafId = requestAnimationFrame(tick);
  }

  destroy() {
    if (this._rafId) cancelAnimationFrame(this._rafId);
  }
}
