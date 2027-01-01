// Map doodads: placeable objects that can bind trigger-gate actions.
//
// Structures, dummy cars, flag poles, light posts and sound emitters keep their existing
// arrays. Cameras are new (mapDef.cameras). Every map also has a built-in weather
// controller. Collision / look fields stay on the original normalizers; this module only
// owns ids, bindings, camera poses and the weather controller. Not a rule module.

import {
  normalizeBindingOutput,
  normalizeBindingWho,
  normalizeConditions,
  normalizeTriggerGates,
} from './trigger-gates.js';
import { normalizePoiZone } from './world-pois.js';

export const DOODAD_KINDS = Object.freeze([
  'structure',
  'dummyCar',
  'flagPole',
  'lightPost',
  'soundEmitter',
  'camera',
  'poiZone',
  'weather',
]);

export const CAMERA_ACTIONS = Object.freeze(['transitionTo', 'transitionFrom', 'viewFrom', 'stopViewing', 'snapshot']);
export const LIGHT_ACTIONS = Object.freeze(['turnOn', 'turnOff', 'toggle']);
export const SOUND_ACTIONS = Object.freeze(['play', 'stop', 'loopOn', 'loopOff', 'toggleLoop']);
export const WEATHER_ACTIONS = Object.freeze(['setWeather']);
export const CAMERA_EASINGS = Object.freeze(['linear', 'easeIn', 'easeOut', 'easeInOut']);
export const WEATHER_IDS = Object.freeze(['clear', 'rain', 'storm', 'snow', 'snowstorm', 'fog', 'night', 'hell']);

export const CAMERA_DEFAULTS = Object.freeze({
  x: 512,
  y: 512,
  z: 36,
  angle: 0,
  pitchY: 0,
});

const KIND_PREFIX = {
  structure: 'structure',
  dummyCar: 'dummycar',
  flagPole: 'flagpole',
  lightPost: 'lightpost',
  soundEmitter: 'sound',
  camera: 'camera',
  poiZone: 'poi',
  weather: 'weather',
  gate: 'gate',
};

function finiteOr(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

export function actionsForKind(kind) {
  if (kind === 'camera') return CAMERA_ACTIONS;
  if (kind === 'lightPost') return LIGHT_ACTIONS;
  if (kind === 'soundEmitter') return SOUND_ACTIONS;
  if (kind === 'weather') return WEATHER_ACTIONS;
  return [];
}

export function makeDoodadId(kind, used) {
  const prefix = KIND_PREFIX[kind] || 'doodad';
  let n = 1;
  while (used.has(`${prefix}-${n}`)) n += 1;
  const id = `${prefix}-${n}`;
  used.add(id);
  return id;
}

function cleanId(id, kind, used) {
  const s = typeof id === 'string' ? id.trim().slice(0, 40) : '';
  if (s && !used.has(s)) {
    used.add(s);
    return s;
  }
  return makeDoodadId(kind, used);
}

export function normalizeCameraDef(def, fallbackId = 'camera-1') {
  const d = def && typeof def === 'object' ? def : {};
  const D = CAMERA_DEFAULTS;
  return {
    id: typeof d.id === 'string' && d.id.trim() ? d.id.trim().slice(0, 40) : fallbackId,
    x: Math.round(finiteOr(d.x, D.x) * 10) / 10,
    y: Math.round(finiteOr(d.y, D.y) * 10) / 10,
    z: Math.round(clamp(finiteOr(d.z, D.z), 2, 260) * 10) / 10,
    angle: finiteOr(d.angle, D.angle),
    pitchY: Math.round(clamp(finiteOr(d.pitchY, D.pitchY), -220, 175) * 10) / 10,
    bindings: normalizeBindings(d.bindings, 'camera'),
  };
}

function normalizeActionSettings(kind, action, raw) {
  const s = raw && typeof raw === 'object' ? raw : {};
  if (kind === 'camera' && (action === 'transitionTo' || action === 'transitionFrom')) {
    return {
      easing: CAMERA_EASINGS.includes(s.easing) ? s.easing : 'easeInOut',
      duration: Math.round(clamp(finiteOr(s.duration, 1.2), 0, 20) * 100) / 100,
    };
  }
  if (kind === 'weather') {
    return { weather: WEATHER_IDS.includes(s.weather) ? s.weather : 'clear' };
  }
  return {};
}

export function normalizeBinding(raw, kind) {
  const b = raw && typeof raw === 'object' ? raw : {};
  const actions = actionsForKind(kind);
  if (!actions.length) return null;
  const action = actions.includes(b.action) ? b.action : actions[0];
  const gateId = typeof b.gateId === 'string' ? b.gateId.trim().slice(0, 40) : '';
  if (!gateId) return null;
  return {
    gateId,
    who: normalizeBindingWho(b.who),
    output: normalizeBindingOutput(b.output),
    conditions: normalizeConditions(b.conditions),
    action,
    settings: normalizeActionSettings(kind, action, b.settings),
  };
}

export function normalizeBindings(list, kind) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const item of list) {
    const n = normalizeBinding(item, kind);
    if (n) out.push(n);
  }
  return out;
}

/** Copy id / bindings from a source object onto a normalized look/collision object. */
export function copyDoodadMeta(src, dest, kind) {
  if (!dest || typeof dest !== 'object') return dest;
  if (src && typeof src.id === 'string' && src.id.trim()) dest.id = src.id.trim().slice(0, 40);
  dest.bindings = normalizeBindings(src && src.bindings, kind);
  return dest;
}

function ensureListIds(list, kind, used) {
  if (!Array.isArray(list)) return [];
  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    if (!item || typeof item !== 'object') continue;
    item.id = cleanId(item.id, kind, used);
    item.bindings = normalizeBindings(item.bindings, kind);
  }
  return list;
}

export function defaultWeatherController() {
  return { id: 'weather-1', bindings: [] };
}

export function normalizeWeatherController(def) {
  const d = def && typeof def === 'object' ? def : {};
  return {
    id: typeof d.id === 'string' && d.id.trim() ? d.id.trim().slice(0, 40) : 'weather-1',
    bindings: normalizeBindings(d.bindings, 'weather'),
  };
}

/**
 * Assign missing / duplicate ids, normalize gates, cameras and the weather controller.
 * Mutates and returns mapDef. Safe on old maps that have none of these fields.
 */
export function ensureMapDoodads(mapDef) {
  if (!mapDef || typeof mapDef !== 'object') return mapDef;
  const used = new Set();
  mapDef.triggerGates = normalizeTriggerGates(mapDef.triggerGates);
  for (const g of mapDef.triggerGates) used.add(g.id);

  if (!Array.isArray(mapDef.structures)) mapDef.structures = [];
  if (!Array.isArray(mapDef.dummyCars)) mapDef.dummyCars = [];
  if (!Array.isArray(mapDef.flagPoles)) mapDef.flagPoles = [];
  if (!Array.isArray(mapDef.lightPosts)) mapDef.lightPosts = [];
  if (!Array.isArray(mapDef.soundEmitters)) mapDef.soundEmitters = [];
  if (!Array.isArray(mapDef.cameras)) mapDef.cameras = [];

  ensureListIds(mapDef.structures, 'structure', used);
  ensureListIds(mapDef.dummyCars, 'dummyCar', used);
  ensureListIds(mapDef.flagPoles, 'flagPole', used);
  ensureListIds(mapDef.lightPosts, 'lightPost', used);
  ensureListIds(mapDef.soundEmitters, 'soundEmitter', used);

  const cameras = [];
  for (let i = 0; i < mapDef.cameras.length; i++) {
    const cam = normalizeCameraDef(mapDef.cameras[i], `camera-${i + 1}`);
    cam.id = cleanId(cam.id, 'camera', used);
    cameras.push(cam);
  }
  mapDef.cameras = cameras;

  // Cedar Valley stops (world-pois.js). They have no trigger actions, so no bindings.
  mapDef.poiZones = (Array.isArray(mapDef.poiZones) ? mapDef.poiZones : []).map((z) => {
    const zone = normalizePoiZone(z);
    zone.id = cleanId(zone.id, 'poiZone', used);
    return zone;
  });

  mapDef.weatherController = normalizeWeatherController(mapDef.weatherController);
  mapDef.weatherController.id = cleanId(mapDef.weatherController.id, 'weather', used);
  return mapDef;
}

/** Every actionable doodad on a map, including the weather controller. */
export function listActionDoodads(mapDef) {
  if (!mapDef) return [];
  const out = [];
  const push = (kind, item) => {
    if (!item) return;
    out.push({ kind, id: item.id, item, bindings: Array.isArray(item.bindings) ? item.bindings : [] });
  };
  for (const p of mapDef.lightPosts || []) push('lightPost', p);
  for (const e of mapDef.soundEmitters || []) push('soundEmitter', e);
  for (const c of mapDef.cameras || []) push('camera', c);
  push('weather', mapDef.weatherController || defaultWeatherController());
  return out;
}

export function easeCamera(t, easing) {
  const u = t < 0 ? 0 : t > 1 ? 1 : t;
  if (easing === 'easeIn') return u * u;
  if (easing === 'easeOut') return 1 - (1 - u) * (1 - u);
  if (easing === 'easeInOut') return u < 0.5 ? 2 * u * u : 1 - ((-2 * u + 2) ** 2) / 2;
  return u;
}

export function lerpAngle(a, b, t) {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}

export function cameraPoseFrom(cam) {
  return {
    x: Number(cam && cam.x) || 0,
    y: Number(cam && cam.y) || 0,
    z: Number(cam && cam.z) || 0,
    angle: Number(cam && cam.angle) || 0,
    pitchY: Number(cam && cam.pitchY) || 0,
    focalLength: Number(cam && cam.focalLength) || 195,
  };
}

export function lerpCameraPose(a, b, t) {
  return {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    z: a.z + (b.z - a.z) * t,
    angle: lerpAngle(a.angle, b.angle, t),
    pitchY: a.pitchY + (b.pitchY - a.pitchY) * t,
    focalLength: a.focalLength + (b.focalLength - a.focalLength) * t,
  };
}
