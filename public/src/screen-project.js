// Project world-space racers into Mode 7 screen space for hit-testing (tap-to-pause).
// Mirrors billboard math in mode7.js / mode7-webgl.js.

import { SCREEN_W, SCREEN_H, HORIZON_Y } from './screen-mode.js';
import { MODE7, SPRITE_SHEET } from './config.js';

/**
 * Camera roll as a 2D post-rotation of the finished viewport image.
 * Positive camera.roll = camera banked right, so the image turns counter-clockwise on screen.
 * Roll is scaled down for viewports wider than 16:9 (split-screen) so the cover zoom stays modest.
 * @returns {{ roll: number, cos: number, sin: number, scale: number } | null} null when level
 */
export function viewRollTransform(camera, vpW, vpH) {
  const raw = camera && Number.isFinite(camera.roll) ? camera.roll : 0;
  if (Math.abs(raw) < 0.0005 || !(vpW > 0) || !(vpH > 0)) return null;
  const aspect = vpW / vpH;
  const roll = raw * Math.min(1, (SCREEN_W / SCREEN_H) / aspect);
  const cos = Math.cos(roll);
  const sin = Math.sin(roll);
  // Smallest zoom that keeps the rotated image covering the whole viewport (no empty corners).
  const scale = Math.abs(cos) + aspect * Math.abs(sin) + 0.002;
  return { roll, cos, sin, scale };
}

/** Map an unrotated viewport-local point to where it lands after the roll transform. */
export function applyViewRoll(xf, x, y, vpW, vpH) {
  if (!xf) return { x, y };
  const dx = x - vpW * 0.5;
  const dy = y - vpH * 0.5;
  return {
    x: vpW * 0.5 + (dx * xf.cos + dy * xf.sin) * xf.scale,
    y: vpH * 0.5 + (-dx * xf.sin + dy * xf.cos) * xf.scale,
  };
}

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
  let drawX = Math.round(sx - dw * 0.5);
  let drawY = Math.round(suvSy - dh * 0.86 - bounce);
  let drawW = Math.round(dw);
  let drawH = Math.round(dh);
  let outSx = sx;
  let outSy = suvSy;

  // Follow the camera-roll post-rotation (shift the box with its center, grow it by the cover zoom).
  const roll = viewRollTransform(camera, vpW, vpH);
  if (roll) {
    const c = applyViewRoll(roll, drawX + drawW * 0.5, drawY + drawH * 0.5, vpW, vpH);
    drawW = Math.round(drawW * roll.scale);
    drawH = Math.round(drawH * roll.scale);
    drawX = Math.round(c.x - drawW * 0.5);
    drawY = Math.round(c.y - drawH * 0.5);
    const s = applyViewRoll(roll, sx, suvSy, vpW, vpH);
    outSx = s.x;
    outSy = s.y;
  }

  // Pad slightly for easier mobile taps.
  const pad = Math.max(6, Math.round(4 * scale));
  return {
    x: vpX + drawX - pad,
    y: vpY + drawY - pad,
    w: drawW + pad * 2,
    h: drawH + pad * 2,
    sx: vpX + outSx,
    sy: vpY + outSy,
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
