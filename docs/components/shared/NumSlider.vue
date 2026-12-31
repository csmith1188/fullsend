<script setup>
const props = defineProps({
  modelValue: { type: Number, required: true },
  label: { type: String, required: true },
  min: { type: Number, default: 0 },
  max: { type: Number, default: 1 },
  step: { type: Number, default: 0.01 },
  suffix: { type: String, default: '' },
});
const emit = defineEmits(['update:modelValue']);
function onInput(e) {
  emit('update:modelValue', Number(e.target.value));
}
</script>

<template>
  <div class="fs-field">
    <label>{{ label }}: {{ Number(modelValue).toFixed(step < 1 ? 2 : 0) }}{{ suffix }}</label>
    <input type="range" :min="min" :max="max" :step="step" :value="modelValue" @input="onInput" />
  </div>
</template>
