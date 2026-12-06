import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { PrivateRaceRoom } from '../server/private-race-room.mjs';
import { buildRaceDescriptor } from '../public/src/race-sim.js';
import { makeStarterBuild } from '../server/player-service.mjs';

const fakeWs = { readyState: 3, send() {} };
const build = makeStarterBuild();
const counts = [1, 10, 25, 50, 100];
const seconds = 10;
const ticks = seconds * 60;

function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
}

async function main() {
  const results = [];
  for (const count of counts) {
    const rooms = [];
    const startMem = process.memoryUsage().rss;
    for (let i = 0; i < count; i++) {
      const descriptor = buildRaceDescriptor({
        mode: 'TIME_TRIAL',
        raceId: `load-${count}-${i}`,
        round: 0,
        mapId: 'canyon-rally',
        weather: 'clear',
        isRain: false,
        totalLaps: 3,
        includeAI: true,
        classId: 'STANDARD',
        seed: 1000 + i,
        player2Active: false,
        p1Build: build,
      });
      rooms.push(new PrivateRaceRoom({
        id: descriptor.raceId,
        descriptor,
        userId: 1,
        ws: fakeWs,
        username: 'LoadTest',
        dbGet: async () => null,
        dbRun: async () => ({ changes: 0 }),
      }));
    }

    const roomStepSamples = [];
    const wallStart = performance.now();
    for (let tick = 0; tick < ticks; tick++) {
      for (const room of rooms) {
        const roomStart = performance.now();
        room.accumulator = 1 / 60;
        room._stepFixed(1 / 60);
        roomStepSamples.push(performance.now() - roomStart);
      }
    }
    const wallMs = performance.now() - wallStart;
    const mem = process.memoryUsage();

    const result = {
      rooms: count,
      vehicles: count * 8,
      vehicleSteps: count * 8 * ticks,
      wallMs: Math.round(wallMs),
      roomStepP50Ms: Number(percentile(roomStepSamples, 50).toFixed(3)),
      roomStepP95Ms: Number(percentile(roomStepSamples, 95).toFixed(3)),
      roomStepP99Ms: Number(percentile(roomStepSamples, 99).toFixed(3)),
      rssDeltaMB: Number(((mem.rss - startMem) / 1024 / 1024).toFixed(1)),
      rssMB: Number((mem.rss / 1024 / 1024).toFixed(1)),
    };
    results.push(result);
    console.log(`[LOAD] ${JSON.stringify(result)}`);

    for (const room of rooms) room.close();
  }

  assert.equal(results.length, counts.length);
  console.log(`[PASS] Private room load harness completed for ${counts.join(', ')} all-AI-grid rooms`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
