// Cedar Valley POI zones: places, normalizing, default layout, spawns, ground rings, saving.
//
//   node tools/test-poi-zones.mjs

import assert from 'node:assert/strict';
import fs from 'node:fs';
import { ensureMapDoodads } from '../public/src/doodads.js';
import { buildPoiRing, PoiMarkers } from '../public/src/poi-markers.js';
import { findInnSpawn, findWorldSpawn } from '../public/src/world-drive.js';
import {
  findPoiAt,
  normalizePoiZone,
  POI_MAX_RADIUS,
  POI_MIN_RADIUS,
  POI_PLACES,
  resolveWorldPois,
  WORLD_POIS,
} from '../public/src/world-pois.js';
import { formatPoiZones } from './map-editor/track-data-writer.mjs';

// Normalizing
const clean = normalizePoiZone({ place: 'nowhere', x: '12.34', y: null, radius: 9999, color: 'red' });
assert.deepEqual(clean, { id: '', place: 'garage', x: 12.3, y: 0, radius: POI_MAX_RADIUS, marker: true, color: '' });
assert.equal(normalizePoiZone({ radius: 0 }).radius, POI_MIN_RADIUS);
assert.equal(normalizePoiZone({ marker: false }).marker, false);
assert.equal(normalizePoiZone({ color: '#AABBCC' }).color, '#aabbcc');

// Default layout
assert.equal(WORLD_POIS.length, POI_PLACES.length);
for (const def of [null, {}, { poiZones: [] }]) assert.equal(resolveWorldPois(def), WORLD_POIS);
const original = Object.fromEntries(WORLD_POIS.map((p) => [p.id, [p.x, p.y]]));
assert.deepEqual(original, {
  garage: [800, 1052], inn: [1861, 1516], job: [760, 960], gravel: [1375, 1568], dusty: [2590, 1184],
  mark: [1950, 862], ace: [2272, 1632], trails: [2854, 360], valley: [2756, 2928], teeth: [287, 2848],
});

// Zones from a map
const zones = [
  { id: 'a', place: 'ace', x: 100, y: 100, radius: 50 },
  { id: 'b', place: 'ace', x: 400, y: 100, color: '#112233' },
  { id: 'garage', place: 'trails', x: 700, y: 100 },
];
const pois = resolveWorldPois({ poiZones: zones });
assert.equal(findPoiAt(149, 100, pois).id, 'a', 'the radius is the zone radius');
assert.equal(findPoiAt(151, 100, pois), null);
assert.equal(findPoiAt(400, 100, pois).kind, 'ace', 'two zones can open one place');
assert.equal(pois[1].color, '#112233');
assert.equal(pois[2].cupId, 'green-circle');
const garage = pois.find((p) => p.placeId === 'garage');
assert.deepEqual([garage.x, garage.y], original.garage, 'a missing garage is put back');
assert.ok(pois.some((p) => p.placeId === 'inn'), 'a missing Inn is put back');
assert.equal(new Set(pois.map((p) => p.id)).size, pois.length, 'ids stay unique');

// Spawns follow the zones
const moved = { poiZones: [{ id: 'g', place: 'garage', x: 300, y: 310 }, { id: 'i', place: 'inn', x: 900, y: 910 }] };
const garageSpawn = findWorldSpawn({ mapDef: moved });
assert.deepEqual([garageSpawn.x, garageSpawn.y], [300, 310]);
const innSpawn = findInnSpawn(resolveWorldPois(moved));
assert.deepEqual([innSpawn.x, innSpawn.y], [900, 910]);

// Cedar Valley
const master = JSON.parse(fs.readFileSync(new URL('../custom-maps/master/track-data.json', import.meta.url), 'utf8'));
assert.ok(master.poiZones.length > 0, 'Cedar Valley carries its own zones');
for (const place of ['garage', 'inn']) assert.ok(master.poiZones.some((z) => z.place === place), place);
for (const z of master.poiZones) {
  assert.deepEqual(normalizePoiZone(z), z, `${z.id} is saved clean`);
  assert.ok(z.x >= 0 && z.y >= 0 && z.x <= master.size && z.y <= master.size, `${z.id} is on the map`);
}

// Ids
const def = ensureMapDoodads({ poiZones: [{ place: 'inn' }, { id: 'x', place: 'job' }, { id: 'x', place: 'ace' }] });
assert.deepEqual(def.poiZones.map((z) => z.id), ['poi-1', 'x', 'poi-2']);

// Ground rings
const slope = (x) => x * 0.1;
const ring = buildPoiRing({ x: 50, y: 60, radius: 40, color: '#ff8000' }, slope);
const reach = ring.map((q) => Math.hypot(q.x0 - 50, q.y0 - 60));
assert.ok(Math.abs(Math.max(...reach) - 40) < 1e-9, 'the ring ends at the radius');
assert.deepEqual(ring[0].rgb, [255, 128, 0]);
for (const q of ring) assert.ok(Math.abs(q.za - slope((q.x0 + q.x1) / 2)) < 1e-9, 'the ring follows the ground');

const track = { getTerrainHeightAt: () => 0 };
const markers = new PoiMarkers().update(pois, track);
const full = markers.markCount;
assert.ok(full > 0);
const built = markers._quads;
assert.equal(markers.update(pois, track, 5)._quads, built, 'unchanged stops are not rebuilt');
markers.update(pois.filter((p) => p.id !== 'a').map((p) => ({ ...p, marker: p.id !== 'b' })), track);
assert.ok(markers.markCount < full, 'zones without a marker draw nothing');
const camera = { x: 700, y: 20, z: 30, angle: Math.PI / 2 };
let seen = 0;
markers.forEachVisibleMark(camera, 480, 270, 195, 195, 100, (q) => {
  seen++;
  assert.ok(Number.isFinite(q.ax + q.ay + q.dx + q.dy) && q.alpha > 0 && q.minLight > 0);
});
assert.ok(seen > 0, 'a ring ahead of the camera is drawn');

// Saving into track-data.js
const source = formatPoiZones(zones.map(normalizePoiZone));
assert.deepEqual(new Function(`return ${source}`)(), zones.map(normalizePoiZone));
assert.equal(formatPoiZones([]), '[]');

console.log('POI zone checks passed');
