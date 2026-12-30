// Teacher debug-console bots. Local only: not a rule module, not in the compat hash.
// Isomorphic so the spawn helper can be tested headlessly.

import { VEHICLES, applyBuildToSpec, buildAiRacerSpec } from './config.js';
import { CHASSIS_CATALOG, computeBuildStats, getBuildColorIdx, LIVERY_COLORS, normalizeQualityId } from './parts-data.js';
import { getAllTemplates, instantiateTemplateBuild } from './vehicle-templates.js';
import { createRacer, restingHeightAt } from './physics.js';
import { initAIProfile } from './ai.js';

const SPAWN_AHEAD = 48;
const MAX_RACERS = 32;
let serial = 0;

export function listDebugBotTemplates() {
  return getAllTemplates().filter((t) => t && t.id);
}

export function listStandardDebugBotTemplates() {
  return listDebugBotTemplates().filter((t) => normalizeQualityId(t.quality || 'STANDARD') === 'STANDARD');
}

function slug(value) {
  return String(value || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
}

/** Resolve a template from an id, a unique prefix, or a display name. */
export function resolveDebugBotTemplate(query) {
  const raw = String(query || '').trim();
  if (!raw) return null;
  const all = listDebugBotTemplates();
  const key = slug(raw);
  const exact = all.find((t) => slug(t.id) === key);
  if (exact) return exact;
  const byName = all.filter((t) => slug(t.name) === key || slug(t.label) === key);
  if (byName.length === 1) return byName[0];
  const prefixed = all.filter((t) => slug(t.id) === key || slug(t.id).endsWith(`_${key}`) || slug(t.id).startsWith(key));
  if (prefixed.length === 1) return prefixed[0];
  if (prefixed.length > 1) {
    const err = new Error(`Ambiguous template ${raw}: ${prefixed.map((t) => t.id).join(', ')}`);
    err.matches = prefixed;
    throw err;
  }
  return null;
}

export function pickRandomStandardTemplate(rng = Math.random) {
  const pool = listStandardDebugBotTemplates();
  if (!pool.length) return null;
  const i = Math.min(pool.length - 1, Math.floor(rng() * pool.length));
  return pool[i];
}

function specForTemplate(tpl, vehicleId) {
  const aiVehicle = VEHICLES.find((v) => v.id === tpl.id);
  if (aiVehicle) {
    const spec = buildAiRacerSpec(aiVehicle, normalizeQualityId(tpl.quality || 'STANDARD'));
    spec.id = vehicleId;
    if (spec._baseSpec) spec._baseSpec = { ...spec._baseSpec, id: vehicleId };
    return spec;
  }
  const build = instantiateTemplateBuild(tpl);
  const stats = computeBuildStats(build);
  const colorIdx = Number.isInteger(tpl.colorIdx) ? tpl.colorIdx : getBuildColorIdx(build);
  const color = (LIVERY_COLORS[colorIdx] || LIVERY_COLORS[0]).rgb;
  const chassis = CHASSIS_CATALOG[build.chassisId] || CHASSIS_CATALOG.suv_4dr;
  const baseSpec = {
    ...VEHICLES[0],
    id: vehicleId,
    name: tpl.name || tpl.id,
    color: [...color],
    body: stats.body || chassis.body || 'suv',
  };
  const spec = applyBuildToSpec(baseSpec, stats);
  spec._build = build;
  spec._baseSpec = baseSpec;
  return spec;
}

/** Pose `dist` world units ahead of (x, y) along the main spline, offset by `lane`. */
export function poseAheadOnTrack(track, x, y, dist = SPAWN_AHEAD, lane = 0) {
  if (!track || !Array.isArray(track.spline) || track.spline.length < 2) {
    return { x: x + dist, y: y + lane, heading: 0, t: 0 };
  }
  const closest = track.findClosestSpline(x, y);
  const pts = track.spline;
  const n = pts.length;
  let i = closest.index || 0;
  let remaining = Math.max(0, dist);
  let guard = 0;
  while (remaining > 0 && guard++ < n + 2) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    const seg = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    if (seg >= remaining) {
      const u = remaining / seg;
      const nx = ((a.nx || 0) + (b.nx || 0)) * 0.5;
      const ny = ((a.ny || 0) + (b.ny || 0)) * 0.5;
      const heading = Math.atan2((b.y - a.y), (b.x - a.x));
      return {
        x: a.x + (b.x - a.x) * u + nx * lane,
        y: a.y + (b.y - a.y) * u + ny * lane,
        heading,
        t: a.t ?? closest.t ?? 0,
      };
    }
    remaining -= seg;
    i = (i + 1) % n;
  }
  const pt = pts[i];
  return {
    x: pt.x + (pt.nx || 0) * lane,
    y: pt.y + (pt.ny || 0) * lane,
    heading: pt.heading || 0,
    t: pt.t || 0,
  };
}

/**
 * Create one AI racer from a template and return it. Caller pushes it onto the live racer list
 * and tints a sprite if needed.
 */
export function spawnDebugBot({
  track,
  racers,
  player = null,
  template,
  seed = 1,
  startedRace = true,
  difficulty = 1,
  slot: slotOverride = null,
} = {}) {
  if (!track) throw new Error('No track loaded.');
  if (!template) throw new Error('No template.');
  const list = Array.isArray(racers) ? racers : [];
  if (list.length >= MAX_RACERS) throw new Error(`Already ${MAX_RACERS} cars on track.`);

  serial += 1;
  const vehicleId = `devbot_${serial}`;
  const spec = specForTemplate(template, vehicleId);
  const bots = list.filter((r) => r && !r.isHuman).length;
  const lane = [-14, 14, -7, 7, 0][bots % 5];
  const origin = player || list[0] || { x: 0, y: 0 };
  const slot = slotOverride || poseAheadOnTrack(track, origin.x, origin.y, SPAWN_AHEAD + (bots % 3) * 10, lane);
  const z = restingHeightAt(track, slot.x, slot.y, slot.heading);
  const index = list.length;
  const racer = createRacer(spec, slot, false, index, z, spec.transmissionMode || 'AUTO', {
    build: spec._build,
    baseSpec: spec._baseSpec,
    seed: (Number(seed) || 1) + serial,
  });
  racer.id = `BOT${serial}`;
  racer.vehicleId = vehicleId;
  racer.isPlayer = false;
  racer.isHuman = false;
  racer.isLocalPlayer = false;
  racer.playerNum = 0;
  racer.displayName = template.name || template.id;
  racer.buildName = template.name || template.id;
  racer.debugBot = true;
  racer.templateId = template.id;
  racer.startedRace = Boolean(startedRace);
  if (racer.startedRace) {
    racer.trackT = slot.t;
    racer.splineIdx = track.findClosestSpline(slot.x, slot.y).index;
  }
  initAIProfile(racer, index, difficulty, (Number(seed) || 1) + serial);
  return racer;
}

export function debugBotLivery(racer) {
  if (!racer) return null;
  return {
    vehicleId: racer.vehicleId,
    color: racer.color || (racer.spec && racer.spec.color) || [212, 226, 244],
    body: racer.body || 'suv',
  };
}
