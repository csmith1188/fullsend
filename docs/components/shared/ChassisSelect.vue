<script setup>
import { computed, onMounted, ref } from 'vue';
import { loadGame } from '../../lib/load-game.mjs';
import SelectField from './SelectField.vue';

const props = defineProps({
  modelValue: { type: String, required: true },
  includeStarter: { type: Boolean, default: true },
});
const emit = defineEmits(['update:modelValue']);

const options = ref([{ value: props.modelValue, label: props.modelValue }]);

onMounted(async () => {
  const game = await loadGame();
  const list = [];
  if (props.includeStarter) list.push({ value: 'starter', label: 'Starter (LOW SUV)' });
  for (const tpl of game.templates.getAllTemplates()) {
    list.push({
      value: tpl.id,
      label: `${tpl.name || tpl.id} · ${tpl.chassisId} · ${tpl.role || 'custom'}`,
    });
  }
  options.value = list;
});

const value = computed({
  get: () => props.modelValue,
  set: (v) => emit('update:modelValue', v),
});
</script>

<template>
  <SelectField v-model="value" label="Vehicle" :options="options" />
</template>
