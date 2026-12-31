<script setup>
import { computed, ref, watch } from 'vue';
import DemoFrame from '../shared/DemoFrame.vue';
import ChassisSelect from '../shared/ChassisSelect.vue';
import PartQualitySelect from '../shared/PartQualitySelect.vue';
import SelectField from '../shared/SelectField.vue';
import ResetButton from '../shared/ResetButton.vue';
import LiveValue from '../shared/LiveValue.vue';
import LineChart from '../shared/LineChart.vue';
import { useGameDemo } from '../../lib/use-demo.mjs';
import { specFromBuild, templateBuild, scenarioById, fmt, mph } from '../../lib/load-game.mjs';
import { SURFACE_OPTIONS } from '../../lib/surfaces.mjs';

const defaults = () => ({ vehicle: 'ai_teal', quality: 'STANDARD', surface: 'PAVEMENT', other: 'ai_magenta' });
const state = ref(defaults());
const { game, loading, error } = useGameDemo();
const run = ref(null);

const result = computed(() => {
  if (!game.value) return null;
  const g = game.value;
  const a = specFromBuild(g, templateBuild(g, state.value.vehicle, state.value.quality));
  const b = specFromBuild(g, templateBuild(g, state.value.other, state.value.quality));
  const surface = g.trackData.SURFACE_TYPES[state.value.surface];
  return {
    a,
    b,
    drainA: g.boostPolicy.boostDrainRate(a.spec),
    drainB: g.boostPolicy.boostDrainRate(b.spec),
    gainA: g.boostPolicy.boostGainOn(a.spec, surface, a.spec.liftFactor, 0, false),
    gainB: g.boostPolicy.boostGainOn(b.spec, surface, b.spec.liftFactor, 0, false),
    power: g.physics.BOOST_POWER_MULT,
    wear: g.physics.MANUAL_BOOST_WEAR_RATE,
  };
});

function simulate() {
  if (!game.value) return;
  const g = game.value;
  const scenario = scenarioById(g, 'boost');
  run.value = g.runScenario(g.mods, scenario, {
    build: templateBuild(g, state.value.vehicle, state.value.quality),
    seed: 1,
  });
}

watch([game, state], () => { if (game.value) simulate(); }, { deep: true });

const labels = computed(() => (run.value ? run.value.frames.filter((_, i) => i % 6 === 0).map((f) => f.t.toFixed(1)) : []));
const series = computed(() => {
  if (!run.value || !game.value) return [];
  const boosted = run.value.frames.filter((_, i) => i % 6 === 0).map((f) => mph(game.value, f.speed));
  const ghost = run.value.ghost
    ? run.value.ghost.frames.filter((_, i) => i % 6 === 0).map((f) => mph(game.value, f.speed))
    : [];
  const integ = run.value.frames.filter((_, i) => i % 6 === 0).map((f) => f.integ);
  return [
    { label: 'Boost speed (mph)', data: boosted },
    { label: 'Ghost speed (mph)', data: ghost },
    { label: 'Integrity', data: integ },
  ];
});
</script>

<template>
  <DemoFrame
    title="Boost"
    :loading="loading"
    :error="error"
    note="Drain and surface gain call boostDrainRate and boostGainOn. Acceleration playback is Rig Lab's boost scenario, including the unboosted ghost."
  >
    <div class="fs-controls">
      <ChassisSelect v-model="state.vehicle" />
      <PartQualitySelect v-model="state.quality" />
      <ChassisSelect v-model="state.other" />
      <SelectField v-model="state.surface" label="Surface for gain" :options="SURFACE_OPTIONS" />
      <ResetButton @reset="state = defaults()" />
    </div>
    <div v-if="result" class="fs-values">
      <LiveValue label="BOOST_POWER_MULT" :value="fmt(result.power, 2)" />
      <LiveValue label="Base wear /s" :value="fmt(result.wear, 2)" />
      <LiveValue label="Drain A /s" :value="fmt(result.drainA, 2)" />
      <LiveValue label="Gain A" :value="fmt(result.gainA, 3)" />
      <LiveValue label="Drain B /s" :value="fmt(result.drainB, 2)" />
      <LiveValue label="Gain B" :value="fmt(result.gainB, 3)" />
      <LiveValue label="Wear Armor A" :value="fmt(result.a.spec.wearArmor ?? 0, 3)" />
    </div>
    <p v-if="run" class="fs-demo-note">
      Live run ended at {{ fmt(run.summary.finalIntegrity, 1) }} Integrity after {{ fmt(run.summary.duration, 2) }} s.
    </p>
    <LineChart :labels="labels" :datasets="series" x-title="Seconds" y-title="mph / Integrity" />
  </DemoFrame>
</template>
