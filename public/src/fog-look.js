// How thick the fog is in the 3D view. Render-only, not a rule module: fog never changes how a car drives.
// A fog day is heavy all day. Clear and snowy mornings start foggy and clear up as the daylight grows.

import { MODE7 } from './config.js';
import { NOON_HOUR, daylightFactor } from './career-calendar.js';

/** Normal horizon haze: where it starts, how far it takes to fill, and the most it can hide. */
export const DEFAULT_FOG = Object.freeze({
  start: MODE7.fogStart, range: MODE7.fogEnd - MODE7.fogStart, max: 0.88, strength: 0, skyTop: 0,
});
/** Heavy fog, in world units from the camera (the player's car sits about 28 ahead of it). */
export const HEAVY_FOG = Object.freeze({ start: 45, end: 210, max: 0.97 });
/** Share of the haze that reaches the top of the sky, on a fog day and on a foggy morning. */
const SKY_TOP_FOG_DAY = 0.9;
const SKY_TOP_MORNING = 0.35;
/** Night has no morning fog, so it rolls in over this first share of dawn instead of popping in. */
export const MORNING_FOG_FADE_IN = 0.1;
/** Weathers with morning fog. */
export const MORNING_FOG_WEATHERS = Object.freeze(['clear', 'snow', 'snowstorm']);

/**
 * Morning fog, 0 (none) to 1 (heavy): 1 minus the daylight, before noon only. Full night and full
 * daylight both give 0.
 */
export function morningFogStrength(career, weatherId) {
  if (!career || !MORNING_FOG_WEATHERS.includes(weatherId || 'clear')) return 0;
  if (!(Number(career.hour) < NOON_HOUR)) return 0;
  const daylight = daylightFactor(career);
  if (daylight <= 0 || daylight >= 1) return 0;
  return (1 - daylight) * Math.min(1, daylight / MORNING_FOG_FADE_IN);
}

/** The weather mode with its fog distances filled in. `morningFog` comes from morningFogStrength. */
export function withFog(weatherMode, morningFog = 0) {
  if (!weatherMode) return weatherMode;
  const heavy = Boolean(weatherMode.isFog);
  const s = heavy ? 1 : Math.max(0, Math.min(1, Number(morningFog) || 0));
  if (s <= 0) return { ...weatherMode, fog: DEFAULT_FOG };
  const lerp = (from, to) => from + (to - from) * s;
  const start = lerp(MODE7.fogStart, HEAVY_FOG.start);
  return {
    ...weatherMode,
    fog: {
      start,
      range: lerp(MODE7.fogEnd, HEAVY_FOG.end) - start,
      max: lerp(DEFAULT_FOG.max, HEAVY_FOG.max),
      strength: s,
      skyTop: heavy ? SKY_TOP_FOG_DAY : SKY_TOP_MORNING * s,
    },
  };
}

/** Fog distances of a weather mode; plain presets have the normal haze. */
export function fogOf(weatherMode) {
  return (weatherMode && weatherMode.fog) || DEFAULT_FOG;
}

/** Share of the fog colour at distance z from the camera. */
export function fogAt(fog, z) {
  return z > fog.start ? Math.min(fog.max, (z - fog.start) / fog.range) : 0;
}

/**
 * Alpha multiplier for things drawn without a fog colour (ground shadows, scorch marks, dust) at
 * distance z, so they do not show through thick fog. 1 in normal haze.
 */
export function fogShadow(fog, z) {
  return 1 - fogAt(fog, z) * fog.strength;
}

const SKY_BANDS = 14;

/**
 * Fog over the sky as flat bands `{ y0, y1, alpha }`, thickest at the horizon so the hazed ground
 * runs into it. Draw them in the fog colour over the sky layers, before the ground.
 */
export function fogSkyBands(fog, horizonY, bottomY) {
  if (!(fog.strength > 0.001)) return [];
  const atHorizon = fog.max * Math.sqrt(fog.strength);
  const bands = [];
  const top = Math.max(0, Math.round(horizonY));
  let y0 = 0;
  for (let i = 0; i < SKY_BANDS; i++) {
    const y1 = Math.round((top * (i + 1)) / SKY_BANDS);
    const t = ((i + 1) / SKY_BANDS) ** 1.5;
    if (y1 > y0) bands.push({ y0, y1, alpha: fog.skyTop + (atHorizon - fog.skyTop) * t });
    y0 = y1;
  }
  if (bottomY > top) bands.push({ y0: top, y1: bottomY, alpha: atHorizon });
  return bands;
}
