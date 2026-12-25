export default {
  id: 'rear_brakes_drum',
  slot: 'rearBrakes',
  category: 'brakes',
  required: true,
  name: 'Rear Drum Brakes',
  baseCost: 220,
  weight: 58,
  complexity: 0,
  effects: {"handling":-1},
  hooks: {
    sim: {
      onComputeBuildStats: {
        priority: 0,
        mode: 'modify',
        handler(ctx, stats) {
          const q = ctx.quality === 'HIGH' ? 1 : (ctx.quality === 'LOW' ? 0.50 : 0.75);
          const factor = 0.70 + (0.85 - 0.70) * q;
          return { ...stats, rearBrakeFactor: factor };
        },
      },
    },
  },
};
