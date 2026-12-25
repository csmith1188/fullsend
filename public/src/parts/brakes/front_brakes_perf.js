export default {
  id: 'front_brakes_perf',
  slot: 'frontBrakes',
  category: 'brakes',
  required: true,
  name: 'Front Performance Brakes',
  baseCost: 820,
  weight: 38,
  complexity: 2,
  effects: {"handling":2},
  hooks: {
    sim: {
      onComputeBuildStats: {
        priority: 0,
        mode: 'modify',
        handler(ctx, stats) {
          const q = ctx.quality === 'HIGH' ? 1 : (ctx.quality === 'LOW' ? 0.50 : 0.75);
          const factor = 0.70 + (1.28 - 0.70) * q;
          return { ...stats, frontBrakeFactor: factor };
        },
      },
    },
  },
};
