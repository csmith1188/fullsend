// Light posts: lamp posts placed on a map (mapDef.lightPosts).
//
// Each post is a vertical thin collider (one circle at the base, the post's height) added to
// track.collidableScenery, so physics, AI avoidance and the online server pick it up with no
// extra code paths. The lamp image (a flat panel on top of the post, facing the post heading and
// tipped down by imagePitch) and the pool of light it casts are cosmetic (see
// light-post-render.js); they light the ground through the renderers' headlight path.
//
// ISOMORPHIC: used by the browser client, Node (server/tools) and the map editor.
// Never reference window / document / Image here.

export const LIGHT_POST_DEFAULTS = Object.freeze({
  image: 'street-lamp.png', // file in public/assets/lights/, centred on the top of the post
  angle: 0, // post heading in degrees (0 = toward +x, 90 = toward +y); the lamp image faces this way
  imagePitch: 0, // lamp image pitch: 0 = upright panel facing the heading, 90 = facing the ground
  height: 36, // post length in world units (a dummy car is 8 tall)
  lightAngle: 0, // lamp yaw relative to the post heading, degrees
  lightPitch: 70, // lamp aim below the horizon, degrees (90 = straight down)
  lightArea: 40, // beam half-angle in degrees: wider = bigger pool of light
  lightStrength: 1, // brightness multiplier
  nightOnly: true, // lit only at night; false = always lit
});

/** Post headings always snap to this step. */
export const LIGHT_POST_ANGLE_SNAP_DEG = 15;
export const LIGHT_POST_MIN_HEIGHT = 6;
export const LIGHT_POST_MAX_HEIGHT = 160;
export const LIGHT_POST_MAX_IMAGE_PITCH = 90;
export const LIGHT_POST_MIN_AREA = 5;
export const LIGHT_POST_MAX_AREA = 80;
export const LIGHT_POST_MAX_STRENGTH = 3;

/** Collision circle radius at the post base. */
export const LIGHT_POST_RADIUS = 1.0;
export const LIGHT_POST_SCENERY_TYPE = 'LIGHT_POST';

const IMAGE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,95}\.(png|jpe?g|webp|gif)$/i;

export function isValidLightImageName(name) {
  return typeof name === 'string' && IMAGE_NAME_RE.test(name) && !name.includes('..');
}

function finiteOr(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function clampRound(v, lo, hi, fallback, step = 1) {
  const n = Math.max(lo, Math.min(hi, finiteOr(v, fallback)));
  const inv = 1 / step;
  return Math.round(n * inv) / inv;
}

/** Wrap to [0, 360) on the 15° grid. */
export function snapLightPostAngle(deg) {
  const s = Math.round(finiteOr(deg, 0) / LIGHT_POST_ANGLE_SNAP_DEG) * LIGHT_POST_ANGLE_SNAP_DEG;
  return ((s % 360) + 360) % 360;
}

/** Wrap a relative lamp yaw to (-180, 180], whole degrees. */
export function wrapLightAngle(deg) {
  const d = Math.round(finiteOr(deg, 0));
  const w = ((d % 360) + 360) % 360;
  return w > 180 ? w - 360 : w;
}

/** Clean one saved/edited entry. */
export function normalizeLightPostDef(def) {
  const d = def && typeof def === 'object' ? def : {};
  const D = LIGHT_POST_DEFAULTS;
  return {
    x: Math.round(finiteOr(d.x, 0) * 10) / 10,
    y: Math.round(finiteOr(d.y, 0) * 10) / 10,
    angle: snapLightPostAngle(d.angle ?? D.angle),
    imagePitch: clampRound(d.imagePitch, 0, LIGHT_POST_MAX_IMAGE_PITCH, D.imagePitch),
    height: clampRound(d.height, LIGHT_POST_MIN_HEIGHT, LIGHT_POST_MAX_HEIGHT, D.height, 0.1),
    image: isValidLightImageName(d.image) ? d.image : D.image,
    lightAngle: wrapLightAngle(d.lightAngle ?? D.lightAngle),
    lightPitch: clampRound(d.lightPitch, 0, 90, D.lightPitch),
    lightArea: clampRound(d.lightArea, LIGHT_POST_MIN_AREA, LIGHT_POST_MAX_AREA, D.lightArea),
    lightStrength: clampRound(d.lightStrength, 0, LIGHT_POST_MAX_STRENGTH, D.lightStrength, 0.05),
    nightOnly: d.nightOnly === undefined ? D.nightOnly : Boolean(d.nightOnly),
  };
}

/**
 * Build runtime light posts. `getGroundZ(x, y)` samples ground (terrain incl. roofs).
 * Each carries its collision circle in `collision`.
 */
export function buildLightPosts(defs, getGroundZ) {
  if (!Array.isArray(defs)) return [];
  const out = [];
  for (let i = 0; i < defs.length; i++) {
    const def = normalizeLightPostDef(defs[i]);
    const groundZ = finiteOr(getGroundZ(def.x, def.y), 0);
    const post = {
      id: `lightpost-${i}`,
      index: i,
      x: def.x,
      y: def.y,
      groundZ,
      heading: (def.angle * Math.PI) / 180,
      imagePitch: def.imagePitch,
      height: def.height,
      topX: def.x,
      topY: def.y,
      topZ: groundZ + def.height,
      image: def.image,
      lightYaw: ((def.angle + def.lightAngle) * Math.PI) / 180,
      lightPitch: def.lightPitch,
      lightArea: def.lightArea,
      lightStrength: def.lightStrength,
      nightOnly: def.nightOnly,
      collision: [],
    };
    post.collision.push({
      id: `lightpost-${i}-0`,
      type: LIGHT_POST_SCENERY_TYPE,
      x: def.x,
      y: def.y,
      groundZ,
      radius: LIGHT_POST_RADIUS,
      height: def.height,
      collidable: true,
      inTrackZone: true,
      lightPost: post,
    });
    out.push(post);
  }
  return out;
}
