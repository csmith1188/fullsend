export default {
  id: 'rear_brakes_disc',
  slot: 'rearBrakes',
  category: 'brakes',
  required: true,
  name: 'Rear Disc Brakes',
  baseCost: 440,
  weight: 38,
  complexity: 1,
  effects: {
    handling: 0.5,
  },
  hooks: {
    sim: {
      onComputeBuildStats: {
        priority: 0,
        mode: 'modify',
        handler(ctx, stats) {
          const factor = ctx.quality === 'HIGH' ? 1.25 : (ctx.quality === 'LOW' ? 0.95 : 1.08);
          return { ...stats, rearBrakeFactor: factor };
        },
      },
    },
  },
};
