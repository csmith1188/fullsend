// Placeable 4-sided structures (rectangular footprint, four right angles) with
// textured walls + an adjustable ridge/peak roof.
//
// ISOMORPHIC: imported by the browser renderers, the map editor, Track (client + server
// physics) and tools/*.mjs. Never reference window/document/Image here.
//
// Map data (mapDef.structures[]):
//   {
//     x, y,            // footprint center in world pixels
//     width, depth,    // footprint size along the local width axis / depth axis
//     angle,           // degrees, clockwise on the map (y-down). Editor snaps to 15°.
//     height,          // wall (eave) height above the structure's base
//     peakHeight,      // extra roof height at the ridge above the eaves (0 = flat roof)
//     ridgePos,        // 0..1 peak line position across the depth (0.5 = centered; 0/1 = shed roof:
//                      //   the wall on that side extends all the way up to the peak)
//                      // The peak line always runs parallel to the width sides (rotate to change it).
//                      // Legacy ridgeAxis: 'depth' is converted by normalizeStructureDef().
//     wallTexture,     // image file in public/assets/structures/ (all walls)
//     roofTexture,     // image file in public/assets/structures/ (falls back to wallTexture)
//     walls,           // optional per-wall overrides { front|back|left|right: { texture, fit } }
//     texScale,        // world units covered by one texture tile
//     foundationHeight,  // block under the walls, measured up from the base (0 = none)
//     foundationTexture, // image file in public/assets/structures/ (always tiled)
//   }
//
// The base of every structure is the LOWEST terrain point under its footprint, so the
// foundation (or the walls, without one) always reaches into the ground: there is never a
// gap to see or drive underneath.

export const STRUCTURE_ANGLE_SNAP_DEG = 15;

export const STRUCTURE_DEFAULTS = Object.freeze({
  width: 48,
  depth: 36,
  angle: 0,
  height: 18,
  peakHeight: 10,
  ridgeAxis: 'width',
  ridgePos: 0.5,
  wallTexture: 'brick.png',
  roofTexture: 'shingles.png',
  texScale: 24,
  foundationHeight: 0,
  foundationTexture: 'concrete.png',
});

export const STRUCTURE_LIMITS = Object.freeze({
  width: [6, 600],
  depth: [6, 600],
  height: [2, 200],
  peakHeight: [0, 160],
  ridgePos: [0, 1],
  texScale: [2, 256],
  foundationHeight: [0, 80],
});

// Collision tuning shared by physics + AI
export const STRUCTURE_STEP_TOLERANCE = 0.5; // same as barrier walls: below roof - 0.5 => blocked
export const STRUCTURE_RACER_MARGIN = 3.5;   // racer body half-size added around footprints

const TEXTURE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,95}\.(png|jpe?g|webp|gif)$/i;

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function finiteOr(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export function isValidStructureTextureName(name) {
  return typeof name === 'string' && TEXTURE_NAME_RE.test(name) && !name.includes('..');
}

/** Wrap to [0, 360) and optionally snap to the nearest `step` degrees. */
export function snapStructureAngle(deg, step = STRUCTURE_ANGLE_SNAP_DEG) {
  let a = finiteOr(deg, 0);
  if (step > 0) a = Math.round(a / step) * step;
  a = ((a % 360) + 360) % 360;
  return Math.round(a * 1000) / 1000;
}

/**
 * Wall sides in the structure's local frame:
 *   front = -depth side (the editor's rotation-handle side), back = +depth side,
 *   left / right = the +width / -width ends, as seen standing outside facing the front wall.
 */
export const STRUCTURE_SIDES = Object.freeze(['front', 'back', 'left', 'right']);
export const STRUCTURE_MESH_SLOTS = Object.freeze(['front', 'back', 'left', 'right', 'roof', 'foundation']);

/**
 * Per-wall overrides: { front: { texture?: 'file.png', fit?: true }, ... }.
 * `fit` stretches one copy of the image across the whole wall (facades, signs) instead of tiling.
 */
export function normalizeStructureWalls(walls) {
  const out = {};
  if (!walls || typeof walls !== 'object') return out;
  for (const side of STRUCTURE_SIDES) {
    const w = walls[side];
    if (!w) continue;
    const tex = typeof w === 'string' ? w : w.texture;
    const fit = typeof w === 'object' && w.fit === true;
    const entry = {};
    if (isValidStructureTextureName(tex)) entry.texture = tex;
    if (fit) entry.fit = true;
    if (entry.texture || entry.fit) out[side] = entry;
  }
  return out;
}

/** Ready-made looks for the editor's Preset picker. */
export const STRUCTURE_PRESETS = Object.freeze({
  'cedar-valley-garage': Object.freeze({
    label: 'Cedar Valley Garage',
    width: 72,
    depth: 48,
    height: 27,
    peakHeight: 12,
    ridgePos: 0.5,
    wallTexture: 'cvg-siding.png',
    roofTexture: 'cvg-roof.png',
    texScale: 24,
    walls: Object.freeze({
      front: Object.freeze({ texture: 'cvg-front.png', fit: true }),
      left: Object.freeze({ texture: 'cvg-side-windows.png' }),
      right: Object.freeze({ texture: 'cvg-side-windows.png' }),
    }),
  }),
  // Single-slope seating: the low front faces the track, the roof is the crowd
  'stadium-bleachers': Object.freeze({
    label: 'Stadium Bleachers',
    width: 240,
    depth: 84,
    height: 20,
    peakHeight: 40,
    ridgePos: 1,
    wallTexture: 'bleachers-back.png',
    roofTexture: 'bleachers-crowd.png',
    texScale: 40,
    walls: Object.freeze({
      front: Object.freeze({ texture: 'bleachers-front.png', fit: true }),
      back: Object.freeze({ texture: 'bleachers-back.png', fit: true }),
      left: Object.freeze({ texture: 'bleachers-left.png', fit: true }),
      right: Object.freeze({ texture: 'bleachers-right.png', fit: true }),
    }),
  }),
  'home-ranch': Object.freeze({
    label: 'Cream Siding Ranch Home',
    width: 112,
    depth: 72,
    height: 36,
    peakHeight: 18,
    ridgePos: 0.5,
    wallTexture: 'home-ranch-end.png',
    roofTexture: 'shingles.png',
    texScale: 24,
    walls: Object.freeze({
      front: Object.freeze({ texture: 'home-ranch-front.png', fit: true }),
      back: Object.freeze({ texture: 'home-ranch-back.png', fit: true }),
      left: Object.freeze({ texture: 'home-ranch-end.png', fit: true }),
      right: Object.freeze({ texture: 'home-ranch-end.png', fit: true }),
    }),
  }),
  'home-brick': Object.freeze({
    label: 'Two-Story Brick Home',
    width: 108,
    depth: 78,
    height: 60,
    peakHeight: 18,
    ridgePos: 0.5,
    wallTexture: 'home-brick-end.png',
    roofTexture: 'shingles.png',
    texScale: 24,
    walls: Object.freeze({
      front: Object.freeze({ texture: 'home-brick-front.png', fit: true }),
      back: Object.freeze({ texture: 'home-brick-back.png', fit: true }),
      left: Object.freeze({ texture: 'home-brick-end.png', fit: true }),
      right: Object.freeze({ texture: 'home-brick-end.png', fit: true }),
    }),
  }),
  'trailer-tan': Object.freeze({
    label: 'Tan Mobile Home',
    width: 136,
    depth: 44,
    height: 34,
    peakHeight: 7,
    ridgePos: 0.5,
    wallTexture: 'trailer-tan-end.png',
    roofTexture: 'corrugated-metal.png',
    texScale: 24,
    walls: Object.freeze({
      front: Object.freeze({ texture: 'trailer-tan-front.png', fit: true }),
      back: Object.freeze({ texture: 'trailer-tan-back.png', fit: true }),
      left: Object.freeze({ texture: 'trailer-tan-end.png', fit: true }),
      right: Object.freeze({ texture: 'trailer-tan-end.png', fit: true }),
    }),
  }),
  'trailer-blue': Object.freeze({
    label: 'Blue Mobile Home',
    width: 136,
    depth: 44,
    height: 34,
    peakHeight: 7,
    ridgePos: 0.5,
    wallTexture: 'trailer-blue-end.png',
    roofTexture: 'shingles.png',
    texScale: 24,
    walls: Object.freeze({
      front: Object.freeze({ texture: 'trailer-blue-front.png', fit: true }),
      back: Object.freeze({ texture: 'trailer-blue-back.png', fit: true }),
      left: Object.freeze({ texture: 'trailer-blue-end.png', fit: true }),
      right: Object.freeze({ texture: 'trailer-blue-end.png', fit: true }),
    }),
  }),
  'autoparts-store': Object.freeze({
    label: 'Auto Parts Store',
    width: 150,
    depth: 80,
    height: 45,
    peakHeight: 0,
    ridgePos: 0.5,
    wallTexture: 'autoparts-end.png',
    roofTexture: 'tar-roof.png',
    texScale: 24,
    walls: Object.freeze({
      front: Object.freeze({ texture: 'autoparts-front.png', fit: true }),
      back: Object.freeze({ texture: 'autoparts-back.png', fit: true }),
      left: Object.freeze({ texture: 'autoparts-end.png', fit: true }),
      right: Object.freeze({ texture: 'autoparts-end.png', fit: true }),
    }),
  }),
  'offroad-park-office': Object.freeze({
    label: 'Off-Road Park Office',
    width: 104,
    depth: 64,
    height: 38,
    peakHeight: 14,
    ridgePos: 0.5,
    wallTexture: 'offroad-office-end.png',
    roofTexture: 'cvg-roof.png',
    texScale: 24,
    walls: Object.freeze({
      front: Object.freeze({ texture: 'offroad-office-front.png', fit: true }),
      back: Object.freeze({ texture: 'offroad-office-back.png', fit: true }),
      left: Object.freeze({ texture: 'offroad-office-end.png', fit: true }),
      right: Object.freeze({ texture: 'offroad-office-end.png', fit: true }),
    }),
  }),
});

/** Clean + clamp a structure definition (used by editor, save serializers and Track). */
export function normalizeStructureDef(def = {}) {
  const D = STRUCTURE_DEFAULTS;
  const L = STRUCTURE_LIMITS;
  const wallTexture = isValidStructureTextureName(def.wallTexture) ? def.wallTexture : D.wallTexture;
  const roofTexture = isValidStructureTextureName(def.roofTexture) ? def.roofTexture : wallTexture;
  let width = clamp(finiteOr(def.width, D.width), L.width[0], L.width[1]);
  let depth = clamp(finiteOr(def.depth, D.depth), L.depth[0], L.depth[1]);
  let angle = finiteOr(def.angle, 0);
  let ridgePos = clamp(finiteOr(def.ridgePos, D.ridgePos), L.ridgePos[0], L.ridgePos[1]);
  // Canonical form: the peak line always runs parallel to the width sides. A legacy
  // 'depth' ridge is the same building rotated 90° (width/depth swapped, offset mirrored).
  if (def.ridgeAxis === 'depth') {
    [width, depth] = [depth, width];
    angle += 90;
    ridgePos = 1 - ridgePos;
  }
  return {
    x: finiteOr(def.x, 0),
    y: finiteOr(def.y, 0),
    width,
    depth,
    angle: snapStructureAngle(angle, 0),
    height: clamp(finiteOr(def.height, D.height), L.height[0], L.height[1]),
    peakHeight: clamp(finiteOr(def.peakHeight, D.peakHeight), L.peakHeight[0], L.peakHeight[1]),
    ridgeAxis: 'width',
    ridgePos,
    wallTexture,
    roofTexture,
    walls: normalizeStructureWalls(def.walls),
    texScale: clamp(finiteOr(def.texScale, D.texScale), L.texScale[0], L.texScale[1]),
    foundationHeight: clamp(
      finiteOr(def.foundationHeight, D.foundationHeight),
      L.foundationHeight[0],
      L.foundationHeight[1]
    ),
    foundationTexture: isValidStructureTextureName(def.foundationTexture)
      ? def.foundationTexture
      : D.foundationTexture,
  };
}

/** Local frame of a (normalized) structure: width axis A, depth axis B, half extents. */
export function structureFrame(def) {
  const rad = (finiteOr(def.angle, 0) * Math.PI) / 180;
  const ax = Math.cos(rad);
  const ay = Math.sin(rad);
  return {
    cx: def.x,
    cy: def.y,
    ax,
    ay,
    bx: -ay,
    by: ax,
    hw: def.width * 0.5,
    hd: def.depth * 0.5,
  };
}

/** World -> local (u along width axis, v along depth axis). */
export function structureToLocal(frame, x, y) {
  const dx = x - frame.cx;
  const dy = y - frame.cy;
  return { u: dx * frame.ax + dy * frame.ay, v: dx * frame.bx + dy * frame.by };
}

/** Local -> world. */
export function structureToWorld(frame, u, v) {
  return {
    x: frame.cx + frame.ax * u + frame.bx * v,
    y: frame.cy + frame.ay * u + frame.by * v,
  };
}

/** Footprint corners in world space, ordered (-u,-v), (+u,-v), (+u,+v), (-u,+v). */
export function structureCorners(def) {
  const f = structureFrame(def);
  return [
    structureToWorld(f, -f.hw, -f.hd),
    structureToWorld(f, f.hw, -f.hd),
    structureToWorld(f, f.hw, f.hd),
    structureToWorld(f, -f.hw, f.hd),
  ];
}

/** World-space endpoints of the roof ridge line (for editor overlays). */
export function structureRidgeLine(def) {
  const f = structureFrame(def);
  const pos = clamp(finiteOr(def.ridgePos, 0.5), 0, 1);
  if (def.ridgeAxis === 'depth') {
    const u = (pos - 0.5) * def.width;
    return [structureToWorld(f, u, -f.hd), structureToWorld(f, u, f.hd)];
  }
  const v = (pos - 0.5) * def.depth;
  return [structureToWorld(f, -f.hw, v), structureToWorld(f, f.hw, v)];
}

/**
 * Lowest + highest terrain elevation under the footprint.
 * `sampleTerrain(x, y)` must return raw terrain height (no structures).
 */
export function measureStructureGround(def, sampleTerrain, step = 2) {
  const f = structureFrame(def);
  const nu = Math.max(1, Math.ceil(def.width / step));
  const nv = Math.max(1, Math.ceil(def.depth / step));
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let j = 0; j <= nv; j++) {
    const v = -f.hd + (def.depth * j) / nv;
    for (let i = 0; i <= nu; i++) {
      const u = -f.hw + (def.width * i) / nu;
      const p = structureToWorld(f, u, v);
      const h = sampleTerrain(p.x, p.y);
      if (h < minZ) minZ = h;
      if (h > maxZ) maxZ = h;
    }
  }
  if (!Number.isFinite(minZ)) minZ = 0;
  if (!Number.isFinite(maxZ)) maxZ = minZ;
  return { minZ, maxZ };
}

/**
 * Build a runtime structure: normalized def + frame + ground-seated elevations + AABB.
 * baseZ  = lowest ground point under the footprint (the foundation, or the walls, extend down to it)
 * floorZ = baseZ + foundationHeight (top of the foundation, where the walls start)
 * eaveZ  = floorZ + height, but never below the highest ground point (so terrain can't poke through)
 * ridgeZ = eaveZ + peakHeight
 */
export function buildStructure(def, sampleTerrain, index = 0) {
  const s = normalizeStructureDef(def);
  const frame = structureFrame(s);
  const ground = sampleTerrain ? measureStructureGround(s, sampleTerrain) : { minZ: 0, maxZ: 0 };
  const baseZ = ground.minZ - 0.35;
  const floorZ = baseZ + s.foundationHeight;
  const eaveZ = Math.max(floorZ + s.height, ground.maxZ + 1.0);
  const ridgeZ = eaveZ + s.peakHeight;
  const corners = structureCorners(s);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const c of corners) {
    if (c.x < minX) minX = c.x;
    if (c.y < minY) minY = c.y;
    if (c.x > maxX) maxX = c.x;
    if (c.y > maxY) maxY = c.y;
  }
  return {
    ...s,
    index,
    ...frame,
    baseZ,
    floorZ,
    groundMinZ: ground.minZ,
    groundMaxZ: ground.maxZ,
    eaveZ,
    ridgeZ,
    corners,
    minX,
    minY,
    maxX,
    maxY,
  };
}

function ridgeAcross(s) {
  // "across" = coordinate perpendicular to the ridge line, hc = its half extent, r = ridge offset
  if (s.ridgeAxis === 'depth') {
    return { hc: s.hw, r: (s.ridgePos - 0.5) * s.width };
  }
  return { hc: s.hd, r: (s.ridgePos - 0.5) * s.depth };
}

/** Roof profile 0..1 at across-coordinate c (1 = on the ridge). */
function roofProfile(c, hc, r) {
  if (c <= r) {
    const span = r + hc;
    return span < 1e-4 ? 1 : clamp((c + hc) / span, 0, 1);
  }
  const span = hc - r;
  return span < 1e-4 ? 1 : clamp((hc - c) / span, 0, 1);
}

/** Roof top elevation at local (u, v) — clamps (u, v) into the footprint. */
export function structureRoofZLocal(s, u, v) {
  const { hc, r } = ridgeAcross(s);
  const c = s.ridgeAxis === 'depth' ? clamp(u, -s.hw, s.hw) : clamp(v, -s.hd, s.hd);
  return s.eaveZ + s.peakHeight * roofProfile(c, hc, r);
}

/**
 * Roof elevation at world (x, y) if inside the footprint grown by `margin`, else -Infinity.
 */
export function structureTopAt(s, x, y, margin = 0) {
  if (x < s.minX - margin || x > s.maxX + margin || y < s.minY - margin || y > s.maxY + margin) {
    return -Infinity;
  }
  const dx = x - s.cx;
  const dy = y - s.cy;
  const u = dx * s.ax + dy * s.ay;
  const v = dx * s.bx + dy * s.by;
  if (u < -s.hw - margin || u > s.hw + margin || v < -s.hd - margin || v > s.hd + margin) {
    return -Infinity;
  }
  return structureRoofZLocal(s, u, v);
}

/**
 * Outward push for a point that penetrated the footprint (grown by `margin`).
 * Returns the side normal (world) and the corrected position just outside that side.
 * `fromX/fromY` (previous position) picks the side that was crossed.
 */
export function structurePushOut(s, x, y, fromX, fromY, margin = 0) {
  const lp = structureToLocal(s, fromX, fromY);
  const ln = structureToLocal(s, x, y);
  const ew = s.hw + margin;
  const ed = s.hd + margin;
  // Penetration depth from each axis' nearest side, measured at the previous position
  // (falls back to the new position if the previous one was already inside).
  const refU = Math.abs(lp.u) >= ew || Math.abs(lp.v) >= ed ? lp : ln;
  const penU = ew - Math.abs(refU.u);
  const penV = ed - Math.abs(refU.v);
  let nu = 0;
  let nv = 0;
  let u = ln.u;
  let v = ln.v;
  if (penU < penV) {
    nu = refU.u >= 0 ? 1 : -1;
    u = nu * (ew + 0.35);
  } else {
    nv = refU.v >= 0 ? 1 : -1;
    v = nv * (ed + 0.35);
  }
  const p = structureToWorld(s, u, v);
  return {
    nx: s.ax * nu + s.bx * nv,
    ny: s.ay * nu + s.by * nv,
    x: p.x,
    y: p.y,
  };
}

// ---------------------------------------------------------------------------
// Mesh generation
// Vertex layout (8 floats): x, y, z(height), u, v (texture, world-scaled), nx, ny, nz (outward)
// ---------------------------------------------------------------------------
export const STRUCTURE_VERTEX_FLOATS = 8;

function pushTri(out, a, b, c, n) {
  out.push(
    a[0], a[1], a[2], a[3], a[4], n[0], n[1], n[2],
    b[0], b[1], b[2], b[3], b[4], n[0], n[1], n[2],
    c[0], c[1], c[2], c[3], c[4], n[0], n[1], n[2]
  );
}

function pushFan(out, verts, n) {
  for (let i = 1; i < verts.length - 1; i++) {
    pushTri(out, verts[0], verts[i], verts[i + 1], n);
  }
}


/**
 * Triangle soup for one runtime structure, split by texture slot
 * (front, back, left, right, roof, foundation — see STRUCTURE_MESH_SLOTS).
 * The foundation is a tiled block from baseZ (lowest ground point) up to floorZ; the walls run
 * from floorZ up to the roof profile. The left/right ends are gables (pentagons) because the
 * peak line runs parallel to the width sides.
 * Tiled walls use world-scaled UVs anchored at the base; `fit` walls map one image across the
 * whole wall (u 0..1 left->right as seen from outside, v 0 at the wall's highest point, 1 at the floor).
 */
export function buildStructureMesh(s) {
  const out = { front: [], back: [], left: [], right: [], roof: [], foundation: [] };
  const scale = s.texScale || STRUCTURE_DEFAULTS.texScale;
  const inv = 1 / scale;
  const { hc, r } = ridgeAcross(s); // across = local v, hc = half depth
  const hw = s.hw;
  const topAt = (v) => s.eaveZ + s.peakHeight * roofProfile(v, hc, r);
  const world = (u, v) => structureToWorld(s, u, v);
  const outward = (lu, lv) => [s.ax * lu + s.bx * lv, s.ay * lu + s.by * lv, 0];
  const ground = s.baseZ;
  const base = Number.isFinite(s.floorZ) ? s.floorZ : ground;
  const walls = s.walls || {};

  if (base > ground + 1e-4) {
    const corners = [
      { u: hw, v: -hc, n: outward(0, -1) },
      { u: -hw, v: -hc, n: outward(-1, 0) },
      { u: -hw, v: hc, n: outward(0, 1) },
      { u: hw, v: hc, n: outward(1, 0) },
    ];
    let along = 0;
    for (let i = 0; i < 4; i++) {
      const a = corners[i];
      const b = corners[(i + 1) % 4];
      const len = Math.hypot(b.u - a.u, b.v - a.v);
      const wa = world(a.u, a.v);
      const wb = world(b.u, b.v);
      const u0 = along * inv;
      const u1 = (along + len) * inv;
      const vTop = -(base - ground) * inv;
      pushFan(out.foundation, [
        [wa.x, wa.y, ground, u0, 0],
        [wb.x, wb.y, ground, u1, 0],
        [wb.x, wb.y, base, u1, vTop],
        [wa.x, wa.y, base, u0, vTop],
      ], a.n);
      along += len;
    }
  }

  // Depth-profile breakpoints from front (-hc) to back (+hc), dedupe a ridge on an edge
  const profile = [-hc];
  if (r > -hc + 1e-3 && r < hc - 1e-3) profile.push(r);
  profile.push(hc);

  /**
   * One wall from its outside-left end to its outside-right end.
   * `pts` = [{ u, v }, ...] along the bottom edge, left -> right, including any ridge crossing.
   */
  const addWall = (side, pts, normal) => {
    const fit = Boolean(walls[side] && walls[side].fit);
    const dist = [0];
    for (let i = 1; i < pts.length; i++) {
      dist.push(dist[i - 1] + Math.hypot(pts[i].u - pts[i - 1].u, pts[i].v - pts[i - 1].v));
    }
    const len = dist[dist.length - 1] || 1;
    const tops = pts.map((p) => topAt(p.v));
    const topRef = Math.max(...tops);
    const span = Math.max(1e-4, topRef - base);
    const tu = (i) => (fit ? dist[i] / len : dist[i] * inv);
    const tv = (z) => (fit ? (topRef - z) / span : -(z - base) * inv);
    const last = pts.length - 1;
    const wl = world(pts[0].u, pts[0].v);
    const wr = world(pts[last].u, pts[last].v);
    const poly = [
      [wl.x, wl.y, base, tu(0), tv(base)],
      [wr.x, wr.y, base, tu(last), tv(base)],
    ];
    for (let i = last; i >= 0; i--) {
      const p = world(pts[i].u, pts[i].v);
      poly.push([p.x, p.y, tops[i], tu(i), tv(tops[i])]);
    }
    pushFan(out[side], poly, normal);
  };

  // Seen from outside: front faces -v (its left is +u), back faces +v (left is -u),
  // left end faces +u (its left is +v), right end faces -u (its left is -v).
  addWall('front', [{ u: hw, v: -hc }, { u: -hw, v: -hc }], outward(0, -1));
  addWall('back', [{ u: -hw, v: hc }, { u: hw, v: hc }], outward(0, 1));
  addWall('left', profile.slice().reverse().map((v) => ({ u: hw, v })), outward(1, 0));
  addWall('right', profile.map((v) => ({ u: -hw, v })), outward(-1, 0));

  // Roof slopes: one quad per profile segment, texture v runs ridge -> eave
  for (let i = 0; i < profile.length - 1; i++) {
    const c0 = profile[i];
    const c1 = profile[i + 1];
    const z0 = topAt(c0);
    const z1 = topAt(c1);
    const dc = c1 - c0;
    const dz = z1 - z0;
    const slopeLen = Math.hypot(dc, dz);
    if (slopeLen < 1e-4) continue;
    let nc = -dz / slopeLen;
    let nz = dc / slopeLen;
    if (nz < 0) {
      nc = -nc;
      nz = -nz;
    }
    const nLocal = outward(0, nc);
    const n = [nLocal[0], nLocal[1], nz];
    const highIsC1 = z1 >= z0;
    const v0 = (highIsC1 ? slopeLen : 0) * inv;
    const v1 = (highIsC1 ? 0 : slopeLen) * inv;
    const q00 = world(-hw, c0);
    const q01 = world(hw, c0);
    const q11 = world(hw, c1);
    const q10 = world(-hw, c1);
    const len = hw * 2 * inv;
    pushFan(out.roof, [
      [q00.x, q00.y, z0, 0, v0],
      [q10.x, q10.y, z1, 0, v1],
      [q11.x, q11.y, z1, len, v1],
      [q01.x, q01.y, z0, len, v0],
    ], n);
  }

  return out;
}

/** Resolved texture file for a mesh slot ('front' | 'back' | 'left' | 'right' | 'roof' | 'foundation'). */
export function structureTextureFor(s, slot) {
  if (slot === 'roof') return s.roofTexture || s.wallTexture || STRUCTURE_DEFAULTS.roofTexture;
  if (slot === 'foundation') return s.foundationTexture || STRUCTURE_DEFAULTS.foundationTexture;
  const w = s.walls && s.walls[slot];
  return (w && w.texture) || s.wallTexture || STRUCTURE_DEFAULTS.wallTexture;
}
