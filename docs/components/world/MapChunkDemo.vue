<script setup>
import { computed, ref } from 'vue';
import DemoFrame from '../shared/DemoFrame.vue';
import SelectField from '../shared/SelectField.vue';
import LiveValue from '../shared/LiveValue.vue';
import ResetButton from '../shared/ResetButton.vue';
import { useGameDemo } from '../../lib/use-demo.mjs';

const turns = ref('0');
const typeId = ref('straight');
const { game, loading, error } = useGameDemo();

const def = computed(() => {
  if (!game.value || !game.value.mapChunks) return null;
  const chunks = game.value.mapChunks;
  const base = chunks.getStarterChunkDef(typeId.value);
  return chunks.rotateChunkDef(base, Number(turns.value) || 0);
});

const join = computed(() => {
  if (!game.value || !game.value.mapChunks || !def.value) return null;
  const chunks = game.value.mapChunks;
  const south = def.value.sockets.find((s) => s.edge === 'S');
  const north = chunks.makeSocket('N');
  return {
    south: Boolean(south),
    ok: south ? chunks.socketsCompatible(south, north) : false,
  };
});

function reset() {
  turns.value = '0';
  typeId.value = 'straight';
}
</script>

<template>
  <DemoFrame
    title="Chunk sockets and rotation"
    :loading="loading"
    :error="error"
    note="Sockets and rotation come from map-chunks.js. Straight and technical keep opposite edges. A corner keeps adjacent edges."
  >
    <div class="fs-controls">
      <SelectField
        v-model="typeId"
        label="Starter"
        :options="[
          { value: 'straight', label: 'Straight' },
          { value: 'technical', label: 'Technical' },
          { value: 'corner', label: 'Corner' },
        ]"
      />
      <SelectField
        v-model="turns"
        label="Rotation"
        :options="[
          { value: '0', label: '0 deg' },
          { value: '1', label: '90 deg' },
          { value: '2', label: '180 deg' },
          { value: '3', label: '270 deg' },
        ]"
      />
      <ResetButton @reset="reset" />
    </div>
    <div v-if="def" class="fs-values">
      <LiveValue label="Sockets" :value="def.sockets.map((s) => s.edge).join(' ')" />
      <LiveValue
        v-if="join"
        label="South socket joins a north neighbour"
        :value="join.south ? (join.ok ? 'yes' : 'no') : 'no south socket'"
      />
    </div>
  </DemoFrame>
</template>
