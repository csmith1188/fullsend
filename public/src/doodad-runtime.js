// Session runtime for trigger gates and doodad actions.
//
// Steps after racers move. Does not enter stepWorld, the compat hash, or snapshots.
// Camera overlays, lamp enable, emitter play state and weather requests live here.

import {
  conditionsPass,
  pointInPolygon,
  racerMatchesWho,
} from './trigger-gates.js';
import {
  cameraPoseFrom,
  easeCamera,
  ensureMapDoodads,
  lerpCameraPose,
  listActionDoodads,
} from './doodads.js';
import { normalizeSoundEmitterDef } from './sound-emitters.js';

function emptyCine() {
  return {
    active: false,
    cameraId: null,
    phase: 'idle', // idle | hold | to | from
    t: 0,
    duration: 0,
    easing: 'easeInOut',
    fromPose: null,
    holdPose: null,
  };
}

export function createDoodadRuntime() {
  return {
    mapId: null,
    occupancy: new Map(), // key -> { inside, qualified }
    lampsOff: new Set(),
    emitters: [], // { id, playing, looping }
    cine: { 1: emptyCine(), 2: emptyCine() },
    pendingWeather: null,
    pendingSnapshots: [],
  };
}

export function resetDoodadRuntime(rt, mapDef) {
  if (!rt) return;
  if (mapDef) ensureMapDoodads(mapDef);
  rt.mapId = mapDef && mapDef.id ? mapDef.id : null;
  rt.occupancy.clear();
  rt.lampsOff.clear();
  rt.pendingWeather = null;
  rt.pendingSnapshots.length = 0;
  rt.cine[1] = emptyCine();
  rt.cine[2] = emptyCine();
  const emitters = mapDef && Array.isArray(mapDef.soundEmitters) ? mapDef.soundEmitters : [];
  rt.emitters = emitters.map((raw, i) => {
    const n = normalizeSoundEmitterDef(raw);
    return {
      id: (raw && raw.id) || `sound-${i + 1}`,
      playing: n.startOn,
      looping: n.looping,
    };
  });
}

function occKey(doodadId, bindIndex, racerKey) {
  return `${doodadId}:${bindIndex}:${racerKey}`;
}

function racerKey(racer, index) {
  if (!racer) return `i${index}`;
  if (racer.id != null) return `id${racer.id}`;
  return `i${index}`;
}

function findGate(mapDef, gateId) {
  const gates = mapDef && mapDef.triggerGates;
  if (!Array.isArray(gates)) return null;
  return gates.find((g) => g.id === gateId) || null;
}

function findCamera(mapDef, id) {
  const cams = mapDef && mapDef.cameras;
  if (!Array.isArray(cams)) return null;
  return cams.find((c) => c.id === id) || null;
}

function viewportTargets(racer, players) {
  const p1 = players && players.p1;
  const p2 = players && players.p2;
  if (p1 && racer === p1) return [1];
  if (p2 && racer === p2) return [2];
  if (racer && racer.isPlayer && (racer.playerNum || 1) === 2) return [2];
  if (racer && racer.isPlayer) return [1];
  return p2 ? [1, 2] : [1];
}

function startCine(cine, camera, action, settings, chase) {
  const pose = cameraPoseFrom(camera);
  pose.focalLength = chase && chase.focalLength ? chase.focalLength : 195;
  if (action === 'viewFrom' || action === 'snapshot') {
    cine.active = action !== 'snapshot';
    cine.cameraId = camera.id;
    cine.phase = action === 'snapshot' ? cine.phase : 'hold';
    cine.holdPose = pose;
    cine.t = 1;
    cine.duration = 0;
    if (action === 'snapshot') return;
    cine.active = true;
    return;
  }
  if (action === 'stopViewing') {
    cine.active = false;
    cine.phase = 'idle';
    cine.cameraId = null;
    cine.holdPose = null;
    return;
  }
  const duration = settings && Number.isFinite(settings.duration) ? settings.duration : 1.2;
  const easing = (settings && settings.easing) || 'easeInOut';
  if (duration <= 0) {
    if (action === 'transitionTo') {
      cine.active = true;
      cine.cameraId = camera.id;
      cine.phase = 'hold';
      cine.holdPose = pose;
    } else {
      cine.active = false;
      cine.phase = 'idle';
      cine.cameraId = null;
      cine.holdPose = null;
    }
    return;
  }
  cine.active = true;
  cine.cameraId = camera.id;
  cine.easing = easing;
  cine.duration = duration;
  cine.t = 0;
  if (action === 'transitionTo') {
    cine.phase = 'to';
    cine.fromPose = cameraPoseFrom(chase || pose);
    cine.holdPose = pose;
  } else {
    cine.phase = 'from';
    cine.fromPose = cine.holdPose ? { ...cine.holdPose } : cameraPoseFrom(chase || pose);
    cine.holdPose = pose;
  }
}

function applyAction(rt, doodad, binding, racer, ctx) {
  const mapDef = ctx.mapDef;
  const action = binding.action;
  if (doodad.kind === 'camera') {
    const cam = doodad.item;
    const views = viewportTargets(racer, ctx.players);
    for (const v of views) {
      const chase = v === 2 ? ctx.camera2 : ctx.camera;
      if (action === 'snapshot') {
        rt.pendingSnapshots.push({
          cameraId: cam.id,
          mapId: mapDef && mapDef.id,
        });
        continue;
      }
      startCine(rt.cine[v], cam, action, binding.settings, chase);
    }
    return;
  }
  if (doodad.kind === 'lightPost') {
    const id = doodad.id;
    if (action === 'turnOn') rt.lampsOff.delete(id);
    else if (action === 'turnOff') rt.lampsOff.add(id);
    else if (action === 'toggle') {
      if (rt.lampsOff.has(id)) rt.lampsOff.delete(id);
      else rt.lampsOff.add(id);
    }
    return;
  }
  if (doodad.kind === 'soundEmitter') {
    const slot = rt.emitters.find((e) => e.id === doodad.id);
    if (!slot) return;
    if (action === 'play') slot.playing = true;
    else if (action === 'stop') slot.playing = false;
    else if (action === 'loopOn') slot.looping = true;
    else if (action === 'loopOff') slot.looping = false;
    else if (action === 'toggleLoop') slot.looping = !slot.looping;
    return;
  }
  if (doodad.kind === 'weather' && action === 'setWeather') {
    rt.pendingWeather = (binding.settings && binding.settings.weather) || 'clear';
  }
}

function releaseContinuous(rt, doodad, binding, racer, ctx) {
  if (binding.output !== 'continuous') return;
  if (doodad.kind === 'camera') {
    const action = binding.action;
    if (action === 'viewFrom' || action === 'transitionTo') {
      const views = viewportTargets(racer, ctx.players);
      for (const v of views) {
        const cine = rt.cine[v];
        if (cine.cameraId === doodad.id) {
          cine.active = false;
          cine.phase = 'idle';
          cine.cameraId = null;
          cine.holdPose = null;
        }
      }
    }
  }
}

/**
 * Advance occupancy and fire actions.
 * ctx: { mapDef, racers, players:{p1,p2}, raceTime, countedRace, terrainHeightAt, camera, camera2 }
 */
export function stepDoodadRuntime(rt, ctx) {
  if (!rt || !ctx || !ctx.mapDef) return rt;
  const mapDef = ctx.mapDef;
  if (rt.mapId !== mapDef.id) resetDoodadRuntime(rt, mapDef);

  const racers = Array.isArray(ctx.racers) ? ctx.racers : [];
  const doodads = listActionDoodads(mapDef);

  for (let d = 0; d < doodads.length; d++) {
    const doodad = doodads[d];
    const bindings = doodad.bindings;
    for (let b = 0; b < bindings.length; b++) {
      const binding = bindings[b];
      const gate = findGate(mapDef, binding.gateId);
      if (!gate) continue;
      for (let i = 0; i < racers.length; i++) {
        const racer = racers[i];
        if (!racerMatchesWho(racer, binding.who, ctx.players)) continue;
        const key = occKey(doodad.id, b, racerKey(racer, i));
        const prev = rt.occupancy.get(key) || { inside: false, qualified: false };
        const inside = pointInPolygon(racer.x, racer.y, gate.points);
        const qualified = inside && conditionsPass(binding.conditions, racer, ctx);
        const entered = qualified && !prev.qualified;
        const exited = !qualified && prev.qualified;
        if (binding.output === 'enter' && entered) applyAction(rt, doodad, binding, racer, ctx);
        else if (binding.output === 'exit' && exited) applyAction(rt, doodad, binding, racer, ctx);
        else if (binding.output === 'continuous') {
          if (entered) applyAction(rt, doodad, binding, racer, ctx);
          if (exited) releaseContinuous(rt, doodad, binding, racer, ctx);
        }
        rt.occupancy.set(key, { inside, qualified });
      }
    }
  }
  return rt;
}

export function stepCinematicCameras(rt, dt) {
  if (!rt) return;
  for (const v of [1, 2]) {
    const cine = rt.cine[v];
    if (!cine || (cine.phase !== 'to' && cine.phase !== 'from')) continue;
    cine.t += cine.duration > 0 ? dt / cine.duration : 1;
    if (cine.t >= 1) {
      cine.t = 1;
      if (cine.phase === 'to') cine.phase = 'hold';
      else {
        cine.phase = 'idle';
        cine.active = false;
        cine.cameraId = null;
        cine.holdPose = null;
      }
    }
  }
}

/** Overlay a cinematic pose onto a chase camera object used for rendering. */
export function displayCameraFor(rt, viewport, chase) {
  if (!chase) return chase;
  const cine = rt && rt.cine && rt.cine[viewport];
  if (!cine || !cine.active || cine.phase === 'idle') return chase;
  let pose = cine.holdPose;
  if (cine.phase === 'to' && cine.fromPose && cine.holdPose) {
    pose = lerpCameraPose(cine.fromPose, cine.holdPose, easeCamera(cine.t, cine.easing));
  } else if (cine.phase === 'from' && cine.fromPose) {
    pose = lerpCameraPose(cine.fromPose, cameraPoseFrom(chase), easeCamera(cine.t, cine.easing));
  } else if (cine.phase === 'hold' && cine.holdPose) {
    pose = cine.holdPose;
  }
  if (!pose) return chase;
  return {
    ...chase,
    x: pose.x,
    y: pose.y,
    z: pose.z,
    angle: pose.angle,
    pitchY: pose.pitchY,
    focalLength: pose.focalLength || chase.focalLength,
  };
}

/** Stamp lampOff onto runtime light posts from mapDef ids. */
export function applyLampRuntime(lightPosts, mapDef, rt) {
  if (!Array.isArray(lightPosts)) return;
  const defs = mapDef && Array.isArray(mapDef.lightPosts) ? mapDef.lightPosts : [];
  for (let i = 0; i < lightPosts.length; i++) {
    const id = (defs[i] && defs[i].id) || `lightpost-${i + 1}`;
    lightPosts[i].lampOff = Boolean(rt && rt.lampsOff && rt.lampsOff.has(id));
  }
}

export function emitterRuntimeState(rt, index, def) {
  if (rt && rt.emitters && rt.emitters[index]) return rt.emitters[index];
  const n = normalizeSoundEmitterDef(def || {});
  return { playing: n.startOn, looping: n.looping };
}

export function takePendingWeather(rt) {
  if (!rt || !rt.pendingWeather) return null;
  const w = rt.pendingWeather;
  rt.pendingWeather = null;
  return w;
}

export function takePendingSnapshots(rt) {
  if (!rt || !rt.pendingSnapshots.length) return [];
  const list = rt.pendingSnapshots.slice();
  rt.pendingSnapshots.length = 0;
  return list;
}

export { findCamera };
