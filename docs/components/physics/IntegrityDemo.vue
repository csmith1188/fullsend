<script setup>
import { computed, ref, watch } from 'vue';
import DemoFrame from '../shared/DemoFrame.vue';
import ChassisSelect from '../shared/ChassisSelect.vue';
import PartQualitySelect from '../shared/PartQualitySelect.vue';
import SelectField from '../shared/SelectField.vue';
import NumSlider from '../shared/NumSlider.vue';
import ToggleField from '../shared/ToggleField.vue';
import ResetButton from '../shared/ResetButton.vue';
import LiveValue from '../shared/LiveValue.vue';
import LineChart from '../shared/LineChart.vue';
import BarChart from '../shared/BarChart.vue';
import CompareTable from '../shared/CompareTable.vue';
import { useGameDemo } from '../../lib/use-demo.mjs';
import { specFromBuild, templateBuild, scenarioById, fmt, wuFromMph } from '../../lib/load-game.mjs';
import { SURFACE_OPTIONS, weatherIsRain, drivenSurface } from '../../lib/surfaces.mjs';

const defaults = () => ({
  vehicle: 'stock_suv',
  quality: 'STANDARD',
  surface: 'DIRT',
  weather: 'clear',
  speedMph: 40,
  distance: 800,
  roughness: 0.25,
  boost: false,
  drift: false,
});

const state = ref(defaults());
const { game, loading, error } = useGameDemo();
const liveRun = ref(null);

const result = computed(() => {
  if (!game.value) return null;
  const g = game.value;
  const build = templateBuild(g, state.value.vehicle, state.value.quality);
  const { spec } = specFromBuild(g, build);
  const surface = drivenSurface(g, state.value.surface, state.value.weather);
  const mat = g.materials.materialFor(surface);
  const abrasion = g.materials.abrasionOn(mat, { cross: 0.1, roughness: state.value.roughness });
  const speed = wuFromMph(g, state.value.speedMph);
  const liftArmor = spec.liftArmor ?? 0;
  const wearArmor = spec.wearArmor ?? 0;
  const abrasionRate = g.terrain.ABRASION_DAMAGE * abrasion * Math.pow(Math.max(speed, 0) / 100, 1.5) * (1 - liftArmor);
  const boostRate = state.value.boost ? g.boostPolicy.boostDrainRate(spec) : 0;
  const driveMult = spec.drivetrainMode === 'FWD' ? 0.45 : 1;
  const driftRate = state.value.drift
    ? g.physics.computeDriftWearRate(spec.weightFactor, speed, wearArmor) * driveMult
    : 0;
  const total = abrasionRate + boostRate + driftRate;
  const time = speed > 1 ? state.value.distance / speed : 0;
  const spent = total * time;
  const remain = Math.max(0, 100 - spent);
  const untilFail = total > 0.01 ? 100 / total : Infinity;
  const distFail = Number.isFinite(untilFail) ? untilFail * speed : Infinity;
  return {
    spec, surface, abrasion, abrasionRate, boostRate, driftRate, total, time, remain, untilFail, distFail, speed,
  };
});

const timeLabels = computed(() => {
  if (!result.value) return [];
  const labels = [];
  const tMax = Math.min(30, Math.max(4, result.value.time || 8));
  for (let t = 0; t <= tMax; t += tMax / 20) labels.push(t.toFixed(1));
  return labels;
});

const remainSeries = computed(() => {
  if (!result.value) return [];
  const data = timeLabels.value.map((t) => Math.max(0, 100 - result.value.total * Number(t)));
  return [{ label: 'Remaining Integrity (constant conditions)', data }];
});

function runLive() {
  if (!game.value) return;
  const g = game.value;
  const id = state.value.boost ? 'boost' : 'rough';
  const scenario = scenarioById(g, id);
  if (!scenario) return;
  const build = templateBuild(g, state.value.vehicle, state.value.quality);
  liveRun.value = g.runScenario(g.mods, scenario, {
    build,
    entryMph: state.value.speedMph,
    knob: id === 'rough' ? Math.max(0.5, state.value.roughness * 10) : null,
    seed: 1,
  });
}

watch([game, state], () => { if (game.value) runLive(); }, { deep: true });

const causeRows = computed(() => {
  if (!liveRun.value) return [];
  return Object.entries(liveRun.value.summary.byCause).map(([cause, amount]) => [cause, fmt(amount, 2)]);
});
</script>

<template>
  <DemoFrame
    title="Integrity and damage"
    :loading="loading"
    :error="error"
    note="Abrasion uses abrasionOn and ABRASION_DAMAGE. Boost and drift use boostDrainRate and computeDriftWearRate. Remaining Integrity over time is an estimate under constant speed, surface and inputs. The live run is Rig Lab stepWorld (rough or boost)."
  >
    <div class="fs-controls">
      <ChassisSelect v-model="state.vehicle" />
      <PartQualitySelect v-model="state.quality" />
      <SelectField v-model="state.surface" label="Surface" :options="SURFACE_OPTIONS" />
      <NumSlider v-model="state.speedMph" label="Speed (mph)" :min="5" :max="90" :step="1" />
      <NumSlider v-model="state.distance" label="Distance (wu)" :min="100" :max="3000" :step="50" />
      <NumSlider v-model="state.roughness" label="Roughness" :min="0" :max="0.8" :step="0.05" />
      <ToggleField v-model="state.boost" label="Hold boost" />
      <ToggleField v-model="state.drift" label="Hold drift" />
      <ResetButton @reset="state = defaults()" />
    </div>
    <div v-if="result" class="fs-values">
      <LiveValue label="Abrasion /s" :value="fmt(result.abrasionRate, 2)" />
      <LiveValue label="Boost /s" :value="fmt(result.boostRate, 2)" />
      <LiveValue label="Drift /s" :value="fmt(result.driftRate, 2)" />
      <LiveValue label="Combined /s" :value="fmt(result.total, 2)" />
      <LiveValue label="Time for distance" :value="`${fmt(result.time, 2)} s`" />
      <LiveValue label="Integrity left (estimate)" :value="fmt(result.remain, 1)" />
      <LiveValue label="Seconds to 0 (estimate)" :value="Number.isFinite(result.untilFail) ? fmt(result.untilFail, 1) : 'no drain'" />
      <LiveValue label="Distance to 0 (estimate)" :value="Number.isFinite(result.distFail) ? `${fmt(result.distFail, 0)} wu` : '—'" />
      <LiveValue label="Lift Armor" :value="fmt(result.spec.liftArmor ?? 0, 3)" />
      <LiveValue label="Wear Armor" :value="fmt(result.spec.wearArmor ?? 0, 3)" />
    </div>
    <BarChart
      v-if="result"
      :labels="['Abrasion', 'Boost', 'Drift']"
      :datasets="[{ label: 'Integrity / s', data: [result.abrasionRate, result.boostRate, result.driftRate] }]"
      y-title="Integrity / s"
    />
    <LineChart :labels="timeLabels" :datasets="remainSeries" x-title="Seconds" y-title="Integrity" />
    <p v-if="liveRun" class="fs-demo-note">
      Live {{ state.boost ? 'boost' : 'rough' }} run: Integrity {{ fmt(liveRun.summary.finalIntegrity, 1) }}
      after {{ fmt(liveRun.summary.duration, 2) }} s, damage {{ fmt(liveRun.summary.totalDamage, 2) }}.
    </p>
    <CompareTable v-if="causeRows.length" :columns="['Cause', 'Integrity']" :rows="causeRows" />
  </DemoFrame>
</template>
