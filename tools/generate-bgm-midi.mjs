// Original looping MIDI race themes for Full Send.
//   node tools/generate-bgm-midi.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MIDIBuilder, MIDIControllers } from 'spessasynth_core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(ROOT, 'public', 'assets', 'bgm', 'midi');
const TPQ = 480;

function writeSong(fileName, builder) {
  builder.flush(true);
  const midi = builder.writeMIDI();
  const out = path.join(OUT_DIR, fileName);
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(out, Buffer.from(midi));
  console.info(`Wrote ${out} (${midi.byteLength} bytes)`);
}

function addNote(builder, track, channel, startBeat, durBeats, note, velocity) {
  const start = Math.round(startBeat * TPQ);
  const end = Math.round((startBeat + durBeats) * TPQ);
  builder.noteOn(start, track, channel, note, velocity);
  builder.noteOff(end, track, channel, note);
}

function setupChannel(builder, track, channel, program, volume = 100, pan = 64) {
  builder.programChange(0, track, channel, program);
  builder.controllerChange(0, track, channel, MIDIControllers.mainVolume, volume);
  builder.controllerChange(0, track, channel, 10, pan);
}

function buildRaceTheme() {
  const builder = new MIDIBuilder({
    name: 'Full Send Circuit',
    format: 1,
    timeDivision: TPQ,
    initialTempo: 148,
  });
  builder.addTrack('Lead');
  builder.addTrack('Harmony');
  builder.addTrack('Bass');
  builder.addTrack('Drums');
  setupChannel(builder, 1, 0, 80, 108, 64);
  setupChannel(builder, 2, 1, 81, 86, 78);
  setupChannel(builder, 3, 2, 38, 112, 54);
  setupChannel(builder, 4, 9, 0, 110, 64);

  const lead = [
    76, 79, 81, 79, 76, 74, 72, 74,
    76, 79, 84, 81, 79, 76, 74, 72,
    74, 76, 79, 76, 74, 72, 71, 72,
    74, 76, 79, 81, 79, 76, 74, 71,
  ];
  const harmony = lead.map((n) => n - 12);
  const bass = [40, 40, 43, 43, 45, 45, 43, 38];
  const bars = 8;
  for (let bar = 0; bar < bars; bar++) {
    for (let step = 0; step < 8; step++) {
      const beat = bar * 4 + step * 0.5;
      const i = (bar * 8 + step) % lead.length;
      addNote(builder, 1, 0, beat, 0.45, lead[i], 104);
      if (step % 2 === 0) addNote(builder, 2, 1, beat, 0.9, harmony[i], 78);
    }
    for (let step = 0; step < 4; step++) {
      addNote(builder, 3, 2, bar * 4 + step, 0.9, bass[(bar + step) % bass.length], 110);
    }
    for (let step = 0; step < 8; step++) {
      const beat = bar * 4 + step * 0.5;
      addNote(builder, 4, 9, beat, 0.2, step % 2 === 0 ? 36 : 42, step % 2 === 0 ? 112 : 78);
      if (step === 2 || step === 6) addNote(builder, 4, 9, beat, 0.2, 38, 108);
    }
  }
  return builder;
}

function buildDirtsharkTheme() {
  const builder = new MIDIBuilder({
    name: 'Dirtshark',
    format: 1,
    timeDivision: TPQ,
    initialTempo: 132,
  });
  builder.addTrack('Lead');
  builder.addTrack('Bass');
  builder.addTrack('Drums');
  setupChannel(builder, 1, 0, 30, 104, 60);
  setupChannel(builder, 2, 1, 34, 114, 64);
  setupChannel(builder, 3, 9, 0, 112, 64);

  const riff = [64, 67, 70, 67, 65, 64, 62, 60, 62, 64, 67, 65, 64, 62, 60, 58];
  for (let bar = 0; bar < 8; bar++) {
    for (let step = 0; step < 8; step++) {
      const beat = bar * 4 + step * 0.5;
      addNote(builder, 1, 0, beat, 0.42, riff[(bar * 8 + step) % riff.length], 102);
    }
    for (let step = 0; step < 4; step++) {
      addNote(builder, 2, 1, bar * 4 + step, 0.85, 36 + (bar % 2) * 2, 112);
      addNote(builder, 3, 9, bar * 4 + step, 0.2, 36, 114);
      addNote(builder, 3, 9, bar * 4 + step + 0.5, 0.15, 42, 80);
      if (step % 2 === 1) addNote(builder, 3, 9, bar * 4 + step, 0.2, 38, 110);
    }
  }
  return builder;
}

writeSong('race.mid', buildRaceTheme());
writeSong('dirtshark.mid', buildDirtsharkTheme());
