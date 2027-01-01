// Headless checks for map chunks: rotation, endless road layout, streaming, seam driving, wrong way.
//   node tools/test-map-chunks.mjs

import { loadSim, labBuilds } from './physics-lab/lib.mjs';
import { createRacer, restingHeightAt } from '../public/src/physics.js';
import { stepWorld } from '../public/src/sim/world-step.js';
import {
  CHUNK_SIZE,
  SOCKET_CENTER,
  STREAM_KEEP_DISTANCE,
  chunkKey,
  generateChunkLayers,
  listStarterChunkDefs,
  validateChunkDef,
  rotateChunkLayers,
  rotateChunkDef,
  socketsCompatible,
  oppositeEdge,
} from '../public/src/map-chunks.js';
import { ChunkStreamer } from '../public/src/chunk-streamer.js';
import { ChunkedTrack, makePlacedChunk } from '../public/src/chunked-track.js';
import { ATLAS_SIZE } from '../public/src/chunk-atlas.js';
import { WRONG_WAY_DELAY_SEC } from '../public/src/config.js';

let failed = 0;
function check(name, ok, detail = '') {
  if (ok) console.log(`ok  ${name}`);
  else {
    failed++;
    console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

check('chunks are 1024 wide', CHUNK_SIZE === 1024, String(CHUNK_SIZE));
check('atlas fits a 4096 texture', ATLAS_SIZE <= 4096, String(ATLAS_SIZE));

for (const def of listStarterChunkDefs()) {
  const problems = validateChunkDef(def);
  check(`validate ${def.id}`, problems.length === 0, problems.join('; '));
  const layers = generateChunkLayers(def);
  const once = rotateChunkLayers(layers, 1);
  const back = rotateChunkLayers(once, 3);
  let same = true;
  for (let i = 0; i < layers.surface.length; i++) {
    if (layers.surface[i] !== back.surface[i] || layers.visual[i] !== back.visual[i]) { same = false; break; }
  }
  check(`rotate round-trip ${def.id}`, same);
  const rdef = rotateChunkDef(def, 1);
  check(`rotate sockets ${def.id}`, rdef.sockets.length === def.sockets.length);
}

const straight = listStarterChunkDefs().find((d) => d.id === 'straight');
const north = straight.sockets.find((s) => s.edge === 'N');
const south = straight.sockets.find((s) => s.edge === 'S');
check('straight opposite sockets', oppositeEdge('N') === 'S');
check('south matches neighbor north', socketsCompatible(south, north));

const layers = generateChunkLayers(straight);
const track = new ChunkedTrack({ id: 'endless-chunks', maxHeight: 88, heightEncoding: 'rg16' });
track.integrateChunk(makePlacedChunk({ cx: 0, cy: 0, def: straight, layers, turns: 0 }));
track.integrateChunk(makePlacedChunk({ cx: 0, cy: 1, def: straight, layers, turns: 0 }));
const a = track.getSurfaceAt(SOCKET_CENTER, CHUNK_SIZE - 0.8);
const b = track.getSurfaceAt(SOCKET_CENTER, CHUNK_SIZE + 0.2);
check('seam surface stays pavement', a === 'PAVEMENT' && b === 'PAVEMENT', `${a} / ${b}`);
const h0 = track.getTerrainHeightAt(SOCKET_CENTER, CHUNK_SIZE - 0.6);
const h1 = track.getTerrainHeightAt(SOCKET_CENTER, CHUNK_SIZE + 0.4);
check('seam height continuous', Math.abs(h0 - h1) < 0.05, `${h0} vs ${h1}`);
const wallA = track.getSurfaceAt(SOCKET_CENTER + 76, CHUNK_SIZE - 0.8);
const wallB = track.getSurfaceAt(SOCKET_CENTER + 76, CHUNK_SIZE + 0.2);
check('seam wall stays wall', wallA === 'WALL' && wallB === 'WALL', `${wallA} / ${wallB}`);

// Road layout, without rasters: every seed must keep going both ways, never cross itself, and never
// load a field where the road turns out to run.
{
  let dead = 0;
  let crossed = 0;
  let fieldOnRoad = 0;
  let mostResident = 0;
  const inset = 8;
  for (let seed = 1; seed <= 60; seed++) {
    for (const startId of ['straight', 'technical', 'corner']) {
      const s = new ChunkStreamer({ seed, startId });
      const resident = new Map();
      s._unloadFar = (x, y) => {
        for (const [key, c] of resident) {
          const gap = Math.max(c.cx * CHUNK_SIZE - x, x - (c.cx + 1) * CHUNK_SIZE, c.cy * CHUNK_SIZE - y, y - (c.cy + 1) * CHUNK_SIZE);
          if (gap > STREAM_KEEP_DISTANCE) resident.delete(key);
        }
      };
      s.ensureChunk = async (cx, cy, spec) => {
        const key = chunkKey(cx, cy);
        if (!resident.has(key)) resident.set(key, { cx, cy, field: spec.def.type === 'field' });
      };
      await s.start();
      for (const step of [1, -1]) {
        let cell = s.pathCell(0, 0);
        for (let i = 0; i < 40; i++) {
          // Visit the cell's corners too: that is where the most chunks stay resident.
          for (const [fx, fy] of [[inset, inset], [CHUNK_SIZE - inset, inset], [inset, CHUNK_SIZE - inset], [CHUNK_SIZE - inset, CHUNK_SIZE - inset]]) {
            await s.syncAround(cell.cx * CHUNK_SIZE + fx, cell.cy * CHUNK_SIZE + fy);
            mostResident = Math.max(mostResident, resident.size);
            for (const [key, c] of resident) if (c.field && s.pathIndex.has(key)) fieldOnRoad++;
          }
          const next = s.path[s.path.indexOf(cell) + step];
          if (!next) { dead++; break; }
          cell = next;
        }
        resident.clear();
      }
      if (s.pathIndex.size !== s.path.length) crossed++;
    }
  }
  check('road never ends', dead === 0, `${dead} dead ends`);
  check('road never crosses itself', crossed === 0, `${crossed} crossings`);
  check('no field loads where the road runs', fieldOnRoad === 0, String(fieldOnRoad));
  check('resident chunks fit the atlas', mostResident <= new ChunkedTrack({}).maxSlots, String(mostResident));
}

const streamer = new ChunkStreamer({ seed: 11, startId: 'straight' });
await streamer.start();
check('start keeps the 3x3 around the player', streamer.track.residentCount() === 9, String(streamer.track.residentCount()));
const shared = [...streamer.track.chunks.values()].filter((c) => c.type === 'field');
check('field chunks share one raster', shared.length > 1 && shared.every((c) => c.surface === shared[0].surface));
const walked = streamer.path[streamer.path.indexOf(streamer.pathCell(0, 0)) + 2];
await streamer.syncAround((walked.cx + 0.5) * CHUNK_SIZE, (walked.cy + 0.5) * CHUNK_SIZE);
check('chunks unload behind', streamer.stats.unloads > 0 && streamer.track.residentCount() <= 16, String(streamer.track.residentCount()));
check('the chunk under the player is road', streamer.track.getChunk(walked.cx, walked.cy)?.type === walked.type);
await streamer.syncAround(SOCKET_CENTER, 96);
check('backtrack reloads the start chunk', streamer.track.getChunk(0, 0)?.type === 'straight');
streamer.setWeather('snow');
const snowy = [...streamer.track.chunks.values()].filter((c) => c.type === 'field');
check('weather tint stays shared', snowy.every((c) => c.visual === snowy[0].visual && c.visual !== c.visualRaw));

const sim = await loadSim();
const build = labBuilds(sim).starter;
const spec = sim.config.applyBuildToSpec(sim.config.VEHICLES[0], sim.parts.computeBuildStats(build));
const DT = 1 / 60;

/** Follow the streamed road with the real physics. dir 1 drives with the race direction, -1 against it. */
async function driveRoad({ seed, startId, dir, chunks, maxSeconds }) {
  const s = new ChunkStreamer({ seed, startId });
  await s.start();
  const car = createRacer(spec, 0, true, 0);
  car.x = SOCKET_CENTER;
  car.y = 96;
  car.heading = dir * Math.PI / 2;
  car.groundZ = restingHeightAt(s.track, car.x, car.y, car.heading);
  car.z = car.groundZ;
  const world = { track: s.track, racers: [car], boulders: [], particles: [] };
  const seen = new Set();
  const out = { chunks: 0, types: new Set(), oob: false, longestWrong: 0, movingSec: 0, wrongSec: 0 };
  let wrongFor = 0;
  for (let i = 0; i < maxSeconds / DT && seen.size < chunks; i++) {
    const pts = s.track.spline;
    let at = s.track.findClosestSpline(car.x, car.y).index;
    for (let left = 60; left > 0 && pts[at + dir]; at += dir) left -= Math.hypot(pts[at + dir].x - pts[at].x, pts[at + dir].y - pts[at].y);
    const want = Math.atan2(pts[at].y - car.y, pts[at].x - car.x);
    const err = Math.atan2(Math.sin(want - car.heading), Math.cos(want - car.heading));
    const cruise = Math.abs(err) > 0.35 ? 45 : 80;
    stepWorld(world, () => ({
      throttle: car.speed < cruise ? 1 : 0, brake: car.speed > cruise + 15 ? 1 : 0,
      steer: Math.max(-1, Math.min(1, err * 2.5)), drift: false, boost: false,
    }), { dt: DT, countLaps: false });
    await s.syncAround(car.x, car.y);
    if (car.surface === 'OUT_OF_BOUNDS' || car.exploded) { out.oob = true; break; }
    const here = s.track.getChunk(Math.floor(car.x / CHUNK_SIZE), Math.floor(car.y / CHUNK_SIZE));
    seen.add(chunkKey(here.cx, here.cy));
    out.types.add(`${here.type}:${here.turns}`);
    if (car.speed > 39) {
      out.movingSec += DT;
      if (car.wrongWay) out.wrongSec += DT;
    }
    wrongFor = car.wrongWay ? wrongFor + DT : 0;
    out.longestWrong = Math.max(out.longestWrong, wrongFor);
  }
  out.chunks = seen.size;
  return out;
}

const forwardTypes = new Set();
for (const [seed, startId] of [[1337, 'straight'], [5, 'corner'], [9, 'technical']]) {
  const fwd = await driveRoad({ seed, startId, dir: 1, chunks: 14, maxSeconds: 420 });
  for (const t of fwd.types) forwardTypes.add(t);
  check(`${startId}: drives 14 generated chunks`, fwd.chunks === 14 && !fwd.oob, `chunks=${fwd.chunks} oob=${fwd.oob}`);
  check(`${startId}: no wrong way going forward`, fwd.wrongSec === 0, `${fwd.wrongSec.toFixed(2)}s of ${fwd.movingSec.toFixed(0)}s`);
  const back = await driveRoad({ seed, startId, dir: -1, chunks: 5, maxSeconds: 200 });
  check(`${startId}: wrong way going backward`, back.chunks === 5 && back.longestWrong > WRONG_WAY_DELAY_SEC && back.wrongSec > back.movingSec * 0.95, `chunks=${back.chunks} oob=${back.oob} ${back.wrongSec.toFixed(1)}s of ${back.movingSec.toFixed(1)}s`);
}
check('forward drives crossed rotated chunks', [...forwardTypes].some((t) => t === 'technical:2' || t === 'straight:2') && [...forwardTypes].filter((t) => t.startsWith('corner')).length >= 2, [...forwardTypes].join(' '));

if (failed) {
  console.error(`\n${failed} check(s) failed`);
  process.exit(1);
}
console.log('\nall chunk checks passed');
