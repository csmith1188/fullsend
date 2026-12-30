export default {
  id: 'front_brakes_disc',
  slot: 'frontBrakes',
  category: 'brakes',
  required: true,
  name: 'Front Disc Brakes',
  baseCost: 480,
  weight: 42,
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
          return { ...stats, frontBrakeFactor: factor };
        },
      },
    },
  },
};
