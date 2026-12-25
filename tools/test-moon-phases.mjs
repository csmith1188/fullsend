import assert from 'node:assert/strict';
import {
  MOON_CYCLE_DAYS,
  moonAgeDays,
  moonPhaseIndex,
  moonPhaseName,
  moonIllumination,
  auroraOpacity,
  addDays,
} from '../public/src/career-calendar.js';
import {
  WEATHER_MODES,
  blendDaylight,
  nightSkyWeatherId,
  moonNightLighting,
  MOON_NEW_AMBIENT,
  MOON_FULL_AMBIENT,
  INCLEMENT_NIGHT_DIM,
} from '../public/src/config.js';

assert.equal(MOON_CYCLE_DAYS, 30);

const june1 = { month: 6, day: 1, yearOffset: 0 };
assert.equal(moonAgeDays(june1), 0);
assert.equal(moonPhaseIndex(june1), 0);
assert.equal(moonPhaseName(june1), 'full');
assert.ok(Math.abs(moonIllumination(june1) - 1) < 1e-9);

const june16 = { month: 6, day: 16, yearOffset: 0 };
assert.equal(moonAgeDays(june16), 15);
assert.equal(moonPhaseIndex(june16), 4);
assert.equal(moonPhaseName(june16), 'new');
assert.ok(moonIllumination(june16) < 1e-9);

const july1 = { month: 7, day: 1, yearOffset: 0 };
assert.equal(moonAgeDays(july1), 0);
assert.equal(moonPhaseIndex(july1), 0);
assert.ok(Math.abs(moonIllumination(july1) - 1) < 1e-9);

const july31 = { month: 7, day: 31, yearOffset: 0 };
assert.equal(moonAgeDays(july31), 0);
assert.equal(moonPhaseIndex(july31), 0);

// Each named phase lasts 3.75 days, centered on its day.
assert.equal(moonPhaseIndex({ month: 6, day: 2, yearOffset: 0 }), 0);
assert.equal(moonPhaseName(addDays(june1, 4)), 'waning-gibbous');
assert.equal(moonPhaseName(addDays(june1, 8)), 'third-quarter');
assert.equal(moonPhaseName(addDays(june1, 11)), 'waning-crescent');
assert.equal(moonPhaseName(addDays(june1, 19)), 'waxing-crescent');
assert.equal(moonPhaseName(addDays(june1, 23)), 'first-quarter');
assert.equal(moonPhaseName(addDays(june1, 26)), 'waxing-gibbous');

// Clock fraction creeps the age across a night without leaving the full-moon bin on June 1 evening.
const june1Night = { ...june1, hour: 22, minute: 0 };
assert.ok(moonAgeDays(june1Night) > 0.9 && moonAgeDays(june1Night) < 0.93);
assert.equal(moonPhaseIndex(june1Night), 0);
assert.ok(moonIllumination(june1Night) > 0.98);

const fullDry = moonNightLighting(false, 1);
const newDry = moonNightLighting(false, 0);
const quarterDry = moonNightLighting(false, 0.5);
const fullRain = moonNightLighting(true, 1);
const newRain = moonNightLighting(true, 0);

assert.ok(Math.abs(fullDry.ambient - MOON_FULL_AMBIENT) < 1e-9);
assert.ok(Math.abs(newDry.ambient - MOON_NEW_AMBIENT) < 1e-9);
assert.ok(fullDry.ambient > WEATHER_MODES.night.ambient, 'full moon is brighter than the old flat night');
assert.ok(newDry.ambient < WEATHER_MODES.night.ambient, 'new moon is darker than the old flat night');
assert.ok(fullDry.ambient > quarterDry.ambient && quarterDry.ambient > newDry.ambient);
assert.ok(fullRain.ambient < fullDry.ambient, 'rain darkens a full-moon night');
assert.ok(newRain.ambient < newDry.ambient, 'rain darkens a new-moon night');
assert.ok(Math.abs(fullRain.ambient - fullDry.ambient * INCLEMENT_NIGHT_DIM) < 1e-9);

const careerNight = blendDaylight(WEATHER_MODES.clear, 0, 1);
assert.equal(careerNight.headlights, true);
assert.ok(Math.abs(careerNight.ambient - MOON_FULL_AMBIENT) < 1e-9);

const careerNew = blendDaylight(WEATHER_MODES.clear, 0, 0);
assert.ok(careerNew.ambient < 0.04);
assert.equal(careerNew.headlights, true);

const careerDay = blendDaylight(WEATHER_MODES.clear, 1, 0);
assert.equal(careerDay.ambient, WEATHER_MODES.clear.ambient);

const practiceNight = blendDaylight(WEATHER_MODES.night, null, 1);
assert.ok(Math.abs(practiceNight.ambient - MOON_FULL_AMBIENT) < 1e-9);
assert.equal(practiceNight.id, 'night');

const practiceHell = blendDaylight(WEATHER_MODES.hell, null, 0);
assert.equal(practiceHell.isRain, false);
assert.equal(practiceHell.ambient, WEATHER_MODES.hell.ambient);
assert.equal(practiceHell.id, 'hell');

const rainDay = blendDaylight(WEATHER_MODES.rain, 1, 1);
assert.equal(rainDay.ambient, WEATHER_MODES.rain.ambient);

const rainNight = blendDaylight(WEATHER_MODES.rain, 0, 1);
assert.ok(rainNight.ambient < careerNight.ambient);

assert.equal(nightSkyWeatherId(WEATHER_MODES.clear), 'night');
assert.equal(nightSkyWeatherId(WEATHER_MODES.rain), 'rainNight');
assert.equal(nightSkyWeatherId(WEATHER_MODES.storm), 'stormNight');
assert.equal(WEATHER_MODES.storm.isRain, true);
assert.equal(nightSkyWeatherId(WEATHER_MODES.night), 'night');
assert.equal(nightSkyWeatherId(WEATHER_MODES.hell), 'hell');

assert.equal(auroraOpacity({ month: 7, day: 4, hour: 22, minute: 0 }), 0);
assert.equal(auroraOpacity({ month: 10, day: 1, hour: 9, minute: 0 }), 0);
assert.equal(auroraOpacity({ month: 10, day: 1, hour: 22, minute: 0 }), 1);
assert.ok(Math.abs(auroraOpacity({ month: 10, day: 1, hour: 15, minute: 30 }) - 0.5) < 1e-9);
assert.equal(auroraOpacity({ month: 1, day: 12, hour: 23, minute: 0 }), 1);
assert.equal(auroraOpacity({ month: 2, day: 2, hour: 8, minute: 0 }), 1);
assert.equal(auroraOpacity({ month: 3, day: 1, hour: 22, minute: 0 }), 0);

console.log('moon phases ok');
