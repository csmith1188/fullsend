// Dummy cars: parked, non-driving vehicles placed on a map (mapDef.dummyCars).
//
// Each one draws as the chosen vehicle's 16-angle sprite and blocks racers with simple
// collision: two circles along its heading (a car-length capsule) added to
// track.collidableScenery, so physics, AI avoidance and the online server pick them up
// with no extra code paths.
//
// ISOMORPHIC: used by the browser client, Node (server/tools) and the map editor.
// Never reference window / document / Image here.

import { VEHICLES } from './config.js';

export const DUMMY_CAR_BODIES = ['suv', 'car', 'cherokee', 'truck', 'minivan'];

// Built lazily: config.js -> physics.js -> this module is an import cycle, so VEHICLES
// is not initialized yet while this module first evaluates.
let vehicleList = null;
let vehicleById = null;

/** Vehicles a dummy car can show: every VEHICLES entry plus Mom's Minivan. */
export function getDummyCarVehicles() {
  if (!vehicleList) {
    vehicleList = [
      ...VEHICLES.map((v) => ({ id: v.id, name: v.name, body: v.body || 'suv', color: v.color.slice() })),
      { id: 'mom_minivan', name: "MOM'S MINIVAN", body: 'minivan', color: [246, 244, 238] },
    ];
    vehicleById = new Map(vehicleList.map((v) => [v.id, v]));
  }
  return vehicleList;
}

function vehicleFor(id) {
  getDummyCarVehicles();
  return vehicleById.get(id) || null;
}

export const DUMMY_CAR_DEFAULTS = Object.freeze({
  vehicle: 'ai_silver',
  angle: 0, // heading in degrees (0 = facing +x, 90 = facing +y)
});

export const DUMMY_CAR_ANGLE_SNAP_DEG = 15;

/** Collision: two circles of this radius at ±DUMMY_CAR_CIRCLE_OFFSET along the heading. */
export const DUMMY_CAR_RADIUS = 4.25;
export const DUMMY_CAR_CIRCLE_OFFSET = 3.0;
/** Height of the roof above ground; airborne racers above this clear the car. */
export const DUMMY_CAR_HEIGHT = 8;
export const DUMMY_CAR_SCENERY_TYPE = 'DUMMY_CAR';

function finiteOr(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function normalizeColor(c) {
  if (typeof c === 'string') {
    const m = /^#?([0-9a-f]{6})$/i.exec(c.trim());
    if (!m) return null;
    const n = parseInt(m[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  if (Array.isArray(c) && c.length >= 3) {
    const out = c.slice(0, 3).map((v) => Math.max(0, Math.min(255, Math.round(Number(v)))));
    return out.every((v) => Number.isFinite(v)) ? out : null;
  }
  return null;
}

export function dummyColorToHex(rgb) {
  if (!rgb) return '#ffffff';
  return `#${rgb.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

export function snapDummyCarAngle(deg, step = DUMMY_CAR_ANGLE_SNAP_DEG) {
  const s = Math.round(deg / step) * step;
  return ((s % 360) + 360) % 360;
}

/** Clean one saved/edited entry: { x, y, angle, vehicle, color? }. */
export function normalizeDummyCarDef(def) {
  const d = def && typeof def === 'object' ? def : {};
  const vehicle = vehicleFor(d.vehicle) ? d.vehicle : DUMMY_CAR_DEFAULTS.vehicle;
  const out = {
    x: Math.round(finiteOr(d.x, 0) * 10) / 10,
    y: Math.round(finiteOr(d.y, 0) * 10) / 10,
    angle: ((Math.round(finiteOr(d.angle, DUMMY_CAR_DEFAULTS.angle) * 10) / 10) % 360 + 360) % 360,
    vehicle,
  };
  const color = normalizeColor(d.color);
  if (color) out.color = color;
  return out;
}

/** The body sprite + paint a dummy car uses. */
export function resolveDummyCarLook(def) {
  const v = vehicleFor(def && def.vehicle) || vehicleFor(DUMMY_CAR_DEFAULTS.vehicle);
  const color = normalizeColor(def && def.color) || v.color.slice();
  return { body: v.body, color, name: v.name, vehicleId: v.id };
}

/** World positions of the two collision circle centers. */
export function dummyCarCircles(car) {
  const h = car.heading;
  const ox = Math.cos(h) * DUMMY_CAR_CIRCLE_OFFSET;
  const oy = Math.sin(h) * DUMMY_CAR_CIRCLE_OFFSET;
  return [
    { x: car.x + ox, y: car.y + oy },
    { x: car.x - ox, y: car.y - oy },
  ];
}

/**
 * Build runtime dummy cars. `getGroundZ(x, y)` samples ground (terrain incl. roofs).
 * Returns objects shaped like parked racers so the billboard renderers can draw them
 * through the same sprite path (exploded/boost/bounce fields stay falsy).
 */
export function buildDummyCars(defs, getGroundZ) {
  if (!Array.isArray(defs)) return [];
  const out = [];
  for (let i = 0; i < defs.length; i++) {
    const def = normalizeDummyCarDef(defs[i]);
    const look = resolveDummyCarLook(def);
    const heading = (def.angle * Math.PI) / 180;
    const car = {
      id: `dummy-${i}`,
      isDummy: true,
      index: i,
      x: def.x,
      y: def.y,
      heading,
      body: look.body,
      color: look.color,
      // Sprite-sheet cache key: one tinted sheet per body + paint
      vehicleId: `dummy:${look.body}:${look.color.join(',')}`,
      groundZ: 0,
      z: 0,
      exploded: false,
      collision: [],
    };
    // Sit on the highest ground under the car so it never sinks into a slope
    let ground = -Infinity;
    for (const c of dummyCarCircles(car)) ground = Math.max(ground, finiteOr(getGroundZ(c.x, c.y), 0));
    ground = Math.max(ground, finiteOr(getGroundZ(car.x, car.y), 0));
    car.groundZ = ground;
    car.z = ground;
    car.collision = dummyCarCircles(car).map((c, k) => ({
      id: `dummy-${i}-${k}`,
      type: DUMMY_CAR_SCENERY_TYPE,
      x: c.x,
      y: c.y,
      groundZ: ground,
      radius: DUMMY_CAR_RADIUS,
      height: DUMMY_CAR_HEIGHT,
      collidable: true,
      inTrackZone: true,
      dummyCar: car,
    }));
    out.push(car);
  }
  return out;
}
