<script setup>
import { computed, ref } from 'vue';
import DemoFrame from '../shared/DemoFrame.vue';
import ChassisSelect from '../shared/ChassisSelect.vue';
import PartQualitySelect from '../shared/PartQualitySelect.vue';
import SelectField from '../shared/SelectField.vue';
import NumSlider from '../shared/NumSlider.vue';
import NumInput from '../shared/NumInput.vue';
import ResetButton from '../shared/ResetButton.vue';
import LiveValue from '../shared/LiveValue.vue';
import LineChart from '../shared/LineChart.vue';
import CompareTable from '../shared/CompareTable.vue';
import SideBySide from '../shared/SideBySide.vue';
import { useGameDemo } from '../../lib/use-demo.mjs';
import { specFromBuild, templateBuild, fmt } from '../../lib/load-game.mjs';

const defaults = () => ({
  stat: 'handling',
  raw: 8,
  vehicle: 'stock_suv',
  quality: 'STANDARD',
  other: 'ai_emerald',
  otherQuality: 'HIGH',
});

const state = ref(defaults());
const { game, loading, error } = useGameDemo();

const STATS = [
  { value: 'handling', label: 'Handling' },
  { value: 'lift', label: 'Lift' },
  { value: 'power', label: 'Power' },
  { value: 'torque', label: 'Torque' },
];

const detail = computed(() => {
  if (!game.value) return null;
  return game.value.parts.statDetail(state.value.stat, state.value.raw);
});

const labels = computed(() => {
  const out = [];
  for (let r = -6; r <= 24; r += 1) out.push(String(r));
  return out;
});

const series = computed(() => {
  if (!game.value) return [];
  const g = game.value;
  const linear = [];
  const effective = [];
  for (let r = -6; r <= 24; r += 1) {
    const d = g.parts.statDetail(state.value.stat, r);
    linear.push(d.linear);
    effective.push(d.effective);
  }
  return [
    { label: 'Linear norm', data: linear },
    { label: 'Effective soft-capped norm', data: effective },
  ];
});

function buildSummary(id, quality) {
  if (!game.value) return null;
  const build = templateBuild(game.value, id, quality);
  const { stats, spec, readout } = specFromBuild(game.value, build);
  return { build, stats, spec, readout };
}

const left = computed(() => buildSummary(state.value.vehicle, state.value.quality));
const right = computed(() => buildSummary(state.value.other, state.value.otherQuality));

function rowsFor(summary) {
  if (!summary || !summary.stats.statDetails) return [];
  return Object.entries(summary.stats.statDetails).map(([key, d]) => [
    key,
    fmt(d.raw, 2),
    fmt(d.effective, 3),
    fmt(d.marginal, 3),
  ]);
}
</script>

<template>
  <DemoFrame
    title="Stats and diminishing returns"
    :loading="loading"
    :error="error"
    note="Curves call softStatNorm and statDetail. Build tables use computeBuildStats.statDetails."
  >
    <div class="fs-controls">
      <SelectField v-model="state.stat" label="Stat" :options="STATS" />
      <NumSlider v-model="state.raw" label="Raw points" :min="-6" :max="24" :step="0.5" />
      <NumInput v-model="state.raw" label="Raw points (typed)" :min="-6" :max="24" :step="0.5" />
      <ResetButton @reset="state = defaults()" />
    </div>
    <div v-if="detail" class="fs-values">
      <LiveValue label="Raw" :value="fmt(detail.raw, 2)" />
      <LiveValue label="Linear" :value="fmt(detail.linear, 3)" />
      <LiveValue label="Effective" :value="fmt(detail.effective, 3)" />
      <LiveValue label="Gain from +1" :value="fmt(detail.marginal, 3)" />
      <LiveValue label="Loss from -1" :value="fmt(detail.marginalDown, 3)" />
    </div>
    <LineChart :labels="labels" :datasets="series" x-title="Raw stat points" y-title="Norm" />
    <div class="fs-controls">
      <ChassisSelect v-model="state.vehicle" />
      <PartQualitySelect v-model="state.quality" />
      <ChassisSelect v-model="state.other" />
      <SelectField v-model="state.otherQuality" label="Compare quality" :options="[{value:'LOW',label:'LOW'},{value:'STANDARD',label:'STANDARD'},{value:'HIGH',label:'HIGH'}]" />
    </div>
    <SideBySide>
      <template #left>
        <p v-if="left"><strong>{{ left.build.name }}</strong> · {{ fmt(left.readout.topSpeedMph, 1) }} mph</p>
        <CompareTable :columns="['Stat', 'Raw', 'Effective', '+1']" :rows="rowsFor(left)" />
      </template>
      <template #right>
        <p v-if="right"><strong>{{ right.build.name }}</strong> · {{ fmt(right.readout.topSpeedMph, 1) }} mph</p>
        <CompareTable :columns="['Stat', 'Raw', 'Effective', '+1']" :rows="rowsFor(right)" />
      </template>
    </SideBySide>
  </DemoFrame>
</template>
