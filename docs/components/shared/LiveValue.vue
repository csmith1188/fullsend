<script setup>
defineProps({
  label: { type: String, required: true },
  value: { type: [String, Number], required: true },
});
</script>

<template>
  <div class="fs-value">
    <span class="k">{{ label }}</span>
    <span class="v">{{ value }}</span>
  </div>
</template>
