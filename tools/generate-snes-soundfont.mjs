// Original SNES-inspired General MIDI soundfont for Full Send.
// Samples are synthesized waveforms, not ripped console audio.
//   node tools/generate-snes-soundfont.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BasicInstrument,
  BasicPreset,
  BasicSample,
  BasicSoundBank,
  GeneratorTypes,
  SampleTypes,
} from 'spessasynth_core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'public', 'assets', 'soundfonts', 'fullsend-snes.sf2');
const RATE = 22050;
const LOOP = 1024;

function clampSample(v) {
  return Math.max(-1, Math.min(1, v));
}

function writeLoop(fill) {
  const data = new Float32Array(LOOP + 8);
  for (let i = 0; i < LOOP; i++) data[i] = clampSample(fill(i / LOOP, i));
  for (let i = 0; i < 8; i++) data[LOOP + i] = data[i];
  return data;
}

function pulse(duty) {
  return writeLoop((t) => (t < duty ? 0.62 : -0.62));
}

function triangle() {
  return writeLoop((t) => (t < 0.5 ? t * 4 - 1 : 3 - t * 4) * 0.7);
}

function saw() {
  return writeLoop((t) => (t * 2 - 1) * 0.62);
}

function sine() {
  return writeLoop((t) => Math.sin(t * Math.PI * 2) * 0.72);
}

function noiseLoop() {
  let seed = 0x51f15e;
  return writeLoop(() => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return ((seed / 0xffffffff) * 2 - 1) * 0.45;
  });
}

function burst(seconds, fill) {
  const n = Math.max(32, Math.floor(RATE * seconds));
  const data = new Float32Array(n);
  for (let i = 0; i < n; i++) data[i] = clampSample(fill(i / n, i));
  return data;
}

function makeSample(name, data, { loop = true, key = 60 } = {}) {
  const sample = new BasicSample(name, RATE, key, 0, SampleTypes.monoSample, 0, loop ? LOOP : 0);
  sample.setAudioData(data, RATE);
  if (loop) {
    sample.loopStart = 0;
    sample.loopEnd = LOOP;
  }
  return sample;
}

function instrumentFromSample(name, sample, { loop = true, release = -2400 } = {}) {
  const instrument = new BasicInstrument();
  instrument.name = name;
  const zone = instrument.createZone(sample);
  zone.setGenerator(GeneratorTypes.sampleModes, loop ? 1 : 0);
  zone.setGenerator(GeneratorTypes.releaseVolEnv, release);
  zone.setGenerator(GeneratorTypes.attackVolEnv, -9000);
  return instrument;
}

function addMelodicPreset(bank, program, name, instrument) {
  const preset = new BasicPreset(bank);
  preset.name = name;
  preset.program = program;
  preset.bankMSB = 0;
  preset.createZone(instrument);
  bank.addPresets(preset);
}

const FAMILIES = [
  { programs: [0, 1, 2, 3, 4, 5, 6, 7], sample: 'pulse50', name: 'Keys' },
  { programs: [8, 9, 10, 11, 12, 13, 14, 15], sample: 'sine', name: 'Chromatic' },
  { programs: [16, 17, 18, 19, 20, 21, 22, 23], sample: 'pulse25', name: 'Organ' },
  { programs: [24, 25, 26, 27, 28, 29, 30, 31], sample: 'saw', name: 'Guitar' },
  { programs: [32, 33, 34, 35, 36, 37, 38, 39], sample: 'triangle', name: 'Bass' },
  { programs: [40, 41, 42, 43, 44, 45, 46, 47], sample: 'saw', name: 'Strings' },
  { programs: [48, 49, 50, 51, 52, 53, 54, 55], sample: 'saw', name: 'Ensemble' },
  { programs: [56, 57, 58, 59, 60, 61, 62, 63], sample: 'pulse50', name: 'Brass' },
  { programs: [64, 65, 66, 67, 68, 69, 70, 71], sample: 'pulse25', name: 'Reed' },
  { programs: [72, 73, 74, 75, 76, 77, 78, 79], sample: 'triangle', name: 'Pipe' },
  { programs: [80, 81, 82, 83, 84, 85, 86, 87], sample: 'pulse12', name: 'Lead' },
  { programs: [88, 89, 90, 91, 92, 93, 94, 95], sample: 'saw', name: 'Pad' },
  { programs: [96, 97, 98, 99, 100, 101, 102, 103], sample: 'noise', name: 'FX' },
  { programs: [104, 105, 106, 107, 108, 109, 110, 111], sample: 'triangle', name: 'Ethnic' },
  { programs: [112, 113, 114, 115, 116, 117, 118, 119], sample: 'pulse25', name: 'Percussive' },
  { programs: [120, 121, 122, 123, 124, 125, 126, 127], sample: 'noise', name: 'SFX' },
];

const bank = new BasicSoundBank('sf2');
bank.soundBankInfo.name = 'Full Send SNES';
bank.soundBankInfo.engineer = 'Full Send';
bank.soundBankInfo.comment = 'Original synthesized SNES-inspired GM bank. Not ripped console audio.';

const samples = {
  pulse12: makeSample('pulse12', pulse(0.125)),
  pulse25: makeSample('pulse25', pulse(0.25)),
  pulse50: makeSample('pulse50', pulse(0.5)),
  triangle: makeSample('triangle', triangle()),
  saw: makeSample('saw', saw()),
  sine: makeSample('sine', sine()),
  noise: makeSample('noise', noiseLoop()),
  kick: makeSample('kick', burst(0.22, (t) => Math.sin(t * 28 * Math.PI) * Math.exp(-t * 9) * 0.95), { loop: false, key: 36 }),
  snare: makeSample('snare', burst(0.16, (t, i) => {
    const n = ((i * 1103515245 + 12345) >>> 0) / 0xffffffff * 2 - 1;
    return (n * 0.55 + Math.sin(t * 40 * Math.PI) * 0.25) * Math.exp(-t * 14);
  }), { loop: false, key: 38 }),
  hat: makeSample('hat', burst(0.07, (t, i) => {
    const n = ((i * 214013 + 2531011) >>> 0) / 0xffffffff * 2 - 1;
    return n * Math.exp(-t * 28) * 0.4;
  }), { loop: false, key: 42 }),
  tom: makeSample('tom', burst(0.2, (t) => Math.sin(t * 36 * Math.PI) * Math.exp(-t * 10) * 0.8), { loop: false, key: 47 }),
  crash: makeSample('crash', burst(0.45, (t, i) => {
    const n = ((i * 1664525 + 1013904223) >>> 0) / 0xffffffff * 2 - 1;
    return n * Math.exp(-t * 5) * 0.42;
  }), { loop: false, key: 49 }),
};

bank.addSamples(...Object.values(samples));

const instruments = {};
for (const [name, sample] of Object.entries(samples)) {
  const loop = !['kick', 'snare', 'hat', 'tom', 'crash'].includes(name);
  instruments[name] = instrumentFromSample(name, sample, { loop, release: loop ? -1800 : -1200 });
}
bank.addInstruments(...Object.values(instruments));

for (const family of FAMILIES) {
  for (const program of family.programs) {
    addMelodicPreset(bank, program, `${family.name} ${program}`, instruments[family.sample]);
  }
}

const drums = new BasicInstrument();
drums.name = 'SNES Kit';
const drumMap = [
  [35, samples.kick], [36, samples.kick],
  [37, samples.hat], [38, samples.snare], [39, samples.snare], [40, samples.snare],
  [41, samples.tom], [43, samples.tom], [45, samples.tom], [47, samples.tom], [48, samples.tom], [50, samples.tom],
  [42, samples.hat], [44, samples.hat], [46, samples.hat],
  [49, samples.crash], [51, samples.crash], [52, samples.crash], [55, samples.crash], [57, samples.crash], [59, samples.crash],
];
for (const [key, sample] of drumMap) {
  const zone = drums.createZone(sample);
  zone.keyRange = { min: key, max: key };
  zone.setGenerator(GeneratorTypes.sampleModes, 0);
  zone.setGenerator(GeneratorTypes.overridingRootKey, sample.originalKey);
  zone.setGenerator(GeneratorTypes.releaseVolEnv, -800);
}
for (let key = 27; key <= 87; key++) {
  if (drumMap.some(([mapped]) => mapped === key)) continue;
  const zone = drums.createZone(samples.hat);
  zone.keyRange = { min: key, max: key };
  zone.setGenerator(GeneratorTypes.sampleModes, 0);
}
bank.addInstruments(drums);

const drumPreset = new BasicPreset(bank);
drumPreset.name = 'SNES Kit';
drumPreset.program = 0;
drumPreset.bankMSB = 128;
drumPreset.isGMGSDrum = true;
drumPreset.createZone(drums);
bank.addPresets(drumPreset);

fs.mkdirSync(path.dirname(OUT), { recursive: true });
const written = bank.writeSF2({ software: 'Full Send' });
fs.writeFileSync(OUT, Buffer.from(written));
console.info(`Wrote ${OUT} (${written.byteLength} bytes, ${bank.presets.length} presets)`);
