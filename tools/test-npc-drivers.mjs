// Named AI drivers: one per car, each with a voice, subtitles and a portrait, and part quality that
// follows the event class rather than the car's name. Run: node tools/test-npc-drivers.mjs

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { VEHICLES, buildAiRacerSpec, selectBalancedAiVehicles } from '../public/src/config.js';
import { getTemplateById } from '../public/src/vehicle-templates.js';
import { INN_GUESTS } from '../public/src/inn-guests.js';
import { MAPS } from '../public/src/track-data.js';
import { RADIO_CLIP_IDS, RADIO_CLIP_TEXT, preRaceBanterPool, resolveRadioCharacter, resolveRivalVoice } from '../public/src/audio.js';
import { BANTER_RADIO_LINES, RIVAL_RADIO_LINES, VOICE_PRESETS } from './generate-radio-lines.mjs';

const root = path.resolve(import.meta.dirname, '..');
const asset = (...p) => path.join(root, 'public', 'assets', ...p);
const ROSTER = {
  ai_magenta: ['SYSTEM SHOCK', 'ace'],
  ai_orange: ['MOAB VIPER', 'viper'],
  ai_violet: ['WALKABOUT', 'mark'],
  ai_silver: ['MESA SCOUT', 'shortcut'],
  ai_emerald: ['SEABISCUIT', 'dusty'],
  ai_gold: ['THE GRITBOX', 'wrecker'],
  ai_teal: ['REBEL YELL', 'gravel'],
  ai_crimson: ['THE HAMMER', 'ironclad'],
};
const voiceOf = (driver) => (driver === 'dusty' ? 'david' : driver);
const TRIGGERS = ['passes-you', 'pass-them', 'you-hit-them', 'they-hit-you', 'forfeit'];

const ai = VEHICLES.filter((v) => v.id.startsWith('ai_'));
assert.deepEqual(Object.fromEntries(ai.map((v) => [v.id, [v.name, v.driver]])), ROSTER);
assert.deepEqual(ai.map((v) => v.driver).sort(), [...INN_GUESTS].sort());
assert.equal(new Set(ai.map((v) => String(v.color))).size, ai.length, 'every car has its own paint');

const clipText = new Map([...RIVAL_RADIO_LINES, ...BANTER_RADIO_LINES].map((l) => [l.name, l]));
for (const v of ai) {
  const voice = voiceOf(v.driver);
  assert.equal(getTemplateById(v.id).name, v.name);
  assert.equal(resolveRivalVoice({ vehicleId: v.id }), voice);
  assert.equal(resolveRivalVoice({ vehicleId: 'devbot_1', templateId: v.id }), voice);
  assert.ok(VOICE_PRESETS[voice], `${voice} preset`);
  assert.ok(fs.existsSync(asset('gfx', `${voice}_cropped.png`)), `${voice} portrait`);
  for (const clip of [...TRIGGERS.map((t) => `rival-${voice}-${t}`), `banter-${voice}`]) {
    assert.ok(RADIO_CLIP_IDS.includes(clip), `${clip} is loaded`);
    assert.equal(RADIO_CLIP_TEXT[clip].replace(/^[A-Z]+: /, ''), clipText.get(clip).text, `${clip} subtitle`);
    assert.equal(resolveRadioCharacter(clip), voice);
    assert.ok(fs.statSync(asset('radio', `${clip}.wav`)).size > 15000, `${clip}.wav`);
  }
  for (const quality of ['LOW', 'STANDARD', 'HIGH']) {
    const { _build: build, name } = buildAiRacerSpec(v, quality);
    const { options, ...required } = build.parts;
    assert.equal(name, v.name);
    assert.ok([...Object.values(required), ...options].every((p) => p.quality === quality), `${v.name} at ${quality}`);
  }
}
console.log('  ok  8 cars, 8 drivers: voice, subtitles, portrait and class quality');

assert.equal(resolveRivalVoice({ vehicleId: 'devbot_2', templateId: 'stock_truck', build: { chassisId: 'truck' } }), 'gravel');
assert.equal(resolveRadioCharacter('banter-pit-girl'), 'pit_girl');
const grid = selectBalancedAiVehicles(['truck'], 8).map((v) => ({ vehicleId: v.id }));
const pool = preRaceBanterPool([{ vehicleId: 'player_suv', isHuman: true }, ...grid]);
assert.equal(pool.length, 8);
assert.ok(pool.includes('banter-pit-girl') && pool.includes('banter-ironclad') && !pool.includes('banter-gravel'));
console.log('  ok  unnamed cars speak by chassis; banter only from drivers on the grid');

const parked = [
  ...MAPS.flatMap((m) => m.dummyCars || []),
  ...JSON.parse(fs.readFileSync(path.join(root, 'custom-maps', 'master', 'track-data.json'), 'utf8')).dummyCars,
].filter((c) => c.vehicle.startsWith('ai_'));
assert.ok(parked.length > 0 && parked.every((c) => Array.isArray(c.color)), 'parked cars keep their own paint');
console.log('  ok  parked cars do not change with the race paint');

execFileSync(process.execPath, [path.join(root, 'tools', 'prepare-radio-portraits.mjs'), '--check'], { stdio: 'inherit' });
console.log('NPC driver checks passed');
