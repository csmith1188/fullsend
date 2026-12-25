export default {
  id: 'rear_brakes_disc',
  slot: 'rearBrakes',
  category: 'brakes',
  required: true,
  name: 'Rear Disc Brakes',
  baseCost: 480,
  weight: 42,
  complexity: 1,
  effects: {"handling":1},
  hooks: {
    sim: {
      onComputeBuildStats: {
        priority: 0,
        mode: 'modify',
        handler(ctx, stats) {
          const q = ctx.quality === 'HIGH' ? 1 : (ctx.quality === 'LOW' ? 0.50 : 0.75);
          const factor = 0.70 + (1.08 - 0.70) * q;
          return { ...stats, rearBrakeFactor: factor };
        },
      },
    },
  },
};
