// Phase 5 invariants: contact, flight and landing (public/src/sim/jump-predictor.js).
//
//   node tools/test-flight.mjs
//
// 1. Inputs in the air change nothing: steer, throttle, brake, drift and boost leave the arc,
//    heading and touchdown identical to the last bit.
// 2. Flight does not depend on the surface below: pavement and dirt give the same touchdown (1e-6).
// 3. Energy: with no aero, 1/2 |v|^2 + g z is constant in flight; aero only removes energy;
//    touchdown never adds it; a coasting ramp jump ends with less energy than it started.
// 4. No tunnelling at 400 wu/s: a 2 wu wide ridge stops a flying car.
// 5. One touchdown event and at most one landing damage event per flight.
// 6. Lip release: the car leaves a clean-edged ramp with vz = speed x grade.
// 7. 8-bit heightmaps: a quantized hill never throws the car or makes it float.
// 8. Shared predictor: predictFlight matches the racer step's touchdown.
// 9. Sheer faces: no speed, angle or tick phase lets a grounded car up a wall; it stops short
//    with flank damage once the speed into the face passes the safe speed.
// 10. Single-pixel height noise on flat 8-bit pavement (the Canyon Rally pit strip) never lifts
//    the body off the ground.
// 11-12. The same on the real Canyon Rally pit strip.
// 13. The Canyon Rally start straight looks flat: no bottom-out, rough or scrape damage, no rumble,
//    and no tick with the drive cut by a float, for any build or speed (8-bit terrace steps and
//    pixel noise are below what the suspension feels). Cars spawn at their resting height.
// 14. A touchdown leaves the body at its resting height (no float with the drive cut afterwards).
// 15. A visible dip on an 8-bit map still costs damage (positive control for 13).
// 16. Downforce on crests: the speed at which a car leaves a convex crest matches the shared
//    predictor the AI plans with (predictFlight with contactAccel = contactGravity), and a spoiler
//    raises it, so a downforce build is not told to lift off where it would stay planted.
import assert from 'node:assert/strict';
import { loadSim, makeStrip, labBuilds } from './physics-lab/lib.mjs';
import { setDamageObserver } from '../public/src/sim/damage-model.js';

const sim = await loadSim();
const P = sim.physics;
const G = P.GRAVITY;
const DT = 1 / 60;
const builds = labBuilds(sim);
let passed = 0;
const check = (name, fn) => {
  fn();
  passed += 1;
  console.log(`  ok  ${name}`);
};
const NEUTRAL = { throttle: 0, brake: 0, steer: 0, boost: false, drift: false, handbrake: false, shiftUp: false, shiftDown: false };

function spawn(buildId, strip, { x = 0, z = null, speed = 0, vz = 0, airborne = false, specMutate = null } = {}) {
  const build = structuredClone(builds[buildId]);
  const spec = sim.config.applyBuildToSpec(sim.config.VEHICLES[0], sim.parts.computeBuildStats(build));
  if (specMutate) specMutate(spec);
  const r = P.createRacer(spec, { x, y: 0, heading: 0, t: 0.5 }, true, 0, strip.getHeightAt(x, 0), spec.transmissionMode, { build, seed: 1 });
  r.vx = speed;
  r.speed = speed;
  r.vz = vz;
  r.groundZ = strip.getHeightAt(x, 0);
  r.z = z ?? r.groundZ;
  r.airborne = airborne;
  r.gear = 3;
  r.startedRace = true;
  return r;
}
const step = (r, strip, input, k) => P.stepRacerPhysics(r, { ...NEUTRAL, ...input }, strip, DT, k * DT, [], 3, false);
const energy = (r) => 0.5 * (r.vx * r.vx + r.vy * r.vy + r.vz * r.vz) + G * r.z;

/** Fly until touchdown; returns per-tick states while airborne and the landed racer. */
function flyToTouchdown(r, strip, inputFor = () => NEUTRAL, maxTicks = 600) {
  const states = [];
  for (let k = 0; k < maxTicks; k++) {
    const wasAir = r.airborne;
    step(r, strip, inputFor(k), k);
    if (wasAir && r.airborne) states.push([r.x, r.y, r.z, r.vx, r.vy, r.vz, r.heading]);
    if (wasAir && !r.airborne) return { states, landed: true, k };
    if (r.exploded) return { states, landed: false, k };
  }
  return { states, landed: false };
}

// Cliff: a 30 wu plateau ending at x = 50, flat ground beyond.
const cliff = (surfaceBeyond = 'PAVEMENT') => makeStrip({
  height: (x) => (x < 50 ? 30 : 0),
  surface: (x) => (x < 50 ? 'PAVEMENT' : surfaceBeyond),
});

check('inputs in the air change nothing (arc, heading, touchdown)', () => {
  for (const id of ['starter', 'benchmark_street_car', 'benchmark_lifted_truck']) {
    const s = cliff();
    const a = spawn(id, s, { x: 60, z: 40, speed: 150, vz: 25, airborne: true });
    const b = spawn(id, s, { x: 60, z: 40, speed: 150, vz: 25, airborne: true });
    const ra = flyToTouchdown(a, s);
    const wild = (k) => ({ throttle: k % 2, brake: (k + 1) % 2, steer: k % 3 === 0 ? 1 : -1, drift: k % 4 < 2, handbrake: k % 5 < 2, boost: true });
    const rb = flyToTouchdown(b, s, wild);
    assert.ok(ra.landed && rb.landed, `${id}: both land`);
    assert.equal(ra.states.length, rb.states.length, `${id}: same air time`);
    for (let i = 0; i < ra.states.length; i++) assert.deepEqual(rb.states[i], ra.states[i], `${id}: tick ${i} identical`);
    assert.equal(b.x, a.x, `${id}: touchdown x`);
    assert.equal(b.heading, a.heading, `${id}: heading`);
  }
});

check('flight is the same over pavement and dirt (1e-6)', () => {
  for (const id of ['starter', 'benchmark_rally_compact']) {
    const sp = cliff('PAVEMENT');
    const sd = cliff('DIRT');
    const a = spawn(id, sp, { x: 60, z: 40, speed: 140, vz: 30, airborne: true });
    const b = spawn(id, sd, { x: 60, z: 40, speed: 140, vz: 30, airborne: true });
    flyToTouchdown(a, sp);
    flyToTouchdown(b, sd);
    for (const k of ['x', 'y', 'z', 'vx', 'vy', 'vz']) assert.ok(Math.abs(a[k] - b[k]) <= 1e-6, `${id}: ${k} ${a[k]} vs ${b[k]}`);
  }
});

check('energy: conserved in flight without aero, aero and touchdown only remove it', () => {
  const s = cliff();
  const a = spawn('benchmark_trail_suv', s, { x: 60, z: 60, speed: 160, vz: 40, airborne: true, specMutate: (sp) => { sp.cda = 0; } });
  const e0 = energy(a);
  let maxDrift = 0;
  for (let k = 0; k < 600 && a.airborne; k++) {
    const before = energy(a);
    const wasAir = a.airborne;
    step(a, s, NEUTRAL, k);
    if (a.airborne) maxDrift = Math.max(maxDrift, Math.abs(energy(a) - e0) / e0);
    else if (wasAir) assert.ok(energy(a) <= before + 1e-9, 'touchdown adds no energy');
  }
  assert.ok(maxDrift < 1e-9, `flight energy drift ${maxDrift}`);
  const b = spawn('benchmark_trail_suv', s, { x: 60, z: 60, speed: 160, vz: 40, airborne: true });
  let last = energy(b);
  for (let k = 0; k < 600 && b.airborne; k++) {
    step(b, s, NEUTRAL, k);
    if (b.airborne) {
      assert.ok(energy(b) <= last + 1e-9, 'aero never adds energy');
      last = energy(b);
    }
  }
});

check('energy: a coasting ramp jump ends with less energy than it started', () => {
  // Flat run-in, 20% ramp 60 wu long, clean edge, flat landing.
  const ramp = makeStrip({ height: (x) => (x > 100 && x < 160 ? (x - 100) * 0.2 : 0) });
  const r = spawn('benchmark_rally_compact', ramp, { x: 0, speed: 150 });
  const e0 = energy(r);
  let flew = false;
  for (let k = 0; k < 240; k++) {
    step(r, ramp, NEUTRAL, k);
    if (r.airborne) flew = true;
  }
  assert.ok(flew, 'the ramp throws the car');
  assert.ok(energy(r) < e0, `energy ${energy(r)} < ${e0}`);
});

check('no tunnelling at 400 wu/s through a 2 wu ridge', () => {
  const ridge = makeStrip({ height: (x) => (x >= 200 && x <= 202 ? 40 : 0) });
  for (const id of ['benchmark_street_car', 'benchmark_lifted_truck']) {
    const r = spawn(id, ridge, { x: 100, z: 10, speed: 400, vz: 0, airborne: true });
    let crossedBelowTop = false;
    for (let k = 0; k < 30; k++) {
      const x0 = r.x;
      step(r, ridge, NEUTRAL, k);
      if (x0 < 200 && r.x > 202 && r.z < 40) crossedBelowTop = true;
      if (r.exploded) break;
    }
    assert.ok(!crossedBelowTop, `${id} passed through the ridge`);
    assert.ok(r.x <= 202.5, `${id} ended at x ${r.x}`);
  }
  assert.equal(P.physicsGuard.trips, 0, 'guard never trips at 400 wu/s');
});

check('one touchdown and at most one landing damage event per flight', () => {
  const s = cliff();
  let landings = 0;
  let events = 0;
  P.setLandingObserver(() => { landings += 1; });
  P.setDamageObserver((who, cause) => { if (cause === 'landing') events += 1; });
  const r = spawn('benchmark_street_car', s, { x: 60, z: 60, speed: 120, vz: 0, airborne: true });
  for (let k = 0; k < 240; k++) step(r, s, NEUTRAL, k);
  P.setLandingObserver(null);
  P.setDamageObserver(null);
  assert.equal(landings, 1, 'one touchdown');
  assert.equal(events, 1, 'one damage event for a 60 wu fall');
});

check('lip release: vz = speed x grade, then the exact arc', () => {
  const ramp = makeStrip({ height: (x) => (x > 100 && x < 180 ? (x - 100) * 0.3 : 0) });
  const r = spawn('benchmark_street_car', ramp, { x: 0, speed: 150 });
  let release = null;
  for (let k = 0; k < 120 && !r.airborne; k++) {
    const pre = { x: r.x, vx: r.vx, vz: r.vz, z: r.z, g: r.groundZ };
    step(r, ramp, { throttle: 0.4 }, k);
    if (!release && r.z > r.groundZ + 1e-9) release = pre;
  }
  assert.ok(release, 'released');
  const ratio = release.vz / (release.vx * 0.3);
  assert.ok(Math.abs(ratio - 1) < 0.01, `launch vz ratio ${ratio}`);
});

check('8-bit heights: a quantized hill never throws the car or floats it', () => {
  const maxH = 110;
  const q = maxH / 255;
  const ground = (x) => {
    // 30 wu up at 10%, 200 flat, 30 down at -10%, as a smooth crest/sag profile (R ~ 2000).
    if (x < 200) return 0;
    if (x < 500) return (x - 200) * 0.1;
    if (x < 700) return 30;
    if (x < 1000) return 30 - (x - 700) * 0.1;
    return 0;
  };
  const pix = (i) => Math.round(ground(i) / q) * q;
  const bilinear = (x) => { const i = Math.floor(x); const f = x - i; return pix(i) * (1 - f) + pix(i + 1) * f; };
  const strip = makeStrip({ height: (x) => bilinear(x) });
  strip.mapDef = { maxHeight: maxH };
  strip.heightValues = true;
  assert.ok(Math.abs(P.heightQuantum(strip) - q) < 1e-12);
  for (const speed of [120, 200]) {
    const r = spawn('benchmark_street_car', strip, { x: 0, speed });
    let floats = 0;
    for (let k = 0; k < Math.round((1100 / speed) * 60); k++) {
      step(r, strip, { throttle: 0.6 }, k);
      assert.ok(!r.airborne, `airborne at x ${r.x.toFixed(1)} (${speed} wu/s)`);
      if (r.z > r.groundZ + q + 1e-9) floats += 1;
    }
    assert.equal(floats, 0, `${floats} float ticks at ${speed} wu/s`);
  }
});

check('predictFlight matches the racer step', () => {
  const s = cliff();
  const r = spawn('benchmark_rally_compact', s, { x: 60, z: 45, speed: 130, vz: 20, airborne: true });
  const spec = r.spec;
  const mass = P.drivelineFromSpec(spec).mass;
  const pred = P.predictFlight({ z0: 45, vz0: 20, vh0: 130, groundAt: (d) => s.getHeightAt(60 + d, 0), cda: spec.cda ?? 1, mass });
  flyToTouchdown(r, s);
  assert.ok(Math.abs(r.x - 60 - pred.distance) < 0.05, `touchdown ${r.x - 60} vs predicted ${pred.distance}`);
});

check('sheer faces stop the car at any speed, angle and phase (no climbing, flank damage)', () => {
  // 24 wu face at x = 300, approached from below at up to 400 wu/s.
  const face = makeStrip({ height: (x) => (x < 300 ? 0 : 24) });
  for (const id of ['benchmark_street_car', 'benchmark_lifted_truck']) {
    for (const speed of [90, 160, 230, 310, 400]) {
      for (const phase of [0, 0.37, 0.71]) {
        for (const angle of [0, 0.35]) {
          let flank = 0;
          P.setDamageObserver((who, cause, amount) => { if (cause === 'flank') flank += amount; });
          const r = spawn(id, face, { x: 200 + phase, speed });
          r.heading = angle;
          r.vx = Math.cos(angle) * speed;
          r.vy = Math.sin(angle) * speed;
          let maxZ = 0;
          for (let k = 0; k < 60; k++) {
            step(r, face, NEUTRAL, k);
            maxZ = Math.max(maxZ, r.z);
            if (r.exploded) break;
          }
          P.setDamageObserver(null);
          assert.ok(maxZ < 1, `${id} ${speed} wu/s angle ${angle}: climbed to z ${maxZ.toFixed(2)}`);
          assert.ok(r.x < 300, `${id} ${speed}: passed the face (x ${r.x.toFixed(1)})`);
          // Below ~160 the car coasts down to the flank's safe speed over the 100 wu run-in.
          if (speed >= 160) assert.ok(flank > 0, `${id} ${speed} angle ${angle}: no flank damage`);
        }
      }
    }
  }
});

check('independent +-1 level noise on every pixel: never airborne, body within 0.5 wu', () => {
  const maxH = 88;
  const q = maxH / 255;
  let seed = 12345;
  const rnd = () => { seed = (seed * 1103515245 + 12345) >>> 0; return seed / 4294967296; };
  const noise = new Float64Array(64 * 64);
  for (let i = 0; i < noise.length; i++) noise[i] = (70 + Math.floor(rnd() * 3) - 1) * q; // +-1 level per pixel
  const pix = (i, j) => noise[(((j % 64) + 64) % 64) * 64 + (((i % 64) + 64) % 64)];
  const height = (x, y) => {
    const i = Math.floor(x);
    const j = Math.floor(y);
    const fx = x - i;
    const fy = y - j;
    return (pix(i, j) * (1 - fx) + pix(i + 1, j) * fx) * (1 - fy) + (pix(i, j + 1) * (1 - fx) + pix(i + 1, j + 1) * fx) * fy;
  };
  const strip = makeStrip({ height, surface: 'PIT_STRIP' });
  strip.mapDef = { maxHeight: maxH };
  strip.heightValues = true;
  for (const id of ['benchmark_street_car', 'benchmark_lifted_truck']) {
    for (const speed of [120, 200, 280]) {
      const r = spawn(id, strip, { x: 0, speed });
      r.vy = speed * 0.2; // diagonal across the pixel grid
      let maxGap = 0;
      for (let k = 0; k < 240; k++) {
        step(r, strip, { throttle: 0.5 }, k);
        assert.ok(!r.airborne, `${id} ${speed}: airborne on flat pavement`);
        maxGap = Math.max(maxGap, r.z - r.groundZ);
      }
      assert.ok(maxGap <= 0.5, `${id} ${speed}: body floated ${maxGap.toFixed(3)} wu`);
    }
  }
});

check('Canyon Rally pit strip: the body stays on the pavement (within one height level)', () => {
  const track = sim.loader.loadServerTrack('canyon-rally', false);
  const S = sim.trackData.SURFACE_TYPES;
  const q = P.heightQuantum(track);
  const line = [];
  for (let i = 0; i < 40; i++) {
    const sp = track.spline[i];
    for (let l = -60; l <= 60; l += 2) {
      const x = sp.x + sp.nx * l;
      const y = sp.y + sp.ny * l;
      if (track.getSurfaceAt(x, y) === S.PIT_STRIP) { line.push({ x: x + sp.nx * 4, y: y + sp.ny * 4 }); break; }
    }
  }
  assert.ok(line.length > 20, 'found the pit strip');
  for (const id of ['benchmark_street_car', 'benchmark_lifted_truck']) {
    for (const speed of [120, 170, 220, 280]) {
      const build = structuredClone(builds[id]);
      const spec = sim.config.applyBuildToSpec(sim.config.VEHICLES[0], sim.parts.computeBuildStats(build));
      const hd = Math.atan2(line[1].y - line[0].y, line[1].x - line[0].x);
      const r = P.createRacer(spec, { x: line[0].x, y: line[0].y, heading: hd, t: 0 }, true, 0, track.getHeightAt(line[0].x, line[0].y), spec.transmissionMode, { build, seed: 1 });
      r.vx = Math.cos(hd) * speed;
      r.vy = Math.sin(hd) * speed;
      r.speed = speed;
      r.gear = 3;
      r.startedRace = true;
      let idx = 1;
      let maxGap = 0;
      for (let k = 0; k < 600 && idx < line.length - 1; k++) {
        while (idx < line.length - 1 && Math.hypot(line[idx].x - r.x, line[idx].y - r.y) < 12) idx++;
        let d = Math.atan2(line[idx].y - r.y, line[idx].x - r.x) - r.heading;
        while (d > Math.PI) d -= 2 * Math.PI;
        while (d < -Math.PI) d += 2 * Math.PI;
        P.stepRacerPhysics(r, { ...NEUTRAL, throttle: r.speed < speed ? 1 : 0, steer: Math.max(-1, Math.min(1, d * 2)) }, track, DT, k * DT, [], 3, false);
        assert.ok(!r.airborne, `${id} ${speed}: airborne on the pit strip`);
        maxGap = Math.max(maxGap, r.z - r.groundZ);
      }
      assert.ok(maxGap <= q, `${id} ${speed}: body ${maxGap.toFixed(3)} wu above the pit strip`);
    }
  }
});

check('Canyon Rally start straight: no geometry damage, rumble or drive cut on flat-looking pavement', () => {
  const track = sim.loader.loadServerTrack('canyon-rally', false);
  const q = P.heightQuantum(track);
  const x0 = 248, y0 = 760, y1 = 440;
  const hd = -Math.PI / 2;
  for (const id of ['starter', 'benchmark_street_car', 'benchmark_lifted_truck']) {
    for (const speed of [80, 120, 160, 200]) {
      const build = structuredClone(builds[id]);
      const spec = sim.config.applyBuildToSpec(sim.config.VEHICLES[0], sim.parts.computeBuildStats(build));
      const r = P.createRacer(spec, { x: x0, y: y0, heading: hd, t: 0 }, true, 0, P.restingHeightAt(track, x0, y0, hd), spec.transmissionMode, { build, seed: 1 });
      r.vx = 0;
      r.vy = -speed;
      r.speed = speed;
      r.gear = 4;
      r.startedRace = true;
      const geo = {};
      setDamageObserver((rr, cause, a) => { if (rr === r && ['bottomOut', 'rough', 'scrape', 'flank', 'landing'].includes(cause)) geo[cause] = (geo[cause] || 0) + a; });
      for (let k = 0; k < 600 && r.y > y1; k++) {
        assert.ok(!(r.z > r.groundZ + q + 1e-9), `${id} ${speed}: drive cut by a float at y=${r.y.toFixed(1)}`);
        const herr = Math.atan2(Math.sin(hd - r.heading), Math.cos(hd - r.heading));
        step(r, track, { throttle: r.speed < speed ? 1 : 0, steer: Math.max(-1, Math.min(1, herr * 3 + (r.x - x0) * 0.05)) }, k);
        assert.ok(!r.airborne, `${id} ${speed}: airborne at y=${r.y.toFixed(1)}`);
        assert.ok(r.rumble <= 0.5, `${id} ${speed}: rumble ${r.rumble.toFixed(2)} at y=${r.y.toFixed(1)}`);
      }
      setDamageObserver(null);
      assert.deepEqual(geo, {}, `${id} ${speed}: geometry damage ${JSON.stringify(geo)}`);
    }
  }
});

check('a touchdown leaves the body at its resting height', () => {
  const strip = makeStrip({ height: (x) => (x < 50 ? 30 : 0) });
  const r = spawn('benchmark_street_car', strip, { x: 20, speed: 150 });
  const res = flyToTouchdown(r, strip);
  assert.ok(res.landed, 'landed');
  assert.ok(Math.abs(r.z - P.restingHeightAt(strip, r.x, r.y, r.heading)) < 1e-9, 'body at the resting height');
  assert.equal(r.groundZ, r.z);
});

check('a visible 8-bit dip still costs damage (45% sides, 4 wu deep, 160 wu/s)', () => {
  const maxH = 88;
  const q = maxH / 255;
  const strip = makeStrip({ height: (x) => Math.round((30 - Math.max(0, 4 - 0.45 * Math.abs(x - 300))) / q) * q });
  strip.mapDef = { maxHeight: maxH };
  strip.heightValues = true;
  const r = spawn('benchmark_street_car', strip, { x: 150, speed: 160 });
  r.z = r.groundZ = P.restingHeightAt(strip, 150, 0, 0);
  let total = 0;
  setDamageObserver((rr, cause, a) => { if (rr === r && (cause === 'bottomOut' || cause === 'landing')) total += a; });
  for (let k = 0; k < 200 && r.x < 450; k++) step(r, strip, { throttle: r.speed < 160 ? 1 : 0 }, k);
  setDamageObserver(null);
  assert.ok(total > 1, `dip damage ${total.toFixed(2)}`);
});

check('crest release with downforce matches the shared predictor, and a spoiler raises it', () => {
  for (const K of [0.004, 0.002]) {
    // Flat to x=100, then a parabolic crest (curvature 2K), then the tangent line down.
    const h = (x) => (x <= 100 ? 50 : (x <= 200 ? 50 - K * (x - 100) ** 2 : 50 - K * 1e4 - 2 * K * 100 * (x - 200)));
    const strip = makeStrip({ height: h });
    const bisect = (leaves) => {
      let lo = 30;
      let hi = 400;
      for (let i = 0; i < 24; i++) {
        const m = (lo + hi) / 2;
        if (leaves(m)) hi = m;
        else lo = m;
      }
      return hi;
    };
    const release = {};
    for (const [name, extra] of [['bare', []], ['spoiler', ['opt_spoiler']]]) {
      const build = structuredClone(builds.benchmark_street_car);
      build.parts.options = [...build.parts.options, ...extra.map((partId) => ({ partId, quality: 'STANDARD', broken: false }))];
      const spec = sim.config.applyBuildToSpec(sim.config.VEHICLES[0], sim.parts.computeBuildStats(build));
      // Racer step: lowest speed (at the start of the crest) that leaves the ground before x=200.
      let vAtCrest = null;
      const physLeaves = (v) => {
        const r = P.createRacer(spec, { x: 40, y: 0, heading: 0, t: 0.5 }, true, 0, h(40), spec.transmissionMode, { build, seed: 1 });
        r.vx = v;
        r.speed = v;
        r.gear = 4;
        r.startedRace = true;
        r.z = r.groundZ = P.restingHeightAt(strip, 40, 0, 0);
        let vAt = null;
        for (let k = 0; k < 600 && r.x < 200; k++) {
          step(r, strip, { throttle: 1 }, k);
          if (r.x >= 100 && vAt == null) vAt = r.speed;
          if (r.airborne) { vAtCrest = vAt; return true; }
        }
        return false;
      };
      bisect(physLeaves);
      const vPred = bisect((v) => P.predictFlight({
        z0: h(100), vz0: 0, vh0: v, groundAt: (d) => h(100 + d), maxT: 3, contactAccel: P.contactGravity(spec, v),
      }).released);
      assert.ok(vAtCrest != null, `K=${K} ${name}: the car never left the crest`);
      const err = Math.abs(vPred - vAtCrest) / vAtCrest;
      assert.ok(err < 0.04, `K=${K} ${name}: predicted release ${vPred.toFixed(1)} vs racer step ${vAtCrest.toFixed(1)} wu/s`);
      release[name] = vAtCrest;
    }
    assert.ok(release.spoiler > release.bare * 1.05,
      `K=${K}: spoiler release ${release.spoiler.toFixed(1)} not above bare ${release.bare.toFixed(1)} wu/s`);
  }
});

console.log(`\n${passed} flight checks passed.`);
