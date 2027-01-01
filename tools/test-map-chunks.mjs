// Headless checks for 512x512 map chunks, rotation, streaming, and seam driving.
//   node tools/test-map-chunks.mjs

import { loadSim, labBuilds } from './physics-lab/lib.mjs';
import { createRacer, restingHeightAt } from '../public/src/physics.js';
import { stepWorld } from '../public/src/sim/world-step.js';
import {
  CHUNK_SIZE,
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

let failed = 0;
function check(name, ok, detail = '') {
  if (ok) console.log(`ok  ${name}`);
  else {
    failed++;
    console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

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
const a = track.getSurfaceAt(256, 511.2);
const b = track.getSurfaceAt(256, 512.2);
check('seam surface stays pavement', a === 'PAVEMENT' && b === 'PAVEMENT', `${a} / ${b}`);
const h0 = track.getTerrainHeightAt(256, 511.4);
const h1 = track.getTerrainHeightAt(256, 512.4);
check('seam height continuous', Math.abs(h0 - h1) < 0.05, `${h0} vs ${h1}`);
const wallA = track.getSurfaceAt(256 + 76, 511.2);
const wallB = track.getSurfaceAt(256 + 76, 512.2);
check('seam wall stays wall', wallA === 'WALL' && wallB === 'WALL', `${wallA} / ${wallB}`);

const streamer = new ChunkStreamer({ seed: 11, startId: 'straight' });
await streamer.start(256, 96);
check('start resident bounded', streamer.track.residentCount() <= 26, String(streamer.track.residentCount()));
check('two chunks ahead on path', streamer.path.length >= 5, String(streamer.path.length));
await streamer.syncAround(256, 96 + CHUNK_SIZE * 2);
const after = streamer.track.residentCount();
check('moved resident bounded', after <= 50, String(after));
await streamer.syncAround(256, 96);
check('backtrack keeps start chunk', Boolean(streamer.track.getChunk(0, 0)));

const corner = new ChunkStreamer({ seed: 5, startId: 'corner' });
await corner.start(256, 96);
const turned = corner.path.some((c) => c.cx !== 0);
check('corner path leaves the start column or row', turned || corner.path.some((c) => c.type === 'corner'), corner.path.map((c) => `${c.cx},${c.cy}`).join(' '));

const drive = new ChunkStreamer({ seed: 2, startId: 'straight' });
await drive.start(256, 96);
const sim = await loadSim();
const builds = labBuilds(sim);
const build = builds.starter || Object.values(builds)[0];
const spec = sim.config.applyBuildToSpec(sim.config.VEHICLES[0], sim.parts.computeBuildStats(build));
const car = createRacer(spec, 0, true, 0);
car.x = 256;
car.y = 96;
car.heading = Math.PI / 2;
car.groundZ = restingHeightAt(drive.track, car.x, car.y, car.heading);
car.z = car.groundZ;
const world = { track: drive.track, racers: [car], boulders: [], particles: [] };
let oob = false;
for (let i = 0; i < 60 * 12; i++) {
  stepWorld(world, () => ({ throttle: 1, brake: 0, steer: 0, drift: false, boost: false }), { dt: 1 / 60, countLaps: false });
  await drive.syncAround(car.x, car.y);
  if (car.surface === 'OUT_OF_BOUNDS' || car.exploded) {
    oob = true;
    break;
  }
}
check('drive across a seam without OOB', !oob && car.y > 512, `y=${car.y.toFixed(1)} surf=${car.surface} exploded=${car.exploded}`);

if (failed) {
  console.error(`\n${failed} check(s) failed`);
  process.exit(1);
}
console.log('\nall chunk checks passed');
