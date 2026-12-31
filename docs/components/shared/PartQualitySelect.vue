<script setup>
import SelectField from './SelectField.vue';

defineProps({
  modelValue: { type: String, required: true },
});
const emit = defineEmits(['update:modelValue']);
const options = [
  { value: 'LOW', label: 'LOW' },
  { value: 'STANDARD', label: 'STANDARD' },
  { value: 'HIGH', label: 'HIGH' },
];
</script>

<template>
  <SelectField
    :model-value="modelValue"
    label="Quality"
    :options="options"
    @update:model-value="emit('update:modelValue', $event)"
  />
</template>
