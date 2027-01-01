// Sound emitters: looping ambient sounds placed on a map (mapDef.soundEmitters).
//
// Audio only: an emitter has no collider and nothing in the simulation reads it, so this
// is not a rule module (not in the compat hash). audio.js plays the loops around the
// listening racer; the map editor's Props mode places them. Sound files live in
// public/assets/sounds/ (npm run generate-sounds makes the starter crowd-cheer.wav and pre-race.wav).
//
// ISOMORPHIC: used by the browser client, Node (server/tools) and the map editor.
// Never reference window / document / Audio here.

export const SOUND_EMITTER_DEFAULTS = Object.freeze({
  sound: 'crowd-cheer.wav', // file in public/assets/sounds/
  distance: 160, // world units: silent at and beyond this distance
  volume: 0.8, // 0..1 at the emitter
  startOn: true, // plays when the race / world drive starts
  looping: true, // loops until a trigger stops it
});

export const SOUND_EMITTER_MIN_DISTANCE = 20;
export const SOUND_EMITTER_MAX_DISTANCE = 800;
/** Inside this fraction of `distance` the sound plays at full `volume`. */
export const SOUND_EMITTER_FULL_VOLUME_FRACTION = 0.15;

const SOUND_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,95}\.(wav|mp3|ogg)$/i;

export function isValidSoundFileName(name) {
  return typeof name === 'string' && SOUND_NAME_RE.test(name) && !name.includes('..');
}

function finiteOr(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Clean one saved/edited entry: { x, y, distance, volume, sound, startOn, looping }. */
export function normalizeSoundEmitterDef(def) {
  const d = def && typeof def === 'object' ? def : {};
  const D = SOUND_EMITTER_DEFAULTS;
  return {
    x: Math.round(finiteOr(d.x, 0) * 10) / 10,
    y: Math.round(finiteOr(d.y, 0) * 10) / 10,
    distance: Math.round(clamp(finiteOr(d.distance, D.distance), SOUND_EMITTER_MIN_DISTANCE, SOUND_EMITTER_MAX_DISTANCE)),
    volume: Math.round(clamp(finiteOr(d.volume, D.volume), 0, 1) * 100) / 100,
    sound: isValidSoundFileName(d.sound) ? d.sound : D.sound,
    startOn: d.startOn === undefined ? D.startOn : Boolean(d.startOn),
    looping: d.looping === undefined ? D.looping : Boolean(d.looping),
  };
}

/**
 * Loudness (0..volume) of a normalized emitter heard from `dist` world units away:
 * full volume near the emitter, then a quadratic fade to silence at `distance`.
 */
export function soundEmitterGain(emitter, dist) {
  const range = emitter.distance;
  if (!(dist < range)) return 0;
  const inner = range * SOUND_EMITTER_FULL_VOLUME_FRACTION;
  if (dist <= inner) return emitter.volume;
  const t = 1 - (dist - inner) / (range - inner);
  return emitter.volume * t * t;
}
