<script setup>
defineProps({
  modelValue: { type: [String, Number], required: true },
  label: { type: String, required: true },
  options: { type: Array, required: true },
});
const emit = defineEmits(['update:modelValue']);
</script>

<template>
  <div class="fs-field">
    <label>{{ label }}</label>
    <select :value="modelValue" @change="emit('update:modelValue', $event.target.value)">
      <option v-for="opt in options" :key="String(opt.value)" :value="opt.value">{{ opt.label }}</option>
    </select>
  </div>
</template>
