<script setup>
import { ref, watch } from 'vue';
import DemoFrame from '../shared/DemoFrame.vue';
import ChassisSelect from '../shared/ChassisSelect.vue';
import PartQualitySelect from '../shared/PartQualitySelect.vue';
import SelectField from '../shared/SelectField.vue';
import ResetButton from '../shared/ResetButton.vue';
import LiveValue from '../shared/LiveValue.vue';
import CompareTable from '../shared/CompareTable.vue';
import { useGameDemo } from '../../lib/use-demo.mjs';
import { specFromBuild, templateBuild, fmt } from '../../lib/load-game.mjs';
import { makeDocsFixtureTrack } from '../../lib/ai-fixture.mjs';

const defaults = () => ({
  vehicle: 'ai_magenta',
  quality: 'STANDARD',
  cup: 'green',
  surface: 'PAVEMENT',
});
const state = ref(defaults());
const { game, loading, error } = useGameDemo();
const running = ref(false);
const latest = ref({});
const history = ref([]);
const status = ref('');

async function runTrace() {
  if (!game.value) return;
  running.value = true;
  status.value = 'Running real AI on a PNG-free oval fixture…';
  latest.value = {};
  history.value = [];
  try {
    const g = game.value;
    const { track } = makeDocsFixtureTrack(g, { surfaceKey: state.value.surface });
    const build = templateBuild(g, state.value.vehicle, state.value.quality);
    const { spec } = specFromBuild(g, build);
    const grid = track.getStartGrid(1)[0];
    const z = g.physics.restingHeightAt(track, grid.x, grid.y, grid.heading);
    const racer = g.physics.createRacer(spec, grid, false, 1, z, spec.transmissionMode, { build, seed: 1 });
    racer.startedRace = true;
    racer.isAI = true;
    const difficulty = state.value.cup === 'black' ? 1.1 : state.value.cup === 'blue' ? 1.05 : 1;
    g.ai.initAIProfile(racer, 0, difficulty, 1);
    racer.spec = g.physics.applyBotAssist(racer.spec, racer.ai);
    const recorder = new g.DecisionRecorder();
    g.trace.setAIDecisionObserver((who, kind, data, tick) => {
      recorder.record(who.id || 1, kind, data, tick, tick / 60);
    });
    const world = { racers: [racer], track, boulders: [], raceTime: 0, totalLaps: 1 };
    const dt = 1 / 60;
    try {
      for (let tick = 1; tick <= 240; tick++) {
        g.trace.setAITraceTick(tick);
        const input = g.ai.computeAIInput(racer, track, world.racers, racer, dt, 1, world.boulders);
        g.worldStep.stepWorld(world, () => input, { countLaps: false });
        world.raceTime += dt;
      }
    } finally {
      g.trace.setAIDecisionObserver(null);
    }
    const car = recorder.car(racer.id || 1);
    latest.value = car.latest || {};
    history.value = (car.history || []).slice(-12).map((ev) => [
      String(ev.tick),
      ev.kind,
      ev.changed ? 'changed' : '',
      JSON.stringify(ev.data).slice(0, 180),
    ]);
    status.value = `Finished ${fmt(world.raceTime, 2)} s. Speed ${fmt(racer.speed, 1)} wu/s. Integrity ${fmt(racer.integrity, 1)}.`;
  } catch (err) {
    status.value = err && err.message ? err.message : String(err);
  } finally {
    running.value = false;
  }
}

watch(game, (g) => { if (g) runTrace(); });

function latestSummary(kind) {
  const ev = latest.value[kind];
  if (!ev) return '—';
  const d = ev.data || {};
  if (kind === 'controls') return `${d.intent || '—'} · boost ${d.boostReason || '—'} · thr ${fmt(d.throttle ?? 0, 2)}`;
  if (kind === 'route') return `branch ${d.branchIdx} take=${d.take} Δ${fmt(d.deltaSec ?? 0, 2)}s`;
  if (kind === 'line') return `guide ${d.guide} chosen ${d.chosenIdx}`;
  if (kind === 'maneuver') return `${d.event || ''} ${d.type || ''} ${d.phase || ''}`;
  return JSON.stringify(d).slice(0, 80);
}
</script>

<template>
  <DemoFrame
    title="AI decision inspector"
    :loading="loading || running"
    :error="error"
    note="This runs computeAIInput and stepWorld on an in-memory oval. Decisions come from setAIDecisionObserver. The course is a fixture, not a shipped race map."
  >
    <div class="fs-controls">
      <ChassisSelect v-model="state.vehicle" />
      <PartQualitySelect v-model="state.quality" />
      <SelectField v-model="state.cup" label="Cup" :options="[{value:'green',label:'Green'},{value:'blue',label:'Blue'},{value:'black',label:'Black'}]" />
      <SelectField v-model="state.surface" label="Road surface" :options="[{value:'PAVEMENT',label:'Pavement'},{value:'DIRT',label:'Dirt'},{value:'DIRT_TRACK',label:'Dirt Track'}]" />
      <button type="button" class="fs-btn" @click="runTrace">Run 4 seconds</button>
      <ResetButton @reset="state = defaults(); runTrace()" />
    </div>
    <p class="fs-demo-note">{{ status }}</p>
    <div class="fs-values">
      <LiveValue label="Controls" :value="latestSummary('controls')" />
      <LiveValue label="Line" :value="latestSummary('line')" />
      <LiveValue label="Route" :value="latestSummary('route')" />
      <LiveValue label="Maneuver" :value="latestSummary('maneuver')" />
    </div>
    <CompareTable :columns="['Tick', 'Kind', '', 'Data']" :rows="history" />
  </DemoFrame>
</template>
