// Engine sound preview: renders a demo drive for every engine sound profile to WAV, through the
// same PulseEngineSynth the game runs in its AudioWorklet (public/src/engine-synth.js), plus the
// original shared voice (opt_exhaust) and a few part mixes.
//
//   node tools/generate-engine-samples.mjs [--out <dir>] [--raw] [--calibrate]
//
// --out        output folder (default tools/engine-samples, gitignored)
// --raw        keep in-game levels instead of loudness-matching each clip for listening
// --calibrate  print the `level` each profile needs for PULSE_OUTPUT_RMS (classic loudness / CLASSIC_MATCH_GAIN)
//
// Each clip, 10.5 s: idle, two blips, idle, full throttle through 4 gears, lift and coast to idle.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ENGINE_SOUND_PROFILES,
  PULSE_OUTPUT_RMS,
  PulseEngineSynth,
  resolveEngineSound,
} from '../public/src/engine-synth.js';

const SR = 44100;
const BLOCK = 128; // AudioWorklet render quantum: controls are held per block, as in the game
const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const argVal = (name, def) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : def;
};
const outDir = path.resolve(argVal('--out', path.join(here, 'engine-samples')));
const RAW = args.includes('--raw');
const CALIBRATE = args.includes('--calibrate');

// How fast each engine revs in the demo (stand-in for flywheel / drivetrain; not game physics).
const DEMO_REV = {
  inline4: { revUp: 3.4, revDown: 1.8, pullRate: 1.0 },
  v6: { revUp: 2.6, revDown: 1.4, pullRate: 0.92 },
  v8: { revUp: 2.1, revDown: 1.15, pullRate: 0.86 },
  diesel: { revUp: 1.2, revDown: 0.75, pullRate: 0.62 },
  classic: { revUp: 2.6, revDown: 1.4, pullRate: 0.92 },
};

// ---------- drive script: normalized rpm 0..1, throttle 0..1, boost ----------
function makeScript(rev, { boostFrom = Infinity } = {}) {
  const dt = 1 / SR;
  const N = Math.round(SR * 10.5);
  const rpm = new Float32Array(N);
  const thr = new Float32Array(N);
  const bst = new Uint8Array(N);
  const spd = new Float32Array(N); // road speed / rated top speed: rpm through the gear's speed range
  const gearTop = [0, 0.3, 0.52, 0.76, 1];
  let r = 0;
  let gear = 1;
  let pulling = false;
  const gearRate = [0, 1.15, 0.72, 0.5, 0.36];
  for (let i = 0; i < N; i++) {
    const t = i * dt;
    let throttle = 0;
    if ((t > 1.3 && t < 1.62) || (t > 2.3 && t < 2.75)) throttle = 1;
    if (t >= 3.6 && t < 8.4) {
      throttle = 1;
      if (!pulling) { pulling = true; gear = 1; }
      r += gearRate[gear] * rev.pullRate * dt * (1.05 - 0.35 * r);
      if (r >= 0.96 && gear < 4) { gear++; r *= 0.62; }
      if (r > 1) r = 1;
    } else if (throttle > 0) {
      r += rev.revUp * dt * (1 - r);
    } else {
      const fall = t >= 8.4 ? rev.revDown * 0.45 : rev.revDown;
      r -= fall * dt * Math.max(0.15, r);
      if (r < 0) r = 0;
    }
    rpm[i] = r;
    // a boosted car at redline in top gear keeps gaining speed, as in the game
    if (t >= 3.6) spd[i] = r * gearTop[gear] * (t >= boostFrom && t < 8.4 ? 1 + 0.12 * (t - boostFrom) : 1);
    thr[i] = throttle;
    bst[i] = t >= boostFrom && t < 8.4 ? 1 : 0;
  }
  return { rpm, thr, bst, spd, N };
}

function renderPulse(profile, rev, { damage = 0, boostFrom } = {}) {
  const { rpm, thr, bst, spd, N } = makeScript(rev, { boostFrom });
  const out = new Float32Array(N);
  const synth = new PulseEngineSynth(SR, 12345);
  synth.setProfile(profile);
  for (let i = 0; i < N; i += BLOCK) {
    synth.render(out, i, Math.min(N, i + BLOCK), {
      rpm: rpm[i], throttle: thr[i], boost: bst[i], speed: spd[i], damage, pitch: 1, muffle: 1,
    });
  }
  return out;
}

// ---------- the original shared voice (EngineVoice in audio.js), kept as opt_exhaust ----------
function renderClassic() {
  const { rpm, thr, N } = makeScript(DEMO_REV.classic);
  const out = new Float32Array(N);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0, b0 = 1, b1 = 0, b2 = 0, a1 = 0, a2 = 0;
  let pm = 0, ps = 0, pf = 0, gear = 1, prev = 0;
  for (let i = 0; i < N; i++) {
    const r = Math.max(0.10, Math.min(1.08, 0.14 + rpm[i] * 0.86));
    if (rpm[i] < prev - 0.1) gear = Math.min(4, gear + 1);
    if (i / SR < 3.6) gear = 1;
    prev = rpm[i];
    const base = Math.min(520, 40 + Math.pow(r, 1.28) * 145 + (gear - 1) * 4.5);
    const fmDepth = base * (0.12 + (1 - Math.min(1, r)) * 0.11);
    pf += base * 1.5 / SR;
    pm += (base + fmDepth * ((pf % 1) < 0.5 ? 1 : -1)) / SR;
    ps += base * 0.5 / SR;
    const saw = 2 * (pm % 1) - 1;
    const tri = 1 - 4 * Math.abs((ps % 1) - 0.5);
    if ((i & 31) === 0) {
      const f = Math.min(3800, 200 + r * 1750 + (thr[i] > 0.1 ? 260 : 0));
      const w = 2 * Math.PI * f / SR, c = Math.cos(w), al = Math.sin(w) / (2 * 2.2), a0 = 1 + al;
      b0 = (1 - c) / 2 / a0; b1 = (1 - c) / a0; b2 = b0; a1 = -2 * c / a0; a2 = (1 - al) / a0;
    }
    const xin = saw * 0.62 + tri * 0.55;
    const y = b0 * xin + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = xin; y2 = y1; y1 = y;
    out[i] = y;
  }
  return out;
}

const rms = (buf) => {
  let s = 0;
  for (const v of buf) s += v * v;
  return Math.sqrt(s / buf.length);
};

if (CALIBRATE) {
  const classic = rms(renderClassic());
  const target = PULSE_OUTPUT_RMS;
  console.log(`classic voice RMS ${classic.toFixed(4)} (CLASSIC_MATCH_GAIN = ${classic.toFixed(4)} / PULSE_OUTPUT_RMS); pulse target RMS ${target}`);
  for (const [id, base] of Object.entries(ENGINE_SOUND_PROFILES)) {
    // a tiny gain keeps tanh linear, so RMS / gain is the profile's linear level; pops off, as they are sized from `level`
    const probe = 1e-3;
    const lin = rms(renderPulse({ ...base, pops: 0, level: probe }, DEMO_REV[id])) / probe;
    console.log(`${id.padEnd(8)} level: ${(target / lin).toFixed(4)}  (now ${base.level})`);
  }
  process.exit(0);
}

// ---------- output ----------
function finish(buf) {
  if (!RAW) {
    const g = 0.16 / (rms(buf) || 1);
    for (let i = 0; i < buf.length; i++) buf[i] = Math.tanh(buf[i] * g * 1.1) * 0.93;
  }
  const f = Math.round(0.015 * SR);
  for (let i = 0; i < f; i++) { buf[i] *= i / f; buf[buf.length - 1 - i] *= i / f; }
  return buf;
}

function writeWav(file, buf) {
  const data = Buffer.alloc(buf.length * 2);
  for (let i = 0; i < buf.length; i++) {
    data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, buf[i])) * 32767), i * 2);
  }
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8);
  h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(SR, 24); h.writeUInt32LE(SR * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(data.length, 40);
  fs.writeFileSync(file, Buffer.concat([h, data]));
}

// Mixes go through resolveEngineSound with the same capabilities the parts declare.
const CLIPS = [
  { file: '0-classic-exhaust', label: 'Original shared voice (opt_exhaust)', classic: true },
  { file: '1-inline4', label: 'Inline-4 (engine_light)', caps: { engineSound: 'inline4' } },
  { file: '2-v6', label: 'V6 (engine_medium)', caps: { engineSound: 'v6' } },
  { file: '3-v8', label: 'Performance V8 (engine_v8)', caps: { engineSound: 'v8' } },
  { file: '4-diesel', label: 'Heavy Diesel (engine_diesel)', caps: { engineSound: 'diesel' } },
  { file: '5-inline4-turbo-intake', label: 'Inline-4 + Turbocharger + Cold Air Intake', caps: { engineSound: 'inline4', turboSound: true, intakeSound: true } },
  { file: '6-v8-supercharger', label: 'V8 + Supercharger', caps: { engineSound: 'v8', superchargerSound: true } },
  ...['inline4', 'v6', 'v8', 'diesel'].map((id) => (
    { file: `7-boost-${id}`, label: `${ENGINE_SOUND_PROFILES[id].label}, boost held from 5 s to 8.4 s`, caps: { engineSound: id }, boostFrom: 5 }
  )),
  { file: '8-v8-damaged', label: 'V8 at low integrity (misfires)', caps: { engineSound: 'v8' }, damage: 0.8 },
];

fs.mkdirSync(outDir, { recursive: true });
const rendered = [];
for (const clip of CLIPS) {
  let buf;
  if (clip.classic) {
    buf = renderClassic();
  } else {
    const sound = resolveEngineSound(clip.caps);
    buf = renderPulse(sound.profile, DEMO_REV[clip.caps.engineSound], clip);
  }
  finish(buf);
  writeWav(path.join(outDir, `${clip.file}.wav`), buf);
  rendered.push(buf);
  console.log(`${clip.file}.wav  ${clip.label}`);
}
const gap = Math.round(SR * 0.6);
const all = new Float32Array(rendered.reduce((n, b) => n + b.length + gap, 0));
let off = 0;
for (const b of rendered) { all.set(b, off); off += b.length + gap; }
writeWav(path.join(outDir, 'all-in-order.wav'), all);
console.log(`wrote ${outDir}${RAW ? ' (in-game levels)' : ''}`);
