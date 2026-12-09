export default {
  id: 'rear_brakes_drum',
  slot: 'rearBrakes',
  category: 'brakes',
  required: true,
  name: 'Rear Drum Brakes',
  baseCost: 200,
  weight: 55,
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
          return { ...stats, rearBrakeFactor: factor };
        },
      },
    },
  },
};
