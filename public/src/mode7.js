// Heightmap-enabled Mode 7 / Voxel-Space 2D Canvas renderer:
// - Three-layer parallax skybox (assets/sky/, see sky-layers.js)
// - Front-to-back column heightmap projection using assets/track-map.png + assets/track-height.png
// - Depth-sorted 16-angle SUV billboards with grounded shadows & airborne elevation separation

import { SCREEN_W, SCREEN_H, HORIZON_Y } from './screen-mode.js';
import { MODE7, SPRITE_SHEET, DNF_REASONS, getDnfShortLabel, getWeatherMode, blendDaylight, nightSkyWeatherId, applyLightningFlash } from './config.js';
import { getRacerSpriteSheet, getTailLightSheet, racerTailLightsOn } from './assets.js';
import { posedSpriteCorners, SEAM_V } from './vehicle-fx.js';
import { MAX_TERRAIN_HEIGHT, SCENERY_TYPES } from './track-data.js';
import { runCosmeticHook, hasRacerCapability } from './part-hooks.js';
import { viewRollTransform } from './screen-project.js';
import { trailerWorldPose } from './physics.js';
import { scatter01, snowCoverSheet } from './weather-look.js';
import { withFog, fogOf, fogAt, fogShadow, fogSkyBands } from './fog-look.js';
import { buildStructureMesh, structureTextureFor, STRUCTURE_VERTEX_FLOATS, STRUCTURE_MESH_SLOTS } from './structures.js';
import { getStructureTexture, getStructureTexturePixels } from './structure-textures.js';
import { getFlagImage, flagAspect, computeFlagCloth, FLAG_POLE_VISUAL_RADIUS, FLAG_FINIAL_RADIUS } from './flag-render.js';
import {
  getLightImage,
  lampHeadSize,
  lampHeadAspect,
  lampPanelGeometry,
  lampPanelFacing,
  lightPostNightLevel,
  lightPostGain,
  collectLightPostSpots,
  poolLightAt,
  poolStructureLightAt,
  LAMP_GAIN,
  LIGHT_POST_VISUAL_RADIUS,
} from './light-post-render.js';
import { SKY_LAYERS, SKY_STRIP_W, SKY_STRIP_H, AURORA_PARALLAX, getSkyLayers, skyLayersForWeather, skyAllowsAurora, skyTopColor, skyLayerScroll } from './sky-layers.js';

/** True when screen point (px, py) lies inside the circle inscribed in projected quad q. */
function insideProjectedCircle(px, py, q) {
  const ax = q.ax;
  const ay = q.ay;
  const bx = q.bx - ax;
  const by = q.by - ay;
  const cx = q.cx - ax;
  const cy = q.cy - ay;
  const dx = ax - q.bx + q.dx - q.cx;
  const dy = ay - q.by + q.dy - q.cy;
  const hx = px - ax;
  const hy = py - ay;
  const cross = (ux, uy, vx, vy) => ux * vy - uy * vx;
  const k2 = cross(dx, dy, cx, cy);
  const k1 = cross(bx, by, cx, cy) + cross(hx, hy, dx, dy);
  const k0 = cross(hx, hy, bx, by);
  let u;
  let v;
  if (Math.abs(k2) < 1e-5) {
    if (Math.abs(k1) < 1e-8) return false;
    v = -k0 / k1;
    const denX = bx + dx * v;
    const denY = by + dy * v;
    u = Math.abs(denX) > Math.abs(denY) ? (hx - cx * v) / denX : (hy - cy * v) / denY;
  } else {
    const disc = k1 * k1 - 4 * k0 * k2;
    if (disc < 0) return false;
    const sqrt = Math.sqrt(disc);
    v = (-k1 - sqrt) / (2 * k2);
    if (v < -0.02 || v > 1.02) v = (-k1 + sqrt) / (2 * k2);
    const denX = bx + dx * v;
    const denY = by + dy * v;
    u = Math.abs(denX) > Math.abs(denY) ? (hx - cx * v) / denX : (hy - cy * v) / denY;
  }
  const du = u - 0.5;
  const dv = v - 0.5;
  return du * du + dv * dv <= 0.25;
}

const STRUCT_Z_NEAR = 4.0;
/** Lamps lighting the ground at once (the software terrain loop runs per pixel). */
const MAX_LAMP_SPOTLIGHTS = 8;
const STRUCT_LIGHT = (() => {
  const l = [-0.5, -0.35, 0.8];
  const len = Math.hypot(l[0], l[1], l[2]);
  return [l[0] / len, l[1] / len, l[2] / len];
})();

const STRUCT_LAMP_SETBACK = 4.0; // beam origin sits this far ahead of the car center
const LAMP_HEIGHT = 2.2; // above the car's elevation

const SPOT_MAX_DIST = 170;
const SPOT_MAX_DIST_SQ = SPOT_MAX_DIST * SPOT_MAX_DIST;
const SPOT_INV_MAX_DIST_SQ = 1 / SPOT_MAX_DIST_SQ;
const SPOT_HALF_ANGLE = 0.46; // ~26.4 deg half-angle (~53 deg beam)
const SPOT_COS_HALF = Math.cos(SPOT_HALF_ANGLE);
const SPOT_SIN_HALF = Math.sin(SPOT_HALF_ANGLE);
const SPOT_COS_HALF_SQ = SPOT_COS_HALF * SPOT_COS_HALF;
const SPOT_INV_COS_SPAN = 1 / (1 - SPOT_COS_HALF_SQ);

const LIGHTBAR_MAX_DIST = 250;
const LIGHTBAR_MAX_DIST_SQ = LIGHTBAR_MAX_DIST * LIGHTBAR_MAX_DIST;
const LIGHTBAR_INV_MAX_DIST_SQ = 1 / LIGHTBAR_MAX_DIST_SQ;
const LIGHTBAR_HALF_ANGLE = 0.66; // ~37.8 deg half-angle (~76 deg wide LED beam)
const LIGHTBAR_COS_HALF = Math.cos(LIGHTBAR_HALF_ANGLE);
const LIGHTBAR_SIN_HALF = Math.sin(LIGHTBAR_HALF_ANGLE);
const LIGHTBAR_COS_HALF_SQ = LIGHTBAR_COS_HALF * LIGHTBAR_COS_HALF;
const LIGHTBAR_INV_COS_SPAN = 1 / (1 - LIGHTBAR_COS_HALF_SQ);

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function normalizeAngle(a) {
  const tau = Math.PI * 2;
  return ((a % tau) + tau) % tau;
}

export class Mode7Renderer {
  constructor(canvas, assets, hudCanvas = null) {
    this.isWebGL = false;
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.ctx.imageSmoothingEnabled = false;
    this.hudCanvas = hudCanvas;
    this.hudCtx = hudCanvas ? hudCanvas.getContext('2d') : this.ctx;
    this.assets = assets;

    // Offscreen full-screen terrain buffer (alpha = 0 where sky shows through)
    this.terrainCanvas = document.createElement('canvas');
    this._allocScreenBuffers();

    // Reusable offscreen scratch canvas for uniform per-sprite weather/headlight shading
    this._spriteCanvas = document.createElement('canvas');
    this._spriteCanvas.width = 128;
    this._spriteCanvas.height = 128;
    this._spriteCtx = this._spriteCanvas.getContext('2d');
    this._spriteCtx.imageSmoothingEnabled = false;
    this._spotEval = { warm: 0, white: 0, total: 0 };
  }

  /** Buffers sized to the drawn picture. */
  _allocScreenBuffers() {
    this.terrainCanvas.width = SCREEN_W;
    this.terrainCanvas.height = SCREEN_H;
    this.terrainCtx = this.terrainCanvas.getContext('2d');
    this.terrainImage = this.terrainCtx.createImageData(SCREEN_W, SCREEN_H);
    this.terrainPixels = this.terrainImage.data;

    // Column-major per-pixel terrain depth buffer (index = sx * SCREEN_H + y)
    // Used to occlude cars, shadows, and particles behind walls and hills.
    this.depthBuffer = new Float32Array(SCREEN_W * SCREEN_H);
    this._clipYs = new Int16Array(SCREEN_W);
  }

  /** Follow a change of picture size (4:3 mode); resizing the canvas also reset its context. */
  resize() {
    this.ctx.imageSmoothingEnabled = false;
    if (this.terrainCanvas.width !== SCREEN_W || this.terrainCanvas.height !== SCREEN_H) this._allocScreenBuffers();
  }

  setMapAssets(assets) {
    this.assets = assets;
  }

  setChunkedTrack(track) {
    if (!this.assets) this.assets = {};
    this.assets.chunkTrack = track;
  }

  clearHud() {
    if (this.hudCtx && this.hudCtx !== this.ctx) {
      this.hudCtx.clearRect(0, 0, SCREEN_W, SCREEN_H);
    }
  }

  render(camera, racers, particles, viewport = null, options = null) {
    const ctx = this.ctx;
    const weatherMode = applyLightningFlash(
      withFog(blendDaylight(
        getWeatherMode(options && options.weather, Boolean(options && options.isRain)),
        options ? options.daylight : null,
        options && options.moonIllumination
      ), options && options.morningFog),
      options && options.lightningFlash
    );
    const isRain = weatherMode.isRain;
    const isSnow = Boolean(weatherMode.isSnow || weatherMode.id === 'snow' || weatherMode.id === 'snowstorm');
    const isStorm = Boolean(weatherMode.isStorm || weatherMode.id === 'storm' || weatherMode.id === 'snowstorm');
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
    ctx.fillStyle = weatherMode.skyFill;
    ctx.fillRect(0, 0, vpW, vpH);

    const daylight = Number.isFinite(weatherMode.daylight)
      ? clamp(weatherMode.daylight, 0, 1)
      : (options && Number.isFinite(options.daylight) ? clamp(options.daylight, 0, 1) : 1);
    const daySkyId = weatherMode.id || 'clear';
    const nightSkyId = nightSkyWeatherId(weatherMode);
    const skyDrawH = Math.ceil(SKY_STRIP_H * yScale);
    const skyTopY = horizonY - baseHorizonY;
    const sky = getSkyLayers();
    if (sky) {
      const moonPhase = options && options.moonPhase;
      const daySky = skyLayersForWeather(sky, daySkyId, moonPhase) || sky.clear;
      const nightSky = skyLayersForWeather(sky, nightSkyId, moonPhase) || sky.night;
      // Crossfade day ↔ night per layer with the same daylight factor as terrain lighting.
      const nightAlpha = daySkyId === nightSkyId ? 0 : 1 - daylight;
      if (skyTopY > 0) {
        const top = skyTopColor(daySky, nightSky, nightAlpha);
        ctx.fillStyle = `rgb(${top[0]},${top[1]},${top[2]})`;
        ctx.fillRect(0, 0, vpW, skyTopY);
      }
      const drawSkyLayer = (strip, scrollX) => {
        const firstChunk = Math.min(vpW, SKY_STRIP_W - scrollX);
        ctx.drawImage(strip, scrollX, 0, firstChunk, SKY_STRIP_H, 0, skyTopY, firstChunk, skyDrawH);
        if (firstChunk < vpW) {
          const rem = vpW - firstChunk;
          ctx.drawImage(strip, 0, 0, rem, SKY_STRIP_H, firstChunk, skyTopY, rem, skyDrawH);
        }
      };
      const auroraAlpha = skyAllowsAurora(daySkyId)
        ? Math.max(0, Math.min(1, Number(options && options.auroraOpacity) || 0))
        : 0;
      for (const layer of SKY_LAYERS) {
        const scrollX = skyLayerScroll(camera.angle, layer.parallax);
        if (nightAlpha < 0.999) drawSkyLayer(daySky[layer.id], scrollX);
        if (nightAlpha > 0.001) {
          ctx.globalAlpha = nightAlpha;
          drawSkyLayer(nightSky[layer.id], scrollX);
          ctx.globalAlpha = 1;
        }
        if (layer.id === 'sky' && auroraAlpha > 0.001 && sky.aurora) {
          ctx.globalAlpha = auroraAlpha;
          drawSkyLayer(sky.aurora, skyLayerScroll(camera.angle, AURORA_PARALLAX));
          ctx.globalAlpha = 1;
        }
      }
    } else if (skyTopY > 0) {
      ctx.fillStyle = weatherMode.skyTopFill;
      ctx.fillRect(0, 0, vpW, skyTopY);
    }
    const [hazeR, hazeG, hazeB] = weatherMode.fogColor || MODE7.fogColor;
    for (const band of fogSkyBands(fogOf(weatherMode), horizonY, vpH)) {
      ctx.fillStyle = `rgba(${hazeR}, ${hazeG}, ${hazeB}, ${band.alpha.toFixed(3)})`;
      ctx.fillRect(0, band.y0, vpW, band.y1 - band.y0);
    }

    // 2. Heightmap-displaced Mode 7 terrain projection (+ self-levelling flat water planes + headlights)
    const waterLevelMap = options && options.waterLevelMap ? options.waterLevelMap : null;
    const timeSec = (options && options.time) || 0;
    const lightPosts = (options && options.lightPosts) || null;
    const spotlights = this._collectSpotlights(camera, racers, weatherMode, lightPosts);
    this._renderHeightTerrain(camera, horizonY, vpW, vpH, focalX, focalY, weatherMode, waterLevelMap, timeSec, spotlights);
    if (options && options.structures && options.structures.length) {
      this._renderStructuresSoftware(options.structures, camera, horizonY, vpW, vpH, focalX, focalY, weatherMode, spotlights);
    }
    this._frameVehicleFx = (options && options.vehicleFx) || null;
    for (const marks of [options && options.poiMarkers, this._frameVehicleFx]) {
      if (!marks) continue;
      this._renderGroundMarks(marks, camera, horizonY, vpW, vpH, focalX, focalY, weatherMode, spotlights);
    }
    this.terrainCtx.putImageData(this.terrainImage, 0, 0, 0, 0, vpW, vpH);
    ctx.drawImage(this.terrainCanvas, 0, 0, vpW, vpH, 0, 0, vpW, vpH);

    // 3. Depth-sorted billboards (SUVs + boulders + scenery + grounded shadows + 3D particles)
    const boulders = options && options.boulders ? options.boulders : null;
    const scenery = options && options.scenery ? options.scenery : null;
    this._rivalRacerId = (options && options.rivalRacerId) || null;
    // Parked dummy cars draw through the racer sprite path (but cast no headlights)
    const dummyCars = options && options.dummyCars;
    const billboardRacers = dummyCars && dummyCars.length ? racers.concat(dummyCars) : racers;
    // Flag poles join the billboard depth sort; their cloth animates with the frame time
    this._frameFlagPoles = (options && options.flagPoles) || null;
    this._frameLightPosts = lightPosts;
    this._frameTime = timeSec;
    this._renderBillboards(ctx, camera, horizonY, billboardRacers, particles, vpW, vpH, focalX, focalY, yScale, boulders, scenery, weatherMode, spotlights);

    // 4. Radial focal-point speed-line particles (>90 MPH, tilted by nose/turn/drift angle)
    this._renderSpeedLines(ctx, camera, horizonY, particles, vpW, vpH, yScale);

    // 5. Falling rain streaks overlay when rain weather is active
    if (isRain) {
      this._renderRainOverlay(ctx, vpW, vpH, camera.angle, options.time || 0, isStorm);
    } else if (isSnow) {
      this._renderSnowOverlay(ctx, vpW, vpH, camera.angle, options.time || 0, weatherMode.id === 'snowstorm');
    }
    if (weatherMode.lightningFlash > 0.001) {
      ctx.fillStyle = `rgba(236, 244, 255, ${0.18 + weatherMode.lightningFlash * 0.42})`;
      ctx.fillRect(0, 0, vpW, vpH);
    }

    ctx.restore();

    // 6. Camera roll: copy the finished viewport aside and draw it back rotated + cover-zoomed.
    const roll = viewRollTransform(camera, vpW, vpH);
    if (roll) this._applyViewRoll(ctx, roll, vpX, vpY, vpW, vpH);
  }

  _applyViewRoll(ctx, roll, vpX, vpY, vpW, vpH) {
    if (!this._rollCanvas) {
      this._rollCanvas = document.createElement('canvas');
      this._rollCtx = this._rollCanvas.getContext('2d');
    }
    if (this._rollCanvas.width !== vpW || this._rollCanvas.height !== vpH) {
      this._rollCanvas.width = vpW;
      this._rollCanvas.height = vpH;
    }
    this._rollCtx.drawImage(this.canvas, vpX, vpY, vpW, vpH, 0, 0, vpW, vpH);
    ctx.save();
    ctx.beginPath();
    ctx.rect(vpX, vpY, vpW, vpH);
    ctx.clip();
    ctx.imageSmoothingEnabled = false; // hard pixel edges, no blur (jaggies are the look)
    ctx.translate(vpX + vpW * 0.5, vpY + vpH * 0.5);
    ctx.rotate(-roll.roll);
    ctx.scale(roll.scale, roll.scale);
    ctx.drawImage(this._rollCanvas, -vpW * 0.5, -vpH * 0.5);
    ctx.restore();
  }

  _collectSpotlights(camera, racers, weatherMode, lightPosts) {
    const spotlights = this._collectCarSpotlights(camera, racers, weatherMode);
    const lamps = collectLightPostSpots(lightPosts, camera, weatherMode, MAX_LAMP_SPOTLIGHTS);
    for (let i = 0; i < lamps.length; i++) spotlights.push(lamps[i]);
    return spotlights;
  }

  _collectCarSpotlights(camera, racers, weatherMode) {
    const spotlights = [];
    const headlightGain = weatherMode && weatherMode.headlights ? (weatherMode.headlightGain || 0.75) : 0;
    if (headlightGain <= 0 || !racers || racers.length === 0) return spotlights;

    const camX = camera.x;
    const camY = camera.y;
    for (let i = 0; i < racers.length; i++) {
      const r = racers[i];
      if (!r || r.exploded || r.disconnected || r.headlightsOn === false) continue;
      const rdx = r.x - camX;
      const rdy = r.y - camY;
      if (rdx * rdx + rdy * rdy > 560 * 560) continue;
      const defaultLed = hasRacerCapability(r, 'ledLightBar') || Boolean(r.hasLightBar || (r.spec && r.spec.hasLightBar));
      const beam = runCosmeticHook(
        r,
        'onVisualEffect',
        { racer: r, weatherMode },
        { kind: 'headlightBeam', isLed: defaultLed, gainMult: defaultLed ? 1.2 : 1.0 }
      );
      const isLed = Boolean(beam && beam.isLed);
      const maxDist = isLed ? LIGHTBAR_MAX_DIST : SPOT_MAX_DIST;
      const sinHalf = isLed ? LIGHTBAR_SIN_HALF : SPOT_SIN_HALF;
      const heading = r.heading + (r.visualYaw || 0) * 0.5;
      const ldx = Math.cos(heading);
      const ldy = Math.sin(heading);
      const ox = r.x + ldx * 4.0;
      const oy = r.y + ldy * 4.0;
      const tipX = ox + ldx * maxDist;
      const tipY = oy + ldy * maxDist;
      const px = -ldy * sinHalf * maxDist;
      const py = ldx * sinHalf * maxDist;
      const c1x = tipX + px;
      const c1y = tipY + py;
      const c2x = tipX - px;
      const c2y = tipY - py;
      spotlights.push({
        ox,
        oy,
        oz: (r.z || 0) + LAMP_HEIGHT,
        dx: ldx,
        dy: ldy,
        minX: Math.min(ox, tipX, c1x, c2x),
        maxX: Math.max(ox, tipX, c1x, c2x),
        minY: Math.min(oy, tipY, c1y, c2y),
        maxY: Math.max(oy, tipY, c1y, c2y),
        maxDistSq: isLed ? LIGHTBAR_MAX_DIST_SQ : SPOT_MAX_DIST_SQ,
        invMaxDistSq: isLed ? LIGHTBAR_INV_MAX_DIST_SQ : SPOT_INV_MAX_DIST_SQ,
        cosHalfSq: isLed ? LIGHTBAR_COS_HALF_SQ : SPOT_COS_HALF_SQ,
        invCosSpan: isLed ? LIGHTBAR_INV_COS_SPAN : SPOT_INV_COS_SPAN,
        gain: headlightGain * (Number.isFinite(beam && beam.gainMult) ? beam.gainMult : (isLed ? 1.2 : 1.0)),
        isLed,
      });
    }
    return spotlights;
  }

  _evalSpotlightAt(wx, wy, spotlights) {
    let warm = 0;
    let white = 0;
    for (let s = 0; s < spotlights.length; s++) {
      const sp = spotlights[s];
      if (wx < sp.minX || wx > sp.maxX || wy < sp.minY || wy > sp.maxY) continue;
      if (sp.isPool) {
        const c = poolLightAt(sp, wx, wy);
        if (sp.isLed) white += c;
        else warm += c;
        continue;
      }
      const vx = wx - sp.ox;
      const vy = wy - sp.oy;
      const distSq = vx * vx + vy * vy;
      if (distSq > sp.maxDistSq || distSq < 0.25) continue;
      const dot = vx * sp.dx + vy * sp.dy;
      if (dot <= 0) continue;
      const dotSq = dot * dot;
      if (dotSq <= distSq * sp.cosHalfSq) continue;
      const cosRatio = (dotSq / distSq - sp.cosHalfSq) * sp.invCosSpan;
      const distFalloff = 1 - distSq * sp.invMaxDistSq;
      const contrib = distFalloff * distFalloff * (0.28 + 0.72 * cosRatio) * sp.gain;
      if (sp.isLed) white += contrib;
      else warm += contrib;
    }
    let total = warm + white;
    if (total > 1.35) {
      const scale = 1.35 / total;
      warm *= scale;
      white *= scale;
      total = 1.35;
    }
    const out = this._spotEval;
    out.warm = warm;
    out.white = white;
    out.total = total;
    return out;
  }

  /**
   * Headlight contribution on a structure surface point with outward normal n: the terrain beam
   * cone plus surface facing and vertical beam spread. Keep in sync with STRUCTURE_FS in mode7-webgl.js.
   */
  _evalStructureLight(wx, wy, wz, nx, ny, nz, spotlights) {
    let warm = 0;
    let white = 0;
    for (let s = 0; s < spotlights.length; s++) {
      const sp = spotlights[s];
      if (sp.isPool) {
        const c = poolStructureLightAt(sp, wx, wy, wz, nx, ny, nz);
        if (sp.isLed) white += c;
        else warm += c;
        continue;
      }
      // Measure from the car center: the lamp itself can poke through a wall on contact
      const vx = wx - (sp.ox - sp.dx * STRUCT_LAMP_SETBACK);
      const vy = wy - (sp.oy - sp.dy * STRUCT_LAMP_SETBACK);
      const distSq = vx * vx + vy * vy;
      if (distSq > sp.maxDistSq || distSq < 0.25) continue;
      const dot = vx * sp.dx + vy * sp.dy;
      if (dot <= 0 || dot * dot <= distSq * sp.cosHalfSq) continue;
      const lz = sp.oz - wz;
      const planeDist = nz * lz - nx * vx - ny * vy;
      if (planeDist <= 0) continue; // lamp is behind this wall / under this roof
      const up = Math.max(0, nz);
      const incidence = Math.min(1, (1.5 * planeDist) / Math.sqrt(distSq + lz * lz));
      const facing = (incidence * (1 - up) + up) * Math.min(1, planeDist / 1.5);
      const t = clamp((-lz / Math.sqrt(distSq) - 0.12) / 0.63, 0, 1);
      const rise = 1 - 0.9 * t * t * (3 - 2 * t);
      const cosRatio = ((dot * dot) / distSq - sp.cosHalfSq) * sp.invCosSpan;
      const distFalloff = 1 - distSq * sp.invMaxDistSq;
      const contrib = distFalloff * distFalloff * (0.28 + 0.72 * cosRatio) * sp.gain * facing * rise;
      if (sp.isLed) white += contrib;
      else warm += contrib;
    }
    const scale = Math.min(1, 1.35 / Math.max(1e-6, warm + white));
    const out = this._spotEval;
    out.warm = warm * scale;
    out.white = white * scale;
    out.total = out.warm + out.white;
    return out;
  }

  _drawShadedSprite(ctx, img, srcX, srcY, srcW, srcH, drawX, drawY, drawW, drawH, shade, warmLight, whiteLight, fog, fogR, fogG, fogB, corners = null) {
    if (shade >= 0.995 && warmLight <= 0.005 && whiteLight <= 0.005 && fog <= 0.005) {
      if (corners) this._drawPosedSprite(ctx, img, srcX, corners);
      else ctx.drawImage(img, srcX, srcY, srcW, srcH, drawX, drawY, drawW, drawH);
      return;
    }
    if (this._spriteCanvas.width < srcW || this._spriteCanvas.height < srcH) {
      this._spriteCanvas.width = Math.max(this._spriteCanvas.width, srcW);
      this._spriteCanvas.height = Math.max(this._spriteCanvas.height, srcH);
      this._spriteCtx.imageSmoothingEnabled = false;
    }
    const sCtx = this._spriteCtx;
    sCtx.globalCompositeOperation = 'source-over';
    sCtx.clearRect(0, 0, srcW, srcH);
    sCtx.drawImage(img, srcX, srcY, srcW, srcH, 0, 0, srcW, srcH);
    sCtx.globalCompositeOperation = 'source-atop';
    if (shade < 0.995) {
      sCtx.fillStyle = `rgba(0, 0, 0, ${(1 - shade).toFixed(3)})`;
      sCtx.fillRect(0, 0, srcW, srcH);
    }
    const totalLight = warmLight + whiteLight;
    if (totalLight > 0.01) {
      const wFrac = whiteLight / totalLight;
      const tr = Math.round(255 * (1 - wFrac) + 236 * wFrac);
      const tg = Math.round(240 * (1 - wFrac) + 246 * wFrac);
      const tb = Math.round(200 * (1 - wFrac) + 255 * wFrac);
      sCtx.fillStyle = `rgba(${tr}, ${tg}, ${tb}, ${Math.min(0.36, totalLight * 0.24).toFixed(3)})`;
      sCtx.fillRect(0, 0, srcW, srcH);
    }
    if (fog > 0.01) {
      sCtx.fillStyle = `rgba(${fogR}, ${fogG}, ${fogB}, ${fog.toFixed(3)})`;
      sCtx.fillRect(0, 0, srcW, srcH);
    }
    sCtx.globalCompositeOperation = 'source-over';
    if (corners) this._drawPosedSprite(ctx, this._spriteCanvas, 0, corners);
    else ctx.drawImage(this._spriteCanvas, 0, 0, srcW, srcH, drawX, drawY, drawW, drawH);
  }

  /** Blend POI rings, tyre marks and oil into the terrain pixels, hidden where nearer ground or walls cover them. */
  _renderGroundMarks(marks, camera, horizonY, vpW, vpH, focalX, focalY, weatherMode, spotlights) {
    const out = this.terrainPixels;
    const depthBuf = this.depthBuffer;
    const ambient = weatherMode.ambient;
    const fogCol = weatherMode.fogColor || MODE7.fogColor;
    const viewFog = fogOf(weatherMode);
    const px = [0, 0, 0, 0];
    const py = [0, 0, 0, 0];
    marks.forEachVisibleMark(camera, vpW, vpH, focalX, focalY, horizonY, (q) => {
      const fog = fogAt(viewFog, q.z);
      const spot = spotlights && spotlights.length ? this._evalSpotlightAt(q.wx, q.wy, spotlights) : null;
      const lit = Math.min(1, Math.max(q.minLight, ambient + (1 - ambient) * (spot ? Math.min(1, spot.total) : 0))) * (1 - fog);
      const r = q.rgb[0] * lit + fogCol[0] * fog;
      const g = q.rgb[1] * lit + fogCol[1] * fog;
      const b = q.rgb[2] * lit + fogCol[2] * fog;
      const compareZ = q.z - (3.0 + q.z * 0.03);
      px[0] = q.ax; py[0] = q.ay; px[1] = q.bx; py[1] = q.by;
      px[2] = q.dx; py[2] = q.dy; px[3] = q.cx; py[3] = q.cy;
      const y0 = Math.max(0, Math.ceil(Math.min(q.ay, q.by, q.cy, q.dy) - 0.5));
      const y1 = Math.min(vpH - 1, Math.ceil(Math.max(q.ay, q.by, q.cy, q.dy) - 0.5) - 1);
      for (let y = y0; y <= y1; y++) {
        // Span of the quad at this pixel row's centre
        const yc = y + 0.5;
        let xa = Infinity;
        let xb = -Infinity;
        for (let i = 0; i < 4; i++) {
          const j = (i + 1) & 3;
          if ((py[i] <= yc) === (py[j] <= yc)) continue;
          const x = px[i] + ((yc - py[i]) / (py[j] - py[i])) * (px[j] - px[i]);
          if (x < xa) xa = x;
          if (x > xb) xb = x;
        }
        const x0 = Math.max(0, Math.ceil(xa - 0.5));
        const x1 = Math.min(vpW - 1, Math.ceil(xb - 0.5) - 1);
        for (let x = x0; x <= x1; x++) {
          if (q.round && !insideProjectedCircle(x + 0.5, yc, q)) continue;
          const d = (y * SCREEN_W + x) * 4;
          if (out[d + 3] === 0 || depthBuf[x * SCREEN_H + y] < compareZ) continue;
          out[d] += (r - out[d]) * q.alpha;
          out[d + 1] += (g - out[d + 1]) * q.alpha;
          out[d + 2] += (b - out[d + 2]) * q.alpha;
        }
      }
    });
  }

  /** Draw a leaning / squashed car frame (canvas source at srcX) from its posed corners. */
  _drawPosedSprite(ctx, img, srcX, corners) {
    const w = SPRITE_SHEET.frameW;
    const seamRow = Math.round(SPRITE_SHEET.frameH * SEAM_V);
    const { lower: l, body: b } = corners;
    // Wheels: column slices from the tilted seam down to the level ground line. They start one row
    // above the seam, under the body drawn next, so no ground shows through the join.
    const slices = 16;
    const srcW = w / slices;
    const dstW = (l[6] - l[2]) / slices;
    for (let i = 0; i < slices; i++) {
      const top = l[1] + ((l[5] - l[1]) * (i + 0.5)) / slices;
      const rowH = (l[3] - top) / (SPRITE_SHEET.frameH - seamRow);
      ctx.drawImage(
        img, srcX + i * srcW, seamRow - 1, srcW, SPRITE_SHEET.frameH - seamRow + 1,
        l[2] + i * dstW, top - rowH, dstW + 0.5, l[3] - top + rowH
      );
    }
    ctx.save();
    ctx.transform(
      (b[4] - b[0]) / w, (b[5] - b[1]) / w,
      (b[2] - b[0]) / seamRow, (b[3] - b[1]) / seamRow,
      b[0], b[1]
    );
    ctx.drawImage(img, srcX, 0, w, seamRow, 0, 0, w, seamRow);
    ctx.restore();
  }

  _renderSpeedLines(ctx, camera, horizonY, particles, vpW, vpH, yScale) {
    if (!particles || particles.length === 0) return;
    const camOwner = camera.playerNum || 1;
    const tilt = camera.speedLineTilt || 0;
    const focalCx = vpW * 0.5 + tilt * vpW * 0.22;
    const focalCy = horizonY + 42 * yScale;
    const xAspect = 1.45;
    const yAspect = 0.65 * yScale + 0.35;

    ctx.save();
    ctx.lineCap = 'butt';
    for (let i = 0; i < particles.length; i++) {
      const p = particles[i];
      if (p.kind !== 'speedline') continue;
      if (p.ownerPlayerNum && p.ownerPlayerNum !== camOwner) continue;

      const t = 1 - clamp(p.life / p.maxLife, 0, 1);
      const fadeIn = Math.min(1, t / 0.18);
      const fadeOut = Math.min(1, (1 - t) / 0.32);
      const alpha = fadeIn * fadeOut * 0.68;
      if (alpha <= 0.01) continue;

      const ang = p.angle + (tilt - (p.tilt || 0)) * 0.45;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      const dist = p.dist;
      const streakLen = p.len * (0.55 + dist / 140);

      const x0 = focalCx + ca * dist * xAspect;
      const y0 = focalCy + sa * dist * yAspect;
      const x1 = x0 + (ca * xAspect + tilt * 0.35) * streakLen;
      const y1 = y0 + sa * streakLen * yAspect;

      ctx.globalAlpha = alpha;
      ctx.strokeStyle = p.color;
      ctx.lineWidth = p.size;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();
    }
    ctx.restore();
  }

  _renderSnowOverlay(ctx, vpW, vpH, camAngle, timeSec, storm = false) {
    const flakeCount = storm
      ? (vpH < SCREEN_H * 0.75 ? 110 : 190)
      : (vpH < SCREEN_H * 0.75 ? 56 : 96);
    const driftX = (camAngle * (storm ? 46 : 28)) % vpW;
    const dropSpanY = vpH + 8;
    ctx.save();
    for (let i = 0; i < flakeCount; i++) {
      const layer = (i & 3) === 0 ? 1 : 0;
      const speed = storm ? (layer ? 150 : 95) : (layer ? 78 : 48);
      const sway = Math.sin(timeSec * (storm ? 2.4 : 1.4) + i) * (layer ? 7 : 4);
      const baseX = scatter01(i * 2) * vpW + driftX + sway;
      const baseY = scatter01(i * 2 + 1) * dropSpanY + timeSec * speed;
      const x = ((baseX % vpW) + vpW) % vpW;
      const y = (baseY % dropSpanY) - 4;
      const size = storm ? (layer ? 2.4 : 1.6) : (layer ? 1.8 : 1.2);
      ctx.fillStyle = layer ? 'rgba(244, 250, 255, 0.86)' : 'rgba(220, 234, 246, 0.55)';
      ctx.fillRect(x, y, size, size);
    }
    ctx.restore();
  }

  _renderRainOverlay(ctx, vpW, vpH, camAngle, timeSec, storm = false) {
    const dropCount = storm
      ? (vpH < SCREEN_H * 0.75 ? 92 : 156)
      : (vpH < SCREEN_H * 0.75 ? 48 : 84);
    const driftX = (camAngle * (storm ? 78 : 55)) % vpW;
    const dropSpanY = vpH + 16;
    ctx.save();
    ctx.lineWidth = storm ? 1.6 : 1;
    for (let i = 0; i < dropCount; i++) {
      const layer = (i & 3) === 0 ? 1 : 0; // foreground vs background streaks
      const speed = storm ? (layer ? 560 : 390) : (layer ? 420 : 290);
      const len = storm ? (layer ? 16 : 11) : (layer ? 11 : 7);
      const slant = storm ? (layer ? -4.4 : -3.1) : (layer ? -3.2 : -2.2);
      const baseX = scatter01(i * 2) * vpW + driftX;
      const baseY = scatter01(i * 2 + 1) * dropSpanY + timeSec * speed;
      const x = ((baseX % vpW) + vpW) % vpW;
      const y = (baseY % dropSpanY) - 8;
      ctx.strokeStyle = storm
        ? (layer ? 'rgba(214, 230, 255, 0.58)' : 'rgba(176, 206, 240, 0.36)')
        : (layer ? 'rgba(205, 228, 255, 0.42)' : 'rgba(175, 208, 242, 0.25)');
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + slant, y + len);
      ctx.stroke();
    }
    ctx.restore();
  }

  _renderHeightTerrain(camera, horizonY, vpW = SCREEN_W, vpH = SCREEN_H, focalX = camera.focalLength, focalY = camera.focalLength, weatherMode = null, waterLevelMap = null, timeSec = 0, spotlights = null) {
    const wm = weatherMode || getWeatherMode('clear');
    const isRain = wm.isRain;
    const isIce = wm.id === 'snow' || wm.id === 'snowstorm';
    const isHell = wm.id === 'hell';
    const ambient = wm.ambient;
    const invAmbientRem = 1 - ambient;

    const chunkTrack = this.assets && this.assets.chunkTrack;
    const map = this.assets.trackMap;
    const mapData = map && map.data;
    const mapW = chunkTrack ? 1 : map.width;
    const mapH = chunkTrack ? 1 : map.height;
    const mapMaxX = mapW - 1;
    const mapMaxY = mapH - 1;
    const heightVals = chunkTrack ? null : this.assets.trackHeight.values;
    const waterVals = !chunkTrack && waterLevelMap && heightVals && waterLevelMap.length === heightVals.length ? waterLevelMap : null;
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

    const { start: fogStart, range: fogRange, max: fogMax } = fogOf(wm);
    const [fogR, fogG, fogB] = wm.fogColor || MODE7.fogColor;
    const halfW = vpW * 0.5;
    const maxH = (this.assets.trackHeight && this.assets.trackHeight.maxHeight) || MAX_TERRAIN_HEIGHT;
    const invMaxH = 0.22 / maxH;
    const stride = SCREEN_W * 4;
    const wavePhase = timeSec * 2.6;

    const spotList = spotlights || [];
    const spotCount = spotList.length;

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
        if (!chunkTrack) {
          if (ix < 0) ix = 0;
          else if (ix > mapMaxX) ix = mapMaxX;
          if (iy < 0) iy = 0;
          else if (iy > mapMaxY) iy = mapMaxY;
        }

        const cellIdx = iy * mapW + ix;
        const terrainH = chunkTrack ? chunkTrack.heightPixel(ix, iy) : heightVals[cellIdx];
        let h = terrainH;
        let isWater = false;
        let waterDepth = 0;
        if (chunkTrack) {
          const wl = chunkTrack.getWaterLevelAt(ix + 0.5, iy + 0.5);
          if (wl > terrainH) {
            waterDepth = wl - terrainH;
            h = wl;
            isWater = true;
          }
        } else if (waterVals) {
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

          let baseR;
          let baseG;
          let baseB;

          if (isWater) {
            // Flat self-levelling water surface: depth-tinted 16-bit cerulean with subtle animated shimmer
            const depthT = waterDepth > 2.4 ? 1.0 : waterDepth / 2.4;
            const ripple = isIce ? 0 : Math.sin(ix * 0.24 + iy * 0.16 + wavePhase) * 0.5
              + Math.cos(ix * 0.14 - iy * 0.28 - wavePhase * 0.8) * 0.5;
            const glint = ripple > 0.62 ? (ripple - 0.62) * 58 : 0;
            if (isIce) {
              baseR = 214 + (1 - depthT) * 18;
              baseG = 228 + (1 - depthT) * 14;
              baseB = 236 + (1 - depthT) * 10;
            } else if (isHell) {
              baseR = 148 + (1 - depthT) * 40 + ripple * 8;
              baseG = 22 + (1 - depthT) * 10 + ripple * 4;
              baseB = 18 + (1 - depthT) * 8 + ripple * 3;
            } else if (isRain) {
              baseR = 34 + (1 - depthT) * 26 + ripple * 8 + glint * 0.5;
              baseG = 62 + (1 - depthT) * 34 + ripple * 10 + glint * 0.6;
              baseB = 92 + (1 - depthT) * 32 + ripple * 12 + glint * 0.7;
            } else {
              baseR = 24 + (1 - depthT) * 44 + ripple * 9 + glint;
              baseG = 94 + (1 - depthT) * 68 + ripple * 12 + glint;
              baseB = 156 + (1 - depthT) * 56 + ripple * 14 + glint * 0.9;
            }
            // Soft shoreline foam/shallows blend right where water meets the terrain bank
            if (waterDepth < 0.32) {
              const shoreT = 1 - waterDepth / 0.32;
              baseR = baseR * (1 - shoreT * 0.45) + 190 * (shoreT * 0.45);
              baseG = baseG * (1 - shoreT * 0.45) + 224 * (shoreT * 0.45);
              baseB = baseB * (1 - shoreT * 0.45) + 236 * (shoreT * 0.45);
            }
          } else {
            // Subtle elevation shading so hills & jump ramps have clear 3D relief
            const elevShade = 0.90 + h * invMaxH;
            if (chunkTrack) {
              const rgb = chunkTrack.sampleVisual(ix, iy);
              baseR = rgb[0] * elevShade;
              baseG = rgb[1] * elevShade;
              baseB = rgb[2] * elevShade;
            } else {
              baseR = mapData[srcIdx] * elevShade;
              baseG = mapData[srcIdx + 1] * elevShade;
              baseB = mapData[srcIdx + 2] * elevShade;
            }
          }

          let r = baseR * ambient;
          let g = baseG * ambient;
          let b = baseB * ambient;

          if (spotCount > 0) {
            let warmLight = 0;
            let whiteLight = 0;
            for (let s = 0; s < spotCount; s++) {
              const sp = spotList[s];
              if (wx < sp.minX || wx > sp.maxX || wy < sp.minY || wy > sp.maxY) continue;
              let contrib;
              if (sp.isPool) {
                contrib = poolLightAt(sp, wx, wy);
                if (contrib <= 0) continue;
              } else {
                const vx = wx - sp.ox;
                const vy = wy - sp.oy;
                const distSq = vx * vx + vy * vy;
                if (distSq > sp.maxDistSq || distSq < 0.25) continue;
                const dot = vx * sp.dx + vy * sp.dy;
                if (dot <= 0) continue;
                const dotSq = dot * dot;
                if (dotSq <= distSq * sp.cosHalfSq) continue;
                const cosRatio = (dotSq / distSq - sp.cosHalfSq) * sp.invCosSpan;
                const distFalloff = 1 - distSq * sp.invMaxDistSq;
                contrib = distFalloff * distFalloff * (0.28 + 0.72 * cosRatio) * sp.gain;
              }
              if (sp.isLed) whiteLight += contrib;
              else warmLight += contrib;
            }
            let totalLight = warmLight + whiteLight;
            if (totalLight > 0) {
              if (totalLight > 1.35) {
                const capScale = 1.35 / totalLight;
                warmLight *= capScale;
                whiteLight *= capScale;
                totalLight = 1.35;
              }
              const reveal = totalLight > 1.0 ? 1.0 : totalLight;
              const albedoLift = invAmbientRem * reveal;
              const wFrac = whiteLight / totalLight;
              const mR = 1.05 * (1 - wFrac) + 1.02 * wFrac;
              const mG = 1.00 * (1 - wFrac) + 1.04 * wFrac;
              const mB = 0.84 * (1 - wFrac) + 1.08 * wFrac;
              r += baseR * albedoLift * mR + 58 * warmLight + 64 * whiteLight;
              g += baseG * albedoLift * mG + 52 * warmLight + 68 * whiteLight;
              b += baseB * albedoLift * mB + 34 * warmLight + 74 * whiteLight;
            }
          }

          if (r > 255) r = 255;
          if (g > 255) g = 255;
          if (b > 255) b = 255;

          if (z > fogStart) {
            let fog = (z - fogStart) / fogRange;
            if (fog > fogMax) fog = fogMax;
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

  /**
   * Software-rasterize textured structure triangles into the terrain pixel + depth buffers
   * (2D canvas fallback for browsers without WebGL 2). Perspective-correct UVs, z-tested.
   */
  _renderStructuresSoftware(structures, camera, horizonY, vpW, vpH, focalX, focalY, weatherMode, spotlights = null) {
    if (this._swStructSource !== structures) {
      this._swStructSource = structures;
      const tris = [];
      for (const s of structures) {
        const mesh = buildStructureMesh(s);
        for (const slot of STRUCTURE_MESH_SLOTS) {
          const arr = mesh[slot];
          const tex = structureTextureFor(s, slot);
          const step = STRUCTURE_VERTEX_FLOATS * 3;
          for (let i = 0; i + step <= arr.length; i += step) {
            tris.push({ v: arr.slice(i, i + step), tex });
          }
        }
      }
      this._swStructTris = tris;
    }
    const tris = this._swStructTris;
    if (!tris || !tris.length) return;

    const wm = weatherMode || getWeatherMode('clear');
    const ambient = wm.ambient;
    const spotCount = spotlights ? spotlights.length : 0;
    const [fogR, fogG, fogB] = wm.fogColor || MODE7.fogColor;
    const { start: fogStart, range: fogRange, max: fogMax } = fogOf(wm);
    const out = this.terrainPixels;
    const depthBuf = this.depthBuffer;
    const stride = SCREEN_W * 4;
    const camX = camera.x;
    const camY = camera.y;
    const camZ = camera.z;
    const fx = Math.cos(camera.angle);
    const fy = Math.sin(camera.angle);
    const rx = -fy;
    const ry = fx;
    const halfW = vpW * 0.5;
    const kx = focalX / MODE7.fovScale;
    const F = STRUCTURE_VERTEX_FLOATS;

    for (let t = 0; t < tris.length; t++) {
      const tri = tris[t];
      const v = tri.v;
      const nx = v[5];
      const ny = v[6];
      const nz = v[7];
      // Back-face cull against the camera position
      if (nx * (camX - v[0]) + ny * (camY - v[1]) + nz * (camZ - v[2]) <= 0) continue;

      // Camera-space polygon: [z, lat, hRel, u, v]
      let poly = [];
      let anyFront = false;
      for (let k = 0; k < 3; k++) {
        const o = k * F;
        const dx = v[o] - camX;
        const dy = v[o + 1] - camY;
        const z = dx * fx + dy * fy;
        if (z > STRUCT_Z_NEAR) anyFront = true;
        poly.push([z, dx * rx + dy * ry, camZ - v[o + 2], v[o + 3], v[o + 4]]);
      }
      if (!anyFront) continue;
      // Clip against the near plane
      const clipped = [];
      for (let k = 0; k < poly.length; k++) {
        const a = poly[k];
        const b = poly[(k + 1) % poly.length];
        const aIn = a[0] >= STRUCT_Z_NEAR;
        const bIn = b[0] >= STRUCT_Z_NEAR;
        if (aIn) clipped.push(a);
        if (aIn !== bIn) {
          const s = (STRUCT_Z_NEAR - a[0]) / (b[0] - a[0]);
          clipped.push([
            STRUCT_Z_NEAR,
            a[1] + (b[1] - a[1]) * s,
            a[2] + (b[2] - a[2]) * s,
            a[3] + (b[3] - a[3]) * s,
            a[4] + (b[4] - a[4]) * s,
          ]);
        }
      }
      if (clipped.length < 3) continue;
      poly = clipped;

      // Project: [sx, sy, 1/z, u/z, v/z]
      const proj = poly.map((p) => {
        const iz = 1 / p[0];
        return [halfW + p[1] * kx * iz, horizonY + p[2] * focalY * iz, iz, p[3] * iz, p[4] * iz];
      });

      const diff = Math.max(0, nx * STRUCT_LIGHT[0] + ny * STRUCT_LIGHT[1] + nz * STRUCT_LIGHT[2]);
      const shade = (0.58 + 0.52 * diff) * ambient;
      const texEntry = getStructureTexture(tri.tex);
      const pix = getStructureTexturePixels(texEntry);
      const avg = texEntry ? texEntry.avg : [150, 146, 140];

      for (let k = 1; k < proj.length - 1; k++) {
        const A = proj[0];
        const B = proj[k];
        const C = proj[k + 1];
        const area = (B[0] - A[0]) * (C[1] - A[1]) - (B[1] - A[1]) * (C[0] - A[0]);
        if (Math.abs(area) < 1e-6) continue;
        const invArea = 1 / area;
        const minX = Math.max(0, Math.floor(Math.min(A[0], B[0], C[0])));
        const maxX = Math.min(vpW - 1, Math.ceil(Math.max(A[0], B[0], C[0])));
        const minY = Math.max(0, Math.floor(Math.min(A[1], B[1], C[1])));
        const maxY = Math.min(vpH - 1, Math.ceil(Math.max(A[1], B[1], C[1])));
        for (let py = minY; py <= maxY; py++) {
          const cy = py + 0.5;
          for (let px = minX; px <= maxX; px++) {
            const cx = px + 0.5;
            const w0 = ((B[0] - cx) * (C[1] - cy) - (B[1] - cy) * (C[0] - cx)) * invArea;
            const w1 = ((C[0] - cx) * (A[1] - cy) - (C[1] - cy) * (A[0] - cx)) * invArea;
            const w2 = 1 - w0 - w1;
            if (w0 < 0 || w1 < 0 || w2 < 0) continue;
            const iz = w0 * A[2] + w1 * B[2] + w2 * C[2];
            const z = 1 / iz;
            const di = px * SCREEN_H + py;
            if (z >= depthBuf[di]) continue;
            let r;
            let g;
            let b;
            if (pix) {
              const tu = (w0 * A[3] + w1 * B[3] + w2 * C[3]) * z;
              const tv = (w0 * A[4] + w1 * B[4] + w2 * C[4]) * z;
              const ix = Math.floor((tu - Math.floor(tu)) * pix.width) % pix.width;
              const iy = Math.floor((tv - Math.floor(tv)) * pix.height) % pix.height;
              const ti = (iy * pix.width + ix) * 4;
              if (pix.data[ti + 3] < 128) continue;
              r = pix.data[ti];
              g = pix.data[ti + 1];
              b = pix.data[ti + 2];
            } else {
              r = avg[0];
              g = avg[1];
              b = avg[2];
            }
            const texR = r;
            const texG = g;
            const texB = b;
            r *= shade;
            g *= shade;
            b *= shade;
            if (spotCount > 0) {
              const lat = ((cx - halfW) / kx) * z;
              const light = this._evalStructureLight(
                camX + fx * z + rx * lat,
                camY + fy * z + ry * lat,
                camZ - ((cy - horizonY) / focalY) * z,
                nx, ny, nz, spotlights
              );
              if (light.total > 0) {
                const lift = (1 - ambient) * Math.min(1, light.total);
                const wf = light.white / light.total;
                r += texR * lift * (1.05 - 0.03 * wf) + 58 * light.warm + 64 * light.white;
                g += texG * lift * (1.00 + 0.04 * wf) + 52 * light.warm + 68 * light.white;
                b += texB * lift * (0.84 + 0.24 * wf) + 34 * light.warm + 74 * light.white;
                r = Math.min(255, r);
                g = Math.min(255, g);
                b = Math.min(255, b);
              }
            }
            if (z > fogStart) {
              const f = Math.min(fogMax, (z - fogStart) / fogRange);
              r += (fogR - r) * f;
              g += (fogG - g) * f;
              b += (fogB - b) * f;
            }
            const o = py * stride + (px << 2);
            out[o] = r > 255 ? 255 : r;
            out[o + 1] = g > 255 ? 255 : g;
            out[o + 2] = b > 255 ? 255 : b;
            out[o + 3] = 255;
            depthBuf[di] = z;
          }
        }
      }
    }
  }

  _renderBillboards(ctx, camera, horizonY, racers, particles, vpW = SCREEN_W, vpH = SCREEN_H, focalX = camera.focalLength, focalY = camera.focalLength, yScale = 1.0, boulders = null, scenery = null, weatherMode = null, spotlights = null) {
    const wm = weatherMode || getWeatherMode('clear');
    const ambient = wm.ambient;
    const spotList = spotlights || [];
    const spotCount = spotList.length;
    const viewFog = fogOf(wm);
    const [fogR, fogG, fogB] = wm.fogColor || MODE7.fogColor;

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
      const snowId = weatherMode && weatherMode.id;
      const bSheet = snowCoverSheet(this.assets.boulderSheet, snowId);
      const tSheet = snowCoverSheet(this.assets.treeSheet, snowId);
      const gSheet = snowCoverSheet(this.assets.grassTuftSheet, snowId);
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
        viewYaw: rel,
        z,
        sx,
        groundSy,
        suvSy,
        altitude: Math.max(0, r.z - r.groundZ),
        scale,
        frame,
        racer: r,
        isTrailer: false,
      });

      if (r.trailerLength > 0 && !r.exploded && this.assets && this.assets.trailerSheets) {
        const sheetImg = this.assets.trailerSheets[r.trailerSheetKey] || this.assets.trailerSheets.small;
        if (sheetImg) {
          const pose = trailerWorldPose(r);
          const tdx = pose.x - camX;
          const tdy = pose.y - camY;
          const tz = tdx * fx + tdy * fy;
          if (tz >= 6 && tz <= 460) {
            const tlat = tdx * rx + tdy * ry;
            const tsx = vpW * 0.5 + (tlat * focalX) / (tz * fovScale);
            const camToTrailer = Math.atan2(tdy, tdx);
            const tRel = normalizeAngle(camToTrailer - pose.heading);
            let tFrame = Math.round((tRel / (Math.PI * 2)) * SPRITE_SHEET.frames) % SPRITE_SHEET.frames;
            if (tFrame < 0) tFrame += SPRITE_SHEET.frames;
            drawList.push({
              kind: 'racer',
              z: tz,
              sx: tsx,
              groundSy: horizonY + ((camZ - pose.groundZ) * focalY) / tz,
              suvSy: horizonY + ((camZ - pose.groundZ) * focalY) / tz,
              altitude: 0,
              scale: (46 * yScale) / tz,
              frame: tFrame,
              racer: r,
              sheet: sheetImg,
              isTrailer: true,
              worldX: pose.x,
              worldY: pose.y,
            });
          }
        }
      }
    }

    // Collect flag poles (pole + waving cloth drawn as one item)
    const flagPoles = this._frameFlagPoles;
    if (flagPoles && flagPoles.length > 0) {
      for (const pole of flagPoles) {
        const dx = pole.x - camX;
        const dy = pole.y - camY;
        const z = dx * fx + dy * fy;
        if (z < 6 || z > 460) continue;
        const lat = dx * rx + dy * ry;
        const sx = vpW * 0.5 + (lat * focalX) / (z * fovScale);
        const reach = (pole.flagLength * focalX) / (z * fovScale);
        if (sx + reach < -20 || sx - reach > vpW + 20) continue;
        drawList.push({
          kind: 'flagpole',
          z,
          sx,
          groundSy: horizonY + ((camZ - pole.groundZ) * focalY) / z,
          flagPole: pole,
        });
      }
    }

    // Collect light posts (post + lamp head drawn as one item, sorted at the base)
    const lightPosts = this._frameLightPosts;
    if (lightPosts && lightPosts.length > 0) {
      for (const post of lightPosts) {
        const dx = post.x - camX;
        const dy = post.y - camY;
        const z = dx * fx + dy * fy;
        if (z < 6 || z > 460) continue;
        const lat = dx * rx + dy * ry;
        const sx = vpW * 0.5 + (lat * focalX) / (z * fovScale);
        const reach = ((post.height + lampHeadSize(post)) * focalX) / (z * fovScale);
        if (sx + reach < -20 || sx - reach > vpW + 20) continue;
        drawList.push({
          kind: 'lightpost',
          z,
          sx,
          groundSy: horizonY + ((camZ - post.groundZ) * focalY) / z,
          lightPost: post,
        });
      }
    }

    // Collect 3D dust / spark / boost particles
    for (const p of particles) {
      if (p.kind === 'speedline') continue;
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
    if (this._frameVehicleFx) {
      this._frameVehicleFx.forEachParticle((p) => {
        const dx = p.x - camX;
        const dy = p.y - camY;
        const z = dx * fx + dy * fy;
        if (z < 6 || z > 360) return;
        const lat = dx * rx + dy * ry;
        const sx = vpW * 0.5 + (lat * focalX) / (z * fovScale);
        if (sx < -20 || sx > vpW + 20) return;
        const sy = horizonY + ((camZ - p.z) * focalY) / z;
        const size = Math.max(1.5, (p.size * 28 * yScale) / z);
        drawList.push({
          kind: 'particle',
          z,
          sx,
          sy,
          size,
          color: p.color,
          alpha: p.alpha,
        });
      });
    }

    // Painter's algorithm: farthest first
    drawList.sort((a, b) => b.z - a.z);

    const depthBuf = this.depthBuffer;
    const clipYs = this._clipYs;

    // First row (top-down) in a column where terrain/walls are nearer than compareZ
    const visibleBottom = (col, compareZ) => {
      if (col < 0 || col >= vpW) return 0;
      const colOffset = col * SCREEN_H;
      let lo = 0;
      let hi = vpH;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (depthBuf[colOffset + mid] >= compareZ) lo = mid + 1;
        else hi = mid;
      }
      return lo;
    };
    const shadeCss = (r, g, b, shade, fog) => {
      const m = (c, f) => Math.round(c * shade * (1 - fog) + f * fog);
      return `rgb(${m(r, fogR)}, ${m(g, fogG)}, ${m(b, fogB)})`;
    };

    for (const item of drawList) {
      if (item.kind === 'flagpole') {
        const pole = item.flagPole;
        const z = item.z;
        const pFog = fogAt(viewFog, z);
        const pSpot = spotCount > 0 ? this._evalSpotlightAt(pole.x, pole.y, spotList) : null;
        const pTotal = pSpot ? pSpot.total : 0;
        const pShade = Math.min(1.0, ambient + (1 - ambient) * (pTotal > 1.0 ? 1.0 : pTotal));
        const pxPerUnit = focalX / (z * fovScale);
        const topSy = Math.round(horizonY + ((camZ - (pole.groundZ + pole.height)) * focalY) / z);
        const baseSy = Math.round(item.groundSy);
        const halfW = Math.max(0.5, FLAG_POLE_VISUAL_RADIUS * pxPerUnit);
        const px0 = Math.round(item.sx - halfW);
        const px1 = Math.max(px0, Math.round(item.sx + halfW) - 1);
        const lightCol = shadeCss(224, 230, 240, pShade, pFog);
        const darkCol = shadeCss(143, 153, 168, pShade, pFog);
        for (let c = px0; c <= px1; c++) {
          let lo = visibleBottom(c, z - 1.5);
          if (lo >= baseSy - 2) lo = baseSy + 1;
          const bottom = Math.min(baseSy, lo);
          if (bottom <= topSy) continue;
          ctx.fillStyle = c <= item.sx - 0.5 || px0 === px1 ? lightCol : darkCol;
          ctx.fillRect(c, topSy, 1, bottom - topSy);
        }
        const finR = Math.max(0.75, FLAG_FINIAL_RADIUS * pxPerUnit);
        if (visibleBottom(Math.round(item.sx), z - 1.5) > topSy) {
          ctx.fillStyle = shadeCss(242, 199, 77, pShade, pFog);
          ctx.fillRect(Math.round(item.sx - finR), Math.round(topSy - finR * 1.6), Math.max(1, Math.round(finR * 2)), Math.max(1, Math.round(finR * 2)));
        }

        const entry = getFlagImage(pole.image);
        if (entry && entry.loaded && entry.image) {
          const img = entry.image;
          const imgW = img.naturalWidth || img.width;
          const imgH = img.naturalHeight || img.height;
          const pts = (this._flagPts = computeFlagCloth(pole, this._frameTime || 0, flagAspect(entry), this._flagPts));
          let prev = null;
          for (let k = 0; k < pts.length; k++) {
            const p = pts[k];
            const pdx = p.x - camX;
            const pdy = p.y - camY;
            const pz = pdx * fx + pdy * fy;
            const cur = pz > 4.5
              ? {
                  z: pz,
                  x: vpW * 0.5 + ((pdx * rx + pdy * ry) * focalX) / (pz * fovScale),
                  top: horizonY + ((camZ - p.zTop) * focalY) / pz,
                  bot: horizonY + ((camZ - p.zBot) * focalY) / pz,
                }
              : null;
            if (prev && cur) {
              const x0 = Math.round(Math.min(prev.x, cur.x));
              const x1 = Math.round(Math.max(prev.x, cur.x));
              const w = Math.max(1, x1 - x0);
              const top = Math.round((prev.top + cur.top) * 0.5);
              const bot = Math.round((prev.bot + cur.bot) * 0.5);
              const lo = visibleBottom(Math.round((x0 + x1) * 0.5), Math.min(prev.z, cur.z) - 1.5);
              const bottom = Math.min(bot, lo);
              if (bottom > top && x0 + w > 0 && x0 < vpW) {
                const u0 = pts[k - 1].u;
                const srcX = Math.floor(u0 * imgW);
                const srcW = Math.max(1, Math.round((p.u - u0) * imgW));
                const srcH = Math.max(1, Math.round(imgH * ((bottom - top) / Math.max(1, bot - top))));
                ctx.drawImage(img, srcX, 0, Math.min(srcW, imgW - srcX), Math.min(srcH, imgH), x0, top, w, bottom - top);
                const ripple = Math.min(1.0, (pts[k - 1].shade + p.shade) * 0.5);
                const dark = 1 - pShade * ripple;
                if (dark > 0.02) {
                  ctx.fillStyle = `rgba(0, 0, 0, ${Math.min(0.9, dark * (1 - pFog)).toFixed(3)})`;
                  ctx.fillRect(x0, top, w, bottom - top);
                }
                if (pFog > 0.02) {
                  ctx.fillStyle = `rgba(${fogR}, ${fogG}, ${fogB}, ${pFog.toFixed(3)})`;
                  ctx.fillRect(x0, top, w, bottom - top);
                }
              }
            }
            prev = cur;
          }
        }
      } else if (item.kind === 'lightpost') {
        const post = item.lightPost;
        const z = item.z;
        const lFog = fogAt(viewFog, z);
        const lSpot = spotCount > 0 ? this._evalSpotlightAt(post.x, post.y, spotList) : null;
        const lTotal = lSpot ? lSpot.total : 0;
        const lShade = Math.min(1.0, ambient + (1 - ambient) * (lTotal > 1.0 ? 1.0 : lTotal));
        const topSy = Math.round(horizonY + ((camZ - post.topZ) * focalY) / z);
        const baseSy = Math.round(item.groundSy);
        const halfW = Math.max(0.5, (LIGHT_POST_VISUAL_RADIUS * focalX) / (z * fovScale));
        // Two-tone post, hidden where terrain is nearer
        const px0 = Math.round(item.sx - halfW);
        const px1 = Math.max(px0, Math.round(item.sx + halfW) - 1);
        const lightCol = shadeCss(128, 135, 148, lShade, lFog);
        const darkCol = shadeCss(77, 82, 92, lShade, lFog);
        for (let c = px0; c <= px1; c++) {
          let lo = visibleBottom(c, z - 1.5);
          if (lo >= baseSy - 2) lo = baseSy + 1;
          const bottom = Math.min(baseSy, lo);
          if (bottom <= topSy) continue;
          ctx.fillStyle = c <= item.sx - 0.5 || px0 === px1 ? lightCol : darkCol;
          ctx.fillRect(c, topSy, 1, bottom - topSy);
        }

        // Lamp image: a flat panel facing the post heading, tipped down by its pitch (drawn as
        // the parallelogram through its projected top-left, top-right and bottom-left corners)
        const entry = getLightImage(post.image);
        const panel = (this._lampPanel = lampPanelGeometry(post, lampHeadAspect(entry), this._lampPanel));
        const pp = this._lampPanelProj || (this._lampPanelProj = [{}, {}, {}, {}]);
        let panelOk = true;
        for (let k = 0; k < 4; k++) {
          const c = panel.corners[k];
          const pdx = c.x - camX;
          const pdy = c.y - camY;
          const pz = pdx * fx + pdy * fy;
          if (pz <= 4.5) {
            panelOk = false;
            break;
          }
          pp[k].x = vpW * 0.5 + ((pdx * rx + pdy * ry) * focalX) / (pz * fovScale);
          pp[k].y = horizonY + ((camZ - c.z) * focalY) / pz;
        }
        if (!panelOk) continue;
        const pcz = (panel.cx - camX) * fx + (panel.cy - camY) * fy;
        const midX = (pp[0].x + pp[3].x) * 0.5;
        const midY = (pp[0].y + pp[3].y) * 0.5;
        if (visibleBottom(Math.round(midX), pcz - 1.5) <= midY) continue;
        const front = lampPanelFacing(panel, camX, camY, camZ);
        const glow = front ? Math.min(1, lightPostGain(post, lightPostNightLevel(wm)) / LAMP_GAIN) : 0;
        const headShade = Math.max(lShade, glow) * (front ? 1 : 0.4);
        const img = entry && entry.loaded && entry.image ? entry.image : null;
        const iw = img ? img.naturalWidth || img.width : 1;
        const ih = img ? img.naturalHeight || img.height : 1;
        ctx.save();
        ctx.transform(
          (pp[1].x - pp[0].x) / iw, (pp[1].y - pp[0].y) / iw,
          (pp[2].x - pp[0].x) / ih, (pp[2].y - pp[0].y) / ih,
          pp[0].x, pp[0].y
        );
        if (img) {
          this._drawShadedSprite(ctx, img, 0, 0, iw, ih, 0, 0, iw, ih, headShade, 0, 0, lFog, fogR, fogG, fogB);
        } else {
          ctx.fillStyle = shadeCss(255, 219, 140, headShade, lFog);
          ctx.fillRect(0, 0, 1, 1);
        }
        ctx.restore();
      } else if (item.kind === 'particle') {
        const px = Math.round(item.sx);
        const py = Math.round(item.sy);
        if (px >= 0 && px < vpW && py >= 0 && py < vpH) {
          if (depthBuf[px * SCREEN_H + py] < item.z - 2.0) continue;
        }
        ctx.globalAlpha = item.alpha * 0.85 * fogShadow(viewFog, item.z);
        ctx.fillStyle = item.color;
        const s = item.size;
        ctx.fillRect(item.sx - s * 0.5, item.sy - s * 0.5, s, s);
        ctx.globalAlpha = 1;
      } else if (item.kind === 'boulder') {
        const b = item.boulder;
        const bSheet = snowCoverSheet(this.assets.boulderSheet, wm.id);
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
        const shadowAlpha = clamp(0.45 * shadowShrink, 0.14, 0.45) * fogShadow(viewFog, item.z);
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
        const bFog = fogAt(viewFog, item.z);
        const bSpot = spotCount > 0 ? this._evalSpotlightAt(b.x, b.y, spotList) : null;
        const bWarm = bSpot ? bSpot.warm : 0;
        const bWhite = bSpot ? bSpot.white : 0;
        const bTotal = bSpot ? bSpot.total : 0;
        const bReveal = bTotal > 1.0 ? 1.0 : bTotal;
        const bShade = Math.min(1.0, ambient + (1 - ambient) * bReveal);
        this._drawShadedSprite(
          ctx,
          bSheet.canvas,
          srcX,
          0,
          bSheet.frameW,
          bSheet.frameH,
          drawX,
          drawY,
          drawW,
          drawH,
          bShade,
          bWarm,
          bWhite,
          bFog,
          fogR,
          fogG,
          fogB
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
          const shadowFog = fogShadow(viewFog, item.z);
          ctx.fillStyle = isTree ? `rgba(8, 12, 10, ${0.36 * shadowFog})` : `rgba(8, 10, 16, ${0.42 * shadowFog})`;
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
        const sFog = fogAt(viewFog, item.z);
        // Sprites outside the track are shaded strictly with the map; sprites inside the track
        // are lit a uniform shade if they fall within a vehicle's headlight cone.
        const sSpot = (s.inTrackZone && spotCount > 0)
          ? this._evalSpotlightAt(s.x, s.y, spotList)
          : null;
        const sWarm = sSpot ? sSpot.warm : 0;
        const sWhite = sSpot ? sSpot.white : 0;
        const sTotal = sSpot ? sSpot.total : 0;
        const sReveal = sTotal > 1.0 ? 1.0 : sTotal;
        const sShade = Math.min(1.0, ambient + (1 - ambient) * sReveal);
        this._drawShadedSprite(
          ctx,
          sheet.canvas,
          srcX,
          0,
          sheet.frameW,
          sheet.frameH,
          drawX,
          drawY,
          drawW,
          drawH,
          sShade,
          sWarm,
          sWhite,
          sFog,
          fogR,
          fogG,
          fogB
        );

        if (distAlpha < 1) ctx.globalAlpha = 1;
        if (needsClip) {
          ctx.restore();
        }
      } else {
        const r = item.racer;
        const sheet = item.sheet || getRacerSpriteSheet(this.assets, r);
        if (!sheet) continue;
        const dw = SPRITE_SHEET.frameW * item.scale;
        const dh = SPRITE_SHEET.frameH * item.scale;
        const bounce = !item.isTrailer && r.bounceOffset ? r.bounceOffset * item.scale : 0;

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
            ctx.fillStyle = `rgba(18, 12, 10, ${0.78 * fogShadow(viewFog, item.z)})`;
            ctx.beginPath();
            ctx.ellipse(item.sx, shadowCenterY, dw * 0.42, dh * 0.16, 0, 0, Math.PI * 2);
            ctx.fill();
          }
        } else {
          // Ground shadow stays planted on the terrain while the SUV rises above it!
          const shadowShrink = 1 / (1 + item.altitude * 0.045);
          const shadowAlpha = clamp(0.48 * shadowShrink, 0.14, 0.48) * fogShadow(viewFog, item.z);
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
          if (!item.isTrailer && (r.boostTimer > 0 || r.manualBoosting)) {
            ctx.fillStyle = 'rgba(60, 235, 255, 0.55)';
            ctx.beginPath();
            ctx.ellipse(item.sx, item.suvSy - dh * 0.22, dw * 0.22, dh * 0.12, 0, 0, Math.PI * 2);
            ctx.fill();
          }

          // Draw SUV frame from 16-angle sprite sheet at true 3D elevation
          const srcX = item.frame * SPRITE_SHEET.frameW;
          const rFog = fogAt(viewFog, item.z);
          const spotX = item.isTrailer && item.worldX != null ? item.worldX : r.x;
          const spotY = item.isTrailer && item.worldY != null ? item.worldY : r.y;
          const rSpot = spotCount > 0 ? this._evalSpotlightAt(spotX, spotY, spotList) : null;
          const rWarm = rSpot ? rSpot.warm : 0;
          const rWhite = rSpot ? rSpot.white : 0;
          const rTotal = rSpot ? rSpot.total : 0;
          const rReveal = rTotal > 1.0 ? 1.0 : rTotal;
          const rShade = Math.min(1.0, ambient + (1 - ambient) * rReveal);
          // Body roll and suspension travel; null = level at ride height, the plain rectangle
          const fx = this._frameVehicleFx;
          const pose = !item.isTrailer && fx ? fx.poseFor(r, item.viewYaw) : null;
          const corners = pose ? posedSpriteCorners(pose, drawX + drawW * 0.5, drawY, drawW, drawH) : null;
          this._drawShadedSprite(
            ctx,
            sheet,
            srcX,
            0,
            SPRITE_SHEET.frameW,
            SPRITE_SHEET.frameH,
            drawX,
            drawY,
            drawW,
            drawH,
            rShade,
            rWarm,
            rWhite,
            rFog,
            fogR,
            fogG,
            fogB,
            corners
          );

          // Tail lights: unshaded, and they carry further through fog than the bodywork
          const tailSheet = racerTailLightsOn(r, wm) ? getTailLightSheet(sheet) : null;
          if (tailSheet) {
            ctx.globalAlpha = 1 - rFog * 0.5;
            if (corners) this._drawPosedSprite(ctx, tailSheet, srcX, corners);
            else ctx.drawImage(tailSheet, srcX, 0, SPRITE_SHEET.frameW, SPRITE_SHEET.frameH, drawX, drawY, drawW, drawH);
            ctx.globalAlpha = 1;
          }
        }

        if (needsClip) {
          ctx.restore();
        }

        // Floating nameplate: online human opponents, or the Rival (the racer holding first place)
        const isRival = this._rivalRacerId && r.id === this._rivalRacerId;
        const showOnlineName = r.isHuman && !r.isLocalPlayer && !r.disconnected
          && r.dnfReason !== DNF_REASONS.QUIT && r.displayName;
        if ((showOnlineName || isRival) && item.z > 6 && item.z < 260) {
          const centerIdx = Math.max(0, Math.min(span - 1, Math.round(item.sx) - x0));
          const anchorY = r.exploded ? topY : drawY;
          const visibleThreshold = r.exploded ? topY : drawY + 2;
          if (clipYs[centerIdx] > visibleThreshold) {
            let label;
            if (isRival) {
              label = 'RIVAL';
            } else {
              const baseName = String(r.displayName).toUpperCase().slice(0, 14);
              label = r.exploded ? `${baseName} • ${getDnfShortLabel(r.dnfReason)}` : baseName;
            }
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
