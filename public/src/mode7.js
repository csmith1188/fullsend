// Heightmap-enabled Mode 7 / Voxel-Space 2D Canvas renderer:
// - Parallax fantasy canyon + stadium skybox
// - Front-to-back column heightmap projection using assets/track-map.png + assets/track-height.png
// - Depth-sorted 16-angle SUV billboards with grounded shadows & airborne elevation separation

import { SCREEN_W, SCREEN_H, HORIZON_Y, MODE7, SPRITE_SHEET, DNF_REASONS, getDnfShortLabel } from './config.js';
import { MAX_TERRAIN_HEIGHT, SCENERY_TYPES } from './track-data.js';

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function normalizeAngle(a) {
  const tau = Math.PI * 2;
  return ((a % tau) + tau) % tau;
}

export class Mode7Renderer {
  constructor(canvas, assets) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.ctx.imageSmoothingEnabled = false;
    this.assets = assets;

    // Offscreen full-screen terrain buffer (alpha = 0 where sky shows through)
    this.terrainCanvas = document.createElement('canvas');
    this.terrainCanvas.width = SCREEN_W;
    this.terrainCanvas.height = SCREEN_H;
    this.terrainCtx = this.terrainCanvas.getContext('2d');
    this.terrainImage = this.terrainCtx.createImageData(SCREEN_W, SCREEN_H);
    this.terrainPixels = this.terrainImage.data;

    // Column-major per-pixel terrain depth buffer (index = sx * SCREEN_H + y)
    // Used to occlude cars, shadows, and particles behind walls and hills.
    this.depthBuffer = new Float32Array(SCREEN_W * SCREEN_H);
    this._clipYs = new Int16Array(SCREEN_W);

    // Pre-render a seamless 960x140 fantasy canyon + cyber-stadium horizon strip
    this.skyStripW = 960;
    this.skyStripH = HORIZON_Y + 44;
    this.skyStrip = this._buildHorizonStrip(this.skyStripW, this.skyStripH, false);
    this.rainSkyStrip = this._buildHorizonStrip(this.skyStripW, this.skyStripH, true);
  }

  _buildHorizonStrip(w, h, isRain = false) {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d');

    const grad = ctx.createLinearGradient(0, 0, 0, h);
    if (isRain) {
      grad.addColorStop(0.0, '#131d2e');
      grad.addColorStop(0.38, '#283952');
      grad.addColorStop(0.70, '#50647d');
      grad.addColorStop(1.0, '#788ca4');
    } else {
      grad.addColorStop(0.0, '#10204d');
      grad.addColorStop(0.38, '#2b5ca6');
      grad.addColorStop(0.68, '#87b7de');
      grad.addColorStop(1.0, '#d8e6f2');
    }
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    if (!isRain) {
      // Arcade sun
      ctx.fillStyle = 'rgba(255, 242, 196, 0.85)';
      ctx.beginPath();
      ctx.arc(w * 0.22, h * 0.24, 14, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(255, 232, 160, 0.25)';
      ctx.beginPath();
      ctx.arc(w * 0.22, h * 0.24, 24, 0, Math.PI * 2);
      ctx.fill();
    }

    // High-altitude clouds (or heavy storm cloud deck in rain)
    ctx.fillStyle = isRain ? 'rgba(28, 38, 54, 0.62)' : 'rgba(240, 248, 255, 0.32)';
    const cloudCount = isRain ? 24 : 14;
    for (let i = 0; i < cloudCount; i++) {
      const cx = (i * 73 + 25) % w;
      const cy = (isRain ? 6 : 14) + (i * 19) % (isRain ? 42 : 34);
      const cw = (isRain ? 54 : 36) + (i * 17) % 48;
      ctx.fillRect(cx, cy, cw, isRain ? 8 : 5);
      ctx.fillRect(cx + 8, cy - 3, cw - 16, isRain ? 6 : 4);
    }

    const baseLine = HORIZON_Y + 12;

    // Far red-rock mesas & alpine peaks (seamless wrap)
    ctx.fillStyle = isRain ? '#324156' : '#4c5e82';
    ctx.beginPath();
    ctx.moveTo(0, h);
    for (let x = 0; x <= w; x += 6) {
      const a = (x / w) * Math.PI * 2;
      const ridge =
        Math.sin(a * 3) * 14 +
        Math.sin(a * 7 + 1.2) * 8 +
        Math.cos(a * 13) * 4;
      ctx.lineTo(x, baseLine - 22 - Math.max(0, ridge + 10));
    }
    ctx.lineTo(w, h);
    ctx.closePath();
    ctx.fill();

    // Closer warm canyon buttes
    ctx.fillStyle = isRain ? '#3e3b44' : '#6f4e45';
    ctx.beginPath();
    ctx.moveTo(0, h);
    for (let x = 0; x <= w; x += 8) {
      const a = (x / w) * Math.PI * 2;
      const plateau = Math.sin(a * 4 + 0.5) > 0.25 ? 16 : 6;
      const bumpy = Math.sin(a * 11) * 4;
      ctx.lineTo(x, baseLine - 6 - plateau - bumpy);
    }
    ctx.lineTo(w, h);
    ctx.closePath();
    ctx.fill();

    // Distant futuristic stadium towers
    for (let i = 0; i < 9; i++) {
      const tx = 440 + i * 48;
      const th = 14 + (i % 3) * 8;
      ctx.fillStyle = isRain ? '#1b2434' : '#25334d';
      ctx.fillRect(tx, baseLine - th, 10, th + 32);
      ctx.fillStyle = isRain ? '#72d8ff' : '#35e8ff';
      ctx.fillRect(tx + 2, baseLine - th + 2, 6, 2);
      ctx.fillRect(tx + 2, baseLine - th + 6, 6, 2);
    }

    // Horizon haze blend band
    const haze = ctx.createLinearGradient(0, baseLine - 18, 0, h);
    if (isRain) {
      haze.addColorStop(0, 'rgba(112, 128, 148, 0)');
      haze.addColorStop(1, 'rgba(112, 128, 148, 0.90)');
    } else {
      haze.addColorStop(0, 'rgba(188, 208, 232, 0)');
      haze.addColorStop(1, 'rgba(188, 208, 232, 0.85)');
    }
    ctx.fillStyle = haze;
    ctx.fillRect(0, baseLine - 18, w, h - (baseLine - 18));

    return c;
  }

  render(camera, racers, particles, viewport = null, options = null) {
    const ctx = this.ctx;
    const isRain = Boolean(options && options.isRain);
    const vpX = viewport ? viewport.x : 0;
    const vpY = viewport ? viewport.y : 0;
    const vpW = viewport ? viewport.w : SCREEN_W;
    const vpH = viewport ? viewport.h : SCREEN_H;
    const yScale = vpH / SCREEN_H;
    const baseHorizonY = Math.round(HORIZON_Y * yScale);
    const horizonY = Math.round(baseHorizonY + ((camera.rumbleY || 0) + (camera.pitchY || 0)) * yScale);
    const focalY = camera.focalLength * yScale;
    const focalX = yScale < 0.99 ? camera.focalLength * 0.72 : camera.focalLength;

    ctx.save();
    ctx.beginPath();
    ctx.rect(vpX, vpY, vpW, vpH);
    ctx.clip();
    ctx.translate(vpX, vpY);

    // 1. Parallax skybox (fill viewport background first)
    ctx.fillStyle = isRain ? '#708094' : '#bccde8';
    ctx.fillRect(0, 0, vpW, vpH);

    const activeSkyStrip = isRain ? this.rainSkyStrip : this.skyStrip;
    const yawNorm = normalizeAngle(camera.angle) / (Math.PI * 2);
    const scrollX = Math.floor(yawNorm * this.skyStripW) % this.skyStripW;
    const skyDrawH = Math.ceil(this.skyStripH * yScale);
    const skyTopY = horizonY - baseHorizonY;
    if (skyTopY > 0) {
      ctx.fillStyle = isRain ? '#131d2e' : '#10204d';
      ctx.fillRect(0, 0, vpW, skyTopY);
    }
    const firstChunk = Math.min(vpW, this.skyStripW - scrollX);
    ctx.drawImage(activeSkyStrip, scrollX, 0, firstChunk, this.skyStripH, 0, skyTopY, firstChunk, skyDrawH);
    if (firstChunk < vpW) {
      const rem = vpW - firstChunk;
      ctx.drawImage(activeSkyStrip, 0, 0, rem, this.skyStripH, firstChunk, skyTopY, rem, skyDrawH);
    }

    // 2. Heightmap-displaced Mode 7 terrain projection (+ self-levelling flat water planes)
    const waterLevelMap = options && options.waterLevelMap ? options.waterLevelMap : null;
    const timeSec = (options && options.time) || 0;
    this._renderHeightTerrain(camera, horizonY, vpW, vpH, focalX, focalY, isRain, waterLevelMap, timeSec);
    this.terrainCtx.putImageData(this.terrainImage, 0, 0, 0, 0, vpW, vpH);
    ctx.drawImage(this.terrainCanvas, 0, 0, vpW, vpH, 0, 0, vpW, vpH);

    // 3. Depth-sorted billboards (SUVs + boulders + scenery + grounded shadows + 3D particles)
    const boulders = options && options.boulders ? options.boulders : null;
    const scenery = options && options.scenery ? options.scenery : null;
    this._renderBillboards(ctx, camera, horizonY, racers, particles, vpW, vpH, focalX, focalY, yScale, boulders, scenery);

    // 4. Falling rain streaks overlay when rain weather is active
    if (isRain) {
      this._renderRainOverlay(ctx, vpW, vpH, camera.angle, options.time || 0);
    }

    ctx.restore();
  }

  _renderRainOverlay(ctx, vpW, vpH, camAngle, timeSec) {
    const dropCount = vpH < SCREEN_H * 0.75 ? 48 : 84;
    const driftX = (camAngle * 55) % vpW;
    ctx.save();
    ctx.lineWidth = 1;
    for (let i = 0; i < dropCount; i++) {
      const seed = (i * 2654435761) >>> 0;
      const layer = (seed & 3) === 0 ? 1 : 0; // foreground vs background streaks
      const speed = layer ? 420 : 290;
      const len = layer ? 11 : 7;
      const slant = layer ? -3.2 : -2.2;
      const baseX = ((seed >>> 4) % vpW) + driftX;
      const baseY = ((seed >>> 14) % vpH) + timeSec * speed;
      const x = ((baseX % vpW) + vpW) % vpW;
      const y = ((baseY % (vpH + 16)) + (vpH + 16)) % (vpH + 16) - 8;
      ctx.strokeStyle = layer ? 'rgba(205, 228, 255, 0.42)' : 'rgba(175, 208, 242, 0.25)';
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + slant, y + len);
      ctx.stroke();
    }
    ctx.restore();
  }

  _renderHeightTerrain(camera, horizonY, vpW = SCREEN_W, vpH = SCREEN_H, focalX = camera.focalLength, focalY = camera.focalLength, isRain = false, waterLevelMap = null, timeSec = 0) {
    const map = this.assets.trackMap;
    const mapData = map.data;
    const mapW = map.width;
    const mapH = map.height;
    const mapMaxX = mapW - 1;
    const mapMaxY = mapH - 1;
    const heightVals = this.assets.trackHeight.values;
    const waterVals = waterLevelMap && waterLevelMap.length === heightVals.length ? waterLevelMap : null;
    const out = this.terrainPixels;
    const depthBuf = this.depthBuffer;

    const camX = camera.x;
    const camY = camera.y;
    const camZ = camera.z;
    const fovScale = MODE7.fovScale;

    const fx = Math.cos(camera.angle);
    const fy = Math.sin(camera.angle);
    const rx = -fy;
    const ry = fx;

    const fogStart = MODE7.fogStart;
    const fogRange = MODE7.fogEnd - MODE7.fogStart;
    const [fogR, fogG, fogB] = isRain ? (MODE7.rainFogColor || MODE7.fogColor) : MODE7.fogColor;
    const halfW = vpW * 0.5;
    const maxH = this.assets.trackHeight.maxHeight || MAX_TERRAIN_HEIGHT;
    const invMaxH = 0.22 / maxH;
    const stride = SCREEN_W * 4;
    const wavePhase = timeSec * 2.6;

    for (let sx = 0; sx < vpW; sx++) {
      const u = ((sx - halfW) / focalX) * fovScale;
      const dirX = fx + rx * u;
      const dirY = fy + ry * u;
      const colOffset = sx * SCREEN_H;

      let maxY = vpH;
      let z = 6.0;

      while (z < 470 && maxY > 0) {
        const wx = camX + dirX * z;
        const wy = camY + dirY * z;
        let ix = wx | 0;
        let iy = wy | 0;
        if (ix < 0) ix = 0;
        else if (ix > mapMaxX) ix = mapMaxX;
        if (iy < 0) iy = 0;
        else if (iy > mapMaxY) iy = mapMaxY;

        const cellIdx = iy * mapW + ix;
        const terrainH = heightVals[cellIdx];
        let h = terrainH;
        let isWater = false;
        let waterDepth = 0;
        if (waterVals) {
          const wl = waterVals[cellIdx];
          if (wl > terrainH) {
            waterDepth = wl - terrainH;
            h = wl;
            isWater = true;
          }
        }
        const projY = (horizonY + ((camZ - h) * focalY) / z) | 0;

        if (projY < maxY) {
          const yTop = projY < 0 ? 0 : projY;
          const srcIdx = cellIdx << 2;

          let r;
          let g;
          let b;

          if (isWater) {
            // Flat self-levelling water surface: depth-tinted 16-bit cerulean with subtle animated shimmer
            const depthT = waterDepth > 2.4 ? 1.0 : waterDepth / 2.4;
            const ripple = Math.sin(ix * 0.24 + iy * 0.16 + wavePhase) * 0.5
              + Math.cos(ix * 0.14 - iy * 0.28 - wavePhase * 0.8) * 0.5;
            const glint = ripple > 0.62 ? (ripple - 0.62) * 58 : 0;
            if (isRain) {
              r = 34 + (1 - depthT) * 26 + ripple * 8 + glint * 0.5;
              g = 62 + (1 - depthT) * 34 + ripple * 10 + glint * 0.6;
              b = 92 + (1 - depthT) * 32 + ripple * 12 + glint * 0.7;
            } else {
              r = 24 + (1 - depthT) * 44 + ripple * 9 + glint;
              g = 94 + (1 - depthT) * 68 + ripple * 12 + glint;
              b = 156 + (1 - depthT) * 56 + ripple * 14 + glint * 0.9;
            }
            // Soft shoreline foam/shallows blend right where water meets the terrain bank
            if (waterDepth < 0.32) {
              const shoreT = 1 - waterDepth / 0.32;
              r = r * (1 - shoreT * 0.45) + 190 * (shoreT * 0.45);
              g = g * (1 - shoreT * 0.45) + 224 * (shoreT * 0.45);
              b = b * (1 - shoreT * 0.45) + 236 * (shoreT * 0.45);
            }
          } else {
            // Subtle elevation shading so hills & jump ramps have clear 3D relief
            const elevShade = 0.90 + h * invMaxH;
            r = mapData[srcIdx] * elevShade;
            g = mapData[srcIdx + 1] * elevShade;
            b = mapData[srcIdx + 2] * elevShade;
          }
          if (r > 255) r = 255;
          if (g > 255) g = 255;
          if (b > 255) b = 255;

          if (z > fogStart) {
            let fog = (z - fogStart) / fogRange;
            if (fog > 0.88) fog = 0.88;
            const invFog = 1 - fog;
            r = r * invFog + fogR * fog;
            g = g * invFog + fogG * fog;
            b = b * invFog + fogB * fog;
          }

          const ri = r | 0;
          const gi = g | 0;
          const bi = b | 0;
          let dst = yTop * stride + (sx << 2);
          for (let y = yTop; y < maxY; y++) {
            out[dst] = ri;
            out[dst + 1] = gi;
            out[dst + 2] = bi;
            out[dst + 3] = 255;
            depthBuf[colOffset + y] = z;
            dst += stride;
          }
          maxY = yTop;
        }

        z += 0.65 + z * 0.017;
      }

      // Leave unfilled rows above terrain transparent so parallax skybox shows through
      let dst = (sx << 2) + 3;
      for (let y = 0; y < maxY; y++) {
        out[dst] = 0;
        depthBuf[colOffset + y] = 1e9;
        dst += stride;
      }
    }
  }

  _renderBillboards(ctx, camera, horizonY, racers, particles, vpW = SCREEN_W, vpH = SCREEN_H, focalX = camera.focalLength, focalY = camera.focalLength, yScale = 1.0, boulders = null, scenery = null) {
    const camX = camera.x;
    const camY = camera.y;
    const camZ = camera.z;
    const fovScale = MODE7.fovScale;

    const fx = Math.cos(camera.angle);
    const fy = Math.sin(camera.angle);
    const rx = -fy;
    const ry = fx;

    const drawList = [];

    // Collect scenery sprites (static boulders, trees, grass tufts)
    if (scenery && scenery.length > 0) {
      const bSheet = this.assets.boulderSheet;
      const tSheet = this.assets.treeSheet;
      const gSheet = this.assets.grassTuftSheet;
      for (let i = 0; i < scenery.length; i++) {
        const s = scenery[i];
        const dx = s.x - camX;
        const dy = s.y - camY;
        const z = dx * fx + dy * fy;

        let maxDist = 440;
        let sheet = bSheet;
        if (s.type === SCENERY_TYPES.TREE) {
          maxDist = 455;
          sheet = tSheet;
        } else if (s.type === SCENERY_TYPES.GRASS_TUFT) {
          maxDist = 290;
          sheet = gSheet;
        }
        if (!sheet || z < 6 || z > maxDist) continue;

        const lat = dx * rx + dy * ry;
        const sx = vpW * 0.5 + (lat * focalX) / (z * fovScale);
        if (sx < -140 || sx > vpW + 140) continue;

        const groundSy = horizonY + ((camZ - s.groundZ) * focalY) / z;
        const scale = (50 * yScale) / z;

        drawList.push({
          kind: 'scenery',
          z,
          maxDist,
          sx,
          groundSy,
          scale,
          sheet,
          scenery: s,
        });
      }
    }

    // Collect boulders
    if (boulders && boulders.length > 0 && this.assets.boulderSheet) {
      for (let i = 0; i < boulders.length; i++) {
        const b = boulders[i];
        if (b.despawned) continue;
        const dx = b.x - camX;
        const dy = b.y - camY;
        const z = dx * fx + dy * fy;
        if (z < 6 || z > 440) continue;

        const lat = dx * rx + dy * ry;
        const sx = vpW * 0.5 + (lat * focalX) / (z * fovScale);
        if (sx < -140 || sx > vpW + 140) continue;

        const groundSy = horizonY + ((camZ - b.groundZ) * focalY) / z;
        const boulderSy = horizonY + ((camZ - b.z) * focalY) / z;
        const scale = (50 * yScale) / z;

        drawList.push({
          kind: 'boulder',
          z,
          sx,
          groundSy,
          boulderSy,
          altitude: Math.max(0, b.z - b.groundZ),
          scale,
          boulder: b,
        });
      }
    }

    // Collect racers
    for (const r of racers) {
      const dx = r.x - camX;
      const dy = r.y - camY;
      const z = dx * fx + dy * fy;
      if (z < 6 || z > 460) continue;

      const lat = dx * rx + dy * ry;
      const sx = vpW * 0.5 + (lat * focalX) / (z * fovScale);
      if (sx < -150 || sx > vpW + 150) continue;

      const groundSy = horizonY + ((camZ - r.groundZ) * focalY) / z;
      const suvSy = horizonY + ((camZ - r.z) * focalY) / z;
      const scale = (50 * yScale) / z;

      const camToRacer = Math.atan2(dy, dx);
      const displayHeading = r.heading + (r.visualYaw || 0);
      const rel = normalizeAngle(camToRacer - displayHeading);
      const frame = Math.round((rel / (Math.PI * 2)) * SPRITE_SHEET.frames) % SPRITE_SHEET.frames;

      drawList.push({
        kind: 'racer',
        z,
        sx,
        groundSy,
        suvSy,
        altitude: Math.max(0, r.z - r.groundZ),
        scale,
        frame,
        racer: r,
      });
    }

    // Collect 3D dust / spark / boost particles
    for (const p of particles) {
      const dx = p.x - camX;
      const dy = p.y - camY;
      const z = dx * fx + dy * fy;
      if (z < 6 || z > 360) continue;
      const lat = dx * rx + dy * ry;
      const sx = vpW * 0.5 + (lat * focalX) / (z * fovScale);
      if (sx < -20 || sx > vpW + 20) continue;
      const sy = horizonY + ((camZ - p.z) * focalY) / z;
      const size = Math.max(1.5, (p.size * 28 * yScale) / z);
      drawList.push({
        kind: 'particle',
        z,
        sx,
        sy,
        size,
        color: p.color,
        alpha: clamp(p.life / p.maxLife, 0, 1),
      });
    }

    // Painter's algorithm: farthest first
    drawList.sort((a, b) => b.z - a.z);

    const depthBuf = this.depthBuffer;
    const clipYs = this._clipYs;

    for (const item of drawList) {
      if (item.kind === 'particle') {
        const px = Math.round(item.sx);
        const py = Math.round(item.sy);
        if (px >= 0 && px < vpW && py >= 0 && py < vpH) {
          if (depthBuf[px * SCREEN_H + py] < item.z - 2.0) continue;
        }
        ctx.globalAlpha = item.alpha * 0.85;
        ctx.fillStyle = item.color;
        const s = item.size;
        ctx.fillRect(item.sx - s * 0.5, item.sy - s * 0.5, s, s);
        ctx.globalAlpha = 1;
      } else if (item.kind === 'boulder') {
        const b = item.boulder;
        const bSheet = this.assets.boulderSheet;
        const dw = bSheet.frameW * item.scale * b.size;
        const dh = bSheet.frameH * item.scale * b.size;

        const drawX = Math.round(item.sx - dw * 0.5);
        const drawY = Math.round(item.boulderSy - dh * 0.88);
        const drawW = Math.round(dw);
        const drawH = Math.round(dh);

        const x0 = Math.max(0, drawX);
        const x1 = Math.min(vpW - 1, drawX + drawW - 1);
        if (x1 < x0) continue;

        const shadowCenterY = item.groundSy - 1.5 * item.scale * b.size;
        const topY = Math.min(drawY, Math.floor(shadowCenterY - dh * 0.12));
        const bottomY = Math.max(drawY + drawH, Math.ceil(shadowCenterY + dh * 0.12));
        if (bottomY <= 0 || topY >= vpH) continue;

        // Per-column terrain/wall depth occlusion (same binary search as racers)
        const compareZ = item.z - (2.0 + item.z * 0.02);
        const groundAllowY = Math.ceil(item.groundSy + dh * 0.14);
        const span = x1 - x0 + 1;
        let maxClipY = 0;
        let minClipY = vpH;

        for (let i = 0; i < span; i++) {
          const colOffset = (x0 + i) * SCREEN_H;
          let lo = 0;
          let hi = vpH;
          while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (depthBuf[colOffset + mid] >= compareZ) {
              lo = mid + 1;
            } else {
              hi = mid;
            }
          }
          if (lo >= item.groundSy - 1 && lo < groundAllowY) {
            lo = groundAllowY;
          }
          clipYs[i] = lo;
          if (lo > maxClipY) maxClipY = lo;
          if (lo < minClipY) minClipY = lo;
        }

        if (maxClipY <= topY) continue;

        const needsClip = minClipY < bottomY;
        if (needsClip) {
          ctx.save();
          ctx.beginPath();
          ctx.moveTo(x0, 0);
          ctx.lineTo(x1 + 1, 0);
          for (let i = span - 1; i >= 0; i--) {
            const x = x0 + i;
            const cy = clipYs[i];
            ctx.lineTo(x + 1, cy);
            ctx.lineTo(x, cy);
          }
          ctx.closePath();
          ctx.clip();
        }

        // Smooth fade-out during the final 0.35s before despawning
        const fadeAlpha = (b.hit && b.stoppedTimer > 0.65)
          ? clamp((1.0 - b.stoppedTimer) / 0.35, 0, 1)
          : 1;

        if (fadeAlpha < 1) ctx.globalAlpha = fadeAlpha;

        // Ground shadow beneath boulder
        const shadowShrink = 1 / (1 + item.altitude * 0.05);
        const shadowAlpha = clamp(0.45 * shadowShrink, 0.14, 0.45);
        ctx.fillStyle = `rgba(8, 10, 16, ${shadowAlpha.toFixed(2)})`;
        ctx.beginPath();
        ctx.ellipse(
          item.sx,
          shadowCenterY,
          dw * 0.36 * shadowShrink,
          dh * 0.12 * shadowShrink,
          0,
          0,
          Math.PI * 2
        );
        ctx.fill();

        const srcX = (b.variant % bSheet.frames) * bSheet.frameW;
        ctx.drawImage(
          bSheet.canvas,
          srcX,
          0,
          bSheet.frameW,
          bSheet.frameH,
          drawX,
          drawY,
          drawW,
          drawH
        );

        if (fadeAlpha < 1) ctx.globalAlpha = 1;
        if (needsClip) {
          ctx.restore();
        }
      } else if (item.kind === 'scenery') {
        const s = item.scenery;
        const sheet = item.sheet;
        const isTree = s.type === SCENERY_TYPES.TREE;
        const isGrass = s.type === SCENERY_TYPES.GRASS_TUFT;
        const spriteScale = isTree ? s.size * 1.45 : isGrass ? s.size * 0.85 : s.size;
        const dw = sheet.frameW * item.scale * spriteScale;
        const dh = sheet.frameH * item.scale * spriteScale;

        const anchorRatio = isTree ? 0.94 : isGrass ? 0.88 : 0.88;
        const drawX = Math.round(item.sx - dw * 0.5);
        const drawY = Math.round(item.groundSy - dh * anchorRatio);
        const drawW = Math.round(dw);
        const drawH = Math.round(dh);

        const x0 = Math.max(0, drawX);
        const x1 = Math.min(vpW - 1, drawX + drawW - 1);
        if (x1 < x0) continue;

        const shadowCenterY = item.groundSy - 1.2 * item.scale * spriteScale;
        const topY = Math.min(drawY, Math.floor(shadowCenterY - dh * 0.10));
        const bottomY = Math.max(drawY + drawH, Math.ceil(shadowCenterY + dh * 0.10));
        if (bottomY <= 0 || topY >= vpH) continue;

        // Per-column terrain/wall depth occlusion
        const compareZ = item.z - (2.0 + item.z * 0.02);
        const groundAllowY = Math.ceil(item.groundSy + dh * 0.12);
        const span = x1 - x0 + 1;
        let maxClipY = 0;
        let minClipY = vpH;

        for (let i = 0; i < span; i++) {
          const colOffset = (x0 + i) * SCREEN_H;
          let lo = 0;
          let hi = vpH;
          while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (depthBuf[colOffset + mid] >= compareZ) {
              lo = mid + 1;
            } else {
              hi = mid;
            }
          }
          if (lo >= item.groundSy - 1 && lo < groundAllowY) {
            lo = groundAllowY;
          }
          clipYs[i] = lo;
          if (lo > maxClipY) maxClipY = lo;
          if (lo < minClipY) minClipY = lo;
        }

        if (maxClipY <= topY) continue;

        const needsClip = minClipY < bottomY;
        if (needsClip) {
          ctx.save();
          ctx.beginPath();
          ctx.moveTo(x0, 0);
          ctx.lineTo(x1 + 1, 0);
          for (let i = span - 1; i >= 0; i--) {
            const x = x0 + i;
            const cy = clipYs[i];
            ctx.lineTo(x + 1, cy);
            ctx.lineTo(x, cy);
          }
          ctx.closePath();
          ctx.clip();
        }

        // Smooth distance fade near far draw cutoff so scenery doesn't pop in abruptly
        const fadeStart = item.maxDist - 55;
        const distAlpha = item.z > fadeStart
          ? clamp((item.maxDist - item.z) / 55, 0, 1)
          : 1;
        if (distAlpha < 1) ctx.globalAlpha = distAlpha;

        // Ground shadow beneath static boulders and trees
        if (!isGrass) {
          ctx.fillStyle = isTree ? 'rgba(8, 12, 10, 0.36)' : 'rgba(8, 10, 16, 0.42)';
          ctx.beginPath();
          ctx.ellipse(
            item.sx,
            shadowCenterY,
            dw * (isTree ? 0.34 : 0.36),
            dh * (isTree ? 0.08 : 0.12),
            0,
            0,
            Math.PI * 2
          );
          ctx.fill();
        }

        const srcX = (s.variant % sheet.frames) * sheet.frameW;
        ctx.drawImage(
          sheet.canvas,
          srcX,
          0,
          sheet.frameW,
          sheet.frameH,
          drawX,
          drawY,
          drawW,
          drawH
        );

        if (distAlpha < 1) ctx.globalAlpha = 1;
        if (needsClip) {
          ctx.restore();
        }
      } else {
        const r = item.racer;
        const sheet = this.assets.suvSheets.get(r.vehicleId) || this.assets.suvSheetImg;
        const dw = SPRITE_SHEET.frameW * item.scale;
        const dh = SPRITE_SHEET.frameH * item.scale;
        const bounce = r.bounceOffset ? r.bounceOffset * item.scale : 0;

        const drawX = Math.round(item.sx - dw * 0.5);
        const drawY = Math.round(item.suvSy - dh * 0.86 - bounce);
        const drawW = Math.round(dw);
        const drawH = Math.round(dh);

        const x0 = Math.max(0, r.exploded ? Math.floor(item.sx - dw * 0.42) : drawX);
        const x1 = Math.min(vpW - 1, r.exploded ? Math.ceil(item.sx + dw * 0.42) : drawX + drawW - 1);
        if (x1 < x0) continue;

        const shadowCenterY = item.groundSy - 2 * item.scale;
        const topY = r.exploded
          ? Math.floor(shadowCenterY - dh * 0.16)
          : Math.min(drawY, Math.floor(shadowCenterY - dh * 0.11));
        const bottomY = r.exploded
          ? Math.ceil(shadowCenterY + dh * 0.16)
          : Math.max(drawY + drawH, Math.ceil(shadowCenterY + dh * 0.11));
        if (bottomY <= 0 || topY >= vpH) continue;

        // Per-column depth occlusion against terrain/walls.
        // Because terrain depth in each column is monotonically non-increasing from top (y=0)
        // to bottom (y=vpH-1), binary search finds the exact screen-Y boundary where closer
        // terrain/walls start occluding this car.
        const compareZ = item.z - (2.2 + item.z * 0.02);
        const groundAllowY = Math.ceil(item.groundSy + dh * 0.16);
        const span = x1 - x0 + 1;
        let maxClipY = 0;
        let minClipY = vpH;

        for (let i = 0; i < span; i++) {
          const colOffset = (x0 + i) * SCREEN_H;
          let lo = 0;
          let hi = vpH;
          while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (depthBuf[colOffset + mid] >= compareZ) {
              lo = mid + 1;
            } else {
              hi = mid;
            }
          }
          // If no wall/hill rises above the car's ground contact point in this column,
          // let the lower tire/shadow overhang draw on the flat road beneath the car.
          if (lo >= item.groundSy - 1 && lo < groundAllowY) {
            lo = groundAllowY;
          }
          clipYs[i] = lo;
          if (lo > maxClipY) maxClipY = lo;
          if (lo < minClipY) minClipY = lo;
        }

        // Completely hidden behind walls/terrain
        if (maxClipY <= topY) continue;

        const needsClip = minClipY < bottomY;
        if (needsClip) {
          ctx.save();
          ctx.beginPath();
          ctx.moveTo(x0, 0);
          ctx.lineTo(x1 + 1, 0);
          for (let i = span - 1; i >= 0; i--) {
            const x = x0 + i;
            const cy = clipYs[i];
            ctx.lineTo(x + 1, cy);
            ctx.lineTo(x, cy);
          }
          ctx.closePath();
          ctx.clip();
        }

        if (r.exploded) {
          if (r.dnfReason !== DNF_REASONS.QUIT) {
            // Charred crater / scorch mark where the SUV exploded
            ctx.fillStyle = 'rgba(18, 12, 10, 0.78)';
            ctx.beginPath();
            ctx.ellipse(item.sx, shadowCenterY, dw * 0.42, dh * 0.16, 0, 0, Math.PI * 2);
            ctx.fill();
          }
        } else {
          // Ground shadow stays planted on the terrain while the SUV rises above it!
          const shadowShrink = 1 / (1 + item.altitude * 0.045);
          const shadowAlpha = clamp(0.48 * shadowShrink, 0.14, 0.48);
          ctx.fillStyle = `rgba(8, 10, 16, ${shadowAlpha.toFixed(2)})`;
          ctx.beginPath();
          ctx.ellipse(
            item.sx,
            shadowCenterY,
            dw * 0.34 * shadowShrink,
            dh * 0.11 * shadowShrink,
            0,
            0,
            Math.PI * 2
          );
          ctx.fill();

          // Turbo exhaust glow when boosting
          if (r.boostTimer > 0 || r.manualBoosting) {
            ctx.fillStyle = 'rgba(60, 235, 255, 0.55)';
            ctx.beginPath();
            ctx.ellipse(item.sx, item.suvSy - dh * 0.22, dw * 0.22, dh * 0.12, 0, 0, Math.PI * 2);
            ctx.fill();
          }

          // Draw SUV frame from 16-angle sprite sheet at true 3D elevation
          const srcX = item.frame * SPRITE_SHEET.frameW;
          ctx.drawImage(
            sheet,
            srcX,
            0,
            SPRITE_SHEET.frameW,
            SPRITE_SHEET.frameH,
            drawX,
            drawY,
            drawW,
            drawH
          );
        }

        if (needsClip) {
          ctx.restore();
        }

        // Floating nameplate over online human opponents (alive roof or DNF crash shadow; hide for disconnected players)
        if (r.isHuman && !r.isLocalPlayer && !r.disconnected && r.dnfReason !== DNF_REASONS.QUIT && r.displayName && item.z > 6 && item.z < 260) {
          const centerIdx = Math.max(0, Math.min(span - 1, Math.round(item.sx) - x0));
          const anchorY = r.exploded ? topY : drawY;
          const visibleThreshold = r.exploded ? topY : drawY + 2;
          if (clipYs[centerIdx] > visibleThreshold) {
            const baseName = String(r.displayName).toUpperCase().slice(0, 14);
            const label = r.exploded ? `${baseName} • ${getDnfShortLabel(r.dnfReason)}` : baseName;
            ctx.save();
            ctx.font = 'bold 8px "Courier New", monospace';
            const textW = Math.ceil(ctx.measureText(label).width);
            const padX = 4;
            const pillW = textW + padX * 2;
            const pillH = 11;
            const px = Math.round(item.sx - pillW * 0.5);
            const py = Math.max(2, Math.round(anchorY - pillH - (r.exploded ? 4 : 3)));

            ctx.fillStyle = r.exploded ? 'rgba(38, 8, 14, 0.84)' : 'rgba(6, 12, 26, 0.82)';
            ctx.fillRect(px, py, pillW, pillH);
            ctx.strokeStyle = r.exploded ? '#ff4d4d' : '#5ce6ff';
            ctx.lineWidth = 1;
            ctx.strokeRect(px + 0.5, py + 0.5, pillW - 1, pillH - 1);

            ctx.fillStyle = r.exploded ? '#ffd24d' : '#ffffff';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(label, item.sx, py + pillH * 0.5 + 0.5);
            ctx.restore();
          }
        }
      }
    }
  }
}
