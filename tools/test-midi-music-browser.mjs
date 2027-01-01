// Headless Chrome check that MIDI music initializes, plays, and exposes transport controls.
// The race trigger still owns BGM during menus, so transport is exercised on MidiMusicPlayer
// after the game AudioContext is unlocked.
//   node tools/test-midi-music-browser.mjs
import { startGameServer, launchBrowser } from './test-support/game-browser.mjs';

const server = await startGameServer();
const browser = await launchBrowser({ width: 1280, height: 720, webgl: false });
try {
  await browser.openGame(server.baseUrl);
  await browser.click(640, 360);
  await browser.evalJs(`window.__FULL_SEND__.audio.unlock()`);
  await browser.waitFor(`window.__FULL_SEND__.audio.ctx && window.__FULL_SEND__.audio.ctx.state === 'running'`, 'audio unlock');

  const started = await browser.evalJs(`(async () => {
    const audio = window.__FULL_SEND__.audio;
    audio.setMusicBackend('midi');
    audio._updateRaceBgm = () => {};
    audio.bgmWanted = true;
    await audio.midiMusic.ensureReady(audio.ctx, audio.bgmBus);
    await audio.midiMusic.playPlaylist('race');
    return audio.midiMusic.getState();
  })()`);
  if (!started || !started.ready || !started.playing) {
    throw new Error(`MIDI did not start: ${JSON.stringify(started)}`);
  }
  if (!(started.duration > 4)) throw new Error(`MIDI duration missing: ${JSON.stringify(started)}`);

  await new Promise((resolve) => setTimeout(resolve, 350));
  const advanced = await browser.evalJs(`window.__FULL_SEND__.audio.midiMusic.getState()`);
  if (!(advanced.currentTime > 0.05)) {
    throw new Error(`MIDI playhead did not advance: ${JSON.stringify(advanced)}`);
  }

  const controls = await browser.evalJs(`(() => {
    const player = window.__FULL_SEND__.audio.midiMusic;
    player.pause();
    const paused = player.getState();
    player.setTempo(1.2);
    player.setChannelMuted(9, true);
    player.setChannelVolume(0, 0.5);
    player.seek(0.5);
    player.resume();
    const resumed = player.getState();
    player.stop();
    const stopped = player.getState();
    return { paused, resumed, stopped };
  })()`);
  if (!controls.paused.paused) throw new Error('pause did not pause MIDI');
  if (!controls.resumed.playing) throw new Error('resume did not restart MIDI');
  if (Math.abs(controls.resumed.tempo - 1.2) > 0.001) throw new Error('tempo control failed');
  if (controls.stopped.playing) throw new Error('stop did not halt MIDI');

  if (browser.errors.length) throw new Error(`page errors: ${browser.errors.join(' | ')}`);
  console.info('MIDI browser playback check passed', {
    duration: started.duration,
    advancedTo: advanced.currentTime,
  });
} finally {
  await browser.close();
  server.close();
}
