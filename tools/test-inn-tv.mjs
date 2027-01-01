// The Inn TV: weather report from 6 AM until 6 PM for that day's weather, the painted game after.
// Also checks that every picture exists at the right size, is cut to the curved screen, and is up
// to date with its generator. Run: node tools/test-inn-tv.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';
import { INN_TV_WEATHERS, INN_TV_RECT, INN_TV_RECT_43, innTvWeatherId } from '../public/src/inn-tv.js';
import { WEATHER_LIST } from '../public/src/config.js';
import { makeDefaultCareer } from '../public/src/career-calendar.js';

const root = path.resolve(import.meta.dirname, '..');
const FLAGS = {
  clear: {}, rain: { rain: true }, storm: { rain: true, storm: true }, snow: { rain: true, snow: true },
  snowstorm: { rain: true, storm: true, snow: true }, fog: { fog: true }, hell: { hell: true },
};
const careerAt = (weather, hour, minute = 0) => {
  const career = { ...makeDefaultCareer(), hour, minute };
  const { month, day, yearOffset } = career;
  // Tomorrow is always different, so showing the wrong day fails.
  const tomorrow = weather === 'clear' ? FLAGS.rain : FLAGS.clear;
  career.weatherForecast = [{ month, day, yearOffset, ...FLAGS[weather] }, { month, day: day + 1, yearOffset, ...tomorrow }];
  return career;
};

assert.deepEqual([...INN_TV_WEATHERS].sort(), WEATHER_LIST.map((w) => w.id).filter((id) => id !== 'night').sort(), 'a picture for every weather a career day can have');
assert.deepEqual(Object.keys(FLAGS), [...INN_TV_WEATHERS]);

for (const weather of INN_TV_WEATHERS) {
  assert.equal(innTvWeatherId(careerAt(weather, 6)), weather, `${weather}: on from the 6 AM morning`);
  assert.equal(innTvWeatherId(careerAt(weather, 17, 59)), weather, `${weather}: still on at 5:59 PM`);
  assert.equal(innTvWeatherId(careerAt(weather, 18)), null, `${weather}: off at 6:00 PM`);
  assert.equal(innTvWeatherId(careerAt(weather, 23, 30)), null, `${weather}: off at night`);
  for (const hour of [0, 3, 24]) assert.equal(innTvWeatherId(careerAt(weather, hour)), null, `${weather}: off after midnight (${hour})`);

  for (const [dir, rect] of [['ui', INN_TV_RECT], ['ui43', INN_TV_RECT_43]]) {
    const png = PNG.sync.read(fs.readFileSync(path.join(root, 'public', 'assets', dir, `inn-tv-${weather}.png`)));
    const alpha = (x, y) => png.data[(y * png.width + x) * 4 + 3];
    assert.deepEqual([png.width, png.height], [rect.w, rect.h], `${dir} ${weather}: fills the screen`);
    assert.equal(alpha(rect.w >> 1, rect.h >> 1), 255, `${dir} ${weather}: solid in the middle`);
    for (const [x, y] of [[0, 0], [rect.w - 1, 0], [0, rect.h - 1], [rect.w - 1, rect.h - 1]]) {
      assert.ok(alpha(x, y) < 64, `${dir} ${weather}: corner ${x},${y} leaves the bezel showing`);
    }
  }
}
assert.equal(innTvWeatherId(null), null);

execFileSync(process.execPath, [path.join(root, 'tools', 'generate-inn-tv.mjs'), '--check'], { stdio: 'inherit' });
console.log('Inn TV checks passed');
