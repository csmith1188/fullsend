# Fog

## Overview

Fog brings the horizon haze closer to the player. It comes in two forms: **morning fog**, which lifts as the sun rises, and the **fog** weather, which is heavy all day.

## Gameplay purpose

A short view makes a familiar track harder to read. The ground itself drives as it always does.

## Inputs

- The career clock, as `daylightFactor` in [`career-calendar.js`](../../public/src/career-calendar.js) (0 at night, 1 in full day).
- The day's weather id.

## Morning fog

`morningFogStrength` in [`fog-look.js`](../../public/src/fog-look.js) returns 0 to 1.

- Only **clear**, **snow** and **snow storm** days, and only before noon.
- The strength is the missing daylight: `1 - daylight`.
- Full night and full daylight both give 0. The fog rolls in over the first tenth of dawn, so it does not pop in when night ends.
- Dusk never has it.

Dawn lasts two hours. It ends at 6:00 AM on June 1 and at about 9:00 AM on December 1, so a player who gets up at 6:00 AM meets foggy mornings in autumn and winter.

`withFog` then moves the start and end of the haze between the normal distances (`MODE7.fogStart`, `MODE7.fogEnd`) and `HEAVY_FOG`, by that strength.

## Fog weather

`rollForecastDay` turns a dry day into a fog day with the chance `WEATHER_FOG_CHANCE`. Fog has no rain, snow, mud overlay or flood water. It stays at `HEAVY_FOG` from morning to night. It can also be picked in Practice, by a map's weather controller, and with the console command `WEATHER FOG`.

<FogDemo />

## Limits

- Fog is drawn, not simulated. Rivals see as far as on a clear day.
- Contests and tournament rounds start after noon, so they only meet fog on a fog day. Online races always run clear.
- Both renderers and the rearview mirror use the same distances.

```bash
node tools/test-fog.mjs
```
