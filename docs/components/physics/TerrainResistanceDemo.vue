<script setup>
import { computed, ref, watch } from 'vue';
import DemoFrame from '../shared/DemoFrame.vue';
import ChassisSelect from '../shared/ChassisSelect.vue';
import PartQualitySelect from '../shared/PartQualitySelect.vue';
import SelectField from '../shared/SelectField.vue';
import NumSlider from '../shared/NumSlider.vue';
import ResetButton from '../shared/ResetButton.vue';
import LiveValue from '../shared/LiveValue.vue';
import LineChart from '../shared/LineChart.vue';
import { useGameDemo } from '../../lib/use-demo.mjs';
import { specFromBuild, templateBuild, fmt, pct, mph } from '../../lib/load-game.mjs';
import { SURFACE_OPTIONS, WEATHER_OPTIONS, drivenSurface, weatherIsRain } from '../../lib/surfaces.mjs';

const defaults = () => ({
  vehicle: 'stock_suv',
  quality: 'STANDARD',
  surface: 'DIRT',
  weather: 'clear',
  roughness: 0.2,
  cross: 0.1,
});

const state = ref(defaults());
const { game, loading, error } = useGameDemo();

const result = computed(() => {
  if (!game.value) return null;
  const g = game.value;
  const build = templateBuild(g, state.value.vehicle, state.value.quality);
  const { stats, spec, readout } = specFromBuild(g, build);
  const surface = drivenSurface(g, state.value.surface, state.value.weather);
  const isRain = weatherIsRain(state.value.weather);
  const mat = g.materials.materialFor(surface);
  const fp = { cross: state.value.cross, roughness: state.value.roughness };
  const abrasion = g.materials.abrasionOn(mat, fp);
  const climb = g.materials.climbTraction(mat, 0.3);
  const grip = g.mech.mechGripFor(spec, surface, isRain);
  const held = g.route.sustainedSpeed(spec, surface, 0, {
    liftFactor: spec.liftFactor,
    roughness: state.value.roughness,
    isRain,
  });
  const kind = g.physics.handlingSurfaceKind(surface, { isRain });
  const handling = g.physics.effectiveHandlingFor(spec, kind, spec.liftFactor);
  const speed = 80;
  const abrasionRate = g.terrain.ABRASION_DAMAGE * abrasion * Math.pow(speed / 100, 1.5) * (1 - (spec.liftArmor ?? 0));
  const clearance = g.terrain.CLEARANCE_BASE + g.terrain.CLEARANCE_LIFT * (spec.liftFactor ?? 0.5);
  return { build, stats, spec, readout, surface, mat, abrasion, climb, grip, held, handling, abrasionRate, clearance };
});

const liftLabels = computed(() => {
  const labels = [];
  for (let x = 0; x <= 1.001; x += 0.05) labels.push(x.toFixed(2));
  return labels;
});

const liftSeries = computed(() => {
  if (!game.value || !result.value) return [];
  const g = game.value;
  const surface = result.value.surface;
  const isRain = weatherIsRain(state.value.weather);
  const speeds = [];
  const wears = [];
  for (let lift = 0; lift <= 1.001; lift += 0.05) {
    const spec = { ...result.value.spec, liftFactor: lift };
    speeds.push(mph(g, g.route.sustainedSpeed(spec, surface, 0, { liftFactor: lift, roughness: state.value.roughness, isRain })));
    const mat = g.materials.materialFor(surface);
    wears.push(g.materials.abrasionOn(mat, { cross: state.value.cross, roughness: state.value.roughness }));
  }
  return [
    { label: 'Sustained speed (mph) at sampled Lift', data: speeds },
    { label: 'Abrasion coefficient', data: wears },
  ];
});

const roughLabels = computed(() => {
  const labels = [];
  for (let r = 0; r <= 0.8; r += 0.05) labels.push(r.toFixed(2));
  return labels;
});

const roughSeries = computed(() => {
  if (!game.value || !result.value) return [];
  const g = game.value;
  const surface = result.value.surface;
  const isRain = weatherIsRain(state.value.weather);
  const speeds = [];
  for (let r = 0; r <= 0.8; r += 0.05) {
    speeds.push(mph(g, g.route.sustainedSpeed(result.value.spec, surface, 0, {
      liftFactor: result.value.spec.liftFactor,
      roughness: r,
      isRain,
    })));
  }
  return [{ label: 'Sustained speed (mph)', data: speeds }];
});

watch(() => state.value.vehicle, () => {});
</script>

<template>
  <DemoFrame
    title="Terrain resistance"
    :loading="loading"
    :error="error"
    note="Speeds, grip, climb traction and abrasion come from route-model, mech-profile and materials. Lift overrides on the chart copy the spec; they do not rebuild the parts."
  >
    <div class="fs-controls">
      <ChassisSelect v-model="state.vehicle" />
      <PartQualitySelect v-model="state.quality" />
      <SelectField v-model="state.surface" label="Painted surface" :options="SURFACE_OPTIONS" />
      <SelectField v-model="state.weather" label="Weather" :options="WEATHER_OPTIONS" />
      <NumSlider v-model="state.roughness" label="Footprint roughness" :min="0" :max="0.8" :step="0.05" />
      <NumSlider v-model="state.cross" label="Cross slope" :min="0" :max="0.6" :step="0.05" />
      <ResetButton @reset="state = defaults()" />
    </div>
    <div v-if="result" class="fs-values">
      <LiveValue label="Driven surface" :value="result.surface" />
      <LiveValue label="Lift" :value="fmt(result.spec.liftFactor, 3)" />
      <LiveValue label="Sustained speed" :value="`${fmt(mph(game, result.held), 1)} mph`" />
      <LiveValue label="Tyre × driveline grip" :value="fmt(result.grip, 3)" />
      <LiveValue label="Material grip" :value="fmt(result.mat.grip, 2)" />
      <LiveValue label="Effective handling" :value="fmt(result.handling, 3)" />
      <LiveValue label="Climb traction @ 30%" :value="pct(result.climb, 1)" />
      <LiveValue label="Abrasion coeff" :value="fmt(result.abrasion, 3)" />
      <LiveValue label="Abrasion wear @ 80 wu/s" :value="`${fmt(result.abrasionRate, 2)} /s`" />
      <LiveValue label="Belly clearance" :value="`${fmt(result.clearance, 2)} wu`" />
    </div>
    <svg v-if="result" class="fs-svg" viewBox="0 0 420 140" role="img" aria-label="Vehicle clearance over terrain">
      <rect x="0" y="100" width="420" height="40" fill="#6b7280" />
      <path d="M0 100 Q 80 70 160 100 T 320 100 T 420 100" fill="none" stroke="#d97706" stroke-width="3" />
      <rect x="150" :y="100 - 28 - result.clearance * 18" width="120" height="28" rx="4" fill="#2563eb" />
      <circle cx="168" cy="104" r="8" fill="#111827" />
      <circle cx="252" cy="104" r="8" fill="#111827" />
      <text x="12" y="20" fill="currentColor" font-size="12">Clearance {{ result.clearance.toFixed(2) }} wu (CLEARANCE_BASE + CLEARANCE_LIFT × Lift)</text>
    </svg>
    <LineChart :labels="liftLabels" :datasets="liftSeries" x-title="Lift factor" y-title="Speed / abrasion" />
    <LineChart :labels="roughLabels" :datasets="roughSeries" x-title="Roughness" y-title="Sustained mph" />
  </DemoFrame>
</template>
