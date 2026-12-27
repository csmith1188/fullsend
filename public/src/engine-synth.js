// Per-engine exhaust sound: profiles, part mixing and the pulse synth.
//
// Audio only and not a rule module (not in the compat hash). No imports and no DOM, so the
// same file runs in the AudioWorklet (engine-worklet.js) and in Node (tools/generate-engine-samples.mjs).
//
// Model: a 4-stroke pulse train. Each firing event sends one impulse, sized by the engine's
// cylinder count, firing order and bank layout, through a pressure lobe (one-pole decay) and two
// exhaust resonances (two-pole damped sines). The layout makes the tone: an even inline-4 buzzes,
// a cross-plane V8's uneven bank spacing burbles.
//
// Mixing (resolveEngineSound): the engine part's `capabilities.engineSound` picks the base
// profile; option parts add layers (`turboSound`, `superchargerSound`, `intakeSound`); boost and
// damage change it live. `capabilities.exhaustSound: 'classic'` (opt_exhaust) overrides all of it
// with the original shared voice (EngineVoice in audio.js). Broken parts drop out because
// capabilities are compiled from intact parts only.
//
// Boost is a layer of its own (BOOST_SOUND + each profile's `boost`): an rpm-locked whine that
// pulses with the cylinders, a combustion roar that climbs with road speed, harder firing pulses,
// a kick when it lights, a soft purge hiss when it stops, and a few pops if the driver lifts. Road speed matters because
// game rpm stops at redline while a boosted car keeps accelerating.

// Game rpm (physics `racer.rpm`): 0.14 at idle, 1.0 at redline, a little over when over-revved.
export const GAME_IDLE_RPM = 0.14;
export function gameRpmToNorm(rpm) {
  const r = (Number(rpm) - GAME_IDLE_RPM) / (1 - GAME_IDLE_RPM);
  return r < 0 ? 0 : (r > 1.1 ? 1.1 : r);
}

// level: output gain so every profile's demo drive has RMS PULSE_OUTPUT_RMS (the classic voice's
// loudness / CLASSIC_MATCH_GAIN, which leaves tanh headroom for the pulse peaks). Measure with
// `node tools/generate-engine-samples.mjs --calibrate` after changing a profile.
export const PULSE_OUTPUT_RMS = 0.2;
// The classic voice's own pre-gain RMS over the same drive is 0.4734: the game voice multiplies
// pulse output by this so both voices sit at the same loudness under the same volume.
export const CLASSIC_MATCH_GAIN = 0.4734 / PULSE_OUTPUT_RMS;

// Boost layer mix. Levels are relative to the engine's own loudness (PULSE_OUTPUT_RMS / level), so
// every engine's boost sits equally far above it. Per-engine character is the profile's `boost`:
// order = whine cycles per crank revolution, roar = roar band centre (Hz) at a standstill.
export const BOOST_SOUND = Object.freeze({
  attack: 0.07, release: 0.2, // seconds
  pulse: 0.35, // extra firing-pulse size
  whine: 0.85, // whine level
  whineSpeed: 0.35, // whine pitch gained from standstill to rated top speed
  roar: 1.5, roarSpeed: 1.6, // roar level; band centre gained by rated top speed
  kick: 1.3, kickTau: 0.12,
  purge: 0.6, purgeTau: 0.16,
  popsMin: 2, popsMax: 4, // exhaust pops after a boost, only off the throttle...
  popWindow: 1.1, // ...and only this many seconds after it stops
});
// Exhaust pop (boost release, V8 overrun): a low thump that drops in pitch plus a dull burst of
// low-passed noise. The gap keeps pops apart: closer or brighter ones blur into a crackle.
export const POP_SOUND = Object.freeze({
  level: 2.6, noise: 1.6,
  attack: 0.002, tau: 0.032, // seconds
  gapMin: 0.13, gapMax: 0.34, // seconds between pops, picked at random
});
export const MAX_SPEED_NORM = 2;

export const ENGINE_SOUND_PROFILES = Object.freeze({
  inline4: Object.freeze({
    label: 'Inline-4',
    cyl: 4, idle: 850, redline: 7600,
    // even firing, one bank
    pattern: [{ a: 1, dt: 0 }, { a: 0.96, dt: 0 }, { a: 1, dt: 0 }, { a: 0.97, dt: 0 }],
    jitter: 0.04, lope: 0,
    lobe: { a: 0.35, tau: 0.0015 },
    formants: [{ f: 980, tau: 0.0022, a: 0.9 }, { f: 2400, tau: 0.0008, a: 0.4 }],
    rasp: 0.10,
    cutBase: 2600, cutLoad: 3200,
    pops: 0, clatter: 0, turbo: 0, blower: 0,
    boost: { order: 8, roar: 900 }, popHz: 125,
    level: 0.6145,
  }),
  v6: Object.freeze({
    label: 'V6',
    cyl: 6, idle: 750, redline: 6800,
    // 60-degree V6: even fire, slight bank asymmetry -> nasal howl
    pattern: [1, 0.86, 1, 0.86, 1, 0.86].map((a, i) => ({ a, dt: i % 2 ? 0.006 : 0 })),
    jitter: 0.05, lope: 0.02,
    lobe: { a: 0.55, tau: 0.0025 },
    formants: [{ f: 640, tau: 0.003, a: 0.85 }, { f: 1500, tau: 0.0012, a: 0.35 }],
    rasp: 0.05,
    cutBase: 1900, cutLoad: 2600,
    pops: 0, clatter: 0, turbo: 0, blower: 0,
    boost: { order: 7.5, roar: 720 }, popHz: 105,
    level: 0.4638,
  }),
  v8: Object.freeze({
    label: 'Cross-plane V8',
    cyl: 8, idle: 700, redline: 6900,
    // Firing order 1-8-4-3-6-5-7-2 -> banks L R R L R L L R. Uneven per-bank spacing = burble.
    pattern: ['L', 'R', 'R', 'L', 'R', 'L', 'L', 'R'].map((b) => (
      b === 'L' ? { a: 1.0, dt: 0 } : { a: 0.78, dt: 0.016 }
    )),
    jitter: 0.08, lope: 0.22, // lumpy cam at idle
    lobe: { a: 0.95, tau: 0.004 },
    formants: [{ f: 290, tau: 0.005, a: 0.75 }, { f: 880, tau: 0.0016, a: 0.28 }],
    rasp: 0.03,
    cutBase: 1250, cutLoad: 2700,
    pops: 0.01, clatter: 0, turbo: 0, blower: 0,
    boost: { order: 6, roar: 480 }, popHz: 85,
    level: 0.4043,
  }),
  diesel: Object.freeze({
    label: 'Turbo inline-6 diesel',
    cyl: 6, idle: 650, redline: 4300,
    pattern: [1, 0.97, 1, 0.98, 1, 0.96].map((a) => ({ a, dt: 0 })),
    jitter: 0.06, lope: 0.04,
    lobe: { a: 1.0, tau: 0.006 },
    formants: [{ f: 155, tau: 0.008, a: 0.6 }, { f: 430, tau: 0.003, a: 0.32 }],
    rasp: 0,
    cutBase: 900, cutLoad: 1700,
    pops: 0, clatter: 0.55, turbo: 1, blower: 0,
    boost: { order: 9, roar: 380 }, popHz: 70,
    level: 0.3642,
  }),
});

// Option-part layers, applied in this order (order-independent: each only raises or adds).
export const ENGINE_SOUND_LAYERS = Object.freeze({
  turboSound: (p) => { p.turbo = Math.max(p.turbo, 1); },
  superchargerSound: (p) => { p.blower = Math.max(p.blower, 1); },
  intakeSound: (p) => { p.rasp += 0.06; p.cutLoad *= 1.15; },
});

const CLASSIC = Object.freeze({ voice: 'classic', key: 'classic' });
const resolved = new Map();

/** Which voice a car gets, from its merged part capabilities. */
export function resolveEngineSound(capabilities) {
  const caps = capabilities || {};
  if (caps.exhaustSound === 'classic') return CLASSIC;
  const baseId = caps.engineSound;
  const base = typeof baseId === 'string' ? ENGINE_SOUND_PROFILES[baseId] : null;
  if (!base) return CLASSIC;
  const layers = Object.keys(ENGINE_SOUND_LAYERS).filter((k) => caps[k]);
  const key = [baseId, ...layers].join('+');
  let out = resolved.get(key);
  if (!out) {
    const profile = {
      ...base,
      pattern: base.pattern.map((e) => ({ ...e })),
      lobe: { ...base.lobe },
      formants: base.formants.map((f) => ({ ...f })),
    };
    for (const k of layers) ENGINE_SOUND_LAYERS[k](profile);
    out = Object.freeze({ voice: 'pulse', key, profile: Object.freeze(profile) });
    resolved.set(key, out);
  }
  return out;
}

class Biquad {
  constructor() { this.x1 = 0; this.x2 = 0; this.y1 = 0; this.y2 = 0; this.b0 = 1; this.b1 = 0; this.b2 = 0; this.a1 = 0; this.a2 = 0; }
  set(type, f, q, sr) {
    const w = 2 * Math.PI * Math.min(f, sr * 0.45) / sr;
    const c = Math.cos(w);
    const al = Math.sin(w) / (2 * q);
    let b0, b1, b2;
    if (type === 'lp') { b0 = (1 - c) / 2; b1 = 1 - c; b2 = b0; }
    else if (type === 'hp') { b0 = (1 + c) / 2; b1 = -(1 + c); b2 = b0; }
    else { b0 = al; b1 = 0; b2 = -al; }
    const a0 = 1 + al;
    this.b0 = b0 / a0; this.b1 = b1 / a0; this.b2 = b2 / a0;
    this.a1 = (-2 * c) / a0; this.a2 = (1 - al) / a0;
    return this;
  }
  run(x) {
    const y = this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2;
    this.x2 = this.x1; this.x1 = x; this.y2 = this.y1; this.y1 = y;
    return y;
  }
}

/**
 * One engine voice. render(out, start, end, controls) adds nothing outside [start, end) and
 * holds controls constant over the block (k-rate), as the AudioWorklet does.
 * controls: rpm (normalized 0..1.1, see gameRpmToNorm), throttle 0..1, boost 0/1,
 * speed (road speed / rated top speed, 0..MAX_SPEED_NORM; only the boost layer uses it),
 * damage 0..1, pitch (rate multiplier: Doppler, rival spread), muffle (cutoff multiplier, distance).
 */
export class PulseEngineSynth {
  constructor(sampleRate, seed = 1) {
    this.sr = sampleRate;
    this.seed = (seed >>> 0) || 1;
    this.hp = new Biquad().set('hp', 28, 0.7, sampleRate);
    this.lp = new Biquad();
    this.raspBp = new Biquad().set('bp', 3200, 1.2, sampleRate);
    this.clatBp = new Biquad().set('bp', 2800, 2.5, sampleRate);
    this.popLp = new Biquad();
    this.bovBp = new Biquad().set('bp', 4200, 0.8, sampleRate);
    this.roarBp = new Biquad().set('bp', 900, 1.1, sampleRate);
    this.purgeBp = new Biquad().set('bp', 2400, 0.7, sampleRate);
    this.boostAttack = 1 - Math.exp(-1 / (BOOST_SOUND.attack * sampleRate));
    this.boostRelease = 1 - Math.exp(-1 / (BOOST_SOUND.release * sampleRate));
    this.kickDecay = Math.exp(-1 / (BOOST_SOUND.kickTau * sampleRate));
    this.purgeDecay = Math.exp(-1 / (BOOST_SOUND.purgeTau * sampleRate));
    this.clatDecay = Math.exp(-1 / (0.004 * sampleRate));
    this.popDecay = Math.exp(-1 / (POP_SOUND.tau * sampleRate));
    this.popAttack = 1 - Math.exp(-1 / (POP_SOUND.attack * sampleRate));
    this.bovDecay = Math.exp(-1 / (0.32 * sampleRate));
    this.loadCoef = 1 - Math.exp(-1 / (0.06 * sampleRate));
    this.boostUp = 1 - Math.exp(-1 / (0.55 * sampleRate));
    this.boostDown = 1 - Math.exp(-1 / (0.18 * sampleRate));
    this.p = null;
    this.reset();
  }

  reset() {
    this.cyclePhase = 0; this.nextEvent = 0; this.evIdx = 0; this.cycleAmp = 1;
    this.lobeY = 0; this.fY1 = [0, 0]; this.fY2 = [0, 0]; this.fX1 = [0, 0];
    this.clatEnv = 0; this.popEnv = 0; this.popAmp = 0; this.popPh = 0; this.popWait = 0; this.popsLeft = 0; this.popTime = 0; this.spool = 0; this.bov = 0; this.prevThrottle = 0;
    this.turboPh = 0; this.blowerPh = 0; this.load = 0; this.lpCount = 0;
    this.boostEnv = 0; this.boostPh = 0; this.kick = 0; this.purge = 0; this.prevBoost = 0; this.fireEnv = 0;
  }

  rand() {
    this.seed = (Math.imul(this.seed, 1664525) + 1013904223) >>> 0;
    return this.seed / 4294967296;
  }

  setProfile(profile) {
    const prevCyl = this.p ? this.p.cyl : 0;
    this.p = profile || null;
    if (!profile) return;
    const sr = this.sr;
    this.popLp.set('lp', profile.popHz * 4.5, 0.8, sr);
    this.lobeD = Math.exp(-1 / (profile.lobe.tau * sr));
    this.fCoef = profile.formants.slice(0, 2).map((f) => {
      const r = Math.exp(-1 / (f.tau * sr));
      const w = 2 * Math.PI * f.f / sr;
      return { a1: 2 * r * Math.cos(w), a2: r * r, g: r * Math.sin(w) * f.a };
    });
    while (this.fCoef.length < 2) this.fCoef.push({ a1: 0, a2: 0, g: 0 });
    if (profile.cyl !== prevCyl) { this.evIdx = 0; this.cyclePhase = 0; this.nextEvent = 0; }
  }

  render(out, start, end, c) {
    const p = this.p;
    if (!p) { for (let i = start; i < end; i++) out[i] = 0; return; }
    const sr = this.sr;
    const r = c.rpm > 0 ? c.rpm : 0;
    const throttle = c.throttle || 0;
    const boost = c.boost ? 1 : 0;
    const speed = Math.min(MAX_SPEED_NORM, Math.max(0, c.speed || 0));
    const damage = c.damage || 0;
    const pitch = c.pitch || 1;
    const muffle = c.muffle || 1;
    const n = p.cyl;
    const cycleHz = (p.idle + r * (p.redline - p.idle)) / 120 * pitch; // one cycle = 2 revolutions
    const inc = cycleHz / sr;
    const loadTarget = (throttle > 0.05 ? throttle : 0) + boost * 0.35;
    const jitter = p.jitter + damage * 0.3;
    const misfire = damage * 0.2;
    const idleLope = p.lope * Math.max(0, 1 - r * 2.5);
    const raspAmt = p.rasp + boost * 0.05;
    const offThrottle = throttle <= 0.05;
    const spoolTarget = p.turbo && !offThrottle ? Math.min(1.2, Math.pow(Math.min(r, 1), 1.4) * (0.6 + 0.4 * throttle) + boost * 0.2) : 0;
    if (p.turbo && this.prevThrottle > 0.05 && offThrottle && this.spool > 0.35) this.bov += this.spool;
    this.prevThrottle = throttle;
    // Boost layer: whine locked to the crank, both parts climbing with road speed
    const B = BOOST_SOUND;
    const boostUnit = PULSE_OUTPUT_RMS / p.level; // the engine's own loudness before the output gain
    const boostInc = (cycleHz * 2 * p.boost.order * (1 + B.whineSpeed * speed)) / sr;
    const roarHz = p.boost.roar * (1 + B.roarSpeed * speed + 0.5 * r) * pitch;
    const fireDecay = Math.exp(-cycleHz * n * 1.6 / sr);
    if (boost && !this.prevBoost) this.kick = 1 - this.boostEnv;
    if (!boost && this.prevBoost) {
      this.purge = Math.max(this.purge, this.boostEnv);
      if (this.boostEnv > 0.5) { // a tap of boost does not load the exhaust
        this.popsLeft = B.popsMin + Math.floor(this.rand() * (B.popsMax - B.popsMin + 1));
        this.popTime = B.popWindow * sr;
      }
    }
    if (boost || this.popTime <= 0) this.popsLeft = 0;
    this.popTime -= end - start;
    this.popWait -= end - start;
    this.prevBoost = boost;
    if (boost || this.boostEnv > 1e-4) this.roarBp.set('bp', Math.min(7000, roarHz), 1.1, sr);
    const fc = this.fCoef;
    const f0 = fc[0], f1 = fc[1];

    for (let i = start; i < end; i++) {
      this.load += (loadTarget - this.load) * this.loadCoef;
      const load = this.load;
      this.boostEnv += (boost - this.boostEnv) * (boost ? this.boostAttack : this.boostRelease);
      const bEnv = this.boostEnv;
      this.cyclePhase += inc;
      let x = 0;
      while (this.cyclePhase >= this.nextEvent) {
        const ev = p.pattern[this.evIdx];
        if (this.evIdx === 0) this.cycleAmp = 1 + (this.rand() * 2 - 1) * idleLope;
        if (!(misfire > 0 && this.rand() < misfire)) {
          x += ev.a * this.cycleAmp * (1 + (this.rand() * 2 - 1) * jitter) * (0.45 + 0.55 * load + 0.25 * r) * (1 + B.pulse * bEnv);
          this.fireEnv = ev.a;
        }
        if (p.clatter) this.clatEnv += p.clatter * (1 - 0.45 * r) * (0.7 + 0.3 * Math.min(1, load));
        if (offThrottle && this.popWait <= 0
          && (this.popsLeft > 0 || (p.pops && r > 0.3 && this.rand() < p.pops * r))) {
          this.popEnv = 0.65 + this.rand() * 0.35;
          this.popWait = (POP_SOUND.gapMin + this.rand() * (POP_SOUND.gapMax - POP_SOUND.gapMin)) * sr;
          if (this.popsLeft > 0) this.popsLeft--;
        }
        this.evIdx++;
        if (this.evIdx >= n) { this.evIdx = 0; this.cyclePhase -= 1; }
        this.nextEvent = this.evIdx / n + p.pattern[this.evIdx].dt;
      }

      // pressure lobe + two exhaust resonances driven by the impulse train
      this.lobeY = this.lobeD * this.lobeY + x;
      const y0 = f0.a1 * this.fY1[0] - f0.a2 * this.fY2[0] + f0.g * this.fX1[0];
      this.fY2[0] = this.fY1[0]; this.fY1[0] = y0; this.fX1[0] = x;
      const y1 = f1.a1 * this.fY1[1] - f1.a2 * this.fY2[1] + f1.g * this.fX1[1];
      this.fY2[1] = this.fY1[1]; this.fY1[1] = y1; this.fX1[1] = x;
      let s = this.hp.run(p.lobe.a * this.lobeY + y0 + y1);

      if ((this.lpCount++ & 31) === 0) {
        const cut = (p.cutBase + p.cutLoad * (0.35 * r + 0.65 * load * (0.4 + 0.6 * r)) + boost * 900) * muffle;
        this.lp.set('lp', cut < 150 ? 150 : cut, 0.85, sr);
      }
      s = this.lp.run(s);

      const noise = this.rand() * 2 - 1;
      if (raspAmt) s += this.raspBp.run(noise) * raspAmt * Math.min(1.3, load) * (0.3 + r) * muffle;
      if (p.clatter) { s += this.clatBp.run(noise) * this.clatEnv * 1.4 * muffle; this.clatEnv *= this.clatDecay; }
      if (this.popEnv > 1e-4 || this.popAmp > 1e-4) {
        this.popAmp += (this.popEnv - this.popAmp) * this.popAttack;
        this.popEnv *= this.popDecay;
        this.popPh += (p.popHz * (1 + 0.9 * this.popAmp)) / sr;
        if (this.popPh >= 1) this.popPh -= 1;
        s += (Math.sin(2 * Math.PI * this.popPh) + this.popLp.run(noise) * POP_SOUND.noise)
          * this.popAmp * POP_SOUND.level * boostUnit * muffle;
      }
      if (p.turbo) {
        this.spool += (spoolTarget - this.spool) * (spoolTarget > this.spool ? this.boostUp : this.boostDown);
        this.turboPh += (1600 + this.spool * 4800) / sr;
        if (this.turboPh >= 1) this.turboPh -= 1;
        s += Math.sin(2 * Math.PI * this.turboPh) * 0.05 * this.spool * p.turbo * muffle;
        if (this.bov > 1e-4) { s += this.bovBp.run(noise) * this.bov * 0.22 * muffle; this.bov *= this.bovDecay; }
      }
      if (p.blower) {
        // Roots blower: belt-driven off the crank, whine locked to rpm with no lag
        this.blowerPh += (cycleHz * 2 * 11) / sr;
        if (this.blowerPh >= 1) this.blowerPh -= 1;
        const ph = 2 * Math.PI * this.blowerPh;
        s += (Math.sin(ph) + 0.3 * Math.sin(2 * ph)) * 0.035 * p.blower * (0.3 + 0.7 * Math.min(1, load)) * (0.3 + r) * muffle;
      }
      if (bEnv > 1e-4) {
        this.boostPh += boostInc;
        if (this.boostPh >= 1) this.boostPh -= 1;
        const ph = 2 * Math.PI * this.boostPh;
        const throb = 0.55 + 0.45 * this.fireEnv; // each firing pushes the whine and the roar
        const whine = (Math.sin(ph) + 0.45 * Math.sin(2 * ph) + 0.2 * Math.sin(3 * ph)) * B.whine * (0.55 + 0.45 * Math.min(1, r));
        const roar = this.roarBp.run(noise) * B.roar * (0.7 + 0.3 * Math.min(1, speed) + B.kick * this.kick);
        s += (whine + roar) * throb * bEnv * boostUnit * muffle;
        this.kick *= this.kickDecay;
      }
      this.fireEnv *= fireDecay;
      if (this.purge > 1e-4) { s += this.purgeBp.run(noise) * this.purge * B.purge * boostUnit * muffle; this.purge *= this.purgeDecay; }
      out[i] = Math.tanh(s * p.level);
    }
  }
}
