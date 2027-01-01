// MIDI music config, generated assets, and fallback mapping.
//   node tools/test-midi-music.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BasicMIDI, SoundBankLoader } from 'spessasynth_core';
import {
  MUSIC_CONFIG,
  playlistTrackIds,
  resolveMusicBackend,
  scenePlaylistId,
  trackById,
} from '../public/src/music-config.js';
import { MidiMusicPlayer } from '../public/src/midi-music.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let checks = 0;
const ok = (cond, msg) => {
  assert.ok(cond, msg);
  checks += 1;
};

ok(MUSIC_CONFIG.backend === 'midi' || MUSIC_CONFIG.backend === 'mp3', 'backend is midi or mp3');
ok(MUSIC_CONFIG.fallbackToMp3 === true, 'MP3 fallback stays enabled');
ok(resolveMusicBackend(MUSIC_CONFIG, { getItem: () => null }) === MUSIC_CONFIG.backend, 'default backend comes from config');
ok(resolveMusicBackend(MUSIC_CONFIG, { getItem: () => 'mp3' }) === 'mp3', 'localStorage can force MP3');
ok(resolveMusicBackend({ backend: 'midi' }, { getItem: () => 'midi' }) === 'midi', 'localStorage can force MIDI');
ok(scenePlaylistId('race') === 'race', 'race scene uses the race playlist');
ok(playlistTrackIds('race').includes('race'), 'race playlist contains the race track');

const race = trackById('race');
ok(race && race.midi && race.mp3, 'race track maps both MIDI and MP3');
ok(fs.existsSync(path.join(ROOT, 'public', race.mp3)), `MP3 asset kept at public/${race.mp3}`);
ok(fs.existsSync(path.join(ROOT, 'public', 'assets/bgm/billy.mp3')), 'original billy.mp3 is preserved');
ok(fs.existsSync(path.join(ROOT, 'public', 'assets/bgm/dirtshark.mp3')), 'original dirtshark.mp3 is preserved');

const midiPath = path.join(ROOT, 'public', race.midi);
ok(fs.existsSync(midiPath), `MIDI asset exists at public/${race.midi}`);
const midiBuf = fs.readFileSync(midiPath);
const midi = BasicMIDI.fromArrayBuffer(midiBuf.buffer.slice(midiBuf.byteOffset, midiBuf.byteOffset + midiBuf.byteLength), race.midi);
ok(midi.tracks.length >= 2, 'race MIDI has a conductor track and music tracks');
ok(midi.duration > 4, `race MIDI duration is usable (${midi.duration})`);

for (const [id, track] of Object.entries(MUSIC_CONFIG.tracks)) {
  ok(track.midi && fs.existsSync(path.join(ROOT, 'public', track.midi)), `${id} MIDI exists at public/${track.midi}`);
  if (track.mp3) ok(fs.existsSync(path.join(ROOT, 'public', track.mp3)), `${id} MP3 fallback exists at public/${track.mp3}`);
}

const sfPath = path.join(ROOT, 'public', MUSIC_CONFIG.soundfontUrl);
ok(fs.existsSync(sfPath), `soundfont exists at public/${MUSIC_CONFIG.soundfontUrl}`);
const sfBuf = fs.readFileSync(sfPath);
const bank = SoundBankLoader.fromArrayBuffer(sfBuf.buffer.slice(sfBuf.byteOffset, sfBuf.byteOffset + sfBuf.byteLength));
ok(bank.presets.length >= 128, `soundfont has GM coverage (${bank.presets.length} presets)`);
ok(bank.presets.some((preset) => preset.isDrum), 'soundfont includes a drum kit');
ok(bank.samples.length >= 8, 'soundfont has synthesized samples');

ok(fs.existsSync(path.join(ROOT, 'public/vendor/spessasynth/spessasynth.js')), 'vendored SpessaSynth bundle exists');
ok(fs.existsSync(path.join(ROOT, 'public/vendor/spessasynth/spessasynth_processor.min.js')), 'vendored worklet processor exists');

const player = new MidiMusicPlayer(MUSIC_CONFIG);
ok(player.getState().ready === false, 'player starts idle');
player.setLoop(true);
player.setTempo(1.25);
player.setChannelVolume(0, 0.4);
player.setChannelMuted(9, true);
const state = player.getState();
ok(state.loop === true, 'loop control is exposed');
ok(state.tempo === 1.25, 'tempo control is exposed');
player.setTempo(99);
ok(player.getState().tempo === 4, 'tempo is clamped');
player.destroy();

console.info(`MIDI music checks passed: ${checks}`);
