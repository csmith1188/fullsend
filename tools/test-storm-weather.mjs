import assert from 'node:assert/strict';
import {
  WEATHER_FORECAST_VERSION,
  WEATHER_STORM_CHANCE,
  ensureWeatherForecast,
  isRainyDay,
  isStormDay,
  isSnowDay,
  isHellDay,
  forecastWeatherId,
  stormSeasonActive,
  snowSeasonActive,
} from '../public/src/career-calendar.js';

assert.equal(WEATHER_FORECAST_VERSION, 4);
assert.equal(WEATHER_STORM_CHANCE, 0.3);
assert.equal(stormSeasonActive({ month: 3 }), true);
assert.equal(stormSeasonActive({ month: 4 }), true);
assert.equal(stormSeasonActive({ month: 11 }), true);
assert.equal(stormSeasonActive({ month: 12 }), true);
assert.equal(snowSeasonActive({ month: 1 }), true);
assert.equal(snowSeasonActive({ month: 3 }), true);
assert.equal(snowSeasonActive({ month: 4 }), false);
assert.equal(snowSeasonActive({ month: 6 }), false);
assert.equal(snowSeasonActive({ month: 12 }), true);

function seq(values) {
  let i = 0;
  return () => values[i++] ?? 1;
}

// June: rain roll 0.1, storm roll 0.1 -> storm, and the day stays wet.
{
  const career = { month: 6, day: 1, yearOffset: 0, weatherForecast: [], weatherForecastVersion: 0 };
  ensureWeatherForecast(career, seq([0.1, 0.1]));
  assert.equal(career.weatherForecast[0].rain, true);
  assert.equal(career.weatherForecast[0].storm, true);
  assert.equal(career.weatherForecast[0].snow, false);
  assert.equal(isRainyDay(career), true);
  assert.equal(isStormDay(career), true);
  assert.equal(forecastWeatherId(career), 'storm');
}

// June: rain roll 0.1, storm roll 0.9 -> rain, not storm.
{
  const career = { month: 6, day: 1, yearOffset: 0, weatherForecast: [], weatherForecastVersion: 0 };
  ensureWeatherForecast(career, seq([0.1, 0.9]));
  assert.equal(career.weatherForecast[0].rain, true);
  assert.equal(career.weatherForecast[0].storm, false);
  assert.equal(career.weatherForecast[0].snow, false);
  assert.equal(forecastWeatherId(career), 'rain');
}

// January of year 2: a rain roll becomes snow, and a storm roll becomes a snow storm.
{
  const career = { month: 1, day: 1, yearOffset: 1, weatherForecast: [], weatherForecastVersion: 0 };
  ensureWeatherForecast(career, seq([0.1, 0.9]));
  assert.equal(career.weatherForecast[0].month, 1);
  assert.equal(career.weatherForecast[0].snow, true);
  assert.equal(career.weatherForecast[0].storm, false);
  assert.equal(isRainyDay(career), false);
  assert.equal(isSnowDay(career), true);
  assert.equal(forecastWeatherId(career), 'snow');
}
{
  const career = { month: 1, day: 1, yearOffset: 1, weatherForecast: [], weatherForecastVersion: 0 };
  ensureWeatherForecast(career, seq([0.1, 0.1]));
  assert.equal(career.weatherForecast[0].snow, true);
  assert.equal(career.weatherForecast[0].storm, true);
  assert.equal(forecastWeatherId(career), 'snowstorm');
}

// A day after snow can roll snow again (follow-up wet chance 0.3).
{
  const career = { month: 1, day: 1, yearOffset: 1, weatherForecast: [], weatherForecastVersion: 0 };
  // Day 1 snow (not storm), day 2 wet follow-up under 0.3, not a storm.
  ensureWeatherForecast(career, seq([0.1, 0.9, 0.25, 0.9]));
  assert.equal(forecastWeatherId(career, career.weatherForecast[0]), 'snow');
  assert.equal(career.weatherForecast[1].snow, true);
  assert.equal(forecastWeatherId(career, career.weatherForecast[1]), 'snow');
}

// A teacher-set Hell day survives a forecast refresh and is not treated as rain or snow.
{
  const career = {
    month: 6,
    day: 1,
    yearOffset: 0,
    weatherForecastVersion: WEATHER_FORECAST_VERSION,
    weatherForecast: [
      { month: 6, day: 1, yearOffset: 0, rain: true, storm: true, snow: false, hell: true },
    ],
  };
  ensureWeatherForecast(career, seq([0.9]));
  assert.equal(career.weatherForecast[0].hell, true);
  assert.equal(career.weatherForecast[0].rain, false);
  assert.equal(isHellDay(career), true);
  assert.equal(isRainyDay(career), false);
  assert.equal(isSnowDay(career), false);
  assert.equal(forecastWeatherId(career), 'hell');
}

console.log('storm weather ok');
