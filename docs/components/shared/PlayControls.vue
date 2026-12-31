<script setup>
defineProps({
  playing: { type: Boolean, default: false },
  speed: { type: Number, default: 1 },
});
defineEmits(['play', 'pause', 'reset', 'update:speed']);
</script>

<template>
  <div class="fs-play">
    <button type="button" class="fs-btn" @click="playing ? $emit('pause') : $emit('play')">
      {{ playing ? 'Pause' : 'Play' }}
    </button>
    <button type="button" class="fs-btn" @click="$emit('reset')">Reset</button>
    <label class="fs-field" style="min-width: 140px">
      <span class="fs-label">Speed {{ speed.toFixed(1) }}×</span>
      <input type="range" min="0.25" max="2" step="0.25" :value="speed" @input="$emit('update:speed', Number($event.target.value))" />
    </label>
  </div>
</template>
