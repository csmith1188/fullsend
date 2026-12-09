export default {
  id: 'opt_cucaracha_horn',
  slot: 'options',
  category: 'options',
  required: false,
  name: 'La Cucaracha Horn',
  baseCost: 280,
  weight: 15,
  complexity: 0,
  effects: {},
  featureLabels: ['LA CUCARACHA HORN'],
  capabilities: {
    customHorn: 'la_cucaracha',
  },
  hooks: {
    cosmetic: {
      onAudioEffect: {
        priority: 10,
        mode: 'override',
        handler(ctx, audioEvent) {
          if (audioEvent && audioEvent.kind === 'horn') {
            if (ctx.audio && typeof ctx.audio.playLaCucarachaHorn === 'function') {
              ctx.audio.playLaCucarachaHorn();
            }
            return { ...audioEvent, handled: true, sound: 'la_cucaracha' };
          }
          return undefined;
        },
      },
    },
  },
};
