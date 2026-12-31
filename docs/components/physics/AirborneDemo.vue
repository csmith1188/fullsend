<script setup>
import { computed, ref } from 'vue';
import DemoFrame from '../shared/DemoFrame.vue';
import ChassisSelect from '../shared/ChassisSelect.vue';
import PartQualitySelect from '../shared/PartQualitySelect.vue';
import NumSlider from '../shared/NumSlider.vue';
import ResetButton from '../shared/ResetButton.vue';
import LiveValue from '../shared/LiveValue.vue';
import LineChart from '../shared/LineChart.vue';
import { useGameDemo } from '../../lib/use-demo.mjs';
import { specFromBuild, templateBuild, fmt, mph, wuFromMph } from '../../lib/load-game.mjs';

const defaults = () => ({
  vehicle: 'stock_suv',
  quality: 'STANDARD',
  speedMph: 55,
  lipGrade: 0.18,
  drop: 0,
});
const state = ref(defaults());
const { game, loading, error } = useGameDemo();

const result = computed(() => {
  if (!game.value) return null;
  const g = game.value;
  const build = templateBuild(g, state.value.vehicle, state.value.quality);
  const { spec, readout } = specFromBuild(g, build);
  const speed = wuFromMph(g, state.value.speedMph);
  const vz0 = g.jump.launchVz(speed, Math.max(0, state.value.lipGrade));
  const groundAt = (d) => (d < 0 ? 0 : -state.value.drop);
  const flight = g.jump.predictFlight({
    z0: 0,
    vz0,
    vh0: speed,
    groundAt,
    cda: spec.cda ?? 1,
    mass: spec.mass ?? 1,
  });
  const travel = spec.mechTravel ?? readout.travel ?? 0;
  const mitigation = 1 - (spec.impactArmor ?? 0);
  const dmg = g.jump.landingDamage(flight.impact, spec.liftFactor, mitigation, travel);
  const safe = g.jump.landingSafeSpeed(spec.liftFactor, travel);
  return { spec, readout, speed, vz0, flight, dmg, safe, travel, mitigation };
});

const labels = computed(() => {
  if (!result.value || !game.value) return [];
  const out = [];
  const flight = result.value.flight;
  const n = 24;
  for (let i = 0; i <= n; i++) out.push(((flight.distance * i) / n).toFixed(0));
  return out;
});

const series = computed(() => {
  if (!result.value || !game.value) return [];
  const g = game.value;
  const r = result.value;
  const n = 24;
  const zs = [];
  for (let i = 0; i <= n; i++) {
    const t = (r.flight.t * i) / n;
    const z = r.vz0 * t - 0.5 * g.constants.GRAVITY * t * t;
    zs.push(z);
  }
  return [{ label: 'Ballistic height (wu), gravity from constants.GRAVITY', data: zs }];
});
</script>

<template>
  <DemoFrame
    title="Airborne physics"
    :loading="loading"
    :error="error"
    note="Flight uses predictFlight and launchVz. Landing damage uses landingDamage and landingSafeSpeed. The height chart is the same constant-gravity arc the predictor integrates."
  >
    <div class="fs-controls">
      <ChassisSelect v-model="state.vehicle" />
      <PartQualitySelect v-model="state.quality" />
      <NumSlider v-model="state.speedMph" label="Launch speed (mph)" :min="20" :max="110" :step="1" />
      <NumSlider v-model="state.lipGrade" label="Lip grade" :min="0" :max="0.5" :step="0.02" />
      <NumSlider v-model="state.drop" label="Landing drop (wu)" :min="0" :max="50" :step="1" />
      <ResetButton @reset="state = defaults()" />
    </div>
    <div v-if="result" class="fs-values">
      <LiveValue label="Launch vz" :value="`${fmt(result.vz0, 1)} wu/s`" />
      <LiveValue label="Released" :value="result.flight.released ? 'yes' : 'no'" />
      <LiveValue label="Air time" :value="`${fmt(result.flight.t, 2)} s`" />
      <LiveValue label="Distance" :value="`${fmt(result.flight.distance, 1)} wu`" />
      <LiveValue label="Impact" :value="`${fmt(result.flight.impact, 1)} wu/s`" />
      <LiveValue label="Safe speed" :value="`${fmt(result.safe, 1)} wu/s`" />
      <LiveValue label="Landing damage" :value="fmt(result.dmg, 2)" />
      <LiveValue label="Impact Armor" :value="fmt(result.spec.impactArmor ?? 0, 3)" />
      <LiveValue label="Lift" :value="fmt(result.spec.liftFactor, 3)" />
    </div>
    <svg v-if="result" class="fs-svg" viewBox="0 0 420 160">
      <line x1="10" y1="130" x2="410" y2="130" stroke="#6b7280" />
      <polyline
        fill="none"
        stroke="#2563eb"
        stroke-width="2"
        :points="labels.map((d, i) => {
          const t = (result.flight.t * i) / 24;
          const z = result.vz0 * t - 0.5 * game.constants.GRAVITY * t * t;
          const x = 10 + (Number(d) / Math.max(result.flight.distance, 1)) * 400;
          const y = 130 - Math.max(0, z) * 2.2;
          return `${x},${y}`;
        }).join(' ')"
      />
    </svg>
    <LineChart :labels="labels" :datasets="series" x-title="Distance (wu)" y-title="Height (wu)" />
  </DemoFrame>
</template>
