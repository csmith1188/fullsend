// Browser loader for Full Send's isomorphic game modules.
// Game code is served as native ESM from /src (see serve-game-esm.mjs) so the
// parts catalog can fetch /parts-manifest.json the same way the race client does.

import { runScenario } from '@rig/sim-runner.mjs';
import { SCENARIOS } from '@rig/scenarios.mjs';
import { starterBuild } from '@rig/build-state.mjs';
import { DecisionRecorder } from '@balance/decision-trace.js';

let cached = null;
let pending = null;

function docsBase() {
  const base = (typeof import.meta !== 'undefined' && import.meta.env && import.meta.env.BASE_URL) || '/';
  return base.endsWith('/') ? base : `${base}/`;
}

function originUrl(pathname) {
  const base = docsBase();
  const root = new URL(base, window.location.origin);
  return new URL(pathname.replace(/^\//, ''), root).href;
}

function installFetchShim() {
  if (typeof window === 'undefined' || window.__fullsendDocsFetchShim) return;
  window.__fullsendDocsFetchShim = true;
  const orig = window.fetch.bind(window);
  window.fetch = (input, init) => {
    const raw = typeof input === 'string' ? input : input && input.url;
    if (!raw) return orig(input, init);
    try {
      const url = new URL(raw, window.location.origin);
      if (url.origin !== window.location.origin) return orig(input, init);
      const path = url.pathname;
      const needsRewrite =
        path === '/parts-manifest.json' || path.startsWith('/data/') || path.startsWith('/src/');
      if (!needsRewrite) return orig(input, init);
      const rewritten = originUrl(path);
      const next = new URL(rewritten);
      next.search = url.search;
      if (typeof input === 'string') return orig(next.href, init);
      return orig(new Request(next.href, input), init);
    } catch {
      return orig(input, init);
    }
  };
}

function gameImport(rel) {
  return import(/* @vite-ignore */ originUrl(`src/${rel}`));
}

export async function loadGame() {
  if (cached) return cached;
  if (pending) return pending;
  pending = (async () => {
    installFetchShim();
    const [
      config,
      parts,
      physics,
      worldStep,
      trackData,
      track,
      pg,
      route,
      readout,
      templates,
      materials,
      driveline,
      jump,
      terrain,
      constants,
      mech,
      damage,
      boostPolicy,
      skill,
      profiles,
      ai,
      trace,
      mapChunks,
      fog,
      calendar,
    ] = await Promise.all([
      gameImport('config.js'),
      gameImport('parts-data.js'),
      gameImport('physics.js'),
      gameImport('sim/world-step.js'),
      gameImport('track-data.js'),
      gameImport('track.js'),
      gameImport('dev/proving-ground.js'),
      gameImport('sim/route-model.js'),
      gameImport('build-readout.js'),
      gameImport('vehicle-templates.js'),
      gameImport('sim/materials.js'),
      gameImport('sim/driveline.js'),
      gameImport('sim/jump-predictor.js'),
      gameImport('sim/terrain-contact.js'),
      gameImport('sim/constants.js'),
      gameImport('sim/mech-profile.js'),
      gameImport('sim/damage-model.js'),
      gameImport('ai/boost-policy.js'),
      gameImport('ai/skill.js'),
      gameImport('ai/driver-profile.js'),
      gameImport('ai.js'),
      gameImport('ai/trace.js'),
      gameImport('map-chunks.js'),
      gameImport('fog-look.js'),
      gameImport('career-calendar.js'),
    ]);

    const mods = { config, parts, physics, worldStep, trackData, pg, route, readout, templates };

    cached = {
      config,
      parts,
      physics,
      worldStep,
      trackData,
      track,
      pg,
      route,
      readout,
      templates,
      materials,
      driveline,
      jump,
      terrain,
      constants,
      mech,
      damage,
      boostPolicy,
      skill,
      profiles,
      ai,
      trace,
      mapChunks,
      fog,
      calendar,
      mods,
      runScenario,
      SCENARIOS,
      starterBuild,
      DecisionRecorder,
    };
    return cached;
  })();
  try {
    return await pending;
  } catch (err) {
    pending = null;
    throw err;
  }
}

export function specFromBuild(game, build) {
  const stats = game.parts.computeBuildStats(build);
  const spec = game.config.applyBuildToSpec(game.config.VEHICLES[0], stats);
  const readout = game.readout.buildReadout(stats, spec);
  return { stats, spec, readout };
}

export function templateBuild(game, templateId, quality = null) {
  if (!templateId || templateId === 'starter') return game.starterBuild(game.parts);
  const tpl = game.templates.getTemplateById(templateId);
  if (!tpl) return game.starterBuild(game.parts);
  return game.templates.instantiateTemplateBuild(tpl, quality);
}

export function scenarioById(game, id) {
  return game.SCENARIOS.find((s) => s.id === id) || null;
}

export function mph(game, speed) {
  return speed * game.config.SPEED_TO_MPH;
}

export function wuFromMph(game, mphValue) {
  return mphValue / game.config.SPEED_TO_MPH;
}

export function pct(value, digits = 0) {
  if (!Number.isFinite(value)) return '—';
  return `${(value * 100).toFixed(digits)}%`;
}

export function fmt(value, digits = 2) {
  if (!Number.isFinite(value)) return '—';
  return value.toFixed(digits);
}
