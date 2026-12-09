export default {
  id: 'front_brakes_drum',
  slot: 'frontBrakes',
  category: 'brakes',
  required: true,
  name: 'Front Drum Brakes',
  baseCost: 220,
  weight: 60,
  complexity: 0,
  effects: {
    handling: -1,
    wearArmor: 1,
  },
  hooks: {
    sim: {
      onComputeBuildStats: {
        priority: 0,
        mode: 'modify',
        handler(ctx, stats) {
          const factor = ctx.quality === 'HIGH' ? 0.95 : (ctx.quality === 'LOW' ? 0.75 : 0.85);
          return { ...stats, frontBrakeFactor: factor };
        },
      },
    },
  },
};
