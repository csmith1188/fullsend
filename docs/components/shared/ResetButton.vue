<script setup>
defineEmits(['reset']);
</script>

<template>
  <button type="button" class="fs-btn" @click="$emit('reset')">Reset to default</button>
</template>
