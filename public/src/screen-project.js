// Project world-space racers into Mode 7 screen space for hit-testing (tap-to-pause).
// Mirrors billboard math in mode7.js / mode7-webgl.js.

import { SCREEN_W, SCREEN_H, HORIZON_Y, MODE7, SPRITE_SHEET } from './config.js';

/**
 * @param {object} camera
 * @param {object} racer
 * @param {{ x?: number, y?: number, w?: number, h?: number } | null} viewport
 * @returns {{ x: number, y: number, w: number, h: number, sx: number, sy: number, scale: number } | null}
 */
export function projectRacerScreenRect(camera, racer, viewport = null) {
  if (!camera || !racer) return null;

  const vpX = viewport && Number.isFinite(viewport.x) ? viewport.x : 0;
  const vpY = viewport && Number.isFinite(viewport.y) ? viewport.y : 0;
  const vpW = viewport && Number.isFinite(viewport.w) ? viewport.w : SCREEN_W;
  const vpH = viewport && Number.isFinite(viewport.h) ? viewport.h : SCREEN_H;
  const yScale = vpH / SCREEN_H;
  const baseHorizonY = Math.round(HORIZON_Y * yScale);
  const horizonY = Math.round(baseHorizonY + ((camera.rumbleY || 0) + (camera.pitchY || 0)) * yScale);
  const focalY = (camera.focalLength || MODE7.focalLength) * yScale;
  const focalX = yScale < 0.99
    ? (camera.focalLength || MODE7.focalLength) * 0.72
    : (camera.focalLength || MODE7.focalLength);
  const fovScale = MODE7.fovScale;

  const camX = camera.x;
  const camY = camera.y;
  const camZ = camera.z;
  const fx = Math.cos(camera.angle);
  const fy = Math.sin(camera.angle);
  const rx = -fy;
  const ry = fx;

  const dx = racer.x - camX;
  const dy = racer.y - camY;
  const z = dx * fx + dy * fy;
  if (z < 6 || z > 460) return null;

  const lat = dx * rx + dy * ry;
  const sx = vpW * 0.5 + (lat * focalX) / (z * fovScale);
  if (sx < -150 || sx > vpW + 150) return null;

  const suvSy = horizonY + ((camZ - racer.z) * focalY) / z;
  const scale = (50 * yScale) / z;
  const dw = SPRITE_SHEET.frameW * scale;
  const dh = SPRITE_SHEET.frameH * scale;
  const bounce = racer.bounceOffset ? racer.bounceOffset * scale : 0;
  const drawX = Math.round(sx - dw * 0.5);
  const drawY = Math.round(suvSy - dh * 0.86 - bounce);
  const drawW = Math.round(dw);
  const drawH = Math.round(dh);

  // Pad slightly for easier mobile taps.
  const pad = Math.max(6, Math.round(4 * scale));
  return {
    x: vpX + drawX - pad,
    y: vpY + drawY - pad,
    w: drawW + pad * 2,
    h: drawH + pad * 2,
    sx: vpX + sx,
    sy: vpY + suvSy,
    scale,
  };
}

/**
 * Map a client (CSS pixel) point into 480×270 game space using the viewport element.
 * @param {number} clientX
 * @param {number} clientY
 * @param {DOMRect | { left: number, top: number, width: number, height: number }} rect
 * @returns {{ x: number, y: number }}
 */
export function clientToGame(clientX, clientY, rect) {
  const w = Math.max(1, rect.width || 1);
  const h = Math.max(1, rect.height || 1);
  return {
    x: ((clientX - rect.left) / w) * SCREEN_W,
    y: ((clientY - rect.top) / h) * SCREEN_H,
  };
}

export function pointInRect(x, y, rect) {
  if (!rect) return false;
  return x >= rect.x && y >= rect.y && x < rect.x + rect.w && y < rect.y + rect.h;
}
