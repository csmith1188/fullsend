<script setup>
import { computed, ref } from 'vue';
import DemoFrame from '../shared/DemoFrame.vue';
import SelectField from '../shared/SelectField.vue';
import NumSlider from '../shared/NumSlider.vue';
import CompareTable from '../shared/CompareTable.vue';
import LiveValue from '../shared/LiveValue.vue';
import { useGameDemo } from '../../lib/use-demo.mjs';
import { fmt } from '../../lib/load-game.mjs';

const cup = ref('green');
const skill = ref(1);
const { game, loading, error } = useGameDemo();

const CUPS = [
  { value: 'green', label: 'Green Circle (1.00)' },
  { value: 'blue', label: 'Blue Square (1.05)' },
  { value: 'black', label: 'Black Diamond (1.10)' },
];

const difficulty = computed(() => (cup.value === 'black' ? 1.1 : cup.value === 'blue' ? 1.05 : 1));

const profileRows = computed(() => {
  if (!game.value) return [];
  return Object.entries(game.value.profiles.CLASS_PROFILES).map(([cls, p]) => [
    cls, fmt(p.wear, 2), fmt(p.risk, 2), fmt(p.reserve, 0), fmt(p.groove, 2), fmt(p.drift, 2),
    fmt(p.passGap, 2), fmt(p.ram, 2), fmt(p.escape, 2), fmt(p.yield, 2),
  ]);
});

const mastery = computed(() => {
  if (!game.value) return null;
  return game.value.skill.cupMastery({ difficulty: difficulty.value });
});

const assist = computed(() => {
  if (!game.value) return null;
  return game.value.skill.CUP_ASSIST[cup.value] || game.value.skill.CUP_ASSIST.green;
});

const margins = computed(() => {
  if (!game.value) return null;
  return game.value.skill.skillMargins({ skill: skill.value, difficulty: difficulty.value });
});
</script>

<template>
  <DemoFrame
    title="Driver personalities, cups, and skill"
    :loading="loading"
    :error="error"
    note="Tables are imported from CLASS_PROFILES, CUP_MASTERY, CUP_ASSIST and skillMargins. Nothing here is a copied constant."
  >
    <div class="fs-controls">
      <SelectField v-model="cup" label="Cup" :options="CUPS" />
      <NumSlider v-model="skill" label="Skill" :min="0.9" :max="1.15" :step="0.01" />
    </div>
    <CompareTable
      :columns="['Class', 'wear', 'risk', 'reserve', 'groove', 'drift', 'passGap', 'ram', 'escape', 'yield']"
      :rows="profileRows"
    />
    <div v-if="mastery && assist && margins" class="fs-values">
      <LiveValue label="Cup tier" :value="mastery.tier" />
      <LiveValue label="Techniques" :value="mastery.types ? mastery.types.join(', ') : 'grip only'" />
      <LiveValue label="Boost assist" :value="fmt(assist.boost, 2)" />
      <LiveValue label="Drift assist" :value="fmt(assist.drift, 2)" />
      <LiveValue label="Steer assist" :value="fmt(assist.steer, 2)" />
      <LiveValue label="Corner use" :value="fmt(margins.cornerUse, 3)" />
      <LiveValue label="Brake use" :value="fmt(margins.brakeUse, 3)" />
      <LiveValue label="Replan (s)" :value="fmt(margins.replanSec, 3)" />
    </div>
  </DemoFrame>
</template>
