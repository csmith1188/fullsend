<script setup>
import { onMounted, ref, watch } from 'vue';
import { useData } from 'vitepress';

const props = defineProps({
  encoded: { type: String, required: true },
});

const el = ref(null);
const { isDark } = useData();

async function render() {
  if (!el.value) return;
  const mermaid = (await import('mermaid')).default;
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: 'strict',
    theme: isDark.value ? 'dark' : 'default',
  });
  const code = decodeURIComponent(props.encoded);
  const id = `mmd-${Math.random().toString(36).slice(2)}`;
  const { svg } = await mermaid.render(id, code);
  el.value.innerHTML = svg;
}

onMounted(render);
watch(() => [props.encoded, isDark.value], render);
</script>

<template>
  <ClientOnly>
    <div ref="el" class="fs-mermaid" />
    <template #fallback>
      <pre class="fs-demo-note">{{ decodeURIComponent(encoded) }}</pre>
    </template>
  </ClientOnly>
</template>
