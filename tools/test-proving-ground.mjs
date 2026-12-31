// Proving Ground checks: the height codec decodes every race map exactly as before, the
// generated PNGs match the layout code and the pinned digest, the calibrated geometry is what
// the sector manifest says it is, and no reward route accepts the map.
//
//   node tools/test-proving-ground.mjs          run the checks
//   node tools/test-proving-ground.mjs --pin    record the current PNG digest as MAP_DIGEST
//                                               (only after regenerating on purpose)

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import { CUPS, MAPS, MAX_TERRAIN_HEIGHT, SURFACE_COLORS, SURFACE_TYPES, getCupById, getMapsByCup } from '../public/src/track-data.js';
import { decodeHeightValues, encodeHeightValues, HEIGHT_ENCODINGS } from '../public/src/height-codec.js';
import { DEV_MAPS, getDevMapById } from '../public/src/dev-maps.js';
import * as PG from '../public/src/dev/proving-ground.js';
import * as SECTORS from '../public/src/dev/proving-ground-sectors.js';
import { buildRaceDescriptor, createRaceSimulation } from '../public/src/race-sim.js';
import { loadServerTrack } from '../server/track-loader.mjs';
import { recordServerRaceLeaderboardEntry } from '../server/leaderboard-service.mjs';
import { startTimeTrialSession } from '../server/race-settlement.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PIN = process.argv.includes('--pin');
let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`  ok  ${name}`);
}
const readPng = (rel) => PNG.sync.read(fs.readFileSync(path.join(ROOT, 'public', rel)));

// --- 1. codec ---------------------------------------------------------------------------------

await test('race maps decode as rg16; the 8-bit path still matches the legacy red-channel expression', () => {
  assert.equal(MAPS.length >= 17, true);
  for (const m of MAPS) {
    assert.equal(m.heightEncoding, 'rg16', `${m.id} must ship rg16 heights`);
    const png = readPng(m.assets.height);
    const codec = decodeHeightValues(png.data, png.width, png.height, m);
    const maxHeight = m.maxHeight || MAX_TERRAIN_HEIGHT;
    const scale = maxHeight / 65535;
    for (let i = 0; i < codec.length; i++) {
      const want = (png.data[i * 4] * 256 + png.data[i * 4 + 1]) * scale;
      assert.ok(Math.abs(codec[i] - want) < 1e-5, `${m.id}: rg16 decode mismatch at ${i}`);
    }
  }
  const sample = MAPS[0];
  const png = readPng(sample.assets.height);
  const legacyMap = { ...sample, heightEncoding: undefined };
  const legacy = decodeHeightValues(png.data, png.width, png.height, legacyMap);
  const maxHeight = sample.maxHeight || MAX_TERRAIN_HEIGHT;
  for (let i = 0; i < legacy.length; i++) {
    assert.ok(Math.abs(legacy[i] - png.data[i * 4] * (maxHeight / 255)) < 1e-5);
  }
});

await test('rg16 round trip is exact to half a step, and old readers still see the high byte', () => {
  const max = PG.PG_MAX_HEIGHT;
  const vals = Float32Array.from({ length: 4096 }, (_, i) => (i * 7919 % 4096) / 4096 * max);
  const rgba = encodeHeightValues(vals, max, HEIGHT_ENCODINGS.RG16);
  const back = decodeHeightValues(rgba, 4096, 1, { maxHeight: max, heightEncoding: 'rg16' });
  for (let i = 0; i < vals.length; i++) assert.ok(Math.abs(back[i] - vals[i]) <= max / 65535 / 2 + 1e-5);
  const asByte = decodeHeightValues(rgba, 4096, 1, { maxHeight: max });
  for (let i = 0; i < vals.length; i++) assert.ok(Math.abs(asByte[i] - vals[i]) <= max / 255 + 1e-4);
});

// --- 2. generated assets match the layout code ---------------------------------------------------

const mapDef = PG.PROVING_GROUND_MAP;
const N = PG.PG_SIZE;
const heightPng = readPng(mapDef.assets.height);
const surfacePng = readPng(mapDef.assets.surface);
const sceneryPng = readPng(mapDef.assets.scenery);
const H = decodeHeightValues(heightPng.data, N, N, mapDef);
const colorToSurface = new Map(Object.entries(SURFACE_COLORS).map(([k, c]) => [`${c[0]},${c[1]},${c[2]}`, k]));
const surfAt = (x, y) => {
  const i = (Math.floor(y) * N + Math.floor(x)) * 4;
  return colorToSurface.get(`${surfacePng.data[i]},${surfacePng.data[i + 1]},${surfacePng.data[i + 2]}`);
};
const hAt = (x, y) => H[Math.floor(y) * N + Math.floor(x)];
const STEP = PG.PG_MAX_HEIGHT / 65535;

await test('PNG digest matches the pinned MAP_DIGEST', () => {
  const digest = crypto.createHash('sha256').update(heightPng.data).update(surfacePng.data).update(sceneryPng.data).digest('hex').slice(0, 16);
  if (PIN) {
    const file = path.join(ROOT, 'public/src/dev/proving-ground-sectors.js');
    const src = fs.readFileSync(file, 'utf8');
    const line = /export const MAP_DIGEST = [^;]+;[^\r\n]*/;
    assert.ok(line.test(src), 'MAP_DIGEST line not found');
    fs.writeFileSync(file, src.replace(line, `export const MAP_DIGEST = '${digest}'; // node tools/test-proving-ground.mjs --pin`));
    console.log(`      pinned MAP_DIGEST = ${digest}`);
    return;
  }
  assert.ok(SECTORS.MAP_DIGEST, 'MAP_DIGEST is not pinned yet: run with --pin after generating');
  assert.equal(digest, SECTORS.MAP_DIGEST, 'PNGs changed: bump PROVING_GROUND_VERSION, re-run baselines, then --pin');
  assert.equal(SECTORS.MAP_VERSION, PG.PROVING_GROUND_VERSION);
});

await test('interior cells in the PNGs equal the analytic layout (heights within one 16-bit step)', () => {
  let rnd = 12345;
  const next = () => { rnd = (Math.imul(rnd, 1103515245) + 12345) >>> 0; return rnd / 4294967296; };
  let checked = 0;
  for (let k = 0; k < 20000; k++) {
    const x = Math.floor(PG.INTERIOR_BOX.x0 + next() * (PG.INTERIOR_BOX.x1 - PG.INTERIOR_BOX.x0));
    const y = Math.floor(PG.INTERIOR_BOX.y0 + next() * (PG.INTERIOR_BOX.y1 - PG.INTERIOR_BOX.y0));
    const s = PG.interiorSample(x + 0.5, y + 0.5);
    if (!s || s.wall || s.surface === SURFACE_TYPES.WALL) continue;
    assert.equal(surfAt(x, y), s.surface, `surface at ${x},${y}`);
    assert.ok(Math.abs(hAt(x, y) - s.h) <= STEP, `height at ${x},${y}: png ${hAt(x, y)} vs layout ${s.h}`);
    checked += 1;
  }
  assert.ok(checked > 10000, `only ${checked} interior samples`);
});

// --- 3. calibrated geometry ---------------------------------------------------------------------

const lane = (id) => PG.laneById(id);
const laneH = (id, u, v = 0) => { const l = lane(id); return hAt(l.x0 + u, l.yc + v); };
const gradeOn = (id, u0, u1, v = 0) => (laneH(id, u1, v) - laneH(id, u0, v)) / (u1 - u0);
const GRADE_TOL = 0.005;

await test('P05 climbs hold their grade to +-0.5% between the fillets', () => {
  for (const [u, g, rise] of PG.LANE_FACTS.P05A.up) {
    const run = rise / g;
    assert.ok(Math.abs(gradeOn('L01', u + 40, u + run - 40) - g) <= GRADE_TOL, `L01 ${g}`);
  }
  for (const [u, g, rise] of PG.LANE_FACTS.P05B.up) {
    const run = rise / g;
    assert.ok(Math.abs(gradeOn('L02', u + 30, u + run - 30) - g) <= GRADE_TOL, `L02 ${g}`);
  }
});

await test('R04 cross slopes, X04 rest pads and J01 ramps hold their grade to +-0.5%', () => {
  for (const { slope, start, end } of PG.LANE_FACTS.R04) {
    const u = Math.round((start + end) / 2);
    const g = (laneH('L13', u, 20) - laneH('L13', u, -20)) / 40;
    assert.ok(Math.abs(Math.abs(g) - slope) <= GRADE_TOL, `R04 ${slope}: ${g}`);
  }
  for (const r of PG.X04.rows) {
    const y = Math.floor((r.y0 + r.y1) / 2);
    const g = (hAt(PG.X04.x0 + 180, y) - hAt(PG.X04.x0 + 60, y)) / 120;
    assert.ok(Math.abs(g - r.grade) <= GRADE_TOL, `X04 ${r.id}: ${g}`);
  }
  for (const id of ['L15', 'L16']) {
    for (const r of PG.LANE_FACTS.J01.ramps) {
      const g = gradeOn(id, r.start + 15, r.lip - 15);
      assert.ok(Math.abs(g - r.grade) <= GRADE_TOL, `${id} ramp ${r.grade}: ${g}`);
      assert.ok(laneH(id, r.lip - 1) - laneH(id, r.lip + 2) > r.rise * 0.9, `${id} ramp ${r.grade}: clean edge`);
    }
  }
});

function assertTwin(a, b, u0, u1, { skipV = 0, shift = 0 } = {}) {
  const la = lane(a);
  const lb = lane(b);
  const vMax = Math.min(la.half, lb.half) - 5;
  for (let u = u0; u < u1; u += 2) {
    for (let v = -vMax; v <= vMax; v += 3) {
      if (Math.abs(v) < skipV) continue;
      const ha = laneH(a, u, v) - la.base;
      const hb = laneH(b, u + shift, v) - lb.base;
      assert.ok(Math.abs(ha - hb) <= STEP, `${a} vs ${b} at u ${u}, v ${v}: ${ha} vs ${hb}`);
    }
  }
}

await test('twin lanes are identical: R02 dirt/paved, P06 paved/dirt, J01 paved/dirt, R01 halves', () => {
  assertTwin('L11', 'L12', 0, PG.LANE_LEN);
  assertTwin('L02', 'L03', PG.LANE_FACTS.P06.u0, PG.LANE_LEN, { skipV: 5 });
  assertTwin('L15', 'L16', 0, PG.LANE_LEN);
  assertTwin('L10', 'L10', 0, 1120, { shift: 1120 });
  assert.equal(surfAt(lane('L11').x0 + 500, lane('L11').yc), SURFACE_TYPES.DIRT);
  assert.equal(surfAt(lane('L12').x0 + 500, lane('L12').yc), SURFACE_TYPES.PAVEMENT);
  assert.equal(surfAt(lane('L10').x0 + 500, lane('L10').yc), SURFACE_TYPES.PAVEMENT);
  assert.equal(surfAt(lane('L10').x0 + 1620, lane('L10').yc), SURFACE_TYPES.DIRT);
});

await test('main lap and branches: clear of walls and out-of-bounds across the road', () => {
  const geo = PG.lapGeometry();
  const bad = new Set([SURFACE_TYPES.WALL, SURFACE_TYPES.OUT_OF_BOUNDS, undefined]);
  const routes = [{ id: 'main', pts: geo.main }, ...geo.branches.map((b) => ({ id: b.def.id, pts: b.pts }))];
  for (const { id, pts } of routes) {
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      const q = pts[Math.min(pts.length - 1, i + 1)] === p ? pts[i - 1] : pts[Math.min(pts.length - 1, i + 1)];
      const len = Math.hypot(q.x - p.x, q.y - p.y) || 1;
      const nx = -(q.y - p.y) / len;
      const ny = (q.x - p.x) / len;
      const reach = (p.halfWidth || 20) - 4;
      for (const lat of [-reach, 0, reach]) {
        const s = surfAt(p.x + nx * lat, p.y + ny * lat);
        assert.ok(!bad.has(s), `${id} point ${i} (${p.x.toFixed(0)},${p.y.toFixed(0)}) lat ${lat.toFixed(0)}: surface ${s}`);
      }
    }
  }
  assert.ok(geo.total > 10000 && geo.total < 12500, `lap length ${geo.total}`);
});

await test('water: the lap wade stays shallower than any car drowns; L14 reaches 6 wu', () => {
  // Pools level at the lowest rim (see Track water pools); measure the depth directly.
  const W = PG.L14_WATER;
  const l = lane('L14');
  const rim = laneH('L14', W.u0 - 20);
  const deep = rim - laneH('L14', W.deep);
  assert.ok(Math.abs(deep - W.depth) <= 0.1, `L14 depth ${deep}`);
  const geo = PG.lapGeometry();
  const [a, b] = geo.features.water;
  let maxDepth = 0;
  for (let s = a; s < b; s += 4) {
    const p = geo.main[Math.round((s / geo.total) * geo.main.length) % geo.main.length];
    maxDepth = Math.max(maxDepth, PG.PG_BASE - hAt(p.x, p.y));
  }
  assert.ok(maxDepth > 2 && maxDepth <= 2.6, `lap wade depth ${maxDepth}`);
  assert.ok(maxDepth < 0.5 * 6.9, 'a car (body 6.9) drowns at half its height');
  assert.ok(l.x0 > 0);
});

await test('sector manifest: every fixture covered, ids unique, every sector resolvable', () => {
  const ids = new Set();
  for (const s of SECTORS.SECTORS) {
    assert.ok(!ids.has(s.id), `duplicate ${s.id}`);
    ids.add(s.id);
    for (const key of ['id', 'fixture', 'path', 'start', 'end', 'drive', 'surfaces', 'recipe', 'weather', 'metrics', 'timeout', 'recovery']) {
      assert.ok(s[key] !== undefined, `${s.id}.${key}`);
    }
    const pose = SECTORS.resolveStartPose(s);
    assert.ok(Number.isFinite(pose.x) && Number.isFinite(pose.y) && Number.isFinite(pose.heading), `${s.id} start pose`);
    assert.ok(!new Set([SURFACE_TYPES.WALL, SURFACE_TYPES.OUT_OF_BOUNDS]).has(surfAt(pose.x, pose.y)), `${s.id} starts on a wall`);
  }
  const fixtures = new Set(SECTORS.SECTORS.map((s) => s.fixture));
  for (const f of SECTORS.FIXTURES) assert.ok(fixtures.has(f), `fixture ${f} has no sector`);
  assert.equal(SECTORS.FIXTURES.length, 30);
});

// --- 4. no reward route accepts the map ----------------------------------------------------------

const ID = PG.PROVING_GROUND_ID;
// A database that fails the test if anything touches it.
const noDb = new Proxy({}, { get: (_, k) => (k === 'then' ? undefined : () => { throw new Error(`db.${String(k)} touched`); }) });

await test('the map lives only in DEV_MAPS: not in MAPS, any cup, or the par-time tables', () => {
  assert.equal(getDevMapById(ID), mapDef);
  assert.ok(DEV_MAPS.every((m) => m.dev === true && m.parTime == null));
  assert.ok(!MAPS.some((m) => m.id === ID));
  for (const c of CUPS) assert.ok(!getMapsByCup(c.id).some((m) => m.id === ID), `cup ${c.id}`);
  for (const rel of ['routes/api.js', 'server/race-settlement.mjs', 'server/online-server.mjs', 'server/leaderboard-service.mjs']) {
    assert.ok(!fs.readFileSync(path.join(ROOT, rel), 'utf8').includes(ID), `${rel} mentions ${ID}`);
  }
});

await test('competitive descriptors and simulations refuse the map; Practice accepts it', () => {
  for (const mode of ['TIME_TRIAL', 'TOURNAMENT', 'CONTEST', 'ONLINE']) {
    assert.throws(() => buildRaceDescriptor({ mode, mapId: ID, seed: 1 }), /Unknown mapId/, mode);
  }
  const practice = buildRaceDescriptor({ mode: 'PRACTICE', mapId: ID, seed: 1 });
  assert.equal(practice.mapId, ID);
  const forged = { ...practice, mode: 'TIME_TRIAL' };
  const sim = createRaceSimulation(forged, { mapDef });
  assert.equal(sim.code, 'UNKNOWN_MAP');
});

await test('server: track loader, leaderboard, Time Trial and cup events refuse the map', async () => {
  await assert.rejects(async () => loadServerTrack(ID), /Unknown map/);
  const lb = await recordServerRaceLeaderboardEntry(noDb, { mapId: ID, finishTime: 60, playerName: 'X' });
  assert.equal(lb.insertedId, null);
  const tt = await startTimeTrialSession(noDb, { userId: 1, mapId: ID });
  assert.equal(tt.code, 'UNKNOWN_MAP');
  // Tournaments and contests take a cup, never a map id, and getCupById resolves any id
  // (unknown ones fall back to CUPS[0]) to a real cup made only of race maps.
  for (const id of [ID, ...CUPS.map((c) => c.id)]) {
    const cup = getCupById(id);
    assert.ok(CUPS.includes(cup));
    assert.ok(getMapsByCup(cup.id).every((m) => MAPS.includes(m)), `cup ${cup.id}`);
  }
});

console.log(`\n${passed} Proving Ground checks passed${PIN ? ' (digest pinned)' : ''}.`);
