// Engine sound: every engine part has a profile, part layers mix in, opt_exhaust gives the
// original voice, broken parts drop out, and the synth stays finite, bounded and deterministic.
//   node tools/test-engine-sound.mjs
import assert from 'node:assert/strict';
import { loadPartsRegistry } from '../public/src/parts-registry.js';
import { compilePartHooksFromBuild } from '../public/src/part-hooks.js';
import {
  ENGINE_SOUND_PROFILES,
  ENGINE_SOUND_LAYERS,
  PulseEngineSynth,
  gameRpmToNorm,
  resolveEngineSound,
} from '../public/src/engine-synth.js';

const { catalog } = await loadPartsRegistry();
let checks = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); checks++; };

// 1. Every engine part declares a known sound profile.
const engines = Object.values(catalog).filter((p) => p.slot === 'engine');
ok(engines.length > 0, 'engine parts found');
for (const part of engines) {
  const id = part.capabilities.engineSound;
  ok(ENGINE_SOUND_PROFILES[id], `${part.id} declares a known engineSound (got ${id})`);
  ok(resolveEngineSound(part.capabilities).voice === 'pulse', `${part.id} resolves to its pulse voice`);
}
// Every sound capability a part declares is one the mixer knows.
for (const part of Object.values(catalog)) {
  for (const key of Object.keys(part.capabilities)) {
    if (/Sound$/.test(key) && key !== 'engineSound' && key !== 'exhaustSound') {
      ok(ENGINE_SOUND_LAYERS[key], `${part.id}: sound layer ${key} is known`);
    }
  }
}

// 2. Mixing through the real build path.
const build = (...ids) => ({
  parts: {
    engine: { partId: ids[0], quality: 'STANDARD', broken: false },
    options: ids.slice(1).map((partId) => ({ partId, quality: 'STANDARD', broken: false })),
  },
});
const soundOf = (b) => resolveEngineSound(compilePartHooksFromBuild(b, catalog).capabilities);

const v8 = soundOf(build('engine_v8'));
ok(v8.voice === 'pulse' && v8.key === 'v8', 'V8 alone is the plain v8 profile');
const v8sc = soundOf(build('engine_v8', 'opt_supercharger'));
ok(v8sc.profile.blower > 0 && v8sc.key === 'v8+superchargerSound', 'supercharger adds the blower layer');
const i4 = soundOf(build('engine_light', 'opt_turbo', 'opt_intake'));
ok(i4.profile.turbo > 0 && i4.profile.rasp > ENGINE_SOUND_PROFILES.inline4.rasp, 'turbo + intake layer onto the inline-4');
ok(ENGINE_SOUND_PROFILES.inline4.turbo === 0, 'layers never change the base profile');
ok(soundOf(build('engine_light', 'opt_intake', 'opt_turbo')) === i4, 'layer order does not matter (same cached mix)');

// opt_exhaust overrides any engine and any layer with the original voice.
for (const part of engines) {
  ok(soundOf(build(part.id, 'opt_turbo', 'opt_exhaust')).voice === 'classic', `opt_exhaust overrides ${part.id}`);
}
// A broken exhaust stops overriding; a broken turbo stops whining.
const brokenExhaust = build('engine_v8', 'opt_exhaust');
brokenExhaust.parts.options[0].broken = true;
ok(soundOf(brokenExhaust).key === 'v8', 'broken opt_exhaust gives the engine its own sound back');
const brokenTurbo = build('engine_light', 'opt_turbo');
brokenTurbo.parts.options[0].broken = true;
ok(soundOf(brokenTurbo).key === 'inline4', 'broken turbo drops the turbo layer');
ok(resolveEngineSound(null).voice === 'classic' && resolveEngineSound({ engineSound: 'nope' }).voice === 'classic',
  'no or unknown engine falls back to the original voice');

// 3. rpm mapping
ok(gameRpmToNorm(0.14) === 0 && Math.abs(gameRpmToNorm(1) - 1) < 1e-9 && gameRpmToNorm(5) === 1.1 && gameRpmToNorm(0) === 0,
  'game rpm maps idle->0, redline->1, clamped');

// 4. Synth: finite, bounded, audible, deterministic for every profile and mix under every control.
const SR = 48000;
const mixes = [...Object.keys(ENGINE_SOUND_PROFILES).map((k) => resolveEngineSound({ engineSound: k })),
  resolveEngineSound({ engineSound: 'v8', turboSound: true, superchargerSound: true, intakeSound: true })];
const render = (profile, seed) => {
  const synth = new PulseEngineSynth(SR, seed);
  synth.setProfile(profile);
  const out = new Float32Array(SR);
  const states = [
    { rpm: 0, throttle: 0 }, { rpm: 0.5, throttle: 1 }, { rpm: 1.1, throttle: 1, boost: 1 },
    { rpm: 0.8, throttle: 0 }, { rpm: 0.4, throttle: 0.8, damage: 1, pitch: 1.24, muffle: 0.35 },
  ];
  const step = 128;
  for (let i = 0; i < out.length; i += step) {
    const c = states[Math.floor((i / out.length) * states.length)];
    synth.render(out, i, Math.min(out.length, i + step), { boost: 0, damage: 0, pitch: 1, muffle: 1, ...c });
  }
  return out;
};
for (const sound of mixes) {
  const a = render(sound.profile, 9);
  let peak = 0, sq = 0;
  for (const v of a) {
    ok_finite(v, sound.key);
    peak = Math.max(peak, Math.abs(v));
    sq += v * v;
  }
  ok(peak <= 1, `${sound.key}: bounded`);
  ok(Math.sqrt(sq / a.length) > 0.02, `${sound.key}: audible`);
  const b = render(sound.profile, 9);
  ok(a.every((v, i) => v === b[i]), `${sound.key}: deterministic for a seed`);
}
function ok_finite(v, key) {
  if (!Number.isFinite(v)) assert.fail(`${key}: non-finite sample`);
}

console.log(`test-engine-sound: ${checks} checks passed`);
