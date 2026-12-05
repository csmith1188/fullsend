#!/usr/bin/env node
// Generates lo-fi 16-bit radio voice callouts using Windows SpeechSynthesizer
// (Microsoft Zira Desktop by default) + a 16-bit SNES/Genesis-style radio DSP chain.
//
// Usage:
//   node tools/generate-radio-lines.mjs
//   node tools/generate-radio-lines.mjs --text "Final lap!" --name final-lap
//   node tools/generate-radio-lines.mjs --voice "Microsoft Zira Desktop" --rate 2 --out public/assets/radio

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const DEFAULT_OUT_DIR = path.join(ROOT_DIR, 'public', 'assets', 'radio');
const DEFAULT_VOICE = 'Microsoft Zira Desktop';
const DEFAULT_RATE = 2;
const SAMPLE_RATE = 22050;

export const RADIO_LINES = [
  // General / Wreck
  { name: 'racer-is-out', text: 'Racer is out!' },

  // Cross finish line — final lap
  { name: 'final-lap', text: 'Final lap...' },
  { name: 'full-send', text: 'Full send!' },
  { name: 'drive-home', text: "Hit it like you don't have to drive home!" },
  { name: 'use-it-or-lose-it', text: 'Use it or lose it.' },

  // Cross finish line — two laps left
  { name: 'two-more-laps', text: 'Two more laps...' },

  // Cross finish line — < 30 integrity
  { name: 'hold-it-together', text: 'Hold it together!' },
  { name: 'slow-it-down', text: 'Slow it down out there.' },
  { name: 'bring-it-in-to-the-pit', text: 'Bring it in to the pit.' },

  // Cross finish line — > 85 integrity
  { name: 'get-aggressive', text: 'Get aggressive!' },
  { name: 'give-em-hell', text: "Give 'em hell!" },

  // Taking damage to below 25 integrity
  { name: 'watch-yourself', text: 'Watch yourself!' },
  { name: 'falling-apart', text: "You're falling apart out there!" },
  { name: 'dont-break-it-yet', text: "Don't break it, yet!" },
  { name: 'get-to-the-pit', text: 'Get to the pit!' },

  // Brought up to 90 integrity in a pit strip
  { name: 'topped-off', text: "You're topped off!" },
  { name: 'get-back-out-there', text: 'Get back out there!' },
  { name: 'good-to-go', text: "You're good to go!" },

  // Going wrong way
  { name: 'got-turned-around', text: 'You got turned around' },
  { name: 'turn-it-around-champ', text: 'Turn it around, champ' },
  { name: 'goin-the-wrong-way', text: "Goin' the wrong way" },

  // Position changes
  { name: 'youve-been-overtaken', text: "You've been overtaken" },
  { name: 'youre-in-the-lead', text: "You're in the lead" },
  { name: 'youre-dead-last', text: "You're dead last. Hurry up!" },

  // Manual transmission shift reminders
  { name: 'you-need-to-shift-up', text: 'You need to shift up!' },
  { name: 'you-need-to-shift-down', text: 'You need to shift down' },

  // Part broken
  { name: 'something-fell-off', text: 'Something fell off!' },
  { name: 'fix-that-later', text: "I'm gonna have to fix that later." },
  { name: 'doesnt-sound-good', text: "That doesn't sound good." },

  // Part break results in DEAD (no power/torque output)
  { name: 'done-today', text: "Looks like we're done today" },
  { name: 'not-gonna-go', text: "She's not gonna go any further" },
  { name: 'send-a-tow', text: "We'll send in a tow for you." },
  { name: 'pack-it-up', text: "Pack it up. It's over." },
];

function slugify(str) {
  return String(str)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'radio-line';
}

function hashSeed(str) {
  let h = 0xACE1;
  for (let i = 0; i < str.length; i++) {
    h = ((h * 33) ^ str.charCodeAt(i)) & 0xFFFF;
  }
  return h === 0 ? 0xACE1 : h;
}

function parseArgs(argv) {
  const opts = {
    text: null,
    name: null,
    voice: DEFAULT_VOICE,
    rate: DEFAULT_RATE,
    outDir: DEFAULT_OUT_DIR,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--text' && argv[i + 1]) opts.text = argv[++i];
    else if (arg === '--name' && argv[i + 1]) opts.name = argv[++i];
    else if (arg === '--voice' && argv[i + 1]) opts.voice = argv[++i];
    else if (arg === '--rate' && argv[i + 1]) opts.rate = Number(argv[++i]);
    else if (arg === '--out' && argv[i + 1]) opts.outDir = path.resolve(process.cwd(), argv[++i]);
  }
  return opts;
}

// Synthesize one or more lines in a single Windows PowerShell System.Speech invocation
function synthesizeRawWavs(jobs, voice, rate, tmpDir) {
  const manifestPath = path.join(tmpDir, 'tts-jobs.json');
  const psScriptPath = path.join(tmpDir, 'run-tts.ps1');

  const manifest = jobs.map((j) => ({
    text: j.text,
    rawPath: j.rawPath,
  }));
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');

  const safeVoice = voice.replace(/'/g, "''");
  const safeManifest = manifestPath.replace(/'/g, "''");
  const clampedRate = Math.max(-10, Math.min(10, Math.round(Number.isFinite(rate) ? rate : DEFAULT_RATE)));

  const psScript = `
Add-Type -AssemblyName System.Speech
$jobs = Get-Content -Raw -Path '${safeManifest}' | ConvertFrom-Json
$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
$synth.SelectVoice('${safeVoice}')
$synth.Rate = ${clampedRate}
$synth.Volume = 100
$fmt = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(${SAMPLE_RATE}, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)
foreach ($job in $jobs) {
  $synth.SetOutputToWaveFile($job.rawPath, $fmt)
  $synth.Speak($job.text)
}
$synth.SetOutputToNull()
$synth.Dispose()
`;
  fs.writeFileSync(psScriptPath, psScript, 'utf8');

  execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', psScriptPath], {
    stdio: 'inherit',
  });
}

// RBJ Audio EQ Cookbook biquad filter
function makeBiquad(type, sr, freq, Q, gainDb = 0) {
  const w0 = (2 * Math.PI * freq) / sr;
  const cosW = Math.cos(w0);
  const sinW = Math.sin(w0);
  const alpha = sinW / (2 * Q);
  const A = Math.pow(10, gainDb / 40);
  let b0, b1, b2, a0, a1, a2;

  if (type === 'highpass') {
    b0 = (1 + cosW) / 2;
    b1 = -(1 + cosW);
    b2 = (1 + cosW) / 2;
    a0 = 1 + alpha;
    a1 = -2 * cosW;
    a2 = 1 - alpha;
  } else if (type === 'lowpass') {
    b0 = (1 - cosW) / 2;
    b1 = 1 - cosW;
    b2 = (1 - cosW) / 2;
    a0 = 1 + alpha;
    a1 = -2 * cosW;
    a2 = 1 - alpha;
  } else if (type === 'peaking') {
    b0 = 1 + alpha * A;
    b1 = -2 * cosW;
    b2 = 1 - alpha * A;
    a0 = 1 + alpha / A;
    a1 = -2 * cosW;
    a2 = 1 - alpha / A;
  } else {
    // bandpass
    b0 = alpha;
    b1 = 0;
    b2 = -alpha;
    a0 = 1 + alpha;
    a1 = -2 * cosW;
    a2 = 1 - alpha;
  }

  return {
    b0: b0 / a0,
    b1: b1 / a0,
    b2: b2 / a0,
    a1: a1 / a0,
    a2: a2 / a0,
    x1: 0,
    x2: 0,
    y1: 0,
    y2: 0,
    step(x) {
      const y =
        this.b0 * x +
        this.b1 * this.x1 +
        this.b2 * this.x2 -
        this.a1 * this.y1 -
        this.a2 * this.y2;
      this.x2 = this.x1;
      this.x1 = x;
      this.y2 = this.y1;
      this.y1 = y;
      return y;
    },
  };
}

function applyFilter(arr, filter) {
  const out = new Float32Array(arr.length);
  for (let i = 0; i < arr.length; i++) out[i] = filter.step(arr[i]);
  return out;
}

function readMonoWav(filePath) {
  const buf = fs.readFileSync(filePath);
  let offset = 12;
  let sampleRate = SAMPLE_RATE;
  let bitsPerSample = 16;
  let numChannels = 1;
  let dataOffset = 44;
  let dataSize = buf.length - 44;

  while (offset + 8 <= buf.length) {
    const id = buf.toString('ascii', offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    if (id === 'fmt ') {
      numChannels = buf.readUInt16LE(offset + 10);
      sampleRate = buf.readUInt32LE(offset + 12);
      bitsPerSample = buf.readUInt16LE(offset + 22);
    } else if (id === 'data') {
      dataOffset = offset + 8;
      dataSize = size;
      break;
    }
    offset += 8 + size + (size % 2);
  }

  const count = Math.floor(dataSize / (bitsPerSample / 8) / numChannels);
  const samples = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    samples[i] = buf.readInt16LE(dataOffset + i * 2 * numChannels) / 32768;
  }
  return { sampleRate, samples };
}

function writeMonoWav(filePath, sampleRate, samples) {
  const dataBytes = samples.length * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataBytes, 40);

  for (let i = 0; i < samples.length; i++) {
    buf.writeInt16LE(Math.round(samples[i] * 32767), 44 + i * 2);
  }
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, buf);
  return buf.length;
}

function processRadio16Bit(rawPath, outPath, seedKey) {
  const { sampleRate, samples: raw } = readMonoWav(rawPath);

  // Trim leading & trailing silence
  const trimThresh = 0.012;
  let startIdx = 0;
  while (startIdx < raw.length && Math.abs(raw[startIdx]) < trimThresh) startIdx++;
  let endIdx = raw.length - 1;
  while (endIdx > startIdx && Math.abs(raw[endIdx]) < trimThresh) endIdx--;

  startIdx = Math.max(0, startIdx - Math.floor(sampleRate * 0.015));
  endIdx = Math.min(raw.length - 1, endIdx + Math.floor(sampleRate * 0.03));
  const speech = raw.subarray(startIdx, endIdx + 1);

  // Normalize dry speech
  let peak = 0;
  for (let i = 0; i < speech.length; i++) peak = Math.max(peak, Math.abs(speech[i]));
  const normSpeech = new Float32Array(speech.length);
  const normScale = peak > 0 ? 0.92 / peak : 1;
  for (let i = 0; i < speech.length; i++) normSpeech[i] = speech[i] * normScale;

  // Narrowband cockpit radio EQ + soft-clipping overdrive
  let v = applyFilter(normSpeech, makeBiquad('highpass', sampleRate, 390, 0.85));
  v = applyFilter(v, makeBiquad('lowpass', sampleRate, 2900, 0.9));
  v = applyFilter(v, makeBiquad('peaking', sampleRate, 1650, 1.35, 5.5));
  for (let i = 0; i < v.length; i++) {
    v[i] = Math.tanh(v[i] * 2.55) / Math.tanh(2.55);
  }
  v = applyFilter(v, makeBiquad('highpass', sampleRate, 360, 0.75));
  v = applyFilter(v, makeBiquad('lowpass', sampleRate, 3100, 0.85));

  // Timeline: [lead-in mic click + chirp] + [voice + static bed] + [closing squelch tail]
  const leadSamples = Math.floor(sampleRate * 0.085);
  const tailSamples = Math.floor(sampleRate * 0.145);
  const totalSamples = leadSamples + v.length + tailSamples;
  const mix = new Float32Array(totalSamples);

  let lfsr = hashSeed(seedKey);
  let heldNoise = 0;
  function nextLfsrNoise(idx, step = 2) {
    if (idx % step === 0) {
      const bit = ((lfsr >> 0) ^ (lfsr >> 2) ^ (lfsr >> 3) ^ (lfsr >> 5)) & 1;
      lfsr = (lfsr >> 1) | (bit << 15);
      heldNoise = (lfsr & 0xFFFF) / 32768 - 1;
    }
    return heldNoise;
  }

  const staticFilter1 = makeBiquad('bandpass', sampleRate, 1750, 1.1);
  const staticFilter2 = makeBiquad('highpass', sampleRate, 550, 0.7);

  for (let i = 0; i < totalSamples; i++) {
    const t = i / sampleRate;
    const rawN = nextLfsrNoise(i, 2);
    const radioStatic = staticFilter2.step(staticFilter1.step(rawN));
    let sample = 0;

    if (i < leadSamples) {
      const u = i / leadSamples;
      if (t < 0.012) {
        sample += Math.sin(2 * Math.PI * 220 * t) * (1 - t / 0.012) * 0.35;
      }
      const openEnv = Math.sin(Math.PI * Math.min(1, u * 1.15));
      sample += radioStatic * 0.24 * openEnv;
      if (t >= 0.018 && t <= 0.048) {
        const ct = (t - 0.018) / 0.030;
        const chirpEnv = Math.sin(Math.PI * ct);
        const sq = Math.sign(Math.sin(2 * Math.PI * 1480 * t)) * 0.14;
        sample += sq * chirpEnv;
      }
    }

    if (i >= leadSamples && i < leadSamples + v.length) {
      sample += v[i - leadSamples] * 0.88 + radioStatic * 0.065;
    }

    if (i >= leadSamples + v.length) {
      const ti = i - (leadSamples + v.length);
      const u = ti / tailSamples;
      const sqEnv = Math.pow(1 - u, 1.55) * (u < 0.12 ? u / 0.12 : 1);
      sample += radioStatic * 0.30 * sqEnv;
      if (u > 0.72 && u < 0.84) {
        const cu = (u - 0.72) / 0.12;
        sample += Math.sin(2 * Math.PI * 180 * (ti / sampleRate)) * Math.sin(Math.PI * cu) * 0.22;
      }
    }

    mix[i] = sample;
  }

  // 16-bit console crunch: 11025 Hz sample-and-hold + 8-bit PCM quantization grit
  const crunched = new Float32Array(totalSamples);
  const quantLevels = 128;
  let held = 0;
  for (let i = 0; i < totalSamples; i++) {
    if (i % 2 === 0) {
      held = Math.round(Math.max(-1, Math.min(1, mix[i])) * quantLevels) / quantLevels;
    }
    crunched[i] = held;
  }

  // Warm 16-bit DAC rolloff
  const finalAudio = applyFilter(crunched, makeBiquad('lowpass', sampleRate, 3600, 0.75));

  // Final peak normalization (-1.1 dB) + 4ms edge fades
  let outPeak = 0;
  for (let i = 0; i < finalAudio.length; i++) outPeak = Math.max(outPeak, Math.abs(finalAudio[i]));
  const outScale = outPeak > 0 ? 0.88 / outPeak : 1;
  const fadeLen = Math.floor(sampleRate * 0.004);
  for (let i = 0; i < finalAudio.length; i++) {
    let s = finalAudio[i] * outScale;
    if (i < fadeLen) s *= i / fadeLen;
    else if (i >= finalAudio.length - fadeLen) s *= (finalAudio.length - 1 - i) / fadeLen;
    finalAudio[i] = Math.max(-1, Math.min(1, s));
  }

  const bytes = writeMonoWav(outPath, sampleRate, finalAudio);
  return {
    durationSec: Number((finalAudio.length / sampleRate).toFixed(3)),
    bytes,
  };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const lines = opts.text
    ? [{ name: opts.name ? slugify(opts.name) : slugify(opts.text), text: opts.text }]
    : RADIO_LINES;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'offroadzero-radio-'));
  try {
    const jobs = lines.map((line) => ({
      ...line,
      rawPath: path.join(tmpDir, `${line.name}.raw.wav`),
      outPath: path.join(opts.outDir, `${line.name}.wav`),
    }));

    synthesizeRawWavs(jobs, opts.voice, opts.rate, tmpDir);

    for (const job of jobs) {
      const info = processRadio16Bit(job.rawPath, job.outPath, job.name);
      const rel = path.relative(ROOT_DIR, job.outPath).replace(/\\/g, '/');
      console.log(`Generated ${rel} (${info.durationSec}s, ${info.bytes} bytes) — "${job.text}"`);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main();
