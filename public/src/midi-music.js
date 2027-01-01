// MIDI background music via SpessaSynth WorkletSynthesizer.
// One synthesizer and one shared soundfont stay alive for the AudioContext lifetime.
// Audio only: not a rule module, not in the compat hash.

import {
  MUSIC_CONFIG,
  playlistTrackIds,
  trackById,
} from './music-config.js';

const SONG_LOAD_TIMEOUT_MS = 8000;
const MIDI_CHANNEL_COUNT = 16;

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function waitForSongChange(sequencer, timeoutMs = SONG_LOAD_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error, data) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearInterval(poll);
      sequencer.eventHandler.removeEvent('songChange', 'fullsend-song');
      if (error) reject(error);
      else resolve(data);
    };
    const timer = setTimeout(() => {
      finish(new Error('MIDI song load timed out'));
    }, timeoutMs);
    const previous = sequencer.midiData;
    const poll = setInterval(() => {
      if (sequencer.midiData && sequencer.midiData !== previous && sequencer.duration > 0) {
        finish(null, { midiData: sequencer.midiData });
      }
    }, 40);
    sequencer.eventHandler.addEvent('songChange', 'fullsend-song', (data) => {
      finish(null, data);
    });
  });
}

export class MidiMusicPlayer {
  constructor(config = MUSIC_CONFIG) {
    this.config = config;
    this.ctx = null;
    this.destination = null;
    this.lib = null;
    this.synth = null;
    this.sequencer = null;
    this.ready = false;
    this.failed = false;
    this.initPromise = null;
    this.soundfontBuffer = null;
    this.soundfontPromise = null;
    this.midiCache = new Map();
    this.midiLoads = new Map();
    this.currentTrackIds = [];
    this.loop = Boolean(config.loop);
    this.tempo = Number(config.tempo) || 1;
    this.channelGain = Array.from({ length: MIDI_CHANNEL_COUNT }, () => 1);
    this.channelMuted = Array.from({ length: MIDI_CHANNEL_COUNT }, () => false);
    this.wanted = false;
    this.pausedAt = 0;
  }

  preloadSoundfont() {
    if (this.soundfontBuffer) return Promise.resolve(this.soundfontBuffer);
    if (this.soundfontPromise) return this.soundfontPromise;
    if (typeof fetch !== 'function') return Promise.resolve(null);
    this.soundfontPromise = fetch(this.config.soundfontUrl)
      .then((response) => {
        if (!response.ok) throw new Error(`Failed to load soundfont (${response.status})`);
        return response.arrayBuffer();
      })
      .then((buffer) => {
        this.soundfontBuffer = buffer;
        return buffer;
      })
      .catch((error) => {
        this.soundfontPromise = null;
        throw error;
      });
    return this.soundfontPromise;
  }

  loadMidi(url) {
    if (this.midiCache.has(url)) return Promise.resolve(this.midiCache.get(url));
    if (this.midiLoads.has(url)) return this.midiLoads.get(url);
    const load = fetch(url)
      .then((response) => {
        if (!response.ok) throw new Error(`Failed to load MIDI ${url} (${response.status})`);
        return response.arrayBuffer();
      })
      .then((buffer) => {
        this.midiCache.set(url, buffer);
        this.midiLoads.delete(url);
        return buffer;
      })
      .catch((error) => {
        this.midiLoads.delete(url);
        throw error;
      });
    this.midiLoads.set(url, load);
    return load;
  }

  async ensureReady(ctx, destination) {
    if (this.failed) throw new Error('MIDI music previously failed to initialize');
    if (this.ready && this.ctx === ctx && this.synth) {
      if (destination && destination !== this.destination) this._connect(destination);
      return true;
    }
    if (this.initPromise && this.ctx === ctx) return this.initPromise;
    this.initPromise = this._init(ctx, destination).catch((error) => {
      this.initPromise = null;
      this.destroy();
      this.failed = true;
      throw error;
    });
    return this.initPromise;
  }

  async _init(ctx, destination) {
    if (!ctx || !ctx.audioWorklet || typeof AudioWorkletNode === 'undefined') {
      throw new Error('AudioWorklet is unavailable');
    }
    this.ctx = ctx;
    this.destination = destination || ctx.destination;
    if (!this.lib) {
      this.lib = await import(this.config.vendorModuleUrl);
    }
    await ctx.audioWorklet.addModule(this.config.workletUrl);
    const soundfont = await this.preloadSoundfont();
    if (!soundfont) throw new Error('Soundfont did not load');

    const synth = new this.lib.WorkletSynthesizer(ctx);
    await synth.soundBankManager.addSoundBank(soundfont.slice(0), 'main');
    await synth.isReady;
    synth.connect(this.destination);

    const sequencer = new this.lib.Sequencer(synth);
    sequencer.loopCount = this.loop ? Infinity : 0;
    sequencer.playbackRate = this.tempo;
    sequencer.autoNextSong = false;

    this.synth = synth;
    this.sequencer = sequencer;
    this.ready = true;
    this._applyChannelMix();
    return true;
  }

  _connect(destination) {
    if (!this.synth || !destination) return;
    try {
      if (this.destination) this.synth.disconnect(this.destination);
    } catch {
      // Ignore a missing previous connection.
    }
    this.synth.connect(destination);
    this.destination = destination;
  }

  async playPlaylist(playlistId = this.config.defaultPlaylist) {
    const ids = playlistTrackIds(playlistId, this.config);
    if (!ids.length) throw new Error(`No MIDI tracks in playlist ${playlistId}`);
    return this.playTracks(ids);
  }

  async playTrack(trackId) {
    return this.playTracks([trackId]);
  }

  async playTracks(trackIds) {
    if (!this.ready || !this.sequencer) throw new Error('MIDI synthesizer is not ready');
    const ids = trackIds.filter((id) => trackById(id, this.config)?.midi);
    if (!ids.length) throw new Error('No MIDI files mapped for the requested tracks');

    const sameList =
      ids.length === this.currentTrackIds.length &&
      ids.every((id, i) => id === this.currentTrackIds[i]);
    this.wanted = true;

    if (!sameList || !this.sequencer.midiData) {
      const songs = [];
      for (const id of ids) {
        const track = trackById(id, this.config);
        const binary = await this.loadMidi(track.midi);
        songs.push({ binary: binary.slice(0), fileName: track.midi });
      }
      const loaded = waitForSongChange(this.sequencer);
      this.sequencer.loadNewSongList(songs);
      await loaded;
      this.currentTrackIds = ids.slice();
      this.pausedAt = 0;
    }

    this.sequencer.loopCount = this.loop ? Infinity : 0;
    this.sequencer.playbackRate = this.tempo;
    this._applyChannelMix();
    if (this.pausedAt > 0) this.sequencer.currentTime = this.pausedAt;
    this.sequencer.play();
    return true;
  }

  pause() {
    this.wanted = false;
    if (!this.sequencer) return;
    this.pausedAt = this.sequencer.currentTime || 0;
    this.sequencer.pause();
  }

  resume() {
    if (!this.sequencer || !this.currentTrackIds.length) return false;
    this.wanted = true;
    this.sequencer.play();
    return true;
  }

  stop() {
    this.wanted = false;
    this.pausedAt = 0;
    if (!this.sequencer) return;
    this.sequencer.pause();
    try {
      this.sequencer.currentTime = 0;
    } catch {
      // Ignore a seek before a song is loaded.
    }
    if (this.synth) this.synth.stopAll(true);
  }

  setLoop(loop) {
    this.loop = Boolean(loop);
    if (this.sequencer) this.sequencer.loopCount = this.loop ? Infinity : 0;
    return this.loop;
  }

  setTempo(rate) {
    const next = clamp(Number(rate) || 1, 0.25, 4);
    this.tempo = next;
    if (this.sequencer) this.sequencer.playbackRate = next;
    return this.tempo;
  }

  seek(seconds) {
    if (!this.sequencer) return 0;
    const duration = this.sequencer.duration || 0;
    const time = clamp(Number(seconds) || 0, 0, duration || Number.MAX_SAFE_INTEGER);
    this.sequencer.currentTime = time;
    this.pausedAt = time;
    return time;
  }

  setChannelVolume(channel, volume) {
    const index = channel | 0;
    if (index < 0 || index >= MIDI_CHANNEL_COUNT) return 0;
    this.channelGain[index] = clamp(Number(volume) || 0, 0, 1);
    this._applyChannelMix();
    return this.channelGain[index];
  }

  setChannelMuted(channel, muted) {
    const index = channel | 0;
    if (index < 0 || index >= MIDI_CHANNEL_COUNT) return false;
    this.channelMuted[index] = Boolean(muted);
    this._applyChannelMix();
    return this.channelMuted[index];
  }

  _applyChannelMix() {
    if (!this.synth || !this.synth.midiChannels) return;
    for (let i = 0; i < MIDI_CHANNEL_COUNT; i++) {
      const channel = this.synth.midiChannels[i];
      if (!channel) continue;
      channel.setSystemParameter('gain', this.channelGain[i]);
      channel.setSystemParameter('isMuted', this.channelMuted[i]);
    }
  }

  getState() {
    return {
      ready: this.ready,
      failed: this.failed,
      playing: Boolean(this.sequencer && !this.sequencer.paused),
      paused: Boolean(this.sequencer && this.sequencer.paused),
      currentTime: this.sequencer ? this.sequencer.currentTime : this.pausedAt,
      duration: this.sequencer ? this.sequencer.duration : 0,
      tempo: this.tempo,
      loop: this.loop,
      tracks: this.currentTrackIds.slice(),
      cachedMidi: [...this.midiCache.keys()],
    };
  }

  destroy() {
    this.wanted = false;
    if (this.sequencer) {
      try { this.sequencer.pause(); } catch {}
    }
    if (this.synth) {
      try { this.synth.stopAll(true); } catch {}
      try { this.synth.destroy(); } catch {}
    }
    this.sequencer = null;
    this.synth = null;
    this.ctx = null;
    this.destination = null;
    this.ready = false;
    this.failed = false;
    this.initPromise = null;
    this.currentTrackIds = [];
  }
}
