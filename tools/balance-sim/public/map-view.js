// Top-down 2D Map Renderer (minimap-style) for the Balance Simulator.
// Supports zoom/pan, car click selection, highlight ring, speed-color-coded trail,
// and optional surface / height / spline tuning overlays.

import { SURFACE_TYPES } from '/shared/track-data.js';
import { computeBuildTerrainPref, evaluateBranchDesirability } from '/shared/ai.js';

function desirabilityToColor(score, alpha = 0.92) {
  const t = Math.max(0, Math.min(1, Number(score) || 0));
  // 0.0 = Red (#ef4444), 0.5 = Yellow (#facc15), 1.0 = Green (#22c55e)
  let r;
  let g;
  let b;
  if (t < 0.5) {
    const f = t * 2;
    r = Math.round(239 + (250 - 239) * f);
    g = Math.round(68 + (204 - 68) * f);
    b = Math.round(68 + (21 - 68) * f);
  } else {
    const f = (t - 0.5) * 2;
    r = Math.round(250 + (34 - 250) * f);
    g = Math.round(204 + (197 - 204) * f);
    b = Math.round(21 + (94 - 21) * f);
  }
  return `rgba(${r},${g},${b},${alpha})`;
}

function surfaceToTerrainMix(surf) {
  switch (surf) {
    case SURFACE_TYPES.PAVEMENT:
    case SURFACE_TYPES.START_FINISH:
    case SURFACE_TYPES.BOOST:
    case SURFACE_TYPES.PIT_STRIP:
      return 0.0;
    case SURFACE_TYPES.DIRT_TRACK:
      return 0.5;
    case SURFACE_TYPES.DIRT:
      return 0.85;
    case SURFACE_TYPES.OFFROAD:
    case SURFACE_TYPES.MUD:
      return 1.0;
    case SURFACE_TYPES.GRASS:
      return 0.65;
    default:
      return 0.5;
  }
}

const SPEED_STOPS = [
  { mph: 0,   r: 37,  g: 99,  b: 235 }, // Blue (stopped / crawling)
  { mph: 30,  r: 6,   g: 182, b: 212 }, // Cyan (slow corner / climb)
  { mph: 55,  r: 34,  g: 197, b: 94  }, // Green (cruise)
  { mph: 80,  r: 250, g: 204, b: 21  }, // Yellow (fast)
  { mph: 100, r: 249, g: 115, b: 22  }, // Orange (very fast)
  { mph: 115, r: 239, g: 68,  b: 68  }, // Red (top speed / boost)
];

export function speedToColor(mph, alpha = 1) {
  const v = Math.max(0, Number(mph) || 0);
  if (v <= SPEED_STOPS[0].mph) {
    const s = SPEED_STOPS[0];
    return `rgba(${s.r},${s.g},${s.b},${alpha})`;
  }
  for (let i = 1; i < SPEED_STOPS.length; i++) {
    const a = SPEED_STOPS[i - 1];
    const b = SPEED_STOPS[i];
    if (v <= b.mph) {
      const t = (v - a.mph) / Math.max(1, b.mph - a.mph);
      const r = Math.round(a.r + (b.r - a.r) * t);
      const g = Math.round(a.g + (b.g - a.g) * t);
      const bl = Math.round(a.b + (b.b - a.b) * t);
      return `rgba(${r},${g},${bl},${alpha})`;
    }
  }
  const last = SPEED_STOPS[SPEED_STOPS.length - 1];
  return `rgba(${last.r},${last.g},${last.b},${alpha})`;
}

const INTEGRITY_STOPS = [
  { pct: 0,   r: 239, g: 68,  b: 68  }, // Red (critical / wrecked)
  { pct: 30,  r: 249, g: 115, b: 22  }, // Orange (low)
  { pct: 60,  r: 250, g: 204, b: 21  }, // Yellow (damaged)
  { pct: 85,  r: 34,  g: 197, b: 94  }, // Green (healthy)
  { pct: 100, r: 45,  g: 212, b: 191 }, // Teal-Green (full)
];

export function integrityToColor(pct, alpha = 1) {
  const v = Math.max(0, Math.min(100, Number(pct) || 0));
  if (v <= INTEGRITY_STOPS[0].pct) {
    const s = INTEGRITY_STOPS[0];
    return `rgba(${s.r},${s.g},${s.b},${alpha})`;
  }
  for (let i = 1; i < INTEGRITY_STOPS.length; i++) {
    const a = INTEGRITY_STOPS[i - 1];
    const b = INTEGRITY_STOPS[i];
    if (v <= b.pct) {
      const t = (v - a.pct) / Math.max(1, b.pct - a.pct);
      const r = Math.round(a.r + (b.r - a.r) * t);
      const g = Math.round(a.g + (b.g - a.g) * t);
      const bl = Math.round(a.b + (b.b - a.b) * t);
      return `rgba(${r},${g},${bl},${alpha})`;
    }
  }
  const last = INTEGRITY_STOPS[INTEGRITY_STOPS.length - 1];
  return `rgba(${last.r},${last.g},${last.b},${alpha})`;
}

const SURFACE_VIS_COLORS = {
  [SURFACE_TYPES.OUT_OF_BOUNDS]: [12, 12, 18],
  [SURFACE_TYPES.PAVEMENT]:      [95, 108, 130],
  [SURFACE_TYPES.DIRT]:          [168, 114, 66],
  [SURFACE_TYPES.DIRT_TRACK]:    [128, 78, 44],
  [SURFACE_TYPES.GRASS]:         [52, 132, 62],
  [SURFACE_TYPES.BOOST]:         [255, 224, 52],
  [SURFACE_TYPES.PIT]:           [56, 224, 152],
  [SURFACE_TYPES.START_FINISH]:  [240, 244, 255],
  [SURFACE_TYPES.WALL]:          [220, 52, 68],
  [SURFACE_TYPES.ROCKS]:         [145, 132, 118],
  [SURFACE_TYPES.OFFROAD]:       [128, 86, 48],
  [SURFACE_TYPES.MUD]:           [92, 62, 32],
  [SURFACE_TYPES.WATER]:         [42, 148, 232],
};

function buildSurfaceOverlayCanvas(surfaceData) {
  const { width, height, data } = surfaceData;
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  const ctx = c.getContext('2d');
  const out = ctx.createImageData(width, height);
  const dst = out.data;
  for (let i = 0; i < width * height; i++) {
    const code = data[i * 4];
    const col = SURFACE_VIS_COLORS[code] || [180, 0, 180];
    dst[i * 4] = col[0];
    dst[i * 4 + 1] = col[1];
    dst[i * 4 + 2] = col[2];
    dst[i * 4 + 3] = 255;
  }
  ctx.putImageData(out, 0, 0);
  return c;
}

function buildHeightOverlayCanvas(heightObj) {
  const { width, height, values, maxHeight } = heightObj;
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  const ctx = c.getContext('2d');
  const out = ctx.createImageData(width, height);
  const dst = out.data;
  const invMax = maxHeight > 0 ? 1 / maxHeight : 1;

  for (let i = 0; i < width * height; i++) {
    const norm = Math.max(0, Math.min(1, values[i] * invMax));
    // Deep blue -> cyan -> green -> yellow -> red
    let r = 0, g = 0, b = 0;
    if (norm < 0.25) {
      const t = norm / 0.25;
      r = 18; g = Math.round(45 + 145 * t); b = Math.round(140 + 95 * t);
    } else if (norm < 0.5) {
      const t = (norm - 0.25) / 0.25;
      r = Math.round(18 + 42 * t); g = Math.round(190 + 30 * t); b = Math.round(235 - 165 * t);
    } else if (norm < 0.75) {
      const t = (norm - 0.5) / 0.25;
      r = Math.round(60 + 190 * t); g = Math.round(220 - 15 * t); b = Math.round(70 - 50 * t);
    } else {
      const t = (norm - 0.75) / 0.25;
      r = 250; g = Math.round(205 - 155 * t); b = Math.round(20 + 30 * t);
    }
    dst[i * 4] = r;
    dst[i * 4 + 1] = g;
    dst[i * 4 + 2] = b;
    dst[i * 4 + 3] = 255;
  }
  ctx.putImageData(out, 0, 0);
  return c;
}

export class MapView {
  constructor(canvas, { onSelectCar, onHover } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.onSelectCar = onSelectCar || (() => {});
    this.onHover = onHover || (() => {});

    this.mapBundle = null;
    this.track = null;
    this.weather = 'clear';
    this.surfaceCanvas = null;
    this.heightCanvas = null;

    this.overlays = {
      surface: false,
      height: false,
      splines: false,
    };
    this.trailMode = 'speed'; // 'speed' | 'integrity'

    // Camera transform: screen = world * zoom + offset
    this.zoom = 1;
    this.offsetX = 0;
    this.offsetY = 0;

    // Pointer interaction state
    this.isDragging = false;
    this.dragMoved = false;
    this.dragStartX = 0;
    this.dragStartY = 0;
    this.dragOriginOffX = 0;
    this.dragOriginOffY = 0;

    // Latest render state reference for hit-testing
    this._lastSimCars = [];
    this._lastSelectedId = null;

    this._bindEvents();
    this._resizeObserver = new ResizeObserver(() => this.resize());
    this._resizeObserver.observe(canvas.parentElement);
    this.resize();
  }

  setMap(mapBundle, track, weather = 'clear') {
    this.mapBundle = mapBundle;
    this.track = track;
    this.weather = weather;
    this.surfaceCanvas = mapBundle ? buildSurfaceOverlayCanvas(mapBundle.surfaceData) : null;
    this.heightCanvas = mapBundle ? buildHeightOverlayCanvas(mapBundle.heightObj) : null;
    this.fitToView();
  }

  setWeather(weather, track) {
    this.weather = weather;
    if (track) this.track = track;
  }

  setOverlay(key, enabled) {
    if (key in this.overlays) {
      this.overlays[key] = Boolean(enabled);
    }
  }

  setTrailMode(mode) {
    this.trailMode = mode === 'integrity' ? 'integrity' : 'speed';
  }

  resize() {
    const parent = this.canvas.parentElement;
    if (!parent) return;
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, parent.clientWidth);
    const h = Math.max(1, parent.clientHeight);
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.viewW = w;
    this.viewH = h;
    if (this.mapBundle) {
      this.fitToView();
    }
  }

  fitToView() {
    if (!this.mapBundle || !this.viewW || !this.viewH) return;
    const mapSize = this.mapBundle.mapImg.width || 1024;
    const pad = 20;
    const availW = Math.max(64, this.viewW - pad * 2);
    const availH = Math.max(64, this.viewH - pad * 2);
    this.zoom = Math.min(availW / mapSize, availH / mapSize);
    this.offsetX = (this.viewW - mapSize * this.zoom) * 0.5;
    this.offsetY = (this.viewH - mapSize * this.zoom) * 0.5;
  }

  worldToScreen(wx, wy) {
    return {
      x: wx * this.zoom + this.offsetX,
      y: wy * this.zoom + this.offsetY,
    };
  }

  screenToWorld(sx, sy) {
    return {
      x: (sx - this.offsetX) / this.zoom,
      y: (sy - this.offsetY) / this.zoom,
    };
  }

  _bindEvents() {
    this.canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      if (!this.mapBundle) return;
      const rect = this.canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const before = this.screenToWorld(sx, sy);

      const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
      const nextZoom = Math.max(0.2, Math.min(8, this.zoom * factor));
      this.zoom = nextZoom;
      this.offsetX = sx - before.x * this.zoom;
      this.offsetY = sy - before.y * this.zoom;
    }, { passive: false });

    this.canvas.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      this.isDragging = true;
      this.dragMoved = false;
      this.dragStartX = e.clientX;
      this.dragStartY = e.clientY;
      this.dragOriginOffX = this.offsetX;
      this.dragOriginOffY = this.offsetY;
      this.canvas.setPointerCapture(e.pointerId);
    });

    this.canvas.addEventListener('pointermove', (e) => {
      const rect = this.canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;

      if (this.isDragging) {
        const dx = e.clientX - this.dragStartX;
        const dy = e.clientY - this.dragStartY;
        if (Math.hypot(dx, dy) > 4) {
          this.dragMoved = true;
        }
        if (this.dragMoved) {
          this.offsetX = this.dragOriginOffX + dx;
          this.offsetY = this.dragOriginOffY + dy;
        }
      }

      if (this.mapBundle) {
        const w = this.screenToWorld(sx, sy);
        const size = this.mapBundle.mapImg.width || 1024;
        if (w.x >= 0 && w.x < size && w.y >= 0 && w.y < size) {
          this.onHover(w.x, w.y);
        } else {
          this.onHover(null, null);
        }
      }
    });

    this.canvas.addEventListener('pointerup', (e) => {
      if (!this.isDragging) return;
      this.isDragging = false;
      if (this.canvas.hasPointerCapture(e.pointerId)) {
        this.canvas.releasePointerCapture(e.pointerId);
      }
      if (!this.dragMoved) {
        const rect = this.canvas.getBoundingClientRect();
        this._handleClick(e.clientX - rect.left, e.clientY - rect.top);
      }
    });

    this.canvas.addEventListener('pointerleave', () => {
      this.onHover(null, null);
    });
  }

  _handleClick(sx, sy) {
    if (!this._lastSimCars.length) return;
    const HIT_RADIUS = 22;
    const hits = [];
    for (const sc of this._lastSimCars) {
      const pos = this.worldToScreen(sc.racer.x, sc.racer.y);
      const dist = Math.hypot(pos.x - sx, pos.y - sy);
      if (dist <= HIT_RADIUS) {
        hits.push({ carId: sc.carId, dist });
      }
    }
    if (!hits.length) return;
    hits.sort((a, b) => a.dist - b.dist);

    // If multiple cars are stacked at the same spot (e.g. start line), cycle through them on repeated clicks
    const stacked = hits.filter((h) => h.dist - hits[0].dist < 6);
    if (stacked.length > 1) {
      const curIdx = stacked.findIndex((h) => h.carId === this._lastSelectedId);
      const next = stacked[(curIdx + 1) % stacked.length];
      this.onSelectCar(next.carId);
      return;
    }
    this.onSelectCar(hits[0].carId);
  }

  render(simCars, selectedCarId) {
    this._lastSimCars = simCars || [];
    this._lastSelectedId = selectedCarId;

    const ctx = this.ctx;
    const w = this.viewW || 600;
    const h = this.viewH || 600;

    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#090d16';
    ctx.fillRect(0, 0, w, h);

    if (!this.mapBundle) {
      ctx.fillStyle = '#8ea0c0';
      ctx.font = '14px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Loading track...', w * 0.5, h * 0.5);
      return;
    }

    const baseImg = this.weather === 'rain'
      ? (this.mapBundle.rainPreviewCanvas || this.mapBundle.rainCanvas)
      : (this.mapBundle.previewImg || this.mapBundle.mapImg);
    const mapSize = baseImg.width;

    ctx.save();
    ctx.translate(this.offsetX, this.offsetY);
    ctx.scale(this.zoom, this.zoom);

    // Crisp minimap-style rendering
    ctx.imageSmoothingEnabled = this.zoom < 1.5;
    ctx.drawImage(baseImg, 0, 0);

    // Optional debug overlays
    if (this.overlays.surface && this.surfaceCanvas) {
      ctx.save();
      ctx.globalAlpha = 0.55;
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(this.surfaceCanvas, 0, 0);
      ctx.restore();
    }

    if (this.overlays.height && this.heightCanvas) {
      ctx.save();
      ctx.globalAlpha = 0.55;
      ctx.drawImage(this.heightCanvas, 0, 0);
      ctx.restore();
    }

    const selectedCar = this._lastSimCars.find((sc) => sc.carId === selectedCarId) || null;
    const splineCar = selectedCar || this._lastSimCars[0] || null;

    if (this.overlays.splines && this.track) {
      this._drawSplines(ctx, splineCar);
    }

    // Subtle border around the map
    ctx.strokeStyle = 'rgba(255,255,255,0.18)';
    ctx.lineWidth = Math.max(1, 1.5 / this.zoom);
    ctx.strokeRect(0, 0, mapSize, mapSize);

    // 0. Draw active boulders for the selected car (or first car) when present
    const boulderSource = splineCar;
    if (boulderSource && Array.isArray(boulderSource.boulders) && boulderSource.boulders.length > 0) {
      this._drawBoulders(ctx, boulderSource.boulders);
    }

    // 1. Draw trails for all cars with showTrail enabled (selected car's trail on top)
    const trailCars = this._lastSimCars.filter((sc) => sc.entry && sc.entry.showTrail && sc.trail.length >= 2);
    for (const sc of trailCars) {
      if (sc.carId === selectedCarId) continue;
      this._drawSpeedTrail(ctx, sc.trail);
    }
    if (selectedCar && selectedCar.entry && selectedCar.entry.showTrail && selectedCar.trail.length >= 2) {
      this._drawSpeedTrail(ctx, selectedCar.trail);
    }

    // 2. Draw unselected cars first, then selected car on top
    for (let i = 0; i < this._lastSimCars.length; i++) {
      const sc = this._lastSimCars[i];
      if (sc.carId === selectedCarId) continue;
      this._drawCarMarker(ctx, sc, i + 1, false);
    }
    if (selectedCar) {
      const selIdx = this._lastSimCars.indexOf(selectedCar);
      this._drawCarMarker(ctx, selectedCar, selIdx + 1, true);
    }

    ctx.restore();

    // On-canvas Spline Desirability Legend when Splines overlay is active
    if (this.overlays.splines && this.track && splineCar) {
      this._drawSplineLegend(ctx, splineCar.entry ? splineCar.entry.name : 'Car');
    }

    // On-canvas Trail Legend whenever at least one car's trail is visible
    const activeTrailCars = this._lastSimCars.filter((sc) => sc.entry && sc.entry.showTrail);
    if (activeTrailCars.length > 0) {
      const legendLabel = activeTrailCars.length === 1
        ? activeTrailCars[0].entry.name
        : `${activeTrailCars.length} cars`;
      this._drawSpeedLegend(ctx, w, h, legendLabel);
    }
  }

  _drawSplines(ctx, targetCar = null) {
    const spline = this.track.spline;
    if (!spline || spline.length < 2) return;

    const invZ = 1 / this.zoom;
    const hasCar = Boolean(targetCar && targetCar.racer && targetCar.spec);
    const buildPref = hasCar ? computeBuildTerrainPref(targetCar.spec) : 0.5;
    const mainHasCustomMix = (this.track.mapDef?.controlPoints || []).some(
      (pt) => pt && pt.terrainMix !== undefined && pt.terrainMix !== null && Number.isFinite(Number(pt.terrainMix))
    );

    const mixToDesirability = (mix, deltaShift = 0) => {
      const dist = Math.abs(buildPref - mix);
      // 0 distance -> 1.0 (green), 0.35 -> 0.5 (yellow), >=0.70 -> 0.0 (red)
      const base = 1 - Math.min(1, dist / 0.70);
      return Math.max(0, Math.min(1, base + deltaShift));
    };

    const drawColoredPath = (pts, closed, getScore, lineWidth) => {
      if (!pts || pts.length < 2) return;
      // Subtle dark outline so green/yellow/red spline pops over any terrain
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
      if (closed) ctx.closePath();
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.55)';
      ctx.lineWidth = lineWidth + Math.max(1.5, 2.2 * invZ);
      ctx.stroke();

      const segCount = closed ? pts.length : pts.length - 1;
      ctx.lineWidth = lineWidth;
      for (let i = 0; i < segCount; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % pts.length];
        const score = getScore(a, b);
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.strokeStyle = desirabilityToColor(score, 0.94);
        ctx.stroke();
      }
    };

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (hasCar) {
      const mainWidth = Math.max(2.2, 3.2 * invZ);
      drawColoredPath(
        spline,
        true,
        (a, b) => {
          const mixA = mainHasCustomMix && Number.isFinite(a.terrainMix)
            ? a.terrainMix
            : surfaceToTerrainMix(this.track.getSurfaceAt(a.x, a.y));
          const mixB = mainHasCustomMix && Number.isFinite(b.terrainMix)
            ? b.terrainMix
            : surfaceToTerrainMix(this.track.getSurfaceAt(b.x, b.y));
          return mixToDesirability((mixA + mixB) * 0.5, 0);
        },
        mainWidth
      );

      // Branches: combine per-point terrain affinity + actual AI route cost delta vs main spline
      const branchWidth = Math.max(2.4, 3.5 * invZ);
      for (const br of this.track.branches || []) {
        const pts = (br.pts && br.pts.length >= 2) ? br.pts : (br.points || []);
        if (pts.length < 2) continue;
        const evalInfo = evaluateBranchDesirability(targetCar.racer, this.track, br);
        const deltaShift = Math.max(-0.35, Math.min(0.35, evalInfo.deltaSec / 4.0));
        drawColoredPath(
          pts,
          false,
          (a, b) => {
            const mixA = Number.isFinite(a.terrainMix) ? a.terrainMix : evalInfo.branchMix;
            const mixB = Number.isFinite(b.terrainMix) ? b.terrainMix : evalInfo.branchMix;
            return mixToDesirability((mixA + mixB) * 0.5, deltaShift);
          },
          branchWidth
        );
      }
    } else {
      ctx.beginPath();
      ctx.moveTo(spline[0].x, spline[0].y);
      for (let i = 1; i < spline.length; i++) {
        ctx.lineTo(spline[i].x, spline[i].y);
      }
      ctx.closePath();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.55)';
      ctx.lineWidth = Math.max(1.2, 2 * invZ);
      ctx.setLineDash([6 * invZ, 4 * invZ]);
      ctx.stroke();
      ctx.setLineDash([]);

      for (const br of this.track.branches || []) {
        const pts = (br.pts && br.pts.length >= 2) ? br.pts : (br.points || []);
        if (pts.length < 2) continue;
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        for (let i = 1; i < pts.length; i++) {
          ctx.lineTo(pts[i].x, pts[i].y);
        }
        ctx.strokeStyle = 'rgba(250, 204, 21, 0.8)';
        ctx.lineWidth = Math.max(1.5, 2.2 * invZ);
        ctx.stroke();
      }
    }

    ctx.restore();
  }

  _drawSplineLegend(ctx, carLabel) {
    const boxW = 200;
    const boxH = 46;
    const x = 12;
    const y = 12;

    ctx.save();
    ctx.fillStyle = 'rgba(13, 18, 30, 0.86)';
    ctx.strokeStyle = 'rgba(56, 74, 110, 0.85)';
    ctx.lineWidth = 1;
    ctx.fillRect(x, y, boxW, boxH);
    ctx.strokeRect(x + 0.5, y + 0.5, boxW - 1, boxH - 1);

    ctx.fillStyle = '#c8d6ef';
    ctx.font = 'bold 10px system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(`Splines — ${carLabel}`, x + 8, y + 6);

    const barX = x + 8;
    const barY = y + 21;
    const barW = boxW - 16;
    const barH = 8;
    const grad = ctx.createLinearGradient(barX, 0, barX + barW, 0);
    grad.addColorStop(0.0, desirabilityToColor(0.0, 1));
    grad.addColorStop(0.5, desirabilityToColor(0.5, 1));
    grad.addColorStop(1.0, desirabilityToColor(1.0, 1));
    ctx.fillStyle = grad;
    ctx.fillRect(barX, barY, barW, barH);

    ctx.fillStyle = '#8ea0c0';
    ctx.font = '10px system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText('Undesirable', barX, barY + barH + 2);
    ctx.textAlign = 'right';
    ctx.fillText('Desirable', barX + barW, barY + barH + 2);
    ctx.restore();
  }

  _drawBoulders(ctx, boulders) {
    const invZoom = 1 / this.zoom;
    ctx.save();
    for (let i = 0; i < boulders.length; i++) {
      const b = boulders[i];
      if (!b || b.despawned) continue;
      const rad = Math.max(b.radius || 4, 3 * invZoom);
      ctx.beginPath();
      ctx.arc(b.x, b.y, rad, 0, Math.PI * 2);
      ctx.fillStyle = b.hit ? 'rgba(249, 115, 22, 0.85)' : 'rgba(168, 162, 158, 0.92)';
      ctx.fill();
      ctx.lineWidth = Math.max(1, 1.4 * invZoom);
      ctx.strokeStyle = b.hit ? '#fff7ed' : '#1c1917';
      ctx.stroke();
    }
    ctx.restore();
  }

  _drawSpeedTrail(ctx, trail) {
    const len = trail.length;
    const baseWidth = Math.max(5, 8.5 / this.zoom);
    const outlinePad = Math.max(3.5, 5.5 / this.zoom);

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // 1. State-coded outline pass: Red = Drift, Light Blue = Boost, Magenta = Both
    for (let i = 1; i < len; i++) {
      const a = trail[i - 1];
      const b = trail[i];
      const drifting = Boolean(a.drifting || b.drifting);
      const boosting = Boolean(a.boosting || b.boosting);
      if (!drifting && !boosting) continue;

      const frac = i / (len - 1);
      const alpha = 0.35 + frac * 0.65;
      const segWidth = baseWidth * (0.7 + 0.3 * frac) + outlinePad;

      let strokeStyle;
      if (drifting && boosting) {
        strokeStyle = `rgba(255, 43, 214, ${alpha})`; // Magenta (both)
      } else if (drifting) {
        strokeStyle = `rgba(239, 68, 68, ${alpha})`;  // Red (drift)
      } else {
        strokeStyle = `rgba(56, 189, 248, ${alpha})`; // Light Blue (boost)
      }

      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.strokeStyle = strokeStyle;
      ctx.lineWidth = segWidth;
      ctx.stroke();
    }

    // 2. Speed- or Integrity-color-coded inner core pass
    const isIntegrity = this.trailMode === 'integrity';
    for (let i = 1; i < len; i++) {
      const a = trail[i - 1];
      const b = trail[i];
      const frac = i / (len - 1); // 0 = oldest, 1 = newest
      const alpha = 0.28 + frac * 0.72;
      const coreColor = isIntegrity
        ? integrityToColor(((a.integrity ?? 100) + (b.integrity ?? 100)) * 0.5, alpha)
        : speedToColor((a.mph + b.mph) * 0.5, alpha);

      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.strokeStyle = coreColor;
      ctx.lineWidth = baseWidth * (0.7 + 0.3 * frac);
      ctx.stroke();
    }
    ctx.restore();
  }

  _drawCarMarker(ctx, sc, carNum, isSelected) {
    const r = sc.racer;
    const color = sc.entry.color;
    const invZoom = 1 / this.zoom;
    const radius = (isSelected ? 9.5 : 7) * invZoom;

    ctx.save();
    ctx.translate(r.x, r.y);

    if (isSelected) {
      // High-contrast pulsing outer highlight ring
      const pulse = 0.5 + 0.5 * Math.sin(performance.now() * 0.008);
      ctx.beginPath();
      ctx.arc(0, 0, radius * (1.75 + pulse * 0.25), 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.92)';
      ctx.lineWidth = 2.4 * invZoom;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(0, 0, radius * 1.45, 0, Math.PI * 2);
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.6 * invZoom;
      ctx.stroke();
    }

    if (r.finished && !r.exploded) {
      ctx.beginPath();
      ctx.arc(0, 0, radius * 1.35, 0, Math.PI * 2);
      ctx.strokeStyle = '#facc15';
      ctx.lineWidth = 2 * invZoom;
      ctx.stroke();
    }

    // Directional chevron / arrow body
    ctx.save();
    ctx.rotate(r.heading || 0);
    ctx.beginPath();
    ctx.moveTo(radius * 1.35, 0);
    ctx.lineTo(-radius * 0.95, -radius * 0.85);
    ctx.lineTo(-radius * 0.45, 0);
    ctx.lineTo(-radius * 0.95, radius * 0.85);
    ctx.closePath();

    ctx.fillStyle = r.exploded ? '#64748b' : color;
    ctx.fill();
    ctx.lineWidth = (isSelected ? 2.2 : 1.5) * invZoom;
    ctx.strokeStyle = isSelected ? '#ffffff' : '#090d16';
    ctx.stroke();
    ctx.restore();

    // Wrecked red X overlay
    if (r.exploded) {
      const xr = radius * 0.8;
      ctx.beginPath();
      ctx.moveTo(-xr, -xr);
      ctx.lineTo(xr, xr);
      ctx.moveTo(xr, -xr);
      ctx.lineTo(-xr, xr);
      ctx.strokeStyle = '#ff3b3b';
      ctx.lineWidth = 2.2 * invZoom;
      ctx.stroke();
    }

    // Compact car number label
    const fontSize = Math.max(9, Math.round((isSelected ? 11 : 9.5) * invZoom));
    ctx.font = `bold ${fontSize}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    const labelY = -radius * (isSelected ? 1.8 : 1.25);
    ctx.lineWidth = 3 * invZoom;
    ctx.strokeStyle = 'rgba(9, 13, 22, 0.9)';
    ctx.strokeText(`#${carNum}`, 0, labelY);
    ctx.fillStyle = isSelected ? '#ffffff' : color;
    ctx.fillText(`#${carNum}`, 0, labelY);

    ctx.restore();
  }

  _drawSpeedLegend(ctx, viewW, viewH, legendLabel) {
    const boxW = 236;
    const boxH = 62;
    const x = 12;
    const y = viewH - boxH - 12;

    ctx.save();
    ctx.fillStyle = 'rgba(13, 19, 32, 0.88)';
    ctx.strokeStyle = 'rgba(56, 76, 110, 0.85)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(x, y, boxW, boxH, 6);
    ctx.fill();
    ctx.stroke();

    const isIntegrity = this.trailMode === 'integrity';
    ctx.fillStyle = '#dce8ff';
    ctx.font = '600 10px system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(
      `${isIntegrity ? 'INTEGRITY TRAIL (%)' : 'SPEED TRAIL (MPH)'} — ${legendLabel}`,
      x + 8,
      y + 6
    );

    const barX = x + 8;
    const barY = y + 21;
    const barW = boxW - 16;
    const barH = 8;
    const grad = ctx.createLinearGradient(barX, 0, barX + barW, 0);
    if (isIntegrity) {
      grad.addColorStop(0.00, integrityToColor(0));
      grad.addColorStop(0.30, integrityToColor(30));
      grad.addColorStop(0.60, integrityToColor(60));
      grad.addColorStop(0.85, integrityToColor(85));
      grad.addColorStop(1.00, integrityToColor(100));
    } else {
      grad.addColorStop(0.00, speedToColor(0));
      grad.addColorStop(0.26, speedToColor(30));
      grad.addColorStop(0.48, speedToColor(55));
      grad.addColorStop(0.70, speedToColor(80));
      grad.addColorStop(0.87, speedToColor(100));
      grad.addColorStop(1.00, speedToColor(115));
    }
    ctx.fillStyle = grad;
    ctx.fillRect(barX, barY, barW, barH);

    ctx.fillStyle = '#8ea0c0';
    ctx.font = '10px system-ui, sans-serif';
    ctx.textBaseline = 'top';
    const labels = isIntegrity
      ? [
          { txt: '0%', frac: 0 },
          { txt: '25%', frac: 0.25 },
          { txt: '50%', frac: 0.5 },
          { txt: '75%', frac: 0.75 },
          { txt: '100%', frac: 1 },
        ]
      : [
          { txt: '0', frac: 0 },
          { txt: '30', frac: 0.26 },
          { txt: '60', frac: 0.52 },
          { txt: '90', frac: 0.78 },
          { txt: '115+', frac: 1 },
        ];
    for (const l of labels) {
      ctx.textAlign = l.frac === 0 ? 'left' : l.frac === 1 ? 'right' : 'center';
      ctx.fillText(l.txt, barX + barW * l.frac, barY + barH + 2);
    }

    // Outline state key
    const keyY = y + 45;
    const items = [
      { color: '#ef4444', label: 'Drift' },
      { color: '#38bdf8', label: 'Boost' },
      { color: '#ff2bd6', label: 'Both' },
    ];
    let cx = barX;
    ctx.textAlign = 'left';
    ctx.fillStyle = '#8ea0c0';
    ctx.fillText('Outline:', cx, keyY);
    cx += 44;
    for (const item of items) {
      ctx.fillStyle = item.color;
      ctx.fillRect(cx, keyY + 2, 8, 8);
      cx += 11;
      ctx.fillStyle = '#dce8ff';
      ctx.fillText(item.label, cx, keyY);
      cx += ctx.measureText(item.label).width + 12;
    }
    ctx.restore();
  }
}
