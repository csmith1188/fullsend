// Render-only vehicle motion (public/src/vehicle-fx.js): roll, suspension squash, tyre marks,
// oil stains, exhaust smoke, underside sparks and traction-loss wheel dust.
//   node tools/test-vehicle-fx.mjs
import assert from 'node:assert/strict';
import { VehicleFx, rollTargetFor, heaveToStretch, posedSpriteCorners, tireMarkStyle, smokeLook, tractionDustStyle, forwardTractionLoss, SMOKE_INTEGRITY, SMOKE_BLACK_INTEGRITY, STAIN_MAX_RADIUS, VEHICLE_WIDTH, ROLL_MAX, SQUASH_MAX, STRETCH_MAX } from '../public/src/vehicle-fx.js';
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

function driveFx(over = {}, { frames = 90, surface = S.PAVEMENT, heightAt = () => 0, dt = 1 / 60 } = {}) {
  const fx = new VehicleFx();
  const r = car(1, { integrity: 100, ...over });
  const racers = [r];
  const track = {
    ...flat(surface),
    getDriveHeightAt: heightAt,
    getHeightAt: heightAt,
  };
  let peakSparks = 0;
  let peakSmoke = 0;
  for (let i = 0; i < frames; i++) {
    r.x += (r.vx || 0) * dt;
    r.y += (r.vy || 0) * dt;
    fx.update(racers, track, dt);
    peakSparks = Math.max(peakSparks, fx.countParticles('spark'));
    peakSmoke = Math.max(peakSmoke, fx.countParticles('smoke'));
  }
  return { fx, r, racers, track, peakSparks, peakSmoke };
}

test('a broken engine or transmission leaves oil; a healthy car does not', () => {
  assert.equal(driveFx().fx.stainCount, 0);
  assert.ok(driveFx({ spec: { handlingFactor: 1, liftFactor: 0.5, weightFactor: 1, engineBroken: true } }).fx.stainCount > 0);
  assert.ok(driveFx({ spec: { handlingFactor: 1, liftFactor: 0.5, weightFactor: 1, transmissionBroken: true } }).fx.stainCount > 0);
  assert.equal(driveFx({ spec: { handlingFactor: 1, liftFactor: 0.5, weightFactor: 1, engineBroken: true } }, { surface: S.WATER }).fx.stainCount, 0);
  assert.equal(driveFx({ airborne: true, spec: { handlingFactor: 1, liftFactor: 0.5, weightFactor: 1, engineBroken: true } }).fx.stainCount, 0);
});

test('a leaking car leaves a trail while moving and a puddle while parked', () => {
  const parked = driveFx({ spec: { handlingFactor: 1, liftFactor: 0.5, weightFactor: 1, engineBroken: true } }, { frames: 80 });
  assert.ok(parked.fx.stainCount >= 1);
  assert.ok(parked.fx.stainCount <= 3, 'a parked leak grows one puddle');
  const moving = driveFx({ vx: 40, spec: { handlingFactor: 1, liftFactor: 0.5, weightFactor: 1, transmissionBroken: true } }, { frames: 90 });
  assert.ok(moving.fx.stainCount > parked.fx.stainCount);
  const cam = { x: parked.r.x - 40, y: parked.r.y, z: 25, angle: 0 };
  let round = 0;
  let square = 0;
  parked.fx.forEachVisibleMark(cam, 480, 270, 195, 195, 100, (q) => {
    if (q.round) round++;
    else square++;
  });
  assert.ok(round > 0, 'oil stains emit as round ground marks');
  assert.equal(square, 0);
});

test('oil stains vary in size, grow when a drip lands inside, ease, and cap near two vehicle widths', () => {
  assert.equal(STAIN_MAX_RADIUS, VEHICLE_WIDTH);
  const leak = { handlingFactor: 1, liftFactor: 0.5, weightFactor: 1, engineBroken: true };
  const moving = driveFx({ vx: 40, spec: leak }, { frames: 120 });
  const radii = [];
  moving.fx.forEachStain((s) => radii.push(s.radius));
  assert.ok(radii.length > 3);
  assert.ok(Math.max(...radii) - Math.min(...radii) > 0.25, 'drip sizes vary');

  const fx = new VehicleFx();
  const r = car(1, { spec: leak });
  const racers = [r];
  const track = flat();
  fx.update(racers, track, 1 / 60);
  const afterFirst = [];
  for (let i = 0; i < 20; i++) fx.update(racers, track, 1 / 60);
  fx.forEachStain((s) => afterFirst.push({ n: 1, radius: s.radius, target: s.targetRadius }));
  assert.equal(fx.stainCount, 1);
  const first = afterFirst[0];
  assert.ok(first.radius > 0);

  const mid = { radius: 0, target: 0 };
  for (let i = 0; i < 8; i++) fx.update(racers, track, 1 / 60);
  fx.forEachStain((s) => { mid.radius = s.radius; mid.target = s.targetRadius; });
  assert.ok(mid.target > first.radius, 'a drip inside the puddle grows the target');
  assert.ok(mid.radius < mid.target - 1e-3, 'the drawn stain eases toward the new size');
  assert.ok(mid.radius > first.radius, 'the drawn stain has started growing');

  for (let i = 0; i < 900; i++) fx.update(racers, track, 1 / 60);
  let parked = 0;
  let maxR = 0;
  fx.forEachStain((s) => {
    parked++;
    maxR = Math.max(maxR, s.radius, s.targetRadius);
  });
  assert.equal(parked, 1, 'parked drips keep feeding one puddle');
  assert.ok(maxR > first.radius * 1.6, 'the puddle grows well past a single drip');
  assert.ok(maxR <= STAIN_MAX_RADIUS + 1e-6, 'growth stops near two vehicle widths');
  assert.ok(maxR > STAIN_MAX_RADIUS * 0.92, 'a long leak reaches the cap');
});

test('exhaust smoke starts at 50 integrity and gets darker and thicker as it falls', () => {
  assert.equal(driveFx({ integrity: 51 }).peakSmoke, 0);
  const light = driveFx({ integrity: SMOKE_INTEGRITY }, { frames: 70 });
  const heavy = driveFx({ integrity: 5 }, { frames: 70 });
  assert.ok(light.peakSmoke > 0);
  assert.ok(heavy.peakSmoke > light.peakSmoke);
  const pale = smokeLook(50);
  const mid = smokeLook(30);
  const black = smokeLook(SMOKE_BLACK_INTEGRITY);
  const dead = smokeLook(0);
  assert.ok(pale.rgb[0] > mid.rgb[0] && mid.rgb[0] > black.rgb[0]);
  assert.equal(black.rgb[0], dead.rgb[0]);
  assert.ok(black.rgb[0] <= 28, 'smoke is black by 10 integrity');
  assert.ok(pale.size < mid.size && mid.size < dead.size);
  assert.ok(pale.rate < dead.rate);
});

test('sparks fly on a bottom-out, a broken axle, or broken tyres', () => {
  assert.equal(driveFx({ vx: 80 }).peakSparks, 0);
  const dip = (x) => {
    const d = Math.abs(x);
    return d < 6 ? -2.0 * (1 - d / 6) : 0;
  };
  assert.ok(driveFx({ vx: 80, x: -4 }, { heightAt: dip, frames: 40 }).peakSparks > 0, 'bottom-out');
  assert.ok(driveFx({
    vx: 40,
    spec: { handlingFactor: 1, liftFactor: 0.5, weightFactor: 1, frontAxleBroken: true, axlesBroken: true },
  }).peakSparks > 0, 'broken axle');
  const scraped = driveFx({
    vx: 40,
    tireDragSide: 1,
    spec: { handlingFactor: 1, liftFactor: 0.5, weightFactor: 1, tiresBroken: true },
  });
  assert.ok(scraped.peakSparks > 0, 'broken tyres');
  let redSparks = 0;
  scraped.fx.forEachParticle((p) => {
    if (p.color === '#ff1e0c' || p.color === '#ff5a28') redSparks++;
  });
  assert.ok(redSparks > 0, 'sparks are bright red');
  assert.equal(driveFx({
    vx: 40,
    airborne: true,
    spec: { handlingFactor: 1, liftFactor: 0.5, weightFactor: 1, tiresBroken: true },
  }).peakSparks, 0);
});

test('damage smoke density stays close across refresh rates', () => {
  const at = (hz) => driveFx({ integrity: 10 }, { frames: Math.round(1.2 * hz), dt: 1 / hz }).peakSmoke;
  const a = at(30);
  const b = at(60);
  const c = at(144);
  assert.ok(a > 0 && b > 0 && c > 0);
  assert.ok(Math.abs(a - b) <= Math.max(6, b * 0.45), `30 Hz ${a} vs 60 Hz ${b}`);
  assert.ok(Math.abs(c - b) <= Math.max(6, b * 0.45), `144 Hz ${c} vs 60 Hz ${b}`);
});

const powerSpec = (over = {}) => ({
  handlingFactor: 1, liftFactor: 0.5, weightFactor: 1, mass: 1,
  P: 18000, T: 900, Thigh: 420, topSpeed: 192, cda: 1,
  drivetrainMode: 'RWD', ...over,
});

const waterTrack = (surface = S.WATER) => ({
  ...flat(surface),
  getWaterLevelAt: () => 4,
  getTerrainHeightAt: () => 0,
});

function spinUp({ surface = S.MUD, spec = powerSpec(), over = {}, frames = 80, track = null, dt = 1 / 60, accel = 90, hold = false } = {}) {
  const fx = new VehicleFx();
  const r = car(1, { vx: 8, rpm: 0.72, gear: 1, spec, ...over });
  const racers = [r];
  const ground = track || flat(surface);
  let peak = 0;
  const colors = new Set();
  const offsets = [];
  for (let i = 0; i < frames; i++) {
    if (!hold) {
      r.vx += accel * dt;
      r.x += r.vx * dt;
    }
    fx.update(racers, ground, dt);
    peak = Math.max(peak, fx.countParticles('slip'));
    fx.forEachParticle((p) => {
      colors.add(p.color);
      offsets.push(p.x - r.x);
    });
  }
  return { fx, r, racers, track: ground, peak, colors, offsets };
}

test('wheel dust colours follow the surface under the tyre', () => {
  assert.deepEqual(tractionDustStyle(S.PAVEMENT).rgb, [244, 246, 248]);
  assert.deepEqual(tractionDustStyle(S.START_FINISH).rgb, tractionDustStyle(S.PAVEMENT).rgb);
  assert.deepEqual(tractionDustStyle(S.DIRT).rgb, [210, 180, 140]);
  assert.deepEqual(tractionDustStyle(S.OFFROAD).rgb, [179, 164, 140]);
  assert.deepEqual(tractionDustStyle(S.ROCKS).rgb, [28, 28, 30]);
  assert.deepEqual(tractionDustStyle(S.MUD).rgb, [107, 68, 35]);
  assert.deepEqual(tractionDustStyle(S.GRASS).rgb, [61, 154, 58]);
  assert.deepEqual(tractionDustStyle(S.DIRT_TRACK).rgb, [196, 160, 106]);
  assert.deepEqual(tractionDustStyle(S.WATER).rgb, [56, 164, 232]);
  assert.deepEqual(tractionDustStyle(S.DIRT, true).rgb, tractionDustStyle(S.WATER).rgb);
  assert.equal(tractionDustStyle(S.WALL), null);
  assert.equal(tractionDustStyle(S.OUT_OF_BOUNDS), null);
});

test('losing forward traction throws surface-coloured particles from the driven wheels', () => {
  const hooked = spinUp({
    surface: S.PAVEMENT, accel: 0, frames: 50,
    spec: powerSpec({ P: 4900, T: 55, Thigh: 40, drivetrainMode: 'AWD' }),
    over: { vx: 90, rpm: 0.55, gear: 4 },
  });
  assert.equal(hooked.peak, 0, 'a car holding speed does not throw traction dust');
  const spinning = spinUp();
  assert.ok(spinning.peak > 0, 'a hard launch on mud throws dust');
  assert.ok(spinning.colors.has(tractionDustStyle(S.MUD).color), 'mud dust is brown');
  assert.equal(spinUp({ over: { airborne: true } }).peak, 0);
  assert.equal(spinUp({ spec: powerSpec({ engineBroken: true }) }).peak, 0);

  for (const [surface, track] of [
    [S.PAVEMENT, null], [S.DIRT, null], [S.OFFROAD, null], [S.ROCKS, null],
    [S.GRASS, null], [S.DIRT_TRACK, null], [S.MUD, null],
    [S.WATER, waterTrack()],
  ]) {
    const got = spinUp({ surface, track });
    assert.ok(got.peak > 0, `${surface} launch throws particles`);
    const want = tractionDustStyle(surface, surface === S.WATER).color;
    assert.ok(got.colors.has(want), `${surface} particles use ${want}`);
  }

  const pool = spinUp({ surface: S.DIRT, track: waterTrack(S.DIRT) });
  assert.ok(pool.peak > 0 && pool.colors.has(tractionDustStyle(S.WATER).color), 'a wheel under water throws blue spray');
});

test('RWD dust comes from the rear tyres; AWD uses every driven wheel', () => {
  const rear = spinUp({ spec: powerSpec({ drivetrainMode: 'RWD' }), frames: 24, hold: true });
  assert.ok(rear.offsets.length > 0);
  assert.ok(Math.max(...rear.offsets) < 1.2, `RWD dust stays behind the nose, got ${Math.max(...rear.offsets)}`);

  const all = spinUp({ spec: powerSpec({ drivetrainMode: 'AWD' }), frames: 36, hold: true });
  const front = all.offsets.filter((dx) => dx > 1).length;
  const back = all.offsets.filter((dx) => dx < -1).length;
  assert.ok(front > 0 && back > 0, `AWD dust from both axles (front ${front}, rear ${back})`);
});

test('traction dust density stays close across refresh rates', () => {
  const at = (hz) => spinUp({ frames: Math.round(1.1 * hz), dt: 1 / hz }).peak;
  const a = at(30);
  const b = at(60);
  const c = at(144);
  assert.ok(a > 0 && b > 0 && c > 0);
  assert.ok(Math.abs(a - b) <= Math.max(6, b * 0.5), `30 Hz ${a} vs 60 Hz ${b}`);
  assert.ok(Math.abs(c - b) <= Math.max(6, b * 0.5), `144 Hz ${c} vs 60 Hz ${b}`);
});

test('traction dust never writes to the racer', () => {
  const r = Object.freeze(car(1, {
    vx: 12, rpm: 0.7, gear: 1,
    spec: Object.freeze(powerSpec()),
  }));
  const before = JSON.stringify(r);
  const fx = new VehicleFx();
  const racers = [r];
  const track = flat(S.MUD);
  for (let i = 0; i < 20; i++) fx.update(racers, track, 1 / 60);
  assert.equal(JSON.stringify(r), before);
});

test('forwardTractionLoss is high on a spinning mud launch and zero when hooked up', () => {
  const spinning = car(1, { vx: 10, rpm: 0.75, gear: 1, spec: powerSpec() });
  const hooked = car(1, {
    vx: 90, rpm: 0.5, gear: 4,
    spec: powerSpec({ P: 4900, T: 55, Thigh: 40, drivetrainMode: 'AWD' }),
  });
  const mud = flat(S.MUD);
  const pave = flat(S.PAVEMENT);
  assert.ok(forwardTractionLoss(spinning, mud, { fwdAccel: 40 }).severity > 0);
  assert.equal(forwardTractionLoss(hooked, pave, { fwdAccel: 0 }).severity, 0);
  assert.equal(forwardTractionLoss(hooked, pave, { fwdAccel: -40 }).driving, false);
  assert.equal(forwardTractionLoss(spinning, mud, { fwdAccel: 40 }).drive, 'RWD');
});

test('a stationary car throws no traction dust on any surface or slope', () => {
  for (const surface of [S.PAVEMENT, S.DIRT, S.OFFROAD, S.ROCKS, S.GRASS, S.DIRT_TRACK, S.MUD, S.WATER]) {
    for (const grade of [-0.3, 0, 0.3]) {
      const track = { ...flat(surface), getDriveHeightAt: (x) => x * grade };
      for (const over of [{ rpm: 0.12 }, { rpm: 0.72 }, { rpm: 0.12, inReverse: true }]) {
        const parked = spinUp({ track, hold: true, over: { vx: 0, ...over } });
        assert.equal(parked.peak, 0, `${surface} grade ${grade} ${JSON.stringify(over)}`);
      }
    }
  }
});

test('damage cues never write to the racer', () => {
  const r = car(1, {
    vx: 40, integrity: 12, tireDragSide: -1,
    spec: Object.freeze({ handlingFactor: 1, liftFactor: 0.5, weightFactor: 1, engineBroken: true, tiresBroken: true }),
  });
  const before = JSON.stringify(r);
  const fx = new VehicleFx();
  const racers = [r];
  const track = flat();
  for (let i = 0; i < 40; i++) {
    r.x += r.vx / 60;
    fx.update(racers, track, 1 / 60);
  }
  r.x = 0;
  assert.equal(JSON.stringify(r), before);
  assert.ok(fx.stainCount > 0);
  assert.ok(fx.countParticles('smoke') > 0);
  assert.ok(fx.countParticles('spark') > 0);
});

console.log(`vehicle-fx: ${passed} passed`);
