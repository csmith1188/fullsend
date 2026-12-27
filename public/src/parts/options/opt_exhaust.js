export default {
  id: 'opt_exhaust',
  slot: 'options',
  category: 'options',
  required: false,
  name: 'Classic Exhaust',
  baseCost: 300,
  weight: 30,
  complexity: 1,
  effects: {},
  featureLabels: ['CLASSIC ENGINE SOUND'],
  // Overrides the engine's own sound (engine-synth.js resolveEngineSound) with the original
  // shared engine voice. Audio only: no stat or physics effect.
  capabilities: {
    exhaustSound: 'classic',
  },
};
