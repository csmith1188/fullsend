// Outdoor nighttime cricket chorus, synthesized for review (not wired into the game yet).
//
//   node tools/generate-crickets.mjs [--out <file>] [--seconds N] [--seed N] [--mono]
//
// Default writes tools/cricket-samples/night-crickets.wav (16-bit stereo, 44.1 kHz).
// The mix is a warm late-summer field: close field-cricket chirps you can pick out,
// a few tree-cricket trills, and a distant pulsing wash. Deterministic for a given seed.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SR = 44100;
const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);

function argVal(name, def) {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : def;
}

const OUT = path.resolve(argVal('--out', path.join(here, 'cricket-samples', 'night-crickets.wav')));
const SECONDS = Math.max(4, Number(argVal('--seconds', '18')) || 18);
const SEED = (Number(argVal('--seed', '20261230')) || 20261230) >>> 0;
const MONO = args.includes('--mono');

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function lerp(a, b, u) {
  return a + (b - a) * u;
}

function clamp(x, lo, hi) {
  return Math.max(lo, Math.min(hi, x));
}

/** One-pole lowpass; cutoff falls with distance so far crickets lose their edge. */
function lowpassAlpha(hz) {
  const x = Math.exp((-2 * Math.PI * clamp(hz, 200, SR * 0.45)) / SR);
  return 1 - x;
}

function pulseEnvelope(t, dur) {
  if (t < 0 || t > dur) return 0;
  const attack = Math.min(0.0032, dur * 0.22);
  const release = Math.min(0.011, dur * 0.48);
  if (t < attack) return t / attack;
  if (t > dur - release) return Math.max(0, (dur - t) / release);
  return 1;
}

/**
 * One wing-stroke: a nearly pure tone at the tooth-strike rate, a weak 2nd harmonic,
 * a short strike tick, and a slight downward pitch settle as the wing closes.
 */
function addPulse(left, right, start, dur, freq, amp, pan, rng, bright) {
  const n0 = Math.max(0, Math.floor(start * SR));
  const n1 = Math.min(left.length, Math.ceil((start + dur) * SR) + 2);
  const gL = Math.cos((pan * 0.5 + 0.5) * Math.PI * 0.5);
  const gR = Math.sin((pan * 0.5 + 0.5) * Math.PI * 0.5);
  const harm2 = 0.16 + rng() * 0.1;
  const harm3 = bright * (0.03 + rng() * 0.03);
  let phase = rng();
  const fStart = freq * (1.012 + rng() * 0.01);
  const fEnd = freq * (0.992 + rng() * 0.006);

  for (let i = n0; i < n1; i++) {
    const t = i / SR - start;
    const env = pulseEnvelope(t, dur);
    if (env <= 0) continue;
    const u = clamp(t / dur, 0, 1);
    const f = lerp(fStart, fEnd, u * u);
    phase += f / SR;
    phase -= Math.floor(phase);
    const tone =
      Math.sin(2 * Math.PI * phase) +
      harm2 * Math.sin(4 * Math.PI * phase) +
      harm3 * Math.sin(6 * Math.PI * phase);
    // Tooth impacts: a brief noisy tick at the start of the stroke, stronger when close.
    const tick = t < 0.0018 ? (rng() * 2 - 1) * bright * (1 - t / 0.0018) * 0.35 : 0;
    const s = (tone + tick) * env * amp;
    left[i] += s * gL;
    if (right !== left) right[i] += s * gR;
    else right[i] = left[i];
  }
}

function chirpPlan(rng, kind, freqHint) {
  if (kind === 'field') {
    const pulses = 3 + Math.floor(rng() * 2); // 3–4, the usual field-cricket chirp
    return {
      freq: freqHint ?? 4200 + rng() * 980,
      pulses,
      pulseDur: 0.022 + rng() * 0.01,
      gap: 0.018 + rng() * 0.012,
      period: 0.42 + rng() * 0.28,
      harmBright: 1,
    };
  }
  // Tree cricket: longer trill, lower and softer, the "summer night" layer.
  const pulses = 16 + Math.floor(rng() * 18);
  return {
    freq: freqHint ?? 2680 + rng() * 820,
    pulses,
    pulseDur: 0.013 + rng() * 0.009,
    gap: 0.009 + rng() * 0.007,
    period: 0.7 + rng() * 0.55,
    harmBright: 0.55,
  };
}

function addCricket(left, right, rng, opts) {
  const {
    kind,
    distance, // 0 close … 1 far
    pan,
    level,
    seconds,
    startOffset,
    freqHint,
  } = opts;
  const plan = chirpPlan(rng, kind, freqHint);
  const air = lerp(1, 0.22, distance); // high partials die with distance
  const cutoff = lerp(11000, 5200, distance);
  const alpha = lowpassAlpha(cutoff);
  const bright = plan.harmBright * lerp(1, 0.25, distance);

  // Render into a scratch mono buffer, then lowpass and pan. Keeps distance filtering cheap.
  const N = left.length;
  const mono = new Float32Array(N);
  const dummy = mono;
  let t = startOffset + rng() * plan.period;
  let freq = plan.freq;
  const tempo = 0.92 + rng() * 0.16;

  while (t < seconds + 0.4) {
    // Occasional skipped chirp, as in a real chorus.
    if (rng() > 0.08) {
      const chirpAmp = level * (0.78 + rng() * 0.28) * air;
      freq *= 0.997 + rng() * 0.006;
      for (let p = 0; p < plan.pulses; p++) {
        const dur = plan.pulseDur * (0.9 + rng() * 0.2);
        addPulse(mono, dummy, t, dur, freq * (1 + (rng() - 0.5) * 0.008), chirpAmp, 0, rng, bright);
        t += dur + plan.gap * (0.88 + rng() * 0.24) * tempo;
      }
    }
    t += Math.max(0.08, plan.period * tempo * (0.86 + rng() * 0.28) - plan.pulses * (plan.pulseDur + plan.gap));
    if (rng() < 0.06) t += 0.25 + rng() * 0.7; // short rest
  }

  let y = 0;
  const gL = Math.cos((pan * 0.5 + 0.5) * Math.PI * 0.5);
  const gR = Math.sin((pan * 0.5 + 0.5) * Math.PI * 0.5);
  for (let i = 0; i < N; i++) {
    y += alpha * (mono[i] - y);
    left[i] += y * gL;
    if (right !== left) right[i] += y * gR;
  }
}

/** Soft night air so the gaps between chirps are not digital silence. */
function addNightAir(left, right, rng, level) {
  let lpL = 0;
  let lpR = 0;
  const a = lowpassAlpha(1800);
  for (let i = 0; i < left.length; i++) {
    // Slow swell, like still air moving through grass.
    const swell = 0.65 + 0.35 * Math.sin((2 * Math.PI * i) / (SR * 7.3));
    lpL += a * ((rng() * 2 - 1) - lpL);
    lpR += a * ((rng() * 2 - 1) - lpR);
    left[i] += lpL * level * swell;
    if (right !== left) right[i] += lpR * level * swell;
  }
}

function crossfadeLoop(left, right, loopLen, xfade) {
  const outL = new Float32Array(loopLen);
  const outR = new Float32Array(loopLen);
  for (let i = 0; i < loopLen; i++) {
    if (i < xfade) {
      const u = i / xfade;
      const a = Math.sin(u * Math.PI * 0.5);
      const b = Math.cos(u * Math.PI * 0.5);
      outL[i] = left[i] * a + left[loopLen + i] * b;
      outR[i] = right[i] * a + right[loopLen + i] * b;
    } else {
      outL[i] = left[i];
      outR[i] = right[i];
    }
  }
  return { left: outL, right: outR };
}

function normalize(left, right, peakTarget = 0.86) {
  let peak = 0;
  for (let i = 0; i < left.length; i++) {
    peak = Math.max(peak, Math.abs(left[i]), Math.abs(right[i]));
  }
  const g = peakTarget / Math.max(1e-9, peak);
  let outPeak = 0;
  let sum = 0;
  for (let i = 0; i < left.length; i++) {
    left[i] = Math.tanh(left[i] * g);
    right[i] = Math.tanh(right[i] * g);
    outPeak = Math.max(outPeak, Math.abs(left[i]), Math.abs(right[i]));
    sum += left[i] * left[i] + right[i] * right[i];
  }
  const rms = Math.sqrt(sum / (left.length * 2));
  return { peak: outPeak, rms };
}

function writeWav(file, left, right) {
  const channels = left === right || MONO ? 1 : 2;
  const frames = left.length;
  const dataBytes = frames * channels * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(channels, 22);
  buf.writeUInt32LE(SR, 24);
  buf.writeUInt32LE(SR * channels * 2, 28);
  buf.writeUInt16LE(channels * 2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataBytes, 40);
  let o = 44;
  for (let i = 0; i < frames; i++) {
    const l = Math.max(-1, Math.min(1, left[i]));
    buf.writeInt16LE(Math.round(l * 32767), o);
    o += 2;
    if (channels === 2) {
      const r = Math.max(-1, Math.min(1, right[i]));
      buf.writeInt16LE(Math.round(r * 32767), o);
      o += 2;
    }
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, buf);
}

function makeChorus(seconds, seed, mono) {
  const rng = mulberry32(seed);
  const xfadeSec = 1.1;
  const total = seconds + xfadeSec;
  const N = Math.round(total * SR);
  const left = new Float32Array(N);
  const right = mono ? left : new Float32Array(N);

  // Close field crickets: few enough that each chirp stays countable.
  const closePitches = [4520, 4780, 5010, 4310];
  const closePans = [-0.72, 0.64, -0.28, 0.82];
  for (let i = 0; i < closePitches.length; i++) {
    addCricket(left, right, rng, {
      kind: 'field',
      distance: 0.04 + rng() * 0.1,
      pan: mono ? 0 : closePans[i],
      level: 0.16 + rng() * 0.04,
      seconds: total,
      startOffset: rng() * 0.35,
      freqHint: closePitches[i] + (rng() - 0.5) * 40,
    });
  }

  // Mid field: still chirps, quieter and duller.
  for (let i = 0; i < 6; i++) {
    addCricket(left, right, rng, {
      kind: 'field',
      distance: 0.32 + rng() * 0.22,
      pan: mono ? 0 : rng() * 1.8 - 0.9,
      level: 0.05 + rng() * 0.025,
      seconds: total,
      startOffset: rng() * 0.5,
    });
  }

  // Tree crickets: the lower trill under the field chirps.
  const treePitches = [2860, 3120, 3340];
  for (let i = 0; i < treePitches.length; i++) {
    addCricket(left, right, rng, {
      kind: 'tree',
      distance: 0.1 + rng() * 0.18,
      pan: mono ? 0 : (i - 1) * 0.55,
      level: 0.055 + rng() * 0.02,
      seconds: total,
      startOffset: rng() * 0.4,
      freqHint: treePitches[i],
    });
  }

  // Distant wash: many quiet crickets, heavily filtered, so the field still feels full.
  for (let i = 0; i < 22; i++) {
    addCricket(left, right, rng, {
      kind: rng() < 0.65 ? 'field' : 'tree',
      distance: 0.68 + rng() * 0.3,
      pan: mono ? 0 : rng() * 2 - 1,
      level: 0.01 + rng() * 0.008,
      seconds: total,
      startOffset: rng() * 0.8,
    });
  }

  addNightAir(left, right, rng, 0.012);

  const loopLen = Math.round(seconds * SR);
  const xfade = Math.round(xfadeSec * SR);
  const looped = crossfadeLoop(left, right, loopLen, xfade);
  const stats = normalize(looped.left, looped.right);
  return { ...looped, stats, seconds };
}

const made = makeChorus(SECONDS, SEED, MONO);
writeWav(OUT, made.left, made.right);
const kb = Math.round(fs.statSync(OUT).size / 1024);
console.log(
  `wrote ${OUT} (${made.seconds.toFixed(1)}s, ${MONO ? 'mono' : 'stereo'}, ${SR} Hz, ${kb} KB, rms ${made.stats.rms.toFixed(3)})`
);
