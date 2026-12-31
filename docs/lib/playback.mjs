export function createPlayback() {
  return { playing: false, speed: 1, index: 0, acc: 0 };
}

export function stepPlayback(state, frames, dt) {
  if (!state.playing || !frames.length) return state.index;
  state.acc += dt * state.speed * 60;
  while (state.acc >= 1) {
    state.acc -= 1;
    state.index = Math.min(frames.length - 1, state.index + 1);
    if (state.index >= frames.length - 1) {
      state.playing = false;
      break;
    }
  }
  return state.index;
}
