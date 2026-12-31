<script setup>
import { computed, ref } from 'vue';
import DemoFrame from '../shared/DemoFrame.vue';
import SelectField from '../shared/SelectField.vue';
import PartQualitySelect from '../shared/PartQualitySelect.vue';
import ResetButton from '../shared/ResetButton.vue';
import CompareTable from '../shared/CompareTable.vue';
import BarChart from '../shared/BarChart.vue';
import LiveValue from '../shared/LiveValue.vue';
import { useGameDemo } from '../../lib/use-demo.mjs';
import { specFromBuild, templateBuild, fmt } from '../../lib/load-game.mjs';

const defaults = () => ({
  chassis: 'suv_4dr',
  role: 'stock',
  quality: 'STANDARD',
  mix: 'uniform',
});
const state = ref(defaults());
const { game, loading, error } = useGameDemo();

const CHASSIS = [
  { value: 'cars', label: 'Cars' },
  { value: 'compact_2dr', label: 'Compact' },
  { value: 'suv_4dr', label: 'SUV' },
  { value: 'truck', label: 'Truck' },
];
const ROLES = [
  { value: 'stock', label: 'Stock' },
  { value: 'min', label: 'Minimized' },
  { value: 'max', label: 'Maximized' },
];

function templateId(chassis, role) {
  if (!game.value) return 'starter';
  const list = game.value.templates.getTemplatesByRole
    ? game.value.templates.getTemplatesByRole(role)
    : game.value.templates.getAllTemplates().filter((t) => t.role === role);
  const hit = (list || []).find((t) => t.chassisId === chassis);
  return hit ? hit.id : 'starter';
}

function mixedBuild(build) {
  if (state.value.mix !== 'mixed') return build;
  const next = JSON.parse(JSON.stringify(build));
  const cycle = ['LOW', 'STANDARD', 'HIGH'];
  let i = 0;
  for (const slot of Object.keys(next.parts)) {
    if (slot === 'options') {
      next.parts.options = (next.parts.options || []).map((opt) => ({ ...opt, quality: cycle[i++ % 3] }));
    } else if (next.parts[slot]) {
      next.parts[slot] = { ...next.parts[slot], quality: cycle[i++ % 3] };
    }
  }
  return next;
}

const summary = computed(() => {
  if (!game.value) return null;
  const id = templateId(state.value.chassis, state.value.role);
  const build = mixedBuild(templateBuild(game.value, id, state.value.quality));
  return { id, build, ...specFromBuild(game.value, build) };
});

const qualityRows = computed(() => {
  if (!game.value) return [];
  const id = templateId(state.value.chassis, state.value.role);
  return ['LOW', 'STANDARD', 'HIGH'].map((q) => {
    const { readout } = specFromBuild(game.value, templateBuild(game.value, id, q));
    return [q, fmt(readout.topSpeedMph, 1), fmt(readout.launchAccel, 1), fmt(readout.liftFactor, 3), fmt(readout.weightLb, 0)];
  });
});

const partRows = computed(() => {
  if (!game.value || !summary.value) return [];
  const g = game.value;
  const rows = [];
  const parts = summary.value.build.parts;
  for (const [slot, entry] of Object.entries(parts)) {
    const list = slot === 'options' ? entry : [entry];
    for (const item of list || []) {
      if (!item || !item.partId) continue;
      const def = g.parts.PARTS_CATALOG[item.partId];
      if (!def) continue;
      const adj = g.parts.getAdjustedEffects(def.effects || {}, item.quality, def.intrinsic);
      rows.push([
        slot,
        def.name,
        item.quality,
        fmt(adj.handling || 0, 2),
        fmt(adj.lift || 0, 2),
        fmt(adj.power || 0, 2),
        fmt(adj.torque || 0, 2),
        fmt(def.weight || 0, 0),
      ]);
    }
  }
  return rows;
});

const chassisBars = computed(() => {
  if (!game.value) return { labels: [], datasets: [] };
  const labels = CHASSIS.map((c) => c.label);
  const data = CHASSIS.map((c) => {
    const id = templateId(c.value, state.value.role);
    return specFromBuild(game.value, templateBuild(game.value, id, state.value.quality)).readout.topSpeedMph;
  });
  return { labels, datasets: [{ label: 'Geared top speed (mph)', data }] };
});
</script>

<template>
  <DemoFrame
    title="Part progression"
    :loading="loading"
    :error="error"
    note="Builds come from shipped templates via instantiateTemplateBuild. Stats use computeBuildStats and applyBuildToSpec. Mixed quality cycles LOW / STANDARD / HIGH across slots."
  >
    <div class="fs-controls">
      <SelectField v-model="state.chassis" label="Chassis" :options="CHASSIS" />
      <SelectField v-model="state.role" label="Template role" :options="ROLES" />
      <PartQualitySelect v-model="state.quality" />
      <SelectField v-model="state.mix" label="Quality mix" :options="[{value:'uniform',label:'Uniform'},{value:'mixed',label:'Mixed LOW/STD/HIGH'}]" />
      <ResetButton @reset="state = defaults()" />
    </div>
    <div v-if="summary" class="fs-values">
      <LiveValue label="Top speed" :value="`${fmt(summary.readout.topSpeedMph, 1)} mph`" />
      <LiveValue label="Launch" :value="`${fmt(summary.readout.launchAccel, 1)} wu/s²`" />
      <LiveValue label="Mass" :value="fmt(summary.readout.mass, 3)" />
      <LiveValue label="Lift" :value="fmt(summary.readout.liftFactor, 3)" />
      <LiveValue label="Weight" :value="`${fmt(summary.readout.weightLb, 0)} lb`" />
      <LiveValue label="Climb dirt" :value="`${fmt(summary.readout.climb.dirt * 100, 0)}%`" />
    </div>
    <CompareTable :columns="['Quality', 'Top mph', 'Launch', 'Lift', 'Weight lb']" :rows="qualityRows" />
    <BarChart :labels="chassisBars.labels" :datasets="chassisBars.datasets" y-title="mph" />
    <CompareTable
      :columns="['Slot', 'Part', 'Quality', 'HND', 'LIFT', 'PWR', 'TRQ', 'lb']"
      :rows="partRows"
    />
  </DemoFrame>
</template>
