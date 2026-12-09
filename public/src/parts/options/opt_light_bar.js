export default {
  id: 'opt_light_bar',
  slot: 'options',
  category: 'options',
  required: false,
  name: 'Light Bar',
  baseCost: 380,
  weight: 25,
  complexity: 1,
  effects: {},
  featureLabels: ['WIDE LED BEAM'],
  capabilities: {
    ledLightBar: true,
  },
  hooks: {
    cosmetic: {
      onVisualEffect: {
        priority: 10,
        mode: 'modify',
        handler(ctx, visual) {
          if (visual && visual.kind === 'headlightBeam') {
            return {
              ...visual,
              isLed: true,
              gainMult: 1.2,
            };
          }
          return visual;
        },
      },
    },
  },
};
