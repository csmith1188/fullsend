<script setup>
defineProps({
  modelValue: { type: Number, required: true },
  label: { type: String, required: true },
  min: { type: Number, default: undefined },
  max: { type: Number, default: undefined },
  step: { type: Number, default: 1 },
});
const emit = defineEmits(['update:modelValue']);
</script>

<template>
  <div class="fs-field">
    <label>{{ label }}</label>
    <input
      type="number"
      :min="min"
      :max="max"
      :step="step"
      :value="modelValue"
      @input="emit('update:modelValue', Number($event.target.value))"
    />
  </div>
</template>
