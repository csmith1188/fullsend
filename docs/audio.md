# Music playback

Race music can play as MIDI through a shared SNES-inspired soundfont, or as the original MP3 files. Engine voices, radio, emitters, and sound effects are unchanged.

The default backend is MIDI. The MP3 player, `billy.mp3`, and `dirtshark.mp3` stay in the tree. If MIDI cannot start, playback falls back to MP3.

## Runtime

- Config: [`public/src/music-config.js`](https://github.com/csmith1188/fullsend/blob/main/public/src/music-config.js) (`MUSIC_CONFIG`, `resolveMusicBackend`)
- MIDI player: [`public/src/midi-music.js`](https://github.com/csmith1188/fullsend/blob/main/public/src/midi-music.js) (`MidiMusicPlayer`)
- Scene trigger and volume: [`public/src/audio.js`](https://github.com/csmith1188/fullsend/blob/main/public/src/audio.js) (`RetroAudioEngine._updateRaceBgm`, `_playBgm`, `_pauseBgm`)
- Library: `spessasynth_lib` `WorkletSynthesizer` + `Sequencer`, vendored by `node tools/vendor-spessasynth.mjs`

Race music still starts only while `mode === 'RACING'`, or while paused on the audio settings preview. Pause keeps the playhead. Leaving the race context rewinds it. The BGM slider still drives `bgmBus`.

One `WorkletSynthesizer` lives for the current `AudioContext`. The soundfont is preloaded; MIDI files load on demand and stay cached. Synthesis runs in the SpessaSynth AudioWorklet.

```mermaid
flowchart LR
  scene[Race / pause preview] --> trigger["_updateRaceBgm"]
  trigger --> flag{MUSIC_CONFIG.backend}
  flag -->|midi| midi[MidiMusicPlayer]
  flag -->|mp3| mp3[MP3 buffer source]
  midi -->|init or load fails| mp3
  midi --> bus[bgmBus]
  mp3 --> bus
```

## Assets

| File | Role |
| --- | --- |
| `public/assets/soundfonts/fullsend-snes.sf2` | Shared SF2 bank. Original synthesized SNES-style GM set from `tools/generate-snes-soundfont.mjs` |
| `public/assets/bgm/midi/BillEOG.mid` | Default race MIDI |
| `public/assets/bgm/midi/race.mid` | Original generated loop, kept |
| `public/assets/bgm/midi/dirtshark.mid` | Extra generated loop, kept |
| `public/assets/bgm/billy.mp3` | Original race MP3, still used as fallback |
| `public/assets/bgm/dirtshark.mp3` | Original unused MP3, kept |
| `public/vendor/spessasynth/` | Bundled library and `spessasynth_processor.min.js` |

Drop a different `.sf2` or `.sf3` in `public/assets/soundfonts/` and point `MUSIC_CONFIG.soundfontUrl` at it.

## Configuration

Edit `MUSIC_CONFIG` in `public/src/music-config.js`:

- `backend`: `'midi'` or `'mp3'`
- `fallbackToMp3`: keep MP3 playback if the synth, worklet, soundfont, or MIDI file fails
- `soundfontUrl`: shared bank
- `loop` / `tempo`: default loop and playback rate
- `tracks`: each id maps `midi` and `mp3` URLs under `public/`
- `playlists` and `scenes`: scene name → playlist → track ids
- `defaultPlaylist`: used when a scene has no mapping

On one device, `localStorage.fullsend.musicBackend` can override the flag with `'midi'` or `'mp3'`. `audio.setMusicBackend()` writes that key.

## Adding a song

1. Put the MIDI file in `public/assets/bgm/midi/`.
2. Keep or add an MP3 fallback in `public/assets/bgm/`.
3. Add a `tracks` entry with both URLs.
4. Add the id to a playlist, and map a scene if the trigger should change.
5. Run `node tools/test-midi-music.mjs`.

Regenerate the stock bank or MIDI loops with:

```bash
node tools/generate-snes-soundfont.mjs
node tools/generate-bgm-midi.mjs
npm install
```

`npm install` rebundles SpessaSynth through `postinstall`.

## Controls for later adaptive music

These do not change race logic yet. They are on `RetroAudioEngine` / `audio` in `main.js`:

- `playMusicTrack`, `playMusicPlaylist`, `play`, pause via `pauseMusic`, `resumeMusic`, `stopMusic`
- `setMusicLoop`, `setMusicTempo`, `seekMusic`
- `setMusicChannelVolume(channel, 0..1)`, `setMusicChannelMuted(channel, muted)`
- `getMusicState()`

Channel gain and mute use SpessaSynth channel system parameters, so a MIDI file cannot overwrite them.

## Browser notes

Playback still waits for the existing `audio.unlock()` gesture path. The worklet needs a secure context (`localhost` or HTTPS). If `AudioWorklet` is missing, MIDI init fails and MP3 fallback plays when enabled.

## Dialogue typing sound

NPC dialogue plays one short pulse-wave blip for each letter or digit as it is typed. Spaces and punctuation are silent, and finishing a page early skips its remaining blips. The sound uses the SFX bus, so the SFX slider and mute apply.

- `DialogueSession.update` in [`public/src/dialogue.js`](https://github.com/csmith1188/fullsend/blob/main/public/src/dialogue.js) returns the characters typed this frame.
- `typedLetterOffsets` picks the letters and spaces them out, so two letters in one slow frame still sound separately.
- `RetroAudioEngine.playDialogueLetter` in [`public/src/audio.js`](https://github.com/csmith1188/fullsend/blob/main/public/src/audio.js) sets the pitch, length and volume. The pitch varies slightly so fast text does not buzz.

## Pausing

`pauseRace` in `main.js` calls `RetroAudioEngine.pauseRaceSounds` in `audio.js`. Race sounds hold their position instead of stopping:

| Sound | While paused | On resume |
| --- | --- | --- |
| Map emitters, night crickets | Fade out, then freeze (`holdSource`, `playbackRate` 0) | Continue from the same point |
| Voicelines and subtitles | `pauseRadio` keeps the line, its offset and the queue | `resumeRadio` carries on mid-line |
| Engines and tires | Silent | Follow the car again |

`updateRaceAudio` releases everything on the first driving frame. An online race keeps running behind its menu, so its voiceline is dropped rather than resumed late. The reconnect overlay and hiding the browser tab hold the sounds the same way.

## Driver radio voices

Radio lines are WAV files in `public/assets/radio/`, made by `tools/generate-radio-lines.mjs` (Windows speech voices and a radio filter). Each driver has a profile in `VOICE_PRESETS`:

| Driver | Preset | Character |
| --- | --- | --- |
| Veronica "Viper" Lane | `viper` | Smooth, icy, unhurried; the cleanest radio |
| Miles "Shortcut" Cutter | `shortcut` | Quick and nasal; higher and faster when outsmarted |
| Rusty "Wrecker" Rutt | `wrecker` | Raspy and rowdy, heavy distortion |
| Mack "Ironclad" Steele | `ironclad` | Low, slow and steady |

Gravel, Mark and Ace use presets of their own names; Dusty uses `david`. `rasp` and `nasal` in a preset's `dsp` shape the tone. `delivery` on a line changes speed and pitch for that line only. After editing a profile, regenerate one driver:

```bash
node tools/generate-radio-lines.mjs --rival --banter --preset viper
```

`resolveRivalVoice` in `audio.js` maps a car to its driver through `VEHICLES[].driver`. Before a contest or tournament round, `preRaceBanterPool` offers Pit Girl and the drivers on that grid.

## Checks

```bash
node tools/test-audio-pause.mjs
node tools/test-npc-drivers.mjs
node tools/test-midi-music.mjs
```
