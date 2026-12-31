import { onMounted, ref } from 'vue';
import { loadGame } from './load-game.mjs';

export function useGameDemo() {
  const game = ref(null);
  const loading = ref(true);
  const error = ref('');

  onMounted(async () => {
    try {
      game.value = await loadGame();
    } catch (err) {
      error.value = err && err.message ? err.message : String(err);
    } finally {
      loading.value = false;
    }
  });

  return { game, loading, error };
}
