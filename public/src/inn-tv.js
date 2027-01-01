// What the TV behind the Inn bar shows. Render-only, not a rule module (Browser + Node).
// The pictures are drawn by tools/generate-inn-tv.mjs, already cut to the curved screen.

import { EVENING_HOUR, forecastWeatherId, isOvernightHour } from './career-calendar.js';

/** Every weather a career day can have (Night is Practice only). One picture each, per menu size. */
export const INN_TV_WEATHERS = Object.freeze(['clear', 'rain', 'storm', 'snow', 'snowstorm', 'fog', 'hell']);

/** Screen in the 1683x935 bar picture: crt.overlayBounds in assets/fullsend-bar-layout.json. */
export const INN_TV_RECT = Object.freeze({ x: 747, y: 130, w: 219, h: 150 });
/** The same screen in the 400x222 bar picture used by the 4:3 menus. */
export const INN_TV_RECT_43 = Object.freeze({ x: 177, y: 30, w: 53, h: 37 });

/** The bar's evening: 6 PM until the next morning. */
export function isInnEvening(career) {
  const hour = Number(career?.hour);
  return Number.isFinite(hour) && (isOvernightHour(hour) || hour >= EVENING_HOUR);
}

/**
 * Weather report on the TV right now: today's weather id from the 6 AM morning until 6 PM, else
 * null (the game painted on the bar picture shows).
 */
export function innTvWeatherId(career) {
  if (!Number.isFinite(Number(career?.hour)) || isInnEvening(career)) return null;
  return forecastWeatherId(career);
}
