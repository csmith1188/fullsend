// In-race mobile touch + tilt controls. Emits the same race-input fragment as
// keyboard/gamepad so it can merge into readPlayerInput / readOnlineInput.

import { SCREEN_W as LAYOUT_W, SCREEN_H as LAYOUT_H } from './config.js';
import { SCREEN_W, SCREEN_H, is43 } from './screen-mode.js';
import { clientToGame, pointInRect, projectRacerScreenRect } from './screen-project.js';

export const MOBILE_STORAGE_KEY = 'fullsend_mobile_controls_v4';

/** Default HUD hit zones in 480×270 game space, the units saved layouts are always kept in. */
export const MOBILE_LAYOUT_DEFAULTS = Object.freeze({
  tiltToggle: Object.freeze({ x: 8, y: 52, w: 54, h: 22 }),
  handbrake: Object.freeze({ x: 8, y: 144, w: 68, h: 38 }),
  driveSelect: Object.freeze({ x: 80, y: 144, w: 68, h: 38 }),
  horn: Object.freeze({ x: 192, y: 113, w: 96, h: 72 }),
  gear: Object.freeze({ x: 8, y: 188, w: 52, h: 72 }),
});

/** Default hit zones in 4:3 mode (400×300), clear of the 4:3 HUD (hud-43.js). */
const MOBILE_LAYOUT_DEFAULTS_43 = Object.freeze({
  tiltToggle: Object.freeze({ x: 6, y: 52, w: 54, h: 24 }),
  handbrake: Object.freeze({ x: 6, y: 164, w: 64, h: 40 }),
  driveSelect: Object.freeze({ x: 76, y: 164, w: 64, h: 40 }),
  horn: Object.freeze({ x: 152, y: 128, w: 96, h: 76 }),
  gear: Object.freeze({ x: 6, y: 210, w: 48, h: 84 }),
});

export const MOBILE_DEFAULTS = Object.freeze({
  touch: Object.freeze({
    steerFullPx: 80,
    steerDeadzonePx: 8,
    boostBrakeThresholdPx: 35,
  }),
  tilt: Object.freeze({
    maxSteerTiltDeg: 15,
    steerDeadzoneDeg: 1.5,
    boostTiltDeg: 7.5,
    brakeTiltDeg: 7.5,
    pitchDeadzoneDeg: 2.5,
    steerExponent: 1.5,
    smoothTauMs: 60,
    steerSensitivity: 2,
    pitchSensitivity: 0.5,
    invertSteer: false,
    invertPitch: false,
    calibRoll: 0,
    calibPitch: 0,
  }),
  /** Preferred in-race/preview tilt enabled state (sensors still need permission). */
  tiltEnabled: false,
  layout: MOBILE_LAYOUT_DEFAULTS,
});

export const MOBILE_LAYOUT_KEYS = Object.freeze([
  'tiltToggle',
  'handbrake',
  'driveSelect',
  'horn',
  'gear',
]);

const TAP_SLOP_PX = 12;
const GEAR_SWIPE_MIN_PX = 28;
const SENSOR_SILENCE_MS = 1500;

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function cloneRect(r) {
  return { x: r.x, y: r.y, w: r.w, h: r.h };
}

function sanitizeLayoutRect(raw, fallback) {
  const src = raw && typeof raw === 'object' ? raw : fallback;
  const minW = 24;
  const minH = 18;
  let w = clamp(Math.round(Number(src.w) || fallback.w), minW, LAYOUT_W);
  let h = clamp(Math.round(Number(src.h) || fallback.h), minH, LAYOUT_H);
  let x = clamp(Math.round(Number(src.x) || 0), 0, LAYOUT_W - w);
  let y = clamp(Math.round(Number(src.y) || 0), 0, LAYOUT_H - h);
  return { x, y, w, h };
}

function cloneDefaults() {
  const layout = {};
  for (const key of MOBILE_LAYOUT_KEYS) {
    layout[key] = cloneRect(MOBILE_LAYOUT_DEFAULTS[key]);
  }
  return {
    touch: { ...MOBILE_DEFAULTS.touch },
    tilt: { ...MOBILE_DEFAULTS.tilt },
    tiltEnabled: MOBILE_DEFAULTS.tiltEnabled,
    layout,
  };
}

export function sanitizeMobileSettings(raw) {
  const out = cloneDefaults();
  if (!raw || typeof raw !== 'object') return out;
  const touch = raw.touch && typeof raw.touch === 'object' ? raw.touch : {};
  const tilt = raw.tilt && typeof raw.tilt === 'object' ? raw.tilt : {};
  const layout = raw.layout && typeof raw.layout === 'object' ? raw.layout : {};
  if (raw.tiltEnabled !== undefined) out.tiltEnabled = Boolean(raw.tiltEnabled);

  out.touch.steerFullPx = clamp(Number(touch.steerFullPx) || out.touch.steerFullPx, 20, 240);
  out.touch.steerDeadzonePx = clamp(Number(touch.steerDeadzonePx) || out.touch.steerDeadzonePx, 0, 40);
  out.touch.boostBrakeThresholdPx = clamp(
    Number(touch.boostBrakeThresholdPx) || out.touch.boostBrakeThresholdPx,
    8,
    120
  );

  out.tilt.maxSteerTiltDeg = clamp(Number(tilt.maxSteerTiltDeg) || out.tilt.maxSteerTiltDeg, 5, 60);
  out.tilt.steerDeadzoneDeg = clamp(
    tilt.steerDeadzoneDeg !== undefined ? Number(tilt.steerDeadzoneDeg) : out.tilt.steerDeadzoneDeg,
    0,
    15
  );
  out.tilt.boostTiltDeg = clamp(Number(tilt.boostTiltDeg) || out.tilt.boostTiltDeg, 3, 45);
  out.tilt.brakeTiltDeg = clamp(Number(tilt.brakeTiltDeg) || out.tilt.brakeTiltDeg, 3, 45);
  out.tilt.pitchDeadzoneDeg = clamp(
    tilt.pitchDeadzoneDeg !== undefined ? Number(tilt.pitchDeadzoneDeg) : out.tilt.pitchDeadzoneDeg,
    0,
    20
  );
  out.tilt.steerExponent = clamp(Number(tilt.steerExponent) || out.tilt.steerExponent, 0.5, 3);
  out.tilt.smoothTauMs = clamp(Number(tilt.smoothTauMs) || out.tilt.smoothTauMs, 0, 250);
  // UI shows relative × vs baseline 2.0; slider goes to 3× → internal max 6.
  out.tilt.steerSensitivity = clamp(
    tilt.steerSensitivity !== undefined ? Number(tilt.steerSensitivity) : out.tilt.steerSensitivity,
    0.4,
    6
  );
  out.tilt.pitchSensitivity = clamp(
    tilt.pitchSensitivity !== undefined ? Number(tilt.pitchSensitivity) : out.tilt.pitchSensitivity,
    0.4,
    3
  );
  out.tilt.invertSteer = tilt.invertSteer === undefined ? out.tilt.invertSteer : Boolean(tilt.invertSteer);
  out.tilt.invertPitch = tilt.invertPitch === undefined ? out.tilt.invertPitch : Boolean(tilt.invertPitch);
  out.tilt.calibRoll = clamp(Number(tilt.calibRoll) || 0, -180, 180);
  out.tilt.calibPitch = clamp(Number(tilt.calibPitch) || 0, -180, 180);

  for (const key of MOBILE_LAYOUT_KEYS) {
    out.layout[key] = sanitizeLayoutRect(layout[key], MOBILE_LAYOUT_DEFAULTS[key]);
  }
  return out;
}

/** A saved zone in the picture's own pixels: the 4:3 default, or a moved zone scaled to 400×300. */
function layoutRectOnScreen(key, rect) {
  if (!is43) return cloneRect(rect);
  const def = MOBILE_LAYOUT_DEFAULTS[key];
  if (rect.x === def.x && rect.y === def.y && rect.w === def.w && rect.h === def.h) {
    return cloneRect(MOBILE_LAYOUT_DEFAULTS_43[key]);
  }
  const kx = SCREEN_W / LAYOUT_W;
  const ky = SCREEN_H / LAYOUT_H;
  return { x: Math.round(rect.x * kx), y: Math.round(rect.y * ky), w: Math.round(rect.w * kx), h: Math.round(rect.h * ky) };
}

/** Resolve runtime HUD hit targets from optional layout overrides. */
export function resolveMobileLayout(layout, player = null) {
  const base = sanitizeMobileSettings({ layout }).layout;
  const isManual = player && player.transmission === 'MANUAL';
  const driveMode = (player && (player.drivetrainMode || (player.spec && player.spec.drivetrainMode))) || 'AWD';
  const isSelect4wd = driveMode === 'SELECT_4WD';
  return {
    tiltToggle: layoutRectOnScreen('tiltToggle', base.tiltToggle),
    handbrake: layoutRectOnScreen('handbrake', base.handbrake),
    driveSelect: isSelect4wd ? layoutRectOnScreen('driveSelect', base.driveSelect) : null,
    horn: layoutRectOnScreen('horn', base.horn),
    gear: isManual ? layoutRectOnScreen('gear', base.gear) : null,
  };
}

export function loadMobileSettingsFromStorage() {
  try {
    const raw = localStorage.getItem(MOBILE_STORAGE_KEY);
    if (!raw) return cloneDefaults();
    return sanitizeMobileSettings(JSON.parse(raw));
  } catch {
    return cloneDefaults();
  }
}

export function saveMobileSettingsToStorage(settings) {
  try {
    localStorage.setItem(MOBILE_STORAGE_KEY, JSON.stringify(sanitizeMobileSettings(settings)));
  } catch {
    // ignore quota / private mode
  }
}

export function deviceSupportsTouchControls() {
  if (typeof navigator === 'undefined') return false;
  if (navigator.maxTouchPoints > 0) return true;
  if (typeof window !== 'undefined' && window.matchMedia) {
    try {
      if (window.matchMedia('(pointer: coarse)').matches) return true;
    } catch {
      // ignore
    }
  }
  return false;
}

function getScreenOrientationAngle() {
  if (typeof screen !== 'undefined' && screen.orientation && Number.isFinite(screen.orientation.angle)) {
    return screen.orientation.angle;
  }
  if (typeof window !== 'undefined' && Number.isFinite(window.orientation)) {
    return window.orientation;
  }
  return 90;
}

/** Shortest signed degree delta in (-180, 180]. Avoids 0↔180 Euler wrap explosions. */
export function angleDeltaDeg(value, reference) {
  let d = (Number(value) || 0) - (Number(reference) || 0);
  d = ((d + 180) % 360 + 360) % 360 - 180;
  return d;
}

/**
 * Remap deviceorientation into screen-relative roll/pitch using the gravity vector.
 * Uses asin of screen-frame gravity (±90°) so values stay continuous across the
 * Euler beta 0↔180 discontinuity that breaks raw beta/gamma.
 *
 * Pitch MUST come from screen-Z, not screen-Y: around landscape upright, sy is even
 * in forward/back tilt (both directions looked identical and both fired boost).
 * Roll: screen-X bank. Pitch: screen-Z nod — positive = tilt forward (boost),
 * negative = tilt back (brake). INV toggles still negate relative to these.
 */
export function remapOrientation(beta, gamma, angleDeg = getScreenOrientationAngle()) {
  const b = (Number.isFinite(beta) ? beta : 0) * Math.PI / 180;
  const g = (Number.isFinite(gamma) ? gamma : 0) * Math.PI / 180;
  const cB = Math.cos(b);
  const sB = Math.sin(b);
  const cG = Math.cos(g);
  const sG = Math.sin(g);

  // Gravity in device frame (x right, y top, z out of screen).
  const xg = -cB * sG;
  const yg = -sB;
  const zg = -cB * cG;

  const a = ((Math.round(angleDeg / 90) * 90) % 360 + 360) % 360;
  let sx;
  let sy;
  let sz = zg;
  if (a === 90) {
    // landscape-primary
    sx = yg;
    sy = -xg;
  } else if (a === 270 || a === -90) {
    // landscape-secondary
    sx = -yg;
    sy = xg;
  } else if (a === 180) {
    sx = -xg;
    sy = -yg;
  } else {
    sx = xg;
    sy = yg;
  }

  const roll = Math.asin(Math.max(-1, Math.min(1, sx))) * 180 / Math.PI;
  // -sz: tip forward/flat → positive (boost); tip back/upright → negative (brake).
  const pitch = Math.asin(Math.max(-1, Math.min(1, -sz))) * 180 / Math.PI;
  return { roll, pitch, gravity: { x: sx, y: sy, z: sz } };
}

function applyDeadzoneAxis(value, deadzone) {
  const mag = Math.abs(value);
  if (mag <= deadzone) return 0;
  const sign = value < 0 ? -1 : 1;
  return sign * ((mag - deadzone) / Math.max(1e-6, 1 - deadzone));
}

function curveSteer(norm, exponent) {
  const e = Math.max(0.5, exponent || 1);
  const sign = norm < 0 ? -1 : 1;
  return sign * Math.pow(Math.abs(norm), e);
}

function expSmooth(prev, next, dt, tauSec) {
  if (!(tauSec > 0) || !(dt > 0)) return next;
  const alpha = 1 - Math.exp(-dt / tauSec);
  return prev + (next - prev) * alpha;
}

function makeNeutralSample() {
  return {
    throttle: 0,
    brake: 0,
    reverse: false,
    steer: 0,
    lean: 0,
    drift: false,
    boost: false,
    shiftUp: false,
    shiftDown: false,
    toggle4wd: false,
    horn: false,
    pauseTap: false,
    tiltToggle: false,
  };
}

export class MobileInputController {
  constructor() {
    this.settings = loadMobileSettingsFromStorage();
    this.enabled = false;
    this.tiltMode = false;
    this.tiltAvailable = typeof window !== 'undefined' && 'DeviceOrientationEvent' in window;
    this.tiltPermission = 'unknown'; // 'unknown' | 'granted' | 'denied' | 'unsupported' | 'insecure'
    this._tiltFailReason = '';
    this.toast = '';
    this.toastUntil = 0;

    this._viewportEl = null;
    this._bound = false;
    this._raceGuards = false;
    this._pointers = new Map();
    this._hitTargets = null;
    this._getContext = null;

    this._rawRoll = 0;
    this._rawPitch = 0;
    this._smoothSteer = 0;
    this._lastOrientAt = 0;
    this._orientListening = false;

    this._pendingHorn = false;
    this._pendingPause = false;
    this._pendingTiltToggle = false;
    this._pendingShiftUp = false;
    this._pendingShiftDown = false;
    this._pendingToggle4wd = false;
    this._lastContinuous = {
      throttle: 0,
      brake: 0,
      steer: 0,
      drift: false,
      boost: false,
    };
    this._lastBeta = 0;
    this._lastGamma = 0;

    this._onPointerDown = this._onPointerDown.bind(this);
    this._onPointerMove = this._onPointerMove.bind(this);
    this._onPointerUp = this._onPointerUp.bind(this);
    this._onPointerCancel = this._onPointerCancel.bind(this);
    this._onLostCapture = this._onLostCapture.bind(this);
    this._onOrient = this._onOrient.bind(this);
    this._onVisibility = this._onVisibility.bind(this);
    this._onBlur = this._onBlur.bind(this);
    this._onPageHide = this._onPageHide.bind(this);
    this._onOrientChange = this._onOrientChange.bind(this);
    this._preventGesture = (e) => { e.preventDefault(); };
    this._preventContext = (e) => { e.preventDefault(); };
  }

  setSettings(raw) {
    this.settings = sanitizeMobileSettings(raw);
  }

  getSettings() {
    return sanitizeMobileSettings(this.settings);
  }

  applySettingsPatch(partial) {
    const next = this.getSettings();
    if (partial && typeof partial === 'object') {
      if (partial.touch && typeof partial.touch === 'object') Object.assign(next.touch, partial.touch);
      if (partial.tilt && typeof partial.tilt === 'object') Object.assign(next.tilt, partial.tilt);
      if (partial.tiltEnabled !== undefined) next.tiltEnabled = Boolean(partial.tiltEnabled);
      if (partial.layout && typeof partial.layout === 'object') {
        if (!next.layout) next.layout = {};
        for (const key of MOBILE_LAYOUT_KEYS) {
          if (partial.layout[key] && typeof partial.layout[key] === 'object') {
            next.layout[key] = { ...next.layout[key], ...partial.layout[key] };
          }
        }
      }
    }
    this.settings = sanitizeMobileSettings(next);
    return this.settings;
  }

  setHitTargets(targets) {
    this._hitTargets = targets;
  }

  setContextProvider(fn) {
    this._getContext = typeof fn === 'function' ? fn : null;
  }

  showToast(msg, ms = 2200) {
    this.toast = String(msg || '');
    this.toastUntil = performance.now() + ms;
  }

  getToast(now = performance.now()) {
    if (!this.toast || now > this.toastUntil) return '';
    return this.toast;
  }

  shouldEnableForSession({ player2Active = false, force = false } = {}) {
    if (player2Active) return false;
    if (force) return true;
    return deviceSupportsTouchControls();
  }

  bind(viewportEl) {
    if (this._bound || !viewportEl) return;
    this._viewportEl = viewportEl;
    viewportEl.addEventListener('pointerdown', this._onPointerDown, { passive: false });
    viewportEl.addEventListener('pointermove', this._onPointerMove, { passive: false });
    viewportEl.addEventListener('pointerup', this._onPointerUp, { passive: false });
    viewportEl.addEventListener('pointercancel', this._onPointerCancel, { passive: false });
    viewportEl.addEventListener('lostpointercapture', this._onLostCapture);
    window.addEventListener('visibilitychange', this._onVisibility);
    window.addEventListener('blur', this._onBlur);
    window.addEventListener('pagehide', this._onPageHide);
    window.addEventListener('orientationchange', this._onOrientChange);
    this._bound = true;
  }

  unbind() {
    if (!this._bound || !this._viewportEl) return;
    const el = this._viewportEl;
    el.removeEventListener('pointerdown', this._onPointerDown);
    el.removeEventListener('pointermove', this._onPointerMove);
    el.removeEventListener('pointerup', this._onPointerUp);
    el.removeEventListener('pointercancel', this._onPointerCancel);
    el.removeEventListener('lostpointercapture', this._onLostCapture);
    window.removeEventListener('visibilitychange', this._onVisibility);
    window.removeEventListener('blur', this._onBlur);
    window.removeEventListener('pagehide', this._onPageHide);
    window.removeEventListener('orientationchange', this._onOrientChange);
    this._setRaceGuards(false);
    this._stopOrientation();
    this.clearPointers();
    this._viewportEl = null;
    this._bound = false;
  }

  /** Preferred or actively-on tilt state shared by Controls menu and in-race HUD. */
  isTiltEnabled() {
    return Boolean(this.tiltMode || (this.settings && this.settings.tiltEnabled));
  }

  setActive(active) {
    const next = Boolean(active);
    if (next === this.enabled) {
      if (next) {
        this._setRaceGuards(true);
        this._syncTiltForRace();
      }
      return;
    }
    this.enabled = next;
    if (!this.enabled) {
      this.clearPointers();
      this._setRaceGuards(false);
      // Keep tilt preference across pause/finish; only detach sensors while inactive.
      this._stopOrientation();
    } else {
      this._setRaceGuards(true);
      this._syncTiltForRace();
    }
  }

  /** Re-assert preferred tilt when a race becomes active. */
  _syncTiltForRace() {
    if (!this.settings) return;
    if (this.settings.tiltEnabled) {
      // Prefer restoring live tiltMode when sensors are allowed without a new gesture.
      this.applyTiltEnabledPreference(true);
    } else if (this.tiltMode) {
      // In-race toggle may have turned tilt on — keep preference in sync.
      this.settings.tiltEnabled = true;
    }
  }

  _setRaceGuards(on) {
    const el = this._viewportEl;
    if (!el) return;
    if (on && !this._raceGuards) {
      el.classList.add('race-touch-active');
      el.addEventListener('touchmove', this._preventGesture, { passive: false });
      el.addEventListener('gesturestart', this._preventGesture, { passive: false });
      el.addEventListener('contextmenu', this._preventContext, { passive: false });
      this._raceGuards = true;
    } else if (!on && this._raceGuards) {
      el.classList.remove('race-touch-active');
      el.removeEventListener('touchmove', this._preventGesture);
      el.removeEventListener('gesturestart', this._preventGesture);
      el.removeEventListener('contextmenu', this._preventContext);
      this._raceGuards = false;
    }
  }

  clearPointers() {
    this._pointers.clear();
  }

  neutralize() {
    this.clearPointers();
    this._smoothSteer = 0;
    this._pendingHorn = false;
    this._pendingPause = false;
    this._pendingTiltToggle = false;
    this._pendingShiftUp = false;
    this._pendingShiftDown = false;
    this._pendingToggle4wd = false;
  }

  calibrateNeutral() {
    const mapped = remapOrientation(this._lastBeta, this._lastGamma);
    this.settings.tilt.calibRoll = mapped.roll;
    this.settings.tilt.calibPitch = mapped.pitch;
    this._smoothSteer = 0;
    return { roll: mapped.roll, pitch: mapped.pitch };
  }

  /** Recenter tilt to the current pose without persisting (used on unpause). */
  recenterTilt() {
    if (!Number.isFinite(this._lastBeta) && !Number.isFinite(this._lastGamma)) {
      this._smoothSteer = 0;
      return null;
    }
    return this.calibrateNeutral();
  }

  getTiltPreview(dt = 1 / 60) {
    return this._computeTiltAxes(dt, true);
  }

  /**
   * Must be invoked directly from a user-gesture call stack (tap/click).
   * iOS Safari rejects DeviceOrientationEvent.requestPermission() without
   * transient activation — deferring into rAF / the game loop always fails.
   */
  requestTiltPermission() {
    if (typeof window === 'undefined') {
      this.tiltAvailable = false;
      this.tiltPermission = 'unsupported';
      this._tiltFailReason = 'unsupported';
      return Promise.resolve(false);
    }
    if (!window.isSecureContext) {
      this.tiltAvailable = false;
      this.tiltPermission = 'insecure';
      this._tiltFailReason = 'insecure';
      return Promise.resolve(false);
    }
    if (!('DeviceOrientationEvent' in window)) {
      this.tiltAvailable = false;
      this.tiltPermission = 'unsupported';
      this._tiltFailReason = 'unsupported';
      return Promise.resolve(false);
    }

    const DOE = window.DeviceOrientationEvent;
    if (typeof DOE.requestPermission !== 'function') {
      // Chrome/Android: no prompt API; orientation events work on HTTPS.
      this.tiltAvailable = true;
      this.tiltPermission = 'granted';
      this._tiltFailReason = '';
      return Promise.resolve(true);
    }

    // Call requestPermission() synchronously while the gesture is still active.
    // Do not await anything before this call.
    let orientPromise;
    try {
      orientPromise = DOE.requestPermission();
    } catch (err) {
      this.tiltPermission = 'denied';
      this._tiltFailReason = (err && err.name === 'NotAllowedError') ? 'gesture' : 'denied';
      return Promise.resolve(false);
    }

    let motionPromise = Promise.resolve('granted');
    if (
      typeof DeviceMotionEvent !== 'undefined' &&
      typeof DeviceMotionEvent.requestPermission === 'function'
    ) {
      try {
        motionPromise = DeviceMotionEvent.requestPermission().catch(() => 'denied');
      } catch {
        motionPromise = Promise.resolve('denied');
      }
    }

    return Promise.all([orientPromise, motionPromise]).then(([orientResult]) => {
      if (orientResult === 'granted') {
        this.tiltAvailable = true;
        this.tiltPermission = 'granted';
        this._tiltFailReason = '';
        return true;
      }
      this.tiltPermission = 'denied';
      this._tiltFailReason = 'denied';
      return false;
    }).catch((err) => {
      this.tiltPermission = 'denied';
      this._tiltFailReason = (err && err.name === 'NotAllowedError') ? 'gesture' : 'denied';
      return false;
    });
  }

  getTiltFailToast() {
    switch (this._tiltFailReason) {
      case 'insecure':
        return 'TILT NEEDS HTTPS';
      case 'unsupported':
        return 'TILT NOT SUPPORTED';
      case 'gesture':
        return 'TAP TILT AGAIN TO ALLOW';
      case 'denied':
        return 'MOTION ACCESS DENIED';
      default:
        return 'TILT UNAVAILABLE — TOUCH MODE';
    }
  }

  setSettingsChangedHandler(fn) {
    this._onSettingsChanged = typeof fn === 'function' ? fn : null;
  }

  _emitSettingsChanged() {
    if (this._onSettingsChanged) {
      try { this._onSettingsChanged(this.getSettings()); } catch { /* ignore */ }
    }
  }

  setTiltMode(on) {
    if (!on) {
      this.tiltMode = false;
      this.settings.tiltEnabled = false;
      this._stopOrientation();
      this._smoothSteer = 0;
      this.showToast('TILT OFF');
      this._emitSettingsChanged();
      return Promise.resolve(true);
    }
    return this.requestTiltPermission().then((ok) => {
      if (!ok) {
        this.tiltMode = false;
        this.settings.tiltEnabled = false;
        this._stopOrientation();
        this.showToast(this.getTiltFailToast());
        this._emitSettingsChanged();
        return false;
      }
      this.tiltMode = true;
      this.settings.tiltEnabled = true;
      this._startOrientation();
      this.showToast('TILT ON');
      this._emitSettingsChanged();
      return true;
    });
  }

  /**
   * Restore preferred tilt-enabled flag without prompting. Sensors start only when
   * permission is already granted (or platform needs no prompt).
   * Keeps tiltEnabled=true even when iOS still needs a gesture so menu/race stay in sync.
   */
  applyTiltEnabledPreference(enabled) {
    const want = Boolean(enabled);
    this.settings.tiltEnabled = want;
    if (!want) {
      this.tiltMode = false;
      this._stopOrientation();
      this._smoothSteer = 0;
      return false;
    }
    if (this.tiltPermission === 'granted' ||
        typeof DeviceOrientationEvent === 'undefined' ||
        typeof DeviceOrientationEvent.requestPermission !== 'function') {
      this.tiltMode = true;
      this._startOrientation();
      return true;
    }
    // Preference stays ON; wait for an in-gesture TILT tap to request iOS permission.
    // Do not clear tiltMode if it is already live from a prior gesture this session.
    if (!this.tiltMode) this._stopOrientation();
    return this.tiltMode;
  }

  toggleTiltMode() {
    return this.setTiltMode(!this.isTiltEnabled());
  }

  startOrientationListening() {
    if (this._orientListening || typeof window === 'undefined') return;
    window.addEventListener('deviceorientation', this._onOrient, true);
    this._orientListening = true;
    this._lastOrientAt = performance.now();
  }

  stopOrientationListening() {
    if (!this._orientListening || typeof window === 'undefined') return;
    window.removeEventListener('deviceorientation', this._onOrient, true);
    this._orientListening = false;
  }

  _startOrientation() {
    this.startOrientationListening();
  }

  _stopOrientation() {
    this.stopOrientationListening();
  }

  _onOrient(e) {
    this._lastBeta = e.beta;
    this._lastGamma = e.gamma;
    this._lastOrientAt = performance.now();
    const mapped = remapOrientation(e.beta, e.gamma);
    this._rawRoll = mapped.roll;
    this._rawPitch = mapped.pitch;
  }

  _onVisibility() {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      this.neutralize();
    }
  }

  _onBlur() {
    this.neutralize();
  }

  _onPageHide() {
    this.neutralize();
  }

  _onOrientChange() {
    this.neutralize();
  }

  _gamePoint(e) {
    const el = this._viewportEl;
    if (!el) return { x: 0, y: 0 };
    const rect = el.getBoundingClientRect();
    return clientToGame(e.clientX, e.clientY, rect);
  }

  _isDrivePointerType(type) {
    return type === 'touch' || type === 'pen';
  }

  _findDrivePointer() {
    for (const p of this._pointers.values()) {
      if (p.role === 'drive') return p;
    }
    return null;
  }

  _hitTestDown(gx, gy) {
    const hits = this._hitTargets || {};
    // Car pause before center horn so tapping the vehicle never horns.
    const order = ['tiltToggle', 'handbrake', 'driveSelect', 'gear'];
    for (const id of order) {
      const rect = hits[id];
      if (rect && pointInRect(gx, gy, rect)) return id;
    }

    const ctx = this._getContext ? this._getContext() : null;
    if (ctx && ctx.player && ctx.camera) {
      const car = projectRacerScreenRect(ctx.camera, ctx.player, null);
      if (car && pointInRect(gx, gy, car)) return 'car';
    }

    if (hits.horn && pointInRect(gx, gy, hits.horn)) return 'horn';

    if (gx >= SCREEN_W * 0.5) return 'drive';
    return null;
  }

  _onPointerDown(e) {
    if (!this.enabled) return;
    const gx = this._gamePoint(e).x;
    const gy = this._gamePoint(e).y;
    const hit = this._hitTestDown(gx, gy);

    // Drive surface: touch/pen only
    if (hit === 'drive' && !this._isDrivePointerType(e.pointerType)) return;
    // Ignore unknown left-side taps for mouse (menus elsewhere)
    if (!hit) return;

    // A second finger on the drive surface holds the gas while the first one (or tilt) brakes:
    // gas + brake is how an automatic reverses.
    const secondFinger = hit === 'drive' && Boolean(this._findDrivePointer());

    e.preventDefault();
    try {
      this._viewportEl.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }

    const roleMap = {
      drive: 'drive',
      handbrake: 'handbrake',
      horn: 'horn',
      driveSelect: 'driveSelect',
      gear: 'gear',
      car: 'pauseCandidate',
      tiltToggle: 'tiltToggle',
    };

    this._pointers.set(e.pointerId, {
      id: e.pointerId,
      type: e.pointerType,
      role: secondFinger ? 'gas' : (roleMap[hit] || hit),
      ox: gx,
      oy: gy,
      x: gx,
      y: gy,
      moved: false,
      gearFired: false,
    });
  }

  _onPointerMove(e) {
    if (!this.enabled) return;
    const p = this._pointers.get(e.pointerId);
    if (!p) return;
    e.preventDefault();
    const pt = this._gamePoint(e);
    p.x = pt.x;
    p.y = pt.y;
    const dist = Math.hypot(p.x - p.ox, p.y - p.oy);
    if (dist > TAP_SLOP_PX) p.moved = true;

    if (p.role === 'gear' && !p.gearFired) {
      const dy = p.y - p.oy;
      if (Math.abs(dy) >= GEAR_SWIPE_MIN_PX) {
        if (dy < 0) this._pendingShiftUp = true;
        else this._pendingShiftDown = true;
        p.gearFired = true;
      }
    }
  }

  _finishPointer(e, cancelled = false) {
    const p = this._pointers.get(e.pointerId);
    if (!p) return;
    this._pointers.delete(e.pointerId);

    if (cancelled) return;

    if (p.role === 'horn' && !p.moved) this._pendingHorn = true;
    if (p.role === 'driveSelect' && !p.moved) this._pendingToggle4wd = true;
    if (p.role === 'pauseCandidate' && !p.moved) this._pendingPause = true;
    // iOS: requestPermission must run in this gesture stack, not later in the game loop.
    if (p.role === 'tiltToggle' && !p.moved) {
      void this.toggleTiltMode();
    }
  }

  _onPointerUp(e) {
    if (!this._pointers.has(e.pointerId)) return;
    e.preventDefault();
    this._finishPointer(e, false);
  }

  _onPointerCancel(e) {
    this._finishPointer(e, true);
  }

  _onLostCapture(e) {
    if (this._pointers.has(e.pointerId)) {
      this._pointers.delete(e.pointerId);
    }
  }

  _computeTiltAxes(dt, forPreview = false) {
    const t = this.settings.tilt;
    const now = performance.now();
    const silent = this._orientListening && (now - this._lastOrientAt > SENSOR_SILENCE_MS);
    if (silent && !forPreview && this.tiltMode) {
      // Degrade gracefully until samples resume
      this._smoothSteer = expSmooth(this._smoothSteer, 0, dt, Math.max(0.001, t.smoothTauMs / 1000));
      return { steer: this._smoothSteer, boost: false, brake: 0, rawRoll: this._rawRoll, rawPitch: this._rawPitch, silent: true };
    }

    let roll = angleDeltaDeg(this._rawRoll, t.calibRoll || 0);
    let pitch = angleDeltaDeg(this._rawPitch, t.calibPitch || 0);
    if (t.invertSteer) roll = -roll;
    if (t.invertPitch) pitch = -pitch;
    const steerSens = Math.max(0.4, Number(t.steerSensitivity) || 1);
    const pitchSens = Math.max(0.4, Number(t.pitchSensitivity) || 1);
    roll *= steerSens;
    pitch *= pitchSens;

    const maxSteer = Math.max(1e-3, t.maxSteerTiltDeg);
    const steerDz = t.steerDeadzoneDeg / maxSteer;
    let steerNorm = clamp(roll / maxSteer, -1, 1);
    steerNorm = applyDeadzoneAxis(steerNorm, steerDz);
    steerNorm = curveSteer(steerNorm, t.steerExponent);
    const tau = t.smoothTauMs / 1000;
    this._smoothSteer = expSmooth(this._smoothSteer, steerNorm, dt, tau);

    let boost = false;
    let brake = 0;
    const absPitch = Math.abs(pitch);
    if (absPitch > t.pitchDeadzoneDeg) {
      if (pitch >= t.boostTiltDeg) boost = true;
      if (pitch <= -t.brakeTiltDeg) brake = 1;
    }

    return {
      steer: clamp(this._smoothSteer, -1, 1),
      boost,
      brake,
      rawRoll: this._rawRoll,
      rawPitch: this._rawPitch,
      adjRoll: roll,
      adjPitch: pitch,
      silent: false,
    };
  }

  /**
   * Update continuous axes + return a snapshot. Edge flags are included and cleared.
   * Call once per render frame from the game loop.
   * @param {number} dt seconds
   */
  sample(dt = 1 / 60) {
    const out = makeNeutralSample();

    let throttle = 0;
    let brake = 0;
    let steer = 0;
    let boost = false;
    let drift = false;

    if (this.enabled) {
      const drive = this._findDrivePointer();
      const touch = this.settings.touch;

      // Touch driving is always available while mobile controls are active.
      if (drive) {
        throttle = 1;
        const dx = drive.x - drive.ox;
        const dy = drive.y - drive.oy;
        const dead = touch.steerDeadzonePx;
        const full = Math.max(dead + 1, touch.steerFullPx);
        const adx = Math.abs(dx);
        if (adx > dead) {
          // Physics polarity is opposite the calibration preview sprite.
          // Preview uses -dx for the car billboard; race applies the inverse.
          steer = clamp(Math.sign(dx) * ((adx - dead) / (full - dead)), -1, 1);
        }
        if (dy <= -touch.boostBrakeThresholdPx) {
          boost = true;
        } else if (dy >= touch.boostBrakeThresholdPx) {
          brake = 1;
          throttle = 0;
        }
      }

      // Tilt is additive when enabled (does not replace touch drag).
      // Calibration preview shows raw tilt.steer on the billboard; physics needs the inverse.
      if (this.isTiltEnabled()) {
        const tilt = this._computeTiltAxes(dt);
        if (!tilt.silent) {
          const raceTiltSteer = -tilt.steer;
          if (Math.abs(raceTiltSteer) > Math.abs(steer)) steer = raceTiltSteer;
          if (tilt.boost) boost = true;
          if (tilt.brake > 0) {
            brake = 1;
            if (drive) throttle = 0;
          }
        }
      }

      for (const p of this._pointers.values()) {
        if (p.role === 'handbrake') drift = true;
        if (p.role === 'gas') throttle = 1;
      }
    } else if (this.isTiltEnabled()) {
      this._computeTiltAxes(dt);
    }

    out.throttle = throttle;
    out.brake = brake;
    out.steer = steer;
    out.boost = boost;
    out.drift = drift;
    out.horn = this._pendingHorn;
    out.pauseTap = this._pendingPause;
    out.tiltToggle = this._pendingTiltToggle;
    out.shiftUp = this._pendingShiftUp;
    out.shiftDown = this._pendingShiftDown;
    out.toggle4wd = this._pendingToggle4wd;

    this._pendingHorn = false;
    this._pendingPause = false;
    this._pendingTiltToggle = false;
    this._pendingShiftUp = false;
    this._pendingShiftDown = false;
    this._pendingToggle4wd = false;

    this._lastContinuous = {
      throttle: out.throttle,
      brake: out.brake,
      steer: out.steer,
      drift: out.drift,
      boost: out.boost,
    };

    return out;
  }

  /** Continuous axes from the last sample() (safe to re-read within the same frame). */
  getContinuous() {
    return this._lastContinuous || {
      throttle: 0,
      brake: 0,
      reverse: false,
      steer: 0,
      lean: 0,
      drift: false,
      boost: false,
    };
  }

  isHandbrakeHeld() {
    for (const p of this._pointers.values()) {
      if (p.role === 'handbrake') return true;
    }
    return false;
  }

  isDriveHeld() {
    return Boolean(this._findDrivePointer());
  }
}

export const mobileInput = new MobileInputController();
