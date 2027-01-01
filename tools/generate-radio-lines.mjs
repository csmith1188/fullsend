#!/usr/bin/env node
// Generates lo-fi 16-bit radio voice callouts using Windows SpeechSynthesizer
// (SAPI5 or OneCore WinRT voices) + a 16-bit SNES/Genesis-style radio DSP chain.
//
// Usage:
//   node tools/generate-radio-lines.mjs
//   node tools/generate-radio-lines.mjs --rival
//   node tools/generate-radio-lines.mjs --banter
//   node tools/generate-radio-lines.mjs --lead
//   node tools/generate-radio-lines.mjs --list-presets
//   node tools/generate-radio-lines.mjs --preset david --text "It's nice to meet you" --name test-david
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

export const VOICE_PRESETS = {
  zira: {
    label: 'Zira (Female — Default Spotter)',
    engine: 'sapi',
    voice: 'Microsoft Zira Desktop',
    rate: 2,
    pitch: 1.0,
    formant: 1.0,
    dsp: { hpFreq: 390, lpFreq: 2900, peakFreq: 1650, peakQ: 1.35, peakGainDb: 5.5, drive: 2.55 },
  },
  david: {
    label: 'David (Male — Classic Crew Chief)',
    engine: 'onecore',
    voice: 'Microsoft David',
    speakingRate: 1.15,
    pitch: 1.0,
    formant: 1.0,
    dsp: { hpFreq: 320, lpFreq: 2850, peakFreq: 1500, peakQ: 1.25, peakGainDb: 5.0, drive: 2.5 },
  },
  mark: {
    label: 'Mark (Male — Crisp Race Engineer)',
    engine: 'onecore',
    voice: 'Microsoft Mark',
    speakingRate: 1.15,
    pitch: 1.0,
    formant: 1.0,
    dsp: { hpFreq: 350, lpFreq: 3000, peakFreq: 1750, peakQ: 1.3, peakGainDb: 5.5, drive: 2.4 },
  },
  gravel: {
    label: 'Gravel (Male — Deep Veteran Baritone)',
    engine: 'onecore',
    voice: 'Microsoft David',
    speakingRate: 1.22,
    pitch: 0.78,
    formant: 0.90,
    dsp: {
      hpFreq: 250,
      lpFreq: 2550,
      warmFreq: 420,
      warmGainDb: 3.5,
      peakFreq: 1350,
      peakQ: 1.2,
      peakGainDb: 4.5,
      drive: 3.1,
    },
  },
  ace: {
    label: 'Ace (Male — Young Energetic Tenor)',
    engine: 'onecore',
    voice: 'Microsoft Mark',
    speakingRate: 1.16,
    pitch: 1.14,
    formant: 1.06,
    dsp: { hpFreq: 410, lpFreq: 3150, peakFreq: 1950, peakQ: 1.35, peakGainDb: 6.0, drive: 2.3 },
  },
  // Villains. Each follows the character's voice direction, quoted in its comment.
  // "Smooth, icy female voice; polished and contemptuous."
  viper: {
    label: 'Veronica "Viper" Lane (Female — Smooth, Icy)',
    engine: 'onecore',
    voice: 'Microsoft Zira',
    speakingRate: 1.0,
    pitch: 0.90,
    formant: 0.97,
    dsp: { hpFreq: 300, lpFreq: 3300, peakFreq: 1800, peakQ: 1.0, peakGainDb: 3.0, drive: 1.6 },
  },
  // "Quick, sly, slightly nasal male voice; smug until outsmarted."
  shortcut: {
    label: 'Miles "Shortcut" Cutter (Male — Quick, Nasal)',
    engine: 'onecore',
    voice: 'Microsoft Mark',
    speakingRate: 1.32,
    pitch: 0.97,
    formant: 1.05,
    dsp: { hpFreq: 430, lpFreq: 2600, peakFreq: 1500, peakQ: 1.3, peakGainDb: 3.5, drive: 2.2, nasal: 0.8 },
  },
  // "Raspy, rowdy rural male voice; gleefully destructive."
  wrecker: {
    label: 'Rusty "Wrecker" Rutt (Male — Raspy, Rowdy)',
    engine: 'onecore',
    voice: 'Microsoft David',
    speakingRate: 1.25,
    pitch: 1.12,
    formant: 0.98,
    dsp: { hpFreq: 300, lpFreq: 3000, peakFreq: 1450, peakQ: 1.1, peakGainDb: 5.0, drive: 3.6, rasp: 0.55 },
  },
  // "Low, measured, imposing male voice; curt and unflappable."
  ironclad: {
    label: 'Mack "Ironclad" Steele (Male — Low, Measured)',
    engine: 'onecore',
    voice: 'Microsoft Mark',
    speakingRate: 0.98,
    pitch: 0.60,
    formant: 0.87,
    dsp: { hpFreq: 220, lpFreq: 2600, warmFreq: 300, warmGainDb: 4.0, peakFreq: 1300, peakQ: 1.1, peakGainDb: 3.5, drive: 1.9 },
  },
};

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

  // Part break results in DEAD (no power/torque output, or locked steering)
  { name: 'done-today', text: "Looks like we're done today" },
  { name: 'not-gonna-go', text: "She's not gonna go any further" },
  { name: 'send-a-tow', text: "We'll send in a tow for you." },
  { name: 'pack-it-up', text: "Pack it up. It's over." },
];

// Optional per-line `delivery` scales the preset's speaking rate and pitch for that one line.
export const RIVAL_RADIO_LINES = [
  // Passes you
  { preset: 'gravel', name: 'rival-gravel-passes-you', text: 'Get outta my way!' },
  { preset: 'david', name: 'rival-david-passes-you', text: 'Eat my dust!' },
  { preset: 'mark', name: 'rival-mark-passes-you', text: 'Better luck next time.' },
  { preset: 'ace', name: 'rival-ace-passes-you', text: 'See ya never!' },

  // Pass them
  { preset: 'gravel', name: 'rival-gravel-pass-them', text: "I'm coming for ya!" },
  { preset: 'david', name: 'rival-david-pass-them', text: 'Get back here!' },
  { preset: 'mark', name: 'rival-mark-pass-them', text: 'Ah dang!' },
  { preset: 'ace', name: 'rival-ace-pass-them', text: 'Hmph!' },

  // You hit them (more damage to them than to you)
  { preset: 'gravel', name: 'rival-gravel-you-hit-them', text: "You'll pay for that!" },
  { preset: 'david', name: 'rival-david-you-hit-them', text: 'Watch it, pal!' },
  { preset: 'mark', name: 'rival-mark-you-hit-them', text: 'Watch the sportsmanship!' },
  { preset: 'ace', name: 'rival-ace-you-hit-them', text: 'I just had this wrapped!' },

  // They hit you (more damage to you than to them)
  { preset: 'gravel', name: 'rival-gravel-they-hit-you', text: 'See you in hell!' },
  { preset: 'david', name: 'rival-david-they-hit-you', text: 'Have fun fixing that!' },
  { preset: 'mark', name: 'rival-mark-they-hit-you', text: 'Sorry about that!' },
  { preset: 'ace', name: 'rival-ace-they-hit-you', text: 'Get off the road!' },

  // They forfeit
  { preset: 'gravel', name: 'rival-gravel-forfeit', text: 'Goddammit!' },
  { preset: 'david', name: 'rival-david-forfeit', text: 'Not another one!' },
  { preset: 'mark', name: 'rival-mark-forfeit', text: 'I did my best.' },
  { preset: 'ace', name: 'rival-ace-forfeit', text: 'My beautiful car!' },

  // The four villains
  { preset: 'viper', name: 'rival-viper-passes-you', text: "That's what a racing line looks like." },
  { preset: 'viper', name: 'rival-viper-pass-them', text: 'Enjoy your little moment.' },
  { preset: 'viper', name: 'rival-viper-you-hit-them', text: "Don't scratch what you can't afford!" },
  { preset: 'viper', name: 'rival-viper-they-hit-you', text: 'Oops. Was that your line?' },
  { preset: 'viper', name: 'rival-viper-forfeit', text: "Somebody's going to pay for this.", delivery: { speed: 0.88, pitch: 0.95 } },
  { preset: 'shortcut', name: 'rival-shortcut-passes-you', text: 'Took the long way, huh?' },
  { preset: 'shortcut', name: 'rival-shortcut-pass-them', text: 'Who showed you that line?!', delivery: { speed: 1.05, pitch: 1.1 } },
  { preset: 'shortcut', name: 'rival-shortcut-you-hit-them', text: 'Hey! Cheap shot!', delivery: { speed: 1.05, pitch: 1.1 } },
  { preset: 'shortcut', name: 'rival-shortcut-they-hit-you', text: 'No rule against that, right?' },
  { preset: 'shortcut', name: 'rival-shortcut-forfeit', text: 'No fair!', delivery: { speed: 0.95, pitch: 1.12 } },
  { preset: 'wrecker', name: 'rival-wrecker-passes-you', text: "Enjoy the loser's bracket!" },
  { preset: 'wrecker', name: 'rival-wrecker-pass-them', text: 'Get back here you little rat!', delivery: { speed: 1.1, pitch: 1.08 } },
  { preset: 'wrecker', name: 'rival-wrecker-you-hit-them', text: 'Hey! I needed that part!', delivery: { speed: 1.08, pitch: 1.08 } },
  { preset: 'wrecker', name: 'rival-wrecker-they-hit-you', text: "That's one for the scrap pile!", delivery: { speed: 1.08, pitch: 1.06 } },
  { preset: 'wrecker', name: 'rival-wrecker-forfeit', text: "Aw, she was just gettin' warmed up!" },
  { preset: 'ironclad', name: 'rival-ironclad-passes-you', text: 'Move or get moved.' },
  { preset: 'ironclad', name: 'rival-ironclad-pass-them', text: 'Temporary setback.', delivery: { speed: 0.92 } },
  { preset: 'ironclad', name: 'rival-ironclad-you-hit-them', text: 'That was a mistake.' },
  { preset: 'ironclad', name: 'rival-ironclad-they-hit-you', text: 'The big dogs are playing.' },
  { preset: 'ironclad', name: 'rival-ironclad-forfeit', text: "This ain't surrender.", delivery: { speed: 0.9 } },
];

// Played during the pre-race hold in Contest & Tournament races
export const BANTER_RADIO_LINES = [
  { preset: 'zira', name: 'banter-pit-girl', text: "Let's show them what Team CVG can do." },
  { preset: 'gravel', name: 'banter-gravel', text: 'Just stay out of my way.' },
  { preset: 'david', name: 'banter-david', text: "I'll be happy just to make it in one piece." }, // Dusty
  { preset: 'mark', name: 'banter-mark', text: "Let's have fun out there." },
  { preset: 'ace', name: 'banter-ace', text: "You're gonna get smoked." },
  { preset: 'viper', name: 'banter-viper', text: 'Try to look competitive, darling.' },
  { preset: 'shortcut', name: 'banter-shortcut', text: 'You read the rules. I read the map.' },
  { preset: 'wrecker', name: 'banter-wrecker', text: "Hope y'all brought spare parts!" },
  { preset: 'ironclad', name: 'banter-ironclad', text: "I don't yield. Understand?" },
];

// "You are about X seconds ahead" pieces plus follow-ups. `segment` clips are joined into one
// transmission in-game, so only its outer ends get the mic click ('start') and squelch tail ('end').
export const LEAD_RADIO_LINES = [
  { preset: 'zira', name: 'lead-you-are-about', text: 'You are about', segment: 'start' },
  { preset: 'zira', name: 'num-1', text: 'One', segment: 'mid' },
  { preset: 'zira', name: 'num-2', text: 'Two', segment: 'mid' },
  { preset: 'zira', name: 'num-3', text: 'Three', segment: 'mid' },
  { preset: 'zira', name: 'num-4', text: 'Four', segment: 'mid' },
  { preset: 'zira', name: 'num-5', text: 'Five', segment: 'mid' },
  { preset: 'zira', name: 'num-6', text: 'Six', segment: 'mid' },
  { preset: 'zira', name: 'num-7', text: 'Seven', segment: 'mid' },
  { preset: 'zira', name: 'num-8', text: 'Eight', segment: 'mid' },
  { preset: 'zira', name: 'num-9', text: 'Nine', segment: 'mid' },
  { preset: 'zira', name: 'num-10', text: 'Ten', segment: 'mid' },
  { preset: 'zira', name: 'lead-second-ahead', text: 'second ahead.', segment: 'end' },
  { preset: 'zira', name: 'lead-seconds-ahead', text: 'seconds ahead.', segment: 'end' },
  { preset: 'zira', name: 'hold-them-off', text: 'Hold them off!' },
  { preset: 'zira', name: 'you-have-some-time', text: 'You have some time.' },
  { preset: 'zira', name: 'bring-it-home', text: 'Bring it home!' },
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
    preset: null,
    rival: false,
    banter: false,
    lead: false,
    listPresets: false,
    engine: null,
    voice: null,
    rate: null,
    speakingRate: null,
    pitch: null,
    formant: null,
    outDir: DEFAULT_OUT_DIR,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--text' && argv[i + 1]) opts.text = argv[++i];
    else if (arg === '--name' && argv[i + 1]) opts.name = argv[++i];
    else if (arg === '--preset' && argv[i + 1]) opts.preset = argv[++i].toLowerCase();
    else if (arg === '--rival') opts.rival = true;
    else if (arg === '--banter') opts.banter = true;
    else if (arg === '--lead') opts.lead = true;
    else if (arg === '--list-presets') opts.listPresets = true;
    else if (arg === '--engine' && argv[i + 1]) opts.engine = argv[++i].toLowerCase();
    else if (arg === '--voice' && argv[i + 1]) opts.voice = argv[++i];
    else if (arg === '--rate' && argv[i + 1]) opts.rate = Number(argv[++i]);
    else if (arg === '--speaking-rate' && argv[i + 1]) opts.speakingRate = Number(argv[++i]);
    else if (arg === '--pitch' && argv[i + 1]) opts.pitch = Number(argv[++i]);
    else if (arg === '--formant' && argv[i + 1]) opts.formant = Number(argv[++i]);
    else if (arg === '--out' && argv[i + 1]) opts.outDir = path.resolve(process.cwd(), argv[++i]);
  }
  return opts;
}

// Synthesize one or more lines using Windows SAPI5 (System.Speech)
function synthesizeRawWavsSapi(jobs, voice, rate, tmpDir) {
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

// Synthesize one or more lines using Windows OneCore (WinRT Windows.Media.SpeechSynthesis)
// Supports Microsoft David, Microsoft Mark, Microsoft Zira + native AudioPitch & SpeakingRate
function synthesizeRawWavsOneCore(jobs, voice, speakingRate, pitch, tmpDir) {
  const manifestPath = path.join(tmpDir, 'tts-jobs.json');
  const psScriptPath = path.join(tmpDir, 'run-tts-onecore.ps1');

  const manifest = jobs.map((j) => ({
    text: j.text,
    rawPath: j.rawPath,
  }));
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');

  const safeVoice = voice.replace(/'/g, "''");
  const safeManifest = manifestPath.replace(/'/g, "''");
  const clampedRate = Math.max(0.5, Math.min(6.0, Number.isFinite(speakingRate) ? speakingRate : 1.15));
  const clampedPitch = Math.max(0.5, Math.min(2.0, Number.isFinite(pitch) ? pitch : 1.0));

  const psScript = `
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' })[0]
function Await($WinRtTask, $ResultType) {
  $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
  $netTask = $asTask.Invoke($null, @($WinRtTask))
  $netTask.Wait(-1) | Out-Null
  $netTask.Result
}
[Windows.Media.SpeechSynthesis.SpeechSynthesizer, Windows.Media.SpeechSynthesis, ContentType=WindowsRuntime] | Out-Null

$jobs = Get-Content -Raw -Path '${safeManifest}' | ConvertFrom-Json
$synth = New-Object Windows.Media.SpeechSynthesis.SpeechSynthesizer
$chosen = [Windows.Media.SpeechSynthesis.SpeechSynthesizer]::AllVoices | Where-Object { $_.DisplayName -eq '${safeVoice}' -or $_.Id -like '*${safeVoice}*' } | Select-Object -First 1
if (-not $chosen) {
  throw "OneCore voice not found: ${safeVoice}"
}
$synth.Voice = $chosen
$synth.Options.SpeakingRate = ${clampedRate}
$synth.Options.AudioPitch = ${clampedPitch}
$synth.Options.AudioVolume = 1.0

foreach ($job in $jobs) {
  $stream = Await ($synth.SynthesizeTextToStreamAsync($job.text)) ([Windows.Media.SpeechSynthesis.SpeechSynthesisStream])
  $netStream = [System.IO.WindowsRuntimeStreamExtensions]::AsStreamForRead($stream)
  $fs = [System.IO.File]::Create($job.rawPath)
  try {
    $netStream.CopyTo($fs)
  } finally {
    $fs.Dispose()
    $netStream.Dispose()
    $stream.Dispose()
  }
}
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

// Linear resampling to SAMPLE_RATE (22050 Hz) with optional formant/pitch speed factor.
// formantShift < 1.0 deepens vocal-tract formants & pitch; > 1.0 tightens/raises them.
function resampleForRadio(samples, inSampleRate, targetSampleRate, formantShift = 1.0) {
  const step = (inSampleRate / targetSampleRate) * formantShift;
  if (Math.abs(step - 1) < 1e-6) return samples;
  const outLen = Math.max(1, Math.floor((samples.length - 1) / step));
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const pos = i * step;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const s0 = samples[idx] ?? 0;
    const s1 = samples[idx + 1] ?? s0;
    out[i] = s0 + (s1 - s0) * frac;
  }
  return out;
}

/**
 * Roughens a voice: its level flutters at a fast, uneven rate (about 35 to 75 Hz), like a hoarse
 * throat. `amount` is 0..1. Seeded by the clip name, so a clip always comes out the same.
 */
function applyRasp(samples, sampleRate, amount, seedKey) {
  let seed = hashSeed(`rasp:${seedKey}`);
  const rand = () => {
    const bit = ((seed >> 0) ^ (seed >> 2) ^ (seed >> 3) ^ (seed >> 5)) & 1;
    seed = (seed >> 1) | (bit << 15);
    return (seed & 0xFFFF) / 65536;
  };
  const out = new Float32Array(samples.length);
  let phase = 0;
  let step = 0;
  let depth = 0;
  for (let i = 0; i < samples.length; i++) {
    if (i === 0 || phase >= 1) {
      phase = phase >= 1 ? phase - 1 : 0;
      step = (35 + rand() * 40) / sampleRate;
      depth = amount * (0.6 + rand() * 0.4);
    }
    out[i] = samples[i] * (1 - depth * (0.5 - 0.5 * Math.cos(2 * Math.PI * phase)));
    phase += step;
  }
  return out;
}

function processRadio16Bit(rawPath, outPath, seedKey, voiceProfile = {}, segment = null) {
  const { sampleRate: inSampleRate, samples: rawInput } = readMonoWav(rawPath);
  const formantShift = Number.isFinite(voiceProfile.formant) ? voiceProfile.formant : 1.0;
  const dsp = {
    hpFreq: 390,
    lpFreq: 2900,
    warmFreq: null,
    warmGainDb: 0,
    peakFreq: 1650,
    peakQ: 1.35,
    peakGainDb: 5.5,
    drive: 2.55,
    rasp: 0, // 0..1 hoarse flutter
    nasal: 0, // 0..1 pinched, through-the-nose tone
    ...(voiceProfile.dsp || {}),
  };

  // Resample to canonical 22050 Hz + optional formant/vocal-tract shift
  const raw = resampleForRadio(rawInput, inSampleRate, SAMPLE_RATE, formantShift);
  const sampleRate = SAMPLE_RATE;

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
  const dry = dsp.rasp ? applyRasp(normSpeech, sampleRate, dsp.rasp, seedKey) : normSpeech;
  let v = applyFilter(dry, makeBiquad('highpass', sampleRate, dsp.hpFreq, 0.85));
  v = applyFilter(v, makeBiquad('lowpass', sampleRate, dsp.lpFreq, 0.9));
  if (dsp.warmFreq && dsp.warmGainDb) {
    v = applyFilter(v, makeBiquad('peaking', sampleRate, dsp.warmFreq, 1.0, dsp.warmGainDb));
  }
  v = applyFilter(v, makeBiquad('peaking', sampleRate, dsp.peakFreq, dsp.peakQ, dsp.peakGainDb));
  if (dsp.nasal) {
    v = applyFilter(v, makeBiquad('peaking', sampleRate, 700, 2.0, -8 * dsp.nasal));
    v = applyFilter(v, makeBiquad('peaking', sampleRate, 1050, 3.0, 10 * dsp.nasal));
  }
  const driveNorm = Math.tanh(dsp.drive);
  for (let i = 0; i < v.length; i++) {
    v[i] = Math.tanh(v[i] * dsp.drive) / driveNorm;
  }
  v = applyFilter(v, makeBiquad('highpass', sampleRate, Math.max(220, dsp.hpFreq - 30), 0.75));
  v = applyFilter(v, makeBiquad('lowpass', sampleRate, dsp.lpFreq + 200, 0.85));

  // Timeline: [lead-in mic click + chirp] + [voice + static bed] + [closing squelch tail]
  const leadSamples = !segment || segment === 'start' ? Math.floor(sampleRate * 0.085) : 0;
  const tailSamples = !segment || segment === 'end' ? Math.floor(sampleRate * 0.145) : 0;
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

function resolveVoiceConfig(opts) {
  const basePreset = opts.preset ? VOICE_PRESETS[opts.preset] : VOICE_PRESETS.zira;
  if (opts.preset && !basePreset) {
    const names = Object.keys(VOICE_PRESETS).join(', ');
    throw new Error(`Unknown preset "${opts.preset}". Available presets: ${names}`);
  }
  const engine = opts.engine || basePreset.engine || 'sapi';
  const voice = opts.voice || basePreset.voice || DEFAULT_VOICE;
  const rate = opts.rate !== null ? opts.rate : (basePreset.rate ?? DEFAULT_RATE);
  const speakingRate = opts.speakingRate !== null ? opts.speakingRate : (basePreset.speakingRate ?? 1.15);
  const pitch = opts.pitch !== null ? opts.pitch : (basePreset.pitch ?? 1.0);
  const formant = opts.formant !== null ? opts.formant : (basePreset.formant ?? 1.0);
  return {
    presetName: opts.preset || 'zira',
    engine,
    voice,
    rate,
    speakingRate,
    pitch,
    formant,
    dsp: basePreset.dsp || {},
  };
}

function runBatch(lines, cfg, outDir, tmpDir) {
  const jobs = lines.map((line) => ({
    ...line,
    rawPath: path.join(tmpDir, `${line.name}.raw.wav`),
    outPath: path.join(outDir, `${line.name}.wav`),
  }));

  if (cfg.engine === 'onecore') {
    synthesizeRawWavsOneCore(jobs, cfg.voice, cfg.speakingRate, cfg.pitch, tmpDir);
  } else {
    synthesizeRawWavsSapi(jobs, cfg.voice, cfg.rate, tmpDir);
  }

  for (const job of jobs) {
    const info = processRadio16Bit(job.rawPath, job.outPath, job.name, cfg, job.segment);
    const rel = path.relative(ROOT_DIR, job.outPath).replace(/\\/g, '/');
    console.log(`Generated ${rel} (${info.durationSec}s, ${info.bytes} bytes) [${cfg.presetName}] — "${job.text}"`);
  }
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.listPresets) {
    for (const [id, p] of Object.entries(VOICE_PRESETS)) {
      console.log(`${id.padEnd(8)} — ${p.label} [engine=${p.engine}, voice="${p.voice}", pitch=${p.pitch}, formant=${p.formant}]`);
    }
    return;
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'offroadzero-radio-'));
  try {
    if (opts.rival || opts.banter || opts.lead) {
      const batches = new Map(); // one synthesizer run per preset and delivery
      const characterLines = [
        ...(opts.rival ? RIVAL_RADIO_LINES : []),
        ...(opts.banter ? BANTER_RADIO_LINES : []),
        ...(opts.lead ? LEAD_RADIO_LINES : []),
      ];
      for (const line of characterLines) {
        if (opts.preset && line.preset !== opts.preset) continue;
        const { speed = 1, pitch = 1 } = line.delivery || {};
        const key = `${line.preset}|${speed}|${pitch}`;
        if (!batches.has(key)) batches.set(key, { preset: line.preset, speed, pitch, group: [] });
        batches.get(key).group.push(line);
      }
      for (const { preset, speed, pitch, group } of batches.values()) {
        const cfg = resolveVoiceConfig({ ...opts, preset });
        cfg.speakingRate *= speed;
        cfg.pitch *= pitch;
        runBatch(group, cfg, opts.outDir, tmpDir);
      }
    } else {
      const cfg = resolveVoiceConfig(opts);
      const lines = opts.text
        ? [{ name: opts.name ? slugify(opts.name) : slugify(opts.text), text: opts.text }]
        : RADIO_LINES;
      runBatch(lines, cfg, opts.outDir, tmpDir);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) main();
