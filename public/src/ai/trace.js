// Optional, read-only observer of the AI's decisions (isomorphic, off by default).
//
// computeAIInput reports what it considered and why it chose (route alternatives with their cost
// components, the lane/line candidates, vetoes, the final controls) through emitAIDecision. With
// no observer set nothing is built: every call site checks aiTraceActive() first, so a race with
// tracing off runs exactly the same code path and costs nothing extra.
//
// Rules for an observer: never mutate the racer, the AI state or the event objects it is handed
// after the call returns; never consume AI randomness. tools/test-ai-behavior.mjs checks that a
// traced race and an untraced one end in the same simulation hash.
//
// Not a rule module (not in sim/compat.js): nothing here changes what a racer does.

let observer = null;
let tickRef = 0;

/** Install (or clear with null) the decision observer: fn(racer, kind, data, tick). */
export function setAIDecisionObserver(fn) {
  observer = typeof fn === 'function' ? fn : null;
}

/** True when an observer is installed (call sites skip building event data otherwise). */
export function aiTraceActive() {
  return observer !== null;
}

/** The tick number tools want on each event (set by the caller that steps the world). */
export function setAITraceTick(tick) {
  tickRef = tick | 0;
}

export function emitAIDecision(racer, kind, data) {
  if (observer === null) return;
  observer(racer, kind, data, tickRef);
}
