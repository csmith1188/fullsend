// Pit strip markers, structures and props drawn into the top-down map preview (`*-preview.png`): roofs with their
// textures, dummy cars in their paint, flag poles and light posts. No editor handles or outlines.
// Sound emitters are left out (nothing to see in game), and so are lamp pools (previews are daytime).

import { normalizeStructureDef, structureFrame, structureCorners, structureTextureFor } from '/shared/structures.js';
import { getStructureTexture } from '/shared/structure-textures.js';
import {
  DUMMY_CAR_RADIUS,
  DUMMY_CAR_CIRCLE_OFFSET,
  normalizeDummyCarDef,
  resolveDummyCarLook,
  dummyColorToHex,
} from '/shared/dummy-cars.js';
import { normalizeFlagPoleDef, flagLengthForHeight } from '/shared/flag-poles.js';
import { getFlagImage } from '/shared/flag-render.js';
import { buildLightPosts } from '/shared/light-posts.js';
import { getLightImage, lampHeadAspect, lampPanelGeometry } from '/shared/light-post-render.js';

const SHADOW = 'rgba(8, 12, 10, 0.42)';
/** Shadow length per unit of height, toward the lower right (light from the north-west, like the terrain). */
const SHADOW_PER_HEIGHT = 0.22;
const LIGHT_DIR = -Math.SQRT1_2;
const CAR_HALF_LEN = DUMMY_CAR_CIRCLE_OFFSET + DUMMY_CAR_RADIUS;
const CAR_HALF_WID = DUMMY_CAR_RADIUS;

const listOf = (mapDef, key) => (mapDef && Array.isArray(mapDef[key]) ? mapDef[key] : []);

/**
 * Wait until every image the preview needs has loaded or failed (at most `timeoutMs`), so a save
 * right after placing something does not write a placeholder.
 */
export async function preloadPreviewImages(mapDef, timeoutMs = 5000) {
  const entries = [
    ...listOf(mapDef, 'structures').map((d) => getStructureTexture(structureTextureFor(normalizeStructureDef(d), 'roof'))),
    ...listOf(mapDef, 'flagPoles').map((d) => getFlagImage(normalizeFlagPoleDef(d).image)),
    ...buildLightPosts(listOf(mapDef, 'lightPosts'), () => 0).map((p) => getLightImage(p.image)),
  ].filter(Boolean);
  const end = performance.now() + timeoutMs;
  while (entries.some((e) => !e.loaded && !e.failed) && performance.now() < end) {
    await new Promise((r) => setTimeout(r, 25));
  }
}

function drawStructure(ctx, rawDef) {
  const def = normalizeStructureDef(rawDef);
  const f = structureFrame(def);
  const corners = structureCorners(def);
  const reach = Math.min(24, (def.foundationHeight + def.height + def.peakHeight * 0.5) * SHADOW_PER_HEIGHT);

  // Cast shadow: the footprint swept toward the lower right
  ctx.fillStyle = SHADOW;
  ctx.beginPath();
  for (let i = 0; i < 4; i++) {
    const a = corners[i];
    const b = corners[(i + 1) % 4];
    // Keep every quad's winding the same so overlaps fill once
    const quad = [a, b, { x: b.x + reach, y: b.y + reach }, { x: a.x + reach, y: a.y + reach }];
    if ((b.x - a.x) * reach - (b.y - a.y) * reach < 0) quad.reverse();
    quad.forEach((p, k) => (k ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.closePath();
  }
  ctx.fill('nonzero');

  // Roof slopes, textured like buildStructureMesh: u along the width, v from the ridge to the eave
  const tex = getStructureTexture(structureTextureFor(def, 'roof'));
  const img = tex && tex.loaded ? tex.image : null;
  const ridge = (def.ridgePos - 0.5) * def.depth;
  const slopes = [];
  if (ridge > -f.hd + 1e-3) slopes.push({ from: ridge, to: -f.hd });
  if (ridge < f.hd - 1e-3) slopes.push({ from: ridge, to: f.hd });
  for (const { from, to } of slopes) {
    const dir = Math.sign(to - from);
    const run = Math.abs(to - from);
    const slopeLen = Math.hypot(run, def.peakHeight);
    ctx.save();
    ctx.translate(f.cx, f.cy);
    ctx.transform(f.ax, f.ay, f.bx, f.by, 0, 0);
    ctx.translate(-f.hw, from);
    ctx.scale(1, dir);
    if (img) {
      const sx = def.texScale / (img.naturalWidth || img.width);
      const sy = (def.texScale / (img.naturalHeight || img.height)) * (run / slopeLen);
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, def.width, run);
      ctx.clip();
      ctx.scale(sx, sy);
      ctx.fillStyle = ctx.createPattern(img, 'repeat');
      ctx.fillRect(0, 0, def.width / sx, run / sy);
      ctx.restore();
    } else {
      ctx.fillStyle = '#a5794a';
      ctx.fillRect(0, 0, def.width, run);
    }
    // Slope shading: lighter facing the light, darker facing away
    const tilt = def.peakHeight / slopeLen;
    const lit = (f.bx + f.by) * dir * LIGHT_DIR * tilt;
    ctx.fillStyle = lit >= 0 ? `rgba(255, 255, 255, ${(lit * 0.28).toFixed(3)})` : `rgba(0, 0, 0, ${(-lit * 0.5).toFixed(3)})`;
    ctx.fillRect(0, 0, def.width, run);
    ctx.restore();
  }

  ctx.beginPath();
  corners.forEach((p, k) => (k ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
  ctx.closePath();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = 'rgba(18, 16, 14, 0.85)';
  ctx.stroke();
}

function drawDummyCar(ctx, rawDef) {
  const def = normalizeDummyCarDef(rawDef);
  const body = (dx, dy) => {
    ctx.save();
    ctx.translate(def.x + dx, def.y + dy);
    ctx.rotate((def.angle * Math.PI) / 180);
    ctx.beginPath();
    ctx.roundRect(-CAR_HALF_LEN, -CAR_HALF_WID, CAR_HALF_LEN * 2, CAR_HALF_WID * 2, 2.2);
  };
  body(1.6, 1.6);
  ctx.fillStyle = SHADOW;
  ctx.fill();
  ctx.restore();

  body(0, 0);
  ctx.fillStyle = dummyColorToHex(resolveDummyCarLook(def).color);
  ctx.fill();
  ctx.lineWidth = 0.8;
  ctx.strokeStyle = 'rgba(10, 12, 16, 0.9)';
  ctx.stroke();
  // Windshield + rear window (front = +x)
  ctx.fillStyle = 'rgba(30, 44, 60, 0.92)';
  ctx.fillRect(CAR_HALF_LEN * 0.25, -CAR_HALF_WID * 0.72, CAR_HALF_LEN * 0.32, CAR_HALF_WID * 1.44);
  ctx.fillRect(-CAR_HALF_LEN * 0.78, -CAR_HALF_WID * 0.66, CAR_HALF_LEN * 0.2, CAR_HALF_WID * 1.32);
  ctx.restore();
}

/** Thin shadow of a pole, plus the dot of the pole itself. */
function drawPole(ctx, x, y, height, mark, color) {
  const reach = height * SHADOW_PER_HEIGHT;
  ctx.lineWidth = mark;
  ctx.strokeStyle = SHADOW;
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x + reach, y + reach);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(x, y, 1.5 * mark, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.lineWidth = 0.6 * mark;
  ctx.strokeStyle = '#2a2e36';
  ctx.stroke();
}

function drawFlagPole(ctx, rawDef, mark) {
  const def = normalizeFlagPoleDef(rawDef);
  const len = flagLengthForHeight(def.height) * mark;
  const thick = 4 * mark; // a flag is a thin sheet from above; widened so it can be seen
  const entry = getFlagImage(def.image);
  drawPole(ctx, def.x, def.y, def.height, mark, '#d8dce2');
  ctx.save();
  ctx.translate(def.x, def.y);
  ctx.rotate((def.angle * Math.PI) / 180);
  if (entry && entry.loaded) {
    ctx.drawImage(entry.image, 0, -thick / 2, len, thick);
  } else {
    ctx.fillStyle = '#dc3c46';
    ctx.fillRect(0, -thick / 2, len, thick);
  }
  ctx.restore();
}

function drawLightPost(ctx, post, mark) {
  drawPole(ctx, post.x, post.y, post.height, mark, '#8a9099');
  const entry = getLightImage(post.image);
  const [tl, tr, bl, br] = lampPanelGeometry(post, lampHeadAspect(entry)).corners;
  ctx.save();
  ctx.translate(post.x, post.y);
  ctx.scale(mark, mark);
  ctx.translate(-post.x, -post.y);
  // The lamp head from above; an upright panel is edge-on, so its outline is what shows
  ctx.beginPath();
  ctx.moveTo(tl.x, tl.y);
  ctx.lineTo(tr.x, tr.y);
  ctx.lineTo(br.x, br.y);
  ctx.lineTo(bl.x, bl.y);
  ctx.closePath();
  ctx.lineJoin = 'round';
  ctx.lineWidth = 2.6;
  ctx.strokeStyle = '#2a2e36';
  ctx.stroke();
  ctx.lineWidth = 1.4;
  ctx.strokeStyle = '#ffd98a';
  ctx.stroke();
  ctx.fillStyle = '#ffe9b8';
  ctx.fill();
  ctx.restore();
}

/** Draw every structure and visible prop of `mapDef` at world scale (1 px = 1 world unit). */
export function drawPreviewStructuresAndProps(ctx, mapDef) {
  // Previews are shown at a fixed size, so thin poles are marked larger on bigger maps
  const mark = Math.max(1, ctx.canvas.width / 1024);
  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  for (const def of listOf(mapDef, 'structures')) drawStructure(ctx, def);
  for (const def of listOf(mapDef, 'dummyCars')) drawDummyCar(ctx, def);
  for (const def of listOf(mapDef, 'flagPoles')) drawFlagPole(ctx, def, mark);
  for (const post of buildLightPosts(listOf(mapDef, 'lightPosts'), () => 0)) drawLightPost(ctx, post, mark);
  ctx.restore();
}

/** Previews are shown at this many pixels across in the menus. */
const PREVIEW_VIEW_PX = 256;
/** Narrowest a pit strip may look at that size, and the width of a usual strip in world units. */
const PIT_MIN_VIEW_PX = 4.5;
const PIT_USUAL_WIDTH = 18;
const PIT_FILL_RGB = [255, 48, 232];
const PIT_OUTLINE_RGB = [255, 255, 255];

/**
 * Recolour every pit strip in the painted surface layer as a solid, white-edged marker, widened on
 * big maps so it still reads when the preview is scaled down. The surface layer is what the game
 * drives on, so hand-painted strips are included. Only the preview changes, never a map layer.
 */
export function drawPreviewPitStrips(ctx, surfaceImageData) {
  if (!surfaceImageData) return;
  const { width: w, height: h, data: surf } = surfaceImageData;
  const grow = Math.max(0, ((w / PREVIEW_VIEW_PX) * PIT_MIN_VIEW_PX - PIT_USUAL_WIDTH) / 2);
  const reach = grow + Math.max(2, w / 384);
  const pad = Math.ceil(reach) + 1;

  let x0 = w;
  let y0 = h;
  let x1 = -1;
  let y1 = -1;
  // Same colour test as Track's surface decoder
  const isPit = (i4) => surf[i4] > 200 && surf[i4 + 1] < 60 && surf[i4 + 2] > 200;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!isPit((y * w + x) * 4)) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  if (x1 < 0) return;
  x0 = Math.max(0, x0 - pad);
  y0 = Math.max(0, y0 - pad);
  x1 = Math.min(w - 1, x1 + pad);
  y1 = Math.min(h - 1, y1 + pad);
  const bw = x1 - x0 + 1;
  const bh = y1 - y0 + 1;

  // Distance to the nearest pit pixel (two-pass chamfer; the border stays Infinity)
  const stride = bw + 2;
  const dist = new Float32Array(stride * (bh + 2)).fill(Infinity);
  const at = (x, y) => (y + 1) * stride + x + 1;
  for (let y = 0; y < bh; y++) {
    for (let x = 0; x < bw; x++) {
      const i = at(x, y);
      dist[i] = isPit(((y + y0) * w + x + x0) * 4) ? 0 : Math.min(
        dist[i - 1] + 1, dist[i - stride] + 1, dist[i - stride - 1] + Math.SQRT2, dist[i - stride + 1] + Math.SQRT2
      );
    }
  }
  const img = ctx.getImageData(x0, y0, bw, bh);
  for (let y = bh - 1; y >= 0; y--) {
    for (let x = bw - 1; x >= 0; x--) {
      const i = at(x, y);
      const d = Math.min(
        dist[i], dist[i + 1] + 1, dist[i + stride] + 1, dist[i + stride + 1] + Math.SQRT2, dist[i + stride - 1] + Math.SQRT2
      );
      dist[i] = d;
      if (d <= reach) img.data.set(d <= grow ? PIT_FILL_RGB : PIT_OUTLINE_RGB, (y * bw + x) * 4);
    }
  }
  ctx.putImageData(img, x0, y0);
}
