<script setup>
defineProps({
  modelValue: { type: Boolean, required: true },
  label: { type: String, required: true },
});
const emit = defineEmits(['update:modelValue']);
</script>

<template>
  <label class="fs-field fs-toggle">
    <input type="checkbox" :checked="modelValue" @change="emit('update:modelValue', $event.target.checked)" />
    <span>{{ label }}</span>
  </label>
</template>
