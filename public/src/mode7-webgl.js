// WebGL 2 Heightmap Mode 7 Renderer
// - Three-layer parallax skybox quads (assets/sky/, see sky-layers.js)
// - Static camera-frustum heightfield triangle mesh with hardware Z-buffer
//   (water pools with animated ripples/foam, weather ambient, dynamic headlights/LED lightbars, fog)
// - Hardware depth-tested batched billboards (scenery, boulders, 16-angle SUVs, shadows, particles)
// - Single-draw rain streaks + 2D #hud-canvas overlay for crisp pixel HUD & online nameplates
// - Automatic fallback to 2D Canvas Mode7Renderer when WebGL 2 is unavailable

import { SCREEN_W, SCREEN_H, HORIZON_Y } from './screen-mode.js';
import { MODE7, SPRITE_SHEET, DNF_REASONS, getDnfShortLabel, getWeatherMode, blendDaylight, nightSkyWeatherId, applyLightningFlash } from './config.js';
import { getRacerSpriteSheet, getTailLightSheet, racerTailLightsOn } from './assets.js';
import { posedSpriteCorners, SEAM_V } from './vehicle-fx.js';
import { MAX_TERRAIN_HEIGHT, SCENERY_TYPES } from './track-data.js';
import { Mode7Renderer } from './mode7.js';
import { runCosmeticHook, hasRacerCapability } from './part-hooks.js';
import { trailerWorldPose } from './physics.js';
import { scatter01, snowCoverSheet } from './weather-look.js';
import { withFog, fogOf, fogAt, fogShadow, fogSkyBands } from './fog-look.js';
import { buildStructureMesh, structureTextureFor, STRUCTURE_VERTEX_FLOATS, STRUCTURE_MESH_SLOTS } from './structures.js';
import { getStructureTexture, getStructureTextureVersion } from './structure-textures.js';
import { getFlagImage, flagAspect, computeFlagCloth, FLAG_POLE_VISUAL_RADIUS, FLAG_FINIAL_RADIUS } from './flag-render.js';
import {
  getLightImage,
  lampHeadSize,
  lampHeadAspect,
  lampPanelGeometry,
  lampPanelFacing,
  lightPostNightLevel,
  lightPostGain,
  collectLightPostSpots,
  poolLightAt,
  LAMP_GAIN,
  LIGHT_POST_VISUAL_RADIUS,
} from './light-post-render.js';
import { SKY_LAYERS, SKY_STRIP_W, SKY_STRIP_H, AURORA_PARALLAX, getSkyLayers, skyLayersForWeather, skyAllowsAurora, skyTopColor, skyLayerScroll } from './sky-layers.js';
import { viewRollTransform } from './screen-project.js';
import {
  ATLAS_SIZE,
  ATLAS_SLOTS,
  SLOT_MAP_SIZE,
  packChunkHeightWater,
  slotOrigin,
  buildSlotMap,
  atlasOriginFor,
} from './chunk-atlas.js';
import { CHUNK_SIZE } from './map-chunks.js';

const Z_NEAR = 4.0;
const Z_FAR = 500.0;
// Shader slots: car headlights first (up to MAX_CAR_SPOTLIGHTS), then the nearest lamps.
const MAX_SPOTLIGHTS = 16;
const MAX_CAR_SPOTLIGHTS = 8;
const STRUCT_LAMP_SETBACK = 4.0; // beam origin sits this far ahead of the car center
const LAMP_HEIGHT = 2.2; // above the car's elevation

const SPOT_MAX_DIST = 170;
const SPOT_MAX_DIST_SQ = SPOT_MAX_DIST * SPOT_MAX_DIST;
const SPOT_INV_MAX_DIST_SQ = 1 / SPOT_MAX_DIST_SQ;
const SPOT_HALF_ANGLE = 0.46;
const SPOT_COS_HALF = Math.cos(SPOT_HALF_ANGLE);
const SPOT_SIN_HALF = Math.sin(SPOT_HALF_ANGLE);
const SPOT_COS_HALF_SQ = SPOT_COS_HALF * SPOT_COS_HALF;
const SPOT_INV_COS_SPAN = 1 / (1 - SPOT_COS_HALF_SQ);

const LIGHTBAR_MAX_DIST = 250;
const LIGHTBAR_MAX_DIST_SQ = LIGHTBAR_MAX_DIST * LIGHTBAR_MAX_DIST;
const LIGHTBAR_INV_MAX_DIST_SQ = 1 / LIGHTBAR_MAX_DIST_SQ;
const LIGHTBAR_HALF_ANGLE = 0.66;
const LIGHTBAR_COS_HALF = Math.cos(LIGHTBAR_HALF_ANGLE);
const LIGHTBAR_SIN_HALF = Math.sin(LIGHTBAR_HALF_ANGLE);
const LIGHTBAR_COS_HALF_SQ = LIGHTBAR_COS_HALF * LIGHTBAR_COS_HALF;
const LIGHTBAR_INV_COS_SPAN = 1 / (1 - LIGHTBAR_COS_HALF_SQ);

const BILLBOARD_STRIDE = 13; // x, y, z, u, v, r, g, b, a, shade, warm, white, fog
const MAX_BATCH_QUADS = 1024;
const MAX_RAIN_DROPS = 192;

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function normalizeAngle(a) {
  const tau = Math.PI * 2;
  return ((a % tau) + tau) % tau;
}

function depthFromZ(z) {
  const cz = z < Z_NEAR ? Z_NEAR : z > Z_FAR ? Z_FAR : z;
  return (Z_FAR + Z_NEAR - (2.0 * Z_NEAR * Z_FAR) / cz) / (Z_FAR - Z_NEAR);
}

const cssColorCache = new Map();
function parseCssColor(str) {
  if (!str) return [1, 1, 1];
  const cached = cssColorCache.get(str);
  if (cached) return cached;
  let out = [1, 1, 1];
  const s = String(str).trim();
  if (s[0] === '#') {
    if (s.length === 4) {
      out = [
        parseInt(s[1] + s[1], 16) / 255,
        parseInt(s[2] + s[2], 16) / 255,
        parseInt(s[3] + s[3], 16) / 255,
      ];
    } else if (s.length >= 7) {
      out = [
        parseInt(s.slice(1, 3), 16) / 255,
        parseInt(s.slice(3, 5), 16) / 255,
        parseInt(s.slice(5, 7), 16) / 255,
      ];
    }
  } else {
    const m = s.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i);
    if (m) {
      out = [
        clamp(Number(m[1]) / 255, 0, 1),
        clamp(Number(m[2]) / 255, 0, 1),
        clamp(Number(m[3]) / 255, 0, 1),
      ];
    }
  }
  cssColorCache.set(str, out);
  return out;
}

function compileShader(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(`WebGL shader compile error: ${info}`);
  }
  return shader;
}

function createProgram(gl, vsSource, fsSource) {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSource);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSource);
  const prog = gl.createProgram();
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const info = gl.getProgramInfoLog(prog);
    gl.deleteProgram(prog);
    throw new Error(`WebGL program link error: ${info}`);
  }
  return prog;
}

// ---------------------------------------------------------------------------
// GLSL ES 3.00 Shaders
// ---------------------------------------------------------------------------

const TERRAIN_VS = `#version 300 es
precision highp float;

layout(location = 0) in vec2 aPos; // full-viewport quad in [-1..1]

out vec2 vUv; // (0..1, 0..1) where y=0 is top, y=1 is bottom

void main() {
  gl_Position = vec4(aPos, 0.0, 1.0);
  vUv = vec2(aPos.x * 0.5 + 0.5, 0.5 - aPos.y * 0.5);
}
`;

// Headlight uniforms + light blending shared by the terrain and structure shaders
// (include after the uAmbient declaration). A spot is a car beam (cone from the car) or a
// light post pool (ellipse on the ground, see light-post-render.js).
const HEADLIGHT_GLSL = `
uniform int uSpotCount;
uniform vec4 uSpotOriginDir[${MAX_SPOTLIGHTS}]; // beam: ox, oy, dx, dy; pool: centre x, y, aim dx, dy
uniform vec4 uSpotParams[${MAX_SPOTLIGHTS}];    // beam: maxDistSq, invMaxDistSq, cosHalfSq, invCosSpan; pool: boundRSq, invA2, invB2, 0
uniform vec4 uSpotFlags[${MAX_SPOTLIGHTS}];     // gain, isLed (0 or 1), isPool (0 or 1), 0

// Keep in sync with poolLightAt() in light-post-render.js (gain not applied).
float poolLight(vec2 p, vec4 od, vec4 pr) {
  vec2 v = p - od.xy;
  if (dot(v, v) > pr.x) return 0.0;
  float along = dot(v, od.zw);
  float side = v.y * od.z - v.x * od.w;
  float e = along * along * pr.y + side * side * pr.z;
  if (e >= 1.0) return 0.0;
  float f = 1.0 - e;
  return f * (0.28 + 0.72 * f);
}

vec3 headlightAdd(vec3 baseCol, float warmLight, float whiteLight) {
  float totalLight = warmLight + whiteLight;
  if (totalLight <= 0.0) return vec3(0.0);
  if (totalLight > 1.35) {
    float capScale = 1.35 / totalLight;
    warmLight *= capScale;
    whiteLight *= capScale;
    totalLight = 1.35;
  }
  float albedoLift = (1.0 - uAmbient) * min(1.0, totalLight);
  vec3 mCol = mix(vec3(1.05, 1.00, 0.84), vec3(1.02, 1.04, 1.08), whiteLight / totalLight);
  return baseCol * albedoLift * mCol
       + (vec3(58.0, 52.0, 34.0) * warmLight + vec3(64.0, 68.0, 74.0) * whiteLight) / 255.0;
}
`;

const TERRAIN_FS = `#version 300 es
precision highp float;

in vec2 vUv;

uniform vec3 uCamPos;       // camX, camY, camZ
uniform vec4 uCamBasis;     // fx, fy, rx, ry
uniform vec4 uProj;         // vpW, vpH, focalX, focalY
uniform vec2 uProj2;        // horizonY, fovScale
uniform sampler2D uColorTex;
uniform sampler2D uHeightWaterTex;
uniform sampler2D uSlotMap;
uniform vec2 uMapSize;
uniform float uChunked;
uniform vec2 uChunkOrigin;
uniform float uMaxHeight;
uniform float uInvMaxH;
uniform float uWavePhase;
uniform float uIsRain;
uniform float uIsIce;
uniform float uIsHell;
uniform float uAmbient;
uniform float uFogStart;
uniform float uFogRange;
uniform float uFogMax;
uniform vec3 uFogColor;

${HEADLIGHT_GLSL}
out vec4 fragColor;

const float Z_NEAR = 4.0;
const float Z_FAR = 500.0;

void main() {
  float vpW = uProj.x;
  float vpH = uProj.y;
  float focalX = uProj.z;
  float focalY = uProj.w;
  float horizonY = uProj2.x;
  float fovScale = uProj2.y;

  float sx = floor(vUv.x * vpW);
  float sy = floor(vUv.y * vpH);
  float u = ((sx - vpW * 0.5) / focalX) * fovScale;
  vec2 dir = uCamBasis.xy + uCamBasis.zw * u;

  // Analytic far bound: terrain height >= 0, so a ray below horizon can never hit beyond flat-ground z
  float dyFromHorizon = sy - horizonY;
  float zMax = dyFromHorizon > 0.5
    ? min(470.0, (uCamPos.z * focalY) / dyFromHorizon + 4.0)
    : 470.0;

  // Analytic sky early-out: if ray is above the highest possible hill at z=6..470, skip marching
  float minProjY = horizonY + min(((uCamPos.z - uMaxHeight) * focalY) / 6.0, ((uCamPos.z - uMaxHeight) * focalY) / 470.0);
  if (sy < minProjY - 1.0) {
    discard;
  }

  vec2 maxCoord = uMapSize - vec2(1.0);
  float z = 6.0;
  bool hit = false;
  vec2 hitWorld = vec2(0.0);
  vec2 hitIpos = vec2(0.0);
  vec2 hitUv = vec2(0.0);
  vec4 hitHw = vec4(0.0);
  float hitZ = 470.0;

  for (int iter = 0; iter < 180; iter++) {
    if (z >= zMax) break;
    vec2 wp = uCamPos.xy + dir * z;
    vec2 ipos;
    vec2 uv;
    if (uChunked > 0.5) {
      vec2 chunk = floor(wp / ${CHUNK_SIZE}.0);
      vec2 local = wp - chunk * ${CHUNK_SIZE}.0;
      vec2 rel = chunk - uChunkOrigin;
      if (rel.x < 0.0 || rel.y < 0.0 || rel.x >= 32.0 || rel.y >= 32.0) {
        z += 0.65 + z * 0.017;
        continue;
      }
      float slotCode = texture(uSlotMap, (rel + 0.5) / 32.0).r * 255.0;
      if (slotCode < 0.5) {
        z += 0.65 + z * 0.017;
        continue;
      }
      float slot = slotCode - 1.0;
      vec2 atlas = vec2(mod(slot, ${ATLAS_SLOTS}.0), floor(slot / ${ATLAS_SLOTS}.0)) * ${CHUNK_SIZE}.0 + floor(clamp(local, vec2(0.0), vec2(${CHUNK_SIZE - 1}.0)));
      ipos = floor(wp);
      uv = (atlas + 0.5) / ${ATLAS_SIZE}.0;
    } else {
      ipos = floor(clamp(wp, vec2(0.0), maxCoord));
      uv = (ipos + 0.5) / uMapSize;
    }
    vec4 hw = texture(uHeightWaterTex, uv);
    float terrainH = hw.r * uMaxHeight;
    float waterH = hw.g * uMaxHeight;
    float h = (hw.b > 0.5 && waterH > terrainH) ? waterH : terrainH;
    float projY = floor(horizonY + ((uCamPos.z - h) * focalY) / z);
    if (projY <= sy) {
      hit = true;
      hitWorld = wp;
      hitIpos = ipos;
      hitUv = uv;
      hitHw = hw;
      hitZ = z;
      break;
    }
    z += 0.65 + z * 0.017;
  }

  if (!hit) {
    discard;
  }

  float terrainH = hitHw.r * uMaxHeight;
  float waterH = hitHw.g * uMaxHeight;
  bool isWater = (hitHw.b > 0.5 && waterH > terrainH);

  vec3 baseCol;
  if (isWater) {
    float waterDepth = waterH - terrainH;
    float depthT = min(1.0, waterDepth / 2.4);
    float ripple = uIsIce > 0.5 ? 0.0 : sin(hitIpos.x * 0.24 + hitIpos.y * 0.16 + uWavePhase) * 0.5
                 + cos(hitIpos.x * 0.14 - hitIpos.y * 0.28 - uWavePhase * 0.8) * 0.5;
    float glint = ripple > 0.62 ? (ripple - 0.62) * 58.0 : 0.0;
    if (uIsIce > 0.5) {
      baseCol = vec3(
        214.0 + (1.0 - depthT) * 18.0,
        228.0 + (1.0 - depthT) * 14.0,
        236.0 + (1.0 - depthT) * 10.0
      ) / 255.0;
    } else if (uIsHell > 0.5) {
      baseCol = vec3(
        148.0 + (1.0 - depthT) * 40.0 + ripple * 8.0,
        22.0 + (1.0 - depthT) * 10.0 + ripple * 4.0,
        18.0 + (1.0 - depthT) * 8.0 + ripple * 3.0
      ) / 255.0;
    } else if (uIsRain > 0.5) {
      baseCol = vec3(
        34.0 + (1.0 - depthT) * 26.0 + ripple * 8.0 + glint * 0.5,
        62.0 + (1.0 - depthT) * 34.0 + ripple * 10.0 + glint * 0.6,
        92.0 + (1.0 - depthT) * 32.0 + ripple * 12.0 + glint * 0.7
      ) / 255.0;
    } else {
      baseCol = vec3(
        24.0 + (1.0 - depthT) * 44.0 + ripple * 9.0 + glint,
        94.0 + (1.0 - depthT) * 68.0 + ripple * 12.0 + glint,
        156.0 + (1.0 - depthT) * 56.0 + ripple * 14.0 + glint * 0.9
      ) / 255.0;
    }
    if (waterDepth < 0.32) {
      float shoreT = (1.0 - waterDepth / 0.32) * 0.45;
      baseCol = mix(baseCol, vec3(190.0, 224.0, 236.0) / 255.0, shoreT);
    }
  } else {
    vec3 texCol = texture(uColorTex, hitUv).rgb;
    float elevShade = 0.90 + terrainH * uInvMaxH;
    baseCol = texCol * elevShade;
  }

  vec3 col = baseCol * uAmbient;

  if (uSpotCount > 0) {
    float warmLight = 0.0;
    float whiteLight = 0.0;
    for (int s = 0; s < ${MAX_SPOTLIGHTS}; s++) {
      if (s >= uSpotCount) break;
      vec4 od = uSpotOriginDir[s];
      vec4 pr = uSpotParams[s];
      vec4 fl = uSpotFlags[s];
      float contrib;
      if (fl.z > 0.5) {
        contrib = poolLight(hitWorld, od, pr) * fl.x;
        if (contrib <= 0.0) continue;
      } else {
        vec2 v = hitWorld - od.xy;
        float distSq = dot(v, v);
        if (distSq > pr.x || distSq < 0.25) continue;
        float d = dot(v, od.zw);
        if (d <= 0.0) continue;
        float dSq = d * d;
        if (dSq <= distSq * pr.z) continue;
        float cosRatio = (dSq / distSq - pr.z) * pr.w;
        float distFalloff = 1.0 - distSq * pr.y;
        contrib = distFalloff * distFalloff * (0.28 + 0.72 * cosRatio) * fl.x;
      }
      if (fl.y > 0.5) whiteLight += contrib;
      else warmLight += contrib;
    }
    col += headlightAdd(baseCol, warmLight, whiteLight);
  }

  col = min(col, vec3(1.0));

  if (hitZ > uFogStart) {
    float fog = min(uFogMax, (hitZ - uFogStart) / uFogRange);
    col = mix(col, uFogColor, fog);
  }

  float cz = clamp(hitZ, Z_NEAR, Z_FAR);
  float ndcZ = (Z_FAR + Z_NEAR - (2.0 * Z_NEAR * Z_FAR) / cz) / (Z_FAR - Z_NEAR);
  gl_FragDepth = ndcZ * 0.5 + 0.5;
  fragColor = vec4(col, 1.0);
}
`;

const BILLBOARD_VS = `#version 300 es
precision highp float;

layout(location = 0) in vec3 aPos;
layout(location = 1) in vec2 aUV;
layout(location = 2) in vec4 aColor;
layout(location = 3) in vec4 aShading; // shade, warmLight, whiteLight, fog

out vec2 vUV;
out vec4 vColor;
out vec4 vShading;

void main() {
  gl_Position = vec4(aPos, 1.0);
  vUV = aUV;
  vColor = aColor;
  vShading = aShading;
}
`;

const BILLBOARD_FS = `#version 300 es
precision highp float;

in vec2 vUV;
in vec4 vColor;
in vec4 vShading;

uniform sampler2D uTex;
uniform vec3 uFogColor;

out vec4 fragColor;

void main() {
  vec4 tex = texture(uTex, vUV);
  if (tex.a < 0.01) discard;
  vec3 col = tex.rgb * vColor.rgb * vShading.x;
  float warm = vShading.y;
  float white = vShading.z;
  float totalLight = warm + white;
  if (totalLight > 0.01) {
    float wFrac = white / totalLight;
    vec3 tint = mix(vec3(1.0, 240.0 / 255.0, 200.0 / 255.0), vec3(236.0 / 255.0, 246.0 / 255.0, 1.0), wFrac);
    col = mix(col, tint, min(0.36, totalLight * 0.24));
  }
  if (vShading.w > 0.01) {
    col = mix(col, uFogColor, vShading.w);
  }
  fragColor = vec4(col, tex.a * vColor.a);
}
`;

// Map structures: true 3D triangles projected with the same Mode 7 camera model as the
// raymarched terrain (clip.w = forward distance), so the hardware depth buffer correctly
// interleaves buildings, hills and billboards.
const STRUCTURE_VS = `#version 300 es
precision highp float;

layout(location = 0) in vec3 aPos;    // world x, world y, elevation
layout(location = 1) in vec2 aUV;
layout(location = 2) in vec3 aNormal; // outward face normal (x, y, up)

uniform vec3 uCamPos;
uniform vec4 uCamBasis; // fx, fy, rx, ry
uniform vec4 uProj;     // vpW, vpH, focalX, focalY
uniform vec2 uProj2;    // horizonY, fovScale
uniform vec3 uFog;      // fogStart, fogRange, fogMax

out vec2 vUV;
out vec3 vNormal;
out vec3 vWorld;
out float vFog;

const float Z_NEAR = 4.0;
const float Z_FAR = 500.0;

void main() {
  vec2 d = aPos.xy - uCamPos.xy;
  float z = dot(d, uCamBasis.xy);
  float lat = dot(d, uCamBasis.zw);
  float clipX = lat * (2.0 * uProj.z / (uProj2.y * uProj.x));
  float clipY = z * (1.0 - 2.0 * uProj2.x / uProj.y) - (uCamPos.z - aPos.z) * 2.0 * uProj.w / uProj.y;
  float clipZ = ((Z_FAR + Z_NEAR) * z - 2.0 * Z_NEAR * Z_FAR) / (Z_FAR - Z_NEAR);
  gl_Position = vec4(clipX, clipY, clipZ, z);
  vUV = aUV;
  vNormal = aNormal;
  vWorld = aPos;
  vFog = clamp((z - uFog.x) / uFog.y, 0.0, uFog.z);
}
`;

const STRUCTURE_FS = `#version 300 es
precision highp float;

in vec2 vUV;
in vec3 vNormal;
in vec3 vWorld;
in float vFog;

uniform sampler2D uTex;
uniform vec3 uCamPos;
uniform float uAmbient;
uniform vec3 uFogColor;
uniform vec3 uLightDir;
${HEADLIGHT_GLSL}
uniform vec3 uSpotLamp[${MAX_SPOTLIGHTS}]; // lamp position (car centre for beams)

out vec4 fragColor;

void main() {
  // Cull faces turned away from the camera (also lets a chase cam inside a building see out)
  vec3 toCam = uCamPos - vWorld;
  if (dot(vNormal, toCam) <= 0.0) discard;
  vec4 tex = texture(uTex, vUV);
  if (tex.a < 0.5) discard;
  vec3 n = normalize(vNormal);
  float diff = max(dot(n, uLightDir), 0.0);
  float shade = 0.58 + 0.52 * diff;
  vec3 col = tex.rgb * shade * uAmbient;

  // Same beam cone as the terrain, plus surface facing and vertical beam spread.
  // Keep in sync with _evalStructureLight() in mode7.js.
  float warmLight = 0.0;
  float whiteLight = 0.0;
  for (int s = 0; s < ${MAX_SPOTLIGHTS}; s++) {
    if (s >= uSpotCount) break;
    vec4 od = uSpotOriginDir[s];
    vec4 pr = uSpotParams[s];
    vec4 fl = uSpotFlags[s];
    vec3 toLamp = uSpotLamp[s] - vWorld;
    float planeDist = dot(n, toLamp);
    if (planeDist <= 0.0) continue; // lamp is behind this wall / under this roof
    float facing = mix(min(1.0, 1.5 * planeDist / length(toLamp)), 1.0, max(n.z, 0.0))
                 * min(1.0, planeDist / 1.5);
    float contrib;
    if (fl.z > 0.5) {
      // Keep in sync with poolStructureLightAt() in light-post-render.js
      contrib = poolLight(vWorld.xy, od, pr) * fl.x * facing;
      if (contrib <= 0.0) continue;
    } else {
      // Measure from the car center: the lamp itself can poke through a wall on contact
      vec2 v = -toLamp.xy;
      float distSq = dot(v, v);
      if (distSq > pr.x || distSq < 0.25) continue;
      float d = dot(v, od.zw);
      if (d <= 0.0 || d * d <= distSq * pr.z) continue;
      float rise = 1.0 - 0.9 * smoothstep(0.12, 0.75, -toLamp.z / sqrt(distSq));
      float cosRatio = (d * d / distSq - pr.z) * pr.w;
      float distFalloff = 1.0 - distSq * pr.y;
      contrib = distFalloff * distFalloff * (0.28 + 0.72 * cosRatio) * fl.x * facing * rise;
    }
    if (fl.y > 0.5) whiteLight += contrib;
    else warmLight += contrib;
  }
  col = min(col + headlightAdd(tex.rgb, warmLight, whiteLight), vec3(1.0));
  col = mix(col, uFogColor, vFog);
  fragColor = vec4(col, 1.0);
}
`;

const STRUCTURE_LIGHT = (() => {
  const l = [-0.5, -0.35, 0.8];
  const len = Math.hypot(l[0], l[1], l[2]);
  return [l[0] / len, l[1] / len, l[2] / len];
})();

const RAIN_VS = `#version 300 es
precision highp float;

layout(location = 0) in vec2 aPos;
layout(location = 1) in vec4 aColor;

out vec4 vColor;

void main() {
  gl_Position = vec4(aPos, 0.0, 1.0);
  vColor = aColor;
}
`;

const RAIN_FS = `#version 300 es
precision highp float;

in vec4 vColor;
out vec4 fragColor;

void main() {
  fragColor = vColor;
}
`;

// Camera-roll composite: samples the offscreen viewport image rotated about its center and zoomed
// just enough to cover the corners (see viewRollTransform in screen-project.js).
const ROLL_VS = `#version 300 es
precision highp float;

layout(location = 0) in vec2 aPos; // full-viewport quad in [-1..1]
out vec2 vUv;

void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

const ROLL_FS = `#version 300 es
precision highp float;

uniform sampler2D uTex;
uniform vec4 uRoll; // cos, sin, 1/zoom, unused
uniform vec2 uSize; // viewport size in pixels

in vec2 vUv;
out vec4 fragColor;

void main() {
  // Output pixel relative to the viewport center (y down), inverse-rotated back into the source.
  vec2 q = vec2((vUv.x - 0.5) * uSize.x, (0.5 - vUv.y) * uSize.y);
  vec2 p = vec2(q.x * uRoll.x - q.y * uRoll.y, q.x * uRoll.y + q.y * uRoll.x) * uRoll.z;
  fragColor = texture(uTex, vec2(p.x / uSize.x + 0.5, 0.5 - p.y / uSize.y));
}
`;

// ---------------------------------------------------------------------------
// WebGL 2 Mode 7 Renderer
// ---------------------------------------------------------------------------

export class WebGLMode7Renderer {
  constructor(canvas, assets, hudCanvas = null) {
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: true,
      stencil: false,
      preserveDrawingBuffer: false,
      powerPreference: 'high-performance',
    });
    if (!gl) {
      throw new Error('WebGL 2 context unavailable');
    }

    this.isWebGL = true;
    this.canvas = canvas;
    this.gl = gl;
    this.hudCanvas = hudCanvas;
    this.hudCtx = hudCanvas ? hudCanvas.getContext('2d') : null;
    if (this.hudCtx) this.hudCtx.imageSmoothingEnabled = false;
    this.ctx = this.hudCtx; // Compatibility alias for HUD callers
    this.assets = assets;
    this.contextLost = false;

    this._spotEval = { warm: 0, white: 0, total: 0 };
    this._spotOriginDir = new Float32Array(MAX_SPOTLIGHTS * 4);
    this._spotParams = new Float32Array(MAX_SPOTLIGHTS * 4);
    this._spotFlags = new Float32Array(MAX_SPOTLIGHTS * 4);
    this._spotLamp = new Float32Array(MAX_SPOTLIGHTS * 3);

    this._drawList = [];
    this._drawPool = [];
    this._drawPoolIdx = 0;

    this._spriteTexCache = new WeakMap();
    this._uploadedColorSource = null;
    this._uploadedHeightSource = null;
    this._uploadedWaterSource = null;
    this._rollTargets = new Map(); // "WxH" -> offscreen framebuffer for camera roll
    this._rollXf = null;

    this._initPrograms();
    this._initTerrainMesh();
    this._initBillboardBatch();
    this._initRainBuffer();
    this._initStaticTextures();
    this._initStructurePass();

    this.trackColorTex = null;
    this.trackHeightWaterTex = null;
    this.slotMapTex = null;
    this.chunked = false;
    this.chunkTrack = null;
    this._chunkUploads = new Map();
    this.mapW = 1024;
    this.mapH = 1024;
    this.maxHeight = MAX_TERRAIN_HEIGHT;

    this.setMapAssets(assets, null);

    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      this.contextLost = true;
    });
    canvas.addEventListener('webglcontextrestored', () => {
      this.contextLost = false;
      this._spriteTexCache = new WeakMap();
      this._rollTargets = new Map();
      this._uploadedColorSource = null;
      this._uploadedHeightSource = null;
      this._uploadedWaterSource = null;
      this._initPrograms();
      this._initTerrainMesh();
      this._initBillboardBatch();
      this._initRainBuffer();
      this._initStaticTextures();
      this._initStructurePass();
      this.setMapAssets(this.assets, null);
    });
  }

  _initStructurePass() {
    const gl = this.gl;
    const sp = createProgram(gl, STRUCTURE_VS, STRUCTURE_FS);
    this.structProg = sp;
    this.sLoc = {
      uCamPos: gl.getUniformLocation(sp, 'uCamPos'),
      uCamBasis: gl.getUniformLocation(sp, 'uCamBasis'),
      uProj: gl.getUniformLocation(sp, 'uProj'),
      uProj2: gl.getUniformLocation(sp, 'uProj2'),
      uFog: gl.getUniformLocation(sp, 'uFog'),
      uTex: gl.getUniformLocation(sp, 'uTex'),
      uAmbient: gl.getUniformLocation(sp, 'uAmbient'),
      uFogColor: gl.getUniformLocation(sp, 'uFogColor'),
      uLightDir: gl.getUniformLocation(sp, 'uLightDir'),
      uSpotCount: gl.getUniformLocation(sp, 'uSpotCount'),
      uSpotOriginDir: gl.getUniformLocation(sp, 'uSpotOriginDir[0]'),
      uSpotParams: gl.getUniformLocation(sp, 'uSpotParams[0]'),
      uSpotFlags: gl.getUniformLocation(sp, 'uSpotFlags[0]'),
      uSpotLamp: gl.getUniformLocation(sp, 'uSpotLamp[0]'),
    };

    this.structVao = gl.createVertexArray();
    gl.bindVertexArray(this.structVao);
    this.structVbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.structVbo);
    gl.bufferData(gl.ARRAY_BUFFER, 4, gl.STATIC_DRAW);
    const stride = STRUCTURE_VERTEX_FLOATS * 4;
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, stride, 3 * 4);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 3, gl.FLOAT, false, stride, 5 * 4);
    gl.bindVertexArray(null);

    // Neutral grey stand-in while a texture image is loading (or missing)
    this.structFallbackTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.structFallbackTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([150, 146, 140, 255]));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);

    this._structSource = null;  // structures array the VBO was built from
    this._structBatches = [];   // [{ name, first, count }]
    this._structTexGL = new Map(); // texture name -> { tex, image }
  }

  _syncStructureGeometry(structures) {
    if (this._structSource === structures) return;
    this._structSource = structures;
    const gl = this.gl;
    const groups = new Map();
    for (const s of structures) {
      const mesh = buildStructureMesh(s);
      for (const slot of STRUCTURE_MESH_SLOTS) {
        const tris = mesh[slot];
        if (!tris.length) continue;
        const name = structureTextureFor(s, slot);
        let arr = groups.get(name);
        if (!arr) {
          arr = [];
          groups.set(name, arr);
        }
        for (let i = 0; i < tris.length; i++) arr.push(tris[i]);
      }
    }
    let total = 0;
    for (const arr of groups.values()) total += arr.length;
    const data = new Float32Array(total);
    const batches = [];
    let off = 0;
    for (const [name, arr] of groups) {
      data.set(arr, off);
      batches.push({ name, first: off / STRUCTURE_VERTEX_FLOATS, count: arr.length / STRUCTURE_VERTEX_FLOATS });
      off += arr.length;
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.structVbo);
    gl.bufferData(gl.ARRAY_BUFFER, total > 0 ? data : new Float32Array(1), gl.STATIC_DRAW);
    this._structBatches = batches;
  }

  _getStructureGLTexture(name) {
    const entry = getStructureTexture(name);
    if (!entry || !entry.loaded || !entry.image) return this.structFallbackTex;
    const cached = this._structTexGL.get(name);
    if (cached && cached.image === entry.image) return cached.tex;
    const gl = this.gl;
    const tex = cached ? cached.tex : gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, entry.image);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
    this._structTexGL.set(name, { tex, image: entry.image, version: getStructureTextureVersion() });
    return tex;
  }

  _renderStructures(structures, camera, vpW, vpH, focalX, focalY, horizonY, weatherMode, fogR, fogG, fogB, spotCount = 0) {
    if (!structures || structures.length === 0) return;
    this._syncStructureGeometry(structures);
    if (!this._structBatches.length) return;
    const gl = this.gl;
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.disable(gl.CULL_FACE);

    gl.useProgram(this.structProg);
    const fx = Math.cos(camera.angle);
    const fy = Math.sin(camera.angle);
    gl.uniform3f(this.sLoc.uCamPos, camera.x, camera.y, camera.z);
    gl.uniform4f(this.sLoc.uCamBasis, fx, fy, -fy, fx);
    gl.uniform4f(this.sLoc.uProj, vpW, vpH, focalX, focalY);
    gl.uniform2f(this.sLoc.uProj2, horizonY, MODE7.fovScale);
    const viewFog = fogOf(weatherMode);
    gl.uniform3f(this.sLoc.uFog, viewFog.start, viewFog.range, viewFog.max);
    gl.uniform1f(this.sLoc.uAmbient, weatherMode.ambient);
    gl.uniform3f(this.sLoc.uFogColor, fogR, fogG, fogB);
    gl.uniform3f(this.sLoc.uLightDir, STRUCTURE_LIGHT[0], STRUCTURE_LIGHT[1], STRUCTURE_LIGHT[2]);
    // Spotlight arrays were filled by the terrain pass for this viewport
    gl.uniform1i(this.sLoc.uSpotCount, spotCount);
    if (spotCount > 0) {
      gl.uniform4fv(this.sLoc.uSpotOriginDir, this._spotOriginDir);
      gl.uniform4fv(this.sLoc.uSpotParams, this._spotParams);
      gl.uniform4fv(this.sLoc.uSpotFlags, this._spotFlags);
      gl.uniform3fv(this.sLoc.uSpotLamp, this._spotLamp);
    }
    gl.uniform1i(this.sLoc.uTex, 0);
    gl.activeTexture(gl.TEXTURE0);

    gl.bindVertexArray(this.structVao);
    for (const batch of this._structBatches) {
      gl.bindTexture(gl.TEXTURE_2D, this._getStructureGLTexture(batch.name));
      gl.drawArrays(gl.TRIANGLES, batch.first, batch.count);
    }
    gl.bindVertexArray(null);
  }

  resize() {
    if (this.contextLost) return;
    this.gl.viewport(0, 0, this.canvas.width, this.canvas.height);
  }

  _initPrograms() {
    const gl = this.gl;

    // Terrain program
    const tp = createProgram(gl, TERRAIN_VS, TERRAIN_FS);
    this.terrainProg = tp;
    this.tLoc = {
      uCamPos: gl.getUniformLocation(tp, 'uCamPos'),
      uCamBasis: gl.getUniformLocation(tp, 'uCamBasis'),
      uProj: gl.getUniformLocation(tp, 'uProj'),
      uProj2: gl.getUniformLocation(tp, 'uProj2'),
      uMapSize: gl.getUniformLocation(tp, 'uMapSize'),
      uMaxHeight: gl.getUniformLocation(tp, 'uMaxHeight'),
      uInvMaxH: gl.getUniformLocation(tp, 'uInvMaxH'),
      uWavePhase: gl.getUniformLocation(tp, 'uWavePhase'),
      uIsRain: gl.getUniformLocation(tp, 'uIsRain'),
      uIsIce: gl.getUniformLocation(tp, 'uIsIce'),
      uIsHell: gl.getUniformLocation(tp, 'uIsHell'),
      uAmbient: gl.getUniformLocation(tp, 'uAmbient'),
      uFogStart: gl.getUniformLocation(tp, 'uFogStart'),
      uFogRange: gl.getUniformLocation(tp, 'uFogRange'),
      uFogMax: gl.getUniformLocation(tp, 'uFogMax'),
      uFogColor: gl.getUniformLocation(tp, 'uFogColor'),
      uColorTex: gl.getUniformLocation(tp, 'uColorTex'),
      uHeightWaterTex: gl.getUniformLocation(tp, 'uHeightWaterTex'),
      uSlotMap: gl.getUniformLocation(tp, 'uSlotMap'),
      uChunked: gl.getUniformLocation(tp, 'uChunked'),
      uChunkOrigin: gl.getUniformLocation(tp, 'uChunkOrigin'),
      uSpotCount: gl.getUniformLocation(tp, 'uSpotCount'),
      uSpotOriginDir: gl.getUniformLocation(tp, 'uSpotOriginDir[0]'),
      uSpotParams: gl.getUniformLocation(tp, 'uSpotParams[0]'),
      uSpotFlags: gl.getUniformLocation(tp, 'uSpotFlags[0]'),
    };

    // Billboard / Skybox / Shadow / Particle program
    const bp = createProgram(gl, BILLBOARD_VS, BILLBOARD_FS);
    this.billboardProg = bp;
    this.bLoc = {
      uTex: gl.getUniformLocation(bp, 'uTex'),
      uFogColor: gl.getUniformLocation(bp, 'uFogColor'),
    };

    // Rain lines program
    const rp = createProgram(gl, RAIN_VS, RAIN_FS);
    this.rainProg = rp;

    // Camera-roll composite program
    const rollP = createProgram(gl, ROLL_VS, ROLL_FS);
    this.rollProg = rollP;
    this.rollLoc = {
      uTex: gl.getUniformLocation(rollP, 'uTex'),
      uRoll: gl.getUniformLocation(rollP, 'uRoll'),
      uSize: gl.getUniformLocation(rollP, 'uSize'),
    };
  }

  // Offscreen color+depth target the size of one viewport; the frame renders here when the camera
  // is rolled, then _compositeRoll draws it rotated into the real viewport.
  _getRollTarget(w, h) {
    const key = `${w}x${h}`;
    let target = this._rollTargets.get(key);
    if (target) return target;
    const gl = this.gl;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, w, h);
    // NEAREST: the rotated view keeps hard pixel edges (jaggies are the look; bilinear blurred it).
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const depth = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, w, h);
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
    const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindRenderbuffer(gl.RENDERBUFFER, null);
    if (!complete) {
      gl.deleteFramebuffer(fbo);
      gl.deleteRenderbuffer(depth);
      gl.deleteTexture(tex);
      target = { fbo: null };
    } else {
      target = { fbo, tex, depth };
    }
    this._rollTargets.set(key, target);
    return target;
  }

  _compositeRoll(target, xf, vpX, glVpY, vpW, vpH) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(vpX, glVpY, vpW, vpH);
    gl.scissor(vpX, glVpY, vpW, vpH);
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.disable(gl.BLEND);
    gl.disable(gl.CULL_FACE);
    gl.useProgram(this.rollProg);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, target.tex);
    gl.uniform1i(this.rollLoc.uTex, 0);
    gl.uniform4f(this.rollLoc.uRoll, xf.cos, xf.sin, 1 / xf.scale, 0);
    gl.uniform2f(this.rollLoc.uSize, vpW, vpH);
    gl.bindVertexArray(this.terrainVao);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }

  _initTerrainMesh() {
    const gl = this.gl;
    // Full-viewport quad for pixel-exact GPU Mode 7 heightmap raymarching
    const verts = new Float32Array([
      -1, -1,
       1, -1,
      -1,  1,
       1, -1,
       1,  1,
      -1,  1,
    ]);

    this.terrainVao = gl.createVertexArray();
    gl.bindVertexArray(this.terrainVao);

    this.terrainVbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.terrainVbo);
    gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    gl.bindVertexArray(null);
  }

  _initBillboardBatch() {
    const gl = this.gl;
    this.quadData = new Float32Array(MAX_BATCH_QUADS * 6 * BILLBOARD_STRIDE);
    this.quadVertCount = 0;
    this.quadBoundTex = null;

    this.quadVao = gl.createVertexArray();
    gl.bindVertexArray(this.quadVao);

    this.quadVbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadVbo);
    gl.bufferData(gl.ARRAY_BUFFER, this.quadData.byteLength, gl.DYNAMIC_DRAW);

    const strideBytes = BILLBOARD_STRIDE * 4;
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, strideBytes, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, strideBytes, 3 * 4);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 4, gl.FLOAT, false, strideBytes, 5 * 4);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 4, gl.FLOAT, false, strideBytes, 9 * 4);

    gl.bindVertexArray(null);
  }

  _initRainBuffer() {
    const gl = this.gl;
    this.rainData = new Float32Array(MAX_RAIN_DROPS * 2 * 6);
    this.rainVao = gl.createVertexArray();
    gl.bindVertexArray(this.rainVao);

    this.rainVbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.rainVbo);
    gl.bufferData(gl.ARRAY_BUFFER, this.rainData.byteLength, gl.DYNAMIC_DRAW);

    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 6 * 4, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 6 * 4, 2 * 4);

    gl.bindVertexArray(null);
  }

  _initStaticTextures() {
    const gl = this.gl;

    // 1x1 white texture for particles and solid sky fills
    this.whiteTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.whiteTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255, 255, 255, 255]));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    // 32x16 procedural radial ellipse texture for shadows, craters, and boost glow
    const sw = 32;
    const sh = 16;
    const shadowPx = new Uint8Array(sw * sh * 4);
    for (let y = 0; y < sh; y++) {
      const ny = ((y + 0.5) / sh) * 2 - 1;
      for (let x = 0; x < sw; x++) {
        const nx = ((x + 0.5) / sw) * 2 - 1;
        const d2 = nx * nx + ny * ny;
        const idx = (y * sw + x) * 4;
        shadowPx[idx] = 255;
        shadowPx[idx + 1] = 255;
        shadowPx[idx + 2] = 255;
        shadowPx[idx + 3] = d2 <= 1.0 ? 255 : 0;
      }
    }
    this.shadowTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.shadowTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, sw, sh, 0, gl.RGBA, gl.UNSIGNED_BYTE, shadowPx);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    this._skyLayersSource = null;
    this.skyTextures = null;
  }

  _deleteSkyTextureSet(variant) {
    const gl = this.gl;
    if (!variant) return;
    if (typeof WebGLTexture !== 'undefined' && variant instanceof WebGLTexture) {
      gl.deleteTexture(variant);
      return;
    }
    if (Array.isArray(variant)) {
      for (const item of variant) this._deleteSkyTextureSet(item);
      return;
    }
    for (const tex of Object.values(variant)) gl.deleteTexture(tex);
  }

  _uploadSkyCanvas(canvas) {
    const gl = this.gl;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return tex;
  }

  _uploadSkyVariant(variant) {
    const gl = this.gl;
    const textures = {};
    for (const layer of SKY_LAYERS) {
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, variant[layer.id]);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      textures[layer.id] = tex;
    }
    return textures;
  }

  /** Upload the parallax sky layers once they are loaded: weather variants plus moon-phase arrays. */
  _getSkyTextures() {
    const sky = getSkyLayers();
    if (sky === this._skyLayersSource) return this.skyTextures;
    const gl = this.gl;
    if (this.skyTextures) {
      for (const variant of Object.values(this.skyTextures)) this._deleteSkyTextureSet(variant);
    }
    this._skyLayersSource = sky;
    this.skyTextures = null;
    if (!sky) return null;
    this.skyTextures = {};
    for (const [weatherId, variant] of Object.entries(sky)) {
      if (weatherId === 'aurora') continue;
      if (Array.isArray(variant)) {
        this.skyTextures[weatherId] = variant.map((phase) => this._uploadSkyVariant(phase));
      } else if (variant && variant.sky) {
        this.skyTextures[weatherId] = this._uploadSkyVariant(variant);
      }
    }
    if (sky.aurora) this.skyTextures.aurora = this._uploadSkyCanvas(sky.aurora);
    return this.skyTextures;
  }

  _skyTextureVariant(skyTextures, weatherId, moonPhase) {
    const phaseKey = weatherId === 'night'
      ? 'nightPhases'
      : weatherId === 'rainNight'
        ? 'rainNightPhases'
        : weatherId === 'stormNight'
          ? 'stormNightPhases'
          : weatherId === 'snowNight'
            ? 'snowNightPhases'
            : weatherId === 'snowStormNight'
              ? 'snowStormNightPhases'
              : null;
    const entry = (phaseKey && skyTextures[phaseKey]) || skyTextures[weatherId];
    if (Array.isArray(entry)) {
      const n = entry.length;
      const i = ((Math.round(Number(moonPhase) || 0) % n) + n) % n;
      return entry[i] || entry[0];
    }
    return entry;
  }

  _getSpriteTexture(source) {
    if (!source) return this.whiteTex;
    let tex = this._spriteTexCache.get(source);
    if (tex) return tex;
    const gl = this.gl;
    tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this._spriteTexCache.set(source, tex);
    return tex;
  }

  setMapAssets(assets, waterLevelMap = null) {
    this.assets = assets;
    if (!assets || !assets.trackMap || !assets.trackHeight || this.contextLost) return;
    const gl = this.gl;

    // Upload color map if changed (e.g. map switch or rain/dry swap)
    if (this._uploadedColorSource !== assets.trackMap) {
      if (!this.trackColorTex) this.trackColorTex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, this.trackColorTex);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      if (assets.trackMap.canvas) {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, assets.trackMap.canvas);
      } else {
        gl.texImage2D(
          gl.TEXTURE_2D,
          0,
          gl.RGBA,
          assets.trackMap.width,
          assets.trackMap.height,
          0,
          gl.RGBA,
          gl.UNSIGNED_BYTE,
          assets.trackMap.data
        );
      }
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      this.mapW = assets.trackMap.width;
      this.mapH = assets.trackMap.height;
      this._uploadedColorSource = assets.trackMap;
    }

    // Upload packed height + water level map if changed
    const resolvedWater = waterLevelMap || null;
    if (
      this._uploadedHeightSource !== assets.trackHeight ||
      this._uploadedWaterSource !== resolvedWater
    ) {
      const hObj = assets.trackHeight;
      const w = hObj.width;
      const h = hObj.height;
      const vals = hObj.values;
      const maxH = hObj.maxHeight || MAX_TERRAIN_HEIGHT;
      const invMax = 255 / maxH;
      const hasWater = resolvedWater && resolvedWater.length === vals.length;

      const packed = new Uint8Array(w * h * 4);
      for (let i = 0; i < vals.length; i++) {
        const o = i << 2;
        const th = vals[i];
        packed[o] = clamp(Math.round(th * invMax), 0, 255);
        if (hasWater) {
          const wl = resolvedWater[i];
          if (wl > th) {
            packed[o + 1] = clamp(Math.round(wl * invMax), 0, 255);
            packed[o + 2] = 255;
          } else {
            packed[o + 1] = 0;
            packed[o + 2] = 0;
          }
        } else {
          packed[o + 1] = 0;
          packed[o + 2] = 0;
        }
        packed[o + 3] = 255;
      }

      if (!this.trackHeightWaterTex) this.trackHeightWaterTex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, this.trackHeightWaterTex);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, packed);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

      this.maxHeight = maxH;
      this._uploadedHeightSource = assets.trackHeight;
      this._uploadedWaterSource = resolvedWater;
    }
    this.chunked = false;
    this.chunkTrack = null;
    // The map upload resized the shared textures, so the next endless drive needs a new atlas.
    this._atlasReady = false;
  }

  setChunkedTrack(track) {
    if (!track || this.contextLost) return;
    const gl = this.gl;
    this.chunked = true;
    this.chunkTrack = track;
    this.maxHeight = (track.mapDef && track.mapDef.maxHeight) || 88;
    if (!this.trackColorTex) this.trackColorTex = gl.createTexture();
    if (!this.trackHeightWaterTex) this.trackHeightWaterTex = gl.createTexture();
    if (!this.slotMapTex) this.slotMapTex = gl.createTexture();

    const ensureAtlas = (tex) => {
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    };

    if (this._atlasReady !== true) {
      gl.bindTexture(gl.TEXTURE_2D, this.trackColorTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, ATLAS_SIZE, ATLAS_SIZE, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      ensureAtlas(this.trackColorTex);
      gl.bindTexture(gl.TEXTURE_2D, this.trackHeightWaterTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, ATLAS_SIZE, ATLAS_SIZE, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      ensureAtlas(this.trackHeightWaterTex);
      this._atlasReady = true;
      this._chunkUploads = new Map();
    }

    for (const key of this._chunkUploads.keys()) if (!track.chunks.has(key)) this._chunkUploads.delete(key);
    let uploads = 0;
    // The first fill uploads everything. After that new chunks arrive far outside the draw
    // distance, so one per frame is enough and a whole row never lands in a single frame.
    let newLeft = this._chunkUploads.size ? 1 : Infinity;
    for (const [key, chunk] of track.chunks) {
      if (chunk.slot < 0) continue;
      const prev = this._chunkUploads.get(key);
      if (prev && prev.slot === chunk.slot && prev.visual === chunk.visual) continue;
      if (!prev && newLeft-- <= 0) continue;
      const origin = slotOrigin(chunk.slot);
      gl.bindTexture(gl.TEXTURE_2D, this.trackColorTex);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, origin.x, origin.y, CHUNK_SIZE, CHUNK_SIZE, gl.RGBA, gl.UNSIGNED_BYTE, chunk.visual);
      const packed = packChunkHeightWater(chunk, this.maxHeight);
      gl.bindTexture(gl.TEXTURE_2D, this.trackHeightWaterTex);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, origin.x, origin.y, CHUNK_SIZE, CHUNK_SIZE, gl.RGBA, gl.UNSIGNED_BYTE, packed);
      this._chunkUploads.set(key, { slot: chunk.slot, visual: chunk.visual });
      uploads++;
    }
    this._lastChunkUploads = uploads;
    this.mapW = ATLAS_SIZE;
    this.mapH = ATLAS_SIZE;
    this._uploadedColorSource = track;
    this._uploadedHeightSource = track;
    this._uploadedWaterSource = track;
  }

  syncChunkSlotMap(camera) {
    if (!this.chunked || !this.chunkTrack || this.contextLost) return;
    const gl = this.gl;
    this._chunkOrigin = atlasOriginFor(this.chunkTrack, camera.x, camera.y);
    const data = buildSlotMap(this.chunkTrack, this._chunkOrigin.cx, this._chunkOrigin.cy, this._chunkUploads);
    gl.bindTexture(gl.TEXTURE_2D, this.slotMapTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, SLOT_MAP_SIZE, SLOT_MAP_SIZE, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  clearHud() {
    if (this.hudCtx) {
      this.hudCtx.clearRect(0, 0, SCREEN_W, SCREEN_H);
    }
  }

  _allocDrawItem() {
    if (this._drawPoolIdx < this._drawPool.length) {
      return this._drawPool[this._drawPoolIdx++];
    }
    const obj = {
      kind: '',
      z: 0,
      maxDist: 0,
      sx: 0,
      sy: 0,
      groundSy: 0,
      boulderSy: 0,
      suvSy: 0,
      altitude: 0,
      scale: 0,
      frame: 0,
      size: 0,
      color: null,
      alpha: 1,
      sheet: null,
      scenery: null,
      boulder: null,
      racer: null,
      flagPole: null,
      lightPost: null,
    };
    this._drawPool.push(obj);
    this._drawPoolIdx++;
    return obj;
  }

  _collectSpotlights(camera, racers, weatherMode, lightPosts) {
    const spotlights = this._collectCarSpotlights(camera, racers, weatherMode);
    const lamps = collectLightPostSpots(lightPosts, camera, weatherMode, MAX_SPOTLIGHTS - spotlights.length);
    for (let i = 0; i < lamps.length; i++) spotlights.push(lamps[i]);
    return spotlights;
  }

  _collectCarSpotlights(camera, racers, weatherMode) {
    const spotlights = [];
    const headlightGain = weatherMode && weatherMode.headlights ? (weatherMode.headlightGain || 0.75) : 0;
    if (headlightGain <= 0 || !racers || racers.length === 0) return spotlights;

    const camX = camera.x;
    const camY = camera.y;
    for (let i = 0; i < racers.length && spotlights.length < MAX_CAR_SPOTLIGHTS; i++) {
      const r = racers[i];
      if (!r || r.exploded || r.disconnected || r.headlightsOn === false) continue;
      const rdx = r.x - camX;
      const rdy = r.y - camY;
      if (rdx * rdx + rdy * rdy > 560 * 560) continue;
      const defaultLed = hasRacerCapability(r, 'ledLightBar') || Boolean(r.hasLightBar || (r.spec && r.spec.hasLightBar));
      const beam = runCosmeticHook(
        r,
        'onVisualEffect',
        { racer: r, weatherMode },
        { kind: 'headlightBeam', isLed: defaultLed, gainMult: defaultLed ? 1.2 : 1.0 }
      );
      const isLed = Boolean(beam && beam.isLed);
      const maxDist = isLed ? LIGHTBAR_MAX_DIST : SPOT_MAX_DIST;
      const sinHalf = isLed ? LIGHTBAR_SIN_HALF : SPOT_SIN_HALF;
      const heading = r.heading + (r.visualYaw || 0) * 0.5;
      const ldx = Math.cos(heading);
      const ldy = Math.sin(heading);
      const ox = r.x + ldx * 4.0;
      const oy = r.y + ldy * 4.0;
      const tipX = ox + ldx * maxDist;
      const tipY = oy + ldy * maxDist;
      const px = -ldy * sinHalf * maxDist;
      const py = ldx * sinHalf * maxDist;
      const c1x = tipX + px;
      const c1y = tipY + py;
      const c2x = tipX - px;
      const c2y = tipY - py;
      spotlights.push({
        ox,
        oy,
        oz: (r.z || 0) + LAMP_HEIGHT,
        dx: ldx,
        dy: ldy,
        minX: Math.min(ox, tipX, c1x, c2x),
        maxX: Math.max(ox, tipX, c1x, c2x),
        minY: Math.min(oy, tipY, c1y, c2y),
        maxY: Math.max(oy, tipY, c1y, c2y),
        maxDistSq: isLed ? LIGHTBAR_MAX_DIST_SQ : SPOT_MAX_DIST_SQ,
        invMaxDistSq: isLed ? LIGHTBAR_INV_MAX_DIST_SQ : SPOT_INV_MAX_DIST_SQ,
        cosHalfSq: isLed ? LIGHTBAR_COS_HALF_SQ : SPOT_COS_HALF_SQ,
        invCosSpan: isLed ? LIGHTBAR_INV_COS_SPAN : SPOT_INV_COS_SPAN,
        gain: headlightGain * (isLed ? 1.2 : 1.0),
        isLed,
      });
    }
    return spotlights;
  }

  _evalSpotlightAt(wx, wy, spotlights) {
    let warm = 0;
    let white = 0;
    for (let s = 0; s < spotlights.length; s++) {
      const sp = spotlights[s];
      if (wx < sp.minX || wx > sp.maxX || wy < sp.minY || wy > sp.maxY) continue;
      if (sp.isPool) {
        const c = poolLightAt(sp, wx, wy);
        if (sp.isLed) white += c;
        else warm += c;
        continue;
      }
      const vx = wx - sp.ox;
      const vy = wy - sp.oy;
      const distSq = vx * vx + vy * vy;
      if (distSq > sp.maxDistSq || distSq < 0.25) continue;
      const dot = vx * sp.dx + vy * sp.dy;
      if (dot <= 0) continue;
      const dotSq = dot * dot;
      if (dotSq <= distSq * sp.cosHalfSq) continue;
      const cosRatio = (dotSq / distSq - sp.cosHalfSq) * sp.invCosSpan;
      const distFalloff = 1 - distSq * sp.invMaxDistSq;
      const contrib = distFalloff * distFalloff * (0.28 + 0.72 * cosRatio) * sp.gain;
      if (sp.isLed) white += contrib;
      else warm += contrib;
    }
    let total = warm + white;
    if (total > 1.35) {
      const scale = 1.35 / total;
      warm *= scale;
      white *= scale;
      total = 1.35;
    }
    const out = this._spotEval;
    out.warm = warm;
    out.white = white;
    out.total = total;
    return out;
  }

  /** Flag images: mipmapped so a small, moving striped flag does not shimmer. */
  _getFlagTexture(source) {
    if (!source) return this.whiteTex;
    let tex = this._spriteTexCache.get(source);
    if (tex) return tex;
    const gl = this.gl;
    tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this._spriteTexCache.set(source, tex);
    return tex;
  }

  _flushQuads() {
    if (this.quadVertCount === 0) return;
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.quadBoundTex || this.whiteTex);
    gl.bindVertexArray(this.quadVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadVbo);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.quadData.subarray(0, this.quadVertCount * BILLBOARD_STRIDE));
    gl.drawArrays(gl.TRIANGLES, 0, this.quadVertCount);
    this.quadVertCount = 0;
  }

  /**
   * Any 4-cornered quad (NDC): A top-left (u0,v0), B bottom-left (u0,v1), C top-right (u1,v0),
   * D bottom-right (u1,v1). Used for the waving flag strips.
   */
  _pushQuadPts(tex, ax, ay, bx, by, cx, cy, dx, dy, ndcZ, u0, v0, u1, v1, r, g, b, a, shade, warm, white, fog) {
    if (this.quadBoundTex !== tex || this.quadVertCount + 6 > MAX_BATCH_QUADS * 6) {
      this._flushQuads();
      this.quadBoundTex = tex;
    }
    const d = this.quadData;
    let o = this.quadVertCount * BILLBOARD_STRIDE;
    const verts = this._quadPtsScratch || (this._quadPtsScratch = new Float32Array(24));
    verts[0] = ax; verts[1] = ay; verts[2] = u0; verts[3] = v0;
    verts[4] = bx; verts[5] = by; verts[6] = u0; verts[7] = v1;
    verts[8] = cx; verts[9] = cy; verts[10] = u1; verts[11] = v0;
    verts[12] = cx; verts[13] = cy; verts[14] = u1; verts[15] = v0;
    verts[16] = bx; verts[17] = by; verts[18] = u0; verts[19] = v1;
    verts[20] = dx; verts[21] = dy; verts[22] = u1; verts[23] = v1;
    for (let i = 0; i < 24; i += 4) {
      d[o++] = verts[i]; d[o++] = verts[i + 1]; d[o++] = ndcZ; d[o++] = verts[i + 2]; d[o++] = verts[i + 3];
      d[o++] = r;  d[o++] = g;  d[o++] = b;    d[o++] = a;
      d[o++] = shade; d[o++] = warm; d[o++] = white; d[o++] = fog;
    }
    this.quadVertCount += 6;
  }

  _pushQuad(tex, x0, y0, x1, y1, ndcZ, u0, v0, u1, v1, r, g, b, a, shade, warm, white, fog) {
    if (this.quadBoundTex !== tex || this.quadVertCount + 6 > MAX_BATCH_QUADS * 6) {
      this._flushQuads();
      this.quadBoundTex = tex;
    }
    const d = this.quadData;
    let o = this.quadVertCount * BILLBOARD_STRIDE;

    // Triangle 1: (x0,y0) -> (x0,y1) -> (x1,y0)
    d[o++] = x0; d[o++] = y0; d[o++] = ndcZ; d[o++] = u0; d[o++] = v0;
    d[o++] = r;  d[o++] = g;  d[o++] = b;    d[o++] = a;
    d[o++] = shade; d[o++] = warm; d[o++] = white; d[o++] = fog;

    d[o++] = x0; d[o++] = y1; d[o++] = ndcZ; d[o++] = u0; d[o++] = v1;
    d[o++] = r;  d[o++] = g;  d[o++] = b;    d[o++] = a;
    d[o++] = shade; d[o++] = warm; d[o++] = white; d[o++] = fog;

    d[o++] = x1; d[o++] = y0; d[o++] = ndcZ; d[o++] = u1; d[o++] = v0;
    d[o++] = r;  d[o++] = g;  d[o++] = b;    d[o++] = a;
    d[o++] = shade; d[o++] = warm; d[o++] = white; d[o++] = fog;

    // Triangle 2: (x1,y0) -> (x0,y1) -> (x1,y1)
    d[o++] = x1; d[o++] = y0; d[o++] = ndcZ; d[o++] = u1; d[o++] = v0;
    d[o++] = r;  d[o++] = g;  d[o++] = b;    d[o++] = a;
    d[o++] = shade; d[o++] = warm; d[o++] = white; d[o++] = fog;

    d[o++] = x0; d[o++] = y1; d[o++] = ndcZ; d[o++] = u0; d[o++] = v1;
    d[o++] = r;  d[o++] = g;  d[o++] = b;    d[o++] = a;
    d[o++] = shade; d[o++] = warm; d[o++] = white; d[o++] = fog;

    d[o++] = x1; d[o++] = y1; d[o++] = ndcZ; d[o++] = u1; d[o++] = v1;
    d[o++] = r;  d[o++] = g;  d[o++] = b;    d[o++] = a;
    d[o++] = shade; d[o++] = warm; d[o++] = white; d[o++] = fog;

    this.quadVertCount += 6;
  }

  render(camera, racers, particles, viewport = null, options = null) {
    if (this.contextLost) return;
    const gl = this.gl;

    // Ensure map & water textures stay synchronized if assets/water changed
    const waterLevelMap = options && options.waterLevelMap ? options.waterLevelMap : null;
    if (options && options.chunkTrack) {
      this.setChunkedTrack(options.chunkTrack);
      this.syncChunkSlotMap(camera);
    } else if (
      this._uploadedColorSource !== this.assets.trackMap ||
      this._uploadedHeightSource !== this.assets.trackHeight ||
      this._uploadedWaterSource !== waterLevelMap
    ) {
      this.setMapAssets(this.assets, waterLevelMap);
    }

    const weatherMode = applyLightningFlash(
      withFog(blendDaylight(
        getWeatherMode(options && options.weather, Boolean(options && options.isRain)),
        options ? options.daylight : null,
        options && options.moonIllumination
      ), options && options.morningFog),
      options && options.lightningFlash
    );
    const isRain = weatherMode.isRain;
    const isSnow = Boolean(weatherMode.isSnow || weatherMode.id === 'snow' || weatherMode.id === 'snowstorm');
    const isStorm = Boolean(weatherMode.isStorm || weatherMode.id === 'storm' || weatherMode.id === 'snowstorm');
    const vpX = viewport ? viewport.x : 0;
    const vpY = viewport ? viewport.y : 0;
    const vpW = viewport ? viewport.w : SCREEN_W;
    const vpH = viewport ? viewport.h : SCREEN_H;
    const yScale = vpH / SCREEN_H;
    const baseHorizonY = Math.round(HORIZON_Y * yScale);
    const horizonY = Math.round(baseHorizonY + ((camera.rumbleY || 0) + (camera.pitchY || 0)) * yScale);
    const focalY = camera.focalLength * yScale;
    const focalX = yScale < 0.99 ? camera.focalLength * 0.72 : camera.focalLength;

    // WebGL viewport has origin at bottom-left
    const glVpY = SCREEN_H - vpY - vpH;
    gl.enable(gl.SCISSOR_TEST);
    // Camera roll: render the viewport offscreen, then composite it rotated (step 6).
    const rollXf = viewRollTransform(camera, vpW, vpH);
    const rollTarget = rollXf ? this._getRollTarget(vpW, vpH) : null;
    const useRoll = Boolean(rollTarget && rollTarget.fbo);
    this._rollXf = useRoll ? rollXf : null;
    if (useRoll) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, rollTarget.fbo);
      gl.viewport(0, 0, vpW, vpH);
      gl.scissor(0, 0, vpW, vpH);
    } else {
      gl.viewport(vpX, glVpY, vpW, vpH);
      gl.scissor(vpX, glVpY, vpW, vpH);
    }

    const skyFillRgb = parseCssColor(weatherMode.skyFill);
    gl.depthMask(true);
    gl.clearColor(skyFillRgb[0], skyFillRgb[1], skyFillRgb[2], 1.0);
    gl.clearDepth(1.0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    const fogRgb = weatherMode.fogColor || MODE7.fogColor;
    const fogR = fogRgb[0] / 255;
    const fogG = fogRgb[1] / 255;
    const fogB = fogRgb[2] / 255;

    // -----------------------------------------------------------------------
    // 1. Parallax Skybox
    // -----------------------------------------------------------------------
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.disable(gl.BLEND);
    gl.disable(gl.CULL_FACE);

    gl.useProgram(this.billboardProg);
    gl.uniform1i(this.bLoc.uTex, 0);
    gl.uniform3f(this.bLoc.uFogColor, fogR, fogG, fogB);
    this.quadVertCount = 0;
    this.quadBoundTex = null;

    const skyTopY = horizonY - baseHorizonY;
    const daylight = Number.isFinite(weatherMode.daylight)
      ? clamp(weatherMode.daylight, 0, 1)
      : (options && Number.isFinite(options.daylight) ? clamp(options.daylight, 0, 1) : 1);
    const daySkyId = weatherMode.id || 'clear';
    const nightSkyId = nightSkyWeatherId(weatherMode);
    const sky = getSkyLayers();
    const skyTextures = this._getSkyTextures();
    // Crossfade day ↔ night per layer with the same daylight factor as terrain lighting.
    const nightAlpha = daySkyId === nightSkyId ? 0 : 1 - daylight;
    const moonPhase = options && options.moonPhase;
    const daySky = sky ? (skyLayersForWeather(sky, daySkyId, moonPhase) || sky.clear) : null;
    const nightSky = sky ? (skyLayersForWeather(sky, nightSkyId, moonPhase) || sky.night) : null;
    const daySkyKey = sky && sky[daySkyId] ? daySkyId : 'clear';
    const nightSkyKey = sky && sky[nightSkyId] ? nightSkyId : 'night';

    if (skyTopY > 0) {
      const topRgb = sky
        ? skyTopColor(daySky, nightSky, nightAlpha).map((c) => c / 255)
        : parseCssColor(weatherMode.skyTopFill);
      const y1Ndc = 1.0 - (skyTopY / vpH) * 2.0;
      this._pushQuad(
        this.whiteTex,
        -1.0, 1.0, 1.0, y1Ndc, 0.999,
        0, 0, 1, 1,
        topRgb[0], topRgb[1], topRgb[2], 1.0,
        1.0, 0.0, 0.0, 0.0
      );
    }

    if (skyTextures) {
      const skyDrawH = Math.ceil(SKY_STRIP_H * yScale);
      const sy0Ndc = 1.0 - (skyTopY / vpH) * 2.0;
      const sy1Ndc = 1.0 - ((skyTopY + skyDrawH) / vpH) * 2.0;
      const pushSky = (tex, u0, alpha) => {
        this._pushQuad(
          tex,
          -1.0, sy0Ndc, 1.0, sy1Ndc, 0.999,
          u0, 0.0, u0 + vpW / SKY_STRIP_W, 1.0,
          1.0, 1.0, 1.0, alpha,
          1.0, 0.0, 0.0, 0.0
        );
      };
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      const dayTex = this._skyTextureVariant(skyTextures, daySkyKey, moonPhase);
      const nightTex = this._skyTextureVariant(skyTextures, nightSkyKey, moonPhase);
      const auroraAlpha = skyAllowsAurora(daySkyId)
        ? Math.max(0, Math.min(1, Number(options && options.auroraOpacity) || 0))
        : 0;
      for (const layer of SKY_LAYERS) {
        const u0 = skyLayerScroll(camera.angle, layer.parallax) / SKY_STRIP_W;
        if (nightAlpha < 0.999) pushSky(dayTex[layer.id], u0, 1.0);
        if (nightAlpha > 0.001) pushSky(nightTex[layer.id], u0, nightAlpha);
        if (layer.id === 'sky' && auroraAlpha > 0.001 && skyTextures.aurora) {
          pushSky(skyTextures.aurora, skyLayerScroll(camera.angle, AURORA_PARALLAX) / SKY_STRIP_W, auroraAlpha);
        }
      }
      this._flushQuads();
      gl.disable(gl.BLEND);
    }
    this._flushQuads();
    const skyBands = fogSkyBands(fogOf(weatherMode), horizonY, vpH);
    if (skyBands.length) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      for (const band of skyBands) {
        this._pushQuad(
          this.whiteTex,
          -1.0, 1.0 - (band.y0 / vpH) * 2.0, 1.0, 1.0 - (band.y1 / vpH) * 2.0, 0.999,
          0, 0, 1, 1,
          fogR, fogG, fogB, band.alpha,
          1.0, 0.0, 0.0, 0.0
        );
      }
      this._flushQuads();
      gl.disable(gl.BLEND);
    }

    // -----------------------------------------------------------------------
    // 2. GPU Heightfield Mode 7 Terrain (writes hardware depth buffer)
    // -----------------------------------------------------------------------
    const lightPosts = (options && options.lightPosts) || null;
    const spotlights = this._collectSpotlights(camera, racers, weatherMode, lightPosts);
    const timeSec = (options && options.time) || 0;
    const fx = Math.cos(camera.angle);
    const fy = Math.sin(camera.angle);
    const rx = -fy;
    const ry = fx;

    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(true);
    gl.disable(gl.BLEND);

    gl.useProgram(this.terrainProg);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.trackColorTex);
    gl.uniform1i(this.tLoc.uColorTex, 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.trackHeightWaterTex);
    gl.uniform1i(this.tLoc.uHeightWaterTex, 1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.slotMapTex || this.trackColorTex);
    if (this.tLoc.uSlotMap) gl.uniform1i(this.tLoc.uSlotMap, 2);
    if (this.tLoc.uChunked) gl.uniform1f(this.tLoc.uChunked, this.chunked ? 1 : 0);
    if (this.tLoc.uChunkOrigin) {
      const origin = this._chunkOrigin || { cx: 0, cy: 0 };
      gl.uniform2f(this.tLoc.uChunkOrigin, origin.cx, origin.cy);
    }

    gl.uniform3f(this.tLoc.uCamPos, camera.x, camera.y, camera.z);
    gl.uniform4f(this.tLoc.uCamBasis, fx, fy, rx, ry);
    gl.uniform4f(this.tLoc.uProj, vpW, vpH, focalX, focalY);
    gl.uniform2f(this.tLoc.uProj2, horizonY, MODE7.fovScale);
    gl.uniform2f(this.tLoc.uMapSize, this.mapW, this.mapH);
    gl.uniform1f(this.tLoc.uMaxHeight, this.maxHeight);
    gl.uniform1f(this.tLoc.uInvMaxH, 0.22 / this.maxHeight);
    gl.uniform1f(this.tLoc.uWavePhase, timeSec * 2.6);
    gl.uniform1f(this.tLoc.uIsRain, isRain ? 1.0 : 0.0);
    gl.uniform1f(this.tLoc.uIsIce, (weatherMode.id === 'snow' || weatherMode.id === 'snowstorm') ? 1.0 : 0.0);
    gl.uniform1f(this.tLoc.uIsHell, weatherMode.id === 'hell' ? 1.0 : 0.0);
    gl.uniform1f(this.tLoc.uAmbient, weatherMode.ambient);
    const viewFog = fogOf(weatherMode);
    gl.uniform1f(this.tLoc.uFogStart, viewFog.start);
    gl.uniform1f(this.tLoc.uFogRange, viewFog.range);
    gl.uniform1f(this.tLoc.uFogMax, viewFog.max);
    gl.uniform3f(this.tLoc.uFogColor, fogR, fogG, fogB);

    const spotCount = spotlights.length;
    gl.uniform1i(this.tLoc.uSpotCount, spotCount);
    if (spotCount > 0) {
      for (let s = 0; s < spotCount; s++) {
        const sp = spotlights[s];
        const o4 = s * 4;
        const o3 = s * 3;
        this._spotOriginDir[o4] = sp.ox;
        this._spotOriginDir[o4 + 1] = sp.oy;
        this._spotOriginDir[o4 + 2] = sp.dx;
        this._spotOriginDir[o4 + 3] = sp.dy;
        this._spotParams[o4] = sp.maxDistSq;
        if (sp.isPool) {
          this._spotParams[o4 + 1] = sp.invA2;
          this._spotParams[o4 + 2] = sp.invB2;
          this._spotParams[o4 + 3] = 0;
          this._spotLamp[o3] = sp.lampX;
          this._spotLamp[o3 + 1] = sp.lampY;
        } else {
          this._spotParams[o4 + 1] = sp.invMaxDistSq;
          this._spotParams[o4 + 2] = sp.cosHalfSq;
          this._spotParams[o4 + 3] = sp.invCosSpan;
          this._spotLamp[o3] = sp.ox - sp.dx * STRUCT_LAMP_SETBACK;
          this._spotLamp[o3 + 1] = sp.oy - sp.dy * STRUCT_LAMP_SETBACK;
        }
        this._spotLamp[o3 + 2] = sp.oz;
        this._spotFlags[o4] = sp.gain;
        this._spotFlags[o4 + 1] = sp.isLed ? 1.0 : 0.0;
        this._spotFlags[o4 + 2] = sp.isPool ? 1.0 : 0.0;
        this._spotFlags[o4 + 3] = 0.0;
      }
      gl.uniform4fv(this.tLoc.uSpotOriginDir, this._spotOriginDir);
      gl.uniform4fv(this.tLoc.uSpotParams, this._spotParams);
      gl.uniform4fv(this.tLoc.uSpotFlags, this._spotFlags);
    }

    gl.bindVertexArray(this.terrainVao);
    gl.drawArrays(gl.TRIANGLES, 0, 6);

    // 2b. Textured 3D map structures (depth-tested against terrain, occlude billboards)
    if (options && options.structures && options.structures.length) {
      this._renderStructures(options.structures, camera, vpW, vpH, focalX, focalY, horizonY, weatherMode, fogR, fogG, fogB, spotCount);
    }

    // -----------------------------------------------------------------------
    // 3. Hardware Depth-Tested Billboards, Ground Shadows, & 3D Particles
    // -----------------------------------------------------------------------
    const boulders = options && options.boulders ? options.boulders : null;
    const scenery = options && options.scenery ? options.scenery : null;
    this._rivalRacerId = (options && options.rivalRacerId) || null;
    // Parked dummy cars draw through the racer sprite path (but cast no headlights)
    const dummyCars = options && options.dummyCars;
    const billboardRacers = dummyCars && dummyCars.length ? racers.concat(dummyCars) : racers;
    // Flag poles join the billboard depth sort; their cloth animates with the frame time
    this._frameFlagPoles = (options && options.flagPoles) || null;
    this._frameLightPosts = lightPosts;
    this._frameTime = timeSec;
    this._frameVehicleFx = (options && options.vehicleFx) || null;
    this._framePoiMarkers = (options && options.poiMarkers) || null;
    this._renderBillboards(
      camera,
      horizonY,
      billboardRacers,
      particles,
      vpX,
      vpY,
      vpW,
      vpH,
      focalX,
      focalY,
      yScale,
      boulders,
      scenery,
      weatherMode,
      spotlights,
      fogR,
      fogG,
      fogB
    );

    // -----------------------------------------------------------------------
    // 4. Radial Focal-Point Speed-Line Particles (>90 MPH, tilted by nose/turn/drift)
    // -----------------------------------------------------------------------
    this._renderSpeedLines(camera, horizonY, particles, vpW, vpH, yScale);

    // -----------------------------------------------------------------------
    // 5. Falling Rain Streaks Overlay
    // -----------------------------------------------------------------------
    if (isRain) {
      this._renderRainOverlay(vpW, vpH, camera.angle, timeSec, isStorm);
    } else if (isSnow) {
      this._renderSnowOverlay(vpW, vpH, camera.angle, timeSec, weatherMode.id === 'snowstorm');
    }
    if (weatherMode.lightningFlash > 0.001) {
      this._renderLightningFlash(vpW, vpH, weatherMode.lightningFlash);
    }

    // -----------------------------------------------------------------------
    // 6. Camera roll composite (offscreen viewport -> rotated into the canvas)
    // -----------------------------------------------------------------------
    if (useRoll) {
      this._compositeRoll(rollTarget, rollXf, vpX, glVpY, vpW, vpH);
    }

    gl.bindVertexArray(null);
    gl.disable(gl.SCISSOR_TEST);
  }

  _renderBillboards(
    camera,
    horizonY,
    racers,
    particles,
    vpX,
    vpY,
    vpW,
    vpH,
    focalX,
    focalY,
    yScale,
    boulders,
    scenery,
    weatherMode,
    spotlights,
    fogR,
    fogG,
    fogB
  ) {
    const gl = this.gl;
    const ambient = weatherMode.ambient;
    const spotCount = spotlights.length;
    const viewFog = fogOf(weatherMode);
    const lampNight = lightPostNightLevel(weatherMode);

    const camX = camera.x;
    const camY = camera.y;
    const camZ = camera.z;
    const fovScale = MODE7.fovScale;
    const fx = Math.cos(camera.angle);
    const fy = Math.sin(camera.angle);
    const rx = -fy;
    const ry = fx;

    const drawList = this._drawList;
    drawList.length = 0;
    this._drawPoolIdx = 0;

    // Collect scenery sprites
    if (scenery && scenery.length > 0) {
      const snowId = weatherMode && weatherMode.id;
      const bSheet = snowCoverSheet(this.assets.boulderSheet, snowId);
      const tSheet = snowCoverSheet(this.assets.treeSheet, snowId);
      const gSheet = snowCoverSheet(this.assets.grassTuftSheet, snowId);
      for (let i = 0; i < scenery.length; i++) {
        const s = scenery[i];
        const dx = s.x - camX;
        const dy = s.y - camY;
        const z = dx * fx + dy * fy;
        let maxDist = 440;
        let sheet = bSheet;
        if (s.type === SCENERY_TYPES.TREE) {
          maxDist = 455;
          sheet = tSheet;
        } else if (s.type === SCENERY_TYPES.GRASS_TUFT) {
          maxDist = 290;
          sheet = gSheet;
        }
        if (!sheet || z < 6 || z > maxDist) continue;
        const lat = dx * rx + dy * ry;
        const sx = vpW * 0.5 + (lat * focalX) / (z * fovScale);
        if (sx < -140 || sx > vpW + 140) continue;

        const it = this._allocDrawItem();
        it.kind = 'scenery';
        it.z = z;
        it.maxDist = maxDist;
        it.sx = sx;
        it.groundSy = horizonY + ((camZ - s.groundZ) * focalY) / z;
        it.scale = (50 * yScale) / z;
        it.sheet = sheet;
        it.scenery = s;
        drawList.push(it);
      }
    }

    // Collect dynamic boulders
    if (boulders && boulders.length > 0 && this.assets.boulderSheet) {
      for (let i = 0; i < boulders.length; i++) {
        const b = boulders[i];
        if (b.despawned) continue;
        const dx = b.x - camX;
        const dy = b.y - camY;
        const z = dx * fx + dy * fy;
        if (z < 6 || z > 440) continue;
        const lat = dx * rx + dy * ry;
        const sx = vpW * 0.5 + (lat * focalX) / (z * fovScale);
        if (sx < -140 || sx > vpW + 140) continue;

        const it = this._allocDrawItem();
        it.kind = 'boulder';
        it.z = z;
        it.sx = sx;
        it.groundSy = horizonY + ((camZ - b.groundZ) * focalY) / z;
        it.boulderSy = horizonY + ((camZ - b.z) * focalY) / z;
        it.altitude = Math.max(0, b.z - b.groundZ);
        it.scale = (50 * yScale) / z;
        it.boulder = b;
        drawList.push(it);
      }
    }

    // Collect racers
    for (let i = 0; i < racers.length; i++) {
      const r = racers[i];
      const dx = r.x - camX;
      const dy = r.y - camY;
      const z = dx * fx + dy * fy;
      if (z < 6 || z > 460) continue;
      const lat = dx * rx + dy * ry;
      const sx = vpW * 0.5 + (lat * focalX) / (z * fovScale);
      if (sx < -150 || sx > vpW + 150) continue;

      const camToRacer = Math.atan2(dy, dx);
      const displayHeading = r.heading + (r.visualYaw || 0);
      const rel = normalizeAngle(camToRacer - displayHeading);
      const frame = Math.round((rel / (Math.PI * 2)) * SPRITE_SHEET.frames) % SPRITE_SHEET.frames;

      const it = this._allocDrawItem();
      it.kind = 'racer';
      it.viewYaw = rel;
      it.z = z;
      it.sx = sx;
      it.groundSy = horizonY + ((camZ - r.groundZ) * focalY) / z;
      it.suvSy = horizonY + ((camZ - r.z) * focalY) / z;
      it.altitude = Math.max(0, r.z - r.groundZ);
      it.scale = (50 * yScale) / z;
      it.frame = frame;
      it.racer = r;
      it.trailerSheet = null;
      it.worldX = r.x;
      it.worldY = r.y;
      drawList.push(it);
      if (r.trailerLength > 0 && !r.exploded && this.assets && this.assets.trailerSheets) {
        const sheetImg = this.assets.trailerSheets[r.trailerSheetKey] || this.assets.trailerSheets.small;
        if (sheetImg) {
          const pose = trailerWorldPose(r);
          const tdx = pose.x - camX;
          const tdy = pose.y - camY;
          const tz = tdx * fx + tdy * fy;
          if (tz >= 6 && tz <= 460) {
            const tlat = tdx * rx + tdy * ry;
            const tsx = vpW * 0.5 + (tlat * focalX) / (tz * fovScale);
            const camToTrailer = Math.atan2(tdy, tdx);
            const tRel = normalizeAngle(camToTrailer - pose.heading);
            let tFrame = Math.round((tRel / (Math.PI * 2)) * SPRITE_SHEET.frames) % SPRITE_SHEET.frames;
            if (tFrame < 0) tFrame += SPRITE_SHEET.frames;
            const trailer = this._allocDrawItem();
            trailer.kind = 'racer';
            trailer.z = tz;
            trailer.sx = tsx;
            trailer.groundSy = horizonY + ((camZ - pose.groundZ) * focalY) / tz;
            trailer.suvSy = trailer.groundSy;
            trailer.altitude = 0;
            trailer.scale = (46 * yScale) / tz;
            trailer.frame = tFrame;
            trailer.racer = r;
            trailer.trailerSheet = sheetImg;
            trailer.worldX = pose.x;
            trailer.worldY = pose.y;
            drawList.push(trailer);
          }
        }
      }
    }

    // Collect flag poles (pole + waving cloth drawn as one item)
    const flagPoles = this._frameFlagPoles;
    if (flagPoles && flagPoles.length > 0) {
      for (let i = 0; i < flagPoles.length; i++) {
        const pole = flagPoles[i];
        const dx = pole.x - camX;
        const dy = pole.y - camY;
        const z = dx * fx + dy * fy;
        if (z < 6 || z > 460) continue;
        const lat = dx * rx + dy * ry;
        const sx = vpW * 0.5 + (lat * focalX) / (z * fovScale);
        const reach = (pole.flagLength * focalX) / (z * fovScale);
        if (sx + reach < -20 || sx - reach > vpW + 20) continue;

        const it = this._allocDrawItem();
        it.kind = 'flagpole';
        it.z = z;
        it.sx = sx;
        it.groundSy = horizonY + ((camZ - pole.groundZ) * focalY) / z;
        it.flagPole = pole;
        drawList.push(it);
      }
    }

    // Collect light posts (post + lamp head drawn as one item, sorted at the base)
    const lightPosts = this._frameLightPosts;
    if (lightPosts && lightPosts.length > 0) {
      for (let i = 0; i < lightPosts.length; i++) {
        const post = lightPosts[i];
        const dx = post.x - camX;
        const dy = post.y - camY;
        const z = dx * fx + dy * fy;
        if (z < 6 || z > 460) continue;
        const lat = dx * rx + dy * ry;
        const sx = vpW * 0.5 + (lat * focalX) / (z * fovScale);
        const reach = ((post.height + lampHeadSize(post)) * focalX) / (z * fovScale);
        if (sx + reach < -20 || sx - reach > vpW + 20) continue;

        const it = this._allocDrawItem();
        it.kind = 'lightpost';
        it.z = z;
        it.sx = sx;
        it.groundSy = horizonY + ((camZ - post.groundZ) * focalY) / z;
        it.lightPost = post;
        drawList.push(it);
      }
    }

    // Collect 3D particles
    for (let i = 0; i < particles.length; i++) {
      const p = particles[i];
      if (p.kind === 'speedline') continue;
      const dx = p.x - camX;
      const dy = p.y - camY;
      const z = dx * fx + dy * fy;
      if (z < 6 || z > 360) continue;
      const lat = dx * rx + dy * ry;
      const sx = vpW * 0.5 + (lat * focalX) / (z * fovScale);
      if (sx < -20 || sx > vpW + 20) continue;

      const it = this._allocDrawItem();
      it.kind = 'particle';
      it.z = z;
      it.sx = sx;
      it.sy = horizonY + ((camZ - p.z) * focalY) / z;
      it.size = Math.max(1.5, (p.size * 28 * yScale) / z);
      it.color = p.color;
      it.alpha = clamp(p.life / p.maxLife, 0, 1);
      drawList.push(it);
    }
    if (this._frameVehicleFx) {
      this._frameVehicleFx.forEachParticle((p) => {
        const dx = p.x - camX;
        const dy = p.y - camY;
        const z = dx * fx + dy * fy;
        if (z < 6 || z > 360) return;
        const lat = dx * rx + dy * ry;
        const sx = vpW * 0.5 + (lat * focalX) / (z * fovScale);
        if (sx < -20 || sx > vpW + 20) return;
        const it = this._allocDrawItem();
        it.kind = 'particle';
        it.z = z;
        it.sx = sx;
        it.sy = horizonY + ((camZ - p.z) * focalY) / z;
        it.size = Math.max(1.5, (p.size * 28 * yScale) / z);
        it.color = p.color;
        it.alpha = p.alpha;
        drawList.push(it);
      });
    }

    const vehicleFx = this._frameVehicleFx;
    const poiMarkers = this._framePoiMarkers;
    if (drawList.length === 0 && !(poiMarkers && poiMarkers.markCount)
      && !(vehicleFx && (vehicleFx.markCount || vehicleFx.stainCount))) return;

    // Painter's algorithm: farthest first for proper alpha blending
    drawList.sort((a, b) => b.z - a.z);

    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(false);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

    gl.useProgram(this.billboardProg);
    gl.uniform1i(this.bLoc.uTex, 0);
    gl.uniform3f(this.bLoc.uFogColor, fogR, fogG, fogB);
    this.quadVertCount = 0;
    this.quadBoundTex = null;

    const invW = 2.0 / vpW;
    const invH = 2.0 / vpH;
    const toNdcX = (x) => x * invW - 1.0;
    const toNdcY = (y) => 1.0 - y * invH;

    // POI rings, then tyre marks, lie on the ground under every billboard and shadow
    for (const marks of [poiMarkers, vehicleFx]) {
      if (!marks) continue;
      marks.forEachVisibleMark(camera, vpW, vpH, focalX, focalY, horizonY, (q) => {
        const fog = fogAt(viewFog, q.z);
        const spot = spotCount > 0 ? this._evalSpotlightAt(q.wx, q.wy, spotlights) : null;
        const shade = Math.min(1, Math.max(q.minLight, ambient + (1 - ambient) * (spot ? Math.min(1, spot.total) : 0)));
        this._pushQuadPts(
          q.round ? this.shadowTex : this.whiteTex,
          toNdcX(q.ax), toNdcY(q.ay),
          toNdcX(q.bx), toNdcY(q.by),
          toNdcX(q.cx), toNdcY(q.cy),
          toNdcX(q.dx), toNdcY(q.dy),
          depthFromZ(Math.max(4.01, q.z - (3.0 + q.z * 0.03))),
          0, 0, 1, 1,
          q.rgb[0] / 255, q.rgb[1] / 255, q.rgb[2] / 255, q.alpha,
          shade, 0, 0, fog
        );
      });
    }

    // Collect online nameplates to draw on #hud-canvas after WebGL flush
    let nameplates = null;

    for (let i = 0; i < drawList.length; i++) {
      const item = drawList[i];
      if (item.kind === 'particle') {
        const half = item.size * 0.5;
        const rgb = parseCssColor(item.color);
        const ndcZ = depthFromZ(Math.max(4.01, item.z - 2.0));
        this._pushQuad(
          this.whiteTex,
          toNdcX(item.sx - half),
          toNdcY(item.sy - half),
          toNdcX(item.sx + half),
          toNdcY(item.sy + half),
          ndcZ,
          0, 0, 1, 1,
          rgb[0], rgb[1], rgb[2], item.alpha * 0.85 * fogShadow(viewFog, item.z),
          1.0, 0.0, 0.0, 0.0
        );
      } else if (item.kind === 'boulder') {
        const b = item.boulder;
        const bSheet = snowCoverSheet(this.assets.boulderSheet, weatherMode && weatherMode.id);
        const dw = bSheet.frameW * item.scale * b.size;
        const dh = bSheet.frameH * item.scale * b.size;
        const drawX = Math.round(item.sx - dw * 0.5);
        const drawY = Math.round(item.boulderSy - dh * 0.88);
        const drawW = Math.round(dw);
        const drawH = Math.round(dh);
        if (drawX + drawW <= 0 || drawX >= vpW) continue;

        const shadowCenterY = item.groundSy - 1.5 * item.scale * b.size;
        const fadeAlpha = (b.hit && b.stoppedTimer > 0.65)
          ? clamp((1.0 - b.stoppedTimer) / 0.35, 0, 1)
          : 1;

        const shadowShrink = 1 / (1 + item.altitude * 0.05);
        const shadowAlpha = clamp(0.45 * shadowShrink, 0.14, 0.45) * fadeAlpha * fogShadow(viewFog, item.z);
        const shRx = dw * 0.36 * shadowShrink;
        const shRy = dh * 0.12 * shadowShrink;
        const ndcZShadow = depthFromZ(Math.max(4.01, item.z - (3.0 + item.z * 0.03)));
        this._pushQuad(
          this.shadowTex,
          toNdcX(item.sx - shRx),
          toNdcY(shadowCenterY - shRy),
          toNdcX(item.sx + shRx),
          toNdcY(shadowCenterY + shRy),
          ndcZShadow,
          0, 0, 1, 1,
          8 / 255, 10 / 255, 16 / 255, shadowAlpha,
          1.0, 0.0, 0.0, 0.0
        );

        const bFog = fogAt(viewFog, item.z);
        const bSpot = spotCount > 0 ? this._evalSpotlightAt(b.x, b.y, spotlights) : null;
        const bWarm = bSpot ? bSpot.warm : 0;
        const bWhite = bSpot ? bSpot.white : 0;
        const bTotal = bSpot ? bSpot.total : 0;
        const bReveal = bTotal > 1.0 ? 1.0 : bTotal;
        const bShade = Math.min(1.0, ambient + (1 - ambient) * bReveal);

        const frameIdx = b.variant % bSheet.frames;
        const u0 = frameIdx / bSheet.frames;
        const u1 = (frameIdx + 1) / bSheet.frames;
        const ndcZ = depthFromZ(Math.max(4.01, item.z - (2.2 + item.z * 0.025)));
        this._pushQuad(
          this._getSpriteTexture(bSheet.canvas),
          toNdcX(drawX),
          toNdcY(drawY),
          toNdcX(drawX + drawW),
          toNdcY(drawY + drawH),
          ndcZ,
          u0, 0, u1, 1,
          1.0, 1.0, 1.0, fadeAlpha,
          bShade, bWarm, bWhite, bFog
        );
      } else if (item.kind === 'flagpole') {
        const pole = item.flagPole;
        const z = item.z;
        const pFog = fogAt(viewFog, z);
        const pSpot = spotCount > 0 ? this._evalSpotlightAt(pole.x, pole.y, spotlights) : null;
        const pWarm = pSpot ? pSpot.warm : 0;
        const pWhite = pSpot ? pSpot.white : 0;
        const pTotal = pSpot ? pSpot.total : 0;
        const pShade = Math.min(1.0, ambient + (1 - ambient) * (pTotal > 1.0 ? 1.0 : pTotal));

        // Small contact shadow, then a two-tone pole (lit left, shaded right) and a gold finial
        const pxPerUnit = focalX / (z * fovScale);
        const topSy = horizonY + ((camZ - (pole.groundZ + pole.height)) * focalY) / z;
        const halfW = Math.max(0.5, FLAG_POLE_VISUAL_RADIUS * pxPerUnit);
        const shR = Math.max(1, 2.2 * pxPerUnit);
        this._pushQuad(
          this.shadowTex,
          toNdcX(item.sx - shR), toNdcY(item.groundSy - shR * 0.35),
          toNdcX(item.sx + shR), toNdcY(item.groundSy + shR * 0.35),
          depthFromZ(Math.max(4.01, z - (3.0 + z * 0.03))),
          0, 0, 1, 1,
          8 / 255, 10 / 255, 16 / 255, 0.38 * fogShadow(viewFog, z),
          1.0, 0.0, 0.0, 0.0
        );
        const poleZ = depthFromZ(Math.max(4.01, z - 0.6));
        this._pushQuad(
          this.whiteTex,
          toNdcX(item.sx - halfW), toNdcY(topSy), toNdcX(item.sx), toNdcY(item.groundSy),
          poleZ, 0, 0, 1, 1,
          0.88, 0.9, 0.94, 1.0,
          pShade, pWarm, pWhite, pFog
        );
        this._pushQuad(
          this.whiteTex,
          toNdcX(item.sx), toNdcY(topSy), toNdcX(item.sx + halfW), toNdcY(item.groundSy),
          poleZ, 0, 0, 1, 1,
          0.56, 0.6, 0.66, 1.0,
          pShade, pWarm, pWhite, pFog
        );
        const finR = Math.max(0.75, FLAG_FINIAL_RADIUS * pxPerUnit);
        this._pushQuad(
          this.whiteTex,
          toNdcX(item.sx - finR), toNdcY(topSy - finR * 1.6), toNdcX(item.sx + finR), toNdcY(topSy + finR * 0.4),
          poleZ, 0, 0, 1, 1,
          0.95, 0.78, 0.3, 1.0,
          pShade, pWarm, pWhite, pFog
        );

        // Cloth: FLAG_STRIPS trapezoids between projected vertical edges
        const entry = getFlagImage(pole.image);
        if (entry && entry.loaded && entry.image) {
          const tex = this._getFlagTexture(entry.image);
          const pts = (this._flagPts = computeFlagCloth(pole, this._frameTime || 0, flagAspect(entry), this._flagPts));
          const proj = this._flagProj || (this._flagProj = []);
          for (let k = 0; k < pts.length; k++) {
            const p = pts[k];
            const pdx = p.x - camX;
            const pdy = p.y - camY;
            const pz = pdx * fx + pdy * fy;
            let e = proj[k];
            if (!e) e = proj[k] = { ok: false, z: 0, x: 0, top: 0, bot: 0 };
            e.ok = pz > 4.5;
            if (!e.ok) continue;
            e.z = pz;
            e.x = toNdcX(vpW * 0.5 + ((pdx * rx + pdy * ry) * focalX) / (pz * fovScale));
            e.top = toNdcY(horizonY + ((camZ - p.zTop) * focalY) / pz);
            e.bot = toNdcY(horizonY + ((camZ - p.zBot) * focalY) / pz);
          }
          for (let k = 0; k < pts.length - 1; k++) {
            const a = proj[k];
            const b = proj[k + 1];
            if (!a.ok || !b.ok) continue;
            const ripple = Math.min(1.0, (pts[k].shade + pts[k + 1].shade) * 0.5);
            this._pushQuadPts(
              tex,
              a.x, a.top, a.x, a.bot, b.x, b.top, b.x, b.bot,
              depthFromZ(Math.max(4.01, Math.min(a.z, b.z) - 0.8)),
              pts[k].u, 0, pts[k + 1].u, 1,
              ripple, ripple, ripple, 1.0,
              pShade, pWarm, pWhite, pFog
            );
          }
        }
      } else if (item.kind === 'lightpost') {
        const post = item.lightPost;
        const z = item.z;
        const lFog = fogAt(viewFog, z);
        const lSpot = spotCount > 0 ? this._evalSpotlightAt(post.x, post.y, spotlights) : null;
        const lWarm = lSpot ? lSpot.warm : 0;
        const lWhite = lSpot ? lSpot.white : 0;
        const lTotal = lSpot ? lSpot.total : 0;
        const lShade = Math.min(1.0, ambient + (1 - ambient) * (lTotal > 1.0 ? 1.0 : lTotal));

        const topSy = horizonY + ((camZ - post.topZ) * focalY) / z;
        const pxBase = focalX / (z * fovScale);
        const halfW = Math.max(0.5, LIGHT_POST_VISUAL_RADIUS * pxBase);
        const shR = Math.max(1, 2.4 * pxBase);
        this._pushQuad(
          this.shadowTex,
          toNdcX(item.sx - shR), toNdcY(item.groundSy - shR * 0.35),
          toNdcX(item.sx + shR), toNdcY(item.groundSy + shR * 0.35),
          depthFromZ(Math.max(4.01, z - (3.0 + z * 0.03))),
          0, 0, 1, 1,
          8 / 255, 10 / 255, 16 / 255, 0.38 * fogShadow(viewFog, z),
          1.0, 0.0, 0.0, 0.0
        );
        // Two-tone post (lit left, shaded right)
        const postZ = depthFromZ(Math.max(4.01, z - 0.3));
        this._pushQuad(
          this.whiteTex,
          toNdcX(item.sx - halfW), toNdcY(topSy), toNdcX(item.sx), toNdcY(item.groundSy),
          postZ, 0, 0, 1, 1,
          0.5, 0.53, 0.58, 1.0,
          lShade, lWarm, lWhite, lFog
        );
        this._pushQuad(
          this.whiteTex,
          toNdcX(item.sx), toNdcY(topSy), toNdcX(item.sx + halfW), toNdcY(item.groundSy),
          postZ, 0, 0, 1, 1,
          0.3, 0.32, 0.36, 1.0,
          lShade, lWarm, lWhite, lFog
        );

        // Lamp image: a flat panel facing the post heading, tipped down by its pitch. The front
        // is full bright while the lamp is on; the back is the dark housing.
        const entry = getLightImage(post.image);
        const hasImg = entry && entry.loaded && entry.image;
        const panel = (this._lampPanel = lampPanelGeometry(post, lampHeadAspect(entry), this._lampPanel));
        const pp = this._lampPanelProj || (this._lampPanelProj = [{}, {}, {}, {}]);
        let panelOk = true;
        for (let k = 0; k < 4; k++) {
          const c = panel.corners[k];
          const pdx = c.x - camX;
          const pdy = c.y - camY;
          const pz = pdx * fx + pdy * fy;
          if (pz <= 4.5) {
            panelOk = false;
            break;
          }
          pp[k].x = toNdcX(vpW * 0.5 + ((pdx * rx + pdy * ry) * focalX) / (pz * fovScale));
          pp[k].y = toNdcY(horizonY + ((camZ - c.z) * focalY) / pz);
        }
        if (!panelOk) continue;
        const front = lampPanelFacing(panel, camX, camY, camZ);
        const glow = front ? Math.min(1, lightPostGain(post, lampNight) / LAMP_GAIN) : 0;
        const headShade = Math.max(lShade, glow);
        const tint = front ? 1.0 : 0.4;
        const pcz = (panel.cx - camX) * fx + (panel.cy - camY) * fy;
        this._pushQuadPts(
          hasImg ? this._getFlagTexture(entry.image) : this.whiteTex,
          pp[0].x, pp[0].y, pp[2].x, pp[2].y, pp[1].x, pp[1].y, pp[3].x, pp[3].y,
          depthFromZ(Math.max(4.01, pcz - 0.5)),
          0, 0, 1, 1,
          tint, (hasImg ? 1.0 : 0.86) * tint, (hasImg ? 1.0 : 0.55) * tint, 1.0,
          headShade, glow > 0 ? 0 : lWarm, glow > 0 ? 0 : lWhite, lFog
        );
      } else if (item.kind === 'scenery') {
        const s = item.scenery;
        const sheet = item.sheet;
        const isTree = s.type === SCENERY_TYPES.TREE;
        const isGrass = s.type === SCENERY_TYPES.GRASS_TUFT;
        const spriteScale = isTree ? s.size * 1.45 : isGrass ? s.size * 0.85 : s.size;
        const dw = sheet.frameW * item.scale * spriteScale;
        const dh = sheet.frameH * item.scale * spriteScale;
        const anchorRatio = isTree ? 0.94 : 0.88;
        const drawX = Math.round(item.sx - dw * 0.5);
        const drawY = Math.round(item.groundSy - dh * anchorRatio);
        const drawW = Math.round(dw);
        const drawH = Math.round(dh);
        if (drawX + drawW <= 0 || drawX >= vpW) continue;

        const fadeStart = item.maxDist - 55;
        const distAlpha = item.z > fadeStart ? clamp((item.maxDist - item.z) / 55, 0, 1) : 1;

        if (!isGrass) {
          const shadowCenterY = item.groundSy - 1.2 * item.scale * spriteScale;
          const shRx = dw * (isTree ? 0.34 : 0.36);
          const shRy = dh * (isTree ? 0.08 : 0.12);
          const ndcZShadow = depthFromZ(Math.max(4.01, item.z - (3.0 + item.z * 0.03)));
          this._pushQuad(
            this.shadowTex,
            toNdcX(item.sx - shRx),
            toNdcY(shadowCenterY - shRy),
            toNdcX(item.sx + shRx),
            toNdcY(shadowCenterY + shRy),
            ndcZShadow,
            0, 0, 1, 1,
            8 / 255, (isTree ? 12 : 10) / 255, (isTree ? 10 : 16) / 255, (isTree ? 0.36 : 0.42) * distAlpha * fogShadow(viewFog, item.z),
            1.0, 0.0, 0.0, 0.0
          );
        }

        const sFog = fogAt(viewFog, item.z);
        const sSpot = spotCount > 0 ? this._evalSpotlightAt(s.x, s.y, spotlights) : null;
        const sWarm = sSpot ? sSpot.warm : 0;
        const sWhite = sSpot ? sSpot.white : 0;
        const sTotal = sSpot ? sSpot.total : 0;
        const sReveal = sTotal > 1.0 ? 1.0 : sTotal;
        const sShade = Math.min(1.0, ambient + (1 - ambient) * sReveal);

        const frameIdx = s.variant % sheet.frames;
        const u0 = frameIdx / sheet.frames;
        const u1 = (frameIdx + 1) / sheet.frames;
        const ndcZ = depthFromZ(Math.max(4.01, item.z - (2.2 + item.z * 0.025)));
        this._pushQuad(
          this._getSpriteTexture(sheet.canvas),
          toNdcX(drawX),
          toNdcY(drawY),
          toNdcX(drawX + drawW),
          toNdcY(drawY + drawH),
          ndcZ,
          u0, 0, u1, 1,
          1.0, 1.0, 1.0, distAlpha,
          sShade, sWarm, sWhite, sFog
        );
      } else {
        // Racer
        const r = item.racer;
        const isTrailer = Boolean(item.trailerSheet);
        const sheet = item.trailerSheet || getRacerSpriteSheet(this.assets, r);
        if (!sheet) continue;
        const dw = SPRITE_SHEET.frameW * item.scale;
        const dh = SPRITE_SHEET.frameH * item.scale;
        const bounce = !isTrailer && r.bounceOffset ? r.bounceOffset * item.scale : 0;
        const drawX = Math.round(item.sx - dw * 0.5);
        const drawY = Math.round(item.suvSy - dh * 0.86 - bounce);
        const drawW = Math.round(dw);
        const drawH = Math.round(dh);
        if (drawX + drawW <= 0 || drawX >= vpW) continue;

        const shadowCenterY = item.groundSy - 2 * item.scale;
        const ndcZShadow = depthFromZ(Math.max(4.01, item.z - (3.2 + item.z * 0.03)));

        if (r.exploded) {
          if (r.dnfReason !== DNF_REASONS.QUIT) {
            const shRx = dw * 0.42;
            const shRy = dh * 0.16;
            this._pushQuad(
              this.shadowTex,
              toNdcX(item.sx - shRx),
              toNdcY(shadowCenterY - shRy),
              toNdcX(item.sx + shRx),
              toNdcY(shadowCenterY + shRy),
              ndcZShadow,
              0, 0, 1, 1,
              18 / 255, 12 / 255, 10 / 255, 0.78 * fogShadow(viewFog, item.z),
              1.0, 0.0, 0.0, 0.0
            );
          }
        } else {
          const shadowShrink = 1 / (1 + item.altitude * 0.045);
          const shadowAlpha = clamp(0.48 * shadowShrink, 0.14, 0.48) * fogShadow(viewFog, item.z);
          const shRx = dw * 0.34 * shadowShrink;
          const shRy = dh * 0.11 * shadowShrink;
          this._pushQuad(
            this.shadowTex,
            toNdcX(item.sx - shRx),
            toNdcY(shadowCenterY - shRy),
            toNdcX(item.sx + shRx),
            toNdcY(shadowCenterY + shRy),
            ndcZShadow,
            0, 0, 1, 1,
            8 / 255, 10 / 255, 16 / 255, shadowAlpha,
            1.0, 0.0, 0.0, 0.0
          );

          const ndcZ = depthFromZ(Math.max(4.01, item.z - (2.5 + item.z * 0.025)));

          if (!isTrailer && (r.boostTimer > 0 || r.manualBoosting)) {
            const glowY = item.suvSy - dh * 0.22;
            const gRx = dw * 0.22;
            const gRy = dh * 0.12;
            this._pushQuad(
              this.shadowTex,
              toNdcX(item.sx - gRx),
              toNdcY(glowY - gRy),
              toNdcX(item.sx + gRx),
              toNdcY(glowY + gRy),
              ndcZ,
              0, 0, 1, 1,
              60 / 255, 235 / 255, 1.0, 0.55,
              1.0, 0.0, 0.0, 0.0
            );
          }

          const rFog = fogAt(viewFog, item.z);
          const spotX = isTrailer && item.worldX != null ? item.worldX : r.x;
          const spotY = isTrailer && item.worldY != null ? item.worldY : r.y;
          const rSpot = spotCount > 0 ? this._evalSpotlightAt(spotX, spotY, spotlights) : null;
          const rWarm = rSpot ? rSpot.warm : 0;
          const rWhite = rSpot ? rSpot.white : 0;
          const rTotal = rSpot ? rSpot.total : 0;
          const rReveal = rTotal > 1.0 ? 1.0 : rTotal;
          const rShade = Math.min(1.0, ambient + (1 - ambient) * rReveal);

          const u0 = item.frame / SPRITE_SHEET.frames;
          const u1 = (item.frame + 1) / SPRITE_SHEET.frames;
          // Body roll and suspension travel; null = level at ride height, the plain rectangle
          const pose = !isTrailer && vehicleFx ? vehicleFx.poseFor(r, item.viewYaw) : null;
          const corners = pose ? posedSpriteCorners(pose, drawX + drawW * 0.5, drawY, drawW, drawH) : null;
          const pushCar = (tex, alpha, shade, warm, white, fog) => {
            if (!corners) {
              this._pushQuad(
                tex,
                toNdcX(drawX),
                toNdcY(drawY),
                toNdcX(drawX + drawW),
                toNdcY(drawY + drawH),
                ndcZ,
                u0, 0, u1, 1,
                1.0, 1.0, 1.0, alpha,
                shade, warm, white, fog
              );
              return;
            }
            const { lower: l, body: b } = corners;
            this._pushQuadPts(
              tex,
              toNdcX(l[0]), toNdcY(l[1]), toNdcX(l[2]), toNdcY(l[3]),
              toNdcX(l[4]), toNdcY(l[5]), toNdcX(l[6]), toNdcY(l[7]),
              ndcZ, u0, SEAM_V, u1, 1, 1.0, 1.0, 1.0, alpha, shade, warm, white, fog
            );
            this._pushQuadPts(
              tex,
              toNdcX(b[0]), toNdcY(b[1]), toNdcX(b[2]), toNdcY(b[3]),
              toNdcX(b[4]), toNdcY(b[5]), toNdcX(b[6]), toNdcY(b[7]),
              ndcZ, u0, 0, u1, SEAM_V, 1.0, 1.0, 1.0, alpha, shade, warm, white, fog
            );
          };
          pushCar(this._getSpriteTexture(sheet), 1.0, rShade, rWarm, rWhite, rFog);

          // Tail lights: unshaded, and they carry further through fog than the bodywork
          const tailSheet = racerTailLightsOn(r, weatherMode) ? getTailLightSheet(sheet) : null;
          if (tailSheet) {
            pushCar(this._getSpriteTexture(tailSheet), 1.0 - rFog * 0.5, 1.0, 0.0, 0.0, 0.0);
          }
        }

        const isRival = this._rivalRacerId && r.id === this._rivalRacerId;
        const showOnlineName = r.isHuman && !r.isLocalPlayer && !r.disconnected
          && r.dnfReason !== DNF_REASONS.QUIT && r.displayName;
        if (
          this.hudCtx &&
          (showOnlineName || isRival) &&
          item.z > 6 &&
          item.z < 260
        ) {
          if (!nameplates) nameplates = [];
          const topY = r.exploded ? Math.floor(shadowCenterY - dh * 0.16) : drawY;
          nameplates.push({ r, sx: item.sx, anchorY: topY, isRival: Boolean(isRival) });
        }
      }
    }

    this._flushQuads();

    if (nameplates && this.hudCtx) {
      this._renderOnlineNameplates(this.hudCtx, nameplates, vpX, vpY, vpW, vpH);
    }
  }

  _renderOnlineNameplates(ctx, nameplates, vpX, vpY, vpW, vpH) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(vpX, vpY, vpW, vpH);
    ctx.clip();
    ctx.translate(vpX, vpY);
    const roll = this._rollXf;
    if (roll) {
      // Match the rolled 3D view so nameplates stay over their cars.
      ctx.translate(vpW * 0.5, vpH * 0.5);
      ctx.rotate(-roll.roll);
      ctx.scale(roll.scale, roll.scale);
      ctx.translate(-vpW * 0.5, -vpH * 0.5);
    }
    ctx.font = 'bold 8px "Courier New", monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    for (let i = 0; i < nameplates.length; i++) {
      const { r, sx, anchorY, isRival } = nameplates[i];
      let label;
      if (isRival) {
        label = 'RIVAL';
      } else {
        const baseName = String(r.displayName).toUpperCase().slice(0, 14);
        label = r.exploded ? `${baseName} • ${getDnfShortLabel(r.dnfReason)}` : baseName;
      }
      const textW = Math.ceil(ctx.measureText(label).width);
      const padX = 4;
      const pillW = textW + padX * 2;
      const pillH = 11;
      const px = Math.round(sx - pillW * 0.5);
      const py = Math.max(2, Math.round(anchorY - pillH - (r.exploded ? 4 : 3)));

      ctx.fillStyle = r.exploded ? 'rgba(38, 8, 14, 0.84)' : 'rgba(6, 12, 26, 0.82)';
      ctx.fillRect(px, py, pillW, pillH);
      ctx.strokeStyle = r.exploded ? '#ff4d4d' : '#5ce6ff';
      ctx.lineWidth = 1;
      ctx.strokeRect(px + 0.5, py + 0.5, pillW - 1, pillH - 1);

      ctx.fillStyle = r.exploded ? '#ffd24d' : '#ffffff';
      ctx.fillText(label, sx, py + pillH * 0.5 + 0.5);
    }
    ctx.restore();
  }

  _renderSpeedLines(camera, horizonY, particles, vpW, vpH, yScale) {
    if (!particles || particles.length === 0) return;
    const gl = this.gl;
    const camOwner = camera.playerNum || 1;
    const tilt = camera.speedLineTilt || 0;
    const focalCx = vpW * 0.5 + tilt * vpW * 0.22;
    const focalCy = horizonY + 42 * yScale;
    const xAspect = 1.45;
    const yAspect = 0.65 * yScale + 0.35;
    const invW = 2.0 / vpW;
    const invH = 2.0 / vpH;

    let hasLines = false;
    for (let i = 0; i < particles.length; i++) {
      const p = particles[i];
      if (p.kind === 'speedline' && (!p.ownerPlayerNum || p.ownerPlayerNum === camOwner)) {
        hasLines = true;
        break;
      }
    }
    if (!hasLines) return;

    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

    gl.useProgram(this.billboardProg);
    gl.uniform1i(this.bLoc.uTex, 0);
    gl.uniform3f(this.bLoc.uFogColor, 0, 0, 0);
    this.quadVertCount = 0;
    this.quadBoundTex = this.whiteTex;

    const d = this.quadData;
    for (let i = 0; i < particles.length; i++) {
      const p = particles[i];
      if (p.kind !== 'speedline') continue;
      if (p.ownerPlayerNum && p.ownerPlayerNum !== camOwner) continue;

      const t = 1 - clamp(p.life / p.maxLife, 0, 1);
      const fadeIn = Math.min(1, t / 0.18);
      const fadeOut = Math.min(1, (1 - t) / 0.32);
      const alpha = fadeIn * fadeOut * 0.68;
      if (alpha <= 0.01) continue;

      const ang = p.angle + (tilt - (p.tilt || 0)) * 0.45;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      const dist = p.dist;
      const streakLen = p.len * (0.55 + dist / 140);

      const x0 = focalCx + ca * dist * xAspect;
      const y0 = focalCy + sa * dist * yAspect;
      const x1 = x0 + (ca * xAspect + tilt * 0.35) * streakLen;
      const y1 = y0 + sa * streakLen * yAspect;

      const sdx = x1 - x0;
      const sdy = y1 - y0;
      const slen = Math.hypot(sdx, sdy);
      if (slen < 0.001) continue;
      const halfThick = (p.size || 1) * 0.5;
      const nx = (-sdy / slen) * halfThick;
      const ny = (sdx / slen) * halfThick;

      const ax = (x0 + nx) * invW - 1.0;
      const ay = 1.0 - (y0 + ny) * invH;
      const bx = (x0 - nx) * invW - 1.0;
      const by = 1.0 - (y0 - ny) * invH;
      const cx = (x1 + nx) * invW - 1.0;
      const cy = 1.0 - (y1 + ny) * invH;
      const ex = (x1 - nx) * invW - 1.0;
      const ey = 1.0 - (y1 - ny) * invH;

      if (this.quadVertCount + 6 > MAX_BATCH_QUADS * 6) {
        this._flushQuads();
        this.quadBoundTex = this.whiteTex;
      }

      const rgb = parseCssColor(p.color);
      const r = rgb[0];
      const g = rgb[1];
      const b = rgb[2];
      let o = this.quadVertCount * BILLBOARD_STRIDE;

      // Triangle 1: a -> b -> c
      d[o++] = ax; d[o++] = ay; d[o++] = 0.0; d[o++] = 0; d[o++] = 0;
      d[o++] = r;  d[o++] = g;  d[o++] = b;   d[o++] = alpha;
      d[o++] = 1;  d[o++] = 0;  d[o++] = 0;   d[o++] = 0;

      d[o++] = bx; d[o++] = by; d[o++] = 0.0; d[o++] = 0; d[o++] = 1;
      d[o++] = r;  d[o++] = g;  d[o++] = b;   d[o++] = alpha;
      d[o++] = 1;  d[o++] = 0;  d[o++] = 0;   d[o++] = 0;

      d[o++] = cx; d[o++] = cy; d[o++] = 0.0; d[o++] = 1; d[o++] = 0;
      d[o++] = r;  d[o++] = g;  d[o++] = b;   d[o++] = alpha;
      d[o++] = 1;  d[o++] = 0;  d[o++] = 0;   d[o++] = 0;

      // Triangle 2: c -> b -> e
      d[o++] = cx; d[o++] = cy; d[o++] = 0.0; d[o++] = 1; d[o++] = 0;
      d[o++] = r;  d[o++] = g;  d[o++] = b;   d[o++] = alpha;
      d[o++] = 1;  d[o++] = 0;  d[o++] = 0;   d[o++] = 0;

      d[o++] = bx; d[o++] = by; d[o++] = 0.0; d[o++] = 0; d[o++] = 1;
      d[o++] = r;  d[o++] = g;  d[o++] = b;   d[o++] = alpha;
      d[o++] = 1;  d[o++] = 0;  d[o++] = 0;   d[o++] = 0;

      d[o++] = ex; d[o++] = ey; d[o++] = 0.0; d[o++] = 1; d[o++] = 1;
      d[o++] = r;  d[o++] = g;  d[o++] = b;   d[o++] = alpha;
      d[o++] = 1;  d[o++] = 0;  d[o++] = 0;   d[o++] = 0;

      this.quadVertCount += 6;
    }

    this._flushQuads();
  }

  _renderLightningFlash(vpW, vpH, flash) {
    const gl = this.gl;
    const a = 0.18 + Math.max(0, Math.min(1, flash)) * 0.42;
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(this.billboardProg);
    gl.uniform1i(this.bLoc.uTex, 0);
    this._pushQuad(
      this.whiteTex,
      -1.0, 1.0, 1.0, -1.0, 0.0,
      0, 0, 1, 1,
      0.925, 0.957, 1.0, a,
      1.0, 0.0, 0.0, 0.0
    );
    this._flushQuads();
  }

  _renderRainOverlay(vpW, vpH, camAngle, timeSec, storm = false) {
    const gl = this.gl;
    const dropCount = Math.min(
      MAX_RAIN_DROPS,
      storm
        ? (vpH < SCREEN_H * 0.75 ? 92 : 156)
        : (vpH < SCREEN_H * 0.75 ? 48 : 84)
    );
    const driftX = (camAngle * (storm ? 78 : 55)) % vpW;
    const dropSpanY = vpH + 16;
    const invW = 2.0 / vpW;
    const invH = 2.0 / vpH;
    const d = this.rainData;
    let o = 0;

    for (let i = 0; i < dropCount; i++) {
      const layer = (i & 3) === 0 ? 1 : 0;
      const speed = storm ? (layer ? 560 : 390) : (layer ? 420 : 290);
      const len = storm ? (layer ? 16 : 11) : (layer ? 11 : 7);
      const slant = storm ? (layer ? -4.4 : -3.1) : (layer ? -3.2 : -2.2);
      const baseX = scatter01(i * 2) * vpW + driftX;
      const baseY = scatter01(i * 2 + 1) * dropSpanY + timeSec * speed;
      const x = ((baseX % vpW) + vpW) % vpW;
      const y = (baseY % dropSpanY) - 8;

      let r, g, b, a;
      if (storm) {
        if (layer) { r = 214 / 255; g = 230 / 255; b = 1.0; a = 0.58; }
        else { r = 176 / 255; g = 206 / 255; b = 240 / 255; a = 0.36; }
      } else if (layer) { r = 205 / 255; g = 228 / 255; b = 1.0; a = 0.42; }
      else { r = 175 / 255; g = 208 / 255; b = 242 / 255; a = 0.25; }

      const x0 = x * invW - 1.0;
      const y0 = 1.0 - y * invH;
      const x1 = (x + slant) * invW - 1.0;
      const y1 = 1.0 - (y + len) * invH;

      d[o++] = x0; d[o++] = y0; d[o++] = r; d[o++] = g; d[o++] = b; d[o++] = a;
      d[o++] = x1; d[o++] = y1; d[o++] = r; d[o++] = g; d[o++] = b; d[o++] = a;
    }

    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

    gl.useProgram(this.rainProg);
    gl.bindVertexArray(this.rainVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.rainVbo);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, d.subarray(0, dropCount * 12));
    gl.drawArrays(gl.LINES, 0, dropCount * 2);
  }

  _renderSnowOverlay(vpW, vpH, camAngle, timeSec, storm = false) {
    const gl = this.gl;
    const flakeCount = Math.min(
      MAX_RAIN_DROPS,
      storm
        ? (vpH < SCREEN_H * 0.75 ? 110 : 190)
        : (vpH < SCREEN_H * 0.75 ? 56 : 96)
    );
    const driftX = (camAngle * (storm ? 46 : 28)) % vpW;
    const dropSpanY = vpH + 8;
    const invW = 2.0 / vpW;
    const invH = 2.0 / vpH;
    const d = this.rainData;
    let o = 0;
    for (let i = 0; i < flakeCount; i++) {
      const layer = (i & 3) === 0 ? 1 : 0;
      const speed = storm ? (layer ? 150 : 95) : (layer ? 78 : 48);
      const sway = Math.sin(timeSec * (storm ? 2.4 : 1.4) + i) * (layer ? 7 : 4);
      const baseX = scatter01(i * 2) * vpW + driftX + sway;
      const baseY = scatter01(i * 2 + 1) * dropSpanY + timeSec * speed;
      const x = ((baseX % vpW) + vpW) % vpW;
      const y = (baseY % dropSpanY) - 4;
      const size = storm ? (layer ? 2.2 : 1.4) : (layer ? 1.6 : 1.1);
      const r = layer ? 0.96 : 0.86;
      const g = layer ? 0.98 : 0.92;
      const b = 1.0;
      const a = layer ? 0.86 : 0.55;
      const x0 = x * invW - 1.0;
      const y0 = 1.0 - y * invH;
      const x1 = (x + size) * invW - 1.0;
      const y1 = 1.0 - (y + size) * invH;
      d[o++] = x0; d[o++] = y0; d[o++] = r; d[o++] = g; d[o++] = b; d[o++] = a;
      d[o++] = x1; d[o++] = y1; d[o++] = r; d[o++] = g; d[o++] = b; d[o++] = a;
    }
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(this.rainProg);
    gl.bindVertexArray(this.rainVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.rainVbo);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, d.subarray(0, flakeCount * 12));
    gl.drawArrays(gl.LINES, 0, flakeCount * 2);
  }
}

/**
 * Create a WebGL 2 Mode 7 renderer with automatic 2D Canvas fallback.
 * Append `?renderer=2d` to the URL to force the 2D Canvas renderer for testing.
 */
export function createMode7Renderer(canvas, hudCanvas, assets) {
  let force2D = false;
  try {
    if (typeof window !== 'undefined' && window.location && window.location.search) {
      const params = new URLSearchParams(window.location.search);
      if (params.get('renderer') === '2d') force2D = true;
    }
  } catch {
    // ignore URL parsing errors
  }

  if (!force2D) {
    try {
      return new WebGLMode7Renderer(canvas, assets, hudCanvas);
    } catch (err) {
      console.warn('WebGL 2 renderer unavailable, falling back to 2D Canvas:', err);
    }
  }
  return new Mode7Renderer(canvas, assets, hudCanvas);
}
