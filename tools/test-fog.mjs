// Fog: thick clear/snowy mornings that lift with the daylight, and the dry all-day fog weather.
// Rule checks first, then the real 3D view in headless Chrome with both renderers (~20 s).
// Run: node tools/test-fog.mjs [--out <dir>]   --out also saves the pictures for review.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  WEATHER_FOG_CHANCE, WEATHER_FORECAST_VERSION, buildMorningEvents, calendarWeatherId, daylightFactor,
  ensureWeatherForecast, forecastWeatherId, isFogDay, isRainyDay, isSnowDay, isStormDay, makeDefaultCareer, sanitizeCareer,
} from '../public/src/career-calendar.js';
import { MODE7, WEATHER_MODES, blendDaylight, weatherUsesMudLayer } from '../public/src/config.js';
import { weatherHasFlood } from '../public/src/flood-water.js';
import { tintTrackMapForWeather } from '../public/src/weather-look.js';
import { DEFAULT_FOG, HEAVY_FOG, MORNING_FOG_FADE_IN, fogAt, fogOf, fogSkyBands, morningFogStrength, withFog } from '../public/src/fog-look.js';
import { startGameServer, launchBrowser } from './test-support/game-browser.mjs';

// --- Morning fog -----------------------------------------------------------
// December 1: the sun rises latest, from 7:03 to 9:03 AM.
const at = (minutes, date = { month: 12, day: 1 }) => ({ yearOffset: 0, ...date, hour: Math.floor(minutes / 60), minute: minutes % 60 });
for (const date of [{ month: 6, day: 1 }, { month: 9, day: 15 }, { month: 12, day: 1 }]) {
  for (const weather of ['clear', 'snow', 'snowstorm']) {
    let last = Infinity;
    let peak = 0;
    for (let m = 0; m < 24 * 60; m++) {
      const career = at(m, date);
      const d = daylightFactor(career);
      const s = morningFogStrength(career, weather);
      if (d === 0 || d === 1 || m >= 12 * 60) {
        assert.equal(s, 0, `${weather} ${date.month}/${date.day} ${m}: no morning fog at night, in full daylight or after noon`);
      } else if (d >= MORNING_FOG_FADE_IN) {
        assert.ok(Math.abs(s - (1 - d)) < 1e-9, 'in ratio with the missing daylight');
        assert.ok(s < last, 'thinner every minute');
        last = s;
      }
      peak = Math.max(peak, s);
    }
    assert.ok(peak > 0.85, `${weather}: first light is foggy (${peak})`);
  }
}
for (const weather of ['rain', 'storm', 'night', 'hell', 'fog']) assert.equal(morningFogStrength(at(8 * 60), weather), 0, `${weather}: no morning fog`);
assert.equal(morningFogStrength(null, 'clear'), 0);

// --- Distances -------------------------------------------------------------
const end = (f) => f.start + f.range;
const clear = withFog(WEATHER_MODES.clear, 0);
assert.deepEqual([fogOf(clear).start, end(fogOf(clear)), fogOf(clear).max], [MODE7.fogStart, MODE7.fogEnd, 0.88], 'full daylight keeps the normal haze');
assert.equal(fogOf(WEATHER_MODES.clear), DEFAULT_FOG);
const half = fogOf(withFog(WEATHER_MODES.clear, 0.5));
assert.equal(half.start, (MODE7.fogStart + HEAVY_FOG.start) / 2);
assert.equal(end(half), (MODE7.fogEnd + HEAVY_FOG.end) / 2);
for (const daylight of [1, 0.5, 0, null]) {
  const f = fogOf(withFog(blendDaylight(WEATHER_MODES.fog, daylight, 1), 0));
  assert.deepEqual([f.start, end(f), f.max], [HEAVY_FOG.start, HEAVY_FOG.end, HEAVY_FOG.max], 'a fog day is just as thick at any hour');
}
assert.equal(fogAt(DEFAULT_FOG, 100), 0);
assert.equal(fogAt(DEFAULT_FOG, 9999), 0.88);
assert.deepEqual(fogSkyBands(DEFAULT_FOG, 100, 270), [], 'the sky is untouched without fog');
const bands = fogSkyBands(half, 100, 270);
assert.equal(bands[0].y0, 0);
assert.equal(bands.at(-1).y1, 270);
bands.slice(1).forEach((b, i) => assert.ok(b.y0 === bands[i].y1 && b.alpha >= bands[i].alpha, 'bands join up and thicken towards the horizon'));

// --- Fog weather -----------------------------------------------------------
const seq = (values) => { let i = 0; return () => values[i++] ?? 1; };
const roll = (values, month = 6) => {
  const career = { ...makeDefaultCareer(), month, yearOffset: month < 6 ? 1 : 0 };
  ensureWeatherForecast(career, seq(values));
  return career;
};
for (const month of [6, 1]) {
  const career = roll([0.9, WEATHER_FOG_CHANCE - 0.01], month);
  assert.equal(forecastWeatherId(career), 'fog');
  assert.ok(isFogDay(career) && !isRainyDay(career) && !isSnowDay(career) && !isStormDay(career), 'fog is dry');
  assert.equal(calendarWeatherId(career, career), 'fog');
  assert.equal(forecastWeatherId(sanitizeCareer(JSON.parse(JSON.stringify(career)))), 'fog', 'kept by a save');
  assert.ok(buildMorningEvents(career).some((e) => e.kind === 'fogToday'), 'in the Morning Report');
  const next = { ...career, day: career.day + 1 };
  ensureWeatherForecast(next, seq([]));
  assert.equal(calendarWeatherId(next, career), 'fog', 'kept in the calendar history');
}
assert.equal(forecastWeatherId(roll([0.9, WEATHER_FOG_CHANCE])), 'clear');
assert.equal(forecastWeatherId(roll([0.1, 0.9])), 'rain', 'a wet day never turns to fog');
assert.equal(WEATHER_FORECAST_VERSION, 4, 'days already rolled in a save stay as they were');
let fogDays = 0;
let seed = 1;
const rng = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
for (let i = 0; i < 3000; i++) fogDays += roll([rng(), rng(), rng()]).weatherForecast[0].fog ? 1 : 0;
assert.ok(fogDays / 3000 > 0.06 && fogDays / 3000 < 0.14, `about 1 day in 10 is foggy (${fogDays / 3000})`);
assert.equal(weatherUsesMudLayer('fog'), false);
assert.equal(weatherHasFlood('fog'), false);
const map = { width: 1, height: 1, data: new Uint8ClampedArray(4) };
assert.equal(tintTrackMapForWeather(map, null, 'fog'), map, 'the ground keeps its colours');
const { isRain, isSnow, isStorm } = WEATHER_MODES.fog;
assert.ok(!isRain && !isSnow && !isStorm, 'no rain, snow or lightning');
console.log('fog rules ok');

// --- The 3D view -----------------------------------------------------------
const outArg = process.argv.indexOf('--out');
const OUT = outArg > 0 ? path.resolve(process.argv[outArg + 1]) : null;
if (OUT) fs.mkdirSync(OUT, { recursive: true });

async function view(url, webgl) {
  const tag = webgl ? 'webgl' : 'software';
  const b = await launchBrowser({ width: 960, height: 540, webgl });
  try {
    await b.openGame(url);
    const r = await b.evalJs(`(async () => {
      const g = window.__FULL_SEND__.state, p = g.player;
      const { MODE7, WEATHER_MODES, blendDaylight } = await import('/src/config.js');
      const game = document.getElementById('game-canvas');
      const cam = { x: p.x - Math.cos(p.heading) * 28, y: p.y - Math.sin(p.heading) * 28, z: (p.z || 0) + 20, angle: p.heading, focalLength: 195, roll: 0, pitchY: 0, rumbleY: 0 };
      const base = { time: 1, scenery: g.track.scenery, structures: g.track.structures, moonIllumination: 1 };
      const shots = {}, gap = {}, near = {};
      const shoot = (name, opts) => {
        g.renderer.clearHud();
        g.renderer.render(cam, g.racers, [], null, { ...base, ...opts });
        const c = document.createElement('canvas'); c.width = game.width; c.height = game.height;
        const x = c.getContext('2d'); x.drawImage(game, 0, 0);
        shots[name] = c.toDataURL();
        const fog = blendDaylight(WEATHER_MODES[opts.weather], opts.daylight, 1).fogColor;
        const diff = (y0, y1) => {
          const d = x.getImageData(0, Math.round(c.height * y0), c.width, Math.round(c.height * (y1 - y0))).data;
          let sum = 0; for (let i = 0; i < d.length; i += 4) sum += Math.abs(d[i] - fog[0]) + Math.abs(d[i + 1] - fog[1]) + Math.abs(d[i + 2] - fog[2]);
          return sum / (d.length / 4);
        };
        gap[name] = diff(0.3, 0.42); near[name] = diff(0.85, 1);
      };
      shoot('clear-day', { weather: 'clear', daylight: 1 });
      shoot('clear-day-no-fog', { weather: 'clear', daylight: 1, morningFog: 0 });
      for (const d of [0.1, 0.5, 0.8]) for (const weather of ['clear', 'snow']) shoot(weather + '-dawn-' + d, { weather, daylight: d, morningFog: 1 - d });
      shoot('clear-dawn-0.1-unfogged', { weather: 'clear', daylight: 0.1 });
      shoot('fog-day', { weather: 'fog', daylight: 1 });
      shoot('fog-practice', { weather: 'fog', daylight: null });
      shoot('fog-night', { weather: 'fog', daylight: 0 });
      return { gl: Boolean(g.renderer.isWebGL), shots, gap, near };
    })()`);
    if (OUT) for (const [k, v] of Object.entries(r.shots)) fs.writeFileSync(path.join(OUT, `${tag}-${k}.png`), Buffer.from(v.split(',')[1], 'base64'));
    const { gap, near } = r;
    const show = JSON.stringify(Object.fromEntries(Object.entries(gap).map(([k, v]) => [k, Math.round(v)])));
    assert.equal(r.gl, webgl, `${tag}: expected renderer in use`);
    assert.equal(r.shots['clear-day'], r.shots['clear-day-no-fog'], `${tag}: full daylight is unchanged`);
    assert.ok(gap['fog-day'] < gap['clear-day'] * 0.3, `${tag}: fog hides the distance ${show}`);
    assert.ok(gap['clear-dawn-0.1'] < gap['clear-dawn-0.1-unfogged'] * 0.5, `${tag}: first light is foggy ${show}`);
    assert.ok(gap['clear-dawn-0.1'] < gap['clear-dawn-0.5'] && gap['clear-dawn-0.5'] < gap['clear-dawn-0.8'], `${tag}: it lifts with the daylight ${show}`);
    assert.ok(near['fog-day'] > 60, `${tag}: the ground at the car stays clear (${near['fog-day']})`);
    assert.equal(r.shots['fog-day'], r.shots['fog-practice'], `${tag}: Practice shows the same fog`);
    assert.deepEqual(b.errors, [], `${tag}: page errors`);
    console.log(`${tag} view ok ${show}`);
  } finally {
    await b.close();
  }
}
const srv = await startGameServer();
try {
  await Promise.all([view(srv.baseUrl, true), view(srv.baseUrl, false)]);
} finally {
  srv.close();
}
console.log('fog ok');
