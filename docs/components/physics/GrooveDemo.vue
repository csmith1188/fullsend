<script setup>
import { computed, ref } from 'vue';
import DemoFrame from '../shared/DemoFrame.vue';
import ChassisSelect from '../shared/ChassisSelect.vue';
import PartQualitySelect from '../shared/PartQualitySelect.vue';
import SelectField from '../shared/SelectField.vue';
import NumSlider from '../shared/NumSlider.vue';
import ResetButton from '../shared/ResetButton.vue';
import LiveValue from '../shared/LiveValue.vue';
import { useGameDemo } from '../../lib/use-demo.mjs';
import { specFromBuild, templateBuild, fmt, pct } from '../../lib/load-game.mjs';

const defaults = () => ({
  vehicle: 'stock_suv',
  quality: 'STANDARD',
  other: 'stock_truck',
  otherQuality: 'STANDARD',
  width: 88,
  depth: 4,
  wall: 0.7,
  lat: 0,
});
const state = ref(defaults());
const { game, loading, error } = useGameDemo();

function pack(id, quality) {
  if (!game.value) return null;
  const build = templateBuild(game.value, id, quality);
  return { build, ...specFromBuild(game.value, build) };
}

const left = computed(() => pack(state.value.vehicle, state.value.quality));
const right = computed(() => pack(state.value.other, state.value.otherQuality));

function analysis(p) {
  if (!p || !game.value) return null;
  const g = game.value;
  const lift = p.spec.liftFactor ?? 0.5;
  const face = g.terrain.faceClimbSlope(lift);
  const clearance = g.terrain.CLEARANCE_BASE + g.terrain.CLEARANCE_LIFT * lift;
  const climbable = state.value.wall <= face;
  return { lift, face, clearance, climbable };
}

const a = computed(() => analysis(left.value));
const b = computed(() => analysis(right.value));

function grooveY(x) {
  const half = state.value.width / 2;
  const lat = (x / 420) * state.value.width - half;
  const wallStart = half * 0.55;
  if (Math.abs(lat) < wallStart) return 110 + state.value.depth * 6;
  const t = Math.min(1, (Math.abs(lat) - wallStart) / Math.max(1, half - wallStart));
  return 110 + state.value.depth * 6 - t * state.value.wall * 40;
}
</script>

<template>
  <DemoFrame
    title="Grooves, clearance, and faces"
    live
    :loading="loading"
    :error="error"
    note="faceClimbSlope and belly clearance come from terrain-contact. The cross-section drawing is an illustrative groove profile, not a decoded race heightmap."
  >
    <div class="fs-controls">
      <ChassisSelect v-model="state.vehicle" />
      <PartQualitySelect v-model="state.quality" />
      <ChassisSelect v-model="state.other" />
      <PartQualitySelect v-model="state.otherQuality" />
      <NumSlider v-model="state.width" label="Road width (wu)" :min="40" :max="140" :step="2" />
      <NumSlider v-model="state.depth" label="Groove depth (wu)" :min="0" :max="10" :step="0.5" />
      <NumSlider v-model="state.wall" label="Wall rise/run" :min="0.2" :max="1.4" :step="0.05" />
      <NumSlider v-model="state.lat" label="Vehicle lateral (wu)" :min="-50" :max="50" :step="1" />
      <ResetButton @reset="state = defaults()" />
    </div>
    <svg class="fs-svg" viewBox="0 0 420 150">
      <polyline
        fill="none"
        stroke="#d97706"
        stroke-width="3"
        :points="Array.from({ length: 43 }, (_, i) => `${i * 10},${grooveY(i * 10)}`).join(' ')"
      />
      <rect
        v-if="a"
        :x="210 + state.lat * 2 - 18"
        :y="grooveY(210 + state.lat * 2) - 16 - a.clearance * 8"
        width="36"
        height="16"
        fill="#2563eb"
      />
    </svg>
    <div v-if="a && b" class="fs-values">
      <LiveValue :label="left.build.name + ' face slope'" :value="fmt(a.face, 3)" />
      <LiveValue :label="left.build.name + ' clearance'" :value="fmt(a.clearance, 2)" />
      <LiveValue :label="left.build.name + ' wall'" :value="a.climbable ? 'followable' : 'face'" />
      <LiveValue :label="right.build.name + ' face slope'" :value="fmt(b.face, 3)" />
      <LiveValue :label="right.build.name + ' clearance'" :value="fmt(b.clearance, 2)" />
      <LiveValue :label="right.build.name + ' wall'" :value="b.climbable ? 'followable' : 'face'" />
      <LiveValue label="Lift left" :value="fmt(a.lift, 3)" />
      <LiveValue label="Lift right" :value="fmt(b.lift, 3)" />
    </div>
  </DemoFrame>
</template>
