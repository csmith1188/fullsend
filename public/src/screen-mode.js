// Size of the drawn picture: 480x270 (16:9) or 400x300 (4:3 mode, Settings > General).
// SCREEN_W / SCREEN_H / HORIZON_Y are live bindings: import them and read them when drawing, never
// copy them at module load. This is a display setting only, so it is kept out of config.js, which
// is hashed into SIM_COMPAT_HASH.

import {
  SCREEN_W as WIDE_W,
  SCREEN_H as WIDE_H,
  HORIZON_Y as WIDE_HORIZON_Y,
} from './config.js';

export const SCREEN_43_W = 400;
export const SCREEN_43_H = 300;
const SCREEN_43_HORIZON_Y = 102; // same share of the height as 92 / 270

export let SCREEN_W = WIDE_W;
export let SCREEN_H = WIDE_H;
export let HORIZON_Y = WIDE_HORIZON_Y;
export let is43 = false;

export function setScreenMode43(on) {
  is43 = Boolean(on);
  SCREEN_W = is43 ? SCREEN_43_W : WIDE_W;
  SCREEN_H = is43 ? SCREEN_43_H : WIDE_H;
  HORIZON_Y = is43 ? SCREEN_43_HORIZON_Y : WIDE_HORIZON_Y;
}

/** Width / height the picture is fitted to in the window. */
export function screenAspect() {
  return is43 ? 4 / 3 : 16 / 9;
}
