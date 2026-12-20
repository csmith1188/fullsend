// Flag poles: decorative poles with a waving flag placed on a map (mapDef.flagPoles).
//
// Each pole is a thin collider (one circle the height of the pole) added to
// track.collidableScenery, so physics, AI avoidance and the online server pick it up with
// no extra code paths. The flag itself is cosmetic: the renderers animate it in the wind
// (see flag-render.js), pointing along the pole's heading.
//
// ISOMORPHIC: used by the browser client, Node (server/tools) and the map editor.
// Never reference window / document / Image here.

export const FLAG_POLE_DEFAULTS = Object.freeze({
  image: 'american-flag.png', // file in public/assets/flags/
  angle: 0, // direction the flag flies in degrees (0 = toward +x, 90 = toward +y)
  height: 32, // pole height in world units (a dummy car is 8 tall)
});

/** Headings always snap to this step. */
export const FLAG_POLE_ANGLE_SNAP_DEG = 15;
export const FLAG_POLE_MIN_HEIGHT = 6;
export const FLAG_POLE_MAX_HEIGHT = 160;

/** Collision circle radius at the pole base. */
export const FLAG_POLE_RADIUS = 0.9;
export const FLAG_POLE_SCENERY_TYPE = 'FLAG_POLE';

const IMAGE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,95}\.(png|jpe?g|webp|gif)$/i;

export function isValidFlagImageName(name) {
  return typeof name === 'string' && IMAGE_NAME_RE.test(name) && !name.includes('..');
}

function finiteOr(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

/** Wrap to [0, 360) on the 15° grid. */
export function snapFlagPoleAngle(deg) {
  const s = Math.round(finiteOr(deg, 0) / FLAG_POLE_ANGLE_SNAP_DEG) * FLAG_POLE_ANGLE_SNAP_DEG;
  return ((s % 360) + 360) % 360;
}

export function clampFlagPoleHeight(h) {
  const v = finiteOr(h, FLAG_POLE_DEFAULTS.height);
  return Math.round(Math.max(FLAG_POLE_MIN_HEIGHT, Math.min(FLAG_POLE_MAX_HEIGHT, v)) * 10) / 10;
}

/** Flag length (fly) along the heading for a pole of this height. */
export function flagLengthForHeight(height) {
  return Math.max(4, Math.min(48, height * 0.4));
}

/** Clean one saved/edited entry: { x, y, angle, height, image }. */
export function normalizeFlagPoleDef(def) {
  const d = def && typeof def === 'object' ? def : {};
  return {
    x: Math.round(finiteOr(d.x, 0) * 10) / 10,
    y: Math.round(finiteOr(d.y, 0) * 10) / 10,
    angle: snapFlagPoleAngle(d.angle ?? FLAG_POLE_DEFAULTS.angle),
    height: clampFlagPoleHeight(d.height),
    image: isValidFlagImageName(d.image) ? d.image : FLAG_POLE_DEFAULTS.image,
  };
}

/**
 * Build runtime flag poles. `getGroundZ(x, y)` samples ground (terrain incl. roofs).
 * Each carries its collision circle in `collision`.
 */
export function buildFlagPoles(defs, getGroundZ) {
  if (!Array.isArray(defs)) return [];
  const out = [];
  for (let i = 0; i < defs.length; i++) {
    const def = normalizeFlagPoleDef(defs[i]);
    const heading = (def.angle * Math.PI) / 180;
    const groundZ = finiteOr(getGroundZ(def.x, def.y), 0);
    const pole = {
      id: `flagpole-${i}`,
      index: i,
      x: def.x,
      y: def.y,
      heading,
      height: def.height,
      flagLength: flagLengthForHeight(def.height),
      image: def.image,
      groundZ,
      // Per-pole phase so neighbouring flags do not wave in lockstep
      seed: ((Math.imul(Math.round(def.x * 10), 73856093) ^ Math.imul(Math.round(def.y * 10), 19349663)) >>> 0) % 6283 / 1000,
      collision: [],
    };
    pole.collision.push({
      id: `flagpole-${i}-0`,
      type: FLAG_POLE_SCENERY_TYPE,
      x: def.x,
      y: def.y,
      groundZ,
      radius: FLAG_POLE_RADIUS,
      height: def.height,
      collidable: true,
      inTrackZone: true,
      flagPole: pole,
    });
    out.push(pole);
  }
  return out;
}
