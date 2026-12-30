// Render-only vehicle motion (public/src/vehicle-fx.js): roll, suspension squash, tyre marks.
//   node tools/test-vehicle-fx.mjs
import assert from 'node:assert/strict';
import { VehicleFx, rollTargetFor, heaveToStretch, posedSpriteCorners, tireMarkStyle, ROLL_MAX, SQUASH_MAX, STRETCH_MAX } from '../public/src/vehicle-fx.js';
import { SURFACE_TYPES as S } from '../public/src/track-data.js';
import { GRAVITY } from '../public/src/sim/constants.js';

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`  ok  ${name}`);
}

const flat = (surface = S.PAVEMENT) => ({
  iceActive: false, snowStorm: false, isRain: false,
  getSurfaceAt: () => surface, getDriveHeightAt: () => 0,
});
const car = (handlingFactor = 1, over = {}) => ({
  x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, heading: 0, visualYaw: 0,
  airborne: false, exploded: false, wasDrifting: false,
  spec: { handlingFactor, liftFactor: 0.5, weightFactor: 1 }, ...over,
});

/** Steady circle at `speed` and `yawRate` (+ = right), sim at 60 Hz, drawn at `hz`. */
function corner(handling, { hz = 60, speed = 130, yawRate = 1.5, seconds = 6 } = {}) {
  const fx = new VehicleFx();
  const r = car(handling);
  const racers = [r];
  const track = flat();
  let ticks = 0;
  for (let f = 0; f <= seconds * hz; f++) {
    while (ticks < Math.floor((f / hz) * 60 + 1e-9)) {
      r.heading += yawRate / 60;
      r.vx = Math.cos(r.heading) * speed;
      r.vy = Math.sin(r.heading) * speed;
      r.x += r.vx / 60;
      r.y += r.vy / 60;
      ticks++;
    }
    if (ticks === 0) { r.vx = speed; }
    fx.update(racers, track, 1 / hz);
  }
  return { fx, r, roll: fx.poseFor(r, 0)?.roll ?? 0 };
}

/** Sideways slide along +x with the car's nose turned away. */
function slide({ lat = 45, surface = S.PAVEMENT, over = {}, frames = 60 } = {}) {
  const fx = new VehicleFx();
  const r = car(1, { vx: 100, vy: lat, ...over });
  const racers = [r];
  const track = flat(surface);
  for (let i = 0; i < frames; i++) {
    r.x += r.vx / 60;
    r.y += r.vy / 60;
    fx.update(racers, track, 1 / 60);
  }
  return { fx, r, racers, track };
}

test('a car at rest draws as the plain sprite', () => {
  const fx = new VehicleFx();
  const r = car();
  const racers = [r];
  const track = flat();
  for (let i = 0; i < 30; i++) fx.update(racers, track, 1 / 60);
  assert.equal(fx.poseFor(r, 0), null);
});

test('leans out of the turn; mirrored from the front, level side-on', () => {
  const right = corner(1);
  assert.ok(right.roll < -0.03, `right turn leans left, got ${right.roll}`);
  assert.ok(corner(1, { yawRate: -1.5 }).roll > 0.03);
  assert.ok(right.fx.poseFor(right.r, Math.PI).roll > 0.03);
  assert.equal(right.fx.poseFor(right.r, Math.PI / 2), null);
});

test('poor handling and faster turns lean more, within the limit', () => {
  const lean = (h, o) => Math.abs(corner(h, o).roll);
  assert.ok(lean(0.6) > lean(1.0) && lean(1.0) > lean(1.5));
  assert.ok(lean(1, { speed: 160 }) > lean(1, { speed: 80 }));
  assert.ok(Math.abs(rollTargetFor(100 * GRAVITY, 0.35)) <= ROLL_MAX);
});

test('the lean does not depend on the display refresh rate', () => {
  const ref = corner(1).roll;
  for (const hz of [30, 144, 240]) {
    const got = corner(1, { hz }).roll;
    assert.ok(Math.abs(got - ref) < 0.012, `${hz} Hz: ${got} vs ${ref}`);
  }
});

test('a quick change of direction swings well past the settled lean, then settles', () => {
  for (const handling of [0.7, 1, 1.4]) {
    const fx = new VehicleFx();
    const r = car(handling, { vx: 130 });
    const racers = [r];
    const track = flat();
    const trace = [];
    const drive = (yawRate, seconds) => {
      for (let i = 0; i < seconds * 60; i++) {
        r.heading += yawRate / 60;
        r.vx = Math.cos(r.heading) * 130;
        r.vy = Math.sin(r.heading) * 130;
        r.x += r.vx / 60;
        r.y += r.vy / 60;
        fx.update(racers, track, 1 / 60);
        trace.push(fx.poseFor(r, 0)?.roll ?? 0);
      }
    };
    drive(0.9, 8);
    const settled = Math.abs(trace.at(-1));
    const from = trace.length;
    drive(-0.9, 8);
    const peak = Math.max(...trace.slice(from));
    const deg = (v) => (v * 57.3).toFixed(1);
    console.log(`      handling ${handling}: settles at ${deg(settled)} deg, flick swings to ${deg(peak)} deg`);
    assert.ok(peak > settled * 1.4, `overshoot ${peak} vs ${settled}`);
    assert.ok(Math.abs(trace.at(-1) - settled) < 0.02);
  }
});

test('stretches in free fall, flattens on landing, returns to default', () => {
  const fx = new VehicleFx();
  const r = car();
  const racers = [r];
  const track = flat();
  fx.update(racers, track, 1 / 60);
  r.airborne = true;
  for (let i = 0; i < 30; i++) { r.vz -= GRAVITY / 60; fx.update(racers, track, 1 / 60); }
  assert.ok(fx.poseFor(r, 0).scaleY > 1.03);
  r.airborne = false;
  r.vz = 0;
  let min = 1;
  for (let i = 0; i < 120; i++) {
    fx.update(racers, track, 1 / 60);
    const pose = fx.poseFor(r, 0);
    if (pose && pose.scaleY < min) { min = pose.scaleY; assert.ok(pose.scaleX > 1); }
  }
  assert.ok(min < 0.9, `landing squash ${min}`);
  assert.equal(fx.poseFor(r, 0), null);
  assert.ok(heaveToStretch(1000) >= -SQUASH_MAX && heaveToStretch(-1000) <= STRETCH_MAX);
});

test('the tyres stay on the ground line at any lean', () => {
  const { lower, body } = posedSpriteCorners({ roll: -0.15, scaleX: 1.05, scaleY: 0.85 }, 100, 50, 114, 86);
  assert.equal(lower[3], lower[7]);
  assert.ok(Math.abs(lower[3] - 136) < 1e-9);
  assert.deepEqual([lower[0], lower[1], lower[4], lower[5]], [body[2], body[3], body[6], body[7]]);
  assert.ok(body[0] < lower[2] + 1 && body[3] > body[7], 'leaning left: left side low');
});

test('slides leave marks; grip, air and water do not', () => {
  assert.ok(slide().fx.markCount > 20);
  assert.equal(slide({ lat: 5 }).fx.markCount, 0);
  assert.equal(slide({ over: { airborne: true } }).fx.markCount, 0);
  assert.equal(slide({ surface: S.WATER }).fx.markCount, 0);
  assert.ok(slide({ lat: 14, over: { wasDrifting: true } }).fx.markCount > 0, 'drifting marks sooner');
  assert.equal(slide({ lat: 14 }).fx.markCount, 0);
  for (const s of [S.WALL, S.OUT_OF_BOUNDS, S.WATER]) assert.equal(tireMarkStyle(s), null);
});

test('a new race clears the marks; old ones expire; the buffer is bounded', () => {
  const a = slide();
  let seen = 0;
  const cam = { x: -60, y: 20, z: 25, angle: 0 };
  a.fx.forEachVisibleMark(cam, 480, 270, 195, 195, 100, () => seen++);
  assert.ok(seen > 0);
  a.r.vx = a.r.vy = 0;
  for (let i = 0; i < 30 * 60; i++) a.fx.update(a.racers, a.track, 1 / 60);
  seen = 0;
  a.fx.forEachVisibleMark(cam, 480, 270, 195, 195, 100, () => seen++);
  assert.equal(seen, 0);
  a.fx.update([a.r], a.track, 1 / 60);
  assert.equal(a.fx.markCount, 0);
  assert.ok(slide({ frames: 6000 }).fx.markCount <= 3000);
});

test('a respawn draws no mark across the map', () => {
  const a = slide();
  const n = a.fx.markCount;
  a.r.x += 500;
  a.fx.update(a.racers, a.track, 1 / 60);
  a.fx.update(a.racers, a.track, 1 / 60);
  assert.equal(a.fx.markCount, n);
});

test('racers are never written to', () => {
  const r = Object.freeze(car(1, { vx: 100, vy: 45 }));
  Object.freeze(r.spec);
  const racers = [r];
  const fx = new VehicleFx();
  for (let i = 0; i < 5; i++) fx.update(racers, flat(), 1 / 60);
});

console.log(`vehicle-fx: ${passed} passed`);
