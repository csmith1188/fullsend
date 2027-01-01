// Light post drawing and lighting helpers shared by the WebGL renderer, the 2D canvas fallback
// and the map editor. Render-only: nothing here affects the simulation, so lamps can be tuned
// freely without touching the compat hash (light-posts.js holds the rules).
//
// A lamp lights the ground through the renderers' headlight spotlight list. A headlight is a
// flat cone from the car; a lamp is a "pool": the ellipse where its beam cone (pitch, half-angle
// = area) meets the ground, with the same falloff and warm light blend as the headlights.

import { createImageLibrary } from './structure-textures.js';

const lightImages = createImageLibrary('assets/lights/');

/** Map editor serves lamp images from another folder URL. */
export function setLightImageBaseUrl(url) {
  lightImages.setBaseUrl(url);
}
export function getLightImageUrl(name) {
  return lightImages.getUrl(name);
}
export function getLightImageVersion() {
  return lightImages.getVersion();
}
export function invalidateLightImage(name) {
  lightImages.invalidate(name);
}
/** { image, loaded, failed, ... }; starts loading on first request. */
export function getLightImage(name) {
  return lightImages.get(name);
}

/** Visual post radius (world units). */
export const LIGHT_POST_VISUAL_RADIUS = 0.5;
/** Gain of a lamp at strength 1 (night headlights run at 1.25). */
export const LAMP_GAIN = 1.1;
/** Longest pool a lamp can throw, world units (an LED light bar reaches 250). */
export const LAMP_MAX_REACH = 260;
/** Beam edges flatter than this are treated as reaching LAMP_MAX_REACH. */
const MIN_GRAZE_DEG = 4;

const DEG = Math.PI / 180;

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/** World width of the lamp head image for a post. */
export function lampHeadSize(post) {
  return clamp(post.height * 0.2, 3, 14);
}

/** Height / width of the lamp head image (clamped so odd uploads stay sensible). */
export function lampHeadAspect(entry) {
  const img = entry && entry.loaded ? entry.image : null;
  const w = img ? img.naturalWidth || img.width : 0;
  const h = img ? img.naturalHeight || img.height : 0;
  if (!w || !h) return 0.6;
  return clamp(h / w, 0.2, 3);
}

/** How far the lamp panel sits in front of the post's centre line (world units). */
const PANEL_FORWARD = 0.6;

/**
 * The lamp image as a flat panel in the world: centred on the top of the post, facing the post
 * heading, tipped down by imagePitch (0 = upright, 90 = facing the ground). Returns
 * { cx, cy, cz, nx, ny, nz, corners } with corners [topLeft, topRight, bottomLeft, bottomRight]
 * ({ x, y, z }) as seen from the front. `out` is reused when given.
 */
export function lampPanelGeometry(post, aspect, out) {
  const g = out || { cx: 0, cy: 0, cz: 0, nx: 0, ny: 0, nz: 0, corners: [{}, {}, {}, {}] };
  const w = lampHeadSize(post);
  const h = w * aspect;
  const fx = Math.cos(post.heading);
  const fy = Math.sin(post.heading);
  const p = (post.imagePitch || 0) * DEG;
  const cp = Math.cos(p);
  const sp = Math.sin(p);
  // Facing tips from the heading down to the ground; the image's up axis tips from up to the heading
  g.nx = fx * cp;
  g.ny = fy * cp;
  g.nz = -sp;
  const vx = fx * sp * h * 0.5;
  const vy = fy * sp * h * 0.5;
  const vz = cp * h * 0.5;
  // Image left-to-right as seen from in front (camera right is (-fy, fx) for a camera facing f)
  const ux = fy * w * 0.5;
  const uy = -fx * w * 0.5;
  g.cx = post.topX + g.nx * PANEL_FORWARD;
  g.cy = post.topY + g.ny * PANEL_FORWARD;
  g.cz = post.topZ;
  const c = g.corners;
  c[0].x = g.cx - ux + vx; c[0].y = g.cy - uy + vy; c[0].z = g.cz + vz;
  c[1].x = g.cx + ux + vx; c[1].y = g.cy + uy + vy; c[1].z = g.cz + vz;
  c[2].x = g.cx - ux - vx; c[2].y = g.cy - uy - vy; c[2].z = g.cz - vz;
  c[3].x = g.cx + ux - vx; c[3].y = g.cy + uy - vy; c[3].z = g.cz - vz;
  return g;
}

/** True when the panel's front (the lit image) faces the point (x, y, z). */
export function lampPanelFacing(g, x, y, z) {
  return (x - g.cx) * g.nx + (y - g.cy) * g.ny + (z - g.cz) * g.nz > 0;
}

/** 0 in dry daylight, 1 at night and in rain or storms (dusk follows the daylight blend that switches headlights on). */
export function lightPostNightLevel(weatherMode) {
  if (!weatherMode) return 0;
  if (weatherMode.id === 'night' || weatherMode.id === 'hell' || weatherMode.isRain) return 1;
  const d = Number.isFinite(weatherMode.daylight) ? weatherMode.daylight : 1;
  return clamp((0.82 - d) / 0.37, 0, 1);
}

/** Light gain of one post for this night level; 0 = lamp off. */
export function lightPostGain(post, nightLevel) {
  if (post && post.lampOff) return 0;
  return LAMP_GAIN * post.lightStrength * (post.nightOnly ? nightLevel : 1);
}

/**
 * Ground footprint of a lamp's beam, assuming flat ground at the post base:
 * { cx, cy, dx, dy, a, b, boundR } — an ellipse centred at (cx, cy) with semi-axis `a` along the
 * aim direction (dx, dy) and `b` across it. Cached on the runtime post.
 */
export function lightPoolGeometry(post) {
  if (post._pool) return post._pool;
  const H = Math.max(1, post.topZ - post.groundZ);
  const p = post.lightPitch;
  const s = post.lightArea;
  const dx = Math.cos(post.lightYaw);
  const dy = Math.sin(post.lightYaw);
  // Distance along the aim (from below the lamp) to the near and far edges of the beam
  const cot = (deg) => Math.cos(deg * DEG) / Math.sin(deg * DEG);
  const near = Math.max(-LAMP_MAX_REACH, H * cot(Math.min(175, p + s)));
  const farAng = p - s;
  const far = Math.min(LAMP_MAX_REACH, farAng > MIN_GRAZE_DEG ? H * cot(farAng) : H * cot(MIN_GRAZE_DEG));
  const a = Math.max(1, (far - near) * 0.5);
  const c = (far + near) * 0.5;
  const b = clamp(Math.hypot(H, c) * Math.tan(s * DEG), 1, LAMP_MAX_REACH * 0.6);
  post._pool = { cx: post.topX + dx * c, cy: post.topY + dy * c, dx, dy, a, b, boundR: Math.max(a, b) };
  return post._pool;
}

/**
 * Spotlight entries for the lamps nearest the camera, in the renderers' headlight format plus
 * isPool. Pool fields: (ox, oy) ellipse centre, (dx, dy) aim, invA2 / invB2 ellipse axes,
 * (lampX, lampY, oz) lamp position, gain.
 */
export function collectLightPostSpots(posts, camera, weatherMode, maxCount) {
  const out = [];
  if (!posts || !posts.length || maxCount <= 0) return out;
  const night = lightPostNightLevel(weatherMode);
  const fx = Math.cos(camera.angle);
  const fy = Math.sin(camera.angle);
  const cands = [];
  for (let i = 0; i < posts.length; i++) {
    const post = posts[i];
    const gain = lightPostGain(post, night);
    if (gain <= 0.01) continue;
    const g = lightPoolGeometry(post);
    const vx = g.cx - camera.x;
    const vy = g.cy - camera.y;
    if (vx * fx + vy * fy < -g.boundR) continue; // whole pool behind the camera
    const gap = Math.hypot(vx, vy) - g.boundR;
    if (gap > 520) continue;
    cands.push({ post, g, gain, gap });
  }
  cands.sort((p, q) => p.gap - q.gap);
  for (let i = 0; i < cands.length && out.length < maxCount; i++) {
    const { post, g, gain } = cands[i];
    out.push({
      isPool: true,
      ox: g.cx,
      oy: g.cy,
      dx: g.dx,
      dy: g.dy,
      lampX: post.topX,
      lampY: post.topY,
      oz: post.topZ,
      minX: g.cx - g.boundR,
      maxX: g.cx + g.boundR,
      minY: g.cy - g.boundR,
      maxY: g.cy + g.boundR,
      maxDistSq: g.boundR * g.boundR,
      invA2: 1 / (g.a * g.a),
      invB2: 1 / (g.b * g.b),
      gain,
      isLed: false,
    });
  }
  return out;
}

/** Ground light from one pool spotlight at (wx, wy). Keep in sync with poolLight() in mode7-webgl.js. */
export function poolLightAt(sp, wx, wy) {
  const vx = wx - sp.ox;
  const vy = wy - sp.oy;
  const along = vx * sp.dx + vy * sp.dy;
  const side = vy * sp.dx - vx * sp.dy;
  const e = along * along * sp.invA2 + side * side * sp.invB2;
  if (e >= 1) return 0;
  const f = 1 - e;
  return f * (0.28 + 0.72 * f) * sp.gain;
}

/** Pool light on a structure surface point with outward normal n (lit only from the lamp's side). */
export function poolStructureLightAt(sp, wx, wy, wz, nx, ny, nz) {
  const base = poolLightAt(sp, wx, wy);
  if (base <= 0) return 0;
  const lx = sp.lampX - wx;
  const ly = sp.lampY - wy;
  const lz = sp.oz - wz;
  const planeDist = nx * lx + ny * ly + nz * lz;
  if (planeDist <= 0) return 0; // lamp is behind this wall / under this roof
  const up = Math.max(0, nz);
  const incidence = Math.min(1, (1.5 * planeDist) / Math.sqrt(lx * lx + ly * ly + lz * lz));
  return base * (incidence * (1 - up) + up) * Math.min(1, planeDist / 1.5);
}
