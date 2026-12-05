# Male voice generation lines
_Exported on 12/5/2026 at 08:40:19 EST from Grok Build (3.33.23)_

---

**User**

@tools/generate-radio-lines.mjs outputs a female voice. find four more male voice for this method and out a testline for each one "It's nice to meet you". You can use methods of altering the output to achieve these

---

**Grok Build**

Added Windows OneCore (`Windows.Media.SpeechSynthesis`) TTS support, voice-altering DSP controls (native `AudioPitch`, vocal-tract formant resampling, and per-voice radio EQ/drive), and **4 male voice presets** to `tools/generate-radio-lines.mjs` alongside the existing female default (`zira`).

### The 4 Male Voices

Windows on this machine has two distinct male TTS voice actors installed (`Microsoft David` and `Microsoft Mark` via OneCore). Combining both base voices with native `AudioPitch`, resampling-based formant shifting, speaking-rate compensation, and tailored cockpit radio EQ/overdrive produces four distinct male voices:

1. **`david`** — *Classic Crew Chief* (`Microsoft David`, `pitch=1.0`, `formant=1.0`, `speakingRate=1.15`, balanced warm radio EQ)
2. **`mark`** — *Crisp Race Engineer* (`Microsoft Mark`, `pitch=1.0`, `formant=1.0`, `speakingRate=1.15`, brighter mid-forward radio EQ)
3. **`gravel`** — *Deep Veteran Baritone* (`Microsoft David`, `pitch=0.78`, `formant=0.90`, `speakingRate=1.22`, lower highpass `250 Hz` + `420 Hz` chest boost + heavier overdrive `3.1`)
4. **`ace`** — *Young Energetic Tenor* (`Microsoft Mark`, `pitch=1.14`, `formant=1.06`, `speakingRate=1.16`, punchy `1950 Hz` upper-mid presence + snappier drive `2.3`)

### Generated Test Lines (`"It's nice to meet you"`)

All four 22050 Hz 16-bit mono radio WAVs have been generated in `public/assets/radio/voice-tests/`:

- `public/assets/radio/voice-tests/nice-to-meet-you-david.wav` (`1.173s`)
- `public/assets/radio/voice-tests/nice-to-meet-you-mark.wav` (`1.145s`)
- `public/assets/radio/voice-tests/nice-to-meet-you-gravel.wav` (`1.199s`)
- `public/assets/radio/voice-tests/nice-to-meet-you-ace.wav` (`1.088s`)

### Usage

```bash
# List all available voice presets
node tools/generate-radio-lines.mjs --list-presets

# Generate all radio lines with a male preset
node tools/generate-radio-lines.mjs --preset gravel

# Generate a single custom line with optional pitch/formant overrides
node tools/generate-radio-lines.mjs --preset mark --pitch 0.92 --formant 0.96 --text "It's nice to meet you" --name custom-test
```

---

**User**

generate these lines and add them to the game according to the conditions:

@Untitled-1 (1-74) 

Gravel = Truck
David = SUV
Mark = COmpact
Ace = Car

Match them to the type of vehicle they drive

---

**Grok Build**

Generated all 20 rival radio lines and wired them into the game with vehicle-type voice matching and all requested playback rules.

### 1. Generated Audio Assets (`public/assets/radio/`)
Added `RIVAL_RADIO_LINES` and `--rival` batch generation to `tools/generate-radio-lines.mjs` and generated all 20 WAV files:
- **Gravel (Truck — `truck`)**: `rival-gravel-passes-you.wav`, `rival-gravel-pass-them.wav`, `rival-gravel-you-hit-them.wav`, `rival-gravel-they-hit-you.wav`, `rival-gravel-forfeit.wav`
- **David (4-Door SUV — `suv_4dr` / `cherokee`)**: `rival-david-passes-you.wav`, `rival-david-pass-them.wav`, `rival-david-you-hit-them.wav`, `rival-david-they-hit-you.wav`, `rival-david-forfeit.wav`
- **Mark (2-Door Compact — `compact_2dr` / `suv`)**: `rival-mark-passes-you.wav`, `rival-mark-pass-them.wav`, `rival-mark-you-hit-them.wav`, `rival-mark-they-hit-you.wav`, `rival-mark-forfeit.wav`
- **Ace (Car — `cars` / `car`)**: `rival-ace-passes-you.wav`, `rival-ace-pass-them.wav`, `rival-ace-you-hit-them.wav`, `rival-ace-they-hit-you.wav`, `rival-ace-forfeit.wav`

### 2. Game Integration
- **Vehicle-to-voice matching (`public/src/audio.js`)**: `resolveRivalVoice()` maps each rival's chassis/body (`truck` → `gravel`, `suv_4dr`/`cherokee` → `david`, `compact_2dr`/`suv` → `mark`, `cars`/`car` → `ace`).
- **Priority & subordination (`public/src/audio.js`)**:
  - Rival lines never interrupt or queue behind any playing voice line (`radioSource`, `radioQueue`, or gap timeout).
  - Pit-girl radio (`queueRadioClips`) always takes priority and immediately stops/interrupts any currently playing rival line (and replaces rival subtitles).
- **Chance & cooldown (`public/src/audio.js`)**:
  - `triggerRivalRadio()` rolls a **50% chance** when triggered.
  - Once played, sets a **5-second global cooldown** across all characters for that trigger type (`passes_you`, `pass_them`, `you_hit_them`, `they_hit_you`, `forfeit`).
- **Event triggers**:
  - **Passes you / Pass them**: Tracked per-rival via `totalProgress` with hysteresis in `_updateRivalPassRadio()` (`public/src/audio.js`), running after pit-girl radio checks each frame.
  - **You hit them / They hit you**: `resolveRacerCollisions()` (`public/src/physics.js`) optionally emits `{ a, b, dmgA, dmgB }` events; `public/src/main.js` compares human vs. rival collision damage and fires `you_hit_them` when `rivalDmg > playerDmg` or `they_hit_you` when `playerDmg > rivalDmg`.
  - **They forfeit**: Detected in `updateRaceAudio()` (`public/src/audio.js`) when a rival transitions to `exploded && dnfReason === 'forfeit'`.

### Verification
- Verified syntax on `public/src/physics.js`, `public/src/audio.js`, `public/src/main.js`, and `tools/generate-radio-lines.mjs`.
- Verified isomorphic server import (`server/online-server.mjs`) and confirmed all 20 `rival-*.wav` files exist in `public/assets/radio/`.

---

**User**

fix merge conflicts in audio

---

**Grok Build**

Resolved all 4 merge conflicts in `public/src/audio.js`, preserving both the upstream radio portrait state (`radioActiveTarget`, `radioPortrait`, `radioPortraitHold`) and the rival radio state (`radioCurrentIsRival`, `rivalTriggerCooldowns`, `p1RivalPassState`, `p2RivalPassState`, `rivalForfeitAnnounced`, `{ isRival }`):

- Constructor initialization: kept both portrait tracking fields and rival radio tracking fields.
- `queueRadioClips()` muted/unloaded subtitle fallback: kept `{ isRival }`, `radioPortraitHold[key]`, and `return true`.
- `_playNextRadioClip()` empty-queue & `onended` cleanup: cleared both `this.radioActiveTarget = null` and `this.radioCurrentIsRival = false`.

Verified no conflict markers remain and `node --check public/src/audio.js` passes cleanly.

