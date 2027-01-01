<script setup>
import { computed, ref } from 'vue';
import DemoFrame from '../shared/DemoFrame.vue';
import SelectField from '../shared/SelectField.vue';
import ResetButton from '../shared/ResetButton.vue';
import LineChart from '../shared/LineChart.vue';
import { useGameDemo } from '../../lib/use-demo.mjs';

const defaults = () => ({ weather: 'clear', month: '12' });
const state = ref(defaults());
const { game, loading, error } = useGameDemo();

const MONTHS = [
  { value: '6', label: 'June 1' }, { value: '9', label: 'September 1' }, { value: '12', label: 'December 1' },
];
const weathers = computed(() => (game.value
  ? game.value.config.WEATHER_LIST.filter((w) => w.id !== 'night').map((w) => ({ value: w.id, label: w.label }))
  : []));

const points = computed(() => {
  if (!game.value) return [];
  const { config, fog, calendar } = game.value;
  const out = [];
  for (let m = 3 * 60; m <= 13 * 60; m += 10) {
    const career = { month: Number(state.value.month), day: 1, yearOffset: 0, hour: Math.floor(m / 60), minute: m % 60 };
    const strength = fog.morningFogStrength(career, state.value.weather);
    const f = fog.fogOf(fog.withFog(config.getWeatherMode(state.value.weather), strength));
    out.push({ label: calendar.formatHour(career.hour, career.minute), start: f.start, end: f.start + f.range });
  }
  return out;
});
const labels = computed(() => points.value.map((p) => p.label));
const datasets = computed(() => [
  { label: 'Haze starts', data: points.value.map((p) => p.start) },
  { label: 'Haze full', data: points.value.map((p) => p.end) },
]);
</script>

<template>
  <DemoFrame
    title="Fog distance through the morning"
    :loading="loading"
    :error="error"
    note="Live game logic: morningFogStrength and withFog at each time of day. Distances are world units from the camera."
  >
    <div class="fs-controls">
      <SelectField v-model="state.weather" label="Weather" :options="weathers" />
      <SelectField v-model="state.month" label="Date" :options="MONTHS" />
      <ResetButton @reset="state = defaults()" />
    </div>
    <LineChart :labels="labels" :datasets="datasets" x-title="Time of day" y-title="Distance (wu)" />
  </DemoFrame>
</template>
