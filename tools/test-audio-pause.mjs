// Pausing holds night crickets, map emitters and voicelines, and resuming continues them.
// Run: node tools/test-audio-pause.mjs
import assert from 'node:assert/strict';
import { RetroAudioEngine } from '../public/src/audio.js';

globalThis.fetch = () => new Promise(() => {}); // no asset loading in Node

class Param {
  constructor(value = 0) { this.value = value; this.target = value; this.events = []; }
  setTargetAtTime(v) { this.target = v; }
  setValueAtTime(v, t) { this.events.push({ v, t }); }
  cancelScheduledValues(t) { this.events = this.events.filter((e) => e.t < t); }
  at(t) { return this.events.reduce((v, e) => (e.t <= t ? e.v : v), this.value); }
}
const node = (extra) => ({ connect() {}, disconnect() {}, ...extra });
function makeContext() {
  return {
    state: 'running', currentTime: 10, sources: [],
    createGain: () => node({ gain: new Param(1) }),
    createStereoPanner: () => node({ pan: new Param() }),
    createBufferSource() {
      const src = node({
        playbackRate: new Param(1), stopped: false,
        start(when, offset = 0) { this.offset = offset; },
        stop() { this.stopped = true; },
      });
      this.sources.push(src);
      return src;
    },
  };
}

function makeDrive(sessionMode = 'WORLD') {
  const audio = new RetroAudioEngine();
  const ctx = makeContext();
  audio.ctx = ctx;
  audio.masterGain = ctx.createGain();
  audio.muted = false;
  audio.p1Voice = { silence() {} };
  // Keep this test on the ambient and radio paths.
  audio._updateRaceBgm = () => {};
  audio._isAudioClockStalled = () => false;
  audio.cricketBuffer = { duration: 8 };
  audio.emitterBuffers.set('loop.wav', { duration: 12 });
  audio.emitterBuffers.set('once.wav', { duration: 5 });
  audio.radioBuffers.set('final-lap', { duration: 2 });
  audio.radioBuffers.set('full-send', { duration: 1 });
  const at = { x: 0, y: 0, distance: 400, volume: 1, startOn: true };
  const gs = {
    sessionMode, mode: 'RACING', weather: 'clear', clockDaylight: 0, racers: [],
    track: { mapDef: { soundEmitters: [{ ...at, sound: 'loop.wav', looping: true }, { ...at, sound: 'once.wav', looping: false }] } },
  };
  const ears = [{ x: 0, y: 0, angle: 0 }];
  const drive = () => {
    gs.mode = 'RACING';
    audio._updateNightCrickets(gs);
    audio.resumeRadio();
    audio._updateSoundEmitters(gs, ears, ctx.currentTime);
  };
  const pause = () => {
    gs.mode = 'PAUSED';
    audio.pauseRaceSounds(0.03); // pauseRace() in main.js
    audio.updateRaceAudio(gs); // the frame loop while paused
    audio.updateRaceAudio(gs);
  };
  return { audio, ctx, gs, drive, pause };
}

// Crickets and emitters freeze in place and carry on with the same sources.
{
  const { audio, ctx, drive, pause } = makeDrive();
  drive();
  const voices = [audio.cricketVoice, ...audio.emitterVoices.values()];
  assert.equal(voices.length, 3);
  const started = ctx.sources.length;

  ctx.currentTime = 11;
  pause();
  ctx.currentTime = 30;
  for (const v of voices) {
    assert.equal(v.gain.gain.target, 0, 'silent while paused');
    assert.equal(v.src.playbackRate.at(30), 0, 'position frozen while paused');
    assert.equal(v.src.stopped, false, 'held, not stopped');
  }

  drive();
  assert.deepEqual([audio.cricketVoice, ...audio.emitterVoices.values()], voices);
  assert.equal(ctx.sources.length, started, 'no sound restarted');
  for (const v of voices) {
    assert.ok(v.gain.gain.target > 0, 'audible again');
    assert.equal(v.src.playbackRate.at(30), 1, 'running again');
  }

  // A resume inside the fade cancels the pending freeze.
  ctx.currentTime = 40;
  pause();
  ctx.currentTime = 40.01;
  drive();
  for (const v of voices) assert.equal(v.src.playbackRate.at(50), 1);

  // Leaving from the pause menu stops them for good.
  pause();
  audio.updateRaceAudio({ sessionMode: 'NONE', mode: 'MENU', racers: [] });
  assert.ok(voices.every((v) => v.src.stopped));
  assert.equal(audio.emitterVoices.size, 0);
  assert.equal(audio.cricketVoice, null);
}

// A voiceline keeps its place, its subtitle and the lines queued after it.
{
  const { audio, ctx, drive, pause } = makeDrive('CONTEST');
  drive();
  assert.ok(audio.queueRadioClips(['final-lap', 'full-send']));
  const first = audio.radioSource;
  ctx.currentTime = 10.5;
  pause();
  assert.ok(first.stopped);
  assert.equal(audio.radioSource, null);
  assert.ok(audio.radioSubtitles.p1, 'subtitle stays');
  audio._playNextRadioClip(); // audio recovery tries this; it must not speak while paused
  assert.equal(audio.radioSource, null);

  ctx.currentTime = 60;
  drive();
  assert.equal(audio.radioCurrentItem.id, 'final-lap');
  assert.equal(audio.radioSource.offset, 0.5);
  assert.deepEqual(audio.radioQueue.map((i) => i.id), ['full-send']);

  // Pausing in the short gap between two lines must not let the next one through.
  audio.radioSource.onended();
  assert.notEqual(audio.radioGapTimeout, null);
  pause();
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(audio.radioSource, null);
  drive();
  assert.equal(audio.radioCurrentItem.id, 'full-send');
}

// The online race runs on behind its menu: the line is dropped, not resumed late.
{
  const { audio, drive, pause } = makeDrive('ONLINE');
  drive();
  audio.queueRadioClips(['final-lap']);
  pause();
  drive();
  assert.equal(audio.radioSource, null);
}

console.log('audio pause: ok');
