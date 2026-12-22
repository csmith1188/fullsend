// Generates the starter sound emitter loops in public/assets/sounds/.
// Run: npm run generate-sounds
// Existing files are kept unless --force is passed (so uploaded/edited sounds survive).
// More can be added from the map editor's Props mode -> Sound Emitters (Upload).
//
// Both loops are synthesized from formant-filtered voices, applause and a whistle; the end
// is crossfaded into the start so they loop without a seam. Deterministic (seeded).
//  - crowd-cheer.wav: short overlapping "woo!" / "yeah!" / "hey!" shouts over a breathy
//    (unpitched) roar. No sustained low buzz, so nothing in it reads as an engine.
//  - pre-race.wav: the first recipe, a sustained low yelling roar under the shouts.

import fs from 'node:fs';
import path from 'node:path';

const OUT_DIR = path.resolve(import.meta.dirname, '..', 'public', 'assets', 'sounds');
const FORCE = process.argv.includes('--force');
const SR = 22050;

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

/** RBJ biquad (direct form I). */
class Biquad {
  constructor() {
    this.x1 = 0; this.x2 = 0; this.y1 = 0; this.y2 = 0;
    this.b0 = 1; this.b1 = 0; this.b2 = 0; this.a1 = 0; this.a2 = 0;
  }

  _set(b0, b1, b2, a0, a1, a2) {
    this.b0 = b0 / a0; this.b1 = b1 / a0; this.b2 = b2 / a0;
    this.a1 = a1 / a0; this.a2 = a2 / a0;
    return this;
  }

  bandpass(f, q) {
    const w = (2 * Math.PI * f) / SR;
    const alpha = Math.sin(w) / (2 * q);
    return this._set(alpha, 0, -alpha, 1 + alpha, -2 * Math.cos(w), 1 - alpha);
  }

  lowpass(f, q = Math.SQRT1_2) {
    const w = (2 * Math.PI * f) / SR;
    const alpha = Math.sin(w) / (2 * q);
    const c = Math.cos(w);
    return this._set((1 - c) / 2, 1 - c, (1 - c) / 2, 1 + alpha, -2 * c, 1 - alpha);
  }

  highpass(f, q = Math.SQRT1_2) {
    const w = (2 * Math.PI * f) / SR;
    const alpha = Math.sin(w) / (2 * q);
    const c = Math.cos(w);
    return this._set((1 + c) / 2, -(1 + c), (1 + c) / 2, 1 + alpha, -2 * c, 1 - alpha);
  }

  process(x) {
    const y = this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2;
    this.x2 = this.x1; this.x1 = x;
    this.y2 = this.y1; this.y1 = y;
    return y;
  }
}

// Vowel formants (Hz) for an adult male voice; scaled up for higher voices.
const VOWELS = {
  aa: [730, 1090, 2440],
  ae: [660, 1720, 2410],
  eh: [530, 1840, 2480],
  oo: [300, 870, 2240],
  oh: [570, 840, 2410],
  ee: [270, 2290, 3010],
};
const FORMANT_GAINS = [1, 0.55, 0.28];
const FORMANT_BW = [90, 110, 150];

/**
 * One shouting voice written into `out` from sample `start`.
 * `pitchAt(t)`, `ampAt(t)` (t in seconds from the start) and `vowelAt(t)` -> [f1, f2, f3].
 * `voicing` scales the pitched (buzzy) source; 0 gives a whispered, unpitched voice.
 */
function addVoice(out, start, len, { pitchAt, ampAt, vowelAt, formantScale, breath, rng, voicing = 1.6 }) {
  const filters = [new Biquad(), new Biquad(), new Biquad()];
  const tilt = new Biquad().lowpass(1800);
  let phase = rng();
  for (let n = 0; n < len; n++) {
    const i = start + n;
    if (i >= out.length) break;
    const t = n / SR;
    if (n % 32 === 0) {
      const f = vowelAt(t);
      for (let k = 0; k < 3; k++) {
        const fk = f[k] * formantScale;
        filters[k].bandpass(fk, fk / FORMANT_BW[k]);
      }
    }
    const f0 = pitchAt(t) * (1 + (rng() - 0.5) * 0.02); // jitter
    phase += f0 / SR;
    phase -= Math.floor(phase);
    // Glottal-ish source: sawtooth with spectral tilt, plus breath noise
    const src = tilt.process(2 * phase - 1) * voicing + (rng() * 2 - 1) * breath;
    let v = 0;
    for (let k = 0; k < 3; k++) v += filters[k].process(src) * FORMANT_GAINS[k];
    out[i] += v * ampAt(t);
  }
}

function envelope(t, dur, attack, release) {
  if (t < 0 || t > dur) return 0;
  if (t < attack) return t / attack;
  if (t > dur - release) return Math.max(0, (dur - t) / release);
  return 1;
}

function makePreRace() {
  const LOOP_SEC = 12;
  const XFADE_SEC = 0.75;
  const L = Math.round(LOOP_SEC * SR);
  const X = Math.round(XFADE_SEC * SR);
  const N = L + X;
  const rng = mulberry32(0xc0ffee);
  const out = new Float32Array(N);
  const vowelNames = Object.keys(VOWELS);
  const randVoice = () => {
    const female = rng() < 0.45;
    return {
      f0: female ? 210 + rng() * 110 : 105 + rng() * 75,
      formantScale: female ? 1.15 + rng() * 0.08 : 0.95 + rng() * 0.08,
    };
  };

  // 1. Sustained roar: many voices yelling open vowels with slow swells
  for (let v = 0; v < 70; v++) {
    const { f0, formantScale } = randVoice();
    const vowel = VOWELS[vowelNames[Math.floor(rng() * 3)]]; // aa / ae / eh
    const swellRate = 0.15 + rng() * 0.4;
    const swellPhase = rng() * Math.PI * 2;
    const vibRate = 4 + rng() * 2.5;
    const glideRate = 0.2 + rng() * 0.5;
    const glidePhase = rng() * Math.PI * 2;
    const level = 0.012 + rng() * 0.012;
    addVoice(out, 0, N, {
      pitchAt: (t) => f0 * (1 + 0.08 * Math.sin(2 * Math.PI * glideRate * t + glidePhase)) * (1 + 0.015 * Math.sin(2 * Math.PI * vibRate * t)),
      ampAt: (t) => level * Math.max(0, 0.55 + 0.45 * Math.sin(2 * Math.PI * swellRate * t + swellPhase)),
      vowelAt: () => vowel,
      formantScale,
      breath: 0.35,
      rng,
    });
  }

  // 2. Shouts on top: "woo!" (rising oo) and "yeah!" (eh gliding to aa)
  for (let s = 0; s < 70; s++) {
    const { f0, formantScale } = randVoice();
    const start = Math.floor(rng() * (N - SR * 0.4));
    const dur = 0.45 + rng() * 0.9;
    const isWoo = rng() < 0.55;
    const peak = isWoo ? 1.5 + rng() * 0.35 : 1.25 + rng() * 0.2;
    const level = 0.045 + rng() * 0.05;
    const from = isWoo ? VOWELS.oo : VOWELS.eh;
    const to = isWoo ? VOWELS.oo : VOWELS.aa;
    addVoice(out, start, Math.round(dur * SR), {
      pitchAt: (t) => {
        const u = t / dur;
        // Fast rise to the peak, then a falling tail
        const contour = u < 0.3 ? 1 + (peak - 1) * Math.sin((u / 0.3) * Math.PI * 0.5) : peak - (peak - 0.9) * ((u - 0.3) / 0.7) ** 1.5;
        return f0 * contour * (1 + 0.02 * Math.sin(2 * Math.PI * 5.5 * t));
      },
      ampAt: (t) => level * envelope(t, dur, 0.05, dur * 0.45),
      vowelAt: (t) => {
        const u = Math.min(1, t / Math.min(0.25, dur * 0.4));
        return [0, 1, 2].map((k) => from[k] + (to[k] - from[k]) * u);
      },
      formantScale,
      breath: 0.25,
      rng,
    });
  }

  addApplause(out, rng, { clappers: 36, levelMin: 0.08, levelRange: 0.1 });
  addWhistle(out, Math.floor(2.6 * SR), 0.04);
  return finishLoop(out, L, X, 90);
}

/** Many clappers, each a short bandpassed noise burst at its own tempo. */
function addApplause(out, rng, { clappers, levelMin, levelRange }) {
  const N = out.length;
  for (let c = 0; c < clappers; c++) {
    const bp = new Biquad().bandpass(900 + rng() * 1500, 1.4);
    const period = 0.2 + rng() * 0.12;
    const level = levelMin + rng() * levelRange;
    let t = rng() * period;
    while (t < N / SR) {
      const at = Math.floor(t * SR);
      const amp = level * (0.6 + rng() * 0.4);
      const burst = Math.floor(0.018 * SR);
      for (let n = 0; n < burst && at + n < N; n++) {
        out[at + n] += bp.process((rng() * 2 - 1) * amp * Math.exp(-n / (0.0035 * SR)));
      }
      t += period * (0.85 + rng() * 0.3);
    }
  }
}

/** Two-note wolf whistle starting at sample `start`. */
function addWhistle(out, start, level) {
  const notes = [
    { t0: 0, dur: 0.28, f: (u) => 1300 + 1300 * Math.sin(u * Math.PI * 0.5) },
    { t0: 0.38, dur: 0.6, f: (u) => (u < 0.35 ? 1100 + 1500 * (u / 0.35) : 2600 - 1500 * ((u - 0.35) / 0.65)) },
  ];
  let phase = 0;
  for (const note of notes) {
    const len = Math.round(note.dur * SR);
    const at = start + Math.round(note.t0 * SR);
    for (let n = 0; n < len && at + n < out.length; n++) {
      const u = n / len;
      phase += note.f(u) / SR;
      out[at + n] += level * Math.sin(2 * Math.PI * phase) * envelope(n / SR, note.dur, 0.03, 0.08);
    }
  }
}

/** High-pass, normalize, soft-limit, then crossfade the tail (past L) into the head. */
function finishLoop(out, L, X, highpassHz) {
  const N = out.length;
  const hp = new Biquad().highpass(highpassHz);
  for (let i = 0; i < N; i++) out[i] = hp.process(out[i]);
  let peak = 0;
  for (let i = 0; i < N; i++) peak = Math.max(peak, Math.abs(out[i]));
  const norm = 1.25 / Math.max(1e-6, peak);
  for (let i = 0; i < N; i++) out[i] = Math.tanh(out[i] * norm) * 0.9;

  // Equal-power crossfade so the loop has no seam
  const loop = new Float32Array(L);
  for (let i = 0; i < L; i++) {
    if (i < X) {
      const u = i / X;
      loop[i] = out[i] * Math.sin(u * Math.PI * 0.5) + out[L + i] * Math.cos(u * Math.PI * 0.5);
    } else {
      loop[i] = out[i];
    }
  }
  return loop;
}

/**
 * Crowd cheer with no engine-like drone: every pitched voice is a short shout (no voice
 * holds a low note), the bed under them is whispered (noise-excited) vowels, and the
 * mix is high-passed above the range where engine fundamentals live.
 */
function makeCrowdCheer() {
  const LOOP_SEC = 12;
  const XFADE_SEC = 0.75;
  const L = Math.round(LOOP_SEC * SR);
  const X = Math.round(XFADE_SEC * SR);
  const N = L + X;
  const rng = mulberry32(0x5eed2026);
  const out = new Float32Array(N);

  // 1. Breathy roar: whispered open vowels with slow, uneven swells (no pitch at all)
  const bedVowels = [VOWELS.aa, VOWELS.ae, VOWELS.eh, VOWELS.oh];
  for (let v = 0; v < 40; v++) {
    const vowel = bedVowels[Math.floor(rng() * bedVowels.length)];
    const formantScale = 0.95 + rng() * 0.3;
    const swellRate = 0.1 + rng() * 0.35;
    const swellPhase = rng() * Math.PI * 2;
    const level = 0.03 + rng() * 0.03;
    addVoice(out, 0, N, {
      pitchAt: () => 0,
      ampAt: (t) => level * Math.max(0, 0.5 + 0.5 * Math.sin(2 * Math.PI * swellRate * t + swellPhase)),
      vowelAt: () => vowel,
      formantScale,
      breath: 1,
      voicing: 0,
      rng,
    });
  }

  // 2. Dense short shouts, mostly higher voices, each with its own rise-and-fall
  const shouts = [
    { from: VOWELS.oo, to: VOWELS.oo, peak: [1.45, 1.8] }, // "woo!"
    { from: VOWELS.eh, to: VOWELS.aa, peak: [1.2, 1.45] }, // "yeah!"
    { from: VOWELS.ae, to: VOWELS.ee, peak: [1.15, 1.35] }, // "hey!"
    { from: VOWELS.aa, to: VOWELS.aa, peak: [1.1, 1.3] }, // "aah!"
  ];
  for (let s = 0; s < 230; s++) {
    const female = rng() < 0.6;
    const f0 = female ? 230 + rng() * 150 : 150 + rng() * 80;
    const formantScale = female ? 1.15 + rng() * 0.1 : 0.98 + rng() * 0.08;
    const kind = shouts[Math.floor(rng() * shouts.length)];
    const peak = kind.peak[0] + rng() * (kind.peak[1] - kind.peak[0]);
    const start = Math.floor(rng() * (N - SR * 0.3));
    const dur = 0.25 + rng() * 0.6;
    const level = 0.03 + rng() * 0.045;
    addVoice(out, start, Math.round(dur * SR), {
      pitchAt: (t) => {
        const u = t / dur;
        const contour = u < 0.3 ? 1 + (peak - 1) * Math.sin((u / 0.3) * Math.PI * 0.5) : peak - (peak - 0.92) * ((u - 0.3) / 0.7) ** 1.5;
        return f0 * contour;
      },
      ampAt: (t) => level * envelope(t, dur, 0.03, dur * 0.5),
      vowelAt: (t) => {
        const u = Math.min(1, t / Math.min(0.2, dur * 0.4));
        return [0, 1, 2].map((k) => kind.from[k] + (kind.to[k] - kind.from[k]) * u);
      },
      formantScale,
      breath: 0.55,
      voicing: 1.1,
      rng,
    });
  }

  // 3. Applause, a bit louder than the shouts' bed, and two quiet whistles
  addApplause(out, rng, { clappers: 50, levelMin: 0.1, levelRange: 0.12 });
  addWhistle(out, Math.floor(3.1 * SR), 0.03);
  addWhistle(out, Math.floor(9.4 * SR), 0.025);

  return finishLoop(out, L, X, 220);
}

function writeWav(name, samples) {
  const file = path.join(OUT_DIR, name);
  if (!FORCE && fs.existsSync(file)) {
    console.log(`skip  ${name} (exists)`);
    return;
  }
  const dataBytes = samples.length * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16); // PCM chunk size
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(SR, 24);
  buf.writeUInt32LE(SR * 2, 28); // byte rate
  buf.writeUInt16LE(2, 32); // block align
  buf.writeUInt16LE(16, 34); // bits per sample
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    buf.writeInt16LE(Math.round(s * 32767), 44 + i * 2);
  }
  fs.writeFileSync(file, buf);
  console.log(`wrote ${name} (${(samples.length / SR).toFixed(1)}s, ${Math.round(buf.length / 1024)} KB)`);
}

fs.mkdirSync(OUT_DIR, { recursive: true });
writeWav('crowd-cheer.wav', makeCrowdCheer());
writeWav('pre-race.wav', makePreRace());
