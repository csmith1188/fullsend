<script setup>
defineProps({
  title: { type: String, default: 'Interactive demonstration' },
  live: { type: Boolean, default: true },
  loading: { type: Boolean, default: false },
  error: { type: String, default: '' },
  note: { type: String, default: '' },
});
</script>

<template>
  <ClientOnly>
    <section class="fs-demo">
      <header class="fs-demo-head">
        <h3 class="fs-demo-title">{{ title }}</h3>
        <span class="fs-badge" :class="live ? 'fs-badge-live' : 'fs-badge-illustrative'">
          {{ live ? 'Live game logic' : 'Illustrative' }}
        </span>
      </header>
      <p v-if="note" class="fs-demo-note">{{ note }}</p>
      <p v-if="loading" class="fs-demo-loading">Loading game modules…</p>
      <p v-else-if="error" class="fs-demo-error">{{ error }}</p>
      <slot v-else />
    </section>
    <template #fallback>
      <section class="fs-demo">
        <header class="fs-demo-head">
          <h3 class="fs-demo-title">{{ title }}</h3>
        </header>
        <p class="fs-demo-loading">Interactive demonstration loads in the browser.</p>
      </section>
    </template>
  </ClientOnly>
</template>
