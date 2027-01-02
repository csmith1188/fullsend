// 16-Bit SNES/Genesis-inspired Web Audio synthesizer for Full Send.
// Synthesizes RPM-driven player engine audio, spatial/Doppler nearby car engines,
// race SFX (gear shifts, countdown, impact bangs/crashes, explosion), and 16-bit menu chimes.

import { SURFACE_TYPES } from './track-data.js';
import { VEHICLES, RACE_COUNTDOWN_SEC, PRE_RACE_BANTER_SEC, WEATHER_MODES, blendDaylight } from './config.js';
import { GridRevs, GRID_IDLE_RPM } from './grid-revs.js';
import { MANUAL_BOOST_WEAR_RATE, computeDriftWearRate } from './physics.js';
import { normalizeSoundEmitterDef, soundEmitterGain } from './sound-emitters.js';
import { resolveEngineSound, gameRpmToNorm, CLASSIC_MATCH_GAIN, MAX_SPEED_NORM } from './engine-synth.js';
import {
  MUSIC_BACKEND_STORAGE_KEY,
  MUSIC_CONFIG,
  playlistTrackIds,
  resolveMusicBackend,
  scenePlaylistId,
  trackById,
} from './music-config.js';
import { MidiMusicPlayer } from './midi-music.js';

const ENGINE_WORKLET_NAME = 'fullsend-engine';
const ENGINE_WORKLET_URL = new URL('./engine-worklet.js', import.meta.url);

const STORAGE_MUTE_KEY = 'fullsend_muted_v1';
const STORAGE_VOLUMES_KEY = 'fullsend_volumes_v1';
const BGM_TRACK_URL = 'assets/bgm/billy.mp3';
const BGM_VOLUME_SCALE = 0.4;
const MIDI_VOLUME_SCALE = 0.55;
const DEFAULT_VOLUMES = Object.freeze({
  bgm: 0.5,
  sfx: 1.0,
  radio: 1.0,
  engine: 1.0,
});
const MAX_NEARBY_VOICES = 3;
const MAX_HEAR_DIST = 195;
// Map sound emitters (sound-emitters.js): the loudest few play at once.
const MAX_EMITTER_VOICES = 6;
const EMITTER_BASE_GAIN = 0.55;
const SOUND_EMITTER_URL = 'assets/sounds/';
const NIGHT_CRICKET_URL = 'assets/sounds/night-crickets.wav';
// Soft bed under the engine. The loop itself is already a quiet outdoor mix.
const NIGHT_CRICKET_GAIN = 0.22;
// Headlights come on below this daylight (blendDaylight). Crickets swell from there to full night.
const NIGHT_CRICKET_HEADLIGHT_DAYLIGHT = 0.82;
// WebKit audio lifecycle regressions: bugs.webkit.org/show_bug.cgi?id=291892,
// 295518, 263627, and 273511.
const AUDIO_OPERATION_TIMEOUT_MS = 1800;
const AUDIO_CLOCK_STALL_MS = 1200;

/**
 * 0..1 cricket level for Cedar Valley. Plays only on a dry clear night, while
 * driving on the master map, once the clock lighting would turn headlights on.
 * A paused drive holds the loop instead (RetroAudioEngine.pauseRaceSounds).
 * `daylight` is daylightFactor (1 day, 0 night).
 */
export function nightCricketLevel({ sessionMode, mode, weather, daylight } = {}) {
  if (sessionMode !== 'WORLD') return 0;
  if (mode !== 'RACING') return 0;
  if ((weather || 'clear') !== 'clear') return 0;
  if (!Number.isFinite(daylight)) return 0;
  const lighting = blendDaylight(WEATHER_MODES.clear, daylight, 1);
  if (!lighting.headlights) return 0;
  const intoNight = (NIGHT_CRICKET_HEADLIGHT_DAYLIGHT - daylight) / 0.55;
  return Math.max(0, Math.min(1, intoNight));
}

export const RADIO_CLIP_IDS = [
  'racer-is-out',
  'final-lap',
  'full-send',
  'drive-home',
  'use-it-or-lose-it',
  'two-more-laps',
  'hold-it-together',
  'slow-it-down',
  'bring-it-in-to-the-pit',
  'get-aggressive',
  'give-em-hell',
  'watch-yourself',
  'falling-apart',
  'dont-break-it-yet',
  'get-to-the-pit',
  'topped-off',
  'get-back-out-there',
  'good-to-go',
  'got-turned-around',
  'turn-it-around-champ',
  'goin-the-wrong-way',
  'youve-been-overtaken',
  'youre-in-the-lead',
  'youre-dead-last',
  'you-need-to-shift-up',
  'you-need-to-shift-down',
  'something-fell-off',
  'fix-that-later',
  'doesnt-sound-good',
  'done-today',
  'not-gonna-go',
  'send-a-tow',
  'pack-it-up',
  // Rival radio lines (8 drivers x 5 triggers)
  'rival-gravel-passes-you',
  'rival-david-passes-you',
  'rival-mark-passes-you',
  'rival-ace-passes-you',
  'rival-gravel-pass-them',
  'rival-david-pass-them',
  'rival-mark-pass-them',
  'rival-ace-pass-them',
  'rival-gravel-you-hit-them',
  'rival-david-you-hit-them',
  'rival-mark-you-hit-them',
  'rival-ace-you-hit-them',
  'rival-gravel-they-hit-you',
  'rival-david-they-hit-you',
  'rival-mark-they-hit-you',
  'rival-ace-they-hit-you',
  'rival-gravel-forfeit',
  'rival-david-forfeit',
  'rival-mark-forfeit',
  'rival-ace-forfeit',
  'rival-viper-passes-you',
  'rival-viper-pass-them',
  'rival-viper-you-hit-them',
  'rival-viper-they-hit-you',
  'rival-viper-forfeit',
  'rival-shortcut-passes-you',
  'rival-shortcut-pass-them',
  'rival-shortcut-you-hit-them',
  'rival-shortcut-they-hit-you',
  'rival-shortcut-forfeit',
  'rival-wrecker-passes-you',
  'rival-wrecker-pass-them',
  'rival-wrecker-you-hit-them',
  'rival-wrecker-they-hit-you',
  'rival-wrecker-forfeit',
  'rival-ironclad-passes-you',
  'rival-ironclad-pass-them',
  'rival-ironclad-you-hit-them',
  'rival-ironclad-they-hit-you',
  'rival-ironclad-forfeit',
  // Pre-race banter (Contest & Tournament)
  'banter-pit-girl',
  'banter-gravel',
  'banter-david',
  'banter-mark',
  'banter-ace',
  'banter-viper',
  'banter-shortcut',
  'banter-wrecker',
  'banter-ironclad',
  // Lead-time callout: "You are about" + number + "second(s) ahead", then a follow-up
  'lead-you-are-about',
  'num-1',
  'num-2',
  'num-3',
  'num-4',
  'num-5',
  'num-6',
  'num-7',
  'num-8',
  'num-9',
  'num-10',
  'lead-second-ahead',
  'lead-seconds-ahead',
  'hold-them-off',
  'you-have-some-time',
  'bring-it-home',
];

export const RADIO_CLIP_TEXT = Object.freeze({
  'racer-is-out': 'Racer is out!',
  'final-lap': 'Final lap...',
  'full-send': 'Full send!',
  'drive-home': "Hit it like you don't have to drive home!",
  'use-it-or-lose-it': 'Use it or lose it.',
  'two-more-laps': 'Two more laps...',
  'hold-it-together': 'Hold it together!',
  'slow-it-down': 'Slow it down out there.',
  'bring-it-in-to-the-pit': 'Bring it in to the pit.',
  'get-aggressive': 'Get aggressive!',
  'give-em-hell': "Give 'em hell!",
  'watch-yourself': 'Watch yourself!',
  'falling-apart': "You're falling apart out there!",
  'dont-break-it-yet': "Don't break it, yet!",
  'get-to-the-pit': 'Get to the pit!',
  'topped-off': "You're topped off!",
  'get-back-out-there': 'Get back out there!',
  'good-to-go': "You're good to go!",
  'got-turned-around': 'You got turned around',
  'turn-it-around-champ': 'Turn it around, champ',
  'goin-the-wrong-way': "Goin' the wrong way",
  'youve-been-overtaken': "You've been overtaken",
  'youre-in-the-lead': "You're in the lead",
  'youre-dead-last': "You're dead last. Hurry up!",
  'you-need-to-shift-up': 'You need to shift up!',
  'you-need-to-shift-down': 'You need to shift down',
  'something-fell-off': 'Something fell off!',
  'fix-that-later': "I'm gonna have to fix that later.",
  'doesnt-sound-good': "That doesn't sound good.",
  'done-today': "Looks like we're done today",
  'not-gonna-go': "She's not gonna go any further",
  'send-a-tow': "We'll send in a tow for you.",
  'pack-it-up': "Pack it up. It's over.",
  // Rival radio subtitles
  'rival-gravel-passes-you': 'GRAVEL: Get outta my way!',
  'rival-david-passes-you': 'DUSTY: Eat my dust!',
  'rival-mark-passes-you': 'MARK: Better luck next time.',
  'rival-ace-passes-you': 'ACE: See ya never!',
  'rival-gravel-pass-them': "GRAVEL: I'm coming for ya!",
  'rival-david-pass-them': 'DUSTY: Get back here!',
  'rival-mark-pass-them': 'MARK: Ah dang!',
  'rival-ace-pass-them': 'ACE: Hmph!',
  'rival-gravel-you-hit-them': "GRAVEL: You'll pay for that!",
  'rival-david-you-hit-them': 'DUSTY: Watch it, pal!',
  'rival-mark-you-hit-them': 'MARK: Watch the sportsmanship!',
  'rival-ace-you-hit-them': 'ACE: I just had this wrapped!',
  'rival-gravel-they-hit-you': 'GRAVEL: See you in hell!',
  'rival-david-they-hit-you': 'DUSTY: Have fun fixing that!',
  'rival-mark-they-hit-you': 'MARK: Sorry about that!',
  'rival-ace-they-hit-you': 'ACE: Get off the road!',
  'rival-gravel-forfeit': 'GRAVEL: Goddammit!',
  'rival-david-forfeit': 'DUSTY: Not another one!',
  'rival-mark-forfeit': 'MARK: I did my best.',
  'rival-ace-forfeit': 'ACE: My beautiful car!',
  'rival-viper-passes-you': "VIPER: That's what a racing line looks like.",
  'rival-viper-pass-them': 'VIPER: Enjoy your little moment.',
  'rival-viper-you-hit-them': "VIPER: Don't scratch what you can't afford!",
  'rival-viper-they-hit-you': 'VIPER: Oops. Was that your line?',
  'rival-viper-forfeit': "VIPER: Somebody's going to pay for this.",
  'rival-shortcut-passes-you': 'SHORTCUT: Took the long way, huh?',
  'rival-shortcut-pass-them': 'SHORTCUT: Who showed you that line?!',
  'rival-shortcut-you-hit-them': 'SHORTCUT: Hey! Cheap shot!',
  'rival-shortcut-they-hit-you': 'SHORTCUT: No rule against that, right?',
  'rival-shortcut-forfeit': 'SHORTCUT: No fair!',
  'rival-wrecker-passes-you': "WRECKER: Enjoy the loser's bracket!",
  'rival-wrecker-pass-them': 'WRECKER: Get back here you little rat!',
  'rival-wrecker-you-hit-them': 'WRECKER: Hey! I needed that part!',
  'rival-wrecker-they-hit-you': "WRECKER: That's one for the scrap pile!",
  'rival-wrecker-forfeit': "WRECKER: Aw, she was just gettin' warmed up!",
  'rival-ironclad-passes-you': 'IRONCLAD: Move or get moved.',
  'rival-ironclad-pass-them': 'IRONCLAD: Temporary setback.',
  'rival-ironclad-you-hit-them': 'IRONCLAD: That was a mistake.',
  'rival-ironclad-they-hit-you': 'IRONCLAD: The big dogs are playing.',
  'rival-ironclad-forfeit': "IRONCLAD: This ain't surrender.",
  // Pre-race banter subtitles (Dusty uses the 'david' voice & portrait)
  'banter-pit-girl': "Let's show them what Team CVG can do.",
  'banter-gravel': 'GRAVEL: Just stay out of my way.',
  'banter-david': "DUSTY: I'll be happy just to make it in one piece.",
  'banter-mark': "MARK: Let's have fun out there.",
  'banter-ace': "ACE: You're gonna get smoked.",
  'banter-viper': 'VIPER: Try to look competitive, darling.',
  'banter-shortcut': 'SHORTCUT: You read the rules. I read the map.',
  'banter-wrecker': "WRECKER: Hope y'all brought spare parts!",
  'banter-ironclad': "IRONCLAD: I don't yield. Understand?",
  // Lead-time follow-ups (the spoken time itself is subtitled as one phrase)
  'hold-them-off': 'Hold them off!',
  'you-have-some-time': 'You have some time.',
  'bring-it-home': 'Bring it home!',
});

const MAX_SPOKEN_LEAD_SEC = 10;

const RIVAL_VOICES = ['gravel', 'david', 'mark', 'ace', 'viper', 'shortcut', 'wrecker', 'ironclad'];
/** VEHICLES driver ids whose clips and portrait use another name. */
const DRIVER_VOICE_ALIAS = Object.freeze({ dusty: 'david' });
/** Cars without a named driver (console and custom builds) speak by chassis. */
const RIVAL_VOICE_BY_CHASSIS_ID = Object.freeze({
  truck: 'gravel',       // FULL-SIZE TRUCK
  suv_4dr: 'david',      // 4-DOOR SUV
  compact_2dr: 'mark',   // 2-DOOR COMPACT
  cars: 'ace',           // CARS
});
const RIVAL_VOICE_BY_BODY = Object.freeze({
  truck: 'gravel',       // FULL-SIZE TRUCK
  cherokee: 'david',     // 4-DOOR SUV
  suv: 'mark',           // 2-DOOR COMPACT
  car: 'ace',            // CARS
  minivan: 'pit_girl',   // MOM'S MINIVAN
});
const RIVAL_TRIGGER_CLIP_SUFFIX = Object.freeze({
  passes_you: 'passes-you',
  pass_them: 'pass-them',
  you_hit_them: 'you-hit-them',
  they_hit_you: 'they-hit-you',
  forfeit: 'forfeit',
});
const RIVAL_PLAY_CHANCE = 0.5;
const RIVAL_GLOBAL_COOLDOWN_SEC = 5.0;
const RIVAL_PASS_HYSTERESIS = 0.0015;

function createRivalCooldowns() {
  return {
    passes_you: RIVAL_GLOBAL_COOLDOWN_SEC,
    pass_them: RIVAL_GLOBAL_COOLDOWN_SEC,
    you_hit_them: RIVAL_GLOBAL_COOLDOWN_SEC,
    they_hit_you: RIVAL_GLOBAL_COOLDOWN_SEC,
    forfeit: RIVAL_GLOBAL_COOLDOWN_SEC,
  };
}

function isHumanRacer(racer) {
  if (!racer) return false;
  return Boolean(
    racer.isHuman ||
    racer.isPlayer ||
    racer.isLocalPlayer ||
    racer.playerNum === 1 ||
    racer.playerNum === 2
  );
}

/** Voice of the driver named for this car in VEHICLES, or null. */
function resolveDriverVoice(racer) {
  for (const id of [racer.vehicleId, racer.templateId]) {
    const vehicle = id ? VEHICLES.find((v) => v.id === id) : null;
    if (vehicle && vehicle.driver) return DRIVER_VOICE_ALIAS[vehicle.driver] || vehicle.driver;
  }
  return null;
}

export function resolveRivalVoice(racer) {
  if (!racer) return RIVAL_VOICES[0];
  const driverVoice = resolveDriverVoice(racer);
  if (driverVoice) return driverVoice;
  const chassisId = racer.build?.chassisId || racer.spec?._build?.chassisId;
  if (chassisId && RIVAL_VOICE_BY_CHASSIS_ID[chassisId]) {
    return RIVAL_VOICE_BY_CHASSIS_ID[chassisId];
  }
  const body = racer.body || racer.spec?.body;
  if (body && RIVAL_VOICE_BY_BODY[body]) {
    return RIVAL_VOICE_BY_BODY[body];
  }
  return RIVAL_VOICES[0];
}

/** Pre-race banter that fits this grid: Pit Girl, plus each named driver who is racing. */
export function preRaceBanterPool(racers) {
  const pool = ['banter-pit-girl'];
  for (const racer of racers || []) {
    if (!racer || isHumanRacer(racer)) continue;
    const voice = resolveDriverVoice(racer);
    if (voice && !pool.includes(`banter-${voice}`)) pool.push(`banter-${voice}`);
  }
  return pool;
}

export function resolveRadioCharacter(clipId) {
  if (typeof clipId === 'string') {
    const match = /^(?:rival|banter)-([a-z]+)/.exec(clipId);
    if (match && RIVAL_VOICES.includes(match[1])) return match[1];
  }
  return 'pit_girl';
}

const RADIO_POOLS = {
  finalLapFollowup: ['full-send', 'drive-home', 'use-it-or-lose-it'],
  finishLowIntegrity: ['hold-it-together', 'slow-it-down', 'bring-it-in-to-the-pit'],
  finishHighIntegrity: ['get-aggressive', 'give-em-hell'],
  lowIntegrity: ['watch-yourself', 'falling-apart', 'dont-break-it-yet', 'get-to-the-pit'],
  pitTopped: ['topped-off', 'get-back-out-there', 'good-to-go'],
  wrongWay: ['got-turned-around', 'turn-it-around-champ', 'goin-the-wrong-way'],
  partBroken: ['something-fell-off', 'fix-that-later', 'doesnt-sound-good'],
  partDead: ['done-today', 'not-gonna-go', 'send-a-tow', 'pack-it-up'],
};

function createPlayerRadioState() {
  return {
    prevLap: null,
    prevRank: null,
    leadLap: 0, // latest lap started in 1st place
    leadPending: false, // waiting for 2nd place to start leadLap
    lowIntegrityCooldown: 10,
    pitToppedCooldown: 10,
    wrongWayCooldown: 10,
    loseFirstCooldown: 10,
    gainFirstCooldown: 10,
    lastPlaceCooldown: 10,
    shiftUpCooldown: 10,
    shiftDownCooldown: 10,
    redlineTimer: 0,
    lugTimer: 0,
  };
}

// Distinct harmonic/pitch multipliers so rival cars sound subtly different
const RIVAL_PITCH_MULTS = [1.0, 0.90, 1.07, 0.95, 1.13, 0.86];

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function createPulseWave(ctx, dutyCycle = 0.25, harmonics = 28) {
  const real = new Float32Array(harmonics + 1);
  const imag = new Float32Array(harmonics + 1);
  for (let n = 1; n <= harmonics; n++) {
    // Fourier series for pulse wave with given duty cycle
    real[n] = (2 / (n * Math.PI)) * Math.sin(n * Math.PI * dutyCycle);
    imag[n] = 0;
  }
  return ctx.createPeriodicWave(real, imag, { disableNormalization: false });
}

function createNoiseBuffer(ctx, durationSec = 1.0, stepSamples = 3) {
  // Stepped 16-bit-style LFSR-like white noise buffer
  const length = Math.max(1, Math.floor(ctx.sampleRate * durationSec));
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  let held = 0;
  for (let i = 0; i < length; i++) {
    if (i % stepSamples === 0) {
      held = Math.random() * 2 - 1;
    }
    data[i] = held;
  }
  return buffer;
}

class EngineVoice {
  constructor(ctx, destination, { isPlayer = false, waveform = 'sawtooth' } = {}) {
    this.ctx = ctx;
    this.isPlayer = isPlayer;
    this.active = false;

    // Output gain + stereo panner
    this.gain = ctx.createGain();
    this.gain.gain.value = 0;

    if (typeof ctx.createStereoPanner === 'function') {
      this.panner = ctx.createStereoPanner();
      this.panner.pan.value = 0;
      this.gain.connect(this.panner);
      this.panner.connect(destination);
    } else {
      this.panner = null;
      this.gain.connect(destination);
    }

    // 16-bit lowpass filter (warm SPC700-style timbre)
    this.filter = ctx.createBiquadFilter();
    this.filter.type = 'lowpass';
    this.filter.frequency.value = 420;
    this.filter.Q.value = isPlayer ? 2.2 : 1.3;
    this.filter.connect(this.gain);

    // Primary engine oscillator
    this.mainOsc = ctx.createOscillator();
    this.mainOsc.type = waveform;
    this.mainOsc.frequency.value = 55;

    this.mainMix = ctx.createGain();
    this.mainMix.gain.value = 0.62;
    this.mainOsc.connect(this.mainMix);
    this.mainMix.connect(this.filter);

    // Sub-harmonic growl oscillator (0.5x fundamental)
    this.subOsc = ctx.createOscillator();
    this.subOsc.type = 'triangle';
    this.subOsc.frequency.value = 27.5;

    this.subMix = ctx.createGain();
    this.subMix.gain.value = isPlayer ? 0.55 : 0.40;
    this.subOsc.connect(this.subMix);
    this.subMix.connect(this.filter);

    // YM2612-style FM grit modulator for 16-bit cylinder chug
    this.fmOsc = ctx.createOscillator();
    this.fmOsc.type = isPlayer ? 'square' : 'sine';
    this.fmOsc.frequency.value = 82.5;

    this.fmGain = ctx.createGain();
    this.fmGain.gain.value = 10;
    this.fmOsc.connect(this.fmGain);
    this.fmGain.connect(this.mainOsc.frequency);

    // Optional turbo/boost whine for player vehicles
    this.boostOsc = null;
    this.boostGain = null;
    if (isPlayer) {
      this.boostOsc = ctx.createOscillator();
      this.boostOsc.type = 'triangle';
      this.boostOsc.frequency.value = 240;

      this.boostGain = ctx.createGain();
      this.boostGain.gain.value = 0;
      this.boostOsc.connect(this.boostGain);
      this.boostGain.connect(this.filter);
    }

    const now = ctx.currentTime;
    this.mainOsc.start(now);
    this.subOsc.start(now);
    this.fmOsc.start(now);
    if (this.boostOsc) this.boostOsc.start(now);
  }

  update({
    rpm = 0.14,
    gear = 1,
    isBoosting = false,
    throttle = 0,
    volume = 0,
    pan = 0,
    doppler = 1.0,
    pitchMult = 1.0,
    distMuffle = 1.0,
  }, now) {
    const clampedRpm = clamp(rpm, 0.10, 1.08);
    const gearOffset = (clamp(gear, 1, 5) - 1) * 4.5;
    const baseFreq = clamp(
      (40 + Math.pow(clampedRpm, 1.28) * 145 + gearOffset) * pitchMult * doppler,
      26,
      520
    );

    const tc = 0.028;
    this.mainOsc.frequency.setTargetAtTime(baseFreq, now, tc);
    this.subOsc.frequency.setTargetAtTime(baseFreq * 0.5, now, tc);
    this.fmOsc.frequency.setTargetAtTime(baseFreq * (this.isPlayer ? 1.5 : 2.0), now, tc);

    // Stronger FM rasp at low-mid RPM, tighter whine near redline
    const fmDepth = baseFreq * (0.12 + (1 - clamp(clampedRpm, 0, 1)) * 0.11 + (isBoosting ? 0.07 : 0));
    this.fmGain.gain.setTargetAtTime(fmDepth, now, tc);

    // Filter opens with RPM, throttle load, and boost; muffles with distance
    const rawCutoff = 200 + clampedRpm * 1750 + (throttle > 0.1 ? 260 : 0) + (isBoosting ? 800 : 0);
    const cutoff = clamp(rawCutoff * distMuffle, 150, 3800);
    this.filter.frequency.setTargetAtTime(cutoff, now, 0.032);

    if (this.boostOsc && this.boostGain) {
      this.boostOsc.frequency.setTargetAtTime(baseFreq * 3.0 + 90, now, tc);
      this.boostGain.gain.setTargetAtTime(isBoosting ? 0.18 : 0, now, 0.04);
    }

    if (this.panner) {
      this.panner.pan.setTargetAtTime(clamp(pan, -1, 1), now, 0.035);
    }

    this.gain.gain.setTargetAtTime(Math.max(0, volume), now, 0.04);
    this.active = volume > 0.001;
  }

  silence(now, timeConst = 0.05) {
    this.gain.gain.setTargetAtTime(0, now, timeConst);
    if (this.boostGain) {
      this.boostGain.gain.setTargetAtTime(0, now, timeConst);
    }
    this.active = false;
  }
}

// Per-engine exhaust voice: an AudioWorkletNode running PulseEngineSynth (engine-synth.js,
// engine-worklet.js). Same update()/silence() contract as EngineVoice.
class PulseEngineVoice {
  constructor(ctx, destination, seed = 1) {
    this.ctx = ctx;
    this.active = false;
    this.profileKey = null;
    this.node = new AudioWorkletNode(ctx, ENGINE_WORKLET_NAME, {
      numberOfInputs: 0,
      numberOfOutputs: 1,
      outputChannelCount: [1],
      processorOptions: { seed },
    });
    this.params = {};
    for (const name of ['rpm', 'throttle', 'boost', 'speed', 'damage', 'pitch', 'muffle']) {
      this.params[name] = this.node.parameters.get(name);
    }
    this.gain = ctx.createGain();
    this.gain.gain.value = 0;
    this.node.connect(this.gain);
    if (typeof ctx.createStereoPanner === 'function') {
      this.panner = ctx.createStereoPanner();
      this.gain.connect(this.panner);
      this.panner.connect(destination);
    } else {
      this.panner = null;
      this.gain.connect(destination);
    }
  }

  setProfile(sound) {
    if (!sound || sound.key === this.profileKey) return;
    this.profileKey = sound.key;
    this.node.port.postMessage({ type: 'profile', profile: sound.profile });
  }

  update({
    rpm = 0.14,
    isBoosting = false,
    throttle = 0,
    volume = 0,
    pan = 0,
    doppler = 1.0,
    pitchMult = 1.0,
    distMuffle = 1.0,
    damage = 0,
    speed = 0,
  }, now) {
    const tc = 0.028;
    const p = this.params;
    p.rpm.setTargetAtTime(gameRpmToNorm(rpm), now, tc);
    p.throttle.setTargetAtTime(clamp(throttle, 0, 1), now, tc);
    p.boost.setValueAtTime(isBoosting ? 1 : 0, now);
    p.speed.setTargetAtTime(clamp(speed, 0, MAX_SPEED_NORM), now, 0.05);
    p.damage.setTargetAtTime(clamp(damage, 0, 1), now, 0.2);
    p.pitch.setTargetAtTime(clamp(pitchMult * doppler, 0.5, 2), now, tc);
    p.muffle.setTargetAtTime(clamp(distMuffle, 0.1, 1), now, 0.032);
    if (this.panner) this.panner.pan.setTargetAtTime(clamp(pan, -1, 1), now, 0.035);
    this.gain.gain.setTargetAtTime(Math.max(0, volume) * CLASSIC_MATCH_GAIN, now, 0.04);
    this.active = volume > 0.001;
  }

  silence(now, timeConst = 0.05) {
    this.gain.gain.setTargetAtTime(0, now, timeConst);
    this.active = false;
  }
}

// One car's engine sound: the original EngineVoice, or a PulseEngineVoice once the worklet has
// loaded, picked by resolveEngineSound from the car's part capabilities (opt_exhaust = original).
class EngineVoiceSlot {
  constructor(classic) {
    this.classic = classic;
    this.pulse = null;
    this.sound = null;
  }

  attachPulse(pulse) {
    this.pulse = pulse;
    if (this.sound) pulse.setProfile(this.sound);
  }

  setSound(sound) {
    this.sound = sound;
    if (this.pulse && sound && sound.voice === 'pulse') this.pulse.setProfile(sound);
  }

  update(opts, now) {
    const usePulse = Boolean(this.pulse && this.sound && this.sound.voice === 'pulse');
    const live = usePulse ? this.pulse : this.classic;
    const idle = usePulse ? this.classic : this.pulse;
    if (idle && idle.active) idle.silence(now, 0.03);
    live.update(opts, now);
  }

  silence(now, timeConst = 0.05) {
    this.classic.silence(now, timeConst);
    if (this.pulse) this.pulse.silence(now, timeConst);
  }
}

// Mixed engine sound for a racer, cached per capabilities object (rebuilt when a part breaks).
const engineSoundCache = new WeakMap();
function engineSoundFor(racer) {
  const caps = (racer && ((racer._partHooks && racer._partHooks.capabilities) || racer.capabilities)) || null;
  if (!caps) return resolveEngineSound(null);
  let sound = engineSoundCache.get(caps);
  if (!sound) {
    sound = resolveEngineSound(caps);
    engineSoundCache.set(caps, sound);
  }
  return sound;
}

// Rough running below 60 integrity, misfiring hardest near 0.
function engineDamageFor(racer) {
  const integrity = Number(racer && racer.integrity);
  if (!Number.isFinite(integrity)) return 0;
  return clamp((60 - integrity) / 60, 0, 1);
}

// Road speed over the build's rated top speed: past 1 under boost, where rpm sits at redline.
function engineSpeedFor(racer) {
  const top = Number(racer && racer.spec && racer.spec.topSpeed);
  const v = Math.hypot(Number(racer && racer.vx) || 0, Number(racer && racer.vy) || 0);
  return top > 0 ? v / top : 0;
}

class SurfaceVoice {
  constructor(ctx, destination, noiseBuffer, pulse25) {
    this.ctx = ctx;
    this.noiseBuffer = noiseBuffer;
    this.rockTimer = 0;

    // Shared stereo panner for this player's tires/surface
    if (typeof ctx.createStereoPanner === 'function') {
      this.panner = ctx.createStereoPanner();
      this.panner.pan.value = 0;
      this.panner.connect(destination);
      this.outNode = this.panner;
    } else {
      this.panner = null;
      this.outNode = destination;
    }

    // 1. Continuous terrain texture layer (dirt / rock / grass / offroad)
    this.terrainNoise = ctx.createBufferSource();
    this.terrainNoise.buffer = noiseBuffer;
    this.terrainNoise.loop = true;

    this.terrainFilter = ctx.createBiquadFilter();
    this.terrainFilter.type = 'bandpass';
    this.terrainFilter.frequency.value = 500;
    this.terrainFilter.Q.value = 1.1;

    this.terrainGain = ctx.createGain();
    this.terrainGain.gain.value = 0;

    this.terrainNoise.connect(this.terrainFilter);
    this.terrainFilter.connect(this.terrainGain);
    this.terrainGain.connect(this.outNode);

    // 2. Drift / skid noise layer (asphalt hiss, dirt/rock gravel spray, grass slide)
    this.skidNoise = ctx.createBufferSource();
    this.skidNoise.buffer = noiseBuffer;
    this.skidNoise.loop = true;

    this.skidFilter = ctx.createBiquadFilter();
    this.skidFilter.type = 'bandpass';
    this.skidFilter.frequency.value = 1800;
    this.skidFilter.Q.value = 2.5;

    this.skidNoiseGain = ctx.createGain();
    this.skidNoiseGain.gain.value = 0;

    this.skidNoise.connect(this.skidFilter);
    this.skidFilter.connect(this.skidNoiseGain);
    this.skidNoiseGain.connect(this.outNode);

    // 3. 16-bit asphalt tire screech oscillator with retro vibrato warble
    this.screechOsc = ctx.createOscillator();
    if (pulse25) this.screechOsc.setPeriodicWave(pulse25);
    else this.screechOsc.type = 'square';
    this.screechOsc.frequency.value = 880;

    this.screechLfo = ctx.createOscillator();
    this.screechLfo.type = 'triangle';
    this.screechLfo.frequency.value = 26;

    this.screechLfoGain = ctx.createGain();
    this.screechLfoGain.gain.value = 24;
    this.screechLfo.connect(this.screechLfoGain);
    this.screechLfoGain.connect(this.screechOsc.frequency);

    this.screechFilter = ctx.createBiquadFilter();
    this.screechFilter.type = 'bandpass';
    this.screechFilter.frequency.value = 1350;
    this.screechFilter.Q.value = 1.8;

    this.screechGain = ctx.createGain();
    this.screechGain.gain.value = 0;

    this.screechOsc.connect(this.screechFilter);
    this.screechFilter.connect(this.screechGain);
    this.screechGain.connect(this.outNode);

    const now = ctx.currentTime;
    this.terrainNoise.start(now);
    this.skidNoise.start(now);
    this.screechOsc.start(now);
    this.screechLfo.start(now);
  }

  _triggerRockClatter(now, intensity, isHeavyRock) {
    // Short 16-bit pebble / rock impact knock
    const dur = isHeavyRock ? 0.036 : 0.024;
    const baseFreq = isHeavyRock
      ? 115 + Math.random() * 135
      : 210 + Math.random() * 190;

    const osc = this.ctx.createOscillator();
    osc.type = isHeavyRock ? 'triangle' : 'square';
    osc.frequency.setValueAtTime(baseFreq, now);
    osc.frequency.exponentialRampToValueAtTime(Math.max(45, baseFreq * 0.52), now + dur);

    const oscGain = this.ctx.createGain();
    const vol = clamp(intensity * (isHeavyRock ? 0.15 : 0.065), 0.01, 0.18);
    oscGain.gain.setValueAtTime(0.0001, now);
    oscGain.gain.linearRampToValueAtTime(vol, now + 0.003);
    oscGain.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    osc.connect(oscGain);
    oscGain.connect(this.outNode);
    osc.start(now);
    osc.stop(now + dur + 0.01);

    // Crisp stepped-noise gravel snap
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(isHeavyRock ? (950 + Math.random() * 650) : (1300 + Math.random() * 700), now);
    filter.Q.value = 2.2;

    const nGain = this.ctx.createGain();
    const nVol = clamp(intensity * (isHeavyRock ? 0.13 : 0.07), 0.01, 0.16);
    nGain.gain.setValueAtTime(0.0001, now);
    nGain.gain.linearRampToValueAtTime(nVol, now + 0.002);
    nGain.gain.exponentialRampToValueAtTime(0.0001, now + dur * 0.9);

    src.connect(filter);
    filter.connect(nGain);
    nGain.connect(this.outNode);
    src.start(now, Math.random() * 0.6, dur + 0.01);
  }

  update(racer, pan, dt, now) {
    if (!racer || racer.exploded || racer.airborne || racer.speed < 12.5) {
      this.silence(now, 0.045);
      return;
    }

    if (this.panner) {
      this.panner.pan.setTargetAtTime(clamp(pan, -1, 1), now, 0.035);
    }

    const speed = racer.speed || 0;
    const speedNorm = clamp((speed - 12.5) / 180, 0, 1);
    const surf = racer.surface;

    // Lateral slip speed perpendicular to car heading
    const rx = -Math.sin(racer.heading || 0);
    const ry = Math.cos(racer.heading || 0);
    const latSpeed = Math.abs((racer.vx || 0) * rx + (racer.vy || 0) * ry);

    const driftThreshold = racer.wasDrifting ? 14 : 22;
    const speedGate = clamp((speed - 34) / 53, 0, 1);
    const rawSlip = clamp((latSpeed - driftThreshold) / 53, 0, 1);
    const slip = rawSlip * speedGate;

    // --- Terrain texture (DIRT, ROCKS, GRASS, OFFROAD) ---
    let terrainVol = 0;
    let terrainFreq = 500;
    let terrainQ = 1.1;
    let terrainRate = 0.8 + speedNorm * 0.6;

    if (surf === SURFACE_TYPES.DIRT) {
      terrainVol = speedNorm * 0.17;
      terrainFreq = 420 + speedNorm * 380;
      terrainQ = 1.1;
      terrainRate = 0.72 + speedNorm * 0.65;
    } else if (surf === SURFACE_TYPES.DIRT_TRACK) {
      terrainVol = speedNorm * 0.13;
      terrainFreq = 360 + speedNorm * 320;
      terrainQ = 1.0;
      terrainRate = 0.70 + speedNorm * 0.58;
    } else if (surf === SURFACE_TYPES.OFFROAD) {
      terrainVol = speedNorm * 0.20;
      terrainFreq = 340 + speedNorm * 320;
      terrainQ = 1.25;
      terrainRate = 0.64 + speedNorm * 0.60;
    } else if (surf === SURFACE_TYPES.ROCKS) {
      terrainVol = speedNorm * 0.21;
      terrainFreq = 640 + speedNorm * 480;
      terrainQ = 1.65;
      terrainRate = 0.78 + speedNorm * 0.72;
    } else if (surf === SURFACE_TYPES.GRASS) {
      terrainVol = speedNorm * 0.14;
      terrainFreq = 1420 + speedNorm * 920;
      terrainQ = 0.82;
      terrainRate = 0.96 + speedNorm * 0.65;
    } else if (surf === SURFACE_TYPES.MUD) {
      terrainVol = speedNorm * 0.19;
      terrainFreq = 260 + speedNorm * 220;
      terrainQ = 1.9;
      terrainRate = 0.52 + speedNorm * 0.45;
    } else if (surf === SURFACE_TYPES.WATER) {
      terrainVol = speedNorm * 0.22;
      terrainFreq = 460 + speedNorm * 360;
      terrainQ = 1.35;
      terrainRate = 0.68 + speedNorm * 0.55;
    }

    this.terrainFilter.frequency.setTargetAtTime(terrainFreq, now, 0.04);
    this.terrainFilter.Q.setTargetAtTime(terrainQ, now, 0.04);
    this.terrainNoise.playbackRate.setTargetAtTime(terrainRate, now, 0.05);
    this.terrainGain.gain.setTargetAtTime(terrainVol, now, 0.045);

    // --- Procedural 16-bit rock clatter / gravel ticks ---
    this.rockTimer -= dt;
    if (surf === SURFACE_TYPES.ROCKS && speedNorm > 0.08 && this.rockTimer <= 0) {
      this._triggerRockClatter(now, 0.4 + speedNorm * 0.6 + slip * 0.35, true);
      const rate = 5.5 + speedNorm * 9.5 + slip * 4;
      this.rockTimer = (1 / rate) * (0.65 + Math.random() * 0.7);
    } else if (
      (surf === SURFACE_TYPES.DIRT || surf === SURFACE_TYPES.OFFROAD) &&
      (slip > 0.22 || (surf === SURFACE_TYPES.OFFROAD && speedNorm > 0.35)) &&
      this.rockTimer <= 0
    ) {
      this._triggerRockClatter(now, 0.35 + slip * 0.65, false);
      const rate = 4.5 + slip * 9.0 + speedNorm * 3.0;
      this.rockTimer = (1 / rate) * (0.7 + Math.random() * 0.6);
    }

    // --- Drift / Tire Skid (asphalt screech vs loose-surface slide) ---
    const isLooseSurface =
      surf === SURFACE_TYPES.DIRT ||
      surf === SURFACE_TYPES.DIRT_TRACK ||
      surf === SURFACE_TYPES.ROCKS ||
      surf === SURFACE_TYPES.OFFROAD ||
      surf === SURFACE_TYPES.GRASS ||
      surf === SURFACE_TYPES.MUD ||
      surf === SURFACE_TYPES.WATER;

    if (slip > 0.02) {
      if (!isLooseSurface) {
        // Classic 16-bit asphalt tire screech + filtered rubber hiss
        const screechFreq = 760 + slip * 310 + speedNorm * 115;
        this.screechOsc.frequency.setTargetAtTime(screechFreq, now, 0.03);
        this.screechFilter.frequency.setTargetAtTime(screechFreq * 1.35, now, 0.035);
        this.screechGain.gain.setTargetAtTime(slip * 0.095, now, 0.035);

        this.skidFilter.frequency.setTargetAtTime(1850 + slip * 480, now, 0.035);
        this.skidFilter.Q.setTargetAtTime(3.6, now, 0.04);
        this.skidNoise.playbackRate.setTargetAtTime(1.1 + slip * 0.4, now, 0.04);
        this.skidNoiseGain.gain.setTargetAtTime(slip * 0.095, now, 0.035);
      } else if (surf === SURFACE_TYPES.GRASS) {
        // Slippery grass turf slide swish
        this.screechGain.gain.setTargetAtTime(0, now, 0.03);
        this.skidFilter.frequency.setTargetAtTime(2050 + slip * 600, now, 0.035);
        this.skidFilter.Q.setTargetAtTime(1.05, now, 0.04);
        this.skidNoise.playbackRate.setTargetAtTime(1.15 + slip * 0.45, now, 0.04);
        this.skidNoiseGain.gain.setTargetAtTime(slip * 0.16, now, 0.035);
      } else if (surf === SURFACE_TYPES.MUD || surf === SURFACE_TYPES.WATER) {
        // Thick wet mud squelch/slush slide
        this.screechGain.gain.setTargetAtTime(0, now, 0.03);
        this.skidFilter.frequency.setTargetAtTime(420 + slip * 280, now, 0.035);
        this.skidFilter.Q.setTargetAtTime(2.2, now, 0.04);
        this.skidNoise.playbackRate.setTargetAtTime(0.62 + slip * 0.35, now, 0.04);
        this.skidNoiseGain.gain.setTargetAtTime(slip * 0.22, now, 0.035);
      } else {
        // Heavy dirt / rock / offroad gravel slide scrape
        this.screechGain.gain.setTargetAtTime(0, now, 0.03);
        this.skidFilter.frequency.setTargetAtTime(860 + slip * 460, now, 0.035);
        this.skidFilter.Q.setTargetAtTime(1.45, now, 0.04);
        this.skidNoise.playbackRate.setTargetAtTime(0.95 + slip * 0.55, now, 0.04);
        this.skidNoiseGain.gain.setTargetAtTime(slip * 0.21, now, 0.035);
      }
    } else {
      this.screechGain.gain.setTargetAtTime(0, now, 0.04);
      this.skidNoiseGain.gain.setTargetAtTime(0, now, 0.04);
    }
  }

  silence(now, timeConst = 0.05) {
    this.terrainGain.gain.setTargetAtTime(0, now, timeConst);
    this.skidNoiseGain.gain.setTargetAtTime(0, now, timeConst);
    this.screechGain.gain.setTargetAtTime(0, now, timeConst);
  }
}

/** Freeze a looping or one-shot source at its current position, after a short fade. */
function holdSource(voice, now, timeConst) {
  if (voice.held) return;
  voice.held = true;
  voice.gain.gain.setTargetAtTime(0, now, timeConst);
  voice.src.playbackRate.setValueAtTime(0, now + timeConst * 5);
}

/** Continue a held source from where it stopped. The caller sets its gain again. */
function releaseSource(voice, now) {
  if (!voice.held) return;
  voice.held = false;
  voice.src.playbackRate.cancelScheduledValues(now);
  voice.src.playbackRate.setValueAtTime(1, now);
}

export class RetroAudioEngine {
  constructor() {
    this.ctx = null;
    this.masterGain = null;
    this.engineBus = null;
    this.sfxBus = null;
    this.radioBus = null;
    this.bgmBus = null;
    this.dacFilter = null;
    this.compressor = null;
    this.pulse25 = null;
    this.pulse12 = null;
    this.noiseBuffer = null;

    this.p1Voice = null;
    this.p2Voice = null;
    this.p1Surface = null;
    this.p2Surface = null;
    this.nearbyVoices = [];
    this.emitterBuffers = new Map(); // sound file -> AudioBuffer, or null if it failed to load
    this.emitterLoads = new Set();
    this.emitterVoices = new Map(); // emitter index -> { src, gain, panner, buffer }
    this.emitterDefsSource = null;
    this.emitterDefs = [];
    this.cricketBuffer = null;
    this.cricketLoad = null;
    this.cricketVoice = null;

    this.muted = false;
    this.settingsPersistence = null;
    this.settingsSaveTimer = null;
    try {
      this.muted = localStorage.getItem(STORAGE_MUTE_KEY) === '1';
    } catch {
      this.muted = false;
    }

    this.volumes = this._loadVolumes();
    this.bgmBuffer = null;
    this.bgmLoadPromise = null;
    this.bgmSource = null;
    this.bgmOffset = 0;
    this.bgmStartedAt = 0;
    this.bgmWanted = false;
    this.audioPreviewActive = false;
    this.musicBackend = resolveMusicBackend();
    this.midiMusic = this.musicBackend === 'midi' ? new MidiMusicPlayer(MUSIC_CONFIG) : null;
    this.midiFailed = false;
    this.midiPlayPromise = null;
    this.mp3FallbackActive = false;
    this.currentMusicScene = 'race';
    if (this.midiMusic) this.midiMusic.preloadSoundfont().catch((error) => {
      console.warn('[Audio] MIDI soundfont preload failed:', error);
    });

    this.lastMoveSoundAt = 0;
    this.p1PrevGear = 1;
    this.p2PrevGear = 1;
    this.p1WasExploded = false;
    this.p2WasExploded = false;
    this.p1PrevIntegrity = null;
    this.p2PrevIntegrity = null;
    this.p1ImpactCooldown = 0;
    this.p2ImpactCooldown = 0;
    this.p1Radio = createPlayerRadioState();
    this.p2Radio = createPlayerRadioState();
    this.radioBuffers = new Map();
    this.radioPreloadStarted = false;
    this.radioQueue = [];
    this.radioSource = null;
    this.radioGapTimeout = null;
    this.radioPaused = false;
    this.radioActiveTarget = null;
    this.radioPortrait = {
      p1: 0,
      p2: 0,
    };
    this.radioPortraitChar = {
      p1: 'pit_girl',
      p2: 'pit_girl',
    };
    this.radioPortraitNextChar = {
      p1: null,
      p2: null,
    };
    this.radioPortraitHold = {
      p1: 0,
      p2: 0,
    };
    this.radioCurrentIsRival = false;
    this.rivalTriggerCooldowns = createRivalCooldowns();
    this.p1RivalPassState = new Map();
    this.p2RivalPassState = new Map();
    this.rivalForfeitAnnounced = new Set();
    this.radioSubtitles = {
      p1: null,
      p2: null,
    };
    this.lastPickedByPool = new Map();
    this.lastCountdownStep = null;
    this.preRaceBanterPlayed = false;
    this.p1RevHold = 0.14;
    this.p2RevHold = 0.14;
    this.gridRevs = new GridRevs();
    this.pageHidden = typeof document !== 'undefined' ? document.hidden : false;
    this.recoveryPromise = null;
    this.lastAudioClock = null;
    this.lastAudioClockProgressAt = 0;
    this.lastHealthCheckAt = 0;
    this.lastRecoveryAttemptAt = 0;
    this.radioCurrentItem = null;
    this.radioStartedAt = 0;
    this._installLifecycleHandlers();
  }

  _installLifecycleHandlers() {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    const recoverWhenVisible = (reason) => {
      this.pageHidden = document.hidden;
      if (this.pageHidden) {
        this.pauseRaceSounds(0.02);
        this._pauseBgm(false);
        return;
      }
      this._requestAudioRecovery(reason);
    };
    document.addEventListener('visibilitychange', () => recoverWhenVisible('visibilitychange'));
    window.addEventListener('pageshow', () => recoverWhenVisible('pageshow'));
    window.addEventListener('focus', () => recoverWhenVisible('focus'));
    const recoverFromInteraction = () => {
      if (!document.hidden) this.unlock();
    };
    document.addEventListener('pointerdown', recoverFromInteraction, { passive: true });
    document.addEventListener('touchend', recoverFromInteraction, { passive: true });
    document.addEventListener('keydown', recoverFromInteraction);

    const audioSession = typeof navigator !== 'undefined' && navigator.audioSession;
    if (audioSession && 'type' in audioSession) {
      try {
        audioSession.type = 'playback';
        console.info('[Audio] Audio Session API playback mode enabled');
      } catch (error) {
        console.warn('[Audio] Unable to set Audio Session API playback mode:', error);
      }
    }
  }

  _withAudioTimeout(operation, label) {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error(`${label} timed out`)), AUDIO_OPERATION_TIMEOUT_MS);
      Promise.resolve(operation).then(
        (value) => {
          clearTimeout(timeout);
          resolve(value);
        },
        (error) => {
          clearTimeout(timeout);
          reject(error);
        }
      );
    });
  }

  _isAudioClockStalled() {
    if (!this.ctx || this.ctx.state !== 'running' || this.pageHidden) return false;
    const now = performance.now();
    const audioTime = this.ctx.currentTime;
    if (this.lastAudioClock === null || audioTime > this.lastAudioClock + 0.001) {
      this.lastAudioClock = audioTime;
      this.lastAudioClockProgressAt = now;
      return false;
    }
    return now - this.lastAudioClockProgressAt >= AUDIO_CLOCK_STALL_MS;
  }

  _requestAudioRecovery(reason, { forceRecreate = false, forceRecovery = false, userGesture = false } = {}) {
    if (this.recoveryPromise) {
      if (forceRecreate || forceRecovery) {
        return this.recoveryPromise.then(() => (
          this._requestAudioRecovery(reason, { forceRecreate, forceRecovery, userGesture })
        ));
      }
      return this.recoveryPromise;
    }
    if (!this.ctx && !forceRecreate) return Promise.resolve(false);
    if (!forceRecreate && !forceRecovery && !this._isAudioClockStalled() && this.ctx.state === 'running') {
      return Promise.resolve(true);
    }
    if (!userGesture && !forceRecreate && performance.now() - this.lastRecoveryAttemptAt < 2500) {
      return Promise.resolve(false);
    }

    this.lastRecoveryAttemptAt = performance.now();
    this.recoveryPromise = this._recoverAudio(reason, forceRecreate)
      .catch((error) => {
        console.error(`[Audio] Recovery failed (${reason}):`, error);
        return false;
      })
      .finally(() => {
        this.recoveryPromise = null;
      });
    return this.recoveryPromise;
  }

  async _recoverAudio(reason, forceRecreate) {
    const ctx = this.ctx;
    console.info(`[Audio] Recovery requested (${reason}); state=${ctx ? ctx.state : 'uninitialized'}`);
    if (!forceRecreate && ctx && ctx.state !== 'closed') {
      try {
        const clockStalled = this._isAudioClockStalled();
        if (clockStalled || ctx.state === 'running') {
          await this._withAudioTimeout(ctx.suspend(), 'AudioContext.suspend');
        }
        await this._withAudioTimeout(ctx.resume(), 'AudioContext.resume');
        await new Promise((resolve) => setTimeout(resolve, 120));
        if (ctx.state === 'running' && !this._isAudioClockStalled()) {
          this._syncBgmVolume();
          this._playBgm();
          this._playNextRadioClip();
          console.info(`[Audio] Recovery succeeded (${reason}); state=${ctx.state}`);
          return true;
        }
        await this._withAudioTimeout(ctx.suspend(), 'AudioContext.suspend');
        await this._withAudioTimeout(ctx.resume(), 'AudioContext.resume after suspend');
        await new Promise((resolve) => setTimeout(resolve, 120));
        if (ctx.state === 'running' && !this._isAudioClockStalled()) {
          this._syncBgmVolume();
          this._playBgm();
          this._playNextRadioClip();
          console.info(`[Audio] Suspend/resume recovery succeeded (${reason})`);
          return true;
        }
        throw new Error(`Audio clock did not advance after recovery; state=${ctx.state}`);
      } catch (error) {
        console.warn(`[Audio] Resume recovery failed (${reason}):`, error);
      }
    }

    await this._recreateAudioGraph(reason);
    return Boolean(this.ctx && this.ctx.state === 'running');
  }

  async _recreateAudioGraph(reason) {
    const oldContext = this.ctx;
    if (this.bgmSource || (this.midiMusic && this.midiMusic.ready)) this._pauseBgm(false);
    this._destroyMidiMusic();
    this.midiFailed = false;
    this.mp3FallbackActive = false;
    if (this.radioSource && this.radioCurrentItem) {
      const currentItem = { ...this.radioCurrentItem };
      if (oldContext && this.radioStartedAt) {
        currentItem.offset =
          (currentItem.offset || 0) + Math.max(0, oldContext.currentTime - this.radioStartedAt);
      }
      this.radioQueue.unshift(currentItem);
    }
    if (this.radioGapTimeout !== null) {
      clearTimeout(this.radioGapTimeout);
      this.radioGapTimeout = null;
    }
    if (this.radioSource) {
      this.radioSource.onended = null;
      try { this.radioSource.stop(); } catch {}
      this.radioSource = null;
    }
    this.radioCurrentItem = null;
    this._clearAudioGraphReferences();
    if (oldContext && oldContext.state !== 'closed') {
      try {
        await this._withAudioTimeout(oldContext.close(), 'AudioContext.close');
      } catch (error) {
        console.warn(`[Audio] Closing previous context failed (${reason}):`, error);
      }
    }

    if (!this._createAudioContext()) {
      throw new Error('AudioContext recreation is unavailable');
    }
    this._createAudioGraph();
    this.lastAudioClock = null;
    this.lastAudioClockProgressAt = performance.now();
    this._ensureBgmBuffer();
    this._preloadMidiMusic();
    this._preloadRadioClips();
    if (this.ctx.state !== 'running') {
      await this._withAudioTimeout(this.ctx.resume(), 'AudioContext.resume after recreation');
    }
    const recreatedContext = this.ctx;
    const timeBeforeResume = recreatedContext.currentTime;
    await new Promise((resolve) => setTimeout(resolve, 150));
    if (recreatedContext.state !== 'running' || recreatedContext.currentTime <= timeBeforeResume) {
      throw new Error(`Recreated AudioContext did not advance; state=${recreatedContext.state}`);
    }
    this._syncBgmVolume();
    this._playBgm();
    this._playNextRadioClip();
    console.info(`[Audio] Audio graph recreated (${reason}); state=${this.ctx.state}`);
  }

  _createAudioContext() {
    if (typeof window === 'undefined') return false;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) {
      console.warn('[Audio] Web Audio API is unavailable');
      return false;
    }
    try {
      this.ctx = new AudioCtx();
      const context = this.ctx;
      context.addEventListener('statechange', () => {
        console.info(`[Audio] AudioContext state: ${context.state}`);
        if (context === this.ctx && context.state !== 'running' && !this.pageHidden) {
          this._requestAudioRecovery(`AudioContext state ${context.state}`);
        }
      });
      this.lastAudioClock = null;
      this.lastAudioClockProgressAt = performance.now();
      return true;
    } catch (error) {
      console.error('[Audio] Unable to create AudioContext:', error);
      this.ctx = null;
      return false;
    }
  }

  _clearAudioGraphReferences() {
    this.masterGain = null;
    this.engineBus = null;
    this.sfxBus = null;
    this.radioBus = null;
    this.bgmBus = null;
    this.dacFilter = null;
    this.compressor = null;
    this.pulse25 = null;
    this.pulse12 = null;
    this.noiseBuffer = null;
    this.p1Voice = null;
    this.p2Voice = null;
    this.p1Surface = null;
    this.p2Surface = null;
    this.nearbyVoices = [];
    this.emitterVoices = new Map();
    this.bgmSource = null;
    this.bgmLoadPromise = null;
    this.midiPlayPromise = null;
    this.radioSource = null;
    this.radioPreloadStarted = false;
  }

  _createAudioGraph() {
    this.compressor = this.ctx.createDynamicsCompressor();
    this.compressor.threshold.value = -14;
    this.compressor.knee.value = 12;
    this.compressor.ratio.value = 4;
    this.compressor.attack.value = 0.005;
    this.compressor.release.value = 0.12;

    this.dacFilter = this.ctx.createBiquadFilter();
    this.dacFilter.type = 'lowpass';
    this.dacFilter.frequency.value = 7200;
    this.dacFilter.Q.value = 0.7;

    this.masterGain = this.ctx.createGain();
    this.masterGain.gain.value = this.muted ? 0 : 0.42;
    this.engineBus = this.ctx.createGain();
    this.engineBus.gain.value = this.volumes.engine;
    this.engineBus.connect(this.masterGain);
    this.sfxBus = this.ctx.createGain();
    this.sfxBus.gain.value = this.volumes.sfx;
    this.sfxBus.connect(this.masterGain);
    this.radioBus = this.ctx.createGain();
    this.radioBus.gain.value = this.volumes.radio;
    this.radioBus.connect(this.masterGain);
    this.bgmBus = this.ctx.createGain();
    this.bgmBus.gain.value = this._getEffectiveBgmVolume();
    this.bgmBus.connect(this.masterGain);
    this.masterGain.connect(this.dacFilter);
    this.dacFilter.connect(this.compressor);
    this.compressor.connect(this.ctx.destination);

    this.pulse25 = createPulseWave(this.ctx, 0.25, 28);
    this.pulse12 = createPulseWave(this.ctx, 0.125, 28);
    this.noiseBuffer = createNoiseBuffer(this.ctx, 2.0, 3);
    this.p1Voice = new EngineVoiceSlot(new EngineVoice(this.ctx, this.engineBus, { isPlayer: true, waveform: 'sawtooth' }));
    this.p2Voice = new EngineVoiceSlot(new EngineVoice(this.ctx, this.engineBus, { isPlayer: true, waveform: 'sawtooth' }));
    this.p1Surface = new SurfaceVoice(this.ctx, this.sfxBus, this.noiseBuffer, this.pulse25);
    this.p2Surface = new SurfaceVoice(this.ctx, this.sfxBus, this.noiseBuffer, this.pulse25);
    this.nearbyVoices = [];
    for (let i = 0; i < MAX_NEARBY_VOICES; i++) {
      this.nearbyVoices.push(new EngineVoiceSlot(new EngineVoice(this.ctx, this.engineBus, {
        isPlayer: false,
        waveform: i % 2 === 0 ? 'square' : 'sawtooth',
      })));
    }
    this._loadEngineWorklet();
    this._preloadMidiMusic();
  }

  // Per-engine voices need the AudioWorklet; until it loads (or where it is missing) every car
  // keeps the original voice. Loaded once per AudioContext, since recovery can replace the context.
  _loadEngineWorklet() {
    const ctx = this.ctx;
    if (!ctx || !ctx.audioWorklet || typeof AudioWorkletNode === 'undefined') return;
    ctx.audioWorklet.addModule(ENGINE_WORKLET_URL.href).then(() => {
      if (ctx !== this.ctx || !this.engineBus) return;
      const slots = [this.p1Voice, this.p2Voice, ...this.nearbyVoices];
      slots.forEach((slot, i) => {
        if (slot && !slot.pulse) slot.attachPulse(new PulseEngineVoice(ctx, this.engineBus, 7919 * (i + 1)));
      });
    }).catch((error) => {
      console.warn('[Audio] Engine worklet unavailable, using the original engine voice:', error);
    });
  }

  _loadVolumes() {
    const out = { ...DEFAULT_VOLUMES };
    try {
      const raw = localStorage.getItem(STORAGE_VOLUMES_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          for (const key of Object.keys(DEFAULT_VOLUMES)) {
            const v = Number(parsed[key]);
            if (Number.isFinite(v)) {
              out[key] = clamp(Math.round(v * 100) / 100, 0, 1);
            }
          }
        }
      }
    } catch {
      // Ignore storage errors
    }
    return out;
  }

  _saveVolumes() {
    try {
      localStorage.setItem(STORAGE_VOLUMES_KEY, JSON.stringify(this.volumes));
    } catch {
      // Ignore storage errors
    }
  }

  getSettings() {
    return { muted: this.muted, volumes: this.getVolumes() };
  }

  applySettings(settings, { resetMissing = false } = {}) {
    if (!settings || typeof settings !== 'object') return;
    if (resetMissing) {
      this.muted = false;
      this.volumes = { ...DEFAULT_VOLUMES };
    }
    if (typeof settings.muted === 'boolean') this.muted = settings.muted;
    if (settings.volumes && typeof settings.volumes === 'object') {
      for (const key of Object.keys(DEFAULT_VOLUMES)) {
        const value = Number(settings.volumes[key]);
        if (Number.isFinite(value)) {
          this.volumes[key] = clamp(Math.round(value * 100) / 100, 0, 1);
        }
      }
    }
    try {
      localStorage.setItem(STORAGE_MUTE_KEY, this.muted ? '1' : '0');
    } catch {
      // Ignore storage errors
    }
    this._saveVolumes();
    this._applyBusGains();
    if (this.muted) this.stopRadio();
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.muted ? 0 : 0.42, this.ctx.currentTime, 0.02);
    }
  }

  setSettingsPersistence(saveSettings) {
    if (this.settingsSaveTimer !== null) {
      clearTimeout(this.settingsSaveTimer);
      this.settingsSaveTimer = null;
    }
    this.settingsPersistence = typeof saveSettings === 'function' ? saveSettings : null;
  }

  _persistSettings() {
    this._saveVolumes();
    try {
      localStorage.setItem(STORAGE_MUTE_KEY, this.muted ? '1' : '0');
    } catch {
      // Ignore storage errors
    }
    if (!this.settingsPersistence) return;
    if (this.settingsSaveTimer !== null) clearTimeout(this.settingsSaveTimer);
    this.settingsSaveTimer = setTimeout(() => {
      this.settingsSaveTimer = null;
      const saveSettings = this.settingsPersistence;
      if (!saveSettings) return;
      Promise.resolve(saveSettings(this.getSettings())).catch((err) => {
        console.error('Failed to save audio settings:', err);
      });
    }, 200);
  }

  _applyBusGains() {
    if (this.ctx) {
      const now = this.ctx.currentTime;
      if (this.engineBus) this.engineBus.gain.setTargetAtTime(this.volumes.engine, now, 0.02);
      if (this.sfxBus) this.sfxBus.gain.setTargetAtTime(this.volumes.sfx, now, 0.02);
      if (this.radioBus) this.radioBus.gain.setTargetAtTime(this.volumes.radio, now, 0.02);
    }
    this._syncBgmVolume();
  }

  getVolumes() {
    return { ...this.volumes };
  }

  getVolume(channel) {
    if (!(channel in DEFAULT_VOLUMES)) return 1;
    return this.volumes[channel];
  }

  setVolume(channel, value) {
    if (!(channel in DEFAULT_VOLUMES)) return this.getVolumes();
    const next = clamp(Math.round(Number(value) * 100) / 100, 0, 1);
    if (!Number.isFinite(next)) return this.getVolumes();
    this.volumes[channel] = next;
    if (this.muted && next > 0) {
      this.setMuted(false);
    }
    this._persistSettings();
    this._applyBusGains();
    if (channel === 'radio' && next <= 0.001) {
      this.stopRadio();
    }
    return this.getVolumes();
  }

  adjustVolume(channel, delta) {
    return this.setVolume(channel, this.getVolume(channel) + delta);
  }

  resetVolumes() {
    this.volumes = { ...DEFAULT_VOLUMES };
    if (this.muted) {
      this.setMuted(false);
    }
    this._persistSettings();
    this._applyBusGains();
    return this.getVolumes();
  }

  setAudioPreviewActive(active) {
    this.audioPreviewActive = Boolean(active);
  }

  _ensureBgmBuffer() {
    if (this.bgmBuffer) return Promise.resolve(this.bgmBuffer);
    if (this.bgmLoadPromise) return this.bgmLoadPromise;
    if (!this.ctx || typeof fetch !== 'function') return Promise.resolve(null);

    const ctx = this.ctx;
    const loadPromise = fetch(BGM_TRACK_URL)
      .then((response) => {
        if (!response.ok) throw new Error(`Failed to load background music (${response.status})`);
        return response.arrayBuffer();
      })
      .then((data) => ctx.decodeAudioData(data))
      .then((buffer) => {
        this.bgmBuffer = buffer;
        return buffer;
      })
      .catch((error) => {
        console.warn('Unable to load background music:', error);
        return null;
      })
      .finally(() => {
        if (this.bgmLoadPromise === loadPromise) this.bgmLoadPromise = null;
      });
    this.bgmLoadPromise = loadPromise;
    return loadPromise;
  }

  _useMidiMusic() {
    return this.musicBackend === 'midi' && this.midiMusic && !this.midiFailed && !this.mp3FallbackActive;
  }

  _destroyMidiMusic() {
    if (this.midiMusic) this.midiMusic.destroy();
    this.midiPlayPromise = null;
  }

  _preloadMidiMusic() {
    if (!this._useMidiMusic() || !this.ctx || !this.bgmBus) return Promise.resolve(false);
    return this.midiMusic.ensureReady(this.ctx, this.bgmBus).then(() => true).catch((error) => {
      console.warn('[Audio] MIDI music unavailable, using MP3 playback:', error);
      this.midiFailed = true;
      this.mp3FallbackActive = Boolean(MUSIC_CONFIG.fallbackToMp3);
      return false;
    });
  }

  _getEffectiveBgmVolume() {
    if (this.muted || this.pageHidden) return 0;
    const scale = this._useMidiMusic() ? MIDI_VOLUME_SCALE : BGM_VOLUME_SCALE;
    return clamp(this.volumes.bgm, 0, 1) * scale;
  }

  _syncBgmVolume() {
    if (!this.bgmBus || !this.ctx) return;
    this.bgmBus.gain.setTargetAtTime(this._getEffectiveBgmVolume(), this.ctx.currentTime, 0.02);
  }

  _pauseBgm(resetTime = false) {
    if (this._useMidiMusic() && this.midiMusic) {
      if (resetTime) this.midiMusic.stop();
      else this.midiMusic.pause();
    }
    if (this.bgmSource) {
      if (this.bgmBuffer && this.ctx) {
        const elapsed = this.ctx.currentTime - this.bgmStartedAt;
        this.bgmOffset = (this.bgmOffset + elapsed) % this.bgmBuffer.duration;
      }
      try {
        this.bgmSource.stop();
        this.bgmSource.disconnect();
      } catch {
        // Ignore an already-stopped source
      }
      this.bgmSource = null;
    }
    if (resetTime) {
      this.bgmOffset = 0;
    }
  }

  _playMp3Bgm() {
    if (!this.bgmWanted || !this.ctx || !this.bgmBuffer || this.bgmSource || this.ctx.state !== 'running') return;
    const source = this.ctx.createBufferSource();
    source.buffer = this.bgmBuffer;
    source.loop = true;
    source.connect(this.bgmBus || this.masterGain);
    this.bgmSource = source;
    this.bgmStartedAt = this.ctx.currentTime;
    source.start(0, this.bgmOffset % this.bgmBuffer.duration);
    this._syncBgmVolume();
  }

  _fallbackToMp3(reason) {
    if (!MUSIC_CONFIG.fallbackToMp3) return;
    console.warn('[Audio] Falling back to MP3 music:', reason);
    this.mp3FallbackActive = true;
    this._ensureBgmBuffer().then((buffer) => {
      if (buffer && this.bgmWanted && !this.muted && !this.pageHidden) this._playMp3Bgm();
    });
  }

  _playMidiBgm() {
    if (!this.bgmWanted || !this.ctx || this.ctx.state !== 'running' || !this.midiMusic) return;
    if (this.midiPlayPromise) return;
    if (this.midiMusic.ready && this.midiMusic.getState().playing) {
      this._syncBgmVolume();
      return;
    }
    const playlistId = scenePlaylistId(this.currentMusicScene);
    this.midiPlayPromise = this.midiMusic.ensureReady(this.ctx, this.bgmBus)
      .then(() => this.midiMusic.playPlaylist(playlistId))
      .then(() => {
        this.midiPlayPromise = null;
        this._syncBgmVolume();
      })
      .catch((error) => {
        this.midiPlayPromise = null;
        this.midiFailed = true;
        this._fallbackToMp3(error);
      });
  }

  _playBgm() {
    if (this._useMidiMusic()) {
      this._playMidiBgm();
      return;
    }
    this._playMp3Bgm();
  }

  _updateRaceBgm(gameState) {
    if (!gameState) return;
    const mode = gameState.mode;
    const isRacing = mode === 'RACING';
    const inPausedPreview = mode === 'PAUSED' && this.audioPreviewActive;
    const wantsMusic =
      !this.muted &&
      this.volumes.bgm > 0.001 &&
      (isRacing || inPausedPreview);

    this.bgmWanted = wantsMusic;
    this.currentMusicScene = 'race';
    if (this.pageHidden) {
      this._pauseBgm(false);
      return;
    }

    if (wantsMusic) {
      if (this._useMidiMusic()) {
        this._playBgm();
      } else if (this.bgmBuffer) {
        this._playBgm();
      } else {
        this._ensureBgmBuffer().then((buffer) => {
          if (buffer && this.bgmWanted && !this.muted && !this.pageHidden) this._playBgm();
        });
      }
      return;
    }

    this.bgmWanted = false;
    const inRaceContext =
      isRacing ||
      mode === 'PAUSED' ||
      (mode === 'GARAGE' && Array.isArray(gameState.racers) && gameState.racers.length > 0);
    this._pauseBgm(!inRaceContext);
  }

  getMusicBackend() {
    return this._useMidiMusic() ? 'midi' : 'mp3';
  }

  setMusicBackend(backend) {
    const next = backend === 'mp3' ? 'mp3' : 'midi';
    this._pauseBgm(false);
    this.musicBackend = next;
    this.midiFailed = false;
    this.mp3FallbackActive = false;
    try {
      localStorage.setItem(MUSIC_BACKEND_STORAGE_KEY, next);
    } catch {
      // Ignore storage errors
    }
    if (next === 'midi' && !this.midiMusic) this.midiMusic = new MidiMusicPlayer(MUSIC_CONFIG);
    if (next === 'mp3') this._destroyMidiMusic();
    this._syncBgmVolume();
    if (this.bgmWanted) this._playBgm();
    return this.getMusicBackend();
  }

  playMusicTrack(trackId) {
    const track = trackById(trackId);
    if (!track) return Promise.resolve(false);
    this.bgmWanted = true;
    if (this._useMidiMusic() && this.midiMusic) {
      return this.midiMusic.ensureReady(this.ctx, this.bgmBus)
        .then(() => this.midiMusic.playTrack(trackId))
        .catch((error) => {
          this._fallbackToMp3(error);
          return false;
        });
    }
    return this._ensureBgmBuffer().then((buffer) => {
      if (buffer) this._playMp3Bgm();
      return Boolean(buffer);
    });
  }

  playMusicPlaylist(playlistId) {
    const ids = playlistTrackIds(playlistId);
    if (!ids.length) return Promise.resolve(false);
    this.bgmWanted = true;
    if (this._useMidiMusic() && this.midiMusic) {
      return this.midiMusic.ensureReady(this.ctx, this.bgmBus)
        .then(() => this.midiMusic.playPlaylist(playlistId));
    }
    return this.playMusicTrack(ids[0]);
  }

  pauseMusic() {
    this._pauseBgm(false);
  }

  resumeMusic() {
    this.bgmWanted = true;
    this._playBgm();
  }

  stopMusic() {
    this.bgmWanted = false;
    this._pauseBgm(true);
  }

  setMusicLoop(loop) {
    if (this.midiMusic) this.midiMusic.setLoop(loop);
    return Boolean(loop);
  }

  setMusicTempo(rate) {
    if (this.midiMusic) return this.midiMusic.setTempo(rate);
    return 1;
  }

  seekMusic(seconds) {
    if (this._useMidiMusic() && this.midiMusic) return this.midiMusic.seek(seconds);
    if (this.bgmBuffer) {
      this.bgmOffset = clamp(Number(seconds) || 0, 0, this.bgmBuffer.duration);
      if (this.bgmSource) {
        this._pauseBgm(false);
        this._playMp3Bgm();
      }
      return this.bgmOffset;
    }
    return 0;
  }

  setMusicChannelVolume(channel, volume) {
    if (this.midiMusic) return this.midiMusic.setChannelVolume(channel, volume);
    return 0;
  }

  setMusicChannelMuted(channel, muted) {
    if (this.midiMusic) return this.midiMusic.setChannelMuted(channel, muted);
    return false;
  }

  getMusicState() {
    if (this._useMidiMusic() && this.midiMusic) return this.midiMusic.getState();
    return {
      backend: 'mp3',
      playing: Boolean(this.bgmSource),
      currentTime: this.bgmOffset,
      duration: this.bgmBuffer ? this.bgmBuffer.duration : 0,
    };
  }

  isMuted() {
    return this.muted;
  }

  setMuted(flag) {
    this.muted = Boolean(flag);
    this._persistSettings();
    if (this.muted) {
      this.stopRadio();
      this.stopNightCrickets(0.04);
    }
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.muted ? 0 : 0.42, this.ctx.currentTime, 0.02);
    }
    this._syncBgmVolume();
  }

  toggleMute() {
    this.setMuted(!this.muted);
    if (!this.muted) {
      this.unlock();
      this.playMenuSelect();
    }
    return this.muted;
  }

  unlock() {
    if (typeof window === 'undefined') return false;
    if (!this.ctx) {
      if (!this._createAudioContext()) return false;
      this._createAudioGraph();
    }

    this._requestAudioRecovery('user interaction', { userGesture: true });
    this._ensureBgmBuffer();
    this._preloadMidiMusic();
    this._preloadRadioClips();
    return true;
  }

  restartAudio() {
    if (!this.ctx && !this._createAudioContext()) {
      return Promise.resolve(false);
    }
    if (this.ctx && !this.masterGain) this._createAudioGraph();
    return this._requestAudioRecovery('manual restart', { forceRecovery: true, userGesture: true });
  }

  _canPlay() {
    if (this.muted || this.pageHidden) return false;
    return Boolean(this.ctx && this.ctx.state === 'running');
  }

  // -------------------------------------------------------------------------
  // 16-Bit Pulse/Chiptune Tone Primitive
  // -------------------------------------------------------------------------
  _playTone({
    freq = 440,
    endFreq = null,
    startOffset = 0,
    duration = 0.07,
    volume = 0.16,
    wave = 'pulse25',
  }) {
    if (!this._canPlay()) return;
    const now = this.ctx.currentTime + startOffset;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();

    if (wave === 'pulse25' && this.pulse25) osc.setPeriodicWave(this.pulse25);
    else if (wave === 'pulse12' && this.pulse12) osc.setPeriodicWave(this.pulse12);
    else osc.type = wave;

    osc.frequency.setValueAtTime(freq, now);
    if (endFreq !== null && endFreq !== freq) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), now + duration);
    }

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(volume, now + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    osc.connect(gain);
    gain.connect(this.sfxBus || this.masterGain);

    osc.start(now);
    osc.stop(now + duration + 0.015);
  }

  // -------------------------------------------------------------------------
  // 16-Bit Menu Sounds
  // -------------------------------------------------------------------------
  /** Low rumble plus a crack, used after a storm lightning flash. */
  playThunder(intensity = 1) {
    if (!this._canPlay() || !this.noiseBuffer) return;
    const peak = Math.max(0.25, Math.min(1, Number(intensity) || 1));
    const now = this.ctx.currentTime;
    const dur = 0.85 + peak * 0.7;

    const crack = this.ctx.createBufferSource();
    crack.buffer = this.noiseBuffer;
    const crackFilter = this.ctx.createBiquadFilter();
    crackFilter.type = 'bandpass';
    crackFilter.frequency.setValueAtTime(900 + peak * 700, now);
    crackFilter.Q.value = 0.8;
    const crackGain = this.ctx.createGain();
    crackGain.gain.setValueAtTime(0.0001, now);
    crackGain.gain.linearRampToValueAtTime(0.16 * peak, now + 0.012);
    crackGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.18);
    crack.connect(crackFilter);
    crackFilter.connect(crackGain);
    crackGain.connect(this.sfxBus || this.masterGain);
    crack.start(now, Math.random() * 0.4, 0.22);

    const rumble = this.ctx.createBufferSource();
    rumble.buffer = this.noiseBuffer;
    const rumbleFilter = this.ctx.createBiquadFilter();
    rumbleFilter.type = 'lowpass';
    rumbleFilter.frequency.setValueAtTime(180, now);
    rumbleFilter.frequency.exponentialRampToValueAtTime(70, now + dur);
    const rumbleGain = this.ctx.createGain();
    rumbleGain.gain.setValueAtTime(0.0001, now);
    rumbleGain.gain.linearRampToValueAtTime(0.22 * peak, now + 0.06);
    rumbleGain.gain.exponentialRampToValueAtTime(0.0001, now + dur);
    rumble.connect(rumbleFilter);
    rumbleFilter.connect(rumbleGain);
    rumbleGain.connect(this.sfxBus || this.masterGain);
    rumble.start(now, Math.random() * 0.3, dur + 0.02);

    this._playTone({ freq: 62, endFreq: 38, duration: dur * 0.85, volume: 0.12 * peak, wave: 'square' });
  }

  playMenuMove() {
    const nowMs = performance.now();
    if (nowMs - this.lastMoveSoundAt < 45) return;
    this.lastMoveSoundAt = nowMs;
    this._playTone({ freq: 587.33, endFreq: 783.99, duration: 0.032, volume: 0.11, wave: 'pulse25' });
  }

  /** One short blip per typed dialogue letter. The pitch varies a little so fast text does not buzz. */
  playDialogueLetter(startOffset = 0) {
    const freq = 620 * (0.94 + Math.random() * 0.12);
    this._playTone({ freq, endFreq: freq * 0.85, startOffset, duration: 0.018, volume: 0.07, wave: 'pulse25' });
  }

  playMenuSelect() {
    this._playTone({ freq: 523.25, duration: 0.048, volume: 0.15, wave: 'pulse25' });
    this._playTone({ freq: 783.99, startOffset: 0.044, duration: 0.085, volume: 0.15, wave: 'pulse25' });
  }

  playMenuBack() {
    this._playTone({ freq: 440.0, duration: 0.048, volume: 0.14, wave: 'pulse25' });
    this._playTone({ freq: 293.66, startOffset: 0.044, duration: 0.08, volume: 0.13, wave: 'pulse25' });
  }

  playMenuCash() {
    this._playTone({ freq: 987.77, duration: 0.055, volume: 0.14, wave: 'pulse12' });
    this._playTone({ freq: 1318.51, startOffset: 0.052, duration: 0.13, volume: 0.15, wave: 'pulse12' });
  }

  playMenuError() {
    this._playTone({ freq: 185.0, duration: 0.075, volume: 0.16, wave: 'square' });
    this._playTone({ freq: 146.83, startOffset: 0.072, duration: 0.11, volume: 0.16, wave: 'square' });
  }

  playMenuSuccess() {
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((f, i) => {
      this._playTone({
        freq: f,
        startOffset: i * 0.058,
        duration: i === notes.length - 1 ? 0.18 : 0.065,
        volume: 0.14,
        wave: 'pulse25',
      });
    });
  }

  playPause(isPaused) {
    if (isPaused) {
      this._playTone({ freq: 659.25, duration: 0.05, volume: 0.15, wave: 'pulse25' });
      this._playTone({ freq: 493.88, startOffset: 0.05, duration: 0.05, volume: 0.14, wave: 'pulse25' });
      this._playTone({ freq: 659.25, startOffset: 0.10, duration: 0.09, volume: 0.15, wave: 'pulse25' });
    } else {
      this._playTone({ freq: 493.88, duration: 0.05, volume: 0.14, wave: 'pulse25' });
      this._playTone({ freq: 783.99, startOffset: 0.05, duration: 0.09, volume: 0.15, wave: 'pulse25' });
    }
  }

  // -------------------------------------------------------------------------
  // 16-Bit Race SFX (Countdown, Gear Shift, Explosion)
  // -------------------------------------------------------------------------
  playCountdown(step) {
    if (step > 0) {
      this._playTone({ freq: 440, duration: 0.12, volume: 0.18, wave: 'pulse25' });
    } else {
      // GO! chord
      this._playTone({ freq: 880, duration: 0.28, volume: 0.20, wave: 'pulse25' });
      this._playTone({ freq: 659.25, duration: 0.28, volume: 0.14, wave: 'pulse12' });
    }
  }

  playShift(isUpshift = true) {
    if (!this._canPlay() || !this.noiseBuffer) return;
    const now = this.ctx.currentTime;

    // Brief 16-bit exhaust pop / gear clunk
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(isUpshift ? 650 : 920, now);
    filter.Q.value = 2.0;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.11, now + 0.005);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.055);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.sfxBus || this.masterGain);
    src.start(now);
    src.stop(now + 0.065);
  }

  playHeadlightClick(isOn = true) {
    if (!this._canPlay()) return;
    const now = this.ctx.currentTime;

    // Crisp mechanical dashboard switch click
    if (this.noiseBuffer) {
      const src = this.ctx.createBufferSource();
      src.buffer = this.noiseBuffer;

      const filter = this.ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(isOn ? 2400 : 1750, now);
      filter.Q.value = 3.2;

      const gain = this.ctx.createGain();
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(0.18, now + 0.002);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.028);

      src.connect(filter);
      filter.connect(gain);
      gain.connect(this.sfxBus || this.masterGain);
      src.start(now);
      src.stop(now + 0.032);
    }

    this._playTone({
      freq: isOn ? 1180 : 860,
      duration: 0.022,
      volume: 0.09,
      wave: 'pulse25',
    });
  }

  playHorn() {
    if (!this._canPlay()) return;
    const now = this.ctx.currentTime;
    const dest = this.sfxBus || this.masterGain;

    // Classic dual-tone car horn (F#4 + A#4 / ~370Hz + 466Hz)
    const freqs = [370, 466.16];
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(920, now);
    filter.Q.value = 1.4;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.20, now + 0.014);
    gain.gain.setValueAtTime(0.19, now + 0.17);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.24);

    filter.connect(gain);
    gain.connect(dest);

    for (const f of freqs) {
      const osc = this.ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(f, now);
      osc.connect(filter);
      osc.start(now);
      osc.stop(now + 0.25);
    }
  }

  playLaCucarachaHorn() {
    if (!this._canPlay()) return;
    const now = this.ctx.currentTime;
    const dest = this.sfxBus || this.masterGain;

    // Stop any currently playing La Cucaracha horn so rapid presses restart cleanly
    if (this._activeHornGain) {
      try {
        this._activeHornGain.gain.cancelScheduledValues(now);
        this._activeHornGain.gain.setTargetAtTime(0.0001, now, 0.01);
      } catch {}
    }

    const master = this.ctx.createGain();
    master.gain.setValueAtTime(1.0, now);
    master.connect(dest);
    this._activeHornGain = master;

    // Classic 5-trumpet air horn "La Cucaracha" riff in F major (C5, F5, A5)
    const C5 = 523.25;
    const F5 = 698.46;
    const A5 = 880.0;
    const notes = [
      { f: C5, t: 0.00, d: 0.09 },
      { f: C5, t: 0.11, d: 0.09 },
      { f: C5, t: 0.22, d: 0.09 },
      { f: F5, t: 0.33, d: 0.24 },
      { f: A5, t: 0.60, d: 0.16 },
      { f: C5, t: 0.80, d: 0.09 },
      { f: C5, t: 0.91, d: 0.09 },
      { f: C5, t: 1.02, d: 0.09 },
      { f: F5, t: 1.13, d: 0.24 },
      { f: A5, t: 1.40, d: 0.26 },
    ];

    for (const n of notes) {
      const t0 = now + n.t;
      const tEnd = t0 + n.d;

      const filter = this.ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(n.f * 2.1, t0);
      filter.Q.value = 1.6;

      const gain = this.ctx.createGain();
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.linearRampToValueAtTime(0.18, t0 + 0.012);
      gain.gain.setValueAtTime(0.16, Math.max(t0 + 0.015, tEnd - 0.025));
      gain.gain.exponentialRampToValueAtTime(0.0001, tEnd + 0.03);

      filter.connect(gain);
      gain.connect(master);

      // Slight detuned sawtooth pair for brassy air-horn character
      for (const detune of [-7, 7]) {
        const osc = this.ctx.createOscillator();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(n.f, t0);
        osc.detune.setValueAtTime(detune, t0);
        osc.connect(filter);
        osc.start(t0);
        osc.stop(tEnd + 0.04);
      }
    }
  }

  playExplosion() {
    if (!this._canPlay() || !this.noiseBuffer) return;
    const now = this.ctx.currentTime;

    // Crunchy 16-bit stepped noise blast
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(1500, now);
    filter.frequency.exponentialRampToValueAtTime(85, now + 0.62);

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.36, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.65);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.sfxBus || this.masterGain);
    src.start(now);
    src.stop(now + 0.68);

    // Sub boom drop
    this._playTone({ freq: 130, endFreq: 32, duration: 0.42, volume: 0.26, wave: 'square' });
  }

  playPartBreak(pan = 0, target = 'p1', causedDead = false) {
    if (this.ctx && this.sfxBus) {
      // Metallic snap + mechanical clunk
      this._playTone({ freq: 520, endFreq: 140, duration: 0.11, volume: 0.24, wave: 'sawtooth', pan });
      this._playTone({ freq: 210, endFreq: 68, startOffset: 0.045, duration: 0.19, volume: 0.22, wave: 'square', pan });
      this._playTone({ freq: 980, endFreq: 310, startOffset: 0.015, duration: 0.075, volume: 0.14, wave: 'pulse25', pan });
    }
    // Keep SFX; mute part-break / tow voicelines in open world.
    if (this._worldDriveSilent) return;
    const poolKey = causedDead ? 'partDead' : 'partBroken';
    const clip = this._pickRandom(poolKey, RADIO_POOLS[poolKey]);
    if (clip) {
      this.queueRadioClips([clip], pan, { interrupt: true, target });
    }
  }

  playImpact(damageLost = 5, pan = 0) {
    if (!this._canPlay() || !this.noiseBuffer) return;
    const now = this.ctx.currentTime;
    const dmg = Math.max(0, damageLost);
    const isHeavyCrash = dmg >= 9.5;
    const intensity = clamp((dmg - 1.2) / 22, 0.12, 1.0);

    // Route all layers through an optional stereo panner (useful in 2P split-screen)
    const sfxTarget = this.sfxBus || this.masterGain;
    let outNode = sfxTarget;
    if (pan !== 0 && typeof this.ctx.createStereoPanner === 'function') {
      const panner = this.ctx.createStereoPanner();
      panner.pan.setValueAtTime(clamp(pan, -1, 1), now);
      panner.connect(sfxTarget);
      outNode = panner;
    }

    // 1. Chassis body thud / slam (low pitch-dropping impact punch)
    const thudDur = isHeavyCrash ? (0.20 + intensity * 0.12) : (0.095 + intensity * 0.065);
    const thudOsc = this.ctx.createOscillator();
    thudOsc.type = isHeavyCrash ? 'sawtooth' : 'triangle';
    const thudStartFreq = isHeavyCrash
      ? (128 - intensity * 24 + (Math.random() - 0.5) * 14)
      : (172 - intensity * 30 + (Math.random() - 0.5) * 20);
    const thudEndFreq = isHeavyCrash ? 28 : 44;
    thudOsc.frequency.setValueAtTime(Math.max(40, thudStartFreq), now);
    thudOsc.frequency.exponentialRampToValueAtTime(thudEndFreq, now + thudDur);

    const thudFilter = this.ctx.createBiquadFilter();
    thudFilter.type = 'lowpass';
    thudFilter.frequency.setValueAtTime(isHeavyCrash ? 520 : 680, now);
    thudFilter.frequency.exponentialRampToValueAtTime(110, now + thudDur);

    const thudGain = this.ctx.createGain();
    const thudVol = isHeavyCrash ? (0.24 + intensity * 0.10) : (0.16 + intensity * 0.10);
    thudGain.gain.setValueAtTime(0.0001, now);
    thudGain.gain.linearRampToValueAtTime(thudVol, now + 0.003);
    thudGain.gain.exponentialRampToValueAtTime(0.0001, now + thudDur);

    thudOsc.connect(thudFilter);
    thudFilter.connect(thudGain);
    thudGain.connect(outNode);
    thudOsc.start(now);
    thudOsc.stop(now + thudDur + 0.02);

    // 2. Metallic panel bang / clang (inharmonic 16-bit pulse pair)
    const clangDur = isHeavyCrash ? (0.15 + intensity * 0.08) : (0.075 + intensity * 0.045);
    const clangBase = (isHeavyCrash ? 290 : 370) + (Math.random() - 0.5) * 75;
    const clangFreqs = isHeavyCrash
      ? [clangBase, clangBase * 1.63, clangBase * 2.41]
      : [clangBase, clangBase * 1.57];

    for (let i = 0; i < clangFreqs.length; i++) {
      const osc = this.ctx.createOscillator();
      if (i === 0 && this.pulse25) osc.setPeriodicWave(this.pulse25);
      else if (this.pulse12) osc.setPeriodicWave(this.pulse12);
      else osc.type = 'square';

      const f0 = clangFreqs[i];
      osc.frequency.setValueAtTime(f0, now);
      osc.frequency.exponentialRampToValueAtTime(Math.max(70, f0 * 0.62), now + clangDur);

      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(f0 * 1.15, now);
      bp.Q.value = isHeavyCrash ? 2.4 : 3.2;

      const g = this.ctx.createGain();
      const vol = (isHeavyCrash ? 0.12 : 0.085) * (0.65 + intensity * 0.5) / (1 + i * 0.35);
      g.gain.setValueAtTime(0.0001, now);
      g.gain.linearRampToValueAtTime(vol, now + 0.002);
      g.gain.exponentialRampToValueAtTime(0.0001, now + clangDur);

      osc.connect(bp);
      bp.connect(g);
      g.connect(outNode);
      osc.start(now);
      osc.stop(now + clangDur + 0.015);
    }

    // 3. Stepped 16-bit crunch / crumpling metal noise burst
    const noiseDur = isHeavyCrash ? (0.24 + intensity * 0.15) : (0.085 + intensity * 0.06);
    const noiseSrc = this.ctx.createBufferSource();
    noiseSrc.buffer = this.noiseBuffer;
    noiseSrc.playbackRate.setValueAtTime(isHeavyCrash ? 0.85 : 1.12, now);

    const noiseFilter = this.ctx.createBiquadFilter();
    noiseFilter.type = isHeavyCrash ? 'lowpass' : 'bandpass';
    noiseFilter.frequency.setValueAtTime(isHeavyCrash ? 2700 : (1150 + intensity * 650), now);
    noiseFilter.frequency.exponentialRampToValueAtTime(isHeavyCrash ? 210 : 420, now + noiseDur);
    noiseFilter.Q.value = isHeavyCrash ? 1.1 : 1.6;

    const noiseGain = this.ctx.createGain();
    const noiseVol = isHeavyCrash ? (0.25 + intensity * 0.11) : (0.14 + intensity * 0.10);
    noiseGain.gain.setValueAtTime(0.0001, now);
    noiseGain.gain.linearRampToValueAtTime(noiseVol, now + 0.003);
    noiseGain.gain.exponentialRampToValueAtTime(0.0001, now + noiseDur);

    noiseSrc.connect(noiseFilter);
    noiseFilter.connect(noiseGain);
    noiseGain.connect(outNode);
    noiseSrc.start(now, Math.random() * 0.5, noiseDur + 0.02);

    // 4. Heavy crash extra layer: staggered metal debris clatter & crunch bursts
    if (isHeavyCrash) {
      const debrisOffsets = intensity > 0.65 ? [0.038, 0.088, 0.15] : [0.042, 0.105];
      for (let i = 0; i < debrisOffsets.length; i++) {
        const t0 = now + debrisOffsets[i] + Math.random() * 0.012;
        const dDur = 0.05 + Math.random() * 0.035;

        // Sharp metallic shard ping
        const dOsc = this.ctx.createOscillator();
        dOsc.type = 'square';
        const dFreq = 680 + Math.random() * 980;
        dOsc.frequency.setValueAtTime(dFreq, t0);
        dOsc.frequency.exponentialRampToValueAtTime(dFreq * 0.58, t0 + dDur);

        const dGain = this.ctx.createGain();
        const dVol = (0.075 + intensity * 0.045) * (1 - i * 0.22);
        dGain.gain.setValueAtTime(0.0001, t0);
        dGain.gain.linearRampToValueAtTime(dVol, t0 + 0.002);
        dGain.gain.exponentialRampToValueAtTime(0.0001, t0 + dDur);

        dOsc.connect(dGain);
        dGain.connect(outNode);
        dOsc.start(t0);
        dOsc.stop(t0 + dDur + 0.01);

        // Secondary crunch snap
        const sSrc = this.ctx.createBufferSource();
        sSrc.buffer = this.noiseBuffer;
        const sFilter = this.ctx.createBiquadFilter();
        sFilter.type = 'bandpass';
        sFilter.frequency.setValueAtTime(1400 + Math.random() * 900, t0);
        sFilter.Q.value = 1.9;

        const sGain = this.ctx.createGain();
        const sVol = (0.11 + intensity * 0.06) * (1 - i * 0.22);
        sGain.gain.setValueAtTime(0.0001, t0);
        sGain.gain.linearRampToValueAtTime(sVol, t0 + 0.002);
        sGain.gain.exponentialRampToValueAtTime(0.0001, t0 + dDur * 1.15);

        sSrc.connect(sFilter);
        sFilter.connect(sGain);
        sGain.connect(outNode);
        sSrc.start(t0, Math.random() * 0.6, dDur * 1.2 + 0.01);
      }
    }
  }

  // -------------------------------------------------------------------------
  // 16-Bit Lo-Fi Radio Voice Callouts
  // -------------------------------------------------------------------------
  _preloadRadioClips() {
    if (this.radioPreloadStarted || !this.ctx || typeof fetch !== 'function') return;
    this.radioPreloadStarted = true;
    const ctx = this.ctx;
    for (const id of RADIO_CLIP_IDS) {
      if (this.radioBuffers.has(id)) continue;
      fetch(`assets/radio/${id}.wav`)
        .then((res) => (res.ok ? res.arrayBuffer() : null))
        .then((arr) => (arr && ctx ? ctx.decodeAudioData(arr) : null))
        .then((buf) => {
          if (buf && this.ctx === ctx) this.radioBuffers.set(id, buf);
        })
        .catch(() => {
          // Ignore missing/failed radio clip loads
        });
    }
  }

  _pickRandom(poolKey, list) {
    if (!list || list.length === 0) return null;
    if (list.length === 1) return list[0];
    const last = this.lastPickedByPool.get(poolKey);
    let pick = list[Math.floor(Math.random() * list.length)];
    if (pick === last) {
      const alt = list.filter((x) => x !== last);
      pick = alt[Math.floor(Math.random() * alt.length)];
    }
    this.lastPickedByPool.set(poolKey, pick);
    return pick;
  }

  _setRadioSubtitle(target, text, durationSec = 2.4, { isRival = false, priority = false } = {}) {
    if (!text) return;
    const key = target === 'p2' ? 'p2' : 'p1';
    this.radioSubtitles[key] = {
      text,
      remaining: Math.max(0.8, durationSec),
      fadeSec: 0.3,
      isRival,
      priority,
    };
  }

  _clearRadioSubtitles() {
    this.radioSubtitles.p1 = null;
    this.radioSubtitles.p2 = null;
  }

  _suspendRadioPlayback() {
    if (!this.radioSource) return;
    if (this.radioCurrentItem && this.ctx) {
      this.radioCurrentItem.offset =
        (this.radioCurrentItem.offset || 0) + Math.max(0, this.ctx.currentTime - this.radioStartedAt);
      this.radioQueue.unshift(this.radioCurrentItem);
    }
    this.radioSource.onended = null;
    try { this.radioSource.stop(); } catch {}
    this.radioSource = null;
    this.radioCurrentItem = null;
  }

  /** Hold the current voiceline and the queue. resumeRadio() carries on mid-line. */
  pauseRadio() {
    if (this.radioPaused) return;
    this.radioPaused = true;
    if (this.radioGapTimeout !== null) {
      clearTimeout(this.radioGapTimeout);
      this.radioGapTimeout = null;
    }
    this._suspendRadioPlayback();
  }

  resumeRadio() {
    if (!this.radioPaused) return;
    this.radioPaused = false;
    this._playNextRadioClip();
  }

  _setRadioPortraitCharacter(key, nextChar) {
    const resolved = nextChar || 'pit_girl';
    const cur = this.radioPortrait[key] || 0;
    if (cur > 0.01 && this.radioPortraitChar[key] !== resolved) {
      // Different character taking over while current portrait is on screen:
      // slide current character out first, then slide the new character in.
      this.radioPortraitNextChar[key] = resolved;
    } else {
      this.radioPortraitChar[key] = resolved;
      this.radioPortraitNextChar[key] = null;
    }
  }

  _tickRadioSubtitles(dt) {
    const slideInSec = 0.28;
    const slideOutSec = 0.32;
    const swapOutSec = 0.16;
    const hasAudioLine = Boolean(this.radioSource || this.radioGapTimeout !== null || this.radioQueue.length > 0);
    for (const key of ['p1', 'p2']) {
      const sub = this.radioSubtitles[key];
      if (sub) {
        sub.remaining -= dt;
        if (sub.remaining <= 0) {
          this.radioSubtitles[key] = null;
        }
      }

      if (this.radioPortraitHold[key] > 0) {
        this.radioPortraitHold[key] = Math.max(0, this.radioPortraitHold[key] - dt);
      }

      const isActive = (hasAudioLine && this.radioActiveTarget === key) || this.radioPortraitHold[key] > 0;
      const cur = this.radioPortrait[key] || 0;
      if (this.radioPortraitNextChar[key]) {
        const nextVal = Math.max(0, cur - dt / swapOutSec);
        this.radioPortrait[key] = nextVal;
        if (nextVal <= 0) {
          this.radioPortraitChar[key] = this.radioPortraitNextChar[key];
          this.radioPortraitNextChar[key] = null;
        }
      } else if (isActive) {
        this.radioPortrait[key] = Math.min(1, cur + dt / slideInSec);
      } else {
        this.radioPortrait[key] = Math.max(0, cur - dt / slideOutSec);
      }
    }
  }

  _syncRadioSubtitles(gameState) {
    if (!gameState) return;
    const toView = (sub) => {
      if (!sub || sub.remaining <= 0) return null;
      const alpha = sub.remaining < sub.fadeSec ? clamp(sub.remaining / sub.fadeSec, 0, 1) : 1;
      return { text: sub.text, alpha };
    };
    gameState.radioSubtitles = {
      p1: toView(this.radioSubtitles.p1),
      p2: toView(this.radioSubtitles.p2),
    };
    gameState.radioPortrait = {
      p1: this.radioPortrait.p1 || 0,
      p2: this.radioPortrait.p2 || 0,
    };
    gameState.radioPortraitChar = {
      p1: this.radioPortraitChar.p1 || 'pit_girl',
      p2: this.radioPortraitChar.p2 || 'pit_girl',
    };
  }

  stopRadio({ clearSubtitles = false } = {}) {
    this.radioQueue.length = 0;
    this.radioCurrentIsRival = false;
    if (this.radioGapTimeout !== null) {
      clearTimeout(this.radioGapTimeout);
      this.radioGapTimeout = null;
    }
    if (this.radioSource) {
      try {
        this.radioSource.onended = null;
        this.radioSource.stop();
      } catch {
        // Ignore already-stopped source
      }
      this.radioSource = null;
    }
    this.radioCurrentItem = null;
    this.radioActiveTarget = null;
    this.radioPortraitHold.p1 = 0;
    this.radioPortraitHold.p2 = 0;
    if (clearSubtitles) {
      this._clearRadioSubtitles();
      this.radioPortrait.p1 = 0;
      this.radioPortrait.p2 = 0;
      this.radioPortraitChar.p1 = 'pit_girl';
      this.radioPortraitChar.p2 = 'pit_girl';
      this.radioPortraitNextChar.p1 = null;
      this.radioPortraitNextChar.p2 = null;
    }
  }

  /**
   * @param {object} [opts]
   * @param {boolean} [opts.priority] No other line can cut these clips off.
   * @param {string} [opts.phrase] The clips are pieces of one sentence: subtitle them once with this text.
   * @param {string} [opts.followUp] Ordinary (interruptible) clip to play after these.
   */
  queueRadioClips(clipIds, pan = 0, {
    interrupt = false,
    target = 'p1',
    isRival = false,
    character = null,
    priority = false,
    phrase = null,
    followUp = null,
  } = {}) {
    if (!clipIds || clipIds.length === 0) return false;
    const cleanIds = clipIds.filter(Boolean);
    if (cleanIds.length === 0) return false;
    if (!priority && (this.radioCurrentItem?.priority || this.radioQueue.some((item) => item.priority))) {
      return false;
    }

    const canPlayAudio = this._canPlay() && this.volumes.radio > 0.001;
    let valid = canPlayAudio ? cleanIds.filter((id) => this.radioBuffers.has(id)) : [];
    if (phrase && valid.length < cleanIds.length) valid = []; // never speak a sentence with a piece missing

    // Pit-girl radio ALWAYS takes priority over rival voice lines and interrupts them.
    // Rival voice lines are subordinate to all other voice lines and never interrupt.
    const shouldInterruptRival = !isRival && this.radioCurrentIsRival;

    if (valid.length === 0) {
      // Still show subtitles even when radio audio is muted or buffers aren't loaded yet
      const key = target === 'p2' ? 'p2' : 'p1';
      const activeSub = this.radioSubtitles[key];
      if (isRival && activeSub) return false;
      if (!priority && activeSub?.priority) return false;
      if (!interrupt && activeSub && !activeSub.isRival) return false;
      const text = [phrase || cleanIds.map((id) => RADIO_CLIP_TEXT[id]).filter(Boolean).join(' '), RADIO_CLIP_TEXT[followUp]]
        .filter(Boolean)
        .join(' ');
      if (text) {
        this._setRadioSubtitle(target, text, Math.max(2.2, cleanIds.length * 1.6), { isRival, priority });
        this._setRadioPortraitCharacter(key, character || resolveRadioCharacter(cleanIds[0]));
        this.radioPortraitHold[key] = Math.max(1.6, cleanIds.length * 1.3);
        return true;
      }
      return false;
    }

    const radioBusy = Boolean(this.radioSource || this.radioQueue.length > 0 || this.radioGapTimeout !== null);
    if (isRival) {
      if (radioBusy) return false;
    } else if (interrupt || shouldInterruptRival) {
      this.stopRadio();
    } else if (radioBusy) {
      // Avoid piling up stale chatter while a pit-girl transmission is already playing
      return false;
    }

    const phraseSec = phrase ? valid.reduce((sum, id) => sum + this.radioBuffers.get(id).duration, 0) : 0;
    for (let i = 0; i < valid.length; i++) {
      this.radioQueue.push({
        id: valid[i],
        pan,
        target,
        isRival,
        character: character || resolveRadioCharacter(valid[i]),
        gapMs: phrase ? 0 : (i < valid.length - 1 ? 75 : 0),
        priority,
        // Phrase pieces share the first one's subtitle
        ...(phrase ? { subtitle: i === 0 ? phrase : '', subtitleSec: phraseSec } : {}),
      });
    }
    if (followUp && this.radioBuffers.has(followUp)) {
      this.radioQueue.push({ id: followUp, pan, target, isRival, character: character || resolveRadioCharacter(followUp), gapMs: 0 });
    }
    if (!this.radioSource && this.radioGapTimeout === null) {
      this._playNextRadioClip();
    }
    return true;
  }

  /** "You are about X seconds ahead", then a follow-up that depends on X. */
  _announceLead(gapSec, pan, target) {
    const sec = Math.round(gapSec);
    let followUp = null;
    if (sec >= 8) followUp = 'bring-it-home';
    else if (sec >= 5) followUp = 'you-have-some-time';
    else if (sec >= 2) followUp = 'hold-them-off';

    if (sec >= 1 && sec <= MAX_SPOKEN_LEAD_SEC) {
      const unit = sec === 1 ? 'second' : 'seconds';
      this.queueRadioClips(['lead-you-are-about', `num-${sec}`, `lead-${unit}-ahead`], pan, {
        interrupt: true,
        target,
        priority: true,
        phrase: `You are about ${sec} ${unit} ahead.`,
        followUp,
      });
    } else if (followUp) {
      this.queueRadioClips([followUp], pan, { interrupt: true, target });
    }
  }

  /** In 1st at the start of a lap: wait for the next car to start that same lap, then call out the gap. */
  _updateLeadRadio(racer, radioState, racers, currentRank, pan, target) {
    if (racer.finished || currentRank !== 1) {
      radioState.leadPending = false;
      return;
    }
    if (!radioState.leadPending) return;
    let gapSec = Infinity;
    for (const other of racers) {
      if (!other || other === racer || other.exploded || other.lap !== racer.lap) continue;
      gapSec = Math.min(gapSec, other.lapStartTime - racer.lapStartTime);
    }
    if (!Number.isFinite(gapSec)) return;
    radioState.leadPending = false;
    this._announceLead(gapSec, pan, target);
  }

  triggerRivalRadio(triggerType, rivalRacer, pan = 0, target = 'p1') {
    // Open world: no rival/pass/forfeit voicelines under existing race conditions.
    if (this._worldDriveSilent) return false;
    const suffix = RIVAL_TRIGGER_CLIP_SUFFIX[triggerType];
    if (!suffix || !rivalRacer || isHumanRacer(rivalRacer)) return false;

    // 5-second global cooldown for all characters of the same trigger type
    if ((this.rivalTriggerCooldowns[triggerType] || 0) > 0) return false;

    // Subordinate to all other voice lines: do not interrupt or play while radio is busy
    if (this.radioSource || this.radioQueue.length > 0 || this.radioGapTimeout !== null) {
      return false;
    }

    // 100% chance when a bot wrecks/forfeits; 50% chance for other rival triggers
    const playChance = triggerType === 'forfeit' ? 1.0 : RIVAL_PLAY_CHANCE;
    if (playChance < 1.0 && Math.random() >= playChance) return false;

    const voice = resolveRivalVoice(rivalRacer);
    const clipId = `rival-${voice}-${suffix}`;
    const played = this.queueRadioClips([clipId], pan, {
      interrupt: false,
      target,
      isRival: true,
      character: voice,
    });
    if (played) {
      this.rivalTriggerCooldowns[triggerType] = RIVAL_GLOBAL_COOLDOWN_SEC;
    }
    return played;
  }

  _updateRivalPassRadio(player, racers, passStateMap, p1, p2, pan, target, isCountdown) {
    if (!player || player.exploded || player.finished) return;
    const playerProg = player.totalProgress ?? 0;

    for (let i = 0; i < racers.length; i++) {
      const rival = racers[i];
      if (!rival || rival === p1 || rival === p2 || isHumanRacer(rival)) continue;
      if (rival.exploded || rival.finished) {
        passStateMap.delete(rival.id);
        continue;
      }

      const diff = playerProg - (rival.totalProgress ?? 0);
      if (isCountdown || !passStateMap.has(rival.id)) {
        passStateMap.set(rival.id, diff >= 0 ? 'ahead' : 'behind');
        continue;
      }

      const prev = passStateMap.get(rival.id);
      if (prev === 'behind' && diff > RIVAL_PASS_HYSTERESIS) {
        passStateMap.set(rival.id, 'ahead');
        this.triggerRivalRadio('pass_them', rival, pan, target);
      } else if (prev === 'ahead' && diff < -RIVAL_PASS_HYSTERESIS) {
        passStateMap.set(rival.id, 'behind');
        this.triggerRivalRadio('passes_you', rival, pan, target);
      }
    }
  }

  _playNextRadioClip() {
    if (this.pageHidden || this.radioPaused) return;
    if (this.radioSource) return;
    if (!this._canPlay() || this.radioQueue.length === 0) {
      this.radioQueue.length = 0;
      this.radioSource = null;
      this.radioCurrentItem = null;
      this.radioActiveTarget = null;
      this.radioCurrentIsRival = false;
      return;
    }

    const item = this.radioQueue.shift();
    const buffer = this.radioBuffers.get(item.id);
    if (!buffer) {
      this._playNextRadioClip();
      return;
    }
    if ((item.offset || 0) >= buffer.duration) {
      this._playNextRadioClip();
      return;
    }

    this.radioCurrentIsRival = Boolean(item.isRival);

    const subtitleText = item.subtitle ?? RADIO_CLIP_TEXT[item.id];
    if (subtitleText) {
      this._setRadioSubtitle(
        item.target,
        subtitleText,
        Math.max((item.subtitleSec ?? buffer.duration) - (item.offset || 0) + 0.75, 1.8),
        { isRival: Boolean(item.isRival), priority: Boolean(item.priority) }
      );
    }

    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.82, now);

    const radioTarget = this.radioBus || this.masterGain;
    src.connect(gain);
    if (item.pan !== 0 && typeof this.ctx.createStereoPanner === 'function') {
      const panner = this.ctx.createStereoPanner();
      panner.pan.setValueAtTime(clamp(item.pan, -1, 1), now);
      gain.connect(panner);
      panner.connect(radioTarget);
    } else {
      gain.connect(radioTarget);
    }

    this.radioSource = src;
    this.radioCurrentItem = item;
    this.radioStartedAt = now;
    const targetKey = item.target === 'p2' ? 'p2' : 'p1';
    this.radioActiveTarget = targetKey;
    this._setRadioPortraitCharacter(targetKey, item.character || resolveRadioCharacter(item.id));
    src.onended = () => {
      if (this.radioSource !== src) return;
      this.radioSource = null;
      this.radioCurrentItem = null;
      if (this.radioQueue.length > 0) {
        if (item.gapMs > 0) {
          this.radioGapTimeout = setTimeout(() => {
            this.radioGapTimeout = null;
            this._playNextRadioClip();
          }, item.gapMs);
        } else {
          this._playNextRadioClip();
        }
      } else {
        this.radioActiveTarget = null;
        this.radioCurrentIsRival = false;
      }
    };
    src.start(now, Math.max(0, item.offset || 0));
  }

  _updatePlayerRadio(
    racer,
    radioState,
    prevIntegrity,
    expectedBoostDrain,
    totalLaps,
    throttle,
    currentRank,
    remainingCount,
    isRankedRace,
    pan,
    dt,
    target = 'p1'
  ) {
    if (this._worldDriveSilent) return;
    radioState.lowIntegrityCooldown = Math.max(0, radioState.lowIntegrityCooldown - dt);
    radioState.pitToppedCooldown = Math.max(0, radioState.pitToppedCooldown - dt);
    radioState.wrongWayCooldown = Math.max(0, radioState.wrongWayCooldown - dt);
    radioState.loseFirstCooldown = Math.max(0, radioState.loseFirstCooldown - dt);
    radioState.gainFirstCooldown = Math.max(0, radioState.gainFirstCooldown - dt);
    radioState.lastPlaceCooldown = Math.max(0, radioState.lastPlaceCooldown - dt);
    radioState.shiftUpCooldown = Math.max(0, radioState.shiftUpCooldown - dt);
    radioState.shiftDownCooldown = Math.max(0, radioState.shiftDownCooldown - dt);

    // 1. Cross finish line (new lap started)
    if (radioState.prevLap !== null && racer.lap > radioState.prevLap && !racer.finished) {
      if (isRankedRace && currentRank === 1 && racer.lap > radioState.leadLap) {
        radioState.leadLap = racer.lap;
        radioState.leadPending = true;
      }
      const lapsLeft = Number.isFinite(totalLaps) ? (totalLaps - racer.lap + 1) : Infinity;
      const seq = [];
      if (lapsLeft === 1) {
        // Final lap starting -> "Final lap..." then one of the final-lap hype lines
        seq.push('final-lap');
        seq.push(this._pickRandom('finalLapFollowup', RADIO_POOLS.finalLapFollowup));
      } else {
        if (lapsLeft === 2) {
          seq.push('two-more-laps');
        }
        if (racer.integrity < 30) {
          seq.push(this._pickRandom('finishLowIntegrity', RADIO_POOLS.finishLowIntegrity));
        } else if (racer.integrity > 85) {
          seq.push(this._pickRandom('finishHighIntegrity', RADIO_POOLS.finishHighIntegrity));
        }
      }
      if (seq.length > 0) {
        this.queueRadioClips(seq, pan, { interrupt: true, target });
      }
    }
    radioState.prevLap = racer.lap;

    if (racer.finished) {
      radioState.redlineTimer = 0;
      radioState.lugTimer = 0;
      radioState.prevRank = currentRank;
      return;
    }

    // 2. Position change callouts (10s repeat cooldown each)
    if (isRankedRace && remainingCount > 1 && currentRank != null) {
      if (radioState.prevRank !== null) {
        if (radioState.prevRank === 1 && currentRank > 1) {
          // Lost first place
          if (radioState.loseFirstCooldown <= 0) {
            this.queueRadioClips(['youve-been-overtaken'], pan, { target });
            radioState.loseFirstCooldown = 10;
          }
        } else if (radioState.prevRank > 1 && currentRank === 1) {
          // Gained first place
          if (radioState.gainFirstCooldown <= 0) {
            this.queueRadioClips(['youre-in-the-lead'], pan, { target });
            radioState.gainFirstCooldown = 10;
          }
        } else if (radioState.prevRank < remainingCount && currentRank === remainingCount) {
          // Dropped into last place
          if (radioState.lastPlaceCooldown <= 0) {
            this.queueRadioClips(['youre-dead-last'], pan, { target });
            radioState.lastPlaceCooldown = 10;
          }
        }
      }
      radioState.prevRank = currentRank;
    } else {
      radioState.prevRank = null;
    }

    // 3. Taking damage to below 25 integrity (no more than once every 10s)
    if (prevIntegrity !== null && typeof racer.integrity === 'number') {
      const rawDrop = prevIntegrity - racer.integrity;
      const takingDamage = (rawDrop - expectedBoostDrain) > 0.001;
      if (
        takingDamage &&
        racer.integrity < 25 &&
        racer.integrity > 0 &&
        radioState.lowIntegrityCooldown <= 0
      ) {
        const clip = this._pickRandom('lowIntegrity', RADIO_POOLS.lowIntegrity);
        this.queueRadioClips([clip], pan, { target });
        radioState.lowIntegrityCooldown = 10;
      }

      // 4. Brought up to 90 integrity in a pit strip (no more than once every 10s)
      const inPitRecharge =
        racer.recharging ||
        (racer.surface === SURFACE_TYPES.PIT_STRIP && racer.integrity > prevIntegrity);
      if (
        inPitRecharge &&
        prevIntegrity < 90 &&
        racer.integrity >= 90 &&
        radioState.pitToppedCooldown <= 0
      ) {
        const clip = this._pickRandom('pitTopped', RADIO_POOLS.pitTopped);
        this.queueRadioClips([clip], pan, { target });
        radioState.pitToppedCooldown = 10;
      }
    }

    // 5. Going wrong way (no more than once every 10s)
    if (racer.wrongWayAlert && radioState.wrongWayCooldown <= 0) {
      const clip = this._pickRandom('wrongWay', RADIO_POOLS.wrongWay);
      this.queueRadioClips([clip], pan, { target });
      radioState.wrongWayCooldown = 10;
    }

    // 6. Manual transmission shift reminders (10s repeat cooldown each)
    const isManual = racer.transmission === 'MANUAL';
    const rpm = clamp(racer.rpm ?? 0.14, 0, 1);
    const gear = racer.gear || 1;

    // Redlining for more than 3 seconds (in gears 1-4)
    if (isManual && !racer.inReverse && gear < 5 && rpm > 0.86) {
      radioState.redlineTimer += dt;
      if (radioState.redlineTimer > 3 && radioState.shiftUpCooldown <= 0) {
        this.queueRadioClips(['you-need-to-shift-up'], pan, { target });
        radioState.shiftUpCooldown = 10;
      }
    } else {
      radioState.redlineTimer = 0;
    }

    // Below 4k RPM while accelerator is pressed for 3 seconds (in gears 2-5)
    const rpmK = 1 + rpm * 7;
    if (isManual && !racer.inReverse && gear > 1 && throttle > 0.1 && rpmK < 4.0) {
      radioState.lugTimer += dt;
      if (radioState.lugTimer >= 3 && radioState.shiftDownCooldown <= 0) {
        this.queueRadioClips(['you-need-to-shift-down'], pan, { target });
        radioState.shiftDownCooldown = 10;
      }
    } else {
      radioState.lugTimer = 0;
    }
  }

  // -------------------------------------------------------------------------
  // Live Engine & Nearby Cars Update (called every frame)
  // -------------------------------------------------------------------------
  resetRaceTracking() {
    this.p1PrevGear = 1;
    this.p2PrevGear = 1;
    this.p1WasExploded = false;
    this.p2WasExploded = false;
    this.p1PrevIntegrity = null;
    this.p2PrevIntegrity = null;
    this.p1ImpactCooldown = 0;
    this.p2ImpactCooldown = 0;
    this.p1Radio = createPlayerRadioState();
    this.p2Radio = createPlayerRadioState();
    this.rivalTriggerCooldowns = createRivalCooldowns();
    this.p1RivalPassState.clear();
    this.p2RivalPassState.clear();
    this.rivalForfeitAnnounced.clear();
    this.stopRadio({ clearSubtitles: true });
    this.lastCountdownStep = null;
    this.preRaceBanterPlayed = false;
    this.p1RevHold = 0.14;
    this.p2RevHold = 0.14;
    this.gridRevs.reset();
    this._pauseBgm(true);
  }

  silenceEngines(timeConst = 0.05) {
    if (!this.ctx) return;
    this._silenceCarVoices(timeConst);
    this.stopSoundEmitters(timeConst);
  }

  /**
   * Game paused: silence the cars and hold emitters, night crickets and voicelines where
   * they are. updateRaceAudio() releases them on the first driving frame.
   */
  pauseRaceSounds(timeConst = 0.03) {
    this.pauseRadio();
    if (!this.ctx) return;
    this._silenceCarVoices(timeConst);
    const now = this.ctx.currentTime;
    for (const voice of this.emitterVoices.values()) holdSource(voice, now, timeConst);
    if (this.cricketVoice) holdSource(this.cricketVoice, now, timeConst);
  }

  _silenceCarVoices(timeConst) {
    const now = this.ctx.currentTime;
    if (this.p1Voice) this.p1Voice.silence(now, timeConst);
    if (this.p2Voice) this.p2Voice.silence(now, timeConst);
    if (this.p1Surface) this.p1Surface.silence(now, timeConst);
    if (this.p2Surface) this.p2Surface.silence(now, timeConst);
    for (const v of this.nearbyVoices) {
      v.silence(now, timeConst);
    }
  }

  // -------------------------------------------------------------------------
  // Map Sound Emitters (looping ambient sounds placed in the map editor)
  // -------------------------------------------------------------------------
  _loadEmitterSound(name) {
    if (this.emitterBuffers.has(name) || this.emitterLoads.has(name)) return;
    if (!this.ctx || typeof fetch !== 'function') return;
    const ctx = this.ctx;
    this.emitterLoads.add(name);
    fetch(SOUND_EMITTER_URL + encodeURIComponent(name))
      .then((res) => (res.ok ? res.arrayBuffer() : null))
      .then((arr) => (arr ? ctx.decodeAudioData(arr) : null))
      .then((buf) => this.emitterBuffers.set(name, buf || null))
      .catch(() => this.emitterBuffers.set(name, null))
      .finally(() => this.emitterLoads.delete(name));
  }

  _emittersFor(gameState) {
    const defs = gameState.track && gameState.track.mapDef ? gameState.track.mapDef.soundEmitters : null;
    if (defs !== this.emitterDefsSource) {
      this.emitterDefsSource = defs;
      this.emitterDefs = Array.isArray(defs)
        ? defs.map((d, i) => ({ ...normalizeSoundEmitterDef(d), id: (d && d.id) || `sound-${i + 1}` }))
        : [];
      this.stopSoundEmitters(0.05);
    }
    return this.emitterDefs;
  }

  _stopEmitterVoice(voice, now, timeConst = 0.08) {
    voice.gain.gain.setTargetAtTime(0, now, timeConst);
    try {
      voice.src.stop(now + timeConst * 6);
    } catch {
      // Ignore an already-stopped source
    }
  }

  stopSoundEmitters(timeConst = 0.08) {
    if (this.emitterVoices.size === 0) return;
    const now = this.ctx ? this.ctx.currentTime : 0;
    for (const voice of this.emitterVoices.values()) this._stopEmitterVoice(voice, now, timeConst);
    this.emitterVoices.clear();
  }

  /** `listeners`: [{ x, y, angle }] (camera yaw), one per local player. */
  _updateSoundEmitters(gameState, listeners, now) {
    const emitters = this._emittersFor(gameState);
    if (emitters.length === 0 || listeners.length === 0) {
      this.stopSoundEmitters();
      return;
    }

    const runtime = gameState && gameState.doodadRuntime;
    const heard = [];
    for (let i = 0; i < emitters.length; i++) {
      const e = emitters[i];
      const slot = runtime && Array.isArray(runtime.emitters) ? runtime.emitters[i] : null;
      const playingWanted = slot ? slot.playing : e.startOn;
      if (!playingWanted) continue;
      let best = null;
      for (const l of listeners) {
        const dx = e.x - l.x;
        const dy = e.y - l.y;
        const dist = Math.hypot(dx, dy);
        const gain = soundEmitterGain(e, dist);
        if (gain > 0.001 && (!best || gain > best.gain)) best = { gain, dx, dy, dist, angle: l.angle };
      }
      if (best) heard.push({ key: i, emitter: e, ...best });
    }
    heard.sort((a, b) => b.gain - a.gain);
    if (heard.length > MAX_EMITTER_VOICES) heard.length = MAX_EMITTER_VOICES;

    const playing = new Set();
    for (const h of heard) {
      this._loadEmitterSound(h.emitter.sound);
      const buffer = this.emitterBuffers.get(h.emitter.sound);
      if (!buffer) continue;
      let voice = this.emitterVoices.get(h.key);
      const wantLoop = runtime && runtime.emitters && runtime.emitters[h.key]
        ? Boolean(runtime.emitters[h.key].looping)
        : Boolean(h.emitter.looping);
      if (voice && (voice.buffer !== buffer || voice.looping !== wantLoop)) {
        this._stopEmitterVoice(voice, now);
        voice = null;
      }
      if (!voice) {
        const src = this.ctx.createBufferSource();
        src.buffer = buffer;
        src.loop = wantLoop;
        const gain = this.ctx.createGain();
        gain.gain.value = 0;
        src.connect(gain);
        let panner = null;
        if (typeof this.ctx.createStereoPanner === 'function') {
          panner = this.ctx.createStereoPanner();
          gain.connect(panner);
          panner.connect(this.sfxBus || this.masterGain);
        } else {
          gain.connect(this.sfxBus || this.masterGain);
        }
        // Random start point so several emitters playing the same file do not phase
        src.start(now, wantLoop ? Math.random() * buffer.duration : 0);
        voice = { src, gain, panner, buffer, looping: wantLoop };
        if (!wantLoop) {
          const key = h.key;
          src.onended = () => {
            const live = this.emitterVoices.get(key);
            if (live && live.src === src) this.emitterVoices.delete(key);
            const rt = gameState && gameState.doodadRuntime;
            if (rt && rt.emitters && rt.emitters[key]) rt.emitters[key].playing = false;
          };
        }
        this.emitterVoices.set(h.key, voice);
      }
      releaseSource(voice, now);
      playing.add(h.key);

      // Same stereo convention as nearby car engines
      const rx = -Math.sin(h.angle);
      const ry = Math.cos(h.angle);
      const pan = clamp(((h.dx * rx + h.dy * ry) / Math.max(16, h.dist)) * 0.85, -0.85, 0.85);
      voice.gain.gain.setTargetAtTime(h.gain * EMITTER_BASE_GAIN, now, 0.08);
      if (voice.panner) voice.panner.pan.setTargetAtTime(pan, now, 0.05);
    }

    for (const [key, voice] of this.emitterVoices) {
      if (playing.has(key)) continue;
      this._stopEmitterVoice(voice, now);
      this.emitterVoices.delete(key);
    }
  }

  _loadNightCrickets() {
    if (this.cricketBuffer || this.cricketLoad || !this.ctx || typeof fetch !== 'function') return;
    const ctx = this.ctx;
    this.cricketLoad = fetch(NIGHT_CRICKET_URL)
      .then((res) => (res.ok ? res.arrayBuffer() : null))
      .then((arr) => (arr ? ctx.decodeAudioData(arr) : null))
      .then((buf) => {
        this.cricketBuffer = buf || null;
      })
      .catch(() => {
        this.cricketBuffer = null;
      })
      .finally(() => {
        this.cricketLoad = null;
      });
  }

  stopNightCrickets(timeConst = 0.12) {
    const voice = this.cricketVoice;
    if (!voice) return;
    this.cricketVoice = null;
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    voice.gain.gain.setTargetAtTime(0, now, timeConst);
    try {
      voice.src.stop(now + timeConst * 6);
    } catch {
      // Ignore an already-stopped source
    }
  }

  _updateNightCrickets(gameState) {
    if (gameState && gameState.mode === 'PAUSED') return; // held by pauseRaceSounds
    const level = nightCricketLevel({
      sessionMode: gameState && gameState.sessionMode,
      mode: gameState && gameState.mode,
      weather: gameState && gameState.weather,
      daylight: gameState && gameState.clockDaylight,
    });
    const audible =
      level > 0.001 &&
      !this.muted &&
      !this.pageHidden &&
      this.ctx &&
      this.ctx.state === 'running';
    if (!audible) {
      this.stopNightCrickets();
      return;
    }
    this._loadNightCrickets();
    if (!this.cricketBuffer) return;
    const now = this.ctx.currentTime;
    if (!this.cricketVoice || this.cricketVoice.buffer !== this.cricketBuffer) {
      this.stopNightCrickets(0.04);
      const src = this.ctx.createBufferSource();
      src.buffer = this.cricketBuffer;
      src.loop = true;
      const gain = this.ctx.createGain();
      gain.gain.value = 0;
      src.connect(gain);
      gain.connect(this.sfxBus || this.masterGain);
      src.start(now);
      this.cricketVoice = { src, gain, buffer: this.cricketBuffer };
    }
    releaseSource(this.cricketVoice, now);
    this.cricketVoice.gain.gain.setTargetAtTime(level * NIGHT_CRICKET_GAIN, now, 0.35);
  }

  updateRaceAudio(gameState, p1Throttle = 0, p2Throttle = 0, dt = 1 / 60) {
    this._worldDriveSilent = Boolean(gameState && gameState.sessionMode === 'WORLD');
    this._updateNightCrickets(gameState);
    const healthNow = performance.now();
    if (this.ctx && !this.pageHidden && healthNow - this.lastHealthCheckAt >= 500) {
      this.lastHealthCheckAt = healthNow;
      if (this.ctx.state !== 'running') {
        this._requestAudioRecovery(`AudioContext state ${this.ctx.state}`);
      } else if (this._isAudioClockStalled()) {
        this._requestAudioRecovery('stalled AudioContext clock');
      }
    }
    this._updateRaceBgm(gameState);
    if (!this.ctx || !this.p1Voice) return;
    const now = this.ctx.currentTime;

    const isRaceActive =
      !this.muted &&
      !this.pageHidden &&
      this.ctx.state === 'running' &&
      (gameState.mode === 'RACING' || gameState.mode === 'COUNTDOWN');

    if (!isRaceActive) {
      if (gameState.mode === 'PAUSED') {
        this.pauseRaceSounds(0.06);
        // An online race runs on behind its menu, so a held line would come back stale.
        if (gameState.sessionMode === 'ONLINE') this.stopRadio();
      } else {
        this.silenceEngines(0.06);
        this.stopRadio({ clearSubtitles: true });
        this.lastCountdownStep = null;
        this.preRaceBanterPlayed = false;
        this.p1PrevIntegrity = null;
        this.p2PrevIntegrity = null;
        this.p1ImpactCooldown = 0;
        this.p2ImpactCooldown = 0;
        this.p1Radio = createPlayerRadioState();
        this.p2Radio = createPlayerRadioState();
        this.rivalTriggerCooldowns = createRivalCooldowns();
        this.p1RivalPassState.clear();
        this.p2RivalPassState.clear();
        this.rivalForfeitAnnounced.clear();
      }
      this._syncRadioSubtitles(gameState);
      return;
    }

    this.resumeRadio();
    this._tickRadioSubtitles(dt);
    if (gameState.mode === 'RACING') {
      for (const k of Object.keys(this.rivalTriggerCooldowns)) {
        if (this.rivalTriggerCooldowns[k] > 0) {
          this.rivalTriggerCooldowns[k] = Math.max(0, this.rivalTriggerCooldowns[k] - dt);
        }
      }
    }

    // Pre-race banter hold, then countdown 16-bit beeps (3, 2, 1, GO!)
    if (gameState.mode === 'COUNTDOWN' && gameState.countdownTimer > RACE_COUNTDOWN_SEC) {
      if (!this.preRaceBanterPlayed && gameState.countdownTimer <= RACE_COUNTDOWN_SEC + PRE_RACE_BANTER_SEC) {
        this.preRaceBanterPlayed = true;
        this.queueRadioClips([this._pickRandom('preRaceBanter', preRaceBanterPool(gameState.racers))]);
      }
    } else if (gameState.mode === 'COUNTDOWN') {
      const step = gameState.countdownTimer > 0 ? Math.ceil(gameState.countdownTimer) : 0;
      if (step !== this.lastCountdownStep) {
        this.lastCountdownStep = step;
        this.playCountdown(step);
      }
    } else {
      this.lastCountdownStep = null;
    }

    const p1 = gameState.player;
    const p2 = gameState.player2Active ? gameState.player2 : null;
    const isCountdown = gameState.mode === 'COUNTDOWN';
    const totalLaps = gameState.totalLaps;
    const racers = gameState.racers || [];
    const remainingCount = racers.reduce((acc, r) => acc + (r && !r.exploded ? 1 : 0), 0);
    const isRankedRace = gameState.sessionMode !== 'TIME_TRIAL' && remainingCount > 1;
    const getDisplayRank = (r) => (
      remainingCount > 0 ? Math.min(r.rank || 1, remainingCount) : (r.rank || 1)
    );

    // --- Player 1 Engine ---
    if (p1 && !p1.exploded) {
      this.p1ImpactCooldown = Math.max(0, this.p1ImpactCooldown - dt);
      const p1Pan = p2 ? -0.35 : 0;
      const p1Rank = getDisplayRank(p1);
      if (isCountdown) {
        const targetRev = p1Throttle > 0.1 ? 0.56 : 0.14;
        this.p1RevHold += (targetRev - this.p1RevHold) * Math.min(1, 10 * dt);
        this.p1PrevIntegrity = p1.integrity;
        this.p1Radio.prevLap = p1.lap;
        this.p1Radio.prevRank = isRankedRace ? p1Rank : null;
      } else {
        this.p1RevHold = p1.rpm ?? 0.14;
        if (p1.gear !== this.p1PrevGear) {
          this.playShift(p1.gear > this.p1PrevGear);
          this.p1PrevGear = p1.gear;
        }
        const prevP1Integrity = this.p1PrevIntegrity;
        const p1WearMit = 1.0 - clamp(p1.spec?.wearArmor ?? 0, 0, 0.70);
        const expectedBoostDrain = p1.manualBoosting ? MANUAL_BOOST_WEAR_RATE * p1WearMit * dt : 0;
        const expectedDriftDrain = (p1.wasDrifting && !p1.airborne)
          ? computeDriftWearRate(p1.spec?.weightFactor ?? 1.0, p1.speed, p1.spec?.wearArmor ?? 0) * dt
          : 0;
        if (prevP1Integrity !== null && typeof p1.integrity === 'number') {
          const rawDrop = prevP1Integrity - p1.integrity;
          const suddenLoss = rawDrop - expectedBoostDrain - expectedDriftDrain;
          const impactThreshold = Math.max(1.4, 24 * dt);
          if (suddenLoss >= impactThreshold && this.p1ImpactCooldown <= 0) {
            this.playImpact(suddenLoss, p1Pan);
            this.p1ImpactCooldown = 0.08;
          }
        }
        this._updatePlayerRadio(
          p1,
          this.p1Radio,
          prevP1Integrity,
          expectedBoostDrain,
          totalLaps,
          p1Throttle,
          p1Rank,
          remainingCount,
          isRankedRace,
          p1Pan,
          dt,
          'p1'
        );
        if (isRankedRace) this._updateLeadRadio(p1, this.p1Radio, racers, p1Rank, p1Pan, 'p1');
        this.p1PrevIntegrity = p1.integrity;
      }

      const p1EngineBroken = Boolean(p1.spec && p1.spec.engineBroken);
      const p1Boosting = !isCountdown && (p1.boostTimer > 0 || p1.manualBoosting);
      if (p1EngineBroken) {
        this.p1Voice.silence(now, 0.04);
      } else {
        const p1Vol = isCountdown ? (0.14 + (this.p1RevHold - 0.14) * 0.16) : (0.19 + clamp(this.p1RevHold, 0, 1) * 0.14);
        this.p1Voice.setSound(engineSoundFor(p1));
        this.p1Voice.update({
          rpm: this.p1RevHold,
          damage: isCountdown ? 0 : engineDamageFor(p1),
          speed: engineSpeedFor(p1),
          gear: p1.gear || 1,
          isBoosting: p1Boosting,
          throttle: p1Throttle,
          volume: p1Vol,
          pan: p1Pan,
          doppler: 1.0,
          pitchMult: 1.0,
          distMuffle: 1.0,
        }, now);
      }
      if (this.p1Surface) {
        if (isCountdown) this.p1Surface.silence(now, 0.04);
        else this.p1Surface.update(p1, p1Pan, dt, now);
      }
      this.p1WasExploded = false;
    } else {
      if (p1 && p1.exploded && !this.p1WasExploded) {
        this.p1WasExploded = true;
        this.playExplosion();
      }
      this.p1PrevIntegrity = p1 ? p1.integrity : null;
      this.p1Voice.silence(now, 0.04);
      if (this.p1Surface) this.p1Surface.silence(now, 0.04);
    }

    // --- Player 2 Engine (Split-Screen) ---
    if (p2 && !p2.exploded) {
      this.p2ImpactCooldown = Math.max(0, this.p2ImpactCooldown - dt);
      const p2Rank = getDisplayRank(p2);
      if (isCountdown) {
        const targetRev = p2Throttle > 0.1 ? 0.56 : 0.14;
        this.p2RevHold += (targetRev - this.p2RevHold) * Math.min(1, 10 * dt);
        this.p2PrevIntegrity = p2.integrity;
        this.p2Radio.prevLap = p2.lap;
        this.p2Radio.prevRank = isRankedRace ? p2Rank : null;
      } else {
        this.p2RevHold = p2.rpm ?? 0.14;
        if (p2.gear !== this.p2PrevGear) {
          this.playShift(p2.gear > this.p2PrevGear);
          this.p2PrevGear = p2.gear;
        }
        const prevP2Integrity = this.p2PrevIntegrity;
        const p2WearMit = 1.0 - clamp(p2.spec?.wearArmor ?? 0, 0, 0.70);
        const expectedBoostDrain = p2.manualBoosting ? MANUAL_BOOST_WEAR_RATE * p2WearMit * dt : 0;
        const expectedDriftDrain = (p2.wasDrifting && !p2.airborne)
          ? computeDriftWearRate(p2.spec?.weightFactor ?? 1.0, p2.speed, p2.spec?.wearArmor ?? 0) * dt
          : 0;
        if (prevP2Integrity !== null && typeof p2.integrity === 'number') {
          const rawDrop = prevP2Integrity - p2.integrity;
          const suddenLoss = rawDrop - expectedBoostDrain - expectedDriftDrain;
          const impactThreshold = Math.max(1.4, 24 * dt);
          if (suddenLoss >= impactThreshold && this.p2ImpactCooldown <= 0) {
            this.playImpact(suddenLoss, 0.35);
            this.p2ImpactCooldown = 0.08;
          }
        }
        this._updatePlayerRadio(
          p2,
          this.p2Radio,
          prevP2Integrity,
          expectedBoostDrain,
          totalLaps,
          p2Throttle,
          p2Rank,
          remainingCount,
          isRankedRace,
          0.35,
          dt,
          'p2'
        );
        if (isRankedRace) this._updateLeadRadio(p2, this.p2Radio, racers, p2Rank, 0.35, 'p2');
        this.p2PrevIntegrity = p2.integrity;
      }

      const p2EngineBroken = Boolean(p2.spec && p2.spec.engineBroken);
      const p2Boosting = !isCountdown && (p2.boostTimer > 0 || p2.manualBoosting);
      if (p2EngineBroken) {
        this.p2Voice.silence(now, 0.04);
      } else {
        const p2Vol = isCountdown ? (0.13 + (this.p2RevHold - 0.14) * 0.14) : (0.18 + clamp(this.p2RevHold, 0, 1) * 0.13);
        this.p2Voice.setSound(engineSoundFor(p2));
        this.p2Voice.update({
          rpm: this.p2RevHold,
          damage: isCountdown ? 0 : engineDamageFor(p2),
          speed: engineSpeedFor(p2),
          gear: p2.gear || 1,
          isBoosting: p2Boosting,
          throttle: p2Throttle,
          volume: p2Vol,
          pan: 0.35,
          doppler: 1.0,
          pitchMult: 1.06,
          distMuffle: 1.0,
        }, now);
      }
      if (this.p2Surface) {
        if (isCountdown) this.p2Surface.silence(now, 0.04);
        else this.p2Surface.update(p2, 0.35, dt, now);
      }
      this.p2WasExploded = false;
    } else {
      if (p2 && p2.exploded && !this.p2WasExploded) {
        this.p2WasExploded = true;
        this.playExplosion();
      }
      this.p2PrevIntegrity = p2 ? p2.integrity : null;
      this.p2Voice.silence(now, 0.04);
      if (this.p2Surface) this.p2Surface.silence(now, 0.04);
    }

    // --- Subordinate Rival Radio Callouts (Pass / Overtake & Forfeit) ---
    if (gameState.sessionMode !== 'TIME_TRIAL' && gameState.sessionMode !== 'WORLD' && racers.length > 1) {
      const p1Pan = p2 ? -0.35 : 0;
      if (p1 && !p1.exploded) {
        this._updateRivalPassRadio(p1, racers, this.p1RivalPassState, p1, p2, p1Pan, 'p1', isCountdown);
      }
      if (p2 && !p2.exploded) {
        this._updateRivalPassRadio(p2, racers, this.p2RivalPassState, p1, p2, 0.35, 'p2', isCountdown);
      }
      if (!isCountdown) {
        for (let i = 0; i < racers.length; i++) {
          const r = racers[i];
          if (!r || r === p1 || r === p2 || isHumanRacer(r)) continue;
          if (r.exploded && r.dnfReason !== 'quit' && !this.rivalForfeitAnnounced.has(r.id)) {
            this.rivalForfeitAnnounced.add(r.id);
            this.triggerRivalRadio('forfeit', r, 0, 'p1');
          }
        }
      }
    }

    // --- Nearby Cars (Spatial Stereo + Doppler + Distance Attenuation) ---
    const nearbyCandidates = [];

    for (let i = 0; i < racers.length; i++) {
      const other = racers[i];
      if (!other || other === p1 || other === p2 || other.exploded) continue;

      // Pick nearest active human listener
      let listener = p1;
      let camAngle = gameState.camera ? gameState.camera.angle : (p1 ? p1.heading : 0);
      if (p2 && (!p1 || p1.exploded)) {
        listener = p2;
        camAngle = gameState.camera2 ? gameState.camera2.angle : p2.heading;
      } else if (p1 && p2) {
        const d1 = Math.hypot(other.x - p1.x, other.y - p1.y);
        const d2 = Math.hypot(other.x - p2.x, other.y - p2.y);
        if (d2 < d1) {
          listener = p2;
          camAngle = gameState.camera2 ? gameState.camera2.angle : p2.heading;
        }
      }
      if (!listener) continue;

      const dx = other.x - listener.x;
      const dy = other.y - listener.y;
      const dist = Math.hypot(dx, dy);
      if (dist >= MAX_HEAR_DIST) continue;

      nearbyCandidates.push({ other, listener, camAngle, dx, dy, dist });
    }

    nearbyCandidates.sort((a, b) => a.dist - b.dist);

    for (let i = 0; i < this.nearbyVoices.length; i++) {
      const voice = this.nearbyVoices[i];
      const item = nearbyCandidates[i];
      if (!item) {
        voice.silence(now, 0.06);
        continue;
      }

      const { other, listener, camAngle, dx, dy, dist } = item;
      const normDist = clamp(dist / MAX_HEAR_DIST, 0, 1);
      const proximity = Math.pow(1 - normDist, 1.8);
      // Bots rev on the grid, each in its own style; other humans' throttles are not known here
      const gridRev = isCountdown && !isHumanRacer(other)
        ? this.gridRevs.update(other.id, dt, gameState.countdownTimer)
        : null;
      const gridRpm = gridRev ? gridRev.rpm : GRID_IDLE_RPM;
      const baseVol = isCountdown ? 0.11 + (gridRpm - GRID_IDLE_RPM) * 0.14 : 0.24;
      const vol = proximity * baseVol;

      // Stereo pan relative to listener camera facing
      const rx = -Math.sin(camAngle);
      const ry = Math.cos(camAngle);
      const pan = clamp(((dx * rx + dy * ry) / Math.max(16, dist)) * 0.85, -0.85, 0.85);

      // 16-bit Doppler shift based on relative radial speed
      let doppler = 1.0;
      if (!isCountdown && dist > 1) {
        const ux = dx / dist;
        const uy = dy / dist;
        const relVel = (other.vx - listener.vx) * ux + (other.vy - listener.vy) * uy;
        doppler = clamp(1.0 - relVel / 340, 0.78, 1.24);
      }

      const pitchMult = RIVAL_PITCH_MULTS[(other.index || 0) % RIVAL_PITCH_MULTS.length];
      const distMuffle = 0.35 + proximity * 0.65;

      if (other.spec && other.spec.engineBroken) {
        voice.silence(now, 0.06);
        continue;
      }

      voice.setSound(engineSoundFor(other));
      voice.update({
        rpm: isCountdown ? gridRpm : (other.rpm ?? 0.2),
        damage: isCountdown ? 0 : engineDamageFor(other),
        speed: engineSpeedFor(other),
        gear: other.gear || 1,
        isBoosting: !isCountdown && (other.boostTimer > 0 || other.manualBoosting),
        throttle: isCountdown ? (gridRev ? gridRev.throttle : 0) : 0.8,
        volume: vol,
        pan,
        doppler,
        pitchMult,
        distMuffle,
      }, now);
    }

    // --- Map Sound Emitters ---
    const listeners = [];
    if (p1) listeners.push({ x: p1.x, y: p1.y, angle: gameState.camera ? gameState.camera.angle : p1.heading });
    if (p2) listeners.push({ x: p2.x, y: p2.y, angle: gameState.camera2 ? gameState.camera2.angle : p2.heading });
    this._updateSoundEmitters(gameState, listeners, now);

    this._syncRadioSubtitles(gameState);
  }
}
