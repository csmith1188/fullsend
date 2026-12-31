<script setup>
import { computed, ref } from 'vue';
import DemoFrame from '../shared/DemoFrame.vue';
import ChassisSelect from '../shared/ChassisSelect.vue';
import PartQualitySelect from '../shared/PartQualitySelect.vue';
import ResetButton from '../shared/ResetButton.vue';
import LiveValue from '../shared/LiveValue.vue';
import LineChart from '../shared/LineChart.vue';
import CompareTable from '../shared/CompareTable.vue';
import { useGameDemo } from '../../lib/use-demo.mjs';
import { specFromBuild, templateBuild, fmt, mph } from '../../lib/load-game.mjs';

const defaults = () => ({ vehicle: 'stock_cars', quality: 'STANDARD', other: 'stock_truck', otherQuality: 'STANDARD' });
const state = ref(defaults());
const { game, loading, error } = useGameDemo();

function pack(id, quality) {
  if (!game.value) return null;
  const g = game.value;
  const build = templateBuild(g, id, quality);
  const { stats, spec, readout } = specFromBuild(g, build);
  const gears = g.driveline.gearTable(spec);
  const top = g.driveline.gearedTopSpeed(spec);
  return { build, stats, spec, readout, gears, top };
}

const left = computed(() => pack(state.value.vehicle, state.value.quality));
const right = computed(() => pack(state.value.other, state.value.otherQuality));

const labels = computed(() => {
  const out = [];
  for (let v = 0; v <= 280; v += 10) out.push(String(v));
  return out;
});

function forceSeries(packRef) {
  if (!game.value || !packRef) return [];
  const g = game.value;
  const spec = packRef.spec;
  const drive = [];
  const resist = [];
  for (let v = 0; v <= 280; v += 10) {
    const b = g.route.longitudinalBudget(spec, g.trackData.SURFACE_TYPES.PAVEMENT, 0, Math.max(v, 1));
    drive.push(b.drive);
    resist.push(b.resist);
  }
  return [
    { label: `${packRef.build.name} drive`, data: drive },
    { label: `${packRef.build.name} resist`, data: resist },
  ];
}

const series = computed(() => [...forceSeries(left.value), ...forceSeries(right.value)]);

function gearRows(p) {
  if (!p) return [];
  return p.gears.map((g) => [String(g.gear), fmt(g.ratio ?? g.torqueMult, 2), fmt((g.maxSpeedFrac || 0) * 100, 0) + '%']);
}
</script>

<template>
  <DemoFrame
    title="Power, torque, gearing, and drivetrain"
    :loading="loading"
    :error="error"
    note="Power, torque, mass, gear table and force budget come from applyBuildToSpec, gearTable, gearedTopSpeed and longitudinalBudget."
  >
    <div class="fs-controls">
      <ChassisSelect v-model="state.vehicle" />
      <PartQualitySelect v-model="state.quality" />
      <ChassisSelect v-model="state.other" />
      <PartQualitySelect v-model="state.otherQuality" />
      <ResetButton @reset="state = defaults()" />
    </div>
    <div v-if="left && right" class="fs-values">
      <LiveValue :label="left.build.name + ' P'" :value="fmt(left.spec.P, 0)" />
      <LiveValue :label="left.build.name + ' T'" :value="fmt(left.spec.T, 0)" />
      <LiveValue :label="left.build.name + ' mass'" :value="fmt(left.spec.mass, 3)" />
      <LiveValue :label="left.build.name + ' top'" :value="`${fmt(mph(game, left.top), 1)} mph`" />
      <LiveValue :label="left.build.name + ' drive'" :value="left.spec.drivetrainMode || '—'" />
      <LiveValue :label="right.build.name + ' P'" :value="fmt(right.spec.P, 0)" />
      <LiveValue :label="right.build.name + ' T'" :value="fmt(right.spec.T, 0)" />
      <LiveValue :label="right.build.name + ' mass'" :value="fmt(right.spec.mass, 3)" />
      <LiveValue :label="right.build.name + ' top'" :value="`${fmt(mph(game, right.top), 1)} mph`" />
      <LiveValue :label="right.build.name + ' drive'" :value="right.spec.drivetrainMode || '—'" />
    </div>
    <LineChart :labels="labels" :datasets="series" x-title="Speed (wu/s)" y-title="Force" />
    <CompareTable :columns="['Gear', 'Torque mult', 'Range']" :rows="gearRows(left)" />
    <CompareTable :columns="['Gear', 'Torque mult', 'Range']" :rows="gearRows(right)" />
  </DemoFrame>
</template>
