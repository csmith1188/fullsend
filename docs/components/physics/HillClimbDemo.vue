<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import DemoFrame from '../shared/DemoFrame.vue';
import ChassisSelect from '../shared/ChassisSelect.vue';
import PartQualitySelect from '../shared/PartQualitySelect.vue';
import SelectField from '../shared/SelectField.vue';
import NumSlider from '../shared/NumSlider.vue';
import ResetButton from '../shared/ResetButton.vue';
import LiveValue from '../shared/LiveValue.vue';
import LineChart from '../shared/LineChart.vue';
import PlayControls from '../shared/PlayControls.vue';
import { useGameDemo } from '../../lib/use-demo.mjs';
import { specFromBuild, templateBuild, scenarioById, fmt, pct, mph, wuFromMph } from '../../lib/load-game.mjs';
import { SURFACE_OPTIONS, WEATHER_OPTIONS, drivenSurface, weatherIsRain } from '../../lib/surfaces.mjs';
import { createPlayback, stepPlayback } from '../../lib/playback.mjs';

const defaults = () => ({
  vehicle: 'stock_truck',
  quality: 'STANDARD',
  surface: 'DIRT',
  weather: 'clear',
  grade: 0.35,
  entryMph: 0,
});

const state = ref(defaults());
const { game, loading, error } = useGameDemo();
const canvas = ref(null);
const run = ref(null);
const play = ref(createPlayback());
let raf = 0;
let last = 0;

const result = computed(() => {
  if (!game.value) return null;
  const g = game.value;
  const build = templateBuild(g, state.value.vehicle, state.value.quality);
  const { spec } = specFromBuild(g, build);
  const surface = drivenSurface(g, state.value.surface, state.value.weather);
  const isRain = weatherIsRain(state.value.weather);
  const v = Math.max(8, wuFromMph(g, Math.max(state.value.entryMph, 8)));
  const budget = g.route.longitudinalBudget(spec, surface, state.value.grade, v, { isRain });
  const maxClimb = g.route.maxClimbGrade(spec, surface, { isRain });
  const held = g.route.sustainedSpeed(spec, surface, state.value.grade, { isRain });
  const mat = g.materials.materialFor(surface);
  const climb = g.materials.climbTraction(mat, state.value.grade);
  const gradeForce = budget.mass * g.constants.GRAVITY * Math.sin(Math.atan(state.value.grade));
  return { spec, surface, budget, maxClimb, held, climb, gradeForce, isRain };
});

const gradeLabels = computed(() => {
  const labels = [];
  for (let g = 0; g <= 0.8; g += 0.05) labels.push(`${Math.round(g * 100)}%`);
  return labels;
});

const gradeSeries = computed(() => {
  if (!game.value || !result.value) return [];
  const gameRef = game.value;
  const held = [];
  const drive = [];
  const resist = [];
  for (let grade = 0; grade <= 0.8; grade += 0.05) {
    held.push(mph(gameRef, gameRef.route.sustainedSpeed(result.value.spec, result.value.surface, grade, { isRain: result.value.isRain })));
    const b = gameRef.route.longitudinalBudget(result.value.spec, result.value.surface, grade, 20, { isRain: result.value.isRain });
    drive.push(b.drive);
    resist.push(b.resist);
  }
  return [
    { label: 'Sustained mph', data: held },
    { label: 'Drive at 20 wu/s', data: drive },
    { label: 'Resistance at 20 wu/s', data: resist },
  ];
});

function simulate() {
  if (!game.value) return;
  const g = game.value;
  const scenario = scenarioById(g, 'climb');
  if (!scenario) return;
  const build = templateBuild(g, state.value.vehicle, state.value.quality);
  run.value = g.runScenario(g.mods, scenario, {
    build,
    entryMph: state.value.entryMph,
    knob: state.value.grade,
    choice: { surface: state.value.surface === 'ICE' ? 'DIRT' : state.value.surface, pitch: '500' },
    seed: 1,
  });
  play.value = createPlayback();
  draw();
}

function draw() {
  const c = canvas.value;
  const r = run.value;
  if (!c || !r || !r.frames.length) return;
  const ctx = c.getContext('2d');
  const w = c.width;
  const h = c.height;
  ctx.clearRect(0, 0, w, h);
  const frames = r.frames;
  const f = frames[Math.min(play.value.index, frames.length - 1)];
  const minU = 0;
  const maxU = Math.max(...frames.map((x) => x.u), 1);
  const minZ = Math.min(...frames.map((x) => x.z), 0);
  const maxZ = Math.max(...frames.map((x) => x.z), 1);
  const xOf = (u) => 20 + ((u - minU) / (maxU - minU || 1)) * (w - 40);
  const yOf = (z) => h - 20 - ((z - minZ) / (maxZ - minZ || 1)) * (h - 40);
  ctx.strokeStyle = '#d97706';
  ctx.beginPath();
  frames.forEach((fr, i) => {
    const x = xOf(fr.u);
    const y = yOf(fr.z);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.stroke();
  ctx.fillStyle = '#2563eb';
  ctx.fillRect(xOf(f.u) - 8, yOf(f.z) - 10, 16, 10);
}

function tick(ts) {
  if (!last) last = ts;
  const dt = Math.min(0.05, (ts - last) / 1000);
  last = ts;
  if (run.value) {
    stepPlayback(play.value, run.value.frames, dt);
    draw();
  }
  raf = requestAnimationFrame(tick);
}

watch([game, state], () => { if (game.value) simulate(); }, { deep: true });
watch(canvas, (el) => { if (el) { simulate(); raf = requestAnimationFrame(tick); } });
onBeforeUnmount(() => cancelAnimationFrame(raf));
</script>

<template>
  <DemoFrame
    title="Hill climbing"
    :loading="loading"
    :error="error"
    note="Force numbers come from longitudinalBudget and maxClimbGrade. The side view replays Rig Lab's climb scenario through stepWorld. Resistances can stop the car; they never push it backwards on their own. Rollback is gravity on a slope the car can no longer hold."
  >
    <div class="fs-controls">
      <ChassisSelect v-model="state.vehicle" />
      <PartQualitySelect v-model="state.quality" />
      <SelectField v-model="state.surface" label="Surface" :options="SURFACE_OPTIONS.filter((s) => ['PAVEMENT','DIRT_TRACK','DIRT','ROCKS','MUD'].includes(s.value))" />
      <SelectField v-model="state.weather" label="Weather" :options="WEATHER_OPTIONS" />
      <NumSlider v-model="state.grade" label="Grade" :min="0.05" :max="0.8" :step="0.05" suffix="" />
      <NumSlider v-model="state.entryMph" label="Entry speed (mph)" :min="0" :max="60" :step="5" />
      <ResetButton @reset="state = defaults()" />
    </div>
    <div v-if="result" class="fs-values">
      <LiveValue label="Max climb from a crawl" :value="pct(result.maxClimb, 1)" />
      <LiveValue label="Sustained speed" :value="`${fmt(mph(game, result.held), 1)} mph`" />
      <LiveValue label="Drive force" :value="fmt(result.budget.drive, 1)" />
      <LiveValue label="Engine force" :value="fmt(result.budget.engine, 1)" />
      <LiveValue label="Traction limit" :value="fmt(result.budget.traction, 1)" />
      <LiveValue label="Resistance" :value="fmt(result.budget.resist, 1)" />
      <LiveValue label="Grade gravity (approx)" :value="fmt(result.gradeForce, 1)" />
      <LiveValue label="Climb traction" :value="pct(result.climb, 1)" />
      <LiveValue label="Net accel" :value="`${fmt((result.budget.drive - result.budget.resist) / result.budget.mass, 1)} wu/s²`" />
    </div>
    <PlayControls
      :playing="play.playing"
      :speed="play.speed"
      @play="play.playing = true"
      @pause="play.playing = false"
      @reset="play.index = 0; play.playing = false; draw()"
      @update:speed="play.speed = $event"
    />
    <canvas ref="canvas" class="fs-canvas" width="640" height="220" />
    <LineChart :labels="gradeLabels" :datasets="gradeSeries" x-title="Grade" y-title="Speed / force" />
  </DemoFrame>
</template>
