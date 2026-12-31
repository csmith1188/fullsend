<script setup>
import { onBeforeUnmount, ref, watch } from 'vue';
import DemoFrame from '../shared/DemoFrame.vue';
import ChassisSelect from '../shared/ChassisSelect.vue';
import PartQualitySelect from '../shared/PartQualitySelect.vue';
import NumSlider from '../shared/NumSlider.vue';
import ResetButton from '../shared/ResetButton.vue';
import LiveValue from '../shared/LiveValue.vue';
import PlayControls from '../shared/PlayControls.vue';
import { useGameDemo } from '../../lib/use-demo.mjs';
import { specFromBuild, templateBuild, scenarioById, fmt, mph } from '../../lib/load-game.mjs';
import { createPlayback, stepPlayback } from '../../lib/playback.mjs';

const defaults = () => ({ vehicle: 'stock_cars', quality: 'STANDARD', entryMph: 60 });
const state = ref(defaults());
const { game, loading, error } = useGameDemo();
const canvas = ref(null);
const run = ref(null);
const play = ref(createPlayback());
const frame = ref(null);
let raf = 0;
let last = 0;

function simulate() {
  if (!game.value) return;
  const g = game.value;
  const scenario = scenarioById(g, 'drift');
  const build = templateBuild(g, state.value.vehicle, state.value.quality);
  run.value = g.runScenario(g.mods, scenario, { build, entryMph: state.value.entryMph, seed: 1 });
  play.value = createPlayback();
  draw();
}

function draw() {
  const c = canvas.value;
  const r = run.value;
  if (!c || !r || !r.frames.length) return;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, c.width, c.height);
  const frames = r.frames;
  const f = frames[Math.min(play.value.index, frames.length - 1)];
  frame.value = f;
  const xs = frames.map((x) => x.u);
  const ys = frames.map((x) => x.v);
  const minU = Math.min(...xs) - 20;
  const maxU = Math.max(...xs) + 20;
  const minV = Math.min(...ys) - 20;
  const maxV = Math.max(...ys) + 20;
  const xOf = (u) => 16 + ((u - minU) / (maxU - minU || 1)) * (c.width - 32);
  const yOf = (v) => 16 + ((v - minV) / (maxV - minV || 1)) * (c.height - 32);
  ctx.strokeStyle = '#94a3b8';
  ctx.beginPath();
  frames.forEach((fr, i) => {
    const x = xOf(fr.u);
    const y = yOf(fr.v);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.stroke();
  const x = xOf(f.u);
  const y = yOf(f.v);
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(f.heading);
  ctx.fillStyle = f.drift ? '#ef4444' : '#2563eb';
  ctx.fillRect(-12, -6, 24, 12);
  ctx.restore();
  ctx.strokeStyle = '#10b981';
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x + Math.cos(f.velDir) * 28, y + Math.sin(f.velDir) * 28);
  ctx.stroke();
  ctx.strokeStyle = '#f59e0b';
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x + Math.cos(f.heading) * 24, y + Math.sin(f.heading) * 24);
  ctx.stroke();
}

function tick(ts) {
  if (!last) last = ts;
  stepPlayback(play.value, run.value ? run.value.frames : [], Math.min(0.05, (ts - last) / 1000));
  last = ts;
  draw();
  raf = requestAnimationFrame(tick);
}

watch([game, state], () => { if (game.value) simulate(); }, { deep: true });
watch(canvas, (el) => {
  if (!el) return;
  simulate();
  raf = requestAnimationFrame(tick);
});
onBeforeUnmount(() => cancelAnimationFrame(raf));

function slipDeg(f) {
  if (!f) return '—';
  let d = f.velDir - f.heading;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return `${(d * 180 / Math.PI).toFixed(1)}°`;
}
</script>

<template>
  <DemoFrame
    title="Drifting and handling"
    :loading="loading"
    :error="error"
    note="Playback is Rig Lab's drift scenario through stepWorld. Blue/red body is heading; green arrow is velocity. Handling numbers come from effectiveHandlingFor."
  >
    <div class="fs-controls">
      <ChassisSelect v-model="state.vehicle" />
      <PartQualitySelect v-model="state.quality" />
      <NumSlider v-model="state.entryMph" label="Entry speed (mph)" :min="20" :max="90" :step="5" />
      <ResetButton @reset="state = defaults()" />
    </div>
    <div v-if="game && frame" class="fs-values">
      <LiveValue label="Speed" :value="`${fmt(mph(game, frame.speed), 1)} mph`" />
      <LiveValue label="Heading" :value="`${fmt(frame.heading * 180 / Math.PI, 1)}°`" />
      <LiveValue label="Travel" :value="`${fmt(frame.velDir * 180 / Math.PI, 1)}°`" />
      <LiveValue label="Slip" :value="slipDeg(frame)" />
      <LiveValue label="Steer" :value="fmt(frame.steer, 2)" />
      <LiveValue label="Handbrake" :value="frame.drift ? 'on' : 'off'" />
      <LiveValue
        label="Handling paved"
        :value="fmt(game.physics.effectiveHandlingFor(run.spec, 'paved'), 3)"
      />
    </div>
    <PlayControls
      :playing="play.playing"
      :speed="play.speed"
      @play="play.playing = true"
      @pause="play.playing = false"
      @reset="play.index = 0; play.playing = false; draw()"
      @update:speed="play.speed = $event"
    />
    <canvas ref="canvas" class="fs-canvas" width="640" height="280" />
  </DemoFrame>
</template>
