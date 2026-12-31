<script setup>
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useData } from 'vitepress';

const props = defineProps({
  labels: { type: Array, required: true },
  datasets: { type: Array, required: true },
  xTitle: { type: String, default: '' },
  yTitle: { type: String, default: '' },
});

const canvas = ref(null);
const { isDark } = useData();
let chart = null;

const COLORS = ['#3b82f6', '#ef4444', '#10b981', '#f59e0b', '#8b5cf6'];

async function draw() {
  if (!canvas.value) return;
  const { Chart, registerables } = await import('chart.js');
  Chart.register(...registerables);
  if (chart) chart.destroy();
  const tick = isDark.value ? '#cbd5e1' : '#334155';
  const grid = isDark.value ? 'rgba(148,163,184,0.2)' : 'rgba(15,23,42,0.08)';
  chart = new Chart(canvas.value, {
    type: 'line',
    data: {
      labels: props.labels,
      datasets: props.datasets.map((ds, i) => ({
        borderColor: ds.color || COLORS[i % COLORS.length],
        backgroundColor: 'transparent',
        tension: 0.15,
        pointRadius: 0,
        borderWidth: 2,
        ...ds,
      })),
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { labels: { color: tick } } },
      scales: {
        x: { title: { display: Boolean(props.xTitle), text: props.xTitle, color: tick }, ticks: { color: tick }, grid: { color: grid } },
        y: { title: { display: Boolean(props.yTitle), text: props.yTitle, color: tick }, ticks: { color: tick }, grid: { color: grid } },
      },
    },
  });
}

onMounted(draw);
watch(() => [props.labels, props.datasets, isDark.value], draw, { deep: true });
onBeforeUnmount(() => { if (chart) chart.destroy(); });
</script>

<template>
  <div class="fs-chart">
    <canvas ref="canvas" />
  </div>
</template>
