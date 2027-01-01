// Trigger gates, doodad bindings, sound start/loop defaults.
//
//   node tools/test-trigger-gates.mjs

import assert from 'node:assert/strict';
import {
  conditionsPass,
  deleteGatePoint,
  insertGatePoint,
  normalizeTriggerGate,
  pointInPolygon,
  racerMatchesWho,
} from '../public/src/trigger-gates.js';
import { ensureMapDoodads } from '../public/src/doodads.js';
import {
  createDoodadRuntime,
  resetDoodadRuntime,
  stepDoodadRuntime,
} from '../public/src/doodad-runtime.js';
import { normalizeSoundEmitterDef } from '../public/src/sound-emitters.js';
import { lightPostGain } from '../public/src/light-post-render.js';

const square = [
  { x: 0, y: 0 },
  { x: 10, y: 0 },
  { x: 10, y: 10 },
  { x: 0, y: 10 },
];

assert.equal(pointInPolygon(5, 5, square), true, 'center is inside');
assert.equal(pointInPolygon(11, 5, square), false, 'outside is outside');
assert.equal(pointInPolygon(0, 5, square), true, 'boundary counts as inside');

const inserted = insertGatePoint(square, 0, 5, 0);
assert.equal(inserted.length, 5);
assert.equal(inserted[1].x, 5);
const deleted = deleteGatePoint(inserted, 1);
assert.equal(deleted.length, 4);
assert.equal(deleteGatePoint([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 0, y: 1 }], 0), null);

const gate = normalizeTriggerGate({ name: 'Pit', points: square }, 'gate-1');
assert.equal(gate.points.length, 4);
assert.equal(normalizeTriggerGate({ points: [{ x: 0, y: 0 }, { x: 1, y: 1 }] }), null);

const p1 = { x: 5, y: 5, isPlayer: true, playerNum: 1, lap: 2, integrity: 40, airborne: false, z: 10 };
const p2 = { x: 5, y: 5, isPlayer: true, playerNum: 2, lap: 1, integrity: 80, airborne: true, z: 18 };
const bot = { x: 5, y: 5, isPlayer: false, lap: 1, integrity: 90, airborne: false, z: 10 };
assert.equal(racerMatchesWho(p1, 'p1', { p1, p2 }), true);
assert.equal(racerMatchesWho(p2, 'p1', { p1, p2 }), false);
assert.equal(racerMatchesWho(bot, 'bots', { p1, p2 }), true);
assert.equal(racerMatchesWho(p1, 'anyPlayer', { p1, p2 }), true);
assert.equal(racerMatchesWho(bot, 'anyone', { p1, p2 }), true);

assert.equal(conditionsPass([{ field: 'lap', op: 'eq', value: 2 }], p1, { countedRace: true, raceTime: 12 }), true);
assert.equal(conditionsPass([{ field: 'lap', op: 'eq', value: 2 }], p1, { countedRace: false, raceTime: 12 }), false);
assert.equal(conditionsPass([{ field: 'integrity', op: 'lt', value: 50 }], p1, { countedRace: true }), true);
assert.equal(
  conditionsPass([{ field: 'airborneHeight', op: 'gt', value: 5 }], p2, {
    countedRace: true,
    terrainHeightAt: () => 10,
  }),
  true,
);
assert.equal(
  conditionsPass([{ field: 'raceTime', op: 'eq', value: 12 }], p1, { countedRace: true, raceTime: 12.02 }),
  true,
);

const sound = normalizeSoundEmitterDef({ x: 1, y: 2 });
assert.equal(sound.startOn, true);
assert.equal(sound.looping, true);
assert.equal(normalizeSoundEmitterDef({ startOn: false, looping: false }).startOn, false);

assert.equal(lightPostGain({ lightStrength: 1, nightOnly: false, lampOff: true }, 1), 0);

const mapDef = {
  id: 'test-map',
  triggerGates: [{ id: 'gate-1', name: 'Box', points: square }],
  lightPosts: [{ x: 1, y: 1, bindings: [{ gateId: 'gate-1', who: 'p1', output: 'enter', action: 'turnOff' }] }],
  soundEmitters: [{
    x: 1,
    y: 1,
    bindings: [{ gateId: 'gate-1', who: 'bots', output: 'enter', action: 'stop' }],
  }],
  cameras: [{
    id: 'camera-1',
    x: 4,
    y: 4,
    z: 30,
    angle: 0,
    pitchY: 0,
    bindings: [{
      gateId: 'gate-1',
      who: 'p1',
      output: 'enter',
      action: 'viewFrom',
    }],
  }],
  weatherController: {
    bindings: [{
      gateId: 'gate-1',
      who: 'anyone',
      output: 'enter',
      action: 'setWeather',
      settings: { weather: 'rain' },
    }],
  },
};
ensureMapDoodads(mapDef);
assert.ok(mapDef.lightPosts[0].id);
assert.equal(mapDef.weatherController.id, 'weather-1');

const rt = createDoodadRuntime();
resetDoodadRuntime(rt, mapDef);
assert.equal(rt.emitters[0].playing, true);

const ctx = {
  mapDef,
  racers: [p1],
  players: { p1, p2: null },
  raceTime: 3,
  countedRace: true,
  terrainHeightAt: () => 0,
  camera: { x: 0, y: 0, z: 20, angle: 0, pitchY: 0, focalLength: 195 },
};
stepDoodadRuntime(rt, ctx);
assert.equal(rt.lampsOff.has(mapDef.lightPosts[0].id), true);
assert.equal(rt.cine[1].active, true);
assert.equal(rt.pendingWeather, 'rain');

p1.x = 40;
stepDoodadRuntime(rt, ctx);
assert.equal(rt.lampsOff.has(mapDef.lightPosts[0].id), true, 'enter action stays after leaving');

resetDoodadRuntime(rt, mapDef);
bot.x = 5;
bot.y = 5;
stepDoodadRuntime(rt, { ...ctx, racers: [bot] });
assert.equal(rt.emitters[0].playing, false);

mapDef.cameras[0].bindings = [{
  gateId: 'gate-1',
  who: 'p1',
  output: 'continuous',
  conditions: [],
  action: 'viewFrom',
  settings: {},
}];
ensureMapDoodads(mapDef);
resetDoodadRuntime(rt, mapDef);
p1.x = 5;
p1.y = 5;
stepDoodadRuntime(rt, ctx);
assert.equal(rt.cine[1].active, true, 'continuous view starts inside the gate');
p1.x = 40;
stepDoodadRuntime(rt, ctx);
assert.equal(rt.cine[1].active, false, 'continuous view releases on exit');

console.log('test-trigger-gates: ok');
